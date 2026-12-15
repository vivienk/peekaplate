import {
  OWNER_REPORT_PACIFIC_RANGE_VERSION,
  OWNER_REPORT_TIME_ZONE,
} from '@peekaplate/contracts/owner-report';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { fetchOwnerReport, type ReportState, reportUrl } from './report-api';
import { ReportView, reportSourceFromEnv } from './report-data';
import { UNEEZA_REPORT } from './uneeza-report';

const API = 'https://api.example.test/';
const VENUE = UNEEZA_REPORT.venue_id;

function respond(status: number, body: unknown = {}) {
  return vi.fn(async (_url?: RequestInfo | URL) => new Response(JSON.stringify(body), { status }));
}

function request(fetch: ReturnType<typeof vi.fn>, overrides = {}) {
  return fetchOwnerReport({
    apiBase: API,
    venueId: VENUE,
    accessToken: 'owner-token',
    fetch: fetch as unknown as typeof globalThis.fetch,
    ...overrides,
  });
}

describe('fetchOwnerReport (S3-RES-03)', () => {
  it('keeps the server-issued reference with its validated report only', async () => {
    const fetch = vi.fn(async () =>
      Response.json(UNEEZA_REPORT, {
        headers: { 'X-Owner-Report-Ref': 'signed.report.reference' },
      }),
    );
    expect(await request(fetch)).toMatchObject({
      kind: 'ready',
      reference: 'signed.report.reference',
    });
    const wrong = vi.fn(async () =>
      Response.json(
        { ...UNEEZA_REPORT, venue_id: '00000000-0000-4000-8000-000000000123' },
        {
          headers: { 'X-Owner-Report-Ref': 'signed.report.reference' },
        },
      ),
    );
    expect(await request(wrong)).toEqual({ kind: 'invalid' });
  });
  it('asks for the synthetic report with the owner token and no cache', async () => {
    const fetch = respond(200, UNEEZA_REPORT);
    const state = await request(fetch);
    expect(state.kind).toBe('ready');
    expect(fetch).toHaveBeenCalledWith(
      `https://api.example.test/api/v1/venues/${VENUE}/analytics/dishes?source=synthetic`,
      expect.objectContaining({
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        headers: expect.objectContaining({ Authorization: 'Bearer owner-token' }),
      }),
    );
  });

  it('returns the report exactly as the API sent it', async () => {
    const state = await request(respond(200, UNEEZA_REPORT));
    if (state.kind !== 'ready') throw new Error(state.kind);
    expect(state.report).toEqual(UNEEZA_REPORT);
  });

  it('reads the date-range capability and rejects a default snapshot for an explicit query', async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL) =>
      Response.json(UNEEZA_REPORT, {
        headers: {
          'X-Owner-Report-Range-Max-Days': '180',
          'X-Owner-Report-Ref': 'signed.default.report.reference',
        },
      }),
    );
    expect(await request(fetch)).toMatchObject({ kind: 'ready', rangeMaxDays: 180 });
    const range = {
      start_time: '2026-11-20T00:00:00.000Z',
      end_time: '2026-11-22T00:00:00.000Z',
    };
    expect(await request(fetch, { range })).toEqual({ kind: 'invalid' });
    const url = new URL(String(fetch.mock.calls[1]?.[0]));
    expect(Object.fromEntries(url.searchParams)).toEqual({ source: 'synthetic', ...range });
  });

  it('sends time_zone for Pacific range requests and allows clipped 25-hour DST days', async () => {
    const range = {
      start_time: '2026-11-01T07:00:00.000Z',
      end_time: '2026-11-02T08:00:00.000Z',
      time_zone: OWNER_REPORT_TIME_ZONE,
    };
    const clippedEnd = '2026-11-01T07:10:00.000Z';
    const missing = { value: null, status: 'MISSING' as const };
    const counts = {
      menu_sessions: missing,
      dish_opens: missing,
      avg_interaction_time_seconds: missing,
      portion_previews_shown: missing,
      verified_orders: missing,
    };
    const pacificReport = {
      ...UNEEZA_REPORT,
      report_metadata: {
        ...UNEEZA_REPORT.report_metadata,
        calculation_version: OWNER_REPORT_PACIFIC_RANGE_VERSION,
        generated_at: clippedEnd,
        date_window: {
          start_time: range.start_time,
          end_time: clippedEnd,
          duration_hours: 0,
        },
        freshness: { last_event_ingested_at: null, is_stale: null },
      },
      summary: {
        periods: {
          current: { start_time: range.start_time, end_time: clippedEnd },
          baseline: { start_time: '2026-11-01T06:50:00.000Z', end_time: range.start_time },
        },
        current: counts,
        baseline: counts,
        daily_opens: {
          current: [{ start_time: range.start_time, end_time: clippedEnd, opens: missing }],
          baseline: [
            { start_time: '2026-11-01T06:50:00.000Z', end_time: range.start_time, opens: missing },
          ],
        },
      },
    };
    const fetch = respond(200, pacificReport);
    expect(await request(fetch, { range })).toMatchObject({ kind: 'ready' });
    const url = new URL(String(fetch.mock.calls[0]?.[0]));
    expect(Object.fromEntries(url.searchParams)).toEqual({
      source: 'synthetic',
      start_time: range.start_time,
      end_time: range.end_time,
      time_zone: OWNER_REPORT_TIME_ZONE,
    });

    // Rejects a UTC-range response when a Pacific range was requested.
    expect(
      await request(
        respond(200, {
          ...pacificReport,
          report_metadata: {
            ...pacificReport.report_metadata,
            calculation_version: 'owner.utc-range.v1',
          },
        }),
        { range },
      ),
    ).toEqual({ kind: 'invalid' });
  });

  it('limits the production console to live data for the signed-in restaurant', async () => {
    const apiBase = 'https://api.peekaplate.app/';
    const report = { ...UNEEZA_REPORT, source: 'production' };
    const fetch = respond(200, report);
    expect(await request(fetch, { apiBase })).toMatchObject({ kind: 'ready', report });
    expect(fetch).toHaveBeenCalledWith(
      `https://api.peekaplate.app/api/v1/venues/${VENUE}/analytics/dishes?source=production&displayActions=true&summaryMetrics=true`,
      expect.objectContaining({ cache: 'no-store' }),
    );
    expect(await request(respond(200, UNEEZA_REPORT), { apiBase })).toEqual({ kind: 'invalid' });
    expect(await request(respond(200, report))).toEqual({ kind: 'invalid' });
  });

  it('does not call the API without a sign-in or with a malformed restaurant id', async () => {
    const fetch = respond(200, UNEEZA_REPORT);
    expect(await request(fetch, { accessToken: null })).toEqual({ kind: 'signed_out' });
    expect(await request(fetch, { venueId: '../team' })).toEqual({ kind: 'invalid' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'signed_out'],
    [403, 'denied'],
    [503, 'unavailable'],
    [500, 'error'],
    [404, 'error'],
  ])('maps HTTP %i to %s, never to a report', async (status, kind) => {
    expect(await request(respond(status, UNEEZA_REPORT))).toEqual({ kind });
  });

  it('treats a network failure as an error with retry, not as data', async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await request(fetch)).toEqual({ kind: 'error' });
  });

  it('rejects a body that is not JSON or not a valid owner report', async () => {
    const notJson = vi.fn(async () => new Response('<html>', { status: 200 }));
    expect(await request(notJson)).toEqual({ kind: 'invalid' });

    // A suppressed cell that carries a number must never be shown.
    const leaky = structuredClone(UNEEZA_REPORT) as unknown as {
      dishes: { metrics: { open_rate: { value: number | null; status: string } } }[];
    };
    const bowl = leaky.dishes[0];
    if (!bowl) throw new Error('fixture has no dishes');
    bowl.metrics.open_rate = { value: 0.2, status: 'SUPPRESSED' };
    expect(await request(respond(200, leaky))).toEqual({ kind: 'invalid' });

    // Cohort counts are internal and must not reach owners.
    const withCohort = structuredClone(UNEEZA_REPORT) as unknown as {
      dishes: { metrics: { open_rate: Record<string, unknown> } }[];
    };
    const soup = withCohort.dishes[1];
    if (!soup) throw new Error('fixture has no second dish');
    soup.metrics.open_rate.eligible_sessions = 300;
    expect(await request(respond(200, withCohort))).toEqual({ kind: 'invalid' });
  });

  it('never shows a report for another restaurant', async () => {
    const other = { ...UNEEZA_REPORT, venue_id: '00000000-0000-4000-8000-000000000123' };
    expect(await request(respond(200, other))).toEqual({ kind: 'invalid' });
  });

  it('builds the URL from a base with or without a trailing slash', () => {
    expect(reportUrl('https://a.test', VENUE)).toBe(reportUrl('https://a.test//', VENUE));
  });
});

describe('Report data page states', () => {
  const html = (state: ReportState, saved = false) =>
    renderToStaticMarkup(<ReportView state={state} saved={saved} onRetry={() => {}} />);

  it('uses the saved copy only when the API settings are missing', () => {
    expect(reportSourceFromEnv({}).mode).toBe('saved');
    expect(reportSourceFromEnv({ VITE_PUBLIC_API_URL: API }).mode).toBe('saved');
    expect(
      reportSourceFromEnv({ VITE_PUBLIC_API_URL: API, VITE_OWNER_REPORT_VENUE_ID: VENUE }).mode,
    ).toBe('live');
  });

  it('labels the saved copy and synthetic live data', async () => {
    const state = await request(respond(200, UNEEZA_REPORT));
    expect(html(state, true)).toContain('Saved copy of a report');
    expect(html(state)).toContain('Synthetic test data from the report API');
    expect(html(state)).not.toContain('Saved copy');
  });

  it('shows the API statuses as labels, not numbers', async () => {
    const page = html(await request(respond(200, UNEEZA_REPORT)));
    expect(page).toContain('Not measurable');
    // Bowl: open rate is a measured zero.
    expect(page).toContain('0%');
  });

  it.each([
    ['loading', 'Loading report'],
    ['signed_out', 'Sign in to see'],
    ['denied', 'have access'],
    ['unavailable', 'aren’t available'],
    ['invalid', 'verify this report'],
    ['error', 'try again'],
  ] as const)('shows %s without any report values', (kind, text) => {
    const page = html({ kind } as ReportState);
    expect(page).toContain(text);
    expect(page).not.toMatch(/<table/);
    expect(page).not.toContain('%');
    expect(page.includes('Try again')).toBe(kind === 'error');
  });
});
