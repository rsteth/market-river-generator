"""Render the closed production Worker version from non-secret rollout inputs."""
from pathlib import Path
import json,re,sys
account,digest,out=sys.argv[1:]
if not re.fullmatch(r"[a-f0-9]{32}",account) or not re.fullmatch(rf"registry[.]cloudflare[.]com/{account}/market-river-native@sha256:[a-f0-9]{{64}}",digest):
    raise SystemExit("Supply target account and the tested immutable Market River image")
script="market-river-writer"
container=script+"-marketriverwriter"
edge=Path(__file__).resolve().parents[3]/"edge"
config={
    "name":script,"main":str(edge/"production-writer.mjs"),"account_id":account,
    "compatibility_date":"2026-11-28","workers_dev":False,"preview_urls":False,
    "triggers":{"crons":[]},
    "exports":{"MarketRiverWriter":{"type":"durable-object","storage":"sqlite","container":container},
               "ArchiveGateway":{"type":"worker"}},
    "durable_objects":{"bindings":[{"name":"WRITER","class_name":"MarketRiverWriter"}]},
    "containers":[{"name":container,"class_name":"MarketRiverWriter","scheduling_policy":"durable_object",
                   "images":{"base":{"image":digest}}}],
    "r2_buckets":[{"binding":"ARCHIVE","bucket_name":"market-river-archive"}],
    "secrets_store_secrets":[{"binding":"REPLICATE_API_TOKEN","store_id":"da61f9ea81714425bf353a71b5ac8630",
                              "secret_name":"MARKET_RIVER_REPLICATE_API_TOKEN"}],
    "vars":{"WRITER_MODE":"live","S3_BUCKET":"market-river-archive",
            "PUBLIC_BASE_URL":"https://market-river-archive.robin-stethem.workers.dev"},
}
Path(out).write_text(json.dumps(config)+"\n")

