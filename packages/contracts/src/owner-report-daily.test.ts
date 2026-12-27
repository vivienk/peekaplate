import { expect, it } from 'vitest';
import {
  OWNER_REPORT_MAX_RANGE_DAYS,
  OWNER_REPORT_TIME_ZONE,
  OwnerReportPacificRangeSummarySchema,
  OwnerReportRangeRequestSchema,
  OwnerReportRangeSummarySchema,
  OwnerReportSummarySchema,
  ownerReportDayMidnight,
  ownerReportMidnight,
} from './owner-report';

const missing = { value: null, status: 'MISSING' };
const metrics = {
  menu_sessions: { ...missing },
  dish_opens: { ...missing },
  avg_interaction_time_seconds: { ...missing },
  portion_previews_shown: { ...missing },
  verified_orders: { ...missing },
};
const bucket = (start: string, end: string) => ({
  start_time: start,
  end_time: end,
  opens: { ...missing },
});
const summary = () => ({
  periods: {
    current: { start_time: '2026-11-16T12:00:00Z', end_time: '2026-11-17T12:00:00Z' },
    baseline: { start_time: '2026-11-15T12:00:00Z', end_time: '2026-11-16T12:00:00Z' },
  },
  current: structuredClone(metrics),
  baseline: structuredClone(metrics),
  daily_opens: {
    current: [
      bucket('2026-11-16T12:00:00Z', '2026-11-17T00:00:00Z'),
      bucket('2026-11-17T00:00:00Z', '2026-11-17T12:00:00Z'),
    ],
    baseline: [
      bucket('2026-11-15T12:00:00Z', '2026-11-16T00:00:00Z'),
      bucket('2026-11-16T00:00:00Z', '2026-11-16T12:00:00Z'),
    ],
  },
});
it('accepts only complete clipped UTC buckets without exposing cohort counts', () => {
  expect(OwnerReportSummarySchema.safeParse(summary()).success).toBe(true);
  const shifted = summary();
  shifted.daily_opens.current[0]!.end_time = '2026-11-17T01:00:00Z';
  expect(OwnerReportSummarySchema.safeParse(shifted).success).toBe(false);
  const leaked = summary();
  Object.assign(leaked.daily_opens.current[0]!, { sessions: 2 });
  expect(OwnerReportSummarySchema.safeParse(leaked).success).toBe(false);
});
it('rejects published totals or another visible bucket alongside a protected bucket', () => {
  const protectedSummary = summary();
  protectedSummary.daily_opens.current[0]!.opens.status = 'SUPPRESSED';
  Object.assign(protectedSummary.current.dish_opens, { value: 25, status: 'NORMAL' });
  expect(OwnerReportSummarySchema.safeParse(protectedSummary).success).toBe(false);
  protectedSummary.current = structuredClone(metrics);
  Object.assign(protectedSummary.daily_opens.current[1]!.opens, { value: 15, status: 'NORMAL' });
  expect(OwnerReportSummarySchema.safeParse(protectedSummary).success).toBe(false);
  expect(OwnerReportRangeSummarySchema.safeParse(protectedSummary).success).toBe(false);
});

it('allows a single opening in an explicit range and keeps other summary modes scoped', () => {
  const range = summary();
  Object.assign(range.current.dish_opens, { value: 15, status: 'NORMAL' });
  Object.assign(range.daily_opens.current[0]!.opens, { value: 14, status: 'NORMAL' });
  Object.assign(range.daily_opens.current[1]!.opens, { value: 1, status: 'NORMAL' });
  expect(OwnerReportRangeSummarySchema.safeParse(range).success).toBe(true);
  expect(OwnerReportSummarySchema.safeParse(range).success).toBe(false);
  Object.assign(range.daily_opens.current[0]!.opens, { value: null, status: 'NOT_MEASURABLE' });
  Object.assign(range.current.dish_opens, { value: 1, status: 'NORMAL' });
  expect(OwnerReportRangeSummarySchema.safeParse(range).success).toBe(true);
  Object.assign(range.current.portion_previews_shown, { value: 1, status: 'NORMAL' });
  expect(OwnerReportRangeSummarySchema.safeParse(range).success).toBe(true);
  Object.assign(range.current.verified_orders, { value: 1, status: 'NORMAL' });
  expect(OwnerReportRangeSummarySchema.safeParse(range).success).toBe(false);
});

it('normalizes UTC midnights and rejects invalid or oversized date ranges', () => {
  const start_time = '2026-01-01T00:00:00Z';
  const startMs = Date.parse(start_time);
  const end_time = new Date(startMs + OWNER_REPORT_MAX_RANGE_DAYS * 86_400_000).toISOString();
  expect(OwnerReportRangeRequestSchema.parse({ start_time, end_time })).toEqual({
    start_time: '2026-01-01T00:00:00.000Z',
    end_time,
  });
  for (const range of [
    { start_time, end_time: new Date(Date.parse(end_time) + 86_400_000).toISOString() },
    { start_time, end_time: start_time },
    { start_time: end_time, end_time: start_time },
    { start_time, end_time: '2026-02-30T00:00:00Z' },
    { start_time, end_time: '2026-02-01T00:00:00.00001Z' },
    { start_time, end_time: '2026-02-01T00:00:00-07:00' },
  ]) {
    expect(OwnerReportRangeRequestSchema.safeParse(range).success).toBe(false);
  }
});

it('validates Pacific calendar-day ranges across 23h/24h/25h DST days and rejects UTC midnights', () => {
  const springForward = {
    start_time: '2026-03-08T08:00:00Z',
    end_time: '2026-03-09T07:00:00Z',
    time_zone: OWNER_REPORT_TIME_ZONE,
  };
  expect(OwnerReportRangeRequestSchema.parse(springForward)).toEqual({
    start_time: '2026-03-08T08:00:00.000Z',
    end_time: '2026-03-09T07:00:00.000Z',
    time_zone: OWNER_REPORT_TIME_ZONE,
  });

  const fallBack = {
    start_time: '2026-11-01T07:00:00.000Z',
    end_time: '2026-11-02T08:00:00.000Z',
    time_zone: OWNER_REPORT_TIME_ZONE,
  };
  expect(OwnerReportRangeRequestSchema.parse(fallBack)).toEqual(fallBack);

  // 180 Pacific days spanning fall-back (180*24h + 1h) is accepted; 181 is rejected.
  const maxStart = ownerReportDayMidnight('2026-06-01')!;
  const maxEnd = ownerReportDayMidnight('2026-06-01', OWNER_REPORT_MAX_RANGE_DAYS)!;
  const overEnd = ownerReportDayMidnight('2026-06-01', OWNER_REPORT_MAX_RANGE_DAYS + 1)!;
  expect(
    OwnerReportRangeRequestSchema.safeParse({
      start_time: maxStart.toISOString(),
      end_time: maxEnd.toISOString(),
      time_zone: OWNER_REPORT_TIME_ZONE,
    }).success,
  ).toBe(true);
  expect(
    OwnerReportRangeRequestSchema.safeParse({
      start_time: maxStart.toISOString(),
      end_time: overEnd.toISOString(),
      time_zone: OWNER_REPORT_TIME_ZONE,
    }).success,
  ).toBe(false);

  // Rejects UTC midnights and arbitrary time zones when Pacific range is requested.
  for (const bad of [
    {
      start_time: '2026-11-30T00:00:00.000Z',
      end_time: '2026-12-01T00:00:00.000Z',
      time_zone: OWNER_REPORT_TIME_ZONE,
    },
    {
      start_time: '2026-11-30T08:00:00.000Z',
      end_time: '2026-12-01T08:00:00.000Z',
      time_zone: 'Asia/Kolkata',
    },
  ]) {
    expect(OwnerReportRangeRequestSchema.safeParse(bad).success).toBe(false);
  }
});

it('allows a clipped 180-day Pacific range with 181 comparison dates across fall-back', () => {
  const start = Date.parse('2026-05-08T07:00:00Z');
  const end = Date.parse('2026-11-04T07:55:00Z');
  const previous = start - (end - start);
  const iso = (time: number) => new Date(time).toISOString();
  function days(from: number, to: number) {
    const rows = [];
    for (let cursor = from; cursor < to; ) {
      const next = Math.min(ownerReportMidnight(new Date(cursor), 1).getTime(), to);
      rows.push(bucket(iso(cursor), iso(next)));
      cursor = next;
    }
    return rows;
  }
  const current = days(start, end);
  const baseline = days(previous, start);
  expect([current.length, baseline.length]).toEqual([180, 181]);
  const report = {
    periods: {
      current: { start_time: iso(start), end_time: iso(end) },
      baseline: { start_time: iso(previous), end_time: iso(start) },
    },
    current: metrics,
    baseline: metrics,
    daily_opens: { current, baseline },
  };
  expect(OwnerReportPacificRangeSummarySchema.safeParse(report).success).toBe(true);
  expect(OwnerReportRangeSummarySchema.safeParse(report).success).toBe(false);
  expect(
    OwnerReportPacificRangeSummarySchema.safeParse({
      ...report,
      periods: { ...report.periods, current: report.periods.baseline },
      daily_opens: { current: baseline, baseline },
    }).success,
  ).toBe(false);
});

it('validates Pacific daily buckets across 23h and 25h DST transitions', () => {
  const springSummary = {
    periods: {
      current: { start_time: '2026-03-08T08:00:00Z', end_time: '2026-03-09T07:00:00Z' },
      baseline: { start_time: '2026-03-07T08:00:00Z', end_time: '2026-03-08T08:00:00Z' },
    },
    current: structuredClone(metrics),
    baseline: structuredClone(metrics),
    daily_opens: {
      current: [bucket('2026-03-08T08:00:00Z', '2026-03-09T07:00:00Z')],
      baseline: [bucket('2026-03-07T08:00:00Z', '2026-03-08T08:00:00Z')],
    },
  };
  expect(OwnerReportPacificRangeSummarySchema.safeParse(springSummary).success).toBe(true);
  expect(OwnerReportRangeSummarySchema.safeParse(springSummary).success).toBe(false);
});
