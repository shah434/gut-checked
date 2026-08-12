// ============================================
// allergen-relevance.test.js — the `Heads up:` relevance gate (§5.3).
//
// The load-bearing test in this file is "no categories → still shows". The
// table is built inverted precisely so that missing data fails toward showing
// an allergen rather than toward silence, and OFF's categories_tags are absent
// on roughly 1 in 9 real products.
// ============================================
import { describe, it, expect } from 'vitest';
import {
  isSurprisingAllergen, relevantAskCategories, askCategoryFor,
  ASKABLE_CATEGORIES, EXPECTED,
} from '../src/allergen-relevance.js';

describe('isSurprisingAllergen — fails toward showing', () => {
  it('shows when categoryTags is missing entirely', () => {
    expect(isSurprisingAllergen('peanut', null)).toBe(true);
    expect(isSurprisingAllergen('peanut', undefined)).toBe(true);
  });

  it('shows when categoryTags is empty — ~1 in 9 real OFF products', () => {
    expect(isSurprisingAllergen('peanut', [])).toBe(true);
  });

  it('shows for an unrecognised category', () => {
    expect(isSurprisingAllergen('peanut', ['en:Namkeen', 'en:mystery'])).toBe(true);
  });

  it('shows when the category is known but says nothing about THIS allergen', () => {
    expect(isSurprisingAllergen('sesame', ['en:peanut-butters'])).toBe(true);
  });

  it('survives junk in the category array without throwing', () => {
    expect(isSurprisingAllergen('peanut', [null, 42, undefined, {}])).toBe(true);
  });
});

describe('isSurprisingAllergen — suppresses the genuinely obvious', () => {
  it('peanut in peanut butter is not worth an ask', () => {
    expect(isSurprisingAllergen('peanut', ['en:peanut-butters'])).toBe(false);
  });

  it('tree nut in a packet of cashews is not worth an ask', () => {
    expect(isSurprisingAllergen('tree_nut', ['en:cashew-nuts'])).toBe(false);
  });

  it('soy in soy sauce is not worth an ask', () => {
    expect(isSurprisingAllergen('soy', ['en:soy-sauces'])).toBe(false);
  });

  it('matches on any one of several categories, not just the first', () => {
    expect(isSurprisingAllergen('peanut', ['en:snacks', 'en:spreads', 'en:peanut-butters'])).toBe(false);
  });

  it('is case-insensitive on category ids', () => {
    expect(isSurprisingAllergen('peanut', ['EN:PEANUT-BUTTERS'])).toBe(false);
  });
});

describe('scope — every askable allergy category, milk and gluten included', () => {
  // The line is a QUESTION, not a standing warning. Milk is in ~54% of Indian
  // packaged food, but ask-ledger retires each category after a decline or two
  // soft passes, so one user sees it a handful of times ever. A first-time
  // question is not wallpaper; a permanent warning would be.
  it('dairy is in scope — all four dairy tags ask ONE question', () => {
    for (const t of ['milk_solids', 'whey_casein', 'lactose', 'ghee_butter_cream']) {
      expect(askCategoryFor(t), t).toBe('dairy_free');
      expect(isSurprisingAllergen(t, ['en:crisps']), t).toBe(true);
    }
  });

  it('gluten is in scope, and both grains ask ONE question', () => {
    expect(askCategoryFor('wheat')).toBe('gluten_free');
    expect(askCategoryFor('barley')).toBe('gluten_free');
    expect(isSurprisingAllergen('wheat', ['en:crisps'])).toBe(true);
  });

  it('every askable category fires given no product category', () => {
    const one = { peanut: 'peanut', tree_nut: 'tree_nut', sesame: 'sesame', soy: 'soy',
                  milk_solids: 'dairy_free', wheat: 'gluten_free', egg: 'eggless' };
    for (const [tag, cat] of Object.entries(one)) {
      expect(isSurprisingAllergen(tag, []), tag).toBe(true);
      expect(askCategoryFor(tag), tag).toBe(cat);
    }
  });

  it('a non-allergen tag never produces one', () => {
    expect(isSurprisingAllergen('gelatin', [])).toBe(false);
    expect(isSurprisingAllergen('onion', [])).toBe(false);
    expect(askCategoryFor('gelatin')).toBeNull();
  });

  it('the unspecified-nut advisory resolves to a real ask', () => {
    expect(isSurprisingAllergen('nuts_unspecified', [])).toBe(true);
  });
});

describe('tag id handling', () => {
  it('accepts a raw cross-contamination id as well as a subject tag', () => {
    // "may contain peanuts" and a direct peanut hit must resolve to one entry,
    // so a caller does not have to remember which side of subjectTag it is on.
    expect(isSurprisingAllergen('cross_contamination:peanut', [])).toBe(true);
    expect(isSurprisingAllergen('cross_contamination:peanut', ['en:peanut-butters'])).toBe(false);
  });

  it('never throws on rubbish input', () => {
    expect(isSurprisingAllergen(null, [])).toBe(false);
    expect(isSurprisingAllergen(undefined, null)).toBe(false);
    expect(isSurprisingAllergen(42, [])).toBe(false);
    expect(isSurprisingAllergen('', [])).toBe(false);
  });
});

describe('relevantAskCategories', () => {
  it('returns ask CATEGORIES, in first-seen order', () => {
    const allergens = [
      { name: 'milk solids', tag: 'milk_solids' },
      { name: 'roasted peanuts', tag: 'peanut' },
      { name: 'sesame seeds', tag: 'sesame' },
    ];
    expect(relevantAskCategories(allergens, ['en:snacks']))
      .toEqual(['dairy_free', 'peanut', 'sesame']);
  });

  it('DEDUPES four dairy ingredients into one question', () => {
    // The guardrail this protects: "repeat asks for the same ingredient above
    // 0 = fail". Keyed on the tag, this would be three separate asks.
    const allergens = [
      { name: 'milk solids', tag: 'milk_solids' },
      { name: 'whey', tag: 'whey_casein' },
      { name: 'lactose', tag: 'lactose' },
    ];
    expect(relevantAskCategories(allergens, [])).toEqual(['dairy_free']);
  });

  it('drops what the product category makes obvious', () => {
    const allergens = [{ tag: 'milk_solids' }, { tag: 'peanut' }];
    expect(relevantAskCategories(allergens, ['en:cheeses'])).toEqual(['peanut']);
  });

  it('returns [] for a non-array, rather than throwing', () => {
    expect(relevantAskCategories(null, [])).toEqual([]);
    expect(relevantAskCategories(undefined, [])).toEqual([]);
  });

  it('tolerates null entries in the array', () => {
    expect(relevantAskCategories([null, { tag: 'peanut' }], [])).toEqual(['peanut']);
  });
});

describe('table integrity', () => {
  it('every EXPECTED value names a real askable category', () => {
    // A typo here silently suppresses nothing, which is the quiet kind of bug.
    for (const [cat, tags] of Object.entries(EXPECTED)) {
      for (const t of tags) {
        expect(ASKABLE_CATEGORIES.has(t), `${cat} -> ${t}`).toBe(true);
      }
    }
  });

  it('every EXPECTED key is a lowercase en: category id', () => {
    for (const k of Object.keys(EXPECTED)) {
      expect(k, k).toBe(k.toLowerCase());
      expect(k.startsWith('en:'), k).toBe(true);
    }
  });
});
