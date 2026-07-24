// ============================================
// ask-queue.test.js — pure-logic tests for the shared ask priority ordering
// (F3, P1-31). The session-budget mechanism this module briefly also held
// was reverted — see ask-queue.js's header for why.
// ============================================
import { describe, it, expect } from 'vitest';
import { PRIORITY, highestPriority } from '../src/ask-queue.js';

describe('PRIORITY ordering', () => {
  it('allergy-tier categories all outrank every religious and lifestyle category', () => {
    const allergyIdx = ['peanut', 'tree_nut', 'sesame', 'soy'].map((c) => PRIORITY.indexOf(c));
    const otherIdx = PRIORITY.filter((c) => !['peanut', 'tree_nut', 'sesame', 'soy'].includes(c))
      .map((c) => PRIORITY.indexOf(c));
    expect(Math.max(...allergyIdx)).toBeLessThan(Math.min(...otherIdx));
  });

  it('religious categories (jain/baps/halal) outrank lifestyle categories', () => {
    const religiousIdx = ['jain', 'baps', 'halal'].map((c) => PRIORITY.indexOf(c));
    expect(religiousIdx.every((i) => i >= 0)).toBe(true); // every category is actually present
    const lifestyleIdx = ['vegetarian', 'eggless', 'vegan', 'dairy_free', 'gluten_free']
      .map((c) => PRIORITY.indexOf(c));
    expect(Math.max(...religiousIdx)).toBeLessThan(Math.min(...lifestyleIdx));
  });
});

describe('highestPriority', () => {
  it('picks the allergy-tier category over a lifestyle one', () => {
    expect(highestPriority(['gluten_free', 'peanut'])).toBe('peanut');
  });

  it('picks the religious category over a lifestyle one', () => {
    expect(highestPriority(['dairy_free', 'jain'])).toBe('jain');
  });

  it('respects PRIORITY order among multiple allergy-tier candidates', () => {
    expect(highestPriority(['soy', 'tree_nut'])).toBe('tree_nut');
  });

  it('returns the single eligible category when there is only one', () => {
    expect(highestPriority(['gluten_free'])).toBe('gluten_free');
  });

  it('returns null when nothing is eligible', () => {
    expect(highestPriority([])).toBeNull();
  });

  it('ignores an unrecognized category id rather than crashing', () => {
    expect(highestPriority(['not_a_real_category'])).toBeNull();
  });
});
