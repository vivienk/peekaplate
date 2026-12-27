import type { PublicPortion, PublicPortionModelV1 } from '@peekaplate/contracts';
import {
  createPortionSurface,
  portionTiltCap,
  portionTiltStep,
} from '@peekaplate/ui/portion-surface';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { cameraGrabOffset, cameraPlacement, rotatedCameraBounds } from './portionPlacement';
import { sizeForServing } from './portionSize';

export function portionWorldWidth(size?: PublicPortion['physical_size']) {
  return size ? size.plate.width_mm / 1000 / size.plate.boundary.width : 0.3;
}

// Loaded on deliberate camera entry; local review fixtures also offer the portal automatically.
export function bindPortionAR(
  controls: HTMLElement,
  source: () => HTMLImageElement | null,
  modelUrl: () => string | undefined,
  sampleNotice?: string,
  orientation?: { request: () => void; release: () => void },
  physicalSize?: PublicPortion['physical_size'],
  originalSource?: () => HTMLImageElement | null,
  publishedServing?: { count: number | undefined },
  entry?: HTMLButtonElement,
  composition?: {
    layers: () => readonly {
      image: HTMLImageElement;
      depth: number;
      relief?: PublicPortion['layers'][number]['relief'];
    }[];
    onClose?: () => void;
    onUnavailable?: () => void;
    model?: PublicPortionModelV1;
    motion?: PublicPortion['motion'];
  },
) {
  // Legacy/unbound calibration may still support local review, never measured live placement.
  const measuredSize = publishedServing
    ? sizeForServing(physicalSize ? { physical_size: physicalSize } : {}, publishedServing.count)
    : physicalSize;
  const open = entry ?? document.createElement('button');
  open.type = 'button';
  open.textContent = 'View on your table';
  controls.append(open);
  let closeCurrent: (() => void) | undefined;
  let disposed = false;

  const show = () => {
    if (disposed || closeCurrent) return;
    const image = source();
    if (!image?.complete || !image.naturalWidth) return;
    const maxTilt = portionTiltCap(composition?.motion);
    const minTilt = maxTilt === 0 ? '0' : String(-maxTilt);
    const maxTiltAttr = String(maxTilt);
    const tiltStep = portionTiltStep(maxTilt);
    const dialog = document.createElement('dialog');
    dialog.className = 'pp-ar';
    dialog.setAttribute('aria-label', 'Dish on your table');
    dialog.setAttribute('aria-modal', 'true');
    dialog.innerHTML = `<video class="pp-ar__camera" muted playsinline aria-hidden="true"></video>
      <div class="pp-ar__canvas"></div>
      <header class="pp-ar__header"><button class="pp-back pp-ar__back" type="button" data-action="close" aria-label="Back to preview"></button><button type="button" data-action="landscape">Landscape view</button><button type="button" data-action="original" aria-pressed="false">Original photo</button><h2 class="pp-sr-only">Dish on your table</h2></header>
      <p class="pp-ar__rotate-hint" role="status">Turn your phone sideways for the landscape view.</p>
      <p class="pp-ar__scale-status" role="status"></p>
      <details class="pp-ar__settings"><summary>Adjust view</summary><div class="pp-ar__panel">
        <p class="pp-ar__message" role="status">Checking table AR support…</p>
        <p>Camera and 2.5D previews are approximate. Measured table AR requires plate measurements for this serving.</p>
        <div class="pp-ar__actions">
          <button type="button" data-action="start" disabled>Start camera preview</button>
          <button type="button" data-action="place" hidden>Place dish</button>
          <button type="button" data-action="reset" hidden>Reposition</button>
          <button type="button" data-action="mode" hidden>Show 3D</button>
        </div>
        <label><span data-rotation-label>Tilt dish</span> <input aria-label="Tilt dish" type="range" min="${minTilt}" max="${maxTiltAttr}" step="${tiltStep}" value="0" disabled></label>
        <label>Visual size <input aria-label="Visual size" type="range" min="50" max="150" value="100" disabled></label>
      </div></details>`;
    if (sampleNotice) {
      const notice = document.createElement('p');
      notice.className = 'pp-ar__sample-notice';
      notice.textContent = sampleNotice;
      dialog.querySelector('.pp-ar__panel')!.prepend(notice);
    }
    const button = (name: string) =>
      dialog.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)!;
    button('landscape').hidden =
      typeof (screen.orientation as ScreenOrientation & { lock?: unknown })?.lock !== 'function';
    let photoFallback = false;
    const original = document.createElement('img');
    original.className = 'pp-ar__original';
    original.hidden = true;
    const originalPhoto = originalSource?.();
    button('original').hidden = !originalPhoto?.src;
    if (originalPhoto) {
      original.src = originalPhoto.currentSrc || originalPhoto.src;
      original.alt = originalPhoto.alt || 'Original dish photo';
      original.addEventListener('error', () => {
        original.alt = 'Original photo unavailable. Return to AR to continue.';
      });
    }
    dialog.append(original);
    if (composition?.onClose) button('close').setAttribute('aria-label', 'Back to dish details');
    button('original').addEventListener('click', () => {
      if (photoFallback) {
        if (model && renderer) mode.click();
        return;
      }
      original.hidden = !original.hidden;
      button('original').textContent = original.hidden ? 'Original photo' : 'Return to AR';
      button('original').setAttribute('aria-pressed', String(!original.hidden));
      dialog.classList.toggle('pp-ar--original', !original.hidden);
    });
    const start = button('start');
    const place = button('place');
    const reset = button('reset');
    const mode = button('mode');
    const message = dialog.querySelector<HTMLElement>('.pp-ar__message')!;
    const scaleStatus = dialog.querySelector<HTMLElement>('.pp-ar__scale-status')!;
    const video = dialog.querySelector<HTMLVideoElement>('video')!;
    const canvasHost = dialog.querySelector<HTMLElement>('.pp-ar__canvas')!;
    const rotation = dialog.querySelector<HTMLInputElement>('[aria-label="Tilt dish"]')!;
    const size = dialog.querySelector<HTMLInputElement>('[aria-label="Visual size"]')!;
    video.muted = true;
    document.body.append(dialog);
    dialog.showModal();
    orientation?.request();
    button('close').focus();
    const abort = new AbortController();
    let live = true;
    let busy = false;
    let tracked = false;
    let xrSupported = false;
    let placed = false;
    let running = false;
    let contextLost = false;
    let session: XRSession | undefined;
    let hits: XRHitTestSource | undefined;
    let space: XRReferenceSpace | undefined;
    let stream: MediaStream | undefined;
    let renderer: THREE.WebGLRenderer | undefined;
    let model: THREE.Object3D | undefined;
    let modelDimensions: THREE.Vector3 | undefined;
    let use3d = false;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 20);
    const anchor = new THREE.Group();
    const content = new THREE.Group();
    anchor.add(content);
    anchor.visible = false;
    scene.add(anchor, new THREE.HemisphereLight(0xffffff, 0x666666, 3));
    const light = new THREE.DirectionalLight(0xffffff, 3);
    light.position.set(1, 3, 2);
    scene.add(light);
    const width = portionWorldWidth(measuredSize);
    const height = width * (image.naturalHeight / image.naturalWidth);
    let cameraScale = 0.3 / width;
    let preferredWidth: number | undefined;
    const position = { x: 0.5, y: 0.5 };
    let currentLayout: ReturnType<typeof cameraPlacement> | undefined;
    const activeDimensions = () =>
      use3d && modelDimensions
        ? rotatedCameraBounds(modelDimensions, Number(rotation.value))
        : { width, height };
    const layoutCameraDish = () => {
      if (tracked) return;
      const bounds = canvasHost.getBoundingClientRect();
      const header = dialog.querySelector('.pp-ar__header')!.getBoundingClientRect();
      const dimensions = activeDimensions();
      const layout = cameraPlacement(
        { width: bounds.width, height: bounds.height, top: header.bottom - bounds.top, bottom: 64 },
        dimensions.height / dimensions.width,
        preferredWidth,
        Number(size.value) / 100,
        position,
      );
      currentLayout = layout;
      preferredWidth ??= layout.initialWidth;
      const pixelsPerUnit =
        bounds.height / (2 * 0.85 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
      cameraScale = layout.width / dimensions.width / pixelsPerUnit;
      content.scale.setScalar(cameraScale);
      anchor.position.set(
        (layout.x - bounds.width / 2) / pixelsPerUnit,
        (bounds.height / 2 - layout.y) / pixelsPerUnit,
        -0.85,
      );
    };
    const approvedLayers = composition?.layers() ?? [];
    const fallbackKind = composition && !approvedLayers.length ? 'photo' : '2.5d';
    photoFallback = fallbackKind === 'photo';
    const visualLayers = approvedLayers.length ? approvedLayers : [{ image, depth: 0 }];
    const cutout = createPortionSurface(
      width,
      height,
      fallbackKind === 'photo' ? [] : visualLayers,
    );
    content.add(cutout);
    const plate = measuredSize?.plate;
    const footprint = plate
      ? new THREE.Mesh(
          plate.shape === 'round'
            ? new THREE.RingGeometry(
                plate.width_mm / 2000 - 0.002,
                plate.width_mm / 2000,
                64,
              ).rotateX(-Math.PI / 2)
            : new THREE.PlaneGeometry(plate.width_mm / 1000, plate.depth_mm / 1000).rotateX(
                -Math.PI / 2,
              ),
          new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.45,
            side: THREE.DoubleSide,
            depthWrite: false,
          }),
        )
      : undefined;
    if (footprint) {
      footprint.position.y = 0.001;
      footprint.visible = false;
      content.add(footprint);
    }
    const reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.055, 0.07, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    reticle.matrixAutoUpdate = false;
    reticle.visible = false;
    scene.add(reticle);

    const disposeObject = (object: THREE.Object3D) => {
      const textures = new Set<THREE.Texture>();
      object.traverse((node) => {
        if (!(node instanceof THREE.Mesh)) return;
        node.geometry.dispose();
        for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
          for (const value of Object.values(material))
            if (value instanceof THREE.Texture) textures.add(value);
          material.dispose();
        }
      });
      const bitmaps = new Set<ImageBitmap>();
      for (const item of textures) {
        if (typeof ImageBitmap !== 'undefined' && item.image instanceof ImageBitmap)
          bitmaps.add(item.image);
        item.dispose();
      }
      // GLTFLoader owns decoded bitmaps; Three texture.dispose only releases GPU storage.
      // The cutout uses the shared HTMLImageElement, which must stay available underneath.
      for (const bitmap of bitmaps) bitmap.close();
    };
    const stopCamera = () => {
      for (const track of stream?.getTracks() ?? []) track.stop();
      stream = undefined;
      video.srcObject = null;
    };
    const resize = () => {
      if (!renderer || session) return;
      const bounds = canvasHost.getBoundingClientRect();
      camera.aspect = bounds.width / Math.max(1, bounds.height);
      camera.updateProjectionMatrix();
      renderer.setSize(bounds.width, bounds.height);
      if (placed && !tracked) layoutCameraDish();
    };
    const close = () => {
      if (!live) return;
      live = false;
      abort.abort();
      orientation?.release();
      stopCamera();
      hits?.cancel();
      renderer?.setAnimationLoop(null);
      const end = session?.end().catch(() => {});
      void Promise.resolve(end).finally(() => {
        disposeObject(scene);
        renderer?.dispose();
      });
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', close);
      dialog.close();
      dialog.remove();
      closeCurrent = undefined;
      if (!disposed) {
        if (contextLost) composition?.onUnavailable?.();
        else composition?.onClose?.();
      }
      if (!disposed && open.isConnected) {
        const collapsed = open.closest('details:not([open])');
        const target = collapsed?.querySelector<HTMLElement>('summary') ?? open;
        target.focus();
      }
    };
    closeCurrent = close;
    const hidden = () => {
      if (document.hidden && !session) close();
    };
    const updateScaleStatus = () => {
      const prefix = sampleNotice?.includes('shared sample cutout')
        ? 'Shared sample, not this dish · '
        : publishedServing?.count
          ? `Serves ${publishedServing.count} ${publishedServing.count === 1 ? 'person' : 'people'} · `
          : publishedServing
            ? ''
            : 'Review preview · ';
      scaleStatus.textContent =
        prefix +
        (plate
          ? `Plate size: ${plate.width_mm / 10} × ${plate.depth_mm / 10} cm · ${tracked ? '1:1 measured plate footprint; dish appearance approximate, device validation pending' : 'camera scale is approximate'}`
          : 'Approximate preview · matching serving/plate measurements not supplied');
    };
    const changed = () => {
      const tilt = Math.max(-maxTilt, Math.min(maxTilt, Number(rotation.value) || 0)) || 0;
      if (!use3d && String(tilt) !== rotation.value) rotation.value = String(tilt);
      content.rotation.y = THREE.MathUtils.degToRad(use3d ? Number(rotation.value) : tilt);
      if (model && modelDimensions) model.position.y = tracked ? modelDimensions.y / 2 : 0;
      if (!tracked) layoutCameraDish();
      else content.scale.setScalar(measuredSize ? 1 : Number(size.value) / 100);
    };
    rotation.addEventListener('input', changed);
    size.addEventListener('input', changed);
    button('close').addEventListener('click', close);
    button('landscape').addEventListener('click', () => orientation?.request());
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      close();
    });
    dialog.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      }
    });
    for (const panel of dialog.querySelectorAll('.pp-ar__header, .pp-ar__settings')) {
      panel.addEventListener('beforexrselect', (event) => event.preventDefault());
    }
    window.addEventListener('resize', resize);
    window.addEventListener('pagehide', close);
    document.addEventListener('visibilitychange', hidden);

    const placeDish = () => {
      if (!running || (tracked && !reticle.visible)) return;
      if (tracked) anchor.position.setFromMatrixPosition(reticle.matrix);
      else layoutCameraDish();
      // Keep the limited-view surface upright at its contact point. Depth is estimated.
      anchor.quaternion.identity();
      placed = true;
      anchor.visible = true;
      reticle.visible = false;
      place.hidden = true;
      reset.hidden = false;
      rotation.disabled = false;
      size.disabled = tracked && !!measuredSize;
      size.closest('label')!.hidden = tracked && !!measuredSize;
      if (footprint) footprint.visible = tracked;
      cutout.position.set(
        tracked && plate ? width * (0.5 - plate.boundary.x - plate.boundary.width / 2) : 0,
        tracked && plate
          ? height * (plate.boundary.y + plate.boundary.height - 0.5)
          : tracked
            ? height / 2
            : 0,
        0,
      );
      changed();
      updateScaleStatus();
      message.textContent = tracked
        ? 'Placed on the detected surface. Move around the dish; use Tilt for a slight angle.'
        : 'Manual camera placement — no surface tracking. Drag the dish or tap to place it.';
    };
    place.addEventListener('click', placeDish);
    reset.addEventListener('click', () => {
      placed = false;
      anchor.visible = false;
      reset.hidden = true;
      place.hidden = false;
      place.disabled = tracked;
      rotation.value = '0';
      size.value = '100';
      preferredWidth = undefined;
      position.x = position.y = 0.5;
      changed();
      if (!tracked) {
        placeDish();
        return;
      }
      message.textContent = tracked
        ? 'Move your phone slowly over a table. Wait for the placement ring.'
        : 'Manual camera preview — no surface tracking. Tap Place dish to position it.';
    });
    let grabOffset = { x: 0, y: 0 };
    const moveDish = (event: PointerEvent) => {
      if (!running || tracked || !placed || !live) return;
      const bounds = canvasHost.getBoundingClientRect();
      const header = dialog.querySelector('.pp-ar__header')!.getBoundingClientRect();
      const dimensions = activeDimensions();
      const layout = cameraPlacement(
        { width: bounds.width, height: bounds.height, top: header.bottom - bounds.top, bottom: 64 },
        dimensions.height / dimensions.width,
        preferredWidth,
        Number(size.value) / 100,
        position,
      );
      position.x = Math.max(
        0,
        Math.min(
          1,
          (event.clientX - bounds.left - grabOffset.x - layout.left - layout.width / 2) /
            Math.max(1, layout.right - layout.left - layout.width),
        ),
      );
      position.y = Math.max(
        0,
        Math.min(
          1,
          (event.clientY - bounds.top - grabOffset.y - layout.top - layout.height / 2) /
            Math.max(1, layout.bottom - layout.top - layout.height),
        ),
      );
      layoutCameraDish();
    };
    let pointerId: number | undefined;
    canvasHost.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || tracked || !placed) return;
      pointerId = event.pointerId;
      const bounds = canvasHost.getBoundingClientRect();
      grabOffset = currentLayout
        ? cameraGrabOffset(currentLayout, {
            x: event.clientX - bounds.left,
            y: event.clientY - bounds.top,
          })
        : { x: 0, y: 0 };
      canvasHost.setPointerCapture(event.pointerId);
      moveDish(event);
    });
    canvasHost.addEventListener('pointermove', (event) => {
      if (pointerId === event.pointerId) moveDish(event);
    });
    const endDrag = () => {
      pointerId = undefined;
    };
    canvasHost.addEventListener('pointerup', endDrag);
    canvasHost.addEventListener('pointercancel', endDrag);
    canvasHost.addEventListener('lostpointercapture', endDrag);

    const activate = () => {
      running = true;
      start.hidden = tracked || !xrSupported;
      place.hidden = false;
      place.disabled = tracked;
      resize();
      renderer!.setAnimationLoop((_time, frame) => {
        if (!live) return;
        if (tracked && frame && hits && space && !placed) {
          const pose = frame.getHitTestResults(hits)[0]?.getPose(space);
          // Only approximately horizontal, upward-facing surfaces qualify as tables/floors.
          reticle.visible = !!pose && pose.transform.matrix[5]! > 0.85;
          if (reticle.visible && pose) reticle.matrix.fromArray(pose.transform.matrix);
          place.disabled = !reticle.visible;
          if (reticle.visible) placeDish();
        }
        renderer!.render(scene, camera);
      });
      message.textContent = tracked
        ? 'Move your phone slowly over a table. The dish will appear when a table is detected.'
        : 'Manual camera preview — no surface tracking. Tap Place dish to position it.';
    };
    const startCamera = async (useTracked = false) => {
      if (busy || !live || (useTracked && publishedServing && !measuredSize)) return;
      busy = true;
      tracked = useTracked;
      start.disabled = true;
      try {
        if (!renderer) {
          renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
          renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
          renderer.setClearColor(0x000000, 0);
          canvasHost.append(renderer.domElement);
          renderer.domElement.addEventListener('webglcontextlost', (event) => {
            event.preventDefault();
            contextLost = true;
            close();
          });
        }
        if (tracked) {
          // Called directly from this click, before any await, preserving user activation.
          const next = await navigator.xr!.requestSession('immersive-ar', {
            requiredFeatures: ['hit-test', 'dom-overlay'],
            optionalFeatures: ['local-floor'],
            domOverlay: { root: dialog },
          });
          if (!live) {
            await next.end();
            return;
          }
          stopCamera();
          anchor.visible = false;
          placed = false;
          session = next;
          session.addEventListener('end', close, { once: true });
          renderer.xr.enabled = true;
          renderer.xr.setReferenceSpaceType('local');
          await renderer.xr.setSession(session);
          if (!live) return;
          space = await session.requestReferenceSpace('local');
          const viewer = await session.requestReferenceSpace('viewer');
          hits = await session.requestHitTestSource!({ space: viewer });
          if (!live) {
            hits?.cancel();
            return;
          }
          session.addEventListener('select', placeDish);
        } else {
          activate();
          placeDish();
          if (typeof navigator.mediaDevices?.getUserMedia !== 'function')
            throw new Error('Camera unavailable');
          const next = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' } },
            audio: false,
          });
          if (!live) {
            for (const track of next.getTracks()) track.stop();
            return;
          }
          stream = next;
          video.srcObject = stream;
          await video.play();
          if (!live) return;
          for (const track of stream.getVideoTracks())
            track.addEventListener('ended', close, { once: true });
        }
        if (tracked) activate();
      } catch {
        if (!live) return;
        stopCamera();
        if (session) {
          // End listeners close the portal; the normal preview remains mounted underneath.
          void session.end().catch(close);
        } else {
          tracked = false;
          if (!renderer && originalPhoto?.src && original.hidden) button('original').click();
          xrSupported = false;
          start.hidden = false;
          start.textContent = 'Try camera preview';
          scaleStatus.textContent =
            'Approximate preview · camera unavailable · open Adjust view to retry';
          message.textContent =
            'Camera or table AR could not start. Allow camera access and try again, or go Back to preview.';
        }
      } finally {
        busy = false;
        if (live) start.disabled = false;
      }
    };
    start.addEventListener('click', () => void startCamera(xrSupported));

    mode.addEventListener('click', () => {
      if (!model) return;
      use3d = !use3d;
      rotation.min = use3d ? '-180' : minTilt;
      rotation.max = use3d ? '180' : maxTiltAttr;
      rotation.step = use3d ? '1' : tiltStep;
      rotation.value = '0';
      rotation.setAttribute('aria-label', use3d ? 'Rotate dish' : 'Tilt dish');
      dialog.querySelector('[data-rotation-label]')!.textContent = use3d
        ? 'Rotate dish'
        : 'Tilt dish';
      changed();
      model.visible = use3d;
      cutout.visible = !use3d;
      mode.textContent = use3d
        ? fallbackKind === 'photo'
          ? 'Show photo'
          : 'Show 2.5D'
        : 'Show 3D';
      dialog.dataset.visual = use3d ? '3d' : fallbackKind;
      if (fallbackKind === 'photo') {
        original.hidden = use3d;
        button('original').textContent = use3d ? 'Original photo' : 'Return to 3D';
        button('original').setAttribute('aria-pressed', String(!use3d));
        dialog.classList.toggle('pp-ar--original', !use3d);
      }
    });
    dialog.dataset.visual = fallbackKind;
    if (fallbackKind === 'photo' && originalPhoto?.src) {
      original.hidden = false;
      button('original').hidden = false;
      button('original').disabled = true;
      button('original').textContent = 'Loading 3D…';
      dialog.classList.add('pp-ar--original');
    }
    updateScaleStatus();
    const url = modelUrl();
    if (url || composition?.model) {
      mode.hidden = false;
      mode.disabled = true;
      mode.textContent = 'Loading 3D…';
      void (async () => {
        try {
          let buffer: ArrayBuffer;
          if (composition?.model) {
            const { readPublishedModel } = await import('./publishedModel3d');
            buffer = await readPublishedModel(
              composition.model,
              AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]),
            );
          } else {
            const response = await fetch(url!, {
              signal: AbortSignal.any([abort.signal, AbortSignal.timeout(30_000)]),
              credentials: 'same-origin',
            });
            if (!response.ok || !response.body) throw new Error('Model unavailable');
            const reader = response.body.getReader();
            const chunks: Uint8Array[] = [];
            let length = 0;
            try {
              while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                length += value.byteLength;
                if (length > 50_000_000) throw new Error('Model exceeds budget');
                chunks.push(value);
              }
            } finally {
              await reader.cancel();
            }
            const bytes = new Uint8Array(length);
            let offset = 0;
            for (const chunk of chunks) {
              bytes.set(chunk, offset);
              offset += chunk.length;
            }
            buffer = bytes.buffer;
          }
          const gltf = await new GLTFLoader().parseAsync(buffer, '');
          if (!live) {
            disposeObject(gltf.scene);
            return;
          }
          const bounds = new THREE.Box3().setFromObject(gltf.scene);
          const dimensions = bounds.getSize(new THREE.Vector3());
          const extent = Math.max(dimensions.x, dimensions.y, dimensions.z);
          if (!Number.isFinite(extent) || extent <= 0) {
            disposeObject(gltf.scene);
            throw new Error('Invalid model size');
          }
          gltf.scene.position.sub(bounds.getCenter(new THREE.Vector3()));
          modelDimensions = dimensions.clone().multiplyScalar(0.3 / extent);
          model = new THREE.Group();
          model.add(gltf.scene);
          // Generated mesh bounds are not a calibrated plate boundary. Keep appearance approximate.
          model.scale.setScalar(0.3 / extent);
          model.position.y = tracked ? modelDimensions.y / 2 : 0;
          model.visible = false;
          content.add(model);
          mode.disabled = !renderer;
          mode.textContent = renderer ? 'Show 3D' : '3D unavailable';
          if (photoFallback) {
            button('original').disabled = !renderer;
            button('original').textContent = renderer ? 'Show 3D' : 'Original photo';
          }
          if (composition?.model && !matchMedia('(prefers-reduced-motion: reduce)').matches)
            mode.click();
        } catch {
          if (live) {
            if (photoFallback) {
              button('original').disabled = true;
              button('original').textContent = 'Original photo';
            }
            mode.textContent =
              fallbackKind === 'photo'
                ? '3D unavailable · showing photo'
                : '3D unavailable · showing 2.5D';
            mode.disabled = true;
          }
        }
      })();
    }
    // Camera preview needs no immersive-session gesture: show the dish immediately,
    // then let the browser handle permission. Surface tracking remains an optional upgrade.
    start.textContent = 'Try camera preview';
    // Render the interactive fallback even when camera APIs are absent or denied.
    void startCamera();
    void (navigator.xr?.isSessionSupported('immersive-ar') ?? Promise.resolve(false))
      .then((supported) => {
        if (!live || !supported) return;
        if (publishedServing && !measuredSize) {
          message.textContent =
            'Actual-size AR needs confirmed plate measurements for this serving. The camera preview is approximate.';
          return;
        }
        xrSupported = true;
        start.textContent = measuredSize ? 'Place measured size on table' : 'Start table AR';
        start.hidden = false;
      })
      .catch(() => {});
  };
  open.addEventListener('click', show);
  return {
    show,
    dispose() {
      disposed = true;
      closeCurrent?.();
      open.removeEventListener('click', show);
      open.remove();
    },
  };
}
