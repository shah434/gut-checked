// edit-parser.test.js — P1-35/P1-52 conversational profile-edit parser.
// fetch is stubbed (mirrors hash-and-claude.test.js's callClaude tests) —
// no network, no real Claude calls.
//
// parseProfileEdit returns ONE shape now (2026-07-27), or null on API/parse
// failure. It used to return four, and every caller wrote `parsed.tags ||
// [tag]` — which is how terms kept getting silently dropped: each new sentence
// shape landed in a bucket the caller hadn't destructured, and a dropped
// allergy is invisible. `edit()` below builds the full shape so every
// assertion states all five buckets, and a term appearing in the wrong one
// fails loudly.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { parseProfileEdit, shouldTryProfileEdit, isActionableEdit, looksLikeAvoidanceStatement, looksMixedEdit } from '../src/edit-parser.js';

const env = { ANTHROPIC_KEY: 'test' };

const edit = (o = {}) => ({ flag: [], unflag: [], refused: [], unresolved: [], reason: null, ...o });

function mockClaudeReply(text) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    status: 200,
    json: async () => ({ content: [{ text }] }),
  }));
}

afterEach(() => vi.unstubAllGlobals());

// Live bug (found testing the merged onboarding flow, 2026-07-24):
// "allergic to a shrimp cocktail" got Claude's OWN guess wrong — the
// parser prompt only ever gave it the tag ID LIST, never the alias list,
// so it had no way to connect "shrimp" to a tag literally named
// "shellfish". The dictionary-first shortcut resolves this WITHOUT ever
// calling Claude — asserted here via fetch never being called at all.
describe('parseProfileEdit — dictionary-first shortcut for "allergic to X"', () => {
  it('resolves a known allergy alias with zero Claude calls', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('allergic to a shrimp cocktail', {}, {}))
      .toEqual(edit({ flag: ['shellfish'] }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('works for any known allergy alias, not just shellfish', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit("I'm allergic to peanuts", {}, {})).toEqual(edit({ flag: ['peanut'] }));
  });

  // "gluten"/"dairy" name a whole CATEGORY — no single tag expresses either,
  // and both resolved to nothing at all before 2026-07-27.
  it('resolves a category-level word to a category rule', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('allergic to gluten', {}, {}))
      .toEqual(edit({ flag: ['category:gluten_free'] }));
    expect(fetch).not.toHaveBeenCalled();
  });

  // fish_derivatives carried only COMPOUND aliases ("fish sauce", "anchovy")
  // and RELIGIOUS tier, so the plain word resolved to nothing and the allergy
  // resolver would have rejected it anyway (2026-07-27).
  it('resolves a plain "fish" allergy', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('allergic to fish', {}, {}))
      .toEqual(edit({ flag: ['fish_derivatives'] }));
  });

  it('falls through to Claude untouched when no term resolves via the dictionary', async () => {
    mockClaudeReply('{"action":"unclear","tag":"","reason":"no_matching_tag","term":"durian"}');
    const out = await parseProfileEdit('allergic to durian', env, {});
    expect(fetch).toHaveBeenCalled();
    expect(out).toEqual(edit({ unresolved: ['durian'] }));
  });

  it('does not shortcut phrasing without an explicit allergic/allergy signal — still needs Claude for the ambiguous flag/unflag call', async () => {
    mockClaudeReply('{"action":"unflag","tag":"potato"}');
    expect(await parseProfileEdit('I eat potatoes now', env, { religious_overlay: 'jain' }))
      .toEqual(edit({ unflag: ['potato'] }));
    expect(fetch).toHaveBeenCalled();
  });
});

// Live bug (2026-07-25): "allergic to peanut and shellfish" / "flag peanut,
// shellfish for me" silently kept only the FIRST resolved tag — the
// dictionary loop (and Claude's own single-tag prompt contract) both
// returned on the first hit. Both phrasings now report every resolved tag.
describe('parseProfileEdit — multi-target flag (2026-07-25 fix)', () => {
  it('"allergic to X and Y" resolves BOTH tags, zero Claude calls', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('allergic to peanuts and shellfish', {}, {}))
      .toEqual(edit({ flag: ['peanut', 'shellfish'] }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('"allergic to X, Y" (comma, no "and") also resolves both', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('allergic to peanuts, sesame', {}, {}))
      .toEqual(edit({ flag: ['peanut', 'sesame'] }));
  });

  it('reports an unresolved term alongside the ones that DID resolve, never silently drops it', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('allergic to peanuts and durian', {}, {}))
      .toEqual(edit({ flag: ['peanut'], unresolved: ['durian'] }));
    expect(fetch).not.toHaveBeenCalled();
  });

  // B36 (2026-09-17) — the fourth clause shape, and the one people actually
  // use. Measured live before the fix, always keeping the FIRST item only:
  //   "I avoid mushroom, onion and garlic" -> mushroom
  //   "I avoid mushroom and honey"         -> mushroom
  //   "I avoid onion, garlic and mushroom" -> allium family
  // and the reply said "Done" each time. Remove AVOID_CLAUSE_RE from the
  // match chain and these fail.
  it('the exact live bug: "I avoid onion, garlic and mushroom" keeps ALL THREE', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const out = await parseProfileEdit('I avoid onion, garlic and mushroom', {}, {});
    expect(out.flag).toContain('mushroom');
    expect(out.flag.length).toBeGreaterThanOrEqual(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('"I avoid mushroom and honey" keeps both — no grouping involved', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('I avoid mushroom and honey', {}, {}))
      .toEqual(edit({ flag: ['mushroom', 'honey'] }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('"we don\'t eat X, Y and Z" is the same shape and keeps all of them', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const out = await parseProfileEdit("we don't eat mushroom, honey and gelatin", {}, {});
    expect(out.flag).toEqual(expect.arrayContaining(['mushroom', 'honey', 'gelatin']));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('an unresolved term in an avoid clause is reported, not dropped', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const out = await parseProfileEdit('I avoid mushroom and durian', {}, {});
    expect(out.flag).toContain('mushroom');
    expect(out.unresolved).toContain('durian');
  });

  // The single-term case must still reach Claude, which is what tells
  // "I don't eat eggs" apart from "I eat eggs now". The shared
  // `terms.length < 2` guard is what keeps that true.
  it('a single-term avoid still goes to Claude, unchanged', async () => {
    mockClaudeReply('{"action":"flag","tag":"mushroom"}');
    await parseProfileEdit('I avoid mushroom', {}, {});
    expect(fetch).toHaveBeenCalled();
  });

  it('the exact live bug: "can you flag peanut, shellfish for me?" flags BOTH, no Claude call needed', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('can you flag peanut, shellfish for me?', {}, {}))
      .toEqual(edit({ flag: ['peanut', 'shellfish'] }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('"also flag X, Y" (no "for me") also resolves both', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('also flag peanut and sesame', {}, {}))
      .toEqual(edit({ flag: ['peanut', 'sesame'] }));
  });

  it('a single-item "flag X for me" still goes through the Claude path', async () => {
    mockClaudeReply('{"action":"flag","tag":"honey"}');
    expect(await parseProfileEdit('flag honey for me', env, {})).toEqual(edit({ flag: ['honey'] }));
  });

  // The shape no longer changes with the number of terms — that arity-
  // dependent collapsing is exactly what let callers miss a bucket.
  it('dedupes a repeated tag without changing the return shape', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('flag peanut and peanuts for me', {}, {}))
      .toEqual(edit({ flag: ['peanut'] }));
  });
});

// Live bug (2026-07-26): "add peanut and seasame allergy" — the allergy
// signal word comes AFTER the terms, a shape neither the leading
// "allergic to X" clause nor "flag X, Y for me" recognized. It fell
// through to Claude's single-tag contract, which silently kept only
// "peanut" and dropped the second term with zero explanation to the user.
describe('parseProfileEdit — trailing "X and Y allergy" form (2026-07-26 fix)', () => {
  it('"add X and Y allergy" resolves BOTH tags, zero Claude calls', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('add peanut and sesame allergy', {}, {}))
      .toEqual(edit({ flag: ['peanut', 'sesame'] }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('"X and Y allergies" (plural, no leading verb) also resolves both', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('peanut and sesame allergies', {}, {}))
      .toEqual(edit({ flag: ['peanut', 'sesame'] }));
  });

  it('the exact live bug: a misspelled second term is reported, not silently dropped', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('add peanut and seasame allergy', {}, {}))
      .toEqual(edit({ flag: ['peanut'], unresolved: ['seasame'] }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a single-item trailing form ("add sesame allergy") resolves with no Claude call', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('add sesame allergy', {}, {})).toEqual(edit({ flag: ['sesame'] }));
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('parseProfileEdit — the Claude fallback', () => {
  it('parses an unflag for a Jain variance-point tag (always allowed for a Jain user)', async () => {
    mockClaudeReply('{"action":"unflag","tag":"potato"}');
    expect(await parseProfileEdit('I eat potatoes now', env, { religious_overlay: 'jain' }))
      .toEqual(edit({ unflag: ['potato'] }));
  });

  it('parses a flag with a known tag', async () => {
    mockClaudeReply('{"action":"flag","tag":"honey"}');
    expect(await parseProfileEdit('flag honey for me', env, {})).toEqual(edit({ flag: ['honey'] }));
  });

  it('a non-edit yields an empty, non-actionable result', async () => {
    mockClaudeReply('{"action":"unclear","tag":""}');
    const out = await parseProfileEdit('is this vegan?', env, {});
    expect(out).toEqual(edit({ reason: 'not_an_edit' }));
    expect(isActionableEdit(out)).toBe(false);
  });

  // A real edit request naming a food we have no tag for must be
  // DISTINGUISHABLE from "not an edit at all" — otherwise the caller stays
  // silent and the user believes an allergy was recorded that wasn't
  // (profiling audit, 2026-07-24). It is now simply an `unresolved` term,
  // which is actionable: the caller has to say it can't track that.
  it('reports an untrackable food as unresolved, and that IS actionable', async () => {
    mockClaudeReply('{"action":"unclear","tag":"","reason":"no_matching_tag","term":"durian"}');
    const out = await parseProfileEdit("I'm allergic to durian", env, {});
    expect(out).toEqual(edit({ unresolved: ['durian'] }));
    expect(isActionableEdit(out)).toBe(true);
  });

  it('treats an ambiguous term as untrackable rather than guessing one of the candidates', async () => {
    mockClaudeReply('{"action":"unclear","tag":"","reason":"no_matching_tag","term":"nuts"}');
    expect(await parseProfileEdit('allergic to nuts', env, {})).toEqual(edit({ unresolved: ['nuts'] }));
  });

  it('defaults a missing reason to not_an_edit — never silently claims untrackable', async () => {
    mockClaudeReply('{"action":"unclear","tag":""}');
    expect((await parseProfileEdit('hello', env, {})).reason).toBe('not_an_edit');
  });

  it('caps an over-long term (display text only, never a lookup key)', async () => {
    mockClaudeReply(`{"action":"unclear","tag":"","reason":"no_matching_tag","term":"${'x'.repeat(200)}"}`);
    expect((await parseProfileEdit('allergic to x', env, {})).unresolved[0].length).toBe(40);
  });

  it('refuses a hallucinated/unknown tag rather than guessing — returns null', async () => {
    mockClaudeReply('{"action":"unflag","tag":"not_a_real_tag_id"}');
    expect(await parseProfileEdit('remove the thing', env, {})).toBeNull();
  });

  it('refuses an invalid action value', async () => {
    mockClaudeReply('{"action":"delete_everything","tag":"gelatin"}');
    expect(await parseProfileEdit('x', env, {})).toBeNull();
  });

  it('returns null when the model reply has no parseable JSON', async () => {
    mockClaudeReply('sorry, I cannot help with that');
    expect(await parseProfileEdit('x', env, {})).toBeNull();
  });

  // "I eat X now" rather than "remove X": since 2026-07-27 a single-term
  // "remove gelatin" resolves from the dictionary and never reaches Claude, so
  // it can no longer exercise the null sentinel. This phrasing is Claude-only
  // by design (per-item tense varies too much for a comma split to be safe).
  it('returns null on API failure (null sentinel propagates, never crashes)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      status: 529, json: async () => ({ error: { type: 'overloaded_error' } }),
    }));
    expect(await parseProfileEdit('I eat gelatin now', env, {})).toBeNull();
  });

  it('returns null on a network error, never throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(parseProfileEdit('I eat gelatin now', env, {})).resolves.toBeNull();
  });

  it('handles extra prose around the JSON block', async () => {
    mockClaudeReply('Sure, here you go:\n{"action":"unflag","tag":"onion"}\nHope that helps!');
    // onion is not a Jain variance point and the user has no personal
    // restriction for it — refused, but still correctly PARSED first.
    expect(await parseProfileEdit('remove onion', env, {})).toEqual(edit({ refused: ['onion'] }));
  });
});

// Live bug (staging, 2026-07-27): "I'm sensitive to dairy" replied "Done —
// I'll flag whey casein for you now." Haiku's prompt lists TAG ids only, so
// asked for "dairy" it picks one arbitrary member — and milk solids, ghee,
// paneer and lactose were all left reading SAFE. Same coverage hole the
// wheat/barley/rye fix closed for the dictionary paths, still open on the
// Haiku one, and round 4's avoidance patterns are what made this phrasing
// reach the parser at all.
// The multi-term clause resolver had the same exact-vs-fuzzy asymmetry as
// resolveRestrictionTerm — no Claude call involved, so this one was reachable
// entirely offline.
describe('parseProfileEdit — multi-term clause widens a category phrasing', () => {
  it('"flag all milk products and peanut for me" stores the dairy category', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('flag all milk products and peanut for me', env, {}))
      .toEqual(edit({ flag: ['category:dairy_free', 'peanut'] }));
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('parseProfileEdit — Haiku single tag widens to a category the user named', () => {
  it('"I\'m sensitive to dairy" stores the whole dairy category, not one tag', async () => {
    mockClaudeReply('{"action":"flag","tag":"whey_casein"}');
    expect(await parseProfileEdit("I'm sensitive to dairy", env, {}))
      .toEqual(edit({ flag: ['category:dairy_free'] }));
  });

  it('widens for gluten wording too', async () => {
    mockClaudeReply('{"action":"flag","tag":"wheat"}');
    expect(await parseProfileEdit('we avoid gluten', env, {}))
      .toEqual(edit({ flag: ['category:gluten_free'] }));
  });

  // BOTH halves are required. The category word alone must not widen a tag
  // that isn't in it, or "dairy makes me sick" would drag an unrelated
  // allergen into the dairy category.
  it('does not widen a tag that is outside the named category', async () => {
    mockClaudeReply('{"action":"flag","tag":"peanut"}');
    expect(await parseProfileEdit('dairy makes me sick, and peanuts', env, {}))
      .toEqual(edit({ flag: ['peanut'] }));
  });

  // And the tag alone must not widen: a user who names the specific
  // ingredient gets the specific rule.
  it('leaves a narrowly-named ingredient narrow', async () => {
    mockClaudeReply('{"action":"flag","tag":"whey_casein"}');
    expect(await parseProfileEdit("I'm sensitive to whey", env, {}))
      .toEqual(edit({ flag: ['whey_casein'] }));
  });

  // 'milk' is a dairy_free alias; "buttermilk" must not match it.
  it('matches whole words only, so "buttermilk" is not "milk"', async () => {
    mockClaudeReply('{"action":"flag","tag":"buttermilk_milk_fat"}');
    expect(await parseProfileEdit('I avoid buttermilk', env, {}))
      .toEqual(edit({ flag: ['buttermilk_milk_fat'] }));
  });

  // lactose is deliberately NOT a dairy alias — "lactose intolerant" is the
  // narrow tag, which is the whole reason the category ask has a separate
  // "Lactose-free (certified dairy OK)" row. Widening it here would erase
  // that distinction.
  it('never widens lactose into dairy', async () => {
    mockClaudeReply('{"action":"flag","tag":"lactose"}');
    expect(await parseProfileEdit("I'm lactose intolerant", env, {}))
      .toEqual(edit({ flag: ['lactose'] }));
  });

  // FLAG only. Widening an unflag would strip more protection than asked;
  // planUnflag instead reports honestly that the category rule survived.
  it('does not widen an UNFLAG', async () => {
    mockClaudeReply('{"action":"unflag","tag":"potato"}');
    const out = await parseProfileEdit('I eat potatoes now', env, { religious_overlay: 'jain' });
    expect(out).toEqual(edit({ unflag: ['potato'] }));
  });
});

describe('parseProfileEdit — canUnflag safety guard (the actual safety fix)', () => {
  it('refuses to unflag a core religious/allergy tag with no override mechanism anywhere else (gelatin)', async () => {
    mockClaudeReply('{"action":"unflag","tag":"gelatin"}');
    expect(await parseProfileEdit('I eat gelatin now', env, {})).toEqual(edit({ refused: ['gelatin'] }));
  });

  it('refuses to unflag a tripped-gate QUESTION misread as an edit (the exact live scenario)', async () => {
    mockClaudeReply('{"action":"unflag","tag":"gelatin"}');
    expect(await parseProfileEdit('should I remove gelatin from my diet?', env, {}))
      .toEqual(edit({ refused: ['gelatin'] }));
  });

  it('allows unflagging a Jain variance-point tag for a Jain user with no other personal restrictions', async () => {
    mockClaudeReply('{"action":"unflag","tag":"honey"}');
    expect(await parseProfileEdit('honey is fine for me', env, { religious_overlay: 'jain' }))
      .toEqual(edit({ unflag: ['honey'] }));
  });

  it('allows unflagging onion/garlic for a BAPS user (a documented BAPS variance point)', async () => {
    mockClaudeReply('{"action":"unflag","tag":"onion"}');
    expect(await parseProfileEdit('onion is fine for me', env, { religious_overlay: 'swaminarayan' }))
      .toEqual(edit({ unflag: ['onion'] }));
  });

  // Onion/garlic became Jain variance points too on 2026-08-14 (product
  // decision, see CATEGORIES.jain) — this asserted `refused` until then.
  it('allows unflagging onion/garlic for a Jain user as well', async () => {
    mockClaudeReply('{"action":"unflag","tag":"onion"}');
    expect(await parseProfileEdit('onion is fine for me', env, { religious_overlay: 'jain' }))
      .toEqual(edit({ unflag: ['onion'] }));
  });

  it('still refuses a Jain rule that is not a variance point', async () => {
    mockClaudeReply('{"action":"unflag","tag":"hing_compounded"}');
    expect(await parseProfileEdit('hing is fine for me', env, { religious_overlay: 'jain' }))
      .toEqual(edit({ refused: ['hing_compounded'] }));
  });

  it('allows unflagging a tag the user personally added to restricted_ingredients (their own allergy flag, their own to unset)', async () => {
    mockClaudeReply('{"action":"unflag","tag":"peanut"}');
    const user = { restricted_ingredients: [{ tag: 'peanut', source: 'category_ask' }] };
    expect(await parseProfileEdit('remove peanut', env, user)).toEqual(edit({ unflag: ['peanut'] }));
  });

  // A declared allergy is stored as the CATEGORY now, so "remove peanut" —
  // which names the TAG — has to recognise the category form too.
  it('allows unflagging a tag whose CATEGORY the user confirmed', async () => {
    mockClaudeReply('{"action":"unflag","tag":"peanut"}');
    const user = { confirmed_profiles: ['vegetarian', 'peanut'] };
    expect(await parseProfileEdit('remove peanut', env, user)).toEqual(edit({ unflag: ['peanut'] }));
  });

  it('still refuses a core tag even when the user has UNRELATED personal restrictions', async () => {
    mockClaudeReply('{"action":"unflag","tag":"egg"}');
    const user = { restricted_ingredients: [{ tag: 'peanut', source: 'category_ask' }] };
    expect(await parseProfileEdit('I eat eggs now', env, user)).toEqual(edit({ refused: ['egg'] }));
  });

  it('handles a user with no restricted_ingredients array without throwing', async () => {
    mockClaudeReply('{"action":"unflag","tag":"gelatin"}');
    await expect(parseProfileEdit('remove gelatin', env, null)).resolves.toEqual(edit({ refused: ['gelatin'] }));
    await expect(parseProfileEdit('remove gelatin', env, undefined)).resolves.toEqual(edit({ refused: ['gelatin'] }));
  });

  it('never gates the flag action — flagging a new restriction is always allowed regardless of tag', async () => {
    mockClaudeReply('{"action":"flag","tag":"gelatin"}');
    expect(await parseProfileEdit('flag gelatin for me', env, {})).toEqual(edit({ flag: ['gelatin'] }));
  });
});

// Live bug (2026-07-25, same class as the flag-side fix): "remove peanut
// and shellfish" used to silently keep only the first tag via Claude's
// single-tag contract. canUnflag is still applied per tag — a multi-item
// request can resolve to a mix of allowed/refused/unresolved all at once.
// The single-term category removal that used to be refused (2026-07-27).
describe('parseProfileEdit — a single-term removal resolves without Claude', () => {
  const user = {
    base_diet: 'vegetarian', confirmed_profiles: ['vegetarian', 'gluten_free', 'peanut'],
    restricted_ingredients: [], ingredient_overrides: [],
  };

  it('"remove gluten" drops the category, where it used to refuse a member tag', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('remove gluten', env, user))
      .toEqual(edit({ unflag: ['category:gluten_free'] }));
    // Claude cannot express "gluten" — its prompt lists tag ids only, which is
    // exactly why this used to come back as a refusal for `wheat`.
    expect(fetch).not.toHaveBeenCalled();
  });

  it('works for dairy too, and still for a plain tag', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect((await parseProfileEdit('remove dairy', env, user)).unflag)
      .toEqual(['category:dairy_free']);
    expect((await parseProfileEdit('remove peanut', env, user)).unflag).toEqual(['peanut']);
  });

  // The guard that keeps this from swallowing unrelated messages: a term the
  // dictionary can't place resolves nothing, so the caller falls through to
  // Claude exactly as before rather than claiming the message.
  it('does NOT claim a removal that names no known food', async () => {
    mockClaudeReply('{"action":"unclear","tag":"","reason":"not_an_edit"}');
    const out = await parseProfileEdit('remove my reminders', env, user);
    expect(out).toEqual(edit({ reason: 'not_an_edit' }));
    expect(fetch).toHaveBeenCalled();
  });

  // Still refuses what it should: a core rule of the confirmed profile.
  it('still refuses a core template rule', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const jain = { religious_overlay: 'jain', restricted_ingredients: [], ingredient_overrides: [] };
    // hing, not onion: onion became a Jain variance point 2026-08-14.
    expect(await parseProfileEdit('remove hing', env, jain))
      .toEqual(edit({ refused: ['hing_compounded'] }));
  });
});

describe('parseProfileEdit — multi-target unflag (2026-07-25 fix)', () => {
  it('"remove X and Y" resolves BOTH tags when both are unflaggable, zero Claude calls', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const user = { restricted_ingredients: [{ tag: 'peanut' }, { tag: 'shellfish' }] };
    expect(await parseProfileEdit('remove peanut and shellfish', {}, user))
      .toEqual(edit({ unflag: ['peanut', 'shellfish'] }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('"stop flagging X, Y" (comma) also resolves both', async () => {
    vi.stubGlobal('fetch', vi.fn());
    // onion/garlic ARE BAPS variance points, unlike Jain where they're
    // non-negotiable.
    const user = { religious_overlay: 'swaminarayan' };
    expect(await parseProfileEdit('stop flagging onion, garlic', {}, user))
      .toEqual(edit({ unflag: ['onion', 'garlic'] }));
  });

  // The whole point of the single shape: three different outcomes in one
  // request, none of which a caller can fail to notice.
  it('partitions a MIX of allowed, refused, and unresolved all in one request', async () => {
    vi.stubGlobal('fetch', vi.fn());
    // peanut: user-added restriction → allowed. egg: core allergy tier with
    // no override mechanism → refused. durian: no matching tag → unresolved.
    const user = { restricted_ingredients: [{ tag: 'peanut' }] };
    expect(await parseProfileEdit('remove peanut, egg, and durian', {}, user))
      .toEqual(edit({ unflag: ['peanut'], refused: ['egg'], unresolved: ['durian'] }));
  });

  it('keeps the same shape when only one term resolves', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const user = { restricted_ingredients: [{ tag: 'peanut' }] };
    expect(await parseProfileEdit('remove peanut and peanuts', {}, user))
      .toEqual(edit({ unflag: ['peanut'] }));
  });

  it('keeps the same shape when the single resolved term is refused', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('remove gelatin and gelatin', {}, {}))
      .toEqual(edit({ refused: ['gelatin'] }));
  });

  it('reports a refused tag and an unresolved term together', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('remove gelatin and durian', {}, {}))
      .toEqual(edit({ refused: ['gelatin'], unresolved: ['durian'] }));
  });

  it('a single-item "remove X" still goes through the Claude path', async () => {
    mockClaudeReply('{"action":"unflag","tag":"potato"}');
    expect(await parseProfileEdit('remove potato', env, { religious_overlay: 'jain' }))
      .toEqual(edit({ unflag: ['potato'] }));
  });
});

// The gate decides whether a message is worth one Haiku call. A false
// positive costs one call that comes back "not an edit" and falls through
// harmlessly; a false NEGATIVE is a silent no-op on safety-critical input.
// Every phrase in the first block wrote NOTHING before 2026-07-27.
// B30 / B32 (2026-09-17) — each of these was measured returning false against
// the live function, and each is an ordinary way to state a dietary
// restriction. A miss here is a SILENT no-op: no rule made, no error shown,
// and the user is told to send a photo of a label instead. CLAUDE.md:
// "bias it toward firing, since a miss is a silent no-op on a safety-critical
// message."
describe('shouldTryProfileEdit — phrasings that were silently ignored (B30/B32)', () => {
  it.each([
    'I do not eat onion',
    'we do not eat onion',
    "we don't eat garlic",
    'they do not eat mushroom',
    'I am gluten free',
    'I am dairy free',
    "I'm nut free",
  ])('fires on %j', (phrase) => {
    expect(shouldTryProfileEdit(phrase), phrase).toBe(true);
  });

  // The phrasings that already worked must keep working.
  it.each([
    "I don't eat onion",
    "I can't eat onion",
    'I avoid onion',
    'I am allergic to gluten',
  ])('still fires on %j', (phrase) => {
    expect(shouldTryProfileEdit(phrase), phrase).toBe(true);
  });

  // And the widening must not swallow ordinary questions or plain chat. The
  // trailing-"?" guard is what keeps the indirect patterns out of questions.
  // "I am vegan" stays out on purpose: a DIET statement belongs to the
  // diet-setting journey, not to this ingredient-rule parser.
  it.each([
    'are you dairy free?',
    'is this gluten free?',
    'what is in this',
    'hello',
    'send me a photo of the label',
  ])('does not fire on %j', (phrase) => {
    expect(shouldTryProfileEdit(phrase), phrase).toBe(false);
  });
});

// B29 (2026-09-17) — narrower than shouldTryProfileEdit: did the message
// STATE an avoidance? Used by rebuild-food.js to decide whether a message that
// produced no rule gets the honest "I couldn't turn that into a rule" or the
// generic label ask.
// B19 (2026-09-17) — a negated allergy sentence must not take the FLAG
// shortcut. Live, 2/2: "I am not allergic to peanuts anymore" ADDED a peanut
// allergy, because ALLERGY_CLAUSE_RE matches "allergic to <rest>" with no view
// of what came before it and the shortcut returns before Claude is called.
// B43 (2026-09-17) — "stop flagging X" is the wording the app SUGGESTS in its
// own reply, and its own two-change detector could not see it, so that half of
// the message vanished silently.
describe('looksMixedEdit sees the flag/stop-flagging pair (B43)', () => {
  it.each([
    'flag sesame, stop flagging peanut',
    'add peanut, remove peanut',
    'add sesame and remove peanut',
    'allergic to peanuts, remove sesame',
  ])('%j is two changes', (t) => {
    expect(looksMixedEdit(t), t).toBe(true);
  });

  // The guard that matters: a PLAIN removal contains the word "flag"
  // ("don't flag peanut"), so a bare add-verb check would call every removal a
  // mixed edit. The removal clause is stripped before the add half is sought.
  it.each([
    "don't flag peanut",
    'stop flagging peanut',
    'remove peanut',
    'flag sesame',
    'unflag onion',
  ])('%j is one change', (t) => {
    expect(looksMixedEdit(t), t).toBe(false);
  });
});

// B42 (2026-09-17) — "allergic to sesame, not almonds" also flagged almonds.
describe('a negated term in an allergy list (B42)', () => {
  it('drops the excluded food and keeps the real one', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const out = await parseProfileEdit('I am also allergic to sesame, not almonds', {}, {});
    expect(out.flag).toContain('sesame');
    expect(out.flag).not.toContain('tree_nut');
    expect(out.flag).not.toContain('category:tree_nut');
  });

  it('an ordinary two-allergy sentence is untouched', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const out = await parseProfileEdit('allergic to peanuts and sesame', {}, {});
    expect(out.flag).toEqual(expect.arrayContaining(['peanut', 'sesame']));
  });
});

describe('negated allergy sentences (B19)', () => {
  it.each([
    'I am not allergic to peanuts anymore',
    "I'm no longer allergic to peanuts",
    'I do not have a peanut allergy',
    "I don't have a peanut allergy anymore",
  ])('%j does not flag anything via the shortcut', async (t) => {
    // The shortcut is what returns without a network call. A negated sentence
    // must reach Claude instead, so fetch IS called.
    mockClaudeReply('{"action":"unflag","tag":"peanut"}');
    const out = await parseProfileEdit(t, {}, { restricted_ingredients: ['peanut'] });
    expect(out.flag, t).toEqual([]);
    expect(fetch).toHaveBeenCalled();
  });

  // The guard must be narrow: here "not" governs a listed TERM, not the
  // allergy word, and the sentence really is a flag request.
  it('"allergic to peanuts, not almonds" is still a flag request', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const out = await parseProfileEdit('allergic to peanuts, not almonds', {}, {});
    expect(out.flag).toContain('peanut');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    'I am allergic to peanuts',
    'allergic to peanuts and sesame',
    'I am allergic to gluten',
  ])('%j still takes the shortcut unchanged', async (t) => {
    vi.stubGlobal('fetch', vi.fn());
    const out = await parseProfileEdit(t, {}, {});
    expect(out.flag.length, t).toBeGreaterThan(0);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('looksLikeAvoidanceStatement (B29)', () => {
  it.each([
    "I don't eat cold things",
    'I avoid onion',
    'I do not eat onion',
    'I am gluten free',
    "we don't eat garlic",
  ])('true for the statement %j', (t) => {
    expect(looksLikeAvoidanceStatement(t), t).toBe(true);
  });

  // Questions must NOT take the honest-refusal path — they belong to the food
  // journey. "can I eat gelatin?" trips shouldTryProfileEdit (RE_EDIT_SIGNAL is
  // checked before the "?" guard and "i eat" is inside it), which is exactly
  // why this predicate is separate and excludes that pattern.
  it.each([
    'can I eat gelatin?',
    'is this gluten free?',
    'what should I avoid?',
    'what is in this',
    'hello',
  ])('false for %j', (t) => {
    expect(looksLikeAvoidanceStatement(t), t).toBe(false);
  });
});

describe('shouldTryProfileEdit — misspelled allergy words (2026-09-14)', () => {
  // "alergic to peanut" returned false, so parseProfileEdit was never called
  // and a declared peanut allergy was dropped in silence — the user was told
  // to send a photo of a label (live, 2/2). The filter is meant to be biased
  // toward firing; it wasn't covering the commonest slip there is.
  it('fires on the common misspellings, not just the correct ones', () => {
    for (const phrase of [
      'allergic to peanuts', 'alergic to peanut', 'im alergic to sesame',
      'allergy to soy', 'alergy to soy', 'allergies', 'allergen',
      'I have a peanut alergy',
    ]) {
      expect(shouldTryProfileEdit(phrase), phrase).toBe(true);
    }
  });

  // The fix widened a regex, so the guard that matters is what it must NOT
  // start matching. These were false before and must stay false.
  it('does not start firing on ordinary messages', () => {
    for (const phrase of [
      'what is in this?', 'hello there', 'I am vegan', 'is this healthy',
      'what time is sunset', 'thanks!',
    ]) {
      expect(shouldTryProfileEdit(phrase), phrase).toBe(false);
    }
  });
});

describe('shouldTryProfileEdit', () => {
  const reaches = [
    "I'm sensitive to dairy",
    'we avoid gelatin',
    'my son cannot have nuts',
    'peanuts are a problem for me',
    'no peanuts for me please',
    'keep peanut away from my scans',
    'I have a peanut issue',
    'dairy makes me sick',
    'please watch out for sesame',
    "I can't have shellfish",
    'she reacts to soy',
  ];
  for (const phrase of reaches) {
    it(`reaches the parser: "${phrase}"`, () => {
      expect(shouldTryProfileEdit(phrase)).toBe(true);
    });
  }

  // The short form, which the select-form's save message now teaches. Before
  // 2026-09-12 the only `flag` branch required a trailing "for me", so a bare
  // "flag sesame" wrote nothing at all and said nothing about it.
  it('fires on a bare "flag X", not just "flag X for me"', () => {
    for (const phrase of ['flag sesame', 'flag sesame please', 'flag peanuts and sesame',
      'Flag Sesame']) {
      expect(shouldTryProfileEdit(phrase), phrase).toBe(true);
    }
  });

  it('does not fire on "flag" with nothing after it', () => {
    for (const phrase of ['flag', 'red flag']) {
      expect(shouldTryProfileEdit(phrase), phrase).toBe(false);
    }
  });

  it('still fires on every explicit edit verb it always did', () => {
    for (const phrase of ['remove gelatin', 'flag peanut for me', 'also flag soy',
      'stop flagging MSG', 'I eat potatoes now', "I'm allergic to peanuts",
      'add peanut to my restrictions', 'lactose intolerant']) {
      expect(shouldTryProfileEdit(phrase)).toBe(true);
    }
  });

  // A message whose primary act is a question belongs to the food journey —
  // the indirect patterns are common in ordinary questions.
  it('does not claim a question', () => {
    for (const q of ['what should I avoid?', 'is this sensitive to heat?',
      'which ones do you avoid?', 'can this make me sick?']) {
      expect(shouldTryProfileEdit(q)).toBe(false);
    }
  });

  it('does not fire on an ordinary food comment', () => {
    for (const t of ['is maggi vegetarian', 'thanks!', 'what is in this',
      'scan this please', 'hello']) {
      expect(shouldTryProfileEdit(t)).toBe(false);
    }
  });

  it('handles empty and missing input', () => {
    expect(shouldTryProfileEdit('')).toBe(false);
    expect(shouldTryProfileEdit(null)).toBe(false);
    expect(shouldTryProfileEdit(undefined)).toBe(false);
  });
});

describe('isActionableEdit', () => {
  it('is false for null and for an empty result', () => {
    expect(isActionableEdit(null)).toBe(false);
    expect(isActionableEdit(edit())).toBe(false);
    expect(isActionableEdit(edit({ reason: 'not_an_edit' }))).toBe(false);
  });

  it('is true when ANY bucket has something — including refused and unresolved', () => {
    expect(isActionableEdit(edit({ flag: ['peanut'] }))).toBe(true);
    expect(isActionableEdit(edit({ unflag: ['potato'] }))).toBe(true);
    expect(isActionableEdit(edit({ refused: ['gelatin'] }))).toBe(true);
    expect(isActionableEdit(edit({ unresolved: ['durian'] }))).toBe(true);
  });
});
