import base64
import json
import hashlib
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
from PIL import Image
from peekaplate_processing.model_service import Settings, create_app

DISH = '11111111-1111-4111-8111-111111111111'
REV = '22222222-2222-4222-8222-222222222222'

class PortionServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.client = TestClient(create_app(Settings('x' * 48, DISH, Path(self.temp.name))))
        self.path = f'/v1/portion-uploads/{DISH}/{REV}'
        self.headers = {'Authorization': 'Bearer ' + 'x' * 48}

    def tearDown(self):
        self.temp.cleanup()

    def test_upload_is_private_and_rejects_invalid_photos(self):
        self.assertEqual(self.client.post(self.path, content=b'photo').status_code, 401)
        self.assertEqual(self.client.post(self.path, content=b'invalid', headers=self.headers).status_code, 422)
        self.assertEqual(self.client.post(self.path, content=b'x' * 12_000_001, headers=self.headers).status_code, 413)

    def test_composition_upload_without_provider_reports_explicit_fallback(self):
        data = io.BytesIO()
        with Image.new('RGBA', (80, 60)) as image:
            image.paste((120, 80, 40, 255), (20, 15, 60, 45))
            image.save(data, format='PNG')
        with patch('peekaplate_processing.angle_normalization.configured_provider', return_value=None):
            result = self.client.post(self.path, headers={**self.headers, 'X-Portion-Composition': '1'},
                json={'source': base64.b64encode(data.getvalue()).decode()}).json()
        self.assertEqual(result['reason'], 'angle_normalization_unavailable')
        self.assertIsNone(result['portion'])
        self.assertFalse(result['publication_eligible'])

    def test_uploaded_opaque_photo_returns_matching_review_portion(self):
        photo, mask = io.BytesIO(), io.BytesIO()
        with Image.new('RGB', (80, 60), 'orange') as image:
            image.save(photo, format='JPEG')
        with Image.new('L', (80, 60), 0) as image:
            image.paste(255, (20, 15, 60, 45))
            image.save(mask, format='PNG')
        calibration = {'shape': 'rectangular', 'width_mm': 280, 'depth_mm': 220, 'source_sha256': hashlib.sha256(photo.getvalue()).hexdigest(), 'source_width_px': 80, 'source_height_px': 60, 'boundary': {'x': 0.2, 'y': 0.2, 'width': 0.6, 'height': 0.6}, 'confirmed': True}
        with patch('peekaplate_processing.cutout.automatic_mask', return_value=(mask.getvalue(), {'model': 'test'})):
            response = self.client.post(self.path, content=photo.getvalue(), headers={**self.headers, 'X-Plate-Calibration': json.dumps(calibration)})
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual(result['status'], 'ready')
        self.assertEqual(result['portion']['dish_id'], DISH)
        self.assertEqual(result['portion']['dish_revision_id'], REV)
        self.assertEqual(len(result['layers']), 2)
        self.assertEqual(result['portion']['physical_size']['plate']['width_mm'], 280)
        self.assertFalse(result['publication_eligible'])
        self.assertNotIn(str(self.temp.name), response.text)

    def test_failed_model_returns_fallback_without_losing_photo(self):
        from peekaplate_processing.errors import ExtractionError
        photo = io.BytesIO()
        with Image.new('RGB', (80, 60), 'orange') as image:
            image.save(photo, format='JPEG')
        with patch('peekaplate_processing.cutout.automatic_mask', side_effect=ExtractionError('unavailable')):
            response = self.client.post(self.path, content=photo.getvalue(), headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['status'], 'fallback_retained')
        self.assertEqual(response.json()['layers'], {})
        self.assertEqual(next(Path(self.temp.name).rglob('photo.jpg')).read_bytes(), photo.getvalue())

    def test_portion_upload_service_pins_captured_photos_to_u2netp_in_eval_env(self):
        from types import SimpleNamespace

        photo = io.BytesIO()
        with Image.new('RGB', (80, 60), 'orange') as image:
            image.save(photo, format='JPEG')

        models_dir = Path(self.temp.name) / 'models'
        models_dir.mkdir()
        ckpt = models_dir / 'isnet-general-use.onnx'
        ckpt.write_bytes(b'verified-isnet-ckpt')
        ckpt_sha = hashlib.sha256(b'verified-isnet-ckpt').hexdigest()
        commands = []

        def fake_worker(command, **kwargs):
            commands.append(list(command))
            root = Path(command[-1])
            mask = Image.new('L', (80, 60), 0)
            mask.paste(255, (20, 15, 60, 45))
            mask.save(root / 'mask.png')
            (root / 'model.json').write_text(json.dumps({
                'engine': 'rembg-2.0.67',
                'model': command[command.index('--model') + 1],
            }))
            return SimpleNamespace(returncode=0)

        eval_env = {
            'EXTRACTION_ENVIRONMENT': 'evaluation',
            'PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT': '1',
            'PEEKAP_DISH_CUTOUT_MODEL': 'isnet-general-use',
            'U2NET_HOME': str(models_dir),
        }
        with patch.dict('os.environ', eval_env, clear=True), \
                patch('peekaplate_processing.cutout.DISH_MODEL_SHA256', ckpt_sha), \
                patch('peekaplate_processing.cutout.subprocess.run', side_effect=fake_worker):
            response = self.client.post(self.path, content=photo.getvalue(), headers=self.headers)

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['status'], 'ready')
        self.assertEqual(len(commands), 1)
        self.assertEqual(commands[0][commands[0].index('--model') + 1], 'u2netp')
        self.assertNotIn('--refine', commands[0])
