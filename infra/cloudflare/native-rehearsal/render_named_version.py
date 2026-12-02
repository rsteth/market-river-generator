"""Generate Wrangler named-image metadata for the isolated native probe.

Wrangler prepares the immutable image; Terraform owns the resources,
version promotion and cron. This generator cannot produce a public or
credential-bearing configuration.
"""
from pathlib import Path
from datetime import datetime, timedelta, timezone
import json, re, sys

account, digest, run, expiry, out = sys.argv[1:]
if not re.fullmatch(r"[a-f0-9]{32}", account) or not re.fullmatch(r"[a-f0-9]{32}", run):
    raise SystemExit("Invalid account or run ID")
if not re.fullmatch(rf"registry[.]cloudflare[.]com/{account}/market-river-native@sha256:[a-f0-9]{{64}}", digest):
    raise SystemExit("Use a digest of the tested Market River registry image")
stamp = datetime.fromisoformat(expiry.replace("Z", "+00:00"))
if not timedelta(0) < stamp - datetime.now(timezone.utc) <= timedelta(minutes=15):
    raise SystemExit("Invalid rehearsal window")
worker="market-river-native-rehearsal"
named=worker+"-marketriverwriter"
bucket="market-river-archive-native-rehearsal"
edge=Path(__file__).resolve().parents[3]/"edge"
config={
    "name":worker,"account_id":account,"main":str(edge/"production-writer.mjs"),
    "compatibility_date":"2026-11-28","workers_dev":False,"preview_urls":False,
    "triggers":{"crons":[]},"observability":{"enabled":True},
    "exports":{"MarketRiverWriter":{"type":"durable-object","storage":"sqlite","container":named},
               "ArchiveGateway":{"type":"worker"}},
    "containers":[{"name":named,"class_name":"MarketRiverWriter","scheduling_policy":"durable_object",
                   "images":{"base":{"image":digest}}}],
    "r2_buckets":[{"binding":"ARCHIVE","bucket_name":bucket}],
    "vars":{"WRITER_MODE":"rehearsal","S3_BUCKET":bucket,
            "REHEARSAL_RUN_ID":run,"REHEARSAL_EXPIRES_AT":expiry},
}
Path(out).write_text(json.dumps(config)+"\n")

