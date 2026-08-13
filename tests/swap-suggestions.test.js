// ============================================
// swap-suggestions.test.js — pure-logic tests (no mocks needed, which is
// itself the point: this module makes no network calls after the Kroger tier
// was cut — see the module header for why).
// ============================================
import { describe, it, expect, beforeEach } from 'vitest';
import { suggestSwap, pickReason, genericSwap, verifiedSwap, SWAP_SEED } from '../src/swap-suggestions.js';
import { renderSwapSuggestion, renderSwapOffer, renderVerdict, verdictButtons } from '../src/verdict.js';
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
    expect(pickReason([{ nutrient: 'protein' }], [{ tag: 'gelatin' }])).toBeNull();
  });

  it('fiber is actionable too (2026-08-14) — the refined-carb signal', () => {
    expect(pickReason([{ nutrient: 'fiber' }], [])).toEqual({ kind: 'nutrient', nutrient: 'fiber' });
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
    expect(verifiedSwap('X', 'fiber', 1, 0.5)).toBeNull();       // LESS fiber is not an improvement
    expect(verifiedSwap('X', 'sodium', 1, 1)).toBeNull();        // 0% is not an improvement
    expect(verifiedSwap('X', 'sodium', 0, 0)).toBeNull();        // no division by zero
  });
});

describe('verifiedSwap — fiber runs the OPPOSITE direction (2026-08-14)', () => {
  it('a small gain states the percent, not a "less" sentence', () => {
    // 2 -> 2.8 is a 40% gain — below the 1.5x multiple floor, so it stays a percent.
    expect(verifiedSwap('Kind Bar', 'fiber', 2, 2.8, false)).toEqual({
      text: 'Kind Bar has about 40% more fiber.',
      tier: 'verified',
    });
  });

  it('a large gain reads as a multiple, not a big percentage (§ "cap how large it reads")', () => {
    // 2 -> 5 is a 150% gain / 2.5x — plainMultiple's own "about N times" wording.
    expect(verifiedSwap('Kind Bar', 'fiber', 2, 5, false)).toEqual({
      text: 'Kind Bar has about three times as much fiber.',
      tier: 'verified',
    });
  });

  it('handles the common case of starting from ~none without dividing by zero', () => {
    expect(verifiedSwap('Kind Bar', 'fiber', 0, 4, false)).toEqual({
      text: "Kind Bar has fiber — this one doesn't.",
      tier: 'verified',
    });
  });

  it('a candidate with LESS or equal fiber is not a swap', () => {
    expect(verifiedSwap('X', 'fiber', 5, 5, false)).toBeNull();
    expect(verifiedSwap('X', 'fiber', 5, 2, false)).toBeNull();
  });

  it('still respects the diet clause rule', () => {
    expect(verifiedSwap('Kind Bar', 'fiber', 2, 5, true).text).toBe('Kind Bar has about three times as much fiber, and fits your diet too.');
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



describe('the swap offer became a button (§3.7)', () => {
  it('no swap LINE in the verdict — the same offer twice, once a button exists', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe', productName: 'X', profileLabel: 'Vegetarian',
      violations: [{ name: 'gelatin', tag: 'gelatin', violates: 'Vegetarian', source: 'dictionary' }],
      swap: { text: 'Look for a gelatin-free one.' },
    });
    expect(msg).not.toContain('swap');
    expect(msg).not.toContain('🔄');
  });

  it('the button carries it, with an id that already resolves', () => {
    // worker.js:629 — the swap_offer pending accepts /^swap$/i.
    const b = verdictButtons({ verdict: 'not_safe', swap: { text: 'x' } });
    expect(b.map((x) => x.id)).toContain('swap');
  });
});
