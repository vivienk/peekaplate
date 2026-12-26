# ISNet Hybrid Dish Cutout — `standard-1` (4 GiB) Benchmark & Provenance

This document records the container build integrity checks, ADR 0004 licence
status, historical pre-qualification benchmark runs, and the requirements for
current `standard-1` (`0.5` vCPU, `4 GiB` RAM, no swap) capacity qualification
for Track B (`feat/dish-cutout-isnet-hybrid`). **Current `standard-1` capacity
qualification for experimental ISNet is Pending.**

## Scope & Service Split

- **Dish cutouts (`processing/src/peekaplate_processing/cutout.py`):**
  Default to the lightweight `u2netp` (`refine=False`) path so default,
  production, staging, and captured-dish photo paths stay off ISNet while
  ADR 0004 licence clearance is pending. Experimental `isnet-general-use`
  (`rembg-2.0.67`) with guarded largest-connected-component cleanup and
  studio/tabletop plate-preservation refinement (`refinement: "isnet-hybrid-v1"`)
  is enabled **only** when **all four** gates hold simultaneously:
  1. the caller explicitly opts in for non-captured evaluation inputs
     (`allow_eval_isnet=True`; captured dish ingestion in `ingest_dish_photo`
     and `portion_service.py` defaults to `allow_eval_isnet=False` and stays
     pinned on `u2netp` even in an opted-in evaluation environment;
     `processing/eval/benchmark_dish_previews.py` additionally enforces an
     explicit SHA-256 allowlist of vetted synthetic non-captured fixtures,
     `APPROVED_EVAL_FIXTURE_SHA256S`, before ever setting
     `allow_eval_isnet=True`),
  2. `PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT=1` is explicitly set,
  3. an explicitly recognized evaluation environment is configured
     (`EXTRACTION_ENVIRONMENT` / `APP_ENV` set to one of `eval`,
     `evaluation`, or `benchmark`, with no conflicting non-evaluation value;
     absent or empty markers fail closed), and
  4. a pre-provisioned, non-symlink regular file `isnet-general-use.onnx`
     checkpoint in `U2NET_HOME` is read once into memory, verified by SHA-256
     (`60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a`), and
     loaded directly into an offline-only `onnxruntime.InferenceSession`
     without invoking `rembg`'s downloader.
  Inference runs in a disposable subprocess (`OMP_NUM_THREADS=1`,
  `NUMBA_DISABLE_JIT=1`). Default, production, staging, and any unverified
  environment fail closed and keep `u2netp` even if the opt-in flag is set.
- **Ingredient icons (`processing/src/peekaplate_processing/ingredient_icon_service.py`):**
  Explicitly pins `model='u2netp'` (`ICON_MODEL`), `timeout=20`, and
  `refine=False` regardless of `PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT`, so
  ingredient icons always stay on the exact existing `u2netp` path and remain
  fast within the 150 s API deadline.

## Runner & Environment

- **Host OS:** CachyOS Linux (`Linux cachyos-y105 7.3.8-1-cachyos-eac #1 SMP PREEMPT_DYNAMIC Wed, 09 Dec 2026 12:59:01 +0000 x86_64`)
- **Host CPU:** AMD Ryzen 7 4800H with Radeon Graphics (`x86_64`, 8 cores / 16 threads)
- **Host / Docker Engine RAM:** `16,143,654,912` bytes (~`15.0 GiB`, Docker Engine `29.10.1`, cgroup v2) — confirming full `4 GiB` (`4,294,967,296` bytes) is available to the container.
- **Container Limits (`standard-1`):** `--cpus=0.5 --memory=4g --memory-swap=4g`
  (verified inside cgroup v2 as `cpu.max = 50000 100000`,
  `memory.max = 4294967296`, `memory.swap.max = 0`).

## Built Image & Verified Model Checksums

`processing/Dockerfile` defaults to `ARG INCLUDE_ISNET=0`, so the shared
production image bundles only `u2netp.onnx` and `depth-anything-v2-small.onnx`
and does **not** include `isnet-general-use.onnx`. Experimental benchmark
builds opt in with `--build-arg INCLUDE_ISNET=1`, which downloads and
`sha256sum -c -` verifies `/app/models/isnet-general-use.onnx`.

Built from `processing/Dockerfile` at commit `f51378d5d9b69c45c4218c342237d8b9e80dfdbd`:

- **Default production image (`INCLUDE_ISNET=0`, ISNet absent):**
  - **Image ID / Digest:** `sha256:9676e1b1606ed12df01fc7ed817bd81ed2619fb478351ec93803124bc648092e`
  - **Image Size:** `1,590,275,245` bytes (~`1.48 GiB`)
- **Opt-in evaluation image (`--build-arg INCLUDE_ISNET=1`):**
  - **Image ID / Digest:** `sha256:1c89e1f39a7a6c5f576d8affe6a83d0b7194820fc8079f254e230c518377d02a`
  - **Image Size:** `1,945,023,276` bytes (~`1.81 GiB`)

`processing/Dockerfile` fails closed during image build (`sha256sum -c -` and
Python SHA-256 assertion for depth) if any baked model deviates from its pinned
digest. Verified inside the built image via
`docker run --rm --entrypoint sha256sum peekaplate-processing:isnet-hybrid-bench ...`:

| Model File | Role | Verified SHA-256 |
| --- | --- | --- |
| `/app/models/isnet-general-use.onnx` | Dish cutout (`DISH_MODEL`) | `60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a` |
| `/app/models/u2netp.onnx` | Ingredient icons (`ICON_MODEL`) | `309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8` |
| `/app/models/depth-anything-v2-small.onnx` | Relative depth relief (`portion_depth.py`) | `afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c` |

## Checkpoint Licence Evidence (ADR 0004 Blocker)

> **Capture-processing gate (ADR 0004):** `docs/adr/0004-visual-tiers.md`
> requires verifying model/checkpoint licences before processing captures in
> **any** environment — this requirement is not limited to production.
> Keep captured dish photos on `u2netp` until the exact checkpoint is
> cleared.

- **Upstream repository (`xuebinqin/DIS`):** The source code and evaluation
  metrics are licensed under **Apache-2.0**.
- **Pretrained weights (`isnet-general-use.pth` -> `isnet-general-use.onnx`):**
  Commercial-use rights for the pretrained `isnet-general-use.pth` checkpoint
  (trained on DIS5K) remain **unconfirmed upstream** (tracked in
  `xuebinqin/DIS` issue `#150`).
- **Status:** Flagged as an explicit **ADR 0004 licence-gate blocker** for
  processing captured dish photos across all environments (local, staging,
  and production). Captured dish photos remain on `u2netp` until the exact
  checkpoint receives legal/licence clearance or a commercially cleared
  checkpoint is substituted; ISNet remains strictly isolated behind the
  explicit evaluation-environment + pre-provisioned verified-checkpoint gate.

## Full-Pipeline 2-Photo Concurrent Benchmark

> **Current `standard-1` Capacity Qualification: Pending.**
> Production/default and captured-dish uploads remain pinned to `u2netp`
> (`INCLUDE_ISNET=0`, `allow_eval_isnet=False`). Current `standard-1`
> capacity qualification for experimental ISNet remains **Pending** until:
>
> 1. **ADR 0004 checkpoint licence clearance** (`xuebinqin/DIS` `#150`) is
>    resolved or a commercially cleared checkpoint is substituted before
>    processing captured dish photos in any environment; and
> 2. **A fresh constrained `standard-1` run on approved non-captured
>    fixtures** (`APPROVED_EVAL_FIXTURE_SHA256S`) is attached with:
>    - exact harness and source commit SHA,
>    - immutable container image ID (`sha256:...`),
>    - approved non-captured fixture SHA-256 digests (`fixture_checks.passed=true`),
>    - explicit caller-provided evaluation markers (`EXTRACTION_ENVIRONMENT`/`APP_ENV`
>      and `PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT=1`),
>    - per-job monotonic overlap timings (`started_at_monotonic` /
>      `finished_at_monotonic`) proving `concurrent_overlap_observed=true`
>      (`overlap_seconds > 0`) across at least 2 distinct approved digests, and
>    - readable cgroup v2 limit and `memory.events` counters
>      (`cpu.max == "50000 100000"`, `memory.max == 4294967296`,
>      `memory.swap.max == 0`, `oom == 0`, `oom_kill == 0`) with top-level
>      `passed=true`.

**Qualification run procedure (pending — not yet executed on approved
fixtures):** A fresh qualification run will invoke
`processing/eval/benchmark_dish_previews.py` inside a built evaluation
container (`--cpus=0.5 --memory=4g --memory-swap=4g`). Each qualifying pass
must run at least **two** distinct vetted non-captured fixture photos
concurrently (`concurrency=2`, matching `PROCESSING_SLOTS = 2` in
`portion_service.py`) through the full local
`ingest_dish_photo(..., normalize_angle=True, use_original_angle=True, allow_eval_isnet=True)`
pipeline:

1. Automatic ISNet hybrid cutout (`isnet-general-use` + `isnet-hybrid-v1`)
2. Depth Anything V2 Small relief estimation (`33x33` grid)
3. Bounded WebP foreground encoding + SVG shadow background (`<= 180,000` bytes)

### Historical Evidence (Harness `63a2ff40` — Pre-Overlap / Pre-Fixture-Allowlist)

> **Historical evidence only (`passed=false` under current harness):** The
> posted `63a2ff40` Burger + Salmon and Burger + Ribeye summaries below are
> historical evidence for that older harness revision only. They lack per-job
> monotonic overlap timings (`started_at_monotonic` /
> `finished_at_monotonic`), lack the required caller-provided evaluation
> environment markers (`EXTRACTION_ENVIRONMENT`/`APP_ENV`), and ran on
> external inputs outside `APPROVED_EVAL_FIXTURE_SHA256S`. Rechecking those
> `63a2ff40` records against the current harness yields **`passed=false`**.
> Current `standard-1` capacity qualification remains **Pending** until a
> fresh constrained run on approved non-captured fixtures is attached.

Recorded in [PR #377 comment `#issuecomment-7921786930`](https://github.com/vivienk/peekaplate/pull/377#issuecomment-7921786930)
using historical evaluation image
`sha256:1c89e1f39a7a6c5f576d8affe6a83d0b7194820fc8079f254e230c518377d02a` and
older harness revision `63a2ff40` (`--cpus=0.5 --memory=4g --memory-swap=4g`,
`concurrency=2`, depth relief enabled):

| Metric | Historical Burger + Salmon (`run1-summary.json`) | Historical Burger + Ribeye (`burger-ribeye-run1-summary.json`) |
| --- | --- | --- |
| Harness revision | `63a2ff40` (historical, pre-overlap / pre-fixture-allowlist) | `63a2ff40` (historical, pre-overlap / pre-fixture-allowlist) |
| Eval image ID | `sha256:1c89e1f39a7a6c5f576d8affe6a83d0b7194820fc8079f254e230c518377d02a` | `sha256:1c89e1f39a7a6c5f576d8affe6a83d0b7194820fc8079f254e230c518377d02a` |
| Historical inputs & SHA-256 (not in `APPROVED_EVAL_FIXTURE_SHA256S`) | `wagyu-smash-burger.jpg` (`262e9099...ebe437`), `seared-salmon-risotto.jpg` (`aea95d30...7d5209`) | `wagyu-smash-burger.jpg` (`262e9099...ebe437`), `ribeye_2_input.webp` (`b2acfa0a...7c22e`) |
| Concurrency | `2` (monotonic overlap timings not recorded) | `2` (monotonic overlap timings not recorded) |
| Total wall time | `64.196 s` (`64.195 s` / `63.598 s`) | `52.597 s` (`52.597 s` / `51.464 s`) |
| Peak cgroup memory (`memory.peak`) | `2,636,365,824 B` (`2,514.23 MiB` / `2.46 GiB`) | `2,316,939,264 B` (`2,209.61 MiB` / `2.16 GiB`) |
| Container memory limit (`memory.max`) | `4,294,967,296 B` (`4,096 MiB` / `4.00 GiB`) | `4,294,967,296 B` (`4,096 MiB` / `4.00 GiB`) |
| OOM / max events (`memory.events`) | `oom=0`, `oom_kill=0`, `max=0` | `oom=0`, `oom_kill=0`, `max=0` |
| Historical harness status | Exit `0`; `2/2` `status="ready"`, `passed=true` (under `63a2ff40`) | Exit `0`; `2/2` `status="ready"`, `passed=true` (under `63a2ff40`) |
| Current harness recheck | **`passed=false`** (missing monotonic overlap timings, missing eval env markers, non-allowlisted inputs) | **`passed=false`** (missing monotonic overlap timings, missing eval env markers, non-allowlisted inputs) |
| Depth relief produced | Both `true` (`depth-anything-v2-small`, `33x33`) | Both `true` (`depth-anything-v2-small`, `33x33`) |
| Output WebP sizes (`640x360`) | `30,276 B` / `35,596 B` | `30,276 B` / `33,166 B` |
| Deterministic asset IDs | `portion_a2e2e5b438fa3afc870414356c6ca82f` / `portion_f134e26856268ba7b94bda2d31da23f3` | `portion_a2e2e5b438fa3afc870414356c6ca82f` / `portion_a8bd9e4d4a4b172ada1352a8d4e19eb8` |

### Historical Results (Earlier Pre-Round-4 `49 s` Runs)

> **Historical (`passed=false` under current harness):** The `49 s` figures
> below are from earlier pre-Round-4 runs (`wagyu-smash-burger.jpg` +
> `seared-salmon-risotto.jpg`) retained for historical reference only; they
> likewise lack monotonic overlap timings, evaluation environment markers, and
> approved non-captured fixture digests.

| Metric | Historical Run 1 | Historical Run 2 (diagnostic repeat) |
| --- | --- | --- |
| Concurrency | `2` (simultaneous full pipeline) | `2` (simultaneous full pipeline) |
| Total wall time | `49.599 s` | `49.310 s` |
| `wagyu-smash-burger.jpg` wall time | `49.598 s` | `49.308 s` |
| `seared-salmon-risotto.jpg` wall time | `49.362 s` | `49.008 s` |
| Peak cgroup memory (`memory.peak`) | `2,290,679,808 B` (`2,184.56 MiB` / `2.13 GiB`) | `2,302,619,648 B` (`2,195.95 MiB` / `2.14 GiB`) |
| Container memory limit (`memory.max`) | `4,294,967,296 B` (`4,096 MiB` / `4.00 GiB`) | `4,294,967,296 B` (`4,096 MiB` / `4.00 GiB`) |
| OOM / max events (`memory.events`) | `oom=0`, `oom_kill=0`, `max=0` | `oom=0`, `oom_kill=0`, `max=0` |
| Exit code / preview status | Exit `0`; both `status="ready"` (historical; `passed=false` under current harness) | Exit `0`; both `status="ready"` (historical; `passed=false` under current harness) |
| Depth relief produced | Both `true` (`depth-anything-v2-small`, `33x33`) | Both `true` (`depth-anything-v2-small`, `33x33`) |
| Output WebP sizes (`640x360`) | `30,276 B` / `35,596 B` | `30,276 B` / `35,596 B` |
| Deterministic asset IDs | `portion_a2e2e5b438fa3afc870414356c6ca82f` / `portion_f134e26856268ba7b94bda2d31da23f3` | Identical |

### Qualification Status & Pending Evidence

- **Current `standard-1` capacity qualification: Pending.**
- The historical `63a2ff40` passes observed `0` OOM kills and peaked at
  `2,514.23 MiB` (~`2.46 GiB`) on Burger + Salmon and `2,209.61 MiB`
  (~`2.16 GiB`) on Burger + Ribeye on that older revision, but rechecking
  those records against the current harness yields **`passed=false`** because
  they lack monotonic overlap timings, required evaluation environment
  markers, and vetted non-captured fixture digests.
- Do not treat the historical `63a2ff40` figures as current `standard-1`
  qualification for ISNet. Attach a fresh constrained `standard-1` run on
  approved non-captured fixtures (`APPROVED_EVAL_FIXTURE_SHA256S`) with the
  exact harness/source SHA, immutable image ID, approved input digests,
  monotonic overlap timings, and cgroup counters, and clear the ADR 0004
  checkpoint licence gate before enabling ISNet for captured dish photos.
- Production/default and captured-dish uploads remain pinned to `u2netp`
  (`INCLUDE_ISNET=0`, `allow_eval_isnet=False`).

## Vetted Non-Captured Fixture Digest Allowlist (ADR 0004)

To keep the ADR 0004 capture-processing licence gate intact,
`processing/eval/benchmark_dish_previews.py` pins an explicit SHA-256
allowlist (`APPROVED_EVAL_FIXTURE_SHA256S`) of 100% synthetic, Pillow-generated
opaque non-captured fixtures committed under `processing/eval/fixtures/`:

| Approved Fixture | Dimensions | Bytes | Pinned SHA-256 |
| --- | --- | --- | --- |
| `processing/eval/fixtures/synthetic-studio-plate.jpg` | `1024x768` | `31254` | `99a38963a6301b604789fe0064775a71ffd45b97b2d847c4afea2fa8f4a22736` |
| `processing/eval/fixtures/synthetic-tabletop-bowl.jpg` | `1024x768` | `51990` | `fdfe7e8580b1ba3367193004261cad19c5918c53e5351feded08040eaaf7c040` |

Before starting any worker or calling `ingest_dish_photo(..., allow_eval_isnet=True)`,
the harness hashes every supplied input file and verifies that **every**
computed SHA-256 is in `APPROVED_EVAL_FIXTURE_SHA256S`. If any input is
missing, modified, unknown, or a captured dish photo (outside the allowlist),
the harness fails closed immediately (exit code `1`, `passed=false`,
`diagnostic_passed=false`, `fixture_checks.passed=false`, clear error in the
summary JSON and stderr) and **never** invokes `ingest_dish_photo` — even when
`--allow-unconstrained` is passed. Inside `_run_one`, the file digest is
re-verified against the preflight digest and `APPROVED_EVAL_FIXTURE_SHA256S`
before calling `ingest_dish_photo` (which also binds `expected_sha256`): if a
checked fixture changes or disappears before rehash, `_run_one` returns a
failed job record without calling `ingest_dish_photo`, and `main()` writes a
fresh `passed=false` / `diagnostic_passed=false` / `fixture_checks.passed=false`
summary (overwriting any older summary for the same run label) and exits `1`.

## Reproducing Locally

`processing/eval/benchmark_dish_previews.py` does not manufacture
`PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT` or `EXTRACTION_ENVIRONMENT`/`APP_ENV`:
the caller must explicitly supply both a recognized evaluation environment
marker (`EXTRACTION_ENVIRONMENT` or `APP_ENV` in `{eval, evaluation, benchmark}`
with no conflicting non-evaluation value) and `PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT=1`
(otherwise the harness fails closed with a clear error before running jobs).
Every input photo's SHA-256 must match `APPROVED_EVAL_FIXTURE_SHA256S`
(`fixture_checks.passed=true`) before the harness sets `allow_eval_isnet=True`.
The harness fails closed (non-zero exit code) unless every photo reaches
`status="ready"` with `isnet-general-use` + `isnet-hybrid-v1`, at least 2
distinct approved input SHA-256 content digests run concurrently
(`concurrency >= 2`) with actual observed wall-clock overlap across at least 2
simultaneously active distinct input digests (`concurrent_overlap_observed=true`,
`overlap_seconds > 0`) and depth relief enabled, cgroup v2 limits match
`standard-1` (`cpu.max == "50000 100000"`, `memory.max == 4294967296`,
`memory.swap.max == 0`), and `memory.events` is readable with `oom == 0` and
`oom_kill == 0`. Pass `--allow-unconstrained` only for local diagnostic runs
outside a bounded container: `fixture_checks` and observed OOM checks remain
enforced, while `diagnostic_passed` is reported separately and top-level
`passed` remains `false` whenever strict qualifying workload
(`qualifying_checks.passed`), container-limit (`limit_checks.passed`), or
readable zero-OOM (`oom_checks.events_readable && oom == 0 && oom_kill == 0`)
criteria are not met.

Because the harness derives deterministic `dish_id` and `revision_id` values
(and therefore `asset_id`) from each input's basename and position, preserve
the original basenames and argument order when mounting inputs. The script
automatically records each input's `index`, `basename`, `input_bytes`,
`sha256`, `approved_fixture`, and `approved_fixture_id` in the summary JSON
(`inputs[]` and `jobs[].input_sha256`).

Constrained `standard-1` run on the committed vetted non-captured synthetic
fixtures (record `git rev-parse HEAD`, immutable image ID via `docker image inspect --format '{{.Id}}'`,
and the full JSON summary when attaching fresh qualification evidence):

```sh
git rev-parse HEAD
sha256sum processing/eval/fixtures/synthetic-studio-plate.jpg processing/eval/fixtures/synthetic-tabletop-bowl.jpg
docker build --build-arg INCLUDE_ISNET=1 -t peekaplate-processing:isnet-hybrid-bench -f processing/Dockerfile processing/
docker image inspect --format '{{.Id}}' peekaplate-processing:isnet-hybrid-bench
docker run --rm --cpus=0.5 --memory=4g --memory-swap=4g \
  --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -e EXTRACTION_ENVIRONMENT=evaluation \
  -e PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT=1 \
  -v "$(pwd)/processing/eval/benchmark_dish_previews.py:/bench/benchmark_dish_previews.py:ro" \
  -v "$(pwd)/processing/eval/fixtures/synthetic-studio-plate.jpg:/inputs/synthetic-studio-plate.jpg:ro" \
  -v "$(pwd)/processing/eval/fixtures/synthetic-tabletop-bowl.jpg:/inputs/synthetic-tabletop-bowl.jpg:ro" \
  -v "/abs/path/to/output:/output" \
  --entrypoint /app/.venv/bin/python \
  peekaplate-processing:isnet-hybrid-bench \
  /bench/benchmark_dish_previews.py \
  --run-label approved-fixtures-run1 --output-dir /output \
  /inputs/synthetic-studio-plate.jpg /inputs/synthetic-tabletop-bowl.jpg
```
