// ============================================
// select-route-advisory.test.js — ticking a new allergy on the web form is
// followed by the "may contain" WhatsApp question
// (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md). Drives the real POST /api/select
// handler with Supabase + WhatsApp stubbed by URL.
// ============================================
import { describe, it, expect, vi, afterEach } from 'vitest';
vi.mock('../src/rebuild-food.js', () => ({ handleRebuildFood: vi.fn(async () => true) }));
import { handleSelectApi } from '../src/select-route.js';

const PHONE = '15550001111';
const env = {
  SUPABASE_URL: 'https://example.test', SUPABASE_KEY: 'k', PHONE_NUMBER_ID: '123', WHATSAPP_TOKEN: 't',
  KV: { get: vi.fn(async () => null), put: vi.fn(async () => {}), delete: vi.fn(async () => {}) },
};

function stub({ whatsappOk = true } = {}) {
  const user = {
    phone_number: PHONE, base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
    restricted_ingredients: [], ingredient_overrides: [], rule_advisory_warn: {}, pending_action: null,
  };
  const session = {
    token: 'tok', phone_number: PHONE, mode: 'profile_edit',
    prefill: { screen1: { visible: true, rows: [{ id: 'category:peanut' }, { id: 'category:egg' }] } },
    expires_at: new Date(Date.now() + 3600000).toISOString(),
  };
  const sent = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('graph.facebook.com')) {
      sent.push(JSON.parse(opts.body));
      return { ok: whatsappOk, status: whatsappOk ? 200 : 400, json: async () => ({}), text: async () => '' };
    }
    if (u.includes('/select_sessions')) {
      return { ok: true, status: 200, json: async () => ([session]), text: async () => '' };
    }
    if (u.includes('/users') && opts.method === 'PATCH') {
      Object.assign(user, JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ([user]), text: async () => '' };
    }
    if (u.includes('/users')) return { ok: true, status: 200, json: async () => ([user]), text: async () => '' };
    return { ok: true, status: 200, json: async () => ([{}]), text: async () => '', headers: { get: () => '0-0/0' } };
  }));
  return { sent, user };
}

const submit = (checked) => handleSelectApi(new Request('https://x.test/api/select', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: 'tok', payload: { screen1Checked: checked }, confirmed: true }),
}), env, null);

const textOf = (m) => m.text?.body || m.interactive?.body?.text || '';

afterEach(() => vi.unstubAllGlobals());

describe('the form → the "may contain" question', () => {
  it('ticking peanut sends the confirmation, then the question naming peanuts', async () => {
    const { sent } = stub();
    const res = await submit(['category:peanut']);
    expect((await res.json()).ok).toBe(true);
    const texts = sent.map(textOf);
    expect(texts[0]).toMatch(/peanut/i);
    const q = sent.find((m) => m.interactive?.action?.buttons?.some((b) => b.reply.title === 'Just warn me'));
    expect(q).toBeTruthy();
    expect(textOf(q)).toContain('may contain peanuts');
  });

  it('egg for a vegetarian: confirmation only, no question', async () => {
    const { sent } = stub();
    await submit(['category:egg']);
    expect(sent.some((m) => m.interactive)).toBe(false);
  });

  it('no question when the confirmation itself could not be delivered', async () => {
    const { sent } = stub({ whatsappOk: false });
    await submit(['category:peanut']);
    expect(sent.some((m) => m.interactive)).toBe(false);
  });
});
