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
the provider. The same ID cannot spend twice, including failed or ambiguous calls
and process restarts. Different bytes with the same ID fail closed. A global
`PORTION_ANGLE_DAILY_LIMIT` defaults to 20 attempts per UTC day (valid range 1–100).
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
