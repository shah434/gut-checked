// ============================================
// profiles.test.js — effectiveRestrictions() → the evaluator's profile input
// (F2 #3b). Also verifies the cross-schema (new/old column) fallback.
// ============================================
import { describe, it, expect } from 'vitest';
import { effectiveRestrictions, overlayCategoryFor } from '../src/profiles.js';

const catOf = (r, category) => r.restrictions.find((x) => x.category === category);

describe('effectiveRestrictions — disclosure vs verdict mode', () => {
  it('a brand-new user with no confirmation → disclosure mode', () => {
    const r = effectiveRestrictions({ base_diet: 'vegetarian' });
    expect(r.hasProfile).toBe(false);
    expect(r.restrictions).toEqual([]);
    expect(r.profileLabel).toBeNull();
  });

  it('null user → disclosure mode, never throws', () => {
    expect(effectiveRestrictions(null).hasProfile).toBe(false);
  });

  it('a confirmed vegan expands to vegetarian + eggless + vegan', () => {
    const r = effectiveRestrictions({ base_diet: 'vegan', confirmed_profiles: ['vegan'] });
    expect(r.hasProfile).toBe(true);
    expect(r.restrictions.map((x) => x.category).sort()).toEqual(['eggless', 'vegan', 'vegetarian']);
    expect(catOf(r, 'vegan').violatingTags).toContain('honey');
  });

  it('eggetarian gets vegetarian flags but NOT the eggless category', () => {
    const r = effectiveRestrictions({ base_diet: 'eggetarian', confirmed_profiles: ['vegetarian'] });
    expect(r.restrictions.map((x) => x.category)).toContain('vegetarian');
    expect(r.restrictions.map((x) => x.category)).not.toContain('eggless');
  });

  // Regression: a P1-39 staging test picked "Vegan" from the diet picklist,
  // base_diet was correctly written, but the user stayed in disclosure mode
  // on the next scan. Root cause: base_diet ALONE never signals confirmation
  // (its DB default is 'vegetarian' for every user, picked or not) — the
  // picklist handler must ALSO write confirmed_profiles for base-diet-only
  // picks (no religious_overlay). This test locks that contract in place.
  it('base_diet alone (no confirmed_profiles) stays in disclosure mode — the P1-39 bug', () => {
    const r = effectiveRestrictions({ base_diet: 'vegan' });
    expect(r.hasProfile).toBe(false);
  });

  it('base_diet + confirmed_profiles=[base_diet] (the fix) exits disclosure mode with the full expansion', () => {
    const r = effectiveRestrictions({ base_diet: 'vegan', confirmed_profiles: ['vegan'] });
    expect(r.hasProfile).toBe(true);
    expect(r.restrictions.map((x) => x.category).sort()).toEqual(['eggless', 'vegan', 'vegetarian']);
  });

  it('a marker value with no matching CATEGORIES key (non_vegetarian, eggetarian) still exits disclosure mode', () => {
    // DIET_PICK_MAP uses base_diet's own string as the marker for picks with
    // no real watchlist category (Non-vegetarian, Eggetarian) — the array
    // LENGTH is what hasConfirmation checks, not whether addCategory resolves it.
    const r = effectiveRestrictions({ base_diet: 'non_vegetarian', confirmed_profiles: ['non_vegetarian'] });
    expect(r.hasProfile).toBe(true);
    expect(r.restrictions).toEqual([]); // non_vegetarian expands to no restrictions
  });
});

describe('effectiveRestrictions — overlays', () => {
  it('halal overlay adds the halal category', () => {
    const r = effectiveRestrictions({ religious_overlay: 'halal' });
    expect(catOf(r, 'halal').violatingTags).toContain('pork');
  });

  it('nong overlay adds the no-onion-garlic category', () => {
    const r = effectiveRestrictions({ religious_overlay: 'nong' });
    expect(catOf(r, 'nong').violatingTags).toEqual(expect.arrayContaining(['onion', 'garlic']));
  });

  it('swaminarayan maps to baps (BAPS strictness removal — baps extends nong, so onion/garlic are still inherited)', () => {
    const r = effectiveRestrictions({ religious_overlay: 'swaminarayan' });
    expect(catOf(r, 'baps')).toBeDefined();
    expect(catOf(r, 'baps').violatingTags).toEqual(expect.arrayContaining(['onion', 'garlic']));
  });

  it('jain overlay adds the jain watchlist restriction (Jain migration Phase 3 — no more legacy prose engine)', () => {
    const r = effectiveRestrictions({ religious_overlay: 'jain', overlay_strictness: 'moderate' });
    expect(r.strictness).toBe('moderate');
    expect(catOf(r, 'jain')).toBeDefined();
    // Jain extends nong — onion/garlic inherited without a second entry.
    expect(catOf(r, 'jain').violatingTags).toEqual(expect.arrayContaining(['onion', 'garlic', 'potato']));
    expect(r.hasProfile).toBe(true);
    // base_diet defaults to 'vegetarian', so the label picks up both.
    expect(r.profileLabel).toBe('Vegetarian, Jain');
  });

  it('a jain ingredient_overrides allow entry is exposed on overrides, not subtracted from violatingTags', () => {
    // evaluateWithProfile (verdict-eval.js) applies 'allow' overrides at the
    // ingredient-tag level directly — effectiveRestrictions just surfaces them.
    const r = effectiveRestrictions({
      religious_overlay: 'jain',
      overlay_strictness: 'flex',
      ingredient_overrides: [{ tag: 'potato', action: 'allow' }],
    });
    expect(r.overrides.potato).toBe('allow');
    expect(catOf(r, 'jain').violatingTags).toContain('potato');
  });
});

describe('effectiveRestrictions — cross-schema fallback (prod has old columns)', () => {
  it('community=jain (no religious_overlay) → jain watchlist restriction, strictness from old column', () => {
    const r = effectiveRestrictions({ community: 'jain', strictness: 'strict' });
    expect(catOf(r, 'jain')).toBeDefined();
    expect(r.strictness).toBe('strict');
  });

  it('community=baps → swaminarayan → baps (legacy column cross-schema fallback)', () => {
    const r = effectiveRestrictions({ community: 'baps' });
    expect(catOf(r, 'baps')).toBeDefined();
  });
});

describe('effectiveRestrictions — confirmed profiles, restricted ingredients, overrides', () => {
  it('a confirmed peanut-allergy profile adds the peanut category', () => {
    const r = effectiveRestrictions({ confirmed_profiles: ['peanut'] });
    expect(catOf(r, 'peanut').violatingTags).toContain('peanut');
  });

  it('a restricted_ingredient becomes a single-tag restriction', () => {
    const r = effectiveRestrictions({ restricted_ingredients: [{ tag: 'sesame', source: 'soft_ask' }] });
    expect(r.restrictions.some((x) => x.violatingTags.includes('sesame'))).toBe(true);
  });

  it('ingredient_overrides populate the overrides map; block adds a restriction', () => {
    const r = effectiveRestrictions({
      confirmed_profiles: ['vegan'],
      ingredient_overrides: [
        { tag: 'honey', action: 'allow' },
        { tag: 'carmine', action: 'block' },
      ],
    });
    expect(r.overrides).toEqual({ honey: 'allow', carmine: 'block' });
    expect(r.restrictions.some((x) => x.violatingTags.includes('carmine'))).toBe(true);
  });

  it('an unknown tag in restricted_ingredients is ignored, never invented', () => {
    const r = effectiveRestrictions({ restricted_ingredients: [{ tag: 'not_a_real_tag' }], confirmed_profiles: ['peanut'] });
    expect(r.restrictions.some((x) => x.category === 'tag:not_a_real_tag')).toBe(false);
  });
});

describe('overlayCategoryFor', () => {
  it('resolves jain and swaminarayan (BAPS) to their own variance-point-carrying categories', () => {
    expect(overlayCategoryFor({ religious_overlay: 'jain' })).toBe('jain');
    expect(overlayCategoryFor({ religious_overlay: 'swaminarayan' })).toBe('baps');
  });

  it('resolves the legacy community column the same way', () => {
    expect(overlayCategoryFor({ community: 'jain' })).toBe('jain');
    expect(overlayCategoryFor({ community: 'baps' })).toBe('baps');
  });

  it('resolves nong/satvik to nong, halal to halal', () => {
    expect(overlayCategoryFor({ religious_overlay: 'nong' })).toBe('nong');
    expect(overlayCategoryFor({ religious_overlay: 'satvik' })).toBe('nong');
    expect(overlayCategoryFor({ religious_overlay: 'halal' })).toBe('halal');
  });

  it('returns null for no overlay / no user, never throws', () => {
    expect(overlayCategoryFor({})).toBeNull();
    expect(overlayCategoryFor(null)).toBeNull();
    expect(overlayCategoryFor(undefined)).toBeNull();
  });
});
