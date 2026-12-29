import { describe, expect, it } from 'vitest';
import { resolveOwnerQuestionPeriod } from './owner-question-period';
import { OWNER_REPORT_TIME_ZONE, ownerReportDayMidnight } from './owner-report';

const now = new Date('2026-11-30T16:15:00.000Z');
const utcMidnight = (day: string) => `${day}T00:00:00.000Z`;
const pacificMidnight = (day: string) => ownerReportDayMidnight(day)!.toISOString();

describe('owner question period', () => {
  it('returns kind: today for today without building a range', () => {
    expect(resolveOwnerQuestionPeriod('How many dish opens today?', now)).toEqual({
      kind: 'today',
      question: 'How many dish opens',
    });
    const nearUtcMidnight = new Date('2026-12-01T00:01:00Z');
    expect(resolveOwnerQuestionPeriod('Chart visits by dish TODAY?', nearUtcMidnight)).toEqual({
      kind: 'today',
      question: 'Chart visits by dish',
    });
  });

  it.each([
    ['yesterday?', '2026-11-29', '2026-11-30'],
    ['this week?', '2026-11-29', '2026-12-01'],
    ['last calendar week?', '2026-11-22', '2026-11-29'],
    ['last week?', '2026-11-22', '2026-11-29'],
    ['past week?', '2026-11-23', '2026-11-30'],
    ['in the past 7 days?', '2026-11-23', '2026-11-30'],
    ['over the last 180 days?', '2026-06-03', '2026-11-30'],
    ['this month?', '2026-11-01', '2026-12-01'],
    ['last calendar month?', '2026-10-01', '2026-11-01'],
    ['on 2026-11-25?', '2026-11-25', '2026-11-26'],
    ['from 2026-11-22 through 2026-11-28?', '2026-11-22', '2026-11-29'],
    ['between 2026-11-22 and 2026-11-28?', '2026-11-22', '2026-11-29'],
    ['for 2026-11-22–2026-11-28?', '2026-11-22', '2026-11-29'],
    ['for 2026-11-22 - 2026-11-28?', '2026-11-22', '2026-11-29'],
  ])('uses a half-open Pacific report range for %s', (suffix, start, end) => {
    expect(resolveOwnerQuestionPeriod(`How many dish opens ${suffix}`, now)).toEqual({
      kind: 'range',
      question: 'How many dish opens',
      range: {
        start_time: pacificMidnight(start),
        end_time: pacificMidnight(end),
        time_zone: OWNER_REPORT_TIME_ZONE,
      },
    });
  });

  it.each([
    ['Show the last week dish report', '2026-11-22', '2026-11-29'],
    ['Give me the last week’s report of dishes', '2026-11-22', '2026-11-29'],
    ["Give me the past week's report of dishes", '2026-11-23', '2026-11-30'],
    ['Give me the past week’s report of dishes', '2026-11-23', '2026-11-30'],
    ['Show the dish summary from the past week?', '2026-11-23', '2026-11-30'],
    ['Which dish had the most visits this week?', '2026-11-29', '2026-12-01'],
  ])('retains the existing weekly report intent for %s', (question, start, end) => {
    expect(resolveOwnerQuestionPeriod(question, now)).toEqual({
      kind: 'range',
      question,
      range: {
        start_time: pacificMidnight(start),
        end_time: pacificMidnight(end),
        time_zone: OWNER_REPORT_TIME_ZONE,
      },
    });
  });

  it.each([
    'How many dish opens tomorrow?',
    'How many dish opens the day before yesterday?',
    'How many dish opens next week?',
    'How many dish opens in the last 0 days?',
    'How many dish opens in the last 181 days?',
    'How many dish opens on 2026-02-30?',
    'How many dish opens on 2026-12-01?',
    'How many dish opens from 2026-11-28 to 2026-11-22?',
    'How many dish opens from 2026-11-22 until 2026-11-28?',
    'How many dish opens between 2026-11-23 and today?',
    'How many dish opens yesterday and today?',
  ])('reports an invalid or unsupported date request for %s', (question) => {
    expect(resolveOwnerQuestionPeriod(question, now)).toEqual({ kind: 'invalid' });
  });

  it.each([
    'How many dish opens?',
    'How many dish opens in the prior report?',
    'Open rate for Tomorrow Salad',
    'Chart dish opens last week as a bar chart',
    'What is the open rate for “Today”?',
  ])('leaves prompts with no terminal date unchanged for %s', (question) => {
    expect(resolveOwnerQuestionPeriod(question, now)).toBeNull();
  });

  it('normalizes a weekly summary alias to the existing report grammar', () => {
    expect(resolveOwnerQuestionPeriod('Show the dish summary last calendar week', now)).toEqual({
      kind: 'range',
      question: 'Show the dish summary for last week',
      range: {
        start_time: pacificMidnight('2026-11-22'),
        end_time: pacificMidnight('2026-11-29'),
        time_zone: OWNER_REPORT_TIME_ZONE,
      },
    });
  });

  it('anchors relative and explicit dates to Pacific midnight when UTC date is ahead', () => {
    const nearUtcMidnight = new Date('2026-12-01T00:01:00Z');
    expect(resolveOwnerQuestionPeriod('Chart visits by dish yesterday?', nearUtcMidnight)).toEqual({
      kind: 'range',
      question: 'Chart visits by dish',
      range: {
        start_time: '2026-11-29T08:00:00.000Z',
        end_time: '2026-11-30T08:00:00.000Z',
        time_zone: OWNER_REPORT_TIME_ZONE,
      },
    });
    expect(
      resolveOwnerQuestionPeriod('How many dish opens on 2026-12-01?', nearUtcMidnight),
    ).toEqual({ kind: 'invalid' });
    expect(
      resolveOwnerQuestionPeriod('How many dish opens on 2026-11-30?', nearUtcMidnight),
    ).toEqual({
      kind: 'range',
      question: 'How many dish opens',
      range: {
        start_time: '2026-11-30T08:00:00.000Z',
        end_time: '2026-12-01T08:00:00.000Z',
        time_zone: OWNER_REPORT_TIME_ZONE,
      },
    });
    expect(resolveOwnerQuestionPeriod('How many dish opens past week?', nearUtcMidnight)).toEqual(
      resolveOwnerQuestionPeriod('How many dish opens in the past 7 days?', nearUtcMidnight),
    );
  });

  it('rolls over at Pacific midnight in PST and PDT and handles 23h/25h DST days', () => {
    // PST rollover: 2026-12-01T07:59:59Z is still 2026-11-30 in LA; 08:00:00Z is 2026-12-01.
    expect(
      resolveOwnerQuestionPeriod(
        'How many dish opens yesterday?',
        new Date('2026-12-01T07:59:59Z'),
      ),
    ).toEqual({
      kind: 'range',
      question: 'How many dish opens',
      range: {
        start_time: '2026-11-29T08:00:00.000Z',
        end_time: '2026-11-30T08:00:00.000Z',
        time_zone: OWNER_REPORT_TIME_ZONE,
      },
    });
    expect(
      resolveOwnerQuestionPeriod(
        'How many dish opens yesterday?',
        new Date('2026-12-01T08:00:00Z'),
      ),
    ).toEqual({
      kind: 'range',
      question: 'How many dish opens',
      range: {
        start_time: '2026-11-30T08:00:00.000Z',
        end_time: '2026-12-01T08:00:00.000Z',
        time_zone: OWNER_REPORT_TIME_ZONE,
      },
    });

    // PDT rollover: 2026-07-02T06:59:59Z is still 2026-07-01 in LA; 07:00:00Z is 2026-07-02.
    expect(
      resolveOwnerQuestionPeriod(
        'How many dish opens yesterday?',
        new Date('2026-07-02T06:59:59Z'),
      ),
    ).toEqual({
      kind: 'range',
      question: 'How many dish opens',
      range: {
        start_time: '2026-06-30T07:00:00.000Z',
        end_time: '2026-07-01T07:00:00.000Z',
        time_zone: OWNER_REPORT_TIME_ZONE,
      },
    });
    expect(
      resolveOwnerQuestionPeriod(
        'How many dish opens yesterday?',
        new Date('2026-07-02T07:00:00Z'),
      ),
    ).toEqual({
      kind: 'range',
      question: 'How many dish opens',
      range: {
        start_time: '2026-07-01T07:00:00.000Z',
        end_time: '2026-07-02T07:00:00.000Z',
        time_zone: OWNER_REPORT_TIME_ZONE,
      },
    });

    // 23-hour spring-forward day (2026-03-08) and 25-hour fall-back day (2026-11-01).
    expect(
      resolveOwnerQuestionPeriod(
        'How many dish opens yesterday?',
        new Date('2026-03-09T07:00:00Z'),
      ),
    ).toEqual({
      kind: 'range',
      question: 'How many dish opens',
      range: {
        start_time: '2026-03-08T08:00:00.000Z',
        end_time: '2026-03-09T07:00:00.000Z',
        time_zone: OWNER_REPORT_TIME_ZONE,
      },
    });
    expect(
      resolveOwnerQuestionPeriod(
        'How many dish opens yesterday?',
        new Date('2026-11-02T08:00:00Z'),
      ),
    ).toEqual({
      kind: 'range',
      question: 'How many dish opens',
      range: {
        start_time: '2026-11-01T07:00:00.000Z',
        end_time: '2026-11-02T08:00:00.000Z',
        time_zone: OWNER_REPORT_TIME_ZONE,
      },
    });
  });

  it('retains explicit UTC mode for validating legacy owner.utc-range.v1 reports', () => {
    expect(resolveOwnerQuestionPeriod('How many dish opens yesterday?', now, 'UTC')).toEqual({
      kind: 'range',
      question: 'How many dish opens',
      range: { start_time: utcMidnight('2026-11-29'), end_time: utcMidnight('2026-11-30') },
    });
  });
});

describe('natural-language calendar dates', () => {
  const requestTime = new Date('2026-12-24T10:00:00.000Z');

  it.each([
    ['from November 24, 2026 to December 23, 2026', '2026-11-24', '2026-12-24'],
    ['between November 24, 2026 and December 23, 2026', '2026-11-24', '2026-12-24'],
    ['from Nov 24, 2026 through Dec 23, 2026', '2026-11-24', '2026-12-24'],
    ['on December 23, 2026', '2026-12-23', '2026-12-24'],
  ])('resolves written calendar dates: %s', (suffix, start, end) => {
    const subject = 'How many dish opens did my restaurant record';

    expect(resolveOwnerQuestionPeriod(`${subject} ${suffix}?`, requestTime)).toEqual({
      kind: 'range',
      question: subject,
      range: {
        start_time: pacificMidnight(start),
        end_time: pacificMidnight(end),
        time_zone: OWNER_REPORT_TIME_ZONE,
      },
    });
  });

  it.each([
    'on February 30, 2026',
    'on December 25, 2026',
    'from December 23, 2026 to November 24, 2026',
    'from January 1, 2026 to December 23, 2026',
    'on February 29, 2026',
    'on December 0, 2026',
  ])('rejects invalid written calendar dates: %s', (suffix) => {
    expect(resolveOwnerQuestionPeriod(`How many dish opens ${suffix}?`, requestTime)).toEqual({
      kind: 'invalid',
    });
  });
});

describe('written calendar-date range safety', () => {
  const requestTime = new Date('2026-12-24T10:00:00.000Z');

  it.each(['from November 24, 2026 to 2026-12-23', 'from 2026-11-24 to December 23, 2026'])(
    'supports mixed calendar-date formats: %s',
    (suffix) => {
      expect(resolveOwnerQuestionPeriod(`How many dish opens ${suffix}?`, requestTime)).toEqual({
        kind: 'range',
        question: 'How many dish opens',
        range: {
          start_time: '2026-11-24T08:00:00.000Z',
          end_time: '2026-12-24T08:00:00.000Z',
          time_zone: OWNER_REPORT_TIME_ZONE,
        },
      });
    },
  );

  it.each([
    'from November 24, 2026 until December 23, 2026',
    'between November 24, 2026 or December 23, 2026',
    'between November 24, 2026 and today',
  ])('rejects unsupported calendar-date ranges: %s', (suffix) => {
    expect(resolveOwnerQuestionPeriod(`How many dish opens ${suffix}?`, requestTime)).toEqual({
      kind: 'invalid',
    });
  });
});

describe('restaurant performance comparison periods', () => {
  const requestTime = new Date('2026-12-24T10:00:00.000Z');

  it.each([
    'How did my restaurant perform over the last 30 days compared to the previous period?',
    'How did our restaurant perform over the past 30 days compared with the previous period?',
    'How did my menu perform over the last 30 days compared to the previous period?',
  ])('resolves the requested comparison period: %s', (question) => {
    expect(resolveOwnerQuestionPeriod(question, requestTime)).toEqual({
      kind: 'range',
      question: question.startsWith('How did my menu')
        ? 'How did my menu perform compared to the previous period'
        : question.startsWith('How did our restaurant')
          ? 'How did our restaurant perform compared with the previous period'
          : 'How did my restaurant perform compared to the previous period',
      range: {
        start_time: '2026-11-24T08:00:00.000Z',
        end_time: '2026-12-24T08:00:00.000Z',
        time_zone: OWNER_REPORT_TIME_ZONE,
      },
    });
  });

  it.each([
    'How did my restaurant perform over the last 0 days compared to the previous period?',
    'How did my restaurant perform over the last 181 days compared to the previous period?',
  ])('rejects invalid comparison ranges: %s', (question) => {
    expect(resolveOwnerQuestionPeriod(question, requestTime)).toEqual({
      kind: 'invalid',
    });
  });
});

describe('written dates and comparison timezone compatibility', () => {
  const requestTime = new Date('2026-12-24T10:00:00.000Z');

  it('preserves written dates in explicit legacy UTC mode', () => {
    expect(
      resolveOwnerQuestionPeriod(
        'How many dish opens from November 24, 2026 to December 23, 2026?',
        requestTime,
        'UTC',
      ),
    ).toEqual({
      kind: 'range',
      question: 'How many dish opens',
      range: {
        start_time: '2026-11-24T00:00:00.000Z',
        end_time: '2026-12-24T00:00:00.000Z',
      },
    });
  });

  it('preserves explicit UTC mode for rolling comparisons', () => {
    expect(
      resolveOwnerQuestionPeriod(
        'How did my restaurant perform over the last 30 days compared to the previous period?',
        requestTime,
        'UTC',
      ),
    ).toEqual({
      kind: 'range',
      question: 'How did my restaurant perform compared to the previous period',
      range: {
        start_time: '2026-11-24T00:00:00.000Z',
        end_time: '2026-12-24T00:00:00.000Z',
      },
    });
  });

  it.each([
    ['March 8, 2026', '2026-03-08T08:00:00.000Z', '2026-03-09T07:00:00.000Z'],
    ['November 1, 2026', '2026-11-01T07:00:00.000Z', '2026-11-02T08:00:00.000Z'],
  ])('preserves Pacific daylight saving boundaries for %s', (day, start, end) => {
    expect(resolveOwnerQuestionPeriod('How many dish opens on ' + day + '?', requestTime)).toEqual({
      kind: 'range',
      question: 'How many dish opens',
      range: {
        start_time: start,
        end_time: end,
        time_zone: OWNER_REPORT_TIME_ZONE,
      },
    });
  });
});
