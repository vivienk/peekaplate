// Ingredient artwork placeholders (Part B of the automatic menu preparation design).
//
// When the OCR pipeline saves a menu's drafts, every ingredient label it found is recorded for
// the venue, so the artwork team can see which ingredients still need artwork. A placeholder
// carries no image and approves nothing: the diner keeps its existing fallback (bundled icon or
// the ingredient name as text) until a person approves real artwork through the review route.
import { ArtworkLabelSchema, artworkLabel } from '@peekaplate/contracts';
import type { Client } from 'pg';
import type { DatabaseClient } from './ingestion/repository';
import { authorizeStaffVenue } from './staff-venue';

/** Upper bound of labels recorded from one job; anything beyond is ignored, never an error. */
export const MAX_PLACEHOLDER_LABELS = 500;

/**
 * The normalized, unique artwork labels of a job's drafts, in first-seen order. Names the artwork
 * label rules cannot express (digits, symbols, over 120 characters) are skipped.
 */
export function placeholderLabels(
  drafts: ReadonlyArray<{ ingredients?: readonly unknown[] | null | undefined }>,
  limit = MAX_PLACEHOLDER_LABELS,
): string[] {
  const labels = new Set<string>();
  for (const draft of drafts) {
    for (const name of draft.ingredients ?? []) {
      if (typeof name !== 'string') continue;
      const label = artworkLabel(name);
      if (!ArtworkLabelSchema.safeParse(label).success) continue;
      labels.add(label);
      if (labels.size >= limit) return [...labels];
    }
  }
  return [...labels];
}

/**
 * Records placeholders inside the caller's transaction (tenant already set). Existing labels are
 * left as they are, so a retry or a second menu adds only new ingredients.
 */
export async function recordArtworkPlaceholders(
  client: DatabaseClient,
  params: { tenantId: string; jobId: string; labels: readonly string[] },
): Promise<number> {
  if (params.labels.length === 0) return 0;
  const result = await client.query(
    `INSERT INTO app_private.ingredient_artwork_placeholder (tenant_id, label, first_job_id)
     SELECT $1, label, $2 FROM unnest($3::text[]) AS label
     ON CONFLICT (tenant_id, label) DO NOTHING;`,
    [params.tenantId, params.jobId, [...params.labels]],
  );
  return result.rowCount ?? 0;
}

/**
 * Records an owner-typed dish's labels and queues its venue for automatic icon generation, in the
 * caller's transaction (tenant already set). It runs under a savepoint: if the artwork tables are
 * not migrated yet, the dish save still succeeds and nothing is recorded.
 */
export async function noteDraftArtwork(
  client: DatabaseClient,
  params: { tenantId: string; draftId: string; ingredients: readonly unknown[] },
): Promise<void> {
  const labels = placeholderLabels([{ ingredients: params.ingredients }]);
  if (labels.length === 0) return;
  await underSavepoint(client, async () => {
    await client.query(
      `INSERT INTO app_private.ingredient_artwork_placeholder (tenant_id, label, first_draft_id)
       SELECT $1, label, $2 FROM unnest($3::text[]) AS label
       ON CONFLICT (tenant_id, label) DO NOTHING;`,
      [params.tenantId, params.draftId, labels],
    );
    await queueVenue(client, params.tenantId);
  });
}

/** Queues a venue whose scan recorded labels; same savepoint rule as noteDraftArtwork. */
export async function queueArtworkGeneration(
  client: DatabaseClient,
  tenantId: string,
  labelCount: number,
): Promise<void> {
  if (labelCount === 0) return;
  await underSavepoint(client, () => queueVenue(client, tenantId));
}

async function queueVenue(client: DatabaseClient, tenantId: string) {
  await client.query(
    `INSERT INTO app_private.ingredient_artwork_queue (tenant_id) VALUES ($1)
     ON CONFLICT (tenant_id) DO UPDATE SET requested_at = now();`,
    [tenantId],
  );
}

async function underSavepoint(client: DatabaseClient, work: () => Promise<void>) {
  await client.query('SAVEPOINT ingredient_artwork_note');
  try {
    await work();
    await client.query('RELEASE SAVEPOINT ingredient_artwork_note');
  } catch {
    await client.query('ROLLBACK TO SAVEPOINT ingredient_artwork_note');
    await client.query('RELEASE SAVEPOINT ingredient_artwork_note');
    console.error(JSON.stringify({ event: 'ingredient_artwork_note_skipped' }));
  }
}

export type PendingArtwork = { label: string; firstSeenAt: string };

/** Labels a venue's menus use that have no approved artwork (never approved, or revoked). */
export async function listPendingArtwork(
  client: Client,
  venue: string,
  actor: string,
): Promise<PendingArtwork[]> {
  await client.query('BEGIN');
  try {
    await authorizeStaffVenue(client, actor, venue, true);
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [venue]);
    const result = await client.query<{ label: string; created_at: Date | string }>(
      `SELECT p.label, p.created_at
         FROM app_private.ingredient_artwork_placeholder p
         LEFT JOIN app_private.ingredient_artwork_current c
           ON c.tenant_id = p.tenant_id AND c.label = p.label AND c.status = 'approved'
        WHERE p.tenant_id = $1 AND c.label IS NULL
        ORDER BY p.label
        LIMIT ${MAX_PLACEHOLDER_LABELS}`,
      [venue],
    );
    await client.query('COMMIT');
    return result.rows.map((row) => ({
      label: row.label,
      firstSeenAt: new Date(row.created_at).toISOString(),
    }));
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* Preserve the read failure. */
    }
    throw error;
  }
}
