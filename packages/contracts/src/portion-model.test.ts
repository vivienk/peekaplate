import { describe, expect, it } from 'vitest';
import { PrivatePortionModelV1Schema, PublicPortionModelV1Schema } from './portion-model';

const venue = '11111111-1111-4111-8111-111111111111';
const dish = '22222222-2222-4222-8222-222222222222';
const revision = '33333333-3333-4333-8333-333333333333';
const photo = '44444444-4444-4444-8444-444444444444';
const approval = '55555555-5555-4555-8555-555555555555';
const sourceHash = 'a'.repeat(64);
const modelHash = 'b'.repeat(64);
const privateCandidate = {
  schema_version: 1,
  venue_id: venue,
  dish_id: dish,
  dish_revision_id: revision,
  source_photo_id: photo,
  source_photo_sha256: sourceHash,
  provider: 'tripo',
  storage_key: `portion-models-private/${venue}/${revision}/${modelHash}/model.glb`,
  sha256: modelHash,
  size_bytes: 1024,
  mime_type: 'model/gltf-binary',
  validation_status: 'needs_review',
  geometry_is_estimated: true,
};
const publicModel = {
  schema_version: 1,
  dish_id: dish,
  dish_revision_id: revision,
  source_photo_sha256: sourceHash,
  owner_approval_id: approval,
  provider: 'tripo',
  url: `https://assets.example.com/portions/${dish}/${revision}/model.glb`,
  sha256: modelHash,
  size_bytes: 1024,
  mime_type: 'model/gltf-binary',
  geometry_is_estimated: true,
};
const privateValid = (candidate: unknown) =>
  PrivatePortionModelV1Schema.safeParse(candidate).success;
const publicValid = (candidate: unknown) => PublicPortionModelV1Schema.safeParse(candidate).success;

describe('PortionModel v1 trust boundary', () => {
  it('accepts only a revision-bound private candidate', () => {
    expect(privateValid(privateCandidate)).toBe(true);
    expect(privateValid({ ...privateCandidate, dish_revision_id: undefined })).toBe(false);
    expect(privateValid({ ...privateCandidate, source_photo_sha256: 'bad' })).toBe(false);
    expect(privateValid({ ...privateCandidate, storage_key: 'menu-assets/public.glb' })).toBe(
      false,
    );
    expect(privateValid({ ...privateCandidate, generation_input: 'approved_angle' })).toBe(false);
    expect(
      privateValid({
        ...privateCandidate,
        generation_input: 'approved_angle',
        source_angle_sha256: 'c'.repeat(64),
      }),
    ).toBe(true);
  });
  it('requires explicit review evidence for public model metadata', () => {
    expect(publicValid(publicModel)).toBe(true);
    expect(publicValid({ ...publicModel, owner_approval_id: undefined })).toBe(false);
    expect(publicValid({ ...publicModel, geometry_is_estimated: false })).toBe(false);
    expect(publicValid({ ...publicModel, generation_input: 'approved_angle' })).toBe(false);
    expect(
      publicValid({
        ...publicModel,
        generation_input: 'approved_angle',
        source_angle_sha256: 'c'.repeat(64),
      }),
    ).toBe(true);
    expect(publicValid({ ...publicModel, validation_status: 'needs_review' })).toBe(false);
  });
  it('rejects insecure or oversized public models', () => {
    for (const url of [
      'http://assets.example.com/model.glb',
      'https://user:pass@assets.example.com/model.glb',
      'https://assets.example.com/model.glb#fragment',
    ]) {
      expect(publicValid({ ...publicModel, url })).toBe(false);
    }
    expect(publicValid({ ...publicModel, size_bytes: 20_000_001 })).toBe(false);
    expect(publicValid({ ...publicModel, mime_type: 'text/html' })).toBe(false);
  });
});
