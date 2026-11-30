// Scheduled generation uses the same private candidate and durable budget as owner uploads.
import type { Client } from 'pg';
import type { Bindings } from './index';
import { generateNextCandidate } from './ingredient-artwork-generation';

export const ARTWORK_GENERATION_CRON = '*/15 * * * *';
type AutogenEnv = Pick<
  Bindings,
  | 'INGREDIENT_ARTWORK_ENABLED'
  | 'INGREDIENT_ARTWORK_AUTOGEN'
  | 'EXTRACTION_SERVICE_URL'
  | 'EXTRACTION_SERVICE_SECRET'
  | 'INGREDIENT_ARTWORK_BUCKET'
> & { INGESTION_REPORTS_BUCKET?: Bindings['INGESTION_REPORTS_BUCKET'] | undefined };
export const autogenEnabled = (env: AutogenEnv) =>
  env.INGREDIENT_ARTWORK_ENABLED === 'true' &&
  env.INGREDIENT_ARTWORK_AUTOGEN === 'true' &&
  Boolean(env.EXTRACTION_SERVICE_URL && env.EXTRACTION_SERVICE_SECRET);
export async function generateArtworkCandidates({
  client,
  env,
  fetchImpl = fetch,
}: {
  client: Client;
  env: AutogenEnv;
  fetchImpl?: typeof fetch;
}) {
  const result = { attempted: 0 };
  if (!autogenEnabled(env)) return result;
  const venues = await client.query<{ venue: string }>(
    'SELECT venue FROM app_private.ingredient_artwork_queued_venues(10) AS venue',
  );
  for (const { venue } of venues.rows) {
    // One call per venue per run keeps a slow provider within the scheduled worker lifetime.
    if (result.attempted >= 4) break;
    if (await generateNextCandidate(client, null, venue, null, env as Bindings, fetchImpl))
      result.attempted++;
    // Rotate even exhausted venues; a capped or invalid venue must not starve later work.
    await client.query('BEGIN');
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [venue]);
      await client.query(
        'UPDATE app_private.ingredient_artwork_queue SET requested_at=now() WHERE tenant_id=$1',
        [venue],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
  return result;
}
