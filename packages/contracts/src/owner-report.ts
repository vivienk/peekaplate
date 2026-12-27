import { z } from 'zod';

// ADR 0015 (D1): suppress behavioral cells below ten eligible sessions.
export const PRIVACY_FLOOR_SESSIONS = 10;
export const OWNER_REPORT_RANGE_VERSION = 'owner.utc-range.v1';
export const OWNER_REPORT_PACIFIC_RANGE_VERSION = 'owner.sf-range.v1';
export const OWNER_REPORT_LIFETIME_VERSION = 'owner.lifetime.v1';
export const OWNER_REPORT_MAX_RANGE_DAYS = 180;
export const OWNER_REPORT_TIME_ZONE = 'America/Los_Angeles';

const UTC_DAY_MS = 86_400_000;
const MAX_RANGE_MS = OWNER_REPORT_MAX_RANGE_DAYS * UTC_DAY_MS;
const UTC_MIDNIGHT_PATTERN = /T00:00(?::00(?:\.0+)?)?Z$/;
const ISO_DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const dayFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: OWNER_REPORT_TIME_ZONE,
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  hourCycle: 'h23',
});

function ownerReportDateParts(time: Date) {
  const parts = Object.fromEntries(
    dayFormat.formatToParts(time).map((part) => [part.type, part.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
  };
}

function pacificMidnightFromYmd(year: number, month: number, day: number, dayOffset = 0): Date {
  // 08:00 UTC is midnight or 01:00 Pacific, before either DST transition.
  const candidate = new Date(Date.UTC(year, month - 1, day + dayOffset, 8));
  const { hour } = ownerReportDateParts(candidate);
  return new Date(candidate.getTime() - hour * 3_600_000);
}

/** Exact UTC instant for 00:00 in America/Los_Angeles on the Pacific calendar day of `time` + `dayOffset`. */
export function ownerReportMidnight(time: Date, dayOffset = 0): Date {
  const { year, month, day } = ownerReportDateParts(time);
  return pacificMidnightFromYmd(year, month, day, dayOffset);
}

/** Pacific calendar day (`YYYY-MM-DD` in America/Los_Angeles) for `time`. */
export function ownerReportCalendarDay(time: Date): string {
  const { year, month, day } = ownerReportDateParts(time);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Parses an explicit `YYYY-MM-DD` Pacific calendar day to its midnight UTC instant. */
export function ownerReportDayMidnight(isoDay: string, dayOffset = 0): Date | null {
  const match = ISO_DAY_PATTERN.exec(isoDay);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    !Number.isFinite(utcCheck.getTime()) ||
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return null;
  }
  return pacificMidnightFromYmd(year, month, day, dayOffset);
}

/** Exact number of Pacific calendar days between two Pacific midnights, accounting for 23h/25h DST days. */
export function ownerReportPacificDayCount(start: Date, end: Date): number | null {
  if (
    !Number.isFinite(start.getTime()) ||
    !Number.isFinite(end.getTime()) ||
    start.getTime() !== ownerReportMidnight(start).getTime() ||
    end.getTime() !== ownerReportMidnight(end).getTime() ||
    end.getTime() <= start.getTime()
  ) {
    return null;
  }
  const days = Math.round(
    (Date.parse(ownerReportCalendarDay(end)) - Date.parse(ownerReportCalendarDay(start))) /
      UTC_DAY_MS,
  );
  return days > 0 ? days : null;
}

/** Sunday 00:00 in America/Los_Angeles for the Pacific week containing `time` + `weekOffset`. */
export function ownerReportWeekStart(time: Date, weekOffset = 0): Date {
  const { year, month, day } = ownerReportDateParts(time);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return pacificMidnightFromYmd(year, month, day, -weekday + weekOffset * 7);
}

/** First day of the Pacific month at 00:00 in America/Los_Angeles for `time` + `monthOffset`. */
export function ownerReportMonthStart(time: Date, monthOffset = 0): Date {
  const { year, month } = ownerReportDateParts(time);
  return pacificMidnightFromYmd(year, month + monthOffset, 1, 0);
}

const utcMidnight = z.iso
  .datetime()
  .refine((value) => UTC_MIDNIGHT_PATTERN.test(value), {
    message: 'Report range dates must be UTC midnights',
  })
  .transform((value) => new Date(value).toISOString());
export const OwnerReportLifetimeStartSchema = utcMidnight;
export type OwnerReportLifetimeRequest = { start_time?: string };

export const OwnerReportRangeRequestSchema = z
  .strictObject({
    start_time: z.iso.datetime(),
    end_time: z.iso.datetime(),
    time_zone: z.literal(OWNER_REPORT_TIME_ZONE).optional(),
  })
  .superRefine(({ start_time, end_time, time_zone }, ctx) => {
    const startMs = Date.parse(start_time);
    const endMs = Date.parse(end_time);
    if (time_zone === OWNER_REPORT_TIME_ZONE) {
      const start = new Date(startMs);
      const end = new Date(endMs);
      if (
        startMs !== ownerReportMidnight(start).getTime() ||
        endMs !== ownerReportMidnight(end).getTime()
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'Pacific report range dates must be America/Los_Angeles midnights',
        });
        return;
      }
      const days = ownerReportPacificDayCount(start, end);
      if (!days || days < 1 || days > OWNER_REPORT_MAX_RANGE_DAYS) {
        ctx.addIssue({
          code: 'custom',
          message: 'Report range must be positive and within the maximum number of days',
        });
      }
      return;
    }
    if (!UTC_MIDNIGHT_PATTERN.test(start_time) || !UTC_MIDNIGHT_PATTERN.test(end_time)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Report range dates must be UTC midnights',
      });
      return;
    }
    const duration = endMs - startMs;
    if (!(duration > 0 && duration <= MAX_RANGE_MS)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Report range must be positive and within the maximum number of days',
      });
    }
  })
  .transform(({ start_time, end_time, time_zone }) => ({
    start_time: new Date(start_time).toISOString(),
    end_time: new Date(end_time).toISOString(),
    ...(time_zone ? { time_zone } : {}),
  }));
export type OwnerReportRangeRequest = z.infer<typeof OwnerReportRangeRequestSchema>;

/** The Overview's completed-week presets. Both end before the current UTC day. */
export function ownerCompletedUtcWeek(
  preset: 'last-week' | 'last-7',
  now: Date,
): OwnerReportRangeRequest {
  const end = new Date(Math.floor(now.getTime() / UTC_DAY_MS) * UTC_DAY_MS);
  if (preset === 'last-week') end.setUTCDate(end.getUTCDate() - end.getUTCDay());
  return {
    start_time: new Date(end.getTime() - 7 * UTC_DAY_MS).toISOString(),
    end_time: end.toISOString(),
  };
}

/** The Overview's completed-week presets in America/Los_Angeles. Both end before the current Pacific day. */
export function ownerCompletedPacificWeek(
  preset: 'last-week' | 'last-7',
  now: Date,
): OwnerReportRangeRequest {
  const end = preset === 'last-week' ? ownerReportWeekStart(now, 0) : ownerReportMidnight(now, 0);
  const start = ownerReportMidnight(end, -7);
  return {
    start_time: start.toISOString(),
    end_time: end.toISOString(),
    time_zone: OWNER_REPORT_TIME_ZONE,
  };
}

/** The full Pacific calendar-day range request for today in America/Los_Angeles. */
export function ownerPacificTodayRange(now: Date): OwnerReportRangeRequest {
  return {
    start_time: ownerReportMidnight(now, 0).toISOString(),
    end_time: ownerReportMidnight(now, 1).toISOString(),
    time_zone: OWNER_REPORT_TIME_ZONE,
  };
}

const MetricStatusSchema = z.enum([
  'NORMAL',
  'VALID_ZERO',
  'NOT_MEASURABLE',
  'SUPPRESSED',
  'MISSING',
  'STALE',
  'EVIDENCE_CHECK_FAILED',
]);

// A metric value shows a number only when its status allows one: NORMAL (any allowed value) or
// VALID_ZERO (exactly 0). Every other status must carry null, so a hidden cell never leaks a value.
type MetricValue = { value: number | null; status: z.infer<typeof MetricStatusSchema> };
const valueMatchesStatus = (data: MetricValue) => {
  if (data.status === 'NORMAL') return data.value !== null;
  if (data.status === 'VALID_ZERO') return data.value === 0;
  return data.value === null;
};
const VALUE_MESSAGE = 'Value must be null unless status is NORMAL, and exactly 0 for VALID_ZERO';
const shows = (status: string) => status === 'NORMAL' || status === 'VALID_ZERO';

export function visibleOwnerReportCount(cell: MetricValue): number | null {
  return shows(cell.status) && cell.value !== null && Number.isSafeInteger(cell.value)
    ? cell.value
    : null;
}

const metric = (value: z.ZodNumber) =>
  z
    .strictObject({ value: value.nullable(), status: MetricStatusSchema })
    .refine(valueMatchesStatus, { message: VALUE_MESSAGE });

// The report API's internal rate or average also carries eligible_sessions. For a rate, the distinct eligible
// sessions in its denominator; for an average, the distinct sessions that supplied a valid
// measurement. Sessions are counted, never events or openings. These counts never reach owners:
// toOwnerReport() removes them, and the owner schema rejects them.
const cohortMetric = (value: z.ZodNumber) =>
  z
    .strictObject({
      value: value.nullable(),
      status: MetricStatusSchema,
      eligible_sessions: z.number().int().nonnegative(),
    })
    .refine(valueMatchesStatus, { message: VALUE_MESSAGE });

// Whole-number counts.
const count = () => metric(z.number().int().nonnegative());
// Fractions from 0 to 1.
const rateValue = () => z.number().min(0).max(1);

// Implementation plan, "Average time interacting": total active time / completed timed openings,
// in seconds with decimals (the plan's example is 25/3 = 8.33). Each opening is capped at five
// minutes, so the average cannot exceed 300. A median is a different metric (ADR 0015) and would
// be its own field once its aggregation rules are pinned.
export const MAX_AVERAGE_ACTIVE_SECONDS = 300;
const averageValue = () => z.number().min(0).max(MAX_AVERAGE_ACTIVE_SECONDS);

const summaryWindow = z.strictObject({ start_time: z.iso.datetime(), end_time: z.iso.datetime() });
const unavailableSummaryMetric = z.strictObject({ value: z.null(), status: z.literal('MISSING') });
const summaryCount = (allowSmallCounts: boolean) =>
  count().refine(
    (cell) =>
      allowSmallCounts ||
      !shows(cell.status) ||
      (cell.value !== null && cell.value >= PRIVACY_FLOOR_SESSIONS),
    { message: 'A visible summary count must meet the ten-session floor' },
  );
const summaryMetrics = (
  allowSmallCounts: boolean,
  allowSmallPortions: boolean,
  includePortions: boolean,
) =>
  z.strictObject({
    menu_sessions: summaryCount(allowSmallCounts),
    dish_opens: summaryCount(allowSmallCounts),
    avg_interaction_time_seconds: metric(averageValue()),
    portion_previews_shown: includePortions
      ? summaryCount(allowSmallPortions)
      : unavailableSummaryMetric,
    verified_orders: unavailableSummaryMetric,
  });
function summarySchema(
  allowSmallCounts: boolean,
  allowSmallPortions = false,
  maxBuckets = 2,
  includePortions = allowSmallCounts,
  pacificBuckets = false,
) {
  const buckets = z.array(summaryWindow.extend({ opens: summaryCount(allowSmallCounts) })).min(1);
  return z
    .strictObject({
      periods: z.strictObject({ current: summaryWindow, baseline: summaryWindow }),
      current: summaryMetrics(allowSmallCounts, allowSmallPortions, includePortions),
      baseline: summaryMetrics(allowSmallCounts, allowSmallPortions, includePortions),
      daily_opens: z
        .strictObject({
          current: buckets.max(maxBuckets),
          // Across DST, the preceding equal-duration interval can touch one extra date.
          baseline: buckets.max(pacificBuckets ? maxBuckets + 1 : maxBuckets),
        })
        .optional(),
    })
    .superRefine((summary, ctx) => {
      if (!summary.daily_opens) return;
      for (const period of ['current', 'baseline'] as const) {
        const buckets = summary.daily_opens[period];
        let cursor = Date.parse(summary.periods[period].start_time);
        const end = Date.parse(summary.periods[period].end_time);
        for (const bucket of buckets) {
          const nextMidnight = pacificBuckets
            ? ownerReportMidnight(new Date(cursor), 1).getTime()
            : Math.floor(cursor / UTC_DAY_MS) * UTC_DAY_MS + UTC_DAY_MS;
          if (
            Date.parse(bucket.start_time) !== cursor ||
            Date.parse(bucket.end_time) !== Math.min(nextMidnight, end) ||
            cursor >= end
          )
            ctx.addIssue({
              code: 'custom',
              path: ['daily_opens', period],
              message: pacificBuckets
                ? 'Daily buckets must cover clipped Pacific days in the report period'
                : 'Daily buckets must cover clipped UTC days in the report period',
            });
          cursor = Date.parse(bucket.end_time);
        }
        if (cursor !== end)
          ctx.addIssue({
            code: 'custom',
            path: ['daily_opens', period],
            message: 'Daily buckets must cover the whole period',
          });
        if (
          buckets.some((bucket) => bucket.opens.status === 'SUPPRESSED') &&
          (buckets.some((bucket) => bucket.opens.value !== null) ||
            Object.values(summary[period]).some((cell) => cell.value !== null))
        )
          ctx.addIssue({
            code: 'custom',
            path: ['daily_opens', period],
            message:
              'Protected daily buckets require complementary suppression of the series and totals',
          });
      }
    });
}
export const OwnerReportSummarySchema = summarySchema(false);
export const OwnerReportRangeSummarySchema = summarySchema(true, true, OWNER_REPORT_MAX_RANGE_DAYS);
export const OwnerReportPacificRangeSummarySchema = summarySchema(
  true,
  true,
  OWNER_REPORT_MAX_RANGE_DAYS,
  true,
  true,
);
export const ProductionBatchSummarySchema = summarySchema(true);
export const ProductionDaySummarySchema = summarySchema(true, true);
export const OWNER_PRODUCTION_BATCH_VERSION = 'production.batch.v1';
export const OWNER_PRODUCTION_DAY_VERSION = 'production.sf-day.v1';
export const OWNER_PRODUCTION_TODAY_VERSION = 'production.sf-today.v1';

export function isOwnerProductionCalendarVersion(version?: string): boolean {
  return version === OWNER_PRODUCTION_DAY_VERSION || version === OWNER_PRODUCTION_TODAY_VERSION;
}

export function isOwnerRangeVersion(version?: string): boolean {
  return version === OWNER_REPORT_RANGE_VERSION || version === OWNER_REPORT_PACIFIC_RANGE_VERSION;
}

export function isOwnerPacificDisplayVersion(version?: string): boolean {
  return (
    isOwnerProductionCalendarVersion(version) || version === OWNER_REPORT_PACIFIC_RANGE_VERSION
  );
}

export function ownerReportDisplayTimeZone(
  version?: string,
): typeof OWNER_REPORT_TIME_ZONE | 'UTC' {
  return isOwnerPacificDisplayVersion(version) ? OWNER_REPORT_TIME_ZONE : 'UTC';
}
export type OwnerReportSummary = z.infer<typeof OwnerReportSummarySchema>;

// The rates and the average: the metrics whose own cohort is checked against the floor.
export const COHORT_METRICS = [
  'avg_interaction_time_seconds',
  'timing_coverage',
  'open_rate',
  'engagement_rate',
  'save_rate',
] as const;

const COMPLEMENTARY_SUPPRESSION_METRICS = [
  'avg_interaction_time_seconds',
  'timing_coverage',
  'open_rate',
] as const;

function isProductionDay(report: {
  source: string;
  report_metadata: { calculation_version: string };
}) {
  return (
    report.source === 'production' &&
    isOwnerProductionCalendarVersion(report.report_metadata.calculation_version)
  );
}

function reportSchema<Rate extends z.ZodType<MetricValue>, Average extends z.ZodType<MetricValue>>(
  rate: () => Rate,
  average: () => Average,
  checkCohorts: boolean,
) {
  return z
    .strictObject({
      schema_version: z.literal('owner_report.v1'),
      venue_id: z.uuid(),
      source: z.enum(['synthetic', 'production']),
      summary: z
        .union([
          ProductionDaySummarySchema,
          OwnerReportRangeSummarySchema,
          OwnerReportPacificRangeSummarySchema,
        ])
        .optional(),
      report_metadata: z.strictObject({
        calculation_version: z.string(),
        generated_at: z.iso.datetime(),
        date_window: z
          .strictObject({
            start_time: z.iso.datetime(),
            end_time: z.iso.datetime(),
            duration_hours: z.number().int().nonnegative(),
          })
          .refine(
            (window) =>
              new Date(window.end_time).getTime() >= new Date(window.start_time).getTime(),
            { message: 'End time cannot be before start time' },
          ),
        coverage: z
          .strictObject({
            total_dishes_monitored: z.number().int().nonnegative(),
            measurable_dishes_count: z.number().int().nonnegative(),
          })
          .refine((cov) => cov.measurable_dishes_count <= cov.total_dishes_monitored, {
            message: 'Measurable count cannot exceed total monitored dishes',
          }),
        freshness: z.strictObject({
          last_event_ingested_at: z.iso.datetime().nullable(),
          // Null means pipeline evidence is insufficient to verify freshness.
          is_stale: z.boolean().nullable(),
        }),
        report_status: z.enum(['NORMAL', 'EMPTY', 'STALE', 'ERROR']),
      }),
      dishes: z
        .array(
          z
            .strictObject({
              dish_id: z.uuid(),
              name: z.string().min(1),
              evidence_state: z.enum(['NORMAL', 'SUPPRESSED', 'NOT_MEASURABLE']),
              metrics: z.strictObject({
                active_sessions: count(),
                avg_interaction_time_seconds: average(),
                timing_coverage: rate(),
                open_rate: rate(),
                engagement_rate: rate(),
                save_rate: rate(),
              }),
              display_actions: z
                .strictObject({
                  portion_previews_shown: count().optional(),
                  comparisons_started: count().optional(),
                })
                .optional(),
            })
            .superRefine((dish, ctx) => {
              const sessions = dish.metrics.active_sessions;
              // A proven open or display action can have no eligible card exposure.
              const complementarySuppression =
                !checkCohorts &&
                sessions.status === 'SUPPRESSED' &&
                dish.evidence_state === 'NORMAL' &&
                COMPLEMENTARY_SUPPRESSION_METRICS.every((name) =>
                  Object.entries(dish.metrics).some(
                    ([metricName, metric]) => metricName === name && metric.status === 'SUPPRESSED',
                  ),
                );
              // The serializer may hide these cells while retaining independently safe cohorts.
              if (!shows(sessions.status) && !complementarySuppression) {
                for (const [name, value] of Object.entries(dish.metrics)) {
                  if (shows(value.status)) {
                    ctx.addIssue({
                      code: 'custom',
                      path: ['metrics', name, 'status'],
                      message:
                        'Metrics cannot show values unless active sessions meet the privacy floor',
                    });
                  }
                }
              }
              // A zero denominator (no eligible sessions) is NOT_MEASURABLE, never 0% and never a
              // suppressed value (implementation plan; ADR 0015). On a dish below the floor every
              // metric stays SUPPRESSED instead, since "not measurable" would itself reveal the zero.
              if (checkCohorts && shows(sessions.status)) {
                for (const name of COHORT_METRICS) {
                  const cells = dish.metrics as Record<
                    string,
                    MetricValue & { eligible_sessions?: number }
                  >;
                  const cell = cells[name];
                  if (!cell) continue;
                  if (
                    cell.eligible_sessions === 0 &&
                    (shows(cell.status) || cell.status === 'SUPPRESSED')
                  ) {
                    ctx.addIssue({
                      code: 'custom',
                      path: ['metrics', name, 'status'],
                      message: 'No eligible sessions: a zero denominator is NOT_MEASURABLE',
                    });
                  }
                }
              }
            }),
        )
        .refine(
          (dishes_list) =>
            dishes_list.every((dish) => {
              if (dish.evidence_state === 'SUPPRESSED') {
                return Object.values(dish.metrics).every(
                  (m) => m.status === 'SUPPRESSED' && m.value === null,
                );
              }
              return true;
            }),
          { message: 'Suppressed dishes cannot have active or normal metric exposures' },
        ),
    })
    .superRefine((report, ctx) => {
      const metadata = report.report_metadata;
      const day = isProductionDay(report);
      const lifetime = metadata.calculation_version === OWNER_REPORT_LIFETIME_VERSION;
      const utcRange = metadata.calculation_version === OWNER_REPORT_RANGE_VERSION;
      const pacificRange = metadata.calculation_version === OWNER_REPORT_PACIFIC_RANGE_VERSION;
      const range = lifetime || utcRange || pacificRange;
      const today = day && metadata.calculation_version === OWNER_PRODUCTION_TODAY_VERSION;
      const batch =
        day ||
        (report.source === 'production' &&
          metadata.calculation_version === OWNER_PRODUCTION_BATCH_VERSION);
      const minimumSessions = day || range ? 1 : PRIVACY_FLOOR_SESSIONS;
      for (const [index, dish] of report.dishes.entries()) {
        const path = ['dishes', index] as const;
        const sessions = dish.metrics.active_sessions;
        if (sessions.status === 'NORMAL' && (sessions.value ?? 0) < minimumSessions) {
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'metrics', 'active_sessions', 'value'],
            message: 'Normal active sessions must be positive and meet the report minimum',
          });
        }
        if (!day && !range && sessions.status === 'VALID_ZERO') {
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'metrics', 'active_sessions', 'status'],
            message: 'Legacy reports do not expose zero active sessions',
          });
        }
        if (checkCohorts) {
          const metrics = dish.metrics as Record<
            string,
            MetricValue & { eligible_sessions?: number }
          >;
          for (const name of COHORT_METRICS) {
            const cell = metrics[name];
            if (
              cell?.eligible_sessions !== undefined &&
              shows(cell.status) &&
              cell.eligible_sessions < minimumSessions
            ) {
              ctx.addIssue({
                code: 'custom',
                path: [...path, 'metrics', name, 'status'],
                message: 'A visible rate or average must meet the report minimum',
              });
            }
          }
        }
        if (!day) {
          for (const [name, cell] of Object.entries(dish.display_actions ?? {})) {
            if (!summaryCount(false).safeParse(cell).success)
              ctx.addIssue({
                code: 'custom',
                path: [...path, 'display_actions', name],
                message: 'A visible legacy display-action count must meet the ten-session floor',
              });
          }
        }
      }
      if (
        report.dishes.some(
          ({ display_actions, evidence_state }) =>
            display_actions !== undefined && (!batch || evidence_state !== 'NORMAL'),
        )
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['dishes'],
          message:
            'Display-action counts require a reportable dish in a completed production batch',
        });
      }
      if (
        range &&
        (metadata.freshness.is_stale !== null || metadata.freshness.last_event_ingested_at !== null)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['report_metadata', 'freshness'],
          message: 'Range report freshness requires separate evidence',
        });
      }
      if (
        metadata.report_status !== 'EMPTY' &&
        metadata.freshness.last_event_ingested_at === null &&
        !range &&
        (report.source !== 'production' || metadata.freshness.is_stale !== null)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['report_metadata', 'freshness', 'last_event_ingested_at'],
          message: 'A nonempty report requires an ingestion timestamp when freshness is known',
        });
      }
      const summary = report.summary;
      if (!summary) {
        if (day || range)
          ctx.addIssue({
            code: 'custom',
            path: ['summary'],
            message: 'Calendar and range reports require a summary',
          });
        return;
      }
      if (pacificRange && !OwnerReportPacificRangeSummarySchema.safeParse(summary).success)
        ctx.addIssue({
          code: 'custom',
          path: ['summary'],
          message: 'Pacific range totals and buckets must meet the range disclosure rules',
        });
      if ((lifetime || utcRange) && !OwnerReportRangeSummarySchema.safeParse(summary).success)
        ctx.addIssue({
          code: 'custom',
          path: ['summary'],
          message: 'Range totals and buckets must meet the range disclosure rules',
        });
      if (!batch && !range && !OwnerReportSummarySchema.safeParse(summary).success)
        ctx.addIssue({
          code: 'custom',
          path: ['summary'],
          message: 'Only the completed production batch can expose sub-ten restaurant totals',
        });
      if (batch && !day && !ProductionBatchSummarySchema.safeParse(summary).success)
        ctx.addIssue({
          code: 'custom',
          path: ['summary'],
          message: 'Legacy visible portion totals must meet the ten-session floor',
        });
      const at = Date.parse;
      const current = summary.periods.current;
      const baseline = summary.periods.baseline;
      const window = report.report_metadata.date_window;
      const start = at(current.start_time);
      const end = at(current.end_time);
      const validPacificInterval = () => {
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return false;
        const startMidnight = ownerReportMidnight(new Date(start)).getTime();
        if (start !== startMidnight) return false;
        const endMidnight = ownerReportMidnight(new Date(end)).getTime();
        if (end === endMidnight) {
          const days = ownerReportPacificDayCount(new Date(start), new Date(end));
          return (
            days !== null &&
            at(baseline.start_time) === ownerReportMidnight(new Date(start), -days).getTime()
          );
        }
        return end - start === at(baseline.end_time) - at(baseline.start_time);
      };
      const validInterval = day
        ? Number.isFinite(start) &&
          Number.isFinite(end) &&
          start === ownerReportMidnight(new Date(start)).getTime() &&
          end >= start &&
          end <= ownerReportMidnight(new Date(start), 1).getTime() &&
          at(baseline.start_time) === ownerReportMidnight(new Date(start), -1).getTime() &&
          at(metadata.generated_at) === end &&
          (summary.current.avg_interaction_time_seconds.status === 'MISSING' ||
            (today && end > start && at(window.start_time) === start)) &&
          (today || summary.current.portion_previews_shown.status === 'MISSING') &&
          !summary.daily_opens
        : lifetime
          ? end > start &&
            at(baseline.start_time) === start &&
            Object.values(summary.baseline).every((cell) => cell.status === 'MISSING')
          : pacificRange
            ? validPacificInterval()
            : end > start && end - start === at(baseline.end_time) - at(baseline.start_time);
      const dishPeriod = day && !today ? baseline : current;
      const dishStart = at(window.start_time);
      const validDishStart =
        today || range
          ? dishStart >= start && dishStart <= end
          : at(dishPeriod.start_time) === dishStart;
      const pacificRangeDays = pacificRange
        ? ownerReportPacificDayCount(
            new Date(start),
            end === ownerReportMidnight(new Date(end)).getTime()
              ? new Date(end)
              : ownerReportMidnight(new Date(end), 1),
          )
        : null;
      const validRange =
        !range ||
        (at(metadata.generated_at) === end &&
          (lifetime
            ? start % UTC_DAY_MS === 0 && summary.daily_opens === undefined
            : pacificRange
              ? pacificRangeDays !== null &&
                pacificRangeDays <= OWNER_REPORT_MAX_RANGE_DAYS &&
                summary.daily_opens !== undefined
              : start % UTC_DAY_MS === 0 &&
                end - start <= MAX_RANGE_MS &&
                summary.daily_opens !== undefined) &&
          (dishStart === start ||
            (summary.current.portion_previews_shown.status === 'MISSING' &&
              summary.baseline.portion_previews_shown.status === 'MISSING')));
      if (
        !validDishStart ||
        at(dishPeriod.end_time) !== at(window.end_time) ||
        at(baseline.end_time) !== start ||
        !validInterval ||
        !validRange
      )
        ctx.addIssue({
          code: 'custom',
          path: ['summary', 'periods'],
          message: 'Summary periods must match the report and its required adjacent baseline',
        });
      if (
        ['STALE', 'ERROR'].includes(report.report_metadata.report_status) &&
        [
          ...Object.values(summary.current),
          ...Object.values(summary.baseline),
          ...(summary.daily_opens
            ? [...summary.daily_opens.current, ...summary.daily_opens.baseline].map(
                (bucket) => bucket.opens,
              )
            : []),
        ].some((cell) => cell.value !== null)
      )
        ctx.addIssue({
          code: 'custom',
          path: ['summary'],
          message: 'Unusable report cannot expose summary values',
        });
    });
}

// What owners receive. It carries no cohort counts: a payload containing eligible_sessions is
// rejected as an unknown field.
export const OwnerDishReportSchema = reportSchema(
  () => metric(rateValue()),
  () => metric(averageValue()),
  false,
);

// Internal rates and averages keep their eligible_sessions for evidence validation.
export const InternalOwnerDishReportSchema = reportSchema(
  () => cohortMetric(rateValue()),
  () => cohortMetric(averageValue()),
  true,
);

export type OwnerDishReport = z.infer<typeof OwnerDishReportSchema>;
export type InternalOwnerDishReport = z.infer<typeof InternalOwnerDishReportSchema>;

// Checks the internal report, removes every eligible_sessions and checks the owner payload, so
// cohort counts can never be sent to an owner.
export function toOwnerReport(internal: unknown): OwnerDishReport {
  const report = InternalOwnerDishReportSchema.parse(internal);
  const singleSession =
    isProductionDay(report) ||
    isOwnerRangeVersion(report.report_metadata.calculation_version) ||
    report.report_metadata.calculation_version === OWNER_REPORT_LIFETIME_VERSION;
  return OwnerDishReportSchema.parse({
    ...report,
    dishes: report.dishes.map((dish) => {
      const hideTimingRelatedMetrics =
        dish.metrics.avg_interaction_time_seconds.eligible_sessions > 0 &&
        dish.metrics.avg_interaction_time_seconds.eligible_sessions < PRIVACY_FLOOR_SESSIONS;
      const hideSmallOpenedCohort =
        dish.metrics.engagement_rate.eligible_sessions > 0 &&
        dish.metrics.engagement_rate.eligible_sessions < PRIVACY_FLOOR_SESSIONS;
      const timingRelatedMetrics = new Set([
        'active_sessions',
        'avg_interaction_time_seconds',
        'timing_coverage',
        'open_rate',
      ]);

      return {
        ...dish,
        metrics: Object.fromEntries(
          Object.entries(dish.metrics).map(([name, { value, status }]) => [
            name,
            !singleSession &&
            (hideTimingRelatedMetrics || hideSmallOpenedCohort) &&
            timingRelatedMetrics.has(name)
              ? { value: null, status: 'SUPPRESSED' }
              : { value, status },
          ]),
        ),
      };
    }),
  });
}
