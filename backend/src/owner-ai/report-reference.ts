import { createHash } from 'node:crypto';
import { canonicalJson } from '@peekaplate/contracts';
import {
  isOwnerProductionCalendarVersion,
  isOwnerRangeVersion,
  OWNER_PRODUCTION_BATCH_VERSION,
  OWNER_REPORT_LIFETIME_VERSION,
  OWNER_REPORT_PACIFIC_RANGE_VERSION,
  OWNER_REPORT_RANGE_VERSION,
  OWNER_REPORT_TIME_ZONE,
  type OwnerDishReport,
  OwnerReportLifetimeStartSchema,
  type OwnerReportRangeRequest,
  OwnerReportRangeRequestSchema,
} from '@peekaplate/contracts/owner-report';
import { jwtVerify, SignJWT } from 'jose';
import {
  latestOwnerReportBatchEnd,
  OWNER_BATCH_MS,
  ownerReportDayWindow,
} from '../owner-report-batches';
import { resolveOwnerReportRange } from '../owner-report-range';

export const OWNER_REPORT_REFERENCE_HEADER = 'X-Owner-Report-Ref';
const referenceLifetime = 60;
const issuer = 'peekaplate-api';
const audience = 'peekaplate-owner-report-analysis';

type ReportScope = { actorId: string; venueId: string };
type VerifiedReportReference = {
  anchor: Date;
  snapshot: string;
  displayActions?: true;
  range?: OwnerReportRangeRequest;
  lifetime?: { start_time: string };
};

export function ownerReportSnapshot(report: OwnerDishReport): string {
  return createHash('sha256')
    .update(
      canonicalJson({
        ...report,
        dishes: [...report.dishes].sort((a, b) => a.dish_id.localeCompare(b.dish_id)),
      }),
    )
    .digest('hex');
}

function signingKey(secret: string): Uint8Array {
  if (secret.length < 48 || !/^[\x21-\x7e]+$/.test(secret)) {
    throw new Error('Invalid owner report reference signing configuration');
  }
  return new TextEncoder().encode(secret);
}

export async function mintOwnerReportReference(
  report: OwnerDishReport,
  scope: ReportScope,
  secret: string,
  now: Date,
  displayActions = false,
  range?: OwnerReportRangeRequest,
  lifetime = false,
): Promise<string> {
  const anchor = now.getTime();
  const metadata = report.report_metadata;
  const expectedRangeVersion =
    range?.time_zone === OWNER_REPORT_TIME_ZONE
      ? OWNER_REPORT_PACIFIC_RANGE_VERSION
      : OWNER_REPORT_RANGE_VERSION;
  const rangeReport = isOwnerRangeVersion(metadata.calculation_version);
  const lifetimeReport = metadata.calculation_version === OWNER_REPORT_LIFETIME_VERSION;
  if (
    rangeReport !== (range !== undefined) ||
    (rangeReport && metadata.calculation_version !== expectedRangeVersion) ||
    lifetimeReport !== lifetime ||
    ((rangeReport || lifetime) && displayActions)
  ) {
    throw new Error('Invalid owner report reference scope');
  }
  const requestedRange =
    range === undefined ? undefined : OwnerReportRangeRequestSchema.parse(range);
  const effectiveRange = requestedRange ? resolveOwnerReportRange(requestedRange, now) : undefined;
  if (effectiveRange === null) throw new Error('Invalid owner report reference scope');
  const productionBatch =
    report.source === 'production' &&
    metadata.calculation_version === OWNER_PRODUCTION_BATCH_VERSION;
  const day =
    report.source === 'production' && isOwnerProductionCalendarVersion(metadata.calculation_version)
      ? ownerReportDayWindow(now)
      : undefined;
  const expectedEnd =
    effectiveRange?.end.getTime() ??
    day?.end.getTime() ??
    (productionBatch || lifetime ? latestOwnerReportBatchEnd(now) : anchor);
  const expectedStart =
    effectiveRange?.start.getTime() ??
    day?.start.getTime() ??
    (productionBatch ? expectedEnd - OWNER_BATCH_MS : undefined);
  const window =
    effectiveRange || day || lifetime ? report.summary?.periods.current : metadata.date_window;
  if (
    report.venue_id !== scope.venueId ||
    !window ||
    Date.parse(window.end_time) !== expectedEnd ||
    (expectedStart !== undefined && Date.parse(window.start_time) !== expectedStart) ||
    (effectiveRange &&
      (Date.parse(metadata.date_window.start_time) < effectiveRange.start.getTime() ||
        Date.parse(metadata.date_window.start_time) > effectiveRange.end.getTime() ||
        Date.parse(metadata.date_window.end_time) !== expectedEnd))
  ) {
    throw new Error('Invalid owner report reference scope');
  }
  const lifetimeStart = lifetime
    ? OwnerReportLifetimeStartSchema.parse(window.start_time)
    : undefined;
  const issued = Math.floor(anchor / 1000);
  return new SignJWT({
    version: lifetime ? 3 : requestedRange ? 2 : 1,
    venue: scope.venueId,
    source: report.source,
    anchor,
    snapshot: ownerReportSnapshot(report),
    ...(requestedRange ? { range: requestedRange } : {}),
    ...(lifetimeStart ? { lifetimeStart } : {}),
    ...(displayActions ? { displayActions: true } : {}),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(scope.actorId)
    .setIssuedAt(issued)
    .setExpirationTime(issued + referenceLifetime)
    .sign(signingKey(secret));
}

export async function readOwnerReportReference(
  token: string | undefined,
  scope: ReportScope,
  secret: string,
  now: Date,
  source: OwnerDishReport['source'],
): Promise<VerifiedReportReference | null> {
  if (!token || token.length > 2048) return null;
  try {
    const { payload } = await jwtVerify(token, signingKey(secret), {
      algorithms: ['HS256'],
      issuer,
      audience,
      currentDate: now,
      requiredClaims: ['sub', 'iat', 'exp'],
    });
    const { version, anchor, snapshot, displayActions, range, lifetimeStart } = payload;
    const parsedRange = version === 2 ? OwnerReportRangeRequestSchema.safeParse(range) : undefined;
    const requestedRange = parsedRange?.success ? parsedRange.data : undefined;
    const parsedLifetime =
      version === 3 ? OwnerReportLifetimeStartSchema.safeParse(lifetimeStart) : undefined;
    const historyStart = parsedLifetime?.success ? parsedLifetime.data : undefined;
    if (
      ![1, 2, 3].includes(Number(version)) ||
      (version === 2 ? !requestedRange : range !== undefined) ||
      (version === 3 ? !historyStart : lifetimeStart !== undefined) ||
      typeof version !== 'number' ||
      payload.sub !== scope.actorId ||
      payload.venue !== scope.venueId ||
      payload.source !== source ||
      typeof anchor !== 'number' ||
      !Number.isSafeInteger(anchor) ||
      anchor > now.getTime() ||
      payload.iat !== Math.floor(anchor / 1000) ||
      payload.exp !== payload.iat + referenceLifetime ||
      (displayActions !== undefined && displayActions !== true) ||
      ((requestedRange || historyStart) && displayActions !== undefined) ||
      typeof snapshot !== 'string' ||
      !/^[a-f0-9]{64}$/.test(snapshot)
    ) {
      return null;
    }
    const anchorDate = new Date(anchor);
    if (requestedRange && !resolveOwnerReportRange(requestedRange, anchorDate)) return null;
    if (historyStart && Date.parse(historyStart) >= latestOwnerReportBatchEnd(anchorDate))
      return null;
    return {
      anchor: anchorDate,
      snapshot,
      ...(displayActions ? { displayActions } : {}),
      ...(requestedRange ? { range: requestedRange } : {}),
      ...(historyStart ? { lifetime: { start_time: historyStart } } : {}),
    };
  } catch {
    return null;
  }
}
