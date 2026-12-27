import io
import json
import os
import tempfile
import unittest
from unittest.mock import Mock, patch
from contextlib import redirect_stdout
from pathlib import Path
from uuid import UUID

from PIL import Image

from peekaplate_processing.errors import ExtractionError
from peekaplate_processing.portion_ingestion import (
    asset_id_for,
    configured_tilt_degrees,
    digest,
    ingest_dish_photo,
    main,
)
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
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop('PEEKAPLATE_PORTION_TILT_DEGREES', None)
            _, generated = self.ingest(normalize_angle=True, angle_provider=provider)
            _, manual = self.ingest(normalize_angle=True, reference_path=reference, reference_photo_id=DISH)
        self.assertEqual(generated['status'], 'ready')
        self.assertEqual(manual['status'], 'ready')
        self.assertEqual(generated['provenance']['recipe'], 'photo-to-portion-v6-45-degree')
        self.assertEqual(manual['provenance']['recipe'], 'photo-to-portion-v5-35-degree')
        self.assertEqual(generated['portion']['motion'], {'max_yaw_degrees': 3, 'max_pitch_degrees': 3})
        self.assertEqual(manual['portion']['motion'], {'max_yaw_degrees': 3, 'max_pitch_degrees': 3})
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

    def test_tampered_motion_manifest_fails_integrity_check(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop('PEEKAPLATE_PORTION_TILT_DEGREES', None)
            directory, _ = self.ingest()
            manifest_path = directory / 'portion-ingestion.json'
            tampered = json.loads(manifest_path.read_text())
            tampered['portion']['motion'] = {'max_yaw_degrees': 5, 'max_pitch_degrees': 5}
            manifest_path.write_text(json.dumps(tampered, indent=2) + '\n')
            with self.assertRaises(ExtractionError):
                self.ingest()

    def test_retained_three_degree_artifact_coexists_with_five_degree_retry(self):
        reference = self.root / 'reference-45.png'
        with Image.open(self.source) as photo:
            altered = photo.transpose(Image.Transpose.ROTATE_90)
            try:
                altered.save(reference)
            finally:
                altered.close()
        source_bytes = self.source.read_bytes()
        source_hash = digest(source_bytes)
        reference_bytes = reference.read_bytes()
        reference_hash = digest(reference_bytes)
        relief_value = {
            'model': 'depth-anything-v2-small',
            'model_sha256': 'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c',
            'grid_size': 33,
            'samples': [i % 256 for i in range(1089)],
        }
        cases = [
            (
                'default-35-degree',
                'photo-to-portion-v5-35-degree',
                'photo-to-portion-v5-35-degree-tilt-5deg',
                None,
                None,
                {},
            ),
            (
                'generated-45-degree',
                'photo-to-portion-v6-45-degree',
                'photo-to-portion-v6-45-degree-tilt-5deg',
                {
                    'schema_version': 1,
                    'source_sha256': source_hash,
                    'reference_sha256': reference_hash,
                    'normalization': 'generated',
                    'geometry_is_estimated': True,
                },
                relief_value,
                {'normalize_angle': True},
            ),
        ]
        for name, legacy_recipe, expected_recipe, composition, relief, extra_kwargs in cases:
            with self.subTest(case=name):
                output_root = self.root / f'output-{name}'
                legacy_identity = {
                    'recipe': legacy_recipe,
                    'dish_id': str(DISH),
                    'revision_id': str(REVISION),
                    'source_sha256': source_hash,
                    'mask_sha256': None,
                    'budget_bytes': 180_000,
                    'capture_evidence': 'Synthetic test photo',
                    'composition': composition,
                    'normalization_failed': False,
                    'serving_width_mm': None,
                    'plate_calibration': None,
                    'segmentation': None,
                    'segmentation_failed': False,
                    'relief': relief,
                    'depth_failed': False,
                }
                legacy_asset_id = asset_id_for(legacy_identity)
                legacy_dir = output_root / legacy_asset_id
                legacy_dir.mkdir(parents=True, exist_ok=True)
                legacy_prefix = f'https://portion-ingestion.invalid/{legacy_asset_id}/'
                legacy_fg = b'historical-3deg-foreground-bytes'
                legacy_bg = b'<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"></svg>'
                legacy_files = {
                    'photo.webp': source_bytes,
                    'dish.webp': legacy_fg,
                    'background.svg': legacy_bg,
                }
                legacy_record = {
                    'schema_version': 1,
                    'asset_id': legacy_asset_id,
                    'provenance': legacy_identity,
                    'status': 'ready',
                    'reason': None,
                    'review': {'status': 'needs_review'},
                    'publication': {'eligible': False},
                    'fallback': 'photo.webp',
                    'portion': {
                        'schema_version': 1,
                        'dish_id': str(DISH),
                        'dish_revision_id': str(REVISION),
                        'width': 80,
                        'height': 60,
                        'motion': {'max_yaw_degrees': 3, 'max_pitch_degrees': 3},
                        'layers': [
                            {'url': legacy_prefix + 'background.svg', 'sha256': digest(legacy_bg), 'size_bytes': len(legacy_bg), 'depth': 0},
                            {'url': legacy_prefix + 'dish.webp', 'sha256': digest(legacy_fg), 'size_bytes': len(legacy_fg), 'depth': 1},
                        ],
                    },
                    'files': {fname: {'sha256': digest(val), 'size_bytes': len(val)} for fname, val in legacy_files.items()},
                }
                legacy_files['portion-ingestion.json'] = (json.dumps(legacy_record, indent=2) + '\n').encode()
                for fname, val in legacy_files.items():
                    (legacy_dir / fname).write_bytes(val)

                kwargs = dict(extra_kwargs)
                if kwargs.get('normalize_angle'):
                    provider = Mock()
                    provider.normalize.return_value = reference_bytes
                    kwargs['angle_provider'] = provider

                with patch.dict(os.environ, {'PEEKAPLATE_PORTION_TILT_DEGREES': '5'}, clear=False):
                    directory, result = ingest_dish_photo(
                        input_path=self.source,
                        dish_id=DISH,
                        revision_id=REVISION,
                        output_root=output_root,
                        capture_evidence='Synthetic test photo',
                        **kwargs,
                    )
                    self.assertEqual(result['status'], 'ready')
                    self.assertEqual(result['provenance']['recipe'], expected_recipe)
                    self.assertEqual(result['portion']['motion'], {'max_yaw_degrees': 5, 'max_pitch_degrees': 5})
                    self.assertEqual({**result['provenance'], 'recipe': legacy_recipe}, legacy_identity)
                    self.assertNotEqual(result['asset_id'], legacy_asset_id)
                    self.assertNotEqual(directory, legacy_dir)
                    self.assertTrue(legacy_dir.is_dir())
                    self.assertTrue(directory.is_dir())
                    self.assertEqual(sorted(p.name for p in legacy_dir.iterdir()), sorted(legacy_files.keys()))
                    for fname, expected_bytes in legacy_files.items():
                        self.assertEqual((legacy_dir / fname).read_bytes(), expected_bytes)

                    retry_dir, retry_result = ingest_dish_photo(
                        input_path=self.source,
                        dish_id=DISH,
                        revision_id=REVISION,
                        output_root=output_root,
                        capture_evidence='Synthetic test photo',
                        **kwargs,
                    )
                    self.assertEqual((retry_dir, retry_result), (directory, result))

    def test_tilt_env_switch_produces_unsuffixed_3deg_artifacts_and_fails_closed(self):
        reference = self.root / 'reference-env.png'
        with Image.open(self.source) as photo:
            altered = photo.transpose(Image.Transpose.ROTATE_90)
            try:
                altered.save(reference)
            finally:
                altered.close()

        # Unset env defaults safely to 3° (unsuffixed recipe).
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop('PEEKAPLATE_PORTION_TILT_DEGREES', None)
            self.assertEqual(configured_tilt_degrees(), 3)
            dir_unset, res_unset = self.ingest()
            self.assertEqual(res_unset['status'], 'ready')
            self.assertEqual(res_unset['provenance']['recipe'], 'photo-to-portion-v5-35-degree')
            self.assertEqual(res_unset['portion']['motion'], {'max_yaw_degrees': 3, 'max_pitch_degrees': 3})
            self.assertEqual(res_unset['asset_id'], asset_id_for(res_unset['provenance']))

        with patch.dict(os.environ, {'PEEKAPLATE_PORTION_TILT_DEGREES': '3'}, clear=False):
            self.assertEqual(configured_tilt_degrees(), 3)
            dir_35, res_35 = self.ingest()
            self.assertEqual(res_35['status'], 'ready')
            self.assertEqual(res_35['provenance']['recipe'], 'photo-to-portion-v5-35-degree')
            self.assertEqual(res_35['portion']['motion'], {'max_yaw_degrees': 3, 'max_pitch_degrees': 3})
            self.assertEqual(res_35['asset_id'], res_unset['asset_id'])
            self.assertEqual(dir_35, dir_unset)

            provider = Mock()
            provider.normalize.return_value = reference.read_bytes()
            _, res_45 = self.ingest(normalize_angle=True, angle_provider=provider)
            self.assertEqual(res_45['status'], 'ready')
            self.assertEqual(res_45['provenance']['recipe'], 'photo-to-portion-v6-45-degree')
            self.assertEqual(res_45['portion']['motion'], {'max_yaw_degrees': 3, 'max_pitch_degrees': 3})
            self.assertEqual(res_45['asset_id'], asset_id_for(res_45['provenance']))

        with patch.dict(os.environ, {'PEEKAPLATE_PORTION_TILT_DEGREES': '5'}, clear=False):
            self.assertEqual(configured_tilt_degrees(), 5)
            dir_5, res_5 = self.ingest()
            self.assertEqual(res_5['status'], 'ready')
            self.assertEqual(res_5['provenance']['recipe'], 'photo-to-portion-v5-35-degree-tilt-5deg')
            self.assertEqual(res_5['portion']['motion'], {'max_yaw_degrees': 5, 'max_pitch_degrees': 5})
            self.assertNotEqual(res_5['asset_id'], res_35['asset_id'])
            self.assertNotEqual(dir_5, dir_35)

            provider5 = Mock()
            provider5.normalize.return_value = reference.read_bytes()
            _, res_45_5 = self.ingest(normalize_angle=True, angle_provider=provider5)
            self.assertEqual(res_45_5['status'], 'ready')
            self.assertEqual(res_45_5['provenance']['recipe'], 'photo-to-portion-v6-45-degree-tilt-5deg')
            self.assertEqual(res_45_5['portion']['motion'], {'max_yaw_degrees': 5, 'max_pitch_degrees': 5})

        for invalid in ('', '0', '4', '6', ' 3 ', 'five'):
            with self.subTest(invalid=invalid):
                with patch.dict(os.environ, {'PEEKAPLATE_PORTION_TILT_DEGREES': invalid}, clear=False):
                    with self.assertRaises(ExtractionError):
                        configured_tilt_degrees()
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
        self.assertEqual(result['provenance']['recipe'], 'photo-to-portion-v5-35-degree')
        self.assertEqual(result['asset_id'], asset_id_for(result['provenance']))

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


if __name__ == '__main__':
    unittest.main()
