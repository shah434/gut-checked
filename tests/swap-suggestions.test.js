// ============================================
// swap-suggestions.test.js — pure-logic tests (no mocks needed, which is
// itself the point: this module makes no network calls after the Kroger tier
// was cut — see the module header for why).
// ============================================
import { describe, it, expect, beforeEach } from 'vitest';
import { suggestSwap, pickReason, genericSwap, SWAP_SEED } from '../src/swap-suggestions.js';
import { renderSwapSuggestion, renderVerdict } from '../src/verdict.js';
import { evaluateVerdict } from '../src/verdict-eval.js';

const sugarClaim = [{ nutrient: 'sugars', value: 40, threshold: 21, text: 'high in sugar (40g per 100g)' }];
const palmOilFootnote = [{ name: 'Palm Oil', tag: 'palm_oil' }];

beforeEach(() => { SWAP_SEED.length = 0; });

describe('pickReason', () => {
  it('picks the leading nutrient claim', () => {
    expect(pickReason(sugarClaim, [])).toEqual({ kind: 'nutrient', nutrient: 'sugars' });
  });

  it('falls back to palm_oil when there is no nutrient claim', () => {
    expect(pickReason([], palmOilFootnote)).toEqual({ kind: 'palm_oil' });
  });

  it('prefers the nutrient claim when both are present — at most one line', () => {
    expect(pickReason(sugarClaim, palmOilFootnote)).toEqual({ kind: 'nutrient', nutrient: 'sugars' });
  });

  it('returns null when there is nothing actionable', () => {
    expect(pickReason([], [])).toBeNull();
    expect(pickReason([{ nutrient: 'fiber' }], [{ tag: 'gelatin' }])).toBeNull();
  });
});

describe('genericSwap — advice, never a claim about a specific product', () => {
  it('covers all four reasons', () => {
    for (const reason of [
      { kind: 'nutrient', nutrient: 'sugars' },
      { kind: 'nutrient', nutrient: 'sodium' },
      { kind: 'nutrient', nutrient: 'satfat' },
      { kind: 'palm_oil' },
    ]) {
      expect(genericSwap(reason), JSON.stringify(reason)).not.toBeNull();
    }
  });

  it('names no brand, product or retailer', () => {
    for (const reason of [
      { kind: 'nutrient', nutrient: 'sugars' },
      { kind: 'nutrient', nutrient: 'sodium' },
      { kind: 'nutrient', nutrient: 'satfat' },
      { kind: 'palm_oil' },
    ]) {
      const { text } = genericSwap(reason);
      expect(text).not.toMatch(/kroger|walmart|instacart|target|amazon/i);
    }
  });

  // The advice has to work in an Indian grocery as well as a US supermarket —
  // that is the whole reason the named-product tier was cut.
  it('gives palm oil a concrete, shelf-checkable alternative', () => {
    expect(genericSwap({ kind: 'palm_oil' }).text).toMatch(/sunflower|rice bran|groundnut/i);
  });

  it('makes no health claim and issues no instruction', () => {
    for (const reason of [{ kind: 'nutrient', nutrient: 'sugars' }, { kind: 'palm_oil' }]) {
      const { text } = genericSwap(reason);
      expect(text).not.toMatch(/healthy|healthier|better for you|you should|avoid this|dangerous/i);
    }
  });
});

describe('suggestSwap', () => {
  it('returns null when nothing was flagged', () => {
    expect(suggestSwap({ productClaims: [], footnotes: [] })).toBeNull();
  });

  it('returns the generic line for a flagged nutrient', () => {
    expect(suggestSwap({ productClaims: sugarClaim, footnotes: [] }).tier).toBe('generic');
  });

  it('works with no upc at all — a label-photo scan still gets advice', () => {
    expect(suggestSwap({ productClaims: sugarClaim, footnotes: [], upc: null }).tier).toBe('generic');
  });

  it('is safe on empty/missing input', () => {
    expect(suggestSwap()).toBeNull();
    expect(suggestSwap({})).toBeNull();
  });

  it('prefers a hand-verified seed entry over the generic line', () => {
    SWAP_SEED.push({
      forUpc: '111', reasonKind: 'nutrient', reasonValue: 'sugars',
      altUpc: '222', altName: 'Zero Sugar Cola', note: 'same brand, 0g sugar per 100ml',
    });
    expect(suggestSwap({ productClaims: sugarClaim, footnotes: [], upc: '111' }))
      .toEqual({ text: 'Try Zero Sugar Cola instead — same brand, 0g sugar per 100ml', tier: 'seed' });
  });

  it('does not apply a seed entry to a different product', () => {
    SWAP_SEED.push({ forUpc: '999', reasonKind: 'nutrient', reasonValue: 'sugars', altUpc: '2', altName: 'X', note: 'y' });
    expect(suggestSwap({ productClaims: sugarClaim, footnotes: [], upc: '111' }).tier).toBe('generic');
  });

  it('does not apply a seed entry for a different reason', () => {
    SWAP_SEED.push({ forUpc: '111', reasonKind: 'nutrient', reasonValue: 'sodium', altUpc: '2', altName: 'X', note: 'y' });
    expect(suggestSwap({ productClaims: sugarClaim, footnotes: [], upc: '111' }).tier).toBe('generic');
  });

  it('ships with an EMPTY seed table — an unverified pair is worse than none', async () => {
    const fresh = await import('../src/swap-suggestions.js?fresh');
    expect(fresh.SWAP_SEED).toEqual([]);
  });
});

describe('the swap line inside a real message', () => {
  const ing = (name, tag) => ({ name, tag, confidence: 1, source: 'dictionary' });

  it('returns null when there is nothing to say', () => {
    expect(renderSwapSuggestion(null)).toBeNull();
    expect(renderSwapSuggestion({})).toBeNull();
  });

  it('uses its own glyph, distinct from every verdict symbol and the other lines', () => {
    const line = renderSwapSuggestion({ text: 'x', tier: 'generic' });
    for (const sym of ['✅', '❌', '⚠️', '❓', '🚫', '📊', '🧾']) expect(line).not.toContain(sym);
    expect(line).toContain('🔄');
  });

  it('sits BELOW the footnote — least certain line goes last', () => {
    const evald = evaluateVerdict([ing('Palm Oil', 'palm_oil')], null);
    const swap = suggestSwap({ productClaims: [], footnotes: evald.footnotes });
    const msg = renderVerdict({ ...evald, productName: 'Biscuits', swap });
    expect(msg.indexOf('🧾 Worth knowing:')).toBeLessThan(msg.indexOf('🔄'));
  });

  it('is absent when no swap field is passed at all (stale cache path)', () => {
    const msg = renderVerdict({ mode: 'verdict', verdict: 'safe', productName: 'X', profileLabel: 'Vegetarian' });
    expect(msg).not.toContain('🔄');
  });
});
