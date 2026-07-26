// ============================================
// off-lookup.test.js — pure-logic tests for the OpenFoodFacts barcode
// fast-path (F2, PRD P1-29f). lookupByUpc is a thin network+KV wrapper
// (same convention as search.js's searchProductIngredients and
// verdict-cache.js's get/set) — exercised live, not unit tested here.
// ============================================
import { describe, it, expect, afterEach } from 'vitest';
import {
  validateUpcChecksum, productNamesRoughlyMatch,
  productNamesConfidentlyMatch, lookupIngredientsByName,
} from '../src/off-lookup.js';

describe('validateUpcChecksum', () => {
  it('accepts a known-real EAN-13', () => {
    expect(validateUpcChecksum('4006381333931')).toBe(true);
  });

  it('accepts a known-real UPC-A', () => {
    expect(validateUpcChecksum('036000291452')).toBe(true);
  });

  it('rejects a single flipped data digit (the misread case this exists to catch)', () => {
    expect(validateUpcChecksum('4006381333921')).toBe(false);
  });

  it('rejects a flipped check digit', () => {
    expect(validateUpcChecksum('4006381333930')).toBe(false);
  });

  it('rejects wrong-length strings', () => {
    expect(validateUpcChecksum('40063813339')).toBe(false); // 11 digits
    expect(validateUpcChecksum('40063813339312')).toBe(false); // 14 digits
  });

  it('rejects non-numeric input', () => {
    expect(validateUpcChecksum('400638133393x')).toBe(false);
    expect(validateUpcChecksum('')).toBe(false);
  });

  it('rejects non-string input without throwing', () => {
    expect(validateUpcChecksum(null)).toBe(false);
    expect(validateUpcChecksum(undefined)).toBe(false);
    expect(validateUpcChecksum(4006381333931)).toBe(false);
  });
});

describe('productNamesRoughlyMatch', () => {
  it('matches the same product phrased differently', () => {
    expect(productNamesRoughlyMatch('Parle-G Gold', 'Parle-G Gold Biscuits')).toBe(true);
  });

  it('matches regardless of case and punctuation', () => {
    expect(productNamesRoughlyMatch('PARLE-G GOLD', 'parle g gold, original')).toBe(true);
  });

  it('does not match genuinely different products', () => {
    expect(productNamesRoughlyMatch('Britannia Good Day Cashew', 'Parle-G Gold')).toBe(false);
  });

  it('ignores short/common words when the only overlap', () => {
    // "the" and "of" are both <=2... actually test a realistic short-word-only case
    expect(productNamesRoughlyMatch('A to Z', 'B or C')).toBe(false);
  });

  it('returns false for empty or missing input rather than throwing', () => {
    expect(productNamesRoughlyMatch('', 'Parle-G Gold')).toBe(false);
    expect(productNamesRoughlyMatch('Parle-G Gold', '')).toBe(false);
    expect(productNamesRoughlyMatch(null, undefined)).toBe(false);
  });

  // Documents WHY the strict matcher below exists. These are not bugs in this
  // function — it is only ever used to gate an upgrade-only corroboration on
  // the barcode path, where a checksum-valid UPC already established identity.
  // They are the exact reason it must NOT be reused to source ingredients.
  it('is too loose to source ingredients — matches on one generic word', () => {
    expect(productNamesRoughlyMatch('88 Acres Cookies & Cream Seed Bar', 'Nature Valley Oat Bar')).toBe(true);
    expect(productNamesRoughlyMatch('Oreo Cookies', "Trader Joe's Cookies")).toBe(true);
  });
});

describe('productNamesConfidentlyMatch (gates ingredient sourcing)', () => {
  it('matches the real 88 Acres case that motivated this path', () => {
    expect(productNamesConfidentlyMatch(
      '88 Acres Cookies & Cream Real Food Seed & Oat Bar',
      'Cookies and cream seed + oat bar',
      '88 Acres',
    )).toBe(true);
  });

  it('rejects the generic-word false positives the loose matcher accepts', () => {
    expect(productNamesConfidentlyMatch(
      '88 Acres Cookies & Cream Seed Bar', 'Nature Valley Oat Bar', 'Nature Valley',
    )).toBe(false);
    expect(productNamesConfidentlyMatch(
      'Oreo Cookies', "Trader Joe's Cookies", "Trader Joe's",
    )).toBe(false);
  });

  it('rejects a brand match with no distinctive product-name overlap', () => {
    // Same brand, different product — brand alone must never be enough.
    expect(productNamesConfidentlyMatch(
      '88 Acres Dark Chocolate Sea Salt Bar', 'Original seed bar', '88 Acres',
    )).toBe(false);
  });

  it('fails closed when OFF has no brand recorded', () => {
    expect(productNamesConfidentlyMatch(
      '88 Acres Cookies & Cream Bar', 'Cookies and cream seed + oat bar', '',
    )).toBe(false);
    expect(productNamesConfidentlyMatch(
      '88 Acres Cookies & Cream Bar', 'Cookies and cream seed + oat bar', null,
    )).toBe(false);
  });

  it('handles a comma-separated brands list', () => {
    expect(productNamesConfidentlyMatch(
      'Parle-G Gold Biscuits', 'Parle G Gold', 'Parle, Parle-G',
    )).toBe(true);
  });

  // OFF's legacy endpoint returns brands as a comma-separated string; their
  // newer search service returns an array (probe, 2026-07-26). Without array
  // handling this throws inside the caller's try/catch and degrades to a
  // silent "not found".
  it('accepts brands as an array, not just a string', () => {
    expect(productNamesConfidentlyMatch(
      '88 Acres Cookies & Cream Seed + Oat Bar',
      'Cookies and cream seed + oat bar',
      ['88 Acres'],
    )).toBe(true);
  });

  it('does not throw on unexpected brand types', () => {
    expect(() => productNamesConfidentlyMatch('x y z', 'x y z', 42)).not.toThrow();
    expect(() => productNamesConfidentlyMatch('x y z', 'x y z', {})).not.toThrow();
  });

  it('returns false for empty or missing input rather than throwing', () => {
    expect(productNamesConfidentlyMatch('', 'x', 'y')).toBe(false);
    expect(productNamesConfidentlyMatch(null, undefined, undefined)).toBe(false);
  });
});

describe('lookupIngredientsByName', () => {
  const kv = () => ({ get: async () => null, put: async () => {} });
  const withFetch = (payload, ok = true) => {
    globalThis.fetch = async () => ({ ok, json: async () => payload });
  };
  afterEach(() => { delete globalThis.fetch; });

  it('returns the ingredients when a candidate clears the strict gate', async () => {
    withFetch({ products: [{
      product_name: 'Cookies and cream seed + oat bar',
      brands: '88 Acres',
      code: '0810035110793',
      ingredients_text: 'Oats, pumpkin seeds, sunflower seeds.',
    }] });
    const r = await lookupIngredientsByName('88 Acres Cookies & Cream Seed + Oat Bar', { KV: kv() });
    expect(r.ingredientsText).toBe('Oats, pumpkin seeds, sunflower seeds.');
    expect(r.code).toBe('0810035110793');
  });

  it('returns null rather than a different product when only the loose match would pass', async () => {
    withFetch({ products: [{
      product_name: 'Nature Valley Oat Bar',
      brands: 'Nature Valley',
      code: '0000000000000',
      ingredients_text: 'Oats, honey, peanuts.',
    }] });
    const r = await lookupIngredientsByName('88 Acres Cookies & Cream Seed Bar', { KV: kv() });
    expect(r).toBe(null);
  });

  it('skips candidates with no ingredients_text and takes a later valid one', async () => {
    withFetch({ products: [
      { product_name: 'Cookies and cream seed + oat bar', brands: '88 Acres', code: '1', ingredients_text: '' },
      { product_name: 'Cookies and cream seed + oat bar', brands: '88 Acres', code: '2', ingredients_text: 'Oats, cocoa.' },
    ] });
    const r = await lookupIngredientsByName('88 Acres Cookies & Cream Bar', { KV: kv() });
    expect(r.code).toBe('2');
  });

  it('returns null on an HTTP error without throwing', async () => {
    withFetch({}, false);
    expect(await lookupIngredientsByName('anything', { KV: kv() })).toBe(null);
  });

  it('returns null on a network throw without propagating', async () => {
    globalThis.fetch = async () => { throw new Error('network down'); };
    expect(await lookupIngredientsByName('anything', { KV: kv() })).toBe(null);
  });

  it('returns null for a missing product name without calling the network', async () => {
    let called = false;
    globalThis.fetch = async () => { called = true; return { ok: true, json: async () => ({}) }; };
    expect(await lookupIngredientsByName('', { KV: kv() })).toBe(null);
    expect(called).toBe(false);
  });
});

// OFF's cgi/search.pl failed 2 of 5 identical sequential requests when measured
// (2026-07-26) — interleaved, not sustained, so retrying genuinely recovers.
describe('lookupIngredientsByName — retry on OFF flakiness', () => {
  const kv = () => ({ get: async () => null, put: async () => {} });
  const hit = { products: [{
    product_name: 'Cookies and cream seed + oat bar',
    brands: '88 Acres', code: '0810035110793',
    ingredients_text: 'Oats, pumpkin seeds.',
  }] };
  afterEach(() => { delete globalThis.fetch; });

  it('recovers from a 503 and returns the result on a later attempt', async () => {
    let n = 0;
    globalThis.fetch = async () => {
      n++;
      if (n < 3) return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => hit };
    };
    const r = await lookupIngredientsByName('88 Acres Cookies & Cream Bar', { KV: kv() });
    expect(r?.code).toBe('0810035110793');
    expect(n).toBe(3);
  });

  it('gives up after the attempt budget rather than hanging', async () => {
    let n = 0;
    globalThis.fetch = async () => { n++; return { ok: false, status: 503, json: async () => ({}) }; };
    expect(await lookupIngredientsByName('anything at all', { KV: kv() })).toBe(null);
    expect(n).toBe(3);
  });

  it('does NOT retry a 4xx — that is a real answer, not flakiness', async () => {
    let n = 0;
    globalThis.fetch = async () => { n++; return { ok: false, status: 404, json: async () => ({}) }; };
    expect(await lookupIngredientsByName('anything at all', { KV: kv() })).toBe(null);
    expect(n).toBe(1);
  });

  it('retries a network throw, not just an HTTP status', async () => {
    let n = 0;
    globalThis.fetch = async () => {
      n++;
      if (n === 1) throw new Error('socket hang up');
      return { ok: true, status: 200, json: async () => hit };
    };
    const r = await lookupIngredientsByName('88 Acres Cookies & Cream Bar', { KV: kv() });
    expect(r?.code).toBe('0810035110793');
    expect(n).toBe(2);
  });

  it('does not retry a successful response that simply has no match', async () => {
    let n = 0;
    globalThis.fetch = async () => { n++; return { ok: true, status: 200, json: async () => ({ products: [] }) }; };
    expect(await lookupIngredientsByName('anything at all', { KV: kv() })).toBe(null);
    expect(n).toBe(1);
  });
});
