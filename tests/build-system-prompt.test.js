// ============================================
// build-system-prompt.test.js — regression tests for the three-way community
// rules selection. A confirmed-Vegan (or any non-Jain/BAPS) user's Claude
// call must NEVER receive Jain-strictness framing — found via a P1-39
// staging test where buildSystemPrompt defaulted every non-BAPS user to
// RULES_JAIN, confusing Claude into skipping the INGREDIENTS_JSON
// instruction for a confirmed-Vegan user's label scan.
// ============================================
import { describe, it, expect } from 'vitest';
import { buildSystemPrompt } from '../src/utils.js';

// buildSystemPrompt returns [staticBlock, dynamicBlock]; helpers to read both.
const staticText = (blocks) => blocks[0].text;
const dynamicText = (blocks) => blocks[1].text;

describe('buildSystemPrompt — community rules selection', () => {
  it('a Jain user gets RULES_GENERAL now (Jain migration Phase 3 — no more strictness rule table)', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'jain', overlay_strictness: 'moderate' }, '', null);
    const text = staticText(blocks);
    expect(text).not.toContain('JAIN DIETARY RESTRICTIONS');
    expect(text).toContain('There is no "strictness level" concept for ANY user, ever, for any');
  });

  it('a BAPS user gets RULES_GENERAL now (BAPS strictness removal — no more strictness rule table)', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'swaminarayan' }, '', null);
    const text = staticText(blocks);
    expect(text).not.toContain('BAPS SWAMINARAYAN DIETARY RULES');
    expect(text).toContain('There is no "strictness level" concept for ANY user, ever, for any');
  });

  it('a user with NO community (disclosure mode / confirmed Vegan etc.) gets RULES_GENERAL, not the old Jain/BAPS rule tables', () => {
    const blocks = buildSystemPrompt({ base_diet: 'vegan', confirmed_profiles: ['vegan'] }, '', null);
    const text = staticText(blocks);
    expect(text).toContain('DIETARY FRAMEWORK');
    expect(text).not.toContain('JAIN DIETARY RESTRICTIONS');
    expect(text).not.toContain('BAPS SWAMINARAYAN DIETARY RULES');
    // CORE_IDENTITY carries the single strictness-level denial (it used to be
    // duplicated in RULES_GENERAL; merged to one place 2026-07-28).
    expect(text).toContain('There is no "strictness level" concept for ANY user, ever, for any');
  });
});

describe('buildSystemPrompt — dynamic profile line', () => {
  it('does NOT default an unset community to "jain" (the exact bug)', () => {
    const blocks = buildSystemPrompt({ base_diet: 'vegan' }, '', null);
    expect(dynamicText(blocks)).toContain('Community: general');
    expect(dynamicText(blocks)).not.toContain('Community: jain');
  });

  // 2026-07-25: profileLabel now collapses to the most-specific pick only
  // (Vegan implies vegetarian+eggless internally — see profiles.js — but a
  // user who picked "Vegan" doesn't want to see all three named back at
  // them). The underlying restriction matching is unaffected, only display.
  it('shows the real dietary profile label for a confirmed non-Jain user (Vegan collapses to just "Vegan", not its expanded ancestor categories)', () => {
    const blocks = buildSystemPrompt({ confirmed_profiles: ['vegan'], base_diet: 'vegan' }, '', null);
    expect(dynamicText(blocks)).toContain('Dietary profile: Vegan');
    expect(dynamicText(blocks)).not.toContain('Vegetarian, Eggless, Vegan');
  });

  it('a Jain user now shows a real Dietary profile label and "not applicable" strictness (Jain migration Phase 3)', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'jain', overlay_strictness: 'strict' }, '', null);
    expect(dynamicText(blocks)).toContain('Community: jain');
    expect(dynamicText(blocks)).toContain('Dietary profile: Vegetarian, Jain');
    expect(dynamicText(blocks)).toContain('Strictness: not applicable');
  });

  it('a Jain user with backfilled overrides gets a JAIN RESTRICTIONS block reflecting their real settings, not generic Jain knowledge (regression: text Q&A was answering from Claude training data, ignoring ingredient_overrides entirely)', () => {
    const blocks = buildSystemPrompt({
      religious_overlay: 'jain',
      overlay_strictness: 'moderate',
      ingredient_overrides: [
        { tag: 'other_root_veg', action: 'allow' },
        { tag: 'brinjal_figs', action: 'allow' },
        { tag: 'yeast_fermented', action: 'allow' },
        { tag: 'sprouted_pulses', action: 'allow' },
      ],
    }, '', null);
    const text = dynamicText(blocks);
    expect(text).toContain('JAIN RESTRICTIONS FOR THIS USER');
    expect(text).toMatch(/Avoid:.*\bpotato\b/);
    expect(text).toMatch(/Personally allowed.*\bother root veg\b/);
    expect(text).not.toMatch(/Avoid:.*\bother root veg\b/);
  });

  it('a Jain user with NO overrides (fresh pick / strict) shows every jain-restricted tag under Avoid, nothing under allowed', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'jain' }, '', null);
    const text = dynamicText(blocks);
    expect(text).toContain('JAIN RESTRICTIONS FOR THIS USER');
    expect(text).toMatch(/Avoid:.*\bpotato\b/);
    expect(text).not.toContain('Personally allowed');
  });

  it('a non-Jain user never gets a JAIN RESTRICTIONS block', () => {
    const blocks = buildSystemPrompt({ base_diet: 'vegan', confirmed_profiles: ['vegan'] }, '', null);
    expect(dynamicText(blocks)).not.toContain('JAIN RESTRICTIONS');
  });

  it('a BAPS user now shows a real Dietary profile label and "not applicable" strictness (BAPS strictness removal)', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'swaminarayan' }, '', null);
    expect(dynamicText(blocks)).toContain('Community: baps');
    expect(dynamicText(blocks)).toContain('Dietary profile: Vegetarian, BAPS Swaminarayan');
    expect(dynamicText(blocks)).toContain('Strictness: not applicable');
  });

  it('a BAPS user with a backfilled onion override gets a BAPS RESTRICTIONS block reflecting their real settings', () => {
    const blocks = buildSystemPrompt({
      religious_overlay: 'swaminarayan',
      ingredient_overrides: [{ tag: 'onion', action: 'allow' }],
    }, '', null);
    const text = dynamicText(blocks);
    expect(text).toContain('BAPS RESTRICTIONS FOR THIS USER');
    expect(text).toMatch(/Avoid:.*\bgarlic\b/);
    expect(text).toMatch(/Personally allowed.*\bonion\b/);
    expect(text).not.toMatch(/Avoid:.*\bonion\b/);
  });

  it('a BAPS user with NO overrides shows both onion and garlic under Avoid, nothing under allowed', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'swaminarayan' }, '', null);
    const text = dynamicText(blocks);
    expect(text).toContain('BAPS RESTRICTIONS FOR THIS USER');
    expect(text).toMatch(/Avoid:.*\bonion\b/);
    expect(text).toMatch(/Avoid:.*\bgarlic\b/);
    expect(text).not.toContain('Personally allowed');
  });

  it('a non-BAPS user never gets a BAPS RESTRICTIONS block', () => {
    const blocks = buildSystemPrompt({ base_diet: 'vegan', confirmed_profiles: ['vegan'] }, '', null);
    expect(dynamicText(blocks)).not.toContain('BAPS RESTRICTIONS');
  });
});

describe('buildSystemPrompt — MULTILEVEL reminder no longer exists (Jain migration Phase 3)', () => {
  it('a Jain user never gets the MULTILEVEL reminder, even with strictness unset', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'jain', overlay_strictness: null }, '', null);
    expect(dynamicText(blocks)).not.toContain('MULTILEVEL');
  });

  it('a non-Jain user (no strictness concept at all) NEVER gets the MULTILEVEL reminder, even with no profile', () => {
    const blocks = buildSystemPrompt({}, '', null);
    expect(dynamicText(blocks)).not.toContain('MULTILEVEL');
    expect(dynamicText(blocks)).toContain('Strictness: not applicable');
  });

  it('a BAPS user never gets the MULTILEVEL reminder', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'swaminarayan', overlay_strictness: null }, '', null);
    expect(dynamicText(blocks)).not.toContain('MULTILEVEL');
  });
});

// ============================================
// The personal-rules prompt block (2026-07-27). Live failure on prod: a Jain
// user with NO allergies asked "can I eat peanut butter" and was told
// "NOT SAFE — your profile shows a peanut allergy". Nothing in the prompt
// mentioned peanut; the profile was a one-line summary, and Claude filled the
// silence with a plausible-sounding rule the user did not have.
//
// The same gap ran the other way and was worse: a user who DID declare a
// peanut allergy got an overlay block telling Claude to "answer using exactly
// this list", and that list holds the overlay's tags only. The prompt was
// steering a text answer away from a declared allergen.
// ============================================
describe('buildSystemPrompt — the user\'s own allergy/ingredient rules', () => {
  const dynamic = (user) => buildSystemPrompt(user, null, null)[1].text;

  const JAIN_NO_ALLERGIES = {
    base_diet: 'vegetarian', religious_overlay: 'jain',
    confirmed_profiles: ['vegetarian'], restricted_ingredients: [], ingredient_overrides: [],
  };

  it('says "none declared" OUT LOUD when the user has no allergy rules', () => {
    const text = dynamic(JAIN_NO_ALLERGIES);
    expect(text).toContain('none declared');
    expect(text).toMatch(/never invent one/i);
  });

  it('does not mention any allergen for a user with no allergy rules', () => {
    expect(dynamic(JAIN_NO_ALLERGIES).toLowerCase()).not.toContain('peanut');
  });

  it('names a declared allergy AND its cross-contamination tag', () => {
    const text = dynamic({ ...JAIN_NO_ALLERGIES, confirmed_profiles: ['vegetarian', 'peanut'] });
    expect(text).toContain('peanut');
    expect(text).toContain('cross contamination:peanut');
    expect(text).not.toContain('none declared');
  });

  // The whole point: an allergy has to reach a TEXT answer, not just a scan.
  it('tells Claude the rules apply to text questions, not only label scans', () => {
    const text = dynamic({ ...JAIN_NO_ALLERGIES, confirmed_profiles: ['vegetarian', 'peanut'] });
    expect(text).toMatch(/apply to\s*\ntext questions exactly as much as to label scans/);
  });

  // The overlay block used to say "answer using exactly this list" — a list
  // that never contains the user's allergies.
  it('the overlay block no longer presents itself as the whole profile', () => {
    const text = dynamic({ ...JAIN_NO_ALLERGIES, confirmed_profiles: ['vegetarian', 'peanut'] });
    expect(text).not.toContain('answer using exactly this list');
    expect(text).toMatch(/not the user's WHOLE profile/);
  });

  it('the allergy block comes BEFORE the overlay block that refers back to it', () => {
    const text = dynamic({ ...JAIN_NO_ALLERGIES, confirmed_profiles: ['vegetarian', 'peanut'] });
    expect(text.indexOf("THIS USER'S OWN")).toBeLessThan(text.indexOf('JAIN RESTRICTIONS'));
  });

  it('covers a non-overlay user with a personal ingredient rule', () => {
    const text = dynamic({
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [{ tag: 'onion' }], ingredient_overrides: [],
    });
    expect(text).toContain('onion');
    expect(text).not.toContain('none declared');
  });

  it('lists confirmed lifestyle categories with their real trigger tags', () => {
    const text = dynamic({
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian', 'gluten_free'],
      restricted_ingredients: [], ingredient_overrides: [],
    });
    expect(text).toContain('Gluten-free');
    expect(text).toContain('wheat');
  });

  // A diet identity is already in the profile label and the shared rules
  // block; repeating its whole trigger list per message costs tokens for
  // nothing and would drown the actual allergy.
  it('does not repeat the diet identity as a personal rule', () => {
    const text = dynamic({
      base_diet: 'vegan', confirmed_profiles: ['vegetarian', 'eggless', 'vegan'],
      restricted_ingredients: [], ingredient_overrides: [],
    });
    expect(text).toContain('none declared');
  });

  // An entitled 'allow' means the rule is off — the prompt must not keep
  // telling Claude to avoid it, or a text answer contradicts the scan.
  it('omits a tag the user has personally allowed', () => {
    const text = dynamic({
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [{ tag: 'onion' }],
      ingredient_overrides: [{ tag: 'onion', action: 'allow', source: 'variance_ask' }],
    });
    expect(text).toContain('none declared');
  });

  // History is replayed as real assistant turns, so a reply from before a rule
  // changed sits in context for three more messages. Every "Done — peanut
  // unflagged" leaves an earlier turn behind still asserting the allergy.
  it('tells Claude the block wins over anything asserted in history', () => {
    for (const user of [JAIN_NO_ALLERGIES, { ...JAIN_NO_ALLERGIES, confirmed_profiles: ['vegetarian', 'peanut'] }]) {
      expect(dynamic(user)).toMatch(/ignore any claim in an\s*\n?earlier turn that contradicts it/);
    }
  });

  it('never throws on an empty or malformed user', () => {
    expect(() => dynamic({})).not.toThrow();
    expect(dynamic({})).toContain('none declared');
  });
});
