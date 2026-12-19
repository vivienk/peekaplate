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
import json
import os
from pathlib import Path
import shutil
import time
import uuid

from peekaplate_processing.cutout import DISH_MODEL, REFINEMENT_VERSION
from peekaplate_processing.portion_ingestion import ingest_dish_photo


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


def _run_one(index: int, photo_path: Path, output_root: Path, *, use_depth: bool) -> dict:
    dish_id = uuid.uuid5(uuid.NAMESPACE_URL, f"benchmark-dish:{index}:{photo_path.name}")
    revision_id = uuid.uuid5(uuid.NAMESPACE_URL, f"benchmark-rev:{index}:{photo_path.name}")
    started = time.perf_counter()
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
            normalize_angle=use_depth,
            use_original_angle=use_depth,
        )
    except Exception as exc:  # pragma: no cover - diagnostic capture
        error_message = f"{type(exc).__name__}: {exc}"
    elapsed = round(time.perf_counter() - started, 3)

    entry: dict = {
        "input": photo_path.name,
        "input_bytes": photo_path.stat().st_size if photo_path.is_file() else None,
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
                "depth_model": relief.get("model") if isinstance(relief, dict) else None,
                "depth_grid_size": relief.get("grid_size") if isinstance(relief, dict) else None,
                "segmentation": segmentation,
                "artifact_dir": str(artifact_dir) if artifact_dir else None,
            }
        )
        if artifact_dir is not None and (artifact_dir / "dish.webp").is_file():
            exported = output_root / f"{photo_path.stem}.dish.webp"
            shutil.copy2(artifact_dir / "dish.webp", exported)
            entry["exported_webp"] = exported.name
    return entry


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", nargs="+", type=Path, help="Input dish photo paths.")
    parser.add_argument("--output-dir", required=True, type=Path, help="Directory for outputs and JSON summary.")
    parser.add_argument("--run-label", default="run", help="Label for this benchmark pass.")
    parser.add_argument("--concurrency", type=int, default=None, help="Thread count (default: number of inputs).")
    parser.add_argument("--skip-depth", action="store_true", help="Skip depth relief estimation (cutout + WebP only).")
    args = parser.parse_args(argv)

    args.output_dir.mkdir(parents=True, exist_ok=True)
    artifacts_root = args.output_dir / "artifacts"
    artifacts_root.mkdir(parents=True, exist_ok=True)

    workers = args.concurrency or len(args.inputs)
    use_depth = not args.skip_depth
    cgroup_before = _read_cgroup_metrics()

    started = time.perf_counter()
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [
            pool.submit(_run_one, idx, path, artifacts_root, use_depth=use_depth)
            for idx, path in enumerate(args.inputs)
        ]
        results = [future.result() for future in futures]
    total_wall = round(time.perf_counter() - started, 3)

    cgroup_after = _read_cgroup_metrics()
    all_ready = all(
        item.get("status") == "ready"
        and item.get("error") is None
        and isinstance(item.get("segmentation"), dict)
        and item["segmentation"].get("model") == DISH_MODEL
        and item["segmentation"].get("refinement") == REFINEMENT_VERSION
        and (not use_depth or item.get("has_depth_relief") is True)
        for item in results
    )
    summary = {
        "run_label": args.run_label,
        "concurrency": workers,
        "depth_enabled": use_depth,
        "total_wall_seconds": total_wall,
        "all_ready": all_ready,
        "env": {
            "U2NET_HOME": os.environ.get("U2NET_HOME"),
            "OMP_NUM_THREADS": os.environ.get("OMP_NUM_THREADS"),
            "PORTION_DEPTH_MODEL": os.environ.get("PORTION_DEPTH_MODEL"),
        },
        "cgroup_before": cgroup_before,
        "cgroup_after": cgroup_after,
        "jobs": results,
    }
    summary_path = args.output_dir / f"{args.run_label}-summary.json"
    summary_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 0 if all_ready else 1


if __name__ == "__main__":
    raise SystemExit(main())
