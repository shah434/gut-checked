// ============================================
// rule-set-version.test.js — INGREDIENT_ENGINE_SPEC.md §4 "Cache
// invalidation". The whole point of ruleSetVersion() is that it moves when
// the DATA moves — these tests prove that by mutating a real module's
// exports isn't possible from outside, so instead we prove the two
// properties that actually matter: stability across repeated calls (the
// memoization), and that the hash is a genuine function of TAG_LIST +
// thresholds by re-deriving it independently and comparing.
// ============================================
import { describe, it, expect } from 'vitest';
import { ruleSetVersion } from '../src/rule-set-version.js';
import { TAG_LIST } from '../src/watchlist.js';
import { HIGH_SOLID, HIGH_LIQUID, LOW_FIBER_SOLID } from '../src/nutrition-claims.js';
import { CLAIM_RULES } from '../src/label-claims.js';

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

describe('ruleSetVersion', () => {
  it('is a short hex string', async () => {
    const v = await ruleSetVersion();
    expect(v).toMatch(/^[0-9a-f]{12}$/);
  });

  it('is stable across repeated calls (memoized, same isolate)', async () => {
    const v1 = await ruleSetVersion();
    const v2 = await ruleSetVersion();
    expect(v1).toBe(v2);
  });

  it('is genuinely derived from TAG_LIST + thresholds + claim rules — an independent re-hash matches', async () => {
    const payload = stableStringify({
      tags: TAG_LIST,
      thresholds: { HIGH_SOLID, HIGH_LIQUID, LOW_FIBER_SOLID },
      claims: CLAIM_RULES,
    });
    const independent = (await sha256Hex(payload)).slice(0, 12);
    expect(await ruleSetVersion()).toBe(independent);
  });

  it('the claim rules are actually IN the hash — dropping them changes it', async () => {
    // The regression guard for 2026-08-22: label-claims.js decides verdicts,
    // so a pattern edit (adding a language, widening the negation) has to age
    // out every entry cached under the old patterns. If CLAIM_RULES ever falls
    // out of the payload, this fails instead of the fix silently going
    // invisible on already-scanned products for the full 90-day TTL.
    const withClaims = stableStringify({
      tags: TAG_LIST,
      thresholds: { HIGH_SOLID, HIGH_LIQUID, LOW_FIBER_SOLID },
      claims: CLAIM_RULES,
    });
    const withoutClaims = stableStringify({
      tags: TAG_LIST,
      thresholds: { HIGH_SOLID, HIGH_LIQUID, LOW_FIBER_SOLID },
    });
    expect(withClaims).not.toBe(withoutClaims);
    expect(await ruleSetVersion()).toBe((await sha256Hex(withClaims)).slice(0, 12));
  });

  it('CLAIM_RULES survives stableStringify as real content, not empty regex objects', async () => {
    // JSON.stringify(/x/) is "{}" — hashing the regex literals directly would
    // give the SAME hash for every possible pattern set, which is a hash that
    // silently never moves. CLAIM_RULES stores sources as strings for this
    // reason; this pins that it stayed that way.
    const s = stableStringify(CLAIM_RULES);
    expect(s).toContain('gluten');
    expect(s).not.toContain('"patterns":{"vegan":[{}]');
  });

  it('would move if a tag were added — reordering keys in an object must not, since that is a harmless refactor', async () => {
    // Same content, different key ORDER — the exact refactor the spec warns
    // stableStringify must survive without moving the hash.
    const a = stableStringify({ b: 2, a: 1 });
    const b = stableStringify({ a: 1, b: 2 });
    expect(a).toBe(b);

    // Real content change DOES move it.
    const c = stableStringify({ a: 1, b: 3 });
    expect(a).not.toBe(c);
  });
});
