// ============================================
// commands-why.test.js — handleCommand's "why"/"details"/"Explain more" path
// (2026-08-17 rework: per-scan Supabase rows, not a shared why:<phone> KV
// key — see why-snapshot.js's header for the two live bugs this replaced).
//
// Two shapes: a bare typed "why"/"details" (no scan id — falls back to the
// newest scan for this phone) and a TAPPED "Explain more" button, which
// sends its own id back as text (`why:<scanId>`, worker.js's
// extractInteractiveText) and must resolve to THAT exact scan, never a
// different one.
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

// `whySnapshotRow` — when set, every GET to /why_snapshots returns exactly
// this one row (or its own array). null means "nothing found" (empty array).
function mockAll(whySnapshotRow) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    const u = String(url);
    calls.push({ url: u, opts });
    if (u.includes('graph.facebook.com')) return { ok: true, json: async () => ({}) };
    if (u.includes('/why_snapshots') && (!opts || opts.method === undefined || opts.method === 'GET')) {
      return { ok: true, json: async () => (whySnapshotRow ? [whySnapshotRow] : []) };
    }
    return { ok: true, json: async () => ([{}]), text: async () => '', headers: { get: () => '0-0/0' } };
  }));
  return calls;
}

function liveRow(payload) {
  return { payload, expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString() };
}

const user = { base_diet: 'vegetarian', confirmed_profiles: [] };

const samplePayload = {
  productName: 'Gummy Bears',
  taggedIngredients: [{ name: 'Gelatin', tag: 'gelatin', confidence: 1, source: 'dictionary' }],
};

afterEach(() => vi.unstubAllGlobals());

describe('bare typed "why"/"details" — falls back to the newest scan for this phone', () => {
  it('"why" with no snapshot ever written says so, not an error', async () => {
    const calls = mockAll(null);
    expect(await handleCommand(phone, 'why', 'text', user, env, track, null)).toBe(true);
    const msgs = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(msgs.join('\n')).toMatch(/Nothing recent to explain/i);
  });

  it('"why" with a live snapshot renders the explain-more panel', async () => {
    const calls = mockAll(liveRow(samplePayload));
    expect(await handleCommand(phone, 'why', 'text', user, env, track, null)).toBe(true);
    const msgs = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(msgs.join('\n')).toMatch(/Gummy Bears/);
    // Queried by phone only — no scan id in a bare typed "why".
    const readCall = calls.find((c) => c.url.includes('/why_snapshots') && (!c.opts.method || c.opts.method === 'GET'));
    expect(readCall.url).toContain('phone_number=eq.15551234567');
    expect(readCall.url).not.toContain('scan_id');
  });

  it('"details" is the same trigger as "why"', async () => {
    const calls = mockAll(liveRow(samplePayload));
    expect(await handleCommand(phone, 'details', 'text', user, env, track, null)).toBe(true);
    const msgs = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(msgs.join('\n')).toMatch(/Gummy Bears/);
  });

  it('case-insensitive, trims whitespace', async () => {
    const calls = mockAll(liveRow(samplePayload));
    expect(await handleCommand(phone, '  WHY  ', 'text', user, env, track, null)).toBe(true);
    const msgs = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(msgs.join('\n')).toMatch(/Gummy Bears/);
  });
});

describe('a tapped "Explain more" button — scan-scoped, id `why:<scanId>`', () => {
  it('resolves to the exact scan the button was attached to', async () => {
    const calls = mockAll(liveRow(samplePayload));
    expect(await handleCommand(phone, 'why:11111111-1111-1111-1111-111111111111', 'text', user, env, track, null)).toBe(true);
    const readCall = calls.find((c) => c.url.includes('/why_snapshots') && (!c.opts.method || c.opts.method === 'GET'));
    expect(readCall.url).toContain('scan_id=eq.11111111-1111-1111-1111-111111111111');
    expect(readCall.url).toContain('phone_number=eq.15551234567');
    const msgs = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(msgs.join('\n')).toMatch(/Gummy Bears/);
  });

  // The core fix this whole rework exists for: a stale/unpropagated/wrong
  // scan id must NEVER silently show a different product's data. It must
  // fail safe — the same "nothing recent" message a genuine miss gets —
  // never fall back to guessing at some other snapshot.
  it('an unmatched scan id says "nothing recent", never shows a different scan', async () => {
    const calls = mockAll(null); // no row matches this scan_id
    expect(await handleCommand(phone, 'why:00000000-0000-0000-0000-000000000000', 'text', user, env, track, null)).toBe(true);
    const msgs = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(msgs.join('\n')).toMatch(/Nothing recent to explain/i);
  });
});

describe('weakSource snapshot with no hit (SPEC_WEAK_SOURCE_2026-08-23.md §3.4)', () => {
  // Every why_snapshot with weakSource:true saved before that spec shipped
  // is exactly this shape: a clean web-sourced read, no violation.
  // evaluateVerdict now returns the weak_source_unresolved sentinel for it —
  // this must degrade to an honest decline, not spread `undefined.mode` /
  // crash trying to build the explain-more panel from it.
  const weakSourcePayload = {
    productName: 'Wally and Whiz Pink Grapefruit with Apricot',
    taggedIngredients: [{ name: 'Sugar', tag: null, confidence: 1, source: 'dictionary' }],
    profile: { hasProfile: true, profileLabel: 'vegetarian', restrictions: [], overrides: {} },
    weakSource: true,
  };

  it('"why" on a pre-existing weakSource snapshot declines instead of throwing', async () => {
    const calls = mockAll(liveRow(weakSourcePayload));
    expect(await handleCommand(phone, 'why', 'text', user, env, track, null)).toBe(true);
    const msgs = calls.filter((c) => c.url.includes('graph.facebook.com')).map((c) => c.opts.body);
    expect(msgs.join('\n')).toMatch(/couldn't be confirmed/i);
    expect(msgs.join('\n')).not.toMatch(/Wally and Whiz/);
  });
});
