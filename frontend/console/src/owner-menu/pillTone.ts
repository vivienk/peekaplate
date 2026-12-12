/** Colour meaning for the Menu table's Status and 2.5D Preview pills; the text label stays. */
export type PillTone = 'review' | 'approved' | 'error' | 'neutral';

/** Draft review_status (api.ts DishDraft) to tone. superseded and unknown stay neutral. */
export function dishStatusTone(status: string | null | undefined): PillTone {
  switch (status) {
    case 'pending':
    case 'edited':
    case 'needs_review':
      return 'review';
    case 'accepted':
    case 'verified':
    case 'approved':
      return 'approved';
    case 'rejected':
    case 'failed':
    case 'error':
      return 'error';
    default:
      return 'neutral';
  }
}

/**
 * 2.5D preview state to tone: the dish editor's portionReview statuses (processing,
 * needs_review + approved flag, failed) and the Menu table's 'review_in_dish' label.
 */
export function portionTone(status: string | null | undefined, approved = false): PillTone {
  switch (status) {
    case 'needs_review':
      return approved ? 'approved' : 'review';
    case 'review_in_dish':
    case 'queued':
    case 'processing':
    case 'generating':
      return 'review';
    case 'approved':
    case 'ready':
      return 'approved';
    case 'failed':
    case 'timed_out':
    case 'error':
      return 'error';
    default:
      return 'neutral';
  }
}
