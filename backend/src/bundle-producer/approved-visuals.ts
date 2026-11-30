import { createHash } from 'node:crypto';
import {
  canonicalJson,
  type PublicAngledPortionV1,
  PublicAngledPortionV1Schema,
  type PublicPortionModelV1,
  PublicPortionModelV1Schema,
} from '@peekaplate/contracts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export type ReviewedVisualFile = {
  kind: 'angle' | 'model';
  relativePath: string;
  url: string;
  sha256: string;
  bytes: Uint8Array;
  sizeBytes: number;
};

export type PreparedReviewedVisuals = {
  angle?: PublicAngledPortionV1;
  model?: PublicPortionModelV1;
  files: ReviewedVisualFile[];
};

// This trusted record must be loaded from the authorized current dish/photo
// revision; provider/client-provided JSON cannot confer owner approval.
export type ApprovedVisualEvidence = {
  approvalId: string;
  approvedBy: string;
  approvedAt: string;
  photoId: string;
  sourcePhotoSha256: string;
  angleSha256?: string;
  modelSha256?: string;
  portionSha256?: string;
  referenceSha256?: string;
};

type VisualInput = {
  angle?: {
    bytes: Uint8Array;
    mimeType: 'image/png' | 'image/webp';
    width: number;
    height: number;
  };
  model?: {
    bytes: Uint8Array;
    provider: 'tripo' | 'meshy';
    generationInput: 'source_photo' | 'approved_angle' | 'approved_composition';
    sourcePortionSha256?: string;
    sourceReferenceSha256?: string;
    sourceAngleSha256?: string;
  };
};

type Expected = {
  venueId: string;
  dishId: string;
  dishRevisionId: string;
  photoId: string;
  photoSha256: string;
  assetBaseUrl: string;
  approval: ApprovedVisualEvidence;
};

const reviewed = new WeakMap<
  PreparedReviewedVisuals,
  {
    venueId: string;
    photoId: string;
    photoHash: string;
    angle: string | undefined;
    model: string | undefined;
    hostedFiles: ReadonlyArray<Readonly<Pick<ReviewedVisualFile, 'url' | 'sha256' | 'sizeBytes'>>>;
    verified: boolean;
  }
>();

function verifyImage(bytes: Uint8Array, mime: string): void {
  if (!bytes.length || bytes.length > 4_000_000) throw new Error('Invalid reviewed angle size');
  const png =
    bytes.length > 24 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71;
  const webp =
    bytes.length > 30 &&
    Buffer.from(bytes.subarray(0, 4)).toString() === 'RIFF' &&
    Buffer.from(bytes.subarray(8, 12)).toString() === 'WEBP';
  if ((mime === 'image/png' && !png) || (mime === 'image/webp' && !webp)) {
    throw new Error('Angle bytes do not match declared image format');
  }
}

function verifyGlb(bytes: Uint8Array): void {
  if (bytes.length < 28 || bytes.length > 20_000_000) throw new Error('Invalid 3D model size');
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    header.getUint32(0, true) !== 0x46546c67 ||
    header.getUint32(4, true) !== 2 ||
    header.getUint32(8, true) !== bytes.length ||
    header.getUint32(16, true) !== 0x4e4f534a
  ) {
    throw new Error('Invalid GLB header');
  }
  const jsonSize = header.getUint32(12, true);
  if (jsonSize < 2 || 20 + jsonSize > bytes.length) throw new Error('Invalid GLB JSON chunk');
  let document: unknown;
  try {
    document = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonSize)));
  } catch {
    throw new Error('Invalid GLB JSON');
  }
  if (!document || typeof document !== 'object') throw new Error('Invalid GLB document');
  const value = document as Record<string, unknown>;
  if (
    !Array.isArray(value.meshes) ||
    !value.meshes.length ||
    !Array.isArray(value.scenes) ||
    !value.scenes.length
  ) {
    throw new Error('3D model must contain renderable geometry');
  }
  const hasExternal = (node: unknown): boolean => {
    if (Array.isArray(node)) return node.some(hasExternal);
    if (!node || typeof node !== 'object') return false;
    const fields = node as Record<string, unknown>;
    return 'uri' in fields || 'url' in fields || Object.values(fields).some(hasExternal);
  };
  if (hasExternal(value)) throw new Error('External GLB resources are forbidden');
}

/**
 * Prepare byte-verified public metadata from one independently approved photo
 * revision. This does not mint authority from client metadata; the caller must
 * supply current authorization and approval from canonical database records.
 * The returned object is not publication-eligible until hosted bytes verify.
 */
export function prepareReviewedVisuals(
  input: VisualInput,
  expected: Expected,
): PreparedReviewedVisuals {
  const approval = expected.approval;
  if (
    !uuid.test(expected.venueId) ||
    !uuid.test(expected.dishId) ||
    !uuid.test(expected.dishRevisionId) ||
    !uuid.test(expected.photoId) ||
    !uuid.test(approval.approvalId) ||
    !uuid.test(approval.approvedBy) ||
    !Number.isFinite(Date.parse(approval.approvedAt)) ||
    approval.photoId !== expected.photoId ||
    approval.sourcePhotoSha256 !== expected.photoSha256 ||
    !/^[a-f0-9]{64}$/.test(expected.photoSha256) ||
    !expected.assetBaseUrl.startsWith('https://') ||
    (!input.angle && !input.model)
  ) {
    throw new Error('Missing current, independently approved visual evidence');
  }
  const files: ReviewedVisualFile[] = [];
  const makeFile = (kind: 'angle' | 'model', bytes: Uint8Array, extension: string) => {
    const hash = sha(bytes);
    const relativePath = `portion-visuals/${expected.venueId}/${expected.dishId}/${expected.dishRevisionId}/${hash}/${kind}.${extension}`;
    const file = {
      kind,
      relativePath,
      url: `${expected.assetBaseUrl}/${relativePath}`,
      sha256: hash,
      bytes: new Uint8Array(bytes),
      sizeBytes: bytes.length,
    };
    files.push(file);
    return file;
  };
  let angle: PublicAngledPortionV1 | undefined;
  if (input.angle) {
    verifyImage(input.angle.bytes, input.angle.mimeType);
    const hash = sha(input.angle.bytes);
    if (hash !== approval.angleSha256) throw new Error('Angle approval does not match exact bytes');
    const file = makeFile(
      'angle',
      input.angle.bytes,
      input.angle.mimeType === 'image/png' ? 'png' : 'webp',
    );
    angle = PublicAngledPortionV1Schema.parse({
      schema_version: 1,
      dish_id: expected.dishId,
      dish_revision_id: expected.dishRevisionId,
      source_photo_sha256: expected.photoSha256,
      owner_approval_id: approval.approvalId,
      url: file.url,
      sha256: file.sha256,
      size_bytes: file.sizeBytes,
      mime_type: input.angle.mimeType,
      width: input.angle.width,
      height: input.angle.height,
      angle: 'three_quarter',
      geometry_is_estimated: true,
    });
  }
  let model: PublicPortionModelV1 | undefined;
  if (input.model) {
    verifyGlb(input.model.bytes);
    const hash = sha(input.model.bytes);
    if (hash !== approval.modelSha256) throw new Error('Model approval does not match exact bytes');
    if (
      input.model.generationInput === 'approved_angle' &&
      (!angle || input.model.sourceAngleSha256 !== angle.sha256)
    ) {
      throw new Error('Generated GLB must match exact approved angled bytes');
    }
    if (
      input.model.generationInput === 'approved_composition' &&
      (!approval.portionSha256 ||
        !approval.referenceSha256 ||
        input.model.sourcePortionSha256 !== approval.portionSha256 ||
        input.model.sourceReferenceSha256 !== approval.referenceSha256)
    ) {
      throw new Error('Generated GLB must match the approved composition and flattened reference');
    }
    const file = makeFile('model', input.model.bytes, 'glb');
    model = PublicPortionModelV1Schema.parse({
      schema_version: 1,
      dish_id: expected.dishId,
      dish_revision_id: expected.dishRevisionId,
      source_photo_sha256: expected.photoSha256,
      ...(input.model.sourceAngleSha256
        ? { source_angle_sha256: input.model.sourceAngleSha256 }
        : {}),
      ...(input.model.sourcePortionSha256
        ? { source_portion_sha256: input.model.sourcePortionSha256 }
        : {}),
      ...(input.model.sourceReferenceSha256
        ? { source_reference_sha256: input.model.sourceReferenceSha256 }
        : {}),
      generation_input: input.model.generationInput,
      owner_approval_id: approval.approvalId,
      provider: input.model.provider,
      url: file.url,
      sha256: file.sha256,
      size_bytes: file.sizeBytes,
      mime_type: 'model/gltf-binary',
      geometry_is_estimated: true,
    });
  }
  const prepared: PreparedReviewedVisuals = {
    ...(angle ? { angle } : {}),
    ...(model ? { model } : {}),
    files,
  };
  reviewed.set(prepared, {
    venueId: expected.venueId,
    photoId: expected.photoId,
    photoHash: expected.photoSha256,
    angle: angle && canonicalJson(angle),
    model: model && canonicalJson(model),
    hostedFiles: files.map(({ url, sha256, sizeBytes }) => ({ url, sha256, sizeBytes })),
    verified: false,
  });
  return prepared;
}

/** Signed bundle producer checks this nonforgeable capability, including hosting verification. */
export function matchesReviewedVisuals(
  value: PreparedReviewedVisuals | undefined,
  venueId: string,
  photoId: string,
  photoHash: string,
): boolean {
  const evidence = value && reviewed.get(value);
  return Boolean(
    evidence?.verified &&
      evidence.venueId === venueId &&
      evidence.photoId === photoId &&
      evidence.photoHash === photoHash &&
      evidence.angle === (value?.angle && canonicalJson(value.angle)) &&
      evidence.model === (value?.model && canonicalJson(value.model)),
  );
}

/** Only for current, promoted photo rows with exact private storage verification. */
export function prepareProtectedCapturedAngle(
  venueId: string,
  primary: { photoId: string; sha256: string },
  capture: {
    dishId: string;
    dishRevisionId: string;
    photoId: string;
    sha256: string;
    url: string;
    sizeBytes: number;
    contentType: string;
    width: number;
    height: number;
  },
): PreparedReviewedVisuals {
  if (capture.photoId === primary.photoId || capture.sha256 === primary.sha256)
    throw new Error('The alternate capture must be a different photograph');
  const angle = PublicAngledPortionV1Schema.parse({
    schema_version: 1,
    dish_id: capture.dishId,
    dish_revision_id: capture.dishRevisionId,
    source_photo_sha256: primary.sha256,
    owner_approval_id: capture.photoId,
    captured_photo_id: capture.photoId,
    source_photo_id: primary.photoId,
    url: capture.url,
    sha256: capture.sha256,
    size_bytes: capture.sizeBytes,
    mime_type: capture.contentType,
    width: capture.width,
    height: capture.height,
    angle: 'three_quarter',
    geometry_is_estimated: false,
  });
  const prepared = { angle, files: [] };
  reviewed.set(prepared, {
    venueId,
    photoId: primary.photoId,
    photoHash: primary.sha256,
    angle: canonicalJson(angle),
    model: undefined,
    hostedFiles: [],
    verified: true,
  });
  return prepared;
}

export async function verifyHostedReviewedVisuals(
  value: PreparedReviewedVisuals,
  doFetch: typeof fetch = fetch,
): Promise<void> {
  const evidence = reviewed.get(value);
  if (!evidence) throw new Error('Visuals not prepared through trusted approval');
  evidence.verified = false;
  for (const file of evidence.hostedFiles) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await doFetch(file.url, {
        method: 'GET',
        signal: controller.signal,
        redirect: 'error',
      });
      if (!response.ok || !response.body) throw new Error('Reviewed visual is not hosted');
      const reader = response.body.getReader();
      const digest = createHash('sha256');
      let size = 0;
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.length;
          if (size > file.sizeBytes) {
            void reader.cancel().catch(() => {});
            throw new Error('Hosted visual bytes differ from owner approval');
          }
          digest.update(chunk.value);
        }
      } finally {
        reader.releaseLock();
      }
      if (size !== file.sizeBytes || digest.digest('hex') !== file.sha256) {
        throw new Error('Hosted visual bytes differ from owner approval');
      }
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  }
  evidence.verified = true;
}
