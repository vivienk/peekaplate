import { createHash } from 'node:crypto';
import { PublicPortionSchema } from '@peekaplate/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { readLayer } from './portionAssets';
import { menuAssetUrl, setPrivateAssetUrls } from './privateAssetTransport';

afterEach(() => {
  setPrivateAssetUrls({});
  vi.unstubAllGlobals();
});
it('loads private cutout bytes without replacing canonical manifest URLs or weakening schema/hash checks', async () => {
  const bytes = new TextEncoder().encode('synthetic layer');
  const layer = {
    url: 'https://api.example/public/prepared-assets/venue/photo/hash',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size_bytes: bytes.length,
    depth: 1,
  };
  const portion = {
    schema_version: 1,
    dish_id: '11111111-1111-4111-8111-111111111111',
    dish_revision_id: '22222222-2222-4222-8222-222222222222',
    width: 32,
    height: 32,
    layers: [{ ...layer, url: layer.url + 'background', depth: 0 }, layer],
  };
  setPrivateAssetUrls({ [layer.url]: 'blob:private-cutout' });
  expect(PublicPortionSchema.safeParse(portion).success).toBe(true);
  const request = vi.fn(
    async (_url: string, _options: unknown) =>
      new Response(bytes, { headers: { 'Content-Type': 'image/webp' } }),
  );
  vi.stubGlobal('fetch', request);
  const blob = await readLayer(layer, new AbortController().signal);
  expect(blob.size).toBe(bytes.length);
  expect(request.mock.calls[0]?.[0]).toBe('blob:private-cutout');
  expect(layer.url).toMatch(/^https:/);
  expect(menuAssetUrl('https://unmapped.example')).toBe('https://unmapped.example');
  await expect(
    readLayer({ ...layer, sha256: '0'.repeat(64) }, new AbortController().signal),
  ).rejects.toThrow('hash mismatch');
});
