// ============================================
// panel-facts.test.js — INGREDIENT_ENGINE_SPEC.md build step 9.
// ============================================
import { describe, it, expect } from 'vitest';
import { computePanelFacts, SECTION, SEVERITY } from '../src/panel-facts.js';

function ing(name, tag, extra = {}) {
  return { name, tag, ...extra };
}

describe('computePanelFacts — never touches safety', () => {
  it('returns only facts/counts/sources — no verdict field anywhere in the shape', () => {
    const out = computePanelFacts({ ingredients: [ing('Honey', 'honey')], nutriments: {} });
    expect(Object.keys(out).sort()).toEqual(['counts', 'facts', 'sources']);
    for (const f of out.facts) {
      expect(f).not.toHaveProperty('verdict');
      expect(f).not.toHaveProperty('score');
    }
  });

  // 2026-08-22 sweep — the same live bug found in verdict-eval.js
  // (a Brave-web-sourced scan pairing the name "Powdered sugar" with a
  // guessed `potato` tag) had a sibling here: withAttribute() drove panel
  // bullets ("this is a whole food", "N additives") off `i.tag` alone, with
  // no check on `i.source`/`i.confidence` — so an unconfirmed model guess
  // could state a panel fact just as easily as it stated a false Tradition
  // line.
  it('a low-confidence MODEL-tagged ingredient does not drive a panel fact', () => {
    const guess = ing('Powdered sugar', 'maltodextrin', { source: 'model', confidence: 0.5 });
    const out = computePanelFacts({ ingredients: [guess], nutriments: {} });
    expect(out.facts.find((f) => f.ruleId === 'BLOODSUGAR-REFINED-STARCH')).toBeUndefined();
  });

  it('a CONFIDENT model tag still drives the fact — the gate is about certainty, not source', () => {
    const confident = ing('maltodextrin', 'maltodextrin', { source: 'model', confidence: 0.9 });
    const out = computePanelFacts({ ingredients: [confident], nutriments: {} });
    expect(out.facts.find((f) => f.ruleId === 'BLOODSUGAR-REFINED-STARCH')).toBeTruthy();
  });

  it('a genuine dictionary hit is untouched by the gate', () => {
    const out = computePanelFacts({ ingredients: [ing('maltodextrin', 'maltodextrin')], nutriments: {} });
    expect(out.facts.find((f) => f.ruleId === 'BLOODSUGAR-REFINED-STARCH')).toBeTruthy();
  });

  it('the additive count excludes a low-confidence model guess too', () => {
    const guess = ing('Powdered sugar', 'dye_red_40', { source: 'model', confidence: 0.4 });
    const out = computePanelFacts({ ingredients: [guess], nutriments: {} });
    expect(out.counts.additives).toBe(0);
  });

  it('empty input never throws', () => {
    expect(() => computePanelFacts({})).not.toThrow();
    expect(() => computePanelFacts()).not.toThrow();
    expect(computePanelFacts({}).facts.length).toBeGreaterThanOrEqual(0);
  });
});

describe('trans fat — any amount, rank 1', () => {
  it('fires RED on any trans_fat-tagged ingredient, no threshold', () => {
    const out = computePanelFacts({ ingredients: [ing('Vanaspati', 'vanaspati')], nutriments: {} });
    const f = out.facts.find((x) => x.ruleId === 'FAT-TRANS');
    expect(f.severity).toBe(SEVERITY.RED);
    expect(f.section).toBe(SECTION.FAT);
    expect(f.rank).toBe(1);
  });

  it('trans fat always ranks first, ahead of every other fact', () => {
    const out = computePanelFacts({
      ingredients: [ing('Vanaspati', 'vanaspati'), ing('Kala Namak', 'kala_namak')],
      nutriments: { sugars: 60, fiber: 0 },
    });
    expect(out.facts[0].ruleId).toBe('FAT-TRANS');
  });
});

describe('seed oil position', () => {
  it('names it plainly with no position data (optional field, absent today on the live path)', () => {
    const out = computePanelFacts({ ingredients: [ing('Sunflower Oil', 'seed_oil_sunflower')], nutriments: {} });
    const f = out.facts.find((x) => x.ruleId === 'FAT-SEED-OIL');
    expect(f.severity).toBe(SEVERITY.GREEN);
    expect(f.evidence.position).toBeUndefined();
  });

  it('escalates when position data says PRIMARY (top 3)', () => {
    const out = computePanelFacts({
      ingredients: [ing('Edible Vegetable Oil (Palm Oil)', 'seed_oil_sunflower', { position: 1, bucket: 'PRIMARY' })],
      nutriments: {},
    });
    const f = out.facts.find((x) => x.ruleId === 'FAT-SEED-OIL');
    expect(f.severity).toBe(SEVERITY.MAYBE);
    expect(f.text).toMatch(/top 3/);
    expect(f.evidence.position).toBe(1);
  });
});

describe('palm oil (build step 10 finding — no stable_fat, no seed_oil, needed its own attribute)', () => {
  it('MAYBE, not GREEN, when not positioned — its satfat content is established, not contested', () => {
    const out = computePanelFacts({ ingredients: [ing('Palm Oil', 'palm_oil')], nutriments: {} });
    const f = out.facts.find((x) => x.ruleId === 'FAT-PALM-OIL');
    expect(f.severity).toBe(SEVERITY.MAYBE);
    expect(f.text).toMatch(/high in the hard kind of fat/);
  });

  it('RED with the spec\'s own worked wording when positioned PRIMARY', () => {
    const out = computePanelFacts({
      ingredients: [ing('Edible Vegetable Oil (Palm Oil)', 'palm_oil', { position: 1, bucket: 'PRIMARY' })],
      nutriments: {},
    });
    const f = out.facts.find((x) => x.ruleId === 'FAT-PALM-OIL');
    expect(f.severity).toBe(SEVERITY.RED);
    expect(f.text).toBe('Edible Vegetable Oil (Palm Oil) in the top 3 — high in the hard kind of fat.');
  });
});

describe('ghee/stable fat — 3b suppression', () => {
  it('when satfat is high, names the stable-fat ingredient IN the red line, no separate green', () => {
    const out = computePanelFacts({
      ingredients: [ing('Ghee', 'ghee_butter_cream')],
      nutriments: { satfat: 40 },
    });
    const red = out.facts.find((x) => x.ruleId === 'FAT-SATFAT');
    const green = out.facts.find((x) => x.ruleId === 'FAT-STABLE');
    expect(red.severity).toBe(SEVERITY.RED);
    expect(red.text).toMatch(/ghee/i);
    expect(green).toBeUndefined();
  });

  it('when satfat is not high, the same ingredient gets its own green fact', () => {
    const out = computePanelFacts({
      ingredients: [ing('Ghee', 'ghee_butter_cream')],
      nutriments: { satfat: 2 },
    });
    const green = out.facts.find((x) => x.ruleId === 'FAT-STABLE');
    expect(green.severity).toBe(SEVERITY.GREEN);
  });
});

describe('sugar section', () => {
  it('high sugar + low fibre is the combo fact (rank 2), not two separate ones', () => {
    const out = computePanelFacts({ ingredients: [], nutriments: { sugars: 60, fiber: 1 } });
    const f = out.facts.find((x) => x.ruleId === 'SUGAR-NO-FIBRE');
    expect(f.severity).toBe(SEVERITY.RED);
    expect(f.rank).toBe(2);
    expect(out.facts.find((x) => x.ruleId === 'SUGAR-HIGH')).toBeUndefined();
  });

  it('high sugar + real fibre is MAYBE, not RED — the date-bar case', () => {
    const out = computePanelFacts({ ingredients: [], nutriments: { sugars: 60, fiber: 8 } });
    const f = out.facts.find((x) => x.ruleId === 'SUGAR-WITH-FIBRE');
    expect(f.severity).toBe(SEVERITY.MAYBE);
  });

  it('names added sugar (jaggery) even with no nutrition panel at all', () => {
    const out = computePanelFacts({ ingredients: [ing('Jaggery', 'traditional_sugar')], nutriments: {} });
    const f = out.facts.find((x) => x.ruleId === 'SUGAR-NAMED');
    expect(f.text).toMatch(/jaggery/i);
    expect(f.text).toMatch(/still sugar/i);
  });

  it('not-high sugar names the sweetener as "still sugar" rather than staying silent', () => {
    const out = computePanelFacts({ ingredients: [ing('Jaggery', 'traditional_sugar')], nutriments: { sugars: 10 } });
    const f = out.facts.find((x) => x.ruleId === 'SUGAR-OK');
    expect(f.text).toMatch(/jaggery/i);
  });
});

describe('blood sugar section', () => {
  it('refined starch at PRIMARY position is RED with the fibre-stripped framing', () => {
    const out = computePanelFacts({
      ingredients: [ing('Maida', 'wheat', { position: 1, bucket: 'PRIMARY' })],
      nutriments: {},
    });
    const f = out.facts.find((x) => x.ruleId === 'BLOODSUGAR-REFINED-STARCH');
    expect(f.severity).toBe(SEVERITY.RED);
    expect(f.text).toMatch(/fibre stripped out/);
  });

  it('refined starch with no position data is a plain MAYBE naming, not a RED claim', () => {
    const out = computePanelFacts({ ingredients: [ing('Maida', 'wheat')], nutriments: {} });
    const f = out.facts.find((x) => x.ruleId === 'BLOODSUGAR-REFINED-STARCH');
    expect(f.severity).toBe(SEVERITY.MAYBE);
  });

  it('whole grains get a GREEN fact', () => {
    const out = computePanelFacts({ ingredients: [ing('Oats', 'whole_grains_misc')], nutriments: {} });
    const f = out.facts.find((x) => x.ruleId === 'BLOODSUGAR-WHOLE-GRAIN');
    expect(f.severity).toBe(SEVERITY.GREEN);
  });
});

describe('salt — Priority 3, its own explain-more section', () => {
  it('an ingredient-based sodium trigger fires with no nutrition panel at all', () => {
    const out = computePanelFacts({ ingredients: [ing('Chaat Masala', 'chaat_masala')], nutriments: {} });
    const f = out.facts.find((x) => x.ruleId === 'SALT-TRIGGER');
    expect(f.severity).toBe(SEVERITY.RED);
    expect(f.section).toBe(SECTION.SALT);
    // No per-100g number attached — condiments are eaten by the gram.
    expect(f.evidence.value).toBeUndefined();
  });

  it('falls back to the per-100g nutrition threshold when no trigger ingredient is present, reusing the app\'s existing salt-day wording', () => {
    const out = computePanelFacts({ ingredients: [], nutriments: { sodium: 1.2 } });
    const f = out.facts.find((x) => x.ruleId === 'SALT-HIGH');
    expect(f.severity).toBe(SEVERITY.RED);
    expect(f.section).toBe(SECTION.SALT);
    expect(f.text).toMatch(/salt/i);
  });

  it('a sodium-trigger ingredient takes priority over the nutrition threshold, not both', () => {
    const out = computePanelFacts({
      ingredients: [ing('Chaat Masala', 'chaat_masala')],
      nutriments: { sodium: 1.2 },
    });
    expect(out.facts.filter((f) => f.section === SECTION.SALT && f.rank === 4)).toHaveLength(1);
  });
});

describe('additives — name only, never characterise', () => {
  // "no judgement words" originally banned the literal substring "bad"
  // outright — written before the ELI5 pass (2026-08-21,
  // SPEC_EXPLAIN_MORE_ELI5.md §6) chose "stops it going bad" as the
  // preservative gloss. That phrase describes what a preservative DOES
  // (prevents spoilage) — a functional description, not a judgement on the
  // additive itself — so the banned-word list is narrowed to the actual
  // judgement/safety-verdict words this test exists to catch (an additive
  // characterised as inherently harmful/unsafe/synthetic-and-therefore-
  // suspect), not a substring collision with an approved functional gloss.
  it('names a preservative plainly, no judgement words', () => {
    const out = computePanelFacts({ ingredients: [ing('TBHQ', 'tbhq')], nutriments: {} });
    const f = out.facts.find((x) => x.ruleId === 'PROCESSING-PRESERVATIVE');
    expect(f.text).toBe('Contains TBHQ — stops it going bad.');
    expect(f.text.toLowerCase()).not.toMatch(/lab-made|harmful|unsafe/);
  });

  it('bridges the older footnoteGroup mechanism for dyes (color group), not just the newer attributes field', () => {
    const out = computePanelFacts({ ingredients: [ing('Red 40', 'dye_red_40')], nutriments: {} });
    const f = out.facts.find((x) => x.ruleId === 'PROCESSING-DYE');
    expect(f).toBeDefined();
    expect(f.text).toMatch(/Red 40/);
  });

  it('bridges footnoteGroup for seed oils too — seed_oil facts fire off the OLDER mechanism, not a new attribute nobody set', () => {
    const out = computePanelFacts({ ingredients: [ing('Canola Oil', 'seed_oil_canola')], nutriments: {} });
    expect(out.facts.find((x) => x.ruleId === 'FAT-SEED-OIL')).toBeDefined();
  });

  // antioxidant (2026-08-16 follow-up) — bridged as its OWN attribute, kept
  // separate from 'preservative' even though BHA/BHT is often used to
  // preserve freshness: the watchlist data itself keeps these as two
  // distinct footnoteGroups, and this file follows that distinction rather
  // than collapsing it.
  it('bridges footnoteGroup for antioxidants — names it plainly, never as "a preservative"', () => {
    const out = computePanelFacts({ ingredients: [ing('BHA', 'bha_bht')], nutriments: {} });
    const f = out.facts.find((x) => x.ruleId === 'PROCESSING-ANTIOXIDANT');
    expect(f).toBeDefined();
    expect(f.text).toBe('Contains BHA — keeps it fresh.');
    expect(out.facts.find((x) => x.ruleId === 'PROCESSING-PRESERVATIVE')).toBeUndefined();
  });
});

// PROCESSING-FERMENTED REMOVED (2026-08-17) — never belonged in this section
// (see panel-facts.js's own comment on the decision): every other PROCESSING
// fact is a synthetic additive; fermentation is just how cheese/yogurt are
// made, and it fired on a huge share of real products, reading as noise next
// to "No additives." A brief name-cleanup fix landed for this fact earlier
// the same day (shortNotableName) before the decision to drop it entirely —
// this test locks in the removal so it isn't silently reintroduced.
describe('fermented ingredients are not flagged under PROCESSING', () => {
  it('kefir/cheese/kimchi never produce a PROCESSING-FERMENTED fact', () => {
    const out = computePanelFacts({
      ingredients: [
        ing('Medium White Cheddar Cheese (Cultured Milk, Salt, Enzymes)', 'milk_solids'),
        ing('Kefir', 'milk_solids'),
        ing('Kimchi', 'kimchi'),
      ],
      nutriments: {},
    });
    expect(out.facts.find((f) => f.ruleId === 'PROCESSING-FERMENTED')).toBeUndefined();
  });

  it('a fermented ingredient still does not count toward the additive count', () => {
    const out = computePanelFacts({ ingredients: [ing('Kefir', 'milk_solids')], nutriments: {} });
    expect(out.counts.additives).toBe(0);
  });
});

describe('additive + ingredient count', () => {
  it('always reports a count, even at zero', () => {
    const out = computePanelFacts({ ingredients: [ing('Salt', null)], nutriments: {} });
    expect(out.counts.ingredients).toBe(1);
    expect(out.counts.additives).toBe(0);
    expect(out.facts.find((f) => f.ruleId === 'PROCESSING-COUNT').text).toMatch(/0 of the 1 ingredient are factory-made/);
  });

  it('counts every ingredient carrying an additive attribute, from either mechanism', () => {
    const out = computePanelFacts({
      ingredients: [ing('TBHQ', 'tbhq'), ing('Red 40', 'dye_red_40'), ing('Salt', null)],
      nutriments: {},
    });
    expect(out.counts.additives).toBe(2);
    expect(out.counts.ingredients).toBe(3);
  });
});

describe('ranking — the clinical order, not "furthest over the limit"', () => {
  it('trans fat beats a combo sugar fact beats a plain sodium threshold', () => {
    const out = computePanelFacts({
      ingredients: [ing('Vanaspati', 'vanaspati')],
      nutriments: { sugars: 60, fiber: 1, sodium: 2 },
    });
    const ranks = out.facts.map((f) => f.ruleId);
    expect(ranks.indexOf('FAT-TRANS')).toBeLessThan(ranks.indexOf('SUGAR-NO-FIBRE'));
    expect(ranks.indexOf('SUGAR-NO-FIBRE')).toBeLessThan(ranks.indexOf('SALT-HIGH'));
  });

  it('sources names only the standards actually used', () => {
    const out = computePanelFacts({ ingredients: [ing('Jaggery', 'traditional_sugar')], nutriments: {} });
    expect(out.sources).toEqual([]);
    const withNutrition = computePanelFacts({ ingredients: [], nutriments: { sugars: 60 } });
    expect(withNutrition.sources).toEqual(['FSSAI', 'FSA']);
  });
});

describe('drinks use the halved liquid thresholds', () => {
  it('a sugar level clean on solid but high on liquid produces the combo fact', () => {
    const solid = computePanelFacts({ ingredients: [], nutriments: { sugars: 15, fiber: 0 }, isLiquid: false });
    const liquid = computePanelFacts({ ingredients: [], nutriments: { sugars: 15, fiber: 0 }, isLiquid: true });
    expect(solid.facts.find((f) => f.attribute === 'added_sugar')).toBeUndefined();
    expect(liquid.facts.find((f) => f.ruleId === 'SUGAR-NO-FIBRE')).toBeDefined();
  });
});

// ── singleIngredient — INGREDIENT_ENGINE_SPEC.md build step 12 ─────────────
// "Reconcile the ingredient-count rule": rebuild-food.js's productClaims
// already suppressed "Sugar -> high in sugar" / "Ghee -> high in saturated
// fat" (true and useless: the product name already says it) for a
// single-ingredient product. This is the same idea landing in panel-facts.js,
// but narrower on purpose — only the nutrition-THRESHOLD facts (basis:
// 'per_100g') are dropped. Ingredient-naming facts and the additive/
// ingredient count are real information regardless of ingredient count and
// must survive.
describe('singleIngredient — narrower than the old blanket suppression, not a straight port of it', () => {
  it('drops the nutrition-threshold fact ("Sugar -> high in sugar")', () => {
    const withFlag = computePanelFacts({
      ingredients: [ing('Sugar', null)], nutriments: { sugars: 90, fiber: 0 }, singleIngredient: true,
    });
    expect(withFlag.facts.find((f) => f.ruleId === 'SUGAR-NO-FIBRE')).toBeUndefined();

    const withoutFlag = computePanelFacts({
      ingredients: [ing('Sugar', null)], nutriments: { sugars: 90, fiber: 0 }, singleIngredient: false,
    });
    expect(withoutFlag.facts.find((f) => f.ruleId === 'SUGAR-NO-FIBRE')).toBeDefined();
  });

  it('drops the satfat and salt threshold facts too ("Ghee -> high in saturated fat")', () => {
    const out = computePanelFacts({
      ingredients: [ing('Ghee', 'ghee_butter_cream')],
      nutriments: { satfat: 90, sodium: 3 },
      singleIngredient: true,
    });
    expect(out.facts.find((f) => f.basis === 'per_100g')).toBeUndefined();
  });

  it('KEEPS an ingredient-naming fact — "contains vanaspati" tells the reader what the name does not', () => {
    const out = computePanelFacts({
      ingredients: [ing('Vanaspati', 'vanaspati')], nutriments: {}, singleIngredient: true,
    });
    expect(out.facts.find((f) => f.ruleId === 'FAT-TRANS')).toBeDefined();
  });

  it('KEEPS the additive/ingredient count — a purity confirmation, not a restated number', () => {
    const out = computePanelFacts({
      ingredients: [ing('Ghee', 'ghee_butter_cream')], nutriments: {}, singleIngredient: true,
    });
    const count = out.facts.find((f) => f.ruleId === 'PROCESSING-COUNT');
    expect(count).toBeDefined();
    expect(count.text).toBe('0 of the 1 ingredient are factory-made.');
  });

  // Live bug (2026-08-19): Natamycin had zero entries anywhere in the
  // watchlist, so a real preservative printed right on the label ("NATAMYCIN
  // (NATURAL MOLD INHIBITOR)") was invisible to this count — a 6-ingredient
  // cheese blend that actually carried a preservative read "0 additives out
  // of 6 ingredients". Fixed by adding the missing watchlist entry; this
  // pins the count actually reflecting it now.
  it('counts Natamycin as a preservative additive (watchlist gap fixed 2026-08-19)', () => {
    const out = computePanelFacts({
      ingredients: [ing('Cheddar Cheese', 'milk_solids'), ing('Natamycin', 'natamycin')],
      nutriments: {}, singleIngredient: false,
    });
    const count = out.facts.find((f) => f.ruleId === 'PROCESSING-COUNT');
    expect(count.text).toBe('1 of the 2 ingredients is factory-made.');
  });

  it('KEEPS a stable-fat GREEN fact even at the ordinary satfat bar, since it is not per_100g', () => {
    const out = computePanelFacts({
      ingredients: [ing('Ghee', 'ghee_butter_cream')], nutriments: { satfat: 2 }, singleIngredient: true,
    });
    expect(out.facts.find((f) => f.ruleId === 'FAT-STABLE')).toBeDefined();
  });

  it('sources reflects the suppression — no per_100g facts survive, no standards cited', () => {
    const out = computePanelFacts({
      ingredients: [ing('Sugar', null)], nutriments: { sugars: 90, fiber: 0 }, singleIngredient: true,
    });
    expect(out.sources).toEqual([]);
  });

  it('defaults to false — omitting the option changes nothing (backward compatible)', () => {
    const withOption = computePanelFacts({ ingredients: [], nutriments: { sugars: 90, fiber: 0 } });
    const withoutOption = computePanelFacts({ ingredients: [], nutriments: { sugars: 90, fiber: 0 }, singleIngredient: undefined });
    expect(withOption.facts.map((f) => f.ruleId)).toEqual(withoutOption.facts.map((f) => f.ruleId));
    expect(withOption.facts.find((f) => f.ruleId === 'SUGAR-NO-FIBRE')).toBeDefined();
  });
});

// Live bug, 2026-08-21: fact text builders across this file used a hit's
// raw .name directly (or .toLowerCase()'d it) instead of shortNotableName —
// so a compound ingredient like "Butter (Cream, Salt)" rode its own
// comma-bearing parenthetical straight into a FAT/BLOOD SUGAR/SALT bullet
// uncut ("mostly from butter (cream, salt)." instead of "mostly from
// butter."). Same class of bug already fixed in verdict.js's WHY line;
// this closes it in the panel-facts builders too. evidence.ingredient
// fields deliberately keep the raw name — only the rendered text changes.
describe('compound ingredient names are trimmed before they reach a fact\'s text (2026-08-21)', () => {
  const compoundButter = 'Butter (Cream, Salt)';
  const compoundOil = 'Soybean Oil (Refined, Bleached, Deodorized)';

  it('FAT-SATFAT (named stable-fat branch) trims the compound name', () => {
    const out = computePanelFacts({
      ingredients: [ing(compoundButter, 'ghee_butter_cream')], nutriments: { satfat: 30 },
    });
    const f = out.facts.find((x) => x.ruleId === 'FAT-SATFAT');
    expect(f.text).toContain('mostly from butter.');
    expect(f.text).not.toContain('cream, salt');
    // evidence carries no ingredient name for this rule (field: 'satfat_100g'
    // — a nutriments-basis fact, not an ingredient-basis one); nothing to
    // check the raw name survived in.
  });

  it('FAT-STABLE (stableFatGreen) trims the compound name', () => {
    const out = computePanelFacts({ ingredients: [ing(compoundButter, 'ghee_butter_cream')], nutriments: {} });
    const f = out.facts.find((x) => x.ruleId === 'FAT-STABLE');
    expect(f.text).toBe('Butter — a good fat, not a processed seed oil.');
  });

  it('FAT-SEED-OIL (positioned) trims the compound name', () => {
    const out = computePanelFacts({
      ingredients: [ing(compoundOil, 'seed_oil_sunflower', { position: 1, bucket: 'PRIMARY' })], nutriments: {},
    });
    const f = out.facts.find((x) => x.ruleId === 'FAT-SEED-OIL');
    expect(f.text).toContain('Soybean Oil in the top 3');
    expect(f.text).not.toContain('Refined, Bleached');
  });

  it('BLOODSUGAR-REFINED-STARCH (positioned) trims the compound name', () => {
    const out = computePanelFacts({
      ingredients: [ing('Maida (Refined Wheat Flour, Bleached)', 'wheat', { position: 1, bucket: 'PRIMARY' })],
      nutriments: {},
    });
    const f = out.facts.find((x) => x.ruleId === 'BLOODSUGAR-REFINED-STARCH');
    expect(f.text).toContain('Mostly maida');
    expect(f.text).not.toContain('Bleached');
  });

  it('SALT-TRIGGER trims the compound name', () => {
    const out = computePanelFacts({
      ingredients: [ing('Soy Sauce (Water, Soybeans, Salt)', 'soy_sauce', {})], nutriments: {},
    });
    const f = out.facts.find((x) => x.ruleId === 'SALT-TRIGGER');
    if (f) expect(f.text).not.toContain('Water, Soybeans');
  });
});
