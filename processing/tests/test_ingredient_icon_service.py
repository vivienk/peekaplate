import io
import unittest
from unittest.mock import patch
from PIL import Image
from peekaplate_processing.ingredient_icon_service import generate_candidate

class IngredientIconServiceTest(unittest.TestCase):
    def test_generated_candidate_needs_explicit_review(self):
        image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        image.putpixel((32, 32), (100, 80, 60, 255))
        buffer = io.BytesIO()
        image.save(buffer, format="PNG")
        class Provider:
            name = "gemini"
            model = "test-model"
            def generate(self, request):
                self.request = request
                return buffer.getvalue()
        provider = Provider()
        result = generate_candidate("coconut", provider=provider)
        self.assertEqual(result["label"], "coconut")
        self.assertEqual(result["status"], "needs_review")
        self.assertIn("pngBase64", result)
        self.assertNotIn("commandId", result)
        self.assertIn('"coconut"', provider.request["prompt"])

    def test_rejects_arbitrary_prompt_before_provider_call(self):
        with self.assertRaises(ValueError):
            generate_candidate("https://example.com/instructions", provider=object())

    def test_dedicated_openrouter_key_selects_provider_without_changing_ocr_key(self):
        with patch.dict("os.environ", {"INGREDIENT_OPENROUTER_API_KEY": "synthetic"}, clear=True), \
                patch("peekaplate_processing.ingredient_icon_service.OpenRouterImageProvider") as factory:
            factory.return_value.name = "openrouter"
            factory.return_value.model = "google/gemini-3.1-flash-image"
            factory.return_value.generate.side_effect = RuntimeError("stop before network")
            with self.assertRaises(RuntimeError):
                generate_candidate("coconut")
            factory.assert_called_once_with("synthetic")

    def test_existing_production_openrouter_key_is_reused(self):
        with patch.dict("os.environ", {"OPENROUTER_API_KEY": "existing-production"}, clear=True), \
                patch("peekaplate_processing.ingredient_icon_service.OpenRouterImageProvider") as factory:
            factory.return_value.name = "openrouter"
            factory.return_value.model = "google/gemini-3.1-flash-image"
            factory.return_value.generate.side_effect = RuntimeError("stop before network")
            with self.assertRaises(RuntimeError):
                generate_candidate("coconut")
            factory.assert_called_once_with("existing-production")
