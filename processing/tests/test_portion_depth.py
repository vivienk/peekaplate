import unittest
import numpy as np
from peekaplate_processing.portion_depth import surface, GRID, MODEL_SHA


class DepthSurfaceTests(unittest.TestCase):
    def test_preserves_internal_depth_and_bounds_payload(self):
        depth = np.tile(np.linspace(0, 10, 66), (66, 1)).astype('float32')
        alpha = np.full((66, 66), 255, dtype='uint8')
        result = surface(depth, alpha)
        self.assertEqual(result['model_sha256'], MODEL_SHA)
        self.assertEqual(len(result['samples']), GRID * GRID)
        self.assertLess(result['samples'][16 * GRID], result['samples'][16 * GRID + 32])
        self.assertTrue(all(0 <= v <= 255 for v in result['samples']))

    def test_rejects_flat_invalid_or_empty_surfaces(self):
        alpha = np.full((66, 66), 255, dtype='uint8')
        for value in [0, float('nan'), float('inf')]:
            with self.assertRaises(ValueError):
                surface(np.full((66, 66), value, dtype='float32'), alpha)
        with self.assertRaises(ValueError):
            surface(np.ones((66, 66), dtype='float32'), np.zeros_like(alpha))
