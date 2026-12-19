import io
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
from PIL import Image, ImageDraw

from peekaplate_processing.cutout import (
    DISH_MODEL,
    ICON_MODEL,
    REFINEMENT_VERSION,
    automatic_mask,
    refine_dish_mask,
    worker,
)
from peekaplate_processing.errors import ExtractionError


class AutomaticMaskTests(unittest.TestCase):
    def test_timeout_becomes_safe_fallback_error(self):
        with Image.new('RGB', (40, 30), 'orange') as photo:
            with patch('peekaplate_processing.cutout.subprocess.run', side_effect=subprocess.TimeoutExpired('model', 180)):
                with self.assertRaises(ExtractionError):
                    automatic_mask(photo)

    def test_degenerate_mask_rejected_and_valid_mask_restores_source_dimensions(self):
        for valid in (False, True):
            def model(command, **kwargs):
                root = Path(command[-1])
                with Image.new('L', (40, 30), 255) as mask:
                    if valid:
                        mask.paste(0, (0, 0, 40, 10))
                    mask.save(root / 'mask.png')
                (root / 'model.json').write_text(json.dumps({'model': 'test'}))
                return SimpleNamespace(returncode=0)
            with Image.new('RGB', (80, 60), 'orange') as photo:
                with patch('peekaplate_processing.cutout.subprocess.run', side_effect=model):
                    if not valid:
                        with self.assertRaises(ExtractionError):
                            automatic_mask(photo)
                    else:
                        data, _ = automatic_mask(photo)
                        with Image.open(io.BytesIO(data)) as mask:
                            self.assertEqual(mask.size, photo.size)
                            self.assertEqual(mask.mode, 'L')
                            self.assertEqual(mask.getextrema(), (0, 255))

    def test_subprocess_disables_numba_jit_and_pins_single_omp_thread(self):
        captured_env = {}

        def model(command, **kwargs):
            captured_env.update(kwargs.get('env', {}))
            root = Path(command[-1])
            with Image.new('L', (40, 30), 255) as mask:
                mask.paste(0, (0, 0, 40, 10))
                mask.save(root / 'mask.png')
            (root / 'model.json').write_text(json.dumps({'model': 'test'}))
            return SimpleNamespace(returncode=0)

        with Image.new('RGB', (40, 30), 'orange') as photo:
            with patch('peekaplate_processing.cutout.subprocess.run', side_effect=model):
                automatic_mask(photo)
        self.assertEqual(captured_env.get('NUMBA_DISABLE_JIT'), '1')
        self.assertEqual(captured_env.get('OMP_NUM_THREADS'), '1')

    def test_dish_cutout_defaults_to_isnet_hybrid_and_icon_model_skips_refinement(self):
        commands = []

        def fake_run(command, **kwargs):
            commands.append(list(command))
            root = Path(command[-1])
            with Image.new('L', (40, 30), 255) as mask:
                mask.paste(0, (0, 0, 40, 10))
                mask.save(root / 'mask.png')
            (root / 'model.json').write_text(json.dumps({'model': command[command.index('--model') + 1]}))
            return SimpleNamespace(returncode=0)

        with Image.new('RGB', (40, 30), 'orange') as photo:
            with patch('peekaplate_processing.cutout.subprocess.run', side_effect=fake_run):
                _, dish_meta = automatic_mask(photo)
                _, icon_meta = automatic_mask(photo, timeout=20, model=ICON_MODEL)

        self.assertEqual(dish_meta['model'], DISH_MODEL)
        self.assertEqual(icon_meta['model'], ICON_MODEL)
        self.assertIn('--refine', commands[0])
        self.assertEqual(commands[0][commands[0].index('--model') + 1], DISH_MODEL)
        self.assertNotIn('--refine', commands[1])
        self.assertEqual(commands[1][commands[1].index('--model') + 1], ICON_MODEL)

        with Image.new('RGB', (40, 30), 'orange') as photo:
            with patch('peekaplate_processing.cutout.subprocess.run') as runner:
                with self.assertRaises(ExtractionError):
                    automatic_mask(photo, model='unsupported-model')
        runner.assert_not_called()


class HybridRefinementTests(unittest.TestCase):
    def test_lcc_cleanup_drops_detached_prop_island(self):
        img = Image.new('RGB', (320, 240), (180, 150, 115))
        draw = ImageDraw.Draw(img)
        draw.ellipse((60, 40, 220, 200), fill=(45, 45, 48))
        draw.rectangle((265, 90, 285, 190), fill=(195, 195, 200))

        mask = Image.new('L', (320, 240), 0)
        mdraw = ImageDraw.Draw(mask)
        mdraw.ellipse((60, 40, 220, 200), fill=255)
        mdraw.rectangle((265, 90, 285, 190), fill=160)

        refined = refine_dish_mask(np.asarray(img), np.asarray(mask))
        # Main dark bowl stays opaque
        self.assertEqual(int(refined[120, 140]), 255)
        # Detached fork/prop island is cleanly removed
        self.assertEqual(int(refined[140, 275]), 0)

    def test_studio_gray_plate_preservation_recovers_white_plate_without_haze(self):
        img = Image.new('RGB', (320, 240), (218, 218, 218))
        draw = ImageDraw.Draw(img)
        # White porcelain plate on uniform light-gray studio backdrop
        draw.ellipse((70, 40, 250, 200), fill=(252, 252, 252))
        # Food in center of plate
        draw.ellipse((115, 75, 205, 165), fill=(165, 75, 45))

        # Raw mask misses the white porcelain rim and only keeps food
        raw = Image.new('L', (320, 240), 0)
        rdraw = ImageDraw.Draw(raw)
        rdraw.ellipse((115, 75, 205, 165), fill=255)

        refined = refine_dish_mask(np.asarray(img), np.asarray(raw))
        # White plate rim recovered opaque
        self.assertGreaterEqual(int(refined[60, 160]), 240)
        self.assertGreaterEqual(int(refined[120, 90]), 240)
        # Studio gray background remains transparent
        self.assertEqual(int(refined[10, 10]), 0)
        self.assertEqual(int(refined[230, 310]), 0)

    def test_studio_gray_dark_bowl_excludes_connected_shadow_and_prop(self):
        img = Image.new('RGB', (320, 240), (218, 218, 218))
        draw = ImageDraw.Draw(img)
        # Connected soft dark-gray cast shadow directly beneath a dark ceramic bowl
        draw.ellipse((80, 155, 245, 220), fill=(145, 145, 145))
        # Connected colored prop (e.g. terracotta napkin/coaster) touching the right edge of the bowl
        draw.rectangle((225, 85, 285, 155), fill=(180, 95, 65))
        # Dark matte ceramic bowl + food
        draw.ellipse((75, 45, 235, 190), fill=(42, 42, 46))
        draw.ellipse((105, 72, 205, 160), fill=(215, 185, 115))

        # Raw ISNet mask already captures the dark bowl cleanly and excludes shadow + prop
        raw = Image.new('L', (320, 240), 0)
        rdraw = ImageDraw.Draw(raw)
        rdraw.ellipse((75, 45, 235, 190), fill=255)

        refined = refine_dish_mask(np.asarray(img), np.asarray(raw))
        # Dark bowl remains opaque
        self.assertGreaterEqual(int(refined[120, 155]), 240)
        # Connected cast shadow and touching colored prop stay excluded
        self.assertLessEqual(int(refined[205, 160]), 16)
        self.assertLessEqual(int(refined[120, 260]), 16)

    def test_tabletop_plate_preservation_recovers_cream_rim_and_excludes_border_napkin(self):
        img = Image.new('RGB', (400, 260), (145, 98, 58))
        draw = ImageDraw.Draw(img)
        # Touching beige linen napkin extending to the right image border
        draw.rectangle((298, 50, 399, 175), fill=(222, 216, 204))
        # Cream oval plate with a subtle darker outer rim bevel
        draw.ellipse((68, 43, 304, 217), fill=(112, 102, 88))
        draw.ellipse((74, 49, 298, 211), fill=(232, 227, 216))
        # Food core
        draw.ellipse((120, 88, 252, 178), fill=(135, 58, 38))

        # Raw mask has solid food + bottom plate and faded alpha on left/lower cream rim,
        # but drops the upper cream plate rim (modeling ISNet on ribeye_1 / ribeye_2).
        raw = Image.new('L', (400, 260), 0)
        rdraw = ImageDraw.Draw(raw)
        rdraw.ellipse((74, 90, 298, 211), fill=64)
        rdraw.ellipse((110, 88, 260, 195), fill=255)

        refined = refine_dish_mask(np.asarray(img), np.asarray(raw))
        # Upper cream plate rim is recovered
        self.assertGreaterEqual(int(refined[68, 186]), 220)
        # Food center stays opaque
        self.assertEqual(int(refined[130, 186]), 255)
        # Touching border-connected napkin is NOT pulled into the cutout
        self.assertLessEqual(int(refined[110, 350]), 16)
        self.assertLessEqual(int(refined[110, 320]), 16)
        # Tabletop wood stays transparent
        self.assertEqual(int(refined[15, 15]), 0)

    def test_dark_bowl_on_light_table_skips_expansion_and_keeps_clean_rim(self):
        img = Image.new('RGB', (320, 240), (195, 165, 128))
        draw = ImageDraw.Draw(img)
        draw.ellipse((70, 45, 250, 195), fill=(44, 44, 48))
        draw.ellipse((105, 75, 215, 165), fill=(215, 190, 120))

        raw = Image.new('L', (320, 240), 0)
        rdraw = ImageDraw.Draw(raw)
        rdraw.ellipse((70, 45, 250, 195), fill=255)

        refined = refine_dish_mask(np.asarray(img), np.asarray(raw))
        # Dark bowl stays crisp and unchanged in area
        self.assertEqual(int(refined[120, 160]), 255)
        self.assertEqual(int(refined[25, 160]), 0)
        self.assertEqual(int(refined[220, 160]), 0)

    def test_worker_falls_back_to_raw_model_mask_when_refinement_raises(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            Image.new('RGB', (64, 48), (180, 140, 100)).save(root / 'input.png')
            fake_model = root / 'isnet-general-use.onnx'
            fake_model.write_bytes(b'fake-onnx-weights')
            raw_mask = Image.new('L', (64, 48), 0)
            raw_mask.paste(255, (16, 12, 48, 36))

            fake_rembg = SimpleNamespace(
                new_session=lambda model, providers=None: object(),
                remove=lambda source, session=None, only_mask=True: raw_mask.copy(),
            )
            with patch.dict('sys.modules', {'rembg': fake_rembg}), \
                    patch('peekaplate_processing.cutout._download_model_path', return_value=fake_model), \
                    patch('peekaplate_processing.cutout.refine_dish_mask', side_effect=RuntimeError('cv2 error')):
                worker(str(root), model=DISH_MODEL, refine=True)

            meta = json.loads((root / 'model.json').read_text())
            self.assertEqual(meta['model'], DISH_MODEL)
            self.assertNotIn('refinement', meta)
            with Image.open(root / 'mask.png') as saved:
                self.assertTrue(np.array_equal(np.asarray(saved), np.asarray(raw_mask)))

            # And when refinement succeeds, metadata records the refinement version
            with patch.dict('sys.modules', {'rembg': fake_rembg}), \
                    patch('peekaplate_processing.cutout._download_model_path', return_value=fake_model), \
                    patch('peekaplate_processing.cutout.refine_dish_mask', return_value=np.asarray(raw_mask)):
                worker(str(root), model=DISH_MODEL, refine=True)

            meta_ok = json.loads((root / 'model.json').read_text())
            self.assertEqual(meta_ok['model'], DISH_MODEL)
            self.assertEqual(meta_ok['refinement'], REFINEMENT_VERSION)

    def test_broad_detached_soft_mask_preserves_opaque_dish(self):
        img = Image.new('RGB', (320, 240), (180, 150, 115))
        draw = ImageDraw.Draw(img)
        draw.ellipse((96 - 44, 120 - 44, 96 + 44, 120 + 44), fill=(45, 45, 48))

        raw = Image.new('L', (320, 240), 0)
        rdraw = ImageDraw.Draw(raw)
        rdraw.ellipse((96 - 44, 120 - 44, 96 + 44, 120 + 44), fill=255)
        raw_arr = np.asarray(raw).copy()
        raw_arr[10:230, 180:310] = 80

        refined = refine_dish_mask(np.asarray(img), raw_arr)
        opaque_core = raw_arr >= 224
        self.assertEqual(int(refined[120, 96]), 255)
        self.assertGreaterEqual(
            int(((refined >= 224) & opaque_core).sum()),
            int(0.90 * int(opaque_core.sum())),
        )
        self.assertEqual(int(refined[10:230, 180:310].max()), 0)

    def test_connected_soft_dark_dish_with_small_opaque_core_preserves_soft_support(self):
        img = Image.new('RGB', (320, 240), (218, 218, 218))
        draw = ImageDraw.Draw(img)
        draw.ellipse((160 - 82, 120 - 76, 160 + 82, 120 + 76), fill=(42, 42, 46))

        raw = Image.new('L', (320, 240), 0)
        rdraw = ImageDraw.Draw(raw)
        rdraw.ellipse((160 - 82, 120 - 76, 160 + 82, 120 + 76), fill=96)
        rdraw.ellipse((160 - 15, 120 - 15, 160 + 15, 120 + 15), fill=255)
        raw_arr = np.asarray(raw)

        refined = refine_dish_mask(np.asarray(img), raw_arr)
        self.assertEqual(int(refined[120, 160]), 255)
        self.assertGreaterEqual(int(refined[120, 100]), 96)
        self.assertGreaterEqual(int(refined[70, 160]), 96)
        soft_support = raw_arr >= 32
        self.assertGreaterEqual(
            int(((refined >= 32) & soft_support).sum()),
            int(0.90 * int(soft_support.sum())),
        )
        self.assertEqual(int(refined[10, 10]), 0)
        self.assertEqual(int(refined[230, 310]), 0)

    def test_entirely_low_confidence_mask_stays_ineligible(self):
        img = Image.new('RGB', (320, 240), (218, 218, 218))
        draw = ImageDraw.Draw(img)
        draw.ellipse((80, 50, 240, 190), fill=(165, 75, 45))

        raw = Image.new('L', (320, 240), 0)
        rdraw = ImageDraw.Draw(raw)
        rdraw.ellipse((80, 50, 240, 190), fill=160)
        raw_arr = np.asarray(raw)

        refined = refine_dish_mask(np.asarray(img), raw_arr)
        self.assertLess(int(refined.max()), 224)
        self.assertTrue(np.array_equal(refined, raw_arr))

    def test_studio_white_plate_excludes_touching_white_napkin_on_all_edges_and_resize(self):
        img = Image.new('RGB', (320, 240), (218, 218, 218))
        draw = ImageDraw.Draw(img)
        # Touching white napkin reaching the right frame edge
        draw.rectangle((222, 109, 319, 131), fill=(252, 252, 252))
        # White porcelain plate (center 150,120; radii 82,76)
        draw.ellipse((150 - 82, 120 - 76, 150 + 82, 120 + 76), fill=(252, 252, 252))
        # Food in center
        draw.ellipse((110, 82, 190, 158), fill=(165, 75, 45))

        raw = Image.new('L', (320, 240), 0)
        rdraw = ImageDraw.Draw(raw)
        rdraw.ellipse((150 - 82, 120 - 76, 150 + 82, 120 + 76), fill=255)

        rgb_base = np.asarray(img)
        raw_base = np.asarray(raw)

        for k in range(4):
            with self.subTest(rot90=k):
                rgb_rot = np.ascontiguousarray(np.rot90(rgb_base, k))
                raw_rot = np.ascontiguousarray(np.rot90(raw_base, k))
                refined = refine_dish_mask(rgb_rot, raw_rot)
                h, w = refined.shape

                def rot_pt(x, y):
                    px, py = x, y
                    cw, ch = 320, 240
                    for _ in range(k):
                        px, py = py, cw - 1 - px
                        cw, ch = ch, cw
                    return px, py

                cx, cy = rot_pt(150, 120)
                rx, ry = rot_pt(85, 120)
                nx, ny = rot_pt(280, 120)
                self.assertGreaterEqual(int(refined[cy, cx]), 240)
                self.assertGreaterEqual(int(refined[ry, rx]), 240)
                self.assertLessEqual(int(refined[ny, nx]), 16)
                self.assertLess(int(refined[0, :].max()), 32)
                self.assertLess(int(refined[h - 1, :].max()), 32)
                self.assertLess(int(refined[:, 0].max()), 32)
                self.assertLess(int(refined[:, w - 1].max()), 32)

        # Verify automatic_mask full-res Lanczos resize falls back to seed when resize introduces edge contact
        def fake_run(command, **kwargs):
            root = Path(command[-1])
            seed = Image.new('L', (80, 60), 0)
            seed.paste(255, (15, 10, 65, 50))
            seed.save(root / 'seed_mask.png')
            refined_small = seed.copy()
            # Put alpha=255 up to x=77, a 0 trough at x=78, and alpha=31 at x=79 (<32 at small size,
            # but Lanczos upscaling to 320x240 overshoots the right border pixel >= 32).
            refined_small.paste(255, (65, 25, 78, 35))
            refined_small.paste(0, (78, 25, 79, 35))
            refined_small.paste(31, (79, 25, 80, 35))
            refined_small.save(root / 'mask.png')
            (root / 'model.json').write_text(json.dumps({'model': DISH_MODEL, 'refinement': REFINEMENT_VERSION}))
            return SimpleNamespace(returncode=0)

        with Image.new('RGB', (320, 240), (218, 218, 218)) as photo:
            with patch('peekaplate_processing.cutout.subprocess.run', side_effect=fake_run):
                mask_bytes, _ = automatic_mask(photo)
        with Image.open(io.BytesIO(mask_bytes)) as full_mask:
            full_arr = np.asarray(full_mask)
            self.assertEqual(full_mask.size, (320, 240))
            self.assertLess(int(full_arr[0, :].max()), 32)
            self.assertLess(int(full_arr[-1, :].max()), 32)
            self.assertLess(int(full_arr[:, 0].max()), 32)
            self.assertLess(int(full_arr[:, -1].max()), 32)
            self.assertEqual(int(full_arr[120, 160]), 255)
            self.assertEqual(int(full_arr[120, 310]), 0)

    def test_genuine_source_clipping_perimeter_pixels_are_not_cleared(self):
        img = Image.new('RGB', (320, 240), (218, 218, 218))
        draw = ImageDraw.Draw(img)
        draw.ellipse((80, 120, 240, 260), fill=(252, 252, 252))
        draw.ellipse((115, 145, 205, 225), fill=(165, 75, 45))

        raw = Image.new('L', (320, 240), 0)
        rdraw = ImageDraw.Draw(raw)
        rdraw.ellipse((80, 120, 240, 260), fill=255)

        refined = refine_dish_mask(np.asarray(img), np.asarray(raw))
        self.assertGreaterEqual(int(refined[-1, :].max()), 32)

    def test_clipped_white_plate_soft_rim_preserves_bottom_contact(self):
        img = Image.new('RGB', (320, 240), (218, 218, 218))
        draw = ImageDraw.Draw(img)
        draw.ellipse((80, 120, 240, 260), fill=(252, 252, 252))
        draw.ellipse((95, 130, 225, 228), fill=(165, 75, 45))

        raw = Image.new('L', (320, 240), 0)
        rdraw = ImageDraw.Draw(raw)
        rdraw.ellipse((80, 120, 240, 260), fill=96)
        rdraw.ellipse((95, 130, 225, 228), fill=255)

        refined = refine_dish_mask(np.asarray(img), np.asarray(raw))
        self.assertGreaterEqual(int(refined[-1, :].max()), 32)

    def test_lanczos_upscale_preserves_genuine_bottom_border_contact(self):
        def fake_run(command, **kwargs):
            root = Path(command[-1])
            arr = np.zeros((768, 1024), dtype=np.uint8)
            arr[200:767, 200:800] = 255
            arr[767, 200:800] = 48
            seed = Image.fromarray(arr, mode='L')
            seed.save(root / 'seed_mask.png')
            seed.save(root / 'mask.png')
            (root / 'model.json').write_text(
                json.dumps({'model': DISH_MODEL, 'refinement': REFINEMENT_VERSION})
            )
            return SimpleNamespace(returncode=0)

        with Image.new('RGB', (2048, 1536), (218, 218, 218)) as photo:
            with patch('peekaplate_processing.cutout.subprocess.run', side_effect=fake_run):
                mask_bytes, _ = automatic_mask(photo)
        with Image.open(io.BytesIO(mask_bytes)) as full_mask:
            full_arr = np.asarray(full_mask)
            self.assertEqual(full_mask.size, (2048, 1536))
            self.assertGreaterEqual(int(full_arr[-1, :].max()), 32)
