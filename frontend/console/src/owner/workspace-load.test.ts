import type {
  ExtractionReviewSessionResponse,
  RestaurantProfile,
  RestaurantSetup,
} from '@peekaplate/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type DishDraft, type MenuJob, OwnerMenuApiError } from '../owner-menu/api';
import { openReviewSessions, readWorkspaceBase, reviewJobIds } from './workspace-load';

const venue = '11111111-1111-4111-8111-111111111111';
const setup = { venueId: venue } as RestaurantSetup;
const profile = { fields: { name: 'Leaf' } } as unknown as RestaurantProfile;
const job = (id: string, status: MenuJob['status'] = 'complete') => ({ id, status }) as MenuJob;
const draft = (job_id: string | null, extra: Partial<DishDraft> = {}) =>
  ({
    id: `d-${job_id}`,
    job_id,
    origin: 'extracted',
    review_status: 'pending',
    ...extra,
  }) as DishDraft;
const session = (jobId: string) => ({ jobId }) as unknown as ExtractionReviewSessionResponse;

// Latencies measured on production (owner-live waterfall, 2026-12-04): profile/setup ~1.47 s,
// jobs ~1.3 s, drafts ~1.6 s, review-session POSTs 4.43 s, 3.33 s and 3.61 s.
const after = <T>(ms: number, value: T) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

function measuredClient() {
  const log: string[] = [];
  const timed =
    <T>(name: string, ms: number, value: T | ((id: string) => T)) =>
    (_venue: string, id = '') => {
      log.push(`${Date.now()} start ${name}${id ? ` ${id}` : ''}`);
      return after(ms, typeof value === 'function' ? (value as (id: string) => T)(id) : value);
    };
  const latency: Record<string, number> = { j1: 4434, j2: 3325, j3: 3611 };
  return {
    log,
    client: {
      readProfile: vi.fn(timed('profile', 1473, profile)),
      readSetup: vi.fn(timed('setup', 1468, setup)),
      listJobs: vi.fn(timed('jobs', 1297, [job('j1'), job('j2'), job('j3')])),
      listDrafts: vi.fn(timed('drafts', 1592, [draft('j1'), draft('j2'), draft('j3')])),
      openReviewSession: vi.fn((_venue: string, jobId: string) => {
        log.push(`${Date.now()} start review ${jobId}`);
        return after(latency[jobId] ?? 0, session(jobId));
      }),
    },
  };
}

describe('owner workspace load (OL-1)', () => {
  afterEach(() => vi.useRealTimers());

  it('issues profile, setup and jobs together, and drafts only after jobs (#207)', async () => {
    vi.useFakeTimers({ now: 0 });
    const { client, log } = measuredClient();
    const base = readWorkspaceBase(client, venue);
    // Before any timer runs, the three independent reads are already in flight.
    expect(client.readProfile).toHaveBeenCalledTimes(1);
    expect(client.readSetup).toHaveBeenCalledTimes(1);
    expect(client.listJobs).toHaveBeenCalledTimes(1);
    expect(client.listDrafts).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1297);
    expect(client.listDrafts).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect(await base).toEqual({
      metadata: [profile, setup],
      jobs: [job('j1'), job('j2'), job('j3')],
      drafts: [draft('j1'), draft('j2'), draft('j3')],
    });
    expect(log).toEqual(['0 start profile', '0 start setup', '0 start jobs', '1297 start drafts']);
  });

  it('opens every review session at once and reaches first paint in ~2.9 s, all data in ~7.3 s (was ~17.4 s)', async () => {
    vi.useFakeTimers({ now: 0 });
    const { client, log } = measuredClient();
    let firstPaint = -1;
    let complete = -1;
    const run = (async () => {
      const base = await readWorkspaceBase(client, venue);
      firstPaint = Date.now();
      const { ids } = reviewJobIds(base.drafts, base.jobs);
      const opened = await openReviewSessions(client, venue, ids, (id) => `cmd-${id}`);
      complete = Date.now();
      return opened;
    })();
    await vi.runAllTimersAsync();
    const opened = await run;
    expect(Object.keys(opened.reviews).sort()).toEqual(['j1', 'j2', 'j3']);
    expect(opened.unavailable).toBe(false);
    // All three POSTs start in the same tick, right after drafts.
    expect(log.filter((line) => line.includes('review'))).toEqual([
      '2889 start review j1',
      '2889 start review j2',
      '2889 start review j3',
    ]);
    expect(client.openReviewSession).toHaveBeenCalledWith(venue, 'j2', 'cmd-j2');
    expect(firstPaint).toBe(2889);
    expect(complete).toBe(2889 + 4434);
    // The serial waterfall: 1473 + 1297 + 1592 + 4434 + 3325 + 3611 = 15732 ms of API time.
    expect(complete).toBeLessThan(15732 / 2);
  });

  it('keeps at most the concurrency limit of review sessions in flight', async () => {
    let inFlight = 0;
    let peak = 0;
    const client = {
      openReviewSession: vi.fn(async (_venue: string, jobId: string) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        return session(jobId);
      }),
    };
    const ids = Array.from({ length: 9 }, (_, i) => `j${i}`);
    const opened = await openReviewSessions(client, venue, ids, (id) => id, undefined, 3);
    expect(peak).toBe(3);
    expect(client.openReviewSession).toHaveBeenCalledTimes(9);
    expect(Object.keys(opened.reviews)).toHaveLength(9);
  });

  it('marks a failed session unavailable but keeps the others', async () => {
    const client = {
      openReviewSession: vi.fn(async (_venue: string, jobId: string) => {
        if (jobId === 'j2') throw new OwnerMenuApiError(503, 'review_unavailable');
        return session(jobId);
      }),
    };
    const opened = await openReviewSessions(client, venue, ['j1', 'j2', 'j3'], (id) => id);
    expect(Object.keys(opened.reviews).sort()).toEqual(['j1', 'j3']);
    expect(opened.unavailable).toBe(true);
  });

  it('rethrows an access denial from a session and stops issuing new ones', async () => {
    const denied = new OwnerMenuApiError(403, 'forbidden');
    const client = {
      openReviewSession: vi.fn(async (_venue: string, jobId: string) => {
        if (jobId === 'j1') throw denied;
        return session(jobId);
      }),
    };
    const ids = ['j1', 'j2', 'j3', 'j4'];
    await expect(openReviewSessions(client, venue, ids, (id) => id, undefined, 1)).rejects.toBe(
      denied,
    );
    expect(client.openReviewSession).toHaveBeenCalledTimes(1);
  });

  it('stops issuing sessions once a newer read supersedes this one', async () => {
    let current = true;
    const client = {
      openReviewSession: vi.fn(async (_venue: string, jobId: string) => {
        current = false;
        return session(jobId);
      }),
    };
    await openReviewSessions(
      client,
      venue,
      ['j1', 'j2'],
      (id) => id,
      () => current,
      1,
    );
    expect(client.openReviewSession).toHaveBeenCalledTimes(1);
  });

  it('drops metadata on a profile outage but rethrows a metadata access denial', async () => {
    const reads = (profileRead: () => Promise<RestaurantProfile | null>) => ({
      readProfile: profileRead,
      readSetup: async () => setup,
      listJobs: async () => [],
      listDrafts: async () => [],
    });
    expect(
      await readWorkspaceBase(
        reads(async () => {
          throw new OwnerMenuApiError(503, 'unavailable');
        }),
        venue,
      ),
    ).toEqual({ metadata: null, jobs: [], drafts: [] });
    const denied = new OwnerMenuApiError(401, 'unauthorized');
    await expect(
      readWorkspaceBase(
        reads(async () => {
          throw denied;
        }),
        venue,
      ),
    ).rejects.toBe(denied);
  });

  it('opens sessions only for extracted, live drafts of finished jobs', () => {
    expect(
      reviewJobIds(
        [
          draft('j1'),
          draft('j1'),
          draft('j2', { review_status: 'rejected' }),
          draft('j3', { origin: 'manual' }),
          draft(null),
          draft('j4'),
          draft('j5'),
        ],
        [job('j1'), job('j4', 'running'), job('j5', 'incomplete')],
      ),
    ).toEqual({ ids: ['j1', 'j5'], unavailable: true });
  });
});
