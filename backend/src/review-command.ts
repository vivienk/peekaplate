import { createHash, randomUUID } from 'node:crypto';
import type {
  CandidateReviewRecord,
  ExtractionReviewSessionResponse,
  ResolvedCandidateFields,
  ReviewCandidate,
  ReviewCandidateCommand,
  ReviewCandidateItemResponse,
  ReviewCandidateResult,
  ReviewEditableField,
  UpsertExtractionReviewSessionRequest,
} from '@peekaplate/contracts';
import {
  CandidateReviewRecordSchema,
  ExtractionReviewSessionResponseSchema,
  ResolvedCandidateFieldsSchema,
  ReviewCandidateItemResponseSchema,
  ReviewCandidateResultSchema,
} from '@peekaplate/contracts';
import type { Client } from 'pg';
import type { DishDraftRow } from './ingestion/repository';
import { reopenApprovedDraft, resolveApprovedAlternatePhoto } from './owner-menu';

export type CandidateReviewEvent = {
  id: string;
  tenantId: string;
  streamType: string;
  streamId: string;
  version: number;
  schemaVersion: number;
  eventType: string;
  payload: unknown;
  metadata: unknown;
  occurredAt?: string | Date;
};

export type ExtractionReviewSessionRow = {
  tenant_id: string;
  extraction_id: string;
  schema_version: number;
  pipeline_version: string;
  extraction_status: string;
  source_id: string;
  source_sha256: string;
  job_id: string | null;
  private_artifact_key: string | null;
  private_artifact_sha256: string | null;
  payload: unknown;
  created_by: string;
  created_at: string | Date;
};

export type CandidateReviewRow = {
  tenant_id: string;
  extraction_id: string;
  candidate_id: string;
  stream_id: string;
  version: number;
  revision_id: string;
  review_status: 'corrected' | 'rejected' | 'incomplete';
  corrected_fields: Record<string, unknown>;
  edited_fields: string[];
  incomplete_fields: string[];
  review_note: string | null;
  reviewed_by: string;
  reviewed_at: string | Date;
};
export function canonicalStringify(val: unknown): string {
  if (val === null || typeof val !== 'object') {
    return JSON.stringify(val);
  }
  if (Array.isArray(val)) {
    return `[${val.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(val as Record<string, unknown>).sort();
  const pairs = keys.map(
    (key) => `${JSON.stringify(key)}:${canonicalStringify((val as Record<string, unknown>)[key])}`,
  );
  return `{${pairs.join(',')}}`;
}

export class ReviewCommandError extends Error {
  constructor(
    readonly code:
      | 'forbidden'
      | 'not_found'
      | 'version_conflict'
      | 'command_conflict'
      | 'extraction_conflict'
      | 'invalid_candidate'
      | 'portion_calibration_mismatch'
      | 'alternate_photo_mismatch'
      | 'artifact_required'
      | 'artifact_not_found'
      | 'artifact_mismatch'
      | 'artifact_unavailable',
    readonly status: 400 | 403 | 404 | 409 | 503,
  ) {
    super(code);
    this.name = 'ReviewCommandError';
  }
}

export class ReplayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayError';
  }
}

export function candidateStreamId(
  venueId: string,
  extractionId: string,
  candidateId: string,
): string {
  const digest = createHash('sha256')
    .update(`candidate_review:${venueId}:${extractionId}:${candidateId}`)
    .digest('hex');
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    `5${digest.slice(13, 16)}`,
    `8${digest.slice(17, 20)}`,
    digest.slice(20, 32),
  ].join('-');
}

export function resolveEffectiveFields(
  candidate: ReviewCandidate,
  corrected: CandidateReviewRecord['corrected'],
): ResolvedCandidateFields {
  return ResolvedCandidateFieldsSchema.parse({
    ...(corrected.portion_calibration !== undefined
      ? { portion_calibration: corrected.portion_calibration }
      : {}),
    ...(corrected.serving_count !== undefined ? { serving_count: corrected.serving_count } : {}),
    name: corrected.name !== undefined ? corrected.name : candidate.original.name,
    description:
      corrected.description !== undefined ? corrected.description : candidate.original.description,
    category: corrected.category !== undefined ? corrected.category : candidate.original.category,
    subcategory:
      corrected.subcategory !== undefined ? corrected.subcategory : candidate.original.subcategory,
    category_page_number: candidate.original.category_page_number,
    price_text:
      corrected.price_text !== undefined ? corrected.price_text : candidate.original.price_text,
    price_amount:
      corrected.price_amount !== undefined
        ? corrected.price_amount
        : candidate.original.price_amount,
    price_currency:
      corrected.price_currency !== undefined
        ? corrected.price_currency
        : candidate.original.price_currency,
    ingredients:
      corrected.ingredients !== undefined ? corrected.ingredients : candidate.original.ingredients,
    ...(corrected.serving_size !== undefined ? { serving_size: corrected.serving_size } : {}),
    ...(corrected.allergens !== undefined ? { allergens: corrected.allergens } : {}),
    ...(corrected.dietary !== undefined ? { dietary: corrected.dietary } : {}),
    ...(corrected.photo_id !== undefined ? { photo_id: corrected.photo_id } : {}),
    ...(corrected.alternate_photo !== undefined
      ? { alternate_photo: corrected.alternate_photo }
      : {}),
  });
}

export function buildReviewSessionResponse(
  venueId: string,
  sessionRow: ExtractionReviewSessionRow,
  reviewRows: readonly CandidateReviewRow[],
): ExtractionReviewSessionResponse {
  const extractionResult = ReviewCandidateResultSchema.parse(sessionRow.payload);
  const reviewRowsByCandidateId = new Map(reviewRows.map((r) => [r.candidate_id, r]));

  const items: ReviewCandidateItemResponse[] = extractionResult.candidates.map((candidate) => {
    const row = reviewRowsByCandidateId.get(candidate.candidate_id);
    const reviewRecord: CandidateReviewRecord = row
      ? CandidateReviewRecordSchema.parse({
          extractionId: sessionRow.extraction_id,
          candidateId: candidate.candidate_id,
          revisionId: row.revision_id,
          version: row.version,
          reviewStatus: row.review_status,
          corrected: row.corrected_fields,
          editedFields: row.edited_fields,
          incompleteFields: row.incomplete_fields,
          reviewNote: row.review_note,
          reviewedBy: row.reviewed_by,
          reviewedAt:
            row.reviewed_at instanceof Date
              ? row.reviewed_at.toISOString()
              : new Date(row.reviewed_at).toISOString(),
          publishable: false,
        })
      : {
          extractionId: sessionRow.extraction_id,
          candidateId: candidate.candidate_id,
          revisionId: null,
          version: 0,
          reviewStatus: 'pending',
          corrected: {},
          editedFields: [],
          incompleteFields: [],
          reviewNote: null,
          reviewedBy: null,
          reviewedAt: null,
          publishable: false,
        };

    const effective = resolveEffectiveFields(candidate, reviewRecord.corrected);
    return {
      candidate,
      review: reviewRecord,
      effective,
    };
  });

  return ExtractionReviewSessionResponseSchema.parse({
    schemaVersion: 1,
    venueId,
    extractionResult,
    items,
    privateArtifactRef:
      sessionRow.private_artifact_key && sessionRow.private_artifact_sha256
        ? {
            schema_version: 1,
            key: sessionRow.private_artifact_key,
            sha256: sessionRow.private_artifact_sha256,
          }
        : null,
    published: false,
  });
}

function sessionReceipt(extractionId: string, payloadSha256: string) {
  return { schemaVersion: 1, extractionId, payloadSha256 };
}

async function readSessionWithReviews(
  client: Client,
  venueId: string,
  extractionId: string,
): Promise<{ session: ExtractionReviewSessionRow; reviews: CandidateReviewRow[] } | null> {
  const session = await client.query<ExtractionReviewSessionRow>(
    `SELECT tenant_id, extraction_id, schema_version, pipeline_version, extraction_status,
            source_id, source_sha256, job_id, private_artifact_key, private_artifact_sha256,
            payload, created_by, created_at
     FROM app_private.extraction_review_session
     WHERE tenant_id = $1 AND extraction_id = $2`,
    [venueId, extractionId],
  );
  if (!session.rows[0]) return null;
  const reviews = await client.query<CandidateReviewRow>(
    `SELECT tenant_id, extraction_id, candidate_id, stream_id, version, revision_id,
            review_status, corrected_fields, edited_fields, incomplete_fields,
            review_note, reviewed_by, reviewed_at
     FROM app_private.candidate_review_current
     WHERE tenant_id = $1 AND extraction_id = $2`,
    [venueId, extractionId],
  );
  return { session: session.rows[0], reviews: reviews.rows };
}

export async function upsertExtractionReviewSession(
  client: Client,
  actorId: string,
  venueId: string,
  input: UpsertExtractionReviewSessionRequest,
  options?: { jobReportKey: string; recoverDraftId?: string },
): Promise<ExtractionReviewSessionResponse> {
  let started = false;
  try {
    await client.query('BEGIN');
    started = true;
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query("SELECT set_config('app.actor_id', $1, true)", [actorId]);

    const membership = await client.query<{ permission: string }>(
      `SELECT permission
       FROM app_private.staff_membership
       WHERE tenant_id = $1 AND actor_id = $2
       FOR SHARE`,
      [venueId, actorId],
    );
    if (!['owner', 'editor'].includes(membership.rows[0]?.permission ?? '')) {
      throw new ReviewCommandError('forbidden', 403);
    }

    if (input.privateArtifactRef) {
      const expectedPrefix = `menu-ingestion/review-artifacts/${venueId}/`;
      if (!input.privateArtifactRef.key.startsWith(expectedPrefix)) {
        throw new ReviewCommandError('invalid_candidate', 400);
      }
    }

    await client.query("SELECT set_config('app.tenant_id', $1, true)", [venueId]);

    if (options) {
      // Only an explicit edit of a retained dish may reopen a cancelled partial result.
      // Restore reviewability in this transaction, without dispatching or rewriting drafts.
      if (options.recoverDraftId && input.extractionResult.status === 'incomplete') {
        await client.query(
          `UPDATE app_private.menu_ingestion_jobs AS j SET status='incomplete'
           WHERE j.tenant_id=$1 AND j.id=$2 AND j.status='cancelled'
             AND j.result_storage_key=$3 AND j.source_hash=$4
             AND EXISTS (SELECT 1 FROM app_private.dish_drafts d
               WHERE d.tenant_id=j.tenant_id AND d.job_id=j.id AND d.id=$5
                 AND NOT d.preview_only AND d.removed_at IS NULL
                 AND d.review_status NOT IN ('superseded','rejected')
                 AND COALESCE(d.candidate_id,d.draft_id)::text = ANY($6::text[]))`,
          [
            venueId,
            input.jobId,
            options.jobReportKey,
            input.extractionResult.source.sha256,
            options.recoverDraftId,
            input.extractionResult.candidates.map((c) => c.candidate_id),
          ],
        );
      }
      const current = await client.query(
        `SELECT id FROM app_private.menu_ingestion_jobs WHERE tenant_id=$1 AND id=$2
         AND status IN ('complete','incomplete') AND result_storage_key=$3 AND source_hash=$4 FOR UPDATE`,
        [venueId, input.jobId, options.jobReportKey, input.extractionResult.source.sha256],
      );
      if (current.rowCount !== 1) throw new ReviewCommandError('extraction_conflict', 409);
    }
    const commit = async () => {
      if (options)
        await client.query(
          `UPDATE app_private.menu_ingestion_jobs SET active_review_extraction_id=$3,
           review_result_storage_key=$4 WHERE tenant_id=$1 AND id=$2`,
          [venueId, input.jobId, input.extractionResult.extraction_id, options.jobReportKey],
        );
      await client.query('COMMIT');
      started = false;
    };

    const inputPayloadString = JSON.stringify(input.extractionResult);
    const inputPayloadHash = createHash('sha256')
      .update(canonicalStringify(input.extractionResult))
      .digest('hex');

    // The payload hash is part of the command identity: reusing a commandId with a different
    // extraction must conflict instead of replaying the first payload's receipt.
    const commandHash = createHash('sha256')
      .update(
        JSON.stringify({
          commandType: 'extraction.review_session.register',
          extractionId: input.extractionResult.extraction_id,
          commandId: input.commandId,
          jobId: input.jobId ?? null,
          privateArtifactRef: input.privateArtifactRef ?? null,
          payloadSha256: inputPayloadHash,
        }),
      )
      .digest('hex');

    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `command:${venueId}:${actorId}:${input.commandId}`,
    ]);

    const existingCommand = await client.query<{ request_hash: string; result: unknown }>(
      `SELECT request_hash, result
       FROM app_private.es_command
       WHERE tenant_id = $1 AND actor_id = $2 AND idempotency_key = $3`,
      [venueId, actorId, input.commandId],
    );
    if (existingCommand.rows[0]) {
      if (existingCommand.rows[0].request_hash !== commandHash) {
        throw new ReviewCommandError('command_conflict', 409);
      }
      // Receipts hold a compact reference; the stored append-only session is the payload of record.
      const replayed = await readSessionWithReviews(
        client,
        venueId,
        input.extractionResult.extraction_id,
      );
      if (!replayed) throw new ReviewCommandError('not_found', 404);
      await commit();
      return buildReviewSessionResponse(venueId, replayed.session, replayed.reviews);
    }

    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `review-session:${venueId}:${input.extractionResult.extraction_id}`,
    ]);

    const existingSession = await client.query<ExtractionReviewSessionRow>(
      `SELECT tenant_id, extraction_id, schema_version, pipeline_version, extraction_status,
              source_id, source_sha256, job_id, private_artifact_key, private_artifact_sha256,
              payload, created_by, created_at
       FROM app_private.extraction_review_session
       WHERE tenant_id = $1 AND extraction_id = $2`,
      [venueId, input.extractionResult.extraction_id],
    );

    if (existingSession.rows[0]) {
      const existingRow = existingSession.rows[0];
      const existingPayloadHash = createHash('sha256')
        .update(canonicalStringify(existingRow.payload))
        .digest('hex');
      if (existingPayloadHash !== inputPayloadHash) {
        throw new ReviewCommandError('extraction_conflict', 409);
      }

      const reviewRows = await client.query<CandidateReviewRow>(
        `SELECT tenant_id, extraction_id, candidate_id, stream_id, version, revision_id,
                review_status, corrected_fields, edited_fields, incomplete_fields,
                review_note, reviewed_by, reviewed_at
         FROM app_private.candidate_review_current
         WHERE tenant_id = $1 AND extraction_id = $2`,
        [venueId, input.extractionResult.extraction_id],
      );

      const response = buildReviewSessionResponse(venueId, existingRow, reviewRows.rows);

      await client.query(
        `INSERT INTO app_private.es_command
          (id, tenant_id, actor_id, command_type, idempotency_key, payload, request_hash, result)
         VALUES ($1, $2, $3, 'extraction.review_session.register', $4, $5::jsonb, $6, $7::jsonb)`,
        [
          randomUUID(),
          venueId,
          actorId,
          input.commandId,
          JSON.stringify({
            extractionId: input.extractionResult.extraction_id,
            jobId: input.jobId ?? null,
          }),
          commandHash,
          JSON.stringify(sessionReceipt(input.extractionResult.extraction_id, inputPayloadHash)),
        ],
      );

      await commit();
      return response;
    }

    const sessionInsert = await client.query<ExtractionReviewSessionRow>(
      `INSERT INTO app_private.extraction_review_session
        (tenant_id, extraction_id, schema_version, pipeline_version, extraction_status,
         source_id, source_sha256, job_id, private_artifact_key, private_artifact_sha256,
         payload, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12)
       RETURNING tenant_id, extraction_id, schema_version, pipeline_version, extraction_status,
                 source_id, source_sha256, job_id, private_artifact_key, private_artifact_sha256,
                 payload, created_by, created_at`,
      [
        venueId,
        input.extractionResult.extraction_id,
        input.extractionResult.schema_version,
        input.extractionResult.pipeline_version,
        input.extractionResult.status,
        input.extractionResult.source.source_id,
        input.extractionResult.source.sha256,
        input.jobId ?? null,
        input.privateArtifactRef?.key ?? null,
        input.privateArtifactRef?.sha256 ?? null,
        inputPayloadString,
        actorId,
      ],
    );

    const createdRow = sessionInsert.rows[0];
    if (!createdRow) {
      throw new Error('Failed to create review session');
    }
    const response = buildReviewSessionResponse(venueId, createdRow, []);

    await client.query(
      `INSERT INTO app_private.es_command
        (id, tenant_id, actor_id, command_type, idempotency_key, payload, request_hash, result)
       VALUES ($1, $2, $3, 'extraction.review_session.register', $4, $5::jsonb, $6, $7::jsonb)`,
      [
        randomUUID(),
        venueId,
        actorId,
        input.commandId,
        JSON.stringify({
          extractionId: input.extractionResult.extraction_id,
          jobId: input.jobId ?? null,
        }),
        commandHash,
        JSON.stringify(sessionReceipt(input.extractionResult.extraction_id, inputPayloadHash)),
      ],
    );

    await commit();
    return response;
  } catch (error) {
    if (started) await client.query('ROLLBACK');
    throw error;
  }
}

export async function getExtractionReviewSession(
  client: Client,
  actorId: string,
  venueId: string,
  extractionId: string,
): Promise<ExtractionReviewSessionResponse> {
  let started = false;
  try {
    await client.query('BEGIN');
    started = true;
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query("SELECT set_config('app.actor_id', $1, true)", [actorId]);

    const membership = await client.query<{ permission: string }>(
      `SELECT permission
       FROM app_private.staff_membership
       WHERE tenant_id = $1 AND actor_id = $2
       FOR SHARE`,
      [venueId, actorId],
    );
    if (!['owner', 'editor'].includes(membership.rows[0]?.permission ?? '')) {
      throw new ReviewCommandError('forbidden', 403);
    }

    await client.query("SELECT set_config('app.tenant_id', $1, true)", [venueId]);

    const sessionResult = await client.query<ExtractionReviewSessionRow>(
      `SELECT tenant_id, extraction_id, schema_version, pipeline_version, extraction_status,
              source_id, source_sha256, job_id, private_artifact_key, private_artifact_sha256,
              payload, created_by, created_at
       FROM app_private.extraction_review_session
       WHERE tenant_id = $1 AND extraction_id = $2`,
      [venueId, extractionId],
    );
    if (!sessionResult.rows[0]) {
      throw new ReviewCommandError('not_found', 404);
    }

    const reviewRows = await client.query<CandidateReviewRow>(
      `SELECT tenant_id, extraction_id, candidate_id, stream_id, version, revision_id,
              review_status, corrected_fields, edited_fields, incomplete_fields,
              review_note, reviewed_by, reviewed_at
       FROM app_private.candidate_review_current
       WHERE tenant_id = $1 AND extraction_id = $2`,
      [venueId, extractionId],
    );

    await client.query('COMMIT');
    started = false;
    return buildReviewSessionResponse(venueId, sessionResult.rows[0], reviewRows.rows);
  } catch (error) {
    if (started) await client.query('ROLLBACK');
    throw error;
  }
}

export async function saveCandidateReviewCommand(
  client: Client,
  actorId: string,
  venueId: string,
  extractionId: string,
  candidateId: string,
  input: ReviewCandidateCommand,
): Promise<ReviewCandidateItemResponse> {
  // One request cannot both correct a field and mark it incomplete; reject before any write.
  if (input.incompleteFields?.some((field) => input.corrected?.[field] !== undefined)) {
    throw new ReviewCommandError('invalid_candidate', 400);
  }
  let started = false;
  try {
    await client.query('BEGIN');
    started = true;
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query("SELECT set_config('app.actor_id', $1, true)", [actorId]);

    const membership = await client.query<{ permission: string }>(
      `SELECT permission
       FROM app_private.staff_membership
       WHERE tenant_id = $1 AND actor_id = $2
       FOR SHARE`,
      [venueId, actorId],
    );
    if (!['owner', 'editor'].includes(membership.rows[0]?.permission ?? '')) {
      throw new ReviewCommandError('forbidden', 403);
    }

    await client.query("SELECT set_config('app.tenant_id', $1, true)", [venueId]);

    // Execution distinguishes an omitted optional field (keep the previous value) from an explicit
    // value, including `reviewNote: null` (clear it). The command identity must too, otherwise a
    // reused commandId with different field presence would replay the wrong receipt.
    const field = (value: unknown) =>
      value === undefined ? { present: false } : { present: true, value };
    const commandHash = createHash('sha256')
      .update(
        canonicalStringify({
          commandType: 'candidate.review.save',
          extractionId,
          candidateId,
          expectedVersion: input.expectedVersion,
          action: input.action,
          corrected: field(input.corrected),
          incompleteFields: field(input.incompleteFields),
          reviewNote: field(input.reviewNote),
        }),
      )
      .digest('hex');

    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `command:${venueId}:${actorId}:${input.commandId}`,
    ]);

    const existingCommand = await client.query<{ request_hash: string; result: unknown }>(
      `SELECT request_hash, result
       FROM app_private.es_command
       WHERE tenant_id = $1 AND actor_id = $2 AND idempotency_key = $3`,
      [venueId, actorId, input.commandId],
    );
    if (existingCommand.rows[0]) {
      if (existingCommand.rows[0].request_hash !== commandHash) {
        throw new ReviewCommandError('command_conflict', 409);
      }
      await client.query('COMMIT');
      started = false;
      return ReviewCandidateItemResponseSchema.parse(existingCommand.rows[0].result);
    }

    const sessionResult = await client.query<ExtractionReviewSessionRow>(
      `SELECT tenant_id, extraction_id, schema_version, pipeline_version, extraction_status,
              source_id, source_sha256, job_id, private_artifact_key, private_artifact_sha256,
              payload, created_by, created_at
       FROM app_private.extraction_review_session
       WHERE tenant_id = $1 AND extraction_id = $2`,
      [venueId, extractionId],
    );
    if (!sessionResult.rows[0]) {
      throw new ReviewCommandError('not_found', 404);
    }

    const extractionResult = ReviewCandidateResultSchema.parse(sessionResult.rows[0].payload);
    const candidate = extractionResult.candidates.find((c) => c.candidate_id === candidateId);
    if (!candidate) {
      throw new ReviewCommandError('not_found', 404);
    }

    // Match approval's draft-before-review lock order; removed work cannot be edited by a stale tab.
    const linkedDrafts = sessionResult.rows[0].job_id
      ? (
          await client.query<{
            id: string;
            removed_at: string | null;
            review_status: DishDraftRow['review_status'];
          }>(
            `SELECT id,removed_at,review_status FROM app_private.dish_drafts WHERE tenant_id=$1 AND job_id=$2 AND COALESCE(candidate_id,draft_id)=$3 ORDER BY id FOR UPDATE`,
            [venueId, sessionResult.rows[0].job_id, candidateId],
          )
        ).rows
      : [];
    if (linkedDrafts.some((draft) => draft.removed_at))
      throw new ReviewCommandError('version_conflict', 409);
    // Back/Edit after Part A preparation: correcting an approved dish reopens its draft (see
    // reopenApprovedDraft); the canonical dish keeps its ID for the next preparation.
    for (const draft of linkedDrafts) await reopenApprovedDraft(client, venueId, draft);
    if (input.corrected?.photo_id) {
      const photo = await client.query(
        `SELECT p.id FROM app_private.dish_draft_photo p JOIN app_private.dish_drafts d
         ON d.tenant_id=p.tenant_id AND d.id=p.draft_id
         WHERE p.tenant_id=$1 AND p.id=$2 AND d.job_id=$3
           AND COALESCE(d.candidate_id,d.draft_id)=$4 AND d.review_status='pending' AND d.removed_at IS NULL`,
        [venueId, input.corrected.photo_id, sessionResult.rows[0].job_id, candidateId],
      );
      if (photo.rowCount !== 1) throw new ReviewCommandError('not_found', 404);
    }

    if (extractionResult.schema_version === 1 && input.corrected) {
      if (input.corrected.subcategory !== undefined || input.corrected.price_text !== undefined) {
        throw new ReviewCommandError('invalid_candidate', 400);
      }
    }

    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `candidate-review:${venueId}:${extractionId}:${candidateId}`,
    ]);

    const currentResult = await client.query<CandidateReviewRow>(
      `SELECT tenant_id, extraction_id, candidate_id, stream_id, version, revision_id,
              review_status, corrected_fields, edited_fields, incomplete_fields,
              review_note, reviewed_by, reviewed_at
       FROM app_private.candidate_review_current
       WHERE tenant_id = $1 AND extraction_id = $2 AND candidate_id = $3`,
      [venueId, extractionId, candidateId],
    );

    const currentRow = currentResult.rows[0];
    const currentVersion = currentRow?.version ?? 0;
    if (input.expectedVersion !== currentVersion) {
      throw new ReviewCommandError('version_conflict', 409);
    }

    const version = currentVersion + 1;
    const revisionId = randomUUID();
    const eventId = randomUUID();
    const streamId = candidateStreamId(venueId, extractionId, candidateId);

    let reviewStatus: 'corrected' | 'rejected' | 'incomplete';
    let correctedFields: Record<string, unknown> = {};
    let editedFields: ReviewEditableField[] = [];
    let incompleteFields: ReviewEditableField[] = [];
    const reviewNote =
      input.reviewNote !== undefined ? input.reviewNote : (currentRow?.review_note ?? null);

    if (input.action === 'reject') {
      reviewStatus = 'rejected';
      correctedFields = {};
      editedFields = [];
      incompleteFields = [];
    } else {
      const priorCorrected =
        currentRow?.review_status === 'corrected' || currentRow?.review_status === 'incomplete'
          ? (currentRow.corrected_fields ?? {})
          : {};
      const priorIncomplete = (currentRow?.incomplete_fields ?? []) as ReviewEditableField[];
      if (input.action === 'correct') {
        reviewStatus = 'corrected';
        incompleteFields =
          input.incompleteFields ?? priorIncomplete.filter((f) => !(f in (input.corrected ?? {})));
      } else {
        reviewStatus = 'incomplete';
        incompleteFields = input.incompleteFields ?? [];
      }
      // A field is either an active correction or incomplete, never both: marking a previously
      // corrected field incomplete withdraws its correction, and editedFields always follows the
      // final corrections rather than the previous row.
      correctedFields = Object.fromEntries(
        Object.entries({ ...priorCorrected, ...input.corrected }).filter(
          ([key, value]) =>
            value !== undefined && !incompleteFields.includes(key as ReviewEditableField),
        ),
      );
      if (
        input.corrected?.alternate_photo === undefined &&
        correctedFields.alternate_photo != null &&
        correctedFields.photo_id !== priorCorrected.photo_id
      ) {
        correctedFields.alternate_photo = null;
      }
      if (
        input.corrected?.portion_calibration === undefined &&
        priorCorrected.portion_calibration != null &&
        !incompleteFields.includes('portion_calibration') &&
        (correctedFields.photo_id !== priorCorrected.photo_id ||
          (correctedFields.serving_count ?? null) !== (priorCorrected.serving_count ?? null) ||
          correctedFields.serving_size !== priorCorrected.serving_size)
      ) {
        // Measurements may survive unrelated edits, never a changed photo or people count.
        // A changed legacy serving label also conservatively requires renewed confirmation.
        correctedFields.portion_calibration = null;
      }
      if (
        correctedFields.serving_count === undefined &&
        !incompleteFields.includes('serving_count') &&
        ((priorCorrected.serving_count === undefined &&
          priorCorrected.portion_calibration != null &&
          correctedFields.portion_calibration == null) ||
          priorIncomplete.includes('serving_count'))
      ) {
        // Preserve unknown count provenance when its calibration or incomplete marker disappears.
        // An active incomplete field already carries that intent and cannot also be corrected.
        correctedFields.serving_count = null;
      }
      editedFields = (Object.keys(correctedFields) as ReviewEditableField[]).sort();
    }

    const reviewedAt = new Date().toISOString();

    const reviewRecord: CandidateReviewRecord = CandidateReviewRecordSchema.parse({
      extractionId,
      candidateId,
      revisionId,
      version,
      reviewStatus,
      corrected: correctedFields,
      editedFields,
      incompleteFields,
      reviewNote,
      reviewedBy: actorId,
      reviewedAt,
      publishable: false,
    });

    const alternate = reviewRecord.corrected.alternate_photo;
    if (alternate) {
      const linkedDraft = linkedDrafts.length === 1 ? linkedDrafts[0] : undefined;
      if (
        !linkedDraft ||
        !(await resolveApprovedAlternatePhoto(
          client,
          venueId,
          linkedDraft.id,
          reviewRecord.corrected.photo_id,
          alternate,
          'draft',
        ))
      ) {
        throw new ReviewCommandError('alternate_photo_mismatch', 409);
      }
    }
    const measured = reviewRecord.corrected.portion_calibration;
    if (measured) {
      const selectedPhoto = reviewRecord.corrected.photo_id;
      if (!selectedPhoto || !sessionResult.rows[0].job_id)
        throw new ReviewCommandError('portion_calibration_mismatch', 409);
      const photo = await client.query<{ source_hash: string }>(
        `SELECT p.source_hash FROM app_private.dish_draft_photo p JOIN app_private.dish_drafts d
         ON d.tenant_id=p.tenant_id AND d.id=p.draft_id
         WHERE p.tenant_id=$1 AND p.id=$2 AND d.job_id=$3
           AND COALESCE(d.candidate_id,d.draft_id)=$4 AND d.review_status='pending' AND d.removed_at IS NULL`,
        [venueId, selectedPhoto, sessionResult.rows[0].job_id, candidateId],
      );
      if (photo.rowCount !== 1 || photo.rows[0]?.source_hash !== measured.source_sha256)
        throw new ReviewCommandError('portion_calibration_mismatch', 409);
    }

    const effective = resolveEffectiveFields(candidate, reviewRecord.corrected);
    const itemResponse: ReviewCandidateItemResponse = {
      candidate,
      review: reviewRecord,
      effective,
    };

    const eventPayload = JSON.stringify({
      ...reviewRecord,
      commandId: input.commandId,
    });

    await client.query(
      `INSERT INTO app_private.es_event
        (id, tenant_id, stream_type, stream_id, version, schema_version, event_type, payload, metadata)
       VALUES ($1, $2, 'candidate_review', $3, $4, 1, 'candidate.review.saved', $5::jsonb, $6::jsonb)`,
      [
        eventId,
        venueId,
        streamId,
        version,
        eventPayload,
        JSON.stringify({ actorId, extractionId, candidateId }),
      ],
    );

    if (currentRow) {
      await client.query(
        `UPDATE app_private.candidate_review_current
         SET version = $4, revision_id = $5, review_status = $6, corrected_fields = $7::jsonb,
             edited_fields = $8, incomplete_fields = $9, review_note = $10,
             reviewed_by = $11, reviewed_at = $12
         WHERE tenant_id = $1 AND extraction_id = $2 AND candidate_id = $3`,
        [
          venueId,
          extractionId,
          candidateId,
          version,
          revisionId,
          reviewStatus,
          JSON.stringify(correctedFields),
          editedFields,
          incompleteFields,
          reviewNote,
          actorId,
          reviewedAt,
        ],
      );
    } else {
      await client.query(
        `INSERT INTO app_private.candidate_review_current
          (tenant_id, extraction_id, candidate_id, stream_id, version, revision_id,
           review_status, corrected_fields, edited_fields, incomplete_fields, review_note,
           reviewed_by, reviewed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13)`,
        [
          venueId,
          extractionId,
          candidateId,
          streamId,
          version,
          revisionId,
          reviewStatus,
          JSON.stringify(correctedFields),
          editedFields,
          incompleteFields,
          reviewNote,
          actorId,
          reviewedAt,
        ],
      );
    }

    for (const draft of linkedDrafts.filter((draft) => draft.review_status === 'pending')) {
      await client.query(
        `UPDATE app_private.dish_drafts SET draft_version=draft_version+1,verification_status='not_verified',updated_at=now() WHERE tenant_id=$1 AND id=$2`,
        [venueId, draft.id],
      );
    }

    await client.query(
      `INSERT INTO app_private.es_command
        (id, tenant_id, actor_id, command_type, idempotency_key, payload, request_hash, result)
       VALUES ($1, $2, $3, 'candidate.review.save', $4, $5::jsonb, $6, $7::jsonb)`,
      [
        randomUUID(),
        venueId,
        actorId,
        input.commandId,
        JSON.stringify({
          extractionId,
          candidateId,
          expectedVersion: input.expectedVersion,
          action: input.action,
        }),
        commandHash,
        JSON.stringify(itemResponse),
      ],
    );

    await client.query(
      `INSERT INTO app_private.outbox (id, tenant_id, event_id, topic, payload)
       VALUES ($1, $2, $3, 'candidate.review.saved', $4::jsonb)`,
      [
        randomUUID(),
        venueId,
        eventId,
        JSON.stringify({ eventId, extractionId, candidateId, revisionId, version }),
      ],
    );

    await client.query('COMMIT');
    started = false;
    return itemResponse;
  } catch (error) {
    if (started) await client.query('ROLLBACK');
    throw error;
  }
}

export function replayCandidateReview(
  events: readonly CandidateReviewEvent[],
): CandidateReviewRecord | null {
  if (events.length === 0) return null;
  const first = events[0];
  if (!first || first.streamType !== 'candidate_review') {
    throw new ReplayError('mixed stream replay');
  }

  let record: CandidateReviewRecord | null = null;
  for (const event of events) {
    if (
      event.tenantId !== first.tenantId ||
      event.streamType !== 'candidate_review' ||
      event.streamId !== first.streamId ||
      event.version !== (record?.version ?? 0) + 1
    ) {
      throw new ReplayError('candidate review stream is not contiguous');
    }
    if (event.schemaVersion !== 1 || event.eventType !== 'candidate.review.saved') {
      throw new ReplayError('unsupported candidate review event');
    }
    if (!event.payload || typeof event.payload !== 'object') {
      throw new ReplayError('candidate review event payload is invalid');
    }
    const payload = event.payload as Record<string, unknown>;
    const parsed = CandidateReviewRecordSchema.safeParse({
      extractionId: payload.extractionId,
      candidateId: payload.candidateId,
      revisionId: payload.revisionId,
      version: payload.version,
      reviewStatus: payload.reviewStatus,
      corrected: payload.corrected ?? {},
      editedFields: payload.editedFields ?? [],
      incompleteFields: payload.incompleteFields ?? [],
      reviewNote: payload.reviewNote ?? null,
      reviewedBy:
        (event.metadata as { actorId?: string } | undefined)?.actorId ?? payload.reviewedBy ?? null,
      reviewedAt:
        payload.reviewedAt ??
        (event.occurredAt instanceof Date
          ? event.occurredAt.toISOString()
          : event.occurredAt
            ? new Date(event.occurredAt).toISOString()
            : undefined),
      publishable: false,
    });
    if (!parsed.success || parsed.data.version !== event.version) {
      throw new ReplayError('candidate review event payload does not match its stream');
    }
    record = parsed.data;
  }
  return record;
}
