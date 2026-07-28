// footer-hints.test.js — P1-53. Pure logic.
import { describe, it, expect } from 'vitest';
import { nextFooterHint } from '../src/footer-hints.js';

describe('nextFooterHint', () => {
  it('returns a non-empty string for any input', () => {
    for (const n of [0, 1, 2, 3, 4, 100, undefined, null, NaN]) {
      expect(typeof nextFooterHint(n)).toBe('string');
      expect(nextFooterHint(n).length).toBeGreaterThan(0);
    }
  });

  // The pool is down to ONE hint (2026-07-27): 'Say "my profile"...' was
  // removed because the new "🔍 Checked as:" line shows the profile inline
  // on every verdict, which beats inviting a round trip to go look at it.
  // The rotation MECHANISM stays — it costs nothing and the pool grows
  // again the moment there's a second thing worth saying — so this pins
  // that it still indexes safely rather than that it varies.
  it('indexes safely across a run of seeds, whatever the pool size', () => {
    const seen = new Set([0, 1, 2, 3].map((n) => nextFooterHint(n)));
    expect(seen.size).toBeGreaterThanOrEqual(1);
    for (const hint of seen) expect(typeof hint).toBe('string');
  });

  it('no longer advertises "my profile" — the verdict states the profile inline now', () => {
    const all = [0, 1, 2, 3].map((n) => nextFooterHint(n)).join(' ');
    expect(all.toLowerCase()).not.toContain('my profile');
  });

  it('is deterministic for the same input', () => {
    expect(nextFooterHint(7)).toBe(nextFooterHint(7));
  });

  it('handles missing/invalid seeds without throwing (defaults sanely)', () => {
    expect(() => nextFooterHint(undefined)).not.toThrow();
    expect(() => nextFooterHint(null)).not.toThrow();
    expect(() => nextFooterHint(NaN)).not.toThrow();
    expect(() => nextFooterHint(-5)).not.toThrow();
  });

  // 2026-07-25: "Reply "why" for details" removed from the rotation (and
  // from every hardcoded verdict hint) per explicit user request — it was
  // showing up on every verdict regardless of relevance. "why"/"details"
  // still work as commands; they just aren't advertised in the footer
  // anymore.
  it('never mentions "why" — removed from the rotation per user request', () => {
    const all = [0, 1, 2, 3].map((n) => nextFooterHint(n)).join(' ');
    expect(all.toLowerCase()).not.toContain('why');
  });
});
