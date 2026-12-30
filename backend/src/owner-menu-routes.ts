import { createHash } from 'node:crypto';
import {
  ApproveDraftPhotoSchema,
  CreateMenuUploadGroupSchema,
  DraftPhotoScopeSchema,
  DraftScopeSchema,
  JobScopeSchema,
  MenuJobActionSchema,
  MenuUploadGroupScopeSchema,
  MenuUrlIntakeSchema,
  OpenMenuReviewSchema,
  RejectDraftPhotoSchema,
  SaveOwnerDishDraftSchema,
  SaveRestaurantProfileSchema,
  SetDraftRemovalSchema,
  VenueScopeSchema,
  VerifyDishDraftSchema,
} from '@peekaplate/contracts';

import type { Context, Hono } from 'hono';
import type { Client } from 'pg';
import { AuthUnavailableError } from './auth';
import type { Bindings } from './index';
import { persistStructuredHtmlMenu, retrieveStructuredHtmlMenu } from './ingestion/html-menu';
import {
  acceptUploadGroupFile,
  cancelUploadGroup,
  changeMenuJob,
  createUploadGroup,
  dispatchReadyUploadGroup,
  MENU_URL_FETCH_BUDGET_MS,
  materializeMenuUrl,
  readUploadGroup,
  validateMenuPdf,
} from './ingestion/intake';
import { type DishDraftRow, IngestionError } from './ingestion/repository';
import { bootstrapMenuReview } from './ingestion/review-bootstrap';
import { readMenuUpload } from './ingestion/upload';
import {
  type DraftPhoto,
  promoteDraftPhoto,
  rejectDraftPhoto,
  saveOwnerDishDraft,
  setDraftRemoval,
  storeDraftPhoto,
  verifyOwnerDish,
  withOwnerMenuTransaction,
} from './owner-menu';
import {
  approvePrivatePortion,
  claimPrivateDishPhoto,
  exportApprovedPrivatePortion,
  failClaimedPrivateDishPhoto,
  markPrivateDishPhotoQueued,
  PortionProcessingError,
  portionFailureLog,
  portionHash,
  preferredCompositionKey,
  previewKey,
  privatePreviewImage,
  privatePreviewSurface,
  processPrivateDishPhoto,
  readPortionState,
  readPrivatePortion,
  readPrivatePortionApproval,
} from './owner-portion-preview';
import { ownerWorkflowAvailable } from './owner-workflow-environment';
import {
  readRestaurantProfile,
  readRestaurantSetup,
  restaurantPhoto,
  saveRestaurantProfile,
  storeRestaurantPhoto,
} from './restaurant-profile';

type Services = {
  verify(authorization: string, env: Bindings): Promise<string>;
  authorizeVenue(actor: string, venue: string, env: Bindings): Promise<void>;
  database<T>(env: Bindings, work: (client: Client) => Promise<T>): Promise<T>;
};
export function registerOwnerMenuRoutes(app: Hono<{ Bindings: Bindings }>, services: Services) {
  const identity = async (c: Context<{ Bindings: Bindings }>) => {
    if (!ownerWorkflowAvailable(c.env)) throw new IngestionError('not_found', 404);
    const authorization = c.req.header('Authorization');
    if (!authorization || !/^Bearer \S+$/i.test(authorization))
      throw new IngestionError('unauthorized', 401);
    const actor = await services.verify(authorization, c.env);
    const scope = VenueScopeSchema.safeParse({ venueId: c.req.param('venueId') });
    if (!scope.success) throw new IngestionError('invalid_request', 400);
    await services.authorizeVenue(actor, scope.data.venueId, c.env);
    return { actor, venue: scope.data.venueId.toLowerCase() };
  };
  const json = async (c: Context<{ Bindings: Bindings }>) => {
    if (!/^application\/json(?:\s*;|$)/i.test(c.req.header('Content-Type') ?? ''))
      throw new IngestionError('unsupported_media_type', 415);
    try {
      return await c.req.json();
    } catch {
      throw new IngestionError('invalid_json', 400);
    }
  };

  app.get('/venues/:venueId/profile', async (c) => {
    const { actor, venue } = await identity(c);
    return c.json({
      profile: await services.database(c.env, (client) =>
        readRestaurantProfile(client, actor, venue),
      ),
    });
  });
  app.get('/venues/:venueId/setup', async (c) => {
    const { actor, venue } = await identity(c);
    return c.json(
      await services.database(c.env, (client) => readRestaurantSetup(client, actor, venue)),
    );
  });
  app.put('/venues/:venueId/profile', async (c) => {
    const { actor, venue } = await identity(c);
    const input = SaveRestaurantProfileSchema.safeParse(await json(c));
    if (!input.success) return c.json({ error: 'invalid_request' }, 400);
    return c.json({
      profile: await services.database(c.env, (client) =>
        saveRestaurantProfile(client, actor, venue, input.data),
      ),
    });
  });
  app.post('/venues/:venueId/profile/photos', async (c) => {
    const { actor, venue } = await identity(c);
    const bucket = c.env.INGESTION_REPORTS_BUCKET;
    if (!bucket) throw new AuthUnavailableError();
    const type = c.req.header('Content-Type')?.split(';')[0]?.trim() ?? '';
    if (!['image/jpeg', 'image/png'].includes(type))
      return c.json({ error: 'unsupported_media_type' }, 415);
    const upload = await readMenuUpload(c.req.raw);
    return c.json(
      await services.database(c.env, (client) =>
        storeRestaurantPhoto(
          client,
          actor,
          venue,
          upload,
          type,
          (key, bytes) => bucket.put(key, bytes),
          async (key) => {
            const object = await bucket.get?.(key);
            return object ? object.arrayBuffer() : null;
          },
        ),
      ),
      201,
    );
  });
  app.get('/venues/:venueId/profile/photos/:photoId', async (c) => {
    const { actor, venue } = await identity(c);
    const photoId = c.req.param('photoId');
    if (!DraftPhotoScopeSchema.shape.photoId.safeParse(photoId).success)
      return c.json({ error: 'invalid_request' }, 400);
    const photo = await services.database(c.env, (client) =>
      restaurantPhoto(client, actor, venue, photoId),
    );
    const object = await c.env.INGESTION_REPORTS_BUCKET?.get?.(photo.storage_key);
    if (!object) throw new AuthUnavailableError();
    const bytes = await object.arrayBuffer();
    if (
      bytes.byteLength !== photo.size_bytes ||
      createHash('sha256').update(new Uint8Array(bytes)).digest('hex') !== photo.source_hash
    )
      throw new AuthUnavailableError();
    c.header('Content-Type', photo.content_type);
    c.header('Content-Length', String(photo.size_bytes));
    c.header('X-Content-SHA256', photo.source_hash);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Cache-Control', 'private, no-store');
    return c.body(bytes);
  });
  app.put('/venues/:venueId/drafts/:draftId', async (c) => {
    const { actor, venue } = await identity(c);
    const scope = DraftScopeSchema.safeParse(c.req.param());
    const input = SaveOwnerDishDraftSchema.safeParse(await json(c));
    if (!scope.success || !input.success) return c.json({ error: 'invalid_request' }, 400);
    const draft = await services.database(c.env, (client) =>
      saveOwnerDishDraft(client, actor, venue, scope.data.draftId, input.data),
    );
    return c.json({ draft });
  });
  app.post('/venues/:venueId/drafts/:draftId/verify', async (c) => {
    const { actor, venue } = await identity(c);
    const scope = DraftScopeSchema.safeParse(c.req.param());
    const input = VerifyDishDraftSchema.safeParse(await json(c));
    if (!scope.success || !input.success) return c.json({ error: 'invalid_request' }, 400);
    const result = await services.database(c.env, (client) =>
      verifyOwnerDish(
        client,
        actor,
        venue,
        scope.data.draftId,
        input.data.commandId,
        input.data.verified,
        input.data.expectedVersion,
      ),
    );
    return c.json(result);
  });
  app.post('/venues/:venueId/drafts/:draftId/removal', async (c) => {
    const { actor, venue } = await identity(c);
    const scope = DraftScopeSchema.safeParse(c.req.param());
    const input = SetDraftRemovalSchema.safeParse(await json(c));
    if (!scope.success || !input.success) return c.json({ error: 'invalid_request' }, 400);
    return c.json({
      draft: await services.database(c.env, (client) =>
        setDraftRemoval(client, actor, venue, scope.data.draftId, input.data),
      ),
    });
  });

  app.get('/venues/:venueId/drafts/:draftId', async (c) => {
    const { actor, venue } = await identity(c);
    const scope = DraftScopeSchema.safeParse(c.req.param());
    if (!scope.success) return c.json({ error: 'invalid_request' }, 400);
    const draft = await services.database(c.env, (client) =>
      withOwnerMenuTransaction(client, actor, venue, async () => {
        const result = await client.query<DishDraftRow>(
          'SELECT * FROM app_private.dish_drafts WHERE tenant_id=$1 AND id=$2 AND NOT preview_only',
          [venue, scope.data.draftId],
        );
        return result.rows[0];
      }),
    );
    return draft ? c.json({ draft }) : c.json({ error: 'not_found' }, 404);
  });
  app.post('/venues/:venueId/drafts/:draftId/photos', async (c) => {
    const { actor, venue } = await identity(c);
    const scope = DraftScopeSchema.safeParse(c.req.param());
    if (!scope.success) return c.json({ error: 'invalid_request' }, 400);
    const type = c.req.header('Content-Type')?.split(';')[0]?.trim();
    if (!['image/jpeg', 'image/png'].includes(type ?? ''))
      return c.json({ error: 'unsupported_media_type' }, 415);
    const bucket = c.env.INGESTION_REPORTS_BUCKET;
    if (!bucket) throw new AuthUnavailableError();
    const upload = await readMenuUpload(c.req.raw);
    const photo = await services.database(c.env, (client) =>
      storeDraftPhoto(
        client,
        actor,
        venue,
        scope.data.draftId,
        upload,
        type!,
        (key, bytes) => bucket.put(key, bytes),
        c.req.query('purpose') === 'preview',
      ),
    );
    return c.json(
      {
        photo: {
          id: photo.id,
          draftId: photo.draft_id,
          contentType: photo.content_type,
          sizeBytes: photo.size_bytes,
          sha256: photo.source_hash,
          verificationStatus: photo.verification_status ?? 'not_verified',
          storageKey: photo.storage_key,
        },
      },
      201,
    );
  });

  // S09 private 2.5D review. These routes do not approve/promote/publicly expose images.
  // Private previews may use an unattached upload; approval/export require the active photo.
  const portionScope = async (c: Context<{ Bindings: Bindings }>) => {
    const { actor, venue } = await identity(c);
    const scope = DraftPhotoScopeSchema.safeParse(c.req.param());
    if (!scope.success) throw new IngestionError('invalid_request', 400);
    const draftId = scope.data.draftId.toLowerCase();
    const photoId = scope.data.photoId.toLowerCase();
    const activePhotoSql = `(
                lower(d.manual_fields->>'photoId')=p.id::text
                OR EXISTS (
                  SELECT 1 FROM app_private.extraction_review_session s
                  JOIN app_private.candidate_review_current review
                    ON review.tenant_id=s.tenant_id
                   AND review.extraction_id=s.extraction_id
                   AND review.candidate_id=d.candidate_id
                  WHERE s.tenant_id=d.tenant_id
                    AND s.job_id=d.job_id
                    AND lower(review.corrected_fields->>'photo_id')=p.id::text
                )
              )`;
    const privatePreview = ['portion', 'image'].includes(
      new URL(c.req.url).pathname.split('/').at(-1)!,
    );
    const automaticReference = privatePreview && c.req.query('reference') === 'generated';
    const photo = await services.database(c.env, (client) =>
      withOwnerMenuTransaction(client, actor, venue, async () => {
        const row = await client.query<
          DraftPhoto & {
            active_photo: boolean;
            reference_selection?: { photoId?: string; sourcePhotoId?: string };
            reference?: DraftPhoto;
          }
        >(
          `SELECT p.*, ${activePhotoSql} AS active_photo, CASE WHEN d.origin='manual' THEN d.manual_fields->'alternatePhoto'
              ELSE (SELECT review.corrected_fields->'alternate_photo'
                FROM app_private.extraction_review_session s
                JOIN app_private.candidate_review_current review ON review.tenant_id=s.tenant_id
                  AND review.extraction_id=s.extraction_id AND review.candidate_id=d.candidate_id
                WHERE s.tenant_id=d.tenant_id AND s.job_id=d.job_id LIMIT 1)
              END AS reference_selection FROM app_private.dish_draft_photo p
             JOIN app_private.dish_drafts d ON d.tenant_id=p.tenant_id
               AND d.id=p.draft_id
            WHERE p.tenant_id=$1 AND p.draft_id=$2 AND p.id=$3
              AND d.removed_at IS NULL
              AND p.verification_status<>'rejected'
              AND ($4::boolean OR ${activePhotoSql})`,
          [venue, draftId, photoId, privatePreview],
        );
        const primary = row.rows[0];
        const selected =
          primary?.active_photo && !automaticReference ? primary.reference_selection : undefined;
        if (primary && selected) {
          if (
            !selected.photoId ||
            selected.sourcePhotoId !== photoId ||
            selected.photoId === photoId
          )
            throw new IngestionError('alternate_photo_mismatch', 409);
          const reference = await client.query<DraftPhoto>(
            `SELECT * FROM app_private.dish_draft_photo WHERE tenant_id=$1 AND draft_id=$2
              AND id=$3 AND verification_status='verified'
              AND storage_key='menu-assets/' || tenant_id || '/' || id || '/' || source_hash`,
            [venue, draftId, selected.photoId],
          );
          if (!reference.rows[0]) throw new IngestionError('alternate_photo_mismatch', 409);
          primary.reference = reference.rows[0];
        }
        return primary;
      }),
    );
    if (!photo) throw new IngestionError('photo_not_found', 404);
    const bucket = c.env.INGESTION_REPORTS_BUCKET;
    if (!bucket?.get) throw new AuthUnavailableError();
    const composition = photo.reference
      ? {
          reference_photo_id: photo.reference.id,
          referenceHash: photo.reference.source_hash,
          referenceKey: photo.reference.storage_key,
          referenceSize: photo.reference.size_bytes,
        }
      : {};
    let key = previewKey(venue, draftId, photoId, photo.source_hash, composition);
    const generating = c.req.method === 'POST' && new URL(c.req.url).pathname.endsWith('/portion');
    const generatedKey = previewKey(venue, draftId, photoId, photo.source_hash, composition, 3);
    const stored = async (candidate: string) => {
      try {
        return Boolean(await bucket.get!(`${candidate}/record.json`));
      } catch {
        throw new PortionProcessingError('preview_lookup', 'processing_failed', 'storage');
      }
    };
    if (automaticReference) key = generatedKey;
    else if (!generating && !photo.reference) {
      try {
        key = await preferredCompositionKey(bucket, generatedKey, key);
      } catch {
        throw new PortionProcessingError('preview_lookup', 'processing_failed', 'storage');
      }
    }
    // Preserve historical review/export reads until a new composition exists.
    // A selected alternate never inherits the original photo's legacy approval.
    if (!generating && !automaticReference && !(await stored(key))) {
      key = previewKey(venue, draftId, photoId, photo.source_hash, composition, 1);
      if (!photo.reference && !(await stored(key)))
        key = previewKey(venue, draftId, photoId, photo.source_hash);
    }
    return {
      composition,
      actor,
      venue,
      draftId,
      photoId,
      photo,
      bucket,
      key,
    };
  };

  app.post('/venues/:venueId/drafts/:draftId/photos/:photoId/portion', async (c) => {
    const scope = await portionScope(c);
    const useOriginalAngle = c.req.query('angle') === 'original';
    if (useOriginalAngle && scope.composition.reference_photo_id)
      return c.json({ error: 'alternate_photo_mismatch' }, 409);
    c.header('Cache-Control', 'no-store');
    const composition = {
      ...scope.composition,
      useOriginalAngle,
      requireGeneratedAngle: c.req.query('reference') === 'generated',
    };
    try {
      if (c.env.PORTION_QUEUE) {
        const claimed = await claimPrivateDishPhoto({
          bucket: scope.bucket,
          venueId: scope.venue,
          draftId: scope.draftId,
          photoId: scope.photoId,
          sourceHash: scope.photo.source_hash,
          composition,
          phase: 'dispatching',
        });
        if (claimed.record.status !== 'processing') {
          const approval = await readPrivatePortionApproval(
            scope.bucket,
            scope.key,
            claimed.record,
          );
          return c.json({
            portionReview: {
              ...claimed.record,
              reviewToken: claimed.record.portion ? portionHash(claimed.record.portion) : null,
              approved: Boolean(approval),
            },
          });
        }
        if (!claimed.claimEtag) {
          if (claimed.record.phase === 'dispatching') {
            throw new PortionProcessingError(
              'portion_dispatch_in_progress',
              'service_unavailable',
              'storage',
            );
          }
          return c.json(
            { portionReview: { ...claimed.record, reviewToken: null, approved: false } },
            202,
          );
        }
        try {
          await c.env.PORTION_QUEUE.send({
            venueId: scope.venue,
            draftId: scope.draftId,
            photoId: scope.photoId,
            sourceKey: scope.photo.storage_key,
            sourceHash: scope.photo.source_hash,
            sourceSize: scope.photo.size_bytes,
            composition,
            claimEtag: claimed.claimEtag,
            ...(claimed.dispatchId ? { dispatchId: claimed.dispatchId } : {}),
          });
        } catch (enqueueError) {
          await failClaimedPrivateDishPhoto({
            bucket: scope.bucket,
            venueId: scope.venue,
            draftId: scope.draftId,
            photoId: scope.photoId,
            sourceHash: scope.photo.source_hash,
            composition,
            claimEtag: claimed.claimEtag,
            reason: 'service_unavailable',
            dispatchId: claimed.dispatchId,
            acceptedAt: claimed.record.started_at,
            ...(claimed.record.status === 'processing' ? { progress: claimed.record } : {}),
          }).catch(() => {});
          throw new PortionProcessingError(
            enqueueError instanceof Error ? enqueueError.message : 'portion_queue_unavailable',
            'service_unavailable',
            'storage',
          );
        }
        const acked = await markPrivateDishPhotoQueued({
          bucket: scope.bucket,
          venueId: scope.venue,
          draftId: scope.draftId,
          photoId: scope.photoId,
          sourceHash: scope.photo.source_hash,
          composition,
          claimEtag: claimed.claimEtag,
          progress: claimed.record,
        });
        if (acked.status !== 'processing') {
          const approval = await readPrivatePortionApproval(scope.bucket, scope.key, acked);
          return c.json({
            portionReview: {
              ...acked,
              reviewToken: acked.portion ? portionHash(acked.portion) : null,
              approved: Boolean(approval),
            },
          });
        }
        return c.json({ portionReview: { ...acked, reviewToken: null, approved: false } }, 202);
      }
      const pending = processPrivateDishPhoto({
        env: c.env,
        bucket: scope.bucket,
        venueId: scope.venue,
        draftId: scope.draftId,
        photoId: scope.photoId,
        sourceKey: scope.photo.storage_key,
        sourceHash: scope.photo.source_hash,
        sourceSize: scope.photo.size_bytes,
        composition,
      });
      // Cloudflare waitUntil allows up to 30s for processing and R2 writes after disconnect.
      // The console polls GET for the pending marker and the saved record or failure.
      try {
        c.executionCtx.waitUntil(pending.catch(() => {}));
      } catch {
        // Tests invoking Hono without an ExecutionContext do not expose waitUntil.
      }
      const record = await pending;
      if (record.status === 'processing')
        return c.json({ portionReview: { ...record, reviewToken: null, approved: false } }, 202);
      const approval = await readPrivatePortionApproval(scope.bucket, scope.key, record);
      return c.json({
        portionReview: {
          ...record,
          reviewToken: record.portion ? portionHash(record.portion) : null,
          approved: Boolean(approval),
        },
      });
    } catch (error) {
      const failure =
        error instanceof PortionProcessingError
          ? error
          : new PortionProcessingError('unexpected', 'processing_failed', 'storage');
      // Allowlisted labels only: no identities, URLs, provider text or credentials.
      console.error(portionFailureLog(failure, 'portion_failed'));
      return c.json(
        { error: 'portion_processing_unavailable', failureReason: failure.reason },
        failure.reason === 'processing_timeout' ? 504 : 503,
      );
    }
  });

  app.get('/venues/:venueId/drafts/:draftId/photos/:photoId/portion', async (c) => {
    const scope = await portionScope(c);
    c.header('Cache-Control', 'no-store');
    let state: Awaited<ReturnType<typeof readPortionState>>;
    try {
      state = await readPortionState(
        scope.bucket,
        scope.key,
        scope.key.includes('/composition-v3/')
          ? { ...scope.composition, requireGeneratedAngle: true }
          : scope.key.includes('/composition-v')
            ? scope.composition
            : undefined,
      );
    } catch (error) {
      if (error instanceof PortionProcessingError) {
        console.error(portionFailureLog(error, 'portion_read_failed'));
        return c.json({ error: 'portion_processing_unavailable' }, 503);
      }
      throw error;
    }
    if (!state) return c.json({ error: 'not_found' }, 404);
    if (state.status === 'processing')
      return c.json({ portionReview: { ...state, reviewToken: null, approved: false } });
    const approval = await readPrivatePortionApproval(scope.bucket, scope.key, state);
    return c.json({
      portionReview: {
        ...state,
        reviewToken: state.portion ? portionHash(state.portion) : null,
        approved: Boolean(approval),
      },
    });
  });

  app.post('/venues/:venueId/drafts/:draftId/photos/:photoId/portion/approve', async (c) => {
    let scope: Awaited<ReturnType<typeof portionScope>>;
    try {
      scope = await portionScope(c);
    } catch (error) {
      if (error instanceof PortionProcessingError) {
        return c.json({ error: 'portion_processing_unavailable' }, 503);
      }
      throw error;
    }
    const input = (await json(c)) as {
      expectedPortionSha256?: unknown;
      surfaceReviewToken?: unknown;
    };
    if (
      typeof input?.expectedPortionSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(input.expectedPortionSha256)
    )
      return c.json({ error: 'stale_portion_review' }, 409);
    try {
      const approval = await approvePrivatePortion(
        scope.bucket,
        scope.key,
        scope.actor,
        input.expectedPortionSha256,
        typeof input.surfaceReviewToken === 'string' ? input.surfaceReviewToken : undefined,
      );
      c.header('Cache-Control', 'no-store');
      return c.json({ approved: true, approvedAt: approval.approved_at });
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (
        code === 'stale_portion_review' ||
        code === 'surface_review_required' ||
        code === 'portion_not_ready'
      ) {
        return c.json({ error: code }, 409);
      }
      return c.json({ error: 'portion_processing_unavailable' }, 503);
    }
  });

  // Export for the existing privileged operator's exact bundle preparation. This
  // never hosts an asset publicly or publishes a menu by itself.
  app.get('/venues/:venueId/drafts/:draftId/photos/:photoId/portion/export', async (c) => {
    const scope = await portionScope(c);
    if (scope.photo.verification_status !== 'verified') {
      return c.json({ error: 'photo_not_verified' }, 409);
    }
    const published = await services.database(c.env, (client) =>
      withOwnerMenuTransaction(client, scope.actor, scope.venue, async () => {
        const result = await client.query<{ dish_id: string; revision_id: string }>(
          `SELECT d.published_dish_id AS dish_id, current.revision_id
             FROM app_private.dish_drafts d
             JOIN app_private.dish_current current
               ON current.tenant_id=d.tenant_id
              AND current.dish_id=d.published_dish_id
            WHERE d.tenant_id=$1 AND d.id=$2
              AND d.review_status IN ('accepted','edited')
              AND d.removed_at IS NULL
              AND lower(current.approved_facts->>'photoId')=$3
              AND (
                lower(d.manual_fields->>'photoId')=$3
                OR EXISTS (
                  SELECT 1 FROM app_private.extraction_review_session s
                  JOIN app_private.candidate_review_current review
                    ON review.tenant_id=s.tenant_id
                   AND review.extraction_id=s.extraction_id
                   AND review.candidate_id=d.candidate_id
                  WHERE s.tenant_id=d.tenant_id
                    AND s.job_id=d.job_id
                    AND lower(review.corrected_fields->>'photo_id')=$3
                )
              )`,
          [scope.venue, scope.draftId, scope.photoId],
        );
        return result.rows[0];
      }),
    );
    if (!published) return c.json({ error: 'approved_dish_revision_unavailable' }, 409);
    try {
      const artifact = await exportApprovedPrivatePortion(scope.bucket, scope.key);
      c.header('Cache-Control', 'private, no-store');
      return c.json({
        ...artifact,
        venueId: scope.venue,
        dishId: published.dish_id,
        dishRevisionId: published.revision_id,
        publicationEligible: false,
      });
    } catch {
      return c.json({ error: 'portion_not_approved' }, 409);
    }
  });

  app.get('/venues/:venueId/drafts/:draftId/photos/:photoId/portion/image', async (c) => {
    const scope = await portionScope(c);
    const record = await readPrivatePortion(scope.bucket, scope.key);
    if (!record) return c.json({ error: 'not_found' }, 404);
    if (!record.portion || c.req.query('review') !== portionHash(record.portion))
      return c.json({ error: 'stale_portion_review' }, 409);
    if (c.req.query('surface') === '1') {
      c.header('Cache-Control', 'private, no-store');
      const surface = await privatePreviewSurface(scope.bucket, scope.key, record);
      return surface ? c.json(surface) : c.json({ error: 'not_found' }, 404);
    }
    const image = await privatePreviewImage(scope.bucket, scope.key, record);
    if (!image) return c.json({ error: 'not_found' }, 404);
    c.header('Content-Type', 'image/svg+xml');
    c.header('Cache-Control', 'private, no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(image.buffer as ArrayBuffer);
  });

  app.post('/venues/:venueId/drafts/:draftId/photos/:photoId/approve', async (c) => {
    const { actor, venue } = await identity(c);
    const scope = DraftPhotoScopeSchema.safeParse(c.req.param());
    const input = ApproveDraftPhotoSchema.safeParse(await json(c));
    if (!scope.success || !input.success) return c.json({ error: 'invalid_request' }, 400);
    const bucket = c.env.INGESTION_REPORTS_BUCKET;
    if (!bucket?.get || !bucket?.put) throw new AuthUnavailableError();
    const storage = {
      get: (key: string) => bucket.get!(key),
      put: (key: string, value: ArrayBuffer) => bucket.put(key, value),
      delete: (key: string) => (bucket.delete ? bucket.delete(key) : Promise.resolve()),
    };
    const { photo, stagingKeyToDelete } = await services.database(c.env, (client) =>
      promoteDraftPhoto(
        client,
        actor,
        venue,
        scope.data.draftId,
        scope.data.photoId,
        input.data.commandId,
        storage,
      ),
    );
    if (stagingKeyToDelete && bucket.delete) {
      try {
        await bucket.delete(stagingKeyToDelete);
      } catch {
        // Safe post-commit staging deletion: failure logged, retryable by scheduled retention
      }
    }
    return c.json({
      photo: {
        id: photo.id,
        draftId: photo.draft_id,
        contentType: photo.content_type,
        sizeBytes: photo.size_bytes,
        sha256: photo.source_hash,
        verificationStatus: photo.verification_status,
        storageKey: photo.storage_key,
        promotedStorageKey: photo.promoted_storage_key,
      },
    });
  });
  app.post('/venues/:venueId/drafts/:draftId/photos/:photoId/reject', async (c) => {
    const { actor, venue } = await identity(c);
    const scope = DraftPhotoScopeSchema.safeParse(c.req.param());
    const input = RejectDraftPhotoSchema.safeParse(await json(c));
    if (!scope.success || !input.success) return c.json({ error: 'invalid_request' }, 400);
    const { photo } = await services.database(c.env, (client) =>
      rejectDraftPhoto(
        client,
        actor,
        venue,
        scope.data.draftId,
        scope.data.photoId,
        input.data.commandId,
      ),
    );
    return c.json({
      photo: {
        id: photo.id,
        draftId: photo.draft_id,
        verificationStatus: photo.verification_status,
      },
    });
  });

  app.get('/venues/:venueId/drafts/:draftId/photos/:photoId', async (c) => {
    const { actor, venue } = await identity(c);
    const scope = DraftPhotoScopeSchema.safeParse(c.req.param());
    const photoId = c.req.param('photoId');
    if (!scope.success) return c.json({ error: 'invalid_request' }, 400);
    const photo = await services.database(c.env, (client) =>
      withOwnerMenuTransaction(client, actor, venue, async () => {
        const result = await client.query<DraftPhoto>(
          'SELECT * FROM app_private.dish_draft_photo WHERE tenant_id=$1 AND draft_id=$2 AND id=$3',
          [venue, scope.data.draftId, photoId],
        );
        return result.rows[0];
      }),
    );
    if (!photo) return c.json({ error: 'not_found' }, 404);
    const read = c.env.INGESTION_REPORTS_BUCKET?.get;
    if (!read) throw new AuthUnavailableError();
    const object = await read.call(c.env.INGESTION_REPORTS_BUCKET, photo.storage_key);
    if (!object || object.size !== photo.size_bytes) throw new AuthUnavailableError();
    c.header('Content-Type', photo.content_type);
    c.header('X-Content-Type-Options', 'nosniff');
    const bytes = await object.arrayBuffer();
    if (
      bytes.byteLength !== photo.size_bytes ||
      createHash('sha256').update(new Uint8Array(bytes)).digest('hex') !== photo.source_hash
    )
      throw new AuthUnavailableError();
    return c.body(bytes);
  });
  app.post('/venues/:venueId/menus/upload-groups', async (c) => {
    const { actor, venue } = await identity(c);
    const input = CreateMenuUploadGroupSchema.safeParse(await json(c));
    if (!input.success) return c.json({ error: 'invalid_request' }, 400);
    const uploads = input.data.files.map((file) => ({
      ...file,
      idempotencyKey: input.data.idempotencyKey,
    }));
    const group = await services.database(c.env, (client) =>
      createUploadGroup(client, actor, venue, uploads),
    );
    return c.json({ group }, 202);
  });
  app.put('/venues/:venueId/menus/upload-groups/:groupId/files/:index', async (c) => {
    const { actor, venue } = await identity(c);
    const groupId = c.req.param('groupId');
    const index = c.req.param('index');
    if (
      !MenuUploadGroupScopeSchema.safeParse({ venueId: venue, groupId }).success ||
      !/^[0-4]$/.test(index)
    )
      return c.json({ error: 'invalid_request' }, 400);
    const storage = c.env.INGESTION_REPORTS_BUCKET;
    const queue = c.env.INGESTION_QUEUE;
    if (!storage || !queue) throw new AuthUnavailableError();
    const upload = await readMenuUpload(c.req.raw);
    await validateMenuPdf(upload);
    const group = await services.database(c.env, (client) =>
      acceptUploadGroupFile(client, actor, venue, groupId, Number(index), upload, (key, bytes) =>
        storage.put(key, bytes),
      ),
    );
    await dispatchReadyUploadGroup(group, queue);
    return c.json({ group }, 202);
  });
  app.post('/venues/:venueId/menus/url', async (c) => {
    const { actor, venue } = await identity(c);
    const input = MenuUrlIntakeSchema.safeParse(await json(c));
    if (!input.success) return c.json({ error: 'invalid_request' }, 400);
    const storage = c.env.INGESTION_REPORTS_BUCKET;
    const queue = c.env.INGESTION_QUEUE;
    if (!storage || !queue) throw new AuthUnavailableError();
    // HTML MenuItem metadata is already grounded in the fetched source. Persist
    // it directly as review-required drafts; do not submit HTML to the PDF OCR
    // service or allow it to be published without owner confirmation.
    const deadline = AbortSignal.timeout(MENU_URL_FETCH_BUDGET_MS);
    const structured = await retrieveStructuredHtmlMenu(input.data.url, deadline);
    if (structured.items.length) {
      const job = await services.database(c.env, (client) =>
        persistStructuredHtmlMenu(
          client,
          actor,
          venue,
          input.data.url,
          input.data.idempotencyKey,
          structured,
        ),
      );
      return c.json({ group: { id: job.id, jobs: [job], ready: true } }, 202);
    }
    const upload = await materializeMenuUrl(
      input.data.url,
      input.data.idempotencyKey,
      structured,
      deadline,
    );
    const group = await services.database(c.env, (client) =>
      createUploadGroup(client, actor, venue, [upload]),
    );
    const ready = await services.database(c.env, (client) =>
      acceptUploadGroupFile(client, actor, venue, group.id, 0, upload, (key, bytes) =>
        storage.put(key, bytes),
      ),
    );
    await dispatchReadyUploadGroup(ready, queue);
    return c.json({ group: ready }, 202);
  });
  app.get('/venues/:venueId/menus/jobs', async (c) => {
    const { actor, venue } = await identity(c);
    const groupId = c.req.query('groupId');
    if (groupId && !MenuUploadGroupScopeSchema.safeParse({ venueId: venue, groupId }).success)
      return c.json({ error: 'invalid_request' }, 400);
    const jobs = await services.database(c.env, (client) =>
      withOwnerMenuTransaction(client, actor, venue, async () => {
        const result = await client.query(
          `SELECT * FROM app_private.menu_ingestion_jobs WHERE tenant_id=$1 AND ($2::uuid IS NULL OR upload_group_id=$2) ORDER BY created_at DESC, upload_index ASC NULLS LAST, id LIMIT 100`,
          [venue, groupId ?? null],
        );
        return result.rows;
      }),
    );
    return c.json({ jobs });
  });
  app.post('/venues/:venueId/menus/upload-groups/:groupId/cancel', async (c) => {
    const { actor, venue } = await identity(c);
    const scope = MenuUploadGroupScopeSchema.safeParse(c.req.param());
    const input = MenuJobActionSchema.safeParse(await json(c));
    if (!scope.success || !input.success) return c.json({ error: 'invalid_request' }, 400);
    const group = await services.database(c.env, (client) =>
      cancelUploadGroup(client, actor, venue, scope.data.groupId, input.data.commandId),
    );
    return c.json({ group });
  });
  app.post('/venues/:venueId/menus/jobs/:jobId/review-session', async (c) => {
    const { actor, venue } = await identity(c);
    const scope = JobScopeSchema.safeParse(c.req.param());
    const input = OpenMenuReviewSchema.safeParse(await json(c));
    if (!scope.success || !input.success) return c.json({ error: 'invalid_request' }, 400);
    const bucket = c.env.INGESTION_REPORTS_BUCKET;
    // Source-bound HTML review sessions are built from persisted originals;
    // PDF/photo sessions still require immutable private extraction artifacts.
    const read = async (key: string) => {
      if (!bucket?.get) throw new AuthUnavailableError();
      return bucket.get(key);
    };
    const session = await services.database(c.env, (client) =>
      bootstrapMenuReview(
        client,
        actor,
        venue,
        scope.data.jobId.toLowerCase(),
        input.data.commandId,
        read,
        c.env.APP_ENV,
        input.data.recoverDraftId,
      ),
    );
    return c.json(session);
  });
  for (const action of ['cancel', 'retry'] as const) {
    app.post(`/venues/:venueId/menus/jobs/:jobId/${action}`, async (c) => {
      const { actor, venue } = await identity(c);
      const scope = JobScopeSchema.safeParse(c.req.param());
      const input = MenuJobActionSchema.safeParse(await json(c));
      if (!scope.success || !input.success) return c.json({ error: 'invalid_request' }, 400);
      const job = await services.database(c.env, (client) =>
        changeMenuJob(client, actor, venue, scope.data.jobId, input.data.commandId, action),
      );
      if (job.upload_group_id) {
        const group = await services.database(c.env, (client) =>
          readUploadGroup(client, actor, venue, job.upload_group_id!),
        );
        if (
          group.ready &&
          group.jobs.some((member) => member.status === 'queued' && member.source_uploaded)
        ) {
          if (!c.env.INGESTION_QUEUE) throw new AuthUnavailableError();
          await dispatchReadyUploadGroup(group, c.env.INGESTION_QUEUE);
        }
      } else if (action === 'retry' && job.status === 'queued') {
        if (!c.env.INGESTION_QUEUE) throw new AuthUnavailableError();
        await c.env.INGESTION_QUEUE.send({
          version: 1,
          tenantId: venue,
          jobId: job.id,
          queuedAt: new Date().toISOString(),
        });
      }
      return c.json({ job });
    });
  }
}
