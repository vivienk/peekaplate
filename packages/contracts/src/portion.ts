import { z } from 'zod';

// Private processing diagnostics only. Never expose provider text or credentials.
export const PortionFailureReasonSchema = z.enum([
  'angle_normalization_unavailable',
  'automatic_cutout_unavailable',
  'invalid_mask',
  'composition_subject_clipped',
  'cutout_requires_visible_subject_and_transparent_background',
  'depth_estimation_unavailable',
  'delivery_budget_exceeded',
  'processing_failed',
  // Angle gateway answers that owners must see distinctly.
  'angle_budget_exhausted',
  'angle_retry_limit',
  'angle_attempt_unavailable',
  // API-side hard failures, persisted so a reopened editor still shows them.
  'processor_busy',
  'processing_timeout',
  'processing_interrupted',
  'service_unavailable',
]);
export type PortionFailureReason = z.infer<typeof PortionFailureReasonSchema>;
export function parsePortionFailureReason(value: unknown): PortionFailureReason {
  return PortionFailureReasonSchema.safeParse(value).data ?? 'processing_failed';
}

// Number of people served; never a physical scale multiplier.
export const ServingCountSchema = z.number().int().min(1).max(100);

// Screen 9 serving size means people served. Units, fractions and ranges need
// owner clarification; they never become a count or a physical scale multiplier.
export function parseServingCountInput(value: string | null | undefined): number | undefined {
  if (typeof value !== 'string' || !/^[1-9]\d{0,2}$/.test(value.trim())) return undefined;
  const count = Number(value.trim());
  return count <= 100 ? count : undefined;
}

export const PlateCalibrationSchema = z
  .strictObject({
    shape: z.enum(['round', 'rectangular']),
    width_mm: z.number().int().min(30).max(1000),
    depth_mm: z.number().int().min(30).max(1000),
    source_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    source_width_px: z.number().int().positive().max(24_000_000),
    source_height_px: z.number().int().positive().max(24_000_000),
    boundary: z.strictObject({
      x: z.number().min(0).max(0.95),
      y: z.number().min(0).max(0.95),
      width: z.number().min(0.05).max(1),
      height: z.number().min(0.05).max(1),
    }),
    confirmed: z.literal(true),
  })
  .superRefine((value, ctx) => {
    if (
      value.boundary.x + value.boundary.width > 1 ||
      value.boundary.y + value.boundary.height > 1 ||
      value.source_width_px * value.source_height_px > 24_000_000 ||
      (value.shape === 'round' && value.width_mm !== value.depth_mm)
    ) {
      ctx.addIssue({ code: 'custom', message: 'Invalid plate shape, dimensions or boundary' });
    }
  });
export type PlateCalibration = z.infer<typeof PlateCalibrationSchema>;

// The review UI and explicit approval resolve the same legacy value. A stored
// null is an intentional unknown; an older calibrated "28" may have meant cm.
export function resolveServingCount(
  count: number | null | undefined,
  legacySize: string | null | undefined,
  calibration?: PlateCalibration | null,
): number | null | undefined {
  if (count !== undefined) {
    if (count === null) return null;
    return Number.isInteger(count) && count >= 1 && count <= 100 ? count : undefined;
  }
  return calibration ? undefined : parseServingCountInput(legacySize);
}

export type PlateDimensions = Pick<PlateCalibration, 'shape' | 'width_mm' | 'depth_mm'>;

// A separate optional plate-size input uses cm. Text is never measurement evidence by itself:
// actual-size placement also requires the confirmed boundary on the exact photo.
export function parsePlateDimensions(
  value: string | null | undefined,
): PlateDimensions | undefined {
  if (typeof value !== 'string' || value.length > 160) return undefined;
  const match = /^(\d{1,3}(?:\.\d)?)\s*(?:cm)?(?:\s*[x×]\s*(\d{1,3}(?:\.\d)?)\s*(?:cm)?)?$/i.exec(
    value.trim(),
  );
  if (!match) return undefined;
  const width = Math.round(Number(match[1]) * 10);
  const depth = match[2] === undefined ? width : Math.round(Number(match[2]) * 10);
  if (width < 30 || width > 1000 || depth < 30 || depth > 1000) return undefined;
  return {
    shape: match[2] === undefined ? 'round' : 'rectangular',
    width_mm: width,
    depth_mm: depth,
  };
}

// Public, reviewed T1 layers only. Processing manifests (needs_review) are not this contract.
// Inclusion in the approved immutable menu is the publication boundary, not a browser flag.
export const PublicPortionSchema = z
  .strictObject({
    schema_version: z.literal(1),
    dish_id: z.uuid(),
    dish_revision_id: z.uuid(),
    width: z.number().int().positive().max(2048),
    height: z.number().int().positive().max(2048),
    composition: z
      .strictObject({
        schema_version: z.literal(1),
        source_sha256: z.string().regex(/^[a-f0-9]{64}$/),
        reference_sha256: z.string().regex(/^[a-f0-9]{64}$/),
        reference_photo_id: z.uuid().optional(),
        normalization: z.enum(['manual', 'generated', 'original']),
        geometry_is_estimated: z.literal(true),
      })
      .optional(),
    motion: z
      .strictObject({
        max_yaw_degrees: z.number().min(0).max(3),
        max_pitch_degrees: z.number().min(0).max(3),
      })
      .optional(),
    physical_size: z
      .strictObject({
        serving_count: ServingCountSchema.optional(),
        plate: PlateCalibrationSchema,
        foreground_sha256: z.string().regex(/^[a-f0-9]{64}$/),
        source: z.literal('owner'),
        validation_status: z.literal('pending'),
      })
      .optional(),
    layers: z
      .array(
        z.strictObject({
          url: z
            .url()
            .max(2048)
            .refine((value) => {
              try {
                const url = new URL(value);
                return url.protocol === 'https:' && !url.username && !url.password;
              } catch {
                return false;
              }
            }),
          sha256: z.string().regex(/^[a-f0-9]{64}$/),
          size_bytes: z.number().int().positive().max(180_000),
          depth: z.number().min(0).max(1),
          // A bounded, reviewed relative-depth surface, row-major from top left.
          // It is signed with the manifest and never represents measured geometry.
          relief: z
            .strictObject({
              model: z.literal('depth-anything-v2-small'),
              model_sha256: z.literal(
                'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c',
              ),
              grid_size: z.literal(33),
              samples: z.array(z.number().int().min(0).max(255)).length(1089),
            })
            .optional(),
        }),
      )
      .min(2)
      .max(6),
  })
  .superRefine((value, ctx) => {
    const measured = value.physical_size;
    if (value.layers.some((layer) => layer.relief && (!value.composition || layer.depth === 0))) {
      ctx.addIssue({ code: 'custom', message: 'Estimated relief requires a composed foreground' });
    }
    if (
      value.composition &&
      (measured ||
        (value.composition.normalization === 'manual') !==
          Boolean(value.composition.reference_photo_id) ||
        (value.composition.normalization === 'original' &&
          value.composition.source_sha256 !== value.composition.reference_sha256) ||
        (value.composition.normalization === 'generated' &&
          value.composition.source_sha256 === value.composition.reference_sha256))
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Estimated composition requires matching reference provenance and cannot carry original-photo calibration',
      });
    }
    if (
      measured &&
      (value.layers.filter((layer) => layer.depth > 0).length !== 1 ||
        value.layers.find((layer) => layer.depth > 0)?.sha256 !== measured.foreground_sha256 ||
        Math.abs(
          value.width * measured.plate.source_height_px -
            value.height * measured.plate.source_width_px,
        ) >
          measured.plate.source_width_px + measured.plate.source_height_px)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Calibration must match the rendered foreground and source aspect ratio',
      });
    }
    if (
      new TextEncoder().encode(JSON.stringify(value)).byteLength > 20_000 ||
      value.layers.filter((layer) => layer.depth === 0).length !== 1 ||
      !value.layers.some((layer) => layer.depth > 0) ||
      value.layers.reduce((sum, layer) => sum + layer.size_bytes, 0) > 180_000
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'T1 requires one background, foreground and bounded assets',
      });
    }
  });

export type PublicPortion = z.infer<typeof PublicPortionSchema>;

/** Stable private storage names; preserve historical two-layer exports. */
export function portionLayerName(portion: PublicPortion, index: number): string {
  const layer = portion.layers[index];
  if (!layer) throw new Error('Invalid portion layer index');
  if (layer.depth === 0) return 'background.svg';
  return portion.layers.length === 2 ? 'dish.webp' : `layer-${index}.webp`;
}
