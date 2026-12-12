import type { MenuLoadResult } from '../../../diner/src/menu/types';

/** Direct img elements need blob URLs. Manifests keep HTTPS identities and use the private transport map. */
export function applyDraftAssetUrls(
  result: MenuLoadResult,
  urls: Record<string, string>,
): MenuLoadResult {
  const copy = structuredClone(result);
  const replace = (image: { url: string } | null | undefined) => {
    if (image && urls[image.url]?.startsWith('blob:')) image.url = urls[image.url]!;
  };
  if (copy.status === 'ready') {
    replace(copy.menu.restaurant.logo);
    for (const category of copy.menu.categories)
      for (const dish of category.dishes) {
        if (dish.kind !== 'complete') continue;
        replace(dish.images?.card);
        replace(dish.images?.detail);
      }
  }
  return copy;
}
