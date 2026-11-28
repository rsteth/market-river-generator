"""One-run entry point for an isolated Docker render fixture.

The fixture never reads an account or sends a request to a paid provider.
"""
from __future__ import annotations

from dataclasses import dataclass, replace
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from app.config import Settings, WEATHER_VARIANT_ORDER
from app.contracts import MarketSnapshot, RunRequest
from app.pipeline import default_dependencies, run_pipeline


FIXTURE_TIME = "2026-11-27T18:20:00Z"


@dataclass(frozen=True)
class FixedMarket:
    def fetch_snapshot(self) -> MarketSnapshot:
        return MarketSnapshot.from_mapping({
            "as_of": "2026-11-27T18:00:00Z",
            "source": "synthetic fixture",
            "instruments": {
                "SPY": {"last": 100, "previous_close": 99, "change_pct": 1.01, "as_of": "2026-11-27T05:00:00Z"},
                "QQQ": {"last": 110, "previous_close": 108, "change_pct": 1.85, "as_of": "2026-11-27T05:00:00Z"},
                "^VIX": {"last": 20, "previous_close": 21, "change_pct": -4.76, "as_of": "2026-11-27T05:00:00Z"},
            },
            "summary": {"spy_change_pct": 1.01, "qqq_change_pct": 1.85, "vix_change_pct": -4.76, "avg_risk_change_pct": 1.43},
        })


def main() -> int:
    with TemporaryDirectory() as tmp:
        settings = replace(
            Settings.from_env(), output_dir=Path(tmp), image_provider="mock",
            s3_bucket=None, r2_s3_endpoint=None, public_base_url=None,
        )
        dependencies = replace(default_dependencies(settings), market_data=FixedMarket(), now=lambda: FIXTURE_TIME)
        result = run_pipeline(RunRequest("close", WEATHER_VARIANT_ORDER, FIXTURE_TIME), dependencies)
        if not result.succeeded or tuple(v.weather for v in result.variants) != WEATHER_VARIANT_ORDER:
            return 1
        root = settings.output_dir / "published"
        for name in ("latest", "recent"):
            feed = json.loads((root / f"manifests/{name}.json").read_text())
            if len(feed["items"]) != 3:
                return 1
        if not all(v.image_key and (root / v.image_key).stat().st_size > 0 for v in result.variants):
            return 1
        print("Synthetic early-close fixture passed: sunny/cloudy/rainy staged; both manifests complete")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
