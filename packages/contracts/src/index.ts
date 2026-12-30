import { PublicPortionSchema, ServingCountSchema } from './portion';
import { PublicAngledPortionV1Schema } from './portion-angle';
import { PublicPortionModelV1Schema } from './portion-model';

export * from './owner-actions';
export * from './owner-ai';
export * from './owner-workspace';
export {
  type PlateCalibration,
  PlateCalibrationSchema,
  type PlateDimensions,
  type PortionFailureReason,
  PortionFailureReasonSchema,
  type PublicPortion,
  PublicPortionSchema,
  parsePlateDimensions,
  parsePortionFailureReason,
  parseServingCountInput,
  resolveServingCount,
  ServingCountSchema,
} from './portion';
export * from './portion-angle';
export * from './portion-model';

import { z } from 'zod';
import {
  ApprovedDishFactsSchema,
  PublicMenuAllergenCodeSchema,
  PublicMenuDietaryCodeSchema,
} from './owner-menu';

export {
  type ComparisonReport,
  ComparisonReportSchema,
  ComparisonStatus,
  type ComparisonStatus as ComparisonStatusValue,
} from './comparison-report';
export * from './owner-menu';

export {
  isVisionTranscribedWarning,
  type ReviewCandidate,
  type ReviewCandidateResult,
  ReviewCandidateResultSchema,
  ReviewCandidateSchema,
  VISION_TRANSCRIPTION_WARNING_PREFIX,
} from './review-candidates';

const hash = z.string().regex(/^[a-f0-9]{64}$/);

export const HealthResponseSchema = z.strictObject({
  status: z.literal('ok'),
  service: z.literal('peekaplate-api'),
  stage: z.literal('foundation'),
});

// Initial dish-level contract. Broader event types require their own reviewed payload schemas.
export const DishIntentEventSchema = z
  .strictObject({
    eventId: z.uuid(),
    schemaVersion: z.literal(1),
    sessionId: z.uuid(),
    sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    eventType: z.enum(['dish_open', 'portion_compare']),
    occurredAt: z.iso.datetime(),
    publicationHash: hash,
    dishRevisionHash: hash,
    displayedTier: z.enum(['T0', 'T1', 'T2']),
    rendererVersion: z.string().min(1).max(64).nullable(),
    manifestHash: hash.nullable(),
    availabilityVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    experimentAssignment: z
      .strictObject({
        experimentId: z.uuid(),
        blockId: z.string().min(1).max(64),
        arm: z.string().min(1).max(32),
      })
      .nullable(),
  })
  .superRefine((event, ctx) => {
    if (event.displayedTier !== 'T0' && (!event.rendererVersion || !event.manifestHash)) {
      ctx.addIssue({
        code: 'custom',
        path: ['displayedTier'],
        message: 'Enhanced exposures require renderer and manifest versions',
      });
    }
    if (event.displayedTier === 'T0' && event.rendererVersion !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['rendererVersion'],
        message: 'Photo exposures have no active renderer',
      });
    }
    if (event.displayedTier === 'T0' && event.manifestHash !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['manifestHash'],
        message: 'Photo exposures have no enhanced manifest',
      });
    }
  });

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type DishIntentEvent = z.infer<typeof DishIntentEventSchema>;

const uuid = z.uuid().transform((value) => value.toLowerCase());
const postgresText = z
  .string()
  .refine((value) => !value.includes('\u0000'), 'NUL is not supported');

export const VenueScopeSchema = z.strictObject({ venueId: uuid });
export const DishRevisionScopeSchema = z.strictObject({ venueId: uuid, dishId: uuid });
export const JobScopeSchema = z.strictObject({ venueId: uuid, jobId: uuid });
export const DraftScopeSchema = z.strictObject({ venueId: uuid, draftId: uuid });

export const CreateDishRevisionSchema = z.strictObject({
  commandId: uuid,
  expectedVersion: z.number().int().nonnegative().max(2_147_483_646),
  name: postgresText.trim().min(1).max(160),
  description: postgresText.trim().max(4000),
  facts: ApprovedDishFactsSchema.omit({ alternatePhoto: true }).optional(),
});

export const DishRevisionSchema = z.strictObject({
  dishId: uuid,
  revisionId: uuid,
  version: z.number().int().positive().max(2_147_483_647),
  name: postgresText.min(1).max(160),
  description: postgresText.max(4000),
  facts: ApprovedDishFactsSchema.optional(),
});

export type CreateDishRevision = z.infer<typeof CreateDishRevisionSchema>;
export type DishRevision = z.infer<typeof DishRevisionSchema>;

export const MenuScopeSchema = z.strictObject({ venueId: uuid, menuId: uuid });

const commandVersion = z.number().int().nonnegative().max(2_147_483_646);

export const ApproveMenuRevisionSchema = z.strictObject({
  commandId: uuid,
  expectedVersion: commandVersion,
  menuRevisionId: uuid,
  contentApprovalId: uuid,
  assetApprovalId: uuid,
});

export const MenuApprovalSchema = z.strictObject({
  menuId: uuid,
  approvalId: uuid,
  version: z.number().int().positive().max(2_147_483_647),
  menuRevisionId: uuid,
  contentApprovalId: uuid,
  contentHash: hash,
  assetApprovalId: uuid,
  assetManifestHash: hash,
  status: z.literal('approved'),
});

export const PublishMenuSchema = z.strictObject({
  commandId: uuid,
  expectedVersion: commandVersion,
  approvalId: uuid,
});

export const WithdrawMenuSchema = z.strictObject({
  commandId: uuid,
  expectedVersion: commandVersion,
});

export const RestaurantSlugSchema = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/)
  .refine(
    (slug) => !['diner', 'owner', 'venues', 'assets', 'api', 'auth', 'constructor'].includes(slug),
  );
export const DinerLinkSchema = z.strictObject({
  path: z.string().regex(/^\/diner\/[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/),
});

export const MenuPublicationSchema = z.strictObject({
  menuId: uuid,
  publicationId: uuid,
  version: z.number().int().positive().max(2_147_483_647),
  approvalId: uuid,
  publicationHash: hash,
  availabilityVersion: z.number().int().positive().max(2_147_483_647),
  status: z.enum(['published', 'withdrawn']),
});

export type ApproveMenuRevision = z.infer<typeof ApproveMenuRevisionSchema>;
export type MenuApproval = z.infer<typeof MenuApprovalSchema>;
export type PublishMenu = z.infer<typeof PublishMenuSchema>;
export type WithdrawMenu = z.infer<typeof WithdrawMenuSchema>;
export type MenuPublication = z.infer<typeof MenuPublicationSchema>;

export const PublicMenuBundleSchema = z.strictObject({
  url: z.url().refine((value) => value.startsWith('https://'), 'Public bundles require HTTPS'),
  contentHash: hash,
  assetManifestHash: hash,
});

const publicMenuText = postgresText.trim();
const publicHttpsUrl = z
  .url()
  .refine((value) => value.startsWith('https://'), 'Public menu assets require HTTPS');

export const PublicMenuImageSchema = z.strictObject({
  url: publicHttpsUrl,
  width: z.number().int().positive().max(16_384),
  height: z.number().int().positive().max(16_384),
  alt: publicMenuText.min(1).max(500),
});

export const PublicMenuIngredientSchema = z.strictObject({
  ingredient_id: uuid,
  name: publicMenuText.min(1).max(160),
  description: publicMenuText.max(1000).nullable(),
});

const publicMenuDishIdentity = {
  dish_id: uuid,
  dish_revision_id: uuid,
};

export const PublicMenuIncompleteDishSchema = z.strictObject({
  ...publicMenuDishIdentity,
  complete: z.literal(false),
});

export const PublicMenuCompleteDishSchema = z.strictObject({
  portion: PublicPortionSchema.optional(),
  portion_model: PublicPortionModelV1Schema.optional(),
  portion_angle: PublicAngledPortionV1Schema.optional(),
  serving_count: ServingCountSchema.optional(),
  ...publicMenuDishIdentity,
  complete: z.literal(true),
  name: publicMenuText.min(1).max(160),
  description: publicMenuText.min(1).max(4000),
  price: z.strictObject({
    amount: z.string().regex(/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/),
    currency: z.string().regex(/^[A-Z]{3}$/),
  }),
  ingredients: z.array(PublicMenuIngredientSchema).max(100),
  allergens: z
    .array(PublicMenuAllergenCodeSchema)
    .max(9)
    .refine((values) => new Set(values).size === values.length, 'Allergen values must be unique')
    .nullable(),
  dietary: z
    .array(PublicMenuDietaryCodeSchema)
    .max(3)
    .refine((values) => new Set(values).size === values.length, 'Dietary values must be unique'),
  // null = a text-only dish: published without a photo for now (Jeffin, Nov 17). Diners see the
  // name, price, description, ingredients and allergens; the menu card shows its empty image box.
  images: z
    .strictObject({
      card: PublicMenuImageSchema,
      detail: PublicMenuImageSchema,
    })
    .nullable(),
});

export const PublicMenuDishSchema = z.discriminatedUnion('complete', [
  PublicMenuIncompleteDishSchema,
  PublicMenuCompleteDishSchema,
]);

export const PublicMenuCategorySchema = z.strictObject({
  category_id: uuid,
  name: publicMenuText.min(1).max(160),
  dishes: z.array(PublicMenuDishSchema).max(500),
});

export const PublicMenuContentBundleSchema = z
  .strictObject({
    schema_version: z.literal(1),
    venue_id: uuid,
    menu_id: uuid,
    menu_revision_id: uuid,
    restaurant: z.strictObject({
      name: publicMenuText.min(1).max(160),
      logo: PublicMenuImageSchema.nullable(),
    }),
    categories: z.array(PublicMenuCategorySchema).max(100),
  })
  .superRefine((bundle, ctx) => {
    const categoryIds = new Set<string>();
    const dishIds = new Set<string>();
    for (const [categoryIndex, category] of bundle.categories.entries()) {
      if (categoryIds.has(category.category_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['categories', categoryIndex, 'category_id'],
          message: 'Category IDs must be unique',
        });
      }
      categoryIds.add(category.category_id);
      for (const [dishIndex, dish] of category.dishes.entries()) {
        if (dishIds.has(dish.dish_id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['categories', categoryIndex, 'dishes', dishIndex, 'dish_id'],
            message: 'Dish IDs must be unique across the menu',
          });
        }
        dishIds.add(dish.dish_id);
        if (dish.complete) {
          // A 3D model generated from a reviewed angled fallback must cite
          // those exact approved bytes, not an unrelated camera image.
          if (
            dish.portion_model &&
            ((dish.portion_model.generation_input === 'approved_angle' && !dish.portion_angle) ||
              (dish.portion_angle &&
                (dish.portion_model.source_photo_sha256 !==
                  dish.portion_angle.source_photo_sha256 ||
                  dish.portion_model.source_angle_sha256 !== dish.portion_angle.sha256)))
          ) {
            ctx.addIssue({
              code: 'custom',
              path: ['categories', categoryIndex, 'dishes', dishIndex, 'portion_model'],
              message: '3D model must match the approved three-quarter reference and source photo',
            });
          }
          const ingredientIds = new Set<string>();
          for (const [ingredientIndex, ingredient] of dish.ingredients.entries()) {
            if (ingredientIds.has(ingredient.ingredient_id)) {
              ctx.addIssue({
                code: 'custom',
                path: [
                  'categories',
                  categoryIndex,
                  'dishes',
                  dishIndex,
                  'ingredients',
                  ingredientIndex,
                  'ingredient_id',
                ],
                message: 'Ingredient IDs must be unique within a dish',
              });
            }
            ingredientIds.add(ingredient.ingredient_id);
          }
        }
      }
    }
  });

export const PublicMenuResponseSchema = z.strictObject({
  schemaVersion: z.literal(1),
  venueId: uuid,
  menuId: uuid,
  menuRevisionId: uuid,
  publicationId: uuid,
  publicationHash: hash,
  availabilityVersion: z.number().int().positive().max(2_147_483_647),
  tier: z.literal('T0'),
  bundle: PublicMenuBundleSchema,
  menuToken: z.string().min(1).max(8192),
  tokenExpiresAt: z.iso.datetime(),
});

export const PublicMenuDeliverySchema = z
  .strictObject({
    response: PublicMenuResponseSchema,
    content: PublicMenuContentBundleSchema,
  })
  .superRefine(({ response, content }, ctx) => {
    const identities = [
      ['venue_id', response.venueId, content.venue_id],
      ['menu_id', response.menuId, content.menu_id],
      ['menu_revision_id', response.menuRevisionId, content.menu_revision_id],
    ] as const;
    for (const [field, expected, actual] of identities) {
      if (actual !== expected) {
        ctx.addIssue({
          code: 'custom',
          path: ['content', field],
          message: `${field} must match the active public response`,
        });
      }
    }
  });

export const MENU_TOKEN_AUDIENCE = 'peekaplate-observations';
export const MENU_TOKEN_TTL_SECONDS = 30 * 60;

export const MenuTokenClaimsSchema = z
  .strictObject({
    venue: uuid,
    publication: uuid,
    scope: z.literal('observations'),
    iat: z.number().int().nonnegative(),
    exp: z.number().int().positive(),
    jti: uuid,
    traffic_class: z.enum(['live', 'test', 'demo']).optional(),
  })
  .superRefine((claims, ctx) => {
    if (claims.exp - claims.iat !== MENU_TOKEN_TTL_SECONDS) {
      ctx.addIssue({
        code: 'custom',
        path: ['exp'],
        message: 'Menu tokens expire after 30 minutes',
      });
    }
  });

export type PublicMenuResponse = z.infer<typeof PublicMenuResponseSchema>;
export type MenuTokenClaims = z.infer<typeof MenuTokenClaimsSchema>;
export type PublicMenuImage = z.infer<typeof PublicMenuImageSchema>;
export type PublicMenuIngredient = z.infer<typeof PublicMenuIngredientSchema>;
export type PublicMenuAllergenCode = z.infer<typeof PublicMenuAllergenCodeSchema>;
export type PublicMenuDietaryCode = z.infer<typeof PublicMenuDietaryCodeSchema>;
export type PublicMenuDish = z.infer<typeof PublicMenuDishSchema>;
export type PublicMenuCategory = z.infer<typeof PublicMenuCategorySchema>;
export type PublicMenuContentBundle = z.infer<typeof PublicMenuContentBundleSchema>;
export type PublicMenuDelivery = z.infer<typeof PublicMenuDeliverySchema>;

export const PreparedMenuSchema = z.strictObject({
  venueId: uuid,
  menuId: uuid,
  menuRevisionId: uuid,
  contentApprovalId: uuid,
  assetApprovalId: uuid,
  contentHash: hash,
  assetManifestHash: hash,
  bundleUrl: z.url(),
  reviewVersion: commandVersion,
  publicationVersion: commandVersion,
  publishedRevisionId: uuid.nullable(),
});
export const PreparedMenuKeySchema = PreparedMenuSchema.pick({
  menuId: true,
  menuRevisionId: true,
});
export type PreparedMenuKey = z.infer<typeof PreparedMenuKeySchema>;
export const PREPARED_MENU_PAGE_SIZE = 100;
export const PreparedMenusSchema = z
  .strictObject({
    menus: z.array(PreparedMenuSchema).max(PREPARED_MENU_PAGE_SIZE),
    next: PreparedMenuKeySchema.optional(),
  })
  .refine(
    ({ menus, next }) =>
      !next ||
      (menus.at(-1)?.menuId === next.menuId &&
        menus.at(-1)?.menuRevisionId === next.menuRevisionId),
  );
export const PreparedMenuPreviewSchema = z
  .strictObject({
    menu: PreparedMenuSchema,
    content: PublicMenuContentBundleSchema,
  })
  .refine(
    ({ menu, content }) =>
      menu.venueId === content.venue_id &&
      menu.menuId === content.menu_id &&
      menu.menuRevisionId === content.menu_revision_id,
  );
export type PreparedMenu = z.infer<typeof PreparedMenuSchema>;
export type PreparedMenuPreview = z.infer<typeof PreparedMenuPreviewSchema>;

// S3-VIS-04: Menu Source Discovery and Bounded Evidence Retrieval Contract
export const MAX_PASSAGE_CHARS = 2000;
export const MAX_PASSAGES = 10;
export const MAX_AGGREGATE_PASSAGE_CHARS = 16000;

export const SourceReferenceSchema = z.strictObject({
  source_id: z.string().min(1),
  segment_id: z.string().min(1),
  source_sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  original_url: z.string().url().optional(),
  final_url: z.string().url().optional(),
  retrieved_at: z.iso.datetime({ offset: true }).optional(),
});

export const EvidencePassageSchema = z
  .strictObject({
    passage_id: z.string().min(1),
    source: SourceReferenceSchema,
    text: z.string().min(1).max(MAX_PASSAGE_CHARS),
    start_offset: z.number().int().min(0),
    end_offset: z.number().int().positive(),
    rank: z.number().int().min(1).max(MAX_PASSAGES),
    score: z.number().min(0).max(1).optional(),
  })
  .superRefine((passage, ctx) => {
    if (passage.start_offset >= passage.end_offset) {
      ctx.addIssue({
        code: 'custom',
        path: ['end_offset'],
        message: 'end_offset must be strictly greater than start_offset',
      });
    }
    if (passage.text.length !== passage.end_offset - passage.start_offset) {
      ctx.addIssue({
        code: 'custom',
        path: ['text'],
        message: 'text length must match end_offset - start_offset',
      });
    }
  });

export const BoundedRetrievalStatusSchema = z.enum(['success', 'no_result', 'ambiguous', 'failed']);

export const BoundedRetrievalResultSchema = z
  .strictObject({
    schema_version: z.literal(1),
    status: BoundedRetrievalStatusSchema,
    passages: z.array(EvidencePassageSchema).max(MAX_PASSAGES),
    warnings: z.array(z.string()),
  })
  .superRefine((result, ctx) => {
    const totalChars = result.passages.reduce((sum, p) => sum + p.text.length, 0);
    if (totalChars > MAX_AGGREGATE_PASSAGE_CHARS) {
      ctx.addIssue({
        code: 'custom',
        path: ['passages'],
        message: `Total passage context (${totalChars} chars) exceeds maximum aggregate limit of ${MAX_AGGREGATE_PASSAGE_CHARS}`,
      });
    }

    const seenIds = new Set<string>();
    for (let i = 0; i < result.passages.length; i++) {
      const passage = result.passages[i];
      if (!passage) continue;
      if (passage.rank !== i + 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['passages', i, 'rank'],
          message: `Passage rank at index ${i} must be sequential ${i + 1}, got ${passage.rank}`,
        });
      }
      if (seenIds.has(passage.passage_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['passages', i, 'passage_id'],
          message: `Duplicate passage_id: ${passage.passage_id}`,
        });
      }
      seenIds.add(passage.passage_id);
    }

    if (result.status === 'success' && result.passages.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['passages'],
        message: "Status 'success' requires at least one retrieved evidence passage",
      });
    }

    if (result.status === 'no_result' && result.passages.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['passages'],
        message: "Status 'no_result' must not contain passages",
      });
    }
  });

export const SourceInputSegmentSchema = z.strictObject({
  segment_id: z.string().min(1),
  text: z.string(),
  page_number: z.number().int().positive().optional(),
  method: z.enum(['text', 'html', 'pdf_native', 'ocr', 'ocr_space_engine3']).optional(),
  status: z.enum(['ready', 'skipped', 'failed']).optional(),
  error: z.string().optional(),
  warnings: z.array(z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const SourceInputSchema = z.strictObject({
  source_id: z.string().min(1),
  kind: z.enum(['url', 'html', 'text', 'pdf', 'image', 'website']),
  location: z.string().min(1).optional(),
  content: z.string().optional(),
  segments: z.array(SourceInputSegmentSchema).optional(),
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  retrieved_at: z.iso.datetime({ offset: true }).optional(),
  size_bytes: z.number().int().positive().max(12_000_000).optional(),
  snapshot_base64: z.string().optional(),
});

export const RetrievalRequestSchema = z.strictObject({
  query: z.string().trim().min(1).max(500),
  venue_id: uuid.optional(),
  candidate_urls: z.array(z.string().url()).max(5).optional(),
  sources: z.array(SourceInputSchema).max(5).optional(),
  max_passages: z.number().int().min(1).max(MAX_PASSAGES).default(MAX_PASSAGES),
  max_context_chars: z
    .number()
    .int()
    .min(100)
    .max(MAX_AGGREGATE_PASSAGE_CHARS)
    .default(MAX_AGGREGATE_PASSAGE_CHARS),
});

export type SourceReference = z.infer<typeof SourceReferenceSchema>;
export type EvidencePassage = z.infer<typeof EvidencePassageSchema>;
export type BoundedRetrievalStatus = z.infer<typeof BoundedRetrievalStatusSchema>;
export type BoundedRetrievalResult = z.infer<typeof BoundedRetrievalResultSchema>;
export type SourceInputSegment = z.infer<typeof SourceInputSegmentSchema>;
export type SourceInput = z.infer<typeof SourceInputSchema>;
export type RetrievalRequestInput = z.input<typeof RetrievalRequestSchema>;
export type RetrievalRequest = z.infer<typeof RetrievalRequestSchema>;

export const TeamAnalyticsQuerySchema = z
  .strictObject({
    from: z.iso.datetime(),
    until: z.iso.datetime(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine(({ from, until }) => {
    const duration = Date.parse(until) - Date.parse(from);
    return duration > 0 && duration <= 7 * 24 * 60 * 60 * 1000;
  }, 'Use a positive window of at most seven days');

const analyticsEventName = z.enum(['app_shell_viewed', 'dish_open', 'portion_compare']);
const analyticsSurface = z.enum(['diner', 'console']);
const analyticsEvent = z.strictObject({
  id: z.string().min(1).max(200),
  event: analyticsEventName,
  timestamp: z.iso.datetime({ offset: true }),
  surface: analyticsSurface,
  properties: z.strictObject({
    schema_version: z.literal(1).optional(),
    event_id: z.uuid().optional(),
    publication_hash: hash.optional(),
    dish_revision_hash: hash.optional(),
    displayed_tier: z.enum(['T0', 'T1', 'T2']).optional(),
    manifest_hash: hash.optional(),
    availability_version: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  }),
});
export const TeamAnalyticsResponseSchema = z.strictObject({
  source: z.literal('posthog_supabase_export'),
  environment: z.literal('staging'),
  projectId: z.number().int().positive(),
  from: z.iso.datetime({ offset: true }),
  until: z.iso.datetime({ offset: true }),
  computedAt: z.iso.datetime({ offset: true }),
  freshness: z.literal('hourly_export_delay'),
  kind: z.enum(['events', 'summary']),
  events: z.array(analyticsEvent).max(100),
  counts: z
    .array(
      z.strictObject({
        event: analyticsEventName,
        surface: analyticsSurface,
        count: z.number().int().nonnegative(),
      }),
    )
    .max(6),
  truncated: z.boolean(),
});
export type TeamAnalyticsQuery = z.infer<typeof TeamAnalyticsQuerySchema>;
export type TeamAnalyticsResponse = z.infer<typeof TeamAnalyticsResponseSchema>;
export * from './owner-report';
export {
  type CandidateCorrectedFields,
  CandidateCorrectedFieldsSchema,
  type CandidateReviewRecord,
  CandidateReviewRecordSchema,
  type CandidateReviewScope,
  CandidateReviewScopeSchema,
  type ExtractionReviewScope,
  ExtractionReviewScopeSchema,
  type ExtractionReviewSessionResponse,
  ExtractionReviewSessionResponseSchema,
  type PrivateArtifactRef,
  PrivateArtifactRefSchema,
  type ResolvedCandidateFields,
  ResolvedCandidateFieldsSchema,
  type ReviewCandidateCommand,
  ReviewCandidateCommandSchema,
  type ReviewCandidateItemResponse,
  ReviewCandidateItemResponseSchema,
  type ReviewCandidateStatus,
  ReviewCandidateStatusSchema,
  type ReviewEditableField,
  ReviewEditableFieldSchema,
  type UpsertExtractionReviewSessionRequest,
  UpsertExtractionReviewSessionRequestSchema,
} from './review-persistence';

// Observation Queue contract (ADR 0015 / S3-DATA-01 -> S3-DATA-02).
// Internal queue message envelope format emitted by the observation producer onto Cloudflare Queues.
const observationUuid = z.uuid().transform((value) => value.toLowerCase());
const saveSurface = z.enum(['menu_card', 'dish_detail', 'compare_view', 'saved_screen']);
const unsaveSurface = z.enum(['menu_card', 'dish_detail', 'compare_view', 'saved_screen']);
const dishReference = {
  dish_id: observationUuid,
  dish_revision_id: observationUuid,
};
export const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const observationBase = z.strictObject({
  schema_version: z.literal('observation.v2'),
  event_id: observationUuid,
  session_id: observationUuid,
  producer_id: observationUuid,
  local_sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  occurred_at: IsoDateTimeSchema,
  publication_revision_id: observationUuid,
});

const menuViewed = observationBase.extend({
  type: z.literal('menu_viewed'),
  payload: z.strictObject({
    entry_source: z.enum(['qr', 'direct_link', 'unknown']),
  }),
});
const dishViewed = observationBase.extend({
  type: z.literal('dish_viewed'),
  payload: z.strictObject({
    ...dishReference,
    exposure_id: observationUuid,
    surface: z.literal('menu_list'),
    position: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    exposure_basis: z.literal('viewport_50pct_1s'),
    category_filter: z.string().trim().min(1).max(160).optional(),
  }),
});
const dishDetailOpened = observationBase.extend({
  type: z.literal('dish_detail_opened'),
  payload: z.strictObject({
    opening_id: observationUuid,
    ...dishReference,
    source: z.enum(['menu_card', 'compare_view', 'direct', 'saved_screen']),
    from_exposure_id: observationUuid.optional(),
    nav_relation: z.enum(['none', 'from_compare', 'back_navigation']).optional(),
    save_available: z.boolean(),
  }),
});
const dishActivityCheckpoint = observationBase.extend({
  type: z.literal('dish_activity_checkpoint'),
  payload: z.strictObject({
    ...dishReference,
    opening_id: observationUuid,
    active_ms: z.number().int().nonnegative().max(300_000),
    final: z.boolean(),
  }),
});
const dishDetailClosed = observationBase.extend({
  type: z.literal('dish_detail_closed'),
  payload: z.strictObject({
    ...dishReference,
    opening_id: observationUuid,
  }),
});
const dishCompared = observationBase.extend({
  type: z.literal('dish_compared'),
  payload: z
    .strictObject({
      ...dishReference,
      other_dish_id: observationUuid,
      other_dish_revision_id: observationUuid,
      comparison_id: observationUuid,
      compare_action: z.enum(['start', 'replace']),
      save_available: z.boolean(),
    })
    .refine((payload) => payload.dish_id !== payload.other_dish_id, {
      path: ['other_dish_id'],
      message: 'Compared dishes must be different',
    }),
});
const dishPortionOpened = observationBase.extend({
  type: z.literal('dish_portion_opened'),
  payload: z.strictObject(dishReference),
});
const dishSaved = observationBase.extend({
  type: z.literal('dish_saved'),
  payload: z.strictObject({
    ...dishReference,
    save_origin: z.enum(['direct', 'undo']),
    save_surface: saveSurface,
    shortlist_size: z.number().int().nonnegative().max(10_000),
  }),
});
const dishUnsaved = observationBase.extend({
  type: z.literal('dish_unsaved'),
  payload: z.strictObject({
    ...dishReference,
    unsave_surface: unsaveSurface,
    shortlist_size: z.number().int().nonnegative().max(10_000),
  }),
});
const shortlistViewed = observationBase.extend({
  type: z.literal('shortlist_viewed'),
  payload: z.strictObject({
    shortlist_size: z.number().int().nonnegative().max(10_000),
  }),
});

export const ObservationV2Schema = z.discriminatedUnion('type', [
  menuViewed,
  dishViewed,
  dishDetailOpened,
  dishActivityCheckpoint,
  dishDetailClosed,
  dishCompared,
  dishPortionOpened,
  dishSaved,
  dishUnsaved,
  shortlistViewed,
]);

export const ObservationTypeSchema = z.enum([
  'menu_viewed',
  'dish_viewed',
  'dish_detail_opened',
  'dish_detail_closed',
  'dish_activity_checkpoint',
  'dish_compared',
  'dish_portion_opened',
  'dish_saved',
  'dish_unsaved',
  'shortlist_viewed',
]);
const observationEventType = ObservationTypeSchema;

export const ObservationQueueMessageSchema = z
  .strictObject({
    kind: z.literal('observation.v2'),
    tenantId: observationUuid,
    eventId: observationUuid,
    sessionId: observationUuid,
    schemaVersion: z.literal('observation.v2'),
    occurredAt: z.iso.datetime({ offset: true }),
    type: observationEventType,
    authorizedPublicationId: observationUuid,
    producerId: observationUuid,
    localSequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    traffic_class: z.enum(['live', 'test', 'demo']).default('live'),
    sourceEnvironment: z.literal('production').optional(),
    payload: z.record(z.string(), z.unknown()),
    firstReceivedAt: z.iso.datetime({ offset: true }),
  })
  .transform((message, ctx) => {
    const observation = ObservationV2Schema.safeParse({
      schema_version: message.schemaVersion,
      event_id: message.eventId,
      session_id: message.sessionId,
      producer_id: message.producerId,
      local_sequence: message.localSequence,
      occurred_at: message.occurredAt,
      publication_revision_id: message.authorizedPublicationId,
      type: message.type,
      payload: message.payload,
    });
    if (!observation.success) {
      ctx.addIssue({ code: 'custom', path: ['payload'], message: 'Invalid observation payload' });
      return z.NEVER;
    }
    return {
      ...message,
      payload: observation.data.payload as Record<string, unknown>,
    };
  });

export const ConflictMetadataSchema = z.strictObject({
  schemaVersionStatus: z.enum(['observation.v2', 'other', 'missing']),
  eventType: observationEventType.or(z.enum(['unknown', 'missing'])),
  occurredAt: z.iso.datetime({ offset: true }).nullable(),
  publicationStatus: z.enum(['matches_authority', 'mismatch', 'invalid', 'missing']),
  payloadObject: z.boolean(),
});

export const ConflictCopySchema = z.discriminatedUnion('validation', [
  z.strictObject({
    validation: z.literal('valid'),
    canonicalChecksum: hash,
    event: ObservationV2Schema,
  }),
  z.strictObject({
    validation: z.literal('invalid'),
    canonicalChecksum: hash,
    metadata: ConflictMetadataSchema,
  }),
]);

export const ObservationConflictQueueMessageSchema = z.strictObject({
  kind: z.literal('observation_conflict.v1'),
  tenantId: observationUuid,
  eventId: observationUuid,
  authorizedPublicationId: observationUuid,
  firstReceivedAt: z.iso.datetime({ offset: true }),
  reasonCode: z.literal('event_id_conflict'),
  copies: z.array(ConflictCopySchema).min(2).max(25),
});

export const ObservationQueueEnvelopeSchema = z.union([
  ObservationQueueMessageSchema,
  ObservationConflictQueueMessageSchema,
]);

export const ObservationBatchV2Schema = z.strictObject({
  contract: z.literal('observation.v2'),
  events: z.array(z.unknown()).min(1).max(25),
});

export const ObservationReceiptReasonSchema = z.enum([
  'duplicate_same_payload',
  'duplicate_in_batch',
  'schema_invalid',
  'unknown_type',
  'too_old',
  'future_time',
  'publication_not_allowed',
  'event_id_conflict',
]);

const acceptedObservationReceipt = z.strictObject({
  event_id: observationUuid,
  status: z.literal('accepted'),
  reason_code: z.enum(['duplicate_same_payload', 'duplicate_in_batch']).nullable(),
  retryable: z.literal(false),
});

const retryObservationReceipt = z.strictObject({
  event_id: observationUuid,
  status: z.literal('retry'),
  reason_code: z.literal('duplicate_in_batch').nullable(),
  retryable: z.literal(true),
});

const rejectedObservationReceipt = z
  .strictObject({
    event_id: observationUuid.nullable(),
    status: z.literal('rejected'),
    reason_code: z.enum([
      'schema_invalid',
      'unknown_type',
      'too_old',
      'future_time',
      'publication_not_allowed',
      'event_id_conflict',
    ]),
    retryable: z.literal(false),
  })
  .superRefine((receipt, ctx) => {
    if (
      receipt.event_id === null &&
      !['schema_invalid', 'unknown_type'].includes(receipt.reason_code)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['event_id'],
        message: 'Identified rejection requires event_id',
      });
    }
  });

export const ObservationReceiptSchema = z.union([
  acceptedObservationReceipt,
  retryObservationReceipt,
  rejectedObservationReceipt,
]);

export const ObservationReceiptBatchSchema = z.strictObject({
  contract: z.literal('observation-receipt.v1'),
  request_id: observationUuid,
  receipts: z.array(ObservationReceiptSchema).min(1).max(25),
});

// Aliases for consumer compatibility
export const ObservationV2QueueEnvelopeSchema = ObservationQueueMessageSchema;
export const ObservationConflictV1QueueEnvelopeSchema = ObservationConflictQueueMessageSchema;

export type ObservationType = z.infer<typeof ObservationTypeSchema>;
export type ObservationV2 = z.infer<typeof ObservationV2Schema>;
export type ConflictMetadata = z.infer<typeof ConflictMetadataSchema>;
export type ConflictCopy = z.infer<typeof ConflictCopySchema>;
export type ObservationQueueMessage = z.infer<typeof ObservationQueueMessageSchema>;
export type ObservationConflictQueueMessage = z.infer<typeof ObservationConflictQueueMessageSchema>;
export type ObservationV2QueueEnvelope = ObservationQueueMessage;
export type ObservationConflictV1QueueEnvelope = ObservationConflictQueueMessage;
export type ObservationQueueEnvelope = z.infer<typeof ObservationQueueEnvelopeSchema>;
export type ObservationBatchV2 = z.infer<typeof ObservationBatchV2Schema>;
export type ObservationReceipt = z.infer<typeof ObservationReceiptSchema>;
export type ObservationReceiptBatch = z.infer<typeof ObservationReceiptBatchSchema>;

/**
 * Reconstructs a complete canonical observation from an observation.v2 queue envelope,
 * preserving normalized values (e.g. lowercase UUIDs, trimmed strings) produced by shared schema validation.
 */
export function toCanonicalObservation(message: {
  schemaVersion: 'observation.v2';
  eventId: string;
  sessionId: string;
  producerId: string;
  localSequence: number;
  occurredAt: string;
  authorizedPublicationId: string;
  type: ObservationV2['type'];
  payload: Record<string, unknown>;
}): ObservationV2 {
  const candidate = {
    schema_version: message.schemaVersion,
    event_id: message.eventId,
    session_id: message.sessionId,
    producer_id: message.producerId,
    local_sequence: message.localSequence,
    occurred_at: message.occurredAt,
    publication_revision_id: message.authorizedPublicationId,
    type: message.type,
    payload: message.payload,
  };
  const parsed = ObservationV2Schema.safeParse(candidate);
  if (parsed.success) {
    return parsed.data;
  }
  return candidate as ObservationV2;
}

/**
 * Deterministic JSON canonicalization matching the producer implementation in PR #40.
 * Safely handles undefined object properties (omitted), undefined array elements (null),
 * numbers (-0 normalized to 0, rejects non-finite), and circular references.
 */
export function canonicalJson(value: unknown): string {
  const output: string[] = [];
  const stack: ({ value: unknown } | { text: string; exitSeen?: object })[] = [{ value }];
  const seen = new WeakSet<object>();
  let nodes = 0;

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    if ('exitSeen' in current && current.exitSeen) {
      seen.delete(current.exitSeen);
    }
    if ('text' in current) {
      output.push(current.text);
      continue;
    }
    nodes += 1;
    if (nodes > 65_536) throw new Error('Observation payload is too complex.');
    const entry = current.value;
    if (entry === null || typeof entry !== 'object') {
      if (typeof entry === 'number') {
        if (!Number.isFinite(entry)) throw new Error('Non-finite numbers cannot be canonicalized');
        if (Object.is(entry, -0)) {
          output.push('0');
          continue;
        }
      }
      const encoded = JSON.stringify(entry);
      if (encoded === undefined) throw new Error('Observation payload is not JSON-compatible.');
      output.push(encoded);
      continue;
    }
    if (seen.has(entry)) {
      throw new Error('Circular reference detected');
    }
    seen.add(entry);

    if (Array.isArray(entry)) {
      output.push('[');
      stack.push({ text: ']', exitSeen: entry });
      for (let index = entry.length - 1; index >= 0; index -= 1) {
        if (index < entry.length - 1) stack.push({ text: ',' });
        const val = entry[index];
        stack.push({
          value:
            val === undefined || typeof val === 'function' || typeof val === 'symbol' ? null : val,
        });
      }
      continue;
    }
    const fields = Object.entries(entry as Record<string, unknown>)
      .filter(
        ([_, val]) => val !== undefined && typeof val !== 'function' && typeof val !== 'symbol',
      )
      .sort(([left], [right]) => left.localeCompare(right));
    output.push('{');
    stack.push({ text: '}', exitSeen: entry });
    for (let index = fields.length - 1; index >= 0; index -= 1) {
      const field = fields[index];
      if (!field) continue;
      if (index < fields.length - 1) stack.push({ text: ',' });
      stack.push({ value: field[1] });
      stack.push({ text: ':' });
      stack.push({ text: JSON.stringify(field[0]) });
    }
  }
  return output.join('');
}

/**
 * Computes deterministic SHA-256 hex digest using Web Crypto API.
 */
export async function sha256(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest(
    'SHA-256',
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  );
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type PublicMenuIntegrityErrorCode =
  | 'content_hash_mismatch'
  | 'invalid_utf8'
  | 'invalid_json'
  | 'invalid_bundle';

export class PublicMenuIntegrityError extends Error {
  readonly code: PublicMenuIntegrityErrorCode;

  constructor(code: PublicMenuIntegrityErrorCode, message: string) {
    super(message);
    this.name = 'PublicMenuIntegrityError';
    this.code = code;
  }
}

/**
 * Verifies fetched public menu bundle bytes against the published `contentHash`, then decodes and
 * validates them. The hash covers the exact bytes the producer stored (UTF-8 canonical JSON, no
 * trailing newline); consumers must hash before parsing and never re-serialize.
 */
export async function verifyPublicMenuContentBytes(
  bytes: Uint8Array,
  expectedContentHash: string,
): Promise<PublicMenuContentBundle> {
  if ((await sha256(bytes)) !== expectedContentHash) {
    throw new PublicMenuIntegrityError(
      'content_hash_mismatch',
      'Bundle bytes do not match the published content hash',
    );
  }
  let text: string;
  try {
    // ignoreBOM keeps a BOM in the text so it fails JSON.parse instead of being silently dropped.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new PublicMenuIntegrityError('invalid_utf8', 'Bundle bytes are not valid UTF-8');
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new PublicMenuIntegrityError('invalid_json', 'Bundle bytes are not valid JSON');
  }
  const parsed = PublicMenuContentBundleSchema.safeParse(value);
  if (!parsed.success) {
    throw new PublicMenuIntegrityError('invalid_bundle', 'Bundle does not match the v1 schema');
  }
  return parsed.data;
}

/**
 * Microsecond constants for observation ingest time window.
 */
export const TWENTY_FOUR_HOURS_MICROS = 24n * 60n * 60n * 1000n * 1000n; // 86_400_000_000n µs
export const FIVE_MINUTES_MICROS = 5n * 60n * 1000n * 1000n; // 300_000_000n µs

/**
 * Parses an ISO-8601 timestamp with optional timezone offset and fractional seconds
 * into exact integer microseconds (BigInt) since the Unix epoch (1970-01-01T00:00:00.000000Z).
 * Correctly preserves fractional seconds up to microsecond precision, matching
 * PostgreSQL's timestamptz microsecond representation.
 */
export function parseIsoToMicroseconds(isoString: string): bigint {
  const trimmed = isoString.trim();
  const match =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:(Z)|([+-])(\d{2}):?(\d{2}))?$/i.exec(
      trimmed,
    );
  if (
    !match ||
    match[1] === undefined ||
    match[2] === undefined ||
    match[3] === undefined ||
    match[4] === undefined ||
    match[5] === undefined ||
    match[6] === undefined
  ) {
    const fallbackMs = Date.parse(trimmed);
    if (Number.isNaN(fallbackMs)) {
      throw new Error(`Invalid ISO timestamp: ${isoString}`);
    }
    return BigInt(fallbackMs) * 1000n;
  }

  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10) - 1;
  const day = parseInt(match[3], 10);
  const hour = parseInt(match[4], 10);
  const min = parseInt(match[5], 10);
  const sec = parseInt(match[6], 10);
  const fractionStr = match[7] ?? '';
  const tzSign = match[9];
  const tzHourStr = match[10];
  const tzMinStr = match[11];

  let utcMs = Date.UTC(year, month, day, hour, min, sec);

  if (tzSign && tzHourStr && tzMinStr) {
    const offsetMinutes = parseInt(tzHourStr, 10) * 60 + parseInt(tzMinStr, 10);
    if (tzSign === '+') {
      utcMs -= offsetMinutes * 60 * 1000;
    } else {
      utcMs += offsetMinutes * 60 * 1000;
    }
  }

  let totalMicros = BigInt(utcMs) * 1000n;

  if (fractionStr.length > 0) {
    if (fractionStr.length <= 6) {
      totalMicros += BigInt(fractionStr.padEnd(6, '0'));
    } else {
      // PostgreSQL timestamptz parses fractional seconds to microsecond precision
      // using round-to-nearest, ties-to-even (banker's rounding).
      let micros = BigInt(fractionStr.slice(0, 6));
      const seventhChar = fractionStr[6];
      if (seventhChar !== undefined) {
        if (seventhChar > '5') {
          micros += 1n;
        } else if (seventhChar === '5') {
          // Check if there are any non-zero digits after the 7th character (e.g. .00000051)
          const hasNonZeroAfter = fractionStr
            .slice(7)
            .split('')
            .some((c) => c !== '0');
          if (hasNonZeroAfter) {
            micros += 1n;
          } else {
            // Exact tie (.5 µs): round to nearest EVEN microsecond
            if (micros % 2n !== 0n) {
              micros += 1n;
            }
          }
        }
      }
      totalMicros += micros;
    }
  }

  return totalMicros;
}

/**
 * Classifies an observation's time window per ADR 0015 & PR #32:
 * Lower bound: first_received_at - 24 hours (inclusive)
 * Upper bound: first_received_at + 5 minutes (inclusive)
 *
 * Distinguishes boundary cases with microsecond precision to remain
 * 100% consistent with PostgreSQL's timestamptz CHECK constraint.
 */
export function classifyObservationTimeWindow(
  occurredAtIso: string,
  firstReceivedAtIso: string,
): { disposition: 'accepted' | 'rejected'; reasonCode?: 'too_old' | 'future_time' } {
  const occurredMicros = parseIsoToMicroseconds(occurredAtIso);
  const receivedMicros = parseIsoToMicroseconds(firstReceivedAtIso);
  const diffMicros = occurredMicros - receivedMicros;

  if (diffMicros < -TWENTY_FOUR_HOURS_MICROS) {
    return { disposition: 'rejected', reasonCode: 'too_old' };
  }
  if (diffMicros > FIVE_MINUTES_MICROS) {
    return { disposition: 'rejected', reasonCode: 'future_time' };
  }
  return { disposition: 'accepted' };
}

// ============================================================================
// S3-VIS-01 / VIS-02: Menu Extraction & Structured Draft Ingestion Contracts
// ============================================================================

export const ExtractionSourceSpanSchema = z
  .strictObject({
    segment_id: z.string().min(1),
    start: z.number().int().min(0),
    end: z.number().int().positive(),
  })
  .superRefine((span, ctx) => {
    if (span.start >= span.end) {
      ctx.addIssue({
        code: 'custom',
        path: ['end'],
        message: 'end must be strictly greater than start',
      });
    }
  });

export const ExtractionBoxCoordinatesSchema = z.strictObject({
  left: z
    .number()
    .min(0)
    .refine(
      (n) => typeof n === 'number' && Number.isFinite(n),
      'left must be a finite non-negative number',
    ),
  top: z
    .number()
    .min(0)
    .refine(
      (n) => typeof n === 'number' && Number.isFinite(n),
      'top must be a finite non-negative number',
    ),
  width: z
    .number()
    .positive()
    .refine(
      (n) => typeof n === 'number' && Number.isFinite(n),
      'width must be a finite positive number',
    ),
  height: z
    .number()
    .positive()
    .refine(
      (n) => typeof n === 'number' && Number.isFinite(n),
      'height must be a finite positive number',
    ),
});

export const ExtractionBoxEvidenceSchema = z.strictObject({
  page_number: z.number().int().min(1),
  box: ExtractionBoxCoordinatesSchema,
  text: z
    .string()
    .refine(
      (val) => val.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(val),
      'text must be a nonblank literal without control characters',
    ),
  saved_region_index: z.number().int().min(0),
});

export const ExtractionDraftEvidenceSchema = z.strictObject({
  draft_id: z.string().min(1),
  draft_index: z.number().int().min(0),
  spans: z.array(ExtractionSourceSpanSchema).min(1),
  box_evidence: z.array(ExtractionBoxEvidenceSchema).optional(),
});

export const ExtractionDishDraftSchema = z.strictObject({
  draft_id: z.string().min(1).optional(),
  candidate_id: z.string().min(1).optional(),
  draft_index: z.number().int().min(0).optional(),
  name: z
    .string()
    .trim()
    .min(1)
    .refine((val) => Array.from(val).length <= 160, 'name must be at most 160 code points'),
  description: z
    .string()
    .trim()
    .min(1)
    .refine((val) => Array.from(val).length <= 4000, 'description must be at most 4000 code points')
    .nullable()
    .default(null),
  category: z.string().trim().min(1).nullable().default(null),
  subcategory: z.string().trim().min(1).nullable().optional(),
  category_page_number: z.number().int().min(1).nullable().optional(),
  price_text: z
    .string()
    .trim()
    .min(1)
    .refine((val) => Array.from(val).length <= 160, 'price_text must be at most 160 code points')
    .nullable()
    .optional(),
  price_amount: z
    .union([
      z.string().regex(/^\d{1,3}(?:,\d{3})*(?:\.\d+)?$|^\d+(\.\d+)?$/),
      z
        .number()
        .nonnegative()
        .transform((n) => n.toString()),
    ])
    .nullable()
    .default(null),
  price_currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable()
    .default(null),
  ingredients: z.array(z.string().trim().min(1)).nullable().default(null),
  source_id: z.string().min(1),
  source_text: z.string().min(1),
  image_id: z.string().trim().min(1).nullable().default(null),
  review_warnings: z.array(z.string().trim().min(1)).default([]),
  status: z.literal('needs_review').default('needs_review'),
});

export const ExtractionSourceRecordSchema = z.strictObject({
  source_id: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  kind: z.enum(['pdf', 'image', 'website', 'text']),
  location: z.string().min(1),
  retrieved_at: z.iso.datetime({ offset: true }),
  size_bytes: z.number().int().min(1).max(12_000_000),
  snapshot_base64: z.string().min(1),
});

export const ExtractionSourceSegmentSchema = z.strictObject({
  segment_id: z.string().min(1),
  page_number: z.number().int().min(1).nullable().default(null),
  method: z.enum(['text', 'html', 'pdf_native', 'ocr_space_engine3']),
  status: z.enum(['ready', 'skipped', 'failed']).default('ready'),
  text: z.string().default(''),
  native_text: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
  warnings: z.array(z.string()).default([]),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

export const ExtractionCaptureCandidateSchema = z.strictObject({
  asset_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  filename: z.string().min(1),
  restaurant_id: z.string().min(1),
  captured_at: z.iso.datetime({ offset: true }).nullable().default(null),
  uploaded_at: z.iso.datetime({ offset: true }),
  capture_evidence: z.string().min(1),
  rights_confirmed: z.literal(true),
  origin: z.literal('restaurant_capture'),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  review_status: z.literal('needs_review').default('needs_review'),
  warnings: z.array(z.string()).default([]),
});

export const ExtractionCaptureRequestSchema = z.strictObject({
  draft_id: z.string().min(1),
  dish_name: z.string().min(1),
  status: z.enum(['capture_missing', 'needs_review']).default('capture_missing'),
  candidates: z.array(ExtractionCaptureCandidateSchema).default([]),
});

export const MenuExtractionResultSchema = z.strictObject({
  schema_version: z.union([z.literal(1), z.literal(2)]),
  pipeline_version: z.union([z.literal('2'), z.literal('3')]),
  status: z.enum(['complete', 'incomplete', 'failed']),
  source: ExtractionSourceRecordSchema.nullable().default(null),
  started_at: z.iso.datetime({ offset: true }),
  finished_at: z.iso.datetime({ offset: true }).nullable().default(null),
  extraction_mode: z.enum(['local', 'layout', 'ai']).default('layout'),
  extraction_model: z.string().nullable().default(null),
  ocr_engine: z.literal(3).default(3),
  library_versions: z.record(z.string(), z.string()).default({}),
  configuration: z.record(z.string(), z.unknown()).default({}),
  segments: z.array(ExtractionSourceSegmentSchema).default([]),
  drafts: z.array(ExtractionDishDraftSchema).default([]),
  evidence: z.array(ExtractionDraftEvidenceSchema).default([]),
  capture_requests: z.array(ExtractionCaptureRequestSchema).default([]),
  warnings: z.array(z.string()).default([]),
  errors: z.array(z.string()).default([]),
});

export const StructuredDishDraftSchema = z.strictObject({
  draft_id: z.string().min(1),
  candidate_id: z.string().min(1).nullable().optional(),
  draft_index: z.number().int().min(0),
  name: z
    .string()
    .trim()
    .min(1)
    .refine((val) => Array.from(val).length <= 160, 'name must be at most 160 code points'),
  description: z
    .string()
    .trim()
    .min(1)
    .refine((val) => Array.from(val).length <= 4000, 'description must be at most 4000 code points')
    .nullable(),
  category: z.string().trim().min(1).nullable(),
  subcategory: z.string().trim().min(1).nullable().optional(),
  category_page_number: z.number().int().min(1).nullable().optional(),
  price_text: z
    .string()
    .trim()
    .min(1)
    .refine((val) => Array.from(val).length <= 160, 'price_text must be at most 160 code points')
    .nullable()
    .optional(),
  price_amount: z
    .string()
    .regex(/^\d+(\.\d+)?$/)
    .nullable(),
  price_currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  ingredients: z.array(z.string().trim().min(1)).nullable(),
  source_id: z.string().min(1),
  source_text: z.string().min(1),
  image_id: z.string().trim().min(1).nullable(),
  code_point_spans: z.array(ExtractionSourceSpanSchema).min(1),
  utf16_spans: z.array(ExtractionSourceSpanSchema).min(1),
  box_evidence: z.array(ExtractionBoxEvidenceSchema).optional(),
  review_warnings: z.array(z.string()),
  status: z.literal('needs_review'),
});

export type ExtractionSourceSpan = z.infer<typeof ExtractionSourceSpanSchema>;
export type ExtractionBoxCoordinates = z.infer<typeof ExtractionBoxCoordinatesSchema>;
export type ExtractionBoxEvidence = z.infer<typeof ExtractionBoxEvidenceSchema>;
export type ExtractionDraftEvidence = z.infer<typeof ExtractionDraftEvidenceSchema>;
export type ExtractionDishDraft = z.infer<typeof ExtractionDishDraftSchema>;
export type ExtractionSourceRecord = z.infer<typeof ExtractionSourceRecordSchema>;
export type ExtractionSourceSegment = z.infer<typeof ExtractionSourceSegmentSchema>;
export type ExtractionCaptureCandidate = z.infer<typeof ExtractionCaptureCandidateSchema>;
export type ExtractionCaptureRequest = z.infer<typeof ExtractionCaptureRequestSchema>;
export type MenuExtractionResult = z.infer<typeof MenuExtractionResultSchema>;
export type StructuredDishDraft = z.infer<typeof StructuredDishDraftSchema>;

export const SubmitMenuIngestionRequestSchema = z.strictObject({
  sourceType: z.enum(['url', 'pdf', 'photo', 'text']),
  sourceUrl: z.string().url().optional(),
  sourceHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  sourceStorageKey: z.string().min(1).optional(),
  idempotencyKey: z.string().min(1),
});
export type SubmitMenuIngestionRequest = z.infer<typeof SubmitMenuIngestionRequestSchema>;

export const ApproveDishDraftRequestSchema = z.strictObject({
  commandId: uuid,
  expectedVersion: z.number().int().nonnegative().default(0),
  expectedDraftVersion: z.number().int().positive().optional(),
  expectedReviewVersion: z.number().int().nonnegative().optional(),
  extractionId: postgresText.trim().min(1).max(128).optional(),
  confirmed: z.literal(true).optional(),
});
export type ApproveDishDraftRequest = z.infer<typeof ApproveDishDraftRequestSchema>;

export const MenuIngestionQueueMessageSchema = z.strictObject({
  version: z.literal(1),
  tenantId: uuid,
  jobId: uuid,
  queuedAt: z.string().datetime(),
});
export type MenuIngestionQueueMessage = z.infer<typeof MenuIngestionQueueMessageSchema>;

export * from './dish-assistance';
export * from './ingredient-artwork';
export {
  type IngredientAssessment,
  IngredientAssessmentSchema,
  IngredientReviewHandoffSchema,
  ingredientAssessmentForReview,
} from './ingredient-intelligence.js';
export {
  type AcceptPilotOrderAgreementRequest,
  AcceptPilotOrderAgreementRequestSchema,
  type AcceptPilotOrderAgreementResponse,
  AcceptPilotOrderAgreementResponseSchema,
  ALL_ALLOWED_CSV_HEADERS,
  BASE_REQUIRED_CSV_HEADERS,
  CANONICAL_REVISION_HEADERS,
  type ClassifyTimestampOptions,
  type CsvParseResult,
  classifyOrderTimestampWindow,
  computeOrderLineChecksum,
  DEFAULT_HISTORICAL_IMPORT_WINDOW_DAYS,
  DEFAULT_RAW_CSV_RETENTION_DAYS,
  type DeleteOrderDataRequest,
  DeleteOrderDataRequestSchema,
  type DeleteOrderDataResponse,
  DeleteOrderDataResponseSchema,
  ISO_EXPLICIT_TIMEZONE_PATTERN,
  MAX_ORDER_OUTCOME_FILE_BYTES,
  MAX_ORDER_OUTCOME_ROWS,
  NINETY_DAYS_MICROS,
  OPTIONAL_CSV_HEADERS,
  OPTIONAL_PRICING_HEADERS,
  type OrderDataDeletionReason,
  OrderDataDeletionReasonSchema,
  type OrderDataDeletionStatus,
  OrderDataDeletionStatusSchema,
  type OrderOutcomeImportResponse,
  OrderOutcomeImportResponseSchema,
  type OrderOutcomeLine,
  OrderOutcomeLineSchema,
  type OrderOutcomeQuarantineReason,
  OrderOutcomeQuarantineReasonSchema,
  type OrderOutcomeType,
  OrderOutcomeTypeSchema,
  OrderTokenIdentifierSchema,
  type ParsedCsvRow,
  PILOT_ORDER_AGREEMENT_VERSION,
  PILOT_ORDER_OUTCOME_SCHEMA_VERSION,
  POS_ITEM_HEADERS,
  parseOrderOutcomeCsv,
  REQUIRED_CSV_HEADERS,
  type SanitizedRowDiagnostic,
  SanitizedRowDiagnosticSchema,
  type SubmitOrderDeletionResponse,
  SubmitOrderDeletionResponseSchema,
  type VerifyOrderDeletionRequest,
  VerifyOrderDeletionRequestSchema,
  type VerifyOrderDeletionResponse,
  VerifyOrderDeletionResponseSchema,
} from './order-outcome';
export * from './restaurant-profile';
