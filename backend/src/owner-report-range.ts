import {
  type OwnerReportRangeRequest,
  OwnerReportRangeRequestSchema,
} from '@peekaplate/contracts/owner-report';
import { latestOwnerReportBatchEnd } from './owner-report-batches';

export const OWNER_REPORT_RANGE_LIMIT_HEADER = 'X-Owner-Report-Range-Max-Days';

export function requestedOwnerReportRange(params: URLSearchParams) {
  const starts = params.getAll('start_time');
  const ends = params.getAll('end_time');
  if (!starts.length && !ends.length) return { kind: 'default' } as const;
  if (starts.length !== 1 || ends.length !== 1) return { kind: 'invalid' } as const;
  const parsed = OwnerReportRangeRequestSchema.safeParse({
    start_time: starts[0],
    end_time: ends[0],
  });
  return parsed.success
    ? ({ kind: 'range', range: parsed.data } as const)
    : ({ kind: 'invalid' } as const);
}

export function resolveOwnerReportRange(range: OwnerReportRangeRequest, now: Date) {
  const utcDay = new Date(now);
  utcDay.setUTCHours(0, 0, 0, 0);
  const nextDay = new Date(utcDay);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const start = new Date(range.start_time);
  const requestedEnd = new Date(range.end_time);
  if (start > utcDay || requestedEnd > nextDay) return null;
  const cutoff = latestOwnerReportBatchEnd(now);
  if (requestedEnd <= utcDay && requestedEnd.getTime() > cutoff) return null;
  const end = new Date(Math.min(requestedEnd.getTime(), cutoff));
  if (end <= start || (requestedEnd > utcDay && end < utcDay)) return null;
  return { start, end, asOf: now };
}
