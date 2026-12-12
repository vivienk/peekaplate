// Private S09 2.5D processing bridge. Draft identities MUST NOT be treated as
// approved public dish revisions: publication remains a separate trusted step.
import { createHash } from 'node:crypto';
import {
  type PortionFailureReason,
  type PublicPortion,
  PublicPortionSchema,
  parsePortionFailureReason,
} from '@peekaplate/contracts';
import { portionLayerName } from '@peekaplate/contracts/portion';
import type { Bindings } from './index';

type StoredObject = { size: number; arrayBuffer(): Promise<ArrayBuffer> };
type Bucket = NonNullable<Bindings['INGESTION_REPORTS_BUCKET']>;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function previewKey(
  venueId: string,
  draftId: string,
  photoId: string,
  sourceHash: string,
  composition?: { reference_photo_id?: string | undefined },
  version: 1 | 2 | 3 = 2,
) {
  for (const value of [venueId, draftId, photoId]) {
    if (!id.test(value)) throw new Error('invalid_identity');
  }
  if (!/^[a-f0-9]{64}$/.test(sourceHash)) throw new Error('invalid_hash');
  if (composition?.reference_photo_id && !id.test(composition.reference_photo_id))
    throw new Error('invalid_reference');
  const base = `private-portions/${venueId}/${draftId}/${photoId}/${sourceHash}`;
  return composition
    ? `${base}/composition-v${version}/${composition.reference_photo_id ?? 'generated'}`
    : base;
}

function objectBytes(object: StoredObject | null, expectedSize: number, expectedHash: string) {
  if (!object || object.size !== expectedSize || expectedSize > 12_000_000) {
    throw new Error('source_unavailable');
  }
  return object.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    if (bytes.byteLength !== expectedSize || hash(bytes) !== expectedHash) {
      throw new Error('source_corrupt');
    }
    return bytes;
  });
}

export type PrivatePreview = {
  status: 'needs_review' | 'failed';
  photo_sha256: string;
  dish_id: string;
  draft_revision_id: string;
  foreground_sha256?: string;
  foreground_size?: number;
  /** Private draft/photo identities only. Never use as the published portion directly. */
  portion?: PublicPortion;
  message?: string;
  failureReason?: PortionFailureReason;
};

/** Marker for a generation in flight; never a reviewable or publishable record. */
export type PortionProgress = {
  status: 'processing';
  photo_sha256: string;
  dish_id: string;
  draft_revision_id: string;
  started_at: string;
};
// Covers the 320s processing deadline plus R2 writes. An older marker without a
// record means the run was cut off (for example, the browser left before it finished).
export const PENDING_PORTION_TTL_MS = 330_000;

/** A hard failure with an allowlisted owner-facing reason and a safe stage label. */
export class PortionProcessingError extends Error {
  constructor(
    code: string,
    readonly reason: PortionFailureReason,
    readonly stage: 'config' | 'source' | 'processor' | 'validation' | 'storage',
    readonly upstreamStatus?: number,
  ) {
    super(code);
  }
}

export async function readPortionProgress(
  bucket: Pick<Bucket, 'get'>,
  key: string,
  now = Date.now(),
): Promise<(PortionProgress & { fresh: boolean; etag: string | undefined }) | null> {
  if (!bucket.get) throw new Error('storage_unavailable');
  const item = await bucket.get(`${key}/pending.json`);
  if (!item) return null;
  const bytes = await item.arrayBuffer();
  if (bytes.byteLength > 2_000) throw new Error('invalid_record');
  const value = JSON.parse(new TextDecoder().decode(bytes)) as PortionProgress;
  const started = Date.parse(value?.started_at);
  if (
    value?.status !== 'processing' ||
    !Number.isFinite(started) ||
    !id.test(value.dish_id) ||
    !id.test(value.draft_revision_id) ||
    !/^[a-f0-9]{64}$/.test(value.photo_sha256)
  )
    throw new Error('invalid_record');
  return { ...value, etag: item.etag, fresh: now - started < PENDING_PORTION_TTL_MS };
}

/** Owner-visible state: an in-flight run, the saved record, or an interrupted run. */
export async function readPortionState(
  bucket: Pick<Bucket, 'get'>,
  key: string,
): Promise<PrivatePreview | PortionProgress | null> {
  const progress = await readPortionProgress(bucket, key);
  if (progress?.fresh) {
    const { fresh: _fresh, etag: _etag, ...state } = progress;
    return state;
  }
  const record = await readPrivatePortion(bucket, key);
  if (record || !progress) return record;
  return {
    status: 'failed',
    photo_sha256: progress.photo_sha256,
    dish_id: progress.dish_id,
    draft_revision_id: progress.draft_revision_id,
    failureReason: 'processing_interrupted',
  };
}

// At least 90s of busy backoff (±15% jitter so waiting callers spread out) inside the
// 320s deadline. A two-slot processor normally frees a slot within one job (30-60s).
const busyBackoffMs = [2, 4, 6, 8, 10, 12, 14, 16, 18, 20].map((seconds) => seconds * 1_000);
export function busyRetrySchedule(random: () => number = Math.random): number[] {
  return busyBackoffMs.map((ms) => Math.round(ms * (0.85 + 0.3 * random())));
}

function failureFor(
  error: unknown,
  stage: PortionProcessingError['stage'],
  aborted: boolean,
): PortionProcessingError {
  if (error instanceof PortionProcessingError) return error;
  const code = error instanceof Error ? error.message : 'unknown';
  if (aborted) return new PortionProcessingError(code, 'processing_timeout', stage);
  if (code === 'portion_service_unavailable' || code === 'invalid_portion_service_url')
    return new PortionProcessingError(code, 'service_unavailable', 'config');
  if (code === 'composition_depth_unavailable')
    return new PortionProcessingError(code, 'depth_estimation_unavailable', stage);
  // A network failure reaching the processor (fetch TypeError) is an availability problem.
  if (stage === 'processor' && error instanceof TypeError)
    return new PortionProcessingError('processor_unreachable', 'service_unavailable', stage);
  return new PortionProcessingError(code, 'processing_failed', stage);
}

export async function readPrivatePortion(
  bucket: Pick<Bucket, 'get'>,
  key: string,
): Promise<PrivatePreview | null> {
  if (!bucket.get) throw new Error('storage_unavailable');
  const item = await bucket.get(`${key}/record.json`);
  if (!item) return null;
  const bytes = await item.arrayBuffer();
  if (bytes.byteLength > 24_000) throw new Error('invalid_record');
  const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!value || typeof value !== 'object') throw new Error('invalid_record');
  const record = value as PrivatePreview;
  if (
    !['needs_review', 'failed'].includes(record.status) ||
    !id.test(record.dish_id) ||
    !id.test(record.draft_revision_id) ||
    !/^[a-f0-9]{64}$/.test(record.photo_sha256)
  ) {
    throw new Error('invalid_record');
  }
  if (record.portion) {
    const parsed = PublicPortionSchema.safeParse(record.portion);
    if (
      !parsed.success ||
      parsed.data.dish_id !== record.dish_id ||
      parsed.data.dish_revision_id !== record.draft_revision_id ||
      (parsed.data.composition && parsed.data.composition.source_sha256 !== record.photo_sha256)
    ) {
      throw new Error('invalid_private_portion');
    }
  }
  return record.status === 'failed'
    ? { ...record, failureReason: parsePortionFailureReason(record.failureReason) }
    : record;
}

export async function privatePreviewImage(bucket: Bucket, key: string, record: PrivatePreview) {
  if (record.status !== 'needs_review' || !record.portion || !bucket.get) return null;
  const portion = record.portion;
  // Compose the exact approved layers, including the background, in renderer order.
  // Embedded data images cannot fetch external resources or execute script in an img.
  const images = [];
  for (const { layer, index } of portion.layers
    .map((layer, index) => ({ layer, index }))
    .sort((a, b) => a.layer.depth - b.layer.depth)) {
    const bytes = await objectBytes(
      await bucket.get(`${key}/${portionLayerName(portion, index)}`),
      layer.size_bytes,
      layer.sha256,
    );
    const type = layer.depth === 0 ? 'image/svg+xml' : 'image/webp';
    images.push(
      `<image width="${portion.width}" height="${portion.height}" href="data:${type};base64,${Buffer.from(bytes).toString('base64')}"/>`,
    );
  }
  return new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${portion.width}" height="${portion.height}" viewBox="0 0 ${portion.width} ${portion.height}">${images.join('')}</svg>`,
  );
}

export async function privatePreviewSurface(bucket: Bucket, key: string, record: PrivatePreview) {
  if (record.status !== 'needs_review' || !record.portion || !bucket.get) return null;
  const layers = [];
  for (const [index, layer] of record.portion.layers.entries()) {
    const bytes = await objectBytes(
      await bucket.get(`${key}/${portionLayerName(record.portion, index)}`),
      layer.size_bytes,
      layer.sha256,
    );
    layers.push(
      `data:${layer.depth === 0 ? 'image/svg+xml' : 'image/webp'};base64,${Buffer.from(bytes).toString('base64')}`,
    );
  }
  return { portion: record.portion, layers, reviewToken: portionHash(record.portion) };
}

function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error('portion_processing_unavailable'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('portion_processing_unavailable'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Trusted server-to-server path; no browser-controlled URL, token, or public assets. */
export async function processPrivateDishPhoto(input: {
  env: Bindings;
  bucket: Bucket;
  venueId: string;
  draftId: string;
  photoId: string;
  sourceKey: string;
  sourceHash: string;
  sourceSize: number;
  composition?: {
    reference_photo_id?: string | undefined;
    referenceHash?: string;
    referenceKey?: string;
    referenceSize?: number;
    useOriginalAngle?: boolean;
    requireGeneratedAngle?: boolean;
  };
  busyRetryDelaysMs?: readonly number[];
}): Promise<PrivatePreview | PortionProgress> {
  const {
    env,
    bucket,
    venueId,
    draftId,
    photoId,
    sourceKey,
    sourceHash,
    sourceSize,
    composition,
    busyRetryDelaysMs = busyRetrySchedule(),
  } = input;
  const key = previewKey(
    venueId,
    draftId,
    photoId,
    sourceHash,
    composition,
    composition?.requireGeneratedAngle ? 3 : 2,
  );
  const readReady = async () => {
    const record = await readPrivatePortion(bucket, key);
    if (record?.status !== 'needs_review') return null;
    if (
      composition?.requireGeneratedAngle &&
      record.portion?.composition?.normalization !== 'generated'
    )
      return null;
    if (composition?.useOriginalAngle && record.portion?.composition?.normalization !== 'original')
      throw new Error('another_angle_already_processed');
    return record;
  };
  const existing = await readReady();
  if (existing) return existing;
  // Another request (another tab, or the editor before a reload) is generating this photo.
  const inFlight = await readPortionProgress(bucket, key);
  if (inFlight?.fresh) {
    const { fresh: _fresh, etag: _etag, ...progress } = inFlight;
    return progress;
  }
  const identity = { photo_sha256: sourceHash, dish_id: draftId, draft_revision_id: photoId };
  // A check followed by an unconditional write lets two tabs start the same paid job.
  // Only replace an interrupted run if its marker has not changed since the read.
  const markerKey = `${key}/pending.json`;
  const progress: PortionProgress = {
    status: 'processing',
    ...identity,
    started_at: new Date().toISOString(),
  };
  const claim = await bucket.put(markerKey, JSON.stringify(progress), {
    onlyIf: inFlight?.etag ? { etagMatches: inFlight.etag } : { etagDoesNotMatch: '*' },
  });
  if (claim === null) return (await readPortionState(bucket, key)) ?? progress;
  const ownsMarker = async () => {
    const current = await readPortionProgress(bucket, key);
    return current?.fresh && current.started_at === progress.started_at;
  };
  let stage: PortionProcessingError['stage'] = 'config';
  const controller = new AbortController();
  try {
    // The first request may have completed between the initial read and this claim.
    const completed = await readReady();
    if (completed) return completed;
    if ((await readPrivatePortion(bucket, key))?.status === 'failed')
      await bucket.delete?.(`${key}/record.json`);
    return await generate();
  } catch (error) {
    const failure = failureFor(error, stage, controller.signal.aborted);
    // Persist the reason so a reopened editor can show it; never replace a ready preview.
    const failed: PrivatePreview = {
      status: 'failed',
      ...identity,
      failureReason: failure.reason,
      message: 'Processing failed; original photo retained.',
    };
    if ((await ownsMarker().catch(() => false)) && !(await readReady().catch(() => true)))
      await bucket.put(`${key}/record.json`, JSON.stringify(failed)).catch(() => {});
    throw failure;
  } finally {
    if (await ownsMarker().catch(() => false))
      await Promise.resolve(bucket.delete?.(markerKey)).catch(() => {});
  }

  async function generate(): Promise<PrivatePreview> {
    const dedicated =
      env.PORTION_SERVICE_URL !== undefined || env.PORTION_SERVICE_SECRET !== undefined;
    const serviceUrl = dedicated ? env.PORTION_SERVICE_URL : env.EXTRACTION_SERVICE_URL;
    const serviceSecret = dedicated ? env.PORTION_SERVICE_SECRET : env.EXTRACTION_SERVICE_SECRET;
    if (!serviceUrl || !serviceSecret || !bucket.get) {
      throw new Error('portion_service_unavailable');
    }
    const endpoint = new URL(serviceUrl);
    if (
      endpoint.protocol !== 'https:' ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      (dedicated && endpoint.pathname !== '/')
    ) {
      throw new Error('invalid_portion_service_url');
    }
    stage = 'source';
    const photo = await objectBytes(await bucket.get(sourceKey), sourceSize, sourceHash);
    let reference: Uint8Array | undefined;
    if (composition?.reference_photo_id) {
      if (!composition.referenceHash || !composition.referenceKey || !composition.referenceSize)
        throw new Error('reference_unavailable');
      reference = await objectBytes(
        await bucket.get(composition.referenceKey),
        composition.referenceSize,
        composition.referenceHash,
      );
    }
    const body = composition
      ? JSON.stringify({
          source: Buffer.from(photo).toString('base64'),
          ...(composition.useOriginalAngle ? { use_original_angle: true } : {}),
          ...(reference
            ? {
                reference: Buffer.from(reference).toString('base64'),
                reference_photo_id: composition.reference_photo_id,
              }
            : {}),
        })
      : photo;
    stage = 'processor';
    // Container startup, bounded normalization (90s), segmentation (180s), and delivery.
    const timeout = setTimeout(() => controller.abort(), 320_000);
    let raw: unknown;
    try {
      const endpointUrl = new URL(`/v1/portion-uploads/${draftId}/${photoId}`, endpoint);
      for (let attempt = 0; ; attempt += 1) {
        if (attempt > 0) {
          // Another caller's disconnect-surviving write or in-flight run may have finished during backoff.
          const cached = await readReady();
          if (cached) return cached;
        }
        const response = await fetch(endpointUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${serviceSecret}`,
            'Content-Type': composition ? 'application/json' : 'application/octet-stream',
            ...(composition ? { 'X-Portion-Composition': '1' } : {}),
          },
          body,
          redirect: 'manual',
          signal: controller.signal,
        });
        if (response.status === 429 && attempt < busyRetryDelaysMs.length) {
          await response.body?.cancel();
          await waitForRetry(busyRetryDelaysMs[attempt]!, controller.signal);
          continue;
        }
        if (!response.ok || !response.body) {
          await response.body?.cancel();
          throw new PortionProcessingError(
            'portion_processing_unavailable',
            response.status === 429
              ? 'processor_busy'
              : response.status === 503
                ? 'service_unavailable'
                : response.status === 504
                  ? 'processing_timeout'
                  : 'processing_failed',
            'processor',
            response.status,
          );
        }
        const reader = response.body.getReader();
        let size = 0;
        const chunks: Uint8Array[] = [];
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > 300_000) throw new Error('processor_response_too_large');
            chunks.push(value);
          }
          raw = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } finally {
          await reader.cancel().catch(() => {});
        }
        break;
      }
    } finally {
      clearTimeout(timeout);
    }
    stage = 'validation';
    if (!raw || typeof raw !== 'object') throw new Error('invalid_processor_response');
    const result = raw as {
      status?: unknown;
      portion?: unknown;
      layers?: unknown;
      publication_eligible?: unknown;
      reason?: unknown;
    };
    if (result.publication_eligible !== false) throw new Error('invalid_processor_provenance');
    const portion = result.portion ? PublicPortionSchema.parse(result.portion) : null;
    if (portion && (portion.dish_id !== draftId || portion.dish_revision_id !== photoId)) {
      throw new Error('portion_identity_mismatch');
    }
    if (
      portion &&
      composition &&
      (!portion.composition ||
        portion.composition.source_sha256 !== sourceHash ||
        portion.composition.reference_photo_id !== composition.reference_photo_id ||
        (composition.requireGeneratedAngle && portion.composition.normalization !== 'generated') ||
        (composition.useOriginalAngle && portion.composition.normalization !== 'original') ||
        (composition.referenceHash &&
          portion.composition.reference_sha256 !== composition.referenceHash))
    ) {
      throw new Error('composition_provenance_mismatch');
    }
    if (portion && composition && !portion.layers.some((layer) => layer.relief))
      throw new Error('composition_depth_unavailable');
    const layers = result.layers;
    if (portion && (!layers || typeof layers !== 'object')) throw new Error('missing_layers');
    let foreground: Uint8Array | null = null;
    const privateLayers: Array<{ filename: string; bytes: Uint8Array }> = [];
    if (portion) {
      for (const [index, layer] of portion.layers.entries()) {
        const encoded = (layers as Record<string, unknown>)[layer.url];
        if (typeof encoded !== 'string' || encoded.length > 260_000)
          throw new Error('missing_layer');
        const bytes = new Uint8Array(Buffer.from(encoded, 'base64'));
        if (bytes.byteLength !== layer.size_bytes || hash(bytes) !== layer.sha256) {
          throw new Error('layer_integrity_failure');
        }
        if (layer.depth > 0) foreground = bytes;
        const filename = portionLayerName(portion, index);
        if (privateLayers.some((item) => item.filename === filename)) {
          throw new Error('duplicate_layer');
        }
        privateLayers.push({ filename, bytes });
      }
    }
    const record: PrivatePreview = {
      status: foreground ? 'needs_review' : 'failed',
      photo_sha256: sourceHash,
      dish_id: draftId,
      draft_revision_id: photoId,
      ...(foreground && portion
        ? {
            foreground_sha256: hash(foreground),
            foreground_size: foreground.byteLength,
            portion,
          }
        : {
            failureReason: parsePortionFailureReason(result.reason),
            message: composition
              ? 'Perspective normalization or composition unavailable; original photo retained.'
              : 'Cutout unavailable; original photo retained.',
          }),
    };
    stage = 'storage';
    const completed = await readReady();
    if (completed) return completed;
    if (!(await ownsMarker())) throw new Error('processing_interrupted');
    for (const layer of privateLayers) {
      await bucket.put(`${key}/${layer.filename}`, layer.bytes.buffer as ArrayBuffer, {
        httpMetadata: {
          contentType: layer.filename.endsWith('.svg') ? 'image/svg+xml' : 'image/webp',
        },
      });
    }
    const serialized = JSON.stringify(record);
    if (new TextEncoder().encode(serialized).byteLength > 24_000) throw new Error('invalid_record');
    if (!(await ownsMarker())) throw new Error('processing_interrupted');
    await bucket.put(`${key}/record.json`, serialized);
    return record;
  }
}

/** Private human approval. Publication requires an independent approved dish revision. */
export type PrivatePortionApproval = {
  schema_version: 1;
  status: 'approved';
  source_sha256: string;
  portion_sha256: string;
  approved_by: string;
  approved_at: string;
  surface_review_sha256?: string;
};

export const portionHash = (portion: PublicPortion) =>
  hash(new TextEncoder().encode(JSON.stringify(portion)));

export async function readPrivatePortionApproval(
  bucket: Pick<Bucket, 'get'>,
  key: string,
  record: PrivatePreview,
): Promise<PrivatePortionApproval | null> {
  if (!bucket.get) throw new Error('storage_unavailable');
  const approval = await bucket.get(`${key}/approval.json`);
  if (!approval) return null;
  const bytes = await approval.arrayBuffer();
  if (bytes.byteLength > 4096) throw new Error('invalid_approval');
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!parsed || typeof parsed !== 'object') throw new Error('invalid_approval');
  const value = parsed as PrivatePortionApproval;
  if (
    value.schema_version !== 1 ||
    value.status !== 'approved' ||
    value.source_sha256 !== record.photo_sha256 ||
    !record.portion ||
    value.portion_sha256 !== portionHash(record.portion) ||
    (record.portion.layers.some((layer) => layer.relief) &&
      value.surface_review_sha256 !== portionHash(record.portion)) ||
    typeof value.approved_by !== 'string' ||
    !id.test(value.approved_by) ||
    !Number.isFinite(Date.parse(value.approved_at))
  ) {
    throw new Error('invalid_approval');
  }
  return value;
}

export async function approvePrivatePortion(
  bucket: Bucket,
  key: string,
  actorId: string,
  expectedPortionHash?: string,
  surfaceReviewToken?: string,
): Promise<PrivatePortionApproval> {
  if (!id.test(actorId)) throw new Error('invalid_actor');
  const record = await readPrivatePortion(bucket, key);
  if (!record?.portion || record.status !== 'needs_review') {
    throw new Error('portion_not_ready');
  }
  if (expectedPortionHash !== undefined && portionHash(record.portion) !== expectedPortionHash)
    throw new Error('stale_portion_review');
  const hasRelief = record.portion.layers.some((layer) => layer.relief);
  if (hasRelief && surfaceReviewToken !== portionHash(record.portion))
    throw new Error('surface_review_required');
  const previous = await readPrivatePortionApproval(bucket, key, record);
  if (previous) return previous;
  if (!bucket.get) throw new Error('storage_unavailable');
  for (const [index, layer] of record.portion.layers.entries()) {
    const filename = portionLayerName(record.portion, index);
    await objectBytes(await bucket.get(`${key}/${filename}`), layer.size_bytes, layer.sha256);
  }
  const approval: PrivatePortionApproval = {
    schema_version: 1,
    status: 'approved',
    source_sha256: record.photo_sha256,
    portion_sha256: portionHash(record.portion),
    ...(hasRelief ? { surface_review_sha256: surfaceReviewToken! } : {}),
    approved_by: actorId,
    approved_at: new Date().toISOString(),
  };
  await bucket.put(`${key}/approval.json`, JSON.stringify(approval));
  return approval;
}

/**
 * Trusted, authenticated export for the existing operator-owned bundle handoff.
 * It is NOT a public menu asset. The caller must verify the approved dish revision,
 * upload exact bytes to immutable public hosting and run the existing admission gate.
 */
export async function exportApprovedPrivatePortion(
  bucket: Pick<Bucket, 'get'>,
  key: string,
): Promise<{
  portion: PublicPortion;
  layers: Array<{ name: string; sha256: string; size_bytes: number; base64: string }>;
  approval: PrivatePortionApproval;
}> {
  const record = await readPrivatePortion(bucket, key);
  if (!record?.portion || record.status !== 'needs_review' || !bucket.get) {
    throw new Error('portion_not_ready');
  }
  const approval = await readPrivatePortionApproval(bucket, key, record);
  if (!approval) throw new Error('portion_not_approved');
  const layers = [];
  for (const [index, layer] of record.portion.layers.entries()) {
    const name = portionLayerName(record.portion, index);
    const bytes = await objectBytes(
      await bucket.get(`${key}/${name}`),
      layer.size_bytes,
      layer.sha256,
    );
    layers.push({
      name,
      sha256: layer.sha256,
      size_bytes: layer.size_bytes,
      base64: Buffer.from(bytes).toString('base64'),
    });
  }
  return { portion: record.portion, layers, approval };
}
