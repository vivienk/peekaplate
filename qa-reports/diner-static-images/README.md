# Diner static image review

Chromium ran the production-mode build from PR #291 locally. It loaded the
[published Claude QA menu](https://diner.peekaplate.app/diner/claude_qa_2026_11_26_06_14z)
through read-only requests to the production API. The acceptance run matched the
bundle hash and verified the size and SHA-256 of the approved Breakfast Plate
three-quarter photograph and legacy cutout, and the Pancakes legacy cutout.

| Surface | Viewport width | Evidence |
| --- | --- | --- |
| Menu | 320 px | [Captured photo and transparent cutout](320-menu.png) |
| Dish Detail | 320 px | [Three-quarter photo with wrapped photo credit](320-detail.png) |
| Dish Detail | 390 px | [Three-quarter photograph](390-detail.png) |
| Saved | 390 px | [Verified thumbnail in the existing row](390-saved.png) |
| Compare | 768 px | [Photo and cutout side by side](768-compare.png) |

Menu, Dish Detail, Saved and Compare passed at 320, 390 and 768 px without
horizontal overflow. View Portion opened the approved angle and could switch to
interactive 2.5D or the original photo at all three widths. The legacy portion
backdrop appeared only after tapping View Portion.

With 404s injected in the browser, Menu and Dish Detail fell back to the
approved cutout, then the original photo, then the placeholder as each asset
became unavailable. The checked-in browser tests also cover mismatched bytes
and cleanup on navigation.

The [three-taco case in #292](https://github.com/vivienk/peekaplate/blob/e85383b3296e3e1798075faa9dc2b04f5637446e/docs/visual-reviews/taco-PR292-QA.md)
used a private source photo. The QA menus checked for this review had no
approved published three-taco asset, so its display still needs a check when
that asset is available.
