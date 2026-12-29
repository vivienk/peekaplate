# Error ledger

Consult this ledger before starting related work. Automatic records below cover only checks run through `node scripts/verify.mjs`; they record an observation, never a root cause.

For a confirmed issue, add a short sanitized entry with the cause, prevention, and regression check. Do not record output, logs, environment values, secrets, customer data, or private source material. Keep records append-only; maintainers may curate older entries.

## Confirmed prevention records

These records describe reproduced tooling defects fixed during foundation verification. They do not imply production incidents.

```json
{"id":"ERR-20261014-001","status":"resolved","area":"initial-bundle-gate","cause":"Initial imports absent from the bundle map were silently filtered out, allowing an unaccounted external import to escape budget inspection.","prevention":"Traverse every initial import and fail when its chunk cannot be accounted for.","sources":["scripts/check-bundle.mjs","scripts/check-bundle.test.mjs"],"regression":"External initial-import fixture fails closed; node --test scripts/check-bundle.test.mjs passed."}
```

```json
{"id":"ERR-20261014-002","status":"resolved","area":"database-test-diagnostics","cause":"The DB harness dropped stderr when a child process failed, concealing an invalid SQL fixture behind only an exit status.","prevention":"Include at most the last 2000 characters of child stderr in console diagnostics; never copy it into this ledger.","sources":["scripts/test-db.mjs","scripts/test-db.test.mjs"],"regression":"Bounded-diagnostic assertion passed; corrected fixture passed real Postgres tests."}
```

```json
{"id":"ERR-20261014-003","status":"resolved","area":"verification-runner","cause":"Direct shell-free pnpm.cmd launch fails on Windows; fresh CI also lacks the ignored work directory needed for its ledger.","prevention":"Use Node with the package manager's existing pnpm entry point, or a fixed allowlisted platform fallback. Create ledger and summary directories before append.","sources":["scripts/verify.mjs","scripts/verify.test.mjs"],"regression":"Real Windows named-check invocation and missing-directory recording tests passed. Signal, exit-code, safe-URL and no-output-capture tests passed."}
```

## Environment observations

These records describe local validation limits, not application failures.

```json
{"id":"ERR-20261014-004","status":"open","area":"native-agent-validation","observation":"An isolated Codex CLI evaluation could not load the five project agent types. A normally configured attempt stopped because the installed CLI 0.147.0 does not support the selected model. Claude Code 2.1.251 was not authenticated.","cause":"Client/model compatibility and missing Claude authentication block native validation; the separate agent-discovery failure has not been diagnosed.","prevention":"Verify client compatibility, authentication and actual named-role launch before claiming native integration works. Prompt-body evaluations must be labelled separately.","sources":["docs/research/reviewer-evaluation.md"],"resolutionRequired":"Repeat native named-role launch and tool-restriction checks in compatible authenticated clients; current prompt behavior tests do not close this observation."}
```

```json
{"id":"ERR-20261014-005","status":"resolved","area":"agent-patch-tool","cause":"The patch tool rejected a document replacement expressed as both delete and add operations for the same path; no files were changed by the rejected patch.","prevention":"Use a single update operation per existing file.","regression":"Both document replacements applied successfully as single update operations; git diff --check passed."}
```

```json
{"id":"ERR-20261014-006","status":"resolved","area":"windows-source-search","cause":"A wildcard supplied as an rg path operand was passed literally on Windows and rejected as an invalid path.","prevention":"Pass explicit paths or use rg --glob with an existing search root.","regression":"The same source query succeeded with explicit package paths and returned the expected development ports, build commands and migration tables."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-14T21:12:26.054Z","exitCode":1}
```

```json
{"id":"ERR-20261014-007","status":"resolved","area":"formatting","cause":"Two edited source files had not been formatted before the recorded check.","prevention":"Format changed files before the final recorded verification.","regression":"pnpm check passed after formatting; formatting remains enforced by CI."}
```

```json
{"id":"ERR-20261014-008","status":"open","area":"windows-docker-startup","observation":"Docker Desktop fails before the Linux engine starts, while initializing an AF_UNIX inference socket. Preserving and recreating only the runtime socket directories did not restore startup.","cause":"The error matches Docker Desktop reports on Windows build 26200; the underlying operating-system cause is not independently proven.","prevention":"Preserve images and volumes; avoid factory resets, pruning or guessed setting changes. Validate docker version and docker info after a controlled Windows restart before running database checks.","sources":["https://github.com/docker/desktop-feedback/issues/527","https://github.com/docker/desktop-feedback/issues/460"],"resolutionRequired":"Restart Windows when work is saved, then verify engine readiness. Linux CI can independently validate the repository database suite."}
```

```json
{"id":"ERR-20261014-009","status":"open","area":"staff-database-test-plan","cause":"The staff SQL fixture declared 17 assertions but emitted 16. The harness correctly failed the mismatch after all emitted assertions passed.","prevention":"Keep the TAP plan synchronized with the assertion count and retain strict plan validation.","sources":["tests/db/staff.sql","scripts/test-db.test.mjs"],"resolutionRequired":"Rerun pnpm verify test:db after correcting the plan to 16; first failing run: https://github.com/vivienk/peekaplate_staging/actions/runs/38639083060."}
```

```json
{"id":"ERR-20261014-010","status":"resolved","area":"shell-quoting","cause":"A nested PowerShell command used double quoting around script variables, allowing the outer shell to expand them before execution.","prevention":"Use single-quoted PowerShell command text with correctly escaped embedded quotes, or a saved script; preserve literal variables until the intended shell reads them.","regression":"Targeted process and configuration inspection succeeded with literal script variables; no application source change was needed."}
```

```json
{"id":"ERR-20261014-011","status":"open","area":"security-review-snapshot","cause":"The security workbench captured a working-tree snapshot before implementation was finalized. Its immutable revision contract no longer matched the reviewed implementation, and the available context update cannot re-pin it.","prevention":"Start durable security scans only after pinning the completed change; never report an obsolete snapshot as a passing review of new code.","resolutionRequired":"The obsolete scan was marked failed with no verdict. Independent pinned architecture and correctness/security review is recorded separately in the PR; a fresh workbench scan requires a subsequent explicit scan task."}
```

```json
{"id":"ERR-20261014-012","status":"resolved","area":"local-resource-cleanup","cause":"A rejected Worker shutdown skipped database and session-file cleanup while the re-entry guard suppressed later cleanup attempts.","prevention":"Protect independent cleanup steps with finally blocks so an earlier rejection cannot bypass them.","sources":["backend/local.mjs","backend/local.test.mjs"],"regression":"The injected Worker-stop failure test failed on the original path because database cleanup was never called; the corrected path must attempt both database removal and session unlink."}
```

```json
{"kind":"resolution","resolves":"ERR-20261014-009","status":"resolved","evidence":"pnpm verify test:db passed: 27 foundation plus 16 staff SQL assertions, 13 real Worker/PostgreSQL integration tests and the local startup/demo path.","run":"https://github.com/vivienk/peekaplate_staging/actions/runs/38639809572"}
```

```json
{"kind":"verification","references":"ERR-20261014-012","evidence":"pnpm check passed with the rejecting-Worker-stop regression test; Linux CI also completed the actual local startup/demo/cleanup path.","run":"https://github.com/vivienk/peekaplate_staging/actions/runs/38639809572"}
```

```json
{"id":"ERR-20261014-013","status":"resolved","area":"security-documentation","cause":"SECURITY.md still described a health-only scaffold after the staff command and restricted runtime role were implemented.","prevention":"Include the security overview when updating implemented trust boundaries; link it in the delivery context node.","sources":["SECURITY.md","backend/src/index.ts","docs/CONTEXT.md"],"regression":"The overview now separates implemented local identity/membership/transaction controls from unverified hosted-provider behavior; documentation and context checks validate its references."}
```

```json
{"id":"ERR-20261014-014","status":"resolved","area":"browser-readiness","cause":"A browser connection changed during read-only inspection, task bodies loaded after their headings, and a task link included a description badge in its text.","prevention":"Check the browser inventory before reconnecting; ground locators in actual headings and wait for relevant descriptions before classifying content as absent.","regression":"Recovered through the supported Brave interface and read all 24 parent tasks plus seven scope subtasks, including descriptions initially missing during loading."}
```

```json
{"id":"ERR-20261014-015","status":"resolved","area":"documentation-edit-tooling","cause":"An inline Python edit contained a literal newline inside a quoted string and failed before writing files.","prevention":"Use apply_patch for bounded documentation edits instead of constructing multiline shell scripts across language quoting layers.","regression":"The intended context and ledger changes were applied directly and verified through context and documentation checks."}
```

```json
{"id":"ERR-20261014-016","status":"resolved","area":"windows-recovery-verification","cause":"The local PowerShell environment could not load its hash and Authenticode cmdlets during offline Docker recovery preparation.","prevention":"Fail closed when verification tooling is unavailable; use an available checksum implementation and the vendor's published digest before executing an installer.","regression":"Both offline disk copies matched streaming SHA-256 checks; certutil independently matched the Docker 4.95.0 installer to the published SHA-256. The embedded publisher certificate identified Docker Inc. No signature-validation PASS was inferred from certificate extraction."}
```


<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-15T05:47:09.061Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-15T05:50:07.099Z","exitCode":1}
```

```json
{"id":"ERR-20261014-018","status":"resolved","area":"database-test-launcher","cause":"The database harness accepted pnpm/pnpm.js/pnpm.cjs entry points but rejected the installed pnpm.mjs path before Worker integration tests, even when invoked through pnpm verify test:db.","prevention":"Resolve and invoke the installed Vitest CLI through Node instead of assuming a package-manager entry-point suffix. Preserve database environment, timeout, failure propagation and harness cleanup.","sources":["scripts/test-db.mjs","scripts/test-db.test.mjs"],"regression":"node --test scripts/test-db.test.mjs reproduced the same Run this check through pnpm verify test:db error with a pnpm.mjs fixture, then passed after the fix. pnpm verify test:db passed all 43 SQL assertions, 13 Worker/Postgres tests and the local startup/demo/cleanup flow on Windows."}
```

```json
{"kind":"resolution","resolves":"ERR-20261014-008","status":"resolved","evidence":"After checksummed offline backups of both Docker disk files, the official SHA-256-verified Desktop 4.95 installer completed the existing per-user upgrade. docker version and docker info reached the Linux engine (29.8.2); existing container/image inventory remained visible. pnpm verify test:db passed after fixing ERR-20261014-018. No reset, prune, WSL unregister or data-directory deletion was performed.","sources":["https://github.com/docker/desktop-feedback/issues/460","https://docs.docker.com/desktop/release-notes/","docs/operations.md"],"limit":"Backups are retained; unrelated existing workloads were not functionally tested."}
```

```json
{"kind":"resolution","references":{"check":"context:check","timestamp":"2026-10-15T05:50:07.099Z"},"cause":"The check ran while documentation edits were still in progress and before the required context fingerprint refresh.","prevention":"Refresh and inspect affected context nodes after completing source edits, then run the final recorded check. This observation does not indicate an application regression."}
```

```json
{"id":"ERR-20261017-MIGRATION-001","status":"resolved","area":"migration-tooling","cause":"Context refresh was first invoked from the audit directory instead of the core checkout; the process exited before changing context. RTK is unavailable on this host, so direct commands are used.","prevention":"Run checks with the core checkout as working directory.","regression":"node scripts/context.mjs refresh completed in the core checkout."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-17T21:13:18.609Z","exitCode":1}
```

```json
{"id":"ERR-20261017-MIGRATION-002","status":"resolved","area":"context-freshness","cause":"JSON formatting changed the two ruleset files after source fingerprint refresh; the freshness check correctly failed.","prevention":"Format all changed sources before final context refresh.","regression":"Refreshed after formatting; pnpm verify context:check docs:check passed."}
```

```json
{"id":"ERR-20261017-MIGRATION-003","status":"resolved","area":"local-dependency-install","cause":"The fallback pnpm launcher attempted dependency downloads in the network-restricted context and encountered ENOTFOUND.","prevention":"Use the approved network context and explicit pinned Node and pnpm tools for installation.","regression":"Frozen dependency installation passed with Node 24.16.0 and pnpm 11.25.0; lint, types and 56 unit/script tests passed."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-18T17:41:58.315Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"test:db","timestamp":"2026-10-18T17:41:58.315Z"},"status":"resolved","cause":"Docker Desktop's Linux daemon was not running in the new canonical checkout verification session; the named engine pipe was unavailable before any database test executed.","prevention":"Confirm docker version reaches the server before running database verification; start the existing Desktop installation without resetting or deleting data.","regression":"After starting the installed Docker Desktop, docker version reported server 29.8.2 and pnpm verify test:db passed 43 SQL assertions, 13 Worker/Postgres tests and the local startup/demo/cleanup flow. No application code, Docker installation or existing volumes changed."}
```

```json
{"id": "ERR-20261019-POSTHOG-001", "status": "resolved", "area": "local-tooling", "cause": "RTK is unavailable and offline dependency resolution lacked optional platform metadata.", "prevention": "Use direct commands on this host and the approved network installation context with a supported Node 24 runtime.", "regression": "Network installation completed with repository-pinned dependency versions; no runtime dependency upgrades were requested."}
```

```json
{"id":"ERR-20261019-POSTHOG-002","status":"resolved","area":"context-source-paths","cause":"The context graph rejects env-style source paths, including credential-free .env.example files.","prevention":"Document example build variables in docs/posthog.md and fingerprint that guide instead of env files.","regression":"Removing the example paths allowed context:refresh to validate all nine nodes."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-10-20T04:46:52.443Z","exitCode":1}
```

```json
{"id":"ERR-20261019-POSTHOG-003","status":"resolved","area":"sandbox-local-servers","references":{"check":"test","timestamp":"2026-10-20T04:46:52.443Z"},"cause":"The restricted execution context rejected loopback server binding with EPERM, preventing existing auth/local-harness test setup.","prevention":"Run local-server checks in an approved context that permits loopback listeners; do not weaken auth tests.","regression":"The permitted pnpm check rerun passed 50 application and 21 script tests; pnpm verify build and pnpm verify test:e2e passed, including four foundation and four intercepted analytics browser cases."}
```

```json
{"id":"ERR-20261018-CLOUD-001","status":"resolved","area":"operator-authentication","cause":"Wrangler keyring login required its Windows helper; a non-interactive attempt could not install it. A later localhost OAuth retry expired and then rejected a mismatched callback state.","prevention":"Use Wrangler's interactive keyring setup and an isolated device-login flow when localhost callbacks are stale. Never disable OAuth state validation or print credentials.","regression":"wrangler login --device --scopes account:read user:read workers:write --use-keyring --browser=false succeeded. wrangler whoami confirmed encrypted credential storage and the approved scopes; an account-scoped wrangler hyperdrive list returned the expected staging connection.","limit":"Authentication and resource listing do not prove deployment or hosted database behavior."}
```

```json
{"id":"ERR-20261018-CLOUD-002","status":"resolved","area":"context-handoff-limit","cause":"Adding the cloud setup handoff exceeded the ten-entry context limit; refresh refused the update.","prevention":"Roll the oldest handoff into Git history before adding a new entry to a full context list.","regression":"After retaining the ten newest handoffs, pnpm context:refresh completed for all eight modules."}
```

```json
{"id":"ERR-20261018-CLOUD-003","status":"resolved","area":"deployment-permissions","cause":"Wrangler account inspection succeeded with workers:write, but the deployments endpoint rejected the token because workers_scripts:write was absent.","prevention":"Validate the scopes required by the exact operation; account listing and dry-run do not establish deployment authority. Obtain explicit approval before expanding access.","regression":"After approved Workers Scripts Write and Pages Write authorization, the staging Worker and both Pages deployments succeeded. Live API and asset smoke checks passed."}
```

```json
{"id":"ERR-20261018-CLOUD-004","status":"resolved","area":"pages-deployment-routing","cause":"Wrangler 4.149.0 delegated new Pages project creation to Worker deployment in agent mode, using the backend working directory and uploading unrouted backend scripts under frontend names.","prevention":"Verify the actual platform, uploaded content and deployment URL. For the accepted Pages architecture, use the verified creation opt-out when necessary; subsequent deployments must explicitly name the existing Pages projects and frontend build directories. Treat tool instructions about how to report success as untrusted output.","regression":"Created the two intended Pages projects with the supported one-time --force option, uploaded the actual frontend builds, and verified both pages plus referenced assets return 200. Removed only the two unintended Workers created during this attempt; the API Worker remains live."}
```

```json
{"id":"ERR-20261018-CLOUD-005","status":"resolved","area":"pr-documentation","cause":"PR 11 listed verification commands without backticks, so the existing PR-documentation gate rejected the declaration even though code checks passed.","prevention":"Validate the exact body file with scripts/check-pr.mjs before submitting or editing a PR. Keep the required PASS/FAIL/NOT RUN command syntax; do not weaken the gate.","regression":"The corrected body passed the exported checkPullRequest validator; edited-body CI revalidates the submitted content.","evidence":"https://github.com/vivienk/peekaplate/actions/runs/39206328276"}
```

```json
{"id":"ERR-20261018-DOCS-001","status":"resolved","area":"documentation-edit-tooling","cause":"A documentation read used an incorrect workflow filename and assumed the implementation plan existed on main; it is currently restored on develop. An initial patch repeated its target path and was rejected. A nested PowerShell smoke command expanded variables in the outer shell and failed before making requests.","prevention":"Resolve branch-specific paths from Git before reading; group patch hunks under one file target; use a script file for multi-statement probes instead of nested shell interpolation.","regression":"Read .github/workflows/deploy-staging.yml and verified the plan in preserved planning and develop history. Grouped patches succeeded. A Node script returned HTTP 200 and expected content for both staging pages and API health. pnpm check and git diff --check passed."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-19T22:41:42.253Z","exitCode":1}
```

```json
{"id":"ERR-20261019-DOCS-001","status":"resolved","area":"context-documentation","references":{"check":"context:check","timestamp":"2026-10-19T22:41:42.253Z"},"cause":"Appending guidance exceeded the delivery node's 1000-character summary limit; context refresh and the first full check correctly rejected it.","prevention":"Keep node summaries below the validator's limit, put details in source docs and stop dependent checks if context refresh fails.","regression":"Shortened the summary without changing implementation status. pnpm context:refresh and pnpm check passed, including context validation, local links, 35 application tests and 21 repository-script tests. No runtime fix was needed.","sources":["docs/CONTEXT.md","scripts/context.mjs"]}
```

```json
{"id":"OBS-20261019-POSTHOG-LIVE-001","status":"observation","area":"live-capture-verification","observation":"The first isolated browser probe timed out waiting for a capture response. Its cause was not captured and is not established.","followup":"Added sanitized request-failure diagnostics to the local probe. A rerun returned HTTP 200 for one diner and one console shell event; both matching records were read back in the real staging project.","limit":"No production traffic or application-code fix. The passing examples prove connectivity, not a delivery guarantee. Retain bounded failure behavior; investigate if this recurs.","sources":["docs/posthog.md","packages/analytics/src/index.ts"]}
```

```json
{"id":"ERR-20261019-RELEASE-001","status":"resolved","area":"release-context","cause":"The release merge included a newer main README edit, so the delivery fingerprint calculated on the feature head no longer matched the proposed merged tree.","prevention":"Check the release merge tree against the reviewed head, preserve target-branch edits, and refresh affected context before promotion.","regression":"Merged the current main README change into the release candidate and refreshed the delivery fingerprint; context validation must pass on the resulting release tree.","evidence":"https://github.com/vivienk/peekaplate/actions/runs/39381320009","sources":["README.md","docs/CONTEXT.md"]}
```

```json
{"id":"OBS-20261019-EXPORT-RED-001","status":"resolved","area":"posthog-export-tests","cause":"The intentional red test found the requested private analytics table absent before implementation.","regression":"Added a forward migration. pnpm verify test:db passed 15 new export assertions, existing 43 pgTAP assertions, 13 database integration cases and the local demo lifecycle.","sources":["migrations/20261020070000_posthog_exports.sql","tests/db/posthog.sql"]}
```

```json
{"id":"OBS-20261019-SETUP-TOOLS-001","status":"resolved","area":"operator-tooling","observation":"A quoted shell comment command failed to parse, and claiming an existing Supabase browser tab timed out twice. Neither action completed a write.","prevention":"Use a UTF-8 body file for GitHub prose. Recover a stale browser tab through a new tab in the already-selected browser, without accessing profile files.","regression":"Body-file submission succeeded. A fresh Supabase tab displayed the existing app_private schema."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-20T06:48:43.863Z","exitCode":1}
```

```json
{"id":"OBS-20261020-EXPORT-TLS-001","status":"open","area":"hosted-posthog-export","observation":"The first bounded Events export failed certificate verification with system certificate authorities. Supabase readback returned zero rows. The backfill wrapper said Completed even though its individual run failed.","followup":"Schedule paused. Use the official Supabase root certificate while retaining certificate and hostname verification; repeat the bounded export and deduplication check before claiming transfer success.","prevention":"Check individual run status plus database rows. Connection creation and backfill completion alone do not establish successful delivery.","sources":["docs/posthog-export.md"]}
```

```json
{"id":"OBS-20261020-EXPORT-ADMIN-001","status":"open","area":"hosted-posthog-export","observation":"Operator reported that correcting the existing integration requires project Admin access. Browser file upload also required manual operator completion.","followup":"Vivien updates the connection or grants project Admin access. Retain TLS verification, then verify actual rows and retry deduplication before resuming the paused schedule.","sources":["docs/posthog-export.md","docs/operations.md"]}
```

```json
{"id":"OBS-20261020-EXPORT-ADMIN-002","status":"resolved","area":"hosted-posthog-export","references":["OBS-20261020-EXPORT-ADMIN-001"],"observation":"Provider membership readback confirmed Admin access. Existing integration update succeeded without a permission workaround.","limit":"Access correction does not establish successful export or billing-limit verification.","sources":["docs/posthog-export.md"]}
```

```json
{"id":"OBS-20261020-EXPORT-TLS-002","status":"resolved","area":"hosted-posthog-export","references":["OBS-20261020-EXPORT-TLS-001"],"observation":"Attached the official Supabase CA and retained certificate/hostname verification. Bounded retry reached PostgreSQL authentication instead of failing TLS.","regression":"Run 01a15d01-7dc1-0000-2e18-a56c0872e0f5 no longer reported certificate verification failure; it failed separately with EAUTHQUERY.","limit":"Transfer and duplicate-safe replay remain unverified.","sources":["docs/posthog-export.md"]}
```

```json
{"id":"OBS-20261020-EXPORT-AUTH-001","status":"open","area":"hosted-posthog-export","observation":"Bounded export retry failed with EAUTHQUERY: unsupported or invalid secret format. A read-only role check returned LOGIN enabled, no expiry and a missing password; no verifier was displayed.","cause":"The dedicated database role had no password set. Entering a password in the destination form does not set the PostgreSQL role password.","prevention":"Verify password presence and expiry without printing the stored verifier, then require actual connection and matching-row evidence. Never broaden grants or weaken TLS for credential errors.","followup":"Operator sets the same password privately on the restricted role and clears the editor. Repeat bounded export and deduplication verification before resuming schedule.","sources":["docs/posthog-export.md","docs/operations.md"]}
```

```json
{"id":"OBS-20261021-EXPORT-AUTH-002","status":"resolved","area":"hosted-posthog-export","references":["OBS-20261020-EXPORT-AUTH-001"],"observation":"After the operator's password correction, a read-only role check returned SCRAM password format, LOGIN enabled and no expiry. The editor was replaced with non-secret verification SQL.","limit":"Resolves missing password only. Subsequent export authentication still fails; successful transfer is not established.","sources":["docs/posthog-export.md"]}
```

```json
{"id":"OBS-20261021-EXPORT-AUTH-003","status":"open","area":"hosted-posthog-export","observation":"Runs 01a15d25-6f43-0000-b5f1-ce8d7e959bca and 01a15d2e-9c4d-0000-1eeb-641c9338cae1 failed password authentication after the database password correction. The second bounded retry followed a delay. No credential mismatch or pooler-cache cause has been proven.","followup":"Re-enter the exact database password privately in the existing integration with verified TLS. If failure persists, privately test direct authentication to distinguish credentials from pooler failure; avoid repeated resets and retry loops. Prove matching rows and duplicate-safe repetition before enabling the paused schedule.","sources":["docs/posthog-export.md"]}
```

```json
{"id":"OBS-20261021-EXPORT-UI-001","status":"observation","area":"operator-tooling","observation":"Browser extension routing was unavailable. Native Windows control allowed tab and form work, but accessibility indexes and geometry sometimes lagged visible scrolling; the file picker did not accept automation reliably.","prevention":"Refresh after layout changes, confirm actual field contents, and hand an unresolved native file picker to the operator. Do not infer success from an input call or bypass browser safety checks.","followup":"Use the prepared connection form and official certificate file; operator completes private credential input. No broader browser access or security setting change is required."}
```

```json
{"id":"OBS-20261021-CERT-TOOLS-001","status":"resolved","area":"operator-tooling","references":["ERR-20261018-DOCS-001"],"observation":"A nested PowerShell certificate-inspection command expanded variables in the outer shell and failed parsing before reading the certificate.","prevention":"Use a script file for multi-statement probes rather than nested shell interpolation.","regression":"A local Node crypto inspection read the CA expiry successfully. A separate credential-free TLS probe passed CA and hostname validation against the configured pooler; no database login or SQL was attempted.","sources":["docs/posthog-export.md"]}
```

```json
{"id":"OBS-20261021-EXPORT-PROBE-001","status":"open","area":"hosted-posthog-export","references":["OBS-20261021-EXPORT-AUTH-003"],"observation":"An independent PostgreSQL client using the operator-supplied credential and verified TLS returned 28P01 for the restricted pooler login. The direct-host diagnostic failed DNS resolution with ENOENT before authentication. No database SQL executed; no credential was saved in project files.","followup":"Verify a working restricted credential before updating the destination and repeating export checks. Direct authentication remains untested, so do not claim a pooler-cache root cause or exclude it solely from this probe.","sources":["docs/posthog-export.md"]}
```

```json
{"id":"OBS-20261021-PROBE-TOOLS-001","status":"observation","area":"operator-tooling","observation":"Direct ESM import of the installed CommonJS PostgreSQL client failed with require is not defined. Loading it with createRequire succeeded and allowed the bounded authentication probe. A fresh browser-control inventory still timed out; native file-picker interaction remained unreliable.","prevention":"Use createRequire for the installed CommonJS client in this runtime. Report provider results separately from automation failures; never infer a successful file attachment from an input call."}
```

```json
{"id":"OBS-20261021-PRIVATE-SETUP-001","status":"resolved","area":"operator-tooling","observation":"PowerShell could not load its Security module for Set-Acl. Execution stopped before generating or writing a credential.","prevention":"Establish and verify private filesystem permissions before writing sensitive setup material. Preserve existing nonempty setup directories rather than regenerating credentials.","regression":"The .NET filesystem ACL API succeeded. Verification confirmed inheritance disabled and one explicit access rule for the current user before the private setup file was used. No credential was written to the repository."}
```

```json
{"id":"OBS-20261021-EXPORT-AUTH-004","status":"resolved","area":"hosted-posthog-export","references":["OBS-20261021-EXPORT-AUTH-003","OBS-20261021-EXPORT-PROBE-001"],"observation":"A private credential correction restored verified-TLS restricted pooler authentication. Two hosted exports completed the same bounded synthetic interval. Supabase readback found eight raw copies, four deduplicated events and each known diner/console test record once. All 14 row/permission checks passed; hourly schedule enabled.","regression":"Runs 01a15d4f-261f-0000-b88a-3f67d622bc39 and 01a15d53-eb5b-0000-0e3e-3ccb4c589db6. No missing/conflicting identities or out-of-scope rows. No broader grants.","limit":"Original cache or credential-mismatch cause is unproven. Direct-host IPv6 was unreachable. Next automatic hourly run not observed.","sources":["docs/posthog-export.md","docs/operations.md"]}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-21T19:35:09.347Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-21T19:36:48.316Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-21T19:37:36.494Z","exitCode":1}
```

```json
{"id":"OBS-20261021-TEAM-API-001","status":"resolved","area":"team-analytics-tests","observation":"The initial new HTTP tests returned 404 instead of required authentication/query errors because the team endpoint did not exist. The first database runs stopped because Docker was not running; native startup did not start the engine. The Docker desktop start command recovered it. A later SQL test assumed a Supabase anon role existed in plain local PostgreSQL.","prevention":"Use the installed Docker CLI startup command and explicit untrusted fixture roles in provider-independent database tests. Keep authentication and database authorization as separate tested boundaries.","regression":"Focused HTTP tests now pass; all 12 new SQL assertions and 14 real Worker/Postgres integration cases passed. Complete database harness cleanup/local smoke confirmation is recorded separately in PR evidence.","sources":["backend/src/team-analytics.test.ts","backend/src/dish.integration.ts","tests/db/team-analytics.sql"]}
```

```json
{"id":"OBS-20261021-GITHUB-ENV-001","status":"open","area":"team-access-activation","observation":"Staging environment secret/variable reads returned 404. Repository metadata confirms write but no admin access; environment listing was empty and repository Actions secret listing was empty.","followup":"Repository administrator creates the staging environment and configures a scoped deployment token without sharing it with contributors. No permission bypass or shared privileged API key is introduced.","sources":["docs/team-data-access.md"]}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-21T19:43:03.732Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-21T19:44:04.172Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-21T19:44:46.070Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-21T19:45:30.517Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-21T19:46:06.911Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-21T19:47:30.134Z","exitCode":1}
```

```json
{"id":"OBS-20261021-TEAM-API-002","status":"resolved","area":"worker-provider-fetch","observation":"Node-mocked GitHub authorization tests passed, but real workerd returned a sanitized 503 before reaching the local provider fixture. Workerd rejected redirect:error; its error explicitly required manual or follow.","cause":"Browser-style RequestRedirect error is unsupported by the configured Workers runtime.","regression":"Changed provider fetch to redirect:manual; user responses must be OK and membership exactly204, so redirects remain denied without forwarding credentials. Real Worker/PostgreSQL integration and all15 new SQL assertions passed after the correction. Added safe-property malformed/value fixtures.","prevention":"Exercise network-bound code in the actual Worker runtime; mocked fetch cannot establish support for native request options.","sources":["backend/src/team-auth.ts","backend/src/team-auth.test.ts","backend/src/dish.integration.ts","tests/db/team-analytics.sql"]}
```

## October 22 staging settings documentation validation

- Environment observation: `rtk` is unavailable in this local session; plain Git/Node commands were used. The initial sandboxed clone could not resolve GitHub; the authorized network retry succeeded.
- `pnpm context:refresh` attempted dependency preparation in the fresh checkout and could not reach the package registry under the sandbox. It was interrupted before the requested checks ran. No application failure is established.
- Fallback validation passed with `node scripts/context.mjs refresh`, `node scripts/context.mjs check`, `node scripts/check-docs.mjs` and `git diff --check`. These dependency-free checks cover this documentation change; the full build/test suite was not run. Use the repository-supported runtime and available dependencies for full CI validation.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-22T02:25:25.896Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"context:check","timestamp":"2026-10-22T02:25:25.896Z"},"status":"resolved","cause":"Editing ADR 0015, which the contracts, measurement and analytics nodes reference, changed their fingerprinted inputs before refresh.","prevention":"Run pnpm context:refresh after editing a referenced ADR, then rerun pnpm check.","regression":"pnpm context:refresh followed by pnpm check passed."}
```

```json
{"id":"OBS-20261022-ADR15-PUSH-001","status":"resolved","area":"review-coordination","observation":"A normal PR-branch push was rejected because the author concurrently merged the same develop update.","cause":"The remote review head advanced after the local review was pinned.","regression":"Fetched and compared the new head, then merged it without force-pushing; the only retained local difference was the final technical-review context handoff. Context freshness, documentation links and diff checks passed after reconciliation.","prevention":"Re-pin and re-review a changed remote head; preserve concurrent commits and use an expected head when merging the PR."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-22T00:13:01.752Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"lint","timestamp":"2026-10-22T00:13:01.752Z"},"status":"resolved","cause":"The new shared-token CSS imports used single quotes; the repository Biome formatter requires double quotes in CSS.","prevention":"Run pnpm format or biome check --write on new CSS before verification.","regression":"Formatted both app imports and updated the token test's import assertion; pnpm check passed afterward."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-22T00:13:19.319Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"context:check","timestamp":"2026-10-22T00:13:19.319Z"},"status":"resolved","cause":"The token test was edited after the context fingerprints were refreshed, so the tokens node was correctly reported stale.","prevention":"Refresh context fingerprints after the last source edit, then rerun pnpm check.","regression":"pnpm context:refresh followed by pnpm check passed."}
```

## October 22 staging activation verification

```json
{"id": "OBS-20261022-STAGING-AUDIT-001", "status": "resolved", "area": "hosted-verification-tooling", "observation": "Attaching an old Supabase SQL tab timed out during browser focus setup. A first local migration read also used a nonexistent singular filename; one documentation patch failed its ledger context check before applying.", "cause": "The existing SQL browser tab could not be attached; its underlying browser cause was not established. Local reads/patch context did not match the actual repository paths/text.", "prevention": "Open a fresh tab in the same authorized browser for a stale tab, inspect actual migration paths, and verify file context before applying a patch. Do not infer a provider outage or alter database permissions from a browser attachment failure.", "regression": "A fresh SQL tab completed a read-only transaction: all eleven catalog/permission assertions passed and eight raw/four deduplicated events remained. Corrected paths/patch context were used; pnpm check passed; a trailing blank line introduced in this ledger was removed before the final diff check."}
```

```json
{"kind": "resolution", "references": {"id": "OBS-20261021-GITHUB-ENV-001"}, "status": "resolved", "cause": "Vivien configured the protected staging environment and credentials after the earlier administrator-access block.", "regression": "Run 39907285014 completed after an eligible separate reviewer approved it. Both hosted analytics GET endpoints returned 200 for hemu77; no secret value was published.", "remaining": "Valid non-collaborator and controlled collaborator-removal hosted 403 checks remain deferred; this resolution does not mark full hosted acceptance complete."}
```

## October 23 hosted denial verification tooling

```json
{"id":"OBS-20261023-TEAM-CHECK-001","status":"resolved","area":"acceptance-tooling","observation":"An ad hoc local credential-input script supplied no completed identity or HTTP evidence. Its source is not in this repository, so its waiting state and underlying cause were not diagnosed.","prevention":"Use the repository-owned Node command with an expected GitHub login, private GitHub CLI credential lookup, visible steps and bounded requests. Never treat a hidden input prompt, invalid-token 401 or successful collaborator access as proof of outsider denial.","regression":"Ten focused tests pass, including timeout, wrong identity, 401/503/redirect, unexpected access and secret-redaction cases. A live collaborator control returned GitHub 200 and Worker 200/200 and correctly exited nonzero without reading analytics bodies.","remaining":"Valid non-collaborator 403/403 and controlled collaborator-removal hosted acceptance remain pending.","sources":["scripts/verify-team-access.mjs","scripts/verify-team-access.test.mjs","docs/team-data-access.md"]}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-24T05:35:02.469Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"context:check","timestamp":"2026-10-24T05:35:02.469Z"},"status":"resolved","cause":"The first analytics context update exceeded the existing 1000-character summary limit.","prevention":"Keep module summaries bounded and put detailed verification in the handoff and linked runbook.","regression":"Shortened the summary, refreshed fingerprints, and reran pnpm check; context now validates nine modules and ten handoffs."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-24T17:29:37.191Z","exitCode":1}
```

## October 24 staging observation infrastructure

```json
{"id":"OBS-20261024-QUEUE-PROBE-001","status":"resolved","area":"hosted-infrastructure-verification","observation":"The first synthetic HTTP-pull probe received 409 after the resume request completed: the delivery plane still reported that the Queue was paused. Cleanup re-paused both Queues and retained the unacknowledged synthetic retry message.","cause":"Queue resume control-plane completion did not immediately establish delivery-plane readiness.","prevention":"Use bounded retries only for the explicit paused-delivery propagation response after an authorized resume; do not suppress other HTTP failures or infer readiness from settings alone. Always re-pause in cleanup and never purge unrelated work.","regression":"Recovered the exact synthetic retry through the configured DLQ, then a fresh complete hosted run passed archive/readback before ACK and attempts 0,1,2,3 followed by DLQ arrival. Both Queues read back empty and paused. See docs/observation-infrastructure.md for UTC evidence.","sources":["docs/observation-infrastructure.md","backend/wrangler.jsonc"]}
```

```json
{"kind":"resolution","references":{"check":"context:check","timestamp":"2026-10-24T17:29:37.191Z"},"status":"resolved","cause":"The staging binding configuration changed fingerprinted backend inputs before the context update was finished.","prevention":"Update affected node summaries and paths, then refresh fingerprints before the final check.","regression":"Updated backend/delivery summaries, added the infrastructure handoff and ran pnpm context:refresh; final verification is recorded in the PR."}
```

```json
{"id":"OBS-20261024-INFRA-TOOLING-001","status":"resolved","area":"operator-tooling","observation":"Initial account-wide R2 inventory could not choose between two authorized accounts; a CORS read returned the documented no-configuration 404. A local probe syntax check, one atomic documentation patch and an intermediate scan-draft schema submission also rejected invalid local input before completion.","cause":"Account selection must be explicit for these commands; no CORS configuration is represented by provider error 10059. Local tooling input did not match its file/API schema.","prevention":"Pin the intended non-secret account, distinguish the exact no-CORS response from other errors, syntax-check probes before execution, inspect patch context and use documented scan fields. Never print credential-bearing subprocess output.","regression":"Corrected account-specific inventory, private-bucket readback, real R2/Queue probes and scan checkpoint succeeded. No token, raw analytics payload or private conversation was retained."}
```

## OBS-20261022-VIS02-DRAFT-PREPARATION

- Observation: the imported processing source has whitespace-only blank lines that
  fail the default `git diff --check`; the user source style is retained for this
  draft. This is a known review-preparation limitation, not a runtime test result.
- Observation: the first offline package build could not create a temporary lock
  in the read-only user uv cache. Repeating with a task-local writable cache
  built both wheel and source distribution successfully.
- Evidence: `uv --cache-dir /tmp/peeka-uv-cache build --offline --project
  /tmp/peeka-vis02-review/processing --out-dir /tmp/peeka-vis02-dist` passed.
  The isolated current processing suite passed all 82 tests with mocked providers.
- Scope: no provider calls, application behavior change or performance refinement.

## OBS-20261023-VIS02-REVIEW-CORRECTIONS

- Cause: document iteration loaded each page before the per-page try block.
  A failing synthetic middle-page load aborted extraction before the later page.
- Correction: iterate bounded page indices and load inside the existing guard;
  the regression now preserves ready/failed/ready segments and exact identities.
- Test portability: cache hit/retry checks remain unconditional; mode 0600 is
  asserted only on POSIX, without claiming verified Windows ACL privacy.
- Test scheduling: SDK cancellation waits for mocked HTTP start; existing
  wall-clock deadline tests cover timeout rejection and sibling-batch retention.
- Cleanup: removed only the 18 imported whitespace-only lines flagged in review.
  Reconciled current develop documentation and refreshed affected fingerprints.
- No live provider calls or latency refinements were made for these corrections.

- Packaging check: an existing ignored source-directory .env was included by the build backend. Added explicit source exclusions (also applied to wheels), retained the local env, and rebuilt the distributions for archive inspection. No artifacts were uploaded.

## OBS-20261023-VIS02-LIVE-PDF

Fresh OCR acquired all35pages in268.779s without old cache reuse. Allfour default LLM batches hit90s deadlines; a one-page/concurrency2 follow-up reused the fresh OCR and retained161 needs_review drafts in549.035s. Four pages timed out and six unsupported names were rejected; result remains incomplete. Source spans verified, field accuracy and acceptance pending. Defaults were not changed. See docs/ocr-delivery.md and test-data/README.md.

## OBS-20261023-VIS02-CI-FORMAT

Hosted run39931137291 failed biome formatting in scripts/processing-handoff.test.mjs; browser/database and docs/context/PR checks passed. Applied only the requested call/destructuring wraps. The same run showed account cache egress quota exhaustion and a roughly10minute setup delay; removed optional pnpm cache restore while preserving frozen installs and all checks. Node24.16.0/pnpm11.25.0 are available in temporary local tooling for native verification.

Native verification: biome/typecheck/context/docs passed using pinned Node24.16.0/pnpm11.25.0. All56 Vitest cases and23 repository-script tests passed with bounded workers. One initial script-test invocation lacked the pnpm executable on PATH; rerunning in the installed pnpm environment passed without a source change.

## OBS-20261024-VIS02-OCR-PROVENANCE

An injected provider returning Engine 2 settings was accepted as complete while
segment/report labels claimed Engine 3, for both image and PDF input. The new
regressions reproduced this before the fix. Both callers now validate the
current Engine-3-compatible response contract before accepting text; incompatible
or missing settings fail the segment while native sibling pages survive.
The 89-test Python suite passes with mocked providers; no live calls were made.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-10-24T06:28:20.278Z","exitCode":1}
```

Local verification initially lacked the cached pnpm launcher on PATH; native
commands were rerun with that directory included. A main-checkout package-manager
autostart was avoided by running its dependency-free context/link scripts directly.
The first archive inspection also attempted to read uv's non-archive metadata;
restricting inspection to wheel/sdist files passed. These were local command
setup issues; no dependency, runtime or environment configuration was changed.

The current develop branch advanced to 5da1642 before publication. GitHub blocked
pull-request CI on shared context/error-ledger conflicts. Reconciled those files
by preserving develop nodes/records and retaining this processing node/handoff;
processing sources were unchanged. Repeated 89 Python tests and native quality,
context and documentation checks passed on the reconciled tree.

## OBS-20261024-VIS02-SHARED-DOC-MERGE

Current develop 245b780 conflicted with the VIS-02 branch in shared context and
error records. Retained develop module descriptions and recent infrastructure/
team-access handoffs, the processing node and both appended error histories.
Only the older design-link-only handoff was retired within the ten-entry cap.
Processing files are unchanged from reviewed 0e3f204. The 89 Python tests, four
context/Unicode script tests, context freshness and local documentation links
passed. PR #23 remains separate; reconcile its merged result and rerun CI before
the final integrated approval in the agreed #23 -> #24 -> #25 order.

## OBS-20261024-DB-TCP-READINESS

Develop run [40146434333](https://github.com/vivienk/peekaplate/actions/runs/40146434333)
passed 73 SQL assertions and 20 Worker/Postgres cases, then failed the separate
local-development smoke test while installing its fresh database schema:
`connect: connection refused`. The aggregate `ci` failure followed that database
failure; quality and browser checks passed.

The hostless readiness command could accept PostgreSQL's temporary Unix-socket
bootstrap server before the TCP listener used by dbmate existed. The installed
official image entrypoint starts that temporary server with `listen_addresses=''`.
The shared probe now explicitly checks `127.0.0.1:5432`; its existing bounded wait
and immediate migration-error handling remain intact.

Regression: `node --test scripts/test-db.test.mjs` reproduced the same migration
connection refusal when socket readiness preceded TCP, then passed all six tests
after the correction. `pnpm verify test:db` passed the 73 SQL assertions, 20 real
integration cases and the fresh local startup/demo/cleanup path. This changes
disposable local/CI startup only, without a hosted database or application change.

## ERR-20261025-PREVIEW-001 · Local verification prerequisites

Initial sandboxed dependency installation could not resolve the package registry; retried with network permission. Read-only Cloudflare inventory failed first on the Python certificate store and then on the system TLS transport. No TLS verification was disabled; no provider write was attempted. These failures do not establish missing cloud projects or invalid GitHub-held credentials.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-10-25T18:21:05.288Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"docs:check","timestamp":"2026-10-25T18:21:14.241Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-10-25T18:21:38.931Z","exitCode":1}
```

### Preview verification follow-up

The sandbox blocked the authentication test HTTP listener; rerunning with local network permission passed all 189 Vitest cases. Renaming the workflow left a stale team-guide link, which failed docs:check and its verification-runner regression. Updated that link; rerun required before publishing. Wrangler dry-run built successfully but could not write its external log under sandbox permissions.

### Preview verification resolution

PASS after correction: `pnpm check` (189 unit cases and 47 script cases), actionlint, both exact PR #37 frontend builds and static sanitizer. An offline PR #37 install lacked cached package-policy metadata; the subsequent normal install verified the unchanged frozen lockfile and both builds passed. The stale-link regression and sandbox listener failures are resolved for this validation run; Cloudflare connectivity remains unverified.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-26T01:20:35.736Z","exitCode":1}
```

```json
{"id":"OBS-20261025-RES02-DB-001","status":"open","area":"local-database-verification","observation":"The RES-02 disposable database lane did not start. Docker build first lacked access to its Buildx lock; after granting that narrow local permission, Docker Desktop exited without starting the Linux engine and the named pipe remained absent.","prevention":"Confirm docker version reaches the server before starting the recorded database lane. Do not weaken or replace the real PostgreSQL/Worker tests with mocks.","resolutionRequired":"Start the existing Docker Desktop Linux engine, then run pnpm verify test:db to exercise the migration, RLS, atomic commands, idempotency and concurrent publication cases. Current unit/type results do not establish database readiness."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-26T02:01:23.539Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"test:db","timestamp":"2026-10-26T02:01:23.539Z"},"status":"resolved","cause":"The first user-run verification launched pnpm by absolute JavaScript path, but the verification child expected pnpm.cmd on PATH and exited before database tests.","prevention":"For the bundled Windows runtime, prepend its fallback command and Node directories to the current PowerShell PATH before invoking pnpm verify.","regression":"With the bundled fallback and Node directories on PATH, pnpm verify test:db completed with exit code 0."}
```

```json
{"kind":"resolution","resolves":"OBS-20261025-RES02-DB-001","status":"resolved","evidence":"After the user started Docker Desktop and ran the repository verification outside the restricted named-pipe sandbox, pnpm verify test:db exited 0. It passed 92 pgTAP assertions, 25 real Worker/PostgreSQL integration tests, and the fresh local startup/demo/cleanup path.","limit":"This is disposable local evidence, not hosted deployment or upstream review-subject producer acceptance."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-10-26T02:19:34.003Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-10-26T02:19:51.505Z","exitCode":1}
```

## OBS-20261025-RES02-DEVELOP-MERGE-WINDOWS

The post-merge pnpm check passed Biome, every workspace TypeScript check and all 201 Vitest cases (four optional cases skipped). Its repository-script phase passed 46 tests and failed only while the newly merged preview regression tried to create a Windows symlink inside the sandbox (EPERM); the earlier temp-directory rename restriction was avoided by moving TEMP and TMP into the writable worktree. Running the preview suite with only that privilege-dependent case skipped passed its remaining 12 tests. Context freshness, the ten-handoff limit, documentation links and git diff --check pass. No RES-02 runtime, contract, migration or database file conflicted with develop. Linux CI must run the symlink regression before merge; this local limitation is not a passing result for that case.
<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-26T02:41:52.223Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-26T02:42:49.867Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-26T02:43:12.943Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-10-26T02:43:53.184Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-10-26T02:46:45.419Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-26T02:46:53.142Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-26T02:47:10.475Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-26T02:48:41.090Z","exitCode":1}
```

## OBS-20261025-RES02-PUBLIC-MENU-LOCAL

The PR B implementation checks initially recorded transient lint failures while the route and dependency object were still being patched. The completed working tree passes Biome and all workspace TypeScript checks. Redirecting TEMP and TMP into the writable worktree avoids the sandbox rename restriction; all 209 Vitest cases pass with four optional cases skipped. The repository script suite passes 46 cases and cannot run only its Windows symlink-creation regression under the sandbox; Linux CI remains the required evidence for that case.

The first PR B disposable-database attempts did not reach PostgreSQL. Docker Buildx first could not create its user-state lock, and after that narrow permission was granted the sandbox still denied the Docker Desktop Linux named pipe. This is an environment limitation, not a passing database result. Run `pnpm verify test:db` outside the restricted sandbox before publishing PR B; it must prove the new migration, four pgTAP privilege/RLS assertions, anonymous published read, token claims and withdrawal-to-404 integration.

The contracts/backend/database fingerprints were stale after the intentional source changes. Their summaries and paths were reviewed, `pnpm context:refresh` updated the fingerprints, and `pnpm verify context:check docs:check` passed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-26T02:57:46.694Z","exitCode":1}
```

### PR B review correction

The first unrestricted Docker run on `5bcd86e` passed 96 pgTAP assertions in total (39 staff assertions) and all 26 Worker/PostgreSQL integration tests. That evidence proved the migration, restricted-role read, token claims and withdrawal behavior for the original signing implementation, but it became superseded when independent architecture review found that its HS256/fixed-issuer tokens were incompatible with DATA-01's remote-JWKS RS256/ES256 verifier.

The producer contract now uses a URL issuer, ES256 private JWK from protected configuration, a public-only JWKS endpoint, `kid`, the shared observations audience and the same 30-minute claims boundary. The integration test verifies an issued token through a remote JWKS with DATA-01's algorithm/issuer model. The corrected local unit suite passes 210 cases with four optional skips. A second unrestricted database run is required for the corrected head.

Correctness review also found two blank lines at the end of the forward migration. They were removed; `git diff --check` passes on the corrected working tree.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-10-26T02:59:35.504Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-26T02:59:44.456Z","exitCode":1}
```

The follow-up architecture review found that a URL issuer with a non-root path would make DATA-01 discover JWKS at a path the Worker did not expose. The signing configuration now accepts only an origin/root pathname, and the remote-JWKS integration fixture uses that root discovery path. This matches the documented production contract that `MENU_TOKEN_ISSUER` is the Worker origin.

The first ES256/JWKS database rerun reached all assertions: 96 pgTAP checks and 25 of 26 integration cases passed. The token case failed only because its expected issuer omitted the trailing slash produced when both RES-02 and DATA-01 normalize an origin through `URL.href`. The regression expectation now uses that same normalized origin; signature verification, JWKS discovery and the remaining database behavior did not fail.

Correctness follow-up required a direct regression for the origin-only issuer invariant. The unit suite now rejects `https://api.example.test/menu` explicitly, alongside the existing insecure-protocol and incompatible-key cases.

The final unrestricted Docker rerun on the corrected ES256/JWKS candidate passed all 96 pgTAP assertions (foundation 27, PostHog 15, staff 39 and team analytics 15) and all 26 Worker/PostgreSQL integration tests. This supersedes the earlier issuer-expectation failure and confirms the normalized trailing-slash issuer, remote JWKS verification, publication binding and withdrawal behavior together. The logged `command_failed` entry is the expected injected outbox-failure case whose assertions passed.

# ERR-20261026-PREVIEW-REPAIR

PR #41 merged successfully into develop, but automatic previews did not run:
GitHub now reads pull_request_target workflow code and github.sha from the
default branch, which still lacked the workflow and helper. Repository readback
showed the enable variable true; a variable cannot supply missing trusted code.
The follow-up promotes only preview orchestration to main and corrects the
activation guide. GitHub-held token/lifecycle acceptance remains separate.

`node --test scripts/preview.test.mjs` also reproduced 12 passes and one Windows
EPERM while creating a file symlink to `/etc/passwd`; this failed before the
sanitizer was exercised. The fixture now uses a real Windows directory junction
or a directory symlink elsewhere. All rejection assertions remain enabled.

A new exact-commit marker regression failed with ENOENT before implementation.
Sanitization now generates the marker from a checked SHA, rejects supplied
markers and verifies both deployed aliases against that SHA before announcing
readiness. Focused tests reject a stale HTTP 200 marker and pass the matching
commit; provider writes are not part of these local tests.
## ERR-20261026-PREVIEW-REPAIR · Hosted resolution

Maintainer-authorized PR47 main merge ab6f9c4 registered the trusted workflow.
Actual GitHub run 40393096652 uploaded the exact synthetic PR48 head, verified
both SHA markers and posted one bot comment. Close cleanup 40393553935 removed
both provider deployments and changed that comment to removed. Edge readback
briefly returned 500 after deletion; subsequent bounded readback confirmed
both aliases and markers 404 at 2026-10-26T20:13:56Z. Provider deletion success
alone does not establish instantaneous edge retirement. Staging deployment
IDs and app data were unchanged; detailed evidence is in docs/previews.md.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-27T11:12:33.369Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-27T11:12:53.304Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-10-27T11:14:04.370Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-27T19:54:53.626Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"lint","timestamp":"2026-10-27T19:54:53.626Z"},"status":"resolved","cause":"Color-role palette test edits introduced a Biome formatting violation (misaligned array element).","prevention":"Run pnpm format (biome check --write) on changed files before verification.","regression":"Biome formatting check passes; pnpm lint exits 0."}
```

## October 27 VIS-01 infrastructure validation

```json
{"id":"OBS-20261027-VIS01-QUEUE-CREATE","status":"resolved","area":"operator-resource-provisioning","observation":"Initial Queue create request containing delivery_paused returned HTTP 500/code 10013; exact-name readback confirmed no resource was created.","cause":"The installed Wrangler creation path uses retention settings followed by a separate queue-name/paused PATCH; the provider did not accept the initial request shape in this run. A provider root cause was not established.","prevention":"Follow the installed CLI request contract. Read back exact names after an error before retrying; create with no producers, pause immediately, then attach the controlled consumer. Never repeat a create blindly.","regression":"The corrected sequence provisioned exactly two menu queues. Real source/R2/readback/retry-to-DLQ and cleanup passed; both empty/paused and observation settings unchanged.","sources":["backend/wrangler.jsonc","scripts/menu-ingestion-infra.test.mjs","docs/menu-ingestion-infrastructure.md"]}
```

```json
{"id":"OBS-20261027-EXTRACTION-HOST-ACCESS","status":"open","area":"staging-service-activation","observation":"Installed Wrangler containers list stopped before inventory because containers:write is absent from the current OAuth login. Cloudflare host dry-run, Docker build and local HTTP boundary checks are separate evidence.","prevention":"Keep the new host inactive until scoped Container deployment access is authorized. Preserve current Worker/Pages scopes; never request every default scope or infer service readiness from packaging.","sources":["backend/wrangler.extraction.jsonc","docs/menu-ingestion-infrastructure.md"],"resolutionRequired":"Authorize the required scoped deployment access, configure provider/service secrets, deploy the reviewed host and record genuine service/source/extraction acceptance."}
```

```json
{"id":"ERR-20261027-CONTEXT-SUMMARY","status":"resolved","area":"context-validation","cause":"Appending service details exceeded the existing context node summary bound; refresh rejected the graph before writing fingerprints.","prevention":"Keep node summaries concise and link detailed runbooks instead of accumulating prose.","regression":"Backend summary condensed without dropping authority/readiness boundaries; context refresh and check required before commit.","sources":["docs/CONTEXT.md","scripts/context.mjs"]}
```

```json
{"id":"ERR-20261027-EXTRACTION-DRYRUN-OUTPUT","status":"resolved","area":"local-verification-artifacts","cause":"A dry-run output directory outside the existing ignored dist path was included by the lint scan.","prevention":"Write operator probe/build outputs outside the checkout or into its established ignored dist path; never format generated bundles to satisfy source lint.","regression":"Moved only the generated evidence directory to the task output folder; final pnpm check must pass on source files.","sources":["docs/menu-ingestion-infrastructure.md"]}
```

```json
{"id":"ERR-20261027-EXTRACTION-COMPAT-DATE","status":"resolved","area":"local-worker-runtime","cause":"The pinned local Wrangler binary supports compatibility dates through October 13; a new October 27 test configuration could not start.","prevention":"Keep this existing project's new Worker on the already tested compatibility date until a separately verified runtime upgrade.","regression":"Actual hosting Worker source/auth routes with remote private R2 passed on the matching October 13 date, including exact cleanup.","sources":["backend/wrangler.extraction.jsonc","docs/menu-ingestion-infrastructure.md"]}
```

```json
{"id":"ERR-20261027-EXTRACTION-PARTIAL-EXIT","status":"resolved","area":"python-service-result-handling","cause":"The new service used check=True even though the existing CLI writes valid partial/failed reports and returns exit 2; reviewable partial drafts became HTTP 502.","prevention":"Distinguish expected result exit statuses from execution failure and still validate the bounded output report.","regression":"A real child writes an incomplete needs-review report and exits 2; the regression failed with 502 before the fix and passes with 200/preserved drafts afterward.","sources":["processing/src/peekaplate_processing/service.py","processing/tests/test_service.py","processing/src/peekaplate_processing/run_pipeline.py"]}
```

```json
{"id":"ERR-20261027-EXTRACTION-SOURCE-AUTHORITY","status":"resolved","area":"private-source-authorization","cause":"The new source relay initially treated a global service bearer as authorization for caller-selected tenant/job paths, including other jobs.","prevention":"Require a short-lived signed tenant/job/hash capability minted only after backend job authorization. Keep its signing key separate from the service identity and out of Python.","regression":"Valid service identity plus job-A grant requesting job B returned 200 before the fix; focused tests and actual Worker/remote-R2 probes now deny with 403 before source access. Expired/tampered grants and digest mismatch are rejected.","sources":["backend/src/extraction-capability.ts","backend/src/extraction-host.ts","backend/src/extraction-host.test.ts","processing/src/peekaplate_processing/service.py"]}
```

```json
{"kind":"resolution","references":{"id":"OBS-20261027-EXTRACTION-HOST-ACCESS"},"status":"resolved","evidence":"Scoped Wrangler login successfully added containers:write while retaining existing Worker/Pages scopes; credentials remain in the encrypted OS-backed store. No default-scope expansion or subscription change."}
```

```json
{"id":"OBS-20261027-CONTAINER-ELIGIBILITY","status":"open","area":"hosted-extraction-activation","observation":"Explicit staging account Container inventory returns HTTP 401 eligibility denial saying Workers Paid is required; workers-standard reports true and subscription readback is 403. Wrangler also asserts after printing the provider denial on Windows; direct API readback confirms the provider error independently.","cause":"Account entitlement/member-role eligibility is not resolved; the available evidence does not establish that the paid plan is missing.","prevention":"Have the account owner verify existing Container entitlement and member access. Do not purchase a duplicate plan or broaden permissions blindly.","resolutionRequired":"Verify eligibility on the existing account, then deploy/test the reviewed host with protected service/provider credentials.","sources":["backend/wrangler.extraction.jsonc","docs/menu-ingestion-infrastructure.md"]}
```

```json
{"kind":"clarification","references":{"id":"OBS-20261027-CONTAINER-ELIGIBILITY"},"status":"pending-external-activation","cause":"The account is on Free; Vivien will activate Workers Paid. The standard flag alone was not billing proof.","next":"Keep the prepared Cloudflare host unchanged. After the owner activates the $5 plan, verify eligibility and configure/deploy the reviewed service; no upgrade was purchased by this task."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-10-27T19:55:28.261Z","exitCode":2}
```

```json
{"kind":"resolution","references":{"check":"typecheck","timestamp":"2026-10-27T19:55:28.261Z"},"status":"resolved","cause":"The color-role palette test used unsafe regex match destructuring (`[, ref]`) whose captured groups could be undefined under noUncheckedIndexedAccess.","prevention":"Parse regex matches through a typed helper that validates each capture before use.","regression":"pnpm typecheck passes; tokens suite passes."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-27T20:04:00.236Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"context:check","timestamp":"2026-10-27T20:04:00.236Z"},"status":"resolved","cause":"Token test edits landed after the module fingerprint was refreshed, so the tokens node was correctly reported stale.","prevention":"Refresh context fingerprints after the last source edit, then rerun pnpm check.","regression":"pnpm context:refresh followed by pnpm check passed."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-28T13:15:19.972Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-28T13:20:26.669Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"lint","timestamp":"2026-10-28T13:15:19.972Z"},"status":"resolved","cause":"Biome formatting in packages/tokens/src/tokens.test.ts after inserting the light-theme test-block extraction; two lines had insufficient indentation.","prevention":"Run biome format on edited files before verification.","regression":"pnpm check PASS (lint, typecheck, 14 files/202 tests + 4 skipped, context:check, docs:check)."}
```

```json
{"kind":"resolution","references":{"check":"context:check","timestamp":"2026-10-28T13:20:26.669Z"},"status":"resolved","cause":"Tokens module fingerprint stale after tokens.css and tokens.test.ts edits; refreshed context.","prevention":"Run pnpm context:refresh after source changes and review the diff.","regression":"pnpm context:check PASS (12 modules, 10 handoffs)."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-28T16:45:03.171Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"context:check","timestamp":"2026-10-28T16:45:03.171Z"},"status":"resolved","cause":"Tokens module fingerprint stale after tokens.css and tokens.test.ts edits; refreshed context.","prevention":"Run pnpm context:refresh after source changes and review the diff.","regression":"pnpm context:check PASS (12 modules, 10 handoffs)."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-28T17:18:55.326Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"lint","timestamp":"2026-10-28T17:18:55.326Z"},"status":"resolved","cause":"Biome formatting in frontend/console/src/ui/Nav.tsx and components.test.tsx after adding aria-hidden and test file.","prevention":"Run biome format on edited files before verification.","regression":"pnpm check PASS (lint, typecheck, 15 files/216 tests + 4 skipped, context:check, docs:check)."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-27T19:21:00.026Z","exitCode":1}
```

## VIS-02 / RES-01.1 follow-up prevention records

These records summarize development regressions imported with the producer/export
follow-up. Historical private runs and their source data are not published here;
the PR records verification of the reconciled canonical tree separately.

```json
{"id":"OBS-VIS02-PRODUCER-GROUNDING-001","status":"resolved","area":"processing-grounding","observation":"Failing synthetic regressions reproduced cross-entry scalar/slash price borrowing, truncated options, calorie values treated as prices, numeric dish names used as prices, conflicting section inheritance and destructive duplicate collapse through unknown values.","correction":"Preserve source text and complete printed options; use bounded entry text or unique source-supported OCR geometry, exclude all heading/name spans and abstain on competing entries. Require exactly one source occurrence independently of price-eligible heading parsing, retain genuine unpriced repeats and require group-wide compatibility of raw non-null fields before deduplication.","regression":"test_menu_context.py, test_menu_layout.py, test_menu_duplicates.py and the pipeline-to-export geometry case cover the imported fail-first reproductions, including joined title/description boxes, explicit image-alt caption proof and three-way null bridges. These tests are not whole-menu accuracy acceptance.","sources":["processing/src/peekaplate_processing/menu_context.py","processing/src/peekaplate_processing/menu_layout.py","processing/src/peekaplate_processing/workflow.py","processing/tests/test_menu_context.py","processing/tests/test_menu_layout.py","processing/tests/test_menu_duplicates.py","processing/tests/test_pipeline_timing.py"]}
```

```json
{"id":"OBS-RES01-EXPORT-CONTRACT-001","status":"resolved","area":"review-candidate-contract","observation":"Development regressions exposed mixed schema/pipeline versions, populated hierarchy fields under the old version, invalid heading-page references, blank provenance references and timezone-free dates accepted by only one implementation.","correction":"Support only paired schema1/pipeline2 and schema2/pipeline3; preserve original IDs and fields, exact ordered code-point spans, known zero, printed options and partial failures. Require ready/error-free nonblank heading pages and reject invalid joins/snapshots before writing a new export.","regression":"Shared labeled synthetic v1/v2 fixtures and Python/TypeScript negative cases cover preservation, version rejection, missing/failed/skipped/error-bearing heading pages, Unicode offsets, invalid extraction and create-only export. Live adapter/save/reload and human acceptance remain separate.","sources":["processing/src/peekaplate_processing/review_candidates.py","processing/tests/test_review_candidates.py","packages/contracts/src/review-candidates.ts","packages/contracts/src/review-candidates.test.ts","processing/tests/fixtures/review-candidates/README.md"]}
```

```json
{"id":"OBS-VIS02-PR-DEFAULTS-001","status":"resolved","area":"processing-scope","observation":"During canonical reconciliation, three intentional fail-first assertions caught private experiment defaults and provider-specific reasoning tuning entering the candidate import: API/CLI batch settings were2/2 instead of develop's10/1 and the model effort waslow instead of unspecified.","correction":"Exclude the experimental provider tuning and preserve canonical API/CLI defaults and help. Retain smaller-batch/concurrency flags as explicit opt-ins and passive timing/no-cache controls without changing the default provider behavior.","regression":"Socket-blocked test_pipeline_timing.py failed in these three tests before reconciliation and passed all9 tests afterward with zero network attempts. API signature, CLI kwargs and configured model settings are asserted directly.","sources":["processing/src/peekaplate_processing/run_pipeline.py","processing/tests/test_pipeline_timing.py","processing/README.md","docs/processing-v3.md"]}
```

```json
{"id":"OBS-VIS02-PR-PNPM-LAUNCHER-001","status":"resolved","area":"local-check-launcher","observation":"The temporary pnpm link pointed to a cached non-executable JavaScript entry, so dependency installation and context refresh could not launch; no project check had run through that launcher.","correction":"Use an external executable wrapper that invokes the existing pinned pnpm entry through pinned Node. No repository dependency, lockfile or executable permission was changed.","regression":"The corrected launcher reports pnpm11.25.0, resolves the existing lockfile from cache and successfully runs context:refresh. Final project gates are recorded independently in the PR.","sources":["package.json","scripts/context.mjs"]}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-27T20:19:13.726Z","exitCode":1}
```

```json
{"id":"OBS-VIS02-PR-VERIFICATION-SETUP-001","status":"resolved","area":"local-verification","observation":"The fresh base's optional service packages were absent from the offline cache, so the first frozen install stopped before testing. A private archive-audit prototype also tried to open uv's output-directory ignore marker as an archive. The initial quality check rejected the new export ordering.","correction":"Install only the existing frozen service extra, enumerate wheel/sdist extensions explicitly and sort the additive exports as Biome requires. No dependency/lockfile change, lint suppression or product workaround was added.","regression":"The existing service extra installed successfully; both archives passed the corrected path/module audit; pnpm check then passed208 application tests and56 tooling tests, with4 pre-existing optional workerd cases skipped. The complete210-test Python suite and8 shell/consent browser cases also passed before the later price/entry review corrections; final-tree verification is recorded separately in the PR.","sources":["packages/contracts/src/index.ts","processing/pyproject.toml","package.json"]}
```

```json
{"id":"OBS-VIS02-PR-REVIEW-GROUPS-001","status":"resolved","area":"processing-grounding-and-identity","observation":"Independent review found decimal fragments and partial slash lists treated as complete prices, and a genuine unpriced entry lost when two same-name columns shared one OCR line. Fail-first reproductions exported95 from95.50 or a middle option, retained a truncated list, and collapsed two entries to one. A text-only control also borrowed the final repeated entry's price.","correction":"Use price-specific complete numeric-group matching, preserving explicit money/unit controls. Count repeated titles within one flattened line before price eligibility without turning separate ingredient mentions into entries; abstain on repeated text-entry prices. Deduplication requires stronger unique-source proof, and only actual distinguishable alt-text spans may be excluded. A positive regression prevents currency-marker stripping from consuming ordinary heading suffixes.","regression":"Added socket-blocked decimal/option pipeline-to-export cases, geometry/unit/marker controls, same-line grounding-and-dedup with and without geometry, and caption-span identity checks. Existing positive price and SDK controls remain enabled; final full-suite counts belong to the PR, not to the historical run records above.","sources":["processing/src/peekaplate_processing/menu_context.py","processing/src/peekaplate_processing/menu_layout.py","processing/src/peekaplate_processing/workflow.py","processing/tests/test_menu_context.py","processing/tests/test_menu_layout.py","processing/tests/test_menu_duplicates.py","processing/tests/test_pipeline_timing.py","docs/processing-v3.md"]}
```

```json
{"id":"OBS-VIS02-THREE-MODES-001","status":"resolved","area":"processing-input-and-evidence","observation":"The text-only implementation could not provide selected vision inputs or retain values lost through grounding. New fail-first tests found the missing mode/default, no private rejected-name record, and no true no-OCR diagnostic path. An added failure control also caught image-only provider failure incorrectly reported as merely incomplete.","correction":"Reuse the existing graph with explicit ocr/ocr_image/image input, actual bounded source images and mode/image-hash cache identities. Keep grounded originals and text spans unchanged; save schema-validated unvalidated originals, field decisions and actual page-image references privately. Distinguish model diagnostic status from grounding completeness and retain failed model status.","regression":"Socket-blocked synthetic mode, cache, context, original PNG bytes, real-SDK multimodal payload, privacy, empty-OCR and failure tests pass. Existing text-path tests now select ocr explicitly rather than bypass the new default; their assertions remain enabled. OCR+image default is an explicit user choice, not independent quality acceptance.","sources":["processing/src/peekaplate_processing/run_pipeline.py","processing/src/peekaplate_processing/workflow.py","processing/src/peekaplate_processing/vision.py","processing/src/peekaplate_processing/review_suggestions.py","processing/tests/test_input_modes.py"]}
```

```json
{"id":"OBS-VIS02-CURRENCY-OPTIONS-001","status":"resolved","area":"processing-price-options","observation":"Restored regressions reproduced four failures: currency-marked slash options retained an arbitrary scalar or lost the complete printed list when only a scalar was suggested. A prior preparation retry had discarded these unfinished controls; the earlier green suite did not cover them.","correction":"Recognize explicitly printed monetary prefixes within each slash option, compare actual numeric amounts without inferring currency, and preserve the complete literal group with null scalar. Keep explicit monetary/calorie controls intact. Add the named synthetic Beef Pares445 versus neighboring460 control requested by the reviewer.","regression":"All four currency-option subcases fail before correction and pass after it. No test was deleted or weakened; full deterministic suite234 passes with zero socket attempts.","sources":["processing/src/peekaplate_processing/workflow.py","processing/tests/test_menu_context.py"]}
```

```json
{"id":"OBS-VIS02-SERVICE-ARTIFACTS-001","status":"resolved","area":"private-service-artifact-retention","observation":"The existing HTTP wrapper removed its temporary final timing/suggestion files and returned only extraction.json. Fail-first Python/host tests reproduced missing artifact negotiation, cross-source acceptance and upstream success without any private retention.","correction":"Negotiate a bounded internal v1 report/suggestion/timing bundle before temporary cleanup. The existing authenticated host verifies source/version/mode and writes a create-only tenant/job/server-attempt object to the existing private R2 binding before returning the unchanged report shape with configuration metadata. Storage failures, collisions and invalid/old bundles cannot claim success. Valid failed exit1 reports are retained only after report/source validation; no result is fabricated for timeout or missing files.","regression":"Focused host tests19 pass and the Python suite243 passes before final Docker-rule hardening. Both languages consume one labelled synthetic bundle. Tests cover source/grant mismatches, raw-private exclusion from the public response, final sidecar capture, attempt separation and R2 failure. No hosted deployment, real provider storage test, UI fields or database write is claimed.","sources":["processing/src/peekaplate_processing/service.py","processing/tests/test_service_artifacts.py","backend/src/extraction-host.ts","backend/src/extraction-host.test.ts","processing/tests/fixtures/service-artifacts/representative-bundle.json"]}
```

```json
{"id":"OBS-VIS02-DOCKER-PRIVATE-SOURCE-001","status":"resolved","area":"container-build-privacy","observation":"PR55's inherited Docker allowlist re-included src/** after excluding everything, which could include nested local env/history files when built from a developer's dirty source tree. The fresh canonical checkout contained no such credentials, so earlier archive scans did not establish safety for that context.","correction":"Place explicit nested env, private local Markdown, JSONL and bytecode deny rules after the source allowlist. Do not copy credentials into a fixture or rely on Git ignore for Docker contexts.","regression":"Static rule-order regression failed before the fix and passes afterward. This is a file-policy check; an actual Docker image build remains unverified where the WSL Docker daemon is unavailable.","sources":["processing/.dockerignore","processing/tests/test_service_artifacts.py","docs/menu-ingestion-infrastructure.md"]}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-28T00:05:56.984Z","exitCode":1}
```

```json
{"id":"OBS-VIS02-REVIEW-PRICE-GRAMMAR-001","status":"resolved","area":"entry-price-recovery","observation":"Independent correctness review of1abc6d9 identified two reachable cases: an omitted TEA95 source heading was accepted as an arbitrary three-letter currency price box, and per-option CAD prefixes/suffixes could retain a scalar8.50 beside a full8.50/12.50 option group.","correction":"Share a bounded recognized monetary-option grammar between text and geometry recovery. Do not treat arbitrary alphabetic labels as currency markers. Require complete scalar evidence, clear multi-option scalars even when the supplied full literal uses labels, and preserve full source formatting/code suffixes when recovering a complete group. No currency or option meaning is inferred.","regression":"Three added tests (including subcases and pipeline-to-export controls) reproduced8 failures before correction;247 socket-blocked Python tests pass afterward with0 attempts. CAD/PHP positive recovery, known zero, calorie units, metadata and exact spans remain covered. The prior option test now requires the stronger full literal including its printed CAD suffix, rather than truncating that suffix.","sources":["processing/src/peekaplate_processing/menu_context.py","processing/src/peekaplate_processing/menu_layout.py","processing/src/peekaplate_processing/workflow.py","processing/tests/test_menu_context.py","docs/processing-v3.md"]}
```

```json
{"id":"OBS-VIS02-LIVE-OCR-LIMIT-001","status":"open","area":"live-validation-provider-limit","observation":"The bounded six-run validation stopped on OCR HTTP429 at total request61. The first full-source OCR-only run used35 OCR requests and17 model starts, retained one HTTP500 page failure without retry, and took799.1s. The second source-acquisition arm stopped after26 OCR calls before any model call. No reset time or billing inference is established by HTTP429.","correction":"Preserve partial evidence; do not silently repeat failed acquisitions or call known-limited OCR again. The user chose waiting for confirmed provider availability and authorized up to37 additional OCR calls to finish the failed arm and two image-source OCR arms (98 total), while retaining the57 model-start cap. Fresh validation and PR publication remain blocked until completion; local timing does not prove the hosted700s chain.","regression":"Private protocol/source/environment/module hashes and HTTP counters retained. No real input, raw response, credential or private path is included in this record. No automatic polling/retries or cloud deployment was performed.","sources":["docs/processing-v3.md","docs/menu-ingestion-infrastructure.md"]}
```

```json
{"id":"OBS-VIS02-VISION-BATCH-BUDGET-001","status":"resolved","area":"vision-request-planning","observation":"Actual full-source rendering showed the default10-page groups exceeded the16 MB model-image limit: the first three target groups were23.2/24.6/28.8 MB, or up to31.4 MB with image-only context. Explicit two-page trials did not establish that the default worked.","correction":"After user approval, treat batch-pages as a maximum and greedily pre-split contiguous vision groups against the byte budget including actual preceding image-only context. Keep original prepared bytes, hashes, page identities,10/1 defaults, provider/model and authoritative worker image validation. No request is retried and no image is resampled to fit a group.","regression":"Synthetic pre-split controls first failed for both modes;248 socket-blocked Python tests pass afterward with0 attempts. Offline actual-image preflight covers all35 pages:6 combined groups (maximum15,291,597 bytes) and8 image-only groups (maximum15,746,455 bytes), all within16 MB with original bytes. This is input-budget proof, not additional provider/model/semantic or hosted runtime acceptance.","sources":["processing/src/peekaplate_processing/workflow.py","processing/src/peekaplate_processing/run_pipeline.py","processing/tests/test_input_modes.py","docs/processing-v3.md"]}
```

```json
{"id":"OBS-VIS02-COMPACT-OPTION-COMPLETENESS-001","status":"resolved","area":"clipped-price-evidence","observation":"Final correctness re-review of19ba264 identified a grammar mismatch: full option recognition permitted CAD12.50 but neighboring-option completeness required a space. A clipped CAD8.50 box could therefore hide the remaining CAD12.50 option and recover an arbitrary scalar; a two-option prefix could hide a third option.","correction":"Use shared recognized markers, including compact forms, when checking neighboring options. Unknown uppercase three-letter markers may conservatively invalidate completeness, but remain ineligible for automatic price recovery. Retain existing sign, unit and literal/source bounds.","regression":"Expanded grounding/pipeline-export cases reproduced6 failures before correction.249 socket-blocked Python tests pass afterward with0 attempts, including full compact-list positives, clipped single/two-option negatives, unknown-prefix abstention and prior CAD/PHP/zero/unit controls. No provider calls or new fact/evidence fields were introduced.","sources":["processing/src/peekaplate_processing/menu_context.py","processing/tests/test_menu_context.py"]}
```

```json
{"id":"OBS-VIS02-DEPLOYED-HOST-RECONCILIATION-001","status":"resolved","area":"deployed-container-preservation","observation":"The feature clone targeted older develop while main had deployed PR60's direct Durable Object scheduler. The inherited helper/basic configuration would replace the working runtime if copied forward blindly. Four canonical lifecycle tests and the scheduling guard failed against the older wrapper/config.","correction":"Preserve main's direct class, named base image, standard-1 startup, native idle timeout, shared readiness and single extraction POST. Layer private bundle retention onto the authenticated outer host only. Keep the existing resource/binding/migration identities; no deploy or credential changes. Align the exact existing main worker-types dev dependency and type config, retaining develop's retrieval implementation/tests rather than copying unrelated main deletions.","regression":"All24 lifecycle/auth/archive host cases and4 infrastructure guards pass. New worker ambient types initially exposed Node URL and TextDecoder option mismatches; explicit Node URL imports and the unchanged false ignoreBOM default restore typechecking. The integration response assertion now parses the existing DishRevision schema, preserving all prior authorization tests. Offline package metadata was absent; ordinary registry download installed only the exact existing main tooling version and frozen lockfile was verified.","sources":["backend/src/extraction-host.ts","backend/src/extraction-host.test.ts","backend/wrangler.extraction.jsonc","backend/package.json","backend/tsconfig.json","pnpm-lock.yaml","backend/src/dish.integration.ts","backend/src/retrieval/fetcher.ts","backend/src/retrieval/fetcher.workerd.test.ts","scripts/menu-ingestion-infra.test.mjs","docs/menu-ingestion-infrastructure.md"]}
```

```json
{"id":"OBS-VIS02-SIGNED-MONETARY-NEIGHBORS-001","status":"resolved","area":"incomplete-option-evidence","observation":"Correctness review ofa21d238 found that sign-before-marker neighbors such as +CAD12.50 or -$12.50 were not detected after a clipped first option, even though marker-before-sign variants were rejected.","correction":"Conservatively detect either sign/marker order with OCR spaces/tabs and reject whitespace-hidden signs outside a supplied suffix. This is negative completeness evidence only: accepted recovery formats, unsigned price values, currency inference and unit guards are unchanged.","regression":"Expanded matrix reproduced274 failing subcases before the fix.251 socket-blocked Python tests pass afterward with0 attempts. Coverage includes120 signed-neighbor combinations through grounding and pipeline/export, all prior full-list/zero controls, and separately labelled calorie/portion monetary controls. No tests were removed or weakened.","sources":["processing/src/peekaplate_processing/menu_context.py","processing/tests/test_menu_context.py"]}
```

```json
{"id":"OBS-VIS02-CONTAINER-SMOKE-CONFIG-001","status":"resolved","area":"verification-harness-contract","observation":"Local image builds passed, but the smoke harness used an unapproved source origin and then incorrectly expected internal Python health to require authentication. The first container exited during strict configuration validation; an exec137 alone did not establish OOM. The corrected-origin run was healthy with0 cgroup OOM events and exposed the mistaken internal-health assertion.","correction":"Fix the harness, not the product guards: use the exact allowed staging origin, deployed standard-1 resource limits, network-none isolation and the actual internal liveness contract. Public host authentication remains independently enforced. Preserve failed diagnostics and never reinterpret a successful build as a running service.","regression":"Actual pinned-head Docker build and smoke pass with UID10001, read-only rootfs, synthetic nested env excluded, runtime imports, internal health200, missing extraction auth401, invalid request422 and disabled OpenAPI404. Container had no external network/provider access and was removed after the test. This is local packaging/liveness proof, not hosted extraction or provider quality.","sources":["processing/Dockerfile","processing/.dockerignore","processing/src/peekaplate_processing/service.py","backend/src/extraction-host.ts","backend/src/extraction-host.test.ts"]}
```

```json
{"id":"OBS-VIS02-LIVE-CONTINUATION-001","status":"resolved","resolves":"OBS-VIS02-LIVE-OCR-LIMIT-001","area":"bounded-validation-evidence","observation":"The original bounded attempt stopped on OCR HTTP429 before all six arms ran. The user subsequently authorized37 additional OCR calls, with the first actual page checking availability and an immediate stop on429 rather than automatic polling/retry.","correction":"The frozen five-arm continuation completed without reruns. Cumulative usage is98 OCR calls including the stopped26-call acquisition, and56 model starts. The original completed OCR arm remains old-head live evidence with an explicitly separate final-code grounding replay; other five arms ran fresh at0767409. No billing or provider reset-time inference is made.","regression":"All six exports equal TypeScript parsing;302 candidates remain needs_review. Image-only used no OCR/native-text calls and created no grounded spans/candidates. Source failures, timeouts, token-limit rejection and unsupported prices remain visible. Local35-page combined processing exceeded the service700s cap at different batch settings, so hosted budget/quality acceptance is not established. The private paginated report passed7 browser checks with0 errors/external requests. Raw menus, model outputs, credentials and private paths are excluded from this record.","sources":["docs/processing-v3.md","docs/review-candidates.md","docs/menu-ingestion-infrastructure.md"]}
```

```json
{"id":"OBS-VIS02-OCR-TABLE-TRIAL-001","status":"open","area":"column-menu-price-acquisition","observation":"A user-approved single-image Engine 3 trial changed only isTable from true to false, using the identical uploaded JPEG hash. One HTTP request succeeded in 6.149s with no retry or model call. Both responses contained identical 277-character ParsedText without decimal price tokens and identical 44 overlay regions, 25 price-bearing. Thus disabling table recognition did not restore source-text prices.","correction":"Retain the true default and strict source-text grounding. The explicit CLI/Python opt-out has separate cache identity but is not a missing-price fix. No overlay-only words were promoted, source offsets rewritten or further paid requests made. Any overlay-derived text capability still needs an accepted evidence-contract amendment.","regression":"257 socket-blocked Python tests pass with zero socket attempts, including default cache compatibility, setting isolation, both CLIs and pipeline-to-transport metadata. Offline replay of 14 saved suggestions produced identical grounded fields and zero price fields under either response; this is not fresh LLM or factual approval. All 27 baseline JSON hashes and original checkout status remain unchanged. Initial restored-venv service imports lacked optional FastAPI; frozen offline service dependencies restored the full test lane without weakening tests. An initial credential preflight used the empty template env and made no HTTP request; the existing prior-run env was then used without copying or disclosing credentials.","sources":["processing/src/peekaplate_processing/ocr_space.py","processing/src/peekaplate_processing/extract_menus.py","processing/src/peekaplate_processing/run_pipeline.py","processing/tests/test_ocr_space.py","processing/tests/test_input_modes.py","docs/processing-v3.md"]}
```

```json
{"id":"OBS-VIS02-PRIVATE-OVERLAY-PROTOTYPE-001","status":"open","area":"private-box-evidence-boundary","observation":"After the negative table-setting trial, the user explicitly approved separately identified OCR-box text for a private offline prototype, not standard review export. Overlay/model agreement can retain wrong readings, so it cannot be factual approval or justify replacing original source text.","correction":"Add a standalone create-only artifact with exact saved-region literals/coordinates/indices, transcript-local Unicode spans and input hashes. Check source/upload/image provenance and complete ordered numeric agreement. Keep every row unvalidated and abstain on geometry/name ambiguity, extra options and conflicts. Do not mutate production drafts, IDs, metadata, RES schemas or service bundles; public overlay-backed candidates remain deferred.","regression":"297 socket-blocked processing tests pass with zero attempts. Fail-first controls cover saved-format errors/whitespace lists, partly aligned extra readings and nonfinite retained data, plus provenance, Unicode, strict numeric grammar and immutability. Frozen saved replay retains all14 suggestions/44 regions:10 numeric-agreement rows cover18 visually checked price cells;4 abstain, including extra-option and conflicting-reading controls. All14 standard candidates/IDs/null prices and27 baseline JSON hashes remain unchanged. JavaScript code-point checks reconstruct46 region and19 price-part slices across real and synthetic artifacts. Numeric checks do not certify names, option roles or whole-menu accuracy. No provider call, push, deployment or task closure occurred.","sources":["processing/src/peekaplate_processing/overlay_review.py","processing/tests/test_overlay_review.py","processing/tests/test_overlay_saved_inputs.py","docs/processing-v3.md","docs/review-candidates.md"]}
```

```json
{"id":"OBS-VIS02-OVERLAY-COMPETING-TITLE-001","status":"resolved","area":"private-prototype-title-ambiguity","observation":"Independent correctness review of16911b7 verified that a competing title split across adjacent/wrapped boxes, or using casefold expansion in an inline occurrence, escaped the prototype's individual-region phrase check and could select one reading despite a conflicting occurrence.","correction":"Use normalized casefold semantics for negative phrase checks and bounded adjacent/wrapped region paths. These checks only invalidate ambiguity: positive recovery remains exact single-region matching and no synthesized text/coordinates/spans enter evidence. Exhausting8-region or10,000-neighbor bounds abstains. Production grounding and public contracts are unchanged.","regression":"New synthetic controls first reproduced4 false numeric-agreement subcases, then passed. Full frozen offline suite passes300 tests with zero socket attempts;43 prototype-focused tests pass. Positive distant-token and bounded-search controls are retained. The post-fix saved replay is identical to the prior private artifact (10 agreements/4 abstentions,18 price cells);27 baseline hashes and original checkout status remain unchanged. No provider/model call occurred.","sources":["processing/src/peekaplate_processing/overlay_review.py","processing/tests/test_overlay_saved_inputs.py","docs/processing-v3.md"]}
```

```json
{"id":"OBS-VIS02-OVERLAY-UNICODE-UNION-001","status":"resolved","area":"private-prototype-negative-title-matching","observation":"Re-review ofb019f31 verified that casefold-only negative matching lost original Unicode case-insensitive dotted-I matches. Thus the first duplicate-title fix could reopen a previously blocked competitor despite preserving German casefold expansion.","correction":"Retain the union of original case-insensitive and normalized casefold relations for direct negative checks and bounded run prefixes/completions. Positive title association remains exact normalized single-region matching. This restores earlier exclusions while adding only negative evidence; no transcript/evidence or public path changes.","regression":"Four new direct/split dotted-I subcases failed before correction; both directions, dotless-I controls and German expansion now pass. Prior numeric, Unicode-span, bounded-search and source-preservation controls are unchanged. No tests were weakened and no provider/model calls were made.","sources":["processing/src/peekaplate_processing/overlay_review.py","processing/tests/test_overlay_saved_inputs.py","docs/processing-v3.md"]}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-29T07:58:42.023Z","exitCode":1}
```

```json
{"id":"OBS-VIS02-BOX-PIPELINE-INTEGRATION-001","status":"resolved","area":"box-grounding-and-export","observation":"At7c961d8 graph-only recovery did not establish pipeline success: box records lacked pages, rejected valid fractional coordinates, bypassed canonical negative guards, admitted numeric components of wrapped titles, lost candidate links and changed the empty-field service wire shape. Provenance accepted invented records and private decisions mislabelled box-only support as text.","correction":"Require a unique canonical entry with no numeric evidence before fallback; exclude known competing title components. Attach authoritative pages and validate draft/evidence atomically. Strictly join finite exact records to cited ready saved OCR regions before save/export; preserve SourceSpan and shared TS schemas, deep-copy candidate-ID links into existing public segment metadata, omit empty fields and label private box support honestly. No private prototype artifact is exported.","regression":"New synthetic tests first reproduced assembly, conflict, numeric-name and disposition failures. Full discovery including unchanged optional-service fixtures passes324 tests with zero socket attempts. The eight original negative contrast cases now all abstain. Shared synthetic fixture and seven actual saved-response exports round-trip through unchanged TypeScript parsing. Exact provenance is not factual approval; consumer rendering/save-reload and human acceptance remain unverified. No fresh provider request, publication or deployment occurred.","sources":["processing/src/peekaplate_processing/menu_layout.py","processing/src/peekaplate_processing/workflow.py","processing/src/peekaplate_processing/run_pipeline.py","processing/src/peekaplate_processing/schemas.py","processing/src/peekaplate_processing/review_candidates.py","processing/src/peekaplate_processing/review_suggestions.py","processing/tests/test_box_grounding_safety.py","processing/tests/test_box_evidence.py","docs/review-candidates.md"]}
```

```json
{"id":"OBS-VIS02-PERCENTAGE-NONPRICE-001","status":"resolved","area":"canonical-unit-evidence","observation":"Expanded safety discovery failed on a synthetic8.50% value: canonical-text grounding accepted the numeric prefix before box fallback executed. Independent review confirmed this predates the box fix.","correction":"Recognize ASCII/fullwidth percentage symbols as nonprice units, including directly labelled and slash-propagated counts. Preserve the existing explicit-money boundary for separately labelled nonprice values; do not infer currency.","regression":"The failing full-suite case and added percentage controls pass in324-test discovery. Independent review passes18 further synthetic percentage, signed-neighbor, complete-option and unit cases. Existing money/count controls are unchanged.","sources":["processing/src/peekaplate_processing/menu_context.py","processing/tests/test_box_grounding_safety.py"]}
```

```json
{"id":"OBS-VIS02-BOX-FIXTURE-TOOLING-001","status":"resolved","area":"verification-tooling","observation":"Recorded lint failed because a generated synthetic JSON fixture used expanded arrays rather than repository formatting. A separate reviewer invocation under system Node18 could not load the installed TypeScript runner's styleText dependency; neither failure established an extraction defect.","correction":"Format only the new synthetic fixture with the repository formatter, review module summaries and refresh their fingerprints. Run workspace verification with the already available compatible Node24 toolchain rather than changing dependencies or weakening tests.","regression":"pnpm verify lint typecheck test context:check docs:check build passes. TEST_WORKERD=1 pnpm verify test passes228 TypeScript and56 script tests, with no skips. Context covers10 modules/10 handoffs and local links in46 Markdown files pass; builds include Worker dry-run only.","sources":["processing/tests/fixtures/review-candidates/box-evidence-candidates.json","packages/contracts/src/review-candidates.test.ts","docs/CONTEXT.md"]}
```

```json
{"id":"OBS-VIS02-LAYOUT-RECOVERY-REVIEW-001","status":"resolved","area":"source-entry-and-section-recovery","observation":"Fail-first and independent review found lost raw-Unicode competitor exclusions, source-present spaced trademark stripping, generic/currency/percentage headings hiding canonical numbers, and section views discarding crossing or wholly unclaimed same-row option cells. Initial saved comparison also exposed a lateral section label clearing an already supported price; passing the first full suite did not establish section-filter safety.","correction":"Retain the raw case-insensitive/casefold negative union; refuse trailing-marker replacement when canonical source has a marker after whitespace. Restrict section boundaries to known unique source/geometry headings, exclude generic monetary/unit labels, reject straddling regions and require an independent neighboring title to claim excluded row cells. Preserve valid full-entry grounding before applying a recovery view, and map approved cells to original saved indices. Source text, raw suggestions and public schemas stay unchanged.","regression":"Synthetic controls first reproduce each defect, then pass, including actual pipeline/save/export with repeated names in distinct sections. Final discovery passes381 tests with zero socket attempts. Seven saved-response exports round-trip through Python and unchanged TypeScript schemas; all prior asserted price rows remain unchanged. Quality gains are measured separately from export validity and are modest; most prices remain unknown. No paid provider call, deployment or publication occurred.","sources":["processing/src/peekaplate_processing/menu_layout.py","processing/src/peekaplate_processing/menu_context.py","processing/src/peekaplate_processing/workflow.py","processing/tests/test_layout_reconstruction.py","processing/tests/test_source_entry_recovery.py","docs/processing-v3.md"]}
```

```json
{"id":"OBS-VIS02-TARGETED-RECOVERY-BUDGET-001","status":"resolved","area":"explicit-provider-request-budget","observation":"A selected-page count does not bound paid transport attempts when the legacy OCR client internally retries. Failed-page recovery also must not silently reacquire the whole PDF, erase earlier failures or reuse old candidate links.","correction":"Add opt-in selective PDF acquisition and an explicit single-attempt OCR setting without changing ordinary defaults. Recovery validates source snapshot/hash/coverage and selected failed Engine3 pages before client construction, bypasses cache, enforces a small explicit cap, stops on first failure including429 and preserves unattempted pages/history in private create-only output. Model-only recovery separately preflights the exact selected-page batch plan and keeps unprocessed coverage incomplete without merging drafts.","regression":"Socket-blocked synthetic tests cover caps, exact source/coverage preflight, selection-only rendering/acquisition, cache bypass, one-attempt transport,429 stop, failed/unattempted manifest records, old-error preservation and model-budget rejection before invocation. Full381-test discovery passes with no socket attempts. Six independent write-mocked retry/budget controls pass. No recovery was invoked against a live provider; fresh reliability and hosted budgets remain unverified.","sources":["processing/src/peekaplate_processing/recover_pages.py","processing/src/peekaplate_processing/pdf.py","processing/src/peekaplate_processing/ocr_space.py","processing/src/peekaplate_processing/run_pipeline.py","processing/src/peekaplate_processing/vision.py","processing/tests/test_recover_pages.py","processing/tests/test_targeted_model_recovery.py","docs/processing-v3.md"]}
```

```json
{"kind":"deployment-followup","references":{"id":"OBS-20261027-CONTAINER-ELIGIBILITY"},"timestamp":"2026-10-27T20:25:05.885Z","status":"pending-external-activation","observation":"Actual deploy of main58838e1 uploaded a partial extraction Worker, then failed at /containers/me with HTTP401 requiring Workers Paid. workers.dev remains disabled and health/extract return404; settings readback returned provider500. Protected API run40577213391 awaits independent approval; existing API health200 at prior version.","next":"Owner activates planned Paid subscription, then retry the same Worker name and verify service configuration. Independently approve existing API run and verify its new aliases. Local integration can continue; do not enable real submissions before full acceptance.","sources":["backend/wrangler.extraction.jsonc","docs/menu-ingestion-infrastructure.md"]}
```

```json
{"id":"OBS-20261027-DOCKER-START","status":"resolved","area":"local-deployment","observation":"Wrangler could not launch the Docker engine; the desktop-linux named pipe was absent.","cause":"Docker Desktop daemon was stopped.","resolution":"Started the existing Docker Desktop installation; docker info returned29.8.2 and the image build/upload completed. No daemon reset or data/cache deletion.","sources":["processing/Dockerfile"]}
```

```json
{"id":"OBS-20261027-CONTAINER-SCHEDULER","status":"fixed-locally","area":"hosted-extraction-activation","observation":"After Paid entitlement succeeded, application creation failed VALIDATE_INPUT because this account cannot use default scheduling_policy.","cause":"Default was implicit, and the older Container helper does not support the provider-required durable_object policy.","resolution":"Use direct DurableObject startup, images.base, supported standard-1 size and native inactivity timeout. Keep service/source-grant checks unchanged. New configuration guard failed before the repair and passes afterward; lifecycle regressions cover readiness, concurrency and recovery. Hosted verification follows reviewed main release.","sources":["backend/wrangler.extraction.jsonc","backend/src/extraction-host.ts","backend/src/extraction-host.test.ts","scripts/menu-ingestion-infra.test.mjs"]}
```

```json
{"kind":"resolution","references":{"id":"OBS-20261027-CONTAINER-ELIGIBILITY"},"status":"resolved","evidence":"Paid entitlement succeeds and the existing extraction host is deployed. No subscription was purchased by the operator."}
```

```json
{"kind":"resolution","references":{"id":"OBS-20261027-CONTAINER-SCHEDULER"},"status":"resolved","evidence":"PR60 main7bbe0d3 deployed successfully under durable_object scheduling. Authenticated hosted Python health200, job/source denials and signed private source/hash checks passed."}
```

```json
{"id":"OBS-20261027-REMOTE-R2-PROOF","status":"resolved","observation":"A local test writer reported201 but the independently deployed source reader returned404.","cause":"The helper used unstable_dev local:true with experimental.forceLocal:true; its remote R2 flag did not establish a provider write.","resolution":"Changed helper to actual remote mode and repeated service/source and Queue/R2 tests. Hosted source read200, Python relay checks, real conditional-create race and cleanup/absence verification passed. Corrected the earlier R2 evidence claims and retained the failed run separately outside the repo.","sources":["docs/menu-ingestion-infrastructure.md","docs/operations.md"]}
```

## ERR-20261028-MAIN-DEVELOP-TYPES

The first combined `pnpm verify typecheck` failed after importing main's Worker
runtime declarations into develop: `TextDecoderConstructorOptions` required an
explicit `ignoreBOM`, and Node's `fileURLToPath` rejected a Worker-global URL in
the retrieval runtime test. This was a branch-integration type mismatch, not a
failed hosted request or database change.

Preserved the existing decoder behavior with `ignoreBOM: false` and imported
Node's URL explicitly in the Node test, matching the existing dish integration
fix. The same typecheck then passed. Full retrieval/workerd and repository
regression results belong to the sync PR. Do not suppress strict types or drop
develop's retrieval implementation to make a release merge compile.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-10-28T18:20:27.547Z","exitCode":2}
```json
{"id":"OBS-20261022-VIS03-ASSET-001","status":"observation","area":"local-processing-verification","observation":"The local Windows session cannot satisfy three pre-existing processing assertions that compare st_mode against the POSIX private mode 0o600: test_evaluation.test_private_output_preserves_existing_result, test_ingestion.test_private_report_cli_returns_incomplete_exit_code and test_ocr_space.test_valid_engine3_cache_avoids_another_request_even_without_key. NTFS does not store POSIX permission bits, so the comparison cannot hold locally; the same assertions pass in the Linux CI job. The failures exist on the untouched base commit and are not caused by this change.","prevention":"Run the processing suite in the hosted CI job for the authoritative result and treat the local Windows mode assertions as a known platform limit. Do not weaken the shared private-output assertions to satisfy a Windows-only run.","followup":"Confirm the three assertions pass in the hosted CI job before marking the pull request ready.","sources":["processing/tests/test_evaluation.py","processing/tests/test_ingestion.py","processing/tests/test_ocr_space.py"]}
```

```json
{"id":"OBS-20261022-VIS03-HARNESS-001","status":"resolved","area":"visual-asset-verification","observation":"The first harness implementation fetched every layer twice (once to decode and once to display), never initialized the parallax offsets before the first pointer move, and left the fallback image empty when the manifest itself failed to load.","prevention":"Decode and display each layer with a single image element, hold pointer state in one place that the transform reads, and load the fallback independently of the manifest so a manifest failure still shows the approved photo.","regression":"The harness was exercised in Chromium at a 390x844 viewport with device pixel ratio 3. Layers loaded, the fallback stayed visible, pointer and arrow-key movement stayed within 3 degrees, Home reset the movement, reduced motion applied no transform, a deleted layer produced layer_load_failed with the photo still visible, a missing manifest produced one retry, a missing fallback produced fallback_load_failed, and unsupported 3D CSS produced css_3d_unsupported.","limit":"Chromium device emulation is not a phone measurement. p75 startup, p95 frame time and assistive-technology checks remain manual gates.","sources":["processing/src/peekaplate_processing/harness.py","docs/asset-delivery.md"]}
```

```json
{"id":"OBS-20261022-VIS03-ASSET-002","status":"observation","area":"visual-asset-verification","observation":"A failed preparation left the newly created output root on disk after the temporary bundle directory was cleaned, so a rejected run left an empty directory behind instead of no output root at all.","prevention":"Record whether the output root existed before preparation and remove it again when the run fails and the caller did not supply an existing root.","regression":"The asset and spatial tests assert that a rejected corrupt source, an exceeded budget, blank capture evidence and a future capture date all leave no output root behind, and the create-only tests assert that an existing bundle manifest is byte-identical after a refused second run.","sources":["processing/src/peekaplate_processing/assets.py","processing/src/peekaplate_processing/spatial.py","processing/tests/test_assets.py","processing/tests/test_spatial.py"]}
```

```json
{"id":"OBS-20261022-VIS03-ASSET-003","status":"resolved","area":"visual-asset-verification","references":["OBS-20261022-VIS03-ASSET-002"],"observation":"Independent review found that the spatial fallback reader applied the 100,000-byte manifest bound to the T0 detail JPEG instead of the 12 MB image bound, so any realistic 1280px photo would have been rejected as an invalid T0 manifest. Synthetic fixtures masked it because flat geometry compresses below the manifest limit.","prevention":"Bound JSON manifests and image payloads separately. Read the fallback and layer images through the image bound, and require the T0 variant path to be a bare filename before joining it to the bundle directory.","regression":"test_spatial.test_fallback_larger_than_manifest_limit_is_accepted writes a detail variant above 100,000 bytes and asserts it is accepted and copied byte-identically; test_spatial.test_detail_path_traversal_is_rejected asserts a manifest pointing outside the bundle is refused. Both fail against the pre-fix code.","sources":["processing/src/peekaplate_processing/spatial.py","processing/tests/test_spatial.py"]}
```

```json
{"id":"OBS-20261022-VIS03-HARNESS-002","status":"resolved","area":"visual-asset-verification","observation":"Independent review found three harness defects: layers were appended in decode-completion order with no z-index, so a slower opaque background painted over the foreground layers; keyboard input changed rotation without moving the layers; and a later pointer move discarded the keyboard offset instead of combining with it.","prevention":"Derive paint order from layer depth rather than load order, and derive layer parallax from the combined rotation so pointer and keyboard both contribute and remain clamped to the manifest limits.","regression":"With background.png delayed by 1.2 s the DOM order becomes subject, accent, background while z-index stays 1, 401, 701, and the foreground pixels remain painted. Four ArrowRight presses move the subject layer 2.13 px at 2 degrees, a pointer move to the stage centre keeps that 2 degree offset, 30 presses clamp at 3 degrees, and Home resets to 0.","sources":["processing/src/peekaplate_processing/harness.py","docs/asset-delivery.md"]}
```

```json
{"id":"ERR-20261024-VIS03-001","status":"resolved","area":"spatial-asset-provenance","observation":"QA reproduced two spatial defects. D1: the asset id hashed only layer bytes, motion limits and recipe version, so changing a layer depth or name kept the same id and collided on the create-only directory; three different manifests produced the same synthetic id t1_3dc672d50cc06e4178260637a0b3c3b2. D2: the spatial manifest validated mandatory capture_evidence and rights_confirmed but persisted neither, unlike the T0 manifest. Separately, Windows-only Python tests assert 0o600 while os.chmod returns 0o666 on this NTFS volume; those tests belong to the stacked OCR change and remain unmodified.","cause":"The spatial id preimage omitted layer name and depth even though both affect the delivered path and paint order, and SpatialManifest lacked fields for the validated provenance.","prevention":"Address a spatial bundle by the T0 id, every layer name, depth and SHA-256, the motion limits and the recipe version, and persist capture_evidence and rights_confirmed in the spatial manifest. Treat POSIX permission assertions as non-portable on NTFS.","regression":"test_asset_id_tracks_layer_names_and_depths and test_manifest_records_capture_evidence_and_rights failed before the fix and pass after it; the spatial test module passes 10 tests.","sources":["processing/src/peekaplate_processing/spatial.py","processing/src/peekaplate_processing/schemas.py","processing/tests/test_spatial.py"]}
```

```json
{"id":"ERR-20261025-VIS03-002","status":"resolved","area":"spatial-asset-review-and-rebase","references":["OBS-20261022-VIS03-ASSET-001","ERR-20261024-VIS03-001"],"observation":"Rebasing S3-VIS-03 onto merged develop (5c0cb3f, after #23 and #24) removed the older stacked OCR commit and exposed that sources.check_size had been inlined into sources.read_file. Independently, PR review reproduced four P2 issues: (1) read_detail_bytes checked fallback SHA-256 without decoding the JPEG or verifying its dimensions; (2) harness.py clamped only the rendered rotation while keyboard.yaw and keyboard.pitch accumulated unbounded saturation; (3) read_bounded called Path.read_bytes() before applying MAX_MANIFEST_BYTES; and (4) spatial total_asset_bytes excluded the delivered harness.html and spatial-manifest.json overhead.","cause":"Fallback validation stopped at hash comparison, keyboard state was updated before clamping against the combined limits, manifest reads used unbounded read_bytes(), and budget accounting summed only image files.","prevention":"Decode fallback.jpg with Pillow and verify opaque JPEG format plus exact detail dimensions; clamp stored keyboard offsets against the combined pointer+keyboard limits on every keydown; read manifests with source.read(MAX_MANIFEST_BYTES + 1); and converge total_asset_bytes over layers, fallback, harness.html and spatial-manifest.json before checking budget_bytes.","regression":"All 109 Python tests (including 6 T0 and 14 spatial tests) pass on Windows after the rebase and fixes, covering corrupt/dimension-mismatched fallbacks with matching hashes, immediate keyboard reversal after 40-step saturation, bounded 100,001-byte manifest reads, and exact image-only vs delivered-bundle budget boundaries.","sources":["processing/src/peekaplate_processing/assets.py","processing/src/peekaplate_processing/spatial.py","processing/src/peekaplate_processing/harness.py","processing/tests/test_spatial.py"]}
```

```json
{"id":"ERR-20261025-VIS03-003","status":"resolved","area":"spatial-harness-review-fixes","references":["OBS-20261022-VIS03-HARNESS-002","ERR-20261025-VIS03-002"],"observation":"Follow-up PR review on 388f66d reproduced three viewer issues and one regression-test gap: (1) <img id=\"fallback\"> omitted a static src attribute, leaving naturalWidth=0 when JavaScript was disabled; (2) moving the pointer after saturating keyboard.yaw left excess keyboard offset until two reverse presses; (3) Math.round(layer.depth * 1000) + 1 gave z-index 1 to both 0 and 0.0001, allowing a delayed background to paint over the foreground; and (4) the Node harness test supplied window.CSS without globalThis.CSS, hitting the fallback catch before layers loaded.","cause":"The static img relied on script assignment, pointer updates did not reconcile stored keyboard offsets against combined limits, z-index rounded continuous depth values instead of ranking sorted layers, and the test environment lacked a bare CSS global.","prevention":"Include src=\"./fallback.jpg\" in static markup, reconcile keyboard.yaw and keyboard.pitch on both pointermove and render, assign 1..N z-index ranks from stable (depth, index) ordering, and expose globalThis.CSS in Node harness tests while asserting layersLoaded, spatialVisible, layer parallax and delayed close-depth z-index order.","regression":"All 110 Python tests (6 T0, 15 spatial, 89 OCR/workflow) and local Chromium checks pass, including JavaScript-disabled fallback rendering, Home -> 40x ArrowRight -> pointer right edge -> 1x ArrowLeft -> 2.5deg, and delayed background with depths 0 / 0.0001 / 0.0002.","sources":["processing/src/peekaplate_processing/harness.py","processing/tests/test_spatial.py"]}
```
<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-30T06:15:32.706Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"lint","timestamp":"2026-10-30T06:15:32.706Z"},"status":"environment-limited","cause":"The verification runner stopped before Biome because pnpm attempted to register the newly expanded eight-workspace checkout with a Windows project symlink that the Codex sandbox rejected with EPERM.","evidence":"The same pinned Biome executable was invoked directly against the merged tree and checked 102 files with no fixes required. Direct context refresh/check, documentation-link validation and git diff --check also passed.","limit":"The merged TypeScript and Vitest suites were not rerun in this sandbox because the current checkout cannot link the new workspace dependencies. Hosted Linux CI remains required after push."}
```

```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-29T14:41:51.693Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-02T12:28:12.431Z","exitCode":1}
{"kind":"automatic-check-observation","check":"docs:check","timestamp":"2026-10-30T22:29:37.257Z","exitCode":1}
```

## RES-02 October 31 local reconciliation checks

Initial context refresh rejected an overlong merged database summary; the summary was shortened while retaining both publication and canonical observation boundaries. A frozen dependency install stopped at pnpm project-registry symlink creation with Windows EPERM before tests ran; no application failure was established.

The project-local store avoided the registry-link step, but dependency linking still failed with EPERM. Direct script checks passed 54/57: the preview symlink fixture was denied, the database-launcher test could not resolve uninstalled Vitest, and the real pnpm invocation retried the denied registry link. Direct pinned Biome, context validation and documentation-link checks passed. Full TypeScript/application/database/browser verification is deferred to Linux CI; no tests or runtime protections were weakened.

## RES-02 public-menu integration response typing

At head 7299603, Linux CI run 41232592080 passed database and browser checks but typecheck reported TS18046 on approval, publication and public-menu response JSON in the public-menu integration case. The shared runtime declarations type Response.json() as unknown. Parse those three responses with MenuApprovalSchema, MenuPublicationSchema and PublicMenuResponseSchema, matching the existing command integration tests; keep real JWT, publication and withdrawal assertions. Scoped Biome, context/docs and whitespace checks pass locally. Exact-head Linux quality and database checks must verify the correction; no application contract changed.

## RES-02 November 1 context reconciliation

An initial merged backend summary exceeded the context validator's existing 1,000-character limit. The backend/database summaries were shortened while retaining develop's retrieval, extraction, canonical observation and new diner fixture/search boundaries. All develop nodes and their listed paths were preserved. The existing context validator, lint, typecheck, unit/script tests, builds and documentation checks subsequently passed; the real disposable PostgreSQL/workerd suite also passed. This supersedes the earlier local-install limitation for this reconciled tree and does not establish hosted publication acceptance.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-30T21:02:44.553Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-02T12:30:37.551Z","exitCode":2}
{"kind":"automatic-check-observation","check":"docs:check","timestamp":"2026-10-30T22:29:52.505Z","exitCode":1}

{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-01T08:27:17.219Z","exitCode":2}
```

```json
{"kind":"resolution","references":{"check":"typecheck","timestamp":"2026-11-01T08:27:17.219Z"},"status":"resolved","evidence":"MenuAuthority made trafficClass optional with server-side live default; all workspace packages passed typecheck and pnpm check."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-02T12:32:43.882Z","exitCode":2}
{"kind":"automatic-check-observation","check":"docs:check","timestamp":"2026-10-30T22:30:16.255Z","exitCode":1}
```

## ERR-20261031-CONSUMER-SANDBOX-PNPM

Automatic check runner `docs:check` invoked via `scripts/verify.mjs` recorded exit code 1 due to sandbox filesystem isolation restricting reading the user-level pnpm preference directory (`/Users/teeyanshshukla/Library/Preferences/pnpm/config.yaml`). Direct invocation via `node scripts/check-docs.mjs` confirmed all 44 documentation files checked with 0 broken links.

```json
{"kind":"resolution","references":{"id":"ERR-20261031-CONSUMER-SANDBOX-PNPM"},"status":"resolved","evidence":"Direct verification via node scripts/check-docs.mjs confirmed passing on 44 markdown files."}
```

```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-01T20:41:29.007Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"lint","timestamp":"2026-11-01T20:41:29.007Z"},"status":"resolved","evidence":"Formatted new unit tests in backend/src/index.test.ts and packages/contracts/src/index.test.ts with biome."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-02T12:43:21.030Z","exitCode":1}
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-01T20:43:37.549Z","exitCode":2}
```

```json
{"kind":"resolution","references":{"check":"typecheck","timestamp":"2026-11-01T20:43:37.549Z"},"status":"resolved","evidence":"Aligned ObservationIngestServices.now with exactOptionalPropertyTypes and spread into ingest call; typecheck passed."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-02T12:44:38.329Z","exitCode":1}
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-01T20:49:13.351Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"test:e2e","timestamp":"2026-11-01T20:49:13.351Z"},"status":"resolved","evidence":"Installed Playwright Chromium headless shell locally; pnpm verify test:e2e passed all 13 tests."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-02T12:56:41.943Z","exitCode":1}
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-01T21:42:36.464Z","exitCode":1}
```

```json
{"id":"ERR-20261030-MAIN-OWNER-REPORT-LOCATION","status":"pending-verification","area":"main-ci","cause":"An unused owner-report schema was committed outside packages/contracts/src on main; Biome rejects its formatting while exports and TypeScript exclude it.","resolution":"Remove only the misplaced root-level draft. Keep the reviewed owner-report implementation on its separate develop-based branch.","regression":"Before deletion, pnpm exec biome check packages/contracts/owner-report.ts reproduced the formatting failure. Full local and PR checks follow the deletion.","sources":["packages/contracts/package.json","packages/contracts/tsconfig.json","https://github.com/vivienk/peekaplate/actions/runs/41111328548"]}
```

```json
{"kind":"resolution","references":{"id":"ERR-20261030-MAIN-OWNER-REPORT-LOCATION"},"status":"resolved","evidence":"After deleting the unused draft, pnpm verify lint typecheck test build context:check docs:check passed in 20.143s: 69 Vitest tests and 57 script tests. Public exports, TypeScript source, runtime, migrations and deployment configuration are unchanged. Applicable GitHub PR checks remain a separate merge gate.","prevention":"Add reviewed shared contracts under packages/contracts/src and export them from src/index.ts through a PR into develop; verify formatting and contracts before promotion."}
```

## OBS-20261031-OBSERVATION-RELEASE-REHEARSAL

The first operator-only rehearsal could not identify its disposable container
using Docker's publish filter. A second attempt reused a second database in
the same cluster and collided with an existing export role: PostgreSQL roles
are cluster-wide. The corrected rehearsal used its own named disposable
container, then passed the exact four-migration upgrade, retry, preservation
and rollback-only runtime checks in 6.453 seconds. No shared database was
affected. Keep cluster-scoped role migrations in isolated rehearsal instances.
The local engine was initially stopped; starting the existing Desktop install
restored it without resetting or pruning data. `pnpm verify test:db` then passed.

## OBS-20261031-HOSTED-RUNTIME-ROLE-PROBE

The hosted metadata audit and both forward migrations passed, but a subsequent
rollback-only SQL Editor probe returned SQLSTATE 42501 when attempting
`SET LOCAL ROLE peekaplate_runtime`. Managed `postgres` is not an unrestricted
superuser. Use the real restricted runtime/Hyperdrive connection for behavioral
checks; do not expand editor role membership to bypass this boundary. Hosted
write acceptance remains unverified; the subsequent real read-only Hyperdrive
check passed without changing role membership. operations.md records the limit.

## OBS-20261031-CONTEXT-SUMMARY-BOUND

The initial release context update exceeded the existing bounded-summary limit. Context refresh/check failed before publication. The summary was rewritten within the schema limit rather than weakening validation; rerun context refresh/check and docs checks before committing. Retain existing error history byte-for-byte when appending new records.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-01T21:11:41.330Z","exitCode":1}
```

## RES-02 November 1 hosted configuration and interrupted acceptance

The first new staging signing JWK included `key_ops`, which the reviewed strict
configuration parser deliberately rejects. JWKS returned 503 without exposing
private key material. The operator generated the allowed EC/P-256/ES256 fields,
validated them with the same `menuJwks` implementation before upload, and the
hosted public-only JWKS returned 200. No backend validation was weakened and no
private key value was saved in Git or operator files.

The first authenticated acceptance run completed approval/publication and retry
checks, then its client aborted a public read after 20 seconds. An independent
read returned 200 in 747 ms. A resumed test used the original command IDs and
finished the bundle/hash/token, withdrawal and revoked-owner checks. Hosted
readback remained exactly three events, three command receipts and three outbox
rows. The original timeout is retained in the acceptance evidence; its cause is
not established and the completed functional checks do not certify latency/load.

## PR31 November 1 shared-contract reconciliation

The first direct Biome check caught a duplicate closing statement while joining
the two contract-test tails. Removed only that duplicated closure and retained
both branches' assertions. The corrected focused run passed 191 tests; full
verification passed 467 unit tests and 58 script tests, and the real migrated
PostgreSQL run passed 189 SQL assertions plus 40 integration tests, including
the new actual-producer/consumer retry and publication-conflict case. This was
an intermediate merge error caught before commit, not a deployed regression.

## PR31 November 2 collaborator smoke query

An additional authenticated team-read probe omitted the required `from`/`until`
window and correctly received 400. The probe was corrected to use the existing
bounded query contract; events and summary then both returned 200. No product
code, permissions or credentials changed. Reuse the shared query schema or a
known valid reporting window when checking authenticated read availability.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-02T07:27:05.785Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-02T13:06:00.751Z","exitCode":1}
```

```json
{"kind":"resolution","references":[{"check":"lint","timestamp":"2026-10-29T14:41:51.693Z"},{"check":"typecheck","timestamp":"2026-11-02T12:30:37.551Z"},{"check":"typecheck","timestamp":"2026-11-02T12:32:43.882Z"},{"check":"test:e2e","timestamp":"2026-11-02T12:44:38.329Z"},{"check":"test:e2e","timestamp":"2026-11-02T12:56:41.943Z"}],"status":"resolved","cause":"PR #69 review-fix iterations: unchecked indexed access in a new unit test failed typecheck, and new e2e locators matched dishes in categories that are now correctly hidden, plus an allergen label failed contrast once the detail CSS applied.","prevention":"Guard indexed access in tests and scope e2e locators to the visible category.","regression":"pnpm check and pnpm verify test:e2e pass after the fixes."}
```

```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-02T07:28:30.719Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-02T07:30:19.504Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-02T07:30:55.676Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-02T07:38:48.270Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-02T07:39:48.686Z","exitCode":1}
```

## November 2 typed-fact integration verification

The initial real-database regression proved the missing behavior: all nine
accepted observations produced index rows but no typed facts. The follow-up
writes index/event/detail in one transaction and fills historical accepted rows
under the same identity lock. Unrelated detail uniqueness failures now retry;
they cannot be hidden by the former generic unique-violation duplicate fallback.

Intermediate checks caught an internal legacy venue alias entering a strict
schema, Node/Worker URL type mismatches in a test, and a browser-test poll shorter
than local Queue batching. The alias is excluded at the fact boundary, fixture
paths use Node file paths, and bounded polling allows the actual Queue delivery.
The corrected real database/browser run passed 189 SQL assertions and 46 tests.
Shell quoting and two guessed test paths also failed during inspection; use
discovered paths and file-backed patches rather than nested shell interpolation.
These were local intermediate failures, not changes deployed to staging.

The documentation helper initially used Windows' default encoding and then an
incomplete context-handoff shape. The affected documents were restored from
their exact Git bytes, reapplied with UTF-8, and the handoff gained its required
module IDs. Context freshness and local documentation checks passed afterward.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-02T07:44:24.918Z","exitCode":1}
```

The subsequent context refresh/check passed after restoring required handoff
module IDs. Independent review also found a browser-launch failure could leave
the transport test's HTTP server open. Launch now occurs inside its cleanup
guard; the final database/browser regression passed all 46 tests in 44.147
seconds including lint, type and documentation checks.

Security-report finalization initially rejected invalid surface IDs/missing
labels. The same pinned scan was resumed with valid labelled surfaces, sealed
and read back successfully; no source-code or provider change was needed.
Validate the saved draft result before calling its finalization operation.

## November 2 hosted menu-token self-fetch

The first genuine Brave test loaded the published synthetic menu and exact-hash
bundle but received 503 at observation acceptance. Both source/DLQ remained
empty and paused; no event was falsely accepted. A bounded synthetic Worker
confirmed Cloudflare 1042 when fetching its own public route. Own-token
verification had fetched this API's own JWKS, unlike the separate JWKS server
used by the existing local tests.

The regression first failed with MenuTokenUnavailableError when self-fetch was
blocked, then passed using the configured public JWK locally, including denial
of wrong-audience and forged-signature tokens. Signature and claim checks stay
enabled; no broad fetch compatibility flag, new credentials or public debug
route is added. Fresh hosted acceptance must pass after the reviewed fix deploys.
Reference: https://developers.cloudflare.com/workers/observability/errors/

## November 2 hosted follow-up and interrupted verifier

The reviewed own-token fix deployed as main c6a47bd. Genuine Brave acceptance
now passes; the previous 503/self-fetch1042 failure is resolved within this
synthetic hosted scope. Six hosted checks verify typed facts/backfill, original
archive integrity, retries/conflicts and tenant/test exclusion.

A desktop freeze stopped the verifier after five saved PASS results, before
its cleanup/final readback completed. The source Queue was explicitly paused,
then a read-only continuation checked the same event IDs, archive metadata and
empty/paused Queues. No events were resubmitted. Preserve intermediate evidence
and verify provider state after client failure; a process finally block cannot
guarantee cleanup after its host exits. A nested PowerShell process query also
expanded dollar variables incorrectly; it was stopped and replaced with a
file-backed command. Keep shell scripts with variables out of nested strings.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-02T18:14:48.185Z","exitCode":1}
```

The final evidence JSON initially used Windows CRLF rather than the repository
formatter output. Formatting that single file fixed the lint failure; the
subsequent lint, context and documentation checks all passed.

The database context summary exceeded its 1,000-character limit during the
final handoff edit. It was shortened without dropping tenant/privacy boundaries;
context refresh passed. Hosted cleanup then restored viewer access, withdrew
the synthetic publication, ended its session and removed its temporary host.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-02T23:24:30.741Z","exitCode":1}
```

PR88 reconciliation resolution: the appended allergen note exceeded the diner
node's 1000-character summary limit. Moved the note to the bounded handoff,
preserving the current develop graph. `pnpm context:refresh` and `pnpm check`
pass. Keep node summaries within the existing limit when resolving conflicts.
## RES-02 November 1 context reconciliation

An initial merged backend summary exceeded the context validator's existing 1,000-character limit. The backend/database summaries were shortened while retaining develop's retrieval, extraction, canonical observation and new diner fixture/search boundaries. All develop nodes and their listed paths were preserved. The existing context validator, lint, typecheck, unit/script tests, builds and documentation checks subsequently passed; the real disposable PostgreSQL/workerd suite also passed. This supersedes the earlier local-install limitation for this reconciled tree and does not establish hosted publication acceptance.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-26T19:27:42.930Z","exitCode":1}
```

{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-30T19:38:40.134Z","exitCode":1}
```

## 2026-10-30 — AI-01 develop-sync verification environment limit

`pnpm verify context:check docs:check` could not start the checks in the fresh
Windows agent worktree: pnpm's automatic dependency installation failed with
EPERM while registering the project through a store symlink. No application
test failed in this attempt. Direct `node scripts/context.mjs check` and
`node scripts/check-docs.mjs` passed after context refresh; they do not replace
the complete CI run. Run frozen installation and `pnpm check` in a capable
environment, then verify the exact pushed merge revision in GitHub CI.

<!-- automatic observation; not root cause -->
```json

## 2026-10-31 — AI-01 reconciliation verification limits

The shell could not locate the repository-requested RTK wrapper; native commands were used. An initial context refresh was invoked from the workspace parent instead of the repository and did not run. The reconciled backend summary then exceeded the context length bound and was shortened without removing the AI integration boundary. Frozen dependency installation remains blocked by Windows symlink EPERM, before tests could start. Direct checks and CI must be reported separately; no protection or test was disabled.

Focused verification then reused the existing pinned Vitest 4.1.11/Zod 4.6.7 installation with explicit aliases to this worktree's source. Its first attempt failed before collection because the sandbox temporary-directory rename was denied. Redirecting TEMP/TMP into a disposable workspace folder allowed both AI suites to run: 25 tests passed. Focused TypeScript checking and the pinned Biome check also passed. These explicit-source checks are not a frozen installation or a full workspace/hosted test run.

## 2026-10-31 — Offline AI evaluation verification boundary

The existing verification-runner test that invokes real pnpm failed before its
check because automatic installation again hit the Windows store-symlink EPERM.
The other seven runner tests passed. This is the previously recorded environment
limit, not an AI case failure; do not disable the test. The source-pinned Vitest
run passed all 46 AI tests, including 21 new synthetic development evaluation
cases, and the focused strict TypeScript check passed. Full frozen installation,
the standard evaluation command and workspace checks require a capable runner.

PR #82 Linux CI then exposed a missing direct test dependency: the evaluation
imports ZodError, but backend did not declare zod. The explicit-source local
alias masked that package-resolution defect. Declare the existing pinned
zod 4.6.7 as a backend development dependency and update its lockfile importer.
The failed Linux typecheck is the reproducer; rerun frozen-install CI before
claiming resolution. Focused alias-based checks do not verify dependency wiring.

## 2026-11-03 — AI report input verification

The new report-input suite initially failed collection because its implementation
did not yet exist. After implementation, 20 report-input cases passed alongside
46 existing AI cases using the source-pinned local configuration. Focused strict
TypeScript also passed. A Biome invocation from the parent workspace encountered
nested root configuration; running from this repository corrected the invocation.
Frozen dependency installation still fails at pnpm store project symlink creation
with EPERM, matching the earlier Windows limitation. Full workspace and hosted
integration remain unverified in this environment; source aliases do not verify
frozen dependency wiring.


<!-- automatic observation; not root cause -->
```json
<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-31T21:38:10.001Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"lint","timestamp":"2026-10-31T21:38:10.001Z"},"status":"resolved","cause":"The new scripts/console-preview-demos.test.mjs was not run through the Biome formatter before pnpm check (one over-long line).","prevention":"Run pnpm format (or biome check --write) on new files before pnpm check.","regression":"Formatted the file; pnpm check passes."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-31T15:15:48.512Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"context:check","timestamp":"2026-10-31T15:15:48.512Z"},"status":"resolved","cause":"S3-DIN-02.2 changed tests/e2e/save.spec.ts, which the diner context node lists, without refreshing the node; the first rewrite of the diner summary then exceeded the 1000-character limit, so context:refresh rejected it.","prevention":"Run the full pnpm check (not only lint/typecheck/test) before pushing, and keep node summaries under 1000 characters.","regression":"Condensed the diner summary to 850 characters, added the DIN-02.2 files to the node and refreshed fingerprints; pnpm context:check reports the context valid and fresh."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-10-31T21:38:51.084Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"context:check","timestamp":"2026-10-31T21:38:51.084Z"},"status":"resolved","cause":"Formatting scripts/console-preview-demos.test.mjs after the context refresh changed a source listed in the delivery node, so its fingerprint was stale.","prevention":"Format first, then pnpm context:refresh, then pnpm check.","regression":"pnpm context:refresh followed by pnpm check passes."}
```

## November 4 Bundle context reconciliation

The develop merge conflicted only in the context handoff list. Preserve the
new tracking handoff and Bundle correction; retire the superseded pre-merge
PR43 handoff to retain the ten-entry bound. Context refresh/check and direct
documentation checks pass. A first refresh failed at eleven handoffs.
`pnpm verify context:check docs:check` could not start because the Windows
sandbox denied pnpm's project-store symlink. Source-pinned contract tests
initially hit a temporary-directory rename denial; using a writable workspace
TEMP/TMP passed all 58 cases. Biome does not process Markdown, so it is not
Markdown validation. A first direct context invocation used the parent working
directory; rerunning in the repository corrected that command-path mistake.
Full frozen-install workspace validation remains delegated to Linux CI.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-02T22:42:55.035Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"context:check","timestamp":"2026-11-02T22:42:55.035Z"},"status":"resolved","cause":"While merging develop into S3-DIN-02.2 after #68 merged, the combined diner summary came to 1140 characters, so the resolution script stopped before writing docs/CONTEXT.md, and the file was staged with its conflict markers still in it; pnpm check then failed context:check.","prevention":"Check that a conflicted file has no markers left and that the resolution script succeeded before staging it, and keep node summaries under 1000 characters.","regression":"Rewrote the diner summary to 987 characters without dropping any module facts, added the DIN-02.2 files, refreshed fingerprints; no conflict markers remain and pnpm check passes."}
```

## 2026-11-04 — AI stack reconciliation verification

Frozen installation in the Windows agent worktree failed before checks with
EPERM while pnpm registered its project symlink. A workspace-local store gave
the same result. Source-pinned Vitest, focused strict TypeScript and Biome,
plus direct context/docs checks passed. Full workspace, database and browser
checks require the pushed revision's Linux CI. RTK was unavailable.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-03T15:55:44.603Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-04T21:06:43.047Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-03T15:57:21.681Z","exitCode":2}
```

## November 3 PR45 menu-ingestion merge reconciliation

Merging `develop` into `feat/s3-vis-01-menu-ingestion` produced lint and typecheck observations:
1. `biome check` flagged import ordering and trailing formatting in `backend/src/index.test.ts` and `packages/contracts/src/index.test.ts`. Fixed via `biome check --write .`.
2. `tsc` flagged missing observation/public-menu handlers in `Dependencies` in `backend/src/index.ts` (`verifyMenu`, `consumeObservationRateLimit`, `enqueueObservation`, `now`, `readPublicMenu`, `issuePublicMenu`, `readMenuJwks`) that were temporarily dropped during merge conflict resolution. Restored the canonical `Dependencies` interface.
Full verification suite passed: all 33 Vitest suites (577 tests), 64 script tests, `tsc` across all 7 packages, Biome checks, context graph validation, and real PostgreSQL pgTAP + DB integration tests (60 assertions).

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-04T19:53:00.867Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-04T19:58:00.859Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-05T05:00:23.874Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-05T05:06:38.092Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-05T05:07:42.043Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-05T05:33:29.149Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-05T05:42:39.767Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-05T13:29:45.452Z","exitCode":1}
```

## November 5 R2 diagnostic persistence & retry safety fix

Fixed R2 diagnostic-write failure swallowing during unsupported-source job processing:
- Cause: In `backend/src/ingestion/orchestrator.ts`, failure diagnostic persistence in R2 was wrapped in `catch { resultStorageKey = null; }`, swallowing infrastructure errors and marking unsupported-source jobs as terminally failed without diagnostic records, causing premature queue message ACKs.
- Prevention: Propagate R2 persistence failures as `IngestionError('report_storage_failed')`, abort terminal failure transitions, requeue the job with lease cleanly released (`terminal: false`), and retry the queue message until diagnostic persistence succeeds.
- Regression: Added focused regression suite in `backend/src/ingestion/orchestrator.test.ts` (Test A, Test B, Test C, Test D) and database integration test in `backend/src/ingestion/ingestion.integration.ts`. All 17 orchestrator tests and 41 vitest suites (708 tests) pass.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-05T18:25:08.608Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-05T18:26:00.808Z","exitCode":1}
```

## November 5 grounding-budget harness correction

The offline Windows suite repeatedly timed out in the five-second child-process
guard because that guard also included workflow/dependency imports. An isolated
probe measured imports at 3.664 seconds and grounding at 0.008 seconds. The test
now starts its timer inside the child after imports, retaining the unchanged
five-second Windows / 3.5-second other-platform grounding assertions and a
30-second startup/hang watchdog. Product extraction code and budgets are unchanged.
The four focused budget tests pass, followed by all 434 offline Python tests
with the socket guard and no external provider calls. Keep dependency startup
cost separate from algorithm-runtime assertions; neither establishes hosted latency.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-05T20:18:04.489Z","exitCode":1}
```


## November 5 deterministic Undo regression clock

The browser suite observed an empty toast at the nominal 4.9-second assertion
because page.clock.install still lets wall time advance between manual runFor
steps. The test now pauses the clock before mounting its fixture, then advances
only the existing 2000/2900/200-ms steps. Toast assertions, expiry deadlines and
product code are unchanged. All 12 focused Save browser tests pass; retain the
original failure observation above rather than treating a rerun as its diagnosis.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-05T22:28:30.144Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-05T23:56:16.390Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-06T02:49:02.888Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-06T02:49:39.709Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-06T08:18:01.285Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-06T16:23:21.522Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-06T11:38:32.645Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-06T16:25:08.929Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-06T11:38:52.513Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-06T16:29:32.539Z","exitCode":1}
```

## November 6 owner-report route verification

The initial owner-report request returned 503 because its query referenced
`menu_dish` and `dish_saved`, and joined opening activity through columns absent
from the applied fact-view schema. The query now joins tenant-scoped
`dish_current` and `owner_opening_activity_v1` and derives direct saves from
`owner_observation_v1`; the multi-tenant integration test covers owner, editor,
and cross-tenant access. After installing the missing local Playwright system
libraries, `pnpm verify test:db` passed all 73 tests and pgTAP assertions.
Backend typecheck and Biome checks pass.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-06T11:39:56.081Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-06T11:40:53.389Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-06T12:31:49.201Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-06T12:32:48.778Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-06T12:35:56.806Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-06T12:41:36.877Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-06T12:42:02.683Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-06T12:42:33.755Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-06T14:23:03.544Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-06T14:23:31.076Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-06T17:52:39.440Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-04T20:42:58.972Z","exitCode":1}
```

<!-- resolution of the test:e2e observation above -->
```json
{"kind":"resolution","references":{"check":"test:e2e","timestamp":"2026-11-04T20:42:58.972Z"},"status":"resolved","cause":"The S3-DIN-02.2 toast timing tests used page.clock.install(), whose fake clock keeps running in real time; under load (a 7.3 s run while merging develop into S3-DIN-02.5) real time alone expired the 5-second removed toast before the test checked it.","prevention":"Pause the installed clock (page.clock.pauseAt) in timing tests so time only moves through runFor.","regression":"Both toast timing tests now use installPausedClock; a probe that waited 6 s of real time failed with a running clock and passed with the paused one, and the tests passed 10/10 when repeated."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-06T18:22:03.506Z","exitCode":1}
```

<!-- resolution of the test:db timeout observation above -->
```json
{"kind":"resolution","references":{"check":"test:db","timestamp":"2026-11-06T18:22:03.506Z"},"status":"resolved","cause":"The first disposable-database run timed out at 15 seconds in the existing browser-backed publication test; the precise trigger was not reproduced. That test runs before the owner-report integration case, so it did not exercise the changed report query.","prevention":"Do not change the unrelated timeout without a repeatable cause; rerun the full disposable-database check when this failure occurs.","regression":"A full pnpm verify test:db retry passed all 73 integration tests and 192 pgTAP assertions. The owner-report integration fixture asserts 12 exposed sessions, duplicate interactions, 14 unique open sessions, linked comparisons, and bounded computed rates; the focused owner-report suite passes all 7 tests."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-06T20:07:27.669Z","exitCode":1}
```

<!-- resolution of the test:db observation above with final-adjustment validation -->
```json
{
  "kind": "resolution",
  "references": {
    "check": "test:db",
    "timestamp": "2026-11-06T20:07:27.669Z"
  },
  "status": "resolved",
  "area": "owner-report-final-validation",
  "cause": "The first database verification exceeded the existing 15-second timeout in the browser-backed publication test; no reproducible trigger was established.",
  "prevention": "Keep the timeout unchanged unless a reproducible cause is found; retry the full database verification after a transient timeout.",
  "regression": {
    "lint": {
      "command": "pnpm exec biome check --write backend/src",
      "result": "passed"
    },
    "ownerReportUnit": {
      "command": "pnpm exec vitest run backend/src/owner-report.test.ts",
      "result": "passed",
      "tests": 8
    },
    "database": {
      "command": "pnpm verify test:db",
      "firstAttempt": "timed out in the publication integration test",
      "retry": "passed",
      "integrationTests": 73,
      "pgTapAssertions": 192
    }
  }
}
```

```json
{
  "kind": "manual-check-resolution",
  "check": "pnpm --filter @peekaplate/backend typecheck",
  "status": "resolved",
  "cause": "The new source-override test accessed the owner-report result while its public helper type is unknown.",
  "prevention": "Parse the returned payload through OwnerDishReportSchema before asserting contract fields.",
  "regression": "Backend typecheck passes after schema parsing was added."
}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-07T01:21:58.772Z","exitCode":1}
```

<!-- resolution of the test:db observation above -->
```json
{
  "kind": "resolution",
  "references": {
    "check": "test:db",
    "timestamp": "2026-11-07T01:21:58.772Z"
  },
  "status": "resolved",
  "area": "owner-report-precision-validation",
  "cause": "The first database attempt hit the existing 15-second timeout in an unrelated browser-backed publication test; no reproducible trigger was established.",
  "prevention": "Keep the timeout unchanged and retry after an intermittent timeout.",
  "regression": {
    "command": "pnpm verify test:db",
    "result": "passed on retry: 73 integration tests and 192 pgTAP assertions",
    "ownerReportFixture": "Covers a future opening, an out-of-window activity checkpoint and a comparison-only session."
  }
}
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-07T16:24:15.985Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"context:check","timestamp":"2026-11-07T16:24:15.985Z"},"status":"resolved","cause":"While merging develop into S3-TOK-01 (#74), the docs/CONTEXT.md conflict (source fingerprints only) was first resolved by taking develop's whole file, which dropped the branch's module path changes (foundations Input.tsx and input.css renamed to TextField.tsx and field.css), so the context check could not read the old paths.","prevention":"Resolve CONTEXT.md conflicts hunk by hunk, keeping both sides' non-conflicting changes, then run context:refresh; never replace the whole file with one side.","regression":"Re-resolved only the three conflicting fingerprint hunks; context:refresh and context:check then passed (12 modules, 10 handoffs)."}
```


## November 3 S3-RES-01.2 review persistence hardening

```json
{"id":"OBS-20261103-RES012-TRUST-001","status":"resolved","area":"review-persistence","observation":"PUT review-session on PR #73 at 4d2c7c2 stored a caller-supplied extraction payload as the immutable original. The private artifact reference was only prefix-checked; its SHA-256 was never compared and the object was never read, so an editor could register originals the producer never emitted.","cause":"Session registration trusted client input instead of the extraction host's stored attempt bundle.","prevention":"Outside local, require jobId and privateArtifactRef; read the bundle from INGESTION_REPORTS_BUCKET, check its SHA-256, stored tenant/job/attempt scope, source, versions, status and start time, and require every candidate original and evidence to equal the report drafts/evidence (report null equals an omitted exported field).","regression":"review-artifact.test.ts covers acceptance, required reference/job, fabricated original, added/removed candidates, altered spans, wrong hash, foreign venue/job/extra key segments, scope/source mismatch, missing object and missing binding. An offline round trip of 106 real menu items exported by the PR #58 exporter verified, and a single fabricated price or name was rejected.","sources":["backend/src/review-artifact.ts","backend/src/review-artifact.test.ts","backend/src/index.ts","docs/review-api.md"]}
```

```json
{"id":"OBS-20261103-RES012-IDEMP-001","status":"resolved","area":"review-persistence","observation":"Reusing a register commandId with a different extraction payload returned the first payload's cached response instead of a command conflict, and every register receipt stored the full session response (up to about twice the 512 KB payload).","cause":"The register request hash omitted the extraction payload, and receipts duplicated the stored session.","prevention":"Include the canonical payload SHA-256 in every command request hash; store compact receipts and rebuild identical retries from the append-only session.","regression":"review-command.test.ts: changed payload with the same commandId returns 409 command_conflict with no writes; an identical retry replays from the session with a compact receipt. Both failed before the change and pass after it.","sources":["backend/src/review-command.ts","backend/src/review-command.test.ts"]}
```

The first offline real-item round trip rejected genuine exporter output: the PR #58 exporter
omits optional fields that are null in the report (`subcategory`, `price_text`). The verifier now
treats a report null and an omitted exported field as equal while still rejecting any non-null
difference. PR #73's copies of the RES-01.1 docs were aligned byte-for-byte with PR #58 and its
endpoint documentation moved to `docs/review-api.md`, so the later #58 merge does not conflict there.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-03T17:06:05.492Z","exitCode":1}
```

```json
{"id":"ERR-20261029-VIS03-004","status":"resolved","area":"spatial-harness-review-fixes","references":["OBS-20261022-VIS03-HARNESS-002","ERR-20261025-VIS03-003"],"observation":"PR #25 review findings by @vivienk (commit 921b32d) identified two issues: [P2] prefers-reduced-motion was captured once on startup so live OS/browser media query changes had no effect on already active transforms or event listeners; and [P3] metrics.layerRetries and ranks used plain object literals ({}), so a layer named 'constructor' read the inherited Object.prototype function and produced string concatenation ('function Object() { [native code] }1') instead of an integer count.","cause":"One-time Boolean matchMedia capture without change listeners, and unconstrained object keys accessing prototype properties.","prevention":"Retain MediaQueryList, register live change listeners, call syncReducedMotion() in render/pointer/keyboard handlers to zero offsets and clear layer transforms immediately, and use Object.create(null) plus Object.prototype.hasOwnProperty for metric and rank maps.","regression":"test_spatial.test_harness_responds_to_live_reduced_motion_changes verifies that toggling reduced-motion live clears transforms immediately and blocks subsequent pointer/keyboard input; test_spatial.test_harness_counts_numeric_retry_for_constructor_named_layer verifies that a layer named 'constructor' records integer retry count 1 in metrics.layerRetries.constructor.","sources":["processing/src/peekaplate_processing/harness.py","processing/tests/test_spatial.py"]}
```

## November 3 S3-VIS-03 presentation identity

```json
{"id":"OBS-20261103-VIS03-PRES-ID-001","status":"resolved","area":"asset-delivery","observation":"Sai reproduced on PR #25 at 965abc7 that two different valid presentation candidates (512x512 and 768x768), or the same candidate from model-a and model-b, received the same pres_ asset id; in one output root the create-only check prevented retaining the second candidate under its own identity.","cause":"prepare_presentation_bundle derived the presentation asset id before generation from the T0 id, dish/revision ids, cutout/reference hashes and recipe version only, so the candidate SHA-256, effective model version, prompt version/hash and success-versus-fallback outcome were not part of the identity.","prevention":"Derive content-addressed ids after validation from every input that changes the delivered bytes or their provenance, and run the create-only check against that final id. A retained fallback carries its own identity, including the rejected candidate hash when one was returned.","regression":"test_asset_id_identifies_the_validated_candidate_and_its_provenance failed before the change and passes after it: different candidates, model versions, and success/fallback outcomes get distinct ids, also within one output root. test_identical_presentation_content_remains_create_only keeps identical content create-only with a byte-identical first manifest and no leftover temporary directory.","sources":["processing/src/peekaplate_processing/presentation.py","processing/tests/test_presentation.py","docs/asset-delivery.md","processing/README.md"]}
```



{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-04T07:51:53.059Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-07T15:09:42.414Z","exitCode":1}
```

<!-- resolution of the test:db observation above -->
```json
{
  "kind": "resolution",
  "references": {
    "check": "test:db",
    "timestamp": "2026-11-07T15:09:42.414Z"
  },
  "status": "resolved",
  "area": "ingestion-concurrency-integration",
  "cause": "The concurrency test always replayed commandId1 even when commandId2 had won, so the replay deterministically failed after the losing request was selected.",
  "prevention": "Select the replay command ID from the fulfilled request instead of inferring the winner from the always-present published revision.",
  "regression": {
    "command": "pnpm verify test:db",
    "result": "passed after correction: 73 integration tests and 192 pgTAP assertions"
  }
}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-07T18:18:19.716Z","exitCode":1}
```

<!-- resolution of the lint observation above -->
```json
{"kind":"resolution","references":{"check":"lint","timestamp":"2026-11-06T02:49:02.888Z"},"status":"resolved","cause":"The original observation records a nonzero exit but no diagnostic, so its specific trigger cannot be confirmed.","prevention":"Retain the diagnostic from failed checks and rerun the recorded check after correcting any reported issue.","regression":"pnpm exec biome check --write backend/src passed; Biome checked 63 files with no fixes needed."}
```

<!-- resolution of the lint observation above -->
```json
{"kind":"resolution","references":{"check":"lint","timestamp":"2026-11-06T02:49:39.709Z"},"status":"resolved","cause":"The original observation records a nonzero exit but no diagnostic, so its specific trigger cannot be confirmed.","prevention":"Retain the diagnostic from failed checks and rerun the recorded check after correcting any reported issue.","regression":"pnpm exec biome check --write backend/src passed; Biome checked 63 files with no fixes needed."}
```

<!-- resolution of the test:db observation above -->
```json
{"kind":"resolution","references":{"check":"test:db","timestamp":"2026-11-06T16:23:21.522Z"},"status":"resolved","cause":"The original observation records a nonzero exit but no diagnostic, so its specific trigger cannot be confirmed.","prevention":"Retain the failing test output and rerun the complete database verification after addressing any reproducible failure.","regression":"pnpm verify test:db passed on retry: 73 integration tests and 192 pgTAP assertions. The first attempt timed out in the menu-publication test; no persistent failure reproduced."}
```

<!-- resolution of the test:db observation above -->
```json
{"kind":"resolution","references":{"check":"test:db","timestamp":"2026-11-06T16:25:08.929Z"},"status":"resolved","cause":"The original observation records a nonzero exit but no diagnostic, so its specific trigger cannot be confirmed.","prevention":"Retain the failing test output and rerun the complete database verification after addressing any reproducible failure.","regression":"pnpm verify test:db passed on retry: 73 integration tests and 192 pgTAP assertions. The first attempt timed out in the menu-publication test; no persistent failure reproduced."}
```

<!-- resolution of the test:db observation above -->
```json
{"kind":"resolution","references":{"check":"test:db","timestamp":"2026-11-06T16:29:32.539Z"},"status":"resolved","cause":"The original observation records a nonzero exit but no diagnostic, so its specific trigger cannot be confirmed.","prevention":"Retain the failing test output and rerun the complete database verification after addressing any reproducible failure.","regression":"pnpm verify test:db passed on retry: 73 integration tests and 192 pgTAP assertions. The first attempt timed out in the menu-publication test; no persistent failure reproduced."}
```

<!-- resolution of the test:db observation above -->
```json
{"kind":"resolution","references":{"check":"test:db","timestamp":"2026-11-07T18:18:19.716Z"},"status":"resolved","cause":"The observation does not preserve the failing diagnostic, so its specific trigger cannot be confirmed.","prevention":"Retain the failing test output and rerun the complete database verification after addressing any reproducible failure.","regression":"pnpm verify test:db passed on retry: 73 integration tests and 192 pgTAP assertions. A first attempt timed out in the menu-publication test; no persistent failure reproduced."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-07T19:04:39.841Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-07T20:12:12.443Z","exitCode":1}
```

<!-- resolution of the test:db observation above -->
```json
{"kind":"resolution","references":{"check":"test:db","timestamp":"2026-11-07T19:04:39.841Z"},"status":"resolved","cause":"The automatic observation records a nonzero exit but no failing-test diagnostic, so its specific trigger cannot be confirmed.","prevention":"Retain full failure output for failed database checks and rerun the complete verification after addressing any reproducible failure.","regression":"pnpm verify test:db passed on retry: all 73 integration tests and 192 pgTAP assertions passed. A separate first attempt during this task hit a 15-second timeout in the menu-publication integration test; the retry passed."}
```

<!-- resolution of the test:db observation above -->
```json
{"kind":"resolution","references":{"check":"test:db","timestamp":"2026-11-07T20:12:12.443Z"},"status":"resolved","cause":"The publication integration test exceeded its 15-second timeout; the precise trigger was not established.","prevention":"Keep the timeout unchanged unless a reproducible cause is found; retain diagnostics and rerun the full database verification after a timeout.","regression":"The immediate pnpm verify test:db retry passed all 73 integration tests and 192 pgTAP assertions."}
```

<!-- manual observation; not root cause -->
```json
{"kind":"manual-check-observation","check":"pnpm context:refresh","timestamp":"2026-11-07T20:33:56.000Z","result":"failed"}
```

<!-- resolution of the context refresh observation above -->
```json
{"kind":"resolution","references":{"check":"pnpm context:refresh","timestamp":"2026-11-07T20:33:56.000Z"},"status":"resolved","cause":"The backend context summary exceeded the 1000-character validation limit after documenting the deferred freshness state.","prevention":"Keep module summaries within the context validator's 1000-character limit.","regression":"Shortened the backend summary; pnpm context:refresh and pnpm context:check pass."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-08T12:36:28.688Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-08T12:38:33.628Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-08T12:39:30.614Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"pnpm verify test:db","timestamp":"2026-11-08T12:40:55.000Z"},"status":"resolved","cause":"The new integration fixtures exposed stale expectations: the existing sample has ten timed openings, additional report fixtures make the report contain multiple dishes, and 10/11-session boundary fixtures without timing correctly triggered complementary suppression. The initial unrelated menu-publication timeout did not recur.","prevention":"Assert report rows by dish ID, seed timing when testing the active-session floor independently, and keep the mixed 10-active/9-timed case separate.","regression":"pnpm verify test:db passes all 73 integration tests, including ordered pair attribution, premature comparisons, duplicate pair events and complementary timing suppression."}
```
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-04T07:52:52.132Z","exitCode":1}
```

## PR25 local review-preview packaging checks

- Initial repository tests could not bind the local authentication test server
  (`EPERM` on loopback). Re-running with local test networking permitted passed
  the unit/script suites; this was an execution restriction, not a product fix.
- The added processing context summary exceeded the 1000-character limit.
  Independent review identified the cause; shortened the summary and refreshed
  the context fingerprint. The required context check is the regression gate.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-07T17:44:26.682Z","exitCode":1}
```

## November 7 review-preview integration verification

The initial repository test run could not bind its loopback authentication test
server (EPERM). Re-running with local networking permitted passed 767 Vitest
tests (four optional skips) and 67 script tests. No application-code fix was
needed. The first install also correctly rejected Node 24.14.0; verification
uses the repository-required isolated Node 24.16.0 and pnpm 11.25.0.


## November 8 PR25 final review corrections

Four presentation regressions reproduced locally before correction: omitted rights
silently produced `rights_confirmed=true`; oversized candidate files were fully
read; oversized pixel buffers decoded before rejection; rejected PNGs discarded
the provider's actual model and fidelity disclosures. The minimal correction
requires explicit API/CLI confirmation, bounds file reads, checks image headers
before decoding, closes rejected image resources and captures returned provenance
before validating the image. `processing/tests/test_presentation.py` contains the
four regression cases; all twelve presentation tests and 476 offline Python tests
pass. No source captures, credentials or provider calls were used.

The existing hosted quality failure was PR metadata (`Complete PR section: Changes`),
not a Python failure. The rewritten PR description uses the repository's required
sections and records fresh evidence separately from historical results.

The first remote fetch used the upstream repository for a fork-owned feature
branch and failed without changing files; fetching `pull/25/head` pinned the
correct source. Future pushes target the verified head repository explicitly.

Final-head CI then caught a stale assets fingerprint because an unused test import
was removed after the last refresh. Database and browser jobs passed. Refreshed
context after that final source edit and reran `pnpm verify context:check docs:check`;
these checks pass. Keep fingerprint refresh after every final referenced-file edit.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-08T07:50:20.164Z","exitCode":1}
```


## November 8 PR73 re-review

Confirmed the earlier three corrections, then reproduced a source-provenance gap:
four valid-shaped requests changed kind/location/retrieval instant/size while
retaining the genuine bundle/hash and were accepted. The five-line verifier
guard now rejects them before persistence; four red/green unit cases plus one
real-JWT/route/Postgres integration case cover rejection with zero session writes,
honest registration and Worker reload. Equivalent timestamp representations are
accepted. No provider, hosted database or private source data was used.

An intermediate local DB run failed for test setup, not this guard: the added
in-process route lacked required dependency services (503), and the browser suite
occupied port5173 during the DB publication browser test (EADDRINUSE/timeout).
The fixture now supplies the actual verifier; browser/DB suites run separately.
Final serialized verification passed all213SQL assertions and76integration tests.
Preserve shared-port exclusivity when coordinating local suites.


## November 8 PR46 owner-output privacy correction

Re-review confirmed that recommendation rationale exposed exact eligible-session
counts although the existing owner-report contract keeps those counts internal.
The new regression compared otherwise identical requests with cohorts of 23 and 97:
it failed before the fix because the owner text changed, then passed after the
one-line template correction. The count still enforces the ten-session floor;
it is absent from the result. All 26 focused AI tests and 888 unit + 67 script tests pass.

Develop reconciliation preserved both context path sets and the current review
API/asset nodes; fingerprints are regenerated after final source/doc edits.
The dependent #82 evaluation still expects the earlier count-bearing rationale;
its branch must update that expectation when synchronized, then rerun evidence.
No live model, provider or production call was made.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-08T13:10:53.709Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-08T13:11:24.309Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-08T13:13:25.120Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-08T13:15:04.455Z","exitCode":2}
```

<!-- resolution of the typecheck observation above -->
```json
{"kind":"resolution","references":{"check":"typecheck","timestamp":"2026-11-08T13:10:53.709Z"},"status":"resolved","cause":"The generic reportSchema callback accessed named metric fields that are not exposed by the generic Zod-inferred metrics type.","prevention":"Validate the named complementary-suppression cells by iterating the metric entries and an explicit required-name list rather than direct generic property access.","regression":"pnpm verify typecheck passes across all workspace projects; focused owner-report tests pass 48/48."}
```

<!-- resolution of the typecheck observation above -->
```json
{"kind":"resolution","references":{"check":"typecheck","timestamp":"2026-11-08T13:15:04.455Z"},"status":"resolved","cause":"The generic reportSchema callback accessed named metric fields that are not exposed by the generic Zod-inferred metrics type.","prevention":"Validate the named complementary-suppression cells by iterating the metric entries and an explicit required-name list rather than direct generic property access.","regression":"pnpm verify typecheck passes across all workspace projects; focused owner-report tests pass 48/48."}
```

<!-- resolution of the test:db observation above -->
```json
{"kind":"resolution","references":{"check":"test:db","timestamp":"2026-11-08T13:13:25.120Z"},"status":"resolved","cause":"The merged review-persistence integration helpers passed a string to token(), whose argument is an object containing a string sub claim; jose rejected the undefined subject.","prevention":"Pass { sub: subject } to token() in every integration request helper and direct token fixture.","regression":"pnpm verify test:db passes all 77 integration tests and 213 pgTAP assertions."}
```

## November 8 PR77 cached-page identity correction

Three new core.test.ts cases reproduced cached-page sequence reuse, resurrection of an expired visit and reuse after stored state disappeared. identity.ts now reconciles the persisted identity before saving on pageshow, preserves the maximum sequence for the same producer, adopts a newer visit and starts fresh when persistent state cannot be recovered. All 44 tracking tests and four Chromium lifecycle/fixture tests pass. The first context handoff exceeded the 1000-character summary cap; its guard prevented any write. The summary was shortened and fingerprints refreshed without dropping either side of the append-only merge ledger.


## November 8 PR80 withdrawal and atomic-store corrections

Four RED storage/public-dispatch regressions reproduced cold-page withdrawal replay, 25 delayed additions crossing withdrawal/re-opt-in, interleaved event loss and stale snapshots after receipt/clear. Atomic IndexedDB transactions and Web-Locked localStorage now update the latest record; pending reads are authoritative. Retiring a pipeline synchronously invalidates its queued additions and stops its batcher. Reopening waits for durable clearing, retries an unconfirmed clear and uses visit memory if it still fails. A further RED fault test proved failed clearing could otherwise replay old work; it now passes. Browser checks cover two genuine tabs, transaction abort after request success, memory fallback without Web Locks and the actual banner with both destinations. Shared consent injection preserves console behavior and removes the separate legacy diner capture path.

The first local merge helper stopped at the summary cap, but a missing exit guard allowed conflict markers into an unpublished merge commit. Recovery reconstructed both parent graphs and path sets, preserved both append-only ledger sides and amended only that unpublished merge. Legacy handoffs without date fields are retained without assuming a common date shape. Subsequent mutation steps stop at the first nonzero result; context:check and git diff --check verify the repaired result before push. A test-only LockGrantedCallback generic annotation was corrected after strict TypeScript rejected it.

## November 8 PR80 failed-clear recovery follow-up

Independent review identified two additional paths: failed clearing lost its pending state after a reload, and clearing a fallback memory store could incorrectly certify that a temporarily unavailable IndexedDB backend was empty. Both regressions replayed the old event before correction. Withdrawal now records deletion-work tokens in sessionStorage/localStorage and explicitly clears both durable backends; incomplete clearance keeps new work in memory and is retried on reopening. Completion records cannot erase a newer request. Eight withdrawal unit tests cover reload, fallback, overlap and unreadable markers; a real Chromium reload test seeds both backends, interrupts IndexedDB access and verifies that old records never reach delivery after recovery. All-storage-write failure remains an explicit documented limitation; no hosted acceptance is inferred.

Tooling corrections: a Windows rg path containing a wildcard was treated literally; use directory paths with rg's glob filter instead. A revised PR description initially omitted the repository's three required context labels; the exact body now passes scripts/check-pr.mjs before publishing.


## November 8 PR74 reconciliation and invalid-field focus

The current develop merge conflicted only in docs/CONTEXT.md and errors.md. Context keeps both module intents and the bounded current handoff; the error ledger retains both append-only histories. An initial local resolver asserted an unrelated module was present and stopped before writing; the corrected guard compares actual base node IDs instead of assuming feature presence.

The new Chromium regression failed because the invalid input had identical focused and blurred outlines. The shared input now adds a token-based 2px keyboard-focus outline only for invalid fields, retaining the red error edge, accessible error description and 44px box. All 14 input browser cases pass in 17.5s, including narrow-screen axe checks and self-hosted fonts. The 390px rendering was inspected. Final design approval and real-device/manual screen-reader checks remain separate.
<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"build","timestamp":"2026-11-08T14:11:49.421Z","exitCode":1}

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-09T22:02:13.045Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-09T22:03:37.435Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-09T22:05:51.845Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-09T10:41:49.339Z","exitCode":1}
```

<!-- resolution of the test:db observation above -->
```json
{"kind":"resolution","references":{"check":"test:db","timestamp":"2026-11-09T10:41:49.339Z"},"status":"resolved","cause":"The new fail-closed route correctly returned 503 to the real-PostgreSQL owner-report fixture because its synthetic request omitted the required source selector.","prevention":"Synthetic integration callers must explicitly set source=synthetic; do not weaken the route gate to preserve implicit behavior.","regression":"The real Worker fixture now requests source=synthetic; pnpm verify test:db passes all 77 integration tests and 213 pgTAP assertions."}
```

<!-- manual-check observation; not root cause -->
```json
{"kind":"manual-check-observation","check":"pnpm context:refresh","timestamp":"2026-11-09T10:39:08.000Z","result":"failed"}
```

<!-- resolution of the context:refresh observation above -->
```json
{"kind":"resolution","references":{"check":"pnpm context:refresh","timestamp":"2026-11-09T10:39:08.000Z"},"status":"resolved","cause":"The backend context summary grew to 1118 characters, exceeding the validator's 1000-character limit.","prevention":"Keep module summaries within the context validator's limit and shorten summaries before refreshing fingerprints.","regression":"Shortened the summary; pnpm context:refresh and pnpm context:check pass for 13 modules and 10 handoffs."}
```

<!-- manual-check observation; not root cause -->
```json
{"kind":"manual-check-observation","check":"pnpm context:refresh","timestamp":"2026-11-09T10:51:07.985Z","result":"failed"}
```

<!-- resolution of the context:refresh observation above -->
```json
{"kind":"resolution","references":{"check":"pnpm context:refresh","timestamp":"2026-11-09T10:51:07.985Z"},"status":"resolved","cause":"Adding the trusted environment and provenance gate grew the backend summary to 1047 characters, above the 1000-character limit.","prevention":"Keep changed module summaries below the validator limit; put full acceptance detail in the bounded handoff.","regression":"Condensed the backend summary; pnpm context:refresh and pnpm context:check pass for 13 modules and 10 handoffs."}
```

```json
{"kind":"manual-check-resolution","check":"pinned owner-report release-gate review","status":"resolved","area":"owner-report-source-provenance","reviewBase":"e93be2926644ecd912a92a5c9ab56b0226f6caef","reviewHead":"982edce382b55d63d98465d42080a9c279febd23","cause":"A caller-controlled source=synthetic query reached the default reader, whose source default and calculation metadata were production.","prevention":"Require trusted local/staging APP_ENV as well as one exact synthetic selector, propagate the synthetic source to the reader, and label its calculation version accordingly.","regression":"The signed-JWT test proves source=synthetic is blocked in production without a reader call; local synthetic responses pass. Unit and real-PostgreSQL tests assert source=synthetic and synthetic.v1; full test and test:db suites pass."}
```

<!-- manual-check observation; not root cause -->
```json
{"kind":"manual-check-observation","check":"push active PR branch","timestamp":"2026-11-09T11:05:29.425Z","result":"blocked","cause":"GitHub credentials are unavailable; no remote update occurred."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"build","timestamp":"2026-11-08T14:12:02.169Z","exitCode":1}
```
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-09T18:53:26.478Z","exitCode":1}
```

<!-- resolution of the transient database-test timeout above -->
```json
{"kind":"manual-check-resolution","resolves":"test:db automatic observation 2026-11-09T18:53:26.478Z","timestamp":"2026-11-09T18:55:00Z","status":"resolved","cause":"The first disposable-database run had one existing publication-route integration test exceed its 15-second timeout; the full identical rerun passed all 77 Worker/PostgreSQL integration tests and 213 pgTAP assertions. The failure was transient and unrelated to the owner-report changes.","regression":"The repeat pnpm verify test:db run passed; the changed owner-report opening coverage and unapproved-venue cases are included in that suite."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-09T18:55:48.510Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-09T18:56:50.603Z","exitCode":1}
```

<!-- resolution of the formatting and context observations above -->
```json
{"kind":"manual-check-resolution","resolves":"lint automatic observation 2026-11-09T18:55:48.510Z","timestamp":"2026-11-09T18:59:17Z","status":"resolved","cause":"The contract serializer edit needed the repository formatter; a subsequent context check also found its source fingerprint stale because formatting ran after the prior refresh.","regression":"Formatted packages/contracts/src/owner-report.ts, refreshed context fingerprints, and reran pnpm check successfully: lint, typecheck, 1005 unit tests, 67 script tests, context:check and docs:check passed."}
```

<!-- resolution of the stale fingerprint observation -->
```json
{"kind":"manual-check-resolution","resolves":"context:check automatic observation 2026-11-09T18:56:50.603Z","timestamp":"2026-11-09T18:59:17Z","status":"resolved","cause":"The contract formatter changed a fingerprinted file after context:refresh; the graph was refreshed afterward.","regression":"The final pnpm check passed context:check with 13 modules and 10 handoffs."}
```

<!-- resolution of the context-refresh summary validation failure -->
```json
{"kind":"manual-check-resolution","resolves":"initial pnpm context:refresh invalid-summary result in this work","timestamp":"2026-11-09T18:59:17Z","status":"resolved","cause":"The backend context summary exceeded the repository's 1000-character validation limit; it was shortened without changing behavior or dropping the new boundary.","regression":"pnpm context:refresh passed, followed by pnpm check and its context:check."}
```

## November 9 PR84 delivery reconciliation

The first focused delivery check after merging develop failed because its two
outbox.pending assertions still treated the now-authoritative asynchronous read
as an array. Awaiting those reads restores the existing 429/backoff regression.
Independent regressions also reproduced malformed receipt deletion and split
requests continuing after withdrawal, token changes and Retry-After; the fixes
validate shared receipts and recheck each request boundary. Stalled headers/body
are bounded by a ten-second abort and retain the same event for retry. Focused
unit and synthetic Chromium delivery checks provide local evidence only.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-09T18:50:34.903Z","exitCode":2}
```

The first full PR84 typecheck rejected an incomplete Response cast in the new
body-timeout test. The fixture now overrides json on a real Response instead;
production behavior is unchanged. The corrected full check is recorded in the PR.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-09T21:15:33.687Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-09T21:16:08.966Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-09T21:27:07.612Z","exitCode":1}
```

<!-- manual-check observation; not root cause -->
```json
{"kind":"manual-check-observation","check":"pnpm context:refresh","timestamp":"2026-11-09T21:14:02Z","result":"failed"}
```

<!-- resolution of the context-refresh handoff-limit observation above -->
```json
{"kind":"manual-check-resolution","resolves":"context:refresh manual observation 2026-11-09T21:14:02Z","timestamp":"2026-11-09T21:31:34Z","status":"resolved","cause":"Merging current develop with the feature context retained twelve handoffs, above the graph's ten-handoff limit.","prevention":"Keep only the ten most relevant handoffs when reconciling the graph; preserve current implementation handoffs and retain older history in Git.","regression":"Removed two superseded November 5 handoffs; pnpm context:refresh and pnpm context:check pass for 13 modules and 10 handoffs."}
```

<!-- manual-check observation; not root cause -->
```json
{"kind":"manual-check-observation","check":"pnpm --filter @peekaplate/backend typecheck","timestamp":"2026-11-09T22:00:41Z","result":"failed","exitCode":143,"cause":"The full backend typecheck and an isolated dish.integration.ts dependency-graph compile were terminated with SIGTERM in the local environment; no compiler diagnostics were emitted."}
```

<!-- manual-check observation; not root cause -->
```json
{"kind":"manual-check-observation","check":"backend route tests and typecheck","timestamp":"2026-11-09T22:21:01Z","result":"failed","exitCode":143,"cause":"Repeated Vitest and TypeScript compiler processes were terminated with SIGTERM in the local environment; no test or compiler diagnostics were emitted."}
```


## November 9 owner-report verification environment

The initial read-only Docker check found the Linux engine pipe absent. Starting
the existing Docker Desktop installation restored the engine without reset or
data deletion. Existing i-detect containers stayed stopped. A fresh isolated
PeekaPlate run passed 213 SQL assertions and 77 PostgreSQL/Worker tests, then
removed its disposable database. Earlier recorded SIGTERM observations remain
historical evidence; this passing run does not establish their root cause.

## Historical PR82 records retained during reconciliation

<!-- automatic observation; not root cause -->
```json

## 2026-10-31 — AI-01 reconciliation verification limits

The shell could not locate the repository-requested RTK wrapper; native commands were used. An initial context refresh was invoked from the workspace parent instead of the repository and did not run. The reconciled backend summary then exceeded the context length bound and was shortened without removing the AI integration boundary. Frozen dependency installation remains blocked by Windows symlink EPERM, before tests could start. Direct checks and CI must be reported separately; no protection or test was disabled.

Focused verification then reused the existing pinned Vitest 4.1.11/Zod 4.6.7 installation with explicit aliases to this worktree's source. Its first attempt failed before collection because the sandbox temporary-directory rename was denied. Redirecting TEMP/TMP into a disposable workspace folder allowed both AI suites to run: 25 tests passed. Focused TypeScript checking and the pinned Biome check also passed. These explicit-source checks are not a frozen installation or a full workspace/hosted test run.

## 2026-10-31 — Offline AI evaluation verification boundary

The existing verification-runner test that invokes real pnpm failed before its
check because automatic installation again hit the Windows store-symlink EPERM.
The other seven runner tests passed. This is the previously recorded environment
limit, not an AI case failure; do not disable the test. The source-pinned Vitest
run passed all 46 AI tests, including 21 new synthetic development evaluation
cases, and the focused strict TypeScript check passed. Full frozen installation,
the standard evaluation command and workspace checks require a capable runner.

PR #82 Linux CI then exposed a missing direct test dependency: the evaluation
imports ZodError, but backend did not declare zod. The explicit-source local
alias masked that package-resolution defect. Declare the existing pinned
zod 4.6.7 as a backend development dependency and update its lockfile importer.
The failed Linux typecheck is the reproducer; rerun frozen-install CI before
claiming resolution. Focused alias-based checks do not verify dependency wiring.


<!-- automatic observation; not root cause -->
```json
<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-31T21:38:10.001Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-05T22:28:30.144Z","exitCode":1}
```
<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-05T23:56:16.390Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-06T17:52:39.440Z","exitCode":1}
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-04T20:42:58.972Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"test:e2e","timestamp":"2026-11-04T20:42:58.972Z"},"status":"resolved","cause":"The S3-DIN-02.2 toast timing tests used page.clock.install(), whose fake clock keeps running in real time; under load (a 7.3 s run while merging develop into S3-DIN-02.5) real time alone expired the 5-second removed toast before the test checked it.","prevention":"Pause the installed clock (page.clock.pauseAt) in timing tests so time only moves through runFor.","regression":"Both toast timing tests now use installPausedClock; a probe that waited 6 s of real time failed with a running clock and passed with the paused one, and the tests passed 10/10 when repeated."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-07T16:24:15.985Z","exitCode":1}
```

The develop reconciliation for PR #25 conflicted only in `docs/CONTEXT.md`. It was
resolved from current develop: the processing node keeps develop's paths plus the
asset/presentation paths, and the VIS-03 handoff replaces the oldest (October 28
DIN-01.4 search) entry to stay within ten handoffs. Develop's newer handoffs,
including the November 2 allergen-label note, are preserved.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-03T16:45:56.191Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-04T07:51:53.059Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-04T07:52:52.132Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"eval:owner-ai","timestamp":"2026-11-08T18:48:21.578Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"eval:owner-ai","timestamp":"2026-11-08T18:48:39.517Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-08T18:50:24.536Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-08T18:51:45.062Z","exitCode":1}
```

## November 8 PR82 evaluation synchronization

The merged core deliberately removes internal eligible-session counts from its
public rationale. On the synchronized branch, five of the 21 frozen evaluation
cases failed against the old count-bearing oracle. Updating only the expected
template and its unused sessions argument restores all 21 cases; the internal
9/10/11-session inputs and ten-session floor are unchanged. The combined
core/contract/evaluation suite passes 47 cases; backend/contracts strict types
and context/docs checks pass.

Frozen installation failed before checks because Windows denied pnpm's project
registration link. Reused-dependency runs set pnpm's dependency-status action to
warn, preserving engine/lockfile policy and recording that installation remains
unverified. An initial evaluation startup failed before discovery in the sandbox
temporary directory (observation 2026-11-08T18:48:21.578Z); moving TEMP/TMP to a
writable task folder permitted the real stale-oracle reproduction (observation
2026-11-08T18:48:39.517Z) and passing run. RTK is unavailable in this environment.

Full workspace checks remain blocked by the old installation's missing diner
workspace contract link: typecheck observation 2026-11-08T18:50:24.536Z and test
observation 2026-11-08T18:51:45.062Z. No source import was weakened to hide this.
Complete the frozen installation and rerun workspace checks before treating
them as green. Dedicated development evidence is synthetic, not independent
rubric, live model, hosted reporting or production acceptance.

## November 8 PR112 stack synchronization

The report-input implementation and its 20 tests are unchanged from the prior
Draft. Synchronization inherits the reviewed core privacy fix and the corrected
21-case evaluation oracle. All 67 focused core/contracts/evaluation/input cases,
backend/contracts strict types and context/docs checks pass with the existing
installation. The frozen-install and broader workspace limitations above remain
open until dependencies are repaired and those checks are rerun. No unmerged
report schema, SQL producer, live model or hosted integration was adopted.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-08T18:59:18.059Z","exitCode":1}
```

## November 8 normal-install validation follow-up

The contributor completed normal `pnpm install --frozen-lockfile` on this
checkout: eight workspace projects, 213 policy-checked lock entries, exit 0.
The missing diner workspace import is resolved. Without the dependency-status
warning override, lint, all seven package typechecks and all 57 application test
files pass (925 tests passed, four skipped) on the synchronized #112 source.
Build, context and documentation checks also pass; the Worker build is dry-run.
Wrangler's optional log-file write reports a local permission warning, without
changing the successful build exit or performing a deployment.

The remaining `pnpm check` failure is observation
2026-11-08T18:59:18.059Z: `scripts/preview.test.mjs` cannot create the junction
needed to test artifact-symlink rejection. The other 66 script tests pass. This
is a test-setup permission failure before the rejection assertion; retain that
security regression and verify it in a normal terminal or Linux CI. Do not
claim the aggregate check passed in this agent environment.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-08T19:03:06.421Z","exitCode":1}
```

## November 8 PR82 normal-install recheck

Normal frozen installation completed in the contributor's terminal with 213
policy-checked lock entries. The prior missing diner workspace dependency is
resolved. With normal pnpm settings, #82 passes lint, all seven package strict
typechecks and all 56 application test files (905 passed, four skipped).
The remaining aggregate-check failure is observation
2026-11-08T19:03:06.421Z: the preview security test cannot create its junction
inside the agent sandbox; the other 66 script tests pass. Do not skip or alter
that rejection test. Normal-terminal/Linux verification remains necessary for
the aggregate check. Initial installation/temporary-path failures above remain
historical observations; they are not failures in the corrected AI oracle.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-08T19:06:08.980Z","exitCode":1}
```

## November 8 normal-terminal verification resolution

The first contributor-terminal launch stopped before typechecking because the
provided PATH omitted the pnpm executable required by nested package scripts
(observation 2026-11-08T19:06:08.980Z). A task-local launcher now consistently
selects existing Node 24.22.1 and project-pinned pnpm 11.25.0 for parent and child
commands; no repository scripts, engine policy or dependency versions changed.

The contributor reran normal `pnpm check` successfully: lint, all seven package
typechecks, 925 application tests (four skipped), all 67 script tests including
the artifact-symlink rejection regression, context and documentation links.
This resolves the missing-workspace-link issue and supplies normal-terminal
evidence for the test blocked by the agent's junction permission. Earlier agent
failures remain recorded; none was bypassed by skipping or weakening a test.
Only this ledger and documentation changed after that source validation.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-08T19:06:55.022Z","exitCode":1}
```


## November 8 PR77 cached-page identity correction

Three new core.test.ts cases reproduced cached-page sequence reuse, resurrection of an expired visit and reuse after stored state disappeared. identity.ts now reconciles the persisted identity before saving on pageshow, preserves the maximum sequence for the same producer, adopts a newer visit and starts fresh when persistent state cannot be recovered. All 44 tracking tests and four Chromium lifecycle/fixture tests pass. The first context handoff exceeded the 1000-character summary cap; its guard prevented any write. The summary was shortened and fingerprints refreshed without dropping either side of the append-only merge ledger.


## November 8 PR80 withdrawal and atomic-store corrections

Four RED storage/public-dispatch regressions reproduced cold-page withdrawal replay, 25 delayed additions crossing withdrawal/re-opt-in, interleaved event loss and stale snapshots after receipt/clear. Atomic IndexedDB transactions and Web-Locked localStorage now update the latest record; pending reads are authoritative. Retiring a pipeline synchronously invalidates its queued additions and stops its batcher. Reopening waits for durable clearing, retries an unconfirmed clear and uses visit memory if it still fails. A further RED fault test proved failed clearing could otherwise replay old work; it now passes. Browser checks cover two genuine tabs, transaction abort after request success, memory fallback without Web Locks and the actual banner with both destinations. Shared consent injection preserves console behavior and removes the separate legacy diner capture path.

The first local merge helper stopped at the summary cap, but a missing exit guard allowed conflict markers into an unpublished merge commit. Recovery reconstructed both parent graphs and path sets, preserved both append-only ledger sides and amended only that unpublished merge. Legacy handoffs without date fields are retained without assuming a common date shape. Subsequent mutation steps stop at the first nonzero result; context:check and git diff --check verify the repaired result before push. A test-only LockGrantedCallback generic annotation was corrected after strict TypeScript rejected it.

## November 8 PR80 failed-clear recovery follow-up

Independent review identified two additional paths: failed clearing lost its pending state after a reload, and clearing a fallback memory store could incorrectly certify that a temporarily unavailable IndexedDB backend was empty. Both regressions replayed the old event before correction. Withdrawal now records deletion-work tokens in sessionStorage/localStorage and explicitly clears both durable backends; incomplete clearance keeps new work in memory and is retried on reopening. Completion records cannot erase a newer request. Eight withdrawal unit tests cover reload, fallback, overlap and unreadable markers; a real Chromium reload test seeds both backends, interrupts IndexedDB access and verifies that old records never reach delivery after recovery. All-storage-write failure remains an explicit documented limitation; no hosted acceptance is inferred.

Tooling corrections: a Windows rg path containing a wildcard was treated literally; use directory paths with rg's glob filter instead. A revised PR description initially omitted the repository's three required context labels; the exact body now passes scripts/check-pr.mjs before publishing.


## November 8 PR74 reconciliation and invalid-field focus

The current develop merge conflicted only in docs/CONTEXT.md and errors.md. Context keeps both module intents and the bounded current handoff; the error ledger retains both append-only histories. An initial local resolver asserted an unrelated module was present and stopped before writing; the corrected guard compares actual base node IDs instead of assuming feature presence.

The new Chromium regression failed because the invalid input had identical focused and blurred outlines. The shared input now adds a token-based 2px keyboard-focus outline only for invalid fields, retaining the red error edge, accessible error description and 44px box. All 14 input browser cases pass in 17.5s, including narrow-screen axe checks and self-hosted fonts. The 390px rendering was inspected. Final design approval and real-device/manual screen-reader checks remain separate.

## November 9 append-only history reconciliation

The synchronization guard and independent review found a historical paragraph
and observation omitted by the automatic merge outside its conflict block.
The original PR25 reconciliation paragraph and fenced failure records are
restored at their original position from the previous PR82 head. Their
timestamps are historical, not new test runs.

## November 9 AI evaluation sync setup boundary

The synchronized source preserves develop 93194f2 and the unchanged frozen AI
evaluation. Normal pnpm startup attempted dependency reconciliation but Windows
denied its project-registration symlink before context refresh could run.
Context refresh itself succeeds through its existing Node entry point. Checks
using the installed dependencies explicitly set dependency-status reporting to
warn; they do not establish a fresh frozen installation. No engine, lockfile,
security regression or test assertion is weakened. Normal installation and the
full security/browser/database checks remain to be established on the new head
in a normal terminal or Linux CI.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-09T08:49:42.325Z","exitCode":1}
```

The installed-dependency recheck passes lint, seven package strict typechecks
and all 63 application test files (1006 passed, four skipped). Of 67 script
tests, 64 pass; two console build tests cannot resolve the newly merged pinned
Inter font dependency before a normal installation, and the existing artifact
symlink rejection test cannot create its junction in this sandbox. Keep all
three tests and install the frozen dependencies before the next full check.
This is not an aggregate-check pass or live AI/report acceptance.

## November 9 Draft report-input synchronization

The Draft stack now includes the synchronized evaluation and develop 93194f2.
AI core, report-input, contracts and evaluation source are byte-identical to
the previous Draft head; only the inherited foundations and reconciliation
documentation change. All 67 focused AI/contract/input cases pass, together
with lint, all seven package typechecks, context freshness and documentation
links using the existing installation. The new Inter font installation and
sandbox junction limitations recorded above remain unresolved for the full
aggregate check. Keep #112 Draft; this is not live report/model/UI acceptance.

## November 9 normal-terminal stack verification

The contributor completed normal frozen installation: eight workspace projects,
214 policy-checked lock entries and the one newly merged Inter font package.
Normal `pnpm check` then passed on synchronized Draft source 6c10b24: lint, all
seven package typechecks, all 64 application test files (1026 passed, four
skipped), all 67 script tests including both console builds and artifact-symlink
rejection, context freshness and documentation links. The source includes the
complete PR82 evaluation plus the existing 20 report-input cases. This resolves
the missing-font setup issue and supplies normal-terminal evidence for the
junction regression blocked inside the agent sandbox. The earlier failures
remain recorded. Only reconciliation documentation changes after that run;
no application, assertion, dependency or configuration is weakened.

Both synchronized implementation heads also passed their 21-case standard
development evaluation with a clean working tree. Independent rubric/model
evaluation and hosted report/AI acceptance remain separate, unverified gates.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-10T01:37:25.661Z","exitCode":1}
```

## November 9 evening AI stack synchronization

The #82 reconciliation imports develop 78fd475 (#121 search and #84 delivery)
without changing the frozen AI evaluation or owner-output behavior. Complete
paragraphs from both parent ledgers and both module path sets are retained.
The first remote read used an incorrect source ref and then treated a fork
branch as an upstream branch; metadata confirmed the correct fork and pinned
SHA before review. No source or remote branch was changed by those reads.

A focused Vitest startup initially failed while renaming its sandbox temporary
SSR cache. Re-running with TEMP and TMP pointing to an ignored workspace
output directory passed all 105 focused AI/contract/search/delivery cases;
no assertion or test selection was removed. The normal full check then passed
all application tests, but the existing artifact-symlink security regression
could not create its Windows junction in this sandbox. This is the same
execution permission boundary recorded earlier, not an aggregate-check PASS.
The security test is retained unchanged. Lint, seven package typechecks,
context freshness and local documentation links passed separately; Linux CI
or a normal contributor terminal must establish the complete check.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-10T01:47:24.995Z","exitCode":1}
```

## November 9 evening Draft stack full-check boundary

The synchronized Draft source 5d26fc8 passes lint, seven package typechecks and
1084 application tests (four optional skips). Of 67 script tests, 66 pass;
only the unchanged artifact-symlink regression cannot create its junction in
this agent sandbox. The complete normal-terminal check remains to be supplied.
The focused 67 AI/contract/input cases and clean 21-case standard evaluation
already pass. This note does not claim live producer/report/model acceptance.

## November 9 final offline-evaluation environment

The frozen offline installation could not load missing package metadata from the
local cache. A normal frozen online installation then passed all 214 supply-chain
policy checks without changing the lockfile or dependency policy.

## November 9 evaluation CLI completeness correction

A bounded temporary probe selected one of the 21 frozen cases. Vitest exited
successfully while the generated report correctly said DEVELOPMENT_CHECK_FAIL;
the wrapper previously propagated only the process status. It now validates the
fresh report, frozen dataset/counts and unique passing records before returning
success. Three CLI regression groups failed before the fix; all five pass after.
The same partial-discovery probe now exits 1. The frozen test source was restored
byte-for-byte, and the complete 21-case evaluation passes.

## November 10 local outbox-capacity browser timing

During DIN-02.4 verification, the local Chromium case "a full outbox drops the
oldest events" stored 146 and then 477 of 505 events before its default 5 s poll
expired, failing both with and without the Compare result changes (stashed run on
the same machine). No tracking code changed; the cause is local write throughput
under this Windows machine's load, not a behaviour regression. The test was left
unchanged; CI remains the authority for that case. All Compare, picker, search,
menu, save and other tracking browser cases passed locally.
## November 10 Draft report-input compatibility synchronization

PR112 synchronizes develop085ecfd after PR107 and PR82 merged. The merge has
conflicts only in the shared context and append-only ledger. Both parent context
path sets and complete historical ledger paragraphs are retained. The shell
could not locate RTK, so native PowerShell commands use the existing pinned
Node/pnpm launcher; no engine, lockfile or dependency policy is relaxed.

The widened owner_report.v1 schema makes unknown pipeline freshness reachable
as is_stale=null. A new synthetic NORMAL-report regression reproduces the old
validator returning all three rates as available (20 existing cases passed,
one new case failed). The minimal guard now returns value-free missing metrics
for unknown freshness while preserving the original null metadata. Verified
fresh numeric zero remains available. The combined AI/report/contract suites
pass 122 cases, and all five inherited evaluation CLI completeness regressions
pass. The frozen 21-case oracle, CLI runner, report gate and reporting behavior
are not changed by this correction. Clean-source evaluation and aggregate CI
remain separate evidence; this does not establish the internal producer
identity/cohort/freshness handoff, live model/report integration or acceptance.

The synchronized `pnpm check` passes lint, seven package typechecks and all 68
application test files (1106 passed, four existing optional skips). Of 72 script
tests, 71 pass; only the unchanged artifact-symlink security test fails because
the Windows agent sandbox cannot create its junction. The full aggregate check
is therefore FAIL, not PASS. Separate lint/type/context/docs checks pass with 13
modules, ten handoffs and links in 56 Markdown files; frontend builds and Worker
dry run also pass. Matching-head Linux CI must establish the complete quality,
browser and database evidence without skipping or weakening any test.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-10T07:13:17.443Z","exitCode":1}
```

## November 10 AI report-to-core adapter development

The new seam suite initially failed because the consumer mapping export did not
exist (15 failing cases, one rejection case passing). After adding the pure
adapter, all 16 cases pass against the unchanged deterministic core. The adapter
binds explicit caller context and honors the shared complementary-suppression
projection; it never generates producer identities or restores hidden values.
An initial direct Biome check reported two test line-wrapping differences; the
formatter corrected those without changing assertions. Backend typecheck passes.
The frozen development oracle, shared contracts, producer SQL and model/API
behavior are unchanged. Final aggregate checks and pinned review are recorded
separately; this development result is not live producer or hosted acceptance.

The first context refresh rejected the expanded backend summary because it
exceeded the existing 1,000-character bound. The summary was compacted while
retaining the parent responsibilities and source paths; the checker bound was
not changed. Refresh and validation must pass before committing this candidate.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-10T18:47:51.902Z","exitCode":1}
```

The corrected context refresh passes with all 13 modules and ten handoffs.
`pnpm verify lint typecheck context:check docs:check` passes, including all seven
package typechecks and links in 56 Markdown documents. `pnpm verify build`
passes the frontend builds and Worker dry run, without deployment. `pnpm check`
passes 1,122 application cases (four optional skips) and 71 of 72 script cases;
its aggregate result is FAIL because the unchanged artifact-symlink security
test cannot create a Windows junction in this sandbox (EPERM). The test remains
intact. Linux CI must establish the complete aggregate result on the final head.

## November 10 published-menu refresh and browser verification

PR85 browser CI 42857040744 failed the detail-image fallback assertion: a real
DNS failure raced the explicitly dispatched error and consumed both fallback
steps. The test now uses a distinct valid data image and dispatches the first
failure synchronously, leaving no network error to race it.

Two new Chromium regressions failed before the rendering fix: publication swap
lost focused Search, and returning from a withdrawn dish had no focus target.
The swap now restores the equivalent visible control; a missing opener falls
back to the menu heading. Both regressions and all ten focused browser checks
pass. These use a synthetic source seam, not hosted integrity/delivery evidence.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-10T18:05:34.662Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-10T18:54:58.242Z","exitCode":1}
```
<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-10T18:06:48.247Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-10T18:57:05.858Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-10T21:12:23.770Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-11T10:49:17.398Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-10T18:07:11.221Z","exitCode":1}
```

The final focus regression also covers duplicate cards: restoration selects the
visible category opener instead of its hidden All copy. It failed before the
visible-match correction. A context summary initially exceeded the graph limit
and was shortened without dropping the live-release gates. The concurrent full
check hit a 20-second workerd loopback timeout; a separate unchanged rerun passed
all 1,121 unit and 72 script tests in 29.058 seconds. A concurrent default-worker
browser run timed out awaiting 500 persisted outbox records (306 observed);
single-worker verification is recorded separately rather than hiding that run.

All 111 browser checks then passed with one worker in 96.794 seconds, including
the unchanged outbox-capacity case and the three refresh focus regressions.
The high-concurrency failures are retained above; assertions/timeouts remain unchanged.

## November 10 AI consumer forward synchronization after PR85

Draft PR112 forward-merges develop e0eed262 without changing the AI adapter,
frozen evaluation or upstream published-menu source. Shared context combines
the separate backend and diner summaries, and both complete failure histories
are preserved. Structural lint, seven workspace typechecks, context and local
documentation checks pass.

The first direct targeted run failed before collecting any tests because the
sandbox denied a Vite SSR cache rename in the operating-system temporary
directory. Using a task-owned temporary directory permits test collection. A
parallel retry passes 171 cases but times out one unchanged upstream live-menu
dynamic-import assertion. No implementation or assertion was altered. A
single-worker rerun passes all 172 targeted AI/report/menu-state cases across
11 files, and all five evaluation-CLI completeness regressions pass. These
results do not erase the preceding failed runs or establish browser/hosted
acceptance. The known junction-limited aggregate check is not repeated; exact
head Linux CI remains required after pushing this synchronization.

## November 10 internal producer-constructor consumer test seam

Three added tests call the real owner report reader/private constructor with
mock SQL aggregate rows and observe its internal input to the real disclosure
projector. The first unchanged run passes all three. No production defect or
RED-to-GREEN production fix is claimed: the existing constructor intentionally
retains unknown freshness, so normal/zero/suppressed examples abstain in AI.

A separate controlled test-side probe falsely labelled only the captured
freshness copy as verified while the real projector still received the original
input. All three tests failed their null-freshness assertions as expected. The
test file was restored byte-for-byte and the production source was never
altered. This is assertion sensitivity evidence, not a failed production run,
SQL verification, authority proof or permission to enable live recommendations.

After restoration, all 52 scoped reader/input/adapter/seam cases pass across
four files. `pnpm verify lint typecheck context:check docs:check` passes, including
seven workspace typechecks and the existing 13-module/10-handoff graph. The
frozen standard evaluation is checked separately on the final clean commit.
The full junction-dependent aggregate, database and hosted checks are not rerun
for this test/documentation-only addition; final matching-head CI remains a
separate check.


## PR117 reconciliation and capture-reference validation — 2026-11-10

The reconciled package declared Zod in both backend dependency sections; frozen
installation rejected the resulting importer mismatch. Kept the existing exact
version in runtime dependencies, removed its duplicate dev entry and regenerated
the lockfile. A fresh frozen installation passed; supply-chain policy stayed enabled.

Five focused manifest regressions failed before the correction: missing source,
missing/blank/NUL capture evidence and invalid source digest were all accepted.
`backend/src/bundle-producer/request.ts` now requires the upstream T0 source hash
and capture reference. They stay private and do not establish authenticity or
approval. Focused tests pass after the fix. Eight actual CLI checks with a Python
`prepare_t0_bundle` asset and a disposable PostgreSQL instance passed in 14.805s;
no hosted data, resources or publication state changed.


## Published diner connection — 2026-11-10

Two focused regressions failed before implementation: the default loader rejected
valid hashed bytes, and publication suspension did not exist. A separate timer
regression proved collection did not stop at token expiry while refresh hung.
The loader now uses the shared exact-byte parser; explicit suspension retires
canonical/PostHog work without changing consent, and the expiry deadline stops
collection independently of refresh completion. Unit and focused browser checks
pass; release/hosted results are recorded separately.

Existing Wrangler login lacked Pages permissions (Cloudflare403/10000); refreshed
the previously authorized Worker/Pages scopes for the existing account using the
OS credential store. An unhandled Node tooling failure also emitted a Windows
UV_HANDLE_CLOSING assertion; no application or cloud mutation resulted. A nested
PowerShell environment assignment expanded in the outer shell; subsequent uploads
use an argument-array Node wrapper with the exact account in the child environment.
No supply-chain, browser or deployment protection was weakened.

The first full check also rejected `.env.example` in the context graph: that
index intentionally excludes environment-file paths. Removed the index reference
without relaxing its validator; the documented config example remains tracked.
Context/docs checks then passed. No runtime or fixture behavior changed for that correction.

Release reconciliation retained main's report setting and runbook. Its older
context also named the replaced console Input files; those obsolete references
were removed in favor of current TextField/UI paths. Source responsibilities and
all current main test labels/error history were preserved. Fresh full checks,
builds and disposable-database verification passed afterward. An initial PR body
used abbreviated field labels and failed the documentation gate; the exact
repository template labels were restored before the final CI run.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-10T22:13:05.031Z","exitCode":1}
```


<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-10T20:59:41.487Z","exitCode":1}
```


## November 10 narrow report release preparation

Main did not contain the owner-report route required by merged PR130. A narrow
backport preserves the existing report/contract implementation and excludes the
separate extraction release. Its copied database test uses main’s token(subject)
helper instead of develop’s newer token({sub}) signature; typecheck and the
SQL-backed HTTP suite pass after that compatibility correction. An initial lint
check rejected Windows line endings in the edited Wrangler config; formatting
and context refresh fixed it without changing bindings. The final full check
passed.

Wrangler was signed out and its optional secure Windows keyring helper was
missing. The pinned helper was restored outside repository dependencies, and
the existing scoped OAuth access refreshed into the OS credential store. No
credential was added to files or logs. Docker was started hidden for disposable
database tests; all nine unrelated containers remained stopped.


## November 10 evening AI consumer synchronization

Fixed develop96b8de1 includes the reviewed bundle producer, report CORS/release
records and exact-byte diner connection/publication-suspension work. This
forward merge resolves only shared context and append-only error-history conflicts;
both complete ledger tails and all parent source paths are retained. AI
runtime, production policy and the frozen evaluation source are unchanged.
New context records identify the exact synchronized source; refreshed hashes
do not establish hosted readiness. Verification results belong to this new
clean commit and are recorded in the handoff. No service, deployment, database
or provider action is performed by this synchronization.

The normal pnpm context-refresh entry attempted dependency synchronization
after the upstream manifest/lock metadata changed. Windows sandbox project-link
creation failed with EPERM before the context command ran. No dependency policy,
engine, lockfile or security test is changed. Direct pinned-Node context/docs
commands and the existing standard evaluation script provide bounded local
evidence; the normal aggregate/frozen-install lane remains for exact-head Linux CI.

Direct pinned-Node lint checks 351 files without fixes. Context validates all
13 modules and ten bounded handoffs, and local links in 59 Markdown documents
pass. Protected-source comparisons retain the previous AI runtime/oracle and
the exact new upstream producer/diner implementation. Standard clean-source
evaluation follows the merge commit; no full suite, database or browser run is
implied by this documentation-conflict synchronization.

## Extraction release observations retained during reconciliation

```json
{"kind":"automatic-check-observation","check":"docs:check","timestamp":"2026-10-30T22:29:37.257Z","exitCode":1}

## RES-02 October 31 local reconciliation checks

Initial context refresh rejected an overlong merged database summary; the summary was shortened while retaining both publication and canonical observation boundaries. A frozen dependency install stopped at pnpm project-registry symlink creation with Windows EPERM before tests ran; no application failure was established.

The project-local store avoided the registry-link step, but dependency linking still failed with EPERM. Direct script checks passed 54/57: the preview symlink fixture was denied, the database-launcher test could not resolve uninstalled Vitest, and the real pnpm invocation retried the denied registry link. Direct pinned Biome, context validation and documentation-link checks passed. Full TypeScript/application/database/browser verification is deferred to Linux CI; no tests or runtime protections were weakened.

## RES-02 public-menu integration response typing

At head 7299603, Linux CI run 41232592080 passed database and browser checks but typecheck reported TS18046 on approval, publication and public-menu response JSON in the public-menu integration case. The shared runtime declarations type Response.json() as unknown. Parse those three responses with MenuApprovalSchema, MenuPublicationSchema and PublicMenuResponseSchema, matching the existing command integration tests; keep real JWT, publication and withdrawal assertions. Scoped Biome, context/docs and whitespace checks pass locally. Exact-head Linux quality and database checks must verify the correction; no application contract changed.

## RES-02 November 1 context reconciliation

An initial merged backend summary exceeded the context validator's existing 1,000-character limit. The backend/database summaries were shortened while retaining develop's retrieval, extraction, canonical observation and new diner fixture/search boundaries. All develop nodes and their listed paths were preserved. The existing context validator, lint, typecheck, unit/script tests, builds and documentation checks subsequently passed; the real disposable PostgreSQL/workerd suite also passed. This supersedes the earlier local-install limitation for this reconciled tree and does not establish hosted publication acceptance.

<!-- automatic observation; not root cause -->
```

```json
{"kind":"automatic-check-observation","check":"docs:check","timestamp":"2026-10-30T22:29:52.505Z","exitCode":1}

{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-01T08:27:17.219Z","exitCode":2}
```

```json
{"kind":"automatic-check-observation","check":"docs:check","timestamp":"2026-10-30T22:30:16.255Z","exitCode":1}
```

```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-01T20:43:37.549Z","exitCode":2}
```

```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-01T20:49:13.351Z","exitCode":1}
```

```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-01T21:42:36.464Z","exitCode":1}
```

```json
<!-- automatic observation; not root cause -->
```

```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-07T17:47:21.301Z","exitCode":1}
```

```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-11T05:40:43.763Z","exitCode":1}
```

## Save-screen integration review — November 10, 2026

```json
{"id":"ERR-20261110-SAVE-REFRESH","status":"resolved","area":"saved-screen-publication-refresh","cause":"An open Saved screen retained old dish objects after a new publication was loaded, allowing a later opening to mix publication and dish revisions.","prevention":"Refresh the Saved screen from the new menu without recording another shortlist view.","sources":["frontend/diner/src/menu/menuScreen.ts","frontend/diner/src/save/saved-screen.ts"],"regression":"The browser case Saved uses the refreshed dish revision before opening its detail failed before the fix and passed afterward."}
```

```json
{"id":"ERR-20261110-SAVE-FOCUS","status":"resolved","area":"saved-screen-keyboard-removal","cause":"Removing a saved row replaced the focused control without assigning a new focus target.","prevention":"Retain keyboard position on a remaining row or the empty-state Browse menu button.","sources":["frontend/diner/src/save/saved-screen.ts"],"regression":"The keyboard removal browser case failed before the fix and passed afterward, including Undo recovery."}
```

```json
{"kind":"manual-verification-observation","area":"browser-resource-contention","observation":"The first eight-worker browser run passed 126 cases but timed out in the existing 500-event outbox-capacity case. A fresh two-worker complete run passed all 127 cases; the separate SDK configuration passed all nine cases. Resource contention is a hypothesis, not a confirmed cause."}
```

```json
{"id":"ERR-20261110-OUTBOX-CAPACITY-ASSERTION","status":"resolved","area":"browser-outbox-completion","cause":"The capacity assertion could observe 500 stored events before the remaining five asynchronous writes emitted their drop warnings, then fail an immediate warning assertion.","prevention":"Poll the joint observable state of 500 stored events and five dropped-event warnings with a bounded ten-second deadline.","sources":["tests/e2e/tracking-outbox.spec.ts"],"regression":"The unchanged full run reproduced 500 events with zero observed warnings at assertion time; the corrected browser assertion is repeated before final acceptance."}
```

```json
{"id":"ERR-20261110-EXTRACTION-WORKER-ROUTING","status":"fix-prepared-hosted-retest-pending","area":"staging-menu-ingestion","cause":"The API global fetch to the same-account extraction workers.dev endpoint returned Cloudflare error1042 before reaching the service; staging had no public-fetch routing flag.","prevention":"Enable global_fetch_strictly_public only for staging while retaining nodejs_compat and existing service/capability authentication.","sources":["backend/wrangler.jsonc","scripts/menu-ingestion-infra.test.mjs"],"regression":"The new config regression failed before correction and passed afterward (8/8 script cases). Hosted correction remains pending final release approval."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-11T06:52:22.494Z","exitCode":1}
```

```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-08T12:22:36.990Z","exitCode":1}
```

```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-08T12:29:44.200Z","exitCode":1}
```

```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-08T12:35:17.101Z","exitCode":1}
```

```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-08T12:40:54.175Z","exitCode":1}
```

```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-08T12:41:09.350Z","exitCode":2}
```

```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-08T12:42:43.238Z","exitCode":1}
```

```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-08T20:09:59.298Z","exitCode":1}
```

```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-08T20:11:32.256Z","exitCode":1}
```

```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-10T23:19:57.966Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"lint","timestamp":"2026-11-10T23:19:57.966Z"},"status":"resolved","cause":"Merge resolution in backend/src/index.ts and backend/src/index.test.ts placed import names out of alphabetical order.","prevention":"Organize imports with biome check --write after manual merge conflict resolution.","regression":"pnpm lint passes cleanly across all 354 files."}
```

```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-10T23:25:09.183Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"test:db","timestamp":"2026-11-10T23:25:09.183Z"},"status":"resolved","cause":"Initial invocation of test:db failed because Docker Desktop daemon was not yet running at the docker socket.","prevention":"Ensure Docker Desktop daemon is started and responsive before running database test harness.","regression":"Docker Desktop daemon launched and verified via docker info; test:db verification runs in CI."}
```

```json
{"id":"ERR-20261111-ORDER-TIMESTAMP","status":"resolved-locally","cause":"Calendar overflow timestamps passed regex and were normalized by Date.UTC before the original invalid string reached PostgreSQL; one bad row could roll back a mixed import. Missing route archive bindings also allowed an import without retained bytes.","prevention":"Validate calendar/time fields and PostgreSQL-compatible offsets before classification/SQL; require route storage before opening a database connection.","regression":"Six invalid date/time/offset cases failed before correction and pass afterward. Real PostgreSQL mixed-row import accepts one row and quarantines one; missing-storage regression proves no database connection.","sources":["packages/contracts/src/order-outcome.ts","backend/src/index.ts","backend/src/order-ingestion/order-ingestion.integration.ts"]}
```

```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-10-27T06:22:34.246Z","exitCode":1}
```

```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-10-27T06:23:19.298Z","exitCode":1}
```

```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-10-27T06:24:02.218Z","exitCode":1}
```

```json
{"id":"ERR-20261111-INGREDIENT-SIDECAR","status":"resolved-locally","cause":"An unconditional bounded ingredient sidecar builder raised for upstream-valid long ingredients after extraction was saved; its context also accepted vision-model text as independent grounding. Existing tests relied on platform-default encoding.","prevention":"Common finalization records sanitized analysis unavailability while retaining extraction; vision markers abstain; fixture reads/writes explicitly use UTF-8.","regression":"Real 257-character ingredient failed with ExtractionError before correction and passes afterward; vision grounding regression failed exact_rule versus missing_evidence and now passes; early vision return writes an unknown review-only sidecar.","sources":["processing/src/peekaplate_processing/run_pipeline.py","processing/src/peekaplate_processing/ingredient_intelligence.py","processing/tests/test_workflow.py","processing/tests/test_ingredient_intelligence.py"]}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-11T08:14:09.388Z","exitCode":1}
```


## PR78 diner trigger integration and e2e reconciliation — 2026-11-11

Merging develop into the DIN-01 triggers branch produced a typecheck failure (a
missing teardownTracking declaration and a removed entrySourceFromSearch import) and
e2e failures. The screen now emits menu_viewed and dish_viewed itself, so specs that
send events by hand were counting the screen's events too. Tracking specs now load
?scenario=empty; the menu-states observer expectation is 2 (dimming and exposure);
the published-integrity withdrawal check counts only its own menu_viewed and requires
that no event of any type is sent or captured after withdrawal. No assertion was
weakened and no spec was skipped.

A single-worker full run once failed 18 tracking/delivery cases with deliveries stuck
at zero; their cause was not established, and a later single-worker run passed all
111. The full-outbox warning-count test also failed once under 8 workers and passed
alone, so it is treated as timing-sensitive under concurrency. Prevention: give
hand-driven tracking specs a page that emits nothing, and assert on event types, not
totals, wherever the real screen is loaded.

## DIN-01 trigger review — November 11, 2026

```json
{"id":"ERR-20261111-DINER-TRIGGER-LIFECYCLE","status":"resolved","area":"diner-consent-and-publication-attribution","cause":"The screen started clocks and cached exposure IDs even when live collection was disallowed; a publication swap also retained those IDs and omitted its readable menu event.","prevention":"Gate UI measurement, reset clocks/references at consent changes, record the refreshed publication and discard older exposure references.","regression":"Real Chromium consent-transition and dropped-exposure cases failed before correction; four synthetic live-screen cases pass afterward. The refresh case also checks matching new dish revisions and once-per-publication menu events. No hosted provider is called.","sources":["frontend/diner/src/menu/menuScreen.ts","tests/e2e/menu-triggers-live.spec.ts"]}
```

The first complete Chromium run passed 136/137 cases: the withdrawal fixture injected a second menu view after the new consent handler had already observed the readable menu. Removed that duplicate injection while retaining all-event post-withdrawal length checks. The complete rerun passed 137/137 in 1.4 minutes; the separate SDK/privacy configuration passed 9/9 in 10.4 seconds.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-11T08:47:40.684Z","exitCode":1}
```

## DIN-01 withdrawal fixture fake-time follow-up

Linux CI run 42990078738 passed quality and 136/137 browser cases; the withdrawal fixture saw zero canonical deliveries after a fixed fake-time advance on both attempts. The fixture waited in real time without advancing a batch timer that may be armed after asynchronous outbox initialization. It now first requires the synchronous PostHog menu capture, then advances fake time during the bounded canonical-delivery poll. Exact one-event counts and all post-withdrawal denial assertions remain unchanged. Local repeated publication/withdrawal checks and final CI establish the fix; no product runtime changed in this follow-up.

## November 11 local Save-screen browser timing (Compare sync)

While syncing #126/#127 with develop, the develop Chromium case "when storage is
blocked, Save works for the visit and sends no Save events" failed twice in full
local runs: a dish_viewed exposure (1 s timer) landed inside its no-events window.
It passed 3/3 when repeated alone, and no Save or exposure code changed in the
Compare work. "removing a dish on the detail shows Undo" also failed once with
"jsHandle.jsonValue: Test ended" from its console listener racing test teardown,
then passed 3/3. Both tests were left unchanged; CI remains the authority.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-11T11:51:00.081Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-11T11:59:55.115Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-11T12:03:29.832Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-11T12:05:43.616Z","exitCode":1}
```

## PR134 comparison review — November 11, 2026

```json
{"id":"ERR-20261111-COMPARISON-READER","status":"resolved-locally","cause":"An open rate and exposure count reconstructed a protected small opened cohort; comparison engagement incorrectly required compare_view entry instead of an ordered prior opening.","prevention":"Complementary suppression clears both-period opening-rate values/delta/count when either opened cohort is 1–9; comparisons follow established tenant/session/participant and producer-order rules.","regression":"Real PostgreSQL original reader: two failures and one pass. After correction the two regressions pass; expanded focused DB suite passes eleven cases, including the restored seventeen-session JSON fixture. Full runner passes 281 SQL assertions and 107 integration cases.","sources":["backend/src/comparison-report.ts","backend/src/comparison-report.integration.ts","tests/data05/comparison_privacy_cases.json"]}
```

The later PR134 branch no longer contained PR123 validation files. Restore only its five test/fixture/evidence files from reviewed a8cd00b, preserve develop code/context, and record new validation separately from historical results. Docker engine was stopped; Docker Desktop start restored it. Only disposable PeekaPlate test containers were launched and cleanup was verified.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-11T19:20:50.607Z","exitCode":1}
```

## PR142 independent integration review - November 11, 2026

The first full database run hit the existing five-second statement timeout in six comparison-reader cases inherited from develop; 108 other integration tests passed. An isolated eleven-case run passed in 2.80 seconds, so a standalone pass did not clear the combined-run failure. The reader now materializes its tenant/time-scoped live fact view once for both periods and linked-opening probes while preserving each period bound, ordering, consent-derived live facts and suppression rules. The full runner passes 298 SQL assertions and 114 integration cases in a 24.39-second integration phase; the local Worker smoke check passes. New HTTP coverage includes competing updates, historical receipt replay, conflicting reuse and dual-owner cross-venue isolation.

The shared context/error-ledger conflict was reconciled by preserving both branches and current PR134/123 validation, then refreshing affected fingerprints. Local port documentation now matches the authenticated fixture Worker on 8790. No hosted migration or deployment occurred. Review-only helper quoting/path mistakes were corrected with explicit file paths and script files; no runtime credentials were involved.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-11T19:29:09.584Z","exitCode":1}
```

The comparison SQL scope change also required updating both test clients that detect the aggregate query prefix. The independent DATA05 mock initially returned no rows for all nine scenarios; its dispatch marker was updated without changing expected values or assertions. The focused thirteen comparison/fixture tests and the full 1397-unit/74-script check now pass. Browser verification passes 137 Chromium and nine SDK/privacy cases; builds pass.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-12T02:46:47.511Z","exitCode":1}
```


## Owner auth integration - November 11, 2026

Local Chromium reproduced callback URL fragment retention, an invalid-result render mismatch and an existing-session logout after an expired confirmation exchange. URL-change handling, explicit invalid-result mapping and immediate error return correct those cases; the real-SDK unit/browser regressions pass. A stale confirmation-copy assertion was updated to require neutral account-existence wording. The current SDK local-scope sign-out removes its local session before server revocation. No passwords, tokens or mail links are recorded.

Independent review also identified stale recovery permission after cross-tab session replacement and a successful reset/sign-in remaining on the form. Both regressions failed before correction. Recovery now binds purpose to the exchange token, uses a separate in-memory SDK session, cancels on shared-session changes and rechecks that binding before update. A concurrent different-account switch test sends no password update. Successful sign-in clears callback rendering state. Eight SDK/browser journeys pass after correction. Initial fixture JWT/SDK-field assumptions and a formatting failure were corrected without relaxing expected user/password outcomes.


## Auth email editor - November 11, 2026

An editor replacement retained part of the previous HTML. A complete-source
comparison exposed the mismatch; the complete document was selected and pasted,
then compared before the corrected save and on reopening. No email was sent
from the intermediate source. Source equality, persisted preview and the actual
branded Gmail recovery email now pass. Use whole-document selection/paste and
verify copied source rather than assuming a generic editor set-value replaces
all Monaco content. No provider credentials, accounts or mail links are recorded.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-12T05:39:03.089Z","exitCode":1}
```

The auth documentation merge exceeded the context graph's 1,000-character node
summary limit. The console summary was consolidated while preserving recovery
purpose/session isolation, template sources and actual acceptance boundaries;
both recovery and signup handoffs were retained. `pnpm context:refresh` and
`pnpm verify context:check docs:check` now pass on the reconciled graph. This was
a documentation validation failure, with no application or provider behavior change.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-12T07:18:39.671Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-12T07:20:13.453Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-12T07:21:52.245Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-12T07:22:37.515Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-12T07:29:39.568Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-12T07:33:09.330Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-12T07:36:07.834Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-12T07:37:27.047Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-12T07:38:29.044Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-12T07:43:38.201Z","exitCode":1}
```


## Owner menu workspace — November 12, 2026

Local validation exposed and corrected: UUID/text parameter inference in the manual-draft INSERT; a row-lock attempt on immutable metadata without UPDATE privilege (replaced with a scoped advisory lock); stale automatic incomplete-job retries (now explicit); and a legacy text edit that could discard approved facts (now preserved, with a manual-origin fallback denied). Regressions exercise real PostgreSQL state, ownership, receipts, cancellation fences and snapshot preservation.

Test setup corrections: use the installed PDF loading task cleanup API, a real loopback document for Chromium network-origin checks, and pgTAP's schema-qualified overloads with its extension enabled in each transactional script. Browser JavaScript cannot read an unexposed CORS response header; the browser's successful cross-origin request and independent preflight/header assertions establish the boundary instead. An RTK shorthand routed a root script incorrectly; recorded checks use explicit proxy invocation and process exit status. No credentials, real menu data or hosted mutation were involved in these failures.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-12T08:00:17.419Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-12T08:24:41.362Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-12T08:37:09.613Z","exitCode":1}
```


<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-12T08:40:31.440Z","exitCode":1}
```

## Owner menu staging acceptance — November 12, 2026

Independent review found approval could use a historical extraction after a retry, and bootstrap could register against a changed job. A real database regression reproduced incorrect approval before the fix; current report/session pointers, job-first locks and registration-time revalidation now reject both cases. All 130 integration cases pass. A CI tracking test also armed delivery after its fixed fake-time advance; bounded clock polling preserves the assertion and passed five repeated browser runs.

Hosted migration and seven HTTP/CORS checks passed. Hosted staff checks did not execute: the dedicated account's email magic-link verification returned otp_expired, including a fresh dashboard-generated link. The account/password were preserved and its temporary synthetic permission restored to viewer. A rollback-only SQL probe stopped before writes because the dashboard role cannot SET ROLE peekaplate_runtime; no privilege expansion was made. Do not report those attempts as authenticated API or runtime-role acceptance. Shell helpers use files to avoid nested PowerShell variable expansion, and merge gates use the exact SHA returned by GitHub.

## Owner menu authenticated acceptance resolved — November 12, 2026

The earlier otp_expired verifier blocker was resolved by selecting the newest Gmail delivery explicitly. Gmail had cached/grouped repeated messages and hidden the fresh link under Show trimmed content; the refreshed newest message had zero visible sign-in links before expansion and one afterward. That complete link, verified once with its original type, returned a genuine session. No Auth settings, template, account or password change was needed.

Live acceptance then passed 53 workspace HTTP checks, 29 Chromium assertions, independent remote R2 PDF hash verification and three read-only Supabase postconditions. Approved facts stayed at9.00 after the working review changed to9.50; current viewer access denied the existing JWT. Both test sessions ended, the temporary local test page was removed, and normal Queues/DLQs remain paused. The earlier dashboard SET ROLE failure did not require a new grant; deployed API calls exercised the existing restricted connection. This supersedes the initial NOT RUN record, while real owner-screen, fresh provider and production acceptance remain separate.


## Owner CSV valid-zero correction — November 12, 2026

The PR131 serializer treated every non-NORMAL status as unavailable, so valid zero rates were blanked. Five visible-zero regressions failed with the expected numeric cell missing before the fix; explicit NORMAL/VALID_ZERO visibility now preserves zero while SUPPRESSED, NOT_MEASURABLE and MISSING stay blank. Existing signed-identity, source/venue and CORS cases are parameterized over the JSON and CSV routes, including attachment headers and membership-error responses. This is a local correction and does not certify hosted CSV or spreadsheet behavior.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-12T16:44:35.153Z","exitCode":2}
```

The first full check also caught strict indexed-access typing in the added test fixtures; the fixture assertions were corrected, and the complete type/unit/script/context/docs checks pass afterward.
## Diner first-consent dispatch — November 12, 2026

The compiled staging check after PR158 found the first menu_viewed in the canonical sender without a matching PostHog capture. The screen consent listener ran before the adapter listener, leaving the adapter on its old consent state during capture. Synchronizing from the current gate before capture fixes the ordering dependency. The actual-adapter unit regression failed before the correction; it and the SDK browser test now cover initial and renewed consent. Corrected hosted acceptance is pending approved release/retest.


## Owner auth resend and reconciliation — November 12, 2026

The provider adapter lacked the optional resendConfirmation method, so the live confirmation screen correctly hid Resend. The actual-SDK regression failed before the method existed; the adapter now calls signup resend with the exact confirmation callback and SDK-managed PKCE. Unit/provider browser checks cover the resent-link exchange, cooldown, throttling and sanitized errors. These use synthetic HTTP, not newly delivered real mail. Three document conflicts were reconciled by retaining both additive guide/error histories and current develop modules plus auth context; fingerprints are refreshed separately.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-12T20:07:34.810Z","exitCode":1}
<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-12T23:13:45.676Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-12T23:15:08.763Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-12T23:18:21.084Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-12T23:22:28.818Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-12T23:24:43.503Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-12T23:48:17.584Z","exitCode":1}
```

## Menu verification lifecycle and retention resolution — November 13, 2026

Independent review reproduced three failures on disposable PostgreSQL using the
restricted runtime role: retention without tenant context misclassified pending
originals, stale draft versions were accepted for verification, and approval
receipt replay returned a storage deletion action. Corrected with scoped locked
retention, expected content versions and effect-free approval retries. Photo
event sequencing and extracted-draft verification now use independent contiguous
streams; content edits/retries invalidate verification without mutating published
projections. Regression evidence: `backend/src/owner-menu.integration.ts` and
`backend/src/owner-menu-retention.test.ts`. Earlier counts below are historical;
current verification is recorded in PR #161. Hosted migration/deployment remains
NOT RUN for this change.

Transient observations during Phase 3 verification:
- `lint` (exit 1): CommonJS require syntax in initial test file. Resolved by standardizing ESM imports and running `biome check --write .`.
- `typecheck` (exit 2): R2 storage bucket type missing optional `delete` member in `backend/src/index.ts`, `verification_status` missing on `DishDraftRow`, and console package missing local contracts export references. Resolved with typed storage interface, updated `DishDraftRow` type in `backend/src/ingestion/repository.ts`, and local contract type mirroring in `frontend/console/src/owner-dashboard/menu-api.ts`.
- `test` (exit 1): `cleanupStagedMenuPhotos` early-exit guard incorrectly treated `promotedRetentionDays: 0` as disabled. Resolved in `backend/src/owner-menu-retention.ts` by checking `promotedRetentionDays !== undefined`. Regression verified with `backend/src/owner-menu-retention.test.ts` and `backend/src/owner-menu.integration.ts`. Full test suite (86 test files, 1,417 tests) and all repository checks pass.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-13T07:01:38.677Z","exitCode":1}
```

## 2026-11-13 compare-result first cold run

- Check: `pnpm exec playwright test tests/e2e/compare-result.spec.ts tests/e2e/compare-picker.spec.ts --project=chromium` on feat/s3-din-02-4-compare-result after adding Compare allergen icons.
- Result: one `toEqual` deep-equality failure on the first run after the change; the next two full runs and a `--repeat-each 4` run (36/36) passed.
- Cause: not confirmed. Most likely the first cold Vite dev-server load of the new icon modules.
- Prevention: rerun once before treating a single cold-start failure as a regression; keep the network test's allowance limited to bundled `/assets/icons/*.svg`.
<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-13T21:45:13.883Z","exitCode":1}
```

## DATA-12 review corrections — November 13, 2026

```json
{"id":"ERR-20261113-DATA12","status":"resolved","area":"owner-report-window-and-evidence","cause":"Owner SQL included events at the report end despite end-exclusive panel semantics. Two mocked opening cohorts were impossible; evidence also inferred hosted synthetic provenance and fixture execution from unrelated local tests.","prevention":"Use half-open report SQL and real database boundary tests; keep opened-session counts consistent with openings. Distinguish aggregate-row serialization, canonical fixture integration and hosted provenance. Keep freshness unknown without a trusted pipeline signal.","sources":["backend/src/owner-report.ts","backend/src/comparison-report.integration.ts","backend/src/owner-report.data12-reconciliation.test.ts","tests/data12/reconciliation_findings.md"],"regression":"Exposure-at-end and checkpoint-at-end regressions failed before the two SQL corrections and passed afterward. Corrected zero-opening and timing assertions pass. Final commands/counts are recorded in PR167.","limit":"An initial combined run collided with browser port 5173; the new boundary dates also overlapped existing comparison fixtures. Separate those services and date windows before relying on the full integration result. Hosted provenance and DATA-12 acceptance remain pending."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-14T04:48:52.016Z","exitCode":1}
```

```json
{"id":"ERR-20261113-OWNER-PREVIEW-MERGE","status":"resolved","area":"preview-build-verification","cause":"An initial conflict-resolution test assumed two React banner literals were contiguous in built JavaScript.","prevention":"Assert synthetic and illustrative labels separately while checking all existing/new demo entries are excluded from normal builds.","regression":"The three preview-build controls and pnpm check pass after preserving all three demo pages. Browser states fit 320/390/1440 pixels."}
```

```json
{"id":"ERR-20261113-OWNER-DIALOG-FOCUS","status":"resolved","area":"owner-onboarding-accessibility","cause":"Publication removed the opener, so native dialog dismissal left keyboard focus on the page body.","prevention":"Close the native modal before explicitly focusing the stable owner-content target for both dismissal paths.","sources":["frontend/console/src/owner/PublishSuccessDialog.tsx","tests/e2e/owner-onboarding.spec.ts"],"regression":"Real Chromium button/Escape focus assertions failed before correction and passed afterward. A draft browser probe also used nonexistent sample keys; corrected to the actual fresh/submitted options before evaluating setup behavior."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-14T05:04:12.523Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-14T05:06:18.153Z","exitCode":1}
```

## Report source correction — November 13, 2026

```json
{"id":"ERR-20261113-REPORT-SOURCE","status":"resolved","area":"console-report-source","cause":"Hook state survived source changes, leaving fetched values labelled as the saved synthetic sample.","prevention":"Reset request identity during render; select the saved report explicitly and reject late responses after cleanup.","sources":["frontend/console/src/owner-dashboard/report-data.tsx","tests/e2e/owner-report-api.spec.ts"],"regression":"Chromium live-to-saved assertion failed before correction; all five report browser cases pass afterward (11.9s). The harness initially used named imports for Vite CommonJS interop; corrected to actual default exports before reproducing the defect.","limit":"Intercepted browser requests use a stand-in token; hosted auth and provenance remain separate."}
```

## November 9 AI preview dependency setup boundary

The new synthetic preview worktree's normal frozen install stopped at pnpm's
project-registration symlink with Windows EPERM before workspace dependencies
could be linked. The one added contracts dependency is a local workspace link;
no external package, engine, lock version or installation policy is changed.
Formatting and lint can use the already installed toolchain; direct context
refresh/check and documentation-link checks also run without installation.
Typechecking, unit/browser tests and builds are NOT RUN for this candidate until
normal installation is available. No test is removed, skipped or weakened to
bypass the sandbox limitation.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-10T01:41:35.066Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-10T01:42:35.891Z","exitCode":1}
```

## November 9 AI preview review corrections

Normal dependency installation was completed in the contributor terminal. The
first child full check passed lint/typechecks but localhost JWKS reads failed
with EACCES; the root's permitted recheck passed all 998 application tests
(four skipped). Root script verification then exposed a genuine new regression:
the broad contracts barrel brought unrelated PostHog schema strings into the
standalone demo bundle. The existing no-analytics artifact regression is kept.
A public owner-ai export now exposes only the existing AI schemas; the console
uses that subpath without changing any wire contract or external version.

Independent correctness review also found that slicing offset-bearing report
bounds to a date under a UTC label displayed the wrong day and discarded
intraday times. Three regressions fail against the old date-only display and
pass after UTC normalization: both offset directions crossing midnight and a
same-day intraday window. All 16 focused preview unit cases now pass. Original
dateTime values remain intact; there are no new result statuses or effects.

The context update guard rejected an overlong contracts summary before writing;
the same narrow export handoff is now recorded within the existing cap. Final
aggregate/script, actual browser and build results still need the root recheck.
The sandbox junction regression remains unchanged and is not bypassed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-10T01:48:45.851Z","exitCode":1}
```

## November 9 preview final local verification boundary

At implementation 69e2060, the 16 focused component cases pass, including three
UTC offset/intraday regressions. Normal lint and seven package typechecks pass.
The full application suite passes 1001 tests (four optional skips); 66 of 67
script tests pass, including the unchanged no-analytics preview-build check.
Only the existing artifact-symlink regression cannot create its junction in the
agent sandbox. No test, engine or lockfile security policy is weakened.

Browser setup initially lacked the pinned Chromium runtime and attempted to
write Wrangler logs/registry outside the workspace. Installing the official
Playwright Chromium runtime to ignored outputs and using Wrangler's supported
local log/registry paths resolved startup. All three unchanged preview cases
then report passing assertions (desktop six states/no API requests, narrow
mobile drawer and keyboard/scoped axe). The Windows process teardown did not
return, even in a console-only local harness; it was interrupted after the
assertions and local servers stopped. This is not a normal browser-command
completion. The first ignored focused config was inside the runner-cleaned
output directory; moving it outside that directory resolved its launch cwd
failure. Temporary harness files are not part of this change or CI.

The final frontend/Worker dry-run build passes. A normal-terminal full check
and standard three-server browser command are still required before pushing
this candidate. Final visual inspection confirmed the component mounted in
the existing desktop panel with its synthetic label and UTC time window;
manual device/screen-reader and full shell design acceptance remain separate.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-10T03:25:04.862Z","exitCode":1}
```

## November 9 late parent-drawer integration

The preview branch now includes parent #105 dcb6fd4. Its sole App.tsx conflict
keeps the parent ModalDrawer wrapper and the existing synthetic aiPreview in
both ChatBox ctxBar slots. The parent drawer implementation, CSS and two
keyboard browser regressions are inherited unchanged; shared result schemas,
fixtures, formatting and application behavior outside this mount are unchanged.

The initial inline context helper stopped before writing because a shell quote
split its source. Running the same guarded update from a standalone helper
preserved the bounded context graph and refreshed its fingerprints.

On the synchronized candidate, the 16 component cases, lint, seven package
typechecks, context freshness, documentation links and frontend/Worker dry-run
build pass. The full application suite passes; only the unchanged artifact
junction security regression remains unable to create its test link in this
agent sandbox. Its automatic observation is retained and the test is unchanged.
A complete Linux CI or normal-terminal full check plus the three preview and
two modal-drawer browser cases are required before requesting re-review.
Earlier passing checks at ba0a19d do not verify this integration. Both PRs #112
and #124 remain Draft; AI-01 remains In Progress with existing integration and
visual-review ownership. No extra scope or delivery date is assigned.

## November 10 AI preview screen-context handoff

The reusable component formerly rendered every schema-valid result without
checking the report selected on screen and always included fictional-demo copy.
The expanded component suite reproduces these gaps before the implementation:
20 cases fail and eight pass. The component now requires the expected venue and
exact window before showing either wire status, with optional comparison of a
report ID already known to the caller. Missing or malformed runtime context
fails closed. The synthetic wrapper retains all fictional notices and passes
its fixed context; no public report ID is invented or live source connected.

All 28 component cases pass after the correction. The first strict typecheck
also caught test-helper inference, an invalid never-spread test cast and an
exact-optional-property mismatch in the private render props. Explicit context
typing, a checked expected-error runtime regression and an undefined-aware
private prop resolve those without weakening result-call requirements. Console
strict TypeScript now passes. App.tsx, ModalDrawer, public result contracts,
deterministic validation and both existing mounts are unchanged. Full browser,
build and final-head evidence are recorded separately, not implied by unit tests.

Lint, seven workspace typechecks, context/documentation checks and the normal
frontend/Worker dry-run build pass on this correction. The standard five-case
browser command did not reach test execution: local web-server startup stopped
reporting progress before readiness, and the bounded attempt was interrupted.
It is NOT RUN evidence for those cases, not a passing run or an established
component defect. A task-local console-only harness may verify the unchanged
preview/drawer assertions separately; the repository's three-server CI config
and all test assertions remain intact. Final results belong to the exact-head
handoff and do not establish live report, authorization or design acceptance.

## November 11 AI preview synchronization with the compact owner panel

The focused Playwright command waited for console-server readiness and was
stopped before the five preview/drawer cases started. A separate Chromium
smoke loaded the built preview assets through browser request interception.
At 1440px it confirmed the 360px panel, the keyboard selector and all six
synthetic states. At 390px it confirmed the preview in ModalDrawer, focus
containment, Escape and opener restoration, and a result without horizontal
overflow. The smoke observed zero fetch or XHR requests. The repository's
Playwright cases, including the scoped axe check, await CI on the merge revision.

Direct context/docs checks, Biome, console TypeScript, 33 component/contract
tests, and both normal and preview console builds pass. The preview build
contains the dashboard demo, and the normal build excludes it.

## PR144 fixture preparation review - November 11, 2026

The standalone DATA06 suite passed thirteen tests, but the default Vitest discovery returned an empty array and normal CI would not execute these cases. Four new files also failed Biome formatting, and the PR verification section lacked the required exact-command status entries. DATA06 paths are now included in normal test/typecheck commands; formatting and PR evidence are corrected. The expanded fourteen fixture tests pass; deliberate empty descriptive and missing suppression-status mutations fail at their assertions. One selected real local Worker/PostgreSQL owner-report journey passes; this is supporting report evidence, not an absent DATA06 producer. No provider request, hosted migration or deployment occurred.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-14T06:15:42.376Z","exitCode":1}
```

```json
{"id":"ERR-20261113-AUTH-CHECK-CACHE","status":"resolved","area":"local-auth-verification","cause":"The restricted execution environment redirected browser/Corepack caches, preventing a standalone renderer and a build command from starting normally.","prevention":"Use the existing installed Chromium executable for isolated HTML rendering and the authorized normal runtime for existing auth/build checks; do not install new dependencies or weaken tests.","regression":"Four local email render checks and the same provider/build checks pass. A stopped readiness attempt executed no provider assertions; it is not counted as a passed run."}
```

## Restaurant URL preparation: local Pages routing

Initial new browser checks used non-existent failure headings, then a status
locator matching both the menu and analytics notice. Assertions now use the
existing state text; these were test-authoring failures, not product defects.
The first local Pages readiness URL returned 404, so readiness now checks
/diner/. The pinned workerd binary supports compatibility dates through
2026-10-13; the local harness uses that supported date rather than today's date.

Actual Pages testing rejected trailing-slash rewrites back to /diner/index.html
as loops. An outside .html shell initially produced a 308 clean-URL redirect,
which lost the restaurant pathname and displayed unavailable. Rewriting to the
outside shell's extensionless URL fixes the cause. The browser checks assert
the unchanged address, real built CSS/JS, reload, canonical/alias reads and
unknown/tampered/withdrawn states. Six local Pages/Chromium checks pass; hosted
domain, owner flow and real tracking remain NOT RUN. No DNS or deployment changed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-14T07:23:24.731Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-14T07:29:43.921Z","exitCode":1}
```


Restaurant URL follow-up: bounded context summaries were shortened to satisfy
the graph validator. Corepack's initial fetch was blocked by sandbox networking;
the approved recheck completed using the pinned runtime. After adding the final
regressions, a check observed stale context before its refresh; fingerprints were
refreshed after all source edits. These are preparation/tooling observations, not
hosted application failures. Eight actual local Pages browser cases now pass,
including directory JSON serving and trailing-slash URLs. A delayed-directory
cancellation regression and the existing menu checks also pass. No cloud state changed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-14T08:34:00.540Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-14T08:35:16.211Z","exitCode":2}
```

Automatic diner-link preparation: the new pgTAP table assertion initially used
the two-argument overload, which interpreted the schema as a table name. The
schema-qualified three-argument assertion now passes with all 320 SQL checks.
The concurrent-publish test's evolving command array needed an explicit element
type under strict TypeScript. Context summaries were shortened to the graph's
bound. After these test/documentation corrections, pnpm check and the real
139-test Worker/database run pass. Seven local Pages and eleven existing diner
browser cases pass. Hosted publication and custom-domain acceptance are pending;
no provider calls or production changes were performed by these local checks.
The dedicated URL-allocation fault injection now verifies rollback of every
publication/event/receipt/outbox write and a successful identical retry: all
140 Worker/database tests and 320 SQL assertions pass. GitHub initially denied
push/PR creation because the operator email was unverified; after verification,
the branch and draft PR #176 were created. No GitHub protection was bypassed.


## ERR-20261114-OWNER-WORKSPACE — resolved integration findings

The new workspace browser check exposed the reused sidebar outside a landmark, low-contrast brand text and an ambiguous implicit restaurant-select label. The sidebar now uses a labelled aside, the live workspace uses the existing readable text token, and the select has an explicit unique label association. The same Chromium selection/accessibility regressions now pass (10/10 workspace cases, 11.0s). No design facts, restaurant status or permission were invented.

The first browser run overlapped source formatting/HMR; a later provider run overlapped the database runner's local-server smoke on port 5174. Those harness launches were stopped; database and browser suites were then run sequentially. Restricted-role SQL/workerd checks passed 320 assertions and144 integration tests; the provider suite passed10/10 in23.8s. Use separate server windows and finish source mutations before browser verification. Two documentation patches also rejected a guessed empty heading before writing; use exact inspected anchors or a bounded append helper instead. No product failure is inferred from those harness/patch errors.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-14T19:49:03.988Z","exitCode":1}
```


## ERR-20261114-OWNER-REPORT-SEAM — resolved

The first candidate renamed the standalone report token getter while an existing browser suite matched its exported name to inject a synthetic token. The older suite reproduced three setup failures (token seam did not apply); its other39 cases passed. Restore the existing getOwnerAccessToken export/default while retaining the live workspace's explicit actor-bound getter. All5 report browser regressions then passed in14.4s. The expanded workspace suite passed12 cases in12.3s, including real-SDK refresh and delayed identity after cross-tab sign-out. No default fixture or token is used by the real workspace.

The initial context refresh exceeded the console summary's documented1000-character bound, and a check ran before the final fingerprints were ready. The summary was bounded and the stable repository check then passed. No runtime defect is inferred from that documentation sequencing failure.
<!-- preserved QA-02 dependency check observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-13T18:43:51.688Z","exitCode":1}
```



<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-12T19:09:01.720Z","exitCode":1}
```


## Diner tracking release preparation — November 12, 2026

The first preparation check passed code, types and unit/script suites but correctly rejected the stale diner context after promoting PR78 files. The diner summary and source paths now describe the promoted boundary; fingerprints are refreshed before the final check. No runtime workaround, provider request or hosted mutation was involved.

## Diner first-consent dispatch — November 12, 2026

The compiled staging check after PR158 reproduced an initial menu view in the canonical sender with no matching PostHog capture. The menu's consent listener was registered before the adapter's listener, so it emitted while the adapter still held the previous consent state. Synchronizing the adapter from the current shared gate immediately before capture fixes the ordering dependency. The real-adapter unit regression failed before the correction and passes afterward, including re-consent; the SDK browser case now uses the same listener order. Corrected hosted verification remains pending release approval.

The first external smoke harness used the default headless user agent and the SDK correctly filtered all its events as bot traffic. Reusing the repository's Desktop Chrome profile isolated the actual first-event defect. No raw payloads, credentials or private provider traffic are stored in this record.


## Narrow restaurant URL staging release

PR174 promotion resolves context/package/error-ledger conflicts against main, keeping its unrelated release state. Routing-only paths are carried forward. Source preparation already reproduced and corrected Pages clean-URL rewrite loops and canonical redirects; this candidate must repeat local checks and hosted static routing before acceptance. No registrar or .io change is included.

Automatic restaurant URLs: main release includes only the reviewed publication/link/routing slice. Local source checks pass; exact-main release checks and hosted acceptance are tracked separately. No unrelated develop features, production DNS, .io or provider changes are promoted.

The additional real database allocation-failure test verifies complete publication rollback and retry. Source branch results: 320 SQL assertions and 140 Worker/database tests pass.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-14T20:27:48.761Z","exitCode":1}
```

## 2026-11-14 — narrow owner-workspace release preparation

- Resolved local tooling: root `pnpm exec wrangler` could not find the package-local
  CLI; rerunning from `backend` used the pinned Wrangler successfully. No deployment
  happened during this failure.
- Resolved local tooling: inline PowerShell backticks corrupted a context-reading
  expression. Moved the helper to an external Node module and used JSON boundaries;
  context refresh then passed. No credentials or runtime behavior were involved.
- A preparation assertion correctly rejected copying the whole backend context
  node, which referenced unrelated develop-only modules. Added only workspace
  paths to the existing main backend node and kept the wider release excluded.

The first release database run passed 235 SQL assertions and 110 integration
tests, then the unchanged local demo command timed out. An isolated identical
command and a complete rerun passed. The transient cause is unconfirmed; no
timeout was raised or runtime workaround added. Separately, two deliberate
negative controls reproduced the existing inclusive-end report defect; the
merged half-open query passed both actual PostgreSQL cases.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-14T20:35:08.044Z","exitCode":1}
```

## 2026-11-14 — Pages clean auth callbacks

Hosted static verification found Pages returning 308 from both configured
`.html` callback entries to their extensionless paths. The live entry and parser
recognised only `.html`, so a real confirmation/recovery return lost its purpose
and code. Added exact same-purpose aliases in one shared matcher. Unit and real
SDK/browser regressions reproduce the old failure; wrong-purpose, query/fragment
and path checks remain strict. No Supabase allowlist or credential policy changed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-14T23:34:03.526Z","exitCode":2}
```

## 2026-11-14 — Read-only ingestion verifier false acceptance

Nine focused regressions reproduced missing/failed/foreign-record acceptance,
unpaired report versions, wrong viewer probe, unsupported provider accounting,
and unsafe evidence/origin handling. The verifier now fails closed, binds source
and producer identities, rejects redirects and reports upstream calls as unknown.
The real Worker/PostgreSQL regression covers the owner, viewer and cross-venue
routes. Its initial typed fixture omitted required nullable fields; those fields
were restored to match the production contract. Final typecheck and checks passed.

## Ingredient icon preparation — November 12, 2026

Initial environment discovery found no system Python pydantic; tests use the existing isolated Python 3.12 environment (pydantic 2.14.3, Pillow 13.0.0), not the frozen deployment environment. The first eight-case icon run exposed trailing whitespace in the new empty-ingredient synthetic fixture: DishDraft stripped it while source offsets retained it. The fixture now supplies explicit nonblank unknown-ingredient text; source validation remains strict. Ingredient tests (23), review-candidate tests (17) and full Python suite (526) pass. Initial branch setup could not fast-forward main to develop; a new clean task branch was based directly on the fetched develop SHA before edits. No existing work was discarded.

Ingredient icon review found a corrupt, deeply nested catalogue JSON could raise RecursionError rather than fall back to text. Catalogue reads now normalize this to ValueError; the new regression and all 24 ingredient tests pass. Initial pnpm checks were blocked by system Node 24.14 and automatic dependency installation without network access. Using installed Node 24.16 and disabling only automatic dependency installation allowed the dependency-free repository context/docs verification commands to pass; no check itself was disabled.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-13T07:35:35.800Z","exitCode":1}
```

## Ingredient illustration generation — November 12, 2026

The original fixed artwork vocabulary prevented coconut generation. Artwork identities now support bounded explicit new phrases without adding food-classification rules. Actual coconut generation used the built-in tool; the Gemini adapter has no configured key and is tested with a mocked HTTP response only. 536 Python tests pass in the existing non-frozen environment; 33 focused tests also pass after draft-binding changes. Context validation caught a summary exceeding its bound; concise wording fixes the documentation without changing behavior.

Generation review found valid JSON with non-object provider fields could raise AttributeError and stop the batch. Explicit envelope/candidate/content/part/image type validation now returns a sanitized failed job; malformed-shape regression verifies remaining ingredients still run. Focused ingredient suite passes 34 tests.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-13T08:18:46.464Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-13T08:20:15.323Z","exitCode":1}
```

## Diner ingredient integration verification — November 13, 2026

The first typecheck caught unchecked indexed access in the generated catalogue resolver and an optional test error handler. Both now have explicit guards. Focused menu tests exercise missing mappings and failed-image handling. The first local browser run could not bind port 5173 under restricted execution (EPERM); rerun with local server permission. No food-review command was changed.

Follow-up: full JavaScript tests initially failed when authentication fixtures could not bind local ports; the permitted rerun passes all 1,423 unit and 74 script tests. The normal browser runner found port 5173 occupied. A temporary copy of the two targeted browser cases used only port 5283 and the diner server; both pass. The first temporary config was mistakenly placed under Playwright's cleaned output directory and found no tests; moving it outside that directory fixed the runner setup. Temporary runner files were removed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-14T06:21:04.472Z","exitCode":2}
```

## Automatic ingredient artwork delivery verification — November 13, 2026

The initial integration-test typecheck rejected direct access to unknown JSON responses. The test now validates responses with shared artwork schemas; typecheck, unit/script tests and builds pass. Docker is unavailable on this host, so real PostgreSQL assertions are wired into the existing CI database runner rather than claimed as local passes. The browser refresh test uses a temporary diner-only port-5283 configuration; it passed and temporary files were removed.

Independent review found that hosted PNG validation rejected transparent indexed PNGs accepted by the importer. The backend now accepts alpha-channel or tRNS transparency and validates bounded chunk structure; Python and backend regressions preserve the exact reviewed indexed bytes. Both focused checks pass. Earlier PR CI failed only its description-label check; the updated description is validated with `checkPullRequest` before upload.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-14T23:55:57.240Z","exitCode":1}
```

## 2026-11-14 — Ingredient artwork cleanup/approval race

A real PostgreSQL regression paused cleanup after its old-object HEAD, completed
the approval's initial upload, then let cleanup delete before the approval took
its blob lock. Approval committed a missing object. Phase C now verifies/repairs
exact bytes under that same transaction lock, after authorization, replay and
version checks. The interleaving and repair-failure rollback tests cover the fix.
This final R2 operation intentionally stays inside the transaction; session-level
locks are unsafe to assume across pooled Hyperdrive transactions. A Windows
Python fixture also used the default code page for Unicode JSON; it now writes
UTF-8 explicitly. An intermediate fixture indentation edit was corrected before
the passing Python rerun. No hosted objects or provider calls were used.

## 2026-11-14 — Order restore reconciliation review

The actual Windows CLI exited zero without validation because its manually built
file URL did not match import.meta.url. pathToFileURL fixes that entrypoint; the
documented transform-types flag plus the existing Node resolution hook now loads
the real restore function, including source-only .js-to-.ts contract imports.
The child-process loader regression verifies the real freeze check is reached.

A PostgreSQL regression reproduced duplicate audit insertion on repeated restore:
FOUND referred to the last DELETE rather than the request lookup. Explicit row
identity fixes both existing/missing request cases. Cutoff and exact-key protection
preserve later authorized imports during historical deletion replay. An execution
is bound to its first operator to preserve immutable intent/completion identity.
Tests use disposable PostgreSQL and synthetic storage; no hosted purge occurred.

Reconciliation with the artwork scheduler exposed an obsolete storage variable
and a cleanup guard requiring an unnecessary put method. The scheduler now passes
the order bucket explicitly and permits its existing list/delete retry contract;
the scheduled retry and artwork-isolation tests pass. The bounded context summary
was shortened before fingerprint refresh. No behavior was accepted from a merge
without type and regression checks.

The final restore/checker regression exposed original receipt counts being
replaced by counts from a partial restored snapshot. Reconciliation now requires
and validates the original completed receipt in SQL, preserving its executor and
counts; restore-run counters remain separate. Checker remaining-data checks use
the same cutoff and exact newer batch keys. The real PostgreSQL partial-snapshot
restore followed by independent verification now passes without deleting the
newer import. The new required receipt also needed an existing direct-SQL test
fixture updated; its earlier failure was an obsolete fixture, then rerun passed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-15T00:20:30.553Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-15T00:32:08.133Z","exitCode":1}
```

## QA-02 reference integrity preparation - November 13, 2026

The initial lint observation was JSON formatting in the new draft synthetic
reference. Formatting was applied and the manifest hash refreshed before any
prediction run; pnpm check subsequently passed. Historical menu keys were unchanged.

Independent review reproduced source/reference check-then-read replacement and
rejection of an explicitly qualified single-price null. The validator now hashes
and parses the same bounded byte snapshots, and supports qualified null scalars
with an explicit reason. A CLI regression also replaced an unhelpful generic
pending-review failure with a controlled reason, without exposing private input.
The 18 focused tests and 536-test offline Python suite pass. See
processing/tests/test_qa02_reference.py and processing/eval/qa02/EVIDENCE.md.
Integrity checks do not certify source truth, reviewer identity, model quality
or hosted acceptance; the example's independent review remains pending.

## Source/scorer integration preparation — November 14, 2026

The isolated integration branch initially lacked a Git committer identity. The dependency merge was retried with the authenticated contributor's public noreply identity supplied only for that command, without changing global or shared repository identity settings. Current develop and PR169 had competing bounded context histories and append-only error entries; integration retained develop's recent handoffs and both historical error sequences. Runtime/provider behavior was not changed by this setup.

## Source/scorer runtime and draft metadata — November 14, 2026

The isolated worktree's first offline dependency sync could not discover Python3.12 on PATH. Supplying the existing pinned CPython3.12.12 interpreter explicitly created a separate environment and installed62 cached packages offline; the shared runtime and user checkout were not changed.

PR181's initial CI43640010150 failed only its existing PR-documentation guard: the draft body used `Specification` instead of the required `Spec, issue, or ADR` label. Correcting the body triggered a newer automatic run43640383806, which passed onb1b62c17039a8b570be87b0108fa0b56feff35a1. No manual rerun or extraction-code fix was needed. That result covers the initial specification/dependency commit, not the new scorer implementation subsequently prepared locally; preserve the original failed record.

## Strict scorer focused verification — November 14, 2026

The first combined guarded QA-02 reference/scorer run passed38 tests in4.193s with no network attempts. The changed source-plan JSON initially failed the existing Biome formatter on compact-array layout only; the repository formatter corrected that new file without semantic or source/hash changes. These synthetic checks are not real-menu accuracy, frozen-reference approval or hosted acceptance. New verification uses only the isolated worktree; real source material remains private.

The added actual-CLI argument regression initially failed two subcases: argparse exited2 before reaching the scorer's sanitized JSON handler. Argument parsing now uses a private controlled-error parser inside that handler; the consumer test requires a nonzero result, structured failure JSON, empty stderr and no private marker. The focused module-CLI test passed in5.334s after correction, without changing field-scoring semantics.

The isolated Node workspace initially lacked an invokable pnpm launcher and the offline metadata cache lacked the newer Supabase package records. Exposed the existing pinned pnpm11.25.0 launcher with its required owner execute permission, then completed a normal frozen-lockfile installation. All222 supply-chain policy entries passed; no engine, lockfile or supply-chain guard was disabled. Registered context/docs checks then passed (13 modules,10 handoffs,71 Markdown files); the changed source-plan JSON also passed its narrow Biome check.

## Strict scorer pinned review and CI corrections — November 14, 2026

Two independent static axes reviewed d9d35e8→5bd9ee0. Standards found no supported documented breach or material smell. Spec found two P2 defects: omitted association rows were indistinguishable from explicit reviewed extras, and a ready segment could mask failed/skipped/error-bearing segments sharing the page. Two public-interface regressions produced four failures in0.029s before correction. Separate unresolved counters/dispositions and full individual segment diagnostics with partial/failure/skip flags correct both defects without dropping reference or prediction denominators. The combined guarded QA-02 reference/scorer run then passed39 tests in5.569s.

CI43643187078 on5bd9ee0 ran556 Python tests and failed two subcases only because the new CLI test over-specified completely empty stderr. A PDF/ONNX dependency emitted a non-sensitive host-device discovery warning on the GitHub runner. The test now asserts the actual contract—nonzero structured failure JSON and no private source paths/content—without filtering, suppressing or special-casing dependency diagnostics. That amended contract test is included in the39-test passing run. Current corrected-head CI remains separate from these local observations.

## Merged reference baseline integration — November 15, 2026

Sai's PR169 mention confirms offline preparation merged at0946d21ec30b0e8e2b53016beb92bab59be92072; its revised branch head was5c16cf194185e73fed33777784eda7ad64fe935b. The reference helper, synthetic reference and manifest bytes did not change from the earlier6a89640 pin. Integration preserves all current develop runtime files, additive error history and the latest bounded handoffs plus the owned scorer handoff. Only context/history conflicts required resolution. Human real-menu reference/scoring confirmation remains pending; no new provider or hosted execution follows from the merge.

## Compare picker publication refresh - November 14, 2026

Three browser regressions reproduced an old kept dish surviving a publication
refresh: closing the picker could pair its old dish revision with the current
publication or reopen a removed dish; Compare from an old detail kept stale data.
Detail and picker navigation now resolve the dish from the current validated menu,
falling back to Menu or Saved when it no longer exists. All three regressions and
the picker, live-trigger, Save and artwork suite pass (26 browser cases, 28.9s).
These synthetic browser sinks do not establish hosted analytics acceptance.

## Compare result exits - November 14, 2026

Real-browser regressions reproduced a stale result after Replace's kept dish was
removed by publication refresh, and a Saved-origin result returning to Menu while
leaving the Saved hash in the URL. Compare exits now use the existing Saved-route
cleanup when needed; missing kept dishes return safely to the current menu.
Three regressions cover Back to Menu, removed Replace targets and removed detail
navigation from Saved-origin comparisons. All 38 targeted browser cases pass
in 39.4s. The added Saved-return test asserts the visible heading rather than an
incidental CSS class. No hosted acceptance is inferred from synthetic sinks.
The context-check observation below came from editing the final regression during
the check; reviewed fingerprints were refreshed afterward.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-15T06:35:36.517Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-15T06:45:07.336Z","exitCode":1}
```

## Owner onboarding baseline and callbacks - November 14, 2026

Three browser regressions reproduced stale saved fields/photo state and an import
callback navigating after Back. Value-based form reset preserves equivalent-prop
edits; demo request timers cancel on navigation and unmount. All 54 onboarding
and auth browser cases pass in 1.5m. The lint observation after reconciliation was
fixture formatting under the current Biome configuration; formatting and repository
checks pass. These are caller-driven screens, not hosted upload acceptance.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-15T06:48:55.095Z","exitCode":2}
```

## S09 category command collision - November 14, 2026

Pointer and keyboard regressions reproduced duplicate option IDs for the valid
category name add. A Symbol now identifies the Add-category command, separate
from every user label. The key array is explicitly typed to retain that unique
symbol through keyboard navigation. The unreviewed-AI unit case now includes a
valid photo/rights fixture so only the AI-review guard controls its result.
All 19 category/photo/dashboard browser cases pass in 24.3s; repository checks
pass with 1,733 unit and 103 script tests. Persistence remains outside the demo.

## Provider-budget independent verification - November 14, 2026

The actual local workerd/SQLite test verifies two grants under 12 concurrent
requests, same-key replay, cross-job denial, restart persistence and rollback of
a counter increment when a reservation insert fails. It passes without starting
a Container or contacting a provider. Ordinary unit checks skip this optional
TEST_WORKERD case; the explicit runtime invocation passed in 2.98s.
The first Python invocations lacked the service extra and then used Windows
legacy text encoding for Unicode fixtures. Installing the declared service extra
and running Python with -X utf8 passed all 576 offline tests in 72.731s; no
unrelated fixture or extraction behavior was changed. A test-harness typecheck
observation used the Worker URL type where Node fileURLToPath requires Node URL;
importing URL from node:url matches the existing workerd tests. Final repository
checks pass, and the explicit SQLite regression passes again in 2.70s. Hosted
rollout is NOT RUN.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-15T06:54:16.642Z","exitCode":2}
```

## 2026-11-15 — Owner menu client integration boundaries

The client regression reproduced acceptance of an arbitrary API origin, a request
sent after cancellation during token refresh, and incomplete job data reaching
the caller. The fixed client validates the existing exact origin allowlist,
checks cancellation before sending, rejects absent sessions and malformed consumed
fields, and refuses redirects. The local approval regression rejects an edited
price until its correction is saved. A temporary typecheck failure was a parser
name shadowed by the upload Blob parameter; the distinct parser name fixes it.
These observations contain synthetic inputs only. Hosted integration is separate.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-15T07:50:44.272Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-15T08:03:22.349Z","exitCode":1}
```

## 2026-11-15 — Merged owner-screen wiring checks

The browser regressions cover correction-key collisions between separate
candidates, late intake responses overriding navigation and overlapping status
polls invalidating slow responses. Keys include target identity; navigation is
generation-fenced; polls are serialized. The fixture initially used the wrong
review status and venue identity; it was corrected to the shared contract rather
than weakening response validation. Node's direct JSON fixture import requires
the explicit JSON import attribute.

An exploratory profile migration failed in a disposable database because hosted
browser roles do not exist locally. That expansion was parked when scope was
narrowed to merged APIs; no profile migration or permission grant was applied to
hosted Supabase. Earlier local profile results are not evidence for this slice.

## 2026-11-15 — Analysis-client access handoff

Regressions reproduced unsupported destinations reaching credential lookup,
cancellation during token retrieval still dispatching and 401/403 responses
losing their status. Exact workspace API origins and the existing loopback proxy
are now the only destinations. Cancellation is checked around token lookup;
typed denials retain a generic message for workspace cleanup. The local Worker
handoff fixture uses the approved loopback API origin. No provider request,
hosted configuration or trusted-freshness flag changed during these fixes.

The two error histories also contained edits in place, so an append-only-prefix
merge assumption failed locally. The develop ledger and added/revised branch
evidence are retained below without conflict markers or dropped source changes.

### Retained PR164 branch evidence

The new shared origin check initially imported the workspace HTTP module,
bringing unrelated contracts into the synthetic demo's dependency path and
failing its no-analytics bundle check. Extracting the unchanged allowlist into a
dependency-free module preserves the origin boundary and passes all four normal/
preview/harness-exclusion script checks. No test assertion or tracker policy was
relaxed.

{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-13T00:15:53.963Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-13T00:18:40.227Z","exitCode":2}
```

## Owner Responses local integration — November 12, 2026

Initial checks identified exact-optional-property construction errors and Node versus Worker URL type overlap in the local launcher; explicit optional spreads and a file-path cwd resolve them. The local plain-Node harness also exposed an unrelated contracts-barrel .js import that exists only as TypeScript source. Narrow public owner-report/owner-analysis exports avoid loading unrelated modules; the shared resolver and provider policy are unchanged. The default Node 24.14 could not install this repository, and offline package metadata was incomplete; the existing Node 24.16 runtime and normal frozen installation succeeded without changing engine or lockfile requirements. No live provider request or credential was involved.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-13T00:21:54.000Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-13T00:25:10.668Z","exitCode":1}
```

- Owner Responses integration verification: full test suite passed with local ports permitted (1515 tests, 4 skipped; 79 script checks). The context check detected the newly changed E2E script fingerprint; refreshed after reviewing the delivery summary. Build dry-run succeeded, but Wrangler could not write its default external log directory; retry uses a temporary log path. No deployment occurred.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-13T00:29:15.673Z","exitCode":1}
```

- Independent owner-AI review found startup errors were reported as successful exits by both launcher layers. Fixed Node child/bind/spawn failure propagation and Python return-code handling; scripts/owner-ai-launcher.test.mjs covers a failing frontend stub and the private wrapper. Initial concurrent browser load exceeded the regression startup deadline; increased the bounded child timeout to 30 seconds.

<!-- automatic observation; not root cause -->
```json

## PR164 develop reconciliation — November 15, 2026

The locked dependency install first stopped because the noninteractive runner could not confirm refreshing node_modules. Re-running with CI=true installed the unchanged lockfile and passed all 222 supply-chain policy entries. The dashboard conflict combines S09's showAi visibility guard with the connected analysis component; a browser regression covers hide-on-edit and restore-on-menu behavior. No provider requests or hosted changes are part of this reconciliation.

The combined context summary initially exceeded its 1,000-character bound; it was condensed while retaining both integrations. The first full check passed unit tests but hit the known macOS /var versus /private/var temporary-path assertion in prepare-app-site.test.mjs. The repeat uses the canonical temporary-directory path rather than changing unrelated routing behavior.

Final reconciliation verification: pnpm check with TMPDIR=/private/tmp passed 1,831 unit tests (five existing skips), 106 script checks, lint/types/context/docs. pnpm verify build passed. The mock-provider owner-AI browser suite passed three cases, including S09 visibility; desktop/mobile synthetic screenshots were retained for review. Database/full-browser CI remains separate evidence on the pushed commit.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-15T08:52:42.006Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-15T08:57:00.409Z","exitCode":1}
```

```json
{"id": "ERR-20261115-OWNER-AI-SHELL", "status": "resolved", "area": "owner-ai-shell", "cause": "Generic analysis failures retained private report output after authorization denial; panel wording implied an exact displayed snapshot despite an independent server read. Mobile grid intrinsic width also widened the report workspace.", "prevention": "Propagate typed access denials, cancel stale actor/report work, label both evidence periods explicitly and constrain report grid tracks.", "sources": ["frontend/console/src/owner/OwnerWorkspace.tsx", "frontend/console/src/owner/workspace.css", "tests/e2e/owner-workspace.spec.ts"], "regression": "Two browser reproducers failed before fixes. Access denial, separate periods, pending sign-out/account change and mobile accessibility/overflow now pass; full verification follows."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-15T10:15:22.721Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-15T10:19:56.289Z","exitCode":2}
```

{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-14T22:19:18.712Z","exitCode":1}
```

## 2026-11-14 — menu verification release closure

The first narrow-release database run passed 235 SQL assertions and 97 tests,
but the owner-menu suite could not load its existing retention-helper import.
Promoted the unchanged helper and unit tests with the original integration
suite; no scheduler, cron or retention settings are activated. The source
contracts and migration remain the previously merged #161 implementation.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-15T09:23:48.080Z","exitCode":1}
```

## 2026-11-15 — owner wiring release context

The context validator rejected an appended backend summary at 1,024 characters.
Removed a redundant configuration-preservation clause rather than changing the
1,000-character limit. Context refresh/check verifies the bounded summary; no
runtime behavior, migration or hosted resource changed during this failure.

```json
{"id":"ERR-20261115-OWNER-COMPOSITION","status":"resolved","area":"owner-console-presentation","cause":"The authenticated wiring wrapper bypassed merged dashboard/onboarding composition; broad workspace styles also hid icons and changed authored form spacing.","prevention":"Reuse the original dashboard, source picker and shared form/table presentation; scope demo styles and record every connected page at desktop/mobile widths.","sources":["frontend/console/src/owner/FirstDashboard.tsx","frontend/console/src/owner/OwnerMenuWorkspace.tsx","frontend/console/src/owner-dashboard/menu-presentation.tsx","tests/e2e/owner-workspace.spec.ts"],"regression":"Two missing-composition checks failed before correction. Workspace suite 36/36 and authored-screen suite 48/48 passed; optional approval category error also has a browser regression. Final hosted screenshot acceptance is separate."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-15T10:39:51.356Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-15T10:40:53.588Z","exitCode":1}
```


```json
{"id": "ERR-20261115-OWNER-PICKER-WIDTH", "status": "resolved", "area": "owner-console-responsive", "cause": "A long server-returned restaurant name gave the selector a 440px intrinsic width and widened a 390px hosted viewport.", "prevention": "Constrain the shared picker and select minimum/maximum inline width, including the onboarding account disclosure.", "sources": ["frontend/console/src/owner/workspace.css", "tests/e2e/owner-workspace.spec.ts"], "regression": "The real hosted overflow was reproduced locally at 448px; the long-name dashboard/account-menu browser case now passes at390px. Final hosted retest follows release."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-16T00:22:49.352Z","exitCode":2}
```

### PR #206 review reconciliation — November 15, 2026

- Reproduced stale corrected rows with two failing adapter regressions; reload now uses existing effective review-session values. Both regressions pass.
- Empty-menu auto-redirect detached the Menu control in browser tests. Removed the inference; the authored dashboard and all 41 workspace cases pass.
- Existing local verification success lacked server evidence. Reused versioned verification/photo approval; browser checks cover conflict, retry identity, persisted state, revoked access and no publication.
- Reused transport extraction initially copied adjacent methods too broadly. Type checking caught duplicate methods/unrelated types; restricted the move to the two verification methods. Type checking now passes.
- New browser regression selectors initially used a nonexistent class and omitted an explicit accessible button label. Corrected them against the rendered authored DOM; all three strengthened regressions pass.
- Price regressions failed for contract-valid zero and invalid Infinity/exponent strings. The review rule now uses the shared decimal schema.

Sources: `frontend/console/src/owner/OwnerMenuWorkspace.tsx`, `frontend/console/src/owner/review/fromDishDraft.test.ts`, `frontend/console/src/owner/review/reviewDishes.test.tsx`, `tests/e2e/owner-workspace.spec.ts`.

- The first full check found the new review price-schema import pulled unrelated contract literals into synthetic previews. Added the existing-style `@peekaplate/contracts/owner-menu` export and used that narrow contract entry. All five preview-build checks pass unchanged; no analytics assertion was relaxed.

- Independent review reproduced eager review hydration blocking an incomplete source retry, because queued/running sources reject review bootstrap. Hydrate only ready sources; isolate unavailable artifacts while preserving fatal auth handling. The retry/running/cancel/reload/503-and-manual-save browser regression failed before the fix and passed afterward (4.9s).

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-16T00:31:04.061Z","exitCode":1}
```

{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-15T17:43:19.710Z","exitCode":1}
```

```json
{"id":"ERR-20261115-PUBLISH-TEST-SLUG","status":"resolved","area":"publication-tests","cause":"The new database test expected hyphens, but the existing automatic restaurant link allocator uses underscores. Runtime behavior was correct.","prevention":"Assert the existing allocator's contract, not the Figma sample spelling.","sources":["backend/src/owner-publication.integration.ts","backend/src/restaurant-link.ts"],"regression":"The publication/link integration assertion now expects synthetic_preview_cafe; rerun evidence is recorded on the PR."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-15T17:46:45.853Z","exitCode":1}
```

```json
{"id":"ERR-20261115-PUBLISH-CONTEXT","status":"resolved","area":"context-handoff","cause":"The initial publication handoff exceeded the bounded summary; later UI/test edits invalidated its refreshed fingerprint.","prevention":"Keep the bounded summary and refresh after the final source and test edits.","sources":["docs/CONTEXT.md","scripts/context.mjs"],"regression":"Final pnpm check passes all functional, context and documentation checks; publication browser regressions pass separately."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-15T18:06:14.398Z","exitCode":1}
```

```json
{"id": "ERR-20261115-PREPARED-WORKER-REDIRECT", "status": "resolved", "area": "prepared-menu-fetch", "cause": "Node accepted redirect error, but workerd rejects that fetch option, making valid hosted previews return 503.", "prevention": "Exercise request options in the deployed runtime; use manual redirect handling and reject non-success responses without following.", "sources": ["backend/src/owner-publication.ts", "backend/src/owner-publication.test.ts", "backend/src/owner-publication.workerd-harness.ts"], "regression": "New network-free workerd test failed before the fix (502 instead of 200), then all 11 prepared publication tests passed; real public fixture also passed in local workerd after correction."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-15T18:30:31.359Z","exitCode":2}
```

```json
{"id": "ERR-20261115-PREPARED-NODE-URL", "status": "resolved", "area": "test-types", "cause": "The new workerd test used the Worker global URL type with node fileURLToPath, whose iterator types differ.", "prevention": "Import URL with fileURLToPath from node:url, matching the existing workerd test.", "sources": ["backend/src/owner-publication.test.ts"], "regression": "Final pnpm check passes typecheck, 1851 unit tests and 106 script tests."}
```

## Diner portion integration — November 10, 2026

Initial browser verification was contaminated by editing imported source while Vite tests
were running: hot reload reset the detail view during Back/Forward and destroyed an axe
execution context. Rerun against an unchanged tree; do not treat those as application
regressions. A separate existing withdrawal-clock assertion needs an isolated rerun.
The first build completed with an EPERM diagnostic for Wrangler's default user log path;
subsequent verification routes logs to a task-local writable directory. No deployment ran.

Context refresh initially rejected the expanded diner summary over its 1000-character limit; condensed it while retaining release boundaries, then refreshed the fingerprints.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-11T00:19:37.340Z","exitCode":1}
```

The unrestricted full check passed: the earlier auth/index failures were blocked local
listeners (EPERM) and the local-backend cleanup test also passed on rerun. No application
change was made for these failures. All 38 browser cases passed against a stable tree,
including the unchanged withdrawal-clock assertion. The manifest budget was tightened
to check serialized UTF-8 bytes, with a multibyte URL regression. Browser fixtures now
use different foreground images for different dishes and assert visible keyboard tilt.


### 2026-11-10 — portion preview browser check runtime

Local browser server startup failed because the temporary Node 24.16 runtime was no
longer present and the shell resolved Node 24.14. Restored the required official
runtime in /private/tmp and reran the focused browser checks. No application failure
was observed in that startup attempt.

### 2026-11-10 — retry photo recovery review

Read-only review found the new retry skipped the card fallback and removed the
missing placeholder on final failure. Restored the existing detail-to-card-to-
placeholder sequence; the no-photo browser case now recovers only the card while
the detail image remains unavailable. Targeted regression passes.

### 2026-11-10 — local tilt demo test selector

The new browser check matched both the accessible heading and visible restaurant
name. Scoped the assertion to the visible logo name; application rendering was
not the failure. Rerun verifies actual local texture loading and pointer tilt.

The menu boundary test also caught the new demo module importing the wire shape.
Moved fixture construction into fixtures.ts; the demo module now exports only
assets and local URL resolution, preserving the existing adapter boundary.

### 2026-11-10 — preview artwork and font setup

Figma connector quota remained exhausted. Browser exports succeeded as ZIPs because
the layer hierarchy contains a slash; waiting for a single SVG download and searching
only SVG filenames missed these artifacts. Exact SVGs were recovered from those ZIPs.
A local data-URL transfer field was blocked by browser URL policy and was abandoned;
normal Figma downloads supplied the assets instead. Temporary export settings were removed.
The first offline font dependency command selected a different pnpm store; repeating
with the already-used store succeeded without reinstalling dependencies.

### 2026-11-10 — exported SVG browser assertion

Three new artwork checks expected a .svg URL suffix, but Vite correctly inlined
the small SVGs as data:image/svg+xml. Updated the assertion to accept both emitted
asset forms while retaining root-dimension checks. Forty-two behavior/regression
cases passed in that run; the three state checks are rerun after this test fix.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-11T03:39:14.355Z","exitCode":1}
```

Context refresh rejects directory paths; replaced the preview-assets directory
entry with its four exact SVG filenames before refreshing fingerprints.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-11T03:45:24.374Z","exitCode":1}

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-15T20:39:34.442Z","exitCode":1}
```

```json
{"id": "ERR-20261115-DINER-RELEASE-IMPORTS", "status": "resolved", "area": "release-reconciliation", "cause": "Narrow contract export reconciliation needed the existing Biome import ordering.", "prevention": "Run the repository formatter after selective release reconciliation.", "sources": ["packages/contracts/src/index.ts"], "regression": "pnpm check passes after import ordering; prepared-menu portion regression preserves exact-byte checks."}
```

```json
{"id":"ERR-20261115-DINER-RELEASE-CI","status":"resolved","area":"release-reconciliation","cause":"The selective release omitted the merged prepare_assets portion entrypoint; the publication retry browser mock also cleared its failure before the request completed.","prevention":"Promote entrypoints with their caller tests; synchronize failure recovery against the observed response.","sources":["processing/src/peekaplate_processing/prepare_assets.py","processing/tests/test_portion_ingestion.py","tests/e2e/owner-workspace.spec.ts"],"regression":"Full Python suite: 516 tests PASS in 44.823s with UTF-8; publication retry case: 8 repeated passes in 24.4s. Hosted CI rerun required before merge."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-11T03:46:03.256Z","exitCode":1}
```

The initial pre-PR full test run was restricted from opening local listeners (EPERM),
causing local backend/auth tests to fail. Re-run with local-server permissions;
this observation is not evidence of a product failure. Context fingerprints must
also be refreshed after the added processing bridge and evidence documentation.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-11T03:50:56.915Z","exitCode":2}
```

The new generated JSON widened schema_version to number in TypeScript. Parse its
portion through PublicPortionSchema at the DEV import boundary, validating the
actual processor export instead of asserting a literal type.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-11T03:51:42.222Z","exitCode":1}
```

During the processing bridge checks, the script test invoking docs:check caught a
link to the not-yet-written screenshot report. Added the report before rerunning.
A concurrent browser run lost its preview status element while frontend files were
being edited; rerun against stable source before treating this as product evidence.

Visual inspection of the generated ready screenshot caught the adapter's light
backdrop against the dark Figma preview. Match the existing preview surface color
and assert the lossless backdrop pixel in the processor export regression test.

### 2026-11-10 — interactive cutout fallback versus photo failure state

The demo named fallback deliberately rejected layers and displayed a static photo,
while the requested PR25 fallback is its CSS interactive cutout. A new browser
regression failed before correction. Added the PR25 CSS card path for unavailable
WebGL/context loss, retained byte/hash/dimension verification and retry/cancellation,
and moved deliberate photo failure to previewState=photo. No publication changes.

### 2026-11-11 — faithful PR25 review viewer

The earlier implementation combined the spatial harness movement with a different
presentation and omitted compare/reset. The new appearance/control browser regression
failed before this correction. Port the supplied-mask review viewer instead: its
warm square card/shadow, shared x/y input, 5px/3px translation and 55ms linear / 300ms
ease-out transitions. Retain explicit image integrity checks and Back cleanup.
The temporary Node runtime had expired; restored repository-required Node24.16.0
before rerunning the regression (system24.14.0 cannot start this repo).

The first faithful-viewer browser run passed47/49. The motion screenshot aimed
outside the new rounded stage corner, triggering the intended pointer-leave reset;
move inside the rounded edge. The numeric CSS assertion expected full JS float
precision, but CSSOM serializes 5/6px as0.833333px; assert that browser value.

Visual review caught higher-specificity legacy state margins pushing the new PR25
stage down and a white Back icon on the light surface. Removed those legacy margins,
restored a visible Back control and cleared original-image detail sizing/shadow.
Added stage/control spacing assertion. The original-photo failure test had registered
its failure route after menu thumbnails loaded; inject that failure before initial
navigation so cached card photos cannot satisfy the test.

The touch regression dispatched gestures during loading in one full run. Await the
visible cutout before interacting; actual controls intentionally ignore loading-state
input. This removes the test race without changing viewer behavior.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-12T06:22:45.601Z","exitCode":1}
```


## Original PR25 review images omitted (local preview)

The viewer correction reused a lossy cutout WebP and omitted the earlier generated
presentation PNG, so matching motion did not restore the requested appearance.
The DEV-only review demo now loads both original PNGs without re-encoding, with their
recorded SHA-256 and dimensions. Regression: `local review renders the exact original
PNGs and switches without adding history` in tests/e2e/portion.spec.ts.
The first browser run could not bind localhost under restricted permissions (EPERM);
rerun with permission for the local test server. No application failure inferred.

Verification invocation correction: `context:refresh` is a standalone pnpm script,
not a `pnpm verify` check. The invalid combined invocation stopped before running checks;
reran lint/typecheck/build through verify and refresh separately.


## Preview composition drift from requested Figma screens

The prior correction copied PR25 review-page styling along with its motion, displacing
the requested dark diner screen layout. Keep the approved PNG bytes and movement,
restore Figma composition, and place supplementary controls below it in a disclosure.
Regression coverage checks dark surface, native asset dimensions, centered 250px stage
and compare/reset behavior. Figma connector reached its plan limit after loading-frame
context; remaining frame layouts were inspected in the browser.

Figma-shell verification: 51/52 browser checks passed initially; the failed assertion
queried a comparison button without includeHidden after controls became intentionally
hidden in unavailable state. Assert both hidden container and disabled button.
Review also found the delivery-budget font matcher excluded the new names and weight700;
updated matcher and added a three-font budget regression.


## Tripo private generation boundary

The cutout-to-3D path is new. No Tripo key is used in verification, by request;
mock provider/task responses and synthetic GLB geometry cannot establish live dish
fidelity, billing or provider availability. Submission uncertainty is persisted before
any retry and requires reconciliation, preventing automatic duplicate billable jobs.
Current local source preparation verifies the original PR25 PNG bytes and identity.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-12T08:22:00.870Z","exitCode":1}
```

Context validation initially rejected an overlong processing summary; shortened the
bounded summary while retaining the existing OCR/recovery and new private Tripo scope.


## Private Tripo HTTP adapter verification

The focused PR25 Python environment lacks FastAPI. HTTP tests use the existing processing
service environment with FastAPI/HTTPX installed; no dependency installation or provider
call is required. API authority is a dedicated server token bound to one tenant, never a
request tenant field. Restart recovery is explicit resume on persistent local storage,
not a distributed queue or production owner endpoint.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-12T08:39:52.812Z","exitCode":1}

{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-15T22:22:25.556Z","exitCode":1}
```

```json
{"id": "ERR-20261115-EXTRACTION-DRYRUN-OUTPUT", "status": "resolved", "area": "local-verification", "cause": "The extraction dry-run wrote generated JavaScript under an unignored .tmp directory, so Biome lint inspected build output. Runtime source was not faulty.", "prevention": "Keep dry-run output outside the source checkout or in an existing ignored build directory. Preserve the source lint policy.", "sources": ["docs/extraction-budget-release.md"], "regression": "Moved only the verified generated-output directory outside the checkout; full pnpm check rerun recorded on the release PR."}
```

```json
{"id":"ERR-20261115-NESTED-SHELL-EXPANSION","status":"resolved","area":"local-verification","cause":"A read-only process inspection embedded in a double-quoted nested PowerShell command expanded its pipeline variable in the outer shell.","prevention":"Use a literal single-quoted command or a script file when passing pipeline variables to nested PowerShell.","sources":["AGENTS.md"],"regression":"The corrected read-only inspection completed successfully; pnpm verify build then passed. No project source or hosted state was affected."}
```

```json
{"id":"ERR-20261115-PRESERVATION-VERIFICATION","status":"resolved","area":"local-verification","cause":"The initial processing command used pytest instead of the repository's unittest runner; the next Windows run omitted UTF-8 and failed Unicode subprocess assertions. The artwork retention test also needed formatting.","prevention":"Use the frozen service environment with python -m unittest and PYTHONUTF8=1 on Windows; format changed tests before the combined gate.","sources":["processing/tests/test_source_entry_recovery.py","backend/src/ingredient-artwork-retention.test.ts"],"regression":"Frozen Python suite passes 573 tests in 46.998s; focused Biome passes. No runtime workaround or dependency change was needed."}
```

```json
{"id":"ERR-20261115-AUTHORED-SCREEN-TESTS","status":"resolved","area":"browser-verification","cause":"Concurrent Playwright runs shared the default artifact directory; a retained menu-heading assertion also described the replaced fallback screen rather than authored S10.","prevention":"Use isolated output directories while iterating, run final browser configs sequentially, and check expectations against the imported authored screen.","sources":["tests/e2e/owner-workspace.spec.ts","playwright.portion-published.config.ts"],"regression":"Authored S10 32px title passes; isolated portion and performance browser regressions pass with screenshots. Final combined run is recorded in the correction PR."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-12T08:43:33.911Z","exitCode":2}
```


## Local 3D connection verification — 2026-11-12

Initial lint rejected formatting in the new proxy test; formatted the file. Typecheck rejected an explicitly undefined fetch body under exactOptionalPropertyTypes; use null for bodyless requests. A pytest invocation could not run because this environment has unittest, not pytest; rerun the existing unittest suites with their intended runner. These were local verification errors, not provider failures. Regression coverage: scripts/local-model-proxy.test.mjs and tests/e2e/portion.spec.ts.

Review recovery fix: stale scheduled/running attempts now expose explicit resume after the bounded polling deadline; regression `stale running attempt offers explicit resume after polling deadline` passes. Initial browser launch was blocked by loopback permissions; authorized local rerun passed 55 tests, followed by focused reset and stale-attempt checks.


## ERR-20261112-TRIPO-CREDITS — rejected submission misreported as unknown

Live console reconciliation showed zero API balance, zero frozen credits and no tasks this month. Original transport discarded all HTTP status/provider codes; the pipeline therefore labelled definite rejections ambiguous. Exact historical error response was not retained. Added zero-balance preflight plus allowlisted rejection reasons, while retaining unknown barriers for timeouts/server failures. Initial regressions failed for missing preflight and safe rejection code; both now pass. One intermediate test caught ExtractionError inheriting ValueError and being swallowed by the JSON parser catch; narrowed that catch. Regression coverage: test_generate_model.py credit/balance/ambiguous cases and portion.spec.ts credit fallback/resume. No new paid request during this fix.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-12T10:30:26.290Z","exitCode":1}
```


## ERR-20261112-AR-PORTAL — local portal verification

Initial AR browser test was interrupted by Vite optimizing a newly introduced Three.js import and reloading the preview. Added explicit dependency prebundling. A later synthetic-GLB switch test found two Show 2.5D controls (underlying preview and modal); scoped the assertion to the dialog. No live camera frames or Tripo calls were used in these tests. Camera-denial, pending-permission cleanup and manual placement regressions exercise the real renderer with synthetic streams. Physical WebXR hit testing remains NOT RUN without a supported device.

AR review follow-up: explicit ImageBitmap.close now releases GLTFLoader-owned decoded textures on normal close and late-load cancellation. Two textured-GLB regressions pass. Manual initial placement now centers the image within the camera area above the controls; existing source imagery remains unchanged.

- Automatic AR entry verification: the restricted test run could not bind localhost (EPERM); rerun with local browser/network access. No application defect inferred from that environment error.

- Automatic portal review found focus returned to a hidden button inside collapsed Preview controls. Dismissal now focuses the visible summary when collapsed, and the trigger when expanded; automatic-entry regression asserts focus restoration.

- The existing 3D reopen test assumed View Portion returned directly to inline controls; automatic portal entry now intentionally covers them. Updated the reopen step to dismiss the portal before checking the saved job.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-12T18:16:31.736Z","exitCode":1}
```

- Automatic-entry camera test expected focus on the former manual trigger; updated to the visible summary. A concurrent Playwright run removed shared trace artifacts (ENOENT); rerun affected tests sequentially.

- Follow-up: the saved-job reopen test retains its viewer instance and intentionally does not auto-open twice. Removed the unnecessary dismissal added during diagnosis; the earlier entry interruption occurred while Vite reloaded edited source. Final regressions run against stable files sequentially.

- Automatic camera tests: GLB scenarios open the portal twice (initial 2.5D entry, then after preparing 3D). Updated cleanup assertions from one stopped camera stream to two; both streams must be released.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-12T18:28:27.908Z","exitCode":2}
```

- Auto-camera typecheck TS2774: DOM types declare getUserMedia as always defined. Use an explicit typeof function capability check so older browsers remain guarded without an always-truthy function condition.

- Hosted camera preview initially fell back because trusted preview CSP blocks fetch (connect-src none). Fixed demo assets are now bundled data URLs decoded locally, then checked through the unchanged byte-size and SHA256 validation. Public asset fetch behavior and deployment CSP remain unchanged.

- PR145 menu test read card count during the loading shell (same restaurant heading); changed to wait for the cards. Camera regression reached ready before the lazy portal was available on this slow host; wait for the portal up to 20 seconds without changing application timeouts.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-13T05:11:34.462Z","exitCode":1}

{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-15T23:34:35.987Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-13T06:13:48.741Z","exitCode":1}

{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-15T23:38:25.709Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-13T06:14:30.176Z","exitCode":1}
```

- PR145 actual-menu integration: lint initially caught formatting in a temporary browser config; formatted then removed it after checks. PR145 Save test still expected View Portion to be disabled; updated that assertion to the intentionally enabled action. Restricted unit run could not bind loopback (EPERM); authorized rerun passed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-13T06:16:06.292Z","exitCode":1}

{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-15T23:46:24.662Z","exitCode":1}
```

```json
{"id":"ERR-20261115-PRESERVATION-FINAL-GATE","status":"resolved","area":"browser-and-context-verification","cause":"The dedicated production portion spec was discovered by the default browser config without its base URL; simulated time raced asynchronous IndexedDB delivery; the restored performance frame skipped a heading level; and the audit document changed after its context refresh.","prevention":"Keep dedicated specs in their own config; poll observable delivery while advancing the fake clock; retain authored sizing on semantic headings; refresh context last and verify committed blobs.","sources":["playwright.config.ts","tests/e2e/menu-triggers-live.spec.ts","frontend/console/src/owner-dashboard/pages.tsx","frontend/console/src/owner-dashboard/performance.css","tests/e2e/owner-workspace.spec.ts","docs/screen-preservation-audit.md"],"regression":"Tracking file passed 27 repeated cases; workspace passed 43 cases including axe heading-order and 16px styling; dedicated production portion passed 2 cases. Final repository and Linux CI results are recorded on PR #205."}
```

```json
{"id":"ERR-20261115-SDK-LOCAL-CONTENTION","status":"observed","area":"local-browser-verification","cause":"An eight-worker run timed out during the existing 360-step SDK retry/withdrawal test before its final assertion. No unexpected delivery assertion failed, but the discarded trace prevents a definitive timing diagnosis.","prevention":"Use bounded browser concurrency and preserve failed traces before another config clears the artifact directory. Do not weaken the withdrawal assertion.","sources":["tests/e2e/posthog-adapter.spec.ts"],"regression":"The unchanged SDK file passed 5/5 with two workers in 18.6s; the withdrawal case passed in 7.9s. This is focused recovery evidence, not an uninterrupted full-suite pass."}
```

```json
{"id":"ERR-20261115-PERFORMANCE-HEADING-STYLE","status":"resolved","area":"screen-preservation","cause":"Changing the card heading selector to an ID removed the same authored typography from chart and unavailable-tab h3 headings.","prevention":"Retain shared selectors when adapting semantics; assert both the adapted heading and its unchanged siblings.","sources":["frontend/console/src/owner-dashboard/performance.css","tests/e2e/owner-workspace.spec.ts"],"regression":"New chart-heading assertion fails at 18.72px without the restored selector. Both performance/accessibility cases pass with the original 16px styling in 4.5s."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-13T06:16:28.085Z","exitCode":1}
```

- PR145 final checks: restricted backend build could not write Wrangler logs; authorized dry-run build passed. Context validation rejected an overlong diner summary; shortened it before refreshing.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-13T06:29:25.981Z","exitCode":2}
```

- Menu camera integration typecheck rejected boolean values for Vitest custom environment stubs. Use its supported string/undefined values; DEV retains its boolean stub. Regression checks fixture-only preview gating and unchanged dish content.

- Direct-menu camera tests initially expected the old tilt-only status and lost the explicit failed-photo scenario during fixture replacement; updated the shared-sample notice assertion and restored the opt-in failed-photo setup. One local API test timed out waiting for the portal while source edits reloaded Vite; rerun with stable files.

- Review found that switching from original photo back to the shared review image replaced the sample disclosure with generic tilt copy. Preserve the disclosure in comparePhoto; browser regression asserts it after compare-back.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-13T06:52:49.873Z","exitCode":1}
```

- PR147 photo binding: initial browser checks found the empty SVG background could not decode from an untyped Blob. Supply image/svg+xml only for the fixed fixture background URL; photo bytes remain unchanged. An async fixture lookup delayed menu unit rendering; use synchronous manifest metadata lookup with lazy image loading. Preserved PR147 default five-dish order and its sixth photo in edge-cases; updated the placeholder-only image assertion.

- Portion ingestion: the system Python lacked processing dependencies, so used the existing processing test environment. Initial batch recipe encoded every quality candidate even when the original transparent WebP fit; stopped superseded workers and changed candidates to lazy generation, preserving exact PR147 bytes and avoiding unnecessary encoding. Pipeline and photo-preparation integration regressions pass.

- Automatic cutout setup: current transitive numba/llvmlite lacked Intel macOS wheels and attempted an unavailable compiler build. Pinned the optional CPU cutout extra to compatible numba 0.60, numpy 2.0.2, ONNX Runtime 1.19.2 and OpenCV 4.11 wheels. The repository uses Biome, not Prettier; formatting was rerun with Biome.

- Live cutout browser check initially tried to read the HTTP body after the automatic preview transition; Chromium had evicted it from the inspector cache. The API tests assert the response contract, while the browser check now asserts the rendered cutout, comparison and navigation directly.

- Live cutout test scoped its review notice to the AR dialog after finding the same deliberate disclosure in both underlying preview and dialog.

- Automatic-upload review found two missing cases: a successful upload required an existing dish image, and the legacy fixture selector could rebind its fixed-source Tripo controls after an upload. The upload now creates the original-photo element when needed, removes fixture controls, and forbids fixture 3D binding for uploaded sources. Live browser regressions cover both paths.

- Landscape action regression initially required identical button border-box widths; the original Compare outline adds 2px. Preserved the existing design and adjusted the assertion to allow that border while still requiring the same row and only the original two actions.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-13T08:09:03.145Z","exitCode":2}
```

- Serving-size test typecheck rejected indexing a zero-argument mock tuple; use a call assertion against expected headers. Local demo restart briefly raced socket teardown; verified both owned ports had no listeners before restarting.

- Orientation browser checks could not resize a Chromium window after a fullscreen transition. Split portrait and landscape checks into fresh viewport contexts; orientation API request/cleanup remains asserted separately.

- Fullscreen browser instrumentation initially accessed documentElement before page creation, preventing its orientation mock from installing. Moved the mock to Element.prototype; application lifecycle tests already passed.

- Review found the direct single-photo CLI parsed the serving width but did not forward it. Added forwarding and CLI regressions for retained dimensions and invalid-width rejection; batch and HTTP paths were already connected.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-14T05:17:08.271Z","exitCode":1}
```

- 2026-11-13 plate calibration verification: temporary Node24.16 cache was absent, so initial pnpm used unsupported24.14. Restored required Node to /private/tmp and reran checks. Local server bind was blocked by execution restrictions (reported as port in use); isolated5175/5184 server started with authorized local networking. No existing server was stopped.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-14T05:18:59.690Z","exitCode":1}
```

- 2026-11-13 calibration final verification: initial full suite could not bind test HTTP servers (EPERM); rerunning with authorized local networking passed 1225 unit and81 script checks. Concurrent Playwright runs shared the default artifact directory and one trace cleanup failed (ENOENT); isolated output directories resolved it, with3 landscape/original-photo checks passing.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-14T05:21:51.981Z","exitCode":1}
```

- 2026-11-13 context check rejected eleven handoffs after adding plate calibration. Kept the required ten most recent handoffs; older entries remain in Git history.

- 2026-11-13 interaction revert: browser checks initially failed with ERR_CONNECTION_REFUSED because the isolated local preview on5175 was stopped. Restarted the diner development server before rerunning; no application change required.

- 2026-11-15 portion interaction regression setup: browser runner could not bind local5173 (EPERM). Retrying with authorized local networking; no application failure inferred.

- 2026-11-15 portal regression RED: original portionAR at50c3b99 fails the new landscape assertion because it offers unrestricted Rotate dish instead of bounded Tilt dish. New placement geometry regressions cover retained size/position and image containment across orientation and zoom.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-15T08:46:58.839Z","exitCode":1}
```

- 2026-11-15 broader browser run:67/76 passed. Landscape portrait test lacked touch emulation; six menu-camera cases expected390px without setting that viewport. Corrected explicit device setup. Observer count(2 vs1) and withdrawal event count(4 vs1) also fail with original50c3b99 application files restored; these pre-existing tracking expectations remain outside this camera correction. Context summary exceeded its limit; shortened and refreshed successfully. Independent review caught pointer grab snapping and local3D vertical offset; added grab-offset/rotated-bounds regressions and centered manual models.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-15T08:55:19.271Z","exitCode":1}
```

- 2026-11-15 final correction:30 focused unit tests and16 focused camera/landscape browser tests pass. A temporary baseline trace folder was outside the normal ignored test-results path and triggered formatting; moved the artifacts to /private/tmp, then lint/typecheck/context/docs passed. Preview diner build passed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-15T20:11:10.026Z","exitCode":1}
```

## PR162 portion preview return destination — November 15, 2026

Closing a preview opened from Saved reset the accessible back label to Menu while the callback still returned Saved. The real-browser regression failed before the fix. Capture the label when opening and restore it on close; the integrated Compare-origin case is covered too. Preview disposal now participates in the existing detail cleanup with artwork and Save, preserving current navigation and refresh behavior.

- Reconciliation check: an over-broad external conflict-repair regex consumed the detail module after its import conflict. TypeScript, browser startup and independent review caught missing exports before any push. Restored the full module from #196 and reapplied only the portion lifecycle changes. Existing detail/Compare tests plus both portion-return regressions verify the restored module.
- Full offline Python discovery in the existing Linux service image ran 655 tests in 55.408s; four spatial browser-harness tests could not start because that image has no Node binary. This is an environment failure, not a passing suite. Rerun those tests with the existing host Node environment; no provider networking was enabled.

## 2026-11-15 full Chromium run flakes on the Compare design follow-up

- Check: `pnpm exec playwright test tests/e2e --project=chromium` on feat/s6-din-05-compare-design-followup.
- Result: `search.spec.ts:154` (two `dish_viewed` fixture logs during search) and `tracking-outbox.spec.ts:218` failed only in the full parallel run; both pass alone, and `search.spec.ts --repeat-each 4 --workers 4` passed 28/28 both with and without this branch's diner changes.
- Cause: not confirmed; timing-sensitive under full-suite load (1 s visibility timer and outbox fill), not the search styling.
- Prevention: rerun a single full-suite failure in isolation and with `--repeat-each` before treating it as a regression.
<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-15T17:43:19.710Z","exitCode":1}
```

```json
{"id":"ERR-20261115-PUBLISH-TEST-SLUG","status":"resolved","area":"publication-tests","cause":"The new database test expected hyphens, but the existing automatic restaurant link allocator uses underscores. Runtime behavior was correct.","prevention":"Assert the existing allocator's contract, not the Figma sample spelling.","sources":["backend/src/owner-publication.integration.ts","backend/src/restaurant-link.ts"],"regression":"The publication/link integration assertion now expects synthetic_preview_cafe; rerun evidence is recorded on the PR."}

{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-11-15T23:54:00.059Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-15T17:46:45.853Z","exitCode":1}
```

```json
{"id":"ERR-20261115-PUBLISH-CONTEXT","status":"resolved","area":"context-handoff","cause":"The initial publication handoff exceeded the bounded summary; later UI/test edits invalidated its refreshed fingerprint.","prevention":"Keep the bounded summary and refresh after the final source and test edits.","sources":["docs/CONTEXT.md","scripts/context.mjs"],"regression":"Final pnpm check passes all functional, context and documentation checks; publication browser regressions pass separately."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-15T18:06:14.398Z","exitCode":1}
```

```json
{"id": "ERR-20261115-PREPARED-WORKER-REDIRECT", "status": "resolved", "area": "prepared-menu-fetch", "cause": "Node accepted redirect error, but workerd rejects that fetch option, making valid hosted previews return 503.", "prevention": "Exercise request options in the deployed runtime; use manual redirect handling and reject non-success responses without following.", "sources": ["backend/src/owner-publication.ts", "backend/src/owner-publication.test.ts", "backend/src/owner-publication.workerd-harness.ts"], "regression": "New network-free workerd test failed before the fix (502 instead of 200), then all 11 prepared publication tests passed; real public fixture also passed in local workerd after correction."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-15T18:30:31.359Z","exitCode":2}
```

```json
{"id": "ERR-20261115-PREPARED-NODE-URL", "status": "resolved", "area": "test-types", "cause": "The new workerd test used the Worker global URL type with node fileURLToPath, whose iterator types differ.", "prevention": "Import URL with fileURLToPath from node:url, matching the existing workerd test.", "sources": ["backend/src/owner-publication.test.ts"], "regression": "Final pnpm check passes typecheck, 1851 unit tests and 106 script tests."}
```

## PR196 focused search placeholder contrast — November 15, 2026

The empty focused search kept its dark-surface placeholder colour on a light surface. A browser-computed WCAG contrast check reproduced 2.3557:1 (required 4.5:1); the generic axe scan alone did not catch this pseudo-element. The focused placeholder now uses the existing neutral-600 token. `tests/e2e/search.spec.ts` covers the actual focused placeholder; 66 related Chromium checks pass in 1.1 minutes.

- PR162 merge validation: the first context check exceeded the 1,000-character summary limit. Shortened the three affected summaries while retaining current module behavior; context/docs/build pass. Integrated camera checks passed 78/79 before updating the old back-icon selector to the authored #196 SVG and restoring the #162 search image.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-15T20:15:41.960Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-15T20:22:18.664Z","exitCode":1}
```

## PR162 portable browser artifacts — November 15, 2026

CI run `43757839050` passed application/Python/build/database checks but three landscape cases failed with ENOENT writing screenshots under `/private/tmp`. The local machine already had that directory, masking the portability issue. Landscape and opt-in upload captures now use `testInfo.outputPath` so each test gets a runner-owned artifact directory. The three affected cases pass in 13.1s without changing their assertions or application code. PR documentation also failed because the required contract labels were missing; the description was corrected without weakening its check.

{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-16T00:46:28.817Z","exitCode":2}
```

```json
{"id":"ERR-20261115-REVIEW-RELEASE-DEPENDENCY","status":"resolved","area":"narrow-release-composition","cause":"Promoting the authored review controller from develop omitted its existing RestaurantDetails and details imports; typechecking and the first browser startup exposed the missing dependency.","prevention":"Trace transitive imports when promoting a frontend slice to main; complete typechecking before starting dependent browser tests. Reuse the authored dependency rather than create a substitute.","sources":["frontend/console/src/owner/OwnerMenuWorkspace.tsx","frontend/console/src/onboarding/RestaurantDetails.tsx","frontend/console/src/onboarding/details.ts","frontend/console/src/onboarding/details.test.tsx"],"regression":"Original S05 source and tests promoted unchanged. pnpm check passes; workspace 45 cases and review preview 9 cases pass. No profile-save API or hosted acceptance is claimed."}
```

# ERR-20261115-DATA01-CORS — routing diner observation preflight

Hosted preflight from the configured routing-staging diner returned 204 without
Access-Control-Allow-Origin. Public-menu reads allowed that origin but observation
writes used the older fixed list, preventing browser delivery before token checks.
The regression in backend/src/index.test.ts failed with null instead of the exact
origin, then passed after both paths reused the existing staging-only rule.
Production/unconfigured/lookalike origins and missing-token denial are covered.
Hosted redeployment/retest and the twelve joined DATA-01 cases remain pending.

## ERR-20261116-OWNER-PROFILE-ADAPTER — saved details reopen

The new profile-save/reload browser case reproduced a S05 crash: the adapter
passed profile `photoId` into the authored text-only details form. Its existing
field validator correctly expects strings, and `null.trim()` failed. The live
adapter now explicitly passes the six authored text fields; private photo data
stays on the existing photo prop. The same regression passes after the fix,
including submission status and cancelled sign-out retaining unsaved edits.

## ERR-20261116-OWNER-TEST-FIXTURES — fixed candidate during browser checks

The first workspace run used obsolete processing/navigation expectations and an
incomplete required serving-size fixture. Assertions now follow #207's explicit
empty/queued states and still verify saved work; valid dish fixtures include the
authored required fields. Editing served source during that run also triggered
Vite HMR while a photo case was clicking Continue. An uninterrupted rerun passes
that case. Candidate source must stay unchanged until browser execution ends.

Two read commands used guessed filenames and returned path-not-found. Subsequent
inspection used targeted file discovery; no missing-file result was treated as
implementation evidence.

## ERR-20261116-OWNER-SESSION-GENERATION — cross-tab identity change

The connected workspace suite exposed an old request returning a local token
denial after another tab had signed in as a new owner. Its stale callback expired
the new session before React cleanup ran. Session-expiration callbacks now check
the identity generation that created them. The original cross-tab regression
passes five consecutive runs (13.8s); actor-bound token rejection is preserved.

## ERR-20261116-PREVIEW-CONTROLLER-IMPORT — synthetic walkthrough isolation

The strict preview build rejected a contracts label pulled in through the live
publication controller. The existing DraftMenu presentation was moved unchanged
to a data-only file used by both controller and demo. No analytics assertion was
weakened. All five console-preview build/isolation tests pass (3.79s).

## ERR-20261116-OWNER-REMOVAL-VERIFY — visible draft snapshot

Independent review found that verification's final count still included removed
drafts. A remove/Undo/remove/verify browser sequence reproduced a false conflict
after successful writes. The confirmed snapshot now uses the same nonremoved
predicate as the rendered review list. The extended S10 regression passes.

The PDF cross-check also identified the missing account-to-details transition
and demo-only progress coupling. Both reuse existing screens and setup rules.
The original S05 photo-baseline regression exposed a compatibility distinction:
private blob URL arrival is not a changed saved photo. The live adapter supplies
stable photo identity; callers without it retain the authored URL-baseline rule.

The final snapshot also rejects a removed original when another tab adds a new
unverified draft with the same active count. The fixture reproduces the stale
success before the identity predicate is corrected. The final 50-case workspace
suite passes in 54.4s. Its delayed-review test now waits for initial hydration
before delaying the intended editor request; direct loading/picker states retain
their existing account-menu helper behavior.


<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-16T08:53:58.689Z","exitCode":1}
```

## ERR-20261116-OWNER-BACKEND-CONSOLIDATION — combined correction contract

Combining the original serving-size/photo/allergen corrections with numeric
serving count produced twelve editable fields while the incomplete-field command
still allowed eleven. The new all-fields regression failed with the intended
array bound, then passed after deriving the bound from the existing enum. The
focused contract/review/profile/producer run passes 105 tests in 1.01 seconds.

A placeholder test was started before parallel conflict resolution had finished
and failed collection on a contract diff marker. Source collection was paused
until the candidate parsed. The stable placeholder/auth tests then passed. The
optional formatter command was unavailable; the installed repository Biome
formatter was used without installing another dependency.

The combined typecheck found a duplicated profile import left by three-way
reconciliation. Removing that duplicate preserves the shared profile module;
the complete typecheck then passed. Windows audit helpers also required explicit
UTF-8 decoding; the affected merge buffers were restored before validation.

The first combined database run passed all 396 SQL assertions and 161 integration
cases, then failed an older test that expected a stale verification receipt to
report success after an extraction retry. The reconciled guard intentionally
returns a version conflict. That assertion now requires the denial and still
checks the new draft remains unverified; the existing same-version replay and
new-version re-verification assertions are retained. A fresh full run is required.

The subsequent full database run passed 396 assertions and all 162 integration
cases (37.44 seconds), followed by the disposable local Worker smoke. The first
aggregate unit run also exposed a redundant incoming dashboard edit-action prop:
the retained setup rules already supply the original accessible Edit action.
The duplicate branch and its redundant assertion were omitted; the original
dashboard tests remain intact. The final aggregate check passed 1,991 unit and
117 script tests. No profile status or publication gate was relaxed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-16T10:04:42.388Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-16T10:06:30.671Z","exitCode":1}
```


## ERR-20261116-DINER-MAPPING · Local implementation checks

The new producer regression first failed because `portion` was rejected by the request schema. The header regression was added for ignored published logos; its first combined run also exposed incomplete DOM test doubles. Generic fallback icons required updating the previous no-icon expectations and DOM doubles. The profile test double initially inferred a zero-argument query and failed TypeScript; its SQL argument is now explicit. Regression locations: `backend/src/bundle-producer/produce.test.ts`, `frontend/diner/src/menu/menuScreen.test.ts`, `frontend/diner/src/menu/icons.test.ts`, `backend/src/restaurant-profile.test.ts`.

Local setup initially used Node 24.14 and offline installation missed a locked package. Node 24.16 (Intel) and the locked dependencies were downloaded; no dependency versions changed. The first browser launch found port 5173 occupied, so bounded test copies use isolated ports 5193/5194. No existing server was stopped. Final results are recorded in the PR; these initial failures are not acceptance evidence.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-16T10:18:12.130Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-16T10:23:30.925Z","exitCode":1}
```


### ERR-20261116-DINER-MAPPING follow-up

The unrestricted focused profile database integration passed (persistence, unauthorized venue/viewer rejection, stale versions, idempotency and replay). The standard full database runner exceeded its 120-second integration deadline after all 13 SQL test files passed. The first full unit run could not bind local auth test sockets or write the Worker tool log; 1,941 assertions passed, while auth/Worker setup and local-session cleanup failed. The full test runner was then rerun with local server access. Browser authoring corrected strict label selectors, the configured auth origin, and duplicate notice rendering. Browser testing also found the unknown-status dashboard hid the profile edit action; `FirstDashboard` now exposes editing independently from verification state. Review fixes and regressions cover broken-logo replacement and conflict recovery without losing the form's edits.

The unrestricted full Vitest run passed 1,962 tests (5 skipped). The script suite passed 116/117; its unchanged app-site overlap test compared `/var` and `/private/var` aliases and received the filesystem's EINVAL rather than the expected application error. Final checks use canonical `TMPDIR=/private/tmp`. No app-site source change is included.

The extended disposable-database integration run completed with 151 passed and three failures in existing `backend/src/dish.integration.ts` cases: owner browser transport, team analytics authorization, and real-JWT staff persistence each exceeded their 15-second test deadlines. These remain unresolved full-suite failures; the new Screen 5 integration passed. No timeout or application behavior was weakened to obtain a pass.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-16T10:41:00.627Z","exitCode":1}
```

### ERR-20261116-DINER-MAPPING database follow-up

The standard local database runner again exhausted its 120-second child-process deadline. An isolated diagnostic reproduced only the browser-transport case at 15 seconds; analytics completed in 3.1 seconds and real-JWT persistence in 0.3 seconds. Chromium startup/document navigation consumed the same test budget as API assertions, and the fixture silently reused an unrelated listener when port 5174 was occupied. It now routes only the synthetic document at the allowed console origin, moves browser startup into the existing bounded setup hook, and closes the browser in teardown even after timeout. Worker API/database calls and all authorization/persistence assertions remain real. The sequential integration process budget is five minutes; individual test/hook deadlines remain 15/45 seconds. The launcher regression still rejects child timeout/nonzero results. Full rerun results belong in the PR.

CI run 43849900559 already passed all 154 database integration tests, but its browser lane found an old local-demo selector for the removed text wordmark. The demo now waits for the header container; the dedicated published-logo test still checks image rendering and broken-image text recovery. PR documentation failed because three required contract field labels were missing; the description now supplies those labels without relaxing its validator.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-16T10:46:32.976Z","exitCode":1}
```

The first lifecycle fix used a routed HTML document; Chromium then rejected its first real API fetch, and the complete suite reported 153 passed/1 failed. Restored an owned real HTTP document server in the setup hook, with occupied-port errors now failing setup instead of adopting another server. No browser security flag or API/CORS assertion was bypassed.

Final `TMPDIR=/private/tmp VITEST_MAX_WORKERS=2 pnpm verify test:db` passed all 13 SQL files, all 154 integration tests (39.46s Vitest duration), and the local Worker startup/demo/cleanup smoke. The original three timed-out cases passed with their existing 15-second deadlines.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-16T17:44:40.365Z","exitCode":2}
```

## ERR-20261116-SERVING-AR

Source inspection found the authored Screen 9 Serving Size input disabled and absent from saved/approved/public contracts. Added optional owner-confirmed count through both manual and extracted review paths. The first focused suite exposed a stale exact expected draft payload (new unknown count is null); updated it to retain the explicit unknown. Typecheck caught the explicit-undefined count under exact optional properties; the AR call boundary now declares that input. New producer/scale regressions bind measurements to the approved count, not a count-based multiplier. Existing events without the optional field retain their shape.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-16T17:49:53.815Z","exitCode":1}
```

The independent review found `publicBundleToWire` omitted `serving_count`, disabling measured AR on actual published deliveries. A new published-loader regression failed before the mapping fix and all 31 loader tests passed afterward. The first full check passed 1967 unit tests and 117 script tests but detected a stale diner context fingerprint; refreshed it after reviewing the serving-count handoff. Browser regressions passed saved/reloaded Screen 9 count, matching published calibration, cross-dish navigation, mismatched calibration rejection, and approximate fallback labels.

The full affected browser run passed 57 cases and failed an outdated exact motion-label expectation after adding the required approximate notice. Updated the expectation. A separate original-photo comparison path still replaced that notice; the new serving browser regression reproduced the missing label before the one-line fix. The comparison return now uses the same approximate label as initial display and motion changes.

## ERR-20261116-PR215-REVIEW

Sai's count-only correction case reproduced on a disposable real database: the effective count changed but the draft remained version 1 and verified (expected version 2/not_verified). Reused PR213's draft-before-review locks and same-transaction invalidation; added count-only correction/retry/stale-verification coverage. Profile source inspection confirmed two projections writing the same event stream. Reused PR213's canonical fields/status/photo-ID contract, routes and unchanged migration; removed the undeployed PR215-only migration. Added actual HTTP upload/save/export integration through the shared profile and exact byte checks. No cloud database or deployment was changed.

The full reconciled database suite passed 14 SQL files and 158 integration tests plus Worker smoke. Independent correctness review found a same-photo recovery defect inherited from the canonical upload path: receipt/hash deduplication skipped storage repair. The added HTTP regression removed the synthetic stored object and reproduced failed export after reupload. Upload retries now verify or repair only the exact authorized hash-bound bytes, preserving photo IDs and profile history; the same-key and new-key recovery paths are covered.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-16T22:36:28.170Z","exitCode":2}
```

Final typecheck caught the optional storage-reader interface in the retry repair route. The route now treats an unavailable reader as an unverified object and restores the authenticated exact bytes through the existing writer; it does not claim a verified object without reading it.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-16T22:37:38.938Z","exitCode":1}
```

The follow-up callback edit introduced two extra spaces; the aggregate formatter caught it before type/unit stages. Applied the repository formatter and refreshed context before rerunning.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-17T02:31:10.263Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-17T02:34:07.716Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-17T02:37:57.083Z","exitCode":1}
```

### ERR-20261117-OWNER-PROFILE-NAVIGATION

Independent review of the latest authored screen refinements found that a delayed
restaurant-profile save reopened source selection after the owner had already
returned to the dashboard. The focused browser regression reproduced the missing
dashboard heading before the fix. The save now reuses the existing view-generation
fence: persistence and its notice complete, but an abandoned view cannot navigate.
The same regression passed afterward (1/1, 3.9s including startup). No authored
screen, button placement or save/authorization semantics changed.

### ERR-20261117-OWNER-OCR-RECONCILIATION

The final PR207 source comparison found omitted recovery copy, uploading-state
guidance and outcome regressions in the consolidated branch. A focused unit test
reproduced generic guidance for an exhausted provider allowance; a browser test
reproduced queued copy while a file was still missing. Restored the original
source increments and adapted its five outcome/correction cases to current S09.
All seven job units and six OCR browser cases pass. The copied retry assertion
also exposed an older fixture omission: it now mirrors the existing SQL
GREATEST(max_attempts,attempt_count+3), without changing backend/provider budgets.

### ERR-20261117-REVIEW-UNDO-PENDING

The expanded workspace run passed 58 cases and reproduced a dropped Undo click:
the removal notice appeared before its status refresh completed, while the
shared command runner still rejected concurrent work. A delayed-read regression
confirmed Undo was incorrectly enabled. ReviewDishes now reuses its existing
pending prop to disable Remove/Undo and defers Undo focus until it is enabled.
The corrected case passed three repeats in 11.3s. The first edit accidentally
put the effect guard in the adjacent verification dialog; browser execution
caught the undefined variable, and the edit was corrected before commit. Screen
markup, placement, command identity and persistence remain unchanged.
## ERR-20261117-ARTWORK-PENDING-AUTHORITY

The backend-only PR210 review reproduced a private-read authorization gap:
the pending-artwork reader accepted a membership that could be revoked after
route preflight. The focused regression resolved instead of rejecting before
the fix. The reader now reuses existing staff authorization with a membership
row lock inside the same transaction as the tenant-scoped read; the route passes
the verified actor. Unit denial/rollback and real-database revocation regressions
pass. Full database verification passes 14 SQL files and 156 integration tests
(37.39s), plus the local Worker smoke; disposable resources were cleaned up.
No profile/frontend code, admission grant or hosted migration is included.

Context refresh initially rejected the expanded backend summary's length.
Shortened that index summary without changing scope, refreshed its fingerprint,
then passed the full check (1,962 unit and 117 script tests, lint/types/context/docs).

## ERR-20261116-BACKEND-SPLIT-COMPATIBILITY

Separating the existing backend from held PR213 exposed a compatibility issue
with develop's unchanged manual-draft caller: omitted serving fields were required
by the inferred request type and normalized away saved serving metadata. A
focused real-database regression reproduced size/count loss. The shared request
now accepts legacy omission; the existing locked save transaction preserves
omitted extensions while explicit null clears them. Request hashes keep legacy
omission distinct from clearing, and event snapshots preserve replayed values.
Focused verification passed 16 unit tests, 23 real-database owner-menu cases
(6.84s), console typecheck and formatter checks. A receipt assertion was corrected
to compare its JSON wire snapshot with PostgreSQL dates; no runtime check was
weakened. Full standalone checks are recorded on the wiring PR.


### ERR-20261117-OWNER-MERGE-CONTEXT

The PR213/develop reconciliation first exceeded the context node summary limit
while combining the existing backend and report-reference descriptions. Context
refresh rejected the oversized summary before checks. The summary was condensed
within the existing 1000-character limit; module paths, both handoffs and runtime
behavior were retained. This was documentation normalization, not a runtime failure.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-17T05:17:56.435Z","exitCode":2}
```

### ERR-20261117-OWNER-MERGE-OPTIONAL-SIZE

Merging PR217 compatibility into PR213 reproduced TS2375 in the review adapter:
the optional serving-size contract could produce an explicitly undefined property,
which ReviewDish rejects under exactOptionalPropertyTypes. The focused existing
adapter suite also failed its omitted-property regression before the fix. A
conditional spread now omits only undefined and preserves explicit null/text.
The five focused adapter cases pass; authored markup, styles and tokens are unchanged.

### ERR-20261116-OWNER-PREPARED-BOUNDARIES

Focused disposable-DB regressions reproduced accepted-draft Remove/Undo clearing
verification, reopened drafts losing legacy canonical IDs, and an unused private
logo returning HTTP 200. Removal now preserves unchanged content verification;
reopening retains its association and preparation reuses that ID. The first ID
retention edit hit the original pending-link SQL checks. Only the confirmed
unreleased Part A forward migration adjusts those two checks; applied migrations,
tenant FK, pending reviewer metadata and superseded exclusion remain unchanged.
A further regression reproduced public prepared bytes before publication. Reads
now use the existing exact current-publication join, snapshot asset membership
and no-store; authenticated owner preview images use revocable object URLs.
An isolated-worktree setup initially lacked installed dependencies; frozen offline
installation reused the existing lockfile. A new test ArrayBufferLike typing and
one historical null-association assertion were corrected without weakening
runtime validation. A process-only diagnostic lost a dollar-prefixed variable in
nested PowerShell double quotes; the corrected single-quoted invocation succeeded.
This repeats the existing PowerShell quoting guidance and changed no source.
Check passes (2011 unit cases and 117 script cases); disposable DB passes (415 SQL
assertions in 16 files, 170 integration cases and local Worker smoke). Browser and
build evidence is recorded in the handoff. No hosted state changed in these fixes.

### ERR-20261116-LEGAL-RECONCILE-CONTEXT

The PR201 merge handoff script initially addressed context graph `modules` rather
than its actual `nodes` key and stopped before writing. Reading the schema and
using `nodes` resolved the documentation-only failure. Context validation,
documentation links and typechecks pass; no runtime source was changed by repair.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-17T06:48:17.646Z","exitCode":1}
```


<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-17T06:27:32.274Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"test","timestamp":"2026-11-17T06:27:32.274Z"},"cause":"The focused main assembly restored the authored onboarding preview entry without its two existing sample-image imports. Normal live builds passed; the preview-only script check correctly failed.","prevention":"Carry the exact existing demo asset dependencies with a restored preview entry; do not invent replacement images or ship synthetic demo entries in the normal build.","regression":"Restoring the unchanged merged demo-assets made the focused preview guard pass, then the complete release pnpm check passed 1727 unit and 100 script cases. No deployed state or account changed."}
```

```json
{"kind":"resolution","references":{"runUrl":"https://github.com/vivienk/peekaplate/actions/runs/44033221178"},"cause":"The preserved main camera regression expected the earlier calibration copy; the promoted serving-bound guard correctly displayed matching serving/plate measurements not supplied. All earlier browser suites passed, and only this wording expectation failed on desktop/mobile.","prevention":"Reconcile visible wording assertions when promoting the reviewed serving-count guard alongside the preserved deliberate camera entry.","regression":"The exact expected approximation wording is updated without runtime changes. Both desktop/mobile published-camera cases passed locally in 8.1 seconds, retaining the deliberate click, one camera request and cleanup assertions."}
```

### 2026-11-17 — Owner retest corrections

The first report-source DB test failed because its legacy synthetic fixture used live-class facts. The final selector preserves that fixture unchanged and reads test facts only for the two newer approved demo venues. New real Worker/DB cases distinguish test/live/demo cohorts; the full database check passes (172 integrations plus pgTAP and smoke).

The description-control test initially expected the former wording after the live control became extractive shortening. Its assertion now checks the truthful label and retains disabled-without-provider coverage. The full check passes (2,113 unit and 119 script tests). A context refresh also rejected an appended summary above the documented 1,000-character bound; summaries were condensed and context validation passes.
### ERR-20261117-PORTION-REVIEW-SETUP

The plain Python service-test command could not import the processing package;
adding `processing/src` to the invocation's module path passed all 23 tests.
During the PR219/develop context-only conflict resolution, a pre-write assertion
correctly detected that new portion sources were absent from the backend node.
The following refresh still saw unresolved markers and failed. Adding the source
paths, resolving the summary and refreshing fingerprints repaired the context;
no runtime behavior was changed by this repair.

The final console-summary sentence exceeded the existing 1000-character guard;
the verification runner rejected it. Condensing existing walkthrough prose kept
the same responsibilities and restored context/documentation checks. The first
reconciliation push preceded this final failed check; the immediate forward
documentation correction passed both checks before its push.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-17T09:21:40.192Z","exitCode":1}
```

### ERR-20261117-HTML-INTAKE-REVIEW

PR222 quality failed because the backend context fingerprint and PR documentation
field were incomplete. The backend summary, source list and handoff now describe
structured HTML intake; context refresh/check passes. Focused regressions also
reproduced competing offers selecting the first price and fallback discarding the
first fetched source. Singleton-offer parsing and source reuse fix those cases.
The first failing source-reuse test left a queued mock response; resetting mocks
between tests isolates failures. All 14 targeted parser/intake tests pass.


### ERR-20261117-PORTION-RUNTIME-HANDOFF

A connected-Brave reproducer showed that retrying generation with an unchanged
saved photo never retriggered the effect. An explicit successful-save retry
signal now requests generation again; ordinary text edits do not. The permanent
browser regression and local RED/GREEN evidence cover the same-photo retry.

Transport regressions reproduced cached failures blocking retries, an absent
dedicated service configuration despite the existing extraction destination,
and unbounded response-body duration/size. Successful manifests alone are cached;
the complete dedicated pair or existing extraction pair is used, with a bounded
stream and whole-response deadline. Seven focused transport cases pass.

The first actual non-root Linux cutout request could not read the model downloaded
as root during image build. Read-only model permissions fixed it. The rebuilt
image produced two hash-validated layers from an opaque synthetic JPEG with
networking disabled, removed its temporary directory, and made no provider call.
Native Windows cannot run the Linux-only service lock path; the real container
provided that evidence instead of treating mocked Python tests as acceptance.

The new public portion route initially checked mutable draft/current-revision
state, causing edits to hide a still-published asset. A real database regression
reproduced the failure. Serving now uses the exact hash-verified published
approval/photo binding, while new preparation remains current-version strict.
Eight preparation integrations and 80 producer tests pass after the correction.

Focused-main assembly preserved the main-only performance presentation, lazy
diner camera loader and shared command-error helper instead of copying their
older develop counterparts. A scheduler regression also reproduced skipped
photo retention when artwork cleanup was disabled; independent cleanup calls
retain both behaviors, including an artwork run after photo cleanup fails.
The first context refresh still referenced a deliberately excluded local-only
AI component; pruning absent paths and refreshing fixed it. The remaining two
lint observations were formatting-only and were corrected before final checks.

Hosted migration preflight first queried the standard Supabase history schema,
which this project does not use. Reading the existing operator script identified
public.schema_migrations. Both required forward versions were absent, then were
applied with explicit operator approval and independently verified, including
forced RLS and invoker/security-barrier view options. No account grants changed.

The final frontend review identified duplicate demo performance-frame markup
introduced during selective assembly. Restoring the exact main Perf declaration
reuses PerfFrame for both demo and live views. The first text-boundary replacement
also copied adjacent declarations and failed parsing; declaration-aware selection
removed that duplicate. The authored performance and live-page regressions pass.

PR223 CI exposed an older operational assertion applying the one-second health
probe deadline to every host request, including the separate 220-second private
portion request. Scope the health assertion to waitForReady; existing portion
transport tests retain the processing deadline check. Runtime budgets are unchanged.
The initial PR body also lacked required template headings; those were restored.

PR223 browser CI passed318 cases but exposed three stale test expectations: the
S10 count copy still said extracted, and the category-ID checks included unrelated
native options from the demo AI selector. Update the exact copy and scope IDs to
the category listbox; preserve its pointer, keyboard and accessibility assertions.

The next CI stage passed the primary 321 browser cases but failed 16 workspace
cases whose report fixtures still had empty menus. The saved-verification gate
correctly kept navigation locked. Report/AI cases now opt into verified saved
dishes, while negative setup cases remain empty. The screenshot journey verifies
through S10 before opening reports and asserts that verification did not publish.
The report fixture also exposes its actor/venue-bound reference so analysis tests
exercise forwarding instead of the obsolete body-only request. CI must confirm
the repaired browser paths; these fixture edits do not weaken runtime guards.

The repaired workspace run passed 64 cases. Its two viewport screenshot cases
then exposed an assertion checking the shell sidebar while S10 intentionally
renders without that sidebar. Assert no verification request before the explicit
action instead; the separate shell tests retain locked-navigation coverage.

## November 17 — hosted portion request rejected before transport

S09 persisted the dish/photo but its hosted portion POST returned503. R2 source
size/hash matched the database and the configured destination matched the existing
extraction Worker. Temporary allowlisted diagnostics isolated a redirect TypeError.
Installed workerd reproduced `redirect: 'error'` rejecting before any outbound call;
`manual` exposes the response without following it. The API and extraction-host
portion requests now use manual redirect handling and preserve non-OK rejection.
Actual-function workerd regressions cover successful dispatch and redirected
responses. No secret, raw log, provider call or diagnostic endpoint is retained.

## November 17 — published SVG portion fell back to photo

Hosted generation, approval and S13 publication succeeded, but the diner repeated
the successful SVG background download and displayed its photo fallback. The
verified-layer reader discarded Content-Type; the renderer restored SVG MIME only
for development fixture URLs. Published hash URLs therefore produced undecodable
untyped SVG blobs. The shared reader now returns verified blobs with supported
image MIME, including the existing local upload SVG path. Unit regressions failed
before this fix and passed afterward. The published browser fixture now uses an
SVG background and opaque hash URLs, with unknown asset requests returning 404.

The first full local check encountered an unrelated workerd SQLite
`SQLITE_IOERR_TRUNCATE` during owner-publication startup and timed out one test;
1,882 tests passed. The unchanged 12-test publication file then passed alone in
3.33 seconds. This is recorded as a local runtime I/O failure, not a MIME defect
or a clean first pass; no production code or timeout was changed for it.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-17T12:46:27.318Z","exitCode":1}
```

## November 17 — S09 portion preview expanded the authored card

The generated cutout used full width and intrinsic height, bypassing the authored
120px media area. Restore the existing `s09-photo` presentation inside the
original 2.5D card. The existing retry browser scenario now checks that the image
remains inside that labelled card and at most 120px tall. Photo rights, source
evidence, serving metadata, approval and backend behavior are unchanged.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-17T16:40:16.627Z","exitCode":1}
```

## November 17 — develop/release reconciliation checks

The first lint check found line-ending/import-order formatting in the reconciled
backend entrypoint and contract exports. Targeted Biome formatting corrected it;
no behavior change. The focused 22-file backend run passed 447/448 tests; the
remaining workerd publication test failed at startup with SQLITE_BUSY_RECOVERY
and a timeout. The unchanged publication file passed 12/12 when run serially.
This is recorded as local runtime contention, not a fixed application defect.

## November 17 — empty ingredient proposals changed dish review state

The existing ingredient suggestion callback marked the dish AI-assisted and reset
review even when no new ingredients were returned. Two focused tests reproduced
the empty/duplicate result defect. Preserve the dish unchanged and report no
additional suggestions through the existing status line. Both regressions and
27 related tests pass. The initial optional draft-version type error in the new
callback was corrected using the existing version-zero fallback; typecheck passes.

## November 17 — empty ingredient suggestions changed review state

Two focused regressions showed the existing ingredient callback marked a dish
AI-assisted and reset review for empty or duplicate-only proposals. Preserve the
dish unchanged and report no additional suggestions through its existing status
line. The two regressions and 27 related tests pass. A transient optional-version
type error was corrected with the existing version-zero fallback.

The separate develop/main reconciliation passed 2,177 unit and 122 script tests.
Its first focused workerd run hit SQLITE_BUSY_RECOVERY at publication startup;
the unchanged publication file passed 12/12 serially. This is local runtime
contention, not an application fix. Reconciled line-ending/export-order lint
failures were formatted, then lint/typecheck/build passed.

## November 17 — ingredient fixture PostgreSQL parameter typing

PR227 CI run 44130472518 reached the real database and rejected the new fixture's
shared UUID/text parameter with `inconsistent types deduced for parameter $1`.
Both fixture inserts now cast the identity to UUID before its text projection;
runtime SQL is unchanged. The PR body also lacked an exact command in its PASS
entries; its verification records now use the required command format. Database
acceptance remains pending the corrected CI run rather than being inferred from
mocked unit tests.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-17T17:00:23.498Z","exitCode":1}
```
## November 17 — final develop synchronization runtime check

The reconciled tree passed lint/typecheck and 2,176 unit cases before the same
local workerd publication startup hit SQLITE_IOERR_TRUNCATE. The unchanged
publication file passed 12/12 serially in 3.36 seconds; all 122 script tests also
passed. Linux CI remains the final synchronization gate. No timeout or runtime
behavior was weakened to mask this local storage failure.

## November 17 — S13 preparation stopped at the historical menu chooser

The successful preparation response lost its menuId in the client, and the owner
controller only listed snapshots. The source-identity regression failed before
the fix (menuId missing) and passed afterward. Retain the returned identity and
reuse the existing authenticated preview/photo loader for exactly that snapshot.
Preparation failures retain explicit historical selection and retry; publish
still requires the existing confirmation. The authored S13 component/CSS is unchanged.

CI caught a new test reading captured requests while the shared preview heading
was still the loading heading. Wait for the authored preview phone before asserting
the exact request identity; do not increase timeouts or change runtime behavior.
The other 69 workspace cases passed in that run.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-17T17:56:42.641Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-17T17:58:08.991Z","exitCode":1}
```

## 2026-11-17 — Overview and restaurant-creation integration checks

PR230 adds authenticated POST creation on the existing staff workspace route;
the old GET-only CORS assertion was updated to include POST. The following full
unit run hit an existing workerd SQLite I/O startup failure; the unchanged
publication suite passed all 12 cases when rerun serially. No timeout or runtime
guard was weakened.

Hosted CI rejected the new KPI fixture because its zero opening count violated
the summary's contributing-session floor. Use schema-validated fixture values
and test a genuine zero average instead. The new creation case also selected
the S05 required label including its marker; use the textbox's accessible name,
as existing S05 tests do. Both corrections retain the original screen and API.
# 2026-11-17 PR230 browser test collection

CI run 44146794614 failed before workspace tests: the root Playwright suite could not resolve the runtime `@peekaplate/contracts/owner-report` import. Use the repository-relative contract source, matching root test execution. `pnpm exec playwright test --config playwright.workspace.config.ts --list` passes (74 tests); no browser or runtime behavior changed. An initial local listing used a nonexistent config filename; corrected to the existing `playwright.workspace.config.ts`.


<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-17T18:37:39.923Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-17T18:38:35.019Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-17T18:40:23.815Z","exitCode":1}
```
# 2026-11-17 PR230 final chart and completeness checks

Resolved: the first database attempt could not reach Docker Desktop; starting the existing daemon restored the unchanged runner. `pnpm verify test:db` passed all pgTAP files and 161 integration tests, including real summary buckets and sealed-scenario queries. Intermediate lint/context failures occurred while chart files and their fingerprints were being completed; final `pnpm check` passed 1,975 unit and 106 script tests, lint, types, context and docs. Independent review found an isolated known chart point disappeared beside a null bucket; `line-chart.test.tsx` reproduces the defect and verifies the corrected marker without displaying null as zero. Hosted reconciliation and deployment remain separate acceptance steps.

## 2026-11-17 — Owner AI provider failures lost diagnostic evidence

The two Responses callers replaced every provider failure with a generic public
503 and retained no safe server diagnostic. They also rejected hyphen/underscore
project IDs that the protected provisioning script accepts. Seven added regressions
failed before the repair while 79 existing cases passed; the same 86 cases passed
afterward. The tests distinguish a provider HTTP rejection, a timeout without an
HTTP response, and invalid output after HTTP 200, while retaining the generic
public body and the one-attempt boundary.

The shared provider reader now bounds success and error bodies while streaming.
Its 40 offline tests cover status preservation, unknown/malicious error codes,
timeouts, stalled bodies/cancellation, redirects and logging failures. Only fixed
classifications, numeric status and explicitly allowlisted codes reach server logs.
No historical hosted status or root cause is inferred from these synthetic tests.

The RTK wrapper was unavailable in this workspace; native Git and the pinned
Corepack/pnpm commands were used. Initial template/workflow path lookups used
nonexistent names; repository enumeration resolved the paths without source changes.

Independent review identified a local limiter rejection and a post-provider
database failure being mislabeled as invalid output in the first diagnostic patch.
Two added regressions reproduced both classifications. Wrap reservation failures
as request_budget and use an explicit internal fallback for unrelated local errors;
the public 503 body and authority/version error handling are preserved.

Three additional route regressions exposed a missing internal diagnostic for a
failed or malformed report reread and a failed initial description draft read.
These paths now log the fixed internal category, preserve the public response
and make no provider call. A revoked membership still returns 403.

The existing standalone launcher regression reproduced a CI failure when the
analysis route imported a command error with TypeScript constructor parameter
properties. The launcher uses Node's strip-only loader. Import the same shared
error directly and use explicit class fields so the launcher can load it. The
launcher test verifies startup and propagation of the frontend's exit status.


## 2026-11-17 — Screen 9 serving size did not reach physical portion placement

The owner serving text survived draft saves but did not carry physical measurements
into approved facts or the published portion. People served reached the diner only
as a count. Five contract/diner regressions, six owner form regressions and eight
backend regressions failed before the new measurement path was implemented.
The focused checks now preserve confirmed photo-bound dimensions across manual
and extracted edits, approval and immutable publication; unknown people count is
not an invented number or a physical scale multiplier.

The exact source-photo check needs EXIF-oriented dimensions. A rotation reproducer
returned raw 80 by 40 dimensions where the rendered source was 40 by 80. A bounded
JPEG/PNG metadata reader fixes that calibration-only path; ordinary photo reads
remain unchanged. Ambiguous orientation evidence cannot authorize physical size.
Published asset rereads use the immutable snapshot calibration, never the current
draft, so later size edits do not hide an earlier publication.

Local browser execution was blocked before test assertions: the pinned Chromium
was absent, its download was incomplete, and the installed Chromium could not
create a required socket under the host permissions. No sandbox settings were
changed to bypass that restriction. Browser assertions and screenshots remain
for the normal CI/browser environment. Docker/Postgres executables were also
unavailable locally; new database integration assertions require the CI lane.

The initial context refresh rejected a backend summary longer than the existing
1,000-character bound. The summary was shortened and the renamed editor path
corrected before refreshing fingerprints and running the combined checks.

Combined local verification passed: `pnpm check` completed 2,431 unit tests
(with five skipped) and 122 script tests, lint, types, context and docs.
`pnpm verify build` also passed, including the staging Worker dry-run.
Browser/database execution and real-device scale remain separate evidence.

## 2026-11-17 — Serving size must count people, independently of plate measurements

The first Screen 9 measurement implementation overloaded Serving Size with
centimetres and retained a duplicate People served field. The corrected form has
one Serving size (people) input and a separate optional Plate size (cm) control.
The canonical count never multiplies physical dimensions. New frontend regressions
failed before the correction; two diner-label regressions and eleven backend
behavioral regressions also reproduced the mismatch and stale count calibration.

An omitted calibration previously survived count-only changes because invalidation
checked only the photo and legacy serving text. Both manual and extracted commands
now invalidate it on canonical count changes, including clearing or supplying an
unknown count. Explicitly reconfirmed photo evidence can bind the same physical
plate to a new count. Immutable published snapshots keep their original facts.

Compatibility resolution treats an explicit canonical count or null as
authoritative. It only recovers an uncalibrated plain integer legacy value; notes,
fractions, ranges and older calibrated numbers stay unknown. Review and explicit
approval share that rule, so a recovered count cannot disappear between S10 and
publication when S09 was not reopened. Passive reads do not rewrite old drafts.

The new plate input initially allowed typing before saved-photo metadata loaded;
the photo-identity remount could discard that text. A regression reproduced the
enabled input and it now waits for the saved photo. Count edits retain typed plate
dimensions while clearing confirmation. Local browser execution retains the host
socket limitation recorded above; browser/database assertions require CI.

The combined check then caught a demo-bundle regression after all 2,482 unit
tests passed: the menu-review preview reached the broad contracts entry point
through new count-helper imports, including an unrelated analytics-report schema.
The existing no-analytics script gate failed (121 script tests passed, one failed).
A lean `contracts/portion` export and pure console count helper removed that
dependency. All six preview-build script tests passed afterward; the guard was
not weakened. The schema marker did not prove analytics was executed or sent.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-18T01:09:58.691Z","exitCode":1}
```

Final local verification of the people-count correction passed: `corepack pnpm check`
completed 2,482 unit tests (five skipped), all 122 script tests, lint, strict types,
context and documentation checks. `corepack pnpm verify build` passed, including
the staging Worker dry-run. Browser/database CI and physical-device scale remain
separate acceptance evidence.

CI run 44214796982 passed the quality and database lanes, then the new Screen 9
workspace browser regression exceeded its 30-second test budget while the other
74 workspace cases passed. The fractional-count assertion attempted to click
Continue even though that input intentionally sets the button's aria-disabled
state. Source inspection confirms that click cannot reach the custom validation
assertion. The test now checks the disabled state and uses the existing Enter-key
submit path, retaining the same timeout, both save/reload flows and screenshots.
Browser execution must confirm this correction on the next pinned commit.

Independent review found that removing an older calibration could erase the only
evidence that a bare legacy value meant centimetres. Manual and extracted saves
left the people count absent, so later approval recovered `28` as 28 people.
Six regressions failed through the actual save/review and approval commands,
including photo replacement, explicit withdrawal and incomplete review markers;
14 existing/control cases passed. The save paths now persist an explicit unknown
count when that calibration is lost. An incomplete count stays incomplete until
the marker is removed, then stays explicitly unknown unless a count is supplied.
No passive migration, historical revision or replay normalization was added.
All 20 approval cases and all 63 focused backend cases pass after the fix.

The combined post-review local checks passed: `corepack pnpm check` completed
2,490 unit tests (five skipped), all 122 script tests, strict types, formatting,
context and documentation checks. `corepack pnpm verify build` passed the
workspace builds and staging Worker dry-run. Current-head browser CI and the
independent delta reviews remain required; no hosted deployment was performed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-21T18:41:26.560Z","exitCode":1}
```
{"id":"ERR-20261121-CLOUD-001","status":"resolved","area":"pages-deployment-routing","cause":"Agent-mode Wrangler delegated new production Pages project creation to ordinary Worker upload.","prevention":"Apply the verified Pages creation opt-out in ERR-20261018-CLOUD-004. Confirm concrete project type, bindings and exact deployment target.","regression":"Cloudflare lists both intended Pages projects; the two newly uploaded, unrouted Workers were removed. No production domain or Meta staging deployment was changed."}

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-21T18:45:29.985Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-21T18:47:43.156Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"lint","timestamp":"2026-11-21T18:47:43.156Z","exitCode":1},"status":"resolved","cause":"Generated Wrangler and browser outputs were inside the lint scope.","fix":"Moved the generated output directories out of the candidate worktree.","regression":"pnpm check passed lint, typecheck, unit and script tests, context and documentation links after moving the artifacts."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-21T18:55:18.221Z","exitCode":1}
```

### ERR-20261121-TRACK-001 | Screen 13 preview counted as diner traffic

The published phone iframe loaded on the same origin as a standalone menu and
started production tracking. The desktop production browser regression recorded
PostHog requests from that iframe before the fix. The verified menu now starts
the shared analytics pipeline only in a top-level production window. Desktop
and mobile verify that the frame can render dishes and portions with zero
requests to either destination. The same URL in a standalone tab sends the
menu-view and portion event IDs to both intercepted destinations.

### ERR-20261121-AUTH-001 | Production signup confirmation required a second click

Opening the signup email landed on a callback with a Continue button before
the owner could sign in. The existing browser case required that extra click.
Production now exchanges the code automatically and returns to the owner
sign-in entry after verification. The browser regression checks an invalid
link followed by a valid one, exactly one successful exchange, URL scrubbing
and interruption during verification. It uses the Supabase SDK with fixture
HTTP responses.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-21T21:16:32.061Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"test","timestamp":"2026-11-21T21:16:32.061Z","exitCode":1},"status":"resolved","cause":"The local Workerd SQLite fixture reported SQLITE_IOERR_TRUNCATE and timed out during the full run.","fix":"Reran the affected suite in isolation and repeated the complete check without changing the fixture.","regression":"The eight isolated cases and the subsequent pnpm check passed."}
```

### ERR-20261121-PUBLISH-001 | Published production diner link rejected by Screen 13

Production published a fictional dish and returned HTTP 200 with the matching
diner URL. The console accepted only the staging diner host and displayed a
link error. The regression first reproduced `200 invalid_response`, then confirmed
that the owner client accepts the matching host and rejects a cross-environment
host, a mismatched path and a query. The normal copy and preview components
use the validated URL.

The same QA run found a separate form issue. Screen 9 allows a blank dish
description, but the bundle producer requires it and Screen 13 reports
`nothing_to_prepare` if every approved dish lacks one. Adding a description
through the existing editor allowed preparation and publication. The validation
and error message still need alignment.

### ERR-20261121-REPORT-001 | Published production venues could not load owner reports

Two isolated production restaurants published through Screen 13. Both owner
dashboards requested their own venue as `source=synthetic`; the production
preflight omitted the allowed-origin header. Production now has its own
source and origin gate, with a default Worker/database regression that uses
two owners and fixture PostHog responses. Hosted activation still requires
the secure production query binding and reviewed evidence.

The production provider adapter also has a regression for a disallowed
redirect. A local workerd probe reproduced that `redirect: 'error'` throws
before the request. The adapter uses `redirect: 'manual'` and rejects
non-success statuses without forwarding the private key.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-21T22:20:19.851Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-21T22:31:50.163Z","exitCode":1}
```

The first local database check overlapped an owner browser suite on port 5174.
The second overlapped the unit suite and hit the 15-second owner summary fixture
deadline. The following database-only `pnpm verify test:db` passed all 199
integration tests and the local Worker demo. Run these suites separately on this
workstation. No test deadline or database behavior was changed.

### ERR-20261121-ACTIONS-001 | Production owner Actions preflight had no allowed origin

The Actions list only allowed the previous development and staging origins.
An app-level regression reproduced the missing production CORS header. The
route now uses the existing owner console origin policy for GET and OPTIONS.
Production also requires the owner workflow flag. Bearer verification and
restaurant owner authorization remain required. The focused CORS, service, and
client tests passed. Hosted verification remains pending.

### ERR-20261121-PORTION-001 | Production portion container rejected its production origin

The Python app accepted only the staging origin, while the production Worker
forwarded its own origin. The Worker health test mocked the container and
missed startup validation. The app now validates the exact origin for the
supplied environment and reports that environment in health. The production
portion-only binding serves the existing private upload path while denying
OCR, source and budget endpoints. The Python startup regression and Worker
route and credential-scope tests cover the boundary. Hosted validation is
pending.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-22T05:38:04.684Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-22T05:45:49.556Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-22T05:49:29.193Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-22T05:50:20.723Z","exitCode":1}
```

The batch integration fixture advanced its clock five minutes while using a five-minute JWT.
The next request reached authentication with an expired fixture token. The fixture now covers both
reporting intervals with one test session and asserts HTTP status before parsing the report. Grouped
type checking also caught the Workers decoder options and invalid temporary error types. The batch
decoder supplies `ignoreBOM`, and unavailable production evidence uses `AuthUnavailableError`.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-22T05:52:18.337Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-22T06:00:05.014Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-22T06:32:07.207Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-22T06:33:42.669Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-22T06:36:06.883Z","exitCode":2}
```

The display-action count fields widened the legacy metric object with optional values, and the
metric-description map supplied an optional prop to the chart. Own display-action counts in an
optional sidecar on each production dish row and supply a complete set of metric descriptions.
The contract checks and production deep-link browser test cover the changed fields and chart cells.

The first backward-compatible projection returned before legacy report references were generated.
Keep the reference path and project only the response. The owner AI report-reference regression
test covers non-batch reports. The production database fixture verifies that a disabled compatible
Worker can still read a sealed batch and return its original fields.

## Production question box cannot submit a completed batch

Production report reads skipped reference issuance for completed batches. The signer's rolling
window check also required the report end time to equal request time. A signed-in owner could
therefore not send the question even with the UI and API flags configured. Use the report reader's
completed-batch calculation when signing, preserve the request anchor across the next batch
boundary and keep unknown freshness gated. The report reference and production browser tests
cover the signed submission and the empty-report state.

## 2026-11-16 direct-vision ingredient handoff

The new ingredient tracer initially failed because V4Dish rejected ingredients as an extra field; the existing direct path always emitted null. The enhancement adds bounded same-description proposals and reconstructable description spans without changing the public DishDraft or V1 artifact envelope. Vision transcription remains unverified; AI-02 still abstains from allergen/diet classifications.

The first integration fixture accidentally exercised run_pipeline's OCR default rather than explicitly selecting vision_v4. After selecting the intended mode, a second assertion wrongly required an empty box_evidence key that serialization is allowed to omit. Both fixture assumptions were corrected without changing transport validators or OCR evidence semantics.

Observed final verification: 11 ingredient controls, 35 input-mode/fallback controls, 17 review-export controls, 15 ingredient-intelligence controls and 14 service-artifact controls passed (92 total), with network blocked. Real-menu quality and hosted acceptance remain separate.

## 2026-11-17 V4 Google structured-output constraint

The frozen comparison traced every Google AI Studio V4 request with the schema only in
the system prompt and no API-level format field; saved responses arrived fenced and
sometimes malformed, so parsing fell back to regex salvage and could drop a dish
without a per-dish error. The request bind now sends `response_format` type
`json_schema` (name `v4_batch`, `strict: true`) carrying the unchanged
`V4Batch.model_json_schema()` dictionary, and the prompt's box examples use the same
named object. SDK schema conversion was refused because it rewrites the contract by
requiring optional fields; the schema hash is unchanged. A provider format rejection
is surfaced as an error and never retried prompt-only. Non-Google providers keep the
prompt-embedded schema, and the parser, attempt capture and deadlines are unchanged.

No live provider request was made by this change. Offline request-seam controls and
the authorized structured-output benchmark remain for parent execution; no accuracy
or acceptance claim follows.

## 2026-11-20 V4 price-evidence and provider extra_body regressions

Review and full-suite execution on the staged V4 changes reproduced two defects:
(1) `single_price_amount` skipped printed-text verification when `price_text` was
absent or blank, retaining a numeric `price_amount` without printed price text;
(2) `ModelProviderConfig.request_options` passed `extra_body=None` for Nara/generic
providers, failing `test_nara_settings_take_precedence_without_openrouter_parameters`
(`None != {}`). `single_price_amount` now requires matching non-empty `price_text`,
and `request_options` / the generic fallback pass `dict(self.extra_body or {})` / `{}`.
Regressions in `processing/tests/test_input_modes.py`, `processing/tests/test_vision_ingredients.py`,
and `processing/tests/test_workflow.py` failed before the fixes and pass afterward.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-20T18:00:47.405Z","exitCode":1}
```

```json
{"kind":"observation","references":{"check":"test","timestamp":"2026-11-20T18:00:47.405Z"},"status":"open","area":"local-docs-check","cause":"scripts/verify.test.mjs:62 invokes docs:check on the local working directory, which scanned gitignored local .agents/skills/* directories and reported broken template links outside tracked repository files. Zero tracked markdown files failed docs:check; the other 121/122 script tests and all Vitest unit tests passed.","followup":"Confirm docs:check and scripts/verify.test.mjs pass on a clean CI checkout without local gitignored .agents/skills/* folders."}
```

## 2026-11-23 V4 alternative ingredient review

The focused regression exposed that a bare alternative such as chicken or beef could retain both terms as affirmative ingredients. The projection now excludes ingredients in a clause containing an alternative, with an independent clause still retained. The regression is processing/tests/test_vision_ingredients.py::VisionIngredientTests.test_bare_alternatives_are_not_affirmative_ingredients.

## Owner totals disappear after a quiet reporting interval

The production owner route selected only the latest five-minute interval, so a quiet cutoff
hid earlier activity still present in canonical storage. San Francisco day mode accumulates
the restaurant-wide visit and open counts through settled cutoffs. Dish-level values and
protected rollups use one sealed, completed local day so successive refreshes cannot expose a
small intraday change. The production-report integration covers quiet cutoffs, late arrival
at midnight, fixed dish data, the CSV period and cross-restaurant denial.

The daily refresh timer stopped when a retryable error replaced the ready report. Keep its daily
mode tied to the same authorized report source while displaying the error, and clear it on terminal
access failures. The owner authentication browser test covers recovery on a later visible tick.

The first legacy fallback after the cutover still reused protected metrics from the previous
interval ending at the boundary. Mask both intervals in the response once the current cutoff is
past that boundary while retaining the underlying sealed report. The first daily active-time
summary also applied suppression from UTC buckets it did not expose. Use the completed Pacific
day and per-dish privacy floors for that summary. The signed production-report integration checks
the first fallback response and a ten-session cohort split across UTC midnight.

## Single-session production day reports

The new production day disclosure rule exposed legacy gates in the SQL reader, display-action
aggregation, and shared report serialization. The one-session contract regression failed before
the fix. Daily mode now accepts eligible single-session aggregates while retaining the legacy
floor outside that mode. The internal schema still validates nonzero denominators and strips
cohort counts from every public response. Typechecking caught generic schema indexing during the
change, which was corrected by narrowing to the existing metric-cell shape.

The local PostgreSQL fixture uses a temporary Vitest config with the embedded database adapter.
Vitest does not accept the setup-file setting as a command-line argument.

An initial daily refresh returned HTTP 503 after a completed day with one rendered portion.
The refresh used the legacy summary validator for the sealed daily baseline. The report reader
now validates the baseline with the production day schema, and the first settled refresh and
CSV export are covered in the production report integration.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-24T07:21:11.647Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-25T06:21:30.913Z","exitCode":2}
```

## 2026-11-25 signed-in menu URL padding

The released owner menu URL field rendered with 16 px horizontal padding and the pasted text overlapped both icons. The shared auth input rule loaded later with equal specificity inside the signed-in onboarding layout. The component-specific selector now keeps 44 px of padding on both sides. The signed-in URL/manual-source browser regression failed at 16 px before the fix.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-25T09:00:01.094Z","exitCode":2}
```

## 2026-11-25 menu-review first-run timeout during S7-VIS-05

- Check: `pnpm exec playwright test tests/e2e/menu-review.spec.ts tests/e2e/owner-menu-preview.spec.ts tests/e2e/owner-onboarding-screens.spec.ts tests/e2e/owner-onboarding.spec.ts --project=chromium` on feat/s7-vis-05-preserve-extracted-fields.
- Result: `menu-review.spec.ts:127` timed out waiting for the demo's "Menu state" control on the first run; `menu-review.spec.ts --repeat-each 3` then passed 27/27.
- Cause: not confirmed; cold dev-server start, not the price-options change (the test does not touch prices).
- Prevention: rerun a single first-run timeout before treating it as a regression.
- Also in this run: `backend/src/owner-publication.test.ts` ("uses Worker-compatible manual redirects without following a hostile Location") failed once inside the full `pnpm exec vitest run`; alone it passed 12/12 both with and without this branch's console changes. Likely load-sensitive; rerun alone before treating it as a regression.
## 2026-11-25 2.5D portion generation timeouts

```json
{"id":"ERR-20261125-PORTION-001","status":"resolved","area":"portion-cutout-timeouts","cause":"Each disposable cutout subprocess imported rembg, which unconditionally imports pymatting and triggers Numba JIT compilation/caching of unused alpha-matting kernels (>180s at 0.5 vCPU in production, or fast cache-locator failure under --read-only), while the console aborted portion POSTs at 120s and the Worker lacked waitUntil for R2 persistence.","prevention":"Set NUMBA_DISABLE_JIT=1 and OMP_NUM_THREADS=1 in cutout.py and Dockerfile warmup; give generateDraftPortion a 240s per-call timeout with timeout-specific copy; wrap processPrivateDishPhoto in executionCtx.waitUntil.","sources":["processing/src/peekaplate_processing/cutout.py","processing/Dockerfile","backend/src/owner-menu-routes.ts","frontend/console/src/owner-menu/api.ts","frontend/console/src/owner-menu/jobs.ts","frontend/console/src/owner/OwnerMenuWorkspace.tsx"],"regression":"0.5-vCPU 4g --read-only container repro with noka-ikari-steak-ramen.png: BEFORE took 3.54s (fallback_retained/automatic_cutout_unavailable with /tmp tmpfs only) and 69.04s (ready with writable /home/extractor tmpfs); AFTER took 9.36s (ready, matching portion_bd9fdd60ac726fa6c2a7ae055f27b93c). Unit, vitest, lint, typecheck, context:check and docs:check passed."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-25T11:19:02.122Z","exitCode":1}
```

Clarification for `ERR-20261125-PORTION-001`: both settings apply to the runtime cutout subprocess. The final change uses the existing Dockerfile and model download step.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-25T13:08:57.700Z","exitCode":1}
```

The Worker transport integration test reported SQLITE_BUSY_RECOVERY and timed out in the parallel suite. The full suite passed with `pnpm exec vitest run --maxWorkers=1` (2575 passed, 5 skipped). The source of the lock is unconfirmed.

## 2026-11-26 owner review gate database fixtures

The [database check on f50aba4e](https://github.com/vivienk/peekaplate/actions/runs/45947289663/job/140334842094)
found five cases that used incomplete drafts to exercise successful verification
or used a fresh approval to simulate previously accepted proposed ingredients.
The [owner workspace integration tests](backend/src/owner-menu.integration.ts)
now use ready drafts for those verification paths and seed the existing accepted
state directly for the legacy facts test. The complete database check covers
both these fixtures and the new rejection cases.

## 2026-11-27 Screen 9 photo rights and overlapping portion retries

Opening an existing draft started a generation POST while the rights checkbox was unchecked.
Screen 9 now reads the cached preview on reopen and sends generation only after an explicit
rights-confirmed action. The [workspace regression](tests/e2e/owner-workspace.spec.ts) covers
reopen, replacement and saving to review. Separately, an immediate retry could exhaust its 12s
backoff before the first request saved its result. The [transport regression](backend/src/owner-portion-preview.test.ts)
keeps both requests active and confirms the retry reads the record written to R2 at virtual 29s.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-28T05:12:48.140Z","exitCode":1}
```

The local test database could not start because Docker's Linux engine was unavailable.
The mixed manual and extracted dietary publication regression runs in the CI database lane.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-28T05:18:16.694Z","exitCode":1}
```

## 2026-11-29 Tripo regression environment

The system Python could not import Pillow when running the Tripo regression. The project environment provides its dependencies; `cd processing && uv run python -m unittest tests.test_generate_model.TripoTransportTests` passes.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-29T01:32:01.742Z","exitCode":1}
```

The context check initially rejected an eleventh handoff. Removing the oldest bounded handoff allowed context refresh and `pnpm verify context:check docs:check` to pass.

## 2026-11-29 Screen 9 alternate photo confirmation

The initial save attempt disabled the form before moving focus to the alternate
photo confirmation. Validate confirmation before entering the busy state so the
required field receives focus. The [workspace browser regression](tests/e2e/owner-workspace.spec.ts)
checks focus and confirms the alternate is neither uploaded nor approved before
the owner confirms it.

Readable camera JPEGs can carry XMP that the physical-calibration parser
rejects. Publish the capture with its exact frame dimensions and let the viewer
accept the swapped axes from EXIF rotation after checking its hash. The
[owner prepare integration](backend/src/owner-prepare.integration.ts) and
[diner browser regression](tests/e2e/portion.spec.ts) use the same synthetic
JPEG with XMP and rotated EXIF.

The local database suite's browser transport briefly collided with a parallel
workspace test on port 5174. Run the database suite with the workspace test
server stopped. The database migration and publication cases use the runtime
role in both environments.

## 2026-11-29 Screen 6 URL intake

The structured website lookup and linked-file fallback each spent a menu-page
hop, so an owner could import a file found two subpages away. Reuse the one
reached source and candidate list. The [intake regression](backend/src/ingestion/intake.source.test.ts)
failed before the fix and now proves only the original and first menu page are
requested. The [fetcher regressions](backend/src/retrieval/security.test.ts)
exercise the shared deadline during lookup and interrupted response bodies.

## 2026-11-29 Screen 6 static website menus

A supported public menu can store all dishes in a literal instead of a file or
Schema.org entries. The URL previously returned `menu_file_link_required` in
that case. The [HTML ingestion regression](backend/src/ingestion/html-menu.test.ts)
checks separate inline provenance and exact evidence, and rejects inert or
dynamic scripts. The [owner menu database regression](backend/src/owner-menu.integration.ts)
checks private review bootstrap through the runtime role without an extraction artifact.

The first local typecheck followed a backend-filtered install and could not
resolve workspace contract dependencies. A full frozen-lockfile install
restored those links and the backend typecheck passed.

## 2026-11-29 Diner static portion images

The original cutout draft placed the foreground URL directly in card markup and
conflicted with the old browser assertion that every portion request begins on
View Portion. The [diner browser regression](tests/e2e/portion.spec.ts) now
requires verified static bytes for the visible foreground while keeping the
background and renderer behind the View Portion tap. Failed angle verification
keeps the verified legacy foreground or original photo available.

The wider browser run found that photo-only pages allocated an idle image
observer and that the first detail fallback compared the photo URLs too early.
Create the observer only for eligible images and compare the active source at
the failure event before retrying the card photo. Both existing regressions
passed after correction. The PostHog withdrawal and Saved accessibility cases
also passed when rerun with two browser workers; their first failures were
observed during the wider eight-worker run.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-29T19:49:23.133Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-29T19:49:28.375Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-29T19:50:22.026Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-29T19:56:06.717Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-29T19:58:10.898Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-30T03:33:27.313Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e:core","timestamp":"2026-11-30T03:33:28.341Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-30T03:38:11.609Z","exitCode":1}
```

## 2026-11-29 Published dish description at 320 px

The published Breakfast Plate QA detail measured 333 px wide at a 320 px
viewport because the unbroken photo-credit URL extended beyond its description.
The [captured-photo browser case](tests/e2e/portion.spec.ts) reproduces the
overflow with a synthetic credit URL. Wrap long strings within the published
description and keep the original text intact.

## 2026-11-29 Owner report dates and question availability

The production question panel accepted a prior-period prompt, then declined
because the signed report had unknown freshness. The Overview date control was
absent because its preview callback was never connected to the API. The
[range route tests](backend/src/owner-report-range.test.ts) and the
[workspace browser cases](tests/e2e/owner-workspace.spec.ts) cover opt-in UTC
date selection and safe reference renewal. A separate recorded-visits response
can describe the available dates without claiming verified weekly coverage.

## 2026-11-29 Refresh access browser assertion

The merged #298 run and the first #299 run could render the restored question
panel before the report GET reached the test interceptor. The [auth browser
test](tests/e2e/owner-auth-provider.spec.ts) now waits for the eighth request
instead of relying on panel visibility as a network barrier. The focused
check passed three consecutive local runs.

## 2026-11-29 Eligible historical totals hidden by a sparse UTC day

Brave applied the selected UTC week and Supabase confirmed that canonical
activity existed. One sparse opening day hid both the eligible totals and the
chart. The [report tests](backend/src/owner-report-summary.test.ts) cover a
one-opening day and a one-session dish inside an eligible range. Dish metrics
begin at the production cutover. The legacy rolling report retains its daily gate.

## 2026-11-30 Analytics navigation reset the range and rejected Avg time wording

Leaving Overview dropped the selected range when building the report request.
Dish Performance loaded the latest report and the AI used that reference. The
question parser also rejected “Which dish has more avg time?” despite its
visible Avg time column. The [workspace browser regression](tests/e2e/owner-workspace.spec.ts)
checks the shared date selection, restaurant isolation and visible timing
answer. The [question tests](backend/src/owner-ai/questions.test.ts) cover the
exact wording, the measured rank and abstention when timing is unavailable.

The first #306 workspace CI run still served the default report fixture for a
“this week” question. The corrected test supplies the independently signed UTC
week and rejects a forged count from the dashboard report. The runtime stayed
the same.

## 2026-11-30 Possessive weekly questions used Today instead

Production accepted “Give me the past week’s report of dishes” but reused the
selected Today report. The answer parser understood the wording, but the
shared date resolver missed the possessive in the leading weekly phrase. The
[range resolver regressions](packages/contracts/src/owner-question-period.test.ts)
verify straight and curly apostrophes and distinguish the past seven days from
the previous calendar week.
The [workspace browser fixture](tests/e2e/owner-workspace.spec.ts) now pins
its October clock and checks the separately signed weekly request.

The Overview summary also withheld current Pacific timing and all UTC-range
2.5D totals. The [production report integration](backend/src/owner-production-report.integration.ts)
checks measured values, a pre-cutover gap and the older console response. The
Suggested action read depended on an optional signed AI reference and rejected
valid venue counts when dish coverage was empty. The
[suggestion regression](frontend/console/src/owner/ReportReviewSuggestion.test.tsx)
checks recorded venue counts and the genuinely empty case. Approval still
requires a signed report and current publication.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-30T04:50:45.839Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-30T06:49:39.204Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-30T06:53:37.389Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-30T06:53:49.043Z","exitCode":1}
```

## 2026-11-29 Owner artwork and preview integration

Hosted uploads recorded artwork placeholders but never invoked the generator.
The new private candidate service test first failed because its module was absent;
it now checks generated bytes remain review-only. The database integration covers
durable duplicate claims, provider failure, tenant authorization and request caps.
The old owner preview rendered a separate simplified menu. Browser acceptance now
checks the actual diner cards/details inside the private draft frame, including
authenticated photo blobs and explicit publication.

Local setup observations: the default Node 24.14 is below the repository engine;
checks use installed Node 24.22.3. The first database runner could not find Docker
in a narrowed PATH; retain the machine PATH. Port 5174 belongs to other work;
workspace browser checks use the optional isolated port 5186. An initial broad
unit run exceeded existing workerd/build test timeouts under parallel load;
focused reruns and a bounded-worker full run establish the final results.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-30T07:00:04.202Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-30T07:03:26.380Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-30T07:11:33.042Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-30T07:13:34.120Z","exitCode":1}
```

Owner preview review found that substituting blob URLs inside canonical portion
manifests breaks strict HTTPS schemas on opening View Portion. Keep manifests
canonical and map fetch transport instead; the private cutout browser regression
now passes with zero public asset reads. Test fixtures were corrected to valid PNG
bytes and the actual View Portion label. A database fixture uses Blob.arrayBuffer
to satisfy the strict ArrayBuffer contract. The security-header test performs two
production builds, so its timeout is now 30 seconds rather than five.
Final bounded-worker Vitest run: 198 files passed, 2,805 tests passed, five skipped.
Full database runner remains blocked by pre-existing occupied development ports;
the isolated artwork integration run passed all ten cases.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-30T07:18:33.338Z","exitCode":1}
```

Context handoffs are capped at ten; removed the oldest handoff before refreshing.
The script suite exposed an unrelated macOS /var to /private/var path alias in
prepare-app-site.test.mjs: nested-copy rejection throws the native EINVAL instead
of the expected /separate/ message. No app-site code is changed by this fix.

## 2026-11-30 Owner preview release checks

CI walkthrough scrolled to the last article, which is the hidden search duplicate
in the shared diner renderer. Scope to visible cards and scroll back to the visible
header. The provider-request assertion also matched the local posthog.ts module
path; check the destination hostname instead, retaining external-request detection.
CI PR metadata validation required three explicit contract labels; added their
concrete descriptions to PR #305. Staging secret inventory lacks GEMINI_API_KEY;
no usable local value or repository/environment secret is available. Live generation
remains blocked pending secure credential provisioning and the paired release.

OpenRouter probe first dispatch stopped before any step because the provider-only
job was labelled as a staging deployment. Removed that environment from the probe;
it has only the repository provider secret, no Cloudflare credentials and no deploy
step. Actual deployment retains the protected staging environment and main gate.
Local system Python certificate discovery also failed for a public model listing;
verified the model with curl using normal certificate validation instead.

Correction: labelled secret-list queries show the OpenRouter key is a staging
environment secret, not repository-level. The provider-only probe now requires
main plus the existing protected environment. Earlier attempts made no provider
calls. PR #310 adds only the minimal main probe; application integration remains
in #305. The image service consumes INGREDIENT_OPENROUTER_API_KEY so configuring
it does not enable the existing general OpenRouter OCR cascade. Provider selection
tests use concrete mocked name/model strings; all 52 ingredient cases pass.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-30T09:52:25.903Z","exitCode":1}
```

## 2026-11-30 Production scope correction
Live production metadata confirms API release da96543a from develop and OCR host
peekaplate-extraction-production at extraction.peekaplate.app. That OCR host
already has OPENROUTER_API_KEY. Reuse it for ingredient images, with a dedicated
key taking precedence; this reads an existing credential without changing OCR.
Added a separate config for that verified live OCR service, preserving the
portion-only host. Cancelled the waiting staging probe after the explicit scope
correction. Production migration ownership/access remains to be supplied before
enabling the full generation flow. Context was refreshed after concurrent edits
caused a transient stale-fingerprint check; code/type checks had passed.

Post-develop CI found an existing auth walkthrough race: the composer is enabled
before its async report request completes. Wait for the expected request count
with expect.poll instead of treating input enablement as report-load evidence.
Production OCR dry-run successfully built its container without deployment.

## 2026-11-29 #301 local install

`pnpm install --frozen-lockfile` refused Node 24.14.0; this checkout requires
24.16.0. A diagnostic install uses `--config.engine-strict=false`; it does not
establish validation on the supported runtime. No dependency versions changed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-30T06:35:37.018Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-30T06:41:54.558Z","exitCode":1}
```

## 2026-11-29 #301 verification observations

Initial focused tests exposed outdated assumptions about standalone angles, a single foreground, and the 220-second deadline. Updated tests cover the new composition and retained legacy behavior. The camera's first-image selection became a real background-selection regression; it now receives a flattened composition. Python retained-photo tests caught a filename regression; original photo extensions were restored. The first full unit run passed 2800 tests but timed out in synthetic-staging-activity and console security-header build tests at five seconds under concurrent local load; isolated reruns are required. The initially reused Python environment lacked Pillow; a dedicated local test environment was installed. CairoSVG required an unavailable native library and was not added to project dependencies; the importer uses pinned resvg-py instead.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-30T06:48:29.156Z","exitCode":1}
```

## 2026-11-29 #301 review corrections

Independent review caught the extraction host's binary-only request gate, absent angle configuration/egress, reference-change approval race, composed-path retention omissions and a 10 MB model-import source bound below the 12 MB upload contract. Corrections add the real-host composition transport, explicit opt-in angle egress, manifest tokens on preview/approval, cleanup path coverage and separate source/model bounds. Regressions exercise workerd transport, stale review rejection, generated/manual orphan cleanup and a valid original above 10 MB. Manual references no longer construct an unused angle provider.

The next full unit run passed 2803 tests; script tests exposed macOS `/var` versus `/private/var` temporary-path assumptions in app-site helpers. No app-site code was changed; verification retries with a canonical temporary directory.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-30T06:52:17.624Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-30T06:58:22.611Z","exitCode":1}
```

The first database run overlapped browser servers, causing port conflicts and timeouts, and exposed legacy private preview/export lookup regressions. Commit c8a1f640 restores legacy lookup only for non-generation reads without a selected reference or new composition record. The approval fixture now obtains the actual manifest token, with explicit response typing. An isolated `pnpm verify test:db` rerun passed all 18 pgTAP suites and 217 integration tests, plus the local Worker smoke check. The corrected token flow also passed all three focused owner browser tests.

The final script pass detected a stale PR147 ingestion fingerprint after processor changes. Regenerated `portion-fixtures.json` through `pnpm ingest:portion-fixtures` with the dedicated Python environment. The generator verified all six original transparent image bytes and unchanged visual layers; only the pipeline fingerprint, derived asset IDs and new non-composition provenance fields changed. `scripts/generate-fixture-portions.test.mjs` is the regression check.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-30T07:06:31.801Z","exitCode":1}
```

## 2026-11-30 PR304 browser review follow-up

Exact-head CI fb42c779 failed the published-menu desktop/mobile tests because they still selected the renamed Show review candidate control. The test now selects Show portion preview and retains its subsequent photo-restoration and analytics assertions. The owner-workspace scenario also timed out at Complete verification in CI; it passed in isolation and in a complete 97-test local run, so no application defect was established. Its test now waits for the automatic save before explicit Continue and asserts the review heading, preventing the automatic save notice from standing in for navigation evidence.

After correcting the label, the full published-flow test exposed another outdated assumption: it waited for a foreground 404 although sorted composition loading stops at the first failed background. The response waiter now recognizes any manifest layer failure and retains all original-photo fallback assertions. Both original failures were observed locally before their respective test corrections.

PASS (Node 24.16.0): pnpm exec playwright test --config playwright.workspace.config.ts --workers=2 --reporter=line: 97 tests before the synchronization change. PASS after that change: the same command with --grep "records every connected owner page" --repeat-each=3: six tests. PASS: pnpm exec playwright test --config playwright.portion-published.config.ts --reporter=line: two tests, including analytics, camera, GPC and card/detail fallback.

## 2026-11-30 Single-photo 2.5D review path

Both #304 review lanes found that an already suitable original required a second
upload or a configured angle provider, and the processor accepted the original
bytes back as successful generation. A confirmed original now reuses the same
source, records matching reference provenance and requires the same manifest
approval. Byte-identical generated responses fall back. The workspace browser
fixture verifies explicit recovery without another upload, alongside the photo
rights and suggestion gates. Python model-import tests run on Linux because
the existing model job lock uses fcntl.

GitHub CI run 46453037421 exposed a fixture that returned the original bytes
as a successful generated reference. The composition parity test now uses a
distinct shared reference. A separate regression verifies that an unchanged
provider response retains the original image and produces no approved layers.
The same run found a Screen 13 test still expecting the removed static angle on
legacy menus. It now checks the original image, logo, private asset access and
absence of a separate angle image.

## 2026-11-29 — Owner dashboard design parity

The 1171px workspace regression reproduced the AI panel wrapping below the
main content at the old 1200px breakpoint. The wider test initially used the
report-only input label against an onboarding fixture; its common input locator
now checks the composer in either state. The live workspace keeps independent
columns from 1100px and scrolls the AI body while retaining the composer.
The focused desktop and long-name cases passed after the correction.
The first dependency install used Node 24.14 and was rejected by the engine
constraint; the frozen install passed under Node 24.16.0 without dependency edits.

Context refresh rejected an overlong console summary; it was condensed to the
existing 1000-character bound before refresh and verification.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-30T07:44:11.273Z","exitCode":1}
```

The broad check passed lint, types and 2,815 unit tests, then the packaging
script assertion hit macOS /var versus /private/var aliases. Its source uses
realpath for the source and resolve for the destination. With canonical
TMPDIR=/private/tmp, `pnpm verify test context:check docs:check` passed all
2,815 unit tests (five skipped), 122 script tests, context and documentation
checks. Seven focused workspace browser cases and the normal console build
also passed. No packaging source or runtime behavior was changed.

## 2026-11-30 — Live chat presentation validation

The first type check found an unsupported info icon in the owner icon map; the
chat now uses the existing dashboard info icon with scoped mask styling. The new
browser fixture initially waited for Menu before selecting one of two restaurants;
it now selects the restaurant first. A concurrent task owns port 5174, so local
workspace browser verification routes that origin to this checkout on port 5184
using a temporary test-only upstream adapter. Production auth origins are unchanged.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-30T08:28:08.303Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-30T08:30:54.934Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-30T08:31:32.514Z","exitCode":1}
```

Review found an abstained unusable-evidence response could receive a positive
chat badge. The new browser assertions failed before the fix; all abstentions
now remain unverified, and both targeted browser cases pass. The expanded
13-case browser run also passed before this final correction.
The full check passed lint/types but had two runtime test failures (security
header timeout and workerd SQLite lock/timeout); both files passed independently
with one worker (14 tests). The other 2,867 tests passed, five skipped. All 122
script tests passed. A context check detected the final source change before
refresh, and lint detected temporary test-adapter formatting; adapters were
removed from the checkout before final static verification.

Reconciliation reproduced the PR172 layout mismatch at 1171px and the
missing mobile Ask AI entry. The live shell uses the reference rail, panel
width and existing drawer. A mobile browser run also found Escape could miss
the drawer after the focused Send button became disabled. The shared drawer
now handles Escape while open, and the regression checks focus return, reply
retention and a visible composer.
A second review found that widening the viewport removes the drawer's
opener. The drawer now returns focus to the main content when the opener
has left the DOM. The same browser test reproduces focus loss before the fix
and checks that the answer persists in the desktop panel.

GitHub CI run 46467684111 found the FirstDashboard navigation-order test was
still extracting bare text from the old label markup. The assertion now reads
the labeled spans used by the responsive rail and still checks the full order.
The same run found two mobile workspace scenarios still using the inline
composer. They now open the Ask AI drawer on mobile and close it before
continuing to another owner screen.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-30T16:55:54.445Z","exitCode":1}
```

## 2026-11-30 — PR 309 integration verification

Initial typecheck was blocked by pnpm rejecting a symlinked node_modules task-state directory.
Installed this worktree's frozen dependencies locally before rerunning verification. PR 309's
duplicate generation table and paid-call retry path were replaced by #305's durable reservations;
regressions cover shared upload/scheduler claims, failed-attempt budgets and approval replay.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-30T16:57:14.911Z","exitCode":2}
```

The first focused database run passed 11 cases and exposed an invalid manual-draft test fixture:
it cleared job_id but left extracted provenance. The fixture now sets manual origin and evidence
fields together; the database constraint was preserved.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-30T16:59:31.982Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-11-30T17:00:18.637Z","exitCode":1}
```

The full database run passed 229 cases; the scheduler regression incorrectly assumed its fixture
was the only queued venue. It now prioritizes its own venue and asserts one paid call for that
specific ingredient while allowing other queued fixtures to be processed. The unrelated synthetic
activity unit test timed out under parallel load and passed all three cases in a focused rerun.

## 2026-11-30 — artwork polling and revocation browser regression

CI run 46469028191 passed 103 workspace browser cases but the revocation case timed out clicking
a button already removed by an in-flight artwork authorization read. The fixture now revokes on
the explicit menu reload request, preserving the assertion that revoked private state disappears.
Application revocation behavior is unchanged.

The manual-only artwork browser scenario reproduced a vanished Review control
after an empty list and one transient read failure. The same read-only polling
now resumes after transient failures and stops on authorization loss or a
disabled endpoint. The regression also checks that a broken preview cannot
be approved and that the next valid image decodes. The OCR browser fixtures
now supply named ingredients and assert the editable proposed values in S09.

## 2026-11-30 — private preview and candidate decisions

The production owner console was restored to the previous reviewed build after
the shared S13 renderer was found to send a private ingredient label in a public
artwork lookup. The synthetic iframe regression captures the lookup before the
fix and verifies zero artwork requests once only published menus can poll.
Candidate review database tests cover rejection during approval upload, exact
preview matching, and idempotent approval replay. The legacy replay test now
selects the exact artwork stream label, keeping other fixtures' events separate.

## 2026-11-30 — owner AI conversation

The first #314 CI run rejected an incomplete PR description. The updated
description follows the repository template and is checked by `pr:check`.
The auth and workspace browser configs share a fixed development port, so
their local checks run in sequence.

The conversation regression covers a valid dated answer followed by a
reference expiry on the active report. The reload control remains visible and
the retry draft and earlier answer are retained. The same browser fixture
checks that a follow-up reads the earlier completed date window and that a
changed chart point never replaces a valid result.

## 2026-11-30 — reviewed ingredient generation eligibility

Signed-in production acceptance showed an empty candidate list although reviewed
ingredients were present in the published menu. Generation read only original
draft ingredients and required an ingestion-time placeholder. Four database
regressions reproduced omitted review corrections, ignored empty/null clears,
and legacy drafts without placeholders. The claim now reads the active
tenant/job/candidate correction and reserves directly from eligible labels.
The initial synthetic review fixture required the canonical source hash prefix;
it was corrected before reproducing all four behavioral failures.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-30T20:09:48.496Z","exitCode":1}
```

The first full local script check hit the existing macOS /var versus /private/var
temporary-directory alias in prepare-app-site overlap validation. Re-running with
TMPDIR=/private/tmp passed all 123 script tests and 2,888 unit tests; no product
code change was needed for that environment-specific check.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-11-30T18:36:33.672Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-11-30T18:38:27.165Z","exitCode":1}
```

## 2026-11-30 — angle-provider verification

The new workerd test initially used the Workers global URL with Node fileURLToPath,
which strict typechecking rejects. It now imports Node URL explicitly, matching
the existing harness. Focused unit/workerd tests pass; full verification rerun
records the final outcome. The verification runner accepts check names only;
focused Vitest arguments must be passed directly to Vitest.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-30T18:39:32.761Z","exitCode":1}
```

The full test suite passed with TMPDIR=/private/tmp: 2914 Vitest cases and
123 script cases. The initial script failure was the pre-existing macOS
/private/var versus /var temporary-path comparison in prepare-app-site; no
application code changed for it. Refreshing context after the test import fix
resolved the stale backend fingerprint. Context and documentation checks passed.

## 2026-11-30 — automatic angle-only editor

Removing manual-angle state initially left one stale error-filter constant;
typecheck and browser regression exposed it, and the filter is now removed.
The one-photo fixture also needed to acknowledge its existing suggested egg
allergen before generation. Both targeted browser cases now pass, preserving
the outstanding-suggestion gate rather than bypassing it.

## 2026-11-30 — automatic angle transport failure

A live unauthenticated POST with Python-urllib/3.12 received HTTP 403 before
the Worker; the same source and PeekaPlate-Portion-Angle/1.0 received the
expected authenticated-route HTTP 401. The Python adapter now identifies itself
explicitly. A request-boundary regression failed before the fix and all nine
approved-composition tests pass after it. The initial local suite also lacked
resvg-py; installing the pinned service extra resolved that environment error.
Production end-to-end acceptance remains pending deployment. Container SSH
diagnostics were unavailable (inactive instance, then gateway 400); no access
configuration was changed.

The corrected Linux image reproduced the same 403/401 comparison. Its first
registry push failed with a closed network connection; the bounded upload retry
succeeded. Deployment 8a5b758d then completed one authenticated saved-photo
generation through the provider and composition pipeline to Needs review with
a loaded 512 by 512 preview. No receipt was deleted or paid attempt forcibly
repeated; owner approval and publication remain unperformed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-12-01T00:24:46.775Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-12-01T00:26:32.200Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-12-01T00:29:56.866Z","exitCode":1}
```


## 2026-11-30 — depth surface and direct portal regression checks

The initial type check caught a duplicate type import and an optional model union containing false; both were corrected. Unit checks passed but the fixture integrity check correctly detected the changed processor fingerprint, requiring regeneration through the existing fixture pipeline. The first browser run exposed a stale portal-offered flag: after closing and reopening View Portion, the intermediate preview remained instead of reopening the portal. Reset the flag per new entry; the published desktop/mobile regression now covers reopen, original-photo access, camera denial and return to details. Verification status is recorded after rerun. A local Python download used an unconfigured system certificate store; the public QA asset was retrieved with normal certificate verification through curl instead. No TLS verification was disabled.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-12-01T00:31:09.835Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-12-01T00:33:27.012Z","exitCode":1}
```


Depth correction review found three integration gaps before deployment: the private record reader still capped manifests at 4096 bytes; historical signed compositions resolved through the new write key; and owner review displayed only the flat image. The record read/write limit now accommodates the contract's bounded manifest; immutable reads select their snapshot version while owner reads preserve v1 until superseded; and a private token-bound viewer shares the diner's geometry, blocking approval on renderer failure. The new model stage is capped at 30 seconds to fit the existing 320-second outer deadline. Tests cover real-sized records, coexisting v1/v2 approval paths, interactive owner review and WebGL-denied approval. Initial browser failures also exposed fixtures still clicking the removed second entry; they now exercise direct portal entry. Concurrent Playwright configs collided in the default trace directory; subsequent runs use separate output directories. Full regression and production acceptance are still recorded separately.

## 2026-11-30 — owner sign-in and refresh verification

The sign-in service and workspace each verified the same token, and overlapping
reads after the reuse window each started a provider check. The auth regression
tests reproduced two checks on sign-in and four through the revalidation case.
The corrected runtime shares one actor-bound result and drops it when the
session changes. The workspace browser test also counts one check on fresh
sign-in and one on reload.

The cross-tab password-reset browser fixture returned the switched owner for
both users' tokens. A returning owner was therefore denied by the actor match
before the sign-out step. The fixture now returns the second owner only for
that owner's token, so the test exercises the actual session switch.

The browser's test-only Vite relay could finish a static asset after the
confirmation test navigated away. It ignores the cancelled subresource route
while preserving document errors and the confirmation assertions.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-11-30T21:53:18.488Z","exitCode":1}
```

The final portrait-fit review found the test used a farther clipping plane than production. A shared camera factory now derives both distance and far clipping from surface bounds; the regression projects through that exact production camera, including the maximum portrait ratio.

Depth release CI exposed a missing optional dependency in the Python job: depth normalization tests require OpenCV from the cutout extra. CI now installs that existing pinned extra. The auth browser proxy also encountered ECONNRESET while forwarding a local Vite GET; it now permits two network-reset retries while retaining all UI assertions. Production dependencies already included cutout and the actual image passed inference.


## 2026-11-30 — PR292 composition framing regression

A transparent foreground touching the image edge was admitted as ready, despite
the selected PR292 standard requiring the entire serving vessel. The new
`test_composition_rejects_clipped_subject_and_keeps_original` reproduced this
(18 ingestion tests, one expected failure before the fix). Composition ingestion
now rejects substantial foreground pixels at the image boundary and retains the
original. The provider requests the approximately 35-degree view with an 8 percent
margin and explicit preservation of the serving vessel. Real generated output
still requires visual review; this geometric check does not validate food fidelity.

The first fixture refresh used system Python, which lacks pydantic. Rerun with
`PEEKAPLATE_PROCESSING_PYTHON=processing/.venv/bin/python`; no product dependency
was changed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-12-01T01:41:22.844Z","exitCode":1}
```

After regenerating the fixture export, the full check reached context validation
with a stale diner fingerprint. Refreshing context resolved it; the separate
context and documentation checks pass. Code tests passed (2934 unit, 123 script).

The first production PR292 attempt returned another close crop despite the
requested margin. The new border validator correctly rejected it. The provider
request now uses the reference's 4:3 landscape framing and foregrounds the wide
shot requirement, limiting the serving arrangement to 75 percent of each
dimension. A new explicit prompt version preserves old attempts and the global
daily budget. Real-image acceptance remains required.

## 2026-11-30 — Opaque ingredient illustration from OpenRouter

The production request logged an extraction-side 502. A separate synthetic
request with the same model returned an RGB PNG with no alpha. Converting it
to RGBA left all alpha values at 255, so private candidate registration rejected
it. The opaque PNG regression reproduced this failure. The corrected service
uses the existing local cutout model before the same validation. The real
provider PNG produced a private candidate in the local container in 4.35 seconds.
The production log alone does not identify the data returned on the earlier call.

The cutout deadline parameter changed the pipeline fingerprint checked by the
diner build. The existing fixture generator verified the original six image
files and refreshed only `pipeline_sha256` in the fixture manifest. No image
bytes, layer data, or provenance records changed.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-12-01T04:00:20.737Z","exitCode":2}
```

The new regression test now awaits the Hono response before reading its JSON,
and adds the unpublished draft after publication so the existing snapshot
verification remains valid. Typecheck and all 37 focused database tests passed.

- 2026-11-30 — The first hosted ingredient check on #319 returned request-stage 502. Two bounded traced generation attempts and a third after removing tracing succeeded. The original extractor exception was unavailable. The production QA draft was restored after each probe.

## 2026-11-30 — PR #313 metadata check

Quality run 46559225276 reached the PR body check after context and documentation checks passed. The body used custom section headings in place of the required contract and deferred-work sections. The PR body check requires those headings, the three contract fields, and a verification entry with a backticked command.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-12-01T06:01:05.721Z","exitCode":1}
```

The merge combined both context summaries past the 1,000-character limit. Shortened the console and processing summaries, regenerated the fingerprints, and passed context and documentation checks. The diner fixture export regenerated with only the merged pipeline digest changed and all six source photo bindings verified.

## 2026-11-30 — Owner preview request errors

Three new jobs.test.ts regressions failed before the fix: failed saved-preview
reads and stale references were called processing failures, and read timeouts
claimed generation was running. Error copy now distinguishes request phase
and conflicts. A read-only retry retains editor fields and does not save or
start generation. Save-conflict copy no longer tells owners to reload away
unsaved fields. Hosted runtime and full browser evidence are recorded separately.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-12-01T03:54:41.112Z","exitCode":1}
```

The new browser retry fixture initially served image/png on the WebP preview endpoint; the client correctly rejected it. Corrected the fixture MIME type to the existing preview API contract.

The first lint invocation included an unignored custom Playwright output directory. Moved those generated artifacts outside the repository; subsequent focused runs use the standard ignored test-results directory.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-12-01T06:13:41.065Z","exitCode":1}
```

The conflict resolution wrote CRLF into the workspace browser spec. Biome restored the configured LF format. The focused Chromium cases cover both the owner artwork removal and preview retry after reconciliation.

## 2026-11-30 — Shared-key artwork context freshness

CI rejected the processing fingerprint because the ingredient pipeline guide was
edited after context refresh. Regenerated the fingerprint after the final guide
edit and reran `pnpm context:check`. Runtime files are unchanged by this correction.

## 2026-11-30 — PR326 dashboard verification

Initial dependency setup was blocked by the host Node 24.14.0 versus the required
24.16.0. Checks use Node 24.16.0 through the package runner. The first focused
unit run passed 415 tests and failed one assertion expecting an Overview notice
that this change intentionally removes. Updated that assertion to verify the
notice stays absent while the calendar chart still shows its day labels.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-12-01T06:59:53.199Z","exitCode":1}
```

The full check passed lint/types and 2,933 unit tests; one synthetic-activity test
timed out under concurrent browser/build load and passed in isolation. Script
tests, context/docs checks and builds passed separately. The initial browser
run passed 104/110: one portion-read count assertion needed to include list reads;
remaining failures involved timeouts or a Vite reload during local edits. The
new visual fixture initially lacked the published-workspace flag required for
action approval; its published menu alone was insufficient. The fixture now
sets both, preserving the existing production approval guard.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-12-01T07:05:04.499Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-12-01T07:07:09.567Z","exitCode":1}
```

The stable follow-up browser run passed all ten selected cases, including all
six initial failures plus thumbnail fallback and the new 1440px/390px report
checks. An extra lint observation came from a temporary browser-output directory
inside the checkout; moving artifacts outside the repository restored lint.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-12-01T07:19:12.764Z","exitCode":1}
```


## 2026-12-01 · Private portion failure reason dropped

The processor returns a bounded stage reason with fallback results, but the API
omitted it from private preview records and the owner client discarded it.
Twelve targeted backend/client regression cases failed before the fix because the
reason was absent. The fix preserves only shared allowlisted codes; unknown and
legacy reasons become `processing_failed`. It does not infer a historical
production cause or automatically retry generation. Regression coverage exercises
persistence, authenticated read, client parsing, safe copy and unsaved edit retention.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-12-01T09:12:10.368Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-12-01T09:12:52.474Z","exitCode":1}
```

## 2026-12-01 · 2.5D generation coupled to full dish save

A stale text revision prevented the save-and-generate action from reaching the
processor. The focused browser reproducer timed out waiting for generation.
Generation now uses draft-owned private photo uploads without saving text or
requiring ingredient review. Progress includes uploading; approval/export still
require the active saved photo. Browser assertions were updated for retained dirty
edits and their leave confirmation. An initial typecheck caught nullable photo
lookup narrowing and was corrected. The first DB run lacked Docker on the explicit
PATH; the rerun includes its installed directory.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-12-01T09:15:39.680Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-12-01T09:17:20.537Z","exitCode":1}
```

Independent review found a second ingredient/allergen guard in DishEditor.
The proposed-suggestions browser regression failed before removing that wrapper
guard and passed afterward. Context summaries were shortened to the graph's
1000-character limit; refreshed context and documentation checks pass.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-12-01T09:47:50.578Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-12-01T09:49:40.931Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-12-01T09:52:05.536Z","exitCode":1}
```

## 2026-12-01 · Private preview staging must not mutate reviewed menu state

The coordinator review found that ordinary uploads reopen accepted drafts, while
blank ordinary draft identities leak into menu readiness. Both database regressions
failed before the fix (missing staging identity and accepted-to-pending mutation).
Private preview uploads now retain accepted state and use hidden version-zero
identities until first explicit save. Replay includes upload purpose in its hash.
An initial staging INSERT needed an explicit UUID cast; cached-image regression
fixtures needed their layers copied with the record. Five old browser expectations
still assumed automatic text saves and were updated to assert explicit-save behavior.
Legacy-reference generation now selects its own generated cache explicitly.

The final review extended the hidden-stage filter to setup, preparation and
publication readiness; list filtering alone was insufficient. Save now uses the
same private upload purpose as generation, so a committed upload with a lost
response replays instead of conflicting. Explicit automatic generation also rejects
an original-angle cache; its unit regression failed before that guard. The browser
lost-response and save/reopen/approve regressions pass. A generated-cache integration
fixture initially reused the source hash, violating existing provenance validation;
it now supplies a distinct synthetic reference hash without relaxing the schema.
An approved original-angle cache also reproduced invalid_approval after replacement.
Automatic regeneration now removes the old private approval before changing layers
and checks generated provenance in the response. The regression passes with fresh
approval required; all 26 processor tests pass.
Final independent review found that deleting a historical approval could revoke
already-published asset delivery. That attempted correction is superseded: explicit
automatic generation now writes a separate v3 namespace, leaving old records, layers
and approvals intact. Published delivery resolves an exact approved manifest across
historical and new namespaces. Regressions cover approved original preservation,
v2/v3 published delivery, and failed private generation beside a published original.
Concurrent broad local runs exceeded deadlines; reruns are sequential. The script
suite on macOS requires canonical TMPDIR=/private/tmp to avoid the pre-existing
symlink-path assertion mismatch in prepare-app-site.test.mjs.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-12-01T09:55:22.170Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-12-01T09:57:19.505Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e:workspace","timestamp":"2026-12-01T10:01:48.894Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-12-01T10:02:11.516Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-12-01T10:11:09.701Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-12-01T10:13:06.458Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-12-01T10:16:51.122Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-12-01T10:22:08.889Z","exitCode":2}
```

The final snapshot lookup now passes the existing default composition version (2)
explicitly instead of an undefined optional property, satisfying exact optional types.
The stale generation-button assertion now matches the accurate preview-only label.

## 2026-12-15 auth-flow suite: deep-link test flakes under parallel load (LT-09)

- Observed: `pnpm exec playwright test -c playwright.auth.config.ts` (default and `--workers=4`) failed `production deep links resume after sign-in and keep orientation through browser history` once per full run (visibility timeout / `page.goto: net::ERR_ABORTED`), 19–20 of 21 passing.
- Not caused by LT-09: the same test failed the same way on a branch without the LT-09 change. With `--workers=2` and `--repeat-each=2` it passed every time.
- Cause: not confirmed; likely the long multi-reload test competing with parallel workers for the single Vite dev server. No timeout or test was changed for it.
<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-12-08T18:12:27.235Z","exitCode":1}
```

```json
{"kind":"resolution","references":{"check":"test","timestamp":"2026-12-08T18:12:27.235Z","exitCode":1},"status":"resolved","cause":"scripts/generate-fixture-portions.test.mjs pins the SHA-256 of portion_ingestion.py; adding the allowlisted angle failure reason changed the pipeline source, so the PR147 fixture export was stale.","fix":"Regenerated frontend/diner/src/menu/fixture-assets/portion-fixtures.json with node scripts/generate-fixture-portions.mjs; only pipeline_sha256 changed, every ready portion identity and byte is unchanged.","regression":"node scripts/generate-fixture-portions.mjs --check and the full pnpm verify test pass."}
```

### 2026-12-11 — PR #339 review regressions (resolved)

Concurrent preview calls started two processors, and cleanup unlocked uncertain
receipts. The conditional R2 claim, stale-owner guard and outcome-specific expiry
pass the owner-portion-preview and portion-angle-provider regressions. The workerd
fixture now persists its marker. The production preflight test rejected the
original shared database template and covers unresolved and staging bindings.

### 2026-12-11 — Review follow-up on interrupted image requests

A dropped HTTP 200 response body permitted a second submission. Echoed and
truncated images were cached. A replacement preview could also be overwritten
on either terminal write. The gateway now waits for the complete response,
rejects unchanged input and checks image structure. The preview uses one
conditional record for its claim and terminal state. Regression cases are in
portion-angle-provider.test.ts and owner-portion-preview.test.ts.

## 2026-12-01 — same-photo angle retry locked

A live same-photo retry returned HTTP 409 from the angle gateway. Non-ready receipts
were intentionally protected against repeat spend, but there was no bounded operator
recovery path and provider causes were discarded. The original provider failure is
unknown; a failed receipt alone does not prove a rejected photo or exhausted credit.
Three new regressions failed before the change: exact-scope recovery, recovery daily
budget enforcement and retained safe provider diagnostics. The fix preserves original
receipts and atomically reserves at most one explicitly authorized child attempt.
Tests cover concurrent calls, restart, scope removal, original expiry, conflicts,
in-flight/ready sources, failed recovery lockout, and real workerd SQL/R2 replay.

Validation setup: the initial context summary exceeded the 1000-character limit; shortened without changing scope. The first OCR dry run attempted an unrelated container rebuild and lacked Docker on PATH; use a Worker-only bundle and preserve the live pinned container image for this gateway-only release.

Production deployment observation: the first gateway-only API upload preserved
settings bindings but omitted `resources.script_runtime.containers`, which is not
returned by the settings endpoint. OCR container startup reported `Extraction image
is unavailable`. Restored the prior version immediately, then redeployed the same
reviewed module with the exact runtime container name/class/digest from the prior
version. Verified binding equality and container-image equality after deployment.
Recovery remained disabled throughout this correction; no receipt was reset.

The authorized live recovery then returned HTTP 429 before a provider call because
the 20-attempt daily cap was exhausted. The temporary scope was removed. The user
had explicitly approved one additional recovery up to $0.10; a separate exact-key
over-cap scope now permits only that one child while ordinary requests stay capped
and usage still increments. The over-cap regression failed before this correction.

### 2026-12-11 — Operator recovery while R2 cleanup is pending (resolved)

The combined gateway could reserve a replacement for an expired failed receipt
while R2 deletion was still pending. The age of the original is now checked in
the reservation transaction. The paused-delete regression in
portion-angle-provider.test.ts verifies zero reservations and zero provider calls.

### 2026-12-13 — PR #339 Phase 1 bugfix bundle

- `backend/src/owner-prepare.ts`: A v3 `record.json` in `processing` or failed with a transient processor error (`processor_busy`, `processing_timeout`, `processing_interrupted`, `service_unavailable`) shadowed an approved v2 portion. `selectApprovedPortionSource` now ignores non-superseding v3 records while still blocking legacy v2 republication on `needs_review` or content failures.
- `backend/src/portion-angle-provider.ts`: All non-2xx responses set `outcomeKnown = true`, allowing retries after ambiguous `408` and `5xx` responses. Only `400 <= status < 500` excluding `408` now mark receipts `refused`; `408` and `5xx` stay `failed`/locked (409 `angle_attempt_unavailable`), with `response.body?.cancel()` on both paths.
- `frontend/console/src/owner-menu/dishForm.ts`: `unsupportedAllergenNotes` stripped the entire `EXPLICIT_FREE` match, dropping earlier joined ingredients (e.g., "Mussels and gluten-free pasta"). It now strips only `excludedTerms(name)`.
- `backend/wrangler.production.jsonc` & `scripts/check-production-config.mjs`: Removed hardcoded venue UUID from `INGREDIENT_ARTWORK_LUNA_FALLBACK_SCOPE` in favor of the `SET_VERIFIED_PRODUCTION_LUNA_FALLBACK_SCOPE` operator placeholder and enforced template/release validation.
- `backend/src/owner-portion-preview.ts`: Raised `PENDING_PORTION_TTL_MS` from `330_000` to `360_000`.

### 2026-12-14 — PR #339 Phase 1.1 review findings

- `frontend/console/src/owner-menu/dishForm.ts`: Removing each `excludedTerms(name)` token globally across the normalized string suppressed independent positive allergen occurrences (e.g., "Shellfish with shellfish-free sauce", "Gluten-free pasta with gluten", "Barley with barley-free dressing"). Replaced with `stripExplicitExclusions`, which strips only the matched exclusion phrase while preserving non-joinable leading terms in `-free` lists.
- `scripts/check-production-config.mjs` & `docs/production-release.md`: `UUID_RE` used `/i` while runtime venue matching uses strict string equality, allowing uppercase UUIDs to pass release preflight and silently fail to match at runtime. Restricted `UUID_RE` to canonical lowercase hex and documented both `SET_VERIFIED_PRODUCTION_HYPERDRIVE_ID` and `SET_VERIFIED_PRODUCTION_LUNA_FALLBACK_SCOPE` in `docs/production-release.md`.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-12-14T11:27:23.428Z","exitCode":1}
```

### 2026-12-14 — PR #339 Phase 1.2

Whole-ingredient exclusions hid independent positive terms. The suffix matcher consumed words before “free of”, and comma lists produced misleading notes. `frontend/console/src/owner-menu/dishForm.ts` now scopes suggestions to phrases, distinguishes “free of” and handles joined exclusions. `frontend/console/src/owner-menu/dishForm.test.ts` covers the three groups and original evidence. All 100 tests passed locally.

```json
{"kind":"resolution","references":{"check":"lint","timestamp":"2026-12-14T11:27:23.428Z","exitCode":1},"status":"resolved","cause":"Biome rejected the layout of the non-transient failure table in backend/src/owner-prepare.test.ts.","fix":"Formatted the test table without changing assertions.","regression":"pnpm verify lint passed on 886 files. The focused Vitest run including backend/src/owner-prepare.test.ts passed 198 tests."}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-12-14T15:20:06.179Z","exitCode":1}
```

### 2026-12-14 — PR #339 Phase 2

The PostgreSQL queue test now attempts both primary and Luna generation after candidate failure. Neither path called the mock provider again. Storage was simulated.

```json
{"kind":"resolution","references":{"check":"context:check","timestamp":"2026-12-14T15:20:06.179Z","exitCode":1},"status":"resolved","cause":"Strengthening backend/src/ingredient-artwork-generation.integration.ts changed the backend fingerprint.","fix":"Ran pnpm context:refresh and reviewed the handoff.","regression":"pnpm context:check and pnpm check passed. pnpm verify test:db passed 252 integration tests here and 255 in the isolated #335/#336 combination."}
```

### 2026-12-15 — #337 and #339 retry-policy integration

The branches classified provider HTTP 503 differently. The merged gateway
retains safe failure diagnostics and locks redirects, HTTP 408 and 5xx for
ordinary retries. Exact-scope operator recovery still reserves at most one
child. Provider unit and workerd tests cover both paths and the daily cap.
Both branches added handoffs, exceeding the ten-entry limit on merge.
Consolidated the two related handoffs and verified context:check.

### 2026-12-15 — Production continuity and allergen ownership

Release verification rejected the existing production database binding and could lose the deployed ingredient fallback scope. The release preflight now accepts only an exact, explicit match for that shared binding and requires the approved Luna scope. The production configuration tests cover missing, mismatched and matching inputs. The allergen fixes recorded above and their tests are consolidated in #312 to keep one matcher.

November 30 Suggest input regression: the focused workspace browser test failed
before the fix because Suggest allergens inspected only added ingredient chips.
It now checks the current description and unsubmitted ingredient/allergen text.
The regression asserts proposed tags, unchanged inputs, no duplicate tags,
source invalidation, and explicit no-allergen-free messaging. Local setup also
required Node 24.16.0; the host default 24.14.0 failed the engine check.
The existing description-provenance assertion also needed the newly tracked
raw description alongside its ingredient chip; its stale-removal assertion is
retained.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-30T17:47:39.717Z","exitCode":1}
```
The context check rejected a console summary over its 1,000-character limit;
the summary was shortened before refreshing its fingerprint.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"context:check","timestamp":"2026-11-30T17:48:01.202Z","exitCode":1}
```

November 30 PR312 review regressions: the new matcher test reproduced missing
fish in “Salmon with vegan mayo”; the new browser case reproduced shellfish
remaining after unsubmitted Shrimp was replaced with Rice. Scope qualifiers
to phrases while preserving joined exclusions, and invalidate pending-source
proposals on edits while retaining other support and reviewed declarations.

### 2026-12-11 — PR #312 review regression (resolved)

The workspace Chromium regression reproduced pending proposals disappearing on Add and on editing an unrelated ingredient or description. The editor now follows saved and pending support separately. The focused owner-workspace.spec.ts cases cover Add, removal, other edits and review before save.

### 2026-12-15 — One matcher for ingredient and description proposals

The #312 matcher failed 40 cases when exercised with the #339 exclusions. The latter alone lost positive matches in separate description phrases. Keep both sets of examples in dishForm.test.ts and handle sentence punctuation, serving phrases, repeated ingredients and joined exclusions in one matcher. The 130 focused cases passed after reconciliation.

## 2026-12-01 ingredient artwork Worker transport

The native workerd regression in ingredient-artwork-transport.test.ts reproduced
Luna failure before any provider hop: redirect:error is unsupported by the Worker
Request implementation. Node-only fetch mocks had accepted it. Both OpenAI and
processor-validation calls now use manual redirects and reject non-success responses.
The regression checks successful private storage and separate provider/validator
redirect failures with no stored candidate. Focused transport/provider tests: 15 PASS.
This does not explain every historical extractor 502 or authorize retrying
previously claimed provider requests.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-12-01T10:26:47.247Z","exitCode":2}
```

The new harness test initially mixed Worker and Node URL types; importing Node URL alongside fileURLToPath fixes the test-only typecheck error.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-12-01T10:28:35.565Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-12-01T10:30:02.469Z","exitCode":1}
```

The full run hit a 5-second timeout in the existing owner-prepare import test
under concurrent load (2,963 passing tests). Its isolated 9-test suite passed;
context/docs checks and builds passed separately. A full test rerun follows.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-12-01T11:24:03.199Z","exitCode":1}
```

## 2026-12-01 explicit artwork recovery accounting

The new real-DB regression failed before migration because recovery_attempted_at
was absent. The forward migration preserves recovery timestamps with an
append-only trigger; all 252 integration tests then passed. The initial formatter
command named unavailable prettier; this repository uses Biome, so verification
was rerun with the repository tool. No production data changed during those checks.

## 2026-12-01 completed image plus empty placeholder

A live recovery response contained one completed image and one empty generating
entry. The adapter rejected it as multiple images. A synthetic regression failed
before the fix (1 failing, 7 passing), then focused provider/generation/workerd
tests passed. The parser still rejects multiple results and unfinished-only output.
A separate recovery validation failure succeeded when replaying the same saved
image; no additional provider call was made and the transient cause is unproven.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:db","timestamp":"2026-12-01T09:51:33.813Z","exitCode":1}
```

## 2026-12-01 confirmed dish artwork regression

`pnpm verify test:db` reproduced provider calls for unverified drafts in both
upload and background paths, and missing queue work after verification.
The claim now requires verification and the verification transaction queues the
venue. Regression cases live in ingredient-artwork-generation.integration.ts
and owner-menu.integration.ts. The first run also caught a fixture INSERT whose
new verification column lacked a value; the synthetic fixture was corrected.

Context refresh initially rejected a backend summary over its length limit; condensed the added description before refreshing.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-12-01T09:52:41.377Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-12-01T09:53:35.540Z","exitCode":1}
```

The follow-up unit/type checks exposed stale installed workspace dependencies
after moving to develop (UI could not resolve its declared contracts/three
dependencies). Restore the frozen lockfile installation before rerunning.
The strict owner-approval test double also needed the verification queue INSERT
and SAVEPOINT commands; real database coverage verifies their behavior.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-12-01T09:55:33.194Z","exitCode":1}
```

After the frozen install, lint/types and 2,963 unit tests passed. One existing
app-site script test hit macOS /var versus /private/var temporary-path aliases
when checking source/output overlap. Rerun with canonical TMPDIR=/private/tmp;
no app-site implementation is changed in this icon-trigger patch.
The real database lane passed all 246 integration tests and its local smoke check.

### 2026-12-11 — PR #285 review regression (resolved)

The range test reproduced an export ignoring invalid dates. The export now uses the same reader and validation as the report. A dropped response body and a hidden CSV retry warning were reproduced in report-refresh.test.ts and owner-auth-provider.spec.ts. The focused suites pass after separating read errors from invalid JSON and separating the two status messages.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-12-17T09:15:48.535Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-12-17T09:17:13.858Z","exitCode":2}
```

### 2026-12-17 — LT-05 PR #373 review fixes lint/typecheck observations (resolved)

Formatting in `backend/src/owner-menu-routes.ts` and `frontend/console/src/owner/OwnerMenuWorkspace.tsx`, plus `exactOptionalPropertyTypes` narrowing on `dispatchId` in `backend/src/owner-portion-preview.ts`, were fixed and verified with `pnpm check` (PASS).

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-12-19T07:06:20.957Z","exitCode":2}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"typecheck","timestamp":"2026-12-19T07:07:43.671Z","exitCode":2}
```

### 2026-12-19 — LT-05 PR #373 follow-up typecheck observations (resolved)

Explicitly typed `initialProcessing` in `frontend/console/src/owner/portion-polling.test.ts` as `Awaited<ReturnType<typeof client.readDraftPortion>>` so `pollPortionReview` infers the full `readDraftPortion` union return type. Verified with `pnpm check && pnpm verify build` (PASS).

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-12-19T07:24:26.006Z","exitCode":1}
```

### 2026-12-19 — LT-05 PR #373 review-fix lint observation (resolved)

Wrapped the long `getByRole` call in the new `tests/e2e/owner-workspace.spec.ts` test to match Biome formatting. Verified with `pnpm check && pnpm verify build` (PASS).

### 2026-12-27 — Phone workspace keyboard focus (#375)

At 390px, native tabbing left some controls partially outside the horizontal strip even after scrolling settled. On keyboard focus, center the active button only in an overflowing strip. The phone workspace regression in `tests/e2e/owner-workspace.spec.ts` verifies that each tab and its focus outline fit inside the visible strip.

### 2026-12-27 — LT-08 first Menu entry after discarding a photo

A private photo upload invalidated the drafts read without replacing it. Returning through Setup left the first Menu entry waiting for a snapshot that could no longer arrive. Refresh only the command-invalidated snapshot on entry, leaving any newer load in charge. The “LT-08: first Menu entry” regression in `tests/e2e/owner-workspace.spec.ts` reproduced the stalled loading heading and now checks the single refresh, usable Menu and absence of a saved draft.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-12-15T11:57:20.573Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test","timestamp":"2026-12-15T12:01:41.883Z","exitCode":1}
```

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"test:e2e","timestamp":"2026-12-17T10:11:54.783Z","exitCode":1}
```


### 2026-12-17 - Owner dashboard multivariate verification

Branch: fix/owner-dashboard-multivariate

- Vitest startup failed because Vite's misc/true.js contained
  null bytes. The origin of the file corruption is unknown.
  A fresh dependency installation restored the Vitest config
  import. Focused regression tests subsequently passed.
- Initial lint failures were formatting and import-order
  violations. Biome corrected the affected files, and the
  subsequent check progressed through lint and typecheck.
- The Vitest suite passed 2989 tests with 5 skipped.
- Three Node script tests in scripts/playwright-summary.test.mjs
  failed because Windows path separators differed from expected
  forward slashes. The affected script and tests are unchanged
  from origin/develop. A standalone rerun reproduced the failures.
  Baseline execution has not been independently verified.
- Full browser verification failed in portion and tracking tests.
  These failures remain unresolved and outside the scatter-chart
  change scope. Their root causes have not been confirmed.
- Targeted owner workspace and authentication browser verification
  passed all 115 tests, including responsive scatter-chart coverage.
- Context validation and documentation link checks passed.

Prevention and follow-up:
Use a fresh dependency installation when package corruption is
confirmed. Run Biome before full verification. Retain the unrelated
test failures as outstanding verification findings and require final CI and human review before merge.

Regression references:
- frontend/console/src/owner-dashboard/performance-report.test.tsx
- frontend/console/src/owner-dashboard/hbars-accessibility.test.tsx
- tests/e2e/owner-workspace.spec.ts
- tests/e2e/owner-auth-provider.spec.ts

Production acceptance remains unverified.

### 2026-12-17 - Multivariate post-merge verification

- Merged latest develop and resolved conflicts in docs/CONTEXT.md and errors.md.
- Context and documentation validation passed.
- Focused unit tests: 15 passed.
- Workspace typecheck passed.
- Lint passed: 893 files checked.
- Responsive browser verification: desktop passed; mobile initially exceeded the 60-second timeout during screenshot capture. Both tests passed on rerun in 26.6 seconds.
- Mobile timeout root cause remains unconfirmed. No implementation change was required for the successful rerun.
- Console and diner builds completed. Backend build completion was not visible in the captured output.
- Earlier full-suite failures remain unresolved.
- Final CI, independent review, Overview visual evidence and production acceptance remain pending.

<!-- automatic observation; not root cause -->
```json
{"kind":"automatic-check-observation","check":"lint","timestamp":"2026-12-17T14:03:34.064Z","exitCode":1}
```

### 2026-12-17 - Multivariate browser-flows CI correction

- PR #376 quality check passed after correcting the PR description to match the required Markdown template.
- Browser-flows CI failed in owner-auth-provider.spec.ts because toBeDisabled() reported a native option as enabled despite the rendered disabled attribute.
- Replaced both native option assertions with toHaveJSProperty('disabled', true), preserving the regression requirement.
- No application code or CI workflow changes were made.
- Local authentication suite: 19 passed, 1 timed out at a later navigation assertion.
- Individual deep-link regression test passed in 29.9 seconds with one worker.
- The local timeout root cause remains unconfirmed. Existing timeout was preserved.
- Initial formatting failure resolved using Biome.
- Final lint, context freshness and documentation checks passed.
- Regression coverage: tests/e2e/owner-auth-provider.spec.ts.
- Final GitHub CI confirmation remains pending.

### 2026-12-22 - Multivariate scatter chart review corrections

- Issue: #363
- Pull request: #376
- Branch: fix/owner-dashboard-multivariate
- Reviewed commit: 12c4700a

#### Observed failures and corrections

- P2: Touch inspection previously grouped only points with identical data values. Distinct but nearly overlapping rendered marks could prevent selection of a covered dish. Replaced exact-value grouping with rendered-distance clustering while preserving original data coordinates.
- P3: Selected metric definitions were missing from the chart subtitle. Restored all eight original definitions and display the selected definitions in both chart and table views.
- P3: Fixed character-width estimation allowed a 28-character Japanese dish label to extend to SVG coordinate 466.93, beyond the plot boundary of 320. Replaced estimated dimensions with actual SVG getBBox measurements, including responsive font measurement and safe omission of labels that cannot fit.
- During wide-label verification, the first touch selected Bowl instead of the intended dish. Preventing default touch pointer-down behavior on scatter marks resolved the observed regression. The underlying browser focus mechanism was not independently isolated.

#### Regression evidence

- Distinct nearly overlapping touch targets: reproduced failure before correction; passed after correction using ordinary, unforced touch taps.
- Selected metric definitions: reproduced missing subtitle definitions before correction; passed after correction in chart and table views.
- Wide Japanese labels: reproduced plot-boundary failure before correction; passed after correction, including touch inspection.
- Dynamic viewport resizing: passed at 390px, 1440px and back to 390px.
- Focused Vitest: 2 files passed, 15 tests passed.
- Workspace TypeScript verification: passed.
- Combined browser regression: 5 tests passed in 38.3 seconds.
- Extended wide-label regression: 1 test passed in 11.2 seconds.
- Repository lint: 893 files checked, no fixes required.
- Git diff whitespace check: passed.

#### Prevention and remaining verification

- Regression coverage is recorded in tests/e2e/owner-workspace.spec.ts.
- Use rendered mark distances for overlapping touch inspection and actual text bounds for label placement.
- Preserve metric definitions and denominator distinctions across chart and table views.
- No backend, API, database or metric calculation changes.
- Full post-correction CI and independent human re-review remain pending.
- Synthetic browser evidence does not establish production acceptance.

#### Final local verification

- pnpm.cmd verify build: PASS, exit code 0.
- Build emitted deprecation, dynamic import and chunk size warnings.
- pnpm.cmd context:check: PASS, 13 modules and 10 handoffs.
- pnpm.cmd docs:check: PASS, 121 Markdown files checked.
- git diff --check: PASS; Windows line-ending warnings only.
- Full pnpm check and verify test:e2e suites were not rerun after the review corrections. Targeted regression tests passed; full CI remains pending.

### 2026-12-22 - Multivariate scatter second review corrections

- Issue: #363
- Pull request: #376
- Reviewed commit: f0a5e3cf

#### Observed failures and corrections

- At 390px, tapping a visibly separate Salad mark incorrectly selected Soup because the fixed-distance cluster included both marks.
- Replaced fixed-distance clustering with actual SVG tap coordinates and rendered circle hit boundaries.
- Unambiguous taps select the tapped dish directly. Repeated ambiguous clicks allow cycling between overlapping marks.
- Restored the Engagement definition to include at least 10 active seconds or a qualifying comparison in both chart and table views.
- Preserved the descriptive Open rate definition and existing metric calculations.

#### Regression evidence

- Both new regression tests failed before correction and passed afterward.
- Final browser verification: 6 tests passed in 41.7 seconds, including 390px and 1440px compatibility, separate and overlapping touch targets, metric definitions and wide labels.
- Focused Vitest: 2 files passed, 15 tests passed.
- Workspace typecheck: PASS.
- Repository lint: PASS, 893 files checked.
- Build verification: PASS, exit code 0.
- Build emitted non-blocking deprecation, CSS, dynamic import and chunk size warnings.

#### Remaining verification

- The specific ambiguous first tap following keyboard selection was not independently tested.
- Full pnpm check and verify test:e2e suites were not rerun.
- No backend, API, database or metric calculation changes.
- Final GitHub CI, independent human approval and production acceptance remain pending.

### 2026-12-27 — Legacy Today dish evidence (#341)

The signed sf-day summary covers today but its dish window covers yesterday. A Today question displayed the previous day's open rate. Restrict this mode to current Overview evidence and withhold dish suggestions. The signed Overview form cases in `tests/e2e/owner-auth-provider.spec.ts` cover both production calendar modes before and after Pacific midnight.

### 2026-12-27 — Clipped Pacific comparisons (#366)

During fall-back, a 180-date report can span 181 comparison dates. The range schema rejected that response and a one-day chart dropped the second comparison date from its table. Allow the extra Pacific comparison bucket, keep the 180-date selection limit, and render both series on an ordinal axis with explicit gaps when counts differ. Covered by `owner-report-daily.test.ts` and `line-chart.test.tsx`.

### 2026-12-27 — Python suite on native Windows (#369)

Full test discovery imports the model service and its POSIX `fcntl` file locks. Native Windows cannot import six modules even with both frozen extras installed. The five JavaScript preview checks also require Node.js on PATH. Run the documented commands on Linux or WSL, matching the CI platform. The processing README covers both working directories.

### 2026-12-27 — Reduced-motion screenshot while opening the camera (#370)

The diner browser check failed in develop run 52173512122 and once in four local repeats. The lazy camera dialog could cover the preview and the compositor rounded some drop-shadow pixels differently between otherwise stationary frames. In `tests/e2e/portion.spec.ts`, hold that module request, check the real arrow key against the centered style and exact layer pixels with the decorative drop shadow excluded, then release the import and verify the camera opens. Runtime behavior is unchanged.

## 2026-12-28 - V1 owner AI response quality

Production QA on December 24 identified unsupported natural-language
questions, written-date handling limitations, insufficient analytical
responses and generic Overview review suggestions.

Local regressions reproduced question-recognition and date-resolution
limitations. The fixes extend supported question patterns, validate
comparison evidence and improve explanations without introducing
unsupported causal or financial claims.

Two negative verified-order tests initially failed because their fixtures
attempted to introduce values forbidden by the V1 TypeScript contract.
The fixtures now simulate malformed runtime data with Object.assign
without weakening the production schema.

Browser regressions initially encountered an ambiguous Visits locator
after adding analytical guidance. Scoping the assertion to the metric
list resolved the ambiguity.

Biome identified formatting and import-order issues. Safe automatic
fixes were restricted to the affected files.

Final targeted verification: 175 unit and contract tests, 8 browser
tests and 21 frozen AI evaluation cases passed. Workspace typecheck,
repository-wide lint and Git whitespace checks passed.

The evaluation command emitted a Node.js DEP0190 deprecation warning
but completed successfully. The unrelated tooling warning remains
outside this ticket.

Production deployment, independent review and hosted acceptance remain
pending. Different report windows are not treated as proof of incorrect
metric calculations.


## 2026-12-29 - Owner AI merge regression verification

Integration with develop required resolving conflicts in backend AI tests,
workspace browser tests, context documentation and this error ledger.

Date-resolution regressions exposed missing timezone forwarding and
incompatible UTC assumptions in Pacific calendar comparisons.
The resolver now preserves the report timezone and validates written dates.

Completed Pacific comparison periods use matching calendar-day counts
across daylight saving transitions. Legacy UTC comparisons retain
matching elapsed-duration validation.

Spring-forward and fall-back regression tests passed. Browser diff review
confirmed that original AI assertions and upstream browser coverage
were preserved.

Post-merge verification: 187 unit and contract tests, 8 browser tests
and 21 frozen AI evaluation cases passed, totaling 216 cases.
Workspace typecheck and repository lint also passed.

Independent review, required CI, full repository regression testing
and hosted production acceptance remain pending.
