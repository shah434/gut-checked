// ============================================
// e-numbers.test.js — INS/E-number coverage (2026-08-10) and the OFF
// structured-additives merge.
//
// Every mapping here was verified against OpenFoodFacts' own additive
// taxonomy before being written — not typed from memory. The one that
// mattered most: several halal-checking sites claim E441 is gelatin. It
// isn't. Wikipedia's E-number list and OFF's taxonomy independently agree
// the real code is E428. That correction is pinned below so it can't
// silently regress back to the popular wrong answer.
// ============================================
import { describe, it, expect } from 'vitest';
import { findTagByAlias, TAG_LIST, TIERS, CATEGORIES, VEG_STATUS } from '../src/watchlist.js';
import { tagsFromOffAdditives } from '../src/ingredient-tagging.js';
import { evaluateVerdict } from '../src/verdict-eval.js';
import { effectiveRestrictions } from '../src/profiles.js';

describe('E441 vs E428 — the halal-site trap', () => {
  it('E428 resolves to gelatin (verified against Wikipedia + OFF taxonomy)', () => {
    expect(findTagByAlias('e428')?.id).toBe('gelatin');
    expect(findTagByAlias('ins 428')?.id).toBe('gelatin');
  });

  it('E441 does NOT resolve to gelatin — it is a different substance entirely', () => {
    // If this ever starts passing, someone added the popular wrong mapping.
    expect(findTagByAlias('e441')).toBeNull();
  });
});

describe('E-number and INS-number matching — spot checks', () => {
  const cases = {
    // Vegetarian-ambiguity (POSSIBLY_ANIMAL) — the Indian-snack flavour-enhancer trio
    e627: 'ribonucleotides', 'disodium guanylate': 'ribonucleotides',
    e631: 'ribonucleotides', e635: 'ribonucleotides',
    'ins 627': 'ribonucleotides', 'ins 631': 'ribonucleotides',
    // Plain MSG — NOT ambiguous, footnote only
    e621: 'msg', msg: 'msg', 'ins 621': 'msg', monosodium_glutamate: null, // sanity: underscored form should NOT match
    // Sulfites — ALLERGY tier
    e220: 'sulfites', 'sulfur dioxide': 'sulfites', e223: 'sulfites', 'ins 220': 'sulfites',
    // Preservatives / antioxidants / sweeteners — footnote
    e211: 'sodium_benzoate', 'sodium benzoate': 'sodium_benzoate',
    e202: 'potassium_sorbate', e320: 'bha_bht', bha: 'bha_bht',
    e951: 'artificial_sweetener', aspartame: 'artificial_sweetener', sucralose: 'artificial_sweetener',
    // Caramel color — joins the existing dye group
    e150c: 'caramel_color', 'caramel color': 'caramel_color',
  };
  for (const [input, expected] of Object.entries(cases)) {
    it(`"${input}" -> ${expected ?? 'no match'}`, () => {
      expect(findTagByAlias(input)?.id ?? null).toBe(expected);
    });
  }

  it('"soybean oil" still resolves to the soy ALLERGEN, unaffected by any new tag', () => {
    // Regression guard: nothing added today should touch the existing
    // containment-matching guarantee for the highest-stakes tier.
    expect(findTagByAlias('soybean oil')?.id).toBe('soy');
  });
});

describe('the ribonucleotide trio produces ❓, not a silent ✅', () => {
  it('is POSSIBLY_ANIMAL under vegetarian/vegan, same shape as emulsifier_471_472', () => {
    const t = TAG_LIST.find((x) => x.id === 'ribonucleotides');
    expect(t.vegStatus).toBe(VEG_STATUS.POSSIBLY_ANIMAL);
    expect(t.category).toEqual(expect.arrayContaining(['vegetarian', 'vegan']));
  });

  it('renders uncertain in disclosure mode for an unspecified-source label', () => {
    const out = evaluateVerdict(
      [{ name: 'disodium guanylate', tag: 'ribonucleotides', confidence: 1, source: 'dictionary' }],
      null
    );
    expect(out.vegCall.verdict).toBe('uncertain');
  });

  it('plain MSG (e621) carries NO such ambiguity — footnote only, no veg call effect', () => {
    const out = evaluateVerdict(
      [{ name: 'monosodium glutamate', tag: 'msg', confidence: 1, source: 'dictionary' }],
      null
    );
    expect(out.vegCall.verdict).toBe('safe');
    expect(out.footnotes.map((f) => f.tag)).toContain('msg');
  });
});

describe('sulfites — real ALLERGY tier, correctly scoped', () => {
  it('is tier ALLERGY with a real CATEGORIES entry (not orphaned)', () => {
    const t = TAG_LIST.find((x) => x.id === 'sulfites');
    expect(t.tier).toBe(TIERS.ALLERGY);
    expect(CATEGORIES.sulfites).toBeDefined();
    expect(CATEGORIES.sulfites.discriminators).toContain('sulfites');
  });

  it('is a hard ❌ for a user who has confirmed the category', () => {
    const profile = effectiveRestrictions({
      base_diet: 'vegetarian', confirmed_profiles: ['sulfites'], restricted_ingredients: [], ingredient_overrides: {},
    });
    const out = evaluateVerdict(
      [{ name: 'sodium metabisulfite', tag: 'sulfites', confidence: 1, source: 'dictionary' }],
      profile
    );
    expect(out.verdict).toBe('not_safe');
  });

  it('resolves via the personal-rule path too — a bare tag flag, no category pick needed', () => {
    const profile = effectiveRestrictions({
      base_diet: 'vegetarian', confirmed_profiles: [], restricted_ingredients: ['sulfites'], ingredient_overrides: {},
    });
    const out = evaluateVerdict(
      [{ name: 'sulfur dioxide', tag: 'sulfites', confidence: 1, source: 'dictionary' }],
      profile
    );
    expect(out.verdict).toBe('not_safe');
  });

  it('carries no vegetarian bearing — plant, not animal', () => {
    const t = TAG_LIST.find((x) => x.id === 'sulfites');
    expect(t.vegStatus).toBe(VEG_STATUS.PLANT);
    expect(t.category).not.toContain('vegetarian');
  });
});

describe('watchlist consistency invariants hold for every new tag', () => {
  it('every FOOTNOTE-tier addition keeps category: []', () => {
    const newFootnoteIds = ['caramel_color', 'sodium_benzoate', 'potassium_sorbate', 'calcium_propionate', 'bha_bht', 'artificial_sweetener', 'msg'];
    for (const id of newFootnoteIds) {
      const t = TAG_LIST.find((x) => x.id === id);
      expect(t, id).toBeDefined();
      expect(t.tier, id).toBe(TIERS.FOOTNOTE);
      expect(t.category, id).toEqual([]);
    }
  });

  it('no tag is orphaned — every category any tag lists resolves to a real CATEGORIES entry', () => {
    for (const t of TAG_LIST) {
      for (const catId of t.category) {
        expect(CATEGORIES[catId], `tag "${t.id}" references unknown category "${catId}"`).toBeDefined();
      }
    }
  });
});

describe('tagsFromOffAdditives — the structured OFF merge', () => {
  it('resolves the live Oreo additives_tags payload', () => {
    // Real OFF record, 2026-08-10: additives_tags contains both e322 AND its
    // sub-variant e322i. Only the parent needs to resolve.
    const out = tagsFromOffAdditives(['en:e322', 'en:e322i', 'en:e341', 'en:e500', 'en:e500ii']);
    expect(out).toEqual([{ name: 'E322', tag: 'soy', confidence: 1, source: 'dictionary' }]);
  });

  it('catches an additive that ingredient TEXT would miss — the whole point', () => {
    const out = tagsFromOffAdditives(['en:e220']);
    expect(out).toEqual([{ name: 'E220', tag: 'sulfites', confidence: 1, source: 'dictionary' }]);
  });

  it('does NOT strip the e150a/b/c/d suffix — they are different substances, not sub-variants', () => {
    const out = tagsFromOffAdditives(['en:e150d']);
    expect(out).toEqual([{ name: 'E150D', tag: 'caramel_color', confidence: 1, source: 'dictionary' }]);
  });

  it('dedupes when two codes resolve to the same tag', () => {
    const out = tagsFromOffAdditives(['en:e210', 'en:e211', 'en:e212']);
    expect(out).toHaveLength(1);
    expect(out[0].tag).toBe('sodium_benzoate');
  });

  it('invents nothing for an unrecognised code', () => {
    expect(tagsFromOffAdditives(['en:e341', 'en:e500'])).toEqual([]);
  });

  it('is empty and safe on null, empty, and garbage input', () => {
    expect(tagsFromOffAdditives(null)).toEqual([]);
    expect(tagsFromOffAdditives([])).toEqual([]);
    expect(tagsFromOffAdditives(['', 'en:', 'en:zzz999'])).toEqual([]);
  });
});
