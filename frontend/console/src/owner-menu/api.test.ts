import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOwnerMenuClient, OwnerMenuApiError, PORTION_TIMEOUT_MS, sha256Hex } from './api';
import { JOB, reviewSession, VENUE } from './fixtures.test-helpers';

type Call = { url: string; init: RequestInit };

function fakeFetch(responses: Array<{ status: number; body: unknown } | Error>) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error('no response queued');
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body), { status: next.status });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function client(
  responses: Array<{ status: number; body: unknown } | Error>,
  baseUrl = 'https://peekaplate-api-staging.vxkong.workers.dev/',
) {
  const fake = fakeFetch(responses);
  const api = createOwnerMenuClient({
    baseUrl,
    getToken: () => 'staff-token',
    fetch: fake.fetchImpl,
  });
  return { api, calls: fake.calls };
}

const header = (call: Call | undefined, name: string) =>
  new Headers(call?.init.headers as HeadersInit).get(name);

const job = (overrides: Record<string, unknown> = {}) => ({
  id: JOB,
  source_type: 'pdf',
  status: 'queued',
  attempt_count: 0,
  max_attempts: 3,
  error_code: null,
  draft_count: 0,
  upload_index: 0,
  source_uploaded: false,
  created_at: '2026-11-12T10:00:00Z',
  started_at: null,
  finished_at: null,
  ...overrides,
});

describe('owner menu client', () => {
  it('accepts the API’s S13 share link only on the matching diner host', async () => {
    const path = '/diner/riverview_cafe';
    const production = `https://diner.peekaplate.app${path}`;
    const staging = `https://routing-staging.peekaplate-diner-staging.pages.dev${path}`;
    const response = (url: string) => ({ status: 200, body: { path, url } });
    const { api } = client(
      [
        production,
        staging,
        `${production}?token=invalid`,
        production.replace(path, '/diner/other'),
      ].map(response),
      'https://api.peekaplate.app',
    );
    await expect(api.dinerLink(VENUE, JOB)).resolves.toBe(production);
    for (let i = 0; i < 3; i++) {
      await expect(api.dinerLink(VENUE, JOB)).rejects.toMatchObject({ code: 'invalid_response' });
    }
    const stage = client([response(staging), response(production)]).api;
    await expect(stage.dinerLink(VENUE, JOB)).resolves.toBe(staging);
    await expect(stage.dinerLink(VENUE, JOB)).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('preserves the exact prepared menu identity for the S13 handoff', async () => {
    const prepared = { menuId: VENUE, menuRevisionId: JOB, completeDishes: 1 };
    const { api } = client([{ status: 200, body: prepared }]);
    await expect(api.prepareMenu(VENUE)).resolves.toEqual(prepared);
    const missingIdentity = client([
      { status: 200, body: { menuRevisionId: JOB, completeDishes: 1 } },
    ]);
    await expect(missingIdentity.api.prepareMenu(VENUE)).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('reads prepared preview photos only through the authenticated exact-snapshot blob route', async () => {
    const calls: Call[] = [];
    const origin = 'https://peekaplate-api-staging.vxkong.workers.dev';
    const api = createOwnerMenuClient({
      baseUrl: origin,
      getToken: () => 'staff-token',
      fetch: async (input, init) => {
        calls.push({ url: String(input), init: init ?? {} });
        return new Response(new Blob(['synthetic'], { type: 'image/png' }));
      },
    });
    const asset = `${origin}/public/prepared-assets/${VENUE}/${JOB}/${'a'.repeat(64)}`;
    const blob = await api.readPreparedPreviewAsset(VENUE, JOB, VENUE, asset);
    expect(blob.type).toBe('image/png');
    expect(calls[0]?.url).toBe(
      `${origin}/venues/${VENUE}/prepared-menus/${JOB}/${VENUE}/assets/${JOB}/${'a'.repeat(64)}`,
    );
    expect(header(calls[0], 'Authorization')).toBe('Bearer staff-token');
    expect(calls[0]?.init.credentials).toBe('omit');
    expect(calls[0]?.init.cache).toBe('no-store');
    for (const invalid of [
      asset.replace(origin, 'https://foreign.example.test'),
      `${asset}?token=not-sent`,
    ])
      await expect(api.readPreparedPreviewAsset(VENUE, JOB, VENUE, invalid)).rejects.toMatchObject({
        code: 'invalid_request',
      });
    expect(calls).toHaveLength(1);
  });

  it('verifies a saved dish with caller command identity and rejects a mismatched response', async () => {
    const command = { commandId: crypto.randomUUID(), expectedVersion: 1, verified: true };
    const { api, calls } = client([{ status: 200, body: { draft: { id: JOB } } }]);
    await expect(api.verifyDraft(VENUE, VENUE, command)).rejects.toMatchObject({
      code: 'invalid_response',
    });
    expect(calls[0]?.url).toContain(`/drafts/${VENUE}/verify`);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual(command);
  });

  it('approves only the requested draft photo through the existing authenticated transport', async () => {
    const { api, calls } = client([{ status: 200, body: { photo: { id: JOB } } }]);
    const commandId = crypto.randomUUID();
    await expect(api.approveDraftPhoto(VENUE, VENUE, JOB, { commandId })).rejects.toMatchObject({
      code: 'invalid_response',
    });
    expect(calls[0]?.url).toContain(`/drafts/${VENUE}/photos/${JOB}/approve`);
    expect(header(calls[0], 'Authorization')).toBe('Bearer staff-token');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ commandId });
  });

  it('reads private image bytes with staff auth and rejects non-image responses', async () => {
    let type = 'image/png';
    const send = vi.fn<typeof fetch>(
      async () =>
        new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': type } }),
    );
    const getToken = vi.fn(() => 'fresh-staff-token');
    const api = createOwnerMenuClient({ baseUrl: 'http://127.0.0.1:8787', getToken, fetch: send });
    const bytes = await api.readDraftPhoto(VENUE, JOB, JOB);
    expect(bytes.type).toBe('image/png');
    expect(send.mock.calls[0]?.[1]).toMatchObject({
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      headers: { Authorization: 'Bearer fresh-staff-token' },
    });
    type = 'text/html';
    await expect(api.readDraftPhoto(VENUE, JOB, JOB)).rejects.toMatchObject({
      code: 'invalid_response',
    });
    expect(getToken).toHaveBeenCalledTimes(2);
  });

  it('rejects a review session from another restaurant', async () => {
    const { api } = client([{ status: 200, body: { ...reviewSession(), venueId: JOB } }]);
    await expect(api.openReviewSession(VENUE, JOB, crypto.randomUUID())).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });
  it('rejects an untrusted origin before reading credentials', () => {
    const getToken = vi.fn(() => 'private');
    for (const baseUrl of [
      'https://evil.test',
      'https://peekaplate-api-staging.vxkong.workers.dev/path',
      'https://user@peekaplate-api-staging.vxkong.workers.dev',
      'https://peekaplate-api-staging.vxkong.workers.dev/?x=1',
    ]) {
      expect(() => createOwnerMenuClient({ baseUrl, getToken })).toThrow();
    }
    expect(getToken).not.toHaveBeenCalled();
  });

  it('does not send after logout or cancellation during token refresh', async () => {
    const send = vi.fn();
    const controller = new AbortController();
    const api = createOwnerMenuClient({
      baseUrl: 'http://127.0.0.1:8787',
      getToken: async () => {
        controller.abort();
        return 'token';
      },
      signal: controller.signal,
      fetch: send,
    });
    await expect(api.listJobs(VENUE, 'g1')).rejects.toMatchObject({ code: 'aborted' });
    const signedOut = createOwnerMenuClient({
      baseUrl: 'http://127.0.0.1:8787',
      getToken: () => null,
      fetch: send,
    });
    await expect(signedOut.listJobs(VENUE, 'g1')).rejects.toMatchObject({ status: 401 });
    expect(send).not.toHaveBeenCalled();
  });

  it('rejects incomplete job data instead of rendering invented processing state', async () => {
    const { api } = client([{ status: 200, body: { jobs: [{ id: JOB }] } }]);
    await expect(api.listJobs(VENUE, 'g1')).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it('declares an upload group with the bearer token and no cookies', async () => {
    const { api, calls } = client([{ status: 202, body: { group: { id: 'g1', jobs: [job()] } } }]);
    const hash = await sha256Hex(new Blob(['%PDF-1.7 fixture']));
    const group = await api.createUploadGroup(VENUE, {
      idempotencyKey: 'key_0123456789abcdef',
      files: [{ sourceType: 'pdf', sourceHash: hash }],
    });
    expect(group.jobs[0]?.id).toBe(JOB);
    expect(calls[0]?.url).toBe(
      `https://peekaplate-api-staging.vxkong.workers.dev/venues/${VENUE}/menus/upload-groups`,
    );
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.credentials).toBe('omit');
    expect(calls[0]?.init.redirect).toBe('error');
    expect(header(calls[0], 'Authorization')).toBe('Bearer staff-token');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      idempotencyKey: 'key_0123456789abcdef',
      files: [{ sourceType: 'pdf', sourceHash: hash }],
    });
  });

  it('rejects an invalid selection before sending anything', async () => {
    const { api, calls } = client([]);
    const hash = 'a'.repeat(64);
    // A PDF must be the only file.
    await expect(
      api.createUploadGroup(VENUE, {
        idempotencyKey: 'key_0123456789abcdef',
        files: [
          { sourceType: 'pdf', sourceHash: hash },
          { sourceType: 'photo', sourceHash: hash },
        ],
      }),
    ).rejects.toThrow();
    // Files over 12 MB never leave the browser.
    await expect(
      api.uploadGroupFile(
        VENUE,
        'g1',
        0,
        new Blob([new Uint8Array(12_000_001)]),
        'key_0123456789abcdef',
      ),
    ).rejects.toMatchObject({ code: 'file_too_large' });
    expect(calls).toHaveLength(0);
  });

  it('puts raw file bytes with their type and idempotency key', async () => {
    const { api, calls } = client([{ status: 202, body: { group: { id: 'g1', jobs: [job()] } } }]);
    const file = new Blob(['photo-bytes'], { type: 'image/jpeg' });
    await api.uploadGroupFile(VENUE, 'g1', 2, file, 'upload_key_0123456789');
    expect(calls[0]?.url).toBe(
      `https://peekaplate-api-staging.vxkong.workers.dev/venues/${VENUE}/menus/upload-groups/g1/files/2`,
    );
    expect(calls[0]?.init.method).toBe('PUT');
    expect(header(calls[0], 'Content-Type')).toBe('image/jpeg');
    expect(header(calls[0], 'Idempotency-Key')).toBe('upload_key_0123456789');
    expect(calls[0]?.init.body).toBe(file);
  });

  it('turns server errors into typed errors the screens can act on', async () => {
    const { api } = client([
      { status: 400, body: { error: 'menu_file_link_required' } },
      { status: 409, body: { error: 'version_conflict' } },
      { status: 503, body: {} },
      new TypeError('Failed to fetch'),
    ]);
    const url = { url: 'https://restaurant.example/menu', idempotencyKey: 'url_key_0123456789ab' };
    await expect(api.submitMenuUrl(VENUE, url)).rejects.toMatchObject({
      status: 400,
      code: 'menu_file_link_required',
      isRetryable: false,
    });
    const conflict = await api.getDraft(VENUE, 'd1').catch((error: OwnerMenuApiError) => error);
    expect(conflict).toBeInstanceOf(OwnerMenuApiError);
    expect(conflict).toMatchObject({ isConflict: true, isRetryable: false });
    await expect(api.listJobs(VENUE, 'g1')).rejects.toMatchObject({
      status: 503,
      code: 'http_error',
      isRetryable: true,
    });
    await expect(api.listJobs(VENUE, 'g1')).rejects.toMatchObject({
      code: 'network',
      isRetryable: true,
    });
  });

  it('reads jobs for resume and parses the review session against the contract', async () => {
    const session = reviewSession();
    const { api, calls } = client([
      { status: 200, body: { jobs: [job({ status: 'complete', draft_count: 3 })] } },
      { status: 200, body: session },
      { status: 200, body: { schemaVersion: 1, items: 'not a list' } },
    ]);
    const jobs = await api.listJobs(VENUE, 'g 1');
    expect(jobs[0]?.status).toBe('complete');
    expect(calls[0]?.url).toBe(
      `https://peekaplate-api-staging.vxkong.workers.dev/venues/${VENUE}/menus/jobs?groupId=g%201`,
    );
    const opened = await api.openReviewSession(VENUE, JOB, crypto.randomUUID());
    expect(opened.items.map((entry) => entry.effective.name)).toEqual(
      session.items.map((entry) => entry.effective.name),
    );
    // A body that does not match the contract never reaches the screen.
    await expect(api.openReviewSession(VENUE, JOB, crypto.randomUUID())).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('LT-08: accepts saved display corrections on listed drafts and rejects other fields', async () => {
    const row = {
      id: '22222222-2222-4222-8222-222222222222',
      draft_id: 'draft:1',
      job_id: JOB,
      name: 'EXTRACTED SOUP',
      category: null,
      description: null,
      price_amount: null,
      price_currency: null,
      source_text: 'Synthetic source',
      ingredients: null,
      review_warnings: [],
      review_status: 'pending',
      draft_version: 1,
    };
    const corrections = { name: 'Owner soup', category: null, price_amount: '9.00' };
    const ok = client([
      { status: 200, body: { drafts: [{ ...row, review_corrections: corrections }] } },
    ]);
    expect((await ok.api.listDrafts(VENUE))[0]).toMatchObject({
      candidate_id: row.draft_id,
      review_corrections: corrections,
    });
    const bad = client([
      { status: 200, body: { drafts: [{ ...row, review_corrections: { description: 'x' } }] } },
    ]);
    await expect(bad.api.listDrafts(VENUE)).rejects.toBeInstanceOf(OwnerMenuApiError);
  });

  it('validates draft saves and review corrections before sending them', async () => {
    const { api, calls } = client([]);
    await expect(
      api.saveManualDraft(VENUE, 'd1', {
        commandId: crypto.randomUUID(),
        expectedVersion: 0,
        // An unknown allergen status cannot carry items.
        fields: {
          name: 'Soup',
          servingSize: null,
          category: null,
          description: null,
          priceAmount: null,
          priceCurrency: null,
          ingredients: { status: 'unknown', items: [] },
          allergens: { status: 'unknown', items: ['milk'] },
          photoId: null,
        },
      }),
    ).rejects.toThrow();
    await expect(
      api.reviewCandidate(VENUE, 'extraction:1', 'draft:1', {
        commandId: crypto.randomUUID(),
        expectedVersion: 0,
        action: 'correct',
      }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it('only uploads JPEG or PNG dish photos', async () => {
    const { api, calls } = client([]);
    await expect(
      api.uploadDraftPhoto(
        VENUE,
        'd1',
        new Blob(['x'], { type: 'image/gif' }),
        'photo_key_0123456789',
      ),
    ).rejects.toMatchObject({ code: 'unsupported_media_type' });
    expect(calls).toHaveLength(0);
  });

  it('preserves a previously rejected photo when identical bytes are uploaded again', async () => {
    const photo = {
      id: crypto.randomUUID(),
      draftId: JOB,
      contentType: 'image/png',
      sizeBytes: 1,
      sha256: 'a'.repeat(64),
      verificationStatus: 'rejected',
      storageKey: 'synthetic/private.png',
    };
    const { api } = client([{ status: 201, body: { photo } }]);
    await expect(
      api.uploadDraftPhoto(
        VENUE,
        JOB,
        new Blob(['x'], { type: 'image/png' }),
        'photo_key_0123456789',
      ),
    ).resolves.toEqual(photo);
  });
});

describe('timeouts', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fails a request with no answer as a retryable timeout instead of waiting forever', async () => {
    // A fetch that never answers until it is aborted.
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      })) as unknown as typeof fetch;
    const api = createOwnerMenuClient({
      baseUrl: 'https://peekaplate-api-staging.vxkong.workers.dev',
      getToken: () => 'staff-token',
      fetch: hanging,
      timeoutMs: 20,
    });
    await expect(api.listJobs(VENUE, 'g1')).rejects.toMatchObject({
      code: 'timeout',
      isRetryable: true,
    });
  });

  it('reads the saved portion and approval without requesting generation', async () => {
    const record = {
      status: 'needs_review',
      reviewToken: 'b'.repeat(64),
      dish_id: JOB,
      draft_revision_id: JOB,
      approved: true,
    };
    const { api, calls } = client([
      { status: 200, body: { portionReview: record } },
      { status: 404, body: { error: 'not_found' } },
      { status: 404, body: { error: 'photo_not_found' } },
      { status: 200, body: { portionReview: { ...record, dish_id: VENUE } } },
    ]);

    await expect(api.readDraftPortion(VENUE, JOB, JOB)).resolves.toEqual({
      status: 'needs_review',
      hasRelief: false,
      reviewToken: 'b'.repeat(64),
      approved: true,
    });
    await expect(api.readDraftPortion(VENUE, JOB, JOB)).resolves.toBeNull();
    await expect(api.readDraftPortion(VENUE, JOB, JOB)).rejects.toMatchObject({
      code: 'photo_not_found',
    });
    await expect(api.readDraftPortion(VENUE, JOB, JOB)).rejects.toMatchObject({
      code: 'invalid_response',
    });
    expect(calls).toHaveLength(4);
    for (const call of calls) {
      expect(call.init.method).toBe('GET');
      expect(call.url).toMatch(`/venues/${VENUE}/drafts/${JOB}/photos/${JOB}/portion`);
      expect(header(call, 'Authorization')).toBe('Bearer staff-token');
    }
  });

  it('keeps explicit automatic-reference reads separate from legacy saved previews', async () => {
    const record = {
      status: 'needs_review',
      reviewToken: 'b'.repeat(64),
      dish_id: JOB,
      draft_revision_id: JOB,
      approved: false,
    };
    const { api, calls } = client(
      Array.from({ length: 3 }, () => ({ status: 200, body: { portionReview: record } })),
    );
    await api.generateDraftPortion(VENUE, JOB, JOB);
    await api.readDraftPortion(VENUE, JOB, JOB, true);
    await api.readDraftPortion(VENUE, JOB, JOB);
    expect(calls.map((call) => new URL(call.url).searchParams.get('reference'))).toEqual([
      'generated',
      'generated',
      null,
    ]);
    expect(calls.map((call) => call.init.method)).toEqual(['POST', 'GET', 'GET']);
  });

  it('gives portion generation longer than the 220s server bound without raising regular upload timeouts', async () => {
    vi.useFakeTimers();
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      })) as unknown as typeof fetch;
    const api = createOwnerMenuClient({
      baseUrl: 'https://peekaplate-api-staging.vxkong.workers.dev',
      getToken: () => 'staff-token',
      fetch: hanging,
    });
    expect(PORTION_TIMEOUT_MS).toBeGreaterThan(220_000);

    // Regular photo uploads still time out at 120s.
    const uploadFailure = api
      .uploadDraftPhoto(VENUE, JOB, new Blob(['x'], { type: 'image/png' }), 'photo_key_0123456789')
      .catch((error: unknown) => error);
    // Portion generation stays alive past 120s and past the 220s server bound.
    let portionSettled = false;
    const portionFailure = api.generateDraftPortion(VENUE, JOB, JOB).catch((error: unknown) => {
      portionSettled = true;
      return error;
    });

    await vi.advanceTimersByTimeAsync(120_000);
    await expect(uploadFailure).resolves.toMatchObject({ code: 'timeout', isRetryable: true });
    expect(portionSettled).toBe(false);

    await vi.advanceTimersByTimeAsync(100_000);
    expect(portionSettled).toBe(false);

    await vi.advanceTimersByTimeAsync(PORTION_TIMEOUT_MS - 220_000);
    await expect(portionFailure).resolves.toMatchObject({ code: 'timeout', isRetryable: true });
  });
});

describe('sha256Hex', () => {
  it('hashes the exact bytes as lowercase hex', async () => {
    expect(await sha256Hex(new Blob(['abc']))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

it('saves and reloads the Screen 5 profile through the authenticated versioned endpoint', async () => {
  const profile = {
    version: 1,
    fields: {
      name: 'Synthetic logo cafe',
      city: 'Test city',
      street: 'Test street',
      line2: '',
      phone: '1234567890',
      email: '',
      photoId: null,
    },
    status: 'submitted',
  };
  const { api, calls } = client([
    { status: 200, body: { profile } },
    { status: 200, body: { profile } },
  ]);
  const input = { commandId: crypto.randomUUID(), expectedVersion: 0, fields: profile.fields };
  expect(await api.saveProfile(VENUE, input)).toEqual(profile);
  expect(await api.readProfile(VENUE)).toEqual(profile);
  expect(calls[0]?.url).toContain(`/venues/${VENUE}/profile`);
  expect(header(calls[0], 'Authorization')).toBe('Bearer staff-token');
  expect(JSON.parse(String(calls[0]?.init.body))).toEqual(input);
});

it.each([
  'depth_estimation_unavailable',
  'composition_subject_clipped',
  'PRIVATE_PROVIDER_DETAIL',
  undefined,
])(
  'parses safe failed-preview diagnostics without accepting arbitrary text: %s',
  async (failureReason) => {
    const { api } = client([
      {
        status: 200,
        body: {
          portionReview: {
            status: 'failed',
            dish_id: JOB,
            draft_revision_id: JOB,
            failureReason,
          },
        },
      },
    ]);
    const result = await api.readDraftPortion(VENUE, JOB, JOB);
    expect(result?.failureReason).toBe(
      failureReason === 'depth_estimation_unavailable' ||
        failureReason === 'composition_subject_clipped'
        ? failureReason
        : 'processing_failed',
    );
  },
);

describe('2.5D progress and persisted failure reasons', () => {
  it('reads an in-flight run as processing without a review token', async () => {
    const { api } = client([
      {
        status: 200,
        body: {
          portionReview: {
            status: 'processing',
            dish_id: JOB,
            draft_revision_id: JOB,
            reviewToken: null,
            approved: false,
          },
        },
      },
    ]);
    await expect(api.readDraftPortion(VENUE, JOB, JOB)).resolves.toMatchObject({
      status: 'processing',
      approved: false,
      reviewToken: undefined,
    });
  });
  it('carries the allowlisted failure reason of a hard generation failure', async () => {
    const { api } = client([
      {
        status: 503,
        body: { error: 'portion_processing_unavailable', failureReason: 'angle_budget_exhausted' },
      },
      {
        status: 503,
        body: { error: 'portion_processing_unavailable', failureReason: 'PRIVATE detail' },
      },
      { status: 503, body: { error: 'portion_processing_unavailable' } },
    ]);
    await expect(api.generateDraftPortion(VENUE, JOB, JOB)).rejects.toMatchObject({
      status: 503,
      failureReason: 'angle_budget_exhausted',
    });
    await expect(api.generateDraftPortion(VENUE, JOB, JOB)).rejects.toMatchObject({
      failureReason: 'processing_failed',
    });
    const unknown = await api.generateDraftPortion(VENUE, JOB, JOB).catch((error) => error);
    expect(unknown).toBeInstanceOf(OwnerMenuApiError);
    expect(unknown.failureReason).toBeUndefined();
  });

  it('parses acceptedAt from accepted_at or started_at alongside updatedAt', async () => {
    const { api } = client([
      {
        status: 200,
        body: {
          portionReview: {
            status: 'needs_review',
            dish_id: JOB,
            draft_revision_id: JOB,
            reviewToken: 'b'.repeat(64),
            accepted_at: '2026-12-17T09:05:00.000Z',
            updated_at: '2026-12-17T09:08:00.000Z',
            approved: false,
          },
        },
      },
      {
        status: 200,
        body: {
          portionReview: {
            status: 'processing',
            dish_id: JOB,
            draft_revision_id: JOB,
            started_at: '2026-12-17T09:10:00.000Z',
            reviewToken: null,
            approved: false,
          },
        },
      },
    ]);
    await expect(api.readDraftPortion(VENUE, JOB, JOB)).resolves.toMatchObject({
      status: 'needs_review',
      acceptedAt: '2026-12-17T09:05:00.000Z',
      updatedAt: '2026-12-17T09:08:00.000Z',
    });
    await expect(api.readDraftPortion(VENUE, JOB, JOB)).resolves.toMatchObject({
      status: 'processing',
      acceptedAt: '2026-12-17T09:10:00.000Z',
      updatedAt: '2026-12-17T09:10:00.000Z',
    });
  });

  it('forwards per-call abort, workspace abort, and shorter remaining timeout to readDraftPortion', async () => {
    vi.useFakeTimers();
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        if (init.signal?.aborted) {
          reject(new DOMException('aborted', 'AbortError'));
          return;
        }
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      })) as unknown as typeof fetch;

    // 1. Per-call abort cancels an in-flight readDraftPortion.
    const workspaceController = new AbortController();
    const api = createOwnerMenuClient({
      baseUrl: ['https:', '', 'peekaplate-api-staging.vxkong.workers.dev'].join('/'),
      getToken: () => 'staff-token',
      signal: workspaceController.signal,
      fetch: hanging,
      timeoutMs: 30_000,
    });
    const perCallController = new AbortController();
    const perCallRead = api
      .readDraftPortion(VENUE, JOB, JOB, false, { signal: perCallController.signal })
      .catch((error: unknown) => error);
    await Promise.resolve();
    perCallController.abort();
    await expect(perCallRead).resolves.toMatchObject({ code: 'aborted' });

    // 2. Shorter remaining timeout aborts before the client default timeout.
    const shortTimeoutRead = api
      .readDraftPortion(VENUE, JOB, JOB, false, { timeoutMs: 1_000 })
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(shortTimeoutRead).resolves.toMatchObject({ code: 'timeout', isRetryable: true });

    // 3. Workspace abort cancels an in-flight readDraftPortion even with a separate per-call signal.
    const otherCallController = new AbortController();
    const workspaceRead = api
      .readDraftPortion(VENUE, JOB, JOB, false, { signal: otherCallController.signal })
      .catch((error: unknown) => error);
    await Promise.resolve();
    workspaceController.abort();
    await expect(workspaceRead).resolves.toMatchObject({ code: 'aborted' });
    vi.useRealTimers();
  });

  it('starts the request deadline timer before async token retrieval and skips fetch if expired', async () => {
    vi.useFakeTimers();
    const fetchSpy = vi.fn<typeof fetch>();
    const api = createOwnerMenuClient({
      baseUrl: ['https:', '', 'peekaplate-api-staging.vxkong.workers.dev'].join('/'),
      getToken: () =>
        new Promise<string>((resolve) => {
          setTimeout(() => resolve('delayed-token'), 2_000);
        }),
      fetch: fetchSpy,
      timeoutMs: 30_000,
    });

    const pending = api
      .readDraftPortion(VENUE, JOB, JOB, false, { timeoutMs: 1_000 })
      .catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(1_000);
    await expect(pending).resolves.toMatchObject({ code: 'timeout', isRetryable: true });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Even after the delayed token resolves later, fetch is never invoked.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
