// ============================================
// rebuild-profile-update.test.js — covers the "change my diet" /
// ask_level branch, specifically the non-Jain/BAPS path. Live-testing
// during the KV-invalidate-by-default staging round surfaced a real bug
// here: a plain vegetarian/vegan user typing "change my diet" got
// Claude's own circular fallback text ("Say 'change my diet'...") instead
// of an actual diet picker, because this branch used to just return
// false and fall through to the default food/text handler. Fetch is
// stubbed for both Supabase (database.js) and WhatsApp (whatsapp.js),
// mirroring the pattern in pending-registry.test.js.
// ============================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { handleProfileUpdate } from '../src/rebuild-profile-update.js';

const env = { SUPABASE_URL: 'https://example.test', SUPABASE_KEY: 'k', PHONE_NUMBER_ID: '123', WHATSAPP_TOKEN: 't' };

function makeKV(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    get: vi.fn(async (key) => store.get(key) ?? null),
    put: vi.fn(async (key, value) => { store.set(key, value); }),
    delete: vi.fn(async (key) => { store.delete(key); }),
  };
}

function mockFetch() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (String(url).includes('graph.facebook.com')) return { ok: true, json: async () => ({}) };
    return { ok: true, json: async () => ([{}]), text: async () => '' };
  }));
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('handleProfileUpdate — ask_level (bare "change my diet"/"change my strictness")', () => {
  it('a non-Jain/BAPS user gets the diet re-pick list, not a fallthrough (the bug this fixes)', async () => {
    const calls = mockFetch();
    const user = { religious_overlay: null, pending_action: null };
    const intent = { journey: 'profile_update', params: { ask_level: true } };
    const handled = await handleProfileUpdate('15551234567', 'change my diet', user, intent, { ...env, KV: makeKV() });
    expect(handled).toBe(true);
    const waCall = calls.find(c => c.url.includes('graph.facebook.com'));
    expect(waCall).toBeTruthy();
    // A list message body — DIET_REPICK_BODY's returning-user copy, not the
    // first-run disclosure framing and not Claude's circular fallback text.
    const body = JSON.parse(waCall.opts.body);
    expect(JSON.stringify(body)).toContain('What do you follow?');
    expect(JSON.stringify(body)).not.toContain('Say ');
  });

  it('a Jain user still gets the overlay customize picker, unaffected by the fix', async () => {
    mockFetch();
    const user = { religious_overlay: 'jain', pending_action: null };
    const intent = { journey: 'profile_update', params: { ask_level: true } };
    const handled = await handleProfileUpdate('15551234567', 'change my strictness', user, intent, { ...env, KV: makeKV() });
    expect(handled).toBe(true);
  });
});
