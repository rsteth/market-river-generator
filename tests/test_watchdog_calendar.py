from datetime import UTC, date, datetime
from unittest import TestCase
from unittest.mock import patch

from app.config import WEATHER_VARIANT_ORDER
from app.contracts import RunRequest
from app.run_id import deterministic_run_id
from scripts.build_watchdog_calendar import candidate_times, compile_calendar


class WatchdogCalendarTest(TestCase):
    def test_compiler_uses_same_session_predicate_and_run_identity(self):
        def calendar_day(day):
            if day == date(2026, 11, 26):
                return None
            early = day == date(2026, 11, 27)
            # Clock fixtures: the production assessment function is unchanged.
            return datetime(day.year, day.month, day.day, 14, 30, tzinfo=UTC), datetime(
                day.year, day.month, day.day, 18 if early else 21, tzinfo=UTC
            )
        with patch("app.session._session_hours", side_effect=calendar_day):
            bundle = compile_calendar(date(2026, 11, 11), date(2026, 12, 15), candidate_times())
        events = {day: [row for row in bundle["events"] if row[0] == day] for day in (
            "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28",
        )}
        self.assertEqual([row[1] for row in events["2026-11-25"]], ["open", "midday", "close"])
        self.assertEqual(events["2026-11-26"], [])
        self.assertEqual([row[1] for row in events["2026-11-27"]], ["open", "close"])
        self.assertEqual(events["2026-11-27"][1][2], "2026-11-27T18:20:00Z")
        self.assertEqual(events["2026-11-28"], [])
        for _, slot, timestamp, base_id in bundle["events"]:
            self.assertEqual(deterministic_run_id(RunRequest(slot, WEATHER_VARIANT_ORDER, timestamp), timestamp), base_id)

    def test_insufficient_calendar_coverage_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "calendar coverage"):
            compile_calendar(date(2026, 11, 24), date(2026, 11, 30), {})
