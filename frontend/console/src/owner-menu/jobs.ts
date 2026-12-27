import { type PortionFailureReason, parsePortionFailureReason } from '@peekaplate/contracts';
// FE-06.2: one processing state for Screen 8 from the stored job states of an upload group. It
// reports counts only: the API gives no provider progress, so there is no percentage or timer.
import { type MenuJob, OwnerMenuApiError } from './api';

export type MenuProcessingPhase =
  // Some files still have to be sent before extraction can start.
  | 'uploading'
  // Every file is in and at least one job is still queued or running.
  | 'processing'
  // Every job finished with dishes to review.
  | 'ready'
  // Finished, but at least one job is incomplete or failed while others produced dishes.
  | 'partial'
  // Finished with no dishes to review.
  | 'empty'
  // Every unfinished job failed (offer Retry or manual entry).
  | 'failed'
  // The owner cancelled the whole menu.
  | 'cancelled';

export type MenuProcessingState = {
  phase: MenuProcessingPhase;
  total: number;
  uploaded: number;
  finished: number;
  draftCount: number;
  // Jobs that can be retried (failed or incomplete, attempts left).
  retryable: string[];
  // Jobs whose dishes can be reviewed (complete or incomplete with drafts).
  reviewable: string[];
  errorCodes: string[];
};

const FINISHED = new Set<MenuJob['status']>(['complete', 'incomplete', 'failed', 'cancelled']);

export function menuProcessingState(jobs: readonly MenuJob[]): MenuProcessingState {
  const ordered = [...jobs].sort((a, b) => (a.upload_index ?? 0) - (b.upload_index ?? 0));
  const live = ordered.filter((job) => job.status !== 'cancelled');
  const uploaded = live.filter((job) => job.source_uploaded !== false).length;
  const finished = ordered.filter((job) => FINISHED.has(job.status)).length;
  const draftCount = live.reduce((sum, job) => sum + Math.max(0, job.draft_count), 0);
  const reviewable = live
    .filter(
      (job) => (job.status === 'complete' || job.status === 'incomplete') && job.draft_count > 0,
    )
    .map((job) => job.id);
  const retryable = live
    .filter(
      (job) =>
        (job.status === 'failed' || job.status === 'incomplete') &&
        job.attempt_count < job.max_attempts,
    )
    .map((job) => job.id);
  const errorCodes = [...new Set(live.flatMap((job) => (job.error_code ? [job.error_code] : [])))];

  let phase: MenuProcessingPhase;
  if (ordered.length === 0) phase = 'processing';
  else if (live.length === 0) phase = 'cancelled';
  else if (uploaded < live.length) phase = 'uploading';
  else if (live.some((job) => !FINISHED.has(job.status))) phase = 'processing';
  else if (draftCount === 0 && live.some((job) => ['failed', 'incomplete'].includes(job.status)))
    phase = 'failed';
  else if (draftCount === 0) phase = 'empty';
  else if (live.some((job) => job.status !== 'complete')) phase = 'partial';
  else phase = 'ready';

  return {
    phase,
    total: live.length,
    uploaded,
    finished,
    draftCount,
    retryable,
    reviewable,
    errorCodes,
  };
}

export const PROCESSING_CANCELLED =
  'Processing cancelled. Previously saved dishes remain available.';

/** What Cancel really did: a source can finish before the request reaches the server (#378). */
export function cancelOutcomeMessage(
  cancelled: number,
  finishedFirst: number,
  dishesFound: boolean,
): string {
  if (!finishedFirst) return PROCESSING_CANCELLED;
  const dishes = dishesFound
    ? 'The dishes it found are saved as drafts for your review.'
    : 'No dishes were added.';
  return cancelled
    ? `Processing cancelled, but part of your menu had already finished. ${dishes}`
    : `Processing finished before it could be cancelled. ${dishes}`;
}

// Screen copy for the API's error codes. Unknown codes fall back to a generic message rather
// than showing the raw code.
const ERROR_COPY: Record<string, string> = {
  extraction_failed:
    'The source could not be fully extracted. Try another source or add dishes manually.',
  provider_call_budget_exhausted:
    'The extraction limit has been reached. Add dishes manually or contact your administrator.',
  menu_file_link_required:
    'That page is not a single menu file. Paste a direct link to the PDF or image instead.',
  invalid_source_url: 'Enter a valid public web address starting with http:// or https://.',
  ssrf_destination_prohibited:
    'This web address cannot be accessed. Use a public restaurant website or menu file URL.',
  url_access_denied:
    'We could not access that link because the website blocked or restricted it. Check that it is public, or upload a PDF or photos instead.',
  url_fetch_timeout:
    'The website took too long to respond. Try again, or upload a PDF or photos instead.',
  url_fetch_failed:
    'We could not load that web address. Check the link and try again, or upload a PDF or photos instead.',
  url_source_too_large: 'That page or file is too large. Try a smaller menu file or upload photos.',
  invalid_upload_format: 'The file could not be read as a valid PDF, JPEG, or PNG.',
  body_too_large: 'Each file must be 12 MB or smaller.',
  pdf_page_limit: 'This PDF has more than 10 pages. Upload a shorter PDF or a few photos.',
  invalid_pdf: 'This PDF could not be read. Try another file or add the dishes by hand.',
  file_too_large: 'Each file must be 12 MB or smaller.',
  unsupported_media_type: 'Use a PDF, or JPEG/PNG photos.',
  invalid_upload_selection: 'Choose one PDF, or one to five photos.',
  forbidden: 'You do not have permission to edit this restaurant’s menu.',
  unauthorized: 'Your session has ended. Sign in again to continue.',
  version_conflict: 'This dish changed somewhere else. Reload it to see the latest version.',
  network: 'You appear to be offline. Check your connection and try again.',
  timeout: 'The server did not answer in time. Check the job status, then try again.',
};

export function errorMessage(code: string): string {
  return ERROR_COPY[code] ?? 'Something went wrong. Try again, or add the dishes by hand.';
}

/** Request failures are not evidence that the processor failed. */
export function portionFailureMessage(
  reason: unknown,
  operation: 'load' | 'generate' = 'generate',
): string {
  const retained = ' Your unsaved edits are still here. The original photo is retained.';
  if (reason instanceof OwnerMenuApiError) {
    if (reason.status === 409) {
      return (
        'The saved preview changed. Retry loading the latest preview without changing your edits.' +
        retained
      );
    }
    if (reason.status === 401 || reason.status === 403) {
      return 'We could not access the preview. Keep this tab open to preserve your edits and check your sign-in and restaurant access in another tab.';
    }
    if (reason.code === 'timeout' && operation === 'generate') {
      return (
        '2.5D preview is still processing or timed out waiting for a response. Please try again by loading the saved preview before generating again.' +
        retained
      );
    }
  }
  return (
    (operation === 'load'
      ? 'We could not load the saved 2.5D preview. Retry loading it without generating again.'
      : 'We could not confirm whether 2.5D generation completed. Retry loading the saved preview before generating again.') +
    retained
  );
}

const PORTION_PROCESSING_FAILURES: Record<PortionFailureReason, string> = {
  angle_normalization_unavailable:
    'We could not create the three-quarter reference. The angle-generation step is unavailable or returned an unusable image.',
  automatic_cutout_unavailable: 'We could not remove the background from the reference image.',
  invalid_mask: 'Background removal returned an unusable mask.',
  composition_subject_clipped:
    'The composed image was rejected because the food or serving vessel touches an image edge.',
  cutout_requires_visible_subject_and_transparent_background:
    'Background removal did not produce a visible dish with a transparent background.',
  depth_estimation_unavailable:
    'The reference image was prepared, but we could not estimate its depth for interactive 2.5D.',
  delivery_budget_exceeded: 'The composed preview could not fit within the supported asset size.',
  processing_failed:
    'We couldn’t generate the three-quarter 2.5D preview. The specific reason was not recorded for this attempt.',
  angle_budget_exhausted:
    'Daily 2.5D limit reached. Generation resets at 00:00 UTC; try again after that.',
  angle_retry_limit:
    'Retry limit reached for this photo today. Try again after 00:00 UTC, or upload a different photo.',
  angle_attempt_unavailable:
    'The previous 2.5D attempt for this photo could not be confirmed, so it was not repeated to avoid a second charge. Try again later, or upload a different photo.',
  processor_busy:
    'The 2.5D service stayed busy with other previews for over a minute and a half. Try again in a few minutes.',
  processing_timeout: '2.5D generation took longer than the 5-minute limit. Try again.',
  processing_interrupted:
    '2.5D generation stopped before it finished, for example because the page was closed or reloaded. Generate again; a reference that was already created is reused at no extra cost.',
  service_unavailable: 'The 2.5D service is unavailable right now. Try again later.',
};
// Owner copy for a failed attempt. The reason is an allowlisted code, never provider text.
export function portionProcessingFailureMessage(reason: unknown): string {
  return (
    'Last attempt failed: ' +
    PORTION_PROCESSING_FAILURES[parsePortionFailureReason(reason)] +
    ' Your original photo is retained. Your unsaved edits are still here.'
  );
}
