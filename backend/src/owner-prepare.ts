// Automatic menu preparation (Part A). After an owner verifies their dishes (S10/S11, which stays
// verification-only), "Review and publish" runs this. It reuses the existing pieces end to end:
//
// 1. Each verified, still-pending draft is approved through the existing approval command
//    (approveDishDraftAtomic) with the owner's persisted verification and the exact draft/review
//    versions. That command snapshots the approved facts (category, price, ingredients, confirmed
//    allergens, serving count, confirmed photo measurements, selected photo) onto a canonical
//    dish revision.
// 2. The existing producer reads those canonical revisions (loadApprovedDishSources) and builds
//    the bundle (produceMenuBundle), with owner-approved photos bound to each revision and the
//    agreed text-only fallback for dishes without a photo.
// 3. The restaurant name and logo come from the saved Screen 5 profile, with the same public
//    descriptor, hash and dimension rules as the operator exporter.
// 4. The immutable bytes are stored and admitted for S13 through one owner-scoped function.
//
// Nothing here publishes: S13 still needs the owner's explicit approval and publication. A failed
// or partial run is safe to repeat: approvals use deterministic command IDs and a stable dish ID
// per draft, and already-approved dishes are included again on the next run.
import {
  ArtworkLabelSchema,
  artworkLabel,
  canonicalJson,
  type PlateCalibration,
  type PublicAngledPortionV1,
  type PublicMenuContentBundle,
  type PublicPortion,
  sha256,
  verifyPublicMenuContentBytes,
} from '@peekaplate/contracts';
import { portionLayerName } from '@peekaplate/contracts/portion';
import type { Client } from 'pg';
import {
  type PreparedApprovedPortion,
  prepareApprovedPortion,
} from './bundle-producer/approved-portions';
import {
  type PreparedReviewedVisuals,
  prepareProtectedCapturedAngle,
} from './bundle-producer/approved-visuals';
import { derivedUuid } from './bundle-producer/ids';
import { logoDimensions } from './bundle-producer/logo-image';
import { calibratedPhotoDimensions } from './bundle-producer/photo-dimensions';
import {
  type ApprovedDishSource,
  type BundleDiagnostic,
  BundleProducerError,
  type OwnerApprovedPhoto,
  produceMenuBundle,
} from './bundle-producer/produce';
import { loadApprovedDishSources } from './bundle-producer/repository';
import { type MenuBundleRequest, MenuBundleRequestSchema } from './bundle-producer/request';
import { IngestionError } from './ingestion/repository';
import { exportApprovedPrivatePortion, previewKey } from './owner-portion-preview';
import { otherPreparedMenus, type PublicMenuRecord, readPublicMenu } from './public-menu';
import { beginAuthorizedOwner } from './publication-command';

export const PREPARED_BUNDLE_PATH = '/public/prepared-bundles';
export const PREPARED_ASSET_PATH = '/public/prepared-assets';
const MAX_IMAGE_BYTES = 12_000_000;
const MAX_DISHES = 500;

export type PreparedStorage = {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  put(
    key: string,
    bytes: ArrayBuffer,
    options?: { onlyIf?: { etagDoesNotMatch?: string }; httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
};

const NON_SUPERSEDING_PORTION_FAILURES = new Set([
  'processor_busy',
  'processing_timeout',
  'processing_interrupted',
  'service_unavailable',
]);

async function hasSupersedingPreviewRecord(
  storage: PreparedStorage,
  key: string,
): Promise<boolean> {
  const object = await storage.get(`${key}/record.json`);
  if (!object) return false;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(await object.arrayBuffer())) as {
      status?: unknown;
      failureReason?: unknown;
    };
    if (parsed?.status === 'processing') return false;
    if (
      parsed?.status === 'failed' &&
      typeof parsed.failureReason === 'string' &&
      NON_SUPERSEDING_PORTION_FAILURES.has(parsed.failureReason)
    ) {
      return false;
    }
  } catch {
    return true;
  }
  return true;
}

export async function selectApprovedPortionSource(
  storage: PreparedStorage,
  params: {
    venueId: string;
    draftId: string;
    photoId: string;
    sourceHash: string;
    approvedAlternatePhotoId?: string | null;
  },
): Promise<{
  composed: boolean;
  composition: { reference_photo_id?: string };
  compositionVersion: 1 | 2 | 3;
} | null> {
  const composition = params.approvedAlternatePhotoId
    ? { reference_photo_id: params.approvedAlternatePhotoId }
    : {};
  let compositionVersion: 1 | 2 | 3 = params.approvedAlternatePhotoId ? 2 : 3;
  let composedKey = previewKey(
    params.venueId,
    params.draftId,
    params.photoId,
    params.sourceHash,
    composition,
    compositionVersion,
  );
  if (!(await hasSupersedingPreviewRecord(storage, composedKey))) {
    compositionVersion = 2;
    composedKey = previewKey(
      params.venueId,
      params.draftId,
      params.photoId,
      params.sourceHash,
      composition,
      2,
    );
  }
  if (!(await hasSupersedingPreviewRecord(storage, composedKey))) {
    compositionVersion = 1;
    composedKey = previewKey(
      params.venueId,
      params.draftId,
      params.photoId,
      params.sourceHash,
      composition,
      1,
    );
  }
  const composed = Boolean(await storage.get(`${composedKey}/approval.json`));
  // A newer review, including a processor-returned failure, must not silently republish a legacy cutout.
  if (
    !composed &&
    (params.approvedAlternatePhotoId || (await hasSupersedingPreviewRecord(storage, composedKey)))
  )
    return null;
  const key = composed
    ? composedKey
    : previewKey(params.venueId, params.draftId, params.photoId, params.sourceHash);
  // No private human approval means ordinary photo fallback; corrupt approval never publishes.
  if (!composed && !(await storage.get(`${key}/approval.json`))) return null;
  return { composed, composition, compositionVersion };
}

/** The existing approval command (approveDishDraftAtomic), injected to avoid an import cycle. */
export type ApproveDraft = (
  client: Client,
  actorId: string,
  venueId: string,
  draftId: string,
  options: {
    commandId: string;
    expectedVersion: number;
    expectedDraftVersion: number;
    expectedReviewVersion?: number;
    extractionId?: string;
    confirmed: true;
    preparedDishId: string;
  },
) => Promise<unknown>;

export const ownerMenuId = (venueId: string) => derivedUuid('owner-prepared-menu:v1', venueId);
/** Stable canonical dish per owner draft: a reopened, re-verified draft keeps its diner identity. */
export const preparedDishId = (venueId: string, draftId: string) =>
  derivedUuid('owner-prepared-dish:v1', venueId, draftId);
export const bundleKey = (venueId: string, menuId: string, revisionId: string) =>
  `prepared-menus/${venueId}/${menuId}/${revisionId}.json`;
export const assetUrl = (origin: string, venueId: string, photoId: string, hash: string) =>
  `${origin}${PREPARED_ASSET_PATH}/${venueId}/${photoId}/${hash}`;
export const logoUrl = (origin: string, venueId: string, hash: string, extension: string) =>
  `${origin}${PREPARED_ASSET_PATH}/${venueId}/logo/${hash}.${extension}`;

/**
 * Diner tabs follow the console's category rule (category-field.tsx mergeCategories): trimmed,
 * case-insensitive, first spelling wins, first-seen order kept. No category becomes "Menu".
 */
export function groupByMenuCategory<T>(
  items: readonly T[],
  categoryOf: (item: T) => string | null | undefined,
): { name: string; items: T[] }[] {
  const groups = new Map<string, { name: string; items: T[] }>();
  for (const item of items) {
    const name = categoryOf(item)?.trim() || 'Menu';
    const key = name.toLowerCase();
    const group = groups.get(key) ?? { name, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function portionStorage(storage: PreparedStorage) {
  return {
    get: async (key: string) => {
      const object = await storage.get(key);
      if (!object) return null;
      const bytes = await object.arrayBuffer();
      return { size: bytes.byteLength, arrayBuffer: async () => bytes };
    },
  };
}

type OwnerPortionSource = {
  venueId: string;
  dishId: string;
  dishRevisionId: string;
  draftId: string;
  photoId: string;
  sourceHash: string;
  sourceStorageKey: string;
  sourceContentType: string;
  origin: string;
  composition?: { reference_photo_id?: string | undefined };
  compositionVersion?: 1 | 2 | 3;
  portionCalibration?: PlateCalibration | null;
  servingCount?: number | null;
};

async function approvedOwnerPortion(storage: PreparedStorage, expected: OwnerPortionSource) {
  const key = previewKey(
    expected.venueId,
    expected.draftId,
    expected.photoId,
    expected.sourceHash,
    expected.composition,
    expected.compositionVersion,
  );
  const artifact = await exportApprovedPrivatePortion(portionStorage(storage), key);
  // The measurements come from approved facts (or the exact immutable published snapshot).
  // Check the actual selected photo here, never the browser's declared source dimensions.
  let sourceDimensions: { width: number; height: number } | undefined;
  if (expected.portionCalibration && !artifact.portion.composition) {
    const source = await readHashedObject(storage, expected.sourceStorageKey, expected.sourceHash);
    if (!source) throw new Error('owner_portion_source_unavailable');
    sourceDimensions = calibratedPhotoDimensions(source, expected.sourceContentType);
  }
  return prepareApprovedPortion(
    {
      ...artifact,
      venueId: expected.venueId,
      dishId: expected.dishId,
      dishRevisionId: expected.dishRevisionId,
      publicationEligible: false,
    },
    {
      ...expected,
      ...(artifact.portion.composition ? { portionCalibration: null } : {}),
      ...(sourceDimensions ? { sourceDimensions } : {}),
      assetBaseUrl: `${expected.origin}${PREPARED_ASSET_PATH}`,
      layerUrl: (hash) => assetUrl(expected.origin, expected.venueId, expected.photoId, hash),
    },
  );
}

async function inOwnerRead<T>(
  client: Client,
  actorId: string,
  venueId: string,
  work: () => Promise<T>,
): Promise<T> {
  await beginAuthorizedOwner(client, actorId, venueId);
  try {
    const result = await work();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

async function readHashedObject(
  storage: PreparedStorage,
  key: string,
  hash: string,
): Promise<Uint8Array | null> {
  const object = await storage.get(key);
  const buffer = object ? await object.arrayBuffer() : null;
  if (!buffer || buffer.byteLength > MAX_IMAGE_BYTES) return null;
  const bytes = new Uint8Array(buffer);
  return (await sha256(bytes)) === hash ? bytes : null;
}

function imageDimensions(bytes: Uint8Array, contentType: string) {
  try {
    return logoDimensions(bytes, contentType);
  } catch {
    return null;
  }
}

type DraftRow = {
  id: string;
  draft_version: number;
  review_status: 'pending' | 'accepted';
  published_dish_id: string | null;
  verification_status: string;
  extraction_id: string | null;
  review_version: number | null;
  has_session: boolean;
};

/** The canonical Screen 5 profile: public name and exact logo bytes only. */
async function readOwnerRestaurant(
  client: Client,
  venueId: string,
  origin: string,
  storage: PreparedStorage,
): Promise<MenuBundleRequest['restaurant']> {
  const profile = await client.query<{
    name: string | null;
    venue_name: string;
    storage_key: string | null;
    content_type: string | null;
    source_hash: string | null;
  }>(
    `SELECT p.fields->>'name' AS name, v.name AS venue_name,
            ph.storage_key, ph.content_type, ph.source_hash
       FROM app_private.venues v
       LEFT JOIN app_private.restaurant_profile p ON p.tenant_id = v.id
       LEFT JOIN app_private.restaurant_profile_photo ph
         ON ph.tenant_id = v.id AND ph.id::text = p.fields->>'photoId'
      WHERE v.id = $1`,
    [venueId],
  );
  const row = profile.rows[0];
  const name = (row?.name ?? row?.venue_name ?? '').trim();
  if (!name) throw new IngestionError('restaurant_name_missing', 409);
  if (!row?.storage_key || !row.source_hash || !row.content_type) return { name, logo: null };
  const bytes = await readHashedObject(storage, row.storage_key, row.source_hash);
  const size = bytes ? imageDimensions(bytes, row.content_type) : null;
  // A selected logo whose stored bytes are missing or changed is never silently dropped.
  if (!size) throw new IngestionError('restaurant_logo_unavailable', 409);
  return {
    name,
    logo: {
      url: logoUrl(origin, venueId, row.source_hash, size.extension),
      width: size.width,
      height: size.height,
      alt: `${name} logo`.slice(0, 500),
    },
  };
}

/** The owner-selected photo of each approved revision, hash-checked against storage. */
type PreparedOwnerPhoto = OwnerApprovedPhoto & {
  storageKey: string;
  contentType: string;
  sizeBytes: number;
};

async function readOwnerPhotos(
  client: Client,
  venueId: string,
  origin: string,
  storage: PreparedStorage,
  sources: ReadonlyMap<string, ApprovedDishSource>,
): Promise<Map<string, PreparedOwnerPhoto>> {
  const wanted = [...sources.values()].filter((source) => source.approvedPhotoId);
  if (wanted.length === 0) return new Map();
  const rows = await client.query<{
    dish_id: string;
    id: string;
    source_hash: string;
    storage_key: string;
    content_type: string;
  }>(
    `SELECT d.published_dish_id AS dish_id, p.id, p.source_hash, p.storage_key, p.content_type
       FROM app_private.dish_drafts d
       JOIN app_private.dish_draft_photo p ON p.tenant_id = d.tenant_id AND p.draft_id = d.id
      WHERE d.tenant_id = $1 AND d.published_dish_id = ANY($2::uuid[])
        AND d.review_status = 'accepted' AND d.removed_at IS NULL AND NOT d.preview_only
        AND p.id = ANY($3::uuid[]) AND p.verification_status = 'verified'
        AND p.storage_key = 'menu-assets/' || d.tenant_id || '/' || p.id || '/' || p.source_hash`,
    [
      venueId,
      wanted.map((source) => source.dishId),
      wanted.map((source) => source.approvedPhotoId),
    ],
  );
  const photos = new Map<string, PreparedOwnerPhoto>();
  for (const row of rows.rows) {
    const source = sources.get(row.dish_id);
    // Only the photo the owner selected on this exact revision (tenant- and draft-bound above).
    if (!source || source.approvedPhotoId !== row.id) continue;
    const bytes = await readHashedObject(storage, row.storage_key, row.source_hash);
    const size = bytes ? imageDimensions(bytes, row.content_type) : null;
    // Missing or changed bytes fall back to the agreed text-only dish, never another photo.
    if (!bytes || !size) continue;
    photos.set(source.dishId, {
      dishId: source.dishId,
      dishRevisionId: source.dishRevisionId,
      photoId: row.id,
      url: assetUrl(origin, venueId, row.id, row.source_hash),
      sha256: row.source_hash,
      storageKey: row.storage_key,
      contentType: row.content_type,
      sizeBytes: bytes.byteLength,
      width: size.width,
      height: size.height,
    });
  }
  return photos;
}

async function readOwnerCapturedAngles(
  client: Client,
  venueId: string,
  origin: string,
  storage: PreparedStorage,
  sources: ReadonlyMap<string, ApprovedDishSource>,
  primaryPhotos: ReadonlyMap<string, PreparedOwnerPhoto>,
): Promise<Map<string, PreparedReviewedVisuals>> {
  const alternateSources = new Map<string, ApprovedDishSource>();
  for (const [id, source] of sources) {
    if (source.approvedAlternatePhoto)
      alternateSources.set(id, {
        ...source,
        approvedPhotoId: source.approvedAlternatePhoto.photoId,
      });
  }
  const alternatePhotos = await readOwnerPhotos(client, venueId, origin, storage, alternateSources);
  const angles = new Map<string, PreparedReviewedVisuals>();
  for (const [id, source] of alternateSources) {
    const primary = primaryPhotos.get(id);
    const capture = alternatePhotos.get(id);
    if (!primary || !capture || capture.sha256 !== source.approvedAlternatePhoto?.sha256)
      throw new IngestionError('approved_angle_unavailable', 409);
    try {
      angles.set(id, prepareProtectedCapturedAngle(venueId, primary, capture));
    } catch {
      throw new IngestionError('approved_angle_unavailable', 409);
    }
  }
  return angles;
}

export type PrepareResult = {
  menuId: string;
  menuRevisionId: string;
  completeDishes: number;
  diagnostics: BundleDiagnostic[];
  status: 'inserted' | 'already_present';
};

/**
 * Prepares (or re-prepares) the owner's menu. Safe to repeat after any failure: approvals are
 * idempotent per draft version, approved dishes are always included, and unchanged dishes give
 * the same revision without writing anything new.
 */
export async function prepareOwnerMenu(
  client: Client,
  actorId: string,
  venueId: string,
  origin: string,
  storage: PreparedStorage,
  approve: ApproveDraft,
): Promise<PrepareResult> {
  const menuId = await ownerMenuId(venueId);
  const readDrafts = () =>
    inOwnerRead(client, actorId, venueId, async () => {
      const result = await client.query<DraftRow>(
        `SELECT d.id, d.draft_version, d.review_status, d.published_dish_id, d.verification_status,
                j.active_review_extraction_id AS extraction_id, c.version AS review_version,
                EXISTS(SELECT 1 FROM app_private.extraction_review_session s
                        WHERE s.tenant_id = d.tenant_id AND s.job_id = d.job_id) AS has_session
           FROM app_private.dish_drafts d
           LEFT JOIN app_private.menu_ingestion_jobs j ON j.tenant_id = d.tenant_id AND j.id = d.job_id
           LEFT JOIN app_private.candidate_review_current c
             ON c.tenant_id = d.tenant_id AND c.extraction_id = j.active_review_extraction_id
            AND c.candidate_id = COALESCE(d.candidate_id, d.draft_id)
          WHERE d.tenant_id = $1 AND d.removed_at IS NULL AND NOT d.preview_only
            AND d.review_status IN ('pending', 'accepted')
            AND (c.review_status IS NULL OR c.review_status <> 'rejected')
          ORDER BY d.category NULLS LAST, d.draft_index, d.id
          LIMIT ${MAX_DISHES + 1}`,
        [venueId],
      );
      if (result.rows.length > MAX_DISHES) throw new IngestionError('too_many_dishes', 422);
      return result.rows;
    });

  // 1. Approve every verified, still-pending draft through the existing approval command, with
  //    the owner's persisted verification and the exact draft/review versions.
  const diagnostics: BundleDiagnostic[] = [];
  const drafts = await readDrafts();
  if (drafts.some((draft) => draft.verification_status !== 'verified'))
    throw new IngestionError('menu_not_verified', 409);
  for (const draft of drafts.filter((row) => row.review_status === 'pending')) {
    const dishId = draft.published_dish_id ?? (await preparedDishId(venueId, draft.id));
    const current = await inOwnerRead(client, actorId, venueId, async () => {
      const found = await client.query<{ version: number }>(
        'SELECT version FROM app_private.dish_current WHERE tenant_id = $1 AND dish_id = $2',
        [venueId, dishId],
      );
      return found.rows[0]?.version ?? 0;
    });
    const reviewVersion = draft.has_session ? (draft.review_version ?? 0) : undefined;
    await approve(client, actorId, venueId, draft.id, {
      commandId: await derivedUuid(
        'owner-prepare-approval:v1',
        venueId,
        draft.id,
        String(draft.draft_version),
        String(reviewVersion ?? ''),
        String(current),
      ),
      expectedVersion: current,
      expectedDraftVersion: draft.draft_version,
      ...(reviewVersion === undefined ? {} : { expectedReviewVersion: reviewVersion }),
      ...(draft.has_session && draft.extraction_id ? { extractionId: draft.extraction_id } : {}),
      confirmed: true,
      preparedDishId: dishId,
    });
  }

  // 2. Every approved, verified dish of the venue, in menu order, from its canonical revision.
  const approved = (await readDrafts()).filter(
    (draft): draft is DraftRow & { published_dish_id: string } =>
      draft.review_status === 'accepted' &&
      draft.verification_status === 'verified' &&
      draft.published_dish_id !== null,
  );
  if (approved.length === 0) throw new IngestionError('nothing_to_prepare', 409);
  const sources = await loadApprovedDishSources(
    client,
    venueId,
    approved.map((draft) => draft.published_dish_id),
  );
  const { restaurant, photos, angles } = await inOwnerRead(client, actorId, venueId, async () => {
    const restaurant = await readOwnerRestaurant(client, venueId, origin, storage);
    const photos = await readOwnerPhotos(client, venueId, origin, storage, sources);
    const angles = await readOwnerCapturedAngles(client, venueId, origin, storage, sources, photos);
    return { restaurant, photos, angles };
  });

  const portions = new Map<string, PreparedApprovedPortion>();
  for (const draft of approved) {
    const source = sources.get(draft.published_dish_id);
    const photo = source && photos.get(source.dishId);
    if (!source || !photo) continue;
    const expected = {
      venueId,
      dishId: source.dishId,
      dishRevisionId: source.dishRevisionId,
      draftId: draft.id,
      photoId: photo.photoId,
      sourceHash: photo.sha256,
      sourceStorageKey: photo.storageKey,
      sourceContentType: photo.contentType,
      ...(source.portionCalibration !== undefined
        ? { portionCalibration: source.portionCalibration }
        : {}),
      ...(source.servingCount !== undefined ? { servingCount: source.servingCount } : {}),
      origin,
    };
    const selected = await selectApprovedPortionSource(storage, {
      venueId,
      draftId: draft.id,
      photoId: photo.photoId,
      sourceHash: photo.sha256,
      approvedAlternatePhotoId: source.approvedAlternatePhoto?.photoId ?? null,
    });
    if (!selected) continue;
    try {
      portions.set(
        source.dishId,
        await approvedOwnerPortion(storage, {
          ...expected,
          ...(selected.composed
            ? { composition: selected.composition, compositionVersion: selected.compositionVersion }
            : {}),
        }),
      );
    } catch {
      throw new IngestionError('approved_portion_unavailable', 409);
    }
  }

  const grouped = groupByMenuCategory(
    approved.flatMap((draft) => {
      const source = sources.get(draft.published_dish_id);
      return source ? [source] : [];
    }),
    (source) => source.approvedCategory,
  );
  // The producer requires each dish's approved category to equal its tab name, so a dish saved
  // as "Mains" under the "MAINS" tab is passed on with the tab's spelling.
  const bundleSources = new Map(sources);
  const byCategory = new Map<string, MenuBundleRequest['categories'][number]['dishes']>();
  for (const { name, items } of grouped) {
    byCategory.set(
      name,
      items.map((source) => {
        if (source.approvedCategory != null && source.approvedCategory !== name)
          bundleSources.set(source.dishId, { ...source, approvedCategory: name });
        return {
          dish_id: source.dishId,
          allergens: null,
          dietary: [],
          image_alt: `Photo of ${source.name.trim()}`.slice(0, 500),
          t0_asset_id: null,
          ...(portions.has(source.dishId) ? { portion: portions.get(source.dishId)!.portion } : {}),
        };
      }),
    );
  }
  const request = MenuBundleRequestSchema.safeParse({
    schema_version: 1,
    venue_id: venueId,
    menu_id: menuId,
    restaurant,
    bundle_base_url: `${origin}${PREPARED_BUNDLE_PATH}`,
    asset_base_url: `${origin}${PREPARED_ASSET_PATH}`,
    categories: await Promise.all(
      [...byCategory.entries()].map(async ([name, dishes]) => ({
        category_id: await derivedUuid('owner-prepared-category:v1', venueId, name),
        name,
        dishes,
      })),
    ),
  });
  if (!request.success) throw new IngestionError('invalid_prepared_menu', 422);

  // 3. The existing producer: same bytes, IDs, hashes and completeness rules as the operator path.
  let produced: Awaited<ReturnType<typeof produceMenuBundle>>;
  try {
    produced = await produceMenuBundle(request.data, bundleSources, new Map(), {
      ownerPhotos: photos,
      ownerPortions: portions,
      ownerVisuals: angles,
      missingPhoto: 'text_only',
    });
  } catch (error) {
    if (error instanceof BundleProducerError)
      throw new IngestionError('invalid_prepared_menu', 422);
    throw error;
  }
  const completeDishes = produced.bundle.categories
    .flatMap((category) => category.dishes)
    .filter((dish) => dish.complete).length;
  if (completeDishes === 0) throw new IngestionError('nothing_to_prepare', 409);

  // 4. Store the immutable bytes, then admit them for S13.
  const key = bundleKey(venueId, menuId, produced.menuRevisionId);
  const put = await storage.put(key, Uint8Array.from(produced.bytes).buffer, {
    onlyIf: { etagDoesNotMatch: '*' },
    httpMetadata: { contentType: 'application/json' },
  });
  if (put === null) {
    // Already stored: the bytes for a revision ID never differ (the ID derives from them).
    const existing = await storage.get(key);
    const stored = existing ? new Uint8Array(await existing.arrayBuffer()) : null;
    if (!stored || (await sha256(stored)) !== produced.contentHash)
      throw new IngestionError('prepared_bundle_conflict', 409);
  }
  const status = await inOwnerRead(client, actorId, venueId, async () => {
    const result = await client.query<{ status: 'inserted' | 'already_present' }>(
      'SELECT app_private.admit_owner_prepared_menu($1,$2,$3,$4,$5,$6,$7) AS status',
      [
        menuId,
        produced.menuRevisionId,
        produced.contentApprovalId,
        produced.contentHash,
        produced.assetApprovalId,
        produced.assetManifestHash,
        produced.bundleUrl,
      ],
    );
    return result.rows[0]!.status;
  });
  return {
    menuId,
    menuRevisionId: produced.menuRevisionId,
    completeDishes,
    diagnostics: [...diagnostics, ...produced.diagnostics],
    status,
  };
}

async function inPublicRead<T>(client: Client, venueId: string, work: () => Promise<T>) {
  await client.query('BEGIN READ ONLY');
  try {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [venueId]);
    const result = await work();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

async function readPublishedSnapshot(
  client: Client,
  storage: Pick<PreparedStorage, 'get'>,
  venueId: string,
  menuId: string,
) {
  // Reuse the publication -> approval -> exact bundle join used by the public menu envelope.
  const menu = await readPublicMenu(client, venueId, menuId);
  if (!menu) return null;
  return verifyPublishedSnapshot(storage, menu);
}

type PublishedSnapshot = Pick<PublicMenuRecord, 'venueId' | 'menuId' | 'menuRevisionId'> & {
  bundle: Pick<PublicMenuRecord['bundle'], 'url' | 'contentHash'>;
};

export async function verifyPublishedSnapshot(
  storage: Pick<PreparedStorage, 'get'>,
  menu: PublishedSnapshot,
) {
  const { venueId, menuId } = menu;
  const origin = new URL(menu.bundle.url).origin;
  if (
    menu.bundle.url !==
    `${origin}${PREPARED_BUNDLE_PATH}/${venueId}/${menuId}/${menu.menuRevisionId}.json`
  )
    return null;
  const object = await storage.get(bundleKey(venueId, menuId, menu.menuRevisionId));
  if (!object) return null;
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.byteLength > 2_000_000) return null;
  try {
    const content = await verifyPublicMenuContentBytes(bytes, menu.bundle.contentHash);
    if (
      content.venue_id !== venueId ||
      content.menu_id !== menuId ||
      content.menu_revision_id !== menu.menuRevisionId
    )
      return null;
    return { content, bytes, origin };
  } catch {
    return null;
  }
}

async function* publishedSnapshots(
  client: Client,
  storage: Pick<PreparedStorage, 'get'>,
  venueId: string,
) {
  // Preparation derives one stable menu ID per venue. Read that primary key
  // first, regardless of the number/order of unrelated public menus.
  const ownerId = await ownerMenuId(venueId);
  const current = await readPublicMenu(client, venueId, ownerId);
  if (current) {
    const snapshot = await verifyPublishedSnapshot(storage, current);
    if (snapshot) yield { ...snapshot, publicationId: current.publicationId };
  }
  // Older, separately admitted bundles still need their own verified pointer.
  for await (const menu of otherPreparedMenus(client, venueId, ownerId, PREPARED_BUNDLE_PATH)) {
    const snapshot = await verifyPublishedSnapshot(storage, menu);
    if (snapshot) yield { ...snapshot, publicationId: menu.publicationId };
  }
}

/** Only labels in the content-hash-verified publication may be approved automatically. */
export async function publishedIngredientLabels(
  client: Client,
  storage: Pick<PreparedStorage, 'get'>,
  venueId: string,
) {
  const labels = new Set<string>();
  for await (const { content } of publishedSnapshots(client, storage, venueId)) {
    for (const category of content.categories) {
      for (const dish of category.dishes) {
        if (!dish.complete) continue;
        for (const ingredient of dish.ingredients) {
          const parsed = ArtworkLabelSchema.safeParse(artworkLabel(ingredient.name));
          if (parsed.success) labels.add(parsed.data);
        }
      }
    }
  }
  return labels;
}

/** Public: only the exact currently published revision; withdrawal removes new exposure. */
export async function readPreparedBundle(
  client: Client,
  storage: PreparedStorage,
  venueId: string,
  menuId: string,
  revisionId: string,
): Promise<Uint8Array | null> {
  const snapshot = await readPublishedSnapshot(client, storage, venueId, menuId);
  return snapshot?.content.menu_revision_id === revisionId ? snapshot.bytes : null;
}

type AssetRow = {
  storage_key: string;
  content_type: string;
  hash: string;
  approvedPortion?: OwnerPortionSource & {
    portion: PublicPortion;
  };
};

type CapturedAngle = Extract<PublicAngledPortionV1, { geometry_is_estimated: false }>;
type CapturedAngleRow = AssetRow & { primary_storage_key: string };

async function capturedAngleRow(
  client: Client,
  venueId: string,
  origin: string,
  angle: CapturedAngle,
  lock = false,
): Promise<CapturedAngleRow | null> {
  if (
    angle.owner_approval_id !== angle.captured_photo_id ||
    angle.sha256 === angle.source_photo_sha256 ||
    angle.url !== assetUrl(origin, venueId, angle.captured_photo_id, angle.sha256)
  )
    return null;
  const result = await client.query<Omit<CapturedAngleRow, 'hash'>>(
    `SELECT p.storage_key, p.content_type, primary_photo.storage_key AS primary_storage_key
       FROM app_private.dish_draft_photo p
       JOIN app_private.dish_drafts d ON d.tenant_id = p.tenant_id AND d.id = p.draft_id
       JOIN app_private.dish_draft_photo primary_photo
         ON primary_photo.tenant_id = p.tenant_id AND primary_photo.draft_id = p.draft_id
      WHERE p.tenant_id = $1 AND p.id = $2 AND p.source_hash = $3 AND p.content_type = $4
        AND p.verification_status = 'verified'
        AND p.promoted_storage_key = p.storage_key
        AND p.storage_key = 'menu-assets/' || p.tenant_id || '/' || p.id || '/' || p.source_hash
        AND d.published_dish_id = $5
        AND primary_photo.source_hash = $6 AND primary_photo.id = $7
        AND primary_photo.verification_status = 'verified'
        AND primary_photo.promoted_storage_key = primary_photo.storage_key
        AND primary_photo.storage_key = 'menu-assets/' || primary_photo.tenant_id || '/' ||
          primary_photo.id || '/' || primary_photo.source_hash
        ${lock ? 'FOR SHARE OF p, primary_photo' : ''}`,
    [
      venueId,
      angle.captured_photo_id,
      angle.sha256,
      angle.mime_type,
      angle.dish_id,
      angle.source_photo_sha256,
      angle.source_photo_id,
    ],
  );
  return result.rows[0] ? { ...result.rows[0], hash: angle.sha256 } : null;
}

const capturedSourceUrl = (origin: string, venueId: string, angle: CapturedAngle) =>
  assetUrl(origin, venueId, angle.source_photo_id, angle.source_photo_sha256);

/** Recheck and lock each approved capture at S13 approval and publication. */
export async function currentCapturedAnglesAvailable(
  client: Client,
  storage: PreparedStorage,
  content: PublicMenuContentBundle,
  origin: string,
): Promise<boolean> {
  for (const category of content.categories)
    for (const dish of category.dishes) {
      if (!dish.complete || dish.portion_angle?.geometry_is_estimated !== false) continue;
      const angle = dish.portion_angle;
      if (
        angle.dish_id !== dish.dish_id ||
        angle.dish_revision_id !== dish.dish_revision_id ||
        dish.images?.detail.url !== capturedSourceUrl(origin, content.venue_id, angle)
      )
        return false;
      const row = await capturedAngleRow(client, content.venue_id, origin, angle, true);
      if (!row) return false;
      const stored = await assetBytes(storage, row);
      if (!stored || stored.bytes.byteLength !== angle.size_bytes) return false;
      if (!(await readHashedObject(storage, row.primary_storage_key, angle.source_photo_sha256)))
        return false;
    }
  return true;
}

async function snapshotAsset(
  client: Client,
  content: PublicMenuContentBundle,
  origin: string,
  assetId: string,
  file: string,
): Promise<AssetRow | null> {
  const url = `${origin}${PREPARED_ASSET_PATH}/${content.venue_id}/${assetId}/${file}`;
  for (const category of content.categories)
    for (const dish of category.dishes) {
      if (!dish.complete) continue;
      const angle = dish.portion_angle;
      if (
        angle?.geometry_is_estimated === false &&
        angle.dish_id === dish.dish_id &&
        angle.dish_revision_id === dish.dish_revision_id &&
        dish.images?.detail.url === capturedSourceUrl(origin, content.venue_id, angle) &&
        angle.captured_photo_id === assetId &&
        angle.sha256 === file &&
        angle.url === url
      )
        return capturedAngleRow(client, content.venue_id, origin, angle);
      if (!dish.portion) continue;
      const layer = dish.portion.layers.find((value) => value.url === url && value.sha256 === file);
      if (!layer) continue;
      // The hash-verified published approval binds this historical revision/photo. Draft edits
      // and preparation must not change live bytes; private approval revocation still does.
      const found = await client.query<{
        draft_id: string;
        source_hash: string;
        storage_key: string;
        content_type: string;
      }>(
        `SELECT p.draft_id,p.source_hash,p.storage_key,p.content_type FROM app_private.dish_draft_photo p
        WHERE p.tenant_id=$1 AND p.id=$2 AND p.verification_status='verified'
          AND p.storage_key='menu-assets/' || p.tenant_id || '/' || p.id || '/' || p.source_hash`,
        [content.venue_id, assetId],
      );
      const row = found.rows[0];
      if (!row) return null;
      const reference = dish.portion.composition;
      if (reference?.reference_photo_id) {
        const available = await client.query(
          `SELECT id FROM app_private.dish_draft_photo WHERE tenant_id=$1 AND draft_id=$2
            AND id=$3 AND source_hash=$4 AND verification_status='verified'
            AND storage_key='menu-assets/' || tenant_id || '/' || id || '/' || source_hash`,
          [
            content.venue_id,
            row.draft_id,
            reference.reference_photo_id,
            reference.reference_sha256,
          ],
        );
        if (!available.rows[0]) return null;
      }
      return {
        storage_key: `${previewKey(content.venue_id, row.draft_id, assetId, row.source_hash, dish.portion.composition, dish.portion.layers.some((layer) => layer.relief) ? 2 : 1)}/${portionLayerName(dish.portion, dish.portion.layers.indexOf(layer))}`,
        hash: file,
        content_type: layer.depth === 0 ? 'image/svg+xml' : 'image/webp',
        approvedPortion: {
          venueId: content.venue_id,
          dishId: dish.dish_id,
          dishRevisionId: dish.dish_revision_id,
          draftId: row.draft_id,
          photoId: assetId,
          sourceHash: row.source_hash,
          ...(dish.portion.composition
            ? {
                composition: dish.portion.composition,
                compositionVersion: dish.portion.layers.some((layer) => layer.relief)
                  ? (2 as const)
                  : (1 as const),
              }
            : {}),
          sourceStorageKey: row.storage_key,
          sourceContentType: row.content_type,
          ...(dish.portion.physical_size
            ? { portionCalibration: dish.portion.physical_size.plate }
            : {}),
          ...(dish.serving_count !== undefined ? { servingCount: dish.serving_count } : {}),
          origin,
          portion: dish.portion,
        },
      };
    }
  const isLogo = assetId === 'logo';
  const selected = isLogo
    ? content.restaurant.logo?.url === url
    : content.categories.some((category) =>
        category.dishes.some(
          (dish) =>
            dish.complete &&
            dish.images &&
            (dish.images.card.url === url || dish.images.detail.url === url),
        ),
      );
  if (!selected) return null;
  if (isLogo) {
    const match = /^([0-9a-f]{64})\.(png|jpg)$/.exec(file);
    if (!match) return null;
    const result = await client.query<Omit<AssetRow, 'hash'>>(
      `SELECT storage_key,content_type FROM app_private.restaurant_profile_photo
        WHERE tenant_id=$1 AND source_hash=$2 AND content_type=$3`,
      [content.venue_id, match[1], match[2] === 'png' ? 'image/png' : 'image/jpeg'],
    );
    return result.rows[0] ? { ...result.rows[0], hash: match[1]! } : null;
  }
  if (!/^[0-9a-f-]{36}$/i.test(assetId) || !/^[0-9a-f]{64}$/.test(file)) return null;
  const key = `menu-assets/${content.venue_id}/${assetId}/${file}`;
  const result = await client.query<Omit<AssetRow, 'hash'>>(
    `SELECT storage_key,content_type FROM app_private.dish_draft_photo
      WHERE tenant_id=$1 AND id=$2 AND source_hash=$3 AND storage_key=$4 AND verification_status='verified'`,
    [content.venue_id, assetId, file, key],
  );
  return result.rows[0] ? { ...result.rows[0], hash: file } : null;
}

async function assetBytes(storage: PreparedStorage, row: AssetRow | null) {
  if (!row) return null;
  if (row.approvedPortion) {
    // Published snapshots predate the v3 automatic-generation namespace. Resolve
    // only an exact immutable manifest match, retaining historical v2 assets.
    const versions =
      row.approvedPortion.portion.composition?.normalization === 'generated'
        ? [row.approvedPortion.compositionVersion, 3 as const]
        : [row.approvedPortion.compositionVersion];
    for (const compositionVersion of versions) {
      try {
        const prepared = await approvedOwnerPortion(storage, {
          ...row.approvedPortion,
          compositionVersion: compositionVersion ?? 2,
        });
        if (canonicalJson(prepared.portion) !== canonicalJson(row.approvedPortion.portion))
          continue;
        const file = prepared.files.find((value) => value.sha256 === row.hash);
        return file ? { bytes: file.bytes, contentType: row.content_type } : null;
      } catch {
        // A different namespace may hold this exact approved snapshot.
      }
    }
    return null;
  }
  const bytes = await readHashedObject(storage, row.storage_key, row.hash);
  return bytes && imageDimensions(bytes, row.content_type)
    ? { bytes, contentType: row.content_type }
    : null;
}

/** Owner preview uses already verified server content and rechecks current owner membership. */
export async function readPreparedPreviewAsset(
  client: Client,
  storage: PreparedStorage,
  actorId: string,
  content: PublicMenuContentBundle,
  origin: string,
  assetId: string,
  file: string,
) {
  const row = await inOwnerRead(client, actorId, content.venue_id, () =>
    snapshotAsset(client, content, origin, assetId, file),
  );
  return assetBytes(storage, row);
}

async function readPublishedAsset(
  client: Client,
  storage: PreparedStorage,
  venueId: string,
  assetId: string,
  file: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  for await (const { content, origin, publicationId } of publishedSnapshots(
    client,
    storage,
    venueId,
  )) {
    const url = `${origin}${PREPARED_ASSET_PATH}/${venueId}/${assetId}/${file}`;
    const matches =
      assetId === 'logo'
        ? content.restaurant.logo?.url === url
        : content.categories.some((category) =>
            category.dishes.some(
              (dish) =>
                dish.complete &&
                (dish.images?.card.url === url ||
                  dish.images?.detail.url === url ||
                  dish.portion_angle?.url === url ||
                  dish.portion?.layers.some((layer) => layer.url === url)),
            ),
          );
    if (!matches) continue;
    const row = await inPublicRead(client, venueId, async () => {
      // The pointer may have moved while we fetched and verified the object.
      const current = await client.query(
        `SELECT 1 FROM app_private.menu_publication_current
        WHERE tenant_id=$1 AND menu_id=$2 AND publication_id=$3 AND status='published'`,
        [venueId, content.menu_id, publicationId],
      );
      return current.rows.length ? snapshotAsset(client, content, origin, assetId, file) : null;
    });
    if (row) return assetBytes(storage, row);
  }
  return null;
}

/** Public: selected photo bytes from an exact currently published snapshot. */
export async function readPreparedAsset(
  client: Client,
  storage: PreparedStorage,
  venueId: string,
  photoId: string,
  hash: string,
) {
  return readPublishedAsset(client, storage, venueId, photoId, hash);
}

/**
 * Public: only the exact logo referenced by a currently published, hash-verified snapshot.
 */
export async function readPreparedLogo(
  client: Client,
  storage: PreparedStorage,
  venueId: string,
  hash: string,
  extension: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  return readPublishedAsset(client, storage, venueId, 'logo', `${hash}.${extension}`);
}
