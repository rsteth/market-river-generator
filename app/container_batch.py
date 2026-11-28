"""Bounded, isolated provider burst probe; never opens a live feed or claims a slot."""
from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
import json
import logging
from pathlib import Path
import threading
from tempfile import TemporaryDirectory

from app.config import Settings, WEATHER_VARIANT_ORDER
from app.container_entrypoint import FixedMarket
from app.image_model import ReplicateImageProvider
from app.prompts import bundled_prompt_template, compose_prompt
from app.state import derive_visual_state

COUNT = 7


class ThrottleCounter(logging.Handler):
    def __init__(self):
        super().__init__()
        self.counts = {}
        self.current = threading.local()

    def emit(self, record):
        if record.getMessage() == "Replicate creation throttled":
            key = self.current.task
            self.counts[key] = self.counts.get(key, 0) + 1


def main():
    settings = replace(Settings.from_env(), image_provider="replicate")
    fixture = FixedMarket().fetch_snapshot()
    template = bundled_prompt_template()
    provider = ReplicateImageProvider(settings)
    counter = ThrottleCounter()
    logging.getLogger("app.image_model").addHandler(counter)

    with TemporaryDirectory() as temp:
        def render(i):
            counter.current.task = i
            weather = WEATHER_VARIANT_ORDER[i % len(WEATHER_VARIANT_ORDER)]
            state = derive_visual_state(fixture, weather_condition=weather, slot="close")
            prompt = compose_prompt(state, template=template)
            try:
                result = provider.generate_image(
                    prompt, f"weekend-batch-{i:02d}-{weather}", Path(temp), "close",
                    state.market_mood, state.volatility_mood,
                )
                body = result.path.read_bytes()
                if not (body[:4] == b"RIFF" and body[8:12] == b"WEBP" and len(body) <= 700_000):
                    raise ValueError("Unexpected test image format/size")
                return {"i": i, "weather": weather, "retries": counter.counts.get(i, 0),
                        "accepted": True, "webp": base64.b64encode(body).decode("ascii")}
            except Exception as exc:
                return {"i": i, "weather": weather, "retries": counter.counts.get(i, 0),
                        "accepted": False, "error_type": type(exc).__name__,
                        "http_status": getattr(exc, "status", None)}

        with ThreadPoolExecutor(max_workers=COUNT) as pool:
            print(json.dumps(list(pool.map(render, range(COUNT)))))


if __name__ == "__main__":
    main()
