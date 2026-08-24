// Pure-logic tests: hashPhone determinism + callClaude null sentinel
// (fetch is stubbed — no network).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { hashPhone } from '../src/utils.js';
import { callClaude, callClaudeStructured, CLAUDE_UNAVAILABLE, MODEL_ID, PRICES } from '../src/claude.js';

describe('hashPhone', () => {
  it('is deterministic and 8 hex chars', async () => {
    const a = await hashPhone('15551234567');
    const b = await hashPhone('15551234567');
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}$/);
  });

  it('different inputs hash differently', async () => {
    expect(await hashPhone('15551234567')).not.toBe(await hashPhone('15551234568'));
  });

  it('handles empty/undefined input without throwing', async () => {
    expect(await hashPhone('')).toMatch(/^[0-9a-f]{8}$/);
    expect(await hashPhone(undefined)).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe('callClaude null sentinel', () => {
  const env = { ANTHROPIC_KEY: 'test' }; // no KV → spend tracking skipped

  afterEach(() => vi.unstubAllGlobals());

  it('returns null on non-200 status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      status: 529, json: async () => ({ error: { type: 'overloaded_error' } }),
    }));
    expect(await callClaude([{ role: 'user', content: 'x' }], 'sys', env)).toBeNull();
  });

  it('returns null on empty content', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      status: 200, json: async () => ({ content: [] }),
    }));
    expect(await callClaude([{ role: 'user', content: 'x' }], 'sys', env)).toBeNull();
  });

  it('returns null on network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('boom')));
    expect(await callClaude([{ role: 'user', content: 'x' }], 'sys', env)).toBeNull();
  });

  it('returns the text on success', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      status: 200, json: async () => ({ content: [{ text: 'hello' }] }),
    }));
    expect(await callClaude([{ role: 'user', content: 'x' }], 'sys', env)).toBe('hello');
  });

  it('sends the centralized MODEL_ID in the request body', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200, json: async () => ({ content: [{ text: 'ok' }] }),
    });
    vi.stubGlobal('fetch', fetchMock);
    await callClaude([{ role: 'user', content: 'x' }], 'sys', env);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBe(MODEL_ID);
  });

  it('exports sane constants', () => {
    expect(CLAUDE_UNAVAILABLE).not.toMatch(/SAFE/i); // must never look like a verdict
    expect(MODEL_ID).toMatch(/^claude-/);
    for (const v of Object.values(PRICES)) expect(v).toBeGreaterThan(0);
  });
});

// Live bug (2026-08-19): callClaudeStructured never set a temperature at
// all, so the API default (1.0, full sampling randomness) applied to a
// vision extraction task that is supposed to be objective transcription —
// the same label photo, resent, produced a different ingredient list
// (a preservative transcribed as "Potassium Sorbate" once, "Natamycin" the
// next). Defaults to 0 now; still overridable per-call.
describe('callClaudeStructured temperature default', () => {
  const env = { ANTHROPIC_KEY: 'test' };
  const tool = { name: 'report', input_schema: { type: 'object', properties: {} } };

  afterEach(() => vi.unstubAllGlobals());

  it('sends temperature: 0 by default', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200, json: async () => ({ content: [{ type: 'tool_use', input: {} }] }),
    });
    vi.stubGlobal('fetch', fetchMock);
    await callClaudeStructured([{ role: 'user', content: 'x' }], 'sys', env, tool);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.temperature).toBe(0);
  });

  it('still lets a caller override the temperature explicitly', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200, json: async () => ({ content: [{ type: 'tool_use', input: {} }] }),
    });
    vi.stubGlobal('fetch', fetchMock);
    await callClaudeStructured([{ role: 'user', content: 'x' }], 'sys', env, tool, 1200, null, 0.7);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.temperature).toBe(0.7);
  });
});
