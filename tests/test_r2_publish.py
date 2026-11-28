from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from app.publish import FEED_PAIR_KEY, LATEST_KEY, RECENT_KEY, Publisher
from tests.helpers import make_settings


class R2FeedTests(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.config = make_settings(Path(temp.name), s3_bucket="test",
                                    public_base_url="https://feed.example",
                                    r2_s3_endpoint="https://" + "a" * 32 + ".r2.cloudflarestorage.com")

    def test_one_conditional_update_with_both_feed_views(self):
        with patch("app.publish.boto3.client") as client:
            publisher = Publisher(self.config)
        self.assertEqual(client.call_args.kwargs["region_name"], "auto")
        self.assertEqual(client.call_args.kwargs["endpoint_url"], self.config.r2_s3_endpoint)
        mock = client.return_value
        mock.get_object.return_value = {
            "Body": BytesIO(b'{"latest":{"items":[]},"recent":{"items":[]}}'), "ETag": '"prior"',
        }
        latest, recent = publisher.publish_feeds([], updated_at="2026-11-28T20:00:00Z")
        self.assertEqual((latest.key, recent.key), (LATEST_KEY, RECENT_KEY))
        mock.put_object.assert_called_once()
        kwargs = mock.put_object.call_args.kwargs
        self.assertEqual(kwargs["Key"], FEED_PAIR_KEY)
        self.assertEqual(kwargs["IfMatch"], '"prior"')
        self.assertEqual(set(json.loads(kwargs["Body"])), {"latest", "recent"})

    def test_rejects_missing_or_unversioned_pair_without_writing(self):
        with patch("app.publish.boto3.client") as client:
            publisher = Publisher(self.config)
        mock = client.return_value
        for body in (b'{}', b'{"latest":{},"recent":{}}'):
            mock.get_object.return_value = {"Body": BytesIO(body)}
            with self.assertRaisesRegex(RuntimeError, "feed pair"):
                publisher.publish_feeds([], updated_at="2026-11-28T20:00:00Z")
        mock.put_object.assert_not_called()

    def test_does_not_allow_a_general_s3_destination(self):
        with self.assertRaises(ValueError):
            make_settings(Path("."), s3_bucket="test", public_base_url="https://feed.example",
                          r2_s3_endpoint="https://private.example")
