// ============================================
// pending-interpreter.test.js — the context-aware pending-reply fallback
// (2026-07-24). fetch stubbed, no network (mirrors edit-parser.test.js).
// ============================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { interpretPendingReply } from '../src/pending-interpreter.js';

const env = { ANTHROPIC_KEY: 'test' };
function mockClaudeReply(text) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    status: 200,
    json: async () => ({ content: [{ text }] }),
  }));
}
afterEach(() => vi.unstubAllGlobals());

const varianceOptions = [
  { id: 'avoid', label: 'Avoid it always' },
  { id: 'fine', label: "It's fine for me" },
];
const ask = (reply) => interpretPendingReply(
  { question: 'Contains potato — is that ok for you?', options: varianceOptions, reply },
  env,
);

describe('interpretPendingReply', () => {
  it('maps a fuzzy affirmative to the chosen option id', async () => {
    mockClaudeReply('{"decision":"answer","id":"fine"}');
    expect(await ask("yeah that's fine")).toEqual({ decision: 'answer', id: 'fine' });
  });

  it('maps a fuzzy negative to the other option id', async () => {
    mockClaudeReply('{"decision":"answer","id":"avoid"}');
    expect(await ask('no keep avoiding it')).toEqual({ decision: 'answer', id: 'avoid' });
  });

  it('reports a change of subject as unrelated (caller falls through)', async () => {
    mockClaudeReply('{"decision":"unrelated","id":""}');
    expect(await ask('what time is sunset?')).toEqual({ decision: 'unrelated' });
  });

  it('reports a genuinely ambiguous reply as unclear (caller re-asks)', async () => {
    mockClaudeReply('{"decision":"unclear","id":""}');
    expect(await ask('hmm maybe')).toEqual({ decision: 'unclear' });
  });

  it('downgrades an answer naming an id NOT in the option set to unclear — never acts on an unoffered choice', async () => {
    mockClaudeReply('{"decision":"answer","id":"maybe_later"}');
    expect(await ask('later')).toEqual({ decision: 'unclear' });
  });

  it('treats a junk decision value as unclear, never a silent drop', async () => {
    mockClaudeReply('{"decision":"banana","id":""}');
    expect(await ask('???')).toEqual({ decision: 'unclear' });
  });

  it('returns null on malformed JSON (caller falls through unchanged)', async () => {
    mockClaudeReply('not json');
    expect(await ask('x')).toBeNull();
  });

  it('returns null on an API failure, never throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 529, json: async () => ({}) }));
    expect(await ask('x')).toBeNull();
  });

  it('returns null on a network error, never throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('boom')));
    expect(await ask('x')).toBeNull();
  });

  it('returns null without calling Claude when no options are given', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await interpretPendingReply({ question: 'q', options: [], reply: 'x' }, env)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
