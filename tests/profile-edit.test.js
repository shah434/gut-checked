// ============================================
// profile-edit.test.js — the pure mutation layer (src/profile-edit.js).
//
// These are mostly REGRESSION tests for a bug class the old code could not
// express: "the write succeeded" and "the rule is off" were treated as the
// same thing. They aren't. A tag can be both a personal rule and part of the
// diet template, and deleting the personal entry then changes nothing at all
// while the user is told it worked.
// ============================================
import { describe, it, expect } from 'vitest';
import {
  planFlag, planUnflag, planAddRules, planVariance, isRestricted, canUnflag, readRestrictedRules,
  parseRuleId, categoryRuleId, ruleLabel, promoteToCategoryRule,
  ruleAddedAt, readRuleDates, RULE_DATES_FIELD, flaggableRestrictions,
  readFirstHitBaseline, takeFirstHit, FIRST_HIT_FIELD,
} from '../src/profile-edit.js';
import { effectiveRestrictions } from '../src/profiles.js';
import { evaluateVerdict } from '../src/verdict-eval.js';

const dictIng = (name, tag) => ({ name, tag, confidence: 1, source: 'dictionary' });

// The invariant the whole module rests on: isRestricted must agree with the
// code that actually decides verdicts. If these ever diverge, the app starts
// telling users things its own verdicts contradict.
function verdictSaysRestricted(user, tag) {
  const evald = evaluateVerdict([dictIng('X', tag)], effectiveRestrictions(user));
  return evald.mode === 'verdict' && evald.verdict === 'not_safe';
}

describe('isRestricted agrees with evaluateVerdict', () => {
  const cases = [
    ['vegetarian, shellfish', { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'] }, 'shellfish'],
    ['vegan, milk', { base_diet: 'vegan', confirmed_profiles: ['vegan'] }, 'milk_solids'],
    ['jain, potato', { religious_overlay: 'jain', confirmed_profiles: [] }, 'potato'],
    ['personal peanut', { restricted_ingredients: [{ tag: 'peanut' }] }, 'peanut'],
    ['peanut overridden', {
      restricted_ingredients: [{ tag: 'peanut' }],
      ingredient_overrides: [{ tag: 'peanut', action: 'allow' }],
    }, 'peanut'],
    ['unrelated tag', { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'] }, 'peanut'],
  ];
  for (const [name, user, tag] of cases) {
    it(name, () => {
      expect(isRestricted(user, tag)).toBe(verdictSaysRestricted(user, tag));
    });
  }
});

describe('planUnflag — reports the outcome, never assumes it', () => {
  // The headline bug (2026-07-27). shellfish carries category
  // ['shellfish','vegetarian','vegan'], so a vegetarian's own diet already
  // forbids it. The old code saw "it's in restricted_ingredients" -> deleted
  // the entry -> wrote no override -> sent "Done — shellfish unflagged"
  // while every later scan still hard-failed on shellfish.
  it('a personal rule the diet ALSO covers is reported as still flagged, not removed', () => {
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [{ tag: 'shellfish' }], ingredient_overrides: [],
    };
    const plan = planUnflag(user, ['shellfish']);

    expect(plan.removed).toEqual([]);
    expect(plan.stillFlagged).toEqual([{ rule: 'shellfish', heldBy: 'Vegetarian' }]);
    // The user's own entry IS gone — they asked for that and it's theirs.
    expect(plan.fields.restricted_ingredients).toEqual([]);
    // But no override is invented for a template rule that isn't a
    // documented variance point: that would silently disable a core rule of
    // the profile the user confirmed, via a path canUnflag itself refuses.
    expect(plan.fields.ingredient_overrides).toEqual([]);
    // And the state the caller writes really does still flag it.
    expect(isRestricted({ ...user, ...plan.fields }, 'shellfish')).toBe(true);
  });

  it('same for a vegan removing a dairy allergy', () => {
    const user = {
      base_diet: 'vegan', confirmed_profiles: ['vegan'],
      restricted_ingredients: [{ tag: 'milk_solids' }], ingredient_overrides: [],
    };
    const plan = planUnflag(user, ['milk_solids']);
    expect(plan.removed).toEqual([]);
    expect(plan.stillFlagged).toEqual([{ rule: 'milk_solids', heldBy: 'Vegan' }]);
  });

  it('a personal rule nothing else covers is genuinely removed, with no override', () => {
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [{ tag: 'peanut' }, { tag: 'sesame' }], ingredient_overrides: [],
    };
    const plan = planUnflag(user, ['peanut']);
    expect(plan.removed).toEqual(['peanut']);
    expect(plan.stillFlagged).toEqual([]);
    expect(plan.fields.restricted_ingredients).toEqual([{ tag: 'sesame' }]);
    expect(plan.fields.ingredient_overrides).toEqual([]);
    expect(isRestricted({ ...user, ...plan.fields }, 'peanut')).toBe(false);
  });

  it('a template-only variance point gets the allow override — the one sanctioned mechanism', () => {
    const user = { religious_overlay: 'jain', restricted_ingredients: [], ingredient_overrides: [] };
    const plan = planUnflag(user, ['potato']);
    expect(plan.removed).toEqual(['potato']);
    expect(plan.fields.ingredient_overrides).toEqual([
      expect.objectContaining({ tag: 'potato', action: 'allow' }),
    ]);
    expect(isRestricted({ ...user, ...plan.fields }, 'potato')).toBe(false);
  });

  // hing_compounded is a Jain rule that is NOT a variance point, so no
  // override is permitted. (This test used `onion` until 2026-08-14, when
  // onion/garlic became variance points — see CATEGORIES.jain.) Nothing to
  // delete: the rule must survive untouched and be reported as refused.
  it('a core template rule is refused, and nothing is written', () => {
    const user = { religious_overlay: 'jain', restricted_ingredients: [], ingredient_overrides: [] };
    const plan = planUnflag(user, ['hing_compounded']);
    expect(plan.removed).toEqual([]);
    expect(plan.stillFlagged).toEqual([]);
    expect(plan.refused).toEqual([{ rule: 'hing_compounded', heldBy: 'Jain' }]);
    expect(plan.fields.ingredient_overrides).toEqual([]);
    expect(isRestricted({ ...user, ...plan.fields }, 'hing_compounded')).toBe(true);
  });

  it('partitions a mixed multi-tag request three ways in one write', () => {
    const user = {
      base_diet: 'vegetarian', religious_overlay: 'jain', confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [{ tag: 'peanut' }, { tag: 'shellfish' }], ingredient_overrides: [],
    };
    const plan = planUnflag(user, ['peanut', 'shellfish', 'potato', 'hing_compounded']);
    expect(plan.removed).toEqual(['peanut', 'potato']);
    expect(plan.stillFlagged.map((s) => s.rule)).toEqual(['shellfish']);
    expect(plan.refused.map((s) => s.rule)).toEqual(['hing_compounded']);
  });
});

describe('planFlag', () => {
  // A declared allergy and "my diet happens to exclude this" are different
  // facts — only the first belongs under "my allergies" or in the removal
  // picker, so an allergy-tier tag always gets its own personal entry.
  it('writes a personal entry for an allergy-tier tag the diet already covers', () => {
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [], ingredient_overrides: [],
    };
    const plan = planFlag(user, ['shellfish']);
    expect(plan.flagged).toEqual(['shellfish']);
    expect(plan.fields.restricted_ingredients).toEqual([
      expect.objectContaining({ tag: 'shellfish', source: 'conversational_edit' }),
    ]);
  });

  it('no-ops a NON-allergy tag the diet already covers', () => {
    const user = { religious_overlay: 'jain', restricted_ingredients: [], ingredient_overrides: [] };
    const plan = planFlag(user, ['onion']);
    expect(plan.flagged).toEqual([]);
    expect(plan.alreadyFlagged).toEqual(['onion']);
    expect(plan.fields.restricted_ingredients).toEqual([]);
  });

  it('re-flagging clears a stale allow override', () => {
    const user = {
      restricted_ingredients: [],
      ingredient_overrides: [{ tag: 'peanut', action: 'allow', source: 'conversational_edit' }],
    };
    const plan = planFlag(user, ['peanut']);
    expect(plan.flagged).toEqual(['peanut']);
    expect(plan.fields.ingredient_overrides).toEqual([]);
    expect(isRestricted({ ...user, ...plan.fields }, 'peanut')).toBe(true);
  });

  // The category ask ("Lactose-free (certified dairy OK)") could fire twice
  // and appended blindly, producing two identical entries — a duplicate
  // bullet in the profile view and "2 ingredients customized to you" for one
  // ingredient.
  it('never writes a duplicate entry for a tag already flagged', () => {
    const user = {
      restricted_ingredients: [{ tag: 'lactose', source: 'category_ask', confirmed_at: '2026-07-20T10:00:00Z' }],
      ingredient_overrides: [],
    };
    const plan = planFlag(user, ['lactose'], 'category_ask');
    expect(plan.flagged).toEqual([]);
    expect(plan.alreadyFlagged).toEqual(['lactose']);
    expect(plan.fields.restricted_ingredients).toHaveLength(1);
    // The rule is present exactly once, not twice (customizedCount, which this
    // used to count, was dead and is gone as of 2026-07-27).
    expect(readRestrictedRules({ ...user, ...plan.fields }).filter((r) => r.tag === 'lactose'))
      .toHaveLength(1);
  });

  it('dedupes repeats within one request', () => {
    const plan = planFlag({ restricted_ingredients: [], ingredient_overrides: [] }, ['peanut', 'peanut']);
    expect(plan.flagged).toEqual(['peanut']);
    expect(plan.fields.restricted_ingredients).toHaveLength(1);
  });

  // profiles.js ignores an unknown tag when resolving restrictions, but
  // profile-view.js WOULD list it — a rule that reads as active and isn't.
  it('ignores a tag the watchlist does not know', () => {
    const plan = planFlag({ restricted_ingredients: [], ingredient_overrides: [] }, ['not_a_real_tag']);
    expect(plan.flagged).toEqual([]);
    expect(plan.fields.restricted_ingredients).toEqual([]);
  });
});

describe('readRestrictedRules', () => {
  // No writer produces the bare-string shape today, but readers disagreed on
  // whether to accept it: effectiveRestrictions did, profile-view didn't, so
  // one would have been an active restriction the profile view never listed.
  it('normalizes the legacy bare-string entry shape', () => {
    expect(readRestrictedRules({ restricted_ingredients: ['peanut', { tag: 'sesame' }] }))
      .toEqual([{ tag: 'peanut' }, { tag: 'sesame' }]);
  });

  it('drops malformed entries rather than carrying a tagless rule', () => {
    expect(readRestrictedRules({ restricted_ingredients: [null, {}, { tag: '' }, { tag: 'soy' }] }))
      .toEqual([{ tag: 'soy' }]);
  });
});

describe('canUnflag', () => {
  it('permits a rule the user added themselves', () => {
    expect(canUnflag({ restricted_ingredients: [{ tag: 'peanut' }] }, 'peanut')).toBe(true);
  });

  it('permits their own overlay\'s variance point', () => {
    expect(canUnflag({ religious_overlay: 'jain' }, 'potato')).toBe(true);
  });

  // Onion is a BAPS variance point, never a Jain one.
  // Onion/garlic became Jain variance points 2026-08-14 (product decision —
  // see CATEGORIES.jain). Both overlays can now unflag them.
  it('allows a variance point of their overlay, for either tradition', () => {
    expect(canUnflag({ religious_overlay: 'jain' }, 'onion')).toBe(true);
    expect(canUnflag({ religious_overlay: 'swaminarayan' }, 'onion')).toBe(true);
  });

  it('still refuses a Jain rule that is NOT a variance point', () => {
    // hing_compounded and natural_flavors_opaque stayed off that list.
    expect(canUnflag({ religious_overlay: 'jain' }, 'hing_compounded')).toBe(false);
    expect(canUnflag({ religious_overlay: 'jain' }, 'natural_flavors_opaque')).toBe(false);
  });

  it('refuses a variance point belonging to an overlay the user does not have', () => {
    expect(canUnflag({ religious_overlay: null }, 'potato')).toBe(false);
  });
});

// ============================================
// Category rules (2026-07-27). Some restrictions can't be expressed as one
// tag: "gluten" spans wheat/barley/rye/…, "dairy" spans milk_solids/ghee/….
// Those live in confirmed_profiles — the field the category ask already
// writes when a user TAPS "Gluten-free" — so typed and tapped land in the
// same state. Before this, typed input was strictly weaker than tapped.
// ============================================
describe('category rules', () => {
  const vegetarian = () => ({
    base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
    restricted_ingredients: [], ingredient_overrides: [],
  });

  it('parseRuleId / ruleLabel round-trip a category and leave a tag alone', () => {
    expect(parseRuleId(categoryRuleId('gluten_free'))).toEqual({ kind: 'category', id: 'gluten_free' });
    expect(parseRuleId('peanut')).toEqual({ kind: 'tag', id: 'peanut' });
    expect(ruleLabel(categoryRuleId('gluten_free'))).toBe('Gluten-free');
    expect(ruleLabel('tree_nut')).toBe('tree nut');
  });

  // B33 (2026-09-17) — "you already set this" and "your DIET covers this" are
  // different facts and were merged into one bucket, so the reply said
  // "Already flagging gelatin for you — nothing to change" to a vegetarian
  // whose profile card then read "none set". Both true, together a
  // contradiction, and the wording implies the user set it themselves.
  it('planAddRules separates a diet-covered rule from one the user set', () => {
    const plan = planAddRules(vegetarian(), ['gelatin']);
    expect(plan.added).toEqual([]);
    expect(plan.alreadyActive).toContain('gelatin');
    expect(plan.coveredByDiet).toContain('gelatin');
  });

  it('a rule the user set themselves is NOT reported as diet-covered', () => {
    const u = vegetarian();
    const first = planAddRules(u, ['honey']);
    expect(first.added).toContain('honey');
    const again = planAddRules({ ...u, ...first.fields }, ['honey']);
    expect(again.alreadyActive).toContain('honey');
    expect(again.coveredByDiet).not.toContain('honey');
  });

  it('planAddRules sends a category to confirmed_profiles and a tag to restricted_ingredients', () => {
    // 'lactose' is allergy-tier but has no same-named category, so it stays a
    // tag. (This used to use 'egg', which gained its own category 2026-07-27.)
    const plan = planAddRules(vegetarian(), [categoryRuleId('gluten_free'), 'lactose']);
    expect(plan.fields.confirmed_profiles).toEqual(['vegetarian', 'gluten_free']);
    expect(plan.fields.restricted_ingredients).toEqual([
      expect.objectContaining({ tag: 'lactose' }),
    ]);
    expect(plan.added).toEqual(['lactose', categoryRuleId('gluten_free')]);
  });

  // peanut/tree_nut/sesame/soy/shellfish are each a tag id AND a category id.
  // A declared allergy has to be stored as the CATEGORY, because the category
  // is what also carries cross_contamination:* — tapping "Peanut allergy"
  // always did this, typing "allergic to peanut" wrote the bare tag and left
  // "may contain peanuts" returning SAFE. Promotion is applied centrally so
  // every entry point (dictionary clause, Haiku fallback, diet ask) matches.
  it('promotes an allergen that is its own category to the category rule', () => {
    // 'egg' joined this list 2026-07-27 — it was the one top-9 allergen with
    // no category of its own, so a declared egg allergy never reached
    // cross_contamination:egg and "may contain egg" came back SAFE.
    for (const id of ['peanut', 'tree_nut', 'sesame', 'soy', 'shellfish', 'egg']) {
      expect(promoteToCategoryRule(id)).toBe(categoryRuleId(id));
    }
    // A tag whose ONLY category is allergy-tier widens to it (2026-07-27,
    // live: "shouldn't wheat be flagged as gluten?"). Flagging bare `wheat`
    // left barley/rye/wheat_starch unprotected, and nothing in the product
    // means "just wheat, not gluten" — gluten_free's picker offers the
    // category or nothing.
    for (const id of ['wheat', 'barley', 'rye', 'wheat_starch']) {
      expect(promoteToCategoryRule(id)).toBe(categoryRuleId('gluten_free'));
    }
    // These must still stay narrow, each for its own reason:
    //  lactose      — a TAG inside dairy_free with TWO categories
    //                 (dairy_free, vegan). It also has a real user-facing
    //                 meaning of its own: the category ask's "Lactose-free
    //                 (certified dairy OK)" row writes exactly this.
    //  milk_solids  — two categories, so widening is ambiguous.
    //  onion        — categories are ['jain','baps']; widening a single flag
    //                 into a religious overlay the user never claimed is the
    //                 failure the ALLERGY_ONLY guard exists to prevent.
    for (const id of ['lactose', 'milk_solids', 'onion', 'garlic']) {
      expect(promoteToCategoryRule(id)).toBe(id);
    }
  });

  // The actual point of giving egg a category: the cross-contamination tag
  // already existed but hung off `eggless`, so it was reachable by a VEGAN and
  // not by someone who had explicitly declared an egg allergy.
  it('a declared egg allergy covers "may contain egg"', () => {
    const plan = planAddRules(vegetarian(), ['egg']);
    const user = { ...vegetarian(), ...plan.fields };
    expect(plan.added).toEqual([categoryRuleId('egg')]);
    expect(isRestricted(user, 'cross_contamination:egg')).toBe(true);
    // and the ordinary egg tags still covered, via the extends chain
    expect(isRestricted(user, 'egg')).toBe(true);
    expect(isRestricted(user, 'mayonnaise')).toBe(true);
  });

  it('a declared peanut allergy makes "may contain peanuts" a hard fail, like tapping it does', () => {
    const plan = planAddRules(vegetarian(), ['peanut']);
    const user = { ...vegetarian(), ...plan.fields };
    expect(plan.added).toEqual([categoryRuleId('peanut')]);
    expect(user.confirmed_profiles).toEqual(['vegetarian', 'peanut']);
    expect(isRestricted(user, 'cross_contamination:peanut')).toBe(true);
    expect(isRestricted(user, 'peanut')).toBe(true);
  });

  // "remove peanut" names the TAG, but the rule now lives as a category —
  // canUnflag and planUnflag both have to recognise that or the user gets
  // refused a rule they set themselves.
  it('a plain tag-worded removal clears the confirmed category', () => {
    const user = { ...vegetarian(), confirmed_profiles: ['vegetarian', 'peanut'] };
    expect(canUnflag(user, 'peanut')).toBe(true);
    const plan = planUnflag(user, ['peanut']);
    expect(plan.removed).toEqual(['peanut']);
    expect(plan.fields.confirmed_profiles).toEqual(['vegetarian']);
    expect(isRestricted({ ...user, ...plan.fields }, 'cross_contamination:peanut')).toBe(false);
  });

  // The coverage gap this closes: a tag-only rule for wheat leaves barley and
  // rye unflagged, so a typed gluten allergy was weaker than a tapped one.
  it('a confirmed category covers every tag in it, not just the obvious one', () => {
    const user = { ...vegetarian(), ...planAddRules(vegetarian(), [categoryRuleId('gluten_free')]).fields };
    for (const tag of ['wheat', 'barley', 'rye']) {
      expect(isRestricted(user, tag)).toBe(true);
    }
  });

  it('re-confirming a category clears a stale allow on the tags it covers', () => {
    const user = {
      ...vegetarian(),
      restricted_ingredients: [{ tag: 'barley' }],
      ingredient_overrides: [{ tag: 'barley', action: 'allow' }],
    };
    const plan = planAddRules(user, [categoryRuleId('gluten_free')]);
    expect(plan.fields.ingredient_overrides).toEqual([]);
  });

  it('planAddRules no-ops a category already confirmed', () => {
    const user = { ...vegetarian(), confirmed_profiles: ['vegetarian', 'gluten_free'] };
    const plan = planAddRules(user, [categoryRuleId('gluten_free')]);
    expect(plan.added).toEqual([]);
    expect(plan.alreadyActive).toEqual([categoryRuleId('gluten_free')]);
    expect(plan.fields.confirmed_profiles).toBeUndefined();
  });

  it('planUnflag removes a confirmed category and really stops the flagging', () => {
    const user = { ...vegetarian(), confirmed_profiles: ['vegetarian', 'gluten_free'] };
    const plan = planUnflag(user, [categoryRuleId('gluten_free')]);
    expect(plan.removed).toEqual([categoryRuleId('gluten_free')]);
    expect(plan.fields.confirmed_profiles).toEqual(['vegetarian']);
    expect(isRestricted({ ...user, ...plan.fields }, 'barley')).toBe(false);
  });

  // Same outcome rule as the tag side: dropping the category doesn't stop the
  // flagging when the diet itself still covers those ingredients.
  it('reports still-flagged when the diet still covers the category', () => {
    const vegan = {
      base_diet: 'vegan', confirmed_profiles: ['vegan', 'dairy_free'],
      restricted_ingredients: [], ingredient_overrides: [],
    };
    const plan = planUnflag(vegan, [categoryRuleId('dairy_free')]);
    expect(plan.removed).toEqual([]);
    expect(plan.stillFlagged).toEqual([{ rule: categoryRuleId('dairy_free'), heldBy: 'Vegan' }]);
  });

  // A diet identity is "change my diet", a different affordance — it must not
  // be removable through the ingredient-rule path.
  it('refuses to remove a diet identity as if it were an ingredient rule', () => {
    const vegan = { base_diet: 'vegan', confirmed_profiles: ['vegan'], restricted_ingredients: [], ingredient_overrides: [] };
    const plan = planUnflag(vegan, [categoryRuleId('vegan')]);
    expect(plan.removed).toEqual([]);
    expect(plan.refused).toEqual([{ rule: categoryRuleId('vegan'), heldBy: 'Vegan' }]);
    expect(plan.fields.confirmed_profiles).toBeUndefined();
  });
});

// ============================================
// rule_added_at (migration 017) — when each rule was added.
//
// A tag rule always carried its own confirmed_at. A CATEGORY rule had nowhere
// to put one, and since promoteToCategoryRule that is where a DECLARED ALLERGY
// lives — so a peanut allergy was the rule a user could least easily date.
//
// Every write is gated on the column being PRESENT, because updateUser only
// LOGS a failed PATCH rather than throwing: patching a column that doesn't
// exist yet would discard the rule itself, silently. Absent column must mean
// "no dates", never "no rule".
// ============================================
describe('rule_added_at', () => {
  const migrated = () => ({
    base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
    restricted_ingredients: [], ingredient_overrides: [], [RULE_DATES_FIELD]: {},
  });
  const unmigrated = () => ({
    base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
    restricted_ingredients: [], ingredient_overrides: [],
  });

  it('dates a category rule, which is where a declared allergy lives', () => {
    const plan = planAddRules(migrated(), ['peanut']);
    expect(plan.added).toEqual([categoryRuleId('peanut')]);
    expect(plan.fields[RULE_DATES_FIELD][categoryRuleId('peanut')]).toBeTruthy();
  });

  it('dates tag rules and category rules from one call', () => {
    const plan = planAddRules(migrated(), ['lactose', categoryRuleId('gluten_free')]);
    const dates = plan.fields[RULE_DATES_FIELD];
    expect(Object.keys(dates).sort()).toEqual(['category:gluten_free', 'lactose']);
  });

  // The safety property: never patch a column this environment doesn't have.
  it('writes NOTHING when the column is absent, and still writes the rule', () => {
    const plan = planAddRules(unmigrated(), ['peanut', categoryRuleId('gluten_free')]);
    expect(RULE_DATES_FIELD in plan.fields).toBe(false);
    expect(plan.fields.confirmed_profiles).toEqual(
      expect.arrayContaining(['peanut', 'gluten_free'])
    );
  });

  // Re-confirming an existing rule is not a new rule — overwriting would make
  // a long-standing allergy look like it was declared today.
  it('keeps the FIRST date when a rule is re-confirmed', () => {
    const then = '2026-01-01T00:00:00.000Z';
    const user = { ...migrated(), confirmed_profiles: ['vegetarian', 'gluten_free'],
      [RULE_DATES_FIELD]: { 'category:gluten_free': then } };
    const plan = planAddRules(user, [categoryRuleId('gluten_free'), 'lactose']);
    const dates = { ...user[RULE_DATES_FIELD], ...plan.fields[RULE_DATES_FIELD] };
    expect(dates['category:gluten_free']).toBe(then);
  });

  // But a rule the user REMOVED and later re-added should date from the
  // re-adding, so the removal has to forget it.
  it('forgets the date of a rule that was removed', () => {
    const user = { ...migrated(), confirmed_profiles: ['vegetarian', 'peanut'],
      [RULE_DATES_FIELD]: { 'category:peanut': '2026-01-01T00:00:00.000Z' } };
    const plan = planUnflag(user, [categoryRuleId('peanut')]);
    expect(plan.removed).toEqual([categoryRuleId('peanut')]);
    expect(plan.fields[RULE_DATES_FIELD]).toEqual({});
  });

  it('ruleAddedAt prefers a tag entry\'s own confirmed_at, so pre-017 rules keep their date', () => {
    const then = '2026-01-01T00:00:00.000Z';
    const user = { ...migrated(), restricted_ingredients: [{ tag: 'lactose', confirmed_at: then }] };
    expect(ruleAddedAt(user, 'lactose')).toBe(then);
    expect(ruleAddedAt(user, categoryRuleId('peanut'))).toBeNull();
  });

  // Migration 018's post-backfill state: the category was added, the original
  // tag entry (and its confirmed_at) deliberately left in place. The date must
  // come from that entry, or a years-old allergy renders undated.
  it('dates a promoted category from the original tag entry when there is one', () => {
    const then = '2026-03-04T00:00:00.000Z';
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian', 'egg'],
      restricted_ingredients: [{ tag: 'egg', confirmed_at: then }],
      ingredient_overrides: [], [RULE_DATES_FIELD]: {},
    };
    expect(ruleAddedAt(user, categoryRuleId('egg'))).toBe(then);
  });

  it('readRuleDates tolerates a missing or malformed column', () => {
    expect(readRuleDates({})).toEqual({});
    expect(readRuleDates({ [RULE_DATES_FIELD]: null })).toEqual({});
    expect(readRuleDates({ [RULE_DATES_FIELD]: ['nope'] })).toEqual({});
  });
});

// ============================================
// rule_first_hit_baseline (migration 023) — PRD-verdict-message.md §3.2:
// "the second scan must feel different." The FIRST verdict a rule actually
// catches something on, and only that one, names the rule. Telling that scan
// apart from the twentieth needs a baseline (flag_hits at confirm time) to
// compare against — same shape and same absent-column safety as rule_added_at
// above, so most of these tests mirror that block's structure on purpose.
// ============================================
describe('rule_first_hit_baseline', () => {
  const migrated = () => ({
    base_diet: 'eggetarian', confirmed_profiles: [],
    restricted_ingredients: [], ingredient_overrides: [],
    // 'lactose' rather than 'egg' for the bare-tag case below: egg is one of
    // the peanut/tree_nut/sesame/soy/shellfish-style ids that IS also its own
    // CATEGORIES key, so promoteToCategoryRule turns it into 'category:egg'
    // before it ever reaches planFirstHitBaseline. lactose has no such entry.
    flag_hits: { peanut: 3, lactose: 1 },
    [FIRST_HIT_FIELD]: {},
  });
  const unmigrated = () => ({
    base_diet: 'eggetarian', confirmed_profiles: [],
    restricted_ingredients: [], ingredient_overrides: [], flag_hits: { peanut: 3 },
  });

  it('arms a category rule with TODAY\'s appearance count, not zero', () => {
    // peanut has already shown up 3 times before the user ever flagged it —
    // a baseline of 0 would make flag_hits' own historical count read as a
    // brand-new hit on the very next scan.
    const plan = planAddRules(migrated(), ['peanut']);
    expect(plan.added).toEqual([categoryRuleId('peanut')]);
    expect(plan.fields[FIRST_HIT_FIELD][categoryRuleId('peanut')]).toBe(3);
  });

  it('arms a bare tag rule off flag_hits directly', () => {
    const plan = planAddRules(migrated(), ['lactose']);
    expect(plan.added).toEqual(['lactose']);
    expect(plan.fields[FIRST_HIT_FIELD].lactose).toBe(1);
  });

  it('writes NOTHING when the column is absent, and still writes the rule', () => {
    const plan = planAddRules(unmigrated(), ['peanut']);
    expect(FIRST_HIT_FIELD in plan.fields).toBe(false);
    expect(plan.added).toEqual([categoryRuleId('peanut')]);
  });

  it('keeps the FIRST baseline when a rule is re-confirmed', () => {
    const user = { ...migrated(), confirmed_profiles: ['peanut'],
      flag_hits: { peanut: 9 }, [FIRST_HIT_FIELD]: { 'category:peanut': 3 } };
    const plan = planAddRules(user, [categoryRuleId('peanut'), 'lactose']);
    expect(plan.fields[FIRST_HIT_FIELD]['category:peanut']).toBe(3);
  });

  it('forgets the baseline of a rule that was removed', () => {
    const user = { ...migrated(), confirmed_profiles: ['peanut'],
      [FIRST_HIT_FIELD]: { 'category:peanut': 3 } };
    const plan = planUnflag(user, [categoryRuleId('peanut')]);
    expect(plan.removed).toEqual([categoryRuleId('peanut')]);
    expect(plan.fields[FIRST_HIT_FIELD]).toEqual({});
  });

  it('readFirstHitBaseline tolerates a missing or malformed column', () => {
    expect(readFirstHitBaseline({})).toEqual({});
    expect(readFirstHitBaseline({ [FIRST_HIT_FIELD]: null })).toEqual({});
    expect(readFirstHitBaseline({ [FIRST_HIT_FIELD]: ['nope'] })).toEqual({});
  });

  describe('takeFirstHit — the consuming half', () => {
    it('qualifies once flag_hits has grown past the baseline', () => {
      const user = { [FIRST_HIT_FIELD]: { egg: 1 } };
      const out = takeFirstHit(user, { egg: 2 }, ['egg']);
      expect(out.ruleId).toBe('egg');
      expect(out.fields[FIRST_HIT_FIELD]).toEqual({});
    });

    it('does not qualify on the SAME scan that armed it — appearances must exceed, not equal', () => {
      // The scan that prompts "flag egg?" already incremented flag_hits before
      // the rule exists; the rule then arms at that exact count. The NEXT
      // scan is the first one that can exceed it.
      const user = { [FIRST_HIT_FIELD]: { egg: 1 } };
      expect(takeFirstHit(user, { egg: 1 }, ['egg']).ruleId).toBeNull();
    });

    it('does not qualify for a rule with no armed baseline — never armed or already consumed', () => {
      expect(takeFirstHit({ [FIRST_HIT_FIELD]: {} }, { egg: 5 }, ['egg']).ruleId).toBeNull();
    });

    it('sums discriminators for a category rule, same definition category-ask.js uses', () => {
      const user = { [FIRST_HIT_FIELD]: { 'category:peanut': 3 } };
      const out = takeFirstHit(user, { peanut: 4 }, ['category:peanut']);
      expect(out.ruleId).toBe('category:peanut');
    });

    it('is a no-op patch when the column is absent — never invents the field', () => {
      const out = takeFirstHit({}, { egg: 9 }, ['egg']);
      expect(out).toEqual({ ruleId: null, fields: {} });
    });

    it('ignores a falsy candidate rather than matching it against an absent key', () => {
      // The live bug this guards: an unset firstHitRuleId and an unset
      // violation.ruleId are BOTH undefined, and `undefined === undefined`
      // is true — the exact shape that made every plain violation carry the
      // clause until this was caught.
      const user = { [FIRST_HIT_FIELD]: { undefined: 5 } };
      expect(takeFirstHit(user, { egg: 9 }, [undefined, null]).ruleId).toBeNull();
    });
  });
});

// The "I can't track X yet" reply names what we CAN do. That list used to be
// written out by hand, a long way from the watchlist it describes. It was
// correct — but untrackable_terms (migration 019) exists precisely to tell us
// which food to add next, so the first time anyone acts on it a hardcoded list
// starts denying a food we now support. A promise going stale is worse than a
// plain gap, so it's derived.
describe('flaggableRestrictions', () => {
  it('names every removable category once, by its short food word', () => {
    expect(flaggableRestrictions()).toEqual([
      'peanut', 'tree nut', 'sesame', 'soy', 'shellfish', 'egg', 'gluten', 'dairy', 'fish', 'sulfites',
    ]);
  });

  it('collapses a multi-tag category to one word', () => {
    const list = flaggableRestrictions();
    // dairy spans six tags and gluten five — each must appear once, and their
    // member tags must not appear separately.
    expect(list.filter((x) => x === 'dairy')).toHaveLength(1);
    for (const member of ['milk solids', 'ghee butter cream', 'lactose', 'whey casein', 'barley', 'rye']) {
      expect(list).not.toContain(member);
    }
  });

  it('says nothing clinical — these go into a sentence, not a profile listing', () => {
    for (const name of flaggableRestrictions()) {
      expect(name).not.toMatch(/allergy|-free|_/);
      expect(name).toBe(name.toLowerCase());
    }
  });

  // The property that actually matters: adding a food to the watchlist must
  // update this sentence on its own.
  it('covers every allergy-tier restriction a user can declare', () => {
    const list = flaggableRestrictions();
    expect(list).toContain('egg');   // gained its category 2026-07-27
    expect(list).toContain('fish');  // has no category — listed by tag name
    expect(list.length).toBeGreaterThanOrEqual(9);
  });
});

// 2026-08-14 — the Jain form offers OPT-IN variance points (leafy_veg,
// multi_seeded, ginger_turmeric_dried carry `category: []`). planVariance only
// ever wrote 'allow' overrides, so ticking one cleared an override that did
// not exist, no category rule existed to take effect, and the user was told a
// rule had been turned on that had not been. These cover the write path.
describe('planVariance — opt-in variance points need a real rule, not an override', () => {
  const jain = () => ({
    base_diet: 'vegetarian', religious_overlay: 'jain', confirmed_profiles: ['vegetarian'],
    restricted_ingredients: [], ingredient_overrides: [],
  });

  it('ticking an opt-in point actually restricts it', () => {
    const plan = planVariance(jain(), { avoid: ['leafy_veg'] }, 'select_form');
    const after = { ...jain(), ...plan.fields };
    expect(isRestricted(after, 'leafy_veg')).toBe(true);
    expect(plan.avoided).toContain('leafy_veg');
    // Written as a personal rule, since no category carries it.
    expect(after.restricted_ingredients.map((r) => r.tag)).toContain('leafy_veg');
  });

  it('unticking an opt-in point deletes the rule rather than leaving a dangling override', () => {
    const on = { ...jain(), ...planVariance(jain(), { avoid: ['multi_seeded'] }, 'select_form').fields };
    expect(isRestricted(on, 'multi_seeded')).toBe(true);

    const plan = planVariance(on, { allow: ['multi_seeded'] }, 'select_form');
    const after = { ...on, ...plan.fields };
    expect(isRestricted(after, 'multi_seeded')).toBe(false);
    expect(after.restricted_ingredients.map((r) => r.tag)).not.toContain('multi_seeded');
    // An 'allow' against a rule that never existed would fail canUnflag at
    // read time and sit in the column unreachable by any picker.
    expect(after.ingredient_overrides.map((o) => o.tag)).not.toContain('multi_seeded');
    expect(plan.allowed).toContain('multi_seeded');
  });

  it('still uses overrides for a category-derived point, in the same submit', () => {
    const plan = planVariance(jain(), { avoid: ['leafy_veg'], allow: ['potato'] }, 'select_form');
    const after = { ...jain(), ...plan.fields };
    expect(isRestricted(after, 'leafy_veg')).toBe(true);   // opt-in, via a rule
    expect(isRestricted(after, 'potato')).toBe(false);     // category, via an override
    expect(after.ingredient_overrides.map((o) => o.tag)).toContain('potato');
    expect(after.restricted_ingredients.map((r) => r.tag)).not.toContain('potato');
  });

  it('is idempotent — ticking an already-on opt-in point writes no duplicate', () => {
    const on = { ...jain(), ...planVariance(jain(), { avoid: ['leafy_veg'] }, 'select_form').fields };
    const again = { ...on, ...planVariance(on, { avoid: ['leafy_veg'] }, 'select_form').fields };
    expect(again.restricted_ingredients.filter((r) => r.tag === 'leafy_veg')).toHaveLength(1);
  });

  it('never invents a rule for a tag the watchlist does not know', () => {
    const plan = planVariance(jain(), { avoid: ['not_a_real_tag'] }, 'select_form');
    expect((plan.fields.restricted_ingredients || []).map((r) => r.tag)).not.toContain('not_a_real_tag');
  });
});
