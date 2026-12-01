"""Bounded private angle-provider protocol. No provider means explicit fallback.

The configured service accepts source image bytes and returns one PNG/JPEG/WebP.
It owns model credentials and spend controls. This adapter never retries a request
whose submission outcome is unknown. Deployment must allowlist the service URL.
"""
import os
from urllib.parse import urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler
from .errors import ExtractionError
from .spatial import open_layer_image
from .sources import MAX_SOURCE_BYTES

ANGLE_STANDARD = 'three-quarter-35-v1'
PROMPT = 'Render the same dish from the supplied photo as a natural three-quarter view, approximately 35 degrees above the horizontal tabletop. Preserve the food identity, visible ingredient quantities, colors, arrangement and relative proportions. Preserve the original plate, bowl or serving board and its outline; do not replace it with a different vessel. Show the complete serving vessel and all food, centered, with at least 8% empty margin on every side. Never crop the plate, serving board, food or side bowls. Use a plain uniform neutral background suitable for background removal. Never draw a checkerboard, transparency grid, text, utensils or decorations. Do not add ingredients, garnishes, extra servings or exaggerated food height. Keep natural lighting and perspective; avoid a top-down view or a dramatic low-angle close-up. This is an AI-estimated reference for owner review, not a physical measurement.'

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
            'Idempotency-Key': request_id, 'X-Angle-Instruction': PROMPT})
        try:
            with build_opener(NoRedirect()).open(request, timeout=90) as response:
                if response.status != 200:
                    raise ValueError('Provider unavailable')
                result = response.read(MAX_SOURCE_BYTES + 1)
            if not result or len(result) > MAX_SOURCE_BYTES:
                raise ValueError('Invalid provider image')
            _, _, image = open_layer_image(result)
            image.close()
            return result
        except Exception:
            raise ExtractionError('Angle normalization unavailable') from None

def configured_provider():
    url = os.environ.get('PORTION_ANGLE_SERVICE_URL', '')
    token = os.environ.get('PORTION_ANGLE_SERVICE_TOKEN', '')
    return AngleProvider(url, token) if url and token else None

class CachedAngleProvider:
    """One durable submission per source; unknown submissions are never retried."""
    def __init__(self, provider, root):
        self.provider, self.root = provider, root

    def normalize(self, data, request_id):
        import fcntl
        import hashlib
        import json
        if not self.provider:
            raise ExtractionError('Angle normalization unavailable')
        self.root.mkdir(parents=True, exist_ok=True)
        directory = self.root / request_id
        directory.mkdir(exist_ok=True)
        with (directory / 'lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            record = directory / 'attempt.json'
            output = directory / 'reference.image'
            if record.exists():
                state = json.loads(record.read_text())
                if state.get('status') != 'ready':
                    raise ExtractionError('Angle submission requires reconciliation')
                result = output.read_bytes()
                if hashlib.sha256(result).hexdigest() != state['sha256']:
                    raise ExtractionError('Cached angle integrity failure')
                return result
            record.write_text(json.dumps({'status': 'submitting'}))
            result = self.provider.normalize(data, request_id)
            output.write_bytes(result)
            record.write_text(json.dumps({'status': 'ready', 'sha256': hashlib.sha256(result).hexdigest()}))
            return result
