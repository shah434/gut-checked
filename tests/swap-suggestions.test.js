// ============================================
// swap-suggestions.test.js — pure-logic tests (no mocks needed, which is
// itself the point: this module makes no network calls after the Kroger tier
// was cut — see the module header for why).
// ============================================
import { describe, it, expect, beforeEach } from 'vitest';
import { suggestSwap, pickReason, genericSwap, verifiedSwap, SWAP_SEED } from '../src/swap-suggestions.js';
import { renderSwapSuggestion, renderSwapOffer, renderVerdict } from '../src/verdict.js';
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

describe('verifiedSwap — the only tier that names a product', () => {
  it('states the measured difference, and the diet clause only when there IS a diet', () => {
    expect(verifiedSwap('Cape Cod Sea Salt', 'sodium', 0.8, 0.4, true)).toEqual({
      text: 'Cape Cod Sea Salt has about 50% less sodium, and fits your diet too.',
      tier: 'verified',
    });
  });

  // "fits your diet too" is a CLAIM. For a user who never set a diet it
  // states something we did not check and they did not ask for.
  it('never claims a diet fit for a user with no diet set', () => {
    const out = verifiedSwap('Cape Cod Sea Salt', 'sodium', 0.8, 0.4, false);
    expect(out.text).toBe('Cape Cod Sea Salt has about 50% less sodium.');
    expect(out.text).not.toMatch(/your diet/);
  });

  // Exactly true for Coke Zero, but "100% less sugar" reads like an artefact.
  it('says "no sugar at all" rather than "100% less"', () => {
    expect(verifiedSwap('Coke Zero Sugar', 'sugars', 10.99, 0, true).text)
      .toBe('Coke Zero Sugar has no sugar at all, and fits your diet too.');
  });

  it('claims nothing about taste, price or availability — none of which we know', () => {
    const { text } = verifiedSwap('X', 'sugars', 40, 10, true);
    expect(text).not.toMatch(/taste|cheap|price|in stock|nearby|store|healthier|better for you/i);
  });

  it('names each nutrient in plain English', () => {
    expect(verifiedSwap('X', 'sugars', 40, 10, true).text).toContain('less sugar');
    expect(verifiedSwap('X', 'satfat', 10, 2, true).text).toContain('less saturated fat');
  });

  it('returns null rather than a meaningless line', () => {
    expect(verifiedSwap(null, 'sodium', 1, 0.5)).toBeNull();
    expect(verifiedSwap('X', 'fiber', 1, 0.5)).toBeNull();      // not a tracked nutrient
    expect(verifiedSwap('X', 'sodium', 1, 1)).toBeNull();        // 0% is not an improvement
    expect(verifiedSwap('X', 'sodium', 0, 0)).toBeNull();        // no division by zero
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

  it('a discovered, verdict-cleared product outranks both other tiers', () => {
    SWAP_SEED.push({ forUpc: '111', reasonKind: 'nutrient', reasonValue: 'sugars', altUpc: '2', altName: 'Seed Pick', note: 'n' });
    const discovered = verifiedSwap('Verified Pick', 'sugars', 40, 10, true);
    const out = suggestSwap({ productClaims: sugarClaim, footnotes: [], upc: '111', discovered });
    expect(out.tier).toBe('verified');
    expect(out.text).toContain('Verified Pick');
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

describe('renderSwapOffer — the verdict shows an offer, not the swap itself (2026-08-11)', () => {
  it('asks rather than states — no product, brand, or measured fact leaks into the verdict', () => {
    const verified = verifiedSwap('Coke Zero Sugar', 'sugars', 10.99, 0, true);
    const line = renderSwapOffer(verified);
    expect(line).toContain('🔄');
    expect(line).toMatch(/reply/i);
    expect(line).not.toContain('Coke Zero Sugar');
    expect(line).not.toMatch(/sugar/i);
  });

  it('returns null on empty/missing input, same as renderSwapSuggestion', () => {
    expect(renderSwapOffer(null)).toBeNull();
    expect(renderSwapOffer({})).toBeNull();
  });

  it('the verdict carries the OFFER text, not the full swap line', () => {
    const swap = genericSwap({ kind: 'nutrient', nutrient: 'sodium' });
    const msg = renderVerdict({ mode: 'verdict', verdict: 'safe', productName: 'X', profileLabel: 'Vegetarian', swap });
    expect(msg).toContain('Want a swap suggestion?');
    expect(msg).not.toContain(swap.text);
  });
});
