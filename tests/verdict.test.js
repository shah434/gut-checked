// ============================================
// verdict.test.js — pure-logic tests for the §4.5 message-anatomy renderer
// (PRD P1-21..24, P1-28, P1-29b).
// ============================================
import { describe, it, expect } from 'vitest';
import {
  renderVerdict, receiptLine, orderNotable, renderWhyExplanation, renderPreparedFoodVerdict,
  SYMBOL, ALLERGY_SELFCHECK, ALLERGY_SELFCHECK_CALM, DISCLOSURE_ORDER,
} from '../src/verdict.js';

describe('receiptLine', () => {
  it('names the profile when set', () => {
    expect(receiptLine('Parle-G Gold', 'Vegan, Nut allergy'))
      .toBe('Parle-G Gold · checked against: Vegan, Nut allergy');
  });
  it('uses the no-diet framing verbatim when no profile (P1-21)', () => {
    expect(receiptLine('Parle-G Gold', null))
      .toBe('Parle-G Gold · checked against: no diet set — say "change my diet" anytime');
  });
  it('omits the product prefix when the product is unknown', () => {
    expect(receiptLine(null, 'Vegan')).toBe('checked against: Vegan');
  });
});

describe('orderNotable (P1-22 disclosure order)', () => {
  it('sorts into gluten→peanut→onion/garlic/potato→egg→dairy', () => {
    const input = [
      { category: 'dairy_free', text: 'd' },
      { category: 'peanut', text: 'p' },
      { category: 'gluten_free', text: 'g' },
      { category: 'eggless', text: 'e' },
      { category: 'onion_garlic_potato', text: 'o' },
    ];
    expect(orderNotable(input).map((n) => n.text)).toEqual(['g', 'p', 'o', 'e', 'd']);
  });
  it('keeps unknown categories after known ones, stably', () => {
    const input = [
      { category: 'mystery', text: 'm1' },
      { category: 'gluten_free', text: 'g' },
      { category: 'other', text: 'm2' },
    ];
    expect(orderNotable(input).map((n) => n.text)).toEqual(['g', 'm1', 'm2']);
  });
  // 'onion_garlic_potato' replaces the old 'nong' entry (2026-07-23, NONG
  // retirement) — same disclosure bullet, now driven by tag.notableGroup
  // instead of tag.category, and expanded to also cover potato.
  it('exposes the canonical order for reuse', () => {
    expect(DISCLOSURE_ORDER).toEqual(['gluten_free', 'peanut', 'onion_garlic_potato', 'eggless', 'dairy_free']);
  });
});

describe('renderVerdict — verdict mode', () => {
  it('❌ names the ingredient AND the restriction it violates (P1-23)', () => {
    const msg = renderVerdict({
      mode: 'verdict',
      verdict: 'not_safe',
      productName: 'Parle-G Gold',
      profileLabel: 'Vegan, Nut allergy',
      deciding: { name: 'gelatin', detail: 'animal-derived', violates: 'Vegan' },
      cautions: [{ name: 'may contain tree nuts', detail: 'shared facility' }],
      hasAllergyTag: true,
      hint: 'Reply "why" for details',
    });
    expect(msg).toContain('Parle-G Gold is ❌ Better skip this — contains gelatin (animal-derived), which isn\'t Vegan');
    expect(msg).toContain('⚠️ Heads up: may contain tree nuts (shared facility)');
    expect(msg).toContain('checked against: Vegan, Nut allergy');
    expect(msg).not.toContain('Parle-G Gold · checked against'); // name lives in line 1 now, not the receipt
    expect(msg).toContain(ALLERGY_SELFCHECK);
    expect(msg).toContain('Reply "why" for details');
  });

  it('✅ safe with nothing flagged still carries the receipt', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Amul Cheese', profileLabel: 'Vegetarian',
      deciding: null, hint: 'Reply "menu" for options',
    });
    expect(msg.split('\n')[0]).toBe('Amul Cheese is ✅ Safe for you — nothing flagged');
    expect(msg).toContain('checked against: Vegetarian');
  });

  it('still carries an allergy self-check line on a ✅ (P1-29b) — but the CALM variant', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Safe Snack', profileLabel: 'Peanut allergy',
      deciding: null, hasAllergyTag: true,
    });
    expect(msg.startsWith('Safe Snack is ✅')).toBe(true);
    expect(msg).toContain(ALLERGY_SELFCHECK_CALM);
    // The loud ⚠️ variant is reserved for reads where we might be wrong.
    expect(msg).not.toContain(ALLERGY_SELFCHECK);
  });

  it('promotes the allergy line into the BODY on a ❓ uncertain read (the case where being wrong matters)', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'uncertain',
      productName: 'Mystery Mix', profileLabel: 'Peanut allergy',
      uncertain: { reason: 'natural flavors — source unclear', nextAction: 'Want me to check the maker?' },
      hasAllergyTag: true,
      hint: 'Reply "why" for details',
    });
    expect(msg).toContain(ALLERGY_SELFCHECK);
    expect(msg).not.toContain(ALLERGY_SELFCHECK_CALM);
    // "In the body" = above the receipt line, not trailing after it.
    expect(msg.indexOf(ALLERGY_SELFCHECK)).toBeLessThan(msg.indexOf('checked against:'));
  });

  it('promotes the allergy line on a ❌ too — a negative read is not a confident-safe read', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe',
      productName: 'Nutty Bar', profileLabel: 'Peanut allergy',
      deciding: { name: 'peanut', detail: null, violates: 'Peanut allergy' },
      hasAllergyTag: true,
    });
    expect(msg).toContain(ALLERGY_SELFCHECK);
    expect(msg.indexOf(ALLERGY_SELFCHECK)).toBeLessThan(msg.indexOf('checked against:'));
  });

  it('never shows an allergy line at all when no allergy tag is present, in either variant', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Plain Rice', profileLabel: 'Vegetarian', deciding: null,
    });
    expect(msg).not.toContain(ALLERGY_SELFCHECK);
    expect(msg).not.toContain(ALLERGY_SELFCHECK_CALM);
  });

  it('❓ uncertain names its reason and one next action (P1-24)', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'uncertain',
      productName: 'Mystery Mix', profileLabel: 'Vegan',
      uncertain: {
        reason: '"natural flavors" isn\'t specified',
        nextAction: 'Want me to check the manufacturer\'s site?',
      },
    });
    expect(msg.split('\n')[0]).toBe('Mystery Mix is ❓ Can\'t say for sure — "natural flavors" isn\'t specified');
    expect(msg).toContain('Want me to check the manufacturer\'s site?');
    expect(msg).toContain('checked against: Vegan');
  });
});

describe('renderVerdict — disclosure mode (no diet)', () => {
  it('line 1 is the veg call; receipt says no diet set (P1-22 acceptance)', () => {
    const msg = renderVerdict({
      mode: 'disclosure',
      productName: 'Parle-G Gold',
      profileLabel: null,
      vegCall: { verdict: 'not_safe', deciding: { name: 'gelatin', detail: 'animal-derived' } },
      notable: orderNotable([
        { category: 'gluten_free', text: 'Gluten: contains wheat (maida)' },
      ]),
    });
    expect(msg.split('\n')[0]).toBe('Parle-G Gold is ❌ Not vegetarian — contains gelatin (animal-derived)');
    expect(msg).toContain('• Gluten: contains wheat (maida)');
    expect(msg).toContain('checked against: no diet set — say "change my diet" anytime');
  });

  it('a plain vegetarian product discloses without a false NOT-SAFE (P1-22)', () => {
    const msg = renderVerdict({
      mode: 'disclosure', productName: 'Lay\'s Classic', profileLabel: null,
      vegCall: { verdict: 'safe' },
      notable: [{ category: 'dairy_free', text: 'Dairy: contains milk solids' }],
    });
    expect(msg.split('\n')[0]).toBe('Lay\'s Classic is ✅ Vegetarian');
    expect(msg).toContain('• Dairy: contains milk solids');
  });
});

describe('renderVerdict — personalized receipt (diet set + own customizations)', () => {
  it('uses the personalized line when a diet is set AND the user has customizations', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Tillamook Creamery Cheese Blend', profileLabel: 'Vegetarian',
      customizedCount: 2, deciding: null,
    });
    expect(msg.split('\n')[0]).toBe('Tillamook Creamery Cheese Blend is ✅ Safe for you — nothing flagged');
    expect(msg).toContain('I checked against your Vegetarian diet and 2 ingredients customized to you');
    expect(msg).not.toContain('checked against: Vegetarian'); // the OLD, non-personalized phrasing
    expect(msg).not.toContain('Tillamook Creamery Cheese Blend · I checked'); // name isn't repeated in the receipt
  });

  it('singularizes "ingredient" for a count of 1', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: null, profileLabel: 'Vegan', customizedCount: 1, deciding: null,
    });
    expect(msg).toContain('I checked against your Vegan diet and 1 ingredient customized to you');
  });

  it('falls back to the standard receipt when a diet is set but nothing is customized', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Amul Cheese', profileLabel: 'Vegetarian', customizedCount: 0, deciding: null,
    });
    expect(msg.split('\n')[0]).toBe('Amul Cheese is ✅ Safe for you — nothing flagged');
    expect(msg).toContain('checked against: Vegetarian');
    expect(msg).not.toContain('customized to you');
  });

  it('falls back to the standard receipt in disclosure mode (no diet set) regardless of customizedCount', () => {
    const msg = renderVerdict({
      mode: 'disclosure', productName: 'Lay\'s Classic', profileLabel: null,
      customizedCount: 3, vegCall: { verdict: 'safe' },
    });
    expect(msg).toContain('checked against: no diet set — say "change my diet" anytime');
    expect(msg).not.toContain('customized to you');
  });
});

describe('renderVerdict — transcript ends on strength (P1-28)', () => {
  it('never ends on a blank line or a question mark for a completed verdict', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe',
      productName: 'X', profileLabel: 'Vegan',
      deciding: { name: 'gelatin', violates: 'Vegan' },
    });
    expect(msg.endsWith('\n')).toBe(false);
    expect(msg.trimEnd().endsWith('?')).toBe(false);
  });

  it('uses only the four sanctioned symbols, no decorative emoji (P1-21)', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe',
      productName: 'X', profileLabel: 'Vegan',
      deciding: { name: 'gelatin', detail: 'animal-derived', violates: 'Vegan' },
      cautions: [{ name: 'may contain nuts' }],
      hasAllergyTag: true,
    });
    // Normalize away U+FE0F variation selectors so multi-codepoint symbols
    // like ⚠️ compare on their base pictographic code point.
    const stripVS = (s) => s.replace(/️/g, '');
    const allowed = new Set(Object.values(SYMBOL).map(stripVS));
    const emojiInMsg = [...stripVS(msg)].filter((ch) => /\p{Extended_Pictographic}/u.test(ch));
    for (const e of emojiInMsg) {
      expect(allowed.has(e), `unexpected emoji ${e}`).toBe(true);
    }
  });
});

describe('renderWhyExplanation (P1-25)', () => {
  it('leads with reasoning, then the full list — the ONLY place it appears', () => {
    const evald = {
      mode: 'verdict', verdict: 'not_safe', profileLabel: 'Vegan',
      deciding: { name: 'gelatin', detail: 'animal-derived', violates: 'Vegan' },
    };
    const explained = [
      { name: 'gelatin', tag: 'gelatin', violates: 'Vegan', overridden: false, alwaysWarn: false, source: 'dictionary' },
      { name: 'sugar', tag: null, violates: null, overridden: false, alwaysWarn: false, source: 'dictionary' },
    ];
    const msg = renderWhyExplanation({ evald, explained, productName: 'Gummy Bears', profileLabel: 'Vegan' });
    const lines = msg.split('\n');
    expect(lines[0]).toBe("gelatin is flagged (animal-derived), which isn't Vegan.");
    expect(msg).toContain('Full ingredient list:');
    expect(msg).toContain('❌ gelatin — Vegan');
    expect(msg).toContain('· sugar');
    expect(msg).toContain('Gummy Bears · checked against: Vegan');
    // "why" must lead with reasoning, not open on the ingredient list.
    expect(lines[0]).not.toMatch(/^[❌✅⚠️❓·]/);
  });

  it('marks a model-sourced tag distinctly from a dictionary one', () => {
    const evald = { mode: 'verdict', verdict: 'safe', profileLabel: 'Vegan', deciding: null };
    const explained = [
      { name: 'mystery emulsifier', tag: 'gelatin', violates: 'Vegan', overridden: false, alwaysWarn: false, source: 'model' },
    ];
    const msg = renderWhyExplanation({ evald, explained, productName: null, profileLabel: 'Vegan' });
    expect(msg).toContain("mystery emulsifier — Vegan (Claude's read)");
  });

  it('marks an overridden ingredient as user-cleared, not violating', () => {
    const evald = { mode: 'verdict', verdict: 'safe', profileLabel: 'Jain (Strict)', deciding: null };
    const explained = [
      { name: 'potato starch', tag: 'root_veg', violates: null, overridden: true, alwaysWarn: false, source: 'dictionary' },
    ];
    const msg = renderWhyExplanation({ evald, explained, productName: null, profileLabel: 'Jain (Strict)' });
    expect(msg).toContain('✅ potato starch — you said this is fine');
  });

  it('cross-contamination always shows the shared-facility warning', () => {
    const evald = { mode: 'verdict', verdict: 'safe', profileLabel: 'Peanut allergy', deciding: null };
    const explained = [
      { name: 'may contain peanuts', tag: 'cross_contamination:peanut', violates: null, overridden: false, alwaysWarn: true, source: 'dictionary' },
    ];
    const msg = renderWhyExplanation({ evald, explained, productName: null, profileLabel: 'Peanut allergy' });
    expect(msg).toContain('⚠️ may contain peanuts — shared-facility warning, always shown');
  });

  it('disclosure mode explains the veg call', () => {
    const evald = { mode: 'disclosure', vegCall: { verdict: 'not_safe', deciding: { name: 'gelatin', detail: 'animal-derived' } } };
    const msg = renderWhyExplanation({ evald, explained: [], productName: 'Mystery Snack', profileLabel: null });
    expect(msg.split('\n')[0]).toBe("gelatin is animal-derived, so this isn't vegetarian.");
    expect(msg).toContain('checked against: no diet set — say "change my diet" anytime');
  });
});

describe('renderPreparedFoodVerdict (P1-29a)', () => {
  it('is ALWAYS uncertain — line 1 leads with the uncertain symbol, never safe/not-safe', () => {
    const msg = renderPreparedFoodVerdict({
      dishName: 'Pad Thai', typicalConcerns: ['peanuts', 'egg', 'fish sauce', 'gluten (noodles)'],
      productName: null, profileLabel: 'Peanut allergy',
    });
    expect(msg.startsWith(SYMBOL.uncertain)).toBe(true);
    expect(msg).not.toMatch(/^[✅❌]/);
    expect(msg).toContain('Typically contains: peanuts, egg, fish sauce, gluten (noodles)');
    expect(msg).toContain('ask the cook');
  });

  it('flags the allergy self-check line when a typical concern is allergy-tier', () => {
    const msg = renderPreparedFoodVerdict({
      dishName: 'Pad Thai', typicalConcerns: ['peanuts'], productName: null, profileLabel: null,
    });
    expect(msg).toContain(ALLERGY_SELFCHECK);
  });

  // Ghee is dairy, and dairy is ALLERGY tier now (profiling audit,
  // 2026-07-24) — it correctly DOES show the self-check line, so this case
  // moved to the test above. Onion/garlic/potato stays RELIGIOUS tier
  // (Jain/BAPS identity, not a recognized allergen), so it's the case that
  // still proves "nothing allergy-tier" suppresses the line.
  it('does NOT show the allergy self-check line when nothing typical is allergy-tier', () => {
    const msg = renderPreparedFoodVerdict({
      dishName: 'Jain Thali', typicalConcerns: ['onion', 'potato'], productName: null, profileLabel: null,
    });
    expect(msg).not.toContain(ALLERGY_SELFCHECK);
  });

  it('ghee (dairy) now flags the allergy self-check line too', () => {
    const msg = renderPreparedFoodVerdict({
      dishName: 'Aloo Gobi', typicalConcerns: ['ghee'], productName: null, profileLabel: null,
    });
    expect(msg).toContain(ALLERGY_SELFCHECK);
  });

  it('works with no typical concerns at all (Claude gave a bare dish name)', () => {
    const msg = renderPreparedFoodVerdict({ dishName: 'Mystery Curry', typicalConcerns: [], productName: null, profileLabel: null });
    expect(msg.startsWith(SYMBOL.uncertain)).toBe(true);
    expect(msg).not.toContain('Typically contains');
  });

  it('carries the receipt line and an optional hint, matching other verdict messages', () => {
    const msg = renderPreparedFoodVerdict({
      dishName: 'Beer', typicalConcerns: ['alcohol'], productName: null,
      profileLabel: 'Vegan', hint: 'Reply "why" for details',
    });
    expect(msg).toContain('checked against: Vegan');
    expect(msg).toContain('Reply "why" for details');
  });
});
