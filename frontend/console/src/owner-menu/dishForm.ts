// FE-06.2: the Screen 9 Add/Edit Dish values, from either source, and what each save sends.
//
// - An extracted dish comes from the review session (OCR). Its values are proposals: ingredients
//   are "proposed", never "confirmed", and allergens are always "unknown" because extraction does
//   not produce allergen data. Saving sends only the changed fields as a review correction.
// - A manual dish is the owner's own draft. Saving replaces the full field snapshot (PUT).
//
// Missing currency uses the agreed USD pilot policy, not OCR evidence. An unknown allergen list
// is never "no allergens"; approval keeps the staff warning until allergens are confirmed.
import {
  type ApproveDishDraftRequest,
  type CandidateCorrectedFields,
  isVisionTranscribedWarning,
  type OwnerDishFields,
  OwnerDishFieldsSchema,
  type PublicMenuDietaryCode,
  type ReviewCandidateItemResponse,
  type SaveOwnerDishDraft,
} from '@peekaplate/contracts';
import type { DishDraft } from './api';
import { servingCountText, servingCountValue } from './servingCount';

export type ValueStatus = 'unknown' | 'proposed' | 'confirmed';
export type AllergenCode = OwnerDishFields['allergens']['items'][number];

export type DishForm = {
  origin: 'extracted' | 'manual';
  name: string;
  category: string;
  description: string;
  servingSize: string;
  priceAmount: string;
  priceCurrency: string;
  servingCount?: string;
  portionCalibration?: OwnerDishFields['portionCalibration'];
  ingredients: { status: ValueStatus; items: string[] };
  allergens: { status: ValueStatus; items: AllergenCode[] };
  dietary?: PublicMenuDietaryCode[];
  photoId: string | null;
  alternatePhoto?: OwnerDishFields['alternatePhoto'];
  // Editor-only AI markers; save commands persist review status, never these display tags.
  aiIng?: string[];
  descriptionIngredients?: string[];
  aiAlg?: string[];
  /** Word-match allergen suggestions and the ingredients that suggested each one. */
  allergenSources?: Record<string, string[]>;
  aiUsed?: boolean;
  // Extracted dishes only: where the values came from, kept visible next to the form.
  source: {
    extractionId: string;
    candidateId: string;
    reviewVersion: number;
    // The printed price as read ("8.50 / 12.50 CAD"), shown when no single amount was found.
    priceText: string | null;
    priceTextEdited?: boolean;
    currencyDefaulted?: boolean;
    // True when a vision model transcribed the menu photo without OCR.
    readByAi?: boolean;
    // Fields OCR could not read or the owner marked incomplete, highlighted on the form.
    uncertainFields: string[];
    rejected: boolean;
  } | null;
};

// A confirmation describes one serving and one source photo, never future edits of either.
export function invalidateChangedCalibration(previous: DishForm, next: DishForm): DishForm {
  return previous.servingSize !== next.servingSize ||
    previous.servingCount !== next.servingCount ||
    previous.photoId !== next.photoId
    ? { ...next, portionCalibration: null }
    : next;
}

export const STAFF_ALLERGY_LINE = 'For allergy questions, please ask the restaurant staff.';

// Preserve a known source currency; only an absent value uses the pilot default.
export const pilotPriceCurrency = (currency: string | null | undefined): string =>
  currency?.trim() || 'USD';

export function emptyManualDish(): DishForm {
  return {
    origin: 'manual',
    name: '',
    category: '',
    description: '',
    servingSize: '',
    priceAmount: '',
    priceCurrency: 'USD',
    servingCount: '',
    ingredients: { status: 'unknown', items: [] },
    allergens: { status: 'unknown', items: [] },
    photoId: null,
    source: null,
  };
}

const text = (value: string | null | undefined) => value ?? '';
const orNull = (value: string) => (value.trim() === '' ? null : value.trim());

// Typed aliases must identify the same allergen as the canonical code. Gluten can come from
// other grains, and generic shellfish can include molluscs, so neither identifies a supported code.
const ALLERGEN_ALIASES: Readonly<Record<string, AllergenCode>> = {
  milk: 'milk',
  dairy: 'milk',
  egg: 'egg',
  eggs: 'egg',
  fish: 'fish',
  crustacean: 'crustacean shellfish',
  crustaceans: 'crustacean shellfish',
  'crustacean shellfish': 'crustacean shellfish',
  nuts: 'nuts',
  nut: 'nuts',
  'tree nut': 'nuts',
  'tree nuts': 'nuts',
  peanut: 'peanut',
  peanuts: 'peanut',
  wheat: 'wheat',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  sesame: 'sesame',
};

/** The supported allergen code for what the owner typed, or null when there is none. */
export function allergenFromLabel(text: string): AllergenCode | null {
  const key = text.trim().toLowerCase().replace(/\s+/g, ' ');
  return Object.hasOwn(ALLERGEN_ALIASES, key) ? (ALLERGEN_ALIASES[key] ?? null) : null;
}

export const SUPPORTED_ALLERGENS_HINT =
  'Use milk, egg, fish, crustacean shellfish, nuts, peanut, wheat, soy or sesame.';

// Gluten and generic shellfish stay unmapped (see ALLERGEN_ALIASES), but the owner is told what to
// add instead of only seeing "not supported".
const GLUTEN_NOTE =
  'Gluten isn’t one of the supported allergens. If the dish contains wheat, add wheat. Barley, rye and oats aren’t listed yet.';
const SHELLFISH_NOTE =
  'Shellfish isn’t one of the supported allergens. For shrimp, crab or lobster, add crustacean shellfish. Clams, mussels, oysters and squid aren’t listed yet.';
const UNSUPPORTED_NOTES: Readonly<Record<string, string>> = {
  gluten: GLUTEN_NOTE,
  shellfish: SHELLFISH_NOTE,
  'shell fish': SHELLFISH_NOTE,
};

/** Why a typed allergen cannot be added, with what to add instead when there is a close one. */
export function unsupportedAllergenMessage(text: string): string {
  const key = text.trim().toLowerCase().replace(/\s+/g, ' ');
  return Object.hasOwn(UNSUPPORTED_NOTES, key)
    ? (UNSUPPORTED_NOTES[key] ?? '')
    : `“${text.trim()}” isn’t a supported allergen. ${SUPPORTED_ALLERGENS_HINT}`;
}

// Ingredients that point to an allergen with no supported code yet. They are never mapped to a
// code; the owner only sees a note so the dish can be described accurately.
const UNSUPPORTED_WORDS: ReadonlyArray<readonly [RegExp, (ingredient: string) => string]> = [
  [
    /\b(?:gluten|barley|rye|malt)\b/,
    (ingredient) =>
      `“${ingredient}” may contain gluten that isn’t wheat. Only wheat is a supported allergen; add it if the dish has wheat.`,
  ],
  [
    /\b(?:shellfish|clams?|mussels?|oysters?|scallops?|squid|calamari|octopus|cockles?|whelks?)\b/,
    (ingredient) =>
      `“${ingredient}” may be shellfish that isn’t a crustacean. Only crustacean shellfish (shrimp, crab, lobster) is supported.`,
  ],
];

// One spelling for matching: "Coconut-milk", "coconut_milk" and "Coconut  milk" read the same.
const wordsOf = (item: string) =>
  item
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[-_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Notes for ingredients that point to an allergen without a supported code. */
export function unsupportedAllergenNotes(ingredients: readonly string[]): string[] {
  const notes: string[] = [];
  for (const [words, note] of UNSUPPORTED_WORDS) {
    const ingredient = ingredients.find((item) => {
      const unqualified = stripExplicitExclusions(wordsOf(item)).replace(
        /\bcrustacean shellfish\b/g,
        '',
      );
      return words.test(unqualified);
    });
    if (ingredient) notes.push(note(ingredient));
  }
  return notes;
}

// Ingredient names that may contain a supported allergen (Jeffin, Nov 30). A whole-word match,
// no AI. Matches are suggestions only: the owner reviews them, and no match never means
// allergen-free. Plant milks, butters and flours name their real source first, so they are
// matched by that source instead (almond milk → nuts, soy milk → soy, barley flour → none).
// Generic "shellfish" and "gluten" stay unmapped for the same reason as ALLERGEN_ALIASES.
const PLANT =
  '(?<!\\b(?:coconut|oat|rice|soy|soya|almond|cashew|peanut|nut|seed|sunflower|apple|cocoa|cacao|shea|hemp|vegan|plant based) )';
const OTHER_GRAINS =
  '(?<!\\b(?:rice|corn|maize|almond|coconut|chickpea|gram|oat|buckwheat|barley|rye|sorghum|millet|teff|quinoa|amaranth|potato|tapioca|cassava|arrowroot|lentil|pea|bean|soy|soya|cauliflower) )';
const ALLERGEN_WORDS: ReadonlyArray<readonly [AllergenCode, RegExp]> = [
  [
    'milk',
    new RegExp(
      `${PLANT}\\b(?:milk|dairy|cream|butter|buttermilk|cheeses?|yogh?urts?|ghee|paneer|mozzarella|parmesan|cheddar|feta|ricotta|mascarpone|brie|gouda|halloumi|burrata|whey)\\b`,
    ),
  ],
  ['egg', /\b(?:eggs?|egg yolks?|mayonnaise|mayo|aioli|meringue)\b/],
  [
    'fish',
    /\b(?:fish|salmon|tuna|cod|anchov(?:y|ies)|sardines?|mackerel|trout|tilapia|halibut|haddock|snapper|sea bass|swordfish|catfish)\b/,
  ],
  [
    'crustacean shellfish',
    /\b(?:crustaceans?|shrimps?|prawns?|crabs?|lobsters?|crayfish|crawfish|langoustines?|scampi)\b/,
  ],
  [
    'nuts',
    /\b(?:nuts?|tree nuts?|almonds?|cashews?|walnuts?|pecans?|pistachios?|hazelnuts?|macadamias?|brazil nuts?|pine nuts?|praline|marzipan)\b/,
  ],
  ['peanut', /\b(?:peanuts?|groundnuts?)\b/],
  [
    'wheat',
    new RegExp(
      `${OTHER_GRAINS}\\b(?:wheat|spelt|flour|breads?|breadcrumbs?|panko|pasta|spaghetti|couscous|semolina|seitan|bulgur|sourdough|brioche|croutons?|baguette|naan|pita)\\b`,
    ),
  ],
  ['soy', /\b(?:soy|soya|soybeans?|tofu|edamame|tempeh|miso)\b/],
  ['sesame', /\b(?:sesame|tahini)\b/],
];

// Respect explicit exclusions without treating "lactose-free" as milk-free or
// generic gluten-free labeling as a contradiction of an explicitly named wheat source.
const RULED_OUT_ALIASES: Readonly<Record<string, readonly AllergenCode[]>> = {
  dairy: ['milk'],
  nut: ['nuts', 'peanut'],
  nuts: ['nuts', 'peanut'],
  shellfish: ['crustacean shellfish'],
};
const ANIMAL: readonly AllergenCode[] = ['milk', 'egg', 'fish', 'crustacean shellfish'];
const EXCLUSION_TERM = '(?:crustacean shellfish|tree nuts?|[a-z]+)';
const JOINER = /(?:, *(?:(?:and|or|nor) )?| (?:and|or|nor) )/;
const EXCLUSION_PREFIX = '(?:no|non|without|sans|zero|free of) ';
// A new exclusion starts another match, not another ingredient in the preceding list.
const NEXT_TERM = `${JOINER.source}(?!${EXCLUSION_PREFIX})${EXCLUSION_TERM}`;
const EXCLUSION_LIST = `(${EXCLUSION_TERM}(?:${NEXT_TERM})*)`;
const EXPLICIT_FREE = new RegExp('\\b' + EXCLUSION_LIST + ' free\\b(?! of\\b)', 'g');
const EXPLICIT_WITHOUT = new RegExp('\\b' + EXCLUSION_PREFIX + EXCLUSION_LIST + '\\b', 'g');
// "X and Y-free Z" usually reads "X and (Y-free Z)": "shrimp and gluten-free pasta", "tuna and
// egg-free mayo", "fish and gluten-free chips" all still contain X. So a "-free" list excludes the
// term written next to "free", and an earlier joined term only while it is a group name that is
// never itself a food ("gluten and dairy free"). Any food stays a possible allergen (MR-3).
// A leading "no/without X or Y" negates the whole list, as before.
const JOINABLE_FREE_TERMS: ReadonlySet<string> = new Set([
  'dairy',
  'gluten',
  'lactose',
  'tree nut',
  'tree nuts',
]);
function stripExplicitExclusions(words: string): string {
  return words
    .replace(EXPLICIT_FREE, (_match, list: string) => {
      const terms = list.split(JOINER);
      let keep = terms.length - 1;
      while (keep > 0) {
        const previous = terms[keep - 1] ?? '';
        if (!JOINABLE_FREE_TERMS.has(previous) || previous === terms.at(-1)) break;
        keep--;
      }
      return terms.slice(0, keep).join(' and ');
    })
    .replace(EXPLICIT_WITHOUT, '');
}

function excludedTerms(words: string): Set<string> {
  const excluded = new Set<string>();
  for (const match of words.matchAll(EXPLICIT_FREE)) {
    const terms = (match[1] ?? '').split(JOINER);
    for (let i = terms.length - 1; i >= 0; i--) {
      const term = terms[i] ?? '';
      if (i < terms.length - 1 && !JOINABLE_FREE_TERMS.has(term)) break;
      excluded.add(term);
    }
  }
  for (const match of words.matchAll(EXPLICIT_WITHOUT))
    for (const term of (match[1] ?? '').split(JOINER)) excluded.add(term);
  return excluded;
}

function ruledOut(words: string, excluded: ReadonlySet<string>): Set<AllergenCode> {
  const out = new Set<AllergenCode>(/\bvegan\b/.test(words) ? ANIMAL : []);
  for (const term of excluded) {
    if (Object.hasOwn(RULED_OUT_ALIASES, term)) {
      for (const code of RULED_OUT_ALIASES[term] ?? []) out.add(code);
    }
    for (const [code, pattern] of ALLERGEN_WORDS) if (pattern.test(term)) out.add(code);
    const code = allergenFromLabel(term);
    if (code) out.add(code);
  }
  return out;
}

/** Each supported allergen an ingredient name may contain, with the first ingredient naming it. */
export function allergensFromIngredients(
  ingredients: readonly string[],
): { allergen: AllergenCode; ingredient: string }[] {
  const found: { allergen: AllergenCode; ingredient: string }[] = [];
  const candidates = ingredients.flatMap((ingredient) => {
    const clauses = wordsOf(ingredient)
      .split(
        /[;.!?]+|\b(?:plus|alongside|served on|topped with|with)\b(?! (?:no|non|without|sans|zero|free of) )/,
      )
      .flatMap((clause) => {
        const phrase = clause.trim();
        // Split independent foods, but keep lists and chained modifiers with their noun.
        const lists = [...phrase.matchAll(EXPLICIT_WITHOUT)];
        const parts: string[] = [];
        let start = 0;
        for (const separator of phrase.matchAll(/, *(?:and )?| and /g)) {
          const at = separator.index;
          if (lists.some((m) => m.index < at && at < m.index + m[0].length)) continue;
          const before = phrase.slice(start, at);
          const next = at + separator[0].length;
          // A trailing exclusion qualifies the previous food. A leading -free modifier
          // still needs its noun, even across an Oxford comma or another adjective.
          if (lists.some((m) => m.index === next) || /\bfree$/.test(before)) continue;
          if (/\b(?:gluten|dairy|lactose)$/.test(before)) continue;
          if (separator[0] === ' and ' && /\btree nuts?$/.test(before)) continue;
          parts.push(before);
          start = next;
        }
        parts.push(phrase.slice(start));
        return parts;
      });
    return clauses.map((words) => {
      const excluded = excludedTerms(words);
      return { ingredient, words, excluded, excludedCodes: ruledOut(words, excluded) };
    });
  });
  for (const [allergen, pattern] of ALLERGEN_WORDS) {
    const match = candidates.find(({ words, excluded, excludedCodes }) => {
      if (allergen === 'wheat' && excluded.has('gluten') && !/\b(?:wheat|spelt)\b/.test(words))
        return false;
      if (
        allergen === 'milk' &&
        /\b(?:vegan|plant based|(?:soy|oat|rice|almond|cashew|coconut) (?:milk|cream|cheddar|cheese|butter))\b/.test(
          words,
        ) &&
        !/\b(?:whey|milk protein)\b/.test(words)
      )
        return false;
      return pattern.test(words) && !excludedCodes.has(allergen);
    });
    if (match) found.push({ allergen, ingredient: match.ingredient });
  }
  return found;
}

/**
 * Drops word-match allergen suggestions whose source ingredients are all gone (Sai, #299 review).
 * Only unreviewed suggestions with a recorded source are dropped; allergens the owner typed, AI
 * suggestions and reviewed allergens stay. Pending text supports proposals without becoming a
 * saved source.
 */
export function pruneStaleAllergens(
  allergens: { alg: string[]; aiAlg: string[]; sources: Readonly<Record<string, string[]>> },
  ingredients: readonly string[],
  pendingAllergenCodes: readonly string[] = [],
): { alg: string[]; aiAlg: string[]; sources: Record<string, string[]> } {
  const sources: Record<string, string[]> = {};
  const stale = new Set<string>();
  for (const code of new Set([...Object.keys(allergens.sources), ...pendingAllergenCodes])) {
    if (!allergens.aiAlg.includes(code)) continue;
    const left = ingredients.filter((item) =>
      allergensFromIngredients([item]).some((match) => match.allergen === code),
    );
    if (left.length) sources[code] = left;
    else if (!pendingAllergenCodes.includes(code)) stale.add(code);
  }
  return {
    alg: allergens.alg.filter((code) => !stale.has(code)),
    aiAlg: allergens.aiAlg.filter((code) => !stale.has(code)),
    sources,
  };
}

// Ingredients named in a dish's own description (Jeffin, Nov 29): the menu scan sometimes lists
// only some of them. A plain text split, no AI. Ignore a whole clause if it contains a negation,
// a choice, or a priced add-on, since the qualifier can apply to multiple joined ingredients.
// Results are proposals the owner reviews; they never confirm or rule out an ingredient.
const JOINS = /,|\/|\s+(?:and|&|with|w\/|on|over|in|into|plus|atop|alongside)\s+/i;
const LEADING =
  /^(?:and|with|a|an|the|some|our|fresh(?:ly)? made|served|topped|tossed|finished|drizzled|garnished|sprinkled|glazed|choice of|your choice of)\s+/i;
const SKIP =
  /\b(?:no|not|without|free|optional|optionally|or|add|added|extra|sub|substitute|ask|available|request|choice|side|sides)\b|[\d$€£¥₹+%]/i;
// A part that is only a serving word ("Served on sourdough" leaves "Served").
const FILLER_ONLY =
  /^(?:served|topped|tossed|finished|drizzled|garnished|sprinkled|glazed|made|cooked|baked)$/i;
const MAX_WORDS = 4;
const MAX_FROM_DESCRIPTION = 20;

export function ingredientsFromDescription(
  description: string,
  existing: readonly string[] = [],
): string[] {
  const known = existing.map((item) => item.trim().toLowerCase()).filter(Boolean);
  const overlaps = (a: string, b: string) =>
    a === b || ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `);
  const found: string[] = [];
  // A colon or line break can connect a qualifier to its list (for example, optional toppings).
  for (const sentence of description.normalize('NFKC').split(/[.;!?]+/)) {
    if (SKIP.test(sentence)) continue;
    const ingredients = sentence.replace(/^\s*(?:ingredients?|contains)\s*:\s*/i, '');
    const parts = ingredients.split(JOINS);
    if (parts.length < 2) continue;
    for (const raw of parts) {
      let part = raw.trim();
      for (let previous = ''; previous !== part; ) {
        previous = part;
        part = part.replace(LEADING, '').trim();
      }
      // "Sourdough loaf served with butter" leaves "Sourdough loaf served": drop the serving word.
      part = part
        .replace(/\s+(?:served|topped|tossed|finished|drizzled|garnished|sprinkled|glazed)$/i, '')
        .replace(/^[-–—*•'"\s]+|[-–—*•'"\s]+$/g, '');
      const key = part.toLowerCase();
      if (
        part.length < 2 ||
        part.length > 40 ||
        part.split(/\s+/).length > MAX_WORDS ||
        FILLER_ONLY.test(part) ||
        [...known, ...found.map((item) => item.toLowerCase())].some((item) => overlaps(item, key))
      )
        continue;
      found.push(part);
      if (found.length >= MAX_FROM_DESCRIPTION) return found;
    }
  }
  return found;
}

function descriptionProposals(item: ReviewCandidateItemResponse): string[] {
  if (item.review.editedFields.includes('ingredients')) return [];
  const scanned = item.effective.ingredients ?? [];
  return ingredientsFromDescription(item.effective.description ?? '', scanned).slice(
    0,
    Math.max(0, 80 - scanned.length),
  );
}

// Screen 9 prefilled from one OCR candidate in the review session.
export function dishFromReviewItem(
  extractionId: string,
  item: ReviewCandidateItemResponse,
): DishForm {
  const { effective, review } = item;
  const scanned = effective.ingredients ?? [];
  const fromDescription = descriptionProposals(item);
  const ingredients =
    scanned.length || fromDescription.length ? [...scanned, ...fromDescription] : null;
  const uncertain = new Set<string>(review.incompleteFields);
  if (!effective.category) uncertain.add('category');
  if (!effective.description) uncertain.add('description');
  if (effective.price_amount === null) uncertain.add('price_amount');
  if (ingredients === null || ingredients.length === 0) uncertain.add('ingredients');
  return {
    origin: 'extracted',
    name: effective.name,
    category: text(effective.category),
    description: text(effective.description),
    servingSize: text(effective.serving_size),
    priceAmount: text(effective.price_amount),
    priceCurrency: pilotPriceCurrency(effective.price_currency),
    servingCount: servingCountText(
      effective.serving_count,
      effective.serving_size,
      effective.portion_calibration,
    ),
    ...(effective.portion_calibration !== undefined
      ? { portionCalibration: effective.portion_calibration }
      : {}),
    ingredients:
      ingredients && ingredients.length > 0
        ? { status: 'proposed', items: [...ingredients] }
        : { status: 'unknown', items: [] },
    // Tagged like other suggestions so the owner sees which ones came from the description.
    ...(fromDescription.length > 0 && {
      aiIng: fromDescription,
      descriptionIngredients: fromDescription,
    }),
    // Only an explicit owner correction can add these; extraction never supplies them.
    allergens: effective.allergens ?? { status: 'unknown', items: [] },
    ...(effective.allergens?.status === 'proposed' && {
      aiAlg: [...effective.allergens.items],
      aiUsed: true,
    }),
    ...(effective.dietary !== undefined && { dietary: [...effective.dietary] }),
    photoId: effective.photo_id ?? null,
    ...(effective.alternate_photo !== undefined && { alternatePhoto: effective.alternate_photo }),
    source: {
      extractionId,
      candidateId: review.candidateId,
      reviewVersion: review.version,
      priceText: effective.price_text ?? null,
      ...(effective.price_text != null &&
        effective.price_text !== item.candidate.original.price_text && {
          priceTextEdited: true,
        }),
      ...(!effective.price_currency && { currencyDefaulted: true }),
      ...(item.candidate.original.review_warnings.some(isVisionTranscribedWarning) && {
        readByAi: true,
      }),
      uncertainFields: [...uncertain],
      rejected: review.reviewStatus === 'rejected',
    },
  };
}

// Screen 9 for a saved manual draft (resume). Uses the stored field snapshot when it is valid.
export function dishFromManualDraft(draft: DishDraft): DishForm {
  const stored = OwnerDishFieldsSchema.safeParse(draft.manual_fields ?? {});
  const fields: OwnerDishFields = stored.success
    ? stored.data
    : OwnerDishFieldsSchema.parse({
        name: draft.name,
        category: draft.category,
        description: draft.description,
      });
  return {
    origin: 'manual',
    name: text(fields.name),
    category: text(fields.category),
    description: text(fields.description),
    servingSize: text(fields.servingSize),
    priceAmount: text(fields.priceAmount),
    priceCurrency: pilotPriceCurrency(fields.priceCurrency),
    servingCount: servingCountText(
      fields.servingCount,
      fields.servingSize,
      fields.portionCalibration,
    ),
    ...(fields.portionCalibration !== undefined
      ? { portionCalibration: fields.portionCalibration }
      : {}),
    ingredients: { status: fields.ingredients.status, items: [...fields.ingredients.items] },
    allergens: { status: fields.allergens.status, items: [...fields.allergens.items] },
    // A saved list that is still only proposed reopens tagged and needing review; which items
    // were suggested is not stored, so every item in that list is treated as a suggestion.
    ...(fields.ingredients.status === 'proposed' && { aiIng: [...fields.ingredients.items] }),
    ...(fields.allergens.status === 'proposed' && { aiAlg: [...fields.allergens.items] }),
    ...((fields.ingredients.status === 'proposed' || fields.allergens.status === 'proposed') && {
      aiUsed: true,
    }),
    ...(fields.dietary !== undefined && { dietary: [...fields.dietary] }),
    photoId: fields.photoId,
    ...(fields.alternatePhoto !== undefined && { alternatePhoto: fields.alternatePhoto }),
    source: null,
  };
}

/**
 * The form reloaded after a save (for example Save photo and generate 2.5D), with the editor's
 * suggestion markers kept for items that are still saved as proposed (Sai, #299 review). Saving
 * never confirms a suggestion, and items the owner already reviewed stay reviewed.
 */
export function keepSuggestionMarkers(previous: DishForm, restored: DishForm): DishForm {
  const ingProposed = restored.ingredients.status === 'proposed';
  const algProposed = restored.allergens.status === 'proposed';
  // Markers the editor never set fall back to the reloaded form's own (description items for a
  // scanned dish, the whole proposed list for a saved draft).
  const still = (marked: readonly string[], items: readonly string[], proposed: boolean) =>
    proposed ? marked.filter((item) => items.includes(item)) : [];
  const aiIng = still(
    previous.aiIng ?? restored.aiIng ?? [],
    restored.ingredients.items,
    ingProposed,
  );
  const aiAlg = still(
    previous.aiAlg ?? restored.aiAlg ?? [],
    restored.allergens.items,
    algProposed,
  );
  const sources = Object.fromEntries(
    Object.entries(previous.allergenSources ?? {}).filter(([code]) => aiAlg.includes(code)),
  );
  const descriptionIngredients = (previous.descriptionIngredients ?? []).filter((item) =>
    aiIng.includes(item),
  );
  return {
    ...restored,
    aiIng,
    aiAlg,
    ...(Object.keys(sources).length > 0 && { allergenSources: sources }),
    ...(descriptionIngredients.length > 0 && { descriptionIngredients }),
    aiUsed: Boolean(previous.aiUsed || restored.aiUsed),
  };
}

// An "unknown" list is always empty, whatever was typed before the owner switched it to unknown.
function list<T>(value: { status: ValueStatus; items: T[] }) {
  return {
    status: value.status,
    items: value.status === 'unknown' ? [] : [...new Set(value.items)],
  };
}

// PUT /drafts/:draftId body for a manual dish. Fields may be incomplete while saving.
export function manualSaveCommand(
  form: DishForm,
  expectedVersion: number,
  commandId: string,
): SaveOwnerDishDraft {
  if (form.origin !== 'manual') throw new Error('Only manual dishes are saved as drafts');
  return {
    commandId,
    expectedVersion,
    fields: {
      name: orNull(form.name),
      category: orNull(form.category),
      description: orNull(form.description),
      servingSize: orNull(form.servingSize),
      priceAmount: orNull(form.priceAmount),
      priceCurrency: pilotPriceCurrency(form.priceCurrency).toUpperCase(),
      ingredients: list(form.ingredients),
      allergens: list(form.allergens),
      ...(form.dietary !== undefined ? { dietary: form.dietary } : {}),
      photoId: form.photoId,
      ...(form.alternatePhoto !== undefined ? { alternatePhoto: form.alternatePhoto } : {}),
      ...(form.servingCount !== undefined
        ? { servingCount: servingCountValue(form.servingCount) }
        : {}),
      ...(form.portionCalibration !== undefined
        ? { portionCalibration: form.portionCalibration }
        : {}),
    },
  };
}

// The review correction for an extracted dish: only fields that differ from the current effective
// values, or null when nothing changed (no request is sent then).
export function reviewCorrection(
  item: ReviewCandidateItemResponse,
  form: DishForm,
): CandidateCorrectedFields | null {
  const effective = item.effective;
  const corrected: CandidateCorrectedFields = {};
  const servingCount = servingCountValue(form.servingCount ?? '');
  if (servingCount !== (effective.serving_count ?? null)) corrected.serving_count = servingCount;
  const name = form.name.trim();
  if (name !== '' && name !== effective.name) corrected.name = name;
  const compare = <K extends 'description' | 'category' | 'price_amount' | 'price_currency'>(
    key: K,
    value: string | null,
  ) => {
    if (value !== (effective[key] ?? null)) corrected[key] = value;
  };
  compare('description', orNull(form.description));
  compare('category', orNull(form.category));
  compare('price_amount', orNull(form.priceAmount));
  compare('price_currency', pilotPriceCurrency(form.priceCurrency).toUpperCase());
  const ingredients =
    form.ingredients.status === 'unknown' ? null : [...new Set(form.ingredients.items)];
  const before = effective.ingredients ?? null;
  // An explicit review can reject every proposal while retaining the original scanned list.
  // Write that decision so a later edit does not regenerate the discarded proposals.
  if (
    JSON.stringify(ingredients) !== JSON.stringify(before) ||
    (!form.aiIng?.length && descriptionProposals(item).length > 0)
  ) {
    corrected.ingredients = ingredients;
  }
  if (orNull(form.servingSize) !== (effective.serving_size ?? null))
    corrected.serving_size = orNull(form.servingSize);
  const allergens = list(form.allergens);
  if (
    JSON.stringify(allergens) !==
    JSON.stringify(effective.allergens ?? { status: 'unknown', items: [] })
  )
    corrected.allergens = allergens;
  if (
    form.dietary !== undefined &&
    JSON.stringify(form.dietary) !== JSON.stringify(effective.dietary ?? [])
  )
    corrected.dietary = form.dietary;
  if (form.photoId !== (effective.photo_id ?? null)) corrected.photo_id = form.photoId;
  if (
    form.alternatePhoto !== undefined &&
    (form.alternatePhoto?.photoId !== effective.alternate_photo?.photoId ||
      form.alternatePhoto?.sourcePhotoId !== effective.alternate_photo?.sourcePhotoId)
  )
    corrected.alternate_photo = form.alternatePhoto;
  if (
    form.portionCalibration !== undefined &&
    JSON.stringify(form.portionCalibration) !==
      JSON.stringify(effective.portion_calibration ?? null)
  )
    corrected.portion_calibration = form.portionCalibration;
  return Object.keys(corrected).length === 0 ? null : corrected;
}

export type ApprovalIssue = 'name' | 'category' | 'price' | 'currency' | 'rejected';

// What blocks owner verification. Name, category, price and currency are required; ingredients and
// allergens may stay unknown (diners then see the staff line instead of a list).
export function approvalIssues(form: DishForm): ApprovalIssue[] {
  const issues: ApprovalIssue[] = [];
  if (form.source?.rejected) issues.push('rejected');
  if (form.name.trim() === '') issues.push('name');
  if (form.category.trim() === '') issues.push('category');
  if (!/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/.test(form.priceAmount.trim())) issues.push('price');
  if (!/^[A-Z]{3}$/.test(pilotPriceCurrency(form.priceCurrency).toUpperCase()))
    issues.push('currency');
  return issues;
}

// What diners will be told about allergens if this dish is approved as it stands.
export function allergenOutcome(form: DishForm): { label: string; staffWarning: boolean } {
  if (form.allergens.status !== 'confirmed')
    return { label: 'Allergens not confirmed', staffWarning: true };
  if (form.allergens.items.length === 0)
    return { label: 'Confirmed: no listed allergens', staffWarning: true };
  return { label: `Contains: ${form.allergens.items.join(', ')}`, staffWarning: true };
}

// The approve body. Extracted dishes also bind the review session and its current version.
export function approveSavedReviewCommand(
  item: ReviewCandidateItemResponse,
  form: DishForm,
  draftVersion: number,
  commandId: string,
): ApproveDishDraftRequest {
  if (reviewCorrection(item, form))
    throw new Error('Save your changes and reload the draft before approval');
  return approveCommand(form, draftVersion, commandId);
}

export function approveCommand(
  form: DishForm,
  draftVersion: number,
  commandId: string,
): ApproveDishDraftRequest {
  return {
    commandId,
    expectedVersion: 0,
    expectedDraftVersion: draftVersion,
    confirmed: true,
    ...(form.source
      ? { extractionId: form.source.extractionId, expectedReviewVersion: form.source.reviewVersion }
      : {}),
  };
}
