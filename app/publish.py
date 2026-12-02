from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

from app.config import Settings
from app.contracts import FailureMetadata, ManifestItem, PipelineRunArtifact, RunMetadata
from app.manifest import update_latest_manifest_items, update_recent_manifest_items
from app.retry import retry_call
from app.r2_binding import NativeR2Client


LATEST_KEY = "manifests/latest.json"
RECENT_KEY = "manifests/recent.json"
FEED_PAIR_KEY = "manifests/current.json"


@dataclass(frozen=True)
class PublishedObject:
    key: str
    url: str


@dataclass(frozen=True)
class VersionedJson:
    payload: dict[str, Any] | None
    etag: str | None = None


@dataclass(frozen=True)
class PublishResult:
    image: PublishedObject | None
    metadata: PublishedObject
    latest: PublishedObject


@dataclass(frozen=True)
class StagedPublishResult:
    image: PublishedObject | None
    metadata: PublishedObject
    manifest_item: ManifestItem


def object_storage_client(settings: Settings):
    if settings.r2_binding:
        return NativeR2Client.from_environment(settings.s3_bucket)
    if settings.r2_s3_endpoint:
        return boto3.client(
            "s3", region_name="auto", endpoint_url=settings.r2_s3_endpoint,
            config=Config(
                s3={"addressing_style": "path"},
                request_checksum_calculation="when_required",
                response_checksum_validation="when_required",
            ),
        )
    return boto3.client("s3", region_name=settings.aws_region)


class Publisher:
    def __init__(self, settings: Settings):
        self.settings = settings
        self._s3 = object_storage_client(settings) if settings.s3_bucket else None

    def publish_success(
        self,
        *,
        metadata: RunMetadata,
        image_path: Path | None,
        image_content_type: str | None,
        image_format: str | None,
    ) -> PublishResult:
        staged = self.stage_success(
            metadata=metadata,
            image_path=image_path,
            image_content_type=image_content_type,
            image_format=image_format,
        )
        latest, _ = self.publish_feeds([staged.manifest_item], updated_at=metadata.created_at)
        return PublishResult(image=staged.image, metadata=staged.metadata, latest=latest)

    def stage_success(
        self,
        *,
        metadata: RunMetadata,
        image_path: Path | None,
        image_content_type: str | None,
        image_format: str | None,
    ) -> StagedPublishResult:
        slot = metadata.slot
        date_path = _date_path(metadata.session_date or metadata.created_at)
        run_id = metadata.run_id

        image_obj = None
        if image_path is not None and image_format is not None:
            image_key = f"images/{date_path}/{slot}-{run_id}.{image_format}"
            image_obj = self.upload_file(image_path, image_key, image_content_type or "application/octet-stream")
            metadata = metadata.with_outputs(image_s3_key=image_key, image_url=image_obj.url)

        metadata_key = f"metadata/{date_path}/{slot}-{run_id}.json"
        metadata = metadata.with_outputs(metadata_s3_key=metadata_key, metadata_url=self.url_for_key(metadata_key))
        metadata_obj = self.upload_json(metadata.to_dict(), metadata_key)

        manifest_item = ManifestItem.from_run_metadata(metadata, image_url=image_obj.url if image_obj else None, metadata_url=metadata_obj.url)
        return StagedPublishResult(image=image_obj, metadata=metadata_obj, manifest_item=manifest_item)

    def publish_feeds(
        self, items: list[ManifestItem], *, updated_at: str,
    ) -> tuple[PublishedObject, PublishedObject]:
        if not self.settings.atomic_feed_storage:
            return (
                self.publish_latest_manifest(items, updated_at=updated_at),
                self.publish_recent_manifest(items, updated_at=updated_at),
            )

        existing = self.read_json_with_version(FEED_PAIR_KEY)
        if existing.payload is None:
            raise RuntimeError("R2 feed pair must be bootstrapped from the verified source feeds")
        previous = existing.payload
        if not all(isinstance(previous.get(name), dict) for name in ("latest", "recent")) or not existing.etag:
            raise RuntimeError("R2 feed pair is invalid or missing its write condition")
        pair = {
            "latest": update_latest_manifest_items(previous["latest"], items, updated_at=updated_at),
            "recent": update_recent_manifest_items(previous["recent"], items, updated_at=updated_at),
        }
        self.upload_json(pair, FEED_PAIR_KEY, if_match=existing.etag)
        return PublishedObject(LATEST_KEY, self.url_for_key(LATEST_KEY)), PublishedObject(RECENT_KEY, self.url_for_key(RECENT_KEY))

    def publish_latest_manifest(self, items: list[ManifestItem], *, updated_at: str) -> PublishedObject:
        existing = self.read_json_with_version(LATEST_KEY)
        latest = update_latest_manifest_items(existing.payload, items, updated_at=updated_at)
        if self._s3:
            return self.upload_json(
                latest,
                LATEST_KEY,
                if_match=existing.etag,
                if_none_match="*" if existing.etag is None else None,
            )
        return self.upload_json(latest, LATEST_KEY)

    def publish_recent_manifest(self, items: list[ManifestItem], *, updated_at: str) -> PublishedObject:
        existing = self.read_json_with_version(RECENT_KEY)
        recent = update_recent_manifest_items(existing.payload, items, updated_at=updated_at)
        if self._s3:
            return self.upload_json(
                recent,
                RECENT_KEY,
                if_match=existing.etag,
                if_none_match="*" if existing.etag is None else None,
            )
        return self.upload_json(recent, RECENT_KEY)

    def publish_failure(self, metadata: FailureMetadata | dict[str, Any]) -> PublishedObject:
        payload = metadata.to_dict() if isinstance(metadata, FailureMetadata) else metadata
        created_at = payload["created_at"]
        date_path = _date_path(created_at)
        key = f"failures/{date_path}/{payload['slot']}-{payload['run_id']}.json"
        return self.upload_json(payload, key)

    def publish_pipeline_run(self, artifact: PipelineRunArtifact) -> PublishedObject:
        date_path = _date_path(artifact.created_at)
        key = f"pipeline-runs/{date_path}/{artifact.slot}-{artifact.run_id}.json"
        return self.upload_json(artifact.to_dict(), key)

    def claim_paid_slot(self, *, session_date: str, slot: str, run_id: str) -> bool:
        key = f"generation-claims/{session_date}/{slot}.json"
        body = json.dumps({"run_id": run_id}).encode()
        if self._s3:
            try:
                self._s3.put_object(
                    Bucket=self.settings.s3_bucket,
                    Key=key,
                    Body=body,
                    ContentType="application/json",
                    IfNoneMatch="*",
                )
            except ClientError as exc:
                if exc.response.get("Error", {}).get("Code") in {"PreconditionFailed", "412"}:
                    return False
                # A conflict, denied access, or an ambiguous transport outcome must not authorize a paid call.
                raise
        else:
            # A local worker has no durable cross-host lock and must not dispatch paid scheduled work.
            raise RuntimeError("paid generation requires durable object storage for a slot claim")
        return True

    def upload_file(self, source: Path, key: str, content_type: str) -> PublishedObject:
        if self._s3:
            retry_call(
                "s3 upload file",
                lambda: self._s3.upload_file(
                    str(source),
                    self.settings.s3_bucket,
                    key,
                    ExtraArgs={"ContentType": content_type},
                ),
            )
        else:
            destination = self.settings.output_dir / "published" / key
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(source.read_bytes())
        return PublishedObject(key=key, url=self.url_for_key(key))

    def upload_json(
        self,
        payload: dict[str, Any],
        key: str,
        *,
        if_match: str | None = None,
        if_none_match: str | None = None,
    ) -> PublishedObject:
        body = json.dumps(payload, indent=2, sort_keys=True, default=str).encode("utf-8")
        if self._s3:
            put_args: dict[str, Any] = {
                "Bucket": self.settings.s3_bucket,
                "Key": key,
                "Body": body,
                "ContentType": "application/json",
            }
            if if_match is not None:
                put_args["IfMatch"] = if_match
            if if_none_match is not None:
                put_args["IfNoneMatch"] = if_none_match
            if self.settings.r2_binding and (if_match is not None or if_none_match is not None):
                # A timed-out CAS may already have committed. Retrying would turn
                # its unknown result into a misleading precondition failure.
                self._s3.put_object(**put_args)
            else:
                retry_call("object storage put json", lambda: self._s3.put_object(**put_args))
        else:
            destination = self.settings.output_dir / "published" / key
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(body)
        return PublishedObject(key=key, url=self.url_for_key(key))

    def read_json(self, key: str) -> dict[str, Any] | None:
        return self.read_json_with_version(key).payload

    def read_json_with_version(self, key: str) -> VersionedJson:
        if self._s3:
            try:
                response = self._s3.get_object(Bucket=self.settings.s3_bucket, Key=key)
            except ClientError as exc:
                if exc.response.get("Error", {}).get("Code") in {"NoSuchKey", "404"}:
                    return VersionedJson(payload=None)
                raise
            return VersionedJson(
                payload=json.loads(response["Body"].read()),
                etag=response.get("ETag"),
            )

        source = self.settings.output_dir / "published" / key
        if not source.exists():
            return VersionedJson(payload=None)
        return VersionedJson(payload=json.loads(source.read_text(encoding="utf-8")))

    def url_for_key(self, key: str) -> str:
        if self.settings.public_base_url:
            return f"{self.settings.public_base_url}/{key}"
        if self.settings.s3_bucket:
            return f"https://{self.settings.s3_bucket}.s3.{self.settings.aws_region}.amazonaws.com/{key}"
        return str((self.settings.output_dir / "published" / key).resolve())


def _date_path(created_at: str) -> str:
    parsed = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
    return parsed.strftime("%Y/%m/%d")
