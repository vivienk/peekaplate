// Same renderer, adapter, fonts and styles as the public diner, in its own document.
// Only the authenticated parent supplies data. No URL identity, credentials or public menu fetch.
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '../../../diner/src/style.css';
import { toMenu, type WireMenuBundle } from '../../../diner/src/menu/adapter';
import { mountMenuScreen } from '../../../diner/src/menu/menuScreen';
import { setPrivateAssetUrls } from '../../../diner/src/menu/privateAssetTransport';
import { applyDraftAssetUrls } from './draft-assets';

window.addEventListener('message', (event: MessageEvent) => {
  if (
    window.parent === window ||
    event.source !== window.parent ||
    event.origin !== location.origin ||
    event.data?.type !== 'peekaplate:draft-menu'
  )
    return;
  const content = event.data.content;
  if (!content?.restaurant || !Array.isArray(content.categories)) return;
  // Synthetic journey demos omit wire identities; live prepared snapshots retain every identity.
  const bundle = {
    ...content,
    venue_id: content.venue_id ?? 'draft',
    menu_id: content.menu_id ?? 'draft',
    menu_revision_id: content.menu_revision_id ?? 'draft',
    restaurant: { ...content.restaurant, logo: content.restaurant.logo ?? null },
    categories: content.categories.map((category: WireMenuBundle['categories'][number]) => ({
      ...category,
      dishes: category.dishes.map((dish) =>
        dish.complete
          ? {
              ...dish,
              dish_revision_id: dish.dish_revision_id ?? dish.dish_id,
              description: dish.description ?? '',
              dietary: dish.dietary ?? [],
              images: dish.images
                ? {
                    card: {
                      ...dish.images.card,
                      width: dish.images.card.width ?? 640,
                      height: dish.images.card.height ?? 480,
                    },
                    detail: {
                      ...(dish.images.detail ?? dish.images.card),
                      width: dish.images.detail?.width ?? dish.images.card.width ?? 640,
                      height: dish.images.detail?.height ?? dish.images.card.height ?? 480,
                    },
                  }
                : null,
              ingredients: dish.ingredients.map((ingredient, index) => ({
                ...ingredient,
                ingredient_id: ingredient.ingredient_id ?? String(index),
                description: ingredient.description ?? null,
              })),
            }
          : dish,
      ),
    })),
  } as WireMenuBundle;
  try {
    setPrivateAssetUrls(event.data.assetUrls ?? {});
    const result = applyDraftAssetUrls(toMenu(bundle, 'draft', ''), event.data.assetUrls ?? {});
    const app = document.querySelector<HTMLElement>('#app');
    if (app) mountMenuScreen(app, { load: async () => result });
  } catch {
    const app = document.querySelector('#app');
    if (app) app.textContent = 'This draft preview could not be displayed.';
  }
});
