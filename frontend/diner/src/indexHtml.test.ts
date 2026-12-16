import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The same index.html ships to staging and production (both are `vite build`, MODE=production),
// so the shell must not name an environment. Production once showed "PeekaPlate · Staging" (E1).
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

describe('diner index.html', () => {
  it('uses the neutral PeekaPlate tab title', () => {
    expect(html).toMatch(/<title>PeekaPlate<\/title>/);
  });

  it('never names the staging environment in the shipped shell', () => {
    expect(html.toLowerCase()).not.toContain('staging');
  });
});
