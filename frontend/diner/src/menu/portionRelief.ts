import type { PublicPortion } from '@peekaplate/contracts';
import { PlaneGeometry } from 'three';

/** A textured depth surface, with no invented side/back textures or measured scale. */
export function reliefGeometry(
  width: number,
  height: number,
  relief?: PublicPortion['layers'][number]['relief'],
): PlaneGeometry {
  if (!relief) return new PlaneGeometry(width, height);
  const geometry = new PlaneGeometry(width, height, relief.grid_size - 1, relief.grid_size - 1);
  const vertices = geometry.getAttribute('position');
  for (let index = 0; index < vertices.count; index++) {
    // Modest relief, limited-view approximation: no claim of recovered full 3D.
    vertices.setZ(index, (relief.samples[index]! / 255 - 0.5) * width * 0.24);
  }
  vertices.needsUpdate = true;
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}
