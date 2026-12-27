import type { PublicPortion } from '@peekaplate/contracts';
import * as THREE from 'three';

const { PlaneGeometry } = THREE;

/** A textured depth surface, with no invented side/back textures or measured scale. */
export function reliefGeometry(
  width: number,
  height: number,
  relief?: PublicPortion['layers'][number]['relief'],
): THREE.PlaneGeometry {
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

export type PortionSurface = { portion: PublicPortion; layers: string[]; reviewToken: string };
export type DecodedPortionLayer = {
  image: HTMLImageElement;
  depth: number;
  relief?: PublicPortion['layers'][number]['relief'];
};

export function createPortionSurface(
  width: number,
  height: number,
  layers: readonly DecodedPortionLayer[],
) {
  const group = new THREE.Group();
  for (const layer of layers) {
    const texture = new THREE.Texture(layer.image);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    const mesh = new THREE.Mesh(
      reliefGeometry(width, height, layer.relief),
      new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    mesh.position.z = layer.depth * width * 0.01;
    mesh.renderOrder = layer.depth * 100;
    group.add(mesh);
  }
  return group;
}

export const LEGACY_DEFAULT_TILT_DEGREES = 3;
export const MAX_TILT_DEGREES = 5;

export function portionTiltCap(motion?: PublicPortion['motion']): number {
  const yaw = motion?.max_yaw_degrees;
  if (typeof yaw !== 'number' || !Number.isFinite(yaw)) return LEGACY_DEFAULT_TILT_DEGREES;
  return Math.max(0, Math.min(MAX_TILT_DEGREES, yaw));
}

/**
 * Returns a native `<input type="range">` step attribute that keeps `-maxTilt`, neutral `0`, and
 * `+maxTilt` on-grid. Because HTML range steps start from `min` (`-maxTilt`), a step must evenly
 * divide `maxTilt` or fall back to `'any'`.
 */
export function portionTiltStep(maxTilt: number): string {
  if (!Number.isFinite(maxTilt) || maxTilt <= 0) return '1';
  const serialized = String(maxTilt);
  if (/[eE]/.test(serialized)) return 'any';
  const [intPart, fracPart = ''] = serialized.split('.');
  if (fracPart.length > 2) return 'any';
  const scaled = Number(intPart) * 100 + Number(fracPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(scaled) || scaled <= 0) return 'any';
  for (const [candidate, scaledStep] of [
    ['0.25', 25],
    ['0.1', 10],
    ['0.05', 5],
    ['0.01', 1],
  ] as const) {
    if (scaled >= scaledStep && scaled % scaledStep === 0) {
      return candidate;
    }
  }
  return 'any';
}

/** Private owner review uses the same geometry/materials as diner placement. */
export async function mountSurfaceReview(
  host: HTMLElement,
  surface: PortionSurface,
  signal: AbortSignal,
  onReady: (ready: boolean) => void,
) {
  const images: DecodedPortionLayer[] = [];
  for (const [index, layer] of surface.portion.layers.entries()) {
    signal.throwIfAborted();
    const uri = surface.layers[index];
    const prefix = `data:${layer.depth === 0 ? 'image/svg+xml' : 'image/webp'};base64,`;
    if (!uri?.startsWith(prefix) || uri.length > 250000) throw new Error('Invalid review layer');
    const bytes = Uint8Array.from(atob(uri.slice(prefix.length)), (char) => char.charCodeAt(0));
    const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
    if (bytes.length !== layer.size_bytes || sha !== layer.sha256)
      throw new Error('Review layer integrity mismatch');
    const image = new Image();
    image.src = uri;
    await image.decode();
    if (
      image.naturalWidth !== surface.portion.width ||
      image.naturalHeight !== surface.portion.height
    )
      throw new Error('Review dimensions mismatch');
    images.push({ image, depth: layer.depth, relief: layer.relief });
  }
  signal.throwIfAborted();
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(320, 320, false);
  renderer.domElement.style.cssText = 'display:block;width:100%;height:auto;aspect-ratio:1';
  renderer.domElement.setAttribute('aria-label', 'Interactive estimated 2.5D surface');
  const scene = new THREE.Scene();
  const group = createPortionSurface(
    0.3,
    (0.3 * surface.portion.height) / surface.portion.width,
    images,
  );
  scene.add(group);
  const camera = createReviewCamera(0.3, (0.3 * surface.portion.height) / surface.portion.width);
  const maxYaw = portionTiltCap(surface.portion.motion);
  const label = document.createElement('label');
  label.textContent = 'Tilt preview ';
  const tilt = document.createElement('input');
  tilt.type = 'range';
  tilt.min = maxYaw === 0 ? '0' : String(-maxYaw);
  tilt.max = String(maxYaw);
  tilt.step = portionTiltStep(maxYaw);
  tilt.value = '0';
  tilt.setAttribute('aria-label', 'Tilt 2.5D review');
  label.append(tilt);
  host.append(renderer.domElement, label);
  let disposed = false;
  const draw = () => {
    if (!disposed) renderer.render(scene, camera);
  };
  tilt.addEventListener('input', () => {
    const clamped = Math.max(-maxYaw, Math.min(maxYaw, Number(tilt.value) || 0)) || 0;
    if (String(clamped) !== tilt.value) tilt.value = String(clamped);
    group.rotation.y = (clamped * Math.PI) / 180;
    draw();
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    onReady(false);
    signal.removeEventListener('abort', dispose);
    group.traverse((node) => {
      if (node instanceof THREE.Mesh) {
        node.geometry.dispose();
        const material = node.material as THREE.MeshBasicMaterial;
        material.map?.dispose();
        material.dispose();
      }
    });
    renderer.dispose();
    renderer.domElement.remove();
    label.remove();
  };
  renderer.domElement.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    dispose();
  });
  signal.addEventListener('abort', dispose, { once: true });
  if (signal.aborted) {
    dispose();
    signal.throwIfAborted();
  }
  try {
    draw();
    onReady(true);
  } catch (error) {
    dispose();
    throw error;
  }
  return dispose;
}

/** Fit all corners, including the nearest relief vertex, with review margin. */
export function reviewCameraDistance(width: number, height: number): number {
  return (
    (Math.max(width, height) / (2 * Math.tan(THREE.MathUtils.degToRad(20)))) * 1.1 + width * 0.13
  );
}

export function createReviewCamera(width: number, height: number): THREE.PerspectiveCamera {
  const distance = reviewCameraDistance(width, height);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.01, distance + Math.max(width, height));
  camera.position.z = distance;
  return camera;
}
