"""Private Worker-to-processor decorative generation. Never approves artwork or food."""
import base64
import hashlib
import io
import os
import tempfile
import unicodedata
from PIL import Image
from fastapi import Request
from starlette.concurrency import run_in_threadpool
from .errors import ExtractionError
from .ingredient_icon_generation import GeminiImageProvider, generation_request, complete_generation
from .ingredient_icons import IconStore, validated_artwork_dimensions
from .ingredient_openrouter import OpenRouterImageProvider


def generate_candidate(label, *, provider=None):
    if (not isinstance(label, str) or not 1 <= len(label) <= 120
            or label != " ".join(unicodedata.normalize("NFKC", label).lower().split())
            or any(not (char.isalpha() or char in " '-") for char in label)):
        raise ValueError("Invalid ingredient label")
    openrouter_key = (os.environ.get("INGREDIENT_OPENROUTER_API_KEY")
                      or os.environ.get("OPENROUTER_API_KEY"))
    provider = provider or (OpenRouterImageProvider(openrouter_key) if openrouter_key
                            else GeminiImageProvider(os.environ.get("GEMINI_API_KEY")))
    request = generation_request(label, provider=provider.name, model=provider.model)
    data = provider.generate(request)
    # PNG is the approved delivery format. Normalize before storing/reviewing, never after review.
    with Image.open(io.BytesIO(data)) as picture:
        if (picture.format not in {"PNG", "WEBP"} or picture.width != picture.height
                or not 16 <= picture.width <= 2048 or getattr(picture, "n_frames", 1) != 1):
            raise ValueError("Expected a bounded square PNG/WebP")
        with picture.convert("RGBA") as candidate:
            if candidate.getchannel("A").getextrema() == (255, 255):
                from .cutout import ICON_MODEL, automatic_mask
                # The provider can take 120 s. Leave time within the API's 150 s deadline.
                # Keep ingredient icons on the lightweight u2netp path (no dish-plate refinement).
                mask_bytes, _ = automatic_mask(
                    candidate, timeout=20, model=ICON_MODEL, refine=False, preserve_border_contacts=False
                )
                with Image.open(io.BytesIO(mask_bytes)) as mask:
                    candidate.putalpha(mask)
            with io.BytesIO() as output:
                candidate.save(output, format="PNG")
                data = output.getvalue()
    with tempfile.TemporaryDirectory(prefix="ingredient-candidate-") as root:
        store = IconStore(root)
        result = complete_generation(store, request, data, rights_confirmed=True)
        asset = store.asset(result["asset_id"])
        return {"label": label, "status": "needs_review", "sha256": asset.asset_sha256,
                "pngBase64": base64.b64encode(data).decode(), "sourceAssetId": result["asset_id"],
                "styleVersion": asset.style_version, "recipe": asset.recipe, "rightsConfirmed": True}


def register_ingredient_routes(app, *, authorized, reply):
    @app.post("/v1/ingredient-icons/validate")
    async def validate(request: Request):
        if not authorized(request):
            return reply({"error": "unauthorized"}, 401)
        if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "image/png":
            return reply({"error": "unsupported_media_type"}, 415)
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > 1_000_000:
                return reply({"error": "invalid_request"}, 413)
            body.extend(chunk)
        try:
            await run_in_threadpool(validated_artwork_dimensions, bytes(body), png_only=True)
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
            return reply({"error": "ingredient_candidate_invalid"}, 400)
        return reply({"sha256": hashlib.sha256(body).hexdigest()})

    @app.post("/v1/ingredient-icons/generate")
    async def generate(request: Request):
        if not authorized(request):
            return reply({"error": "unauthorized"}, 401)
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > 1024:
                return reply({"error": "invalid_request"}, 413)
        try:
            import json
            payload = json.loads(body)
            if not isinstance(payload, dict) or set(payload) != {"label"}:
                raise ValueError("Invalid request")
            result = await run_in_threadpool(generate_candidate, payload["label"])
            return reply(result)
        except ExtractionError:
            return reply({"error": "ingredient_generation_unavailable"}, 502)
        except Exception:
            return reply({"error": "ingredient_candidate_invalid"}, 502)
