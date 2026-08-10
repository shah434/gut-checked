// ============================================
// usda-lookup.test.js — USDA FoodData Central, Branded Foods.
//
// The design bet, and the thing these tests defend: USDA is the strong US
// ingredient source on a UPC and a weak one by name, because its descriptions
// don't share a token set with a package front. The strict gate is reused
// UNCHANGED, so USDA-by-name declines rather than guesses — the alternative
// being that a "Skittles" name search returns a Skittles ENERGY DRINK and we
// render its label. Every failure returns null so rebuild-food.js falls to the
// next rank; USDA must never surface to a user as a broken scan.
// ============================================
import { describe, it, expect, afterEach } from 'vitest';
import { lookupUsdaByUpc, lookupUsdaByName } from '../src/usda-lookup.js';

// Real USDA Branded records, fetched 2026-08-09.
const SKITTLES_CANDY = {
  description: 'SKITTLES, ORIGINAL BITE SIZE CANDIES',
  brandName: 'SKITTLES',
  brandOwner: 'Wm. Wrigley Jr. Company',
  gtinUpc: '022000074256',
  ingredients: 'MADE OF: SUGAR, CORN SYRUP, HYDROGENATED PALM KERNEL OIL; LESS THAN 2% OF: CITRIC ACID, NATURAL AND ARTIFICIAL FLAVORS',
};
const SKITTLES_ENERGY_DRINK = {
  description: 'SKITTLES ORIGINAL PERFORMANCE ENERGY DRINK',
  brandName: 'SKITTLES',
  brandOwner: 'Woodbolt Distribution, LLC',
  gtinUpc: '0842595121766',
  ingredients: 'CARBONATED WATER, CARNOSYN BETA-ALANINE, L-CITRULLINE, CAFFEINE',
};

const kv = () => {
  const store = {};
  return { get: async (k) => store[k] ?? null, put: async (k, v) => { store[k] = v; } };
};
const env = (extra = {}) => ({ USDA_API_KEY: 'test-key', KV: kv(), ...extra });
const respond = (foods) => { globalThis.fetch = async () => ({ ok: true, json: async () => ({ foods }) }); };

afterEach(() => { delete globalThis.fetch; });

describe('lookupUsdaByUpc — the exact path', () => {
  it('returns the full ingredient string on a UPC match', async () => {
    respond([SKITTLES_CANDY]);
    const r = await lookupUsdaByUpc('022000074256', env());
    expect(r.ingredientsText).toContain('HYDROGENATED PALM KERNEL OIL');
    expect(r.code).toBe('022000074256');
  });

  it('matches on the UPC ignoring leading-zero padding', async () => {
    // USDA returns '0842595...' with a leading zero the scan may not carry.
    respond([SKITTLES_ENERGY_DRINK]);
    const r = await lookupUsdaByUpc('842595121766', env());
    expect(r).not.toBeNull();
    expect(r.code).toBe('0842595121766');
  });

  it('rejects a record the search ranked first but whose UPC does not match', async () => {
    // The endpoint is a SEARCH — a near-miss can rank above the true record.
    respond([{ ...SKITTLES_CANDY, gtinUpc: '999999999999' }]);
    expect(await lookupUsdaByUpc('022000074256', env())).toBeNull();
  });

  it('skips a UPC match that carries no ingredients', async () => {
    respond([{ ...SKITTLES_CANDY, ingredients: '' }]);
    expect(await lookupUsdaByUpc('022000074256', env())).toBeNull();
  });
});

describe('lookupUsdaByName — same strict gate as OpenFoodFacts', () => {
  it('DECLINES the terse USDA record for a fuller package name (the whole design)', async () => {
    // {fruity, candy} vs {bite, candies} — no shared significant-token set. The
    // gate refuses it rather than guess, and that is correct: by-name is not
    // USDA's reliable path.
    respond([SKITTLES_CANDY]);
    expect(await lookupUsdaByName('Skittles Original Fruity Candy', env())).toBeNull();
  });

  it('NEVER returns the energy drink for a candy scan — the safety case', async () => {
    respond([SKITTLES_ENERGY_DRINK]);
    const r = await lookupUsdaByName('Skittles Original Fruity Candy', env());
    expect(r).toBeNull();
  });

  it('accepts when the description genuinely matches the scanned name', async () => {
    const cheez = {
      description: 'Cheez-It Baked Snack Crackers',
      brandName: 'Cheez-It',
      gtinUpc: '024100112289',
      ingredients: 'ENRICHED FLOUR, VEGETABLE OIL, CHEESE MADE WITH SKIM MILK, SALT',
    };
    respond([cheez]);
    const r = await lookupUsdaByName('Cheez-It Baked Snack Crackers', env());
    expect(r.ingredientsText).toContain('SKIM MILK');
  });

  it('uses brandName for the gate, not brandOwner (a package front never prints the legal owner)', async () => {
    // Same record, brandName removed: the only brand token left is the legal
    // owner "Wm. Wrigley Jr. Company", which no scan carries, so it declines.
    respond([{ ...SKITTLES_CANDY, brandName: undefined }]);
    expect(await lookupUsdaByName('Skittles Bite Size Candies', env())).toBeNull();
  });
});

describe('failure modes all degrade to null — never a broken scan', () => {
  it('returns null with no API key, without calling fetch', async () => {
    let called = false;
    globalThis.fetch = async () => { called = true; return { ok: true, json: async () => ({}) }; };
    expect(await lookupUsdaByName('anything', { KV: kv() })).toBeNull();
    expect(await lookupUsdaByUpc('022000074256', { KV: kv() })).toBeNull();
    expect(called).toBe(false);
  });

  it('returns null on an HTTP error', async () => {
    globalThis.fetch = async () => ({ ok: false, status: 429, json: async () => ({}) });
    expect(await lookupUsdaByName('Skittles', env())).toBeNull();
  });

  it('returns null on a network throw, not a propagated error', async () => {
    globalThis.fetch = async () => { throw new Error('network down'); };
    await expect(lookupUsdaByUpc('022000074256', env())).resolves.toBeNull();
  });

  it('returns null on a timeout (aborted fetch)', async () => {
    globalThis.fetch = async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; };
    await expect(lookupUsdaByName('Skittles', env())).resolves.toBeNull();
  });

  it('serves a cached result without a second fetch', async () => {
    const e = env();
    respond([SKITTLES_CANDY]);
    await lookupUsdaByUpc('022000074256', e);
    let refetched = false;
    globalThis.fetch = async () => { refetched = true; return { ok: true, json: async () => ({ foods: [] }) }; };
    const r = await lookupUsdaByUpc('022000074256', e);
    expect(r.code).toBe('022000074256');
    expect(refetched).toBe(false);
  });
});
