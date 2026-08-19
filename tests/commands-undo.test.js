// ============================================
// commands-undo.test.js — handleCommand's "Undo" button path (2026-08-18
// rework: per-removal Supabase rows, not a shared undo:<phone> KV key — see
// rule-undo.js's header for the two live bugs this replaced).
//
// A tapped "Undo" button sends its own id back as text (`rule_undo:<undoId>`,
// worker.js's extractInteractiveText) and must resolve to THAT exact removal,
// never a different one.
// ============================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { handleCommand } from '../src/commands.js';

const env = {
  SUPABASE_URL: 'https://example.test',
  SUPABASE_KEY: 'k',
  PHONE_NUMBER_ID: '123',
  WHATSAPP_TOKEN: 't',
  ANTHROPIC_KEY: 'a',
  KV: { get: vi.fn(async () => null), put: vi.fn(async () => {}), delete: vi.fn(async () => {}) },
};

const phone = '15551234567';
const track = () => {};

// `undoRow` — when set, every GET to /rule_undos returns exactly this one
// row (or its own array). null means "nothing found" (empty array).
function mockAll(undoRow) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    const u = String(url);
    calls.push({ url: u, opts });
    if (u.includes('graph.facebook.com')) return { ok: true, json: async () => ({}) };
    if (u.includes('/rule_undos') && (!opts || opts.method === undefined || opts.method === 'GET')) {
      return { ok: true, json: async () => (undoRow ? [undoRow] : []) };
    }
    return { ok: true, json: async () => ([{}]), text: async () => '', headers: { get: () => '0-0/0' } };
  }));
  return calls;
}

const liveRow = (rules) => ({ rules, expires_at: new Date(Date.now() + 60 * 1000).toISOString() });

const user = { base_diet: 'vegetarian', confirmed_profiles: [] };

afterEach(() => vi.unstubAllGlobals());

describe('a tapped "Undo" button — removal-scoped, id `rule_undo:<undoId>`', () => {
  it('resolves to the exact removal the button was attached to', async () => {
    const calls = mockAll(liveRow(['peanut']));
    expect(await handleCommand(phone, 'rule_undo:22222222-2222-2222-2222-222222222222', 'text', user, env, track, null)).toBe(true);
    const readCall = calls.find((c) => c.url.includes('/rule_undos') && (!c.opts.method || c.opts.method === 'GET'));
    expect(readCall.url).toContain('undo_id=eq.22222222-2222-2222-2222-222222222222');
    expect(readCall.url).toContain('phone_number=eq.15551234567');
    const msgs = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(msgs.join('\n')).toMatch(/Put back/);
  });

  // The core fix this whole rework exists for (Bug B): an unmatched id must
  // fail safe — "nothing to undo" — never fall back to undoing some other,
  // newer removal.
  it('an unmatched undo id says "nothing to undo", never undoes a different removal', async () => {
    const calls = mockAll(null); // no row matches this undo_id
    expect(await handleCommand(phone, 'rule_undo:00000000-0000-0000-0000-000000000000', 'text', user, env, track, null)).toBe(true);
    const msgs = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(msgs.join('\n')).toMatch(/Nothing recent to undo/);
  });

  it('a bare "rule_undo" (no id) does NOT resolve as an undo — falls through', async () => {
    const calls = mockAll(liveRow(['peanut']));
    expect(await handleCommand(phone, 'rule_undo', 'text', user, env, track, null)).toBe(false);
    const reads = calls.filter((c) => c.url.includes('/rule_undos') && (!c.opts.method || c.opts.method === 'GET'));
    expect(reads.length).toBe(0);
  });
});
