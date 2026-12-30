import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { type PlateCalibration, PublicPortionSchema } from '@peekaplate/contracts';
import type { Client } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { prepareApprovedPortion } from './bundle-producer/approved-portions';
import {
  type ApprovedDishSource,
  BundleProducerError,
  type OwnerApprovedPhoto,
  produceMenuBundle,
} from './bundle-producer/produce';
import { MenuBundleRequestSchema } from './bundle-producer/request';
import { previewKey, processPrivateDishPhoto } from './owner-portion-preview';
import {
  assetUrl,
  groupByMenuCategory,
  ownerMenuId,
  PREPARED_ASSET_PATH,
  PREPARED_BUNDLE_PATH,
  type PreparedStorage,
  prepareOwnerMenu,
  readPreparedAsset,
  readPreparedBundle,
  selectApprovedPortionSource,
} from './owner-prepare';
import { fetchPreparedMenu, listPreparedMenus } from './owner-publication';
import { readPublicMenu } from './public-menu';
import {
  approveMenuRevision,
  PublicationCommandError,
  publishMenu,
  readDinerLink,
} from './publication-command';
import { resolveRestaurantLink } from './restaurant-link';

const venue = '11111111-1111-4111-8111-111111111111';
const origin = 'https://api.example.test';
const soupId = '22222222-2222-4222-8222-222222222221';
const saladId = '22222222-2222-4222-8222-222222222222';
const soupRevision = '44444444-4444-4444-8444-444444444441';
const saladRevision = '44444444-4444-4444-8444-444444444442';
const photoId = '33333333-3333-4333-8333-333333333331';
const hash = 'a'.repeat(64);

const source = (overrides: Partial<ApprovedDishSource> = {}): ApprovedDishSource => ({
  dishId: soupId,
  dishRevisionId: soupRevision,
  name: 'Fictional Lentil Soup',
  description: 'Slow cooked lentils.',
  priceAmount: '9.50',
  priceCurrency: 'CAD',
  ingredients: ['lentils'],
  reviewState: 'corrected',
  approvedAllergens: ['milk'],
  approvedCategory: 'Soups',
  approvedPhotoId: photoId,
  servingCount: 2,
  ...overrides,
});
const photo = (overrides: Partial<OwnerApprovedPhoto> = {}): OwnerApprovedPhoto => ({
  dishId: soupId,
  dishRevisionId: soupRevision,
  photoId,
  url: assetUrl(origin, venue, photoId, hash),
  sha256: hash,
  width: 800,
  height: 600,
  ...overrides,
});

async function request(dishes: { dish_id: string; portion?: unknown }[]) {
  return MenuBundleRequestSchema.parse({
    schema_version: 1,
    venue_id: venue,
    menu_id: await ownerMenuId(venue),
    restaurant: { name: 'Synthetic Cafe', logo: null },
    bundle_base_url: `${origin}${PREPARED_BUNDLE_PATH}`,
    asset_base_url: `${origin}${PREPARED_ASSET_PATH}`,
    categories: [
      {
        category_id: '55555555-5555-4555-8555-555555555555',
        name: 'Soups',
        dishes: dishes.map((dish) => ({
          allergens: null,
          dietary: [],
          image_alt: 'Photo of the dish',
          t0_asset_id: null,
          ...dish,
        })),
      },
    ],
  });
}

describe('existing producer with owner-approved photos and the text-only fallback (Part A)', () => {
  it('publishes serving size as people while keeping approved plate dimensions independent', async () => {
    const plate: PlateCalibration = {
      shape: 'round',
      width_mm: 280,
      depth_mm: 280,
      source_sha256: hash,
      source_width_px: 800,
      source_height_px: 800,
      boundary: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
      confirmed: true,
    };
    const draftId = '66666666-6666-4666-8666-666666666666';
    const layers = [
      { name: 'background.svg', depth: 0, bytes: Buffer.from('<svg/>') },
      { name: 'dish.webp', depth: 1, bytes: Buffer.from('synthetic reviewed foreground') },
    ];
    const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    const privatePortion = PublicPortionSchema.parse({
      schema_version: 1,
      dish_id: draftId,
      dish_revision_id: photoId,
      width: 64,
      height: 64,
      layers: layers.map((layer) => ({
        url: `https://portion-ingestion.invalid/${layer.name}`,
        depth: layer.depth,
        sha256: digest(layer.bytes),
        size_bytes: layer.bytes.length,
      })),
    });
    const prepared = prepareApprovedPortion(
      {
        venueId: venue,
        dishId: soupId,
        dishRevisionId: soupRevision,
        publicationEligible: false,
        portion: privatePortion,
        layers: layers.map((layer) => ({
          name: layer.name,
          sha256: digest(layer.bytes),
          size_bytes: layer.bytes.length,
          base64: layer.bytes.toString('base64'),
        })),
        approval: {
          schema_version: 1,
          status: 'approved',
          source_sha256: hash,
          portion_sha256: digest(Buffer.from(JSON.stringify(privatePortion))),
          approved_by: draftId,
          approved_at: '2026-11-17T19:00:00.000Z',
        },
      },
      {
        venueId: venue,
        dishId: soupId,
        dishRevisionId: soupRevision,
        draftId,
        photoId,
        sourceHash: hash,
        assetBaseUrl: 'https://assets.example.test',
        sourceDimensions: { width: 800, height: 800 },
        portionCalibration: plate,
        servingCount: 2,
      },
    );
    const input = await request([{ dish_id: soupId, portion: prepared.portion }]);
    const run = (approved: ApprovedDishSource) =>
      produceMenuBundle(input, new Map([[soupId, approved]]), new Map(), {
        ownerPhotos: new Map([[soupId, photo({ width: 800, height: 800 })]]),
        ownerPortions: new Map([[soupId, prepared]]),
        missingPhoto: 'text_only',
      });
    const approved = source({ servingCount: 2, portionCalibration: plate });
    const bundle = (await run(approved)).bundle;
    expect(bundle.categories[0]!.dishes[0]).toMatchObject({
      serving_count: 2,
      portion: { physical_size: { plate, serving_count: 2 } },
    });
    for (const changed of [
      { portionCalibration: null },
      { portionCalibration: { ...plate, width_mm: 240, depth_mm: 240 } },
      { servingCount: 3 },
      { servingCount: null },
    ])
      await expect(run({ ...approved, ...changed })).rejects.toMatchObject({
        code: 'asset_revision_mismatch',
      });
  });

  it('rejects a caller-supplied portion association that never passed private approval validation', async () => {
    const input = await request([
      {
        dish_id: soupId,
        portion: {
          schema_version: 1,
          dish_id: soupId,
          dish_revision_id: soupRevision,
          width: 128,
          height: 128,
          layers: [0, 1].map((depth) => ({
            url: `https://assets.example.test/${depth}`,
            sha256: hash,
            size_bytes: 10,
            depth,
          })),
        },
      },
    ]);
    const portion = input.categories[0]!.dishes[0]!.portion!;
    await expect(
      produceMenuBundle(input, new Map([[soupId, source()]]), new Map(), {
        ownerPhotos: new Map([[soupId, photo()]]),
        missingPhoto: 'text_only',
        ownerPortions: new Map([[soupId, { portion, files: [] }]]),
      }),
    ).rejects.toMatchObject({ code: 'asset_revision_mismatch' });
  });
  it('uses the photo approved on the revision, and text-only for a dish without one', async () => {
    const produced = await produceMenuBundle(
      await request([{ dish_id: soupId }, { dish_id: saladId }]),
      new Map([
        [soupId, source()],
        [
          saladId,
          source({
            dishId: saladId,
            dishRevisionId: saladRevision,
            name: 'Fictional Side Salad',
            approvedPhotoId: null,
          }),
        ],
      ]),
      new Map(),
      { ownerPhotos: new Map([[soupId, photo()]]), missingPhoto: 'text_only' },
    );
    const [soup, salad] = produced.bundle.categories[0]!.dishes;
    expect(soup).toMatchObject({
      dish_id: soupId,
      dish_revision_id: soupRevision,
      complete: true,
      serving_count: 2,
      allergens: ['milk'],
      images: { card: { url: photo().url, width: 800, height: 600, alt: 'Photo of the dish' } },
    });
    expect(salad).toMatchObject({ dish_id: saladId, complete: true, images: null });
    expect(produced.diagnostics).toEqual([]);
    expect(produced.bundleUrl).toBe(
      `${origin}${PREPARED_BUNDLE_PATH}/${venue}/${await ownerMenuId(venue)}/${produced.menuRevisionId}.json`,
    );
  });

  it('refuses a photo from another revision or not the selected one, and never calibrates it', async () => {
    const run = (sources: ApprovedDishSource, owner: OwnerApprovedPhoto, portion?: unknown) =>
      request([{ dish_id: soupId, ...(portion ? { portion } : {}) }]).then((req) =>
        produceMenuBundle(req, new Map([[soupId, sources]]), new Map(), {
          ownerPhotos: new Map([[soupId, owner]]),
          missingPhoto: 'text_only',
        }),
      );
    await expect(run(source(), photo({ dishRevisionId: saladRevision }))).rejects.toBeInstanceOf(
      BundleProducerError,
    );
    await expect(run(source({ approvedPhotoId: null }), photo())).rejects.toMatchObject({
      code: 'asset_revision_mismatch',
    });
    await expect(
      run(source({ approvedPhotoId: '33333333-3333-4333-8333-333333333339' }), photo()),
    ).rejects.toMatchObject({ code: 'asset_revision_mismatch' });
  });

  it('keeps the operator path strict: no photo is still an identity-only placeholder', async () => {
    const produced = await produceMenuBundle(
      await request([{ dish_id: soupId }]),
      new Map([[soupId, source({ approvedPhotoId: null })]]),
      new Map(),
    );
    expect(produced.bundle.categories[0]!.dishes[0]).toEqual({
      dish_id: soupId,
      dish_revision_id: soupRevision,
      complete: false,
    });
    expect(produced.diagnostics).toEqual([{ dishId: soupId, code: 'asset_missing' }]);
  });

  it('keeps unknown allergens unknown (null), never an allergen-free claim', async () => {
    const produced = await produceMenuBundle(
      await request([{ dish_id: soupId }]),
      new Map([[soupId, source({ approvedAllergens: null })]]),
      new Map(),
      { ownerPhotos: new Map([[soupId, photo()]]), missingPhoto: 'text_only' },
    );
    expect(produced.bundle.categories[0]!.dishes[0]).toMatchObject({ allergens: null });
  });
});

describe('prepared menu categories (LT-13)', () => {
  it('groups categories that differ only in case or spaces, keeping the first spelling and order', () => {
    const dishes = [
      { id: 'a', category: 'MAINS' },
      { id: 'b', category: 'Soups' },
      { id: 'c', category: 'Mains' },
      { id: 'd', category: ' mains ' },
      { id: 'e', category: null },
      { id: 'f', category: '  ' },
    ];
    expect(
      groupByMenuCategory(dishes, (dish) => dish.category).map(({ name, items }) => [
        name,
        items.map((dish) => dish.id),
      ]),
    ).toEqual([
      ['MAINS', ['a', 'c', 'd']],
      ['Soups', ['b']],
      ['Menu', ['e', 'f']],
    ]);
  });
});

describe('S13 preview reads owner-prepared bundles from its own bucket', () => {
  it.each(['first', 'last', 'revoked', 'missing'])(
    'checks the exact owner menu among 101 publications (%s)',
    async (position) => {
      const req = await request([{ dish_id: soupId }]);
      const data = readFileSync('frontend/diner/src/menu/fixture-assets/portion-demo/photo.jpg');
      const digest = createHash('sha256').update(data).digest('hex');
      const built = await produceMenuBundle(req, new Map([[soupId, source()]]), new Map(), {
        ownerPhotos: new Map([
          [soupId, photo({ sha256: digest, url: assetUrl(origin, venue, photoId, digest) })],
        ]),
        missingPhoto: 'text_only',
      });
      const owner = {
        venueId: venue,
        menuId: req.menu_id,
        publicationId: crypto.randomUUID(),
        menuRevisionId: built.menuRevisionId,
        bundle: { url: built.bundleUrl, contentHash: built.contentHash },
      };
      const menus = Array.from({ length: 100 }, () => ({ menu_id: crypto.randomUUID() }));
      menus.splice(position === 'first' ? 0 : 100, 0, { menu_id: req.menu_id });
      const key = `menu-assets/${venue}/${photoId}/${digest}`;
      const query = vi.fn(async (sql: string, params?: string[]) => {
        if (sql.includes('SELECT menu_id FROM app_private.menu_publication_current'))
          return { rows: menus };
        if (
          sql.includes('publication.menu_id AS') &&
          params?.[1] === req.menu_id &&
          !sql.includes('ORDER BY')
        )
          return { rows: [owner] };
        if (sql.includes('SELECT 1 FROM app_private.menu_publication_current'))
          return { rows: params?.[2] === owner.publicationId ? [{}] : [] };
        if (sql.includes('FROM app_private.dish_draft_photo'))
          return {
            rows: position === 'revoked' ? [] : [{ storage_key: key, content_type: 'image/jpeg' }],
          };
        return { rows: [] };
      });
      const storage = {
        put: vi.fn(),
        get: vi.fn(async (path: string) => ({
          arrayBuffer: async () => Uint8Array.from(path === key ? data : built.bytes).buffer,
        })),
      };
      const result = await readPreparedAsset(
        { query } as unknown as Client,
        storage,
        venue,
        photoId,
        position === 'missing' ? hash : digest,
      );
      if (position === 'revoked' || position === 'missing') expect(result).toBeNull();
      else expect(result?.bytes).toEqual(new Uint8Array(data));
      expect(storage.get.mock.calls.map(([path]) => path)).toEqual([
        `prepared-menus/${venue}/${req.menu_id}/${built.menuRevisionId}.json`,
        ...(position === 'first' || position === 'last' ? [key] : []),
      ]);
      expect(query.mock.calls.length).toBeLessThanOrEqual(17);
      expect(storage.put).not.toHaveBeenCalled();
    },
  );

  it('reads the stored bytes without fetching and accepts its own photo and logo addresses', async () => {
    const req = await request([{ dish_id: soupId }]);
    req.restaurant.logo = {
      url: `${origin}${PREPARED_ASSET_PATH}/${venue}/logo/${hash}.png`,
      width: 8,
      height: 4,
      alt: 'Synthetic Cafe logo',
    };
    const built = await produceMenuBundle(req, new Map([[soupId, source()]]), new Map(), {
      ownerPhotos: new Map([[soupId, photo()]]),
      missingPhoto: 'text_only',
    });
    const menu = {
      venueId: venue,
      menuId: req.menu_id,
      menuRevisionId: built.menuRevisionId,
      contentApprovalId: built.contentApprovalId,
      assetApprovalId: built.assetApprovalId,
      contentHash: built.contentHash,
      assetManifestHash: built.assetManifestHash,
      bundleUrl: built.bundleUrl,
      reviewVersion: 0,
      publicationVersion: 0,
      publishedRevisionId: null,
    };
    const reads: string[] = [];
    const send = async () => {
      throw new Error('must not fetch its own bundle');
    };
    const content = await fetchPreparedMenu(menu, send as unknown as typeof fetch, {
      origin,
      read: async (key) => {
        reads.push(key);
        return built.bytes;
      },
    });
    expect(content.menu_revision_id).toBe(built.menuRevisionId);
    expect(reads).toEqual([`prepared-menus/${venue}/${req.menu_id}/${built.menuRevisionId}.json`]);
    // A bundle address for another revision, or another host's bundle, is refused.
    await expect(
      fetchPreparedMenu({ ...menu, menuRevisionId: req.menu_id }, send as unknown as typeof fetch, {
        origin,
        read: async () => built.bytes,
      }),
    ).rejects.toThrow();
    await expect(
      fetchPreparedMenu(menu, send as unknown as typeof fetch, {
        origin: 'https://other.example.test',
        read: async () => built.bytes,
      }),
    ).rejects.toThrow();
  });
});

describe('Part A HTTP boundary', () => {
  const venueId = '00000000-0000-4000-8000-000000000001';
  const actorId = '00000000-0000-4000-8000-000000000002';
  const rev = '00000000-0000-4000-8000-000000000003';
  const headers = { Authorization: 'Bearer synthetic-only' };
  const env = { APP_ENV: 'staging' };

  it('prepares only for a signed-in actor on staging/local, with the request origin', async () => {
    const { createApp } = await import('./index');
    const prepareOwnerMenu = vi.fn(async () => ({
      menuId: rev,
      menuRevisionId: rev,
      completeDishes: 1,
      diagnostics: [],
      status: 'inserted' as const,
    }));
    const app = createApp({ verify: async () => actorId, execute: vi.fn(), prepareOwnerMenu });
    const path = `/venues/${venueId}/prepared-menus/prepare`;
    expect((await app.request(path, { method: 'POST' }, env)).status).toBe(401);
    expect(
      (
        await app.request(
          `https://api.peekaplate.app${path}`,
          { method: 'POST', headers },
          { APP_ENV: 'production' },
        )
      ).status,
    ).toBe(404);
    expect(prepareOwnerMenu).not.toHaveBeenCalled();
    const ok = await app.request(
      `https://api.example.test${path}`,
      { method: 'POST', headers },
      env,
    );
    expect(ok.status).toBe(200);
    expect(prepareOwnerMenu).toHaveBeenCalledWith(
      actorId,
      venueId,
      'https://api.example.test',
      env,
    );
  });

  it('serves authorized public bytes without caching, and 404s otherwise', async () => {
    const { createApp } = await import('./index');
    const readPreparedBundle = vi.fn(async (_v: string, _m: string, r: string) =>
      r === rev ? new TextEncoder().encode('{"ok":true}') : null,
    );
    const readPreparedAsset = vi.fn(async () => ({
      bytes: new Uint8Array([1, 2, 3]),
      contentType: 'image/png',
    }));
    const readPreparedLogo = vi.fn(async () => ({
      bytes: new Uint8Array([4, 5, 6]),
      contentType: 'image/png',
    }));
    const app = createApp({
      verify: async () => actorId,
      execute: vi.fn(),
      readPreparedBundle,
      readPreparedAsset,
      readPreparedLogo,
    });
    const bundle = await app.request(
      `/public/prepared-bundles/${venueId}/${venueId}/${rev}.json`,
      { headers: { Origin: 'https://peekaplate-diner-staging.pages.dev' } },
      env,
    );
    expect(bundle.status).toBe(200);
    expect(bundle.headers.get('Cache-Control')).toBe('no-store');
    expect(bundle.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://peekaplate-diner-staging.pages.dev',
    );
    expect(await bundle.text()).toBe('{"ok":true}');
    expect(
      (await app.request(`/public/prepared-bundles/${venueId}/${venueId}/${venueId}.json`, {}, env))
        .status,
    ).toBe(404);
    expect(
      (await app.request(`/public/prepared-bundles/${venueId}/${venueId}/../x.json`, {}, env))
        .status,
    ).toBe(404);
    const dishPhoto = await app.request(
      `/public/prepared-assets/${venueId}/${rev}/${'a'.repeat(64)}`,
      {},
      env,
    );
    expect(dishPhoto.status).toBe(200);
    expect(dishPhoto.headers.get('Content-Type')).toBe('image/png');
    expect(dishPhoto.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(
      (await app.request(`/public/prepared-assets/${venueId}/${rev}/not-a-hash`, {}, env)).status,
    ).toBe(404);
    const logo = await app.request(
      `/public/prepared-assets/${venueId}/logo/${'b'.repeat(64)}.png`,
      {},
      env,
    );
    expect(logo.status).toBe(200);
    expect(readPreparedLogo).toHaveBeenCalledWith(venueId, 'b'.repeat(64), 'png', env);
    expect(readPreparedAsset).toHaveBeenCalledTimes(1);
    for (const bad of [`logo/${'b'.repeat(64)}.gif`, 'logo/short.png'])
      expect((await app.request(`/public/prepared-assets/${venueId}/${bad}`, {}, env)).status).toBe(
        404,
      );
  });
});

describe('selectApprovedPortionSource', () => {
  const draftId = '55555555-5555-4555-8555-555555555551';
  const baseParams = { venueId: venue, draftId, photoId, sourceHash: hash };
  const v2Key = previewKey(venue, draftId, photoId, hash, {}, 2);
  const v3Key = previewKey(venue, draftId, photoId, hash, {}, 3);

  function memoryStorage(entries: Record<string, unknown>): PreparedStorage {
    const map = new Map<string, Uint8Array>();
    for (const [key, value] of Object.entries(entries)) {
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      map.set(key, new TextEncoder().encode(text));
    }
    return {
      async get(key) {
        const bytes = map.get(key);
        if (!bytes) return null;
        return {
          async arrayBuffer() {
            return Uint8Array.from(bytes).buffer;
          },
        };
      },
      async put() {
        return undefined;
      },
    };
  }

  it('retains approved v2 when v3 record.json is status processing', async () => {
    const storage = memoryStorage({
      [`${v2Key}/record.json`]: { status: 'approved' },
      [`${v2Key}/approval.json`]: { approved: true },
      [`${v3Key}/record.json`]: { status: 'processing' },
    });
    await expect(selectApprovedPortionSource(storage, baseParams)).resolves.toEqual({
      composed: true,
      composition: {},
      compositionVersion: 2,
    });
  });

  it.each([
    'processor_busy',
    'processing_timeout',
    'processing_interrupted',
    'service_unavailable',
  ])('falls back to approved v2 when v3 failed with %s', async (failureReason) => {
    const storage = memoryStorage({
      [`${v2Key}/record.json`]: { status: 'approved' },
      [`${v2Key}/approval.json`]: { approved: true },
      [`${v3Key}/record.json`]: { status: 'failed', failureReason },
    });
    await expect(selectApprovedPortionSource(storage, baseParams)).resolves.toEqual({
      composed: true,
      composition: {},
      compositionVersion: 2,
    });
  });

  it('blocks republishing legacy v2 when v3 is needs_review or processing_failed', async () => {
    const needsReview = memoryStorage({
      [`${v2Key}/record.json`]: { status: 'approved' },
      [`${v2Key}/approval.json`]: { approved: true },
      [`${v3Key}/record.json`]: { status: 'needs_review' },
    });
    await expect(selectApprovedPortionSource(needsReview, baseParams)).resolves.toBeNull();

    const processingFailed = memoryStorage({
      [`${v2Key}/record.json`]: { status: 'approved' },
      [`${v2Key}/approval.json`]: { approved: true },
      [`${v3Key}/record.json`]: { status: 'failed', failureReason: 'processing_failed' },
    });
    await expect(selectApprovedPortionSource(processingFailed, baseParams)).resolves.toBeNull();
  });

  it('prefers approved v3 over approved v2 and falls back to approved v1 when newer records are absent', async () => {
    const bothApproved = memoryStorage({
      [`${v2Key}/record.json`]: { status: 'needs_review' },
      [`${v2Key}/approval.json`]: { approved: true },
      [`${v3Key}/record.json`]: { status: 'needs_review' },
      [`${v3Key}/approval.json`]: { approved: true },
    });
    await expect(selectApprovedPortionSource(bothApproved, baseParams)).resolves.toEqual({
      composed: true,
      composition: {},
      compositionVersion: 3,
    });

    const v1Key = previewKey(venue, draftId, photoId, hash, {}, 1);
    const v1Only = memoryStorage({
      [`${v1Key}/record.json`]: { status: 'needs_review' },
      [`${v1Key}/approval.json`]: { approved: true },
    });
    await expect(selectApprovedPortionSource(v1Only, baseParams)).resolves.toEqual({
      composed: true,
      composition: {},
      compositionVersion: 1,
    });
  });

  it('falls back across v3 and v2 to approved v1 on transient states, but blocks on superseding v2 states', async () => {
    const v1Key = previewKey(venue, draftId, photoId, hash, {}, 1);
    const v3ProcessingV2Missing = memoryStorage({
      [`${v1Key}/record.json`]: { status: 'needs_review' },
      [`${v1Key}/approval.json`]: { approved: true },
      [`${v3Key}/record.json`]: { status: 'processing' },
    });
    await expect(selectApprovedPortionSource(v3ProcessingV2Missing, baseParams)).resolves.toEqual({
      composed: true,
      composition: {},
      compositionVersion: 1,
    });

    const bothTransient = memoryStorage({
      [`${v1Key}/record.json`]: { status: 'needs_review' },
      [`${v1Key}/approval.json`]: { approved: true },
      [`${v2Key}/record.json`]: { status: 'failed', failureReason: 'processor_busy' },
      [`${v3Key}/record.json`]: { status: 'failed', failureReason: 'processing_timeout' },
    });
    await expect(selectApprovedPortionSource(bothTransient, baseParams)).resolves.toEqual({
      composed: true,
      composition: {},
      compositionVersion: 1,
    });

    const v2NeedsReview = memoryStorage({
      [`${v1Key}/record.json`]: { status: 'needs_review' },
      [`${v1Key}/approval.json`]: { approved: true },
      [`${v2Key}/record.json`]: { status: 'needs_review' },
      [`${v3Key}/record.json`]: { status: 'failed', failureReason: 'processor_busy' },
    });
    await expect(selectApprovedPortionSource(v2NeedsReview, baseParams)).resolves.toBeNull();

    const v2ProcessingFailed = memoryStorage({
      [`${v1Key}/record.json`]: { status: 'needs_review' },
      [`${v1Key}/approval.json`]: { approved: true },
      [`${v2Key}/record.json`]: { status: 'failed', failureReason: 'processing_failed' },
      [`${v3Key}/record.json`]: { status: 'failed', failureReason: 'service_unavailable' },
    });
    await expect(selectApprovedPortionSource(v2ProcessingFailed, baseParams)).resolves.toBeNull();
  });

  it.each(['invalid_mask', 'angle_normalization_unavailable', 'angle_budget_exhausted', undefined])(
    'blocks legacy v2 when v3 failed with non-transient reason %s',
    async (failureReason) => {
      const record = failureReason ? { status: 'failed', failureReason } : { status: 'failed' };
      const storage = memoryStorage({
        [`${v2Key}/record.json`]: { status: 'needs_review' },
        [`${v2Key}/approval.json`]: { approved: true },
        [`${v3Key}/record.json`]: record,
      });
      await expect(selectApprovedPortionSource(storage, baseParams)).resolves.toBeNull();
    },
  );

  it('returns null when no approvals exist or when a newer record is malformed', async () => {
    await expect(selectApprovedPortionSource(memoryStorage({}), baseParams)).resolves.toBeNull();

    const malformedV3 = memoryStorage({
      [`${v2Key}/record.json`]: { status: 'needs_review' },
      [`${v2Key}/approval.json`]: { approved: true },
      [`${v3Key}/record.json`]: '{not-valid-json',
    });
    await expect(selectApprovedPortionSource(malformedV3, baseParams)).resolves.toBeNull();
  });

  it('falls back to legacy approval when composed records are absent', async () => {
    const legacyKey = previewKey(venue, draftId, photoId, hash);
    const legacyOnly = memoryStorage({
      [`${legacyKey}/approval.json`]: { approved: true },
    });
    await expect(selectApprovedPortionSource(legacyOnly, baseParams)).resolves.toEqual({
      composed: false,
      composition: {},
      compositionVersion: 1,
    });
  });

  it('preserves alternate-photo source identity and approval requirements', async () => {
    const altPhotoId = '66666666-6666-4666-8666-666666666661';
    const altKey = previewKey(venue, draftId, photoId, hash, { reference_photo_id: altPhotoId }, 2);
    const legacyKey = previewKey(venue, draftId, photoId, hash);
    const unapprovedAlt = memoryStorage({
      [`${legacyKey}/approval.json`]: { approved: true },
      [`${altKey}/record.json`]: { status: 'needs_review' },
    });
    await expect(
      selectApprovedPortionSource(unapprovedAlt, {
        ...baseParams,
        approvedAlternatePhotoId: altPhotoId,
      }),
    ).resolves.toBeNull();

    const approvedAlt = memoryStorage({
      [`${altKey}/record.json`]: { status: 'needs_review' },
      [`${altKey}/approval.json`]: { approved: true },
    });
    await expect(
      selectApprovedPortionSource(approvedAlt, {
        ...baseParams,
        approvedAlternatePhotoId: altPhotoId,
      }),
    ).resolves.toEqual({
      composed: true,
      composition: { reference_photo_id: altPhotoId },
      compositionVersion: 2,
    });
  });
});

describe('±5° tilt rollback proof (processor-only vs publication-level)', () => {
  const draftId = '66666666-6666-4666-8666-666666666667';
  const actorId = '77777777-7777-4777-8777-777777777777';
  const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

  function makePortionFixture(tiltDegrees: 3 | 5) {
    const layers = [
      { name: 'background.svg', depth: 0, bytes: Buffer.from('<svg/>') },
      {
        name: 'dish.webp',
        depth: 1,
        bytes: Buffer.from(`synthetic-foreground-${tiltDegrees}deg`),
      },
    ];
    const privatePortion = PublicPortionSchema.parse({
      schema_version: 1,
      dish_id: draftId,
      dish_revision_id: photoId,
      width: 64,
      height: 64,
      motion: { max_yaw_degrees: tiltDegrees, max_pitch_degrees: tiltDegrees },
      layers: layers.map((layer) => ({
        url: `https://portion-ingestion.invalid/portion_${tiltDegrees}deg/${layer.name}`,
        depth: layer.depth,
        sha256: digest(layer.bytes),
        size_bytes: layer.bytes.length,
      })),
    });
    const approval = {
      schema_version: 1 as const,
      status: 'approved' as const,
      source_sha256: hash,
      portion_sha256: digest(Buffer.from(JSON.stringify(privatePortion))),
      approved_by: actorId,
      approved_at: '2026-12-20T10:00:00.000Z',
    };
    const prepared = prepareApprovedPortion(
      {
        venueId: venue,
        dishId: soupId,
        dishRevisionId: soupRevision,
        publicationEligible: false,
        portion: privatePortion,
        layers: layers.map((layer) => ({
          name: layer.name,
          sha256: digest(layer.bytes),
          size_bytes: layer.bytes.length,
          base64: layer.bytes.toString('base64'),
        })),
        approval,
      },
      {
        venueId: venue,
        dishId: soupId,
        dishRevisionId: soupRevision,
        draftId,
        photoId,
        sourceHash: hash,
        assetBaseUrl: `${origin}${PREPARED_ASSET_PATH}`,
      },
    );
    return { privatePortion, approval, prepared, layers };
  }

  it('proves rolling back only the processor container leaves an already-stored ±5° preview in use', async () => {
    const fiveDeg = makePortionFixture(5);
    const key = previewKey(venue, draftId, photoId, hash);
    const recordBytes = new TextEncoder().encode(
      JSON.stringify({
        status: 'needs_review',
        photo_sha256: hash,
        dish_id: draftId,
        draft_revision_id: photoId,
        portion: fiveDeg.privatePortion,
      }),
    );
    const bucketValues = new Map<string, Uint8Array>([[`${key}/record.json`, recordBytes]]);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    try {
      // Even after rolling back the processor container to ±3°, an already-stored ±5° preview slot
      // is returned directly without invoking the processor, and remains the active preview.
      const result = await processPrivateDishPhoto({
        env: {
          PORTION_SERVICE_URL: 'https://portions.example.test/',
          PORTION_SERVICE_SECRET: 'synthetic-secret',
        } as never,
        bucket: {
          get: async (k: string) => {
            const bytes = bucketValues.get(k);
            return bytes
              ? {
                  etag: digest(bytes),
                  size: bytes.byteLength,
                  arrayBuffer: async () => Uint8Array.from(bytes).buffer,
                }
              : null;
          },
          put: vi.fn(),
          delete: vi.fn(),
        } as never,
        venueId: venue,
        draftId,
        photoId,
        sourceKey: 'source',
        sourceHash: hash,
        sourceSize: 16,
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(result.status).toBe('needs_review');
      if (result.status !== 'needs_review') throw new Error('expected needs_review');
      expect(result.portion?.motion).toEqual({ max_yaw_degrees: 5, max_pitch_degrees: 5 });

      // After replacing the container with a ±3° (unset or PEEKAPLATE_PORTION_TILT_DEGREES=3) runtime,
      // a fresh preview for a new photo slot invokes the processor and produces a ±3° preview.
      const freshPhotoId = '33333333-3333-4333-8333-333333333399';
      const freshPhotoBytes = new TextEncoder().encode('fresh-photo-after-container-rollback');
      const freshPhotoHash = digest(freshPhotoBytes);
      const freshThreeDeg = makePortionFixture(3);
      const freshPortion = { ...freshThreeDeg.privatePortion, dish_revision_id: freshPhotoId };
      const freshLayers = Object.fromEntries(
        freshPortion.layers.map((layer, index) => [
          layer.url,
          freshThreeDeg.layers[index]!.bytes.toString('base64'),
        ]),
      );
      bucketValues.set('fresh-source', freshPhotoBytes);
      const revertedFetch = vi.fn(async () =>
        Response.json({
          status: 'ready',
          publication_eligible: false,
          portion: freshPortion,
          layers: freshLayers,
        }),
      );
      vi.stubGlobal('fetch', revertedFetch);
      const freshResult = await processPrivateDishPhoto({
        env: {
          PORTION_SERVICE_URL: 'https://portions.example.test/',
          PORTION_SERVICE_SECRET: 'synthetic-secret',
        } as never,
        bucket: {
          get: async (k: string) => {
            const bytes = bucketValues.get(k);
            return bytes
              ? {
                  etag: digest(bytes),
                  size: bytes.byteLength,
                  arrayBuffer: async () => Uint8Array.from(bytes).buffer,
                }
              : null;
          },
          put: async (k: string, value: string | ArrayBuffer | Uint8Array) => {
            const bytes =
              typeof value === 'string'
                ? new TextEncoder().encode(value)
                : value instanceof Uint8Array
                  ? Uint8Array.from(value)
                  : new Uint8Array(value);
            bucketValues.set(k, bytes);
            return { etag: digest(bytes) };
          },
          delete: vi.fn(),
        } as never,
        venueId: venue,
        draftId,
        photoId: freshPhotoId,
        sourceKey: 'fresh-source',
        sourceHash: freshPhotoHash,
        sourceSize: freshPhotoBytes.byteLength,
      });
      expect(revertedFetch).toHaveBeenCalledTimes(1);
      expect(freshResult.status).toBe('needs_review');
      if (freshResult.status !== 'needs_review') throw new Error('expected needs_review');
      expect(freshResult.portion?.motion).toEqual({ max_yaw_degrees: 3, max_pitch_degrees: 3 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('exercises real prepare -> approve -> publish -> fetch rollback from ±5° to photo-only and ±3°', async () => {
    // Legacy origin/develop strictObject schema enforcing the pre-change max(3) tilt cap.
    const LegacyDevelopPublicMenuBundleSchema = z.strictObject({
      schema_version: z.literal(1),
      venue_id: z.uuid(),
      menu_id: z.uuid(),
      menu_revision_id: z.uuid(),
      restaurant: z.strictObject({
        name: z.string().min(1),
        logo: z.null(),
      }),
      categories: z.array(
        z.strictObject({
          category_id: z.uuid(),
          name: z.string().min(1),
          dishes: z.array(
            z.strictObject({
              dish_id: z.uuid(),
              dish_revision_id: z.uuid(),
              complete: z.literal(true),
              name: z.string().min(1),
              description: z.string(),
              price: z.strictObject({
                amount: z.string(),
                currency: z.string(),
              }),
              ingredients: z.array(
                z.strictObject({
                  ingredient_id: z.uuid(),
                  name: z.string(),
                  description: z.string().nullable(),
                }),
              ),
              allergens: z.array(z.string()).nullable(),
              dietary: z.array(z.string()),
              serving_count: z.number().int().min(1).max(100).optional(),
              images: z
                .strictObject({
                  card: z.strictObject({
                    url: z.url(),
                    width: z.number().int().positive(),
                    height: z.number().int().positive(),
                    alt: z.string().min(1),
                  }),
                  detail: z.strictObject({
                    url: z.url(),
                    width: z.number().int().positive(),
                    height: z.number().int().positive(),
                    alt: z.string().min(1),
                  }),
                })
                .nullable(),
              portion: z
                .strictObject({
                  schema_version: z.literal(1),
                  dish_id: z.uuid(),
                  dish_revision_id: z.uuid(),
                  width: z.number().int().positive().max(2048),
                  height: z.number().int().positive().max(2048),
                  motion: z
                    .strictObject({
                      max_yaw_degrees: z.number().min(0).max(3),
                      max_pitch_degrees: z.number().min(0).max(3),
                    })
                    .optional(),
                  layers: z
                    .array(
                      z.strictObject({
                        url: z.url(),
                        sha256: z.string().regex(/^[a-f0-9]{64}$/),
                        size_bytes: z.number().int().positive(),
                        depth: z.number().min(0).max(1),
                      }),
                    )
                    .min(2)
                    .max(6),
                })
                .optional(),
            }),
          ),
        }),
      ),
    });

    const makeJpeg = (width: number, height: number) =>
      Uint8Array.from([
        255,
        216,
        255,
        192,
        0,
        11,
        8,
        (height >> 8) & 0xff,
        height & 0xff,
        (width >> 8) & 0xff,
        width & 0xff,
        1,
        1,
        17,
        0,
        255,
        217,
      ]);

    const objects = new Map<string, Uint8Array>();
    const storage: PreparedStorage = {
      get: async (key) => {
        const bytes = objects.get(key);
        return bytes ? { arrayBuffer: async () => Uint8Array.from(bytes).buffer } : null;
      },
      put: async (key, bytes, options) => {
        if (options?.onlyIf?.etagDoesNotMatch === '*' && objects.has(key)) return null;
        objects.set(key, new Uint8Array(bytes));
        return { key };
      },
    };
    const ownHost = {
      origin,
      read: async (key: string) => {
        const bytes = objects.get(key);
        return bytes ? Uint8Array.from(bytes) : null;
      },
    };
    const putJson = (key: string, value: unknown) =>
      objects.set(key, new TextEncoder().encode(JSON.stringify(value)));

    type DishCurrentState = {
      dish_id: string;
      revision_id: string;
      version: number;
      name: string;
      description: string;
      approved_facts: Record<string, unknown>;
    };
    type PhotoState = {
      id: string;
      draft_id: string;
      source_hash: string;
      storage_key: string;
      content_type: string;
    };
    type PreparedMenuState = {
      tenant_id: string;
      menu_id: string;
      menu_revision_id: string;
      content_approval_id: string;
      content_hash: string;
      asset_approval_id: string;
      asset_manifest_hash: string;
      bundle_url: string;
      created_at: number;
    };
    type MenuApprovalState = {
      tenant_id: string;
      approval_id: string;
      menu_id: string;
      review_version: number;
      menu_revision_id: string;
      content_approval_id: string;
      content_hash: string;
      asset_approval_id: string;
      asset_manifest_hash: string;
      approved_by: string;
    };
    type MenuPublicationState = {
      tenant_id: string;
      menu_id: string;
      version: number;
      publication_id: string;
      approval_id: string;
      publication_hash: string;
      availability_version: number;
      status: 'published' | 'withdrawn';
    };

    const state = {
      dishDrafts: [
        {
          id: draftId,
          draft_version: 1,
          review_status: 'accepted' as const,
          published_dish_id: soupId,
          verification_status: 'verified',
        },
      ],
      dishCurrent: new Map<string, DishCurrentState>(),
      dishDraftPhotos: new Map<string, PhotoState>(),
      preparedMenus: new Map<string, PreparedMenuState>(),
      menuApprovals: new Map<string, MenuApprovalState>(),
      menuReviewCurrent: new Map<string, { version: number; approval_id: string }>(),
      menuPublications: new Map<string, MenuPublicationState>(),
      restaurantLinks: new Map<string, string>(),
      esEvents: [] as Array<{ stream_type: string; version: number; event_type: string }>,
      esCommands: new Map<string, { request_hash: string; result: unknown }>(),
      createdOrder: 0,
    };

    const client = {
      query: async (sql: string, params: unknown[] = []) => {
        const q = sql.replace(/\s+/g, ' ').trim();
        if (
          q.startsWith('BEGIN') ||
          q.startsWith('COMMIT') ||
          q.startsWith('ROLLBACK') ||
          q.startsWith('SET LOCAL') ||
          q.startsWith('SELECT set_config') ||
          q.startsWith('SELECT pg_advisory_xact_lock')
        ) {
          return { rows: [] };
        }
        if (q.includes('FROM app_private.staff_membership')) {
          return {
            rows: params[0] === venue && params[1] === actorId ? [{ permission: 'owner' }] : [],
          };
        }
        if (q.includes('FROM app_private.es_command')) {
          const key = `${params[0]}:${params[1]}:${params[2]}`;
          const found = state.esCommands.get(key);
          return { rows: found ? [found] : [] };
        }
        if (q.startsWith('INSERT INTO app_private.es_command')) {
          const key = `${params[1]}:${params[2]}:${params[4]}`;
          state.esCommands.set(key, {
            request_hash: String(params[6]),
            result: JSON.parse(String(params[7])),
          });
          return { rows: [] };
        }
        if (q.startsWith('INSERT INTO app_private.outbox')) {
          return { rows: [] };
        }
        if (q.startsWith('INSERT INTO app_private.es_event')) {
          const streamType = q.includes("'menu_review'") ? 'menu_review' : 'menu_publication';
          const eventType = q.includes("'menu.review.approved'")
            ? 'menu.review.approved'
            : 'menu.published';
          state.esEvents.push({
            stream_type: streamType,
            version: Number(params[3]),
            event_type: eventType,
          });
          return { rows: [] };
        }
        if (q.includes('SELECT d.id, d.draft_version, d.review_status')) {
          return {
            rows: state.dishDrafts.map((d) => ({
              ...d,
              extraction_id: null,
              review_version: null,
              has_session: false,
            })),
          };
        }
        if (
          q.includes(
            'SELECT dish_id, revision_id, name, description, approved_facts FROM app_private.dish_current',
          )
        ) {
          const ids = params[1] as string[];
          return {
            rows: ids
              .map((id) => state.dishCurrent.get(id))
              .filter((row): row is DishCurrentState => Boolean(row)),
          };
        }
        if (
          q.includes('SELECT published_dish_id, price_amount::text') ||
          q.includes('JOIN app_private.extraction_review_session')
        ) {
          return { rows: [] };
        }
        if (q.includes('FROM app_private.venues v LEFT JOIN app_private.restaurant_profile')) {
          return {
            rows: [
              {
                name: 'Synthetic Cafe',
                venue_name: 'Synthetic Cafe',
                storage_key: null,
                content_type: null,
                source_hash: null,
              },
            ],
          };
        }
        if (
          q.includes(
            'SELECT d.published_dish_id AS dish_id, p.id, p.source_hash, p.storage_key, p.content_type',
          )
        ) {
          const dishIds = new Set(params[1] as string[]);
          const photoIds = new Set(params[2] as string[]);
          const rows = [];
          for (const draft of state.dishDrafts) {
            if (!dishIds.has(draft.published_dish_id)) continue;
            for (const p of state.dishDraftPhotos.values()) {
              if (p.draft_id === draft.id && photoIds.has(p.id)) {
                rows.push({ dish_id: draft.published_dish_id, ...p });
              }
            }
          }
          return { rows };
        }
        if (q.includes('SELECT app_private.admit_owner_prepared_menu')) {
          const [
            menuIdArg,
            menuRevisionId,
            contentApprovalId,
            contentHash,
            assetApprovalId,
            assetManifestHash,
            bundleUrl,
          ] = params as string[];
          const key = `${menuIdArg}:${menuRevisionId}`;
          if (state.preparedMenus.has(key)) {
            return { rows: [{ status: 'already_present' }] };
          }
          state.createdOrder += 1;
          state.preparedMenus.set(key, {
            tenant_id: venue,
            menu_id: menuIdArg!,
            menu_revision_id: menuRevisionId!,
            content_approval_id: contentApprovalId!,
            content_hash: contentHash!,
            asset_approval_id: assetApprovalId!,
            asset_manifest_hash: assetManifestHash!,
            bundle_url: bundleUrl!,
            created_at: state.createdOrder,
          });
          return { rows: [{ status: 'inserted' }] };
        }
        if (q.includes('SELECT subject.tenant_id AS "venueId"')) {
          const rows = [...state.preparedMenus.values()]
            .sort((a, b) => b.created_at - a.created_at)
            .map((subject) => {
              const review = state.menuReviewCurrent.get(subject.menu_id);
              const pub = state.menuPublications.get(subject.menu_id);
              const approved = pub ? state.menuApprovals.get(pub.approval_id) : undefined;
              return {
                venueId: subject.tenant_id,
                menuId: subject.menu_id,
                menuRevisionId: subject.menu_revision_id,
                contentApprovalId: subject.content_approval_id,
                assetApprovalId: subject.asset_approval_id,
                contentHash: subject.content_hash,
                assetManifestHash: subject.asset_manifest_hash,
                bundleUrl: subject.bundle_url,
                reviewVersion: review?.version ?? 0,
                publicationVersion: pub?.version ?? 0,
                publishedRevisionId:
                  pub?.status === 'published' ? (approved?.menu_revision_id ?? null) : null,
              };
            });
          return { rows };
        }
        if (q.includes('SELECT version FROM app_private.menu_review_current')) {
          const found = state.menuReviewCurrent.get(String(params[1]));
          return { rows: found ? [{ version: found.version }] : [] };
        }
        if (
          q.includes(
            'SELECT content_hash, asset_manifest_hash FROM app_private.menu_review_subject',
          )
        ) {
          const found = state.preparedMenus.get(`${params[1]}:${params[2]}`);
          if (
            found &&
            found.content_approval_id === params[3] &&
            found.asset_approval_id === params[4]
          ) {
            return {
              rows: [
                {
                  content_hash: found.content_hash,
                  asset_manifest_hash: found.asset_manifest_hash,
                },
              ],
            };
          }
          return { rows: [] };
        }
        if (q.includes('SELECT bundle_url FROM app_private.public_menu_bundle')) {
          const found = state.preparedMenus.get(`${params[1]}:${params[2]}`);
          return { rows: found ? [{ bundle_url: found.bundle_url }] : [] };
        }
        if (q.includes('SELECT p.dish_id, p.revision_id') && q.includes('AS ready')) {
          return {
            rows: state.dishDrafts.map((draft) => {
              const current = state.dishCurrent.get(draft.published_dish_id);
              return {
                dish_id: current?.dish_id ?? null,
                revision_id: current?.revision_id ?? null,
                ready: Boolean(
                  draft.verification_status === 'verified' &&
                    draft.review_status === 'accepted' &&
                    current?.revision_id,
                ),
              };
            }),
          };
        }
        if (q.startsWith('INSERT INTO app_private.menu_approval')) {
          const approval: MenuApprovalState = {
            tenant_id: String(params[0]),
            approval_id: String(params[1]),
            menu_id: String(params[2]),
            review_version: Number(params[3]),
            menu_revision_id: String(params[4]),
            content_approval_id: String(params[5]),
            content_hash: String(params[6]),
            asset_approval_id: String(params[7]),
            asset_manifest_hash: String(params[8]),
            approved_by: String(params[9]),
          };
          state.menuApprovals.set(approval.approval_id, approval);
          return { rows: [] };
        }
        if (q.startsWith('INSERT INTO app_private.menu_review_current')) {
          state.menuReviewCurrent.set(String(params[1]), {
            version: Number(params[2]),
            approval_id: String(params[3]),
          });
          return { rows: [] };
        }
        if (
          q.includes(
            'SELECT version, availability_version FROM app_private.menu_publication_current',
          )
        ) {
          const found = state.menuPublications.get(String(params[1]));
          return {
            rows: found
              ? [{ version: found.version, availability_version: found.availability_version }]
              : [],
          };
        }
        if (
          q.includes(
            'SELECT approval_id, menu_revision_id, content_hash, asset_manifest_hash FROM app_private.menu_approval',
          )
        ) {
          const found = state.menuApprovals.get(String(params[2]));
          return { rows: found && found.menu_id === params[1] ? [found] : [] };
        }
        if (q.startsWith('INSERT INTO app_private.menu_publication_current')) {
          state.menuPublications.set(String(params[1]), {
            tenant_id: String(params[0]),
            menu_id: String(params[1]),
            version: Number(params[2]),
            publication_id: String(params[3]),
            approval_id: String(params[4]),
            publication_hash: String(params[5]),
            availability_version: Number(params[6]),
            status: 'published',
          });
          return { rows: [] };
        }
        if (q.includes('SELECT slug FROM app_private.restaurant_menu_link')) {
          const slug = state.restaurantLinks.get(String(params[1]));
          return { rows: slug ? [{ slug }] : [] };
        }
        if (q.includes('SELECT name FROM app_private.venues WHERE id = $1')) {
          return { rows: [{ name: 'Synthetic Cafe' }] };
        }
        if (q.startsWith('INSERT INTO app_private.restaurant_menu_link')) {
          state.restaurantLinks.set(String(params[1]), String(params[2]));
          return { rows: [{ slug: String(params[2]) }] };
        }
        if (q.includes('SELECT link.slug FROM app_private.restaurant_menu_link link')) {
          const menuIdArg = String(params[1]);
          const pub = state.menuPublications.get(menuIdArg);
          const slug = state.restaurantLinks.get(menuIdArg);
          return { rows: pub?.status === 'published' && slug ? [{ slug }] : [] };
        }
        if (q.includes('SELECT * FROM app_private.resolve_restaurant_link($1)')) {
          const slugArg = String(params[0]);
          for (const [menuIdArg, slug] of state.restaurantLinks.entries()) {
            const pub = state.menuPublications.get(menuIdArg);
            if (slug === slugArg && pub?.status === 'published') {
              return { rows: [{ venueId: pub.tenant_id, menuId: menuIdArg }] };
            }
          }
          return { rows: [] };
        }
        if (q.includes('FROM app_private.menu_publication_current publication')) {
          const menuIdArg = String(params[1]);
          const pub = state.menuPublications.get(menuIdArg);
          if (!pub || pub.tenant_id !== params[0] || pub.status !== 'published') {
            return { rows: [] };
          }
          const approval = state.menuApprovals.get(pub.approval_id);
          if (!approval) return { rows: [] };
          const bundle = state.preparedMenus.get(`${menuIdArg}:${approval.menu_revision_id}`);
          if (!bundle) return { rows: [] };
          return {
            rows: [
              {
                schemaVersion: 1,
                venueId: pub.tenant_id,
                menuId: pub.menu_id,
                menuRevisionId: approval.menu_revision_id,
                publicationId: pub.publication_id,
                publicationHash: pub.publication_hash,
                availabilityVersion: pub.availability_version,
                tier: 'T0',
                bundle: {
                  url: bundle.bundle_url,
                  contentHash: approval.content_hash,
                  assetManifestHash: approval.asset_manifest_hash,
                },
              },
            ],
          };
        }
        throw new Error(`Unhandled SQL in stateful test client: ${q}`);
      },
    } as unknown as Client;

    const setVerifiedDishRevision = (params: {
      revisionId: string;
      version: number;
      photoId: string;
      photoBytes: Uint8Array;
      tiltDegrees?: 3 | 5;
    }) => {
      const photoHash = digest(params.photoBytes);
      const storageKey = `menu-assets/${venue}/${params.photoId}/${photoHash}`;
      objects.set(storageKey, params.photoBytes);
      state.dishDraftPhotos.set(params.photoId, {
        id: params.photoId,
        draft_id: draftId,
        source_hash: photoHash,
        storage_key: storageKey,
        content_type: 'image/jpeg',
      });
      state.dishCurrent.set(soupId, {
        dish_id: soupId,
        revision_id: params.revisionId,
        version: params.version,
        name: 'Fictional Lentil Soup',
        description: 'Slow cooked lentils.',
        approved_facts: {
          category: 'Soups',
          priceAmount: '9.50',
          priceCurrency: 'CAD',
          ingredients: ['lentils'],
          allergens: ['milk'],
          photoId: params.photoId,
          servingCount: 2,
        },
      });
      if (params.tiltDegrees === undefined)
        return { photoHash, layers: [] as Array<{ name: string; sha256: string }> };
      const key = previewKey(venue, draftId, params.photoId, photoHash);
      const layers = [
        { name: 'background.svg', depth: 0, bytes: Buffer.from('<svg/>') },
        {
          name: 'dish.webp',
          depth: 1,
          bytes: Buffer.from(`synthetic-foreground-${params.tiltDegrees}deg-${params.photoId}`),
        },
      ];
      const privatePortion = PublicPortionSchema.parse({
        schema_version: 1,
        dish_id: draftId,
        dish_revision_id: params.photoId,
        width: 64,
        height: 64,
        motion: {
          max_yaw_degrees: params.tiltDegrees,
          max_pitch_degrees: params.tiltDegrees,
        },
        layers: layers.map((layer) => ({
          url: `${origin}/portion_${params.tiltDegrees}deg/${layer.name}`,
          depth: layer.depth,
          sha256: digest(layer.bytes),
          size_bytes: layer.bytes.length,
        })),
      });
      putJson(`${key}/record.json`, {
        status: 'needs_review',
        photo_sha256: photoHash,
        dish_id: draftId,
        draft_revision_id: params.photoId,
        portion: privatePortion,
      });
      putJson(`${key}/approval.json`, {
        schema_version: 1,
        status: 'approved',
        source_sha256: photoHash,
        portion_sha256: digest(Buffer.from(JSON.stringify(privatePortion))),
        approved_by: actorId,
        approved_at: '2026-12-20T10:00:00.000Z',
      });
      for (const layer of layers) {
        objects.set(`${key}/${layer.name}`, Uint8Array.from(layer.bytes));
      }
      return {
        photoHash,
        key,
        layers: layers.map((layer) => ({ name: layer.name, sha256: digest(layer.bytes) })),
      };
    };

    const approveNoop = vi.fn(async () => {
      throw new Error('approve callback should not run for already-accepted drafts');
    });
    const failFetch = (async () => {
      throw new Error('must read prepared menu from own bucket');
    }) as unknown as typeof fetch;

    const { createApp } = await import('./index');
    const publicApp = createApp({
      verify: async () => actorId,
      execute: vi.fn(),
      resolveRestaurantLink: (slug) => resolveRestaurantLink(client, slug),
      readPublicMenu: (v, m) => readPublicMenu(client, v, m),
      issuePublicMenu: async (menu) => ({
        ...menu,
        menuToken: 'synthetic-menu-token',
        tokenExpiresAt: '2026-12-21T00:00:00.000Z',
      }),
      readPreparedBundle: (v, m, r) => readPreparedBundle(client, storage, v, m, r),
    });
    const readPublishedViaPublicUrl = async (slug: string) => {
      const resolvedRes = await publicApp.request(`/public/restaurants/${slug}`);
      expect(resolvedRes.status).toBe(200);
      const scope = (await resolvedRes.json()) as { venueId: string; menuId: string };
      const menuRes = await publicApp.request(
        `/public/venues/${scope.venueId}/menus/${scope.menuId}`,
      );
      expect(menuRes.status).toBe(200);
      const envelope = (await menuRes.json()) as {
        menuRevisionId: string;
        bundle: { url: string; contentHash: string };
      };
      const bundlePath = new URL(envelope.bundle.url).pathname;
      const bundleRes = await publicApp.request(bundlePath);
      expect(bundleRes.status).toBe(200);
      return {
        scope,
        envelope,
        bundlePath,
        bundle: await bundleRes.json(),
      };
    };

    // Step 1 (Publish ±5°): prepare -> approve -> publish -> fetch and verify ±5° motion & layer assets.
    const photo5Id = '33333333-3333-4333-8333-333333333351';
    const rev5Id = '44444444-4444-4444-8444-444444444451';
    const slot5 = setVerifiedDishRevision({
      revisionId: rev5Id,
      version: 1,
      photoId: photo5Id,
      photoBytes: makeJpeg(80, 60),
      tiltDegrees: 5,
    });
    const prep5 = await prepareOwnerMenu(client, actorId, venue, origin, storage, approveNoop);
    expect(prep5.status).toBe('inserted');
    const menu5 = (await listPreparedMenus(client, actorId, venue)).find(
      (m) => m.menuRevisionId === prep5.menuRevisionId,
    )!;
    expect(menu5).toBeDefined();
    const approval5 = await approveMenuRevision(
      client,
      actorId,
      venue,
      {
        commandId: '90000000-0000-4000-8000-000000000001',
        menuId: menu5.menuId,
        expectedVersion: 0,
        menuRevisionId: menu5.menuRevisionId,
        contentApprovalId: menu5.contentApprovalId,
        assetApprovalId: menu5.assetApprovalId,
      },
      storage,
    );
    const pub5 = await publishMenu(
      client,
      actorId,
      venue,
      {
        commandId: '90000000-0000-4000-8000-000000000002',
        menuId: menu5.menuId,
        expectedVersion: 0,
        approvalId: approval5.approvalId,
      },
      storage,
    );
    expect(pub5.status).toBe('published');
    expect(pub5.version).toBe(1);
    const fetched5 = await fetchPreparedMenu(menu5, failFetch, ownHost);
    const dish5 = fetched5.categories[0]!.dishes[0]!;
    expect(dish5.complete).toBe(true);
    if (!dish5.complete) throw new Error('expected complete dish');
    expect(dish5.portion?.motion).toEqual({ max_yaw_degrees: 5, max_pitch_degrees: 5 });
    for (const [index, layer] of slot5.layers.entries()) {
      expect(objects.has(`${slot5.key}/${layer.name}`)).toBe(true);
      expect(dish5.portion?.layers[index]?.sha256).toBe(layer.sha256);
    }
    expect(LegacyDevelopPublicMenuBundleSchema.safeParse(fetched5).success).toBe(false);
    const dinerLink5 = await readDinerLink(client, actorId, venue, menu5.menuId);
    expect(dinerLink5).toEqual({ path: '/diner/synthetic_cafe' });
    const publicSlug = dinerLink5!.path.replace(/^\/diner\//, '');
    const public5 = await readPublishedViaPublicUrl(publicSlug);
    expect(public5.envelope.menuRevisionId).toBe(menu5.menuRevisionId);
    expect(public5.bundle).toEqual(fetched5);

    // Step 2 (Processor-only rollback retains ±5°): re-preparing unchanged dish/photo reuses the ±5° bundle.
    const prep5Again = await prepareOwnerMenu(client, actorId, venue, origin, storage, approveNoop);
    expect(prep5Again.status).toBe('already_present');
    expect(prep5Again.menuRevisionId).toBe(prep5.menuRevisionId);

    // Step 3 (Stale-approval safeguard): updating dish to a fresh verified photo-only revision blocks republishing the ±5° approval.
    const photoOnlyId = '33333333-3333-4333-8333-333333333352';
    const revPhotoOnlyId = '44444444-4444-4444-8444-444444444452';
    const slotPhotoOnly = setVerifiedDishRevision({
      revisionId: revPhotoOnlyId,
      version: 2,
      photoId: photoOnlyId,
      photoBytes: makeJpeg(84, 62),
    });
    await expect(
      publishMenu(
        client,
        actorId,
        venue,
        {
          commandId: '90000000-0000-4000-8000-000000000003',
          menuId: menu5.menuId,
          expectedVersion: 1,
          approvalId: approval5.approvalId,
        },
        storage,
      ),
    ).rejects.toMatchObject({
      name: 'PublicationCommandError',
      code: 'menu_not_verified',
      status: 409,
    });
    await expect(
      publishMenu(
        client,
        actorId,
        venue,
        {
          commandId: '90000000-0000-4000-8000-000000000004',
          menuId: menu5.menuId,
          expectedVersion: 1,
          approvalId: approval5.approvalId,
        },
        storage,
      ),
    ).rejects.toBeInstanceOf(PublicationCommandError);

    // Step 4 (Real rollback to photo-only publication): prepare -> approve -> publish -> fetch.
    const prepPhoto = await prepareOwnerMenu(client, actorId, venue, origin, storage, approveNoop);
    expect(prepPhoto.status).toBe('inserted');
    expect(prepPhoto.menuRevisionId).not.toBe(prep5.menuRevisionId);
    const menuPhoto = (await listPreparedMenus(client, actorId, venue)).find(
      (m) => m.menuRevisionId === prepPhoto.menuRevisionId,
    )!;
    const approvalPhoto = await approveMenuRevision(
      client,
      actorId,
      venue,
      {
        commandId: '90000000-0000-4000-8000-000000000005',
        menuId: menuPhoto.menuId,
        expectedVersion: 1,
        menuRevisionId: menuPhoto.menuRevisionId,
        contentApprovalId: menuPhoto.contentApprovalId,
        assetApprovalId: menuPhoto.assetApprovalId,
      },
      storage,
    );
    const pubPhoto = await publishMenu(
      client,
      actorId,
      venue,
      {
        commandId: '90000000-0000-4000-8000-000000000006',
        menuId: menuPhoto.menuId,
        expectedVersion: 1,
        approvalId: approvalPhoto.approvalId,
      },
      storage,
    );
    expect(pubPhoto.status).toBe('published');
    expect(pubPhoto.version).toBe(2);
    const fetchedPhoto = await fetchPreparedMenu(menuPhoto, failFetch, ownHost);
    const dishPhoto = fetchedPhoto.categories[0]!.dishes[0]!;
    expect(dishPhoto.complete).toBe(true);
    if (!dishPhoto.complete) throw new Error('expected complete dish');
    expect(dishPhoto.portion).toBeUndefined();
    expect(dishPhoto.images?.detail.url).toBe(
      assetUrl(origin, venue, photoOnlyId, slotPhotoOnly.photoHash),
    );
    expect(LegacyDevelopPublicMenuBundleSchema.safeParse(fetchedPhoto).success).toBe(true);
    const dinerLinkPhoto = await readDinerLink(client, actorId, venue, menuPhoto.menuId);
    expect(dinerLinkPhoto).toEqual(dinerLink5);
    const publicPhoto = await readPublishedViaPublicUrl(publicSlug);
    expect(publicPhoto.envelope.menuRevisionId).toBe(menuPhoto.menuRevisionId);
    expect(publicPhoto.bundle).toEqual(fetchedPhoto);
    expect((await publicApp.request(public5.bundlePath)).status).toBe(404);

    // Step 5 (Real rollback to ±3° publication): store approved 3° portion on a fresh verified dish photo revision -> prepare -> approve -> publish -> fetch.
    const photo3Id = '33333333-3333-4333-8333-333333333353';
    const rev3Id = '44444444-4444-4444-8444-444444444453';
    const slot3 = setVerifiedDishRevision({
      revisionId: rev3Id,
      version: 3,
      photoId: photo3Id,
      photoBytes: makeJpeg(88, 64),
      tiltDegrees: 3,
    });
    const prep3 = await prepareOwnerMenu(client, actorId, venue, origin, storage, approveNoop);
    expect(prep3.status).toBe('inserted');
    expect(prep3.menuRevisionId).not.toBe(prep5.menuRevisionId);
    const menu3 = (await listPreparedMenus(client, actorId, venue)).find(
      (m) => m.menuRevisionId === prep3.menuRevisionId,
    )!;
    const approval3 = await approveMenuRevision(
      client,
      actorId,
      venue,
      {
        commandId: '90000000-0000-4000-8000-000000000007',
        menuId: menu3.menuId,
        expectedVersion: 2,
        menuRevisionId: menu3.menuRevisionId,
        contentApprovalId: menu3.contentApprovalId,
        assetApprovalId: menu3.assetApprovalId,
      },
      storage,
    );
    const pub3 = await publishMenu(
      client,
      actorId,
      venue,
      {
        commandId: '90000000-0000-4000-8000-000000000008',
        menuId: menu3.menuId,
        expectedVersion: 2,
        approvalId: approval3.approvalId,
      },
      storage,
    );
    expect(pub3.status).toBe('published');
    expect(pub3.version).toBe(3);
    const fetched3 = await fetchPreparedMenu(menu3, failFetch, ownHost);
    const dish3 = fetched3.categories[0]!.dishes[0]!;
    expect(dish3.complete).toBe(true);
    if (!dish3.complete) throw new Error('expected complete dish');
    expect(dish3.portion?.motion).toEqual({ max_yaw_degrees: 3, max_pitch_degrees: 3 });
    for (const [index, layer] of slot3.layers.entries()) {
      expect(objects.has(`${slot3.key}/${layer.name}`)).toBe(true);
      expect(dish3.portion?.layers[index]?.sha256).toBe(layer.sha256);
    }
    expect(LegacyDevelopPublicMenuBundleSchema.safeParse(fetched3).success).toBe(true);
    const dinerLink3 = await readDinerLink(client, actorId, venue, menu3.menuId);
    expect(dinerLink3).toEqual(dinerLink5);
    const public3 = await readPublishedViaPublicUrl(publicSlug);
    expect(public3.envelope.menuRevisionId).toBe(menu3.menuRevisionId);
    expect(public3.bundle).toEqual(fetched3);
    expect((await publicApp.request(public5.bundlePath)).status).toBe(404);
    expect(state.esEvents).toHaveLength(6);
  });
});
