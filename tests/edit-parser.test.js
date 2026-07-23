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

describe('parseProfileEdit', () => {
  it('parses an unflag action with a known tag', async () => {
    mockClaudeReply('{"action":"unflag","tag":"gelatin"}');
    expect(await parseProfileEdit('remove gelatin', env)).toEqual({ action: 'unflag', tag: 'gelatin' });
  });

  it('parses a flag action with a known tag', async () => {
    mockClaudeReply('{"action":"flag","tag":"honey"}');
    expect(await parseProfileEdit('flag honey for me', env)).toEqual({ action: 'flag', tag: 'honey' });
  });

  it('parses unclear with a null tag', async () => {
    mockClaudeReply('{"action":"unclear","tag":""}');
    expect(await parseProfileEdit('is this vegan?', env)).toEqual({ action: 'unclear', tag: null });
  });

  it('refuses a hallucinated/unknown tag rather than guessing — returns null', async () => {
    mockClaudeReply('{"action":"unflag","tag":"not_a_real_tag_id"}');
    expect(await parseProfileEdit('remove the thing', env)).toBeNull();
  });

  it('refuses an invalid action value', async () => {
    mockClaudeReply('{"action":"delete_everything","tag":"gelatin"}');
    expect(await parseProfileEdit('x', env)).toBeNull();
  });

  it('returns null when the model reply has no parseable JSON', async () => {
    mockClaudeReply('sorry, I cannot help with that');
    expect(await parseProfileEdit('x', env)).toBeNull();
  });

  it('returns null on API failure (null sentinel propagates, never crashes)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      status: 529, json: async () => ({ error: { type: 'overloaded_error' } }),
    }));
    expect(await parseProfileEdit('remove gelatin', env)).toBeNull();
  });

  it('returns null on a network error, never throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(parseProfileEdit('remove gelatin', env)).resolves.toBeNull();
  });

  it('handles extra prose around the JSON block', async () => {
    mockClaudeReply('Sure, here you go:\n{"action":"unflag","tag":"onion"}\nHope that helps!');
    expect(await parseProfileEdit('remove onion', env)).toEqual({ action: 'unflag', tag: 'onion' });
  });
});
