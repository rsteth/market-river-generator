"""Private Cloudflare Container-to-R2 transport; never an S3 credential holder."""
from __future__ import annotations

import http.client
import os
import re
from io import BytesIO
from pathlib import Path
from urllib.parse import quote

from botocore.exceptions import ClientError

HOST = "market-river-storage.invalid"
PROTOCOL_HEADER = "X-Market-River-Storage"
PROTOCOL_VERSION = "1"
MAX_BODY_BYTES = 50 * 1024 * 1024
MAX_READ_BYTES = 4 * 1024 * 1024


class NativeR2Client:
    """Expose only the publisher's small S3-shaped subset, against one binding."""

    def __init__(self, bucket: str, nonce: str):
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,62}", bucket):
            raise ValueError("Invalid native R2 bucket label")
        if not re.fullmatch(r"[a-f0-9]{64}", nonce):
            raise ValueError("Private R2 intercept nonce unavailable")
        self.bucket = bucket
        self._nonce = nonce

    @classmethod
    def from_environment(cls, bucket: str | None) -> NativeR2Client:
        return cls(bucket or "", os.getenv("R2_INTERCEPT_NONCE", ""))

    def _request(self, method: str, key: str, body=None, headers=None) -> tuple[bytes, str | None]:
        conn = http.client.HTTPConnection(HOST, timeout=30)
        try:
            conn.request(method, "/v1/objects/" + quote(key, safe="/"), body=body, headers={
                "Authorization": "Bearer " + self._nonce, **(headers or {}),
            })
            with conn.getresponse() as response:
                # A missing or misconfigured intercept must not masquerade as
                # an absent object or a duplicate paid claim.
                if response.getheader(PROTOCOL_HEADER) != PROTOCOL_VERSION:
                    raise RuntimeError("Native R2 response was not from the private gateway")
                expected = 200 if method == "GET" else 204
                if response.status != expected:
                    code = {404: "NoSuchKey", 412: "PreconditionFailed"}.get(response.status)
                    if (response.status == 404 and method != "GET") or (
                        response.status == 412 and method != "PUT"
                    ):
                        code = None
                    raise ClientError({"Error": {"Code": code or str(response.status)}}, method)
                data = response.read(MAX_READ_BYTES + 1)
                if len(data) > MAX_READ_BYTES:
                    raise RuntimeError("Native R2 read exceeded the allowed size")
                return data, response.getheader("ETag")
        finally:
            conn.close()

    def _require_bucket(self, bucket: str) -> None:
        if bucket != self.bucket:
            raise ValueError("Native R2 client uses exactly one bucket")

    def get_object(self, *, Bucket: str, Key: str):
        self._require_bucket(Bucket)
        data, etag = self._request("GET", Key)
        return {"Body": BytesIO(data), "ETag": etag}

    def put_object(self, *, Bucket: str, Key: str, Body: bytes, ContentType: str,
                   IfMatch: str | None = None, IfNoneMatch: str | None = None):
        self._require_bucket(Bucket)
        if not 0 < len(Body) <= MAX_BODY_BYTES:
            raise ValueError("Native R2 write exceeds the allowed size")
        headers = {"Content-Type": ContentType, "Content-Length": str(len(Body))}
        if IfMatch is not None:
            headers["If-Match"] = IfMatch
        if IfNoneMatch is not None:
            headers["If-None-Match"] = IfNoneMatch
        return self._request("PUT", Key, Body, headers)

    def upload_file(self, filename: str, bucket: str, key: str, *, ExtraArgs):
        self._require_bucket(bucket)
        path = Path(filename)
        with path.open("rb") as body:
            size = os.fstat(body.fileno()).st_size
            if not 0 < size <= MAX_BODY_BYTES:
                raise ValueError("Native R2 upload exceeds the allowed size")
            return self._request("PUT", key, body, {
                "Content-Type": ExtraArgs["ContentType"], "Content-Length": str(size),
            })
