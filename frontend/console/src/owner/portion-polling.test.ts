import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOwnerMenuClient, OwnerMenuApiError, PORTION_TIMEOUT_MS } from '../owner-menu/api';
import {
  applyPortionApprovalResult,
  createPortionReviewApplier,
  PORTION_POLL_INTERVAL_MS,
  PORTION_POLL_LIMIT_MS,
  pollPortionReview,
  reopenAndPollPortionReview,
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
      read: (options) => client.readDraftPortion(VENUE, DRAFT, PHOTO, true, options),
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
      .fn<
        (options: {
          signal: AbortSignal;
          timeoutMs: number;
        }) => Promise<{ status: 'processing' | 'failed'; failureReason?: string } | null>
      >()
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

  it('stops polling once the 340s ceiling is reached and bounds the final 339s GET to 1000ms', async () => {
    vi.useFakeTimers();
    const budgets: number[] = [];
    const read = vi.fn(async (options: { signal: AbortSignal; timeoutMs: number }) => {
      budgets.push(options.timeoutMs);
      if (budgets.length === 113) {
        // Hold the 339s GET open until its remaining 1000ms budget expires.
        return await new Promise<{ status: 'processing' }>((_resolve, reject) => {
          setTimeout(() => reject(new OwnerMenuApiError(0, 'timeout')), options.timeoutMs);
        });
      }
      return { status: 'processing' as const };
    });
    const controller = new AbortController();

    const pending = pollPortionReview({
      first: { status: 'processing' as const },
      read,
      signal: controller.signal,
    });

    await vi.advanceTimersByTimeAsync(340_000);
    await expect(pending).resolves.toEqual({ status: 'processing' });
    // 340_000 / 3_000 = 113 polls (at 3s, 6s, ..., 339s); the 113th GET gets a 1000ms budget.
    expect(read).toHaveBeenCalledTimes(113);
    expect(budgets.at(-1)).toBe(1_000);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(read).toHaveBeenCalledTimes(113);
  });

  it('cleans up timers and cancels in-flight GETs on abort (unmount or dish change)', async () => {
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

    // Abort mid-GET cancels the in-flight fetch via the forwarded signal.
    let observedSignal: AbortSignal | undefined;
    const hangingFetch = vi.fn<typeof fetch>((_input, init) => {
      observedSignal = init?.signal ?? undefined;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      });
    });
    const client = createOwnerMenuClient({
      baseUrl: API_BASE,
      getToken: async () => 'synthetic-token',
      fetch: hangingFetch,
    });
    const midGetController = new AbortController();
    const initialProcessing: Awaited<ReturnType<typeof client.readDraftPortion>> = {
      status: 'processing',
      approved: false,
      hasRelief: false,
      reviewToken: undefined,
    };
    const midGetPending = pollPortionReview({
      first: initialProcessing,
      read: (options) => client.readDraftPortion(VENUE, DRAFT, PHOTO, true, options),
      signal: midGetController.signal,
    });

    await vi.advanceTimersByTimeAsync(3_000);
    expect(hangingFetch).toHaveBeenCalledTimes(1);
    expect(observedSignal?.aborted).toBe(false);
    midGetController.abort();
    expect(observedSignal?.aborted).toBe(true);
    await expect(midGetPending).resolves.toEqual(initialProcessing);
  });

  it('aborts in-flight dual-reference reopen discovery when cancelled', async () => {
    const observedSignals: Array<AbortSignal | undefined> = [];
    const hangingFetch = vi.fn<typeof fetch>((_input, init) => {
      observedSignals.push(init?.signal ?? undefined);
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      });
    });
    const client = createOwnerMenuClient({
      baseUrl: API_BASE,
      getToken: async () => 'synthetic-token',
      fetch: hangingFetch,
    });
    const controller = new AbortController();
    const pending = resolveReopenedPortionRead({
      savedAlternate: true,
      formAlternateCleared: false,
      read: (automaticReference) =>
        client.readDraftPortion(VENUE, DRAFT, PHOTO, automaticReference, {
          signal: controller.signal,
        }),
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(hangingFetch).toHaveBeenCalledTimes(2);
    controller.abort();
    expect(observedSignals.every((signal) => signal?.aborted)).toBe(true);
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
  });

  it('is read-only on reopen and selects by acceptance timestamp even when completion order is reversed', async () => {
    const OLD_ALT_TOKEN = 'b'.repeat(64);
    const NEW_GEN_TOKEN = 'c'.repeat(64);

    // Older alternate run accepted at 09:00 finished at 09:12; newer generated run accepted at 09:05 finished at 09:08.
    const reversed = await resolveReopenedPortionRead({
      savedAlternate: true,
      formAlternateCleared: false,
      read: async (automaticReference) =>
        automaticReference
          ? {
              status: 'needs_review',
              reviewToken: NEW_GEN_TOKEN,
              acceptedAt: '2026-12-17T09:05:00.000Z',
              updatedAt: '2026-12-17T09:08:00.000Z',
            }
          : {
              status: 'needs_review',
              reviewToken: OLD_ALT_TOKEN,
              acceptedAt: '2026-12-17T09:00:00.000Z',
              updatedAt: '2026-12-17T09:12:00.000Z',
            },
    });
    expect(reversed).toEqual({
      first: {
        status: 'needs_review',
        reviewToken: NEW_GEN_TOKEN,
        acceptedAt: '2026-12-17T09:05:00.000Z',
        updatedAt: '2026-12-17T09:08:00.000Z',
      },
      automaticReference: true,
    });

    // Conversely, when the alternate run was accepted later, keep the alternate even if generated updated_at is later.
    const alternateNewer = await resolveReopenedPortionRead({
      savedAlternate: true,
      formAlternateCleared: false,
      read: async (automaticReference) =>
        automaticReference
          ? {
              status: 'needs_review',
              reviewToken: NEW_GEN_TOKEN,
              acceptedAt: '2026-12-17T08:00:00.000Z',
              updatedAt: '2026-12-17T09:15:00.000Z',
            }
          : {
              status: 'needs_review',
              reviewToken: OLD_ALT_TOKEN,
              acceptedAt: '2026-12-17T09:00:00.000Z',
              updatedAt: '2026-12-17T09:04:00.000Z',
            },
    });
    expect(alternateNewer).toEqual({
      first: {
        status: 'needs_review',
        reviewToken: OLD_ALT_TOKEN,
        acceptedAt: '2026-12-17T09:00:00.000Z',
        updatedAt: '2026-12-17T09:04:00.000Z',
      },
      automaticReference: false,
    });
  });

  it('tracks an in-flight generated-reference run on reopen with a saved alternate and falls back to updatedAt when acceptedAt is absent', async () => {
    const OLD_ALT_TOKEN = 'd'.repeat(64);
    const NEW_GEN_TOKEN = 'e'.repeat(64);

    const inFlight = await resolveReopenedPortionRead({
      savedAlternate: true,
      formAlternateCleared: false,
      read: async (automaticReference) =>
        automaticReference
          ? ({ status: 'processing', acceptedAt: '2026-12-17T09:05:00.000Z' } as const)
          : ({
              status: 'needs_review',
              reviewToken: OLD_ALT_TOKEN,
              updatedAt: '2026-12-17T09:00:00.000Z',
            } as const),
    });
    expect(inFlight).toEqual({
      first: { status: 'processing', acceptedAt: '2026-12-17T09:05:00.000Z' },
      automaticReference: true,
    });

    // Legacy records without acceptedAt still compare by updatedAt.
    const legacyFailed = await resolveReopenedPortionRead({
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
    });
    expect(legacyFailed).toEqual({
      first: {
        status: 'failed',
        failureReason: 'service_unavailable',
        updatedAt: '2026-12-17T09:12:00.000Z',
      },
      automaticReference: true,
    });

    // Historical failed generated job with 404 alternate preview still returns the generated record cleanly without mutating storage.
    const historicalFailedWithMissingAlt = await resolveReopenedPortionRead({
      savedAlternate: true,
      formAlternateCleared: false,
      read: async (automaticReference) =>
        automaticReference
          ? {
              status: 'failed',
              failureReason: 'processing_failed',
              updatedAt: '2026-12-17T08:00:00.000Z',
            }
          : null,
    });
    expect(historicalFailedWithMissingAlt).toEqual({
      first: {
        status: 'failed',
        failureReason: 'processing_failed',
        updatedAt: '2026-12-17T08:00:00.000Z',
      },
      automaticReference: true,
    });

    // Older processing generated run (09:00) must not override a newer completed alternate run (09:01).
    const olderProcessingVsNewerCompleted = await resolveReopenedPortionRead({
      savedAlternate: true,
      formAlternateCleared: false,
      read: async (automaticReference) =>
        automaticReference
          ? {
              status: 'processing',
              acceptedAt: '2026-12-17T09:00:00.000Z',
            }
          : {
              status: 'needs_review',
              reviewToken: OLD_ALT_TOKEN,
              acceptedAt: '2026-12-17T09:01:00.000Z',
            },
    });
    expect(olderProcessingVsNewerCompleted).toEqual({
      first: {
        status: 'needs_review',
        reviewToken: OLD_ALT_TOKEN,
        acceptedAt: '2026-12-17T09:01:00.000Z',
      },
      automaticReference: false,
    });

    // Older processing generated run (09:00) must not override a newer failed alternate run (09:01).
    const olderProcessingVsNewerFailed = await resolveReopenedPortionRead({
      savedAlternate: true,
      formAlternateCleared: false,
      read: async (automaticReference) =>
        automaticReference
          ? {
              status: 'processing',
              acceptedAt: '2026-12-17T09:00:00.000Z',
            }
          : {
              status: 'failed',
              failureReason: 'processing_failed',
              acceptedAt: '2026-12-17T09:01:00.000Z',
            },
    });
    expect(olderProcessingVsNewerFailed).toEqual({
      first: {
        status: 'failed',
        failureReason: 'processing_failed',
        acceptedAt: '2026-12-17T09:01:00.000Z',
      },
      automaticReference: false,
    });

    // Only when timestamps are equal or absent does processing act as the tie-breaker.
    const equalTimestampTieBreak = await resolveReopenedPortionRead({
      savedAlternate: true,
      formAlternateCleared: false,
      read: async (automaticReference) =>
        automaticReference
          ? {
              status: 'processing',
              acceptedAt: '2026-12-17T09:00:00.000Z',
            }
          : {
              status: 'needs_review',
              reviewToken: OLD_ALT_TOKEN,
              acceptedAt: '2026-12-17T09:00:00.000Z',
            },
    });
    expect(equalTimestampTieBreak).toEqual({
      first: {
        status: 'processing',
        acceptedAt: '2026-12-17T09:00:00.000Z',
      },
      automaticReference: true,
    });

    // When saved alternate preview is newer than an older generated run, keep the alternate.
    const keptAlternate = await resolveReopenedPortionRead({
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

  it('tolerates a partial read failure in dual-reference reopen discovery when the other reference succeeds', async () => {
    const ALT_TOKEN = 'a'.repeat(64);
    const GEN_TOKEN = 'f'.repeat(64);

    // Generated read fails, alternate succeeds -> returns alternate.
    const alternateFallback = await resolveReopenedPortionRead({
      savedAlternate: true,
      formAlternateCleared: false,
      read: async (automaticReference) => {
        if (automaticReference) throw new OwnerMenuApiError(503, 'service_unavailable');
        return { status: 'needs_review', reviewToken: ALT_TOKEN };
      },
    });
    expect(alternateFallback).toEqual({
      first: { status: 'needs_review', reviewToken: ALT_TOKEN },
      automaticReference: false,
      unresolvedGenerated: true,
    });

    // Alternate read fails, generated succeeds -> returns generated.
    const generatedFallback = await resolveReopenedPortionRead({
      savedAlternate: true,
      formAlternateCleared: false,
      read: async (automaticReference) => {
        if (!automaticReference) throw new OwnerMenuApiError(503, 'service_unavailable');
        return { status: 'needs_review', reviewToken: GEN_TOKEN };
      },
    });
    expect(generatedFallback).toEqual({
      first: { status: 'needs_review', reviewToken: GEN_TOKEN },
      automaticReference: true,
    });

    // One fails and the other is 404 (null) -> rethrows the failure instead of hiding it.
    await expect(
      resolveReopenedPortionRead({
        savedAlternate: true,
        formAlternateCleared: false,
        read: async (automaticReference) => {
          if (automaticReference) throw new OwnerMenuApiError(503, 'service_unavailable');
          return null;
        },
      }),
    ).rejects.toMatchObject({ status: 503, code: 'service_unavailable' });
  });

  it('continues polling through a transient GET 503 without failureReason and recovers cleanly', async () => {
    vi.useFakeTimers();
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(portionBody('processing'), { status: 202 }))
      .mockResolvedValueOnce(
        Response.json({ error: 'portion_processing_unavailable' }, { status: 503 }),
      )
      .mockResolvedValueOnce(Response.json(portionBody('needs_review'), { status: 200 }));
    const client = createOwnerMenuClient({
      baseUrl: API_BASE,
      getToken: async () => 'synthetic-token',
      fetch: send,
    });

    const accepted = await client.generateDraftPortion(VENUE, DRAFT, PHOTO);
    const controller = new AbortController();
    const pending = pollPortionReview({
      first: accepted,
      read: (options) => client.readDraftPortion(VENUE, DRAFT, PHOTO, true, options),
      signal: controller.signal,
    });

    await vi.advanceTimersByTimeAsync(PORTION_POLL_INTERVAL_MS);
    expect(send).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(PORTION_POLL_INTERVAL_MS);
    const finished = await pending;
    expect(send).toHaveBeenCalledTimes(3);
    expect(finished).toMatchObject({ status: 'needs_review', reviewToken: REVIEW_TOKEN });
  });

  it('retries transient 503 without failureReason during initial recovery GET when first is undefined', async () => {
    vi.useFakeTimers();
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ error: 'portion_processing_unavailable' }, { status: 503 }),
      )
      .mockResolvedValueOnce(Response.json(portionBody('needs_review'), { status: 200 }));
    const client = createOwnerMenuClient({
      baseUrl: API_BASE,
      getToken: async () => 'synthetic-token',
      fetch: send,
    });

    const controller = new AbortController();
    const pending = pollPortionReview({
      first: undefined,
      read: (options) => client.readDraftPortion(VENUE, DRAFT, PHOTO, true, options),
      signal: controller.signal,
    });

    await vi.advanceTimersByTimeAsync(PORTION_POLL_INTERVAL_MS);
    const finished = await pending;
    expect(send).toHaveBeenCalledTimes(2);
    expect(finished).toMatchObject({ status: 'needs_review', reviewToken: REVIEW_TOKEN });
  });

  it('retries a transient initial GET 503 on editor reopen (single-read and dual-reference paths)', async () => {
    vi.useFakeTimers();
    const GEN_TOKEN = 'c'.repeat(64);
    const ALT_TOKEN = 'd'.repeat(64);

    // Single-read reopen (no saved alternate): 503 on first GET, needs_review on retry.
    let singleAttempts = 0;
    const singlePending = resolveReopenedPortionRead({
      savedAlternate: false,
      formAlternateCleared: false,
      read: async () => {
        singleAttempts += 1;
        if (singleAttempts === 1) throw new OwnerMenuApiError(503, 'service_unavailable');
        return { status: 'needs_review', reviewToken: REVIEW_TOKEN };
      },
    });
    await vi.advanceTimersByTimeAsync(250);
    await expect(singlePending).resolves.toEqual({
      first: { status: 'needs_review', reviewToken: REVIEW_TOKEN },
      automaticReference: false,
    });
    expect(singleAttempts).toBe(2);

    // Dual-reference reopen (saved alternate): both initial GETs return 503, then recover on retry.
    let genAttempts = 0;
    let altAttempts = 0;
    const dualPending = resolveReopenedPortionRead({
      savedAlternate: true,
      formAlternateCleared: false,
      read: async (automaticReference) => {
        if (automaticReference) {
          genAttempts += 1;
          if (genAttempts === 1) throw new OwnerMenuApiError(503, 'service_unavailable');
          return {
            status: 'needs_review',
            reviewToken: GEN_TOKEN,
            acceptedAt: '2026-12-17T09:05:00.000Z',
          };
        }
        altAttempts += 1;
        if (altAttempts === 1) throw new OwnerMenuApiError(503, 'service_unavailable');
        return {
          status: 'needs_review',
          reviewToken: ALT_TOKEN,
          acceptedAt: '2026-12-17T09:00:00.000Z',
        };
      },
    });
    await vi.advanceTimersByTimeAsync(250);
    await expect(dualPending).resolves.toEqual({
      first: {
        status: 'needs_review',
        reviewToken: GEN_TOKEN,
        acceptedAt: '2026-12-17T09:05:00.000Z',
      },
      automaticReference: true,
    });
    expect(genAttempts).toBe(2);
    expect(altAttempts).toBe(2);

    // Aborting during reopen 503 retry backoff rejects cleanly with aborted and clears timers.
    const controller = new AbortController();
    let abortAttempts = 0;
    const abortPending = resolveReopenedPortionRead({
      savedAlternate: false,
      formAlternateCleared: false,
      signal: controller.signal,
      read: async () => {
        abortAttempts += 1;
        throw new OwnerMenuApiError(503, 'service_unavailable');
      },
    });
    await Promise.resolve();
    expect(abortAttempts).toBe(1);
    controller.abort();
    await expect(abortPending).rejects.toMatchObject({ code: 'aborted' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps saved alternate visible through 3 transient 503s and switches on the 4th generated GET within one shared 340s deadline', async () => {
    vi.useFakeTimers();
    const ALT_TOKEN = 'a'.repeat(64);
    const GEN_TOKEN = 'e'.repeat(64);
    const startMs = Date.now();

    let generatedCalls = 0;
    let alternateCalls = 0;
    const observedTimeouts: number[] = [];
    const resolvedHistory: Array<{
      status: string;
      reviewToken?: string | null;
      automaticReference: boolean;
    }> = [];
    const controller = new AbortController();

    const pending = reopenAndPollPortionReview<{
      status: 'needs_review' | 'processing' | 'failed';
      reviewToken: string;
      updatedAt: string;
    } | null>({
      savedAlternate: true,
      formAlternateCleared: false,
      signal: controller.signal,
      onResolved: (result, automaticReference) => {
        if (result) {
          resolvedHistory.push({
            status: result.status,
            reviewToken: result.reviewToken,
            automaticReference,
          });
        }
      },
      read: async (automaticReference, options) => {
        observedTimeouts.push(options.timeoutMs);
        if (!automaticReference) {
          alternateCalls += 1;
          return {
            status: 'needs_review' as const,
            reviewToken: ALT_TOKEN,
            updatedAt: '2026-12-17T09:00:00.000Z',
          };
        }
        generatedCalls += 1;
        if (generatedCalls <= 3) {
          throw new OwnerMenuApiError(503, 'service_unavailable');
        }
        return {
          status: 'needs_review' as const,
          reviewToken: GEN_TOKEN,
          updatedAt: '2026-12-17T09:05:00.000Z',
        };
      },
    });

    // Discovery exhausts 3 generated GETs (1 initial + 2 retries: 250ms + 500ms) while alternate resolves.
    await vi.advanceTimersByTimeAsync(750);
    expect(alternateCalls).toBe(1);
    expect(generatedCalls).toBe(3);
    // Saved alternate is already visible while the unresolved generated reference keeps polling.
    expect(resolvedHistory).toEqual([
      { status: 'needs_review', reviewToken: ALT_TOKEN, automaticReference: false },
    ]);

    // Next poll interval issues the 4th generated GET under the same 340s deadline and finds the newer result.
    await vi.advanceTimersByTimeAsync(PORTION_POLL_INTERVAL_MS);
    const finalResult = await pending;
    expect(generatedCalls).toBe(4);
    expect(finalResult).toEqual({
      result: {
        status: 'needs_review',
        reviewToken: GEN_TOKEN,
        updatedAt: '2026-12-17T09:05:00.000Z',
      },
      automaticReference: true,
    });
    expect(resolvedHistory).toEqual([
      { status: 'needs_review', reviewToken: ALT_TOKEN, automaticReference: false },
      { status: 'needs_review', reviewToken: GEN_TOKEN, automaticReference: true },
    ]);
    // The 4th GET timeout reflects elapsed discovery + poll wait within one shared 340s deadline.
    const elapsedMs = Date.now() - startMs;
    expect(elapsedMs).toBe(750 + PORTION_POLL_INTERVAL_MS);
    expect(observedTimeouts[observedTimeouts.length - 1]).toBe(PORTION_POLL_LIMIT_MS - elapsedMs);
  });

  it('continues generated retries through 3 transient 503s and succeeds on the 4th GET when saved alternate returns 404', async () => {
    vi.useFakeTimers();
    const GEN_TOKEN = '9'.repeat(64);
    const startMs = Date.now();

    let generatedCalls = 0;
    let alternateCalls = 0;
    const generatedTimeouts: number[] = [];
    const resolvedHistory: Array<{
      status: string;
      reviewToken?: string | null;
      automaticReference: boolean;
    }> = [];
    const controller = new AbortController();

    const pending = reopenAndPollPortionReview<{
      status: 'needs_review' | 'processing' | 'failed';
      reviewToken: string;
      updatedAt: string;
    } | null>({
      savedAlternate: true,
      formAlternateCleared: false,
      signal: controller.signal,
      onResolved: (result, automaticReference) => {
        if (result) {
          resolvedHistory.push({
            status: result.status,
            reviewToken: result.reviewToken,
            automaticReference,
          });
        }
      },
      read: async (automaticReference, options) => {
        if (!automaticReference) {
          alternateCalls += 1;
          return null;
        }
        generatedTimeouts.push(options.timeoutMs);
        generatedCalls += 1;
        if (generatedCalls <= 3) {
          throw new OwnerMenuApiError(503, 'service_unavailable');
        }
        return {
          status: 'needs_review' as const,
          reviewToken: GEN_TOKEN,
          updatedAt: '2026-12-17T09:05:00.000Z',
        };
      },
    });

    // Alternate returns 404 immediately while generated exhausts 3 fast attempts (250ms + 500ms).
    await vi.advanceTimersByTimeAsync(750);
    expect(alternateCalls).toBe(1);
    expect(generatedCalls).toBe(3);

    // Generated must keep retrying within the shared 340s deadline and succeed on the 4th GET.
    await vi.advanceTimersByTimeAsync(PORTION_POLL_INTERVAL_MS);
    const finalResult = await pending;
    expect(generatedCalls).toBe(4);
    expect(finalResult).toEqual({
      result: {
        status: 'needs_review',
        reviewToken: GEN_TOKEN,
        updatedAt: '2026-12-17T09:05:00.000Z',
      },
      automaticReference: true,
    });
    expect(resolvedHistory).toEqual([
      { status: 'needs_review', reviewToken: GEN_TOKEN, automaticReference: true },
    ]);
    const elapsedMs = Date.now() - startMs;
    expect(elapsedMs).toBe(750 + PORTION_POLL_INTERVAL_MS);
    expect(generatedTimeouts[generatedTimeouts.length - 1]).toBe(PORTION_POLL_LIMIT_MS - elapsedMs);
    expect(vi.getTimerCount()).toBe(0);

    // When alternate returns 404 and generated stays 503 until the budget expires, reject with 503.
    const exhaustedController = new AbortController();
    const exhausted = reopenAndPollPortionReview<{
      status: 'needs_review';
      reviewToken: string;
    } | null>({
      savedAlternate: true,
      formAlternateCleared: false,
      signal: exhaustedController.signal,
      limitMs: 6_000,
      read: async (automaticReference) => {
        if (!automaticReference) return null;
        throw new OwnerMenuApiError(503, 'service_unavailable');
      },
    });
    const exhaustedRejection = exhausted.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(7_000);
    await expect(exhaustedRejection).resolves.toMatchObject({
      status: 503,
      code: 'service_unavailable',
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('runs generated continuation independently when saved alternate stays processing', async () => {
    vi.useFakeTimers();
    const GEN_TOKEN = 'f'.repeat(64);
    const startMs = Date.now();

    let generatedCalls = 0;
    let alternateCalls = 0;
    const generatedTimeouts: number[] = [];
    const processingEvents: boolean[] = [];
    const resolvedHistory: Array<{
      status: string;
      reviewToken?: string | null;
      automaticReference: boolean;
    }> = [];
    const controller = new AbortController();

    const pending = reopenAndPollPortionReview<{
      status: 'needs_review' | 'processing' | 'failed';
      reviewToken?: string;
      acceptedAt?: string;
      updatedAt?: string;
    } | null>({
      savedAlternate: true,
      formAlternateCleared: false,
      signal: controller.signal,
      onProcessing: (automaticReference) => {
        processingEvents.push(automaticReference);
      },
      onResolved: (result, automaticReference) => {
        if (result) {
          resolvedHistory.push({
            status: result.status,
            reviewToken: result.reviewToken ?? null,
            automaticReference,
          });
        }
      },
      read: async (automaticReference, options) => {
        if (!automaticReference) {
          alternateCalls += 1;
          return {
            status: 'processing' as const,
            acceptedAt: '2026-12-17T09:00:00.000Z',
          };
        }
        generatedTimeouts.push(options.timeoutMs);
        generatedCalls += 1;
        if (generatedCalls <= 3) {
          throw new OwnerMenuApiError(503, 'service_unavailable');
        }
        return {
          status: 'needs_review' as const,
          reviewToken: GEN_TOKEN,
          acceptedAt: '2026-12-17T09:05:00.000Z',
        };
      },
    });

    // Discovery exhausts 3 generated GETs (250ms + 500ms) while alternate reports processing.
    await vi.advanceTimersByTimeAsync(750);
    expect(alternateCalls).toBe(1);
    expect(generatedCalls).toBe(3);
    expect(processingEvents).toEqual([false]);

    // Even though alternate remains processing, the 4th generated GET runs on the next interval
    // within the shared 340s deadline and promotes the newer generated result.
    await vi.advanceTimersByTimeAsync(PORTION_POLL_INTERVAL_MS);
    const finalResult = await pending;
    expect(generatedCalls).toBe(4);
    expect(finalResult).toEqual({
      result: {
        status: 'needs_review',
        reviewToken: GEN_TOKEN,
        acceptedAt: '2026-12-17T09:05:00.000Z',
      },
      automaticReference: true,
    });
    expect(resolvedHistory).toEqual([
      { status: 'needs_review', reviewToken: GEN_TOKEN, automaticReference: true },
    ]);
    const elapsedMs = Date.now() - startMs;
    expect(elapsedMs).toBe(750 + PORTION_POLL_INTERVAL_MS);
    expect(generatedTimeouts[generatedTimeouts.length - 1]).toBe(PORTION_POLL_LIMIT_MS - elapsedMs);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not block generated continuation when onResolved rejects for the alternate', async () => {
    vi.useFakeTimers();
    const ALT_TOKEN = 'a'.repeat(64);
    const GEN_TOKEN = 'b'.repeat(64);

    let generatedCalls = 0;
    let alternateOnResolvedCalls = 0;
    const resolvedHistory: Array<{
      status: string;
      reviewToken?: string | null;
      automaticReference: boolean;
    }> = [];
    const controller = new AbortController();

    const pending = reopenAndPollPortionReview<{
      status: 'needs_review' | 'processing' | 'failed';
      reviewToken: string;
      updatedAt: string;
    } | null>({
      savedAlternate: true,
      formAlternateCleared: false,
      signal: controller.signal,
      onResolved: async (result, automaticReference) => {
        if (!automaticReference) {
          alternateOnResolvedCalls += 1;
          throw new Error('alternate_image_load_failed');
        }
        if (result) {
          resolvedHistory.push({
            status: result.status,
            reviewToken: result.reviewToken,
            automaticReference,
          });
        }
      },
      read: async (automaticReference) => {
        if (!automaticReference) {
          return {
            status: 'needs_review' as const,
            reviewToken: ALT_TOKEN,
            updatedAt: '2026-12-17T09:00:00.000Z',
          };
        }
        generatedCalls += 1;
        if (generatedCalls <= 3) {
          throw new OwnerMenuApiError(503, 'service_unavailable');
        }
        return {
          status: 'needs_review' as const,
          reviewToken: GEN_TOKEN,
          updatedAt: '2026-12-17T09:05:00.000Z',
        };
      },
    });

    await vi.advanceTimersByTimeAsync(750);
    expect(generatedCalls).toBe(3);
    expect(alternateOnResolvedCalls).toBe(1);

    // Despite alternate onResolved rejecting, the 4th generated GET still runs and resolves.
    await vi.advanceTimersByTimeAsync(PORTION_POLL_INTERVAL_MS);
    const finalResult = await pending;
    expect(generatedCalls).toBe(4);
    expect(finalResult).toEqual({
      result: {
        status: 'needs_review',
        reviewToken: GEN_TOKEN,
        updatedAt: '2026-12-17T09:05:00.000Z',
      },
      automaticReference: true,
    });
    expect(resolvedHistory).toEqual([
      { status: 'needs_review', reviewToken: GEN_TOKEN, automaticReference: true },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('displays saved alternate immediately before a slow generated GET finishes, then switches within the shared 340s deadline', async () => {
    vi.useFakeTimers();
    const ALT_TOKEN = 'a'.repeat(64);
    const GEN_TOKEN = 'b'.repeat(64);
    const startMs = Date.now();
    const resolvedHistory: Array<{ reviewToken: string; automaticReference: boolean }> = [];
    const generatedTimeouts: number[] = [];
    let releaseGenerated!: () => void;
    const generatedGate = new Promise<void>((resolve) => {
      releaseGenerated = resolve;
    });
    const controller = new AbortController();

    const pending = reopenAndPollPortionReview<{
      status: 'needs_review' | 'processing' | 'failed';
      reviewToken: string;
      updatedAt: string;
    } | null>({
      savedAlternate: true,
      formAlternateCleared: false,
      signal: controller.signal,
      onResolved: (result, automaticReference) => {
        if (result) {
          resolvedHistory.push({ reviewToken: result.reviewToken, automaticReference });
        }
      },
      read: async (automaticReference, options) => {
        if (!automaticReference) {
          return {
            status: 'needs_review' as const,
            reviewToken: ALT_TOKEN,
            updatedAt: '2026-12-17T09:00:00.000Z',
          };
        }
        generatedTimeouts.push(options.timeoutMs);
        await generatedGate;
        return {
          status: 'needs_review' as const,
          reviewToken: GEN_TOKEN,
          updatedAt: '2026-12-17T09:05:00.000Z',
        };
      },
    });

    // Flush microtasks without advancing timers or releasing the slow generated GET.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(resolvedHistory).toEqual([{ reviewToken: ALT_TOKEN, automaticReference: false }]);

    await vi.advanceTimersByTimeAsync(1_200);
    releaseGenerated();
    const finalResult = await pending;
    expect(finalResult).toEqual({
      result: {
        status: 'needs_review',
        reviewToken: GEN_TOKEN,
        updatedAt: '2026-12-17T09:05:00.000Z',
      },
      automaticReference: true,
    });
    expect(resolvedHistory).toEqual([
      { reviewToken: ALT_TOKEN, automaticReference: false },
      { reviewToken: GEN_TOKEN, automaticReference: true },
    ]);
    expect(generatedTimeouts[0]).toBe(PORTION_POLL_LIMIT_MS);
    expect(Date.now() - startMs).toBe(1_200);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never lets a slower alternate read overwrite a faster newer generated result', async () => {
    const ALT_TOKEN = 'c'.repeat(64);
    const GEN_TOKEN = 'd'.repeat(64);
    const resolvedHistory: Array<{ reviewToken: string; automaticReference: boolean }> = [];
    let releaseAlternate!: () => void;
    const alternateGate = new Promise<void>((resolve) => {
      releaseAlternate = resolve;
    });
    const controller = new AbortController();

    const pending = reopenAndPollPortionReview<{
      status: 'needs_review' | 'processing' | 'failed';
      reviewToken: string;
      updatedAt: string;
    } | null>({
      savedAlternate: true,
      formAlternateCleared: false,
      signal: controller.signal,
      onResolved: (result, automaticReference) => {
        if (result) {
          resolvedHistory.push({ reviewToken: result.reviewToken, automaticReference });
        }
      },
      read: async (automaticReference) => {
        if (automaticReference) {
          return {
            status: 'needs_review' as const,
            reviewToken: GEN_TOKEN,
            updatedAt: '2026-12-17T09:05:00.000Z',
          };
        }
        await alternateGate;
        return {
          status: 'needs_review' as const,
          reviewToken: ALT_TOKEN,
          updatedAt: '2026-12-17T09:00:00.000Z',
        };
      },
    });

    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(resolvedHistory).toEqual([{ reviewToken: GEN_TOKEN, automaticReference: true }]);

    releaseAlternate();
    const finalResult = await pending;
    expect(finalResult).toEqual({
      result: {
        status: 'needs_review',
        reviewToken: GEN_TOKEN,
        updatedAt: '2026-12-17T09:05:00.000Z',
      },
      automaticReference: true,
    });
    expect(resolvedHistory).toEqual([{ reviewToken: GEN_TOKEN, automaticReference: true }]);
  });

  it('resolves generated cleanly when alternate returns 404 or 503 while generated is retrying', async () => {
    vi.useFakeTimers();
    const GEN_TOKEN = 'e'.repeat(64);

    // Alternate 404 (null) while generated hits a transient 503 then succeeds.
    let genAttempts404 = 0;
    const resolved404: Array<{ reviewToken: string | null; automaticReference: boolean }> = [];
    const controller404 = new AbortController();
    const pending404 = reopenAndPollPortionReview<{
      status: 'needs_review';
      reviewToken: string;
      updatedAt: string;
    } | null>({
      savedAlternate: true,
      formAlternateCleared: false,
      signal: controller404.signal,
      onResolved: (result, automaticReference) => {
        resolved404.push({ reviewToken: result?.reviewToken ?? null, automaticReference });
      },
      read: async (automaticReference) => {
        if (!automaticReference) return null;
        genAttempts404 += 1;
        if (genAttempts404 === 1) throw new OwnerMenuApiError(503, 'service_unavailable');
        return {
          status: 'needs_review' as const,
          reviewToken: GEN_TOKEN,
          updatedAt: '2026-12-17T09:05:00.000Z',
        };
      },
    });
    await vi.advanceTimersByTimeAsync(250);
    await expect(pending404).resolves.toEqual({
      result: {
        status: 'needs_review',
        reviewToken: GEN_TOKEN,
        updatedAt: '2026-12-17T09:05:00.000Z',
      },
      automaticReference: true,
    });
    expect(resolved404).toEqual([{ reviewToken: GEN_TOKEN, automaticReference: true }]);

    // Alternate exhausts 503 retries while generated succeeds on retry.
    let genAttempts503 = 0;
    const resolved503: Array<{ reviewToken: string | null; automaticReference: boolean }> = [];
    const controller503 = new AbortController();
    const pending503 = reopenAndPollPortionReview<{
      status: 'needs_review';
      reviewToken: string;
      updatedAt: string;
    } | null>({
      savedAlternate: true,
      formAlternateCleared: false,
      signal: controller503.signal,
      onResolved: (result, automaticReference) => {
        resolved503.push({ reviewToken: result?.reviewToken ?? null, automaticReference });
      },
      read: async (automaticReference) => {
        if (!automaticReference) throw new OwnerMenuApiError(503, 'service_unavailable');
        genAttempts503 += 1;
        if (genAttempts503 === 1) throw new OwnerMenuApiError(503, 'service_unavailable');
        return {
          status: 'needs_review' as const,
          reviewToken: GEN_TOKEN,
          updatedAt: '2026-12-17T09:05:00.000Z',
        };
      },
    });
    await vi.advanceTimersByTimeAsync(750);
    await expect(pending503).resolves.toEqual({
      result: {
        status: 'needs_review',
        reviewToken: GEN_TOKEN,
        updatedAt: '2026-12-17T09:05:00.000Z',
      },
      automaticReference: true,
    });
    expect(resolved503).toEqual([{ reviewToken: GEN_TOKEN, automaticReference: true }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts alternate processing polling when a newer generated result resolves', async () => {
    vi.useFakeTimers();
    const GEN_TOKEN = 'f'.repeat(64);
    let alternateCalls = 0;
    let releaseGenerated!: () => void;
    const generatedGate = new Promise<void>((resolve) => {
      releaseGenerated = resolve;
    });
    const processingEvents: boolean[] = [];
    const resolvedHistory: Array<{ reviewToken: string | null; automaticReference: boolean }> = [];
    const controller = new AbortController();

    const pending = reopenAndPollPortionReview<{
      status: 'needs_review' | 'processing';
      reviewToken?: string;
      acceptedAt: string;
    } | null>({
      savedAlternate: true,
      formAlternateCleared: false,
      signal: controller.signal,
      onProcessing: (automaticReference) => {
        processingEvents.push(automaticReference);
      },
      onResolved: (result, automaticReference) => {
        resolvedHistory.push({ reviewToken: result?.reviewToken ?? null, automaticReference });
      },
      read: async (automaticReference) => {
        if (!automaticReference) {
          alternateCalls += 1;
          return {
            status: 'processing' as const,
            acceptedAt: '2026-12-17T09:00:00.000Z',
          };
        }
        await generatedGate;
        return {
          status: 'needs_review' as const,
          reviewToken: GEN_TOKEN,
          acceptedAt: '2026-12-17T09:05:00.000Z',
        };
      },
    });

    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(alternateCalls).toBe(1);
    expect(processingEvents).toEqual([false]);

    releaseGenerated();
    const finalResult = await pending;
    expect(finalResult).toEqual({
      result: {
        status: 'needs_review',
        reviewToken: GEN_TOKEN,
        acceptedAt: '2026-12-17T09:05:00.000Z',
      },
      automaticReference: true,
    });
    expect(resolvedHistory).toEqual([{ reviewToken: GEN_TOKEN, automaticReference: true }]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(alternateCalls).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts both concurrent reopen lanes cleanly without stray onResolved updates', async () => {
    vi.useFakeTimers();
    const observedSignals: AbortSignal[] = [];
    const onResolved = vi.fn();
    const controller = new AbortController();

    const pending = reopenAndPollPortionReview<{
      status: 'needs_review';
      reviewToken: string;
    } | null>({
      savedAlternate: true,
      formAlternateCleared: false,
      signal: controller.signal,
      onResolved,
      read: (_automaticReference, options) => {
        observedSignals.push(options.signal);
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () =>
            reject(new OwnerMenuApiError(0, 'aborted')),
          );
        });
      },
    });

    await Promise.resolve();
    expect(observedSignals).toHaveLength(2);
    expect(observedSignals.every((s) => !s.aborted)).toBe(true);

    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(observedSignals.every((s) => s.aborted)).toBe(true);
    expect(onResolved).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('re-emits the saved alternate via onResolved when a newer generated processing preview errors or 404s', async () => {
    const ALT_TOKEN = '1'.repeat(64);
    for (const mode of ['error', '404'] as const) {
      vi.useFakeTimers();
      let generatedReads = 0;
      const events: Array<
        | { kind: 'processing'; automaticReference: boolean }
        | { kind: 'resolved'; reviewToken: string | null; automaticReference: boolean }
      > = [];
      const controller = new AbortController();
      const pending = reopenAndPollPortionReview<{
        status: 'needs_review' | 'processing';
        reviewToken?: string;
        acceptedAt: string;
      } | null>({
        savedAlternate: true,
        formAlternateCleared: false,
        signal: controller.signal,
        onProcessing: (automaticReference) => {
          events.push({ kind: 'processing', automaticReference });
        },
        onResolved: (result, automaticReference) => {
          events.push({
            kind: 'resolved',
            reviewToken: result?.reviewToken ?? null,
            automaticReference,
          });
        },
        read: async (automaticReference) => {
          if (!automaticReference) {
            return {
              status: 'needs_review' as const,
              reviewToken: ALT_TOKEN,
              acceptedAt: '2026-12-17T09:00:00.000Z',
            };
          }
          generatedReads += 1;
          if (generatedReads === 1) {
            return {
              status: 'processing' as const,
              acceptedAt: '2026-12-17T09:05:00.000Z',
            };
          }
          if (mode === 'error') {
            throw new OwnerMenuApiError(500, 'internal_error');
          }
          return null;
        },
      });

      await vi.advanceTimersByTimeAsync(PORTION_POLL_INTERVAL_MS);
      const finalResult = await pending;
      expect(finalResult).toEqual({
        result: {
          status: 'needs_review',
          reviewToken: ALT_TOKEN,
          acceptedAt: '2026-12-17T09:00:00.000Z',
        },
        automaticReference: false,
      });
      expect(events[events.length - 1]).toEqual({
        kind: 'resolved',
        reviewToken: ALT_TOKEN,
        automaticReference: false,
      });
      expect(events).toContainEqual({ kind: 'processing', automaticReference: true });
      expect(vi.getTimerCount()).toBe(0);
      vi.useRealTimers();
    }
  });

  it('emits the saved alternate via onResolved when continuation generated processing suppresses alternate emission and then times out', async () => {
    vi.useFakeTimers();
    const ALT_TOKEN = '2'.repeat(64);
    let altCalls = 0;
    let genCalls = 0;
    const events: Array<
      | { kind: 'processing'; automaticReference: boolean }
      | { kind: 'resolved'; reviewToken: string | null; automaticReference: boolean }
    > = [];
    const controller = new AbortController();
    const pending = reopenAndPollPortionReview<{
      status: 'needs_review' | 'processing';
      reviewToken?: string;
      acceptedAt: string;
    } | null>({
      savedAlternate: true,
      formAlternateCleared: false,
      signal: controller.signal,
      limitMs: 12_000,
      onProcessing: (automaticReference) => {
        events.push({ kind: 'processing', automaticReference });
      },
      onResolved: (result, automaticReference) => {
        events.push({
          kind: 'resolved',
          reviewToken: result?.reviewToken ?? null,
          automaticReference,
        });
      },
      read: async (automaticReference) => {
        if (!automaticReference) {
          altCalls += 1;
          if (altCalls <= 2) {
            return {
              status: 'processing' as const,
              acceptedAt: '2026-12-17T09:00:00.000Z',
            };
          }
          return {
            status: 'needs_review' as const,
            reviewToken: ALT_TOKEN,
            acceptedAt: '2026-12-17T09:00:00.000Z',
          };
        }
        genCalls += 1;
        // Exhaust initial retries with 503 so generated enters continuation mode.
        if (genCalls <= 3) {
          throw new OwnerMenuApiError(503, 'service_unavailable');
        }
        // Then report newer processing until the shared deadline expires.
        return {
          status: 'processing' as const,
          acceptedAt: '2026-12-17T09:05:00.000Z',
        };
      },
    });

    await vi.advanceTimersByTimeAsync(15_000);
    const finalResult = await pending;
    expect(finalResult).toEqual({
      result: {
        status: 'needs_review',
        reviewToken: ALT_TOKEN,
        acceptedAt: '2026-12-17T09:00:00.000Z',
      },
      automaticReference: false,
    });
    expect(events[events.length - 1]).toEqual({
      kind: 'resolved',
      reviewToken: ALT_TOKEN,
      automaticReference: false,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('re-emits the saved alternate via onResolved when equal-timestamp generated processing completes and tie-breaks back to alternate', async () => {
    vi.useFakeTimers();
    const ALT_TOKEN = '3'.repeat(64);
    const GEN_TOKEN = '4'.repeat(64);
    const SAME_TS = '2026-12-17T09:00:00.000Z';
    let genCalls = 0;
    const events: Array<
      | { kind: 'processing'; automaticReference: boolean }
      | { kind: 'resolved'; reviewToken: string | null; automaticReference: boolean }
    > = [];
    const controller = new AbortController();
    const pending = reopenAndPollPortionReview<{
      status: 'needs_review' | 'processing';
      reviewToken?: string;
      acceptedAt: string;
    } | null>({
      savedAlternate: true,
      formAlternateCleared: false,
      signal: controller.signal,
      onProcessing: (automaticReference) => {
        events.push({ kind: 'processing', automaticReference });
      },
      onResolved: (result, automaticReference) => {
        events.push({
          kind: 'resolved',
          reviewToken: result?.reviewToken ?? null,
          automaticReference,
        });
      },
      read: async (automaticReference) => {
        if (!automaticReference) {
          return {
            status: 'needs_review' as const,
            reviewToken: ALT_TOKEN,
            acceptedAt: SAME_TS,
          };
        }
        genCalls += 1;
        if (genCalls === 1) {
          return {
            status: 'processing' as const,
            acceptedAt: SAME_TS,
          };
        }
        return {
          status: 'needs_review' as const,
          reviewToken: GEN_TOKEN,
          acceptedAt: SAME_TS,
        };
      },
    });

    await vi.advanceTimersByTimeAsync(PORTION_POLL_INTERVAL_MS);
    const finalResult = await pending;
    expect(finalResult).toEqual({
      result: {
        status: 'needs_review',
        reviewToken: ALT_TOKEN,
        acceptedAt: SAME_TS,
      },
      automaticReference: false,
    });
    expect(events).toContainEqual({ kind: 'processing', automaticReference: true });
    expect(events[events.length - 1]).toEqual({
      kind: 'resolved',
      reviewToken: ALT_TOKEN,
      automaticReference: false,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('only marks the matching reviewToken and automaticReference approved when approvePortion resolves', () => {
    const ALT_TOKEN = '5'.repeat(64);
    const GEN_TOKEN = '6'.repeat(64);

    // Alternate approval completes after a newer generated preview replaced it: must NOT mark generated approved.
    const generatedState = {
      status: 'needs_review' as const,
      previewUrl: 'blob:generated',
      reviewToken: GEN_TOKEN,
      automaticReference: true,
      approved: false,
    };
    expect(applyPortionApprovalResult(generatedState, ALT_TOKEN, false)).toBe(generatedState);
    expect(applyPortionApprovalResult(generatedState, GEN_TOKEN, false)).toBe(generatedState);

    // A delayed 409 for the saved alternate must leave the newer generated card intact.
    const conflict = 'This preview changed. Reopen the dish to see the latest one.';
    expect(applyPortionApprovalResult(generatedState, ALT_TOKEN, false, conflict)).toBe(
      generatedState,
    );
    expect(applyPortionApprovalResult(generatedState, GEN_TOKEN, false, conflict)).toBe(
      generatedState,
    );
    expect(applyPortionApprovalResult(generatedState, GEN_TOKEN, true, conflict)).toEqual({
      status: 'unavailable',
      message: conflict,
    });

    // Matching token and automaticReference marks the preview approved.
    expect(applyPortionApprovalResult(generatedState, GEN_TOKEN, true)).toEqual({
      ...generatedState,
      approved: true,
    });
  });

  it('bumps latestApplyId in onProcessing and aborts in-flight image/surface fetches so stale assets cannot overwrite processing or start surface requests after abort', async () => {
    const ALT_TOKEN = '7'.repeat(64);
    const states: Array<Record<string, unknown> | undefined> = [];
    const imageSignals: AbortSignal[] = [];
    const readSurface = vi.fn();
    let resolveImage!: (blob: Blob) => void;

    const controller = new AbortController();
    const applier = createPortionReviewApplier<{
      status: 'processing' | 'needs_review' | 'failed';
      approved: boolean;
      hasRelief?: boolean;
      reviewToken?: string;
    } | null>({
      signal: controller.signal,
      isCurrent: () => true,
      readImage: (_token, _autoRef, options) => {
        imageSignals.push(options.signal);
        return new Promise<Blob>((resolve) => {
          resolveImage = resolve;
        });
      },
      readSurface: (...args) => {
        readSurface(...args);
        return Promise.resolve({} as never);
      },
      setPortionReview: (next) => {
        states.push(next as Record<string, unknown> | undefined);
      },
      createObjectURL: () => 'blob:stale-preview',
      revokeObjectURL: () => {},
    });

    // Start applying a needs_review alternate result whose image fetch is slow.
    const applyPromise = applier.apply(
      {
        status: 'needs_review',
        approved: false,
        hasRelief: true,
        reviewToken: ALT_TOKEN,
      },
      false,
    );
    expect(imageSignals).toHaveLength(1);
    expect(imageSignals[0]!.aborted).toBe(false);

    // Newer generated lane transitions to processing before image resolves.
    applier.onProcessing(true);
    expect(imageSignals[0]!.aborted).toBe(true);
    expect(states).toEqual([{ status: 'processing', automaticReference: true }]);

    // Even if the stale image promise resolves late, surface must never be requested and processing must remain.
    resolveImage(new Blob(['svg'], { type: 'image/svg+xml' }));
    await applyPromise;
    expect(readSurface).not.toHaveBeenCalled();
    expect(states).toEqual([{ status: 'processing', automaticReference: true }]);

    // Also verify parent abort prevents starting surface fetch when image resolves.
    const controller2 = new AbortController();
    const readSurface2 = vi.fn();
    const imageSignals2: AbortSignal[] = [];
    let resolveImage2!: (blob: Blob) => void;
    const applier2 = createPortionReviewApplier<{
      status: 'processing' | 'needs_review' | 'failed';
      approved: boolean;
      hasRelief?: boolean;
      reviewToken?: string;
    } | null>({
      signal: controller2.signal,
      isCurrent: () => true,
      readImage: (_token, _autoRef, options) => {
        imageSignals2.push(options.signal);
        return new Promise<Blob>((resolve) => {
          resolveImage2 = resolve;
        });
      },
      readSurface: (...args) => {
        readSurface2(...args);
        return Promise.resolve({} as never);
      },
      setPortionReview: () => {},
      createObjectURL: () => 'blob:aborted',
      revokeObjectURL: () => {},
    });
    const applyPromise2 = applier2.apply(
      {
        status: 'needs_review',
        approved: false,
        hasRelief: true,
        reviewToken: ALT_TOKEN,
      },
      false,
    );
    controller2.abort();
    expect(imageSignals2[0]!.aborted).toBe(true);
    resolveImage2(new Blob(['svg'], { type: 'image/svg+xml' }));
    await applyPromise2;
    expect(readSurface2).not.toHaveBeenCalled();
  });

  it('forwards AbortSignal to fetch for readDraftPortionImage and readDraftPortionSurface', async () => {
    const receivedSignals: Array<AbortSignal | null | undefined> = [];
    const send = vi.fn<typeof fetch>(async (_input, init) => {
      receivedSignals.push(init?.signal);
      return new Response('<svg/>', { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
    });
    const client = createOwnerMenuClient({
      baseUrl: API_BASE,
      getToken: async () => 'synthetic-token',
      fetch: send,
    });

    const abortedImage = new AbortController();
    abortedImage.abort();
    await expect(
      client.readDraftPortionImage(VENUE, DRAFT, PHOTO, REVIEW_TOKEN, false, {
        signal: abortedImage.signal,
      }),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(send).not.toHaveBeenCalled();

    const abortedSurface = new AbortController();
    abortedSurface.abort();
    await expect(
      client.readDraftPortionSurface(VENUE, DRAFT, PHOTO, REVIEW_TOKEN, false, {
        signal: abortedSurface.signal,
      }),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(send).not.toHaveBeenCalled();

    const activeController = new AbortController();
    await client.readDraftPortionImage(VENUE, DRAFT, PHOTO, REVIEW_TOKEN, false, {
      signal: activeController.signal,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(receivedSignals[0]).toBeDefined();
    expect(receivedSignals[0]!.aborted).toBe(false);
    activeController.abort();
    expect(receivedSignals[0]!.aborted).toBe(true);
  });

  it('keeps the last applied alternate visible when a newer generated needs_review fails to load its image or surface', async () => {
    const ALT_TOKEN = 'a'.repeat(64);
    const GEN_TOKEN = 'b'.repeat(64);
    const altSurface = { portion: { dish_id: DRAFT }, layers: ['data:image/webp;base64,alt'] };

    for (const failingAsset of ['image', 'surface'] as const) {
      const states: Array<Record<string, unknown> | undefined> = [];
      const autoRefs: boolean[] = [];
      const revokedUrls: string[] = [];
      let releaseGenerated!: () => void;
      const generatedGate = new Promise<void>((resolve) => {
        releaseGenerated = resolve;
      });
      const controller = new AbortController();
      type ReviewCandidate = {
        status: 'processing' | 'needs_review' | 'failed';
        approved: boolean;
        hasRelief?: boolean;
        reviewToken?: string;
        updatedAt?: string;
      };
      const applier = createPortionReviewApplier<ReviewCandidate | null>({
        signal: controller.signal,
        isCurrent: () => true,
        readImage: async (reviewToken, automaticReference) => {
          if (automaticReference && failingAsset === 'image') {
            throw new OwnerMenuApiError(503, 'service_unavailable');
          }
          return new Blob([reviewToken], { type: 'image/svg+xml' });
        },
        readSurface: async (_reviewToken, automaticReference) => {
          if (automaticReference && failingAsset === 'surface') {
            throw new OwnerMenuApiError(503, 'service_unavailable');
          }
          return altSurface as never;
        },
        setPortionReview: (next) => {
          states.push(next as Record<string, unknown> | undefined);
        },
        onAutomaticReferenceChange: (useAutomaticReference) => {
          autoRefs.push(useAutomaticReference);
        },
        createObjectURL: () => (autoRefs.length === 0 ? 'blob:alternate' : 'blob:generated'),
        revokeObjectURL: (url) => {
          revokedUrls.push(url);
        },
      });

      const pending = reopenAndPollPortionReview<ReviewCandidate | null>({
        savedAlternate: true,
        formAlternateCleared: false,
        signal: controller.signal,
        read: async (automaticReference) => {
          if (!automaticReference) {
            return {
              status: 'needs_review',
              approved: false,
              hasRelief: true,
              reviewToken: ALT_TOKEN,
              updatedAt: '2026-12-17T09:00:00.000Z',
            };
          }
          await generatedGate;
          return {
            status: 'needs_review',
            approved: false,
            hasRelief: true,
            reviewToken: GEN_TOKEN,
            updatedAt: '2026-12-17T09:05:00.000Z',
          };
        },
        onProcessing: (useAutomaticReference) => {
          applier.onProcessing(useAutomaticReference);
        },
        onResolved: (result, useAutomaticReference) => applier.apply(result, useAutomaticReference),
      });

      // Wait for saved alternate preview (image + surface) to be applied and visible.
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      expect(states).toEqual([
        {
          status: 'needs_review',
          previewUrl: 'blob:alternate',
          surface: altSurface,
          approved: false,
          reviewToken: ALT_TOKEN,
          automaticReference: false,
        },
      ]);

      // Newer generated needs_review resolves, then fails while loading its image or surface.
      releaseGenerated();
      const finalResult = await pending;

      // Must NOT reject (no unavailable card) and must keep the usable alternate intact.
      expect(finalResult).toEqual({
        result: {
          status: 'needs_review',
          approved: false,
          hasRelief: true,
          reviewToken: ALT_TOKEN,
          updatedAt: '2026-12-17T09:00:00.000Z',
        },
        automaticReference: false,
      });
      expect(states).toEqual([
        {
          status: 'needs_review',
          previewUrl: 'blob:alternate',
          surface: altSurface,
          approved: false,
          reviewToken: ALT_TOKEN,
          automaticReference: false,
        },
      ]);
      expect(autoRefs).toEqual([false]);
      expect(revokedUrls).toEqual([]);
      applier.dispose();
      expect(revokedUrls).toEqual(['blob:alternate']);
    }

    // When no alternate was visible (404), a failed generated asset load still rejects for the editor.
    const noAltController = new AbortController();
    const noAltStates: Array<Record<string, unknown> | undefined> = [];
    const noAltApplier = createPortionReviewApplier<{
      status: 'processing' | 'needs_review' | 'failed';
      approved: boolean;
      hasRelief?: boolean;
      reviewToken?: string;
    } | null>({
      signal: noAltController.signal,
      isCurrent: () => true,
      readImage: async () => {
        throw new OwnerMenuApiError(503, 'service_unavailable');
      },
      readSurface: async () => altSurface as never,
      setPortionReview: (next) => {
        noAltStates.push(next as Record<string, unknown> | undefined);
      },
      createObjectURL: () => 'blob:unused',
      revokeObjectURL: () => {},
    });
    await expect(
      reopenAndPollPortionReview({
        savedAlternate: true,
        formAlternateCleared: false,
        signal: noAltController.signal,
        read: async (automaticReference) =>
          automaticReference
            ? {
                status: 'needs_review' as const,
                approved: false,
                hasRelief: true,
                reviewToken: GEN_TOKEN,
              }
            : null,
        onResolved: (result, useAutomaticReference) =>
          noAltApplier.apply(result, useAutomaticReference),
      }),
    ).rejects.toMatchObject({ status: 503, code: 'service_unavailable' });
    expect(noAltStates).toEqual([]);
  });

  it('keeps an already-loaded alternate visible across generated processing and failed generated asset load without refetching', async () => {
    const ALT_TOKEN = 'a'.repeat(64);
    const GEN_TOKEN = 'b'.repeat(64);
    const altSurface = { portion: { dish_id: DRAFT }, layers: ['data:image/webp;base64,alt'] };

    for (const failingAsset of ['image', 'surface'] as const) {
      vi.useFakeTimers();
      try {
        const states: Array<Record<string, unknown> | undefined> = [];
        const autoRefs: boolean[] = [];
        const revokedUrls: string[] = [];
        let altImageReads = 0;
        let altSurfaceReads = 0;
        let generatedReads = 0;
        let releaseGeneratedFirst!: () => void;
        const generatedFirstGate = new Promise<void>((resolve) => {
          releaseGeneratedFirst = resolve;
        });

        const controller = new AbortController();
        type ReviewCandidate = {
          status: 'processing' | 'needs_review' | 'failed';
          approved: boolean;
          hasRelief?: boolean;
          reviewToken?: string;
          acceptedAt?: string;
        };
        const applier = createPortionReviewApplier<ReviewCandidate | null>({
          signal: controller.signal,
          isCurrent: () => true,
          readImage: async (reviewToken, automaticReference) => {
            if (!automaticReference) {
              altImageReads += 1;
              return new Blob([reviewToken], { type: 'image/svg+xml' });
            }
            if (failingAsset === 'image') {
              throw new OwnerMenuApiError(503, 'service_unavailable');
            }
            return new Blob([reviewToken], { type: 'image/svg+xml' });
          },
          readSurface: async (_reviewToken, automaticReference) => {
            if (!automaticReference) {
              altSurfaceReads += 1;
              return altSurface as never;
            }
            if (failingAsset === 'surface') {
              throw new OwnerMenuApiError(503, 'service_unavailable');
            }
            return altSurface as never;
          },
          setPortionReview: (next) => {
            states.push(next as Record<string, unknown> | undefined);
          },
          onAutomaticReferenceChange: (useAutomaticReference) => {
            autoRefs.push(useAutomaticReference);
          },
          createObjectURL: () => (autoRefs.length === 0 ? 'blob:alternate' : 'blob:generated'),
          revokeObjectURL: (url) => {
            revokedUrls.push(url);
          },
        });

        const pending = reopenAndPollPortionReview<ReviewCandidate | null>({
          savedAlternate: true,
          formAlternateCleared: false,
          signal: controller.signal,
          read: async (automaticReference) => {
            if (!automaticReference) {
              return {
                status: 'needs_review',
                approved: false,
                hasRelief: true,
                reviewToken: ALT_TOKEN,
                acceptedAt: '2026-12-17T09:00:00.000Z',
              };
            }
            generatedReads += 1;
            if (generatedReads === 1) {
              await generatedFirstGate;
              return {
                status: 'processing',
                approved: false,
                acceptedAt: '2026-12-17T09:05:00.000Z',
              };
            }
            return {
              status: 'needs_review',
              approved: false,
              hasRelief: true,
              reviewToken: GEN_TOKEN,
              acceptedAt: '2026-12-17T09:05:00.000Z',
            };
          },
          onProcessing: (useAutomaticReference) => {
            applier.onProcessing(useAutomaticReference);
          },
          onResolved: (result, useAutomaticReference) =>
            applier.apply(result, useAutomaticReference),
        });

        // Wait for alternate to load and display.
        for (let i = 0; i < 10; i += 1) await Promise.resolve();
        expect(states).toEqual([
          {
            status: 'needs_review',
            previewUrl: 'blob:alternate',
            surface: altSurface,
            approved: false,
            reviewToken: ALT_TOKEN,
            automaticReference: false,
          },
        ]);
        expect(altImageReads).toBe(1);
        expect(altSurfaceReads).toBe(1);

        // Generated processing arrives -> loaded alternate must stay visible.
        releaseGeneratedFirst();
        for (let i = 0; i < 10; i += 1) await Promise.resolve();
        expect(states).toHaveLength(1);
        expect(autoRefs).toEqual([false]);

        // Next poll returns generated needs_review whose image/surface fails 503.
        await vi.advanceTimersByTimeAsync(PORTION_POLL_INTERVAL_MS);
        const finalResult = await pending;

        expect(finalResult).toEqual({
          result: {
            status: 'needs_review',
            approved: false,
            hasRelief: true,
            reviewToken: ALT_TOKEN,
            acceptedAt: '2026-12-17T09:00:00.000Z',
          },
          automaticReference: false,
        });
        // Alternate stayed visible throughout with zero refetches and zero unavailable cards.
        expect(altImageReads).toBe(1);
        expect(altSurfaceReads).toBe(1);
        expect(states).toEqual([
          {
            status: 'needs_review',
            previewUrl: 'blob:alternate',
            surface: altSurface,
            approved: false,
            reviewToken: ALT_TOKEN,
            automaticReference: false,
          },
        ]);
        expect(autoRefs).toEqual([false]);
        expect(revokedUrls).toEqual([]);
        applier.dispose();
        expect(revokedUrls).toEqual(['blob:alternate']);
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it('falls back to latestAlternate when generated needs_review fails its image load before alternateLane finishes applying', async () => {
    const ALT_TOKEN = 'c'.repeat(64);
    const GEN_TOKEN = 'd'.repeat(64);
    const altSurface = { portion: { dish_id: DRAFT }, layers: ['data:image/webp;base64,alt'] };
    type ReviewCandidate = {
      status: 'processing' | 'needs_review' | 'failed';
      approved: boolean;
      hasRelief?: boolean;
      reviewToken?: string;
      updatedAt?: string;
    };

    // Subcase A: generated resolves needs_review (503 image) BEFORE alternate metadata settles.
    {
      const states: Array<Record<string, unknown> | undefined> = [];
      let releaseAlternateMetadata!: () => void;
      const alternateMetadataGate = new Promise<void>((resolve) => {
        releaseAlternateMetadata = resolve;
      });
      const controller = new AbortController();
      const applier = createPortionReviewApplier<ReviewCandidate | null>({
        signal: controller.signal,
        isCurrent: () => true,
        readImage: async (reviewToken, automaticReference) => {
          if (automaticReference) {
            throw new OwnerMenuApiError(503, 'service_unavailable');
          }
          return new Blob([reviewToken], { type: 'image/svg+xml' });
        },
        readSurface: async () => altSurface as never,
        setPortionReview: (next) => {
          states.push(next as Record<string, unknown> | undefined);
        },
        createObjectURL: () => 'blob:fallback-alternate',
        revokeObjectURL: () => {},
      });

      const pending = reopenAndPollPortionReview<ReviewCandidate | null>({
        savedAlternate: true,
        formAlternateCleared: false,
        signal: controller.signal,
        read: async (automaticReference) => {
          if (automaticReference) {
            return {
              status: 'needs_review',
              approved: false,
              hasRelief: true,
              reviewToken: GEN_TOKEN,
              updatedAt: '2026-12-17T09:05:00.000Z',
            };
          }
          await alternateMetadataGate;
          return {
            status: 'needs_review',
            approved: false,
            hasRelief: true,
            reviewToken: ALT_TOKEN,
            updatedAt: '2026-12-17T09:00:00.000Z',
          };
        },
        onProcessing: (useAutomaticReference) => {
          applier.onProcessing(useAutomaticReference);
        },
        onResolved: (result, useAutomaticReference) => applier.apply(result, useAutomaticReference),
      });

      // Let generatedLane finish and fail its 503 image fetch while alternate metadata is still pending.
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      expect(states).toEqual([]);

      // Release alternate metadata -> alternateLane skips apply because generated was newer,
      // then fallbackAlternate recovers via ensureAlternateResolved() and displays alternate.
      releaseAlternateMetadata();
      const finalResult = await pending;
      expect(finalResult).toEqual({
        result: {
          status: 'needs_review',
          approved: false,
          hasRelief: true,
          reviewToken: ALT_TOKEN,
          updatedAt: '2026-12-17T09:00:00.000Z',
        },
        automaticReference: false,
      });
      expect(states).toEqual([
        {
          status: 'needs_review',
          previewUrl: 'blob:fallback-alternate',
          surface: altSurface,
          approved: false,
          reviewToken: ALT_TOKEN,
          automaticReference: false,
        },
      ]);
      applier.dispose();
    }

    // Subcase B: alternateLane is mid-image-fetch when generated resolves (503 image):
    // generated lets the in-flight alternate load settle first without aborting or refetching it,
    // then keeps the rendered alternate visible when generated fails 503.
    {
      const states: Array<Record<string, unknown> | undefined> = [];
      let releaseGeneratedMetadata!: () => void;
      const generatedMetadataGate = new Promise<void>((resolve) => {
        releaseGeneratedMetadata = resolve;
      });
      let releaseAlternateImage!: () => void;
      const alternateImageGate = new Promise<void>((resolve) => {
        releaseAlternateImage = resolve;
      });
      let altImageAttempts = 0;
      let altImageSignal: AbortSignal | undefined;
      const controller = new AbortController();
      const applier = createPortionReviewApplier<ReviewCandidate | null>({
        signal: controller.signal,
        isCurrent: () => true,
        readImage: async (reviewToken, automaticReference, options) => {
          if (automaticReference) {
            throw new OwnerMenuApiError(503, 'service_unavailable');
          }
          altImageAttempts += 1;
          altImageSignal = options.signal;
          await alternateImageGate;
          if (options.signal.aborted) {
            throw new OwnerMenuApiError(0, 'aborted');
          }
          return new Blob([reviewToken], { type: 'image/svg+xml' });
        },
        readSurface: async () => altSurface as never,
        setPortionReview: (next) => {
          states.push(next as Record<string, unknown> | undefined);
        },
        createObjectURL: () => 'blob:fallback-alternate-settled-first',
        revokeObjectURL: () => {},
      });

      const pending = reopenAndPollPortionReview<ReviewCandidate | null>({
        savedAlternate: true,
        formAlternateCleared: false,
        signal: controller.signal,
        read: async (automaticReference) => {
          if (!automaticReference) {
            return {
              status: 'needs_review',
              approved: false,
              hasRelief: true,
              reviewToken: ALT_TOKEN,
              updatedAt: '2026-12-17T09:00:00.000Z',
            };
          }
          await generatedMetadataGate;
          return {
            status: 'needs_review',
            approved: false,
            hasRelief: true,
            reviewToken: GEN_TOKEN,
            updatedAt: '2026-12-17T09:05:00.000Z',
          };
        },
        onProcessing: (useAutomaticReference) => {
          applier.onProcessing(useAutomaticReference);
        },
        onResolved: (result, useAutomaticReference) => applier.apply(result, useAutomaticReference),
      });

      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      expect(altImageAttempts).toBe(1);
      expect(states).toEqual([]);

      releaseGeneratedMetadata();
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      // In-flight alternate image request must NOT be aborted when generated metadata arrives.
      expect(altImageSignal?.aborted).toBe(false);

      releaseAlternateImage();
      const finalResult = await pending;
      expect(altImageAttempts).toBe(1);
      expect(finalResult).toEqual({
        result: {
          status: 'needs_review',
          approved: false,
          hasRelief: true,
          reviewToken: ALT_TOKEN,
          updatedAt: '2026-12-17T09:00:00.000Z',
        },
        automaticReference: false,
      });
      expect(states).toEqual([
        {
          status: 'needs_review',
          previewUrl: 'blob:fallback-alternate-settled-first',
          surface: altSurface,
          approved: false,
          reviewToken: ALT_TOKEN,
          automaticReference: false,
        },
      ]);
      applier.dispose();
    }

    // Subcase C: if fallback ensureAlternateResolved() ALSO fails (503), rethrow generatedOnResolvedError.
    {
      const controller = new AbortController();
      const applier = createPortionReviewApplier<ReviewCandidate | null>({
        signal: controller.signal,
        isCurrent: () => true,
        readImage: async () => {
          throw new OwnerMenuApiError(503, 'service_unavailable');
        },
        readSurface: async () => altSurface as never,
        setPortionReview: () => {},
        createObjectURL: () => 'blob:unused',
        revokeObjectURL: () => {},
      });

      await expect(
        reopenAndPollPortionReview<ReviewCandidate | null>({
          savedAlternate: true,
          formAlternateCleared: false,
          signal: controller.signal,
          read: async (automaticReference) => ({
            status: 'needs_review',
            approved: false,
            hasRelief: true,
            reviewToken: automaticReference ? GEN_TOKEN : ALT_TOKEN,
            updatedAt: automaticReference ? '2026-12-17T09:05:00.000Z' : '2026-12-17T09:00:00.000Z',
          }),
          onResolved: (result, useAutomaticReference) =>
            applier.apply(result, useAutomaticReference),
        }),
      ).rejects.toMatchObject({ status: 503, code: 'service_unavailable' });
    }
  });

  it('renders saved alternate while a newer generated processing status is polling and promotes generated only once its assets apply', async () => {
    vi.useFakeTimers();
    const ALT_TOKEN = 'e'.repeat(64);
    const GEN_TOKEN = 'f'.repeat(64);
    const altSurface = { portion: { dish_id: DRAFT }, layers: ['data:image/webp;base64,alt'] };
    const genSurface = { portion: { dish_id: DRAFT }, layers: ['data:image/webp;base64,gen'] };
    type ReviewCandidate = {
      status: 'processing' | 'needs_review' | 'failed';
      approved: boolean;
      hasRelief?: boolean;
      reviewToken?: string;
      acceptedAt?: string;
    };

    const states: Array<Record<string, unknown> | undefined> = [];
    let releaseAlternateMetadata!: () => void;
    const alternateMetadataGate = new Promise<void>((resolve) => {
      releaseAlternateMetadata = resolve;
    });
    let releaseSecondGeneratedGet!: () => void;
    const secondGeneratedGetGate = new Promise<void>((resolve) => {
      releaseSecondGeneratedGet = resolve;
    });
    let releaseGeneratedImage!: () => void;
    const generatedImageGate = new Promise<void>((resolve) => {
      releaseGeneratedImage = resolve;
    });
    let generatedReads = 0;

    const controller = new AbortController();
    const applier = createPortionReviewApplier<ReviewCandidate | null>({
      signal: controller.signal,
      isCurrent: () => true,
      readImage: async (reviewToken, automaticReference) => {
        if (automaticReference) {
          await generatedImageGate;
        }
        return new Blob([reviewToken], { type: 'image/svg+xml' });
      },
      readSurface: async (_reviewToken, automaticReference) =>
        (automaticReference ? genSurface : altSurface) as never,
      setPortionReview: (next) => {
        states.push(next as Record<string, unknown> | undefined);
      },
      createObjectURL: (blob) =>
        blob.size > 0 && states.at(-1)?.status === 'needs_review'
          ? 'blob:generated'
          : 'blob:alternate',
      revokeObjectURL: () => {},
    });

    const pending = reopenAndPollPortionReview<ReviewCandidate | null>({
      savedAlternate: true,
      formAlternateCleared: false,
      signal: controller.signal,
      read: async (automaticReference) => {
        if (automaticReference) {
          generatedReads += 1;
          if (generatedReads === 1) {
            return {
              status: 'processing',
              approved: false,
              acceptedAt: '2026-12-17T09:05:00.000Z',
            };
          }
          await secondGeneratedGetGate;
          return {
            status: 'needs_review',
            approved: false,
            hasRelief: true,
            reviewToken: GEN_TOKEN,
            acceptedAt: '2026-12-17T09:05:00.000Z',
          };
        }
        await alternateMetadataGate;
        return {
          status: 'needs_review',
          approved: false,
          hasRelief: true,
          reviewToken: ALT_TOKEN,
          acceptedAt: '2026-12-17T09:00:00.000Z',
        };
      },
      onProcessing: (useAutomaticReference) => {
        applier.onProcessing(useAutomaticReference);
      },
      onResolved: (result, useAutomaticReference) => applier.apply(result, useAutomaticReference),
    });

    // 1. Newer generated processing arrives BEFORE saved alternate metadata.
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    expect(generatedReads).toBe(1);
    expect(states).toEqual([{ status: 'processing', automaticReference: true }]);

    // Advance to start the 2nd generated GET (which stays held), then release saved alternate metadata.
    await vi.advanceTimersByTimeAsync(PORTION_POLL_INTERVAL_MS);
    expect(generatedReads).toBe(2);
    releaseAlternateMetadata();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();

    // 2. Saved alternate MUST be rendered and visible while the 2nd generated GET is still held!
    expect(generatedReads).toBe(2);
    expect(states.at(-1)).toEqual({
      status: 'needs_review',
      previewUrl: 'blob:alternate',
      surface: altSurface,
      approved: false,
      reviewToken: ALT_TOKEN,
      automaticReference: false,
    });

    // 3. Release 2nd generated GET (needs_review), but keep generated image fetch held:
    // saved alternate must stay visible until generated assets finish applying.
    releaseSecondGeneratedGet();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(states.at(-1)).toEqual({
      status: 'needs_review',
      previewUrl: 'blob:alternate',
      surface: altSurface,
      approved: false,
      reviewToken: ALT_TOKEN,
      automaticReference: false,
    });

    // 4. Release generated assets -> generated result is promoted and displayed.
    releaseGeneratedImage();
    const finalResult = await pending;
    expect(finalResult).toEqual({
      result: {
        status: 'needs_review',
        approved: false,
        hasRelief: true,
        reviewToken: GEN_TOKEN,
        acceptedAt: '2026-12-17T09:05:00.000Z',
      },
      automaticReference: true,
    });
    expect(states.at(-1)).toEqual({
      status: 'needs_review',
      previewUrl: 'blob:generated',
      surface: genSurface,
      approved: false,
      reviewToken: GEN_TOKEN,
      automaticReference: true,
    });
    expect(vi.getTimerCount()).toBe(0);
    applier.dispose();
  });

  it('continues single-reference retries past 3 transient 503s within the shared 340s deadline for both no-alternate and cleared-alternate paths', async () => {
    const cases = [
      {
        label: 'no-alternate',
        savedAlternate: false,
        formAlternateCleared: false,
        expectedAutomaticReference: false,
        token: '7'.repeat(64),
      },
      {
        label: 'cleared-alternate',
        savedAlternate: true,
        formAlternateCleared: true,
        expectedAutomaticReference: true,
        token: '8'.repeat(64),
      },
    ] as const;

    for (const testCase of cases) {
      vi.useFakeTimers();
      try {
        const startMs = Date.now();
        let calls = 0;
        const observedAutoRefs: boolean[] = [];
        const observedTimeouts: number[] = [];
        const resolvedHistory: Array<{
          status: string;
          reviewToken?: string | null;
          automaticReference: boolean;
        }> = [];
        const controller = new AbortController();

        const pending = reopenAndPollPortionReview<{
          status: 'needs_review' | 'processing';
          reviewToken: string;
          updatedAt: string;
        } | null>({
          savedAlternate: testCase.savedAlternate,
          formAlternateCleared: testCase.formAlternateCleared,
          signal: controller.signal,
          onResolved: (result, automaticReference) => {
            if (result) {
              resolvedHistory.push({
                status: result.status,
                reviewToken: result.reviewToken,
                automaticReference,
              });
            }
          },
          read: async (automaticReference, options) => {
            calls += 1;
            observedAutoRefs.push(automaticReference);
            observedTimeouts.push(options.timeoutMs);
            if (calls <= 3) {
              throw new OwnerMenuApiError(503, 'service_unavailable');
            }
            return {
              status: 'needs_review' as const,
              reviewToken: testCase.token,
              updatedAt: '2026-12-17T09:05:00.000Z',
            };
          },
        });

        // Exhaust the 3 fast discovery attempts (initial + 250ms + 500ms).
        await vi.advanceTimersByTimeAsync(750);
        expect(calls).toBe(3);

        // Next poll interval issues the 4th GET using the same selected reference within the 340s deadline.
        await vi.advanceTimersByTimeAsync(PORTION_POLL_INTERVAL_MS);
        const finalResult = await pending;
        expect(calls).toBe(4);
        expect(observedAutoRefs).toEqual([
          testCase.expectedAutomaticReference,
          testCase.expectedAutomaticReference,
          testCase.expectedAutomaticReference,
          testCase.expectedAutomaticReference,
        ]);
        const elapsedMs = Date.now() - startMs;
        expect(elapsedMs).toBe(750 + PORTION_POLL_INTERVAL_MS);
        expect(observedTimeouts[observedTimeouts.length - 1]).toBe(
          PORTION_POLL_LIMIT_MS - elapsedMs,
        );
        expect(finalResult).toEqual({
          result: {
            status: 'needs_review',
            reviewToken: testCase.token,
            updatedAt: '2026-12-17T09:05:00.000Z',
          },
          automaticReference: testCase.expectedAutomaticReference,
        });
        expect(resolvedHistory).toEqual([
          {
            status: 'needs_review',
            reviewToken: testCase.token,
            automaticReference: testCase.expectedAutomaticReference,
          },
        ]);
        expect(vi.getTimerCount()).toBe(0);

        // Persistent 503 until deadline expires rejects with 503 and leaves 0 timers.
        const exhaustedController = new AbortController();
        const exhausted = reopenAndPollPortionReview<{
          status: 'needs_review';
          reviewToken: string;
        } | null>({
          savedAlternate: testCase.savedAlternate,
          formAlternateCleared: testCase.formAlternateCleared,
          signal: exhaustedController.signal,
          limitMs: 6_000,
          read: async () => {
            throw new OwnerMenuApiError(503, 'service_unavailable');
          },
        });
        const exhaustedRejection = exhausted.catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(7_000);
        await expect(exhaustedRejection).resolves.toMatchObject({
          status: 503,
          code: 'service_unavailable',
        });
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it('emits generated processing and does not throw alternate asset error when alternate assets fail while generated recovers from 503s into processing', async () => {
    vi.useFakeTimers();
    try {
      const ALT_TOKEN = '9'.repeat(64);
      const processingEvents: boolean[] = [];
      let genReads = 0;

      const controller = new AbortController();
      const pending = reopenAndPollPortionReview<{
        status: 'processing' | 'needs_review';
        reviewToken?: string;
        updatedAt?: string;
      } | null>({
        savedAlternate: true,
        formAlternateCleared: false,
        signal: controller.signal,
        intervalMs: 1_000,
        limitMs: 5_000,
        read: async (automaticReference) => {
          if (!automaticReference) {
            return {
              status: 'needs_review',
              reviewToken: ALT_TOKEN,
              updatedAt: '2026-12-17T09:00:00.000Z',
            };
          }
          genReads += 1;
          if (genReads <= 3) {
            throw new OwnerMenuApiError(503, 'service_unavailable');
          }
          return {
            status: 'processing',
            updatedAt: '2026-12-17T09:05:00.000Z',
          };
        },
        onProcessing: (automaticReference) => {
          processingEvents.push(automaticReference);
        },
        onResolved: async (_result, automaticReference) => {
          if (!automaticReference) {
            throw new OwnerMenuApiError(503, 'alternate_asset_unavailable');
          }
          return true;
        },
      });

      await vi.advanceTimersByTimeAsync(6_000);
      const result = await pending;
      expect(processingEvents).toContain(true);
      expect(result).toEqual({
        result: {
          status: 'processing',
          updatedAt: '2026-12-17T09:05:00.000Z',
        },
        automaticReference: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets an already-started alternate asset load settle past the 340s deadline when generated is still processing, falling back only if the load fails', async () => {
    const ALT_TOKEN = 'a'.repeat(64);
    const altSurface = { portion: { dish_id: DRAFT }, layers: ['data:image/webp;base64,alt'] };
    type ReviewCandidate = {
      status: 'processing' | 'needs_review' | 'failed';
      approved: boolean;
      hasRelief?: boolean;
      reviewToken?: string;
      acceptedAt?: string;
    };

    // Subcase A: Alternate metadata arrives at 339s and image load is still in flight at 340s ->
    // 340s deadline does NOT cancel alternate image load; once it resolves, alternate renders
    // cleanly without showing unavailable.
    {
      vi.useFakeTimers();
      try {
        const states: Array<Record<string, unknown> | undefined> = [];
        let releaseAlternateMetadata!: () => void;
        const alternateMetadataGate = new Promise<void>((resolve) => {
          releaseAlternateMetadata = resolve;
        });
        let releaseAlternateImage!: () => void;
        const alternateImageGate = new Promise<void>((resolve) => {
          releaseAlternateImage = resolve;
        });
        let altImageSignal: AbortSignal | undefined;
        let altImageStarted = false;

        const controller = new AbortController();
        const applier = createPortionReviewApplier<ReviewCandidate | null>({
          signal: controller.signal,
          isCurrent: () => true,
          readImage: async (reviewToken, _automaticReference, options) => {
            altImageStarted = true;
            altImageSignal = options.signal;
            await alternateImageGate;
            if (options.signal.aborted) {
              throw new OwnerMenuApiError(0, 'aborted');
            }
            return new Blob([reviewToken], { type: 'image/svg+xml' });
          },
          readSurface: async () => altSurface as never,
          setPortionReview: (next) => {
            states.push(next as Record<string, unknown> | undefined);
          },
          createObjectURL: () => 'blob:alternate-settled-after-deadline',
          revokeObjectURL: () => {},
        });

        const pending = reopenAndPollPortionReview<ReviewCandidate | null>({
          savedAlternate: true,
          formAlternateCleared: false,
          signal: controller.signal,
          read: async (automaticReference) => {
            if (automaticReference) {
              return {
                status: 'processing',
                approved: false,
                acceptedAt: '2026-12-17T09:05:00.000Z',
              };
            }
            await alternateMetadataGate;
            return {
              status: 'needs_review',
              approved: false,
              hasRelief: true,
              reviewToken: ALT_TOKEN,
              acceptedAt: '2026-12-17T09:00:00.000Z',
            };
          },
          onProcessing: (useAutomaticReference) => {
            applier.onProcessing(useAutomaticReference);
          },
          onResolved: (result, useAutomaticReference) =>
            applier.apply(result, useAutomaticReference),
        });

        // Advance to 339s with generated still processing, then release saved alternate metadata.
        await vi.advanceTimersByTimeAsync(PORTION_POLL_LIMIT_MS - 1_000);
        releaseAlternateMetadata();
        for (let i = 0; i < 10; i += 1) await Promise.resolve();
        expect(altImageStarted).toBe(true);
        expect(altImageSignal?.aborted).toBe(false);

        // Cross the 340s deadline while alternate image fetch is still in flight.
        await vi.advanceTimersByTimeAsync(2_000);
        for (let i = 0; i < 10; i += 1) await Promise.resolve();

        // Alternate image load MUST NOT be aborted, and unavailable fallback MUST NOT be shown.
        expect(altImageSignal?.aborted).toBe(false);
        expect(states.some((s) => s?.status === 'unavailable')).toBe(false);

        // Alternate image resolves under its own timeout -> alternate renders cleanly.
        releaseAlternateImage();
        const finalResult = await pending;
        expect(finalResult).toEqual({
          result: {
            status: 'needs_review',
            approved: false,
            hasRelief: true,
            reviewToken: ALT_TOKEN,
            acceptedAt: '2026-12-17T09:00:00.000Z',
          },
          automaticReference: false,
        });
        expect(states.some((s) => s?.status === 'unavailable')).toBe(false);
        expect(states.at(-1)).toEqual({
          status: 'needs_review',
          previewUrl: 'blob:alternate-settled-after-deadline',
          surface: altSurface,
          approved: false,
          reviewToken: ALT_TOKEN,
          automaticReference: false,
        });
        expect(vi.getTimerCount()).toBe(0);
        applier.dispose();
      } finally {
        vi.useRealTimers();
      }
    }

    // Subcase B: Same 339s / 340s timing, but the in-flight alternate asset load fails after 340s ->
    // falls back cleanly to generated processing / unavailable without throwing alternate error.
    {
      vi.useFakeTimers();
      try {
        const states: Array<Record<string, unknown> | undefined> = [];
        let releaseAlternateMetadata!: () => void;
        const alternateMetadataGate = new Promise<void>((resolve) => {
          releaseAlternateMetadata = resolve;
        });
        let rejectAlternateImage!: (error: Error) => void;
        const alternateImageGate = new Promise<never>((_resolve, reject) => {
          rejectAlternateImage = reject;
        });
        let altImageSignal: AbortSignal | undefined;

        const controller = new AbortController();
        const applier = createPortionReviewApplier<ReviewCandidate | null>({
          signal: controller.signal,
          isCurrent: () => true,
          readImage: async (_reviewToken, _automaticReference, options) => {
            altImageSignal = options.signal;
            return await alternateImageGate;
          },
          readSurface: async () => altSurface as never,
          setPortionReview: (next) => {
            states.push(next as Record<string, unknown> | undefined);
          },
          createObjectURL: () => 'blob:unused',
          revokeObjectURL: () => {},
        });

        const pending = reopenAndPollPortionReview<ReviewCandidate | null>({
          savedAlternate: true,
          formAlternateCleared: false,
          signal: controller.signal,
          read: async (automaticReference) => {
            if (automaticReference) {
              return {
                status: 'processing',
                approved: false,
                acceptedAt: '2026-12-17T09:05:00.000Z',
              };
            }
            await alternateMetadataGate;
            return {
              status: 'needs_review',
              approved: false,
              hasRelief: true,
              reviewToken: ALT_TOKEN,
              acceptedAt: '2026-12-17T09:00:00.000Z',
            };
          },
          onProcessing: (useAutomaticReference) => {
            applier.onProcessing(useAutomaticReference);
          },
          onResolved: (result, useAutomaticReference) =>
            applier.apply(result, useAutomaticReference),
        });

        await vi.advanceTimersByTimeAsync(PORTION_POLL_LIMIT_MS - 1_000);
        releaseAlternateMetadata();
        for (let i = 0; i < 10; i += 1) await Promise.resolve();
        await vi.advanceTimersByTimeAsync(2_000);
        for (let i = 0; i < 10; i += 1) await Promise.resolve();
        expect(altImageSignal?.aborted).toBe(false);
        expect(states.some((s) => s?.status === 'unavailable')).toBe(false);

        // Alternate image fails with its own timeout / 503 -> falls back to unavailable cleanly.
        rejectAlternateImage(new OwnerMenuApiError(503, 'service_unavailable'));
        const finalResult = await pending;
        expect(finalResult).toEqual({
          result: {
            status: 'processing',
            approved: false,
            acceptedAt: '2026-12-17T09:05:00.000Z',
          },
          automaticReference: true,
        });
        expect(states.at(-1)).toMatchObject({
          status: 'unavailable',
          automaticReference: true,
        });
        expect(vi.getTimerCount()).toBe(0);
        applier.dispose();
      } finally {
        vi.useRealTimers();
      }
    }

    // Subcase C: Caller abort (unmount/dish-switch) cancels the post-deadline alternate load immediately.
    {
      vi.useFakeTimers();
      try {
        let releaseAlternateMetadata!: () => void;
        const alternateMetadataGate = new Promise<void>((resolve) => {
          releaseAlternateMetadata = resolve;
        });
        let altImageSignal: AbortSignal | undefined;

        const controller = new AbortController();
        const applier = createPortionReviewApplier<ReviewCandidate | null>({
          signal: controller.signal,
          isCurrent: () => true,
          readImage: (_reviewToken, _automaticReference, options) => {
            altImageSignal = options.signal;
            return new Promise<Blob>((_resolve, reject) => {
              options.signal.addEventListener('abort', () =>
                reject(new OwnerMenuApiError(0, 'aborted')),
              );
            });
          },
          readSurface: async () => altSurface as never,
          setPortionReview: () => {},
        });

        const pending = reopenAndPollPortionReview<ReviewCandidate | null>({
          savedAlternate: true,
          formAlternateCleared: false,
          signal: controller.signal,
          read: async (automaticReference) => {
            if (automaticReference) {
              return {
                status: 'processing',
                approved: false,
                acceptedAt: '2026-12-17T09:05:00.000Z',
              };
            }
            await alternateMetadataGate;
            return {
              status: 'needs_review',
              approved: false,
              hasRelief: true,
              reviewToken: ALT_TOKEN,
              acceptedAt: '2026-12-17T09:00:00.000Z',
            };
          },
          onProcessing: (useAutomaticReference) => {
            applier.onProcessing(useAutomaticReference);
          },
          onResolved: (result, useAutomaticReference) =>
            applier.apply(result, useAutomaticReference),
        });

        await vi.advanceTimersByTimeAsync(PORTION_POLL_LIMIT_MS - 1_000);
        releaseAlternateMetadata();
        for (let i = 0; i < 10; i += 1) await Promise.resolve();
        await vi.advanceTimersByTimeAsync(2_000);
        for (let i = 0; i < 10; i += 1) await Promise.resolve();
        expect(altImageSignal?.aborted).toBe(false);

        controller.abort();
        expect(altImageSignal?.aborted).toBe(true);
        await pending;
        expect(vi.getTimerCount()).toBe(0);
        applier.dispose();
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it('lets an in-flight alternate image load settle before applying generated needs_review assets when generated metadata arrives early', async () => {
    const ALT_TOKEN = 'b'.repeat(64);
    const GEN_TOKEN = 'c'.repeat(64);
    const altSurface = { portion: { dish_id: DRAFT }, layers: ['data:image/webp;base64,alt'] };
    const genSurface = { portion: { dish_id: DRAFT }, layers: ['data:image/webp;base64,gen'] };
    type ReviewCandidate = {
      status: 'processing' | 'needs_review' | 'failed';
      approved: boolean;
      hasRelief?: boolean;
      reviewToken?: string;
      acceptedAt?: string;
    };

    // Subcase A: Generated metadata becomes ready via reopenAndPollPortionReview BEFORE the
    // saved alternate image resolves -> alternate image is NOT aborted, renders first, stays
    // visible while generated image loads, and then transitions to generated.
    {
      const states: Array<Record<string, unknown> | undefined> = [];
      const revokedUrls: string[] = [];
      let releaseGeneratedMetadata!: () => void;
      const generatedMetadataGate = new Promise<void>((resolve) => {
        releaseGeneratedMetadata = resolve;
      });
      let releaseAlternateImage!: () => void;
      const alternateImageGate = new Promise<void>((resolve) => {
        releaseAlternateImage = resolve;
      });
      let releaseGeneratedImage!: () => void;
      const generatedImageGate = new Promise<void>((resolve) => {
        releaseGeneratedImage = resolve;
      });
      let altImageSignal: AbortSignal | undefined;
      let genImageStarted = false;

      const controller = new AbortController();
      const applier = createPortionReviewApplier<ReviewCandidate | null>({
        signal: controller.signal,
        isCurrent: () => true,
        readImage: async (reviewToken, automaticReference, options) => {
          if (!automaticReference) {
            altImageSignal = options.signal;
            await alternateImageGate;
            if (options.signal.aborted) {
              throw new OwnerMenuApiError(0, 'aborted');
            }
            return new Blob([reviewToken], { type: 'image/svg+xml' });
          }
          genImageStarted = true;
          await generatedImageGate;
          return new Blob([reviewToken], { type: 'image/svg+xml' });
        },
        readSurface: async (_reviewToken, automaticReference) =>
          (automaticReference ? genSurface : altSurface) as never,
        setPortionReview: (next) => {
          states.push(next as Record<string, unknown> | undefined);
        },
        createObjectURL: () => (states.length === 0 ? 'blob:alternate' : 'blob:generated'),
        revokeObjectURL: (url) => {
          revokedUrls.push(url);
        },
      });

      const pending = reopenAndPollPortionReview<ReviewCandidate | null>({
        savedAlternate: true,
        formAlternateCleared: false,
        signal: controller.signal,
        read: async (automaticReference) => {
          if (!automaticReference) {
            return {
              status: 'needs_review',
              approved: false,
              hasRelief: true,
              reviewToken: ALT_TOKEN,
              acceptedAt: '2026-12-17T09:00:00.000Z',
            };
          }
          await generatedMetadataGate;
          return {
            status: 'needs_review',
            approved: false,
            hasRelief: true,
            reviewToken: GEN_TOKEN,
            acceptedAt: '2026-12-17T09:05:00.000Z',
          };
        },
        onProcessing: (useAutomaticReference) => {
          applier.onProcessing(useAutomaticReference);
        },
        onResolved: (result, useAutomaticReference) => applier.apply(result, useAutomaticReference),
      });

      // Alternate metadata settles first and begins loading alternate image.
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      expect(altImageSignal).toBeDefined();
      expect(altImageSignal?.aborted).toBe(false);
      expect(states).toEqual([]);

      // Release generated needs_review metadata BEFORE the alternate image resolves.
      releaseGeneratedMetadata();
      for (let i = 0; i < 10; i += 1) await Promise.resolve();

      // Alternate image fetch MUST NOT be aborted, and generated image must wait for alternate.
      expect(altImageSignal?.aborted).toBe(false);
      expect(genImageStarted).toBe(false);

      // Release alternate image -> alternate renders FIRST, then generated image fetch begins.
      releaseAlternateImage();
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      expect(states).toEqual([
        {
          status: 'needs_review',
          previewUrl: 'blob:alternate',
          surface: altSurface,
          approved: false,
          reviewToken: ALT_TOKEN,
          automaticReference: false,
        },
      ]);
      expect(genImageStarted).toBe(true);

      // Release generated image -> transitions smoothly from alternate to generated.
      releaseGeneratedImage();
      const finalResult = await pending;
      expect(finalResult).toEqual({
        result: {
          status: 'needs_review',
          approved: false,
          hasRelief: true,
          reviewToken: GEN_TOKEN,
          acceptedAt: '2026-12-17T09:05:00.000Z',
        },
        automaticReference: true,
      });
      expect(states).toEqual([
        {
          status: 'needs_review',
          previewUrl: 'blob:alternate',
          surface: altSurface,
          approved: false,
          reviewToken: ALT_TOKEN,
          automaticReference: false,
        },
        {
          status: 'needs_review',
          previewUrl: 'blob:generated',
          surface: genSurface,
          approved: false,
          reviewToken: GEN_TOKEN,
          automaticReference: true,
        },
      ]);
      expect(revokedUrls).toEqual(['blob:alternate']);
      applier.dispose();
    }

    // Subcase B: Direct createPortionReviewApplier ordering also waits for in-flight alternate
    // apply before starting generated needs_review asset fetch.
    {
      const states: Array<Record<string, unknown> | undefined> = [];
      let releaseAlternateImage!: () => void;
      const alternateImageGate = new Promise<void>((resolve) => {
        releaseAlternateImage = resolve;
      });
      let altImageSignal: AbortSignal | undefined;
      let genImageStarted = false;

      const controller = new AbortController();
      const applier = createPortionReviewApplier<ReviewCandidate | null>({
        signal: controller.signal,
        isCurrent: () => true,
        readImage: async (reviewToken, automaticReference, options) => {
          if (!automaticReference) {
            altImageSignal = options.signal;
            await alternateImageGate;
            return new Blob([reviewToken], { type: 'image/svg+xml' });
          }
          genImageStarted = true;
          return new Blob([reviewToken], { type: 'image/svg+xml' });
        },
        readSurface: async (_reviewToken, automaticReference) =>
          (automaticReference ? genSurface : altSurface) as never,
        setPortionReview: (next) => {
          states.push(next as Record<string, unknown> | undefined);
        },
        createObjectURL: () => (states.length === 0 ? 'blob:direct-alt' : 'blob:direct-gen'),
        revokeObjectURL: () => {},
      });

      const altApply = applier.apply(
        { status: 'needs_review', approved: false, hasRelief: true, reviewToken: ALT_TOKEN },
        false,
      );
      const genApply = applier.apply(
        { status: 'needs_review', approved: false, hasRelief: true, reviewToken: GEN_TOKEN },
        true,
      );

      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      expect(altImageSignal?.aborted).toBe(false);
      expect(genImageStarted).toBe(false);

      releaseAlternateImage();
      await Promise.all([altApply, genApply]);
      expect(states).toEqual([
        {
          status: 'needs_review',
          previewUrl: 'blob:direct-alt',
          surface: altSurface,
          approved: false,
          reviewToken: ALT_TOKEN,
          automaticReference: false,
        },
        {
          status: 'needs_review',
          previewUrl: 'blob:direct-gen',
          surface: genSurface,
          approved: false,
          reviewToken: GEN_TOKEN,
          automaticReference: true,
        },
      ]);
      applier.dispose();
    }
  });
});
