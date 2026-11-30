import type { MenuLoadResult } from '../../../diner/src/menu/types';

/** Substitute transport URLs only after the diner adapter validated the original identities. */
export function applyDraftAssetUrls(
  result: MenuLoadResult,
  urls: Record<string, string>,
): MenuLoadResult {
  const copy = structuredClone(result);
  const replace = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (key === 'url' && typeof item === 'string' && urls[item]?.startsWith('blob:'))
        (value as Record<string, unknown>)[key] = urls[item];
      else if (typeof item === 'object') replace(item);
    }
  };
  replace(copy);
  return copy;
}
