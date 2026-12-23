import { expect, it } from 'vitest';
import type { DishDraft } from '../owner-menu/api';
import { JOB, reviewSession } from '../owner-menu/fixtures.test-helpers';
import { menuSnapshot } from './menu-snapshot';

const draft = {
  id: '11111111-1111-4111-8111-111111111111',
  origin: 'manual',
  review_status: 'pending',
  verification_status: 'verified',
  manual_fields: { name: 'Rice', category: 'Sides', priceAmount: '0', priceCurrency: 'USD' },
} as DishDraft;

it('unlocks from persisted verification, not the presence of drafts or local review checks', () => {
  expect(menuSnapshot('venue', [], {}, false).verified).toBe(false);
  expect(menuSnapshot('venue', [draft], {}, false).verified).toBe(true);
  expect(
    menuSnapshot('venue', [{ ...draft, verification_status: 'not_verified' }], {}, false).verified,
  ).toBe(false);
  expect(menuSnapshot('venue', [draft], {}, true).verified).toBe(false);
});

it('excludes removed/rejected drafts and keeps actual zero prices', () => {
  const result = menuSnapshot(
    'venue',
    [
      draft,
      { ...draft, id: 'removed', removed_at: '2026-11-17' },
      { ...draft, id: 'rejected', review_status: 'rejected' },
    ],
    {},
    false,
  );
  expect(result.dishes).toEqual([
    { id: draft.id, name: 'Rice', category: 'Sides', priceLabel: '$0.00' },
  ]);
});

it('does not turn absent or invalid prices into zero', () => {
  expect(
    menuSnapshot('venue', [{ ...draft, manual_fields: { name: 'Rice' } }], {}, false).dishes[0]
      ?.priceLabel,
  ).toBe('Price not set');
});

it('LT-08: shows saved corrections without a review session, and the session once Menu opens it', () => {
  const session = reviewSession();
  const item = session.items[0]!;
  const extracted = {
    id: '22222222-2222-4222-8222-222222222222',
    job_id: JOB,
    candidate_id: item.candidate.candidate_id,
    origin: 'extracted',
    review_status: 'pending',
    verification_status: 'verified',
    name: 'EXTRACTED SOUP',
    category: 'STARTERS',
    description: null,
    price_amount: '7.00',
    price_currency: 'USD',
    ingredients: null,
    review_corrections: { name: 'Owner soup', category: 'Soups', price_amount: '9.00' },
  } as DishDraft;
  expect(menuSnapshot('venue', [extracted], {}, false).dishes).toEqual([
    { id: extracted.id, name: 'Owner soup', category: 'Soups', priceLabel: '$9.00' },
  ]);
  expect(
    menuSnapshot('venue', [{ ...extracted, review_corrections: null }], {}, false).dishes[0],
  ).toMatchObject({ name: 'EXTRACTED SOUP', category: 'STARTERS', priceLabel: '$7.00' });
  // With the session open, Menu's own resolution is used, not the list copy.
  expect(menuSnapshot('venue', [extracted], { [JOB]: session }, false).dishes[0]?.name).toBe(
    item.effective.name,
  );
});
