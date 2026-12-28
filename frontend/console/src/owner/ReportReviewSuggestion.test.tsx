import { OwnerDishReportSchema } from '@peekaplate/contracts/owner-report';
import { describe, expect, it } from 'vitest';
import { UNEEZA_REPORT } from '../owner-dashboard/uneeza-report';
import { deriveReportReviewSuggestion } from './ReportReviewSuggestion';

const missing = { status: 'MISSING', value: null } as const;

function report() {
  const value = OwnerDishReportSchema.parse(UNEEZA_REPORT);
  const start = '2026-10-18T00:00:00.000Z';
  const end = '2026-10-25T00:00:00.000Z';
  value.report_metadata.date_window = {
    start_time: '2026-10-21T12:00:00.000Z',
    end_time: end,
    duration_hours: 84,
  };
  const totals = {
    menu_sessions: { status: 'NORMAL', value: 92 } as const,
    dish_opens: { status: 'NORMAL', value: 293 } as const,
    avg_interaction_time_seconds: missing,
    portion_previews_shown: missing,
    verified_orders: missing,
  };
  value.summary = {
    periods: {
      current: { start_time: start, end_time: end },
      baseline: { start_time: '2026-10-11T00:00:00.000Z', end_time: start },
    },
    current: totals,
    baseline: totals,
  };
  return value;
}

describe('report review suggestions', () => {
  it('provides actionable description review steps and dish-specific evidence', () => {
    const value = report();
    const bowl = value.dishes.find(({ name }) => name === 'Bowl')!;
    const result = deriveReportReviewSuggestion(value);

    expect(result?.text).toContain('Review the menu description for Bowl');
    expect(result?.text).toContain('ingredients');
    expect(result?.text).toContain('key features');
    expect(result?.evidence).toContain(
      `${bowl.metrics.active_sessions.value} recorded dish visits`,
    );
    expect(result?.evidence).toContain('lowest measured open rate (0%)');
    expect(result?.evidence).toContain(
      'This does not establish that the description caused the low open rate.',
    );
  });

  it('explains why a specific dish cannot be recommended with incomplete evidence', () => {
    const value = report();
    value.report_metadata.coverage.total_dishes_monitored++;

    const result = deriveReportReviewSuggestion(value);

    expect(result?.evidence).toContain(
      'The available dish measurements do not support identifying a single dish with the lowest open rate.',
    );
    expect(result?.evidence).not.toContain('lowest measured open rate');
  });

  it('does not use a current dish ranking to explain previous-period activity', () => {
    const value = report();

    value.summary!.current = {
      ...value.summary!.current,
      menu_sessions: { status: 'VALID_ZERO', value: 0 },
      dish_opens: { status: 'VALID_ZERO', value: 0 },
    };

    const result = deriveReportReviewSuggestion(value);

    expect(result?.period).toContain('Previous restaurant activity period');
    expect(result?.evidence).toContain(
      'This suggestion is based on previous-period restaurant activity.',
    );
    expect(result?.evidence).not.toContain('lowest measured open rate');
  });

  it('uses visible venue counts, a measured zero and the distinct dish period', () => {
    const result = deriveReportReviewSuggestion(report());
    expect(result?.text).toBe(
      'Review the menu description for Bowl against the approved dish details. Check whether the wording clearly communicates the approved ingredients and key features.',
    );
    expect(result?.evidence).toContain('92 recorded restaurant visits. 293 recorded dish opens.');
    expect(result?.evidence).toContain('Bowl had the lowest measured open rate (0%).');
    expect(result?.evidence).toContain('Report freshness hasn’t been verified.');
    expect(result?.period).toMatch(
      /Restaurant activity period: Oct 18.*Dish measurement period: Oct 21.*12:00 PM.*UTC/,
    );
  });

  it.each(['missing', 'duplicate', 'tied', 'incomplete'] as const)(
    'keeps the review at whole-menu scope when dish rank is %s',
    (reason) => {
      const value = report();
      switch (reason) {
        case 'missing':
          value.dishes[0]!.metrics.open_rate = missing;
          break;
        case 'duplicate':
          value.dishes[1]!.name = 'bowl';
          break;
        case 'tied':
          value.dishes[1]!.metrics.open_rate = { status: 'VALID_ZERO', value: 0 };
          break;
        case 'incomplete':
          value.report_metadata.coverage.total_dishes_monitored++;
          break;
      }
      const result = deriveReportReviewSuggestion(value);
      expect(result?.text).toBe('Review the menu descriptions against the approved dish details.');
      expect(result?.evidence).not.toContain('lowest measured open rate');
      expect(result?.evidence).toContain(
        'The available dish measurements do not support identifying a single dish with the lowest open rate.',
      );
      expect(result?.period).not.toContain('Dish measurement period');
    },
  );

  it('withholds suggestions for unusable reports and never turns missing counts into zeroes', () => {
    const value = report();
    value.summary!.current.menu_sessions = missing;
    expect(deriveReportReviewSuggestion(value)?.evidence).not.toContain('restaurant visits');
    value.summary!.current.dish_opens = missing;
    expect(deriveReportReviewSuggestion(value)).toBeNull();
    for (const status of ['STALE', 'ERROR'] as const) {
      const unusable = report();
      unusable.report_metadata.report_status = status;
      expect(deriveReportReviewSuggestion(unusable)).toBeNull();
    }
    const stale = report();
    stale.report_metadata.freshness.is_stale = true;
    expect(deriveReportReviewSuggestion(stale)).toBeNull();
  });

  it('uses recorded restaurant activity when the signed report has no dish measurements', () => {
    const value = report();
    value.dishes = [];
    value.report_metadata.report_status = 'EMPTY';
    expect(deriveReportReviewSuggestion(value)).toMatchObject({
      text: 'Review the menu descriptions against the approved dish details.',
      evidence: expect.stringContaining('92 recorded restaurant visits. 293 recorded dish opens.'),
    });
    value.summary!.current.menu_sessions = missing;
    value.summary!.current.dish_opens = missing;
    expect(deriveReportReviewSuggestion(value)).toBeNull();
  });

  it('labels the previous period when the selected period has no observed activity', () => {
    const value = report();
    const summary = value.summary!;
    summary.current = { ...summary.current, menu_sessions: missing, dish_opens: missing };
    expect(deriveReportReviewSuggestion(value)).toMatchObject({
      text: 'Review the menu descriptions against the approved dish details.',
      period: expect.stringContaining('Previous restaurant activity period: Oct 11'),
      evidence: expect.stringContaining('92 recorded restaurant visits. 293 recorded dish opens.'),
    });
  });
});
