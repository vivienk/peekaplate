"""One bounded decorative image request; credentials never enter provenance."""
import base64
import json
from urllib.error import HTTPError, URLError
from urllib.request import Request, build_opener

from .errors import ExtractionError
from .ingredient_icon_generation import NoRedirect, validate_request


class OpenRouterImageProvider:
    name = "openrouter"
    model = "google/gemini-3.1-flash-image"

    def __init__(self, api_key, timeout=120):
        if not api_key or not 1 <= timeout <= 180:
            raise ValueError("Configure OPENROUTER_API_KEY for image generation")
        self.api_key, self.timeout = api_key, timeout

    def generate(self, request):
        validate_request(request)
        if request["provider"] != self.name or request["model"] != self.model:
            raise ValueError("Provider identity mismatch")
        payload = {"model": self.model, "prompt": request["prompt"], "n": 1,
                   "resolution": "512", "aspect_ratio": "1:1",
                   "response_format": "b64_json"}
        req = Request("https://openrouter.ai/api/v1/images",
                      data=json.dumps(payload).encode(), method="POST",
                      headers={"Content-Type": "application/json",
                               "Authorization": "Bearer " + self.api_key})
        try:
            with build_opener(NoRedirect()).open(req, timeout=self.timeout) as response:
                raw = response.read(1_400_001)
            if len(raw) > 1_400_000:
                raise ValueError("Oversized response")
            result = json.loads(raw)
            images = result.get("data") if isinstance(result, dict) else None
            if (not isinstance(images, list) or len(images) != 1
                    or not isinstance(images[0], dict) or result.get("error")):
                raise ValueError("Invalid image response")
            item = images[0]
            if item.get("media_type") not in {"image/png", "image/webp"} or item.get("url"):
                raise ValueError("Unsupported image transport")
            data = base64.b64decode(item["b64_json"], validate=True)
            if not 0 < len(data) <= 1_000_000:
                raise ValueError("Invalid image size")
            return data
        except HTTPError as error:
            raise ExtractionError(f"OpenRouter image request failed (HTTP {error.code})") from None
        except (URLError, TimeoutError, OSError, ValueError, KeyError,
                TypeError, RecursionError):
            raise ExtractionError("OpenRouter image request failed or returned invalid data") from None
