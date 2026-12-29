# Owner dashboard Responses connection

The owner dashboard question panel reads an authorized report through the Worker.
The legacy analysis route separately connects to the server-side Responses adapter.
Both are off by default and depend on the existing report configuration.
It builds on the AI report validation and dashboard preview branches (#112/#124).

## Behavior and authority

The browser client allows only the existing exact local/staging API origins and
the exact loopback development proxy. It checks cancellation around session
lookup and preserves typed 401/403 denials for the signed-in workspace to clear
or refresh access. Provider credentials remain server-only. Origin validation
is a dependency-free shared helper, keeping unrelated report contracts out of
the synthetic demo dependency path.

The signed-in owner shell mounts the question panel beside the displayed report
pages only when `VITE_OWNER_AI_ENABLED=true`. The panel is available to owners.
The draft stays with the signed-in owner and restaurant. Reissuing a reference
for the same snapshot preserves the draft, result and in-flight request. Any
expired-reference warning applies only to the failed reference. The next question
uses the renewed reference. Owners can type while a report reference is being
renewed. Greetings and help replies use the console without querying report
data or the provider. A weekly popularity question can describe the visit
leaders among dishes shown in a signed, in-week report. It labels the actual
dates and any unknown freshness and makes no whole-week, order or quality
claim. Changing the displayed snapshot cancels
pending work and clears the result while keeping the same owner's draft. Session
or restaurant changes clear both. A 401 returns to sign-in. A 403 removes private
report output and refreshes restaurant access.

The Worker issues an `X-Owner-Report-Ref` response header on a successful owner
report GET when dashboard AI and the reference signing secret are configured. The
reference binds the report anchor and content digest to the authenticated owner,
restaurant and environment-specific source for up to 60 seconds. The frontend
passes the reference for the report currently on screen.

`POST /api/v1/venues/:venueId/ai/questions` accepts `{question}` and requires that
reference. It rechecks current owner access and reads the exact signed snapshot.
It answers supported English questions about the visible Dish Performance window,
including a named dish, comparisons, rankings and requests for a bar chart. For
example, ask “What was the save rate for Avocado Toast?” or “Chart open rate by
dish.” “Show visits by dish” and “Top two dishes by visits” read dish active
sessions. “Which dish has more avg time?” ranks dishes by the same measured
average shown on Dish Performance. “How many restaurant visits were there this period?” reads the current
signed Overview menu-session count. “How many openings?” reads the separate dish-open
count. Both counts can select the preceding report period or compare it with the
current period. For example, ask “How did menu sessions compare with the preceding
period?” Each result uses its own Overview window,
which can start before the Dish Performance window. The same signed snapshot binds
both. A measured zero is displayed as zero. Unknown freshness, missing or suppressed values, or
incomplete whole-menu evidence produce an abstention. The route does not answer
about other restaurants, dates outside the signed report, orders or unsupported
metrics. When the range capability is enabled, Overview, Dish Performance and
AI Insight Report share the selected UTC range for the signed-in owner and
restaurant. The question panel keeps its draft, reply and pending request across
navigation. A question about the displayed report uses that signed snapshot.
An explicit date phrase such as “this week”, “last month”, “last 14 days”, or an
ISO date or date range fetches its own signed report without moving the screen
filter. The report API reads eligible Supabase history and reconciles current
UTC activity with PostHog. A dated answer shows the period it used and clears
on a change of owner or restaurant. Freshness remains unknown without an
authoritative checkpoint for the exact range.
Asking for the past week’s dish report can describe the restaurant
totals and up to 20 measurable dish-visit rows from the signed **Last week** or
**Last 7 days** UTC range. The reply prints the effective dates and indicates
unknown freshness. Dish rows show their effective dates when the selected week
crosses the cutover. A reply with only restaurant totals identifies which dish
evidence is unavailable. The same opt-in permits descriptive metric, comparison
and chart replies from visible cells when freshness is unknown. Stale, hidden,
mismatched and unsupported evidence continues to produce an abstention.
Existing clients keep their response types. The console opts in with
`application/vnd.peekaplate.recorded-report+json`.
The signed reference also preserves whether display-action counts were visible
on the report. A question cannot enable counts hidden by the report settings.
It does not send questions, dish names or report data to an external provider.
Deploy the API route before publishing a console build that uses it.

The Suggested action card and the answer to “What is the suggested action?”
use the same visible report values. They propose an owner review of menu
descriptions and state the period and freshness. Approval records a private
planned action against the restaurant's published menu revision. Dismissing the
suggestion closes it for the current report. This review flow makes no provider
request and never applies a menu change.

The legacy `POST /api/v1/venues/:venueId/ai/analysis` accepts a dish ID and one review goal
(menu, engagement or CRM). The normal Worker verifies the signed owner session and
uses the existing owner report reader, which checks current owner membership and
reads the pinned window in a tenant-scoped read-only transaction. The Worker
recomputes the content digest before model evaluation and checks freshness against
the current request clock. A missing, expired, mismatched or changed reference
returns `409 report_reference_unavailable`; refresh the report before requesting
analysis again. The live panel offers Reload report on this conflict and requires
another explicit analysis request afterward. Sending the reference does not grant owner access. The browser
cannot provide metrics, a prompt, a model, a policy or OpenAI credentials.
The existing console origin allowlist applies to both routes. GET exposes the
reference header and POST permits it in preflight for allowed origins.

Both routes require `OWNER_AI_RESPONSES_ENABLED=true`. Local and staging are
restricted to configured synthetic venues. Production uses the existing owner
workflow and report gates. The legacy route also requires provider credentials.
The separate owner-analysis.v1 contract does not relax the existing deterministic
recommendation validator or pretend a new model policy has passed independent QA.

The adapter accepts only a validated public report projection. It withholds a
suggestion when freshness is unknown/stale, the report snapshot is over five
minutes old, or any of the three rates is unavailable/suppressed. Current real
report construction sets freshness to unknown; this connection preserves that
abstention rather than manufacturing fresh evidence. CRM always abstains because
the current report has no customer-retention evidence.

Only three numeric browsing rates and the goal reach OpenAI: no names, customer
records, counts, tenant IDs, free-text summaries, raw events or order data. One
fixed GPT-6 Luna request uses `/v1/responses`, `store:false`, no tools, no streaming,
a five-second timeout and at most 128 output tokens. No retry or provider fallback
occurs. Restricted Responses Write is sufficient; model-list access is not used.
The provider can select one permitted metric or abstain. Owner-visible text,
values, snapshot hash and review-only constraints are produced by the server/code,
not accepted as model-generated prose. This is a bounded review prompt, not a
forecast, business threshold, causal claim, or automatic menu/CRM action.

## Safe provider diagnostics

Dashboard analysis and description assistance emit an `owner_ai_failure` event
in server logs when a configured request fails. Its only fields are `operation`,
`category`, `httpStatus`, and `providerCode`. Provider codes come from an explicit
allowlist; unknown or absent codes are `null`. No keys, project IDs, request IDs,
headers, prompts, report facts, provider messages or response prose are logged.
The public response remains `503 {"error":"service_unavailable"}`; that status
does not establish that OpenAI returned 503.

| Category | Meaning |
| --- | --- |
| `provider_http` | OpenAI returned a non-success HTTP status. Preserve that status even when its error body is missing, malformed, too large or stalls. |
| `timeout` / `transport` | The request or body could not complete. A null status means no HTTP response was observed. |
| `invalid_response` | JSON, the model envelope, usage or selected evidence failed validation. A 200 status means transport succeeded, not that the output is usable. |
| `configuration` / `request_budget` | A local configuration or reservation gate prevented the request. This is not an OpenAI error. |
| `internal` | The server could not read or validate the report, could not read a dish draft, or another local operation failed. |

Both adapters use the same five-second whole-response deadline and 32 KiB streamed
body limit, including error bodies. They make one attempt and never follow
redirects. Runtime project IDs accept the same alphanumeric, hyphen and underscore
characters as protected staging provisioning. Invalid configuration still fails
closed before consuming a reservation or calling OpenAI.

After an approved staging deployment, observe the existing Worker logs/tail during
one approved synthetic request and filter for `owner_ai_failure`. Diagnostic
events are not returned to the UI and cannot recover failures that occurred before
this code was deployed. No new provider storage, logging retention, feature
activation, credential provisioning or paid request is enabled by this change.

## Private local trial

These private launcher and mock-provider instructions apply to `develop`; the focused release omits that separate local trial tooling. Use `develop` for this trial.

Requirements: Node 24.16 or later in the 24.x line, pnpm 11.25, and the frozen
workspace dependencies. From the repository root:

```sh
python3 scripts/start-owner-ai-private.py
```

Enter the saved restricted key at the hidden Terminal prompt and the non-secret
OpenAI project ID at the next prompt. The launcher does not save the key. It is
held only in process memory/environment for this session and is removed from the
environment before starting the frontend child process. Never use VITE_ variables
for the key, paste it into chat, or put it in a tracked file.

Open `http://127.0.0.1:5174/owner-dashboard.html` and click **Review report** in the
AI panel. This page uses a clearly synthetic local report with an ephemeral local
session; it does not log in to Supabase or read a restaurant database. The local
backend binds only to 127.0.0.1:8792. A development-only same-origin proxy obtains
the ephemeral session. The OpenAI key never goes to the browser. Normal builds
force the local preview switch off and do not contain the proxy/session setup.
Only this standalone fictional preview runs without a Worker report reference.

At most ten outbound provider attempts are permitted during one local server run.
Restarting resets that development guard. Each click may consume existing API
credits. Ctrl+C stops the local services; the password-manager copy remains yours.
No billing setting, auto-recharge setting, purchase, hosted secret or deployment is
changed by the launcher. Existing OpenAI budget alerts remain soft thresholds.

## Hosted activation remains separate

The backend code is wired into createApp and disabled until configured. Hosting requires the
restricted key in a Worker secret named `OWNER_AI_OPENAI_API_KEY` and a server-only
`OWNER_AI_OPENAI_PROJECT_ID`. Store a separate high-entropy printable key of at
least 48 characters in the Worker secret `OWNER_AI_REPORT_REFERENCE_SECRET`.
Staging additionally requires `OWNER_AI_RATE_LIMITER` (a Cloudflare rate limiter
binding). Missing analysis configuration keeps ordinary report reads available
and leaves analysis disabled. The rate-limiter binding is declared in staging
configuration; secrets and deliberate hosted activation still require the release operator.
Before enabling hosted analysis, use a matching console that carries the GET
reference to the POST. Verify the handoff with the mock provider first.
Provider rate limiting is not a monthly spending cap. Choose and verify an
operational budget before activation.

The reusable `OwnerAnalysisPanel` takes the authenticated caller's venue/dish and
`createOwnerAnalysisClient`, whose `getAccessToken` must read the current owner
session. The local dashboard harness supplies only its synthetic session. The
hosted authentication/dashboard handoff, trusted freshness/producer coverage,
independent recommendation evaluation and real owner journey remain acceptance
gates. Do not replace them with fixture freshness or a browser-supplied token.

## Verification

The separate [owner-flow retest](owner-flow-retest.md) documents optional S09
assistance. Description shortening retains literal supplied evidence; ingredient
proposals reuse persisted owner/extraction values without a provider call, recipe
completion or allergen inference. Both require explicit owner review. The new
ingredient integration has no hosted acceptance yet.

Allergen suggestions (Vivien, Nov 17; needs Sai's sign-off) are the one model
inference: one constrained request sends only the owner's typed dish name,
description and ingredients plus the saved menu line for that dish (OCR extraction
itself produces no allergen data), and the strict output schema allows only the
nine public allergen codes. Results
are `unverified`, not publishable and stay "Allergens not confirmed" until the
owner ticks the review box, whose text then names allergens. An empty answer is an
abstention, never an allergen-free claim. Published allergens therefore remain
explicit owner assertions ([public menu](public-menu.md)), but the suggestion
itself can be wrong, so it has no hosted or quality acceptance yet. AI credential provisioning
and trusted report freshness remain blocked; this change does not relax the
dashboard report's evidence gate or enable positive recommendations.

`pnpm exec vitest run backend/src/owner-ai frontend/console/src/owner-dashboard/ai-preview`
checks provider payload minimization, zero preservation, suppression/freshness,
wrong tenant, denied membership, configuration gates, no retries, rate reservation,
refusals/malformed outputs and frontend result matching.

`pnpm exec playwright test --config playwright.owner-ai.config.ts` runs the actual
local dashboard/backend route on `develop` with a mock provider. It does not consume credits
or establish real model quality. It covers desktop and mobile requests, CRM
abstention and failure clearing. The prior single-request live key probe is
separate from this integrated browser test.

## December 28, 2026 - V1 owner AI response quality

### Production QA findings

Manual testing on December 24 used the designated production QA restaurant
with synthetic activity and the past-30-days dashboard filter.

Nine representative questions were exercised. Suggested questions generally
returned recorded metrics, while several custom questions were unsupported
or insufficiently explained.

Observed improvement areas:

- Natural-language dish ranking questions.
- Written calendar-date ranges and restaurant-wide opening counts.
- Restaurant performance comparisons against the previous period.
- Analytical questions about dish visits and open rates.
- Clear explanations when verified orders and revenue are unavailable.
- More actionable and evidence-grounded Overview suggestions.

Different dashboard and chat measurement windows were also observed.
Different totals alone do not establish an incorrect calculation.

### Implemented improvements

- Recognize additional natural-language ranking and opening-count questions.
- Support written, numeric and mixed calendar-date formats.
- Reject invalid and unsupported date ranges.
- Support restaurant performance comparisons using adjacent periods with
  matching Pacific calendar-day counts or matching elapsed duration,
  as appropriate to the report calculation version. Completed Pacific
  calendar periods account for daylight saving changes.
- Validate comparison periods and metric values against the selected
  authorized report before displaying results.
- Preserve the dashboard filter when questions select independent periods.
- Explain dish activity without inventing causes or confirming unsupported
  rankings.
- Provide practical review suggestions for dish names, photos and
  descriptions without promising performance improvements.
- Improve Overview suggestions with recorded dish visits, evidence
  limitations and explicit previous-period labeling.
- Explain that unavailable verified orders do not mean zero orders and
  that menu activity cannot establish revenue.

### Safety and evidence boundaries

The changes retain existing venue authorization, report identity,
privacy suppression and evidence validation requirements.

Unavailable measurements remain unavailable. Valid zero remains distinct
from missing data. Unknown freshness is disclosed rather than presented
as verified freshness.

No POS integration, revenue estimation, causal attribution, automatic
menu publication or database migration is introduced.

The frozen 21-case AI evaluation oracle remains unchanged.

### Local verification

| Verification | Result |
| --- | --- |
| Backend question tests | 99 passed |
| Analysis contract tests | 6 passed |
| Date-period resolver tests | 59 passed |
| Overview suggestion tests | 11 passed |
| Targeted workspace browser tests | 8 passed |
| Frozen AI evaluation | 21 passed |
| Workspace typecheck | PASS |
| Repository-wide Biome lint | PASS |
| Git diff whitespace check | PASS |

Total: 204 passing targeted tests and evaluation cases.

Browser tests use controlled report fixtures and do not constitute
hosted production acceptance.

### Remaining acceptance

Independent code review, required CI checks and post-deployment
production verification remain pending.

After deployment, repeat the original production questions using the
same authorized QA restaurant and past-30-days filter. Compare responses
with the applicable report windows and visible metrics.

Confirm that suggestions remain review-only, unavailable data is not
invented and dashboard filters remain intact.

Full repository regression testing and live database integration
verification were not performed as part of these targeted local checks.


### Post-merge verification - December 29, 2026

Integrated the latest develop changes while preserving Pacific reporting,
scatter chart behavior, chat history, retry handling and filter persistence.

Added regression coverage for spring-forward and fall-back comparisons,
written Pacific dates and legacy UTC date resolution.

| Verification | Result |
| --- | --- |
| Backend question tests | 102 passed |
| Analysis contract tests | 9 passed |
| Date-period resolver tests | 65 passed |
| Overview suggestion tests | 11 passed |
| Targeted workspace browser tests | 8 passed |
| Frozen AI evaluation | 21 passed |
| Workspace and DATA-06 typecheck | PASS |
| Repository-wide Biome lint | PASS (902 files) |

Total: 216 passing targeted tests and evaluation cases after integration.

These results supersede the pre-merge verification counts above.
Full repository regression testing, independent review, required CI,
live database verification and hosted production acceptance remain pending.
