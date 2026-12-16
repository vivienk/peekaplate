// Scheduled generation and approval reuse the private candidate, budget and artwork stream.
import { ArtworkLabelSchema } from '@peekaplate/contracts';
import type { Client } from 'pg';
import { z } from 'zod';
import type { Bindings } from './index';
import {
  approveNextPublishedCandidate,
  generateNextCandidate,
  safeErrorCode,
} from './ingredient-artwork-generation';
import { publishedIngredientLabels } from './owner-prepare';

export const ARTWORK_GENERATION_CRON = '*/15 * * * *';
type AutogenEnv = Pick<
  Bindings,
  | 'INGREDIENT_ARTWORK_ENABLED'
  | 'INGREDIENT_ARTWORK_AUTOGEN'
  | 'INGREDIENT_ARTWORK_LUNA_FALLBACK_SCOPE'
  | 'EXTRACTION_SERVICE_URL'
  | 'EXTRACTION_SERVICE_SECRET'
  | 'INGREDIENT_ARTWORK_BUCKET'
> & { INGESTION_REPORTS_BUCKET?: Bindings['INGESTION_REPORTS_BUCKET'] | undefined };
export const autogenEnabled = (env: AutogenEnv) =>
  env.INGREDIENT_ARTWORK_ENABLED === 'true' &&
  env.INGREDIENT_ARTWORK_AUTOGEN === 'true' &&
  Boolean(env.EXTRACTION_SERVICE_URL && env.EXTRACTION_SERVICE_SECRET);

const lunaScope = z.strictObject({
  venueId: z.uuid(),
  labels: z.array(ArtworkLabelSchema).min(1).max(2),
});

export function lunaFallbackLabels(
  value: string | undefined,
  venue: string,
  published: ReadonlySet<string>,
) {
  if (!value || value.length > 1024) return new Set<string>();
  try {
    const result = lunaScope.safeParse(JSON.parse(value));
    if (result.success && result.data.venueId === venue)
      return new Set(result.data.labels.filter((label) => published.has(label)));
  } catch {
    // An invalid operator setting disables the fallback.
  }
  return new Set<string>();
}

export async function generateArtworkCandidates({
  client,
  env,
  fetchImpl = fetch,
}: {
  client: Client;
  env: AutogenEnv;
  fetchImpl?: typeof fetch;
}) {
  const result = { attempted: 0, approved: 0 };
  if (!autogenEnabled(env)) return result;
  const venues = await client.query<{ venue: string }>(
    'SELECT venue FROM app_private.ingredient_artwork_queued_venues(10) AS venue',
  );
  for (const { venue } of venues.rows) {
    // One call per venue per run keeps a slow provider within the scheduled worker lifetime.
    if (result.attempted >= 4) break;
    try {
      const storage = env.INGESTION_REPORTS_BUCKET;
      const loadLabels = () =>
        storage?.get
          ? publishedIngredientLabels(client, { get: (key) => storage.get!(key) }, venue)
          : Promise.resolve(new Set<string>());
      const labels = await loadLabels();
      if (await approveNextPublishedCandidate(client, venue, labels, env as Bindings)) {
        result.approved++;
      } else {
        const fallbackLabels = lunaFallbackLabels(
          env.INGREDIENT_ARTWORK_LUNA_FALLBACK_SCOPE,
          venue,
          labels,
        );
        const fallback =
          fallbackLabels.size > 0 &&
          (await generateNextCandidate(
            client,
            null,
            venue,
            null,
            env as Bindings,
            fetchImpl,
            fallbackLabels,
          ));
        if (
          fallback ||
          (await generateNextCandidate(client, null, venue, null, env as Bindings, fetchImpl))
        ) {
          result.attempted++;
          if (
            await approveNextPublishedCandidate(client, venue, await loadLabels(), env as Bindings)
          )
            result.approved++;
        }
      }
    } catch (error) {
      // Fixed codes only: a message can carry a connection string or provider text.
      console.error(
        JSON.stringify({
          event: 'ingredient_artwork_autogen_venue_error',
          venueId: venue,
          reason: safeErrorCode(error),
        }),
      );
    }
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
