import { createHash } from 'node:crypto';
import { fileURLToPath, URL } from 'node:url';
import { Hono } from 'hono';
import type { Client } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unstable_dev } from 'wrangler';
import type { Bindings } from './index';
import { IngestionError } from './ingestion/repository';
import { registerOwnerMenuRoutes } from './owner-menu-routes';
import {
  approvePrivatePortion,
  busyRetrySchedule,
  exportApprovedPrivatePortion,
  PENDING_PORTION_TTL_MS,
  PortionProcessingError,
  previewKey,
  privatePreviewImage,
  privatePreviewSurface,
  processPrivateDishPhoto,
  readPrivatePortion,
  readPrivatePortionApproval,
} from './owner-portion-preview';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const source = new TextEncoder().encode('synthetic-source');
const sourceHash = createHash('sha256').update(source).digest('hex');
const noCutout = { publication_eligible: false, status: 'fallback_retained', portion: null };
const bgBytes = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
);
const fgBytes = new TextEncoder().encode('synthetic-foreground-webp');
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const bgHash = sha(bgBytes);
const fgHash = sha(fgBytes);

function readyPayload() {
  const bgUrl = 'https://layers.example.test/bg.svg';
  const fgUrl = 'https://layers.example.test/dish.webp';
  return {
    publication_eligible: false,
    status: 'needs_review',
    portion: {
      schema_version: 1 as const,
      dish_id: id(2),
      dish_revision_id: id(3),
      composition: {
        schema_version: 1 as const,
        source_sha256: sourceHash,
        reference_sha256: sha(new TextEncoder().encode('synthetic-normalized-reference')),
        normalization: 'generated' as const,
        geometry_is_estimated: true as const,
      },
      width: 800,
      height: 600,
      layers: [
        { url: bgUrl, sha256: bgHash, size_bytes: bgBytes.byteLength, depth: 0 },
        {
          url: fgUrl,
          sha256: fgHash,
          size_bytes: fgBytes.byteLength,
          depth: 1,
          relief: {
            model: 'depth-anything-v2-small' as const,
            model_sha256:
              'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c' as const,
            grid_size: 33 as const,
            samples: Array(1089).fill(200) as number[],
          },
        },
      ],
    },
    layers: {
      [bgUrl]: Buffer.from(bgBytes).toString('base64'),
      [fgUrl]: Buffer.from(fgBytes).toString('base64'),
    },
  };
}

function fixture(overrides: Partial<Bindings> = {}, failed = false) {
  const values = new Map<string, Uint8Array>([['source', source]]);
  if (failed)
    values.set(
      `${previewKey(id(1), id(2), id(3), sourceHash)}/record.json`,
      new TextEncoder().encode(
        JSON.stringify({
          status: 'failed',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          message: 'Previous processing failed',
        }),
      ),
    );
  const put = vi.fn(
    async (
      key: string,
      value: string | ArrayBuffer | ArrayBufferView,
      opts?: { onlyIf?: { etagDoesNotMatch?: string; etagMatches?: string } },
    ) => {
      const current = values.get(key);
      if (opts?.onlyIf?.etagDoesNotMatch === '*' && current) return null;
      if (opts?.onlyIf?.etagMatches && (!current || opts.onlyIf.etagMatches !== sha(current)))
        return null;
      const bytes =
        typeof value === 'string'
          ? new TextEncoder().encode(value)
          : value instanceof ArrayBuffer
            ? new Uint8Array(value)
            : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      values.set(key, bytes);
      return { etag: sha(bytes) };
    },
  );
  return {
    env: {
      EXTRACTION_SERVICE_URL: 'https://extract.example.test/',
      EXTRACTION_SERVICE_SECRET: 'test-only-service',
      ...overrides,
    } as Bindings,
    bucket: {
      get: vi.fn(async (key: string) => {
        const bytes = values.get(key);
        return bytes
          ? {
              etag: sha(bytes),
              size: bytes.byteLength,
              arrayBuffer: async () => Uint8Array.from(bytes).buffer,
            }
          : null;
      }),
      put,
      delete: vi.fn(async (key: string) => {
        values.delete(key);
      }),
    } as unknown as NonNullable<Bindings['INGESTION_REPORTS_BUCKET']>,
    venueId: id(1),
    draftId: id(2),
    photoId: id(3),
    sourceKey: 'source',
    sourceHash,
    sourceSize: source.byteLength,
  };
}

function portionApp() {
  const app = new Hono<{ Bindings: Bindings }>();
  const photoRow = {
    id: id(3),
    tenant_id: id(1),
    draft_id: id(2),
    storage_key: 'source',
    content_type: 'image/png',
    size_bytes: source.byteLength,
    source_hash: sourceHash,
    verification_status: 'not_verified',
  };
  const fakeClient = {
    query: vi.fn(async (sql: string) => {
      if (sql.includes('FROM app_private.staff_membership'))
        return { rows: [{ permission: 'owner' }] };
      if (sql.includes('FROM app_private.dish_draft_photo')) return { rows: [photoRow] };
      return { rows: [] };
    }),
  } as unknown as Client;
  registerOwnerMenuRoutes(app, {
    verify: async () => id(4),
    authorizeVenue: async () => {},
    database: async (_env, work) => work(fakeClient),
  });
  app.onError((error, c) => {
    if (error instanceof IngestionError) return c.json({ error: error.code }, error.status as any);
    return c.json({ error: 'service_unavailable' }, 503);
  });
  return app;
}

// Only the in-flight marker and a typed failure record are written; no layers.
function expectOnlyFailureStored(
  input: ReturnType<typeof fixture>,
  reason: string,
  composition?: { reference_photo_id?: string },
) {
  const key = previewKey(id(1), id(2), id(3), sourceHash, composition);
  const put = input.bucket.put as unknown as ReturnType<typeof vi.fn>;
  expect(put.mock.calls.map((call) => call[0])).toEqual([
    `${key}/record.json`,
    `${key}/record.json`,
  ]);
  expect(JSON.parse(String(put.mock.calls[1]?.[1]))).toMatchObject({
    status: 'failed',
    failureReason: reason,
  });
  expect(input.bucket.delete).not.toHaveBeenCalled();
  expect(put.mock.calls[1]?.[2]).toMatchObject({ onlyIf: { etagMatches: expect.any(String) } });
}

// Narrow to a finished run; a fresh pending marker from another request is never expected here.
async function processOnce(input: Parameters<typeof processPrivateDishPhoto>[0]) {
  const record = await processPrivateDishPhoto(input);
  if (record.status === 'processing') throw new Error('unexpected_processing');
  return record;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe('private portion service transport', () => {
  it('uses Worker-supported redirects through both production portion hops and rejects redirects', async () => {
    const worker = await unstable_dev(
      fileURLToPath(new URL('./owner-portion-preview.workerd-harness.ts', import.meta.url)),
      {
        config: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
        local: true,
        ip: '127.0.0.1',
        port: 0,
        inspectorPort: 0,
        logLevel: 'error',
        experimental: {
          disableExperimentalWarning: true,
          forceLocal: true,
          watch: false,
          disableDevRegistry: true,
        },
      },
    );
    try {
      const response = await worker.fetch('http://fixture.test/');
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        status: 'failed',
        requests: 1,
        containerRequests: 1,
      });
      const redirected = await worker.fetch('http://fixture.test/?redirect=1');
      expect(redirected.status).toBe(502);
      expect(await redirected.json()).toEqual({ requests: 1, containerRequests: 1 });
    } finally {
      await worker.stop();
    }
  }, 30_000);
  it('reuses the authenticated extraction host when no separate service is configured', async () => {
    const fetcher = vi.fn(async () => Response.json(noCutout));
    vi.stubGlobal('fetch', fetcher);
    await expect(
      processPrivateDishPhoto(
        fixture({ EXTRACTION_SERVICE_URL: 'https://extract.example.test/extract' }),
      ),
    ).resolves.toMatchObject({ status: 'failed' });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, options] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.href).toBe(`https://extract.example.test/v1/portion-uploads/${id(2)}/${id(3)}`);
    expect(options).toMatchObject({
      method: 'POST',
      redirect: 'manual',
      headers: { Authorization: 'Bearer test-only-service' },
    });
  });
  it.each([
    { PORTION_SERVICE_URL: 'https://portion.example.test/' },
    { PORTION_SERVICE_SECRET: 'other-secret' },
  ])('rejects a partial dedicated service configuration', async (settings) => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    await expect(processPrivateDishPhoto(fixture(settings))).rejects.toThrow(
      'portion_service_unavailable',
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('uses an explicit complete service pair without mixing credentials', async () => {
    const fetcher = vi.fn(async () => Response.json(noCutout));
    vi.stubGlobal('fetch', fetcher);
    await processOnce(
      fixture({
        PORTION_SERVICE_URL: 'https://portion.example.test/',
        PORTION_SERVICE_SECRET: 'dedicated-test',
      }),
    );
    const [url, options] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.hostname).toBe('portion.example.test');
    expect(options.headers).toMatchObject({ Authorization: 'Bearer dedicated-test' });
  });
  it('allows a deliberate retry after a cached processing failure', async () => {
    const fetcher = vi.fn(async () => Response.json(noCutout));
    vi.stubGlobal('fetch', fetcher);
    await processOnce(fixture({}, true));
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('does not reuse an original-angle cache for explicit automatic generation', async () => {
    const input = fixture();
    const original = readyPayload();
    let payload: unknown = {
      ...original,
      portion: {
        ...original.portion,
        composition: {
          ...original.portion.composition,
          normalization: 'original',
          reference_sha256: sourceHash,
        },
      },
    };
    const fetcher = vi.fn(async () => Response.json(payload));
    vi.stubGlobal('fetch', fetcher);
    const originalRecord = await processOnce({
      ...input,
      composition: { useOriginalAngle: true },
    });
    const key = previewKey(id(1), id(2), id(3), sourceHash, {});
    const surface = await privatePreviewSurface(input.bucket, key, originalRecord);
    await approvePrivatePortion(
      input.bucket,
      key,
      id(4),
      surface!.reviewToken,
      surface!.reviewToken,
    );
    payload = readyPayload();
    const generated = await processOnce({
      ...input,
      composition: { requireGeneratedAngle: true },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(generated.portion?.composition?.normalization).toBe('generated');
    expect(
      await readPrivatePortionApproval(
        input.bucket,
        previewKey(id(1), id(2), id(3), sourceHash, {}, 3),
        generated,
      ),
    ).toBeNull();
    expect(await readPrivatePortion(input.bucket, key)).toEqual(originalRecord);
    expect(await readPrivatePortionApproval(input.bucket, key, originalRecord)).not.toBeNull();
  });

  it('bounds the response before parsing or storing it', async () => {
    const input = fixture();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(' '.repeat(300_001))),
    );
    await expect(processPrivateDishPhoto(input)).rejects.toThrow('processor_response_too_large');
    expectOnlyFailureStored(input, 'processing_failed');
  });
  it('keeps the deadline active while waiting for the response body', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (_url: URL, options: RequestInit) =>
          new Response(
            new ReadableStream({
              start(controller) {
                options.signal!.addEventListener('abort', () =>
                  controller.error(new Error('aborted')),
                );
              },
            }),
          ),
      ),
    );
    const pending = processPrivateDishPhoto(fixture()).then(
      () => null,
      (error) => error,
    );
    await vi.advanceTimersByTimeAsync(320_000);
    expect(await pending).toMatchObject({ message: 'aborted' });
  });
  it('registers portion processing with executionCtx.waitUntil so client abort does not drop R2 persistence', async () => {
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(noCutout)),
    );
    const waitUntil = vi.fn();
    const res = await app.request(
      `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`,
      { method: 'POST', headers: { Authorization: 'Bearer staff-token' } },
      base.env as Bindings,
      { waitUntil, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext,
    );
    expect(res.status).toBe(200);
    expect(waitUntil).toHaveBeenCalledOnce();
    await waitUntil.mock.calls[0]?.[0];
    expect(base.bucket.put).toHaveBeenCalledWith(
      `${previewKey(id(1), id(2), id(3), sourceHash, {})}/record.json`,
      expect.stringContaining('"status":"failed"'),
      { onlyIf: { etagMatches: expect.any(String) } },
    );
  });
  it.each([false, true])(
    'claims one run for simultaneous requests, including a stale marker (%s)',
    async (stale) => {
      const input = fixture();
      const key = previewKey(id(1), id(2), id(3), sourceHash);
      if (stale)
        await input.bucket.put(
          key + '/record.json',
          JSON.stringify({
            status: 'processing',
            dish_id: id(2),
            draft_revision_id: id(3),
            photo_sha256: sourceHash,
            started_at: new Date(1).toISOString(),
          }),
        );
      const fetcher = vi.fn(async () => Response.json(readyPayload()));
      vi.stubGlobal('fetch', fetcher);
      const result = await Promise.all([
        processPrivateDishPhoto(input),
        processPrivateDishPhoto(input),
      ]);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(result.map((r) => r.status).sort()).toEqual(['needs_review', 'processing']);
      expect(await readPrivatePortion(input.bucket, key)).toMatchObject({ status: 'needs_review' });
    },
  );
  it.each(['success', 'failure'])(
    'cannot overwrite a replacement claim during the final %s write',
    async (outcome) => {
      const input = fixture();
      const path = previewKey(id(1), id(2), id(3), sourceHash) + '/record.json';
      const newer = JSON.stringify({
        status: 'processing',
        dish_id: id(2),
        draft_revision_id: id(3),
        photo_sha256: sourceHash,
        started_at: new Date(Date.now() + 5000).toISOString(),
      });
      const put = input.bucket.put.bind(input.bucket);
      let superseded = false;
      input.bucket.put = async (key, value, options) => {
        if (
          !superseded &&
          key === path &&
          typeof value === 'string' &&
          JSON.parse(value).status !== 'processing'
        ) {
          superseded = true;
          await put(path, newer);
        }
        return put(key, value, options);
      };
      vi.stubGlobal('fetch', async () =>
        outcome === 'success' ? Response.json(readyPayload()) : new Response(null, { status: 400 }),
      );
      await processPrivateDishPhoto(input).catch(() => null);
      expect(superseded).toBe(true);
      expect(new TextDecoder().decode(await (await input.bucket.get?.(path))?.arrayBuffer())).toBe(
        newer,
      );
    },
  );
  it('leaves a newer run intact when a superseded processor finishes', async () => {
    const input = fixture();
    const key = previewKey(id(1), id(2), id(3), sourceHash);
    const marker = key + '/record.json';
    const newer = JSON.stringify({
      status: 'processing',
      dish_id: id(2),
      draft_revision_id: id(3),
      photo_sha256: sourceHash,
      started_at: new Date(Date.now() + 1000).toISOString(),
    });
    vi.stubGlobal('fetch', async () => {
      await input.bucket.put(marker, newer);
      return Response.json(readyPayload());
    });
    await expect(processPrivateDishPhoto(input)).rejects.toThrow();
    expect(await readPrivatePortion(input.bucket, key)).toBeNull();
    expect(new TextDecoder().decode(await (await input.bucket.get?.(marker))?.arrayBuffer())).toBe(
      newer,
    );
  });
  it('answers a retry during an in-flight generation with processing instead of a second run', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    const fetcher = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => resolve(Response.json(readyPayload())), 29_000);
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    const waitUntil = vi.fn();
    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion?reference=generated`;
    const headers = { Authorization: 'Bearer staff-token' };
    const context = {
      waitUntil,
      passThroughOnException: () => {},
      props: {},
    } as unknown as ExecutionContext;
    const disconnect = new AbortController();
    void Promise.resolve(
      app.request(url, { method: 'POST', headers, signal: disconnect.signal }, base.env, context),
    ).catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledOnce();
    disconnect.abort();
    // After a reload the console reads the photo without ?reference and still finds the run.
    const read = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    await expect((await app.request(read, { headers }, base.env)).json()).resolves.toMatchObject({
      portionReview: { status: 'processing', dish_id: id(2), reviewToken: null },
    });
    const retry = await app.request(url, { method: 'POST', headers }, base.env, context);
    expect(retry.status).toBe(202);
    await expect(retry.json()).resolves.toMatchObject({ portionReview: { status: 'processing' } });
    expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(29_000);
    await waitUntil.mock.calls[0]?.[0];
    await expect((await app.request(read, { headers }, base.env)).json()).resolves.toMatchObject({
      portionReview: { status: 'needs_review', foreground_sha256: fgHash, approved: false },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('reports a run cut off before its record was written as interrupted', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const base = fixture({ APP_ENV: 'staging', OWNER_WORKFLOW_ENABLED: 'true' });
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    const key = previewKey(id(1), id(2), id(3), sourceHash, {}, 3);
    await base.bucket.put(
      `${key}/record.json`,
      JSON.stringify({
        status: 'processing',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        started_at: new Date().toISOString(),
      }),
    );
    const read = () =>
      app.request(
        `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`,
        { headers: { Authorization: 'Bearer staff-token' } },
        base.env,
      );
    expect(PENDING_PORTION_TTL_MS).toBe(360_000);
    await expect((await read()).json()).resolves.toMatchObject({
      portionReview: { status: 'processing' },
    });
    await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS - 1);
    await expect((await read()).json()).resolves.toMatchObject({
      portionReview: { status: 'processing' },
    });
    await vi.advanceTimersByTimeAsync(1);
    await expect((await read()).json()).resolves.toMatchObject({
      portionReview: { status: 'failed', failureReason: 'processing_interrupted' },
    });
    await vi.advanceTimersByTimeAsync(1);
    await expect((await read()).json()).resolves.toMatchObject({
      portionReview: { status: 'failed', failureReason: 'processing_interrupted' },
    });
  });
  it('persists, logs and returns the reason for a hard processor failure', async () => {
    const app = portionApp();
    const base = fixture({ APP_ENV: 'staging', OWNER_WORKFLOW_ENABLED: 'true' });
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: 'photo_processing_failed' }, { status: 422 })),
    );
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion?reference=generated`;
    const headers = { Authorization: 'Bearer staff-token' };
    const failed = await app.request(url, { method: 'POST', headers }, base.env);
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({
      error: 'portion_processing_unavailable',
      failureReason: 'processing_failed',
    });
    expect(log).toHaveBeenCalledWith(
      JSON.stringify({
        event: 'portion_failed',
        stage: 'processor',
        reason: 'processing_failed',
        upstreamStatus: 422,
      }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain(id(1));
    log.mockRestore();
    const reopened = await app.request(
      `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`,
      { headers },
      base.env,
    );
    await expect(reopened.json()).resolves.toMatchObject({
      portionReview: { status: 'failed', failureReason: 'processing_failed', reviewToken: null },
    });
  });
  it('waits at least 90s with jitter for a busy processor, then records processor_busy', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const input = fixture();
    const fetcher = vi.fn(async () => Response.json({ error: 'busy' }, { status: 429 }));
    vi.stubGlobal('fetch', fetcher);
    const started = Date.now();
    const outcome = processPrivateDishPhoto(input).then(
      () => null,
      (error: PortionProcessingError) => error,
    );
    await vi.advanceTimersByTimeAsync(130_000);
    const error = await outcome;
    expect(error).toBeInstanceOf(PortionProcessingError);
    expect(error).toMatchObject({
      reason: 'processor_busy',
      stage: 'processor',
      upstreamStatus: 429,
    });
    expect(fetcher).toHaveBeenCalledTimes(11);
    expect(Date.now() - started).toBeGreaterThanOrEqual(90_000);
    expectOnlyFailureStored(input, 'processor_busy');
    vi.mocked(Math.random).mockRestore();
  });
  it('spreads busy retries between about 93s and 127s, inside the 320s deadline', () => {
    const total = (random: number) =>
      busyRetrySchedule(() => random).reduce((sum, delay) => sum + delay, 0);
    expect(total(0)).toBeGreaterThanOrEqual(90_000);
    expect(total(1)).toBeLessThanOrEqual(130_000);
    expect(new Set(busyRetrySchedule(() => 0)).size).toBe(10);
  });
  it('records an unavailable service and a timeout with their own reasons', async () => {
    const unconfigured = fixture({ EXTRACTION_SERVICE_URL: '' });
    await expect(processPrivateDishPhoto(unconfigured)).rejects.toMatchObject({
      reason: 'service_unavailable',
      stage: 'config',
    });
    expectOnlyFailureStored(unconfigured, 'service_unavailable');
    vi.useFakeTimers();
    const slow = fixture();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: URL, options: RequestInit) =>
          new Promise<Response>((_resolve, reject) =>
            options.signal!.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
      ),
    );
    const outcome = processPrivateDishPhoto(slow).then(
      () => null,
      (error: PortionProcessingError) => error,
    );
    await vi.advanceTimersByTimeAsync(320_000);
    expect(await outcome).toMatchObject({ reason: 'processing_timeout', stage: 'processor' });
    expectOnlyFailureStored(slow, 'processing_timeout');
  });
  it('reads cached preview approval without re-invoking processing', async () => {
    const app = portionApp();
    const input = fixture({ APP_ENV: 'staging', OWNER_WORKFLOW_ENABLED: 'true' });
    input.env.INGESTION_REPORTS_BUCKET = input.bucket;
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);
    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const absent = await app.request(url, { headers }, input.env);
    expect(absent.status).toBe(404);
    expect(absent.headers.get('Cache-Control')).toBe('no-store');

    await processOnce({ ...input, composition: {} });
    const before = await app.request(url, { headers }, input.env);
    expect(before.status).toBe(200);
    const beforeBody = (await before.json()) as { portionReview: { reviewToken: string } };
    expect(beforeBody).toMatchObject({
      portionReview: { status: 'needs_review', approved: false },
    });

    const oldClient = await app.request(
      `${url}/approve`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedPortionSha256: beforeBody.portionReview.reviewToken }),
      },
      input.env,
    );
    expect(oldClient.status).toBe(409);
    const approval = await app.request(
      `${url}/approve`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedPortionSha256: beforeBody.portionReview.reviewToken,
          surfaceReviewToken: beforeBody.portionReview.reviewToken,
        }),
      },
      input.env,
    );
    expect(approval.status).toBe(200);
    const after = await app.request(url, { headers }, input.env);
    expect(after.status).toBe(200);
    await expect(after.json()).resolves.toMatchObject({
      portionReview: { status: 'needs_review', approved: true },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('re-checks R2 during 429 busy backoff and returns the saved record without a second container call', async () => {
    const input = fixture();
    const key = previewKey(id(1), id(2), id(3), sourceHash);
    const payload = readyPayload();
    const fetcher = vi.fn(async () => {
      setTimeout(() => {
        void input.bucket.put(
          `${key}/record.json`,
          JSON.stringify({
            status: 'needs_review',
            photo_sha256: sourceHash,
            dish_id: id(2),
            draft_revision_id: id(3),
            foreground_sha256: fgHash,
            foreground_size: fgBytes.byteLength,
            portion: payload.portion,
          }),
        );
      }, 1);
      return new Response(JSON.stringify({ error: 'busy' }), { status: 429 });
    });
    vi.stubGlobal('fetch', fetcher);
    const record = await processOnce({ ...input, busyRetryDelaysMs: [15, 15] });
    expect(record).toMatchObject({
      status: 'needs_review',
      foreground_sha256: fgHash,
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('retries after 429 busy when R2 stays empty and persists once the container slot frees', async () => {
    const input = fixture();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'busy' }), { status: 429 }))
      .mockResolvedValueOnce(Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);
    const record = await processOnce({ ...input, busyRetryDelaysMs: [5, 5] });
    expect(record).toMatchObject({
      status: 'needs_review',
      foreground_sha256: fgHash,
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    await expect(
      readPrivatePortion(input.bucket, previewKey(id(1), id(2), id(3), sourceHash)),
    ).resolves.toMatchObject({
      status: 'needs_review',
      foreground_sha256: fgHash,
    });
  });
});

describe('composed portion review', () => {
  it('verifies every layer for the preview, approval and export', async () => {
    const input = fixture();
    const payload = readyPayload();
    const extra = new TextEncoder().encode('synthetic-second-foreground');
    const url = 'https://layers.example.test/second.webp';
    payload.portion.layers.push({ url, sha256: sha(extra), size_bytes: extra.length, depth: 0.5 });
    (payload.layers as Record<string, string>)[url] = Buffer.from(extra).toString('base64');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(payload)),
    );
    const record = await processOnce({ ...input, composition: {} });
    const key = previewKey(id(1), id(2), id(3), sourceHash, {});
    expect(JSON.stringify(record).length).toBeGreaterThan(4096);
    await expect(readPrivatePortion(input.bucket, key)).resolves.toEqual(record);
    const surface = await privatePreviewSurface(input.bucket, key, record);
    expect(surface?.portion.layers[1]?.relief?.samples).toHaveLength(1089);
    expect(surface?.layers).toHaveLength(3);
    const preview = new TextDecoder().decode(
      (await privatePreviewImage(input.bucket, key, record))!,
    );
    expect(preview.match(/<image /g)).toHaveLength(3);
    expect(preview.indexOf(Buffer.from(extra).toString('base64'))).toBeLessThan(
      preview.indexOf(Buffer.from(fgBytes).toString('base64')),
    );
    await expect(
      approvePrivatePortion(input.bucket, key, id(4), surface!.reviewToken),
    ).rejects.toThrow('surface_review_required');
    await approvePrivatePortion(
      input.bucket,
      key,
      id(4),
      surface!.reviewToken,
      surface!.reviewToken,
    );
    const exported = await exportApprovedPrivatePortion(input.bucket, key);
    expect(exported.layers.map((layer) => layer.name)).toEqual([
      'background.svg',
      'layer-1.webp',
      'layer-2.webp',
    ]);
    await input.bucket.put(`${key}/layer-2.webp`, new Uint8Array([0]).buffer);
    await expect(privatePreviewImage(input.bucket, key, record)).rejects.toThrow();
    await expect(exportApprovedPrivatePortion(input.bucket, key)).rejects.toThrow();
  });
  it('rejects a processor composition bound to a different original', async () => {
    const input = fixture();
    const payload = readyPayload();
    payload.portion.composition.source_sha256 = 'a'.repeat(64);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(payload)),
    );
    await expect(processPrivateDishPhoto({ ...input, composition: {} })).rejects.toThrow(
      'composition_provenance_mismatch',
    );
    expectOnlyFailureStored(input, 'processing_failed', {});
  });
});

it('keeps an existing generated review separate from an explicit original-angle request', async () => {
  const input = fixture();
  const processor = vi.fn(async () => Response.json(readyPayload()));
  vi.stubGlobal('fetch', processor);
  await processOnce({ ...input, composition: {} });
  await expect(
    processPrivateDishPhoto({ ...input, composition: { useOriginalAngle: true } }),
  ).rejects.toThrow('another_angle_already_processed');
  expect(processor).toHaveBeenCalledOnce();
});

it('rejects approval of a composition the owner did not preview', async () => {
  const input = fixture({ APP_ENV: 'staging', OWNER_WORKFLOW_ENABLED: 'true' });
  input.env.INGESTION_REPORTS_BUCKET = input.bucket;
  const payload = readyPayload();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(payload)),
  );
  await processOnce({ ...input, composition: {} });
  const app = portionApp();
  const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
  const headers = { Authorization: 'Bearer staff-token', 'Content-Type': 'application/json' };
  const stale = await app.request(
    `${url}/approve`,
    { method: 'POST', headers, body: JSON.stringify({ expectedPortionSha256: 'f'.repeat(64) }) },
    input.env,
  );
  expect(stale.status).toBe(409);
  expect(
    (await app.request(`${url}/image?review=${'f'.repeat(64)}`, { headers }, input.env)).status,
  ).toBe(409);
  expect(input.bucket.put).not.toHaveBeenCalledWith(
    expect.stringContaining('/approval.json'),
    expect.anything(),
  );
});

// Processor diagnostics must survive private persistence and authenticated reloads.
it.each([
  'angle_normalization_unavailable',
  'automatic_cutout_unavailable',
  'invalid_mask',
  'composition_subject_clipped',
  'cutout_requires_visible_subject_and_transparent_background',
  'depth_estimation_unavailable',
  'delivery_budget_exceeded',
])('preserves safe processor failure %s on read without regeneration', async (reason) => {
  const input = fixture({ APP_ENV: 'staging', OWNER_WORKFLOW_ENABLED: 'true' });
  input.env.INGESTION_REPORTS_BUCKET = input.bucket;
  const processor = vi.fn(async () => Response.json({ ...noCutout, reason }));
  vi.stubGlobal('fetch', processor);
  const record = await processOnce({ ...input, composition: {} });
  expect(record).toMatchObject({ status: 'failed', failureReason: reason });
  const app = portionApp();
  const response = await app.request(
    `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`,
    { headers: { Authorization: 'Bearer staff-token' } },
    input.env,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    portionReview: {
      status: 'failed',
      failureReason: reason,
      approved: false,
      reviewToken: null,
    },
  });
  expect(processor).toHaveBeenCalledOnce();
});
it('does not persist unrecognized processor diagnostics', async () => {
  const input = fixture();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ ...noCutout, reason: 'PRIVATE_PROVIDER_DETAIL' })),
  );
  const record = await processOnce(input);
  expect(record).toMatchObject({ status: 'failed', failureReason: 'processing_failed' });
  expect(JSON.stringify(record)).not.toContain('PRIVATE_PROVIDER_DETAIL');
});

it('maps approve route errors to explicit 409 and 503 codes', async () => {
  const input = fixture({ APP_ENV: 'staging', OWNER_WORKFLOW_ENABLED: 'true' });
  input.env.INGESTION_REPORTS_BUCKET = input.bucket;
  const app = portionApp();
  const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion/approve`;
  const headers = { Authorization: 'Bearer staff-token', 'Content-Type': 'application/json' };
  const validSha = 'a'.repeat(64);

  const notReady = await app.request(
    url,
    { method: 'POST', headers, body: JSON.stringify({ expectedPortionSha256: validSha }) },
    input.env,
  );
  expect(notReady.status).toBe(409);
  await expect(notReady.json()).resolves.toEqual({ error: 'portion_not_ready' });

  const payload = readyPayload();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(payload)),
  );
  await processOnce({ ...input, composition: {} });
  const status = await app.request(
    `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`,
    { headers: { Authorization: 'Bearer staff-token' } },
    input.env,
  );
  const { portionReview } = (await status.json()) as { portionReview: { reviewToken: string } };

  const stale = await app.request(
    url,
    { method: 'POST', headers, body: JSON.stringify({ expectedPortionSha256: 'f'.repeat(64) }) },
    input.env,
  );
  expect(stale.status).toBe(409);
  await expect(stale.json()).resolves.toEqual({ error: 'stale_portion_review' });

  const surfaceRequired = await app.request(
    url,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ expectedPortionSha256: portionReview.reviewToken }),
    },
    input.env,
  );
  expect(surfaceRequired.status).toBe(409);
  await expect(surfaceRequired.json()).resolves.toEqual({ error: 'surface_review_required' });

  const invalidJson = await app.request(
    url,
    { method: 'POST', headers, body: '{not-json' },
    input.env,
  );
  expect(invalidJson.status).toBe(400);
  await expect(invalidJson.json()).resolves.toEqual({ error: 'invalid_json' });

  const unsupportedType = await app.request(
    url,
    {
      method: 'POST',
      headers: { Authorization: 'Bearer staff-token', 'Content-Type': 'text/plain' },
      body: '{}',
    },
    input.env,
  );
  expect(unsupportedType.status).toBe(415);
  await expect(unsupportedType.json()).resolves.toEqual({ error: 'unsupported_media_type' });

  const unauthorized = await app.request(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedPortionSha256: portionReview.reviewToken }),
    },
    input.env,
  );
  expect(unauthorized.status).toBe(401);
  await expect(unauthorized.json()).resolves.toEqual({ error: 'unauthorized' });

  vi.spyOn(input.bucket, 'get').mockRejectedValueOnce(new Error('r2_read_timeout'));
  const readUnavailable = await app.request(
    url,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        expectedPortionSha256: portionReview.reviewToken,
        surfaceReviewToken: portionReview.reviewToken,
      }),
    },
    input.env,
  );
  expect(readUnavailable.status).toBe(503);
  await expect(readUnavailable.json()).resolves.toEqual({
    error: 'portion_processing_unavailable',
  });

  vi.spyOn(input.bucket, 'put').mockRejectedValueOnce(new Error('r2_timeout'));
  const unavailable = await app.request(
    url,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        expectedPortionSha256: portionReview.reviewToken,
        surfaceReviewToken: portionReview.reviewToken,
      }),
    },
    input.env,
  );
  expect(unavailable.status).toBe(503);
  await expect(unavailable.json()).resolves.toEqual({ error: 'portion_processing_unavailable' });
});
