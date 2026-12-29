import {
  type OwnerReportQuestionResult,
  OwnerReportQuestionResultSchema,
  validOwnerComparisonPeriods,
} from '@peekaplate/contracts/owner-analysis';
import { resolveOwnerQuestionPeriod } from '@peekaplate/contracts/owner-question-period';
import {
  isOwnerPacificDisplayVersion,
  isOwnerRangeVersion,
  OWNER_PRODUCTION_TODAY_VERSION,
  OWNER_REPORT_LIFETIME_VERSION,
  OWNER_REPORT_PACIFIC_RANGE_VERSION,
  OWNER_REPORT_RANGE_VERSION,
  OWNER_REPORT_TIME_ZONE,
  type OwnerDishReport,
  ownerCompletedPacificWeek,
  ownerCompletedUtcWeek,
  ownerReportMidnight,
  ownerReportWeekStart,
  visibleOwnerReportCount,
} from '@peekaplate/contracts/owner-report';

type Dish = OwnerDishReport['dishes'][number];
type Answer = Extract<OwnerReportQuestionResult, { status: 'answered' }>;
type MetricAnswerStatus = Answer['status'] | 'reported_metric';
type Refusal = Extract<OwnerReportQuestionResult, { status: 'abstained' }>;
type OverviewMetric = Extract<Answer['metric'], 'dish_opens' | 'menu_sessions'>;
type DishMetric = Exclude<Answer['metric'], OverviewMetric>;
type OverviewSelection = { metric: OverviewMetric; period: 'current' | 'baseline' | 'compare' };

const metricPhrases: readonly [DishMetric, RegExp][] = [
  ['open_rate', /\b(?:open|opening|view) rates?\b/gu],
  ['save_rate', /\b(?:save|saving|favorite|favourite) rates?\b/gu],
  ['engagement_rate', /\bengagement(?: rates?)?\b/gu],
  ['active_sessions', /\b(?:active sessions?|sessions?|(?:dish )?visits?)\b/gu],
  ['timing_coverage', /\b(?:interaction )?timing coverage\b/gu],
  [
    'avg_interaction_time_seconds',
    /\b(?:avg|average) (?:dish )?(?:(?:interaction|active) (?:time|duration)|time(?: interacting| spent)?)(?: in seconds)?\b/gu,
  ],
  ['portion_previews_shown', /\b(?:(?:2 5d )?portion|2 5d) previews?(?: shown| viewed)?\b/gu],
  ['comparisons_started', /\b(?:comparisons?(?: started| starts?)?|compare starts?)\b/gu],
];
const chartRequestPrefix = /^(?:can|could|would) you (?:please )?/;
const chartPrefix =
  /^(?:please )?(?:(?:(?:show(?: me)?|make|draw|create|generate|give(?: me)?) (?:a |the )?)?(?:bar )?(?:chart|graph)|plot|visualize) (?:of |for )?/;
const chartSuffix =
  / (?:and |as |in )(?:(?:show )?(?:a |the )(?:bar )?(?:chart|graph)|(?:plot|chart|graph) (?:it|them))$/;
const readPrefix =
  /^(?:please )?(?:(?:what (?:is|are|was|were)|how many|show(?: me)?|give(?: me)?|tell(?: me)?) )?(?:the )?/;
const windowSuffix =
  / (?:in|for|during|on|from|using) (?:(?:this|the) (?:report|window|period|filter|dashboard)|the (?:current|displayed|selected) (?:report|window|period|filter|dashboard))$/;
const reportContextSuffix =
  / (?:in|for|during|on|from|using) (?:this|the(?: (?:displayed|selected))?) (?:report|filter|dashboard)$/;
const openingCount =
  /^(?:(?:total|restaurant wide|restaurant) )?(?:(?:dish )?(?:opens|openings|open(?:ing)? counts?)|times (?:(?:the )?dishes were|were (?:the )?dishes) opened)(?: (?:were|are) (?:recorded|logged))?$/;
const restaurantVisits =
  /^(?:restaurant(?: wide)? visits|menu (?:sessions|visits))(?: (?:were there|are there|did we (?:have|record|see|get)))?$/;
const implicitCurrentWindow = / this (?:report|window|period)$/;
const historicalWindow =
  / (?:in |for |over |during )?(?:the )?(yesterday|last week|past week|last 7 days|past 7 days)$/;
const previousWindow =
  / (?:in |for |during )?(?:the )?(?:previous|prior|preceding|last|baseline) (?:report|(?:report )?(?:window|period))$/;
const compareWindows =
  / (?:between |in |for )?(?:the )?(?:current|this)(?: (?:report|window|period))? (?:and|vs|versus|with|to) (?:the )?(?:previous|prior|preceding|last|baseline) (?:reports?|windows?|periods?)$/;
const comparePeriodPrefix =
  /^(?:the )?(?:current|this) and (?:previous|prior|preceding|last|baseline) /;
const compareWithPrevious = /^how (?:did|do) (?:our |the )?(.+) compare (?:with|to|against)$/;
const openingQualifier =
  / (?:(?:were|are) there|did (?:we|(?:my|our|the) restaurant) (?:have|record|see|get|log)|(?:across|for|in) (?:the|this|my|our)(?: whole)? restaurant)$/;
const maxPoints = 20;
const weeklyVisitLeader =
  /^(?:(?:what(?:s| is| was)?|which (?:is|was)) )?(?:the )?(?:(?:best|(?:most )?popular) (?:dish|food) (?:(?:in|for) )?this week|this week (?:best|(?:most )?popular) (?:dish|food))$|^which dish (?:had|got) (?:the )?most visits this week$/u;
const ranks: Readonly<Record<string, number>> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const dishReportPhrase =
  '(?:dish (?:report|summary|breakdown|performance)|(?:report|summary|breakdown) (?:of|on|for) (?:the )?dishes)';
const pastWeeklyDishReport = new RegExp(
  '^(?:(past|last) week ' +
    dishReportPhrase +
    '|' +
    dishReportPhrase +
    ' (?:for|over|during|from|in) (?:the )?(past|last) week)$',
);
const countMetrics = new Set<DishMetric>([
  'active_sessions',
  'portion_previews_shown',
  'comparisons_started',
]);

function normalize(text: string) {
  return text
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/\bwhat['’]s\b/gu, 'what is')
    .replace(/['’]s\b/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

type Selection = {
  metric: DishMetric;
  dishes: readonly Dish[];
  chart: boolean;
  rank?: { order: 'high' | 'low'; size: number };
};

function questionParts(question: string) {
  const prompt = question.replace(/^\s*(?:hi|hello|hey)(?:\s+peekaplate)?\s*[,!.:–—]\s*/iu, '');
  const input = normalize(prompt).replace(chartRequestPrefix, '');
  const text = input.replace(windowSuffix, '');
  const chart = chartPrefix.test(text) || chartSuffix.test(text);
  const subject = text.replace(chartPrefix, '').replace(chartSuffix, '');
  const query = subject.replace(windowSuffix, '');
  return {
    query,
    chart,
    explicitCurrentWindow:
      (input !== text && !reportContextSuffix.test(input)) ||
      (subject !== query && !reportContextSuffix.test(subject)),
  };
}

function isPacificTodaySummary(report: OwnerDishReport, now: Date): boolean {
  const { report_metadata: metadata, summary } = report;
  if (!summary || !isOwnerPacificDisplayVersion(metadata.calculation_version)) return false;
  const start = ownerReportMidnight(now).getTime();
  const next = ownerReportMidnight(now, 1).getTime();
  return (
    Date.parse(summary.periods.current.start_time) === start &&
    Date.parse(summary.periods.current.end_time) <= next
  );
}

function isPacificTodayDishWindow(report: OwnerDishReport, now: Date): boolean {
  const metadata = report.report_metadata;
  const todayStart = ownerReportMidnight(now).getTime();
  if (
    report.source === 'production' &&
    metadata.calculation_version === OWNER_PRODUCTION_TODAY_VERSION
  ) {
    return ownerReportMidnight(new Date(metadata.date_window.start_time)).getTime() === todayStart;
  }
  return (
    metadata.calculation_version === OWNER_REPORT_PACIFIC_RANGE_VERSION &&
    isPacificTodaySummary(report, now) &&
    ownerReportMidnight(new Date(metadata.date_window.start_time)).getTime() === todayStart
  );
}

function useMatchingHistoricalWindow(
  parts: ReturnType<typeof questionParts>,
  report: OwnerDishReport,
  now: Date,
): ReturnType<typeof questionParts> {
  const match = historicalWindow.exec(parts.query);
  const current = report.summary?.periods.current;
  const version = report.report_metadata.calculation_version;
  if (!match || !current || !isOwnerRangeVersion(version)) return parts;

  const period = match[1];
  const pacific = version === OWNER_REPORT_PACIFIC_RANGE_VERSION;
  const end = pacific
    ? ownerReportMidnight(now)
    : (() => {
        const utcEnd = new Date(now);
        utcEnd.setUTCHours(0, 0, 0, 0);
        return utcEnd;
      })();
  const expected =
    period === 'yesterday'
      ? {
          start_time: (pacific
            ? ownerReportMidnight(now, -1)
            : new Date(end.getTime() - 86_400_000)
          ).toISOString(),
          end_time: end.toISOString(),
        }
      : (pacific ? ownerCompletedPacificWeek : ownerCompletedUtcWeek)(
          period === 'last week' ? 'last-week' : 'last-7',
          now,
        );
  if (
    Date.parse(current.start_time) !== Date.parse(expected.start_time) ||
    Date.parse(current.end_time) !== Date.parse(expected.end_time)
  )
    return parts;

  const scoped = questionParts(parts.query.slice(0, match.index));
  return { ...scoped, chart: parts.chart || scoped.chart, explicitCurrentWindow: true };
}

function recordedWeeklyLeaders(report: OwnerDishReport, now: Date): Answer['points'] {
  const metadata = report.report_metadata;
  const weekStart = isOwnerPacificDisplayVersion(metadata.calculation_version)
    ? ownerReportWeekStart(now)
    : (() => {
        const start = new Date(now);
        start.setUTCHours(0, 0, 0, 0);
        start.setUTCDate(start.getUTCDate() - start.getUTCDay());
        return start;
      })();
  const { start_time, end_time } = metadata.date_window;
  if (
    metadata.report_status !== 'NORMAL' ||
    metadata.freshness.is_stale === true ||
    Date.parse(metadata.generated_at) > now.getTime() ||
    Date.parse(start_time) < weekStart.getTime() ||
    Date.parse(end_time) > now.getTime() ||
    Date.parse(start_time) >= Date.parse(end_time)
  ) {
    return [];
  }
  const points: Answer['points'] = [];
  let highest = 0;
  const labels = new Set<string>();
  for (const dish of report.dishes) {
    const { status, value } = dish.metrics.active_sessions;
    if (dish.evidence_state !== 'NORMAL' || status !== 'NORMAL' || value === null || value <= 0)
      continue;
    const label = normalize(dish.name);
    if (labels.has(label)) return [];
    labels.add(label);
    if (value < highest) continue;
    if (value > highest) points.length = 0;
    highest = value;
    points.push({ label: dish.name, value });
  }
  return points.sort((left, right) => left.label.localeCompare(right.label));
}

function overviewSelection({
  query,
  explicitCurrentWindow,
}: ReturnType<typeof questionParts>): OverviewSelection | null {
  const text = query.replace(readPrefix, '');
  let period: OverviewSelection['period'] = 'current';
  let subject = text;
  if (text.startsWith('compare ')) {
    const comparison = text.slice('compare '.length).replace(/^the /, '');
    const betweenWindows = comparison.replace(compareWindows, '');
    subject =
      betweenWindows === comparison ? comparison.replace(comparePeriodPrefix, '') : betweenWindows;
    if (subject === comparison) return null;
    period = 'compare';
  } else {
    const beforePreviousWindow = text.replace(previousWindow, '');
    if (beforePreviousWindow !== text) {
      const comparisonMetric = compareWithPrevious.exec(beforePreviousWindow)?.[1];
      subject = comparisonMetric ?? beforePreviousWindow;
      period = comparisonMetric ? 'compare' : 'baseline';
    }
  }
  if (explicitCurrentWindow && period !== 'current') return null;
  const visitsSubject = period === 'current' ? subject.replace(implicitCurrentWindow, '') : subject;
  if (restaurantVisits.test(visitsSubject)) return { metric: 'menu_sessions', period };
  return openingCount.test(subject.replace(openingQualifier, ''))
    ? { metric: 'dish_opens', period }
    : null;
}

function interpretDishQuestion(
  question: string,
  { query, chart }: ReturnType<typeof questionParts>,
  report: OwnerDishReport,
  now: Date,
): Selection | null {
  if (isPacificTodayDishWindow(report, now)) {
    query = query.replace(/ (?:for )?today$/, '');
  }

  if (
    /^(?:(?:most )?popular (?:dish|food)|which dish (?:was|is) (?:the )?most popular)$/u.test(
      query.replace(readPrefix, ''),
    )
  ) {
    return {
      metric: 'active_sessions',
      dishes: report.dishes,
      chart,
      rank: { order: 'high', size: 1 },
    };
  }

  // Match whole names in longest-first order. Ambiguous names never select a row.
  const names = new Map<string, Dish | null>();
  for (const dish of report.dishes) {
    const name = normalize(dish.name);
    if (name && query.includes(name)) names.set(name, names.has(name) ? null : dish);
  }
  const mentions: Dish[] = [];
  for (const [name, dish] of [...names].sort(([left], [right]) => right.length - left.length)) {
    const match = new RegExp(`(^| )${name}(?= |$)`, 'gu');
    if (dish === null && match.test(query)) return null;
    query = query.replace(match, (_name, boundary: string) => {
      if (dish) mentions.push(dish);
      return `${boundary}@dish`;
    });
  }

  const usesVisitAlias = /\bvisits?\b/u.test(query);
  const matches = new Set<DishMetric>();
  for (const [metric, phrase] of metricPhrases) {
    query = query.replace(phrase, () => {
      matches.add(metric);
      return '@metric';
    });
  }
  if (matches.size !== 1) return null;
  const [metric] = matches;
  if (!metric) return null;
  query = query.replace(readPrefix, '');

  if (
    mentions.length === 1 &&
    (/^(?:@metric (?:for|of|on) (?:the )?@dish|@dish @metric)$/.test(query) ||
      (countMetrics.has(metric) && /^@metric did (?:the )?@dish (?:have|get)$/.test(query)))
  ) {
    return { metric, dishes: mentions, chart };
  }
  if (
    mentions.length === 2 &&
    mentions[0]?.dish_id !== mentions[1]?.dish_id &&
    (/^compar(?:e|ing) (?:the )?(?:@dish (?:and|with|to|vs|versus) @dish (?:by|on|for) (?:the )?@metric|@metric (?:of|for|between) @dish (?:and|with|vs|versus) @dish)$/.test(
      query,
    ) ||
      (chart && /^@metric (?:for|of) @dish (?:and|vs|versus) @dish$/.test(query)))
  ) {
    // The replacement pass ran longest-first, so recover the order the owner asked for.
    const input = ` ${normalize(question)} `;
    mentions.sort(
      (left, right) =>
        input.indexOf(` ${normalize(left.name)} `) - input.indexOf(` ${normalize(right.name)} `),
    );
    return { metric, dishes: mentions, chart };
  }
  if (mentions.length) return null;
  if (/^(?:compare )?@metric (?:by dish|(?:for|across|by) (?:all )?dishes)$/.test(query)) {
    return { metric, dishes: report.dishes, chart };
  }
  // Visits can also refer to restaurant totals, so it needs an explicit dish scope.
  if (chart && !usesVisitAlias && query === '@metric')
    return { metric, dishes: report.dishes, chart };
  const singleRank =
    /^which (?:dish(?:es)?|food|menu items?) (?:had|has|have|got|gets?|recorded|received|receives?) (?:the )?(highest|lowest|most|fewest|more|less|longest|shortest|greatest|smallest)(?: number of)? @metric$/.exec(
      query,
    );
  const groupRank =
    /^(?:the )?(top|bottom) (\d{1,2}|one|two|three|four|five) dishes? (?:by|for|with) @metric$/.exec(
      query,
    );
  const metricRank = usesVisitAlias
    ? null
    : /^(?:the )?(\d{1,2}|one|two|three|four|five) (highest|lowest) @metric$/.exec(query);
  if (!singleRank && !groupRank && !metricRank) return null;
  // "Number of" describes counts, not rates or durations.
  if (singleRank && query.includes(' number of @metric') && !countMetrics.has(metric)) return null;
  const quantity = groupRank?.[2] ?? metricRank?.[1] ?? 'one';
  const size = ranks[quantity] ?? Number(quantity);
  if (!Number.isInteger(size) || size < 1 || size > maxPoints) return null;
  const direction = singleRank?.[1] ?? groupRank?.[1] ?? metricRank?.[2];
  if (
    metric !== 'avg_interaction_time_seconds' &&
    /^(?:more|less|longest|shortest)$/.test(direction ?? '')
  )
    return null;
  const order = /^(?:lowest|bottom|fewest|less|shortest|smallest)$/.test(direction ?? '')
    ? 'low'
    : 'high';
  return { metric, dishes: report.dishes, chart, rank: { order, size } };
}

const toTimeWindow = (period: { start_time: string; end_time: string }) => ({
  start: period.start_time,
  end: period.end_time,
});
const usablePeriod = (window: ReturnType<typeof toTimeWindow>, now: Date) =>
  Date.parse(window.start) < Date.parse(window.end) && Date.parse(window.end) <= now.getTime();

function datedAnalysisQuestion(question: string) {
  const subject = normalize(question)
    .replace(chartRequestPrefix, '')
    .replace(
      /^(?:please )?(?:(?:give|show|make|draw|create|generate|provide)(?: me)? )?(?:an? |the )?/,
      '',
    )
    .replace(reportContextSuffix, '');
  if (
    /^how did (?:my|our|the) (?:restaurant|menu) (?:do|perform) (?:(?:in|for|over|during) (?:the )?(?:last|past) [+-]?\d+ days? )?compared (?:to|with|against) the previous period$/.test(
      subject,
    )
  )
    return { status: 'reported_period', comparison: true } as const;

  const overviewSubject = subject
    .replace(readPrefix, '')
    .replace(/^(?:total |restaurant wide )/, '')
    .replace(/ (?:overall|in total|across (?:my|our|the) (?:whole )?restaurant)$/, '');
  if (
    /^(?:(?:avg|average) (?:time interacting|interaction time|time spent)(?: in seconds)?|how long did diners interact on average)$/.test(
      overviewSubject,
    )
  )
    return { status: 'reported_period', focus: 'avg_interaction_time_seconds' } as const;
  if (
    /^(?:(?:2 5d|portion) previews?(?: shown)?|(?:times )?(?:diners|people) (?:used|opened|viewed) 2 5d)$/.test(
      overviewSubject,
    )
  )
    return { status: 'reported_period', focus: 'portion_previews_shown' } as const;
  if (
    /^how many orders did (?:my|our|the) restaurant receive,? and how much revenue did (?:i|we) generate$/.test(
      subject,
    )
  )
    return { status: 'reported_period', focus: 'verified_orders' } as const;

  if (
    /^(?:verified orders?(?: (?:were |are )?on record)?|verified order counts?)$/.test(
      overviewSubject,
    )
  )
    return { status: 'reported_period', focus: 'verified_orders' } as const;
  if (
    /^line (?:chart|graph)$/.test(subject) ||
    /^(?:line (?:chart|graph) (?:of |for )?|(?:daily |day by day )?(?:trend|breakdown) (?:of |for |in ))(?:restaurant wide )?(?:dish )?(?:opens|openings)$/.test(
      subject,
    ) ||
    /^(?:restaurant wide )?(?:dish )?(?:opens|openings) (?:over time|by day|(?:as|in) (?:a )?line (?:chart|graph))$/.test(
      subject,
    )
  )
    return { status: 'reported_trend' } as const;
  if (
    /^(?:analysis report|(?:menu|restaurant|activity|performance) (?:analysis|report|summary)|(?:summary|analysis|report) of (?:my |our |the )?(?:menu|restaurant|activity|performance|report)|summari[sz]e (?:my |our |the )?(?:menu|activity|report)|analy[sz]e (?:my |our |the )?(?:menu|activity|performance|report)|how did (?:my|our|the) menu (?:do|perform)|what happened|what data is available)$/.test(
      subject,
    )
  )
    return { status: 'reported_period' } as const;
  return null;
}

function readDatedAnalysis(
  report: OwnerDishReport,
  question: string,
  now: Date,
  base: Pick<Refusal, 'schemaVersion' | 'venueId' | 'source' | 'reportSnapshot' | 'timeWindow'>,
): OwnerReportQuestionResult | null {
  const { summary, report_metadata: metadata } = report;
  const requested = resolveOwnerQuestionPeriod(
    question,
    now,
    metadata.calculation_version === OWNER_REPORT_RANGE_VERSION ? 'UTC' : OWNER_REPORT_TIME_ZONE,
  );
  const selection = datedAnalysisQuestion(
    requested?.kind === 'range' || requested?.kind === 'today' ? requested.question : question,
  );
  if (!selection) return null;
  const { status } = selection;
  const decline = () =>
    OwnerReportQuestionResultSchema.parse({
      ...base,
      status: 'abstained',
      reason: 'unusable_evidence',
    });
  if (
    !summary ||
    metadata.report_status === 'ERROR' ||
    metadata.report_status === 'STALE' ||
    metadata.freshness.is_stale === true ||
    Date.parse(metadata.generated_at) > now.getTime()
  )
    return decline();
  const timeWindow = toTimeWindow(summary.periods.current);
  if (!usablePeriod(timeWindow, now) || requested?.kind === 'invalid') return decline();
  if (requested?.kind === 'today' && !isPacificTodaySummary(report, now)) return decline();
  if (
    requested?.kind === 'range' &&
    (Date.parse(timeWindow.start) !== Date.parse(requested.range.start_time) ||
      (Date.parse(requested.range.end_time) <= now.getTime()
        ? Date.parse(timeWindow.end) !== Date.parse(requested.range.end_time)
        : Date.parse(timeWindow.end) > Date.parse(requested.range.end_time)))
  )
    return decline();
  if ('comparison' in selection) {
    const baselineWindow = toTimeWindow(summary.periods.baseline);
    const currentStart = Date.parse(timeWindow.start);
    const currentEnd = Date.parse(timeWindow.end);
    const baselineStart = Date.parse(baselineWindow.start);
    const baselineEnd = Date.parse(baselineWindow.end);

    if (
      !usablePeriod(baselineWindow, now) ||
      baselineEnd !== currentStart ||
      (metadata.calculation_version === OWNER_REPORT_PACIFIC_RANGE_VERSION
        ? !validOwnerComparisonPeriods(timeWindow, baselineWindow)
        : baselineEnd - baselineStart !== currentEnd - currentStart) ||
      !Object.values(summary.current).some(({ value }) => value !== null) ||
      !Object.values(summary.baseline).some(({ value }) => value !== null)
    )
      return decline();

    const parsed = OwnerReportQuestionResultSchema.safeParse({
      ...base,
      timeWindow,
      status: 'reported_period',
      overview: { period: 'compare', baselineWindow },
      metrics: summary.current,
      baselineMetrics: summary.baseline,
    });

    return parsed.success ? parsed.data : decline();
  }

  const scope = { ...base, timeWindow, overview: { period: 'current' } } as const;
  const days = summary.daily_opens?.current;
  if (
    status === 'reported_trend' &&
    (!isOwnerRangeVersion(metadata.calculation_version) ||
      !days?.some(({ opens }) => visibleOwnerReportCount(opens) !== null))
  )
    return decline();
  if (
    status === 'reported_period' &&
    !('focus' in selection) &&
    !Object.values(summary.current).some(({ value }) => value !== null)
  )
    return decline();
  const result =
    status === 'reported_trend'
      ? { ...scope, status, days }
      : { ...scope, ...selection, metrics: summary.current };
  const parsed = OwnerReportQuestionResultSchema.safeParse(result);
  return parsed.success ? parsed.data : decline();
}

function describedDishes(query: string, dishes: readonly Dish[]): Dish[] | null {
  const subject = query.replace(readPrefix, '');
  if (
    /^(?:dish (?:performance|activity|metrics|summary|report)|(?:summarize )?all dishes)$/.test(
      subject,
    )
  )
    return [...dishes];
  const name =
    /^why does (.+) have the most visits but the lowest open rate,? and what should i do to improve its performance$/.exec(
      subject,
    )?.[1] ??
    /^why does (.+) have (?:a low|the lowest) open rate$/.exec(subject)?.[1] ??
    /^how can i improve the performance of (.+)$/.exec(subject)?.[1] ??
    /^how did (.+) (?:do|perform)$/.exec(subject)?.[1] ??
    /^(?:performance|activity|metrics|report|summary) (?:for|of|on) (.+)$/.exec(subject)?.[1];
  if (!name) return null;
  const matching = dishes.filter((dish) => normalize(dish.name) === name);
  return matching.length === 1 ? matching : [];
}

function reportedWeek(
  report: OwnerDishReport,
  now: Date,
  base: Pick<Refusal, 'schemaVersion' | 'venueId' | 'source' | 'reportSnapshot' | 'timeWindow'>,
  period: 'last' | 'past',
) {
  const { summary, report_metadata: metadata } = report;
  const presets = period === 'last' ? (['last-week'] as const) : (['last-week', 'last-7'] as const);
  const version = metadata.calculation_version;
  if (
    !summary ||
    !isOwnerRangeVersion(version) ||
    metadata.report_status === 'ERROR' ||
    metadata.report_status === 'STALE' ||
    metadata.freshness.is_stale === true ||
    Date.parse(metadata.generated_at) > now.getTime() ||
    !presets.some((preset) => {
      const range =
        version === OWNER_REPORT_PACIFIC_RANGE_VERSION
          ? ownerCompletedPacificWeek(preset, now)
          : ownerCompletedUtcWeek(preset, now);
      return (
        Date.parse(range.start_time) === Date.parse(summary.periods.current.start_time) &&
        Date.parse(range.end_time) === Date.parse(summary.periods.current.end_time)
      );
    })
  )
    return null;

  const timeWindow = toTimeWindow(summary.periods.current);
  if (
    Date.parse(base.timeWindow.start) < Date.parse(timeWindow.start) ||
    Date.parse(base.timeWindow.end) !== Date.parse(timeWindow.end)
  )
    return null;

  const points: Answer['points'] = [];
  if (metadata.report_status === 'NORMAL') {
    const labels = new Set<string>();
    for (const dish of report.dishes) {
      const value = visibleOwnerReportCount(dish.metrics.active_sessions);
      if (dish.evidence_state !== 'NORMAL' || value === null || value <= 0) continue;
      const label = normalize(dish.name);
      if (labels.has(label)) continue;
      labels.add(label);
      points.push({ label: dish.name, value });
    }
  }
  return OwnerReportQuestionResultSchema.safeParse({
    ...base,
    timeWindow,
    overview: { period: 'current' },
    status: 'reported_week',
    menu_sessions: visibleOwnerReportCount(summary.current.menu_sessions),
    dish_opens: visibleOwnerReportCount(summary.current.dish_opens),
    points: points.sort((a, b) => a.label.localeCompare(b.label)).slice(0, maxPoints),
    ...(points.length > 0 && { dishWindow: base.timeWindow }),
  });
}

function readOverviewCount(
  report: OwnerDishReport,
  { metric, period }: OverviewSelection,
  chart: boolean,
  now: Date,
  base: Pick<Refusal, 'schemaVersion' | 'venueId' | 'source' | 'reportSnapshot' | 'timeWindow'>,
  status: MetricAnswerStatus | null,
): OwnerReportQuestionResult {
  const { summary, report_metadata: metadata } = report;
  const fallback = { ...base, status: 'abstained', reason: 'unusable_evidence' } as const;
  if (!summary) return OwnerReportQuestionResultSchema.parse(fallback);
  const compared = period === 'compare';
  const primary = compared ? 'current' : period;
  const timeWindow = toTimeWindow(summary.periods[primary]);
  const baselineWindow = toTimeWindow(summary.periods.baseline);
  const scoped = {
    ...base,
    timeWindow,
    overview: { period, ...(compared ? { baselineWindow } : {}) },
  };
  const decline = () => {
    const result = OwnerReportQuestionResultSchema.safeParse({ ...fallback, ...scoped });
    return result.success ? result.data : OwnerReportQuestionResultSchema.parse(fallback);
  };
  // Dish coverage can be empty while the summary exposes a measured restaurant-wide count.
  if (
    metadata.report_status === 'STALE' ||
    metadata.report_status === 'ERROR' ||
    status === null ||
    Date.parse(metadata.generated_at) > now.getTime() ||
    !usablePeriod(timeWindow, now) ||
    (compared && !usablePeriod(baselineWindow, now))
  )
    return decline();

  const points: Answer['points'] = [];
  for (const key of compared ? (['current', 'baseline'] as const) : [primary]) {
    const cell = summary[key][metric];
    if (cell.value === null || (cell.status !== 'NORMAL' && cell.status !== 'VALID_ZERO'))
      return decline();
    points.push({
      label: key === 'current' ? 'Current period' : 'Previous period',
      value: cell.value,
    });
  }
  const result = OwnerReportQuestionResultSchema.safeParse({
    ...scoped,
    status,
    metric,
    points,
    chart,
  });
  return result.success ? result.data : decline();
}

export function answerOwnerReportQuestion(
  report: OwnerDishReport,
  input: string,
  now: Date,
  reportSnapshot: string,
  displayActionsAllowed = false,
  includeReported = false,
  includeRecordedReport = false,
  includeDatedAnalysis = false,
): OwnerReportQuestionResult {
  const metadata = report.report_metadata;
  // The scope is already bound by the reference. These qualifiers are optional.
  const question =
    metadata.calculation_version === OWNER_REPORT_LIFETIME_VERSION
      ? /^(?:all[- ]time|all available history|lifetime report)[.!?]*$/i.test(input)
        ? 'Give me an analysis report'
        : input.replace(
            / (?:for |across |over )?(?:all[- ]time|all available history|our entire history|since (?:we opened|opening|launch))[.!?]*$/i,
            '',
          )
      : input;
  const timeWindow = toTimeWindow(metadata.date_window);
  const base = {
    schemaVersion: 'owner-report-question.v1',
    venueId: report.venue_id,
    source: report.source,
    reportSnapshot,
    timeWindow,
  } as const;
  const abstain = (reason: Refusal['reason']) =>
    OwnerReportQuestionResultSchema.parse({ ...base, status: 'abstained', reason });
  if (includeDatedAnalysis) {
    const dated = readDatedAnalysis(report, question, now, base);
    if (dated) return dated;
  }
  let parts = questionParts(question);
  const weeklyReport =
    includeRecordedReport &&
    !parts.chart &&
    pastWeeklyDishReport.exec(parts.query.replace(readPrefix, ''));
  if (weeklyReport) {
    const period = weeklyReport[1] ?? weeklyReport[2];
    const recorded = reportedWeek(report, now, base, period === 'last' ? 'last' : 'past');
    return recorded?.success ? recorded.data : abstain('unusable_evidence');
  }
  if (includeReported && weeklyVisitLeader.test(parts.query)) {
    // This only describes visit counts displayed in the signed report. It never
    // asserts completeness, ranks unreported dishes, or changes freshness.
    const points = recordedWeeklyLeaders(report, now);
    const recorded = OwnerReportQuestionResultSchema.safeParse({
      ...base,
      status: 'reported',
      requested_period: 'this_week',
      metric: 'active_sessions',
      points,
      chart: false,
    });
    return recorded.success ? recorded.data : abstain('unusable_evidence');
  }
  if (includeRecordedReport) parts = useMatchingHistoricalWindow(parts, report, now);
  if (isPacificTodaySummary(report, now)) {
    const queryWithoutToday = parts.query.replace(/ (?:for )?today$/, '');
    if (
      queryWithoutToday !== parts.query &&
      overviewSelection({ ...parts, query: queryWithoutToday })
    ) {
      parts = { ...parts, query: queryWithoutToday, explicitCurrentWindow: true };
    }
  }
  const freshness = metadata.freshness.is_stale;
  const status =
    freshness === false
      ? 'answered'
      : includeRecordedReport && freshness === null
        ? 'reported_metric'
        : null;
  const overview = overviewSelection(parts);
  if (overview) return readOverviewCount(report, overview, parts.chart, now, base, status);
  if (
    metadata.report_status !== 'NORMAL' ||
    status === null ||
    Date.parse(metadata.generated_at) > now.getTime() ||
    Date.parse(timeWindow.end) > now.getTime() ||
    Date.parse(timeWindow.start) >= Date.parse(timeWindow.end)
  ) {
    return abstain('unusable_evidence');
  }
  const described = includeDatedAnalysis && describedDishes(parts.query, report.dishes);
  if (described) {
    if (described.length === 0 || described.length > maxPoints) return abstain('unusable_evidence');
    return OwnerReportQuestionResultSchema.parse({
      ...base,
      status: 'reported_dishes',
      dishIds: described.map(({ dish_id }) => dish_id),
    });
  }
  const selection = interpretDishQuestion(question, parts, report, now);
  if (!selection) return abstain('unsupported_question');
  const { metric } = selection;
  const usesDisplayActions =
    metric === 'portion_previews_shown' || metric === 'comparisons_started';
  if (
    (usesDisplayActions && !displayActionsAllowed) ||
    (selection.dishes === report.dishes &&
      report.dishes.length !== metadata.coverage.total_dishes_monitored)
  ) {
    return abstain('unusable_evidence');
  }

  const points: Answer['points'] = [];
  const labels = new Set<string>();
  for (const dish of selection.dishes) {
    const cell = usesDisplayActions ? dish.display_actions?.[metric] : dish.metrics[metric];
    const label = normalize(dish.name);
    // Do not silently drop protected dishes and present a partial ranking or comparison as complete.
    if (
      dish.evidence_state !== 'NORMAL' ||
      !cell ||
      (cell.status !== 'NORMAL' && cell.status !== 'VALID_ZERO') ||
      cell.value === null ||
      labels.has(label)
    ) {
      return abstain('unusable_evidence');
    }
    labels.add(label);
    points.push({ label: dish.name, value: cell.value });
  }

  const { rank } = selection;
  if (rank) {
    points.sort((left, right) => {
      const difference =
        rank.order === 'high' ? right.value - left.value : left.value - right.value;
      return difference || left.label.localeCompare(right.label);
    });
    const boundary = points[rank.size - 1];
    // Keep ties at the requested cutoff so a same-value dish never disappears arbitrarily.
    let end = rank.size;
    while (boundary && points[end]?.value === boundary.value) end++;
    points.splice(end);
  } else if (selection.dishes === report.dishes) {
    points.sort((left, right) => left.label.localeCompare(right.label));
  }
  if (points.length === 0 || points.length > maxPoints) return abstain('unusable_evidence');
  const result = OwnerReportQuestionResultSchema.safeParse({
    ...base,
    status,
    metric: selection.metric,
    chart: selection.chart,
    points,
  });
  return result.success ? result.data : abstain('unusable_evidence');
}
