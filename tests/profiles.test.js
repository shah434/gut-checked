// ============================================
// profiles.test.js — effectiveRestrictions() → the evaluator's profile input
// (F2 #3b). Also verifies the cross-schema (new/old column) fallback.
// ============================================
import { describe, it, expect } from 'vitest';
import { effectiveRestrictions } from '../src/profiles.js';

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

  it('swaminarayan maps to nong for Phase 1', () => {
    const r = effectiveRestrictions({ religious_overlay: 'swaminarayan' });
    expect(catOf(r, 'nong')).toBeDefined();
  });

  it('jain overlay sets legacyOverlay and does NOT add a jain watchlist restriction', () => {
    const r = effectiveRestrictions({ religious_overlay: 'jain', overlay_strictness: 'moderate' });
    expect(r.legacyOverlay).toBe('jain');
    expect(r.strictness).toBe('moderate');
    expect(r.restrictions.some((x) => x.category === 'jain')).toBe(false);
    expect(r.hasProfile).toBe(true);
  });
});

describe('effectiveRestrictions — cross-schema fallback (prod has old columns)', () => {
  it('community=jain (no religious_overlay) → legacyOverlay jain, strictness from old column', () => {
    const r = effectiveRestrictions({ community: 'jain', strictness: 'strict' });
    expect(r.legacyOverlay).toBe('jain');
    expect(r.strictness).toBe('strict');
  });

  it('community=baps → swaminarayan → nong', () => {
    const r = effectiveRestrictions({ community: 'baps' });
    expect(catOf(r, 'nong')).toBeDefined();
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
