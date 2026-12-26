import base64
import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from PIL import Image
from peekaplate_processing.errors import ExtractionError
from peekaplate_processing.ingredient_icon_service import generate_candidate, register_ingredient_routes

class IngredientIconServiceTest(unittest.TestCase):
    def test_processor_marks_provider_and_mask_failures_separately_from_invalid_assets(self):
        app = FastAPI()
        register_ingredient_routes(app, authorized=lambda _: True,
                                   reply=lambda data, status=200: JSONResponse(data, status))
        with TestClient(app) as client:
            for error, code in ((ExtractionError("provider or mask"), "ingredient_generation_unavailable"),
                                (ValueError("invalid image"), "ingredient_candidate_invalid")):
                with patch("peekaplate_processing.ingredient_icon_service.generate_candidate",
                           side_effect=error):
                    result = client.post("/v1/ingredient-icons/generate", json={"label": "pancakes"})
                self.assertEqual(result.status_code, 502)
                self.assertEqual(result.json(), {"error": code})

    def test_validates_only_the_exact_fully_decoded_png_from_authorized_requests(self):
        app = FastAPI()
        register_ingredient_routes(
            app, authorized=lambda request: request.headers.get("authorization") == "Bearer fixture",
            reply=lambda data, status=200: JSONResponse(data, status),
        )
        fixture = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        fixture.putpixel((32, 32), (100, 80, 60, 255))

        def encoded():
            output = io.BytesIO()
            fixture.save(output, format="PNG")
            return output.getvalue()

        png = encoded()
        fixture.putpixel((0, 0), (100, 80, 60, 255))
        invalid_corner = encoded()
        fixture.paste((100, 80, 60, 255), (0, 0, 64, 64))
        opaque = encoded()
        fixture.paste((0, 0, 0, 0), (0, 0, 64, 64))
        blank = encoded()

        path = "/v1/ingredient-icons/validate"
        headers = {"Authorization": "Bearer fixture", "Content-Type": "image/png"}
        with TestClient(app) as client:
            approved = client.post(path, content=png, headers=headers)
            self.assertEqual(approved.status_code, 200)
            self.assertEqual(approved.json(), {"sha256": hashlib.sha256(png).hexdigest()})
            self.assertEqual(client.post(path, content=png).status_code, 401)
            self.assertEqual(client.post(path, content=png, headers={
                **headers, "Content-Type": "application/octet-stream",
            }).status_code, 415)
            self.assertEqual(client.post(path, content=b"x" * 1_000_001, headers=headers).status_code, 413)
            for data in (png[:40], png[:-10], png[:-1], png + b"x", invalid_corner, opaque, blank):
                with self.subTest(byte_length=len(data)):
                    result = client.post(path, content=data, headers=headers)
                    self.assertEqual(result.status_code, 400)
                    self.assertEqual(result.json(), {"error": "ingredient_candidate_invalid"})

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
        self.assertEqual(cutout.call_args.kwargs["model"], "u2netp")
        self.assertIs(cutout.call_args.kwargs["refine"], False)
        self.assertEqual(result["status"], "needs_review")
        self.assertEqual(result["label"], "coconut")
        self.assertIn("google/gemini-3.1-flash-image", result["recipe"])
        with Image.open(io.BytesIO(base64.b64decode(result["pngBase64"]))) as candidate:
            self.assertEqual(candidate.format, "PNG")
            self.assertEqual(candidate.getpixel((0, 0))[3], 0)
            self.assertEqual(candidate.getpixel((32, 32)), (100, 80, 60, 255))

    def test_icon_cutout_stays_pinned_to_u2netp_even_when_experimental_isnet_enabled(self):
        image = Image.new("RGB", (64, 64), "white")
        image.paste((100, 80, 60), (16, 16, 48, 48))
        buffer = io.BytesIO()
        image.save(buffer, format="PNG")
        mask = Image.new("L", image.size)
        mask.paste(255, (16, 16, 48, 48))
        mask_buffer = io.BytesIO()
        mask.save(mask_buffer, format="PNG")

        class Provider:
            name = "gemini"
            model = "test-model"

            def generate(self, request):
                return buffer.getvalue()

        with tempfile.TemporaryDirectory() as models_tmp:
            ckpt = Path(models_tmp) / "isnet-general-use.onnx"
            ckpt.write_bytes(b"verified-isnet")
            ckpt_sha = hashlib.sha256(b"verified-isnet").hexdigest()
            with patch.dict(
                "os.environ",
                {
                    "PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT": "1",
                    "EXTRACTION_ENVIRONMENT": "evaluation",
                    "U2NET_HOME": models_tmp,
                },
                clear=True,
            ), patch(
                "peekaplate_processing.cutout.DISH_MODEL_SHA256",
                ckpt_sha,
            ), patch(
                "peekaplate_processing.cutout.automatic_mask",
                return_value=(mask_buffer.getvalue(), {"model": "u2netp"}),
            ) as cutout:
                generate_candidate("coconut", provider=Provider())

        cutout.assert_called_once()
        self.assertEqual(cutout.call_args.kwargs["timeout"], 20)
        self.assertEqual(cutout.call_args.kwargs["model"], "u2netp")
        self.assertIs(cutout.call_args.kwargs["refine"], False)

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
