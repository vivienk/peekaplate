import type { PublicPortion } from '@peekaplate/contracts';
import { describe, expect, it } from 'vitest';
import { reliefGeometry } from './portionRelief';

describe('approved depth surface', () => {
  it('displaces internal vertices while retaining UVs and bounded geometry', () => {
    const relief: NonNullable<PublicPortion['layers'][number]['relief']> = {
      model: 'depth-anything-v2-small',
      model_sha256: 'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c',
      grid_size: 33,
      samples: Array.from({ length: 1089 }, (_, i) => (i === 544 ? 255 : 0)),
    };
    const geometry = reliefGeometry(0.3, 0.2, relief);
    const positions = geometry.getAttribute('position');
    expect(positions.count).toBe(1089);
    expect(positions.getZ(544)).toBeCloseTo(0.036);
    expect(positions.getZ(0)).toBeCloseTo(-0.036);
    expect(geometry.getAttribute('uv').getX(544)).toBe(0.5);
    expect(geometry.getAttribute('uv').getY(544)).toBe(0.5);
    expect(geometry.boundingBox!.max.z - geometry.boundingBox!.min.z).toBeCloseTo(0.072);
    geometry.dispose();
  });
  it('keeps legacy approved cutouts flat rather than inventing depth', () => {
    const geometry = reliefGeometry(0.3, 0.2);
    const positions = geometry.getAttribute('position');
    expect(positions.count).toBe(4);
    for (let i = 0; i < positions.count; i++) expect(positions.getZ(i)).toBe(0);
    geometry.dispose();
  });
});
