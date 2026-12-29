import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import {
  OwnerDishFieldsSchema,
  type PlateCalibration,
  type PublicMenuContentBundle,
  PublicPortionSchema,
} from '@peekaplate/contracts';
import { Hono } from 'hono';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { approveDishDraftAtomic, type Bindings, createApp } from './index';
import { reviewArtwork } from './ingredient-artwork';
import { generateArtworkCandidates } from './ingredient-artwork-autogen';
import { registerArtworkRoutes } from './ingredient-artwork-routes';
import {
  promoteDraftPhoto,
  saveOwnerDishDraft,
  setDraftRemoval,
  storeDraftPhoto,
  verifyOwnerDish,
} from './owner-menu';
import {
  approvePrivatePortion,
  previewKey,
  privatePreviewSurface,
  readPrivatePortion,
} from './owner-portion-preview';
import {
  type ApproveDraft,
  preparedDishId,
  prepareOwnerMenu,
  readPreparedAsset,
  readPreparedBundle,
  readPreparedLogo,
  readPreparedPreviewAsset,
} from './owner-prepare';
import { fetchPreparedMenu, listPreparedMenus } from './owner-publication';
import {
  type ApproveMenuRevisionInput,
  approveMenuRevision,
  type PublishMenuInput,
  publishMenu,
  withdrawMenu,
} from './publication-command';
import { readRestaurantProfile, readRestaurantSetup } from './restaurant-profile';

const runtimeUrl = process.env.PEEKAPLATE_DB_TEST_URL;
const adminUrl = process.env.PEEKAPLATE_DB_ADMIN_URL;
const origin = 'https://api.example.test';
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

// A real, decodable PNG (width x height, one random text chunk so every image hashes uniquely).
function png(width = 2, height = 3): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 3 + 1) * height);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', header),
      chunk('tEXt', Buffer.from(`synthetic\0${crypto.randomUUID()}`)),
      chunk('IDAT', deflateSync(rows)),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  );
}

describe.skipIf(!runtimeUrl || !adminUrl)('owner-prepared menus (real database)', () => {
  const admin = new Client({ connectionString: adminUrl });
  const runtime = new Client({ connectionString: runtimeUrl });
  const objects = new Map<string, ArrayBuffer>();
  const storage = {
    get: async (key: string) => {
      const value = objects.get(key);
      return value ? { arrayBuffer: async () => value.slice(0), size: value.byteLength } : null;
    },
    put: async (key: string, bytes: ArrayBuffer, options?: unknown) => {
      const onlyIf = (options as { onlyIf?: { etagDoesNotMatch?: string } } | undefined)?.onlyIf;
      if (onlyIf?.etagDoesNotMatch === '*' && objects.has(key)) return null;
      objects.set(key, bytes.slice(0));
      return {};
    },
    delete: async (key: string) => objects.delete(key),
  };
  const approvePrepared = (actor: string, venue: string, input: ApproveMenuRevisionInput) =>
    approveMenuRevision(runtime, actor, venue, input, storage);
  const publishPrepared = (actor: string, venue: string, input: PublishMenuInput) =>
    publishMenu(runtime, actor, venue, input, storage);
  const owner = crypto.randomUUID();
  const editor = crypto.randomUUID();
  const approve: ApproveDraft = (client, actor, venue, draft, options) =>
    approveDishDraftAtomic(client, actor, venue, draft, options);
  const prepare = (venue: string, actor = owner, approval = approve) =>
    prepareOwnerMenu(runtime, actor, venue, origin, storage, approval);

  async function newVenue(name = 'Synthetic Prepared Cafe') {
    const venue = crypto.randomUUID();
    await admin.query('INSERT INTO app_private.venues(id,name) VALUES($1,$2)', [venue, name]);
    await admin.query(
      `INSERT INTO app_private.staff_membership(tenant_id,actor_id,permission)
       VALUES($1,$2,'owner'),($1,$3,'editor')`,
      [venue, owner, editor],
    );
    return venue;
  }

  async function draftVersion(venue: string, draft: string) {
    const row = await admin.query<{ draft_version: number }>(
      'SELECT draft_version FROM app_private.dish_drafts WHERE tenant_id=$1 AND id=$2',
      [venue, draft],
    );
    return row.rows[0]!.draft_version;
  }

  async function addPhoto(venue: string, draft: string, bytes = png(), contentType = 'image/png') {
    const photo = await storeDraftPhoto(
      runtime,
      owner,
      venue,
      draft,
      { bytes, sourceHash: sha(bytes), idempotencyKey: crypto.randomUUID() },
      contentType,
      storage.put,
    );
    await promoteDraftPhoto(runtime, owner, venue, draft, photo.id, crypto.randomUUID(), storage);
    return photo.id;
  }

  const verify = async (venue: string, draft: string) =>
    verifyOwnerDish(
      runtime,
      owner,
      venue,
      draft,
      crypto.randomUUID(),
      true,
      await draftVersion(venue, draft),
    );

  async function manualDish(venue: string, fields: Record<string, unknown>, withPhoto = true) {
    const id = crypto.randomUUID();
    const save = (value: Record<string, unknown>, expectedVersion: number) =>
      saveOwnerDishDraft(runtime, owner, venue, id, {
        commandId: crypto.randomUUID(),
        expectedVersion,
        fields: OwnerDishFieldsSchema.parse(value),
      });
    await save(fields, 0);
    if (withPhoto) {
      const photoId = await addPhoto(venue, id);
      await save({ ...fields, photoId }, 1);
    }
    await verify(venue, id);
    return id;
  }

  // An extracted dish with a reviewed (corrected) candidate on the job's active extraction.
  async function extractedDish(
    venue: string,
    corrected: (photoId: string | null) => Record<string, unknown>,
    withPhoto = true,
  ) {
    const job = crypto.randomUUID();
    const extraction = `extraction-${crypto.randomUUID()}`;
    const candidate = `candidate-${crypto.randomUUID()}`;
    const draft = crypto.randomUUID();
    const hash = 'c'.repeat(64);
    await admin.query(
      `INSERT INTO app_private.menu_ingestion_jobs
         (id, tenant_id, source_type, idempotency_key, status, finished_at, result_storage_key,
          review_result_storage_key, active_review_extraction_id)
       VALUES ($1, $2, 'text', $3, 'complete', now(), 'results/r', 'results/r', $4)`,
      [job, venue, `prepare-${job}`, extraction],
    );
    await admin.query(
      `INSERT INTO app_private.extraction_review_session
         (tenant_id, extraction_id, schema_version, pipeline_version, extraction_status, source_id,
          source_sha256, job_id, payload, created_by)
       VALUES ($1, $2, 2, '3', 'complete', $3, $4, $5, '{}'::jsonb, $6)`,
      [venue, extraction, `sha256:${hash}`, hash, job, owner],
    );
    await admin.query(
      `INSERT INTO app_private.dish_drafts
         (id, tenant_id, job_id, draft_id, candidate_id, draft_index, name, description, category,
          price_amount, price_currency, ingredients, source_id, source_text, evidence)
       VALUES ($1, $2, $3, $4, $4, 1, 'Fictional Extracted Noodles', 'Extracted description.',
               'Noodles', '12.00', 'CAD', '["extracted wheat","extracted egg"]'::jsonb,
               'source-1', 'Noodles 12', '{"page":1}'::jsonb)`,
      [draft, venue, job, candidate],
    );
    const photoId = withPhoto ? await addPhoto(venue, draft) : null;
    const fields = corrected(photoId);
    await admin.query(
      `INSERT INTO app_private.candidate_review_current
         (tenant_id, extraction_id, candidate_id, stream_id, version, revision_id, review_status,
          corrected_fields, edited_fields, incomplete_fields, reviewed_by)
       VALUES ($1, $2, $3, $4, 1, $5, 'corrected', $6::jsonb, $7, '{}', $8)`,
      [
        venue,
        extraction,
        candidate,
        crypto.randomUUID(),
        crypto.randomUUID(),
        JSON.stringify(fields),
        Object.keys(fields),
        owner,
      ],
    );
    await verify(venue, draft);
    return { draft, photoId };
  }

  async function bundleOf(venue: string, revision: string): Promise<PublicMenuContentBundle> {
    const menus = await listPreparedMenus(runtime, owner, venue);
    const menu = menus.find((value) => value.menuRevisionId === revision);
    return fetchPreparedMenu(menu!, fetch, {
      origin,
      read: async (key) => {
        const value = objects.get(key);
        return value ? new Uint8Array(value) : null;
      },
    });
  }
  const dishes = (bundle: PublicMenuContentBundle) =>
    bundle.categories.flatMap((category) => category.dishes);

  const full = {
    name: 'Fictional Lentil Soup',
    category: 'Soups',
    description: 'Slow cooked lentils.',
    priceAmount: '9.50',
    priceCurrency: 'CAD',
    servingCount: 2,
    ingredients: { status: 'confirmed', items: ['lentils'] },
    allergens: { status: 'confirmed', items: ['milk'] },
  };

  beforeAll(async () => {
    await admin.connect();
    await runtime.connect();
  });
  afterAll(async () => {
    await runtime.end();
    await admin.end();
  });

  it('automatically serves validated artwork for a published ingredient only', async () => {
    const venue = await newVenue();
    const label = 'fresh lentils';
    await manualDish(
      venue,
      { ...full, ingredients: { status: 'confirmed', items: [label] } },
      false,
    );
    await prepare(venue);
    const [menu] = await listPreparedMenus(runtime, owner, venue);
    expect(menu).toBeDefined();
    const privateLabel = 'draft only herb';
    const bytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAJElEQVR4nO3MMQEAAAgDoEU0ju01hIcPBCABADiarrkeAEA+LbVgAsefyYE+AAAAAElFTkSuQmCC',
      'base64',
    );
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (_url, init) => {
      const { label: requested } = JSON.parse(String(init?.body)) as { label: string };
      calls.push(requested);
      return Response.json({
        label: requested,
        status: 'needs_review',
        sha256: sha(bytes),
        pngBase64: bytes.toString('base64'),
        sourceAssetId: 'a'.repeat(64),
        styleVersion: 'figma-149-2169.v1',
        rightsConfirmed: true,
        recipe: 'Synthetic valid icon',
      });
    }) as typeof fetch;
    const stored = {
      get: storage.get,
      put: async (key: string, value: string | ArrayBuffer, options?: unknown) =>
        storage.put(
          key,
          typeof value === 'string' ? await new Blob([value]).arrayBuffer() : value,
          options,
        ),
    };
    const env = {
      INGREDIENT_ARTWORK_ENABLED: 'true',
      INGREDIENT_ARTWORK_AUTOGEN: 'true',
      EXTRACTION_SERVICE_URL: 'https://processor.example',
      EXTRACTION_SERVICE_SECRET: 'synthetic',
      INGESTION_REPORTS_BUCKET: stored,
    } as unknown as Bindings;
    const app = new Hono<{ Bindings: Bindings }>();
    registerArtworkRoutes(app, {
      verify: async () => owner,
      authorizeVenue: async () => undefined,
      database: async (_env, work) => work(runtime),
    });
    const path = `/public/venues/${venue}/ingredient-icons`;
    const lookup = async () => {
      const result = await app.request(
        `${path}?label=${encodeURIComponent(label)}&label=${encodeURIComponent(privateLabel)}`,
        {},
        env,
      );
      return result.json();
    };
    const tick = async () => {
      await admin.query(
        "UPDATE app_private.ingredient_artwork_queue SET requested_at='-infinity' WHERE tenant_id=$1",
        [venue],
      );
      return generateArtworkCandidates({ client: runtime, env, fetchImpl });
    };
    await tick();
    expect(calls.filter((x) => x === label)).toHaveLength(1);
    expect(await lookup()).toEqual({ schemaVersion: 1, icons: [] });

    const approval = await approvePrepared(owner, venue, {
      commandId: crypto.randomUUID(),
      expectedVersion: 0,
      menuId: menu!.menuId,
      menuRevisionId: menu!.menuRevisionId,
      contentApprovalId: menu!.contentApprovalId,
      assetApprovalId: menu!.assetApprovalId,
    });
    await publishPrepared(owner, venue, {
      commandId: crypto.randomUUID(),
      expectedVersion: 0,
      menuId: menu!.menuId,
      approvalId: approval.approvalId,
    });
    await manualDish(
      venue,
      { ...full, ingredients: { status: 'confirmed', items: [privateLabel] } },
      false,
    );
    expect((await tick()).approved).toBeGreaterThanOrEqual(1);
    await tick();
    expect(calls.filter((x) => x === privateLabel)).toHaveLength(1);
    expect(await lookup()).toEqual({
      schemaVersion: 1,
      icons: [{ label, version: 1, status: 'approved', sha256: sha(bytes) }],
    });
    const image = await app.request(
      `${path}/image?label=${encodeURIComponent(label)}&sha256=${sha(bytes)}`,
      {},
      env,
    );
    expect(image.status).toBe(200);
    expect(sha(new Uint8Array(await image.arrayBuffer()))).toBe(sha(bytes));
    const events = await admin.query(
      "SELECT metadata FROM app_private.es_event WHERE tenant_id=$1 AND stream_type='ingredient_artwork'",
      [venue],
    );
    expect(events.rows).toEqual([
      {
        metadata: expect.objectContaining({
          actorId: null,
          source: 'ingredient_artwork_automation',
        }),
      },
    ]);
    await reviewArtwork(
      runtime,
      owner,
      venue,
      {
        commandId: crypto.randomUUID(),
        label,
        expectedVersion: 1,
        status: 'revoked',
        reason: 'Synthetic removal',
      },
      stored,
    );
    await tick();
    expect(await lookup()).toEqual({ schemaVersion: 1, icons: [] });
    expect(calls.filter((x) => x === label)).toHaveLength(1);
  });

  it.each([false, true, 'original', 'generated'] as const)(
    'includes only approved photo portions and serves immutable published measurements (calibrated %s)',
    async (mode) => {
      const calibrated = mode === true;
      const composed = typeof mode === 'string';
      const venue = await newVenue();
      const draft = await manualDish(venue, full);
      const photo = (
        await admin.query<{ id: string; source_hash: string }>(
          'SELECT id,source_hash FROM app_private.dish_draft_photo WHERE tenant_id=$1 AND draft_id=$2',
          [venue, draft],
        )
      ).rows[0]!;
      const calibration: PlateCalibration = {
        shape: 'round',
        width_mm: 280,
        depth_mm: 280,
        source_sha256: photo.source_hash,
        source_width_px: 2,
        source_height_px: 3,
        boundary: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
        confirmed: true,
      };
      if (calibrated) {
        await saveOwnerDishDraft(runtime, owner, venue, draft, {
          commandId: crypto.randomUUID(),
          expectedVersion: await draftVersion(venue, draft),
          fields: OwnerDishFieldsSchema.parse({
            ...full,
            photoId: photo.id,
            servingSize: '2',
            portionCalibration: calibration,
          }),
        });
        await verify(venue, draft);
      }
      const key = previewKey(
        venue,
        draft,
        photo.id,
        photo.source_hash,
        composed ? {} : undefined,
        mode === 'generated' ? 3 : 2,
      );
      const layers = [
        {
          name: 'background.svg',
          depth: 0,
          bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        },
        {
          name: 'dish.webp',
          depth: 1,
          bytes: new TextEncoder().encode('synthetic captured cutout'),
        },
      ];
      const portion = PublicPortionSchema.parse({
        schema_version: 1,
        dish_id: draft,
        dish_revision_id: photo.id,
        width: 128,
        height: 192,
        ...(composed
          ? {
              composition: {
                schema_version: 1,
                source_sha256: photo.source_hash,
                reference_sha256:
                  mode === 'original'
                    ? photo.source_hash
                    : sha(new TextEncoder().encode('synthetic reference')),
                normalization: mode,
                geometry_is_estimated: true,
              },
            }
          : {}),
        layers: layers.map((layer) => ({
          url: `https://portion-ingestion.invalid/${layer.name}`,
          depth: layer.depth,
          sha256: sha(layer.bytes),
          size_bytes: layer.bytes.byteLength,
          ...(composed && layer.depth > 0
            ? {
                relief: {
                  model: 'depth-anything-v2-small',
                  model_sha256: 'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c',
                  grid_size: 33,
                  samples: Array(1089).fill(200),
                },
              }
            : {}),
        })),
      });
      for (const layer of layers)
        objects.set(`${key}/${layer.name}`, Uint8Array.from(layer.bytes).buffer);
      objects.set(
        `${key}/record.json`,
        new TextEncoder().encode(
          JSON.stringify({
            status: 'needs_review',
            photo_sha256: photo.source_hash,
            dish_id: draft,
            draft_revision_id: photo.id,
            portion,
          }),
        ).buffer as ArrayBuffer,
      );
      const withoutApproval = await prepare(venue);
      const unapprovedDish = dishes(await bundleOf(venue, withoutApproval.menuRevisionId))[0]!;
      expect(unapprovedDish.complete && unapprovedDish.portion).toBeUndefined();
      const surface = composed
        ? await privatePreviewSurface(storage, key, (await readPrivatePortion(storage, key))!)
        : null;
      await approvePrivatePortion(
        {
          ...storage,
          put: async (path, value) =>
            storage.put(
              path,
              typeof value === 'string'
                ? (new TextEncoder().encode(value).buffer as ArrayBuffer)
                : (value as ArrayBuffer),
            ),
        },
        key,
        owner,
        surface?.reviewToken,
        surface?.reviewToken,
      );
      const prepared = await prepare(venue);
      const bundle = await bundleOf(venue, prepared.menuRevisionId);
      const dish = dishes(bundle)[0]!;
      if (!dish.complete) throw new Error('Expected complete portion dish');
      expect(dish.portion).toMatchObject({
        dish_id: dish.dish_id,
        dish_revision_id: dish.dish_revision_id,
      });
      if (calibrated)
        expect(dish.portion?.physical_size).toMatchObject({
          plate: calibration,
          serving_count: 2,
          foreground_sha256: portion.layers[1]!.sha256,
        });
      else expect(dish.portion?.physical_size).toBeUndefined();
      const foreground = dish.portion!.layers.find((layer) => layer.depth > 0)!;
      expect(foreground.url).toBe(
        `${origin}/public/prepared-assets/${venue}/${photo.id}/${foreground.sha256}`,
      );
      expect(
        await readPreparedAsset(runtime, storage, venue, photo.id, foreground.sha256),
      ).toBeNull();
      const [menu] = await listPreparedMenus(runtime, owner, venue);
      const approval = await approvePrepared(owner, venue, {
        commandId: crypto.randomUUID(),
        expectedVersion: 0,
        menuId: menu!.menuId,
        menuRevisionId: prepared.menuRevisionId,
        contentApprovalId: menu!.contentApprovalId,
        assetApprovalId: menu!.assetApprovalId,
      });
      await publishPrepared(owner, venue, {
        commandId: crypto.randomUUID(),
        expectedVersion: 0,
        menuId: menu!.menuId,
        approvalId: approval.approvalId,
      });
      expect(
        (await readPreparedAsset(runtime, storage, venue, photo.id, foreground.sha256))?.bytes,
      ).toEqual(layers[1]!.bytes);
      if (mode === 'original') {
        const generatedKey = previewKey(venue, draft, photo.id, photo.source_hash, {}, 3);
        objects.set(
          `${generatedKey}/record.json`,
          new TextEncoder().encode(
            JSON.stringify({
              status: 'processing',
              photo_sha256: photo.source_hash,
              dish_id: draft,
              draft_revision_id: photo.id,
              started_at: new Date().toISOString(),
            }),
          ).buffer as ArrayBuffer,
        );
        // An in-flight v3 retry must preserve the approved v2 portion in the prepared bundle.
        const duringRetry = await prepare(venue);
        const duringRetryDish = dishes(await bundleOf(venue, duringRetry.menuRevisionId))[0]!;
        expect(duringRetryDish.complete && duringRetryDish.portion?.layers[1]?.sha256).toBe(
          portion.layers[1]!.sha256,
        );
        // A transient v3 API failure also preserves the approved v2 portion in the prepared bundle.
        objects.set(
          `${generatedKey}/record.json`,
          new TextEncoder().encode(
            JSON.stringify({
              status: 'failed',
              failureReason: 'processing_timeout',
              photo_sha256: photo.source_hash,
              dish_id: draft,
              draft_revision_id: photo.id,
            }),
          ).buffer as ArrayBuffer,
        );
        const afterTransientFailure = await prepare(venue);
        const afterTransientDish = dishes(
          await bundleOf(venue, afterTransientFailure.menuRevisionId),
        )[0]!;
        expect(afterTransientDish.complete && afterTransientDish.portion?.layers[1]?.sha256).toBe(
          portion.layers[1]!.sha256,
        );
        // A completed unapproved v3 failure still blocks republishing legacy v2 while keeping the already-published asset readable.
        objects.set(
          `${generatedKey}/record.json`,
          new TextEncoder().encode(
            JSON.stringify({
              status: 'failed',
              failureReason: 'processing_failed',
              photo_sha256: photo.source_hash,
              dish_id: draft,
              draft_revision_id: photo.id,
            }),
          ).buffer as ArrayBuffer,
        );
        expect(
          (await readPreparedAsset(runtime, storage, venue, photo.id, foreground.sha256))?.bytes,
        ).toEqual(layers[1]!.bytes);
        const afterContentFailure = await prepare(venue);
        const afterContentDish = dishes(
          await bundleOf(venue, afterContentFailure.menuRevisionId),
        )[0]!;
        expect(afterContentDish.complete && afterContentDish.portion).toBeUndefined();
        objects.delete(`${generatedKey}/record.json`);
      }
      expect(
        await readPreparedAsset(runtime, storage, await newVenue(), photo.id, foreground.sha256),
      ).toBeNull();
      await saveOwnerDishDraft(runtime, owner, venue, draft, {
        commandId: crypto.randomUUID(),
        expectedVersion: await draftVersion(venue, draft),
        fields: OwnerDishFieldsSchema.parse({
          ...full,
          name: 'Unpublished renamed soup',
          photoId: photo.id,
          ...(calibrated
            ? {
                servingSize: '3',
                servingCount: 3,
                portionCalibration: calibration,
              }
            : {}),
        }),
      });
      expect(
        (await readPreparedAsset(runtime, storage, venue, photo.id, foreground.sha256))?.bytes,
      ).toEqual(layers[1]!.bytes);
      await verify(venue, draft);
      const next = await prepare(venue);
      const nextDish = dishes(await bundleOf(venue, next.menuRevisionId))[0]!;
      expect(nextDish.dish_revision_id).not.toBe(dish.dish_revision_id);
      if (calibrated) {
        expect(nextDish.complete && nextDish.portion?.physical_size?.plate.width_mm).toBe(280);
        expect(dish.portion?.physical_size?.plate.width_mm).toBe(280);
        expect(nextDish.complete && nextDish.serving_count).toBe(3);
        expect(nextDish.complete && nextDish.portion?.physical_size?.serving_count).toBe(3);
        expect(dish.serving_count).toBe(2);
        expect(dish.portion?.physical_size?.serving_count).toBe(2);
        expect(nextDish.complete && nextDish.portion?.layers[1]?.sha256).toBe(
          portion.layers[1]!.sha256,
        );
        expect(
          JSON.parse(new TextDecoder().decode(objects.get(`${key}/record.json`))).portion
            .physical_size,
        ).toBeUndefined();
      }
      expect(
        await readPreparedBundle(runtime, storage, venue, prepared.menuId, prepared.menuRevisionId),
      ).not.toBeNull();
      expect(
        (await readPreparedAsset(runtime, storage, venue, photo.id, foreground.sha256))?.bytes,
      ).toEqual(layers[1]!.bytes);
      const privateRecord = objects.get(`${key}/record.json`)!;
      const staleRecord = JSON.parse(new TextDecoder().decode(privateRecord));
      staleRecord.portion.dish_revision_id = crypto.randomUUID();
      objects.set(
        `${key}/record.json`,
        Uint8Array.from(new TextEncoder().encode(JSON.stringify(staleRecord))).buffer,
      );
      await expect(prepare(venue)).rejects.toMatchObject({ code: 'approved_portion_unavailable' });
      expect(
        await readPreparedAsset(runtime, storage, venue, photo.id, foreground.sha256),
      ).toBeNull();
      objects.set(`${key}/record.json`, privateRecord);
      const cutout = objects.get(`${key}/dish.webp`)!;
      objects.set(`${key}/dish.webp`, Uint8Array.from(new TextEncoder().encode('corrupt')).buffer);
      expect(
        await readPreparedAsset(runtime, storage, venue, photo.id, foreground.sha256),
      ).toBeNull();
      await expect(prepare(venue)).rejects.toMatchObject({ code: 'approved_portion_unavailable' });
      objects.set(`${key}/dish.webp`, cutout);
      objects.delete(`${key}/approval.json`);
      expect(
        await readPreparedAsset(runtime, storage, venue, photo.id, foreground.sha256),
      ).toBeNull();
      const revoked = await prepare(venue);
      const revokedDish = dishes(await bundleOf(venue, revoked.menuRevisionId))[0]!;
      expect(revokedDish.complete && revokedDish.portion).toBeUndefined();
    },
  );

  it('prepares canonical approved revisions with the Screen 5 logo, serving count and photos', async () => {
    const venue = await newVenue();
    const other = await newVenue('Other synthetic');
    // Screen 5: the saved profile name and logo (exact PNG bytes, hash-bound).
    const logo = png(8, 4);
    const logoId = crypto.randomUUID();
    const logoKey = `restaurant-profiles/${venue}/${logoId}/${sha(logo)}`;
    objects.set(logoKey, logo.slice().buffer);
    await admin.query(
      `INSERT INTO app_private.restaurant_profile_photo(tenant_id,id,source_hash,storage_key,content_type,size_bytes)
       VALUES($1,$2,$3,$4,'image/png',$5)`,
      [venue, logoId, sha(logo), logoKey, logo.byteLength],
    );
    await admin.query(
      `INSERT INTO app_private.restaurant_profile(tenant_id,version,fields) VALUES($1,1,$2::jsonb)`,
      [venue, JSON.stringify({ name: 'Synthetic Profile Bistro', photoId: logoId })],
    );

    const soup = await manualDish(venue, { ...full, dietary: ['vegetarian'] });
    const salad = await manualDish(venue, { ...full, name: 'Fictional Side Salad' }, false);
    // P1: an explicit ingredient clear is kept, never restored from the extraction.
    const cleared = await extractedDish(venue, () => ({ ingredients: null }), false);
    // P2: the selected extracted photo and confirmed corrected allergens are carried.
    const chosen = await extractedDish(venue, (photoId) => ({
      name: 'Fictional Chosen Noodles',
      ingredients: ['rice noodles'],
      photo_id: photoId,
      allergens: { status: 'confirmed', items: ['egg', 'wheat'] },
      serving_count: 3,
      dietary: ['vegan', 'gluten-free'],
    }));

    const beforePrivatePreview = await readRestaurantSetup(runtime, owner, venue);
    const privateBytes = png(3, 3);
    await storeDraftPhoto(
      runtime,
      owner,
      venue,
      crypto.randomUUID(),
      {
        bytes: privateBytes,
        sourceHash: sha(privateBytes),
        idempotencyKey: crypto.randomUUID(),
      },
      'image/png',
      storage.put,
      true,
    );
    expect(await readRestaurantSetup(runtime, owner, venue)).toEqual(beforePrivatePreview);

    await expect(prepare(venue, editor)).rejects.toMatchObject({ status: 403 });
    const first = await prepare(venue);
    expect(first.status).toBe('inserted');
    expect(await prepare(venue)).toMatchObject({
      status: 'already_present',
      menuRevisionId: first.menuRevisionId,
    });

    const bundle = await bundleOf(venue, first.menuRevisionId);
    // Canonical identities: each dish is the approved dish_current revision of its draft.
    const current = await admin.query<{ dish_id: string; revision_id: string }>(
      'SELECT dish_id, revision_id FROM app_private.dish_current WHERE tenant_id=$1',
      [venue],
    );
    const revisionOf = new Map(current.rows.map((row) => [row.dish_id, row.revision_id]));
    for (const dish of dishes(bundle))
      expect(dish.dish_revision_id).toBe(revisionOf.get(dish.dish_id));
    const byId = new Map(dishes(bundle).map((dish) => [dish.dish_id, dish]));
    const soupDish = byId.get(await preparedDishId(venue, soup));
    const saladDish = byId.get(await preparedDishId(venue, salad));
    const clearedDish = byId.get(await preparedDishId(venue, cleared.draft));
    const chosenDish = byId.get(await preparedDishId(venue, chosen.draft));

    // #215 mappings: Screen 5 name and logo, approved serving count.
    expect(bundle.restaurant.name).toBe('Synthetic Profile Bistro');
    expect(bundle.restaurant.logo).toMatchObject({
      url: `${origin}/public/prepared-assets/${venue}/logo/${sha(logo)}.png`,
      width: 8,
      height: 4,
      alt: 'Synthetic Profile Bistro logo',
    });
    expect(soupDish).toMatchObject({
      complete: true,
      serving_count: 2,
      allergens: ['milk'],
      dietary: ['vegetarian'],
    });
    if (!soupDish?.complete || !soupDish.images) throw new Error('expected a soup photo');
    expect(soupDish.images.card).toMatchObject({ width: 2, height: 3 });
    // A dish without a photo is the agreed text-only fallback.
    expect(saladDish).toMatchObject({ complete: true, images: null, dietary: [] });
    // P1: cleared ingredients stay cleared (an incomplete placeholder), never the extraction's.
    expect(clearedDish).toEqual({
      dish_id: await preparedDishId(venue, cleared.draft),
      dish_revision_id: expect.any(String),
      complete: false,
    });
    expect(JSON.stringify(bundle)).not.toContain('extracted wheat');
    expect(first.diagnostics).toContainEqual({
      dishId: await preparedDishId(venue, cleared.draft),
      code: 'ingredients_missing',
    });
    // P2: the owner's selected photo and confirmed corrected allergens, with serving count.
    expect(chosenDish).toMatchObject({
      complete: true,
      name: 'Fictional Chosen Noodles',
      allergens: ['egg', 'wheat'],
      serving_count: 3,
      dietary: ['vegan', 'gluten-free'],
    });
    if (!chosenDish?.complete || !chosenDish.images) throw new Error('expected a chosen photo');
    expect(chosenDish.images.card.url).toContain(`/${chosen.photoId}/`);

    const foreignOwner = crypto.randomUUID();
    await admin.query(
      "INSERT INTO app_private.staff_membership(tenant_id,actor_id,permission) VALUES($1,$2,'owner')",
      [other, foreignOwner],
    );
    const app = createApp({
      verify: async (authorization) => (authorization === 'Bearer foreign' ? foreignOwner : owner),
      execute: async () => {
        throw new Error('not used');
      },
      listPreparedMenus: (actor, v) => listPreparedMenus(runtime, actor, v),
      fetchPreparedMenu: (menu) =>
        fetchPreparedMenu(menu, fetch, {
          origin,
          read: async (key) => (objects.has(key) ? new Uint8Array(objects.get(key)!) : null),
        }),
      readPreparedBundle: (v, m, r) => readPreparedBundle(runtime, storage, v, m, r),
      readPreparedAsset: (v, p, hash) => readPreparedAsset(runtime, storage, v, p, hash),
      readPreparedLogo: (v, hash, extension) =>
        readPreparedLogo(runtime, storage, v, hash, extension),
      readPreparedPreviewAsset: (actor, content, host, asset, file) =>
        readPreparedPreviewAsset(runtime, storage, actor, content, host, asset, file),
    });
    // Preparation is private until the exact snapshot is explicitly published.
    const [, , , , photoId, hash] = new URL(soupDish.images.card.url).pathname.split('/');
    const publicPaths = [
      `/public/prepared-bundles/${venue}/${first.menuId}/${first.menuRevisionId}.json`,
      `/public/prepared-assets/${venue}/${photoId}/${hash}`,
      `/public/prepared-assets/${venue}/logo/${sha(logo)}.png`,
    ];
    for (const path of publicPaths) expect((await app.request(path)).status).toBe(404);
    const privateBase = `${origin}/venues/${venue}/prepared-menus/${first.menuId}/${first.menuRevisionId}`;
    for (const suffix of [`${photoId}/${hash}`, `logo/${sha(logo)}.png`]) {
      const response = await app.request(
        `${privateBase}/assets/${suffix}`,
        { headers: { Authorization: 'Bearer owner' } },
        { APP_ENV: 'local' },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(
        (
          await app.request(
            `${privateBase}/assets/${suffix}`,
            { headers: { Authorization: 'Bearer foreign' } },
            { APP_ENV: 'local' },
          )
        ).status,
      ).toBe(403);
    }
    expect(
      await readPreparedBundle(runtime, storage, venue, first.menuId, first.menuRevisionId),
    ).toBeNull();
    expect(await readPreparedAsset(runtime, storage, venue, photoId!, hash!)).toBeNull();
    expect(await readPreparedLogo(runtime, storage, venue, sha(logo), 'png')).toBeNull();
    for (const table of ['menu_approval', 'menu_publication_current'])
      expect(
        (await admin.query(`SELECT 1 FROM app_private.${table} WHERE tenant_id=$1`, [venue]))
          .rowCount,
      ).toBe(0);
    const [menu] = await listPreparedMenus(runtime, owner, venue);
    const approval = await approvePrepared(owner, venue, {
      commandId: crypto.randomUUID(),
      expectedVersion: 0,
      menuId: menu!.menuId,
      menuRevisionId: menu!.menuRevisionId,
      contentApprovalId: menu!.contentApprovalId,
      assetApprovalId: menu!.assetApprovalId,
    });
    await publishPrepared(owner, venue, {
      commandId: crypto.randomUUID(),
      expectedVersion: 0,
      menuId: menu!.menuId,
      approvalId: approval.approvalId,
    });
    for (const path of publicPaths) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
    }
    expect(
      await readPreparedBundle(runtime, storage, venue, first.menuId, first.menuRevisionId),
    ).not.toBeNull();
    expect(
      await readPreparedBundle(runtime, storage, other, first.menuId, first.menuRevisionId),
    ).toBeNull();
    expect((await readPreparedAsset(runtime, storage, venue, photoId!, hash!))?.contentType).toBe(
      'image/png',
    );
    expect(await readPreparedAsset(runtime, storage, other, photoId!, hash!)).toBeNull();
    expect((await readPreparedLogo(runtime, storage, venue, sha(logo), 'png'))?.bytes).toEqual(
      logo,
    );
    expect(await readPreparedLogo(runtime, storage, venue, sha(logo), 'jpg')).toBeNull();
    expect(await readPreparedLogo(runtime, storage, other, sha(logo), 'png')).toBeNull();

    // Uploading another private logo does not select it into the admitted snapshot.
    const unused = png(6, 3);
    const unusedId = crypto.randomUUID();
    const unusedKey = `restaurant-profiles/${venue}/${unusedId}/${sha(unused)}`;
    objects.set(unusedKey, unused.slice().buffer);
    await admin.query(
      `INSERT INTO app_private.restaurant_profile_photo(tenant_id,id,source_hash,storage_key,content_type,size_bytes)
       VALUES($1,$2,$3,$4,'image/png',$5)`,
      [venue, unusedId, sha(unused), unusedKey, unused.byteLength],
    );
    expect(
      (await app.request(`/public/prepared-assets/${venue}/logo/${sha(unused)}.png`)).status,
    ).toBe(404);
    // A new profile selection cannot change which logo the earlier snapshot admitted.
    await admin.query(
      "UPDATE app_private.restaurant_profile SET fields=fields || jsonb_build_object('photoId',$2::text) WHERE tenant_id=$1",
      [venue, unusedId],
    );
    expect(await readPreparedLogo(runtime, storage, venue, sha(unused), 'png')).toBeNull();
    expect((await readPreparedLogo(runtime, storage, venue, sha(logo), 'png'))?.bytes).toEqual(
      logo,
    );
    const preparedKey = `prepared-menus/${venue}/${first.menuId}/${first.menuRevisionId}.json`;
    const savedBytes = objects.get(preparedKey)!;
    const tampered = structuredClone(bundle);
    tampered.restaurant.logo!.url =
      `${origin}/public/prepared-assets/${venue}/logo/${sha(unused)}.png`;
    objects.set(
      preparedKey,
      Uint8Array.from(new TextEncoder().encode(JSON.stringify(tampered))).buffer,
    );
    expect(await readPreparedLogo(runtime, storage, venue, sha(unused), 'png')).toBeNull();
    objects.set(preparedKey, savedBytes);

    await withdrawMenu(runtime, owner, venue, {
      commandId: crypto.randomUUID(),
      expectedVersion: 1,
      menuId: first.menuId,
    });
    for (const path of publicPaths) expect((await app.request(path)).status).toBe(404);
    expect(
      await readPreparedBundle(runtime, storage, venue, first.menuId, first.menuRevisionId),
    ).toBeNull();
    expect(await readPreparedAsset(runtime, storage, venue, photoId!, hash!)).toBeNull();
    expect(await readPreparedLogo(runtime, storage, venue, sha(logo), 'png')).toBeNull();
  });

  it('serves only the captured alternate approved on the current published dish', async () => {
    const venue = await newVenue();
    const other = await newVenue();
    const draft = await manualDish(venue, full);
    const primary = (
      await admin.query<{ id: string; source_hash: string }>(
        'SELECT id,source_hash FROM app_private.dish_draft_photo WHERE tenant_id=$1 AND draft_id=$2',
        [venue, draft],
      )
    ).rows[0]!;
    const oblique = new Uint8Array(
      Buffer.from(
        readFileSync(
          new NodeURL('../../tests/fixtures/portion/captured-camera-jpeg.base64', import.meta.url),
          'utf8',
        ),
        'base64',
      ),
    );
    const alternatePhotoId = await addPhoto(venue, draft, oblique, 'image/jpeg');
    const alternateHash = sha(oblique);
    const unusedBytes = png(10, 7);
    const unused = await addPhoto(venue, draft, unusedBytes);
    await saveOwnerDishDraft(runtime, owner, venue, draft, {
      commandId: crypto.randomUUID(),
      expectedVersion: await draftVersion(venue, draft),
      fields: OwnerDishFieldsSchema.parse({
        ...full,
        photoId: primary.id,
        alternatePhoto: { photoId: alternatePhotoId, sourcePhotoId: primary.id },
      }),
    });
    await verify(venue, draft);
    const prepared = await prepare(venue);
    const dish = dishes(await bundleOf(venue, prepared.menuRevisionId))[0]!;
    expect(dish).toMatchObject({
      complete: true,
      images: { detail: { url: expect.stringContaining(`/${primary.id}/`) } },
      portion_angle: {
        geometry_is_estimated: false,
        captured_photo_id: alternatePhotoId,
        source_photo_id: primary.id,
        source_photo_sha256: primary.source_hash,
        sha256: alternateHash,
        width: 80,
        height: 40,
      },
    });
    expect(
      await readPreparedAsset(runtime, storage, venue, alternatePhotoId, alternateHash),
    ).toBeNull();
    const [menu] = await listPreparedMenus(runtime, owner, venue);
    const approval = await approvePrepared(owner, venue, {
      commandId: crypto.randomUUID(),
      expectedVersion: 0,
      menuId: menu!.menuId,
      menuRevisionId: menu!.menuRevisionId,
      contentApprovalId: menu!.contentApprovalId,
      assetApprovalId: menu!.assetApprovalId,
    });
    const publish = () =>
      publishPrepared(owner, venue, {
        commandId: crypto.randomUUID(),
        expectedVersion: 0,
        menuId: menu!.menuId,
        approvalId: approval.approvalId,
      });
    const key = `menu-assets/${venue}/${alternatePhotoId}/${alternateHash}`;
    const exactBytes = objects.get(key)!;
    objects.set(key, png(8, 3).slice().buffer);
    await expect(publish()).rejects.toMatchObject({ code: 'menu_not_verified' });
    objects.set(key, exactBytes);
    const sourceKey = `menu-assets/${venue}/${primary.id}/${primary.source_hash}`;
    const sourceBytes = objects.get(sourceKey)!;
    objects.delete(sourceKey);
    await expect(publish()).rejects.toMatchObject({ code: 'menu_not_verified' });
    objects.set(sourceKey, sourceBytes);
    await publish();
    expect(
      (await readPreparedAsset(runtime, storage, venue, alternatePhotoId, alternateHash))?.bytes,
    ).toEqual(oblique);
    expect(
      await readPreparedAsset(runtime, storage, other, alternatePhotoId, alternateHash),
    ).toBeNull();
    expect(await readPreparedAsset(runtime, storage, venue, unused, sha(unusedBytes))).toBeNull();
    await admin.query(
      `UPDATE app_private.dish_draft_photo SET verification_status='rejected'
       WHERE tenant_id=$1 AND id=$2`,
      [venue, alternatePhotoId],
    );
    expect(
      await readPreparedAsset(runtime, storage, venue, alternatePhotoId, alternateHash),
    ).toBeNull();
    expect(
      await readPreparedAsset(runtime, storage, venue, primary.id, primary.source_hash),
    ).not.toBeNull();
  });

  it('keeps a fresh owner workspace empty without inventing prepared content or success', async () => {
    const venue = await newVenue('Fresh Synthetic Workspace');
    expect(await readRestaurantProfile(runtime, owner, venue)).toBeNull();
    expect(await readRestaurantSetup(runtime, owner, venue)).toMatchObject({
      detailsStatus: 'missing',
      menuAdded: false,
      menuVerified: false,
      published: false,
    });
    await expect(prepare(venue)).rejects.toMatchObject({ code: 'nothing_to_prepare' });
    expect(await listPreparedMenus(runtime, owner, venue)).toEqual([]);
    expect(
      (await admin.query('SELECT id FROM app_private.dish_drafts WHERE tenant_id=$1', [venue]))
        .rowCount,
    ).toBe(0);
    const emptySetup = await readRestaurantSetup(runtime, owner, venue);
    const privateBytes = png(3, 3);
    await storeDraftPhoto(
      runtime,
      owner,
      venue,
      crypto.randomUUID(),
      {
        bytes: privateBytes,
        sourceHash: sha(privateBytes),
        idempotencyKey: crypto.randomUUID(),
      },
      'image/png',
      storage.put,
      true,
    );
    expect(await readRestaurantSetup(runtime, owner, venue)).toEqual(emptySetup);
    await expect(prepare(venue)).rejects.toMatchObject({ code: 'nothing_to_prepare' });
  });

  it('publishes categories that differ only in case as one diner tab (LT-13)', async () => {
    const venue = await newVenue();
    const first = await manualDish(venue, {
      ...full,
      name: 'Fictional Upper Main',
      category: 'MAINS',
    });
    const soup = await manualDish(venue, { ...full, name: 'Fictional Soup', category: 'Soups' });
    const second = await manualDish(venue, {
      ...full,
      name: 'Fictional Title Main',
      category: 'Mains',
    });
    const third = await manualDish(venue, {
      ...full,
      name: 'Fictional Lower Main',
      category: ' mains ',
    });
    const prepared = await prepare(venue);
    expect(prepared.completeDishes).toBe(4);
    const bundle = await bundleOf(venue, prepared.menuRevisionId);
    // One tab per category regardless of case; which spelling names it follows draft order.
    expect(bundle.categories).toHaveLength(2);
    const mains = bundle.categories.find((category) => category.name !== 'Soups')!;
    expect(['MAINS', 'Mains', 'mains']).toContain(mains.name);
    expect(mains.dishes.map((dish) => dish.dish_id).sort()).toEqual(
      [
        await preparedDishId(venue, first),
        await preparedDishId(venue, second),
        await preparedDishId(venue, third),
      ].sort(),
    );
    const soups = bundle.categories.find((category) => category.name === 'Soups')!;
    expect(soups.dishes.map((dish) => dish.dish_id)).toEqual([await preparedDishId(venue, soup)]);
  });

  it('refuses while any active dish is unverified, and an editor cannot prepare', async () => {
    const venue = await newVenue();
    await manualDish(venue, full);
    await saveOwnerDishDraft(runtime, owner, venue, crypto.randomUUID(), {
      commandId: crypto.randomUUID(),
      expectedVersion: 0,
      fields: OwnerDishFieldsSchema.parse({ ...full, name: 'Unverified Fictional Stew' }),
    });
    await expect(prepare(venue)).rejects.toMatchObject({ code: 'menu_not_verified' });
    await expect(prepare(venue, editor)).rejects.toMatchObject({ status: 403 });
  });

  it('recovers a partial failure: a retry keeps the approved dishes and their IDs', async () => {
    const venue = await newVenue();
    const one = await manualDish(venue, { ...full, name: 'Fictional First Dish' });
    const two = await manualDish(venue, { ...full, name: 'Fictional Second Dish' });
    let calls = 0;
    const failing: ApproveDraft = async (...args) => {
      calls += 1;
      if (calls === 2) throw new Error('synthetic connection lost');
      return approve(...args);
    };
    await expect(prepare(venue, owner, failing)).rejects.toThrow('synthetic connection lost');
    const accepted = await admin.query(
      `SELECT 1 FROM app_private.dish_drafts WHERE tenant_id=$1 AND review_status='accepted'`,
      [venue],
    );
    expect(accepted.rowCount).toBe(1);
    const firstApproved = await admin.query<{ dish_id: string; revision_id: string }>(
      'SELECT dish_id, revision_id FROM app_private.dish_current WHERE tenant_id=$1',
      [venue],
    );

    const retried = await prepare(venue);
    expect(retried.completeDishes).toBe(2);
    const bundle = await bundleOf(venue, retried.menuRevisionId);
    expect(
      dishes(bundle)
        .map((dish) => dish.dish_id)
        .sort(),
    ).toEqual([await preparedDishId(venue, one), await preparedDishId(venue, two)].sort());
    // The dish approved before the failure keeps its canonical ID and revision.
    const kept = dishes(bundle).find((dish) => dish.dish_id === firstApproved.rows[0]!.dish_id);
    expect(kept?.dish_revision_id).toBe(firstApproved.rows[0]!.revision_id);
  });

  it('keeps Back/Edit open after preparation: an edit reopens the dish onto the same dish ID', async () => {
    const venue = await newVenue();
    const soup = await manualDish(venue, full);
    const removable = await manualDish(venue, { ...full, name: 'Fictional Removable Dish' }, false);
    const first = await prepare(venue);
    const dishId = await preparedDishId(venue, soup);
    const before = dishes(await bundleOf(venue, first.menuRevisionId)).find(
      (dish) => dish.dish_id === dishId,
    );

    // Edit: an approved draft accepts the owner's edit and a new photo, and needs re-verification.
    await saveOwnerDishDraft(runtime, owner, venue, soup, {
      commandId: crypto.randomUUID(),
      expectedVersion: await draftVersion(venue, soup),
      fields: OwnerDishFieldsSchema.parse({ ...full, name: 'Fictional Lentil Soup, Edited' }),
    });
    await addPhoto(venue, soup);
    const reopened = await admin.query(
      'SELECT review_status, verification_status, published_dish_id FROM app_private.dish_drafts WHERE id=$1',
      [soup],
    );
    expect(reopened.rows[0]).toEqual({
      review_status: 'pending',
      verification_status: 'not_verified',
      published_dish_id: dishId,
    });
    await expect(prepare(venue)).rejects.toMatchObject({ code: 'menu_not_verified' });

    // Removal of an approved dish also works, and takes it off the next menu.
    await setDraftRemoval(runtime, owner, venue, removable, {
      commandId: crypto.randomUUID(),
      expectedDraftVersion: await draftVersion(venue, removable),
      expectedRemovalVersion: 0,
      removed: true,
    });

    await verify(venue, soup);
    const second = await prepare(venue);
    expect(second.menuRevisionId).not.toBe(first.menuRevisionId);
    const after = dishes(await bundleOf(venue, second.menuRevisionId));
    expect(after.map((dish) => dish.dish_id)).toEqual([dishId]);
    expect(after[0]).toMatchObject({ complete: true, name: 'Fictional Lentil Soup, Edited' });
    // Same canonical dish, new approved revision.
    expect(after[0]?.dish_revision_id).not.toBe(before?.dish_revision_id);
    const versions = await admin.query<{ version: number }>(
      'SELECT version FROM app_private.dish_current WHERE tenant_id=$1 AND dish_id=$2',
      [venue, dishId],
    );
    expect(versions.rows[0]?.version).toBe(2);
  });

  it('keeps stable verification retries valid after prepare, remove and Undo without content changes', async () => {
    const venue = await newVenue();
    const draft = await manualDish(venue, full, false);
    const version = await draftVersion(venue, draft);
    const command = crypto.randomUUID();
    const verified = await verifyOwnerDish(runtime, owner, venue, draft, command, true, version);
    await prepare(venue);
    const removal = {
      commandId: crypto.randomUUID(),
      expectedDraftVersion: version,
      expectedRemovalVersion: 0,
      removed: true,
    };
    const removed = await setDraftRemoval(runtime, owner, venue, draft, removal);
    expect(removed.verification_status).toBe('verified');
    await setDraftRemoval(runtime, owner, venue, draft, {
      ...removal,
      commandId: crypto.randomUUID(),
      expectedRemovalVersion: 1,
      removed: false,
    });
    expect(await verifyOwnerDish(runtime, owner, venue, draft, command, true, version)).toEqual(
      JSON.parse(JSON.stringify(verified)),
    );
    expect(await verifyOwnerDish(runtime, owner, venue, draft, command, true, version)).toEqual(
      JSON.parse(JSON.stringify(verified)),
    );
    const events = await admin.query(
      "SELECT id FROM app_private.es_event WHERE tenant_id=$1 AND stream_id=$2 AND stream_type='owner_draft_verification'",
      [venue, draft],
    );
    expect(events.rowCount).toBe(2);
  });

  it('reuses a legacy public-approval dish association after edit, re-verification and preparation', async () => {
    const venue = await newVenue();
    const draft = await manualDish(venue, full, false);
    const legacy = await approveDishDraftAtomic(runtime, owner, venue, draft, {
      commandId: crypto.randomUUID(),
      expectedDraftVersion: await draftVersion(venue, draft),
      confirmed: true,
    });
    const canonical = legacy.publishedRevision.dishId;
    expect(canonical).not.toBe(await preparedDishId(venue, draft));
    const saved = await saveOwnerDishDraft(runtime, owner, venue, draft, {
      commandId: crypto.randomUUID(),
      expectedVersion: await draftVersion(venue, draft),
      fields: OwnerDishFieldsSchema.parse({ ...full, name: 'Legacy dish edited' }),
    });
    expect(saved.published_dish_id).toBe(canonical);
    await verify(venue, draft);
    const prepared = await prepare(venue);
    const bundle = await bundleOf(venue, prepared.menuRevisionId);
    expect(dishes(bundle)).toHaveLength(1);
    expect(dishes(bundle)[0]?.dish_id).toBe(canonical);
    expect(dishes(bundle)[0]?.dish_revision_id).not.toBe(legacy.publishedRevision.revisionId);
    expect(await prepare(venue)).toMatchObject({
      status: 'already_present',
      menuRevisionId: prepared.menuRevisionId,
    });
    const current = await admin.query(
      'SELECT dish_id,version FROM app_private.dish_current WHERE tenant_id=$1',
      [venue],
    );
    expect(current.rows).toEqual([{ dish_id: canonical, version: 2 }]);
  });
});
