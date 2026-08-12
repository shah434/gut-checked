// ============================================
// diet-counterfactual.test.js — "what would a diet have caught here that this
// user's own rules did not?"
//
// The dangerous failure mode is not a missing line, it is a line that
// manufactures alarm or names an identity at someone off a snack label. Most
// of what's below pins the SILENCE.
// ============================================
import { describe, it, expect } from 'vitest';
import { dietGap, dietGapLine } from '../src/diet-counterfactual.js';
import { effectiveRestrictions } from '../src/profiles.js';

// The population this exists for: flagged an allergy, never picked a diet, so
// they carry base_diet's assumed vegetarian rules and nothing else.
const noDietUser = effectiveRestrictions({ confirmed_profiles: ['peanut'] });
const veganUser = effectiveRestrictions({ base_diet: 'vegan', confirmed_profiles: ['vegan'] });
const jainUser = effectiveRestrictions({ base_diet: 'vegetarian', religious_overlay: 'jain' });

const ing = (name, tag) => ({ name, tag });

describe('dietGap — stays silent unless there is a real gap', () => {
  it('says nothing about a label every offered diet agrees on', () => {
    const gap = dietGap([ing('Wheat flour', 'wheat'), ing('Sugar', null)], noDietUser);
    expect(gap.missed).toEqual([]);
  });

  it('says nothing about an ingredient the user is ALREADY protected from', () => {
    // Gelatin is caught by the assumed vegetarian rules they already carry.
    // Calling it a gap would be a manufactured alarm about a verdict that
    // already came back ❌.
    expect(dietGap([ing('Gelatin', 'gelatin')], noDietUser).missed).toEqual([]);
  });

  it('says nothing to a user whose diet already covers everything on the label', () => {
    expect(dietGap([ing('Milk solids', 'milk_solids')], veganUser).missed).toEqual([]);
  });

  it('says nothing for an empty or missing ingredient list', () => {
    expect(dietGap([], noDietUser).missed).toEqual([]);
    expect(dietGap(null, noDietUser).missed).toEqual([]);
    expect(dietGap(undefined, undefined).missed).toEqual([]);
  });
});

describe('dietGap — finds the real gaps', () => {
  it('surfaces onion, which only the tradition diets flag', () => {
    expect(dietGap([ing('Onion powder', 'onion')], noDietUser).missed).toContain('Onion powder');
  });

  it('surfaces dairy, which vegan flags', () => {
    expect(dietGap([ing('Milk solids', 'milk_solids')], noDietUser).missed).toContain('Milk solids');
  });

  it('no longer surfaces egg — the assumed vegetarian default now covers it', () => {
    // Changed 2026-08-12 with the Vegetarian/Eggetarian fix. Egg used to be a
    // gap because the assumed-vegetarian lens permitted it; now vegetarian
    // means no egg, so there is nothing for another diet to newly catch. A
    // "gap" that is already closed must not be offered as a reason to pick a
    // diet — that would point at something the user already has.
    expect(dietGap([ing('Egg white', 'egg')], noDietUser).missed).toEqual([]);
  });

  it('still surfaces egg for an EGGETARIAN, the one diet that permits it', () => {
    const eggetarian = effectiveRestrictions({ base_diet: 'eggetarian', confirmed_profiles: ['eggetarian'] });
    expect(dietGap([ing('Egg white', 'egg')], eggetarian).missed).toContain('Egg white');
  });

  it('does not repeat an ingredient flagged by several candidate diets', () => {
    const missed = dietGap([ing('Onion', 'onion')], noDietUser).missed;
    expect(missed.filter((n) => n === 'Onion')).toHaveLength(1);
  });

  it('still finds a gap for a user who already has a diet, if one exists', () => {
    // A Jain user isn't asked anything by this — but the function itself must
    // stay honest about what it computes.
    expect(dietGap([ing('Milk solids', 'milk_solids')], jainUser).missed).toContain('Milk solids');
  });
});

describe('dietGapLine — never names a diet, a tradition, or the reader', () => {
  const line = dietGapLine([ing('Onion powder', 'onion')], noDietUser);

  it('produces a line when there is a gap', () => {
    expect(line).toContain('onion powder');
  });

  // The rule tradition-ask.js exists to enforce: a label is a volume control,
  // not evidence about a person. A samosa mix looks identical to a Jain, a
  // Swaminarayan, and someone with no rules at all.
  it('never names a tradition or a diet', () => {
    for (const forbidden of ['Jain', 'Swaminarayan', 'Vegan', 'Vegetarian', 'Eggetarian']) {
      expect(line).not.toContain(forbidden);
      expect(line.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }
  });

  it('never asserts a verdict about the food', () => {
    // "would have been a ❌" raises an alarm about food that is fine for this
    // reader. The line states a fact and offers to do something about it.
    expect(line).not.toContain('❌');
    expect(line).not.toMatch(/not safe|unsafe|avoid this|don't eat/i);
  });

  it('attributes the rule to "some diets", true for every reader', () => {
    expect(line).toContain('Some diets avoid that');
  });

  it('is null — not an empty string — when there is nothing to say', () => {
    expect(dietGapLine([ing('Sugar', null)], noDietUser)).toBe(null);
  });

  it('caps at two ingredients so it never reads as a warning list', () => {
    const ings = [ing('Onion', 'onion'), ing('Potato', 'potato'), ing('Milk solids', 'milk_solids'), ing('Egg', 'egg')];
    // Four genuine gaps...
    expect(dietGap(ings, noDietUser).missed.length).toBeGreaterThan(2);
    // ...but only the first two are ever named. Asserted on the clause
    // itself, not on the whole line — the closing sentence has its own "and".
    const named = dietGapLine(ings, noDietUser).match(/This has (.+?)\. Some diets/)[1];
    expect(named.split(' and ')).toHaveLength(2);
  });
});
