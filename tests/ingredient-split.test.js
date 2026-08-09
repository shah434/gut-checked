// ============================================
// ingredient-split.test.js — the splitter that replaces a Claude call on the
// OpenFoodFacts/USDA path.
//
// The fixtures marked LIVE are verbatim `ingredients_text` values pulled from
// the OpenFoodFacts API on 2026-08-09, not invented cases. Every hazard rule
// in ingredient-split.js traces to one of them.
// ============================================
import { describe, it, expect } from 'vitest';
import { splitIngredientText } from '../src/ingredient-split.js';

const names = (s) => splitIngredientText(s).ingredients.map((i) => i.name);

// LIVE — OpenFoodFacts 044000032029 (Oreo). Carries {} nesting inside (),
// two-level nesting, "and/or", and a trailing comma.
const OREO = 'unbleached enriched flour (wheat flour, niacin, reduced iron, thiamine mononitrate {vitamin b1}, riboflavin {vitamin b2}, folic acid), sugar, palm and/or canola oil, cocoa (processed with alkali), high fructose corn syrup, leavening (baking soda and/or calcium phosphate), salt, soy lecithin, chocolate, artificial flavor,';

// LIVE — OpenFoodFacts 3017620422003 (Nutella), English field. Carries a
// semicolon separator, a colon class-introducer, and a trailing claim.
const NUTELLA_EN = 'Sugar, palm oil, HAZELNUTS 13%, skimmed MILK powder 8.7%, low-fat cocoa 7.4%, emulsifiers: lecithin [SOYA]; vanillin. Gluten free';

// LIVE — same record, French field. Decimal commas AND a genuinely mismatched
// bracket pair: opened with [ and closed with ).
const NUTELLA_FR = 'Sucre, huile de palme, NOISETTES 13%, cacao maigre 7,4%, LAIT écrémé en poudre 6,6%, LACTOSERUM en poudre, émulsifiants: lécithines [SOJA), vanilline. Sans gluten.';

describe('splitIngredientText — nesting is preserved, never flattened', () => {
  it('keeps a nested group as ONE item so containment matching is unchanged', () => {
    const out = names(OREO);
    expect(out[0]).toBe('unbleached enriched flour (wheat flour, niacin, reduced iron, thiamine mononitrate {vitamin b1}, riboflavin {vitamin b2}, folic acid)');
  });

  it('splits the top level of the live Oreo record correctly', () => {
    expect(names(OREO)).toEqual([
      'unbleached enriched flour (wheat flour, niacin, reduced iron, thiamine mononitrate {vitamin b1}, riboflavin {vitamin b2}, folic acid)',
      'sugar',
      'palm and/or canola oil',
      'cocoa (processed with alkali)',
      'high fructose corn syrup',
      'leavening (baking soda and/or calcium phosphate)',
      'salt',
      'soy lecithin',
      'chocolate',
      'artificial flavor',
    ]);
  });

  it('drops the trailing empty item the live Oreo record produces', () => {
    expect(names(OREO)).not.toContain('');
    expect(names(OREO).at(-1)).toBe('artificial flavor');
  });
});

describe('splitIngredientText — commas that must NOT split', () => {
  // The rule that decides whether the 2026-08-08 emulsifier_471_472 change
  // works at all. Both fragments of a bad split match nothing.
  it('does not split "Mono-, Di- and Triglycerides"', () => {
    expect(names('Sugar, Mono-, Di- and Triglycerides, Salt'))
      .toEqual(['Sugar', 'Mono-, Di- and Triglycerides', 'Salt']);
  });

  it('does not split European decimal commas (LIVE Nutella FR)', () => {
    const out = names(NUTELLA_FR);
    expect(out).toContain('cacao maigre 7,4%');
    expect(out).toContain('LAIT écrémé en poudre 6,6%');
    expect(out).not.toContain('4%');
  });

  it('does not split chemical locants or thousands separators', () => {
    expect(names('Water, 1,2-Propanediol, Vitamin A 1,000 IU'))
      .toEqual(['Water', '1,2-Propanediol', 'Vitamin A 1,000 IU']);
  });

  it('does not split on "and" or "and/or" (LIVE Oreo)', () => {
    expect(names(OREO)).toContain('palm and/or canola oil');
  });

  it('does not split on a colon class-introducer (LIVE Nutella EN)', () => {
    expect(names(NUTELLA_EN)).toContain('emulsifiers: lecithin [SOYA]');
  });
});

describe('splitIngredientText — separators that DO split', () => {
  it('splits on semicolons (LIVE Nutella EN)', () => {
    const out = names(NUTELLA_EN);
    expect(out).toContain('emulsifiers: lecithin [SOYA]');
    expect(out).toContain('vanillin. Gluten free');
  });

  it('splits a plain comma list', () => {
    expect(names('Sugar, Wheat Flour, Palm Oil, Salt'))
      .toEqual(['Sugar', 'Wheat Flour', 'Palm Oil', 'Salt']);
  });
});

describe('splitIngredientText — malformed brackets', () => {
  it('recovers from the LIVE mismatched pair "[SOJA)" without losing the tail', () => {
    const out = names(NUTELLA_FR);
    expect(out).toContain('Sucre');
    expect(out).toContain('huile de palme');
    // The tail after the malformed pair must still be reachable, not swallowed.
    expect(out.some((n) => /vanilline/i.test(n))).toBe(true);
  });

  it('never returns a single blob when a bracket is left open', () => {
    const out = splitIngredientText('Cheese (cultured milk, salt, Sugar, Wheat');
    expect(out.warnings).toContain('unbalanced_brackets');
    expect(out.ingredients.length).toBeGreaterThan(1);
  });

  it('a stray closing bracket does not disable splitting for the rest', () => {
    expect(names('Sugar), Salt, Wheat')).toEqual(['Sugar)', 'Salt', 'Wheat']);
  });
});

describe('splitIngredientText — headers and advisory clauses', () => {
  it('strips a leading INGREDIENTS: label', () => {
    expect(names('INGREDIENTS: Sugar, Salt')).toEqual(['Sugar', 'Salt']);
  });

  it('strips the FDA "Contains 2% or less of:" header mid-list', () => {
    expect(names('Sugar, Salt, Contains 2% or less of: Yeast, Soy Lecithin'))
      .toEqual(['Sugar', 'Salt', 'Yeast', 'Soy Lecithin']);
  });

  it('separates a may-contain advisory instead of gluing it to the last item', () => {
    const out = splitIngredientText('Sugar, Salt. May contain traces of nuts');
    expect(out.ingredients.map((i) => i.name)).toEqual(['Sugar', 'Salt']);
    expect(out.advisory[0]).toMatch(/may contain traces of nuts/i);
  });

  it('separates a CONTAINS: allergen declaration', () => {
    const out = splitIngredientText('Flour, Sugar. CONTAINS: Wheat, Soy');
    expect(out.ingredients.map((i) => i.name)).toEqual(['Flour', 'Sugar']);
    expect(out.advisory[0]).toMatch(/wheat, soy/i);
  });

  // Footnote legends are KEPT (2026-08-09). Stripping them also removed
  // "*may contain milk", a real allergen statement in footnote form. Deciding
  // what is noise belongs to the tagger, which sees the watchlist; the
  // splitter's job is to lose nothing.
  it('keeps a trailing footnote legend rather than deciding it is noise', () => {
    expect(names('Sugar*, Cocoa** *organic **fair trade')).toContain('Sugar*');
    expect(names('Sugar, Salt. *may contain milk').join(' ')).toMatch(/may contain milk/i);
  });
});

describe('splitIngredientText — normalisation', () => {
  it('joins a hyphen broken across a line wrap', () => {
    expect(names('Sugar, mono-\nglycerides, Salt')).toEqual(['Sugar', 'monoglycerides', 'Salt']);
  });

  it('handles a full-width comma via NFKC', () => {
    expect(names('Sugar，Salt')).toEqual(['Sugar', 'Salt']);
  });

  it('strips soft hyphens and zero-width joiners that would break matching', () => {
    expect(names('Su­gar, Sa​lt')).toEqual(['Sugar', 'Salt']);
  });

  // No dedupe (2026-08-09). A repeated name can be a real second listing, and
  // silently dropping it is exactly the kind of quiet loss verifySplitPreservesTags
  // exists to catch. Duplicates are harmless: evaluateVerdict already dedupes
  // violations by ingredient.
  it('keeps a repeated name rather than silently dropping it', () => {
    expect(names('Sugar, Salt, sugar')).toEqual(['Sugar', 'Salt', 'sugar']);
  });
});

describe('splitIngredientText — usable is the safety contract', () => {
  // The single most important behaviour in this module. An unreadable label
  // must never reach the verdict engine as an empty ingredient list, because
  // evaluateVerdict only inspects ing.tag and would return a confident SAFE.
  it('marks empty input unusable, not clean', () => {
    for (const bad of ['', '   ', null, undefined]) {
      expect(splitIngredientText(bad).usable, `${JSON.stringify(bad)}`).toBe(false);
    }
  });

  it('marks a non-Latin ingredient panel unusable rather than returning zero items', () => {
    const out = splitIngredientText('चीनी, गेहूं का आटा, पाम तेल, नमक');
    expect(out.usable).toBe(false);
    expect(out.ingredients).toEqual([]);
    expect(out.warnings.join()).toMatch(/non_latin_script/);
  });

  it('still accepts Latin text carrying accents (LIVE Nutella FR)', () => {
    expect(splitIngredientText(NUTELLA_FR).usable).toBe(true);
  });

  it('marks punctuation-only input unusable', () => {
    expect(splitIngredientText(',,, ... ;;;').usable).toBe(false);
  });

  it('is usable for every live record', () => {
    for (const rec of [OREO, NUTELLA_EN, NUTELLA_FR]) {
      expect(splitIngredientText(rec).usable).toBe(true);
    }
  });
});

describe('splitIngredientText — sanity caps', () => {
  // A long BALANCED group is ordinary nested data and must survive intact.
  // The live Oreo flour group is 133 chars; an earlier draft capped at 120 and
  // shredded it into six fragments, which would have changed the tag set.
  it('leaves a long BALANCED group whole, warning but not re-splitting', () => {
    const blob = `Sugar (${Array.from({ length: 40 }, (_, i) => `sub ingredient ${i}`).join(', ')})`;
    const out = splitIngredientText(blob);
    expect(out.warnings.some((w) => w.startsWith('long_item'))).toBe(true);
    expect(out.ingredients).toHaveLength(1);
  });

  it('re-splits a long item ONLY when brackets are also broken', () => {
    const blob = `Sugar (${Array.from({ length: 40 }, (_, i) => `sub ingredient ${i}`).join(', ')}`;
    const out = splitIngredientText(blob);
    expect(out.warnings).toContain('unbalanced_brackets');
    expect(out.ingredients.length).toBeGreaterThan(1);
  });

  it('never emits an item longer than the cap', () => {
    for (const rec of [OREO, NUTELLA_EN, NUTELLA_FR]) {
      for (const { name } of splitIngredientText(rec).ingredients) {
        expect(name.length).toBeLessThanOrEqual(300);
      }
    }
  });

  // Pins the measurement the cap is derived from, so a future tightening of
  // MAX_ITEM_LEN fails here loudly instead of silently fragmenting real data.
  it('the live Oreo flour group is 133 chars and survives whole', () => {
    const flour = splitIngredientText(OREO).ingredients[0].name;
    expect(flour.length).toBe(133);
    expect(flour.endsWith('folic acid)')).toBe(true);
  });

  it('never emits an empty or whitespace-only item', () => {
    for (const rec of [OREO, NUTELLA_EN, NUTELLA_FR]) {
      for (const { name } of splitIngredientText(rec).ingredients) {
        expect(name.trim()).not.toBe('');
      }
    }
  });
});
