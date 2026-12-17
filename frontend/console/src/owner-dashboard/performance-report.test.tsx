import {
  OWNER_PRODUCTION_DAY_VERSION,
  OWNER_PRODUCTION_TODAY_VERSION,
  OwnerDishReportSchema,
} from '@peekaplate/contracts/owner-report';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Overview } from './pages';
import { ReportView } from './report-data';
import { UNEEZA_REPORT } from './uneeza-report';

const REPORT = OwnerDishReportSchema.parse(UNEEZA_REPORT);

describe('authored performance presentation with report API data', () => {
  it('shows today so far and yesterday as San Francisco calendar periods', () => {
    const current = {
      start_time: '2026-11-23T08:00:00.000Z',
      end_time: '2026-11-24T05:15:00.000Z',
    };
    const baseline = { start_time: '2026-11-22T08:00:00.000Z', end_time: current.start_time };
    const missing = { value: null, status: 'MISSING' } as const;
    const yesterday = {
      menu_sessions: missing,
      dish_opens: missing,
      avg_interaction_time_seconds: missing,
      portion_previews_shown: missing,
      verified_orders: missing,
    };
    const report = OwnerDishReportSchema.parse({
      ...REPORT,
      source: 'production',
      dishes: REPORT.dishes.slice(0, 1).map((dish) => ({
        ...dish,
        name: 'Single-session dish',
        metrics: {
          ...dish.metrics,
          active_sessions: { value: 1, status: 'NORMAL' },
          open_rate: { value: 1, status: 'NORMAL' },
        },
      })),
      report_metadata: {
        ...REPORT.report_metadata,
        calculation_version: OWNER_PRODUCTION_DAY_VERSION,
        generated_at: current.end_time,
        date_window: { ...baseline, duration_hours: 24 },
      },
      summary: {
        periods: { current, baseline },
        current: {
          ...yesterday,
          menu_sessions: { value: 1, status: 'NORMAL' },
          dish_opens: { value: 1, status: 'NORMAL' },
        },
        baseline: yesterday,
      },
    });
    const page = renderToStaticMarkup(
      <Overview
        go={() => {}}
        sim={{ scn: 'empty' }}
        acts={{}}
        openDish={() => {}}
        openInsight={() => {}}
        live={{
          restaurantName: 'Production QA fixture',
          menu: [],
          summaryDay: true,
          summarySource: 'production',
          ...(report.summary ? { summary: report.summary } : {}),
        }}
      />,
    );
    expect(page).not.toContain('Current period:');
    expect(page).not.toContain('Today’s menu visits and dish opens update');
    expect(page).toContain('Today so far');
    expect(page).toContain('Yesterday');
    expect(page).toContain('Menu sessions</span><div class="v num">1</div>');
    expect(page).toContain('Dish opens</span><div class="v num">1</div>');
    expect(page).not.toContain('Dish opens by batch');
    const performance = renderToStaticMarkup(
      <ReportView state={{ kind: 'ready', report }} presentation="performance" />,
    );
    expect(performance).toContain('previous completed San Francisco day');
    expect(performance).not.toContain('least ten eligible visits');
    expect(performance).toContain('Nov 22, 12:00 AM PST – Nov 23, 12:00 AM PST (end exclusive)');
    expect(performance).toContain('2.5D previews');
    expect(performance).toContain('Open rate 100%');
    expect(performance).not.toContain('Nov 23, 9:15 PM PST');

    const today = OwnerDishReportSchema.parse({
      ...report,
      report_metadata: {
        ...report.report_metadata,
        calculation_version: OWNER_PRODUCTION_TODAY_VERSION,
        date_window: { ...current, duration_hours: 21 },
      },
    });
    const livePerformance = renderToStaticMarkup(
      <ReportView state={{ kind: 'ready', report: today }} presentation="performance" />,
    );
    expect(livePerformance).toContain('verified dish activity updates through the cutoff');
    expect(livePerformance).toContain('Nov 23, 9:15 PM PST');
    expect(livePerformance).toContain('Open rate 100%');
    expect(livePerformance).not.toContain('previous completed San Francisco day');
  });
  it('uses the authored screen with API values and truthful missing evidence', () => {
    const page = renderToStaticMarkup(
      <ReportView state={{ kind: 'ready', report: REPORT }} presentation="performance" />,
    );
    expect(page).toContain('What diners did with each dish');
    expect(page).toContain('aria-label="X-axis"');
    expect(page).toContain('aria-label="Y-axis"');
    expect(page).not.toContain('aria-label="Metric"');
    expect(page).toContain('Search dishes');
    expect(page).toContain('Open rate');
    expect(page).toContain('Not measurable');
    expect(page).toContain('0%');
    expect(page).toContain('Synthetic test data from the report API');
    expect(page).not.toContain('First opens');
    expect(page).not.toContain('<img');
  });

  it('keeps unknown freshness and suppressed values distinct from zero', () => {
    const report = structuredClone(REPORT);
    report.report_metadata.freshness.is_stale = null;
    for (const dish of report.dishes) {
      dish.evidence_state = 'SUPPRESSED';
      for (const metric of Object.values(dish.metrics)) {
        metric.status = 'SUPPRESSED';
        metric.value = null;
      }
    }
    const page = renderToStaticMarkup(
      <ReportView state={{ kind: 'ready', report }} presentation="performance" />,
    );
    expect(page).toContain('freshness not known');
    expect(page).toContain('Not enough visits yet');
    expect(page.replace(/<[^>]*>/g, '')).not.toContain('0%');
    expect(page).not.toContain('up to date');
  });

  it('keeps the performance title but no values during access failure or loading', () => {
    for (const kind of ['loading', 'denied', 'invalid', 'error'] as const) {
      const page = renderToStaticMarkup(<ReportView state={{ kind }} presentation="performance" />);
      expect(page).toContain('What diners did with each dish');
      expect(page).not.toContain('<table');
      expect(page).not.toContain('0%');
    }
  });

  it('shows the saved menu independently when a completed production batch has no reportable dishes', () => {
    const report = OwnerDishReportSchema.parse({
      ...REPORT,
      source: 'production',
      report_metadata: {
        ...REPORT.report_metadata,
        calculation_version: 'production.batch.v1',
        report_status: 'EMPTY',
        coverage: { total_dishes_monitored: 0, measurable_dishes_count: 0 },
        freshness: { last_event_ingested_at: null, is_stale: null },
      },
      dishes: [],
    });
    const markup = renderToStaticMarkup(
      <ReportView
        state={{ kind: 'ready', report }}
        presentation="performance"
        savedMenu={[{ id: 'draft-id', name: 'QA Lentil Soup' }]}
      />,
    );
    expect(markup).toContain('These are your saved dishes.');
    expect(markup).toMatch(/<tr class="tbl-pending"><td><b>QA Lentil Soup<\/b><\/td>/);
    // One dash per measurement column, with a matching screen-reader label.
    expect(markup.match(/<span class="sr">No data for this period<\/span>/g)).toHaveLength(6);
    expect(markup).toContain('measurement is unavailable for this');
    expect(markup).not.toContain('<ul>');
    expect(markup).toContain('Dish metrics appear when enough eligible visits');
    expect(markup).not.toContain('0 of 0 dishes');
    expect(markup).not.toContain('View as table');
  });
});

it.each([
  { value: 54.992, expected: '54.99 s' },
  { value: 15.529411764705882, expected: '15.53 s' },
  { value: 12.75, expected: '12.75 s' },
  { value: 0.001, expected: '&lt;0.01 s' },
  { value: 0.0099, expected: '&lt;0.01 s' },
  { value: 0.01, expected: '0.01 s' },
  { value: 0, expected: '0 s' },
])('formats interaction time $value as $expected', ({ value, expected }) => {
  const report = structuredClone(REPORT);

  for (const dish of report.dishes) {
    dish.metrics.avg_interaction_time_seconds = {
      value,
      status: value === 0 ? 'VALID_ZERO' : 'NORMAL',
    };
  }

  const page = renderToStaticMarkup(
    <ReportView state={{ kind: 'ready', report }} presentation="performance" />,
  );

  expect(page).toContain(expected);

  for (const dish of report.dishes) {
    expect(dish.metrics.avg_interaction_time_seconds.value).toBe(value);
  }
});

describe('multivariate dish performance', () => {
  it('plots only dishes with measurable values on both axes', () => {
    const report = structuredClone(REPORT);
    const template = report.dishes[0]!;

    report.dishes = [
      {
        ...template,
        dish_id: 'scatter-normal',
        name: 'Measured dish',
        metrics: {
          ...template.metrics,
          active_sessions: { value: 12, status: 'NORMAL' },
          open_rate: { value: 1, status: 'NORMAL' },
        },
      },
      {
        ...template,
        dish_id: 'scatter-zero',
        name: 'Zero-rate dish',
        metrics: {
          ...template.metrics,
          active_sessions: { value: 10, status: 'NORMAL' },
          open_rate: { value: 0, status: 'VALID_ZERO' },
        },
      },
      {
        ...template,
        dish_id: 'scatter-missing-x',
        name: 'Missing visits dish',
        metrics: {
          ...template.metrics,
          active_sessions: { value: null, status: 'MISSING' },
          open_rate: { value: 0.5, status: 'NORMAL' },
        },
      },
      {
        ...template,
        dish_id: 'scatter-missing-y',
        name: 'Suppressed rate dish',
        metrics: {
          ...template.metrics,
          active_sessions: { value: 5, status: 'NORMAL' },
          open_rate: { value: null, status: 'SUPPRESSED' },
        },
      },
    ];

    const markup = renderToStaticMarkup(
      <ReportView state={{ kind: 'ready', report }} presentation="performance" />,
    );

    const dots = markup.match(/<circle[^>]*class="scatter-dot"[^>]*>/g) ?? [];

    expect(dots).toHaveLength(2);
    expect(dots.join(' ')).toContain('scatter-normal');
    expect(dots.join(' ')).toContain('scatter-zero');
    expect(dots.join(' ')).not.toContain('scatter-missing-x');
    expect(dots.join(' ')).not.toContain('scatter-missing-y');

    expect(markup).toContain('Not plotted');
    expect(markup).toContain('Missing visits dish');
    expect(markup).toContain('Suppressed rate dish');
    expect(markup).toContain('Not enough visits yet');
    expect(markup).toContain('Open rate 100%');
    expect(markup).toContain('Open rate 0%');
    expect(markup).not.toContain('NaN');
    expect(markup).not.toContain('Infinity');
    expect(markup).toContain('Each dot is one dish. A pattern here is a hint, not proof of cause.');
  });

  it('does not plot suppressed dishes as measured zeros', () => {
    const report = structuredClone(REPORT);

    for (const dish of report.dishes) {
      for (const metric of Object.values(dish.metrics)) {
        metric.value = null;
        metric.status = 'SUPPRESSED';
      }
    }

    const markup = renderToStaticMarkup(
      <ReportView state={{ kind: 'ready', report }} presentation="performance" />,
    );

    expect(markup).not.toContain('class="scatter-dot"');
    expect(markup).toContain('Not plotted');
    expect(markup).toContain('Not enough visits yet');
    expect(markup.replace(/<[^>]*>/g, '')).not.toContain('0%');
    expect(markup).not.toContain('NaN');
    expect(markup).not.toContain('Infinity');
  });
});
