// ============================================
// command-phrasing.test.js — what the app UNDERSTANDS vs what people SAY.
//
// Phrasing audit, 2026-07-28. Three live bugs in one session all had the same
// root: a natural phrasing matched nothing and dead-ended to Claude's canned
// "say my profile or change my diet" line (MEMORY §7c bug 2 records the same
// failure for "change my restrictions"). A miss here is invisible in
// production — the user gets a plausible-sounding reply and simply doesn't
// get what they asked for.
//
// This file exists so the next widening can't silently break an older one.
// ============================================
import { describe, it, expect } from 'vitest';
import {
  RE_PROFILE_VIEW, RE_PROFILE_RESET, RE_ALLERGY_CLEAR_ALL,
  RE_RULES_PICKER, RE_ALLERGY_ADD_BARE,
} from '../src/commands.js';

// Mirrors classify.js's own constant. Kept in sync by the last case below.
const RE_DIET_MENU = /\b(?:change|update|set|reset|clear|switch|edit)\s+(?:my\s+)?(?:strictness|diet(?:ary)?(?:\s+(?:level|restriction)s?)?|level)\b|\b(?:change|update|edit)\s+what\s+i\s+eat\b/i;

const MATCHERS = {
  profile_view: RE_PROFILE_VIEW,
  reset: RE_PROFILE_RESET,
  clear_all: RE_ALLERGY_CLEAR_ALL,
  rules_picker: RE_RULES_PICKER,
  add_bare: RE_ALLERGY_ADD_BARE,
  diet_menu: RE_DIET_MENU,
};
const routes = (phrase) =>
  Object.entries(MATCHERS).filter(([, re]) => re.test(phrase)).map(([k]) => k);

describe('every phrasing reaches SOMETHING', () => {
  const cases = {
    profile_view: [
      'my profile', 'show my profile', 'what do you know about me',
      'my preferences', 'my settings', 'my allergies', 'my rules', 'my diet',
      'what do i avoid', 'what am i set as', 'show me what you flag',
      // "allergen(s)" (2026-08-22, live bug) — a different word from
      // "allergy"/"allergies" (allerg-EN vs allerg-Y), not a typo of it, so
      // it never matched any of these until now. See RE_ALLERGY_CLEAR_ALL
      // and rules_picker's own cases below for the other two live misses on
      // the same word.
      'my allergens', 'what are my allergens',
    ],
    diet_menu: [
      'change my diet', 'change diet', 'update my diet', 'switch my diet',
      'set my diet', 'i want to change my diet', 'change what i eat',
      // "clear my diet" (2026-08-22, live bug) — dead-ended to the food
      // journey and asked for a label photo. Opens the SAME diet picker as
      // "change my diet" — this verb does not mutate anything on its own,
      // a real wipe is still gated behind RE_PROFILE_RESET's confirmation.
      'clear my diet', 'clear diet',
    ],
    rules_picker: [
      'change my allergies', 'remove an allergy', 'remove a rule',
      'change my restrictions', 'edit my allergies', 'manage my allergies',
      'remove ingredient', 'stop flagging things', 'change my preferences',
      // The exact live bug report (2026-08-22): "Clear my allergens" dead-
      // ended to the food journey and asked for a label photo. No "all", so
      // this lands in the safe picker rather than RE_ALLERGY_CLEAR_ALL's
      // bulk wipe — same routing "clear my allergies" (above) already gets,
      // consistent with the destructive-verb-needs-"all" rule
      // RE_ALLERGY_CLEAR_ALL documents.
      'clear my allergens', 'clear my allergy',
    ],
    reset: [
      'reset my profile', 'reset', 'start over', 'start again', 'start fresh',
      'clear everything',
    ],
    clear_all: [
      'clear all my allergies', 'remove all my rules',
      'clear all my allergens', 'remove all my allergens',
    ],
    add_bare: ['add an allergy', 'i want to add an allergy'],
  };

  for (const [expected, phrases] of Object.entries(cases)) {
    for (const phrase of phrases) {
      it(`"${phrase}" → ${expected}`, () => {
        expect(routes(phrase), `"${phrase}" matched: ${routes(phrase).join(',') || 'NOTHING'}`)
          .toContain(expected);
      });
    }
  }
});

describe('and the things that must NOT be claimed', () => {
  // A false positive here is worse than a miss: it hijacks a real question
  // into a settings screen.
  for (const phrase of [
    'is this safe', 'what should i eat', 'i want to eat things',
    'clear the table', 'can i eat peanuts', 'how fast does this expire',
  ]) {
    it(`"${phrase}" is left alone`, () => {
      expect(routes(phrase)).toEqual([]);
    });
  }

  it('"reset my allergies" opens the picker, NOT the full wipe', () => {
    // Deliberate and documented: reset clears diet, tradition, every rule AND
    // scan history. A user naming only their allergies must see what they're
    // turning off, not lose everything.
    expect(routes('reset my allergies')).toContain('rules_picker');
    expect(routes('reset my allergies')).not.toContain('reset');
  });
});

describe('the reset verb never mutates on its own', () => {
  it('is only ever a confirmation trigger', async () => {
    // This is what makes widening a destructive-sounding verb safe: the
    // handler arms a Yes/Cancel (armResetConfirmation) and the destruction
    // lives behind that. If this ever changes, narrow RE_PROFILE_RESET again.
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../src/commands.js', import.meta.url), 'utf8'));
    const idx = src.indexOf('RE_PROFILE_RESET.test(');
    expect(idx).toBeGreaterThan(-1);
    expect(src.slice(idx, idx + 300)).toContain('armResetConfirmation');
  });
});

describe('the classify.js copy of the diet-menu pattern stays in sync', () => {
  it('matches the source', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('../src/classify.js', import.meta.url), 'utf8'));
    const m = src.match(/const RE_STRICTNESS_MENU = (\/.*\/i);/);
    expect(m, 'RE_STRICTNESS_MENU not found in classify.js').toBeTruthy();
    expect(m[1]).toBe(RE_DIET_MENU.toString());
  });
});

// ============================================
// The three strictness levels must not be OFFERED anywhere (2026-07-28).
// Recognising the words is deliberate and stays — typing "make me strict"
// opens the customize picker rather than dead-ending. What must never come
// back is presenting Strict / Moderate / Monk-level as a CHOICE.
// ============================================
describe('no user-facing surface offers a strictness level', () => {
  const LEVEL_WORDS = /\b(?:very[ -]?strict|monk|maharaj|moderate|flexible)\b/i;

  it('the diet picklist offers none of them', async () => {
    const { DIET_PICKLIST } = await import('../src/onboarding.js');
    for (const row of DIET_PICKLIST.rows) expect(row.title).not.toMatch(LEVEL_WORDS);
    expect(DIET_PICKLIST.body).not.toMatch(LEVEL_WORDS);
    expect(DIET_PICKLIST.fallbackText).not.toMatch(LEVEL_WORDS);
  });

  it('the welcome and capabilities copy offers none of them', async () => {
    const { getWelcomeMessage, getCapabilitiesMenu } = await import('../src/onboarding.js');
    const menu = getCapabilitiesMenu();
    for (const text of [getWelcomeMessage(), menu.body, ...menu.rows.map((r) => r.title)]) {
      expect(text).not.toMatch(LEVEL_WORDS);
    }
  });

  it('the prompt forbids Claude from using the words at all', async () => {
    const { CORE_IDENTITY } = await import('../src/prompts.js');
    // Not "absent" — the prompt names them precisely in order to ban them.
    expect(CORE_IDENTITY).toMatch(/never use the words "strict\/moderate\/flexible"/i);
  });

  // Re-pointed 2026-08-14: the WhatsApp customize picker was deleted, and the
  // form's tradition screen is the surface that replaced it.
  it('no tradition-customize row is a level', async () => {
    const { buildScreen3Traditions } = await import('../src/select-form.js');
    const t = buildScreen3Traditions({ religious_overlay: 'jain' });
    for (const cat of Object.values(t)) {
      for (const r of cat.rows) expect(r.title).not.toMatch(LEVEL_WORDS);
    }
  });
});
