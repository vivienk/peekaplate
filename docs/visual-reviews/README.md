# Seafood crudo — three-quarter portion reference (review-only)

![AI-generated angled plate reference](./crudo-angle-3quarter-thumbnail.webp)

**Source:** One user-supplied photograph of a seafood crudo plate, followed by a
generated ~35-degree three-quarter visual selected as the desired 2.5D fallback.
The checked-in WebP is a **176 × 132 px review thumbnail**, not the full-quality
image, a transparent asset, an approved restaurant image or a production URL.

**Approval status: NEEDS REVIEW.** The displayed checkerboard is baked into
the generated image and must be removed with an inspected transparency mask
before the image can serve as a public layered 2.5D fallback. A human reviewer
must compare the plate outline, seafood arrangement, capers and garnishes to
the original photograph and approve generated or estimated surfaces separately.

## Intended integration

1. Preserve the exact original user/owner photo and SHA-256 as the source of truth.
2. Create a true alpha-background three-quarter angled view, **label it AI-estimated**,
   and require explicit owner approval of its immutable image bytes.
3. Save an approved `portion_angle` entry only through server-controlled bundle
   preparation. It records the original-photo hash, approval ID, exact angle hash,
   dimensions, MIME type and image URL.
4. In View Portion, prefer the approved three-quarter angle to the flat cutout.
   Missing, mismatched or revoked angle assets fall back to verified 2.5D/photo.
5. If Tripo/Meshy generates a GLB from this angle, record
   `generation_input: 'approved_angle'` and the **exact**
   `source_angle_sha256` in `portion_model`, alongside the original photo hash.
   Reject any GLB paired with another angle/photo/revision.
6. Owner reviews actual generated geometry. The published GLB rotates in the
   diner; errors fall back to the same reviewed three-quarter 2.5D angle.

The current local Tripo service only registers PR25 cutout inputs. It is
**not connected to this reference**, has not generated a dish from it, and
must not be described as doing so.

One requested sample photo and a generated reference do not establish true
food height, hidden shape, plate dimensions or measured portion volume.
Keep this thumbnail out of production bundles until approved full-resolution
image processing, source rights and acceptance are complete.
