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
// Thresholds combine TWO published standards, taking the STRICTER per nutrient
// — because the audience is the South Asian diaspora, who develop type-2
// diabetes and cardiovascular disease at lower thresholds than the general
// population the UK numbers were drawn for. Using the more protective cutoff is
// the defensible default for that risk profile, not an arbitrary tightening.
//
//   Nutrient (per 100g)   UK FSA        FSSAI (India, INR ref)   used
//   sugars                22.5 g        21 g                     21    (FSSAI)
//   saturated fat         5 g           5 g                      5     (tie)
//   sodium                0.6 g         0.45 g (450 mg)          0.45  (FSSAI)
//
// Both are published: the FSA front-of-pack "traffic light" HIGH cutoffs, and
// the FSSAI Indian Nutrition Rating baseline reference values (per 100g solids:
// sugar 21 g, saturated fat 5 g, sodium 450 mg). Every figure is citable.
//
// NOT used, and why: FSSAI's and WHO SEARO's other definitions are RATIO-based
// (sodium > 1 mg/kcal; sugar/sat-fat energy > 10% of total) or CATEGORY-based,
// which need per-product energy and a food-category classification the lookup
// does not reliably carry. The FSSAI INR per-100g reference is the one Indian
// figure directly comparable to the FSA cutoff, so it is the combination point.
//
// Sodium is stored as sodium (not salt); the FSA/FSSAI salt figures are
// converted (salt / 2.5). Total carbohydrate is deliberately NOT a claim: a
// high-carb whole food like oats is not a concern, and flagging it would be the
// "become a calorie app" line the pivot ruled out. Refined carbs are an
// ingredient-and-fibre question, handled separately.
const HIGH_SOLID = {
  sugars: 21,     // FSSAI INR (stricter than FSA 22.5)
  sodium: 0.45,   // FSSAI INR 450 mg (stricter than FSA 600 mg)
  satfat: 5.0,    // FSA and FSSAI agree
};

// Drinks are judged on HALF the solid cutoff, per FSA methodology — a serving
// of drink is far larger than 100 g of a solid, so the same absolute figure is
// a bigger dietary load. Applied to the COMBINED solid base above, so the
// South-Asian lean carries through: our drink sugar cutoff (10.5) is stricter
// than FSA's own drink figure (11.25). Without this a full-sugar soda at
// ~13 g/100 ml passed the 21 g SOLID cutoff clean — the single worst miss this
// feature can make, since a soda is the textbook "high sugar behind marketing".
const HIGH_LIQUID = {
  sugars: 10.5,   // half of 21
  sodium: 0.225,  // half of 0.45; stricter than FSA drink 0.3
  satfat: 2.5,    // half of 5 (= FSA drink)
};

// A per-100g figure outside this range is a data error, not a real product, so
// it is dropped rather than reported. Upper bounds are generous — pure sugar is
// 100 g/100g — but rule out unit-confusion garbage (a sodium value of 400
// because someone entered mg into a grams field, a negative, a wild outlier).
const PLAUSIBLE = {
  sugars: [0, 100],
  // Pure salt is ~39 g sodium per 100 g, so 40 is the true physical ceiling.
  // This was 10 for a day, with a comment asserting 10 was "well past any
  // food" — wrong, and it silently DROPPED real products rather than bad data:
  // a bouillon cube (~20 g), a chaat masala or other spice blend (~15 g). Those
  // are exactly the high-sodium staples this audience scans, so the guard was
  // manufacturing false negatives on the claim that mattered most. A ceiling
  // has to be set by the physics, not by what looks unusual.
  sodium: [0, 40],
  satfat: [0, 100],
};

// How each high claim reads. Kept factual and specific — the number is the
// point, and naming it is what makes the line trustworthy rather than preachy.
// The unit tracks the threshold basis: per 100ml for a drink, per 100g for a
// solid. Saying "per 100g" on a soda would be a small wrongness that a reader
// who checks the label would catch, and this line's whole value is being
// checkable.
const LABEL = {
  sugars: (v, u, q) => `high in sugar (${round(v)}g per ${u}${q})`,
  sodium: (v, u, q) => `high in sodium (${round(saltFromSodium(v))}g salt per ${u}${q})`,
  satfat: (v, u, q) => `high in saturated fat (${round(v)}g per ${u}${q})`,
};

// "as sold, before diluting" (2026-08-10) — found testing against a real
// Rooh Afza record. A concentrate's nutrition figure is measured on the
// syrup/powder itself, not on the diluted drink someone actually consumes,
// and stating the number with no qualifier reads as if it WERE drinking
// strength. There is no reliable way to compute the diluted figure — OFF
// carries no dilution ratio, and guessing one would be exactly the kind of
// invented number this file has avoided all night. So the fix is honesty
// about the basis, not a fabricated conversion: the number is real and
// verified, it just needs to say what it's measuring.
//
// The signal is OpenFoodFacts' OWN `nutrition_data_prepared_per` field —
// confirmed live on Rooh Afza (750ml pet, barcode 8901453000024): OFF
// records nutrition BOTH "as sold" (nutrition_data_per: "100ml") AND "as
// prepared" (nutrition_data_prepared_per: "100g") for exactly this class of
// product. Its mere presence is the structured, verified signal — not a
// guess from the product name ("syrup", "concentrate", "squash" all vary by
// brand and language, and would be exactly the kind of unverified keyword
// list this session has been correcting all along).
const CONCENTRATE_QUALIFIER = ', as sold — diluted strength is lower';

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
//
// opts.isLiquid selects the DRINK threshold set. The caller supplies it from
// the lookup (a serving unit of ml, an OFF nutrition basis of 100ml). When it
// is unknown the solid set is used — the conservative default, since it flags
// LESS, and a missed claim is safer than a wrong one on data we're unsure of.
export function evaluateClaims(nutriments, opts = {}) {
  const n = nutriments || {};
  const HIGH = opts.isLiquid ? HIGH_LIQUID : HIGH_SOLID;
  const unit = opts.isLiquid ? '100ml' : '100g';
  const qualifier = opts.isConcentrate ? CONCENTRATE_QUALIFIER : '';
  const out = [];
  for (const nutrient of ['sugars', 'sodium', 'satfat']) {
    const v = n[nutrient];
    if (v == null) continue;
    if (v > HIGH[nutrient]) {
      out.push({ nutrient, value: v, threshold: HIGH[nutrient], text: LABEL[nutrient](v, unit, qualifier) });
    }
  }
  return out;
}
