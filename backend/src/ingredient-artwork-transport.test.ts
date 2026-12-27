import { fileURLToPath, URL } from 'node:url';
import { expect, it } from 'vitest';
import { unstable_dev } from 'wrangler';

it('generates and validates artwork in workerd without following either authenticated hop redirect', async () => {
  const worker = await unstable_dev(
    fileURLToPath(new URL('./ingredient-artwork.workerd-harness.ts', import.meta.url)),
    {
      config: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)),
      local: true,
      ip: '127.0.0.1',
      port: 0,
      inspectorPort: 0,
      logLevel: 'error',
      experimental: {
        disableExperimentalWarning: true,
        forceLocal: true,
        watch: false,
        disableDevRegistry: true,
      },
    },
  );
  try {
    const result = await worker.fetch('http://fixture.test/');
    expect(await result.json()).toEqual({
      status: 'needs_review',
      stored: 1,
      hops: ['provider', 'validation'],
    });
    for (const hop of ['provider', 'validation']) {
      const redirect = await worker.fetch(`http://fixture.test/?redirect=${hop}`);
      expect(await redirect.json()).toEqual({
        status: 'failed',
        stored: 0,
        hops: hop === 'provider' ? ['provider'] : ['provider', 'validation'],
      });
    }
  } finally {
    await worker.stop();
  }
}, 30_000);
