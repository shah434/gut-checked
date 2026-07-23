// pantry-check.test.js — P1-55. Pure logic only; the worker.js wiring
// (invite send, count/flag persistence) is network-dependent and tested live.
import { describe, it, expect } from 'vitest';
import { nextPantryHint, buildPantryCompletionText, PANTRY_CHECK_INVITE } from '../src/pantry-check.js';

describe('nextPantryHint', () => {
  it('returns the "1 of 3" hint pointing to a sauce', () => {
    expect(nextPantryHint(1)).toMatch(/1 of 3/);
    expect(nextPantryHint(1)).toMatch(/sauce/);
  });

  it('returns the "2 of 3" hint pointing to a trusted brand', () => {
    expect(nextPantryHint(2)).toMatch(/2 of 3/);
    expect(nextPantryHint(2)).toMatch(/trusted brand/);
  });

  it('returns null once the mission is complete (count 3+) — caller sends the completion report instead', () => {
    expect(nextPantryHint(3)).toBeNull();
    expect(nextPantryHint(4)).toBeNull();
  });

  it('returns null for count 0 (nothing scanned yet post-invite)', () => {
    expect(nextPantryHint(0)).toBeNull();
  });
});

describe('buildPantryCompletionText', () => {
  it('reports the flagged count when something was flagged', () => {
    const text = buildPantryCompletionText(1);
    expect(text).toContain('3 checked, 1 flagged');
  });

  it('uses a clean-pantry line when nothing was flagged', () => {
    const text = buildPantryCompletionText(0);
    expect(text.toLowerCase()).toContain('nothing flagged');
    expect(text).not.toContain('3 checked, 0 flagged');
  });

  it('teaches chat-pinning', () => {
    expect(buildPantryCompletionText(0).toLowerCase()).toContain('pin');
  });

  it('never uses points/streaks/badges/progress-bar language (brand rule)', () => {
    const text = buildPantryCompletionText(2).toLowerCase();
    for (const banned of ['point', 'streak', 'badge', 'level up', 'progress bar']) {
      expect(text).not.toContain(banned);
    }
  });
});

describe('PANTRY_CHECK_INVITE', () => {
  it('names all 3 target items (snack, sauce, trusted brand)', () => {
    expect(PANTRY_CHECK_INVITE).toMatch(/snack/);
    expect(PANTRY_CHECK_INVITE).toMatch(/sauce/);
    expect(PANTRY_CHECK_INVITE).toMatch(/trust/);
  });
});
