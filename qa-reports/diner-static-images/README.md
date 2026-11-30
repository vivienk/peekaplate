# Diner static image review

Chromium rendered the production-mode diner locally against a signed test menu.
The relevant screenshots use the distinct Breakfast Plate captures from #292 QA
and the existing Avocado Toast photo and transparent cutout. The menu data and
delivery endpoints are test fixtures. No production menu or tracking traffic was
changed for these screenshots.

| Surface | Viewport width | Evidence |
| --- | --- | --- |
| Menu | 320 px | [Captured photo and transparent cutout](320-menu.png) |
| Dish details | 390 px | [Three-quarter photograph](390-detail.png) |
| Saved | 390 px | [Verified thumbnail in the existing row](390-saved.png) |
| Compare | 768 px | [Photo and cutout side by side](768-compare.png) |

The capture run checked all four surfaces at 320, 390 and 768 px with no
horizontal overflow. The checked-in browser tests exercise failed and mismatched
assets, static to interactive view changes, photo fallback, and cleanup. These
screenshots are implementation evidence for design review.
