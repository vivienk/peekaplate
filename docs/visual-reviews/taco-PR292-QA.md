# PR #292 — Three-taco photograph acceptance test

Test source: user-supplied 1093 × 506 RGB JPEG (177,306 bytes).
SHA-256: `e6628726bc0adf5326613e7d5793d88097d7bbef4834f4c2cac0f83642aa8936`.
The original image is not checked in here; use a permitted private test source
only and keep owner photo rights/tenant data separate from public review assets.

## Image suitability and scope

The photograph contains three overlapping filled tacos, visible lime and a
salsa bowl. Two tacos are clipped by the frame; the hidden sides are unknown.
This passes source decoding and file-size requirements. It does NOT qualify
as a transparent cutout: the existing private Tripo review service requires
a genuine RGBA PNG with both transparent and nontransparent pixels, plus a
registered, review-only source manifest.

**Test target:** preserve the three-taco composition, not an invented isolated
single taco. Create a genuinely transparent, owner-reviewed three-quarter
representation from the original photo, then generate estimated GLB geometry
from that exact approved angle. Compare generated unseen faces to the original
and do not represent invented detail as ground truth.

## Code-level regression now covered

- A valid signed `portion_angle` **does not require** a `portion` cutout.
- A valid signed `portion_model` **does not require** a `portion` cutout.
- Failed approved angle with no other representation returns to the original
  photograph rather than leaving a blank stage.
- Source image/hash and revision must match the signed bundle; GLB generation
  from a signed approved angle requires the same angle SHA-256.
- The original-photo action cancels in-flight model loads so late requests
  cannot cover the original photo.

Relevant tests:
- `frontend/diner/src/menu/portion.test.ts` — independent public adapter.
- `tests/e2e/portion.spec.ts` — angle-only and broken-angle browser scenarios.
- `packages/contracts/src/portion-angle.test.ts` and
  `packages/contracts/src/portion-model.test.ts` — metadata rejection cases.

## End-to-end acceptance still NOT RUN

1. Genuine subject/background segmentation, with edges and all three tacos reviewed.
2. Transparent 35° three-quarter image approved for this source and dish revision.
3. Tenant-scoped Tripo/Meshy generation from exactly that approved angle;
   enforce spending, timeout, task reconciliation and retries.
4. Self-contained generated GLB validated, SHA-256 checked and privately stored.
5. Owner authorizes the generated appearance and the public immutable snapshot.
6. Diner rotates at least 90° to see visibly different estimated geometry.
7. Change/revoke source photo, reject stale GLB, cross-tenant reads and withdrawals.
8. Mobile browser, low-memory, network failure and safe image fallback tests.

**No live provider job, paid credits, owner approval or hosted deployment was
performed for this source.** Do not mark the actual angle-generation issue fixed
until these steps pass.
