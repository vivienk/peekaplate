import { z } from 'zod';

// Generated from a reviewed dish photograph; its invented camera perspective is
// an approximation, not photographic evidence or an owner-approved source fact.
// This public metadata must ONLY be produced by privileged publication.
const angleFields = {
  schema_version: z.literal(1),
  dish_id: z.uuid(),
  dish_revision_id: z.uuid(),
  source_photo_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  owner_approval_id: z.uuid(),
  url: z
    .url()
    .max(2048)
    .refine((value) => {
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
      } catch {
        return false;
      }
    }, 'Only public HTTPS image URLs are permitted'),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size_bytes: z.number().int().positive().max(4_000_000),
  width: z.number().int().positive().max(2048),
  height: z.number().int().positive().max(2048),
  angle: z.literal('three_quarter'),
};

export const PublicAngledPortionV1Schema = z.discriminatedUnion('geometry_is_estimated', [
  z.strictObject({
    ...angleFields,
    mime_type: z.enum(['image/webp', 'image/png']),
    geometry_is_estimated: z.literal(true),
  }),
  z.strictObject({
    ...angleFields,
    mime_type: z.enum(['image/jpeg', 'image/png']),
    geometry_is_estimated: z.literal(false),
    captured_photo_id: z.uuid(),
    source_photo_id: z.uuid(),
  }),
]);

export type PublicAngledPortionV1 = z.infer<typeof PublicAngledPortionV1Schema>;
