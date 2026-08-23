// ============================================
// route-profile-fallback.test.js — the profile-command Haiku router
// (2026-08-22, live bugs: "Clear my allergens" / "Clear my diet" dead-ended
// to the food journey). fetch is stubbed — no network, no live API cost.
//
// What this file exists to guarantee: Claude can only ever hand back one of
// a fixed, closed set of labels — never free text, never something outside
// PROFILE_FALLBACK_ACTIONS. worker.js's dispatch table is what actually
// calls a real function; this file only proves the label contract holds.
// ============================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { routeProfileFallback, PROFILE_FALLBACK_ACTIONS } from '../src/route-profile-fallback.js';

const env = { ANTHROPIC_KEY: 'test' };
const mockReply = (text) => ({
  status: 200,
  json: async () => ({ content: [{ text }], usage: { input_tokens: 10, output_tokens: 5 } }),
});

afterEach(() => vi.unstubAllGlobals());

describe('PROFILE_FALLBACK_ACTIONS — the closed set', () => {
  it('is exactly the six real commands plus none', () => {
    expect([...PROFILE_FALLBACK_ACTIONS].sort()).toEqual(
      ['add_allergy', 'clear_allergies', 'diet_menu', 'none', 'profile_view', 'reset', 'rules_picker'].sort()
    );
  });
});

describe('routeProfileFallback — valid responses', () => {
  it('returns the action for each real label Claude can send', async () => {
    for (const action of PROFILE_FALLBACK_ACTIONS) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(mockReply(JSON.stringify({ action }))));
      expect(await routeProfileFallback('clear my allergens', env)).toEqual({ action });
    }
  });

  it('tolerates surrounding prose around the JSON', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      mockReply('Sure, here you go:\n{"action":"diet_menu"}\nHope that helps!')
    ));
    expect(await routeProfileFallback('clear my diet', env)).toEqual({ action: 'diet_menu' });
  });
});

describe('worker.js dispatch table stays in sync with the closed set', () => {
  // The one gap this file's header warns about: a label with no matching
  // dispatch entry FEELS handled (Claude answered, tracked, returned OK)
  // while nothing actually happened. Every real action (all but 'none') must
  // have exactly one dispatch line in worker.js.
  it('every non-none action has a dispatch entry in worker.js', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../worker.js', import.meta.url), 'utf8'));
    for (const action of PROFILE_FALLBACK_ACTIONS) {
      if (action === 'none') continue;
      expect(src, `no dispatch entry for "${action}"`).toMatch(new RegExp(`\\b${action}:\\s*\\(\\)\\s*=>`));
    }
  });
});

describe('routeProfileFallback — the safety net (anything not in the closed set → null)', () => {
  it('rejects a label Claude invented outside the set', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(mockReply('{"action":"delete_my_account"}')));
    expect(await routeProfileFallback('x', env)).toBeNull();
  });

  it('rejects malformed JSON', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(mockReply('not json at all')));
    expect(await routeProfileFallback('x', env)).toBeNull();
  });

  it('returns null, never throws, on an API failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 529, json: async () => ({ error: {} }) }));
    expect(await routeProfileFallback('x', env)).toBeNull();
  });

  it('returns null, never throws, on a network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('boom')));
    expect(await routeProfileFallback('x', env)).toBeNull();
  });

  it('returns null on missing action field', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(mockReply('{}')));
    expect(await routeProfileFallback('x', env)).toBeNull();
  });
});
