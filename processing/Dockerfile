FROM ghcr.io/astral-sh/uv:0.12.10@sha256:2bb3ebca0a796a155094a27773d290c4b074572e6107f171d88d086682fd2500 AS uv
FROM python:3.12.14-slim-bookworm@sha256:392307d22300de8b5986851a12d9176dfc0fc073e65bf6523ebd7dcbeb23564e
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_LINK_MODE=copy PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 U2NET_HOME=/app/models
WORKDIR /app
COPY pyproject.toml uv.lock README.md ./
COPY src ./src
ARG INCLUDE_ISNET=0
RUN uv sync --frozen --extra service --extra cutout --no-dev --no-editable --no-cache \
    && /app/.venv/bin/python -c "from rembg.sessions.u2netp import U2netpSession; U2netpSession.download_models()" \
    && printf '%s  %s\n' \
        '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8' '/app/models/u2netp.onnx' \
        | sha256sum -c - \
    && if [ "$INCLUDE_ISNET" = "1" ]; then \
        /app/.venv/bin/python -c "from rembg.sessions.dis_general_use import DisSession; DisSession.download_models()" \
        && printf '%s  %s\n' \
            '60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a' '/app/models/isnet-general-use.onnx' \
            | sha256sum -c - \
        && chmod 0444 /app/models/isnet-general-use.onnx; \
    fi \
    && /app/.venv/bin/python -c "import hashlib, urllib.request; from pathlib import Path; from peekaplate_processing.portion_depth import MODEL_URL, MODEL_SHA; data=urllib.request.urlopen(MODEL_URL, timeout=120).read(); assert hashlib.sha256(data).hexdigest() == MODEL_SHA; Path('/app/models/depth-anything-v2-small.onnx').write_bytes(data)" \
    && chmod 0444 /app/models/depth-anything-v2-small.onnx \
    && chmod 0555 /app/models && chmod 0444 /app/models/u2netp.onnx \
    && useradd --uid 10001 --create-home extractor
USER extractor
EXPOSE 8080
CMD ["/app/.venv/bin/uvicorn", "peekaplate_processing.service:create_app", "--factory", "--host", "0.0.0.0", "--port", "8080", "--workers", "1", "--no-access-log", "--limit-concurrency", "4"]
