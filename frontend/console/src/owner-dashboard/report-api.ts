// S3-RES-03: reads the owner dish report from the report API (#107) and turns every outcome into
// one screen state. The dashboard never calculates a metric: it shows the validated report, or a
// state that says why there is none. A failed request is never shown as a measured zero.
// Imports only the owner-report contract, so the rest of the contracts package (including its
// analytics export schemas) stays out of the dashboard bundle.
import {
  isOwnerRangeVersion,
  OWNER_REPORT_LIFETIME_VERSION,
  OWNER_REPORT_MAX_RANGE_DAYS,
  OWNER_REPORT_PACIFIC_RANGE_VERSION,
  OWNER_REPORT_RANGE_VERSION,
  OWNER_REPORT_TIME_ZONE,
  type OwnerDishReport,
  OwnerDishReportSchema,
  type OwnerReportRangeRequest,
  ownerReportMidnight,
} from '@peekaplate/contracts/owner-report';
import { PRODUCTION_OWNER_API_ORIGIN } from '../owner/api-origin';

export type ReportState =
  | { kind: 'loading' }
  | { kind: 'ready'; report: OwnerDishReport; reference?: string; rangeMaxDays?: number }
  // 401: no valid sign-in. Owner sign-in is S4-FE-04 (Ehab).
  | { kind: 'signed_out' }
  // 403: not a member of this restaurant, or membership was removed.
  | { kind: 'denied' }
  // 503: reporting or its required evidence source is unavailable.
  | { kind: 'unavailable' }
  // The response failed the owner_report.v1 check, or belongs to another restaurant.
  | { kind: 'invalid' }
  // Network failure, timeout or any other status: offer Retry.
  | { kind: 'error' };

export type ReportRequest = {
  apiBase: string;
  venueId: string;
  // The signed-in owner's access token, or null when nobody is signed in.
  accessToken: string | null;
  range?: OwnerReportRangeRequest | undefined;
  lifetime?: boolean;
  fetch?: typeof fetch;
  signal?: AbortSignal;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function reportUrl(
  apiBase: string,
  venueId: string,
  range?: OwnerReportRangeRequest,
  lifetime = false,
): string {
  const base = apiBase.replace(/\/+$/, '');
  const query = new URLSearchParams(
    base === PRODUCTION_OWNER_API_ORIGIN
      ? 'source=production&displayActions=true&summaryMetrics=true'
      : 'source=synthetic',
  );
  if (range) {
    query.set('start_time', range.start_time);
    query.set('end_time', range.end_time);
    if (range.time_zone) query.set('time_zone', range.time_zone);
  }
  if (lifetime) query.set('history', 'all');
  return `${base}/api/v1/venues/${encodeURIComponent(venueId)}/analytics/dishes?${query}`;
}

function matchesRange(
  report: OwnerDishReport,
  range: OwnerReportRangeRequest | undefined,
  lifetime: boolean,
) {
  const isLifetime = report.report_metadata.calculation_version === OWNER_REPORT_LIFETIME_VERSION;
  if (lifetime || isLifetime) return lifetime === isLifetime && !range;
  const version = report.report_metadata.calculation_version;
  const isRange = isOwnerRangeVersion(version);
  if (!range) return !isRange;
  const expectedVersion =
    range.time_zone === OWNER_REPORT_TIME_ZONE
      ? OWNER_REPORT_PACIFIC_RANGE_VERSION
      : OWNER_REPORT_RANGE_VERSION;
  const current = report.summary?.periods.current;
  if (
    version !== expectedVersion ||
    !current ||
    Date.parse(current.start_time) !== Date.parse(range.start_time)
  ) {
    return false;
  }
  const requestedEnd = Date.parse(range.end_time);
  const end = Date.parse(current.end_time);
  // The server can clip the final selected day at the settled evidence cutoff (up to 25h on DST fall-back).
  const minEnd =
    range.time_zone === OWNER_REPORT_TIME_ZONE
      ? ownerReportMidnight(new Date(requestedEnd), -1).getTime()
      : requestedEnd - 86_400_000;
  return end <= requestedEnd && end >= minEnd;
}

export async function fetchOwnerReport({
  apiBase,
  venueId,
  accessToken,
  range,
  lifetime = false,
  fetch: doFetch = fetch,
  signal,
}: ReportRequest): Promise<ReportState> {
  if (!accessToken) return { kind: 'signed_out' };
  if (!UUID.test(venueId)) return { kind: 'invalid' };
  let response: Response;
  try {
    response = await doFetch(reportUrl(apiBase, venueId, range, lifetime), {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      // Reports are per owner and per restaurant: never reuse a cached copy.
      cache: 'no-store',
      credentials: 'omit',
      ...(signal ? { signal } : {}),
    });
  } catch {
    return { kind: 'error' };
  }
  if (response.status === 401) return { kind: 'signed_out' };
  if (response.status === 403) return { kind: 'denied' };
  if (response.status === 503) return { kind: 'unavailable' };
  if (!response.ok) return { kind: 'error' };
  let text: string;
  try {
    text = await response.text();
  } catch {
    return { kind: 'error' };
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { kind: 'invalid' };
  }
  const parsed = OwnerDishReportSchema.safeParse(body);
  // A report for another restaurant is never shown, even if it is otherwise valid.
  const production = apiBase.replace(/\/+$/, '') === PRODUCTION_OWNER_API_ORIGIN;
  if (
    !parsed.success ||
    parsed.data.venue_id.toLowerCase() !== venueId.toLowerCase() ||
    parsed.data.source !== (production ? 'production' : 'synthetic') ||
    !matchesRange(parsed.data, range, lifetime)
  ) {
    return { kind: 'invalid' };
  }
  const reference = response.headers.get('X-Owner-Report-Ref');
  const rangeLimit = response.headers.get('X-Owner-Report-Range-Max-Days');
  const rangeMaxDays = Number(rangeLimit);
  return {
    kind: 'ready',
    report: parsed.data,
    ...(/^[1-9][0-9]*$/.test(rangeLimit ?? '') && rangeMaxDays <= OWNER_REPORT_MAX_RANGE_DAYS
      ? { rangeMaxDays }
      : {}),
    ...(reference && reference.length <= 2048 && /^[\x21-\x7e]+$/.test(reference)
      ? { reference }
      : {}),
  };
}

export type ReportExport =
  | { kind: 'ready'; csv: Blob; filename: string }
  | Exclude<ReportState, { kind: 'ready' } | { kind: 'loading' }>;

// Dish Performance CSV: the existing owner-only export endpoint, read with the owner's token (never a
// token in a link). The filename follows the server's owner-report-<venue>-<date>.csv pattern.
export async function fetchOwnerReportCsv({
  apiBase,
  venueId,
  accessToken,
  fetch: doFetch = fetch,
  range,
  signal,
  now = new Date(),
}: ReportRequest & { now?: Date }): Promise<ReportExport> {
  if (!accessToken) return { kind: 'signed_out' };
  if (!UUID.test(venueId)) return { kind: 'invalid' };
  const url = reportUrl(apiBase, venueId, range).replace(
    '/analytics/dishes?',
    '/analytics/dishes/export?',
  );
  let response: Response;
  try {
    response = await doFetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'text/csv' },
      cache: 'no-store',
      credentials: 'omit',
      ...(signal ? { signal } : {}),
    });
  } catch {
    return { kind: 'error' };
  }
  if (response.status === 401) return { kind: 'signed_out' };
  if (response.status === 403) return { kind: 'denied' };
  if (response.status === 503) return { kind: 'unavailable' };
  if (!response.ok || !(response.headers.get('Content-Type') ?? '').startsWith('text/csv'))
    return { kind: 'error' };
  let csv: Blob;
  try {
    csv = await response.blob();
  } catch {
    return { kind: 'error' };
  }
  const venue = venueId.toLowerCase().replace(/[^a-z0-9-]/g, '');
  return {
    kind: 'ready',
    csv,
    filename: `owner-report-${venue}-${now.toISOString().slice(0, 10)}.csv`,
  };
}
