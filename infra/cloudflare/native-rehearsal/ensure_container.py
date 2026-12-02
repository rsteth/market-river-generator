"""Register exactly the declared synthetic Container app, using runner OAuth."""
from __future__ import annotations
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

SCRIPT = "market-river-native-rehearsal"
APP = SCRIPT + "-marketriverwriter"
CLASS = "MarketRiverWriter"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def main(account):
    if not re.fullmatch("[a-f0-9]{32}", account):
        raise RuntimeError("Invalid account ID")
    token = os.environ.get("CLOUDFLARE_API_TOKEN")
    if not token:
        raise RuntimeError("Cloudflare runner authentication required")
    origin = "https://api.cloudflare.com/client/v4/accounts/" + account
    opener = urllib.request.build_opener(NoRedirect)

    def api(path, payload=None):
        req = urllib.request.Request(origin + path,
            headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
            data=json.dumps(payload).encode() if payload is not None else None)
        try:
            with opener.open(req, timeout=20) as res:
                data = json.load(res)
        except urllib.error.HTTPError as e:
            codes = []
            try:
                codes = [v["code"] for v in json.load(e).get("errors", []) if isinstance(v.get("code"), int)]
            except (KeyError, ValueError, TypeError):
                pass
            raise RuntimeError(f"Synthetic Container control API HTTP {e.code}; service codes {codes}") from None
        if not data.get("success"):
            raise RuntimeError("Synthetic Container API did not report success")
        return data["result"]

    namespace_path = "/workers/durable_objects/namespaces?" + urllib.parse.urlencode({"script": SCRIPT, "per_page": 100})
    namespaces = [n for n in api(namespace_path) if n.get("script") == SCRIPT and n.get("class") == CLASS]
    if len(namespaces) != 1 or not re.fullmatch("[a-f0-9]{32}", namespaces[0].get("id", "")):
        raise RuntimeError("Expected one provisioned scratch namespace; refusing to create application")
    namespace = namespaces[0]["id"]
    path = "/containers/applications"

    def matching(rows):
        if isinstance(rows,dict):
            rows=rows.get("applications", [])
        return [v for v in rows if v.get("name") == APP or (v.get("durable_objects") or {}).get("namespace_id") == namespace]

    exists = matching(api(path))
    if not exists:
        api(path, {"name":APP,"durable_objects":{"namespace_id":namespace},
                   "scheduling_policy":"durable_object","observability":{"logs":{"enabled":False}}})
        exists = matching(api(path))
    if len(exists) != 1 or exists[0].get("name") != APP or exists[0].get("scheduling_policy") != "durable_object" or (exists[0].get("durable_objects") or {}).get("namespace_id") != namespace:
        raise RuntimeError("Scratch application readback inconsistent; no cron should be armed")
    print("Verified isolated Durable Object Container application; no instance was started.")


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except (RuntimeError, OSError, KeyError, ValueError) as e:
        raise SystemExit(str(e) if isinstance(e, RuntimeError) else f"Scratch Container check failed: {type(e).__name__}") from None

