// ============================================
// ask-queue.test.js — pure-logic tests for the shared ask priority ordering
// (F3, P1-31). The session-budget mechanism this module briefly also held
// was reverted — see ask-queue.js's header for why.
// ============================================
import { describe, it, expect } from 'vitest';
import { PRIORITY, highestPriority, ALLERGY_PRIORITY } from '../src/ask-queue.js';

describe('PRIORITY ordering', () => {
  it('allergy-tier categories all outrank every religious and lifestyle category', () => {
    const allergyIdx = ['peanut', 'tree_nut', 'sesame', 'soy'].map((c) => PRIORITY.indexOf(c));
    const otherIdx = PRIORITY.filter((c) => !['peanut', 'tree_nut', 'sesame', 'soy'].includes(c))
      .map((c) => PRIORITY.indexOf(c));
    expect(Math.max(...allergyIdx)).toBeLessThan(Math.min(...otherIdx));
  });

  // jain/baps REMOVED from PRIORITY 2026-07-28 — the category ask raised them
  // off a single onion/garlic hit and guessed one tradition outright.
  // tradition-ask.js owns that question now, with a stricter trigger and both
  // traditions offered as a choice. Same treatment as halal below: not
  // offered here, machinery untouched.
  it('no longer raises a religious category — tradition-ask.js owns that', () => {
    expect(PRIORITY).not.toContain('jain');
    expect(PRIORITY).not.toContain('baps');
  });

  it('allergy-tier still outranks lifestyle', () => {
    const allergyIdx = ['peanut', 'tree_nut', 'sesame', 'soy', 'shellfish'].map((c) => PRIORITY.indexOf(c));
    expect(allergyIdx.every((i) => i >= 0)).toBe(true);
    const lifestyleIdx = ['vegetarian', 'eggless', 'vegan', 'dairy_free', 'gluten_free']
      .map((c) => PRIORITY.indexOf(c));
    expect(Math.max(...allergyIdx)).toBeLessThan(Math.min(...lifestyleIdx));
  });

  // The split next-ask.js runs the tradition ask BETWEEN: allergies above it,
  // lifestyle below. Getting an allergy wrong can hurt someone; getting a
  // tradition wrong is annoying.
  it('ALLERGY_PRIORITY is exactly the allergy-tier head of PRIORITY', () => {
    expect(ALLERGY_PRIORITY).toEqual(PRIORITY.slice(0, ALLERGY_PRIORITY.length));
    for (const c of ALLERGY_PRIORITY) expect(PRIORITY).toContain(c);
  });

  // 2026-07-27 (Anish): this is a vegetarian app — halal is never offered or
  // suggested. findTriggeredCategory iterates PRIORITY, so absence here is
  // what stops a pork/alcohol scan from asking "are you Halal?". The category
  // itself still exists, so an existing halal profile is unaffected.
  it('never asks about halal — it is not in the queue at all', () => {
    expect(PRIORITY).not.toContain('halal');
    expect(highestPriority(['halal'])).toBeNull();
  });
});

describe('highestPriority', () => {
  it('picks the allergy-tier category over a lifestyle one', () => {
    expect(highestPriority(['gluten_free', 'peanut'])).toBe('peanut');
  });

  it('ignores a religious category entirely — it is no longer offered here', () => {
    expect(highestPriority(['dairy_free', 'jain'])).toBe('dairy_free');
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
