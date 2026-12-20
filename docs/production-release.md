# Production release during the Meta freeze

Use a reviewed exact commit from the official repository's **develop** branch for a manual production release during the freeze. This is a proposed exception to the source-branch rule in [ADR 0012](adr/0012-main-environment-promotion.md). Keep its independent release sign-off and separate environment boundaries. Do not deploy to the existing Meta staging projects or update main. Inspect the exact candidate in an isolated environment before domain cutover.

## Targets

| Surface | Production target |
| --- | --- |
| Owner | `https://peekaplate.app/owner-auth` on Pages project `peekaplate-console-production`. Redirect the owner apex to this entry. |
| Diner | `https://diner.peekaplate.app/diner/<slug>` on Pages project `peekaplate-diner-production`. Use the current publication resolver, existing slug and signed menu scope. |
| API | `https://api.peekaplate.app` on Worker `peekaplate-api-production`. |
| Menu OCR | Reserved `https://extraction.peekaplate.app`, using the bounded container and authenticated source path when separately configured. |
| Portion processing | `https://portions.peekaplate.app` on Worker `peekaplate-portion-production`, with the bundled local cutout model. |

Check the existing Cloudflare DNS and HTTPS rules before attaching custom domains. Preserve existing mail DNS and the .io site. Provision a dedicated production Supabase database and restricted runtime login/Hyperdrive for new deployments under ADR 0012. Apply the reviewed migrations to the intended database. Keep the production extraction R2 bucket, queues and DLQs separate from staging. Verify private access settings for the production R2 bucket and use the separate queues and DLQs in [the API config](../backend/wrangler.production.jsonc). Both primary queues should stay paused until the first bounded production acceptance window.

## Build and release

1. Record the candidate SHA, passing CI and independent end-to-end evidence. Test a fresh database and a rollback before any production traffic. Reject candidate builds that use a staging origin, demo or fixture mode.
2. Configure the exact production Supabase callback URLs at `https://peekaplate.app/auth-confirm.html` and `https://peekaplate.app/auth-reset.html`. The callback also accepts Pages' clean URLs. Configure the approved production email sender. Keep only the public Supabase URL and publishable key in the console build. Set `VITE_OWNER_AUTH_ENABLED=true` and `VITE_PUBLIC_API_URL=https://api.peekaplate.app` there.
3. For diner, set `VITE_MENU_SOURCE=live` and `VITE_PUBLIC_API_URL=https://api.peekaplate.app`. Build with `pnpm --filter @peekaplate/diner exec vite build --base=/diner/` and use `pnpm prepare:app-site --diner frontend/diner/dist --output NEW_OUTPUT_DIR` for explicit slug and legacy QR routes. Set an `/ /owner-auth 302` rule in the production console build's `_redirects`. Use the existing S13 preview and publish components.
4. Run `node scripts/check-production-config.mjs` to check the repository templates. In a private release checkout, resolve both placeholders in `backend/wrangler.production.jsonc` before running the release preflight.
   - Replace `SET_VERIFIED_PRODUCTION_HYPERDRIVE_ID` with the dedicated production binding ID verified against the dashboard. Leave `PEEKAPLATE_APPROVED_SHARED_HYPERDRIVE_ID` unset for a dedicated binding.
   - For an approved continuity release of the existing `peekaplate-api-production` Worker on the shared, staging-named Hyperdrive, verify the currently deployed binding ID and its database target against the approved production deployment. Preserve that ID in the private configuration and supply the independently checked live ID in the preflight process as `PEEKAPLATE_APPROVED_SHARED_HYPERDRIVE_ID`. The exception requires the same `HYPERDRIVE` ID in the production API, operator approval and known staging binding. Use the exception only to retain the existing database connection. Record the release approval and deployment version in the private release record.
   - Replace `SET_VERIFIED_PRODUCTION_LUNA_FALLBACK_SCOPE` with the exact current approved production scope. Wrangler expects a string containing strict JSON of the form `{"venueId":"<canonical-lowercase-uuid>","labels":["<normalized-label>"]}` with one or two normalized labels. Supply the current deployed scope string independently in the preflight process as `PEEKAPLATE_APPROVED_PRODUCTION_LUNA_FALLBACK_SCOPE`. Use the exact string including any whitespace. Missing, empty, unresolved, invalid or changed scope blocks release.
   - Keep both values in approved private operator channels. Run `node scripts/check-production-config.mjs --release` against the resolved checkout. Clear the preflight environment variables afterwards. Require a pass before running `wrangler deploy --dry-run --config wrangler.production.jsonc` in the backend directory. Check the [extraction configuration](../backend/wrangler.extraction.production.jsonc) too. Supply the auth issuer, menu-signing JWK and unique service and signing secrets through approved operator channels. Confirm all bindings and feature flags against the intended deployment. Keep the live Workers unchanged until these checks pass.
5. Deploy the exact verified SHA, with explicit production project names and code hashes. Verify first signup confirmation and sign-in, S05 profile creation, OCR, review, S13 preview/publish, diner link load and withdrawal, and authorized observation delivery. Use two different signed-in restaurant owners and publication links to check isolation. Check the actual deployed asset references and confirm the prior release still works before moving DNS. Record deploy IDs and the rollback target.

## Production portion rollout

Use the production extraction config with its production-only custom domain, container and private R2. The production config matches the live portion Worker: `EXTRACTION_PRODUCTION_ENABLED=true` and `EXTRACTION_PRODUCTION_PORTION_ONLY=true`. Set a purpose-specific `EXTRACTION_SERVICE_SECRET` on that host. The production API uses that same value in `PORTION_SERVICE_SECRET`, with `PORTION_SERVICE_URL=https://portions.peekaplate.app/`. The OCR hostname and the portion Worker are separate. For greenfield or disconnected initial provisioning only (before any live API or diner traffic reads from the portion service), deploy the host first. Verify authenticated health reports production, then bind the pair on the API. Check that an unauthenticated request is rejected and that authenticated menu extraction, source and budget paths are unavailable in portion-only mode. The container starts without Internet access or provider credentials in this mode. Its bundled cutout model runs locally.

The API's menu OCR transport still uses `EXTRACTION_SERVICE_*`. Preserve its active settings, existing production Hyperdrive, queues, auth and routes during the API update. Do not bring staging keys or bind the portion-only credential to OCR. Before expanding this host to OCR, verify a separate approved source-signing setup, production provider configuration and the bounded image-only upload flow. Exercise S09 generation and approval on the five-dish QA restaurant, republish via S13, and confirm the same public diner URL renders the revision-bound portion after reload.

For captured three-quarter photos, release the compatible diner first, the API
second and the owner console third. Record the active version of each before
rollout. Exercise Screen 9 with two captured photos of one QA dish, verify it,
publish through Screen 13 and switch between the photo and interactive 2.5D on
the returned diner URL. Once a capture is published, keep a compatible diner and
API available during rollback. Restore the QA publication to a compatible
revision before reverting to code that predates the capture schema.

### Upgrading existing environments from ±3° to ±5° tilt

Existing deployments must roll out readers before enabling `±5°` artifact emission because of the verified `origin/develop` cached-diner incompatibility window:

- **Verified `origin/develop` cached-diner window**: A cached `±3°` diner build enforces `PublicPortionSchema` with `max_yaw_degrees <= 3` and `max_pitch_degrees <= 3` inside the `z.strictObject` bundle schema (`verifyPublicMenuContentBytes`). A fresh load against a published `±5°` bundle fails whole-bundle validation with `PublicMenuIntegrityError('invalid_bundle')` (`status: 'error'`, with no per-dish photo fallback). An already-open `±3°` tab refreshing against a newly published `±5°` menu retains its previously loaded `±3°` menu (`createMenuRefresher` returns `'kept'`) until the tab reloads.
- **Rollout/rollback knob**: The portion processor reads `PEEKAPLATE_PORTION_TILT_DEGREES` (`3` or `5`, default `5`). Deploying the new container with `PEEKAPLATE_PORTION_TILT_DEGREES=3` keeps `±3°` output and `±3°` recipe identity until readers have drained, then switching to `PEEKAPLATE_PORTION_TILT_DEGREES=5` enables `±5°` emission without rebuilding.

Rollout order:

1. Record the active deployment IDs for diner, owner console, API, and the portion container.
2. Deploy the compatible diner and owner console readers first. Verify existing `±3°` publications still load with their saved `±3°` slider caps in both Screen 9 and the diner camera view, and allow cached `±3°` diner tabs to drain or reload before publishing any `±5°` menu.
3. Deploy the compatible API accepting `0–5°` motion caps.
4. Deploy the portion container last (optionally staged with `PEEKAPLATE_PORTION_TILT_DEGREES=3`, then switched to `PEEKAPLATE_PORTION_TILT_DEGREES=5`).
5. Verify a fresh QA preview through Screen 9 approval and Screen 13 publication, reload the published diner URL to confirm the `±5°` portion renders, and confirm existing `±3°` publications still load unchanged with their saved `±3°` caps.

Executable rollback steps (publication-level rollback required):

1. **Stop new `±5°` emission first**: Set `PEEKAPLATE_PORTION_TILT_DEGREES=3` on the portion container (or restore the prior `±3°` container image). Rolling back the processor alone does **not** remove already-stored `±5°` previews or published menus: `processPrivateDishPhoto` returns existing R2 preview slots unchanged without calling the processor, and `prepareOwnerMenu` reuses any still-approved `±5°` portion on an unchanged dish photo (`status: 'already_present'`).
2. **Keep compatible `±5°` readers live during rollback**: Do not downgrade the diner, owner console, or API until every affected menu has been republished without `±5°` portions.
3. **Handle stale approvals (`menu_not_verified`)**: `publishMenu` and `approveMenuRevision` verify that the target prepared bundle matches the venue's current verified `dish_current` revisions (`assertCurrentOwnerSnapshot`). Attempting to republish an older approval after dish revisions have changed fails with `409 menu_not_verified`; always prepare, approve, and publish a fresh menu revision from the current dish revisions.
4. **Republish every affected menu as photo-only or `±3°`**:
   - **Photo-only rollback**: On each affected dish draft, create a new verified dish revision without an approved `±5°` portion (for example, by selecting a verified photo slot that has no approved `±5°` preview so `owner-prepare` does not reuse the `±5°` preview slot), run `prepareOwnerMenu` (`POST /venues/:venueId/prepared-menus/prepare`), then approve (`approveMenuRevision`) and publish (`publishMenu`) the new revision in Screen 13.
   - **`±3°` rollback**: With `PEEKAPLATE_PORTION_TILT_DEGREES=3` active, generate and approve a `±3°` preview for a fresh verified dish photo revision (avoiding reuse of the stored `±5°` preview slot), verify the dish draft, run `prepareOwnerMenu`, and approve and publish the new revision in Screen 13.
   - Verify that `fetchPreparedMenu` and both current and cached `±3°` diners load the rolled-back publication cleanly (passing legacy `max(3)` validation) before downgrading any reader.
5. Never mutate immutable artifacts or signed publication bundles in place.

## Tracking and reporting boundary

The additive diner events keep `dish_activity_checkpoint` for elapsed time, use `dish_portion_opened` only when a portion renders, and retain `dish_compared` for displayed comparison evidence. A result shows the starting dish and one other dish. Historical multi-pair rows share a comparison ID, so count distinct start IDs to measure completed Compare actions. The canonical ingest route derives venue and publication from its signed menu token. It does not use a browser venue field or a PostHog project ID as tenant authority.

Standalone published menu pages on the production diner origin automatically send supported interactions to canonical ingestion and configured PostHog. The embedded Screen 13 phone preview sends no events. The production diner has no consent prompt. The browser’s Do Not Track and Global Privacy Control signals stop both destinations. Staging retains its existing opt-in. Diner activity uses randomly generated identifiers and does not include names, emails or account IDs. Verify the public privacy disclosure before activating the production build. Production captures may use the resolver’s public venue and publication IDs for internal filtering. Canonical ingestion checks the signed tenant and publication. A supplied dish/revision pair still needs to be checked against that publication’s verified manifest before owner metrics can use it. The owner reporting and AI data-source change needs a reviewed extension to [ADR 0013](adr/0013-posthog-export-boundary.md) and [ADR 0003](adr/0003-intent-evidence.md) before production activation.

For live and historical reporting, validate event identity, tenant, publication, occurrence time and cohort before exposing metrics. Use the same metric definitions through the existing chart and AI contracts. Test late arrivals, the half-open UTC cutoff and replay. Leave the frozen staging export unchanged. AI must use the same authorized window and freshness as the dashboard and abstain on unknown evidence.

The proposed change to the [report source policy](adr/0017-production-owner-report-sources.md) uses the canonical Queue and Supabase PostgreSQL history plus verified R2 publication bundles without depending on PostHog for authoritative reporting calculations. The existing enable flag alone cannot authorise this change of evidence source. Before rollout, record data/product approval for dropping same-day PostHog matching, the first eligible cutoff and the before/after counts on a QA venue. The new reader seals to `owner-report-batches/canonical/` for every production mode. Apply the same retention to this prefix before activation. Preserve the legacy prefixes and read credentials for rollback. Never copy old snapshots into this prefix. A rollback uses the previous Worker and its original snapshots. For approved activation use the existing production Worker with `OWNER_PRODUCTION_REPORTS_ENABLED` after the data and privacy checks; no PostHog query key is required for canonical owner reports. Owner AI separately requires its production OpenAI credentials, non-shared report-reference secret, Worker rate limiter and credible freshness signal.

Build the production console with `VITE_PUBLIC_API_URL=https://api.peekaplate.app`; it emits the exact Pages rewrites for Overview, AI Insight Report, Dish performance, Menu, Actions and Restaurant Setup. Upload the generated `_redirects` with the build. Overview, AI Insight Report and Dish performance let owners refresh the authorized report. A failed refresh clears the prior report and lets the owner retry. Refresh does not change the report activation gate or privacy floor. The app verifies the session before accessing the protected workspace and preserves the existing onboarding requirements after sign-in.

The date picker on Overview, Dish Performance and AI Insight Report shares one selection per owner and restaurant. It supports half-open UTC ranges up to 180 days when the report API advertises the capability. The reader clips unfinished dates to the settled cutoff and compares with an immediately preceding period of the same length. Metrics recompute from eligible events, and expired or mismatched report references cannot answer questions for a different period. `OWNER_REPORT_DATE_RANGES_ENABLED` defaults off. Use it with authorized synthetic QA to verify the integration. Before production activation, obtain data and product approval for overlapping range and comparison disclosure, then verify source retention and the bounded read on two independent restaurants. The publication verifier currently accepts up to 16 publications across the selected and comparison periods. Ranges use the existing protected-history cutover, exclude display-action totals, and report unknown freshness until the exact-window checkpoint is implemented.

Under [ADR 0021](adr/0021-historical-range-opening-days.md), an eligible
owner range shows venue-wide and dish measurements starting at one session.
The selected and preceding restaurant totals retain their UTC dates. Dish
measurements begin at the approved cutover when a selected range crosses it.
Deploy the console with the updated range schema before the API and reload
older tabs during verification. Verify each period directly before accepting
the rollout.

Apply `20261121120000_observation_production_source.sql` before the production reporting rollout. With reporting and provenance disabled, deploy the compatible API and observation consumer. Once all active consumers can accept the updated internal envelope, enable `PRODUCTION_OBSERVATION_PROVENANCE_ENABLED`. Existing unmarked facts stay unmarked. For rollback, turn off the provenance flag and let outstanding marked messages drain before reverting to an older consumer. Use the existing private production bucket and a retention rule for `owner-report-batches/v1/` that preserves active and adjacent intervals. Enable reporting last. Verify separately published diner links and their owner dashboards across two complete UTC batches, a late event, and a cross-restaurant denial. No staging deployment is needed.

For Dish performance display-action fields, first install the compatible Worker with `OWNER_REPORT_DISPLAY_ACTIONS_ENABLED=false`, then deploy the console. Enable the flag on the compatible Worker and verify an authorized portion render and a comparison start against both destinations, followed by an eligible completed batch in the existing charts. Roll back to the compatible disabled Worker so it can still read extended sealed records. The console requests the extension with `displayActions=true`. Older consoles receive their established report shape. Older batch records stay readable. Dish metrics keep the ten-session floor. Verified orders require a separately approved linked source.

For the San Francisco day view, deploy the compatible owner console before setting `OWNER_PRODUCTION_REPORT_WINDOW=sf-day` on the authorized production Worker. The visible Overview checks once per minute and resumes on the next tick after a transient refresh failure for the same restaurant. Visits and dish opens accumulate from local midnight through settled five-minute cutoffs. The PostHog export schedule is separate.

For the today-to-date variant in [ADR 0020](adr/0020-production-today-dish-performance.md), deploy the
compatible owner console first, then use `OWNER_PRODUCTION_REPORT_WINDOW=sf-today` and the approved
`OWNER_PRODUCTION_REPORT_DISH_LIVE_START`. The exact UTC five-minute boundary must be after publishing
of legacy dish metrics stopped. The first day's Dish Performance can start later than
Pacific midnight and displays its actual range. Preserve both cutover settings for rollback on the
compatible Worker. Retain the private `owner-report-batches/canonical/sf-today-v1/` objects. Verify the single
eligible dish event in the chart, API and CSV, then verify that a quiet refresh keeps the same value.

Set `OWNER_PRODUCTION_REPORT_DISH_DAY_START` in the approved release configuration to the exact UTC ISO timestamp of the first Pacific midnight strictly after legacy dish reporting has stopped across the deployment. That midnight starts the first eligible full day. Overview works immediately, and protected metrics become available after that day closes and its midnight cutoff settles. With no cutover timestamp both reporting modes serve restaurant visits and opens only. An invalid timestamp fails closed. Preserve the approved timestamp on subsequent releases and in rollback configuration.

Dish Performance, its six CSV metrics and the AI evidence window use yesterday's eligible completed day. Under [ADR 0019](adr/0019-production-single-session-reporting.md), eligible daily dish measurements, active time and display-action counts can start at one. Verify the release approval reflects single-session disclosure. Apply the existing private report retention policy to `owner-report-batches/canonical/sf-day-v1/`. Confirm it keeps every midnight snapshot for at least 26 hours after creation, covering the full 25-hour fall-back day and outstanding signed references. Do not delete a snapshot while its report window can still be served. Verify with recorded QA activity that Overview survives a quiet cutoff, the dish/CSV windows agree, and completed-day figures stay fixed across refreshes. Verify the completed day's active time against its eligible sessions across UTC midnight. Clearing the window setting on this Worker restores five-minute restaurant totals. Once the current interval ends after the cutover boundary, the response withholds protected five-minute fields from both the current and adjacent comparison periods. Disable owner reporting before rolling back to a Worker version that predates this cutover guard.

To expose the report question box after release approval, set `OWNER_AI_RESPONSES_ENABLED=true` on the production API and build the console with `VITE_OWNER_AI_ENABLED=true`. Deploy the questions API before the console that uses it. After Screen 13 publishes, the same authorized report and reference support the question box across the owner workspace, including direct Menu and Actions links. The reference pins the authorized Overview and Dish Performance metrics and their respective windows. The API checks current owner access again. Owners can follow the link to Dish Performance when its period differs. Missing evidence and unknown freshness result in an abstention for verified answers. A client may opt in to a descriptive weekly visit result for eligible values in the signed period, with an explicit coverage label. Dashboard questions and charts use authorized report aggregates without a provider request.

For the expanded Overview summary, the console requests `summaryMetrics=true`.
The API still serves the earlier summary fields to old console tabs. Keep
`OWNER_REPORT_DISPLAY_ACTIONS_ENABLED=true` for 2.5D totals in explicit UTC ranges.
Verify timing from completed openings at a newly settled Pacific-day cutoff and
the rendered-preview counts for each eligible UTC comparison window. Preserve
previously sealed data. Verified orders remain unavailable until linked order
evidence is approved for reporting.
