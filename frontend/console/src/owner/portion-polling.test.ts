import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOwnerMenuClient, PORTION_TIMEOUT_MS } from '../owner-menu/api';
import {
  clearAcceptedGeneratedPortion,
  hasAcceptedGeneratedPortion,
  markAcceptedGeneratedPortion,
  PORTION_POLL_INTERVAL_MS,
  PORTION_POLL_LIMIT_MS,
  pollPortionReview,
  resolveReopenedPortionRead,
} from './OwnerMenuWorkspace';

const API_BASE = ['https:', '', 'peekaplate-api-staging.vxkong.workers.dev'].join('/');
const VENUE = '11111111-1111-4111-8111-111111111111';
const DRAFT = '22222222-2222-4222-8222-222222222222';
const PHOTO = '33333333-3333-4333-8333-333333333333';
const REVIEW_TOKEN = 'a'.repeat(64);

function portionBody(
  status: 'processing' | 'needs_review' | 'failed',
  extra: Record<string, unknown> = {},
) {
  return {
    portionReview: {
      status,
      dish_id: DRAFT,
      draft_revision_id: PHOTO,
      reviewToken: status === 'needs_review' ? REVIEW_TOKEN : null,
      approved: false,
      ...extra,
    },
  };
}

describe('portion 202 acceptance and polling', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses a 3s poll interval and 340s client limit', () => {
    expect(PORTION_POLL_INTERVAL_MS).toBe(3_000);
    expect(PORTION_POLL_LIMIT_MS).toBe(340_000);
    expect(PORTION_POLL_LIMIT_MS).toBe(PORTION_TIMEOUT_MS);
  });

  it('accepts HTTP 202 processing from POST /portion and polls GET /portion every 3s until terminal', async () => {
    vi.useFakeTimers();
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(portionBody('processing'), { status: 202 }))
      .mockResolvedValueOnce(Response.json(portionBody('processing'), { status: 200 }))
      .mockResolvedValueOnce(Response.json(portionBody('needs_review'), { status: 200 }));
    const client = createOwnerMenuClient({
      baseUrl: API_BASE,
      getToken: async () => 'synthetic-token',
      fetch: send,
    });

    const accepted = await client.generateDraftPortion(VENUE, DRAFT, PHOTO);
    expect(accepted).toEqual({
      status: 'processing',
      approved: false,
      hasRelief: false,
      reviewToken: undefined,
    });

    const onProcessing = vi.fn();
    const controller = new AbortController();
    const pending = pollPortionReview({
      first: accepted,
      read: () => client.readDraftPortion(VENUE, DRAFT, PHOTO, true),
      onProcessing,
      signal: controller.signal,
    });

    expect(onProcessing).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2_999);
    expect(send).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);
    expect(onProcessing).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(3_000);
    await expect(pending).resolves.toMatchObject({
      status: 'needs_review',
      reviewToken: REVIEW_TOKEN,
    });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('resumes polling every 3s when reopening a dish already in processing state', async () => {
    vi.useFakeTimers();
    const read = vi
      .fn<() => Promise<{ status: 'processing' | 'failed'; failureReason?: string } | null>>()
      .mockResolvedValueOnce({ status: 'processing' })
      .mockResolvedValueOnce({ status: 'failed', failureReason: 'segmentation_timeout' });
    const onProcessing = vi.fn();
    const controller = new AbortController();

    const pending = pollPortionReview({
      read,
      onProcessing,
      signal: controller.signal,
    });

    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(1);
    expect(onProcessing).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(3_000);
    await expect(pending).resolves.toEqual({
      status: 'failed',
      failureReason: 'segmentation_timeout',
    });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('stops polling once the 340s ceiling is reached', async () => {
    vi.useFakeTimers();
    const read = vi.fn(async () => ({ status: 'processing' as const }));
    const controller = new AbortController();

    const pending = pollPortionReview({
      first: { status: 'processing' as const },
      read,
      signal: controller.signal,
    });

    await vi.advanceTimersByTimeAsync(340_000);
    await expect(pending).resolves.toEqual({ status: 'processing' });
    // 340_000 / 3_000 = 113 full 3s intervals + 1 final 1s wait to reach the 340s deadline.
    expect(read).toHaveBeenCalledTimes(114);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(read).toHaveBeenCalledTimes(114);
  });

  it('cleans up timers and stops polling on abort (unmount or dish change)', async () => {
    vi.useFakeTimers();
    const read = vi.fn(async () => ({ status: 'processing' as const }));
    const controller = new AbortController();

    const pending = pollPortionReview({
      first: { status: 'processing' as const },
      read,
      signal: controller.signal,
    });

    await vi.advanceTimersByTimeAsync(1_500);
    controller.abort();
    await expect(pending).resolves.toEqual({ status: 'processing' });
    expect(vi.getTimerCount()).toBe(0);
    expect(read).not.toHaveBeenCalled();
  });

  it('tracks the newly accepted generated-reference run on reopen even when a saved alternate photo has an older preview', async () => {
    vi.useFakeTimers();
    const OLD_ALT_TOKEN = 'b'.repeat(64);
    const NEW_GEN_TOKEN = 'c'.repeat(64);
    const store = new Map<string, string>();
    const memoryStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => {
        store.set(key, value);
      },
      removeItem: (key) => {
        store.delete(key);
      },
    };

    let generatedPollCount = 0;
    const send = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const isGenerated = url.includes('reference=generated');
      if (init?.method === 'POST') {
        expect(isGenerated).toBe(true);
        return Response.json(portionBody('processing'), { status: 202 });
      }
      if (!isGenerated) {
        // Older preview stored under the saved alternate photo key.
        return Response.json(portionBody('needs_review', { reviewToken: OLD_ALT_TOKEN }), {
          status: 200,
        });
      }
      generatedPollCount += 1;
      if (generatedPollCount === 1) {
        return Response.json(portionBody('processing'), { status: 200 });
      }
      return Response.json(portionBody('needs_review', { reviewToken: NEW_GEN_TOKEN }), {
        status: 200,
      });
    });

    const client = createOwnerMenuClient({
      baseUrl: API_BASE,
      getToken: async () => 'synthetic-token',
      fetch: send,
    });

    // 1. Owner clicks Generate on a dish that has a saved alternate photo.
    const accepted = await client.generateDraftPortion(VENUE, DRAFT, PHOTO);
    expect(accepted?.status).toBe('processing');
    markAcceptedGeneratedPortion(VENUE, DRAFT, PHOTO, memoryStorage);
    expect(hasAcceptedGeneratedPortion(VENUE, DRAFT, PHOTO, memoryStorage)).toBe(true);

    // 2. Owner closes and reopens the dish (saved alternate photo is still present on the server).
    const reopened = await resolveReopenedPortionRead({
      venueId: VENUE,
      draftId: DRAFT,
      photoId: PHOTO,
      savedAlternate: true,
      formAlternateCleared: false,
      read: (automaticReference) =>
        client.readDraftPortion(VENUE, DRAFT, PHOTO, automaticReference),
      storage: memoryStorage,
    });
    expect(reopened.automaticReference).toBe(true);
    expect(reopened.first?.status).toBe('processing');

    const controller = new AbortController();
    const polled = pollPortionReview({
      first: reopened.first,
      read: () => client.readDraftPortion(VENUE, DRAFT, PHOTO, reopened.automaticReference),
      signal: controller.signal,
    });

    await vi.advanceTimersByTimeAsync(3_000);
    await expect(polled).resolves.toMatchObject({
      status: 'needs_review',
      reviewToken: NEW_GEN_TOKEN,
    });

    // 3. Reopening again after completion (still before saving) continues to track NEW_GEN_TOKEN, not OLD_ALT_TOKEN.
    const reopenedAfterDone = await resolveReopenedPortionRead({
      venueId: VENUE,
      draftId: DRAFT,
      photoId: PHOTO,
      savedAlternate: true,
      formAlternateCleared: false,
      read: (automaticReference) =>
        client.readDraftPortion(VENUE, DRAFT, PHOTO, automaticReference),
      storage: memoryStorage,
    });
    expect(reopenedAfterDone.automaticReference).toBe(true);
    expect(reopenedAfterDone.first).toMatchObject({
      status: 'needs_review',
      reviewToken: NEW_GEN_TOKEN,
    });

    // 4. Clearing the marker (after save) restores default alternate lookup when no generated run is processing.
    clearAcceptedGeneratedPortion(VENUE, DRAFT, PHOTO, memoryStorage);
    expect(hasAcceptedGeneratedPortion(VENUE, DRAFT, PHOTO, memoryStorage)).toBe(false);
  });

  it('tracks an in-flight generated-reference run on reopen with a saved alternate even without local storage', async () => {
    const OLD_ALT_TOKEN = 'd'.repeat(64);
    const read = vi.fn(async (automaticReference: boolean) =>
      automaticReference
        ? ({ status: 'processing', updatedAt: '2026-12-17T09:05:00.000Z' } as const)
        : ({
            status: 'needs_review',
            reviewToken: OLD_ALT_TOKEN,
            updatedAt: '2026-12-17T09:00:00.000Z',
          } as const),
    );

    const reopened = await resolveReopenedPortionRead({
      venueId: VENUE,
      draftId: DRAFT,
      photoId: PHOTO,
      savedAlternate: true,
      formAlternateCleared: false,
      read,
      storage: null,
    });

    expect(reopened).toEqual({
      first: { status: 'processing', updatedAt: '2026-12-17T09:05:00.000Z' },
      automaticReference: true,
    });
    expect(read).toHaveBeenCalledWith(true);
  });

  it('tracks a completed (needs_review) or failed newer generated run on reopen without local storage', async () => {
    const OLD_ALT_TOKEN = 'e'.repeat(64);
    const NEW_GEN_TOKEN = 'f'.repeat(64);

    // Completed needs_review generated run is newer than saved alternate preview.
    const completed = await resolveReopenedPortionRead({
      venueId: VENUE,
      draftId: DRAFT,
      photoId: PHOTO,
      savedAlternate: true,
      formAlternateCleared: false,
      read: async (automaticReference) =>
        automaticReference
          ? {
              status: 'needs_review',
              reviewToken: NEW_GEN_TOKEN,
              updatedAt: '2026-12-17T09:10:00.000Z',
            }
          : {
              status: 'needs_review',
              reviewToken: OLD_ALT_TOKEN,
              updatedAt: '2026-12-17T09:00:00.000Z',
            },
      storage: null,
    });
    expect(completed).toEqual({
      first: {
        status: 'needs_review',
        reviewToken: NEW_GEN_TOKEN,
        updatedAt: '2026-12-17T09:10:00.000Z',
      },
      automaticReference: true,
    });

    // Failed generated run is newer than saved alternate preview.
    const failed = await resolveReopenedPortionRead({
      venueId: VENUE,
      draftId: DRAFT,
      photoId: PHOTO,
      savedAlternate: true,
      formAlternateCleared: false,
      read: async (automaticReference) =>
        automaticReference
          ? {
              status: 'failed',
              failureReason: 'service_unavailable',
              updatedAt: '2026-12-17T09:12:00.000Z',
            }
          : {
              status: 'needs_review',
              reviewToken: OLD_ALT_TOKEN,
              updatedAt: '2026-12-17T09:00:00.000Z',
            },
      storage: null,
    });
    expect(failed).toEqual({
      first: {
        status: 'failed',
        failureReason: 'service_unavailable',
        updatedAt: '2026-12-17T09:12:00.000Z',
      },
      automaticReference: true,
    });

    // When the saved alternate preview is newer than an older generated run, keep the alternate.
    const keptAlternate = await resolveReopenedPortionRead({
      venueId: VENUE,
      draftId: DRAFT,
      photoId: PHOTO,
      savedAlternate: true,
      formAlternateCleared: false,
      read: async (automaticReference) =>
        automaticReference
          ? {
              status: 'needs_review',
              reviewToken: NEW_GEN_TOKEN,
              updatedAt: '2026-12-17T08:00:00.000Z',
            }
          : {
              status: 'needs_review',
              reviewToken: OLD_ALT_TOKEN,
              updatedAt: '2026-12-17T09:00:00.000Z',
            },
      storage: null,
    });
    expect(keptAlternate).toEqual({
      first: {
        status: 'needs_review',
        reviewToken: OLD_ALT_TOKEN,
        updatedAt: '2026-12-17T09:00:00.000Z',
      },
      automaticReference: false,
    });
  });
});
