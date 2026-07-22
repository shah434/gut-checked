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
    expect(findTriggeredCategory(user, { wheat: 1 }, profile, ['wheat'])).toBe('gluten_free');
  });

  it('does not fire below minConfirmed', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    // vegan's discriminators need 2 combined hits; honey only counts toward vegan.
    expect(findTriggeredCategory(user, { honey: 1 }, profile, ['honey'])).toBeNull();
  });

  it('fires vegan once discriminator hits reach minConfirmed across tags', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { milk_solids: 1, honey: 1 }, profile, ['honey'])).toBe('vegan');
  });

  it('never re-asks a category already confirmed', () => {
    const user = { confirmed_profiles: ['gluten_free'] };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { wheat: 5 }, profile, ['wheat'])).toBeNull();
  });

  it('never re-asks a category the user already declined', () => {
    const user = { declined_asks: ['gluten_free'] };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { wheat: 5 }, profile, ['wheat'])).toBeNull();
  });

  it('a Jain user is never asked jain or nong again (nong is covered via the extends graph)', () => {
    const user = { religious_overlay: 'jain' };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { potato: 5, onion: 5, garlic: 5 }, profile, ['potato', 'onion', 'garlic'])).toBeNull();
  });

  it('a Jain user CAN still be asked about an allergy category (peanut)', () => {
    const user = { religious_overlay: 'jain' };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { peanut: 1 }, profile, ['peanut'])).toBe('peanut');
  });

  it('allergy categories outrank lifestyle categories in the same turn', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    const hits = { wheat: 1, peanut: 1 }; // both gluten_free and peanut are eligible
    expect(findTriggeredCategory(user, hits, profile, ['wheat', 'peanut'])).toBe('peanut');
  });

  // Live bug (caught in prod after the Jain migration deploy): a Lay's chips
  // scan (potatoes, vegetable oil, salt — no peanut) asked "want me to
  // always flag peanut?" because peanut's CUMULATIVE count from past scans
  // had crossed the threshold. The ask must be contextually relevant to what
  // the user is looking at right now, not just "ready" from prior evidence.
  it('does NOT fire on a scan unrelated to the category, even after past scans already crossed the threshold', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { peanut: 3 }, profile, ['potato', 'vegetable_oil'])).toBeNull();
  });

  it('fires once a scan that DOES contain the category discriminator arrives, even if the threshold was already crossed earlier', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { peanut: 3 }, profile, ['peanut'])).toBe('peanut');
  });

  it('treats a missing currentScanTags as "nothing in this scan" — never fires, not a silent default-to-old-behavior', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { wheat: 5 }, profile)).toBeNull();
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
