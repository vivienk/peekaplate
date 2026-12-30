# T0 asset delivery and 2.5D feasibility handoff

Task: [S3-VIS-03 — Deliver approved T0 assets and 2.5D fallback](https://app.clickup.com/t/86bcnfw7r).
DRI Marwan, with Mohammad supporting image extraction. Harshita owns the diner
viewer integration ([S3-DIN-03](https://app.clickup.com/t/86bcnfvdy)), which this
work does not implement. PM Vivien and diner approver Adam own acceptance.

Upstream: [2D → 3D / spatial dish generation slice](https://app.clickup.com/t/86bcexezr)
(Vivien and Adam, still in progress). This work validates and delivers assets
against that slice; it does not repeat generation setup.

Downstream: [S3-RES-02 publication APIs](https://app.clickup.com/t/86bcnfvbt) and
[S3-DIN-03](https://app.clickup.com/t/86bcnfvdy) wait on this asset path, and
[S3-ARC-01](https://app.clickup.com/t/86bcnfuur) owns the frozen contract.

## Included implementation

Use `processing/`. `prepare_t0_bundle` prepares one captured dish photo into
four delivery variants (`card-480` and `detail-1280`, WebP and JPEG), keeps the
original bytes, normalizes orientation and alpha, and writes `manifest.json`
with source and variant hashes, dimensions, processing steps, warnings and
byte measurements. `prepare_spatial_bundle` validates a human-prepared layered
sample against an approved T0 bundle with bounded manifest reads, decodes and
verifies the T0 detail variant as an opaque JPEG matching the manifest
dimensions before copying it as `fallback.jpg`, copies the layers, writes
`spatial-manifest.json` and a dependency-free `harness.html`, and includes all
delivered files in `measurements.total_asset_bytes` against the configured T1
budget.

Preparation is create-only and content-addressed. `asset_id` derives from the
source bytes, the caller-supplied dish and revision identifiers, and the recipe
version; there is no timestamp in the identity. An existing bundle directory is
refused and never overwritten. Use one output root per revision. The spatial
`asset_id` derives from the T0 `asset_id`, each layer's name, depth and SHA-256
in manifest order, the motion limits and the recipe version, and the spatial
manifest records the layers manifest's `capture_evidence` and
`rights_confirmed`.

The manifest never self-approves. `review.status` is `needs_review` and
`publication.eligible` is `false` in every generated bundle, including the
spatial manifest. There is no approval function and no publication path.

The harness keeps the approved T0 photo visible at all times (`<img id="fallback" src="./fallback.jpg">` renders even with JavaScript disabled), fades the layers
in after decode, and drives rotation and layer parallax from the combined
pointer and arrow-key input, reconciling the stored keyboard offsets on both
keydown and pointer updates so reverse input responds immediately after
saturation and `Home` resets both axes. Paint order assigns distinct integer
`z-index` ranks (`1..N`) from stable depth ordering, so closely spaced or
delayed background layers cannot cover the foreground. It honours
`prefers-reduced-motion` with a live `change` media-query listener that immediately
clears existing transforms, zeroes input offsets, and blocks movement without
page reload, and counts layer retries using a prototype-safe `Object.create(null)`
map (`metrics.layerRetries`). It falls back to the T0 photo when 3D CSS is
unsupported or a layer fails to load. It exposes
`window.__peekaplateSpatialMetrics` with fetch, decode, frame-timing, viewport
and fallback state, and a copy button for the same JSON.
The suite covers deterministic hash addressing, create-only refusal,
orientation and alpha normalization, failure without output, manifest
non-approval, layer and fallback hashing, revision mismatch, layer dimension,
alpha and background rules, motion limits, budget enforcement and repeated
spatial bundle refusal.

## Optional post-cutout dish presentation pipeline

`peekaplate_processing.presentation` implements the post-cutout dish presentation
prompt and offline candidate validator requested in ClickUp task S3-VIS-03
(comment `90140274443174`). It pairs a source dish cutout with a framing/lighting
reference image and the frozen presentation prompt (`presentation-prompt-v1`),
requesting a standalone square dish-and-plate asset:

```sh
uv run --project processing --frozen python -m peekaplate_processing.prepare_presentation \
  --t0-manifest work/vis03/<revision-id>/t0/<asset_id>/manifest.json \
  --cutout work/vis03/cutout.png \
  --reference work/vis03/reference.jpg \
  --candidate-png work/vis03/candidate-2048.png \
  --output-root work/vis03/<revision-id>/presentation \
  --capture-evidence "Permitted studio capture; see the private capture log." \
  --rights-confirmed \
  --draft-id "draft-dish-42" \
  --model-version "offline-candidate-v1" \
  --budget-bytes 5000000
```

Key architecture and safety invariants:
- **Explicit rights confirmation:** the CLI requires `--rights-confirmed`; direct
  callers must pass `rights_confirmed=True`. Capture evidence alone is not consent
  to use an image. This assertion still needs human verification before publication.
- **Prompt & Multimodal Request:** Uses Vivien Kong's verbatim presentation prompt
  (`presentation-prompt-v1`, SHA-256 tracked in the manifest). `build_multimodal_messages`
  assembles Image 1 (source dish cutout data URL) and Image 2 (reference framing data URL)
  into the standard multimodal format.
- **Provider Abstraction:** `PresentationProvider` defines the pluggable generation
  interface following PR #24's `OCRProvider` pattern. `FilePresentationProvider`
  enables reproducible offline candidate validation and test runs.
- **Strict Image Validation:** Cutouts require PNG or WEBP with transparent background
  (`min_a == 0, max_a > 0`). Reference inputs require PNG, WEBP, or JPEG. Generated
  presentation PNGs must be square (`width == height >= 512`, preferably `2048x2048`),
  carry genuine alpha transparency, and have all four corner pixels `(0, 0)`, `(w-1, 0)`,
  `(0, h-1)`, `(w-1, h-1)` fully transparent (`alpha == 0`), rejecting opaque
  checkerboards, gray rectangles, or baked-in edges.
  Candidate files are read with a 12 MB bound, and pixel limits are checked before decoding.
- **Provenance Manifest (`PresentationManifest`):** The output `presentation-manifest.json`
  links the source T0 `asset_id` and manifest SHA-256, source JPEG SHA-256, cutout
  SHA-256, reference SHA-256, prompt SHA-256, model version, dish and revision UUIDs,
  and optional PR #24 `draft_id`.
- **Content-addressed presentation id:** `asset_id` (`pres_…`) is derived after candidate
  validation from the recipe version, T0 `asset_id`, dish and revision ids, cutout and
  reference SHA-256, prompt version and prompt SHA-256, the effective model version and the
  outcome: the validated candidate PNG SHA-256, or `fallback:<detail SHA-256>` plus the
  rejected candidate's SHA-256 when the T0 photo is retained. Different candidates or model
  versions therefore get different ids; identical content is refused as already existing.
- **Human Review Gate:** Manifests never self-approve (`review.status = "needs_review"`,
  `publication.eligible = False`). Fidelity requirements (`preserved_original_viewpoint`,
  `reconstructed_details_flagged`, `fidelity_notes`) persist on `manifest.prompt` and
  emit explicit review warnings flagging reconstructed unseen food or cropped details.
  Returned model identifiers and fidelity disclosures remain in the fallback record
  when a supplied candidate fails validation; the requested model never replaces them.
- **Automatic Fallback Retention:** If generation fails, the provider returns an error,
  candidate dimensions/alpha/corners are invalid, or byte budget is exceeded, the pipeline
  preserves the approved original-photo T0 `fallback.jpg`, sets `fallback_retained = True`,
  `active_display_path = "fallback.jpg"`, `presentation = None`, and records error
  reasons in `processing.validation_errors`. The CLI exits 2 on fallback retention so
  operators are alerted while the valid fallback bundle is preserved.

## Integration review requested

- The Python `AssetManifest` and `SpatialManifest` JSON is the proposed handoff
  for [S3-ARC-01](https://app.clickup.com/t/86bcnfuur). S3-DIN-03 must not
  consume it in production until S3-ARC-01 freezes the equivalent TypeScript
  contract. A Zod schema, if requested, is a separate S3-ARC-01 change and is
  not included here.
- Align the manifest's `fallback` and `publication` fields with the
  [S3-RES-02](https://app.clickup.com/t/86bcnfvbt) boundary while that work is
  still unbuilt. S3-RES-02 and S3-DIN-03 are recorded as waiting on VIS-03.
- `--budget-bytes` stays optional for T0 and records `not_configured` when it is
  omitted; no pass threshold is invented. The spatial ceiling of 400,000 bytes
  comes from ADR 0004 and is provisional until this repository measures the
  real render budget.
- `dish_id` and `revision_id` are caller-supplied. The manifests record them
  and never verify them against the backend. Re-issuing a revision over an
  unchanged source produces the same `asset_id` and is refused as already
  existing; recompute into a fresh output root per revision.
- The spatial pipeline validates a human-prepared layered sample. It never
  generates layers, food imagery or depth maps. The separate, optional presentation
  helper (requested on S3-VIS-03, 2026-10-28) prepares an AI-assisted candidate only
  through an explicit provider; it is always `needs_review`, never publishable, and
  keeps the approved T0 photo as the fallback. It does not relax the
  no-fabricated-food acceptance requirement or the T0/Bundle v1 priority.

## Acceptance still required

The verification run used a synthetic fixture labelled `SYNTHETIC FIXTURE`. It
proves determinism, create-only behaviour, manifest fields and the harness
failure paths. It is not a dish-quality, rights or publication result.

Before acceptance, prepare the permitted restaurant photos with real dish and
revision identifiers and capture evidence naming the source, then record the
manifest hashes, variant byte totals and measurement JSON in the pull request.
Do not commit photos or private paths. Vivien and Shirley still review rights,
dish facts and publication eligibility.

For VIS-05, the layered sample must be human-prepared from one capture and
human-verified to depict the same dish. The harness metrics are evidence for
the pull request, not a substitute for a real-phone measurement: p75 startup,
p95 frame time, VoiceOver and TalkBack remain manual gates. Chromium device
emulation is not a phone measurement.

If no permitted layered sample exists yet, the T0 bundle plus the synthetic
harness evidence stands as the deliverable and the real-sample demonstration
stays pending PM and design review. Generated food imagery is not an
acceptable substitute.

## Verification record

See the pull request body for the exact commands, results and limits. The
harness was exercised in Chromium at a 390×844 viewport with a device pixel
ratio of 3: layers loaded, the fallback stayed visible, pointer and keyboard
movement stayed within ±3°, `Home` reset the movement, reduced motion applied
no transform, a deleted layer produced `layer_load_failed` with the T0 photo
still visible, a missing manifest produced one retry, and a missing fallback
produced `fallback_load_failed`. Those are local measurements, not a phone
benchmark.

## Offline supplied-mask and PNG review preview

`review_preview` bridges a prepared T0 detail photograph, a supplied grayscale
mask, and an optional externally generated transparent PNG into a local review
page. It does not perform segmentation, call an image provider, approve an asset,
create a production T1 contract, or wire the diner application.

The mask must be a single-channel grayscale image at exactly the oriented T0
`detail-1280` dimensions: 0 removes background and 255 keeps source pixels.
Intermediate values provide antialiased edges. No per-dish polygon or photo is
embedded in the implementation. Candidate PNGs use the existing square/alpha/
transparent-corner validation. Supply the actual generation prompt and model
identifier; use an explicitly unknown identifier if the tool does not expose it.
The review manifest records input hashes, evidence, mode, and byte counts without
absolute input paths. Neither mask quality nor food fidelity is auto-approved.

```sh
uv run --project processing --frozen python -m peekaplate_processing.review_preview \
  --t0-manifest work/t0/manifest.json \
  --mask work/mask.png \
  --candidate work/generated-dish.png \
  --prompt work/generation-prompt.txt \
  --model-version actual-model-or-explicitly-unknown \
  --capture-evidence "Permitted capture; local review only" \
  --output-root work/review
```

Omit candidate/prompt/model arguments to review the supplied cutout alone. Serve
only the resulting bundle on localhost, then open `index.html`. The original
photo is the default before JavaScript runs or if the candidate cannot load.
A malformed candidate yields an original-photo review bundle and CLI exit 2.
Invalid masks, tampered T0 data, missing provenance and over-budget artifacts fail
without publishing an output bundle. Identical runs refuse to overwrite output.
Every bundle remains `needs_review` and `publication.eligible=false`.

The page offers PNG downloads, original comparison, bounded +/-5 degree pointer
and keyboard tilt, horizontal touch dragging, vertical scroll cooperation and a
smooth return on pointer exit/touch release. Reduce Motion applies immediately.
This is a single-card depth illusion, not reconstructed geometry or a production
viewer. The default 10 MB **offline review bundle** ceiling includes downloadable
PNG originals; it is not the ADR 0004 production T1 400 KB acceptance budget.

Verification:

```sh
uv run --project processing --frozen python -m unittest discover -s processing/tests -p test_review_preview.py
pnpm exec playwright test --config playwright.review-preview.config.ts
```

Browser tests include synthetic pointer events for touch logic. Real-device
scrolling, performance, screen readers and restaurant fidelity remain manual
acceptance gates. No restaurant photos or generated dish assets are committed.

### November 4 request and remaining handoff

The supplied patch is integrated on top of the November 6 PR head. The implemented
path is T0 photograph + supplied grayscale mask -> pixel-preserving cutout ->
optional externally generated PNG validation -> comparison/download review page.
Pointer, keyboard, horizontal touch, return-to-center and live reduced motion
are included. This closes the offline review-page gap; automatic layer extraction
and a production multi-layer viewer remain separate.

- This offline preparation and review flow stays in
  [S3-VIS-03](https://app.clickup.com/t/86bcnfw7r), implemented in this PR.
- Production manifest agreement remains
  [S3-ARC-01](https://app.clickup.com/t/86bcnfuur); the review manifest is not that contract.
- Production diner consumption remains
  [S3-DIN-03](https://app.clickup.com/t/86bcnfvdy).
- A mask must be supplied by the operator; no automatic segmentation owner or
  delivery is established by this change. Current ticket assignees could not be
  refreshed on November 7 because ClickUp's daily API allowance was exhausted;
  ownership must be confirmed in those existing tickets rather than inferred.

The November 7 local demonstration rebuilt both cutout and generated modes with
the previously supplied photo and attachment assets. The mask was recovered from
the supplied cutout's alpha channel. Original-photo and generation-prompt hashes
matched the earlier review record; the model identifier remains explicitly
unspecified as recorded by the original tool. Both pages loaded, tilted, compared
against the original and reset in Chromium. This is runtime evidence, not a human
food-fidelity, rights or publication approval. Inputs and generated bundles are
excluded from Git.

## Background 2.5D portion generation queue (`PORTION_QUEUE`)

Owner 2.5D preview generation runs asynchronously on a dedicated Cloudflare Queue
(`PORTION_QUEUE`) so processing outlives browser tab closes and request timeouts
without being cut off by `ctx.waitUntil`:

- **Queue bindings:** `peekaplate-staging-portion-generation` (staging, in
  `backend/wrangler.jsonc`) and `peekaplate-production-portion-generation`
  (production, in `backend/wrangler.production.jsonc`).
- **Consumer configuration:** `max_batch_size: 1`, `max_batch_timeout: 1`, and
  `max_retries: 2`. Although Issue #354 originally specified `max_retries: 0` to
  avoid repeating paid generation on retries, `max_retries: 2` is intentionally
  configured here so Cloudflare Queues can redeliver pre-submission worker
  crashes, transient storage/claim failures, and active-lease delayed
  redeliveries (`msg.retry({ delaySeconds })`). Paid double-spend is prevented by
  the durable CAS `executing` -> `submitted` transition before invoking the
  external processor / paid angle provider, combined with the angle gateway's
  idempotency key, so retries never repeat paid generation. Post-claim processing
  failures persist a typed terminal failure record and acknowledge (`msg.ack()`).
- **Request and claim flow:** `POST /venues/:venueId/drafts/:draftId/photos/:photoId/portion`
  conditionally claims a short-TTL `dispatching` marker with a `dispatch_id` via
  `claimPrivateDishPhoto`, enqueues a `PortionQueueMessage` on `PORTION_QUEUE`,
  and reconciles the conditional `queued` acknowledgement via
  `markPrivateDishPhotoQueued`: if the `dispatching` TTL already elapsed before
  promotion, `markPrivateDishPhotoQueued` refuses to promote to `queued` (marking
  `processing_interrupted` via CAS or reconciling if superseded, and returning
  `503`), preventing expired dispatches from being revived with a 900s queue TTL.
  Otherwise a confirmed `queued`/`executing`/`submitted` record for the same
  `dispatch_id` returns `202`, a fast-consumer terminal record for the same
  `dispatch_id` returns `200` with its actual `reviewToken` or failure, a thrown
  conditional `put` while still fresh `dispatching` retries once, and lost
  ownership or unconfirmed storage returns `503` without resending or emitting
  `202`. Concurrent POSTs while a dispatch is still in flight receive `503`,
  failed sends mark `service_unavailable` via `failClaimedPrivateDishPhoto`, and
  stalled dispatches expire after `DISPATCH_PORTION_TTL_MS` (30s).
- **Consumer and polling:** `handlePortionQueueBatch` executes
  `processPrivateDishPhoto`, which atomically transitions `queued`/`dispatching` to
  `executing` at dequeue (rejecting expired `queued`/`dispatching` markers via CAS
  and re-entering the claim loop if expiry CAS loses to a live promotion for the
  same `dispatch_id` so live jobs are never ACKed unprocessed), preserves
  `dispatch_id` and `accepted_at` onto terminal records, and starts the
  `PENDING_PORTION_TTL_MS` (360s) execution lease from `execution_started_at` (so
  queue delay does not count against processing). Immediately before invoking the
  external processor / paid angle provider, `processPrivateDishPhoto` atomically
  transitions `executing` to `submitted` via CAS and renews the
  `PENDING_PORTION_TTL_MS` lease from `submitted_at` (so slow source reads before
  submission do not truncate the post-submission lease). If the `submitted` write
  commits in R2 and throws, the worker reconciles the committed `submitted` ETag
  before continuing. Transient reads of source or alternate photos get up to
  three tries within the executing lease. Missing or corrupt bytes fail immediately.
  A replacement checks prior validated results again after submission, then
  rechecks ownership and lease coverage before calling the processor. A late
  result wins without a second call. The 320-second processor deadline includes
  busy waits. Insufficient lease coverage or an unresolved prior-result lookup
  returns the attempt to a reclaimable state when the conditional write succeeds.
  Once the processor succeeds, the
  `needs_review` conditional write retries up to 3 attempts with commit/ETag
  reconciliation and never overwrites a completed preview with terminal `failed`
  on transient R2 outages (throwing a retryable `PortionProcessingError` instead).
  Redeliveries while an `executing` or `submitted` lease is still active schedule
  a delayed `msg.retry({ delaySeconds })` for the remaining lease instead of
  ACKing early; if a pre-submission `executing` lease expires (worker stopped
  after claim before invoking the processor), redelivery atomically re-claims via
  CAS and runs once; if a post-submission `submitted` lease expires (worker
  stopped or hit a terminal-write outage after invoking the processor/provider),
  redelivery never re-invokes paid processing and instead transitions to terminal
  `failed` (`processing_interrupted`) via CAS and ACKs cleanly. Terminal records
  (`needs_review`, `failed`, superseded `dispatch_id`) and post-claim failures
  call `msg.ack()` and log allowlisted `stage`/`reason`/`upstreamStatus` fields
  only. `readPortionState` durably persists `processing_interrupted` via CAS when
  `queued`/`dispatching`/`submitted` TTL expires, and propagates a `503` error
  instead of reporting definitive `failed` if R2 cannot persist that expiry. The
  owner console polls `GET .../portion` every 3s with forwarded `AbortSignal` and
  remaining `PORTION_TIMEOUT_MS` budget (340s), retries transient initial `GET`
  `503` responses (without `failureReason`) with abort support on reopen, uses
  read-only dual-reference reopen discovery (`Promise.allSettled`, ordered by
  `acceptedAt` with `updatedAt` fallback) without mutating or auto-clearing a
  saved `alternatePhoto`, and keeps
  "Use generated 2.5D preview" available whenever a ready generated preview is
  shown alongside a saved `alternatePhoto` (whether unapproved or already
  approved).
