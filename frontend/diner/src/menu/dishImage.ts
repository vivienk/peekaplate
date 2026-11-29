import type { CompleteDish } from './types';

export type DishImage = {
  src: string;
  width: number;
  height: number;
  alt: string;
  kind: 'cutout' | 'photo';
};

// The approved, revision-bound 2.5D portion's positive-depth layer is a transparent cutout of the
// captured photo. The viewer stacks every positive-depth layer, so one <img> is faithful only when
// there is exactly one; otherwise, or without a published portion, the photo stays. Review-only
// preview portions are never used. Alt text always comes from the photo, else the dish name.
export function selectDishImage(dish: CompleteDish, use: 'card' | 'detail'): DishImage | null {
  const photo = use === 'detail' ? (dish.images?.detail ?? dish.images?.card) : dish.images?.card;
  const foreground = dish.portion?.layers.filter((layer) => layer.depth > 0) ?? [];
  const cutout = foreground.length === 1 ? foreground[0] : undefined;
  if (dish.portion && cutout?.url) {
    return {
      src: cutout.url,
      width: dish.portion.width,
      height: dish.portion.height,
      alt: photo?.alt ?? dish.name,
      kind: 'cutout',
    };
  }
  return photo
    ? { src: photo.url, width: photo.width, height: photo.height, alt: photo.alt, kind: 'photo' }
    : null;
}
