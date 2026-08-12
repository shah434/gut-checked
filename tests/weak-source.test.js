// ============================================
// weak-source.test.js — a verdict built from web copy cannot claim ✅.
//
// Found live: a Mountain Dew scan rendered "✅ Vegetarian" with no ingredients
// surfaced at all. The strict name gate rejected every structured source (the
// product IS its brand), Brave answered with marketing copy, and the Yellow 5
// the product actually contains was invisible. scan_history confirmed
// lookup_source='brave', split_gate=null.
//
// THE RULE, and the only thing that matters here: a weak source can prove
// PRESENCE but never ABSENCE. If web text names gelatin, gelatin is really
// there — so a weak-sourced ❌ must stay ❌ (fail closed). "Nothing found" in
// marketing copy is not evidence that nothing is there — so a weak-sourced ✅
// must become ❓. Only the positive claim degrades.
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

describe('weak source — disclosure mode (no diet set)', () => {
  it('degrades a clean read to ❓ instead of claiming Vegetarian', () => {
    const out = evaluateVerdict([ing('carbonated water')], null, { weakSource: true });
    expect(out.vegCall.verdict).toBe('uncertain');
    expect(out.vegCall.weakSource).toBe(true);
    expect(out.vegCall.deciding).toBeNull(); // the doubt is the SOURCE, not an ingredient
  });

  it('keeps a hard ❌ hard — presence is still provable from web text', () => {
    const out = evaluateVerdict([ing('gelatin', 'gelatin')], null, { weakSource: true });
    expect(out.vegCall.verdict).toBe('not_safe');
    expect(out.vegCall.deciding.name).toBe('gelatin');
  });

  it('is unchanged when the source is strong', () => {
    const out = evaluateVerdict([ing('carbonated water')], null, { weakSource: false });
    expect(out.vegCall.verdict).toBe('safe');
  });

  it('blames the SOURCE, not an ingredient, in the rendered copy', () => {
    const out = evaluateVerdict([ing('carbonated water')], null, { weakSource: true });
    const msg = renderVerdict({ ...out, productName: 'Mountain Dew' });
    expect(msg).toContain('Mountain Dew');
    expect(msg).toContain("📷 I couldn't read the label.");
    // §3.8.2's wording: says what we have, where it came from, and the one
    // thing that gets them a real answer.
    expect(msg).toContain("that's not the same as the packet");
    expect(msg).toContain('Send a photo of the ingredients');
    // Must NOT imply we saw something suspicious on the label.
    expect(msg).not.toContain('Might not be vegetarian');
    expect(msg).not.toMatch(/^Vegetarian\.$/m);
  });
});

describe('weak source — verdict mode (diet set)', () => {
  it('degrades a clean read to ❓', () => {
    const out = evaluateVerdict([ing('carbonated water')], VEG, { weakSource: true });
    expect(out.verdict).toBe('uncertain');
    expect(out.uncertain.weakSource).toBe(true);
    expect(out.uncertain.reason).toContain('not the ingredients label');
  });

  it('keeps a hard ❌ hard', () => {
    const out = evaluateVerdict([ing('gelatin', 'gelatin')], VEG, { weakSource: true });
    expect(out.verdict).toBe('not_safe');
  });

  it('leaves an existing ❓ alone rather than double-reporting', () => {
    // E471 is already uncertain on its own merits; the weak source must not
    // overwrite that more specific reason with the generic one.
    const out = evaluateVerdict(
      [ing('mono- and diglycerides', 'emulsifier_471_472')],
      profile('Vegetarian', [restriction('vegetarian', 'Vegetarian', ['emulsifier_471_472'])]),
      { weakSource: true }
    );
    expect(out.verdict).toBe('uncertain');
    expect(out.uncertain.weakSource).toBeUndefined();
    expect(out.uncertain.reason).toContain('mono- and diglycerides');
  });

  it('does not offer the uncertain object to the OFF auto-lookup path', () => {
    // rebuild-food keys the corroboration attempt off source === 'dictionary';
    // a weak-source ❓ has no specific tag to corroborate, so it must not match.
    const out = evaluateVerdict([ing('carbonated water')], VEG, { weakSource: true });
    expect(out.uncertain.source).toBeUndefined();
    expect(out.uncertain.tag).toBeUndefined();
  });

  it('is unchanged when the source is strong', () => {
    expect(evaluateVerdict([ing('carbonated water')], VEG, { weakSource: false }).verdict).toBe('safe');
    expect(evaluateVerdict([ing('carbonated water')], VEG).verdict).toBe('safe');
  });
});
