import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  matchesReviewedVisuals,
  prepareReviewedVisuals,
  verifyHostedReviewedVisuals,
} from './approved-visuals';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sha = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');

// Minimal image header only for trust-boundary metadata tests; no visual fidelity claim.
const angle = new Uint8Array(64);
angle.set([137, 80, 78, 71, 13, 10, 26, 10]);
const triangle = Buffer.alloc(36);
triangle.writeFloatLE(1, 12);
triangle.writeFloatLE(1, 28);
const json = {
  asset: { version: '2.0' },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
};
const jsonBytes = Buffer.from(
  JSON.stringify(json).padEnd(Math.ceil(JSON.stringify(json).length / 4) * 4, ' '),
);
const glbHeader = Buffer.alloc(20);
glbHeader.write('glTF', 0);
glbHeader.writeUInt32LE(2, 4);
glbHeader.writeUInt32LE(20 + jsonBytes.length + 8 + triangle.length, 8);
glbHeader.writeUInt32LE(jsonBytes.length, 12);
glbHeader.writeUInt32LE(0x4e4f534a, 16);
const binHeader = Buffer.alloc(8);
binHeader.writeUInt32LE(triangle.length, 0);
binHeader.writeUInt32LE(0x004e4942, 4);
const glb = new Uint8Array(Buffer.concat([glbHeader, jsonBytes, binHeader, triangle]));
const originalHash = 'a'.repeat(64);
const evidence = {
  venueId: id(1),
  dishId: id(2),
  dishRevisionId: id(3),
  photoId: id(4),
  photoSha256: originalHash,
  assetBaseUrl: 'https://assets.example.test',
  approval: {
    approvalId: id(5),
    approvedBy: id(6),
    approvedAt: '2026-11-29T00:00:00Z',
    photoId: id(4),
    sourcePhotoSha256: originalHash,
    angleSha256: sha(angle),
    modelSha256: sha(glb),
  },
};
const input = {
  angle: { bytes: angle, mimeType: 'image/png' as const, width: 64, height: 64 },
  model: {
    bytes: glb,
    provider: 'tripo' as const,
    generationInput: 'approved_angle' as const,
    sourceAngleSha256: sha(angle),
  },
};

function hosted(visuals: ReturnType<typeof prepareReviewedVisuals>) {
  return (async (url: string | URL | Request) => {
    const file = visuals.files.find((f) => f.url === String(url));
    return new Response(file?.bytes ?? new Uint8Array(), {
      status: file ? 200 : 404,
      headers: { 'content-type': file?.kind === 'angle' ? 'image/png' : 'model/gltf-binary' },
    });
  }) as typeof fetch;
}

describe('reviewed 2.5D and GLB publication boundary', () => {
  it('requires hosted exact bytes before producer can use a reviewed visual', async () => {
    const prepared = prepareReviewedVisuals(input, evidence);
    expect(prepared.files).toHaveLength(2);
    expect(prepared.angle?.owner_approval_id).toBe(evidence.approval.approvalId);
    expect(prepared.model?.source_angle_sha256).toBe(sha(angle));
    expect(matchesReviewedVisuals(prepared, evidence.venueId, evidence.photoId, originalHash)).toBe(
      false,
    );
    await verifyHostedReviewedVisuals(prepared, hosted(prepared));
    expect(matchesReviewedVisuals(prepared, evidence.venueId, evidence.photoId, originalHash)).toBe(
      true,
    );
    expect(
      matchesReviewedVisuals({ ...prepared }, evidence.venueId, evidence.photoId, originalHash),
    ).toBe(false);
    expect(
      matchesReviewedVisuals(prepared, evidence.venueId, evidence.photoId, 'b'.repeat(64)),
    ).toBe(false);
    if (prepared.angle) prepared.angle.sha256 = 'c'.repeat(64);
    expect(matchesReviewedVisuals(prepared, evidence.venueId, evidence.photoId, originalHash)).toBe(
      false,
    );
  });

  it('prevents public admission when hosted bytes mismatch approval', async () => {
    const prepared = prepareReviewedVisuals(input, evidence);
    await expect(
      verifyHostedReviewedVisuals(prepared, async () => new Response(new Uint8Array(angle.length))),
    ).rejects.toThrow('Hosted visual bytes differ from owner approval');
    expect(matchesReviewedVisuals(prepared, evidence.venueId, evidence.photoId, originalHash)).toBe(
      false,
    );
  });

  it('cancels an oversized hosted response as soon as the approved size is exceeded', async () => {
    const prepared = prepareReviewedVisuals({ angle: input.angle }, evidence);
    const cancel = vi.fn();
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(angle.length + 1));
          controller.enqueue(new Uint8Array(1));
          controller.close();
        },
        cancel,
      }),
    );
    await expect(
      verifyHostedReviewedVisuals(prepared, (async () => response) as typeof fetch),
    ).rejects.toThrow('Hosted visual bytes differ from owner approval');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('rejects unreviewed, stale, mismatched or invalid source inputs', () => {
    const invalidApprovals = [
      { ...evidence.approval, approvalId: 'not-uuid' },
      { ...evidence.approval, photoId: id(99) },
      { ...evidence.approval, sourcePhotoSha256: 'b'.repeat(64) },
      { ...evidence.approval, modelSha256: 'b'.repeat(64) },
    ];
    for (const approval of invalidApprovals) {
      expect(() => prepareReviewedVisuals(input, { ...evidence, approval })).toThrow();
    }
    const badInputs = [
      { ...input, model: { ...input.model, sourceAngleSha256: 'f'.repeat(64) } },
      { ...input, angle: { ...input.angle, bytes: new Uint8Array([1, 2, 3]) } },
      { ...input, model: { ...input.model, bytes: new Uint8Array([1, 2, 3]) } },
    ];
    for (const candidate of badInputs) {
      expect(() => prepareReviewedVisuals(candidate, evidence)).toThrow();
    }
  });

  it('accepts angle-only output without requiring any GLB', async () => {
    const prepared = prepareReviewedVisuals({ angle: input.angle }, evidence);
    expect(prepared.model).toBeUndefined();
    await verifyHostedReviewedVisuals(prepared, hosted(prepared));
    expect(matchesReviewedVisuals(prepared, evidence.venueId, evidence.photoId, originalHash)).toBe(
      true,
    );
  });
});

it('binds model publication to the approved composition and flattened reference', () => {
  const sourcePortionSha256 = 'b'.repeat(64);
  const sourceReferenceSha256 = 'c'.repeat(64);
  const model = {
    bytes: glb,
    provider: 'tripo' as const,
    generationInput: 'approved_composition' as const,
    sourcePortionSha256,
    sourceReferenceSha256,
  };
  expect(() => prepareReviewedVisuals({ model }, evidence)).toThrow('approved composition');
  const prepared = prepareReviewedVisuals(
    { model },
    {
      ...evidence,
      approval: {
        ...evidence.approval,
        portionSha256: sourcePortionSha256,
        referenceSha256: sourceReferenceSha256,
      },
    },
  );
  expect(prepared.model).toMatchObject({
    generation_input: 'approved_composition',
    source_portion_sha256: sourcePortionSha256,
    source_reference_sha256: sourceReferenceSha256,
  });
});
