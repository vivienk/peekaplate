#!/usr/bin/env python3
"""Concurrent full-pipeline dish preview benchmark (cutout + depth relief + WebP).

Runs one or more dish photos concurrently through ``ingest_dish_photo`` with
``normalize_angle=True`` and ``use_original_angle=True`` so every job exercises
the complete local CPU preview pipeline (automatic ISNet hybrid cutout, Depth
Anything V2 Small relief estimation, and bounded WebP delivery encoding) without
calling external angle-normalization APIs.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import sys
import time
from types import MappingProxyType
import uuid

from peekaplate_processing.cutout import (
    DISH_MODEL,
    EXPERIMENTAL_ISNET_ENV,
    REFINEMENT_VERSION,
    _is_evaluation_env,
)
from peekaplate_processing.portion_ingestion import ingest_dish_photo

EXPECTED_CPU_MAX = "50000 100000"
EXPECTED_MEMORY_MAX_BYTES = 4_294_967_296
EXPECTED_MEMORY_SWAP_MAX_BYTES = 0
EXPECTED_MIN_INPUTS = 2
EXPECTED_MIN_CONCURRENCY = 2

# Pinned SHA-256 allowlist of vetted, 100% synthetic non-captured evaluation
# fixtures (ADR 0004). Experimental ISNet opt-in (allow_eval_isnet=True) is
# strictly refused for any input outside this allowlist.
APPROVED_EVAL_FIXTURES = MappingProxyType(
    {
        "99a38963a6301b604789fe0064775a71ffd45b97b2d847c4afea2fa8f4a22736": "processing/eval/fixtures/synthetic-studio-plate.jpg",
        "fdfe7e8580b1ba3367193004261cad19c5918c53e5351feded08040eaaf7c040": "processing/eval/fixtures/synthetic-tabletop-bowl.jpg",
    }
)
APPROVED_EVAL_FIXTURE_SHA256S: frozenset[str] = frozenset(APPROVED_EVAL_FIXTURES)


def _read_text(path: Path) -> str | None:
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        return None


def _parse_int(value: str | None) -> int | None:
    if value is None or value == "max":
        return None
    try:
        return int(value)
    except ValueError:
        return None


def _safe_file_size(path: Path) -> int | None:
    try:
        return path.stat().st_size if path.is_file() else None
    except OSError:
        return None


def _sha256_file(path: Path) -> str | None:
    digest = hashlib.sha256()
    try:
        if not path.is_file():
            return None
        with path.open("rb") as fh:
            for chunk in iter(lambda: fh.read(65536), b""):
                digest.update(chunk)
    except OSError:
        return None
    return digest.hexdigest()


def _read_cgroup_metrics() -> dict:
    """Read Linux cgroup v2 (or v1 fallback) memory and CPU limits/peaks."""
    metrics: dict = {}
    cg2 = Path("/sys/fs/cgroup")
    if (cg2 / "memory.current").is_file():
        metrics["cgroup_version"] = 2
        metrics["memory_current_bytes"] = _parse_int(_read_text(cg2 / "memory.current"))
        metrics["memory_peak_bytes"] = _parse_int(_read_text(cg2 / "memory.peak"))
        metrics["memory_max_raw"] = _read_text(cg2 / "memory.max")
        metrics["memory_max_bytes"] = _parse_int(metrics["memory_max_raw"])
        metrics["memory_swap_max_raw"] = _read_text(cg2 / "memory.swap.max")
        metrics["cpu_max_raw"] = _read_text(cg2 / "cpu.max")
        events_text = _read_text(cg2 / "memory.events")
        if events_text:
            events = {}
            for line in events_text.splitlines():
                parts = line.split()
                if len(parts) == 2:
                    events[parts[0]] = _parse_int(parts[1])
            metrics["memory_events"] = events
    else:
        cg1_mem = Path("/sys/fs/cgroup/memory")
        if (cg1_mem / "memory.usage_in_bytes").is_file():
            metrics["cgroup_version"] = 1
            metrics["memory_current_bytes"] = _parse_int(_read_text(cg1_mem / "memory.usage_in_bytes"))
            metrics["memory_peak_bytes"] = _parse_int(_read_text(cg1_mem / "memory.max_usage_in_bytes"))
            metrics["memory_max_bytes"] = _parse_int(_read_text(cg1_mem / "memory.limit_in_bytes"))
    peak = metrics.get("memory_peak_bytes")
    if isinstance(peak, int):
        metrics["memory_peak_mib"] = round(peak / (1024 * 1024), 2)
    return metrics


def is_approved_eval_fixture_sha256(digest: str | None) -> bool:
    """Return True iff digest matches a vetted non-captured evaluation fixture."""
    return isinstance(digest, str) and digest in APPROVED_EVAL_FIXTURE_SHA256S


def _validate_approved_eval_fixtures(input_records: list[dict]) -> tuple[bool, dict, str | None]:
    """Verify every supplied input digest is in APPROVED_EVAL_FIXTURE_SHA256S (fail closed)."""
    unapproved: list[dict] = []
    for item in input_records:
        digest = item.get("sha256")
        if not is_approved_eval_fixture_sha256(digest):
            unapproved.append(
                {
                    "index": item.get("index"),
                    "basename": item.get("basename"),
                    "sha256": digest,
                }
            )
    all_approved = len(unapproved) == 0
    fixture_checks = {
        "enforced": True,
        "allowlist_size": len(APPROVED_EVAL_FIXTURE_SHA256S),
        "inputs_checked": len(input_records),
        "approved_inputs_count": len(input_records) - len(unapproved),
        "unapproved_inputs": unapproved,
        "passed": all_approved,
    }
    if all_approved:
        return True, fixture_checks, None
    bad_descriptions = [
        f"#{item['index']} ({item['basename']}, sha256={item['sha256'] or 'unreadable'})"
        for item in unapproved
    ]
    error = (
        "Rejected unapproved benchmark input(s): "
        + ", ".join(bad_descriptions)
        + ". Experimental ISNet evaluation opt-in is restricted to vetted non-captured "
        "fixture digests in APPROVED_EVAL_FIXTURE_SHA256S (ADR 0004)."
    )
    return False, fixture_checks, error


def _run_one(
    index: int,
    photo_path: Path,
    output_root: Path,
    *,
    use_depth: bool,
    input_sha256: str | None = None,
) -> dict:
    actual_sha256 = _sha256_file(photo_path)
    rehash_error: str | None = None
    rehash_reason: str | None = None
    if input_sha256 is not None and actual_sha256 != input_sha256:
        rehash_reason = "input_missing" if actual_sha256 is None else "input_digest_mismatch"
        rehash_error = (
            f"Input digest mismatch for {photo_path.name}: "
            f"expected {input_sha256}, got {actual_sha256 or 'unreadable'}."
        )
    elif not is_approved_eval_fixture_sha256(actual_sha256):
        rehash_reason = "input_missing" if actual_sha256 is None else "unapproved_eval_fixture"
        rehash_error = (
            f"Refusing experimental ISNet opt-in for unapproved input {photo_path.name} "
            f"(sha256={actual_sha256 or 'unreadable'})."
        )
    if rehash_error is not None:
        now = time.monotonic()
        return {
            "input_index": index,
            "input": photo_path.name,
            "input_bytes": _safe_file_size(photo_path),
            "input_sha256": actual_sha256,
            "expected_sha256": input_sha256,
            "fixture_check_passed": False,
            "started_at_monotonic": now,
            "finished_at_monotonic": now,
            "wall_seconds": 0.0,
            "status": "failed",
            "reason": rehash_reason,
            "error": rehash_error,
        }

    dish_id = uuid.uuid5(uuid.NAMESPACE_URL, f"benchmark-dish:{index}:{photo_path.name}")
    revision_id = uuid.uuid5(uuid.NAMESPACE_URL, f"benchmark-rev:{index}:{photo_path.name}")
    started_at_monotonic = time.monotonic()
    error_message = None
    record = None
    artifact_dir = None
    try:
        artifact_dir, record = ingest_dish_photo(
            input_path=photo_path,
            dish_id=dish_id,
            revision_id=revision_id,
            output_root=output_root,
            capture_evidence=f"Benchmark photo {photo_path.name}; not for publication",
            expected_sha256=actual_sha256,
            normalize_angle=use_depth,
            use_original_angle=use_depth,
            allow_eval_isnet=True,
        )
    except Exception as exc:  # pragma: no cover - diagnostic capture
        error_message = f"{type(exc).__name__}: {exc}"
    finished_at_monotonic = time.monotonic()
    elapsed = round(finished_at_monotonic - started_at_monotonic, 3)

    entry: dict = {
        "input_index": index,
        "input": photo_path.name,
        "input_bytes": _safe_file_size(photo_path),
        "input_sha256": actual_sha256,
        "expected_sha256": input_sha256,
        "fixture_check_passed": True,
        "started_at_monotonic": started_at_monotonic,
        "finished_at_monotonic": finished_at_monotonic,
        "wall_seconds": elapsed,
        "error": error_message,
    }
    if record is not None:
        portion = record.get("portion") or {}
        layers = portion.get("layers") or []
        fg_layer = next((l for l in layers if l.get("depth") == 1), None)
        relief = fg_layer.get("relief") if fg_layer else None
        segmentation = (record.get("provenance") or {}).get("segmentation")
        entry.update(
            {
                "asset_id": record.get("asset_id"),
                "status": record.get("status"),
                "reason": record.get("reason"),
                "width": portion.get("width"),
                "height": portion.get("height"),
                "dish_webp_bytes": (record.get("files") or {}).get("dish.webp", {}).get("size_bytes"),
                "has_depth_relief": relief is not None,
                "depth_relief": relief is not None,
                "depth_model": relief.get("model") if isinstance(relief, dict) else None,
                "depth_grid_size": relief.get("grid_size") if isinstance(relief, dict) else None,
                "segmentation": segmentation,
                "artifact_dir": str(artifact_dir) if artifact_dir else None,
            }
        )
        if artifact_dir is not None and (artifact_dir / "dish.webp").is_file():
            asset_id = record.get("asset_id") or f"job-{index:02d}"
            safe_stem = photo_path.stem[:48]
            exported = output_root / f"{index:02d}-{safe_stem}-{asset_id}.dish.webp"
            try:
                shutil.copy2(artifact_dir / "dish.webp", exported)
                entry["exported_webp"] = exported.name
            except OSError as exc:  # pragma: no cover - defensive export capture
                entry["status"] = "failed"
                entry["reason"] = "export_failed"
                entry["error"] = f"{type(exc).__name__}: {exc}"
    elif error_message is not None:
        entry["status"] = "failed"
        entry["reason"] = "ingestion_exception"
    return entry


def evaluate_container_checks(cgroup_after: dict, *, allow_unconstrained: bool = False) -> tuple[dict, dict]:
    """Verify standard-1 cgroup v2 limits and zero OOM events (fail-closed by default)."""
    is_v2 = cgroup_after.get("cgroup_version") == 2
    cpu_max_raw = cgroup_after.get("cpu_max_raw")
    memory_max_bytes = cgroup_after.get("memory_max_bytes")
    swap_max_bytes = _parse_int(cgroup_after.get("memory_swap_max_raw"))

    cpu_ok = cpu_max_raw == EXPECTED_CPU_MAX
    memory_ok = memory_max_bytes == EXPECTED_MEMORY_MAX_BYTES
    swap_ok = swap_max_bytes == EXPECTED_MEMORY_SWAP_MAX_BYTES
    limits_matched = is_v2 and cpu_ok and memory_ok and swap_ok
    limit_checks = {
        "enforced": not allow_unconstrained,
        "cgroup_v2": is_v2,
        "cpu_max_expected": EXPECTED_CPU_MAX,
        "cpu_max_actual": cpu_max_raw,
        "cpu_max_ok": cpu_ok,
        "memory_max_expected_bytes": EXPECTED_MEMORY_MAX_BYTES,
        "memory_max_actual_bytes": memory_max_bytes,
        "memory_max_ok": memory_ok,
        "memory_swap_max_expected_bytes": EXPECTED_MEMORY_SWAP_MAX_BYTES,
        "memory_swap_max_actual_bytes": swap_max_bytes,
        "memory_swap_max_ok": swap_ok,
        "passed": limits_matched,
    }

    events = cgroup_after.get("memory_events")
    oom_count = events.get("oom") if isinstance(events, dict) and isinstance(events.get("oom"), int) else None
    oom_kill_count = (
        events.get("oom_kill")
        if isinstance(events, dict) and isinstance(events.get("oom_kill"), int)
        else None
    )
    events_readable = oom_count is not None and oom_kill_count is not None
    observed_oom = (oom_count is not None and oom_count > 0) or (
        oom_kill_count is not None and oom_kill_count > 0
    )
    zero_oom = events_readable and oom_count == 0 and oom_kill_count == 0
    oom_passed = (not observed_oom) if allow_unconstrained else zero_oom
    oom_checks = {
        "enforced": not allow_unconstrained,
        "events_readable": events_readable,
        "oom": oom_count,
        "oom_kill": oom_kill_count,
        "passed": oom_passed,
    }
    return limit_checks, oom_checks


def _is_valid_timestamp(value: object) -> bool:
    return (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(value)
    )


def _validate_eval_environment(env: dict[str, str] | None = None) -> tuple[bool, str | None]:
    """Require explicit caller-provided evaluation environment marker and ISNet opt-in."""
    environ = os.environ if env is None else env
    eval_env_ok = _is_evaluation_env(environ)
    opt_in_ok = environ.get(EXPERIMENTAL_ISNET_ENV, "").strip().lower() in {"1", "true", "yes"}
    if eval_env_ok and opt_in_ok:
        return True, None
    missing: list[str] = []
    if not eval_env_ok:
        missing.append(
            "a recognized evaluation environment marker "
            "(EXTRACTION_ENVIRONMENT or APP_ENV in {eval, evaluation, benchmark} "
            "with no conflicting non-evaluation value)"
        )
    if not opt_in_ok:
        missing.append(f"explicit opt-in ({EXPERIMENTAL_ISNET_ENV}=1)")
    return False, "Missing required caller-provided evaluation configuration: " + " and ".join(missing) + "."


def compute_job_overlap(results: list[dict]) -> tuple[float, bool]:
    """Compute total wall-clock seconds where >=2 distinct input digests ran concurrently."""
    events: list[tuple[float, int, str]] = []
    for item in results:
        digest = item.get("input_sha256")
        start = item.get("started_at_monotonic")
        finish = item.get("finished_at_monotonic")
        if (
            isinstance(digest, str)
            and digest
            and _is_valid_timestamp(start)
            and _is_valid_timestamp(finish)
            and finish > start
        ):
            events.append((float(start), 1, digest))
            events.append((float(finish), -1, digest))
    if len(events) < 4:
        return 0.0, False
    # Process finishes (-1) before starts (+1) at equal timestamps so back-to-back
    # serial intervals [a, b] and [b, c] never qualify as overlapping.
    events.sort(key=lambda triple: (triple[0], triple[1]))
    active_by_digest: dict[str, int] = {}
    prev_t: float | None = None
    overlap_seconds = 0.0
    for timestamp, delta, digest in events:
        if prev_t is not None and len(active_by_digest) >= 2 and timestamp > prev_t:
            overlap_seconds += timestamp - prev_t
        updated = active_by_digest.get(digest, 0) + delta
        if updated <= 0:
            active_by_digest.pop(digest, None)
        else:
            active_by_digest[digest] = updated
        prev_t = timestamp
    if overlap_seconds > 0.0:
        return max(round(overlap_seconds, 6), 1e-6), True
    return 0.0, False


def evaluate_qualifying_checks(
    inputs_count: int,
    concurrency: int,
    *,
    depth_enabled: bool,
    results: list[dict],
    input_digests: list[str | None] | None = None,
    allow_unconstrained: bool = False,
) -> dict:
    """Verify a qualifying benchmark exercises >=2 distinct overlapping full-pipeline jobs with depth."""
    if input_digests is None:
        digests = [item.get("input_sha256") for item in results]
    else:
        digests = list(input_digests)
    distinct_digests = sorted({d for d in digests if isinstance(d, str) and d})
    min_inputs_ok = inputs_count >= EXPECTED_MIN_INPUTS
    min_distinct_inputs_ok = len(distinct_digests) >= EXPECTED_MIN_INPUTS
    min_concurrency_ok = concurrency >= EXPECTED_MIN_CONCURRENCY
    depth_enabled_ok = bool(depth_enabled)
    overlap_seconds, concurrent_overlap_observed = compute_job_overlap(results)
    all_jobs_ready_with_depth = bool(results) and all(
        item.get("status") == "ready" and item.get("depth_relief") is True
        for item in results
    )
    qualifying_matched = (
        min_inputs_ok
        and min_distinct_inputs_ok
        and min_concurrency_ok
        and concurrent_overlap_observed
        and depth_enabled_ok
        and all_jobs_ready_with_depth
    )
    return {
        "enforced": not allow_unconstrained,
        "min_inputs_expected": EXPECTED_MIN_INPUTS,
        "inputs_actual": inputs_count,
        "min_inputs_ok": min_inputs_ok,
        "min_distinct_inputs_expected": EXPECTED_MIN_INPUTS,
        "distinct_input_digests_actual": len(distinct_digests),
        "min_distinct_inputs_ok": min_distinct_inputs_ok,
        "min_concurrency_expected": EXPECTED_MIN_CONCURRENCY,
        "concurrency_actual": concurrency,
        "min_concurrency_ok": min_concurrency_ok,
        "overlap_seconds": overlap_seconds,
        "concurrent_overlap_observed": concurrent_overlap_observed,
        "depth_enabled_expected": True,
        "depth_enabled_actual": depth_enabled_ok,
        "depth_enabled_ok": depth_enabled_ok,
        "all_jobs_ready_with_depth": all_jobs_ready_with_depth,
        "passed": qualifying_matched,
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", nargs="*", type=Path, help="Input dish photo paths.")
    parser.add_argument("--output-dir", required=True, type=Path, help="Directory for outputs and JSON summary.")
    parser.add_argument("--run-label", default="run", help="Label for this benchmark pass.")
    parser.add_argument("--concurrency", type=int, default=None, help="Thread count (default: number of inputs).")
    parser.add_argument("--skip-depth", action="store_true", help="Skip depth relief estimation (cutout + WebP only).")
    parser.add_argument(
        "--allow-unconstrained",
        action="store_true",
        help="Skip strict standard-1 cgroup v2 limit checks (local dev only; OOM events still fail if observed).",
    )
    args = parser.parse_args(argv)

    args.output_dir.mkdir(parents=True, exist_ok=True)
    artifacts_root = args.output_dir / "artifacts"
    artifacts_root.mkdir(parents=True, exist_ok=True)

    workers = len(args.inputs) if args.concurrency is None else args.concurrency
    use_depth = not args.skip_depth
    cgroup_before = _read_cgroup_metrics()
    input_records = []
    for idx, path in enumerate(args.inputs):
        digest = _sha256_file(path)
        input_records.append(
            {
                "index": idx,
                "basename": path.name,
                "input_bytes": _safe_file_size(path),
                "sha256": digest,
                "approved_fixture": is_approved_eval_fixture_sha256(digest),
                "approved_fixture_id": APPROVED_EVAL_FIXTURES.get(digest) if digest else None,
            }
        )

    eval_config_ok, eval_config_error = _validate_eval_environment()
    fixtures_ok, fixture_checks, fixtures_error = _validate_approved_eval_fixtures(input_records)
    if not eval_config_ok or not fixtures_ok:
        preflight_errors = [err for err in (eval_config_error, fixtures_error) if err]
        combined_error = " ".join(preflight_errors)
        print(combined_error, file=sys.stderr)
        cgroup_after = _read_cgroup_metrics()
        limit_checks, oom_checks = evaluate_container_checks(
            cgroup_after, allow_unconstrained=args.allow_unconstrained
        )
        qualifying_checks = evaluate_qualifying_checks(
            len(args.inputs),
            workers,
            depth_enabled=use_depth,
            results=[],
            input_digests=[item["sha256"] for item in input_records],
            allow_unconstrained=args.allow_unconstrained,
        )
        summary = {
            "run_label": args.run_label,
            "diagnostic_run": bool(args.allow_unconstrained),
            "concurrency": workers,
            "depth_enabled": use_depth,
            "total_wall_seconds": 0.0,
            "all_ready": False,
            "error": combined_error,
            "inputs": input_records,
            "fixture_checks": fixture_checks,
            "limit_checks": limit_checks,
            "oom_checks": oom_checks,
            "qualifying_checks": qualifying_checks,
            "diagnostic_passed": False,
            "passed": False,
            "env": {
                "U2NET_HOME": os.environ.get("U2NET_HOME"),
                "OMP_NUM_THREADS": os.environ.get("OMP_NUM_THREADS"),
                "PORTION_DEPTH_MODEL": os.environ.get("PORTION_DEPTH_MODEL"),
                EXPERIMENTAL_ISNET_ENV: os.environ.get(EXPERIMENTAL_ISNET_ENV),
                "EXTRACTION_ENVIRONMENT": os.environ.get("EXTRACTION_ENVIRONMENT"),
                "APP_ENV": os.environ.get("APP_ENV"),
            },
            "cgroup_before": cgroup_before,
            "cgroup_after": cgroup_after,
            "jobs": [],
        }
        summary_path = args.output_dir / f"{args.run_label}-summary.json"
        summary_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(summary, indent=2))
        return 1

    started = time.perf_counter()
    if workers < 1 or not args.inputs:
        results = []
    else:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [
                (
                    idx,
                    path,
                    pool.submit(
                        _run_one,
                        idx,
                        path,
                        artifacts_root,
                        use_depth=use_depth,
                        input_sha256=input_records[idx]["sha256"],
                    ),
                )
                for idx, path in enumerate(args.inputs)
            ]
            results = []
            for idx, path, future in futures:
                try:
                    results.append(future.result())
                except Exception as exc:  # pragma: no cover - defensive worker fallback
                    now = time.monotonic()
                    results.append(
                        {
                            "input_index": idx,
                            "input": path.name,
                            "input_bytes": _safe_file_size(path),
                            "input_sha256": None,
                            "expected_sha256": input_records[idx]["sha256"],
                            "fixture_check_passed": False,
                            "started_at_monotonic": now,
                            "finished_at_monotonic": now,
                            "wall_seconds": 0.0,
                            "status": "failed",
                            "reason": "worker_exception",
                            "error": f"{type(exc).__name__}: {exc}",
                        }
                    )
    total_wall = round(time.perf_counter() - started, 3)

    rehash_failures: list[dict] = []
    for item in results:
        idx = item.get("input_index")
        expected_digest = (
            input_records[idx]["sha256"]
            if isinstance(idx, int) and 0 <= idx < len(input_records)
            else None
        )
        actual_digest = item.get("input_sha256")
        if (
            item.get("fixture_check_passed") is False
            or (expected_digest is not None and actual_digest != expected_digest)
            or not is_approved_eval_fixture_sha256(actual_digest)
        ):
            rehash_failures.append(
                {
                    "index": idx,
                    "basename": item.get("input"),
                    "expected_sha256": expected_digest,
                    "sha256": actual_digest,
                    "reason": item.get("reason") or "fixture_rehash_failed",
                }
            )
    run_error: str | None = None
    if rehash_failures:
        fixture_checks = {
            **fixture_checks,
            "approved_inputs_count": max(0, len(input_records) - len(rehash_failures)),
            "unapproved_inputs": rehash_failures,
            "passed": False,
        }
        job_errors = [
            item["error"]
            for item in results
            if item.get("fixture_check_passed") is False and isinstance(item.get("error"), str)
        ]
        run_error = (
            " ".join(job_errors)
            if job_errors
            else "One or more inputs failed fixture rehash verification."
        )
        print(run_error, file=sys.stderr)

    cgroup_after = _read_cgroup_metrics()
    all_ready = bool(results) and workers >= 1 and all(
        item.get("status") == "ready"
        and item.get("error") is None
        and item.get("fixture_check_passed", True) is True
        and isinstance(item.get("segmentation"), dict)
        and item["segmentation"].get("model") == DISH_MODEL
        and item["segmentation"].get("refinement") == REFINEMENT_VERSION
        and (not use_depth or item.get("has_depth_relief") is True)
        for item in results
    )
    limit_checks, oom_checks = evaluate_container_checks(
        cgroup_after, allow_unconstrained=args.allow_unconstrained
    )
    qualifying_checks = evaluate_qualifying_checks(
        len(args.inputs),
        workers,
        depth_enabled=use_depth,
        results=results,
        input_digests=[item["sha256"] for item in input_records],
        allow_unconstrained=args.allow_unconstrained,
    )
    strict_oom_ok = (
        oom_checks["events_readable"]
        and oom_checks["oom"] == 0
        and oom_checks["oom_kill"] == 0
    )
    qualifying_passed = (
        all_ready
        and fixture_checks["passed"]
        and limit_checks["passed"]
        and strict_oom_ok
        and qualifying_checks["passed"]
    )
    diagnostic_passed = all_ready and fixture_checks["passed"] and oom_checks["passed"]
    exit_ok = diagnostic_passed if args.allow_unconstrained else qualifying_passed
    summary = {
        "run_label": args.run_label,
        "diagnostic_run": bool(args.allow_unconstrained),
        "concurrency": workers,
        "depth_enabled": use_depth,
        "total_wall_seconds": total_wall,
        "all_ready": all_ready,
        **({"error": run_error} if run_error is not None else {}),
        "inputs": input_records,
        "fixture_checks": fixture_checks,
        "limit_checks": limit_checks,
        "oom_checks": oom_checks,
        "qualifying_checks": qualifying_checks,
        "diagnostic_passed": diagnostic_passed,
        "passed": qualifying_passed,
        "env": {
            "U2NET_HOME": os.environ.get("U2NET_HOME"),
            "OMP_NUM_THREADS": os.environ.get("OMP_NUM_THREADS"),
            "PORTION_DEPTH_MODEL": os.environ.get("PORTION_DEPTH_MODEL"),
            EXPERIMENTAL_ISNET_ENV: os.environ.get(EXPERIMENTAL_ISNET_ENV),
            "EXTRACTION_ENVIRONMENT": os.environ.get("EXTRACTION_ENVIRONMENT"),
            "APP_ENV": os.environ.get("APP_ENV"),
        },
        "cgroup_before": cgroup_before,
        "cgroup_after": cgroup_after,
        "jobs": results,
    }
    summary_path = args.output_dir / f"{args.run_label}-summary.json"
    summary_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 0 if exit_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
