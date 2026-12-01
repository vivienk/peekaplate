"""Bounded monocular relative depth. No new colour pixels or measured dimensions.

Depth Anything V2 Small (Apache-2.0), pinned ONNX conversion from
onnx-community/depth-anything-v2-small revision
4472b7362082ad9968fee890ca0f1e5aca36b93d. Weights are provisioned at build time.
"""
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image
from peekaplate_processing.errors import ExtractionError

MODEL_SHA = 'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c'
MODEL_URL = ('https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/'
             '4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model.onnx')
GRID = 33


def estimate_relief(image):
    """Return a signed-manifest-sized surface or fail closed to the original photo."""
    with tempfile.TemporaryDirectory(prefix='peekaplate-depth-') as temporary:
        root = Path(temporary)
        with image.convert('RGBA') as bounded:
            bounded.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
            bounded.save(root / 'input.png')
        try:
            result = subprocess.run([sys.executable, '-m', 'peekaplate_processing.portion_depth', str(root)],
                timeout=30, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                env={**os.environ, 'OMP_NUM_THREADS': '1'}, check=False)
            output = root / 'relief.json'
            if result.returncode or output.stat().st_size > 6000:
                raise ValueError('Depth unavailable')
            relief = json.loads(output.read_text())
            samples = relief['samples']
            if (relief['model_sha256'] != MODEL_SHA or relief['grid_size'] != GRID
                    or len(samples) != GRID * GRID
                    or any(type(v) is not int or not 0 <= v <= 255 for v in samples)):
                raise ValueError('Invalid depth')
            return relief
        except (OSError, ValueError, KeyError, subprocess.TimeoutExpired):
            raise ExtractionError('Estimated depth unavailable; original photo retained.') from None


def surface(depth, alpha):
    """Normalize foreground depth only; background cannot set the dish's range."""
    import numpy as np
    visible = alpha > 128
    values = depth[visible]
    if values.size < 16 or not np.isfinite(depth).all():
        raise ValueError('Invalid depth field')
    low, high = np.percentile(values, [2, 98])
    if high - low < 1e-6:
        raise ValueError('No internal depth')
    normalized = np.clip((depth - low) / (high - low), 0, 1)
    # Extend depth into transparent pixels so silhouette triangles do not collapse
    # toward an arbitrary background plane. RGB and alpha remain untouched.
    import cv2
    nearest = cv2.inpaint(normalized.astype('float32'), (~visible).astype('uint8'), 3, cv2.INPAINT_NS)
    with Image.fromarray(np.clip(nearest * 255, 0, 255).astype('uint8')) as field:
        with field.resize((GRID, GRID), Image.Resampling.BILINEAR) as grid:
            return {'model': 'depth-anything-v2-small', 'model_sha256': MODEL_SHA,
                    'grid_size': GRID, 'samples': np.asarray(grid).reshape(-1).tolist()}


def worker(directory):
    import numpy as np
    import onnxruntime as ort
    root = Path(directory)
    model = Path(os.environ.get('PORTION_DEPTH_MODEL', '/app/models/depth-anything-v2-small.onnx'))
    if hashlib.sha256(model.read_bytes()).hexdigest() != MODEL_SHA:
        raise ValueError('Depth model integrity mismatch')
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(str(model), sess_options=options, providers=['CPUExecutionProvider'])
    with Image.open(root / 'input.png') as image:
        # Keep the reference aspect ratio, bound the longest side and align patches.
        scale = 518 / max(image.size)
        size = tuple(max(14, round(n * scale / 14) * 14) for n in image.size)
        with image.convert('RGB') as rgb, rgb.resize(size, Image.Resampling.BICUBIC) as resized:
            pixels = np.asarray(resized, dtype='float32') / 255
        pixels = (pixels - np.array([.485, .456, .406], dtype='float32')) / np.array([.229, .224, .225], dtype='float32')
        depth = session.run(None, {'pixel_values': pixels.transpose(2, 0, 1)[None]})[0][0]
        with image.getchannel('A') as alpha, alpha.resize(size, Image.Resampling.NEAREST) as mask:
            relief = surface(depth, np.asarray(mask))
    (root / 'relief.json').write_text(json.dumps(relief, separators=(',', ':')))


if __name__ == '__main__':
    worker(sys.argv[1])
