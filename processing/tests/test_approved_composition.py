import base64
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from PIL import Image
from peekaplate_processing.angle_normalization import AngleProvider, CachedAngleProvider
from peekaplate_processing.approved_composition import import_composition
from peekaplate_processing.errors import ExtractionError
from peekaplate_processing.generate_model import prepare
from peekaplate_processing.portion_ingestion import ingest_dish_photo, digest

DISH = '11111111-1111-4111-8111-111111111111'
REVISION = '22222222-2222-4222-8222-222222222222'

class ApprovedCompositionTests(unittest.TestCase):
    def setUp(self):
        depth = patch('peekaplate_processing.portion_depth.estimate_relief', return_value={
            'model': 'depth-anything-v2-small',
            'model_sha256': 'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c',
            'grid_size': 33, 'samples': [i % 256 for i in range(1089)]})
        depth.start()
        self.addCleanup(depth.stop)
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.photo = self.root / 'photo.png'
        with Image.new('RGBA', (256, 256)) as image:
            image.paste((180, 60, 20, 255), (50, 50, 200, 190))
            image.save(self.photo)
        provider = Mock()
        with Image.open(self.photo) as source, io.BytesIO() as output:
            with source.rotate(12, Image.Resampling.BICUBIC) as normalized:
                normalized.save(output, format='PNG')
            provider.normalize.return_value = output.getvalue()
        directory, record = ingest_dish_photo(input_path=self.photo, dish_id=DISH,
            revision_id=REVISION, output_root=self.root / 'assets', capture_evidence='Synthetic fixture',
            normalize_angle=True, angle_provider=provider)
        portion = record['portion']
        self.export = {'venueId': DISH, 'dishId': DISH, 'dishRevisionId': REVISION,
            'publicationEligible': False, 'portion': portion,
            'layers': [{'name': layer['url'].rsplit('/', 1)[-1], 'sha256': layer['sha256'],
                'size_bytes': layer['size_bytes'], 'base64': base64.b64encode((directory / layer['url'].rsplit('/', 1)[-1]).read_bytes()).decode()}
                for layer in portion['layers']],
            'approval': {'schema_version': 1, 'status': 'approved', 'source_sha256': digest(self.photo.read_bytes()),
                'portion_sha256': digest(json.dumps(portion, separators=(',', ':')).encode()),
                'approved_by': DISH, 'approved_at': '2026-11-29T20:00:00Z'}}
        self.path = self.root / 'export.json'

    def run_import(self):
        self.path.write_text(json.dumps(self.export))
        return import_composition(self.path, self.photo, self.root / 'reviews')

    def test_approved_composition_is_actual_model_input(self):
        directory, manifest = self.run_import()
        job = prepare(directory, self.root / 'job', 'approved_composition')
        self.assertEqual(job['source']['sha256'], manifest['composition_approval']['sha256'])
        self.assertEqual(job['source']['approved_portion_sha256'], self.export['approval']['portion_sha256'])
        self.assertEqual((directory / 'composition.png').read_bytes(), (self.root / 'job' / 'source.png').read_bytes())
        self.assertFalse(job['publication']['eligible'])
        self.assertIsNone(job['task_id'])

    def test_valid_original_above_model_input_limit_can_be_verified(self):
        original = self.photo.read_bytes() + b'\0' * 10_000_001
        self.photo.write_bytes(original)
        original_hash = digest(original)
        self.export['portion']['composition']['source_sha256'] = original_hash
        self.export['approval']['source_sha256'] = original_hash
        self.export['approval']['portion_sha256'] = digest(json.dumps(self.export['portion'], separators=(',', ':')).encode())
        directory, manifest = self.run_import()
        self.assertLess((directory / 'fallback.jpg').stat().st_size, 10_000_000)
        self.assertEqual(manifest['provenance']['source_photo_sha256'], original_hash)

    def test_changed_layers_cannot_inherit_approval(self):
        self.export['portion']['layers'][1]['depth'] = 0.5
        with self.assertRaises(ExtractionError):
            self.run_import()
        self.assertFalse((self.root / 'reviews').exists())

    def test_corrupt_layer_is_rejected_before_model_preparation(self):
        self.export['layers'][1]['base64'] = base64.b64encode(b'corrupt').decode()
        with self.assertRaises(ExtractionError):
            self.run_import()

    def test_http_normalization_reaches_service_with_identified_client(self):
        # The production edge returns 403 for urllib's default user-agent before
        # the authenticated Worker runs. Exercise the actual request boundary.
        from urllib.error import HTTPError
        def serve(request, timeout):
            if request.get_header('User-agent') != 'PeekaPlate-Portion-Angle/1.0':
                raise HTTPError(request.full_url, 403, 'Forbidden', {}, None)
            self.assertEqual(request.get_header('Authorization'), 'Bearer test-token')
            self.assertEqual(request.get_header('Idempotency-key'), 'three-quarter-45-v3-wide:' + 'a' * 64)
            self.assertEqual(request.data, b'source-image')
            self.assertIn('45 degrees above the horizontal tabletop', request.get_header('X-angle-instruction'))
            self.assertIn('do not merely rotate or tilt the original flat photo', request.get_header('X-angle-instruction'))
            response = io.BytesIO(self.photo.read_bytes())
            response.status = 200
            return response
        with patch('peekaplate_processing.angle_normalization.build_opener') as opener:
            opener.return_value.open.side_effect = serve
            result = AngleProvider('https://angle.example/normalize', 'test-token').normalize(
                b'source-image', 'a' * 64)
        self.assertEqual(result, self.photo.read_bytes())

    def test_cached_normalization_does_not_repeat_provider_submission(self):
        provider = Mock()
        provider.normalize.return_value = self.photo.read_bytes()
        cached = CachedAngleProvider(provider, self.root / 'cache')
        key = 'a' * 64
        self.assertEqual(cached.normalize(b'photo', key), cached.normalize(b'photo', key))
        provider.normalize.assert_called_once()

    def test_owner_confirmed_original_composes_without_provider(self):
        provider = Mock()
        _, record = ingest_dish_photo(input_path=self.photo, dish_id=DISH, revision_id=REVISION,
            output_root=self.root / 'owner-original', capture_evidence='Original camera angle confirmed',
            normalize_angle=True, angle_provider=provider, use_original_angle=True)
        manifest = record['portion']
        self.assertEqual(manifest['composition']['normalization'], 'original')
        self.assertEqual(manifest['composition']['reference_sha256'], digest(self.photo.read_bytes()))
        self.assertEqual(len(manifest['layers']), 2)
        provider.normalize.assert_not_called()

    def test_unchanged_provider_result_explicitly_falls_back(self):
        provider = Mock()
        provider.normalize.return_value = self.photo.read_bytes()
        _, record = ingest_dish_photo(input_path=self.photo, dish_id=DISH, revision_id=REVISION,
            output_root=self.root / 'unchanged', capture_evidence='Unchanged provider output',
            normalize_angle=True, angle_provider=provider)
        self.assertIsNone(record['portion'])
        self.assertEqual(record['status'], 'fallback_retained')

    def test_ambiguous_submission_is_not_automatically_retried(self):
        provider = Mock()
        provider.normalize.side_effect = ExtractionError('unavailable')
        cached = CachedAngleProvider(provider, self.root / 'cache')
        for _ in range(2):
            with self.assertRaises(ExtractionError):
                cached.normalize(b'photo', 'a' * 64)
        provider.normalize.assert_called_once()
