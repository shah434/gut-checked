// ============================================
// allergen-statements.test.js — readAllergenStatement (watchlist.js): a
// label's allergen sentences read one at a time, a DECLARATION ("Contains:
// milk, soy" — it is in there) told apart from a PRECAUTION ("may contain",
// "made in a facility that handles…", "traces of…" — it might be).
//
// Written 2026-09-24 alongside the "may contain" warn-only setting
// (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md), which made the old conflation a
// safety bug: "Contains: soy" was read as a precaution, so a soy-allergic
// warn-only user got ✅.
// ============================================
import { describe, it, expect } from 'vitest';
import { readAllergenStatement } from '../src/watchlist.js';
import { retagAgainstWatchlist } from '../src/ingredient-tagging.js';
import { splitIngredientText, toTaggableEntries } from '../src/ingredient-split.js';
import { effectiveRestrictions } from '../src/profiles.js';
import { evaluateVerdict } from '../src/verdict-eval.js';

const tagsOf = (text) => (readAllergenStatement(text) || []).map((x) => x.tag);
const tagLabel = (text) => retagAgainstWatchlist(toTaggableEntries(splitIngredientText(text)))
  .filter((x) => x.tag).map((x) => x.tag);

describe('precautions in many wordings → the may-contain tag, never the allergen itself', () => {
  const cases = [
    ['May contain peanuts', 'cross_contamination:peanut'],
    ['May contain traces of peanuts', 'cross_contamination:peanut'],
    ['Manufactured on equipment shared with peanuts', 'cross_contamination:peanut'],
    ['Made on equipment that also processes peanuts', 'cross_contamination:peanut'],
    ['Packed in a facility that also handles peanuts', 'cross_contamination:peanut'],
    ['Processed in a facility that also processes peanuts', 'cross_contamination:peanut'],
    ['Produced on a line that also handles peanuts', 'cross_contamination:peanut'],
    ['Made in a facility that handles peanuts', 'cross_contamination:peanut'],
    ['Manufactured in a plant that also processes peanuts', 'cross_contamination:peanut'],
    ['Made in a factory that also handles groundnuts', 'cross_contamination:peanut'],
    ['This product may contain peanuts', 'cross_contamination:peanut'],
    ['May also contain peanuts', 'cross_contamination:peanut'],
    ['Not suitable for people with a peanut allergy', 'cross_contamination:peanut'],
    ['May contain traces of sesame seeds', 'cross_contamination:sesame'],
    ['Made on a line that also processes sesame', 'cross_contamination:sesame'],
    ['May contain milk products', 'cross_contamination:dairy'],
    ['Produced in a factory which handles milk', 'cross_contamination:dairy'],
    ['May contain traces of soya', 'cross_contamination:soy'],
    ['May contain traces of gluten', 'cross_contamination:wheat'],
    ['Processed on shared equipment with wheat', 'cross_contamination:wheat'],
    ['May contain almonds', 'cross_contamination:tree_nut'],
    ['May contain cashew', 'cross_contamination:tree_nut'],
    ['May contain traces of nuts', 'cross_contamination:nuts_unspecified'],
    ['May contain traces of crustaceans', 'cross_contamination:shellfish'],
    ['May contain traces of egg', 'cross_contamination:egg'],
  ];
  for (const [text, tag] of cases) {
    it(text, () => expect(tagsOf(text)).toEqual([tag]));
  }
});

describe('declarations → the real tag', () => {
  it('"Contains: milk, soy"', () => expect(tagsOf('Contains: milk, soy.')).toEqual(['milk_solids', 'soy']));
  it('"Allergen information: contains milk"', () => expect(tagsOf('Allergen information: contains milk')).toEqual(['milk_solids']));
  it('"Allergens: wheat, egg"', () => expect(tagsOf('Allergens: wheat, egg')).toEqual(['wheat', 'egg']));
  it('names a declared allergen by the word alone (the verdict says "Has soy")', () => {
    expect(readAllergenStatement('Contains: soy.')).toEqual([{ name: 'soy', tag: 'soy', kind: 'declaration' }]);
  });
});

describe('mixed paragraphs, sentence by sentence', () => {
  it('a declaration and a precaution in one paragraph', () => {
    expect(tagsOf('Contains wheat. Made in a facility that also processes peanuts and tree nuts.'))
      .toEqual(['wheat', 'cross_contamination:peanut', 'cross_contamination:tree_nut']);
  });
  it('an exclusion sentence names nothing (Amy\'s Kitchen)', () => {
    const t = tagsOf('This product is made in a facility that processes foods containing wheat, milk, soy, tree nuts, sesame. Amy\'s Kitchen does not use any peanuts, fish, shellfish or eggs.');
    expect(t).not.toContain('cross_contamination:peanut');
    expect(t).not.toContain('cross_contamination:egg');
    expect(t).toContain('cross_contamination:sesame');
  });
  it('"nut shell fragments" is not an allergen', () => {
    expect(tagsOf('May contain nut shell fragments.')).toEqual([]);
  });
});

describe('not a statement → null, the ordinary path runs', () => {
  for (const text of ['Milk chocolate (contains soy lecithin)', 'Sardines (packed in soybean oil)',
    'Contains 2% or less of salt', 'Palm Kernel Oil', 'Peanut Butter and Soy Sauce Blend', 'May contain mustard', '']) {
    it(JSON.stringify(text), () => expect(readAllergenStatement(text)).toBeNull());
  }
});

describe('through the real split + tagging path', () => {
  it('a bracketed "contains" stays an ingredient: milk AND soy, real tags', () => {
    expect(tagLabel('Ingredients: sugar, milk chocolate (contains soy lecithin), salt.').sort()).toEqual(['milk_solids', 'soy']);
  });
  it('the splitter cuts off every precaution opener', () => {
    for (const s of ['Made in a facility that handles peanuts', 'Processed on shared equipment with peanuts',
      'Packed in a facility that also handles peanuts', 'This product may contain peanuts', 'Traces of peanuts',
      'Manufactured on equipment shared with peanuts']) {
      expect(splitIngredientText(`Ingredients: sugar, salt. ${s}.`).advisory.length).toBe(1);
    }
  });
});

describe('the safety regression this was written for', () => {
  const label = 'Ingredients: sugar, cocoa butter, natural flavor. Contains: milk, soy.';
  const soyWarnOnly = { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian', 'soy'], rule_advisory_warn: { 'category:soy': '2026-09-24T00:00:00Z' } };
  it('"Contains: soy" is ❌ for a soy-allergic user even with warn-only set', () => {
    expect(evaluateVerdict(retagAgainstWatchlist(toTaggableEntries(splitIngredientText(label))), effectiveRestrictions(soyWarnOnly)).verdict)
      .toBe('not_safe');
  });
  it('while "made in a facility that handles soy" is only a warning for them', () => {
    const v = evaluateVerdict(
      retagAgainstWatchlist(toTaggableEntries(splitIngredientText('Ingredients: sugar, salt. Made in a facility that handles soy.'))),
      effectiveRestrictions(soyWarnOnly),
    );
    expect(v.verdict).toBe('safe');
    expect(v.allergens[0].warnOnly).toBe(true);
  });
});

// The second reader (contains-statement.js) now goes through the same
// sentence reader — these used to disagree with the tagger.
import { parseContainsStatement, tagsFromContainsField } from '../src/contains-statement.js';

describe('the Contains-statement parser agrees with the tagger', () => {
  it('"Contains no peanuts" names nothing, on every path', () => {
    expect(parseContainsStatement('Contains no peanuts.').allergens).toEqual([]);
    expect(tagsFromContainsField('Contains no peanuts.')).toEqual([]);
    expect(retagAgainstWatchlist([{ name: 'Contains no peanuts.' }]).map((x) => x.tag)).toEqual([null]);
  });
  it('"contains traces of" / "a facility that contains" are precautions, not declarations', () => {
    expect(parseContainsStatement('This product contains traces of peanuts.').allergens).toEqual([]);
    expect(tagsFromContainsField('This product contains traces of peanuts.').map((x) => x.tag)).toEqual(['cross_contamination:peanut']);
    expect(tagsFromContainsField('Produced in a facility that contains peanuts.').map((x) => x.tag)).toEqual(['cross_contamination:peanut']);
    expect(tagsFromContainsField('Contains traces of nuts.').map((x) => x.tag)).toEqual(['cross_contamination:nuts_unspecified']);
  });
  it('a field with BOTH keeps both — the precaution is no longer dropped', () => {
    expect(tagsFromContainsField('Contains: milk. May contain peanuts.').map((x) => x.tag))
      .toEqual(['milk_solids', 'cross_contamination:peanut']);
  });
  it('a real declaration is unchanged', () => {
    expect(parseContainsStatement('Contains: Milk, Soy, Wheat').allergens.map((a) => a.tag)).toEqual(['milk_solids', 'soy', 'wheat']);
  });
});

import { tagsFromTracesTags } from '../src/ingredient-tagging.js';

describe('OpenFoodFacts traces_tags → "may contain" tags', () => {
  it('maps each trace to its precaution tag, never the allergen itself', () => {
    expect(tagsFromTracesTags(['en:peanuts', 'en:milk', 'en:nuts', 'en:gluten', 'en:soybeans']).map((t) => t.tag)).toEqual([
      'cross_contamination:peanut', 'cross_contamination:dairy', 'cross_contamination:nuts_unspecified',
      'cross_contamination:wheat', 'cross_contamination:soy',
    ]);
  });
  it('names it the way a label would', () => {
    expect(tagsFromTracesTags(['en:peanuts'])[0].name).toBe('may contain peanuts');
  });
  it('drops traces with no precaution tag, and empty input', () => {
    expect(tagsFromTracesTags(['en:mustard', 'en:fish', 'en:celery'])).toEqual([]);
    expect(tagsFromTracesTags(null)).toEqual([]);
  });
});
