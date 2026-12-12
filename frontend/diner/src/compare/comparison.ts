import { completeDishes } from '../menu/adapter';
import type { CompleteDish, Menu } from '../menu/types';
import { isSelectable, type PickerExclusions } from './picker';

export type CompareSide = 'first' | 'other';

export type Comparison = {
  comparisonId: string;
  // The dish Compare started from ("Keeping") is first; the picked dish is other.
  firstDishId: string;
  otherDishId: string;
};

export type CompareAction = 'start' | 'replace';

// Field names follow matrix v0.1h §3.1 for dish_compared. publication_revision_id is the menu's
// publication; per the TRK-01 rules the tracking layer lifts it into the event envelope.
export type DishComparedPayload = {
  publication_revision_id: string;
  comparison_id: string;
  compare_action: CompareAction;
  dish_id: string;
  dish_revision_id: string;
  other_dish_id: string;
  other_dish_revision_id: string;
  save_available: boolean;
};

// Generates comparison_id. The TRK-01 helper (newComparisonId) is passed in once it exists.
export type NewComparisonId = () => string;

function findComplete(menu: Menu, dishId: string): CompleteDish | undefined {
  return completeDishes(menu).find((d) => d.dishId === dishId);
}

// The kept dish and the single pick must be distinct, complete dishes from the displayed menu.
export function startComparison(
  menu: Menu,
  keptDishId: string,
  pickedDishIds: readonly string[],
  newId: NewComparisonId,
): Comparison | null {
  const [otherDishId] = pickedDishIds;
  if (
    !otherDishId ||
    pickedDishIds.length !== 1 ||
    keptDishId === otherDishId ||
    !findComplete(menu, keptDishId) ||
    !findComplete(menu, otherDishId)
  ) {
    return null;
  }
  return {
    comparisonId: newId(),
    firstDishId: keptDishId,
    otherDishId,
  };
}

const sides: readonly CompareSide[] = ['first', 'other'];

export function comparisonDishes(menu: Menu, comparison: Comparison) {
  const shown: { side: CompareSide; dish: CompleteDish }[] = [];
  for (const side of sides) {
    const id = comparison[`${side}DishId`];
    const dish = findComplete(menu, id);
    if (!dish || shown.some((entry) => entry.dish.dishId === id)) return [];
    shown.push({ side, dish });
  }
  return shown;
}

// The picker excludes every shown dish when replacing a side.
export function replaceExclusions({ firstDishId, otherDishId }: Comparison): PickerExclusions {
  return [firstDishId, otherDishId];
}

// Replacing changes the pair without starting a new comparison, so the ID is kept (TRK-01 plan;
// Zhiliang to confirm). An invalid replacement leaves the comparison unchanged.
export function replaceSide(
  menu: Menu,
  comparison: Comparison,
  side: CompareSide,
  replacementDishId: string,
): Comparison {
  const slot = `${side}DishId` as const;
  if (!comparison[slot] || !isSelectable(menu, replaceExclusions(comparison), replacementDishId))
    return comparison;
  return { ...comparison, [slot]: replacementDishId };
}

// The existing observation contract records a pair and preserves the comparison ID on replacement.
// Reports still count distinct start IDs so they also handle historical multi-pair results.
export function dishComparedPayloads(
  menu: Menu,
  comparison: Comparison,
  action: CompareAction,
  saveAvailable: boolean,
  replacedSide?: CompareSide,
): DishComparedPayload[] {
  const [anchor, ...candidates] = comparisonDishes(menu, comparison);
  if (!anchor) return [];
  return candidates
    .filter(({ side }) => action === 'start' || replacedSide === 'first' || replacedSide === side)
    .map(({ dish: other }) => ({
      publication_revision_id: menu.publicationRevisionId,
      comparison_id: comparison.comparisonId,
      compare_action: action,
      dish_id: anchor.dish.dishId,
      dish_revision_id: anchor.dish.dishRevisionId,
      other_dish_id: other.dishId,
      other_dish_revision_id: other.dishRevisionId,
      save_available: saveAvailable,
    }));
}
