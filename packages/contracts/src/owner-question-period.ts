import {
  OWNER_REPORT_MAX_RANGE_DAYS,
  OWNER_REPORT_TIME_ZONE,
  type OwnerReportRangeRequest,
  OwnerReportRangeRequestSchema,
  ownerCompletedPacificWeek,
  ownerCompletedUtcWeek,
  ownerReportCalendarDay,
  ownerReportDayMidnight,
  ownerReportMidnight,
  ownerReportMonthStart,
  ownerReportWeekStart,
} from './owner-report';

const dayMs = 86_400_000;
const monthNames = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

const monthToken =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

const writtenDateToken = monthToken + ' \\d{1,2},? \\d{4}';
const dateToken = '(?:\\d{4}-\\d{1,2}-\\d{1,2}|' + writtenDateToken + ')';
const isoBetween = new RegExp('(?:^| )between (' + dateToken + ') and (' + dateToken + ')$', 'i');
const isoRange = new RegExp(
  '(?:^| )(?:(?:from|for|on) )?(' +
    dateToken +
    ') *(?:\\b(?:to|through)\\b|[-–—]|\\.\\.) *(' +
    dateToken +
    ')$',
  'i',
);
const isoDay = new RegExp('(?:^| )(?:(?:on|for) )?(' + dateToken + ')$', 'i');
const preset =
  /(?:^| )(?:(?:in|on|for|over|during|from) )?(?:the )?(today|yesterday|this (?:calendar )?week|last (?:calendar )?week|past week|this (?:calendar )?month|last (?:calendar )?month|(?:past|last) [+-]?\d+ days?)$/i;
const otherTerminalDate =
  /(?:^| )(?:tomorrow|(?:the )?day before yesterday|next (?:day|week|month|year|quarter)|(?:last|past|this|previous) (?:year|quarter)|(?:last|past) [a-z]+ days?|(?:on|for) \d{1,4}\/\d{1,2}(?:\/\d{2,4})?)$/i;
const unfinishedPeriod = new RegExp(
  '(?:\\b(?:between|from)|\\b(?:today|yesterday|week|month|days?|' +
    dateToken +
    ') (?:and|or|to|through|until|vs\\.?|versus))$',
  'i',
);
const dishReport =
  '(?:dish (?:report|summary|breakdown|performance)|(?:report|summary|breakdown) (?:of|on|for) (?:the )?dishes)';
const leadingWeekReport = new RegExp(
  "(?:^| )(last|past) (?:calendar )?week(?:['’]s)? " + dishReport + '$',
  'i',
);
const dishReportTail = new RegExp('(?:^| )' + dishReport + '$', 'i');
const weeklyLeader =
  /(?:^| )(?:(?:best|(?:most )?popular) (?:dish|food)|which dish (?:had|got) (?:the )?most visits)$/i;
const leadingWeeklyLeader = /(?:^| )this week (?:best|(?:most )?popular) (?:dish|food)$/i;

type OwnerQuestionPeriod =
  | { kind: 'range'; range: OwnerReportRangeRequest; question: string }
  | { kind: 'today'; question: string }
  | { kind: 'invalid' }
  | null;

const shift = (date: Date, days: number) => new Date(date.getTime() + days * dayMs);

function parseIsoDay(value: string): Date | null {
  const written = /^([a-z]+) (\d{1,2}),? (\d{4})$/i.exec(value);

  if (written) {
    const name = written[1]!.toLowerCase();
    const month = monthNames.findIndex(
      (candidate) => candidate === name || candidate.slice(0, 3) === name,
    );

    if (month < 0) return null;

    value = `${written[3]}-${String(month + 1).padStart(2, '0')}-${written[2]!.padStart(2, '0')}`;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

/** Resolves only explicit question dates. The report reader applies its own settled cutoff. */
export function resolveOwnerQuestionPeriod(
  question: string,
  now: Date,
  timeZone: typeof OWNER_REPORT_TIME_ZONE | 'UTC' = OWNER_REPORT_TIME_ZONE,
): OwnerQuestionPeriod {
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?!.]+$/, '')
    .trimEnd();
  // Resolve an explicit rolling period while preserving the comparison intent.
  const comparison =
    /^(how did (?:my|our|the) (?:restaurant|menu) (?:do|perform)) ((?:in|for|over|during) (?:the )?(?:last|past) [+-]?\d+ days?) (compared (?:to|with|against) the previous period)$/i.exec(
      text,
    );
  if (comparison) {
    const resolved = resolveOwnerQuestionPeriod(`${comparison[1]} ${comparison[2]}`, now, timeZone);
    return resolved?.kind === 'range'
      ? { ...resolved, question: `${resolved.question} ${comparison[3]}` }
      : { kind: 'invalid' };
  }

  const iso = isoBetween.exec(text) ?? isoRange.exec(text) ?? isoDay.exec(text);
  const relative = preset.exec(text);
  const prefix = leadingWeekReport.exec(text);
  const prefixLeader = leadingWeeklyLeader.test(text);
  if (otherTerminalDate.test(text)) return { kind: 'invalid' };
  if (!iso && !relative && !prefix && !prefixLeader) return null;
  if (!Number.isFinite(now.getTime())) return { kind: 'invalid' };

  const pacific = timeZone === OWNER_REPORT_TIME_ZONE;
  const utcToday = new Date(now);
  utcToday.setUTCHours(0, 0, 0, 0);
  const today = pacific ? ownerReportMidnight(now) : utcToday;
  const tomorrow = pacific ? ownerReportMidnight(now, 1) : shift(utcToday, 1);
  const subject = text.slice(0, iso?.index ?? relative?.index ?? text.length).trimEnd();
  if (!subject || unfinishedPeriod.test(subject)) return { kind: 'invalid' };

  let start = today;
  let end = tomorrow;
  let scopedQuestion = subject;
  if (iso) {
    const firstDate = parseIsoDay(iso[1]!);
    const lastDate = parseIsoDay(iso[2] ?? iso[1]!);
    if (!firstDate || !lastDate) return { kind: 'invalid' };

    const firstToken = firstDate.toISOString().slice(0, 10);
    const lastToken = lastDate.toISOString().slice(0, 10);
    if (pacific) {
      const first = ownerReportDayMidnight(firstToken);
      const last = ownerReportDayMidnight(lastToken);
      if (!first || !last || lastToken < firstToken || lastToken > ownerReportCalendarDay(now))
        return { kind: 'invalid' };
      start = first;
      const next = ownerReportDayMidnight(lastToken, 1);
      if (!next) return { kind: 'invalid' };
      end = next;
    } else {
      const first = parseIsoDay(firstToken);
      const last = parseIsoDay(lastToken);
      if (!first || !last || last < first || last > utcToday) return { kind: 'invalid' };
      start = first;
      end = shift(last, 1);
    }
  } else {
    const period = (
      prefix ? prefix[1] + ' week' : prefixLeader ? 'this week' : (relative?.[1] ?? '')
    )
      .toLowerCase()
      .replace(' calendar ', ' ');
    if (period === 'today') return { kind: 'today', question: scopedQuestion };
    // The existing weekly summary and popularity interpreters need the weekly intent.
    if (prefix || prefixLeader) scopedQuestion = question.replace(/ calendar week\b/i, ' week');
    if (period === 'this week' && weeklyLeader.test(subject))
      scopedQuestion = question.replace(/ calendar week\b/i, ' week');
    if (period === 'last week' || period === 'past week') {
      const weekPreset = period === 'last week' ? 'last-week' : 'last-7';
      const range = pacific
        ? ownerCompletedPacificWeek(weekPreset, now)
        : ownerCompletedUtcWeek(weekPreset, now);
      if (relative && dishReportTail.test(subject)) {
        scopedQuestion = /^ (?:for|over|during|from|in) /i.test(relative[0])
          ? question.replace(/ calendar week\b/i, ' week')
          : subject + ' for ' + period;
      }
      return { kind: 'range', range, question: scopedQuestion };
    }
    if (period === 'this week') {
      start = pacific ? ownerReportWeekStart(now, 0) : shift(utcToday, -utcToday.getUTCDay());
    }
    if (period === 'this month' || period === 'last month') {
      if (pacific) {
        start = ownerReportMonthStart(now, period === 'last month' ? -1 : 0);
        if (period === 'last month') end = ownerReportMonthStart(now, 0);
      } else {
        start = new Date(utcToday);
        start.setUTCDate(1);
        if (period === 'last month') {
          end = new Date(start);
          start.setUTCMonth(start.getUTCMonth() - 1);
        }
      }
    }
    const rolling = /^(?:past|last) ([+-]?\d+) days?$/.exec(period);
    if (period === 'yesterday' || rolling) {
      const days = period === 'yesterday' ? 1 : Number(rolling?.[1]);
      if (days < 1 || days > OWNER_REPORT_MAX_RANGE_DAYS) return { kind: 'invalid' };
      start = pacific ? ownerReportMidnight(now, -days) : shift(utcToday, -days);
      end = today;
    }
  }

  const range = OwnerReportRangeRequestSchema.safeParse({
    start_time: start.toISOString(),
    end_time: end.toISOString(),
    ...(pacific ? { time_zone: OWNER_REPORT_TIME_ZONE } : {}),
  });
  return range.success
    ? { kind: 'range', range: range.data, question: scopedQuestion }
    : { kind: 'invalid' };
}
