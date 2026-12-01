"""Five explicit decorative candidates; no tenant writes, approvals or retries."""
import base64
import io
import json
import os
import time
from pathlib import Path

from PIL import Image
from peekaplate_processing.ingredient_icon_service import generate_candidate
from peekaplate_processing.ingredient_openrouter import OpenRouterImageProvider

PROCESSOR_SHA = "fe1caee370e8ff6c27dc9b1ade6006e14dc0b690"
LABELS = ("corn tortillas", "whole beans", "onions", "cilantro", "salsa")


def run(output, provider_factory=OpenRouterImageProvider):
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    # A fresh output directory is required: never silently repeat a prior paid run.
    if any(output.iterdir()):
        raise ValueError("Choose an empty output directory")
    key = os.environ.get("OPENROUTER_API_KEY")
    if not key:
        raise ValueError("Provider credential unavailable")
    report = {"processor_sha": PROCESSOR_SHA, "provider_calls": 0, "results": []}

    class Probe(provider_factory):
        def generate(self, request):
            report["provider_calls"] += 1
            data = super().generate(request)
            with Image.open(io.BytesIO(data)) as picture:
                self.source_opaque = picture.convert("RGBA").getchannel("A").getextrema() == (255, 255)
            return data

    for label in LABELS:
        started = time.monotonic()
        provider = Probe(key)
        item = {"label": label, "status": "failed"}
        try:
            result = generate_candidate(label, provider=provider)
            data = base64.b64decode(result["pngBase64"], validate=True)
            with Image.open(io.BytesIO(data)) as picture:
                item.update(format=picture.format, size=list(picture.size),
                            alpha_extrema=list(picture.getchannel("A").getextrema()),
                            corner_alpha=[picture.getpixel(point)[3] for point in
                                          ((0, 0), (0, picture.height-1),
                                           (picture.width-1, 0), (picture.width-1, picture.height-1))])
            name = label.replace(" ", "-") + ".png"
            (output / name).write_bytes(data)
            item.update(status=result["status"], file=name, sha256=result["sha256"],
                        source_opaque=provider.source_opaque)
        except Exception as error:
            # Never include provider envelopes, credential-bearing errors or prompts.
            item["error_type"] = type(error).__name__
        item["elapsed_seconds"] = round(time.monotonic() - started, 2)
        report["results"].append(item)
        (output / "result.json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report))
    return 0 if all(item["status"] == "needs_review" for item in report["results"]) else 1


if __name__ == "__main__":
    raise SystemExit(run("/results"))
