"""Import an authenticated owner export as the shared 3D provider reference.

Run only inside the tenant's private review root. This verifies the approval and
all bytes; it does not grant tenant authority or publish a model.
"""
import argparse
import base64
import io
import json
import re
from datetime import datetime
from pathlib import Path
from uuid import UUID
from xml.etree import ElementTree
from PIL import Image
from .generate_model import read, digest, atomic, MAX_IMAGE_BYTES, MAX_JSON_BYTES
from .errors import ExtractionError
from .sources import MAX_SOURCE_BYTES


def import_composition(export_path, original_path, root):
    raw = read(export_path, MAX_JSON_BYTES)
    value = json.loads(raw)
    portion, approval = value['portion'], value['approval']
    encoded = json.dumps(portion, separators=(',', ':'), ensure_ascii=False).encode()
    original = read(original_path, MAX_SOURCE_BYTES)
    composition = portion.get('composition')
    if (value.get('publicationEligible') is not False or approval.get('status') != 'approved'
            or approval.get('schema_version') != 1 or approval['portion_sha256'] != digest(encoded)
            or approval['source_sha256'] != digest(original) or not composition
            or composition['source_sha256'] != digest(original)
            or datetime.fromisoformat(approval['approved_at'].replace('Z', '+00:00')).utcoffset() is None):
        raise ExtractionError('Approved composition evidence mismatch')
    for identity in (approval['approved_by'], value['venueId'], value['dishId'], value['dishRevisionId']):
        UUID(identity)
    width, height = portion['width'], portion['height']
    layers = portion['layers']
    if (type(width) is not int or type(height) is not int or not 1 <= min(width, height) <= max(width, height) <= 2048
            or not 2 <= len(layers) <= 6 or len(value['layers']) != len(layers)
            or sum(layer['size_bytes'] for layer in layers) > 180_000
            or sum(layer['depth'] == 0 for layer in layers) != 1):
        raise ExtractionError('Invalid composed layers')
    canvas = Image.new('RGBA', (width, height))
    try:
        for index, layer in sorted(enumerate(layers), key=lambda item: item[1]['depth']):
            if not 0 <= layer['depth'] <= 1:
                raise ExtractionError('Invalid depth')
            name = 'background.svg' if layer['depth'] == 0 else ('dish.webp' if len(layers) == 2 else f'layer-{index}.webp')
            matches = [entry for entry in value['layers'] if entry['name'] == name]
            if len(matches) != 1:
                raise ExtractionError('Missing or duplicate layer')
            entry = matches[0]
            data = base64.b64decode(entry['base64'], validate=True)
            if len(data) != layer['size_bytes'] or digest(data) != layer['sha256'] or entry['sha256'] != layer['sha256']:
                raise ExtractionError('Layer integrity mismatch')
            if layer['depth'] == 0:
                # Renderer resources must be self-contained; reject links, scripts, CSS,
                # images and entities before invoking the SVG rasterizer.
                text = data.decode('utf-8')
                if '<!' in text:
                    raise ExtractionError('Unsafe SVG')
                svg = ElementTree.fromstring(text)
                allowed = {'svg', 'g', 'defs', 'radialGradient', 'linearGradient', 'stop', 'ellipse', 'circle', 'rect', 'path'}
                for node in svg.iter():
                    if node.tag.rsplit('}', 1)[-1] not in allowed:
                        raise ExtractionError('Unsupported SVG background')
                    for key, item in node.attrib.items():
                        if key.rsplit('}', 1)[-1] in {'href', 'style'} or key.startswith('on') or (('url(' in item) and not re.fullmatch(r'url\(#[A-Za-z][A-Za-z0-9_-]*\)', item)):
                            raise ExtractionError('External SVG resource')
                from resvg_py import svg_to_bytes
                data = svg_to_bytes(svg_string=text, width=width, height=height, skip_system_fonts=True)
            with Image.open(io.BytesIO(data)) as image:
                if image.size != (width, height):
                    raise ExtractionError('Layer dimension mismatch')
                canvas.alpha_composite(image.convert('RGBA'))
        output = io.BytesIO()
        canvas.save(output, format='PNG')
        image = output.getvalue()
    finally:
        canvas.close()
    with Image.open(io.BytesIO(original)) as photo:
        fallback_buffer = io.BytesIO()
        photo.convert('RGB').save(fallback_buffer, format='JPEG', quality=95)
        fallback = fallback_buffer.getvalue()
    if len(fallback) > MAX_IMAGE_BYTES or len(image) > MAX_IMAGE_BYTES:
        raise ExtractionError('Model reference or fallback exceeds delivery budget')
    asset_id = 'review_' + digest(raw)[:32]
    directory = Path(root) / asset_id
    directory.mkdir(parents=True, exist_ok=False)
    manifest = {'asset_id': asset_id, 'provenance': {'recipe': 'review-preview-v1',
        'source_photo_sha256': digest(original), 'approved_portion_sha256': approval['portion_sha256']},
        'dish': {'dish_id': value['dishId'], 'revision_id': value['dishRevisionId']},
        'review': {'status': 'needs_review'}, 'publication': {'eligible': False},
        'composition_approval': {**approval, 'sha256': digest(image), 'source_photo_sha256': digest(original)},
        'files': {'composition.png': {'sha256': digest(image), 'bytes': len(image)},
                  'fallback.jpg': {'sha256': digest(fallback), 'bytes': len(fallback)}}}
    atomic(directory / 'composition.png', image)
    atomic(directory / 'fallback.jpg', fallback)
    atomic(directory / 'review-manifest.json', json.dumps(manifest).encode())
    return directory, manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--export', required=True, type=Path)
    parser.add_argument('--original', required=True, type=Path)
    parser.add_argument('--review-root', required=True, type=Path)
    args = parser.parse_args()
    directory, manifest = import_composition(args.export, args.original, args.review_root)
    print(json.dumps({'review_asset_id': manifest['asset_id'], 'directory': str(directory), 'publication_eligible': False}))

if __name__ == '__main__':
    main()
