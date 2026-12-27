import type { StructuredDishDraft } from '@peekaplate/contracts';
import {
  placeholderLabels,
  queueArtworkGeneration,
  recordArtworkPlaceholders,
} from '../ingredient-artwork-placeholders';

export type DatabaseClient = {
  query<R = Record<string, unknown>>(
    text: string,
    values?: unknown[] | undefined,
  ): Promise<{ rows: R[]; rowCount: number | null }>;
};

export class IngestionError extends Error {
  constructor(
    public readonly code: string,
    public readonly status = 400,
    message?: string | undefined,
    public readonly retryDelaySeconds?: number | undefined,
  ) {
    super(message ?? code);
    this.name = 'IngestionError';
  }
}

export type MenuIngestionJobRow = {
  id: string;
  tenant_id: string;
  source_type: 'url' | 'pdf' | 'photo' | 'text';
  source_url: string | null;
  source_hash: string | null;
  source_storage_key: string | null;
  result_storage_key: string | null;
  idempotency_key: string;
  status: 'queued' | 'running' | 'complete' | 'incomplete' | 'failed' | 'cancelled';
  attempt_count: number;
  max_attempts: number;
  claim_token: string | null;
  lease_generation: string;
  locked_at: string | null;
  locked_by: string | null;
  error_code: string | null;
  error_details: string | null;
  draft_count: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  upload_group_id?: string | null;
  upload_index?: number | null;
  source_uploaded?: boolean;
  source_provenance?: unknown;
};

export type DishDraftRow = {
  removed_at?: string | null;
  removal_version?: number;
  id: string;
  tenant_id: string;
  job_id: string | null;
  draft_id: string;
  candidate_id?: string | null;
  draft_index: number;
  name: string | null;
  description: string | null;
  category: string | null;
  subcategory?: string | null;
  category_page_number?: number | null;
  price_text?: string | null;
  price_amount: string | null;
  price_currency: string | null;
  ingredients: unknown[] | null;
  source_id: string | null;
  source_text: string | null;
  image_id: string | null;
  evidence: Record<string, unknown>;
  review_warnings: string[];
  extraction_status: 'needs_review';
  review_status: 'pending' | 'accepted' | 'rejected' | 'edited' | 'superseded';
  reviewed_by: string | null;
  reviewed_at: string | null;
  published_dish_id: string | null;
  created_at: string;
  updated_at: string;
  origin?: 'extracted' | 'manual';
  draft_version?: number;
  manual_fields?: unknown;
  verification_status?: 'not_verified' | 'verified';
  /** Saved review corrections to the display fields; null when none. Set by listDishDrafts. */
  review_corrections?: DishDraftDisplayCorrections | null;
};

export type DishDraftDisplayCorrections = {
  name?: string | null;
  category?: string | null;
  price_amount?: string | null;
  price_currency?: string | null;
};

export const DEFAULT_LEASE_TIMEOUT_MINUTES = 15;

/**
 * Creates or retrieves an idempotent menu ingestion job.
 */
export async function createIngestionJob(
  client: DatabaseClient,
  params: {
    id?: string | undefined;
    tenantId: string;
    sourceType: 'url' | 'pdf' | 'photo' | 'text';
    sourceUrl?: string | null | undefined;
    sourceHash?: string | null | undefined;
    sourceStorageKey?: string | null | undefined;
    idempotencyKey: string;
    maxAttempts?: number | undefined;
  },
  options?: { inTransaction?: boolean },
): Promise<MenuIngestionJobRow> {
  const inTx = options?.inTransaction === true;
  if (!inTx) {
    await client.query('BEGIN;');
  }
  try {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query("SELECT set_config('app.tenant_id', $1, true);", [params.tenantId]);

    const id = params.id ?? crypto.randomUUID();
    const maxAttempts = params.maxAttempts ?? 3;

    const result = await client.query<MenuIngestionJobRow>(
      `INSERT INTO app_private.menu_ingestion_jobs (
        id, tenant_id, source_type, source_url, source_hash, source_storage_key, idempotency_key, max_attempts
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (tenant_id, idempotency_key) DO UPDATE
        SET id = app_private.menu_ingestion_jobs.id
      RETURNING *;`,
      [
        id,
        params.tenantId,
        params.sourceType,
        params.sourceUrl ?? null,
        params.sourceHash ?? null,
        params.sourceStorageKey ?? null,
        params.idempotencyKey,
        maxAttempts,
      ],
    );

    const row = result.rows[0];
    if (!row) throw new IngestionError('job_creation_failed', 500);

    // If a row was returned via ON CONFLICT DO UPDATE, verify source fields are identical
    const sourceUrl = params.sourceUrl ?? null;
    const sourceHash = params.sourceHash ?? null;
    const sourceStorageKey = params.sourceStorageKey ?? null;

    const rowSourceUrl = row.source_url ?? null;
    const rowSourceHash = row.source_hash ?? null;
    const rowSourceStorageKey = row.source_storage_key ?? null;

    const isDefaultCanonicalKey = (key: string | null, tenant: string, jobId: string) =>
      key === `menu-ingestion/sources/${tenant}/${jobId}/source`;

    const keysConflict =
      sourceStorageKey !== rowSourceStorageKey &&
      !(
        isDefaultCanonicalKey(sourceStorageKey, params.tenantId, id) &&
        isDefaultCanonicalKey(rowSourceStorageKey, row.tenant_id, row.id)
      );

    if (
      row.source_type !== params.sourceType ||
      sourceHash !== rowSourceHash ||
      sourceUrl !== rowSourceUrl ||
      keysConflict
    ) {
      throw new IngestionError(
        'idempotency_conflict',
        409,
        `Idempotency key "${params.idempotencyKey}" already exists for tenant "${params.tenantId}" with differing source parameters`,
      );
    }

    if (!inTx) {
      await client.query('COMMIT;');
    }
    return row;
  } catch (err) {
    if (!inTx) {
      try {
        await client.query('ROLLBACK;');
      } catch {}
    }
    throw err;
  }
}

/**
 * Atomically claims a queued or timed-out running job. Partial results require explicit retry.
 * Grants a new claim_token and increments lease_generation.
 */
export async function claimIngestionJob(
  client: DatabaseClient,
  params: {
    tenantId: string;
    jobId: string;
    workerId: string;
    leaseTimeoutMinutes?: number | undefined;
  },
  options?: { inTransaction?: boolean },
): Promise<{ claimToken: string; leaseGeneration: string } | null> {
  const inTx = options?.inTransaction === true;
  if (!inTx) {
    await client.query('BEGIN;');
  }
  try {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query("SELECT set_config('app.tenant_id', $1, true);", [params.tenantId]);

    const timeout = params.leaseTimeoutMinutes ?? DEFAULT_LEASE_TIMEOUT_MINUTES;
    const result = await client.query<{ claim_token: string; lease_generation: string }>(
      `UPDATE app_private.menu_ingestion_jobs
       SET status = 'running',
           claim_token = gen_random_uuid(),
           lease_generation = lease_generation + 1,
           locked_at = now(),
           locked_by = $1,
           attempt_count = attempt_count + 1,
           started_at = COALESCE(started_at, now()),
           finished_at = NULL
       WHERE id = $2 AND tenant_id = $3
         AND source_uploaded
         AND (upload_group_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM app_private.menu_ingestion_jobs pending
           WHERE pending.tenant_id=$3 AND pending.upload_group_id=menu_ingestion_jobs.upload_group_id
             AND NOT pending.source_uploaded AND pending.status <> 'cancelled'
         ))
         AND (
           status = 'queued'
           OR (status = 'running' AND locked_at < now() - ($4 || ' minutes')::interval)
         )
       RETURNING claim_token, lease_generation;`,
      [params.workerId, params.jobId, params.tenantId, timeout.toString()],
    );

    if (!inTx) {
      await client.query('COMMIT;');
    }
    if (!result.rows[0]) return null;
    return {
      claimToken: result.rows[0].claim_token,
      leaseGeneration: result.rows[0].lease_generation,
    };
  } catch (err) {
    if (!inTx) {
      try {
        await client.query('ROLLBACK;');
      } catch {}
    }
    throw err;
  }
}

/**
 * Renews an active worker lease to prevent timeout during long operations.
 */
export async function renewJobLease(
  client: DatabaseClient,
  params: {
    tenantId: string;
    jobId: string;
    claimToken: string;
    leaseTimeoutMinutes?: number | undefined;
  },
  options?: { inTransaction?: boolean },
): Promise<boolean> {
  const inTx = options?.inTransaction === true;
  if (!inTx) {
    await client.query('BEGIN;');
  }
  try {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query("SELECT set_config('app.tenant_id', $1, true);", [params.tenantId]);

    const timeout = params.leaseTimeoutMinutes ?? DEFAULT_LEASE_TIMEOUT_MINUTES;
    const result = await client.query(
      `UPDATE app_private.menu_ingestion_jobs
       SET locked_at = now()
       WHERE id = $1 AND tenant_id = $2
         AND status = 'running'
         AND claim_token = $3
         AND locked_at >= now() - ($4 || ' minutes')::interval;`,
      [params.jobId, params.tenantId, params.claimToken, timeout.toString()],
    );
    if (!inTx) {
      await client.query('COMMIT;');
    }
    return (result.rowCount ?? 0) > 0;
  } catch (err) {
    if (!inTx) {
      try {
        await client.query('ROLLBACK;');
      } catch {}
    }
    throw err;
  }
}

/**
 * Persists normalized extracted dish drafts into app_private.dish_drafts
 * under transaction-level lease fencing, eliminating TOCTOU races.
 */
export async function persistExtractedDrafts(
  client: DatabaseClient,
  params: {
    tenantId: string;
    jobId: string;
    claimToken: string;
    drafts: StructuredDishDraft[];
    status?: 'complete' | 'incomplete' | undefined;
    resultStorageKey?: string | null | undefined;
    leaseTimeoutMinutes?: number | undefined;
  },
): Promise<{ persistedCount: number; supersededCount: number; placeholderCount: number }> {
  const timeout = params.leaseTimeoutMinutes ?? DEFAULT_LEASE_TIMEOUT_MINUTES;
  const targetStatus = params.status ?? 'complete';

  // 1. Transaction and RLS scope
  await client.query('BEGIN;');
  try {
    await client.query("SET LOCAL statement_timeout = '15s'");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SELECT set_config('app.tenant_id', $1, true);", [params.tenantId]);

    // 2. Validate Fencing Token and Lease Freshness under Exclusive Row Lock
    const lockCheck = await client.query(
      `SELECT lease_generation
       FROM app_private.menu_ingestion_jobs
       WHERE id = $1 AND tenant_id = $2
         AND status = 'running'
         AND claim_token = $3
         AND locked_at >= now() - ($4 || ' minutes')::interval
       FOR UPDATE;`,
      [params.jobId, params.tenantId, params.claimToken, timeout.toString()],
    );

    if ((lockCheck.rowCount ?? 0) === 0) {
      throw new IngestionError('lease_expired_or_reclaimed', 409);
    }

    // 3. Batch-upsert drafts
    let persistedCount = 0;
    for (const draft of params.drafts) {
      const draftUuid = crypto.randomUUID();

      const insertResult = await client.query(
        `INSERT INTO app_private.dish_drafts (
          id, tenant_id, job_id, draft_id, candidate_id, draft_index, name, description, category,
          subcategory, category_page_number, price_text, price_amount, price_currency,
          ingredients, source_id, source_text, image_id, evidence, review_warnings,
          extraction_status, review_status
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, 'needs_review', 'pending'
        )
        ON CONFLICT (tenant_id, job_id, draft_index) DO UPDATE
        SET draft_id = EXCLUDED.draft_id,
            candidate_id = EXCLUDED.candidate_id,
            name = EXCLUDED.name,
            description = EXCLUDED.description,
            category = EXCLUDED.category,
            subcategory = EXCLUDED.subcategory,
            category_page_number = EXCLUDED.category_page_number,
            price_text = EXCLUDED.price_text,
            price_amount = EXCLUDED.price_amount,
            price_currency = EXCLUDED.price_currency,
            ingredients = EXCLUDED.ingredients,
            source_id = EXCLUDED.source_id,
            source_text = EXCLUDED.source_text,
            image_id = EXCLUDED.image_id,
            evidence = EXCLUDED.evidence,
            review_warnings = EXCLUDED.review_warnings,
            draft_version = app_private.dish_drafts.draft_version + 1,
            verification_status = 'not_verified',
            updated_at = now()
        WHERE app_private.dish_drafts.review_status = 'pending';`,
        [
          draftUuid,
          params.tenantId,
          params.jobId,
          draft.draft_id,
          draft.candidate_id ?? draft.draft_id,
          draft.draft_index,
          draft.name,
          draft.description ?? null,
          draft.category ?? null,
          draft.subcategory ?? null,
          draft.category_page_number ?? null,
          draft.price_text ?? null,
          draft.price_amount ?? null,
          draft.price_currency ?? null,
          draft.ingredients ? JSON.stringify(draft.ingredients) : null,
          draft.source_id,
          draft.source_text,
          draft.image_id ?? null,
          JSON.stringify({
            code_point_spans: draft.code_point_spans,
            utf16_spans: draft.utf16_spans,
            ...(draft.box_evidence && draft.box_evidence.length > 0
              ? { box_evidence: draft.box_evidence }
              : {}),
          }),
          draft.review_warnings ?? [],
        ],
      );

      if ((insertResult.rowCount ?? 0) > 0) {
        persistedCount += 1;
      }
    }

    // 4. Mark surplus pending drafts as superseded (not human-rejected)
    const persistedIndices = params.drafts.map((d) => d.draft_index);
    const supersedeResult = await client.query(
      `UPDATE app_private.dish_drafts
       SET review_warnings = array_append(review_warnings, 'superseded_by_retry'),
           review_status = 'superseded',
           updated_at = now()
       WHERE tenant_id = $1 AND job_id = $2
         AND NOT (draft_index = ANY($3::integer[])) AND review_status = 'pending';`,
      [params.tenantId, params.jobId, persistedIndices],
    );
    const supersededCount = supersedeResult.rowCount ?? 0;

    // Placeholders approve nothing and commit atomically with the extracted drafts.
    const placeholderCount = await recordArtworkPlaceholders(client, {
      tenantId: params.tenantId,
      jobId: params.jobId,
      labels: placeholderLabels(params.drafts),
    });
    // New labels wake the scheduled icon generator; the owner still approves every icon.
    await queueArtworkGeneration(client, params.tenantId, placeholderCount);

    // 5. Finalize job status and release lease
    const completionResult = await client.query(
      `UPDATE app_private.menu_ingestion_jobs
       SET status = $1,
           draft_count = $2,
           result_storage_key = COALESCE($3, result_storage_key),
           error_code = NULL,
           error_details = NULL,
           finished_at = now(),
           locked_at = NULL,
           locked_by = NULL,
           claim_token = NULL
       WHERE id = $4 AND tenant_id = $5
         AND status = 'running'
         AND claim_token = $6
         AND locked_at >= now() - ($7 || ' minutes')::interval;`,
      [
        targetStatus,
        params.drafts.length,
        params.resultStorageKey ?? null,
        params.jobId,
        params.tenantId,
        params.claimToken,
        timeout.toString(),
      ],
    );

    if ((completionResult.rowCount ?? 0) === 0) {
      throw new IngestionError('lease_expired_at_completion', 409);
    }

    await client.query('COMMIT;');
    return { persistedCount, supersededCount, placeholderCount };
  } catch (error) {
    try {
      await client.query('ROLLBACK;');
    } catch {
      // rollback error suppressed
    }
    throw error;
  }
}

/**
 * Fails a job due to unrecoverable or retry-exhausted extraction error.
 */
export async function failIngestionJob(
  client: DatabaseClient,
  params: {
    tenantId: string;
    jobId: string;
    claimToken: string;
    errorCode: string;
    errorDetails?: string | null | undefined;
    resultStorageKey?: string | null | undefined;
    leaseTimeoutMinutes?: number | undefined;
    terminal?: boolean | undefined;
  },
  options?: { inTransaction?: boolean },
): Promise<void> {
  const inTx = options?.inTransaction === true;
  if (!inTx) {
    await client.query('BEGIN;');
  }
  try {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query("SELECT set_config('app.tenant_id', $1, true);", [params.tenantId]);

    const timeout = params.leaseTimeoutMinutes ?? DEFAULT_LEASE_TIMEOUT_MINUTES;
    const isTerminal = params.terminal === true;
    const result = await client.query(
      `UPDATE app_private.menu_ingestion_jobs
       SET status = CASE WHEN $7::boolean = true OR attempt_count >= max_attempts THEN 'failed' ELSE 'queued' END,
           error_code = $1,
           error_details = $2,
           result_storage_key = COALESCE($3, result_storage_key),
           finished_at = CASE WHEN $7::boolean = true OR attempt_count >= max_attempts THEN now() ELSE NULL END,
           locked_at = NULL,
           locked_by = NULL,
           claim_token = NULL
       WHERE id = $4 AND tenant_id = $5
         AND status = 'running'
         AND claim_token = $6
         AND locked_at >= now() - ($8 || ' minutes')::interval;`,
      [
        params.errorCode,
        params.errorDetails ?? null,
        params.resultStorageKey ?? null,
        params.jobId,
        params.tenantId,
        params.claimToken,
        isTerminal,
        timeout.toString(),
      ],
    );

    if ((result.rowCount ?? 0) === 0) {
      throw new IngestionError('lease_expired_or_reclaimed', 409);
    }

    if (!inTx) {
      await client.query('COMMIT;');
    }
  } catch (err) {
    if (!inTx) {
      try {
        await client.query('ROLLBACK;');
      } catch {}
    }
    throw err;
  }
}

/**
 * Retrieves an ingestion job by ID.
 */
export async function getIngestionJob(
  client: DatabaseClient,
  tenantId: string,
  jobId: string,
  options?: { inTransaction?: boolean },
): Promise<MenuIngestionJobRow | null> {
  const inTx = options?.inTransaction === true;
  if (!inTx) {
    await client.query('BEGIN;');
  }
  try {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SELECT set_config('app.tenant_id', $1, true);", [tenantId]);
    const result = await client.query<MenuIngestionJobRow>(
      `SELECT * FROM app_private.menu_ingestion_jobs
       WHERE tenant_id = $1 AND id = $2;`,
      [tenantId, jobId],
    );
    if (!inTx) {
      await client.query('COMMIT;');
    }
    return result.rows[0] ?? null;
  } catch (err) {
    if (!inTx) {
      try {
        await client.query('ROLLBACK;');
      } catch {}
    }
    throw err;
  }
}

/**
 * Lists reviewable dish drafts for a tenant.
 */
export async function listDishDrafts(
  client: DatabaseClient,
  params: {
    tenantId: string;
    reviewStatus?: 'pending' | 'accepted' | 'rejected' | 'edited' | 'superseded' | undefined;
    jobId?: string | undefined;
  },
  options?: { inTransaction?: boolean },
): Promise<DishDraftRow[]> {
  const inTx = options?.inTransaction === true;
  if (!inTx) {
    await client.query('BEGIN;');
  }
  try {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SELECT set_config('app.tenant_id', $1, true);", [params.tenantId]);
    // review_corrections: the owner's saved display corrections from the job's active review
    // extraction (the same record Menu resolves), so Overview shows them without a review session.
    // Like a Menu session, they count only while that review was opened on the job's current
    // result: a completed retry leaves the old review active until Menu reopens it.
    const result = await client.query<DishDraftRow>(
      `SELECT d.*,
         (SELECT jsonb_object_agg(field.key, field.value)
            FROM app_private.menu_ingestion_jobs job
            JOIN app_private.candidate_review_current review
              ON review.tenant_id = job.tenant_id
             AND review.extraction_id = job.active_review_extraction_id
             AND review.candidate_id = COALESCE(d.candidate_id, d.draft_id)
           CROSS JOIN LATERAL jsonb_each(review.corrected_fields) AS field
           WHERE job.tenant_id = d.tenant_id AND job.id = d.job_id
             AND job.result_storage_key IS NOT NULL
             AND job.review_result_storage_key = job.result_storage_key
             AND field.key IN ('name', 'category', 'price_amount', 'price_currency')
         ) AS review_corrections
       FROM app_private.dish_drafts d
       WHERE d.tenant_id = $1 AND NOT d.preview_only
         AND ($2::text IS NULL OR d.review_status = $2)
         AND ($3::uuid IS NULL OR d.job_id = $3)
       ORDER BY d.created_at DESC, d.draft_index ASC;`,
      [params.tenantId, params.reviewStatus ?? null, params.jobId ?? null],
    );
    if (!inTx) {
      await client.query('COMMIT;');
    }
    return result.rows;
  } catch (err) {
    if (!inTx) {
      try {
        await client.query('ROLLBACK;');
      } catch {}
    }
    throw err;
  }
}

/**
 * Approves a dish draft and links it to the published dish projection.
 */
export async function approveDishDraft(
  client: DatabaseClient,
  params: {
    actorId: string;
    tenantId: string;
    draftId: string;
    publishedDishId: string;
  },
  options?: { inTransaction?: boolean },
): Promise<DishDraftRow> {
  const inTx = options?.inTransaction === true;
  if (!inTx) {
    await client.query('BEGIN;');
  }
  try {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query("SELECT set_config('app.actor_id', $1, true);", [params.actorId]);
    await client.query("SELECT set_config('app.tenant_id', $1, true);", [params.tenantId]);
    const result = await client.query<DishDraftRow>(
      `UPDATE app_private.dish_drafts
       SET review_status = 'accepted',
           reviewed_by = $1,
           reviewed_at = now(),
           published_dish_id = $2,
           updated_at = now()
       WHERE tenant_id = $3 AND id = $4 AND review_status = 'pending'
       RETURNING *;`,
      [params.actorId, params.publishedDishId, params.tenantId, params.draftId],
    );

    const row = result.rows[0];
    if (!row) throw new IngestionError('draft_not_pending_or_not_found', 404);
    if (!inTx) {
      await client.query('COMMIT;');
    }
    return row;
  } catch (err) {
    if (!inTx) {
      try {
        await client.query('ROLLBACK;');
      } catch {}
    }
    throw err;
  }
}
