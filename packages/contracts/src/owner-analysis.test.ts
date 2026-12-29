import { describe, expect, it } from 'vitest';
import { OwnerReportQuestionResultSchema } from './owner-analysis';

function comparisonResult() {
  const metrics = {
    menu_sessions: { status: 'NORMAL', value: 30 },
    dish_opens: { status: 'NORMAL', value: 25 },
    avg_interaction_time_seconds: { status: 'MISSING', value: null },
    portion_previews_shown: { status: 'MISSING', value: null },
    verified_orders: { status: 'MISSING', value: null },
  };

  return {
    schemaVersion: 'owner-report-question.v1',
    venueId: '123e4567-e89b-42d3-a456-426614174000',
    source: 'production',
    reportSnapshot: 'a'.repeat(64),
    timeWindow: {
      start: '2026-11-22T00:00:00.000Z',
      end: '2026-11-23T00:00:00.000Z',
    },
    status: 'reported_period',
    overview: {
      period: 'compare',
      baselineWindow: {
        start: '2026-11-21T00:00:00.000Z',
        end: '2026-11-22T00:00:00.000Z',
      },
    },
    metrics,
    baselineMetrics: {
      ...metrics,
      menu_sessions: { status: 'NORMAL', value: 18 },
      dish_opens: { status: 'NORMAL', value: 15 },
    },
  };
}

describe('restaurant performance comparison contract', () => {
  it('accepts valid adjacent comparison periods', () => {
    expect(OwnerReportQuestionResultSchema.safeParse(comparisonResult()).success).toBe(true);
  });

  it('rejects comparison responses without baseline metrics', () => {
    expect(
      OwnerReportQuestionResultSchema.safeParse({
        ...comparisonResult(),
        baselineMetrics: undefined,
      }).success,
    ).toBe(false);
  });

  it('rejects baseline metrics in a current-only response', () => {
    expect(
      OwnerReportQuestionResultSchema.safeParse({
        ...comparisonResult(),
        overview: { period: 'current' },
      }).success,
    ).toBe(false);
  });

  it('accepts an existing current-only response', () => {
    expect(
      OwnerReportQuestionResultSchema.safeParse({
        ...comparisonResult(),
        overview: { period: 'current' },
        baselineMetrics: undefined,
      }).success,
    ).toBe(true);
  });

  it('rejects non-adjacent comparison periods', () => {
    const result = comparisonResult();
    result.overview.baselineWindow = {
      start: '2026-11-20T00:00:00.000Z',
      end: '2026-11-21T00:00:00.000Z',
    };

    expect(OwnerReportQuestionResultSchema.safeParse(result).success).toBe(false);
  });

  it('rejects comparison periods of unequal duration', () => {
    const result = comparisonResult();
    result.overview.baselineWindow.start = '2026-11-20T00:00:00.000Z';

    expect(OwnerReportQuestionResultSchema.safeParse(result).success).toBe(false);
  });
});

describe('Pacific daylight saving comparisons', () => {
  it.each([
    [
      'spring forward',
      '2026-03-07T08:00:00.000Z',
      '2026-03-08T08:00:00.000Z',
      '2026-03-09T07:00:00.000Z',
    ],
    [
      'fall back',
      '2026-10-31T07:00:00.000Z',
      '2026-11-01T07:00:00.000Z',
      '2026-11-02T08:00:00.000Z',
    ],
  ])('accepts adjacent Pacific calendar days during %s', (_, baseline, start, end) => {
    const result = comparisonResult();
    result.timeWindow = { start, end };
    result.overview.baselineWindow = {
      start: baseline,
      end: start,
    };

    expect(OwnerReportQuestionResultSchema.safeParse(result).success).toBe(true);
  });

  it('rejects an incorrect Pacific baseline across daylight saving', () => {
    const result = comparisonResult();
    result.timeWindow = {
      start: '2026-03-08T08:00:00.000Z',
      end: '2026-03-09T07:00:00.000Z',
    };
    result.overview.baselineWindow = {
      start: '2026-03-06T08:00:00.000Z',
      end: '2026-03-08T08:00:00.000Z',
    };

    expect(OwnerReportQuestionResultSchema.safeParse(result).success).toBe(false);
  });
});
