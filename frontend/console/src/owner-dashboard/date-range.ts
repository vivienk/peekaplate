// Overview date filter: preset and custom ranges as whole Pacific (America/Los_Angeles) calendar
// days. `toReportRange` turns a selection into a half-open Pacific range request (`[start, end)`)
// accounting for 23-, 24-, and 25-hour DST days. "Last N days" ends yesterday, as complete days only.

import {
  OWNER_REPORT_TIME_ZONE,
  type OwnerReportRangeRequest,
  ownerCompletedPacificWeek,
  ownerReportCalendarDay,
  ownerReportDayMidnight,
  ownerReportMidnight,
  ownerReportMonthStart,
  ownerReportWeekStart,
} from '@peekaplate/contracts/owner-report';

export const DATE_PRESETS = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'this-week', label: 'This week (Sun – Today)' },
  { id: 'last-7', label: 'Last 7 days' },
  { id: 'last-week', label: 'Last week (Sun – Sat)' },
  { id: 'last-28', label: 'Last 28 days' },
  { id: 'last-30', label: 'Last 30 days' },
  { id: 'this-month', label: 'This month' },
  { id: 'last-month', label: 'Last month' },
] as const;

export type DatePreset = (typeof DATE_PRESETS)[number]['id'];

/** First and last day shown to the owner, both included, as YYYY-MM-DD in America/Los_Angeles. */
export type DateRange = { preset: DatePreset | 'custom'; start: string; end: string };

/** The same range as a half-open Pacific report request. */
export type UtcWindow = OwnerReportRangeRequest;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function presetRange(preset: DatePreset, now: Date): DateRange {
  const todayDay = ownerReportCalendarDay(now);
  const yesterdayDay = ownerReportCalendarDay(ownerReportMidnight(now, -1));
  const span = (start: string, end: string): DateRange => ({ preset, start, end });
  const spanInstants = (start: Date, endExclusive: Date): DateRange =>
    span(
      ownerReportCalendarDay(start),
      ownerReportCalendarDay(new Date(endExclusive.getTime() - 1)),
    );
  const lastDays = (days: number) =>
    span(ownerReportCalendarDay(ownerReportMidnight(now, -days)), yesterdayDay);
  switch (preset) {
    case 'today':
      return span(todayDay, todayDay);
    case 'yesterday':
      return span(yesterdayDay, yesterdayDay);
    case 'this-week':
      return span(ownerReportCalendarDay(ownerReportWeekStart(now, 0)), todayDay);
    case 'last-7':
    case 'last-week': {
      const week = ownerCompletedPacificWeek(preset, now);
      return spanInstants(new Date(week.start_time), new Date(week.end_time));
    }
    case 'last-28':
      return lastDays(28);
    case 'last-30':
      return lastDays(30);
    case 'this-month':
      return span(ownerReportCalendarDay(ownerReportMonthStart(now, 0)), todayDay);
    case 'last-month':
      return spanInstants(ownerReportMonthStart(now, -1), ownerReportMonthStart(now, 0));
  }
}

/** A custom range is valid when both days exist, start is not after end, and end is not in the future (Pacific). */
export function customRange(start: string, end: string, now: Date): DateRange | null {
  if (!ISO_DAY.test(start) || !ISO_DAY.test(end)) return null;
  if (!ownerReportDayMidnight(start) || !ownerReportDayMidnight(end)) return null;
  if (start > end || end > ownerReportCalendarDay(now)) return null;
  return { preset: 'custom', start, end };
}

export function toReportRange(range: DateRange): OwnerReportRangeRequest {
  const start = ownerReportDayMidnight(range.start, 0);
  const end = ownerReportDayMidnight(range.end, 1);
  if (!start || !end) throw new Error('Invalid date range');
  return {
    start_time: start.toISOString(),
    end_time: end.toISOString(),
    time_zone: OWNER_REPORT_TIME_ZONE,
  };
}

const SHORT = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: OWNER_REPORT_TIME_ZONE,
});
const LONG = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: OWNER_REPORT_TIME_ZONE,
});

/** "Oct 27 – Nov 23, 2026", or one day "Nov 24, 2026". */
export function formatRange(range: DateRange): string {
  const from = ownerReportDayMidnight(range.start);
  const to = ownerReportDayMidnight(range.end);
  if (!from || !to) return `${range.start} – ${range.end}`;
  if (range.start === range.end) return LONG.format(to);
  const sameYear = range.start.slice(0, 4) === range.end.slice(0, 4);
  return `${(sameYear ? SHORT : LONG).format(from)} – ${LONG.format(to)}`;
}

export function presetLabel(preset: DateRange['preset']): string {
  return DATE_PRESETS.find((p) => p.id === preset)?.label ?? 'Custom';
}
