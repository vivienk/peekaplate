import type { CompleteDish, MenuImage } from './types';

type Surface = 'card' | 'detail';

export function dishPhoto(dish: CompleteDish, surface: Surface): MenuImage | undefined {
  return surface === 'detail' ? (dish.images?.detail ?? dish.images?.card) : dish.images?.card;
}

export function approvedDishImages(dish: CompleteDish) {
  const matchesRevision = (asset: { dish_id: string; dish_revision_id: string }) =>
    asset.dish_id === dish.dishId && asset.dish_revision_id === dish.dishRevisionId;
  const angle = dish.angledPortion;
  const portion = dish.portion;
  const foreground =
    portion?.layers.length === 2 && portion.layers.some((layer) => layer.depth === 0)
      ? portion.layers.find((layer) => layer.depth > 0)
      : undefined;

  return {
    angle: angle && matchesRevision(angle) ? angle : undefined,
    legacy: portion && foreground && matchesRevision(portion) ? { portion, foreground } : undefined,
  };
}

type ImageOptions = { surface?: Surface; decorative?: boolean; missingClass?: string };

export function createDishImageScope() {
  const controller = new AbortController();
  const { signal } = controller;
  const pending = new Map<Element, () => void>();
  let observer: IntersectionObserver | undefined;

  function mount(
    original: HTMLElement | null,
    dish: CompleteDish,
    {
      surface = 'card',
      decorative = false,
      missingClass = 'pp-card__image--missing',
    }: ImageOptions = {},
  ) {
    const host = original?.parentElement;
    if (!host || !original) return;
    const detail = surface === 'detail';
    const baseClass = original.className;
    let fallback = original;
    const photo = dishPhoto(dish, surface);
    const setBusy = (busy: boolean) => {
      if (!detail || host.closest('.pp-detail--preview')) return;
      if (busy && !host.classList.contains('pp-detail__image-wrap--static'))
        host.setAttribute('aria-busy', 'true');
      else host.removeAttribute('aria-busy');
    };
    if (original instanceof HTMLImageElement) {
      const image = original;
      const card = detail ? dish.images?.card : undefined;
      let triedCard = false;
      const failed = () => {
        if (!triedCard && card && image.getAttribute('src') !== card.url) {
          triedCard = true;
          image.width = card.width;
          image.height = card.height;
          image.alt = card.alt;
          image.src = card.url;
          setBusy(true);
          return;
        }
        setBusy(false);
        fallback = document.createElement('span');
        fallback.className = `${baseClass} ${missingClass}`;
        fallback.setAttribute('aria-hidden', 'true');
        image.replaceWith(fallback);
      };
      image.addEventListener('load', () => setBusy(false), { signal });
      image.addEventListener('error', failed, { signal });
      if (image.complete && image.naturalWidth === 0) failed();
      else setBusy(!image.complete);
    }

    const { angle, legacy } = approvedDishImages(dish);
    if (!angle && !legacy) return;

    const show = async (
      visual:
        | { kind: 'angle'; asset: NonNullable<typeof angle> }
        | { kind: 'cutout'; asset: NonNullable<typeof legacy> },
    ): Promise<boolean> => {
      const request = new AbortController();
      const cancel = () => request.abort();
      const timeout = setTimeout(cancel, 6000);
      signal.addEventListener('abort', cancel, { once: true });
      let retained = false;
      try {
        const cutout = visual.kind === 'cutout';
        const loaded =
          visual.kind === 'cutout'
            ? await loadLegacy(visual.asset, request.signal)
            : await (await import('./approvedAngle')).loadApprovedAngle(
                visual.asset,
                request.signal,
              );
        if (signal.aborted || !fallback.isConnected) {
          loaded.dispose();
          return false;
        }
        const { image } = loaded;
        image.className = detail
          ? 'pp-detail__static-image'
          : baseClass.replace(missingClass, '').trim();
        image.dataset.dishImage = visual.kind;
        image.alt = decorative
          ? ''
          : visual.kind === 'cutout'
            ? (photo?.alt ?? dish.name)
              : `${dish.name} — ${visual.asset.geometry_is_estimated ? 'reviewed AI-estimated three-quarter view' : 'three-quarter photograph'}`;
        image.width = image.naturalWidth;
        image.height = image.naturalHeight;
        if (cutout) {
          image.classList.add('pp-dish-image--cutout');
          if (host.classList.contains('pp-card__media'))
            host.classList.add('pp-card__media--cutout');
        }
        if (detail) {
          host.classList.add('pp-detail__image-wrap--static');
          host.append(image);
          setBusy(false);
        } else fallback.replaceWith(image);
        retained = true;
        return true;
      } catch {
        return false;
      } finally {
        clearTimeout(timeout);
        if (!retained) signal.removeEventListener('abort', cancel);
      }
    };
    const start = async () => {
      if (signal.aborted) return;
      if (angle && (await show({ kind: 'angle', asset: angle }))) return;
      if (!signal.aborted && legacy) await show({ kind: 'cutout', asset: legacy });
    };
    // Keep the original photo visible until verification completes. Hidden duplicate cards
    // and offscreen list entries do not start network requests.
    if (detail || typeof IntersectionObserver === 'undefined') void start();
    else {
      observer ??= new IntersectionObserver(
        (entries, current) => {
          for (const entry of entries) {
            if (!entry.isIntersecting || entry.target.closest('[hidden]')) continue;
            current.unobserve(entry.target);
            pending.get(entry.target)?.();
            pending.delete(entry.target);
          }
        },
        { rootMargin: '120px' },
      );
      pending.set(host, () => void start());
      observer.observe(host);
    }
  }

  return {
    mount,
    stop() {
      observer?.disconnect();
      pending.clear();
      controller.abort();
    },
  };
}

async function loadLegacy(
  { foreground, portion }: NonNullable<ReturnType<typeof approvedDishImages>['legacy']>,
  signal: AbortSignal,
) {
  const [{ readLayer }, { decodeVerifiedImage }] = await Promise.all([
    import('./portionAssets'),
    import('./verifiedImage'),
  ]);
  const blob = await readLayer(foreground, signal);
  if (!['image/png', 'image/webp'].includes(blob.type)) throw new Error('Unsupported cutout type');
  return decodeVerifiedImage(blob, portion, signal);
}
