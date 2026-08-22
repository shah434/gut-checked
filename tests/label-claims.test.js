// ============================================
// label-claims.test.js — printed free-from claims (2026-08-22).
//
// The live bug this file exists for: a Wally and Whiz gummy whose product
// name starts with "Vegan" and whose starch is printed as "GLUTENFRI HVEDE"
// came back as "⚠️ Your call — source isn't specified for Gluten-free".
// ============================================
import { describe, it, expect } from 'vitest';
import { detectClaims, labelClaimClears, CLAIMABLE } from '../src/label-claims.js';
import { evaluateVerdict, currentUncertain } from '../src/verdict-eval.js';

const ing = (name, tag, source = 'dictionary', confidence = 1) => ({ name, tag, confidence, source, conflict: false });
const restriction = (category, label, violatingTags) => ({ category, label, violatingTags });
const profile = (label, restrictions, overrides = {}) => ({
  hasProfile: true, profileLabel: label, restrictions, overrides,
});

describe('detectClaims — what a piece of label text asserts', () => {
  it('reads the English forms', () => {
    expect(detectClaims('Gluten Free Oat Bars').has('gluten_free')).toBe(true);
    expect(detectClaims('gluten-free wheat starch').has('gluten_free')).toBe(true);
    expect(detectClaims('Dairy Free Spread').has('dairy_free')).toBe(true);
    expect(detectClaims('Egg-free mayo').has('eggless')).toBe(true);
    expect(detectClaims('Eggless cake mix').has('eggless')).toBe(true);
  });

  it('reads the non-English forms that appear on multilingual panels', () => {
    // The exact Danish string off the gummy label that produced the bug.
    expect(detectClaims('MODIFICERET STIVELSE (GLUTENFRI HVEDE, MAJS, KARTOFFEL)').has('gluten_free')).toBe(true);
    expect(detectClaims('VEGANSK VINGUMMI MED PINK GRAPEFRUGTSMAG').has('vegan')).toBe(true);
    expect(detectClaims('VEGANES FRUCHTGUMMI').has('vegan')).toBe(true);
    expect(detectClaims('glutenfrei').has('gluten_free')).toBe(true);
    expect(detectClaims('sans gluten').has('gluten_free')).toBe(true);
  });

  it('a vegan claim covers vegetarian, eggless and dairy-free', () => {
    const c = detectClaims('100% Vegan Chocolate');
    expect(c.has('vegan')).toBe(true);
    expect(c.has('vegetarian')).toBe(true);
    expect(c.has('eggless')).toBe(true);
    expect(c.has('dairy_free')).toBe(true);
  });

  it('but vegetarian covers ONLY vegetarian — not eggs, not dairy', () => {
    const c = detectClaims('Vegetarian Cheese');
    expect(c.has('vegetarian')).toBe(true);
    expect(c.has('eggless')).toBe(false);
    expect(c.has('dairy_free')).toBe(false);
  });

  it('a claim never reaches a tradition category', () => {
    const c = detectClaims('Vegan Gluten Free Onion Rings');
    expect(c.has('jain')).toBe(false);
    expect(c.has('baps')).toBe(false);
  });
});

describe('detectClaims — things that look like claims and are not', () => {
  it('"not suitable for vegans" is the opposite of a vegan claim', () => {
    expect(detectClaims('Not suitable for vegans').has('vegan')).toBe(false);
    expect(detectClaims('Unsuitable for vegetarians').has('vegetarian')).toBe(false);
  });

  it('"non-vegetarian" is not a vegetarian claim', () => {
    expect(detectClaims('Non-vegetarian pie').has('vegetarian')).toBe(false);
    expect(detectClaims('non vegan').has('vegan')).toBe(false);
  });

  it('a negation in an EARLIER sentence does not kill a later claim', () => {
    // The reason the negation window is short and anchored: an unanchored
    // search finds the "not" in "Does not contain nuts" and wrongly throws
    // away the "Vegan" that follows it.
    expect(detectClaims('Gluten free. Does not contain nuts. Vegan.').has('vegan')).toBe(true);
  });

  it('LACTOSE-free is not a dairy-free claim', () => {
    // The app itself treats these as two different user choices
    // ("Dairy-free" vs "Lactose-free (certified dairy OK)").
    expect(detectClaims('Lactose free milk chocolate').has('dairy_free')).toBe(false);
  });

  it('"may contain gluten" is not a gluten-free claim', () => {
    expect(detectClaims('May contain gluten and traces of nuts').has('gluten_free')).toBe(false);
  });

  it('bare "veg" is not a vegetarian claim', () => {
    expect(detectClaims('Mixed veg samosa').has('vegetarian')).toBe(false);
  });

  it('empty and non-string input is silence, not a crash', () => {
    expect(detectClaims('').size).toBe(0);
    expect(detectClaims(null).size).toBe(0);
    expect(detectClaims(undefined).size).toBe(0);
  });
});

describe('labelClaimClears — scope of a claim', () => {
  it('a product-name claim reaches any ingredient in the product', () => {
    expect(labelClaimClears('vegan', 'Vegan Pink Grapefruit Gummies', 'mono- and diglycerides')).toBe(true);
  });

  it('an ingredient-level claim reaches only that ingredient', () => {
    const product = 'Wally and Whiz Pink Grapefruit';
    expect(labelClaimClears('gluten_free', product, 'modified starch (gluten-free wheat, maize, potato)')).toBe(true);
    // The barley three lines down is vouched for by nothing.
    expect(labelClaimClears('gluten_free', product, 'barley malt extract')).toBe(false);
  });

  it('refuses any category outside the allowlist, even with the claim printed', () => {
    // "Vegan" says nothing about onion or garlic.
    expect(labelClaimClears('jain', 'Vegan Gluten Free Crisps', 'onion powder')).toBe(false);
    expect(labelClaimClears('baps', 'Vegan Gluten Free Crisps', 'garlic powder')).toBe(false);
    // A free-text-declared allergy arrives as `tag:<id>` (profiles.js addTag),
    // which is not a claimable category.
    expect(labelClaimClears('tag:peanut', 'Vegan Gluten Free Crisps', 'groundnut oil')).toBe(false);
    expect(CLAIMABLE.has('egg')).toBe(false);
  });
});

describe('the live Wally and Whiz case, end to end through the verdict engine', () => {
  // Model-tagged (not dictionary) allergy-tier ingredient — isUncertainOnly
  // caps it at ❓, which is what produced "source isn't specified".
  const starch = ing('MODIFICERET STIVELSE (GLUTENFRI HVEDE, MAJS, KARTOFFEL)', 'wheat', 'model', 0.6);
  const glutenFree = profile('Gluten-free', [restriction('gluten_free', 'Gluten-free', ['wheat', 'barley', 'rye'])]);

  it('without the claim it is ❓ — the behaviour being fixed', () => {
    const out = evaluateVerdict([starch, ing('sugar', null)], glutenFree);
    expect(out.verdict).toBe('uncertain');
    expect(out.uncertain.category).toBe('gluten_free');
  });

  it('the printed claim covers it, and clearing that tag gives a clean verdict', () => {
    const out = evaluateVerdict([starch, ing('sugar', null)], glutenFree);
    expect(labelClaimClears(out.uncertain.category, 'Vegan Pink Grapefruit Flavour Gummies', out.uncertain.name)).toBe(true);
    const cleared = evaluateVerdict([starch, ing('sugar', null)], glutenFree, { resolvedSafe: new Set([out.uncertain.tag]) });
    expect(cleared.verdict).toBe('safe');
  });

  it('a claim can never clear a HARD hit — a dictionary wheat stays ❌', () => {
    // Upgrade-from-❓ only. A label that prints "gluten free" over an
    // ingredient list naming plain wheat flour is a label that is wrong, and
    // the ingredient list wins.
    const out = evaluateVerdict([ing('wheat flour', 'wheat')], glutenFree);
    expect(out.verdict).toBe('not_safe');
  });

  it('the snapshot round-trip reproduces the verdict the user was shown', () => {
    // The contract commands.js upholds at its three evaluateVerdict-from-
    // snapshot sites. Without re-supplying resolvedSafe, "Explain more" would
    // recompute the ❓ the verdict message had already cleared — the exact
    // shape of the weakSource bug (2026-08-21), through a new door.
    const ings = [starch, ing('sugar', null)];
    const shown = evaluateVerdict(ings, glutenFree, { resolvedSafe: new Set(['wheat']) });
    const snapshot = { taggedIngredients: ings, profile: glutenFree, resolvedSafe: ['wheat'] };
    const replayed = evaluateVerdict(snapshot.taggedIngredients, snapshot.profile, {
      resolvedSafe: new Set(snapshot.resolvedSafe || []),
    });
    expect(replayed.verdict).toBe(shown.verdict);
    expect(replayed.verdict).toBe('safe');
  });

  it('a snapshot written before this change degrades to the old behaviour, not a crash', () => {
    const snapshot = { taggedIngredients: [starch, ing('sugar', null)], profile: glutenFree };
    const replayed = evaluateVerdict(snapshot.taggedIngredients, snapshot.profile, {
      resolvedSafe: new Set(snapshot.resolvedSafe || []),
    });
    expect(replayed.verdict).toBe('uncertain');
  });

  it('a declared allergy is structurally out of reach — it is never ❓ to begin with', () => {
    // The safety guarantee behind "clear uncertainties only": an ambiguity
    // landing on a declared allergy is routed to a hard ❌ by
    // isAllergyRestriction, so there is no `uncertain` for a claim to act on.
    const peanutAllergy = profile('Peanut allergy', [restriction('peanut', 'Peanut allergy', ['peanut'])]);
    const out = evaluateVerdict([ing('vegetable protein', 'peanut', 'model', 0.5)], peanutAllergy);
    expect(out.verdict).toBe('not_safe');
    expect(out.uncertain).toBeFalsy();
  });
});

describe('disclosure mode — the "if it\'s vegan, it\'s vegetarian" case (2026-08-22)', () => {
  // The follow-up bug: the SAME Wally and Whiz label, scanned by a user with
  // no diet set (disclosure mode, what every user sees before telling us
  // anything). The verdict-mode fix above didn't reach this path at all —
  // disclosure mode reports its uncertain fact as `vegCall`, not `uncertain`,
  // and rebuild-food.js's loop only ever read the latter.
  const ambiguous = ing('mono- and diglycerides', 'emulsifier_471_472', 'dictionary');

  it('without the claim, disclosure mode still hedges — the gap being fixed', () => {
    const out = evaluateVerdict([ambiguous, ing('sugar', null)], null);
    expect(out.mode).toBe('disclosure');
    expect(out.vegCall.verdict).toBe('uncertain');
  });

  it('a "Vegan" product name clears it via currentUncertain + resolvedSafe, same as verdict mode', () => {
    const out = evaluateVerdict([ambiguous, ing('sugar', null)], null);
    const u = currentUncertain(out);
    expect(u).toEqual({ tag: 'emulsifier_471_472', category: 'vegetarian', name: 'mono- and diglycerides', source: 'dictionary' });
    expect(labelClaimClears(u.category, 'Vegan Pink Grapefruit Flavour Gummies', u.name)).toBe(true);

    const cleared = evaluateVerdict([ambiguous, ing('sugar', null)], null, {
      resolvedSafe: new Set([u.tag]),
    });
    expect(cleared.vegCall.verdict).toBe('safe');
  });

  it('a real animal-derived violator in disclosure mode is untouched — upgrade-only', () => {
    const out = evaluateVerdict([ing('gelatin', 'gelatin'), ing('sugar', null)], null, {
      resolvedSafe: new Set(['gelatin']),
    });
    expect(out.vegCall.verdict).toBe('not_safe');
  });
});
