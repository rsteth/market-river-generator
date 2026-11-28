from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, call, patch

from replicate.exceptions import ReplicateError

from app.image_model import ReplicateImageProvider, _create_replicate_prediction
from app.prompts import PromptResult
from tests.helpers import make_settings


class ReplicateCreationTests(TestCase):
    def test_retries_explicit_creation_429_with_fixed_bound(self):
        prediction = Mock(status="succeeded")
        with (
            patch("replicate.model.ModelsPredictions.create", side_effect=[
                ReplicateError(status=429), ReplicateError(status=429), prediction,
            ]) as create,
            patch("app.image_model.time.sleep") as sleep,
            self.assertLogs("app.image_model", level="WARNING"),
        ):
            self.assertIs(_create_replicate_prediction("owner/model", {"prompt": "river"}), prediction)
        self.assertEqual(create.call_args_list, [call(model="owner/model", input={"prompt": "river"}, wait=True)] * 3)
        self.assertEqual(sleep.call_args_list, [call(3), call(10)])

    def test_persistent_throttle_stops_after_three_creation_attempts(self):
        with (
            patch("replicate.model.ModelsPredictions.create", side_effect=ReplicateError(status=429)) as create,
            patch("app.image_model.time.sleep") as sleep,
            self.assertLogs("app.image_model", level="WARNING"),
            self.assertRaises(ReplicateError),
        ):
            _create_replicate_prediction("owner/model", {})
        self.assertEqual(create.call_count, 3)
        self.assertEqual(sleep.call_count, 2)

    def test_non_429_creation_error_is_not_replayed(self):
        with (
            patch("replicate.model.ModelsPredictions.create", side_effect=ReplicateError(status=503)) as create,
            patch("app.image_model.time.sleep") as sleep,
            self.assertRaises(ReplicateError),
        ):
            _create_replicate_prediction("owner/model", {})
        create.assert_called_once()
        sleep.assert_not_called()

    def test_accepted_prediction_is_never_recreated_after_poll_throttle(self):
        prediction = Mock()
        prediction.wait.side_effect = ReplicateError(status=429)
        with TemporaryDirectory() as folder, patch(
            "replicate.model.ModelsPredictions.create", return_value=prediction,
        ) as create, patch("app.image_model.time.sleep") as sleep:
            root = Path(folder)
            prompt = Mock(spec=PromptResult, positive_prompt="A river", negative_prompt="Text")
            provider = ReplicateImageProvider(make_settings(root))
            with self.assertRaises(ReplicateError):
                provider.generate_image(prompt, "test", root, "close", "neutral", "neutral")
        prediction.wait.assert_called_once()
        create.assert_called_once()
        sleep.assert_not_called()

    def test_pinned_custom_version_uses_version_endpoint(self):
        with patch("replicate.predictions.create") as create:
            self.assertIs(_create_replicate_prediction("owner/model:test-version", {}), create.return_value)
        create.assert_called_once_with(version="test-version", input={}, wait=True)
