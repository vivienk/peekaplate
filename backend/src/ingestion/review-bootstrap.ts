import { ReviewCandidateResultSchema } from '@peekaplate/contracts';
import type { Client } from 'pg';
import { withOwnerMenuTransaction } from '../owner-menu';
import {
  type ReviewArtifactReader,
  reviewInputFromReport,
  verifyReviewArtifact,
} from '../review-artifact';
import { upsertExtractionReviewSession } from '../review-command';
import { isWebsiteMenuSourceKind, structuredHtmlReviewResult } from './html-menu';
import { type DishDraftRow, getIngestionJob, IngestionError } from './repository';

export async function bootstrapMenuReview(
  client: Client,
  actor: string,
  venue: string,
  jobId: string,
  commandId: string,
  read: ReviewArtifactReader,
  appEnv: string | undefined,
  recoverDraftId?: string,
) {
  const job = await withOwnerMenuTransaction(client, actor, venue, () =>
    getIngestionJob(client, venue, jobId, { inTransaction: true }),
  );
  if (!job) throw new IngestionError('job_not_found', 404);
  // HTML drafts are stored with their source text and immutable
  // source hash at intake. Only the backend constructs candidate originals.
  // Upsert enforces the same completed job + source hash + report-key binding
  // used by the Python producer; no user-provided candidates are trusted.
  const provenance = job.source_provenance as Record<string, unknown> | null;
  if (job.source_type === 'url' && isWebsiteMenuSourceKind(provenance?.kind)) {
    if (!job.result_storage_key) throw new IngestionError('review_not_ready', 409);
    const drafts = await withOwnerMenuTransaction(client, actor, venue, async () => {
      const result = await client.query<DishDraftRow>(
        `SELECT * FROM app_private.dish_drafts
         WHERE tenant_id=$1 AND job_id=$2 AND review_status != 'superseded'
         ORDER BY draft_index`,
        [venue, jobId],
      );
      return result.rows;
    });
    const input = {
      commandId,
      jobId,
      extractionResult: ReviewCandidateResultSchema.parse(structuredHtmlReviewResult(job, drafts)),
    };
    return upsertExtractionReviewSession(client, actor, venue, input, {
      jobReportKey: job.result_storage_key,
    });
  }
  const recovering =
    job.status === 'cancelled' &&
    recoverDraftId !== undefined &&
    (job.source_type === 'photo' || job.source_type === 'pdf');
  if ((!recovering && !['complete', 'incomplete'].includes(job.status)) || !job.result_storage_key)
    throw new IngestionError('review_not_ready', 409);
  const pattern = new RegExp(
    `^reports/${venue}/${jobId}/attempts/[0-9a-f-]{36}/extraction\\.json$`,
  );
  if (!pattern.test(job.result_storage_key))
    throw new IngestionError('artifact_scope_mismatch', 409);
  const object = await read(job.result_storage_key);
  if (!object || object.size < 1 || object.size > 24_000_000)
    throw new IngestionError('artifact_unavailable', 503);
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.length !== object.size) throw new IngestionError('artifact_scope_mismatch', 409);
  let report: unknown;
  try {
    report = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    throw new IngestionError('artifact_scope_mismatch', 409);
  }
  const input = reviewInputFromReport(report, jobId, commandId);
  if (Buffer.byteLength(JSON.stringify(input.extractionResult), 'utf8') > 524_288)
    throw new IngestionError('review_batch_too_large', 413);
  if (
    input.extractionResult.source.sha256 !== job.source_hash ||
    input.extractionResult.status !== (recovering ? 'incomplete' : job.status)
  )
    throw new IngestionError('artifact_scope_mismatch', 409);
  // Reuse an existing producer-bound payload so historical optional-null formatting stays stable.
  const sessions = await withOwnerMenuTransaction(client, actor, venue, async () =>
    client.query<{ payload: unknown }>(
      `SELECT payload FROM app_private.extraction_review_session WHERE tenant_id=$1 AND job_id=$2 AND private_artifact_key=$3 AND private_artifact_sha256=$4`,
      [venue, jobId, input.privateArtifactRef!.key, input.privateArtifactRef!.sha256],
    ),
  );
  if (sessions.rows.length > 1) throw new IngestionError('ambiguous_review_session', 409);
  if (sessions.rows[0])
    input.extractionResult = ReviewCandidateResultSchema.parse(sessions.rows[0].payload);
  await verifyReviewArtifact({ appEnv, venueId: venue, input, read });
  return upsertExtractionReviewSession(client, actor, venue, input, {
    jobReportKey: job.result_storage_key,
    ...(recovering ? { recoverDraftId } : {}),
  });
}
