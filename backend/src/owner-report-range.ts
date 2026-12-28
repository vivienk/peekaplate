import {
  OWNER_REPORT_TIME_ZONE,
  type OwnerReportRangeRequest,
  OwnerReportRangeRequestSchema,
  ownerReportMidnight,
} from '@peekaplate/contracts/owner-report';
import { latestOwnerReportBatchEnd } from './owner-report-batches';

export const OWNER_REPORT_RANGE_LIMIT_HEADER = 'X-Owner-Report-Range-Max-Days';

export function requestedOwnerReportRange(params: URLSearchParams) {
  const starts = params.getAll('start_time');
  const ends = params.getAll('end_time');
  const timeZones = params.getAll('time_zone');
  if (!starts.length && !ends.length && !timeZones.length) return { kind: 'default' } as const;
  if (starts.length !== 1 || ends.length !== 1 || timeZones.length > 1)
    return { kind: 'invalid' } as const;
  const parsed = OwnerReportRangeRequestSchema.safeParse({
    start_time: starts[0],
    end_time: ends[0],
    ...(timeZones.length === 1 ? { time_zone: timeZones[0] } : {}),
  });
  return parsed.success
    ? ({ kind: 'range', range: parsed.data } as const)
    : ({ kind: 'invalid' } as const);
}

export function resolveOwnerReportRange(range: OwnerReportRangeRequest, now: Date) {
  const pacific = range.time_zone === OWNER_REPORT_TIME_ZONE;
  const currentDay = pacific
    ? ownerReportMidnight(now, 0)
    : (() => {
        const utcDay = new Date(now);
        utcDay.setUTCHours(0, 0, 0, 0);
        return utcDay;
      })();
  const nextDay = pacific
    ? ownerReportMidnight(now, 1)
    : (() => {
        const utcNext = new Date(currentDay);
        utcNext.setUTCDate(utcNext.getUTCDate() + 1);
        return utcNext;
      })();
  const start = new Date(range.start_time);
  const requestedEnd = new Date(range.end_time);
  if (start > currentDay || requestedEnd > nextDay) return null;
  const cutoff = latestOwnerReportBatchEnd(now);
  if (requestedEnd <= currentDay && requestedEnd.getTime() > cutoff) return null;
  const end = new Date(Math.min(requestedEnd.getTime(), cutoff));
  if (end <= start || (requestedEnd > currentDay && end < currentDay)) return null;
  return {
    start,
    end,
    asOf: now,
    ...(pacific ? { timeZone: OWNER_REPORT_TIME_ZONE as typeof OWNER_REPORT_TIME_ZONE } : {}),
  };
}
