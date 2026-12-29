// ============================================
// answer-engine.test.js — pure-logic matchers for the answer engine
// (SPEC_ANSWER_ENGINE_2026-08-21.md): About Gut Checked (§2.2), personal medical
// (§2.1), pause/resume (§6.1).
//
// Same discipline as command-phrasing.test.js: a miss here is invisible in
// production — the message dead-ends to normal food routing instead of the
// intended answer, with no error anywhere.
// ============================================
import { describe, it, expect } from 'vitest';
import {
  isAboutRequest, isPersonalMedicalQuestion, isPauseRequest, isResumeRequest,
  isQuantityQuestion, isCompareRequest,
} from '../src/commands.js';
import { getAboutMessage, getWelcomeMessage, WELCOME_OPENING } from '../src/onboarding.js';

describe('isAboutRequest — every phrasing reaches the About answer', () => {
  const yes = [
    'who are you', 'Who are you?', '  who are you  ', 'WHO ARE YOU',
    'what are you', 'are you a bot', 'is this a bot', 'are you ai',
    'are you human', 'r u human', 'who made you', 'who built you',
    'how do you know', 'how do you know this', 'where do you get this',
    'how accurate are you', 'who checks this', 'can i trust you',
    'how does this work', 'is my data safe', 'is my information safe',
    'what do you do with my data', 'do you store my photos',
    'do you share my data', 'who can see this', 'is this private',
    'can you delete my data', 'what do you know about me',
  ];
  for (const phrase of yes) {
    it(`matches "${phrase}"`, () => expect(isAboutRequest(phrase)).toBe(true));
  }

  const no = [
    'can i eat gelatin', 'what time is sunset', 'is this safe for me',
    'why do jains avoid potato', 'my profile', '', 'hello',
    // a real food question must never be swallowed just for sharing a word
    'is this data on the label accurate',
  ];
  for (const phrase of no) {
    it(`does not match "${phrase}"`, () => expect(isAboutRequest(phrase)).toBe(false));
  }
});

describe('getAboutMessage — reuses the welcome opening verbatim', () => {
  it('opens with the exact same line as the welcome message', () => {
    expect(getAboutMessage().startsWith(WELCOME_OPENING)).toBe(true);
    expect(getWelcomeMessage().startsWith(WELCOME_OPENING)).toBe(true);
  });

  it('carries no verdict language, no limits list, no closing disclaimer', () => {
    const msg = getAboutMessage();
    expect(msg).not.toMatch(/not a religious authority/i);
    expect(msg).not.toMatch(/what i can't do/i);
    expect(msg).not.toMatch(/❌|✅|❓/);
  });

  it('names the one real action a user can take', () => {
    expect(getAboutMessage()).toMatch(/delete me/i);
  });
});

describe('isPersonalMedicalQuestion — fires only on a personal-health subject', () => {
  const yes = [
    'can i eat this while pregnant', 'is this safe for me, im diabetic',
    'will this raise my blood sugar', 'is this okay with my bp',
    'i have thyroid, can i eat this', 'is this fine during chemo',
    'will it interact with anything', 'is this safe with my medication',
  ];
  for (const phrase of yes) {
    it(`declines "${phrase}"`, () => expect(isPersonalMedicalQuestion(phrase)).toBe(true));
  }

  // The whole point of §2.1's bias: a bare label-fact question about a
  // nutrient must NEVER be declined — it has a real answer (§4).
  const no = [
    'how much sugar is in this', 'is this high in sugar', 'how many calories',
    'is this salty', 'is this healthy', 'can i eat gelatin',
    'how much can i have', '',
    // ingredient-COMPLIANCE questions must reach USE_CASE_MEDICINE, not this
    // decline — the collision found and fixed while building this (see the
    // comment above MEDICAL_SUBJECT_PHRASES in commands.js)
    'my doctor gave me this tablet, is it vegetarian',
    'is this medicine safe for a jain',
    'my prescription — is the capsule gelatin',
  ];
  for (const phrase of no) {
    it(`does not decline "${phrase}"`, () => expect(isPersonalMedicalQuestion(phrase)).toBe(false));
  }
});

describe('isPauseRequest / isResumeRequest', () => {
  const pause = ['stop', 'Stop', '  stop  ', 'please stop', 'stop messaging me', 'pause', 'unsubscribe'];
  for (const phrase of pause) {
    it(`pauses on "${phrase}"`, () => expect(isPauseRequest(phrase)).toBe(true));
  }

  const resume = ['start', 'Start', 'resume', 'unpause', 'turn on'];
  for (const phrase of resume) {
    it(`resumes on "${phrase}"`, () => expect(isResumeRequest(phrase)).toBe(true));
  }

  // The exact collision Appendix A.6 calls out: these words must not fire as
  // a SUBSTRING match — only a bare, whole-message "stop"/"start" counts, so
  // an unrelated sentence or a picker's own option name is never swallowed.
  const neither = [
    'stop signs are red', 'starting today im vegetarian', 'Columbus, Ohio',
    'i want to start eating better', '',
  ];
  for (const phrase of neither) {
    it(`does not fire on "${phrase}"`, () => {
      expect(isPauseRequest(phrase)).toBe(false);
      expect(isResumeRequest(phrase)).toBe(false);
    });
  }
});

describe('isQuantityQuestion', () => {
  const yes = [
    'how much can i have', 'How much is okay?', 'is a little okay',
    'just one', 'a bite', 'in moderation', 'is that a lot',
    // nutrient-named — the shapes §2.1's own negative tests require to be
    // answered, not merely excluded from the medical decline
    'how much sugar is in this', 'is this high in sugar',
    'how much salt is in this', 'is this high in salt',
  ];
  for (const phrase of yes) {
    it(`matches "${phrase}"`, () => expect(isQuantityQuestion(phrase)).toBe(true));
  }

  const no = [
    // calories deliberately out of v1 — no ENERGY section in panel-facts.js
    'how many calories', 'how many calories is this',
    'can i eat gelatin', 'why do jains avoid potato', '',
  ];
  for (const phrase of no) {
    it(`does not match "${phrase}"`, () => expect(isQuantityQuestion(phrase)).toBe(false));
  }
});

describe('isCompareRequest', () => {
  const yes = [
    'compare', 'Compare these', 'which one', 'which is better',
    'this or that', 'a or b', 'which has less sugar',
    'difference between these', 'whats the difference',
    'chips vs biscuits', 'this VS that', 'is this better versus the other one',
  ];
  for (const phrase of yes) {
    it(`matches "${phrase}"`, () => expect(isCompareRequest(phrase)).toBe(true));
  }

  const no = [
    'can i eat gelatin', 'how much is okay', 'who are you',
    // "vs"/"versus" must be whole tokens, never a mid-word match
    'this advsertisement is odd', 'versusall the odds', '',
  ];
  for (const phrase of no) {
    it(`does not match "${phrase}"`, () => expect(isCompareRequest(phrase)).toBe(false));
  }
});
