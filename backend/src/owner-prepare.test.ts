import { createHash } from 'node:crypto';
import { type PlateCalibration, PublicPortionSchema } from '@peekaplate/contracts';
import { describe, expect, it, vi } from 'vitest';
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
  ownerMenuId,
  PREPARED_ASSET_PATH,
  PREPARED_BUNDLE_PATH,
  type PreparedStorage,
  selectApprovedPortionSource,
} from './owner-prepare';
import { fetchPreparedMenu } from './owner-publication';
import { replayPublication } from './publication-command';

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

describe('S13 preview reads owner-prepared bundles from its own bucket', () => {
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
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('proves republishing to a prior ±3° publication or photo-only publication restores ±3° or photo-only cleanly', async () => {
    const threeDeg = makePortionFixture(3);
    const fiveDeg = makePortionFixture(5);
    const approvedSources = new Map([[soupId, source()]]);
    const ownerPhotos = new Map([[soupId, photo()]]);

    // Build three immutable bundles: prior ±3°, rolled-out ±5°, and photo-only fallback.
    const bundle3 = await produceMenuBundle(
      await request([{ dish_id: soupId, portion: threeDeg.prepared.portion }]),
      approvedSources,
      new Map(),
      { ownerPhotos, ownerPortions: new Map([[soupId, threeDeg.prepared]]) },
    );
    const bundle5 = await produceMenuBundle(
      await request([{ dish_id: soupId, portion: fiveDeg.prepared.portion }]),
      approvedSources,
      new Map(),
      { ownerPhotos, ownerPortions: new Map([[soupId, fiveDeg.prepared]]) },
    );
    const bundlePhotoOnly = await produceMenuBundle(
      await request([{ dish_id: soupId }]),
      approvedSources,
      new Map(),
      { ownerPhotos },
    );

    // Each bundle is immutable with distinct revision and hashes.
    expect(bundle5.menuRevisionId).not.toBe(bundle3.menuRevisionId);
    expect(bundle5.contentHash).not.toBe(bundle3.contentHash);
    expect(bundlePhotoOnly.menuRevisionId).not.toBe(bundle5.menuRevisionId);

    const menuId = await ownerMenuId(venue);
    const approval3 = '10000000-0000-4000-8000-000000000001';
    const approval5 = '10000000-0000-4000-8000-000000000002';
    const approvalPhoto = '10000000-0000-4000-8000-000000000003';

    // Publication-level rollback from ±5° back to prior ±3° approval.
    const rolledBackTo3 = replayPublication([
      {
        tenantId: venue,
        streamType: 'menu_publication',
        streamId: menuId,
        version: 1,
        schemaVersion: 1,
        eventType: 'menu.published',
        payload: {
          menuId,
          publicationId: '20000000-0000-4000-8000-000000000001',
          version: 1,
          approvalId: approval3,
          publicationHash: bundle3.contentHash,
          availabilityVersion: 1,
          status: 'published',
        },
        metadata: { actorId },
      },
      {
        tenantId: venue,
        streamType: 'menu_publication',
        streamId: menuId,
        version: 2,
        schemaVersion: 1,
        eventType: 'menu.published',
        payload: {
          menuId,
          publicationId: '20000000-0000-4000-8000-000000000002',
          version: 2,
          approvalId: approval5,
          publicationHash: bundle5.contentHash,
          availabilityVersion: 2,
          status: 'published',
        },
        metadata: { actorId },
      },
      {
        tenantId: venue,
        streamType: 'menu_publication',
        streamId: menuId,
        version: 3,
        schemaVersion: 1,
        eventType: 'menu.published',
        payload: {
          menuId,
          publicationId: '20000000-0000-4000-8000-000000000003',
          version: 3,
          approvalId: approval3,
          publicationHash: bundle3.contentHash,
          availabilityVersion: 3,
          status: 'published',
        },
        metadata: { actorId },
      },
    ]);
    expect(rolledBackTo3).toMatchObject({
      status: 'published',
      approvalId: approval3,
      publicationHash: bundle3.contentHash,
      availabilityVersion: 3,
    });
    const dish3 = bundle3.bundle.categories[0]!.dishes[0]!;
    expect(dish3.complete && dish3.portion?.motion).toEqual({
      max_yaw_degrees: 3,
      max_pitch_degrees: 3,
    });

    // Publication-level rollback from ±5° to a photo-only publication.
    const rolledBackToPhoto = replayPublication([
      {
        tenantId: venue,
        streamType: 'menu_publication',
        streamId: menuId,
        version: 1,
        schemaVersion: 1,
        eventType: 'menu.published',
        payload: {
          menuId,
          publicationId: '20000000-0000-4000-8000-000000000002',
          version: 1,
          approvalId: approval5,
          publicationHash: bundle5.contentHash,
          availabilityVersion: 1,
          status: 'published',
        },
        metadata: { actorId },
      },
      {
        tenantId: venue,
        streamType: 'menu_publication',
        streamId: menuId,
        version: 2,
        schemaVersion: 1,
        eventType: 'menu.published',
        payload: {
          menuId,
          publicationId: '20000000-0000-4000-8000-000000000004',
          version: 2,
          approvalId: approvalPhoto,
          publicationHash: bundlePhotoOnly.contentHash,
          availabilityVersion: 2,
          status: 'published',
        },
        metadata: { actorId },
      },
    ]);
    expect(rolledBackToPhoto).toMatchObject({
      status: 'published',
      approvalId: approvalPhoto,
      publicationHash: bundlePhotoOnly.contentHash,
      availabilityVersion: 2,
    });
    const photoDish = bundlePhotoOnly.bundle.categories[0]!.dishes[0]!;
    expect(photoDish.complete && photoDish.portion).toBeUndefined();
    expect(photoDish.complete && photoDish.images?.detail.url).toBe(photo().url);
  });
});
