// ============================================
// pending-registry.test.js — the "test seam" the architecture review
// flagged as missing: pending resolution used to be untested inline logic
// scattered across worker.js/commands.js. This exercises the actual
// dispatch (resolvePending's routing + allowedNeeds filtering) and a
// representative handler from each of the two groups end-to-end, with
// fetch stubbed for both Supabase and WhatsApp calls (mirrors the mocking
// pattern already used in kitchen-report.test.js/ask-events.test.js).
// ============================================
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import {
  resolvePending, EARLY_NEEDS, PROFILE_ASK_NEEDS, REGISTERED_NEEDS,
} from '../src/pending-registry.js';

const env = {
  SUPABASE_URL: 'https://example.test',
  SUPABASE_KEY: 'k',
  PHONE_NUMBER_ID: '123',
  WHATSAPP_TOKEN: 't',
  KV: null, // set per-test
};

function makeKV(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    get: vi.fn(async (key) => store.get(key) ?? null),
    put: vi.fn(async (key, value) => { store.set(key, value); }),
    delete: vi.fn(async (key) => { store.delete(key); }),
  };
}

// One fetch stub for both Supabase (database.js) and WhatsApp (whatsapp.js)
// calls — routes by URL so a single test doesn't need to know which one
// fires when. Records every call for assertions.
function mockFetch() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (String(url).includes('graph.facebook.com')) {
      return { ok: true, json: async () => ({}) };
    }
    // Supabase: PATCH/DELETE/POST all succeed. headers.get covers
    // kitchen-report.js's Content-Range read (count=exact) — no rows, so
    // buildKitchenReportText degrades to its zero-scans message.
    return {
      ok: true, json: async () => ([{}]), text: async () => '',
      headers: { get: () => '0-0/0' },
    };
  }));
  return calls;
}

function intent(journey = 'food') {
  return { journey, params: {}, prompt_blocks: [] };
}

const baseParams = (overrides = {}) => ({
  phone: '15551234567',
  text: 'YES',
  messageType: 'text',
  user: { pending_action: null, ...overrides.user },
  env: { ...env, KV: overrides.kv || makeKV() },
  ctx: null,
  track: vi.fn(),
  pending: overrides.pending ?? null,
  ...overrides,
});

afterEach(() => vi.unstubAllGlobals());

describe('resolvePending — dispatch/routing', () => {
  it('returns false when there is no pending record', async () => {
    mockFetch();
    expect(await resolvePending(baseParams({ pending: null }))).toBe(false);
  });

  it('returns false for a need this registry does not own (e.g. a city-journey need)', async () => {
    mockFetch();
    const pending = { need: 'city', intent: intent() };
    expect(await resolvePending(baseParams({ pending }))).toBe(false);
  });

  it('EARLY_NEEDS and PROFILE_ASK_NEEDS together equal REGISTERED_NEEDS (no orphaned handler)', () => {
    expect([...EARLY_NEEDS, ...PROFILE_ASK_NEEDS].sort()).toEqual([...REGISTERED_NEEDS].sort());
  });

  it('allowedNeeds filters out a real registered need not in the given group', async () => {
    mockFetch();
    const pending = { need: 'diet_pick', intent: intent() }; // a PROFILE_ASK_NEEDS need
    expect(await resolvePending(baseParams({ pending, text: '8' }), EARLY_NEEDS)).toBe(false);
  });

  it('allowedNeeds lets a matching need through', async () => {
    mockFetch();
    const pending = { need: 'diet_pick', intent: intent() };
    expect(await resolvePending(baseParams({ pending, text: '8' }), PROFILE_ASK_NEEDS)).toBe(true);
  });
});

describe('resolvePending — delete_confirm (EARLY_NEEDS group)', () => {
  it('YES deletes the account', async () => {
    const calls = mockFetch();
    const pending = { need: 'delete_confirm', intent: intent() };
    const params = baseParams({ pending, text: 'YES' });
    expect(await resolvePending(params)).toBe(true);
    expect(params.track).toHaveBeenCalledWith('delete_confirm');
    expect(params.user.pending_action).toBeNull();
    // A DELETE to Supabase's users table happened somewhere in the call chain.
    expect(calls.some((c) => c.opts?.method === 'DELETE' && c.url.includes('/users'))).toBe(true);
  });

  it('anything else cancels, never deletes', async () => {
    const calls = mockFetch();
    const pending = { need: 'delete_confirm', intent: intent() };
    const params = baseParams({ pending, text: 'cancel' });
    expect(await resolvePending(params)).toBe(true);
    expect(calls.some((c) => c.opts?.method === 'DELETE')).toBe(false);
  });
});

describe('resolvePending — variance_pick (PROFILE_ASK_NEEDS group)', () => {
  it('"fine" writes an allow override', async () => {
    mockFetch();
    const pending = { need: 'variance_pick', intent: intent(), tag: 'potato' };
    const params = baseParams({ pending, text: 'fine', user: { ingredient_overrides: [] } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
  });

  it('an unrecognized reply falls through (returns false) — never blocks the conversation', async () => {
    mockFetch();
    const pending = { need: 'variance_pick', intent: intent(), tag: 'potato' };
    const params = baseParams({ pending, text: 'maybe later' });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(false);
  });
});

describe('resolvePending — kitchen_report_offer (EARLY_NEEDS group)', () => {
  it('accepts and clears pending_action', async () => {
    mockFetch();
    const pending = { need: 'kitchen_report_offer', intent: intent() };
    const params = baseParams({ pending, text: 'kitchen_yes' });
    expect(await resolvePending(params)).toBe(true);
    expect(params.user.pending_action).toBeNull();
  });

  it('declines gracefully on any other reply', async () => {
    mockFetch();
    const pending = { need: 'kitchen_report_offer', intent: intent() };
    const params = baseParams({ pending, text: 'kitchen_no' });
    expect(await resolvePending(params)).toBe(true);
  });
});

describe('resolvePending — rule_remove_pick routes allergy tags through confirmation', () => {
  it('an allergy-tier tag arms remove_confirm instead of applying immediately', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['peanut'] };
    const params = baseParams({ pending, text: '1', user: { restricted_ingredients: [{ tag: 'peanut' }] } });
    expect(await resolvePending(params)).toBe(true);
    // A confirmation button send, not an immediate unflag confirmation message.
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('Just checking'))).toBe(true);
    expect(waMessages.some((b) => b.includes('unflagged'))).toBe(false);
  });

  it('a non-allergy tag applies immediately, no confirmation step', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['potato'] };
    const params = baseParams({ pending, text: '1', user: { religious_overlay: 'jain' } });
    expect(await resolvePending(params)).toBe(true);
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('unflagged'))).toBe(true);
  });
});
