"""Private upload adapter, registered on the existing authenticated review service."""
import base64
import json
import tempfile
import threading
from pathlib import Path
from uuid import UUID

from fastapi import Request
from starlette.concurrency import run_in_threadpool
from peekaplate_processing.portion_ingestion import ingest_dish_photo
from peekaplate_processing.sources import MAX_SOURCE_BYTES


# Concurrent jobs per container. Production/captured uploads remain pinned to u2netp.
# Historical 63a2ff40 ISNet+depth runs peaked near 2.46 GiB cgroup RAM under standard-1 (4 GiB);
# current ISNet capacity qualification remains pending (docs/isnet-hybrid-benchmark.md).
PROCESSING_SLOTS = 2


def register_portion_routes(app, *, authorized, reply, root, retain_artifacts=True, processor=ingest_dish_photo, slots=PROCESSING_SLOTS):
    slots = threading.BoundedSemaphore(slots)

    @app.post('/v1/portion-uploads/{dish_id}/{revision_id}')
    async def upload(dish_id: UUID, revision_id: UUID, request: Request):
        if not authorized(request):
            return reply({'error': 'unauthorized'}, 401)
        compose = request.headers.get('x-portion-composition') == '1'
        raw_width = request.headers.get('x-serving-width-mm')
        if raw_width is not None and (not raw_width.isascii() or not raw_width.isdigit() or len(raw_width) > 4 or not 30 <= int(raw_width) <= 1000):
            return reply({'error': 'invalid_serving_width'}, 422)
        serving_width = int(raw_width) if raw_width is not None else None
        raw_plate = request.headers.get('x-plate-calibration')
        try:
            if raw_plate is not None and len(raw_plate) > 2048:
                return reply({'error': 'calibration_too_large'}, 413)
            plate = json.loads(raw_plate) if raw_plate is not None else None
        except ValueError:
            return reply({'error': 'invalid_plate_calibration'}, 422)
        if not slots.acquire(blocking=False):
            return reply({'error': 'busy'}, 429)
        try:
            body = bytearray()
            async for chunk in request.stream():
                if len(body) + len(chunk) > (32_100_000 if compose else MAX_SOURCE_BYTES):
                    return reply({'error': 'request_too_large'}, 413)
                body.extend(chunk)
            if not body:
                return reply({'error': 'empty_photo'}, 422)
            def process():
                scratch_root = None
                if not retain_artifacts:
                    root.mkdir(parents=True, exist_ok=True)
                    scratch_root = root
                with tempfile.TemporaryDirectory(prefix='portion-upload-', dir=scratch_root) as temporary:
                    workdir = Path(temporary)
                    source = workdir / 'photo'
                    options = {}
                    source_bytes = body
                    if compose:
                        payload = json.loads(body)
                        source_bytes = base64.b64decode(payload['source'], validate=True)
                        if not source_bytes or len(source_bytes) > MAX_SOURCE_BYTES:
                            raise ValueError('Invalid source')
                        from peekaplate_processing.angle_normalization import configured_provider, CachedAngleProvider
                        options = {'normalize_angle': True}
                        if payload.get('use_original_angle') is True:
                            if payload.get('reference'):
                                raise ValueError('Conflicting angle references')
                            options['use_original_angle'] = True
                        elif not payload.get('reference'):
                            options['angle_provider'] = CachedAngleProvider(configured_provider(), root / 'angle-cache')
                        if payload.get('reference'):
                            reference_bytes = base64.b64decode(payload['reference'], validate=True)
                            if not reference_bytes or len(reference_bytes) > MAX_SOURCE_BYTES:
                                raise ValueError('Invalid reference')
                            reference = workdir / 'reference'
                            reference.write_bytes(reference_bytes)
                            options.update(reference_path=reference, reference_photo_id=payload['reference_photo_id'])
                    source.write_bytes(source_bytes)
                    output_root = (root if retain_artifacts else workdir) / 'portions'
                    directory, record = processor(input_path=source, dish_id=dish_id,
                        revision_id=revision_id, output_root=output_root,
                        capture_evidence='Private local photo upload; review required',
                        serving_width_mm=serving_width, plate_calibration=plate,
                        allow_eval_isnet=False, **options)
                    # Delivery is bounded by the 180KB portion contract. Never expose disk paths.
                    layers = {}
                    if record['portion']:
                        for layer in record['portion']['layers']:
                            name = layer['url'].rsplit('/', 1)[-1]
                            layers[layer['url']] = base64.b64encode((directory / name).read_bytes()).decode('ascii')
                    return {'status': record['status'], 'reason': record['reason'],
                        'portion': record['portion'], 'layers': layers,
                        'review_status': 'needs_review', 'publication_eligible': False}
            try:
                return reply(await run_in_threadpool(process))
            except Exception as error:
                # Container logs get the exception class only: no paths, bytes or provider text.
                print(json.dumps({'event': 'portion_processing_failed', 'error': type(error).__name__}), flush=True)
                return reply({'error': 'photo_processing_failed'}, 422)
        finally:
            slots.release()
