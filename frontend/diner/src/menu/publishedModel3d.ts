import type { PublicPortionModelV1 } from '@peekaplate/contracts';

// Loaded only for a published GLB with an exact revision and owner approval.
// The source image/2.5D is left mounted as a safe fallback.
export async function mountPublished3d(
  stage: HTMLElement,
  model: PublicPortionModelV1,
  signal: AbortSignal,
  onUnavailable: () => void,
): Promise<() => void> {
  const THREE = await import('three');
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
  signal.throwIfAborted();

  const bytes = await readPublishedModel(model, signal);
  const gltf = await new GLTFLoader().parseAsync(bytes, '');
  const releaseModel = () => {
    const geometry = new Set<import('three').BufferGeometry>();
    const materials = new Set<import('three').Material>();
    const textures = new Set<import('three').Texture>();
    const bitmaps = new Set<ImageBitmap>();
    for (const scene of gltf.scenes) {
      scene.traverse((node) => {
        if (!(node instanceof THREE.Mesh)) return;
        geometry.add(node.geometry);
        for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
          materials.add(material);
          for (const value of Object.values(material)) {
            if (!(value instanceof THREE.Texture)) continue;
            textures.add(value);
            if (typeof ImageBitmap !== 'undefined' && value.source.data instanceof ImageBitmap)
              bitmaps.add(value.source.data);
          }
        }
      });
    }
    for (const resource of [...geometry, ...materials, ...textures]) resource.dispose();
    for (const bitmap of bitmaps) bitmap.close();
  };
  if (signal.aborted) {
    releaseModel();
    signal.throwIfAborted();
  }

  const root = document.createElement('div');
  root.className = 'pp-portion__model3d';
  root.setAttribute('aria-label', 'Rotatable estimated 3D dish');
  root.style.cssText = 'position:absolute;inset:0;z-index:3;touch-action:none;';
  let renderer: import('three').WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'low-power',
    });
  } catch (error) {
    releaseModel();
    throw error;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(Math.max(1, stage.clientWidth), Math.max(1, stage.clientHeight));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  root.append(renderer.domElement);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x777777, 2));
  const key = new THREE.DirectionalLight(0xffffff, 2);
  key.position.set(3, 5, 4);
  scene.add(key);
  const object = gltf.scene;
  const bounds = new THREE.Box3().setFromObject(object);
  const extent = bounds.getSize(new THREE.Vector3());
  const largest = Math.max(extent.x, extent.y, extent.z);
  if (!Number.isFinite(largest) || largest <= 0 || largest > 1e6) {
    renderer.dispose();
    releaseModel();
    root.remove();
    throw new Error('Invalid 3D geometry bounds');
  }
  object.position.sub(bounds.getCenter(new THREE.Vector3()));
  const normalized = new THREE.Group();
  normalized.scale.setScalar(1 / largest);
  normalized.add(object);
  scene.add(normalized);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
  camera.position.set(0, 0.65, 2.8);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = false;
  controls.enablePan = false;
  controls.enableZoom = false;
  controls.minPolarAngle = 0.15;
  controls.maxPolarAngle = Math.PI - 0.15;
  controls.target.set(0, 0, 0);
  controls.update();
  let frame = 0;
  let disposed = false;
  const render = () => {
    if (disposed) return;
    try {
      renderer.render(scene, camera);
    } catch {
      unavailable();
    }
  };
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(render);
  };
  controls.addEventListener('change', schedule);
  const resize = new ResizeObserver(() => {
    if (disposed) return;
    const width = Math.max(1, stage.clientWidth);
    const height = Math.max(1, stage.clientHeight);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
    schedule();
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frame);
    resize.disconnect();
    controls.removeEventListener('change', schedule);
    controls.dispose();
    renderer.domElement.removeEventListener('webglcontextlost', unavailable);
    releaseModel();
    renderer.dispose();
    root.remove();
    signal.removeEventListener('abort', dispose);
  };
  const unavailable = () => {
    if (disposed) return;
    dispose();
    onUnavailable();
  };
  renderer.domElement.addEventListener('webglcontextlost', unavailable, { once: true });
  signal.addEventListener('abort', dispose, { once: true });
  if (signal.aborted) {
    dispose();
    signal.throwIfAborted();
  }
  stage.append(root);
  resize.observe(stage);
  render();
  return dispose;
}

/** Validate approved bytes before either viewer can parse a GLB or fetch its resources. */
export async function readPublishedModel(
  model: PublicPortionModelV1,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  const response = await fetch(model.url, {
    signal,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok || !response.body) throw new Error('3D model unavailable');
  const type = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
  if (type && !['model/gltf-binary', 'application/octet-stream'].includes(type)) {
    throw new Error('3D model content type mismatch');
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(model.size_bytes);
  let offset = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > bytes.length) throw new Error('3D model exceeds approved size');
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (offset !== bytes.length) throw new Error('3D model size mismatch');
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('');
  if (hash !== model.sha256) throw new Error('3D model hash mismatch');
  const view = new DataView(bytes.buffer);
  if (
    bytes.byteLength < 20 ||
    view.getUint32(0, true) !== 0x46546c67 ||
    view.getUint32(4, true) !== 2 ||
    view.getUint32(8, true) !== bytes.byteLength ||
    view.getUint32(16, true) !== 0x4e4f534a
  ) {
    throw new Error('Invalid GLB header');
  }
  const jsonLength = view.getUint32(12, true);
  if (jsonLength < 2 || 20 + jsonLength > bytes.byteLength)
    throw new Error('Invalid GLB JSON chunk');
  const glbDocument = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as {
    buffers?: { uri?: string }[];
    images?: { uri?: string }[];
    extensionsUsed?: string[];
  };
  if (
    glbDocument.buffers?.some((buffer) => !!buffer.uri) ||
    glbDocument.images?.some((image) => !!image.uri) ||
    glbDocument.extensionsUsed?.some((ext) =>
      ['KHR_texture_basisu', 'KHR_draco_mesh_compression', 'EXT_meshopt_compression'].includes(ext),
    )
  ) {
    // Only self-contained GLB assets; no hidden fetches or decoder downloads.
    throw new Error('External GLB resources are not permitted');
  }
  signal.throwIfAborted();
  return bytes.buffer;
}
