import { type OwnerDishReport, visibleOwnerReportCount } from '@peekaplate/contracts/owner-report';
import { formatOwnerReportCell } from './report-format';

/** Summarize only visible cells, retaining the API's restaurant/dish period distinction. */
export function reportSummary(report: OwnerDishReport): string {
  const { summary, report_metadata: metadata } = report;
  if (metadata.report_status === 'ERROR')
    return 'This report could not be verified. Refresh to try again.';
  const sentences: string[] = [];
  if (summary) {
    const visits = visibleOwnerReportCount(summary.current.menu_sessions);
    const opens = visibleOwnerReportCount(summary.current.dish_opens);
    if (visits !== null)
      sentences.push(
        `${visits.toLocaleString('en-US')} restaurant visits were recorded in the selected activity period.`,
      );
    if (opens !== null)
      sentences.push(`Diners opened dish details ${opens.toLocaleString('en-US')} times.`);
    if (
      summary.current.avg_interaction_time_seconds.status === 'NORMAL' ||
      summary.current.avg_interaction_time_seconds.status === 'VALID_ZERO'
    )
      sentences.push(
        `Average active interaction time was ${formatOwnerReportCell(summary.current.avg_interaction_time_seconds, 'seconds')}.`,
      );
    const orders = visibleOwnerReportCount(summary.current.verified_orders);
    sentences.push(
      orders === null
        ? 'Verified order totals are unknown for this period.'
        : `${orders.toLocaleString('en-US')} verified orders are on record.`,
    );
  }
  sentences.push(
    `Dish measurements are available for ${metadata.coverage.measurable_dishes_count} of ${metadata.coverage.total_dishes_monitored} monitored dishes in the dish measurement period below.`,
  );
  const visited = report.dishes.map((dish) => ({
    name: dish.name,
    visits: visibleOwnerReportCount(dish.metrics.active_sessions),
  }));
  if (
    visited.length > 1 &&
    visited.length === metadata.coverage.total_dishes_monitored &&
    visited.every((dish) => dish.visits !== null)
  ) {
    const sorted = [...visited].sort((a, b) => (b.visits ?? 0) - (a.visits ?? 0));
    const top = sorted[0]!;
    if (top.visits !== sorted[1]!.visits)
      sentences.push(
        `${top.name} had the most recorded dish visits (${top.visits!.toLocaleString('en-US')}) in that measurement period.`,
      );
  }
  if (metadata.report_status === 'STALE' || metadata.freshness.is_stale === true)
    sentences.push('This report is out of date. Refresh before making decisions.');
  else if (metadata.freshness.is_stale === null)
    sentences.push('Report freshness has not been verified.');
  return sentences.join(' ');
}
