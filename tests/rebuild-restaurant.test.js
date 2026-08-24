// rebuild-restaurant.test.js — restaurantDietTag pure logic. Fixes the bug
// where every non-BAPS user (including plain vegetarian/vegan users with no
// religious overlay) got searched/labeled against "Jain friendly".
import { describe, it, expect } from 'vitest';
import { restaurantDietTag } from '../src/rebuild-restaurant.js';

describe('restaurantDietTag', () => {
  it('BAPS/swaminarayan overlay → BAPS tag', () => {
    expect(restaurantDietTag({ religious_overlay: 'swaminarayan' })).toBe('BAPS Swaminarayan friendly');
  });

  it('Jain overlay → Jain tag', () => {
    expect(restaurantDietTag({ religious_overlay: 'jain' })).toBe('Jain friendly');
  });

  it('vegan base_diet with no overlay → vegan tag, NOT Jain', () => {
    expect(restaurantDietTag({ base_diet: 'vegan' })).toBe('vegan friendly');
  });

  it('plain vegetarian user with no overlay → vegetarian tag, NOT Jain (the bug this fixes)', () => {
    expect(restaurantDietTag({ base_diet: 'vegetarian' })).toBe('vegetarian friendly');
    expect(restaurantDietTag({})).toBe('vegetarian friendly');
  });

  it('a nong/halal overlay (no dedicated restaurant tag) falls back to vegetarian, not Jain', () => {
    expect(restaurantDietTag({ religious_overlay: 'nong' })).toBe('vegetarian friendly');
    expect(restaurantDietTag({ religious_overlay: 'halal' })).toBe('vegetarian friendly');
  });
});

// ============================================
// allergyDisclosureNames / allergyDisclosure (W2,
// docs/SPEC_UX_REMEDIATION_2026-08-24.md) — the restaurant journey used to
// ignore effectiveRestrictions entirely. This is the disclosure half of the
// fix (the other half — restaurantDietTag already reflecting overlay/diet —
// predates this workstream). Deliberately does NOT add allergy words to the
// search query itself; see the block comment above allergyDisclosureNames in
// rebuild-restaurant.js for why a "filtered-looking" search would be worse
// than an honest disclosure.
// ============================================
import { allergyDisclosureNames, allergyDisclosure } from '../src/rebuild-restaurant.js';

describe('allergyDisclosureNames', () => {
  it('is empty for a user with no profile at all (disclosure mode)', () => {
    expect(allergyDisclosureNames({})).toEqual([]);
  });

  it('is empty for a plain vegetarian/vegan profile — no allergy tier involved', () => {
    const user = { base_diet: 'vegan', confirmed_profiles: ['vegan'] };
    expect(allergyDisclosureNames(user)).toEqual([]);
  });

  it('names a declared allergy (stored as the category, per profiles.js)', () => {
    const user = { base_diet: 'vegetarian', confirmed_profiles: ['peanut'] };
    expect(allergyDisclosureNames(user)).toEqual(['Peanut']);
  });

  it('names a free-text-flagged allergy tag the same way', () => {
    const user = { base_diet: 'vegetarian', restricted_ingredients: [{ tag: 'sesame' }] };
    expect(allergyDisclosureNames(user)).toEqual(['Sesame']);
  });

  it('names multiple allergies, deduplicated', () => {
    const user = {
      base_diet: 'vegetarian',
      confirmed_profiles: ['peanut', 'tree_nut'],
      restricted_ingredients: [{ tag: 'peanut' }], // same allergy via a second path
    };
    expect(allergyDisclosureNames(user).sort()).toEqual(['Peanut', 'Tree nut']);
  });

  it('DOES name gluten-free — profiles.js\'s own ALLERGY_ONLY_CATEGORIES treats it as a declared allergy (celiac), not a lifestyle choice', () => {
    const user = { base_diet: 'vegetarian', confirmed_profiles: ['gluten_free'] };
    expect(allergyDisclosureNames(user)).toEqual(['Gluten-free']);
  });

  it('does NOT name a plain diet identity (vegan pulls in eggless, which is NOT in ALLERGY_ONLY_CATEGORIES)', () => {
    const user = { base_diet: 'vegan', confirmed_profiles: ['vegan'] };
    expect(allergyDisclosureNames(user)).toEqual([]);
  });

  it('a Jain user with no separate allergy gets no disclosure — the overlay is not an allergy', () => {
    const user = { base_diet: 'vegetarian', religious_overlay: 'jain' };
    expect(allergyDisclosureNames(user)).toEqual([]);
  });

  it('a Jain user who ALSO declared a peanut allergy still gets it named', () => {
    const user = { base_diet: 'vegetarian', religious_overlay: 'jain', confirmed_profiles: ['peanut'] };
    expect(allergyDisclosureNames(user)).toEqual(['Peanut']);
  });
});

describe('allergyDisclosure', () => {
  it('is empty string when there is nothing to disclose', () => {
    expect(allergyDisclosure({})).toBe('');
  });

  it('names one allergy, and reads as a question to ask, never a guarantee', () => {
    const user = { base_diet: 'vegetarian', confirmed_profiles: ['peanut'] };
    const text = allergyDisclosure(user);
    expect(text).toContain("I can't see their kitchen");
    expect(text).toContain('Peanut');
    expect(text).not.toMatch(/safe|guaranteed|filtered/i);
  });

  it('joins multiple allergies in one line, not one line each', () => {
    const user = { base_diet: 'vegetarian', confirmed_profiles: ['peanut', 'shellfish'] };
    const text = allergyDisclosure(user);
    expect(text.split('\n\n')).toHaveLength(2); // leading blank + the one disclosure line
  });
});
