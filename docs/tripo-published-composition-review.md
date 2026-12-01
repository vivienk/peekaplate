# Tripo review from published 2.5D

This manual one-dish probe flattens hash-pinned public composition layers into a
transparent PNG and submits it through the existing Tripo pipeline. It preserves
the serving and vessel without restyling. Output remains `needs_review` and
`publication.eligible=false`; this workflow cannot publish or modify a menu.

## Execution

Dispatch the existing **Deploy staging extraction** workflow on branch
`feat/tripo-approved-composition` with `operation=probe-tripo`, the exact branch
SHA in `expected_sha`, and `source_manifest` JSON. This branch version adds only
the probe operation; its deploy job runs exclusively for `operation=deploy`.
The probe itself refuses every other branch. Do not merge this test setup to main.

The existing staging environment still protects TRIPO_API_KEY and currently
allows only main. An authorized administrator must explicitly configure branch
access (or provision a separate test environment and key) before execution.
This change does not relax environment protections or copy secrets. The test
will not deploy services or publish a model. Installation and source preparation
run without provider credentials.

The manifest contains `publication_id`, `dish_id`, `dish_revision_id`, `width`,
`height`, `layers`, and `original`. Each layer contains its public prepared-asset
`url`, expected `sha256`, numeric `depth`, and `mime_type`; the original contains
its `url` and `sha256`. Copy these from the inspected publication. Only public
api.peekaplate.app prepared-asset URLs without query strings are accepted.
Redirects, oversized assets and hash mismatches fail before provider submission.
No customer images or provider credentials belong in repository fixtures.

The selected publication ID is operator provenance, not cryptographic approval.
Layers are flattened in depth order with the existing restricted SVG rasterizer.
The flattened PNG hash differs from the generated-angle reference hash. Record
both input manifest and submitted PNG hashes. Never forge an owner approval.
The authenticated approved-composition importer remains the publication path.

Credits are checked before upload. Each deliberate new dispatch may submit one
billable task. Job state, task ID, source and model are returned in the
`tripo-model-review` artifact, including on failure, with 14-day retention.
Download and inspect job.json promptly. Workflow reruns are disabled.

To resume, dispatch with `resume_run_id` and an empty `source_manifest`. Restore
failure never creates another job. Ambiguous submissions refuse resubmission.
If a runner was killed before state upload, reconcile in Tripo first. Artifacts
are not a distributed idempotency ledger: never reuse an old pre-submission
artifact twice or use new generation to recover an unknown job. This is a
manual review probe, not the automatic owner generation service.

## Acceptance boundary

Serve the artifact over localhost to review its included viewer. Compare the
whole serving, textures, underside and invented surfaces with source.png and
the original. Estimated model geometry is not measured serving size.

After review, attach the exact GLB to the current owner-approved composition
and revision, approve it, and publish through R2 and the signed bundle. Then
test the existing AR portal, model-load failure to interactive 2.5D, original
photo fallback, and physical phones. These steps are not implemented by this
probe and successful generation alone does not establish production acceptance.

The supplied stylist notes are reference material. Watercolor restyling,
generated turnarounds, N1 settings and free retries are not enabled here.
