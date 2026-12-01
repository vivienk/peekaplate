"""Offline harness checks, run with the pinned PR319 processing package."""
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from PIL import Image

spec = importlib.util.spec_from_file_location("probe", Path(__file__).with_name("probe-taco-pr319.py"))
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


class Provider:
    name = "openrouter"
    model = "google/gemini-3.1-flash-image"
    labels = []
    fail = False

    def __init__(self, key):
        pass

    def generate(self, request):
        self.labels.append(request["label"])
        if self.fail:
            raise RuntimeError("synthetic credential must never appear")
        buffer = io.BytesIO()
        with Image.new("RGBA", (64, 64)) as image:
            image.paste((100, 80, 60, 255), (16, 16, 48, 48))
            image.save(buffer, format="PNG")
        return buffer.getvalue()


class ProbeTests(unittest.TestCase):
    def test_five_calls_produce_private_candidates_and_refuse_reuse(self):
        Provider.labels = []
        Provider.fail = False
        with tempfile.TemporaryDirectory() as root, patch.dict("os.environ", {"OPENROUTER_API_KEY": "synthetic"}), patch("builtins.print"):
            self.assertEqual(probe.run(root, Provider), 0)
            report = json.loads((Path(root) / "result.json").read_text())
            self.assertEqual(Provider.labels, list(probe.LABELS))
            self.assertEqual(report["provider_calls"], 5)
            self.assertEqual(len(list(Path(root).glob("*.png"))), 5)
            self.assertTrue(all(x["status"] == "needs_review" and x["corner_alpha"] == [0]*4 for x in report["results"]))
            with self.assertRaises(ValueError):
                probe.run(root, Provider)
            self.assertEqual(len(Provider.labels), 5)

    def test_failure_is_redacted_and_never_retried(self):
        Provider.labels = []
        Provider.fail = True
        with tempfile.TemporaryDirectory() as root, patch.dict("os.environ", {"OPENROUTER_API_KEY": "synthetic"}), patch("builtins.print"):
            self.assertEqual(probe.run(root, Provider), 1)
            raw = (Path(root) / "result.json").read_text()
            self.assertNotIn("synthetic credential", raw)
            report = json.loads(raw)
            self.assertEqual(report["provider_calls"], 5)
            self.assertEqual(Provider.labels, list(probe.LABELS))
            self.assertEqual(len(list(Path(root).glob("*.png"))), 0)


if __name__ == "__main__":
    unittest.main()
