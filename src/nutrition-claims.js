// nutrition-claims.js — use case #2, "claims vs reality" (2026-08-10).
//
// The retention hook of the pivot: after the safety verdict, surface the one
// or two things the front of the pack is not telling you — that a "smart
// choice" cereal is mostly sugar, that a savoury snack is high-sodium. NOT a
// nutrition tracker: this logs nothing, counts nothing, and gives no daily
// total. It reports a per-serving-agnostic FACT about the product in hand and
// stops, the same posture as the ingredient footnotes.
//
// Two deliberate constraints, both learned from real data (see the probe in
// the PR that introduced this):
//
//  1. PER 100g ONLY. serving_size on OFF is frequently wrong (the live Oreo
//     record says "3g"), which makes every per-serving figure derived from it
//     wrong too. Per-100g is the one field both sources report consistently
//     and the basis every public threshold below is defined on.
//
//  2. HIGH claims only, never "low/healthy". OFF nutriment data has per-FIELD
//     quality gaps — the same Oreo record carries correct sugar (41g) and
//     garbage sodium (0.0004g). A bad-data zero read as "low sodium" would be
//     a false reassurance pointing the exact wrong way for this feature. We
//     only ever say "this is high in X"; silence means "we couldn't say," not
//     "it's fine." A plausibility guard drops absurd values so a garbage HIGH
//     can't sneak through either.
//
// Thresholds are the UK FSA front-of-pack "traffic light" HIGH cutoffs, per
// 100g for solids — a published public standard, not numbers we invented, so
// they can be cited and defended. Sodium is derived from the FSA salt cutoff
// (salt / 2.5). Saturated fat included; total carbohydrate deliberately is
// NOT a standalone claim (a high-carb whole food like oats is not a concern —
// refined carbs are an ingredient-and-fibre question handled elsewhere).

// FSA HIGH thresholds, grams per 100g. Sodium = 1.5 g salt / 2.5.
const HIGH = {
  sugars: 22.5,
  sodium: 0.6,
  satfat: 5.0,
};

// A per-100g figure outside this range is a data error, not a real product, so
// it is dropped rather than reported. Upper bounds are generous — pure sugar is
// 100 g/100g — but rule out unit-confusion garbage (a sodium value of 400
// because someone entered mg into a grams field, a negative, a wild outlier).
const PLAUSIBLE = {
  sugars: [0, 100],
  sodium: [0, 10],   // pure salt is 40% sodium → ~40 g/100g is the true ceiling; 10 is well past any food
  satfat: [0, 100],
};

// How each high claim reads. Kept factual and specific — the number is the
// point, and naming it is what makes the line trustworthy rather than preachy.
const LABEL = {
  sugars: (v) => `high in sugar (${round(v)}g per 100g)`,
  sodium: (v) => `high in sodium (${round(saltFromSodium(v))}g salt per 100g)`,
  satfat: (v) => `high in saturated fat (${round(v)}g per 100g)`,
};

function round(n) {
  return Math.round(n * 10) / 10;
}

// The FSA cutoff and most package copy talk in SALT, so the rendered figure
// converts back — reporting "0.24g sodium" invites the reader to compare it to
// a salt number and conclude the product is low. Sodium × 2.5 = salt.
function saltFromSodium(sodium) {
  return sodium * 2.5;
}

// A number that is a real, finite, in-range quantity — otherwise null. Every
// field passes through here before any threshold sees it.
function clean(value, [lo, hi]) {
  const n = typeof value === 'number' ? value : parseFloat(value);
  if (!Number.isFinite(n) || n < lo || n > hi) return null;
  return n;
}

// OFF `nutriments` → the normalized per-100g shape. OFF reports sodium in
// GRAMS already (sodium_100g), and salt separately; prefer sodium, fall back
// to salt/2.5 when only salt is present.
export function normalizeOff(nutriments) {
  const n = nutriments || {};
  const sodium = clean(n.sodium_100g, PLAUSIBLE.sodium)
    ?? (clean(n.salt_100g, [0, 25]) != null ? clean(n.salt_100g, [0, 25]) / 2.5 : null);
  return {
    sugars: clean(n.sugars_100g, PLAUSIBLE.sugars),
    sodium,
    satfat: clean(n['saturated-fat_100g'], PLAUSIBLE.satfat),
    fiber: clean(n.fiber_100g, [0, 100]),
  };
}

// USDA `foodNutrients[]` (per 100g) → the same shape. Sodium arrives in MG;
// convert to grams. Nutrient names are matched loosely because USDA uses
// several ("Sugars, total including NLEA", "Total Sugars").
export function normalizeUsda(foodNutrients) {
  const list = Array.isArray(foodNutrients) ? foodNutrients : [];
  const find = (re) => list.find((f) => re.test(f?.nutrientName || ''));
  const val = (f) => (f ? (typeof f.value === 'number' ? f.value : parseFloat(f.value)) : null);

  const sodiumRaw = find(/^sodium/i);
  let sodium = val(sodiumRaw);
  if (sodium != null && /mg/i.test(sodiumRaw?.unitName || '')) sodium = sodium / 1000;

  return {
    sugars: clean(val(find(/total sugars|sugars, total/i)), PLAUSIBLE.sugars),
    sodium: clean(sodium, PLAUSIBLE.sodium),
    satfat: clean(val(find(/fatty acids, total saturated|saturated fat/i)), PLAUSIBLE.satfat),
    fiber: clean(val(find(/fiber, total/i)), [0, 100]),
  };
}

// The evaluation. Normalized nutriments → the HIGH claims that hold, in a fixed
// order (sugar first — it is the one most often hidden behind a health claim).
// Returns [{ nutrient, value, threshold, text }]. Empty when nothing is high
// OR the data could not support a claim; the caller cannot tell those apart,
// and must not — "no claim" is the honest output for both.
export function evaluateClaims(nutriments) {
  const n = nutriments || {};
  const out = [];
  for (const nutrient of ['sugars', 'sodium', 'satfat']) {
    const v = n[nutrient];
    if (v == null) continue;
    if (v > HIGH[nutrient]) {
      out.push({ nutrient, value: v, threshold: HIGH[nutrient], text: LABEL[nutrient](v) });
    }
  }
  return out;
}
