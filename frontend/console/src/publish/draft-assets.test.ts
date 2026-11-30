import { describe, expect, it } from 'vitest';
import { toMenu, type WireMenuBundle } from '../../../diner/src/menu/adapter';
import { applyDraftAssetUrls } from './draft-assets';

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const base = `https://api.example/public/prepared-assets/${id(1)}`;
const source = `${base}/${id(4)}/${'a'.repeat(64)}`;
const angleUrl = `${base}/${id(5)}/${'b'.repeat(64)}`;
const logoUrl = `${base}/logo/${'c'.repeat(64)}.png`;
function bundle(): WireMenuBundle {
  return {
    schema_version: 1,
    venue_id: id(1),
    menu_id: id(2),
    menu_revision_id: id(3),
    restaurant: {
      name: 'Synthetic',
      logo: { url: logoUrl, width: 32, height: 32, alt: 'Synthetic logo' },
    },
    categories: [
      {
        category_id: id(6),
        name: 'Lunch',
        dishes: [
          {
            complete: true,
            dish_id: id(7),
            dish_revision_id: id(8),
            name: 'Synthetic dish',
            description: 'Synthetic',
            price: { amount: '8.50', currency: 'USD' },
            ingredients: [{ ingredient_id: id(9), name: 'coconut', description: null }],
            dietary: [],
            images: {
              card: { url: source, width: 32, height: 32, alt: 'Source' },
              detail: { url: source, width: 32, height: 32, alt: 'Source' },
            },
            portion_angle: {
              schema_version: 1,
              dish_id: id(7),
              dish_revision_id: id(8),
              source_photo_sha256: 'a'.repeat(64),
              owner_approval_id: id(10),
              url: angleUrl,
              sha256: 'b'.repeat(64),
              size_bytes: 100,
              width: 32,
              height: 32,
              angle: 'three_quarter',
              geometry_is_estimated: false,
              mime_type: 'image/png',
              captured_photo_id: id(5),
              source_photo_id: id(4),
            },
          },
        ],
      },
    ],
  };
}
describe('private diner asset presentation', () => {
  it('validates captured source binding before replacing logo, photo and angle transport URLs', () => {
    const original = toMenu(bundle(), 'draft', '');
    const mapped = applyDraftAssetUrls(original, {
      [source]: 'blob:source',
      [angleUrl]: 'blob:angle',
      [logoUrl]: 'blob:logo',
    });
    expect(mapped.status).toBe('ready');
    if (mapped.status !== 'ready' || original.status !== 'ready') throw new Error('fixture');
    const dish = mapped.menu.categories[0]!.dishes[0]!;
    if (dish.kind !== 'complete') throw new Error('fixture');
    expect(dish.angledPortion?.url).toBe('blob:angle');
    expect(dish.angledPortion?.sha256).toBe('b'.repeat(64));
    expect(dish.images?.detail.url).toBe('blob:source');
    expect(mapped.menu.restaurant.logo?.url).toBe('blob:logo');
    expect(original.menu.restaurant.logo?.url).toBe(logoUrl);
  });
  it('does not allow a URL mapping to bypass a mismatched captured source identity', () => {
    const input = bundle();
    const dish = input.categories[0]!.dishes[0]!;
    if (!dish.complete || !dish.images) throw new Error('fixture');
    dish.images.detail.url = `${source}-wrong`;
    const mapped = applyDraftAssetUrls(toMenu(input, 'draft', ''), {
      [source]: 'blob:source',
      [angleUrl]: 'blob:angle',
    });
    if (mapped.status !== 'ready') throw new Error('fixture');
    const result = mapped.menu.categories[0]!.dishes[0]!;
    expect(result.kind === 'complete' && result.angledPortion).toBeUndefined();
  });
});
