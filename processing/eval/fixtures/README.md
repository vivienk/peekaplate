# Approved Non-Captured Evaluation Fixtures

These images are **100% synthetic, Pillow-generated geometric fixtures** with
no captured photography, no real restaurant/customer data, and no publication
eligibility. They exist solely to exercise the local CPU cutout + depth relief +
WebP benchmark (`processing/eval/benchmark_dish_previews.py`) without violating
the ADR 0004 capture-processing licence gate (`docs/adr/0004-visual-tiers.md`).

Both fixtures are opaque RGB JPEGs (`1024x768`, `alpha=(255, 255)`) so
`ingest_dish_photo` executes automatic cutout segmentation rather than
bypassing it as a pre-cutout transparent image.

| Fixture | Dimensions | Size (bytes) | Pinned SHA-256 |
| --- | --- | --- | --- |
| `synthetic-studio-plate.jpg` | `1024x768` | `31254` | `99a38963a6301b604789fe0064775a71ffd45b97b2d847c4afea2fa8f4a22736` |
| `synthetic-tabletop-bowl.jpg` | `1024x768` | `51990` | `fdfe7e8580b1ba3367193004261cad19c5918c53e5351feded08040eaaf7c040` |

`processing/eval/benchmark_dish_previews.py` pins these exact digests in
`APPROVED_EVAL_FIXTURE_SHA256S` and fails closed before calling
`ingest_dish_photo(..., allow_eval_isnet=True)` if any supplied input does not
match an approved digest.
