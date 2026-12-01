import { OwnerDishReportSchema } from '@peekaplate/contracts/owner-report';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReportView } from './report-data';
import { reportSummary } from './report-summary';
import { UNEEZA_REPORT } from './uneeza-report';

const missing = { value: null, status: 'MISSING' } as const;
function report() {
  const value = OwnerDishReportSchema.parse(UNEEZA_REPORT);
  const metrics = {
    menu_sessions: { value: 16, status: 'NORMAL' as const },
    dish_opens: { value: 39, status: 'NORMAL' as const },
    avg_interaction_time_seconds: { value: 19.32, status: 'NORMAL' as const },
    portion_previews_shown: missing,
    verified_orders: missing,
  };
  value.summary = {
    periods: {
      current: { start_time: '2026-11-30T08:00:00Z', end_time: '2026-12-01T06:00:00Z' },
      baseline: { start_time: '2026-11-29T08:00:00Z', end_time: '2026-11-30T08:00:00Z' },
    },
    current: metrics,
    baseline: metrics,
  };
  return value;
}
describe('live insight report', () => {
  it('summarizes synced visible totals without inventing order outcomes', () => {
    const text = reportSummary(report());
    expect(text).toContain('16 restaurant visits');
    expect(text).toContain('39 times');
    expect(text).toContain('19.32 s');
    expect(text).toContain('Verified order totals are unknown');
    expect(text).toContain('freshness has not been verified');
    expect(text).not.toMatch(/1,494|Avocado|zero orders/);
  });
  it('preserves suppression, measured zero and stale states', () => {
    const value = report();
    value.summary!.current.menu_sessions = { value: null, status: 'SUPPRESSED' };
    value.summary!.current.dish_opens = { value: 0, status: 'VALID_ZERO' };
    value.report_metadata.freshness.is_stale = true;
    const text = reportSummary(value);
    expect(text).not.toContain('restaurant visits were recorded');
    expect(text).toContain('0 times');
    expect(text).toContain('out of date');
  });
  it('embeds only the table and measured period without a nested API heading', () => {
    const html = renderToStaticMarkup(
      <ReportView presentation="insight" state={{ kind: 'ready', report: report() }} />,
    );
    expect(html).toContain('tbl rpt-tbl');
    expect(html).toContain('Comparison participations');
    expect(html).toContain('Unknown outcomes:');
    expect(html).not.toContain('Dish report from the report API');
    expect(html).not.toContain('<h1');
    expect(html).not.toContain('All dishes');
    const loading = renderToStaticMarkup(
      <ReportView presentation="insight" state={{ kind: 'loading' }} />,
    );
    expect(loading).toContain('Loading report');
    expect(loading).not.toContain('<h1');
  });
});
