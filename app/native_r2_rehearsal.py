"""No-provider scratch-bucket verification, invoked only from the private DO."""
from __future__ import annotations

import base64
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

from botocore.exceptions import ClientError

from app.config import Settings
from app.prompt_registry import load_active_prompt_template
from app.publish import FEED_PAIR_KEY, Publisher

FIXTURE_IMAGE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL5sAAAAASUVORK5CYII="
IMAGE_KEY = "images/2026/12/02/close-rehearsal-sunny.png"
META_KEY = "metadata/2026/12/02/close-rehearsal-sunny.json"
ITEM = {"image": IMAGE_KEY, "metadata": META_KEY}
PAIR = {"latest": {"items": [ITEM]}, "recent": {"items": [ITEM]}}


def verify():
    settings = Settings.from_env()
    phase = os.getenv("R2_REHEARSAL_PHASE")
    if (settings.image_provider != "none" or os.getenv("REPLICATE_API_TOKEN")
            or settings.s3_bucket != "market-river-archive-native-rehearsal"
            or not settings.r2_binding or phase not in {"first", "restart"}):
        raise RuntimeError("Unsafe rehearsal configuration")
    publisher = Publisher(settings)
    if load_active_prompt_template(settings).version != "rehearsal":
        raise RuntimeError("Fixture prompt mismatch")
    if publisher.read_json("prompts/river_city/versions/missing.txt") is not None:
        raise RuntimeError("Missing object semantics mismatch")

    def claim(run_id: str) -> bool:
        return publisher.claim_paid_slot(session_date="2026-12-02", slot="close", run_id=run_id)

    existing = publisher.read_json_with_version(FEED_PAIR_KEY)
    if phase == "restart":
        if claim("rehearsal-restart") or existing.payload != PAIR:
            raise RuntimeError("Restart failed to preserve the claim and pair")
        return

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(claim, ("rehearsal-first-a", "rehearsal-first-b")))
    if sum(results) != 1 or claim("rehearsal-third"):
        raise RuntimeError("Conditional paid claim did not enforce exactly one winner")
    with TemporaryDirectory() as tmp:
        image = Path(tmp) / "fixture.png"
        image.write_bytes(base64.b64decode(FIXTURE_IMAGE, validate=True))
        publisher.upload_file(image, IMAGE_KEY, "image/png")
    publisher.upload_json(ITEM, META_KEY)
    if existing.etag is None:
        raise RuntimeError("Initial pair missing ETag")
    publisher.upload_json(PAIR, FEED_PAIR_KEY, if_match=existing.etag)
    try:
        # Deliberately try different content so a stale acceptance is visible.
        publisher.upload_json({"latest": {}, "recent": {}}, FEED_PAIR_KEY, if_match=existing.etag)
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") != "PreconditionFailed":
            raise
    else:
        raise RuntimeError("Stale write unexpectedly succeeded")
    if publisher.read_json(FEED_PAIR_KEY) != PAIR:
        raise RuntimeError("Paired feed is inconsistent")


if __name__ == "__main__":
    verify()
