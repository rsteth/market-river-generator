"""Copy exactly the existing public feed and its referenced artifacts, never private S3."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
from urllib.request import HTTPRedirectHandler, build_opener

ORIGIN = "https://market-river-generator-089089716476-dev.s3.us-east-1.amazonaws.com"
MANIFESTS = ("manifests/latest.json", "manifests/recent.json")
PUBLIC_ASSET = re.compile(
    r"(?:images/\d{4}/\d{2}/\d{2}/(?:open|midday|close)-[a-z0-9-]+\.(?:webp|png|jpe?g)"
    r"|metadata/\d{4}/\d{2}/\d{2}/(?:open|midday|close)-[a-z0-9-]+\.json)"
)
MAX_ASSET_BYTES = 8 * 1024 * 1024
MAX_ITEMS = 200


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def download(key: str) -> bytes:
    with build_opener(NoRedirect()).open(f"{ORIGIN}/{key}", timeout=10) as response:
        data = response.read(MAX_ASSET_BYTES + 1)
    if len(data) > MAX_ASSET_BYTES:
        raise ValueError(f"Asset exceeds preview limit: {key}")
    return data


def linked_assets(manifests: list[bytes]) -> set[str]:
    keys = set()
    for raw in manifests:
        data = json.loads(raw)
        items = data.get("items") if isinstance(data, dict) else data
        if not isinstance(items, list) or not 1 <= len(items) <= MAX_ITEMS:
            raise ValueError("Unexpected public manifest size")
        for item in items:
            for field in ("image_url", "metadata_url"):
                url = item[field]
                if not isinstance(url, str) or not url.startswith(ORIGIN + "/"):
                    raise ValueError(f"Unexpected {field} origin")
                key = url[len(ORIGIN) + 1:]
                prefix = "images/" if field == "image_url" else "metadata/"
                if not key.startswith(prefix) or not PUBLIC_ASSET.fullmatch(key):
                    raise ValueError(f"Unexpected {field} path")
                keys.add(key)
    return keys


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    if args.destination.exists():
        raise SystemExit("Destination must not already exist")
    assets = {key: download(key) for key in MANIFESTS}
    keys = sorted(linked_assets(list(assets.values())))
    with ThreadPoolExecutor(max_workers=6) as pool:
        assets.update(zip(keys, pool.map(download, keys), strict=True))
    # A scheduled S3 publisher must not change underneath the export.
    if any(assets[key] != download(key) for key in MANIFESTS):
        raise SystemExit("Source changed while copying; take a fresh snapshot")
    for key, content in assets.items():
        path = args.destination / key
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    (args.destination / "index.html").write_text(
        '<!doctype html><html lang="en"><meta charset="utf-8"><title>Market River archive preview</title>'
        '<h1>Market River archive preview</h1><p>This frozen copy contains only already-published snapshots. '
        'It does not publish new renders.</p><ul><li><a href="/manifests/latest.json">Latest feed</a></li>'
        '<li><a href="/manifests/recent.json">Recent feed</a></li></ul></html>',
        encoding="utf-8",
    )
    sha = {key: hashlib.sha256(body).hexdigest() for key, body in sorted(assets.items())}
    print(json.dumps({"files": len(assets), "bytes": sum(map(len, assets.values())), "sha256": sha}, indent=2))


if __name__ == "__main__":
    main()
