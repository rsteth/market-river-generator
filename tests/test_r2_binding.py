import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import MagicMock, patch

from botocore.exceptions import ClientError

from app.prompt_registry import load_active_prompt_template
from app.prompts import sha256_text
from app.publish import FEED_PAIR_KEY, Publisher
from app.r2_binding import HOST
from tests.helpers import make_settings


class NativeR2Tests(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.settings = make_settings(Path(tmp.name), s3_bucket="test", public_base_url="https://reader.example",
                                      r2_binding=True)
        present = patch.dict("os.environ", {"R2_INTERCEPT_NONCE": "a" * 64})
        present.start()
        self.addCleanup(present.stop)
        transport = patch("app.r2_binding.http.client.HTTPConnection")
        self.transport = transport.start()
        self.addCleanup(transport.stop)

    def response(self, status, payload=b"", etag=None, protocol="1"):
        result = MagicMock()
        result.status = status
        result.read.return_value = payload
        result.getheader.side_effect = {"X-Market-River-Storage": protocol, "ETag": etag}.get
        result.__enter__.return_value = result
        return result

    def test_only_private_gateway_and_exact_precondition_result_can_mark_duplicate(self):
        p = Publisher(self.settings)
        args = dict(session_date="2026-12-02", slot="close", run_id="test")
        self.transport.return_value.getresponse.side_effect = [
            self.response(204), self.response(412), self.response(502),
            self.response(412, protocol=None), TimeoutError("no response"),
        ]
        self.assertTrue(p.claim_paid_slot(**args))
        self.assertFalse(p.claim_paid_slot(**args))
        with self.assertRaises(ClientError):
            p.claim_paid_slot(**args)
        with self.assertRaisesRegex(RuntimeError, "not from the private gateway"):
            p.claim_paid_slot(**args)
        with self.assertRaises(TimeoutError):
            p.claim_paid_slot(**args)
        self.transport.assert_called_with(HOST, timeout=30)
        self.assertEqual(self.transport.call_count, 5)
        request = self.transport.return_value.request.call_args
        self.assertEqual(request.args, ("PUT", "/v1/objects/generation-claims/2026-12-02/close.json"))
        self.assertEqual(request.kwargs["headers"]["If-None-Match"], "*")

    def test_atomic_feed_preserves_opaque_etag_and_does_not_retry_unknown_write(self):
        publisher = Publisher(self.settings)
        initial = json.dumps({"latest": {"items": []}, "recent": {"items": []}}).encode()
        self.transport.return_value.getresponse.side_effect = [
            self.response(200, initial, '"opaque-1"'), TimeoutError("unknown write"),
        ]
        with self.assertRaises(TimeoutError):
            publisher.publish_feeds([], updated_at="2026-12-02T19:00:00Z")
        self.assertEqual(self.transport.call_count, 2)
        call = self.transport.return_value.request.call_args
        self.assertEqual(call.args[1], "/v1/objects/" + FEED_PAIR_KEY)
        self.assertEqual(call.kwargs["headers"]["If-Match"], '"opaque-1"')
        self.assertEqual(set(json.loads(call.kwargs["body"])), {"latest", "recent"})

    def test_prompt_lookup_checks_template_hash_and_uses_same_gateway(self):
        raw = "{weather} {time_of_day} {market_condition}"
        active = {"template_key": "prompts/river_city/versions/fixture.txt", "prompt_id": "river_city",
                  "version": "fixture", "sha256": sha256_text(raw)}
        for text, succeeds in ((raw, True), ("corrupt", False)):
            self.transport.return_value.getresponse.side_effect = [
                self.response(200, json.dumps(active).encode()), self.response(200, text.encode())]
            if succeeds:
                self.assertEqual(load_active_prompt_template(self.settings).text, raw)
            else:
                with self.assertRaisesRegex(RuntimeError, "hash mismatch"):
                    load_active_prompt_template(self.settings)

    def test_missing_pair_does_not_initialize_a_feed(self):
        publisher = Publisher(self.settings)
        self.transport.return_value.getresponse.return_value = self.response(404)
        with self.assertRaisesRegex(RuntimeError, "must be bootstrapped"):
            publisher.publish_feeds([], updated_at="2026-12-02T19:00:00Z")
        self.assertEqual(self.transport.call_count, 1)
