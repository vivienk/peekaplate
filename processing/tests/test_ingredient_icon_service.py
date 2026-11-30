import io
import unittest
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
