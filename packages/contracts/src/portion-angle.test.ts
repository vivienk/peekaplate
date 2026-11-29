import { describe, expect, it } from 'vitest';
import { PublicAngledPortionV1Schema } from './portion-angle';

const approved = {
  schema_version: 1,
  dish_id: '22222222-2222-4222-8222-222222222222',
  dish_revision_id: '33333333-3333-4333-8333-333333333333',
  source_photo_sha256: 'a'.repeat(64),
  owner_approval_id: '55555555-5555-4555-8555-555555555555',
  url: 'https://assets.example.com/portions/approved-angle.webp',
  sha256: 'b'.repeat(64),
  size_bytes: 35000,
  mime_type: 'image/webp',
  width: 480,
  height: 360,
  angle: 'three_quarter',
  geometry_is_estimated: true,
};
const valid = (value: unknown) => PublicAngledPortionV1Schema.safeParse(value).success;

describe('approved angled portion metadata', () => {
  it('requires owner approval and original photo provenance', () => {
    expect(valid(approved)).toBe(true);
    expect(valid({ ...approved, owner_approval_id: undefined })).toBe(false);
    expect(valid({ ...approved, source_photo_sha256: 'invalid' })).toBe(false);
    expect(valid({ ...approved, dish_revision_id: undefined })).toBe(false);
  });
  it('rejects untrusted images, invented precision and oversized data', () => {
    expect(valid({ ...approved, url: 'http://assets.example.com/angle.webp' })).toBe(false);
    expect(valid({ ...approved, mime_type: 'image/svg+xml' })).toBe(false);
    expect(valid({ ...approved, size_bytes: 4000001 })).toBe(false);
    expect(valid({ ...approved, geometry_is_estimated: false })).toBe(false);
    expect(valid({ ...approved, angle: 'true_photograph' })).toBe(false);
  });
});
