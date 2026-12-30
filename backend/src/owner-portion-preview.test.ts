import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, URL } from 'node:url';
import { Hono } from 'hono';
import type { Client } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unstable_dev } from 'wrangler';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));

import { portionLayerName } from '@peekaplate/contracts/portion';
import { type Bindings, createWorker, queue as workerQueue } from './index';
import { IngestionError } from './ingestion/repository';
import { registerOwnerMenuRoutes } from './owner-menu-routes';
import {
  approvePrivatePortion,
  busyRetrySchedule,
  claimPrivateDishPhoto,
  DISPATCH_PORTION_TTL_MS,
  EXECUTING_RECOVERY_WINDOW_MS,
  exportApprovedPrivatePortion,
  markPrivateDishPhotoQueued,
  PENDING_PORTION_TTL_MS,
  PortionProcessingError,
  type PortionProgress,
  type PortionQueueMessage,
  type PrivatePreview,
  previewKey,
  privatePreviewImage,
  privatePreviewSurface,
  processPrivateDishPhoto,
  QUEUED_PORTION_TTL_MS,
  readPortionState,
  readPrivatePortion,
  readPrivatePortionApproval,
} from './owner-portion-preview';
import { type AngleEnv, angleRoute, PortionAngleGenerator } from './portion-angle-provider';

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
  it('retries a transient photo read before invoking the processor once', async () => {
    const base = fixture();
    const get = base.bucket.get!.bind(base.bucket);
    let reads = 0;
    base.bucket.get = async (key: string) => {
      if (key === base.sourceKey && ++reads === 1) throw new Error('temporary read failure');
      return get(key);
    };
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);
    expect((await processOnce({ ...base, composition: {} })).status).toBe('needs_review');
    expect(reads).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('reads and approves a ready original after automatic generation failed', async () => {
    const app = portionApp();
    const base = fixture({ APP_ENV: 'local', OWNER_WORKFLOW_ENABLED: 'true' });
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token', 'Content-Type': 'application/json' };
    const ready = readyPayload();
    Object.assign(ready.portion.composition, {
      normalization: 'original',
      reference_sha256: sourceHash,
    });
    const fetcher = vi.fn(async () => Response.json(ready));
    fetcher.mockResolvedValueOnce(Response.json(noCutout));
    vi.stubGlobal('fetch', fetcher);
    const send = (suffix: string) =>
      app.request(url + suffix, { headers, method: 'POST' }, base.env);
    expect((await send('?reference=generated')).status).toBe(200);
    const posted = await send('?angle=original');
    const token = ((await posted.json()) as { portionReview: { reviewToken: string } })
      .portionReview.reviewToken;
    expect(token).toBeTruthy();
    const read = async (suffix = '') =>
      (await app.request(url + suffix, { headers }, base.env)).json();
    expect(await read()).toMatchObject({
      portionReview: { status: 'needs_review', reviewToken: token },
    });
    expect(await read('?reference=generated')).toMatchObject({
      portionReview: { status: 'failed' },
    });
    const approval = await app.request(
      url + '/approve',
      {
        headers,
        method: 'POST',
        body: JSON.stringify({ expectedPortionSha256: token, surfaceReviewToken: token }),
      },
      base.env,
    );
    expect(approval.status).toBe(200);
    expect(await read()).toMatchObject({ portionReview: { approved: true, reviewToken: token } });
    expect(fetcher).toHaveBeenCalledTimes(2);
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

describe('portion background queue', () => {
  it('returns 202 processing on POST .../portion when PORTION_QUEUE is bound and finishes via Worker queue()', async () => {
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);

    const res = await app.request(
      `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`,
      { method: 'POST', headers: { Authorization: 'Bearer staff-token' } },
      base.env as Bindings,
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      portionReview: { status: 'processing', reviewToken: null, approved: false },
    });
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      venueId: id(1),
      draftId: id(2),
      photoId: id(3),
      sourceKey: 'source',
      sourceHash,
      sourceSize: source.byteLength,
      claimEtag: expect.any(String),
    });
    expect(fetcher).not.toHaveBeenCalled();

    const ack = vi.fn();
    const retry = vi.fn();
    const worker = createWorker();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack, retry }],
      },
      base.env,
    );

    expect(fetcher).toHaveBeenCalledOnce();
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
    expect(
      await readPrivatePortion(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'needs_review' });
  });

  it('reaches needs_review via queue() even when the originating HTTP request is aborted', async () => {
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    const abortController = new AbortController();
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
        abortController.abort();
      }),
    };
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);

    const req = new Request(
      `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`,
      {
        method: 'POST',
        headers: { Authorization: 'Bearer staff-token' },
        signal: abortController.signal,
      },
    );
    await Promise.resolve(app.request(req, undefined, base.env as Bindings)).catch(() => undefined);
    expect(abortController.signal.aborted).toBe(true);
    expect(queued).toHaveLength(1);

    const ack = vi.fn();
    const retry = vi.fn();
    await workerQueue(
      {
        queue: 'peekaplate-production-portion-generation',
        messages: [{ body: queued[0]!, ack, retry }],
      },
      base.env,
    );

    expect(fetcher).toHaveBeenCalledOnce();
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
    const stored = await readPrivatePortion(
      base.bucket,
      previewKey(id(1), id(2), id(3), sourceHash, {}),
    );
    expect(stored).toMatchObject({ status: 'needs_review' });
  });

  it('claims execution atomically at dequeue so concurrent duplicate deliveries invoke the processor once and produce one ready result', async () => {
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };

    let releaseProcessor!: () => void;
    const processorGate = new Promise<void>((resolve) => {
      releaseProcessor = resolve;
    });
    const fetcher = vi.fn(async () => {
      await processorGate;
      return Response.json(readyPayload());
    });
    vi.stubGlobal('fetch', fetcher);

    const res = await app.request(
      `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`,
      { method: 'POST', headers: { Authorization: 'Bearer staff-token' } },
      base.env as Bindings,
    );
    expect(res.status).toBe(202);
    expect(queued).toHaveLength(1);
    expect(queued[0]?.dispatchId).toEqual(expect.any(String));

    const ack1 = vi.fn();
    const retry1 = vi.fn();
    const ack2 = vi.fn();
    const retry2 = vi.fn();
    const worker = createWorker();

    // Deliver the exact same message concurrently from two consumers.
    const deliveries = Promise.all([
      worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued[0]!, ack: ack1, retry: retry1 }],
        },
        base.env,
      ),
      worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued[0]!, ack: ack2, retry: retry2 }],
        },
        base.env,
      ),
    ]);

    // Let both deliveries race through dequeue and atomic claim before releasing the processor.
    await new Promise((resolve) => setTimeout(resolve, 10));
    releaseProcessor();
    await deliveries;

    expect(fetcher).toHaveBeenCalledTimes(1);
    // One delivery claimed execution and ACKed on completion; the losing delivery observed
    // an active lease and scheduled a delayed retry instead of silently ACKing.
    const ackCalls = ack1.mock.calls.length + ack2.mock.calls.length;
    const retryCalls = retry1.mock.calls.length + retry2.mock.calls.length;
    expect(ackCalls).toBe(1);
    expect(retryCalls).toBe(1);
    const retryCall = retry1.mock.calls[0] ?? retry2.mock.calls[0];
    expect(retryCall?.[0]).toEqual({
      delaySeconds: expect.any(Number),
    });
    const stored = await readPrivatePortion(
      base.bucket,
      previewKey(id(1), id(2), id(3), sourceHash, {}),
    );
    expect(stored).toMatchObject({ status: 'needs_review', foreground_sha256: fgHash });

    // When the losing delivery's retry arrives after completion, it ACKs cleanly without re-running.
    const ackRetry = vi.fn();
    const retryAgain = vi.fn();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack: ackRetry, retry: retryAgain }],
      },
      base.env,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(ackRetry).toHaveBeenCalledTimes(1);
    expect(retryAgain).not.toHaveBeenCalled();
  });

  it('rejects a second POST while the first dispatch send is still in flight and recovers after a stalled dispatch expires', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    let releaseFirstSend!: () => void;
    let firstSendStarted!: () => void;
    const firstSendStartedPromise = new Promise<void>((resolve) => {
      firstSendStarted = resolve;
    });
    const send = vi
      .fn<(message: PortionQueueMessage) => Promise<void>>()
      .mockImplementationOnce(async (message) => {
        firstSendStarted();
        await new Promise<void>((resolve) => {
          releaseFirstSend = resolve;
        });
        queued.push(message);
      })
      .mockImplementation(async (message) => {
        queued.push(message);
      });
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = { send };
    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };

    const firstReq = app.request(url, { method: 'POST', headers }, base.env as Bindings);
    await firstSendStartedPromise;

    // A second POST while the first is still sending must NOT return 202.
    const secondRes = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(secondRes.status).toBe(503);
    expect(await secondRes.json()).toMatchObject({
      error: 'portion_processing_unavailable',
      failureReason: 'service_unavailable',
    });

    // If the first send never completes, the short dispatch TTL makes the slot recoverable.
    await vi.advanceTimersByTimeAsync(DISPATCH_PORTION_TTL_MS + 1);
    const stalledState = await readPortionState(
      base.bucket,
      previewKey(id(1), id(2), id(3), sourceHash, {}),
    );
    expect(stalledState).toMatchObject({
      status: 'failed',
      failureReason: 'processing_interrupted',
    });

    // A new POST reclaims the expired dispatching slot and confirms 202 queued.
    const retryRes = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(retryRes.status).toBe(202);
    expect(queued).toHaveLength(1);

    // Clean up the abandoned first send promise.
    releaseFirstSend();
    await firstReq;
  });

  it('starts the execution lease when claimed by the consumer so delayed queue delivery does not surface as interrupted', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };
    let releaseProcessor!: () => void;
    let processorStarted!: () => void;
    const processorStartedPromise = new Promise<void>((resolve) => {
      processorStarted = resolve;
    });
    const fetcher = vi.fn(async () => {
      processorStarted();
      await new Promise<void>((resolve) => {
        releaseProcessor = resolve;
      });
      return Response.json(readyPayload());
    });
    vi.stubGlobal('fetch', fetcher);

    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const postRes = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(postRes.status).toBe(202);
    expect(queued).toHaveLength(1);

    // Delay delivery longer than PENDING_PORTION_TTL_MS (360s) while still within QUEUED_PORTION_TTL_MS.
    await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS + 60_000);
    const queuedGet = await app.request(url, { headers }, base.env as Bindings);
    expect(queuedGet.status).toBe(200);
    expect(await queuedGet.json()).toMatchObject({
      portionReview: { status: 'processing' },
    });

    const ack = vi.fn();
    const retry = vi.fn();
    const worker = createWorker();
    const execution = worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack, retry }],
      },
      base.env,
    );
    await processorStartedPromise;

    // 200s into execution (620s since POST): still processing because lease started at dequeue.
    await vi.advanceTimersByTimeAsync(200_000);
    const executingGet = await app.request(url, { headers }, base.env as Bindings);
    expect(executingGet.status).toBe(200);
    expect(await executingGet.json()).toMatchObject({
      portionReview: { status: 'processing' },
    });

    releaseProcessor();
    await execution;

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(
      await readPrivatePortion(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'needs_review' });
  });

  it('retries instead of acknowledging on a transient initial status-read error and completes on redelivery', async () => {
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);

    const postRes = await app.request(
      `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`,
      { method: 'POST', headers: { Authorization: 'Bearer staff-token' } },
      base.env as Bindings,
    );
    expect(postRes.status).toBe(202);
    expect(queued).toHaveLength(1);

    const originalGet = base.bucket.get!;
    let failOnce = true;
    base.bucket.get = vi.fn(async (key: string) => {
      if (failOnce && key.endsWith('/record.json')) {
        failOnce = false;
        throw new Error('r2_transient_read_failure');
      }
      return originalGet(key);
    });

    const ack1 = vi.fn();
    const retry1 = vi.fn();
    const worker = createWorker();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack: ack1, retry: retry1 }],
      },
      base.env,
    );

    expect(retry1).toHaveBeenCalledTimes(1);
    expect(ack1).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(
      await readPortionState(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'processing', phase: 'queued' });

    const ack2 = vi.fn();
    const retry2 = vi.fn();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack: ack2, retry: retry2 }],
      },
      base.env,
    );

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(ack2).toHaveBeenCalledTimes(1);
    expect(retry2).not.toHaveBeenCalled();
    expect(
      await readPrivatePortion(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'needs_review' });
  });

  it('redacts private identifiers and raw error messages from queue consumer failure logs', async () => {
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('PRIVATE_UPSTREAM_BODY_SECRET', { status: 503 })),
    );

    const postRes = await app.request(
      `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`,
      { method: 'POST', headers: { Authorization: 'Bearer staff-token' } },
      base.env as Bindings,
    );
    expect(postRes.status).toBe(202);

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const ack = vi.fn();
      const retry = vi.fn();
      const worker = createWorker();
      await worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued[0]!, ack, retry }],
        },
        base.env,
      );

      expect(ack).toHaveBeenCalledTimes(1);
      expect(retry).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logged = String(errorSpy.mock.calls[0]?.[0] ?? '');
      expect(JSON.parse(logged)).toEqual({
        event: 'portion_queue_failed',
        stage: 'processor',
        reason: 'service_unavailable',
        upstreamStatus: 503,
      });
      expect(logged).not.toContain(id(1));
      expect(logged).not.toContain(id(2));
      expect(logged).not.toContain(id(3));
      expect(logged).not.toContain('PRIVATE_UPSTREAM_BODY_SECRET');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it.each([
    { providerFailure: 'rate limit', expectedBudget: 0 },
    { providerFailure: 'transport timeout', expectedBudget: 1 },
  ])(
    'finalizes terminal write outages without repeating processing after a $providerFailure',
    async ({ providerFailure, expectedBudget }) => {
      vi.useFakeTimers();
      const app = portionApp();
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      const queued: PortionQueueMessage[] = [];
      base.env.INGESTION_REPORTS_BUCKET = base.bucket;
      base.env.PORTION_QUEUE = {
        send: vi.fn(async (message: PortionQueueMessage) => {
          queued.push(message);
        }),
      };
      const angleDb = new DatabaseSync(':memory:');
      const angleStorage = {
        sql: {
          exec: (query: string, ...bindings: (string | number)[]) => {
            const rows = angleDb.prepare(query).all(...bindings);
            return { toArray: () => rows };
          },
        },
        transactionSync: <T>(fn: () => T) => {
          angleDb.exec('BEGIN');
          try {
            const value = fn();
            angleDb.exec('COMMIT');
            return value;
          } catch (error) {
            angleDb.exec('ROLLBACK');
            throw error;
          }
        },
        setAlarm: vi.fn(async () => {}),
        getAlarm: vi.fn(async () => null),
      };
      const angleToken = 'synthetic-angle-token-'.repeat(4);
      const angleEnv = {
        OPENROUTER_API_KEY: 'synthetic-provider-key',
        PORTION_ANGLE_SERVICE_TOKEN: angleToken,
        PORTION_ANGLE_DAILY_LIMIT: '10',
        ANGLE_CACHE_BUCKET: {
          get: vi.fn(async () => null),
          put: vi.fn(async () => {}),
          delete: vi.fn(async () => {}),
        },
      } as unknown as AngleEnv;
      const angleActor = new PortionAngleGenerator(
        { storage: angleStorage } as unknown as DurableObjectState,
        angleEnv,
      );
      angleEnv.ANGLE_GENERATOR = { getByName: () => angleActor };
      const anglePng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5WQAAAAASUVORK5CYII=',
        'base64',
      );
      const upstreamAngleProvider = vi.fn(async () => {
        if (providerFailure === 'transport timeout') throw new Error('timeout');
        return new Response('rate limited', { status: 429 });
      });
      let angleAttempt = 0;
      const processorFetcher = vi.fn(async (input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('openrouter.ai')) {
          return upstreamAngleProvider();
        }
        angleAttempt += 1;
        // Simulate the processor calling the real angle-provider reservation route before failing.
        const angleReq = new Request('https://host.invalid/v1/portion-angles', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${angleToken}`,
            'Idempotency-Key': `${'b'.repeat(63)}${angleAttempt}`,
            'Content-Type': 'application/octet-stream',
          },
          body: anglePng,
        });
        await angleRoute(angleReq, angleEnv);
        return new Response('upstream down', { status: 503 });
      });
      vi.stubGlobal('fetch', processorFetcher);

      const postRes = await app.request(
        `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`,
        { method: 'POST', headers: { Authorization: 'Bearer staff-token' } },
        base.env as Bindings,
      );
      expect(postRes.status).toBe(202);

      // Case A: 1st terminal failed-record put throws transiently; 2nd put succeeds -> durable failed record + ack.
      const originalPut = base.bucket.put;
      let failFirstTerminalWrite = true;
      base.bucket.put = vi.fn(async (key, value, options) => {
        if (
          failFirstTerminalWrite &&
          typeof value === 'string' &&
          value.includes('"status":"failed"')
        ) {
          failFirstTerminalWrite = false;
          throw new Error('r2_transient_put_error');
        }
        return originalPut(key, value, options);
      });

      const ack1 = vi.fn();
      const retry1 = vi.fn();
      const worker = createWorker();
      await worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued[0]!, ack: ack1, retry: retry1 }],
        },
        base.env,
      );

      expect(ack1).toHaveBeenCalledTimes(1);
      expect(retry1).not.toHaveBeenCalled();
      expect(
        await readPrivatePortion(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
      ).toMatchObject({ status: 'failed', failureReason: 'service_unavailable' });

      // Case B: sustained R2 write outage on all terminal write attempts after submission -> schedules delayed retry.
      base.bucket.put = originalPut;
      const postRes2 = await app.request(
        `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`,
        { method: 'POST', headers: { Authorization: 'Bearer staff-token' } },
        base.env as Bindings,
      );
      expect(postRes2.status).toBe(202);
      expect(queued).toHaveLength(2);
      const providerCallsBeforeJob2 = upstreamAngleProvider.mock.calls.length;
      const processorCallsBeforeJob2 = angleAttempt;
      const budgetUsedBeforeJob2 =
        (angleDb.prepare('SELECT used FROM daily_budget').get() as { used: number } | undefined)
          ?.used ?? 0;

      base.bucket.put = vi.fn(async (key, value, options) => {
        if (typeof value === 'string' && value.includes('"status":"failed"')) {
          throw new Error('r2_persistent_put_error');
        }
        return originalPut(key, value, options);
      });

      const ack2 = vi.fn();
      const retry2 = vi.fn();
      await worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued[1]!, ack: ack2, retry: retry2 }],
        },
        base.env,
      );

      const expectedDelaySeconds = Math.ceil(PENDING_PORTION_TTL_MS / 1000);
      expect(retry2).toHaveBeenCalledTimes(1);
      expect(retry2).toHaveBeenCalledWith({ delaySeconds: expectedDelaySeconds });
      expect(ack2).not.toHaveBeenCalled();
      expect(upstreamAngleProvider.mock.calls.length - providerCallsBeforeJob2).toBe(1);
      expect(
        ((angleDb.prepare('SELECT used FROM daily_budget').get() as { used: number } | undefined)
          ?.used ?? 0) - budgetUsedBeforeJob2,
      ).toBe(expectedBudget);
      expect(angleAttempt - processorCallsBeforeJob2).toBe(1);

      // Outage clears and the delayed redelivery arrives after the submitted lease expires.
      base.bucket.put = originalPut;
      await vi.advanceTimersByTimeAsync(expectedDelaySeconds * 1_000);

      const ack3 = vi.fn();
      const retry3 = vi.fn();
      await worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued[1]!, ack: ack3, retry: retry3 }],
        },
        base.env,
      );

      expect(ack3).toHaveBeenCalledTimes(1);
      expect(retry3).not.toHaveBeenCalled();
      // Post-submission redelivery MUST NOT invoke the processor/provider or spend daily budget a second time.
      expect(upstreamAngleProvider.mock.calls.length - providerCallsBeforeJob2).toBe(1);
      expect(
        ((angleDb.prepare('SELECT used FROM daily_budget').get() as { used: number } | undefined)
          ?.used ?? 0) - budgetUsedBeforeJob2,
      ).toBe(expectedBudget);
      expect(angleAttempt - processorCallsBeforeJob2).toBe(1);
      expect(
        await readPrivatePortion(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
      ).toMatchObject({ status: 'failed', failureReason: 'processing_interrupted' });
    },
  );

  it('retries when a transient storage read error occurs after losing the conditional execution-claim race', async () => {
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);

    const postRes = await app.request(
      `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`,
      { method: 'POST', headers: { Authorization: 'Bearer staff-token' } },
      base.env as Bindings,
    );
    expect(postRes.status).toBe(202);

    const originalPut = base.bucket.put;
    const originalGet = base.bucket.get!;
    let failPostRaceRead = false;
    base.bucket.put = vi.fn(async (key, value, options) => {
      if (typeof value === 'string' && value.includes('"phase":"executing"')) {
        // Simulate losing the conditional execution-claim race.
        failPostRaceRead = true;
        return null;
      }
      return originalPut(key, value, options);
    });
    base.bucket.get = vi.fn(async (key: string) => {
      if (failPostRaceRead && key.endsWith('/record.json')) {
        failPostRaceRead = false;
        throw new Error('r2_transient_post_race_read_error');
      }
      return originalGet(key);
    });

    const ack = vi.fn();
    const retry = vi.fn();
    const worker = createWorker();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack, retry }],
      },
      base.env,
    );

    expect(retry).toHaveBeenCalledTimes(1);
    expect(ack).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not return 202 when a stalled send finishes after another request reclaimed the slot and failed enqueue', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    let releaseFirstSend!: () => void;
    let firstSendStarted!: () => void;
    const firstSendStartedPromise = new Promise<void>((resolve) => {
      firstSendStarted = resolve;
    });
    const send = vi
      .fn<(message: PortionQueueMessage) => Promise<void>>()
      .mockImplementationOnce(async () => {
        firstSendStarted();
        await new Promise<void>((resolve) => {
          releaseFirstSend = resolve;
        });
      })
      .mockRejectedValueOnce(new Error('queue_enqueue_failed'));
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = { send };
    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };

    const firstReq = app.request(url, { method: 'POST', headers }, base.env as Bindings);
    await firstSendStartedPromise;

    // Request A's dispatch lease expires; Request B takes over and fails enqueue.
    await vi.advanceTimersByTimeAsync(DISPATCH_PORTION_TTL_MS + 1);
    const secondRes = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(secondRes.status).toBe(503);

    // Request A's stalled send now resolves; it lost ownership and must NOT return 202.
    releaseFirstSend();
    const firstRes = await firstReq;
    expect(firstRes.status).toBe(503);
    expect(await firstRes.json()).toMatchObject({
      error: 'portion_processing_unavailable',
      failureReason: 'service_unavailable',
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(
      await readPortionState(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({
      status: 'failed',
      failureReason: 'service_unavailable',
    });
  });

  it('retries a thrown conditional put on queue acknowledgement and returns 503 with recoverable lease on persistent failure', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };
    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };

    // Case A: first queued-ack put throws transiently; single retry succeeds -> 202.
    const originalPut = base.bucket.put;
    let failQueuedOnce = true;
    base.bucket.put = vi.fn(async (key, value, options) => {
      if (failQueuedOnce && typeof value === 'string' && value.includes('"phase":"queued"')) {
        failQueuedOnce = false;
        throw new Error('r2_transient_ack_error');
      }
      return originalPut(key, value, options);
    });

    const okRes = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(okRes.status).toBe(202);
    expect(await okRes.json()).toMatchObject({
      portionReview: { status: 'processing', phase: 'queued', reviewToken: null, approved: false },
    });
    expect(queued).toHaveLength(1);

    // Case B: persistent ack put failure -> 503 without resending, dispatch lease expires and stays recoverable.
    const base2 = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued2: PortionQueueMessage[] = [];
    base2.env.INGESTION_REPORTS_BUCKET = base2.bucket;
    base2.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued2.push(message);
      }),
    };
    const originalPut2 = base2.bucket.put;
    base2.bucket.put = vi.fn(async (key, value, options) => {
      if (typeof value === 'string' && value.includes('"phase":"queued"')) {
        throw new Error('r2_persistent_ack_error');
      }
      return originalPut2(key, value, options);
    });

    const failRes = await app.request(url, { method: 'POST', headers }, base2.env as Bindings);
    expect(failRes.status).toBe(503);
    expect(await failRes.json()).toMatchObject({
      error: 'portion_processing_unavailable',
      failureReason: 'service_unavailable',
    });
    expect(queued2).toHaveLength(1);

    // Slot remains in dispatching and recovers after DISPATCH_PORTION_TTL_MS.
    await vi.advanceTimersByTimeAsync(DISPATCH_PORTION_TTL_MS + 1);
    base2.bucket.put = originalPut2;
    const recoveredRes = await app.request(url, { method: 'POST', headers }, base2.env as Bindings);
    expect(recoveredRes.status).toBe(202);
    expect(queued2).toHaveLength(2);
  });

  it('returns 200 with actual reviewToken when a fast consumer completes before producer acknowledgement', async () => {
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const worker = createWorker();
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        // Simulate a fast consumer finishing before PORTION_QUEUE.send returns to the producer.
        await worker.queue(
          {
            queue: 'peekaplate-staging-portion-generation',
            messages: [{ body: message, ack: vi.fn(), retry: vi.fn() }],
          },
          base.env,
        );
      }),
    };

    const res = await app.request(
      `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`,
      { method: 'POST', headers: { Authorization: 'Bearer staff-token' } },
      base.env as Bindings,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      portionReview: {
        status: string;
        reviewToken: string | null;
        approved: boolean;
        dispatch_id?: string;
        accepted_at?: string;
      };
    };
    expect(body.portionReview).toMatchObject({
      status: 'needs_review',
      approved: false,
      dispatch_id: expect.any(String),
      accepted_at: expect.any(String),
    });
    expect(body.portionReview.reviewToken).toMatch(/^[a-f0-9]{64}$/);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('recovers when a worker stops after claiming execution: retries while lease is active, then re-claims and completes after lease expiry', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);

    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const postRes = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(postRes.status).toBe(202);
    expect(queued).toHaveLength(1);

    // Simulate worker 1 atomically claiming executing, then stopping abruptly before processing starts.
    const slotKey = `${previewKey(id(1), id(2), id(3), sourceHash, {})}/record.json`;
    const queuedSlot = await base.bucket.get!(slotKey);
    const queuedRecord = JSON.parse(new TextDecoder().decode(await queuedSlot!.arrayBuffer()));
    await base.bucket.put(
      slotKey,
      JSON.stringify({
        ...queuedRecord,
        phase: 'executing',
        execution_started_at: new Date().toISOString(),
        execution_attempt: 1,
      }),
      { onlyIf: { etagMatches: queuedSlot!.etag! } },
    );

    const worker = createWorker();

    // Early redelivery while worker 1's lease is still active must NOT ACK and drop the job.
    await vi.advanceTimersByTimeAsync(10_000);
    const ackEarly = vi.fn();
    const retryEarly = vi.fn();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack: ackEarly, retry: retryEarly }],
      },
      base.env,
    );
    expect(ackEarly).not.toHaveBeenCalled();
    expect(retryEarly).toHaveBeenCalledTimes(1);
    const retryDelaySeconds = retryEarly.mock.calls[0]?.[0]?.delaySeconds;
    expect(retryDelaySeconds).toBe(Math.ceil((PENDING_PORTION_TTL_MS - 10_000) / 1000));
    expect(fetcher).not.toHaveBeenCalled();

    // After the scheduled retry delay, the lease has expired: redelivery re-claims via CAS and completes.
    await vi.advanceTimersByTimeAsync(retryDelaySeconds * 1_000);
    const ackRecovered = vi.fn();
    const retryRecovered = vi.fn();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack: ackRecovered, retry: retryRecovered }],
      },
      base.env,
    );
    expect(ackRecovered).toHaveBeenCalledTimes(1);
    expect(retryRecovered).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(
      await readPrivatePortion(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'needs_review', foreground_sha256: fgHash });

    // A subsequent duplicate redelivery sees the terminal ready record and ACKs without re-running.
    const ackDup = vi.fn();
    const retryDup = vi.fn();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack: ackDup, retry: retryDup }],
      },
      base.env,
    );
    expect(ackDup).toHaveBeenCalledTimes(1);
    expect(retryDup).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('prevents an expired queued job from restarting after GET reports failure', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);

    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const postRes = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(postRes.status).toBe(202);
    expect(queued).toHaveLength(1);

    // Advance past the queued wait TTL so GET reports failure and durably marks the slot failed.
    await vi.advanceTimersByTimeAsync(QUEUED_PORTION_TTL_MS);
    const getRes = await app.request(url, { headers }, base.env as Bindings);
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toMatchObject({
      portionReview: { status: 'failed', failureReason: 'processing_interrupted' },
    });

    // A late-arriving queue delivery must ACK cleanly without invoking the processor or overwriting failure.
    const ack = vi.fn();
    const retry = vi.fn();
    const worker = createWorker();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack, retry }],
      },
      base.env,
    );
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(
      await readPrivatePortion(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'failed', failureReason: 'processing_interrupted' });
  });

  it('rejects an expired queued job atomically at dequeue even if GET never persisted the expiry', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);

    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const postRes = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(postRes.status).toBe(202);
    expect(queued).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(QUEUED_PORTION_TTL_MS);

    const ack = vi.fn();
    const retry = vi.fn();
    const worker = createWorker();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack, retry }],
      },
      base.env,
    );
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(
      await readPrivatePortion(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'failed', failureReason: 'processing_interrupted' });
  });

  it('does not drop a live queued job when consumer expiry CAS loses to producer promotion', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    let releaseSend!: () => void;
    let sendStarted!: () => void;
    const sendStartedPromise = new Promise<void>((resolve) => {
      sendStarted = resolve;
    });
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
        sendStarted();
        await new Promise<void>((resolve) => {
          releaseSend = resolve;
        });
      }),
    };
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);

    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const postReq = app.request(url, { method: 'POST', headers }, base.env as Bindings);
    await sendStartedPromise;

    // Advance past DISPATCH_PORTION_TTL_MS so the consumer initially reads an expired dispatching marker.
    await vi.advanceTimersByTimeAsync(DISPATCH_PORTION_TTL_MS);

    const slotKey = `${previewKey(id(1), id(2), id(3), sourceHash, {})}/record.json`;
    const originalPut = base.bucket.put;
    let promotedBeforeExpiryCas = false;
    base.bucket.put = vi.fn(async (key, value, options) => {
      // Immediately before the consumer's expiry CAS write, promote dispatching -> queued
      // (simulating the producer completing promotion right as the consumer attempts expiry).
      if (
        !promotedBeforeExpiryCas &&
        key === slotKey &&
        typeof value === 'string' &&
        value.includes('"failureReason":"processing_interrupted"')
      ) {
        promotedBeforeExpiryCas = true;
        const current = await base.bucket.get!(slotKey);
        const currentRecord = JSON.parse(new TextDecoder().decode(await current!.arrayBuffer()));
        await originalPut(slotKey, JSON.stringify({ ...currentRecord, phase: 'queued' }), {
          onlyIf: { etagMatches: current!.etag! },
        });
      }
      return originalPut(key, value, options);
    });

    const ack = vi.fn();
    const retry = vi.fn();
    const worker = createWorker();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack, retry }],
      },
      base.env,
    );

    expect(promotedBeforeExpiryCas).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(
      await readPrivatePortion(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'needs_review', foreground_sha256: fgHash });

    releaseSend();
    await postReq;
  });

  it('prevents revival of an expired dispatching marker when GET expiry write fails and producer completes late', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    let releaseSend!: () => void;
    let sendStarted!: () => void;
    const sendStartedPromise = new Promise<void>((resolve) => {
      sendStarted = resolve;
    });
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
        sendStarted();
        await new Promise<void>((resolve) => {
          releaseSend = resolve;
        });
      }),
    };
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);

    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const postReq = app.request(url, { method: 'POST', headers }, base.env as Bindings);
    await sendStartedPromise;

    // Dispatching TTL expires while PORTION_QUEUE.send() is still delayed.
    await vi.advanceTimersByTimeAsync(DISPATCH_PORTION_TTL_MS + 1);

    // GET observes the expired dispatching marker, but R2 fails the conditional expiry write.
    // GET must NOT report definitive failed when durable expiry could not be persisted.
    const originalPut = base.bucket.put;
    base.bucket.put = vi.fn(async (key, value, options) => {
      if (typeof value === 'string' && value.includes('"failureReason":"processing_interrupted"')) {
        throw new Error('r2_transient_expiry_write_error');
      }
      return originalPut(key, value, options);
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const getRes = await app.request(url, { headers }, base.env as Bindings);
      expect(getRes.status).toBe(503);
      expect(await getRes.json()).toEqual({
        error: 'portion_processing_unavailable',
      });
    } finally {
      errorSpy.mockRestore();
    }

    // Storage recovers and the delayed producer finishes send() and tries to promote to queued.
    // It must refuse promotion because the dispatching TTL already expired.
    base.bucket.put = originalPut;
    releaseSend();
    const postRes = await postReq;
    expect(postRes.status).toBe(503);
    expect(await postRes.json()).toMatchObject({
      error: 'portion_processing_unavailable',
      failureReason: 'service_unavailable',
    });
    expect(
      await readPrivatePortion(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'failed', failureReason: 'processing_interrupted' });

    // Subsequent consumer delivery must ACK cleanly without invoking the processor.
    const ack = vi.fn();
    const retry = vi.fn();
    const worker = createWorker();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack, retry }],
      },
      base.env,
    );
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('keeps an expired executing marker non-terminal on GET during the recovery window, then finalizes after full abandonment', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);

    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const postRes = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(postRes.status).toBe(202);
    expect(queued).toHaveLength(1);

    // Simulate worker 1 claiming executing and crashing before invoking the processor.
    const slotKey = `${previewKey(id(1), id(2), id(3), sourceHash, {})}/record.json`;
    const queuedSlot = await base.bucket.get!(slotKey);
    const queuedRecord = JSON.parse(new TextDecoder().decode(await queuedSlot!.arrayBuffer()));
    await base.bucket.put(
      slotKey,
      JSON.stringify({
        ...queuedRecord,
        phase: 'executing',
        execution_started_at: new Date().toISOString(),
        execution_attempt: 1,
      }),
      { onlyIf: { etagMatches: queuedSlot!.etag! } },
    );

    // (a) Right at executing lease expiry, GET and POST keep reporting processing while redelivery can recover.
    await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS);
    const getAtExpiry = await app.request(url, { headers }, base.env as Bindings);
    expect(getAtExpiry.status).toBe(200);
    expect(await getAtExpiry.json()).toMatchObject({
      portionReview: { status: 'processing', phase: 'executing' },
    });
    const postAtExpiry = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(postAtExpiry.status).toBe(202);
    expect(queued).toHaveLength(1);

    // Queue redelivery 100ms later re-claims via CAS and recovers to needs_review.
    await vi.advanceTimersByTimeAsync(100);
    const ack = vi.fn();
    const retry = vi.fn();
    const worker = createWorker();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack, retry }],
      },
      base.env,
    );
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(
      await readPrivatePortion(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'needs_review', foreground_sha256: fgHash });

    // (b) On a second job with no redelivery, after PENDING_PORTION_TTL_MS + EXECUTING_RECOVERY_WINDOW_MS,
    // GET durably finalizes failed / processing_interrupted.
    const base2 = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued2: PortionQueueMessage[] = [];
    base2.env.INGESTION_REPORTS_BUCKET = base2.bucket;
    base2.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued2.push(message);
      }),
    };
    const postRes2 = await app.request(url, { method: 'POST', headers }, base2.env as Bindings);
    expect(postRes2.status).toBe(202);
    const slot2 = await base2.bucket.get!(slotKey);
    const record2 = JSON.parse(new TextDecoder().decode(await slot2!.arrayBuffer()));
    await base2.bucket.put(
      slotKey,
      JSON.stringify({
        ...record2,
        phase: 'executing',
        execution_started_at: new Date().toISOString(),
        execution_attempt: 1,
      }),
      { onlyIf: { etagMatches: slot2!.etag! } },
    );

    await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS + EXECUTING_RECOVERY_WINDOW_MS - 1);
    const getBeforeAbandon = await app.request(url, { headers }, base2.env as Bindings);
    expect(await getBeforeAbandon.json()).toMatchObject({
      portionReview: { status: 'processing', phase: 'executing' },
    });

    await vi.advanceTimersByTimeAsync(1);
    const getAfterAbandon = await app.request(url, { headers }, base2.env as Bindings);
    expect(getAfterAbandon.status).toBe(200);
    expect(await getAfterAbandon.json()).toMatchObject({
      portionReview: { status: 'failed', failureReason: 'processing_interrupted' },
    });
    expect(
      await readPrivatePortion(base2.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'failed', failureReason: 'processing_interrupted' });
  });

  it('proceeds to the processor and finishes needs_review when the submitted conditional put commits in R2 and then throws', async () => {
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);

    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const postRes = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(postRes.status).toBe(202);
    expect(queued).toHaveLength(1);

    const slotKey = `${previewKey(id(1), id(2), id(3), sourceHash, {})}/record.json`;
    const originalPut = base.bucket.put;
    const originalGet = base.bucket.get!;
    let simulatedLostSubmittedAck = false;
    let remainingReconcileReadFailures = 2;
    base.bucket.put = vi.fn(async (key, value, options) => {
      if (
        !simulatedLostSubmittedAck &&
        key === slotKey &&
        typeof value === 'string' &&
        value.includes('"phase":"submitted"')
      ) {
        simulatedLostSubmittedAck = true;
        await originalPut(key, value, options);
        throw new Error('r2_submitted_ack_lost');
      }
      return originalPut(key, value, options);
    });
    base.bucket.get = vi.fn(async (key: string) => {
      if (simulatedLostSubmittedAck && key === slotKey && remainingReconcileReadFailures > 0) {
        remainingReconcileReadFailures -= 1;
        throw new Error('r2_transient_reconcile_get_error');
      }
      return originalGet(key);
    });

    const ack = vi.fn();
    const retry = vi.fn();
    const worker = createWorker();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack, retry }],
      },
      base.env,
    );

    expect(simulatedLostSubmittedAck).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(
      await readPortionState(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'needs_review', foreground_sha256: fgHash });
  });

  it('retries submitted CAS on throw-before-commit against the same execution and ETag, and keeps the job reclaimable if retries exhaust', async () => {
    vi.useFakeTimers();
    try {
      const app = portionApp();
      const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
      const headers = { Authorization: 'Bearer staff-token' };
      const baseKey = previewKey(id(1), id(2), id(3), sourceHash, {});
      const slotKey = `${baseKey}/record.json`;

      // (a) Throw-before-commit on attempt 1 -> readback sees same fresh executing marker ->
      // retries CAS with the same ETag on attempt 2, calls processor once, and finishes needs_review.
      {
        const base = fixture({
          APP_ENV: 'staging',
          OWNER_WORKFLOW_ENABLED: 'true',
        });
        const queued: PortionQueueMessage[] = [];
        base.env.INGESTION_REPORTS_BUCKET = base.bucket;
        base.env.PORTION_QUEUE = {
          send: vi.fn(async (message: PortionQueueMessage) => {
            queued.push(message);
          }),
        };
        const fetcher = vi.fn(async () => Response.json(readyPayload()));
        vi.stubGlobal('fetch', fetcher);

        expect(
          (await app.request(url, { method: 'POST', headers }, base.env as Bindings)).status,
        ).toBe(202);
        expect(queued).toHaveLength(1);

        const originalPut = base.bucket.put;
        const observedSubmittedEtags: Array<string | undefined> = [];
        let submittedPutAttempts = 0;
        base.bucket.put = vi.fn(async (key, value, options) => {
          if (
            key === slotKey &&
            typeof value === 'string' &&
            value.includes('"phase":"submitted"')
          ) {
            submittedPutAttempts += 1;
            const onlyIf = (options as { onlyIf?: { etagMatches?: string } } | undefined)?.onlyIf;
            observedSubmittedEtags.push(onlyIf?.etagMatches);
            if (submittedPutAttempts === 1) {
              // Throw BEFORE committing in R2.
              throw new Error('r2_submitted_pre_commit_error');
            }
          }
          return originalPut(key, value, options);
        });

        const ack = vi.fn();
        const retry = vi.fn();
        const worker = createWorker();
        await worker.queue(
          {
            queue: 'peekaplate-staging-portion-generation',
            messages: [{ body: queued[0]!, ack, retry }],
          },
          base.env,
        );

        expect(submittedPutAttempts).toBe(2);
        expect(observedSubmittedEtags[0]).toBeTruthy();
        expect(observedSubmittedEtags[1]).toBe(observedSubmittedEtags[0]);
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(ack).toHaveBeenCalledTimes(1);
        expect(retry).not.toHaveBeenCalled();
        expect(await readPortionState(base.bucket, baseKey)).toMatchObject({
          status: 'needs_review',
          foreground_sha256: fgHash,
          execution_attempt: 1,
        });
      }

      // (b) Throw-before-commit on all 3 CAS attempts -> never calls processor, does NOT overwrite
      // record.json with terminal failed, requests redelivery, and redelivery reclaims and runs
      // the processor once.
      {
        const base = fixture({
          APP_ENV: 'staging',
          OWNER_WORKFLOW_ENABLED: 'true',
        });
        const queued: PortionQueueMessage[] = [];
        base.env.INGESTION_REPORTS_BUCKET = base.bucket;
        base.env.PORTION_QUEUE = {
          send: vi.fn(async (message: PortionQueueMessage) => {
            queued.push(message);
          }),
        };
        const fetcher = vi.fn(async () => Response.json(readyPayload()));
        vi.stubGlobal('fetch', fetcher);

        expect(
          (await app.request(url, { method: 'POST', headers }, base.env as Bindings)).status,
        ).toBe(202);
        expect(queued).toHaveLength(1);

        const originalPut = base.bucket.put;
        const originalGet = base.bucket.get!;
        const observedSubmittedEtags: Array<string | undefined> = [];
        let failSubmittedPut = true;
        let submittedPutAttempts = 0;
        base.bucket.put = vi.fn(async (key, value, options) => {
          if (
            failSubmittedPut &&
            key === slotKey &&
            typeof value === 'string' &&
            value.includes('"phase":"submitted"')
          ) {
            submittedPutAttempts += 1;
            const onlyIf = (options as { onlyIf?: { etagMatches?: string } } | undefined)?.onlyIf;
            observedSubmittedEtags.push(onlyIf?.etagMatches);
            throw new Error('r2_submitted_pre_commit_outage');
          }
          return originalPut(key, value, options);
        });

        const ack1 = vi.fn();
        const retry1 = vi.fn();
        const worker = createWorker();
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
          await worker.queue(
            {
              queue: 'peekaplate-staging-portion-generation',
              messages: [{ body: queued[0]!, ack: ack1, retry: retry1 }],
            },
            base.env,
          );
        } finally {
          errorSpy.mockRestore();
        }

        expect(submittedPutAttempts).toBe(3);
        expect(new Set(observedSubmittedEtags).size).toBe(1);
        expect(fetcher).not.toHaveBeenCalled();
        expect(ack1).not.toHaveBeenCalled();
        expect(retry1).toHaveBeenCalledTimes(1);
        const retryDelaySeconds = (
          retry1.mock.calls[0]?.[0] as { delaySeconds?: number } | undefined
        )?.delaySeconds;
        expect(typeof retryDelaySeconds).toBe('number');
        expect(retryDelaySeconds!).toBeGreaterThanOrEqual(1);

        // record.json must stay reclaimable executing (never overwritten with terminal failed).
        const midSlot = JSON.parse(
          new TextDecoder().decode(await (await originalGet(slotKey))!.arrayBuffer()),
        );
        expect(midSlot).toMatchObject({
          status: 'processing',
          phase: 'executing',
          execution_attempt: 1,
          dispatch_id: queued[0]!.dispatchId,
        });

        // Outage clears and delayed redelivery arrives once executing lease expires.
        failSubmittedPut = false;
        await vi.advanceTimersByTimeAsync(retryDelaySeconds! * 1000);
        const ack2 = vi.fn();
        const retry2 = vi.fn();
        await worker.queue(
          {
            queue: 'peekaplate-staging-portion-generation',
            messages: [{ body: queued[0]!, ack: ack2, retry: retry2 }],
          },
          base.env,
        );
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(ack2).toHaveBeenCalledTimes(1);
        expect(retry2).not.toHaveBeenCalled();
        expect(await readPortionState(base.bucket, baseKey)).toMatchObject({
          status: 'needs_review',
          foreground_sha256: fgHash,
          execution_attempt: 2,
          dispatch_id: queued[0]!.dispatchId,
        });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('rechecks original executing lease after submitted PUT resolves past expiry and returns marker to a reclaimable state without calling fetch', async () => {
    vi.useFakeTimers();
    try {
      const app = portionApp();
      const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
      const headers = { Authorization: 'Bearer staff-token' };
      const baseKey = previewKey(id(1), id(2), id(3), sourceHash, {});
      const slotKey = `${baseKey}/record.json`;

      // (a) Queue headroom remains: submitted PUT commits after PENDING_PORTION_TTL_MS ->
      // conditionally transitions back to reclaimable queued via CAS on the submitted ETag
      // without invoking fetch, and immediate redelivery runs processor once.
      {
        const base = fixture({
          APP_ENV: 'staging',
          OWNER_WORKFLOW_ENABLED: 'true',
        });
        const queued: PortionQueueMessage[] = [];
        base.env.INGESTION_REPORTS_BUCKET = base.bucket;
        base.env.PORTION_QUEUE = {
          send: vi.fn(async (message: PortionQueueMessage) => {
            queued.push(message);
          }),
        };
        const fetcher = vi.fn(async () => Response.json(readyPayload()));
        vi.stubGlobal('fetch', fetcher);

        expect(
          (await app.request(url, { method: 'POST', headers }, base.env as Bindings)).status,
        ).toBe(202);
        expect(queued).toHaveLength(1);

        const originalPut = base.bucket.put;
        const originalGet = base.bucket.get!;
        let delayFirstSubmittedPut = true;
        let submittedPutPaused!: () => void;
        const submittedPutPausedPromise = new Promise<void>((resolve) => {
          submittedPutPaused = resolve;
        });
        let releaseSubmittedPut!: () => void;
        let submittedCommittedEtag: string | undefined;
        let rollbackMatchedEtag: string | undefined;

        base.bucket.put = vi.fn(async (key, value, options) => {
          if (
            delayFirstSubmittedPut &&
            key === slotKey &&
            typeof value === 'string' &&
            value.includes('"phase":"submitted"')
          ) {
            delayFirstSubmittedPut = false;
            submittedPutPaused();
            await new Promise<void>((resolve) => {
              releaseSubmittedPut = resolve;
            });
            const stored = await originalPut(key, value, options);
            submittedCommittedEtag =
              stored && typeof stored === 'object' && 'etag' in stored
                ? String(stored.etag)
                : undefined;
            return stored;
          }
          if (
            !delayFirstSubmittedPut &&
            key === slotKey &&
            typeof value === 'string' &&
            value.includes('"phase":"queued"')
          ) {
            rollbackMatchedEtag = (options as { onlyIf?: { etagMatches?: string } } | undefined)
              ?.onlyIf?.etagMatches;
          }
          return originalPut(key, value, options);
        });

        const worker = createWorker();
        const ack1 = vi.fn();
        const retry1 = vi.fn();
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
          const run1 = worker.queue(
            {
              queue: 'peekaplate-staging-portion-generation',
              messages: [{ body: queued[0]!, ack: ack1, retry: retry1 }],
            },
            base.env,
          );
          await submittedPutPausedPromise;
          // Cross original executing lease deadline while awaiting the submitted PUT.
          await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS + 1);
          releaseSubmittedPut();
          await run1;
        } finally {
          errorSpy.mockRestore();
        }

        expect(fetcher).not.toHaveBeenCalled();
        expect(ack1).not.toHaveBeenCalled();
        expect(retry1).toHaveBeenCalledTimes(1);
        expect(submittedCommittedEtag).toBeTruthy();
        expect(rollbackMatchedEtag).toBe(submittedCommittedEtag);

        const midSlot = JSON.parse(
          new TextDecoder().decode(await (await originalGet(slotKey))!.arrayBuffer()),
        ) as PortionProgress;
        expect(midSlot).toMatchObject({
          status: 'processing',
          phase: 'queued',
          execution_attempt: 1,
          dispatch_id: queued[0]!.dispatchId,
        });
        expect(midSlot.submitted_at).toBeUndefined();
        expect(midSlot.execution_started_at).toBeUndefined();

        // Immediate redelivery reclaims queued cleanly and runs the processor once.
        const ack2 = vi.fn();
        const retry2 = vi.fn();
        await worker.queue(
          {
            queue: 'peekaplate-staging-portion-generation',
            messages: [{ body: queued[0]!, ack: ack2, retry: retry2 }],
          },
          base.env,
        );
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(ack2).toHaveBeenCalledTimes(1);
        expect(retry2).not.toHaveBeenCalled();
        expect(await readPortionState(base.bucket, baseKey)).toMatchObject({
          status: 'needs_review',
          foreground_sha256: fgHash,
          execution_attempt: 2,
          dispatch_id: queued[0]!.dispatchId,
        });
      }

      // (b) No QUEUED_PORTION_TTL_MS headroom (delayed dequeue), still within
      // EXECUTING_RECOVERY_WINDOW_MS: submitted PUT resolves after PENDING_PORTION_TTL_MS ->
      // conditionally transitions back to reclaimable executing with submitted_at cleared
      // without invoking fetch, and immediate redelivery reclaims and runs processor once.
      {
        const base = fixture({
          APP_ENV: 'staging',
          OWNER_WORKFLOW_ENABLED: 'true',
        });
        const queued: PortionQueueMessage[] = [];
        base.env.INGESTION_REPORTS_BUCKET = base.bucket;
        base.env.PORTION_QUEUE = {
          send: vi.fn(async (message: PortionQueueMessage) => {
            queued.push(message);
          }),
        };
        const fetcher = vi.fn(async () => Response.json(readyPayload()));
        vi.stubGlobal('fetch', fetcher);

        expect(
          (await app.request(url, { method: 'POST', headers }, base.env as Bindings)).status,
        ).toBe(202);
        expect(queued).toHaveLength(1);

        // Advance queue wait near QUEUED_PORTION_TTL_MS before dequeue so post-expiry rollback
        // must use reclaimable executing rather than queued.
        await vi.advanceTimersByTimeAsync(QUEUED_PORTION_TTL_MS - 60_000);

        const originalPut = base.bucket.put;
        const originalGet = base.bucket.get!;
        let delayFirstSubmittedPut = true;
        let submittedPutPaused!: () => void;
        const submittedPutPausedPromise = new Promise<void>((resolve) => {
          submittedPutPaused = resolve;
        });
        let releaseSubmittedPut!: () => void;

        base.bucket.put = vi.fn(async (key, value, options) => {
          if (
            delayFirstSubmittedPut &&
            key === slotKey &&
            typeof value === 'string' &&
            value.includes('"phase":"submitted"')
          ) {
            delayFirstSubmittedPut = false;
            submittedPutPaused();
            await new Promise<void>((resolve) => {
              releaseSubmittedPut = resolve;
            });
          }
          return originalPut(key, value, options);
        });

        const worker = createWorker();
        const ack1 = vi.fn();
        const retry1 = vi.fn();
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
          const run1 = worker.queue(
            {
              queue: 'peekaplate-staging-portion-generation',
              messages: [{ body: queued[0]!, ack: ack1, retry: retry1 }],
            },
            base.env,
          );
          await submittedPutPausedPromise;
          await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS + 1);
          releaseSubmittedPut();
          await run1;
        } finally {
          errorSpy.mockRestore();
        }

        expect(fetcher).not.toHaveBeenCalled();
        expect(ack1).not.toHaveBeenCalled();
        expect(retry1).toHaveBeenCalledTimes(1);

        const midSlot = JSON.parse(
          new TextDecoder().decode(await (await originalGet(slotKey))!.arrayBuffer()),
        ) as PortionProgress;
        expect(midSlot).toMatchObject({
          status: 'processing',
          phase: 'executing',
          execution_attempt: 1,
          dispatch_id: queued[0]!.dispatchId,
        });
        expect(midSlot.submitted_at).toBeUndefined();

        // Immediate redelivery sees expired reclaimable executing and runs processor once.
        const ack2 = vi.fn();
        const retry2 = vi.fn();
        await worker.queue(
          {
            queue: 'peekaplate-staging-portion-generation',
            messages: [{ body: queued[0]!, ack: ack2, retry: retry2 }],
          },
          base.env,
        );
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(ack2).toHaveBeenCalledTimes(1);
        expect(retry2).not.toHaveBeenCalled();
        expect(await readPortionState(base.bucket, baseKey)).toMatchObject({
          status: 'needs_review',
          foreground_sha256: fgHash,
          execution_attempt: 2,
          dispatch_id: queued[0]!.dispatchId,
        });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a transient needs_review write failure and reconciles a lost needs_review ack without discarding the preview', async () => {
    const app = portionApp();
    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const slotKey = `${previewKey(id(1), id(2), id(3), sourceHash, {})}/record.json`;

    // (a) Transient 1st needs_review write failure recovers on retry to needs_review.
    const base1 = fixture({ APP_ENV: 'staging', OWNER_WORKFLOW_ENABLED: 'true' });
    const queued1: PortionQueueMessage[] = [];
    base1.env.INGESTION_REPORTS_BUCKET = base1.bucket;
    base1.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued1.push(message);
      }),
    };
    const fetcher1 = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher1);
    expect(
      (await app.request(url, { method: 'POST', headers }, base1.env as Bindings)).status,
    ).toBe(202);

    const originalPut1 = base1.bucket.put;
    let failedNeedsReviewOnce = false;
    base1.bucket.put = vi.fn(async (key, value, options) => {
      if (
        !failedNeedsReviewOnce &&
        key === slotKey &&
        typeof value === 'string' &&
        value.includes('"status":"needs_review"')
      ) {
        failedNeedsReviewOnce = true;
        throw new Error('r2_needs_review_transient');
      }
      return originalPut1(key, value, options);
    });

    const ack1 = vi.fn();
    const retry1 = vi.fn();
    await createWorker().queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued1[0]!, ack: ack1, retry: retry1 }],
      },
      base1.env,
    );
    expect(failedNeedsReviewOnce).toBe(true);
    expect(fetcher1).toHaveBeenCalledTimes(1);
    expect(ack1).toHaveBeenCalledTimes(1);
    expect(retry1).not.toHaveBeenCalled();
    expect(
      await readPortionState(base1.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'needs_review', foreground_sha256: fgHash });

    // (b) Lost needs_review write ack where R2 actually committed reconciles cleanly to needs_review.
    const base2 = fixture({ APP_ENV: 'staging', OWNER_WORKFLOW_ENABLED: 'true' });
    const queued2: PortionQueueMessage[] = [];
    base2.env.INGESTION_REPORTS_BUCKET = base2.bucket;
    base2.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued2.push(message);
      }),
    };
    const fetcher2 = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher2);
    expect(
      (await app.request(url, { method: 'POST', headers }, base2.env as Bindings)).status,
    ).toBe(202);

    const originalPut2 = base2.bucket.put;
    let lostNeedsReviewAck = false;
    base2.bucket.put = vi.fn(async (key, value, options) => {
      if (
        !lostNeedsReviewAck &&
        key === slotKey &&
        typeof value === 'string' &&
        value.includes('"status":"needs_review"')
      ) {
        lostNeedsReviewAck = true;
        await originalPut2(key, value, options);
        throw new Error('r2_needs_review_ack_lost');
      }
      return originalPut2(key, value, options);
    });

    const ack2 = vi.fn();
    const retry2 = vi.fn();
    await createWorker().queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued2[0]!, ack: ack2, retry: retry2 }],
      },
      base2.env,
    );
    expect(lostNeedsReviewAck).toBe(true);
    expect(fetcher2).toHaveBeenCalledTimes(1);
    expect(ack2).toHaveBeenCalledTimes(1);
    expect(retry2).not.toHaveBeenCalled();
    expect(
      await readPortionState(base2.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'needs_review', foreground_sha256: fgHash });

    // (c) Exhausted transient needs_review writes never overwrite the slot with terminal failed.
    const base3 = fixture({ APP_ENV: 'staging', OWNER_WORKFLOW_ENABLED: 'true' });
    const queued3: PortionQueueMessage[] = [];
    base3.env.INGESTION_REPORTS_BUCKET = base3.bucket;
    base3.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued3.push(message);
      }),
    };
    const fetcher3 = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher3);
    expect(
      (await app.request(url, { method: 'POST', headers }, base3.env as Bindings)).status,
    ).toBe(202);

    const originalPut3 = base3.bucket.put;
    let needsReviewWriteFailures = 0;
    base3.bucket.put = vi.fn(async (key, value, options) => {
      if (
        key === slotKey &&
        typeof value === 'string' &&
        value.includes('"status":"needs_review"')
      ) {
        needsReviewWriteFailures += 1;
        throw new Error('r2_needs_review_outage');
      }
      return originalPut3(key, value, options);
    });

    const ack3 = vi.fn();
    const retry3 = vi.fn();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await createWorker().queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued3[0]!, ack: ack3, retry: retry3 }],
        },
        base3.env,
      );
    } finally {
      errorSpy.mockRestore();
    }
    expect(needsReviewWriteFailures).toBe(3);
    expect(ack3).not.toHaveBeenCalled();
    expect(retry3).toHaveBeenCalledTimes(1);
    // Slot remains in submitted rather than being overwritten with terminal failed.
    expect(
      await readPortionState(base3.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'processing', phase: 'submitted' });
  });

  it('renews the PENDING_PORTION_TTL_MS lease at submission so a slow source read does not truncate post-submission TTL', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };

    let releaseProcessor!: () => void;
    let processorCalled!: () => void;
    const processorCalledPromise = new Promise<void>((resolve) => {
      processorCalled = resolve;
    });
    const fetcher = vi.fn(async () => {
      processorCalled();
      await new Promise<void>((resolve) => {
        releaseProcessor = resolve;
      });
      return Response.json(readyPayload());
    });
    vi.stubGlobal('fetch', fetcher);

    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    expect((await app.request(url, { method: 'POST', headers }, base.env as Bindings)).status).toBe(
      202,
    );

    // Simulate a 200s slow source read after executing claim, before submitted transition.
    const originalGet = base.bucket.get!;
    let slowedSourceRead = false;
    base.bucket.get = vi.fn(async (key: string) => {
      if (!slowedSourceRead && key === queued[0]!.sourceKey) {
        slowedSourceRead = true;
        await new Promise((resolve) => setTimeout(resolve, 200_000));
      }
      return originalGet(key);
    });

    const worker = createWorker();
    const ack1 = vi.fn();
    const retry1 = vi.fn();
    const run1 = worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued[0]!, ack: ack1, retry: retry1 }],
      },
      base.env,
    );

    await vi.advanceTimersByTimeAsync(200_000);
    await processorCalledPromise;

    // Advance 170s past submission (370s past executing_started_at, > PENDING_PORTION_TTL_MS from executing,
    // but 190s still remaining in the renewed post-submission PENDING_PORTION_TTL_MS lease).
    await vi.advanceTimersByTimeAsync(170_000);

    // readPortionState must still see the submitted job as active processing.
    expect(
      await readPortionState(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'processing', phase: 'submitted' });

    // A duplicate delivery arriving now must defer for the remaining ~190s of the submitted lease.
    const ack2 = vi.fn();
    const retry2 = vi.fn();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued[0]!, ack: ack2, retry: retry2 }],
        },
        base.env,
      );
    } finally {
      errorSpy.mockRestore();
    }
    expect(ack2).not.toHaveBeenCalled();
    expect(retry2).toHaveBeenCalledWith({
      delaySeconds: Math.ceil((PENDING_PORTION_TTL_MS - 170_000) / 1000),
    });

    releaseProcessor();
    await run1;
    expect(ack1).toHaveBeenCalledTimes(1);
    expect(
      await readPortionState(base.bucket, previewKey(id(1), id(2), id(3), sourceHash, {})),
    ).toMatchObject({ status: 'needs_review', foreground_sha256: fgHash });
  });

  it('does not mutate a newer expired dispatch when a superseded worker loses its conditional claim', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);

    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const postA = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(postA.status).toBe(202);
    expect(queued).toHaveLength(1);
    const dispatchA = queued[0]!;

    const slotKey = `${previewKey(id(1), id(2), id(3), sourceHash, {})}/record.json`;
    const originalPut = base.bucket.put;
    let releaseWorkerAClaim!: () => void;
    let workerAClaimPaused!: () => void;
    const workerAClaimPausedPromise = new Promise<void>((resolve) => {
      workerAClaimPaused = resolve;
    });
    let pausedOnce = false;
    base.bucket.put = vi.fn(async (key, value, options) => {
      if (
        !pausedOnce &&
        key === slotKey &&
        typeof value === 'string' &&
        value.includes('"phase":"executing"')
      ) {
        pausedOnce = true;
        workerAClaimPaused();
        await new Promise<void>((resolve) => {
          releaseWorkerAClaim = resolve;
        });
      }
      return originalPut(key, value, options);
    });

    // Worker A reads Dispatch A (queued) and stalls right before its conditional executing claim.
    const ackA = vi.fn();
    const retryA = vi.fn();
    const worker = createWorker();
    const workerARun = worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: dispatchA, ack: ackA, retry: retryA }],
      },
      base.env,
    );
    await workerAClaimPausedPromise;

    // Dispatch B replaces the slot as dispatching, then expires past DISPATCH_PORTION_TTL_MS.
    const dispatchBId = id(99);
    const dispatchBStartedAt = new Date().toISOString();
    await originalPut(
      slotKey,
      JSON.stringify({
        status: 'processing',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        started_at: dispatchBStartedAt,
        phase: 'dispatching',
        dispatch_id: dispatchBId,
      }),
    );
    await vi.advanceTimersByTimeAsync(DISPATCH_PORTION_TTL_MS + 1);

    // Worker A resumes, loses its conditional claim, sees Dispatch B, and ACKs without mutating Dispatch B.
    releaseWorkerAClaim();
    await workerARun;

    expect(ackA).toHaveBeenCalledTimes(1);
    expect(retryA).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();

    const rawStored = await base.bucket.get!(slotKey);
    const storedRecord = JSON.parse(new TextDecoder().decode(await rawStored!.arrayBuffer()));
    expect(storedRecord).toMatchObject({
      status: 'processing',
      phase: 'dispatching',
      dispatch_id: dispatchBId,
      started_at: dispatchBStartedAt,
    });
  });

  it.each(['executing', 'submitted'] as const)(
    'does not let a stale execution attempt adopt a replacement attempt ETag and overwrite live %s state',
    async (replacementPhase) => {
      vi.useFakeTimers();
      const app = portionApp();
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      const queued: PortionQueueMessage[] = [];
      base.env.INGESTION_REPORTS_BUCKET = base.bucket;
      base.env.PORTION_QUEUE = {
        send: vi.fn(async (message: PortionQueueMessage) => {
          queued.push(message);
        }),
      };
      const fetcher = vi.fn(async (input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/bg.svg')) return new Response(bgBytes);
        if (url.endsWith('/dish.webp')) return new Response(fgBytes);
        return Response.json(readyPayload());
      });
      vi.stubGlobal('fetch', fetcher);

      const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
      const headers = { Authorization: 'Bearer staff-token' };
      const postRes = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
      expect(postRes.status).toBe(202);
      expect(queued).toHaveLength(1);

      const slotKey = `${previewKey(id(1), id(2), id(3), sourceHash, {})}/record.json`;
      const originalGet = base.bucket.get!;
      const originalPut = base.bucket.put;
      let releaseAttempt1SourceRead!: () => void;
      let attempt1Paused!: () => void;
      const attempt1PausedPromise = new Promise<void>((resolve) => {
        attempt1Paused = resolve;
      });
      let failAttempt1SourceRead = true;
      base.bucket.get = vi.fn(async (key: string) => {
        if (failAttempt1SourceRead && key === queued[0]!.sourceKey) {
          failAttempt1SourceRead = false;
          attempt1Paused();
          await new Promise<void>((resolve) => {
            releaseAttempt1SourceRead = resolve;
          });
          throw new Error('stale_attempt_source_read_failed');
        }
        return originalGet(key);
      });

      const worker = createWorker();
      const ack1 = vi.fn();
      const retry1 = vi.fn();
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      let attempt1Run!: Promise<void>;
      try {
        attempt1Run = worker.queue(
          {
            queue: 'peekaplate-staging-portion-generation',
            messages: [{ body: queued[0]!, ack: ack1, retry: retry1 }],
          },
          base.env,
        );
        await attempt1PausedPromise;

        // Advance past execution lease expiry so attempt 2 reclaims the same dispatch_id.
        await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS + 1);
        const nowIso = new Date().toISOString();
        await originalPut(
          slotKey,
          JSON.stringify({
            status: 'processing',
            photo_sha256: sourceHash,
            dish_id: id(2),
            draft_revision_id: id(3),
            started_at: nowIso,
            execution_started_at: nowIso,
            execution_attempt: 2,
            phase: replacementPhase,
            ...(replacementPhase === 'submitted' ? { submitted_at: nowIso } : {}),
            dispatch_id: queued[0]!.dispatchId,
          }),
        );

        // Attempt 1 wakes up, fails its source read, and must NOT adopt attempt 2's ETag or overwrite it.
        releaseAttempt1SourceRead();
        await attempt1Run;
      } finally {
        errorSpy.mockRestore();
      }

      expect(ack1).toHaveBeenCalledTimes(1);
      expect(retry1).not.toHaveBeenCalled();

      const rawStored = await originalGet(slotKey);
      const storedRecord = JSON.parse(new TextDecoder().decode(await rawStored!.arrayBuffer()));
      expect(storedRecord).toMatchObject({
        status: 'processing',
        phase: replacementPhase,
        execution_attempt: 2,
        dispatch_id: queued[0]!.dispatchId,
      });
    },
  );

  it('recovers a durable validated needs_review result on redelivery without repeating paid processing even after lease expiry', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const baseKey = previewKey(id(1), id(2), id(3), sourceHash, {});
    const slotKey = `${baseKey}/record.json`;

    for (const expireLeaseBeforeRedelivery of [false, true]) {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      const queued: PortionQueueMessage[] = [];
      base.env.INGESTION_REPORTS_BUCKET = base.bucket;
      base.env.PORTION_QUEUE = {
        send: vi.fn(async (message: PortionQueueMessage) => {
          queued.push(message);
        }),
      };
      const fetcher = vi.fn(async () => Response.json(readyPayload()));
      vi.stubGlobal('fetch', fetcher);

      const postRes = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
      expect(postRes.status).toBe(202);
      expect(queued).toHaveLength(1);

      const originalPut = base.bucket.put;
      let blockNeedsReviewRecordWrites = true;
      let needsReviewWriteFailures = 0;
      base.bucket.put = vi.fn(async (key, value, options) => {
        if (
          blockNeedsReviewRecordWrites &&
          key === slotKey &&
          typeof value === 'string' &&
          value.includes('"status":"needs_review"')
        ) {
          needsReviewWriteFailures += 1;
          throw new Error('r2_needs_review_outage');
        }
        return originalPut(key, value, options);
      });

      const worker = createWorker();
      const ack1 = vi.fn();
      const retry1 = vi.fn();
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await worker.queue(
          {
            queue: 'peekaplate-staging-portion-generation',
            messages: [{ body: queued[0]!, ack: ack1, retry: retry1 }],
          },
          base.env,
        );
      } finally {
        errorSpy.mockRestore();
      }

      expect(needsReviewWriteFailures).toBe(3);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(ack1).not.toHaveBeenCalled();
      expect(retry1).toHaveBeenCalledWith({ delaySeconds: 5 });

      // End the R2 outage and optionally advance past the full execution lease TTL.
      blockNeedsReviewRecordWrites = false;
      if (expireLeaseBeforeRedelivery) {
        await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS + 1);
      }

      const ack2 = vi.fn();
      const retry2 = vi.fn();
      await worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued[0]!, ack: ack2, retry: retry2 }],
        },
        base.env,
      );

      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(ack2).toHaveBeenCalledTimes(1);
      expect(retry2).not.toHaveBeenCalled();
      expect(await readPortionState(base.bucket, baseKey)).toMatchObject({
        status: 'needs_review',
        foreground_sha256: fgHash,
        dispatch_id: queued[0]!.dispatchId,
      });
    }
  });

  it('rechecks execution lease before executing -> submitted CAS after a slow source read with no competing worker', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const baseKey = previewKey(id(1), id(2), id(3), sourceHash, {});
    const slotKey = `${baseKey}/record.json`;

    // (a) Slow source read expires execution lease within recovery window (no competing worker):
    // do NOT invoke processor; route through reclaim so redelivery completes cleanly.
    const base1 = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued1: PortionQueueMessage[] = [];
    base1.env.INGESTION_REPORTS_BUCKET = base1.bucket;
    base1.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued1.push(message);
      }),
    };
    const fetcher1 = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher1);

    expect(
      (await app.request(url, { method: 'POST', headers }, base1.env as Bindings)).status,
    ).toBe(202);
    expect(queued1).toHaveLength(1);

    const originalGet1 = base1.bucket.get!;
    let delayFirstSourceRead = true;
    let releaseSourceRead!: () => void;
    let sourceReadPaused!: () => void;
    const sourceReadPausedPromise = new Promise<void>((resolve) => {
      sourceReadPaused = resolve;
    });
    base1.bucket.get = vi.fn(async (key: string) => {
      if (delayFirstSourceRead && key === queued1[0]!.sourceKey) {
        delayFirstSourceRead = false;
        sourceReadPaused();
        await new Promise<void>((resolve) => {
          releaseSourceRead = resolve;
        });
      }
      return originalGet1(key);
    });

    const worker = createWorker();
    const ack1 = vi.fn();
    const retry1 = vi.fn();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const run1 = worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued1[0]!, ack: ack1, retry: retry1 }],
        },
        base1.env,
      );
      await sourceReadPausedPromise;
      await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS + 1);
      releaseSourceRead();
      await run1;
    } finally {
      errorSpy.mockRestore();
    }

    expect(fetcher1).not.toHaveBeenCalled();
    expect(ack1).not.toHaveBeenCalled();
    expect(retry1).toHaveBeenCalledTimes(1);
    const midSlot = JSON.parse(
      new TextDecoder().decode(await (await originalGet1(slotKey))!.arrayBuffer()),
    );
    expect(midSlot).toMatchObject({
      status: 'processing',
      phase: 'executing',
      execution_attempt: 1,
      dispatch_id: queued1[0]!.dispatchId,
    });

    // Redelivery reclaims the expired executing lease, invokes processor once, and finishes.
    const ack1Reclaim = vi.fn();
    const retry1Reclaim = vi.fn();
    await worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued1[0]!, ack: ack1Reclaim, retry: retry1Reclaim }],
      },
      base1.env,
    );
    expect(fetcher1).toHaveBeenCalledTimes(1);
    expect(ack1Reclaim).toHaveBeenCalledTimes(1);
    expect(retry1Reclaim).not.toHaveBeenCalled();
    expect(await readPortionState(base1.bucket, baseKey)).toMatchObject({
      status: 'needs_review',
      foreground_sha256: fgHash,
    });

    // (b) Slow source read exceeds both execution lease and recovery window (no competing worker):
    // do NOT invoke processor; finalize as processing_interrupted and ack.
    const base2 = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued2: PortionQueueMessage[] = [];
    base2.env.INGESTION_REPORTS_BUCKET = base2.bucket;
    base2.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued2.push(message);
      }),
    };
    const fetcher2 = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher2);

    expect(
      (await app.request(url, { method: 'POST', headers }, base2.env as Bindings)).status,
    ).toBe(202);
    expect(queued2).toHaveLength(1);

    const originalGet2 = base2.bucket.get!;
    let delaySecondSourceRead = true;
    let releaseSourceRead2!: () => void;
    let sourceReadPaused2!: () => void;
    const sourceReadPausedPromise2 = new Promise<void>((resolve) => {
      sourceReadPaused2 = resolve;
    });
    base2.bucket.get = vi.fn(async (key: string) => {
      if (delaySecondSourceRead && key === queued2[0]!.sourceKey) {
        delaySecondSourceRead = false;
        sourceReadPaused2();
        await new Promise<void>((resolve) => {
          releaseSourceRead2 = resolve;
        });
      }
      return originalGet2(key);
    });

    const ack2 = vi.fn();
    const retry2 = vi.fn();
    const run2 = worker.queue(
      {
        queue: 'peekaplate-staging-portion-generation',
        messages: [{ body: queued2[0]!, ack: ack2, retry: retry2 }],
      },
      base2.env,
    );
    await sourceReadPausedPromise2;
    await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS + EXECUTING_RECOVERY_WINDOW_MS + 1);
    releaseSourceRead2();
    await run2;

    expect(fetcher2).not.toHaveBeenCalled();
    expect(ack2).toHaveBeenCalledTimes(1);
    expect(retry2).not.toHaveBeenCalled();
    expect(await readPortionState(base2.bucket, baseKey)).toMatchObject({
      status: 'failed',
      failureReason: 'processing_interrupted',
    });
  });

  it('recovers durable needs_review on replacement POST after lease expiry without repeating processing', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const baseKey = previewKey(id(1), id(2), id(3), sourceHash, {});
    const slotKey = `${baseKey}/record.json`;

    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };
    const fetcher = vi.fn(async () => Response.json(readyPayload()));
    vi.stubGlobal('fetch', fetcher);

    const post1 = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(post1.status).toBe(202);
    expect(queued).toHaveLength(1);

    const originalPut = base.bucket.put;
    let blockNeedsReviewRecordWrites = true;
    let needsReviewWriteFailures = 0;
    base.bucket.put = vi.fn(async (key, value, options) => {
      if (
        blockNeedsReviewRecordWrites &&
        key === slotKey &&
        typeof value === 'string' &&
        value.includes('"status":"needs_review"')
      ) {
        needsReviewWriteFailures += 1;
        throw new Error('r2_needs_review_outage');
      }
      return originalPut(key, value, options);
    });

    const worker = createWorker();
    const ack1 = vi.fn();
    const retry1 = vi.fn();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued[0]!, ack: ack1, retry: retry1 }],
        },
        base.env,
      );
    } finally {
      errorSpy.mockRestore();
    }

    expect(needsReviewWriteFailures).toBe(3);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(ack1).not.toHaveBeenCalled();
    expect(retry1).toHaveBeenCalledWith({ delaySeconds: 5 });

    // End outage and expire the submitted lease before any redelivery arrives.
    blockNeedsReviewRecordWrites = false;
    await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS + 1);

    // Replacement POST must recover the durable needs_review result via CAS and NOT re-enqueue.
    const post2 = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(post2.status).toBe(200);
    expect(await post2.json()).toMatchObject({
      portionReview: {
        status: 'needs_review',
        foreground_sha256: fgHash,
        dispatch_id: queued[0]!.dispatchId,
      },
    });
    expect(queued).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await readPortionState(base.bucket, baseKey)).toMatchObject({
      status: 'needs_review',
      foreground_sha256: fgHash,
      dispatch_id: queued[0]!.dispatchId,
    });
  });

  it('rechecks durable result after crossing lease expiry on redelivery instead of finalizing processing_interrupted', async () => {
    vi.useFakeTimers();
    const app = portionApp();
    const url = `https://test/venues/${id(1)}/drafts/${id(2)}/photos/${id(3)}/portion`;
    const headers = { Authorization: 'Bearer staff-token' };
    const baseKey = previewKey(id(1), id(2), id(3), sourceHash, {});
    const slotKey = `${baseKey}/record.json`;

    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const queued: PortionQueueMessage[] = [];
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    base.env.PORTION_QUEUE = {
      send: vi.fn(async (message: PortionQueueMessage) => {
        queued.push(message);
      }),
    };
    let releaseProcessor!: () => void;
    let processorStarted!: () => void;
    const processorStartedPromise = new Promise<void>((resolve) => {
      processorStarted = resolve;
    });
    const fetcher = vi.fn(async () => {
      processorStarted();
      await new Promise<void>((resolve) => {
        releaseProcessor = resolve;
      });
      return Response.json(readyPayload());
    });
    vi.stubGlobal('fetch', fetcher);

    const postRes = await app.request(url, { method: 'POST', headers }, base.env as Bindings);
    expect(postRes.status).toBe(202);
    expect(queued).toHaveLength(1);

    const originalGet = base.bucket.get!;
    const originalPut = base.bucket.put;
    let blockNeedsReviewRecordWrites = true;
    base.bucket.put = vi.fn(async (key, value, options) => {
      if (
        blockNeedsReviewRecordWrites &&
        key === slotKey &&
        typeof value === 'string' &&
        value.includes('"status":"needs_review"')
      ) {
        throw new Error('r2_needs_review_outage');
      }
      return originalPut(key, value, options);
    });

    const worker = createWorker();
    const ack1 = vi.fn();
    const retry1 = vi.fn();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // Worker 1 claims executing -> submitted and pauses inside processor.
      const run1 = worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued[0]!, ack: ack1, retry: retry1 }],
        },
        base.env,
      );
      await processorStartedPromise;

      // Advance to just before lease expiry.
      await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS - 100);

      // Pause duplicate worker 2 while reading the (still absent) durable result key.
      const resultKey = `${baseKey}/results/${queued[0]!.dispatchId}-1.json`;
      let pauseFirstResultRead = true;
      let releaseDuplicateResultRead!: () => void;
      let duplicateResultReadPaused!: () => void;
      const duplicateResultReadPausedPromise = new Promise<void>((resolve) => {
        duplicateResultReadPaused = resolve;
      });
      base.bucket.get = vi.fn(async (key: string) => {
        if (pauseFirstResultRead && key === resultKey) {
          pauseFirstResultRead = false;
          duplicateResultReadPaused();
          await new Promise<void>((resolve) => {
            releaseDuplicateResultRead = resolve;
          });
          // Duplicate observed null before expiry.
          return null;
        }
        return originalGet(key);
      });

      const ack2 = vi.fn();
      const retry2 = vi.fn();
      const run2 = worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued[0]!, ack: ack2, retry: retry2 }],
        },
        base.env,
      );
      await duplicateResultReadPausedPromise;

      // Original worker finishes processor, persists durable result, and fails all 3 marker writes.
      releaseProcessor();
      await run1;
      expect(ack1).not.toHaveBeenCalled();
      expect(retry1).toHaveBeenCalledWith({ delaySeconds: 5 });

      // Outage ends and lease expires while duplicate is still returning from its pre-expiry read.
      blockNeedsReviewRecordWrites = false;
      await vi.advanceTimersByTimeAsync(200);
      releaseDuplicateResultRead();
      await run2;

      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(ack2).toHaveBeenCalledTimes(1);
      expect(retry2).not.toHaveBeenCalled();
      expect(await readPortionState(base.bucket, baseKey)).toMatchObject({
        status: 'needs_review',
        foreground_sha256: fgHash,
        dispatch_id: queued[0]!.dispatchId,
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('rejects malformed durable results (original normalization in generated slot or missing relief) during recovery', async () => {
    vi.useFakeTimers();
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const generatedKey = previewKey(id(1), id(2), id(3), sourceHash, {}, 3);
    const dispatchId = id(99);
    const expiredAt = new Date(Date.now() - PENDING_PORTION_TTL_MS - 1_000).toISOString();
    const submittedMarker = {
      status: 'processing' as const,
      photo_sha256: sourceHash,
      dish_id: id(2),
      draft_revision_id: id(3),
      started_at: expiredAt,
      execution_started_at: expiredAt,
      submitted_at: expiredAt,
      phase: 'submitted' as const,
      dispatch_id: dispatchId,
      execution_attempt: 1,
    };
    const validPortion = readyPayload().portion;
    await base.bucket.put(`${generatedKey}/0-background.svg`, bgBytes.buffer as ArrayBuffer);
    await base.bucket.put(`${generatedKey}/1-foreground.webp`, fgBytes.buffer as ArrayBuffer);

    // (a) Original normalization stored in a composition-v3/generated slot must be rejected.
    await base.bucket.put(`${generatedKey}/record.json`, JSON.stringify(submittedMarker));
    await base.bucket.put(
      `${generatedKey}/results/${dispatchId}-1.json`,
      JSON.stringify({
        status: 'needs_review',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchId,
        updated_at: new Date().toISOString(),
        foreground_sha256: fgHash,
        foreground_size: fgBytes.byteLength,
        portion: {
          ...validPortion,
          composition: {
            ...validPortion.composition,
            normalization: 'original',
          },
        },
      }),
    );
    expect(await readPortionState(base.bucket, generatedKey)).toMatchObject({
      status: 'failed',
      failureReason: 'processing_interrupted',
    });

    // (b) Missing depth relief in a composition slot must be rejected.
    await base.bucket.put(`${generatedKey}/record.json`, JSON.stringify(submittedMarker));
    await base.bucket.put(
      `${generatedKey}/results/${dispatchId}-1.json`,
      JSON.stringify({
        status: 'needs_review',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchId,
        updated_at: new Date().toISOString(),
        foreground_sha256: fgHash,
        foreground_size: fgBytes.byteLength,
        portion: {
          ...validPortion,
          layers: validPortion.layers.map((layer) => {
            const { relief: _relief, ...withoutRelief } = layer;
            return withoutRelief;
          }),
        },
      }),
    );
    expect(await readPortionState(base.bucket, generatedKey)).toMatchObject({
      status: 'failed',
      failureReason: 'processing_interrupted',
    });
  });

  it('recovers and promotes a generated durable result before rejecting a conflicting angle=original replacement claim with one processor call', async () => {
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const dispatchId = id(98);
    const expiredAt = new Date(Date.now() - PENDING_PORTION_TTL_MS - 1_000).toISOString();
    const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
    const validPortion = readyPayload().portion;
    const submittedMarker = {
      status: 'processing' as const,
      photo_sha256: sourceHash,
      dish_id: id(2),
      draft_revision_id: id(3),
      started_at: expiredAt,
      execution_started_at: expiredAt,
      submitted_at: expiredAt,
      phase: 'submitted' as const,
      dispatch_id: dispatchId,
      execution_attempt: 1,
    };
    await base.bucket.put(
      `${slotPrefix}/${portionLayerName(validPortion, 0)}`,
      bgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(
      `${slotPrefix}/${portionLayerName(validPortion, 1)}`,
      fgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(`${slotPrefix}/record.json`, JSON.stringify(submittedMarker));
    await base.bucket.put(
      `${slotPrefix}/results/${dispatchId}-1.json`,
      JSON.stringify({
        status: 'needs_review',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchId,
        updated_at: new Date().toISOString(),
        foreground_sha256: fgHash,
        foreground_size: fgBytes.byteLength,
        portion: validPortion,
      }),
    );

    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);

    // An explicit angle=original replacement claim sharing the v2 key must promote the valid
    // generated durable result and then reject with another_angle_already_processed instead of
    // overwriting the slot or invoking the processor again.
    await expect(
      claimPrivateDishPhoto({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: { useOriginalAngle: true },
        phase: 'dispatching',
      }),
    ).rejects.toThrow('another_angle_already_processed');

    expect(fetcher).not.toHaveBeenCalled();
    expect(await readPrivatePortion(base.bucket, slotPrefix)).toMatchObject({
      status: 'needs_review',
      dispatch_id: dispatchId,
      foreground_sha256: fgHash,
    });
  });

  it('keeps durable result recoverable across the GET expiry race on subsequent GET, retry POST, and queue redelivery with 1 processor call', async () => {
    vi.useFakeTimers();
    const queued: PortionQueueMessage[] = [];
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
      PORTION_QUEUE: {
        send: async (message: PortionQueueMessage) => {
          queued.push(message);
        },
      },
    });
    base.env.INGESTION_REPORTS_BUCKET = base.bucket;
    const baseKey = previewKey(id(1), id(2), id(3), sourceHash, {});
    const recordKey = `${baseKey}/record.json`;

    let releaseProcessor!: () => void;
    const processorPaused = new Promise<void>((resolve) => {
      releaseProcessor = resolve;
    });
    let notifyProcessorEntered!: () => void;
    const processorEntered = new Promise<void>((resolve) => {
      notifyProcessorEntered = resolve;
    });
    const fetcher = vi.fn(async () => {
      notifyProcessorEntered();
      await processorPaused;
      return Response.json(readyPayload());
    });
    vi.stubGlobal('fetch', fetcher);

    const claimed = await claimPrivateDishPhoto({
      bucket: base.bucket,
      venueId: id(1),
      draftId: id(2),
      photoId: id(3),
      sourceHash,
      composition: {},
      phase: 'dispatching',
    });
    expect(claimed.claimEtag).toBeTruthy();
    expect(claimed.dispatchId).toBeTruthy();
    await base.env.PORTION_QUEUE!.send({
      venueId: id(1),
      draftId: id(2),
      photoId: id(3),
      sourceKey: base.sourceKey,
      sourceHash,
      sourceSize: base.sourceSize,
      composition: {},
      claimEtag: claimed.claimEtag!,
      dispatchId: claimed.dispatchId!,
    });
    await markPrivateDishPhotoQueued({
      bucket: base.bucket,
      venueId: id(1),
      draftId: id(2),
      photoId: id(3),
      sourceHash,
      composition: {},
      claimEtag: claimed.claimEtag!,
      progress: claimed.record as PortionProgress,
    });

    let blockNeedsReviewRecordWrites = true;
    let pauseInterruptedWrite = false;
    let notifyGetPausedBeforeInterruptedPut!: () => void;
    const getPausedBeforeInterruptedPut = new Promise<void>((resolve) => {
      notifyGetPausedBeforeInterruptedPut = resolve;
    });
    let releaseGetInterruptedPut!: () => void;
    const getInterruptedPutGate = new Promise<void>((resolve) => {
      releaseGetInterruptedPut = resolve;
    });
    const origPut = base.bucket.put.bind(base.bucket);
    base.bucket.put = (async (k: string, value: unknown, options?: unknown) => {
      if (
        k === recordKey &&
        typeof value === 'string' &&
        value.includes('"status":"needs_review"') &&
        blockNeedsReviewRecordWrites
      ) {
        throw new Error('r2_transient_marker_outage');
      }
      if (
        pauseInterruptedWrite &&
        k === recordKey &&
        typeof value === 'string' &&
        value.includes('"failureReason":"processing_interrupted"')
      ) {
        pauseInterruptedWrite = false;
        notifyGetPausedBeforeInterruptedPut();
        await getInterruptedPutGate;
      }
      return origPut(k, value as ArrayBuffer | string, options as never);
    }) as typeof base.bucket.put;

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const worker = createWorker();
      const ack1 = vi.fn();
      const retry1 = vi.fn();
      const run1 = worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued[0]!, ack: ack1, retry: retry1 }],
        },
        base.env,
      );
      await processorEntered;

      // Expire the submitted lease while the processor is finishing.
      await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS + 1_000);

      // GET reads the expired submitted marker and sees an empty durable result slot,
      // then pauses right before writing processing_interrupted.
      pauseInterruptedWrite = true;
      const racedGet = readPortionState(base.bucket, baseKey, {});
      await getPausedBeforeInterruptedPut;

      // Worker finishes processor, saves durable result, and fails all 3 record.json writes.
      releaseProcessor();
      await run1;
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(retry1).toHaveBeenCalledWith({ delaySeconds: 5 });

      // Raced GET wins the expiry CAS, rechecks the durable result committed while its
      // expiry write was in flight, and promotes/returns needs_review directly (not failed).
      blockNeedsReviewRecordWrites = false;
      releaseGetInterruptedPut();
      const racedGetResult = await racedGet;
      expect(racedGetResult).toMatchObject({
        status: 'needs_review',
        dispatch_id: claimed.dispatchId,
        foreground_sha256: fgHash,
      });
      expect(await readPrivatePortion(base.bucket, baseKey)).toMatchObject({
        status: 'needs_review',
        dispatch_id: claimed.dispatchId,
      });

      const interruptedRaw = JSON.stringify({
        status: 'failed',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: claimed.dispatchId,
        execution_attempt: 1,
        accepted_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        failureReason: 'processing_interrupted',
        message: 'Processing failed; original photo retained.',
      });

      // (a) Subsequent GET against a persisted processing_interrupted marker recovers needs_review via CAS.
      await origPut(recordKey, interruptedRaw);
      expect(await readPortionState(base.bucket, baseKey, {})).toMatchObject({
        status: 'needs_review',
        dispatch_id: claimed.dispatchId,
        foreground_sha256: fgHash,
      });
      expect(await readPrivatePortion(base.bucket, baseKey)).toMatchObject({
        status: 'needs_review',
        dispatch_id: claimed.dispatchId,
      });

      // (b) Subsequent retry POST recovers and promotes needs_review without re-dispatching.
      await origPut(recordKey, interruptedRaw);
      const retryClaim = await claimPrivateDishPhoto({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        phase: 'dispatching',
      });
      expect(retryClaim.claimEtag).toBeNull();
      expect(retryClaim.record).toMatchObject({
        status: 'needs_review',
        dispatch_id: claimed.dispatchId,
        foreground_sha256: fgHash,
      });
      expect(await readPrivatePortion(base.bucket, baseKey)).toMatchObject({
        status: 'needs_review',
        dispatch_id: claimed.dispatchId,
      });

      // (c) Queue redelivery recovers and promotes needs_review and acks with 1 processor call total.
      await origPut(recordKey, interruptedRaw);
      const ack2 = vi.fn();
      const retry2 = vi.fn();
      await worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: queued[0]!, ack: ack2, retry: retry2 }],
        },
        base.env,
      );
      expect(ack2).toHaveBeenCalledTimes(1);
      expect(retry2).not.toHaveBeenCalled();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(await readPrivatePortion(base.bucket, baseKey)).toMatchObject({
        status: 'needs_review',
        dispatch_id: claimed.dispatchId,
        foreground_sha256: fgHash,
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('promotes needs_review and rejects conflicting angle=original retry POST against a raced processing_interrupted marker', async () => {
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const dispatchId = id(97);
    const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
    const validPortion = readyPayload().portion;
    await base.bucket.put(
      `${slotPrefix}/${portionLayerName(validPortion, 0)}`,
      bgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(
      `${slotPrefix}/${portionLayerName(validPortion, 1)}`,
      fgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(
      `${slotPrefix}/record.json`,
      JSON.stringify({
        status: 'failed',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchId,
        execution_attempt: 1,
        accepted_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        failureReason: 'processing_interrupted',
        message: 'Processing failed; original photo retained.',
      }),
    );
    await base.bucket.put(
      `${slotPrefix}/results/${dispatchId}-1.json`,
      JSON.stringify({
        status: 'needs_review',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchId,
        updated_at: new Date().toISOString(),
        foreground_sha256: fgHash,
        foreground_size: fgBytes.byteLength,
        portion: validPortion,
      }),
    );

    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);

    await expect(
      claimPrivateDishPhoto({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: { useOriginalAngle: true },
        phase: 'dispatching',
      }),
    ).rejects.toThrow('another_angle_already_processed');

    expect(fetcher).not.toHaveBeenCalled();
    expect(await readPrivatePortion(base.bucket, slotPrefix)).toMatchObject({
      status: 'needs_review',
      dispatch_id: dispatchId,
      foreground_sha256: fgHash,
    });
  });

  it('fails closed with retryable 503 on transient R2 read error during processing_interrupted durable check without starting a second dispatch', async () => {
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const dispatchId = id(96);
    const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
    const resultPath = `${slotPrefix}/results/${dispatchId}-1.json`;
    await base.bucket.put(
      `${slotPrefix}/record.json`,
      JSON.stringify({
        status: 'failed',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchId,
        execution_attempt: 1,
        accepted_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        failureReason: 'processing_interrupted',
        message: 'Processing failed; original photo retained.',
      }),
    );

    const origGet = base.bucket.get!.bind(base.bucket);
    base.bucket.get = async (k: string) => {
      if (k === resultPath) throw new Error('r2_transient_read_error');
      return origGet(k);
    };

    await expect(
      claimPrivateDishPhoto({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        phase: 'dispatching',
      }),
    ).rejects.toMatchObject({
      reason: 'service_unavailable',
      retryable: true,
    });

    await expect(readPortionState(base.bucket, slotPrefix, {})).rejects.toMatchObject({
      reason: 'service_unavailable',
      retryable: true,
    });

    // Marker must remain untouched (no new dispatching claim written).
    base.bucket.get = origGet;
    expect(await readPrivatePortion(base.bucket, slotPrefix)).toMatchObject({
      status: 'failed',
      failureReason: 'processing_interrupted',
      dispatch_id: dispatchId,
      execution_attempt: 1,
    });
  });

  it('leaves non-interrupted failures retryable without promoting unrelated durable results', async () => {
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const dispatchId = id(95);
    const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
    const validPortion = readyPayload().portion;
    await base.bucket.put(
      `${slotPrefix}/${portionLayerName(validPortion, 0)}`,
      bgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(
      `${slotPrefix}/${portionLayerName(validPortion, 1)}`,
      fgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(
      `${slotPrefix}/record.json`,
      JSON.stringify({
        status: 'failed',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchId,
        execution_attempt: 1,
        accepted_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        failureReason: 'processing_failed',
        message: 'Processing failed; original photo retained.',
      }),
    );
    await base.bucket.put(
      `${slotPrefix}/results/${dispatchId}-1.json`,
      JSON.stringify({
        status: 'needs_review',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchId,
        updated_at: new Date().toISOString(),
        foreground_sha256: fgHash,
        foreground_size: fgBytes.byteLength,
        portion: validPortion,
      }),
    );

    expect(await readPortionState(base.bucket, slotPrefix, {})).toMatchObject({
      status: 'failed',
      failureReason: 'processing_failed',
    });
    const claimed = await claimPrivateDishPhoto({
      bucket: base.bucket,
      venueId: id(1),
      draftId: id(2),
      photoId: id(3),
      sourceHash,
      composition: {},
      phase: 'dispatching',
    });
    expect(claimed.claimEtag).toBeTruthy();
    expect(claimed.record).toMatchObject({ status: 'processing', phase: 'dispatching' });
  });

  it.each(['dispatch', 'submission'])('recovers an earlier result during %s', async (timing) => {
    for (const retryComposition of [{}, { useOriginalAngle: true }] as const) {
      vi.useFakeTimers();
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const queued: PortionQueueMessage[] = [];
        const base = fixture({
          APP_ENV: 'staging',
          OWNER_WORKFLOW_ENABLED: 'true',
          PORTION_QUEUE: {
            send: async (message: PortionQueueMessage) => {
              queued.push(message);
            },
          },
        });
        base.env.INGESTION_REPORTS_BUCKET = base.bucket;
        const baseKey = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
        const recordKey = `${baseKey}/record.json`;
        const worker = createWorker();
        const ready = readyPayload();

        const claimed1 = await claimPrivateDishPhoto({
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceHash,
          composition: {},
          phase: 'dispatching',
        });
        expect(claimed1.claimEtag).toBeTruthy();
        expect(claimed1.dispatchId).toBeTruthy();
        const durablePath1 = `${baseKey}/results/${claimed1.dispatchId}-1.json`;

        const msg1: PortionQueueMessage = {
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          claimEtag: claimed1.claimEtag!,
          dispatchId: claimed1.dispatchId,
        };
        queued.push(msg1);
        await markPrivateDishPhotoQueued({
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceHash,
          composition: {},
          claimEtag: claimed1.claimEtag!,
          progress: claimed1.record as PortionProgress,
        });

        let workerPausedBeforeDurableWrite!: () => void;
        const workerAtDurableWrite = new Promise<void>((resolve) => {
          workerPausedBeforeDurableWrite = resolve;
        });
        let releaseWorkerDurableWrite!: () => void;
        const workerDurableWriteGate = new Promise<void>((resolve) => {
          releaseWorkerDurableWrite = resolve;
        });

        let retryPausedBeforeClaimPut!: () => void;
        const retryAtClaimPut = new Promise<void>((resolve) => {
          retryPausedBeforeClaimPut = resolve;
        });
        let releaseRetryClaimPut!: () => void;
        const retryClaimPutGate = new Promise<void>((resolve) => {
          releaseRetryClaimPut = resolve;
        });
        let pauseNextDispatchingPut = false;

        const origPut = base.bucket.put.bind(base.bucket);
        base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
          if (timing === 'submission' && k === recordKey && typeof value === 'string') {
            const next = JSON.parse(value);
            if (next.phase === 'submitted' && next.dispatch_id !== claimed1.dispatchId) {
              releaseWorkerDurableWrite();
              await run1;
              expect(await base.bucket.get!(durablePath1)).toBeTruthy();
            }
          }
          if (k === durablePath1) {
            workerPausedBeforeDurableWrite();
            await workerDurableWriteGate;
            return origPut(k, value as never, options as never);
          }
          if (k === recordKey && typeof value === 'string' && pauseNextDispatchingPut) {
            const parsed = JSON.parse(value) as { status?: string; phase?: string };
            if (parsed.status === 'processing' && parsed.phase === 'dispatching') {
              pauseNextDispatchingPut = false;
              retryPausedBeforeClaimPut();
              await retryClaimPutGate;
            }
          }
          return origPut(k, value as never, options as never);
        };

        const fetcher = vi.fn().mockResolvedValue(Response.json(ready));
        vi.stubGlobal('fetch', fetcher);

        const ack1 = vi.fn();
        const retry1 = vi.fn();
        const run1 = worker.queue(
          {
            queue: 'peekaplate-staging-portion-generation',
            messages: [{ body: msg1, ack: ack1, retry: retry1 }],
          },
          base.env,
        );

        // Step 1: Worker 1 stores layers and pauses right before durable result write.
        await workerAtDurableWrite;
        expect(fetcher).toHaveBeenCalledTimes(1);

        // Step 2: GET expires submitted marker as processing_interrupted.
        await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS + 1_000);
        expect(await readPortionState(base.bucket, baseKey, {})).toMatchObject({
          status: 'failed',
          failureReason: 'processing_interrupted',
          dispatch_id: claimed1.dispatchId,
          execution_attempt: 1,
        });

        // Step 3: Retry POST reads empty durable slot and pauses right before claiming replacement.
        pauseNextDispatchingPut = true;
        const retryClaimPromise = claimPrivateDishPhoto({
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceHash,
          composition: retryComposition,
          phase: 'dispatching',
        });
        await retryAtClaimPut;

        // Step 4: Worker 1 persists durable needs_review (loses record.json CAS against interrupted marker).
        if (timing === 'dispatch') {
          releaseWorkerDurableWrite();
          await run1;
          expect(fetcher).toHaveBeenCalledTimes(1);
        }

        // Step 5: Retry POST replaces processing_interrupted with dispatching carrying prior_interrupted_*.
        releaseRetryClaimPut();
        const claimed2 = await retryClaimPromise;
        expect(claimed2.claimEtag).toBeTruthy();
        expect(claimed2.record).toMatchObject({
          status: 'processing',
          phase: 'dispatching',
          prior_interrupted_dispatch_id: claimed1.dispatchId,
          prior_interrupted_execution_attempt: 1,
        });

        await markPrivateDishPhotoQueued({
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceHash,
          composition: retryComposition,
          claimEtag: claimed2.claimEtag!,
          progress: claimed2.record as PortionProgress,
        });

        // Queue consumer dequeues replacement message: must promote prior durable result and NEVER call processor again.
        const msg2: PortionQueueMessage = {
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: retryComposition,
          claimEtag: claimed2.claimEtag!,
          dispatchId: claimed2.dispatchId,
        };
        const ack2 = vi.fn();
        const retry2 = vi.fn();
        await worker.queue(
          {
            queue: 'peekaplate-staging-portion-generation',
            messages: [{ body: msg2, ack: ack2, retry: retry2 }],
          },
          base.env,
        );

        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(ack2).toHaveBeenCalledTimes(1);
        expect(retry2).not.toHaveBeenCalled();
        expect(await readPrivatePortion(base.bucket, baseKey)).toMatchObject({
          status: 'needs_review',
          dispatch_id: claimed1.dispatchId,
          foreground_sha256: fgHash,
        });
      } finally {
        errorSpy.mockRestore();
        vi.useRealTimers();
      }
    }
  });

  it('recovers needs_review when two concurrent GETs race on an expired submitted marker and converts CAS-loss read errors to retryable 503', async () => {
    vi.useFakeTimers();
    try {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      const dispatchId = id(94);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const recordKey = `${slotPrefix}/record.json`;
      const durablePath = `${slotPrefix}/results/${dispatchId}-1.json`;
      const validPortion = readyPayload().portion;
      await base.bucket.put(
        `${slotPrefix}/${portionLayerName(validPortion, 0)}`,
        bgBytes.buffer as ArrayBuffer,
      );
      await base.bucket.put(
        `${slotPrefix}/${portionLayerName(validPortion, 1)}`,
        fgBytes.buffer as ArrayBuffer,
      );
      const expiredSubmitted = JSON.stringify({
        status: 'processing',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        started_at: new Date(Date.now() - PENDING_PORTION_TTL_MS - 5_000).toISOString(),
        execution_started_at: new Date(Date.now() - PENDING_PORTION_TTL_MS - 5_000).toISOString(),
        submitted_at: new Date(Date.now() - PENDING_PORTION_TTL_MS - 5_000).toISOString(),
        phase: 'submitted',
        dispatch_id: dispatchId,
        execution_attempt: 1,
      });
      await base.bucket.put(recordKey, expiredSubmitted);

      const durableRecord = JSON.stringify({
        status: 'needs_review',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchId,
        execution_attempt: 1,
        updated_at: new Date().toISOString(),
        foreground_sha256: fgHash,
        foreground_size: fgBytes.byteLength,
        portion: validPortion,
      });

      let get1PausedBeforePut!: () => void;
      const get1AtPut = new Promise<void>((resolve) => {
        get1PausedBeforePut = resolve;
      });
      let releaseGet1Put!: () => void;
      const get1PutGate = new Promise<void>((resolve) => {
        releaseGet1Put = resolve;
      });

      let get2PausedBeforePut!: () => void;
      const get2AtPut = new Promise<void>((resolve) => {
        get2PausedBeforePut = resolve;
      });
      let releaseGet2Put!: () => void;
      const get2PutGate = new Promise<void>((resolve) => {
        releaseGet2Put = resolve;
      });

      const origPut = base.bucket.put.bind(base.bucket);
      let pauseInterrupted = true;
      let pauseFirstNeedsReview = true;
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        if (k === recordKey && typeof value === 'string') {
          const parsed = JSON.parse(value) as { status?: string; failureReason?: string };
          if (parsed.failureReason === 'processing_interrupted' && pauseInterrupted) {
            pauseInterrupted = false;
            get1PausedBeforePut();
            await get1PutGate;
          } else if (parsed.status === 'needs_review' && pauseFirstNeedsReview) {
            pauseFirstNeedsReview = false;
            get2PausedBeforePut();
            await get2PutGate;
          }
        }
        return origPut(k, value as never, options as never);
      };

      // GET #1 sees empty durable slot and pauses before writing processing_interrupted.
      const get1Promise = readPortionState(base.bucket, slotPrefix, {});
      await get1AtPut;

      // Durable result now appears; GET #2 validates it and pauses before writing needs_review.
      await origPut(durablePath, durableRecord);
      const get2Promise = readPortionState(base.bucket, slotPrefix, {});
      await get2AtPut;

      // GET #1 wins the expiry CAS, rechecks the durable result that committed while its
      // expiry write was in flight, and promotes/returns needs_review directly (not failed).
      releaseGet1Put();
      await expect(get1Promise).resolves.toMatchObject({
        status: 'needs_review',
        dispatch_id: dispatchId,
        foreground_sha256: fgHash,
      });

      // GET #2 loses its first CAS against GET #1, reads the promoted needs_review winner, and returns needs_review.
      releaseGet2Put();
      await expect(get2Promise).resolves.toMatchObject({
        status: 'needs_review',
        dispatch_id: dispatchId,
        foreground_sha256: fgHash,
      });
      expect(await readPrivatePortion(base.bucket, slotPrefix)).toMatchObject({
        status: 'needs_review',
        dispatch_id: dispatchId,
      });

      // Also verify transient R2 read error on CAS-loss readPreviewSlot throws retryable 503.
      await origPut(recordKey, expiredSubmitted);
      const origGet = base.bucket.get!.bind(base.bucket);
      let recordGets = 0;
      base.bucket.put = async () => null;
      base.bucket.get = async (k: string) => {
        if (k === recordKey) {
          recordGets += 1;
          if (recordGets === 2) throw new Error('r2_cas_loss_read_error');
        }
        return origGet(k);
      };
      await expect(readPortionState(base.bucket, slotPrefix, {})).rejects.toMatchObject({
        reason: 'service_unavailable',
        stage: 'storage',
        retryable: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects durable results with mismatched execution_attempt, invalid execution_attempt, or non-UUID dispatch_id', async () => {
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const dispatchId = id(93);
    const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
    const validPortion = readyPayload().portion;
    await base.bucket.put(
      `${slotPrefix}/${portionLayerName(validPortion, 0)}`,
      bgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(
      `${slotPrefix}/${portionLayerName(validPortion, 1)}`,
      fgBytes.buffer as ArrayBuffer,
    );

    const writeInterrupted = (markerDispatchId?: string) =>
      base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'failed',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          ...(markerDispatchId ? { dispatch_id: markerDispatchId } : {}),
          execution_attempt: 1,
          accepted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          failureReason: 'processing_interrupted',
          message: 'Processing failed; original photo retained.',
        }),
      );

    const makeDurable = (overrides: Record<string, unknown>) =>
      JSON.stringify({
        status: 'needs_review',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        updated_at: new Date().toISOString(),
        foreground_sha256: fgHash,
        foreground_size: fgBytes.byteLength,
        portion: validPortion,
        ...overrides,
      });

    // (1) Mismatched execution_attempt (2 vs 1)
    await writeInterrupted(dispatchId);
    await base.bucket.put(
      `${slotPrefix}/results/${dispatchId}-1.json`,
      makeDurable({ dispatch_id: dispatchId, execution_attempt: 2 }),
    );
    expect(await readPortionState(base.bucket, slotPrefix, {})).toMatchObject({
      status: 'failed',
      failureReason: 'processing_interrupted',
    });

    // (2) Invalid execution_attempt (0)
    await writeInterrupted(dispatchId);
    await base.bucket.put(
      `${slotPrefix}/results/${dispatchId}-1.json`,
      makeDurable({ dispatch_id: dispatchId, execution_attempt: 0 }),
    );
    expect(await readPortionState(base.bucket, slotPrefix, {})).toMatchObject({
      status: 'failed',
      failureReason: 'processing_interrupted',
    });

    // (3) Non-UUID dispatch_id when progress has no dispatch_id
    await writeInterrupted(undefined);
    await base.bucket.put(
      `${slotPrefix}/results/attempt-1.json`,
      makeDurable({ dispatch_id: 'not-a-uuid', execution_attempt: 1 }),
    );
    expect(await readPortionState(base.bucket, slotPrefix, {})).toMatchObject({
      status: 'failed',
      failureReason: 'processing_interrupted',
    });
  });

  it('acks conflicting-angle queue deliveries cleanly when recoverSubmittedResult promotes a durable result', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      base.env.INGESTION_REPORTS_BUCKET = base.bucket;
      const dispatchId = id(92);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const validPortion = readyPayload().portion;
      await base.bucket.put(
        `${slotPrefix}/${portionLayerName(validPortion, 0)}`,
        bgBytes.buffer as ArrayBuffer,
      );
      await base.bucket.put(
        `${slotPrefix}/${portionLayerName(validPortion, 1)}`,
        fgBytes.buffer as ArrayBuffer,
      );
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'processing',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          started_at: new Date().toISOString(),
          execution_started_at: new Date().toISOString(),
          submitted_at: new Date().toISOString(),
          phase: 'submitted',
          dispatch_id: dispatchId,
          execution_attempt: 1,
        }),
      );
      await base.bucket.put(
        `${slotPrefix}/results/${dispatchId}-1.json`,
        JSON.stringify({
          status: 'needs_review',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: dispatchId,
          execution_attempt: 1,
          updated_at: new Date().toISOString(),
          foreground_sha256: fgHash,
          foreground_size: fgBytes.byteLength,
          portion: validPortion,
        }),
      );

      const worker = createWorker();
      const ack = vi.fn();
      const retry = vi.fn();
      await worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [
            {
              body: {
                venueId: id(1),
                draftId: id(2),
                photoId: id(3),
                sourceKey: base.sourceKey,
                sourceHash,
                sourceSize: base.sourceSize,
                composition: { useOriginalAngle: true },
                dispatchId,
              },
              ack,
              retry,
            },
          ],
        },
        base.env,
      );

      expect(ack).toHaveBeenCalledTimes(1);
      expect(retry).not.toHaveBeenCalled();
      expect(await readPrivatePortion(base.bucket, slotPrefix)).toMatchObject({
        status: 'needs_review',
        dispatch_id: dispatchId,
        foreground_sha256: fgHash,
      });
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('consumer failExpiredMarker recovers or preserves prior interrupted identity when an expired replacement is dequeued before GET', async () => {
    const priorDispatchId = id(93);
    const replacementDispatchId = id(94);
    const expiredStartedAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const validPortion = readyPayload().portion;

    // Subcase A: prior durable result already exists when expired replacement is dequeued.
    {
      const base = fixture();
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      await base.bucket.put(
        `${slotPrefix}/${portionLayerName(validPortion, 0)}`,
        bgBytes.buffer as ArrayBuffer,
      );
      await base.bucket.put(
        `${slotPrefix}/${portionLayerName(validPortion, 1)}`,
        fgBytes.buffer as ArrayBuffer,
      );
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'processing',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          started_at: expiredStartedAt,
          phase: 'queued',
          dispatch_id: replacementDispatchId,
          prior_interrupted_dispatch_id: priorDispatchId,
          prior_interrupted_execution_attempt: 1,
        }),
      );
      await base.bucket.put(
        `${slotPrefix}/results/${priorDispatchId}-1.json`,
        JSON.stringify({
          status: 'needs_review',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: priorDispatchId,
          execution_attempt: 1,
          updated_at: new Date().toISOString(),
          foreground_sha256: fgHash,
          foreground_size: fgBytes.byteLength,
          portion: validPortion,
        }),
      );
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      try {
        const result = await processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId: replacementDispatchId,
        });
        expect(result).toMatchObject({
          status: 'needs_review',
          dispatch_id: priorDispatchId,
          foreground_sha256: fgHash,
        });
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    }

    // Subcase B: prior durable result lands after failExpiredMarker expires the replacement.
    {
      const base = fixture();
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      await base.bucket.put(
        `${slotPrefix}/${portionLayerName(validPortion, 0)}`,
        bgBytes.buffer as ArrayBuffer,
      );
      await base.bucket.put(
        `${slotPrefix}/${portionLayerName(validPortion, 1)}`,
        fgBytes.buffer as ArrayBuffer,
      );
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'processing',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          started_at: expiredStartedAt,
          phase: 'queued',
          dispatch_id: replacementDispatchId,
          prior_interrupted_dispatch_id: priorDispatchId,
          prior_interrupted_execution_attempt: 1,
        }),
      );
      const result = await processPrivateDishPhoto({
        env: base.env,
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceKey: base.sourceKey,
        sourceHash,
        sourceSize: base.sourceSize,
        composition: {},
        dispatchId: replacementDispatchId,
      });
      expect(result).toMatchObject({
        status: 'failed',
        failureReason: 'processing_interrupted',
        dispatch_id: priorDispatchId,
        execution_attempt: 1,
      });

      // Late durable result lands after expiry; GET recovers it.
      await base.bucket.put(
        `${slotPrefix}/results/${priorDispatchId}-1.json`,
        JSON.stringify({
          status: 'needs_review',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: priorDispatchId,
          execution_attempt: 1,
          updated_at: new Date().toISOString(),
          foreground_sha256: fgHash,
          foreground_size: fgBytes.byteLength,
          portion: validPortion,
        }),
      );
      expect(await readPortionState(base.bucket, slotPrefix, {})).toMatchObject({
        status: 'needs_review',
        dispatch_id: priorDispatchId,
        foreground_sha256: fgHash,
      });
    }
  });

  it('producer dispatch expiry preserves prior interrupted identity and recovers durable results if already written', async () => {
    const priorDispatchId = id(95);
    const replacementDispatchId = id(96);
    const expiredStartedAt = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const validPortion = readyPayload().portion;

    // Subcase A: no durable result yet -> expired marker preserves prior interrupted identity.
    {
      const base = fixture();
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const progress = {
        status: 'processing' as const,
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        started_at: expiredStartedAt,
        phase: 'dispatching' as const,
        dispatch_id: replacementDispatchId,
        prior_interrupted_dispatch_id: priorDispatchId,
        prior_interrupted_execution_attempt: 1,
      };
      const putResult = await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify(progress),
      );
      const claimEtag =
        putResult && typeof putResult === 'object' && 'etag' in putResult
          ? String(putResult.etag)
          : '';

      await expect(
        markPrivateDishPhotoQueued({
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceHash,
          composition: {},
          claimEtag,
          progress,
        }),
      ).rejects.toThrow('portion_dispatch_expired');

      expect(await readPrivatePortion(base.bucket, slotPrefix)).toMatchObject({
        status: 'failed',
        failureReason: 'processing_interrupted',
        dispatch_id: priorDispatchId,
        execution_attempt: 1,
      });
    }

    // Subcase B: prior durable result already exists -> markPrivateDishPhotoQueued promotes and returns it.
    {
      const base = fixture();
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      await base.bucket.put(
        `${slotPrefix}/${portionLayerName(validPortion, 0)}`,
        bgBytes.buffer as ArrayBuffer,
      );
      await base.bucket.put(
        `${slotPrefix}/${portionLayerName(validPortion, 1)}`,
        fgBytes.buffer as ArrayBuffer,
      );
      const progress = {
        status: 'processing' as const,
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        started_at: expiredStartedAt,
        phase: 'dispatching' as const,
        dispatch_id: replacementDispatchId,
        prior_interrupted_dispatch_id: priorDispatchId,
        prior_interrupted_execution_attempt: 1,
      };
      const putResult = await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify(progress),
      );
      const claimEtag =
        putResult && typeof putResult === 'object' && 'etag' in putResult
          ? String(putResult.etag)
          : '';
      await base.bucket.put(
        `${slotPrefix}/results/${priorDispatchId}-1.json`,
        JSON.stringify({
          status: 'needs_review',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: priorDispatchId,
          execution_attempt: 1,
          updated_at: new Date().toISOString(),
          foreground_sha256: fgHash,
          foreground_size: fgBytes.byteLength,
          portion: validPortion,
        }),
      );

      const result = await markPrivateDishPhotoQueued({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        claimEtag,
        progress,
      });
      expect(result).toMatchObject({
        status: 'needs_review',
        dispatch_id: priorDispatchId,
        foreground_sha256: fgHash,
      });
    }
  });

  it('replacement expiry does not inherit replacement dispatch_id when prior interrupted attempt had no dispatch_id', async () => {
    const base = fixture();
    const replacementDispatchId = id(97);
    const expiredStartedAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
    const validPortion = readyPayload().portion;
    await base.bucket.put(
      `${slotPrefix}/${portionLayerName(validPortion, 0)}`,
      bgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(
      `${slotPrefix}/${portionLayerName(validPortion, 1)}`,
      fgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(
      `${slotPrefix}/record.json`,
      JSON.stringify({
        status: 'processing',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        started_at: expiredStartedAt,
        phase: 'queued',
        dispatch_id: replacementDispatchId,
        prior_interrupted_execution_attempt: 1,
      }),
    );

    const expired = await readPortionState(base.bucket, slotPrefix, {});
    expect(expired).toMatchObject({
      status: 'failed',
      failureReason: 'processing_interrupted',
      execution_attempt: 1,
    });
    expect(expired?.dispatch_id).toBeUndefined();

    // Durable result for the prior attempt (without dispatch_id) lives at results/attempt-1.json.
    await base.bucket.put(
      `${slotPrefix}/results/attempt-1.json`,
      JSON.stringify({
        status: 'needs_review',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        execution_attempt: 1,
        updated_at: new Date().toISOString(),
        foreground_sha256: fgHash,
        foreground_size: fgBytes.byteLength,
        portion: validPortion,
      }),
    );

    expect(await readPortionState(base.bucket, slotPrefix, {})).toMatchObject({
      status: 'needs_review',
      foreground_sha256: fgHash,
    });
  });

  it('persists attempt-scoped immutable assets and durable result when GET expires submitted before any layer write', async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const queued: PortionQueueMessage[] = [];
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
        PORTION_QUEUE: {
          send: async (message: PortionQueueMessage) => {
            queued.push(message);
          },
        },
      });
      base.env.INGESTION_REPORTS_BUCKET = base.bucket;
      const baseKey = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const ready = readyPayload();
      const bgLayerName = portionLayerName(ready.portion, 0);
      const fgLayerName = portionLayerName(ready.portion, 1);

      const claimed = await claimPrivateDishPhoto({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        phase: 'dispatching',
      });
      expect(claimed.claimEtag).toBeTruthy();
      expect(claimed.dispatchId).toBeTruthy();
      const attemptPrefix = `attempts/${claimed.dispatchId}-1`;

      const msg: PortionQueueMessage = {
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceKey: base.sourceKey,
        sourceHash,
        sourceSize: base.sourceSize,
        composition: {},
        claimEtag: claimed.claimEtag!,
        dispatchId: claimed.dispatchId,
      };
      await markPrivateDishPhotoQueued({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        claimEtag: claimed.claimEtag!,
        progress: claimed.record as PortionProgress,
      });

      let processorEntered!: () => void;
      const processorEnteredPromise = new Promise<void>((resolve) => {
        processorEntered = resolve;
      });
      let releaseProcessor!: () => void;
      const processorGate = new Promise<void>((resolve) => {
        releaseProcessor = resolve;
      });
      const fetcher = vi.fn(async () => {
        processorEntered();
        await processorGate;
        return Response.json(ready);
      });
      vi.stubGlobal('fetch', fetcher);

      const worker = createWorker();
      const ack = vi.fn();
      const retry = vi.fn();
      const workerPromise = worker.queue(
        {
          queue: 'peekaplate-staging-portion-generation',
          messages: [{ body: msg, ack, retry }],
        },
        base.env,
      );

      // Pause inside processor BEFORE any layer or durable result write has happened.
      await processorEnteredPromise;
      expect(await base.bucket.get!(`${baseKey}/${attemptPrefix}/${bgLayerName}`)).toBeNull();
      expect(await base.bucket.get!(`${baseKey}/${attemptPrefix}/${fgLayerName}`)).toBeNull();

      // GET expires the submitted marker BEFORE any layer write.
      await vi.advanceTimersByTimeAsync(PENDING_PORTION_TTL_MS + 1_000);
      expect(await readPortionState(base.bucket, baseKey, {})).toMatchObject({
        status: 'failed',
        failureReason: 'processing_interrupted',
        dispatch_id: claimed.dispatchId,
        execution_attempt: 1,
      });

      // Release processor: worker still persists attempt-scoped immutable layers and durable result.
      releaseProcessor();
      await workerPromise;
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(await base.bucket.get!(`${baseKey}/${attemptPrefix}/${bgLayerName}`)).not.toBeNull();
      expect(await base.bucket.get!(`${baseKey}/${attemptPrefix}/${fgLayerName}`)).not.toBeNull();
      expect(await base.bucket.get!(`${baseKey}/${bgLayerName}`)).toBeNull();
      expect(await base.bucket.get!(`${baseKey}/${fgLayerName}`)).toBeNull();

      // Subsequent GET recovers and promotes needs_review with attempt-scoped asset_prefix.
      const recovered = await readPortionState(base.bucket, baseKey, {});
      expect(recovered).toMatchObject({
        status: 'needs_review',
        dispatch_id: claimed.dispatchId,
        execution_attempt: 1,
        asset_prefix: attemptPrefix,
        foreground_sha256: fgHash,
      });
      expect(fetcher).toHaveBeenCalledTimes(1);

      // Preview image, surface, approval, and export all read the attempt-scoped assets cleanly.
      const readyRecord = recovered as PrivatePreview;
      const imageBytes = await privatePreviewImage(base.bucket, baseKey, readyRecord);
      expect(imageBytes).not.toBeNull();
      expect(new TextDecoder().decode(imageBytes!)).toContain(
        Buffer.from(fgBytes).toString('base64'),
      );
      const surface = await privatePreviewSurface(base.bucket, baseKey, readyRecord);
      expect(surface?.layers).toHaveLength(2);
      await approvePrivatePortion(
        base.bucket,
        baseKey,
        id(4),
        surface!.reviewToken,
        surface!.reviewToken,
      );
      const exported = await exportApprovedPrivatePortion(base.bucket, baseKey);
      expect(exported.layers.map((layer) => layer.name)).toEqual([bgLayerName, fgLayerName]);

      // Reject path-traversal or cross-attempt asset_prefix values.
      await base.bucket.put(
        `${baseKey}/record.json`,
        JSON.stringify({ ...readyRecord, asset_prefix: '../escape' }),
      );
      await expect(readPrivatePortion(base.bucket, baseKey)).rejects.toThrow('invalid_record');
      await base.bucket.put(
        `${baseKey}/record.json`,
        JSON.stringify({
          status: 'failed',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: claimed.dispatchId,
          execution_attempt: 1,
          failureReason: 'processing_interrupted',
        }),
      );
      await base.bucket.put(
        `${baseKey}/results/${claimed.dispatchId}-1.json`,
        JSON.stringify({ ...readyRecord, asset_prefix: `attempts/${id(88)}-1` }),
      );
      expect(await readPortionState(base.bucket, baseKey, {})).toMatchObject({
        status: 'failed',
        failureReason: 'processing_interrupted',
      });
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('preserves prior interrupted attempt pointer on failed replacement source read and recovers old durable result landing during or after the read', async () => {
    const validPortion = readyPayload().portion;
    const bgLayerName = portionLayerName(validPortion, 0);
    const fgLayerName = portionLayerName(validPortion, 1);

    // Subcase A: old durable result lands DURING the replacement's failed source read -> recovered immediately.
    {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      base.env.INGESTION_REPORTS_BUCKET = base.bucket;
      const priorDispatchId = id(71);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const priorAttemptPrefix = `attempts/${priorDispatchId}-1`;
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'failed',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: priorDispatchId,
          execution_attempt: 1,
          accepted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          failureReason: 'processing_interrupted',
          message: 'Processing failed; original photo retained.',
        }),
      );

      const claimed = await claimPrivateDishPhoto({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        phase: 'dispatching',
      });
      expect(claimed.claimEtag).toBeTruthy();
      await markPrivateDishPhotoQueued({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        claimEtag: claimed.claimEtag!,
        progress: claimed.record as PortionProgress,
      });

      const origGet = base.bucket.get!.bind(base.bucket);
      const origPut = base.bucket.put.bind(base.bucket);
      base.bucket.get = async (k: string) => {
        if (k === base.sourceKey) {
          // Old worker's attempt-scoped assets and durable result land while source read fails.
          await origPut(
            `${slotPrefix}/${priorAttemptPrefix}/${bgLayerName}`,
            bgBytes.buffer as ArrayBuffer,
          );
          await origPut(
            `${slotPrefix}/${priorAttemptPrefix}/${fgLayerName}`,
            fgBytes.buffer as ArrayBuffer,
          );
          await origPut(
            `${slotPrefix}/results/${priorDispatchId}-1.json`,
            JSON.stringify({
              status: 'needs_review',
              photo_sha256: sourceHash,
              dish_id: id(2),
              draft_revision_id: id(3),
              dispatch_id: priorDispatchId,
              execution_attempt: 1,
              asset_prefix: priorAttemptPrefix,
              updated_at: new Date().toISOString(),
              foreground_sha256: fgHash,
              foreground_size: fgBytes.byteLength,
              portion: validPortion,
            }),
          );
          return null;
        }
        return origGet(k);
      };

      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      try {
        const result = await processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId: claimed.dispatchId,
        });
        expect(result).toMatchObject({
          status: 'needs_review',
          dispatch_id: priorDispatchId,
          asset_prefix: priorAttemptPrefix,
          foreground_sha256: fgHash,
        });
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(await readPrivatePortion(base.bucket, slotPrefix)).toMatchObject({
          status: 'needs_review',
          dispatch_id: priorDispatchId,
          asset_prefix: priorAttemptPrefix,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    }

    // Subcase B: old durable result lands AFTER failed replacement source read persists failed -> subsequent GET recovers it.
    {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      base.env.INGESTION_REPORTS_BUCKET = base.bucket;
      const priorDispatchId = id(72);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const priorAttemptPrefix = `attempts/${priorDispatchId}-1`;
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'failed',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: priorDispatchId,
          execution_attempt: 1,
          accepted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          failureReason: 'processing_interrupted',
          message: 'Processing failed; original photo retained.',
        }),
      );

      const claimed = await claimPrivateDishPhoto({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        phase: 'dispatching',
      });
      expect(claimed.claimEtag).toBeTruthy();
      await markPrivateDishPhotoQueued({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        claimEtag: claimed.claimEtag!,
        progress: claimed.record as PortionProgress,
      });

      // Remove source so replacement fails in the source stage before old durable result exists.
      await base.bucket.delete!(base.sourceKey);
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      try {
        await expect(
          processPrivateDishPhoto({
            env: base.env,
            bucket: base.bucket,
            venueId: id(1),
            draftId: id(2),
            photoId: id(3),
            sourceKey: base.sourceKey,
            sourceHash,
            sourceSize: base.sourceSize,
            composition: {},
            dispatchId: claimed.dispatchId,
          }),
        ).rejects.toThrow('source_unavailable');
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }

      // Persisted failed record preserves prior_interrupted_* pointer.
      expect(await readPrivatePortion(base.bucket, slotPrefix)).toMatchObject({
        status: 'failed',
        failureReason: 'processing_failed',
        dispatch_id: claimed.dispatchId,
        prior_interrupted_dispatch_id: priorDispatchId,
        prior_interrupted_execution_attempt: 1,
      });

      // Old attempt's assets and durable result now land; subsequent GET recovers and promotes needs_review.
      await base.bucket.put(
        `${slotPrefix}/${priorAttemptPrefix}/${bgLayerName}`,
        bgBytes.buffer as ArrayBuffer,
      );
      await base.bucket.put(
        `${slotPrefix}/${priorAttemptPrefix}/${fgLayerName}`,
        fgBytes.buffer as ArrayBuffer,
      );
      await base.bucket.put(
        `${slotPrefix}/results/${priorDispatchId}-1.json`,
        JSON.stringify({
          status: 'needs_review',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: priorDispatchId,
          execution_attempt: 1,
          asset_prefix: priorAttemptPrefix,
          updated_at: new Date().toISOString(),
          foreground_sha256: fgHash,
          foreground_size: fgBytes.byteLength,
          portion: validPortion,
        }),
      );

      const recovered = await readPortionState(base.bucket, slotPrefix, {});
      expect(recovered).toMatchObject({
        status: 'needs_review',
        dispatch_id: priorDispatchId,
        asset_prefix: priorAttemptPrefix,
        foreground_sha256: fgHash,
      });
      const readyRecord = recovered as PrivatePreview;
      expect(await privatePreviewImage(base.bucket, slotPrefix, readyRecord)).not.toBeNull();
      expect(await privatePreviewSurface(base.bucket, slotPrefix, readyRecord)).not.toBeNull();
    }
  });

  it('rejects cross-attempt asset_prefix on record.json in readPreviewSlot and malformed prior_interrupted fields in readDurableValidatedResult', async () => {
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const dispatchA = id(61);
    const dispatchB = id(62);
    const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
    const validPortion = readyPayload().portion;
    const bgLayerName = portionLayerName(validPortion, 0);
    const fgLayerName = portionLayerName(validPortion, 1);

    // (1) Legacy record without asset_prefix remains valid.
    await base.bucket.put(
      `${slotPrefix}/record.json`,
      JSON.stringify({
        status: 'needs_review',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchA,
        execution_attempt: 1,
        updated_at: new Date().toISOString(),
        foreground_sha256: fgHash,
        foreground_size: fgBytes.byteLength,
        portion: validPortion,
      }),
    );
    expect(await readPrivatePortion(base.bucket, slotPrefix)).toMatchObject({
      status: 'needs_review',
      dispatch_id: dispatchA,
    });

    // (2) Cross-attempt asset_prefix on record.json (syntactically valid prefix for another attempt) is rejected.
    await base.bucket.put(
      `${slotPrefix}/record.json`,
      JSON.stringify({
        status: 'needs_review',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchA,
        execution_attempt: 1,
        asset_prefix: `attempts/${dispatchB}-1`,
        updated_at: new Date().toISOString(),
        foreground_sha256: fgHash,
        foreground_size: fgBytes.byteLength,
        portion: validPortion,
      }),
    );
    await expect(readPrivatePortion(base.bucket, slotPrefix)).rejects.toThrow('invalid_record');

    // (3) asset_prefix present without execution_attempt is rejected.
    await base.bucket.put(
      `${slotPrefix}/record.json`,
      JSON.stringify({
        status: 'needs_review',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchA,
        asset_prefix: `attempts/${dispatchA}-1`,
        updated_at: new Date().toISOString(),
        foreground_sha256: fgHash,
        foreground_size: fgBytes.byteLength,
        portion: validPortion,
      }),
    );
    await expect(readPrivatePortion(base.bucket, slotPrefix)).rejects.toThrow('invalid_record');

    // (4) Exact matching asset_prefix is accepted.
    await base.bucket.put(
      `${slotPrefix}/record.json`,
      JSON.stringify({
        status: 'needs_review',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchA,
        execution_attempt: 1,
        asset_prefix: `attempts/${dispatchA}-1`,
        updated_at: new Date().toISOString(),
        foreground_sha256: fgHash,
        foreground_size: fgBytes.byteLength,
        portion: validPortion,
      }),
    );
    expect(await readPrivatePortion(base.bucket, slotPrefix)).toMatchObject({
      status: 'needs_review',
      asset_prefix: `attempts/${dispatchA}-1`,
    });

    // (5) Durable result with malformed prior_interrupted_dispatch_id or prior_interrupted_execution_attempt is rejected.
    await base.bucket.put(
      `${slotPrefix}/attempts/${dispatchA}-1/${bgLayerName}`,
      bgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(
      `${slotPrefix}/attempts/${dispatchA}-1/${fgLayerName}`,
      fgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(
      `${slotPrefix}/record.json`,
      JSON.stringify({
        status: 'failed',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchA,
        execution_attempt: 1,
        failureReason: 'processing_interrupted',
      }),
    );
    for (const badFields of [
      { prior_interrupted_dispatch_id: 'not-a-uuid' },
      { prior_interrupted_execution_attempt: 0 },
      { prior_interrupted_execution_attempt: 1.5 },
    ]) {
      await base.bucket.put(
        `${slotPrefix}/results/${dispatchA}-1.json`,
        JSON.stringify({
          status: 'needs_review',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: dispatchA,
          execution_attempt: 1,
          asset_prefix: `attempts/${dispatchA}-1`,
          updated_at: new Date().toISOString(),
          foreground_sha256: fgHash,
          foreground_size: fgBytes.byteLength,
          portion: validPortion,
          ...badFields,
        }),
      );
      expect(await readPortionState(base.bucket, slotPrefix, {})).toMatchObject({
        status: 'failed',
        failureReason: 'processing_interrupted',
      });
    }
  });

  it('re-enters recovery when a competing GET loses expiry CAS and reads failed before the winner promotes, and returns null if deleted', async () => {
    vi.useFakeTimers();
    try {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      const dispatchId = id(63);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const recordKey = `${slotPrefix}/record.json`;
      const attemptPrefix = `attempts/${dispatchId}-1`;
      const durablePath = `${slotPrefix}/results/${dispatchId}-1.json`;
      const validPortion = readyPayload().portion;
      await base.bucket.put(
        `${slotPrefix}/${attemptPrefix}/${portionLayerName(validPortion, 0)}`,
        bgBytes.buffer as ArrayBuffer,
      );
      await base.bucket.put(
        `${slotPrefix}/${attemptPrefix}/${portionLayerName(validPortion, 1)}`,
        fgBytes.buffer as ArrayBuffer,
      );
      const expiredSubmitted = JSON.stringify({
        status: 'processing',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        started_at: new Date(Date.now() - PENDING_PORTION_TTL_MS - 5_000).toISOString(),
        execution_started_at: new Date(Date.now() - PENDING_PORTION_TTL_MS - 5_000).toISOString(),
        submitted_at: new Date(Date.now() - PENDING_PORTION_TTL_MS - 5_000).toISOString(),
        phase: 'submitted',
        dispatch_id: dispatchId,
        execution_attempt: 1,
      });
      await base.bucket.put(recordKey, expiredSubmitted);

      let get1AtExpiryPut!: () => void;
      const get1AtExpiryPutPromise = new Promise<void>((resolve) => {
        get1AtExpiryPut = resolve;
      });
      let releaseGet1ExpiryPut!: () => void;
      const get1ExpiryPutGate = new Promise<void>((resolve) => {
        releaseGet1ExpiryPut = resolve;
      });

      let get2AtExpiryPut!: () => void;
      const get2AtExpiryPutPromise = new Promise<void>((resolve) => {
        get2AtExpiryPut = resolve;
      });
      let releaseGet2ExpiryPut!: () => void;
      const get2ExpiryPutGate = new Promise<void>((resolve) => {
        releaseGet2ExpiryPut = resolve;
      });

      let get1AtPromotePut!: () => void;
      const get1AtPromotePutPromise = new Promise<void>((resolve) => {
        get1AtPromotePut = resolve;
      });
      let releaseGet1PromotePut!: () => void;
      const get1PromotePutGate = new Promise<void>((resolve) => {
        releaseGet1PromotePut = resolve;
      });

      const origPut = base.bucket.put.bind(base.bucket);
      let expiryPutCount = 0;
      let pausedPromoteOnce = false;
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        if (k === recordKey && typeof value === 'string') {
          const parsed = JSON.parse(value) as { status?: string; failureReason?: string };
          if (parsed.failureReason === 'processing_interrupted') {
            expiryPutCount += 1;
            if (expiryPutCount === 1) {
              get1AtExpiryPut();
              await get1ExpiryPutGate;
            } else if (expiryPutCount === 2) {
              get2AtExpiryPut();
              await get2ExpiryPutGate;
            }
          } else if (parsed.status === 'needs_review' && !pausedPromoteOnce) {
            pausedPromoteOnce = true;
            get1AtPromotePut();
            await get1PromotePutGate;
          }
        }
        return origPut(k, value as never, options as never);
      };

      // Both GET #1 and GET #2 read expired submitted, miss durable result, and pause before writing failed.
      const get1Promise = readPortionState(base.bucket, slotPrefix, {});
      await get1AtExpiryPutPromise;
      const get2Promise = readPortionState(base.bucket, slotPrefix, {});
      await get2AtExpiryPutPromise;

      // Durable result commits now.
      await origPut(
        durablePath,
        JSON.stringify({
          status: 'needs_review',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: dispatchId,
          execution_attempt: 1,
          asset_prefix: attemptPrefix,
          updated_at: new Date().toISOString(),
          foreground_sha256: fgHash,
          foreground_size: fgBytes.byteLength,
          portion: validPortion,
        }),
      );

      // GET #1 wins expiry CAS (writes failed) and pauses right before promoting needs_review.
      releaseGet1ExpiryPut();
      await get1AtPromotePutPromise;

      // GET #2 loses expiry CAS, reads failed BEFORE GET #1 promotes, re-enters recovery, and returns needs_review!
      releaseGet2ExpiryPut();
      await expect(get2Promise).resolves.toMatchObject({
        status: 'needs_review',
        dispatch_id: dispatchId,
        asset_prefix: attemptPrefix,
        foreground_sha256: fgHash,
      });

      // Release GET #1 -> also resolves to needs_review cleanly.
      releaseGet1PromotePut();
      await expect(get1Promise).resolves.toMatchObject({
        status: 'needs_review',
        dispatch_id: dispatchId,
        asset_prefix: attemptPrefix,
        foreground_sha256: fgHash,
      });

      // Concurrent deletion on expiry CAS loss returns null (not an unpersisted failed record).
      base.bucket.put = origPut;
      await origPut(recordKey, expiredSubmitted);
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        if (k === recordKey) {
          await base.bucket.delete!(recordKey);
          return null;
        }
        return origPut(k, value as never, options as never);
      };
      expect(await readPortionState(base.bucket, slotPrefix, {})).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves and recovers priorInterruptedRef when processor returns HTTP 200 fallback_retained / portion: null', async () => {
    const validPortion = readyPayload().portion;
    const bgLayerName = portionLayerName(validPortion, 0);
    const fgLayerName = portionLayerName(validPortion, 1);

    const setupReplacement = async (priorDispatchId: string) => {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      base.env.INGESTION_REPORTS_BUCKET = base.bucket;
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const priorAttemptPrefix = `attempts/${priorDispatchId}-1`;
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'failed',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: priorDispatchId,
          execution_attempt: 1,
          accepted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          failureReason: 'processing_interrupted',
          message: 'Processing failed; original photo retained.',
        }),
      );
      const claimed = await claimPrivateDishPhoto({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        phase: 'dispatching',
      });
      await markPrivateDishPhotoQueued({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        claimEtag: claimed.claimEtag!,
        progress: claimed.record as PortionProgress,
      });
      const writePriorDurable = async (putFn: typeof base.bucket.put) => {
        await putFn(
          `${slotPrefix}/${priorAttemptPrefix}/${bgLayerName}`,
          bgBytes.buffer as ArrayBuffer,
        );
        await putFn(
          `${slotPrefix}/${priorAttemptPrefix}/${fgLayerName}`,
          fgBytes.buffer as ArrayBuffer,
        );
        await putFn(
          `${slotPrefix}/results/${priorDispatchId}-1.json`,
          JSON.stringify({
            status: 'needs_review',
            photo_sha256: sourceHash,
            dish_id: id(2),
            draft_revision_id: id(3),
            dispatch_id: priorDispatchId,
            execution_attempt: 1,
            asset_prefix: priorAttemptPrefix,
            updated_at: new Date().toISOString(),
            foreground_sha256: fgHash,
            foreground_size: fgBytes.byteLength,
            portion: validPortion,
          }),
        );
      };
      return { base, slotPrefix, priorAttemptPrefix, claimed, writePriorDurable };
    };

    // Subcase A: prior durable result lands DURING HTTP 200 fallback_retained -> recovered before writing failed.
    {
      const priorDispatchId = id(64);
      const { base, slotPrefix, priorAttemptPrefix, claimed, writePriorDurable } =
        await setupReplacement(priorDispatchId);
      const origPut = base.bucket.put.bind(base.bucket);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          await writePriorDurable(origPut);
          return Response.json({
            status: 'fallback_retained',
            portion: null,
            publication_eligible: false,
            reason: 'cutout_unavailable',
          });
        }),
      );
      try {
        const result = await processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId: claimed.dispatchId,
        });
        expect(result).toMatchObject({
          status: 'needs_review',
          dispatch_id: priorDispatchId,
          asset_prefix: priorAttemptPrefix,
          foreground_sha256: fgHash,
        });
        expect(await readPrivatePortion(base.bucket, slotPrefix)).toMatchObject({
          status: 'needs_review',
          dispatch_id: priorDispatchId,
          asset_prefix: priorAttemptPrefix,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    }

    // Subcase B: prior durable result lands BETWEEN pre-write check and finish(failed) -> post-write recovery promotes immediately.
    {
      const priorDispatchId = id(65);
      const { base, slotPrefix, priorAttemptPrefix, claimed, writePriorDurable } =
        await setupReplacement(priorDispatchId);
      const origPut = base.bucket.put.bind(base.bucket);
      let injectedDuringFailedPut = false;
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        const res = await origPut(k, value as never, options as never);
        if (
          !injectedDuringFailedPut &&
          k === `${slotPrefix}/record.json` &&
          typeof value === 'string'
        ) {
          const parsed = JSON.parse(value) as { status?: string };
          if (parsed.status === 'failed') {
            injectedDuringFailedPut = true;
            await writePriorDurable(origPut);
          }
        }
        return res;
      };
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json({
            status: 'fallback_retained',
            portion: null,
            publication_eligible: false,
            reason: 'cutout_unavailable',
          }),
        ),
      );
      try {
        const result = await processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId: claimed.dispatchId,
        });
        expect(injectedDuringFailedPut).toBe(true);
        expect(result).toMatchObject({
          status: 'needs_review',
          dispatch_id: priorDispatchId,
          asset_prefix: priorAttemptPrefix,
          foreground_sha256: fgHash,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    }

    // Subcase C: prior durable result lands AFTER HTTP 200 fallback_retained persists failed -> pointer preserved & GET recovers.
    {
      const priorDispatchId = id(66);
      const { base, slotPrefix, priorAttemptPrefix, claimed, writePriorDurable } =
        await setupReplacement(priorDispatchId);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json({
            status: 'fallback_retained',
            portion: null,
            publication_eligible: false,
            reason: 'cutout_unavailable',
          }),
        ),
      );
      try {
        const result = await processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId: claimed.dispatchId,
        });
        expect(result).toMatchObject({
          status: 'failed',
          dispatch_id: claimed.dispatchId,
          prior_interrupted_dispatch_id: priorDispatchId,
          prior_interrupted_execution_attempt: 1,
        });
      } finally {
        vi.unstubAllGlobals();
      }

      await writePriorDurable(base.bucket.put.bind(base.bucket));
      expect(await readPortionState(base.bucket, slotPrefix, {})).toMatchObject({
        status: 'needs_review',
        dispatch_id: priorDispatchId,
        asset_prefix: priorAttemptPrefix,
        foreground_sha256: fgHash,
      });
    }
  });

  it('retains both replacement and prior identities when a submitted replacement expires and recovers prior durable result on GET', async () => {
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const dispatchA = id(67);
    const dispatchB = id(68);
    const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
    const attemptPrefixA = `attempts/${dispatchA}-1`;
    const validPortion = readyPayload().portion;
    const expiredAt = new Date(Date.now() - PENDING_PORTION_TTL_MS - 5_000).toISOString();

    await base.bucket.put(
      `${slotPrefix}/record.json`,
      JSON.stringify({
        status: 'processing',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        started_at: expiredAt,
        execution_started_at: expiredAt,
        submitted_at: expiredAt,
        phase: 'submitted',
        dispatch_id: dispatchB,
        execution_attempt: 1,
        prior_interrupted_dispatch_id: dispatchA,
        prior_interrupted_execution_attempt: 1,
      }),
    );

    // Replacement B expires before either A or B's durable result arrives.
    const expired = await readPortionState(base.bucket, slotPrefix, {});
    expect(expired).toMatchObject({
      status: 'failed',
      failureReason: 'processing_interrupted',
      dispatch_id: dispatchB,
      execution_attempt: 1,
      prior_interrupted_dispatch_id: dispatchA,
      prior_interrupted_execution_attempt: 1,
    });

    // Now attempt A's attempt-scoped assets and durable result arrive -> GET recovers A's needs_review!
    await base.bucket.put(
      `${slotPrefix}/${attemptPrefixA}/${portionLayerName(validPortion, 0)}`,
      bgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(
      `${slotPrefix}/${attemptPrefixA}/${portionLayerName(validPortion, 1)}`,
      fgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(
      `${slotPrefix}/results/${dispatchA}-1.json`,
      JSON.stringify({
        status: 'needs_review',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchA,
        execution_attempt: 1,
        asset_prefix: attemptPrefixA,
        updated_at: new Date().toISOString(),
        foreground_sha256: fgHash,
        foreground_size: fgBytes.byteLength,
        portion: validPortion,
      }),
    );

    const recovered = await readPortionState(base.bucket, slotPrefix, {});
    expect(recovered).toMatchObject({
      status: 'needs_review',
      dispatch_id: dispatchA,
      execution_attempt: 1,
      asset_prefix: attemptPrefixA,
      foreground_sha256: fgHash,
    });
  });

  it('retries transient bucket.get after queued layer put-ack-loss and keeps record.json submitted on persistent read failure', async () => {
    const ready = readyPayload();
    const bgLayerName = portionLayerName(ready.portion, 0);

    // Subcase A: persistent transient bucket.get failure -> keeps record.json submitted and throws retryable needs_review_write_failed.
    {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      base.env.INGESTION_REPORTS_BUCKET = base.bucket;
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const claimed = await claimPrivateDishPhoto({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        phase: 'dispatching',
      });
      await markPrivateDishPhotoQueued({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        claimEtag: claimed.claimEtag!,
        progress: claimed.record as PortionProgress,
      });

      const layerPath = `${slotPrefix}/attempts/${claimed.dispatchId}-1/${bgLayerName}`;
      const origPut = base.bucket.put.bind(base.bucket);
      const origGet = base.bucket.get!.bind(base.bucket);
      let layerPutAttempts = 0;
      let layerGetAttempts = 0;
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        if (k === layerPath) {
          layerPutAttempts += 1;
          if (layerPutAttempts === 1) {
            // Simulate put-ack-loss: object is written to R2, then ack throws.
            await origPut(k, value as never, options as never);
            throw new Error('r2_put_ack_lost');
          }
        }
        return origPut(k, value as never, options as never);
      };
      base.bucket.get = async (k: string) => {
        if (k === layerPath) {
          layerGetAttempts += 1;
          throw new Error('r2_transient_get_failure');
        }
        return origGet(k);
      };

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json(ready)),
      );
      try {
        await expect(
          processPrivateDishPhoto({
            env: base.env,
            bucket: base.bucket,
            venueId: id(1),
            draftId: id(2),
            photoId: id(3),
            sourceKey: base.sourceKey,
            sourceHash,
            sourceSize: base.sourceSize,
            composition: {},
            dispatchId: claimed.dispatchId,
          }),
        ).rejects.toMatchObject({
          message: 'needs_review_write_failed',
          reason: 'service_unavailable',
          stage: 'storage',
          retryable: true,
        });
        expect(layerPutAttempts).toBe(2);
        expect(layerGetAttempts).toBe(3);

        // record.json MUST remain processing / submitted (not overwritten with failed).
        base.bucket.get = origGet;
        expect(await readPortionState(base.bucket, slotPrefix, {})).toMatchObject({
          status: 'processing',
          phase: 'submitted',
          dispatch_id: claimed.dispatchId,
          execution_attempt: 1,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    }

    // Subcase B: transient bucket.get fails once then succeeds on retry -> completes needs_review cleanly.
    {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      base.env.INGESTION_REPORTS_BUCKET = base.bucket;
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const claimed = await claimPrivateDishPhoto({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        phase: 'dispatching',
      });
      await markPrivateDishPhotoQueued({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        claimEtag: claimed.claimEtag!,
        progress: claimed.record as PortionProgress,
      });

      const layerPath = `${slotPrefix}/attempts/${claimed.dispatchId}-1/${bgLayerName}`;
      const origPut = base.bucket.put.bind(base.bucket);
      const origGet = base.bucket.get!.bind(base.bucket);
      let layerPutAttempts = 0;
      let layerGetAttempts = 0;
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        if (k === layerPath) {
          layerPutAttempts += 1;
          if (layerPutAttempts === 1) {
            await origPut(k, value as never, options as never);
            throw new Error('r2_put_ack_lost');
          }
        }
        return origPut(k, value as never, options as never);
      };
      base.bucket.get = async (k: string) => {
        if (k === layerPath) {
          layerGetAttempts += 1;
          if (layerGetAttempts === 1) {
            throw new Error('r2_transient_get_failure');
          }
        }
        return origGet(k);
      };

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json(ready)),
      );
      try {
        const result = await processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId: claimed.dispatchId,
        });
        expect(layerGetAttempts).toBe(2);
        expect(result).toMatchObject({
          status: 'needs_review',
          dispatch_id: claimed.dispatchId,
          foreground_sha256: fgHash,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    }
  });

  it('preserves both interrupted identities A and B through claim C so A completing after C claims recovers without a processor call', async () => {
    const base = fixture({
      APP_ENV: 'staging',
      OWNER_WORKFLOW_ENABLED: 'true',
    });
    const dispatchA = id(98);
    const dispatchB = id(99);
    const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
    const validPortion = readyPayload().portion;
    const attemptPrefixA = `attempts/${dispatchA}-1`;

    // Replacement B reached submitted while carrying prior interrupted attempt A, then expired before either durable result landed.
    const expiredStartedAt = new Date(Date.now() - PENDING_PORTION_TTL_MS - 10_000).toISOString();
    await base.bucket.put(
      `${slotPrefix}/record.json`,
      JSON.stringify({
        status: 'processing',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        started_at: expiredStartedAt,
        execution_started_at: expiredStartedAt,
        submitted_at: expiredStartedAt,
        phase: 'submitted',
        dispatch_id: dispatchB,
        execution_attempt: 1,
        prior_interrupted_dispatch_id: dispatchA,
        prior_interrupted_execution_attempt: 1,
      }),
    );

    // GET expires B -> marker retains both B and A.
    const expiredB = await readPortionState(base.bucket, slotPrefix, {});
    expect(expiredB).toMatchObject({
      status: 'failed',
      failureReason: 'processing_interrupted',
      dispatch_id: dispatchB,
      execution_attempt: 1,
      prior_interrupted_dispatch_id: dispatchA,
      prior_interrupted_execution_attempt: 1,
    });

    // Claim C starts a new replacement dispatch -> must preserve BOTH B and A in prior_interrupted_attempts.
    const claimedC = await claimPrivateDishPhoto({
      bucket: base.bucket,
      venueId: id(1),
      draftId: id(2),
      photoId: id(3),
      sourceHash,
      composition: {},
      phase: 'dispatching',
    });
    expect(claimedC.claimEtag).toBeTruthy();
    expect(claimedC.dispatchId).toBeTruthy();
    expect(claimedC.record).toMatchObject({
      status: 'processing',
      phase: 'dispatching',
      prior_interrupted_dispatch_id: dispatchB,
      prior_interrupted_execution_attempt: 1,
      prior_interrupted_attempts: [
        { dispatch_id: dispatchB, execution_attempt: 1 },
        { dispatch_id: dispatchA, execution_attempt: 1 },
      ],
    });
    await markPrivateDishPhotoQueued({
      bucket: base.bucket,
      venueId: id(1),
      draftId: id(2),
      photoId: id(3),
      sourceHash,
      composition: {},
      claimEtag: claimedC.claimEtag!,
      progress: claimedC.record as PortionProgress,
    });

    // Now original attempt A completes and persists its attempt-scoped assets + durable result AFTER C claimed.
    await base.bucket.put(
      `${slotPrefix}/${attemptPrefixA}/${portionLayerName(validPortion, 0)}`,
      bgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(
      `${slotPrefix}/${attemptPrefixA}/${portionLayerName(validPortion, 1)}`,
      fgBytes.buffer as ArrayBuffer,
    );
    await base.bucket.put(
      `${slotPrefix}/results/${dispatchA}-1.json`,
      JSON.stringify({
        status: 'needs_review',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        dispatch_id: dispatchA,
        execution_attempt: 1,
        asset_prefix: attemptPrefixA,
        updated_at: new Date().toISOString(),
        foreground_sha256: fgHash,
        foreground_size: fgBytes.byteLength,
        portion: validPortion,
      }),
    );

    // Consumer dequeues C -> recovers A's durable result without invoking the processor.
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const recovered = await processPrivateDishPhoto({
        env: base.env,
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceKey: base.sourceKey,
        sourceHash,
        sourceSize: base.sourceSize,
        composition: {},
        dispatchId: claimedC.dispatchId,
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(recovered).toMatchObject({
        status: 'needs_review',
        dispatch_id: dispatchA,
        asset_prefix: attemptPrefixA,
        foreground_sha256: fgHash,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('retries post-submitted prior-result lookup in place, rolls back to reclaimable queued state on persistent failure, and runs processor exactly once across redelivery', async () => {
    const ready = readyPayload();
    const setupPriorInterruptedReplacement = async (priorDispatchId: string) => {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      base.env.INGESTION_REPORTS_BUCKET = base.bucket;
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'failed',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: priorDispatchId,
          execution_attempt: 1,
          updated_at: new Date().toISOString(),
          failureReason: 'processing_interrupted',
          message: 'Processing failed; original photo retained.',
        }),
      );
      const claimed = await claimPrivateDishPhoto({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        phase: 'dispatching',
      });
      await markPrivateDishPhotoQueued({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        claimEtag: claimed.claimEtag!,
        progress: claimed.record as PortionProgress,
      });
      return { base, slotPrefix, claimed };
    };

    // Subcase A: transient pre-submit prior-result read fails twice, succeeds on 3rd in-place retry -> processor runs once without redelivery.
    {
      const priorDispatchId = id(101);
      const { base, slotPrefix, claimed } = await setupPriorInterruptedReplacement(priorDispatchId);
      const priorResultPath = `${slotPrefix}/results/${priorDispatchId}-1.json`;
      const origGet = base.bucket.get!.bind(base.bucket);
      let sourceRead = false;
      let preSubmitReads = 0;
      let postSubmitReads = 0;
      base.bucket.get = async (k: string) => {
        if (k === base.sourceKey) sourceRead = true;
        if (k === priorResultPath && sourceRead) {
          const marker = await origGet(`${slotPrefix}/record.json`);
          if (
            marker &&
            JSON.parse(new TextDecoder().decode(await marker.arrayBuffer())).phase === 'submitted'
          ) {
            postSubmitReads++;
            return origGet(k);
          }
          preSubmitReads += 1;
          if (preSubmitReads <= 2) {
            throw new Error('r2_transient_prior_read');
          }
        }
        return origGet(k);
      };
      const fetchSpy = vi.fn(async () => Response.json(ready));
      vi.stubGlobal('fetch', fetchSpy);
      try {
        const result = await processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId: claimed.dispatchId,
        });
        expect(preSubmitReads).toBe(3);
        expect(postSubmitReads).toBe(1);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({
          status: 'needs_review',
          dispatch_id: claimed.dispatchId,
          execution_attempt: 1,
          foreground_sha256: fgHash,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    }

    // Subcase B: all 3 in-place pre-submit lookups fail -> never writes submitted, rolls back to reclaimable queued state before redelivery; redelivery runs processor exactly once.
    {
      const priorDispatchId = id(102);
      const { base, slotPrefix, claimed } = await setupPriorInterruptedReplacement(priorDispatchId);
      const priorResultPath = `${slotPrefix}/results/${priorDispatchId}-1.json`;
      const origPut = base.bucket.put.bind(base.bucket);
      const origGet = base.bucket.get!.bind(base.bucket);
      let submittedWritten = false;
      let sourceRead = false;
      let preSubmitReads = 0;
      let injectTransientError = true;
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        if (k === `${slotPrefix}/record.json` && typeof value === 'string') {
          const parsed = JSON.parse(value) as { phase?: string };
          if (parsed.phase === 'submitted' && injectTransientError) submittedWritten = true;
        }
        return origPut(k, value as never, options as never);
      };
      base.bucket.get = async (k: string) => {
        if (k === base.sourceKey) sourceRead = true;
        if (k === priorResultPath && sourceRead && injectTransientError) {
          preSubmitReads += 1;
          throw new Error('r2_transient_prior_read');
        }
        return origGet(k);
      };
      const fetchSpy = vi.fn(async () => Response.json(ready));
      vi.stubGlobal('fetch', fetchSpy);
      try {
        // First delivery exhausts all 3 in-place pre-submit lookup retries, never writes submitted, rolls back to queued, and requests retry without invoking processor.
        await expect(
          processPrivateDishPhoto({
            env: base.env,
            bucket: base.bucket,
            venueId: id(1),
            draftId: id(2),
            photoId: id(3),
            sourceKey: base.sourceKey,
            sourceHash,
            sourceSize: base.sourceSize,
            composition: {},
            dispatchId: claimed.dispatchId,
          }),
        ).rejects.toMatchObject({
          message: 'prior_result_recovery_failed',
          reason: 'service_unavailable',
          stage: 'storage',
          retryable: true,
        });
        expect(submittedWritten).toBe(false);
        expect(preSubmitReads).toBe(3);
        expect(fetchSpy).not.toHaveBeenCalled();

        // record.json must be rolled back to a reclaimable queued state with submitted_at/execution_started_at cleared.
        const rolledBack = await readPortionState(base.bucket, slotPrefix, {});
        expect(rolledBack).toMatchObject({
          status: 'processing',
          phase: 'queued',
          dispatch_id: claimed.dispatchId,
          execution_attempt: 1,
          prior_interrupted_dispatch_id: priorDispatchId,
          prior_interrupted_execution_attempt: 1,
        });
        expect((rolledBack as PortionProgress).submitted_at).toBeUndefined();
        expect((rolledBack as PortionProgress).execution_started_at).toBeUndefined();

        // Immediate redelivery (without waiting out the execution lease) reclaims and runs processor exactly once.
        injectTransientError = false;
        const redelivered = await processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId: claimed.dispatchId,
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(redelivered).toMatchObject({
          status: 'needs_review',
          dispatch_id: claimed.dispatchId,
          execution_attempt: 2,
          foreground_sha256: fgHash,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    }
  });

  it('markPrivateDishPhotoQueued recognizes a ready winner promoted from a carried prior attempt and still enforces composition validation', async () => {
    const validPortion = readyPayload().portion;
    const setupCarriedDispatch = async (
      priorDispatchId: string,
      composition: Record<string, unknown> = {},
    ) => {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      const slotPrefix = previewKey(
        id(1),
        id(2),
        id(3),
        sourceHash,
        composition,
        composition.requireGeneratedAngle ? 3 : 2,
      );
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'failed',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: priorDispatchId,
          execution_attempt: 1,
          updated_at: new Date().toISOString(),
          failureReason: 'processing_interrupted',
          message: 'Processing failed; original photo retained.',
        }),
      );
      const claimed = await claimPrivateDishPhoto({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition,
        phase: 'dispatching',
      });
      return { base, slotPrefix, claimed };
    };

    // Subcase A: consumer promotes carried prior attempt's needs_review before producer acks enqueue -> returns ready preview.
    {
      const priorDispatchId = id(103);
      const { base, slotPrefix, claimed } = await setupCarriedDispatch(priorDispatchId, {});
      const priorAttemptPrefix = `attempts/${priorDispatchId}-1`;
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'needs_review',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: priorDispatchId,
          execution_attempt: 1,
          asset_prefix: priorAttemptPrefix,
          updated_at: new Date().toISOString(),
          foreground_sha256: fgHash,
          foreground_size: fgBytes.byteLength,
          portion: validPortion,
        }),
      );

      const acked = await markPrivateDishPhotoQueued({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        claimEtag: claimed.claimEtag!,
        progress: claimed.record as PortionProgress,
      });
      expect(acked).toMatchObject({
        status: 'needs_review',
        dispatch_id: priorDispatchId,
        execution_attempt: 1,
        asset_prefix: priorAttemptPrefix,
        foreground_sha256: fgHash,
      });
    }

    // Subcase B: carried prior attempt's needs_review violates requested composition (useOriginalAngle vs generated) -> throws another_angle_already_processed.
    {
      const priorDispatchId = id(104);
      const { base, slotPrefix, claimed } = await setupCarriedDispatch(priorDispatchId, {
        useOriginalAngle: true,
      });
      const priorAttemptPrefix = `attempts/${priorDispatchId}-1`;
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'needs_review',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: priorDispatchId,
          execution_attempt: 1,
          asset_prefix: priorAttemptPrefix,
          updated_at: new Date().toISOString(),
          foreground_sha256: fgHash,
          foreground_size: fgBytes.byteLength,
          portion: validPortion,
        }),
      );

      await expect(
        markPrivateDishPhotoQueued({
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceHash,
          composition: { useOriginalAngle: true },
          claimEtag: claimed.claimEtag!,
          progress: claimed.record as PortionProgress,
        }),
      ).rejects.toThrow('another_angle_already_processed');
    }

    // Subcase C: ready winner from an uncarried dispatch still fails with portion_queue_ack_lost.
    {
      const priorDispatchId = id(105);
      const unrelatedDispatchId = id(106);
      const { base, slotPrefix, claimed } = await setupCarriedDispatch(priorDispatchId, {});
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'needs_review',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: unrelatedDispatchId,
          execution_attempt: 1,
          asset_prefix: `attempts/${unrelatedDispatchId}-1`,
          updated_at: new Date().toISOString(),
          foreground_sha256: fgHash,
          foreground_size: fgBytes.byteLength,
          portion: validPortion,
        }),
      );

      await expect(
        markPrivateDishPhotoQueued({
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceHash,
          composition: {},
          claimEtag: claimed.claimEtag!,
          progress: claimed.record as PortionProgress,
        }),
      ).rejects.toMatchObject({ message: 'portion_queue_ack_lost' });
    }
  });

  it('returns null from readPortionState when recovery promotion CAS loses because the slot disappeared (initial and post-expiry branches)', async () => {
    const validPortion = readyPayload().portion;
    const bgLayerName = portionLayerName(validPortion, 0);
    const fgLayerName = portionLayerName(validPortion, 1);
    const writeDurableAttempt = async (
      bucket: NonNullable<Bindings['INGESTION_REPORTS_BUCKET']>,
      slotPrefix: string,
      dispatchId: string,
    ) => {
      const attemptPrefix = `attempts/${dispatchId}-1`;
      await bucket.put(
        `${slotPrefix}/${attemptPrefix}/${bgLayerName}`,
        bgBytes.buffer as ArrayBuffer,
      );
      await bucket.put(
        `${slotPrefix}/${attemptPrefix}/${fgLayerName}`,
        fgBytes.buffer as ArrayBuffer,
      );
      await bucket.put(
        `${slotPrefix}/results/${dispatchId}-1.json`,
        JSON.stringify({
          status: 'needs_review',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: dispatchId,
          execution_attempt: 1,
          asset_prefix: attemptPrefix,
          updated_at: new Date().toISOString(),
          foreground_sha256: fgHash,
          foreground_size: fgBytes.byteLength,
          portion: validPortion,
        }),
      );
    };

    // Subcase A: initial interruptedLookups recovery branch loses CAS and slot is deleted -> returns null.
    {
      const base = fixture();
      const dispatchA = id(107);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'failed',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: dispatchA,
          execution_attempt: 1,
          updated_at: new Date().toISOString(),
          failureReason: 'processing_interrupted',
          message: 'Processing failed; original photo retained.',
        }),
      );
      await writeDurableAttempt(base.bucket, slotPrefix, dispatchA);

      const origPut = base.bucket.put.bind(base.bucket);
      const origDelete = base.bucket.delete!.bind(base.bucket);
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        if (k === `${slotPrefix}/record.json`) {
          await origDelete(k);
          return null;
        }
        return origPut(k, value as never, options as never);
      };

      expect(await readPortionState(base.bucket, slotPrefix, {})).toBeNull();
    }

    // Subcase B: post-expiry recovery branch loses promotion CAS and slot is deleted -> returns null.
    {
      const base = fixture();
      const dispatchA = id(108);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const expiredAt = new Date(Date.now() - PENDING_PORTION_TTL_MS - 10_000).toISOString();
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'processing',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          started_at: expiredAt,
          execution_started_at: expiredAt,
          submitted_at: expiredAt,
          phase: 'submitted',
          dispatch_id: dispatchA,
          execution_attempt: 1,
        }),
      );

      const origPut = base.bucket.put.bind(base.bucket);
      const origDelete = base.bucket.delete!.bind(base.bucket);
      let recordPutCount = 0;
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        if (k === `${slotPrefix}/record.json`) {
          recordPutCount += 1;
          if (recordPutCount === 1) {
            // 1st put persists expiry; durable result lands immediately after before post-expiry recheck.
            const res = await origPut(k, value as never, options as never);
            await writeDurableAttempt(
              { ...base.bucket, put: origPut } as NonNullable<Bindings['INGESTION_REPORTS_BUCKET']>,
              slotPrefix,
              dispatchA,
            );
            return res;
          }
          // 2nd put (post-expiry promotion) loses CAS because slot was deleted.
          await origDelete(k);
          return null;
        }
        return origPut(k, value as never, options as never);
      };

      expect(await readPortionState(base.bucket, slotPrefix, {})).toBeNull();
      expect(recordPutCount).toBe(2);
    }

    // Subcase C: claimPrivateDishPhoto recovery promotion loses CAS and slot is deleted -> does not advertise phantom needs_review.
    {
      const base = fixture();
      const dispatchA = id(109);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'failed',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          dispatch_id: dispatchA,
          execution_attempt: 1,
          updated_at: new Date().toISOString(),
          failureReason: 'processing_interrupted',
          message: 'Processing failed; original photo retained.',
        }),
      );
      await writeDurableAttempt(base.bucket, slotPrefix, dispatchA);

      const origPut = base.bucket.put.bind(base.bucket);
      const origDelete = base.bucket.delete!.bind(base.bucket);
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        if (k === `${slotPrefix}/record.json`) {
          await origDelete(k);
          return null;
        }
        return origPut(k, value as never, options as never);
      };

      await expect(
        claimPrivateDishPhoto({
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceHash,
          composition: {},
          phase: 'dispatching',
        }),
      ).rejects.toMatchObject({
        message: 'portion_claim_contended',
        reason: 'service_unavailable',
        retryable: true,
      });
    }
  });

  it('keeps pre-submit recovery in reclaimable executing phase, revalidates lease/ownership after slow lookup, and populates legacy execution_attempt', async () => {
    // Subcase A: delayed prior-result lookup outlives execution lease while a replacement claims the slot -> original worker never invokes processor.
    vi.useFakeTimers();
    try {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      const dispatchA = id(110);
      const dispatchB = id(111);
      const dispatchC = id(112);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      await base.bucket.put(
        `${slotPrefix}/record.json`,
        JSON.stringify({
          status: 'processing',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          started_at: new Date().toISOString(),
          phase: 'queued',
          dispatch_id: dispatchB,
          prior_interrupted_dispatch_id: dispatchA,
          prior_interrupted_execution_attempt: 1,
        }),
      );

      let atPreSubmitLookup!: () => void;
      const preSubmitLookupPromise = new Promise<void>((resolve) => {
        atPreSubmitLookup = resolve;
      });
      let releasePreSubmitLookup!: () => void;
      const preSubmitLookupGate = new Promise<void>((resolve) => {
        releasePreSubmitLookup = resolve;
      });
      const origGet = base.bucket.get!.bind(base.bucket);
      let priorGets = 0;
      base.bucket.get = async (k: string) => {
        if (k === `${slotPrefix}/results/${dispatchA}-1.json`) {
          priorGets += 1;
          // 1st get is pre-claim dequeue check, 2nd get is pre-submit check after source read.
          if (priorGets === 2) {
            atPreSubmitLookup();
            await preSubmitLookupGate;
          }
        }
        return origGet(k);
      };

      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      try {
        const workerB = processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId: dispatchB,
        });
        await preSubmitLookupPromise;

        // Lease expires while worker B is stuck in prior-result lookup, and replacement C claims the slot.
        vi.advanceTimersByTime(PENDING_PORTION_TTL_MS + 5_000);
        await base.bucket.put(
          `${slotPrefix}/record.json`,
          JSON.stringify({
            status: 'processing',
            photo_sha256: sourceHash,
            dish_id: id(2),
            draft_revision_id: id(3),
            started_at: new Date().toISOString(),
            execution_started_at: new Date().toISOString(),
            phase: 'executing',
            dispatch_id: dispatchC,
            execution_attempt: 1,
          }),
        );

        releasePreSubmitLookup();
        await expect(workerB).rejects.toMatchObject({
          message: 'execution_lease_expired',
          retryable: true,
        });
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    } finally {
      vi.useRealTimers();
    }

    // Subcase B: legacy durable result omitting execution_attempt gets execution_attempt populated on promotion so markPrivateDishPhotoQueued accepts it.
    {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      const dispatchA = id(113);
      const dispatchB = id(114);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const validPortion = readyPayload().portion;
      await base.bucket.put(
        `${slotPrefix}/${portionLayerName(validPortion, 0)}`,
        bgBytes.buffer as ArrayBuffer,
      );
      await base.bucket.put(
        `${slotPrefix}/${portionLayerName(validPortion, 1)}`,
        fgBytes.buffer as ArrayBuffer,
      );
      // Legacy durable result omits both dispatch_id and execution_attempt.
      await base.bucket.put(
        `${slotPrefix}/results/${dispatchA}-1.json`,
        JSON.stringify({
          status: 'needs_review',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          updated_at: new Date().toISOString(),
          foreground_sha256: fgHash,
          foreground_size: fgBytes.byteLength,
          portion: validPortion,
        }),
      );
      const progress: PortionProgress = {
        status: 'processing',
        photo_sha256: sourceHash,
        dish_id: id(2),
        draft_revision_id: id(3),
        started_at: new Date().toISOString(),
        phase: 'dispatching',
        dispatch_id: dispatchB,
        prior_interrupted_dispatch_id: dispatchA,
        prior_interrupted_execution_attempt: 1,
      };
      const putClaim = await base.bucket.put(`${slotPrefix}/record.json`, JSON.stringify(progress));
      const claimEtag =
        putClaim && typeof putClaim === 'object' && 'etag' in putClaim ? String(putClaim.etag) : '';

      // Consumer recovers and promotes the legacy durable result before producer acks enqueue.
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      try {
        const consumerResult = await processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId: dispatchB,
        });
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(consumerResult).toMatchObject({
          status: 'needs_review',
          dispatch_id: dispatchA,
          execution_attempt: 1,
        });
      } finally {
        vi.unstubAllGlobals();
      }

      const acked = await markPrivateDishPhotoQueued({
        bucket: base.bucket,
        venueId: id(1),
        draftId: id(2),
        photoId: id(3),
        sourceHash,
        composition: {},
        claimEtag,
        progress,
      });
      expect(acked).toMatchObject({
        status: 'needs_review',
        dispatch_id: dispatchA,
        execution_attempt: 1,
        foreground_sha256: fgHash,
      });
    }
  });

  it('reconciles and rolls back or finalizes when a thrown submitted PUT crosses 360s or 480s after transient readback failures', async () => {
    const ready = readyPayload();

    // Subcase A (360s..480s): submitted PUT commits in R2 and throws after advancing past PENDING_PORTION_TTL_MS,
    // while the 3 immediate catch readbacks fail transiently; next iteration reconciles submitted and rolls back
    // to queued so redelivery invokes the processor exactly once.
    vi.useFakeTimers();
    try {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      const dispatchId = id(115);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const recordKey = `${slotPrefix}/record.json`;
      await base.bucket.put(
        recordKey,
        JSON.stringify({
          status: 'processing',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          started_at: new Date().toISOString(),
          phase: 'queued',
          dispatch_id: dispatchId,
        }),
      );

      const origPut = base.bucket.put.bind(base.bucket);
      const origGet = base.bucket.get!.bind(base.bucket);
      let injectedPutThrow = false;
      let failedCatchReadbacks = 0;
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        if (k === recordKey && typeof value === 'string' && !injectedPutThrow) {
          const parsed = JSON.parse(value) as { phase?: string };
          if (parsed.phase === 'submitted') {
            injectedPutThrow = true;
            await origPut(k, value as never, options as never);
            vi.advanceTimersByTime(PENDING_PORTION_TTL_MS + 5_000);
            throw new Error('r2_put_ack_lost_after_expiry');
          }
        }
        return origPut(k, value as never, options as never);
      };
      base.bucket.get = async (k: string) => {
        if (k === recordKey && injectedPutThrow && failedCatchReadbacks < 3) {
          failedCatchReadbacks += 1;
          throw new Error('r2_transient_readback_blip');
        }
        return origGet(k);
      };

      const fetchSpy = vi.fn(async () => Response.json(ready));
      vi.stubGlobal('fetch', fetchSpy);
      try {
        await expect(
          processPrivateDishPhoto({
            env: base.env,
            bucket: base.bucket,
            venueId: id(1),
            draftId: id(2),
            photoId: id(3),
            sourceKey: base.sourceKey,
            sourceHash,
            sourceSize: base.sourceSize,
            composition: {},
            dispatchId,
          }),
        ).rejects.toMatchObject({
          message: 'execution_lease_expired',
          retryable: true,
        });
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(failedCatchReadbacks).toBe(3);

        // Marker must be rolled back to reclaimable queued (NOT stuck in submitted).
        expect(await readPortionState(base.bucket, slotPrefix, {})).toMatchObject({
          status: 'processing',
          phase: 'queued',
          dispatch_id: dispatchId,
        });

        // Redelivery reclaims and invokes the processor exactly once.
        const completed = await processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId,
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(completed).toMatchObject({
          status: 'needs_review',
          dispatch_id: dispatchId,
          foreground_sha256: fgHash,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    } finally {
      vi.useRealTimers();
    }

    // Subcase B (>= 480s, no queue headroom): submitted PUT commits and throws past PENDING_PORTION_TTL_MS + EXECUTING_RECOVERY_WINDOW_MS
    // with 3 failed catch readbacks; worker reconciles and durably finalizes processing_interrupted (never returning active status:'processing').
    vi.useFakeTimers();
    try {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      const dispatchId = id(116);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const recordKey = `${slotPrefix}/record.json`;
      await base.bucket.put(
        recordKey,
        JSON.stringify({
          status: 'processing',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          // Near the end of QUEUED_PORTION_TTL_MS so no queue headroom remains after expiry.
          started_at: new Date(Date.now() - QUEUED_PORTION_TTL_MS + 10_000).toISOString(),
          phase: 'queued',
          dispatch_id: dispatchId,
        }),
      );

      const origPut = base.bucket.put.bind(base.bucket);
      const origGet = base.bucket.get!.bind(base.bucket);
      let injectedPutThrow = false;
      let failedCatchReadbacks = 0;
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        if (k === recordKey && typeof value === 'string' && !injectedPutThrow) {
          const parsed = JSON.parse(value) as { phase?: string };
          if (parsed.phase === 'submitted') {
            injectedPutThrow = true;
            await origPut(k, value as never, options as never);
            vi.advanceTimersByTime(PENDING_PORTION_TTL_MS + EXECUTING_RECOVERY_WINDOW_MS + 5_000);
            throw new Error('r2_put_ack_lost_after_unrecoverable_expiry');
          }
        }
        return origPut(k, value as never, options as never);
      };
      base.bucket.get = async (k: string) => {
        if (k === recordKey && injectedPutThrow && failedCatchReadbacks < 3) {
          failedCatchReadbacks += 1;
          throw new Error('r2_transient_readback_blip');
        }
        return origGet(k);
      };

      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      try {
        const finalized = await processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId,
        });
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(finalized).toMatchObject({
          status: 'failed',
          failureReason: 'processing_interrupted',
          dispatch_id: dispatchId,
        });
        expect(await readPrivatePortion(base.bucket, slotPrefix)).toMatchObject({
          status: 'failed',
          failureReason: 'processing_interrupted',
          dispatch_id: dispatchId,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('mints a fresh submitted_at on storage retry and rolls back when persisted submitted lease leaves less than 320s before processor', async () => {
    const ready = readyPayload();

    // Subcase A (45s storage retry before commit): casAttempt 0 throws before committing
    // after 45s; casAttempt 1 succeeds with a fresh submitted_at; 316s into the running
    // processor fetch, GET still reports processing and completion persists needs_review.
    vi.useFakeTimers();
    try {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      const dispatchId = id(117);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const recordKey = `${slotPrefix}/record.json`;
      await base.bucket.put(
        recordKey,
        JSON.stringify({
          status: 'processing',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          started_at: new Date().toISOString(),
          phase: 'queued',
          dispatch_id: dispatchId,
        }),
      );

      const origPut = base.bucket.put.bind(base.bucket);
      let submittedPutAttempts = 0;
      const submittedTimestamps: string[] = [];
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        if (k === recordKey && typeof value === 'string') {
          const parsed = JSON.parse(value) as { phase?: string; submitted_at?: string };
          if (parsed.phase === 'submitted') {
            submittedPutAttempts += 1;
            if (parsed.submitted_at) submittedTimestamps.push(parsed.submitted_at);
            if (submittedPutAttempts === 1) {
              vi.advanceTimersByTime(45_000);
              throw new Error('r2_transient_submitted_put_failure');
            }
          }
        }
        return origPut(k, value as never, options as never);
      };

      let markFetchEntered!: () => void;
      const fetchEntered = new Promise<void>((resolve) => {
        markFetchEntered = resolve;
      });
      let finishFetch!: (res: Response) => void;
      const fetchDone = new Promise<Response>((resolve) => {
        finishFetch = resolve;
      });
      const fetchSpy = vi.fn(async () => {
        markFetchEntered();
        return fetchDone;
      });
      vi.stubGlobal('fetch', fetchSpy);
      try {
        const runPromise = processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId,
        });

        await fetchEntered;
        expect(submittedPutAttempts).toBe(2);
        expect(submittedTimestamps).toHaveLength(2);
        expect(Date.parse(submittedTimestamps[1]!) - Date.parse(submittedTimestamps[0]!)).toBe(
          45_000,
        );

        // 316s into the still-running processor call: GET must still report processing.
        await vi.advanceTimersByTimeAsync(316_000);
        expect(await readPortionState(base.bucket, slotPrefix, {})).toMatchObject({
          status: 'processing',
          phase: 'submitted',
          dispatch_id: dispatchId,
          submitted_at: submittedTimestamps[1],
        });

        // Processor finishes at 316s -> needs_review is persisted cleanly.
        finishFetch(Response.json(ready));
        const completed = await runPromise;
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(completed).toMatchObject({
          status: 'needs_review',
          dispatch_id: dispatchId,
          foreground_sha256: fgHash,
        });
        expect(await readPrivatePortion(base.bucket, slotPrefix)).toMatchObject({
          status: 'needs_review',
          dispatch_id: dispatchId,
          foreground_sha256: fgHash,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    } finally {
      vi.useRealTimers();
    }

    // Subcase B (45s slow commit/reconciliation leaving < 320s of submitted lease):
    // submitted PUT commits immediately at t = 0, then takes 45s to resolve (remaining
    // submitted lease is 315s < 320s). Worker does NOT call fetch, rolls back to queued,
    // throws retryable execution_lease_expired, and redelivery runs processor once with a full 360s lease.
    vi.useFakeTimers();
    try {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      const dispatchId = id(118);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const recordKey = `${slotPrefix}/record.json`;
      await base.bucket.put(
        recordKey,
        JSON.stringify({
          status: 'processing',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          started_at: new Date().toISOString(),
          phase: 'queued',
          dispatch_id: dispatchId,
        }),
      );

      const origPut = base.bucket.put.bind(base.bucket);
      let slowedFirstSubmittedPut = false;
      const persistedSubmittedAt: string[] = [];
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        if (k === recordKey && typeof value === 'string') {
          const parsed = JSON.parse(value) as { phase?: string; submitted_at?: string };
          if (parsed.phase === 'submitted') {
            if (parsed.submitted_at) persistedSubmittedAt.push(parsed.submitted_at);
            if (!slowedFirstSubmittedPut) {
              slowedFirstSubmittedPut = true;
              const committed = await origPut(k, value as never, options as never);
              vi.advanceTimersByTime(45_000);
              return committed;
            }
          }
        }
        return origPut(k, value as never, options as never);
      };

      const fetchSpy = vi.fn(async () => Response.json(ready));
      vi.stubGlobal('fetch', fetchSpy);
      try {
        await expect(
          processPrivateDishPhoto({
            env: base.env,
            bucket: base.bucket,
            venueId: id(1),
            draftId: id(2),
            photoId: id(3),
            sourceKey: base.sourceKey,
            sourceHash,
            sourceSize: base.sourceSize,
            composition: {},
            dispatchId,
          }),
        ).rejects.toMatchObject({
          message: 'execution_lease_expired',
          retryable: true,
        });
        expect(fetchSpy).not.toHaveBeenCalled();

        // Marker must be rolled back to reclaimable queued with submitted_at cleared.
        const rolledBack = await readPortionState(base.bucket, slotPrefix, {});
        expect(rolledBack).toMatchObject({
          status: 'processing',
          phase: 'queued',
          dispatch_id: dispatchId,
        });
        expect((rolledBack as PortionProgress).submitted_at).toBeUndefined();

        // Redelivery runs the processor exactly once with a fresh full 360s submitted lease.
        const redeliveryStart = Date.now();
        const completed = await processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId,
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(persistedSubmittedAt).toHaveLength(2);
        expect(Date.parse(persistedSubmittedAt[1]!)).toBe(redeliveryStart);
        expect(completed).toMatchObject({
          status: 'needs_review',
          dispatch_id: dispatchId,
          foreground_sha256: fgHash,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    } finally {
      vi.useRealTimers();
    }

    // Subcase C (queue age 840s + 45s slow submitted PUT -> rollback to still-fresh executing
    // must pass retryDelaySeconds so the final redelivery waits for lease expiry and runs fetch once).
    vi.useFakeTimers();
    try {
      const base = fixture({
        APP_ENV: 'staging',
        OWNER_WORKFLOW_ENABLED: 'true',
      });
      const dispatchId = id(119);
      const slotPrefix = previewKey(id(1), id(2), id(3), sourceHash, {}, 2);
      const recordKey = `${slotPrefix}/record.json`;
      await base.bucket.put(
        recordKey,
        JSON.stringify({
          status: 'processing',
          photo_sha256: sourceHash,
          dish_id: id(2),
          draft_revision_id: id(3),
          started_at: new Date(Date.now() - 840_000).toISOString(),
          phase: 'queued',
          dispatch_id: dispatchId,
        }),
      );

      const origPut = base.bucket.put.bind(base.bucket);
      let slowedFirstSubmittedPut = false;
      base.bucket.put = async (k: string, value: unknown, options?: unknown) => {
        if (k === recordKey && typeof value === 'string') {
          const parsed = JSON.parse(value) as { phase?: string };
          if (parsed.phase === 'submitted' && !slowedFirstSubmittedPut) {
            slowedFirstSubmittedPut = true;
            const committed = await origPut(k, value as never, options as never);
            vi.advanceTimersByTime(45_000);
            return committed;
          }
        }
        return origPut(k, value as never, options as never);
      };

      const fetchSpy = vi.fn(async () => Response.json(ready));
      vi.stubGlobal('fetch', fetchSpy);
      try {
        let caught: unknown;
        try {
          await processPrivateDishPhoto({
            env: base.env,
            bucket: base.bucket,
            venueId: id(1),
            draftId: id(2),
            photoId: id(3),
            sourceKey: base.sourceKey,
            sourceHash,
            sourceSize: base.sourceSize,
            composition: {},
            dispatchId,
          });
        } catch (error) {
          caught = error;
        }
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(caught).toBeInstanceOf(PortionProcessingError);
        const retryError = caught as PortionProcessingError;
        expect(retryError.message).toBe('execution_lease_expired');
        expect(retryError.retryable).toBe(true);
        expect(retryError.retryDelaySeconds).toBeGreaterThanOrEqual(315);

        // Marker rolled back to executing (no queue headroom left) with submitted_at cleared.
        const rolledBack = (await readPortionState(base.bucket, slotPrefix, {})) as PortionProgress;
        expect(rolledBack).toMatchObject({
          status: 'processing',
          phase: 'executing',
          dispatch_id: dispatchId,
        });
        expect(rolledBack.submitted_at).toBeUndefined();

        // Advance by the requested retryDelaySeconds so the final redelivery reclaims cleanly.
        vi.advanceTimersByTime(retryError.retryDelaySeconds! * 1000);
        const completed = await processPrivateDishPhoto({
          env: base.env,
          bucket: base.bucket,
          venueId: id(1),
          draftId: id(2),
          photoId: id(3),
          sourceKey: base.sourceKey,
          sourceHash,
          sourceSize: base.sourceSize,
          composition: {},
          dispatchId,
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(completed).toMatchObject({
          status: 'needs_review',
          dispatch_id: dispatchId,
          foreground_sha256: fgHash,
        });
      } finally {
        vi.unstubAllGlobals();
      }
    } finally {
      vi.useRealTimers();
    }
  });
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
