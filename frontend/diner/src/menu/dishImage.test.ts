import type { PublicPortion } from '@peekaplate/contracts';
import { describe, expect, it } from 'vitest';
import { renderDishDetail } from './dishDetail';
import { approvedDishImages, dishPhoto } from './dishImage';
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
  allergensConfirmed: false,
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

describe('static dish image selection', () => {
  it('accepts the complete legacy portion with one foreground', () => {
    expect(approvedDishImages(dish({ portion: approved })).legacy?.portion).toEqual(approved);
  });

  it.each([
    { previewPortion: approved },
    { portion: { ...approved, dish_revision_id: 'old' } },
    { portion: portion([layer(CUTOUT, 0)]) },
  ])('keeps ineligible or review-only portions out of static images', (overrides) => {
    expect(approvedDishImages(dish(overrides)).legacy).toBeUndefined();
  });

  it('accepts all layers of the approved composition', () => {
    const composed = portion([layer(CUTOUT, 0), layer(CUTOUT, 0.5), layer(CUTOUT, 1)]);
    expect(approvedDishImages(dish({ portion: composed })).legacy?.portion.layers).toHaveLength(3);
  });

  it('keeps the original photo in markup until verification completes', () => {
    const menu = renderCard(dish({ portion: approved }));
    expect(menu).not.toContain(CUTOUT);
    expect(menu).toContain('src="https://assets.example.test/card-480.webp"');
    expect(menu).toContain('loading="lazy"');
    const detail = detailHtml(dish({ portion: approved }));
    expect(detail).not.toContain(CUTOUT);
    expect(detail).toContain(
      'class="pp-detail__image" src="https://assets.example.test/detail-1280.webp"',
    );
    expect(dishPhoto(dish({ images: null }), 'detail')).toBeUndefined();
  });
});
