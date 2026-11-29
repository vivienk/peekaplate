import { ObservationTypeSchema } from '@peekaplate/contracts';
import { z } from 'zod';

const MAX_EVENTS = 5_000;
const MAX_RESPONSE_BYTES = 576_000;
const QUERY_TIMEOUT_MS = 5_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const uuid = z
  .string()
  .length(36)
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  .transform((value) => value.toLowerCase());
const reportEventType = ObservationTypeSchema.extract([
  'menu_viewed',
  'dish_viewed',
  'dish_detail_opened',
  'dish_activity_checkpoint',
  'dish_compared',
  'dish_portion_opened',
  'dish_saved',
]);

// shortcut: one bounded result for the owner pilot, use a provider endpoint with a stable snapshot if this cap is reached.
const query = `
SELECT DISTINCT toString(uuid) AS event_id,
  toString(properties.publication_revision_id) AS publication_id,
  event AS event_type
FROM events
WHERE event IN (
  ${reportEventType.options.map((type) => `'${type}'`).join(', ')}
)
  AND properties.environment = 'production'
  AND properties.venue_id = {venue_id}
  AND timestamp >= toDateTime64({window_start}, 3, 'UTC')
  AND timestamp < toDateTime64({window_end}, 3, 'UTC')
  AND properties.event_id = toString(uuid)
LIMIT ${MAX_EVENTS + 1}
`;

const eventTuple = z.tuple([uuid, uuid, reportEventType]);

const queryEnvelope = z.object({
  results: z.array(z.unknown()).max(MAX_EVENTS),
  columns: z
    .tuple([z.literal('event_id'), z.literal('publication_id'), z.literal('event_type')])
    .nullish(),
  hasMore: z.literal(false).nullish(),
  warnings: z.array(z.unknown()).max(0).nullish(),
  query_status: z.null().optional(),
  error: z.null().optional(),
});

export class OwnerReportPostHogUnavailableError extends Error {
  constructor() {
    super('Live owner report source unavailable');
    this.name = 'OwnerReportPostHogUnavailableError';
  }
}

type PostHogFailureCategory =
  | 'invalid_scope'
  | 'http_error'
  | 'response_too_large'
  | 'invalid_json'
  | 'timeout'
  | 'invalid_envelope'
  | 'all_records_malformed'
  | 'unmatched_malformed_record'
  | 'conflicting_event_id'
  | 'fetch_error';

class PostHogFailureError extends Error {
  constructor(
    readonly category: PostHogFailureCategory,
    readonly status?: number,
  ) {
    super(category);
    this.name = 'PostHogFailureError';
  }
}

function logPostHogUnavailable(params: {
  venueId: string;
  category: PostHogFailureCategory;
  status?: number;
  malformedCount?: number;
  windowStart: string;
  windowEnd: string;
}) {
  console.warn(
    JSON.stringify({
      event: 'owner_report_posthog_unavailable',
      venueId: uuid.safeParse(params.venueId).success ? params.venueId.toLowerCase() : 'invalid',
      category: params.category,
      ...(params.status !== undefined ? { status: params.status } : {}),
      ...(params.malformedCount ? { malformedCount: params.malformedCount } : {}),
      ...(params.category === 'invalid_scope'
        ? {}
        : { windowStart: params.windowStart, windowEnd: params.windowEnd }),
      outcome: 'unavailable',
    }),
  );
}

type LiveOwnerEventScope = {
  projectId: string;
  readKey: string;
  venueId: string;
  windowStart: string;
  windowEnd: string;
};

export type LivePostHogOwnerEvent = {
  eventId: string;
  publicationId: string;
  eventType: z.infer<typeof reportEventType>;
};

function utcMilliseconds(value: string): number {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== value) {
    throw new PostHogFailureError('invalid_scope');
  }
  return timestamp;
}

async function readBoundedJson(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new PostHogFailureError('http_error', response.status);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        try {
          return JSON.parse(text + decoder.decode());
        } catch {
          throw new PostHogFailureError('invalid_json');
        }
      }
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new PostHogFailureError('response_too_large');
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export async function readLivePostHogOwnerEvents(
  { projectId, readKey, venueId, windowStart, windowEnd }: LiveOwnerEventScope,
  fetcher: typeof fetch = fetch,
): Promise<LivePostHogOwnerEvent[]> {
  const malformedRows: unknown[] = [];
  let signal: AbortSignal | undefined;
  try {
    const projectNumber = Number(projectId);
    const starts = utcMilliseconds(windowStart);
    const ends = utcMilliseconds(windowEnd);
    if (
      !Number.isSafeInteger(projectNumber) ||
      projectNumber <= 0 ||
      String(projectNumber) !== projectId ||
      !/^ph[xs]_[A-Za-z0-9_-]+$/.test(readKey) ||
      readKey !== readKey.trim() ||
      !uuid.safeParse(venueId).success ||
      ends < starts ||
      (starts < ends && Math.floor(starts / DAY_MS) !== Math.floor((ends - 1) / DAY_MS))
    ) {
      throw new PostHogFailureError('invalid_scope');
    }
    if (starts === ends) return [];

    signal = AbortSignal.timeout(QUERY_TIMEOUT_MS);
    const response = await fetcher(`https://us.posthog.com/api/projects/${projectId}/query/`, {
      method: 'POST',
      redirect: 'manual',
      headers: { Authorization: `Bearer ${readKey}`, 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        refresh: 'force_blocking',
        query: {
          kind: 'HogQLQuery',
          name: 'Live owner report event eligibility',
          query,
          values: {
            venue_id: venueId.toLowerCase(),
            window_start: windowStart.slice(0, -1).replace('T', ' '),
            window_end: windowEnd.slice(0, -1).replace('T', ' '),
          },
        },
      }),
    });
    const envelope = queryEnvelope.safeParse(await readBoundedJson(response));
    if (signal.aborted) throw new PostHogFailureError('timeout');
    if (!envelope.success) throw new PostHogFailureError('invalid_envelope');

    const events = new Map<string, LivePostHogOwnerEvent>();
    for (const row of envelope.data.results) {
      const parsedRow = eventTuple.safeParse(row);
      if (!parsedRow.success) {
        malformedRows.push(row);
        continue;
      }
      const [eventId, publicationId, eventType] = parsedRow.data;
      const existing = events.get(eventId);
      if (existing) {
        if (existing.publicationId !== publicationId || existing.eventType !== eventType) {
          throw new PostHogFailureError('conflicting_event_id');
        }
      } else {
        events.set(eventId, { eventId, publicationId, eventType });
      }
    }
    if (malformedRows.length > 0) {
      if (events.size === 0) {
        throw new PostHogFailureError('all_records_malformed');
      }
      // Discard only copies whose complete identity is corroborated by a valid row.
      for (const row of malformedRows) {
        const identity = eventTuple.safeParse(Array.isArray(row) ? row.slice(0, 3) : row);
        if (!identity.success) throw new PostHogFailureError('unmatched_malformed_record');
        const [eventId, publicationId, eventType] = identity.data;
        const existing = events.get(eventId);
        if (existing?.publicationId !== publicationId || existing.eventType !== eventType) {
          throw new PostHogFailureError('unmatched_malformed_record');
        }
      }
      console.warn(
        JSON.stringify({
          event: 'owner_report_posthog_malformed_records',
          venueId: venueId.toLowerCase(),
          malformedCount: malformedRows.length,
          validCount: events.size,
          totalCount: envelope.data.results.length,
          windowStart,
          windowEnd,
          outcome: 'degraded',
        }),
      );
    }
    return [...events.values()];
  } catch (error) {
    const category: PostHogFailureCategory =
      error instanceof PostHogFailureError
        ? error.category
        : signal?.aborted
          ? 'timeout'
          : 'fetch_error';
    const status = error instanceof PostHogFailureError ? error.status : undefined;
    logPostHogUnavailable({
      venueId,
      category,
      ...(status !== undefined ? { status } : {}),
      ...(malformedRows.length > 0 ? { malformedCount: malformedRows.length } : {}),
      windowStart,
      windowEnd,
    });
    // Provider details can contain private query output and must stay out of logs and responses.
    throw new OwnerReportPostHogUnavailableError();
  }
}
