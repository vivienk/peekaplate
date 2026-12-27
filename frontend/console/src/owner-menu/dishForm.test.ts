import { describe, expect, it } from 'vitest';
import {
  allergenFromLabel,
  allergenOutcome,
  allergensFromIngredients,
  approvalIssues,
  approveCommand,
  approveSavedReviewCommand,
  type DishForm,
  dishFromManualDraft,
  dishFromReviewItem,
  emptyManualDish,
  ingredientsFromDescription,
  invalidateChangedCalibration,
  keepSuggestionMarkers,
  manualSaveCommand,
  pruneStaleAllergens,
  reviewCorrection,
  unsupportedAllergenMessage,
  unsupportedAllergenNotes,
} from './dishForm';
import { EXTRACTION_ID, reviewSession } from './fixtures.test-helpers';
import { calibrationPhotoId, confirmedCalibration } from './portionCalibration.test-helpers';

const firstItem = () => {
  const item = reviewSession().items[0];
  if (!item) throw new Error('fixture has no candidates');
  return item;
};

it('binds the optional captured photo to the original in both draft save paths', () => {
  const sourcePhotoId = '00000000-0000-4000-8000-000000000011';
  const photoId = '00000000-0000-4000-8000-000000000012';
  const alternatePhoto = { photoId, sourcePhotoId };
  const commandId = '00000000-0000-4000-8000-000000000013';
  const manual = { ...emptyManualDish(), photoId: sourcePhotoId, alternatePhoto };
  const fields = manualSaveCommand(manual, 1, commandId).fields;
  expect(fields).toMatchObject({ photoId: sourcePhotoId, alternatePhoto });
  expect(
    dishFromManualDraft({ manual_fields: fields } as Parameters<typeof dishFromManualDraft>[0]),
  ).toMatchObject({ photoId: sourcePhotoId, alternatePhoto });
  expect(
    manualSaveCommand({ ...manual, alternatePhoto: null }, 2, commandId).fields.alternatePhoto,
  ).toBeNull();

  const item = firstItem();
  item.effective.photo_id = sourcePhotoId;
  const extracted = dishFromReviewItem(EXTRACTION_ID, item);
  expect(reviewCorrection(item, { ...extracted, alternatePhoto })).toMatchObject({
    alternate_photo: alternatePhoto,
  });
  item.effective.alternate_photo = alternatePhoto;
  const reopened = dishFromReviewItem(EXTRACTION_ID, item);
  expect(reopened).toMatchObject({ photoId: sourcePhotoId, alternatePhoto });
  expect(reviewCorrection(item, reopened)?.alternate_photo).toBeUndefined();
  expect(reviewCorrection(item, { ...reopened, alternatePhoto: null })).toMatchObject({
    alternate_photo: null,
  });
});

describe('dishFromReviewItem', () => {
  it('defaults an unread currency to the USD pilot policy without claiming OCR evidence', () => {
    const item = firstItem();
    item.effective.price_currency = null;
    const form = dishFromReviewItem(EXTRACTION_ID, item);
    expect(form.priceCurrency).toBe('USD');
    expect(form.source).toMatchObject({ currencyDefaulted: true });
    expect(reviewCorrection(item, form)).toMatchObject({ price_currency: 'USD' });
    expect(firstItem().effective.price_currency).toBe('CAD');
    expect(emptyManualDish().priceCurrency).toBe('USD');
    const manual = emptyManualDish();
    manual.priceCurrency = '';
    expect(
      manualSaveCommand(manual, 0, '00000000-0000-4000-8000-000000000001').fields.priceCurrency,
    ).toBe('USD');
    expect(approvalIssues(manual)).not.toContain('currency');
    manual.priceCurrency = 'not-a-code';
    expect(approvalIssues(manual)).toContain('currency');
  });
  it('prefills Screen 9 from OCR and keeps unread values unknown', () => {
    // Garden Soup: two printed prices ("8.50 / 12.50 CAD"), so no single amount, and no ingredients.
    const form = dishFromReviewItem(EXTRACTION_ID, firstItem());
    expect(form).toMatchObject({
      origin: 'extracted',
      name: 'Garden Soup',
      category: 'FOOD',
      priceAmount: '',
      priceCurrency: 'CAD',
      ingredients: { status: 'unknown', items: [] },
      allergens: { status: 'unknown', items: [] },
    });
    expect(form.source?.priceText).toBe('8.50 / 12.50 CAD');
    expect(form.source?.readByAi).toBeUndefined();
    expect(form.source?.uncertainFields).toEqual(
      expect.arrayContaining(['price_amount', 'ingredients', 'description']),
    );
  });

  it('marks vision-model transcribed drafts with readByAi while leaving OCR drafts unmarked', () => {
    const ocr = dishFromReviewItem(EXTRACTION_ID, firstItem());
    expect(ocr.source?.readByAi).toBeUndefined();

    const visionItem = firstItem();
    visionItem.candidate.original.review_warnings = [
      'Transcribed by a vision model without OCR: name, price, description and ingredients are unverified, and boxes are approximate model proposals.',
    ];
    const vision = dishFromReviewItem(EXTRACTION_ID, visionItem);
    expect(vision.source?.readByAi).toBe(true);
    expect(vision.source?.priceText).toBe('8.50 / 12.50 CAD');

    visionItem.effective.price_text = 'Owner corrected it to 9.50 CAD';
    expect(dishFromReviewItem(EXTRACTION_ID, visionItem).source).toMatchObject({
      priceText: 'Owner corrected it to 9.50 CAD',
      priceTextEdited: true,
    });

    visionItem.effective.price_text = null;
    expect(dishFromReviewItem(EXTRACTION_ID, visionItem).source?.priceText).toBeNull();
  });

  it('marks OCR ingredients as proposed, never confirmed, and never adds allergens', () => {
    const item = firstItem();
    const withIngredients = {
      ...item,
      effective: { ...item.effective, ingredients: ['Carrot', 'Leek'] },
    };
    const form = dishFromReviewItem(EXTRACTION_ID, withIngredients);
    expect(form.ingredients).toEqual({ status: 'proposed', items: ['Carrot', 'Leek'] });
    expect(form.allergens).toEqual({ status: 'unknown', items: [] });
  });

  it('adds the description ingredients the scan missed, as proposals for review', () => {
    const item = firstItem();
    const form = dishFromReviewItem(EXTRACTION_ID, {
      ...item,
      effective: {
        ...item.effective,
        description: 'Roasted carrot, leek and potato with fresh thyme.',
        ingredients: ['Carrot'],
      },
    });
    expect(form.ingredients).toEqual({
      status: 'proposed',
      // "Roasted carrot" repeats the scanned Carrot, so it is not added again.
      items: ['Carrot', 'leek', 'potato', 'fresh thyme'],
    });
    expect(form.aiIng).toEqual(['leek', 'potato', 'fresh thyme']);
    expect(form.allergens).toEqual({ status: 'unknown', items: [] });
  });

  it('fills unknown ingredients from the description, and stops once the owner edited them', () => {
    const item = firstItem();
    const described = {
      ...item,
      effective: { ...item.effective, description: 'Basil pesto with cherry tomatoes' },
    };
    expect(dishFromReviewItem(EXTRACTION_ID, described).ingredients).toEqual({
      status: 'proposed',
      items: ['Basil pesto', 'cherry tomatoes'],
    });
    const edited = {
      ...described,
      review: { ...described.review, editedFields: ['ingredients' as const] },
      effective: { ...described.effective, ingredients: ['Basil pesto'] },
    };
    const form = dishFromReviewItem(EXTRACTION_ID, edited);
    expect(form.ingredients.items).toEqual(['Basil pesto']);
    expect(form.aiIng).toBeUndefined();
  });
});

describe('allergensFromIngredients', () => {
  const codes = (items: string[]) => allergensFromIngredients(items).map((f) => f.allergen);

  it('finds each supported allergen an ingredient names, with the first ingredient naming it', () => {
    expect(
      allergensFromIngredients(['Cheddar cheese', 'Butter', 'Shrimp', 'Soy sauce', 'Sesame seeds']),
    ).toEqual([
      { allergen: 'milk', ingredient: 'Cheddar cheese' },
      { allergen: 'crustacean shellfish', ingredient: 'Shrimp' },
      { allergen: 'soy', ingredient: 'Soy sauce' },
      { allergen: 'sesame', ingredient: 'Sesame seeds' },
    ]);
    expect(
      codes(['Poached eggs', 'Mayo', 'Salmon', 'Toasted almonds', 'Peanuts', 'Sourdough bread']),
    ).toEqual(['egg', 'fish', 'nuts', 'peanut', 'wheat']);
  });

  it('matches plant milks, butters and flours by their real source only', () => {
    expect(codes(['Coconut milk', 'Oat milk', 'Rice flour', 'Corn flour'])).toEqual([]);
    expect(codes(['Almond milk'])).toEqual(['nuts']);
    expect(codes(['Soy milk'])).toEqual(['soy']);
    expect(codes(['Peanut butter'])).toEqual(['peanut']);
  });

  it('does not match words that only contain an allergen name', () => {
    expect(
      codes(['Eggplant', 'Coconut', 'Nutmeg', 'Butternut squash', 'Codium', 'Crabapple']),
    ).toEqual([]);
  });

  it('leaves generic shellfish and gluten unmapped and finds nothing in an empty list', () => {
    expect(codes(['Shellfish', 'Gluten'])).toEqual([]);
    expect(codes([])).toEqual([]);
  });
});

describe('allergen qualifiers in descriptions', () => {
  it('scopes qualifiers to their ingredient phrase', () => {
    const codes = (text: string) => allergensFromIngredients([text]).map((f) => f.allergen);
    expect(codes('Salmon with vegan mayo')).toEqual(['fish']);
    expect(codes('Vegan mayo served on salmon')).toEqual(['fish']);
    expect(codes('Vegan mayo. Salmon alongside cheese')).toEqual(['milk', 'fish']);
    expect(codes('Dairy-free cheese plus butter')).toEqual(['milk']);
    expect(codes('Egg-free mayo topped with eggs')).toEqual(['egg']);
    expect(codes('Porridge with oat milk and butter')).toEqual(['milk']);
    expect(codes('Vegan mayo, salmon and cheddar cheese')).toEqual(['milk', 'fish']);
    expect(codes('Egg and dairy free mayo with sesame')).toEqual(['egg', 'sesame']);
    expect(codes('Mayo without egg or dairy with salmon')).toEqual(['fish']);
  });
});

describe('allergensFromIngredients: review counterexamples (Sai, #299)', () => {
  const codes = (items: string[]) => allergensFromIngredients(items).map((f) => f.allergen);

  it('does not suggest an allergen the ingredient name rules out', () => {
    expect(codes(['barley flour'])).toEqual([]);
    expect(codes(['coconut-milk'])).toEqual([]);
    expect(codes(['wheat-free flour'])).toEqual([]);
    expect(codes(['egg-free mayo'])).toEqual([]);
    expect(codes(['Gluten and dairy free bread'])).toEqual([]);
    expect(codes(['Gluten, dairy and tree nuts free brownie'])).toEqual([]);
    expect(codes(['Mayo without egg or dairy'])).toEqual([]);
    expect(codes(['Gluten and dairy free wheat starch'])).toEqual(['wheat']);
    expect(codes(['Constructor-free tahini'])).toEqual(['sesame']);
    expect(codes(['Gluten free bread', 'Dairy-free cheese', 'No nuts', 'Vegan mayo'])).toEqual([]);
    expect(codes(['Rice_flour', 'Oat / milk'])).toEqual([]);
  });

  it('still suggests the allergens a qualifier does not rule out', () => {
    expect(codes(['Egg-free brioche'])).toEqual(['wheat']);
    expect(codes(['Spelt flour'])).toEqual(['wheat']);
    expect(codes(['Free-range eggs'])).toEqual(['egg']);
    expect(codes(['Gluten-free wheat starch'])).toEqual(['wheat']);
    expect(codes(['Lactose-free milk'])).toEqual(['milk']);
    expect(codes(['Plant-based cheddar cheese'])).toEqual([]);
  });

  it('excludes only the term next to free/no, not an earlier food joined by and/or (MR-3)', () => {
    // A "-free" qualifier binds to the term written next to it: these dishes still contain X.
    expect(codes(['shrimp and gluten-free pasta'])).toEqual(['crustacean shellfish']);
    expect(codes(['tuna and egg-free mayo'])).toEqual(['fish']);
    expect(codes(['shrimp or dairy-free sauce'])).toEqual(['crustacean shellfish']);
    expect(codes(['Fish and gluten-free chips'])).toEqual(['fish']);
    // Egg, milk and fish are also foods, so a joined "-free" list may not rule them out; the
    // owner removes an unneeded suggestion, while a missed allergen is not recoverable.
    expect(codes(['Egg and dairy free mayo'])).toEqual(['egg']);
    expect(codes(['Milk or egg free glaze'])).toEqual(['milk']);
    expect(codes(['Egg and tree nuts free mayo'])).toEqual(['egg']);
    expect(codes(['Egg or crustacean shellfish free glaze'])).toEqual(['egg']);
    expect(codes(['Egg and dairy free tahini'])).toEqual(['egg', 'sesame']);
  });

  it('keeps single and leading exclusions working (MR-3 regressions, #312 cases)', () => {
    expect(codes(['gluten-free pasta'])).toEqual([]);
    expect(codes(['dairy-free cheese'])).toEqual([]);
    expect(codes(['no nuts'])).toEqual([]);
    expect(codes(['nut-free brownie'])).toEqual([]);
    expect(codes(['Shrimp with no nuts'])).toEqual(['crustacean shellfish']);
    expect(codes(['Mayo without egg or dairy with salmon'])).toEqual(['fish']);
    expect(codes(['Pasta without cheese and eggs'])).toEqual(['wheat']);
  });

  it('suggests each supported allergen when its own name is the ingredient', () => {
    for (const code of [
      'milk',
      'egg',
      'fish',
      'crustacean shellfish',
      'nuts',
      'peanut',
      'wheat',
      'soy',
      'sesame',
    ])
      expect(codes([code])).toEqual([code]);
  });

  it.each([
    'Gluten-free, dairy-free, and egg-free pasta',
    'Dairy-free, gluten-free, and egg-free milk',
    'Gluten-free, vegan pasta',
    'Soy-free, organic tofu',
    'Gluten-free, dairy and egg-free pasta',
    'Dairy-free, crustacean shellfish-free cheese',
    'Pasta with no gluten',
    'Bread with zero gluten',
    'Mayo with no egg',
    'Cheese with no dairy',
    'Pasta, free of gluten',
    'Mayo, without egg',
    'Cheese, without dairy',
  ])('keeps qualifiers attached to the food in %s', (ingredient) => {
    expect(codes([ingredient])).toEqual([]);
  });
  it.each([
    'Mayo, without gluten, without egg',
    'Cheese, without gluten, free of dairy',
    'Cheese, without egg, no dairy',
    'Without gluten, without clams',
  ])('recognizes consecutive exclusions in %s', (ingredient) => {
    expect(codes([ingredient])).toEqual([]);
    expect(unsupportedAllergenNotes([ingredient])).toEqual([]);
  });
  describe('reviewed exclusion boundaries', () => {
    it.each([
      ['Gluten-free, dairy-free pasta', []],
      ['Gluten-free and dairy-free pasta', []],
      ['Egg-free and dairy-free mayo', []],
      ['Dairy-free, gluten-free milk', []],
      ['Egg and egg-free mayo without dairy', ['egg']],
      ['Cheese, gluten-free pasta without dairy', ['milk']],
      ['Egg, pasta free of egg', ['egg', 'wheat']],
      ['Shrimp and bread free of shellfish', ['crustacean shellfish', 'wheat']],
      ['Pasta, rice without gluten', ['wheat']],
      ['Tree nuts, gluten-free pasta', ['nuts']],
    ])('scopes qualifiers in %s', (ingredient, expected) => {
      expect(codes([ingredient])).toEqual(expected);
    });

    it.each([
      'Without clams, mussels and gluten-free pasta',
      'Without clams and mussels and gluten-free pasta',
    ])('preserves the excluded list in %s', (ingredient) => {
      expect(unsupportedAllergenNotes([ingredient])).toEqual([]);
    });
  });
  describe('Phase 1.2: supported allergen exclusion scope (A1-A25)', () => {
    it.each([
      ['A1', 'Egg with egg-free mayo', ['egg']],
      ['A2', 'Egg-free mayo with egg', ['egg']],
      ['A3', 'Egg and egg-free mayo', ['egg']],
      ['A4', 'Shrimp with shellfish-free sauce', ['crustacean shellfish']],
      ['A5', 'Cheese with dairy-free sauce', ['milk']],
      ['A6', 'Almonds with nut-free topping', ['nuts']],
      ['A7', 'Pasta and gluten-free sauce', ['wheat']],
      ['A8', 'Bread with gluten-free dip', ['wheat']],
      ['A9', 'Gluten-free pasta with regular pasta', ['wheat']],
      ['A10', 'Oat milk with butter', ['milk']],
      ['A11', 'Almond butter and cheddar', ['milk', 'nuts']],
      ['A12', 'Egg with egg-free mayo and egg', ['egg']],
      ['A14', 'Egg-free mayo', []],
      ['A15', 'Coconut milk', []],
      ['A16', 'Oat milk', []],
      ['A17', 'Almond butter', ['nuts']],
      ['A18', 'Dairy-free cheese', []],
      ['A19', 'Gluten-free bread', []],
      ['A20', 'Gluten-free wheat starch', ['wheat']],
      ['A21', 'Lactose-free milk', ['milk']],
      ['A22', 'Vegan mayo', []],
      ['A23', 'Mayo without egg or dairy', []],
      ['A24', 'Shrimp and gluten-free pasta', ['crustacean shellfish']],
      ['A25', 'Egg and dairy-free mayo', ['egg']],
    ])('%s: %s', (_id, ingredient, expected) => {
      expect(codes([ingredient])).toEqual(expected);
    });

    it('A12/A13: deduplicates suggestions and preserves original ingredient text as evidence', () => {
      expect(allergensFromIngredients(['Egg with egg-free mayo and egg'])).toEqual([
        { allergen: 'egg', ingredient: 'Egg with egg-free mayo and egg' },
      ]);
      expect(allergensFromIngredients(['Egg with egg-free mayo'])).toEqual([
        { allergen: 'egg', ingredient: 'Egg with egg-free mayo' },
      ]);
    });
  });

  describe('Phase 1.2: free-of phrase interpretation (B1-B10)', () => {
    it.each([
      ['B1', 'Bread free of nuts', ['wheat']],
      ['B2', 'Milk free of lactose', ['milk']],
      ['B4', 'Pasta free of egg', ['wheat']],
      ['B5', 'Cheese free of nuts', ['milk']],
      ['B8', 'Gluten-free pasta', []],
      ['B9', 'Egg-free mayo', []],
      ['B10a', 'BREAD,  Free   of  Nuts!', ['wheat']],
    ])('%s: %s', (_id, ingredient, expected) => {
      expect(codes([ingredient])).toEqual(expected);
    });

    it.each([
      ['B3', 'Clams free of grit', 1],
      ['B6', 'Free of gluten', 0],
      ['B7', 'Free of shellfish', 0],
      ['B10b', '  CLAMS   Free of  Grit! ', 1],
      ['B10c', '  Free   of   GLUTEN! ', 0],
    ])('%s: %s (unsupported notes)', (_id, ingredient, expectedCount) => {
      expect(unsupportedAllergenNotes([ingredient])).toHaveLength(expectedCount);
    });
  });

  describe('Phase 1.2: comma-separated and joined exclusions (C1-C11)', () => {
    it.each([
      ['C1', 'Gluten, dairy and tree nuts free brownie', [], 0],
      ['C2', 'Without gluten, dairy or clams', [], 0],
      ['C3', 'Gluten and gluten-free pasta', [], 1],
      ['C4', 'Shellfish and shellfish-free sauce', [], 1],
      ['C5', 'Mussels and gluten-free pasta', [], 1],
      ['C6', 'Clams, pearl barley and dairy-free cream', [], 2],
      ['C7', 'Without gluten or clams', [], 0],
      ['C8', 'Clams without gluten', [], 1],
      ['C9', 'Gluten and dairy-free bread', [], 0],
      ['C10a', '  WITHOUT   Gluten,  Dairy  or  CLAMS  ', [], 0],
      ['C10b', '  GLUTEN,  Dairy   and  Tree  Nuts  Free  Brownie ', [], 0],
      ['C11a', 'Cheese, gluten and dairy-free bread', ['milk'], 0],
      ['C11b', 'Shrimp, gluten and dairy-free pasta', ['crustacean shellfish'], 0],
      ['C11c', 'Clams, gluten and dairy-free pasta', [], 1],
    ])('%s: %s', (_id, ingredient, expectedCodes, expectedNoteCount) => {
      expect(codes([ingredient])).toEqual(expectedCodes);
      expect(unsupportedAllergenNotes([ingredient])).toHaveLength(expectedNoteCount);
    });
  });
});

describe('pruneStaleAllergens', () => {
  it('drops a word-match suggestion once every ingredient that suggested it is gone', () => {
    expect(
      pruneStaleAllergens(
        {
          alg: ['crustacean shellfish', 'milk', 'egg'],
          aiAlg: ['crustacean shellfish', 'milk', 'egg'],
          sources: { 'crustacean shellfish': ['Shrimp'], milk: ['Butter', 'Cheese'] },
        },
        ['cheese', 'Rice'],
      ),
    ).toEqual({ alg: ['milk', 'egg'], aiAlg: ['milk', 'egg'], sources: { milk: ['cheese'] } });
  });

  it('keeps allergens the owner typed or already reviewed', () => {
    expect(
      pruneStaleAllergens({ alg: ['milk'], aiAlg: [], sources: { milk: ['Butter'] } }, []),
    ).toEqual({ alg: ['milk'], aiAlg: [], sources: {} });
  });
});

describe('keepSuggestionMarkers', () => {
  const draft = (allergens: DishForm['allergens']) =>
    dishFromManualDraft({
      manual_fields: manualSaveCommand(
        { ...emptyManualDish(), name: 'Fictional prawn bowl', allergens },
        1,
        '00000000-0000-4000-8000-000000000021',
      ).fields,
    } as Parameters<typeof dishFromManualDraft>[0]);

  it('reopens a saved proposed allergen tagged and still needing review', () => {
    const restored = draft({ status: 'proposed', items: ['crustacean shellfish', 'milk'] });
    expect(restored).toMatchObject({ aiAlg: ['crustacean shellfish', 'milk'], aiUsed: true });
    const previous = {
      ...emptyManualDish(),
      allergens: {
        status: 'proposed' as const,
        items: ['crustacean shellfish' as const, 'milk' as const],
      },
      aiAlg: ['crustacean shellfish'],
      allergenSources: { 'crustacean shellfish': ['Shrimp'] },
      aiUsed: true,
    };
    // Only the item that was a suggestion keeps its marker; the owner-typed one stays reviewed.
    expect(keepSuggestionMarkers(previous, restored)).toMatchObject({
      allergens: { status: 'proposed', items: ['crustacean shellfish', 'milk'] },
      aiAlg: ['crustacean shellfish'],
      allergenSources: { 'crustacean shellfish': ['Shrimp'] },
      aiUsed: true,
    });
  });

  it('keeps no marker once the saved list is confirmed', () => {
    const restored = draft({ status: 'confirmed', items: ['milk'] });
    expect(
      keepSuggestionMarkers({ ...emptyManualDish(), aiAlg: ['milk'], aiUsed: true }, restored)
        .aiAlg,
    ).toEqual([]);
  });
});

describe('gluten and shellfish', () => {
  it('stay unmapped but tell the owner what to add instead', () => {
    expect(allergenFromLabel('Gluten')).toBeNull();
    expect(allergenFromLabel('Shellfish')).toBeNull();
    expect(unsupportedAllergenMessage(' Gluten ')).toMatch(/If the dish contains wheat, add wheat/);
    expect(unsupportedAllergenMessage('shellfish')).toMatch(/add crustacean shellfish/);
    expect(unsupportedAllergenMessage('Celery')).toBe(
      '“Celery” isn’t a supported allergen. Use milk, egg, fish, crustacean shellfish, nuts, peanut, wheat, soy or sesame.',
    );
  });

  it('notes ingredients that point to an allergen without a supported code', () => {
    expect(unsupportedAllergenNotes(['Pearl barley', 'Mussels'])).toEqual([
      '“Pearl barley” may contain gluten that isn’t wheat. Only wheat is a supported allergen; add it if the dish has wheat.',
      '“Mussels” may be shellfish that isn’t a crustacean. Only crustacean shellfish (shrimp, crab, lobster) is supported.',
    ]);
    expect(unsupportedAllergenNotes(['Shrimp', 'Rice', 'Oats'])).toEqual([]);
    expect(
      unsupportedAllergenNotes([
        'Gluten-free wheat starch',
        'Shellfish-free seasoning',
        'Crustacean shellfish',
      ]),
    ).toEqual([]);
    expect(allergensFromIngredients(['Mussels', 'Barley']).map((f) => f.allergen)).toEqual([]);
    expect(unsupportedAllergenNotes(['Mussels and gluten-free pasta'])).toHaveLength(1);
    expect(unsupportedAllergenNotes(['Clams, pearl barley and dairy-free cream'])).toHaveLength(2);
    expect(unsupportedAllergenNotes(['MUSSELS, Gluten-Free Pasta!'])).toHaveLength(1);
  });

  it('keeps independent positive allergen occurrences alongside explicit exclusions', () => {
    expect(unsupportedAllergenNotes(['Shellfish with shellfish-free sauce'])).toHaveLength(1);
    expect(unsupportedAllergenNotes(['Gluten-free pasta with gluten'])).toHaveLength(1);
    expect(unsupportedAllergenNotes(['Barley with barley-free dressing'])).toHaveLength(1);
    expect(unsupportedAllergenNotes(['Shellfish-free sauce with shellfish'])).toHaveLength(1);
    expect(unsupportedAllergenNotes(['Gluten-free pasta with wheat gluten'])).toHaveLength(1);
    expect(unsupportedAllergenNotes(['Gluten and dairy-free bread'])).toEqual([]);
    expect(unsupportedAllergenNotes(['Without gluten or clams'])).toEqual([]);
    expect(unsupportedAllergenNotes(['Clams without gluten'])).toHaveLength(1);
    expect(unsupportedAllergenNotes(['Gluten-free pasta'])).toEqual([]);
    expect(unsupportedAllergenNotes(['Crustacean shellfish'])).toEqual([]);
    expect(unsupportedAllergenNotes(['Gluten-free pasta with shellfish-free sauce'])).toEqual([]);
    expect(
      unsupportedAllergenNotes(['Shellfish with shellfish-free sauce and more shellfish']),
    ).toHaveLength(1);
    expect(unsupportedAllergenNotes(['SHELLFISH-FREE sauce, Shellfish!'])).toHaveLength(1);
  });
});

describe('ingredientsFromDescription', () => {
  it('splits on commas and joining words and drops leading filler', () => {
    expect(
      ingredientsFromDescription(
        'Grilled chicken, basil pesto and cherry tomatoes with parmesan. Served on sourdough.',
      ),
    ).toEqual(['Grilled chicken', 'basil pesto', 'cherry tomatoes', 'parmesan', 'sourdough']);
    expect(
      ingredientsFromDescription('Sourdough loaf served with whipped butter and sea salt'),
    ).toEqual(['Sourdough loaf', 'whipped butter', 'sea salt']);
  });

  it('skips negations, choices, prices and sentence-like parts', () => {
    expect(
      ingredientsFromDescription(
        'Noodles with spring onions. No peanuts, optional chili oil, add egg +$2, rice or fries. A family recipe loved by everyone since 1990.',
      ),
    ).toEqual(['Noodles', 'spring onions']);
  });

  it('does not turn scoped negations, choices or standalone descriptions into ingredients', () => {
    for (const description of [
      'Contains no peanuts, almonds, or sesame.',
      'Rice with optional peanuts and almonds.',
      'Rice with sauce (without milk and eggs).',
      'Optional toppings: peanuts and almonds',
      'Can be made without:\npeanuts and almonds',
      'Perfect for sharing.',
    ]) {
      expect(ingredientsFromDescription(description)).toEqual([]);
    }
  });

  it('never repeats an ingredient already listed, in any case or as part of a phrase', () => {
    expect(
      ingredientsFromDescription('Smashed avocado on sourdough, Lime', ['avocado', 'lime']),
    ).toEqual(['sourdough']);
    expect(ingredientsFromDescription('Tofu, tofu, TOFU')).toEqual(['Tofu']);
    expect(ingredientsFromDescription('Ingredients:\nTofu and lime')).toEqual(['Tofu', 'lime']);
    expect(ingredientsFromDescription('')).toEqual([]);
  });
});

describe('reviewCorrection', () => {
  it('records rejection of every description proposal even when scanned items remain unchanged', () => {
    const item = firstItem();
    const described = {
      ...item,
      effective: { ...item.effective, description: 'Rice with almonds', ingredients: ['Rice'] },
    };
    const form = dishFromReviewItem(EXTRACTION_ID, described);
    expect(form.aiIng).toEqual(['almonds']);
    form.ingredients = { status: 'confirmed', items: ['Rice'] };
    form.aiIng = [];
    expect(reviewCorrection(described, form)?.ingredients).toEqual(['Rice']);
  });

  it('saves proposed facts without leaking editor AI display markers into the command', () => {
    const form = {
      ...emptyManualDish(),
      aiIng: ['Carrot'],
      aiAlg: ['milk'],
      aiUsed: true,
      ingredients: { status: 'proposed' as const, items: ['Carrot'] },
      allergens: { status: 'proposed' as const, items: ['milk' as const] },
    };
    const saved = manualSaveCommand(form, 0, '00000000-0000-4000-8000-000000000001');
    expect(saved.fields.ingredients.status).toBe('proposed');
    expect(saved.fields.allergens.status).toBe('proposed');
    expect(saved.fields).not.toHaveProperty('aiIng');
    expect(saved.fields).not.toHaveProperty('aiAlg');
    expect(saved.fields).not.toHaveProperty('aiUsed');
  });
  it('saves and reloads reviewed serving size, allergens and the private photo reference', () => {
    const item = firstItem();
    const form = {
      ...dishFromReviewItem(EXTRACTION_ID, item),
      servingSize: '1 bowl',
      allergens: { status: 'confirmed' as const, items: ['milk' as const] },
      photoId: '00000000-0000-4000-8000-000000000111',
    };
    const correction = reviewCorrection(item, form);
    expect(correction).toMatchObject({
      serving_size: '1 bowl',
      allergens: { status: 'confirmed', items: ['milk'] },
      photo_id: form.photoId,
    });
    const reloaded = dishFromReviewItem(EXTRACTION_ID, {
      ...item,
      effective: {
        ...item.effective,
        serving_size: correction?.serving_size,
        allergens: correction?.allergens,
        photo_id: correction?.photo_id,
      },
    });
    expect(reloaded.servingSize).toBe('1 bowl');
    expect(reloaded.allergens).toEqual(form.allergens);
    expect(reloaded.photoId).toBe(form.photoId);
  });
  it('saves owner-chosen dietary codes and explicitly clears them after reload', () => {
    const original = firstItem();
    const form = dishFromReviewItem(EXTRACTION_ID, original);
    expect(form).not.toHaveProperty('dietary');
    form.dietary = ['vegan', 'gluten-free'];
    expect(reviewCorrection(original, form)).toEqual({ dietary: ['vegan', 'gluten-free'] });
    const saved = { ...original, effective: { ...original.effective, dietary: form.dietary } };
    const reloaded = dishFromReviewItem(EXTRACTION_ID, saved);
    expect(reloaded.dietary).toEqual(['vegan', 'gluten-free']);
    expect(reviewCorrection(saved, reloaded)).toBeNull();
    reloaded.dietary = [];
    expect(reviewCorrection(saved, reloaded)).toEqual({ dietary: [] });
  });

  it('sends only the fields the owner changed', () => {
    const item = firstItem();
    const form = dishFromReviewItem(EXTRACTION_ID, item);
    expect(reviewCorrection(item, form)).toBeNull();
    form.priceAmount = '8.50';
    form.description = '  Seasonal vegetables  ';
    form.priceCurrency = 'cad';
    expect(reviewCorrection(item, form)).toEqual({
      price_amount: '8.50',
      description: 'Seasonal vegetables',
    });
  });

  it('clears a field to null and turns unknown ingredients into null, not an empty list', () => {
    const item = firstItem();
    const form = dishFromReviewItem(EXTRACTION_ID, item);
    form.category = '';
    form.ingredients = { status: 'proposed', items: ['Carrot', 'Carrot'] };
    expect(reviewCorrection(item, form)).toEqual({ category: null, ingredients: ['Carrot'] });
    form.ingredients = { status: 'unknown', items: [] };
    expect(reviewCorrection(item, form)).toEqual({ category: null });
  });
});

describe('manual dishes', () => {
  it('saves incomplete fields as null and empties an unknown list', () => {
    const form = emptyManualDish();
    form.name = ' Fictional soup ';
    form.priceAmount = '8.50';
    form.priceCurrency = 'usd';
    form.allergens = { status: 'unknown', items: ['milk'] };
    const command = manualSaveCommand(form, 0, '00000000-0000-4000-8000-000000000001');
    expect(command).toEqual({
      commandId: '00000000-0000-4000-8000-000000000001',
      expectedVersion: 0,
      fields: {
        servingSize: null,
        name: 'Fictional soup',
        category: null,
        description: null,
        priceAmount: '8.50',
        priceCurrency: 'USD',
        ingredients: { status: 'unknown', items: [] },
        allergens: { status: 'unknown', items: [] },
        photoId: null,
        servingCount: null,
      },
    });
  });

  it('never saves an extracted dish as a manual draft', () => {
    expect(() =>
      manualSaveCommand(dishFromReviewItem(EXTRACTION_ID, firstItem()), 0, crypto.randomUUID()),
    ).toThrow();
  });

  it('resumes a saved draft from its stored field snapshot', () => {
    const form = dishFromManualDraft({
      id: 'd1',
      job_id: null,
      draft_id: 'd1',
      name: 'Fictional soup',
      description: null,
      category: 'Soup',
      price_amount: '8.50',
      price_currency: 'USD',
      ingredients: ['Carrot'],
      source_text: null,
      review_warnings: [],
      review_status: 'pending',
      origin: 'manual',
      draft_version: 2,
      manual_fields: {
        name: 'Fictional soup',
        category: 'Soup',
        description: null,
        priceAmount: '8.50',
        priceCurrency: 'USD',
        ingredients: { status: 'confirmed', items: ['Carrot'] },
        allergens: { status: 'confirmed', items: ['milk'] },
        photoId: null,
      },
    });
    expect(form).toMatchObject({
      name: 'Fictional soup',
      ingredients: { status: 'confirmed', items: ['Carrot'] },
      allergens: { status: 'confirmed', items: ['milk'] },
    });
    const commandId = crypto.randomUUID();
    const edited = { ...form, name: 'Updated soup' };
    expect(manualSaveCommand(edited, 2, commandId).fields).not.toHaveProperty('dietary');
    expect(manualSaveCommand({ ...edited, dietary: [] }, 2, commandId).fields.dietary).toEqual([]);
  });
});

describe('approval', () => {
  it('blocks an unsaved edit rather than approving the stored price', () => {
    const item = firstItem();
    const form = dishFromReviewItem(EXTRACTION_ID, item);
    expect(approveSavedReviewCommand(item, form, 2, crypto.randomUUID())).toMatchObject({
      expectedDraftVersion: 2,
    });
    form.priceAmount = '9.50';
    expect(() => approveSavedReviewCommand(item, form, 2, crypto.randomUUID())).toThrow(
      'Save your changes',
    );
  });
  it('requires name, category, price and currency, and blocks rejected dishes', () => {
    const form = dishFromReviewItem(EXTRACTION_ID, firstItem());
    expect(approvalIssues(form)).toEqual(['price']);
    form.priceAmount = '8.5';
    expect(approvalIssues(form)).toEqual([]);
    expect(approvalIssues(emptyManualDish())).toEqual(['name', 'category', 'price']);
    if (form.source) form.source.rejected = true;
    expect(approvalIssues(form)).toContain('rejected');
  });

  it('never presents unknown allergens as allergen-free', () => {
    const form = emptyManualDish();
    expect(allergenOutcome(form)).toEqual({ label: 'Allergens not confirmed', staffWarning: true });
    form.allergens = { status: 'proposed', items: [] };
    expect(allergenOutcome(form).label).toBe('Allergens not confirmed');
    form.allergens = { status: 'confirmed', items: ['milk', 'egg'] };
    expect(allergenOutcome(form)).toEqual({ label: 'Contains: milk, egg', staffWarning: true });
  });

  it('binds an extracted dish approval to its review session version', () => {
    const extracted = dishFromReviewItem(EXTRACTION_ID, firstItem());
    expect(approveCommand(extracted, 3, '00000000-0000-4000-8000-000000000002')).toEqual({
      commandId: '00000000-0000-4000-8000-000000000002',
      expectedVersion: 0,
      expectedDraftVersion: 3,
      confirmed: true,
      extractionId: EXTRACTION_ID,
      expectedReviewVersion: 0,
    });
    expect(approveCommand(emptyManualDish(), 1, '00000000-0000-4000-8000-000000000003')).toEqual({
      commandId: '00000000-0000-4000-8000-000000000003',
      expectedVersion: 0,
      expectedDraftVersion: 1,
      confirmed: true,
    });
  });
});

describe('serving count from Screen 9', () => {
  it('saves a manual count and keeps unknowns unknown', () => {
    const form = { ...emptyManualDish(), name: 'Soup', servingCount: '2' };
    expect(manualSaveCommand(form, 0, crypto.randomUUID()).fields.servingCount).toBe(2);
    expect(
      manualSaveCommand({ ...form, servingCount: '' }, 0, crypto.randomUUID()).fields.servingCount,
    ).toBeNull();
    for (const count of ['0', '-1', '1.5', '101', 'two'])
      expect(() =>
        manualSaveCommand({ ...form, servingCount: count }, 0, crypto.randomUUID()),
      ).toThrow(/Serving size/);
  });
  it('persists an extracted count as an explicit correction, including clearing it', () => {
    const item = firstItem();
    const form = dishFromReviewItem(EXTRACTION_ID, item);
    expect(form.servingCount).toBe('');
    expect(reviewCorrection(item, { ...form, servingCount: '2' })).toMatchObject({
      serving_count: 2,
    });
    item.effective.serving_count = 2;
    const resumed = dishFromReviewItem(EXTRACTION_ID, item);
    expect(resumed.servingCount).toBe('2');
    expect(reviewCorrection(item, { ...resumed, servingCount: '' })).toMatchObject({
      serving_count: null,
    });
  });
});

describe('optional photo-bound plate size from Screen 9', () => {
  it('requires fresh confirmation for a changed photo but keeps it through unrelated text edits', () => {
    const form = {
      ...emptyManualDish(),
      servingSize: '28',
      photoId: calibrationPhotoId,
      portionCalibration: confirmedCalibration,
    };
    expect(
      invalidateChangedCalibration(form, { ...form, photoId: crypto.randomUUID() }),
    ).toHaveProperty('portionCalibration', null);
    expect(invalidateChangedCalibration(form, { ...form, name: 'Renamed soup' })).toHaveProperty(
      'portionCalibration',
      confirmedCalibration,
    );
  });

  it('saves and reloads manual calibration independently of an unknown people count', () => {
    const form = {
      ...emptyManualDish(),
      servingSize: '28 cm',
      photoId: calibrationPhotoId,
      portionCalibration: confirmedCalibration,
    };
    const command = manualSaveCommand(form, 0, crypto.randomUUID());
    expect(command.fields.portionCalibration).toEqual(confirmedCalibration);
    expect(command.fields.servingCount).toBeNull();
    const saved = dishFromManualDraft({
      id: 'd1',
      draft_id: 'd1',
      job_id: null,
      origin: 'manual',
      draft_version: 1,
      name: null,
      category: null,
      description: null,
      price_amount: null,
      price_currency: null,
      ingredients: null,
      source_text: null,
      review_warnings: [],
      review_status: 'pending',
      manual_fields: command.fields,
    });
    expect(saved.portionCalibration).toEqual(confirmedCalibration);
  });

  it('corrects, reloads, and explicitly clears extracted calibration', () => {
    const item = firstItem();
    const form = {
      ...dishFromReviewItem(EXTRACTION_ID, item),
      servingSize: '28',
      photoId: calibrationPhotoId,
      portionCalibration: confirmedCalibration,
    };
    expect(reviewCorrection(item, form)).toMatchObject({
      serving_size: '28',
      photo_id: calibrationPhotoId,
      portion_calibration: confirmedCalibration,
    });
    item.effective = {
      ...item.effective,
      serving_size: '28',
      photo_id: calibrationPhotoId,
      portion_calibration: confirmedCalibration,
    };
    const saved = dishFromReviewItem(EXTRACTION_ID, item);
    expect(saved.portionCalibration).toEqual(confirmedCalibration);
    expect(reviewCorrection(item, saved)).toBeNull();
    expect(reviewCorrection(item, { ...saved, portionCalibration: null })).toEqual({
      portion_calibration: null,
    });
  });

  it.each(['1 bowl', '28', '28 cm'])('never confirms a legacy label just by parsing %s', (size) => {
    const command = manualSaveCommand(
      { ...emptyManualDish(), servingSize: size },
      0,
      crypto.randomUUID(),
    );
    expect(command.fields).not.toHaveProperty('portionCalibration');
    expect(command.fields.servingSize).toBe(size);
  });
});

describe('allergenFromLabel', () => {
  it('maps typed names and the Figma icon names to the supported codes', () => {
    expect(allergenFromLabel('Gluten')).toBeNull();
    expect(allergenFromLabel(' wheat ')).toBe('wheat');
    expect(allergenFromLabel('Soya')).toBe('soy');
    expect(allergenFromLabel('Peanuts')).toBe('peanut');
    expect(allergenFromLabel('Crustacean')).toBe('crustacean shellfish');
    expect(allergenFromLabel('Tree  nuts')).toBe('nuts');
    expect(allergenFromLabel('Dairy')).toBe('milk');
    expect(allergenFromLabel('Eggs')).toBe('egg');
  });

  it('has no code for allergens outside the supported list', () => {
    for (const name of [
      'Celery',
      'Mustard',
      'Lupins',
      'Shellfish',
      'Sulphites',
      'constructor',
      '__proto__',
      '',
    ])
      expect(allergenFromLabel(name)).toBeNull();
  });
});
