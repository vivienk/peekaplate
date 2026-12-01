"""One manually requested model draft from hash-pinned public composition layers.

Operator-selected publication provenance is recorded, never promoted to model
approval. This probe cannot publish or write to the owner backend.
"""
import argparse
import io
import json
import os
from pathlib import Path
from urllib.request import Request, build_opener
from urllib.parse import urlsplit
from uuid import UUID

from PIL import Image

from peekaplate_processing.approved_composition import rasterize_background
from peekaplate_processing.errors import ExtractionError
from peekaplate_processing.generate_model import (
    MAX_IMAGE_BYTES, OPTIONS, REVIEW_HTML, atomic, digest, run, save, validate_png,
)
from peekaplate_processing.tripo import NoRedirect, TripoClient


def asset_url(value):
    url = urlsplit(value)
    if (url.scheme != 'https' or url.netloc != 'api.peekaplate.app'
            or not url.path.startswith('/public/prepared-assets/')
            or url.query or url.fragment):
        raise ExtractionError('Only public PeekaPlate prepared assets are accepted.')
    return value


def download(url):
    request = Request(asset_url(url), headers={'User-Agent': 'PeekaPlate-ModelReview/1.0'})
    with build_opener(NoRedirect()).open(request, timeout=30) as response:
        data = response.read(MAX_IMAGE_BYTES + 1)
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise ExtractionError('Public asset exceeds the byte limit.')
    return data


def prepare(manifest, output, *, fetch=download):
    for key in ('publication_id', 'dish_id', 'dish_revision_id'):
        UUID(manifest[key])
    width, height = manifest['width'], manifest['height']
    if (type(width) is not int or type(height) is not int
            or not 256 <= min(width, height) <= max(width, height) <= 2048):
        raise ExtractionError('Invalid composition dimensions.')
    layers = manifest['layers']
    if not isinstance(layers, list) or not 1 <= len(layers) <= 8:
        raise ExtractionError('Expected one to eight ordered composition layers.')
    # Validate every URL before any network access, including with injected transports.
    for entry in [*layers, manifest['original']]:
        asset_url(entry['url'])
        if (not isinstance(entry['sha256'], str) or len(entry['sha256']) != 64
                or any(c not in '0123456789abcdef' for c in entry['sha256'])):
            raise ExtractionError('Invalid expected asset hash.')

    def verified(entry):
        data = fetch(entry['url'])
        if not data or len(data) > MAX_IMAGE_BYTES or digest(data) != entry['sha256']:
            raise ExtractionError('Public asset hash mismatch.')
        return data

    if any(type(entry.get('depth')) not in (int, float) or not 0 <= entry['depth'] <= 1 for entry in layers):
        raise ExtractionError('Invalid layer depth.')
    canvas = Image.new('RGBA', (width, height))
    for entry in sorted(layers, key=lambda entry: entry['depth']):
        data = verified(entry)
        if entry.get('mime_type') == 'image/svg+xml':
            data = rasterize_background(data, width, height)
        with Image.open(io.BytesIO(data)) as layer:
            if layer.size != canvas.size:
                raise ExtractionError('Layer dimensions do not match the composition.')
            canvas.alpha_composite(layer.convert('RGBA'))
    encoded = io.BytesIO()
    canvas.save(encoded, format='PNG')
    source = encoded.getvalue()
    validate_png(source)
    original = verified(manifest['original'])
    with Image.open(io.BytesIO(original)) as image:
        if max(image.size) > 4096:
            raise ExtractionError('Original photo dimensions exceed the limit.')
        fallback = io.BytesIO()
        image.convert('RGB').save(fallback, format='JPEG', quality=95)
    fallback = fallback.getvalue()
    manifest_bytes = (json.dumps(manifest, sort_keys=True, separators=(',', ':')) + '\n').encode()
    job = {
        'schema_version': 1, 'recipe': 'tripo-review-v1', 'provider': 'tripo',
        'status': 'prepared', 'task_id': None,
        'dish': {'dish_id': manifest['dish_id'], 'revision_id': manifest['dish_revision_id']},
        'source': {'variant': 'published_composition_flattened_review',
                   'publication_id': manifest['publication_id'],
                   'manifest_sha256': digest(manifest_bytes),
                   'sha256': digest(source), 'bytes': len(source),
                   'width': width, 'height': height},
        'fallback': {'sha256': digest(fallback), 'bytes': len(fallback)},
        'options': dict(OPTIONS), 'review': {'status': 'needs_review'},
        'publication': {'eligible': False},
        'warnings': ['Operator-selected published layers; not a new owner approval.',
                     'Flattened PNG hash is distinct from the angle-reference hash.',
                     'Generated hidden surfaces and scale are estimates.'],
    }
    output = Path(output)
    output.mkdir(parents=True, exist_ok=False)
    atomic(output / 'source.png', source)
    atomic(output / 'fallback.jpg', fallback)
    atomic(output / 'input-manifest.json', manifest_bytes)
    atomic(output / 'index.html', REVIEW_HTML.encode())
    save(output, job)
    return job


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=['prepare', 'run'])
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--manifest', type=Path)
    args = parser.parse_args()
    try:
        if args.operation == 'prepare':
            raw = args.manifest.read_bytes() if args.manifest else os.environ['TRIPO_SOURCE_MANIFEST'].encode()
            if len(raw) > 32_000:
                raise ExtractionError('Manifest exceeds the byte limit.')
            job = prepare(json.loads(raw), args.output)
        else:
            job = run(args.output, TripoClient(os.environ.get('TRIPO_API_KEY')), timeout=600)
        print(json.dumps({'status': job['status'], 'error_code': job.get('error_code'),
                          'publication_eligible': False}))
        return 0 if job['status'] in ('prepared', 'ready') and not job.get('error_code') else 1
    except Exception:
        # No provider bodies, signed URLs, credentials or raw input in Actions logs.
        print('Model probe incomplete. Inspect saved job state; do not blindly resubmit.')
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
