import { describe, expect, it } from 'vitest';
import { resolveOwnerQuestionPeriod } from './owner-question-period';

const now = new Date('2026-11-30T16:15:00.000Z');
const midnight = (day: string) => `${day}T00:00:00.000Z`;

describe('owner question period', () => {
  it('returns kind: today for today without building a UTC range', () => {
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
  ])('uses a half-open UTC report range for %s', (suffix, start, end) => {
    expect(resolveOwnerQuestionPeriod(`How many dish opens ${suffix}`, now)).toEqual({
      kind: 'range',
      question: 'How many dish opens',
      range: { start_time: midnight(start), end_time: midnight(end) },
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
      range: { start_time: midnight(start), end_time: midnight(end) },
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
        start_time: midnight('2026-11-22'),
        end_time: midnight('2026-11-29'),
      },
    });
  });

  it('uses UTC for non-today relative ranges across UTC midnight', () => {
    const nearUtcMidnight = new Date('2026-12-01T00:01:00Z');
    expect(resolveOwnerQuestionPeriod('Chart visits by dish yesterday?', nearUtcMidnight)).toEqual({
      kind: 'range',
      question: 'Chart visits by dish',
      range: {
        start_time: '2026-11-30T00:00:00.000Z',
        end_time: '2026-12-01T00:00:00.000Z',
      },
    });
  });
});
