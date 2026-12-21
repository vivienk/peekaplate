import importlib.util
import io
import json
import os
import tempfile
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


def _make_fake_ingest(*, include_relief=True):
    def _fake_ingest(input_path, dish_id, revision_id, output_root, **kwargs):
        artifact_dir = Path(output_root) / f"portion_{Path(input_path).stem}"
        artifact_dir.mkdir(parents=True, exist_ok=True)
        (artifact_dir / "dish.webp").write_bytes(b"webp-bytes")
        use_depth = kwargs.get("normalize_angle", True)
        fg_layer = {"depth": 1}
        if include_relief and use_depth:
            fg_layer["relief"] = {"model": "depth-anything-v2-small", "grid_size": 33}
        record = {
            "asset_id": f"portion_{Path(input_path).stem}",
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

    return _fake_ingest


class BenchmarkDishPreviewsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.photo = self.root / "burger.jpg"
        self.photo2 = self.root / "salmon.jpg"
        with Image.new("RGB", (64, 48), (180, 120, 80)) as img:
            img.save(self.photo, format="JPEG")
            img.save(self.photo2, format="JPEG")
        self.out_dir = self.root / "out"

    def tearDown(self):
        self.temp.cleanup()

    def _run_main(self, cgroup_metrics, extra_args=(), *, inputs=None, include_relief=True):
        photo_args = [str(p) for p in (inputs if inputs is not None else [self.photo, self.photo2])]
        stdout = io.StringIO()
        with patch.dict(os.environ, {}, clear=False), \
                patch.object(benchmark_dish_previews, "_read_cgroup_metrics", return_value=cgroup_metrics), \
                patch.object(
                    benchmark_dish_previews,
                    "ingest_dish_photo",
                    side_effect=_make_fake_ingest(include_relief=include_relief),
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
        self.assertTrue(summary["all_ready"])
        self.assertTrue(summary["limit_checks"]["passed"])
        self.assertTrue(summary["oom_checks"]["passed"])
        self.assertTrue(summary["qualifying_checks"]["passed"])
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

    def test_allow_unconstrained_permits_missing_limits_when_no_oom(self):
        code, summary = self._run_main({}, extra_args=("--allow-unconstrained",))
        self.assertEqual(code, 0)
        self.assertTrue(summary["passed"])
        self.assertFalse(summary["limit_checks"]["enforced"])
        self.assertTrue(summary["limit_checks"]["passed"])
        self.assertTrue(summary["oom_checks"]["passed"])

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

        # --allow-unconstrained bypasses qualifying_checks enforcement for local dev
        code, summary = self._run_main(
            {}, extra_args=("--allow-unconstrained", "--skip-depth"), inputs=[self.photo]
        )
        self.assertEqual(code, 0)
        self.assertTrue(summary["passed"])
        self.assertFalse(summary["qualifying_checks"]["enforced"])
        self.assertTrue(summary["qualifying_checks"]["passed"])


if __name__ == "__main__":
    unittest.main()
