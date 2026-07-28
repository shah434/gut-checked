// ============================================
// fasting-match.test.js — detectFastTerm's English menu phrasings.
//
// Live bug (2026-07-28, Parth): typing "fasting menu" produced Claude's own
// prompt sub-menu ("Which kind? • Time-based eating windows...") instead of
// the code-driven FAST_MENU_LIST. Only the word "pachkhan" and its
// transliterations reached pachkhan_general, so every natural English
// phrasing fell through to the food journey and got answered by the model.
//
// Pre-existing — the menus just happened to look similar enough after the
// numbers purge that the mismatch became obvious.
// ============================================
import { describe, it, expect } from 'vitest';
import { detectFastTerm } from '../src/fasting-match.js';

const cat = (t) => detectFastTerm(t).category;

describe('detectFastTerm — English requests for the fast menu', () => {
  it('routes explicit menu phrasings to the code-driven menu', () => {
    for (const t of [
      'fasting menu', 'fast menu', 'fasting options', 'fasting types',
      'list of fasts', 'types of fast', 'menu of fasts',
    ]) {
      expect(cat(t), t).toBe('pachkhan_general');
    }
  });

  it('routes "what/which fast" questions there too', () => {
    for (const t of [
      'what fast am i doing', 'which fasts can i do', 'show me fasts',
      'what fast should i pick', 'which fast is this',
    ]) {
      expect(cat(t), t).toBe('pachkhan_general');
    }
  });

  it('treats a whole message of just "fast"/"fasting"/"fasts" as the menu', () => {
    for (const t of ['fasting', 'fast', 'fasts', 'Fasting?', '  fast  ']) {
      expect(cat(t), t).toBe('pachkhan_general');
    }
  });

  it('keeps the adjective OUT of the fasting flow', () => {
    // This is why the phrasings are an anchored regex rather than FAST_TERMS
    // entries: the token loop is fuzzy, and a 4-letter "fast" matches "last",
    // "past" and "cast" within edit distance 1.
    for (const t of [
      'fast delivery', 'how fast does this expire', 'is this fast food',
      'breakfast', 'how fast can you check this', 'the last one', 'past expiry',
    ]) {
      expect(cat(t), t).toBe(null);
    }
  });

  it('lets a SPECIFIC fast named in the same message win', () => {
    expect(cat('ekasan menu')).toBe('ekasan');
    expect(cat('what fast is ayambil')).toBe('ayambil');
    expect(cat('upvas')).toBe('upvas');
  });

  it('still recognises pachkhan and its transliterations', () => {
    for (const t of ['pachkhan', 'pacchakhan', 'paccakkhana', 'pachakhaan']) {
      expect(cat(t), t).toBe('pachkhan_general');
    }
  });
});
