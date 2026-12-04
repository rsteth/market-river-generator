"""Compile a finite Worker calendar from the writer's pinned NYSE and schedule predicates."""
from __future__ import annotations

import argparse
from datetime import UTC, date, datetime, time, timedelta
import json
from pathlib import Path
import subprocess
from zoneinfo import ZoneInfo

from app.config import WEATHER_VARIANT_ORDER
from app.contracts import RunRequest
from app.run_id import deterministic_run_id
from app.session import MAX_SCHEDULE_DELAY, assess_slot

PACIFIC = ZoneInfo("America/Los_Angeles")
ROOT = Path(__file__).resolve().parents[1]
PIN = "5.4.0"


def candidate_times() -> dict[str, str]:
    command = (
        "import { pacificCandidateSlots } from './edge/market-clock.mjs';"
        "console.log(JSON.stringify(pacificCandidateSlots));"
    )
    return json.loads(subprocess.check_output(["node", "--input-type=module", "-e", command], cwd=ROOT))


def compile_calendar(start: date, end: date, candidates: dict[str, str]) -> dict:
    if not 28 <= (end - start).days <= 370:
        raise ValueError("expected 4–52 weeks of calendar coverage, with an exclusive end")
    events = []
    day = start
    while day < end:
        found = set()
        if day.weekday() < 5:
            for label, slot in sorted(candidates.items()):
                local = datetime.combine(day, time.fromisoformat(label), PACIFIC)
                instant = local.astimezone(UTC)
                decision = assess_slot(slot, instant, instant, exchange_relative_close=True)
                if decision.skip_reason is not None:
                    continue
                if slot in found or decision.session_date != day:
                    raise ValueError(f"unexpected writer schedule for {day}: {slot}")
                found.add(slot)
                scheduled_at = instant.isoformat().replace("+00:00", "Z")
                request = RunRequest(slot, WEATHER_VARIANT_ORDER, scheduled_at)
                events.append([day.isoformat(), slot, scheduled_at, deterministic_run_id(request, scheduled_at)])
        day += timedelta(days=1)
    return {
        "calendar": "NYSE",
        "version": PIN,
        "startAt": datetime.combine(start, time(), PACIFIC).astimezone(UTC).isoformat().replace("+00:00", "Z"),
        "endAt": datetime.combine(end, time(), PACIFIC).astimezone(UTC).isoformat().replace("+00:00", "Z"),
        "maxWriterDelayMs": int(MAX_SCHEDULE_DELAY.total_seconds() * 1000),
        "weather": list(WEATHER_VARIANT_ORDER),
        "events": events,
    }


def main():
    import pandas_market_calendars

    if pandas_market_calendars.__version__ != PIN:
        raise SystemExit(f"watchdog calendar requires the writer's pandas_market_calendars {PIN}")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", required=True, type=date.fromisoformat)
    parser.add_argument("--end", required=True, type=date.fromisoformat, help="exclusive Pacific date")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    payload = compile_calendar(args.start, args.end, candidate_times())
    encoded = json.dumps(payload, indent=2) + "\n"
    if args.output is None:
        print(encoded, end="")
    else:
        args.output.write_text(encoded, encoding="utf-8")


if __name__ == "__main__":
    main()
