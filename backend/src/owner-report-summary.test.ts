import {
  OWNER_REPORT_PACIFIC_RANGE_VERSION,
  OWNER_REPORT_RANGE_VERSION,
  OWNER_REPORT_TIME_ZONE,
  OwnerDishReportSchema,
} from '@peekaplate/contracts/owner-report';
import type { Client } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { readOwnerReport } from './owner-report';

const venue = '00000000-0000-4000-8000-000000000123';
const now = new Date('2026-11-17T12:00:00Z');
const row = (period: string, overrides = {}) => ({
  period,
  menu_sessions: 20,
  dish_opens: 25,
  open_sessions: 15,
  timed_sessions: 10,
  average_active_seconds: 12,
  has_small_dish: false,
  has_small_timed_dish: false,
  ...overrides,
});
async function run(rows = [row('current'), row('baseline')], permission = 'owner') {
  const query = vi.fn(async (sql: string) => ({
    rows: sql.includes('staff_membership')
      ? [{ permission }]
      : sql.includes('owner_summary.v1')
        ? rows
        : [],
  }));
  const report = await readOwnerReport(
    { query } as unknown as Client,
    'actor',
    venue,
    now,
    'synthetic',
    { includeSummary: true, trafficClass: 'test' },
  );
  return { report: OwnerDishReportSchema.parse(report), query };
}
describe('owner report summary', () => {
  it('returns clipped UTC daily openings and hides the entire series and totals for a small bucket', async () => {
    const buckets = [
      {
        start_time: '2026-11-16T12:00:00.000Z',
        end_time: '2026-11-17T00:00:00.000Z',
        opens: 12,
        sessions: 10,
      },
      {
        start_time: '2026-11-17T00:00:00.000Z',
        end_time: '2026-11-17T12:00:00.000Z',
        opens: 13,
        sessions: 10,
      },
    ];
    const baseline = buckets.map((bucket) => ({
      ...bucket,
      start_time: new Date(Date.parse(bucket.start_time) - 86400000).toISOString(),
      end_time: new Date(Date.parse(bucket.end_time) - 86400000).toISOString(),
    }));
    const normal = await run([
      row('current', { daily_buckets: buckets }),
      row('baseline', { daily_buckets: baseline }),
    ]);
    expect(normal.report.summary?.daily_opens?.current.map((bucket) => bucket.opens)).toEqual([
      { value: 12, status: 'NORMAL' },
      { value: 13, status: 'NORMAL' },
    ]);
    expect(normal.report.summary?.daily_opens?.current[0]?.start_time).toBe(buckets[0]!.start_time);
    const protectedReport = await run([
      row('current', { daily_buckets: [buckets[0], { ...buckets[1], sessions: 9 }] }),
      row('baseline', { daily_buckets: baseline }),
    ]);
    expect(protectedReport.report.summary?.current.dish_opens).toEqual({
      value: null,
      status: 'SUPPRESSED',
    });
    expect(
      protectedReport.report.summary?.daily_opens?.current.every(
        (bucket) => bucket.opens.value === null && bucket.opens.status === 'SUPPRESSED',
      ),
    ).toBe(true);
  });
  it('adds exact current/baseline windows and observed aggregates, never unsupported zeros', async () => {
    const { report, query } = await run();
    expect(report.summary?.periods).toEqual({
      current: { start_time: '2026-11-16T12:00:00.000Z', end_time: '2026-11-17T12:00:00.000Z' },
      baseline: { start_time: '2026-11-15T12:00:00.000Z', end_time: '2026-11-16T12:00:00.000Z' },
    });
    expect(report.summary?.current).toEqual({
      menu_sessions: { value: 20, status: 'NORMAL' },
      dish_opens: { value: 25, status: 'NORMAL' },
      avg_interaction_time_seconds: { value: 12, status: 'NORMAL' },
      portion_previews_shown: { value: null, status: 'MISSING' },
      verified_orders: { value: null, status: 'MISSING' },
    });
    expect(report.report_metadata.freshness.is_stale).toBeNull();
    const sql = query.mock.calls.find(([sql]) => sql.includes('owner_summary.v1'))![0];
    expect(sql).toContain('owner_test_observation_v1');
    expect(sql).not.toContain('owner_observation_v1');
    expect(sql).toContain('COUNT(DISTINCT session_id)');
    expect(sql).toContain('GROUP BY period, session_id, dish_id, opening_id');
    expect(query.mock.calls.map(([sql]) => sql)).toContain(
      'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
    );
  });
  it('uses independent floors and preserves measured zero without inventing missing measurements', async () => {
    const { report } = await run([
      row('current', { average_active_seconds: 0 }),
      row('baseline', {
        menu_sessions: 9,
        open_sessions: 9,
        timed_sessions: 0,
        average_active_seconds: null,
      }),
    ]);
    expect(report.summary?.current.avg_interaction_time_seconds).toEqual({
      value: 0,
      status: 'VALID_ZERO',
    });
    expect(report.summary?.baseline.menu_sessions.status).toBe('SUPPRESSED');
    expect(report.summary?.baseline.dish_opens.status).toBe('SUPPRESSED');
    expect(report.summary?.baseline.avg_interaction_time_seconds).toEqual({
      value: null,
      status: 'NOT_MEASURABLE',
    });
  });
  it('complementarily suppresses aggregates containing protected dish subsets', async () => {
    const { report } = await run([
      row('current', { has_small_dish: true }),
      row('baseline', { has_small_timed_dish: true }),
    ]);
    for (const key of ['menu_sessions', 'dish_opens', 'avg_interaction_time_seconds'] as const) {
      expect(report.summary?.current[key]).toEqual({ value: null, status: 'SUPPRESSED' });
      expect(report.summary?.baseline[key]).toEqual({ value: null, status: 'SUPPRESSED' });
    }
  });
  it('bounds a production range and keeps eligible totals when a UTC day has one opening', async () => {
    const start = new Date('2026-11-10T00:00:00Z');
    const end = new Date('2026-11-12T12:00:00Z');
    const asOf = new Date('2026-11-17T12:00:00Z');
    const bucket = (start_time: string, end_time: string, sessions = 10, opens = 12) => ({
      start_time,
      end_time,
      opens,
      sessions,
    });
    const query = vi.fn(async (sql: string, _parameters?: unknown[]) => ({
      rows: sql.includes('staff_membership')
        ? [{ permission: 'owner' }]
        : sql.includes('owner_summary.v1')
          ? [
              row('current', {
                daily_buckets: [
                  bucket('2026-11-10T00:00:00Z', '2026-11-11T00:00:00Z'),
                  bucket('2026-11-11T00:00:00Z', '2026-11-12T00:00:00Z', 1, 1),
                  bucket('2026-11-12T00:00:00Z', '2026-11-12T12:00:00Z'),
                ],
              }),
              row('baseline', {
                daily_buckets: [
                  bucket('2026-11-07T12:00:00Z', '2026-11-08T00:00:00Z'),
                  bucket('2026-11-08T00:00:00Z', '2026-11-09T00:00:00Z'),
                  bucket('2026-11-09T00:00:00Z', '2026-11-10T00:00:00Z'),
                ],
              }),
            ]
          : [],
    }));
    const readTodayEvents = vi.fn(async () => []);
    const runRange = async (asOf: Date, productionDishDayStart?: Date) =>
      OwnerDishReportSchema.parse(
        await readOwnerReport({ query } as unknown as Client, 'actor', venue, asOf, 'production', {
          dateRange: { start, end, asOf },
          productionDishDayStart,
          productionPublications: {
            storage: { get: vi.fn(), put: vi.fn() },
            origin: 'https://api.peekaplate.app',
          },
          readTodayEvents,
        }),
      );
    const report = await runRange(asOf);
    expect(readTodayEvents).not.toHaveBeenCalled();
    expect(report.report_metadata.calculation_version).toBe(OWNER_REPORT_RANGE_VERSION);
    expect(report.report_metadata.freshness).toEqual({
      last_event_ingested_at: null,
      is_stale: null,
    });
    expect(report.summary?.periods).toEqual({
      current: { start_time: start.toISOString(), end_time: end.toISOString() },
      baseline: { start_time: '2026-11-07T12:00:00.000Z', end_time: start.toISOString() },
    });
    expect(report.summary?.current.menu_sessions).toEqual({ value: 20, status: 'NORMAL' });
    expect(report.summary?.current.dish_opens).toEqual({ value: 25, status: 'NORMAL' });
    expect(report.summary?.daily_opens?.current.map((entry) => entry.opens.value)).toEqual([
      12, 1, 12,
    ]);
    expect(report.summary?.daily_opens?.baseline.map((entry) => entry.opens.value)).toEqual([
      12, 12, 12,
    ]);
    expect(report.summary?.baseline.avg_interaction_time_seconds.status).toBe('MISSING');
    const afterCutover = await runRange(asOf, new Date('2026-11-07T08:00:00Z'));
    expect(afterCutover.summary?.current.avg_interaction_time_seconds.value).toBe(12);
    expect(afterCutover.summary?.baseline.avg_interaction_time_seconds.value).toBe(12);
    const spanningCutover = await runRange(asOf, new Date('2026-11-08T08:00:00Z'));
    expect(spanningCutover.summary?.baseline.avg_interaction_time_seconds.status).toBe('MISSING');
    expect(spanningCutover.summary?.current.avg_interaction_time_seconds.value).toBe(12);
    const [sql, parameters] = query.mock.calls.find(([sql]) => sql.includes('owner_summary.v1'))!;
    expect(sql).toContain("canonical.source_environment='production'");
    expect(parameters).toEqual([venue, start, end, new Date('2026-11-17T00:00:00Z'), '[]', '[]']);

    await runRange(new Date('2026-11-12T12:06:00Z'));
    expect(readTodayEvents).toHaveBeenCalledExactlyOnceWith(
      venue,
      new Date('2026-11-12T00:00:00Z'),
      end,
    );
  });
  it('keeps both venue windows and measures eligible dish activity only after the production cutover', async () => {
    const start = new Date('2026-11-10T00:00:00Z');
    const end = new Date('2026-11-11T00:00:00Z');
    const baselineStart = new Date('2026-11-09T00:00:00Z');
    const cutover = new Date('2026-11-10T12:00:00Z');
    const singleSession = (period: string, start: Date, end: Date) =>
      row(period, {
        menu_sessions: 1,
        dish_opens: 1,
        open_sessions: 1,
        timed_sessions: 1,
        has_small_dish: true,
        has_small_timed_dish: true,
        daily_buckets: [
          { start_time: start.toISOString(), end_time: end.toISOString(), opens: 1, sessions: 1 },
        ],
      });
    let exposedSessions = 1;
    const query = vi.fn(async (sql: string, _parameters?: unknown[]) => ({
      rows: sql.includes('staff_membership')
        ? [{ permission: 'owner' }]
        : sql.includes('owner_summary.v1')
          ? [singleSession('current', start, end), singleSession('baseline', baselineStart, start)]
          : sql.includes('filtered_observations AS')
            ? [
                {
                  dish_id: '00000000-0000-4000-8000-000000000321',
                  dish_name: 'Test Dish',
                  total_sessions: exposedSessions,
                  exposed_open_sessions: exposedSessions,
                  open_eligible_sessions: 1,
                  engaged_sessions: 1,
                  saved_sessions: 0,
                  timed_sessions: 1,
                  total_openings: 1,
                  timed_openings: 1,
                  average_active_seconds: 12,
                },
              ]
            : [],
    }));
    const runRange = async (productionDishLiveStart: Date) =>
      OwnerDishReportSchema.parse(
        await readOwnerReport({ query } as unknown as Client, 'actor', venue, now, 'production', {
          dateRange: { start, end, asOf: now },
          productionDishLiveStart,
          productionPublications: {
            storage: { get: vi.fn(), put: vi.fn() },
            origin: 'https://api.peekaplate.app',
          },
          readTodayEvents: vi.fn(async () => []),
        }),
      );
    const report = await runRange(cutover);
    expect(report.report_metadata.date_window).toEqual({
      start_time: cutover.toISOString(),
      end_time: end.toISOString(),
      duration_hours: 12,
    });
    expect(report.dishes[0]?.metrics).toEqual({
      active_sessions: { status: 'NORMAL', value: 1 },
      open_rate: { status: 'NORMAL', value: 1 },
      engagement_rate: { status: 'NORMAL', value: 1 },
      save_rate: { status: 'VALID_ZERO', value: 0 },
      avg_interaction_time_seconds: { status: 'NORMAL', value: 12 },
      timing_coverage: { status: 'NORMAL', value: 1 },
    });
    expect(report.summary?.periods).toEqual({
      current: { start_time: start.toISOString(), end_time: end.toISOString() },
      baseline: { start_time: baselineStart.toISOString(), end_time: start.toISOString() },
    });
    const missing = { value: null, status: 'MISSING' };
    for (const period of ['current', 'baseline'] as const) {
      expect(report.summary?.[period]).toEqual({
        menu_sessions: { status: 'NORMAL', value: 1 },
        dish_opens: { status: 'NORMAL', value: 1 },
        avg_interaction_time_seconds: missing,
        portion_previews_shown: missing,
        verified_orders: missing,
      });
      expect(report.summary?.daily_opens?.[period].map((bucket) => bucket.opens.value)).toEqual([
        1,
      ]);
    }
    expect(
      query.mock.calls.find(([sql]) => sql.includes('filtered_observations AS'))?.[1]?.slice(0, 3),
    ).toEqual([venue, cutover, end]);
    expect(
      query.mock.calls
        .find(([sql]) => sql.includes('SELECT DISTINCT obs.authorized_publication_id'))?.[1]
        ?.slice(0, 3),
    ).toEqual([venue, baselineStart, end]);
    exposedSessions = 0;
    const directOpen = await runRange(cutover);
    expect(directOpen.dishes[0]?.metrics).toMatchObject({
      active_sessions: { status: 'VALID_ZERO', value: 0 },
      open_rate: { status: 'NOT_MEASURABLE', value: null },
      avg_interaction_time_seconds: { status: 'NORMAL', value: 12 },
    });
    query.mockClear();
    const beforeCutover = await runRange(end);
    expect(beforeCutover.dishes).toEqual([]);
    expect(beforeCutover.report_metadata.report_status).toBe('EMPTY');
    expect(beforeCutover.summary?.current.dish_opens.value).toBe(1);
    expect(query.mock.calls.some(([sql]) => sql.includes('filtered_observations AS'))).toBe(false);
  });
  it('checks owner membership before summary access', async () => {
    await expect(run(undefined, 'viewer')).rejects.toMatchObject({ code: 'forbidden' });
  });
  it('does not turn ten menu visits without openings into a measured opening zero', async () => {
    const { report } = await run([
      row('current', {
        menu_sessions: 10,
        dish_opens: 0,
        open_sessions: 0,
        timed_sessions: 0,
        average_active_seconds: null,
      }),
      row('baseline'),
    ]);
    expect(report.summary?.current.menu_sessions).toEqual({ value: 10, status: 'NORMAL' });
    expect(report.summary?.current.dish_opens).toEqual({ value: null, status: 'NOT_MEASURABLE' });
    expect(report.summary?.current.avg_interaction_time_seconds).toEqual({
      value: null,
      status: 'NOT_MEASURABLE',
    });
  });
  it('rejects invalid period bindings and unsupported fabricated metrics', async () => {
    const { report } = await run();
    const invalid = structuredClone(report);
    invalid.summary!.periods.current.end_time = '2026-11-18T12:00:00.000Z';
    expect(OwnerDishReportSchema.safeParse(invalid).success).toBe(false);
    const unsupported = structuredClone(report);
    Object.assign(unsupported.summary!.current, {
      verified_orders: { value: 0, status: 'VALID_ZERO' },
    });
    expect(OwnerDishReportSchema.safeParse(unsupported).success).toBe(false);
    const small = structuredClone(report);
    small.summary!.current.menu_sessions = { value: 1, status: 'NORMAL' };
    expect(OwnerDishReportSchema.safeParse(small).success).toBe(false);
  });

  it('builds owner.sf-range.v1 with Pacific daily buckets and a 24h baseline for a 25h DST day', async () => {
    const start = new Date('2026-11-01T07:00:00.000Z');
    const end = new Date('2026-11-02T08:00:00.000Z');
    const asOf = new Date('2026-11-03T12:00:00.000Z');
    const expectedBaselineStart = '2026-10-31T07:00:00.000Z';
    const query = vi.fn(async (sql: string, _parameters?: unknown[]) => ({
      rows: sql.includes('staff_membership')
        ? [{ permission: 'owner' }]
        : sql.includes('owner_summary.v1')
          ? [
              row('current', {
                daily_buckets: [
                  {
                    start_time: start.toISOString(),
                    end_time: end.toISOString(),
                    opens: 9,
                    sessions: 5,
                  },
                ],
              }),
              row('baseline', {
                daily_buckets: [
                  {
                    start_time: expectedBaselineStart,
                    end_time: start.toISOString(),
                    opens: 6,
                    sessions: 4,
                  },
                ],
              }),
            ]
          : [],
    }));
    const report = OwnerDishReportSchema.parse(
      await readOwnerReport({ query } as unknown as Client, 'actor', venue, asOf, 'synthetic', {
        trafficClass: 'test',
        dateRange: { start, end, asOf, timeZone: OWNER_REPORT_TIME_ZONE },
      }),
    );
    expect(report.report_metadata.calculation_version).toBe(OWNER_REPORT_PACIFIC_RANGE_VERSION);
    expect(report.summary?.periods).toEqual({
      current: { start_time: start.toISOString(), end_time: end.toISOString() },
      baseline: { start_time: expectedBaselineStart, end_time: start.toISOString() },
    });
    const [summarySql, summaryParams] = query.mock.calls.find(([sql]) =>
      sql.includes('owner_summary.v1'),
    )!;
    expect(summarySql).toContain("AT TIME ZONE 'America/Los_Angeles'");
    expect((summaryParams ?? []).at(-1)).toEqual(new Date(expectedBaselineStart));
  });
});
