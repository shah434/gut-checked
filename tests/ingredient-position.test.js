// ============================================
// ingredient-position.test.js — INGREDIENT_ENGINE_SPEC.md build step 6.
// Pure-logic tests; nothing here touches the safety path.
// ============================================
import { describe, it, expect } from 'vitest';
import {
  bucketFor, positionIngredients, ingredientCounts, ingredientCountLine, POSITION_BUCKET,
} from '../src/ingredient-position.js';
import { splitIngredientText } from '../src/ingredient-split.js';
import { BENCHMARK_PRODUCTS } from './fixtures/benchmark-products.js';

describe('bucketFor — the one shared position-bucket definition (§2.4)', () => {
  it('1-3 is PRIMARY', () => {
    expect(bucketFor(1)).toBe('PRIMARY');
    expect(bucketFor(2)).toBe('PRIMARY');
    expect(bucketFor(3)).toBe('PRIMARY');
  });
  it('4-7 is SECONDARY', () => {
    expect(bucketFor(4)).toBe('SECONDARY');
    expect(bucketFor(7)).toBe('SECONDARY');
  });
  it('8+ is MINOR', () => {
    expect(bucketFor(8)).toBe('MINOR');
    expect(bucketFor(23)).toBe('MINOR');
  });
  it('POSITION_BUCKET exposes the same three names the spec uses', () => {
    expect(POSITION_BUCKET).toEqual({ PRIMARY: 'PRIMARY', SECONDARY: 'SECONDARY', MINOR: 'MINOR' });
  });
});

describe('positionIngredients — plain (no-bracket) items', () => {
  it('assigns sequential 1-based positions and the matching bucket', () => {
    const items = [{ name: 'Water' }, { name: 'Sugar' }, { name: 'Salt' }];
    const out = positionIngredients(items);
    expect(out.map((i) => i.position)).toEqual([1, 2, 3]);
    expect(out.map((i) => i.bucket)).toEqual(['PRIMARY', 'PRIMARY', 'PRIMARY']);
    expect(out.every((i) => i.subIngredients.length === 0)).toBe(true);
  });

  it('an item with no brackets has head === name', () => {
    const out = positionIngredients([{ name: 'Salt' }]);
    expect(out[0].head).toBe('Salt');
  });
});

describe('positionIngredients — the spec\'s own worked example (§2.3)', () => {
  // "Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy Lecithin)" —
  // the sugar inside must be position 1 (the CHIPS' position), not 2,
  // which is the whole reason this module exists.
  const items = [
    { name: 'Wheat Flour' },
    { name: 'Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy Lecithin)' },
    { name: 'Baking Soda' },
  ];
  const out = positionIngredients(items);

  it('the compound item itself gets its own top-level position', () => {
    expect(out[1].position).toBe(2);
    expect(out[1].bucket).toBe('PRIMARY');
    expect(out[1].head).toBe('Chocolate Chips');
  });

  it('every sub-ingredient inherits the PARENT position, not a sequential one of its own', () => {
    const sub = out[1].subIngredients;
    expect(sub.map((s) => s.name)).toEqual(['Sugar', 'Cocoa Mass', 'Cocoa Butter', 'Soy Lecithin']);
    expect(sub.every((s) => s.position === 2)).toBe(true);
    expect(sub.every((s) => s.bucket === 'PRIMARY')).toBe(true);
  });

  it('sibling items keep their own sequential position, unaffected by the compound one', () => {
    expect(out[0].position).toBe(1);
    expect(out[2].position).toBe(3);
    expect(out[0].subIngredients).toEqual([]);
    expect(out[2].subIngredients).toEqual([]);
  });
});

describe('positionIngredients — nesting edge cases', () => {
  it('a further-nested bracket inside a sub-item is left intact, not recursed into', () => {
    const out = positionIngredients([{ name: 'Chips (Sugar, Cocoa Butter (Fair Trade Certified), Salt)' }]);
    const sub = out[0].subIngredients;
    expect(sub.map((s) => s.name)).toEqual(['Sugar', 'Cocoa Butter (Fair Trade Certified)', 'Salt']);
  });

  it('multiple separate bracket groups on one item are combined', () => {
    const out = positionIngredients([{ name: 'Seasoning Blend (Salt, Pepper) (Contains Soy)' }]);
    expect(out[0].subIngredients.map((s) => s.name)).toEqual(['Salt', 'Pepper', 'Contains Soy']);
  });

  it('a decimal inside a bracket group does not get torn apart (reuses scanSplit\'s digit-comma-digit rule)', () => {
    const out = positionIngredients([{ name: 'Fortified Flour (Vitamin A 1,000 IU, Niacin)' }]);
    expect(out[0].subIngredients.map((s) => s.name)).toEqual(['Vitamin A 1,000 IU', 'Niacin']);
  });

  it('a hyphen-comma inside a bracket group does not get torn apart', () => {
    const out = positionIngredients([{ name: 'Emulsifier Blend (Mono-, Di- and Triglycerides)' }]);
    expect(out[0].subIngredients.map((s) => s.name)).toEqual(['Mono-, Di- and Triglycerides']);
  });

  it('an unbalanced/empty bracket produces no sub-ingredients rather than throwing', () => {
    expect(() => positionIngredients([{ name: 'Salt (' }])).not.toThrow();
    expect(() => positionIngredients([{ name: 'Salt ()' }])).not.toThrow();
  });

  it('handles an empty or missing items array', () => {
    expect(positionIngredients([])).toEqual([]);
    expect(positionIngredients(null)).toEqual([]);
  });
});

describe('positionIngredients — integrates with the real splitter output, unchanged', () => {
  it('runs on splitIngredientText\'s own `ingredients` field with no adaptation needed', () => {
    const { ingredients } = splitIngredientText(
      'Wheat Flour, Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy Lecithin), Baking Soda, Salt'
    );
    const out = positionIngredients(ingredients);
    expect(out).toHaveLength(4);
    expect(out[1].name).toBe('Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy Lecithin)');
    expect(out[1].subIngredients.map((s) => s.name)).toEqual(['Sugar', 'Cocoa Mass', 'Cocoa Butter', 'Soy Lecithin']);
  });

  it('does NOT change what splitIngredientText itself returns — the safety path is untouched', () => {
    const raw = 'Wheat Flour, Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy Lecithin), Baking Soda';
    const before = splitIngredientText(raw);
    positionIngredients(before.ingredients); // running the new module...
    const after = splitIngredientText(raw);  // ...must not change a re-run's output.
    expect(after).toEqual(before);
    // Specifically: the compound item is STILL one string, not decomposed —
    // this is the exact invariant ingredient-split.js's own header depends on.
    expect(before.ingredients).toHaveLength(3);
    expect(before.ingredients[1].name).toBe('Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy Lecithin)');
  });
});

describe('ingredientCounts / ingredientCountLine (§2.3)', () => {
  it('counts top-level and sub-ingredients separately', () => {
    const out = positionIngredients([
      { name: 'Wheat Flour' },
      { name: 'Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy Lecithin)' },
      { name: 'Baking Soda' },
    ]);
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

describe('positionIngredients — grounded against a real benchmark fixture', () => {
  it('britannia_good_day: catches palm oil AND maida hiding inside their compound listings, both PRIMARY', () => {
    // Real-world validation of exactly the case PRD-verdict-message.md's
    // footnote work already found live: "Edible Vegetable Oil (Palm Oil)"
    // — the label never says "palm" outside the bracket.
    const p = BENCHMARK_PRODUCTS.find((x) => x.id === 'britannia_good_day');
    const out = positionIngredients(p.ingredients.map((name) => ({ name })));

    const maida = out[0];
    expect(maida.head).toBe('Refined Wheat Flour');
    expect(maida.subIngredients.map((s) => s.name)).toEqual(['Maida']);
    expect(maida.bucket).toBe('PRIMARY');

    const oil = out.find((i) => i.head === 'Edible Vegetable Oil');
    expect(oil.subIngredients.map((s) => s.name)).toEqual(['Palm Oil']);
    expect(oil.bucket).toBe('PRIMARY'); // position 3 — this is the "seed/palm oil in top 3" signal a future pillar rule needs
  });

  it('every benchmark fixture positions without throwing, and top-level count matches the fixture\'s own ingredient list length', () => {
    for (const p of BENCHMARK_PRODUCTS) {
      const out = positionIngredients(p.ingredients.map((name) => ({ name })));
      expect(out).toHaveLength(p.ingredients.length);
      expect(out.every((i) => i.position >= 1 && ['PRIMARY', 'SECONDARY', 'MINOR'].includes(i.bucket))).toBe(true);
    }
  });
});
