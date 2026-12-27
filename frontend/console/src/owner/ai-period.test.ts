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

  it('resolves "today" to the default production report URL without UTC start_time/end_time and matches Overview period', async () => {
    const { resolveOwnerQuestionPeriod } = await import(
      '@peekaplate/contracts/owner-question-period'
    );
    const { isOwnerProductionCalendarVersion, OWNER_PRODUCTION_TODAY_VERSION } = await import(
      '@peekaplate/contracts/owner-report'
    );
    const { reportUrl } = await import('../owner-dashboard/report-api');
    const { PRODUCTION_OWNER_API_ORIGIN } = await import('./api-origin');
    const { periodPair } = await import('./OwnerWorkspace');

    const now = new Date('2026-12-13T22:58:29Z');
    const period = resolveOwnerQuestionPeriod('How many dish openings today?', now);
    expect(period).toEqual({ kind: 'today', question: 'How many dish openings' });

    const range = period?.kind === 'range' ? period.range : undefined;
    const url = new URL(
      reportUrl(PRODUCTION_OWNER_API_ORIGIN, '00000000-0000-4000-8000-000000000001', range, false),
    );
    expect(url.searchParams.get('start_time')).toBeNull();
    expect(url.searchParams.get('end_time')).toBeNull();
    expect(url.searchParams.get('history')).toBeNull();
    expect(url.searchParams.get('source')).toBe('production');

    expect(isOwnerProductionCalendarVersion(OWNER_PRODUCTION_TODAY_VERSION)).toBe(true);
    const sfTodayWindow = {
      start_time: '2026-12-13T08:00:00.000Z',
      end_time: '2026-12-13T22:55:00.000Z',
    };
    const rendered = periodPair(
      sfTodayWindow,
      { start: sfTodayWindow.start_time, end: sfTodayWindow.end_time },
      isOwnerProductionCalendarVersion(OWNER_PRODUCTION_TODAY_VERSION),
    );
    expect(rendered.analysis).toBe(rendered.report);
    expect(rendered.analysis).toContain('PST');
  });
});
