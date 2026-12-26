import io
import json
import tempfile
import unittest
from unittest.mock import Mock, patch
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

import numpy as np
from PIL import Image, ImageDraw

from peekaplate_processing.cutout import refine_dish_mask
from peekaplate_processing.errors import ExtractionError
from peekaplate_processing.portion_ingestion import digest, ingest_dish_photo, main
from peekaplate_processing.prepare_assets import main as prepare_photo

DISH = UUID('11111111-1111-4111-8111-111111111111')
REVISION = UUID('22222222-2222-4222-8222-222222222222')


class PortionIngestionTests(unittest.TestCase):
    def setUp(self):
        self.depth = patch('peekaplate_processing.portion_depth.estimate_relief', return_value={
            'model': 'depth-anything-v2-small',
            'model_sha256': 'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c',
            'grid_size': 33, 'samples': [i % 256 for i in range(1089)]})
        self.depth.start()
        self.addCleanup(self.depth.stop)
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.source = self.root / 'dish.webp'
        with Image.new('RGBA', (80, 60), (0, 0, 0, 0)) as photo:
            for x in range(20, 60):
                for y in range(15, 45):
                    photo.putpixel((x, y), (120, 80, 40, 255))
            photo.save(self.source, format='WEBP', lossless=True)

    def tearDown(self):
        self.temp.cleanup()

    def ingest(self, **kwargs):
        return ingest_dish_photo(input_path=self.source, dish_id=DISH, revision_id=kwargs.pop('revision_id', REVISION),
            output_root=self.root / 'output', capture_evidence='Synthetic test photo', **kwargs)

    def test_transparent_source_is_automatic_exact_and_review_only(self):
        directory, result = self.ingest(expected_sha256=digest(self.source.read_bytes()))
        self.assertEqual(result['status'], 'ready')
        self.assertEqual((directory / 'dish.webp').read_bytes(), self.source.read_bytes())
        self.assertEqual(result['portion']['dish_id'], str(DISH))
        self.assertEqual(result['portion']['dish_revision_id'], str(REVISION))
        self.assertEqual(result['review']['status'], 'needs_review')
        self.assertFalse(result['publication']['eligible'])
        for layer in result['portion']['layers']:
            raw = (directory / layer['url'].rsplit('/', 1)[-1]).read_bytes()
            self.assertEqual(digest(raw), layer['sha256'])
            self.assertEqual(len(raw), layer['size_bytes'])

    def test_normalization_unavailable_is_not_cutout_success(self):
        _, result = self.ingest(normalize_angle=True)
        self.assertEqual(result['status'], 'fallback_retained')
        self.assertEqual(result['reason'], 'angle_normalization_unavailable')
        self.assertIsNone(result['portion'])

    def test_manual_and_generated_references_use_same_composition(self):
        reference = self.root / 'reference.png'
        with Image.open(self.source) as photo:
            altered = photo.transpose(Image.Transpose.ROTATE_90)
            try:
                altered.save(reference)
            finally:
                altered.close()
        provider = Mock()
        provider.normalize.return_value = reference.read_bytes()
        _, generated = self.ingest(normalize_angle=True, angle_provider=provider)
        _, manual = self.ingest(normalize_angle=True, reference_path=reference, reference_photo_id=DISH)
        self.assertEqual(generated['status'], 'ready')
        self.assertEqual(manual['status'], 'ready')
        self.assertEqual(generated['portion']['layers'][0]['sha256'], manual['portion']['layers'][0]['sha256'])
        self.assertEqual(generated['portion']['layers'][1]['sha256'], manual['portion']['layers'][1]['sha256'])
        self.assertEqual(generated['portion']['composition']['normalization'], 'generated')
        self.assertEqual(manual['portion']['composition']['normalization'], 'manual')
        self.assertEqual(generated['portion']['composition']['reference_sha256'], digest(reference.read_bytes()))
        self.assertNotEqual(generated['asset_id'], manual['asset_id'])
        self.assertNotIn('physical_size', generated['portion'])
        self.assertEqual(generated['portion']['layers'][1]['relief'], manual['portion']['layers'][1]['relief'])
        self.assertEqual(len(generated['portion']['layers'][1]['relief']['samples']), 1089)

    def test_composition_rejects_each_clipped_edge_and_keeps_original(self):
        reference = self.root / 'clipped.png'
        for box in [(0, 15, 60, 45), (20, 0, 60, 45), (20, 15, 80, 45), (20, 15, 60, 60)]:
            with self.subTest(box=box):
                with Image.new('RGBA', (80, 60), (0, 0, 0, 0)) as photo:
                    for x in range(box[0], box[2]):
                        for y in range(box[1], box[3]):
                            photo.putpixel((x, y), (120, 80, 40, 255))
                    photo.save(reference)
                directory, result = self.ingest(normalize_angle=True, reference_path=reference)
                self.assertEqual(result['status'], 'fallback_retained')
                self.assertEqual(result['reason'], 'composition_subject_clipped')
                self.assertIsNone(result['portion'])
                self.assertEqual((directory / result['fallback']).read_bytes(), self.source.read_bytes())

    def test_faint_edge_halo_does_not_reject_complete_subject(self):
        reference = self.root / 'halo.png'
        with Image.open(self.source) as photo:
            photo.putpixel((0, 25), (120, 80, 40, 31))
            photo.save(reference)
        _, result = self.ingest(normalize_angle=True, reference_path=reference)
        self.assertEqual(result['status'], 'ready')

    def test_studio_napkin_repaired_composition_succeeds_cleanly(self):
        photo = Image.new('RGB', (320, 240), (218, 218, 218))
        draw = ImageDraw.Draw(photo)
        draw.rectangle((222, 109, 319, 131), fill=(252, 252, 252))
        draw.ellipse((150 - 82, 120 - 76, 150 + 82, 120 + 76), fill=(252, 252, 252))
        draw.ellipse((110, 82, 190, 158), fill=(165, 75, 45))
        photo.save(self.source, format='PNG')

        raw = Image.new('L', (320, 240), 0)
        ImageDraw.Draw(raw).ellipse((150 - 82, 120 - 76, 150 + 82, 120 + 76), fill=255)
        refined = Image.fromarray(refine_dish_mask(np.asarray(photo), np.asarray(raw)), mode='L')
        mask_buf = io.BytesIO()
        refined.save(mask_buf, format='PNG')
        photo.close()
        raw.close()
        refined.close()

        with patch(
            'peekaplate_processing.cutout.automatic_mask',
            return_value=(mask_buf.getvalue(), {'model': 'isnet-general-use'}),
        ):
            _, result = self.ingest(normalize_angle=True, use_original_angle=True)
        self.assertEqual(result['status'], 'ready')
        self.assertIsNotNone(result['portion'])

    def test_genuine_source_clipping_after_refinement_still_fails_closed(self):
        photo = Image.new('RGB', (320, 240), (218, 218, 218))
        draw = ImageDraw.Draw(photo)
        draw.ellipse((80, 120, 240, 260), fill=(252, 252, 252))
        draw.ellipse((115, 145, 205, 225), fill=(165, 75, 45))
        photo.save(self.source, format='PNG')

        raw = Image.new('L', (320, 240), 0)
        ImageDraw.Draw(raw).ellipse((80, 120, 240, 260), fill=255)
        refined = Image.fromarray(refine_dish_mask(np.asarray(photo), np.asarray(raw)), mode='L')
        mask_buf = io.BytesIO()
        refined.save(mask_buf, format='PNG')
        photo.close()
        raw.close()
        refined.close()

        with patch(
            'peekaplate_processing.cutout.automatic_mask',
            return_value=(mask_buf.getvalue(), {'model': 'isnet-general-use'}),
        ):
            directory, result = self.ingest(normalize_angle=True, use_original_angle=True)
        self.assertEqual(result['status'], 'fallback_retained')
        self.assertEqual(result['reason'], 'composition_subject_clipped')
        self.assertIsNone(result['portion'])
        self.assertEqual((directory / result['fallback']).read_bytes(), self.source.read_bytes())

    def test_clipped_white_plate_soft_rim_after_refinement_fails_closed(self):
        photo = Image.new('RGB', (320, 240), (218, 218, 218))
        draw = ImageDraw.Draw(photo)
        draw.ellipse((80, 120, 240, 260), fill=(252, 252, 252))
        draw.ellipse((95, 130, 225, 228), fill=(165, 75, 45))
        photo.save(self.source, format='PNG')

        raw = Image.new('L', (320, 240), 0)
        rdraw = ImageDraw.Draw(raw)
        rdraw.ellipse((80, 120, 240, 260), fill=96)
        rdraw.ellipse((95, 130, 225, 228), fill=255)
        refined = Image.fromarray(refine_dish_mask(np.asarray(photo), np.asarray(raw)), mode='L')
        mask_buf = io.BytesIO()
        refined.save(mask_buf, format='PNG')
        photo.close()
        raw.close()
        refined.close()

        with patch(
            'peekaplate_processing.cutout.automatic_mask',
            return_value=(mask_buf.getvalue(), {'model': 'isnet-general-use'}),
        ):
            directory, result = self.ingest(normalize_angle=True, use_original_angle=True)
        self.assertEqual(result['status'], 'fallback_retained')
        self.assertEqual(result['reason'], 'composition_subject_clipped')
        self.assertIsNone(result['portion'])
        self.assertEqual((directory / result['fallback']).read_bytes(), self.source.read_bytes())

    def test_lanczos_upscaled_soft_bottom_clipping_fails_closed(self):
        with Image.new('RGB', (2048, 1536), (218, 218, 218)) as photo:
            photo.save(self.source, format='PNG')

        def fake_run(command, **kwargs):
            root = Path(command[-1])
            arr = np.zeros((768, 1024), dtype=np.uint8)
            arr[200:767, 200:800] = 255
            arr[767, 200:800] = 48
            seed = Image.fromarray(arr, mode='L')
            seed.save(root / 'seed_mask.png')
            seed.save(root / 'mask.png')
            (root / 'model.json').write_text(
                json.dumps({'model': 'isnet-general-use', 'refinement': 'isnet-hybrid-v1'})
            )
            return SimpleNamespace(returncode=0)

        ckpt = self.root / 'isnet-general-use.onnx'
        ckpt.write_bytes(b'ok')
        with patch.dict('os.environ', {'PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT': '1', 'EXTRACTION_ENVIRONMENT': 'evaluation', 'U2NET_HOME': str(self.root)}, clear=True), \
                patch('peekaplate_processing.cutout.DISH_MODEL_SHA256', digest(b'ok')), \
                patch('peekaplate_processing.cutout.subprocess.run', side_effect=fake_run):
            directory, result = self.ingest(normalize_angle=True, use_original_angle=True, allow_eval_isnet=True)
        self.assertEqual(result['status'], 'fallback_retained')
        self.assertEqual(result['reason'], 'composition_subject_clipped')
        self.assertIsNone(result['portion'])
        self.assertEqual((directory / result['fallback']).read_bytes(), self.source.read_bytes())

    def test_lanczos_overshoot_on_both_masks_does_not_trigger_false_subject_clipped(self):
        with Image.new('RGB', (320, 240), (218, 218, 218)) as photo:
            photo.save(self.source, format='PNG')

        def fake_run(command, **kwargs):
            root = Path(command[-1])
            base_small = Image.new('L', (80, 60), 0)
            base_small.paste(255, (15, 10, 78, 50))
            base_small.paste(0, (78, 10, 79, 50))
            base_small.paste(31, (79, 10, 80, 50))
            base_small.save(root / 'seed_mask.png')
            base_small.save(root / 'mask.png')
            (root / 'model.json').write_text(
                json.dumps({'model': 'isnet-general-use', 'refinement': 'isnet-hybrid-v1'})
            )
            return SimpleNamespace(returncode=0)

        ckpt = self.root / 'isnet-general-use.onnx'
        ckpt.write_bytes(b'ok')
        with patch.dict('os.environ', {'PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT': '1', 'EXTRACTION_ENVIRONMENT': 'evaluation', 'U2NET_HOME': str(self.root)}, clear=True), \
                patch('peekaplate_processing.cutout.DISH_MODEL_SHA256', digest(b'ok')), \
                patch('peekaplate_processing.cutout.subprocess.run', side_effect=fake_run):
            _, result = self.ingest(normalize_angle=True, use_original_angle=True, allow_eval_isnet=True)
        self.assertEqual(result['status'], 'ready')
        self.assertIsNone(result['reason'])
        self.assertIsNotNone(result['portion'])

    def test_angle_standard_identity_is_stable_and_separate_from_legacy(self):
        provider = Mock()
        # An unchanged response fails safely after request identity is captured.
        source = self.source.read_bytes()
        provider.normalize.return_value = source
        self.ingest(normalize_angle=True, angle_provider=provider)
        self.ingest(normalize_angle=True, angle_provider=provider)
        first, second = [call.args[1] for call in provider.normalize.call_args_list]
        legacy = digest(f'{DISH}/{REVISION}/{digest(source)}'.encode())
        self.assertEqual(first, second)
        self.assertNotEqual(first, legacy)
        prior = digest(f'three-quarter-35-v2-wide/{DISH}/{REVISION}/{digest(source)}'.encode())
        expected = digest(f'three-quarter-45-v3-wide/{DISH}/{REVISION}/{digest(source)}'.encode())
        self.assertNotEqual(first, prior)
        self.assertEqual(first, expected)

    def test_missing_depth_retains_original_instead_of_reporting_cutout_success(self):
        with patch('peekaplate_processing.portion_depth.estimate_relief', side_effect=ExtractionError('unavailable')):
            _, result = self.ingest(normalize_angle=True, use_original_angle=True)
        self.assertEqual(result['status'], 'fallback_retained')
        self.assertEqual(result['reason'], 'depth_estimation_unavailable')
        self.assertIsNone(result['portion'])

    def test_unchanged_provider_reference_retains_original_fallback(self):
        provider = Mock()
        provider.normalize.return_value = self.source.read_bytes()
        directory, result = self.ingest(normalize_angle=True, angle_provider=provider)
        self.assertEqual(result['status'], 'fallback_retained')
        self.assertEqual(result['reason'], 'angle_normalization_unavailable')
        self.assertIsNone(result['portion'])
        self.assertEqual((directory / result['fallback']).read_bytes(), self.source.read_bytes())

    def test_retry_reuses_verified_output_and_tampering_fails(self):
        directory, first = self.ingest()
        self.assertEqual(self.ingest(), (directory, first))
        (directory / 'dish.webp').write_bytes(b'changed')
        with self.assertRaises(ExtractionError):
            self.ingest()

    def test_new_revision_and_new_photo_have_distinct_artifacts(self):
        _, first = self.ingest()
        _, second = self.ingest(revision_id=DISH)
        self.assertNotEqual(first['asset_id'], second['asset_id'])
        with Image.open(self.source) as photo:
            altered = photo.copy()
        altered.putpixel((25, 25), (250, 0, 0, 255))
        altered.save(self.source, format='WEBP', lossless=True)
        altered.close()
        _, third = self.ingest()
        self.assertNotEqual(first['asset_id'], third['asset_id'])

    def calibration(self):
        return {'shape': 'round', 'width_mm': 280, 'depth_mm': 280,
            'source_sha256': digest(self.source.read_bytes()), 'source_width_px': 80, 'source_height_px': 60,
            'boundary': {'x': 0.3, 'y': 0.3, 'width': 0.4, 'height': 0.4}, 'confirmed': True}

    def test_plate_boundary_not_foreground_defines_size(self):
        _, baseline = self.ingest(serving_width_mm=280)
        self.assertNotIn('physical_size', baseline['portion'])
        plate = self.calibration()
        directory, measured = self.ingest(plate_calibration=plate)
        self.assertNotEqual(baseline['asset_id'], measured['asset_id'])
        self.assertEqual(measured['portion']['physical_size']['plate'], plate)
        self.assertEqual(measured['portion']['physical_size']['foreground_sha256'], digest((directory / 'dish.webp').read_bytes()))
        self.assertEqual(measured['portion']['physical_size']['validation_status'], 'pending')
        for change in ({'source_sha256': 'a' * 64}, {'source_width_px': 100}, {'confirmed': False}, {'width_mm': True}, {'depth_mm': 300}, {'boundary': {'x': 0.8, 'y': 0, 'width': 0.5, 'height': 1}}):
            with self.assertRaises(ExtractionError):
                self.ingest(plate_calibration={**plate, **change})
        for invalid in (0, 1001, True, 28.5):
            with self.assertRaises(ExtractionError):
                self.ingest(serving_width_mm=invalid)

    def test_hash_conflict_writes_nothing(self):
        with self.assertRaises(ExtractionError):
            self.ingest(expected_sha256='0' * 64)
        self.assertFalse((self.root / 'output').exists())

    @patch('peekaplate_processing.cutout.automatic_mask', side_effect=ExtractionError('Unavailable'))
    def test_opaque_photo_retains_fallback_when_model_fails(self, _model):
        with Image.new('RGB', (80, 60), 'orange') as photo:
            photo.save(self.source, format='WEBP')
        directory, result = self.ingest()
        self.assertEqual(result['status'], 'fallback_retained')
        self.assertEqual(result['reason'], 'automatic_cutout_unavailable')
        self.assertIsNone(result['portion'])
        self.assertEqual((directory / result['fallback']).read_bytes(), self.source.read_bytes())
        mask = self.root / 'mask.png'
        with Image.new('L', (80, 60), 0) as image:
            image.paste(255, (20, 15, 60, 45))
            image.save(mask)
        directory, masked = self.ingest(mask_path=mask)
        self.assertEqual(masked['status'], 'ready')
        with Image.open(directory / 'dish.webp') as image:
            self.assertEqual(image.getchannel('A').getextrema(), (0, 255))

    def test_opaque_photo_automatically_segments_and_records_model(self):
        with Image.new('RGB', (80, 60), 'orange') as photo:
            photo.save(self.source, format='WEBP', lossless=True)
        mask_data = io.BytesIO()
        with Image.new('L', (80, 60), 0) as mask:
            mask.paste(255, (20, 15, 60, 45))
            mask.save(mask_data, format='PNG')
        metadata = {'engine': 'test', 'model_sha256': 'a' * 64}
        with patch('peekaplate_processing.cutout.automatic_mask', return_value=(mask_data.getvalue(), metadata)) as model:
            directory, result = self.ingest()
        model.assert_called_once()
        self.assertEqual(result['status'], 'ready')
        self.assertEqual(result['provenance']['segmentation'], metadata)
        self.assertEqual(result['provenance']['mask_sha256'], digest(mask_data.getvalue()))
        with Image.open(directory / 'dish.webp') as cutout:
            self.assertEqual(cutout.getchannel('A').getextrema(), (0, 255))
        self.assertEqual((directory / result['fallback']).read_bytes(), self.source.read_bytes())

    def test_fully_opaque_alpha_channel_also_runs_segmentation(self):
        with Image.new('RGBA', (80, 60), 'orange') as photo:
            photo.save(self.source, format='PNG')
        with patch('peekaplate_processing.cutout.automatic_mask', side_effect=ExtractionError('Unavailable')) as model:
            _, result = self.ingest()
        model.assert_called_once()
        self.assertEqual(result['reason'], 'automatic_cutout_unavailable')

    def test_mask_size_mismatch_and_budget_keep_photo(self):
        mask = self.root / 'mask.png'
        with Image.new('L', (2, 2), 0) as image:
            image.save(mask)
        _, result = self.ingest(mask_path=mask)
        self.assertEqual(result['reason'], 'invalid_mask')
        _, result = self.ingest(budget_bytes=1)
        self.assertEqual(result['reason'], 'delivery_budget_exceeded')
        self.assertIsNone(result['portion'])

    def test_corrupt_mask_retains_source_photo(self):
        mask = self.root / 'mask.png'
        mask.write_bytes(b'not an image')
        directory, result = self.ingest(mask_path=mask)
        self.assertEqual(result['reason'], 'invalid_mask')
        self.assertEqual((directory / result['fallback']).read_bytes(), self.source.read_bytes())

    def test_prepare_assets_entrypoint_automatically_ingests_portion(self):
        stdout = io.StringIO()
        with redirect_stdout(stdout):
            code = prepare_photo(['--input', str(self.source), '--dish-id', str(DISH),
                '--revision-id', str(REVISION), '--capture-evidence', 'Synthetic test photo',
                '--output-root', str(self.root / 'assets')])
        self.assertEqual(code, 0)
        result = json.loads(stdout.getvalue())
        self.assertEqual(result['portion']['status'], 'ready')
        record = json.loads(Path(result['portion']['manifest']).read_text())
        self.assertEqual(record['portion']['dish_id'], str(DISH))
        self.assertFalse(record['publication']['eligible'])

    def test_direct_cli_preserves_and_validates_owner_width(self):
        arguments = ['--input', str(self.source), '--dish-id', str(DISH),
            '--revision-id', str(REVISION), '--capture-evidence', 'Synthetic photo',
            '--output-root', str(self.root / 'cli-width')]
        stdout = io.StringIO()
        with redirect_stdout(stdout):
            code = main([*arguments, '--serving-width-mm', '280'])
        self.assertEqual(code, 0)
        record = json.loads(stdout.getvalue())
        self.assertNotIn('physical_size', record['portion'])
        calibration = self.root / 'plate.json'
        calibration.write_text(json.dumps(self.calibration()))
        stdout = io.StringIO()
        with redirect_stdout(stdout):
            self.assertEqual(main([*arguments, '--plate-calibration', str(calibration)]), 0)
        self.assertEqual(json.loads(stdout.getvalue())['portion']['physical_size']['plate'], self.calibration())
        self.assertEqual(record['provenance']['serving_width_mm'], 280)
        with redirect_stdout(io.StringIO()):
            self.assertEqual(main([*arguments, '--serving-width-mm', '1001']), 2)

    def test_batch_rejects_path_outside_source_root(self):
        batch = self.root / 'batch.json'
        batch.write_text(json.dumps({'jobs': [{'source': '../escape.webp'}]}))
        with redirect_stdout(io.StringIO()):
            code = main(['--batch', str(batch), '--source-root', str(self.root), '--output-root', str(self.root / 'out')])
        self.assertEqual(code, 2)
        self.assertFalse((self.root / 'out').exists())

    def test_single_pixel_border_contact_survives_upscale_and_fails_closed(self):
        import numpy as np
        from types import SimpleNamespace
        from peekaplate_processing.cutout import _preserve_border_contact_after_resize

        for border_alpha in (32, 40):
            source_arr = np.zeros((768, 1024), dtype=np.uint8)
            source_arr[200:767, 200:800] = 255
            source_arr[767, 500] = border_alpha
            with Image.fromarray(source_arr, mode='L') as src_mask:
                with src_mask.resize((2048, 1536), Image.Resampling.LANCZOS) as lanczos:
                    restored = _preserve_border_contact_after_resize(src_mask, lanczos, {'bottom'})
                    try:
                        self.assertGreaterEqual(int(np.asarray(restored)[-1, :].max()), border_alpha)
                    finally:
                        restored.close()

            photo_path = self.root / f'single-px-{border_alpha}.png'
            with Image.new('RGB', (2048, 1536), (205, 205, 205)) as photo:
                photo.save(photo_path, format='PNG')

            def fake_worker(command, **kwargs):
                root = Path(command[-1])
                Image.fromarray(source_arr, mode='L').save(root / 'mask.png')
                Image.fromarray(source_arr, mode='L').save(root / 'seed_mask.png')
                (root / 'model.json').write_text(json.dumps({
                    'engine': 'rembg-2.0.67',
                    'model': 'isnet-general-use',
                    'refinement': 'isnet-hybrid-v1',
                }))
                return SimpleNamespace(returncode=0)

            ckpt = self.root / 'isnet-general-use.onnx'
            ckpt.write_bytes(b'ok')
            with patch.dict('os.environ', {'PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT': '1', 'EXTRACTION_ENVIRONMENT': 'evaluation', 'U2NET_HOME': str(self.root)}, clear=True), \
                 patch('peekaplate_processing.cutout.DISH_MODEL_SHA256', digest(b'ok')), \
                 patch('peekaplate_processing.cutout.subprocess.run', side_effect=fake_worker), \
                 patch('peekaplate_processing.portion_depth.estimate_relief', return_value=None):
                _, result = ingest_dish_photo(
                    input_path=photo_path,
                    output_root=self.root / f'out-single-px-{border_alpha}',
                    dish_id=DISH,
                    revision_id=REVISION,
                    capture_evidence='Synthetic single-pixel border clipping',
                    normalize_angle=True,
                    use_original_angle=True,
                    allow_eval_isnet=True,
                )
            self.assertEqual(result['status'], 'fallback_retained')
            self.assertEqual(result['reason'], 'composition_subject_clipped')

    def test_default_production_u2netp_dish_preserves_border_protection(self):
        from peekaplate_processing.cutout import _border_contact_edges, _resize_mask_to_source

        cases = [
            ('overshoot_31', 31, True, True, 'ready', None),
            ('single_32', 32, False, False, 'fallback_retained', 'composition_subject_clipped'),
            ('single_40', 40, False, False, 'fallback_retained', 'composition_subject_clipped'),
            ('wide_48', 48, True, False, 'fallback_retained', 'composition_subject_clipped'),
            ('single_96', 96, False, False, 'fallback_retained', 'composition_subject_clipped'),
        ]
        for label, border_alpha, wide, with_trough, expected_status, expected_reason in cases:
            with self.subTest(case=label):
                source_arr = np.zeros((768, 1024), dtype=np.uint8)
                if with_trough:
                    # Sharp opaque drop to 0 trough at row 766 + alpha=31 at row 767 triggers
                    # raw Lanczos overshoot >= 32 on the bottom edge before clamping.
                    source_arr[200:766, 200:800] = 255
                    source_arr[766, 200:800] = 0
                else:
                    source_arr[200:767, 200:800] = 255
                if wide:
                    source_arr[767, 200:800] = border_alpha
                else:
                    source_arr[767, 500] = border_alpha
                if with_trough:
                    with Image.fromarray(source_arr, mode='L') as src_mask:
                        self.assertEqual(_border_contact_edges(src_mask), set())
                        with _resize_mask_to_source(src_mask, (2048, 1536)) as raw_upscaled:
                            self.assertGreaterEqual(int(np.asarray(raw_upscaled)[-1, :].max()), 32)
                            self.assertIn('bottom', _border_contact_edges(raw_upscaled))
                photo_path = self.root / f'prod-u2netp-{label}.png'
                with Image.new('RGB', (2048, 1536), (205, 205, 205)) as photo:
                    photo.save(photo_path, format='PNG')

                def fake_worker(command, **kwargs):
                    root = Path(command[-1])
                    Image.fromarray(source_arr, mode='L').save(root / 'mask.png')
                    (root / 'model.json').write_text(json.dumps({
                        'engine': 'rembg-2.0.67',
                        'model': 'u2netp',
                        'refinement': 'none',
                    }))
                    return SimpleNamespace(returncode=0)

                with patch.dict('os.environ', {'EXTRACTION_ENVIRONMENT': 'production'}, clear=True), \
                     patch('peekaplate_processing.cutout.subprocess.run', side_effect=fake_worker), \
                     patch('peekaplate_processing.portion_depth.estimate_relief', return_value=None):
                    _, result = ingest_dish_photo(
                        input_path=photo_path,
                        output_root=self.root / f'out-prod-{label}',
                        dish_id=DISH,
                        revision_id=REVISION,
                        capture_evidence='Synthetic production u2netp border check',
                        normalize_angle=True,
                        use_original_angle=True,
                    )
                self.assertEqual(result['status'], expected_status)
                if expected_reason is not None:
                    self.assertEqual(result['reason'], expected_reason)

    def test_captured_dish_upload_stays_on_u2netp_even_in_opted_in_evaluation_env(self):
        photo_path = self.root / 'captured-opaque.png'
        with Image.new('RGB', (120, 90), (200, 150, 100)) as photo:
            photo.save(photo_path, format='PNG')

        ckpt = self.root / 'isnet-general-use.onnx'
        ckpt.write_bytes(b'verified-isnet-checkpoint')
        ckpt_sha = digest(b'verified-isnet-checkpoint')
        commands = []

        def fake_worker(command, **kwargs):
            commands.append(list(command))
            root = Path(command[-1])
            mask = Image.new('L', (120, 90), 0)
            mask.paste(255, (25, 20, 95, 70))
            mask.save(root / 'mask.png')
            chosen_model = command[command.index('--model') + 1]
            (root / 'model.json').write_text(json.dumps({
                'engine': 'rembg-2.0.67',
                'model': chosen_model,
            }))
            return SimpleNamespace(returncode=0)

        eval_env = {
            'EXTRACTION_ENVIRONMENT': 'evaluation',
            'PEEKAPLATE_EXPERIMENTAL_ISNET_CUTOUT': '1',
            'PEEKAP_DISH_CUTOUT_MODEL': 'isnet-general-use',
            'U2NET_HOME': str(self.root),
        }
        with patch.dict('os.environ', eval_env, clear=True), \
                patch('peekaplate_processing.cutout.DISH_MODEL_SHA256', ckpt_sha), \
                patch('peekaplate_processing.cutout.subprocess.run', side_effect=fake_worker):
            _, result = ingest_dish_photo(
                input_path=photo_path,
                output_root=self.root / 'out-captured-eval-env',
                dish_id=DISH,
                revision_id=REVISION,
                capture_evidence='Captured restaurant dish photo',
            )

        self.assertEqual(result['status'], 'ready')
        self.assertEqual(len(commands), 1)
        self.assertEqual(commands[0][commands[0].index('--model') + 1], 'u2netp')
        self.assertNotIn('--refine', commands[0])
        self.assertEqual(result['provenance']['segmentation']['model'], 'u2netp')


if __name__ == '__main__':
    unittest.main()
