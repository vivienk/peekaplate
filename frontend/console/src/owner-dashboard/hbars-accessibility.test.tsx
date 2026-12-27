import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HBars } from './ui';

describe('HBars accessibility', () => {
  it('includes the metric value in the clickable row accessible name', () => {
    const markup = renderToStaticMarkup(
      <HBars
        rows={[
          {
            id: 'soup',
            label: 'Soup',
            vals: [12],
            onClick: () => {},
          },
        ]}
        segs={[{ name: 'Visits', color: 'var(--c1)' }]}
      />,
    );

    expect(markup).toMatch(/<button[^>]*aria-label="Open Soup: Visits 12"/);
  });
});
