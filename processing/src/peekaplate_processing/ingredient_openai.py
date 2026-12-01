"""One Luna image-tool request for a previously failed decorative icon."""
import base64
import json
from urllib.request import Request, build_opener

from .ingredient_icon_generation import NoRedirect, validate_request


class LunaImageProvider:
    name = "openai"
    model = "gpt-6-luna"
    image_model = "gpt-image-2.5-flare"

    def __init__(self, api_key):
        if not api_key:
            raise ValueError("Ingredient OpenAI credential is not configured")
        self.api_key = api_key

    def generate(self, request):
        validate_request(request)
        if request["provider"] != self.name or request["model"] != self.model:
            raise ValueError("Provider identity mismatch")
        tool = {
            "type": "image_generation", "model": self.image_model,
            "action": "generate", "background": "transparent",
            "output_format": "png", "size": "512x512", "quality": "low",
        }
        payload = {
            "model": self.model, "input": request["prompt"], "tools": [tool],
            "tool_choice": {"type": "image_generation"}, "store": False,
            "parallel_tool_calls": False, "max_tool_calls": 1,
        }
        req = Request(
            "https://api.openai.com/v1/responses", data=json.dumps(payload).encode(),
            method="POST", headers={
                "Content-Type": "application/json", "Authorization": "Bearer " + self.api_key,
            },
        )
        with build_opener(NoRedirect()).open(req, timeout=120) as response:
            raw = response.read(1_400_001)
        if len(raw) > 1_400_000:
            raise ValueError("Oversized image response")
        result = json.loads(raw)
        images = [item for item in result["output"] if item["type"] == "image_generation_call"]
        if result.get("status") != "completed" or len(images) != 1:
            raise ValueError("Expected one completed image")
        data = base64.b64decode(images[0]["result"], validate=True)
        if images[0].get("status") != "completed" or not 0 < len(data) <= 1_000_000:
            raise ValueError("Invalid image output")
        return data
