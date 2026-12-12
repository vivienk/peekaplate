import type {
  PublicAngledPortionV1,
  PublicPortion,
  PublicPortionModelV1,
} from '@peekaplate/contracts';
// The diner's internal menu model: what screens, search and event triggers read. Screens import
// this module only; the data format lives in ./wire and is read only by the adapter.
export const DIETARY_VALUES = ['Vegan', 'Vegetarian', 'Gluten-free'] as const;
export type DietaryValue = (typeof DIETARY_VALUES)[number];

// P0 allergens from the approved table (Vivien Oct 29, updated by Adam Nov 1: "nuts" replaces
// "tree nut"; Vivien and Rania confirmed the Soy and Nuts labels): the code value in the data and
// the label screens show. The adapter accepts either. Every one has a Figma icon.
export const ALLERGENS = [
  { code: 'milk', label: 'Milk' },
  { code: 'egg', label: 'Eggs' },
  { code: 'fish', label: 'Fish' },
  { code: 'crustacean shellfish', label: 'Crustacean shellfish' },
  { code: 'nuts', label: 'Nuts' },
  { code: 'peanut', label: 'Peanuts' },
  { code: 'wheat', label: 'Wheat' },
  { code: 'soy', label: 'Soy' },
  { code: 'sesame', label: 'Sesame' },
] as const;

// Older names for a P0 allergen, mapped to its current code, so data written before the Nov 1
// table (Bundle v1 still uses "tree nut" until PR #87) shows the current label.
export const LEGACY_ALLERGEN_CODES: Readonly<Record<string, (typeof ALLERGENS)[number]['code']>> = {
  'tree nut': 'nuts',
  'tree nuts': 'nuts',
};

export type MenuImage = { url: string; width: number; height: number; alt: string };

export type Ingredient = { ingredientId: string; name: string; description: string | null };

export type IncompleteDish = {
  kind: 'incomplete';
  dishId: string;
  dishRevisionId: string;
  categoryId: string;
};

export type CompleteDish = {
  // Internal fixture-only flag; never read from a published menu bundle.
  cameraSample?: true;
  previewPortion?: PublicPortion;
  portion?: PublicPortion;
  portionModel?: PublicPortionModelV1;
  angledPortion?: PublicAngledPortionV1;
  servingCount?: number;
  kind: 'complete';
  dishId: string;
  dishRevisionId: string;
  categoryId: string;
  categoryName: string;
  name: string;
  description: string;
  price: { amount: string; currency: string };
  ingredients: Ingredient[];
  allergens: string[];
  // False when the published menu left allergens unreviewed (`allergens: null`), so diners see
  // "Allergens not confirmed" instead of an empty list that could read as "none".
  allergensConfirmed: boolean;
  dietary: DietaryValue[];
  images: { card: MenuImage; detail: MenuImage } | null;
};

export type Dish = IncompleteDish | CompleteDish;

export type MenuCategory = { categoryId: string; name: string; dishes: Dish[] };

export type Menu = {
  source: 'fixture' | 'published' | 'draft';
  // Visible label screens must show for non-published data, e.g. "Fixture data".
  notice: string | null;
  // Restaurant and menu identity, e.g. so Saved dishes are stored per restaurant (DIN-02).
  venueId: string;
  menuId: string;
  publicationRevisionId: string;
  menuRevisionId: string;
  restaurant: { name: string; logo: MenuImage | null };
  categories: MenuCategory[];
};

export type MenuLoadResult =
  | { status: 'ready'; menu: Menu }
  | { status: 'empty' | 'unavailable' | 'error' | 'offline' };

// DIN-03 adds a published-menu source behind this same interface.
export interface MenuSource {
  load(signal?: AbortSignal): Promise<MenuLoadResult>;
}
