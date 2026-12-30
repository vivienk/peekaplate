import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, URL } from 'node:url';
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

import { type AngleEnv, angleRoute, PortionAngleGenerator } from './portion-angle-provider';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5WQAAAAASUVORK5CYII=',
  'base64',
);
const output = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6lS8AAAAASUVORK5CYII=',
  'base64',
);
const pngHash = createHash('sha256').update(png).digest('hex');
const token = 'synthetic-angle-token-'.repeat(4);
afterEach(() => vi.unstubAllGlobals());
function setup(limit = '20') {
  const db = new DatabaseSync(':memory:');
  const objects = new Map<string, { body: Buffer; httpMetadata: { contentType: string } }>();
  const storage = {
    sql: {
      exec: (query: string, ...bindings: (string | number)[]) => ({
        toArray: () => db.prepare(query).all(...bindings),
      }),
    },
    transactionSync: <T>(fn: () => T) => {
      db.exec('BEGIN');
      try {
        const value = fn();
        db.exec('COMMIT');
        return value;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    setAlarm: vi.fn(async () => {}),
    getAlarm: vi.fn(async () => null),
  };
  // Execute non-select SQL immediately, just like DurableObject SQL cursors.
  storage.sql.exec = (query, ...bindings) => {
    const rows = db.prepare(query).all(...bindings);
    return { toArray: () => rows };
  };
  const bucket = {
    get: vi.fn(async (key: string) => objects.get(key) ?? null),
    put: vi.fn(
      async (key: string, body: Buffer, options: { httpMetadata: { contentType: string } }) => {
        objects.set(key, { body, ...options });
      },
    ),
    delete: vi.fn(async (key: string) => {
      objects.delete(key);
    }),
  };
  const env = {
    OPENROUTER_API_KEY: 'synthetic-provider-key',
    PORTION_ANGLE_SERVICE_TOKEN: token,
    PORTION_ANGLE_DAILY_LIMIT: limit,
    ANGLE_CACHE_BUCKET: bucket,
  } as unknown as AngleEnv;
  const makeActor = () =>
    new PortionAngleGenerator({ storage } as unknown as DurableObjectState, env);
  let actor = makeActor();
  env.ANGLE_GENERATOR = { getByName: () => actor };
  const provider = vi.fn(async () =>
    Response.json({ data: [{ b64_json: output.toString('base64'), media_type: 'image/png' }] }),
  );
  vi.stubGlobal('fetch', provider);
  const request = (id = 'a', bytes = png, auth = token, prefix = '') =>
    new Request('https://host.invalid/v1/portion-angles', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth}`,
        'Idempotency-Key': prefix + id.repeat(64),
        'Content-Type': 'application/octet-stream',
      },
      body: bytes,
    });
  return {
    env,
    request,
    provider,
    bucket,
    storage,
    db,
    restart: () => {
      actor = makeActor();
    },
    actor,
  };
}
describe('private angle generation', () => {
  it('reconciles a lost cache acknowledgement without paying for a second reference', async () => {
    const s = setup();
    const put = s.bucket.put.getMockImplementation()!;
    s.bucket.put.mockImplementationOnce(async (...args) => {
      await put(...args);
      throw new Error('acknowledgement lost');
    });
    const first = await angleRoute(s.request(), s.env);
    expect(first.status).toBe(200);
    expect(Buffer.from(await first.arrayBuffer())).toEqual(output);
    s.restart();
    const replay = await angleRoute(s.request(), s.env);
    expect(Buffer.from(await replay.arrayBuffer())).toEqual(output);
    expect(s.provider).toHaveBeenCalledTimes(1);
  });

  it('keeps an ambiguous image write locked when readback does not match', async () => {
    const s = setup();
    s.bucket.put.mockRejectedValueOnce(new Error('cache write unavailable'));
    s.bucket.get.mockResolvedValue({ body: png, httpMetadata: { contentType: 'image/png' } });
    expect((await angleRoute(s.request(), s.env)).status).toBe(502);
    expect((await angleRoute(s.request(), s.env)).status).toBe(409);
    expect(s.provider).toHaveBeenCalledTimes(1);
  });
  it('authenticates before spending and sends the exact source with a fixed prompt', async () => {
    const s = setup();
    expect((await angleRoute(s.request('a', png, 'wrong'), s.env)).status).toBe(401);
    expect(s.provider).not.toHaveBeenCalled();
    expect(
      (await angleRoute(s.request('a', png, token, 'three-quarter-45-v3-wide:'), s.env)).status,
    ).toBe(200);
    const init = (s.provider.mock.calls[0] as unknown as [string, RequestInit])[1];
    const payload = JSON.parse(String(init.body));
    expect(init.redirect).toBe('manual');
    expect(payload.input_references[0].image_url.url).toBe(
      `data:image/png;base64,${png.toString('base64')}`,
    );
    expect(payload.n).toBe(1);
    expect(payload.resolution).toBe('512');
    expect(payload.prompt).toContain('45 degrees above the horizontal tabletop');
    expect(payload.prompt).toContain('do not merely rotate or tilt the original flat photo');
    expect(payload.aspect_ratio).toBe('4:3');
    expect(payload.prompt).toContain('75 percent of the image width');
    expect(payload.prompt).toContain('complete outer outline');
    expect(payload.prompt).toContain('Never draw a checkerboard');
    expect(payload.prompt).toContain('serving board');
  });
  it('keeps 35-degree and 45-degree receipts distinct under one spend budget', async () => {
    const s = setup('2');
    const elevated = s.request('a', png, token, 'three-quarter-45-v3-wide:');
    expect((await angleRoute(s.request('a', png, token, 'unknown:'), s.env)).status).toBe(400);
    expect(s.provider).not.toHaveBeenCalled();
    expect((await angleRoute(s.request(), s.env)).status).toBe(200);
    expect((await angleRoute(elevated, s.env)).status).toBe(200);
    const prompts = s.provider.mock.calls.map(
      (call) => JSON.parse(String((call as unknown as [string, RequestInit])[1].body)).prompt,
    );
    expect(prompts[0]).toContain('35 degrees above the horizontal tabletop');
    expect(prompts[1]).toContain('45 degrees above the horizontal tabletop');
    s.restart();
    const replay = await angleRoute(s.request('a', png, token, 'three-quarter-45-v3-wide:'), s.env);
    expect(Buffer.from(await replay.arrayBuffer())).toEqual(output);
    expect((await angleRoute(s.request('b'), s.env)).status).toBe(429);
    expect(s.provider).toHaveBeenCalledTimes(2);
  });
  it('replays cached bytes across restarts, rejects a changed source and reserves concurrent requests once', async () => {
    const s = setup();
    const responses = await Promise.all([
      angleRoute(s.request(), s.env),
      angleRoute(s.request(), s.env),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    s.restart();
    const replay = await angleRoute(s.request(), s.env);
    expect(Buffer.from(await replay.arrayBuffer())).toEqual(output);
    expect(
      (await angleRoute(s.request('a', Buffer.concat([png, Buffer.from('different')])), s.env))
        .status,
    ).toBe(409);
    expect(s.provider).toHaveBeenCalledTimes(1);
  });
  it('never retries an ambiguous failure and counts it toward the daily cap', async () => {
    const s = setup('1');
    s.provider.mockRejectedValueOnce(new Error('PRIVATE_PROVIDER_DETAIL'));
    const result = await angleRoute(s.request(), s.env);
    expect(result.status).toBe(502);
    expect(await result.text()).not.toContain('PRIVATE');
    s.restart();
    expect((await angleRoute(s.request(), s.env)).status).toBe(409);
    expect((await angleRoute(s.request('b'), s.env)).status).toBe(429);
    expect(s.provider).toHaveBeenCalledTimes(1);
  });
  it('rejects invalid input and unsafe responses without fetching result URLs', async () => {
    const s = setup();
    expect((await angleRoute(s.request('a', Buffer.from('not an image')), s.env)).status).toBe(415);
    expect(s.provider).not.toHaveBeenCalled();
    s.provider.mockResolvedValueOnce(
      Response.json({ data: [{ url: 'https://private.invalid/image' }] }),
    );
    expect((await angleRoute(s.request(), s.env)).status).toBe(502);
    expect(s.provider).toHaveBeenCalledTimes(1);
    expect(s.bucket.put).not.toHaveBeenCalled();
  });
  it('blocks an expired failed original during and after R2 cleanup', async () => {
    const s = setup('1');
    const id = 'a'.repeat(64);
    Object.assign(s.env, {
      PORTION_ANGLE_RECOVERY_REQUEST_ID: id,
      PORTION_ANGLE_RECOVERY_OVER_CAP_REQUEST_ID: id,
    });
    s.db.prepare("INSERT INTO attempts VALUES (?, ?, 'failed', ?, NULL)").run(id, pngHash, 1);
    let finish!: () => void;
    s.bucket.delete.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const cleanup = s.actor.alarm();
    try {
      expect((await angleRoute(s.request(), s.env)).status).toBe(409);
    } finally {
      finish();
      await cleanup;
    }
    expect((await angleRoute(s.request(), s.env)).status).toBe(409);
    expect(s.provider).not.toHaveBeenCalled();
    expect(s.db.prepare('SELECT * FROM attempt_recoveries').all()).toEqual([]);
    expect(s.db.prepare('SELECT * FROM daily_budget').all()).toEqual([]);
  });
  it('never extends an operator over-cap exception to an ordinary owner retry', async () => {
    const s = setup('1');
    s.provider.mockResolvedValueOnce(new Response('synthetic refusal', { status: 400 }));
    expect((await angleRoute(s.request(), s.env)).status).toBe(502);
    Object.assign(s.env, {
      PORTION_ANGLE_RECOVERY_REQUEST_ID: 'a'.repeat(64),
      PORTION_ANGLE_RECOVERY_OVER_CAP_REQUEST_ID: 'a'.repeat(64),
    });
    expect((await angleRoute(s.request(), s.env)).status).toBe(429);
    expect(s.db.prepare('SELECT * FROM attempt_recoveries').all()).toEqual([]);
    expect(s.provider).toHaveBeenCalledOnce();
  });
  it('requires an exact operator recovery scope and preserves both receipts across restarts', async () => {
    const s = setup();
    s.provider.mockRejectedValueOnce(new Error('ambiguous'));
    expect((await angleRoute(s.request(), s.env)).status).toBe(502);
    expect((await angleRoute(s.request(), s.env)).status).toBe(409);
    Object.assign(s.env, { PORTION_ANGLE_RECOVERY_REQUEST_ID: 'b'.repeat(64) });
    expect((await angleRoute(s.request(), s.env)).status).toBe(409);
    Object.assign(s.env, { PORTION_ANGLE_RECOVERY_REQUEST_ID: 'a'.repeat(64) });
    const results = await Promise.all([
      angleRoute(s.request(), s.env),
      angleRoute(s.request(), s.env),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(s.provider).toHaveBeenCalledTimes(2);
    expect(s.db.prepare('SELECT status FROM attempts WHERE id = ?').get('a'.repeat(64))).toEqual({
      status: 'failed',
    });
    // Original receipt expiry must not hide the newer recovery image.
    s.db.prepare('UPDATE attempts SET created_at = 0 WHERE id = ?').run('a'.repeat(64));
    await s.actor.alarm();
    Object.assign(s.env, { PORTION_ANGLE_RECOVERY_REQUEST_ID: undefined });
    s.restart();
    expect(Buffer.from(await (await angleRoute(s.request(), s.env)).arrayBuffer())).toEqual(output);
    expect(s.provider).toHaveBeenCalledTimes(2);
  });
  it('never recovers a source conflict, in-flight request, or successful request', async () => {
    const s = setup();
    Object.assign(s.env, { PORTION_ANGLE_RECOVERY_REQUEST_ID: 'a'.repeat(64) });
    s.db
      .prepare('INSERT INTO attempts VALUES (?, ?, ?, ?, NULL)')
      .run('a'.repeat(64), 'other', 'failed', Date.now());
    expect((await angleRoute(s.request(), s.env)).status).toBe(409);
    expect(s.provider).not.toHaveBeenCalled();
    s.db.prepare('DELETE FROM attempts').run();
    const results = await Promise.all([
      angleRoute(s.request(), s.env),
      angleRoute(s.request(), s.env),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await angleRoute(s.request(), s.env)).status).toBe(200);
    expect(s.provider).toHaveBeenCalledTimes(1);
  });
  it('counts recovery against the unchanged daily limit and never chains a second recovery', async () => {
    const s = setup('1');
    s.provider.mockRejectedValueOnce(new Error('ambiguous'));
    await angleRoute(s.request(), s.env);
    Object.assign(s.env, { PORTION_ANGLE_RECOVERY_REQUEST_ID: 'a'.repeat(64) });
    expect((await angleRoute(s.request(), s.env)).status).toBe(429);
    Object.assign(s.env, { PORTION_ANGLE_DAILY_LIMIT: '2' });
    s.provider.mockRejectedValueOnce(new Error('still unavailable'));
    expect((await angleRoute(s.request(), s.env)).status).toBe(502);
    s.restart();
    expect((await angleRoute(s.request(), s.env)).status).toBe(409);
    expect((await angleRoute(s.request('b'), s.env)).status).toBe(429);
    expect(s.provider).toHaveBeenCalledTimes(2);
  });
  it('requires a second exact scope for one explicitly approved over-cap recovery', async () => {
    const s = setup('1');
    s.provider.mockRejectedValueOnce(new Error('ambiguous'));
    await angleRoute(s.request(), s.env);
    Object.assign(s.env, {
      PORTION_ANGLE_RECOVERY_REQUEST_ID: 'a'.repeat(64),
      PORTION_ANGLE_RECOVERY_OVER_CAP_REQUEST_ID: 'b'.repeat(64),
    });
    expect((await angleRoute(s.request(), s.env)).status).toBe(429);
    Object.assign(s.env, { PORTION_ANGLE_RECOVERY_OVER_CAP_REQUEST_ID: 'a'.repeat(64) });
    const results = await Promise.all([
      angleRoute(s.request(), s.env),
      angleRoute(s.request(), s.env),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await angleRoute(s.request('b'), s.env)).status).toBe(429);
    expect(s.provider).toHaveBeenCalledTimes(2);
    expect(s.db.prepare('SELECT used FROM daily_budget').get()).toEqual({ used: 2 });
    Object.assign(s.env, {
      PORTION_ANGLE_RECOVERY_REQUEST_ID: undefined,
      PORTION_ANGLE_RECOVERY_OVER_CAP_REQUEST_ID: undefined,
    });
    s.restart();
    expect((await angleRoute(s.request(), s.env)).status).toBe(200);
    expect(s.provider).toHaveBeenCalledTimes(2);
  });
  it('retains safe provider failure diagnostics without retaining error bodies', async () => {
    const s = setup();
    s.provider.mockResolvedValueOnce(new Response('PRIVATE_PROVIDER_BODY', { status: 402 }));
    const response = await angleRoute(s.request(), s.env);
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('PRIVATE');
    const receipt = s.db
      .prepare('SELECT code, http_status FROM attempt_failures WHERE id = ?')
      .get('a'.repeat(64));
    expect(receipt).toEqual({ code: 'provider_credits', http_status: 402 });
  });
  it('locks a dropped 200 response body and never resubmits it on ordinary retry', async () => {
    const s = setup();
    s.provider.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(c) {
            c.error(new Error('disconnected after headers'));
          },
        }),
      ),
    );
    expect((await angleRoute(s.request(), s.env)).status).toBe(502);
    expect((await angleRoute(s.request(), s.env)).status).toBe(409);
    expect(s.provider).toHaveBeenCalledOnce();
    expect(s.db.prepare('SELECT status FROM attempts').get()).toEqual({ status: 'failed' });
  });
  it.each(['echo', 'truncated'])(
    'rejects %s image bytes before caching a generated reference',
    async (variant) => {
      const s = setup();
      const bytes = variant === 'echo' ? png : png.subarray(0, 16);
      s.provider.mockResolvedValueOnce(
        Response.json({ data: [{ b64_json: bytes.toString('base64'), media_type: 'image/png' }] }),
      );
      expect((await angleRoute(s.request(), s.env)).status).toBe(502);
      expect(s.bucket.put).not.toHaveBeenCalled();
      expect(s.db.prepare('SELECT status FROM attempts').get()).toEqual({ status: 'refused' });
      expect((await angleRoute(s.request(), s.env)).status).toBe(200);
    },
  );
  it('lets an owner retry a refused provider call and keeps the failure body private', async () => {
    const s = setup();
    s.provider.mockResolvedValueOnce(new Response('PRIVATE_PROVIDER_BODY', { status: 402 }));
    const failed = await angleRoute(s.request(), s.env);
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain('PRIVATE');
    expect(s.db.prepare('SELECT status FROM attempts').all()).toEqual([{ status: 'refused' }]);
    s.restart();
    const retried = await angleRoute(s.request(), s.env);
    expect(retried.status).toBe(200);
    expect(Buffer.from(await retried.arrayBuffer())).toEqual(output);
    expect(s.provider).toHaveBeenCalledTimes(2);
    expect(s.db.prepare('SELECT status FROM attempts').all()).toEqual([{ status: 'ready' }]);
    expect(s.db.prepare('SELECT used FROM daily_budget').get()).toEqual({ used: 1 });
    // A ready receipt replays for free.
    expect((await angleRoute(s.request(), s.env)).status).toBe(200);
    expect(s.provider).toHaveBeenCalledTimes(2);
  });
  it.each([
    [400, 'provider_rejected'],
    [401, 'provider_auth'],
    [402, 'provider_credits'],
    [403, 'provider_auth'],
    [422, 'provider_rejected'],
    [429, 'provider_rate_limit'],
  ])('marks provider %i response as refused and allows retry', async (status, code) => {
    const s = setup();
    s.provider.mockResolvedValueOnce(new Response('refused', { status }));
    expect((await angleRoute(s.request(), s.env)).status).toBe(502);
    expect(s.db.prepare('SELECT status FROM attempts').get()).toEqual({ status: 'refused' });
    expect(s.db.prepare('SELECT code, http_status FROM attempt_failures').get()).toEqual({
      code,
      http_status: status,
    });
    expect((await angleRoute(s.request(), s.env)).status).toBe(200);
    expect(s.provider).toHaveBeenCalledTimes(2);
  });
  it.each([301, 302, 303, 307, 308, 408, 500, 502, 503, 504, 524])(
    'marks provider %i response as failed and locks retries with 409',
    async (status) => {
      const s = setup();
      s.provider.mockResolvedValueOnce(new Response('ambiguous', { status }));
      expect((await angleRoute(s.request(), s.env)).status).toBe(502);
      expect(s.db.prepare('SELECT status FROM attempts').get()).toEqual({ status: 'failed' });
      expect(s.db.prepare('SELECT code, http_status FROM attempt_failures').get()).toEqual({
        code: 'provider_outcome_unknown',
        http_status: status,
      });
      const retry = await angleRoute(s.request(), s.env);
      expect(retry.status).toBe(409);
      expect(await retry.json()).toEqual({ error: 'angle_attempt_unavailable' });
      expect(s.provider).toHaveBeenCalledTimes(1);
    },
  );
  it.each([429, 408, 503])(
    'cancels the provider response body on non-2xx status %i',
    async (status) => {
      const s = setup();
      const cancel = vi.fn(async () => {});
      const stream = new ReadableStream({ cancel });
      s.provider.mockResolvedValueOnce(new Response(stream, { status }));
      expect((await angleRoute(s.request(), s.env)).status).toBe(502);
      expect(cancel).toHaveBeenCalledOnce();
    },
  );
  it('bounds owner retries per photo per UTC day and re-arms them the next day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-08T10:00:00Z'));
      const s = setup();
      s.provider.mockImplementation(async () => new Response('rate limited', { status: 429 }));
      const statuses = [];
      for (let attempt = 0; attempt < 4; attempt += 1)
        statuses.push((await angleRoute(s.request(), s.env)).status);
      expect(statuses).toEqual([502, 502, 502, 429]);
      expect(await (await angleRoute(s.request(), s.env)).json()).toEqual({
        error: 'angle_retry_limit',
      });
      expect(s.provider).toHaveBeenCalledTimes(3);
      vi.setSystemTime(new Date('2026-12-09T00:00:01Z'));
      expect((await angleRoute(s.request(), s.env)).status).toBe(502);
      expect(s.provider).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
  it('keeps uncertain, legacy and in-flight receipts locked so they are never paid twice', async () => {
    const s = setup();
    s.provider.mockRejectedValueOnce(new Error('timeout after send'));
    expect((await angleRoute(s.request(), s.env)).status).toBe(502);
    // A thrown fetch may have been paid for: it stays 'failed', never 'refused'.
    expect(s.db.prepare('SELECT status FROM attempts').all()).toEqual([{ status: 'failed' }]);
    expect((await angleRoute(s.request(), s.env)).status).toBe(409);
    // A failure written before the 'refused' status existed has no recorded outcome.
    s.db
      .prepare("INSERT INTO attempts VALUES (?, ?, 'failed', ?, NULL)")
      .run('b'.repeat(64), pngHash, Date.now());
    expect((await angleRoute(s.request('b'), s.env)).status).toBe(409);
    let release!: (value: Response) => void;
    s.provider.mockImplementationOnce(
      () => new Promise<Response>((resolve) => (release = resolve)),
    );
    const inFlight = angleRoute(s.request('c'), s.env);
    await vi.waitFor(() => expect(s.provider).toHaveBeenCalledTimes(2));
    expect((await angleRoute(s.request('c'), s.env)).status).toBe(409);
    release(
      Response.json({ data: [{ b64_json: output.toString('base64'), media_type: 'image/png' }] }),
    );
    expect((await inFlight).status).toBe(200);
    expect(s.provider).toHaveBeenCalledTimes(2);
  });
  it('reports the daily cap separately and does not spend budget on a refused retry', async () => {
    const s = setup('1');
    s.provider.mockResolvedValueOnce(new Response('bad request', { status: 400 }));
    expect((await angleRoute(s.request(), s.env)).status).toBe(502);
    const capped = await angleRoute(s.request(), s.env);
    expect(capped.status).toBe(429);
    expect(await capped.json()).toEqual({ error: 'angle_budget_exhausted' });
    expect(s.db.prepare('SELECT used FROM daily_budget').get()).toEqual({ used: 1 });
    expect(s.db.prepare('SELECT status FROM attempts').get()).toEqual({ status: 'refused' });
    expect(s.provider).toHaveBeenCalledTimes(1);
  });
  it('still replays a recovery image already recorded by the production gateway (PR #337 mapping)', async () => {
    const s = setup();
    const original = 'a'.repeat(64);
    const recovery = `${original}:recovery:1`;
    s.db.prepare("INSERT INTO attempts VALUES (?, ?, 'failed', ?, NULL)").run(original, pngHash, 1);
    s.db
      .prepare("INSERT INTO attempts VALUES (?, ?, 'ready', ?, 'image/png')")
      .run(recovery, pngHash, Date.now());
    s.db.prepare('INSERT INTO attempt_recoveries VALUES (?, ?)').run(original, recovery);
    await s.bucket.put(`portion-angle-references/${recovery}`, output, {
      httpMetadata: { contentType: 'image/png' },
    });
    const replay = await angleRoute(s.request(), s.env);
    expect(Buffer.from(await replay.arrayBuffer())).toEqual(output);
    expect(s.provider).not.toHaveBeenCalled();
  });
  it.each(['failed', 'submitting', 'expired'])(
    'does not unlock a %s receipt after retention',
    async (status) => {
      const s = setup();
      s.db
        .prepare('INSERT INTO attempts VALUES (?, ?, ?, ?, NULL)')
        .run('a'.repeat(64), pngHash, status, 1);
      await s.actor.alarm();
      expect((await angleRoute(s.request(), s.env)).status).toBe(409);
      expect(s.provider).not.toHaveBeenCalled();
    },
  );
  it.each(['refused', 'expired', 'expired_ready', null])(
    'never spends again on a mapped operator recovery (%s)',
    async (status) => {
      const s = setup();
      const key = 'a'.repeat(64);
      const recovery = key + ':recovery:1';
      s.db.prepare('INSERT INTO attempt_recoveries VALUES (?, ?)').run(key, recovery);
      if (status)
        s.db
          .prepare('INSERT INTO attempts VALUES (?, ?, ?, ?, NULL)')
          .run(recovery, pngHash, status, 1);
      expect((await angleRoute(s.request(), s.env)).status).toBe(409);
      expect(s.provider).not.toHaveBeenCalled();
      expect(s.db.prepare('SELECT * FROM daily_budget').all()).toEqual([]);
    },
  );
  it('expires private cached images and lets a later request regenerate the reference', async () => {
    const s = setup();
    expect((await angleRoute(s.request(), s.env)).status).toBe(200);
    s.db.exec('UPDATE attempts SET created_at = 0');
    await s.actor.alarm();
    expect(s.bucket.delete).toHaveBeenCalledTimes(1);
    expect(s.db.prepare('SELECT status FROM attempts').get()).toEqual({ status: 'expired_ready' });
    expect((await angleRoute(s.request(), s.env)).status).toBe(200);
    expect(s.provider).toHaveBeenCalledTimes(2);
  });
  it('waits for receipt cleanup before allowing another attempt after a refusal', async () => {
    const s = setup();
    s.provider.mockResolvedValueOnce(new Response('rate limited', { status: 429 }));
    expect((await angleRoute(s.request(), s.env)).status).toBe(502);
    s.db.exec('UPDATE attempts SET created_at = 0');
    let finishDelete!: () => void;
    s.bucket.delete.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishDelete = resolve)),
    );
    const cleanup = s.actor.alarm();
    expect((await angleRoute(s.request(), s.env)).status).toBe(409);
    expect(s.provider).toHaveBeenCalledTimes(1);
    finishDelete();
    await cleanup;
    expect(s.db.prepare('SELECT status FROM attempts').get()).toEqual({
      status: 'expired_refused',
    });
    expect((await angleRoute(s.request(), s.env)).status).toBe(200);
    expect(s.provider).toHaveBeenCalledTimes(2);
  });
  it.each([401, 402, 403, 429, 503])(
    'refunds daily_budget when provider returns %i while still returning 502 angle_unavailable',
    async (status) => {
      const s = setup();
      s.provider.mockResolvedValueOnce(new Response('provider failure', { status }));
      const res = await angleRoute(s.request(), s.env);
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: 'angle_unavailable' });
      expect(s.db.prepare('SELECT used FROM daily_budget').get()).toEqual({ used: 0 });
    },
  );
  it('keeps daily_budget at 1 on timeout, network error, and 200 with invalid image/body', async () => {
    const abort = setup();
    abort.provider.mockRejectedValueOnce(
      new DOMException('The operation was aborted', 'AbortError'),
    );
    expect((await angleRoute(abort.request(), abort.env)).status).toBe(502);
    expect(abort.db.prepare('SELECT used FROM daily_budget').get()).toEqual({ used: 1 });

    const network = setup();
    network.provider.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect((await angleRoute(network.request(), network.env)).status).toBe(502);
    expect(network.db.prepare('SELECT used FROM daily_budget').get()).toEqual({ used: 1 });

    const invalidBody = setup();
    invalidBody.provider.mockResolvedValueOnce(new Response('not-json', { status: 200 }));
    expect((await angleRoute(invalidBody.request(), invalidBody.env)).status).toBe(502);
    expect(invalidBody.db.prepare('SELECT used FROM daily_budget').get()).toEqual({ used: 1 });

    const invalidImage = setup();
    invalidImage.provider.mockResolvedValueOnce(
      Response.json({
        data: [
          { b64_json: Buffer.from('not-an-image').toString('base64'), media_type: 'image/png' },
        ],
      }),
    );
    expect((await angleRoute(invalidImage.request(), invalidImage.env)).status).toBe(502);
    expect(invalidImage.db.prepare('SELECT used FROM daily_budget').get()).toEqual({ used: 1 });
  });
  it('counts a successful call as 1 in daily_budget', async () => {
    const s = setup();
    expect((await angleRoute(s.request(), s.env)).status).toBe(200);
    expect(s.db.prepare('SELECT used FROM daily_budget').get()).toEqual({ used: 1 });
  });
});

describe('angle provider workerd integration', () => {
  it.each(['owner', 'operator'])(
    'persists a real SQL receipt, %s retry and R2 replay through authenticated requests',
    async (mode) => {
      const directory = await mkdtemp(join(tmpdir(), 'angle-workerd-'));
      const config = join(directory, 'wrangler.json');
      await writeFile(
        config,
        JSON.stringify({
          name: 'angle-test',
          compatibility_date: '2026-10-13',
          compatibility_flags: ['nodejs_compat'],
          vars: {
            PORTION_ANGLE_SERVICE_TOKEN: token,
            OPENROUTER_API_KEY: 'synthetic',
            PORTION_ANGLE_DAILY_LIMIT: '3',
            ...(mode === 'operator' ? { PORTION_ANGLE_RECOVERY_REQUEST_ID: 'a'.repeat(64) } : {}),
          },
          durable_objects: {
            bindings: [{ name: 'ANGLE_GENERATOR', class_name: 'PortionAngleGenerator' }],
          },
          migrations: [{ tag: 'v1', new_sqlite_classes: ['PortionAngleGenerator'] }],
          r2_buckets: [{ binding: 'ANGLE_CACHE_BUCKET', bucket_name: 'synthetic-cache' }],
        }),
      );
      const worker = await unstable_dev(
        fileURLToPath(new URL('./portion-angle-provider.workerd-harness.ts', import.meta.url)),
        {
          config,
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
        const call = (id: string, refusal?: string) =>
          worker.fetch('http://fixture.test/v1/portion-angles', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Idempotency-Key': id.repeat(64),
              ...(refusal ? { 'x-test-provider-refusal': refusal } : {}),
            },
            body: png,
          });
        expect((await call('a', mode === 'owner' ? '429' : '503')).status).toBe(502);
        // Both explicit recovery and normal retry must replay without a third call.
        const first = await call('a');
        expect(first.status).toBe(200);
        expect(Buffer.from(await first.arrayBuffer())).toEqual(output);
        expect((await call('a')).status).toBe(200);
        expect((await call('b', '503')).status).toBe(502);
        const locked = await call('b');
        expect(locked.status).toBe(409);
        expect(await locked.json()).toEqual({ error: 'angle_attempt_unavailable' });
        // 429 and 503 were refunded, so only 1 of 3 daily units is used ('a' success).
        expect((await call('c')).status).toBe(200);
        expect((await call('d')).status).toBe(200);
        // Daily cap of 3 is now exhausted (1 for 'a', 1 for 'c', 1 for 'd').
        expect((await call('e')).status).toBe(429);
      } finally {
        await worker.stop();
        await rm(directory, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
