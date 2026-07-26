// edit-parser.test.js — P1-35/P1-52 conversational profile-edit parser.
// fetch is stubbed (mirrors hash-and-claude.test.js's callClaude tests) —
// no network, no real Claude calls.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { parseProfileEdit } from '../src/edit-parser.js';

const env = { ANTHROPIC_KEY: 'test' };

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
      .toEqual({ action: 'flag', tag: 'shellfish' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('works for any known allergy alias, not just shellfish', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit("I'm allergic to peanuts", {}, {})).toEqual({ action: 'flag', tag: 'peanut' });
  });

  it('falls through to Claude untouched when no term resolves via the dictionary', async () => {
    mockClaudeReply('{"action":"unclear","tag":"","reason":"no_matching_tag","term":"durian"}');
    const out = await parseProfileEdit('allergic to durian', env, {});
    expect(fetch).toHaveBeenCalled();
    expect(out.reason).toBe('no_matching_tag');
  });

  it('does not shortcut phrasing without an explicit allergic/allergy signal — still needs Claude for the ambiguous flag/unflag call', async () => {
    mockClaudeReply('{"action":"unflag","tag":"potato"}');
    expect(await parseProfileEdit('I eat potatoes now', env, { religious_overlay: 'jain' }))
      .toEqual({ action: 'unflag', tag: 'potato' });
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
      .toEqual({ action: 'flag', tags: ['peanut', 'shellfish'], unresolvedTerms: [] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('"allergic to X, Y" (comma, no "and") also resolves both', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('allergic to peanuts, sesame', {}, {}))
      .toEqual({ action: 'flag', tags: ['peanut', 'sesame'], unresolvedTerms: [] });
  });

  it('reports an unresolved term alongside the ones that DID resolve, never silently drops it', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const out = await parseProfileEdit('allergic to peanuts and durian', {}, {});
    expect(out).toEqual({ action: 'flag', tags: ['peanut'], unresolvedTerms: ['durian'] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('the exact live bug: "can you flag peanut, shellfish for me?" flags BOTH, no Claude call needed', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('can you flag peanut, shellfish for me?', {}, {}))
      .toEqual({ action: 'flag', tags: ['peanut', 'shellfish'], unresolvedTerms: [] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('"also flag X, Y" (no "for me") also resolves both', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('also flag peanut and sesame', {}, {}))
      .toEqual({ action: 'flag', tags: ['peanut', 'sesame'], unresolvedTerms: [] });
  });

  it('a single-item "flag X for me" still goes through the plain single-tag Claude path, unchanged', async () => {
    mockClaudeReply('{"action":"flag","tag":"honey"}');
    expect(await parseProfileEdit('flag honey for me', env, {})).toEqual({ action: 'flag', tag: 'honey' });
  });

  it('dedupes a repeated tag — collapses to the plain single-tag shape once duplicates resolve to the same id', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('flag peanut and peanuts for me', {}, {}))
      .toEqual({ action: 'flag', tag: 'peanut' });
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
      .toEqual({ action: 'flag', tags: ['peanut', 'sesame'], unresolvedTerms: [] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('"X and Y allergies" (plural, no leading verb) also resolves both', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('peanut and sesame allergies', {}, {}))
      .toEqual({ action: 'flag', tags: ['peanut', 'sesame'], unresolvedTerms: [] });
  });

  it('the exact live bug: a misspelled second term is reported, not silently dropped', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const out = await parseProfileEdit('add peanut and seasame allergy', {}, {});
    expect(out).toEqual({ action: 'flag', tags: ['peanut'], unresolvedTerms: ['seasame'] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a single-item trailing form ("add sesame allergy") still collapses to the plain single-tag shape', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('add sesame allergy', {}, {})).toEqual({ action: 'flag', tag: 'sesame' });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('parseProfileEdit — flag/unflag/unclear', () => {
  it('parses an unflag action for a Jain variance-point tag (always allowed for a Jain user)', async () => {
    mockClaudeReply('{"action":"unflag","tag":"potato"}');
    expect(await parseProfileEdit('I eat potatoes now', env, { religious_overlay: 'jain' })).toEqual({ action: 'unflag', tag: 'potato' });
  });

  it('parses a flag action with a known tag', async () => {
    mockClaudeReply('{"action":"flag","tag":"honey"}');
    expect(await parseProfileEdit('flag honey for me', env, {})).toEqual({ action: 'flag', tag: 'honey' });
  });

  it('parses unclear with a null tag', async () => {
    mockClaudeReply('{"action":"unclear","tag":""}');
    expect(await parseProfileEdit('is this vegan?', env, {}))
      .toEqual({ action: 'unclear', tag: null, reason: 'not_an_edit', term: null });
  });

  // A real edit request naming a food we have no tag for must be
  // DISTINGUISHABLE from "not an edit at all" — otherwise the caller stays
  // silent and the user believes an allergy was recorded that wasn't
  // (profiling audit, 2026-07-24).
  // "shellfish" itself is NOT used here on purpose — the dictionary-first
  // shortcut (added alongside this fix) now resolves it before Claude is
  // ever called, which is the correct, better outcome; "durian" is a term
  // genuinely absent from the watchlist, so this still exercises the
  // Claude-fallback path this test is actually about.
  it('flags an untrackable food as no_matching_tag and carries the term back', async () => {
    mockClaudeReply('{"action":"unclear","tag":"","reason":"no_matching_tag","term":"durian"}');
    expect(await parseProfileEdit("I'm allergic to durian", env, {}))
      .toEqual({ action: 'unclear', tag: null, reason: 'no_matching_tag', term: 'durian' });
  });

  it('treats an ambiguous term as untrackable rather than guessing one of the candidates', async () => {
    mockClaudeReply('{"action":"unclear","tag":"","reason":"no_matching_tag","term":"nuts"}');
    const out = await parseProfileEdit('allergic to nuts', env, {});
    expect(out.reason).toBe('no_matching_tag');
    expect(out.tag).toBeNull();
  });

  it('defaults a missing reason to not_an_edit — never silently claims untrackable', async () => {
    mockClaudeReply('{"action":"unclear","tag":""}');
    expect((await parseProfileEdit('hello', env, {})).reason).toBe('not_an_edit');
  });

  it('caps an over-long term (display text only, never a lookup key)', async () => {
    mockClaudeReply(`{"action":"unclear","tag":"","reason":"no_matching_tag","term":"${'x'.repeat(200)}"}`);
    expect((await parseProfileEdit('allergic to x', env, {})).term.length).toBe(40);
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

  it('returns null on API failure (null sentinel propagates, never crashes)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      status: 529, json: async () => ({ error: { type: 'overloaded_error' } }),
    }));
    expect(await parseProfileEdit('remove gelatin', env, {})).toBeNull();
  });

  it('returns null on a network error, never throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(parseProfileEdit('remove gelatin', env, {})).resolves.toBeNull();
  });

  it('handles extra prose around the JSON block', async () => {
    mockClaudeReply('Sure, here you go:\n{"action":"unflag","tag":"onion"}\nHope that helps!');
    // onion is not a Jain variance point and the user has no personal
    // restriction for it — refused, but still correctly PARSED first.
    expect(await parseProfileEdit('remove onion', env, {})).toEqual({ action: 'refused', tag: 'onion' });
  });
});

describe('parseProfileEdit — canUnflag safety guard (the actual safety fix)', () => {
  it('refuses to unflag a core religious/allergy tag with no override mechanism anywhere else (gelatin)', async () => {
    mockClaudeReply('{"action":"unflag","tag":"gelatin"}');
    expect(await parseProfileEdit('I eat gelatin now', env, {})).toEqual({ action: 'refused', tag: 'gelatin' });
  });

  it('refuses to unflag a tripped-gate QUESTION misread as an edit (the exact live scenario)', async () => {
    mockClaudeReply('{"action":"unflag","tag":"gelatin"}');
    expect(await parseProfileEdit('should I remove gelatin from my diet?', env, {})).toEqual({ action: 'refused', tag: 'gelatin' });
  });

  it('allows unflagging a Jain variance-point tag for a Jain user with no other personal restrictions', async () => {
    mockClaudeReply('{"action":"unflag","tag":"honey"}');
    expect(await parseProfileEdit('honey is fine for me', env, { religious_overlay: 'jain' })).toEqual({ action: 'unflag', tag: 'honey' });
  });

  it('allows unflagging onion/garlic for a BAPS user (BAPS-specific variance point, unlike Jain)', async () => {
    mockClaudeReply('{"action":"unflag","tag":"onion"}');
    expect(await parseProfileEdit('onion is fine for me', env, { religious_overlay: 'swaminarayan' })).toEqual({ action: 'unflag', tag: 'onion' });
  });

  it('refuses onion/garlic for a Jain user — non-negotiable, unlike BAPS', async () => {
    mockClaudeReply('{"action":"unflag","tag":"onion"}');
    expect(await parseProfileEdit('onion is fine for me', env, { religious_overlay: 'jain' })).toEqual({ action: 'refused', tag: 'onion' });
  });

  it('allows unflagging a tag the user personally added to restricted_ingredients (their own allergy flag, their own to unset)', async () => {
    mockClaudeReply('{"action":"unflag","tag":"peanut"}');
    const user = { restricted_ingredients: [{ tag: 'peanut', source: 'category_ask' }] };
    expect(await parseProfileEdit('remove peanut', env, user)).toEqual({ action: 'unflag', tag: 'peanut' });
  });

  it('still refuses a core tag even when the user has UNRELATED personal restrictions', async () => {
    mockClaudeReply('{"action":"unflag","tag":"egg"}');
    const user = { restricted_ingredients: [{ tag: 'peanut', source: 'category_ask' }] };
    expect(await parseProfileEdit('I eat eggs now', env, user)).toEqual({ action: 'refused', tag: 'egg' });
  });

  it('handles a user with no restricted_ingredients array without throwing', async () => {
    mockClaudeReply('{"action":"unflag","tag":"gelatin"}');
    await expect(parseProfileEdit('remove gelatin', env, null)).resolves.toEqual({ action: 'refused', tag: 'gelatin' });
    await expect(parseProfileEdit('remove gelatin', env, undefined)).resolves.toEqual({ action: 'refused', tag: 'gelatin' });
  });

  it('never gates the flag action — flagging a new restriction is always allowed regardless of tag', async () => {
    mockClaudeReply('{"action":"flag","tag":"gelatin"}');
    expect(await parseProfileEdit('flag gelatin for me', env, {})).toEqual({ action: 'flag', tag: 'gelatin' });
  });
});

// Live bug (2026-07-25, same class as the flag-side fix): "remove peanut
// and shellfish" used to silently keep only the first tag via Claude's
// single-tag contract. canUnflag is still applied per tag — a multi-item
// request can resolve to a mix of allowed/refused/unresolved all at once.
describe('parseProfileEdit — multi-target unflag (2026-07-25 fix)', () => {
  it('"remove X and Y" resolves BOTH tags when both are unflaggable, zero Claude calls', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const user = { restricted_ingredients: [{ tag: 'peanut' }, { tag: 'shellfish' }] };
    expect(await parseProfileEdit('remove peanut and shellfish', {}, user))
      .toEqual({ action: 'unflag', tags: ['peanut', 'shellfish'], refusedTags: [], unresolvedTerms: [] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('"stop flagging X, Y" (comma) also resolves both', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const user = { religious_overlay: 'swaminarayan' }; // onion/garlic ARE BAPS variance points (unlike Jain, where they're non-negotiable)
    expect(await parseProfileEdit('stop flagging onion, garlic', {}, user))
      .toEqual({ action: 'unflag', tags: ['onion', 'garlic'], refusedTags: [], unresolvedTerms: [] });
  });

  it('partitions a MIX of allowed, refused, and unresolved all in one request', async () => {
    vi.stubGlobal('fetch', vi.fn());
    // peanut: user-added restriction → allowed. egg: core allergy tier with
    // no override mechanism → refused. durian: no matching tag → unresolved.
    const user = { restricted_ingredients: [{ tag: 'peanut' }] };
    const out = await parseProfileEdit('remove peanut, egg, and durian', {}, user);
    expect(out.action).toBe('unflag');
    expect(out.tags).toEqual(['peanut']);
    expect(out.refusedTags).toEqual(['egg']);
    expect(out.unresolvedTerms).toEqual(['durian']);
  });

  it('collapses to the plain single-tag "unflag" shape when only one term resolves and nothing is left over', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const user = { restricted_ingredients: [{ tag: 'peanut' }] };
    // Only one distinct tag after resolving/deduping — matches the
    // single-target contract every existing caller already handles.
    expect(await parseProfileEdit('remove peanut and peanuts', {}, user))
      .toEqual({ action: 'unflag', tag: 'peanut' });
  });

  it('collapses to the plain single-tag "refused" shape when exactly one term resolves (and fails canUnflag) with nothing else left over', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await parseProfileEdit('remove gelatin and gelatin', {}, {}))
      .toEqual({ action: 'refused', tag: 'gelatin' });
  });

  it('stays in the multi shape when a refused tag ALSO has a genuinely unresolved term alongside it', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const out = await parseProfileEdit('remove gelatin and durian', {}, {});
    expect(out).toEqual({ action: 'unflag', tags: [], refusedTags: ['gelatin'], unresolvedTerms: ['durian'] });
  });

  it('a single-item "remove X" still goes through the plain single-tag Claude path, unchanged', async () => {
    mockClaudeReply('{"action":"unflag","tag":"potato"}');
    expect(await parseProfileEdit('remove potato', env, { religious_overlay: 'jain' }))
      .toEqual({ action: 'unflag', tag: 'potato' });
  });
});
