import { createHash } from 'node:crypto';
import {
  canonicalJson,
  type PlateCalibration,
  PlateCalibrationSchema,
  type PublicPortion,
  PublicPortionSchema,
} from '@peekaplate/contracts';

import { portionLayerName } from '@peekaplate/contracts/portion';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type PreparedPortionFile = {
  relativePath: string;
  url: string;
  sha256: string;
  sizeBytes: number;
  bytes: Uint8Array;
};

export type PreparedApprovedPortion = {
  portion: PublicPortion;
  files: PreparedPortionFile[];
};

const reviewedOwnerPortions = new WeakMap<
  PreparedApprovedPortion,
  { photoId: string; sourceHash: string; portion: string }
>();

/** Only this validator's exact output can authorize an owner-photo portion in the producer. */
export function matchesApprovedOwnerPortion(
  prepared: PreparedApprovedPortion | undefined,
  photoId: string,
  sourceHash: string,
  portion: PublicPortion,
): boolean {
  const reviewed = prepared && reviewedOwnerPortions.get(prepared);
  return Boolean(
    reviewed &&
      reviewed.photoId === photoId &&
      reviewed.sourceHash === sourceHash &&
      reviewed.portion === canonicalJson(portion),
  );
}

type ExportLayer = { name: string; sha256: string; size_bytes: number; base64: string };
type ApprovedExport = {
  portion: unknown;
  layers: ExportLayer[];
  approval: {
    schema_version: number;
    status: string;
    source_sha256: string;
    portion_sha256: string;
    approved_by: string;
    approved_at: string;
  };
  venueId: string;
  dishId: string;
  dishRevisionId: string;
  publicationEligible: boolean;
};

/**
 * Import exact approved Screen 9 preview bytes into a prepared public bundle.
 * The authenticated owner export MUST correspond to the database's current
 * approved dish revision. This helper never grants publication authority.
 */
export function prepareApprovedPortion(
  input: unknown,
  expected: {
    venueId: string;
    dishId: string;
    dishRevisionId: string;
    draftId: string;
    photoId: string;
    assetBaseUrl: string;
    sourceHash?: string;
    /** Independently approved facts, never measurements supplied by the cutout processor. */
    portionCalibration?: PlateCalibration | null;
    servingCount?: number | null;
    /** Dimensions read from the exact hash-verified source bytes, after EXIF orientation. */
    sourceDimensions?: { width: number; height: number };
    layerUrl?: (hash: string) => string;
  },
): PreparedApprovedPortion {
  if (!input || typeof input !== 'object') throw new Error('Invalid approved portion export');
  const exportData = input as ApprovedExport;
  if (
    exportData.publicationEligible !== false ||
    exportData.venueId !== expected.venueId ||
    exportData.dishId !== expected.dishId ||
    exportData.dishRevisionId !== expected.dishRevisionId ||
    !Array.isArray(exportData.layers) ||
    !exportData.approval
  ) {
    throw new Error('Approved export identity or publication boundary mismatch');
  }
  const portion = PublicPortionSchema.parse(exportData.portion);
  if (portion.physical_size) {
    throw new Error('Private cutout metadata cannot authorize physical dimensions');
  }
  if (portion.dish_id !== expected.draftId || portion.dish_revision_id !== expected.photoId) {
    throw new Error('Draft photo portion identity does not match the approved export');
  }
  const portionBytes = new TextEncoder().encode(JSON.stringify(portion));
  const approval = exportData.approval;
  if (
    approval.schema_version !== 1 ||
    approval.status !== 'approved' ||
    (expected.sourceHash !== undefined && approval.source_sha256 !== expected.sourceHash) ||
    !/^[a-f0-9]{64}$/.test(approval.source_sha256) ||
    sha(portionBytes) !== approval.portion_sha256 ||
    !uuid.test(approval.approved_by) ||
    !Number.isFinite(Date.parse(approval.approved_at))
  ) {
    throw new Error('Missing or invalid owner 2.5D approval evidence');
  }
  if (exportData.layers.length !== portion.layers.length) {
    throw new Error('S09 export must include every reviewed layer');
  }
  const plate = expected.portionCalibration
    ? PlateCalibrationSchema.parse(expected.portionCalibration)
    : undefined;
  if (
    plate &&
    (!expected.sourceHash ||
      plate.source_sha256 !== expected.sourceHash ||
      plate.source_width_px !== expected.sourceDimensions?.width ||
      plate.source_height_px !== expected.sourceDimensions?.height)
  ) {
    throw new Error('Physical dimensions do not match the approved source photo');
  }
  const files: PreparedPortionFile[] = [];
  const rewrittenLayers = [];
  for (const [index, layer] of portion.layers.entries()) {
    const name = portionLayerName(portion, index);
    const match = exportData.layers.find((item) => item.name === name);
    if (
      !match ||
      match.size_bytes !== layer.size_bytes ||
      match.sha256 !== layer.sha256 ||
      typeof match.base64 !== 'string' ||
      match.base64.length > 260_000 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(match.base64)
    ) {
      throw new Error('Invalid 2.5D layer export');
    }
    const bytes = new Uint8Array(Buffer.from(match.base64, 'base64'));
    if (bytes.byteLength !== layer.size_bytes || sha(bytes) !== layer.sha256) {
      throw new Error('2.5D public layer bytes do not match approved hashes');
    }
    const relativePath = `portions/${expected.dishId}/${expected.dishRevisionId}/${layer.sha256}/${name}`;
    const url = expected.layerUrl?.(layer.sha256) ?? `${expected.assetBaseUrl}/${relativePath}`;
    files.push({
      relativePath,
      url,
      sha256: layer.sha256,
      sizeBytes: layer.size_bytes,
      bytes,
    });
    rewrittenLayers.push({ ...layer, url });
  }
  const published = PublicPortionSchema.parse({
    ...portion,
    dish_id: expected.dishId,
    dish_revision_id: expected.dishRevisionId,
    ...(plate
      ? {
          physical_size: {
            plate,
            ...(expected.servingCount != null ? { serving_count: expected.servingCount } : {}),
            foreground_sha256: rewrittenLayers.find((layer) => layer.depth > 0)?.sha256,
            source: 'owner',
            validation_status: 'pending',
          },
        }
      : {}),
    layers: rewrittenLayers,
  });
  const prepared = { portion: published, files };
  reviewedOwnerPortions.set(prepared, {
    photoId: expected.photoId,
    sourceHash: approval.source_sha256,
    portion: canonicalJson(published),
  });
  return prepared;
}

/** Admission cannot proceed until public immutable hosting returns the exact reviewed bytes. */
export async function verifyHostedPortionFiles(
  files: readonly PreparedPortionFile[],
  doFetch: typeof fetch = fetch,
): Promise<void> {
  for (const file of files) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 10_000);
    try {
      const options = {
        method: 'GET',
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal: abort.signal,
      } as const;
      const response = await doFetch(file.url, options);
      if (!response.ok) throw new Error('Approved public portion asset not hosted');
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength !== file.sizeBytes || sha(bytes) !== file.sha256) {
        throw new Error('Hosted 2.5D asset digest differs from approved bytes');
      }
    } finally {
      clearTimeout(timer);
    }
  }
}
