import { describe, expect, it } from 'vitest';
import { samePeriod } from './OwnerWorkspace';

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

  it('matches clipped today ranges using the San Francisco business day across UTC midnight', async () => {
    const { matchesQuestionRange } = await import('./OwnerWorkspace');
    const report = {
      summary: {
        periods: {
          current: {
            start_time: '2026-11-30T00:00:00.000Z',
            end_time: '2026-11-30T23:55:00.000Z',
          },
        },
      },
    } as Parameters<typeof matchesQuestionRange>[0];
    const sfTodayRange = {
      start_time: '2026-11-30T00:00:00.000Z',
      end_time: '2026-12-01T00:00:00.000Z',
    };
    // 2026-12-01T00:01:00Z is still 2026-11-30 16:01 PST in San Francisco.
    expect(matchesQuestionRange(report, sfTodayRange, new Date('2026-12-01T00:01:00Z'))).toBe(true);
    // Once San Francisco rolls to 2026-12-01 at 08:00Z, 2026-11-30 is complete and cannot be clipped.
    expect(matchesQuestionRange(report, sfTodayRange, new Date('2026-12-01T08:00:00Z'))).toBe(
      false,
    );
  });
});
