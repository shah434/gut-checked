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
