import io
import tempfile
import unittest
from pathlib import Path

from PIL import Image

from peekaplate_processing.errors import ExtractionError
from peekaplate_processing.generate_model import digest
from peekaplate_processing.published_model_probe import prepare


def png(color, box):
    image = Image.new('RGBA', (256, 256))
    image.paste(color, box)
    out = io.BytesIO()
    image.save(out, format='PNG')
    return out.getvalue()


class PublishedModelProbeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.output = Path(self.tmp.name) / 'job'
        self.assets = [png('red', (20, 20, 180, 180)), png('blue', (90, 90, 220, 220))]
        self.urls = ['https://api.peekaplate.app/public/prepared-assets/test/' + str(i) for i in range(2)]
        self.manifest = {
            'publication_id': '11111111-1111-4111-8111-111111111111',
            'dish_id': '22222222-2222-4222-8222-222222222222',
            'dish_revision_id': '33333333-3333-4333-8333-333333333333',
            'width': 256, 'height': 256,
            'layers': [{'url': url, 'sha256': digest(data), 'depth': i} for i, (url, data) in enumerate(zip(self.urls, self.assets))],
            'original': {'url': self.urls[0], 'sha256': digest(self.assets[0])},
        }
        self.fetch = dict(zip(self.urls, self.assets)).__getitem__

    def test_all_layers_in_order_and_review_only_provenance(self):
        job = prepare(self.manifest, self.output, fetch=self.fetch)
        with Image.open(self.output / 'source.png') as image:
            self.assertEqual(image.getpixel((40, 40)), (255, 0, 0, 255))
            self.assertEqual(image.getpixel((100, 100)), (0, 0, 255, 255))
            self.assertEqual(image.getpixel((0, 0)), (0, 0, 0, 0))
        self.assertEqual(job['source']['sha256'], digest((self.output / 'source.png').read_bytes()))
        self.assertEqual(job['publication'], {'eligible': False})
        self.assertEqual(job['review'], {'status': 'needs_review'})
        self.assertIsNone(job['task_id'])
        with self.assertRaises(FileExistsError):
            prepare(self.manifest, self.output, fetch=self.fetch)

    def test_hash_mismatch_never_creates_job(self):
        self.manifest['layers'][1]['sha256'] = '0' * 64
        with self.assertRaises(ExtractionError):
            prepare(self.manifest, self.output, fetch=self.fetch)
        self.assertFalse(self.output.exists())

    def test_external_url_rejected_before_fetch(self):
        self.manifest['original']['url'] = 'https://example.com/private'
        def forbidden(_):
            self.fail('Network access before URL validation')
        with self.assertRaises(ExtractionError):
            prepare(self.manifest, self.output, fetch=forbidden)

    def test_svg_shadow_and_depth_order(self):
        shadow = b'<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect x="10" y="10" width="200" height="200" fill="red"/></svg>'
        self.assets[0] = shadow
        self.manifest['layers'][0].update(sha256=digest(shadow), mime_type='image/svg+xml')
        self.manifest['original'] = dict(self.manifest['layers'][1])
        self.manifest['layers'].reverse()
        prepare(self.manifest, self.output, fetch=dict(zip(self.urls, self.assets)).__getitem__)
        with Image.open(self.output / 'source.png') as image:
            self.assertEqual(image.getpixel((40, 40)), (255, 0, 0, 255))
            self.assertEqual(image.getpixel((100, 100)), (0, 0, 255, 255))

    def test_svg_external_resources_rejected(self):
        data = b'<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/image.png"/></svg>'
        self.assets[0] = data
        self.manifest['layers'][0].update(sha256=digest(data), mime_type='image/svg+xml')
        with self.assertRaises(ExtractionError):
            prepare(self.manifest, self.output, fetch=dict(zip(self.urls, self.assets)).__getitem__)
        self.assertFalse(self.output.exists())

    def test_dimensions_must_match(self):
        self.manifest['width'] = 300
        with self.assertRaises(ExtractionError):
            prepare(self.manifest, self.output, fetch=self.fetch)
        self.assertFalse(self.output.exists())


if __name__ == '__main__':
    unittest.main()
