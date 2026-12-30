"""Bounded private angle-provider protocol. No provider means explicit fallback.

The configured service accepts source image bytes and returns one PNG/JPEG/WebP.
It owns model credentials, spend controls and the durable per-photo receipt. This
adapter never retries a request whose submission outcome is unknown. Deployment must
allowlist the service URL.
"""
import json
import os
import socket
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler
from .errors import ExtractionError
from .job_lock import lock_job
from .spatial import open_layer_image
from .sources import MAX_SOURCE_BYTES

ANGLE_STANDARD = 'three-quarter-45-v3-wide'
PROMPT = 'Create a WIDE SHOT, landscape 4:3 image. The ENTIRE serving board, plate or bowl must be visible, with its complete outer outline surrounded by empty background on ALL FOUR sides. The whole serving arrangement must occupy no more than 75 percent of the image width and 75 percent of its height. Zoom the camera OUT; do not reproduce the close crop of the input photograph. Never let food, chips, bowls or the serving vessel touch the image edges. Use a natural three-quarter perspective approximately 45 degrees above the horizontal tabletop, halfway between eye-level and top-down. Show both the top of the food and the visible front side or rim of its serving vessel. Create this elevated perspective in the generated image itself; do not merely rotate or tilt the original flat photo. Keep the same food and serving vessel from the supplied photo, preserving visible ingredients, quantities, colors, relative proportions and arrangement. Do not substitute a different vessel or add food, garnishes, utensils, decorations or text. Use a plain uniform light gray background suitable for real alpha removal. Never draw a checkerboard or transparency grid. Avoid a dramatic low-angle close-up or exaggerated food height. This is an AI-estimated reference requiring owner review, not a physical measurement.'

# Gateway error codes that owners must see distinctly; everything else is generic.
GATEWAY_REASONS = {
    (429, 'angle_budget_exhausted'): 'angle_budget_exhausted',
    (429, 'angle_retry_limit'): 'angle_retry_limit',
    (409, 'angle_attempt_unavailable'): 'angle_attempt_unavailable',
}


class AngleUnavailable(ExtractionError):
    """Angle step failed with an allowlisted owner-facing reason.

    ``definite`` means the gateway answered (or the request never left this process),
    so the gateway's durable receipt, not this container, decides whether a retry may
    spend. Provider text and gateway bodies beyond the allowlisted code are discarded.
    """
    def __init__(self, reason='angle_normalization_unavailable', definite=False):
        super().__init__('Angle normalization unavailable')
        self.reason, self.definite = reason, definite


def _gateway_reason(error):
    try:
        code = json.loads(error.read(256) or b'{}').get('error')
    except Exception:
        code = None
    return GATEWAY_REASONS.get((error.code, code), 'angle_normalization_unavailable')


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

class AngleProvider:
    def __init__(self, url, token):
        parsed = urlsplit(url)
        if (parsed.scheme != 'https' or not parsed.hostname or parsed.username or
                parsed.password or parsed.query or parsed.fragment or not token):
            raise ExtractionError('Invalid angle provider configuration')
        self.url, self.token = url, token

    def normalize(self, data, request_id):
        request = Request(self.url, data=data, method='POST', headers={
            'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/octet-stream',
            'User-Agent': 'PeekaPlate-Portion-Angle/1.0',
            'Idempotency-Key': f'{ANGLE_STANDARD}:{request_id}', 'X-Angle-Instruction': PROMPT})
        try:
            with build_opener(NoRedirect()).open(request, timeout=90) as response:
                if response.status != 200:
                    raise AngleUnavailable(definite=True)
                result = response.read(MAX_SOURCE_BYTES + 1)
        except AngleUnavailable:
            raise
        except HTTPError as error:
            raise AngleUnavailable(_gateway_reason(error), definite=True) from None
        except URLError as error:
            # Refused or unresolvable before sending; a timeout or reset stays ambiguous.
            sent = not isinstance(error.reason, (ConnectionRefusedError, socket.gaierror))
            raise AngleUnavailable(definite=not sent) from None
        except Exception:
            raise AngleUnavailable() from None
        try:
            if not result or len(result) > MAX_SOURCE_BYTES:
                raise ValueError('Invalid provider image')
            _, _, image = open_layer_image(result)
            image.close()
            return result
        except Exception:
            # The gateway answered; its receipt replays or re-reserves this result.
            raise AngleUnavailable(definite=True) from None

def configured_provider():
    url = os.environ.get('PORTION_ANGLE_SERVICE_URL', '')
    token = os.environ.get('PORTION_ANGLE_SERVICE_TOKEN', '')
    return AngleProvider(url, token) if url and token else None

class CachedAngleProvider:
    """One local submission marker per source; unknown submissions are never retried.

    A definite failure clears the marker so an owner retry reaches the gateway, whose
    durable receipt decides whether it may spend. An ambiguous one keeps the marker.
    """
    def __init__(self, provider, root):
        self.provider, self.root = provider, root

    def normalize(self, data, request_id):
        import hashlib
        if not self.provider:
            raise AngleUnavailable(definite=True)
        self.root.mkdir(parents=True, exist_ok=True)
        directory = self.root / request_id
        directory.mkdir(exist_ok=True)
        with (directory / 'lock').open('a') as lock:
            lock_job(lock, wait=True)
            record = directory / 'attempt.json'
            output = directory / 'reference.image'
            if record.exists():
                state = json.loads(record.read_text())
                if state.get('status') != 'ready':
                    raise AngleUnavailable('angle_attempt_unavailable')
                result = output.read_bytes()
                if hashlib.sha256(result).hexdigest() != state['sha256']:
                    raise ExtractionError('Cached angle integrity failure')
                return result
            record.write_text(json.dumps({'status': 'submitting'}))
            try:
                result = self.provider.normalize(data, request_id)
            except Exception as error:
                if getattr(error, 'definite', False):
                    record.unlink(missing_ok=True)
                raise
            output.write_bytes(result)
            record.write_text(json.dumps({'status': 'ready', 'sha256': hashlib.sha256(result).hexdigest()}))
            return result
