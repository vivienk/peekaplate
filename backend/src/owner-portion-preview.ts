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

async function readProcessorInput(
  bucket: Bucket,
  key: string,
  size: number,
  digest: string,
  progress?: PortionProgress,
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await objectBytes(await bucket.get!(key), size, digest);
    } catch (error) {
      if (
        attempt >= 3 ||
        (progress && !processingFresh(progress)) ||
        (error instanceof Error && ['source_unavailable', 'source_corrupt'].includes(error.message))
      )
        throw error;
    }
  }
}

export type PrivatePreview = {
  status: 'needs_review' | 'failed';
  photo_sha256: string;
  dish_id: string;
  draft_revision_id: string;
  dispatch_id?: string;
  execution_attempt?: number;
  prior_interrupted_dispatch_id?: string;
  prior_interrupted_execution_attempt?: number;
  prior_interrupted_attempts?: PriorInterruptedAttempt[];
  asset_prefix?: string;
  accepted_at?: string;
  updated_at?: string;
  foreground_sha256?: string;
  foreground_size?: number;
  /** Private draft/photo identities only. Never use as the published portion directly. */
  portion?: PublicPortion;
  message?: string;
  failureReason?: PortionFailureReason;
};

/** Marker for a generation in flight; never a reviewable or publishable record. */
export type PortionProgressPhase = 'dispatching' | 'queued' | 'executing' | 'submitted';

export type PriorInterruptedAttempt = {
  dispatch_id?: string;
  execution_attempt: number;
};

export type PortionProgress = {
  status: 'processing';
  photo_sha256: string;
  dish_id: string;
  draft_revision_id: string;
  started_at: string;
  phase?: PortionProgressPhase;
  dispatch_id?: string;
  execution_started_at?: string;
  submitted_at?: string;
  execution_attempt?: number;
  prior_interrupted_dispatch_id?: string;
  prior_interrupted_execution_attempt?: number;
  prior_interrupted_attempts?: PriorInterruptedAttempt[];
};
// Processor-stage request timeout covering container startup, normalization, segmentation, and delivery.
export const PROCESSOR_TIMEOUT_MS = 320_000;
// Covers the 320s processor-stage deadline plus 40s headroom for R2 source reads and
// post-processor writes. Starts when execution is claimed by the consumer (or inline runner).
export const PENDING_PORTION_TTL_MS = 360_000;
// Bounded redelivery recovery window after an executing lease expires. Queue redelivery
// can re-claim as soon as PENDING_PORTION_TTL_MS elapses, while GET/POST keep reporting
// processing until this window also expires and the marker is durably finalized as failed.
export const EXECUTING_RECOVERY_WINDOW_MS = 120_000;
// Short handoff window while POST .../portion is calling PORTION_QUEUE.send().
// If the send never completes, the marker expires quickly so retries can recover.
export const DISPATCH_PORTION_TTL_MS = 30_000;
// Separate queue wait window so delayed delivery does not eat into the execution lease.
export const QUEUED_PORTION_TTL_MS = 900_000;

/** A hard failure with an allowlisted owner-facing reason and a safe stage label. */
export class PortionProcessingError extends Error {
  constructor(
    code: string,
    readonly reason: PortionFailureReason,
    readonly stage: 'config' | 'source' | 'processor' | 'validation' | 'storage',
    readonly upstreamStatus?: number,
    readonly retryable = false,
    readonly retryDelaySeconds?: number,
  ) {
    super(code);
  }
}

/** Allowlisted diagnostic payload: no identities, URLs, provider text or raw error messages. */
export function portionFailureLog(error: unknown, event = 'portion_failed') {
  const failure =
    error instanceof PortionProcessingError
      ? error
      : new PortionProcessingError('unexpected', 'processing_failed', 'storage');
  return JSON.stringify({
    event,
    stage: failure.stage,
    reason: failure.reason,
    upstreamStatus: failure.upstreamStatus ?? null,
  });
}

// A single conditional record holds the active claim or its result. An old worker
// cannot delete or overwrite a replacement claim while completing its own run.
function executionLeaseStart(progress: PortionProgress): string {
  return progress.phase === 'submitted'
    ? (progress.submitted_at ?? progress.execution_started_at ?? progress.started_at)
    : (progress.execution_started_at ?? progress.started_at);
}

function processingFresh(progress: PortionProgress, now = Date.now()) {
  if (progress.phase === 'dispatching') {
    return now - Date.parse(progress.started_at) < DISPATCH_PORTION_TTL_MS;
  }
  if (progress.phase === 'queued') {
    return now - Date.parse(progress.started_at) < QUEUED_PORTION_TTL_MS;
  }
  const leaseStart = executionLeaseStart(progress);
  return now - Date.parse(leaseStart) < PENDING_PORTION_TTL_MS;
}

function executingRecoverable(progress: PortionProgress, now = Date.now()) {
  if (progress.phase !== 'executing') return false;
  const leaseStart = progress.execution_started_at ?? progress.started_at;
  return now - Date.parse(leaseStart) < PENDING_PORTION_TTL_MS + EXECUTING_RECOVERY_WINDOW_MS;
}

function processingActiveForCallers(progress: PortionProgress, now = Date.now()) {
  return processingFresh(progress, now) || executingRecoverable(progress, now);
}

function remainingExecutionLeaseSeconds(progress: PortionProgress): number {
  const leaseStart = Date.parse(executionLeaseStart(progress));
  const elapsedMs = Math.max(0, Date.now() - leaseStart);
  const remainingMs = Math.max(0, PENDING_PORTION_TTL_MS - elapsedMs);
  return Math.max(1, Math.ceil(remainingMs / 1000));
}

const attemptAssetPrefixPattern =
  /^attempts\/(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|attempt)-[1-9][0-9]*$/i;

function attemptIdForProgress(
  progress: Pick<PortionProgress, 'dispatch_id' | 'execution_attempt'>,
): string | null {
  if (
    !progress.execution_attempt ||
    !Number.isInteger(progress.execution_attempt) ||
    progress.execution_attempt < 1
  ) {
    return null;
  }
  if (progress.dispatch_id) {
    if (!id.test(progress.dispatch_id)) return null;
    return `${progress.dispatch_id}-${progress.execution_attempt}`;
  }
  return `attempt-${progress.execution_attempt}`;
}

function durableResultKey(
  key: string,
  progress: Pick<PortionProgress, 'dispatch_id' | 'execution_attempt'>,
): string | null {
  const attemptId = attemptIdForProgress(progress);
  return attemptId ? `${key}/results/${attemptId}.json` : null;
}

function attemptAssetPrefix(
  progress: Pick<PortionProgress, 'dispatch_id' | 'execution_attempt'>,
): string | null {
  const attemptId = attemptIdForProgress(progress);
  return attemptId ? `attempts/${attemptId}` : null;
}

function isValidAssetPrefix(prefix: unknown): prefix is string {
  return typeof prefix === 'string' && attemptAssetPrefixPattern.test(prefix);
}

function layerStorageKey(
  key: string,
  record: Pick<PrivatePreview, 'asset_prefix'>,
  filename: string,
): string {
  if (record.asset_prefix === undefined) {
    return `${key}/${filename}`;
  }
  if (!isValidAssetPrefix(record.asset_prefix)) {
    throw new Error('invalid_record');
  }
  return `${key}/${record.asset_prefix}/${filename}`;
}

function isRecoverableInterruptedMarker(
  record: PrivatePreview | PortionProgress | null | undefined,
): record is PrivatePreview & {
  status: 'failed';
  failureReason: 'processing_interrupted';
  execution_attempt: number;
} {
  return Boolean(
    record &&
      record.status === 'failed' &&
      record.failureReason === 'processing_interrupted' &&
      typeof record.execution_attempt === 'number' &&
      Number.isInteger(record.execution_attempt) &&
      record.execution_attempt >= 1,
  );
}

type DurableLookup = {
  photo_sha256: string;
  dish_id: string;
  draft_revision_id: string;
  dispatch_id?: string;
  execution_attempt: number;
};

const MAX_PRIOR_INTERRUPTED_ATTEMPTS = 8;

function isValidPriorInterruptedAttempts(value: unknown): value is PriorInterruptedAttempt[] {
  if (!Array.isArray(value) || value.length > MAX_PRIOR_INTERRUPTED_ATTEMPTS) return false;
  return value.every((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const candidate = entry as Record<string, unknown>;
    return (
      typeof candidate.execution_attempt === 'number' &&
      Number.isInteger(candidate.execution_attempt) &&
      candidate.execution_attempt >= 1 &&
      (candidate.dispatch_id === undefined ||
        (typeof candidate.dispatch_id === 'string' && id.test(candidate.dispatch_id)))
    );
  });
}

function dedupePriorAttempts(
  attempts: readonly PriorInterruptedAttempt[],
): PriorInterruptedAttempt[] {
  const unique: PriorInterruptedAttempt[] = [];
  for (const attempt of attempts) {
    if (
      !Number.isInteger(attempt.execution_attempt) ||
      attempt.execution_attempt < 1 ||
      (attempt.dispatch_id !== undefined &&
        (typeof attempt.dispatch_id !== 'string' || !id.test(attempt.dispatch_id)))
    ) {
      continue;
    }
    const normalized: PriorInterruptedAttempt = {
      ...(attempt.dispatch_id ? { dispatch_id: attempt.dispatch_id } : {}),
      execution_attempt: attempt.execution_attempt,
    };
    if (
      !unique.some(
        (existing) =>
          existing.dispatch_id === normalized.dispatch_id &&
          existing.execution_attempt === normalized.execution_attempt,
      )
    ) {
      unique.push(normalized);
      if (unique.length >= MAX_PRIOR_INTERRUPTED_ATTEMPTS) break;
    }
  }
  return unique;
}

function priorInterruptedAttemptsOf(
  record: Pick<
    PortionProgress | PrivatePreview,
    | 'prior_interrupted_dispatch_id'
    | 'prior_interrupted_execution_attempt'
    | 'prior_interrupted_attempts'
  >,
): PriorInterruptedAttempt[] {
  const raw: PriorInterruptedAttempt[] = [];
  if (
    typeof record.prior_interrupted_execution_attempt === 'number' &&
    Number.isInteger(record.prior_interrupted_execution_attempt) &&
    record.prior_interrupted_execution_attempt >= 1 &&
    (record.prior_interrupted_dispatch_id === undefined ||
      (typeof record.prior_interrupted_dispatch_id === 'string' &&
        id.test(record.prior_interrupted_dispatch_id)))
  ) {
    raw.push({
      ...(record.prior_interrupted_dispatch_id
        ? { dispatch_id: record.prior_interrupted_dispatch_id }
        : {}),
      execution_attempt: record.prior_interrupted_execution_attempt,
    });
  }
  if (Array.isArray(record.prior_interrupted_attempts)) {
    raw.push(...record.prior_interrupted_attempts);
  }
  return dedupePriorAttempts(raw);
}

function serializePriorInterruptedFields(attempts: readonly PriorInterruptedAttempt[]): {
  prior_interrupted_dispatch_id?: string;
  prior_interrupted_execution_attempt?: number;
  prior_interrupted_attempts?: PriorInterruptedAttempt[];
} {
  const unique = dedupePriorAttempts(attempts);
  const first = unique[0];
  if (!first) return {};
  return {
    ...(first.dispatch_id ? { prior_interrupted_dispatch_id: first.dispatch_id } : {}),
    prior_interrupted_execution_attempt: first.execution_attempt,
    ...(unique.length > 1 ? { prior_interrupted_attempts: unique } : {}),
  };
}

function recoverableInterruptedLookups(
  record: PrivatePreview | PortionProgress | null | undefined,
): DurableLookup[] {
  if (!record || record.status !== 'failed') return [];
  const lookups: DurableLookup[] = [];
  const pushUnique = (lookup: DurableLookup) => {
    if (
      !lookups.some(
        (item) =>
          item.dispatch_id === lookup.dispatch_id &&
          item.execution_attempt === lookup.execution_attempt,
      )
    ) {
      lookups.push(lookup);
    }
  };
  if (isRecoverableInterruptedMarker(record)) {
    pushUnique({
      photo_sha256: record.photo_sha256,
      dish_id: record.dish_id,
      draft_revision_id: record.draft_revision_id,
      ...(record.dispatch_id ? { dispatch_id: record.dispatch_id } : {}),
      execution_attempt: record.execution_attempt,
    });
  }
  for (const prior of priorInterruptedAttemptsOf(record)) {
    pushUnique({
      photo_sha256: record.photo_sha256,
      dish_id: record.dish_id,
      draft_revision_id: record.draft_revision_id,
      ...(prior.dispatch_id ? { dispatch_id: prior.dispatch_id } : {}),
      execution_attempt: prior.execution_attempt,
    });
  }
  return lookups;
}

function progressDurableLookups(progress: PortionProgress): DurableLookup[] {
  const lookups: DurableLookup[] = [];
  const pushUnique = (lookup: DurableLookup) => {
    if (
      !lookups.some(
        (item) =>
          item.dispatch_id === lookup.dispatch_id &&
          item.execution_attempt === lookup.execution_attempt,
      )
    ) {
      lookups.push(lookup);
    }
  };
  if (
    progress.phase === 'submitted' &&
    typeof progress.execution_attempt === 'number' &&
    Number.isInteger(progress.execution_attempt) &&
    progress.execution_attempt >= 1
  ) {
    pushUnique({
      photo_sha256: progress.photo_sha256,
      dish_id: progress.dish_id,
      draft_revision_id: progress.draft_revision_id,
      ...(progress.dispatch_id ? { dispatch_id: progress.dispatch_id } : {}),
      execution_attempt: progress.execution_attempt,
    });
  }
  for (const prior of priorInterruptedAttemptsOf(progress)) {
    pushUnique({
      photo_sha256: progress.photo_sha256,
      dish_id: progress.dish_id,
      draft_revision_id: progress.draft_revision_id,
      ...(prior.dispatch_id ? { dispatch_id: prior.dispatch_id } : {}),
      execution_attempt: prior.execution_attempt,
    });
  }
  return lookups;
}

async function readFirstDurableValidatedResult(
  bucket: Pick<Bucket, 'get'>,
  key: string,
  lookups: readonly DurableLookup[],
  composition?: PortionCompositionInput,
): Promise<PrivatePreview | null> {
  for (const lookup of lookups) {
    const found = await readDurableValidatedResult(bucket, key, lookup, composition);
    if (found) return found;
  }
  return null;
}

function etagOfPutResult(result: Awaited<ReturnType<Bucket['put']>>): string | undefined {
  return result &&
    typeof result === 'object' &&
    'etag' in result &&
    typeof result.etag === 'string' &&
    result.etag
    ? result.etag
    : undefined;
}

function slotRecoveryComposition(
  composition?: PortionCompositionInput,
): PortionCompositionInput | undefined {
  return composition
    ? { ...composition, useOriginalAngle: false, requireGeneratedAngle: false }
    : undefined;
}

async function readDurableValidatedResult(
  bucket: Pick<Bucket, 'get'>,
  key: string,
  progress: Pick<
    PortionProgress,
    'photo_sha256' | 'dish_id' | 'draft_revision_id' | 'dispatch_id' | 'execution_attempt'
  >,
  composition?: PortionCompositionInput,
): Promise<PrivatePreview | null> {
  if (!bucket.get) return null;
  const resultPath = durableResultKey(key, progress);
  if (!resultPath) return null;
  const item = await bucket.get(resultPath);
  if (!item) return null;
  const bytes = await item.arrayBuffer();
  if (bytes.byteLength > 24_000) return null;
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (!parsedJson || typeof parsedJson !== 'object') return null;
  const record = parsedJson as PrivatePreview;
  if (
    record.status !== 'needs_review' ||
    record.photo_sha256 !== progress.photo_sha256 ||
    record.dish_id !== progress.dish_id ||
    record.draft_revision_id !== progress.draft_revision_id ||
    (progress.dispatch_id !== undefined &&
      record.dispatch_id !== undefined &&
      record.dispatch_id !== progress.dispatch_id) ||
    (record.dispatch_id !== undefined &&
      (typeof record.dispatch_id !== 'string' || !id.test(record.dispatch_id))) ||
    (record.execution_attempt !== undefined &&
      (!Number.isInteger(record.execution_attempt) ||
        record.execution_attempt < 1 ||
        record.execution_attempt !== progress.execution_attempt)) ||
    (record.prior_interrupted_dispatch_id !== undefined &&
      (typeof record.prior_interrupted_dispatch_id !== 'string' ||
        !id.test(record.prior_interrupted_dispatch_id))) ||
    (record.prior_interrupted_execution_attempt !== undefined &&
      (!Number.isInteger(record.prior_interrupted_execution_attempt) ||
        record.prior_interrupted_execution_attempt < 1)) ||
    (record.prior_interrupted_attempts !== undefined &&
      !isValidPriorInterruptedAttempts(record.prior_interrupted_attempts)) ||
    (record.updated_at !== undefined && !Number.isFinite(Date.parse(record.updated_at))) ||
    (record.accepted_at !== undefined && !Number.isFinite(Date.parse(record.accepted_at))) ||
    !record.portion ||
    typeof record.foreground_sha256 !== 'string' ||
    typeof record.foreground_size !== 'number'
  ) {
    return null;
  }
  const normalizedRecord: PrivatePreview = {
    ...record,
    ...(record.execution_attempt === undefined
      ? { execution_attempt: progress.execution_attempt }
      : {}),
    ...(record.dispatch_id === undefined && progress.dispatch_id !== undefined
      ? { dispatch_id: progress.dispatch_id }
      : {}),
  };
  if (
    normalizedRecord.asset_prefix !== undefined &&
    (!isValidAssetPrefix(normalizedRecord.asset_prefix) ||
      normalizedRecord.asset_prefix !== attemptAssetPrefix(progress) ||
      normalizedRecord.asset_prefix !== attemptAssetPrefix(normalizedRecord))
  ) {
    return null;
  }
  const parsedPortion = PublicPortionSchema.safeParse(record.portion);
  if (
    !parsedPortion.success ||
    parsedPortion.data.dish_id !== record.dish_id ||
    parsedPortion.data.dish_revision_id !== record.draft_revision_id ||
    (parsedPortion.data.composition &&
      parsedPortion.data.composition.source_sha256 !== record.photo_sha256)
  ) {
    return null;
  }
  const effectiveComposition = expectedCompositionForKey(key, composition);
  if (effectiveComposition) {
    try {
      validateCompositionPortion(parsedPortion.data, record.photo_sha256, effectiveComposition);
    } catch {
      return null;
    }
  }
  let foregroundSha: string | null = null;
  let foregroundSize: number | null = null;
  for (const [index, layer] of parsedPortion.data.layers.entries()) {
    const filename = portionLayerName(parsedPortion.data, index);
    const layerObj = await bucket.get(layerStorageKey(key, record, filename));
    let layerBytes: Uint8Array;
    try {
      layerBytes = await objectBytes(layerObj, layer.size_bytes, layer.sha256);
    } catch (error) {
      if (
        error instanceof Error &&
        (error.message === 'source_unavailable' || error.message === 'source_corrupt')
      ) {
        return null;
      }
      throw error;
    }
    if (layer.depth > 0) {
      foregroundSha = hash(layerBytes);
      foregroundSize = layerBytes.byteLength;
    }
  }
  if (foregroundSha !== record.foreground_sha256 || foregroundSize !== record.foreground_size) {
    return null;
  }
  return normalizedRecord;
}

function preservedInterruptedIdentity(progress: PortionProgress): {
  dispatch_id?: string;
  execution_attempt?: number;
  prior_interrupted_dispatch_id?: string;
  prior_interrupted_execution_attempt?: number;
  prior_interrupted_attempts?: PriorInterruptedAttempt[];
} {
  const priors = priorInterruptedAttemptsOf(progress);
  if (progress.phase === 'submitted' && progress.execution_attempt !== undefined) {
    const distinctPriors = priors.filter(
      (prior) =>
        prior.dispatch_id !== progress.dispatch_id ||
        prior.execution_attempt !== progress.execution_attempt,
    );
    return {
      ...(progress.dispatch_id ? { dispatch_id: progress.dispatch_id } : {}),
      execution_attempt: progress.execution_attempt,
      ...serializePriorInterruptedFields(distinctPriors),
    };
  }
  const firstPrior = priors[0];
  if (firstPrior) {
    return {
      ...(firstPrior.dispatch_id ? { dispatch_id: firstPrior.dispatch_id } : {}),
      execution_attempt: firstPrior.execution_attempt,
      ...serializePriorInterruptedFields(priors.slice(1)),
    };
  }
  return progress.dispatch_id ? { dispatch_id: progress.dispatch_id } : {};
}

export async function readPortionState(
  bucket: Pick<Bucket, 'get'> & Partial<Pick<Bucket, 'put'>>,
  key: string,
  composition?: PortionCompositionInput,
): Promise<PrivatePreview | PortionProgress | null> {
  let slot = await readPreviewSlot(bucket, key);
  const recoveryComposition = slotRecoveryComposition(composition);
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const progress = slot?.value;
    if (!progress) return null;
    const interruptedLookups = recoverableInterruptedLookups(progress);
    if (interruptedLookups.length > 0) {
      let recovered: PrivatePreview | null;
      try {
        recovered = await readFirstDurableValidatedResult(
          bucket,
          key,
          interruptedLookups,
          recoveryComposition,
        );
      } catch (readError) {
        const code = readError instanceof Error ? readError.message : 'storage_unavailable';
        throw new PortionProcessingError(code, 'service_unavailable', 'storage', undefined, true);
      }
      if (recovered) {
        if (bucket.put && slot?.etag) {
          let promoted: Awaited<ReturnType<Bucket['put']>>;
          try {
            promoted = await bucket.put(`${key}/record.json`, JSON.stringify(recovered), {
              onlyIf: { etagMatches: slot.etag },
            });
          } catch (putError) {
            const code = putError instanceof Error ? putError.message : 'storage_unavailable';
            throw new PortionProcessingError(
              code,
              'service_unavailable',
              'storage',
              undefined,
              true,
            );
          }
          if (promoted === null) {
            let winner: PrivatePreview | PortionProgress | undefined;
            try {
              winner = (await readPreviewSlot(bucket, key))?.value;
            } catch (readError) {
              const code = readError instanceof Error ? readError.message : 'storage_unavailable';
              throw new PortionProcessingError(
                code,
                'service_unavailable',
                'storage',
                undefined,
                true,
              );
            }
            return winner ?? null;
          }
        }
        return recovered;
      }
      return progress;
    }
    if (progress.status !== 'processing' || processingActiveForCallers(progress)) return progress;
    const expiredLookups = progressDurableLookups(progress);
    const readExpiredDurable = async (): Promise<PrivatePreview | null> => {
      if (expiredLookups.length === 0) return null;
      try {
        return await readFirstDurableValidatedResult(
          bucket,
          key,
          expiredLookups,
          recoveryComposition,
        );
      } catch (readError) {
        const code = readError instanceof Error ? readError.message : 'storage_unavailable';
        throw new PortionProcessingError(code, 'service_unavailable', 'storage', undefined, true);
      }
    };
    const recovered = await readExpiredDurable();
    const terminalRecord: PrivatePreview = recovered ?? {
      status: 'failed',
      photo_sha256: progress.photo_sha256,
      dish_id: progress.dish_id,
      draft_revision_id: progress.draft_revision_id,
      ...preservedInterruptedIdentity(progress),
      accepted_at: progress.started_at,
      updated_at: executionLeaseStart(progress),
      failureReason: 'processing_interrupted',
      message: 'Processing failed; original photo retained.',
    };
    if (
      bucket.put &&
      slot?.etag &&
      (progress.phase === 'queued' ||
        progress.phase === 'dispatching' ||
        progress.phase === 'executing' ||
        progress.phase === 'submitted')
    ) {
      let finalized: Awaited<ReturnType<Bucket['put']>>;
      try {
        finalized = await bucket.put(`${key}/record.json`, JSON.stringify(terminalRecord), {
          onlyIf: { etagMatches: slot.etag },
        });
      } catch (putError) {
        // Do not report a definitive terminal failure when R2 could not persist expiry.
        const code = putError instanceof Error ? putError.message : 'storage_unavailable';
        throw new PortionProcessingError(code, 'service_unavailable', 'storage', undefined, true);
      }
      if (finalized === null) {
        let winnerSlot: Awaited<ReturnType<typeof readPreviewSlot>>;
        try {
          winnerSlot = await readPreviewSlot(bucket, key);
        } catch (readError) {
          const code = readError instanceof Error ? readError.message : 'storage_unavailable';
          throw new PortionProcessingError(code, 'service_unavailable', 'storage', undefined, true);
        }
        if (!winnerSlot) return null;
        const winner = winnerSlot.value;
        const winnerIsRecoverableFailed = recoverableInterruptedLookups(winner).length > 0;
        const winnerIsExpiredProcessing =
          winner.status === 'processing' && !processingActiveForCallers(winner);
        if ((winnerIsRecoverableFailed || winnerIsExpiredProcessing) && attempt + 1 < maxAttempts) {
          slot = winnerSlot;
          continue;
        }
        return winner;
      } else if (!recovered && recoverableInterruptedLookups(terminalRecord).length > 0) {
        // Recheck the same attempt's durable result after winning the expiry CAS so a result
        // committed while our expiry write was in flight is promoted before returning terminal failed.
        const postExpiryRecovered = await readExpiredDurable();
        if (postExpiryRecovered) {
          const finalizedEtag = etagOfPutResult(finalized);
          if (finalizedEtag) {
            let promoted: Awaited<ReturnType<Bucket['put']>>;
            try {
              promoted = await bucket.put(
                `${key}/record.json`,
                JSON.stringify(postExpiryRecovered),
                {
                  onlyIf: { etagMatches: finalizedEtag },
                },
              );
            } catch (putError) {
              const code = putError instanceof Error ? putError.message : 'storage_unavailable';
              throw new PortionProcessingError(
                code,
                'service_unavailable',
                'storage',
                undefined,
                true,
              );
            }
            if (promoted !== null) return postExpiryRecovered;
            let winner: PrivatePreview | PortionProgress | undefined;
            try {
              winner = (await readPreviewSlot(bucket, key))?.value;
            } catch (readError) {
              const code = readError instanceof Error ? readError.message : 'storage_unavailable';
              throw new PortionProcessingError(
                code,
                'service_unavailable',
                'storage',
                undefined,
                true,
              );
            }
            return winner ?? null;
          }
          return postExpiryRecovered;
        }
      }
    }
    return terminalRecord;
  }
  return null;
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

// A failed automatic attempt must not hide an explicitly prepared original.
// Explicit generated reads and selected alternate photos never use this fallback.
export async function preferredCompositionKey(bucket: Bucket, generated: string, original: string) {
  const latest = (await readPreviewSlot(bucket, generated))?.value;
  if (!latest) return original;
  if (latest.status === 'failed') {
    const previous = await readPrivatePortion(bucket, original);
    if (
      previous?.status === 'needs_review' &&
      previous.portion?.composition?.normalization === 'original'
    )
      return original;
  }
  return generated;
}

export async function readPrivatePortion(
  bucket: Pick<Bucket, 'get'>,
  key: string,
): Promise<PrivatePreview | null> {
  if (!bucket.get) throw new Error('storage_unavailable');
  const value = (await readPreviewSlot(bucket, key))?.value;
  return value?.status === 'processing' ? null : (value ?? null);
}

async function readPreviewSlot(bucket: Pick<Bucket, 'get'>, key: string) {
  if (!bucket.get) throw new Error('storage_unavailable');
  const item = await bucket.get(`${key}/record.json`);
  if (!item) return null;
  const bytes = await item.arrayBuffer();
  if (bytes.byteLength > 24_000) throw new Error('invalid_record');
  const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!value || typeof value !== 'object') throw new Error('invalid_record');
  const record = value as PrivatePreview | PortionProgress;
  if (
    !['processing', 'needs_review', 'failed'].includes(record.status) ||
    !id.test(record.dish_id) ||
    !id.test(record.draft_revision_id) ||
    !/^[a-f0-9]{64}$/.test(record.photo_sha256)
  ) {
    throw new Error('invalid_record');
  }
  if (record.status === 'processing') {
    if (
      bytes.byteLength > 2000 ||
      !Number.isFinite(Date.parse(record.started_at)) ||
      (record.phase !== undefined &&
        !['dispatching', 'queued', 'executing', 'submitted'].includes(record.phase)) ||
      (record.dispatch_id !== undefined &&
        (typeof record.dispatch_id !== 'string' || !id.test(record.dispatch_id))) ||
      (record.execution_started_at !== undefined &&
        !Number.isFinite(Date.parse(record.execution_started_at))) ||
      (record.submitted_at !== undefined && !Number.isFinite(Date.parse(record.submitted_at))) ||
      (record.execution_attempt !== undefined &&
        (!Number.isInteger(record.execution_attempt) || record.execution_attempt < 1)) ||
      (record.prior_interrupted_dispatch_id !== undefined &&
        (typeof record.prior_interrupted_dispatch_id !== 'string' ||
          !id.test(record.prior_interrupted_dispatch_id))) ||
      (record.prior_interrupted_execution_attempt !== undefined &&
        (!Number.isInteger(record.prior_interrupted_execution_attempt) ||
          record.prior_interrupted_execution_attempt < 1)) ||
      (record.prior_interrupted_attempts !== undefined &&
        !isValidPriorInterruptedAttempts(record.prior_interrupted_attempts))
    )
      throw new Error('invalid_record');
    return { value: record, etag: item.etag };
  }
  if (
    (record.updated_at !== undefined && !Number.isFinite(Date.parse(record.updated_at))) ||
    (record.accepted_at !== undefined && !Number.isFinite(Date.parse(record.accepted_at))) ||
    (record.dispatch_id !== undefined &&
      (typeof record.dispatch_id !== 'string' || !id.test(record.dispatch_id))) ||
    (record.execution_attempt !== undefined &&
      (!Number.isInteger(record.execution_attempt) || record.execution_attempt < 1)) ||
    (record.prior_interrupted_dispatch_id !== undefined &&
      (typeof record.prior_interrupted_dispatch_id !== 'string' ||
        !id.test(record.prior_interrupted_dispatch_id))) ||
    (record.prior_interrupted_execution_attempt !== undefined &&
      (!Number.isInteger(record.prior_interrupted_execution_attempt) ||
        record.prior_interrupted_execution_attempt < 1)) ||
    (record.prior_interrupted_attempts !== undefined &&
      !isValidPriorInterruptedAttempts(record.prior_interrupted_attempts)) ||
    (record.asset_prefix !== undefined &&
      (!isValidAssetPrefix(record.asset_prefix) ||
        record.asset_prefix !== attemptAssetPrefix(record)))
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
  return {
    etag: item.etag,
    value:
      record.status === 'failed'
        ? { ...record, failureReason: parsePortionFailureReason(record.failureReason) }
        : record,
  };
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
      await bucket.get(layerStorageKey(key, record, portionLayerName(portion, index))),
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
      await bucket.get(layerStorageKey(key, record, portionLayerName(record.portion, index))),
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

export type PortionCompositionInput = {
  reference_photo_id?: string | undefined;
  referenceHash?: string | undefined;
  referenceKey?: string | undefined;
  referenceSize?: number | undefined;
  useOriginalAngle?: boolean | undefined;
  requireGeneratedAngle?: boolean | undefined;
};

export type PortionQueueMessage = {
  venueId: string;
  draftId: string;
  photoId: string;
  sourceKey: string;
  sourceHash: string;
  sourceSize: number;
  composition?: PortionCompositionInput | undefined;
  claimEtag?: string | undefined;
  dispatchId?: string | undefined;
};

function expectedCompositionForKey(
  key: string,
  composition?: PortionCompositionInput,
): PortionCompositionInput | undefined {
  const match = /\/composition-v([123])\/([^/]+)$/.exec(key);
  if (!match) return composition;
  const version = match[1];
  const slot = match[2];
  const inferredReferencePhotoId = slot === 'generated' ? undefined : slot;
  return {
    ...composition,
    ...(inferredReferencePhotoId !== undefined
      ? { reference_photo_id: composition?.reference_photo_id ?? inferredReferencePhotoId }
      : {}),
    ...(version === '3' ? { requireGeneratedAngle: true } : {}),
  };
}

function validateCompositionPortion(
  portion: PublicPortion,
  sourceHash: string,
  composition?: PortionCompositionInput,
): void {
  if (!composition) return;
  if (
    !portion.composition ||
    portion.composition.source_sha256 !== sourceHash ||
    portion.composition.reference_photo_id !== composition.reference_photo_id ||
    (composition.requireGeneratedAngle && portion.composition.normalization !== 'generated') ||
    (composition.useOriginalAngle && portion.composition.normalization !== 'original') ||
    (composition.referenceHash &&
      portion.composition.reference_sha256 !== composition.referenceHash)
  ) {
    throw new Error('composition_provenance_mismatch');
  }
  if (!portion.layers.some((layer) => layer.relief)) {
    throw new Error('composition_depth_unavailable');
  }
}

function checkReadyPortion(prior: PrivatePreview, composition?: PortionCompositionInput) {
  if (composition?.useOriginalAngle && prior.portion?.composition?.normalization !== 'original')
    throw new Error('another_angle_already_processed');
  if (
    !composition?.requireGeneratedAngle ||
    prior.portion?.composition?.normalization === 'generated'
  )
    return prior;
  throw new Error('another_angle_already_processed');
}

export async function claimPrivateDishPhoto(input: {
  bucket: Bucket;
  venueId: string;
  draftId: string;
  photoId: string;
  sourceHash: string;
  composition?: PortionCompositionInput | undefined;
  phase?: 'dispatching' | 'executing';
}): Promise<{
  record: PrivatePreview | PortionProgress;
  claimEtag: string | null;
  dispatchId?: string;
}> {
  const { bucket, venueId, draftId, photoId, sourceHash, composition, phase = 'executing' } = input;
  const key = previewKey(
    venueId,
    draftId,
    photoId,
    sourceHash,
    composition,
    composition?.requireGeneratedAngle ? 3 : 2,
  );
  const markerKey = `${key}/record.json`;
  const previous = await readPreviewSlot(bucket, key);
  const prior = previous?.value;
  if (prior?.status === 'needs_review') {
    return { record: checkReadyPortion(prior, composition), claimEtag: null };
  }
  if (prior?.status === 'processing' && processingActiveForCallers(prior)) {
    return { record: prior, claimEtag: null };
  }
  const priorFailedLookups = recoverableInterruptedLookups(prior);
  const priorRecoveryTargets =
    prior?.status === 'processing' ? progressDurableLookups(prior) : priorFailedLookups;
  if (priorRecoveryTargets.length > 0) {
    const slotComposition = slotRecoveryComposition(composition);
    let recovered: PrivatePreview | null;
    try {
      recovered = await readFirstDurableValidatedResult(
        bucket,
        key,
        priorRecoveryTargets,
        slotComposition,
      );
    } catch (readError) {
      const code = readError instanceof Error ? readError.message : 'storage_unavailable';
      throw new PortionProcessingError(code, 'service_unavailable', 'storage', undefined, true);
    }
    if (recovered) {
      if (!previous?.etag) {
        throw new PortionProcessingError(
          'storage_unavailable',
          'service_unavailable',
          'storage',
          undefined,
          true,
        );
      }
      let promoted: Awaited<ReturnType<Bucket['put']>>;
      try {
        promoted = await bucket.put(markerKey, JSON.stringify(recovered), {
          onlyIf: { etagMatches: previous.etag },
        });
      } catch (putError) {
        const code = putError instanceof Error ? putError.message : 'storage_unavailable';
        throw new PortionProcessingError(code, 'service_unavailable', 'storage', undefined, true);
      }
      if (promoted !== null) {
        return { record: checkReadyPortion(recovered, composition), claimEtag: null };
      }
      const winner = await readPortionState(bucket, key, slotComposition);
      if (!winner) {
        throw new PortionProcessingError(
          'portion_claim_contended',
          'service_unavailable',
          'storage',
          undefined,
          true,
        );
      }
      return {
        record: winner.status === 'needs_review' ? checkReadyPortion(winner, composition) : winner,
        claimEtag: null,
      };
    }
  }
  const identity = { photo_sha256: sourceHash, dish_id: draftId, draft_revision_id: photoId };
  const now = new Date().toISOString();
  const dispatchId = phase === 'dispatching' ? crypto.randomUUID() : undefined;
  const priorInterrupted = serializePriorInterruptedFields(
    priorRecoveryTargets.map((target) => ({
      ...(target.dispatch_id ? { dispatch_id: target.dispatch_id } : {}),
      execution_attempt: target.execution_attempt,
    })),
  );
  const progress: PortionProgress = {
    status: 'processing',
    ...identity,
    started_at: now,
    ...(dispatchId
      ? { phase: 'dispatching', dispatch_id: dispatchId }
      : { phase: 'executing', execution_started_at: now }),
    ...priorInterrupted,
  };
  if (previous && !previous.etag) throw new Error('storage_unavailable');
  const claim = await bucket.put(markerKey, JSON.stringify(progress), {
    onlyIf: previous?.etag ? { etagMatches: previous.etag } : { etagDoesNotMatch: '*' },
  });
  if (claim === null) {
    const winner = await readPortionState(bucket, key, composition);
    return {
      record:
        winner?.status === 'needs_review'
          ? checkReadyPortion(winner, composition)
          : (winner ?? progress),
      claimEtag: null,
    };
  }
  if (
    !claim ||
    typeof claim !== 'object' ||
    !('etag' in claim) ||
    typeof claim.etag !== 'string' ||
    !claim.etag
  )
    throw new Error('storage_unavailable');
  return {
    record: progress,
    claimEtag: claim.etag,
    ...(dispatchId ? { dispatchId } : {}),
  };
}

export async function markPrivateDishPhotoQueued(input: {
  bucket: Bucket;
  venueId: string;
  draftId: string;
  photoId: string;
  sourceHash: string;
  composition?: PortionCompositionInput | undefined;
  claimEtag: string;
  progress: PortionProgress;
}): Promise<PortionProgress | PrivatePreview> {
  const key = previewKey(
    input.venueId,
    input.draftId,
    input.photoId,
    input.sourceHash,
    input.composition,
    input.composition?.requireGeneratedAngle ? 3 : 2,
  );
  const markerKey = `${key}/record.json`;
  const expectedDispatchId = input.progress.dispatch_id;
  const queued: PortionProgress = {
    ...input.progress,
    phase: 'queued',
  };
  const serializedQueued = JSON.stringify(queued);
  const putQueued = () =>
    input.bucket.put(markerKey, serializedQueued, {
      onlyIf: { etagMatches: input.claimEtag },
    });
  const reconcile = async (allowRetry: boolean): Promise<PortionProgress | PrivatePreview> => {
    let current: Awaited<ReturnType<typeof readPreviewSlot>>;
    try {
      current = await readPreviewSlot(input.bucket, key);
    } catch (readError) {
      throw new PortionProcessingError(
        readError instanceof Error ? readError.message : 'storage_unavailable',
        'service_unavailable',
        'storage',
      );
    }
    const record = current?.value;
    if (!record || !expectedDispatchId) {
      throw new PortionProcessingError('portion_queue_ack_lost', 'service_unavailable', 'storage');
    }
    if (record.dispatch_id !== expectedDispatchId) {
      if (
        record.status === 'needs_review' &&
        priorInterruptedAttemptsOf(input.progress).some(
          (prior) =>
            prior.dispatch_id === record.dispatch_id &&
            prior.execution_attempt === record.execution_attempt,
        )
      ) {
        return checkReadyPortion(record, input.composition);
      }
      throw new PortionProcessingError('portion_queue_ack_lost', 'service_unavailable', 'storage');
    }
    if (record.status === 'processing') {
      if (
        (record.phase === 'queued' ||
          record.phase === 'executing' ||
          record.phase === 'submitted') &&
        processingActiveForCallers(record)
      ) {
        return record;
      }
      if (allowRetry && record.phase === 'dispatching' && processingFresh(record)) {
        let retried: Awaited<ReturnType<Bucket['put']>>;
        try {
          retried = await putQueued();
        } catch {
          return reconcile(false);
        }
        if (retried !== null) return queued;
        return reconcile(false);
      }
      throw new PortionProcessingError('portion_queue_ack_lost', 'service_unavailable', 'storage');
    }
    return record.status === 'needs_review' ? checkReadyPortion(record, input.composition) : record;
  };
  // Never promote an expired dispatching marker into queued (which would extend its TTL
  // to QUEUED_PORTION_TTL_MS and allow a consumer to revive an expired dispatch).
  if (!processingFresh(input.progress)) {
    const priorLookups = progressDurableLookups(input.progress);
    let recovered: PrivatePreview | null = null;
    if (priorLookups.length > 0) {
      try {
        recovered = await readFirstDurableValidatedResult(
          input.bucket,
          key,
          priorLookups,
          slotRecoveryComposition(input.composition),
        );
      } catch {
        throw new PortionProcessingError(
          'portion_dispatch_expired',
          'service_unavailable',
          'storage',
        );
      }
    }
    const terminal: PrivatePreview = recovered ?? {
      status: 'failed',
      photo_sha256: input.sourceHash,
      dish_id: input.draftId,
      draft_revision_id: input.photoId,
      ...preservedInterruptedIdentity(input.progress),
      accepted_at: input.progress.started_at,
      updated_at: new Date().toISOString(),
      failureReason: 'processing_interrupted',
      message: 'Processing failed; original photo retained.',
    };
    let finalized: Awaited<ReturnType<Bucket['put']>>;
    try {
      finalized = await input.bucket.put(markerKey, JSON.stringify(terminal), {
        onlyIf: { etagMatches: input.claimEtag },
      });
    } catch {
      throw new PortionProcessingError(
        'portion_dispatch_expired',
        'service_unavailable',
        'storage',
      );
    }
    if (finalized !== null) {
      if (recovered) return checkReadyPortion(recovered, input.composition);
      if (priorLookups.length > 0) {
        let postExpiryRecovered: PrivatePreview | null = null;
        try {
          postExpiryRecovered = await readFirstDurableValidatedResult(
            input.bucket,
            key,
            priorLookups,
            slotRecoveryComposition(input.composition),
          );
        } catch {
          throw new PortionProcessingError(
            'portion_dispatch_expired',
            'service_unavailable',
            'storage',
          );
        }
        if (postExpiryRecovered) {
          const finalizedEtag = etagOfPutResult(finalized);
          if (finalizedEtag) {
            try {
              const promoted = await input.bucket.put(
                markerKey,
                JSON.stringify(postExpiryRecovered),
                { onlyIf: { etagMatches: finalizedEtag } },
              );
              if (promoted !== null) {
                return checkReadyPortion(postExpiryRecovered, input.composition);
              }
            } catch {
              throw new PortionProcessingError(
                'portion_dispatch_expired',
                'service_unavailable',
                'storage',
              );
            }
            const winner = await readPortionState(
              input.bucket,
              key,
              slotRecoveryComposition(input.composition),
            );
            if (winner?.status === 'needs_review') {
              return checkReadyPortion(winner, input.composition);
            }
          } else {
            return checkReadyPortion(postExpiryRecovered, input.composition);
          }
        }
      }
      throw new PortionProcessingError(
        'portion_dispatch_expired',
        'service_unavailable',
        'storage',
      );
    }
    return reconcile(false);
  }
  let stored: Awaited<ReturnType<Bucket['put']>>;
  try {
    stored = await putQueued();
  } catch {
    return reconcile(true);
  }
  if (stored !== null) return queued;
  return reconcile(false);
}

export async function failClaimedPrivateDishPhoto(input: {
  bucket: Bucket;
  venueId: string;
  draftId: string;
  photoId: string;
  sourceHash: string;
  composition?: PortionCompositionInput | undefined;
  claimEtag: string;
  reason: PortionFailureReason;
  dispatchId?: string | undefined;
  acceptedAt?: string | undefined;
  progress?: PortionProgress | undefined;
}): Promise<void> {
  const key = previewKey(
    input.venueId,
    input.draftId,
    input.photoId,
    input.sourceHash,
    input.composition,
    input.composition?.requireGeneratedAngle ? 3 : 2,
  );
  const preservesPriorInterrupted = Boolean(
    input.progress && priorInterruptedAttemptsOf(input.progress).length > 0,
  );
  const failed: PrivatePreview = {
    status: 'failed',
    photo_sha256: input.sourceHash,
    dish_id: input.draftId,
    draft_revision_id: input.photoId,
    ...(preservesPriorInterrupted && input.progress
      ? preservedInterruptedIdentity(input.progress)
      : input.dispatchId
        ? { dispatch_id: input.dispatchId }
        : {}),
    ...(input.acceptedAt ? { accepted_at: input.acceptedAt } : {}),
    updated_at: new Date().toISOString(),
    failureReason: preservesPriorInterrupted ? 'processing_interrupted' : input.reason,
    message: 'Processing failed; original photo retained.',
  };
  await input.bucket.put(`${key}/record.json`, JSON.stringify(failed), {
    onlyIf: { etagMatches: input.claimEtag },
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
  composition?: PortionCompositionInput | undefined;
  claimEtag?: string | undefined;
  dispatchId?: string | undefined;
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
  const checkReady = (prior: PrivatePreview) => checkReadyPortion(prior, composition);
  const identity = { photo_sha256: sourceHash, dish_id: draftId, draft_revision_id: photoId };
  const markerKey = `${key}/record.json`;
  let claimEtag: string;
  let activeDispatchId = input.dispatchId;
  let acceptedAt: string | undefined;
  let claimedProgress: PortionProgress | undefined;
  let priorInterruptedRefs: PriorInterruptedAttempt[] = [];
  const isQueuedExecution = Boolean(input.dispatchId || input.claimEtag);
  if (isQueuedExecution) {
    // Queue consumer path: atomically claim execution at dequeue so duplicate/concurrent
    // deliveries never run the processor twice, and start the execution lease now.
    const classifyPreClaimReadError = (readError: unknown): never => {
      const code = readError instanceof Error ? readError.message : 'storage_unavailable';
      if (code === 'invalid_record' || code === 'invalid_private_portion') {
        throw new PortionProcessingError(code, 'processing_failed', 'storage');
      }
      throw new PortionProcessingError(code, 'service_unavailable', 'storage', undefined, true);
    };
    const readPreClaimSlot = async () => {
      try {
        return await readPreviewSlot(bucket, key);
      } catch (readError) {
        return classifyPreClaimReadError(readError);
      }
    };
    const throwActiveLeaseRetry = (progress: PortionProgress): never => {
      throw new PortionProcessingError(
        'portion_execution_in_progress',
        'service_unavailable',
        'storage',
        undefined,
        true,
        remainingExecutionLeaseSeconds(progress),
      );
    };
    const throwClaimContendedRetry = (): never => {
      throw new PortionProcessingError(
        'portion_claim_contended',
        'service_unavailable',
        'storage',
        undefined,
        true,
      );
    };
    const recoverAnySubmittedResult = async (
      lookups: readonly DurableLookup[],
      etag?: string,
    ): Promise<
      { status: 'none' } | { status: 'recovered'; record: PrivatePreview } | { status: 'contended' }
    > => {
      for (const lookup of lookups) {
        const recovery = await recoverSubmittedResult({
          value: lookup,
          ...(etag !== undefined ? { etag } : {}),
        });
        if (recovery.status !== 'none') return recovery;
      }
      return { status: 'none' };
    };
    const failExpiredMarker = async (current: {
      value: PortionProgress;
      etag?: string;
    }): Promise<{ status: 'finalized'; record: PrivatePreview } | { status: 'contended' }> => {
      if (!current.etag) {
        throw new PortionProcessingError(
          'storage_unavailable',
          'service_unavailable',
          'storage',
          undefined,
          true,
        );
      }
      const lookups = progressDurableLookups(current.value);
      if (current.value.phase !== 'submitted' && lookups.length > 0) {
        const preExpiry = await recoverAnySubmittedResult(lookups, current.etag);
        if (preExpiry.status === 'recovered') {
          return { status: 'finalized', record: preExpiry.record };
        }
        if (preExpiry.status === 'contended') {
          return { status: 'contended' };
        }
      }
      const interrupted: PrivatePreview = {
        status: 'failed',
        ...identity,
        ...preservedInterruptedIdentity(current.value),
        accepted_at: current.value.started_at,
        updated_at: new Date().toISOString(),
        failureReason: 'processing_interrupted',
        message: 'Processing failed; original photo retained.',
      };
      let finalized: Awaited<ReturnType<Bucket['put']>>;
      try {
        finalized = await bucket.put(markerKey, JSON.stringify(interrupted), {
          onlyIf: { etagMatches: current.etag },
        });
      } catch (putError) {
        const code = putError instanceof Error ? putError.message : 'storage_unavailable';
        throw new PortionProcessingError(code, 'service_unavailable', 'storage', undefined, true);
      }
      if (finalized !== null) {
        const finalizedEtag = etagOfPutResult(finalized);
        if (lookups.length > 0) {
          const postExpiry = await recoverAnySubmittedResult(lookups, finalizedEtag);
          if (postExpiry.status === 'recovered') {
            return { status: 'finalized', record: postExpiry.record };
          }
          if (postExpiry.status === 'contended') {
            return { status: 'contended' };
          }
        }
        return { status: 'finalized', record: interrupted };
      }
      return { status: 'contended' };
    };
    const recoverSubmittedResult = async (current: {
      value: Pick<
        PortionProgress,
        'photo_sha256' | 'dish_id' | 'draft_revision_id' | 'dispatch_id' | 'execution_attempt'
      >;
      etag?: string;
    }): Promise<
      { status: 'none' } | { status: 'recovered'; record: PrivatePreview } | { status: 'contended' }
    > => {
      let recovered: PrivatePreview | null;
      try {
        recovered = await readDurableValidatedResult(
          bucket,
          key,
          current.value,
          slotRecoveryComposition(composition),
        );
      } catch (readError) {
        const code = readError instanceof Error ? readError.message : 'storage_unavailable';
        throw new PortionProcessingError(code, 'service_unavailable', 'storage', undefined, true);
      }
      if (!recovered) return { status: 'none' };
      if (!current.etag) {
        throw new PortionProcessingError(
          'storage_unavailable',
          'service_unavailable',
          'storage',
          undefined,
          true,
        );
      }
      let promoted: Awaited<ReturnType<Bucket['put']>>;
      try {
        promoted = await bucket.put(markerKey, JSON.stringify(recovered), {
          onlyIf: { etagMatches: current.etag },
        });
      } catch {
        let winner: PrivatePreview | PortionProgress | undefined;
        try {
          winner = (await readPreviewSlot(bucket, key))?.value;
        } catch {
          // Retryable recovery error below.
        }
        if (winner?.status === 'needs_review') {
          return { status: 'recovered', record: checkReady(winner) };
        }
        throw new PortionProcessingError(
          'needs_review_recovery_failed',
          'service_unavailable',
          'storage',
          undefined,
          true,
        );
      }
      if (promoted !== null) return { status: 'recovered', record: checkReady(recovered) };
      return { status: 'contended' };
    };
    let claimedEtag: string | null = null;
    const maxClaimAttempts = 3;
    for (let claimAttempt = 0; claimAttempt < maxClaimAttempts; claimAttempt += 1) {
      const current = await readPreClaimSlot();
      if (current?.value.status === 'needs_review') return checkReady(current.value);
      const interruptedLookups = current ? recoverableInterruptedLookups(current.value) : [];
      if (current && interruptedLookups.length > 0) {
        const recovery = await recoverAnySubmittedResult(interruptedLookups, current.etag);
        if (recovery.status === 'recovered') return recovery.record;
        if (recovery.status === 'contended') continue;
        return current.value;
      }
      if (!current || current.value.status !== 'processing') {
        return (
          current?.value ?? {
            status: 'failed',
            ...identity,
            failureReason: 'processing_interrupted',
          }
        );
      }
      const phase = current.value.phase;
      if (input.dispatchId) {
        if (current.value.dispatch_id !== input.dispatchId) return current.value;
        if (phase === 'submitted') {
          const submittedSlot = {
            value: current.value,
            ...(current.etag !== undefined ? { etag: current.etag } : {}),
          };
          const submittedLookups = progressDurableLookups(current.value);
          const wasFreshBeforeRecovery = processingFresh(current.value);
          const recovery = await recoverAnySubmittedResult(submittedLookups, submittedSlot.etag);
          if (recovery.status === 'recovered') return recovery.record;
          if (recovery.status === 'contended') continue;
          if (processingFresh(current.value)) {
            return throwActiveLeaseRetry(current.value);
          }
          if (wasFreshBeforeRecovery) {
            const postExpiryRecovery = await recoverAnySubmittedResult(
              submittedLookups,
              submittedSlot.etag,
            );
            if (postExpiryRecovery.status === 'recovered') return postExpiryRecovery.record;
            if (postExpiryRecovery.status === 'contended') continue;
          }
          // Processor/provider was already invoked before the worker stopped or hit a
          // terminal-write outage: never repeat paid processing; finalize as interrupted.
          const expiry = await failExpiredMarker(submittedSlot);
          if (expiry.status === 'finalized') return expiry.record;
          continue;
        }
        if (phase === 'executing') {
          if (processingFresh(current.value)) {
            return throwActiveLeaseRetry(current.value);
          }
          if (!executingRecoverable(current.value)) {
            const expiry = await failExpiredMarker({
              value: current.value,
              ...(current.etag !== undefined ? { etag: current.etag } : {}),
            });
            if (expiry.status === 'finalized') return expiry.record;
            continue;
          }
          // Pre-submission execution lease expired within the recovery window (worker
          // stopped after claim before invoking processor): atomically re-claim via CAS.
        } else if (!processingFresh(current.value)) {
          // Queued/dispatching TTL expired: durably mark failed via CAS. If CAS loses
          // (e.g. producer promoted dispatching -> queued), loop to inspect the winner.
          const expiry = await failExpiredMarker({
            value: current.value,
            ...(current.etag !== undefined ? { etag: current.etag } : {}),
          });
          if (expiry.status === 'finalized') return expiry.record;
          continue;
        }
      } else if (input.claimEtag) {
        if (phase === 'submitted') {
          const submittedSlot = {
            value: current.value,
            ...(current.etag !== undefined ? { etag: current.etag } : {}),
          };
          const submittedLookups = progressDurableLookups(current.value);
          const wasFreshBeforeRecovery = processingFresh(current.value);
          const recovery = await recoverAnySubmittedResult(submittedLookups, submittedSlot.etag);
          if (recovery.status === 'recovered') return recovery.record;
          if (recovery.status === 'contended') continue;
          if (processingFresh(current.value)) {
            return throwActiveLeaseRetry(current.value);
          }
          if (wasFreshBeforeRecovery) {
            const postExpiryRecovery = await recoverAnySubmittedResult(
              submittedLookups,
              submittedSlot.etag,
            );
            if (postExpiryRecovery.status === 'recovered') return postExpiryRecovery.record;
            if (postExpiryRecovery.status === 'contended') continue;
          }
          const expiry = await failExpiredMarker(submittedSlot);
          if (expiry.status === 'finalized') return expiry.record;
          continue;
        }
        if (phase === 'executing') {
          if (processingFresh(current.value)) {
            return throwActiveLeaseRetry(current.value);
          }
          if (!executingRecoverable(current.value)) {
            const expiry = await failExpiredMarker({
              value: current.value,
              ...(current.etag !== undefined ? { etag: current.etag } : {}),
            });
            if (expiry.status === 'finalized') return expiry.record;
            continue;
          }
        } else if (current.etag !== input.claimEtag) {
          return current.value;
        } else if (!processingFresh(current.value)) {
          const expiry = await failExpiredMarker({
            value: current.value,
            ...(current.etag !== undefined ? { etag: current.etag } : {}),
          });
          if (expiry.status === 'finalized') return expiry.record;
          continue;
        }
      }
      if (!current.etag) {
        throw new PortionProcessingError(
          'storage_unavailable',
          'service_unavailable',
          'storage',
          undefined,
          true,
        );
      }
      const priorAttempts = priorInterruptedAttemptsOf(current.value);
      if (priorAttempts.length > 0) {
        const priorRecovery = await recoverAnySubmittedResult(
          priorAttempts.map((prior) => ({
            ...identity,
            ...(prior.dispatch_id ? { dispatch_id: prior.dispatch_id } : {}),
            execution_attempt: prior.execution_attempt,
          })),
          current.etag,
        );
        if (priorRecovery.status === 'recovered') return priorRecovery.record;
        if (priorRecovery.status === 'contended') continue;
      }
      const executing: PortionProgress = {
        ...current.value,
        phase: 'executing',
        execution_started_at: new Date().toISOString(),
        execution_attempt: (current.value.execution_attempt ?? 0) + 1,
      };
      let claimed: Awaited<ReturnType<Bucket['put']>>;
      try {
        claimed = await bucket.put(markerKey, JSON.stringify(executing), {
          onlyIf: { etagMatches: current.etag },
        });
      } catch (putError) {
        const code = putError instanceof Error ? putError.message : 'storage_unavailable';
        throw new PortionProcessingError(code, 'service_unavailable', 'storage', undefined, true);
      }
      if (claimed === null) {
        // Either a concurrent delivery won the execution claim, the producer just
        // transitioned dispatching -> queued, or GET persisted an expired failure.
        if (input.dispatchId && phase === 'dispatching' && claimAttempt + 1 < maxClaimAttempts) {
          continue;
        }
        // Read without mutating so a superseded worker never finalizes a newer dispatch.
        const winner = (await readPreClaimSlot())?.value;
        if (winner?.status === 'needs_review') return checkReady(winner);
        if (
          input.dispatchId &&
          winner?.status === 'processing' &&
          winner.dispatch_id !== input.dispatchId
        ) {
          return winner;
        }
        if (winner?.status === 'processing') {
          if (
            (winner.phase === 'executing' || winner.phase === 'submitted') &&
            processingFresh(winner)
          ) {
            return throwActiveLeaseRetry(winner);
          }
          if (claimAttempt + 1 < maxClaimAttempts) continue;
          return throwClaimContendedRetry();
        }
        return winner ?? executing;
      }
      if (
        !claimed ||
        typeof claimed !== 'object' ||
        !('etag' in claimed) ||
        typeof claimed.etag !== 'string' ||
        !claimed.etag
      ) {
        throw new PortionProcessingError(
          'storage_unavailable',
          'service_unavailable',
          'storage',
          undefined,
          true,
        );
      }
      activeDispatchId = current.value.dispatch_id ?? input.dispatchId;
      acceptedAt = current.value.started_at;
      claimedProgress = executing;
      priorInterruptedRefs = priorInterruptedAttemptsOf(executing);
      claimedEtag = claimed.etag;
      break;
    }
    if (!claimedEtag) {
      const winner = (await readPreClaimSlot())?.value;
      if (winner?.status === 'needs_review') return checkReady(winner);
      if (
        input.dispatchId &&
        winner?.status === 'processing' &&
        winner.dispatch_id !== input.dispatchId
      ) {
        return winner;
      }
      if (winner?.status === 'processing') {
        if (
          (winner.phase === 'executing' || winner.phase === 'submitted') &&
          processingFresh(winner)
        ) {
          return throwActiveLeaseRetry(winner);
        }
        return throwClaimContendedRetry();
      }
      return (
        winner ?? {
          status: 'failed',
          ...identity,
          failureReason: 'processing_interrupted',
        }
      );
    }
    claimEtag = claimedEtag;
  } else {
    const claimed = await claimPrivateDishPhoto({
      bucket,
      venueId,
      draftId,
      photoId,
      sourceHash,
      composition,
      phase: 'executing',
    });
    if (!claimed.claimEtag) return claimed.record;
    if (claimed.record.status === 'processing') {
      activeDispatchId = claimed.record.dispatch_id;
      acceptedAt = claimed.record.started_at;
      priorInterruptedRefs = priorInterruptedAttemptsOf(claimed.record);
    }
    claimEtag = claimed.claimEtag;
  }
  const finish = (record: string) =>
    bucket.put(markerKey, record, { onlyIf: { etagMatches: claimEtag } });
  const recoverPriorInterruptedResult = async (
    targetEtag?: string,
    onContended: 'throw' | 'return_null' = 'throw',
  ): Promise<PrivatePreview | null> => {
    if (priorInterruptedRefs.length === 0) return null;
    let recovered: PrivatePreview | null;
    try {
      recovered = await readFirstDurableValidatedResult(
        bucket,
        key,
        priorInterruptedRefs.map((prior) => ({
          ...identity,
          ...(prior.dispatch_id ? { dispatch_id: prior.dispatch_id } : {}),
          execution_attempt: prior.execution_attempt,
        })),
        slotRecoveryComposition(composition),
      );
    } catch {
      throw new PortionProcessingError(
        'prior_result_recovery_failed',
        'service_unavailable',
        'storage',
        undefined,
        true,
      );
    }
    if (!recovered) return null;
    const promoteEtag = targetEtag ?? claimEtag;
    let promoted: Awaited<ReturnType<Bucket['put']>>;
    try {
      promoted = await bucket.put(markerKey, JSON.stringify(recovered), {
        onlyIf: { etagMatches: promoteEtag },
      });
    } catch {
      let winner: PrivatePreview | PortionProgress | undefined;
      try {
        winner = (await readPreviewSlot(bucket, key))?.value;
      } catch {
        // Retryable recovery error below.
      }
      if (winner?.status === 'needs_review') return checkReady(winner);
      throw new PortionProcessingError(
        'prior_result_recovery_failed',
        'service_unavailable',
        'storage',
        undefined,
        true,
      );
    }
    if (promoted !== null) return checkReady(recovered);
    let winnerSlot: Awaited<ReturnType<typeof readPreviewSlot>>;
    try {
      winnerSlot = await readPreviewSlot(bucket, key);
    } catch {
      throw new PortionProcessingError(
        'prior_result_recovery_failed',
        'service_unavailable',
        'storage',
        undefined,
        true,
      );
    }
    const winner = winnerSlot?.value;
    if (winner?.status === 'needs_review') return checkReady(winner);
    if (onContended === 'return_null') return null;
    throw new Error('processing_interrupted');
  };
  let stage: PortionProcessingError['stage'] = 'config';
  const controller = new AbortController();
  try {
    return await generate();
  } catch (error) {
    if (
      (error instanceof Error && error.message === 'another_angle_already_processed') ||
      (error instanceof PortionProcessingError &&
        (error.message === 'needs_review_write_failed' ||
          error.message === 'execution_lease_expired' ||
          error.message === 'prior_result_recovery_failed' ||
          error.message === 'submitted_transition_failed'))
    ) {
      // Never overwrite a completed preview or a reclaimable pre-call lease with terminal failed.
      throw error;
    }
    if (priorInterruptedRefs.length > 0) {
      const priorRecovered = await recoverPriorInterruptedResult(undefined, 'return_null');
      if (priorRecovered) return priorRecovered;
    }
    const failure = failureFor(error, stage, controller.signal.aborted);
    // Persist the reason so a reopened editor can show it; never replace a ready preview.
    // Preserve any prior interrupted attempt pointers so a late durable result remains recoverable.
    const failed: PrivatePreview = {
      status: 'failed',
      ...identity,
      ...(activeDispatchId ? { dispatch_id: activeDispatchId } : {}),
      ...serializePriorInterruptedFields(priorInterruptedRefs),
      ...(acceptedAt ? { accepted_at: acceptedAt } : {}),
      updated_at: new Date().toISOString(),
      failureReason: failure.reason,
      message: 'Processing failed; original photo retained.',
    };
    const serializedFailure = JSON.stringify(failed);
    let terminalWriteError: unknown = null;
    let persistedFailureEtag: string | undefined;
    for (let writeAttempt = 0; writeAttempt < 3; writeAttempt += 1) {
      try {
        const stored = await finish(serializedFailure);
        if (stored !== null) {
          persistedFailureEtag = etagOfPutResult(stored);
          terminalWriteError = null;
          break;
        }
        const current = await readPreviewSlot(bucket, key);
        if (!current || current.value.status !== 'processing') {
          terminalWriteError = null;
          break;
        }
        const sameExecution = Boolean(
          claimedProgress &&
            (!activeDispatchId || current.value.dispatch_id === activeDispatchId) &&
            current.value.execution_started_at === claimedProgress.execution_started_at &&
            current.value.execution_attempt === claimedProgress.execution_attempt,
        );
        if (!sameExecution) {
          if (activeDispatchId) return current.value;
          terminalWriteError = null;
          break;
        }
        if (current.value.phase === 'executing' || current.value.phase === 'submitted') {
          if (current.etag && current.etag !== claimEtag) {
            claimEtag = current.etag;
            claimedProgress = current.value;
          }
          terminalWriteError = new Error('terminal_write_etag_mismatch');
          continue;
        }
        terminalWriteError = null;
        break;
      } catch (writeError) {
        terminalWriteError = writeError;
      }
    }
    if (terminalWriteError) {
      throw new PortionProcessingError(
        'terminal_write_failed',
        failure.reason,
        'storage',
        failure.upstreamStatus,
        true,
        claimedProgress
          ? remainingExecutionLeaseSeconds(claimedProgress)
          : Math.ceil(PENDING_PORTION_TTL_MS / 1000),
      );
    }
    if (priorInterruptedRefs.length > 0 && persistedFailureEtag) {
      const postFailureRecovered = await recoverPriorInterruptedResult(
        persistedFailureEtag,
        'return_null',
      );
      if (postFailureRecovered) return postFailureRecovered;
    }
    throw failure;
  }

  async function generate(): Promise<PrivatePreview | PortionProgress> {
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
    const photo = await readProcessorInput(
      bucket,
      sourceKey,
      sourceSize,
      sourceHash,
      claimedProgress,
    );
    let reference: Uint8Array | undefined;
    if (composition?.reference_photo_id) {
      if (!composition.referenceHash || !composition.referenceKey || !composition.referenceSize)
        throw new Error('reference_unavailable');
      reference = await readProcessorInput(
        bucket,
        composition.referenceKey,
        composition.referenceSize,
        composition.referenceHash,
        claimedProgress,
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
    stage = 'storage';
    if (priorInterruptedRefs.length > 0) {
      let preSubmitPriorRecovered: PrivatePreview | null = null;
      let preSubmitRecoveryError: unknown = null;
      for (let lookupAttempt = 0; lookupAttempt < 3; lookupAttempt += 1) {
        try {
          preSubmitPriorRecovered = await recoverPriorInterruptedResult();
          preSubmitRecoveryError = null;
          break;
        } catch (lookupError) {
          if (
            lookupError instanceof PortionProcessingError &&
            lookupError.message === 'prior_result_recovery_failed'
          ) {
            preSubmitRecoveryError = lookupError;
            continue;
          }
          throw lookupError;
        }
      }
      if (preSubmitPriorRecovered) return preSubmitPriorRecovered;
      if (preSubmitRecoveryError) {
        // Still in reclaimable pre-call phase (executing, never submitted). If the
        // original queue window still has headroom, best-effort roll back to queued
        // for immediate redelivery; otherwise leave executing so redelivery reclaims
        // within EXECUTING_RECOVERY_WINDOW_MS without expiring on QUEUED_PORTION_TTL_MS.
        if (
          isQueuedExecution &&
          claimedProgress &&
          activeDispatchId &&
          Date.now() - Date.parse(claimedProgress.started_at) < QUEUED_PORTION_TTL_MS - 30_000
        ) {
          const reclaimable: PortionProgress = {
            status: 'processing',
            photo_sha256: claimedProgress.photo_sha256,
            dish_id: claimedProgress.dish_id,
            draft_revision_id: claimedProgress.draft_revision_id,
            started_at: claimedProgress.started_at,
            phase: 'queued',
            dispatch_id: activeDispatchId,
            ...(claimedProgress.execution_attempt !== undefined
              ? { execution_attempt: claimedProgress.execution_attempt }
              : {}),
            ...serializePriorInterruptedFields(priorInterruptedRefs),
          };
          let rolledBack: Awaited<ReturnType<Bucket['put']>> = null;
          for (let rollbackAttempt = 0; rollbackAttempt < 3; rollbackAttempt += 1) {
            try {
              rolledBack = await bucket.put(markerKey, JSON.stringify(reclaimable), {
                onlyIf: { etagMatches: claimEtag },
              });
              break;
            } catch {
              // Retry bounded rollback write; if it still fails, executing stays reclaimable.
            }
          }
          if (rolledBack === null) {
            try {
              const winner = (await readPreviewSlot(bucket, key))?.value;
              if (winner?.status === 'needs_review') {
                return checkReady(winner);
              }
              if (
                winner &&
                (winner.status === 'failed' ||
                  (winner.status === 'processing' && winner.dispatch_id !== activeDispatchId))
              ) {
                return winner;
              }
            } catch {
              // Fall through to retryable error below.
            }
          }
        }
        throw preSubmitRecoveryError;
      }
    }
    if (isQueuedExecution && claimedProgress) {
      const originalExecutingProgress = claimedProgress;
      const isSameExecutionRecord = (
        value: PrivatePreview | PortionProgress,
      ): value is PortionProgress =>
        value.status === 'processing' &&
        (!activeDispatchId || value.dispatch_id === activeDispatchId) &&
        value.execution_attempt === originalExecutingProgress.execution_attempt &&
        value.execution_started_at === originalExecutingProgress.execution_started_at;
      const finalizeExpiredUnrecoverableExecuting = async (): Promise<
        PrivatePreview | PortionProgress
      > => {
        const interrupted: PrivatePreview = {
          status: 'failed',
          ...identity,
          ...preservedInterruptedIdentity(originalExecutingProgress),
          ...(acceptedAt ? { accepted_at: acceptedAt } : {}),
          updated_at: new Date().toISOString(),
          failureReason: 'processing_interrupted',
          message: 'Processing failed; original photo retained.',
        };
        const serializedInterrupted = JSON.stringify(interrupted);
        for (let finalizeAttempt = 0; finalizeAttempt < 3; finalizeAttempt += 1) {
          let finalized: Awaited<ReturnType<Bucket['put']>> = null;
          let putThrew = false;
          try {
            finalized = await finish(serializedInterrupted);
          } catch {
            putThrew = true;
          }
          if (!putThrew && finalized !== null) return interrupted;
          let current: Awaited<ReturnType<typeof readPreviewSlot>> = null;
          try {
            current = await readPreviewSlot(bucket, key);
          } catch {
            continue;
          }
          if (current?.value.status === 'needs_review') return checkReady(current.value);
          if (current?.etag && isSameExecutionRecord(current.value)) {
            claimEtag = current.etag;
            claimedProgress = current.value;
            continue;
          }
          if (!putThrew) {
            return current?.value ?? interrupted;
          }
          if (current?.value.status === 'failed') return current.value;
          if (
            current?.value.status === 'processing' &&
            activeDispatchId &&
            current.value.dispatch_id !== activeDispatchId
          ) {
            return current.value;
          }
        }
        throw new PortionProcessingError(
          'execution_lease_expired',
          'service_unavailable',
          'storage',
          undefined,
          true,
        );
      };
      // Durably mark submission immediately before invoking the processor/paid angle
      // provider so slot ownership & lease freshness are atomically revalidated right
      // before the first fetch, and post-submission crashes never re-invoke paid work.
      let committedSubmitted = false;
      let hadThrownPut = false;
      const reconcileThrownSubmitted = async (): Promise<
        | { status: 'ready'; record: PrivatePreview }
        | { status: 'submitted' }
        | { status: 'not_submitted' }
      > => {
        for (let readAttempt = 0; readAttempt < 3; readAttempt += 1) {
          try {
            const current = await readPreviewSlot(bucket, key);
            if (current?.value.status === 'needs_review') {
              return { status: 'ready', record: checkReady(current.value) };
            }
            if (
              current?.etag &&
              isSameExecutionRecord(current.value) &&
              current.value.phase === 'submitted'
            ) {
              claimEtag = current.etag;
              claimedProgress = current.value;
              committedSubmitted = true;
              return { status: 'submitted' };
            }
            return { status: 'not_submitted' };
          } catch {
            // Retry transient reconciliation readback errors.
          }
        }
        return { status: 'not_submitted' };
      };
      const maxSubmittedCasAttempts = 3;
      for (let casAttempt = 0; casAttempt < maxSubmittedCasAttempts; casAttempt += 1) {
        if (!processingFresh(originalExecutingProgress)) {
          if (hadThrownPut) {
            const reconciled = await reconcileThrownSubmitted();
            if (reconciled.status === 'ready') return reconciled.record;
            if (reconciled.status === 'submitted') break;
          }
          if (executingRecoverable(originalExecutingProgress)) {
            throw new PortionProcessingError(
              'execution_lease_expired',
              'service_unavailable',
              'storage',
              undefined,
              true,
            );
          }
          return await finalizeExpiredUnrecoverableExecuting();
        }
        const submitted: PortionProgress = {
          ...originalExecutingProgress,
          phase: 'submitted',
          submitted_at: new Date().toISOString(),
        };
        const serializedSubmitted = JSON.stringify(submitted);
        let marked: Awaited<ReturnType<Bucket['put']>> | undefined;
        try {
          marked = await bucket.put(markerKey, serializedSubmitted, {
            onlyIf: { etagMatches: claimEtag },
          });
        } catch {
          hadThrownPut = true;
          let readbackSucceeded = false;
          let current: Awaited<ReturnType<typeof readPreviewSlot>> = null;
          for (let readAttempt = 0; readAttempt < 3; readAttempt += 1) {
            try {
              current = await readPreviewSlot(bucket, key);
              readbackSucceeded = true;
              break;
            } catch {
              // Retry transient reconciliation readback errors before retrying or failing.
            }
          }
          if (readbackSucceeded) {
            if (current?.value.status === 'needs_review') {
              return checkReady(current.value);
            }
            if (
              current?.etag &&
              isSameExecutionRecord(current.value) &&
              current.value.phase === 'submitted'
            ) {
              claimEtag = current.etag;
              claimedProgress = current.value;
              committedSubmitted = true;
              break;
            }
            if (
              current?.etag === claimEtag &&
              isSameExecutionRecord(current.value) &&
              current.value.phase === 'executing'
            ) {
              // PUT threw before committing: retry the CAS against the same execution and ETag.
              continue;
            }
            throw new Error('processing_interrupted');
          }
          // Readback could not confirm commit state; retrying conditional PUT with the
          // same ETag is safe (returns null if the earlier PUT already committed).
          continue;
        }
        if (marked === null) {
          if (hadThrownPut) {
            let readbackSucceeded = false;
            let current: Awaited<ReturnType<typeof readPreviewSlot>> = null;
            for (let readAttempt = 0; readAttempt < 3; readAttempt += 1) {
              try {
                current = await readPreviewSlot(bucket, key);
                readbackSucceeded = true;
                break;
              } catch {
                // Retry transient readback errors.
              }
            }
            if (readbackSucceeded) {
              if (current?.value.status === 'needs_review') {
                return checkReady(current.value);
              }
              if (
                current?.etag &&
                isSameExecutionRecord(current.value) &&
                current.value.phase === 'submitted'
              ) {
                claimEtag = current.etag;
                claimedProgress = current.value;
                committedSubmitted = true;
                break;
              }
              throw new Error('processing_interrupted');
            }
            throw new PortionProcessingError(
              'submitted_transition_failed',
              'service_unavailable',
              'storage',
              undefined,
              true,
              remainingExecutionLeaseSeconds(originalExecutingProgress),
            );
          }
          throw new Error('processing_interrupted');
        }
        const nextEtag = etagOfPutResult(marked);
        if (!nextEtag) {
          throw new PortionProcessingError('storage_unavailable', 'service_unavailable', 'storage');
        }
        claimEtag = nextEtag;
        claimedProgress = submitted;
        committedSubmitted = true;
        break;
      }
      if (!committedSubmitted && !processingFresh(originalExecutingProgress) && hadThrownPut) {
        const reconciled = await reconcileThrownSubmitted();
        if (reconciled.status === 'ready') return reconciled.record;
      }
      if (!committedSubmitted) {
        if (!processingFresh(originalExecutingProgress)) {
          if (executingRecoverable(originalExecutingProgress)) {
            throw new PortionProcessingError(
              'execution_lease_expired',
              'service_unavailable',
              'storage',
              undefined,
              true,
            );
          }
          return await finalizeExpiredUnrecoverableExecuting();
        }
        throw new PortionProcessingError(
          'submitted_transition_failed',
          'service_unavailable',
          'storage',
          undefined,
          true,
          remainingExecutionLeaseSeconds(originalExecutingProgress),
        );
      }
      // A previous worker can finish while the submitted write is in flight. Recover
      // that validated result before the first fetch, using the new marker ETag.
      let recoveryFailed = false;
      if (priorInterruptedRefs.length) {
        try {
          const recovered = await recoverPriorInterruptedResult();
          if (recovered) return recovered;
          const owner = await readPreviewSlot(bucket, key);
          if (owner?.value.status === 'needs_review') return checkReady(owner.value);
          if (owner?.etag !== claimEtag) recoveryFailed = true;
        } catch (error) {
          if (error instanceof Error && error.message === 'another_angle_already_processed')
            throw error;
          recoveryFailed = true;
        }
      }
      // Recheck the original executing lease and persisted submitted lease after the
      // submitted CAS or readback reconciliation, before invoking the processor. If the
      // awaited PUT crossed the executing deadline or left less than PROCESSOR_TIMEOUT_MS
      // of submitted lease, conditionally return the attempt to a reclaimable state
      // while no processor call has happened.
      const submittedLeaseInsufficient =
        !claimedProgress.submitted_at ||
        PENDING_PORTION_TTL_MS - (Date.now() - Date.parse(claimedProgress.submitted_at)) <
          PROCESSOR_TIMEOUT_MS;
      if (
        recoveryFailed ||
        !processingFresh(originalExecutingProgress) ||
        submittedLeaseInsufficient
      ) {
        const canRollbackToQueued = Boolean(
          activeDispatchId &&
            Date.now() - Date.parse(originalExecutingProgress.started_at) <
              QUEUED_PORTION_TTL_MS - 30_000,
        );
        const canRollbackToExecuting = executingRecoverable(originalExecutingProgress);
        if (!canRollbackToQueued && !canRollbackToExecuting) {
          return await finalizeExpiredUnrecoverableExecuting();
        }
        const { submitted_at: _clearedSubmittedAt, ...reclaimableExecuting } =
          originalExecutingProgress;
        const reclaimable: PortionProgress = canRollbackToQueued
          ? {
              status: 'processing',
              photo_sha256: originalExecutingProgress.photo_sha256,
              dish_id: originalExecutingProgress.dish_id,
              draft_revision_id: originalExecutingProgress.draft_revision_id,
              started_at: originalExecutingProgress.started_at,
              phase: 'queued',
              dispatch_id: activeDispatchId!,
              ...(originalExecutingProgress.execution_attempt !== undefined
                ? { execution_attempt: originalExecutingProgress.execution_attempt }
                : {}),
              ...serializePriorInterruptedFields(priorInterruptedRefs),
            }
          : reclaimableExecuting;
        const serializedReclaimable = JSON.stringify(reclaimable);
        let rolledBack: Awaited<ReturnType<Bucket['put']>> | undefined;
        let reconciledRollback = false;
        for (let rollbackAttempt = 0; rollbackAttempt < 3; rollbackAttempt += 1) {
          try {
            rolledBack = await bucket.put(markerKey, serializedReclaimable, {
              onlyIf: { etagMatches: claimEtag },
            });
            break;
          } catch {
            for (let readAttempt = 0; readAttempt < 3; readAttempt += 1) {
              try {
                const current = await readPreviewSlot(bucket, key);
                if (current?.value.status === 'needs_review') {
                  return checkReady(current.value);
                }
                if (
                  current?.value.status === 'processing' &&
                  current.value.phase === reclaimable.phase &&
                  (!activeDispatchId || current.value.dispatch_id === activeDispatchId) &&
                  current.value.execution_attempt === reclaimable.execution_attempt
                ) {
                  reconciledRollback = true;
                }
                break;
              } catch {
                // Retry transient rollback readback errors.
              }
            }
            if (reconciledRollback) break;
          }
        }
        if (!reconciledRollback && rolledBack === null) {
          try {
            const winner = (await readPreviewSlot(bucket, key))?.value;
            if (winner?.status === 'needs_review') {
              return checkReady(winner);
            }
            if (
              winner &&
              (winner.status === 'failed' ||
                (winner.status === 'processing' &&
                  activeDispatchId &&
                  winner.dispatch_id !== activeDispatchId))
            ) {
              return winner;
            }
          } catch {
            // Fall through to retryable execution_lease_expired below.
          }
        }
        const rollbackRetryDelaySeconds =
          !canRollbackToQueued && processingFresh(originalExecutingProgress)
            ? remainingExecutionLeaseSeconds(originalExecutingProgress)
            : undefined;
        throw new PortionProcessingError(
          recoveryFailed ? 'prior_result_recovery_failed' : 'execution_lease_expired',
          'service_unavailable',
          'storage',
          undefined,
          true,
          rollbackRetryDelaySeconds,
        );
      }
    } else if (priorInterruptedRefs.length > 0) {
      // Inline execution: revalidate slot ownership after prior-result recovery before calling processor.
      const current = await readPreviewSlot(bucket, key);
      if (current?.value.status === 'needs_review') return checkReady(current.value);
      if (current?.etag !== claimEtag) throw new Error('processing_interrupted');
    }
    stage = 'processor';
    // Container startup, bounded normalization (90s), segmentation (180s), and delivery.
    const timeout = setTimeout(() => controller.abort(), PROCESSOR_TIMEOUT_MS);
    let raw: unknown;
    try {
      const endpointUrl = new URL(`/v1/portion-uploads/${draftId}/${photoId}`, endpoint);
      for (let attempt = 0; ; attempt += 1) {
        if (attempt > 0) {
          // Another caller's disconnect-surviving write or in-flight run may have finished during backoff.
          const current = await readPreviewSlot(bucket, key);
          if (current?.value.status === 'needs_review') return checkReady(current.value);
          if (current?.etag !== claimEtag) throw new Error('processing_interrupted');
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
    if (portion) {
      validateCompositionPortion(portion, sourceHash, composition);
    }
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
    const scopedAssetPrefix =
      isQueuedExecution && claimedProgress ? attemptAssetPrefix(claimedProgress) : null;
    const isReadyResult = Boolean(foreground && portion);
    const record: PrivatePreview = {
      status: isReadyResult ? 'needs_review' : 'failed',
      photo_sha256: sourceHash,
      dish_id: draftId,
      draft_revision_id: photoId,
      ...(activeDispatchId ? { dispatch_id: activeDispatchId } : {}),
      ...(claimedProgress?.execution_attempt !== undefined
        ? { execution_attempt: claimedProgress.execution_attempt }
        : {}),
      ...(acceptedAt ? { accepted_at: acceptedAt } : {}),
      updated_at: new Date().toISOString(),
      ...(foreground && portion
        ? {
            ...(scopedAssetPrefix ? { asset_prefix: scopedAssetPrefix } : {}),
            foreground_sha256: hash(foreground),
            foreground_size: foreground.byteLength,
            portion,
          }
        : {
            ...serializePriorInterruptedFields(priorInterruptedRefs),
            failureReason: parsePortionFailureReason(result.reason),
            message: composition
              ? 'Perspective normalization or composition unavailable; original photo retained.'
              : 'Cutout unavailable; original photo retained.',
          }),
    };
    stage = 'storage';
    if (scopedAssetPrefix) {
      // Persist validated attempt assets under attempt-scoped immutable keys without
      // gating on record.json ownership so expiry winning before layer writes cannot
      // discard an already-validated processor result.
      for (const layer of privateLayers) {
        const path = `${key}/${scopedAssetPrefix}/${layer.filename}`;
        let stored: Awaited<ReturnType<Bucket['put']>> | undefined;
        let lastLayerError: unknown = null;
        for (let layerAttempt = 0; layerAttempt < 3; layerAttempt += 1) {
          try {
            stored = await bucket.put(path, layer.bytes.buffer as ArrayBuffer, {
              onlyIf: { etagDoesNotMatch: '*' },
              httpMetadata: {
                contentType: layer.filename.endsWith('.svg') ? 'image/svg+xml' : 'image/webp',
              },
            });
            lastLayerError = null;
            break;
          } catch (layerError) {
            lastLayerError = layerError;
          }
        }
        if (lastLayerError) {
          throw new PortionProcessingError(
            'needs_review_write_failed',
            'service_unavailable',
            'storage',
            undefined,
            true,
            claimedProgress
              ? remainingExecutionLeaseSeconds(claimedProgress)
              : Math.ceil(PENDING_PORTION_TTL_MS / 1000),
          );
        }
        if (stored === null) {
          let lastVerifyError: unknown = null;
          for (let verifyAttempt = 0; verifyAttempt < 3; verifyAttempt += 1) {
            try {
              await objectBytes(await bucket.get(path), layer.bytes.byteLength, hash(layer.bytes));
              lastVerifyError = null;
              break;
            } catch (verifyError) {
              if (verifyError instanceof Error && verifyError.message === 'source_corrupt') {
                throw verifyError;
              }
              lastVerifyError = verifyError;
            }
          }
          if (lastVerifyError) {
            throw new PortionProcessingError(
              'needs_review_write_failed',
              'service_unavailable',
              'storage',
              undefined,
              true,
              claimedProgress
                ? remainingExecutionLeaseSeconds(claimedProgress)
                : Math.ceil(PENDING_PORTION_TTL_MS / 1000),
            );
          }
        }
      }
    } else {
      for (const layer of privateLayers) {
        const path = `${key}/${layer.filename}`;
        const existing = await bucket.get(path);
        // Snapshot the target before checking ownership. A newer writer changing
        // either the claim or the target must win, even at the TTL boundary.
        if ((await readPreviewSlot(bucket, key))?.etag !== claimEtag)
          throw new Error('processing_interrupted');
        const stored = await bucket.put(path, layer.bytes.buffer as ArrayBuffer, {
          onlyIf: existing?.etag ? { etagMatches: existing.etag } : { etagDoesNotMatch: '*' },
          httpMetadata: {
            contentType: layer.filename.endsWith('.svg') ? 'image/svg+xml' : 'image/webp',
          },
        });
        if (stored === null) throw new Error('processing_interrupted');
      }
    }
    const serialized = JSON.stringify(record);
    if (new TextEncoder().encode(serialized).byteLength > 24_000) throw new Error('invalid_record');
    if (record.status === 'needs_review') {
      let durableResultPersisted = false;
      if (isQueuedExecution && claimedProgress) {
        const resultPath = durableResultKey(key, claimedProgress);
        if (resultPath) {
          for (let resultAttempt = 0; resultAttempt < 3; resultAttempt += 1) {
            try {
              await bucket.put(resultPath, serialized, {
                httpMetadata: { contentType: 'application/json' },
              });
              durableResultPersisted = true;
              break;
            } catch {
              // Bounded best-effort persistence before attempting record.json promotion.
            }
          }
        }
      }
      let needsReviewWriteError: unknown = null;
      for (let writeAttempt = 0; writeAttempt < 3; writeAttempt += 1) {
        try {
          const stored = await finish(serialized);
          if (stored !== null) return record;
          const current = await readPreviewSlot(bucket, key);
          if (current?.value.status === 'needs_review') {
            return checkReady(current.value);
          }
          if (!current || current.value.status !== 'processing') {
            throw new Error('processing_interrupted');
          }
          const sameExecution = Boolean(
            claimedProgress &&
              (!activeDispatchId || current.value.dispatch_id === activeDispatchId) &&
              current.value.execution_started_at === claimedProgress.execution_started_at &&
              current.value.execution_attempt === claimedProgress.execution_attempt,
          );
          if (!sameExecution) {
            throw new Error('processing_interrupted');
          }
          if (current.etag && current.etag !== claimEtag) {
            claimEtag = current.etag;
            claimedProgress = current.value;
            needsReviewWriteError = new Error('needs_review_etag_mismatch');
            continue;
          }
          throw new Error('processing_interrupted');
        } catch (writeError) {
          if (
            writeError instanceof Error &&
            (writeError.message === 'processing_interrupted' ||
              writeError.message === 'another_angle_already_processed')
          ) {
            throw writeError;
          }
          needsReviewWriteError = writeError;
          try {
            const current = await readPreviewSlot(bucket, key);
            if (current?.value.status === 'needs_review') {
              return checkReady(current.value);
            }
            if (current?.value.status === 'processing') {
              const sameExecution = Boolean(
                claimedProgress &&
                  (!activeDispatchId || current.value.dispatch_id === activeDispatchId) &&
                  current.value.execution_started_at === claimedProgress.execution_started_at &&
                  current.value.execution_attempt === claimedProgress.execution_attempt,
              );
              if (sameExecution && current.etag && current.etag !== claimEtag) {
                claimEtag = current.etag;
                claimedProgress = current.value;
              }
            }
          } catch {
            // Keep retrying with the last known ETag until attempts are exhausted.
          }
        }
      }
      if (needsReviewWriteError) {
        throw new PortionProcessingError(
          'needs_review_write_failed',
          'service_unavailable',
          'storage',
          undefined,
          true,
          durableResultPersisted
            ? 5
            : claimedProgress
              ? remainingExecutionLeaseSeconds(claimedProgress)
              : Math.ceil(PENDING_PORTION_TTL_MS / 1000),
        );
      }
    } else {
      if (priorInterruptedRefs.length > 0) {
        const priorRecovered = await recoverPriorInterruptedResult(undefined, 'return_null');
        if (priorRecovered) return priorRecovered;
      }
      const stored = await finish(serialized);
      if (stored === null) {
        throw new Error('processing_interrupted');
      }
      if (priorInterruptedRefs.length > 0) {
        const persistedEtag = etagOfPutResult(stored);
        if (persistedEtag) {
          const postWriteRecovered = await recoverPriorInterruptedResult(
            persistedEtag,
            'return_null',
          );
          if (postWriteRecovered) return postWriteRecovered;
        }
      }
    }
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
    await objectBytes(
      await bucket.get(layerStorageKey(key, record, filename)),
      layer.size_bytes,
      layer.sha256,
    );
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
      await bucket.get(layerStorageKey(key, record, name)),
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
