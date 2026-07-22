// ============================================
// off-lookup.test.js — pure-logic tests for the OpenFoodFacts barcode
// fast-path (F2, PRD P1-29f). lookupByUpc is a thin network+KV wrapper
// (same convention as search.js's searchProductIngredients and
// verdict-cache.js's get/set) — exercised live, not unit tested here.
// ============================================
import { describe, it, expect } from 'vitest';
import { validateUpcChecksum, productNamesRoughlyMatch } from '../src/off-lookup.js';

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
});
