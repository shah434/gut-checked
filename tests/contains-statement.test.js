// ============================================
// contains-statement.test.js — INGREDIENT_ENGINE_SPEC.md build step 8, §2.2.
// ============================================
import { describe, it, expect } from 'vitest';
import { parseContainsStatement } from '../src/contains-statement.js';

describe('parseContainsStatement — basic extraction', () => {
  it('extracts a simple comma-separated CONTAINS line', () => {
    const out = parseContainsStatement('Ingredients: Sugar, Flour. CONTAINS: MILK, WHEAT, SOY.');
    expect(out.found).toBe(true);
    expect(out.allergens.map((a) => a.tag).sort()).toEqual(['milk_solids', 'soy', 'wheat'].sort());
  });

  it('handles "and" as the final separator, not just commas', () => {
    const out = parseContainsStatement('Contains: Milk, Wheat and Soy.');
    expect(out.allergens.map((a) => a.tag).sort()).toEqual(['milk_solids', 'soy', 'wheat'].sort());
  });

  it('works with or without a colon, and in any case', () => {
    expect(parseContainsStatement('contains milk').allergens[0].tag).toBe('milk_solids');
    expect(parseContainsStatement('Contains: Milk').allergens[0].tag).toBe('milk_solids');
    expect(parseContainsStatement('CONTAINS MILK').allergens[0].tag).toBe('milk_solids');
  });

  it('a term that resolves to no watchlist tag is silently dropped, never invented', () => {
    const out = parseContainsStatement('Contains: Milk, Unicorn Tears, Wheat.');
    expect(out.allergens.map((a) => a.tag).sort()).toEqual(['milk_solids', 'wheat'].sort());
  });

  it('dedupes to one entry per distinct tag, same rule the rest of the app uses', () => {
    // "Milk" and "Cheese" both resolve to milk_solids.
    const out = parseContainsStatement('Contains: Milk, Cheese, Wheat.');
    expect(out.allergens.filter((a) => a.tag === 'milk_solids')).toHaveLength(1);
  });
});

describe('parseContainsStatement — never confused with the precautionary form', () => {
  it('"may contain X" is NOT matched — that stays on the existing cross_contamination:* path', () => {
    expect(parseContainsStatement('May contain traces of peanuts.').found).toBe(false);
    expect(parseContainsStatement('Manufactured in a facility that also processes tree nuts.').found).toBe(false);
  });

  it('a real CONTAINS line elsewhere in the same text still gets found alongside an unrelated "may contain"', () => {
    const out = parseContainsStatement('Contains: Soy. May contain traces of peanuts.');
    expect(out.found).toBe(true);
    expect(out.allergens.map((a) => a.tag)).toEqual(['soy']);
  });

  it('grammatically-off "may contains" still does not match (the "may" precedes it either way)', () => {
    expect(parseContainsStatement('This product may contains traces of milk.').found).toBe(false);
  });
});

describe('parseContainsStatement — survives when the rest of the label cannot be read', () => {
  // The whole reason this is its own module rather than folded into
  // ingredient-split.js: that file's splitter bails on empty/non-Latin
  // text BEFORE reaching advisory extraction. A "Contains:" line is very
  // often printed in English even on an otherwise foreign-script panel.
  it('finds an English CONTAINS line on an otherwise non-Latin-script label', () => {
    const out = parseContainsStatement('चीनी, गेहूं का आटा, नमक। Contains: Wheat, Milk.');
    expect(out.found).toBe(true);
    expect(out.allergens.map((a) => a.tag).sort()).toEqual(['milk_solids', 'wheat'].sort());
  });

  it('handles empty/null/non-string input without throwing', () => {
    expect(parseContainsStatement(null)).toEqual({ found: false, raw: null, allergens: [] });
    expect(parseContainsStatement('')).toEqual({ found: false, raw: null, allergens: [] });
    expect(() => parseContainsStatement(undefined)).not.toThrow();
  });

  it('a label with no CONTAINS line at all returns found:false, not an error', () => {
    const out = parseContainsStatement('Ingredients: Sugar, Salt, Water.');
    expect(out.found).toBe(false);
    expect(out.allergens).toEqual([]);
  });
});

describe('parseContainsStatement — matches the improvement over the existing "may contain" path', () => {
  // The spec's own "Known limit, carried over" note says a combined "may
  // contain X, Y and Z" clause exact-matches nothing today, because the
  // cross_contamination:* tags are whole-PHRASE aliases. This parser does
  // NOT have that limit for the mandatory CONTAINS form, because it splits
  // the clause into individual terms before matching each one.
  it('a combined multi-allergen CONTAINS clause resolves every term, unlike the known "may contain" limit', () => {
    const out = parseContainsStatement('Contains: Milk, Soy and Tree Nuts.');
    expect(out.allergens.map((a) => a.tag).sort()).toEqual(['milk_solids', 'soy', 'tree_nut'].sort());
  });
});
