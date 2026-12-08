import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Bindings } from './index';
import { generateArtworkCandidates } from './ingredient-artwork-autogen';

// Published labels come from the venue's published snapshots; the scheduler test only needs the set.
const published = vi.hoisted(() => ({ labels: new Set<string>(), error: null as Error | null }));
vi.mock('./owner-prepare', () => ({
  publishedIngredientLabels: async () => {
    if (published.error) throw published.error;
    return published.labels;
  },
}));

const venue = '11111111-1111-4111-8111-111111111111';
const otherVenue = '22222222-2222-4222-8222-222222222222';
const missing = '44444444-4444-4444-8444-444444444444';
const corrupt = '55555555-5555-4555-8555-555555555555';
const unreadable = '66666666-6666-4666-8666-666666666666';
const reservation = '33333333-3333-4333-8333-333333333333';
const SECRET = 'synthetic-extraction-secret';

type Candidate = { id: string; label: string; expected_version: number; status: string };

// Mirrors the scheduler's queries: queued venues, the oldest needs_review candidate not yet skipped
// this run, the candidate failure update, and claimCandidate for the generation that follows.
function database(venues: string[], candidates: Candidate[]) {
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('ingredient_artwork_queued_venues'))
      return { rows: venues.map((id) => ({ venue: id })) };
    if (sql.includes("g.status='needs_review'") && sql.startsWith('SELECT')) {
      const [tenant, , skipped] = params as [string, string[], string[]];
      const row = candidates.find(
        (c) => tenant === venue && c.status === 'needs_review' && !skipped.includes(c.id),
      );
      return { rows: row ? [row] : [] };
    }
    if (sql.includes('UPDATE') && sql.includes("status='needs_review'")) {
      const row = candidates.find((c) => c.id === params[1]);
      if (row) row.status = 'failed';
      return { rows: [] };
    }
    if (sql.includes('ingredient_artwork_attempts_today')) return { rows: [{ count: 0 }] };
    if (sql.includes('per_job')) return { rows: [{ per_job: 0, per_day: 0 }] };
    if (sql.includes('app_private.dish_drafts')) return { rows: [{ ingredients: ['rice'] }] };
    if (sql.includes('INSERT INTO app_private.ingredient_artwork_generation'))
      return {
        rows: [{ id: reservation, label: 'rice', status: 'generating', expected_version: 0 }],
      };
    return { rows: [] };
  });
  return { query };
}

const object = (text: string) => ({
  size: text.length,
  arrayBuffer: async () => new TextEncoder().encode(text).buffer as ArrayBuffer,
});

function environment(get: (key: string) => Promise<unknown>) {
  const bucket = { get: vi.fn(get), put: vi.fn() };
  const env = {
    INGREDIENT_ARTWORK_ENABLED: 'true',
    INGREDIENT_ARTWORK_AUTOGEN: 'true',
    EXTRACTION_SERVICE_URL: 'https://extraction.example.invalid',
    EXTRACTION_SERVICE_SECRET: SECRET,
    INGREDIENT_ARTWORK_BUCKET: bucket,
    INGESTION_REPORTS_BUCKET: bucket,
  } as unknown as Bindings;
  return { env, bucket };
}

const logged = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);

describe('scheduled ingredient artwork: per-candidate failure isolation (ING-1)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    published.labels = new Set();
    published.error = null;
  });

  it('marks a candidate with a missing private object failed, logs venue and label, and still generates', async () => {
    published.labels = new Set(['salmon', 'rice']);
    const candidates = [
      { id: missing, label: 'salmon', expected_version: 0, status: 'needs_review' },
    ];
    const client = database([venue], candidates);
    const { env } = environment(async () => null);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => new Response('unavailable', { status: 502 }));

    const result = await generateArtworkCandidates({
      client: client as never,
      env,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(candidates[0]?.status).toBe('failed');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ attempted: 1, approved: 0 });
    expect(logged(errors)).toContainEqual({
      event: 'ingredient_artwork_candidate_skipped',
      venueId: venue,
      label: 'salmon',
      reservationId: missing,
      reason: 'invalid_candidate',
      markedFailed: true,
    });
    expect(logged(errors).map((line) => line.event)).not.toContain(
      'ingredient_artwork_autogen_venue_error',
    );
    expect(JSON.stringify(errors.mock.calls)).not.toContain(SECRET);
  });

  it('fails an undecodable candidate, skips an unreadable one for this run only, then generates', async () => {
    published.labels = new Set(['salmon', 'avocado', 'rice']);
    const candidates = [
      { id: corrupt, label: 'salmon', expected_version: 0, status: 'needs_review' },
      { id: unreadable, label: 'avocado', expected_version: 0, status: 'needs_review' },
    ];
    const client = database([venue], candidates);
    const { env, bucket } = environment(async (key) => {
      if (key.includes(corrupt)) return object('{not json');
      throw new Error(`R2 outage reading ${key} with ${SECRET}`);
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => new Response('unavailable', { status: 502 }));

    await generateArtworkCandidates({
      client: client as never,
      env,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(candidates.map((c) => c.status)).toEqual(['failed', 'needs_review']);
    expect(bucket.get).toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const skips = logged(errors).filter((l) => l.event === 'ingredient_artwork_candidate_skipped');
    expect(skips.slice(0, 2)).toEqual([
      expect.objectContaining({ label: 'salmon', reason: 'invalid_candidate', markedFailed: true }),
      expect.objectContaining({
        label: 'avocado',
        reason: 'unexpected_error',
        markedFailed: false,
      }),
    ]);
    // Neither the raw storage error, the object key nor the secret reaches the log.
    const text = JSON.stringify(errors.mock.calls);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('R2 outage');
    expect(text).not.toContain('candidates/');
  });

  it('bounds the candidates one venue may skip in a run and moves on to the next venue', async () => {
    published.labels = new Set(['rice', ...Array.from({ length: 8 }, (_, i) => `label ${i}`)]);
    const candidates = Array.from({ length: 8 }, (_, i) => ({
      id: `7777777${i}-7777-4777-8777-777777777777`,
      label: `label ${i}`,
      expected_version: 0,
      status: 'needs_review',
    }));
    const client = database([venue, otherVenue], candidates);
    const { env, bucket } = environment(async () => {
      throw new Error('unreadable');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => new Response('unavailable', { status: 502 }));

    const result = await generateArtworkCandidates({
      client: client as never,
      env,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    // 5 before generation and 5 after it for the first venue, never all 8 twice.
    expect(bucket.get.mock.calls.length).toBeLessThanOrEqual(10);
    expect(result.attempted).toBe(2);
    const rotated = client.query.mock.calls
      .filter(([sql]) => String(sql).includes('ingredient_artwork_queue SET requested_at'))
      .map(([, params]) => (params as string[])[0]);
    expect(rotated).toEqual([venue, otherVenue]);
  });

  it('logs the venue and a fixed reason code when a whole venue fails', async () => {
    published.error = new Error(`connect postgres://user:${SECRET}@db.example.invalid`);
    const client = database([venue], []);
    const { env } = environment(async () => null);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    await generateArtworkCandidates({ client: client as never, env, fetchImpl: vi.fn() });

    expect(logged(errors)).toEqual([
      {
        event: 'ingredient_artwork_autogen_venue_error',
        venueId: venue,
        reason: 'unexpected_error',
      },
    ]);
    expect(JSON.stringify(errors.mock.calls)).not.toContain(SECRET);
  });
});
