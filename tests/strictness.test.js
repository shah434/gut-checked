// ============================================
// strictness.test.js — pure-logic tests for the 3-level model.
// ============================================
import { describe, it, expect } from 'vitest';
import {
  LEVELS, ORDINAL, LEVEL_BY_NUMBER,
  parseStrictnessInput, labelFor,
  shouldAskStrictness,
} from '../src/strictness.js';

describe('strictness — level table', () => {
  it('has exactly three nested levels in order', () => {
    expect(LEVELS).toEqual(['strict', 'moderate', 'flex']);
    expect(LEVELS.map((k) => ORDINAL[k])).toEqual([1, 2, 3]);
  });

  it('maps numbers 1–3 to the right keys', () => {
    expect(LEVEL_BY_NUMBER[1]).toBe('strict');
    expect(LEVEL_BY_NUMBER[2]).toBe('moderate');
    expect(LEVEL_BY_NUMBER[3]).toBe('flex');
  });

  it('does not map numbers 4 or 5', () => {
    expect(LEVEL_BY_NUMBER[4]).toBeUndefined();
    expect(LEVEL_BY_NUMBER[5]).toBeUndefined();
  });
});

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

describe('strictness — helpers', () => {
  it('labelFor returns a human label, "not set" for unknown', () => {
    expect(labelFor('flex')).toBe('Flexible');
    expect(labelFor('strict')).toBe('Strict');
    expect(labelFor('moderate')).toBe('Moderate');
    expect(labelFor(undefined)).toBe('not set');
    expect(labelFor('bogus')).toBe('not set');
  });
});

describe('strictness — shouldAskStrictness', () => {
  const base = {
    strictnessSet: false,
    multiLevelVerdict: true,
    isFasting: false,
    isGreeting: false,
  };

  it('asks on a level-dependent verdict for an unset user', () => {
    expect(shouldAskStrictness(base)).toBe(true);
  });

  it('never asks once strictness is set', () => {
    expect(shouldAskStrictness({ ...base, strictnessSet: true })).toBe(false);
  });

  it('does NOT ask without the MULTILEVEL signal', () => {
    expect(shouldAskStrictness({ ...base, multiLevelVerdict: false })).toBe(false);
  });

  it('keeps asking with no lifetime cap', () => {
    expect(shouldAskStrictness(base)).toBe(true);
  });

  it('does not pivot to a strictness ask during a fast', () => {
    expect(shouldAskStrictness({ ...base, isFasting: true })).toBe(false);
  });

  it('does not ask on a greeting', () => {
    expect(shouldAskStrictness({ ...base, isGreeting: true })).toBe(false);
  });
});
