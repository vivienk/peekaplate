"""Owner retries of the angle step: distinct reasons, and no stale local lock (A1/A3)."""
import io
import json
import socket
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.error import HTTPError, URLError

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from PIL import Image

from peekaplate_processing.angle_normalization import AngleProvider, AngleUnavailable, CachedAngleProvider
from peekaplate_processing.errors import ExtractionError
from peekaplate_processing.portion_ingestion import ingest_dish_photo
from peekaplate_processing.portion_service import PROCESSING_SLOTS, register_portion_routes

DISH = '11111111-1111-4111-8111-111111111111'
REV = '22222222-2222-4222-8222-222222222222'
KEY = 'a' * 64


def gateway_error(status, body):
    return HTTPError('https://angle.example/normalize', status, 'error', {}, io.BytesIO(json.dumps(body).encode()))


class AngleProviderReasonTests(unittest.TestCase):
    def failure(self, side_effect):
        with patch('peekaplate_processing.angle_normalization.build_opener') as opener:
            opener.return_value.open.side_effect = side_effect
            with self.assertRaises(AngleUnavailable) as raised:
                AngleProvider('https://angle.example/normalize', 'token').normalize(b'photo', KEY)
        return raised.exception

    def test_daily_limit_and_locked_attempt_are_distinct_definite_reasons(self):
        budget = self.failure(gateway_error(429, {'error': 'angle_budget_exhausted'}))
        self.assertEqual((budget.reason, budget.definite), ('angle_budget_exhausted', True))
        capped = self.failure(gateway_error(429, {'error': 'angle_retry_limit'}))
        self.assertEqual((capped.reason, capped.definite), ('angle_retry_limit', True))
        locked = self.failure(gateway_error(409, {'error': 'angle_attempt_unavailable'}))
        self.assertEqual((locked.reason, locked.definite), ('angle_attempt_unavailable', True))
        provider = self.failure(gateway_error(502, {'error': 'PRIVATE upstream detail'}))
        self.assertEqual((provider.reason, provider.definite), ('angle_normalization_unavailable', True))
        self.assertNotIn('PRIVATE', str(provider))

    def test_only_unsent_network_errors_are_definite(self):
        refused = self.failure(URLError(ConnectionRefusedError()))
        self.assertTrue(refused.definite)
        unresolved = self.failure(URLError(socket.gaierror()))
        self.assertTrue(unresolved.definite)
        timed_out = self.failure(URLError(TimeoutError()))
        self.assertFalse(timed_out.definite)
        reset = self.failure(ConnectionResetError())
        self.assertFalse(reset.definite)


class CachedAngleRetryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def test_concurrent_angle_requests_wait_and_reuse_one_result(self):
        started, release = threading.Event(), threading.Event()

        def generate(*_):
            started.set()
            self.assertTrue(release.wait(5))
            return b'reference'

        provider = Mock()
        provider.normalize.side_effect = generate
        cached = CachedAngleProvider(provider, self.root)
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(cached.normalize, b'photo', KEY)
            try:
                self.assertTrue(started.wait(5))
                second = pool.submit(cached.normalize, b'photo', KEY)
                with self.assertRaises(TimeoutError):
                    second.result(timeout=0.1)
            finally:
                release.set()
            self.assertEqual(first.result(timeout=5), b'reference')
            self.assertEqual(second.result(timeout=5), b'reference')
        provider.normalize.assert_called_once()

    def test_definite_failure_clears_the_local_marker_so_a_retry_reaches_the_gateway(self):
        provider = Mock()
        provider.normalize.side_effect = [AngleUnavailable(definite=True), b'reference']
        cached = CachedAngleProvider(provider, self.root)
        with self.assertRaises(AngleUnavailable):
            cached.normalize(b'photo', KEY)
        self.assertFalse((self.root / KEY / 'attempt.json').exists())
        self.assertEqual(cached.normalize(b'photo', KEY), b'reference')
        self.assertEqual(cached.normalize(b'photo', KEY), b'reference')
        self.assertEqual(provider.normalize.call_count, 2)

    def test_ambiguous_failure_stays_locked_with_an_explicit_reason(self):
        provider = Mock()
        provider.normalize.side_effect = AngleUnavailable(definite=False)
        cached = CachedAngleProvider(provider, self.root)
        with self.assertRaises(AngleUnavailable):
            cached.normalize(b'photo', KEY)
        with self.assertRaises(AngleUnavailable) as locked:
            cached.normalize(b'photo', KEY)
        self.assertEqual(locked.exception.reason, 'angle_attempt_unavailable')
        provider.normalize.assert_called_once()


class IngestionReasonTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.photo = self.root / 'photo.png'
        with Image.new('RGBA', (80, 60)) as image:
            image.paste((120, 80, 40, 255), (20, 15, 60, 45))
            image.save(self.photo)

    def tearDown(self):
        self.temp.cleanup()

    def ingest(self, error):
        provider = Mock()
        provider.normalize.side_effect = error
        _, record = ingest_dish_photo(input_path=self.photo, dish_id=DISH, revision_id=REV,
            output_root=self.root / 'out', capture_evidence='Owner photo', normalize_angle=True,
            angle_provider=provider)
        return record

    def test_budget_exhaustion_surfaces_as_its_own_reason(self):
        record = self.ingest(AngleUnavailable('angle_budget_exhausted', definite=True))
        self.assertEqual((record['status'], record['reason']), ('fallback_retained', 'angle_budget_exhausted'))
        locked = self.ingest(AngleUnavailable('angle_attempt_unavailable'))
        self.assertEqual(locked['reason'], 'angle_attempt_unavailable')
        generic = self.ingest(ExtractionError('Angle normalization unavailable'))
        self.assertEqual(generic['reason'], 'angle_normalization_unavailable')
        self.assertNotIn('normalization_reason', generic['provenance'])


class ProcessingSlotTests(unittest.TestCase):
    def test_two_jobs_run_concurrently_and_a_third_is_told_the_service_is_busy(self):
        self.assertEqual(PROCESSING_SLOTS, 2)
        started, release = threading.Semaphore(0), threading.Event()

        def processor(**_):
            started.release()
            release.wait(10)
            raise ExtractionError('synthetic')

        app = FastAPI()
        with tempfile.TemporaryDirectory() as root:
            register_portion_routes(app, authorized=lambda _: True, root=Path(root), processor=processor,
                reply=lambda body, status=200: JSONResponse(body, status_code=status))
            client = TestClient(app)
            path = f'/v1/portion-uploads/{DISH}/{REV}'
            results = []
            workers = [threading.Thread(target=lambda: results.append(client.post(path, content=b'photo').status_code))
                       for _ in range(2)]
            for worker in workers:
                worker.start()
            self.assertTrue(started.acquire(timeout=10) and started.acquire(timeout=10))
            self.assertEqual(client.post(path, content=b'photo').status_code, 429)
            release.set()
            for worker in workers:
                worker.join(10)
        self.assertEqual(sorted(results), [422, 422])


if __name__ == '__main__':
    unittest.main()
