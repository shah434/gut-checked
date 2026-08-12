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
  isSurprisingAllergen, relevantAllergens, HEADS_UP_ALLERGENS, EXPECTED,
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
    // Sesame in peanut butter is still news.
    expect(isSurprisingAllergen('sesame', ['en:peanut-butters'])).toBe(true);
  });

  it('survives junk in the category array without throwing', () => {
    expect(isSurprisingAllergen('peanut', [null, 42, undefined, {}])).toBe(true);
  });
});

describe('isSurprisingAllergen — suppresses the genuinely obvious', () => {
  it('peanut in peanut butter is not news', () => {
    expect(isSurprisingAllergen('peanut', ['en:peanut-butters'])).toBe(false);
  });

  it('tree nut in a packet of cashews is not news', () => {
    expect(isSurprisingAllergen('tree_nut', ['en:cashew-nuts'])).toBe(false);
  });

  it('soy in soy sauce is not news', () => {
    expect(isSurprisingAllergen('soy', ['en:soy-sauces'])).toBe(false);
  });

  it('matches on any one of several categories, not just the first', () => {
    expect(isSurprisingAllergen('peanut', ['en:snacks', 'en:spreads', 'en:peanut-butters'])).toBe(false);
  });

  it('is case-insensitive on category ids', () => {
    expect(isSurprisingAllergen('peanut', ['EN:PEANUT-BUTTERS'])).toBe(false);
  });
});

describe('scope — only the five anaphylactic allergens reach this line', () => {
  // The gate that actually does the work. Milk and wheat are in ~50% of Indian
  // packaged food; a line naming them fires every other scan and becomes
  // wallpaper, which is what makes the peanut case unsafe.
  it('milk never produces a heads-up, however the category reads', () => {
    expect(isSurprisingAllergen('milk_solids', ['en:crisps'])).toBe(false);
    expect(isSurprisingAllergen('milk_solids', [])).toBe(false);
    expect(isSurprisingAllergen('whey_casein', [])).toBe(false);
    expect(isSurprisingAllergen('lactose', [])).toBe(false);
  });

  it('gluten grains never produce a heads-up', () => {
    expect(isSurprisingAllergen('wheat', [])).toBe(false);
    expect(isSurprisingAllergen('barley', [])).toBe(false);
  });

  it('a non-allergen tag never produces one', () => {
    expect(isSurprisingAllergen('gelatin', [])).toBe(false);
    expect(isSurprisingAllergen('onion', [])).toBe(false);
  });

  it('every one of the five DOES, given no category', () => {
    for (const t of ['peanut', 'tree_nut', 'sesame', 'soy', 'shellfish']) {
      expect(isSurprisingAllergen(t, []), t).toBe(true);
    }
  });

  it('the unspecified-nut advisory is in scope — it stands in for two groups', () => {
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

describe('relevantAllergens', () => {
  it('filters an evaluator allergens array, preserving order', () => {
    const allergens = [
      { name: 'milk solids', tag: 'milk_solids' },
      { name: 'roasted peanuts', tag: 'peanut' },
      { name: 'sesame seeds', tag: 'sesame' },
    ];
    expect(relevantAllergens(allergens, ['en:snacks']).map((a) => a.tag))
      .toEqual(['peanut', 'sesame']);
  });

  it('returns [] for a non-array, rather than throwing', () => {
    expect(relevantAllergens(null, [])).toEqual([]);
    expect(relevantAllergens(undefined, [])).toEqual([]);
  });

  it('tolerates null entries in the array', () => {
    expect(relevantAllergens([null, { tag: 'peanut' }], [])).toHaveLength(1);
  });
});

describe('table integrity', () => {
  it('every EXPECTED value names only in-scope allergens', () => {
    // An entry for milk or wheat would be dead weight — those never reach the
    // gate — and would imply the scope set says something it does not.
    for (const [cat, tags] of Object.entries(EXPECTED)) {
      for (const t of tags) {
        expect(HEADS_UP_ALLERGENS.has(t), `${cat} -> ${t}`).toBe(true);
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
