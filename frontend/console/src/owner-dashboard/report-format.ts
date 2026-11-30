import type { OwnerDishReport } from '@peekaplate/contracts/owner-report';

type Kind = 'count' | 'seconds' | 'rate';
type SummaryCells = NonNullable<OwnerDishReport['summary']>['current'];

export function formatOwnerSummaryCell(
  cell: SummaryCells[keyof SummaryCells] | undefined,
  kind: 'count' | 'seconds',
  withUnit = true,
): string {
  if ((cell?.status === 'NORMAL' || cell?.status === 'VALID_ZERO') && cell.value !== null) {
    return kind === 'seconds'
      ? formatOwnerReportSeconds(cell.value, withUnit)
      : formatOwnerReportValue(cell.value, kind);
  }
  switch (cell?.status) {
    case 'SUPPRESSED':
      return 'Not enough visits yet';
    case 'NOT_MEASURABLE':
      return 'Not measurable';
    case 'STALE':
      return 'Out of date';
    case 'EVIDENCE_CHECK_FAILED':
      return 'Couldn’t verify';
    default:
      return 'Unavailable';
  }
}

const seconds = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export function formatOwnerReportSeconds(value: number, withUnit = true): string {
  const formatted = value > 0 && value < 0.01 ? '<0.01' : seconds.format(value);
  return withUnit ? `${formatted} s` : formatted;
}

export function formatOwnerReportValue(value: number, kind: Kind): string {
  if (kind === 'rate') return `${Math.round(value * 1000) / 10}%`;
  if (kind === 'seconds') return formatOwnerReportSeconds(value);
  return value.toLocaleString('en-US');
}
