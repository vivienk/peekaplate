import { z } from 'zod';
import { PlateCalibrationSchema, ServingCountSchema } from './portion';

const text = z.string().refine((value) => !value.includes('\u0000'), 'NUL is not supported');
export const PublicMenuAllergenCodeSchema = z.enum([
  'milk',
  'egg',
  'fish',
  'crustacean shellfish',
  'nuts',
  'peanut',
  'wheat',
  'soy',
  'sesame',
]);
export const PublicMenuDietaryCodeSchema = z.enum(['vegan', 'vegetarian', 'gluten-free']);
export const OWNER_DISH_DIETARY_MAX = 2;
export const OwnerDishDietarySchema = z
  .array(PublicMenuDietaryCodeSchema)
  .max(OWNER_DISH_DIETARY_MAX)
  .refine((values) => new Set(values).size === values.length, 'Dietary values must be unique');

const items = <T extends z.ZodType>(item: T) =>
  z
    .strictObject({
      status: z.enum(['unknown', 'proposed', 'confirmed']),
      items: z
        .array(item)
        .max(80)
        .refine((values) => new Set(values).size === values.length),
    })
    .refine((value) => value.status !== 'unknown' || value.items.length === 0);

export const AlternatePhotoSelectionSchema = z.strictObject({
  photoId: z.uuid(),
  sourcePhotoId: z.uuid(),
});

export const OwnerDishFieldsSchema = z.strictObject({
  portionCalibration: PlateCalibrationSchema.nullable().optional(),
  servingCount: ServingCountSchema.nullable().optional(),
  name: text.trim().min(1).max(160).nullable().default(null),
  category: text.trim().min(1).max(160).nullable().default(null),
  description: text.trim().max(4000).nullable().default(null),
  servingSize: text.trim().min(1).max(160).nullable().optional(),
  priceAmount: z
    .string()
    .regex(/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/)
    .nullable()
    .default(null),
  priceCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable()
    .default(null),
  ingredients: items(text.trim().min(1).max(160)).default({ status: 'unknown', items: [] }),
  allergens: items(PublicMenuAllergenCodeSchema).default({ status: 'unknown', items: [] }),
  dietary: OwnerDishDietarySchema.optional(),
  photoId: z.uuid().nullable().default(null),
  alternatePhoto: AlternatePhotoSelectionSchema.nullable().optional(),
});
export type OwnerDishFields = z.infer<typeof OwnerDishFieldsSchema>;
export const SaveOwnerDishDraftSchema = z.strictObject({
  commandId: z.uuid(),
  expectedVersion: z.number().int().min(0).max(2_147_483_646),
  fields: OwnerDishFieldsSchema,
});
export type SaveOwnerDishDraft = z.infer<typeof SaveOwnerDishDraftSchema>;
export const SetDraftRemovalSchema = z.strictObject({
  commandId: z.uuid(),
  expectedDraftVersion: z.number().int().min(1).max(2_147_483_646),
  expectedRemovalVersion: z.number().int().min(0).max(2_147_483_646),
  removed: z.boolean(),
});
export type SetDraftRemoval = z.infer<typeof SetDraftRemovalSchema>;

// A reviewed revision can preserve unknowns; unknown/proposed values never become public facts.
export const ApprovedDishFactsSchema = z.strictObject({
  portionCalibration: PlateCalibrationSchema.nullable().optional(),
  servingSize: text.trim().min(1).max(160).nullable().optional(),
  servingCount: ServingCountSchema.nullable().optional(),
  category: text.trim().min(1).max(160).nullable(),
  priceAmount: z
    .string()
    .regex(/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/)
    .nullable(),
  priceCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  ingredients: z.array(text.trim().min(1).max(160)).max(100).nullable(),
  allergens: z.array(PublicMenuAllergenCodeSchema).max(9).nullable(),
  dietary: OwnerDishDietarySchema.optional(),
  photoId: z.uuid().nullable(),
  alternatePhoto: z
    .strictObject({ photoId: z.uuid(), sha256: z.string().regex(/^[a-f0-9]{64}$/) })
    .optional(),
});
export type ApprovedDishFacts = z.infer<typeof ApprovedDishFactsSchema>;

export const MenuUploadGroupScopeSchema = z.strictObject({ venueId: z.uuid(), groupId: z.uuid() });
export const DraftPhotoScopeSchema = z.strictObject({
  venueId: z.uuid(),
  draftId: z.uuid(),
  photoId: z.uuid(),
});
export const CreateMenuUploadGroupSchema = z
  .strictObject({
    idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
    files: z
      .array(
        z.strictObject({
          sourceType: z.enum(['pdf', 'photo']),
          sourceHash: z.string().regex(/^[0-9a-f]{64}$/),
        }),
      )
      .min(1)
      .max(5),
  })
  .refine(
    (value) => !value.files.some((file) => file.sourceType === 'pdf') || value.files.length === 1,
  );
export const MenuJobActionSchema = z.strictObject({ commandId: z.uuid() });
export const OpenMenuReviewSchema = MenuJobActionSchema.extend({
  recoverDraftId: z.uuid().optional(),
});
export const MenuUrlIntakeSchema = z.strictObject({
  url: z.url().max(2048),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
});

export const DishVerificationStatusSchema = z.enum(['not_verified', 'verified']);
export type DishVerificationStatus = z.infer<typeof DishVerificationStatusSchema>;

export const PhotoVerificationStatusSchema = z.enum(['not_verified', 'verified', 'rejected']);
export type PhotoVerificationStatus = z.infer<typeof PhotoVerificationStatusSchema>;

export const VerifyDishDraftSchema = z.strictObject({
  commandId: z.uuid(),
  expectedVersion: z.number().int().min(1).max(2_147_483_646),
  verified: z.boolean().default(true),
});
export type VerifyDishDraft = z.infer<typeof VerifyDishDraftSchema>;

export const ApproveDraftPhotoSchema = z.strictObject({
  commandId: z.uuid(),
});
export type ApproveDraftPhoto = z.infer<typeof ApproveDraftPhotoSchema>;

export const RejectDraftPhotoSchema = z.strictObject({
  commandId: z.uuid(),
});
export type RejectDraftPhoto = z.infer<typeof RejectDraftPhotoSchema>;
