import { z } from 'zod';

// A generated GLB is estimated geometry, not a calibrated or measured dish.
// This schema validates metadata only. It NEVER grants publication authority.
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const modelKey = z
  .string()
  .regex(/^portion-models-private\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[a-f0-9]{64}\/model\.glb$/);
const httpsModelUrl = z
  .url()
  .max(2048)
  .refine((raw) => {
    try {
      const url = new URL(raw);
      return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
    } catch {
      return false;
    }
  }, '3D model URLs must use HTTPS without credentials or fragments');

export const PrivatePortionModelV1Schema = z
  .strictObject({
    schema_version: z.literal(1),
    venue_id: z.uuid(),
    dish_id: z.uuid(),
    dish_revision_id: z.uuid(),
    source_photo_id: z.uuid(),
    source_photo_sha256: sha256,
    source_angle_sha256: sha256.optional(),
    source_portion_sha256: sha256.optional(),
    source_reference_sha256: sha256.optional(),
    generation_input: z.enum(['source_photo', 'approved_angle', 'approved_composition']).optional(),
    provider: z.enum(['tripo', 'meshy']),
    storage_key: modelKey,
    sha256,
    size_bytes: z.number().int().positive().max(20_000_000),
    mime_type: z.literal('model/gltf-binary'),
    validation_status: z.enum(['needs_review', 'validated', 'rejected']),
    geometry_is_estimated: z.literal(true),
  })
  .superRefine((value, ctx) => {
    if (
      value.generation_input === 'approved_composition' &&
      (!value.source_portion_sha256 || !value.source_reference_sha256)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Composition generation requires approved manifest and flattened reference hashes',
      });
    if (value.generation_input === 'approved_angle' && !value.source_angle_sha256)
      ctx.addIssue({
        code: 'custom',
        path: ['source_angle_sha256'],
        message: 'Models based on an angled image require that approved source hash',
      });
  });

export type PrivatePortionModelV1 = z.infer<typeof PrivatePortionModelV1Schema>;

// Publication-facing metadata is intentionally separate from private model
// candidates. Server-side authorization, source photo approval, dish revision
// binding, GLB parsing, hosted byte re-verification and explicit owner approval
// MUST happen before constructing this value.
export const PublicPortionModelV1Schema = z
  .strictObject({
    schema_version: z.literal(1),
    dish_id: z.uuid(),
    dish_revision_id: z.uuid(),
    source_photo_sha256: sha256,
    source_angle_sha256: sha256.optional(),
    source_portion_sha256: sha256.optional(),
    source_reference_sha256: sha256.optional(),
    generation_input: z.enum(['source_photo', 'approved_angle', 'approved_composition']).optional(),
    owner_approval_id: z.uuid(),
    provider: z.enum(['tripo', 'meshy']),
    url: httpsModelUrl,
    sha256,
    size_bytes: z.number().int().positive().max(20_000_000),
    mime_type: z.literal('model/gltf-binary'),
    geometry_is_estimated: z.literal(true),
  })
  .superRefine((value, ctx) => {
    if (
      value.generation_input === 'approved_composition' &&
      (!value.source_portion_sha256 || !value.source_reference_sha256)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Composition generation requires approved manifest and flattened reference hashes',
      });
    if (value.generation_input === 'approved_angle' && !value.source_angle_sha256) {
      ctx.addIssue({
        code: 'custom',
        path: ['source_angle_sha256'],
        message: 'Angled-image generation requires approved source image hash',
      });
    }
  });

export type PublicPortionModelV1 = z.infer<typeof PublicPortionModelV1Schema>;
