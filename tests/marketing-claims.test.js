// ============================================
// marketing-claims.test.js — the "deception" half of use case #2
// (2026-08-10): a front-of-pack claim checked against data this scan already
// extracted (nutrition-claims.js's high-sugar/sodium/satfat calls, and
// watchlist.js's FOOTNOTE-tier additives).
//
// Unlike the E-number and claims-vs-reality work, there is no API to pull
// real front-of-pack marketing text and verify against it directly — this
// logic is tested against synthetic cases. The vision extraction feeding it
// (identify.js's marketing_claims field) can only be verified against a real
// photo on staging.
// ============================================
import { describe, it, expect } from 'vitest';
import { evaluateMarketingClaims } from '../src/marketing-claims.js';
import { renderMarketingClaims, renderVerdict } from '../src/verdict.js';
import { evaluateVerdict } from '../src/verdict-eval.js';

const sugarClaim = { nutrient: 'sugars' };
const sodiumClaim = { nutrient: 'sodium' };
const satfatClaim = { nutrient: 'satfat' };

describe('evaluateMarketingClaims — the four checkable dimensions', () => {
  it('catches "No Added Sugar" contradicted by a high-sugar finding', () => {
    const out = evaluateMarketingClaims(['No Added Sugar'], { nutritionClaims: [sugarClaim] });
    expect(out).toEqual([{ claim: 'No Added Sugar', contradicts: 'sugars', reason: 'high in sugar despite the label' }]);
  });

  it('recognises several real phrasings of the same sugar claim', () => {
    for (const phrase of ['Sugar Free', 'Sugar-Free', 'Unsweetened', 'Zero Sugar', '0g Sugar']) {
      const out = evaluateMarketingClaims([phrase], { nutritionClaims: [sugarClaim] });
      expect(out, phrase).toHaveLength(1);
    }
  });

  it('catches "Low Sodium" contradicted by a high-sodium finding', () => {
    const out = evaluateMarketingClaims(['Low Sodium'], { nutritionClaims: [sodiumClaim] });
    expect(out[0].contradicts).toBe('sodium');
  });

  it('catches "Low Fat" contradicted by a high-satfat finding', () => {
    const out = evaluateMarketingClaims(['Low Fat'], { nutritionClaims: [satfatClaim] });
    expect(out[0].contradicts).toBe('satfat');
  });

  it('catches "All Natural" contradicted by a synthetic dye', () => {
    const out = evaluateMarketingClaims(['All Natural'], { footnotes: [{ name: 'Red 40', tag: 'dye_red_40' }] });
    expect(out).toEqual([{ claim: 'All Natural', contradicts: 'synthetic_additive', reason: 'Red 40' }]);
  });

  it('catches "No MSG" contradicted by the msg footnote firing', () => {
    const out = evaluateMarketingClaims(['No MSG'], { footnotes: [{ name: 'MSG', tag: 'msg' }] });
    expect(out[0].contradicts).toBe('synthetic_additive');
  });
});

describe('evaluateMarketingClaims — natural additives do NOT trigger the all-natural check', () => {
  it('stevia does not contradict "All Natural" — it is plant-derived', () => {
    expect(evaluateMarketingClaims(['All Natural'], { footnotes: [{ name: 'Stevia', tag: 'stevia' }] })).toEqual([]);
  });

  it('paprika extract does not contradict it either', () => {
    expect(evaluateMarketingClaims(['All Natural'], { footnotes: [{ name: 'Paprika Extract', tag: 'paprika_extract' }] })).toEqual([]);
  });

  it('caramel color does not contradict it', () => {
    expect(evaluateMarketingClaims(['All Natural'], { footnotes: [{ name: 'Caramel', tag: 'caramel_color' }] })).toEqual([]);
  });

  it('a mix of natural and synthetic still catches the synthetic one', () => {
    const out = evaluateMarketingClaims(['All Natural'], {
      footnotes: [{ name: 'Stevia', tag: 'stevia' }, { name: 'Red 40', tag: 'dye_red_40' }],
    });
    expect(out).toHaveLength(1);
    expect(out[0].reason).toBe('Red 40');
  });
});

describe('evaluateMarketingClaims — silence is the honest default', () => {
  it('a claim this file does not recognise produces nothing, not a guess', () => {
    expect(evaluateMarketingClaims(['Made with Real Fruit'], {})).toEqual([]);
    expect(evaluateMarketingClaims(['USDA Organic'], {})).toEqual([]);
  });

  it('a recognised claim with nothing to contradict it stays silent', () => {
    expect(evaluateMarketingClaims(['No Added Sugar'], { nutritionClaims: [] })).toEqual([]);
    expect(evaluateMarketingClaims(['All Natural'], { footnotes: [] })).toEqual([]);
  });

  it('the sugar claim does not fire on an unrelated nutrient finding', () => {
    expect(evaluateMarketingClaims(['No Added Sugar'], { nutritionClaims: [sodiumClaim] })).toEqual([]);
  });

  it('is empty and safe on missing/garbage input', () => {
    expect(evaluateMarketingClaims(null, {})).toEqual([]);
    expect(evaluateMarketingClaims([], {})).toEqual([]);
    expect(evaluateMarketingClaims([42, null, ''], {})).toEqual([]);
    expect(evaluateMarketingClaims(['No Added Sugar'])).toEqual([]);
  });
});

describe('evaluateMarketingClaims — one finding per dimension, not per phrase', () => {
  it('two sugar-adjacent claims collapse to one finding', () => {
    const out = evaluateMarketingClaims(['No Added Sugar', 'Zero Sugar'], { nutritionClaims: [sugarClaim] });
    expect(out).toHaveLength(1);
  });

  it('claims across different dimensions each get their own finding', () => {
    const out = evaluateMarketingClaims(['No Added Sugar', 'Low Sodium', 'All Natural'], {
      nutritionClaims: [sugarClaim, sodiumClaim],
      footnotes: [{ name: 'Red 40', tag: 'dye_red_40' }],
    });
    expect(out.map((f) => f.contradicts).sort()).toEqual(['sodium', 'sugars', 'synthetic_additive']);
  });
});

describe('renderMarketingClaims', () => {
  it('returns null when there is nothing to say', () => {
    expect(renderMarketingClaims([])).toBeNull();
    expect(renderMarketingClaims(null)).toBeNull();
  });

  it('states the claim and the reason, factually, no accusation', () => {
    const line = renderMarketingClaims([{ claim: 'No Added Sugar', contradicts: 'sugars', reason: 'high in sugar despite the label' }]);
    expect(line).toBe('⚖️ Claims vs reality: "No Added Sugar" — high in sugar despite the label');
    expect(line).not.toMatch(/lying|misleading|beware|deceptive/i);
  });

  it('uses its own glyph, distinct from every verdict symbol and the other two non-verdict lines', () => {
    const line = renderMarketingClaims([{ claim: 'All Natural', contradicts: 'synthetic_additive', reason: 'Red 40' }]);
    for (const sym of ['✅', '❌', '⚠️', '❓', '🚫', '📊', '🧾']) expect(line).not.toContain(sym);
    expect(line).toContain('⚖️');
  });

  it('joins multiple findings', () => {
    const line = renderMarketingClaims([
      { claim: 'No Added Sugar', contradicts: 'sugars', reason: 'high in sugar despite the label' },
      { claim: 'All Natural', contradicts: 'synthetic_additive', reason: 'Red 40' },
    ]);
    expect(line).toContain('No Added Sugar');
    expect(line).toContain('All Natural');
    expect(line).toContain(' · ');
  });
});

describe('the marketing-claims line inside a real message', () => {
  const ing = (name, tag) => ({ name, tag, confidence: 1, source: 'dictionary' });

  it('sits ABOVE the nutrition claim it is evidence for — claim, then proof', () => {
    const evald = evaluateVerdict([ing('Red 40', 'dye_red_40'), ing('Sugar', null)], null);
    const nutritionClaims = [{ nutrient: 'sugars', text: 'high in sugar (41.2g per 100g)' }];
    const marketingClaims = evaluateMarketingClaims(['No Added Sugar'], { nutritionClaims, footnotes: evald.footnotes });
    const msg = renderVerdict({ ...evald, productName: 'Fruit Snacks', claims: nutritionClaims, marketingClaims });
    expect(msg.indexOf('⚖️ Claims vs reality:')).toBeLessThan(msg.indexOf('📊 By the numbers:'));
    expect(msg.indexOf('📊 By the numbers:')).toBeLessThan(msg.indexOf('🧾 Worth knowing:'));
  });

  it('is absent when nothing was found to contradict', () => {
    const evald = evaluateVerdict([ing('Sugar', null)], null);
    const msg = renderVerdict({ ...evald, productName: 'Sugar', marketingClaims: [] });
    expect(msg).not.toContain('Claims vs reality');
  });

  it('renders fine for a caller that passes no marketingClaims field at all (stale cache path)', () => {
    const msg = renderVerdict({ mode: 'verdict', verdict: 'safe', productName: 'X', profileLabel: 'Vegetarian' });
    expect(msg).not.toContain('Claims vs reality');
  });
});
