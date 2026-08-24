// ============================================
// coverage-insufficient.test.js — a verdict built from a PARTIALLY read
// label cannot claim ✅. INGREDIENT_ENGINE_SPEC.md's coverage.insufficient
// (2026-08-16), mirroring weak-source.test.js's own structure — same
// asymmetry, different cause: weakSource means no label was ever read
// (web copy instead); coverageInsufficient means a real label WAS read,
// but only part of it (panel cut off, curved out of frame, or a
// structured source's own text truncated mid-item).
//
// THE RULE: a partial read can prove PRESENCE but never ABSENCE. A
// violation found in half a list is still proof it's there — so a
// coverage-insufficient ❌ or ❓ (from something actually found) stays as
// it was. "Nothing found" in a partial read is not evidence nothing is
// there — so a coverage-insufficient ✅ must become ❓. Only the positive
// claim degrades.
// ============================================
import { describe, it, expect } from 'vitest';
import { evaluateVerdict } from '../src/verdict-eval.js';
import { renderVerdict } from '../src/verdict.js';

const ing = (name, tag = null, source = 'dictionary') => ({ name, tag, confidence: 1, source });
const restriction = (category, label, violatingTags) => ({ category, label, violatingTags });
const profile = (label, restrictions, overrides = {}) => ({
  hasProfile: true, profileLabel: label, restrictions, overrides,
});
const VEG = profile('Vegetarian', [restriction('vegetarian', 'Vegetarian', ['gelatin', 'carmine'])]);

describe('coverage insufficient — disclosure mode (no diet set)', () => {
  it('degrades a clean read to ❓ instead of claiming Vegetarian', () => {
    const out = evaluateVerdict([ing('carbonated water')], null, { coverageInsufficient: true });
    expect(out.vegCall.verdict).toBe('uncertain');
    expect(out.vegCall.coverageInsufficient).toBe(true);
    expect(out.vegCall.deciding).toBeNull(); // the doubt is COVERAGE, not one ingredient
  });

  it('keeps a hard ❌ hard — presence is still provable from a partial read', () => {
    const out = evaluateVerdict([ing('gelatin', 'gelatin')], null, { coverageInsufficient: true });
    expect(out.vegCall.verdict).toBe('not_safe');
    expect(out.vegCall.deciding.name).toBe('gelatin');
  });

  it('is unchanged when coverage was complete', () => {
    const out = evaluateVerdict([ing('carbonated water')], null, { coverageInsufficient: false });
    expect(out.vegCall.verdict).toBe('safe');
  });
});

describe('coverage insufficient — verdict mode (diet set)', () => {
  it('degrades a clean read to ❓', () => {
    const out = evaluateVerdict([ing('carbonated water')], VEG, { coverageInsufficient: true });
    expect(out.verdict).toBe('uncertain');
    expect(out.uncertain.coverageInsufficient).toBe(true);
    expect(out.uncertain.reason).toContain("couldn't read the whole label");
    // Offers a clear next step, not just the problem — and a second route
    // (barcode), same house pattern as branch B's own guided asks.
    expect(out.uncertain.reason).toContain('clearer picture');
    expect(out.uncertain.reason).toContain('barcode');
  });

  it('keeps a hard ❌ hard', () => {
    const out = evaluateVerdict([ing('gelatin', 'gelatin')], VEG, { coverageInsufficient: true });
    expect(out.verdict).toBe('not_safe');
  });

  it('keeps an existing ❓ found in the partial read — a violation in half a list is still proof', () => {
    const out = evaluateVerdict(
      [ing('mono- and diglycerides', 'emulsifier_471_472')],
      profile('Vegetarian', [restriction('vegetarian', 'Vegetarian', ['emulsifier_471_472'])]),
      { coverageInsufficient: true }
    );
    expect(out.verdict).toBe('uncertain');
    expect(out.uncertain.coverageInsufficient).toBeUndefined();
    expect(out.uncertain.reason).toContain('mono- and diglycerides');
  });

  it('does not offer the uncertain object to the OFF auto-lookup path', () => {
    // Same reasoning as weakSource: no specific tag to corroborate when the
    // doubt is about coverage, not one ingredient.
    const out = evaluateVerdict([ing('carbonated water')], VEG, { coverageInsufficient: true });
    expect(out.uncertain.source).toBeUndefined();
    expect(out.uncertain.tag).toBeUndefined();
  });

  it('is unchanged when coverage was complete', () => {
    expect(evaluateVerdict([ing('carbonated water')], VEG, { coverageInsufficient: false }).verdict).toBe('safe');
    expect(evaluateVerdict([ing('carbonated water')], VEG).verdict).toBe('safe');
  });

  it('weakSource and coverageInsufficient both true, clean read: weakSource (checked first) wins — the sentinel, not a coverageInsufficient ❓', () => {
    const out = evaluateVerdict([ing('carbonated water')], VEG, { weakSource: true, coverageInsufficient: true });
    expect(out).toEqual({ mode: 'weak_source_unresolved' });
  });

  it('weakSource and coverageInsufficient both true, real hit: weakSource still wins, marker attaches to the hit', () => {
    const out = evaluateVerdict([ing('gelatin', 'gelatin')], VEG, { weakSource: true, coverageInsufficient: true });
    expect(out.verdict).toBe('not_safe');
    expect(out.weakSource).toBe(true);
  });
});
