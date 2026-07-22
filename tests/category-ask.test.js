// ============================================
// category-ask.test.js — P1-40/41/43 contextual category-ask trigger (F4).
// Pure-logic only: flag counting, threshold detection, and the row-pick →
// profile-write mapping. Sending and pending wiring are exercised live.
// ============================================
import { describe, it, expect } from 'vitest';
import { incrementFlagHits, findTriggeredCategory, buildCategoryAsk, resolveCategoryPick } from '../src/category-ask.js';
import { effectiveRestrictions } from '../src/profiles.js';

describe('incrementFlagHits', () => {
  it('counts each distinct tag once per scan', () => {
    const hits = incrementFlagHits({}, [
      { name: 'Wheat flour', tag: 'wheat' },
      { name: 'Wheat gluten', tag: 'wheat' },
      { name: 'Salt', tag: null },
    ]);
    expect(hits).toEqual({ wheat: 1 });
  });

  it('accumulates across scans without mutating the input', () => {
    const user = { flag_hits: { wheat: 1 } };
    const hits = incrementFlagHits(user, [{ name: 'Barley malt', tag: 'barley' }]);
    expect(hits).toEqual({ wheat: 1, barley: 1 });
    expect(user.flag_hits).toEqual({ wheat: 1 }); // untouched
  });

  it('handles a user with no flag_hits yet', () => {
    expect(incrementFlagHits(null, [{ tag: 'peanut' }])).toEqual({ peanut: 1 });
  });
});

describe('findTriggeredCategory', () => {
  it('fires gluten_free once wheat hits reach minConfirmed', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { wheat: 1 }, profile)).toBe('gluten_free');
  });

  it('does not fire below minConfirmed', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    // vegan's discriminators need 2 combined hits; honey only counts toward vegan.
    expect(findTriggeredCategory(user, { honey: 1 }, profile)).toBeNull();
  });

  it('fires vegan once discriminator hits reach minConfirmed across tags', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { milk_solids: 1, honey: 1 }, profile)).toBe('vegan');
  });

  it('never re-asks a category already confirmed', () => {
    const user = { confirmed_profiles: ['gluten_free'] };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { wheat: 5 }, profile)).toBeNull();
  });

  it('never re-asks a category the user already declined', () => {
    const user = { declined_asks: ['gluten_free'] };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { wheat: 5 }, profile)).toBeNull();
  });

  it('a Jain (legacy overlay) user is never asked jain or nong again', () => {
    const user = { religious_overlay: 'jain' };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { root_veg: 5, onion: 5, garlic: 5 }, profile)).toBeNull();
  });

  it('a Jain user is never asked vegetarian/vegan/halal/gluten_free/dairy_free either — Jain already implies them or is incompatible', () => {
    const user = { religious_overlay: 'jain' };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { gelatin: 5, milk_solids: 5, honey: 5, pork: 5, wheat: 5 }, profile)).toBeNull();
  });

  it('a Jain user CAN still be asked about an allergy category (peanut)', () => {
    const user = { religious_overlay: 'jain' };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { peanut: 1 }, profile)).toBe('peanut');
  });

  it('allergy categories outrank lifestyle categories in the same turn', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    const hits = { wheat: 1, peanut: 1 }; // both gluten_free and peanut are eligible
    expect(findTriggeredCategory(user, hits, profile)).toBe('peanut');
  });
});

describe('buildCategoryAsk', () => {
  it('builds numbered rows matching the category pickerRows', () => {
    const ask = buildCategoryAsk('gluten_free');
    expect(ask.rows.map((r) => r.title)).toEqual(['Gluten-free', 'None — just those ingredients']);
    expect(ask.rows[0].id).toBe('1');
    expect(ask.fallbackText).toContain('1 — Gluten-free');
  });
});

describe('resolveCategoryPick', () => {
  it('a single-category row resolves to its confirmed_profiles', () => {
    expect(resolveCategoryPick('gluten_free', 'Gluten-free')).toEqual({ confirmed_profiles: ['gluten_free'] });
  });

  it('a religious-overlay row resolves to religious_overlay', () => {
    expect(resolveCategoryPick('jain', 'Jain')).toEqual({ religious_overlay: 'jain' });
  });

  it('a "None" row declines regardless of category', () => {
    expect(resolveCategoryPick('gluten_free', 'None — just those ingredients')).toEqual({ decline: true });
    expect(resolveCategoryPick('peanut', 'None — just this ingredient')).toEqual({ decline: true });
  });

  it('the lactose-free row restricts only the lactose tag, not the whole dairy_free category', () => {
    expect(resolveCategoryPick('dairy_free', 'Lactose-free (certified dairy OK)'))
      .toEqual({ restricted_ingredient_tag: 'lactose' });
  });

  it('"Both" on jain/nong merges to religious_overlay jain (the legacy superset)', () => {
    expect(resolveCategoryPick('jain', 'Both')).toEqual(
      expect.objectContaining({ religious_overlay: 'jain' })
    );
    expect(resolveCategoryPick('nong', 'Both')).toEqual(
      expect.objectContaining({ religious_overlay: 'jain' })
    );
  });

  it('"Both" on vegan merges to the full vegan expansion', () => {
    const action = resolveCategoryPick('vegan', 'Both');
    expect(action.base_diet).toBe('vegan');
    expect(action.confirmed_profiles.sort()).toEqual(['eggless', 'vegan', 'vegetarian']);
  });

  it('an unrecognized label returns null', () => {
    expect(resolveCategoryPick('gluten_free', 'Not a real row')).toBeNull();
  });
});
