import {
  OWNER_REPORT_MAX_RANGE_DAYS,
  OWNER_REPORT_PACIFIC_RANGE_VERSION,
  OWNER_REPORT_RANGE_VERSION,
  OWNER_REPORT_TIME_ZONE,
  type OwnerReportRangeRequest,
} from '@peekaplate/contracts/owner-report';
import { describe, expect, it, vi } from 'vitest';
import { createApp, SYNTHETIC_REPORT_VENUE_ALLOWLIST } from './index';
import { OWNER_REPORT_RANGE_LIMIT_HEADER, resolveOwnerReportRange } from './owner-report-range';

const current = {
  start_time: '2026-11-01T00:00:00.000Z',
  end_time: '2026-11-08T00:00:00.000Z',
};
const baseline = {
  start_time: '2026-10-25T00:00:00.000Z',
  end_time: current.start_time,
};
const now = new Date('2026-11-29T20:31:00.000Z');
const venue = SYNTHETIC_REPORT_VENUE_ALLOWLIST[0];
const actor = '00000000-0000-4000-8000-000000000003';
const reportPath = `/api/v1/venues/${venue}/analytics/dishes?source=synthetic`;
const dates = new URLSearchParams(current).toString();
const origin = 'http://127.0.0.1:5174';
const enabled = {
  APP_ENV: 'local',
  SYNTHETIC_REPORT_VENUE_ID: venue,
  OWNER_REPORT_DATE_RANGES_ENABLED: 'true',
};
const missing = { status: 'MISSING', value: null };
const metrics = {
  menu_sessions: missing,
  dish_opens: missing,
  avg_interaction_time_seconds: missing,
  portion_previews_shown: missing,
  verified_orders: missing,
};
const buckets = (start: string) =>
  Array.from({ length: 7 }, (_, offset) => ({
    start_time: new Date(Date.parse(start) + offset * 86_400_000).toISOString(),
    end_time: new Date(Date.parse(start) + (offset + 1) * 86_400_000).toISOString(),
    opens: { status: 'NOT_MEASURABLE', value: null },
  }));
const report = {
  schema_version: 'owner_report.v1',
  source: 'synthetic',
  venue_id: venue,
  report_metadata: {
    calculation_version: OWNER_REPORT_RANGE_VERSION,
    date_window: { ...current, duration_hours: 168 },
    generated_at: current.end_time,
    coverage: { total_dishes_monitored: 0, measurable_dishes_count: 0 },
    freshness: { last_event_ingested_at: null, is_stale: null },
    report_status: 'EMPTY',
  },
  summary: {
    periods: { current, baseline },
    current: metrics,
    baseline: metrics,
    daily_opens: { current: buckets(current.start_time), baseline: buckets(baseline.start_time) },
  },
  dishes: [],
};

function harness(response = report) {
  const readOwnerReport = vi.fn().mockResolvedValue(response);
  const app = createApp({
    verify: vi.fn().mockResolvedValue(actor),
    execute: vi.fn(),
    now: () => now,
    readOwnerReport,
  });
  const get = (query: string, env = enabled) =>
    app.request(
      `${reportPath}&${query}`,
      { headers: { Authorization: 'Bearer test-token', Origin: origin } },
      env,
    );
  const csv = (query: string, env = enabled) =>
    app.request(
      `${reportPath.replace('dishes?', 'dishes/export?')}&${query}`,
      { headers: { Authorization: 'Bearer test-token', Origin: origin } },
      env,
    );
  return { get, readOwnerReport, csv };
}

describe('explicit owner date ranges', () => {
  it('uses the displayed range for owner CSVs and rejects invalid or disabled windows', async () => {
    const { csv, readOwnerReport } = harness();
    expect((await csv('history=all')).status).toBe(400);
    expect((await csv('start_time=bad')).status).toBe(400);
    expect(
      (await csv(dates, { ...enabled, OWNER_REPORT_DATE_RANGES_ENABLED: 'false' })).status,
    ).toBe(503);
    expect(readOwnerReport).not.toHaveBeenCalled();
    const exported = await csv(dates);
    expect(exported.status).toBe(200);
    expect(exported.headers.get('Content-Type')).toContain('text/csv');
    expect(readOwnerReport).toHaveBeenCalledWith(actor, venue, now, enabled, 'synthetic', current);
    expect((await harness({ ...report, venue_id: actor }).csv(dates)).status).toBe(503);
  });

  it('addresses the exact selected window and exposes the capability to the owner console', async () => {
    const { get, readOwnerReport } = harness();
    const response = await get(dates);
    expect(response.status).toBe(200);
    expect(response.headers.get(OWNER_REPORT_RANGE_LIMIT_HEADER)).toBe(
      String(OWNER_REPORT_MAX_RANGE_DAYS),
    );
    expect(response.headers.get('Access-Control-Expose-Headers')).toContain(
      OWNER_REPORT_RANGE_LIMIT_HEADER,
    );
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual(report);
    expect(readOwnerReport).toHaveBeenCalledWith(actor, venue, now, enabled, 'synthetic', current);
  });

  it.each([
    [dates, 'false', 503],
    ['start_time=2026-11-01T00:00:00.000Z', 'true', 400],
    [`${dates}&start_time=${current.start_time}`, 'true', 400],
    [
      new URLSearchParams({ ...current, start_time: '2026-01-01T00:00:00.000Z' }).toString(),
      'true',
      400,
    ],
    [
      new URLSearchParams({
        start_time: current.start_time,
        end_time: '2026-12-02T00:00:00.000Z',
      }).toString(),
      'true',
      400,
    ],
  ])(
    'rejects the unavailable or invalid query %s before reading',
    async (query, enabledFlag, code) => {
      const { get, readOwnerReport } = harness();
      const response = await get(query, {
        ...enabled,
        OWNER_REPORT_DATE_RANGES_ENABLED: enabledFlag,
      });
      expect(response.status).toBe(code);
      expect(response.headers.has(OWNER_REPORT_RANGE_LIMIT_HEADER)).toBe(false);
      expect(readOwnerReport).not.toHaveBeenCalled();
    },
  );

  it('rejects an otherwise valid response for a different period', async () => {
    const { get } = harness();
    const otherWindow = new URLSearchParams({ ...current, end_time: '2026-11-09T00:00:00.000Z' });
    expect((await get(otherWindow.toString())).status).toBe(503);
  });

  it('clips only unfinished dates to the latest fully settled cutoff', () => {
    const ongoing: OwnerReportRangeRequest = {
      start_time: '2026-11-29T00:00:00.000Z',
      end_time: '2026-11-30T00:00:00.000Z',
    };
    expect(resolveOwnerReportRange(ongoing, now)?.end.toISOString()).toBe(
      '2026-11-29T20:30:00.000Z',
    );
    expect(resolveOwnerReportRange(current, now)?.end.toISOString()).toBe(current.end_time);
    const midnight = new Date('2026-11-30T00:00:30.000Z');
    expect(resolveOwnerReportRange(ongoing, midnight)).toBeNull();
    expect(
      resolveOwnerReportRange(ongoing, new Date('2026-11-30T00:01:00.000Z'))?.end.toISOString(),
    ).toBe(ongoing.end_time);
  });

  it('serves and resolves Pacific ranges with time_zone=America/Los_Angeles across DST and Pacific midnight', async () => {
    const pacificCurrent = {
      start_time: '2026-11-01T07:00:00.000Z',
      end_time: '2026-11-02T08:00:00.000Z',
      time_zone: OWNER_REPORT_TIME_ZONE,
    } as const;
    const pacificWindow = {
      start_time: pacificCurrent.start_time,
      end_time: pacificCurrent.end_time,
    };
    const pacificBaseline = {
      start_time: '2026-10-31T07:00:00.000Z',
      end_time: pacificCurrent.start_time,
    };
    const pacificReport = {
      ...report,
      report_metadata: {
        ...report.report_metadata,
        calculation_version: OWNER_REPORT_PACIFIC_RANGE_VERSION,
        generated_at: pacificCurrent.end_time,
        date_window: { ...pacificWindow, duration_hours: 25 },
      },
      summary: {
        periods: { current: pacificWindow, baseline: pacificBaseline },
        current: metrics,
        baseline: metrics,
        daily_opens: {
          current: [{ ...pacificWindow, opens: { status: 'NOT_MEASURABLE', value: null } }],
          baseline: [{ ...pacificBaseline, opens: { status: 'NOT_MEASURABLE', value: null } }],
        },
      },
    };
    const { get, readOwnerReport } = harness(pacificReport);
    const response = await get(new URLSearchParams(pacificCurrent).toString());
    expect(response.status).toBe(200);
    expect(readOwnerReport).toHaveBeenCalledWith(
      actor,
      venue,
      now,
      enabled,
      'synthetic',
      pacificCurrent,
    );

    // Rejects an owner.utc-range.v1 response when time_zone=America/Los_Angeles was requested.
    const mismatched = harness(report);
    expect((await mismatched.get(new URLSearchParams(pacificCurrent).toString())).status).toBe(503);

    // Pacific ongoing day clips at settled cutoff and respects Pacific midnight (08:00Z in PST).
    const pacificOngoing: OwnerReportRangeRequest = {
      start_time: '2026-11-30T08:00:00.000Z',
      end_time: '2026-12-01T08:00:00.000Z',
      time_zone: OWNER_REPORT_TIME_ZONE,
    };
    // At 2026-12-01T00:01:00Z (16:01 PST Nov 30), Nov 30 is still ongoing in Pacific.
    expect(
      resolveOwnerReportRange(
        pacificOngoing,
        new Date('2026-12-01T00:01:00.000Z'),
      )?.end.toISOString(),
    ).toBe('2026-12-01T00:00:00.000Z');
    // At 2026-12-01T08:00:30Z (00:00:30 PST Dec 1), the midnight cutoff has not settled yet.
    expect(
      resolveOwnerReportRange(pacificOngoing, new Date('2026-12-01T08:00:30.000Z')),
    ).toBeNull();
    // At 2026-12-01T08:01:00Z (00:01:00 PST Dec 1), Nov 30 has settled.
    expect(
      resolveOwnerReportRange(
        pacificOngoing,
        new Date('2026-12-01T08:01:00.000Z'),
      )?.end.toISOString(),
    ).toBe(pacificOngoing.end_time);
  });
});
