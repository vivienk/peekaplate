# Production angle provider

Issue #301 / PR #304 already accepts a private HTTP angle adapter. This follow-up
implements that adapter on the existing production OCR Worker, using its existing
OpenRouter credential. No browser receives the provider key or the service token.

The portion container sends the original image and its existing stable request ID
to `https://extraction.peekaplate.app/v1/portion-angles`. A dedicated shared
`PORTION_ANGLE_SERVICE_TOKEN` authenticates that route; OCR authentication stays
unchanged. The OCR Worker uses `OPENROUTER_API_KEY` with the native
[OpenRouter image API](https://openrouter.ai/docs/guides/overview/multimodal/image-generation),
a fixed preservation prompt, one source image, one output and 512px resolution.
`PORTION_ANGLE_MODEL` defaults to `google/gemini-3.1-flash-image`.

`PortionAngleGenerator` reserves each attempt in durable SQLite before calling
the provider. Replays, concurrent duplicates, in-flight and ambiguous calls never
spend twice, including across process restarts; see [Owner retries](#owner-retries)
for failures with a known outcome. Different bytes with the same ID fail closed. A global
`PORTION_ANGLE_DAILY_LIMIT` defaults to 20 retained reservations per UTC day
(valid range 1–100). Provider HTTP 401, 402, 403, 429 and 5xx release the daily
reservation. A 5xx still locks that request ID because billing is uncertain.
Successful images remain in private R2 under `portion-angle-references/` for seven
days, with daily cleanup and durable tombstones. Provider responses and redirects
are bounded and never expose provider error bodies. The existing processor checks
the decoded image and runs its normal segmentation/composition pipeline. Missing
or failed generation retains the explicit original-photo fallback.

## Release and rollback

Provision the same new random service token on the OCR and portion Workers using
secret stdin; never copy the existing OpenRouter key. Deploy the OCR Worker first
with `ANGLE_GENERATOR`, `ANGLE_CACHE_BUCKET` and the `v2-angle-provider` migration.
Preserve each Worker’s live variables and digest-pinned container image. Verify
one authenticated image and a byte-identical replay before enabling the portion
Worker URL/token pair. Deploy no frontends, API, database or staging resources.

Disable automatic angle generation by removing the portion Worker’s URL (keep
its other live settings). Existing approved assets are unaffected. Preserve the
new Durable Object migration and its spend receipts when rolling back code;
do not delete the namespace to retry a failed paid attempt.

## Acceptance evidence

Unit and workerd tests cover authentication, source forwarding, durable replay,
conflicting sources, concurrent requests, failed-attempt budgets and cache expiry.
Live provider transport, full composed output, owner review and publication are
separate acceptance stages. A generated sample is never an owner approval.

## November 30, 2026 production evidence

Reviewed runtime candidate: `96aff10f60f778d89e2cf1a3e3dedba4995d89f4`.
Both architecture and correctness reviewers reported no supported findings.

- OCR Worker version: `d5428b4f-7aab-4ab3-9c1a-edba37bc53b4`.
- Portion Worker version: `77474c3b-7d28-40d5-a973-70277264d14d`.
- Live bindings verified: private endpoint URL, service-token presence, model and
  daily limit. Existing OCR secrets and both container digests preserved.
- One repository dish-photo fixture generated a 391580-byte PNG in 9918 ms.
  SHA-256: `39a133e172fe8de5b08a170d1233398863c9756b3636d2ab362e8b49601544d5`.
  An identical request returned identical cached bytes in 3083 ms.
- Missing authentication returned HTTP 401. No owner asset was published.
- PASS: focused unit/workerd tests (70), lint, workspace typecheck and `pnpm verify build`.
- PASS: `TMPDIR=/private/tmp pnpm verify test context:check docs:check` test
  stages (2914 Vitest cases, 123 script cases); after context refresh,
  `pnpm verify context:check docs:check` also passed.
- NOT RUN: authenticated production owner upload, exact composition review and
  publication. Inspected owner browser tabs were signed out. The live request
  used a repository photo fixture, not a newly supplied owner photo.

- PASS: local production processor code consumed the live generated reference,
  automatically segmented it and produced a ready two-layer composition with
  publication.eligible=false. This used reference input to reuse the one paid
  generation; it does not establish the signed-in production upload path.

## Automatic-angle-only editor release

User-requested follow-up removes the optional three-quarter upload and original-
angle confirmation from all owner editor states. One confirmed source requests
a generated three-quarter reference; failure copy retains the original without
asking for a manual angle. No approval or publication gate was removed.

- Feature review: `050487c99ec5531a1974b1e39df77b7a5921ffde`; both read-only lanes
  reported no supported findings.
- PASS: `TMPDIR=/private/tmp pnpm check` (2914 unit cases, 123 script cases),
  `pnpm verify build`, and three focused owner browser regressions.
- Production console: `https://59755907.peekaplate-console-production.pages.dev`,
  release commit `3f83d52f` on `release/automatic-angle-only`. Only the three
  reviewed editor components were applied to the previous production source
  `0547c046`; unrelated newer dashboard code was excluded. Public build settings
  were preserved from the live bundle. Previous deployment: `499b6546`.
- PASS: authenticated production editor visibly has no manual-angle section and
  displays the automatic three-quarter explanation.
- NOT RUN: a fresh automatic upload after this UI release; browser file upload
  access prevented attaching the test photo. A prior private preview was visible,
  but its provenance was not established and does not prove angle generation.
  No menu or asset was approved or published.

## Python transport correction

The automatic production attempt failed before reaching the angle Worker.
A bounded unauthenticated comparison reproduced HTTP 403 for Python-urllib/3.12
and HTTP 401 for PeekaPlate-Portion-Angle/1.0. The adapter now sends the latter
explicit client identity; bearer authentication, TLS validation, source bounds,
and stable idempotency keys are unchanged. The request-boundary regression and
eight existing approved-composition tests pass. Production acceptance is recorded below.

- Production portion Worker: `8a5b758d-f325-4990-a182-e60bae761d5a`.
- Isolated processor source: `1a77ae13`, based on the prior production source
  `4036d86e` with only the client header added. The Worker runtime is unchanged.
- Image digest: `920788fa658dc67d3fcb3129f0fecd6e8eae806b824c762540eef659c9e16e13`.
- PASS: the built Linux image reproduces default-client 403 and corrected-client
  401 without credentials; TLS verification remains enabled.
- PASS: the existing rights-confirmed private production QA draft transitioned
  from Failed to Processing to Needs review after one retry. The angle Worker
  returned 200 and the owner editor loaded the composed 512 by 512 preview.
  The original uploaded photo remains visible alongside it.
- PASS: nine approved-composition tests and `pnpm verify lint context:check docs:check`.
- NOT RUN: owner approval, menu publication and downstream diner acceptance for
  this QA asset. No approval or publication was performed.

## PR292 visual standard

New generation uses the approximately 45-degree camera elevation above the horizontal tabletop: the complete
original serving vessel and food arrangement, in a landscape 4:3 wide shot, occupying no more than 75 percent of
either dimension, natural perspective and no checkerboard.
The processor creates real alpha and rejects solid subject pixels touching the
frame boundary. This check catches clipping; it cannot establish ingredient
fidelity or measure the camera angle. Owner review remains required.

The versioned angle request identity `three-quarter-45-v3-wide` keeps older cached
references and spend receipts intact. All versions share the original global
daily budget. Existing approved previews remain immutable; replacing the source
photo and generating a new preview creates a fresh review before publication.
No separate angle viewing mode or optional second-photo section is introduced.

## 45-degree candidate acceptance

The new prompt requests an elevated perspective in the image itself, showing
the food top and the visible vessel side or rim. Viewer tilt remains a separate
estimated-depth interaction; it does not create an unseen-side view. The request
version changes from `three-quarter-35-v2-wide` to `three-quarter-45-v3-wide`,
so new normalization requests do not reuse the old angle cache or receipts.
Previously approved assets and publication bundles are not regenerated by this change.

The gateway keeps raw 64-character keys on the 35-degree prompt and accepts
`three-quarter-45-v3-wide:<digest>` for the 45-degree prompt. Both versions use the
same durable spend limit and retain separate receipts. Deploy the compatible OCR
gateway first, then update the portion processor image. Roll back the portion
processor first. An older gateway rejects a versioned key before spending.

Before release, create a private candidate from a rights-confirmed dish photo,
compare its approximately 45-degree elevation, food arrangement, vessel outline
and framing with the original, then review depth tilt and the diner AR fallback
using that approved candidate. A prompt is not an angle measurement or a visual
acceptance result. Real-image generation and hosted acceptance of this revision
remain NOT RUN; no deployment or paid model request is part of this code change.

## Failed-preview diagnostics

Private preview records now retain an allowlisted `failureReason` from the processor.
Authenticated generation and saved-preview reads expose the same code; the owner
editor maps it to stage-specific copy for angle normalization, background removal,
clipped composition, depth estimation or delivery size. Unknown provider text is
never copied into this field. Legacy failed records use `processing_failed` and
explicitly say the reason was not recorded. Reloading cannot recover a discarded
historical reason; a future controlled processing attempt is needed.

This does not regenerate, approve or publish an asset. Existing request-error
retry remains read-only and keeps unsaved form values. Processor failures remain
separate from unavailable reads. The angle adapter still groups provider failures
under angle normalization unavailable; exact provider HTTP errors are not exposed.
Production diagnosis of the previously failed dish remains pending deployment and
a controlled retry; synthetic tests do not establish the production root cause.

## Owner retries

A new Generate request can retry a known failure without an operator override.
The API claims one pending marker per preview using a conditional R2 write.
Concurrent requests see processing. A retry can replace a stale marker only if
its ETag still matches.

- A known failure is marked `refused` when the request never left the Worker,
  the provider answered a non-408 4xx status, returned a complete but malformed payload,
  echoed the input or failed an image container check.
  An owner can retry that outcome. After seven days, normal receipts marked
  `expired_ready` or `expired_refused` also allow regeneration.
- Once the gateway receives a valid image, a failed cache-write acknowledgement
  triggers a bounded read of that exact private object. Matching bytes and media
  type allow the gateway to finish the ready receipt. Missing or different bytes
  keep the attempt locked. A receipt failure also cannot authorize a second call.
- Redirects and HTTP 408 and 5xx provider responses, a timeout or network error after sending, a dropped HTTP 200 response body, a legacy failure, an in-flight attempt and an
  undifferentiated `expired` receipt remain blocked with HTTP 409 even after cleanup.
  Expiry cannot prove whether the call was billed. A mapped operator recovery
  can only replay a matching ready image. It cannot reserve another attempt.
- PNG, JPEG and WebP checks at the gateway cover structure and signatures. The
  processor decodes the pixels. A later decode failure cannot authorize another
  paid submission. Keep the original and reconcile the cached result.
- Retries are bounded to two per photo per UTC day (`attempt_retries`) and still
  count against `PORTION_ANGLE_DAILY_LIMIT`. A capped retry returns HTTP 429
  `angle_retry_limit` ("Retry limit reached for this photo today"). A retry blocked by the limit spends nothing.
- The operator recovery below is a separate, explicitly scoped exception for
  a failed original receipt. It never grants an ordinary owner retry on an
  ambiguous outcome or a second recovery for the same request.
- The processor clears its local `attempt.json` marker after any definite gateway
  answer, so the retry reaches the gateway; timeouts keep the marker. The gateway's
  429 `angle_budget_exhausted` and 409 `angle_attempt_unavailable` reach the owner as
  their own failure reasons ("Daily 2.5D limit reached" and "could not be confirmed").

## One-attempt recovery

Only a failed original receipt younger than seven days is eligible for operator recovery. The request checks this age even during cache cleanup. A known refusal
follows the owner retry policy above, including its ordinary daily cap.
New requests now retain an allowlisted failure category and optional provider HTTP
status in private durable SQL; neither source bytes, credentials nor provider bodies
are logged. Legacy reasons remain unknown. Live diagnostic events include only the
opaque attempt identity, outcome, safe failure code and provider status.

After inspecting the failure and obtaining approval for one additional paid attempt,
an operator may set `PORTION_ANGLE_RECOVERY_REQUEST_ID` on the angle Worker to the
**exact** original idempotency key. Never use a wildcard or reset a receipt. The next
authenticated request with matching original bytes may reserve one child attempt.
By default it shares the original daily cap, preserves the original receipt, and atomically
records a permanent original-to-recovery mapping. Concurrent requests, restarts,
removing/reapplying the setting and failed recovery replays cannot reserve another
replacement. In-flight, successful, expired and source-conflicting original attempts
are not eligible for a new recovery. Existing recovery mappings survive expiry of
the original receipt and the removal of the temporary setting.

Remove the setting after the one attempt. Successful results replay from private R2
through the same composition pipeline. No draft edits, approvals or published assets
are changed by authorizing recovery. The processor can also retain a local ambiguous
submission marker; if it blocks before reaching the gateway, reconcile that marker
without deleting the durable gateway receipt. Do not mint a new photo/revision just
to bypass the duplicate-charge guard.

Check both layers before attempting a recovery. If the processor reports a local
`submitting` marker, first match the original request ID and source hash against
the gateway receipt. An in-flight, absent or mismatched receipt is a stop
condition. A scoped gateway setting cannot clear a processor marker. If there is
no supported processor reconciliation path for that marker, leave it in place
and escalate. The gateway tests alone do not establish end-to-end recovery.

This is an operator recovery facility, not automatic retries or an owner-facing
unlimited retry button. If the original error was discarded, approval must acknowledge
that an earlier charge cannot be ruled out. A second failed recovery stays locked.

If the daily cap is already exhausted, explicit approval for an additional, bounded
paid recovery may be represented by a second setting,
`PORTION_ANGLE_RECOVERY_OVER_CAP_REQUEST_ID`, equal to the **same exact original key**.
This never admits ordinary requests over the cap. It admits only that request's one
child, still counts it in daily usage, and cannot bypass its existing child receipt.
Verify current model/resolution pricing against the approved amount before setting
it. Remove both temporary settings after the attempt. Do not raise the normal daily
limit or configure this exception as a default.
