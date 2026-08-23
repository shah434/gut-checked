// ============================================
// commands-quantity.test.js — handleCommand's "how much is okay?" path
// (SPEC_ANSWER_ENGINE_2026-08-21.md §4).
//
// Same mock shape as commands-why.test.js: this handler reads the SAME
// why_snapshots row "why" reads, and must reach the SAME two conclusions
// that file's own discipline requires — a broken/uncertain rule gets no
// invented amount (rule 7, INGREDIENT_ENGINE_SPEC.md), a clean verdict gets
// a real, sourced per-100g number reused from computePanelFacts, never a
// new one computed here.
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

afterEach(() => vi.unstubAllGlobals());

const sentMessages = (calls) => calls
  .filter((c) => c.url.includes('graph.facebook.com'))
  .map((c) => c.opts.body);

describe('quantity — no recent scan', () => {
  it('declines plainly instead of falling through to Claude', async () => {
    const calls = mockAll(null);
    expect(await handleCommand(phone, 'how much can i have', 'text', user, env, track, null)).toBe(true);
    expect(sentMessages(calls).join('\n')).toMatch(/scan a label/i);
  });
});

describe('quantity — safety axis (a rule is broken)', () => {
  const profile = {
    hasProfile: true, profileLabel: 'no peanuts',
    restrictions: [{ category: 'peanut', label: 'peanut allergy', violatingTags: ['peanut'] }],
    overrides: {},
  };
  const payload = {
    productName: 'Peanut Snack',
    taggedIngredients: [{ name: 'Peanut', tag: 'peanut', confidence: 1, source: 'dictionary' }],
    profile,
  };

  it('gives no amount, names the ingredient, never invents a threshold', async () => {
    const calls = mockAll(liveRow(payload));
    expect(await handleCommand(phone, 'is a little bit okay', 'text', user, env, track, null)).toBe(true);
    const msg = sentMessages(calls).join('\n');
    expect(msg).toMatch(/peanut/i);
    expect(msg).not.toMatch(/\d+\s*(bite|piece|gram|teaspoon)s?\s+(a|per)\s+day/i);
    expect(msg).toMatch(/yours to decide/i);
  });
});

describe('quantity — disclosure mode still hits the safety axis for a vegCall violation', () => {
  // No `profile` on the snapshot at all → evaluateVerdict falls to
  // evaluateDisclosure, whose own vegCall (default-vegetarian lens) must
  // still route here — a gelatin question with no rules SET yet must not
  // silently skip to sugar/salt numbers as if nothing were flagged.
  const payload = {
    productName: 'Gummy Bears',
    taggedIngredients: [{ name: 'Gelatin', tag: 'gelatin', confidence: 1, source: 'dictionary' }],
  };

  it('still declines to name an amount', async () => {
    const calls = mockAll(liveRow(payload));
    expect(await handleCommand(phone, 'just one', 'text', user, env, track, null)).toBe(true);
    const msg = sentMessages(calls).join('\n');
    expect(msg).toMatch(/gelatin/i);
    expect(msg).toMatch(/yours to decide/i);
    expect(msg).not.toMatch(/per 100g/i);
  });
});

describe('quantity — panel axis (a clean verdict, real numbers)', () => {
  const profile = { hasProfile: true, profileLabel: 'vegetarian', restrictions: [], overrides: {} };
  const payload = {
    productName: 'Sweet Biscuit',
    taggedIngredients: [{ name: 'Sugar', tag: null, confidence: 1, source: 'dictionary' }],
    profile,
    nutriments: { sugars: 40, fiber: 1, satfat: 2, sodium: 0.1 },
    isLiquid: false,
  };

  it('quotes a real per-100g figure sourced from computePanelFacts, not an invented one', async () => {
    const calls = mockAll(liveRow(payload));
    expect(await handleCommand(phone, 'how much sugar is in this', 'text', user, env, track, null)).toBe(true);
    const msg = sentMessages(calls).join('\n');
    expect(msg).toMatch(/per 100g/i);
    expect(msg).toMatch(/sugar/i);
    expect(msg).not.toMatch(/\d+\s+(a|per)\s+day is fine/i);
  });

  it('gives the honest no-data answer when the snapshot carries no nutriments', async () => {
    const calls = mockAll(liveRow({ ...payload, nutriments: null }));
    expect(await handleCommand(phone, 'how much is okay', 'text', user, env, track, null)).toBe(true);
    expect(sentMessages(calls).join('\n')).toMatch(/don't have nutrition numbers/i);
  });
});

describe('quantity — weakSource snapshot with no hit (SPEC_WEAK_SOURCE_2026-08-23.md §3.4)', () => {
  // Every why_snapshot with weakSource:true saved before that spec shipped
  // is exactly this shape: a clean web-sourced read, no violation. Replaying
  // evaluateVerdict against it now returns the weak_source_unresolved
  // sentinel — safetyAxis must not crash trying to read .verdict off it.
  const profile = { hasProfile: true, profileLabel: 'vegetarian', restrictions: [], overrides: {} };
  const payload = {
    productName: 'Wally and Whiz Pink Grapefruit with Apricot',
    taggedIngredients: [{ name: 'Sugar', tag: null, confidence: 1, source: 'dictionary' }],
    profile,
    weakSource: true,
  };

  it('declines with an honest message instead of crashing or inventing a panel answer', async () => {
    const calls = mockAll(liveRow(payload));
    expect(await handleCommand(phone, 'how much is okay', 'text', user, env, track, null)).toBe(true);
    const msg = sentMessages(calls).join('\n');
    expect(msg).toMatch(/couldn't be confirmed/i);
    expect(msg).not.toMatch(/per 100g/i);
  });
});

describe('quantity — pending state wins, same guard as pause/resume', () => {
  it('does not fire while a picker is armed', async () => {
    const armedUser = { ...user, pending_action: JSON.stringify({ need: 'diet_pick', intent: { journey: 'food', params: {} } }) };
    const calls = mockAll(null);
    const handled = await handleCommand(phone, 'just one', 'text', armedUser, env, track, null);
    expect(handled).toBe(false);
    expect(sentMessages(calls).length).toBe(0);
  });
});
