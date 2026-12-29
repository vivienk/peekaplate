import { z } from 'zod';
import { OwnerReportRangeSummarySchema, ownerReportPacificDayCount } from './owner-report';

export const OwnerAnalysisRequestSchema = z.strictObject({
  dishId: z.uuid(),
  goal: z.enum(['menu', 'engagement', 'crm']),
});
export const OwnerAnalysisMetricSchema = z.enum(['open_rate', 'engagement_rate', 'save_rate']);
export const OwnerAnalysisResultSchema = z
  .strictObject({
    schemaVersion: z.literal('owner-analysis.v1'),
    venueId: z.uuid(),
    dishId: z.uuid(),
    goal: OwnerAnalysisRequestSchema.shape.goal,
    source: z.enum(['synthetic', 'production']),
    reportSnapshot: z.string().regex(/^[a-f0-9]{64}$/),
    timeWindow: z.strictObject({ start: z.iso.datetime(), end: z.iso.datetime() }),
    status: z.enum(['review', 'abstained']),
    metric: OwnerAnalysisMetricSchema.nullable(),
    value: z.number().min(0).max(1).nullable(),
    reason: z.enum(['review_evidence', 'unusable_evidence', 'unsupported_goal', 'model_abstained']),
    approvalRequired: z.literal(true),
    allowedEffects: z.tuple([]),
  })
  .superRefine((value, ctx) => {
    if (Date.parse(value.timeWindow.start) >= Date.parse(value.timeWindow.end)) {
      ctx.addIssue({ code: 'custom', message: 'Invalid time window' });
    }
    if (
      value.status === 'review'
        ? value.metric === null || value.value === null || value.reason !== 'review_evidence'
        : value.metric !== null || value.value !== null || value.reason === 'review_evidence'
    ) {
      ctx.addIssue({ code: 'custom', message: 'Invalid analysis disposition' });
    }
  });
export type OwnerAnalysisRequest = z.infer<typeof OwnerAnalysisRequestSchema>;
export type OwnerAnalysisResult = z.infer<typeof OwnerAnalysisResultSchema>;

export const OWNER_REPORT_QUESTION_MAX_LENGTH = 400;

export const OwnerReportQuestionRequestSchema = z.strictObject({
  question: z.string().trim().min(1).max(OWNER_REPORT_QUESTION_MAX_LENGTH),
});
export const OWNER_REPORT_RECORDED_VISITS_MEDIA_TYPE =
  'application/vnd.peekaplate.reported-visits+json';
export const OWNER_REPORT_RECORDED_REPORT_MEDIA_TYPE =
  'application/vnd.peekaplate.recorded-report+json';
export const OWNER_REPORT_DATED_ANALYSIS_MEDIA_TYPE =
  'application/vnd.peekaplate.dated-analysis+json';

const questionWindow = z.strictObject({ start: z.iso.datetime(), end: z.iso.datetime() });
const answerPoint = z.strictObject({
  label: z.string().min(1).max(160),
  value: z.number().nonnegative(),
});

const questionReportScope = {
  schemaVersion: z.literal('owner-report-question.v1'),
  venueId: z.uuid(),
  source: z.enum(['synthetic', 'production']),
  reportSnapshot: z.string().regex(/^[a-f0-9]{64}$/),
  timeWindow: questionWindow,
  overview: z
    .discriminatedUnion('period', [
      z.strictObject({ period: z.literal('current') }),
      z.strictObject({ period: z.literal('baseline') }),
      z.strictObject({ period: z.literal('compare'), baselineWindow: questionWindow }),
    ])
    .optional(),
};

const metricAnswer = {
  metric: z.enum([
    'active_sessions',
    'open_rate',
    'avg_interaction_time_seconds',
    'timing_coverage',
    'save_rate',
    'engagement_rate',
    'portion_previews_shown',
    'comparisons_started',
    'dish_opens',
    'menu_sessions',
  ]),
  points: z.array(answerPoint).min(1).max(20),
  chart: z.boolean(),
};

export function validOwnerComparisonPeriods(
  current: { start: string; end: string },
  baseline: { start: string; end: string },
): boolean {
  const start = Date.parse(current.start);
  const end = Date.parse(current.end);
  const baselineStart = Date.parse(baseline.start);
  const baselineEnd = Date.parse(baseline.end);

  if (
    ![start, end, baselineStart, baselineEnd].every(Number.isFinite) ||
    end <= start ||
    baselineEnd <= baselineStart ||
    baselineEnd !== start
  ) {
    return false;
  }

  const currentDays = ownerReportPacificDayCount(new Date(start), new Date(end));

  if (currentDays !== null) {
    return (
      ownerReportPacificDayCount(new Date(baselineStart), new Date(baselineEnd)) === currentDays
    );
  }

  return baselineEnd - baselineStart === end - start;
}

export const OwnerReportQuestionResultSchema = z
  .discriminatedUnion('status', [
    z.strictObject({
      ...questionReportScope,
      ...metricAnswer,
      status: z.literal('answered'),
    }),
    z.strictObject({
      ...questionReportScope,
      ...metricAnswer,
      status: z.literal('reported_metric'),
    }),
    z.strictObject({
      ...questionReportScope,
      overview: z.undefined().optional(),
      status: z.literal('reported'),
      requested_period: z.literal('this_week'),
      metric: z.literal('active_sessions'),
      points: z
        .array(answerPoint.extend({ value: z.number().int().positive() }))
        .min(1)
        .max(20),
      chart: z.literal(false),
    }),
    z.strictObject({
      ...questionReportScope,
      overview: z.strictObject({ period: z.literal('current') }),
      status: z.literal('reported_week'),
      menu_sessions: z.number().int().nonnegative().nullable(),
      dish_opens: z.number().int().nonnegative().nullable(),
      points: z.array(answerPoint.extend({ value: z.number().int().positive() })).max(20),
      dishWindow: questionWindow.optional(),
    }),
    z.strictObject({
      ...questionReportScope,
      overview: z.discriminatedUnion('period', [
        z.strictObject({ period: z.literal('current') }),
        z.strictObject({
          period: z.literal('compare'),
          baselineWindow: questionWindow,
        }),
      ]),
      status: z.literal('reported_period'),
      metrics: OwnerReportRangeSummarySchema.shape.current,
      baselineMetrics: OwnerReportRangeSummarySchema.shape.baseline.optional(),
      focus: OwnerReportRangeSummarySchema.shape.current.keyof().optional(),
    }),
    z.strictObject({
      ...questionReportScope,
      overview: z.undefined().optional(),
      status: z.literal('reported_dishes'),
      dishIds: z.array(z.uuid()).min(1).max(20),
    }),
    z.strictObject({
      ...questionReportScope,
      overview: z.strictObject({ period: z.literal('current') }),
      status: z.literal('reported_trend'),
      days: OwnerReportRangeSummarySchema.shape.daily_opens.unwrap().shape.current,
    }),
    z.strictObject({
      ...questionReportScope,
      status: z.literal('abstained'),
      reason: z.enum(['unsupported_question', 'unusable_evidence']),
    }),
  ])
  .superRefine((result, context) => {
    const start = Date.parse(result.timeWindow.start);
    const end = Date.parse(result.timeWindow.end);
    if (start > end || (result.status !== 'abstained' && start === end)) {
      context.addIssue({ code: 'custom', path: ['timeWindow'], message: 'Invalid time window' });
    }
    if (
      result.status === 'reported_week' &&
      (Boolean(result.dishWindow) !== Boolean(result.points.length) ||
        (result.dishWindow &&
          (Date.parse(result.dishWindow.start) < start ||
            Date.parse(result.dishWindow.end) !== end ||
            Date.parse(result.dishWindow.start) >= end)) ||
        end - start !== 7 * 86_400_000 ||
        (result.menu_sessions === null && result.dish_opens === null && result.points.length === 0))
    ) {
      context.addIssue({
        code: 'custom',
        message: 'A weekly summary requires a complete week and visible metrics',
      });
    }
    if (
      result.status === 'reported_period' &&
      (result.overview.period === 'compare') !== Boolean(result.baselineMetrics)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['baselineMetrics'],
        message: 'Comparison responses require baseline metrics',
      });
    }
    if (result.overview?.period === 'compare') {
      const baseline = result.overview.baselineWindow;
      const baselineStart = Date.parse(baseline.start);
      const baselineEnd = Date.parse(baseline.end);

      if (
        result.status === 'reported_period' &&
        !validOwnerComparisonPeriods(result.timeWindow, baseline)
      ) {
        context.addIssue({
          code: 'custom',
          path: ['overview', 'baselineWindow'],
          message:
            'Comparison periods must be adjacent with matching calendar days or elapsed duration',
        });
      }
      if (
        baselineStart > baselineEnd ||
        (result.status !== 'abstained' && baselineStart === baselineEnd)
      ) {
        context.addIssue({
          code: 'custom',
          path: ['overview', 'baselineWindow'],
          message: 'Invalid baseline time window',
        });
      }
    }
    if (result.status === 'answered' || result.status === 'reported_metric') {
      const overviewMetric = result.metric === 'dish_opens' || result.metric === 'menu_sessions';
      if (
        overviewMetric !== Boolean(result.overview) ||
        (result.overview && result.points.length !== (result.overview.period === 'compare' ? 2 : 1))
      ) {
        context.addIssue({
          code: 'custom',
          path: ['overview'],
          message: 'Invalid Overview answer scope',
        });
      }
      const validValues = result.points.every(({ value }) => {
        switch (result.metric) {
          case 'active_sessions':
          case 'portion_previews_shown':
          case 'comparisons_started':
          case 'dish_opens':
          case 'menu_sessions':
            return Number.isSafeInteger(value);
          case 'avg_interaction_time_seconds':
            return value <= 300;
          default:
            return value <= 1;
        }
      });
      if (!validValues) {
        context.addIssue({ code: 'custom', path: ['points'], message: 'Invalid metric value' });
      }
    }
  });

export type OwnerReportQuestionRequest = z.infer<typeof OwnerReportQuestionRequestSchema>;
export type OwnerReportQuestionResult = z.infer<typeof OwnerReportQuestionResultSchema>;

// Model output never supplies owner-visible prose or executable actions.
export const OWNER_ANALYSIS_ACTIONS = {
  open_rate: 'Review the approved dish card and whether it clearly represents the dish.',
  engagement_rate: 'Review the approved dish details for clarity and completeness.',
  save_rate: 'Review whether the Save control is clear and useful to diners.',
} as const;
export const OWNER_ANALYSIS_LIMITATION =
  'Browsing activity does not establish purchases, customer retention, revenue, or the effect of a menu change. Review this suggestion before making changes.';
