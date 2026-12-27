import { randomUUID } from 'node:crypto';
import { type ArtworkCandidate, ArtworkCommandSchema } from '@peekaplate/contracts';
import type { Client } from 'pg';
import { CommandError } from './command-error';
import type { Bindings } from './index';
import { IngestionError } from './ingestion/repository';
import {
  approvePublishedArtwork,
  artworkCandidateKey,
  readCandidateApproval,
  reviewedPng,
  withArtworkAutomationTransaction,
} from './ingredient-artwork';
import { generateLunaArtwork, LunaArtworkFailure } from './ingredient-artwork-luna';
import { placeholderLabels } from './ingredient-artwork-placeholders';
import { isOwnerAiProjectId } from './owner-ai/provider';
import { withOwnerMenuTransaction } from './owner-menu';

type Row = {
  id: string;
  label: string;
  status: ArtworkCandidate['status'];
  expected_version: number;
};
// Scheduled generation has no browser actor; authority comes from the internal scheduler.
// Keep this transaction private to the generation module, never an HTTP actor fallback.
async function generationTransaction<T>(
  client: Client,
  actor: string | null,
  venue: string,
  work: () => Promise<T>,
) {
  return actor === null
    ? withArtworkAutomationTransaction(client, venue, work)
    : withOwnerMenuTransaction(client, actor, venue, work);
}
const bucketFor = (env: Bindings) => env.INGREDIENT_ARTWORK_BUCKET ?? env.INGESTION_REPORTS_BUCKET;

// Bounds the private object reads one venue may spend per scheduled run on candidates that
// cannot be approved; the run then moves on to generation and the next venue.
const MAX_APPROVAL_CANDIDATES_PER_RUN = 5;

// Fixed codes only: never log an error message, object key, URL or secret.
export function safeErrorCode(error: unknown): string {
  return error instanceof IngestionError || error instanceof CommandError
    ? error.code
    : 'unexpected_error';
}

export async function approveNextPublishedCandidate(
  client: Client,
  venue: string,
  labels: ReadonlySet<string>,
  env: Bindings,
) {
  const bucket = bucketFor(env);
  if (!bucket?.get || !labels.size) return false;
  // One unreadable candidate must not block every later candidate and generation for the venue
  // (ING-1): the oldest candidate is always selected first, so isolate each one.
  const skipped: string[] = [];
  for (let tried = 0; tried < MAX_APPROVAL_CANDIDATES_PER_RUN; tried++) {
    const candidate = await withArtworkAutomationTransaction(client, venue, async () => {
      const result = await client.query<Row>(
        `SELECT g.id,g.label,g.expected_version,g.status
         FROM app_private.ingredient_artwork_generation g
         LEFT JOIN app_private.ingredient_artwork_current c ON c.tenant_id=g.tenant_id AND c.label=g.label
         WHERE g.tenant_id=$1 AND g.status='needs_review' AND g.label=ANY($2::text[])
         AND COALESCE(c.version, 0)=g.expected_version AND g.id <> ALL($3::uuid[])
         ORDER BY g.created_at,g.id LIMIT 1`,
        [venue, [...labels], skipped],
      );
      return result.rows[0];
    });
    if (!candidate) return false;
    try {
      return Boolean(await approvePublishedArtwork(client, venue, candidate, labels, bucket));
    } catch (error) {
      const reason = safeErrorCode(error);
      // invalid_candidate is definite: the private object is missing, oversized, undecodable or
      // for another reservation. Anything else (storage outage, conflict) skips this run only.
      const markedFailed = reason === 'invalid_candidate';
      if (markedFailed) {
        await withArtworkAutomationTransaction(client, venue, async () => {
          await client.query(
            `UPDATE app_private.ingredient_artwork_generation
             SET status='failed', fallback_eligible=false
             WHERE tenant_id=$1 AND id=$2 AND status='needs_review'`,
            [venue, candidate.id],
          );
        });
      }
      skipped.push(candidate.id);
      // The label is a published ingredient name; the venue id is the tenant, not a secret.
      console.error(
        JSON.stringify({
          event: 'ingredient_artwork_candidate_skipped',
          venueId: venue,
          label: candidate.label,
          reservationId: candidate.id,
          reason,
          markedFailed,
        }),
      );
    }
  }
  return false;
}

// These durable limits are independent of OCR's provider budget. Every attempted image counts,
// including crashes/timeouts. Never reissue an uncertain provider request automatically.
async function hasArtworkBudget(client: Client, venue: string, job: string | null) {
  // Keep the same order for normal and fallback claims.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('icon-generation:global', 0))");
  const total = await client.query<{ count: number }>(
    'SELECT app_private.ingredient_artwork_attempts_today() AS count',
  );
  if ((total.rows[0]?.count ?? 200) >= 200) return false;
  const budget = await client.query<{ per_job: number; per_day: number }>(
    `SELECT (count(*) FILTER (WHERE job_id=$2) +
              count(fallback_claimed_at) FILTER (WHERE job_id=$2) +
              COALESCE(sum(cardinality(recovery_attempted_at)) FILTER (WHERE job_id=$2),0))::int AS per_job,
       (count(*) FILTER (WHERE created_at >= now() - interval '24 hours') +
        count(*) FILTER (WHERE fallback_claimed_at >= now() - interval '24 hours') +
        COALESCE(sum((SELECT count(*) FROM unnest(recovery_attempted_at) AS attempted_at
          WHERE attempted_at >= now() - interval '24 hours')),0))::int AS per_day
     FROM app_private.ingredient_artwork_generation WHERE tenant_id=$1`,
    [venue, job],
  );
  return (budget.rows[0]?.per_job ?? 0) < 20 && (budget.rows[0]?.per_day ?? 0) < 40;
}

async function lockArtworkVenue(client: Client, venue: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `icon-generation:${venue}`,
  ]);
}

export async function claimCandidate(
  client: Client,
  actor: string | null,
  venue: string,
  job: string | null,
) {
  return generationTransaction(client, actor, venue, async () => {
    await lockArtworkVenue(client, venue);
    if (job !== null) {
      const owned = await client.query(
        `SELECT id FROM app_private.menu_ingestion_jobs WHERE tenant_id=$1 AND id=$2
       AND status IN ('complete','incomplete')`,
        [venue, job],
      );
      if (!owned.rows.length) throw new IngestionError('job_not_ready', 409);
    }
    if (!(await hasArtworkBudget(client, venue, job))) return null;
    const drafts = await client.query<{ ingredients: unknown[] | null }>(
      `SELECT CASE WHEN r.corrected_fields ? 'ingredients'
                   THEN r.corrected_fields->'ingredients' ELSE d.ingredients END AS ingredients
       FROM app_private.dish_drafts d
       LEFT JOIN app_private.menu_ingestion_jobs j ON j.tenant_id=d.tenant_id AND j.id=d.job_id
       LEFT JOIN app_private.candidate_review_current r ON r.tenant_id=d.tenant_id
        AND r.extraction_id=j.active_review_extraction_id AND r.candidate_id=COALESCE(d.candidate_id,d.draft_id)
       WHERE d.tenant_id=$1 AND ($2::uuid IS NULL OR d.job_id=$2)
       AND (d.job_id IS NULL OR j.status IN ('complete','incomplete'))
       AND d.removed_at IS NULL AND d.verification_status='verified'
       AND d.review_status NOT IN ('rejected','superseded')
       AND (r.review_status IS NULL OR r.review_status <> 'rejected')`,
      [venue, job],
    );
    // Apply the claim limit after filtering out current artwork and existing reservations.
    const labels = placeholderLabels(drafts.rows, Number.POSITIVE_INFINITY);
    if (!labels.length) return null;
    const result = await client.query<Row>(
      `INSERT INTO app_private.ingredient_artwork_generation
       (tenant_id, label, id, job_id, status, expected_version)
       SELECT $1, p.label, $3, $2, 'generating', COALESCE(c.version, 0)
       FROM unnest($4::text[]) AS p(label)
       LEFT JOIN app_private.ingredient_artwork_current c ON c.tenant_id=$1 AND c.label=p.label
       WHERE c.label IS NULL
       AND NOT EXISTS (SELECT 1 FROM app_private.ingredient_artwork_generation g
                       WHERE g.tenant_id=$1 AND g.label=p.label)
       ORDER BY p.label LIMIT 1
       ON CONFLICT DO NOTHING RETURNING id,label,status,expected_version`,
      [venue, job, randomUUID(), labels],
    );
    return result.rows[0] ?? null;
  });
}

async function claimFallback(client: Client, venue: string, labels: ReadonlySet<string>) {
  return withArtworkAutomationTransaction(client, venue, async () => {
    await lockArtworkVenue(client, venue);
    const selected = await client.query<Row & { job_id: string | null }>(
      `SELECT g.id,g.label,g.status,g.expected_version,g.job_id
       FROM app_private.ingredient_artwork_generation g
       WHERE g.tenant_id=$1 AND g.status='failed' AND g.fallback_eligible
         AND g.fallback_claimed_at IS NULL AND g.label=ANY($2::text[])
         AND NOT EXISTS (SELECT 1 FROM app_private.ingredient_artwork_current c
                         WHERE c.tenant_id=g.tenant_id AND c.label=g.label)
         AND (g.job_id IS NULL OR (
           SELECT count(*) + count(j.fallback_claimed_at) + COALESCE(sum(cardinality(j.recovery_attempted_at)),0)
           FROM app_private.ingredient_artwork_generation j
           WHERE j.tenant_id=g.tenant_id AND j.job_id=g.job_id
         ) < 20)
       ORDER BY g.created_at,g.id LIMIT 1 FOR UPDATE OF g`,
      [venue, [...labels]],
    );
    const row = selected.rows[0];
    if (!row || !(await hasArtworkBudget(client, venue, row.job_id))) return null;
    await client.query(
      `UPDATE app_private.ingredient_artwork_generation
       SET status='generating', fallback_claimed_at=now() WHERE tenant_id=$1 AND id=$2`,
      [venue, row.id],
    );
    return row;
  });
}

// Failure reasons are fixed codes. Never log the provider body, label, URL or any secret.
const KNOWN_FAILURES = new Set([
  'generation_failed',
  'oversized_candidate',
  'wrong_candidate',
  'invalid_candidate',
  'candidate_already_exists',
]);
function failureReason(error: unknown): string {
  if (error instanceof Error) {
    if (KNOWN_FAILURES.has(error.message)) return error.message;
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timeout';
    if (error.name === 'ZodError') return 'invalid_candidate';
    if (error instanceof SyntaxError) return 'invalid_response';
  }
  return 'unexpected_error';
}

export async function generateNextCandidate(
  client: Client,
  actor: string | null,
  venue: string,
  job: string | null,
  env: Bindings,
  fetcher: typeof fetch = fetch,
  fallbackLabels?: ReadonlySet<string>,
): Promise<boolean> {
  const bucket = bucketFor(env);
  if (!env.EXTRACTION_SERVICE_URL || !env.EXTRACTION_SERVICE_SECRET || !bucket?.get)
    throw new IngestionError('artwork_generation_unavailable', 503);
  const endpoint = new URL('/v1/ingredient-icons/generate', env.EXTRACTION_SERVICE_URL);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password)
    throw new IngestionError('artwork_generation_unavailable', 503);
  // Only the tenant-scoped scheduler can request an alternate provider.
  if (fallbackLabels && (actor !== null || job !== null || !fallbackLabels.size)) return false;
  const { OWNER_AI_OPENAI_API_KEY: apiKey, OWNER_AI_OPENAI_PROJECT_ID: projectId } = env;
  if (fallbackLabels && (!apiKey || !isOwnerAiProjectId(projectId))) return false;
  const row = fallbackLabels
    ? await claimFallback(client, venue, fallbackLabels)
    : await claimCandidate(client, actor, venue, job);
  if (!row) return false;
  // Where the attempt stopped, and the provider's HTTP status, for the failure log only.
  let stage = 'request';
  let httpStatus: number | undefined;
  let fallbackEligible = false;
  try {
    let response: Response;
    if (fallbackLabels) {
      const candidate = await generateLunaArtwork({
        label: row.label,
        apiKey,
        projectId,
        fetchImpl: fetcher,
      });
      stage = 'validate';
      const verified = await fetcher(new URL('/v1/ingredient-icons/validate', endpoint), {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
        headers: {
          Authorization: `Bearer ${env.EXTRACTION_SERVICE_SECRET}`,
          'Content-Type': 'image/png',
        },
        body: new Uint8Array(Buffer.from(candidate.pngBase64, 'base64')),
      });
      if (!verified.ok || (await verified.json<{ sha256: string }>()).sha256 !== candidate.sha256)
        throw new Error('invalid_candidate');
      response = Response.json(candidate);
    } else {
      response = await fetcher(endpoint, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(150_000),
        headers: {
          Authorization: `Bearer ${env.EXTRACTION_SERVICE_SECRET}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ label: row.label }),
      });
    }
    httpStatus = response.status;
    fallbackEligible =
      !fallbackLabels &&
      httpStatus === 502 &&
      response.headers.get('X-Peekaplate-Artwork-Failure') === 'reported';
    if (!response.ok || !response.body) throw new Error('generation_failed');
    stage = 'read';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 1_400_000) throw new Error('oversized_candidate');
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    stage = 'validate';
    const raw = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (raw.label !== row.label || raw.status !== 'needs_review')
      throw new Error('wrong_candidate');
    const { status: _status, ...asset } = raw;
    const approval = ArtworkCommandSchema.parse({
      ...asset,
      status: 'approved',
      commandId: row.id,
      expectedVersion: row.expected_version,
      reason: 'Owner reviewed this decorative ingredient illustration',
    });
    if (approval.status !== 'approved') throw new Error('invalid_candidate');
    reviewedPng(approval);
    stage = 'store';
    if (
      (await bucket.put(artworkCandidateKey(venue, row.id), JSON.stringify(approval), {
        onlyIf: { etagDoesNotMatch: '*' },
      })) === null
    )
      throw new Error('candidate_already_exists');
    await generationTransaction(client, actor, venue, async () => {
      await client.query(
        `UPDATE app_private.ingredient_artwork_generation SET status='needs_review'
        WHERE tenant_id=$1 AND id=$2 AND status='generating'`,
        [venue, row.id],
      );
    });
  } catch (error) {
    const luna = error instanceof LunaArtworkFailure ? error : undefined;
    console.error(
      JSON.stringify({
        event: 'ingredient_artwork_generation_failed',
        reservationId: row.id,
        stage,
        reason: luna?.reason ?? failureReason(error),
        httpStatus: luna?.httpStatus ?? httpStatus,
        openaiErrorCode: luna?.errorCode,
        openaiRequestId: luna?.requestId,
      }),
    );
    await generationTransaction(client, actor, venue, async () => {
      await client.query(
        `UPDATE app_private.ingredient_artwork_generation
        SET status='failed', fallback_eligible=$3
        WHERE tenant_id=$1 AND id=$2 AND status='generating'`,
        [venue, row.id, fallbackEligible],
      );
    });
  }
  return true;
}

export async function listCandidates(
  client: Client,
  actor: string,
  venue: string,
  env: Bindings,
  id?: string,
) {
  const rows = await generationTransaction(client, actor, venue, async () => {
    const result = await client.query<Row>(
      `SELECT g.id, g.label, g.expected_version,
       CASE WHEN e.id IS NOT NULL THEN 'approved'
            WHEN c.version > g.expected_version THEN 'rejected'
            WHEN g.status='generating' AND COALESCE(g.fallback_claimed_at,g.created_at)
                 < now()-interval '5 minutes' THEN 'failed'
            ELSE g.status END AS status
       FROM app_private.ingredient_artwork_generation g
       LEFT JOIN app_private.ingredient_artwork_current c ON c.tenant_id=g.tenant_id AND c.label=g.label
       LEFT JOIN app_private.es_event e ON e.tenant_id=c.tenant_id AND e.stream_type='ingredient_artwork'
        AND e.stream_id=c.stream_id AND e.version=g.expected_version+1
        AND e.event_type='ingredient.artwork.reviewed' AND e.metadata->>'commandId'=g.id::text
        AND e.payload->>'status'='approved'
       WHERE g.tenant_id=$1 AND ($2::uuid IS NULL OR g.id=$2) ORDER BY g.created_at DESC LIMIT 500`,
      [venue, id ?? null],
    );
    return result.rows;
  });
  const candidates: ArtworkCandidate[] = [];
  for (const row of rows) {
    const candidate: ArtworkCandidate = { id: row.id, label: row.label, status: row.status };
    if (id && row.status === 'needs_review') {
      const approval = await readCandidateApproval(bucketFor(env), venue, row);
      if (approval) candidate.approval = approval;
      else candidate.status = 'failed';
    }
    candidates.push(candidate);
  }
  // Recheck authority after private object reads.
  await withOwnerMenuTransaction(client, actor, venue, async () => undefined);
  return candidates;
}
