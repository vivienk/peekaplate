type Kind = 'count' | 'seconds' | 'rate';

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
