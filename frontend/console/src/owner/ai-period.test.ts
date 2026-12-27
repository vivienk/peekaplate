import type { OwnerDishReport } from '@peekaplate/contracts/owner-report';
import { describe, expect, it } from 'vitest';
import { matchesOwnerTodaySnapshot, samePeriod } from './OwnerWorkspace';

it.each(['production.sf-day.v1', 'production.sf-today.v1'])(
  'only accepts the intended Pacific day for %s',
  (calculationVersion) => {
    const current = { start_time: '2026-12-13T08:00:00Z', end_time: '2026-12-14T07:55:00Z' };
    const report = {
      report_metadata: { calculation_version: calculationVersion },
      summary: { periods: { current } },
    } as OwnerDishReport;
    expect(matchesOwnerTodaySnapshot(report, new Date('2026-12-14T07:59:59Z'))).toBe(true);
    expect(matchesOwnerTodaySnapshot(report, new Date('2026-12-14T08:00:00Z'))).toBe(false);
  },
);

const report = { start_time: '2026-10-19T07:00:00.000Z', end_time: '2026-10-20T07:00:00.000Z' };

describe('AI analysis period versus the report on screen', () => {
  it('matches the same instants however they are written', () => {
    expect(samePeriod(report, { start: '2026-10-19T07:00:00Z', end: '2026-10-20T07:00:00Z' })).toBe(
      true,
    );
  });

  it('does not match when the start or the end differs', () => {
    expect(samePeriod(report, { start: '2026-10-19T06:00:00Z', end: '2026-10-20T07:00:00Z' })).toBe(
      false,
    );
    expect(samePeriod(report, { start: '2026-10-19T07:00:00Z', end: '2026-10-20T08:00:00Z' })).toBe(
      false,
    );
    expect(samePeriod(report, { start: '2026-11-11T12:00:00Z', end: '2026-11-12T12:00:00Z' })).toBe(
      false,
    );
  });

  it('never matches an unreadable date', () => {
    expect(
      samePeriod(
        { start_time: 'not a date', end_time: 'not a date' },
        { start: 'not a date', end: 'not a date' },
      ),
    ).toBe(false);
  });
});

describe('naming two periods for the owner', () => {
  it('uses dates when they differ, and exact UTC times when the dates read the same', async () => {
    const { periodPair } = await import('./OwnerWorkspace');
    const report = { start_time: '2026-10-19T07:00:00Z', end_time: '2026-10-20T07:00:00Z' };
    const byDate = periodPair(report, {
      start: '2026-11-11T12:00:00Z',
      end: '2026-11-12T12:00:00Z',
    });
    expect(byDate.report).not.toBe(byDate.analysis);
    expect(byDate.analysis).toMatch(/Nov 11\s*–\s*12, 2026/);
    const rolling = periodPair(report, {
      start: '2026-10-19T07:00:25Z',
      end: '2026-10-20T07:00:25Z',
    });
    expect(rolling.report).not.toBe(rolling.analysis);
    expect(rolling.analysis).toMatch(/Oct 19, 7:00:25\s*AM UTC/);
  });
});

describe('reporting period timezone consistency', () => {
  it('shows both dates for a five-minute batch crossing midnight', async () => {
    const { periodPair } = await import('./OwnerWorkspace');

    const periods = periodPair(
      {
        start_time: '2026-07-24T23:55:00Z',
        end_time: '2026-07-25T00:00:00Z',
      },
      {
        start: '2026-07-25T00:00:00Z',
        end: '2026-07-25T00:05:00Z',
      },
    );

    expect(periods.report).toContain('Jul 24');
    expect(periods.report).toContain('Jul 25');
    expect(periods.report).toContain('UTC');
  });

  it('uses Pacific time consistently for calendar reports', async () => {
    const { periodPair } = await import('./OwnerWorkspace');

    const periods = periodPair(
      {
        start_time: '2026-11-23T08:00:00Z',
        end_time: '2026-11-24T08:00:00Z',
      },
      {
        start: '2026-11-22T08:00:00Z',
        end: '2026-11-23T08:00:00Z',
      },
      true,
    );

    expect(periods.report).toContain('PST');
    expect(periods.analysis).toContain('PST');
    expect(periods.report).not.toContain('UTC');
    expect(periods.analysis).not.toContain('UTC');
    expect(periods.report).not.toBe(periods.analysis);
  });

  it('distinguishes Pacific reporting windows shifted by seconds', async () => {
    const { periodPair } = await import('./OwnerWorkspace');

    const periods = periodPair(
      {
        start_time: '2026-11-23T08:00:00Z',
        end_time: '2026-11-24T08:00:00Z',
      },
      {
        start: '2026-11-23T08:00:25Z',
        end: '2026-11-24T08:00:25Z',
      },
      true,
    );

    expect(periods.report).not.toBe(periods.analysis);
    expect(periods.analysis).toContain('12:00:25');
    expect(periods.analysis).toContain('PST');
  });

  it('resolves Today to production.sf-today.v1 in production and falls back to owner.sf-range.v1 in staging/local', async () => {
    const { resolveOwnerQuestionPeriod } = await import(
      '@peekaplate/contracts/owner-question-period'
    );
    const {
      OWNER_PRODUCTION_TODAY_VERSION,
      OWNER_REPORT_PACIFIC_RANGE_VERSION,
      OWNER_REPORT_TIME_ZONE,
      ownerPacificTodayRange,
      OwnerDishReportSchema,
    } = await import('@peekaplate/contracts/owner-report');
    const { reportUrl } = await import('../owner-dashboard/report-api');
    const { PRODUCTION_OWNER_API_ORIGIN } = await import('./api-origin');
    const { answerDateClause, fetchQuestionReportForPeriod, matchesQuestionRange, reportPeriod } =
      await import('./OwnerWorkspace');
    const { UNEEZA_REPORT } = await import('../owner-dashboard/uneeza-report');

    const now = new Date('2026-12-13T22:58:29Z');
    const period = resolveOwnerQuestionPeriod('How many dish openings today?', now);
    expect(period).toEqual({ kind: 'today', question: 'How many dish openings' });
    if (period?.kind !== 'today') throw new Error('expected today');

    const sfTodayWindow = {
      start_time: '2026-12-13T08:00:00.000Z',
      end_time: '2026-12-13T22:55:00.000Z',
    };
    const missing = { value: null, status: 'MISSING' as const };
    const counts = {
      menu_sessions: { value: 12, status: 'NORMAL' as const },
      dish_opens: { value: 7, status: 'NORMAL' as const },
      avg_interaction_time_seconds: missing,
      portion_previews_shown: missing,
      verified_orders: missing,
    };
    const prodReport = OwnerDishReportSchema.parse({
      ...UNEEZA_REPORT,
      source: 'production',
      report_metadata: {
        ...UNEEZA_REPORT.report_metadata,
        calculation_version: OWNER_PRODUCTION_TODAY_VERSION,
        generated_at: sfTodayWindow.end_time,
        date_window: { ...sfTodayWindow, duration_hours: 14 },
        freshness: { last_event_ingested_at: sfTodayWindow.end_time, is_stale: false },
      },
      summary: {
        periods: {
          current: sfTodayWindow,
          baseline: { start_time: '2026-12-12T08:00:00.000Z', end_time: sfTodayWindow.start_time },
        },
        current: counts,
        baseline: counts,
      },
    });

    // Production Today: uses default URL without start_time/end_time and accepts production.sf-today.v1.
    const prodReads: Array<{ range: unknown; lifetime: boolean }> = [];
    const prodResult = await fetchQuestionReportForPeriod({
      period,
      text: 'How many dish openings today?',
      now,
      readReport: async (range, lifetime) => {
        prodReads.push({ range, lifetime });
        return { kind: 'ready', report: prodReport, reference: 'prod-ref' };
      },
    });
    expect(prodReads).toEqual([{ range: undefined, lifetime: false }]);
    expect(prodResult).toMatchObject({ kind: 'ready', reference: 'prod-ref' });
    const prodUrl = new URL(
      reportUrl(PRODUCTION_OWNER_API_ORIGIN, UNEEZA_REPORT.venue_id, undefined, false),
    );
    expect(prodUrl.searchParams.get('start_time')).toBeNull();
    expect(prodUrl.searchParams.get('end_time')).toBeNull();
    expect(reportPeriod(sfTodayWindow, true, false)).toContain('PST');

    // Staging/Local Today fallback: when default is synthetic.v1 and ranges are enabled, requests owner.sf-range.v1.
    const pacificTodayRange = ownerPacificTodayRange(now);
    const syntheticTodayReport = OwnerDishReportSchema.parse({
      ...UNEEZA_REPORT,
      source: 'synthetic',
      report_metadata: {
        ...UNEEZA_REPORT.report_metadata,
        calculation_version: OWNER_REPORT_PACIFIC_RANGE_VERSION,
        generated_at: sfTodayWindow.end_time,
        date_window: { ...sfTodayWindow, duration_hours: 14 },
        freshness: { last_event_ingested_at: null, is_stale: null },
      },
      summary: {
        periods: {
          current: sfTodayWindow,
          baseline: { start_time: '2026-12-12T17:05:00.000Z', end_time: sfTodayWindow.start_time },
        },
        current: counts,
        baseline: counts,
        daily_opens: {
          current: [{ ...sfTodayWindow, opens: counts.dish_opens }],
          baseline: [
            {
              start_time: '2026-12-12T17:05:00.000Z',
              end_time: sfTodayWindow.start_time,
              opens: counts.dish_opens,
            },
          ],
        },
      },
    });
    const stagingReads: Array<{ range: unknown; lifetime: boolean }> = [];
    const stagingResult = await fetchQuestionReportForPeriod({
      period,
      text: 'How many dish openings today?',
      now,
      readReport: async (range, lifetime) => {
        stagingReads.push({ range, lifetime });
        return {
          kind: 'ready',
          report: syntheticTodayReport,
          reference: 'staging-today-ref',
          rangeMaxDays: 180,
        };
      },
    });
    expect(stagingReads).toEqual([
      { range: undefined, lifetime: false },
      { range: pacificTodayRange, lifetime: false },
    ]);
    expect(stagingResult).toMatchObject({ kind: 'ready', reference: 'staging-today-ref' });
    expect(matchesQuestionRange(syntheticTodayReport, pacificTodayRange, now)).toBe(true);
    expect(reportPeriod(sfTodayWindow, true, true)).toBe(reportPeriod(sfTodayWindow, true, false));

    // Cold-start fallback (currentReport: null) tries default first, sees rangeMaxDays, and falls back to Pacific Today range.
    const coldReads: Array<{ range: unknown; lifetime: boolean }> = [];
    const coldResult = await fetchQuestionReportForPeriod({
      period,
      text: 'How many dish openings today?',
      now,
      readReport: async (range, lifetime) => {
        coldReads.push({ range, lifetime });
        if (!range) {
          return {
            kind: 'ready',
            report: OwnerDishReportSchema.parse(UNEEZA_REPORT),
            reference: 'default-ref',
            rangeMaxDays: 180,
          };
        }
        return {
          kind: 'ready',
          report: syntheticTodayReport,
          reference: 'cold-today-ref',
          rangeMaxDays: 180,
        };
      },
    });
    expect(coldReads).toEqual([
      { range: undefined, lifetime: false },
      { range: pacificTodayRange, lifetime: false },
    ]);
    expect(coldResult).toMatchObject({ kind: 'ready', reference: 'cold-today-ref' });

    // Unsupported environment (ranges disabled and not sf-today): fails safely without accepting synthetic.v1.
    const unsupportedResult = await fetchQuestionReportForPeriod({
      period,
      text: 'How many dish openings today?',
      now,
      readReport: async () => ({
        kind: 'ready',
        report: OwnerDishReportSchema.parse(UNEEZA_REPORT),
        reference: 'synthetic-ref',
      }),
    });
    expect(unsupportedResult).toEqual({ kind: 'failed', reply: { kind: 'period-error' } });

    // Completed Pacific range formatting and answerDateClause (Nov 29 full day ends at Nov 30 08:00Z).
    const completedPacificDay = {
      ...syntheticTodayReport,
      report_metadata: {
        ...syntheticTodayReport.report_metadata,
        generated_at: '2026-11-30T08:00:00.000Z',
        date_window: {
          start_time: '2026-11-29T08:00:00.000Z',
          end_time: '2026-11-30T08:00:00.000Z',
          duration_hours: 24,
        },
      },
      summary: {
        ...syntheticTodayReport.summary!,
        periods: {
          current: {
            start_time: '2026-11-29T08:00:00.000Z',
            end_time: '2026-11-30T08:00:00.000Z',
          },
          baseline: {
            start_time: '2026-11-28T08:00:00.000Z',
            end_time: '2026-11-29T08:00:00.000Z',
          },
        },
      },
    };
    expect(reportPeriod(completedPacificDay.summary.periods.current, true, true)).toBe(
      'Nov 29, 2026',
    );
    expect(
      answerDateClause(
        {
          schemaVersion: 'owner-report-question.v1',
          venueId: UNEEZA_REPORT.venue_id,
          source: 'synthetic',
          reportSnapshot: 'a'.repeat(64),
          timeWindow: {
            start: '2026-11-29T08:00:00.000Z',
            end: '2026-11-30T08:00:00.000Z',
          },
          overview: { period: 'current' },
          status: 'reported_metric',
          metric: 'dish_opens',
          points: [{ label: 'Current period', value: 7 }],
          chart: false,
        },
        completedPacificDay,
      ),
    ).toBe('on 2026-11-29');
    expect(OWNER_REPORT_TIME_ZONE).toBe('America/Los_Angeles');
  });
});
