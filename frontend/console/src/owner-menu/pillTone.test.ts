import { describe, expect, it } from 'vitest';
import type { DishDraft } from './api';
import { dishStatusTone, type PillTone, portionTone } from './pillTone';

describe('dishStatusTone', () => {
  // Every DishDraft review_status must have an explicit expectation.
  const draftStatuses: Record<DishDraft['review_status'], PillTone> = {
    pending: 'review',
    edited: 'review',
    accepted: 'approved',
    rejected: 'error',
    superseded: 'neutral',
  };

  it.each(Object.entries(draftStatuses))('maps draft status %s to %s', (status, tone) => {
    expect(dishStatusTone(status)).toBe(tone);
  });

  it.each([
    ['needs_review', 'review'],
    ['verified', 'approved'],
    ['approved', 'approved'],
    ['failed', 'error'],
    ['error', 'error'],
  ] as const)('maps status alias %s to %s', (status, tone) => {
    expect(dishStatusTone(status)).toBe(tone);
  });

  it.each([undefined, null, '', 'unknown', 'PENDING'])('keeps %s neutral', (status) => {
    expect(dishStatusTone(status)).toBe('neutral');
  });
});

describe('portionTone', () => {
  it.each([
    ['review_in_dish', 'review'],
    ['queued', 'review'],
    ['processing', 'review'],
    ['generating', 'review'],
    ['needs_review', 'review'],
    ['approved', 'approved'],
    ['ready', 'approved'],
    ['failed', 'error'],
    ['timed_out', 'error'],
    ['error', 'error'],
  ] as const)('maps 2.5D state %s to %s', (status, tone) => {
    expect(portionTone(status)).toBe(tone);
  });

  it('treats an approved needs_review preview as approved', () => {
    expect(portionTone('needs_review', true)).toBe('approved');
    expect(portionTone('failed', true)).toBe('error');
  });

  it.each([undefined, null, '', 'unknown'])('keeps %s neutral', (status) => {
    expect(portionTone(status)).toBe('neutral');
  });
});
