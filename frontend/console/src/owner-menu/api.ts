// FE-06.2: the owner menu workspace API (docs/owner-menu-workspace.md) for Screens 6–9. Every
// call carries the staff bearer token; the server checks owner/editor membership of the venue.
// Requests are validated with the shared contracts before they are sent, and review-session
// responses are parsed, so a malformed body never reaches the screens. The client holds no
// state: commands and idempotency keys come from the caller, so a retry can reuse them exactly.
import {
  type ApproveDishDraftRequest,
  ApproveDishDraftRequestSchema,
  type ApproveDraftPhoto,
  ApproveDraftPhotoSchema,
  type ApproveMenuRevision,
  ApproveMenuRevisionSchema,
  CreateMenuUploadGroupSchema,
  type DishAssistanceRequest,
  DishAssistanceRequestSchema,
  DishAssistanceResultSchema,
  DishRevisionSchema,
  type ExtractionReviewSessionResponse,
  ExtractionReviewSessionResponseSchema,
  MenuApprovalSchema,
  MenuPublicationSchema,
  MenuUrlIntakeSchema,
  OwnerDishFieldsSchema,
  PhotoVerificationStatusSchema,
  type PortionFailureReason,
  type PreparedMenuKey,
  PreparedMenuPreviewSchema,
  PreparedMenusSchema,
  type PublishMenu,
  PublishMenuSchema,
  parsePortionFailureReason,
  RestaurantProfileResponseSchema,
  RestaurantSetupSchema,
  type ReviewCandidateCommand,
  ReviewCandidateCommandSchema,
  type ReviewCandidateItemResponse,
  ReviewCandidateItemResponseSchema,
  type SaveOwnerDishDraft,
  SaveOwnerDishDraftSchema,
  type SaveRestaurantProfile,
  SaveRestaurantProfileSchema,
  type SetDraftRemoval,
  SetDraftRemovalSchema,
  type VerifyDishDraft,
  VerifyDishDraftSchema,
} from '@peekaplate/contracts';
import { PublicPortionSchema } from '@peekaplate/contracts/portion';
import type { PortionSurface } from '@peekaplate/ui/portion-surface';
import { PRODUCTION_OWNER_API_ORIGIN, readWorkspaceApiBase } from '../owner/api-origin';

export type SourceType = 'pdf' | 'photo';

// A menu ingestion job as the API returns it (backend MenuIngestionJobRow). Only the fields the
// screens read are typed; the rest are kept as-is.
export type MenuJob = {
  id: string;
  source_type: 'url' | 'pdf' | 'photo' | 'text';
  status: 'queued' | 'running' | 'complete' | 'incomplete' | 'failed' | 'cancelled';
  attempt_count: number;
  max_attempts: number;
  error_code: string | null;
  draft_count: number;
  upload_group_id?: string | null;
  upload_index?: number | null;
  source_uploaded?: boolean;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

export type UploadGroup = { id: string; jobs: MenuJob[]; ready?: boolean };

// A dish draft (backend DishDraftRow). Extracted drafts are corrected through the review API;
// only manual drafts are saved with PUT /drafts/:draftId.
export type DishDraft = {
  removed_at?: string | null;
  removal_version?: number;
  id: string;
  job_id: string | null;
  draft_id: string;
  candidate_id?: string | null;
  name: string | null;
  description: string | null;
  category: string | null;
  price_text?: string | null;
  price_amount: string | null;
  price_currency: string | null;
  ingredients: unknown[] | null;
  source_text: string | null;
  review_warnings: string[];
  review_status: 'pending' | 'accepted' | 'rejected' | 'edited' | 'superseded';
  origin?: 'extracted' | 'manual';
  draft_version?: number;
  verification_status?: 'not_verified' | 'verified';
  manual_fields?: unknown;
  // Saved review corrections to the display fields, sent with the drafts list (LT-08). Overview
  // shows them without opening a review session; Menu still reads the session itself.
  review_corrections?: DraftDisplayCorrections | null;
};

export type DraftDisplayCorrections = {
  name?: string | null;
  category?: string | null;
  price_amount?: string | null;
  price_currency?: string | null;
};

const CORRECTION_FIELDS = new Set(['name', 'category', 'price_amount', 'price_currency']);
const displayCorrections = (value: unknown) =>
  value === undefined ||
  value === null ||
  (typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.entries(value).every(([key, text]) => CORRECTION_FIELDS.has(key) && nullableText(text)));

export type DraftPhoto = {
  id: string;
  draftId: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  verificationStatus: 'not_verified' | 'verified' | 'rejected';
  storageKey: string;
};

export class OwnerMenuApiError extends Error {
  constructor(
    readonly status: number,
    // The server's error code ("version_conflict", "forbidden", ...), or "network" / "invalid_response".
    readonly code: string,
    // Allowlisted 2.5D failure reason the server persisted for this attempt, when it sent one.
    readonly failureReason?: PortionFailureReason,
  ) {
    super(`Owner menu request failed: ${status} ${code}`);
    this.name = 'OwnerMenuApiError';
  }

  // 409s a screen resolves by reloading (stale version) rather than by retrying the same command.
  get isConflict(): boolean {
    return this.status === 409;
  }

  // Worth offering Retry: network failures, rate limits and server errors.
  get isRetryable(): boolean {
    return (
      this.code === 'network' ||
      this.code === 'timeout' ||
      this.status === 429 ||
      this.status >= 500
    );
  }
}

export type OwnerMenuClientOptions = {
  // The staging/local API origin, e.g. https://peekaplate-api-staging.vxkong.workers.dev
  baseUrl: string;
  // The signed-in staff session's access token (S4-FE-04); called per request so a refresh applies.
  getToken: () => string | null | Promise<string | null>;
  signal?: AbortSignal;
  fetch?: typeof fetch;
  // A request with no answer by then fails as "timeout", so a screen never waits forever.
  timeoutMs?: number;
  // File and photo uploads carry up to 12 MB, so they get longer.
  uploadTimeoutMs?: number;
};

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,128}$/;
export const MAX_FILE_BYTES = 12_000_000;
// Covers the server's 320s portion-processing deadline (30s container start + 180s segmentation
// + delivery) plus a client-side margin so the browser does not abort mid-flight.
export const PORTION_TIMEOUT_MS = 340_000;
// While a 2.5D run is in flight the editor polls its saved state, up to about 6 minutes
// (the 320s server deadline plus the in-flight marker's grace period).
export const PORTION_POLL_MS = 5_000;
export const PORTION_MAX_POLLS = 72;

export function newCommandId(): string {
  return crypto.randomUUID();
}

// A stable key for one logical upload or URL submission; reuse it when retrying that submission.
export function newIdempotencyKey(): string {
  return crypto.randomUUID().replaceAll('-', '');
}

// Lowercase SHA-256 hex of the file's exact bytes, as the upload manifest requires.
export async function sha256Hex(data: Blob | ArrayBuffer): Promise<string> {
  const bytes = data instanceof Blob ? await data.arrayBuffer() : data;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Response guards: the API returns {key: value}; anything else is treated as invalid_response.
function field(body: unknown, key: string): unknown {
  if (typeof body !== 'object' || body === null || !(key in body)) throw new Error(key);
  return (body as Record<string, unknown>)[key];
}
function withId<T>(value: unknown): T {
  if (
    typeof value !== 'object' ||
    value === null ||
    typeof (value as { id?: unknown }).id !== 'string'
  )
    throw new Error('id');
  return value as T;
}
function list<T>(value: unknown, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new Error('list');
  return value.map(parse);
}
const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0;
const nullableText = (value: unknown) => value === null || typeof value === 'string';
const job = (value: unknown): MenuJob => {
  const row = withId<MenuJob>(value);
  if (
    !['url', 'pdf', 'photo', 'text'].includes(row.source_type) ||
    !['queued', 'running', 'complete', 'incomplete', 'failed', 'cancelled'].includes(row.status) ||
    !count(row.attempt_count) ||
    !count(row.max_attempts) ||
    !count(row.draft_count) ||
    !nullableText(row.error_code) ||
    typeof row.created_at !== 'string' ||
    !nullableText(row.started_at) ||
    !nullableText(row.finished_at)
  )
    throw new Error('job');
  return row;
};
const draft = (value: unknown): DishDraft => {
  const row = withId<DishDraft>(value);
  if (
    typeof row.draft_id !== 'string' ||
    !nullableText(row.job_id) ||
    !['pending', 'accepted', 'rejected', 'edited', 'superseded'].includes(row.review_status) ||
    ![
      row.name,
      row.category,
      row.description,
      row.price_amount,
      row.price_currency,
      row.source_text,
    ].every(nullableText) ||
    !(row.ingredients === null || Array.isArray(row.ingredients)) ||
    !Array.isArray(row.review_warnings) ||
    !row.review_warnings.every((x) => typeof x === 'string') ||
    !count(row.draft_version) ||
    !displayCorrections(row.review_corrections)
  )
    throw new Error('draft');
  if (row.origin === 'manual') OwnerDishFieldsSchema.parse(row.manual_fields);
  // Older OCR rows kept the review candidate identity in draft_id. The review
  // commands and the Overview correction query use the same fallback.
  else if (row.job_id && row.candidate_id == null) return { ...row, candidate_id: row.draft_id };
  return row;
};
const parsePhoto = (value: unknown): DraftPhoto => {
  const row = withId<DraftPhoto>(value);
  if (
    typeof row.draftId !== 'string' ||
    !['image/jpeg', 'image/png'].includes(row.contentType) ||
    !count(row.sizeBytes) ||
    row.sizeBytes > MAX_FILE_BYTES ||
    !/^[a-f0-9]{64}$/.test(row.sha256) ||
    !PhotoVerificationStatusSchema.safeParse(row.verificationStatus).success ||
    typeof row.storageKey !== 'string'
  )
    throw new Error('photo');
  return row;
};
const group = (body: unknown): UploadGroup => {
  const value = withId<UploadGroup>(field(body, 'group'));
  list(value.jobs, job);
  return value;
};

function portionReview(body: unknown, draftId: string, photoId: string) {
  const record = field(body, 'portionReview') as Record<string, unknown>;
  if (
    !['needs_review', 'failed', 'processing'].includes(record?.status as string) ||
    record.dish_id !== draftId ||
    record.draft_revision_id !== photoId
  )
    throw new Error('portion review identity');
  if (
    record.status === 'needs_review' &&
    (typeof record.reviewToken !== 'string' || !/^[a-f0-9]{64}$/.test(record.reviewToken))
  )
    throw new Error('portion review token');
  const rawAcceptedAt =
    typeof record.accepted_at === 'string'
      ? record.accepted_at
      : typeof record.started_at === 'string'
        ? record.started_at
        : undefined;
  const acceptedAt =
    rawAcceptedAt && Number.isFinite(Date.parse(rawAcceptedAt)) ? rawAcceptedAt : undefined;
  const rawTimestamp =
    typeof record.updated_at === 'string'
      ? record.updated_at
      : typeof record.execution_started_at === 'string'
        ? record.execution_started_at
        : typeof record.started_at === 'string'
          ? record.started_at
          : undefined;
  const updatedAt =
    rawTimestamp && Number.isFinite(Date.parse(rawTimestamp)) ? rawTimestamp : undefined;
  return {
    // 'processing': a run for this photo is in flight; poll readDraftPortion.
    status: record.status as 'needs_review' | 'failed' | 'processing',
    ...(record.status === 'failed'
      ? { failureReason: parsePortionFailureReason(record.failureReason) }
      : {}),
    approved: record.approved === true,
    hasRelief:
      PublicPortionSchema.safeParse(record.portion).data?.layers.some((layer) => !!layer.relief) ===
      true,
    reviewToken: typeof record.reviewToken === 'string' ? record.reviewToken : undefined,
    ...(acceptedAt ? { acceptedAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

export function createOwnerMenuClient(options: OwnerMenuClientOptions) {
  const base = readWorkspaceApiBase(options.baseUrl);
  if (!base) throw new OwnerMenuApiError(0, 'invalid_api_origin');
  const send = options.fetch ?? ((input, init) => fetch(input, init));

  const venuePath = (venueId: string, path: string) =>
    `${base}/venues/${encodeURIComponent(venueId)}${path}`;

  async function request<T>(
    url: string,
    init: {
      method: string;
      body?: BodyInit;
      headers?: Record<string, string>;
      upload?: boolean;
      blob?: boolean;
      timeoutMs?: number;
      signal?: AbortSignal;
    },
    parse: (body: unknown) => T,
  ): Promise<T> {
    const isAborted = () => Boolean(options.signal?.aborted || init.signal?.aborted);
    if (isAborted()) throw new OwnerMenuApiError(0, 'aborted');
    const limit =
      init.timeoutMs ??
      (init.upload ? (options.uploadTimeoutMs ?? 120_000) : (options.timeoutMs ?? 30_000));
    if (limit <= 0) throw new OwnerMenuApiError(0, 'timeout');
    const deadline = Date.now() + limit;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, limit);
    const signals = [controller.signal, options.signal, init.signal].filter((s): s is AbortSignal =>
      Boolean(s),
    );
    const requestSignal = signals.length === 1 ? controller.signal : AbortSignal.any(signals);
    let response: Response;
    let body: unknown = null;
    try {
      const rawToken = options.getToken();
      const token =
        rawToken && typeof (rawToken as PromiseLike<string | null>).then === 'function'
          ? await new Promise<string | null>((resolve, reject) => {
              if (requestSignal.aborted) {
                reject(new OwnerMenuApiError(0, timedOut ? 'timeout' : 'aborted'));
                return;
              }
              const onAbort = () => {
                reject(new OwnerMenuApiError(0, timedOut ? 'timeout' : 'aborted'));
              };
              requestSignal.addEventListener('abort', onAbort, { once: true });
              (rawToken as PromiseLike<string | null>).then(
                (value) => {
                  requestSignal.removeEventListener('abort', onAbort);
                  resolve(value);
                },
                (err) => {
                  requestSignal.removeEventListener('abort', onAbort);
                  reject(err);
                },
              );
            })
          : rawToken;
      if (timedOut || deadline - Date.now() <= 0) throw new OwnerMenuApiError(0, 'timeout');
      if (isAborted()) throw new OwnerMenuApiError(0, 'aborted');
      if (!token) throw new OwnerMenuApiError(401, 'unauthorized');
      try {
        response = await send(url, {
          method: init.method,
          headers: { Authorization: `Bearer ${token}`, ...init.headers },
          ...(init.body === undefined ? {} : { body: init.body }),
          // The API never needs cookies; the bearer token is the only credential.
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          signal: requestSignal,
        });
      } catch {
        throw new OwnerMenuApiError(0, timedOut ? 'timeout' : isAborted() ? 'aborted' : 'network');
      }
      try {
        body = init.blob && response.ok ? await response.blob() : await response.json();
      } catch {
        if (timedOut) throw new OwnerMenuApiError(0, 'timeout');
        if (isAborted()) throw new OwnerMenuApiError(0, 'aborted');
        body = null;
      }
    } finally {
      clearTimeout(timer);
    }
    if (isAborted()) throw new OwnerMenuApiError(0, 'aborted');
    if (!response.ok) {
      const code =
        typeof body === 'object' &&
        body !== null &&
        typeof (body as { error?: unknown }).error === 'string'
          ? (body as { error: string }).error
          : 'http_error';
      const failureReason = (body as { failureReason?: unknown } | null)?.failureReason;
      throw new OwnerMenuApiError(
        response.status,
        code,
        typeof failureReason === 'string' ? parsePortionFailureReason(failureReason) : undefined,
      );
    }
    try {
      return parse(body);
    } catch {
      throw new OwnerMenuApiError(response.status, 'invalid_response');
    }
  }

  const json = (method: string, body: unknown) => ({
    method,
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });

  return {
    async assistDish(venueId: string, draftId: string, input: DishAssistanceRequest) {
      const payload = DishAssistanceRequestSchema.parse(input);
      return request(
        venuePath(venueId, `/drafts/${encodeURIComponent(draftId)}/ai/assist`),
        json('POST', payload),
        (body) => {
          const value = DishAssistanceResultSchema.parse(body);
          if (
            value.venueId !== venueId ||
            value.draftId !== draftId ||
            value.requestId !== payload.requestId ||
            value.expectedVersion !== payload.expectedVersion ||
            value.operation !== payload.operation
          )
            throw new Error('assistance scope');
          if (
            value.operation === 'description' &&
            payload.operation === 'description' &&
            value.evidence?.source === 'owner_input' &&
            payload.facts.description.slice(value.evidence.start, value.evidence.end) !==
              value.description
          )
            throw new Error('assistance evidence');
          return value;
        },
      );
    },
    async setDraftRemoval(venueId: string, draftId: string, input: SetDraftRemoval) {
      return request(
        venuePath(venueId, `/drafts/${encodeURIComponent(draftId)}/removal`),
        json('POST', SetDraftRemovalSchema.parse(input)),
        (body) => {
          const value = draft(field(body, 'draft'));
          if (
            value.id !== draftId ||
            Boolean(value.removed_at) !== input.removed ||
            value.removal_version !== input.expectedRemovalVersion + 1
          )
            throw new Error('removal scope');
          return value;
        },
      );
    },
    async readProfile(venueId: string) {
      return request(
        venuePath(venueId, '/profile'),
        { method: 'GET' },
        (body) => RestaurantProfileResponseSchema.parse(body).profile,
      );
    },
    async saveProfile(venueId: string, input: SaveRestaurantProfile) {
      return request(
        venuePath(venueId, '/profile'),
        json('PUT', SaveRestaurantProfileSchema.parse(input)),
        (body) => RestaurantProfileResponseSchema.parse(body).profile,
      );
    },
    async readSetup(venueId: string) {
      return request(venuePath(venueId, '/setup'), { method: 'GET' }, (body) => {
        const setup = RestaurantSetupSchema.parse(body);
        if (setup.venueId !== venueId) throw new Error('setup scope');
        return setup;
      });
    },
    async uploadProfilePhoto(venueId: string, file: Blob, idempotencyKey: string) {
      if (
        !IDEMPOTENCY_KEY.test(idempotencyKey) ||
        !['image/jpeg', 'image/png'].includes(file.type) ||
        !file.size ||
        file.size > MAX_FILE_BYTES
      )
        throw new OwnerMenuApiError(0, 'invalid_request');
      return request(
        venuePath(venueId, '/profile/photos'),
        {
          method: 'POST',
          upload: true,
          body: file,
          headers: { 'Content-Type': file.type, 'Idempotency-Key': idempotencyKey },
        },
        (body) => withId<{ id: string }>(body),
      );
    },
    async readProfilePhoto(venueId: string, photoId: string) {
      return request(
        venuePath(venueId, `/profile/photos/${encodeURIComponent(photoId)}`),
        { method: 'GET', blob: true },
        (body) => {
          if (
            !(body instanceof Blob) ||
            !['image/jpeg', 'image/png'].includes(body.type) ||
            !body.size ||
            body.size > MAX_FILE_BYTES
          )
            throw new Error('profile photo');
          return body;
        },
      );
    },
    async listPreparedMenus(venueId: string, after?: PreparedMenuKey) {
      const query = after ? '?' + new URLSearchParams(after) : '';
      return request(venuePath(venueId, '/prepared-menus' + query), { method: 'GET' }, (body) =>
        PreparedMenusSchema.parse(body),
      );
    },
    // Part A: turn the owner's verified dishes into a prepared menu for S13 (never publishes).
    async prepareMenu(venueId: string) {
      return request(venuePath(venueId, '/prepared-menus/prepare'), { method: 'POST' }, (body) => {
        const menuId = field(body, 'menuId');
        const menuRevisionId = field(body, 'menuRevisionId');
        const completeDishes = field(body, 'completeDishes');
        if (
          typeof menuId !== 'string' ||
          typeof menuRevisionId !== 'string' ||
          typeof completeDishes !== 'number'
        )
          throw new Error('prepared menu');
        return { menuId, menuRevisionId, completeDishes };
      });
    },
    async previewPreparedMenu(venueId: string, menuId: string, revisionId: string) {
      return request(
        venuePath(
          venueId,
          `/prepared-menus/${encodeURIComponent(menuId)}/${encodeURIComponent(revisionId)}`,
        ),
        { method: 'GET' },
        (body) => PreparedMenuPreviewSchema.parse(body),
      );
    },
    async readPreparedPreviewAsset(
      venueId: string,
      menuId: string,
      revisionId: string,
      assetUrl: string,
    ) {
      const url = new URL(assetUrl);
      const prefix = `/public/prepared-assets/${venueId}/`;
      const asset = url.pathname.slice(prefix.length).split('/');
      if (
        url.origin !== base ||
        !url.pathname.startsWith(prefix) ||
        url.search ||
        url.hash ||
        url.username ||
        url.password ||
        asset.length !== 2
      )
        throw new OwnerMenuApiError(0, 'invalid_request');
      return request(
        venuePath(
          venueId,
          `/prepared-menus/${encodeURIComponent(menuId)}/${encodeURIComponent(revisionId)}/assets/${encodeURIComponent(asset[0]!)}/${encodeURIComponent(asset[1]!)}`,
        ),
        { method: 'GET', blob: true },
        (body) => {
          if (
            !(body instanceof Blob) ||
            !['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(body.type) ||
            !body.size ||
            body.size > MAX_FILE_BYTES
          )
            throw new Error('prepared photo');
          return body;
        },
      );
    },
    async approveMenu(venueId: string, menuId: string, input: ApproveMenuRevision) {
      return request(
        venuePath(venueId, `/menus/${encodeURIComponent(menuId)}/approvals`),
        json('POST', ApproveMenuRevisionSchema.parse(input)),
        (body) => MenuApprovalSchema.parse(body),
      );
    },
    async publishMenu(venueId: string, menuId: string, input: PublishMenu) {
      return request(
        venuePath(venueId, `/menus/${encodeURIComponent(menuId)}/publications`),
        json('POST', PublishMenuSchema.parse(input)),
        (body) => MenuPublicationSchema.parse(body),
      );
    },
    async dinerLink(venueId: string, menuId: string): Promise<string> {
      return request(
        venuePath(venueId, `/menus/${encodeURIComponent(menuId)}/diner-link`),
        { method: 'GET' },
        (body) => {
          const value = field(body, 'url');
          const path = field(body, 'path');
          if (typeof value !== 'string' || typeof path !== 'string') throw new Error('link');
          const url = new URL(value);
          const dinerOrigin =
            base === PRODUCTION_OWNER_API_ORIGIN
              ? 'https://diner.peekaplate.app'
              : 'https://routing-staging.peekaplate-diner-staging.pages.dev';
          if (
            url.origin !== dinerOrigin ||
            url.pathname !== path ||
            !/^\/diner\/[a-z0-9][a-z0-9_-]{0,63}$/.test(path) ||
            url.search ||
            url.hash ||
            url.username ||
            url.password
          )
            throw new Error('link');
          return url.href;
        },
      );
    },
    // Generated 2.5D artifacts remain private and needs-review; these methods never publish.
    async generateDraftPortion(
      venueId: string,
      draftId: string,
      photoId: string,
      useOriginalAngle = false,
    ) {
      return request(
        venuePath(
          venueId,
          `/drafts/${encodeURIComponent(draftId)}/photos/${encodeURIComponent(photoId)}/portion${useOriginalAngle ? '?angle=original' : '?reference=generated'}`,
        ),
        { method: 'POST', timeoutMs: PORTION_TIMEOUT_MS },
        (body) => portionReview(body, draftId, photoId),
      );
    },
    async readDraftPortion(
      venueId: string,
      draftId: string,
      photoId: string,
      automaticReference = false,
      requestOptions?: { signal?: AbortSignal; timeoutMs?: number },
    ) {
      const defaultTimeout = options.timeoutMs ?? 30_000;
      const effectiveTimeout =
        requestOptions?.timeoutMs !== undefined
          ? Math.min(defaultTimeout, requestOptions.timeoutMs)
          : undefined;
      try {
        return await request(
          venuePath(
            venueId,
            `/drafts/${encodeURIComponent(draftId)}/photos/${encodeURIComponent(photoId)}/portion${automaticReference ? '?reference=generated' : ''}`,
          ),
          {
            method: 'GET',
            ...(requestOptions?.signal ? { signal: requestOptions.signal } : {}),
            ...(effectiveTimeout !== undefined ? { timeoutMs: effectiveTimeout } : {}),
          },
          (body) => portionReview(body, draftId, photoId),
        );
      } catch (error) {
        if (
          error instanceof OwnerMenuApiError &&
          error.status === 404 &&
          error.code === 'not_found'
        )
          return null;
        throw error;
      }
    },
    async approveDraftPortion(
      venueId: string,
      draftId: string,
      photoId: string,
      reviewToken: string,
      surfaceReviewToken?: string,
    ) {
      return request(
        venuePath(
          venueId,
          `/drafts/${encodeURIComponent(draftId)}/photos/${encodeURIComponent(photoId)}/portion/approve`,
        ),
        {
          method: 'POST',
          body: JSON.stringify({ expectedPortionSha256: reviewToken, surfaceReviewToken }),
          headers: { 'Content-Type': 'application/json' },
        },
        (body) => {
          if (field(body, 'approved') !== true) throw new Error('portion approval');
          return true;
        },
      );
    },
    async readDraftPortionSurface(
      venueId: string,
      draftId: string,
      photoId: string,
      reviewToken: string,
      automaticReference = false,
      requestOptions?: { signal?: AbortSignal },
    ): Promise<PortionSurface> {
      return request(
        venuePath(
          venueId,
          `/drafts/${encodeURIComponent(draftId)}/photos/${encodeURIComponent(photoId)}/portion/image?review=${encodeURIComponent(reviewToken)}${automaticReference ? '&reference=generated' : ''}&surface=1`,
        ),
        {
          method: 'GET',
          ...(requestOptions?.signal ? { signal: requestOptions.signal } : {}),
        },
        (body) => {
          const value = body as PortionSurface;
          const portion = PublicPortionSchema.parse(value?.portion);
          if (
            value.reviewToken !== reviewToken ||
            portion.dish_id !== draftId ||
            portion.dish_revision_id !== photoId ||
            !Array.isArray(value.layers) ||
            value.layers.length !== portion.layers.length ||
            value.layers.some(
              (uri) =>
                typeof uri !== 'string' ||
                uri.length > 250000 ||
                !/^data:image\/(?:svg\+xml|webp);base64,/.test(uri),
            )
          )
            throw new Error('Invalid review surface');
          return { portion, layers: value.layers, reviewToken };
        },
      );
    },
    async readDraftPortionImage(
      venueId: string,
      draftId: string,
      photoId: string,
      reviewToken: string,
      automaticReference = false,
      requestOptions?: { signal?: AbortSignal },
    ): Promise<Blob> {
      return request(
        venuePath(
          venueId,
          `/drafts/${encodeURIComponent(draftId)}/photos/${encodeURIComponent(photoId)}/portion/image?review=${encodeURIComponent(reviewToken)}${automaticReference ? '&reference=generated' : ''}`,
        ),
        {
          method: 'GET',
          blob: true,
          ...(requestOptions?.signal ? { signal: requestOptions.signal } : {}),
        },
        (body) => {
          if (
            !(body instanceof Blob) ||
            body.size === 0 ||
            body.size > 260_000 ||
            !['image/webp', 'image/svg+xml'].includes(body.type)
          )
            throw new Error('portion image');
          return body;
        },
      );
    },
    // Existing private-photo endpoint; retrieve bytes with the same actor-bound request boundary.
    async readDraftPhoto(venueId: string, draftId: string, photoId: string): Promise<Blob> {
      return request(
        venuePath(
          venueId,
          `/drafts/${encodeURIComponent(draftId)}/photos/${encodeURIComponent(photoId)}`,
        ),
        { method: 'GET', blob: true },
        (body) => {
          if (
            !(body instanceof Blob) ||
            !['image/jpeg', 'image/png'].includes(body.type) ||
            body.size === 0 ||
            body.size > MAX_FILE_BYTES
          )
            throw new Error('photo');
          return body;
        },
      );
    },
    // S06/S07: declare one PDF or one to five photos by type and hash before sending any bytes.
    async createUploadGroup(
      venueId: string,
      input: { idempotencyKey: string; files: { sourceType: SourceType; sourceHash: string }[] },
    ): Promise<UploadGroup> {
      const payload = CreateMenuUploadGroupSchema.parse(input);
      return request(venuePath(venueId, '/menus/upload-groups'), json('POST', payload), group);
    },

    // Sends one file's raw bytes into its manifest slot. Repeating the final file's PUT with the same
    // key repairs a failed dispatch, so callers retry with the same idempotencyKey.
    async uploadGroupFile(
      venueId: string,
      groupId: string,
      index: number,
      file: Blob,
      idempotencyKey: string,
    ): Promise<UploadGroup> {
      if (!IDEMPOTENCY_KEY.test(idempotencyKey)) throw new OwnerMenuApiError(0, 'invalid_request');
      if (file.size > MAX_FILE_BYTES) throw new OwnerMenuApiError(0, 'file_too_large');
      return request(
        venuePath(venueId, `/menus/upload-groups/${encodeURIComponent(groupId)}/files/${index}`),
        {
          method: 'PUT',
          upload: true,
          body: file,
          headers: {
            'Content-Type': file.type || 'application/octet-stream',
            'Idempotency-Key': idempotencyKey,
          },
        },
        group,
      );
    },

    // S07 URL entry. An HTML page that is not one menu file returns menu_file_link_required.
    async submitMenuUrl(
      venueId: string,
      input: { url: string; idempotencyKey: string },
    ): Promise<UploadGroup> {
      const payload = MenuUrlIntakeSchema.parse(input);
      return request(venuePath(venueId, '/menus/url'), json('POST', payload), group);
    },

    // S08 processing and resume: the stored state of every job in the group (at most 100).
    async verifyDraft(
      venueId: string,
      draftId: string,
      input: VerifyDishDraft,
    ): Promise<DishDraft> {
      return request(
        venuePath(venueId, `/drafts/${encodeURIComponent(draftId)}/verify`),
        json('POST', VerifyDishDraftSchema.parse(input)),
        (body) => {
          const row = draft(field(body, 'draft'));
          if (
            row.id !== draftId ||
            row.verification_status !== (input.verified ? 'verified' : 'not_verified')
          )
            throw new Error('verification scope');
          return row;
        },
      );
    },
    async approveDraftPhoto(
      venueId: string,
      draftId: string,
      photoId: string,
      input: ApproveDraftPhoto,
    ): Promise<DraftPhoto> {
      return request(
        venuePath(
          venueId,
          `/drafts/${encodeURIComponent(draftId)}/photos/${encodeURIComponent(photoId)}/approve`,
        ),
        json('POST', ApproveDraftPhotoSchema.parse(input)),
        (body) => {
          const photo = parsePhoto(field(body, 'photo'));
          if (
            photo.id !== photoId ||
            photo.draftId !== draftId ||
            photo.verificationStatus !== 'verified'
          )
            throw new Error('photo scope');
          return photo;
        },
      );
    },
    async listJobs(venueId: string, groupId?: string): Promise<MenuJob[]> {
      return request(
        `${venuePath(venueId, '/menus/jobs')}${groupId ? `?groupId=${encodeURIComponent(groupId)}` : ''}`,
        { method: 'GET' },
        (body) => list(field(body, 'jobs'), job),
      );
    },

    async cancelGroup(venueId: string, groupId: string, commandId: string): Promise<UploadGroup> {
      return request(
        venuePath(venueId, `/menus/upload-groups/${encodeURIComponent(groupId)}/cancel`),
        json('POST', { commandId }),
        group,
      );
    },

    async cancelJob(venueId: string, jobId: string, commandId: string): Promise<MenuJob> {
      return request(
        venuePath(venueId, `/menus/jobs/${encodeURIComponent(jobId)}/cancel`),
        json('POST', { commandId }),
        (body) => {
          const row = job(field(body, 'job'));
          if (row.id !== jobId) throw new Error('job scope');
          return row;
        },
      );
    },

    async retryJob(venueId: string, jobId: string, commandId: string): Promise<MenuJob> {
      return request(
        venuePath(venueId, `/menus/jobs/${encodeURIComponent(jobId)}/retry`),
        json('POST', { commandId }),
        (body) => {
          const row = job(field(body, 'job'));
          if (row.id !== jobId) throw new Error('job scope');
          return row;
        },
      );
    },

    // Screen 9 for an extracted menu: the verified review session with each candidate's original,
    // current review and effective values. Blocks (409/422) when the stored artifact is missing.
    async openReviewSession(
      venueId: string,
      jobId: string,
      commandId: string,
      recoverDraftId?: string,
    ): Promise<ExtractionReviewSessionResponse> {
      return request(
        venuePath(venueId, `/menus/jobs/${encodeURIComponent(jobId)}/review-session`),
        json('POST', { commandId, recoverDraftId }),
        (body) => {
          const session = ExtractionReviewSessionResponseSchema.parse(body);
          if (session.venueId !== venueId) throw new Error('review scope');
          return session;
        },
      );
    },

    // Saves an owner correction to one extracted candidate (optimistic expectedVersion).
    async reviewCandidate(
      venueId: string,
      extractionId: string,
      candidateId: string,
      command: ReviewCandidateCommand,
    ): Promise<ReviewCandidateItemResponse> {
      const payload = ReviewCandidateCommandSchema.parse(command);
      return request(
        venuePath(
          venueId,
          `/extractions/${encodeURIComponent(extractionId)}/candidates/${encodeURIComponent(candidateId)}/review`,
        ),
        json('POST', payload),
        (body) => {
          const item = ReviewCandidateItemResponseSchema.parse(body);
          if (
            item.candidate.candidate_id !== candidateId ||
            item.review.extractionId !== extractionId
          )
            throw new Error('candidate scope');
          return item;
        },
      );
    },

    async listDrafts(venueId: string, filter: { jobId?: string } = {}): Promise<DishDraft[]> {
      const query = filter.jobId ? `?jobId=${encodeURIComponent(filter.jobId)}` : '';
      return request(`${venuePath(venueId, '/drafts')}${query}`, { method: 'GET' }, (body) =>
        list(field(body, 'drafts'), draft),
      );
    },

    async getDraft(venueId: string, draftId: string): Promise<DishDraft> {
      return request(
        venuePath(venueId, `/drafts/${encodeURIComponent(draftId)}`),
        { method: 'GET' },
        (body) => {
          const row = draft(field(body, 'draft'));
          if (row.id !== draftId) throw new Error('draft scope');
          return row;
        },
      );
    },

    // Manual Add Dish: replaces the full field snapshot; expectedVersion is the draft_version read.
    async saveManualDraft(
      venueId: string,
      draftId: string,
      input: SaveOwnerDishDraft,
    ): Promise<DishDraft> {
      const payload = SaveOwnerDishDraftSchema.parse(input);
      return request(
        venuePath(venueId, `/drafts/${encodeURIComponent(draftId)}`),
        json('PUT', payload),
        (body) => {
          const row = draft(field(body, 'draft'));
          if (row.id !== draftId) throw new Error('draft scope');
          return row;
        },
      );
    },

    // A private JPEG/PNG for a manual draft; save the returned id in the next draft version.
    async uploadDraftPhoto(
      venueId: string,
      draftId: string,
      photo: Blob,
      idempotencyKey: string,
      previewOnly = false,
    ): Promise<DraftPhoto> {
      if (!['image/jpeg', 'image/png'].includes(photo.type))
        throw new OwnerMenuApiError(0, 'unsupported_media_type');
      if (photo.size > MAX_FILE_BYTES) throw new OwnerMenuApiError(0, 'file_too_large');
      if (photo.size === 0) throw new OwnerMenuApiError(0, 'invalid_request');
      if (!IDEMPOTENCY_KEY.test(idempotencyKey)) throw new OwnerMenuApiError(0, 'invalid_request');
      return request(
        venuePath(
          venueId,
          `/drafts/${encodeURIComponent(draftId)}/photos${previewOnly ? '?purpose=preview' : ''}`,
        ),
        {
          method: 'POST',
          upload: true,
          body: photo,
          headers: { 'Content-Type': photo.type, 'Idempotency-Key': idempotencyKey },
        },
        (body) => {
          const row = parsePhoto(field(body, 'photo'));
          if (row.draftId !== draftId) throw new Error('photo scope');
          return row;
        },
      );
    },

    // Creates an approved revision; separate from the verification badge and menu publication.
    async approveDraft(
      venueId: string,
      draftId: string,
      input: ApproveDishDraftRequest,
    ): Promise<unknown> {
      const payload = ApproveDishDraftRequestSchema.parse(input);
      return request(
        venuePath(venueId, `/drafts/${encodeURIComponent(draftId)}/approve`),
        json('POST', payload),
        (body) => {
          const row = draft(field(body, 'draft'));
          const revision = DishRevisionSchema.parse(field(body, 'publishedRevision'));
          if (row.id !== draftId) throw new Error('approval');
          return { draft: row, publishedRevision: revision };
        },
      );
    },
  };
}

export type OwnerMenuClient = ReturnType<typeof createOwnerMenuClient>;
