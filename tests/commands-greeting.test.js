// ============================================
// commands-greeting.test.js — handleCommand's bare-greeting split
// (W3, docs/SPEC_UX_REMEDIATION_2026-08-24.md). A user who has messaged
// before ("hi", six months and eighty scans in) used to get the identical
// first-time welcome as someone who has never talked to Gut Checked — same body,
// same re-explanation of what it is and how to use it.
//
// Same shape as commands-compare.test.js: fetch stubbed for both Supabase
// and WhatsApp, handleCommand exercised end-to-end.
// ============================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { handleCommand, isBareGreeting } from '../src/commands.js';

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

function mockAll() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (String(url).includes('graph.facebook.com')) return { ok: true, json: async () => ({}) };
    return { ok: true, json: async () => ([{}]), text: async () => '', headers: { get: () => '0-0/0' } };
  }));
  return calls;
}

const sentBodies = (calls) => calls
  .filter((c) => c.url.includes('graph.facebook.com'))
  .map((c) => JSON.parse(c.opts.body));

afterEach(() => vi.unstubAllGlobals());

describe('bare greeting — new vs. returning', () => {
  it('a user with no last_message_at (should not reach here per worker.js, but a safe default) gets the full welcome', async () => {
    const calls = mockAll();
    const user = { base_diet: 'vegetarian', confirmed_profiles: [], pending_action: null };
    expect(await handleCommand(phone, 'hi', 'text', user, env, track, null)).toBe(true);
    const body = sentBodies(calls).find((b) => b.interactive)?.interactive?.body?.text
      || sentBodies(calls).find((b) => b.text)?.text?.body;
    expect(body).toMatch(/I'm Gut Checked/);
  });

  it('a user WITH last_message_at gets the short returning line, not the full welcome', async () => {
    const calls = mockAll();
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: [], pending_action: null,
      last_message_at: '2026-08-01T00:00:00.000Z',
    };
    expect(await handleCommand(phone, 'hello', 'text', user, env, track, null)).toBe(true);
    const body = sentBodies(calls).find((b) => b.interactive)?.interactive?.body?.text
      || sentBodies(calls).find((b) => b.text)?.text?.body;
    expect(body).not.toMatch(/I'm Gut Checked/);
    expect(body).toMatch(/what can i help with/i);
  });

  it('the returning line still offers the same tappable rows (sunrise/sunset/restaurants)', async () => {
    const calls = mockAll();
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: [], pending_action: null,
      last_message_at: '2026-08-01T00:00:00.000Z',
    };
    await handleCommand(phone, 'hi', 'text', user, env, track, null);
    const sent = sentBodies(calls).find((b) => b.interactive);
    const rowIds = sent?.interactive?.action?.sections?.[0]?.rows?.map((r) => r.id) || [];
    expect(rowIds).toContain('What time is sunrise');
  });

  it('"help" (not a bare greeting) always gets the full menu, new or returning — unaffected by this change', async () => {
    const calls = mockAll();
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: [], pending_action: null,
      last_message_at: '2026-08-01T00:00:00.000Z',
    };
    expect(await handleCommand(phone, 'help', 'text', user, env, track, null)).toBe(true);
    const body = sentBodies(calls).find((b) => b.interactive)?.interactive?.body?.text
      || sentBodies(calls).find((b) => b.text)?.text?.body;
    expect(body).toMatch(/I'm Gut Checked/);
  });
});

// The product was renamed from Samta to Gut Checked. Old wa.me links and
// habits still send the old name, so both must count as a bare greeting.
describe('greeting by name', () => {
  it.each(['Hi Gut Checked!', 'hello gutchecked', 'Hi Samta!'])('%s is a bare greeting', (text) => {
    expect(isBareGreeting(text)).toBe(true);
  });
});
