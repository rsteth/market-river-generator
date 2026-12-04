"""Pure identity contract shared by publication and its verifier."""

import hashlib

from app.contracts import RunRequest
from app.session import NEW_YORK, parse_timestamp


def deterministic_run_id(request: RunRequest, created_at: str) -> str:
    date = parse_timestamp(request.scheduled_at or created_at).astimezone(NEW_YORK).date().isoformat()
    weather = ",".join(request.weather_conditions)
    return hashlib.sha256(f"{date}:{request.slot}:{weather}".encode("utf-8")).hexdigest()[:12]
