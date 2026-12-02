"""Copy the AWS-backed Market River provider value directly into Secrets Store.

Configuration and audit metadata are managed in the repository; credential
values are never Terraform inputs, CLI arguments, command output or files.
This create-once migration intentionally never rotates an existing secret.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import time
import urllib.error
import urllib.request

NAME = "MARKET_RIVER_REPLICATE_API_TOKEN"
ACCOUNT = "60612f83cd866effa469e3c2ca77acf0"
AWS_ACCOUNT = "089089716476"
STORE = "da61f9ea81714425bf353a71b5ac8630"
URL = f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT}/secrets_store/stores/{STORE}/secrets"


def invoke(args, env):
    call = subprocess.run(args, env=env, check=False, capture_output=True, timeout=35)
    if call.returncode:
        raise RuntimeError(f"{args[0].rsplit('/', 1)[-1]} {' '.join(args[1:3])} failed (exit {call.returncode})")
    return json.loads(call.stdout)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request(token, method, body=None):
    req = urllib.request.Request(
        URL + ("?per_page=100" if method == "GET" else ""), method=method,
        headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
        data=None if body is None else json.dumps(body).encode(),
    )
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=20) as res:
            payload = json.load(res)
    except urllib.error.HTTPError as e:
        codes = []
        try:
            codes = [x["code"] for x in json.load(e).get("errors", []) if isinstance(x.get("code"), int)]
        except (ValueError, KeyError, TypeError):
            pass
        raise RuntimeError(f"Cloudflare Secrets Store {method}: HTTP {e.code}, service codes {codes}") from None
    if not payload.get("success"):
        raise RuntimeError(f"Cloudflare Secrets Store {method} did not report success")
    return payload["result"]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--wrangler", default="wrangler")
    parser.add_argument("--aws", default="aws")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    env = {**os.environ, "CI": "true", "WRANGLER_SEND_METRICS": "false", "CLOUDFLARE_ACCOUNT_ID": ACCOUNT,
           "AWS_PROFILE": "market-river", "AWS_REGION": "us-east-1", "AWS_DEFAULT_REGION": "us-east-1",
           "AWS_PAGER": "", "AWS_MAX_ATTEMPTS": "1"}
    for k in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_SECURITY_TOKEN", "AWS_ENDPOINT_URL", "AWS_ENDPOINT_URL_SSM", "AWS_ENDPOINT_URL_ECS", "AWS_ENDPOINT_URL_STS"):
        env.pop(k, None)
    token = invoke([args.wrangler, "auth", "token", "--json"], env).get("token")
    if not token:
        raise RuntimeError("Authenticate the deployment identity through Wrangler")
    current = request(token, "GET")
    matching = [o for o in current if o.get("name") == NAME and o.get("status") != "deleted"]
    if matching:
        if len(matching) != 1 or matching[0].get("status") != "active" or set(matching[0].get("scopes") or []) != {"workers"}:
            raise RuntimeError("Existing secret is not one active Workers-scoped item; refusing to update")
        print(f"{NAME}: already active; no value read or changed")
        return
    aws = args.aws
    acc = invoke([aws, "sts", "get-caller-identity", "--output", "json"], env)["Account"]
    if acc != AWS_ACCOUNT:
        raise RuntimeError("AWS identity does not match the Market River account")
    task = invoke([aws, "ecs", "describe-task-definition", "--task-definition", "market-river-generator", "--output", "json"], env)["taskDefinition"]
    keys = [s["valueFrom"] for c in task["containerDefinitions"] if c["name"]=="market-river-generator"
            for s in c.get("secrets",[]) if s["name"] == "REPLICATE_API_TOKEN"]
    if len(keys) != 1 or not re.fullmatch(f"arn:aws:ssm:us-east-1:{AWS_ACCOUNT}:parameter/[a-zA-Z0-9/_.-]+", keys[0]):
        raise RuntimeError("Unexpected source secret reference in the writer task")
    if not args.apply:
        print(f"Ready to transfer {NAME}; dry run did not decrypt AWS parameter or write Cloudflare")
        return
    data = invoke([aws, "ssm", "get-parameter", "--name", keys[0], "--with-decryption", "--output", "json"], env)["Parameter"]
    value = data.get("Value")
    if data.get("Type") != "SecureString" or data.get("ARN") != keys[0] or not isinstance(value, str) or not re.fullmatch(r"r8_[a-zA-Z0-9]+", value):
        raise RuntimeError("Source value is not the expected Replicate SecureString; no write")
    request(token,"POST",[{"name":NAME,"value":value,"scopes":["workers"],"comment":"Market River runtime only; seeded from the existing AWS ECS parameter."}])
    for _ in range(6):
        confirmed = [o for o in request(token, "GET") if o.get("name") == NAME and o.get("status") == "active" and set(o.get("scopes") or []) == {"workers"}]
        if len(confirmed) == 1:
            break
        time.sleep(2)
    else:
        raise RuntimeError("Secret creation was requested, but active metadata was not verified; inspect before retrying")
    print(f"{NAME}: active Workers-scoped metadata verified; value not printed")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, KeyError, ValueError, OSError, subprocess.TimeoutExpired) as e:
        if isinstance(e, RuntimeError):
            raise SystemExit(str(e)) from None
        raise SystemExit(f"Credential migration stopped: {type(e).__name__}") from None

