import { DurableObject } from 'cloudflare:workers';
import { Buffer } from 'node:buffer';
import { createHash, timingSafeEqual } from 'node:crypto';

export type AngleEnv = {
  PORTION_ANGLE_SERVICE_TOKEN?: string;
  OPENROUTER_API_KEY?: string;
  PORTION_ANGLE_MODEL?: string;
  PORTION_ANGLE_DAILY_LIMIT?: string;
  ANGLE_CACHE_BUCKET?: R2Bucket;
  ANGLE_GENERATOR?: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
};
const maxBytes = 12_000_000;
const retention = 7 * 24 * 60 * 60 * 1000;
const angleV3Prefix = 'three-quarter-45-v3-wide:';
const legacyPerspective =
  'Use a natural three-quarter perspective approximately 35 degrees above the horizontal tabletop.';
const elevatedPerspective =
  'Use a natural three-quarter perspective approximately 45 degrees above the horizontal tabletop, halfway between eye-level and top-down. Show both the top of the food and the visible front side or rim of its serving vessel. Create this elevated perspective in the generated image itself; do not merely rotate or tilt the original flat photo.';
const promptFor = (elevated: boolean) =>
  'Create a WIDE SHOT, landscape 4:3 image. The ENTIRE serving board, plate or bowl must be visible, with its complete outer outline surrounded by empty background on ALL FOUR sides. The whole serving arrangement must occupy no more than 75 percent of the image width and 75 percent of its height. Zoom the camera OUT; do not reproduce the close crop of the input photograph. Never let food, chips, bowls or the serving vessel touch the image edges. ' +
  (elevated ? elevatedPerspective : legacyPerspective) +
  ' Keep the same food and serving vessel from the supplied photo, preserving visible ingredients, quantities, colors, relative proportions and arrangement. Do not substitute a different vessel or add food, garnishes, utensils, decorations or text. Use a plain uniform light gray background suitable for real alpha removal. Never draw a checkerboard or transparency grid. Avoid a dramatic low-angle close-up or exaggerated food height. This is an AI-estimated reference requiring owner review, not a physical measurement.';
const error = (code: string, status: number) =>
  Response.json({ error: code }, { status, headers: { 'Cache-Control': 'no-store' } });
export async function boundedBytes(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Buffer> {
  if (!body) throw new Error('Empty response');
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error('Size limit');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}
function mediaType(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    return 'image/webp';
  return null;
}
export async function angleRoute(request: Request, env: AngleEnv): Promise<Response> {
  if (
    !env.PORTION_ANGLE_SERVICE_TOKEN ||
    env.PORTION_ANGLE_SERVICE_TOKEN.length < 48 ||
    !env.ANGLE_GENERATOR
  )
    return error('not_configured', 503);
  const supplied = Buffer.from(request.headers.get('authorization') ?? '');
  const expected = Buffer.from(`Bearer ${env.PORTION_ANGLE_SERVICE_TOKEN}`);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
    return error('unauthorized', 401);
  if (request.method !== 'POST' || new URL(request.url).search)
    return error('invalid_request', 400);
  try {
    return await env.ANGLE_GENERATOR.getByName('angle-budget-v1').fetch(request);
  } catch {
    return error('angle_unavailable', 502);
  }
}

// Failure categories with a known outcome: the request never left the Worker, the
// provider answered with a non-2xx status, or it returned an unusable image. An owner
// may retry these. A thrown fetch (timeout, reset) or a receipt without a recorded
// category (written before categories existed) is uncertain and stays locked until
// the receipt expires, so an in-flight or ambiguous call is never paid for twice.
const knownFailures = new Set([
  'setup_failed',
  'provider_credits',
  'provider_auth',
  'provider_rate_limit',
  'provider_rejected',
  'provider_invalid_image',
  'cache_write_failed',
]);
// Owner retries per idempotency key and UTC day, after the first paid attempt.
export const maxRetriesPerKeyPerDay = 2;

// One global coordinator atomically reserves spend before any network call. Receipts
// survive restarts and replays never spend. A failed receipt with a known outcome, or an
// expired one, may be re-reserved by an ordinary owner retry within the daily caps.
// (Supersedes the operator-only recovery of PR #337; its mappings are still honoured.)
export class PortionAngleGenerator extends DurableObject<AngleEnv> {
  constructor(ctx: DurableObjectState, env: AngleEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, source_hash TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, media_type TEXT)',
    );
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS daily_budget (day TEXT PRIMARY KEY, used INTEGER NOT NULL)',
    );
    // Written by the PR #337 gateway that production ran before this change.
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS attempt_recoveries (original_id TEXT PRIMARY KEY, recovery_id TEXT NOT NULL UNIQUE)',
    );
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS attempt_failures (id TEXT PRIMARY KEY, code TEXT NOT NULL, http_status INTEGER)',
    );
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS attempt_retries (id TEXT NOT NULL, day TEXT NOT NULL, used INTEGER NOT NULL, PRIMARY KEY (id, day))',
    );
  }
  async fetch(request: Request): Promise<Response> {
    const bucket = this.env.ANGLE_CACHE_BUCKET;
    const key = this.env.OPENROUTER_API_KEY;
    const limit = Number(this.env.PORTION_ANGLE_DAILY_LIMIT ?? '20');
    if (!bucket || !key || !Number.isInteger(limit) || limit < 1 || limit > 100)
      return error('not_configured', 503);
    const id = request.headers.get('idempotency-key') ?? '';
    // Raw keys remain bound to the legacy angle and its existing receipts.
    const elevated = id.startsWith(angleV3Prefix);
    if (!/^[a-f0-9]{64}$/.test(elevated ? id.slice(angleV3Prefix.length) : id))
      return error('invalid_request', 400);
    let source: Buffer;
    try {
      source = await boundedBytes(request.body, maxBytes);
    } catch {
      return error('invalid_image', 413);
    }
    const mime = mediaType(source);
    if (!mime) return error('invalid_image', 415);
    const hash = createHash('sha256').update(source).digest('hex');
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const sql = this.ctx.storage.sql;
    let attemptId = id;
    const outcome = this.ctx.storage.transactionSync(() => {
      attemptId =
        sql
          .exec<{ recovery_id: string }>(
            'SELECT recovery_id FROM attempt_recoveries WHERE original_id = ?',
            id,
          )
          .toArray()[0]?.recovery_id ?? id;
      const prior = sql
        .exec<{ source_hash: string; status: string }>(
          'SELECT source_hash, status FROM attempts WHERE id = ?',
          attemptId,
        )
        .toArray()[0];
      if (prior) {
        if (prior.source_hash !== hash) return 'conflict';
        if (prior.status === 'ready' || prior.status === 'submitting') return prior.status;
        if (prior.status === 'failed') {
          const failure = sql
            .exec<{ code: string }>('SELECT code FROM attempt_failures WHERE id = ?', attemptId)
            .toArray()[0];
          if (!failure || !knownFailures.has(failure.code)) return 'uncertain';
        } else if (prior.status !== 'expired') return 'uncertain';
        const retried =
          sql
            .exec<{ used: number }>(
              'SELECT used FROM attempt_retries WHERE id = ? AND day = ?',
              id,
              day,
            )
            .toArray()[0]?.used ?? 0;
        if (retried >= maxRetriesPerKeyPerDay) return 'retry_limit';
      }
      const used =
        sql.exec<{ used: number }>('SELECT used FROM daily_budget WHERE day = ?', day).toArray()[0]
          ?.used ?? 0;
      if (used >= limit) return 'budget';
      sql.exec(
        'INSERT INTO daily_budget (day, used) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET used = used + 1',
        day,
      );
      if (prior) {
        sql.exec(
          "UPDATE attempts SET status = 'submitting', created_at = ?, media_type = NULL WHERE id = ?",
          now,
          attemptId,
        );
        sql.exec('DELETE FROM attempt_failures WHERE id = ?', attemptId);
        sql.exec(
          'INSERT INTO attempt_retries (id, day, used) VALUES (?, ?, 1) ON CONFLICT(id, day) DO UPDATE SET used = used + 1',
          id,
          day,
        );
        return 'retried';
      }
      sql.exec(
        "INSERT INTO attempts (id, source_hash, status, created_at) VALUES (?, ?, 'submitting', ?)",
        attemptId,
        hash,
        now,
      );
      return 'reserved';
    });
    // Opaque idempotency key and outcome only; never source bytes, credentials or bodies.
    console.info(JSON.stringify({ event: 'portion_angle_attempt', attemptId, outcome }));
    const cacheKey = `portion-angle-references/${attemptId}`;
    if (outcome === 'ready') {
      const cached = await bucket.get(cacheKey);
      if (!cached) return error('angle_unavailable', 502);
      return new Response(cached.body, {
        headers: {
          'Content-Type': cached.httpMetadata?.contentType ?? 'application/octet-stream',
          'Cache-Control': 'no-store',
        },
      });
    }
    if (outcome === 'budget') return error('angle_budget_exhausted', 429);
    if (outcome === 'retry_limit') return error('angle_retry_limit', 429);
    // In flight, uncertain or conflicting: never spend again now.
    if (outcome !== 'reserved' && outcome !== 'retried')
      return error('angle_attempt_unavailable', 409);
    let failureCode = 'setup_failed';
    let providerStatus: number | null = null;
    try {
      if ((await this.ctx.storage.getAlarm()) === null)
        await this.ctx.storage.setAlarm(now + retention);
      failureCode = 'provider_outcome_unknown';
      const response = await fetch('https://openrouter.ai/api/v1/images', {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(75_000),
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.env.PORTION_ANGLE_MODEL ?? 'google/gemini-3.1-flash-image',
          prompt: promptFor(elevated),
          n: 1,
          resolution: '512',
          aspect_ratio: '4:3',
          response_format: 'b64_json',
          input_references: [
            {
              type: 'image_url',
              image_url: { url: `data:${mime};base64,${source.toString('base64')}` },
            },
          ],
        }),
      });
      providerStatus = response.status;
      if (!response.ok) {
        failureCode =
          response.status === 402
            ? 'provider_credits'
            : response.status === 401 || response.status === 403
              ? 'provider_auth'
              : response.status === 429
                ? 'provider_rate_limit'
                : 'provider_rejected';
        await response.body?.cancel();
        throw new Error('Provider unavailable');
      }
      failureCode = 'provider_invalid_image';
      const payload = JSON.parse(
        (await boundedBytes(response.body, 16_100_000)).toString('utf8'),
      ) as { data?: Array<{ b64_json?: string; media_type?: string }> };
      const item = payload.data?.length === 1 ? payload.data[0] : undefined;
      if (!item?.b64_json || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.b64_json))
        throw new Error('Invalid image');
      const bytes = Buffer.from(item.b64_json, 'base64');
      const outputMime = mediaType(bytes);
      if (
        !outputMime ||
        !bytes.length ||
        bytes.length > maxBytes ||
        (item.media_type && item.media_type !== outputMime)
      )
        throw new Error('Invalid image');
      failureCode = 'cache_write_failed';
      await bucket.put(cacheKey, bytes, { httpMetadata: { contentType: outputMime } });
      sql.exec(
        "UPDATE attempts SET status = 'ready', media_type = ? WHERE id = ?",
        outputMime,
        attemptId,
      );
      return new Response(bytes, {
        headers: { 'Content-Type': outputMime, 'Cache-Control': 'no-store' },
      });
    } catch {
      sql.exec("UPDATE attempts SET status = 'failed' WHERE id = ?", attemptId);
      sql.exec(
        'INSERT OR REPLACE INTO attempt_failures (id, code, http_status) VALUES (?, ?, ?)',
        attemptId,
        failureCode,
        providerStatus,
      );
      console.info(
        JSON.stringify({
          event: 'portion_angle_failure',
          attemptId,
          code: failureCode,
          providerStatus,
        }),
      );
      return error('angle_unavailable', 502);
    }
  }
  async alarm(): Promise<void> {
    const expired = this.ctx.storage.sql
      .exec<{ id: string }>(
        "SELECT id FROM attempts WHERE created_at <= ? AND status != 'expired' LIMIT 100",
        Date.now() - retention,
      )
      .toArray();
    for (const { id } of expired) {
      await this.env.ANGLE_CACHE_BUCKET?.delete(`portion-angle-references/${id}`);
      this.ctx.storage.sql.exec(
        "UPDATE attempts SET status = 'expired', media_type = NULL WHERE id = ?",
        id,
      );
    }
    // Keep small durable tombstones; an expired receipt may be re-reserved by a later retry.
    await this.ctx.storage.setAlarm(Date.now() + 24 * 60 * 60 * 1000);
  }
}
