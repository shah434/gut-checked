// ============================================
// rebuild-food.test.js — first real test coverage for handleRebuildFood
// (build step 14 prerequisite, per INGREDIENT_ENGINE_SPEC.md Cleanup C2:
// "Do not schedule [migrating the prose verdict path] before rebuild-food.js
// has tests.").
//
// This file is NOT exhaustive. rebuild-food.js is ~2000 lines, one giant
// exported function, with real I/O to WhatsApp, KV, OpenFoodFacts, USDA,
// Brave and Claude. Full coverage in one pass isn't realistic. Scope,
// deliberately: the known-ingredient fast path (fully self-contained, zero
// mocking beyond sends), the text->Claude fallback path, and image branch A
// (the panel-facts/Btw wiring build steps 9-12 actually landed in — the
// highest-risk, most-recently-changed code in this file, and the reason
// this coverage matters most right now, not just "more tests exist").
//
// NOT covered here, honestly: branch B (OFF/USDA/Brave chained lookups,
// speculative barcode decode, swap discovery) — real, substantial
// additional scope, deliberately left for a follow-up rather than promising
// coverage this pass doesn't have.
// ============================================
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/whatsapp.js', () => ({
  sendMessage: vi.fn(async () => ({})),
  sendButtons: vi.fn(async () => ({})),
  sendList: vi.fn(async () => ({})),
  sendCtaUrl: vi.fn(async () => ({})),
  sendTemplate: vi.fn(async () => ({})),
}));
vi.mock('../src/database.js', () => ({
  updateUser: vi.fn(async () => ({})),
}));
vi.mock('../src/calendar.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, getCalendarCached: vi.fn(async () => ({})) };
});
vi.mock('../src/off-lookup.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    lookupByUpc: vi.fn(async () => null),
    lookupIngredientsByName: vi.fn(async () => null),
    resolveUncertainVeganStatus: vi.fn(async () => null),
    findBrandOnlyCandidates: vi.fn(async () => null),
  };
});
vi.mock('../src/usda-lookup.js', () => ({
  lookupUsdaByUpc: vi.fn(async () => null),
  lookupUsdaByName: vi.fn(async () => null),
}));
vi.mock('../src/search.js', () => ({
  searchProductIngredients: vi.fn(async () => null),
}));
vi.mock('../src/identify.js', () => ({
  identifyImage: vi.fn(),
  extractIngredientsFromLookup: vi.fn(),
}));
vi.mock('../src/scan-history.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, logScanHistory: vi.fn() };
});
vi.mock('../src/ask-events.js', () => ({
  logAsk: vi.fn(),
}));
// why-snapshot.js is Supabase-backed now (per-scan rows, not a KV key) —
// mocked as a spy, same convention as logScanHistory/updateUser above,
// rather than standing up a real fetch mock for a table this file doesn't
// otherwise touch. writeWhySnapshot's return value (the scan id embedded in
// the "Explain more" button) is asserted directly where relevant; its
// arguments (what's WRITTEN) are asserted via .mock.calls.
vi.mock('../src/why-snapshot.js', () => ({
  writeWhySnapshot: vi.fn(async () => 'test-scan-id'),
  generateWhySnapshotId: vi.fn(() => 'test-scan-id'),
}));
// pending-photo.js is Supabase-backed now (one row per phone) — mocked as a
// spy, same convention as why-snapshot.js above, so the combine tests don't
// stand up a fetch mock for a table only this file's coverage path touches.
vi.mock('../src/pending-photo.js', () => ({
  readPendingPhoto: vi.fn(async () => null),
  writePendingPhoto: vi.fn(async () => true),
  deletePendingPhoto: vi.fn(async () => true),
}));
// 2026-08-24, phase 2 of the identity-check spec — the combine gate's local
// barcode decode of the NEW photo. Defaults to null (no barcode found),
// matching the real function's behaviour on a photo with none.
vi.mock('../src/barcode-decode.js', () => ({
  decodeBarcodeWithVariants: vi.fn(async () => null),
}));
vi.mock('../src/claude.js', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, callClaude: vi.fn() };
});

const { handleRebuildFood } = await import('../src/rebuild-food.js');
const { sendMessage, sendButtons, sendList } = await import('../src/whatsapp.js');
const { updateUser } = await import('../src/database.js');
const { callClaude } = await import('../src/claude.js');
const { identifyImage, extractIngredientsFromLookup } = await import('../src/identify.js');
const { logScanHistory } = await import('../src/scan-history.js');
const { lookupByUpc, lookupIngredientsByName, findBrandOnlyCandidates } = await import('../src/off-lookup.js');
const { lookupUsdaByName } = await import('../src/usda-lookup.js');
const { writeWhySnapshot } = await import('../src/why-snapshot.js');
const { readPendingPhoto, writePendingPhoto, deletePendingPhoto } = await import('../src/pending-photo.js');
const { decodeBarcodeWithVariants } = await import('../src/barcode-decode.js');
const { searchProductIngredients } = await import('../src/search.js');

// ── Fixtures ────────────────────────────────────────────────────────────
function makeEnv() {
  const store = new Map();
  return {
    KV: {
      get: async (k) => (store.has(k) ? store.get(k) : null),
      put: async (k, v) => { store.set(k, v); },
      delete: async (k) => { store.delete(k); },
    },
    ANTHROPIC_KEY: 'test-key',
  };
}

function makeCtx() {
  const pending = [];
  return { waitUntil: (p) => pending.push(p), _pending: pending, flush: () => Promise.all(pending) };
}

// hasProfile: false — disclosure mode, the simplest, most common real case.
function makeUser(overrides = {}) {
  return { phone: '919999999999', ...overrides };
}

function makeContext(overrides = {}) {
  return {
    messageType: 'text',
    imagePromise: null,
    t0: Date.now(),
    ctx: makeCtx(),
    isNewUser: false,
    ...overrides,
  };
}

function makeIntent(overrides = {}) {
  return { journey: 'food', params: {}, prompt_blocks: [], ...overrides };
}

describe('handleRebuildFood — known-ingredient fast path (text, exact tag match)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('answers a bare "is X okay" question with zero model calls, using the real verdict engine', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'honey' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });

    const result = await handleRebuildFood('919999999999', 'is honey okay?', user, intent, env, context);

    expect(result).toBe(true);
    expect(callClaude).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('a vegan profile gets a real ❌ on honey — the exact verdict a scan of "Honey" alone would produce', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'honey' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });

    await handleRebuildFood('919999999999', 'is honey vegan?', user, intent, env, context);

    const [, msg] = sendMessage.mock.calls[0];
    expect(msg).toMatch(/❌/);
    expect(msg).toContain('Better skip this');
  });

  it('a profile with no restriction on the ingredient gets ✅', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'honey' } });
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });

    await handleRebuildFood('919999999999', 'is honey vegetarian?', user, intent, env, context);

    const [, msg] = sendMessage.mock.calls[0];
    expect(msg).toMatch(/✅/);
  });

  it('writes a "why" snapshot marked singleIngredient — build step 12, this path is unconditionally one ingredient', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'honey' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });

    await handleRebuildFood('919999999999', 'is honey vegan?', user, intent, env, context);

    expect(writeWhySnapshot).toHaveBeenCalled();
    const snapshot = writeWhySnapshot.mock.calls[0][3];
    expect(snapshot.singleIngredient).toBe(true);
    expect(snapshot.taggedIngredients).toEqual([
      { name: 'honey', tag: 'honey', confidence: 1, source: 'dictionary' },
    ]);
  });

  it('updates conversation history in the background via ctx.waitUntil, not blocking the reply', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'honey' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });

    await handleRebuildFood('919999999999', 'is honey vegan?', user, intent, env, context);

    expect(context.ctx._pending.length).toBeGreaterThan(0);
    await context.ctx.flush();
    expect(updateUser).toHaveBeenCalledTimes(1);
    expect(updateUser.mock.calls[0][0]).toBe('919999999999');
  });

  it('does NOT take the fast path for a multi-word or ambiguous phrase — falls through to Claude', async () => {
    const env = makeEnv();
    const context = makeContext();
    // "onion the same as garlic" — classify.js wouldn't actually extract
    // this as food_text in real routing, but the fast path's OWN guard
    // (findTagByExactAlias, not the containment findTagByAlias) is what's
    // under test: a phrase that isn't an EXACT tag/alias must not match.
    const intent = makeIntent({ params: { food_text: 'onion and garlic' } });
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    callClaude.mockResolvedValue('A generic answer.');

    await handleRebuildFood('919999999999', 'is onion and garlic ok?', user, intent, env, context);

    expect(callClaude).toHaveBeenCalled();
  });

  it('does NOT take the fast path when the question is long, even if it names a known ingredient', async () => {
    const env = makeEnv();
    const context = makeContext();
    const longQuestion = 'I was wondering, does honey count as something I should avoid given my current dietary restrictions and preferences?';
    const intent = makeIntent({ params: { food_text: 'honey' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    callClaude.mockResolvedValue('A generic answer.');

    await handleRebuildFood('919999999999', longQuestion, user, intent, env, context);

    expect(callClaude).toHaveBeenCalled();
  });

  it('does NOT take the fast path for an unknown ingredient — falls through to Claude', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'zzz_not_a_real_ingredient' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    callClaude.mockResolvedValue('A generic answer.');

    await handleRebuildFood('919999999999', 'is zzz_not_a_real_ingredient vegan?', user, intent, env, context);

    expect(callClaude).toHaveBeenCalled();
  });

  // W3 (2026-08-24, docs/SPEC_UX_REMEDIATION_2026-08-24.md) — worker.js now
  // skips the capabilities menu when a brand-new user's first message is a
  // real question, not a bare greeting. This fast path has its own
  // sendMessage call and bypasses the main pipeline's newUserIntro entirely,
  // so it needed its own copy of the same gate — without it, a new user
  // whose first-ever message happened to hit this exact shortcut ("is honey
  // vegan?") would get neither the menu nor any introduction at all.
  it('a NEW user hitting this fast path still gets introduced — the menu they skipped is not simply gone', async () => {
    const env = makeEnv();
    const context = makeContext({ isNewUser: true });
    const intent = makeIntent({ params: { food_text: 'honey' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });

    await handleRebuildFood('919999999999', 'is honey vegan?', user, intent, env, context);

    const [, msg] = sendMessage.mock.calls[0];
    expect(msg).toMatch(/^Hi, I'm Samta/);
    expect(msg).toContain('❌'); // the intro rides the real verdict, not a separate message
  });

  it('a RETURNING user (isNewUser false, the default) gets no intro on this fast path', async () => {
    const env = makeEnv();
    const context = makeContext(); // isNewUser: false
    const intent = makeIntent({ params: { food_text: 'honey' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });

    await handleRebuildFood('919999999999', 'is honey vegan?', user, intent, env, context);

    const [, msg] = sendMessage.mock.calls[0];
    expect(msg).not.toMatch(/I'm Samta/);
  });
});

describe('handleRebuildFood — text path, Claude prose + INGREDIENTS_JSON tagging', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  // Build step 14 (2026-08-16) changed WHICH code path renders this: gelatin
  // resolves to a real dictionary tag, so this now reaches the code-computed
  // engine (same as an image scan), not the prose-stripping path the test
  // name originally described. The assertions still hold and still matter
  // either way — the user must never see the raw tagging JSON, whichever
  // mechanism produced the reply — so this is left in place, retitled.
  it('never leaks the raw INGREDIENTS_JSON block to the user, whichever path renders the reply', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'a random snack' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    callClaude.mockResolvedValue(
      '❌ Better skip this — has gelatin.\n\nINGREDIENTS_JSON: [{"name":"gelatin","tag":"gelatin","confidence":0.9}]'
    );

    await handleRebuildFood('919999999999', 'can I eat this random snack with gelatin?', user, intent, env, context);

    const [, msg] = sendButtons.mock.calls[0] || sendMessage.mock.calls[0];
    expect(msg).toContain('Better skip this');
    expect(msg).not.toContain('INGREDIENTS_JSON');
    expect(msg).not.toContain('"tag"');
  });

  // Build step 14: a typed ingredient question that DOES get tagged now
  // takes the same code-computed engine an image scan does — the prose
  // format was always documented (prompts.js USE_CASE_LABEL_SCAN) as the
  // fallback for when tagging comes back EMPTY, not for every text message.
  // This replaces the old (now-incorrect) assumption that text never writes
  // a "why" snapshot at all.
  it('a text question with real ingredient tags gets the code-computed engine — writes a "why" snapshot, same as an image scan', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'a random snack' } });
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    callClaude.mockResolvedValue(
      'Some prose.\n\nINGREDIENTS_JSON: [{"name":"Gelatin","tag":null,"confidence":0.5},{"name":"Sugar"}]'
    );

    await handleRebuildFood('919999999999', 'what is in this?', user, intent, env, context);

    const snapshot = writeWhySnapshot.mock.calls[0][3];
    expect(snapshot.taggedIngredients.some((t) => t.tag === 'gelatin')).toBe(true);
    const [, msg] = sendButtons.mock.calls[0] || sendMessage.mock.calls[0];
    expect(msg).not.toContain('INGREDIENTS_JSON');

    // input_kind: migrations/006_scan_history.sql's own column comment
    // already documented 'text_question' as the fourth value; this is the
    // first code path to actually write it.
    expect(logScanHistory).toHaveBeenCalled();
    expect(logScanHistory.mock.calls[0][3].input_kind).toBe('text_question');

    // History records what the user actually typed, not the photo-only
    // "[sent a photo...]" placeholder that would misdescribe this turn.
    await context.ctx.flush();
    const historyCall = updateUser.mock.calls.find((c) => c[1]?.history_1_q != null);
    expect(historyCall).toBeDefined();
    expect(historyCall[1].history_1_q).toBe('what is in this?');
  });

  it('a malformed INGREDIENTS_JSON block with no resolvable product gets the label-ask, never raw prose, and writes no "why" snapshot', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'a random snack' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    callClaude.mockResolvedValue('Some prose about the snack.\n\nINGREDIENTS_JSON: {not valid json[');

    await expect(
      handleRebuildFood('919999999999', 'what is in this?', user, intent, env, context)
    ).resolves.toBe(true);

    const [, msg] = sendMessage.mock.calls[0];
    // Step 14 (2026-08-19): Claude's unparseable prose is discarded — no
    // label, no product, no tags → the honest label-ask, never a guess.
    expect(msg).not.toContain('Some prose about the snack.');
    expect(msg).toMatch(/photo of the \*ingredients list\*/);
    expect(writeWhySnapshot).not.toHaveBeenCalled();
  });

  it('a Claude API failure sends the plain apology, writes no "why" snapshot, no history update', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'a random snack' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    callClaude.mockResolvedValue(null);

    await handleRebuildFood('919999999999', 'what is in this?', user, intent, env, context);

    const [, msg] = sendMessage.mock.calls[0];
    expect(msg).toMatch(/could not process|try again/i);
    expect(writeWhySnapshot).not.toHaveBeenCalled();
    await context.ctx.flush();
    expect(updateUser).not.toHaveBeenCalled();
  });
});

describe('handleRebuildFood — labeled ingredient-list paste, TEXT only, no Claude call (build step 15)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('a message starting with "Ingredients:" is tagged and evaluated purely in code — zero Claude calls', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegan'] });

    const result = await handleRebuildFood(
      '919999999999',
      'Ingredients: Wheat Flour, Sugar, Gelatin, Salt',
      user, intent, env, context
    );

    expect(result).toBe(true);
    expect(callClaude).not.toHaveBeenCalled();
    expect(extractIngredientsFromLookup).not.toHaveBeenCalled();
    expect(lookupIngredientsByName).not.toHaveBeenCalled();
    const verdictCall = sendButtons.mock.calls.at(-1) || sendMessage.mock.calls.at(-1);
    expect(verdictCall[1]).toMatch(/❌/);
    const snapshot = writeWhySnapshot.mock.calls[0][3];
    expect(snapshot.taggedIngredients.some((i) => i.tag === 'gelatin')).toBe(true);
    expect(logScanHistory).toHaveBeenCalled();
    expect(logScanHistory.mock.calls[0][3].input_kind).toBe('text_question');
  });

  it('position/bucket reach the "why" snapshot — the real wiring panel-facts.js position-aware facts depend on', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegan'] });

    await handleRebuildFood(
      '919999999999',
      'Ingredients: Wheat Flour, Sugar, Gelatin, Salt',
      user, intent, env, context
    );

    const snapshot = writeWhySnapshot.mock.calls[0][3];
    const wheat = snapshot.taggedIngredients.find((i) => i.tag === 'wheat');
    expect(wheat.position).toBe(1);
    expect(wheat.bucket).toBe('PRIMARY');
  });

  it('a clean list with nothing flagged renders a real ✅, not "nothing to check"', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });

    await handleRebuildFood(
      '919999999999',
      'Ingredients: Rice, Water, Salt',
      user, intent, env, context
    );

    const [, msg] = sendMessage.mock.calls.at(-1);
    expect(msg).toMatch(/✅/);
  });

  it('an ordinary sentence with commas but no "Ingredients:" label never triggers the splitter — falls to the lookup, then the label-ask', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'a random snack' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    // Explicit nulls: clearAllMocks does NOT reset implementations set by
    // earlier tests in this file, and a leaked hit would change the path.
    lookupIngredientsByName.mockResolvedValue(null);
    lookupUsdaByName.mockResolvedValue(null);
    findBrandOnlyCandidates.mockResolvedValue(null);
    callClaude.mockResolvedValue('✅ SAFE — nothing flagged.');

    const result = await handleRebuildFood(
      '919999999999',
      'I had rice, dal, and some pickle for lunch, is that okay?',
      user, intent, env, context
    );

    expect(result).toBe(true);
    expect(callClaude).toHaveBeenCalled();
    const [, msg] = sendMessage.mock.calls.at(-1);
    // Step 14 (2026-08-19): a total miss gets the label-ask, never a
    // training-data "SAFE" guess.
    expect(msg).toMatch(/photo of the \*ingredients list\*/);
    expect(msg).not.toMatch(/SAFE/);
  });

  it('a labeled list that the splitter cannot parse (unusable) gets the label-ask, never a dead end', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    callClaude.mockResolvedValue('✅ SAFE — nothing flagged.');

    const result = await handleRebuildFood('919999999999', 'Ingredients:', user, intent, env, context);

    expect(result).toBe(true);
    expect(callClaude).toHaveBeenCalled();
    const [, msg] = sendMessage.mock.calls.at(-1);
    expect(msg).toMatch(/photo of the \*ingredients list\*/);
  });
});

describe('handleRebuildFood — known-PRODUCT fast path, TEXT only ("can I eat Oreo?")', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('a bare product-name question resolved via OFF renders a real code-computed verdict — no prose call', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'oreo' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    lookupIngredientsByName.mockResolvedValue({
      productName: 'Oreo Original', brands: 'Oreo',
      ingredientsText: 'Wheat Flour, Sugar, Palm Oil, Cocoa, Gelatin',
      nutriments: {}, isLiquid: false, isConcentrate: false,
      additivesTags: null, allergensTags: null,
    });
    extractIngredientsFromLookup.mockResolvedValue({
      productName: null,
      ingredients: [
        { name: 'Wheat Flour', tag: 'wheat', confidence: 0.9 },
        { name: 'Sugar', tag: null, confidence: null },
        { name: 'Palm Oil', tag: 'palm_oil', confidence: 0.9 },
        { name: 'Cocoa', tag: null, confidence: null },
        { name: 'Gelatin', tag: 'gelatin', confidence: 0.95 },
      ],
    });

    const result = await handleRebuildFood('919999999999', 'can I eat oreo?', user, intent, env, context);

    expect(result).toBe(true);
    expect(callClaude).not.toHaveBeenCalled();
    const verdictCall = sendButtons.mock.calls.at(-1) || sendMessage.mock.calls.at(-1);
    expect(verdictCall[1]).toMatch(/❌/);
    const snapshot = writeWhySnapshot.mock.calls[0][3];
    expect(snapshot.taggedIngredients.some((i) => i.tag === 'gelatin')).toBe(true);
    expect(logScanHistory).toHaveBeenCalled();
    expect(logScanHistory.mock.calls[0][3].input_kind).toBe('text_question');
  });

  it('falls back to USDA when OFF has no match', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'oreo' } });
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    lookupIngredientsByName.mockResolvedValue(null);
    lookupUsdaByName.mockResolvedValue({
      productName: 'Oreo Cookies', brand: 'Mondelez',
      ingredientsText: 'Wheat Flour, Sugar, Vegetable Oil',
      nutriments: {}, isLiquid: false,
    });
    extractIngredientsFromLookup.mockResolvedValue({
      productName: null,
      ingredients: [
        { name: 'Wheat Flour', tag: 'wheat', confidence: 0.9 },
        { name: 'Sugar', tag: null, confidence: null },
        { name: 'Vegetable Oil', tag: null, confidence: null },
      ],
    });

    const result = await handleRebuildFood('919999999999', 'is oreo safe for me', user, intent, env, context);

    expect(result).toBe(true);
    expect(callClaude).not.toHaveBeenCalled();
    const verdictCall = sendButtons.mock.calls.at(-1) || sendMessage.mock.calls.at(-1);
    expect(verdictCall[1]).toMatch(/❌|✅|❓/);
  });

  it('no OFF/USDA match and no tags gets the label-ask, never a training-data prose guess', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'some obscure snack' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    lookupIngredientsByName.mockResolvedValue(null);
    lookupUsdaByName.mockResolvedValue(null);
    callClaude.mockResolvedValue('✅ SAFE — nothing flagged.');

    const result = await handleRebuildFood('919999999999', 'can I eat this obscure snack?', user, intent, env, context);

    expect(result).toBe(true);
    expect(lookupIngredientsByName).toHaveBeenCalled();
    expect(callClaude).toHaveBeenCalled();
    const [, msg] = sendMessage.mock.calls.at(-1);
    // Step 14 (2026-08-19): the legacy prose fallback is gone; a total miss
    // asks for the real label instead of echoing Claude's training data.
    expect(msg).toMatch(/photo of the \*ingredients list\*/);
    expect(msg).not.toMatch(/SAFE/);
  });

  it('a bare-brand-name miss with real distinct candidates offers a picker instead of falling to Claude prose — never guesses', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'oreo' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    lookupIngredientsByName.mockResolvedValue(null);
    lookupUsdaByName.mockResolvedValue(null);
    findBrandOnlyCandidates.mockResolvedValue(['OREO ORIGINAL', 'Oreo Chocolate', 'Oreo Double Creme']);

    const result = await handleRebuildFood('919999999999', 'can I eat oreo?', user, intent, env, context);

    expect(result).toBe(true);
    expect(callClaude).not.toHaveBeenCalled();
    expect(sendList).toHaveBeenCalledTimes(1);
    const [, body, , rows] = sendList.mock.calls[0];
    expect(body).toMatch(/which one/i);
    // Row ids ARE the product names, never numbers (CLAUDE.md's list-picker rule).
    expect(rows.map((r) => r.id)).toEqual(['OREO ORIGINAL', 'Oreo Chocolate', 'Oreo Double Creme']);
    await context.ctx.flush();
    expect(updateUser).toHaveBeenCalledWith(
      '919999999999',
      expect.objectContaining({ pending_action: expect.stringContaining('product_pick') }),
      env
    );
  });

  it('a bare-brand-name miss with NO real disambiguation (findBrandOnlyCandidates declines) gets the label-ask, never a prose guess', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'someobscurebrand' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    lookupIngredientsByName.mockResolvedValue(null);
    lookupUsdaByName.mockResolvedValue(null);
    findBrandOnlyCandidates.mockResolvedValue(null);
    callClaude.mockResolvedValue('✅ SAFE — nothing flagged.');

    const result = await handleRebuildFood('919999999999', 'can I eat someobscurebrand?', user, intent, env, context);

    expect(result).toBe(true);
    expect(sendList).not.toHaveBeenCalled();
    expect(callClaude).toHaveBeenCalled();
    const [, msg] = sendMessage.mock.calls.at(-1);
    expect(msg).toMatch(/photo of the \*ingredients list\*/);
  });

  it('a long, multi-clause message skips the pre-Claude gate but still gets ONE post-tagging lookup before the label-ask', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'oreo' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    callClaude.mockResolvedValue('✅ SAFE — nothing flagged.');

    const longText = 'can I eat oreo, and also is it okay during my fast, and does it have dairy in it too?';
    expect(longText.length).toBeGreaterThan(80);

    await handleRebuildFood('919999999999', longText, user, intent, env, context);

    // Step 14 (2026-08-19): the widened pre-Claude gate (≤80 chars, ≤2 '?')
    // still skips this one, but the post-tagging retry now runs once on its
    // food_text — a long sentence can still name a real product.
    expect(lookupIngredientsByName).toHaveBeenCalledTimes(1);
    expect(callClaude).toHaveBeenCalled();
    const [, msg] = sendMessage.mock.calls.at(-1);
    expect(msg).toMatch(/photo of the \*ingredients list\*/);
  });

  it('the extraction model vetoing (says nothing found) still renders from the local split — same guard as branch B', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'oreo' } });
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    lookupIngredientsByName.mockResolvedValue({
      productName: 'Oreo Original', brands: 'Oreo',
      ingredientsText: 'Wheat Flour, Sugar, Gelatin',
      nutriments: {}, isLiquid: false, isConcentrate: false,
      additivesTags: null, allergensTags: null,
    });
    extractIngredientsFromLookup.mockResolvedValue({ productName: null, ingredients: [] });

    const result = await handleRebuildFood('919999999999', 'can I eat oreo?', user, intent, env, context);

    expect(result).toBe(true);
    const verdictCall = sendButtons.mock.calls.at(-1) || sendMessage.mock.calls.at(-1);
    expect(verdictCall[1]).toMatch(/❌|✅|❓/);
  });

  // Step 14 remaining scope (2026-08-19): a tagging-empty text question gets
  // ONE post-tagging lookup attempt, then the label-ask — never a training-
  // data prose guess.
  it('a long message that resolves post-tagging renders a real verdict, not the label-ask', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'oreo' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    callClaude.mockResolvedValue('Some prose, no INGREDIENTS_JSON block.');
    lookupIngredientsByName.mockResolvedValue({
      productName: 'Oreo Original', brands: 'Oreo',
      ingredientsText: 'Wheat Flour, Sugar, Palm Oil, Cocoa, Gelatin',
      nutriments: {}, isLiquid: false, isConcentrate: false,
      additivesTags: null, allergensTags: null,
    });
    extractIngredientsFromLookup.mockResolvedValue({
      productName: null,
      ingredients: [
        { name: 'Wheat Flour', tag: 'wheat', confidence: 0.9 },
        { name: 'Sugar', tag: null, confidence: null },
        { name: 'Gelatin', tag: 'gelatin', confidence: 0.95 },
      ],
    });

    const longText = 'can I eat oreo, and also is it okay during my fast, and does it have dairy in it too?';
    const result = await handleRebuildFood('919999999999', longText, user, intent, env, context);

    expect(result).toBe(true);
    expect(callClaude).toHaveBeenCalledTimes(1);
    const verdictCall = sendButtons.mock.calls.at(-1) || sendMessage.mock.calls.at(-1);
    expect(verdictCall[1]).toMatch(/❌/);
    expect(verdictCall[1]).not.toMatch(/photo of the \*ingredients list\*/);
  });

  it('a genuinely unanswerable text question gets the label-ask — never a guessed verdict', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'pizza' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    // Explicit nulls — clearAllMocks does NOT reset implementations set by
    // earlier tests (a leaked Oreo hit would render a verdict instead).
    lookupIngredientsByName.mockResolvedValue(null);
    lookupUsdaByName.mockResolvedValue(null);
    findBrandOnlyCandidates.mockResolvedValue(null);
    callClaude.mockResolvedValue('Pizza is usually fine but check for cheese...');

    await handleRebuildFood('919999999999', 'can I eat pizza?', user, intent, env, context);

    const [, msg] = sendMessage.mock.calls.at(-1);
    expect(msg).toMatch(/photo of the \*ingredients list\*/);
    expect(msg).not.toMatch(/Pizza is usually fine/);
  });

  it('the label-ask never arms a food_followup pending', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'pizza' } });
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    lookupIngredientsByName.mockResolvedValue(null);
    lookupUsdaByName.mockResolvedValue(null);
    findBrandOnlyCandidates.mockResolvedValue(null);
    callClaude.mockResolvedValue('Some prose with no ingredients block.');

    await handleRebuildFood('919999999999', 'can I eat pizza?', user, intent, env, context);

    expect(updateUser.mock.calls.some((c) => c[1]?.pending_action?.includes('food_followup'))).toBe(false);
  });

  // Step 11's deliberately-unresolved edge case, resolved 2026-08-19: a ✅
  // whose Btw slot was won by a GREEN fact can hide a real RED nutrient
  // concern (salt) elsewhere in the panel. The swap suggestion is built for
  // it (pickSwapNutrient finds it); the button must now appear.
  it('a ✅ with a GREEN Btw line but a hidden RED salt concern still shows the swap button', async () => {
    const env = makeEnv();
    const context = makeContext();
    const intent = makeIntent({ params: { food_text: 'test crackers' } });
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    lookupIngredientsByName.mockResolvedValue({
      productName: 'Test Crackers', brands: 'X',
      ingredientsText: 'Maize Flour, Sugar, Vegetable Oil, Salt',
      // Low sugar + low satfat (GREEN facts for the ✅ Btw slot) AND high
      // sodium (a RED SALT-HIGH fact pickSwapNutrient finds independently).
      nutriments: {
        sodium_100g: 1.2, sugars_100g: 5, fiber_100g: 8,
        fat_100g: 5, 'saturated-fat_100g': 2,
      },
      isLiquid: false, isConcentrate: false,
      additivesTags: null, allergensTags: null, categoriesTags: null,
    });
    extractIngredientsFromLookup.mockResolvedValue({
      productName: null,
      ingredients: [
        { name: 'Maize Flour', tag: null, confidence: null },
        { name: 'Sugar', tag: null, confidence: null },
        { name: 'Vegetable Oil', tag: null, confidence: null },
        { name: 'Salt', tag: null, confidence: null },
      ],
    });

    const result = await handleRebuildFood('919999999999', 'can I eat these crackers?', user, intent, env, context);

    expect(result).toBe(true);
    const verdictSend = sendButtons.mock.calls.at(-1) || sendMessage.mock.calls.at(-1);
    // Safe for a vegetarian — ✅, not ❌/❓.
    expect(verdictSend[1]).toMatch(/✅/);
    expect(verdictSend[1]).not.toMatch(/❌|❓/);
    // The hidden salt concern earns the swap button even though the Btw slot
    // was won by a GREEN fact (the edge case this widening exists for).
    const buttons = sendButtons.mock.calls.at(-1)?.[2] || [];
    expect(buttons.some((b) => b.id === 'swap')).toBe(true);
  });
});

describe('handleRebuildFood — coverage.insufficient second-photo combine (build step, 2026-08-16)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  function makeImageContext(overrides = {}) {
    return makeContext({
      messageType: 'image',
      imagePromise: Promise.resolve({ base64: 'AAAA', mimeType: 'image/jpeg' }),
      ...overrides,
    });
  }

  function legibleScan(overrides = {}) {
    return {
      kind: 'ingredient_panel', ingredientsLegible: true,
      ingredients: [{ name: 'Sugar', tag: null, confidence: null }],
      productName: 'Test Snack', variant: null, brand: null, barcode: null,
      containsStatementText: null, panelIncomplete: false,
      dishName: null, typicalConcerns: [], notes: null, empty: false,
      ...overrides,
    };
  }

  it('a photo replying to the coverage.insufficient ask combines with the pending first photo', async () => {
    const env = makeEnv();
    readPendingPhoto.mockResolvedValue({ base64: 'FIRSTPHOTO', mimeType: 'image/png' });
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    identifyImage.mockResolvedValue(legibleScan());

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    expect(identifyImage).toHaveBeenCalledTimes(1);
    const call = identifyImage.mock.calls[0][0];
    // The PENDING (first) photo is primary; the newly arrived one rides as
    // secondImage — chronological order, matching identify.js's own
    // "first-photo-then-second" contract.
    expect(call.base64).toBe('FIRSTPHOTO');
    expect(call.mimeType).toBe('image/png');
    expect(call.secondImage).toEqual({ base64: 'AAAA', mimeType: 'image/jpeg' });

    // The consumed row is deleted.
    expect(deletePendingPhoto).toHaveBeenCalledWith(env, '919999999999');
  });

  // 2026-08-24, phase 2 of docs/SPEC_PHOTO_COMBINE_IDENTITY_CHECK_2026-08-24.md
  // §3 — the deterministic gate for the live bug this spec fixes: a
  // phone-keyed, product-blind combine let an unrelated LATER product merge
  // with a stale held photo from an earlier, different scan.
  describe('§3 — the barcode identity gate', () => {
    it('two DIFFERENT valid barcodes: refuses to combine, drops the stale row, reads only the new photo', async () => {
      const env = makeEnv();
      readPendingPhoto.mockResolvedValue({
        base64: 'FIRSTPHOTO', mimeType: 'image/png',
        productName: 'Jules Destrooper Rice Crackers', barcode: '012345678905',
      });
      decodeBarcodeWithVariants.mockResolvedValue('987654321012'); // the NEW photo's own barcode
      const context = makeImageContext();
      const intent = makeIntent();
      const user = makeUser({ confirmed_profiles: ['vegetarian'] });
      identifyImage.mockResolvedValue(legibleScan());

      await handleRebuildFood('919999999999', '', user, intent, env, context);

      expect(identifyImage).toHaveBeenCalledTimes(1);
      const call = identifyImage.mock.calls[0][0];
      // Reads ONLY the new photo — the held one is disqualified, not combined.
      expect(call.base64).toBe('AAAA');
      expect(call.mimeType).toBe('image/jpeg');
      expect(call.secondImage).toBeNull();
      // The stale row is dropped (§3.6) — not left to be re-checked against
      // a third photo too.
      expect(deletePendingPhoto).toHaveBeenCalledWith(env, '919999999999');
    });

    it('two barcodes that MATCH: combines as normal', async () => {
      const env = makeEnv();
      readPendingPhoto.mockResolvedValue({
        base64: 'FIRSTPHOTO', mimeType: 'image/png',
        productName: 'Test Snack', barcode: '012345678905',
      });
      decodeBarcodeWithVariants.mockResolvedValue('012345678905'); // same barcode
      const context = makeImageContext();
      const intent = makeIntent();
      const user = makeUser({ confirmed_profiles: ['vegetarian'] });
      identifyImage.mockResolvedValue(legibleScan());

      await handleRebuildFood('919999999999', '', user, intent, env, context);

      const call = identifyImage.mock.calls[0][0];
      expect(call.base64).toBe('FIRSTPHOTO');
      expect(call.secondImage).toEqual({ base64: 'AAAA', mimeType: 'image/jpeg' });
    });

    it('held row has no barcode on file: combines as normal — §3.5, inconclusive defaults to combine', async () => {
      const env = makeEnv();
      readPendingPhoto.mockResolvedValue({
        base64: 'FIRSTPHOTO', mimeType: 'image/png', productName: 'Test Snack', barcode: null,
      });
      const context = makeImageContext();
      const intent = makeIntent();
      const user = makeUser({ confirmed_profiles: ['vegetarian'] });
      identifyImage.mockResolvedValue(legibleScan());

      await handleRebuildFood('919999999999', '', user, intent, env, context);

      // Nothing to compare against, so the new photo's barcode is never
      // even decoded — no reason to pay for it.
      expect(decodeBarcodeWithVariants).not.toHaveBeenCalled();
      const call = identifyImage.mock.calls[0][0];
      expect(call.secondImage).toEqual({ base64: 'AAAA', mimeType: 'image/jpeg' });
    });

    it('held row has a barcode but the new photo\'s cannot be decoded: combines as normal — inconclusive, not a refusal', async () => {
      const env = makeEnv();
      readPendingPhoto.mockResolvedValue({
        base64: 'FIRSTPHOTO', mimeType: 'image/png', productName: 'Test Snack', barcode: '012345678905',
      });
      decodeBarcodeWithVariants.mockResolvedValue(null); // new photo: no barcode found
      const context = makeImageContext();
      const intent = makeIntent();
      const user = makeUser({ confirmed_profiles: ['vegetarian'] });
      identifyImage.mockResolvedValue(legibleScan());

      await handleRebuildFood('919999999999', '', user, intent, env, context);

      const call = identifyImage.mock.calls[0][0];
      expect(call.secondImage).toEqual({ base64: 'AAAA', mimeType: 'image/jpeg' });
    });
  });

  // The marker gate is GONE (2026-08-18): "is there a photo worth combining"
  // is answered directly by the row existing, not by what the bot last said.
  // A live pending photo combines even when history carries an unrelated
  // previous reply.
  it('a live pending photo combines even without the coverage-ask marker in history', async () => {
    const env = makeEnv();
    readPendingPhoto.mockResolvedValue({ base64: 'FIRSTPHOTO', mimeType: 'image/png' });
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'], history_1_a: 'Some unrelated previous reply' });
    identifyImage.mockResolvedValue(legibleScan());

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    const call = identifyImage.mock.calls[0][0];
    expect(call.base64).toBe('FIRSTPHOTO');
    expect(call.secondImage).toEqual({ base64: 'AAAA', mimeType: 'image/jpeg' });
  });

  it('no pending row (expired, or never written) — degrades to an ordinary scan, no crash', async () => {
    const env = makeEnv();
    readPendingPhoto.mockResolvedValue(null); // nothing to combine
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    identifyImage.mockResolvedValue(legibleScan());

    await expect(
      handleRebuildFood('919999999999', '', user, intent, env, context)
    ).resolves.toBe(true);

    const call = identifyImage.mock.calls[0][0];
    expect(call.base64).toBe('AAAA');
    expect(call.secondImage).toBeNull();
  });

  it('still incomplete after this scan — re-arms the pending row with the NEWEST photo, not the old one', async () => {
    const env = makeEnv();
    readPendingPhoto.mockResolvedValue(null); // fresh scan, nothing to combine
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    identifyImage.mockResolvedValue(legibleScan({ panelIncomplete: true }));

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    expect(writePendingPhoto).toHaveBeenCalledWith(env, '919999999999', { base64: 'AAAA', mimeType: 'image/jpeg', productName: 'Test Snack', barcode: null });
  });

  it('coverage now complete after combining — does NOT re-arm the pending row', async () => {
    const env = makeEnv();
    readPendingPhoto.mockResolvedValue({ base64: 'FIRSTPHOTO', mimeType: 'image/png' });
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    identifyImage.mockResolvedValue(legibleScan({ panelIncomplete: false }));

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    // Consumed but not re-armed — the combine finished the job.
    expect(deletePendingPhoto).toHaveBeenCalledWith(env, '919999999999');
    expect(writePendingPhoto).not.toHaveBeenCalled();
  });

  // Bounded to two photos, never three+: the old row is consumed and ONE
  // replacement is written with ONLY the newest bytes. A third photo can
  // never find more than a single pending row to combine with.
  it('still incomplete after combining — consumes the old row and re-arms with the NEWEST photo only', async () => {
    const env = makeEnv();
    readPendingPhoto.mockResolvedValue({ base64: 'FIRSTPHOTO', mimeType: 'image/png' });
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    identifyImage.mockResolvedValue(legibleScan({ panelIncomplete: true }));

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    expect(deletePendingPhoto).toHaveBeenCalledWith(env, '919999999999');
    expect(writePendingPhoto).toHaveBeenCalledWith(env, '919999999999', { base64: 'AAAA', mimeType: 'image/jpeg', productName: 'Test Snack', barcode: null });
  });
});

describe('handleRebuildFood — image branch A (legible label, code-computed verdict)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  function makeImageContext(overrides = {}) {
    return makeContext({
      messageType: 'image',
      imagePromise: Promise.resolve({ base64: 'AAAA', mimeType: 'image/jpeg' }),
      ...overrides,
    });
  }

  function legibleScan(overrides = {}) {
    return {
      kind: 'ingredient_panel',
      ingredientsLegible: true,
      ingredients: [{ name: 'Sugar', tag: null, confidence: null }],
      productName: 'Test Snack',
      variant: null,
      brand: null,
      barcode: null,
      containsStatementText: null,
      panelIncomplete: false,
      dishName: null,
      typicalConcerns: [],
      notes: null,
      empty: false,
      ...overrides,
    };
  }

  it('a legible label renders a real code-computed verdict — no Claude prose call at all', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    identifyImage.mockResolvedValue(legibleScan({
      ingredients: [{ name: 'Honey', tag: 'honey', confidence: 0.9 }],
    }));

    const result = await handleRebuildFood('919999999999', '', user, intent, env, context);

    expect(result).toBe(true);
    expect(callClaude).not.toHaveBeenCalled();
    const [, msg] = sendButtons.mock.calls.at(-1) || sendMessage.mock.calls.at(-1);
    expect(msg).toMatch(/❌/);
    expect(msg).toContain('Test Snack');
  });

  it('the CONTAINS line transcribed off the photo (build step 8a vision follow-up) reaches the verdict', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: [], restricted_ingredients: ['milk_solids'] });
    identifyImage.mockResolvedValue(legibleScan({
      ingredients: [{ name: 'Sugar', tag: null }, { name: 'Salt', tag: null }],
      containsStatementText: 'Contains: Milk',
    }));

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    const snapshot = writeWhySnapshot.mock.calls[0][3];
    expect(snapshot.taggedIngredients.some((i) => i.tag === 'milk_solids')).toBe(true);
  });

  it('panel_possibly_incomplete downgrades a would-be ✅ to ❓ — coverage.insufficient, build step 2026-08-16', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    // Sugar alone violates nothing — this would render ✅ if the panel were
    // known-complete. panelIncomplete:true means it might not be the whole
    // list, so "nothing found" here can't become "nothing is there".
    identifyImage.mockResolvedValue(legibleScan({ panelIncomplete: true }));

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    const [, msg] = sendButtons.mock.calls.at(-1) || sendMessage.mock.calls.at(-1);
    expect(msg).toMatch(/Your call/);
    expect(msg).not.toMatch(/✅/);
    expect(msg).toMatch(/couldn't read the whole label/i);
    expect(msg).toMatch(/barcode/i);
  });

  it('panel_possibly_incomplete does NOT soften a real violation found in the partial read', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    identifyImage.mockResolvedValue(legibleScan({
      panelIncomplete: true,
      ingredients: [{ name: 'Gelatin', tag: 'gelatin', confidence: 0.95 }],
    }));

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    const verdictCall = sendButtons.mock.calls.at(-1) || sendMessage.mock.calls.at(-1);
    expect(verdictCall[1]).toMatch(/❌/);
  });

  // Live bug (2026-08-19): a ❌ verdict with no swap suggestion available (no
  // nutrition claim, no palm-oil footnote — nothing for swap-suggestions.js's
  // pickReason to key off) used to fall all the way through to a PLAIN
  // sendMessage, silently dropping "Explain more" along with it — because the
  // old gate only sent buttons when the row carried more than just Explain
  // more. A rejected product must always carry a way to ask why; only a
  // genuinely clean ✅ pass gets to skip the interactive row.
  it('a ❌ with no swap to offer still sends Explain more — it must never depend on the swap button also qualifying', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    identifyImage.mockResolvedValue(legibleScan({
      ingredients: [{ name: 'Honey', tag: 'honey', confidence: 0.9 }],
    }));

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    const [, msg, buttons] = sendButtons.mock.calls.at(-1);
    expect(msg).toMatch(/❌/);
    expect(buttons).toHaveLength(1);
    expect(buttons[0].title).toBe('Explain more');
  });

  // Live bug (2026-08-19): writeWhySnapshot's return value used to be
  // discarded, so a failed write still left the button pointing at a
  // scan_id no row was ever written for — tapping it would find nothing.
  // why-snapshot.js's own header documents the intended contract: a failed
  // write means "no button available this turn", falling back to the bare
  // phone-scoped 'why' id — this proves that fallback is actually reached.
  it('falls back to the bare "why" id when the snapshot write fails, instead of pointing at nothing', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    identifyImage.mockResolvedValue(legibleScan({
      ingredients: [{ name: 'Honey', tag: 'honey', confidence: 0.9 }],
    }));
    writeWhySnapshot.mockResolvedValueOnce(null);

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    const [, , buttons] = sendButtons.mock.calls.at(-1);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toEqual({ id: 'why', title: 'Explain more' });
  });

  // Live bug (2026-08-19): a folded category_pick ask ("I've flagged peanut
  // a couple of times — want me to always call that out for you?" / "Peanut
  // allergy" / "None") sent with NO Explain more at all — verdictButtons()
  // returns [] whenever an ask rides the message (the whole row belongs to
  // the ask), and only variance_pick ever re-added it. category_pick and
  // rule_add_offer both always carry exactly 2 buttons, same free 3rd slot
  // variance_pick already uses — extended here, but deliberately NOT to
  // tradition_pick (already fills all 3 slots with real answer choices).
  it('a folded category_pick ask still carries Explain more as its 3rd button', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    identifyImage.mockResolvedValue(legibleScan({
      ingredients: [{ name: 'Peanut', tag: 'peanut', confidence: 0.95 }],
    }));

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    const [, , buttons] = sendButtons.mock.calls.at(-1);
    expect(buttons.map((b) => b.title)).toContain('Explain more');
    expect(buttons.length).toBeLessThanOrEqual(3);
  });

  // Same live fix, the OTHER shape (2026-08-19): a 3+-row category ask
  // (dairy_free) used to go straight out as a WhatsApp list with no button
  // at all — now it's the "Yes, let's pick?" opener, which DOES carry
  // buttons, so it should reach this same append-Explain path end to end.
  it('a 3+-row category ask (dairy_free) opener carries Explain more too', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    identifyImage.mockResolvedValue(legibleScan({
      ingredients: [{ name: 'Milk powder', tag: 'milk_solids', confidence: 0.95 }],
    }));

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    const [, , buttons] = sendButtons.mock.calls.at(-1);
    expect(buttons.map((b) => b.title)).toContain("Yes, let's pick");
    expect(buttons.map((b) => b.title)).toContain('Explain more');
    expect(buttons.length).toBeLessThanOrEqual(3);
  });

  it('an illegible panel falls through to branch B (product lookup), never renders a verdict from a guess', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    identifyImage.mockResolvedValue(legibleScan({
      kind: 'product_front', ingredientsLegible: false, ingredients: [], productName: 'Mystery Snack',
    }));

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    // No OFF/USDA/Brave mock returned anything usable (all mocked to null),
    // so this should degrade to the "couldn't get a reliable list" fallback
    // rather than inventing a verdict — never crash either way.
    expect(sendMessage).toHaveBeenCalled();
    const [, msg] = sendMessage.mock.calls.at(-1);
    expect(msg).not.toMatch(/❌|✅/);
  });

  it('a single-ingredient label photo marks the "why" snapshot singleIngredient (build step 12)', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    identifyImage.mockResolvedValue(legibleScan({
      ingredients: [{ name: 'Ghee', tag: 'ghee_butter_cream', confidence: 0.95 }],
    }));

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    const snapshot = writeWhySnapshot.mock.calls[0][3];
    expect(snapshot.singleIngredient).toBe(true);
    expect(snapshot.taggedIngredients).toHaveLength(1);
  });

  it('a vision API failure sends the guided-retry copy, not a crash', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    identifyImage.mockResolvedValue(null);

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    const [, msg] = sendMessage.mock.calls.at(-1);
    expect(msg).toMatch(/couldn't read|sharper photo/i);
  });
});

// Real, live-confirmed finding (2026-08-16, staging): branch B renders
// through the SAME code-computed engine branch A does — rebuild-food.js's
// own comment at the "Claude call for TEXT messages only" gate says so
// directly ("Both image branches now set response to '' ... neither
// reaches this"). There is no separate "image legacy path" left for
// build step 14 to migrate; branch B was already there. What was actually
// missing was test coverage, not wiring — this fills that gap.
describe('handleRebuildFood — image branch B (illegible label, resolved via lookup)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  function makeImageContext(overrides = {}) {
    return makeContext({
      messageType: 'image',
      imagePromise: Promise.resolve({ base64: 'AAAA', mimeType: 'image/jpeg' }),
      ...overrides,
    });
  }

  const VALID_UPC = '036000291452';

  function illegibleScan(overrides = {}) {
    return {
      kind: 'product_front',
      ingredientsLegible: false,
      ingredients: [],
      productName: null,
      variant: null,
      brand: null,
      barcode: null,
      containsStatementText: null,
      panelIncomplete: false,
      dishName: null,
      typicalConcerns: [],
      notes: null,
      empty: false,
      ...overrides,
    };
  }

  it('a barcode that resolves via OFF renders a real code-computed verdict — same engine as branch A, no prose call', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    identifyImage.mockResolvedValue(illegibleScan({ barcode: VALID_UPC }));
    lookupByUpc.mockResolvedValue({
      productName: 'Test Broth', brands: 'Test Brand',
      ingredientsText: 'Chicken Stock, Salt, Gelatin, Natural Flavor',
      nutriments: { sodium_100g: 0.5 }, isLiquid: true, isConcentrate: false,
      additivesTags: null, allergensTags: null, categoriesTags: null,
    });
    extractIngredientsFromLookup.mockResolvedValue({
      productName: null,
      ingredients: [
        { name: 'Chicken Stock', tag: null, confidence: null },
        { name: 'Salt', tag: null, confidence: null },
        { name: 'Gelatin', tag: 'gelatin', confidence: 0.95 },
        { name: 'Natural Flavor', tag: null, confidence: null },
      ],
    });

    const result = await handleRebuildFood('919999999999', '', user, intent, env, context);

    expect(result).toBe(true);
    expect(callClaude).not.toHaveBeenCalled();
    // A NOT SAFE verdict here carries more than one button (e.g. Explain
    // more + a flag/swap action), which routes through sendButtons instead
    // of sendMessage (rebuild-food.js's sendVerdictWithAsk) — check whichever
    // one actually carried the verdict rather than assuming which.
    const verdictCall = sendButtons.mock.calls.at(-1) || sendMessage.mock.calls.at(-1);
    expect(verdictCall[1]).toMatch(/❌/);
    const snapshot = writeWhySnapshot.mock.calls[0][3];
    expect(snapshot.taggedIngredients.some((i) => i.tag === 'gelatin')).toBe(true);
  });

  it('a structured source the model vetoes (says nothing found) still renders from the local split — a real bug this guards against', async () => {
    // rebuild-food.js's own comment documents a live incident: barcode
    // 0051000121141 (Swanson Chicken Broth) returned a clean split from OFF
    // and was still answered "couldn't get a reliable ingredient list"
    // because the extraction MODEL said ingredients_found: false. The local
    // splitter's own successful parse now overrides that veto.
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    identifyImage.mockResolvedValue(illegibleScan({ barcode: VALID_UPC }));
    lookupByUpc.mockResolvedValue({
      productName: 'Test Broth', brands: 'Test Brand',
      ingredientsText: 'Chicken Stock, Salt, Gelatin',
      nutriments: {}, isLiquid: true, isConcentrate: false,
      additivesTags: null, allergensTags: null, categoriesTags: null,
    });
    extractIngredientsFromLookup.mockResolvedValue({ productName: null, ingredients: [] });

    const result = await handleRebuildFood('919999999999', '', user, intent, env, context);

    expect(result).toBe(true);
    const [, msg] = sendButtons.mock.calls.at(-1) || sendMessage.mock.calls.at(-1);
    expect(msg).toMatch(/❌/);
    expect(msg).not.toMatch(/couldn't get a reliable/i);
  });

  it('nothing resolves anywhere in the lookup chain — sends a guided retry, never a guessed verdict', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegan'] });
    identifyImage.mockResolvedValue(illegibleScan({ kind: 'unclear' }));
    lookupByUpc.mockResolvedValue(null);

    const result = await handleRebuildFood('919999999999', '', user, intent, env, context);

    expect(result).toBe(true);
    expect(callClaude).not.toHaveBeenCalled();
    const [, msg] = sendMessage.mock.calls.at(-1);
    expect(msg).not.toMatch(/❌|✅/);
    expect(writeWhySnapshot).not.toHaveBeenCalled();
  });

  it('a structured source cut off mid-item (fragment_hyphen) downgrades a would-be ✅ to ❓ — coverage.insufficient via splitGate', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    identifyImage.mockResolvedValue(illegibleScan({ barcode: VALID_UPC }));
    lookupByUpc.mockResolvedValue({
      productName: 'Test Snack', brands: 'Test Brand',
      // Trailing hyphen is splitIngredientText's own signature of a
      // source string cut off mid-item (rawLabelReason: fragment_hyphen).
      ingredientsText: 'Sugar, Salt, Mono-',
      nutriments: {}, isLiquid: false, isConcentrate: false,
      additivesTags: null, allergensTags: null, categoriesTags: null,
    });
    extractIngredientsFromLookup.mockResolvedValue({
      productName: null,
      ingredients: [
        { name: 'Sugar', tag: null, confidence: null },
        { name: 'Salt', tag: null, confidence: null },
        { name: 'Mono-', tag: null, confidence: null },
      ],
    });

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    const verdictCall = sendButtons.mock.calls.at(-1) || sendMessage.mock.calls.at(-1);
    expect(verdictCall[1]).toMatch(/Your call/);
    expect(verdictCall[1]).not.toMatch(/✅/);
    expect(verdictCall[1]).toMatch(/couldn't read the whole label/i);
    expect(verdictCall[1]).toMatch(/barcode/i);
  });

  it('coverage.insufficient suppresses the Btw line even when the underlying nutrition data would otherwise qualify — panel half', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    identifyImage.mockResolvedValue(illegibleScan({ barcode: VALID_UPC }));
    lookupByUpc.mockResolvedValue({
      productName: 'Test Snack', brands: 'Test Brand',
      ingredientsText: 'Gelatin, Salt, Mono-', // fragment_hyphen -> coverageInsufficient
      // sodium_serving clears the FDA 460mg bar (build step 13) -- would be
      // Btw-eligible on its own, if coverage were complete.
      nutriments: { sodium_serving: 0.7 },
      isLiquid: false, isConcentrate: false,
      additivesTags: null, allergensTags: null, categoriesTags: null,
    });
    extractIngredientsFromLookup.mockResolvedValue({
      productName: null,
      ingredients: [
        { name: 'Gelatin', tag: 'gelatin', confidence: 0.9 },
        { name: 'Salt', tag: null, confidence: null },
        { name: 'Mono-', tag: null, confidence: null },
      ],
    });

    await handleRebuildFood('919999999999', '', user, intent, env, context);

    // A real violation (gelatin) is found even in the partial read, so this
    // stays a real ❌ -- the verdict half is untouched (finding something
    // in half a list is still proof it's there).
    const verdictCall = sendButtons.mock.calls.at(-1) || sendMessage.mock.calls.at(-1);
    expect(verdictCall[1]).toMatch(/❌/);
    // But the Btw line -- sourced from nutrition data the partial read
    // can't vouch for -- must not ride along.
    expect(verdictCall[1]).not.toMatch(/day's sodium/i);

    const snapshot = writeWhySnapshot.mock.calls[0][3];
    expect(snapshot.coverageInsufficient).toBe(true);
  });


  // ── weakSource (SPEC_WEAK_SOURCE_2026-08-23.md) ─────────────────────────
  // Branch B, every structured lookup (OFF/USDA by barcode and by name)
  // already returns null by default in this file's mocks — these tests only
  // need to arm searchProductIngredients (Brave) to reach lookupSource ===
  // 'brave'.
  it('weakSource, nothing hits any rule: no verdict, an ask, and the photo just received is armed for combine', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    identifyImage.mockResolvedValue(illegibleScan({ productName: 'Wally and Whiz Pink Grapefruit with Apricot' }));
    lookupByUpc.mockResolvedValue(null);
    lookupIngredientsByName.mockResolvedValue(null);
    lookupUsdaByName.mockResolvedValue(null);
    searchProductIngredients.mockResolvedValue('Sugar, Water, Pectin, Citric Acid');
    extractIngredientsFromLookup.mockResolvedValue({
      productName: null,
      ingredients: [
        { name: 'Sugar', tag: null, confidence: null },
        { name: 'Water', tag: null, confidence: null },
        { name: 'Pectin', tag: null, confidence: null },
        { name: 'Citric Acid', tag: null, confidence: null },
      ],
    });

    const result = await handleRebuildFood('919999999999', '', user, intent, env, context);

    expect(result).toBe(true);
    const [, msg] = sendMessage.mock.calls.at(-1);
    // No verdict symbol at all — §2.3 is a plain ask, not a ❓.
    expect(msg).not.toMatch(/❌|❓|✅|Your call/);
    expect(msg).toContain('Wally and Whiz Pink Grapefruit with Apricot');
    expect(msg).toMatch(/no label with the ingredient list/i);
    expect(msg).toMatch(/ingredients list.*barcode/is);
    // §5 — the photo just received is armed so a follow-up combines with it.
    expect(writePendingPhoto).toHaveBeenCalledWith(env, '919999999999', { base64: 'AAAA', mimeType: 'image/jpeg', productName: 'Wally and Whiz Pink Grapefruit with Apricot', barcode: null });
    // §3.3 — never a verdict, never a snapshot to "why"/quantity/compare later.
    expect(writeWhySnapshot).not.toHaveBeenCalled();
    const loggedRow = logScanHistory.mock.calls.at(-1)[3];
    expect(loggedRow.verdict).toBe('unresolved');
    expect(loggedRow.lookup_source).toBe('brave');
  });

  it('weakSource, a real hit: renders the ❌ normally plus the disclosure, no Worth knowing, no riding ask, still arms the combine', async () => {
    const env = makeEnv();
    const context = makeImageContext();
    const intent = makeIntent();
    const user = makeUser({ confirmed_profiles: ['vegetarian'] });
    identifyImage.mockResolvedValue(illegibleScan({ productName: 'Haribo Goldbears' }));
    lookupByUpc.mockResolvedValue(null);
    lookupIngredientsByName.mockResolvedValue(null);
    lookupUsdaByName.mockResolvedValue(null);
    searchProductIngredients.mockResolvedValue('Sugar, Glucose Syrup, Gelatin, Citric Acid');
    extractIngredientsFromLookup.mockResolvedValue({
      productName: null,
      ingredients: [
        { name: 'Sugar', tag: null, confidence: null },
        { name: 'Glucose Syrup', tag: null, confidence: null },
        { name: 'Gelatin', tag: 'gelatin', confidence: 0.95 },
        { name: 'Citric Acid', tag: null, confidence: null },
      ],
    });

    const result = await handleRebuildFood('919999999999', '', user, intent, env, context);

    expect(result).toBe(true);
    const verdictCall = sendButtons.mock.calls.at(-1) || sendMessage.mock.calls.at(-1);
    const msg = verdictCall[1];
    expect(msg).toMatch(/❌/);
    expect(msg).toMatch(/Has Gelatin/);
    expect(msg).toMatch(/I read this off the web, not the label/i);
    // §2.5 — nothing else prints alongside a weak-sourced hit.
    expect(msg).not.toContain('*Worth knowing*');
    expect(msg).not.toMatch(/Want me to flag/i);
    // A snapshot IS written for a real hit (§2.1/§2.2 stay explainable).
    const snapshot = writeWhySnapshot.mock.calls.at(-1)[3];
    expect(snapshot.weakSource).toBe(true);
    expect(snapshot.taggedIngredients.some((i) => i.tag === 'gelatin')).toBe(true);
    // §5 — armed here too, since the disclosure asks for the real label.
    expect(writePendingPhoto).toHaveBeenCalledWith(env, '919999999999', { base64: 'AAAA', mimeType: 'image/jpeg', productName: 'Haribo Goldbears', barcode: null });
  });

});

