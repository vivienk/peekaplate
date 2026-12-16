# Ingredient icon pipeline implementation plan

This pipeline reuses saved menu extraction and ingredient evidence to generate
ingredient artwork for review and supply the diner ingredient tiles used by the
screen in PR #147. PR #165 owns this logic; PR #147's dish-photo changes are separate.
Artwork approval never confirms a recipe,
changes an allergen classification, or authorizes publication.

## Inspected baseline and design

Implementation starts from develop `bb2e0e8cf71d6f4478538918cb3d3b432bb93230`
(November 12, 2026). The earlier conversation contained the original request but
no implementation. Relevant existing boundaries are:

- `processing/src/peekaplate_processing/run_pipeline.py`: OCR/vision extraction,
  saved reports, and the existing ingredient-review sidecar.
- `ingredient_intelligence.py`: Unicode normalization, exact phrases, source
  evidence and conservative abstention. Its rules and output remain unchanged.
- `review_candidates.py`: snapshot checksum and candidate/source-span validation.
- `backend/src/ingestion/review-bootstrap.ts` and `backend/src/review-command.ts`:
  authorized review sessions and correction handling. No new writes bypass them.
- `processing/src/peekaplate_processing/service.py`: private hosted bundle V1 has
  an exact key set; adding a sidecar requires a negotiated bundle revision.
- `packages/contracts/src/ingredient-intelligence.ts`: existing review-only
  consumer validation; not an icon HTTP API or publication authorization.

The exact [Figma component set 149:2169](https://www.figma.com/design/l7A9n8tACJic0FIhY49Zjw/PeekaPlate?node-id=149-2169)
was inspected in the browser. It has 32 named ingredient variants, small colored
illustrations above light labels, rounded dark tiles, and restrained flat or
simple faceted geometry. Ham is a coral faceted cube; its component measures
92 × 86. The set measures 344.41 × 1128, with 14 horizontal and 12 vertical spacing
shown in the inspector. These set-level values are not a responsive screen spec.
Figma's connector returned a Starter-plan call limit, so exact asset exports,
child styling tokens and high-fidelity design context are unavailable. No artwork
or UI is claimed to match pixel-for-pixel. The diner integration reuses the
repository's existing Figma SVG exports; no generated substitute is approved or
shipped by default.

## Approved artwork delivery

The implemented hosted path replaces the manual export/rebuild requirement for live
menus. After one initial migration/API/diner deployment and review-environment
configuration, `IconStore.review(..., status="approved")` automatically uploads
that exact generated PNG and records its approval through the staff API. No
per-icon source edit, export or diner rebuild is needed. This remains available for deliberate operator artwork reviews. The scheduled flow below can approve validated artwork for a label only after its menu is published.

The dish-details controller asks for the approved artwork matching the existing
published ingredient labels on entry and every 30 seconds while open. Hosted
approved artwork takes precedence over bundled Figma decoration. A missing,
revoked, malformed or unavailable hosted result restores the bundled Figma icon
or visible ingredient text. An image loading failure does the same. Navigation
aborts requests and stops refreshing. Fixture screens never mount this network
controller. Food facts, allergen notes, publication hashes and tracking identities
are not changed by decorative artwork updates.

Private Screen 13 previews keep bundled icons and ingredient text. Only a published
menu makes public artwork requests. This keeps draft labels out of public request URLs.

Generated candidate approvals use the existing review command with the exact private
preview. Approval and rejection serialize on the candidate row. A stale decision
returns a conflict, and a successful approval retains its original command receipt.

### One-time setup

1. Apply `migrations/20261113020000_ingredient_artwork.sql` through the normal
   migration workflow and deploy the updated API and diner once. Staging config
   enables `INGREDIENT_ARTWORK_ENABLED=true`; other environments must enable it
   explicitly. The API reuses the private ingestion R2 binding under a separate
   `ingredient-artwork/<venue>/<sha256>.png` prefix. It exposes only the current
   approved object through its authenticated-review/public-read routes.
2. Keep the diner's existing live-menu `VITE_PUBLIC_API_URL` configuration. No
   additional browser credential or artwork URL setting is needed.
3. In the trusted review process, configure `INGREDIENT_ICON_API_URL` (HTTPS API
   origin), `INGREDIENT_ICON_VENUE_ID`, and `INGREDIENT_ICON_STAFF_TOKEN` (a current
   staff token with owner/editor membership in that venue). Never put this token
   in `VITE_*`, Git, a browser, or a generation prompt. Local HTTP is allowed only
   on localhost/127.0.0.1 for tests. Partial configuration fails explicitly.

Approve the exact image using the existing Python API or the new review CLI:

```sh
PYTHONPATH=processing/src python -m peekaplate_processing.ingredient_icon_delivery \
  --catalogue work/ingredient-icons --asset-id <exact-asset-id> \
  --status approved --reviewer <reviewer-name> --reason 'Ingredient and style checked'
```

With delivery configured, approval calls the API automatically. Without it, the
CLI explicitly reports local-only review. Generated PNG is the hosted transport
format; WebP must not be silently converted after its hash was reviewed. The
existing static exporter remains an optional offline workflow, not a prerequisite
for the live screen. The real coconut/chicken candidates remain unapproved until
a human explicitly reviews them.

### Routes and authority

- `GET /venues/:venueId/ingredient-icons?label=<normalized label>` returns the
  current review version to authorized staff.
- `POST /venues/:venueId/ingredient-icons/review` takes the strict shared
  `ArtworkCommandSchema`. Approval includes exact PNG bytes/hash, source asset,
  recipe/style, rights confirmation, reason, command ID and expected version.
  Revocation includes label, reason, command ID, expected version and
  `status: "revoked"`. A new approval can replace revoked art at the next version.
- `GET /public/venues/:venueId/ingredient-icons?label=...` returns only approved
  decorative mappings for those labels. It does not declare that a dish contains
  an ingredient. Reads are venue-scoped and return no reviewer/provenance data.
- `GET /public/venues/:venueId/ingredient-icons/image?label=...&sha256=...` checks
  current approval, reads the bounded object, checks its hash, then rechecks
  approval. Old/revoked URLs return 404. Catalogue and image responses use
  `Cache-Control: no-store`; an already-open screen refreshes within 30 seconds
  plus request time. This is bounded refresh, not instantaneous push revocation.

Review reauthorizes owner/editor membership inside the transaction. It locks the
command and label stream, checks the expected version, stores bytes before the
approved pointer, then atomically writes the canonical event, projection, command
receipt and outbox. A failed upload never publishes a pointer. A failed database
transaction may leave an unreachable private content object; no route serves it.
Pure event replay updates no storage and emits no work. Repeated commands return
the saved result without restoring a later-revoked pointer or writing bytes again.

The initial upload occurs outside the write transaction. After authorization,
receipt and expected-version checks, Phase C ensures the exact object again while
holding the same transaction-level blob lock as cleanup. Cleanup may have deleted
the first upload while approval waited; this final storage operation repairs that
race before an approved pointer commits. It deliberately holds the transaction
during R2 verification/repair; SQL timeouts do not bound R2 latency. Session locks
are unsuitable for the pooled Hyperdrive path. The real PostgreSQL interleaving
regression reproduces the missing-object failure and verifies exact-byte recovery.

The Python delivery hook persists a credential-free request before sending it.
Network retries use the same command and expected version; a lost reply can be
recovered by repeating the same review. Version conflicts never silently rebase
over another reviewer. Three bounded transport attempts are made; an outage
returns an explicit error with the local decision/request retained. Recovery is
a retry of that approval, not an export or rebuild. Tokens are never persisted.

This code change does not deploy services, apply hosted migrations, provision
credentials, or prove live Gemini acceptance. Hosted generation scheduling and a
visual review UI remain separate from this approved-art delivery path.

The curated vocabulary includes all 32 observed names and four explicit
plural/seed aliases. Other explicit ingredient phrases now receive deterministic
artwork identities without adding food-classification rules. Chicken is not mapped to grilled chicken,
rice is not mapped to sushi rice, and egg is not mapped to poached egg.

## Background generation and automatic approval

The owner console has no illustration controls. The existing scheduler uses the
OpenRouter-capable service, `ingredient_artwork_generation` reservations and private
candidate storage. It validates generated artwork and approves it automatically
once its label is in a current, hash-verified published menu bundle. Unpublished
labels and failed or rejected candidates stay private. Screen 13 preview is unchanged.

Owner-typed ingredient saves record placeholders with `first_draft_id`; OCR saves record job
placeholders. Both queue the venue. The 15-minute scheduler reads queued venue ids through a
restricted security-definer function, then uses tenant-scoped transactions. It considers only
owner-verified, current, non-rejected drafts from completed uploads or manually entered dishes.
Confirmation requeues the venue inside the verification transaction. Saves and extraction can
record placeholders, but do not authorize a provider call. Editing a dish clears verification;
its changed ingredients become eligible only after confirmation again.
The existing fallback for an already published ingredient remains scoped to the live
menu and a prior eligible failed reservation. A draft edit cannot add a new label
to that published set. Approved icons are reused
by normalized ingredient label; diner requests use the published dish ingredients and never
start generation. Queueing is immediate; processing waits for the next scheduler pass and its
existing per-run and spending limits. Exhausted venues
rotate to the end of the queue so they cannot starve other venues.

Each provider call commits a reservation before sending a single label to
`POST /v1/ingredient-icons/generate`. Upload and background generation use the same venue and
global budget locks. All reservations count, including failures, crashes, invalid responses and
lost replies. An uncertain call is never automatically retried. Limits are 40 attempts per venue
per rolling 24 hours, 200 globally per UTC day, and 20 per uploaded source for owner-triggered
calls. The background scheduler attempts at most four labels (one per venue) per run.

GPT-6 Luna is an opt-in fallback for a published label after the processor reports a provider
or background-removal failure before candidate bytes are stored. It uses the Responses image tool
with GPT Image 2.5 Flare and requests a transparent PNG. Both the OpenAI request
and processor validation use manual redirect handling supported by workerd; non-success
responses are rejected without following Location or forwarding credentials. Each label gets at most one fallback
reservation. It counts against the same venue, global, and source budgets. Validation or
storage failures and lost replies do not qualify. The usual PNG validation and published-label
checks still control automatic approval, and existing artwork decisions block fallback generation.

Apply `20261130130000_ingredient_artwork_luna_fallback.sql` before the compatible API rollout.
Deploy the extractor and processor for explicit failure classification. Luna calls the Responses
image tool from the API Worker using its existing `OWNER_AI_OPENAI_API_KEY` and
`OWNER_AI_OPENAI_PROJECT_ID` bindings. It sends the candidate PNG, with the existing service
credential, to the processor for full image decoding and transparency validation. Configure
`INGREDIENT_ARTWORK_LUNA_FALLBACK_SCOPE` on the API after verifying that the project permits the
image tool. Its JSON specifies one `venueId` and up to two exact normalized ingredient `labels`.
Missing or invalid scope disables Luna. Historical failures stay ineligible by default. An operator
can mark a specific failed row eligible after checking the exact reservation's request-stage 502
log and confirming that it has no private candidate bytes or current artwork decision.

On an OpenAI fallback failure, the API Worker logs a fixed failure category,
HTTP status when available, an allowlisted OpenAI code, and a strictly formatted
request ID. It discards the provider message, response body, API key, and project
identifier. A failed claim still counts as the label's single fallback attempt.

Candidates retain their original command ID and expected artwork version. The existing review
command returns the original receipt on replay; it does not mint a fresh approval against the
latest version. A replay after revocation or replacement therefore cannot restore stale artwork.
Typed and extracted ingredients use the same queue and approval rules. Automatic
approval records a scheduler identity, reuses the exact stored content and
preserves the existing version check, event and outbox. Previously generated
pending artwork is eligible without a second provider call. The manual
operator API remains available for deliberate artwork decisions.

Automatic approval isolates each pending candidate. A candidate whose private object is missing,
oversized, undecodable or for another reservation is marked `failed` (not Luna-eligible); a
storage or conflict error skips it for that run only. Either way the scheduler logs
`ingredient_artwork_candidate_skipped` with the venue id, the published label, the reservation id
and a fixed reason code, then tries the next candidate (at most five per venue per run) and
generation. A venue-level failure logs `ingredient_artwork_autogen_venue_error` with the venue id
and a fixed reason code. Error messages, object keys and secrets are never logged.

Apply `20261130120000_ingredient_artwork_candidates.sql` after #305's reservation migration.
It extends that table and adds the queue, rather than creating a second candidate ledger.
Rollback is forward-only to preserve evidence of paid calls.

Production activation requires the migration, `INGREDIENT_ARTWORK_ENABLED=true`,
`INGREDIENT_ARTWORK_AUTOGEN=true`, and the `*/15 * * * *` cron on the API worker. Both development
and production use the same implementation. Preserve the live API's other bindings and triggers;
the production template is not a complete copy of live configuration. Generation uses the existing
OCR host's `OPENROUTER_API_KEY` (or dedicated `INGREDIENT_OPENROUTER_API_KEY`) through #305's adapter.
The portion-only extraction worker cannot serve this route. No new Gemini key is required.

## Ingredient placeholders from the OCR pipeline

When the OCR pipeline saves a menu's drafts (`persistExtractedDrafts`), every
ingredient label it found is recorded once per venue in
`app_private.ingredient_artwork_placeholder` (migration
`20261116010000_ingredient_artwork_placeholders.sql`), in the same transaction as
the drafts, so a failed save leaves none behind. Labels use the artwork label
rules (`artworkLabel` + `ArtworkLabelSchema`); names they cannot express, such as
ones with digits, are skipped, and one job records at most 500 labels. A repeated
label keeps the first job that saw it.

A placeholder carries no image and approves nothing: it is a separate table, so
the event-sourced `ingredient_artwork_current` review flow, its versions and the
diner are unchanged. The diner keeps its fallback (bundled Figma icon or the
ingredient name) until validated artwork is approved. Runtime may only read and
insert placeholders (no update or delete), under forced tenant RLS.

`GET /venues/:venueId/ingredient-icons/pending` (signed-in staff of that venue,
`INGREDIENT_ARTWORK_ENABLED=true`, `no-store`) lists labels with no approved
artwork: never approved or revoked. Membership is rechecked and locked in the
same transaction as this private read, including after the route's preflight.
It is the to-do list for artwork generation and review; it does not start
generation. Tests: `backend/src/ingredient-artwork-placeholders.test.ts`,
`backend/src/ingredient-artwork-placeholders.integration.ts` and
`tests/db/artwork_placeholders.sql`.

## Implemented local slice

`ingredient_icons.py` provides a private post-processing API and CLI. It validates
the original extraction snapshot and review evidence, calls the existing
ingredient-intelligence producer, and emits `ingredient-icons.v1`. Each entry
retains its original phrase, normalized phrase, ingredient index, source evidence,
grounding reason, optional artwork ID and text fallback. Every entry still needs
review. Empty/missing ingredient lists remain unknown.

Exact vocabulary matches with evidence can propose artwork even when the food
classifier has no rule for that phrase. This adds no allergen knowledge. Missing
evidence, qualified contexts and vision transcription remain unresolved. The
original extraction, allergen/dietary output and all existing review/publication
commands are untouched. The sidecar is not added to the hosted V1 bundle.

`IconStore` accepts curated exports or externally generated artwork. It checks
PNG/WebP format, byte and dimension limits, square geometry up to 2048 pixels per edge, single frame,
transparent corners and visible content. It requires a rights assertion and
provenance/recipe fields. Generated records must be supplied with model and prompt
provenance by the operator; the current free-text recipe is not a verified provider
receipt. It stores immutable content-addressed JSON records and base64 blobs in a
trusted private local directory. This portable local format is not the proposed
R2 delivery format.

Registration creates no approval. An explicit local operator decision records
reviewer, reason and approved/rejected status against the exact asset version.
The selection manifest pins that version. Missing decisions, rejection, wrong
ingredient joins, missing bytes and checksum mismatches fall back to text. Identical
imports/decisions are idempotent; conflicting overwrite attempts fail. Decisions
are final in this offline store: revisions need a new asset recipe/version. A
hosted approval/revocation path described above owns current diner delivery separately from these immutable local decisions.

The deterministic output cache key covers source/draft evidence digests, mapping
and style versions, and resolved artwork versions. Each build revalidates assets;
a cached proposal never grants approval. The original proposal builder makes no provider calls; the opt-in generation stage
now generates missing artwork within an explicit request budget.

### Local APIs and commands

From the repository root, reuse an existing extraction without rerunning OCR:

```sh
uv run --project processing --frozen python -m peekaplate_processing.ingredient_icons \
  --input work/example/extraction.json --output work/example/ingredient-icons.json
```

Optional `--catalogue work/private-icon-catalogue --selections selections.json`
resolves reviewed artwork. Selections are an object such as
`{"salmon":"<64-character asset ID returned by register>"}`. With no catalogue,
all entries retain text fallbacks. Outputs are create-only; choose a new path.
The existing pipeline CLI accepts `--ingredient-icons` to write this sidecar
after extraction. A sidecar error returns failure while retaining extraction.

Python callers use:

```python
store = IconStore(Path("work/private-icon-catalogue"))
asset_id = store.register(
    exported_png_bytes, ingredient_id="salmon", origin="curated",
    provenance="Figma ingredient component export and asset source record",
    recipe="export revision 1", rights_confirmed=True,
)
store.review(asset_id, status="approved", reviewer="actual reviewer ID",
             reason="Identity, style, rights and small-size legibility checked")
proposal = build_icon_handoff(report, store=store, selections={"salmon": asset_id})
```

These are trusted offline operator APIs, not authenticated service endpoints.
Do not expose arbitrary catalogue paths, reviewer IDs or selections to browsers.

## Remaining implementation sequence

### 1 Obtain and approve the reference asset pack

Export the illustration children for all 32 variants, not screenshots of whole
tiles. Record node ID, file revision, original dimensions and permitted use for
each asset. Preserve original bytes. Inspect light/dark contrast and legibility
at the actual icon slot size; the tile's 92 × 86 dimensions are not icon dimensions.
Import approved exports and pin a selection manifest. Curated assets come first.

For missing vocabulary, a future worker may generate an isolated decorative
illustration with transparent background, restrained flat/faceted geometry,
reference palette and no text, tile, plate or photographic texture. Use the
exported approved reference pack only where permitted. Require a design review
against the exact reference. Decorative icons must never be represented as a
capture of the restaurant's dish or as evidence of ingredients/portion size.

### 2 Generation implementation and hosted follow-up

Define a typed generation recipe containing taxonomy ID, style/reference digest,
prompt version, provider, model version, seed/settings and output format. Derive
the job idempotency key from all of these fields. Send only the canonical ingredient
label and approved style references, never private menu evidence or customer data.
Reuse existing Worker job claims, fencing tokens and retry conventions; do not call
an image provider in an HTTP request or database replay. Limit attempts, elapsed
time, concurrency and per-venue spend; persist terminal errors and use a DLQ.
Return text while a job is pending, rejected, unavailable or out of budget.

Local generation is implemented in `ingredient_icon_generation.py`. It detects
explicit ingredient fields from the existing extraction, preserves coconut versus
coconut milk, and creates a request per unique label/style/prompt/provider/model.
Each request has draft ID/index and ingredient-index bindings. The Gemini adapter
uses a fixed Google endpoint, header authentication, disabled redirects, a socket
timeout and bounded response reads; it makes no hidden retries. The model defaults
to `gemini-3.1-flash-image`, following [Google's image-generation reference](https://github.com/google/skills/blob/main/skills/cloud/gemini-api/references/media_generation.md).
A maximum of 20 new requests per invocation is allowed; cached images cost no new
calls. A local exclusive claim prevents concurrent generation for the same key.
A killed process leaves its claim for operator reconciliation before a retry.
Provider failures, invalid/opaque artwork and exhausted budgets are explicit states.
The provider may return an opaque image despite the prompt: this is rejected, never
silently presented as transparent. Review output exits nonzero for partial failures.

`plan_generation` and `complete_generation` also support tool-enabled orchestration:
the agent reads the actual request prompt, calls its image tool, and imports the
actual returned bytes under the same request. This is how the coconut example was
executed here. It is not evidence that the unattended Gemini adapter ran live.
No API key is present in this checkout. The built-in image tool does not expose its
exact model version; provenance records `builtin-model-undisclosed` honestly.

Vision-transcribed ingredient names can receive private candidate illustrations
when they occur literally in the draft text and are not qualified. They remain
`vision_unverified`; this does not change AI-02 abstention, source evidence, approved
icon selection, allergen status or owner confirmation. OCR phrases with missing
source evidence or qualified contexts do not trigger generation. Text normalization
is not semantic ingredient recognition: malformed/unknown text needs owner review.

To generate automatically after the existing extraction (configure `GEMINI_API_KEY`
securely in the environment first):

```sh
uv run --project processing --frozen python -m peekaplate_processing.run_pipeline \
  --input menu.pdf --run-dir work/menu-run --generate-ingredient-icons \
  --max-icon-requests 10 --icon-rights-confirmed
```

To generate from a saved extraction without another OCR/model extraction:

```sh
uv run --project processing --frozen python -m peekaplate_processing.ingredient_icon_generation \
  --input work/menu-run/extraction.json --catalogue work/ingredient-icons \
  --output work/menu-run/ingredient-artwork --max-requests 10 --rights-confirmed
```

The output directory contains `index.html`, actual PNG/WebP files and
`generation-results.json`. The JSON maps each draft ingredient to its request and
asset. All artwork remains unapproved. A rerun uses a new review output directory
and the same catalogue to reuse cached images. The catalogue is private, trusted
local state, not an HTTP authorization boundary. Rejected artwork is not used by
the approved-selection resolver; cached candidates remain available for audit and
must not be treated as approved because generation was cached.

The generated coconut example is stored outside source code under
`outputs/coconut-generation-live/` in the project workspace. Its input is synthetic
saved extraction, not a fresh live OCR test. Actual image generation, import,
transparent-image validation and zero-call cache reuse were exercised. Visual
style is a candidate based on the inspected Figma geometry; exact exported Figma
assets and final visual approval remain outstanding. The first concept is simpler;
the request-generated candidate includes a whole coconut, half and pieces.

Hosted generation queues, global spend limits and visual review UI remain future work. Authenticated decorative artwork review/delivery and revocation are now implemented as described above.

### 3 Original broader hosted plan (automatic decorative delivery above now implemented)

Introduce strict TypeScript schemas for icon proposals, generation recipes,
asset metadata and review commands, with shared Python/TypeScript fixtures.
Keep them separate from the existing ingredient-intelligence contract.

Proposed storage records:

| Record | Identity and responsibility |
| --- | --- |
| Ingredient vocabulary | Versioned canonical ID, display labels, explicit locale aliases |
| Icon asset | Immutable content digest, style/recipe identity, origin, rights provenance |
| Artwork review | Append-only decision/revocation for exact asset version, actor, time |
| Draft icon proposal | Venue/job/extraction/draft/effective-revision digest and ingredient index |
| Approved icon selection | Revision-bound canonical command result, separate from food approval |
| Generation job | Idempotency key, claim/lease/fencing, attempts, result/error |

Use forward SQL migrations, restricted runtime roles and RLS. Venue-scoped
proposals and private generated candidates stay in private R2 prefixes. Only
centrally approved generic catalogue assets may be shared across venues. Upload
by content hash with create-only semantics; retain MIME, dimensions, hash and
provenance. Raw image bytes, not base64 JSON, belong in hosted R2.

Changing a source, corrected ingredient list, evidence, taxonomy, style or selected
asset invalidates the proposal/confirmation. Rebuild from the current effective
review revision; never accept a browser-provided input digest as authority.

### 4 Add authenticated API and review UI

The following endpoints are proposed, not shipped:

| Endpoint | Behavior |
| --- | --- |
| `GET /venues/:venue/ingestions/:job/ingredient-icons` | Current authorized draft proposals, originals, evidence and fallback reasons; `no-store` |
| `POST /venues/:venue/ingredient-icon-jobs` | Staff-authorized bounded request; 202 and idempotent job identity |
| `GET /venues/:venue/ingredient-icon-jobs/:id` | Current membership check, pending/ready/failed state |
| `POST /venues/:venue/drafts/:draft/ingredient-icon-decisions` | Expected revision and command ID; record owner selection through canonical command path; 409 if stale |
| `POST /internal/ingredient-icon-assets/:id/reviews` | Separately authorized artwork approval/rejection/revocation |

Every request derives venue/actor authority from verified authentication and
current membership, including retries. Reject cross-tenant joins and stale
extraction/session pointers. Rate-limit job creation. Do not accept arbitrary
provider URLs, local file paths or claimed reviewer identity. Atomically record
domain event, projection, command receipt and outbox; replay has no side effects.

The owner UI shows original phrase, evidence, proposed normalized name, artwork
origin, unresolved reason and separate ingredient/artwork decisions. Sauce names
never expand into a guessed recipe. Missing artwork does not block reviewing
valid facts. Ingredient corrections invalidate existing selections; neither an
artwork approval nor a saved draft can skip the allergen/human-review gate.

### 5 Food publication remains unchanged

The live artwork catalogue decorates ingredient labels already present in the
verified published menu. It cannot add ingredients, change allergen facts, approve
a draft or publish a menu. Artwork approval and revocation have their own
versioned event stream. Dynamic artwork is deliberately outside the immutable
food-content bundle; public responses contain only generic decorative mappings,
not source text or unpublished dish associations. Existing menu withdrawal and
publication refresh behavior remains authoritative for which dishes can be seen.

## Acceptance tests and rollout

Local tests cover unchanged upstream classifications and drafts; exact/alias
matching; unknown/empty input; qualified/missing/vision evidence; checksum and
offset rejection; pending/rejected/mismatched/corrupt artwork; image validation;
idempotent storage and conflicting decisions; deterministic cache invalidation;
CLI and pipeline opt-in. Synthetic pixels test transport, not visual fidelity.

Hosted acceptance must additionally cover current membership on every route,
cross-tenant and guessed IDs, expected-version conflicts, duplicate requests,
concurrent workers and expired claims, provider timeout/rate-limit/invalid images,
budget enforcement, R2 conditional writes, stale approval invalidation, revocation,
withdrawal and immutable publication hashes. Run a synthetic upload-to-review-to-
publication-to-diner flow, then a restaurant-validated pilot. Roll out behind a
default-off feature flag; disabling it restores text-only ingredients. The plan
does not authorize deployment or change any existing food-safety review policy.

## Historical verification before automatic delivery

- PASS: `PYTHONPATH=processing/src ../noka-pr118-20261110/venv/bin/python -m unittest discover -s processing/tests` — final full suite: 527 tests in 68.976 seconds.

- PASS: `PYTHONPATH=processing/src ../noka-pr118-20261110/venv/bin/python -m unittest discover -s processing/tests -p 'test_ingredient*.py'` — 24 tests after the corrupt-record fix.
- PASS: `PYTHONPATH=processing/src ../noka-pr118-20261110/venv/bin/python -m unittest discover -s processing/tests -p test_review_candidates.py` — 17 tests.
- PASS: `pnpm context:refresh` and `pnpm verify context:check docs:check`, with installed Node 24.16 on PATH and `pnpm_config_verify_deps_before_run=` to avoid unrelated automatic package installation.
- PASS: `git diff --check`.
- NOT RUN: frozen Linux dependency verification, full JavaScript check/build, hosted/API/database/browser acceptance and live unattended Gemini generation. No JavaScript, SQL or public UI behavior changed.

Python checks use an existing isolated Python 3.12 environment with pydantic
2.14.3 and Pillow 13.0.0; repository pins are different. Passing local checks do
not establish frozen production compatibility. No remote push, PR or deployment
was performed.

The generation follow-up adds focused tests for novel ingredient detection, deduplication, request budgets, claims, cache corruption/model invalidation, provider parsing/authentication, vision-only candidate boundaries and pipeline CLI invocation. Mock images verify mechanics only; the separate coconut tool run verifies actual image output.

Generation verification: full Python suite PASS, 536 tests in 48.875 seconds; focused ingredient suite PASS, 33 tests after adding draft/index bindings. The Python environment is the same non-frozen environment recorded above.

Final adapter hardening: 34 focused ingredient tests pass after adding malformed provider-container cases; those cases produce per-ingredient failures and continue the batch. The earlier 536-test full suite predates this narrow hardening.

## PDF to illustration integration verification

The added integration regression runs the actual pipeline CLI against a generated synthetic PDF containing coconut. Only the external text-model answer and image-provider HTTP response are mocked. Native PDF acquisition, extraction validation, ingredient detection, generation planning, Gemini response parsing, image validation/storage and review export all run normally. It asserts original PDF-byte preservation, draft-to-image bindings, PNG/gallery output, unchanged review/publication states, and exactly one image request across two extraction runs. The focused ingredient suite passes 35 tests. This proves local wiring; it is not a live Gemini or hosted deployment test.

Final verification rerun: PASS — 538 Python tests in 51.950 seconds, including the PDF-to-illustration/cache integration regression. Context/documentation checks and diff whitespace check pass. Uses the existing local Python environment, not the frozen deployment runtime.

## Diner integration verification (PR #165)

- PASS: focused Python ingredient tests — 38, including reviewed coconut export and rejection/corruption boundaries.
- PASS: `pnpm verify typecheck`; all workspace packages.
- PASS: `pnpm verify test` with local networking permitted — 1,423 unit tests (4 skipped) and 74 script tests.
- PASS: `pnpm --filter @peekaplate/diner build` — initial JavaScript stays below the existing budget.
- PASS: `pnpm verify lint context:check docs:check`.
- PASS: the ingredient rendering/error-fallback test and existing allergen accessibility test in `tests/e2e/menu-states.spec.ts`; screenshot inspected at 390px. A temporary configuration changed only the local port to 5283 and started only the diner server because port 5173 was occupied.
- NOT RUN: hosted publication-to-diner acceptance, live Gemini API generation, or visual approval of the real coconut candidate. PR #147's fixture photos are separate and were not copied into this branch.

## Automatic delivery verification

- PASS: full local Python suite and 43 focused ingredient tests, including approval-triggered delivery, exact PNG bytes, safe replay after a lost response, and rejection of unreviewed art.
- PASS: `pnpm verify typecheck test build` — 1,429 unit tests (4 skipped), 74 script tests, both frontends and Worker dry-run.
- PASS: `tests/e2e/ingredient-artwork.spec.ts` in an isolated diner browser harness on port 5283: the same open screen acquires approved art, restores fallback after revocation and stops requests on teardown. API responses in this browser test are synthetic.
- NOT RUN locally: real PostgreSQL suite (Docker is unavailable). `backend/src/ingredient-artwork.integration.ts` is included by the existing CI database runner and covers real approval/read/image/revocation routes, tenant/RLS boundaries, transaction failure, concurrency, receipt replay and event reconstruction.
- NOT RUN: hosted deployment/migration, live configured staff-token delivery, live Gemini image generation. Initial deployment/configuration is required; subsequent artwork approvals need no export/rebuild.

After reconciling develop: PASS `pnpm verify lint typecheck test context:check docs:check` — 1,584 unit tests (4 skipped) and 79 script tests. Node 24.16 and installed frozen dependencies were used with automatic dependency reinstallation disabled (`pnpm_config_verify_deps_before_run=`). The indexed-PNG regression passes in both backend (7 focused cases) and Python delivery (6 focused cases). No application conflict occurred; context and append-only error records were reconciled.


## Historical owner upload integration (November 29, 2026)

The background-generation section above supersedes this initial workspace trigger
and manual artwork review flow. Current generation requires dish confirmation.

The owner workspace now starts decorative generation when an uploaded source has
finished extraction and the owner reaches dish review. It resumes unclaimed work
on subsequent workspace visits. Each POST processes one missing label from the
requested source's effective saved ingredients, including corrections on its active owner review; explicit empty or null corrections clear the original list. Older drafts do not require ingestion-time placeholder rows; the browser cannot submit an arbitrary
prompt or another venue's source. The authenticated extraction gateway forwards
the request to the existing Gemini image adapter. It does not rerun OCR or alter
OCR's two-attempt budget.

A forward migration records each provider reservation before the call. Concurrent
requests serialize per venue; successful, failed and uncertain attempts all count
against 20 images per source and 40 per venue in a rolling 24 hours. Already
approved or revoked labels are not automatically regenerated. A lost response is
not retried as a new paid call. A reservation older than five minutes is shown as
unavailable; operators must reconcile it before any deliberate paid retry. The
owner can leave the screen; later unclaimed labels resume on the next visit.
This is workspace-driven generation, not an unattended background queue.

Candidates are held under private-ingredient-candidates/<venue>/<id>.json in the
artwork bucket (or ingestion bucket fallback). List responses contain metadata;
only the separately authorized candidate read returns exact PNG bytes. The owner
reviews a real image and explicitly approves or rejects it. Approval uses #165's
existing versioned command, receipt, event and outbox path. Generation itself
never changes artwork approval, ingredients, allergens, dish verification or
menu publication. An intervening artwork decision invalidates the candidate's
pinned expected version. Revoked approvals are not offered for replay.

Deployment requires the generation migration, updated API, extraction gateway /
Python image, and owner frontend; enable INGREDIENT_ARTWORK_ENABLED on the API
and configure GEMINI_API_KEY on the extraction service. The restricted production
portion-only service does not accept generation. Existing production enablement
flags are preserved. This change does not deploy or make paid provider calls.

Private candidate objects should follow the venue's private review retention
policy; they are intentionally excluded from the public artwork orphan collector.

### OpenRouter provider

Ingredient candidates use INGREDIENT_OPENROUTER_API_KEY when set, otherwise the
existing OPENROUTER_API_KEY on the extraction service. They
use OpenRouter's fixed google/gemini-3.1-flash-image model through the image API.
A request asks for one 512-resolution square image, inline bytes only, with no
automatic retries. Direct Gemini remains available when neither OpenRouter key is configured. Provider/model provenance stays exact; image validation and explicit
owner approval remain required. There is no fallback paid call after a failure.

The image model can return an opaque PNG even when asked for transparency. The
processor separates the subject with its existing local cutout model before
validating and saving the private PNG. Cutout has a 20-second subprocess deadline
and adds no provider call. Transparent source images take the existing path.
A failed cutout creates no candidate image. Existing failed reservations remain
in the spend ledger and require reconciliation before any deliberate retry.

The staging extraction workflow copies the staging-environment OPENROUTER_API_KEY secret
into the Worker as INGREDIENT_OPENROUTER_API_KEY using a temporary mode-600 secrets file during the existing
reviewed-main deployment. The dedicated secret belongs to the container environment
allowlist and does not enable additional OCR providers. The workflow's explicit probe-openrouter operation runs only on protected main, checks an exact SHA
and makes one synthetic coconut request using that secret in Actions; it neither
deploys nor accesses a tenant. Its short-lived artifact contains synthetic image
bytes and a credential-free result. A passing provider probe is not proof of the
deployed owner upload path.

Reference: [OpenRouter image API](https://openrouter.ai/docs/guides/overview/multimodal/image-generation).

### Develop and production rollout

The target is the develop integration branch and the live production owner flow,
not the staging test. The production extraction Worker peekaplate-extraction-production
already has OPENROUTER_API_KEY and serves extraction.peekaplate.app with OCR enabled.
The checked-in wrangler.ocr.production.jsonc represents that service separately
from the portion-only Worker. Reuse its current credentials; do not copy staging
secrets or deploy the portion-only template over OCR. A dedicated ingredient key
can override the existing OpenRouter key without changing OCR configuration.

Before enabling INGREDIENT_ARTWORK_ENABLED on the live API, apply
20261130010000_ingredient_artwork_generation.sql using the existing production
migration owner and verify prior artwork migrations. Deploy the reviewed extraction
service, API and console from the release revision while preserving live production
Hyperdrive, queues, variables and secrets. The repository API template does not
contain the live Hyperdrive binding and is not a safe direct production deployment.
Verify multiple distinct extracted ingredients through generate/review/approve
and the unchanged publication gate; a coconut-only provider probe does not establish
that acceptance. The earlier staging probe was cancelled after the scope correction.

### Explicit recovery accounting

Operator-authorized recovery appends a timestamp to `recovery_attempted_at` on the existing generation reservation before each provider request. A database trigger prevents erasing or rewriting earlier timestamps. Original and fallback reservations remain intact. Source, rolling 24-hour and global UTC-day budgets include every additional timestamp irrespective of outcome. This migration adds no public retry endpoint and does not automatically retry uncertain calls. Operators must retain published-label and current-artwork version guards.

For a manual recovery, take the same transaction-scoped advisory locks as `claimCandidate` in the same order. Lock `icon-generation:<venue UUID>` first, then `icon-generation:global` with `hashtextextended(..., 0)`. Under those locks recheck the publication, artwork version, failed reservation and all three limits using the counting rules in `hasArtworkBudget` (20 per ingestion job, 40 per venue in 24 hours, 200 globally per UTC day). Append exactly one timestamp and commit before any provider call. If a guard fails, the commit is uncertain or the approved operation has already been reserved, stop and reconcile. The append-only trigger preserves history. It does not reserve capacity on its own.

Completed Luna responses may contain one finished image plus an empty generating placeholder. The adapter accepts exactly one completed image, ignores only generating entries without a result, and still rejects extra image results, unfinished-only responses and unknown states. Saved provider responses can be revalidated during explicit operator recovery without another paid generation call.
