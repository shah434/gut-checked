// ============================================
// commands-profile-edit.test.js — handleCommand's conversational-edit path.
//
// commands.js had NO test file, which is why the ordering bug below survived:
// every unit test of parseProfileEdit passed while the caller threw half the
// message away before the parser ever saw it. These tests exercise the real
// dispatch with fetch stubbed for all three outbound services (Supabase,
// WhatsApp, Anthropic), mirroring pending-registry.test.js's pattern.
// ============================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { handleCommand } from '../src/commands.js';
import { resolvePending } from '../src/pending-registry.js';
import { readPending } from '../src/pending.js';

const env = {
  SUPABASE_URL: 'https://example.test',
  SUPABASE_KEY: 'k',
  PHONE_NUMBER_ID: '123',
  WHATSAPP_TOKEN: 't',
  ANTHROPIC_KEY: 'a',
  // updateUser merges into KV after Supabase; a null KV only produces a
  // swallowed warning, but stubbing it keeps the test output readable.
  KV: {
    get: vi.fn(async () => null),
    put: vi.fn(async () => {}),
    delete: vi.fn(async () => {}),
  },
};

// Routes by URL so one stub covers all three services. `claudeReply` is the
// JSON body the edit parser's Haiku call should come back with; tests that
// expect zero Claude calls simply assert on `calls`.
function mockAll(claudeReply = '{"action":"unclear","tag":""}') {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    const u = String(url);
    calls.push({ url: u, opts });
    if (u.includes('api.anthropic.com')) {
      return { status: 200, json: async () => ({ content: [{ text: claudeReply }] }) };
    }
    if (u.includes('graph.facebook.com')) return { ok: true, json: async () => ({}) };
    return { ok: true, json: async () => ([{}]), text: async () => '', headers: { get: () => '0-0/0' } };
  }));
  return calls;
}

const phone = '15551234567';
const track = () => {};
const waMessages = (calls) => calls
  .filter((c) => c.url.includes('graph.facebook.com'))
  .map((c) => c.opts.body);
const patches = (calls) => calls
  .filter((c) => c.opts?.method === 'PATCH')
  .map((c) => JSON.parse(c.opts.body));
const mergedPatch = (calls) => Object.assign({}, ...patches(calls));

afterEach(() => vi.unstubAllGlobals());

describe('a diet statement no longer swallows an edit in the same message', () => {
  // Live bug (2026-07-27): hasSelfDeclaredDiet fired, the diet was applied,
  // and handleCommand returned true — silently discarding "remove peanut".
  // The diet parser only recognizes "allergic to X" clauses, never an unflag,
  // so it could not have handled that half itself.
  it('"I\'m vegan now, remove peanut" applies BOTH the diet and the removal', async () => {
    const calls = mockAll('{"action":"unflag","tag":"peanut"}');
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: [],
      restricted_ingredients: [{ tag: 'peanut' }], ingredient_overrides: [],
    };
    expect(await handleCommand(phone, "I'm vegan now, remove peanut", 'text', user, env, track, null)).toBe(true);

    const all = mergedPatch(calls);
    expect(all.base_diet).toBe('vegan');                    // diet applied
    expect(all.restricted_ingredients).toEqual([]);          // removal applied
    const msgs = waMessages(calls).join('\n');
    expect(msgs).toMatch(/set as Vegan/i);
    expect(msgs).toMatch(/unflagged/i);
  });

  // The other half of the fix: when the diet parser DID handle the
  // restriction clause itself, the edit parser must not run again and produce
  // a duplicate "already flagging" reply.
  it('"vegetarian, allergic to peanuts and sesame" replies once, no duplicate edit message', async () => {
    const calls = mockAll();
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: [],
      restricted_ingredients: [], ingredient_overrides: [],
    };
    expect(await handleCommand(phone, "I'm vegetarian, allergic to peanuts and sesame", 'text', user, env, track, null)).toBe(true);

    const msgs = waMessages(calls);
    expect(msgs.join('\n')).not.toMatch(/Already flagging/i);
    // The diet parser handled the whole message — no Haiku call for an edit.
    expect(calls.some((c) => c.url.includes('api.anthropic.com'))).toBe(false);
    const all = mergedPatch(calls);
    expect(all.confirmed_profiles).toEqual(expect.arrayContaining(['vegetarian', 'peanut', 'sesame']));
  });
});

describe('a diet SWITCH carries the rest of the message through the confirmation', () => {
  // The half of the fix above that was missed on 2026-07-27: when a diet is
  // already confirmed, the statement doesn't apply directly — it arms a
  // yes/no confirmation storing only the raw text, and the "Yes" path replayed
  // that text through the diet parser ALONE. Everything the diet parser can't
  // see was dropped a second time, one round trip later.
  //
  // Drives the real round trip: handleCommand arms it, resolvePending answers.
  async function switchThenConfirm(text, claudeReply, user) {
    const calls = mockAll(claudeReply);
    expect(await handleCommand(phone, text, 'text', user, env, track, null)).toBe(true);
    const armed = mergedPatch(calls).pending_action;
    const pending = readPending(armed);
    expect(pending?.need).toBe('diet_switch_confirm');
    // Nothing about the profile itself may be written until the user confirms.
    expect(mergedPatch(calls).base_diet).toBeUndefined();

    const after = mockAll(claudeReply);
    expect(await resolvePending({
      phone, text: 'yes', messageType: 'text', user, env, track, pending,
    })).toBe(true);
    return after;
  }

  it('"I\'m vegan now, remove peanut" applies the removal after the Yes', async () => {
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [{ tag: 'peanut' }], ingredient_overrides: [],
    };
    const calls = await switchThenConfirm(
      "I'm vegan now, remove peanut", '{"action":"unflag","tag":"peanut"}', user
    );
    const all = mergedPatch(calls);
    expect(all.base_diet).toBe('vegan');            // the switch itself
    expect(all.restricted_ingredients).toEqual([]);  // the half that used to vanish
    expect(waMessages(calls).join('\n')).toMatch(/unflagged/i);
  });

  // The severe direction: a dropped FLAG is a restriction the user declared
  // and we then never enforce.
  it('"I\'m vegan now, and sesame makes me sick" still records the sesame rule', async () => {
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [], ingredient_overrides: [],
    };
    const calls = await switchThenConfirm(
      "I'm vegan now, and sesame makes me sick", '{"action":"flag","tag":"sesame"}', user
    );
    const all = mergedPatch(calls);
    expect(all.base_diet).toBe('vegan');
    // Stored as the CATEGORY, per promoteToCategoryRule — that's what makes
    // "may contain sesame" a hard no.
    expect(all.confirmed_profiles).toEqual(expect.arrayContaining(['sesame']));
    expect(waMessages(calls).join('\n')).toMatch(/I'll flag/i);
  });

  it('a switch whose message carries no edit makes no Haiku call', async () => {
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [], ingredient_overrides: [],
    };
    const calls = await switchThenConfirm("I'm vegan now", '{"action":"unclear","tag":""}', user);
    expect(mergedPatch(calls).base_diet).toBe('vegan');
    expect(calls.some((c) => c.url.includes('api.anthropic.com'))).toBe(false);
  });
});

describe('indirect phrasing reaches the parser instead of writing nothing', () => {
  // Each of these matched no edit signal before 2026-07-27: the message fell
  // through to the food journey, Claude answered conversationally, and the
  // profile was never touched — a silent no-op on safety-critical input.
  // This test used to assert only that SOMETHING was flagged, which is why it
  // passed while the live reply was "Done — I'll flag whey casein for you now"
  // (staging, 2026-07-27) and ghee/paneer/milk-solids kept reading safe. The
  // assertion is now on what actually got stored.
  it('"I\'m sensitive to dairy" records the whole dairy category, not one tag', async () => {
    const calls = mockAll('{"action":"flag","tag":"whey_casein"}');
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [], ingredient_overrides: [],
    };
    expect(await handleCommand(phone, "I'm sensitive to dairy", 'text', user, env, track, null)).toBe(true);

    const all = mergedPatch(calls);
    expect(all.confirmed_profiles).toEqual(expect.arrayContaining(['dairy_free']));
    // NOT stored as the single tag Haiku happened to name.
    expect(all.restricted_ingredients || []).toEqual([]);
    expect(waMessages(calls).join('\n')).toMatch(/I'll flag Dairy-free/i);
  });

  it('"we avoid gelatin" reaches the parser at all', async () => {
    const calls = mockAll('{"action":"flag","tag":"gelatin"}');
    const user = { base_diet: 'vegetarian', confirmed_profiles: [], restricted_ingredients: [], ingredient_overrides: [] };
    await handleCommand(phone, 'we avoid gelatin', 'text', user, env, track, null);
    expect(calls.some((c) => c.url.includes('api.anthropic.com'))).toBe(true);
  });

  // An untrackable food must be SAID, not silently dropped.
  it('"my son cannot have celery" says it can\'t track that', async () => {
    const calls = mockAll('{"action":"unclear","tag":"","reason":"no_matching_tag","term":"celery"}');
    const user = { base_diet: 'vegetarian', confirmed_profiles: [], restricted_ingredients: [], ingredient_overrides: [] };
    expect(await handleCommand(phone, 'my son cannot have celery', 'text', user, env, track, null)).toBe(true);
    expect(waMessages(calls).join('\n')).toMatch(/can't track .*celery/i);
  });

  it('a genuine question still falls through to normal routing', async () => {
    const calls = mockAll();
    const user = { base_diet: 'vegetarian', confirmed_profiles: [], restricted_ingredients: [], ingredient_overrides: [] };
    expect(await handleCommand(phone, 'what should I avoid?', 'text', user, env, track, null)).toBe(false);
    expect(waMessages(calls)).toEqual([]);
  });
});

describe('every bucket of one edit is reported, none silently dropped', () => {
  // The single return shape's payoff: a request that resolves three different
  // ways at once must produce three statements, not just the one the caller
  // happened to destructure.
  it('reports the removal, the refusal and the unmatched term together', async () => {
    const calls = mockAll();
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [{ tag: 'peanut' }], ingredient_overrides: [],
    };
    expect(await handleCommand(phone, 'remove peanut, egg, and durian', 'text', user, env, track, null)).toBe(true);

    const msgs = waMessages(calls).join('\n');
    expect(msgs).toMatch(/peanut/i);          // removed
    expect(msgs).toMatch(/keep flagging egg/i); // refused — core rule
    expect(msgs).toMatch(/durian/i);           // unmatched, named out loud
  });

  it('a flag naming a category and a tag at once confirms both', async () => {
    const calls = mockAll();
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [], ingredient_overrides: [],
    };
    expect(await handleCommand(phone, 'allergic to gluten and egg', 'text', user, env, track, null)).toBe(true);
    const msgs = waMessages(calls).join('\n');
    expect(msgs).toMatch(/Gluten-free/);
    // "Egg allergy", not a bare "egg": egg gained its own category 2026-07-27,
    // so it now confirms back with the same proper label peanut/sesame do.
    expect(msgs).toMatch(/Egg allergy/);
    const all = mergedPatch(calls);
    expect(all.confirmed_profiles).toEqual(expect.arrayContaining(['gluten_free', 'egg']));
  });
});
