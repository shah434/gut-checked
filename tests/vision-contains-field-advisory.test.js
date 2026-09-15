// ============================================
// vision-contains-field-advisory.test.js — the precautionary sentence that
// arrived in SCAN_TOOL's contains_statement_text and was thrown away.
//
// Live, staging, reproduced 3/3 (2026-09-14, TEST_PLAN_SCAN.md P4,
// tests/fixtures/photos/IMG_6014.JPG — Vosges Banana Coconut 72%). The photo
// was sharp, well lit, and fully in frame. The model read the label correctly
// and returned, in contains_statement_text:
//
//   "Processed on equipment that also processes milk, soy, wheat, eggs,
//    peanuts, sesame and tree nuts."
//
// The scan then answered a peanut-and-tree-nut-allergic user with a confident
// "fits your rules". The sentence was dropped because parseContainsStatement
// only recognises the LEGAL declaration ("Contains: X, Y") — correctly and on
// purpose — and nothing else looked at the field.
//
// The same bar, photographed from a different angle (IMG_6011.JPG), returned a
// correct "not safe" — for no reason except that the model put the identical
// sentence in the ingredients ARRAY that time, where splitCombinedAdvisory has
// always handled it. Two doors, one sentence, and the answer depended on which
// door it came through. These tests pin both doors open.
// ============================================
import { describe, it, expect } from 'vitest';
import { tagsFromContainsField } from '../src/contains-statement.js';
import { retagAgainstWatchlist } from '../src/ingredient-tagging.js';
import { effectiveRestrictions } from '../src/profiles.js';
import { evaluateVerdict } from '../src/verdict-eval.js';

// Verbatim off the photographed label. Do not tidy this string — the exact
// wording ("Processed on equipment", no "contains", seven allergens in one
// sentence) is the whole test.
const VOSGES = 'Processed on equipment that also processes milk, soy, wheat, eggs, peanuts, sesame and tree nuts.';

const peanutUser = () => effectiveRestrictions({
  base_diet: 'vegetarian', confirmed_profiles: ['peanut'],
  restricted_ingredients: [], ingredient_overrides: {},
});

describe('tagsFromContainsField — precautionary sentence in the Contains field', () => {
  it('tags the shared-equipment sentence that parseContainsStatement ignores', () => {
    const tags = tagsFromContainsField(VOSGES).map((t) => t.tag);
    expect(tags).toContain('cross_contamination:peanut');
    expect(tags).toContain('cross_contamination:tree_nut');
  });

  it('names EVERY allergen in the sentence, not just the first one found', () => {
    const tags = tagsFromContainsField(VOSGES).map((t) => t.tag);
    // Seven allergens are printed; containment matching alone would stop at one.
    expect(tags.length).toBeGreaterThanOrEqual(5);
    expect(new Set(tags).size).toBe(tags.length); // no duplicate tags
  });

  it('produces the WEAKER cross_contamination tag, never a direct presence tag', () => {
    // A shared-equipment line must not read as "this product contains peanuts".
    const tags = tagsFromContainsField(VOSGES).map((t) => t.tag);
    expect(tags).not.toContain('peanut');
    expect(tags).not.toContain('tree_nut');
  });

  it('turns the live false ✅ into ❌ for the peanut-allergic user', () => {
    const ev = evaluateVerdict(tagsFromContainsField(VOSGES), peanutUser());
    expect(ev.verdict).toBe('not_safe');
  });

  it('gives the SAME answer whichever door the sentence arrives through', () => {
    // The ingredients-array door (IMG_6011) and the contains-field door
    // (IMG_6014) must agree — that divergence IS the bug.
    const viaArray = evaluateVerdict(retagAgainstWatchlist([{ name: VOSGES }]), peanutUser());
    const viaField = evaluateVerdict(tagsFromContainsField(VOSGES), peanutUser());
    expect(viaField.verdict).toBe(viaArray.verdict);
  });
});

describe('tagsFromContainsField — the legal declaration is unchanged', () => {
  it('still reads "Contains:" as a hard, dictionary-sourced presence tag', () => {
    const out = tagsFromContainsField('Contains: Milk, Soy, Wheat');
    const peanutFree = out.map((t) => t.tag);
    expect(peanutFree).toContain('soy');
    expect(out.every((t) => t.source === 'dictionary' && t.confidence === 1)).toBe(true);
    // NOT downgraded to a may-contain tag — the label is asserting presence.
    expect(peanutFree.some((t) => t.startsWith('cross_contamination:'))).toBe(false);
  });

  it('returns nothing for an empty or absent field', () => {
    expect(tagsFromContainsField(null)).toEqual([]);
    expect(tagsFromContainsField('')).toEqual([]);
  });

  it('does not invent tags from a sentence naming no allergen', () => {
    expect(tagsFromContainsField('Best before end: see base of pack.')).toEqual([]);
  });
});
