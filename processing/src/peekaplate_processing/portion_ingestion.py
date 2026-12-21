"""Photo ingestion -> bounded 2.5D layers -> review-only dish/revision binding.

Transparent input is reused; opaque photos are segmented locally without a supplied mask.
This processor never invents food, approves assets, or replaces a published bundle.
"""
import argparse
import hashlib
import io
import json
import os
import shutil
import tempfile
from pathlib import Path
from uuid import UUID

from PIL import Image

from peekaplate_processing.assets import read_source
from peekaplate_processing.errors import ExtractionError
from peekaplate_processing.spatial import open_layer_image

RECIPE = 'photo-to-portion-v5-35-degree'
TILT_DEGREES = 3
MAX_BUDGET = 180_000


def configured_tilt_degrees():
    raw = os.environ.get('PEEKAPLATE_PORTION_TILT_DEGREES')
    if raw is None:
        return TILT_DEGREES
    if raw not in ('3', '5'):
        raise ExtractionError('PEEKAPLATE_PORTION_TILT_DEGREES must be 3 or 5.')
    return int(raw)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def asset_id_for(identity):
    return 'portion_' + digest(json.dumps(identity, sort_keys=True).encode())[:32]


def ingest_dish_photo(*, input_path, dish_id, revision_id, output_root,
                      capture_evidence, mask_path=None, expected_sha256=None,
                      budget_bytes=MAX_BUDGET, serving_width_mm=None, plate_calibration=None,
                      normalize_angle=False, reference_path=None, reference_photo_id=None,
                      angle_provider=None, use_original_angle=False):
    """Create/reuse an immutable review artifact from one ingested photo.

    Mask dimensions refer to the EXIF-oriented source, not a resized T0 variant.
    Callers retain tenant authorization; supplied IDs are validated, not authorized.
    """
    tilt_degrees = configured_tilt_degrees()
    dish_id, revision_id = str(UUID(str(dish_id))), str(UUID(str(revision_id)))
    if (not isinstance(capture_evidence, str) or not capture_evidence.strip() or len(capture_evidence) > 4096
            or type(budget_bytes) is not int or not 0 < budget_bytes <= MAX_BUDGET):
        raise ExtractionError('Evidence and a delivery budget up to 180000 bytes are required.')
    if serving_width_mm is not None and (type(serving_width_mm) is not int or not 30 <= serving_width_mm <= 1000):
        raise ExtractionError('Owner serving width must be an integer from 30 to 1000 mm.')
    data = read_source(Path(input_path))
    source_data = data
    source_format, _, source_image = open_layer_image(data)
    source_image.close()
    source_hash = digest(data)
    if expected_sha256 is not None and source_hash != expected_sha256:
        raise ExtractionError('Photo source hash conflict.')
    composition = None
    normalization_failed = False
    normalization_reason = 'angle_normalization_unavailable'
    if normalize_angle:
        try:
            if use_original_angle and reference_path:
                raise ExtractionError('Conflicting angle references')
            if use_original_angle:
                reference = data
                normalization = 'original'
            elif reference_path:
                reference = read_source(Path(reference_path))
                normalization = 'manual'
            else:
                if angle_provider is None:
                    raise ExtractionError('Angle normalization unavailable')
                from peekaplate_processing.angle_normalization import ANGLE_STANDARD
                reference = angle_provider.normalize(data, digest(f'{ANGLE_STANDARD}/{dish_id}/{revision_id}/{source_hash}'.encode()))
                normalization = 'generated'
                if digest(reference) == source_hash:
                    raise ExtractionError('Angle provider returned the original unchanged')
            if not reference or len(reference) > 12_000_000:
                raise ExtractionError('Invalid angle reference')
            _, _, validated_angle = open_layer_image(reference)
            validated_angle.close()
            composition = {'schema_version': 1, 'source_sha256': source_hash,
                'reference_sha256': digest(reference),
                'normalization': normalization,
                'geometry_is_estimated': True}
            if reference_photo_id:
                composition['reference_photo_id'] = str(UUID(str(reference_photo_id)))
            data = reference
            # Original-photo calibration cannot measure a new estimated perspective.
            plate_calibration = None
        except ExtractionError as error:
            normalization_failed = True
            # Allowlisted by AngleUnavailable (daily limit, locked attempt); never provider text.
            normalization_reason = getattr(error, 'reason', normalization_reason)
    mask_bytes = read_source(Path(mask_path)) if mask_path else None
    image_format, has_alpha, image = open_layer_image(data)
    from peekaplate_processing.plate_calibration import validate_plate
    try:
        plate = validate_plate(plate_calibration, source_hash, image.size)
    except Exception:
        image.close()
        raise
    automatic = None
    segmentation_failed = False
    if not mask_bytes and not normalization_failed:
        with image.convert('RGBA') as probe:
            with probe.getchannel('A') as alpha:
                needs_cutout = alpha.getextrema()[0] == 255
        if needs_cutout:
            from peekaplate_processing.cutout import automatic_mask
            try:
                mask_bytes, automatic = automatic_mask(image)
            except ExtractionError:
                segmentation_failed = True
    recipe = 'photo-to-portion-v6-45-degree' if composition and composition['normalization'] == 'generated' else RECIPE
    identity = {'recipe': recipe, 'dish_id': dish_id, 'revision_id': revision_id,
                'source_sha256': source_hash, 'mask_sha256': digest(mask_bytes) if mask_bytes else None,
                'budget_bytes': budget_bytes, 'capture_evidence': capture_evidence,
                'composition': composition, 'normalization_failed': normalization_failed,
                'serving_width_mm': serving_width_mm, 'plate_calibration': plate, 'segmentation': automatic, 'segmentation_failed': segmentation_failed}
    if normalization_failed and normalization_reason != 'angle_normalization_unavailable':
        # Distinct reasons need distinct immutable artifacts; existing identities are unchanged.
        identity['normalization_reason'] = normalization_reason
    files = {'photo.' + {'PNG': 'png', 'WEBP': 'webp', 'JPEG': 'jpg'}[source_format]: source_data}
    reason, portion = (normalization_reason if normalization_failed else
                       'automatic_cutout_unavailable' if segmentation_failed else None), None
    try:
        rgba = image.convert('RGBA')
        try:
            if mask_bytes:
                try:
                    _, _, mask = open_layer_image(mask_bytes)
                except ExtractionError:
                    reason = 'invalid_mask'
                else:
                    try:
                        if mask.mode != 'L' or mask.size != image.size:
                            reason = 'invalid_mask'
                        else:
                            rgba.putalpha(mask)
                    finally:
                        mask.close()

            alpha = rgba.getchannel('A')
            low, high = alpha.getextrema()
            # A transparent image can still be a clipped close-up. Do not call it
            # a complete three-quarter composition when its subject touches an edge.
            # Ignore faint segmentation halos, but never invent missing edge pixels.
            with alpha.point(lambda value: 255 if value >= 32 else 0) as solid:
                bounds = solid.getbbox()
            alpha.close()
            if reason is None and composition and bounds and (
                    bounds[0] == 0 or bounds[1] == 0 or
                    bounds[2] == rgba.width or bounds[3] == rgba.height):
                reason = 'composition_subject_clipped'
            if reason is None and (low != 0 or high == 0):
                reason = 'cutout_requires_visible_subject_and_transparent_background'
            relief = None
            if reason is None and composition:
                from peekaplate_processing.portion_depth import estimate_relief
                try:
                    relief = estimate_relief(rgba)
                except ExtractionError:
                    reason = 'depth_estimation_unavailable'
            identity['relief'] = relief
            identity['depth_failed'] = reason == 'depth_estimation_unavailable'
            asset_id = asset_id_for(identity)
            if reason is None:
                # Reuse exact transparent WebP bytes if no orientation/resize/mask is needed.
                def candidates():
                    if image_format == 'WEBP' and not mask_bytes and max(image.size) <= 2048 and not image.getexif():
                        yield data, image.size
                    for edge in (640, 512, 384):
                        candidate = rgba.copy()
                        try:
                            candidate.thumbnail((edge, edge), Image.Resampling.LANCZOS)
                            for quality in (85, 75, 65):
                                buffer = io.BytesIO()
                                candidate.save(buffer, format='WEBP', quality=quality, method=6)
                                yield buffer.getvalue(), candidate.size
                        finally:
                            candidate.close()
                for foreground, (width, height) in candidates():
                    background = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}">' +
                        (f'<defs><radialGradient id="shadow"><stop stop-color="#000" stop-opacity=".22"/>'
                         f'<stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient></defs>'
                         f'<ellipse cx="{width/2}" cy="{height*.78}" rx="{width*.39}" ry="{height*.13}" fill="url(#shadow)"/>'
                         if composition else '') + '</svg>').encode()
                    if len(foreground) + len(background) > budget_bytes:
                        continue
                    if tilt_degrees != 3:
                        identity['recipe'] = f'{recipe}-tilt-{tilt_degrees}deg'
                    asset_id = asset_id_for(identity)
                    prefix = f'https://portion-ingestion.invalid/{asset_id}/'
                    files.update({'dish.webp': foreground, 'background.svg': background})
                    portion = {'schema_version': 1, 'dish_id': dish_id, 'dish_revision_id': revision_id,
                               'width': width, 'height': height,
                               'motion': {'max_yaw_degrees': tilt_degrees, 'max_pitch_degrees': tilt_degrees},
                               'layers': [{'url': prefix + name, 'sha256': digest(files[name]),
                                           'size_bytes': len(files[name]), 'depth': depth}
                                          for name, depth in [('background.svg', 0), ('dish.webp', 1)]]}
                    if composition:
                        portion['composition'] = composition
                        portion['layers'][1]['relief'] = relief
                    if plate is not None:
                        portion['physical_size'] = {'plate': plate, 'source': 'owner',
                            'validation_status': 'pending', 'foreground_sha256': digest(foreground)}
                    break
                if portion is None:
                    reason = reason or 'delivery_budget_exceeded'
        finally:
            rgba.close()
    finally:
        image.close()
    record = {'schema_version': 1, 'asset_id': asset_id, 'provenance': identity,
              'status': 'ready' if portion else 'fallback_retained', 'reason': reason,
              'review': {'status': 'needs_review'}, 'publication': {'eligible': False},
              'fallback': next(iter(files)), 'portion': portion,
              'files': {name: {'sha256': digest(value), 'size_bytes': len(value)} for name, value in files.items()}}
    payload = (json.dumps(record, indent=2) + '\n').encode()
    files['portion-ingestion.json'] = payload
    output_root = Path(output_root)
    output_root.mkdir(parents=True, exist_ok=True)
    final = output_root / asset_id

    def verify_existing():
        if not final.is_dir() or any(not (final / name).is_file() or (final / name).read_bytes() != value for name, value in files.items()):
            raise ExtractionError('Existing ingestion artifact failed integrity verification.')

    if final.exists():
        verify_existing()
        return final, record
    temporary = Path(tempfile.mkdtemp(prefix='.portion-', dir=output_root))
    try:
        for name, value in files.items():
            (temporary / name).write_bytes(value)
        try:
            temporary.rename(final)
        except OSError:
            if not final.exists():
                raise
            verify_existing()
    finally:
        if temporary.exists():
            shutil.rmtree(temporary)
    return final, record


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', type=Path)
    parser.add_argument('--dish-id')
    parser.add_argument('--revision-id')
    parser.add_argument('--capture-evidence')
    parser.add_argument('--mask', type=Path)
    parser.add_argument('--expected-sha256')
    parser.add_argument('--serving-width-mm', type=int, help='Legacy descriptive width; never enables calibrated scale.')
    parser.add_argument('--plate-calibration', type=Path, help='Owner-confirmed JSON plate boundary and dimensions.')
    parser.add_argument('--budget-bytes', type=int, default=MAX_BUDGET)
    parser.add_argument('--output-root', required=True, type=Path)
    parser.add_argument('--batch', type=Path, help='JSON photo ingestion jobs; source paths are relative to source-root.')
    parser.add_argument('--source-root', type=Path)
    args = parser.parse_args(argv)
    try:
        if args.batch:
            if not args.source_root or args.batch.stat().st_size > 100_000:
                raise ExtractionError('Bounded batch and source-root required.')
            jobs = json.loads(args.batch.read_text())['jobs']
            if not isinstance(jobs, list) or not 1 <= len(jobs) <= 100:
                raise ExtractionError('Batch requires 1 to 100 photos.')
            source_root = args.source_root.resolve()
            results = []
            for job in jobs:
                source = (source_root / job['source']).resolve()
                if not source.is_relative_to(source_root):
                    raise ExtractionError('Photo path leaves source-root.')
                directory, record = ingest_dish_photo(input_path=source, dish_id=job['dish_id'],
                    revision_id=job['revision_id'], capture_evidence=job['capture_evidence'],
                    expected_sha256=job.get('sha256'), output_root=args.output_root,
                    budget_bytes=args.budget_bytes, serving_width_mm=job.get('serving_width_mm'), plate_calibration=job.get('plate_calibration'))
                results.append({'source': job['source'], 'directory': str(directory), 'record': record})
            print(json.dumps({'results': results}))
            return 0
        if not all((args.input, args.dish_id, args.revision_id, args.capture_evidence)):
            raise ExtractionError('Input, dish identity, revision and evidence are required.')
        directory, record = ingest_dish_photo(input_path=args.input, dish_id=args.dish_id,
            revision_id=args.revision_id, capture_evidence=args.capture_evidence,
            mask_path=args.mask, expected_sha256=args.expected_sha256,
            budget_bytes=args.budget_bytes, output_root=args.output_root,
            serving_width_mm=args.serving_width_mm,
            plate_calibration=json.loads(read_source(args.plate_calibration)) if args.plate_calibration else None)
        print(json.dumps({'directory': str(directory), **record}))
        return 0
    except (ExtractionError, OSError, ValueError, KeyError, TypeError) as error:
        print(json.dumps({'status': 'failed', 'error': str(error)}))
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
