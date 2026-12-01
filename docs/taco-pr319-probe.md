# Five taco ingredient icons with PR319

This manual test uses the existing staging OpenRouter secret inside GitHub Actions.
The staging environment permits only `main` and requires a designated reviewer;
these protections are unchanged. The harness must be reviewed and merged to main
before it can run. No processor deployment or application release is needed.

The processor checkout is fixed to PR319 commit
`fe1caee370e8ff6c27dc9b1ade6006e14dc0b690`. Its Dockerfile installs the frozen
dependencies and preloads the cutout model before any provider credential is
present. The secret enters only the generation container, never the image build,
checkout, output files or command arguments. The container receives no database,
application or Cloudflare credentials.

The five public labels observed on Ricos Tacos Zapopan's published Tacos dish are
corn tortillas, whole beans, onions, cilantro and salsa. They are illustration
test inputs, not a new assertion about food contents. The harness calls the PR's
`generate_candidate` with the existing OpenRouter provider once per label, without
automatic retries, and saves only successful PNG candidates and a sanitized JSON
report. Failed labels are recorded and do not prevent the remaining labels from
being tested. Existing failed application reservations are not read or modified.

## Run after review

Dispatch **Deploy staging extraction** on `main`, with operation
`probe-taco-pr319` and `expected_sha` equal to the reviewed harness merge SHA.
The deployment job runs only for operation `deploy`; this test cannot select it.
An existing staging reviewer must approve the environment request.

The workflow first runs the two offline harness tests with networking disabled.
Then it makes at most five paid image requests. Download the `taco-pr319-icons`
artifact to inspect PNG dimensions, transparency, visible subject and style.
Do not rerun a failed workflow without inspecting the report: a new run may make
five new requests. Output-directory reuse is rejected locally, but a new Actions
run has a fresh directory.

## Evidence boundary

Local offline tests passed against the pinned PR319 processing package: five
distinct labels reach private candidate registration, failures are redacted,
failed calls are not retried, and output reuse is refused. These tests use a fake
image provider. Real hosted generation and visual review remain pending.

This is a processor acceptance probe on a GitHub runner. It does not establish
deployed Worker latency, owner approval, publication or diner rendering. No owner
approval or publication is performed by the harness.
