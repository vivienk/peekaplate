import { createHash, randomUUID } from 'node:crypto';
import {
  type ArtworkCommand,
  ArtworkCommandSchema,
  type ArtworkState,
  ArtworkStateSchema,
} from '@peekaplate/contracts';
import type { Client } from 'pg';
import { AuthUnavailableError } from './auth';
import { CommandError, ReplayError } from './dish-command';
import { IngestionError } from './ingestion/repository';
import { withOwnerMenuTransaction } from './owner-menu';

export const artworkKey = (venue: string, sha: string) => `ingredient-artwork/${venue}/${sha}.png`;
export const artworkCandidateKey = (venue: string, id: string) =>
  `private-ingredient-candidates/${venue}/${id}.json`;
export type ArtworkStorage = {
  put(
    key: string,
    bytes: ArrayBuffer,
    options?: { onlyIf?: { etagDoesNotMatch?: string }; sha256?: string },
  ): Promise<unknown>;
  get?(key: string): Promise<{ size: number; arrayBuffer(): Promise<ArrayBuffer> } | null>;
  head?(key: string): Promise<{ uploaded?: Date | string } | null>;
};

type ArtworkApproval = Extract<ArtworkCommand, { status: 'approved' }>;
type CandidateRow = { id: string; label: string; expected_version: number; status: string };
const artworkSchedulerId = '00000000-0000-0000-0000-000000000000';
const automaticApprovalReason =
  'Automatic approval of validated decorative artwork for a published ingredient';

export async function withArtworkAutomationTransaction<T>(
  client: Client,
  venue: string,
  work: () => Promise<T>,
): Promise<T> {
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

function withArtworkReviewTransaction<T>(
  client: Client,
  actor: string | null,
  venue: string,
  work: () => Promise<T>,
) {
  return actor === null
    ? withArtworkAutomationTransaction(client, venue, work)
    : withOwnerMenuTransaction(client, actor, venue, work);
}

export function reviewedPng(input: ArtworkApproval): Uint8Array {
  const data = Buffer.from(input.pngBase64, 'base64');
  if (
    data.toString('base64') !== input.pngBase64 ||
    data.length > 1_000_000 ||
    data.length < 45 ||
    !data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    data.toString('ascii', 12, 16) !== 'IHDR' ||
    data.readUInt32BE(8) !== 13 ||
    data.readUInt32BE(16) !== data.readUInt32BE(20) ||
    data.readUInt32BE(16) < 16 ||
    data.readUInt32BE(16) > 2048 ||
    ![0, 2, 3, 4, 6].includes(data[25] ?? -1) ||
    createHash('sha256').update(data).digest('hex') !== input.sha256
  ) {
    throw new IngestionError('invalid_artwork', 400);
  }
  // Pillow preserves palette/grayscale/RGB PNGs using tRNS transparency. Accept
  // their exact reviewed bytes too; do not silently re-encode after approval.
  let hasAlpha = [4, 6].includes(data[25] ?? -1);
  let hasData = false;
  let ended = false;
  let offset = 8;
  while (offset + 12 <= data.length) {
    const length = data.readUInt32BE(offset);
    if (length > data.length - offset - 12) break;
    const chunk = data.toString('ascii', offset + 4, offset + 8);
    if (chunk === 'tRNS' && length > 0) hasAlpha = true;
    if (chunk === 'IDAT') hasData = true;
    offset += length + 12;
    if (chunk === 'IEND') {
      ended = length === 0 && offset === data.length;
      break;
    }
  }
  if (!hasAlpha || !hasData || !ended) throw new IngestionError('invalid_artwork', 400);
  // Bounds/format defense here; the operator reviews the exact hash and the
  // generator's importer performs full image decoding and alpha validation.
  return data;
}

export async function readCandidateApproval(
  storage: Pick<ArtworkStorage, 'get'> | undefined,
  venue: string,
  candidate: Pick<CandidateRow, 'id' | 'label' | 'expected_version'>,
): Promise<ArtworkApproval | null> {
  const object = await storage?.get?.(artworkCandidateKey(venue, candidate.id));
  if (!object || object.size > 1_400_000) return null;
  const bytes = await object.arrayBuffer();
  if (bytes.byteLength > 1_400_000) throw new IngestionError('invalid_candidate', 503);
  try {
    const approval = ArtworkCommandSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
    if (
      approval.status === 'approved' &&
      approval.commandId === candidate.id &&
      approval.label === candidate.label &&
      approval.expectedVersion === candidate.expected_version
    ) {
      reviewedPng(approval);
      return approval;
    }
  } catch {
    throw new IngestionError('invalid_candidate', 503);
  }
  throw new IngestionError('invalid_candidate', 503);
}

async function candidateRow(client: Client, venue: string, id: string, lock = false) {
  const result = await client.query<CandidateRow>(
    `SELECT id,label,expected_version,status FROM app_private.ingredient_artwork_generation
    WHERE tenant_id=$1 AND id=$2${lock ? ' FOR UPDATE' : ''}`,
    [venue, id],
  );
  return result.rows[0];
}

function checkCandidateApproval(input: ArtworkApproval, candidate: CandidateRow) {
  if (
    candidate.status !== 'needs_review' ||
    candidate.label !== input.label ||
    candidate.expected_version !== input.expectedVersion
  ) {
    throw new IngestionError('candidate_conflict', 409);
  }
}

async function lockArtworkLabel(client: Client, venue: string, label: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `ingredient-artwork:${venue}:${label}`,
  ]);
}

async function currentArtwork(client: Client, venue: string, label: string) {
  const current = await client.query<{ stream_id: string; version: number }>(
    'SELECT stream_id,version FROM app_private.ingredient_artwork_current WHERE tenant_id=$1 AND label=$2',
    [venue, label],
  );
  return current.rows[0];
}

export async function rejectArtworkCandidate(
  client: Client,
  actor: string,
  venue: string,
  id: string,
) {
  await withOwnerMenuTransaction(client, actor, venue, async () => {
    const candidate = await candidateRow(client, venue, id, true);
    if (!candidate) throw new IngestionError('not_found', 404);
    if (candidate.status !== 'needs_review') throw new IngestionError('candidate_conflict', 409);
    await lockArtworkLabel(client, venue, candidate.label);
    const current = await currentArtwork(client, venue, candidate.label);
    if ((current?.version ?? 0) !== candidate.expected_version)
      throw new IngestionError('candidate_conflict', 409);
    const rejected = await client.query(
      `UPDATE app_private.ingredient_artwork_generation SET status='rejected'
      WHERE tenant_id=$1 AND id=$2 AND status='needs_review'`,
      [venue, id],
    );
    if (rejected.rowCount !== 1) throw new IngestionError('candidate_conflict', 409);
  });
}

type ArtEvent = {
  tenant_id: string;
  stream_id: string;
  version: number;
  schema_version: number;
  event_type: string;
  payload: unknown;
};
export function replayArtwork(events: readonly ArtEvent[]): ArtworkState | null {
  let state: ArtworkState | null = null;
  for (const event of events) {
    const next = ArtworkStateSchema.parse(event.payload);
    if (
      event.tenant_id !== events[0]?.tenant_id ||
      event.stream_id !== events[0]?.stream_id ||
      event.schema_version !== 1 ||
      event.event_type !== 'ingredient.artwork.reviewed' ||
      event.version !== (state?.version ?? 0) + 1 ||
      next.version !== event.version ||
      (state && next.label !== state.label) ||
      (next.status === 'approved') !== (next.sha256 !== null)
    ) {
      throw new ReplayError('Invalid artwork stream');
    }
    state = next;
  }
  return state;
}

async function preflightArtworkReview(
  client: Client,
  actor: string | null,
  venue: string,
  input: ArtworkCommand,
  requestHash: string,
  requireCandidate: boolean,
): Promise<{ cached?: ArtworkState; candidate?: CandidateRow }> {
  // Use a writable transaction because authorizeStaffVenue acquires FOR SHARE
  // on app_private.staff_membership, which PostgreSQL rejects in READ ONLY mode.
  return withArtworkReviewTransaction(client, actor, venue, async () => {
    const candidate =
      input.status === 'approved' ? await candidateRow(client, venue, input.commandId) : undefined;
    if (requireCandidate && !candidate) throw new IngestionError('not_found', 404);
    const receipt = await client.query<{ request_hash: string; result: unknown }>(
      'SELECT request_hash,result FROM app_private.es_command WHERE tenant_id=$1 AND actor_id=$2 AND idempotency_key=$3',
      [venue, actor ?? artworkSchedulerId, input.commandId],
    );
    if (receipt.rows[0]) {
      if (receipt.rows[0].request_hash !== requestHash)
        throw new CommandError('command_conflict', 409);
      const cached = ArtworkStateSchema.parse(receipt.rows[0].result);
      return { cached };
    }
    if (candidate && input.status === 'approved') checkCandidateApproval(input, candidate);
    const current = await currentArtwork(client, venue, input.label);
    if ((current?.version ?? 0) !== input.expectedVersion)
      throw new CommandError('version_conflict', 409);
    return candidate ? { candidate } : {};
  });
}

async function uploadImmutableArtwork(
  storage: ArtworkStorage,
  venue: string,
  sha256: string,
  bytes: Uint8Array,
): Promise<void> {
  const key = artworkKey(venue, sha256);
  const putResult = await storage.put(key, Uint8Array.from(bytes).buffer, {
    onlyIf: { etagDoesNotMatch: '*' },
    sha256,
  });
  if (putResult === null) {
    if (!storage.get) throw new AuthUnavailableError();
    const existing = await storage.get(key);
    if (!existing || existing.size > 1_000_000) throw new AuthUnavailableError();
    const existingBytes = await existing.arrayBuffer();
    if (
      existingBytes.byteLength > 1_000_000 ||
      createHash('sha256').update(new Uint8Array(existingBytes)).digest('hex') !== sha256
    ) {
      throw new AuthUnavailableError();
    }
    // Refresh the R2 uploaded timestamp for the verified immutable content so
    // scheduled cleanup treats this re-approved object as in-flight until Phase C commits.
    await storage.put(key, Uint8Array.from(bytes).buffer, { sha256 });
  }
}

function artworkReviewMetadata(input: ArtworkCommand) {
  const { pngBase64: _bytes, ...metadata } = { pngBase64: undefined, ...input };
  return metadata;
}

function artworkReviewHash(metadata: ReturnType<typeof artworkReviewMetadata>) {
  return createHash('sha256')
    .update(JSON.stringify({ type: 'ingredient.artwork.review', ...metadata }))
    .digest('hex');
}

export async function reviewArtwork(
  client: Client,
  actor: string,
  venue: string,
  raw: ArtworkCommand,
  storage: ArtworkStorage,
  requireCandidate = false,
): Promise<ArtworkState> {
  return commitArtworkReview(client, actor, venue, raw, storage, requireCandidate);
}

/** Internal scheduler only. The stored image must match a published ingredient. */
export async function approvePublishedArtwork(
  client: Client,
  venue: string,
  candidate: Pick<CandidateRow, 'id' | 'label' | 'expected_version'>,
  publishedLabels: ReadonlySet<string>,
  storage: ArtworkStorage,
): Promise<ArtworkState | null> {
  if (!publishedLabels.has(candidate.label)) return null;
  const approval = await readCandidateApproval(storage, venue, candidate);
  if (!approval) throw new IngestionError('invalid_candidate', 503);
  return commitArtworkReview(client, null, venue, approval, storage, true);
}

async function commitArtworkReview(
  client: Client,
  actor: string | null,
  venue: string,
  raw: ArtworkCommand,
  storage: ArtworkStorage,
  requireCandidate: boolean,
): Promise<ArtworkState> {
  const input = ArtworkCommandSchema.parse(raw);
  const bytes = input.status === 'approved' ? reviewedPng(input) : null;
  const candidateMetadata = artworkReviewMetadata(input);
  const metadata =
    actor === null ? { ...candidateMetadata, reason: automaticApprovalReason } : candidateMetadata;
  const hash = artworkReviewHash(metadata);

  // Phase A: Preflight auth, idempotency, and expectedVersion without holding a write tx.
  const { cached, candidate } = await preflightArtworkReview(
    client,
    actor,
    venue,
    input,
    hash,
    requireCandidate,
  );
  if (cached) return cached;

  if (candidate) {
    const preview = await readCandidateApproval(storage, venue, candidate);
    if (!preview) throw new IngestionError('invalid_candidate', 503);
    if (artworkReviewHash(artworkReviewMetadata(preview)) !== artworkReviewHash(candidateMetadata))
      throw new IngestionError('candidate_conflict', 409);
  }

  // Phase B: Upload immutable content-addressed bytes outside any PostgreSQL transaction.
  if (bytes && input.status === 'approved') {
    await uploadImmutableArtwork(storage, venue, input.sha256, bytes);
  }

  // Phase C: Short write transaction revalidating auth, idempotency, and expectedVersion.
  const commandActor = actor ?? artworkSchedulerId;
  return withArtworkReviewTransaction(client, actor, venue, async () => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `command:${venue}:${commandActor}:${input.commandId}`,
    ]);
    const receipt = await client.query<{ request_hash: string; result: unknown }>(
      'SELECT request_hash,result FROM app_private.es_command WHERE tenant_id=$1 AND actor_id=$2 AND idempotency_key=$3',
      [venue, commandActor, input.commandId],
    );
    if (receipt.rows[0]) {
      if (receipt.rows[0].request_hash !== hash) throw new CommandError('command_conflict', 409);
      return ArtworkStateSchema.parse(receipt.rows[0].result);
    }
    if (input.status === 'approved') {
      // Rejection takes this same row lock before checking the artwork version.
      const locked = await candidateRow(client, venue, input.commandId, true);
      if (Boolean(locked) !== Boolean(candidate))
        throw new IngestionError('candidate_conflict', 409);
      if (locked) checkCandidateApproval(input, locked);
    }
    await lockArtworkLabel(client, venue, input.label);
    if (input.status === 'approved') {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `ingredient-artwork-blob:${venue}:${input.sha256}`,
      ]);
    }
    const current = await currentArtwork(client, venue, input.label);
    if ((current?.version ?? 0) !== input.expectedVersion)
      throw new CommandError('version_conflict', 409);
    if (bytes && input.status === 'approved') {
      // GC may have deleted Phase B's object while we waited for this blob lock.
      // Repair under the transaction lock; pooled connections cannot use session locks.
      await uploadImmutableArtwork(storage, venue, input.sha256, bytes);
    }
    const stream = current?.stream_id ?? randomUUID();
    const state: ArtworkState = {
      label: input.label,
      version: input.expectedVersion + 1,
      status: input.status,
      sha256: input.status === 'approved' ? input.sha256 : null,
    };
    const event = randomUUID();
    await client.query(
      `INSERT INTO app_private.es_event(id,tenant_id,stream_type,stream_id,version,schema_version,event_type,payload,metadata)
      VALUES($1,$2,'ingredient_artwork',$3,$4,1,'ingredient.artwork.reviewed',$5::jsonb,$6::jsonb)`,
      [
        event,
        venue,
        stream,
        state.version,
        JSON.stringify(state),
        JSON.stringify({
          actorId: actor,
          ...metadata,
          ...(actor === null ? { source: 'ingredient_artwork_automation' } : {}),
        }),
      ],
    );
    await client.query(
      `INSERT INTO app_private.ingredient_artwork_current(tenant_id,label,stream_id,version,status,sha256)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,label) DO UPDATE SET version=$4,status=$5,sha256=$6`,
      [venue, state.label, stream, state.version, state.status, state.sha256],
    );
    await client.query(
      `INSERT INTO app_private.es_command(id,tenant_id,actor_id,command_type,idempotency_key,payload,request_hash,result)
      VALUES($1,$2,$3,'ingredient.artwork.review',$4,$5::jsonb,$6,$7::jsonb)`,
      [
        randomUUID(),
        venue,
        commandActor,
        input.commandId,
        JSON.stringify(metadata),
        hash,
        JSON.stringify(state),
      ],
    );
    await client.query(
      `INSERT INTO app_private.outbox(id,tenant_id,event_id,topic,payload)
      VALUES($1,$2,$3,'ingredient.artwork.reviewed',$4::jsonb)`,
      [randomUUID(), venue, event, JSON.stringify(state)],
    );
    return state;
  });
}

export async function readArtwork(
  client: Client,
  venue: string,
  labels: string[],
): Promise<ArtworkState[]> {
  await client.query('BEGIN READ ONLY');
  try {
    await client.query("SET LOCAL statement_timeout = '5s'");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [venue]);
    const result = await client.query(
      'SELECT label,version,status,sha256 FROM app_private.ingredient_artwork_current WHERE tenant_id=$1 AND label=ANY($2::text[])',
      [venue, labels],
    );
    const states = result.rows.map((r) => ArtworkStateSchema.parse(r));
    await client.query('COMMIT');
    return states;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
