import type { PublicPortion } from '@peekaplate/contracts';
import { reviewCameraDistance } from '@peekaplate/ui/portion-surface';
import { PerspectiveCamera, Vector3 } from 'three';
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

it.each([
  [0.3, 0.6],
  [0.6, 0.3],
  [0.3, 9.6],
])('fits the complete owner surface including relief: %j by %j', (width, height) => {
  const camera = new PerspectiveCamera(40, 1, 0.01, 100);
  camera.position.z = reviewCameraDistance(width, height);
  camera.updateMatrixWorld();
  for (const x of [-width / 2, width / 2])
    for (const y of [-height / 2, height / 2])
      for (const z of [-width * 0.12, width * 0.13]) {
        const point = new Vector3(x, y, z).project(camera);
        expect(Math.abs(point.x)).toBeLessThan(0.95);
        expect(Math.abs(point.y)).toBeLessThan(0.95);
        expect(point.z).toBeGreaterThan(-1);
        expect(point.z).toBeLessThan(1);
      }
});
