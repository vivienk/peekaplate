import { describe, expect, it } from 'vitest';
import { PublicPortionSchema } from './portion';

const relief = {
  model: 'depth-anything-v2-small',
  model_sha256: 'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c',
  grid_size: 33,
  samples: Array.from({ length: 1089 }, (_, i) => i % 256),
};
const portion = {
  schema_version: 1,
  dish_id: '11111111-1111-4111-8111-111111111111',
  dish_revision_id: '22222222-2222-4222-8222-222222222222',
  width: 512,
  height: 512,
  composition: {
    schema_version: 1,
    source_sha256: 'a'.repeat(64),
    reference_sha256: 'b'.repeat(64),
    normalization: 'generated',
    geometry_is_estimated: true,
  },
  layers: [
    {
      url: 'https://example.test/background.svg',
      sha256: 'c'.repeat(64),
      size_bytes: 300,
      depth: 0,
    },
    {
      url: 'https://example.test/dish.webp',
      sha256: 'd'.repeat(64),
      size_bytes: 45000,
      depth: 1,
      relief,
    },
  ],
};
describe('reviewed relative depth', () => {
  it('retains the bounded depth surface in the signed manifest', () => {
    expect(PublicPortionSchema.parse(portion).layers[1]?.relief).toEqual(relief);
  });
  it('rejects malformed, oversized, unprovenanced and background depth fields', () => {
    for (const invalid of [
      { ...relief, samples: [1] },
      { ...relief, samples: Array(1089).fill(256) },
      { ...relief, model_sha256: '0'.repeat(64) },
    ]) {
      expect(
        PublicPortionSchema.safeParse({
          ...portion,
          layers: [portion.layers[0], { ...portion.layers[1], relief: invalid }],
        }).success,
      ).toBe(false);
    }
    expect(PublicPortionSchema.safeParse({ ...portion, composition: undefined }).success).toBe(
      false,
    );
    expect(
      PublicPortionSchema.safeParse({
        ...portion,
        layers: [{ ...portion.layers[0], relief }, portion.layers[1]],
      }).success,
    ).toBe(false);
  });
});
