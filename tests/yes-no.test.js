// ============================================
// yes-no.test.js — the tight, deterministic yes/no pre-check that lets
// common pending-ask replies skip the Claude interpreter entirely
// (2026-07-24).
// ============================================
import { describe, it, expect } from 'vitest';
import { classifyYesNo } from '../src/yes-no.js';

describe('classifyYesNo — affirmatives', () => {
  for (const t of ['yes', 'yeah', 'yep', 'sure', 'ok', 'okay', 'fine', "that's fine", 'its fine', 'no problem', 'no worries', 'sounds good', 'absolutely', 'we eat that', 'all good']) {
    it(`recognizes "${t}"`, () => expect(classifyYesNo(t)).toBe('yes'));
  }
  it('is case-insensitive and tolerates trailing punctuation', () => {
    expect(classifyYesNo('YEAH!')).toBe('yes');
    expect(classifyYesNo('Fine.')).toBe('yes');
  });
});

describe('classifyYesNo — negatives', () => {
  for (const t of ['no', 'nope', 'nah', 'never', 'avoid it', 'avoid it always', "don't", 'not really', 'no thanks', 'we dont eat that', 'keep avoiding it', 'keep flagging', 'skip it']) {
    it(`recognizes "${t}"`, () => expect(classifyYesNo(t)).toBe('no'));
  }
});

// The bug caught before shipping: an earlier draft anchored only the START
// of the string, so a longer sentence that merely OPENED with an
// affirmative word (but continued with a real, unrelated question) got
// misclassified as a flat yes — silently swallowing the actual question.
describe('classifyYesNo — must not claim a longer sentence, however it opens', () => {
  it('does not treat "ok but what about the sugar?" as a bare yes', () => {
    expect(classifyYesNo('ok but what about the sugar?')).toBeNull();
  });
  it('does not treat a fuzzy sentence containing "fine" as a bare yes — leaves it to the interpreter', () => {
    expect(classifyYesNo("yeah that's fine for us")).toBeNull();
  });
  it('does not treat an unrelated question as an answer at all', () => {
    expect(classifyYesNo('is maggi vegetarian?')).toBeNull();
  });
  it('rejects anything over the length guard even if it starts with a known word', () => {
    expect(classifyYesNo('yes '.repeat(10))).toBeNull();
  });
});

describe('classifyYesNo — genuinely ambiguous or empty input', () => {
  it('returns null for something with no clear yes/no signal', () => {
    expect(classifyYesNo('hmm not sure')).toBeNull();
  });
  it('returns null for empty/whitespace/missing text', () => {
    expect(classifyYesNo('')).toBeNull();
    expect(classifyYesNo('   ')).toBeNull();
    expect(classifyYesNo(null)).toBeNull();
    expect(classifyYesNo(undefined)).toBeNull();
  });
});
