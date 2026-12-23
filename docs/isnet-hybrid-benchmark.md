# ISNet Hybrid Dish Cutout — `standard-1` (4 GiB) Benchmark & Provenance

This document records the container build integrity checks, licence status, and
full-pipeline 2-photo concurrent benchmark for Track B
(`feat/dish-cutout-isnet-hybrid`) under Cloudflare Containers `standard-1`
limits (`0.5` vCPU, `4 GiB` RAM, no swap).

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
     pinned on `u2netp` even in an opted-in evaluation environment),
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

Executed with `processing/eval/benchmark_dish_previews.py` inside the built
container (`--cpus=0.5 --memory=4g --memory-swap=4g`). Each pass runs **both**
full-size dish photos concurrently (`concurrency=2`, matching
`PROCESSING_SLOTS = 2` in `portion_service.py`) through the full local
`ingest_dish_photo(..., normalize_angle=True, use_original_angle=True)` pipeline:

1. Automatic ISNet hybrid cutout (`isnet-general-use` + `isnet-hybrid-v1`)
2. Depth Anything V2 Small relief estimation (`33x33` grid)
3. Bounded WebP foreground encoding + SVG shadow background (`<= 180,000` bytes)

### Latest Raw Bounded `standard-1` Summaries (PR #377, Harness `63a2ff40`)

Recorded in [PR #377 comment `#issuecomment-7921786930`](https://github.com/vivienk/peekaplate/pull/377#issuecomment-7921786930)
using evaluation image
`sha256:1c89e1f39a7a6c5f576d8affe6a83d0b7194820fc8079f254e230c518377d02a` and
harness revision `63a2ff40` (`--cpus=0.5 --memory=4g --memory-swap=4g`,
`concurrency=2`, depth relief enabled):

| Metric | Burger + Salmon (`run1-summary.json`) | Burger + Ribeye (`burger-ribeye-run1-summary.json`) |
| --- | --- | --- |
| Harness revision | `63a2ff40` | `63a2ff40` |
| Eval image ID | `sha256:1c89e1f39a7a6c5f576d8affe6a83d0b7194820fc8079f254e230c518377d02a` | `sha256:1c89e1f39a7a6c5f576d8affe6a83d0b7194820fc8079f254e230c518377d02a` |
| Inputs & SHA-256 | `wagyu-smash-burger.jpg` (`262e9099...ebe437`), `seared-salmon-risotto.jpg` (`aea95d30...7d5209`) | `wagyu-smash-burger.jpg` (`262e9099...ebe437`), `ribeye_2_input.webp` (`b2acfa0a...7c22e`) |
| Concurrency | `2` (simultaneous full pipeline) | `2` (simultaneous full pipeline) |
| Total wall time | `64.196 s` (`64.195 s` / `63.598 s`) | `52.597 s` (`52.597 s` / `51.464 s`) |
| Peak cgroup memory (`memory.peak`) | `2,636,365,824 B` (`2,514.23 MiB` / `2.46 GiB`) | `2,316,939,264 B` (`2,209.61 MiB` / `2.16 GiB`) |
| Container memory limit (`memory.max`) | `4,294,967,296 B` (`4,096 MiB` / `4.00 GiB`) | `4,294,967,296 B` (`4,096 MiB` / `4.00 GiB`) |
| OOM / max events (`memory.events`) | `oom=0`, `oom_kill=0`, `max=0` | `oom=0`, `oom_kill=0`, `max=0` |
| Exit code / preview status | Exit `0`; `2/2` `status="ready"`, `passed=true` | Exit `0`; `2/2` `status="ready"`, `passed=true` |
| Depth relief produced | Both `true` (`depth-anything-v2-small`, `33x33`) | Both `true` (`depth-anything-v2-small`, `33x33`) |
| Output WebP sizes (`640x360`) | `30,276 B` / `35,596 B` | `30,276 B` / `33,166 B` |
| Deterministic asset IDs | `portion_a2e2e5b438fa3afc870414356c6ca82f` / `portion_f134e26856268ba7b94bda2d31da23f3` | `portion_a2e2e5b438fa3afc870414356c6ca82f` / `portion_a8bd9e4d4a4b172ada1352a8d4e19eb8` |

Note: the `63a2ff40` runs above predated per-job monotonic overlap timestamps;
strict runs on this revision and later additionally record
`started_at_monotonic` / `finished_at_monotonic` per job and require
`concurrent_overlap_observed=true` (`overlap_seconds > 0`) so a two-worker
setting cannot qualify serial execution.

### Historical Results (Earlier Pre-Round-4 `49 s` Runs)

> **Historical:** The `49 s` figures below are from earlier pre-Round-4 runs
> (`wagyu-smash-burger.jpg` + `seared-salmon-risotto.jpg`) retained for
> reference only; see the latest raw bounded `standard-1` summaries above
> (`64.196 s` / `2,514.23 MiB` and `52.597 s` / `2,209.61 MiB`).

| Metric | Historical Run 1 | Historical Run 2 (diagnostic repeat) |
| --- | --- | --- |
| Concurrency | `2` (simultaneous full pipeline) | `2` (simultaneous full pipeline) |
| Total wall time | `49.599 s` | `49.310 s` |
| `wagyu-smash-burger.jpg` wall time | `49.598 s` | `49.308 s` |
| `seared-salmon-risotto.jpg` wall time | `49.362 s` | `49.008 s` |
| Peak cgroup memory (`memory.peak`) | `2,290,679,808 B` (`2,184.56 MiB` / `2.13 GiB`) | `2,302,619,648 B` (`2,195.95 MiB` / `2.14 GiB`) |
| Container memory limit (`memory.max`) | `4,294,967,296 B` (`4,096 MiB` / `4.00 GiB`) | `4,294,967,296 B` (`4,096 MiB` / `4.00 GiB`) |
| OOM / max events (`memory.events`) | `oom=0`, `oom_kill=0`, `max=0` | `oom=0`, `oom_kill=0`, `max=0` |
| Exit code / preview status | Exit `0`; both `status="ready"` | Exit `0`; both `status="ready"` |
| Depth relief produced | Both `true` (`depth-anything-v2-small`, `33x33`) | Both `true` (`depth-anything-v2-small`, `33x33`) |
| Output WebP sizes (`640x360`) | `30,276 B` / `35,596 B` | `30,276 B` / `35,596 B` |
| Deterministic asset IDs | `portion_a2e2e5b438fa3afc870414356c6ca82f` / `portion_f134e26856268ba7b94bda2d31da23f3` | Identical |

### Conclusion & Memory Headroom

Both latest raw `63a2ff40` passes completed with **0 OOM kills**,
`passed=true`, `limit_checks.passed=true`, `oom_checks.passed=true`,
`qualifying_checks.passed=true`, and **both previews `ready`**, peaking at
`2,514.23 MiB` (~`2.46 GiB`, ~`61.38%` of the `4 GiB` `standard-1` ceiling,
leaving ~`1.54 GiB` of headroom) on Burger + Salmon and `2,209.61 MiB`
(~`2.16 GiB`, ~`53.95%` of the `4 GiB` ceiling) on Burger + Ribeye. Because
two concurrent full-pipeline jobs fit comfortably within `4 GiB`,
`PROCESSING_SLOTS = 2` remains valid without adding an extra serialization
semaphore in `cutout.py`.

## Reproducing Locally

`processing/eval/benchmark_dish_previews.py` does not manufacture
`PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT` or `EXTRACTION_ENVIRONMENT`/`APP_ENV`:
the caller must explicitly supply both a recognized evaluation environment
marker (`EXTRACTION_ENVIRONMENT` or `APP_ENV` in `{eval, evaluation, benchmark}`
with no conflicting non-evaluation value) and `PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT=1`
(otherwise the harness fails closed with a clear error before running jobs).
For non-captured benchmark inputs, it passes `allow_eval_isnet=True` and fails
closed (non-zero exit code) unless every photo reaches `status="ready"` with
`isnet-general-use` + `isnet-hybrid-v1`, at least 2 distinct input SHA-256
content digests run concurrently (`concurrency >= 2`) with actual observed
wall-clock overlap across at least 2 simultaneously active distinct input
digests (`concurrent_overlap_observed=true`, `overlap_seconds > 0`)
and depth relief enabled, cgroup v2 limits match `standard-1`
(`cpu.max == "50000 100000"`, `memory.max == 4294967296`,
`memory.swap.max == 0`), and `memory.events` is readable with `oom == 0` and
`oom_kill == 0`. Pass `--allow-unconstrained` only for local diagnostic runs
outside a bounded container: `diagnostic_passed` is reported separately while
top-level `passed` remains `false` whenever strict qualifying workload
(`qualifying_checks.passed`), container-limit (`limit_checks.passed`), or
readable zero-OOM (`oom_checks.events_readable && oom == 0 && oom_kill == 0`)
criteria are not met (and observed OOM events still fail). Note that
`qualifying_checks.passed` evaluates the workload shape (≥2 distinct inputs,
`concurrency >= 2`, `concurrent_overlap_observed`, depth enabled), whereas
`limit_checks.passed` evaluates the `standard-1` cgroup v2 ceiling independently.

Because the harness derives deterministic `dish_id` and `revision_id` values
(and therefore `asset_id`) from each input's basename and position, preserve
the original basenames and argument order when mounting inputs. The script
automatically records each input's `index`, `basename`, `input_bytes`, and
`sha256` digest in the summary JSON (`inputs[]` and `jobs[].input_sha256`);
record these input SHA-256 digests alongside the raw JSON summaries (and
verify them with `sha256sum` before mounting).

Primary burger + salmon replay (preserving original basenames and order):

```sh
sha256sum /abs/path/to/wagyu-smash-burger.jpg /abs/path/to/seared-salmon-risotto.jpg
docker build --build-arg INCLUDE_ISNET=1 -t peekaplate-processing:isnet-hybrid-bench -f processing/Dockerfile processing/
docker run --rm --cpus=0.5 --memory=4g --memory-swap=4g \
  --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -e EXTRACTION_ENVIRONMENT=evaluation \
  -e PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT=1 \
  -v "$(pwd)/processing/eval/benchmark_dish_previews.py:/bench/benchmark_dish_previews.py:ro" \
  -v "/abs/path/to/wagyu-smash-burger.jpg:/inputs/wagyu-smash-burger.jpg:ro" \
  -v "/abs/path/to/seared-salmon-risotto.jpg:/inputs/seared-salmon-risotto.jpg:ro" \
  -v "/abs/path/to/output:/output" \
  --entrypoint /app/.venv/bin/python \
  peekaplate-processing:isnet-hybrid-bench \
  /bench/benchmark_dish_previews.py \
  --run-label run1 --output-dir /output \
  /inputs/wagyu-smash-burger.jpg /inputs/seared-salmon-risotto.jpg
```

Burger + ribeye replay (preserving original basenames and order):

```sh
sha256sum /abs/path/to/wagyu-smash-burger.jpg /abs/path/to/ribeye_2_input.webp
docker run --rm --cpus=0.5 --memory=4g --memory-swap=4g \
  --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -e EXTRACTION_ENVIRONMENT=evaluation \
  -e PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT=1 \
  -v "$(pwd)/processing/eval/benchmark_dish_previews.py:/bench/benchmark_dish_previews.py:ro" \
  -v "/abs/path/to/wagyu-smash-burger.jpg:/inputs/wagyu-smash-burger.jpg:ro" \
  -v "/abs/path/to/ribeye_2_input.webp:/inputs/ribeye_2_input.webp:ro" \
  -v "/abs/path/to/output:/output" \
  --entrypoint /app/.venv/bin/python \
  peekaplate-processing:isnet-hybrid-bench \
  /bench/benchmark_dish_previews.py \
  --run-label burger-ribeye-run1 --output-dir /output \
  /inputs/wagyu-smash-burger.jpg /inputs/ribeye_2_input.webp
```
