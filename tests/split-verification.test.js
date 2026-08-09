// ============================================
// split-verification.test.js — the safety net that makes it acceptable to send
// Claude the SPLIT items instead of the raw label.
//
// The whole design rests on one bet: a bad split can be caught in code, so the
// label only needs to be sent on the scans where the check fails. These tests
// are that bet. If verifySplitPreservesTags can be made to return ok on a split
// that lost a concerning ingredient, the cheap path is unsafe and the gate has
// to open on every scan.
// ============================================
import { describe, it, expect } from 'vitest';
import { splitIngredientText } from '../src/ingredient-split.js';
import { verifySplitPreservesTags, rawLabelReason } from '../src/ingredient-tagging.js';
import { findAllTagsByAlias } from '../src/watchlist.js';

const check = (raw) => {
  const split = splitIngredientText(raw);
  const verification = verifySplitPreservesTags(raw, split.ingredients);
  return { split, verification, reason: rawLabelReason(split, verification) };
};

describe('findAllTagsByAlias — completeness, with the tagger own guards', () => {
  it('finds EVERY tag in a label, not just the first', () => {
    const found = findAllTagsByAlias('Sugar, Gelatin, Wheat Flour, Carmine, Salt');
    expect(found).toEqual(expect.arrayContaining(['gelatin', 'wheat', 'carmine']));
  });

  it('applies the same word guards as findTagByAlias — no phantom drops', () => {
    // If the checker matched more loosely than the tagger, every scan with
    // "coconut milk" would report a phantom dropped tag and the gate would
    // open constantly, training everyone to ignore it.
    expect(findAllTagsByAlias('coconut milk, oat milk')).not.toContain('milk_solids');
    expect(findAllTagsByAlias('milk-free chocolate')).not.toContain('milk_solids');
  });

  it('returns [] for empty or unmatched text without throwing', () => {
    expect(findAllTagsByAlias('')).toEqual([]);
    expect(findAllTagsByAlias(null)).toEqual([]);
    expect(findAllTagsByAlias('kombucha, sunshine')).toEqual([]);
  });
});

describe('verifySplitPreservesTags — outcome check, not a rules check', () => {
  it('passes when the split preserved every concerning ingredient', () => {
    const { verification } = check('Sugar, Gelatin, Wheat Flour, Salt');
    expect(verification.ok).toBe(true);
    expect(verification.dropped).toEqual([]);
  });

  it('passes on the live Oreo record', () => {
    const { verification } = check('unbleached enriched flour (wheat flour, niacin, reduced iron, thiamine mononitrate {vitamin b1}, riboflavin {vitamin b2}, folic acid), sugar, palm and/or canola oil, cocoa (processed with alkali), high fructose corn syrup, leavening (baking soda and/or calcium phosphate), salt, soy lecithin, chocolate, artificial flavor,');
    expect(verification.ok).toBe(true);
  });

  it('CATCHES a tag destroyed by a bad split — the case this exists for', () => {
    // A split through the middle of a MULTI-WORD alias whose parts are not
    // themselves aliases. meat_stock knows "chicken stock"; it does not know
    // "chicken" or "stock", so cutting between them destroys the tag with no
    // other rule noticing.
    const raw = 'Water, Chicken Stock, Salt';
    const mangled = [{ name: 'Water' }, { name: 'Chicken' }, { name: 'Stock' }, { name: 'Salt' }];
    const verification = verifySplitPreservesTags(raw, mangled);
    expect(verification.ok).toBe(false);
    expect(verification.dropped).toContain('meat_stock');
  });

  // Found while writing the test above, and worth keeping: a mangled
  // "Mono- | and Diglycerides" survives, because `diglycerides` is an alias in
  // its own right. Overlapping aliases give the dictionary redundancy against
  // exactly this failure — the more sub-aliases a tag has, the more split
  // damage it absorbs. Not a reason to relax the splitter, but it means real
  // drops are rarer than the mechanism suggests.
  it('a split that lands inside a REDUNDANT alias set still survives', () => {
    const raw = 'Sugar, Mono- and Diglycerides, Salt';
    const mangled = [{ name: 'Sugar' }, { name: 'Mono-' }, { name: 'and Diglycerides' }, { name: 'Salt' }];
    expect(verifySplitPreservesTags(raw, mangled).ok).toBe(true);
  });

  it('catches a tag lost because an item was dropped entirely', () => {
    const raw = 'Sugar, Gelatin, Salt';
    const verification = verifySplitPreservesTags(raw, [{ name: 'Sugar' }, { name: 'Salt' }]);
    expect(verification.ok).toBe(false);
    expect(verification.dropped).toContain('gelatin');
  });

  it('passes when the label has nothing concerning in it at all', () => {
    const { verification } = check('Water, Sugar, Citric Acid, Natural Colour');
    expect(verification.ok).toBe(true);
  });

  it('does not care about ITEM COUNT, only about surviving tags', () => {
    // Over-splitting is a safe error: every fragment still gets matched.
    const raw = 'Cheddar Cheese (Cultured Milk, Salt)';
    const over = [{ name: 'Cheddar Cheese (Cultured Milk' }, { name: 'Salt)' }];
    expect(verifySplitPreservesTags(raw, over).ok).toBe(true);
  });
});

describe('rawLabelReason — when to spend the extra tokens', () => {
  it('returns null on an ordinary clean label (the cheap path)', () => {
    expect(check('Sugar, Wheat Flour, Palm Oil, Salt').reason).toBeNull();
  });

  it('returns null on all three live records — the common case must be cheap', () => {
    const live = [
      'unbleached enriched flour (wheat flour, niacin, reduced iron, thiamine mononitrate {vitamin b1}, riboflavin {vitamin b2}, folic acid), sugar, palm and/or canola oil, cocoa (processed with alkali), high fructose corn syrup, leavening (baking soda and/or calcium phosphate), salt, soy lecithin, chocolate, artificial flavor,',
      'Sugar, palm oil, HAZELNUTS 13%, skimmed MILK powder 8.7%, low-fat cocoa 7.4%, emulsifiers: lecithin [SOYA]; vanillin. Gluten free',
    ];
    for (const rec of live) expect(check(rec).reason, rec.slice(0, 40)).toBeNull();
  });

  it('opens the gate when a tag was dropped', () => {
    const split = { usable: true, warnings: [], ingredients: [{ name: 'Sugar' }] };
    const verification = { ok: false, dropped: ['gelatin'] };
    expect(rawLabelReason(split, verification)).toBe('dropped_tags:gelatin');
  });

  it('opens the gate on unbalanced brackets', () => {
    const { reason } = check('Cheese (cultured milk, salt, Sugar, Wheat');
    expect(reason).toMatch(/^warn:unbalanced_brackets/);
  });

  it('opens the gate when the text was unreadable', () => {
    expect(check('चीनी, गेहूं का आटा, नमक').reason).toBe('unusable');
    expect(check('').reason).toBe('unusable');
  });

  it('opens the gate on a lone long item — the split probably did not happen', () => {
    const split = { usable: true, warnings: [], ingredients: [{ name: 'a'.repeat(80) }] };
    expect(rawLabelReason(split, { ok: true, dropped: [] })).toBe('single_long_item');
  });

  it('opens the gate on a trailing-hyphen fragment', () => {
    const split = { usable: true, warnings: [], ingredients: [{ name: 'Sugar' }, { name: 'Mono-' }] };
    expect(rawLabelReason(split, { ok: true, dropped: [] })).toBe('fragment_hyphen');
  });

  it('opens the gate on a tail cut off mid-bracket', () => {
    const split = { usable: true, warnings: [], ingredients: [{ name: 'Sugar' }, { name: 'Cheese (cultured mi' }] };
    expect(rawLabelReason(split, { ok: true, dropped: [] })).toBe('truncated_tail');
  });

  it('reports a reason string, never a bare boolean — the logs name the trigger', () => {
    const r = check('Cheese (cultured milk, salt, Sugar, Wheat').reason;
    expect(typeof r).toBe('string');
    expect(r.length).toBeGreaterThan(0);
  });
});
