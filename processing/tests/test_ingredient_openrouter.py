import base64
import io
import json
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from peekaplate_processing.errors import ExtractionError
from peekaplate_processing.ingredient_icon_generation import generation_request
from peekaplate_processing.ingredient_openrouter import OpenRouterImageProvider


class OpenRouterTest(unittest.TestCase):
    def setUp(self):
        self.provider = OpenRouterImageProvider("synthetic-test-key")
        self.request = generation_request("coconut", provider=self.provider.name,
                                          model=self.provider.model)

    def response(self, item):
        return io.BytesIO(json.dumps({"data": [item]}).encode())

    def test_one_fixed_endpoint_request_and_exact_model_provenance(self):
        with patch("peekaplate_processing.ingredient_openrouter.build_opener") as opener:
            opener.return_value.open.return_value = self.response({
                "media_type": "image/png", "b64_json": base64.b64encode(b"png").decode()})
            self.assertEqual(self.provider.generate(self.request), b"png")
            opener.return_value.open.assert_called_once()
            request = opener.return_value.open.call_args.args[0]
            self.assertEqual(request.full_url, "https://openrouter.ai/api/v1/images")
            payload = json.loads(request.data)
            self.assertEqual(payload["model"], "google/gemini-3.1-flash-image")
            self.assertEqual(payload["n"], 1)
            self.assertEqual(payload["response_format"], "b64_json")
            self.assertNotIn("synthetic-test-key", json.dumps(self.request))

    def test_rejects_remote_urls_invalid_bytes_and_oversized_responses(self):
        for item in [
            {"media_type": "image/png", "url": "https://example.test/image"},
            {"media_type": "image/svg+xml", "b64_json": "YWJj"},
            {"media_type": "image/png", "b64_json": "!!!"},
            {"media_type": "image/png", "b64_json": ""},
            {"media_type": "image/png", "b64_json": "A" * 1_400_001},
        ]:
            with self.subTest(item=str(item)[:60]), patch(
                "peekaplate_processing.ingredient_openrouter.build_opener"
            ) as opener:
                opener.return_value.open.return_value = self.response(item)
                with self.assertRaises(ExtractionError):
                    self.provider.generate(self.request)

    def test_error_is_sanitized_and_never_retried(self):
        with patch("peekaplate_processing.ingredient_openrouter.build_opener") as opener:
            opener.return_value.open.side_effect = HTTPError(
                "https://openrouter.ai", 401, "synthetic-test-key", {}, None)
            with self.assertRaisesRegex(ExtractionError, "OpenRouter image request failed") as error:
                self.provider.generate(self.request)
            self.assertNotIn("synthetic-test-key", str(error.exception))
            opener.return_value.open.assert_called_once()

    def test_mismatch_and_missing_key_fail_before_request(self):
        with self.assertRaises(ValueError):
            OpenRouterImageProvider(None)
        with patch("peekaplate_processing.ingredient_openrouter.build_opener") as opener:
            other = generation_request("coconut", provider="gemini", model="test")
            with self.assertRaises(ValueError):
                self.provider.generate(other)
            opener.assert_not_called()
