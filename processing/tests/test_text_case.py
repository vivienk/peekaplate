import json
import unittest
from pathlib import Path

from peekaplate_processing.text_case import tidy_all_caps

CASES = json.loads((Path(__file__).parent / "fixtures" / "all-caps-text.json").read_text(encoding="utf-8"))["cases"]


class TidyAllCapsTest(unittest.TestCase):
    def test_shared_vectors(self):
        for raw, expected in CASES:
            with self.subTest(raw=raw):
                self.assertEqual(tidy_all_caps(raw), expected)

    def test_none_stays_none(self):
        self.assertIsNone(tidy_all_caps(None))


if __name__ == "__main__":
    unittest.main()
