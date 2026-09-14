// ============================================
// cross-contamination-nuts.test.js — the unspecified-nut advisory and the
// widened cross-contamination phrasings (2026-08-10).
//
// Two safety gaps this closes, both on the zero-false-negative tier:
//   1. "may contain nuts" (no specific nut named) matched NOTHING, so neither
//      a peanut- nor a tree-nut-allergic user was warned.
//   2. "made on shared equipment with tree nuts" matched the DIRECT tree_nut
//      tag by containment and rendered as "contains tree nuts" (❌ presence)
//      instead of the ⚠️ shared-facility caution it is.
// ============================================
import { describe, it, expect } from 'vitest';
import { findTagByAlias, findAllTagsByAlias, allTriggersForCategory, TAGS } from '../src/watchlist.js';
import { effectiveRestrictions } from '../src/profiles.js';
import { evaluateVerdict } from '../src/verdict-eval.js';
import { splitIngredientText, toTaggableEntries } from '../src/ingredient-split.js';
import { retagAgainstWatchlist } from '../src/ingredient-tagging.js';

describe('cross_contamination:nuts_unspecified — warns BOTH nut groups', () => {
  it('matches an unspecified-nut advisory that previously matched nothing', () => {
    for (const phrase of [
      'may contain nuts',
      'may contain traces of nuts',
      'processed in a facility with nuts',
      'made on shared equipment with nuts',
      'manufactured in a facility that also processes nuts',
    ]) {
      expect(findTagByAlias(phrase)?.id, phrase).toBe('cross_contamination:nuts_unspecified');
    }
  });

  it('is carried by BOTH the peanut and the tree_nut category', () => {
    expect(allTriggersForCategory('peanut')).toContain('cross_contamination:nuts_unspecified');
    expect(allTriggersForCategory('tree_nut')).toContain('cross_contamination:nuts_unspecified');
  });

  it('is a hard ❌ for a peanut-allergic user (fail closed on a real allergy)', () => {
    const prof = effectiveRestrictions({ base_diet: 'vegetarian', confirmed_profiles: ['peanut'], restricted_ingredients: [], ingredient_overrides: {} });
    const ev = evaluateVerdict([{ name: 'may contain nuts', tag: 'cross_contamination:nuts_unspecified', confidence: 1, source: 'dictionary' }], prof);
    expect(ev.verdict).toBe('not_safe');
  });

  it('is a hard ❌ for a tree-nut-allergic user too — the whole point of two categories', () => {
    const prof = effectiveRestrictions({ base_diet: 'vegetarian', confirmed_profiles: ['tree_nut'], restricted_ingredients: [], ingredient_overrides: {} });
    const ev = evaluateVerdict([{ name: 'may contain nuts', tag: 'cross_contamination:nuts_unspecified', confidence: 1, source: 'dictionary' }], prof);
    expect(ev.verdict).toBe('not_safe');
  });

  it('is a ⚠️ caution (not a hard verdict) for a user with no nut restriction', () => {
    const ev = evaluateVerdict([{ name: 'may contain nuts', tag: 'cross_contamination:nuts_unspecified', confidence: 1, source: 'dictionary' }], null);
    expect(ev.vegCall.verdict).toBe('safe');
    expect(ev.cautions.some((c) => c.name === 'may contain nuts')).toBe(true);
  });

  it('does not steal a specifically-named nut advisory', () => {
    // A named nut must keep its specific tag, not collapse to the unspecified one.
    expect(findTagByAlias('may contain peanuts')?.id).toBe('cross_contamination:peanut');
    expect(findTagByAlias('may contain tree nuts')?.id).toBe('cross_contamination:tree_nut');
  });

  it('does not fire on an ingredient that merely contains the letters "nut"', () => {
    // Word-boundary guard: peanuts/walnuts/coconut/nutmeg must not read as an
    // unspecified-nut ADVISORY.
    for (const w of ['walnuts', 'coconut', 'nutmeg', 'peanuts', 'butternut squash']) {
      expect(findAllTagsByAlias(w), w).not.toContain('cross_contamination:nuts_unspecified');
    }
  });
});

describe('widened phrasings resolve to the CAUTION, not the direct allergen', () => {
  it('"made on shared equipment with tree nuts" is a caution, not "contains tree nuts"', () => {
    // The bug this fixes: containment matched the direct tree_nut tag first,
    // turning a shared-facility line into a presence ❌.
    expect(findTagByAlias('made on shared equipment with tree nuts')?.id).toBe('cross_contamination:tree_nut');
  });

  it('the standard phrasings resolve for every allergen', () => {
    const cases = {
      'may contain traces of milk': 'cross_contamination:dairy',
      'made in a facility that also processes soy': 'cross_contamination:soy',
      'manufactured in a facility that also processes sesame': 'cross_contamination:sesame',
      'may contain traces of shellfish': 'cross_contamination:shellfish',
      'made on shared equipment with egg': 'cross_contamination:egg',
      'may contain traces of peanuts': 'cross_contamination:peanut',
    };
    for (const [phrase, id] of Object.entries(cases)) {
      expect(findTagByAlias(phrase)?.id, phrase).toBe(id);
    }
  });

  it('every cross-contamination tag still maps to at least one real category', () => {
    for (const t of Object.values(TAGS)) {
      if (!t.id.startsWith('cross_contamination:')) continue;
      expect(t.category.length, t.id).toBeGreaterThan(0);
      expect(t.alwaysWarn, t.id).toBe(true);
    }
  });
});

// ── The PASTED-LABEL path, end to end (2026-09-14) ─────────────────────────
// Every test above passes a hand-made tag straight to evaluateVerdict, so all
// of them stayed green while the live app answered ✅ to a peanut-allergy user
// pasting "...salt. May contain peanuts." (3/3 on staging). The advisory was
// parsed correctly and then dropped by rebuild-food.js's labeled-list branch,
// which read split.ingredients and never split.advisory.
//
// These walk the whole path a pasted label really takes — raw string →
// splitIngredientText → the SAME assembly rebuild-food.js does →
// retagAgainstWatchlist → evaluateVerdict — so a regression in the JOIN
// between those steps fails here, not just a regression inside one of them.
describe('pasted label: advisory sentences reach the verdict', () => {
  // toTaggableEntries is the REAL assembly rebuild-food.js calls, imported
  // rather than copied. A mirrored copy here would have passed happily
  // through the entire live bug.
  const verdictFor = (raw, profile) =>
    evaluateVerdict(retagAgainstWatchlist(toTaggableEntries(splitIngredientText(raw))), profile);

  const allergyProfile = (category, label) => ({
    hasProfile: true, profileLabel: label, overrides: {},
    restrictions: [{ category, label, violatingTags: allTriggersForCategory(category) }],
  });

  it('splitIngredientText puts the advisory in its own bucket, not in ingredients', () => {
    const split = splitIngredientText('Ingredients: rolled oats, sugar, salt. May contain peanuts.');
    expect(split.ingredients.map((i) => i.name)).toEqual(['rolled oats', 'sugar', 'salt']);
    expect(split.advisory).toEqual(['May contain peanuts']);
  });

  it('"May contain peanuts" is ❌ for a declared peanut allergy', () => {
    const ev = verdictFor(
      'Ingredients: rolled oats, sugar, salt. May contain peanuts.',
      allergyProfile('peanut', 'Peanut allergy'),
    );
    expect(ev.verdict).toBe('not_safe');
  });

  it('an unspecified "May contain nuts" is ❌ for peanut AND for tree nut', () => {
    const raw = 'Ingredients: rolled oats, sugar, salt. May contain nuts.';
    expect(verdictFor(raw, allergyProfile('peanut', 'Peanut allergy')).verdict).toBe('not_safe');
    expect(verdictFor(raw, allergyProfile('tree_nut', 'Tree nut allergy')).verdict).toBe('not_safe');
  });

  it('a label with no advisory is still ✅ — the fix must not flag everything', () => {
    const ev = verdictFor(
      'Ingredients: rolled oats, sugar, salt.',
      allergyProfile('peanut', 'Peanut allergy'),
    );
    expect(ev.verdict).toBe('safe');
  });

  it('the advisory does not invent a violation for an unrelated allergy', () => {
    const ev = verdictFor(
      'Ingredients: rolled oats, sugar, salt. May contain peanuts.',
      allergyProfile('sesame', 'Sesame allergy'),
    );
    expect(ev.verdict).toBe('safe');
  });
});
