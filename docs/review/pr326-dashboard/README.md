# PR326 dashboard presentation

The AI Insight Report uses PR172’s summary, dish table and suggested-action card
structure with authenticated report inputs. The live API exposes visits, rates,
active time and comparison starts; it does not supply the prototype’s per-dish
ordered quantities or repeat-open counts. Missing/suppressed states remain explicit.

These browser captures use synthetic HTTP fixtures through the real owner UI.
They establish layout at 1440px and 390px, not production data or asset acceptance.

- [Desktop](insight-1440.png)
- [Mobile, including suggested action controls](insight-390.png)

Saved menu thumbnails read the existing private 2.5D composition endpoint
(SVG/WebP representation of the prepared cutout), with original-photo fallback.
No image generation, conversion, approval or publication occurs on a menu read.
