# Unified portion composition — issue 301

Follow-up to #292, based on develop. This is implementation evidence, not a production acceptance record.

## Generation and approval

Screen 9 starts processing one selected upload after photo-rights confirmation, independently of dish-text saves or outstanding AI suggestions. The provider generates the three-quarter reference automatically; owners do not upload or confirm a separate angle. Opening a saved editor is read-only. Failed generation retains the original and exposes an explicit retry. Legacy saved references remain readable, while a new generation explicitly selects the automatic reference without changing saved dish text. The local reference selection must be saved before approving the new composition.

Private preview uploads use `purpose=preview`: they preserve accepted dish state and, for a new dish, create a hidden version-zero preview identity. An explicit first save promotes that identity into an ordinary draft. Private reads/generation accept nonrejected draft-owned photos; approval/export still require the active saved photo. The authenticated backend resolves the original and any optional verified reference inside the venue/draft scope. `reference=generated` explicitly selects automatic generation and its preview bytes; ordinary reads retain legacy selection. It sends those exact hash-verified bytes to the existing portion service. Both manual and generated references enter `ingest_dish_photo` before segmentation. Normalized output includes source/reference hashes and estimated-geometry provenance, plus a transparent foreground and a composited shadow background. Missing normalization cannot pass as successful cutout-only 2.5D.

Explicit automatic generation writes `composition-v3/generated` below the existing photo-hash prefix. Historical v2 original/generated records and manual reference records remain intact. Default private review selects the newest namespace; explicit generated reads never return a historical original angle. Publication preparation requires approval of that selected preview. Published asset delivery resolves only the exact signed manifest from its approved namespace, preserving historical v2 menus during private generation or failure. A new reference does not inherit the old approval. Preview, approval and export verify every layer. Screen 9 displays a flattened SVG of the actual sorted layers. The image request and approval carry the exact manifest review token, so another tab cannot approve a newly selected unseen reference. Approval binds the complete manifest hash; publication still independently requires current approved dish/photo facts and the existing signed bundle boundary.

Original-photo calibration is not attached to normalized geometry. A serving count never scales estimated geometry. Historic legacy portions retain their original calibration rules.

## Configurable angle provider

Set `PORTION_ANGLE_SERVICE_URL` and `PORTION_ANGLE_SERVICE_TOKEN` on the private extraction/portion host. With both configured, it explicitly forwards only these angle settings and enables container egress even in portion-only mode; unrelated OCR credentials remain excluded. No default public provider, credentials or cloud generation are assumed. The configured HTTPS service must implement:

- POST raw source image bytes, with Bearer authorization, `Idempotency-Key` and `X-Angle-Instruction` headers.
- Return HTTP 200 with exactly one PNG, JPEG or WebP image, at most 12 MB. Redirects and unsupported/oversized images fail closed.
- Enforce durable idempotency and tenant/account spend limits before any upstream model submission. This private adapter does not replace provider spend controls.

The local private `angle-cache` records submission before calling the provider. A successful retry reuses verified bytes. Failed/ambiguous submissions require operator reconciliation and are not automatically resubmitted. The existing container cache lives in ephemeral `/tmp`; deploy durable private storage where supported, and the upstream idempotency/spend gate remains required across service replacement. HTTP normalization timeout is 90 seconds; processing/backend/client deadlines include segmentation. Cache and source images must remain tenant-private and follow existing retention policy.

If no angle provider is configured, an unconfirmed source returns an explicit original-photo fallback. Owner-confirmed originals and separate same-serving references work without that provider. A provider response with the original's exact bytes also falls back.

## Diner and model handoff

Cards, details, Search, Saved and Compare flatten all verified layers in depth order. The interactive viewer uses those same layers with bounded depth-dependent motion; the camera portal preserves each approved depth surface. The fallback order is approved GLB, approved interactive composition, original photo. There is no separate three-quarter photograph viewing mode. Legacy approved cutouts remain usable; angle-only bundles retain their original photo.

Deploy compatible diner and owner readers first, then the API and portion host. Relief approval requires a separate surface-review token recorded in its approval receipt; old console requests lacking that token are rejected. Older diners require a reload before opening a newly composed signed bundle. After publishing one, keep a compatible reader available through rollback. A new failed review cannot inherit an earlier private cutout approval. Existing signed menus remain available.

The private model importer verifies the authenticated owner export, source photo, approval manifest hash and every layer before rasterizing the composition. SVG backgrounds reject external resources. [resvg-py API](https://resvg-py.readthedocs.io/en/latest/api.html) supplies the bounded SVG-to-PNG rasterization; foregrounds use Pillow. In the authorized tenant's private review root:

```sh
python -m peekaplate_processing.approved_composition --export approved-export.json --original original.png --review-root /private/tenant/reviews
python -m peekaplate_processing.generate_model prepare --help
```

Select `approved_composition` in the existing model preparation/service request. It feeds the flattened reference into the existing Tripo submission/resume/GLB-validation path, retaining approved manifest/reference hashes. The model publication helper validates matching trusted approval evidence. Wiring that helper into the owner’s Screen 13 model publication and validating a live GLB are still open. The existing model schema permits Tripo and Meshy, and the Meshy generation client remains open as well.

## Local verification

Commands ran through `rtk proxy` with Node 24.16.0 and pnpm 11.25.0. Evidence is synthetic/local, not hosted acceptance. Repository checks were repeated after integrating develop at 2a70b6cf; database, browser and Python results below were recorded before that integration. Merge conflicts were confined to the context index and ADR list; this ADR is now numbered 0022.

- PASS: `TMPDIR=/private/tmp pnpm check` — lint, type checking, 2,822 unit tests (five skipped), 122 script tests, context and documentation checks. Canonical temporary directory avoids macOS `/var` symlink assumptions in existing app-site tests.
- PASS: `pnpm verify build` — console/diner production builds and backend dry-run bundle. No deployment occurred.
- PASS: `pnpm verify test:db` — all 18 pgTAP suites, 217 PostgreSQL integration tests and local Worker smoke check. Run separately from Playwright to avoid shared-port conflicts.
- PASS: `pnpm exec playwright test tests/e2e/portion.spec.ts --workers=2 --reporter=line` — 68 diner browser tests.
- PASS: `pnpm exec playwright test --config playwright.workspace.config.ts --grep '2.5D|photo-rights' --workers=1 --reporter=line` — three owner upload/review browser tests.
- PASS: Python unittest suites `test_portion_ingestion.py` (15), `test_portion_service.py` (4), `test_approved_composition.py` (6), `test_generate_model.py` (25), `test_model_service.py` (16), using the dedicated service environment and `PYTHONPATH=processing/src`.
- PASS: Independent architecture/correctness reviews of implementation at `7ce7b8b4`; bounded architecture review of legacy compatibility correction at `c8a1f640` found no remaining findings.
- NOT RUN: entire `pnpm verify test:e2e` matrix, live angle/model provider calls, physical-device acceptance and production deployment.

PR147 fixture export was regenerated using the existing ingestion tool; all six original transparent image bytes and visual layers remain unchanged. The local 390px diner screenshot is a synthetic orange-disc fixture and establishes layout only, not realistic dish quality.

## Acceptance still required

- Configure and validate the private angle provider's model, privacy, idempotency and spend controls.
- Supply the intended real dish photograph; no attachment was available in this task or synced project sources.
- Capture real-image manual and generated output review, not just synthetic test results.
- Exercise S09 through verification, Screen 13 and a newly published menu on an authorized hosted environment; collect mobile before/after screenshots and deployed SHA.
- Verify a real provider-produced GLB separately from the synthetic test GLBs. Meshy remains an explicit integration gap.
- Obtain release authorization and dependency review before production deployment. No merge or deployment is part of this work.


## Depth-surface correction (November 30)

The original composition was a foreground plane and a shadow; successful delivery did not prove internal depth. New compositions include a 33-by-33 relative-depth grid from Depth Anything V2 Small, pinned to ONNX SHA-256 `afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c`. The grid is part of the approved/signed manifest, requires estimated composition provenance, and is never physical calibration. The model is Apache-2.0, from [the pinned conversion](https://huggingface.co/onnx-community/depth-anything-v2-small/tree/4472b7362082ad9968fee890ca0f1e5aca36b93d). It runs in a disposable CPU subprocess with a 30-second limit and verifies provisioned weight bytes. Missing/invalid depth retains the original photo. Legacy approved portions remain readable, with no invented retrofit depth.

View Portion opens the existing AR portal directly. Each approved foreground can become a textured relief surface instead of being flattened into one plane; static cards/Compare still use the complete flattened composition. The portal retains verified approved 3D preference, original-photo access, camera-denied rendering and return to dish details. Relief is a limited-view approximation, not a recovered full 3D model; unseen sides are not supplied.

Owners review the same relief geometry in a private interactive viewer bound to the manifest review token; approval stays disabled if that viewer fails. Historical v1 compositions retain their own storage paths, including after a v2 review exists.

Local real-image inference and a separate visual comparison have run. Production deployment and regeneration/reapproval of the QA item remain pending; do not treat the existing flat published asset as acceptance of this correction.
