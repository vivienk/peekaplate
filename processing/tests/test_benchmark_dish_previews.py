import hashlib
import importlib.util
import io
import json
import os
import shutil
import stat
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from peekaplate_processing.cutout import DISH_MODEL, EXPERIMENTAL_ISNET_ENV, REFINEMENT_VERSION
from peekaplate_processing.errors import ExtractionError

_REPO_ROOT = Path(__file__).resolve().parents[2]
_FIXTURES_DIR = Path(__file__).resolve().parents[1] / "eval" / "fixtures"
_STUDIO_FIXTURE = _FIXTURES_DIR / "synthetic-studio-plate.jpg"
_TABLETOP_FIXTURE = _FIXTURES_DIR / "synthetic-tabletop-bowl.jpg"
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
        self.photo = self.root / "synthetic-studio-plate.jpg"
        self.photo2 = self.root / "synthetic-tabletop-bowl.jpg"
        shutil.copyfile(_STUDIO_FIXTURE, self.photo)
        shutil.copyfile(_TABLETOP_FIXTURE, self.photo2)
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
        env=None,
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
        caller_env = (
            {
                "EXTRACTION_ENVIRONMENT": "evaluation",
                EXPERIMENTAL_ISNET_ENV: "1",
            }
            if env is None
            else dict(env)
        )
        stdout = io.StringIO()
        stderr = io.StringIO()
        with patch.dict(os.environ, caller_env, clear=True), \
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
                ) as ingest_mock, \
                redirect_stdout(stdout), \
                redirect_stderr(stderr):
            code = benchmark_dish_previews.main(
                ["--run-label", "test", "--output-dir", str(self.out_dir), *extra_args, *photo_args]
            )
            env_after = dict(os.environ)
        summary = json.loads((self.out_dir / "test-summary.json").read_text(encoding="utf-8"))
        self._last_stderr = stderr.getvalue()
        self._last_env_after = env_after
        self._last_ingest_mock = ingest_mock
        return code, summary

    def test_passes_when_limits_oom_and_previews_all_match(self):
        code, summary = self._run_main(_valid_cgroup())
        self.assertEqual(code, 0)
        self.assertTrue(summary["passed"])
        self.assertTrue(summary["diagnostic_passed"])
        self.assertFalse(summary["diagnostic_run"])
        self.assertTrue(summary["all_ready"])
        self.assertTrue(summary["fixture_checks"]["passed"])
        self.assertEqual(summary["fixture_checks"]["approved_inputs_count"], 2)
        self.assertEqual(summary["fixture_checks"]["unapproved_inputs"], [])
        self.assertTrue(summary["limit_checks"]["passed"])
        self.assertTrue(summary["oom_checks"]["passed"])
        self.assertTrue(summary["qualifying_checks"]["passed"])
        self.assertTrue(summary["qualifying_checks"]["concurrent_overlap_observed"])
        self.assertGreater(summary["qualifying_checks"]["overlap_seconds"], 0.0)
        self.assertTrue(summary["qualifying_checks"]["min_distinct_inputs_ok"])
        self.assertEqual(summary["qualifying_checks"]["distinct_input_digests_actual"], 2)
        self.assertEqual(len(summary["inputs"]), 2)
        self.assertEqual(
            [item["basename"] for item in summary["inputs"]],
            ["synthetic-studio-plate.jpg", "synthetic-tabletop-bowl.jpg"],
        )
        self.assertTrue(all(item["approved_fixture"] is True for item in summary["inputs"]))
        self.assertNotEqual(summary["inputs"][0]["sha256"], summary["inputs"][1]["sha256"])
        self.assertEqual(summary["jobs"][0]["input_sha256"], summary["inputs"][0]["sha256"])
        self.assertEqual(summary["jobs"][1]["input_sha256"], summary["inputs"][1]["sha256"])
        self.assertEqual(summary["env"][EXPERIMENTAL_ISNET_ENV], "1")
        self.assertEqual(summary["env"]["EXTRACTION_ENVIRONMENT"], "evaluation")
        self.assertEqual(self._last_ingest_mock.call_count, 2)
        for call in self._last_ingest_mock.call_args_list:
            self.assertIs(call.kwargs.get("allow_eval_isnet"), True)
            self.assertIn(
                call.kwargs.get("expected_sha256"),
                benchmark_dish_previews.APPROVED_EVAL_FIXTURE_SHA256S,
            )

    def test_approved_eval_fixture_allowlist_matches_committed_opaque_synthetic_fixtures(self):
        self.assertGreaterEqual(len(benchmark_dish_previews.APPROVED_EVAL_FIXTURE_SHA256S), 2)
        for expected_digest, rel_path in benchmark_dish_previews.APPROVED_EVAL_FIXTURES.items():
            fixture_path = _REPO_ROOT / rel_path
            self.assertTrue(fixture_path.is_file(), f"Missing approved fixture {rel_path}")
            actual_digest = hashlib.sha256(fixture_path.read_bytes()).hexdigest()
            self.assertEqual(actual_digest, expected_digest)
            with Image.open(fixture_path) as image:
                with image.convert("RGBA") as rgba:
                    min_alpha, max_alpha = rgba.getchannel("A").getextrema()
                self.assertEqual(
                    (min_alpha, max_alpha),
                    (255, 255),
                    f"Approved fixture {rel_path} must be opaque so ISNet cutout executes",
                )

    def test_rejects_unknown_or_unapproved_photo_and_never_reaches_experimental_ingestion(self):
        unknown_photo = self.root / "captured-customer-dish.jpg"
        with Image.new("RGB", (64, 48), (180, 120, 80)) as img:
            img.save(unknown_photo, format="JPEG")
        unknown_photo2 = self.root / "another-unknown-dish.jpg"
        with Image.new("RGB", (64, 48), (60, 140, 200)) as img2:
            img2.save(unknown_photo2, format="JPEG")
        tampered_fixture = self.root / "tampered-studio-plate.jpg"
        tampered_fixture.write_bytes(self.photo.read_bytes() + b"\x00")
        missing_photo = self.root / "missing-photo.jpg"

        cases = [
            ("unknown_pair", [unknown_photo, unknown_photo2], 2),
            ("mixed_approved_and_unknown", [self.photo, unknown_photo], 1),
            ("tampered_fixture_copy", [self.photo, tampered_fixture], 1),
            ("missing_input_file", [self.photo, missing_photo], 1),
        ]
        for label, bad_inputs, expected_unapproved in cases:
            for extra_args in ((), ("--allow-unconstrained",)):
                with self.subTest(case=label, extra_args=extra_args):
                    code, summary = self._run_main(
                        _valid_cgroup(), extra_args=extra_args, inputs=bad_inputs
                    )
                    self.assertEqual(code, 1)
                    self.assertFalse(summary["passed"])
                    self.assertFalse(summary["diagnostic_passed"])
                    self.assertFalse(summary["all_ready"])
                    self.assertFalse(summary["fixture_checks"]["passed"])
                    self.assertEqual(
                        len(summary["fixture_checks"]["unapproved_inputs"]),
                        expected_unapproved,
                    )
                    self.assertEqual(summary["jobs"], [])
                    self.assertIn("Rejected unapproved benchmark input(s)", summary["error"])
                    self.assertIn("APPROVED_EVAL_FIXTURE_SHA256S", summary["error"])
                    self.assertIn("Rejected unapproved benchmark input(s)", self._last_stderr)
                    self._last_ingest_mock.assert_not_called()

    def test_run_one_refuses_unapproved_photo_and_spoofed_digest(self):
        unknown_photo = self.root / "unvetted-capture.jpg"
        with Image.new("RGB", (64, 48), (180, 120, 80)) as img:
            img.save(unknown_photo, format="JPEG")
        missing_photo = self.root / "disappeared-fixture.jpg"
        approved_digest = next(iter(benchmark_dish_previews.APPROVED_EVAL_FIXTURE_SHA256S))

        with patch.object(benchmark_dish_previews, "ingest_dish_photo") as ingest_mock:
            unapproved_result = benchmark_dish_previews._run_one(
                0, unknown_photo, self.out_dir, use_depth=True
            )
            self.assertEqual(unapproved_result["status"], "failed")
            self.assertEqual(unapproved_result["reason"], "unapproved_eval_fixture")
            self.assertFalse(unapproved_result["fixture_check_passed"])
            self.assertIn("unapproved input", unapproved_result["error"])

            mismatch_result = benchmark_dish_previews._run_one(
                0,
                unknown_photo,
                self.out_dir,
                use_depth=True,
                input_sha256=approved_digest,
            )
            self.assertEqual(mismatch_result["status"], "failed")
            self.assertEqual(mismatch_result["reason"], "input_digest_mismatch")
            self.assertFalse(mismatch_result["fixture_check_passed"])
            self.assertIn("Input digest mismatch", mismatch_result["error"])

            missing_result = benchmark_dish_previews._run_one(
                0,
                missing_photo,
                self.out_dir,
                use_depth=True,
                input_sha256=approved_digest,
            )
            self.assertEqual(missing_result["status"], "failed")
            self.assertEqual(missing_result["reason"], "input_missing")
            self.assertFalse(missing_result["fixture_check_passed"])
            self.assertIsNone(missing_result["input_sha256"])
            self.assertIn("Input digest mismatch", missing_result["error"])

            ingest_mock.assert_not_called()

    def test_fixture_changed_or_deleted_before_rehash_overwrites_previous_passing_summary(self):
        summary_path = self.out_dir / "test-summary.json"
        orig_read_regular = benchmark_dish_previews._read_bounded_regular_file

        for failure_mode in ("mutated", "deleted"):
            for extra_args in ((), ("--allow-unconstrained",)):
                with self.subTest(scope="all_inputs", mode=failure_mode, extra_args=extra_args):
                    # Restore fresh approved fixtures and seed a pre-existing passed=true summary
                    shutil.copyfile(_STUDIO_FIXTURE, self.photo)
                    shutil.copyfile(_TABLETOP_FIXTURE, self.photo2)
                    seed_code, seed_summary = self._run_main(_valid_cgroup())
                    self.assertEqual(seed_code, 0)
                    self.assertTrue(seed_summary["passed"])
                    self.assertTrue(seed_summary["diagnostic_passed"])
                    self.assertTrue(
                        json.loads(summary_path.read_text(encoding="utf-8"))["passed"]
                    )

                    # Let preflight hash both approved fixtures, then mutate/delete both before _run_one rehashes.
                    lock = threading.Lock()
                    preflight_calls = {"count": 0, "tampered": False}

                    def tamper_before_rehash(path):
                        with lock:
                            preflight_calls["count"] += 1
                            call_num = preflight_calls["count"]
                            if call_num > 2 and not preflight_calls["tampered"]:
                                preflight_calls["tampered"] = True
                                for target in (self.photo, self.photo2):
                                    if failure_mode == "mutated":
                                        target.write_bytes(target.read_bytes() + b"\x00")
                                    else:
                                        target.unlink()
                        return orig_read_regular(path)

                    with patch.object(
                        benchmark_dish_previews,
                        "_read_bounded_regular_file",
                        side_effect=tamper_before_rehash,
                    ):
                        code, summary = self._run_main(
                            _valid_cgroup(), extra_args=extra_args, overlap=False
                        )

                    self.assertEqual(code, 1)
                    self._last_ingest_mock.assert_not_called()
                    disk_summary = json.loads(summary_path.read_text(encoding="utf-8"))
                    self.assertEqual(disk_summary, summary)
                    self.assertFalse(disk_summary["passed"])
                    self.assertFalse(disk_summary["diagnostic_passed"])
                    self.assertFalse(disk_summary["all_ready"])
                    self.assertFalse(disk_summary["fixture_checks"]["passed"])
                    self.assertEqual(disk_summary["fixture_checks"]["approved_inputs_count"], 0)
                    self.assertEqual(len(disk_summary["fixture_checks"]["unapproved_inputs"]), 2)
                    self.assertEqual(len(disk_summary["jobs"]), 2)
                    expected_reason = (
                        "input_digest_mismatch" if failure_mode == "mutated" else "input_missing"
                    )
                    for job in disk_summary["jobs"]:
                        self.assertEqual(job["status"], "failed")
                        self.assertEqual(job["reason"], expected_reason)
                        self.assertFalse(job["fixture_check_passed"])
                        self.assertIn("Input digest mismatch", job["error"])
                    self.assertIn("Input digest mismatch", disk_summary["error"])

        # Partial failure: only one of two fixtures mutates/deletes before rehash;
        # the tampered/deleted fixture never enters ingest_dish_photo and the prior passing summary is overwritten.
        for failure_mode in ("mutated", "deleted"):
            with self.subTest(scope="one_of_two_inputs", mode=failure_mode):
                shutil.copyfile(_STUDIO_FIXTURE, self.photo)
                shutil.copyfile(_TABLETOP_FIXTURE, self.photo2)
                seed_code, seed_summary = self._run_main(_valid_cgroup())
                self.assertEqual(seed_code, 0)
                self.assertTrue(seed_summary["passed"])

                lock = threading.Lock()
                seen_photo2 = {"count": 0}

                def tamper_second_before_rehash(path):
                    if Path(path) == self.photo2:
                        with lock:
                            seen_photo2["count"] += 1
                            if seen_photo2["count"] == 2:
                                if failure_mode == "mutated":
                                    self.photo2.write_bytes(self.photo2.read_bytes() + b"\x00")
                                else:
                                    self.photo2.unlink()
                    return orig_read_regular(path)

                with patch.object(
                    benchmark_dish_previews,
                    "_read_bounded_regular_file",
                    side_effect=tamper_second_before_rehash,
                ):
                    code, summary = self._run_main(_valid_cgroup(), overlap=False)

                self.assertEqual(code, 1)
                self.assertEqual(self._last_ingest_mock.call_count, 1)
                called_paths = [
                    Path(call.kwargs["input_path"])
                    for call in self._last_ingest_mock.call_args_list
                ]
                self.assertNotIn(self.photo2, called_paths)
                self.assertEqual([p.name for p in called_paths], [self.photo.name])
                disk_summary = json.loads(summary_path.read_text(encoding="utf-8"))
                self.assertFalse(disk_summary["passed"])
                self.assertFalse(disk_summary["diagnostic_passed"])
                self.assertFalse(disk_summary["all_ready"])
                self.assertFalse(disk_summary["fixture_checks"]["passed"])
                self.assertEqual(disk_summary["fixture_checks"]["approved_inputs_count"], 1)
                failed_job = disk_summary["jobs"][1]
                self.assertEqual(failed_job["status"], "failed")
                self.assertFalse(failed_job["fixture_check_passed"])
                self.assertIn("Input digest mismatch", failed_job["error"])

    def test_requires_caller_provided_eval_env_and_opt_in_without_manufacturing_them(self):
        missing_cases = [
            ("both_missing", {}),
            ("missing_env_marker", {EXPERIMENTAL_ISNET_ENV: "1"}),
            ("missing_opt_in", {"EXTRACTION_ENVIRONMENT": "evaluation"}),
            ("production_env", {"EXTRACTION_ENVIRONMENT": "production", EXPERIMENTAL_ISNET_ENV: "1"}),
            (
                "conflicting_app_env",
                {
                    "EXTRACTION_ENVIRONMENT": "evaluation",
                    "APP_ENV": "staging",
                    EXPERIMENTAL_ISNET_ENV: "1",
                },
            ),
        ]
        for label, bad_env in missing_cases:
            for extra_args in ((), ("--allow-unconstrained",)):
                with self.subTest(case=label, extra_args=extra_args):
                    code, summary = self._run_main(_valid_cgroup(), extra_args=extra_args, env=bad_env)
                    self.assertEqual(code, 1)
                    self.assertFalse(summary["passed"])
                    self.assertFalse(summary["diagnostic_passed"])
                    self.assertIn("Missing required caller-provided evaluation configuration", summary["error"])
                    self.assertIn("Missing required caller-provided evaluation configuration", self._last_stderr)
                    self._last_ingest_mock.assert_not_called()
                    # Harness must never manufacture env markers or opt-in flags in any mode
                    self.assertEqual(self._last_env_after, bad_env)

        # Explicit APP_ENV=benchmark + opt-in succeeds
        code_ok, summary_ok = self._run_main(
            _valid_cgroup(),
            env={"APP_ENV": "benchmark", EXPERIMENTAL_ISNET_ENV: "1"},
        )
        self.assertEqual(code_ok, 0)
        self.assertTrue(summary_ok["passed"])
        self.assertIsNone(summary_ok["env"]["EXTRACTION_ENVIRONMENT"])
        self.assertEqual(summary_ok["env"]["APP_ENV"], "benchmark")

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

    def test_overlap_requires_two_distinct_simultaneous_digests_and_rejects_bool_and_zero_rounding(self):
        # Astra 3-job regression: duplicate digest A overlaps itself [0,2] & [1,3],
        # while distinct digest B runs serially [4,5] -> zero distinct-digest overlap, fails qualification.
        three_job_dup_overlap = [
            {
                "input_sha256": "digest-A",
                "status": "ready",
                "depth_relief": True,
                "started_at_monotonic": 0.0,
                "finished_at_monotonic": 2.0,
            },
            {
                "input_sha256": "digest-A",
                "status": "ready",
                "depth_relief": True,
                "started_at_monotonic": 1.0,
                "finished_at_monotonic": 3.0,
            },
            {
                "input_sha256": "digest-B",
                "status": "ready",
                "depth_relief": True,
                "started_at_monotonic": 4.0,
                "finished_at_monotonic": 5.0,
            },
        ]
        dup_checks = benchmark_dish_previews.evaluate_qualifying_checks(
            3, 2, depth_enabled=True, results=three_job_dup_overlap
        )
        self.assertTrue(dup_checks["min_distinct_inputs_ok"])
        self.assertEqual(dup_checks["overlap_seconds"], 0.0)
        self.assertFalse(dup_checks["concurrent_overlap_observed"])
        self.assertFalse(dup_checks["passed"])

        # When digest B genuinely overlaps active digest A on [1.5, 2.5], overlap is 1.0s and passes.
        three_job_distinct_overlap = [
            *three_job_dup_overlap[:2],
            {
                "input_sha256": "digest-B",
                "status": "ready",
                "depth_relief": True,
                "started_at_monotonic": 1.5,
                "finished_at_monotonic": 2.5,
            },
        ]
        distinct_checks = benchmark_dish_previews.evaluate_qualifying_checks(
            3, 2, depth_enabled=True, results=three_job_distinct_overlap
        )
        self.assertEqual(distinct_checks["overlap_seconds"], 1.0)
        self.assertTrue(distinct_checks["concurrent_overlap_observed"])
        self.assertTrue(distinct_checks["passed"])

        # Boolean timestamps (True/False are subclasses of int in Python) must be rejected.
        bool_timestamp_jobs = [
            {
                "input_sha256": "digest-A",
                "started_at_monotonic": False,
                "finished_at_monotonic": True,
            },
            {
                "input_sha256": "digest-B",
                "started_at_monotonic": False,
                "finished_at_monotonic": True,
            },
        ]
        self.assertEqual(
            benchmark_dish_previews.compute_job_overlap(bool_timestamp_jobs),
            (0.0, False),
        )

        # Sub-microsecond overlap (> 0) must never report overlap_seconds == 0.0 with True.
        sub_us_jobs = [
            {
                "input_sha256": "digest-A",
                "started_at_monotonic": 10.0,
                "finished_at_monotonic": 10.0 + 2e-7,
            },
            {
                "input_sha256": "digest-B",
                "started_at_monotonic": 10.0 + 1e-7,
                "finished_at_monotonic": 10.0 + 3e-7,
            },
        ]
        overlap_s, observed = benchmark_dish_previews.compute_job_overlap(sub_us_jobs)
        self.assertTrue(observed)
        self.assertGreater(overlap_s, 0.0)
        self.assertEqual(overlap_s, 1e-6)

    def test_rejects_symlinks_and_fifos_at_preflight_and_run_one(self):
        symlink_approved = self.root / "symlink-approved.jpg"
        symlink_approved.symlink_to(self.photo)
        dangling_symlink = self.root / "dangling-symlink.jpg"
        dangling_symlink.symlink_to(self.root / "does-not-exist.jpg")
        empty_file = self.root / "empty.jpg"
        empty_file.write_bytes(b"")
        fifo_path = self.root / "named-pipe.jpg"
        if hasattr(os, "mkfifo"):
            os.mkfifo(fifo_path)

        approved_digest = benchmark_dish_previews._sha256_file(self.photo)
        self.assertIn(approved_digest, benchmark_dish_previews.APPROVED_EVAL_FIXTURE_SHA256S)

        # Direct helper checks must fail closed without hanging or following symlinks.
        rejected_paths = [symlink_approved, dangling_symlink, empty_file]
        if hasattr(os, "mkfifo"):
            rejected_paths.append(fifo_path)
        for bad_path in rejected_paths:
            with self.subTest(helper_path=bad_path.name):
                self.assertIsNone(benchmark_dish_previews._read_bounded_regular_file(bad_path))
                self.assertIsNone(benchmark_dish_previews._sha256_file(bad_path))
                self.assertIsNone(benchmark_dish_previews._safe_file_size(bad_path))

        # Bounded read rejects regular files exceeding MAX_SOURCE_BYTES.
        with patch.object(benchmark_dish_previews, "MAX_SOURCE_BYTES", 16):
            self.assertIsNone(benchmark_dish_previews._read_bounded_regular_file(self.photo))
            self.assertIsNone(benchmark_dish_previews._sha256_file(self.photo))
            self.assertIsNone(benchmark_dish_previews._safe_file_size(self.photo))

        # Preflight rejects symlinks (including one targeting an approved fixture) and FIFOs.
        preflight_cases = [
            ("symlink_to_approved", [self.photo2, symlink_approved]),
            ("dangling_symlink", [self.photo, dangling_symlink]),
        ]
        if hasattr(os, "mkfifo"):
            preflight_cases.append(("fifo", [self.photo, fifo_path]))
        for label, bad_inputs in preflight_cases:
            for extra_args in ((), ("--allow-unconstrained",)):
                with self.subTest(preflight=label, extra_args=extra_args):
                    code, summary = self._run_main(
                        _valid_cgroup(), extra_args=extra_args, inputs=bad_inputs
                    )
                    self.assertEqual(code, 1)
                    self.assertFalse(summary["passed"])
                    self.assertFalse(summary["diagnostic_passed"])
                    self.assertFalse(summary["all_ready"])
                    self.assertFalse(summary["fixture_checks"]["passed"])
                    self.assertEqual(summary["jobs"], [])
                    self._last_ingest_mock.assert_not_called()

        # Direct _run_one calls reject symlinks targeting approved fixtures and FIFOs even with matching expected digest.
        with patch.object(benchmark_dish_previews, "ingest_dish_photo") as ingest_mock:
            for bad_path in rejected_paths:
                with self.subTest(run_one=bad_path.name):
                    result = benchmark_dish_previews._run_one(
                        0,
                        bad_path,
                        self.out_dir,
                        use_depth=True,
                        input_sha256=approved_digest,
                    )
                    self.assertEqual(result["status"], "failed")
                    self.assertEqual(result["reason"], "input_missing")
                    self.assertFalse(result["fixture_check_passed"])
                    self.assertIsNone(result["input_sha256"])
                    self.assertIsNone(result["input_bytes"])
            ingest_mock.assert_not_called()

    def test_post_rehash_external_file_swap_cannot_reach_ingest_or_leave_fixture_checks_passed(self):
        approved_bytes = self.photo.read_bytes()
        approved_digest = hashlib.sha256(approved_bytes).hexdigest()
        unapproved_bytes = approved_bytes + b"tampered-external-payload"
        orig_read_regular = benchmark_dish_previews._read_bounded_regular_file
        observed_staged: dict = {}

        def swap_external_after_rehash(path):
            result = orig_read_regular(path)
            if Path(path) == self.photo and result is not None:
                # Simulate post-rehash swap of the external path before ingest_dish_photo runs.
                self.photo.write_bytes(unapproved_bytes)
            return result

        fake_ingest = _make_fake_ingest()

        def inspecting_ingest(input_path, dish_id, revision_id, output_root, **kwargs):
            staged_path = Path(input_path)
            observed_staged["path"] = staged_path
            observed_staged["parent"] = staged_path.parent
            observed_staged["parent_mode"] = stat.S_IMODE(staged_path.parent.stat().st_mode)
            observed_staged["bytes"] = staged_path.read_bytes()
            observed_staged["expected_sha256"] = kwargs.get("expected_sha256")
            return fake_ingest(input_path, dish_id, revision_id, output_root, **kwargs)

        with patch.object(
            benchmark_dish_previews,
            "_read_bounded_regular_file",
            side_effect=swap_external_after_rehash,
        ), patch.object(
            benchmark_dish_previews,
            "ingest_dish_photo",
            side_effect=inspecting_ingest,
        ):
            entry = benchmark_dish_previews._run_one(
                0,
                self.photo,
                self.out_dir / "artifacts",
                use_depth=True,
                input_sha256=approved_digest,
            )

        # Ingestion only ever saw the private staged copy with the verified approved bytes,
        # never the swapped external file, and the staged temp directory was cleaned up.
        self.assertEqual(entry["status"], "ready")
        self.assertTrue(entry["fixture_check_passed"])
        self.assertNotEqual(observed_staged["path"], self.photo)
        self.assertEqual(observed_staged["path"].name, self.photo.name)
        self.assertEqual(observed_staged["parent"].parent, self.out_dir / "artifacts")
        self.assertTrue(observed_staged["parent"].name.startswith(".staged-input-"))
        self.assertEqual(observed_staged["parent_mode"] & 0o077, 0)
        self.assertEqual(observed_staged["bytes"], approved_bytes)
        self.assertNotEqual(observed_staged["bytes"], unapproved_bytes)
        self.assertEqual(
            hashlib.sha256(observed_staged["bytes"]).hexdigest(),
            approved_digest,
        )
        self.assertEqual(observed_staged["expected_sha256"], approved_digest)
        self.assertFalse(observed_staged["parent"].exists())

        # Any subsequent run on the swapped external file fails closed with fixture_checks.passed=False.
        code_after_swap, summary_after_swap = self._run_main(_valid_cgroup(), overlap=False)
        self.assertEqual(code_after_swap, 1)
        self.assertFalse(summary_after_swap["passed"])
        self.assertFalse(summary_after_swap["diagnostic_passed"])
        self.assertFalse(summary_after_swap["fixture_checks"]["passed"])
        self._last_ingest_mock.assert_not_called()

        # Defense-in-depth: if ingest_dish_photo ever reports a hash conflict, it must never
        # leave fixture_checks.passed=True or retain a prior passing summary.
        shutil.copyfile(_STUDIO_FIXTURE, self.photo)
        shutil.copyfile(_TABLETOP_FIXTURE, self.photo2)
        seed_code, seed_summary = self._run_main(_valid_cgroup())
        self.assertEqual(seed_code, 0)
        self.assertTrue(seed_summary["passed"])

        caller_env = {
            "EXTRACTION_ENVIRONMENT": "evaluation",
            EXPERIMENTAL_ISNET_ENV: "1",
        }
        stdout = io.StringIO()
        stderr = io.StringIO()
        with patch.dict(os.environ, caller_env, clear=True), \
                patch.object(benchmark_dish_previews, "_read_cgroup_metrics", return_value=_valid_cgroup()), \
                patch.object(
                    benchmark_dish_previews,
                    "ingest_dish_photo",
                    side_effect=ExtractionError("Photo source hash conflict."),
                ), \
                redirect_stdout(stdout), \
                redirect_stderr(stderr):
            code = benchmark_dish_previews.main(
                [
                    "--run-label",
                    "test",
                    "--output-dir",
                    str(self.out_dir),
                    str(self.photo),
                    str(self.photo2),
                ]
            )
        summary_path = self.out_dir / "test-summary.json"
        disk_summary = json.loads(summary_path.read_text(encoding="utf-8"))
        self.assertEqual(code, 1)
        self.assertFalse(disk_summary["passed"])
        self.assertFalse(disk_summary["diagnostic_passed"])
        self.assertFalse(disk_summary["all_ready"])
        self.assertFalse(disk_summary["fixture_checks"]["passed"])
        for job in disk_summary["jobs"]:
            self.assertEqual(job["status"], "failed")
            self.assertEqual(job["reason"], "input_digest_mismatch")
            self.assertFalse(job["fixture_check_passed"])

    def test_startup_placeholder_and_worker_or_submit_exceptions_overwrite_passing_summary(self):
        summary_path = self.out_dir / "test-summary.json"
        caller_env = {
            "EXTRACTION_ENVIRONMENT": "evaluation",
            EXPERIMENTAL_ISNET_ENV: "1",
        }

        def seed_passing_summary():
            seed_code, seed_summary = self._run_main(_valid_cgroup())
            self.assertEqual(seed_code, 0)
            self.assertTrue(seed_summary["passed"])
            self.assertTrue(json.loads(summary_path.read_text(encoding="utf-8"))["passed"])

        # 1. Abrupt mid-run abort before final summary write still leaves fail-closed placeholder on disk.
        seed_passing_summary()
        with patch.dict(os.environ, caller_env, clear=True), \
                patch.object(
                    benchmark_dish_previews,
                    "_read_cgroup_metrics",
                    side_effect=SystemExit(137),
                ):
            with self.assertRaises(SystemExit) as cm:
                benchmark_dish_previews.main(
                    [
                        "--run-label",
                        "test",
                        "--output-dir",
                        str(self.out_dir),
                        str(self.photo),
                        str(self.photo2),
                    ]
                )
            self.assertEqual(cm.exception.code, 137)
        placeholder = json.loads(summary_path.read_text(encoding="utf-8"))
        self.assertFalse(placeholder["passed"])
        self.assertFalse(placeholder["diagnostic_passed"])
        self.assertFalse(placeholder["all_ready"])
        self.assertTrue(placeholder["fixture_checks"]["enforced"])
        self.assertFalse(placeholder["fixture_checks"]["passed"])
        self.assertEqual(
            placeholder["error"],
            "Benchmark run incomplete or aborted before final summary.",
        )
        self.assertEqual(list(self.out_dir.glob(".summary-*.tmp")), [])

        # 2. Unhandled _run_one exception overwrites pre-existing passed=true summary.
        for extra_args in ((), ("--allow-unconstrained",)):
            with self.subTest(case="unhandled_run_one_exception", extra_args=extra_args):
                seed_passing_summary()
                with patch.object(
                    benchmark_dish_previews,
                    "_run_one",
                    side_effect=RuntimeError("unexpected worker crash"),
                ):
                    code, summary = self._run_main(
                        _valid_cgroup(), extra_args=extra_args, overlap=False
                    )
                self.assertEqual(code, 1)
                disk_summary = json.loads(summary_path.read_text(encoding="utf-8"))
                self.assertEqual(disk_summary, summary)
                self.assertFalse(disk_summary["passed"])
                self.assertFalse(disk_summary["diagnostic_passed"])
                self.assertFalse(disk_summary["all_ready"])
                self.assertFalse(disk_summary["fixture_checks"]["passed"])
                self.assertEqual(len(disk_summary["jobs"]), 2)
                for job in disk_summary["jobs"]:
                    self.assertEqual(job["status"], "failed")
                    self.assertEqual(job["reason"], "worker_exception")
                    self.assertFalse(job["fixture_check_passed"])
                    self.assertIn("unexpected worker crash", job["error"])

        # 3. ThreadPoolExecutor.submit RuntimeError overwrites pre-existing passed=true summary
        # (both when every submit fails and when a partial submit fails).
        orig_submit = ThreadPoolExecutor.submit
        for mode in ("all_submit_fail", "second_submit_fail"):
            for extra_args in ((), ("--allow-unconstrained",)):
                with self.subTest(case=mode, extra_args=extra_args):
                    seed_passing_summary()
                    calls = {"count": 0}

                    def failing_submit(pool_self, fn, *args, **kwargs):
                        calls["count"] += 1
                        if mode == "all_submit_fail" or calls["count"] == 2:
                            raise RuntimeError("cannot schedule new futures after shutdown")
                        return orig_submit(pool_self, fn, *args, **kwargs)

                    with patch.object(ThreadPoolExecutor, "submit", autospec=True, side_effect=failing_submit):
                        code, summary = self._run_main(
                            _valid_cgroup(), extra_args=extra_args, overlap=False
                        )
                    self.assertEqual(code, 1)
                    disk_summary = json.loads(summary_path.read_text(encoding="utf-8"))
                    self.assertEqual(disk_summary, summary)
                    self.assertFalse(disk_summary["passed"])
                    self.assertFalse(disk_summary["diagnostic_passed"])
                    self.assertFalse(disk_summary["all_ready"])
                    self.assertFalse(disk_summary["fixture_checks"]["passed"])
                    self.assertEqual(len(disk_summary["jobs"]), 2)
                    failed_jobs = [
                        job for job in disk_summary["jobs"] if job["reason"] == "worker_exception"
                    ]
                    expected_failed = 2 if mode == "all_submit_fail" else 1
                    self.assertEqual(len(failed_jobs), expected_failed)
                    for job in failed_jobs:
                        self.assertEqual(job["status"], "failed")
                        self.assertFalse(job["fixture_check_passed"])
                        self.assertIn("cannot schedule new futures after shutdown", job["error"])


if __name__ == "__main__":
    unittest.main()
