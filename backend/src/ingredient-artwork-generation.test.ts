import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Bindings } from './index';
import { lunaFallbackLabels } from './ingredient-artwork-autogen';
import { generateNextCandidate } from './ingredient-artwork-generation';

const venue = '11111111-1111-4111-8111-111111111111';
const reservationId = '33333333-3333-4333-8333-333333333333';

it('only enables the Luna scheduler for an explicit venue and up to two labels', () => {
  const labels = new Set(['maple syrup', 'coconut']);
  const scope = JSON.stringify({ venueId: venue, labels: ['maple syrup', 'pancakes'] });
  expect(lunaFallbackLabels(undefined, venue, labels).size).toBe(0);
  expect(lunaFallbackLabels('true', venue, labels).size).toBe(0);
  expect(lunaFallbackLabels(scope, reservationId, labels).size).toBe(0);
  expect(lunaFallbackLabels(scope, venue, labels)).toEqual(new Set(['maple syrup']));
  const tooBroad = JSON.stringify({
    venueId: venue,
    labels: ['maple syrup', 'pancakes', 'coconut'],
  });
  expect(lunaFallbackLabels(tooBroad, venue, labels).size).toBe(0);
});

// Mirrors the queries claimCandidate runs. Only the reservation insert returns a row.
function database() {
  const query = vi.fn(async (sql: string, _params?: unknown[]) => {
    if (sql.includes('ingredient_artwork_attempts_today')) return { rows: [{ count: 0 }] };
    if (sql.includes('per_job')) return { rows: [{ per_job: 0, per_day: 0 }] };
    if (sql.includes('SELECT g.id,g.label,g.status,g.expected_version,g.job_id'))
      return {
        rows: [
          {
            id: reservationId,
            label: 'cheese',
            status: 'failed',
            expected_version: 0,
            job_id: null,
          },
        ],
      };
    if (sql.includes('app_private.dish_drafts'))
      return { rows: [{ ingredients: ['cheese', 'rice'] }] };
    if (sql.includes('INSERT INTO app_private.ingredient_artwork_generation'))
      return {
        rows: [{ id: reservationId, label: 'cheese', status: 'generating', expected_version: 0 }],
      };
    return { rows: [] };
  });
  return { query };
}

function environment() {
  const bucket = { get: vi.fn(), put: vi.fn() };
  const env = {
    EXTRACTION_SERVICE_URL: 'https://extraction.example.invalid',
    EXTRACTION_SERVICE_SECRET: 'synthetic-secret',
    INGREDIENT_ARTWORK_BUCKET: bucket,
  } as unknown as Bindings;
  return { env, bucket };
}

type Logged = { stage: string; reason: string; httpStatus?: number };

describe('generateNextCandidate provider failure', () => {
  afterEach(() => vi.restoreAllMocks());

  const failures: Array<[string, () => Promise<Response>, Logged, boolean?]> = [
    [
      'a definite 502 from the extraction service',
      async () =>
        new Response('unavailable', {
          status: 502,
          headers: { 'X-Peekaplate-Artwork-Failure': 'reported' },
        }),
      { stage: 'request', reason: 'generation_failed', httpStatus: 502 },
      true,
    ],
    [
      'an unclassified gateway 502',
      async () => new Response('unavailable', { status: 502 }),
      { stage: 'request', reason: 'generation_failed', httpStatus: 502 },
    ],
    [
      'an HTTP error from the extraction service',
      async () => new Response('boom', { status: 500 }),
      { stage: 'request', reason: 'generation_failed', httpStatus: 500 },
    ],
    [
      'a network failure',
      async () => {
        throw new Error('connection reset');
      },
      { stage: 'request', reason: 'unexpected_error' },
    ],
    [
      'a candidate for a different label',
      async () =>
        new Response(JSON.stringify({ label: 'onion', status: 'needs_review' }), { status: 200 }),
      { stage: 'validate', reason: 'wrong_candidate', httpStatus: 200 },
    ],
  ];

  it.each(failures)(
    'marks the reservation failed, logs a safe reason and stores nothing after %s',
    async (_name, respond, expected, eligible) => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const db = database();
      const { env, bucket } = environment();
      const fetcher = vi.fn(respond);

      // The attempt still counts as processed so the caller moves on to the next label.
      await expect(
        generateNextCandidate(db as never, null, venue, null, env, fetcher as never),
      ).resolves.toBe(true);

      // One paid request in this invocation.
      expect(fetcher).toHaveBeenCalledTimes(1);
      const [endpoint, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
      expect(endpoint.href).toBe('https://extraction.example.invalid/v1/ingredient-icons/generate');
      expect(JSON.parse(String(init.body))).toEqual({ label: 'cheese' });

      // No candidate object is written.
      expect(bucket.put).not.toHaveBeenCalled();

      // The cause is logged once as a fixed reason code, with no label, secret or provider text.
      expect(log).toHaveBeenCalledTimes(1);
      const logged = String(log.mock.calls[0]?.[0]);
      expect(JSON.parse(logged)).toEqual({
        event: 'ingredient_artwork_generation_failed',
        reservationId,
        ...expected,
      });
      for (const sensitive of ['synthetic-secret', 'cheese', 'boom', 'connection reset'])
        expect(logged).not.toContain(sensitive);

      // The reservation ends as failed, never needs_review.
      const updates = db.query.mock.calls.filter(([sql]) =>
        sql.includes('UPDATE app_private.ingredient_artwork_generation'),
      );
      expect(updates).toHaveLength(1);
      expect(updates[0]?.[0]).toContain("status='failed'");
      expect(updates[0]?.[1]).toEqual([venue, reservationId, eligible ?? false]);
      expect(db.query.mock.calls.some(([sql]) => sql.includes("status='needs_review'"))).toBe(
        false,
      );

      // The failure update is committed, so the attempt stays recorded against the budget.
      expect(db.query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
    },
  );

  it('logs bounded OpenAI details and records a failed Luna claim without publishing', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = database();
    const { env, bucket } = environment();
    env.OWNER_AI_OPENAI_API_KEY = 'synthetic-luna-key';
    env.OWNER_AI_OPENAI_PROJECT_ID = 'proj_synthetic';
    const id = 'req_' + 'a'.repeat(32);
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json(
        { error: { code: 'credit_balance_exhausted', message: 'private upstream report' } },
        { status: 429, headers: { 'x-request-id': id } },
      ),
    );
    await expect(
      generateNextCandidate(db as never, null, venue, null, env, fetcher, new Set(['cheese'])),
    ).resolves.toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(bucket.put).not.toHaveBeenCalled();
    const diagnostic = String(log.mock.calls[0]?.[0]);
    expect(JSON.parse(diagnostic)).toEqual({
      event: 'ingredient_artwork_generation_failed',
      reservationId,
      stage: 'request',
      reason: 'openai_http_error',
      httpStatus: 429,
      openaiErrorCode: 'credit_balance_exhausted',
      openaiRequestId: id,
    });
    expect(diagnostic).not.toContain('private upstream report');
    const failure = db.query.mock.calls.find(([sql]) =>
      sql.includes("SET status='failed', fallback_eligible"),
    );
    expect(failure?.[1]).toEqual([venue, reservationId, false]);
    expect(db.query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
  });
});
