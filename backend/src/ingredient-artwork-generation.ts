import { randomUUID } from 'node:crypto';
import { type ArtworkCandidate, ArtworkCommandSchema } from '@peekaplate/contracts';
import type { Client } from 'pg';
import type { Bindings } from './index';
import { IngestionError } from './ingestion/repository';
import { reviewedPng } from './ingredient-artwork';
import { placeholderLabels } from './ingredient-artwork-placeholders';
import { withOwnerMenuTransaction } from './owner-menu';

type Row = {
  id: string;
  label: string;
  status: ArtworkCandidate['status'];
  expected_version: number;
};
const key = (venue: string, id: string) => `private-ingredient-candidates/${venue}/${id}.json`;
// Scheduled generation has no browser actor; authority comes from the internal scheduler.
// Keep this transaction private to the generation module, never an HTTP actor fallback.
async function generationTransaction<T>(
  client: Client,
  actor: string | null,
  venue: string,
  work: () => Promise<T>,
) {
  if (actor !== null) return withOwnerMenuTransaction(client, actor, venue, work);
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [venue]);
    const value = await work();
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
const bucketFor = (env: Bindings) => env.INGREDIENT_ARTWORK_BUCKET ?? env.INGESTION_REPORTS_BUCKET;

// These durable limits are independent of OCR's provider budget. Every attempted image counts,
// including crashes/timeouts. Never reissue an uncertain provider request automatically.
export async function claimCandidate(
  client: Client,
  actor: string | null,
  venue: string,
  job: string | null,
) {
  return generationTransaction(client, actor, venue, async () => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `icon-generation:${venue}`,
    ]);
    if (job !== null) {
      const owned = await client.query(
        `SELECT id FROM app_private.menu_ingestion_jobs WHERE tenant_id=$1 AND id=$2
       AND status IN ('complete','incomplete')`,
        [venue, job],
      );
      if (!owned.rows.length) throw new IngestionError('job_not_ready', 409);
    }
    // Serialize the shared global budget across upload and scheduler claims.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('icon-generation:global', 0))",
    );
    const total = await client.query<{ count: number }>(
      'SELECT app_private.ingredient_artwork_attempts_today() AS count',
    );
    if ((total.rows[0]?.count ?? 200) >= 200) return null;
    const budget = await client.query<{ per_job: number; per_day: number }>(
      `SELECT count(*) FILTER (WHERE job_id=$2)::int AS per_job,
       count(*) FILTER (WHERE created_at >= now() - interval '24 hours')::int AS per_day
       FROM app_private.ingredient_artwork_generation WHERE tenant_id=$1`,
      [venue, job],
    );
    if ((budget.rows[0]?.per_job ?? 0) >= 20 || (budget.rows[0]?.per_day ?? 0) >= 40) return null;
    const drafts = await client.query<{ ingredients: unknown[] | null }>(
      `SELECT ingredients FROM app_private.dish_drafts WHERE tenant_id=$1 AND ($2::uuid IS NULL OR job_id=$2)
       AND (job_id IS NULL OR EXISTS (SELECT 1 FROM app_private.menu_ingestion_jobs j WHERE j.tenant_id=$1 AND j.id=job_id AND j.status IN ('complete','incomplete')))
       AND removed_at IS NULL AND review_status NOT IN ('rejected','superseded')`,
      [venue, job],
    );
    const labels = placeholderLabels(drafts.rows);
    if (!labels.length) return null;
    const result = await client.query<Row>(
      `INSERT INTO app_private.ingredient_artwork_generation
       (tenant_id, label, id, job_id, status, expected_version)
       SELECT p.tenant_id, p.label, $3, $2, 'generating', COALESCE(c.version, 0)
       FROM app_private.ingredient_artwork_placeholder p
       LEFT JOIN app_private.ingredient_artwork_current c ON c.tenant_id=p.tenant_id AND c.label=p.label
       WHERE p.tenant_id=$1 AND p.label=ANY($4::text[]) AND c.label IS NULL
       AND NOT EXISTS (SELECT 1 FROM app_private.ingredient_artwork_generation g
                       WHERE g.tenant_id=p.tenant_id AND g.label=p.label)
       ORDER BY p.created_at, p.label LIMIT 1
       ON CONFLICT DO NOTHING RETURNING id,label,status,expected_version`,
      [venue, job, randomUUID(), labels],
    );
    return result.rows[0] ?? null;
  });
}

export async function generateNextCandidate(
  client: Client,
  actor: string | null,
  venue: string,
  job: string | null,
  env: Bindings,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const bucket = bucketFor(env);
  if (!env.EXTRACTION_SERVICE_URL || !env.EXTRACTION_SERVICE_SECRET || !bucket?.get)
    throw new IngestionError('artwork_generation_unavailable', 503);
  const endpoint = new URL('/v1/ingredient-icons/generate', env.EXTRACTION_SERVICE_URL);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password)
    throw new IngestionError('artwork_generation_unavailable', 503);
  const row = await claimCandidate(client, actor, venue, job);
  if (!row) return false;
  try {
    const response = await fetcher(endpoint, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(150_000),
      headers: {
        Authorization: `Bearer ${env.EXTRACTION_SERVICE_SECRET}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ label: row.label }),
    });
    if (!response.ok || !response.body) throw new Error('generation_failed');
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
    await bucket.put(key(venue, row.id), JSON.stringify(approval));
    await generationTransaction(client, actor, venue, async () => {
      await client.query(
        `UPDATE app_private.ingredient_artwork_generation SET status='needs_review'
        WHERE tenant_id=$1 AND id=$2 AND status='generating'`,
        [venue, row.id],
      );
    });
  } catch {
    await generationTransaction(client, actor, venue, async () => {
      await client.query(
        `UPDATE app_private.ingredient_artwork_generation SET status='failed'
        WHERE tenant_id=$1 AND id=$2 AND status='generating'`,
        [venue, row.id],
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
       CASE WHEN c.version > g.expected_version THEN CASE WHEN c.status='approved' THEN 'approved' ELSE 'rejected' END
            WHEN g.status='generating' AND g.created_at < now()-interval '5 minutes' THEN 'failed'
            ELSE g.status END AS status
       FROM app_private.ingredient_artwork_generation g
       LEFT JOIN app_private.ingredient_artwork_current c ON c.tenant_id=g.tenant_id AND c.label=g.label
       WHERE g.tenant_id=$1 AND ($2::uuid IS NULL OR g.id=$2) ORDER BY g.created_at DESC LIMIT 500`,
      [venue, id ?? null],
    );
    return result.rows;
  });
  const candidates: ArtworkCandidate[] = [];
  for (const row of rows) {
    const candidate: ArtworkCandidate = { id: row.id, label: row.label, status: row.status };
    if (id && row.status === 'needs_review') {
      const object = await bucketFor(env)?.get?.(key(venue, row.id));
      if (!object || object.size > 1_400_000) candidate.status = 'failed';
      else {
        const bytes = await object.arrayBuffer();
        if (bytes.byteLength > 1_400_000) throw new IngestionError('invalid_candidate', 503);
        const approval = ArtworkCommandSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
        if (
          approval.commandId !== row.id ||
          approval.label !== row.label ||
          approval.expectedVersion !== row.expected_version
        )
          throw new IngestionError('invalid_candidate', 503);
        candidate.approval = approval;
      }
    }
    candidates.push(candidate);
  }
  // Recheck authority after private object reads.
  await withOwnerMenuTransaction(client, actor, venue, async () => undefined);
  return candidates;
}
