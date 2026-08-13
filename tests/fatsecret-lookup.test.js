// ============================================
// fatsecret-lookup.test.js — the last-resort allergen/vegan FLAGS fallback.
//
// What this module is NOT is the load-bearing thing: it never returns
// ingredients text (confirmed against FatSecret's own v2/v4/v5 docs before
// writing a line of it — no tier exposes one), so it can never enter the
// ranked lookup chain the way OFF/USDA do. These tests defend the two things
// that actually matter: the name gate is exactly as strict as OFF/USDA's
// (a mismatched product's allergen flags are dangerous, not just
// unhelpful), and only POSITIVE facts ever survive the parse — a 0 or -1
// must never read as "confirmed absent".
// ============================================
import { describe, it, expect, afterEach } from 'vitest';
import { lookupFatsecretFlags } from '../src/fatsecret-lookup.js';

const kv = () => {
  const store = {};
  return { get: async (k) => store[k] ?? null, put: async (k, v) => { store[k] = v; } };
};
const env = (extra = {}) => ({
  FATSECRET_CLIENT_ID: 'id', FATSECRET_CLIENT_SECRET: 'secret', KV: kv(), ...extra,
});

const TOKEN_RESPONSE = { access_token: 'tok-abc', token_type: 'Bearer', expires_in: 86400 };

const allergen = (name, value) => ({ id: 1, name, value });
const pref = (name, value) => ({ id: 1, name, value });

function mockFetch({ search = [], food = null }) {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith('https://oauth.fatsecret.com/connect/token')) {
      return { ok: true, json: async () => TOKEN_RESPONSE };
    }
    if (u.includes('/foods/search/')) {
      return { ok: true, json: async () => ({ foods_search: { results: { food: search } } }) };
    }
    if (u.includes('/food/v5')) {
      return { ok: true, json: async () => ({ food }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

afterEach(() => { delete globalThis.fetch; });

describe('credentials and token handling', () => {
  it('returns null with no client id/secret — never throws', async () => {
    mockFetch({});
    expect(await lookupFatsecretFlags('Rice', { KV: kv() })).toBeNull();
  });

  it('returns null on a token HTTP error', async () => {
    globalThis.fetch = async (url) =>
      String(url).includes('connect/token') ? { ok: false, status: 401 } : { ok: true, json: async () => ({}) };
    expect(await lookupFatsecretFlags('Rice', env())).toBeNull();
  });

  it('reuses a cached token — only one token fetch across two lookups', async () => {
    let tokenCalls = 0;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('connect/token')) { tokenCalls++; return { ok: true, json: async () => TOKEN_RESPONSE }; }
      if (u.includes('/foods/search/')) return { ok: true, json: async () => ({ foods_search: {} }) };
      return { ok: false, status: 404 };
    };
    const e = env();
    await lookupFatsecretFlags('Rice', e);
    await lookupFatsecretFlags('Rice', e);
    expect(tokenCalls).toBe(1);
  });
});

describe('the name gate — as strict as OFF/USDA, on purpose', () => {
  it('refuses a mismatched product rather than returning its flags', async () => {
    // Same failure shape USDA's own tests pin (a "Skittles" search matching a
    // Skittles-branded energy drink): a wrong product's allergen flags are
    // actively dangerous to serve, not merely unhelpful.
    mockFetch({ search: [{ food_id: '1', food_name: 'Skittles Energy Drink', brand_name: 'Woodbolt' }] });
    expect(await lookupFatsecretFlags('Skittles Original Fruity Candy', env())).toBeNull();
  });

  it('accepts a real name match and fetches its attributes', async () => {
    mockFetch({
      search: [{ food_id: '42', food_name: 'Success Jasmine Rice', brand_name: 'Success' }],
      food: { food_id: '42', food_name: 'Success Jasmine Rice', food_attributes: { allergens: { allergen: [] }, preferences: { preference: [pref('Vegan', 1)] } } },
    });
    const out = await lookupFatsecretFlags('Success Jasmine Rice', env());
    expect(out).toEqual({ productName: 'Success Jasmine Rice', flaggedAllergens: [], vegan: true, vegetarian: false });
  });

  it('returns null on a total search miss', async () => {
    mockFetch({ search: [] });
    expect(await lookupFatsecretFlags('Some Obscure Product', env())).toBeNull();
  });
});

describe('parsing food_attributes — only POSITIVE facts survive', () => {
  const withFood = (food) => mockFetch({
    search: [{ food_id: '1', food_name: 'Acme X Product', brand_name: 'Acme' }],
    food: { food_id: '1', food_name: 'Acme X Product', ...food },
  });

  it('keeps a flagged (value=1) allergen', async () => {
    withFood({ food_attributes: { allergens: { allergen: [allergen('Peanuts', 1)] }, preferences: { preference: [] } } });
    const out = await lookupFatsecretFlags('Acme X Product', env());
    expect(out.flaggedAllergens).toEqual(['peanut']);
  });

  it('drops a NOT-flagged (value=0) allergen — never turned into a reassurance', async () => {
    withFood({ food_attributes: { allergens: { allergen: [allergen('Soy', 0)] }, preferences: { preference: [] } } });
    const out = await lookupFatsecretFlags('Acme X Product', env());
    expect(out.flaggedAllergens).toEqual([]);
  });

  it('drops an UNKNOWN (value=-1) allergen — same reason', async () => {
    withFood({ food_attributes: { allergens: { allergen: [allergen('Gluten', -1)] }, preferences: { preference: [] } } });
    const out = await lookupFatsecretFlags('Acme X Product', env());
    expect(out.flaggedAllergens).toEqual([]);
  });

  it('collapses Milk and Lactose to one "dairy" — FatSecret\'s vocabulary, not ours', async () => {
    withFood({ food_attributes: { allergens: { allergen: [allergen('Milk', 1), allergen('Lactose', 1)] }, preferences: { preference: [] } } });
    const out = await lookupFatsecretFlags('Acme X Product', env());
    expect(out.flaggedAllergens).toEqual(['dairy']);
  });

  it('vegan implies nothing about the vegetarian flag independently — both read from their own field', async () => {
    withFood({ food_attributes: { allergens: { allergen: [] }, preferences: { preference: [pref('Vegan', 0), pref('Vegetarian', 1)] } } });
    const out = await lookupFatsecretFlags('Acme X Product', env());
    expect(out).toMatchObject({ vegan: false, vegetarian: true });
  });

  it('tolerates a totally empty food_attributes block without throwing', async () => {
    withFood({});
    const out = await lookupFatsecretFlags('Acme X Product', env());
    expect(out).toEqual({ productName: 'Acme X Product', flaggedAllergens: [], vegan: false, vegetarian: false });
  });
});

describe('failure modes never surface as a broken scan', () => {
  it('returns null on a search HTTP error', async () => {
    globalThis.fetch = async (url) => String(url).includes('connect/token')
      ? { ok: true, json: async () => TOKEN_RESPONSE }
      : { ok: false, status: 500 };
    expect(await lookupFatsecretFlags('Rice', env())).toBeNull();
  });

  it('returns null on a network throw', async () => {
    globalThis.fetch = async () => { throw new Error('boom'); };
    expect(await lookupFatsecretFlags('Rice', env())).toBeNull();
  });

  it('returns null with no product name', async () => {
    expect(await lookupFatsecretFlags(null, env())).toBeNull();
    expect(await lookupFatsecretFlags('', env())).toBeNull();
  });
});
