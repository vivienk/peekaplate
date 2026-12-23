import importlib.util
import io
import json
import os
import tempfile
import threading
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from peekaplate_processing.cutout import DISH_MODEL, EXPERIMENTAL_ISNET_ENV, REFINEMENT_VERSION

_SCRIPT_PATH = Path(__file__).resolve().parents[1] / "eval" / "benchmark_dish_previews.py"
_SPEC = importlib.util.spec_from_file_location("benchmark_dish_previews", _SCRIPT_PATH)
benchmark_dish_previews = importlib.util.module_from_spec(_SPEC)
assert _SPEC is not None and _SPEC.loader is not None
_SPEC.loader.exec_module(benchmark_dish_previews)


def _valid_cgroup() -> dict:
    return {
        "cgroup_version": 2,
        "memory_current_bytes": 200_000_000,
        "memory_peak_bytes": 2_200_000_000,
        "memory_peak_mib": 2098.08,
        "memory_max_raw": "4294967296",
        "memory_max_bytes": 4_294_967_296,
        "memory_swap_max_raw": "0",
        "cpu_max_raw": "50000 100000",
        "memory_events": {"low": 0, "high": 0, "max": 0, "oom": 0, "oom_kill": 0},
    }


def _make_fake_ingest(*, include_relief=True, barrier=None, hold_seconds=0.0, lock=None):
    def _fake_ingest(input_path, dish_id, revision_id, output_root, **kwargs):
        if lock is not None:
            lock.acquire()
        try:
            if barrier is not None:
                try:
                    barrier.wait(timeout=2.0)
                except threading.BrokenBarrierError:
                    pass
            if hold_seconds > 0:
                time.sleep(hold_seconds)
            asset_id = f"portion_{dish_id.hex[:12]}"
            artifact_dir = Path(output_root) / asset_id
            artifact_dir.mkdir(parents=True, exist_ok=True)
            payload = f"webp:{Path(input_path).parent.name}/{Path(input_path).name}:{dish_id.hex[:8]}".encode("utf-8")
            (artifact_dir / "dish.webp").write_bytes(payload)
            use_depth = kwargs.get("normalize_angle", True)
            fg_layer = {"depth": 1}
            if include_relief and use_depth:
                fg_layer["relief"] = {"model": "depth-anything-v2-small", "grid_size": 33}
            record = {
                "asset_id": asset_id,
                "status": "ready",
                "reason": None,
                "portion": {
                    "width": 640,
                    "height": 360,
                    "layers": [
                        {"depth": 0},
                        fg_layer,
                    ],
                },
                "files": {"dish.webp": {"size_bytes": 10}},
                "provenance": {
                    "segmentation": {
                        "model": DISH_MODEL,
                        "refinement": REFINEMENT_VERSION,
                    }
                },
            }
            return artifact_dir, record
        finally:
            if lock is not None:
                lock.release()

    return _fake_ingest


class BenchmarkDishPreviewsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.photo = self.root / "burger.jpg"
        self.photo2 = self.root / "salmon.jpg"
        with Image.new("RGB", (64, 48), (180, 120, 80)) as img:
            img.save(self.photo, format="JPEG")
        with Image.new("RGB", (64, 48), (60, 140, 200)) as img2:
            img2.save(self.photo2, format="JPEG")
        self.out_dir = self.root / "out"

    def tearDown(self):
        self.temp.cleanup()

    def _run_main(
        self,
        cgroup_metrics,
        extra_args=(),
        *,
        inputs=None,
        include_relief=True,
        overlap=True,
        serial_lock=False,
    ):
        input_list = inputs if inputs is not None else [self.photo, self.photo2]
        photo_args = [str(p) for p in input_list]
        has_low_concurrency = False
        for idx, arg in enumerate(extra_args):
            if arg == "--concurrency" and idx + 1 < len(extra_args):
                try:
                    if int(extra_args[idx + 1]) < 2:
                        has_low_concurrency = True
                except ValueError:
                    pass
        use_barrier = overlap and not serial_lock and len(input_list) >= 2 and not has_low_concurrency
        barrier = threading.Barrier(2) if use_barrier else None
        lock = threading.Lock() if serial_lock else None
        hold_seconds = 0.015 if (use_barrier or serial_lock) else 0.0
        stdout = io.StringIO()
        with patch.dict(os.environ, {}, clear=False), \
                patch.object(benchmark_dish_previews, "_read_cgroup_metrics", return_value=cgroup_metrics), \
                patch.object(
                    benchmark_dish_previews,
                    "ingest_dish_photo",
                    side_effect=_make_fake_ingest(
                        include_relief=include_relief,
                        barrier=barrier,
                        hold_seconds=hold_seconds,
                        lock=lock,
                    ),
                ), \
                redirect_stdout(stdout):
            code = benchmark_dish_previews.main(
                ["--run-label", "test", "--output-dir", str(self.out_dir), *extra_args, *photo_args]
            )
        summary = json.loads((self.out_dir / "test-summary.json").read_text(encoding="utf-8"))
        return code, summary

    def test_passes_when_limits_oom_and_previews_all_match(self):
        code, summary = self._run_main(_valid_cgroup())
        self.assertEqual(code, 0)
        self.assertTrue(summary["passed"])
        self.assertTrue(summary["diagnostic_passed"])
        self.assertFalse(summary["diagnostic_run"])
        self.assertTrue(summary["all_ready"])
        self.assertTrue(summary["limit_checks"]["passed"])
        self.assertTrue(summary["oom_checks"]["passed"])
        self.assertTrue(summary["qualifying_checks"]["passed"])
        self.assertTrue(summary["qualifying_checks"]["concurrent_overlap_observed"])
        self.assertGreater(summary["qualifying_checks"]["overlap_seconds"], 0.0)
        self.assertTrue(summary["qualifying_checks"]["min_distinct_inputs_ok"])
        self.assertEqual(summary["qualifying_checks"]["distinct_input_digests_actual"], 2)
        self.assertEqual(len(summary["inputs"]), 2)
        self.assertEqual([item["basename"] for item in summary["inputs"]], ["burger.jpg", "salmon.jpg"])
        self.assertNotEqual(summary["inputs"][0]["sha256"], summary["inputs"][1]["sha256"])
        self.assertEqual(summary["jobs"][0]["input_sha256"], summary["inputs"][0]["sha256"])
        self.assertEqual(summary["jobs"][1]["input_sha256"], summary["inputs"][1]["sha256"])
        self.assertEqual(summary["env"][EXPERIMENTAL_ISNET_ENV], "1")

    def test_fails_closed_when_container_limits_do_not_match(self):
        cases = [
            ("cpu_max", {**_valid_cgroup(), "cpu_max_raw": "max 100000"}),
            ("memory_max", {**_valid_cgroup(), "memory_max_raw": "8589934592", "memory_max_bytes": 8_589_934_592}),
            ("swap_max", {**_valid_cgroup(), "memory_swap_max_raw": "max"}),
            ("cgroup_v1", {**_valid_cgroup(), "cgroup_version": 1}),
        ]
        for name, metrics in cases:
            with self.subTest(case=name):
                code, summary = self._run_main(metrics)
                self.assertEqual(code, 1)
                self.assertFalse(summary["passed"])
                self.assertFalse(summary["limit_checks"]["passed"])

    def test_fails_closed_when_cgroup_files_missing_or_unreadable(self):
        code, summary = self._run_main({})
        self.assertEqual(code, 1)
        self.assertFalse(summary["passed"])
        self.assertFalse(summary["limit_checks"]["passed"])
        self.assertFalse(summary["oom_checks"]["passed"])
        self.assertFalse(summary["oom_checks"]["events_readable"])

    def test_fails_closed_when_oom_or_oom_kill_nonzero(self):
        for field in ("oom", "oom_kill"):
            with self.subTest(field=field):
                metrics = _valid_cgroup()
                metrics["memory_events"] = {**metrics["memory_events"], field: 1}
                code, summary = self._run_main(metrics)
                self.assertEqual(code, 1)
                self.assertFalse(summary["passed"])
                self.assertFalse(summary["oom_checks"]["passed"])
                # Even with --allow-unconstrained, observed OOM events still fail
                code_unconstrained, summary_unconstrained = self._run_main(
                    metrics, extra_args=("--allow-unconstrained",)
                )
                self.assertEqual(code_unconstrained, 1)
                self.assertFalse(summary_unconstrained["passed"])
                self.assertFalse(summary_unconstrained["oom_checks"]["passed"])

    def test_allow_unconstrained_permits_diagnostic_success_without_marking_qualifying_passed(self):
        code, summary = self._run_main({}, extra_args=("--allow-unconstrained",))
        self.assertEqual(code, 0)
        self.assertTrue(summary["diagnostic_run"])
        self.assertTrue(summary["diagnostic_passed"])
        self.assertFalse(summary["passed"])
        self.assertFalse(summary["limit_checks"]["enforced"])
        self.assertFalse(summary["limit_checks"]["passed"])
        self.assertTrue(summary["oom_checks"]["passed"])
        self.assertTrue(summary["qualifying_checks"]["passed"])

    def test_allow_unconstrained_still_rejects_partial_nonzero_oom_events(self):
        for partial_events in ({"oom": 1}, {"oom_kill": 1}, {"oom": 0, "oom_kill": 1}):
            with self.subTest(memory_events=partial_events):
                metrics = _valid_cgroup()
                metrics["memory_events"] = partial_events
                code, summary = self._run_main(metrics, extra_args=("--allow-unconstrained",))
                self.assertEqual(code, 1)
                self.assertFalse(summary["passed"])
                self.assertFalse(summary["oom_checks"]["passed"])

    def test_qualifying_checks_fail_closed_on_single_input_low_concurrency_skip_depth_or_missing_relief(self):
        # < 2 inputs
        code, summary = self._run_main(_valid_cgroup(), inputs=[self.photo])
        self.assertEqual(code, 1)
        self.assertFalse(summary["passed"])
        self.assertFalse(summary["qualifying_checks"]["min_inputs_ok"])
        self.assertFalse(summary["qualifying_checks"]["passed"])

        # concurrency < 2 (1, 0, and negative all emit failed summary JSON with exit 1)
        for bad_concurrency in ("1", "0", "-1"):
            with self.subTest(concurrency=bad_concurrency):
                code, summary = self._run_main(
                    _valid_cgroup(), extra_args=("--concurrency", bad_concurrency)
                )
                self.assertEqual(code, 1)
                self.assertFalse(summary["passed"])
                self.assertFalse(summary["qualifying_checks"]["min_concurrency_ok"])
                self.assertFalse(summary["qualifying_checks"]["passed"])

        # 0 inputs emits failed summary JSON with exit 1
        code, summary = self._run_main(_valid_cgroup(), inputs=[])
        self.assertEqual(code, 1)
        self.assertFalse(summary["passed"])
        self.assertFalse(summary["qualifying_checks"]["min_inputs_ok"])
        self.assertFalse(summary["qualifying_checks"]["passed"])

        # --skip-depth
        code, summary = self._run_main(_valid_cgroup(), extra_args=("--skip-depth",))
        self.assertEqual(code, 1)
        self.assertFalse(summary["passed"])
        self.assertFalse(summary["qualifying_checks"]["depth_enabled_ok"])
        self.assertFalse(summary["qualifying_checks"]["all_jobs_ready_with_depth"])
        self.assertFalse(summary["qualifying_checks"]["passed"])

        # depth_relief == False even without --skip-depth
        code, summary = self._run_main(_valid_cgroup(), include_relief=False)
        self.assertEqual(code, 1)
        self.assertFalse(summary["passed"])
        self.assertFalse(summary["qualifying_checks"]["all_jobs_ready_with_depth"])
        self.assertFalse(summary["qualifying_checks"]["passed"])

        # --allow-unconstrained reports diagnostic success separately; qualifying_checks.passed stays False
        for label, extra, input_list in (
            ("single-photo", ("--allow-unconstrained",), [self.photo]),
            ("skip-depth", ("--allow-unconstrained", "--skip-depth"), [self.photo, self.photo2]),
            ("single-photo-skip-depth", ("--allow-unconstrained", "--skip-depth"), [self.photo]),
        ):
            with self.subTest(diagnostic_case=label):
                code, summary = self._run_main({}, extra_args=extra, inputs=input_list)
                self.assertEqual(code, 0)
                self.assertTrue(summary["diagnostic_run"])
                self.assertTrue(summary["diagnostic_passed"])
                self.assertFalse(summary["passed"])
                self.assertFalse(summary["qualifying_checks"]["enforced"])
                self.assertFalse(summary["qualifying_checks"]["passed"])

    def test_rejects_duplicate_content_inputs_in_strict_mode_and_non_qualifying_in_diagnostic_mode(self):
        # Same file passed twice
        code, summary = self._run_main(_valid_cgroup(), inputs=[self.photo, self.photo])
        self.assertEqual(code, 1)
        self.assertFalse(summary["passed"])
        self.assertFalse(summary["qualifying_checks"]["min_distinct_inputs_ok"])
        self.assertEqual(summary["qualifying_checks"]["distinct_input_digests_actual"], 1)
        self.assertFalse(summary["qualifying_checks"]["passed"])

        # Two different filenames with identical bytes
        duplicate_copy = self.root / "burger-copy.jpg"
        duplicate_copy.write_bytes(self.photo.read_bytes())
        code_copy, summary_copy = self._run_main(_valid_cgroup(), inputs=[self.photo, duplicate_copy])
        self.assertEqual(code_copy, 1)
        self.assertFalse(summary_copy["passed"])
        self.assertFalse(summary_copy["qualifying_checks"]["min_distinct_inputs_ok"])
        self.assertEqual(summary_copy["qualifying_checks"]["distinct_input_digests_actual"], 1)
        self.assertFalse(summary_copy["qualifying_checks"]["passed"])

        # Under --allow-unconstrained, duplicate inputs still cannot qualify
        code_diag, summary_diag = self._run_main(
            {}, extra_args=("--allow-unconstrained",), inputs=[self.photo, duplicate_copy]
        )
        self.assertEqual(code_diag, 0)
        self.assertTrue(summary_diag["diagnostic_passed"])
        self.assertFalse(summary_diag["passed"])
        self.assertFalse(summary_diag["qualifying_checks"]["min_distinct_inputs_ok"])
        self.assertFalse(summary_diag["qualifying_checks"]["passed"])

    def test_same_stem_distinct_inputs_export_distinct_webp_files(self):
        dir_a = self.root / "dir_a"
        dir_b = self.root / "dir_b"
        dir_a.mkdir()
        dir_b.mkdir()
        photo_a = dir_a / "dish.jpg"
        photo_b = dir_b / "dish.jpg"
        photo_a.write_bytes(self.photo.read_bytes())
        photo_b.write_bytes(self.photo2.read_bytes())

        code, summary = self._run_main(_valid_cgroup(), inputs=[photo_a, photo_b])
        self.assertEqual(code, 0)
        self.assertTrue(summary["passed"])
        self.assertTrue(summary["qualifying_checks"]["passed"])
        self.assertEqual(len(summary["jobs"]), 2)

        exported_names = [job["exported_webp"] for job in summary["jobs"]]
        self.assertEqual(len(set(exported_names)), 2)

        artifacts_root = self.out_dir / "artifacts"
        exported_paths = [artifacts_root / name for name in exported_names]
        for path in exported_paths:
            self.assertTrue(path.is_file(), f"Missing exported preview {path}")
        self.assertNotEqual(exported_paths[0].read_bytes(), exported_paths[1].read_bytes())

    def test_unreadable_oom_counters_never_mark_strict_passed_even_with_allow_unconstrained(self):
        cg = _valid_cgroup()
        cg["memory_events"] = {"oom": 0}  # missing oom_kill -> events_readable=False
        code, summary = self._run_main(cg, extra_args=("--allow-unconstrained",))
        self.assertEqual(code, 0)
        self.assertTrue(summary["diagnostic_passed"])
        self.assertFalse(summary["oom_checks"]["events_readable"])
        self.assertFalse(summary["passed"])

    def test_long_input_stem_exports_without_enametoolong(self):
        long_photo = self.root / ("a" * 225 + ".jpg")
        long_photo.write_bytes(self.photo.read_bytes())
        code, summary = self._run_main(_valid_cgroup(), inputs=[long_photo, self.photo2])
        self.assertEqual(code, 0)
        self.assertTrue(summary["passed"])
        for job in summary["jobs"]:
            self.assertLessEqual(len(job["exported_webp"]), 120)
            self.assertTrue((self.out_dir / "artifacts" / job["exported_webp"]).is_file())

    def test_strict_two_worker_run_rejects_serial_execution_without_overlap(self):
        # Direct unit check: back-to-back serial intervals [1.0, 2.0] and [2.0, 3.0] have zero overlap.
        serial_jobs = [
            {
                "input_sha256": "aaa",
                "status": "ready",
                "depth_relief": True,
                "started_at_monotonic": 1.0,
                "finished_at_monotonic": 2.0,
            },
            {
                "input_sha256": "bbb",
                "status": "ready",
                "depth_relief": True,
                "started_at_monotonic": 2.0,
                "finished_at_monotonic": 3.0,
            },
        ]
        serial_checks = benchmark_dish_previews.evaluate_qualifying_checks(
            2, 2, depth_enabled=True, results=serial_jobs
        )
        self.assertEqual(serial_checks["overlap_seconds"], 0.0)
        self.assertFalse(serial_checks["concurrent_overlap_observed"])
        self.assertFalse(serial_checks["passed"])

        # Overlapping intervals [1.0, 2.5] and [1.5, 3.0] observe 1.0s overlap and pass.
        overlapping_jobs = [
            {
                "input_sha256": "aaa",
                "status": "ready",
                "depth_relief": True,
                "started_at_monotonic": 1.0,
                "finished_at_monotonic": 2.5,
            },
            {
                "input_sha256": "bbb",
                "status": "ready",
                "depth_relief": True,
                "started_at_monotonic": 1.5,
                "finished_at_monotonic": 3.0,
            },
        ]
        overlap_checks = benchmark_dish_previews.evaluate_qualifying_checks(
            2, 2, depth_enabled=True, results=overlapping_jobs
        )
        self.assertEqual(overlap_checks["overlap_seconds"], 1.0)
        self.assertTrue(overlap_checks["concurrent_overlap_observed"])
        self.assertTrue(overlap_checks["passed"])

        # End-to-end: serialized execution with concurrency=2 fails strict mode
        # when jobs do not overlap in wall-clock time.
        orig_run_one = benchmark_dish_previews._run_one
        run_lock = threading.Lock()

        def serialized_run_one(*args, **kwargs):
            with run_lock:
                return orig_run_one(*args, **kwargs)

        with patch.object(benchmark_dish_previews, "_run_one", side_effect=serialized_run_one):
            code, summary = self._run_main(_valid_cgroup(), overlap=False)
        self.assertEqual(code, 1)
        self.assertFalse(summary["passed"])
        self.assertEqual(summary["qualifying_checks"]["overlap_seconds"], 0.0)
        self.assertFalse(summary["qualifying_checks"]["concurrent_overlap_observed"])
        self.assertFalse(summary["qualifying_checks"]["passed"])


if __name__ == "__main__":
    unittest.main()
