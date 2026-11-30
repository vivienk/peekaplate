"""Explicit manual one-call probe. No tenant access, approval or publication."""
import base64
import json
import os
from pathlib import Path

from peekaplate_processing.ingredient_icon_service import generate_candidate
from peekaplate_processing.ingredient_openrouter import OpenRouterImageProvider
from peekaplate_processing.errors import ExtractionError

output = Path("outputs/ingredient-openrouter-probe")
output.mkdir(parents=True, exist_ok=True)


class ProbeProvider(OpenRouterImageProvider):
    received = False

    def generate(self, request):
        data = super().generate(request)
        self.received = True
        # Synthetic decorative image only; no provider envelope or credential.
        (output / "provider-image.bin").write_bytes(data)
        return data


provider = ProbeProvider(os.environ.get("OPENROUTER_API_KEY"))
try:
    result = generate_candidate("coconut", provider=provider)
    (output / "coconut.png").write_bytes(base64.b64decode(result["pngBase64"]))
    summary = {"status": "needs_review", "provider": provider.name,
               "model": provider.model, "sha256": result["sha256"], "provider_calls": 1}
except Exception as error:
    summary = {"status": "failed", "provider_image_received": provider.received,
               "error_type": type(error).__name__, "provider_calls": 1,
               "provider_error": str(error) if isinstance(error, ExtractionError) else None}
(output / "result.json").write_text(json.dumps(summary, indent=2))
print(json.dumps(summary))
raise SystemExit(0 if summary["status"] == "needs_review" else 1)
