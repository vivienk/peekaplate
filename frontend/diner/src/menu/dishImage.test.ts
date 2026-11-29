import type { PublicPortion } from '@peekaplate/contracts';
import { describe, expect, it } from 'vitest';
import { renderDishDetail } from './dishDetail';
import { selectDishImage } from './dishImage';
import { renderCard } from './menuScreen';
import type { CompleteDish } from './types';

const CUTOUT = 'https://assets.example.test/portions/d/r/dish.webp';
const layer = (url: string, depth: number) => ({
  url,
  sha256: 'a'.repeat(64),
  size_bytes: 1000,
  depth,
});
const portion = (layers: PublicPortion['layers']): PublicPortion => ({
  schema_version: 1,
  dish_id: 'd',
  dish_revision_id: 'r',
  width: 640,
  height: 512,
  layers,
});
const approved = portion([
  layer('https://assets.example.test/portions/d/r/background.svg', 0),
  layer(CUTOUT, 1),
]);

const dish = (overrides: Partial<CompleteDish> = {}): CompleteDish => ({
  kind: 'complete',
  dishId: 'd',
  dishRevisionId: 'r',
  categoryId: 'c',
  categoryName: 'Mains',
  name: 'Salmon bowl',
  description: 'Desc',
  price: { amount: '12.00', currency: 'USD' },
  ingredients: [{ ingredientId: 'i', name: 'Rice', description: null }],
  allergens: [],
  dietary: [],
  images: {
    card: {
      url: 'https://assets.example.test/card-480.webp',
      width: 480,
      height: 480,
      alt: 'Bowl',
    },
    detail: {
      url: 'https://assets.example.test/detail-1280.webp',
      width: 1280,
      height: 1280,
      alt: 'Bowl, detail',
    },
  },
  ...overrides,
});

const detailHtml = (value: CompleteDish): string => {
  const container = {
    innerHTML: '',
    querySelector: () => null,
    querySelectorAll: () => [],
  } as unknown as HTMLElement;
  renderDishDetail(container, value, () => {});
  return container.innerHTML;
};

describe('selectDishImage', () => {
  it('uses the approved portion cutout with the photo alt text', () => {
    expect(selectDishImage(dish({ portion: approved }), 'card')).toEqual({
      src: CUTOUT,
      width: 640,
      height: 512,
      alt: 'Bowl',
      kind: 'cutout',
    });
    expect(selectDishImage(dish({ portion: approved }), 'detail')?.alt).toBe('Bowl, detail');
    expect(selectDishImage(dish({ portion: approved, images: null }), 'card')?.alt).toBe(
      'Salmon bowl',
    );
  });

  it('keeps the photo without a usable published cutout', () => {
    const card = { src: 'https://assets.example.test/card-480.webp', kind: 'photo' };
    expect(selectDishImage(dish(), 'card')).toMatchObject(card);
    expect(selectDishImage(dish({ portion: portion([layer(CUTOUT, 0)]) }), 'card')).toMatchObject(
      card,
    );
    expect(
      selectDishImage(dish({ portion: portion([layer(CUTOUT, 0), layer('', 1)]) }), 'card'),
    ).toMatchObject(card);
    // Several foreground layers are composited by the viewer; one image would be incomplete.
    expect(
      selectDishImage(
        dish({ portion: portion([layer(CUTOUT, 0), layer(CUTOUT, 0.5), layer(CUTOUT, 1)]) }),
        'card',
      ),
    ).toMatchObject(card);
    // Review-only preview portions never replace the published photo.
    expect(selectDishImage(dish({ previewPortion: approved }), 'card')).toMatchObject(card);
    expect(selectDishImage(dish(), 'detail')?.src).toBe(
      'https://assets.example.test/detail-1280.webp',
    );
    expect(selectDishImage(dish({ images: null }), 'card')).toBeNull();
  });
});

describe('cutout markup', () => {
  it('marks only cutout cards', () => {
    const cutout = renderCard(dish({ portion: approved }));
    expect(cutout).toContain('<div class="pp-card__media pp-card__media--cutout">');
    expect(cutout).toContain(
      `<img class="pp-card__image pp-dish-image--cutout" src="${CUTOUT}" alt="Bowl" width="640" height="512" loading="lazy" />`,
    );
    const photo = renderCard(dish());
    expect(photo).not.toContain('cutout');
    expect(photo).toContain(
      '<div class="pp-card__media"><img class="pp-card__image" src="https://assets.example.test/card-480.webp" alt="Bowl" width="480" height="480" loading="lazy" /></div>',
    );
  });

  it('adds the detail cutout beside the unchanged photo View Portion uses', () => {
    const photoImg =
      '<img class="pp-detail__image" src="https://assets.example.test/detail-1280.webp" alt="Bowl, detail" width="1280" height="1280" />';
    const cutout = detailHtml(dish({ portion: approved }));
    expect(cutout).toContain(
      '<div class="pp-detail__image-wrap pp-detail__image-wrap--cutout pp-detail__image-wrap--cutout-pending">',
    );
    expect(cutout).toContain(
      `<img class="pp-detail__cutout pp-dish-image--cutout" src="${CUTOUT}" alt="Bowl, detail" width="640" height="512" />${photoImg}`,
    );
    const photo = detailHtml(dish());
    expect(photo).not.toContain('cutout');
    expect(photo).toContain(
      `<div class="pp-detail__image-wrap">\n        ${photoImg}\n      </div>`,
    );
  });
});
