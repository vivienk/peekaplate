import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOwnerMenuClient, PORTION_TIMEOUT_MS } from '../owner-menu/api';
import {
  PORTION_POLL_INTERVAL_MS,
  PORTION_POLL_LIMIT_MS,
  pollPortionReview,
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
});
