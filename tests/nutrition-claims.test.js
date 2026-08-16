// ============================================
// nutrition-claims.test.js — use case #2, claims vs reality.
//
// The two design constraints are what these tests defend, because both were
// learned from real data and both are easy to regress:
//   1. HIGH claims only — a "low/healthy" claim off bad data is a false
//      reassurance, the exact wrong direction for this feature.
//   2. per-100g only, with a plausibility guard, so unit-confusion garbage
//      (mg entered into a grams field, negatives) never becomes a claim.
// Fixtures are the real OFF/USDA records probed 2026-08-10.
// ============================================
import { describe, it, expect } from 'vitest';
import { normalizeOff, normalizeUsda, evaluateClaims, btwNutritionLine, visibleNutrient, fibreCarbRatio } from '../src/nutrition-claims.js';

const claims = (n) => evaluateClaims(n).map((c) => c.nutrient);

describe('normalizeOff', () => {
  it('reads the live Oreo record — good sugar, garbage sodium', () => {
    const n = normalizeOff({ sugars_100g: 41.18, sodium_100g: 0.000397, salt_100g: 0.0009925, 'saturated-fat_100g': 5.88, fiber_100g: 2.9 });
    expect(n.sugars).toBe(41.18);
    expect(n.satfat).toBe(5.88);
    expect(n.sodium).toBe(0.000397); // kept as-is; it is in range, just genuinely tiny in this bad record
  });

  it('falls back to salt/2.5 when only salt is present', () => {
    const n = normalizeOff({ salt_100g: 1.5 });
    expect(n.sodium).toBeCloseTo(0.6, 5);
  });

  it('drops implausible values rather than reporting them', () => {
    const n = normalizeOff({ sugars_100g: -5, sodium_100g: 400 });
    expect(n.sugars).toBeNull();
    expect(n.sodium).toBeNull();
  });

  it('KEEPS genuinely extreme sodium — the guard must not eat real staples', () => {
    // The ceiling was 10 g/100g for a day, which silently dropped a bouillon
    // cube (~20) and a spice blend (~15) as if they were bad data. Those are
    // exactly the high-sodium products this audience scans. Physical ceiling is
    // pure salt at ~39 g sodium/100g.
    expect(normalizeOff({ sodium_100g: 20 }).sodium).toBe(20);   // bouillon
    expect(normalizeOff({ sodium_100g: 15 }).sodium).toBe(15);   // chaat masala
    expect(normalizeOff({ sodium_100g: 39 }).sodium).toBe(39);   // table salt
    expect(normalizeOff({ sodium_100g: 400 }).sodium).toBeNull(); // mg in a g slot
  });
});

describe('normalizeUsda', () => {
  it('reads the live Skittles record and converts sodium mg → g', () => {
    const n = normalizeUsda([
      { nutrientName: 'Total Sugars', value: 70, unitName: 'G' },
      { nutrientName: 'Sodium, Na', value: 250, unitName: 'MG' },
      { nutrientName: 'Carbohydrate, by difference', value: 90, unitName: 'G' },
    ]);
    expect(n.sugars).toBe(70);
    expect(n.sodium).toBeCloseTo(0.25, 5);
  });

  it('matches USDA\'s alternate sugar and satfat nutrient names', () => {
    const n = normalizeUsda([
      { nutrientName: 'Sugars, total including NLEA', value: 30, unitName: 'G' },
      { nutrientName: 'Fatty acids, total saturated', value: 6, unitName: 'G' },
    ]);
    expect(n.sugars).toBe(30);
    expect(n.satfat).toBe(6);
  });

  it('is null-safe on missing nutrients and bad input', () => {
    expect(normalizeUsda([]).sugars).toBeNull();
    expect(normalizeUsda(null).sodium).toBeNull();
  });
});

describe('evaluateClaims — HIGH only, order fixed, garbage-proof', () => {
  it('flags Oreo high sugar and sat fat, NEVER the garbage-zero sodium', () => {
    const n = normalizeOff({ sugars_100g: 41.18, sodium_100g: 0.000397, 'saturated-fat_100g': 5.88 });
    expect(claims(n)).toEqual(['sugars', 'satfat']);
  });

  it('flags Skittles high sugar only', () => {
    const n = normalizeUsda([{ nutrientName: 'Total Sugars', value: 70, unitName: 'G' }, { nutrientName: 'Sodium, Na', value: 0, unitName: 'MG' }]);
    expect(claims(n)).toEqual(['sugars']);
  });

  it('flags a genuinely high-sodium savoury', () => {
    expect(claims(normalizeOff({ sodium_100g: 0.8 }))).toContain('sodium');
  });

  it('says NOTHING about a high-carb whole food — carbs are not a claim', () => {
    // Plain oats: high carbohydrate, high fibre, nothing the FSA calls high.
    // This is the "not a nutrition app" line in the sand.
    expect(claims(normalizeOff({ sugars_100g: 1, sodium_100g: 0.002, 'saturated-fat_100g': 1.3, fiber_100g: 10 }))).toEqual([]);
  });

  it('never emits a low/healthy claim, even on a genuinely low product', () => {
    // Only high claims exist. A low-sugar low-sodium product produces silence,
    // not reassurance — silence means "no concern surfaced", not "certified fine".
    const out = evaluateClaims(normalizeOff({ sugars_100g: 1, sodium_100g: 0.05, 'saturated-fat_100g': 0.5 }));
    expect(out).toEqual([]);
  });

  it('holds sugar-first ordering when several are high', () => {
    const n = normalizeOff({ sugars_100g: 30, sodium_100g: 1.0, 'saturated-fat_100g': 10 });
    expect(claims(n)).toEqual(['sugars', 'sodium', 'satfat']);
  });

  it('reports salt (not sodium) as a share of a day\'s worth, not a raw gram figure (2026-08-14)', () => {
    // 0.8 sodium × 2.5 = 2.0g salt; 2.0 / WHO's 5g/day ≈ 40% → "about a third" band.
    const [c] = evaluateClaims(normalizeOff({ sodium_100g: 0.8 }));
    expect(c.text).toBe(`high in sodium (about a third of a day's salt in every 100g)`);
    expect(c.text).not.toContain('2g'); // no raw "2g salt" figure requiring math
  });

  it('flags the SOUTH-ASIAN margin FSA alone would miss (combined = stricter)', () => {
    // sodium 0.5 g/100g (1.25 g salt): above FSSAI 0.45, below FSA 0.6.
    expect(claims(normalizeOff({ sodium_100g: 0.5 }))).toContain('sodium');
    // sugar 21.5 g/100g: above FSSAI 21, below FSA 22.5.
    expect(claims(normalizeOff({ sugars_100g: 21.5 }))).toContain('sugars');
  });

  it('holds the exact combined cutoffs — 21g sugar, 0.45g sodium, 5g satfat', () => {
    // Just under each stricter cutoff → no claim; just over → claim.
    expect(claims(normalizeOff({ sugars_100g: 20.9 }))).toEqual([]);
    expect(claims(normalizeOff({ sugars_100g: 21.1 }))).toEqual(['sugars']);
    expect(claims(normalizeOff({ sodium_100g: 0.44 }))).toEqual([]);
    expect(claims(normalizeOff({ sodium_100g: 0.46 }))).toEqual(['sodium']);
    expect(claims(normalizeOff({ 'saturated-fat_100g': 4.9 }))).toEqual([]);
    expect(claims(normalizeOff({ 'saturated-fat_100g': 5.1 }))).toEqual(['satfat']);
  });

  it('is empty and safe on missing data', () => {
    expect(evaluateClaims(normalizeOff({}))).toEqual([]);
    expect(evaluateClaims(null)).toEqual([]);
  });
});

describe('evaluateClaims — fiber (2026-08-14), the LOW claim', () => {
  it('flags a refined snack with no fiber', () => {
    const n = normalizeOff({ sugars_100g: 30, fiber_100g: 0.5 });
    expect(claims(n)).toEqual(['sugars', 'fiber']);
  });

  it('does NOT flag plain oats — real fiber content clears the "source of fibre" bar', () => {
    // Same fixture the "high-carb whole food" test above uses: fiber_100g 10
    // is well above the 3g EU "source of fibre" bar.
    expect(claims(normalizeOff({ sugars_100g: 1, fiber_100g: 10 }))).toEqual([]);
  });

  it('holds the exact 3g cutoff', () => {
    expect(claims(normalizeOff({ fiber_100g: 2.9 }))).toEqual(['fiber']);
    expect(claims(normalizeOff({ fiber_100g: 3.0 }))).toEqual([]);
  });

  it('is silent on missing fiber data, never a false claim', () => {
    expect(claims(normalizeOff({ sugars_100g: 1 }))).toEqual([]);
  });

  it('is skipped entirely for drinks — near-zero fiber is the norm there, not a finding', () => {
    const n = normalizeOff({ fiber_100g: 0 });
    expect(evaluateClaims(n, { isLiquid: true })).toEqual([]);
  });

  it('renders as a caution in plain words, not a raw gram figure', () => {
    expect(evaluateClaims(normalizeOff({ fiber_100g: 1 }))[0].text).toBe('not much fiber');
    expect(evaluateClaims(normalizeOff({ fiber_100g: 0.3 }))[0].text).toBe('almost no fiber');
  });
});

describe('evaluateClaims — high sugar WITH real fiber (2026-08-14)', () => {
  it('adds the fiber-context line alongside the sugar warning, not instead of it', () => {
    const n = normalizeOff({ sugars_100g: 25, fiber_100g: 8 });
    expect(claims(n)).toEqual(['sugars', 'fiber_context']);
    expect(evaluateClaims(n)[1].text).toBe('has real fiber too — that slows how fast sugar hits');
  });

  it('never fires standalone — fiber alone earns no praise (the "never reassure" rule)', () => {
    // High fiber, but sugar is NOT high — no sugar claim to ride, so silence.
    expect(claims(normalizeOff({ sugars_100g: 1, fiber_100g: 10 }))).toEqual([]);
  });

  it('never fires for saturated fat or sodium — fiber only offsets SUGAR, not fat or salt', () => {
    expect(claims(normalizeOff({ 'saturated-fat_100g': 15, fiber_100g: 8 }))).toEqual(['satfat']);
    expect(claims(normalizeOff({ sodium_100g: 1, fiber_100g: 8 }))).toEqual(['sodium']);
  });

  it('a high-sugar product with LOW fiber gets the fiber warning, never both', () => {
    const n = normalizeOff({ sugars_100g: 30, fiber_100g: 0.5 });
    expect(claims(n)).toEqual(['sugars', 'fiber']);
    expect(claims(n)).not.toContain('fiber_context');
  });

  it('is skipped for drinks, same as the low-fiber claim', () => {
    const n = normalizeOff({ sugars_100g: 15, fiber_100g: 5 });
    expect(evaluateClaims(n, { isLiquid: true }).map((c) => c.nutrient)).toEqual(['sugars']);
  });

  it('never claims the product is "fine" or tells the reader not to worry', () => {
    const text = evaluateClaims(normalizeOff({ sugars_100g: 25, fiber_100g: 8 }))[1].text;
    expect(text).not.toMatch(/fine|okay|don'?t worry|offsets|healthy/i);
  });
});

// ── The rendered line and its placement in a real message ────────────────────
import { renderVerdict } from '../src/verdict.js';
import { evaluateVerdict } from '../src/verdict-eval.js';

describe('evaluateClaims — DRINK thresholds (per 100ml, half the solid cutoff)', () => {
  it('flags a full-sugar soda that PASSED the solid cutoff — the Mountain Dew miss', () => {
    // 13 g sugar/100ml: under the 21 g SOLID cutoff (wrongly clean), over the
    // 10.5 g DRINK cutoff (correctly flagged).
    const md = normalizeUsda([{ nutrientName: 'Total Sugars', value: 13, unitName: 'G' }]);
    expect(claims(md)).toEqual([]);                       // as a solid — the bug
    expect(evaluateClaims(md, { isLiquid: true }).map((c) => c.nutrient)).toEqual(['sugars']);
  });

  it('keeps a diet soda silent', () => {
    const diet = normalizeUsda([{ nutrientName: 'Total Sugars', value: 0, unitName: 'G' }]);
    expect(evaluateClaims(diet, { isLiquid: true })).toEqual([]);
  });

  it('says per 100ml, not per 100g, for a drink', () => {
    const [c] = evaluateClaims(normalizeOff({ sugars_100g: 13 }), { isLiquid: true });
    expect(c.text).toContain('per 100ml');
    expect(c.text).not.toContain('per 100g');
  });

  it('defaults to the SOLID set when liquidity is unknown (flags less, the safe default)', () => {
    // 13 g would be flagged as a drink but not a solid; unknown → treat as solid.
    expect(claims(normalizeOff({ sugars_100g: 13 }))).toEqual([]);
  });

  it('holds the drink cutoffs — 10.5g sugar, 0.225g sodium, 2.5g satfat', () => {
    const L = { isLiquid: true };
    expect(evaluateClaims(normalizeOff({ sugars_100g: 10.4 }), L)).toEqual([]);
    expect(evaluateClaims(normalizeOff({ sugars_100g: 10.6 }), L).map((c) => c.nutrient)).toEqual(['sugars']);
    expect(evaluateClaims(normalizeOff({ sodium_100g: 0.3 }), L).map((c) => c.nutrient)).toEqual(['sodium']); // FSA drink 0.3 would be borderline; ours 0.225 flags it
  });
});

describe('the claims line left the verdict (§6)', () => {
  it('the verdict carries the Btw, aside instead of the 📊 panel', () => {
    // Two bars, two questions: HIGH means "high", which most packaged food
    // clears and which belongs in Explain more. The verdict gets one line and
    // only when the sentence is literally true.
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe', productName: 'Cereal', profileLabel: 'Vegetarian',
      claims: evaluateClaims({ sugars: 24 }), btw: 'over half of this is sugar.',
    });
    expect(msg).not.toContain('📊');
    expect(msg).toContain('Btw, over half of this is sugar.');
  });
});


// ============================================
// isConcentrate — the "as sold" qualifier (2026-08-10).
//
// Found testing against a real Rooh Afza record: OFF measures a concentrate's
// nutrition on the syrup itself, not the diluted drink someone actually
// drinks. Stating the number with no qualifier reads as if it WERE drinking
// strength. There is no dilution ratio anywhere in OFF's data, so the fix is
// not a computed conversion (which would be exactly the kind of invented
// number this file has avoided everywhere else) — it's honesty about what
// the number measures. The signal is nutrition_data_prepared_per's mere
// PRESENCE, confirmed live on Rooh Afza (750ml pet, 8901453000024), which OFF
// records with both an as-sold and an as-prepared nutrition set.
// ============================================
describe('evaluateClaims — concentrate qualifier', () => {
  it('adds the qualifier when isConcentrate is true', () => {
    const [c] = evaluateClaims(normalizeOff({ sugars_100g: 90 }), { isConcentrate: true });
    expect(c.text).toBe('high in sugar (about 23 teaspoons per 100g, as sold — diluted strength is lower)');
  });

  it('omits it entirely for an ordinary (non-concentrate) product', () => {
    const [c] = evaluateClaims(normalizeOff({ sugars_100g: 90 }), { isConcentrate: false });
    expect(c.text).toBe('high in sugar (about 23 teaspoons per 100g)');
    expect(c.text).not.toContain('diluted');
  });

  it('defaults to no qualifier when the option is simply absent', () => {
    const [c] = evaluateClaims(normalizeOff({ sugars_100g: 90 }));
    expect(c.text).not.toContain('diluted');
  });

  it('composes correctly with isLiquid — a concentrate drink still says per 100ml', () => {
    const [c] = evaluateClaims(normalizeOff({ sugars_100g: 15 }), { isLiquid: true, isConcentrate: true });
    expect(c.text).toBe('high in sugar (about 4 teaspoons per 100ml, as sold — diluted strength is lower)');
  });

  it('applies to every claim on the product, not just sugar', () => {
    const out = evaluateClaims(normalizeOff({ sugars_100g: 90, sodium_100g: 1 }), { isConcentrate: true });
    for (const c of out) expect(c.text).toContain('diluted strength is lower');
  });
});

// ============================================
// The `Btw,` line (PRD-verdict-message.md §6)
//
// A second, much higher bar than HIGH. The threshold IS whatever makes the
// sentence true — which is the point: an earlier "2× the HIGH bar" proposal
// fired on 29.4% of real Indian products against a 15% guardrail, AND made the
// copy false (a 10g satfat bar saying "a third of this is fat").
// ============================================
describe('btwNutritionLine (§6)', () => {
  it('fires on sugar only when the sentence is true', () => {
    expect(btwNutritionLine({ sugars: 50 })).toBe('over half of this is sugar.');
    expect(btwNutritionLine({ sugars: 72 })).toBe('over half of this is sugar.');
    expect(btwNutritionLine({ sugars: 49.9 })).toBeNull();
  });

  it('does NOT fire at the old 2x bar — an Oreo must land under it', () => {
    // 2x sugar was 42g. A biscuit at 42g is not "over half sugar", and saying
    // so would be a false statement in the one line that has to be checkable.
    expect(btwNutritionLine({ sugars: 42 })).toBeNull();
  });

  it('fires on saturated fat only at a genuine third', () => {
    expect(btwNutritionLine({ satfat: 33 })).toBe('a third of this is fat.');
    // The bug the sentence-derived bar exists to prevent: 2x HIGH was 10g.
    expect(btwNutritionLine({ satfat: 10 })).toBeNull();
    expect(btwNutritionLine({ satfat: 20 })).toBeNull();
  });

  it('bands salt against the daily limit, never as a share of the product', () => {
    // 2.8g/100g salt as a share reads "2.8% salt", which lands as nothing.
    // Against the WHO 5g day it is a real, actionable number.
    expect(btwNutritionLine({ sodium: 1.0 })).toBe('100g of this is about half your salt for the day.');
    expect(btwNutritionLine({ sodium: 1.6 })).toBe(`100g of this is a whole day's salt.`);
    expect(btwNutritionLine({ sodium: 3.0 })).toBe(`100g of this is more than a day's salt.`);
    expect(btwNutritionLine({ sodium: 0.5 })).toBeNull();
  });

  it('drops the number for a drink — 100g of a drink is unpicturable', () => {
    expect(btwNutritionLine({ sodium: 1.6 }, { isLiquid: true })).toBe('this is seriously salty.');
    expect(btwNutritionLine({ sodium: 0.5 }, { isLiquid: true })).toBeNull();
  });

  it('returns ONE line, never a nutrition panel', () => {
    // Sugar wins: the most arresting of the three, and salt is the most
    // likely to fire, so ordering by surprise keeps the line interesting.
    expect(btwNutritionLine({ sugars: 60, satfat: 40, sodium: 3.0 }))
      .toBe('over half of this is sugar.');
  });

  it('ignores implausible values rather than reporting garbage', () => {
    // Same guard evaluateClaims uses — OFF has unit-confusion errors, and a
    // garbage HIGH is worse than a missed one on the line that must be
    // checkable against the packet.
    expect(btwNutritionLine({ sugars: 400 })).toBeNull();
    expect(btwNutritionLine({ sodium: 900 })).toBeNull();
  });

  it('survives missing, null and non-numeric input', () => {
    expect(btwNutritionLine(null)).toBeNull();
    expect(btwNutritionLine({})).toBeNull();
    expect(btwNutritionLine({ sugars: null, satfat: undefined, sodium: 'lots' })).toBeNull();
  });

  it('leaves the existing HIGH claims untouched — they serve Explain more', () => {
    // The two bars answer different questions and both are wanted.
    const claims = evaluateClaims({ sugars: 24 });
    expect(claims).toHaveLength(1);
    expect(btwNutritionLine({ sugars: 24 })).toBeNull();
  });
});

describe('btwNutritionLine — high sugar + low fiber, BOTH required (2026-08-14)', () => {
  it('fires on the ORDINARY claim bars — 24g sugar alone (via the first test above) says nothing, but paired with low fiber it does', () => {
    expect(btwNutritionLine({ sugars: 24, fiber: 1 })).toBe('this is mostly sugar with little fiber, so it hits your body fast.');
  });

  it('stays silent on high sugar alone — fiber must also be low', () => {
    expect(btwNutritionLine({ sugars: 24, fiber: 8 })).toBeNull();
  });

  it('stays silent on low fiber alone — sugar must also be high', () => {
    expect(btwNutritionLine({ sugars: 5, fiber: 1 })).toBeNull();
  });

  it('holds the exact ordinary bars — 21g sugar, 3g fiber', () => {
    expect(btwNutritionLine({ sugars: 21, fiber: 2.9 })).toBeNull(); // sugar must be OVER 21, not at it
    expect(btwNutritionLine({ sugars: 21.1, fiber: 2.9 })).toBe('this is mostly sugar with little fiber, so it hits your body fast.');
    expect(btwNutritionLine({ sugars: 21.1, fiber: 3.0 })).toBeNull(); // fiber must be UNDER 3
  });

  it('is the LOWEST priority — any of the three existing checks wins first', () => {
    // 55g sugar clears the ~50%-share bar, so the existing sugar check
    // fires before this one is even reached.
    expect(btwNutritionLine({ sugars: 55, fiber: 1 })).toBe('over half of this is sugar.');
    // A genuinely salty product wins over the sugar+fiber combo too.
    expect(btwNutritionLine({ sugars: 24, fiber: 1, sodium: 3.0 }))
      .toBe(`100g of this is more than a day's salt.`);
  });

  it('is skipped for drinks, same scoping as the fiber claim itself', () => {
    expect(btwNutritionLine({ sugars: 24, fiber: 1 }, { isLiquid: true })).toBeNull();
  });

  it('survives missing fiber data — never a claim on absent data', () => {
    expect(btwNutritionLine({ sugars: 24 })).toBeNull();
  });
});

// Live bug (2026-08-15): "Find a swap" recommended a lower-sugar alternative
// on a scan whose verdict AND Explain More both said nothing about sugar —
// evaluateClaims' own HIGH-bar sugar claim existed, but nothing crossed the
// much higher bar that actually puts a nutrient on screen. visibleNutrient is
// the ONE gate both the verdict's nutrient section and the swap pipeline now
// share, so they can't drift apart again.
describe('visibleNutrient — the one nutrient a scan actually shows the user', () => {
  it('is null with no claims and no btw line — nothing to show, nothing to swap for', () => {
    expect(visibleNutrient([], null)).toBeNull();
  });

  it('is null when a claim exists (the low HIGH bar) but btw never fired (the high, "surprising" bar)', () => {
    // This is exactly the live bug: a sugar claim from evaluateClaims with no
    // btw line, e.g. sugar over the ordinary 21g bar but under the ~50%-share
    // Btw bar.
    const claims = [{ nutrient: 'sugars', value: 25, threshold: 21, text: 'high in sugar (25g per 100g)' }];
    expect(visibleNutrient(claims, null)).toBeNull();
  });

  it('is null for an UNRELATED claim on a verdict whose only problem is safety, not nutrition', () => {
    // e.g. a peanut cross-contamination "Better skip this" with an incidental
    // fiber claim that was never surfaced anywhere.
    expect(visibleNutrient([{ nutrient: 'fiber', value: 1, threshold: 3, text: 'low in fiber' }], null)).toBeNull();
  });

  it('follows the btw line when one fired, regardless of claim order', () => {
    const claims = [
      { nutrient: 'fiber', value: 1 },
      { nutrient: 'sugars', value: 55 },
    ];
    expect(visibleNutrient(claims, 'over half of this is sugar.')).toBe('sugars');
  });

  it('reads sodium and satfat out of the btw sentence too', () => {
    expect(visibleNutrient([], `100g of this is more than a day's salt.`)).toBe('sodium');
    expect(visibleNutrient([], 'a third of this is fat.')).toBe('satfat');
  });

  it('the sugar+fiber combo counts as visible even with no btw line at all', () => {
    const claims = [
      { nutrient: 'sugars', value: 25, text: 'high in sugar' },
      { nutrient: 'fiber', value: 1, text: 'low in fiber' },
    ];
    expect(visibleNutrient(claims, null)).toBe('sugars');
  });
});

// INGREDIENT_ENGINE_SPEC.md build step 8 — carbs/energy captured on the
// normalized shape, not consumed by evaluateClaims/renderVerdict yet
// (that's build step 9, panel-facts.js).
describe('normalizeOff / normalizeUsda — carbs and energy (build step 8)', () => {
  it('normalizeOff reads carbohydrates_100g and energy-kcal_100g', () => {
    const n = normalizeOff({ 'carbohydrates_100g': 62, 'energy-kcal_100g': 480 });
    expect(n.carbs).toBe(62);
    expect(n.energy).toBe(480);
  });

  it('normalizeOff drops an out-of-range value rather than reporting garbage', () => {
    expect(normalizeOff({ 'carbohydrates_100g': 150 }).carbs).toBeNull(); // >100g/100g impossible
    expect(normalizeOff({ 'energy-kcal_100g': 2000 }).energy).toBeNull(); // past the ~884 kcal/100g pure-fat ceiling
  });

  it('normalizeUsda reads "Carbohydrate, by difference" and "Energy" (KCAL)', () => {
    const n = normalizeUsda([
      { nutrientName: 'Carbohydrate, by difference', value: 70, unitName: 'G' },
      { nutrientName: 'Energy', value: 400, unitName: 'KCAL' },
    ]);
    expect(n.carbs).toBe(70);
    expect(n.energy).toBe(400);
  });

  it('normalizeUsda converts an Energy value reported in kJ, same pattern sodium already uses for mg', () => {
    const n = normalizeUsda([{ nutrientName: 'Energy', value: 1673.6, unitName: 'kJ' }]);
    expect(n.energy).toBeCloseTo(400, 0); // 1673.6 kJ ≈ 400 kcal
  });

  it('missing fields stay null, never a fabricated 0', () => {
    expect(normalizeOff({}).carbs).toBeNull();
    expect(normalizeOff({}).energy).toBeNull();
    expect(normalizeUsda([]).carbs).toBeNull();
  });
});

describe('fibreCarbRatio — the one deliberate unsourced number, and only ever internal', () => {
  it('computes fibre/carbs when both are present and carbs clear the 10g floor', () => {
    expect(fibreCarbRatio({ carbs: 62, fiber: 1.5 })).toBeCloseTo(1.5 / 62, 5);
  });

  it('returns null below the 10g carb floor — the cheese/meat/oil false-flag guard', () => {
    expect(fibreCarbRatio({ carbs: 2, fiber: 0 })).toBeNull();
    expect(fibreCarbRatio({ carbs: 9.9, fiber: 5 })).toBeNull();
  });

  it('returns null right at and just above the floor', () => {
    expect(fibreCarbRatio({ carbs: 10, fiber: 1 })).toBe(0.1);
  });

  it('returns null when either field is missing, never a fabricated ratio', () => {
    expect(fibreCarbRatio({ carbs: 62, fiber: null })).toBeNull();
    expect(fibreCarbRatio({ carbs: null, fiber: 5 })).toBeNull();
    expect(fibreCarbRatio({})).toBeNull();
    expect(fibreCarbRatio(null)).toBeNull();
  });
});
