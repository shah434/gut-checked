// Pure-logic tests for rule-undo.js (fetch is stubbed — no network).
// Per-removal Supabase rows, not a KV key (2026-08-18 rework) — see the
// module's own header for the two live bugs that caused it: Cloudflare
// KV's ~60s-minimum edge cache serving "nothing to undo" on a fast tap, and
// a single shared `undo:<phone>` slot undoing the wrong (newest) removal.
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  writeRuleUndo, readRuleUndo, deleteRuleUndo, deleteRuleUndos,
  purgeExpiredRuleUndos, generateRuleUndoId,
} from '../src/rule-undo.js';

const env = { SUPABASE_URL: 'https://example.test', SUPABASE_KEY: 'k' };

afterEach(() => vi.unstubAllGlobals());

describe('generateRuleUndoId', () => {
  it('returns a real UUID, different every call', () => {
    const a = generateRuleUndoId();
    const b = generateRuleUndoId();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });
});

describe('writeRuleUndo', () => {
  it('posts to rule_undos and returns the undo_id on success', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const undoId = await writeRuleUndo(env, '15551234567', ['peanut']);
    expect(undoId).toMatch(/^[0-9a-f-]{36}$/i);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.test/rest/v1/rule_undos');
    expect(opts.method).toBe('POST');
    const body = JSON.parse(opts.body);
    expect(body.undo_id).toBe(undoId);
    expect(body.phone_number).toBe('15551234567');
    expect(body.rules).toEqual(['peanut']);
  });

  it('expires_at is 15 min out, matching the old KV TTL', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const before = Date.now();
    await writeRuleUndo(env, '15551234567', ['peanut']);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    const msOut = new Date(body.expires_at).getTime() - before;
    expect(msOut).toBeGreaterThanOrEqual(15 * 60 * 1000 - 1000);
    expect(msOut).toBeLessThanOrEqual(15 * 60 * 1000 + 1000);
  });

  it('returns null, never throws, on an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(writeRuleUndo(env, '15551234567', ['peanut'])).resolves.toBeNull();
  });

  it('returns null, never throws or rejects, when fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(writeRuleUndo(env, '15551234567', ['peanut'])).resolves.toBeNull();
  });
});

describe('readRuleUndo — removal-specific (a tapped "Undo" button)', () => {
  it('filters by BOTH undo_id and phone_number — a guessed/leaked undo_id must never serve a different phone', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ rules: ['peanut'], expires_at: new Date(Date.now() + 60000).toISOString() }],
    });
    vi.stubGlobal('fetch', fetchMock);
    await readRuleUndo(env, '15551234567', 'undo-abc');
    const [url] = fetchMock.mock.calls[0];
    expect(url).toContain('undo_id=eq.undo-abc');
    expect(url).toContain('phone_number=eq.15551234567');
  });

  it('returns the removed rules when a live row matches', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ rules: ['peanut', 'sesame'], expires_at: new Date(Date.now() + 60000).toISOString() }],
    }));
    const rules = await readRuleUndo(env, '15551234567', 'undo-abc');
    expect(rules).toEqual(['peanut', 'sesame']);
  });

  it('returns null when no row matches (empty array)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
    expect(await readRuleUndo(env, '15551234567', 'undo-abc')).toBeNull();
  });

  it('returns null for an expired row, even though it still exists', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [{ rules: ['peanut'], expires_at: new Date(Date.now() - 1000).toISOString() }],
    }));
    expect(await readRuleUndo(env, '15551234567', 'undo-abc')).toBeNull();
  });

  it('returns null, never throws, on an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(readRuleUndo(env, '15551234567', 'undo-abc')).resolves.toBeNull();
  });

  it('returns null, never throws or rejects, when fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(readRuleUndo(env, '15551234567', 'undo-abc')).resolves.toBeNull();
  });
});

describe('deleteRuleUndo — consume one undone removal', () => {
  it('DELETEs by undo_id only, returns true on success', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const ok = await deleteRuleUndo(env, 'undo-abc');
    expect(ok).toBe(true);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.test/rest/v1/rule_undos?undo_id=eq.undo-abc');
    expect(opts.method).toBe('DELETE');
  });

  it('returns false, never throws, on an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(deleteRuleUndo(env, 'undo-abc')).resolves.toBe(false);
  });

  it('returns false, never throws or rejects, when fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(deleteRuleUndo(env, 'undo-abc')).resolves.toBe(false);
  });
});

describe('deleteRuleUndos — reset/clean-slate', () => {
  it('DELETEs by phone, returns true on success', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    const ok = await deleteRuleUndos(env, '15551234567');
    expect(ok).toBe(true);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('https://example.test/rest/v1/rule_undos?phone_number=eq.15551234567');
    expect(opts.method).toBe('DELETE');
  });

  it('returns false, never throws, on an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(deleteRuleUndos(env, '15551234567')).resolves.toBe(false);
  });

  it('returns false, never throws or rejects, when fetch rejects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    await expect(deleteRuleUndos(env, '15551234567')).resolves.toBe(false);
  });
});

describe('purgeExpiredRuleUndos — cron', () => {
  it('DELETEs rows past expires_at', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await purgeExpiredRuleUndos(env);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toContain('/rest/v1/rule_undos?expires_at=lt.');
    expect(opts.method).toBe('DELETE');
  });

  it('never throws on an HTTP error or a network rejection', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    await expect(purgeExpiredRuleUndos(env)).resolves.toBeUndefined();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    await expect(purgeExpiredRuleUndos(env)).resolves.toBeUndefined();
  });
});
