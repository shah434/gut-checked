// ============================================
// commands-compare.test.js — handleCommand's comparison path
// (SPEC_ANSWER_ENGINE_2026-08-21.md §5). No button — typed trigger only.
// Reads the two most recent why_snapshots rows for the phone; never
// rescans, never picks a winner.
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
const user = { base_diet: 'vegetarian', confirmed_profiles: [], pending_action: null };

function mockAll(rows) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    const u = String(url);
    calls.push({ url: u, opts });
    if (u.includes('graph.facebook.com')) return { ok: true, json: async () => ({}) };
    if (u.includes('/why_snapshots') && (!opts || opts.method === undefined || opts.method === 'GET')) {
      return { ok: true, json: async () => rows };
    }
    return { ok: true, json: async () => ([{}]), text: async () => '', headers: { get: () => '0-0/0' } };
  }));
  return calls;
}

function liveRow(payload) {
  return { payload, expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString() };
}

afterEach(() => vi.unstubAllGlobals());

const sentMessages = (calls) => calls
  .filter((c) => c.url.includes('graph.facebook.com'))
  .map((c) => c.opts.body);

describe('compare — not enough scans', () => {
  it('says so with zero recent scans, never errors', async () => {
    const calls = mockAll([]);
    expect(await handleCommand(phone, 'compare', 'text', user, env, track, null)).toBe(true);
    expect(sentMessages(calls).join('\n')).toMatch(/don't have any recent scans/i);
  });

  it('says so with exactly one recent scan', async () => {
    const calls = mockAll([liveRow({ productName: 'Solo Snack', taggedIngredients: [] })]);
    expect(await handleCommand(phone, 'which one', 'text', user, env, track, null)).toBe(true);
    expect(sentMessages(calls).join('\n')).toMatch(/only got one/i);
  });
});

describe('compare — safety axis, never a winner', () => {
  const vegProfile = { hasProfile: true, profileLabel: 'vegetarian', restrictions: [
    { category: 'vegetarian', label: 'vegetarian', violatingTags: ['egg'] },
  ], overrides: {} };

  const good_day = liveRow({
    productName: 'Britannia Good Day',
    taggedIngredients: [{ name: 'Egg Solids', tag: 'egg', confidence: 1, source: 'dictionary' }],
    profile: vegProfile,
    nutriments: { sugars: 24 },
  });
  const hide_seek = liveRow({
    productName: 'Parle Hide & Seek',
    taggedIngredients: [],
    profile: vegProfile,
    nutriments: { sugars: 31 },
  });

  it('names both products, states which rule each breaks, never says better/worse', async () => {
    const calls = mockAll([good_day, hide_seek]);
    expect(await handleCommand(phone, 'compare these', 'text', user, env, track, null)).toBe(true);
    const msg = sentMessages(calls).join('\n');
    expect(msg).toMatch(/Britannia Good Day/);
    expect(msg).toMatch(/Parle Hide & Seek/);
    expect(msg).toMatch(/breaks vegetarian/i);
    expect(msg).toMatch(/nothing here breaks/i);
    expect(msg).not.toMatch(/better|worse|winner/i);
    // the deliberate example the spec calls out: the one that PASSES the
    // rules is the one with MORE sugar — proof the numbers aren't ranked
    expect(msg).toMatch(/24g/);
    expect(msg).toMatch(/31g/);
  });
});

describe('compare — missing data on one side is stated, not filled', () => {
  const profile = { hasProfile: true, profileLabel: 'vegetarian', restrictions: [], overrides: {} };
  const withSugar = liveRow({ productName: 'Has Data', taggedIngredients: [], profile, nutriments: { sugars: 12 } });
  const noSugar = liveRow({ productName: 'No Data', taggedIngredients: [], profile, nutriments: null });

  it('states the gap by name instead of inventing or omitting silently', async () => {
    const calls = mockAll([withSugar, noSugar]);
    expect(await handleCommand(phone, 'vs', 'text', user, env, track, null)).toBe(true);
    const msg = sentMessages(calls).join('\n');
    expect(msg).toMatch(/12g/);
    expect(msg).toMatch(/don't have sugar figures for No Data/i);
  });
});

describe('compare — one side is a weakSource snapshot with no hit (SPEC_WEAK_SOURCE_2026-08-23.md §3.4)', () => {
  const profile = { hasProfile: true, profileLabel: 'vegetarian', restrictions: [], overrides: {} };
  const clean = liveRow({ productName: 'Has Data', taggedIngredients: [], profile, nutriments: { sugars: 12 } });
  const weak = liveRow({
    productName: 'Wally and Whiz Pink Grapefruit with Apricot',
    taggedIngredients: [{ name: 'Sugar', tag: null, confidence: 1, source: 'dictionary' }],
    profile, weakSource: true,
  });

  it('states the unconfirmed side by name instead of crashing or claiming it breaks nothing', async () => {
    const calls = mockAll([clean, weak]);
    expect(await handleCommand(phone, 'compare these', 'text', user, env, track, null)).toBe(true);
    const msg = sentMessages(calls).join('\n');
    expect(msg).toMatch(/Wally and Whiz Pink Grapefruit with Apricot — couldn't be confirmed off the label\./);
    expect(msg).not.toMatch(/Wally and Whiz Pink Grapefruit with Apricot — nothing here breaks/);
  });
});

describe('compare — pending state wins, same guard as pause/quantity', () => {
  it('does not fire while a picker is armed', async () => {
    const armedUser = { ...user, pending_action: JSON.stringify({ need: 'diet_pick', intent: { journey: 'food', params: {} } }) };
    const calls = mockAll([]);
    const handled = await handleCommand(phone, 'compare', 'text', armedUser, env, track, null);
    expect(handled).toBe(false);
    expect(sentMessages(calls).length).toBe(0);
  });
});
