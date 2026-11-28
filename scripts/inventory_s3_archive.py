"""Report recoverable public-artifact sizes; no S3 writes or restores."""
from __future__ import annotations

import argparse
from collections import defaultdict
import json
import re

import boto3

OBJECT = re.compile(
    r"(?P<prefix>images|metadata)/(?P<day>\d{4}/\d{2}/\d{2})/(?P<slot>open|midday|close)"
    r"-(?P<run>[a-z0-9]+)-(?P<weather>sunny|cloudy|rainy)\.(?P<ext>webp|png|jpe?g|json)"
)
WEATHERS = {"sunny", "cloudy", "rainy"}
RESTORE_REQUIRED = {"GLACIER", "DEEP_ARCHIVE"}


def summarize(items):
    latest = {}
    for row in items:
        key = row["Key"]
        if not OBJECT.fullmatch(key):
            continue
        previous = latest.get(key)
        if previous is None or row["LastModified"] > previous["LastModified"]:
            latest[key] = row
    groups = defaultdict(lambda: defaultdict(set))
    recoverable_bytes = hidden_bytes = current_bytes = restore_required_objects = 0
    for key, row in latest.items():
        if row.get("StorageClass") in RESTORE_REQUIRED:
            restore_required_objects += 1
            continue
        recoverable_bytes += row["Size"]
        if row.get("IsLatest"):
            current_bytes += row["Size"]
        else:
            hidden_bytes += row["Size"]
        match = OBJECT.fullmatch(key)
        group = tuple(match[k] for k in ("day", "slot", "run"))
        groups[group][match["prefix"]].add(match["weather"])
    complete = sum(
        types["images"] == WEATHERS and types["metadata"] == WEATHERS for types in groups.values()
    )
    return {
        "candidate_artifact_keys": len(latest),
        "complete_three_weather_groups": complete,
        "incomplete_groups": len(groups) - complete,
        "current_artifact_bytes": current_bytes,
        "older_artifact_bytes": hidden_bytes,
        "recoverable_artifact_bytes": recoverable_bytes,
        "restore_required_objects_excluded": restore_required_objects,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", default="market-river")
    parser.add_argument("--region", default="us-east-1")
    parser.add_argument("--bucket", required=True)
    args = parser.parse_args()
    client = boto3.Session(profile_name=args.profile, region_name=args.region).client("s3")
    paginator = client.get_paginator("list_object_versions")
    rows = (
        row for prefix in ("images/", "metadata/")
        for page in paginator.paginate(Bucket=args.bucket, Prefix=prefix)
        for row in page.get("Versions", [])
    )
    print(json.dumps(summarize(rows), indent=2))


if __name__ == "__main__":
    main()
