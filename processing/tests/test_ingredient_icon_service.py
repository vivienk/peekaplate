import base64
import io
import json
import unittest
from unittest.mock import patch
from PIL import Image
from peekaplate_processing.errors import ExtractionError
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
        with patch("peekaplate_processing.cutout.automatic_mask") as cutout:
            result = generate_candidate("coconut", provider=provider)
        cutout.assert_not_called()
        self.assertEqual(result["label"], "coconut")
        self.assertEqual(result["status"], "needs_review")
        self.assertIn("pngBase64", result)
        self.assertNotIn("commandId", result)
        self.assertIn('"coconut"', provider.request["prompt"])

    def test_ocr_provider_opaque_png_becomes_a_private_review_candidate(self):
        image = Image.new("RGB", (64, 64), "white")
        image.paste((100, 80, 60), (16, 16, 48, 48))
        buffer = io.BytesIO()
        image.save(buffer, format="PNG")
        mask = Image.new("L", image.size)
        mask.paste(255, (16, 16, 48, 48))
        mask_buffer = io.BytesIO()
        mask.save(mask_buffer, format="PNG")
        response = {"data": [{"media_type": "image/png",
                              "b64_json": base64.b64encode(buffer.getvalue()).decode()}]}

        with patch.dict("os.environ", {"OPENROUTER_API_KEY": "synthetic"}, clear=True), \
                patch("peekaplate_processing.ingredient_openrouter.build_opener") as opener, \
                patch("peekaplate_processing.cutout.automatic_mask",
                      return_value=(mask_buffer.getvalue(), {})) as cutout:
            opener.return_value.open.return_value = io.BytesIO(json.dumps(response).encode())
            result = generate_candidate("coconut")

        opener.return_value.open.assert_called_once()
        cutout.assert_called_once()
        self.assertEqual(cutout.call_args.kwargs["timeout"], 20)
        self.assertEqual(result["status"], "needs_review")
        self.assertEqual(result["label"], "coconut")
        self.assertIn("google/gemini-3.1-flash-image", result["recipe"])
        with Image.open(io.BytesIO(base64.b64decode(result["pngBase64"]))) as candidate:
            self.assertEqual(candidate.format, "PNG")
            self.assertEqual(candidate.getpixel((0, 0))[3], 0)
            self.assertEqual(candidate.getpixel((32, 32)), (100, 80, 60, 255))

    def test_cutout_failure_keeps_opaque_bytes_out_of_review(self):
        buffer = io.BytesIO()
        with Image.new("RGB", (64, 64), "white") as image:
            image.save(buffer, format="PNG")
        with patch.dict("os.environ", {"OPENROUTER_API_KEY": "synthetic"}, clear=True), \
                patch("peekaplate_processing.ingredient_icon_service.OpenRouterImageProvider") as factory, \
                patch("peekaplate_processing.cutout.automatic_mask",
                      side_effect=ExtractionError("Cutout unavailable")), \
                patch("peekaplate_processing.ingredient_icon_service.complete_generation") as register:
            provider = factory.return_value
            provider.name = "openrouter"
            provider.model = "google/gemini-3.1-flash-image"
            provider.generate.return_value = buffer.getvalue()
            with self.assertRaises(ExtractionError):
                generate_candidate("coconut")
        provider.generate.assert_called_once()
        register.assert_not_called()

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
