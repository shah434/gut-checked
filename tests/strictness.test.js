// ============================================
// strictness.test.js — pure-logic tests for what's left of strictness.js
// after the BAPS strictness-removal migration: legacy level-WORD
// recognition only (parseStrictnessInput/LEVEL_WORD_PATTERN), used so a
// stray habit phrase gets routed to an explainer instead of falling
// through to confused generic routing. LEVELS/ORDINAL/LABELS/
// LEVEL_BY_NUMBER/labelFor/shouldAskStrictness are gone — nothing writes
// or displays a level anywhere anymore.
// ============================================
import { describe, it, expect } from 'vitest';
import { parseStrictnessInput, LEVEL_WORD_PATTERN, RULESET_VERSION } from '../src/strictness.js';

describe('strictness — parseStrictnessInput', () => {
  it('accepts each number 1–3', () => {
    expect(parseStrictnessInput('1')).toBe('strict');
    expect(parseStrictnessInput('2')).toBe('moderate');
    expect(parseStrictnessInput('3')).toBe('flex');
  });

  it('rejects numbers 4 and 5', () => {
    expect(parseStrictnessInput('4')).toBeNull();
    expect(parseStrictnessInput('5')).toBeNull();
  });

  it('accepts canonical keys and common synonyms', () => {
    expect(parseStrictnessInput('strict')).toBe('strict');
    expect(parseStrictnessInput('Strict')).toBe('strict');
    expect(parseStrictnessInput('moderate')).toBe('moderate');
    expect(parseStrictnessInput('mod')).toBe('moderate');
    expect(parseStrictnessInput('flex')).toBe('flex');
    expect(parseStrictnessInput('flexible')).toBe('flex');
    expect(parseStrictnessInput('Flexible')).toBe('flex');
  });

  it('maps old 5-level synonyms for backward compat', () => {
    // Old "very strict" family maps to new strict (strictest level)
    expect(parseStrictnessInput('very strict')).toBe('strict');
    expect(parseStrictnessInput('very-strict')).toBe('strict');
    expect(parseStrictnessInput('monk')).toBe('strict');
    expect(parseStrictnessInput('maharaj')).toBe('strict');
    // Old "relaxed" maps to flex (most relaxed level)
    expect(parseStrictnessInput('relaxed')).toBe('flex');
    expect(parseStrictnessInput('relax')).toBe('flex');
    expect(parseStrictnessInput('Relaxed.')).toBe('flex');
  });

  it('rejects out-of-range numbers and junk', () => {
    for (const junk of ['0', '6', '12', '', '   ', 'spicy', 'strictish', null, undefined]) {
      expect(parseStrictnessInput(junk)).toBeNull();
    }
  });
});

describe('strictness — LEVEL_WORD_PATTERN', () => {
  it('matches every recognized level word/synonym', () => {
    const re = new RegExp(`^${LEVEL_WORD_PATTERN}$`, 'i');
    for (const word of ['strict', 'very strict', 'moderate', 'flexible', 'flex', 'relaxed', 'monk', 'maharaj']) {
      expect(re.test(word), `expected "${word}" to match`).toBe(true);
    }
  });

  it('does not match unrelated words', () => {
    const re = new RegExp(`^${LEVEL_WORD_PATTERN}$`, 'i');
    for (const word of ['spicy', 'vegan', 'hello']) {
      expect(re.test(word), `expected "${word}" NOT to match`).toBe(false);
    }
  });
});

describe('strictness — RULESET_VERSION', () => {
  it('is a non-empty string, embedded in the cached prompt to bust cache on content changes', () => {
    expect(typeof RULESET_VERSION).toBe('string');
    expect(RULESET_VERSION.length).toBeGreaterThan(0);
  });
});
