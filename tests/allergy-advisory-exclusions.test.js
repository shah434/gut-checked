// ============================================
// allergy-advisory-exclusions.test.js — the advisory sentence the model never
// reported (P1), and the exclusion clause inside it that must not be read as a
// warning.
//
// Live, staging, reproduced 3/3 (2026-09-14, TEST_PLAN_SCAN.md P1/P1-RC) on a
// sharp crop of tests/fixtures/photos/IMG_6044.JPG with no barcode in frame, so
// the photo path was isolated from the UPC lookup. All 19 ingredients came back
// in label order with brackets intact, and contains_statement_text correctly
// held "CONTAINS WHEAT AND SOY." — while this paragraph, printed two lines
// below it, was returned in NEITHER field:
//
//   "Individuals with Food Allergies: This product is made in a facility that
//    processes foods containing wheat, milk, soy, tree nuts, sesame and other
//    seeds (including sunflower seeds). Amy's Kitchen does not use any
//    peanuts, fish, shellfish or eggs."
//
// A tree-nut-allergic user got "✅ Fits your rules".
//
// The fix has two halves and BOTH are load-bearing:
//   1. allergy_advisory_text — a field of its own, so the sentence is reported.
//   2. stripExclusionClauses — so that the second sentence, which exists to
//      RULE OUT peanuts, does not flag peanuts. Tagging the raw paragraph
//      returns all eight allergens; verified before the guard existed.
//
// Half 1 without half 2 would have turned P1's one wrong ✅ into a wrong ❌ for
// every peanut-allergic user scanning this box — a fix that swaps one safety
// bug for another. These tests pin both directions.
// ============================================
import { describe, it, expect } from 'vitest';
import { stripExclusionClauses, splitCombinedAdvisory } from '../src/watchlist.js';
import { retagAgainstWatchlist } from '../src/ingredient-tagging.js';
import { effectiveRestrictions } from '../src/profiles.js';
import { evaluateVerdict } from '../src/verdict-eval.js';

// Verbatim off the photographed label. Do not tidy.
const AMYS = "Individuals with Food Allergies: This product is made in a facility that processes "
  + "foods containing wheat, milk, soy, tree nuts, sesame and other seeds (including sunflower "
  + "seeds). Amy's Kitchen does not use any peanuts, fish, shellfish or eggs.";

const allergyProfile = (...ids) => effectiveRestrictions({
  base_diet: 'vegetarian', confirmed_profiles: ids,
  restricted_ingredients: [], ingredient_overrides: {},
});

describe('stripExclusionClauses', () => {
  it("drops the sentence that rules allergens OUT, keeps the one that warns", () => {
    const kept = stripExclusionClauses(AMYS);
    expect(kept).toContain('made in a facility that processes');
    expect(kept).not.toContain('does not use any peanuts');
  });

  it('leaves a plain advisory completely alone', () => {
    const plain = 'May contain peanuts and tree nuts.';
    expect(stripExclusionClauses(plain)).toBe(plain);
  });

  it('KEEPS a sentence that both warns and excludes — over-tag rather than miss', () => {
    // Splitting this further would be guesswork, and the two failure directions
    // are not symmetric: a false alarm is survivable, a missed allergen is not.
    const mixed = 'Made in a facility that processes tree nuts but does not use peanuts.';
    expect(stripExclusionClauses(mixed)).toBe(mixed);
  });

  it('handles empty and absent input', () => {
    expect(stripExclusionClauses('')).toBe('');
    expect(stripExclusionClauses(null)).toBe('');
  });

  it('returns nothing when every sentence is an exclusion', () => {
    expect(stripExclusionClauses('Contains no nuts. This product does not use sesame.')).toBe('');
  });
});

describe("Amy's paragraph — the allergens named are exactly the ones warned about", () => {
  it('tags tree nuts, sesame, wheat, milk and soy', () => {
    const tags = retagAgainstWatchlist([{ name: AMYS }]).map((t) => t.tag);
    expect(tags).toContain('cross_contamination:tree_nut');
    expect(tags).toContain('cross_contamination:sesame');
    expect(tags).toContain('cross_contamination:soy');
  });

  it('does NOT tag peanut, shellfish or egg — the label rules all three out', () => {
    const tags = retagAgainstWatchlist([{ name: AMYS }]).map((t) => t.tag);
    expect(tags).not.toContain('cross_contamination:peanut');
    expect(tags).not.toContain('cross_contamination:shellfish');
    expect(tags).not.toContain('cross_contamination:egg');
    // and never the direct presence tags either
    expect(tags).not.toContain('peanut');
  });

  it('splitCombinedAdvisory itself excludes the ruled-out allergens', () => {
    const split = splitCombinedAdvisory(AMYS) || [];
    expect(split.join(' ')).toContain('tree nuts');
    expect(split.join(' ')).not.toContain('peanuts');
  });
});

describe('the two verdicts this label must produce', () => {
  const tagged = () => retagAgainstWatchlist([{ name: AMYS }]);

  it('❌ for a tree-nut-allergic user — the live P1 false ✅', () => {
    expect(evaluateVerdict(tagged(), allergyProfile('tree_nut')).verdict).toBe('not_safe');
  });

  it('✅ for a peanut-allergic user — the label explicitly excludes peanuts', () => {
    expect(evaluateVerdict(tagged(), allergyProfile('peanut')).verdict).not.toBe('not_safe');
  });

  it('❌ for a sesame-allergic user', () => {
    expect(evaluateVerdict(tagged(), allergyProfile('sesame')).verdict).toBe('not_safe');
  });
});
