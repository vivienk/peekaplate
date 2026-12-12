import { PublicPortionSchema } from '@peekaplate/contracts';
import { describe, expect, it } from 'vitest';
import { toMenu } from './adapter';
import { demoBundle, FIXTURE_PUBLICATION_REVISION_ID } from './fixtures';

const dish = demoBundle.categories[0]?.dishes[0];
if (!dish?.complete) throw new Error('Expected complete fixture');
const portion = {
  schema_version: 1 as const,
  dish_id: dish.dish_id,
  dish_revision_id: dish.dish_revision_id,
  width: 64,
  height: 64,
  layers: [0, 1].map((depth) => ({
    url: `https://assets.example.test/${depth}.png`,
    sha256: 'a'.repeat(64),
    size_bytes: 100,
    depth,
  })),
};

function adapt(value: unknown) {
  const bundle = structuredClone(demoBundle);
  Object.assign(bundle.categories[0]?.dishes[0] ?? {}, { portion: value });
  const result = toMenu(bundle, 'fixture', FIXTURE_PUBLICATION_REVISION_ID);
  if (result.status !== 'ready') throw new Error('Menu not ready');
  const resultDish = result.menu.categories[0]?.dishes[0];
  if (resultDish?.kind !== 'complete') throw new Error('Dish not complete');
  return resultDish;
}

describe('portion handoff', () => {
  it('copies only a valid asset for the selected dish revision', () => {
    const result = adapt(portion);
    expect(result.portion).toEqual(portion);
    expect(result.portion).not.toBe(portion);
    expect(
      adapt({ ...portion, dish_id: '00000000-0000-4000-8000-000000000099' }).portion,
    ).toBeUndefined();
    expect(
      adapt({ ...portion, dish_revision_id: '00000000-0000-4000-8000-000000000099' }).portion,
    ).toBeUndefined();
  });
  it.each([
    undefined,
    null,
    {},
    { ...portion, review: { status: 'needs_review' } },
    { ...portion, layers: [portion.layers[0]] },
    { ...portion, layers: portion.layers.map((layer) => ({ ...layer, depth: 0 })) },
    { ...portion, layers: portion.layers.map((layer) => ({ ...layer, size_bytes: 180_000 })) },
    {
      ...portion,
      layers: portion.layers.map((layer) => ({ ...layer, url: 'javascript:alert(1)' })),
    },
  ])('keeps the dish usable without malformed/missing assets: %j', (input) => {
    const result = adapt(input);
    expect(result.portion).toBeUndefined();
    expect(result.images).toEqual(dish.images);
  });
  it('rejects credentials, nonfinite depth and oversized textures', () => {
    expect(PublicPortionSchema.safeParse({ ...portion, width: 9999 }).success).toBe(false);
    for (const patch of [{ depth: NaN }, { url: 'https://user:pass@example.test/a.png' }]) {
      expect(
        PublicPortionSchema.safeParse({
          ...portion,
          layers: portion.layers.map((layer) => ({ ...layer, ...patch })),
        }).success,
      ).toBe(false);
    }
  });
});

it('bounds serialized manifest bytes as well as character counts', () => {
  const layers = Array.from({ length: 6 }, (_, depth) => ({
    url: `https://example.test/${'é'.repeat(1800)}`,
    sha256: 'a'.repeat(64),
    size_bytes: 100,
    depth: depth / 5,
  }));
  expect(PublicPortionSchema.safeParse({ ...portion, layers }).success).toBe(false);
  expect(
    PublicPortionSchema.safeParse({
      ...portion,
      layers: layers.map((layer) => ({ ...layer, url: 'invalid' })),
    }).success,
  ).toBe(false);
});

it('retains PR25 bounded motion limits and rejects unsafe rotations', () => {
  const motion = { max_yaw_degrees: 2, max_pitch_degrees: 0 };
  expect(adapt({ ...portion, motion }).portion?.motion).toEqual(motion);
  expect(
    adapt({ ...portion, motion: { ...motion, max_yaw_degrees: 3.1 } }).portion,
  ).toBeUndefined();
  expect(
    adapt({ ...portion, motion: { ...motion, max_pitch_degrees: -1 } }).portion,
  ).toBeUndefined();
});

it('accepts an approved angle without requiring legacy 2.5D layers', () => {
  const source = structuredClone(demoBundle);
  const sourceDish = source.categories[0]?.dishes[0];
  if (!sourceDish?.complete) throw new Error('Expected complete fixture');
  const angle = {
    schema_version: 1 as const,
    dish_id: dish.dish_id,
    dish_revision_id: dish.dish_revision_id,
    source_photo_sha256: 'a'.repeat(64),
    owner_approval_id: '55555555-5555-4555-8555-555555555555',
    url: 'https://assets.example.test/approved-angle.webp',
    sha256: 'b'.repeat(64),
    size_bytes: 4096,
    mime_type: 'image/webp' as const,
    width: 1093,
    height: 506,
    angle: 'three_quarter' as const,
    geometry_is_estimated: true as const,
  };
  Object.assign(sourceDish, { portion: undefined, portion_angle: angle });
  const result = toMenu(source, 'fixture', FIXTURE_PUBLICATION_REVISION_ID);
  if (result.status !== 'ready') throw new Error('Fixture unavailable');
  const displayed = result.menu.categories[0]?.dishes[0];
  if (displayed?.kind !== 'complete') throw new Error('Dish incomplete');
  expect(displayed.portion).toBeUndefined();
  expect(displayed.angledPortion).toEqual(angle);
  const wrong = structuredClone(source);
  Object.assign(wrong.categories[0]?.dishes[0] ?? {}, {
    portion_angle: { ...angle, dish_revision_id: '99999999-9999-4999-8999-999999999999' },
  });
  const invalid = toMenu(wrong, 'fixture', FIXTURE_PUBLICATION_REVISION_ID);
  if (invalid.status !== 'ready') throw new Error('Fixture unavailable');
  const invalidDish = invalid.menu.categories[0]?.dishes[0];
  expect(invalidDish?.kind === 'complete' ? invalidDish.angledPortion : null).toBeUndefined();
});

it('accepts an approved GLB without requiring legacy cutout or angled view', () => {
  const source = structuredClone(demoBundle);
  const glb = {
    schema_version: 1 as const,
    dish_id: dish.dish_id,
    dish_revision_id: dish.dish_revision_id,
    source_photo_sha256: 'a'.repeat(64),
    owner_approval_id: '55555555-5555-4555-8555-555555555555',
    provider: 'tripo' as const,
    url: 'https://assets.example.test/approved-model.glb',
    sha256: 'b'.repeat(64),
    size_bytes: 120000,
    mime_type: 'model/gltf-binary' as const,
    geometry_is_estimated: true as const,
  };
  Object.assign(source.categories[0]?.dishes[0] ?? {}, {
    portion: undefined,
    portion_angle: undefined,
    portion_model: glb,
  });
  const result = toMenu(source, 'fixture', FIXTURE_PUBLICATION_REVISION_ID);
  if (result.status !== 'ready') throw new Error('Fixture unavailable');
  const displayed = result.menu.categories[0]?.dishes[0];
  if (displayed?.kind !== 'complete') throw new Error('Dish incomplete');
  expect(displayed.portion).toBeUndefined();
  expect(displayed.angledPortion).toBeUndefined();
  expect(displayed.portionModel).toEqual(glb);
});
