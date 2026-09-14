// ============================================
// diet-miss-visibility.test.js — the 2026-08-19 "make the miss visible" half
// of the hand-maintained-word-list bug-class fix. unrecognizedDietDeclaration
// surfaces a first-person "I'm X" whose X is NOT a known diet word — the
// meat-family gap included ("im a meat eater", "im not veg", "i eat meat",
// "im pescatarian"). handleCommand logs + counts every return under
// journey='diet_unresolved_declared' (telemetry) AND replies to the
// genuinely-unsupported ones with "we don't support that diet" instead of
// silence (2026-08-19, per product: meat-based diets are not offered).
// ============================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { unrecognizedDietDeclaration, handleCommand } from '../src/commands.js';
import { serializePending } from '../src/pending.js';

describe('unrecognizedDietDeclaration', () => {
  it('returns the term for a diet-ISH declaration with no known diet word', () => {
    expect(unrecognizedDietDeclaration("i'm pescatarian")).toBe('pescatarian');
    expect(unrecognizedDietDeclaration('im omnivore')).toBe('omnivore');
    expect(unrecognizedDietDeclaration('i am a flexitarian')).toBe('flexitarian');
    expect(unrecognizedDietDeclaration("I'm pollotarian")).toBe('pollotarian');
    expect(unrecognizedDietDeclaration("i'm meatless")).toBe('meatless');
    expect(unrecognizedDietDeclaration("i'm gluten free")).toBe('gluten free');
    expect(unrecognizedDietDeclaration('i am dairy free now')).toBe('dairy free');
    expect(unrecognizedDietDeclaration("i'm pescatarian now")).toBe('pescatarian');
  });

  it('returns the term for a MEAT-family declaration — the 2026-08-19 gap', () => {
    expect(unrecognizedDietDeclaration('im a meat eater')).toBe('meat');
    expect(unrecognizedDietDeclaration("i'm a meat lover")).toBe('meat');
    expect(unrecognizedDietDeclaration('i eat meat')).toBe('meat');
    expect(unrecognizedDietDeclaration('i eat fish')).toBe('fish');
    expect(unrecognizedDietDeclaration('im a fish lover')).toBe('fish');
    // Negated known diets are meat-family declarations, never the positive word.
    expect(unrecognizedDietDeclaration('im not veg')).toBe('not veg');
    expect(unrecognizedDietDeclaration('im not vegetarian')).toBe('not vegetarian');
    expect(unrecognizedDietDeclaration('im not vegan')).toBe('not vegan');
    expect(unrecognizedDietDeclaration('i am not vegetarian')).toBe('not vegetarian');
    expect(unrecognizedDietDeclaration("i'm not veg anymore")).toBe('not veg');
  });

  it('returns null for a KNOWN diet declaration (not a miss)', () => {
    expect(unrecognizedDietDeclaration("i'm vegan")).toBeNull();
    expect(unrecognizedDietDeclaration('i am vegetarian')).toBeNull();
    expect(unrecognizedDietDeclaration('i am a jain')).toBeNull();
    expect(unrecognizedDietDeclaration('im non veg')).toBeNull();
  });

  it('returns null when the first-person word is not diet-ish (no false positives)', () => {
    expect(unrecognizedDietDeclaration("i'm confused")).toBeNull();
    expect(unrecognizedDietDeclaration("i'm new here")).toBeNull();
    expect(unrecognizedDietDeclaration('i am free')).toBeNull(); // 'free' < 5 chars
    expect(unrecognizedDietDeclaration('i am a runner')).toBeNull();
    expect(unrecognizedDietDeclaration('is this vegan?')).toBeNull(); // not first-person
    expect(unrecognizedDietDeclaration('im a fish')).toBeNull(); // the zodiac, not a diet
    expect(unrecognizedDietDeclaration('im a cheese eater')).toBeNull(); // not a meat term
    expect(unrecognizedDietDeclaration('i eat cheese')).toBeNull();
    expect(unrecognizedDietDeclaration('i eat everything')).toBeNull();
    expect(unrecognizedDietDeclaration('im not free')).toBeNull(); // a negator isn't a noun
  });

  it('never throws on null/undefined', () => {
    expect(unrecognizedDietDeclaration(null)).toBeNull();
    expect(unrecognizedDietDeclaration(undefined)).toBeNull();
    expect(unrecognizedDietDeclaration('')).toBeNull();
  });
});

// The reply half (2026-08-19): handleCommand no longer lets an unsupported
// diet declaration fall through silently — it says so. Mirrors
// commands-profile-edit.test.js's fetch-stub harness (Supabase/WhatsApp/
// Anthropic all stubbed by URL).
describe('handleCommand — unsupported diet declarations get an honest reply', () => {
  const env = {
    SUPABASE_URL: 'https://example.test',
    SUPABASE_KEY: 'k',
    PHONE_NUMBER_ID: '123',
    WHATSAPP_TOKEN: 't',
    ANTHROPIC_KEY: 'a',
    KV: { get: vi.fn(async () => null), put: vi.fn(async () => {}), delete: vi.fn(async () => {}) },
  };
  const phone = '15551234567';
  const track = () => {};
  const baseUser = { base_diet: 'vegetarian', confirmed_profiles: [] };

  function mockAll() {
    const calls = [];
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      const u = String(url);
      calls.push({ url: u, opts });
      if (u.includes('api.anthropic.com')) {
        return { status: 200, json: async () => ({ content: [{ text: '{"action":"unclear","tag":""}' }] }) };
      }
      if (u.includes('graph.facebook.com')) return { ok: true, json: async () => ({}) };
      return { ok: true, json: async () => ([{}]), text: async () => '', headers: { get: () => '0-0/0' } };
    }));
    return calls;
  }
  const waMessages = (calls) => calls
    .filter((c) => c.url.includes('graph.facebook.com'))
    .map((c) => c.opts.body);

  afterEach(() => vi.unstubAllGlobals());

  it('replies "not supported" to "im a meat eater" and offers the supported-diet picker as the next step', async () => {
    const calls = mockAll();
    expect(await handleCommand(phone, 'im a meat eater', 'text', { ...baseUser }, env, track, null)).toBe(true);
    const messages = waMessages(calls);
    // The refusal sentence names only the plant-based base diets (copy
    // decision 2026-08-19) — the religious overlays are not listed there.
    const refusal = messages[0];
    expect(refusal).toMatch(/isn't one I support/);
    expect(refusal).toMatch(/Vegetarian, Eggetarian, and Vegan/);
    expect(refusal).not.toMatch(/Jain/);
    // Dead-end fix (2026-08-19): the refusal arms the diet_pick picker so the
    // user has a real next step. The picker itself offers ALL supported diets
    // (Jain/Swaminarayan included). A pending_action write, never a diet applied.
    const reply = messages.join('\n');
    expect(reply).toMatch(/Want me to set one of these instead/);
    const patchBodies = calls.filter((c) => c.opts?.method === 'PATCH').map((c) => JSON.parse(c.opts.body));
    expect(patchBodies.some((b) => b.pending_action && String(b.pending_action).includes('diet_pick'))).toBe(true);
    expect(patchBodies.some((b) => b.base_diet)).toBe(false);
    expect(calls.filter((c) => c.url.includes('api.anthropic.com'))).toHaveLength(0); // no wasted Claude call
  });

  it('replies the same to a diet-ISH declaration with no known diet word', async () => {
    const calls = mockAll();
    expect(await handleCommand(phone, 'im pescatarian', 'text', { ...baseUser }, env, track, null)).toBe(true);
    expect(waMessages(calls).join('\n')).toMatch(/isn't one I support/);
  });

  // REVERSED 2026-09-14 (Parth): this used to assert that "im not veg" got the
  // meat-family path — "reply I'm non veg and I'll set Non-vegetarian" — and
  // explicitly NOT the generic refusal. The app is not meant for meat eaters,
  // so it should not advertise a meat diet. The two branches disagreeing is
  // what surfaced it: "I'm not vegan anymore" was offered exactly what "im a
  // meat eater" was refused.
  //
  // What is asserted now is the OPPOSITE of what was asserted before, so this
  // comment is the record of why — the old expectation was not wrong when it
  // was written, it was overtaken by a product decision.
  it('"im not veg" now gets the same refusal as any other unsupported diet, and never offers Non-vegetarian', async () => {
    const calls = mockAll();
    expect(await handleCommand(phone, 'im not veg', 'text', { ...baseUser }, env, track, null)).toBe(true);
    const reply = waMessages(calls).join('\n');
    expect(reply).toMatch(/isn't one I support/);
    expect(reply).not.toMatch(/non veg/i);
    expect(reply).not.toMatch(/Non-vegetarian/);
    // Still no diet applied — the refusal arms the picker, it never writes.
    const patchBodies = calls.filter((c) => c.opts?.method === 'PATCH').map((c) => JSON.parse(c.opts.body));
    expect(patchBodies.some((b) => b.base_diet)).toBe(false);
    // And it is no longer a dead end: the same picker the other branch arms.
    expect(reply).toMatch(/Want me to set one of these instead/);
  });

  it('never calls a KNOWN diet unsupported — "im vegan" resolves via the spontaneous path', async () => {
    const calls = mockAll();
    expect(await handleCommand(phone, 'im vegan', 'text', { ...baseUser }, env, track, null)).toBe(true);
    expect(waMessages(calls).join('\n')).not.toMatch(/isn't one I support/);
  });

  it('leaves "im gluten free" alone — a restriction the app tracks, not a diet pick', async () => {
    const calls = mockAll();
    expect(await handleCommand(phone, 'im gluten free', 'text', { ...baseUser }, env, track, null)).toBe(false);
    expect(waMessages(calls)).toHaveLength(0);
  });

  it('does not reply to "im a fish" (the zodiac) or "i eat cheese"', async () => {
    const calls = mockAll();
    expect(await handleCommand(phone, 'im a fish', 'text', { ...baseUser }, env, track, null)).toBe(false);
    expect(await handleCommand(phone, 'i eat cheese', 'text', { ...baseUser }, env, track, null)).toBe(false);
    expect(waMessages(calls)).toHaveLength(0);
  });

  it('does not reply while a pending flow is active — the message answers it', async () => {
    const calls = mockAll();
    const user = {
      ...baseUser,
      pending_action: serializePending({ need: 'diet_pick', intent: { journey: 'food', params: {} }, text: 'pick one' }),
    };
    expect(await handleCommand(phone, 'im a meat eater', 'text', user, env, track, null)).toBe(false);
    expect(waMessages(calls)).toHaveLength(0);
  });
});
