import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OwnerMenuApiError } from '../owner-menu/api';
import { DishEditor } from '../owner-menu/DishEditor';
import { emptyManualDish } from '../owner-menu/dishForm';
import { approvePortionErrorMessage } from './OwnerMenuWorkspace';

const noop = () => {};

describe('approvePortionErrorMessage (LT-12)', () => {
  it('maps surface_review_required 409 into the 2.5D card message without triggering the saved-data banner', () => {
    const message = approvePortionErrorMessage(
      new OwnerMenuApiError(409, 'surface_review_required'),
    );
    expect(message).toBe('Check the depth surface, then approve.');

    const html = renderToStaticMarkup(
      <DishEditor
        value={emptyManualDish()}
        onChange={noop}
        onSave={noop}
        onCancel={noop}
        error={null}
        portionReview={{ status: 'unavailable', message: message! }}
      />,
    );
    expect(html).toContain('Check the depth surface, then approve.');
    expect(html).not.toContain('Saved data changed');
  });

  it('maps stale_portion_review and portion_not_ready 409 errors', () => {
    expect(approvePortionErrorMessage(new OwnerMenuApiError(409, 'stale_portion_review'))).toBe(
      'This preview changed. Reopen the dish to see the latest one.',
    );
    expect(approvePortionErrorMessage(new OwnerMenuApiError(409, 'portion_not_ready'))).toBe(
      'The preview is not ready yet.',
    );
  });

  it('returns null for other errors so generic workspace handling applies', () => {
    expect(approvePortionErrorMessage(new OwnerMenuApiError(409, 'version_conflict'))).toBeNull();
    expect(
      approvePortionErrorMessage(new OwnerMenuApiError(503, 'service_unavailable')),
    ).toBeNull();
    expect(
      approvePortionErrorMessage(new OwnerMenuApiError(500, 'surface_review_required')),
    ).toBeNull();
    expect(approvePortionErrorMessage(new Error('network'))).toBeNull();
  });
});
