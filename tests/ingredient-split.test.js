// ============================================
// ingredient-split.test.js — the splitter that replaces a Claude call on the
// OpenFoodFacts/USDA path.
//
// The fixtures marked LIVE are verbatim `ingredients_text` values pulled from
// the OpenFoodFacts API on 2026-08-09, not invented cases. Every hazard rule
// in ingredient-split.js traces to one of them.
// ============================================
import { describe, it, expect } from 'vitest';
import { splitIngredientText, toTaggableEntries, bucketFor, ingredientCounts, ingredientCountLine, POSITION_BUCKET } from '../src/ingredient-split.js';
import { BENCHMARK_PRODUCTS } from './fixtures/benchmark-products.js';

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

// ============================================
// Position + compound parsing (INGREDIENT_ENGINE_SPEC.md build step 6),
// merged into this file 2026-08-15 from a separate ingredient-position.js
// module — position lives on splitIngredientText's own output now, not a
// second function callers have to remember to run alongside this one.
// Nothing reads these fields yet; they're for the panel only.
// ============================================
describe('bucketFor — the one shared position-bucket definition (§2.4)', () => {
  it('1-3 is PRIMARY, 4-7 is SECONDARY, 8+ is MINOR', () => {
    expect(bucketFor(1)).toBe('PRIMARY');
    expect(bucketFor(3)).toBe('PRIMARY');
    expect(bucketFor(4)).toBe('SECONDARY');
    expect(bucketFor(7)).toBe('SECONDARY');
    expect(bucketFor(8)).toBe('MINOR');
    expect(bucketFor(23)).toBe('MINOR');
  });

  // Dropped in the ingredient-position.js merge, restored — a renamed value
  // here would still make bucketFor's own tests pass (they check strings
  // returned FROM bucketFor, not the constant's own shape), so this is the
  // only thing that would catch a typo'd or renamed bucket name.
  it('POSITION_BUCKET exposes exactly the three names the spec uses', () => {
    expect(POSITION_BUCKET).toEqual({ PRIMARY: 'PRIMARY', SECONDARY: 'SECONDARY', MINOR: 'MINOR' });
  });
});

describe('splitIngredientText — position on plain (no-bracket) items', () => {
  it('assigns sequential 1-based positions and the matching bucket', () => {
    const out = splitIngredientText('Water, Sugar, Salt').ingredients;
    expect(out.map((i) => i.position)).toEqual([1, 2, 3]);
    expect(out.map((i) => i.bucket)).toEqual(['PRIMARY', 'PRIMARY', 'PRIMARY']);
    expect(out.every((i) => i.subIngredients.length === 0)).toBe(true);
  });

  it('an item with no brackets has head === name', () => {
    expect(splitIngredientText('Salt').ingredients[0].head).toBe('Salt');
  });

  it('position is based on FINAL item order, after junk/empty pieces are already dropped', () => {
    // A stray trailing comma or empty piece must not shift real items'
    // positions — position 1 is whatever the first REAL ingredient is.
    const out = splitIngredientText('Salt,, Sugar,').ingredients;
    expect(out.map((i) => i.name)).toEqual(['Salt', 'Sugar']);
    expect(out.map((i) => i.position)).toEqual([1, 2]);
  });
});

describe('splitIngredientText — the spec\'s own worked example (§2.3)', () => {
  // "Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy Lecithin)" — the
  // sugar inside must be position 2 (the CHIPS' own position), never a
  // sequential position of its own. This is the whole reason the field
  // exists, and the reason it must never turn a compound item into several
  // top-level ones (the safety-path invariant the file header states).
  const RAW = 'Wheat Flour, Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy Lecithin), Baking Soda';
  const out = splitIngredientText(RAW).ingredients;

  it('the compound item is STILL one array entry, with its own top-level position', () => {
    expect(out).toHaveLength(3);
    expect(out[1].name).toBe('Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy Lecithin)');
    expect(out[1].position).toBe(2);
    expect(out[1].bucket).toBe('PRIMARY');
    expect(out[1].head).toBe('Chocolate Chips');
  });

  it('every sub-ingredient inherits the PARENT position, not a sequential one of its own', () => {
    const sub = out[1].subIngredients;
    expect(sub.map((s) => s.name)).toEqual(['Sugar', 'Cocoa Mass', 'Cocoa Butter', 'Soy Lecithin']);
    expect(sub.every((s) => s.position === 2 && s.bucket === 'PRIMARY')).toBe(true);
  });

  it('sibling items keep their own sequential position, unaffected by the compound one', () => {
    expect(out[0].position).toBe(1);
    expect(out[2].position).toBe(3);
    expect(out[0].subIngredients).toEqual([]);
  });
});

describe('splitIngredientText — compound-parsing nesting edge cases', () => {
  it('a further-nested bracket inside a sub-item is left intact, not recursed into', () => {
    const sub = splitIngredientText('Chips (Sugar, Cocoa Butter (Fair Trade Certified), Salt)').ingredients[0].subIngredients;
    expect(sub.map((s) => s.name)).toEqual(['Sugar', 'Cocoa Butter (Fair Trade Certified)', 'Salt']);
  });

  it('multiple separate bracket groups on one item are combined', () => {
    const sub = splitIngredientText('Seasoning Blend (Salt, Pepper) (Contains Soy)').ingredients[0].subIngredients;
    expect(sub.map((s) => s.name)).toEqual(['Salt', 'Pepper', 'Contains Soy']);
  });

  it('a decimal inside a bracket group does not get torn apart (same rule as top-level)', () => {
    const sub = splitIngredientText('Fortified Flour (Vitamin A 1,000 IU, Niacin)').ingredients[0].subIngredients;
    expect(sub.map((s) => s.name)).toEqual(['Vitamin A 1,000 IU', 'Niacin']);
  });

  it('a hyphen-comma inside a bracket group does not get torn apart (same rule as top-level)', () => {
    const sub = splitIngredientText('Emulsifier Blend (Mono-, Di- and Triglycerides)').ingredients[0].subIngredients;
    expect(sub.map((s) => s.name)).toEqual(['Mono-, Di- and Triglycerides']);
  });

  // Dropped in the ingredient-position.js merge, restored on the real API
  // (a raw string, not a direct call to the old internal function). An
  // unbalanced bracket is real, live data — this file's own OFF-sourced
  // fixtures already prove that — and the position/bracket-extraction work
  // must degrade gracefully on it, same as the top-level splitter already
  // does (see 'never returns a single blob when a bracket is left open'
  // above).
  it('an item with an unbalanced/empty bracket in its own name does not throw', () => {
    expect(() => splitIngredientText('Salt (')).not.toThrow();
    expect(() => splitIngredientText('Salt ()')).not.toThrow();
    const out = splitIngredientText('Salt (').ingredients;
    expect(out.length).toBeGreaterThan(0);
  });
});

describe('splitIngredientText — grounded against a real benchmark fixture', () => {
  it('britannia_good_day: catches palm oil AND maida hiding inside their compound listings, both PRIMARY', () => {
    // Real-world validation of exactly the case PRD-verdict-message.md's
    // own footnote work found live: "Edible Vegetable Oil (Palm Oil)" — the
    // label never says "palm" outside the bracket.
    const p = BENCHMARK_PRODUCTS.find((x) => x.id === 'britannia_good_day');
    const out = splitIngredientText(p.ingredients.join(', ')).ingredients;

    const maida = out.find((i) => i.head === 'Refined Wheat Flour');
    expect(maida.subIngredients.map((s) => s.name)).toEqual(['Maida']);
    expect(maida.bucket).toBe('PRIMARY');

    const oil = out.find((i) => i.head === 'Edible Vegetable Oil');
    expect(oil.subIngredients.map((s) => s.name)).toEqual(['Palm Oil']);
    expect(oil.bucket).toBe('PRIMARY'); // position 3 — the "seed/palm oil in top 3" signal a future pillar rule needs
  });

  it('every benchmark fixture positions without throwing, and top-level count matches the fixture\'s own ingredient list length', () => {
    for (const p of BENCHMARK_PRODUCTS) {
      const out = splitIngredientText(p.ingredients.join(', ')).ingredients;
      expect(out).toHaveLength(p.ingredients.length);
      expect(out.every((i) => i.position >= 1 && ['PRIMARY', 'SECONDARY', 'MINOR'].includes(i.bucket))).toBe(true);
    }
  });
});

describe('ingredientCounts / ingredientCountLine (§2.3)', () => {
  it('counts top-level and sub-ingredients separately', () => {
    const out = splitIngredientText(
      'Wheat Flour, Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy Lecithin), Baking Soda'
    ).ingredients;
    expect(ingredientCounts(out)).toEqual({ topLevel: 3, subIngredients: 4 });
  });

  it('no sub-ingredients: plain count, no "plus" clause', () => {
    expect(ingredientCountLine({ topLevel: 12, subIngredients: 0 })).toBe('12 ingredients');
  });

  it('1-4 sub-ingredients: "a few", never a precise small number', () => {
    expect(ingredientCountLine({ topLevel: 23, subIngredients: 4 })).toBe('23 ingredients, plus a few inside them');
  });

  it('5+ sub-ingredients: rounded DOWN to the nearest 5, matching the spec\'s own worked example', () => {
    expect(ingredientCountLine({ topLevel: 23, subIngredients: 12 })).toBe('23 ingredients, plus 10+ inside them');
    expect(ingredientCountLine({ topLevel: 23, subIngredients: 10 })).toBe('23 ingredients, plus 10+ inside them');
    expect(ingredientCountLine({ topLevel: 23, subIngredients: 9 })).toBe('23 ingredients, plus 5+ inside them');
  });
});

// B24 (2026-09-17) — toTaggableEntries dropped subIngredients, so every caller
// that assembles entries through it (pasted text, the labeled-list branch)
// handed the tagger the whole bracketed string and none of its parts. The
// breakdown was computed correctly and discarded one step before its only
// consumer. Reintroduce the bug (drop the field from the map) and this fails.
describe('toTaggableEntries carries the bracket breakdown (B24)', () => {
  it('passes subIngredients through to the tagger', () => {
    const split = splitIngredientText(
      'Ingredients: Water, Salt, Vegetable Extracts (spinach, beet, shiitake mushroom), Sugar'
    );
    const entries = toTaggableEntries(split);
    const compound = entries.find((e) => e.name.startsWith('Vegetable Extracts'));
    expect(compound.subIngredients.map((s) => s.name))
      .toEqual(['spinach', 'beet', 'shiitake mushroom']);
  });

  it('gives a plain item an empty list rather than undefined', () => {
    const entries = toTaggableEntries(splitIngredientText('Ingredients: Water, Salt'));
    expect(entries.every((e) => Array.isArray(e.subIngredients))).toBe(true);
  });
});
