// ============================================
// weak-source.test.js — a verdict built from web copy cannot claim ✅, and
// as of SPEC_WEAK_SOURCE_2026-08-23.md, cannot claim ❓ either.
//
// Found live: a Mountain Dew scan rendered "✅ Vegetarian" with no ingredients
// surfaced at all. The strict name gate rejected every structured source (the
// product IS its brand), Brave answered with marketing copy, and the Yellow 5
// the product actually contains was invisible. scan_history confirmed
// lookup_source='brave', split_gate=null.
//
// THE RULE, and the only thing that matters here: a weak source can prove
// PRESENCE but never ABSENCE. If web text names gelatin, gelatin is really
// there — so a weak-sourced ❌ must stay ❌ (fail closed), now WITH a source
// disclosure attached (`weakSource: true` on the returned object) so it can
// never render identically to a label-sourced ❌. "Nothing found" in
// marketing copy is not evidence that nothing is there — so a clean weak-
// sourced read is not a verdict at all any more (the old ❓ downgrade this
// file used to assert is GONE): evaluateVerdict returns the
// `weak_source_unresolved` sentinel instead, and the caller (rebuild-food.js)
// turns that into an ask for the real label, never a rendered ❓.
// ============================================
import { describe, it, expect } from 'vitest';
import { evaluateVerdict } from '../src/verdict-eval.js';
import { renderVerdict, WEAK_SOURCE_DISCLOSURE } from '../src/verdict.js';

const ing = (name, tag = null, source = 'dictionary') => ({ name, tag, confidence: 1, source });
const restriction = (category, label, violatingTags) => ({ category, label, violatingTags });
const profile = (label, restrictions, overrides = {}) => ({
  hasProfile: true, profileLabel: label, restrictions, overrides,
});
const VEG = profile('Vegetarian', [restriction('vegetarian', 'Vegetarian', ['gelatin', 'carmine'])]);

describe('weak source — disclosure mode (no diet set)', () => {
  it('a clean read is not a verdict at all — the unresolved sentinel, not ❓', () => {
    const out = evaluateVerdict([ing('carbonated water')], null, { weakSource: true });
    expect(out).toEqual({ mode: 'weak_source_unresolved' });
  });

  it('keeps a hard ❌ hard, and marks it weakSource', () => {
    const out = evaluateVerdict([ing('gelatin', 'gelatin')], null, { weakSource: true });
    expect(out.vegCall.verdict).toBe('not_safe');
    expect(out.vegCall.deciding.name).toBe('gelatin');
    expect(out.vegCall.weakSource).toBe(true);
  });

  it('is unchanged when the source is strong', () => {
    const out = evaluateVerdict([ing('carbonated water')], null, { weakSource: false });
    expect(out.vegCall.verdict).toBe('safe');
    expect(out.vegCall.weakSource).toBeUndefined();
  });

  it('renders the hit normally, plus the disclosure, and nothing else', () => {
    const out = evaluateVerdict([ing('gelatin', 'gelatin')], null, { weakSource: true });
    const msg = renderVerdict({ ...out, productName: 'Haribo Goldbears' });
    expect(msg).toContain('Haribo Goldbears');
    expect(msg).toContain('Not vegetarian. Has gelatin');
    expect(msg).toContain(WEAK_SOURCE_DISCLOSURE);
    expect(msg).not.toContain('*Worth knowing*');
  });
});

describe('weak source — verdict mode (diet set)', () => {
  it('a clean read is not a verdict at all — the unresolved sentinel, not ❓', () => {
    const out = evaluateVerdict([ing('carbonated water')], VEG, { weakSource: true });
    expect(out).toEqual({ mode: 'weak_source_unresolved' });
  });

  it('keeps a hard ❌ hard, and marks it weakSource', () => {
    const out = evaluateVerdict([ing('gelatin', 'gelatin')], VEG, { weakSource: true });
    expect(out.verdict).toBe('not_safe');
    expect(out.weakSource).toBe(true);
  });

  it('leaves an existing ❓ alone rather than double-reporting, and marks it weakSource at the top level', () => {
    // E471 is already uncertain on its own merits; the weak source must not
    // overwrite that more specific reason with the generic one — the marker
    // lands on the OBJECT, not inside `uncertain`, so `uncertain.reason` stays
    // untouched.
    const out = evaluateVerdict(
      [ing('mono- and diglycerides', 'emulsifier_471_472')],
      profile('Vegetarian', [restriction('vegetarian', 'Vegetarian', ['emulsifier_471_472'])]),
      { weakSource: true }
    );
    expect(out.verdict).toBe('uncertain');
    expect(out.weakSource).toBe(true);
    expect(out.uncertain.weakSource).toBeUndefined();
    expect(out.uncertain.reason).toContain('mono- and diglycerides');
  });

  it('still offers a dictionary-sourced uncertain hit to the OFF auto-lookup path', () => {
    // Unlike the deleted clean-read ❓, a real uncertain HIT off a weak source
    // still carries tag/source — rebuild-food's OFF-corroboration attempt
    // keys off source === 'dictionary', and there IS a specific ingredient
    // here to corroborate.
    const out = evaluateVerdict(
      [ing('mono- and diglycerides', 'emulsifier_471_472')],
      profile('Vegetarian', [restriction('vegetarian', 'Vegetarian', ['emulsifier_471_472'])]),
      { weakSource: true }
    );
    expect(out.uncertain.source).toBe('dictionary');
    expect(out.uncertain.tag).toBe('emulsifier_471_472');
  });

  it('renders the hit normally, plus the disclosure, and nothing else', () => {
    const out = evaluateVerdict([ing('gelatin', 'gelatin')], VEG, { weakSource: true });
    const msg = renderVerdict({ ...out, productName: 'Haribo Goldbears' });
    expect(msg).toContain('Haribo Goldbears');
    expect(msg).toContain('❌ Better skip this');
    expect(msg).toContain(WEAK_SOURCE_DISCLOSURE);
    expect(msg).not.toContain('*Worth knowing*');
  });

  it('is unchanged when the source is strong', () => {
    expect(evaluateVerdict([ing('carbonated water')], VEG, { weakSource: false }).verdict).toBe('safe');
    expect(evaluateVerdict([ing('carbonated water')], VEG).verdict).toBe('safe');
  });
});

describe('weak source vs. resolvedSafe (SPEC_WEAK_SOURCE_2026-08-23.md §9 test 5)', () => {
  it('resolvedSafe clearing the last ❓ on a weak source falls through to the sentinel, never to ✅', () => {
    const p = profile('Vegetarian', [restriction('vegetarian', 'Vegetarian', ['emulsifier_471_472'])]);
    const ings = [ing('mono- and diglycerides', 'emulsifier_471_472')];
    const resolvedSafe = new Set(['emulsifier_471_472']);
    const out = evaluateVerdict(ings, p, { weakSource: true, resolvedSafe });
    expect(out).toEqual({ mode: 'weak_source_unresolved' });
  });
});
