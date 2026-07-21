// ============================================
// verdict.test.js — pure-logic tests for the §4.5 message-anatomy renderer
// (PRD P1-21..24, P1-28, P1-29b).
// ============================================
import { describe, it, expect } from 'vitest';
import {
  renderVerdict, receiptLine, orderNotable,
  SYMBOL, ALLERGY_SELFCHECK, DISCLOSURE_ORDER,
} from '../src/verdict.js';

describe('receiptLine', () => {
  it('names the profile when set', () => {
    expect(receiptLine('Parle-G Gold', 'Vegan, Nut allergy'))
      .toBe('Parle-G Gold · checked against: Vegan, Nut allergy');
  });
  it('uses the no-diet framing verbatim when no profile (P1-21)', () => {
    expect(receiptLine('Parle-G Gold', null))
      .toBe('Parle-G Gold · checked against: no diet set — showing everything notable');
  });
  it('omits the product prefix when the product is unknown', () => {
    expect(receiptLine(null, 'Vegan')).toBe('checked against: Vegan');
  });
});

describe('orderNotable (P1-22 disclosure order)', () => {
  it('sorts into veg-then gluten→peanut→onion/garlic→egg→dairy', () => {
    const input = [
      { category: 'dairy_free', text: 'd' },
      { category: 'peanut', text: 'p' },
      { category: 'gluten_free', text: 'g' },
      { category: 'eggless', text: 'e' },
      { category: 'nong', text: 'o' },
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
  it('exposes the canonical order for reuse', () => {
    expect(DISCLOSURE_ORDER).toEqual(['gluten_free', 'peanut', 'nong', 'eggless', 'dairy_free']);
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
    expect(msg).toContain('❌ Better skip this — contains gelatin (animal-derived), which isn\'t Vegan');
    expect(msg).toContain('⚠️ Heads up: may contain tree nuts (shared facility)');
    expect(msg).toContain('Parle-G Gold · checked against: Vegan, Nut allergy');
    expect(msg).toContain(ALLERGY_SELFCHECK);
    expect(msg).toContain('Reply "why" for details');
  });

  it('✅ safe with nothing flagged still carries the receipt', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Amul Cheese', profileLabel: 'Vegetarian',
      deciding: null, hint: 'Reply "menu" for options',
    });
    expect(msg.split('\n')[0]).toBe('✅ Safe for you — nothing flagged');
    expect(msg).toContain('Amul Cheese · checked against: Vegetarian');
  });

  it('adds the allergy self-check line even on a ✅ (P1-29b)', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Safe Snack', profileLabel: 'Peanut allergy',
      deciding: null, hasAllergyTag: true,
    });
    expect(msg.startsWith('✅')).toBe(true);
    expect(msg).toContain(ALLERGY_SELFCHECK);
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
    expect(msg.split('\n')[0]).toBe('❓ Can\'t say for sure — "natural flavors" isn\'t specified');
    expect(msg).toContain('Want me to check the manufacturer\'s site?');
    expect(msg).toContain('Mystery Mix · checked against: Vegan');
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
    expect(msg.split('\n')[0]).toBe('❌ Not vegetarian — contains gelatin (animal-derived)');
    expect(msg).toContain('• Gluten: contains wheat (maida)');
    expect(msg).toContain('checked against: no diet set — showing everything notable');
  });

  it('a plain vegetarian product discloses without a false NOT-SAFE (P1-22)', () => {
    const msg = renderVerdict({
      mode: 'disclosure', productName: 'Lay\'s Classic', profileLabel: null,
      vegCall: { verdict: 'safe' },
      notable: [{ category: 'dairy_free', text: 'Dairy: contains milk solids' }],
    });
    expect(msg.split('\n')[0]).toBe('✅ Vegetarian');
    expect(msg).toContain('• Dairy: contains milk solids');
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
