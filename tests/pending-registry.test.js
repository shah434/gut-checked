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
// product_pick re-enters handleRebuildFood — a real, heavy function with its
// own extensive coverage in rebuild-food.test.js. Mocked here so these tests
// exercise resolveProductPick's OWN logic (matching the reply, clearing the
// pending, re-entering with the right arguments) in isolation, not the whole
// downstream pipeline a second time.
vi.mock('../src/rebuild-food.js', () => ({
  handleRebuildFood: vi.fn(async () => true),
}));
import {
  resolvePending, EARLY_NEEDS, PROFILE_ASK_NEEDS, REGISTERED_NEEDS, resolveDietPickFreeText, applyUnflag, applyRuleUndo,
} from '../src/pending-registry.js';
import { handleRebuildFood } from '../src/rebuild-food.js';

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

// mockFetch()'s generic (non-WhatsApp, non-anthropic) branch already
// degrades any Claude call to a safe "API failure" — this adds a route for
// api.anthropic.com specifically, for tests that need the residue parser to
// actually resolve something.
function mockFetchWithClaude(claudeReplyText) {
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const u = String(url);
    if (u.includes('graph.facebook.com')) return { ok: true, json: async () => ({}) };
    if (u.includes('api.anthropic.com')) {
      return { status: 200, json: async () => ({ content: [{ text: claudeReplyText }] }) };
    }
    return { ok: true, json: async () => ([{}]), text: async () => '', headers: { get: () => '0-0/0' } };
  }));
}

describe('resolvePending — diet_pick (PROFILE_ASK_NEEDS group), the button/list path', () => {
  it('a photo mid-flow is never treated as an answer to this pending — falls through', async () => {
    mockFetch();
    const pending = { need: 'diet_pick', intent: intent() };
    const params = baseParams({ pending, text: '', messageType: 'image', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(false);
    expect(params.user.pending_action).toEqual(pending); // untouched
  });

  // INVERTED 2026-09-17. This used to assert a bare "1" set Vegetarian — the
  // shim for a picker armed before the 2026-07-27 de-numbering, 24h TTL, a
  // window that shut seven weeks ago. A stray digit must no longer be able to
  // SET SOMEBODY'S DIET.
  it('a bare digit no longer picks a diet', async () => {
    mockFetch();
    const pending = { need: 'diet_pick', intent: intent() };
    const params = baseParams({ pending, text: '1', user: { pending_action: pending } });
    await resolvePending(params, PROFILE_ASK_NEEDS);
    // Nothing confirmed, and the question is still on the table.
    expect(params.user.confirmed_profiles || []).toEqual([]);
  });

  it('the row name still picks a diet — the path a real tap takes', async () => {
    mockFetch();
    const pending = { need: 'diet_pick', intent: intent() };
    const params = baseParams({ pending, text: 'Vegetarian', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
  });
});

describe('resolvePending — diet_pick, the typed free-text path (onboarding redesign item 2+3)', () => {
  it('resolves a diet-only reply, no allergy clause present', async () => {
    mockFetch();
    const pending = { need: 'diet_pick', intent: intent() };
    const params = baseParams({ pending, text: 'vegetarian' });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
  });

  it('resolves a dictionary-known allergy with no diet word — writes restricted_ingredients, no base_diet write, no pantry invite', async () => {
    const calls = mockFetch();
    const pending = { need: 'diet_pick', intent: intent() };
    const params = baseParams({
      pending, text: 'allergic to peanuts and sesame',
      user: { pending_action: pending, restricted_ingredients: [] },
    });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
    // No pantry invite text among the WhatsApp sends — that's diet-only reward.
    const waBodies = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts?.body || '');
    expect(waBodies.some((b) => b.includes('pantry'))).toBe(false);
  });

  it('resolves diet + allergies together in one message (the motivating example)', async () => {
    mockFetch();
    const pending = { need: 'diet_pick', intent: intent() };
    const params = baseParams({
      pending, text: 'vegetarian, allergic to peanuts and sesame',
      user: { pending_action: pending },
    });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
  });

  it('a completely unrelated reply is not treated as an answer — falls through so normal routing can handle it', async () => {
    mockFetch();
    const pending = { need: 'diet_pick', intent: intent() };
    const params = baseParams({ pending, text: 'what time is sunset', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(false);
    expect(params.user.pending_action).toEqual(pending); // untouched, still waiting
  });

  it('an allergy Claude confidently resolves via the residue pass gets applied like a dictionary hit', async () => {
    mockFetchWithClaude('[{"term":"prawns","tag":"shellfish"}]');
    const pending = { need: 'diet_pick', intent: intent() };
    const params = baseParams({
      pending, text: 'allergic to prawns',
      user: { pending_action: pending, restricted_ingredients: [] },
    });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
  });

  it('a term unresolved even after the Claude residue pass gets named back, never silently dropped, pending still clears', async () => {
    mockFetchWithClaude('[{"term":"durian","tag":null}]');
    const pending = { need: 'diet_pick', intent: intent() };
    const params = baseParams({ pending, text: 'allergic to durian', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
  });

  it('mixes a resolved diet with an unresolved allergy in the same message — both outcomes named', async () => {
    mockFetchWithClaude('[{"term":"durian","tag":null}]');
    const pending = { need: 'diet_pick', intent: intent() };
    const params = baseParams({
      pending, text: 'jain, allergic to durian',
      user: { pending_action: pending },
    });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
  });

  // 2026-07-25 fix: a base-diet-only pick used to REPLACE confirmed_profiles
  // wholesale — harmless when this only ran once at onboarding (before any
  // category could be confirmed yet), but a real data-loss risk once this
  // same function is reused for a SPONTANEOUS restatement any time
  // (commands.js): a user with a category-ask-confirmed "Peanut allergy"
  // (also stored in confirmed_profiles, per category-ask.js's ROW_ACTIONS)
  // saying "I'm vegetarian" later would have silently erased it.
  it('merges into existing confirmed_profiles instead of replacing it — a prior category-confirmed allergy survives a later diet restatement', async () => {
    const calls = mockFetch();
    const user = { confirmed_profiles: ['peanut'], restricted_ingredients: [] };
    const handled = await resolveDietPickFreeText({ phone: '15551234567', trimmed: 'vegetarian', user, env: { ...env, KV: makeKV() } });
    expect(handled).toBe(true);
    const patchCall = calls.find((c) => c.opts?.method === 'PATCH' && c.url.includes('/users'));
    const body = JSON.parse(patchCall.opts.body);
    expect(body.confirmed_profiles).toEqual(expect.arrayContaining(['peanut', 'vegetarian']));
  });

  // Live bug (2026-07-25): switching Vegan → Vegetarian via "im vegetarian"
  // left 'vegan' still sitting in confirmed_profiles alongside the new
  // 'vegetarian' entry — verdicts kept flagging dairy as a Vegan violation
  // even after the switch, because BOTH restrictions stayed active at once.
  // The OLD diet identity must be REPLACED, not merged — only non-diet
  // entries (allergies) should survive a switch.
  it('a diet SWITCH replaces the old diet identity, but still keeps an unrelated confirmed allergy', async () => {
    const calls = mockFetch();
    const user = { base_diet: 'vegan', confirmed_profiles: ['vegan', 'peanut'], restricted_ingredients: [] };
    const handled = await resolveDietPickFreeText({ phone: '15551234567', trimmed: 'im vegetarian', user, env: { ...env, KV: makeKV() } });
    expect(handled).toBe(true);
    const patchCall = calls.find((c) => c.opts?.method === 'PATCH' && c.url.includes('/users'));
    const body = JSON.parse(patchCall.opts.body);
    expect(body.confirmed_profiles).toEqual(expect.arrayContaining(['vegetarian', 'peanut']));
    expect(body.confirmed_profiles).not.toContain('vegan');
    expect(body.base_diet).toBe('vegetarian');
  });

  it('switching AWAY from an overlay (Jain → Vegetarian) clears religious_overlay, not just base_diet', async () => {
    const calls = mockFetch();
    const user = { base_diet: 'vegetarian', religious_overlay: 'jain', confirmed_profiles: [], restricted_ingredients: [] };
    const handled = await resolveDietPickFreeText({ phone: '15551234567', trimmed: 'im vegetarian', user, env: { ...env, KV: makeKV() } });
    expect(handled).toBe(true);
    const patchCall = calls.find((c) => c.opts?.method === 'PATCH' && c.url.includes('/users'));
    const body = JSON.parse(patchCall.opts.body);
    expect(body.religious_overlay).toBeNull();
  });

  it('switching TO an overlay (Vegan → Jain) drops the old base-diet identity from confirmed_profiles', async () => {
    const calls = mockFetch();
    const user = { base_diet: 'vegan', confirmed_profiles: ['vegan'], restricted_ingredients: [] };
    const handled = await resolveDietPickFreeText({ phone: '15551234567', trimmed: 'im jain', user, env: { ...env, KV: makeKV() } });
    expect(handled).toBe(true);
    const patchCall = calls.find((c) => c.opts?.method === 'PATCH' && c.url.includes('/users'));
    const body = JSON.parse(patchCall.opts.body);
    expect(body.religious_overlay).toBe('jain');
    expect(body.confirmed_profiles).not.toContain('vegan');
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

describe('resolvePending — reset_confirm (EARLY_NEEDS group)', () => {
  // 2026-07-25: reset now clears scan_history too (previously only the
  // profile fields), and drops the "why" snapshot — a stale snapshot from
  // before the reset caused a real bug where "why" recomputed against the
  // OLD pre-reset profile (a cleared Jain restriction reappearing).
  //
  // why_snapshots is a Supabase table now, not a KV key (2026-08-17,
  // per-scan snapshot rework — see why-snapshot.js's header) — the DELETE
  // is asserted the same way scan_history's is, via the mocked fetch calls.
  it('YES clears the profile, deletes scan_history, and drops the "why" snapshot', async () => {
    const calls = mockFetch();
    const pending = { need: 'reset_confirm', intent: intent() };
    const params = baseParams({ pending, text: 'YES' });
    expect(await resolvePending(params)).toBe(true);
    expect(params.track).toHaveBeenCalledWith('reset_confirm');
    expect(params.user.pending_action).toBeNull();
    expect(calls.some((c) => c.opts?.method === 'DELETE' && c.url.includes('/scan_history'))).toBe(true);
    expect(calls.some((c) => c.opts?.method === 'DELETE' && c.url.includes('/why_snapshots'))).toBe(true);
  });

  it('anything else cancels, never deletes scan_history', async () => {
    const calls = mockFetch();
    const pending = { need: 'reset_confirm', intent: intent() };
    const params = baseParams({ pending, text: 'cancel' });
    expect(await resolvePending(params)).toBe(true);
    expect(calls.some((c) => c.opts?.method === 'DELETE')).toBe(false);
  });
});

describe('resolvePending — variance_pick, "swap" (2026-08-14)', () => {
  it('sends the swap, drops the pending, and never touches Claude', async () => {
    const calls = mockFetch();
    const swap = { tier: 'generic', text: 'Look for a lower-sodium version.' };
    const pending = { need: 'variance_pick', intent: intent(), tag: 'potato', swap };
    const params = baseParams({ pending, text: 'swap', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
    expect(calls.some((c) => c.url.includes('api.anthropic.com'))).toBe(false);
    const waBodies = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waBodies.some((b) => b.includes('lower-sodium'))).toBe(true);
  });

  it('falls through to normal avoid/fine handling when this ask had no swap to offer', async () => {
    // No pending.swap — 'swap' as typed text is not one of 'avoid'/'fine' and
    // is not yes/no-shaped, so it must NOT be swallowed as an answer; it
    // should reach the interpreter fallback like any other off-script reply,
    // not silently resolve as if a swap had been sent.
    mockFetchWithClaude('{"decision":"unclear"}');
    const pending = { need: 'variance_pick', intent: intent(), tag: 'potato' };
    const params = baseParams({ pending, text: 'swap', user: { pending_action: pending } });
    const result = await resolvePending(params, PROFILE_ASK_NEEDS);
    // Handled by the reask path (buildVarianceReask), not the swap branch —
    // still returns true (a message went out) but pending stays armed.
    expect(result).toBe(true);
    expect(params.user.pending_action).not.toBeNull();
  });
});

describe('resolvePending — variance_pick (PROFILE_ASK_NEEDS group)', () => {
  it('"fine" (exact token) writes an allow override — no Claude call', async () => {
    mockFetch();
    const pending = { need: 'variance_pick', intent: intent(), tag: 'potato' };
    const params = baseParams({ pending, text: 'fine', user: { ingredient_overrides: [] } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
  });

  // The point of the yes/no pre-check (2026-07-24): common natural-language
  // answers resolve WITHOUT ever spending a Claude call, not just without
  // being lost.
  it('a plain-English "its fine" resolves via the deterministic yes/no pre-check — no Claude call', async () => {
    const calls = mockFetch();
    const pending = { need: 'variance_pick', intent: intent(), tag: 'potato' };
    const params = baseParams({ pending, text: 'its fine', user: { pending_action: pending, ingredient_overrides: [] } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
    expect(calls.some((c) => c.url.includes('api.anthropic.com'))).toBe(false);
  });

  it('a plain-English "nope" resolves to avoid via the pre-check — no Claude call', async () => {
    const calls = mockFetch();
    const pending = { need: 'variance_pick', intent: intent(), tag: 'potato' };
    const params = baseParams({ pending, text: 'nope', user: { pending_action: pending, declined_asks: [] } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
    expect(calls.some((c) => c.url.includes('api.anthropic.com'))).toBe(false);
  });

  // Context-aware fallback (2026-07-24): a fuzzy answer that reaches the
  // resolver used to fall through and silently strand the pending. Now it's
  // interpreted against the exact ask.
  it('a fuzzy affirmative the interpreter maps to "fine" writes the allow override and clears the pending', async () => {
    mockFetchWithClaude('{"decision":"answer","id":"fine"}');
    const pending = { need: 'variance_pick', intent: intent(), tag: 'potato' };
    const params = baseParams({
      pending, text: "yeah that's fine for us",
      user: { pending_action: pending, ingredient_overrides: [] },
    });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
  });

  it('a fuzzy negative the interpreter maps to "avoid" keeps flagging and clears the pending', async () => {
    mockFetchWithClaude('{"decision":"answer","id":"avoid"}');
    const pending = { need: 'variance_pick', intent: intent(), tag: 'potato' };
    const params = baseParams({
      pending, text: 'no we never eat that',
      user: { pending_action: pending, declined_asks: [] },
    });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
  });

  it('an interpreter "unclear" re-asks and KEEPS the pending open (never guesses, never drops)', async () => {
    mockFetchWithClaude('{"decision":"unclear","id":""}');
    const pending = { need: 'variance_pick', intent: intent(), tag: 'potato' };
    const params = baseParams({ pending, text: 'hmm not sure', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toEqual(pending); // still waiting for a real answer
    // the re-ask actually sent (a WhatsApp buttons call)
    expect(fetch.mock.calls.some(([url]) => String(url).includes('graph.facebook.com'))).toBe(true);
  });

  it('an interpreter "unrelated" falls through (returns false) AND clears the stale pending so it never strands until TTL', async () => {
    mockFetchWithClaude('{"decision":"unrelated","id":""}');
    const pending = { need: 'variance_pick', intent: intent(), tag: 'potato' };
    const params = baseParams({ pending, text: 'is maggi vegetarian?', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(false);
    expect(params.user.pending_action).toBeNull(); // cleared, not left stranded
  });

  it('interpreter unavailable (Claude fails) falls through unchanged — safe default', async () => {
    mockFetch(); // generic branch → callClaude returns null → interpreter null
    const pending = { need: 'variance_pick', intent: intent(), tag: 'potato' };
    const params = baseParams({ pending, text: 'maybe later', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(false);
    expect(params.user.pending_action).toEqual(pending);
  });

  it('a photo mid-flow is never interpreted as an answer — falls through, no Claude call', async () => {
    const calls = mockFetch();
    const pending = { need: 'variance_pick', intent: intent(), tag: 'potato' };
    const params = baseParams({ pending, text: '', messageType: 'image', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(false);
    expect(calls.some((c) => c.url.includes('api.anthropic.com'))).toBe(false);
  });
});

// tradition_pick (2026-08-19 rework) — down to 2 buttons (Yes, one of
// these / Neither) so a verdict-riding ask has a free 3rd slot for Explain
// more; Jain/Swaminarayan moved to a "Which one?" follow-up (its own
// tradition_which_pick pending), only reached after "yes".
describe('resolvePending — tradition_pick / tradition_which_pick (PROFILE_ASK_NEEDS group)', () => {
  it('"Yes, one of these" arms the follow-up and sends "Which one?" — does not resolve an overlay yet', async () => {
    const calls = mockFetch();
    const pending = { need: 'tradition_pick', intent: intent() };
    const params = baseParams({ pending, text: '__trad_yes__', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.religious_overlay).toBeUndefined();
    // pending_action is stored serialized (a JSON string, matching the real
    // Supabase text column) — same shape readPending() parses in production.
    expect(JSON.parse(params.user.pending_action).need).toBe('tradition_which_pick');
    const waBodies = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waBodies.some((b) => b.includes('Which one?'))).toBe(true);
  });

  // Swaminarayan, not Jain, on purpose — Jain's own extras step
  // (traditionExtras) arms a FOLLOW-UP rule_add_pick pending for leafy_veg
  // right after accepting, which would make "pending_action is null"
  // assertions here fail for an unrelated, pre-existing reason. That extras
  // behavior is real and correct, just not what these tests are about.
  it('a typed "I\'m Swaminarayan" at the OPENING question still resolves immediately — the two-step dance is a button-UI-only necessity', async () => {
    mockFetch();
    const pending = { need: 'tradition_pick', intent: intent() };
    const params = baseParams({ pending, text: 'swaminarayan', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.religious_overlay).toBe('swaminarayan');
    expect(params.user.pending_action).toBeNull();
  });

  it('"Neither" at the opening question declines outright, same as before the rework', async () => {
    mockFetch();
    const pending = { need: 'tradition_pick', intent: intent() };
    const params = baseParams({ pending, text: '__trad_neither__', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.religious_overlay).toBeUndefined();
    expect(params.user.pending_action).toBeNull();
  });

  it('the "Which one?" follow-up: tapping Swaminarayan resolves the overlay and clears the pending', async () => {
    mockFetch();
    const pending = { need: 'tradition_which_pick', intent: intent() };
    const params = baseParams({ pending, text: '__trad_baps__', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.religious_overlay).toBe('swaminarayan');
    expect(params.user.pending_action).toBeNull();
  });

  it('the "Which one?" follow-up: "Neither" reads as a change of mind — declines, does not loop', async () => {
    mockFetch();
    const pending = { need: 'tradition_which_pick', intent: intent() };
    const params = baseParams({ pending, text: '__trad_neither__', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.religious_overlay).toBeUndefined();
    expect(params.user.pending_action).toBeNull();
  });

  it('the "Which one?" follow-up: a bare "yes" means nothing here — falls through unresolved', async () => {
    mockFetch();
    const pending = { need: 'tradition_which_pick', intent: intent() };
    const params = baseParams({ pending, text: '__trad_yes__', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(false);
    expect(params.user.pending_action).toEqual(pending); // still waiting, not stranded
  });
});

// product_pick (2026-08-16) — a bare brand name ("Oreo") matched several real
// distinct products with no way to tell which one was meant. Never guess:
// ask which one, and only resolve on an actual match against what was
// offered.
describe('resolvePending — product_pick (PROFILE_ASK_NEEDS group)', () => {
  beforeEach(() => { handleRebuildFood.mockClear(); });

  it('a tap (row id = the exact product name) re-enters handleRebuildFood with the disambiguated name, and clears the pending', async () => {
    mockFetch();
    const choices = ['OREO ORIGINAL', 'Oreo Chocolate', 'Oreo Double Creme'];
    const pending = { need: 'product_pick', intent: intent(), choices };
    const params = baseParams({ pending, text: 'Oreo Chocolate', user: { pending_action: pending } });

    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
    expect(handleRebuildFood).toHaveBeenCalledTimes(1);
    const [phoneArg, textArg, , intentArg] = handleRebuildFood.mock.calls[0];
    expect(textArg).toBe('Oreo Chocolate');
    expect(intentArg.params.food_text).toBe('Oreo Chocolate');
  });

  it('a typed name matches case-insensitively, same as a tap', async () => {
    mockFetch();
    const choices = ['OREO ORIGINAL', 'Oreo Chocolate'];
    const pending = { need: 'product_pick', intent: intent(), choices };
    const params = baseParams({ pending, text: 'oreo original', user: { pending_action: pending } });

    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(handleRebuildFood.mock.calls[0][1]).toBe('OREO ORIGINAL');
  });

  it('an unrecognized reply falls through (returns false) and leaves the pending in place — never guesses', async () => {
    mockFetch();
    const choices = ['OREO ORIGINAL', 'Oreo Chocolate'];
    const pending = { need: 'product_pick', intent: intent(), choices };
    const params = baseParams({ pending, text: 'something else entirely', user: { pending_action: pending } });

    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(false);
    expect(params.user.pending_action).toEqual(pending);
    expect(handleRebuildFood).not.toHaveBeenCalled();
  });

  it('a photo mid-flow never resolves the pick — falls through', async () => {
    mockFetch();
    const choices = ['OREO ORIGINAL', 'Oreo Chocolate'];
    const pending = { need: 'product_pick', intent: intent(), choices };
    const params = baseParams({ pending, text: '', messageType: 'image', user: { pending_action: pending } });

    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(false);
    expect(handleRebuildFood).not.toHaveBeenCalled();
  });
});

// 2026-07-26 multi-toggle fix: WhatsApp's list UI has no native multi-select,
// so typing several digits in one reply ("1, 3") is the only way to toggle
// more than one ingredient without a round trip per item. updateUser() never
// mutates the passed-in `user` object (writes go to Supabase/KV only — see
// database.js), so these read the actual Supabase PATCH body, same as any
// other write-verifying test in this file would need to.

describe('resolvePending — category_pick fuzzy replies (context-aware fallback)', () => {
  const catPending = () => ({
    need: 'category_pick', intent: intent(), categoryId: 'gluten_free',
    choices: ['Gluten-free', 'None — just those ingredients'],
  });

  // INVERTED 2026-09-17, same removal. This picker's rows SET ALLERGY RULES,
  // so it is the sharpest case of the risk CLAUDE.md names: "a bare digit sent
  // for an unrelated reason could resolve against an armed picker".
  it('a bare digit no longer picks an allergy rule', async () => {
    mockFetch();
    const pending = catPending();
    const params = baseParams({ pending, text: '1', user: { pending_action: pending, confirmed_profiles: [] } });
    await resolvePending(params, PROFILE_ASK_NEEDS);
    expect(params.user.confirmed_profiles || []).toEqual([]);
  });

  it('the row name still resolves with no Claude call', async () => {
    const calls = mockFetch();
    const pending = catPending();
    const params = baseParams({ pending, text: 'Gluten-free', user: { pending_action: pending, confirmed_profiles: [] } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(calls.some((c) => c.url.includes('api.anthropic.com'))).toBe(false);
  });

  // The yes/no pre-check only applies when there are exactly 2 rows (main +
  // None) — this ask has that shape, so "yeah" resolves to row 0 for free.
  it('a plain "yeah" resolves via the deterministic pre-check on a 2-row ask — no Claude call', async () => {
    const calls = mockFetch();
    const pending = catPending();
    const params = baseParams({ pending, text: 'yeah', user: { pending_action: pending, confirmed_profiles: [] } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    // The CATEGORY pending is resolved; what's armed now is the chained diet
    // ask (2026-07-28), because this user confirmed an allergy and still has
    // no diet. See the decline case below for the same reply shape WITHOUT
    // the chain.
    expect(JSON.parse(params.user.pending_action).need).toBe('diet_pick');
    expect(calls.some((c) => c.url.includes('api.anthropic.com'))).toBe(false);
  });

  it('a plain "no" resolves to the None row via the pre-check — declines, no Claude call', async () => {
    const calls = mockFetch();
    const pending = catPending();
    const params = baseParams({ pending, text: 'no', user: { pending_action: pending, declined_asks: [] } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    // Stays null: the diet chain fires on a POSITIVE answer only. Following
    // someone's "no" with a bigger question is the bait-and-switch the gate
    // in sendChainedDietAsk exists to prevent.
    expect(params.user.pending_action).toBeNull();
    expect(calls.some((c) => c.url.includes('api.anthropic.com'))).toBe(false);
  });

  // The pre-check must NOT apply when a bare yes/no would be ambiguous
  // (which of 3 rows?) — this must still go to the interpreter, which reads
  // the real row labels.
  it('a 3-row ask (dairy_free) never uses the yes/no pre-check — always goes to the interpreter', async () => {
    mockFetchWithClaude('{"decision":"answer","id":"1"}');
    const pending = {
      need: 'category_pick', intent: intent(), categoryId: 'dairy_free',
      choices: ['Dairy-free', 'Lactose-free (certified dairy OK)', 'None — just those ingredients'],
    };
    const params = baseParams({ pending, text: 'yeah', user: { pending_action: pending, confirmed_profiles: [] } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(fetch.mock.calls.some(([url]) => String(url).includes('api.anthropic.com'))).toBe(true);
  });

  it('a fuzzy "yes flag it" the interpreter maps to row 1 confirms the category', async () => {
    mockFetchWithClaude('{"decision":"answer","id":"1"}');
    const pending = catPending();
    const params = baseParams({ pending, text: 'yes please flag that', user: { pending_action: pending, confirmed_profiles: [] } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    // Category pending resolved, diet chain armed in its place — same as the
    // deterministic-pre-check case above.
    expect(JSON.parse(params.user.pending_action).need).toBe('diet_pick');
  });

  it('an "unclear" re-asks and keeps the pending', async () => {
    mockFetchWithClaude('{"decision":"unclear","id":""}');
    const pending = catPending();
    const params = baseParams({ pending, text: 'i dunno', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toEqual(pending);
  });

  it('an interpreter "unrelated" falls through AND clears the stale pending so a fresh topic never leaves it stranded until TTL', async () => {
    mockFetchWithClaude('{"decision":"unrelated","id":""}');
    const pending = catPending();
    const params = baseParams({ pending, text: 'is maggi vegetarian?', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(false);
    expect(params.user.pending_action).toBeNull();
  });
});

// category_which_pick (2026-08-19) — the "Yes, let's pick?" opener in front
// of a 3+-row category list, same rework as tradition_pick: frees a button
// slot for Explain more on an ask that used to go out as a buttonless list.
describe('resolvePending — category_which_pick (PROFILE_ASK_NEEDS group)', () => {
  const openerPending = () => ({ need: 'category_which_pick', intent: intent(), categoryId: 'dairy_free' });

  it('"__cat_yes__" (tap) arms the real category_pick list and sends it — no Claude call', async () => {
    const calls = mockFetch();
    const pending = openerPending();
    const params = baseParams({ pending, text: '__cat_yes__', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(calls.some((c) => c.url.includes('api.anthropic.com'))).toBe(false);
    const armed = JSON.parse(params.user.pending_action);
    expect(armed.need).toBe('category_pick');
    expect(armed.categoryId).toBe('dairy_free');
    expect(armed.choices).toEqual(['Dairy-free', 'Lactose-free (certified dairy OK)', 'None — just those ingredients']);
    const waBodies = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waBodies.some((b) => b.includes('Pick one'))).toBe(true);
  });

  it('a typed "yes" resolves the same way as the button tap', async () => {
    mockFetch();
    const pending = openerPending();
    const params = baseParams({ pending, text: 'yes', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(JSON.parse(params.user.pending_action).need).toBe('category_pick');
  });

  it('a typed "no" declines outright — same outcome as the list\'s own "None" row', async () => {
    const calls = mockFetch();
    const pending = openerPending();
    const params = baseParams({ pending, text: 'no', user: { pending_action: pending, declined_asks: [] } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
    const patchBodies = calls.filter((c) => c.url.includes('supabase') || c.url.includes(env.SUPABASE_URL)).map((c) => c.opts?.body || '');
    expect(patchBodies.some((b) => b.includes('dairy_free'))).toBe(true);
  });

  it('an ambiguous reply falls through — never guesses', async () => {
    mockFetch();
    const pending = openerPending();
    const params = baseParams({ pending, text: 'maybe later', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(false);
    expect(params.user.pending_action).toEqual(pending); // still waiting, not stranded
  });
});

// Live feedback (twice): picking a rule from the list, then STILL being
// asked "you want me to stop flagging X?" was a redundant double-
// confirmation — the list tap already is the deliberate act. No entry
// point gets an extra Yes/Cancel step anymore, allergy-tier or not.
describe('resolvePending — rule_remove_pick applies immediately, no confirmation step', () => {
  it('an allergy-tier tag applies immediately', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['peanut'] };
    const params = baseParams({ pending, text: 'peanut', user: { restricted_ingredients: [{ tag: 'peanut' }] } });
    expect(await resolvePending(params)).toBe(true);
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('unflagged'))).toBe(true);
    expect(waMessages.some((b) => b.includes('Just checking'))).toBe(false);
  });

  it('a non-allergy tag applies immediately too', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['potato'] };
    const params = baseParams({ pending, text: 'potato', user: { religious_overlay: 'jain' } });
    expect(await resolvePending(params)).toBe(true);
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('unflagged'))).toBe(true);
  });

  // "Offer to remove another allergy" is driven by the ACTUAL tag's tier,
  // not which picker it came from (fixed 2026-07-26 — it originally only
  // fired via the "change my allergies" phrase, silently skipping the nudge
  // when the same allergy was removed via the generic "Remove a rule" list).
  it('offers to remove another allergy when one is still flagged, from the GENERIC picker too', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['peanut'] };
    const params = baseParams({
      pending, text: 'peanut',
      user: { restricted_ingredients: [{ tag: 'peanut' }, { tag: 'shellfish' }] },
    });
    expect(await resolvePending(params)).toBe(true);
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('remove another allergy'))).toBe(true);
  });

  // Live feedback: "Want to remove another allergy?" alone with exactly one
  // left gave no hint WHICH one — it must be named directly in the question.
  it('names the single remaining allergy in the follow-up question', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['peanut'] };
    const params = baseParams({
      pending, text: 'peanut',
      user: { restricted_ingredients: [{ tag: 'peanut' }, { tag: 'shellfish' }] },
    });
    expect(await resolvePending(params)).toBe(true);
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('You still have: Shellfish'))).toBe(true);
  });

  it('does NOT offer another when none remain', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['peanut'] };
    const params = baseParams({ pending, text: 'peanut', user: { restricted_ingredients: [{ tag: 'peanut' }] } });
    expect(await resolvePending(params)).toBe(true);
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('remove another allergy'))).toBe(false);
  });

  // Live bug (2026-07-27): removing peanut (allergy-tier) with potato (a
  // Jain variance-point rule, non-allergy) still active offered to "remove
  // another allergy" but named only the allergy-tier remainder (Sesame),
  // silently never mentioning potato at all — even though the SAME generic
  // picker that led here had listed peanut, sesame, AND potato together.
  // The nudge must offer every remaining removable rule, allergy tier or
  // not, matching what the picker itself already showed. With 2+ remaining
  // (a Jain user has several variance points), that's the picklist itself,
  // not a Yes/No naming them in prose (2026-07-27 follow-up fix — see below).
  it('offers to remove another rule for a NON-allergy tag removal too, when an allergy is still flagged', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['potato'] };
    const params = baseParams({
      pending, text: 'potato',
      user: { religious_overlay: 'jain', restricted_ingredients: [{ tag: 'peanut' }] },
    });
    expect(await resolvePending(params)).toBe(true);
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('"title":"Peanut"'))).toBe(true);
  });

  it('names a remaining NON-allergy rule in the follow-up picklist, not just the remaining allergy-tier ones', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['peanut'] };
    const params = baseParams({
      pending, text: 'peanut',
      user: {
        religious_overlay: 'jain',
        restricted_ingredients: [{ tag: 'peanut' }, { tag: 'sesame' }, { tag: 'potato' }],
      },
    });
    expect(await resolvePending(params)).toBe(true);
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    const picklist = waMessages.find((b) => b.includes('"type":"list"'));
    expect(picklist).toBeTruthy();
    expect(picklist).toContain('"title":"Sesame"');
    expect(picklist).toContain('"title":"Potato"');
  });
});

// Live feedback (2026-07-27): a Yes/No gate before the picklist, when there
// were 2+ rules left to remove, was an extra round-trip for no reason — if
// the user doesn't want to remove anything else, they just leave the list
// alone (same as any other picklist), rather than having to explicitly tap
// "No, I'm done" first. Only exactly ONE remaining still asks a plain
// Yes/No (a list with a single row is pointless, and applying it
// automatically would be wrong for an unprompted offer).
describe('resolvePending — rule_remove_pick: 2+ remaining goes straight to the picklist, no Yes/No gate', () => {
  it('shows the picklist directly (not a Yes/No nudge) when 2+ rules remain', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['peanut'] };
    const params = baseParams({
      pending, text: 'peanut',
      user: { restricted_ingredients: [{ tag: 'peanut' }, { tag: 'sesame' }, { tag: 'shellfish' }] },
    });
    expect(await resolvePending(params)).toBe(true);
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('"type":"list"'))).toBe(true);
    expect(waMessages.some((b) => b.includes('remove another allergy'))).toBe(false);
    expect(waMessages.some((b) => b.includes('"title":"Yes"'))).toBe(false);
  });

  it('still asks a plain Yes/No when exactly ONE rule remains', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['peanut'] };
    const params = baseParams({
      pending, text: 'peanut',
      user: { restricted_ingredients: [{ tag: 'peanut' }, { tag: 'shellfish' }] },
    });
    expect(await resolvePending(params)).toBe(true);
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('"type":"list"'))).toBe(false);
    expect(waMessages.some((b) => b.includes('You still have: Shellfish'))).toBe(true);
  });
});

describe('resolvePending — rule_remove_more', () => {
  it('YES re-presents the picker (single remaining rule applies directly)', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_more', intent: intent() };
    const params = baseParams({ pending, text: 'YES', user: { restricted_ingredients: [{ tag: 'shellfish' }] } });
    expect(await resolvePending(params)).toBe(true);
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('unflagged'))).toBe(true);
  });

  it('an explicit "no" ends the loop without changing anything', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_more', intent: intent() };
    const params = baseParams({ pending, text: 'NO' });
    expect(await resolvePending(params)).toBe(true);
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('nothing else changed'))).toBe(true);
  });

  // Live bug (2026-07-27): this nudge is UNPROMPTED (the bot offered, the
  // user didn't ask a question) — treating any non-"YES" text as an
  // implicit "no" meant a genuinely unrelated next message ("add potato,
  // peanut and sesame as restriction") got silently swallowed: pending
  // cleared, "Okay, done — nothing else changed" sent, and the real request
  // never processed at all. Only a clear yes/no should resolve here;
  // anything else must fall through UNTOUCHED so normal dispatch (e.g.
  // parseProfileEdit) actually handles it.
  it('an unrelated message falls through unclaimed — does not swallow it as a "no"', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_more', intent: intent() };
    const params = baseParams({
      pending, text: 'add potato, peanut and sesame as restriction',
      user: { restricted_ingredients: [{ tag: 'shellfish' }] },
    });
    expect(await resolvePending(params)).toBe(false);
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('nothing else changed'))).toBe(false);
  });
});

// applyUnflag itself (no pending/confirmation step involved anymore —
// remove_confirm was removed entirely 2026-07-26). Exercised directly
// here since every entry point (conversational edit, both pickers) funnels
// through this one function.
describe('applyUnflag', () => {
  it('applies ALL tags in one write, one combined "unflagged" message', async () => {
    const calls = mockFetch();
    const kv = makeKV();
    const user = { ingredient_overrides: [], restricted_ingredients: [{ tag: 'peanut' }, { tag: 'shellfish' }] };
    await applyUnflag('15551234567', user, ['peanut', 'shellfish'], { ...env, KV: kv });
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('peanut') && b.includes('shellfish') && b.includes('unflagged'))).toBe(true);
  });

  // Live bug (2026-07-27): the confirmation was sent unconditionally, so a
  // tag that is BOTH a personal rule and part of the diet template (shellfish
  // carries 'vegetarian'/'vegan') got "Done — shellfish unflagged" while
  // every later scan still hard-failed on it. The reply now states what
  // actually happened, and never claims a removal that didn't occur. See
  // profile-edit.test.js for the write-level cases.
  it('says a rule survived the edit instead of claiming it was unflagged', async () => {
    const calls = mockFetch();
    const kv = makeKV();
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
      ingredient_overrides: [], restricted_ingredients: [{ tag: 'shellfish' }],
    };
    await applyUnflag('15551234567', user, ['shellfish'], { ...env, KV: kv });
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('unflagged'))).toBe(false);
    expect(waMessages.some((b) => b.includes("still flag shellfish") && b.includes('Vegetarian'))).toBe(true);
    // The user's own entry is still gone — that part IS theirs to remove.
    expect(user.restricted_ingredients).toEqual([]);
  });

  // Live bug (2026-07-26): unflagging a PERSONALLY-added restriction only
  // ever added an 'allow' override, never removed the restricted_ingredients
  // entry — so "Done — peanut unflagged" was immediately followed, in the
  // very next "my allergies" or verdict reissue, by peanut STILL showing as
  // flagged/allowed. A personal tag now gets deleted outright; a
  // template-only tag (no matching restricted_ingredients entry — e.g. a
  // Jain variance point) still has nothing to delete, so it still goes
  // through the override path unchanged.
  it('DELETES a personally-added tag from restricted_ingredients, not just overrides it', async () => {
    const calls = mockFetch();
    const kv = makeKV();
    const user = { ingredient_overrides: [], restricted_ingredients: [{ tag: 'peanut' }, { tag: 'sesame' }] };
    await applyUnflag('15551234567', user, ['peanut'], { ...env, KV: kv });
    const patchBody = calls.find((c) => c.opts?.method === 'PATCH' && c.opts.body.includes('restricted_ingredients'));
    const fields = JSON.parse(patchBody.opts.body);
    expect(fields.restricted_ingredients).toEqual([{ tag: 'sesame' }]);
    // No leftover 'allow' override needed for a tag that's just been deleted.
    expect(fields.ingredient_overrides).toEqual([]);
  });

  it('uses an allow override for a template-only tag (no restricted_ingredients entry)', async () => {
    const calls = mockFetch();
    const kv = makeKV();
    const user = { religious_overlay: 'jain', ingredient_overrides: [], restricted_ingredients: [] };
    await applyUnflag('15551234567', user, ['potato'], { ...env, KV: kv });
    const patchBody = calls.find((c) => c.opts?.method === 'PATCH' && c.opts.body.includes('ingredient_overrides'));
    const fields = JSON.parse(patchBody.opts.body);
    expect(fields.ingredient_overrides).toEqual([
      expect.objectContaining({ tag: 'potato', action: 'allow' }),
    ]);
    expect(fields.restricted_ingredients).toEqual([]);
  });

  // Offering to remove another allergy is driven by the ACTUAL tag's tier,
  // not the caller — so it fires uniformly regardless of entry point.
  it('offers to remove another allergy when one is still flagged after removal', async () => {
    const calls = mockFetch();
    const kv = makeKV();
    const user = { restricted_ingredients: [{ tag: 'peanut' }, { tag: 'shellfish' }] };
    await applyUnflag('15551234567', user, ['peanut'], { ...env, KV: kv });
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('remove another allergy'))).toBe(true);
  });

  it('does not offer to remove another when nothing removable remains at all', async () => {
    const calls = mockFetch();
    const kv = makeKV();
    const user = { restricted_ingredients: [{ tag: 'peanut' }] };
    await applyUnflag('15551234567', user, ['peanut'], { ...env, KV: kv });
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('remove another allergy'))).toBe(false);
  });

  // Live bug (2026-07-27): this used to gate on the REMOVED tag's tier, not
  // what's actually left — removing potato (non-allergy) while peanut
  // (allergy) was still flagged silently skipped the nudge entirely, even
  // though peanut was sitting right there, removable. The nudge must fire
  // whenever ANYTHING removable remains, regardless of what was just removed.
  it('still offers to remove another when an allergy remains, even though the just-removed tag was not allergy-tier', async () => {
    const calls = mockFetch();
    const kv = makeKV();
    const user = { religious_overlay: 'jain', restricted_ingredients: [{ tag: 'peanut' }] };
    await applyUnflag('15551234567', user, ['potato'], { ...env, KV: kv });
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    // A Jain user has several other variance points still removable
    // alongside peanut, so this lands on the 2+ picklist path, not prose.
    expect(waMessages.some((b) => b.includes('"title":"Peanut"'))).toBe(true);
  });

  // The "reissue last scan's verdict after an edit" feature (P1-35) was
  // removed entirely (2026-07-26, explicit user request) — a "why:" KV
  // snapshot being present must NOT trigger any follow-up message anymore.
  it('does not reissue a verdict even when a live why-snapshot exists', async () => {
    const calls = mockFetch();
    const kv = makeKV({
      'why:15551234567': JSON.stringify({
        productName: 'Test Snack', taggedIngredients: [{ tag: 'peanut', name: 'peanut' }],
      }),
    });
    const user = { base_diet: 'vegetarian', ingredient_overrides: [], restricted_ingredients: [{ tag: 'peanut' }] };
    await applyUnflag('15551234567', user, ['peanut'], { ...env, KV: kv });
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('Updated verdict for your last scan'))).toBe(false);
    expect(waMessages.some((b) => b.includes('unflagged'))).toBe(true);
  });
});

// 2026-07-25 (bug 2 of the diet-switch fix): a spontaneous diet statement
// that DIFFERS from an already-confirmed diet now pauses for confirmation
// instead of silently applying (commands.js arms this; this group tests the
// pending-registry.js resolver side once it's armed).
describe('resolvePending — diet_switch_confirm', () => {
  it('YES re-applies the ORIGINAL stored text through the free-text diet resolver', async () => {
    const calls = mockFetch();
    const pending = { need: 'diet_switch_confirm', intent: intent(), text: 'im vegetarian' };
    const params = baseParams({
      pending, text: 'YES',
      user: { base_diet: 'vegan', confirmed_profiles: ['vegan'], restricted_ingredients: [] },
    });
    expect(await resolvePending(params)).toBe(true);
    // Two PATCHes happen here: resolveDietSwitchConfirm's own pending-clear,
    // then resolveDietPickFreeText's actual diet write — find the latter.
    const patchCalls = calls.filter((c) => c.opts?.method === 'PATCH' && c.url.includes('/users'));
    const dietPatch = patchCalls.map((c) => JSON.parse(c.opts.body)).find((b) => b.base_diet);
    expect(dietPatch.base_diet).toBe('vegetarian');
    expect(dietPatch.confirmed_profiles).not.toContain('vegan');
  });

  it('the "Keep current" button (id: cancel) makes no changes at all', async () => {
    const calls = mockFetch();
    const pending = { need: 'diet_switch_confirm', intent: intent(), text: 'im vegetarian' };
    const params = baseParams({ pending, text: 'cancel', user: { base_diet: 'vegan', confirmed_profiles: ['vegan'] } });
    expect(await resolvePending(params)).toBe(true);
    // The only PATCH to /users should be the pending_action:null clear —
    // never a base_diet/confirmed_profiles write.
    const patchCalls = calls.filter((c) => c.opts?.method === 'PATCH' && c.url.includes('/users'));
    for (const c of patchCalls) {
      const body = JSON.parse(c.opts.body);
      expect(body.base_diet).toBeUndefined();
      expect(body.confirmed_profiles).toBeUndefined();
    }
  });

  // Same swallow-the-next-message bug class as rule_remove_more
  // (2026-07-27): this offer fires off the user's OWN prior message, but
  // their very next message could still be unrelated — it must not get
  // silently treated as a decline.
  it('an unrelated message falls through unclaimed — does not swallow it as a decline', async () => {
    const calls = mockFetch();
    const pending = { need: 'diet_switch_confirm', intent: intent(), text: 'im vegetarian' };
    const params = baseParams({
      pending, text: 'add potato as restriction',
      user: { base_diet: 'vegan', confirmed_profiles: ['vegan'] },
    });
    expect(await resolvePending(params)).toBe(false);
    const waMessages = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(waMessages.some((b) => b.includes('sticking with what you had'))).toBe(false);
  });
});

// ============================================
// Removal picker without row numbers (2026-07-27). The digit reply is gone
// entirely: it was clunky to type, a typo landed on a DIFFERENT rule, row 10
// was unreachable because of the single-digit parse, and a bare digit sent
// for any unrelated reason could resolve against an armed picker and silently
// remove a safety rule.
// ============================================
describe('resolvePending — rule_remove_pick resolves by rule id or typed name', () => {
  const withPeanut = { restricted_ingredients: [{ tag: 'peanut' }] };

  it('a tap (the row id) resolves', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['peanut'] };
    expect(await resolvePending(baseParams({ pending, text: 'peanut', user: withPeanut }))).toBe(true);
    const wa = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(wa.some((b) => b.includes('unflagged'))).toBe(true);
  });

  it('the typed NAME resolves too — the most natural reply to "which one?"', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['category:gluten_free'] };
    const user = { confirmed_profiles: ['vegetarian', 'gluten_free'], base_diet: 'vegetarian' };
    expect(await resolvePending(baseParams({ pending, text: 'Gluten-free', user }))).toBe(true);
    const wa = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(wa.some((b) => b.includes('unflagged'))).toBe(true);
  });

  it('a bare digit no longer removes anything', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['peanut'] };
    expect(await resolvePending(baseParams({ pending, text: '1', user: withPeanut }))).toBe(false);
    const wa = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(wa.some((b) => b.includes('unflagged'))).toBe(false);
  });

  it('a name that is not on THIS list falls through unclaimed', async () => {
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['peanut'] };
    mockFetch();
    expect(await resolvePending(baseParams({ pending, text: 'sesame', user: withPeanut }))).toBe(false);
  });

  // An image whose caption happens to name a rule is a SCAN, not a picker
  // reply. A list tap arrives normalized to 'text', so this rejects only
  // genuine non-text messages.
  it('an image caption never resolves the picker', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['peanut'] };
    const params = baseParams({ pending, text: 'peanut', messageType: 'image', user: withPeanut });
    expect(await resolvePending(params)).toBe(false);
    const wa = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(wa.some((b) => b.includes('unflagged'))).toBe(false);
  });

  it('the Done row ends the loop without changing anything', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['peanut', 'sesame'] };
    const params = baseParams({ pending, text: '__done__', user: withPeanut });
    expect(await resolvePending(params)).toBe(true);
    const wa = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(wa.some((b) => b.includes('leaving the rest'))).toBe(true);
    expect(wa.some((b) => b.includes('unflagged'))).toBe(false);
  });
});

// Bulk clear is the ONE place a confirmation survives: it's several rules at
// once, and clearing an allergy stored as a category also drops its
// cross-contamination coverage — a consequence invisible in the rule's name.
describe('resolvePending — clear all allergies', () => {
  const threeAllergies = {
    restricted_ingredients: [{ tag: 'peanut' }, { tag: 'sesame' }, { tag: 'tree_nut' }],
  };

  it('the picker row clears exactly the rules THAT list showed', async () => {
    const calls = mockFetch();
    // A Jain user's list holds allergies AND variance points; the Clear-all
    // row inside it must offer to clear all of them, not the allergy subset.
    const pending = {
      need: 'rule_remove_pick', intent: intent(), choices: ['peanut', 'potato', 'honey'],
    };
    const user = { religious_overlay: 'jain', restricted_ingredients: [{ tag: 'peanut' }] };
    const params = baseParams({ pending, text: '__clear_allergies__', user });
    expect(await resolvePending(params)).toBe(true);
    const wa = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    const confirm = wa.find((b) => b.includes('Clear all'));
    expect(confirm).toContain('Potato');
    expect(confirm).toContain('Honey');
  });

  it('the picker row arms a confirmation rather than clearing immediately', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_remove_pick', intent: intent(), choices: ['peanut', 'sesame', 'tree_nut'] };
    const params = baseParams({ pending, text: '__clear_allergies__', user: threeAllergies });
    expect(await resolvePending(params)).toBe(true);
    const wa = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(wa.some((b) => b.includes('Clear all 3 of these rules'))).toBe(true);
    expect(wa.some((b) => b.includes('may contain'))).toBe(true);
    expect(wa.some((b) => b.includes('unflagged'))).toBe(false);
  });

  it('YES clears the set that was CONFIRMED, not a freshly recomputed one', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_clear_confirm', intent: intent(), choices: ['peanut', 'sesame'] };
    const params = baseParams({ pending, text: 'YES', user: threeAllergies });
    expect(await resolvePending(params)).toBe(true);
    const wa = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    const confirmation = wa.find((b) => b.includes('unflagged'));
    expect(confirmation).toContain('peanut');
    expect(confirmation).toContain('sesame');
    expect(confirmation).not.toContain('tree nut');
  });

  it('cancel changes nothing', async () => {
    const calls = mockFetch();
    const pending = { need: 'rule_clear_confirm', intent: intent(), choices: ['peanut'] };
    expect(await resolvePending(baseParams({ pending, text: 'cancel', user: threeAllergies }))).toBe(true);
    const wa = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(wa.some((b) => b.includes('as they were'))).toBe(true);
    expect(wa.some((b) => b.includes('unflagged'))).toBe(false);
  });

  // Same swallow-the-next-message discipline as every other confirm here.
  it('an unrelated message falls through unclaimed', async () => {
    mockFetch();
    const pending = { need: 'rule_clear_confirm', intent: intent(), choices: ['peanut'] };
    expect(await resolvePending(baseParams({ pending, text: 'is maggi ok', user: threeAllergies }))).toBe(false);
  });
});

// Removal stays instant — the tap IS the deliberate act — but instant AND
// irreversible is the wrong pair on a safety rule.
//
// applyRuleUndo reads Supabase (rule-undo.js, migration 026), not KV, so the
// tests below stub the fetch responses instead of seeding a KV store.
function mockUndoFetch(ruleUndoRow) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    const u = String(url);
    calls.push({ url: u, opts });
    if (u.includes('graph.facebook.com')) return { ok: true, json: async () => ({}) };
    if (u.includes('/rule_undos') && (!opts || opts.method === undefined || opts.method === 'GET')) {
      return { ok: true, json: async () => (ruleUndoRow ? [ruleUndoRow] : []) };
    }
    return { ok: true, json: async () => ([{}]), text: async () => '', headers: { get: () => '0-0/0' } };
  }));
  return calls;
}

const liveUndoRow = (rules) => ({ rules, expires_at: new Date(Date.now() + 60 * 1000).toISOString() });

describe('applyUnflag — undo', () => {
  it('offers Undo on the confirmation, in the message it was already sending', async () => {
    const calls = mockFetch();
    const user = { restricted_ingredients: [{ tag: 'peanut' }] };
    await applyUnflag('15551234567', user, 'peanut', { ...env, KV: makeKV() });
    const wa = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    const confirmation = wa.find((b) => b.includes('unflagged'));
    // The button carries the SAME id the row was just written under — a tap
    // can only ever read the removal it was attached to.
    const undoPost = calls.find((c) => c.url.includes('/rule_undos') && c.opts.method === 'POST');
    expect(undoPost).toBeTruthy();
    const posted = JSON.parse(undoPost.opts.body);
    expect(confirmation).toContain(`rule_undo:${posted.undo_id}`);
    expect(confirmation).toContain('"title":"Undo"');
  });

  it('stashes what came off so it can be put back', async () => {
    const calls = mockFetch();
    const kv = makeKV();
    const user = { restricted_ingredients: [{ tag: 'peanut' }] };
    await applyUnflag('15551234567', user, 'peanut', { ...env, KV: kv });
    const undoPost = calls.find((c) => c.url.includes('/rule_undos') && c.opts.method === 'POST');
    expect(undoPost).toBeTruthy();
    expect(JSON.parse(undoPost.opts.body)).toMatchObject({
      phone_number: '15551234567',
      rules: ['peanut'],
    });
  });

  // Restored through planAddRules, the same front door a typed "flag peanut"
  // uses — so a declared allergy comes back as its CATEGORY (which is what
  // carries the cross-contamination tags), not as the bare tag it may have
  // been stored as before. Undo restores the canonical, stricter form; on a
  // safety rule that is the right direction to round.
  it('applyRuleUndo puts the rule back and consumes the row', async () => {
    const calls = mockUndoFetch(liveUndoRow(['peanut']));
    const user = { restricted_ingredients: [], ingredient_overrides: [], confirmed_profiles: [] };
    await applyRuleUndo('15551234567', user, 'undo-abc', { ...env, KV: makeKV() });
    expect(user.confirmed_profiles).toContain('peanut');
    // Read is scoped to BOTH the button's undo_id and the requesting phone —
    // a leaked/guessed undo_id must never serve a different phone.
    const readCall = calls.find((c) => c.url.includes('/rule_undos') && (!c.opts.method || c.opts.method === 'GET'));
    expect(readCall.url).toContain('undo_id=eq.undo-abc');
    expect(readCall.url).toContain('phone_number=eq.15551234567');
    // The row is consumed, scoped to its own id — never a blanket delete.
    const del = calls.find((c) => c.url.includes('/rule_undos') && c.opts?.method === 'DELETE');
    expect(del.url).toContain('undo_id=eq.undo-abc');
    const wa = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(wa.some((b) => b.includes('Put back'))).toBe(true);
  });

  // A variance point came off via an 'allow' OVERRIDE, so undo is removing
  // that override — not adding a personal rule the user never had.
  it('undoes a variance point by dropping the override, not by adding a personal rule', async () => {
    mockUndoFetch(liveUndoRow(['potato']));
    const user = {
      religious_overlay: 'jain', restricted_ingredients: [],
      ingredient_overrides: [{ tag: 'potato', action: 'allow', source: 'picker' }],
    };
    await applyRuleUndo('15551234567', user, 'undo-v', { ...env, KV: makeKV() });
    expect(user.ingredient_overrides.some((o) => o.tag === 'potato')).toBe(false);
    expect((user.restricted_ingredients || []).some((r) => r.tag === 'potato')).toBe(false);
  });

  it('says so plainly when there is nothing to undo', async () => {
    const calls = mockUndoFetch(null); // no row for this undo_id
    await applyRuleUndo('15551234567', {}, 'undo-none', { ...env, KV: makeKV() });
    const wa = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(wa.some((b) => b.includes('Nothing recent to undo'))).toBe(true);
  });

  // THE test this whole rework exists for (Bug B): remove rule A (Undo #1),
  // then remove rule B (Undo #2). The old single `undo:<phone>` KV slot made
  // Undo #1 undo rule B. Each button now carries its OWN removal's id, so
  // tapping Undo #1 restores rule A and leaves rule B untouched.
  it('an OLDER Undo button undoes its OWN removal, never a newer one', async () => {
    const calls = mockUndoFetch(liveUndoRow(['peanut'])); // only undo-old's row
    const user = { restricted_ingredients: [], ingredient_overrides: [], confirmed_profiles: [] };
    await applyRuleUndo('15551234567', user, 'undo-old', { ...env, KV: makeKV() });
    // The OLDER removal is restored...
    expect(user.confirmed_profiles).toContain('peanut');
    // ...and the NEWER, unrelated removal is untouched — this button named
    // undo-old, so undo-new's row was never even in the query.
    expect(user.confirmed_profiles).not.toContain('sesame');
    const readCall = calls.find((c) => c.url.includes('/rule_undos') && (!c.opts.method || c.opts.method === 'GET'));
    expect(readCall.url).toContain('undo_id=eq.undo-old');
  });
});

// The follow-up offer is UNPROMPTED and writes pending_action wholesale, so
// it must never overwrite a question the user is already being asked.
describe('applyUnflag — the follow-up offer never talks over an open question', () => {
  it('skips the offer when an unrelated pending is armed', async () => {
    const calls = mockFetch();
    const user = {
      restricted_ingredients: [{ tag: 'peanut' }, { tag: 'sesame' }, { tag: 'gelatin' }],
      pending_action: JSON.stringify({
        need: 'city', intent: intent('sunset'), created_at: Date.now(),
      }),
    };
    await applyUnflag('15551234567', user, 'peanut', { ...env, KV: makeKV() });
    const wa = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(wa.some((b) => b.includes('unflagged'))).toBe(true);
    expect(wa.some((b) => b.includes('"type":"list"'))).toBe(false);
  });

  it('still offers when the armed pending is the removal flow\'s own', async () => {
    const calls = mockFetch();
    const user = {
      restricted_ingredients: [{ tag: 'peanut' }, { tag: 'sesame' }, { tag: 'gelatin' }],
      pending_action: JSON.stringify({
        need: 'rule_remove_pick', intent: intent(), choices: ['peanut'], created_at: Date.now(),
      }),
    };
    await applyUnflag('15551234567', user, 'peanut', { ...env, KV: makeKV() });
    const wa = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(wa.some((b) => b.includes('"type":"list"'))).toBe(true);
  });
});

// ============================================
// The chained diet ask (2026-07-28) — the picker riding a confirmation the
// user just earned, instead of arriving cold on a scan.
//
// Someone who has just tapped "yes, flag peanut" is the most engaged they
// will ever be, and the ledger already treats a follow-up inside an exchange
// as cheap. The gates below are what keep it from becoming a nag.
// ============================================
describe('chained diet ask — after a POSITIVE allergy answer only', () => {
  const catPending = () => ({
    need: 'category_pick', intent: intent(), categoryId: 'gluten_free',
    choices: ['Gluten-free', 'None — just those ingredients'],
  });
  // The positive answer is typed as the ROW'S OWN NAME. It used to be the
  // bare digit '1'; that shortcut was removed 2026-09-17 with the rest of
  // the pre-de-numbering shims, and these tests are about the CHAINING, not
  // about how the row was named.
  const waSends = (calls) =>
    calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => String(c.opts?.body || ''));

  it('arms the diet picker for a user who confirmed an allergy but has no diet', async () => {
    const calls = mockFetch();
    const pending = catPending();
    const params = baseParams({ pending, text: 'Gluten-free', user: { pending_action: pending, confirmed_profiles: [] } });
    await resolvePending(params, PROFILE_ASK_NEEDS);
    expect(JSON.parse(params.user.pending_action).need).toBe('diet_pick');
    const sends = waSends(calls);
    expect(sends.some((b) => b.includes('"type":"list"'))).toBe(true);
  });

  it('rides the confirmation as ONE message, never two', async () => {
    const calls = mockFetch();
    const pending = catPending();
    const params = baseParams({ pending, text: 'Gluten-free', user: { pending_action: pending, confirmed_profiles: [] } });
    await resolvePending(params, PROFILE_ASK_NEEDS);
    const sends = waSends(calls);
    expect(sends).toHaveLength(1);
    // The confirmation text is the list's own lead-in, not a separate send.
    expect(sends[0]).toContain("I'll check labels for that from now on");
    expect(sends[0]).toContain("One more and you're set");
  });

  it('does NOT chain for a user who already picked a diet', async () => {
    const calls = mockFetch();
    const pending = catPending();
    const params = baseParams({
      pending, text: 'Gluten-free',
      user: { pending_action: pending, base_diet: 'vegan', confirmed_profiles: ['vegan'] },
    });
    await resolvePending(params, PROFILE_ASK_NEEDS);
    expect(params.user.pending_action).toBeNull();
    const sends = waSends(calls);
    expect(sends.some((b) => b.includes('"type":"list"'))).toBe(false);
  });

  // The flag that matters most: an allergy confirmation leaves the user with
  // a profile (hasProfile true) while still having told us nothing about
  // their diet. Gating on hasProfile instead of hasConfirmedDiet would have
  // silently skipped every user this feature is for.
  it('does NOT chain for an overlay user, whose overlay evidences the pick', async () => {
    const calls = mockFetch();
    const pending = catPending();
    const params = baseParams({
      pending, text: 'Gluten-free',
      user: { pending_action: pending, base_diet: 'vegetarian', religious_overlay: 'jain' },
    });
    await resolvePending(params, PROFILE_ASK_NEEDS);
    expect(params.user.pending_action).toBeNull();
  });

  it('does NOT chain after a DECLINE — a "no" is not an invitation', async () => {
    const calls = mockFetch();
    const pending = catPending();
    const params = baseParams({ pending, text: 'no', user: { pending_action: pending, declined_asks: [] } });
    await resolvePending(params, PROFILE_ASK_NEEDS);
    expect(params.user.pending_action).toBeNull();
    expect(waSends(calls).some((b) => b.includes('"type":"list"'))).toBe(false);
  });

  it('does NOT chain once the shared diet budget is spent', async () => {
    const calls = mockFetch();
    const pending = catPending();
    const params = baseParams({
      pending, text: 'Gluten-free',
      user: {
        pending_action: pending, confirmed_profiles: [],
        // The user answered the diet question already, on another surface.
        ask_state: { scans: 3, asks: { diet: { shown: 1, at_appearances: 3, at_scan: 3, soft: 0, outcome: 'accepted' } } },
      },
    });
    await resolvePending(params, PROFILE_ASK_NEEDS);
    expect(params.user.pending_action).toBeNull();
    // The confirmation still goes out — exactly once, on its own.
    const sends = waSends(calls);
    expect(sends).toHaveLength(1);
    expect(sends[0]).not.toContain("One more and you're set");
  });
});

// ============================================
// The shared escape (W11, docs/SPEC_UX_REMEDIATION_2026-08-24.md). Before
// this, only the 4 destructive confirmations (delete/reset/rule_clear/
// diet_switch) had a visible way out; the other ~11 real everyday asks had
// none but a user typing something unrelated. This is the typed word
// "cancel" (and its synonyms), handled ONCE at resolvePending's dispatch
// layer rather than copy-pasted into every handler.
// ============================================
describe('the shared escape — "cancel" on a waiting question', () => {
  const waSends = (calls) =>
    calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => String(c.opts?.body || ''));

  it('clears the pending and sends the standard cancelled reply', async () => {
    const calls = mockFetch();
    const pending = { need: 'diet_pick', intent: intent() };
    const params = baseParams({ pending, text: 'cancel', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
    const sends = waSends(calls);
    expect(sends).toHaveLength(1);
    expect(sends[0]).toContain("I'll drop that");
  });

  it('accepts the synonyms, not only the literal word "cancel"', async () => {
    for (const word of ['nevermind', 'never mind', 'stop']) {
      const calls = mockFetch();
      const pending = { need: 'category_pick', intent: intent(), choices: ['Peanut allergy', 'None'] };
      const params = baseParams({ pending, text: word, user: { pending_action: pending } });
      expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
      expect(params.user.pending_action).toBeNull();
      vi.unstubAllGlobals();
    }
  });

  it('is case- and whitespace-insensitive', async () => {
    mockFetch();
    const pending = { need: 'tradition_pick', intent: intent() };
    const params = baseParams({ pending, text: '  Cancel  ', user: { pending_action: pending } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    expect(params.user.pending_action).toBeNull();
  });

  it('records a history note distinguishing this from a real answer', async () => {
    mockFetch();
    const pending = { need: 'diet_pick', intent: intent() };
    const params = baseParams({ pending, text: 'cancel', user: { pending_action: pending } });
    await resolvePending(params, PROFILE_ASK_NEEDS);
    // buildHistoryUpdate wrote history_1_a — the synthetic note, not the
    // literal word "cancel", so a later Claude call sees a dropped question
    // rather than believing "cancel" was substantively answered.
    expect(params.user.history_1_a).toContain('[declined to answer:');
    expect(params.user.history_1_q).toBe('cancel');
  });

  it('does NOT fire inside a destructive confirmation — those already resolve any non-YES as their own cancel', async () => {
    const calls = mockFetch();
    const pending = { need: 'delete_confirm', intent: intent() };
    const params = baseParams({ pending, text: 'cancel', user: { pending_action: pending } });
    expect(await resolvePending(params, EARLY_NEEDS)).toBe(true);
    const sends = waSends(calls);
    // resolveDeleteConfirm's own wording, not the shared escape's — proves
    // dispatch fell through to the handler rather than being intercepted.
    expect(sends[0]).toContain("still family");
    expect(sends[0]).not.toContain("I'll drop that");
  });

  it('does not swallow a real reply to the same pending', async () => {
    const calls = mockFetch();
    const pending = { need: 'category_pick', intent: intent(), choices: ['Peanut allergy', 'None'] };
    const params = baseParams({ pending, text: 'Peanut allergy', user: { pending_action: pending, confirmed_profiles: [] } });
    expect(await resolvePending(params, PROFILE_ASK_NEEDS)).toBe(true);
    const sends = waSends(calls);
    expect(sends.join('')).not.toContain("I'll drop that");
  });

  it('is text-only — a picker TAP with a coincidentally cancel-like id still resolves as a real answer', async () => {
    // messageType 'text' is how a tap arrives too (worker.js normalizes it),
    // so this specifically checks a non-text messageType is never treated as
    // a cancel, guarding the tryCancel(messageType !== 'text') branch.
    mockFetch();
    const pending = { need: 'diet_pick', intent: intent() };
    const params = baseParams({ pending, text: 'cancel', messageType: 'image', user: { pending_action: pending } });
    // Falls through to the handler, which itself rejects non-text — proves
    // the escape did not short-circuit it into a false "handled".
    const result = await resolvePending(params, PROFILE_ASK_NEEDS);
    expect(result).toBe(false);
  });
});
