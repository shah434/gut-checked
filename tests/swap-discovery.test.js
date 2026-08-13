// ============================================
// swap-discovery.test.js — the pure logic behind a NAMED swap.
//
// Weighted toward the safety gate on purpose. A swap is the only thing this
// app does that actively tells someone to eat something, and the previous
// version of this feature was cut precisely because it checked one nutrient
// and never the user's own restrictions (MEMORY.md §7l). If any single test
// here is load-bearing it is "never recommends a product this user cannot eat".
// ============================================
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  pickSwapCategory, categoryCacheKey, isSafeCandidate,
  chooseSaferCandidate, candidateLabel, warmCategoryCache,
} from '../src/swap-discovery.js';

// Real OFF category tree for the Kettle bag scanned on staging (0084114901941).
const KETTLE_CATEGORIES = [
  'en:plant-based-foods-and-beverages', 'en:plant-based-foods', 'en:snacks',
  'en:cereals-and-potatoes', 'en:salty-snacks', 'en:appetizers',
  'en:chips-and-fries', 'en:potatoes-and-their-products', 'en:crisps',
  'en:salty-snacks-made-from-potato', 'en:potato-crisps',
  'en:flavoured-potato-crisps', 'en:salt-and-vinegar-crisps',
];

const cand = (over = {}) => ({
  code: '111', name: 'Plain Chips', brands: 'Somebrand',
  sugars: 1, sodium: 0.2, satfat: 1,
  text: 'Potatoes, sunflower oil, salt',
  ...over,
});

describe('pickSwapCategory', () => {
  it('takes the most specific category, not the first', () => {
    // "a lower-sodium salt-and-vinegar crisp" is a real swap;
    // "a lower-sodium snack" could be a bag of nuts.
    expect(pickSwapCategory(KETTLE_CATEGORIES)).toBe('en:salt-and-vinegar-crisps');
  });

  it('skips categories that match half the database', () => {
    expect(pickSwapCategory(['en:plant-based-foods', 'en:snacks'])).toBeNull();
  });

  it('falls back past a broad tail to the most specific usable entry', () => {
    expect(pickSwapCategory(['en:potato-crisps', 'en:snacks'])).toBe('en:potato-crisps');
  });

  it('ignores non-English and malformed tags', () => {
    expect(pickSwapCategory(['fr:chips', 'en:potato-crisps'])).toBe('en:potato-crisps');
    expect(pickSwapCategory([null, 42, ''])).toBeNull();
    expect(pickSwapCategory(null)).toBeNull();
    expect(pickSwapCategory([])).toBeNull();
  });

  it('namespaces the cache key by category', () => {
    expect(categoryCacheKey('en:potato-crisps')).toContain('en:potato-crisps');
    expect(categoryCacheKey('a')).not.toBe(categoryCacheKey('b'));
  });
});

describe('isSafeCandidate — THE safety gate', () => {
  // Built with the same contract verdict-eval.test.js uses, INCLUDING
  // violatingTags. Omitting that field was a real trap while writing these:
  // the gate silently returned "safe" for a gelatin product, because with no
  // violating tags there is nothing to violate. Production passes
  // effectiveRestrictions(user), which always populates it.
  const vegetarian = {
    hasProfile: true, profileLabel: 'Vegetarian', overrides: {},
    restrictions: [{ category: 'vegetarian', label: 'Vegetarian', violatingTags: ['gelatin'] }],
  };

  it('clears a plainly safe product', () => {
    expect(isSafeCandidate('Potatoes, sunflower oil, salt', vegetarian)).toBe(true);
  });

  // The exact failure the cut Kroger tier could have produced.
  it('REFUSES a product violating the user\'s diet, however good its numbers', () => {
    expect(isSafeCandidate('Sugar, gelatin, citric acid', vegetarian)).toBe(false);
  });

  it('refuses on unusable or empty ingredient text rather than assuming safe', () => {
    expect(isSafeCandidate('', vegetarian)).toBe(false);
    expect(isSafeCandidate('   ', vegetarian)).toBe(false);
  });

  it('with no profile, still refuses anything it would mark not-safe for anyone', () => {
    expect(isSafeCandidate('Sugar, gelatin', null)).toBe(false);
    expect(isSafeCandidate('Potatoes, sunflower oil, salt', null)).toBe(true);
  });
});

describe('chooseSaferCandidate', () => {
  // scannedBrand is required now: same-brand is a HARD filter (see the module
  // header — category-wide search recommended plain penne as a swap for mac &
  // cheese, twice, on real data).
  const base = {
    nutrient: 'sodium', scannedValue: 0.8, scannedUpc: '999', profile: null,
    scannedBrand: 'Somebrand',
  };

  it('picks the lowest genuinely-better candidate', () => {
    const out = chooseSaferCandidate({
      ...base,
      candidates: [cand({ code: 'a', sodium: 0.5 }), cand({ code: 'b', sodium: 0.3 })],
    });
    expect(out.code).toBe('b');
  });

  it('rejects a difference too small to be worth a line', () => {
    // 0.7 vs 0.8 is under the 25% floor.
    expect(chooseSaferCandidate({ ...base, candidates: [cand({ sodium: 0.7 })] })).toBeNull();
  });

  // Missing data is not a low value. Without this, unmeasured records would
  // win every comparison, since "not above the threshold" is trivially true.
  it('never picks a candidate whose value is missing', () => {
    expect(chooseSaferCandidate({ ...base, candidates: [cand({ sodium: null })] })).toBeNull();
    expect(chooseSaferCandidate({ ...base, candidates: [cand({ sodium: undefined })] })).toBeNull();
  });

  it('never recommends the product just scanned', () => {
    expect(chooseSaferCandidate({
      ...base, candidates: [cand({ code: '999', sodium: 0.1 })],
    })).toBeNull();
  });

  it('skips a better-numbered candidate that fails the safety gate, and takes the next', () => {
    const out = chooseSaferCandidate({
      ...base,
      profile: { hasProfile: true, profileLabel: 'Vegetarian', overrides: {}, restrictions: [{ category: 'vegetarian', label: 'Vegetarian', violatingTags: ['gelatin'] }] },
      candidates: [
        cand({ code: 'bad', sodium: 0.05, text: 'Potatoes, gelatin, salt' }),
        cand({ code: 'good', sodium: 0.2, text: 'Potatoes, sunflower oil, salt' }),
      ],
    });
    expect(out.code).toBe('good');
  });

  // The rule that took two real-product failures to arrive at.
  it('refuses a better, safe candidate from a DIFFERENT brand', () => {
    expect(chooseSaferCandidate({
      ...base,
      candidates: [cand({ code: 'x', sodium: 0.1, brands: 'Great Value' })],
    })).toBeNull();
  });

  it('matches a brand across capitalisation and punctuation differences', () => {
    const out = chooseSaferCandidate({
      ...base, scannedBrand: "Kellogg's",
      candidates: [cand({ code: 'k', sodium: 0.1, brands: 'KELLOGGS' })],
    });
    expect(out.code).toBe('k');
  });

  it('refuses everything when the scanned product has no known brand', () => {
    expect(chooseSaferCandidate({
      ...base, scannedBrand: null, candidates: [cand({ sodium: 0.1 })],
    })).toBeNull();
  });

  it('returns null rather than a weak answer on bad input', () => {
    expect(chooseSaferCandidate({ ...base, candidates: null })).toBeNull();
    expect(chooseSaferCandidate({ ...base, candidates: [], scannedValue: null })).toBeNull();
  });
});

describe('chooseSaferCandidate — fiber runs the OPPOSITE direction (2026-08-14)', () => {
  const fiberBase = {
    nutrient: 'fiber', scannedValue: 2, scannedUpc: '999', profile: null,
    scannedBrand: 'Somebrand',
  };

  it('picks the HIGHEST genuinely-better candidate, not the lowest', () => {
    const out = chooseSaferCandidate({
      ...fiberBase,
      candidates: [cand({ code: 'a', fiber: 4 }), cand({ code: 'b', fiber: 6 })],
    });
    expect(out.code).toBe('b');
  });

  it('rejects a candidate with LESS fiber than what was scanned', () => {
    expect(chooseSaferCandidate({ ...fiberBase, candidates: [cand({ fiber: 1 })] })).toBeNull();
  });

  it('rejects a gain too small to be worth a line (under the 25%-equivalent floor)', () => {
    // 2 / MIN_IMPROVEMENT(0.75) = 2.67 — 2.5 falls just short.
    expect(chooseSaferCandidate({ ...fiberBase, candidates: [cand({ fiber: 2.5 })] })).toBeNull();
  });

  it('when the scanned product has ~no fiber, the floor is the real "source of fibre" bar (3g), not zero', () => {
    const noFiberBase = { ...fiberBase, scannedValue: 0 };
    expect(chooseSaferCandidate({ ...noFiberBase, candidates: [cand({ fiber: 1 })] })).toBeNull();
    expect(chooseSaferCandidate({ ...noFiberBase, candidates: [cand({ fiber: 4 })] }).fiber).toBe(4);
  });

  it('still refuses missing data and a different brand, same as every other nutrient', () => {
    expect(chooseSaferCandidate({ ...fiberBase, candidates: [cand({ fiber: null })] })).toBeNull();
    expect(chooseSaferCandidate({
      ...fiberBase, candidates: [cand({ fiber: 8, brands: 'Great Value' })],
    })).toBeNull();
  });
});

describe('candidateLabel', () => {
  // The candidate is always the same brand as the product just scanned, so
  // the brand adds nothing. Prefixing it produced "Coca-Cola Coke Zero Sugar"
  // on the first real run.
  it('uses the product name alone — the brand is already known', () => {
    expect(candidateLabel({ name: 'Coke Zero Sugar', brands: 'Coca-Cola' })).toBe('Coke Zero Sugar');
    expect(candidateLabel({ name: 'Sea Salt Chips', brands: 'Cape Cod' })).toBe('Sea Salt Chips');
  });

  it('falls back to the brand when there is no name, and null when there is neither', () => {
    expect(candidateLabel({ name: '', brands: 'Cape Cod' })).toBe('Cape Cod');
    expect(candidateLabel({ name: '', brands: null })).toBeNull();
    expect(candidateLabel(null)).toBeNull();
  });
});

describe('warmCategoryCache — background only, never throws', () => {
  beforeEach(() => { global.fetch = vi.fn(); });

  it('writes usable candidates to KV', async () => {
    global.fetch.mockResolvedValue({
      ok: true, status: 200,
      json: async () => ({ products: [
        { code: '1', product_name: 'Good Chips', brands: 'X', nutriments: { sodium_100g: 0.2 }, ingredients_text_en: 'Potatoes, salt' },
        { code: '2', product_name: 'No Ingredients', brands: 'Y', nutriments: { sodium_100g: 0.1 } }, // dropped
      ] }),
    });
    const put = vi.fn();
    await warmCategoryCache({ KV: { put } }, null, 'en:potato-crisps');
    expect(put).toHaveBeenCalledTimes(1);
    const stored = JSON.parse(put.mock.calls[0][1]);
    expect(stored).toHaveLength(1); // the record with no ingredients cannot be safety-checked
    expect(stored[0].code).toBe('1');
  });

  it('writes nothing when the search fails — OFF 503s constantly', async () => {
    global.fetch.mockResolvedValue({ ok: false, status: 503, json: async () => ({}) });
    const put = vi.fn();
    await warmCategoryCache({ KV: { put } }, null, 'en:potato-crisps');
    expect(put).not.toHaveBeenCalled();
  });

  it('swallows a network throw', async () => {
    global.fetch.mockRejectedValue(new Error('boom'));
    const put = vi.fn();
    await expect(warmCategoryCache({ KV: { put } }, null, 'en:x')).resolves.toBeUndefined();
    expect(put).not.toHaveBeenCalled();
  });
});
