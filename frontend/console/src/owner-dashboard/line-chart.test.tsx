import {
  OwnerReportPacificRangeSummarySchema,
  OwnerReportSummarySchema,
} from '@peekaplate/contracts/owner-report';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Overview } from './pages';
import { LineChart } from './ui';

const chart = vi.hoisted(() => ({
  props: null as ComponentProps<typeof import('./ui').ChartCard> | null,
}));
vi.mock('./ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ui')>();
  return {
    ...actual,
    ChartCard: (props: ComponentProps<typeof actual.ChartCard>) => {
      chart.props = props;
      return <actual.ChartCard {...props} />;
    },
  };
});

it('wires validated daily buckets into the authored Overview chart and its accessible data table', () => {
  const missing = { value: null, status: 'MISSING' };
  const metrics = {
    menu_sessions: { value: 20, status: 'NORMAL' },
    dish_opens: { value: 25, status: 'NORMAL' },
    avg_interaction_time_seconds: { value: 10, status: 'NORMAL' },
    portion_previews_shown: missing,
    verified_orders: missing,
  };
  const current = [
    {
      start_time: '2026-11-16T12:00:00Z',
      end_time: '2026-11-17T00:00:00Z',
      opens: { value: 12, status: 'NORMAL' },
    },
    {
      start_time: '2026-11-17T00:00:00Z',
      end_time: '2026-11-17T12:00:00Z',
      opens: { value: 13, status: 'NORMAL' },
    },
  ];
  const baseline = current.map((bucket) => ({
    ...bucket,
    start_time: new Date(Date.parse(bucket.start_time) - 86400000).toISOString(),
    end_time: new Date(Date.parse(bucket.end_time) - 86400000).toISOString(),
  }));
  const summary = OwnerReportSummarySchema.parse({
    periods: {
      current: { start_time: current[0]!.start_time, end_time: current[1]!.end_time },
      baseline: { start_time: baseline[0]!.start_time, end_time: baseline[1]!.end_time },
    },
    current: metrics,
    baseline: metrics,
    daily_opens: { current, baseline },
  });
  const noop = () => {};
  const html = renderToStaticMarkup(
    <Overview
      live={{ restaurantName: 'Synthetic chart cafe', menu: [], summary }}
      go={noop}
      sim={{ scn: 'empty' }}
      acts={{}}
      openDish={noop}
      openInsight={noop}
    />,
  );
  expect(html).toContain(
    'Dish opens by clipped UTC day, current period compared with previous period',
  );
  expect(chart.props?.rows).toEqual([
    ['12:00–00:00 UTC', 12, 12],
    ['00:00–12:00 UTC', 13, 13],
  ]);
  expect(html).toContain('View as table');
  expect(html).toContain('12:00–00:00 UTC');
  expect(html).not.toContain('Last week');
  expect(html).toContain('class="ln"');
});

it('plots and lists each comparison date when fall-back spans more days than the selection', () => {
  const day = (start_time: string, end_time: string, value: number) => ({
    start_time,
    end_time,
    opens: { value, status: 'NORMAL' },
  });
  const current = [day('2026-11-01T07:00:00Z', '2026-11-02T07:55:00Z', 12)];
  const baseline = [
    day('2026-10-31T06:05:00Z', '2026-10-31T07:00:00Z', 3),
    day('2026-10-31T07:00:00Z', '2026-11-01T07:00:00Z', 6),
  ];
  const missing = { value: null, status: 'MISSING' };
  const totals = (value: number) => ({
    menu_sessions: missing,
    dish_opens: { value, status: 'NORMAL' },
    avg_interaction_time_seconds: missing,
    portion_previews_shown: missing,
    verified_orders: missing,
  });
  const summary = OwnerReportPacificRangeSummarySchema.parse({
    periods: {
      current: { start_time: current[0]!.start_time, end_time: current[0]!.end_time },
      baseline: { start_time: baseline[0]!.start_time, end_time: baseline[1]!.end_time },
    },
    current: totals(12),
    baseline: totals(9),
    daily_opens: { current, baseline },
  });
  const noop = () => {};
  const html = renderToStaticMarkup(
    <Overview
      live={{
        restaurantName: 'Synthetic chart cafe',
        menu: [],
        summary,
        summaryRange: true,
        summaryPacificRange: true,
      }}
      go={noop}
      sim={{ scn: 'empty' }}
      acts={{}}
      openDish={noop}
      openInsight={noop}
    />,
  );
  expect(chart.props?.rows).toEqual([
    ['Nov 1 / Oct 30', 12, 3],
    ['— / Oct 31', 'N/A', 6],
  ]);
  expect(html).toContain('Day 2');
  const element = chart.props?.children as React.ReactElement<ComponentProps<typeof LineChart>>;
  expect(element.props.series.map((series) => series.values)).toEqual([
    [12, null],
    [3, 6],
  ]);
});

it('breaks the existing chart path at null without plotting a zero or joining across the gap', () => {
  const html = renderToStaticMarkup(
    <LineChart
      labels={['A', 'B', 'C']}
      series={[{ name: 'Observed', color: 'orange', values: [12, null, 20] }]}
    />,
  );
  const path = html.match(/class="ln" d="([^"]*)"/)![1]!;
  expect(path.match(/M/g)).toHaveLength(2);
  expect(path).not.toContain('L');
  expect(html).not.toMatch(/NaN|Infinity/);
});
it('keeps normal numeric lines and renders wholly unavailable series without markers', () => {
  const normal = renderToStaticMarkup(
    <LineChart
      labels={['A', 'B']}
      series={[{ name: 'Observed', color: 'orange', values: [12, 20] }]}
    />,
  );
  expect(normal.match(/class="ln" d="([^"]*)"/)![1]).toContain('L');
  const hidden = renderToStaticMarkup(
    <LineChart
      labels={['A', 'B']}
      series={[{ name: 'Unavailable', color: 'orange', values: [null, null] }]}
    />,
  );
  expect(hidden).toContain('class="ln" d=" "');
  expect(hidden).not.toContain('<circle');
  expect(hidden).not.toMatch(/NaN|Infinity/);
});

it('keeps an isolated first value visible without marking the unavailable final bucket', () => {
  const html = renderToStaticMarkup(
    <LineChart
      labels={['A', 'B']}
      series={[{ name: 'Observed', color: 'orange', values: [12, null] }]}
    />,
  );
  expect(html.match(/<circle\b/g)).toHaveLength(1);
  expect(html).toContain('<circle cx="38"');
  expect(html).not.toContain('<circle cx="622"');
});

it.each([
  { values: [0, 0], expected: [0, 1] },
  { values: [null, null], expected: [0, 1] },
  { values: [0, 1], expected: [0, 1, 2] },
  { values: [1, 2], expected: [0, 1.25, 2.5] },
  { values: [2, 4], expected: [0, 2, 5] },
  { values: [12, 20], expected: [0, 12, 25] },
])('renders unique Y-axis ticks for $values', ({ values, expected }) => {
  const html = renderToStaticMarkup(
    <LineChart
      labels={['A', 'B']}
      series={[
        {
          name: 'Observed',
          color: 'orange',
          values,
        },
      ]}
    />,
  );

  const ticks = Array.from(
    html.matchAll(/<text\b[^>]*\bx="30"[^>]*text-anchor="end"[^>]*>([\d.]+)<\/text>/g),
    (match) => Number(match[1]),
  );

  expect(ticks).toEqual(expected);
  expect(new Set(ticks).size).toBe(ticks.length);
  expect(html).not.toMatch(/NaN|Infinity/);
});
