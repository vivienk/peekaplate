import { type PublicPortion, PublicPortionSchema } from '@peekaplate/contracts';
import { createPlateCalibration } from './portionCalibration';
import { createPortionMotion } from './portionMotion';
import { createPortionOrientation } from './portionOrientation';
import type { PortionRenderer } from './portionRenderer';
import { approximatePortionLabel } from './portionSize';
import type { CompleteDish } from './types';

// Reuses the mounted detail screen: no separate page, duplicated dish data or global asset lookup.
export function bindPortionPreview(
  container: HTMLElement,
  dish: CompleteDish,
  onPortionShown?: () => void,
): () => void {
  const root = container.querySelector<HTMLElement>('.pp-detail');
  const open = container.querySelector<HTMLButtonElement>('.pp-detail__portion');
  const back = container.querySelector<HTMLButtonElement>('.pp-detail__back');
  const title = container.querySelector<HTMLElement>('.pp-detail__title');
  const stage = container.querySelector<HTMLElement>('.pp-detail__image-wrap');
  const status = container.querySelector<HTMLElement>('.pp-portion__status');
  if (!root || !open || !back || !title || !stage || !status) return () => {};
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'pp-portion__retry';
  retry.textContent = 'Try again';
  retry.hidden = true;
  status.after(retry);
  const controls = document.createElement('details');
  controls.className = 'pp-portion__controls';
  controls.hidden = true;
  const controlsSummary = document.createElement('summary');
  controlsSummary.textContent = 'Preview controls';
  controls.append(controlsSummary);
  const compare = document.createElement('button');
  compare.type = 'button';
  compare.textContent = 'Show original photo';
  compare.setAttribute('aria-pressed', 'false');
  const resetButton = document.createElement('button');
  resetButton.type = 'button';
  resetButton.textContent = 'Reset view';
  controls.append(compare, resetButton);
  status.after(controls);
  const instructions = document.createElement('p');
  instructions.className = 'pp-portion__instructions pp-sr-only';
  instructions.hidden = true;
  instructions.textContent =
    'Move the pointer, drag horizontally on touch, or use arrow keys. Home resets. Vertical touch scrolling stays available. Motion is disabled with Reduce Motion.';
  status.after(instructions);
  const cameraSample =
    (import.meta.env.DEV || import.meta.env.VITE_PORTION_DEMO) && dish.cameraSample === true;
  const fixtureCamera =
    (import.meta.env.DEV || import.meta.env.VITE_PORTION_DEMO) && !!dish.previewPortion;
  let sampleNotice = cameraSample
    ? `Camera test for ${dish.name}: shared sample cutout, not this dish’s appearance or portion size.`
    : fixtureCamera
      ? `Design sample photo of ${dish.name}. Visual preview only, not a serving-size measurement.`
      : undefined;
  const orientation = createPortionOrientation();
  const key = crypto.randomUUID();
  instructions.id = `portion-instructions-${key}`;
  let showOriginal = false;
  let preferCutout = false;
  let shown = false;
  let visual: 'cutout' | 'generated' =
    (import.meta.env.DEV || import.meta.env.VITE_PORTION_DEMO) &&
    new URLSearchParams(location.search).get('demoVisual') === 'cutout'
      ? 'cutout'
      : 'generated';
  let visualSelect: HTMLSelectElement | undefined;
  let portalOffered = false;
  let uploadedPortion: PublicPortion | null | undefined;
  const sizeLabel = () =>
    approximatePortionLabel(
      dish.servingCount,
      !visualSelect && uploadedPortion === undefined ? dish.portion : undefined,
    );
  let uploadAbort: AbortController | undefined;
  let releaseUpload: (() => void) | undefined;
  let uploadPhotoUrl: string | undefined;
  let uploadInput: HTMLInputElement | undefined;
  let uploadLabel: HTMLLabelElement | undefined;
  let calibration: ReturnType<typeof createPlateCalibration> | undefined;
  let uploadStatus: HTMLParagraphElement | undefined;
  if (import.meta.env.DEV) {
    uploadLabel = document.createElement('label');
    uploadLabel.textContent = 'Try your dish photo (local review)';
    uploadInput = document.createElement('input');
    uploadInput.type = 'file';
    uploadInput.accept = 'image/jpeg,image/png,image/webp';
    uploadInput.setAttribute('aria-label', 'Upload dish photo for 2.5D preview');
    uploadLabel.append(uploadInput);
    calibration = createPlateCalibration();
    uploadStatus = document.createElement('p');
    uploadStatus.setAttribute('role', 'status');
    open.closest('.pp-detail__actions')?.after(uploadLabel, calibration.element, uploadStatus);
  }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let active = false;
  let returnBackLabel: string | null = null;
  let disposed = false;
  let closing = false;
  let scroll = 0;
  let attempt: AbortController | undefined;
  let renderer: PortionRenderer | undefined;
  let model3dDispose: (() => void) | undefined;
  let model3dButton: HTMLButtonElement | undefined;
  let model3dAbort: AbortController | undefined;
  let angledAbort: AbortController | undefined;
  let angledDispose: (() => void) | undefined;
  let angleToggle: HTMLButtonElement | undefined;
  let local3d: ReturnType<typeof import('./portion3d').bindLocal3d> | undefined;
  let ar: ReturnType<typeof import('./portionAR').bindPortionAR> | undefined;
  let arEntry: HTMLButtonElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const motion = createPortionMotion();
  let drag: { id: number; x: number; y: number } | undefined;
  const stop = () => {
    orientation.release();
    ar?.dispose();
    ar = undefined;
    arEntry?.remove();
    arEntry = undefined;
    local3d?.dispose();
    local3d = undefined;
    clearTimeout(timer);
    motion.key('Home');
    drag = undefined;
    attempt?.abort();
    model3dAbort?.abort();
    model3dAbort = undefined;
    angledAbort?.abort();
    angledAbort = undefined;
    angledDispose?.();
    angledDispose = undefined;
    angleToggle?.remove();
    angleToggle = undefined;
    model3dDispose?.();
    model3dDispose = undefined;
    model3dButton?.remove();
    model3dButton = undefined;
    delete stage.dataset.model3d;
    delete stage.dataset.angledPortion;
    renderer?.dispose();
    renderer = undefined;
    stage.classList.remove('pp-portion--ready', 'pp-portion--original', 'pp-portion--model3d');
    showOriginal = false;
    preferCutout = false;
    compare.textContent = 'Show original photo';
    compare.setAttribute('aria-pressed', 'false');
    stage.removeAttribute('tabindex');
    stage.removeAttribute('role');
    stage.removeAttribute('aria-label');
    stage.removeAttribute('aria-description');
    stage.removeAttribute('aria-describedby');
  };
  const setState = (state: 'loading' | 'ready' | 'fallback' | 'failed') => {
    root.dataset.portionState = state;
    controls.hidden = state !== 'ready';
    compare.disabled = state !== 'ready';
    resetButton.disabled = state !== 'ready';
    instructions.hidden = state !== 'ready';
    retry.hidden = state !== 'failed';
    stage.setAttribute('aria-busy', String(state === 'loading'));
  };
  const fallback = () => {
    stop();
    if (!active || disposed) return;
    const hasPhoto = !!stage.querySelector('img.pp-detail__image');
    setState(hasPhoto ? 'fallback' : 'failed');
    status.replaceChildren();
    if (hasPhoto) {
      const heading = document.createElement('strong');
      heading.textContent = 'Interactive preview unavailable';
      const message = document.createElement('span');
      message.textContent = 'Showing photo instead';
      status.append(heading, message);
    } else {
      status.textContent = 'Couldn’t load preview.\nPlease try again.';
    }
  };
  const refreshVisual = () => {
    const model = !showOriginal && Boolean(model3dDispose);
    const angle = !showOriginal && !model && !preferCutout && Boolean(angledDispose);
    const cutout = !showOriginal && !model && !angle && Boolean(renderer);
    const visible = model || angle || cutout;
    stage.classList.toggle('pp-portion--ready', visible);
    stage.classList.toggle('pp-portion--original', showOriginal);
    stage.classList.toggle('pp-portion--model3d', model);
    if (model) stage.dataset.model3d = 'true';
    else delete stage.dataset.model3d;
    if (angle) stage.dataset.angledPortion = 'true';
    else delete stage.dataset.angledPortion;
    const image = stage.querySelector<HTMLImageElement>('.pp-portion__approved-angle');
    if (image) image.hidden = !angle;
    if (angleToggle) {
      angleToggle.hidden = showOriginal || model;
      angleToggle.textContent = angle ? 'Show interactive 2.5D' : 'Show three-quarter photo';
    }
    if (angle && dish.angledPortion?.geometry_is_estimated === false) {
      stage.setAttribute(
        'aria-description',
        'Captured three-quarter photograph. Escape returns to dish details.',
      );
    } else {
      stage.setAttribute(
        'aria-description',
        'Use arrow keys for a slight tilt. Escape returns to dish details.',
      );
    }
    if (
      !shown &&
      visible &&
      !sampleNotice &&
      (dish.portion || dish.angledPortion || dish.portionModel)
    ) {
      shown = true;
      onPortionShown?.();
    }
    status.textContent = showOriginal
      ? 'Original photo.'
      : model
        ? 'Estimated 3D geometry · drag to view different angles.'
        : angle
          ? dish.angledPortion?.geometry_is_estimated === false
            ? 'Owner-approved three-quarter photograph · visual guidance, approximate scale.'
            : 'Reviewed AI-estimated three-quarter view · visual guidance, not measured depth.'
          : cutout
            ? (sampleNotice ??
              `${sizeLabel()} ${reduced.matches ? 'Motion is reduced.' : 'Drag to tilt the plate.'}`)
            : 'Original dish photograph.';
  };
  const photoObserver = new MutationObserver(() => {
    if (
      active &&
      root.dataset.portionState !== 'failed' &&
      !stage.querySelector('img.pp-detail__image')
    ) {
      fallback();
    }
  });
  photoObserver.observe(stage, { childList: true });
  const show = async (retrying = false) => {
    if ((active && !retrying) || disposed) return;
    if (!active) {
      returnBackLabel = back.getAttribute('aria-label');
      shown = false;
    }
    stop();
    active = true;
    closing = false;
    root.classList.add('pp-detail--preview');
    title.textContent = dish.name;
    back.setAttribute('aria-label', 'Back to dish details');
    status.hidden = false;
    controls.hidden = false;
    setState('loading');
    status.textContent = 'Loading Interactive preview...';
    back.focus({ preventScroll: true });
    window.scrollTo(0, 0);
    const controller = new AbortController();
    attempt = controller;
    timer = setTimeout(fallback, 8000);
    const sample = cameraSample ? await import('./portionDemo').catch(() => null) : null;
    if (controller.signal.aborted || disposed) return;
    const parsed = PublicPortionSchema.safeParse(
      uploadedPortion !== undefined
        ? uploadedPortion
        : sample
          ? sample.portion
          : fixtureCamera
            ? dish.previewPortion
            : dish.portion,
    );
    const hasValidCutout =
      parsed.success &&
      (cameraSample ||
        (parsed.data.dish_id === dish.dishId &&
          parsed.data.dish_revision_id === dish.dishRevisionId));
    const approvedAngle =
      uploadedPortion === undefined && !fixtureCamera && !cameraSample && dish.angledPortion;
    const approvedModel =
      uploadedPortion === undefined && !fixtureCamera && !cameraSample && dish.portionModel;
    if (!hasValidCutout && !approvedAngle && !approvedModel) {
      fallback();
      return;
    }
    try {
      if (controller.signal.aborted) return;
      const photo = stage.querySelector<HTMLImageElement>('img.pp-detail__image');
      if (!photo) throw new Error('Original photo unavailable');
      await photo.decode();
      if (controller.signal.aborted) return;
      const hasAlternative = Boolean(approvedAngle || approvedModel);
      if (hasAlternative) clearTimeout(timer);
      let renderManifest = hasValidCutout && parsed.success ? parsed.data : undefined;
      if (
        (import.meta.env.DEV || import.meta.env.VITE_PORTION_DEMO) &&
        uploadedPortion === undefined &&
        (cameraSample || fixtureCamera) &&
        renderManifest
      ) {
        const { originalReviewPortion } = await import('./portionDemo');
        const original = originalReviewPortion(renderManifest, visual);
        if (controller.signal.aborted) return;
        if (original) {
          renderManifest = original;
          if (!visualSelect) {
            visualSelect = document.createElement('select');
            visualSelect.className = 'pp-portion__visual';
            visualSelect.setAttribute('aria-label', 'Preview image (local review only)');
            for (const [value, label] of [
              ['generated', 'Generated image — review only'],
              ['cutout', 'Original cutout — review only'],
            ]) {
              const option = document.createElement('option');
              option.value = value!;
              option.textContent = label!;
              visualSelect.append(option);
            }
            visualSelect.value = visual;
            visualSelect.addEventListener('change', changeVisual);
            controlsSummary.after(visualSelect);
          }
        }
      }
      if (renderManifest) {
        const cutout = new AbortController();
        const abortCutout = () => cutout.abort();
        const cutoutTimeout = hasAlternative ? setTimeout(abortCutout, 5000) : undefined;
        if (hasAlternative)
          controller.signal.addEventListener('abort', abortCutout, { once: true });
        try {
          const { mount } = await import('./portionRenderer');
          if (controller.signal.aborted || disposed) return;
          const mounted = await mount(
            stage,
            renderManifest,
            hasAlternative ? cutout.signal : controller.signal,
          );
          if (controller.signal.aborted || disposed) {
            mounted.dispose();
            return;
          }
          renderer = mounted;
        } catch (error) {
          if (!hasAlternative) throw error;
          renderManifest = undefined;
        } finally {
          clearTimeout(cutoutTimeout);
          controller.signal.removeEventListener('abort', abortCutout);
        }
      }
      if (controller.signal.aborted || disposed) return;
      clearTimeout(timer);
      stage.tabIndex = 0;
      stage.setAttribute('role', 'group');
      stage.setAttribute('aria-label', `${dish.name} portion preview`);
      stage.setAttribute(
        'aria-description',
        'Use arrow keys for a slight tilt. Escape returns to dish details.',
      );
      stage.setAttribute('aria-describedby', instructions.id);
      setState('ready');
      refreshVisual();
      // A reviewed estimated three-quarter view is the preferred 2.5D fallback
      // once delivered in the signed published menu. It never authorizes itself.
      if (approvedAngle) {
        const angleController = new AbortController();
        angledAbort = angleController;
        const angleTimeout = setTimeout(() => angleController.abort(), 6000);
        try {
          const { mountApprovedAngle } = await import('./approvedAngle');
          if (controller.signal.aborted || disposed) return;
          const disposeAngle = await mountApprovedAngle(
            stage,
            approvedAngle,
            angleController.signal,
          );
          if (controller.signal.aborted || disposed || angleController.signal.aborted) {
            disposeAngle();
            return;
          }
          angledDispose = disposeAngle;
          if (renderer && approvedAngle.geometry_is_estimated === false) {
            angleToggle = document.createElement('button');
            angleToggle.type = 'button';
            angleToggle.addEventListener('click', () => {
              preferCutout = !preferCutout;
              refreshVisual();
            });
            controls.append(angleToggle);
          }
          refreshVisual();
        } catch {
          // Failed or missing approved angle retains the current verified 2.5D.
          if (controller.signal.aborted || disposed) return;
        } finally {
          clearTimeout(angleTimeout);
        }
      }
      if (approvedModel) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'View in 3D';
        button.setAttribute('aria-pressed', 'false');
        controls.append(button);
        model3dButton = button;
        button.addEventListener('click', async () => {
          if (!active || disposed || button.disabled) return;
          if (model3dDispose) {
            model3dDispose();
            model3dDispose = undefined;
            model3dAbort?.abort();
            model3dAbort = undefined;
            button.textContent = 'View in 3D';
            button.setAttribute('aria-pressed', 'false');
            refreshVisual();
            return;
          }
          if (showOriginal) {
            showOriginal = false;
            compare.setAttribute('aria-pressed', 'false');
            compare.textContent = 'Show original photo';
            refreshVisual();
          }
          const job = new AbortController();
          const modelTimeout = setTimeout(() => job.abort(), 8000);
          model3dAbort = job;
          button.disabled = true;
          status.textContent = 'Loading verified 3D dish…';
          const unavailable = () => {
            if (model3dAbort !== job || controller.signal.aborted || !active || disposed) return;
            model3dDispose = undefined;
            model3dAbort = undefined;
            job.abort();
            if (!renderer && !angledDispose) {
              fallback();
              return;
            }
            button.disabled = false;
            button.textContent = 'View in 3D';
            button.setAttribute('aria-pressed', 'false');
            refreshVisual();
            status.textContent = angledDispose
              ? '3D unavailable. Showing reviewed three-quarter view.'
              : '3D unavailable. The 2.5D/photo preview remains available.';
          };
          try {
            const { mountPublished3d } = await import('./publishedModel3d');
            if (job.signal.aborted || controller.signal.aborted) return;
            const dispose = await mountPublished3d(stage, approvedModel, job.signal, unavailable);
            if (job.signal.aborted || controller.signal.aborted || disposed) {
              dispose();
              return;
            }
            model3dDispose = dispose;
            button.textContent = 'Show 2.5D fallback';
            button.setAttribute('aria-pressed', 'true');
            refreshVisual();
          } catch {
            unavailable();
          } finally {
            clearTimeout(modelTimeout);
            if (!disposed && model3dAbort === job) button.disabled = false;
          }
        });
        // A signed, approved GLB is the preferred multi-angle view. Keep the
        // already mounted cutout visible while the model loads and on failure.
        if (!showOriginal && !reduced.matches) button.click();
      }
      if (!renderer && !angledDispose && !model3dButton) {
        fallback();
        return;
      }
      const demoPortal =
        Boolean(renderManifest) &&
        (import.meta.env.DEV || import.meta.env.VITE_PORTION_DEMO) &&
        !!(visualSelect || fixtureCamera || uploadedPortion);
      if (demoPortal) {
        if (import.meta.env.DEV && visualSelect && uploadedPortion === undefined) {
          const module = await import('./portion3d').catch(() => null);
          if (!module) return;
          const { bindLocal3d } = module;
          if (controller.signal.aborted || disposed) return;
          local3d = bindLocal3d(stage, controls, status, () => {
            showOriginal = false;
            compare.textContent = 'Show original photo';
            compare.setAttribute('aria-pressed', 'false');
          });
        }
      }
      const openCamera = async (entry?: HTMLButtonElement) => {
        const arModule = await import('./portionAR').catch(() => null);
        if (controller.signal.aborted || disposed) return;
        if (!arModule) {
          orientation.release();
          status.textContent =
            'Camera preview unavailable. The interactive preview is still available.';
          return;
        }
        ar = arModule.bindPortionAR(
          controls,
          () => stage.querySelector<HTMLImageElement>('.pp-portion__css img'),
          () => local3d?.getModelUrl(),
          sampleNotice,
          orientation,
          renderManifest?.physical_size,
          () => stage.querySelector<HTMLImageElement>('img.pp-detail__image'),
          !sampleNotice && !visualSelect && uploadedPortion === undefined
            ? { count: dish.servingCount }
            : undefined,
          entry,
        );
        if (entry || !portalOffered) {
          portalOffered = true;
          ar.show();
        }
      };
      if (demoPortal) await openCamera();
      else if (renderManifest) {
        const entry = document.createElement('button');
        arEntry = entry;
        entry.type = 'button';
        entry.textContent = 'View on your table';
        entry.addEventListener('click', async () => {
          if (ar || entry.disabled) return;
          entry.disabled = true;
          orientation.request();
          try {
            await openCamera(entry);
          } catch {
            orientation.release();
            status.textContent =
              'Camera preview unavailable. The interactive preview is still available.';
          } finally {
            entry.disabled = false;
          }
        });
        controls.append(entry);
      }
    } catch {
      if (attempt === controller && !controller.signal.aborted) fallback();
    }
  };
  const hide = () => {
    if (!active) return;
    active = false;
    closing = false;
    stop();
    root.classList.remove('pp-detail--preview');
    delete root.dataset.portionState;
    stage.removeAttribute('aria-busy');
    retry.hidden = true;
    controls.hidden = true;
    instructions.hidden = true;
    title.textContent = 'Dish details';
    if (returnBackLabel === null) back.removeAttribute('aria-label');
    else back.setAttribute('aria-label', returnBackLabel);
    status.hidden = true;
    open.focus({ preventScroll: true });
    window.scrollTo(0, scroll);
  };
  const close = () => {
    if (!active || closing) return;
    if (history.state?.ppPortion === key) {
      closing = true;
      history.back();
    } else hide();
  };
  const openPreview = () => {
    if (active) return;
    scroll = window.scrollY;
    history.pushState({ ...history.state, ppPortion: key }, '');
    void show();
    if (
      dish.portion ||
      dish.angledPortion ||
      dish.portionModel ||
      fixtureCamera ||
      cameraSample ||
      uploadedPortion
    )
      orientation.request();
  };
  const backClick = (event: Event) => {
    if (!active) return;
    event.stopImmediatePropagation();
    close();
  };
  const pop = () => {
    if (history.state?.ppPortion === key) void show();
    else hide();
  };
  const keydown = (event: KeyboardEvent) => {
    if (!active) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (
      stage.dataset.model3d ||
      event.target !== stage ||
      reduced.matches ||
      showOriginal ||
      !renderer
    )
      return;
    const next = motion.key(event.key);
    if (!next) return;
    event.preventDefault();
    renderer.update(next.x, next.y, 300);
  };
  const pointerdown = (event: PointerEvent) => {
    if (
      !stage.dataset.model3d &&
      active &&
      renderer &&
      !showOriginal &&
      !reduced.matches &&
      event.pointerType !== 'mouse'
    ) {
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    }
  };
  const pointer = (event: PointerEvent) => {
    if (stage.dataset.model3d || !active || !renderer || showOriginal || reduced.matches) return;
    const bounds = stage.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    let x: number;
    let y: number;
    if (event.pointerType === 'mouse') {
      x = ((event.clientX - bounds.left) / bounds.width) * 2 - 1;
      y = ((event.clientY - bounds.top) / bounds.height) * 2 - 1;
    } else {
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      // PR25 touch behavior: horizontal drag tilts; vertical gestures keep native scrolling.
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) {
        reset();
        return;
      }
      x = dx / (bounds.width * 0.35);
      y = 0;
    }
    const next = motion.pointer(x, y);
    renderer.update(next.x, next.y, 55);
  };
  const reset = () => {
    motion.key('Home');
    drag = undefined;
    renderer?.update(0, 0, reduced.matches ? 0 : 300);
  };
  const comparePhoto = () => {
    if (root.dataset.portionState !== 'ready') return;
    local3d?.show2d();
    if (model3dDispose) {
      model3dButton?.click();
    } else if (model3dAbort && !model3dAbort.signal.aborted) {
      // Original-photo comparison must cancel an in-flight GLB load;
      // it cannot allow a late model to cover the selected photograph.
      model3dAbort.abort();
      model3dAbort = undefined;
      if (model3dButton) {
        model3dButton.disabled = false;
        model3dButton.textContent = 'View in 3D';
      }
    }
    showOriginal = !showOriginal;
    compare.setAttribute('aria-pressed', String(showOriginal));
    compare.textContent = showOriginal
      ? angledDispose
        ? 'Show portion preview'
        : 'Show review candidate'
      : 'Show original photo';
    reset();
    refreshVisual();
  };
  const motionChanged = () => {
    reset();
    if (
      active &&
      !stage.dataset.model3d &&
      !showOriginal &&
      root.dataset.portionState === 'ready'
    ) {
      refreshVisual();
    }
  };
  const pointerup = (event: PointerEvent) => {
    if (drag?.id === event.pointerId) reset();
  };
  const changeVisual = async () => {
    visual = visualSelect?.value === 'cutout' ? 'cutout' : 'generated';
    await show(true);
    if (active && !disposed) visualSelect?.focus();
  };
  const retryPreview = () => {
    const photo = dish.images?.detail ?? dish.images?.card;
    if (photo && !stage.querySelector('img.pp-detail__image')) {
      const img = document.createElement('img');
      img.className = 'pp-detail__image';
      img.alt = photo.alt;
      let triedCard = false;
      img.addEventListener('error', () => {
        if (disposed) return;
        const card = dish.images?.card;
        if (!triedCard && card && img.getAttribute('src') !== card.url) {
          triedCard = true;
          img.src = card.url;
          img.alt = card.alt;
          return;
        }
        const missing = document.createElement('div');
        missing.className = 'pp-detail__image pp-detail__image--missing';
        missing.setAttribute('aria-hidden', 'true');
        img.replaceWith(missing);
        if (active && root.dataset.portionState === 'fallback') fallback();
      });
      stage.querySelector('.pp-detail__image--missing')?.remove();
      stage.append(img);
      img.src = photo.url;
    }
    void show(true);
  };
  const resetView = () => {
    reset();
    local3d?.reset();
  };
  const uploadPhoto = async () => {
    const file = uploadInput?.files?.[0];
    if (!file || !uploadStatus) return;
    uploadAbort?.abort();
    const controller = new AbortController();
    uploadAbort = controller;
    uploadInput!.disabled = true;
    if (calibration) calibration.element.disabled = true;
    uploadStatus.textContent = 'Removing background and preparing your dish…';
    try {
      const { uploadPortion } = await import('./portionUpload');
      const result = await uploadPortion(
        file,
        dish.dishId,
        dish.dishRevisionId,
        controller.signal,
        await calibration?.value(),
      );
      if (disposed || controller.signal.aborted) {
        result.dispose();
        return;
      }
      stop();
      let photo = stage.querySelector<HTMLImageElement>('img.pp-detail__image');
      if (!photo) {
        photo = document.createElement('img');
        photo.className = 'pp-detail__image';
        stage.querySelector('.pp-detail__image--missing')?.remove();
        stage.append(photo);
      }
      visualSelect?.removeEventListener('change', changeVisual);
      visualSelect?.remove();
      visualSelect = undefined;
      releaseUpload?.();
      releaseUpload = result.dispose;
      uploadedPortion = result.portion;
      if (uploadPhotoUrl) URL.revokeObjectURL(uploadPhotoUrl);
      uploadPhotoUrl = URL.createObjectURL(file);
      photo.src = uploadPhotoUrl;
      photo.alt = `Uploaded photo of ${dish.name}; review only`;
      sampleNotice =
        'Your uploaded photo. Automatic cutout — review only; visual scale, not a serving-size measurement.';
      portalOffered = false;
      uploadStatus.textContent = result.portion
        ? 'Cutout ready for review.'
        : 'Cutout unavailable. Your original photo is retained.';
      if (active) await show(true);
      else openPreview();
    } catch (error) {
      if (!disposed && !controller.signal.aborted)
        uploadStatus.textContent =
          error instanceof Error ? error.message : 'Photo processing unavailable.';
    } finally {
      if (!disposed && uploadInput) uploadInput.disabled = false;
      if (!disposed && calibration) calibration.element.disabled = false;
    }
  };
  const selectPhoto = () => {
    const file = uploadInput?.files?.[0];
    if (file) calibration?.select(file);
  };
  uploadInput?.addEventListener('change', selectPhoto);
  calibration?.generate.addEventListener('click', uploadPhoto);
  compare.addEventListener('click', comparePhoto);
  resetButton.addEventListener('click', resetView);
  retry.addEventListener('click', retryPreview);
  open.addEventListener('click', openPreview);
  back.addEventListener('click', backClick, true);
  window.addEventListener('popstate', pop);
  document.addEventListener('keydown', keydown);
  stage.addEventListener('pointerdown', pointerdown);
  stage.addEventListener('pointermove', pointer);
  window.addEventListener('pointerup', pointerup);
  stage.addEventListener('blur', reset);
  stage.addEventListener('pointercancel', reset);
  stage.addEventListener('pointerleave', reset);
  reduced.addEventListener('change', motionChanged);
  return () => {
    disposed = true;
    uploadAbort?.abort();
    releaseUpload?.();
    if (uploadPhotoUrl) URL.revokeObjectURL(uploadPhotoUrl);
    uploadInput?.removeEventListener('change', selectPhoto);
    calibration?.generate.removeEventListener('click', uploadPhoto);
    uploadLabel?.remove();
    calibration?.dispose();
    uploadStatus?.remove();
    stop();
    photoObserver.disconnect();
    retry.removeEventListener('click', retryPreview);
    retry.remove();
    compare.removeEventListener('click', comparePhoto);
    resetButton.removeEventListener('click', resetView);
    visualSelect?.removeEventListener('change', changeVisual);
    controls.remove();
    instructions.remove();
    open.removeEventListener('click', openPreview);
    back.removeEventListener('click', backClick, true);
    window.removeEventListener('popstate', pop);
    document.removeEventListener('keydown', keydown);
    stage.removeEventListener('pointerdown', pointerdown);
    stage.removeEventListener('pointermove', pointer);
    window.removeEventListener('pointerup', pointerup);
    stage.removeEventListener('blur', reset);
    stage.removeEventListener('pointercancel', reset);
    stage.removeEventListener('pointerleave', reset);
    reduced.removeEventListener('change', motionChanged);
    if (history.state?.ppPortion === key) {
      const { ppPortion: _retired, ...rest } = history.state;
      history.replaceState(rest, '');
    }
  };
}
