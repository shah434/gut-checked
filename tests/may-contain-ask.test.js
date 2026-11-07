// ============================================
// may-contain-ask.test.js — the "may contain" follow-up question
// (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md, issue #121).
//
// A user with a declared allergy chooses whether "may contain X" /
// shared-facility lines are a no (❌, the default) or only a warning (⚠️).
// The setting lives ON each restriction (advisoryTags/advisoryMode), so
// everything that stores or compares `restrictions` carries it — these tests
// pin that, the evaluator's marks, the ⚠️ row, the question and its answer.
// ============================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
vi.mock('../src/rebuild-food.js', () => ({ handleRebuildFood: vi.fn(async () => true) }));

import {
  effectiveRestrictions, isAskableAllergy, dietBlockedTags, readAdvisoryWarn, ADVISORY_WARN_FIELD,
} from '../src/profiles.js';
import {
  advisoryAskCategories, planAdvisory, planRestoreAdvisory, planUnflag, planResetRules,
} from '../src/profile-edit.js';
import { allTriggersForCategory } from '../src/watchlist.js';
import { evaluateVerdict } from '../src/verdict-eval.js';
import { renderVerdict, renderExplainMorePanel, warnOnlyRow } from '../src/verdict.js';
import { profileFingerprint } from '../src/verdict-cache.js';
import { serializePending, readPending } from '../src/pending.js';
import { writeRuleUndo, readRuleUndoEntry } from '../src/rule-undo.js';
import { PROFILE_SELECT_FIELDS } from '../src/database.js';
import {
  resolvePending, sendFollowUpAfterRuleEdit, applyUnflag, applyRuleUndo, resolveDietPickFreeText,
  PROFILE_ASK_NEEDS, REGISTERED_NEEDS,
} from '../src/pending-registry.js';
import { matchAdvisoryReply, buildAdvisoryQuestion, advisoryWarnConfirm } from '../src/advisory-ask.js';

const T = '2026-09-24T10:00:00.000Z';
const ing = (name, tag, source = 'dictionary', confidence = 1) => ({ name, tag, source, confidence });
const MAY_PEANUT = ing('May contain peanuts', 'cross_contamination:peanut');
const MAY_NUTS = ing('May contain nuts', 'cross_contamination:nuts_unspecified');

// A vegetarian who declared a peanut allergy; `warn` adds the warn-only answer.
function peanutUser({ warn = false, extra = [], column = true } = {}) {
  const u = { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian', 'peanut', ...extra] };
  if (column) u[ADVISORY_WARN_FIELD] = warn ? { 'category:peanut': T } : {};
  return u;
}
const restrictionFor = (user, cat) => effectiveRestrictions(user).restrictions.find((r) => r.category === cat);

// ── The setting on the restriction ──────────────────────────────────────────

describe('effectiveRestrictions — advisoryTags / advisoryMode', () => {
  it('strict is today\'s behaviour byte-for-byte', () => {
    const r = restrictionFor(peanutUser(), 'peanut');
    expect(r.violatingTags).toEqual(allTriggersForCategory('peanut'));
    expect(r.advisoryMode).toBe('block');
    expect(r.advisoryTags).toEqual(['cross_contamination:peanut', 'cross_contamination:nuts_unspecified']);
  });

  it('warn only drops exactly the may-contain tags from what makes it ❌', () => {
    const r = restrictionFor(peanutUser({ warn: true }), 'peanut');
    expect(r.advisoryMode).toBe('warn');
    expect(r.violatingTags).toContain('peanut');
    expect(r.violatingTags.some((t) => t.startsWith('cross_contamination:'))).toBe(false);
  });

  it('a diet is never loosened, even if the stored value names it', () => {
    const u = {
      base_diet: 'vegan', confirmed_profiles: ['vegetarian', 'eggless', 'vegan'],
      [ADVISORY_WARN_FIELD]: { 'category:eggless': T, 'category:vegan': T },
    };
    for (const r of effectiveRestrictions(u).restrictions) expect(r.advisoryMode).toBe('block');
    expect(restrictionFor(u, 'eggless').violatingTags).toContain('cross_contamination:egg');
  });

  it('a malformed stored value reads as strict', () => {
    for (const bad of [null, [], 'x', { 'category:peanut': 5 }, { peanut: T }, { 'category:nope': T }]) {
      const u = { ...peanutUser(), [ADVISORY_WARN_FIELD]: bad };
      expect(restrictionFor(u, 'peanut').advisoryMode).toBe('block');
    }
  });

  it('a personal tag rule carries no advisory tags', () => {
    const u = { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'], restricted_ingredients: [{ tag: 'garlic' }] };
    const r = effectiveRestrictions(u).restrictions.find((x) => x.category === 'tag:garlic');
    expect(r).toMatchObject({ advisoryTags: [], advisoryMode: 'block' });
  });
});

describe('isAskableAllergy / dietBlockedTags', () => {
  it('allergies the user declares, never diets', () => {
    for (const c of ['peanut', 'tree_nut', 'sesame', 'soy', 'shellfish', 'egg', 'gluten_free', 'dairy_free']) {
      expect(isAskableAllergy(c)).toBe(true);
    }
    for (const c of ['vegetarian', 'vegan', 'eggless', 'jain', 'baps', 'sulfites']) expect(isAskableAllergy(c)).toBe(false);
  });

  it('a vegetarian diet already blocks "may contain egg"; an eggetarian one does not', () => {
    expect(dietBlockedTags({ base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'] }).has('cross_contamination:egg')).toBe(true);
    expect(dietBlockedTags({ base_diet: 'eggetarian', confirmed_profiles: ['vegetarian'] }).has('cross_contamination:egg')).toBe(false);
  });

  it('an allergy is never counted as part of the diet', () => {
    expect(dietBlockedTags(peanutUser()).has('cross_contamination:peanut')).toBe(false);
  });
});

// ── Who gets asked ──────────────────────────────────────────────────────────

describe('advisoryAskCategories', () => {
  const veg = { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'], [ADVISORY_WARN_FIELD]: {} };
  const eggetarian = { ...veg, base_diet: 'eggetarian' };
  const vegan = { base_diet: 'vegan', confirmed_profiles: ['vegetarian', 'eggless', 'vegan'], [ADVISORY_WARN_FIELD]: {} };

  it('asks about a declared allergy, promoting a bare tag to its category', () => {
    expect(advisoryAskCategories(veg, ['peanut'])).toEqual(['category:peanut']);
  });
  it('skips egg for a vegetarian (the diet already blocks it), asks an eggetarian', () => {
    expect(advisoryAskCategories(veg, ['category:egg'])).toEqual([]);
    expect(advisoryAskCategories(eggetarian, ['category:egg'])).toEqual(['category:egg']);
  });
  it('asks a vegan who declares a dairy allergy', () => {
    expect(advisoryAskCategories(vegan, ['category:dairy_free'])).toEqual(['category:dairy_free']);
  });
  it('never asks about sulfites (no may-contain tag) or a diet', () => {
    expect(advisoryAskCategories(veg, ['category:sulfites', 'category:vegan', 'garlic'])).toEqual([]);
  });
  it('asks about gluten', () => {
    expect(advisoryAskCategories(veg, ['category:gluten_free'])).toEqual(['category:gluten_free']);
  });
  it('keeps order, dedupes, filters a mix', () => {
    expect(advisoryAskCategories(veg, ['sesame', 'category:egg', 'peanut', 'category:sesame']))
      .toEqual(['category:sesame', 'category:peanut']);
  });
  it('asks nothing where the column does not exist yet', () => {
    const { [ADVISORY_WARN_FIELD]: _, ...noColumn } = veg;
    expect(advisoryAskCategories(noColumn, ['peanut'])).toEqual([]);
  });
  it('a user with only a default diet: egg is still blocked by the vegetarian default', () => {
    const u = { base_diet: 'vegetarian', confirmed_profiles: ['egg'], [ADVISORY_WARN_FIELD]: {} };
    expect(advisoryAskCategories(u, ['category:egg'])).toEqual([]);
  });
});

// ── The evaluator's marks ───────────────────────────────────────────────────

describe('evaluateVerdict — warn-only marks', () => {
  it('warn only: ✅, with the line marked warnOnly', () => {
    const v = evaluateVerdict([ing('Oats', null), MAY_PEANUT], effectiveRestrictions(peanutUser({ warn: true })));
    expect(v.verdict).toBe('safe');
    expect(v.allergens).toEqual([expect.objectContaining({ tag: 'peanut', warnOnly: true })]);
  });

  it('strict: still ❌', () => {
    expect(evaluateVerdict([MAY_PEANUT], effectiveRestrictions(peanutUser())).verdict).toBe('not_safe');
  });

  it('actual peanuts in the ingredients are still ❌ with warn only', () => {
    expect(evaluateVerdict([ing('Peanuts', 'peanut')], effectiveRestrictions(peanutUser({ warn: true }))).verdict).toBe('not_safe');
  });

  it('peanut warn-only + tree nut strict: "may contain nuts" stays ❌, "may contain peanuts" is ✅', () => {
    const p = effectiveRestrictions(peanutUser({ warn: true, extra: ['tree_nut'] }));
    expect(evaluateVerdict([MAY_NUTS], p).verdict).toBe('not_safe');
    expect(evaluateVerdict([MAY_PEANUT], p).verdict).toBe('safe');
  });

  it('a guessed may-contain line for a warn-only allergy is reported, never dropped', () => {
    const guessed = ing('Produced on a line that handles groundnuts', 'cross_contamination:peanut', 'model', 0.9);
    const v = evaluateVerdict([ing('Oats', null), guessed], effectiveRestrictions(peanutUser({ warn: true })));
    expect(v.verdict).toBe('safe');
    expect(v.allergens).toEqual([expect.objectContaining({ tag: 'peanut', warnOnly: true, guessed: true })]);
  });

  it('a guessed line with no allergy is unchanged: nothing reported', () => {
    const guessed = ing('Produced on a line that handles groundnuts', 'cross_contamination:peanut', 'model', 0.9);
    const u = { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'], [ADVISORY_WARN_FIELD]: {} };
    expect(evaluateVerdict([guessed], effectiveRestrictions(u)).allergens).toEqual([]);
  });

  it('strict output is identical with and without the column', () => {
    const label = [ing('Oats', null), MAY_PEANUT, ing('Soy lecithin', 'soy')];
    expect(evaluateVerdict(label, effectiveRestrictions(peanutUser())))
      .toEqual(evaluateVerdict(label, effectiveRestrictions(peanutUser({ column: false }))));
  });

  it('survives the explain-more snapshot round trip (the saved four fields, JSON)', () => {
    const p = effectiveRestrictions(peanutUser({ warn: true }));
    const snap = JSON.parse(JSON.stringify({
      hasProfile: p.hasProfile, profileLabel: p.profileLabel, restrictions: p.restrictions, overrides: p.overrides,
    }));
    const label = [MAY_PEANUT];
    // The snapshot deliberately saves only four fields (no profileParts), so
    // compare what this feature decides: the verdict and the marks.
    const pick = (v) => ({ verdict: v.verdict, allergens: v.allergens });
    expect(pick(evaluateVerdict(label, snap))).toEqual(pick(evaluateVerdict(label, p)));
    expect(evaluateVerdict(label, snap).allergens[0].warnOnly).toBe(true);
  });
});

// ── What the user sees ──────────────────────────────────────────────────────

describe('rendering', () => {
  const label = [ing('Oats', null), MAY_PEANUT, ing('Soy lecithin', 'soy')];

  it('warn only: a ⚠️ row of its own, first, and peanuts leave the Allergy row', () => {
    const p = effectiveRestrictions(peanutUser({ warn: true }));
    const text = renderVerdict({ ...evaluateVerdict(label, p), productName: 'Oat bar' });
    const lines = text.split('\n');
    const warnAt = lines.findIndex((l) => l.startsWith('⚠️ _Heads up_: may contain peanuts — you asked me to just warn you about these.'));
    const allergyAt = lines.findIndex((l) => l.startsWith('🚩 _Allergy_:'));
    expect(text).toContain('✅ Fits your rules');
    expect(warnAt).toBeGreaterThan(-1);
    expect(allergyAt).toBeGreaterThan(warnAt);
    expect(lines[allergyAt]).toBe('🚩 _Allergy_: has soy.');
  });

  it('a guessed line never states it as fact', () => {
    expect(warnOnlyRow([{ name: 'x', tag: 'peanut', warnOnly: true, guessed: true }]))
      .toBe('⚠️ _Heads up_: the label might say it may contain peanuts. Check it to be sure.');
  });

  it('no allergy: exactly today\'s output, no ⚠️', () => {
    const none = { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'] };
    const a = renderVerdict({ ...evaluateVerdict(label, effectiveRestrictions(none)), productName: 'Oat bar' });
    const b = renderVerdict({ ...evaluateVerdict(label, effectiveRestrictions({ ...none, [ADVISORY_WARN_FIELD]: {} })), productName: 'Oat bar' });
    expect(a).toBe(b);
    expect(a).not.toContain('⚠️');
    expect(a).toContain('🚩 _Allergy_: has soy, and may contain peanuts.');
  });

  it('Explain more names the warn-only line instead of "nothing here has peanut" alone', () => {
    const p = effectiveRestrictions(peanutUser({ warn: true }));
    const out = renderExplainMorePanel({
      evald: evaluateVerdict([MAY_PEANUT], p), panel: null, ingredients: [MAY_PEANUT],
      productName: 'Oat bar', profileLabel: p.profileLabel, profileParts: p.profileParts,
    });
    expect(out).toContain('may contain peanuts — you asked me to just warn you about these');
  });
});

describe('verdict cache key', () => {
  it('changes when an allergy flips between strict and warn only', () => {
    expect(profileFingerprint(effectiveRestrictions(peanutUser())))
      .not.toBe(profileFingerprint(effectiveRestrictions(peanutUser({ warn: true }))));
  });
  it('is independent of restriction order', () => {
    const p = effectiveRestrictions(peanutUser({ extra: ['sesame'] }));
    expect(profileFingerprint({ ...p, restrictions: [...p.restrictions].reverse() })).toBe(profileFingerprint(p));
  });
});

// ── Writes ──────────────────────────────────────────────────────────────────

describe('planAdvisory / planRestoreAdvisory / planUnflag / planResetRules', () => {
  const now = new Date(T);
  it('warn records when it was chosen; avoid deletes', () => {
    const { fields } = planAdvisory(peanutUser(), ['category:peanut'], 'warn', now);
    expect(fields[ADVISORY_WARN_FIELD]).toEqual({ 'category:peanut': T });
    expect(planAdvisory(peanutUser({ warn: true }), ['category:peanut'], 'avoid').fields[ADVISORY_WARN_FIELD]).toEqual({});
  });
  it('warn keeps the FIRST timestamp', () => {
    expect(planAdvisory(peanutUser({ warn: true }), ['category:peanut'], 'warn', new Date('2027-01-01')).fields).toEqual({});
  });
  it('ignores non-askable ids and writes nothing without the column', () => {
    expect(planAdvisory(peanutUser(), ['category:vegan', 'garlic'], 'warn').fields).toEqual({});
    expect(planAdvisory(peanutUser({ column: false }), ['category:peanut'], 'warn').fields).toEqual({});
  });
  it('removing an allergy forgets its answer and hands it back for Undo', () => {
    const plan = planUnflag(peanutUser({ warn: true }), ['category:peanut']);
    expect(plan.fields[ADVISORY_WARN_FIELD]).toEqual({});
    expect(plan.droppedAdvisory).toEqual({ 'category:peanut': T });
  });
  it('reset clears it', () => {
    expect(planResetRules(peanutUser({ warn: true })).fields[ADVISORY_WARN_FIELD]).toEqual({});
  });
  it('restore puts back the original timestamps', () => {
    expect(planRestoreAdvisory(peanutUser(), { 'category:peanut': T }).fields[ADVISORY_WARN_FIELD])
      .toEqual({ 'category:peanut': T });
    expect(planRestoreAdvisory(peanutUser(), {}).fields).toEqual({});
  });
});

describe('pending state', () => {
  const intent = { journey: 'food', params: {} };
  it('advisory_pick round-trips its category rule ids', () => {
    const rec = serializePending({ need: 'advisory_pick', intent, choices: ['category:peanut', 'category:sesame'] });
    expect(readPending(rec)).toMatchObject({ need: 'advisory_pick', choices: ['category:peanut', 'category:sesame'] });
  });
  it('refuses bare tags', () => {
    expect(serializePending({ need: 'advisory_pick', intent, choices: ['peanut'] })).toBeNull();
  });
  it('rule_add_pick carries the loop\'s allergies, cleaned', () => {
    const rec = serializePending({
      need: 'rule_add_pick', intent, choices: ['sesame'],
      addedAllergies: ['category:peanut', 'category:peanut', 'garlic', 5],
    });
    expect(readPending(rec).added_allergies).toEqual(['category:peanut']);
  });
  it('is registered and resolves with the profile asks', () => {
    expect(REGISTERED_NEEDS).toContain('advisory_pick');
    expect(PROFILE_ASK_NEEDS).toContain('advisory_pick');
  });
});

describe('freshness: one profile field list', () => {
  it('includes the new column, and worker.js uses the shared list', () => {
    expect(PROFILE_SELECT_FIELDS).toContain('rule_advisory_warn');
    const worker = readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
    expect(worker).toMatch(/for \(const f of PROFILE_SELECT_FIELDS\)/);
    expect(worker).not.toMatch(/const PROFILE_FIELDS = \[/);
  });
});

// ── Undo storage (mocked fetch) ─────────────────────────────────────────────

const env = { SUPABASE_URL: 'https://example.test', SUPABASE_KEY: 'k', PHONE_NUMBER_ID: '123', WHATSAPP_TOKEN: 't' };
afterEach(() => vi.unstubAllGlobals());

describe('rule_undos carries the answer', () => {
  it('writes advisory_warn only when there is one', async () => {
    const f = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', f);
    await writeRuleUndo(env, '1555', ['category:peanut'], { 'category:peanut': T });
    await writeRuleUndo(env, '1555', ['category:peanut']);
    expect(JSON.parse(f.mock.calls[0][1].body).advisory_warn).toEqual({ 'category:peanut': T });
    expect('advisory_warn' in JSON.parse(f.mock.calls[1][1].body)).toBe(false);
  });
  it('an old row with no value restores strict', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, json: async () => ([{ rules: ['category:peanut'], expires_at: new Date(Date.now() + 60000).toISOString() }]),
    }));
    expect(await readRuleUndoEntry(env, '1555', 'u1')).toEqual({ rules: ['category:peanut'], advisoryWarn: {} });
  });
});

// ── The question and the answer (fetch mocked for Supabase + WhatsApp) ──────

function makeKV() {
  const store = new Map();
  return { get: vi.fn(async (k) => store.get(k) ?? null), put: vi.fn(async (k, v) => { store.set(k, v); }), delete: vi.fn(async (k) => { store.delete(k); }) };
}

// `failUserPatch`: every PATCH to the users table fails.
function mockFetch({ failUserPatch = false, undoRow = null } = {}) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, opts });
    if (u.includes('graph.facebook.com')) return { ok: true, json: async () => ({}) };
    if (u.includes('/rule_undos') && (!opts.method || opts.method === 'GET')) {
      return { ok: true, json: async () => (undoRow ? [undoRow] : []) };
    }
    if (failUserPatch && u.includes('/users') && opts.method === 'PATCH') {
      return { ok: false, status: 500, json: async () => ({}), text: async () => 'boom' };
    }
    return { ok: true, json: async () => ([{}]), text: async () => '', headers: { get: () => '0-0/0' } };
  }));
  return calls;
}
const sent = (calls) => calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => JSON.parse(c.opts.body));
const textOf = (m) => m.text?.body || m.interactive?.body?.text || '';
const buttonsOf = (m) => (m.interactive?.action?.buttons || []).map((b) => b.reply.title);

describe('sendFollowUpAfterRuleEdit', () => {
  it('asks once, riding the confirmation, with two named buttons', async () => {
    const calls = mockFetch();
    const user = peanutUser();
    await sendFollowUpAfterRuleEdit({
      phone: '1555', user, env: { ...env, KV: makeKV() },
      confirmText: "Done — I'll flag Peanut allergy for you now.",
      addedRuleIds: ['category:peanut'], source: 'conversational_edit', allowDietChain: false,
    });
    const msgs = sent(calls);
    expect(msgs).toHaveLength(1);
    expect(textOf(msgs[0])).toBe(`Done — I'll flag Peanut allergy for you now.\n\n${buildAdvisoryQuestion(['category:peanut'])}`);
    expect(buttonsOf(msgs[0])).toEqual(['Yes, avoid these', 'Just warn me']);
    expect(readPending(user.pending_action)).toMatchObject({ need: 'advisory_pick', choices: ['category:peanut'] });
  });

  it('outranks the chained diet question', async () => {
    const calls = mockFetch();
    const user = { confirmed_profiles: ['peanut'], [ADVISORY_WARN_FIELD]: {} }; // no diet set
    await sendFollowUpAfterRuleEdit({
      phone: '1555', user, env: { ...env, KV: makeKV() }, confirmText: 'Got it.',
      addedRuleIds: ['category:peanut'], source: 'category_ask', allowDietChain: true,
    });
    expect(readPending(user.pending_action).need).toBe('advisory_pick');
    expect(sent(calls)).toHaveLength(1);
  });

  it('undo never asks', async () => {
    const calls = mockFetch();
    const user = peanutUser();
    await sendFollowUpAfterRuleEdit({
      phone: '1555', user, env: { ...env, KV: makeKV() }, confirmText: 'Put back.',
      addedRuleIds: ['category:peanut'], source: 'undo', allowDietChain: false,
    });
    expect(sent(calls).map(textOf)).toEqual(['Put back.']);
    expect(user.pending_action).toBeUndefined();
  });

  it('without the column: the confirmation alone, no question', async () => {
    const calls = mockFetch();
    await sendFollowUpAfterRuleEdit({
      phone: '1555', user: peanutUser({ column: false }), env: { ...env, KV: makeKV() }, confirmText: 'Done.',
      addedRuleIds: ['category:peanut'], source: 'conversational_edit', allowDietChain: false,
    });
    expect(sent(calls).map(textOf)).toEqual(['Done.']);
  });
});

describe('the answer (advisory_pick)', () => {
  const pendingFor = (choices) => readPending(serializePending({ need: 'advisory_pick', intent: { journey: 'food', params: {} }, choices }));
  const answer = (text, user, choices = ['category:peanut', 'category:sesame'], kv = makeKV()) => resolvePending({
    phone: '1555', text, messageType: 'text', user, env: { ...env, KV: kv }, ctx: null, track: vi.fn(),
    pending: pendingFor(choices),
  }, PROFILE_ASK_NEEDS);

  it('"Just warn me" stores both allergies and says ingredients are still a no', async () => {
    const calls = mockFetch();
    const user = { ...peanutUser({ extra: ['sesame'] }), pending_action: 'x' };
    expect(await answer('Just warn me', user)).toBe(true);
    expect(Object.keys(user[ADVISORY_WARN_FIELD]).sort()).toEqual(['category:peanut', 'category:sesame']);
    expect(user.pending_action).toBeNull();
    expect(sent(calls).map(textOf)).toContain(advisoryWarnConfirm(['category:peanut', 'category:sesame']));
  });

  it('"Yes, avoid these" keeps (or puts back) strict', async () => {
    mockFetch();
    const user = { ...peanutUser({ warn: true, extra: ['sesame'] }) };
    await answer('Yes, avoid these', user);
    expect(user[ADVISORY_WARN_FIELD]).toEqual({});
  });

  it('a bare "no" is asked again, nothing written', async () => {
    const calls = mockFetch();
    const user = peanutUser({ extra: ['sesame'] });
    expect(await answer('no', user)).toBe(true);
    expect(user[ADVISORY_WARN_FIELD]).toEqual({});
    expect(calls.some((c) => c.url.includes('/users') && c.opts.method === 'PATCH')).toBe(false);
    expect(textOf(sent(calls)[0])).toBe('Just to be sure — tap one:');
  });

  it('a digit, or anything else, is not an answer', async () => {
    mockFetch();
    expect(await answer('1', peanutUser())).toBe(false);
    expect(await answer('sunset in nyc', peanutUser())).toBe(false);
  });

  it('a failed write says so and keeps the question armed', async () => {
    const calls = mockFetch({ failUserPatch: true });
    const user = { ...peanutUser({ extra: ['sesame'] }), pending_action: 'armed' };
    await answer('Just warn me', user);
    expect(user.pending_action).toBe('armed');
    expect(user[ADVISORY_WARN_FIELD]).toEqual({});
    expect(sent(calls).map(textOf).some((t) => t.startsWith('Got it'))).toBe(false);
  });

  it('confirmation grammar: "peanuts are", "gluten is"', () => {
    expect(advisoryWarnConfirm(['category:peanut'])).toContain('If peanuts are in the actual ingredients');
    expect(advisoryWarnConfirm(['category:gluten_free'])).toContain('If gluten is in the actual ingredients');
  });

  it('matchAdvisoryReply', () => {
    expect(matchAdvisoryReply('Just warn me')).toBe('warn');
    expect(matchAdvisoryReply('yes.')).toBe('avoid');
    expect(matchAdvisoryReply('Nope')).toBe('unsure');
    expect(matchAdvisoryReply('2')).toBeNull();
  });
});

describe('entry points', () => {
  it('"vegetarian, allergic to peanuts and sesame": one question naming both', async () => {
    const calls = mockFetch();
    const user = { pending_action: null, [ADVISORY_WARN_FIELD]: {} };
    await resolveDietPickFreeText({ phone: '1555', trimmed: 'vegetarian, allergic to peanuts and sesame', user, env: { ...env, KV: makeKV() } });
    const q = sent(calls).find((m) => buttonsOf(m).includes('Just warn me'));
    expect(q).toBeTruthy();
    expect(textOf(q)).toContain('may contain peanuts and sesame');
  });

  it('a removal in the same message as an allergy skips "remove another?"', async () => {
    const calls = mockFetch();
    const user = { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian', 'soy', 'sesame'], [ADVISORY_WARN_FIELD]: {} };
    await applyUnflag('1555', user, ['category:soy'], { ...env, KV: makeKV() }, { offerRemoveMore: false });
    expect(user.pending_action).toBeUndefined();
    expect(sent(calls)).toHaveLength(1);
  });

  it('removing a warn-only allergy stashes the answer for Undo', async () => {
    const calls = mockFetch();
    await applyUnflag('1555', peanutUser({ warn: true }), ['category:peanut'], { ...env, KV: makeKV() });
    const post = calls.find((c) => c.url.includes('/rule_undos') && c.opts.method === 'POST');
    expect(JSON.parse(post.opts.body).advisory_warn).toEqual({ 'category:peanut': T });
  });

  it('Undo puts the answer back with its original time, and asks nothing', async () => {
    const calls = mockFetch({
      undoRow: { rules: ['category:peanut'], advisory_warn: { 'category:peanut': T }, expires_at: new Date(Date.now() + 60000).toISOString() },
    });
    const user = { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'], [ADVISORY_WARN_FIELD]: {} };
    await applyRuleUndo('1555', user, 'u1', { ...env, KV: makeKV() });
    expect(user.confirmed_profiles).toContain('peanut');
    expect(user[ADVISORY_WARN_FIELD]).toEqual({ 'category:peanut': T });
    expect(sent(calls).some((m) => buttonsOf(m).includes('Just warn me'))).toBe(false);
  });
});

describe('readAdvisoryWarn', () => {
  it('keeps only askable category rule ids with a string time', () => {
    expect(readAdvisoryWarn({ [ADVISORY_WARN_FIELD]: { 'category:peanut': T, 'category:vegan': T, peanut: T } }))
      .toEqual({ 'category:peanut': T });
  });
});

describe('profile view', () => {
  it('shows the date once, with warn-only as a note after it', async () => {
    const { getProfileViewText } = await import('../src/profile-view.js');
    const text = getProfileViewText({
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian', 'peanut', 'soy'],
      rule_added_at: { 'category:peanut': '2026-09-17T10:00:00Z', 'category:soy': '2026-09-24T10:00:00Z' },
      [ADVISORY_WARN_FIELD]: { 'category:soy': '2026-09-24T11:00:00Z' },
    });
    expect(text).toContain('• Peanut allergy (Sep 17)\n');
    expect(text).toContain('• Soy allergy (Sep 24) — warn only for "may contain"');
    expect(text.match(/Sep 24/g)).toHaveLength(1);
  });
});
