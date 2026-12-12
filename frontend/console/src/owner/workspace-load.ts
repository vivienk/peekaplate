import type {
  ExtractionReviewSessionResponse,
  RestaurantProfile,
  RestaurantSetup,
} from '@peekaplate/contracts';
import { type DishDraft, type MenuJob, OwnerMenuApiError } from '../owner-menu/api';

// OL-1: the owner workspace used to read profile+setup, then jobs, then drafts, then one
// review session per extracted job, all in series (~17 s on production). Independent reads now
// run together, and review sessions no longer gate the first paint of Overview/Setup.

type BaseClient = {
  readProfile(venueId: string): Promise<RestaurantProfile | null>;
  readSetup(venueId: string): Promise<RestaurantSetup>;
  listJobs(venueId: string): Promise<MenuJob[]>;
  listDrafts(venueId: string): Promise<DishDraft[]>;
};
type SessionClient = {
  openReviewSession(
    venueId: string,
    jobId: string,
    commandId: string,
  ): Promise<ExtractionReviewSessionResponse>;
};

const isAuthFailure = (reason: unknown): reason is OwnerMenuApiError =>
  reason instanceof OwnerMenuApiError && (reason.status === 401 || reason.status === 403);

export type WorkspaceBase = {
  // null when either metadata read failed for a reason other than access.
  metadata: [RestaurantProfile | null, RestaurantSetup] | null;
  jobs: MenuJob[];
  drafts: DishDraft[];
};

/**
 * Profile and setup are read while jobs and then drafts load. Jobs still precede drafts (#207:
 * a terminal job status must never be paired with an earlier draft snapshot). An access denial
 * from any read is rethrown; a profile/setup outage only drops the metadata.
 */
export async function readWorkspaceBase(
  client: BaseClient,
  venueId: string,
): Promise<WorkspaceBase> {
  const metadataRead = Promise.allSettled([client.readProfile(venueId), client.readSetup(venueId)]);
  const menuRead = client.listJobs(venueId).then(async (jobs) => ({
    jobs,
    drafts: await client.listDrafts(venueId),
  }));
  const [settled, menu] = await Promise.allSettled([metadataRead, menuRead]);
  // allSettled itself never rejects.
  const [profileRead, setupRead] = settled.status === 'fulfilled' ? settled.value : [];
  for (const result of [profileRead, setupRead])
    if (result?.status === 'rejected' && isAuthFailure(result.reason)) throw result.reason;
  if (menu.status === 'rejected') throw menu.reason;
  return {
    metadata:
      profileRead?.status === 'fulfilled' && setupRead?.status === 'fulfilled'
        ? [profileRead.value, setupRead.value]
        : null,
    ...menu.value,
  };
}

/** Extracted, still-relevant drafts name the jobs whose review sessions the workspace needs. */
export function reviewJobIds(drafts: readonly DishDraft[], jobs: readonly MenuJob[]) {
  const ids: string[] = [];
  let unavailable = false;
  for (const jobId of new Set(
    drafts
      .filter(
        (draft) =>
          draft.origin !== 'manual' &&
          draft.review_status !== 'superseded' &&
          draft.review_status !== 'rejected',
      )
      .map((draft) => draft.job_id),
  )) {
    if (!jobId) continue;
    const job = jobs.find((item) => item.id === jobId);
    if (job && !['complete', 'incomplete'].includes(job.status)) unavailable = true;
    else ids.push(jobId);
  }
  return { ids, unavailable };
}

export const REVIEW_SESSION_CONCURRENCY = 4;

/**
 * Opens the review sessions with at most `limit` requests in flight. Any non-access failure
 * marks reviews unavailable and keeps the others; the first access denial stops new requests and
 * is rethrown once the in-flight ones settle. `isCurrent` stops issuing after a newer read.
 */
export async function openReviewSessions(
  client: SessionClient,
  venueId: string,
  jobIds: readonly string[],
  commandFor: (jobId: string) => string,
  isCurrent: () => boolean = () => true,
  limit = REVIEW_SESSION_CONCURRENCY,
): Promise<{ reviews: Record<string, ExtractionReviewSessionResponse>; unavailable: boolean }> {
  const reviews: Record<string, ExtractionReviewSessionResponse> = {};
  let unavailable = false;
  let denied: OwnerMenuApiError | null = null;
  let next = 0;
  const worker = async () => {
    while (next < jobIds.length && !denied && isCurrent()) {
      const jobId = jobIds[next++] as string;
      try {
        reviews[jobId] = await client.openReviewSession(venueId, jobId, commandFor(jobId));
      } catch (reason) {
        if (isAuthFailure(reason)) denied ??= reason;
        else unavailable = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), jobIds.length) }, worker));
  if (denied) throw denied;
  return { reviews, unavailable };
}
