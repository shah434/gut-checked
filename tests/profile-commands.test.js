// ============================================
// profile-commands.test.js — the routing matrix for "let me change my
// profile" in all the words a user actually uses.
//
// These patterns lived as inline consts inside handleCommand until
// 2026-07-27: rebuilt on every message and untestable except by driving the
// whole handler. That is how "change my restrictions" shipped matching
// NOTHING — it fell through to Claude, which answered with a canned "say my
// profile or change my diet" line, i.e. a dead end pointing at a different
// command. The point of this file is that a missing phrasing is now a failing
// test rather than a live dead end.
//
// `route()` mirrors handleCommand's real precedence, including classify() as
// the last step, so a phrase that one pattern steals from another shows up
// here as a wrong destination rather than a silent behaviour change.
// ============================================
import { describe, it, expect } from 'vitest';
import {
  RE_PROFILE_VIEW, RE_PROFILE_RESET, RE_ALLERGY_CLEAR_ALL,
  RE_RULES_PICKER, RE_ALLERGY_ADD_BARE,
} from '../src/commands.js';
import { classify } from '../src/classify.js';

// Same order handleCommand checks them in. The `\ball\b` guard on CLEAR_ALL is
// the handler's, not the regex's — "remove my allergies" must open the picker,
// only "remove ALL my allergies" is the bulk wipe.
function route(text) {
  const t = text.trim();
  if (RE_PROFILE_VIEW.test(t)) return 'VIEW';
  if (RE_PROFILE_RESET.test(t)) return 'RESET';
  if (/\ball\b/i.test(t) && RE_ALLERGY_CLEAR_ALL.test(t)) return 'CLEAR_ALL';
  if (RE_RULES_PICKER.test(t)) return 'PICKER';
  if (RE_ALLERGY_ADD_BARE.test(t)) return 'ADD';
  return `journey:${classify(t).journey}`;
}

const CASES = {
  // The read-only view.
  VIEW: [
    'my profile', 'profile', 'show my profile', 'see my profile',
    "what's my profile", 'what is my profile', 'check my settings',
    'my allergies', 'my restrictions', 'my rules', 'my ingredients',
    'what do i avoid', 'what am i avoiding', 'what do you know about me',
    'what do you flag for me',
  ],

  // The DIET IDENTITY picker (vegetarian/vegan/Jain/…) — classify.js owns
  // this one. Anything with "diet" in it means the identity, never the rules —
  // including "reset my diet", which is a re-pick, not a whole-profile wipe.
  'journey:profile_update': [
    'change my diet', 'change diet', 'update my diet', 'switch my diet',
    'reset my diet', 'change my dietary restrictions', 'change my diet level',
    'change my strictness', 'i want to change my diet',
  ],

  // The ONE removal picker. Every rule-noun lands here.
  PICKER: [
    'change my allergies', 'change my allergy', 'change my restrictions',
    'change my ingredients', 'change my rules', 'change my preferences',
    'change my flags', 'update my rules', 'edit my allergies',
    'modify my restrictions', 'manage my allergies', 'fix my allergies',
    'remove my allergies', 'remove an ingredient', 'remove ingredient',
    'delete a rule', 'turn off my rules', 'stop flagging ingredients',
    'clear my allergies', 'reset my allergies', 'reset my rules',
    'i want to remove an allergy', 'how do i remove an allergy',
    'can i change my allergies', 'let me edit my restrictions',
  ],

  // Bulk wipe of what's listed — needs an explicit "all".
  CLEAR_ALL: [
    'clear all my allergies', 'remove all my allergies', 'delete all allergies',
    'clear all my rules', 'get rid of all my allergies',
    'turn off all my restrictions', 'i want to clear all my allergies',
  ],

  // A request for a NEW allergen — asks for the name instead of listing.
  ADD: [
    'add an allergy', 'add my allergies', 'add allergy', 'add a restriction',
    'i want to add an allergy',
  ],

  // The full wipe. Deliberately narrow — see RE_PROFILE_RESET.
  RESET: ['reset my profile', 'reset profile', 'reset my settings', 'reset everything'],
};

describe('profile command routing — every phrasing lands somewhere deliberate', () => {
  for (const [want, phrases] of Object.entries(CASES)) {
    for (const phrase of phrases) {
      it(`"${phrase}" → ${want}`, () => {
        expect(route(phrase)).toBe(want);
      });
    }
  }
});

// The anchoring is load-bearing. Every pattern matches the WHOLE message
// precisely so an ordinary food question containing the same nouns reaches
// the food journey instead of silently opening a settings screen.
describe('food questions are never hijacked by a profile command', () => {
  const FOOD = [
    'does this fit my diet',
    'is this ok for my allergies',
    'what should i avoid',
    'can i eat peanuts',
    'is maggi vegetarian',
    'does this have any of my allergies',
    'which ingredients should i remove from this recipe',
    'can you remove onion from this dish',
  ];
  for (const phrase of FOOD) {
    it(`"${phrase}" stays a food question`, () => {
      expect(route(phrase)).toBe('journey:food');
    });
  }
});

// Destructive verbs must not widen by accident. "delete"/"remove" appear in
// both the rule patterns and the account/reminder commands.
describe('account and reminder commands are not swallowed', () => {
  for (const phrase of ['delete me', 'delete my account', 'remove my reminders', 'cancel my reminders']) {
    it(`"${phrase}" is not a profile command`, () => {
      expect(RE_RULES_PICKER.test(phrase)).toBe(false);
      expect(RE_PROFILE_RESET.test(phrase)).toBe(false);
      expect(RE_ALLERGY_CLEAR_ALL.test(phrase)).toBe(false);
    });
  }

  // "reset my allergies" clears far more than the noun it names if it lands
  // on the full profile reset (diet, tradition, scan history all go). It
  // opens the picker instead, where the user can see what they're turning off.
  it('reset only wipes the whole profile when the user named the whole profile', () => {
    expect(route('reset my profile')).toBe('RESET');
    expect(route('reset my allergies')).toBe('PICKER');
    expect(route('reset my rules')).toBe('PICKER');
  });
});
