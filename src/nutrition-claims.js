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
// "become a calorie app" line the pivot ruled out. Refined carbs are the
// fibre claim just below instead.
const HIGH_SOLID = {
  sugars: 21,     // FSSAI INR (stricter than FSA 22.5)
  sodium: 0.45,   // FSSAI INR 450 mg (stricter than FSA 600 mg)
  satfat: 5.0,    // FSA and FSSAI agree
};

// "Source of fibre" per EU Regulation 1924/2006 Annex — at least 3g fibre
// per 100g (or 1.5g/100kcal, which we can't compute without energy data, so
// the per-100g figure is the one used). BELOW this is the claim: a product
// this file would otherwise call refined carbs with no way to say so, since
// total carbohydrate itself is deliberately not a claim (above).
//
// This LOOKS like the "low/healthy" claim the file's own header rules out —
// it is not the same thing. That rule exists to stop FALSE REASSURANCE: a
// bad-data zero silently read as "safely low sodium" would tell someone
// something is fine when it might not be. "Low in fibre" reassures no one —
// it is a CAUTION, the same risk shape as the three HIGH claims above, not
// the "certified fine" shape the header warns against. Missing data still
// produces silence, never a claim either way (see evaluateClaims below).
//
// Solid only. A drink having no fibre is the norm, not a finding — flagging
// it on every single beverage would be constant, uninformative noise, so
// evaluateClaims skips this check entirely for isLiquid.
// Exported so swap-discovery.js's fiber comparison uses this exact same
// number for its "no fiber to begin with" floor, rather than a second
// hand-typed 3 that could drift from this one.
export const LOW_FIBER_SOLID = 3;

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
  fiber: (v, u, q) => `low in fiber (${round(v)}g per ${u}${q})`,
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
  // Fiber is a LOW claim (see LOW_FIBER_SOLID above for why this doesn't
  // break the file's "never low/healthy" rule) and solid-only — skipped for
  // liquids, where near-zero fiber is the norm, not a finding.
  if (!opts.isLiquid) {
    const v = n.fiber;
    if (v != null && v < LOW_FIBER_SOLID) {
      out.push({ nutrient: 'fiber', value: v, threshold: LOW_FIBER_SOLID, text: LABEL.fiber(v, unit, qualifier) });
    }
  }
  return out;
}

// ── The `Btw,` line (PRD-verdict-message.md §6) ──────────────────────────────
//
// A SECOND, much higher bar, layered on top of evaluateClaims. The two answer
// different questions and both are wanted: HIGH means "high", which most
// packaged food clears and which belongs in Explain more; this means
// "surprising", which is the only thing worth a line in the verdict itself.
//
// THE THRESHOLD IS WHATEVER MAKES THE SENTENCE LITERALLY TRUE. That is the
// whole design, and it replaces an earlier "2× the HIGH bar" proposal that a
// backtest killed (§10.0.1). Two things were wrong with a multiplier:
//
//  1. It fired on 29.4% of 599 real Indian products against a 15% guardrail.
//     Saturated fat alone was 20.5% — Indian packaged snacks are fried in palm
//     oil, so a 10 g satfat bar catches most of the aisle. The three nutrients
//     are not distributed alike, so one multiplier could never fit all three.
//  2. Worse, it made the copy FALSE. At 2× the satfat bar is 10 g/100g and the
//     line reads "a third of this is fat" — about a product that is a tenth
//     fat. Deriving the number from the claim makes that impossible by
//     construction, and removes a tuning knob nobody could defend: "2×" was a
//     guess, "over half" is a fact about the packet.
//
// Measured firing rates on the same sample: sugar 3.2%, satfat 0.8%,
// salt 7.0%, any 10.9%.
const BTW_BAR = {
  // Share of the product. Both work as a share because both are bulk
  // ingredients — you can meaningfully say a biscuit is "half sugar".
  sugars: 50,
  satfat: 33,
  // Salt does NOT work as a share: it is harmful in small quantities, so its
  // share is always a small number — 2.8 g/100g renders as "2.8% salt", which
  // lands as nothing at all. It is expressed against the DAILY LIMIT instead.
  // WHO says under 5 g of salt a day, the most widely cited nutrition figure
  // there is and what FSSAI's own reference values are built against. Stored
  // as sodium; 2.5 g salt = half a day.
  saltPerDay: 5,
};

// Salt bands, so the line never claims precision it doesn't have.
const SALT_BANDS = [
  { min: 6.25, line: `100g of this is more than a day's salt.` },
  { min: 3.75, line: `100g of this is a whole day's salt.` },
  { min: 2.25, line: `100g of this is about half your salt for the day.` },
];

// Returns ONE line, or null. Never two — §4 allows a single `Btw,` per
// message, and a message that lists three nutrients is a nutrition panel
// rather than an aside.
//
// Order is by how surprising the claim is, not by harm: "over half of this is
// sugar" is a more arresting fact than a salt figure, and the salt line is the
// most likely of the three to fire.
//
// LOWERCASE INITIAL, because the caller renders it as `Btw, ${line}` and
// "Btw, Over half of this is sugar." was what actually shipped — a capital
// mid-sentence, one clause after a comma. The PRD's own example (§6) is
// lowercase and so is the test that pins the rendered line; the generator was
// the odd one out. renderWhyExplanation re-capitalizes when it uses the same
// sentence as a section opener, which is the correct place to decide that.
export function btwNutritionLine(nutriments, opts = {}) {
  const n = nutriments || {};
  const num = (v) => (typeof v === 'number' && !Number.isNaN(v) ? v : null);

  const sugars = num(n.sugars);
  if (sugars != null && sugars >= BTW_BAR.sugars && sugars <= PLAUSIBLE.sugars[1]) {
    return `over half of this is sugar.`;
  }

  const satfat = num(n.satfat);
  if (satfat != null && satfat >= BTW_BAR.satfat && satfat <= PLAUSIBLE.satfat[1]) {
    return `a third of this is fat.`;
  }

  const sodium = num(n.sodium);
  if (sodium != null && sodium >= 0 && sodium <= PLAUSIBLE.sodium[1]) {
    const salt = saltFromSodium(sodium);
    // A drink: 100 g of it is not a thing anyone can picture, so the number is
    // dropped rather than made up. A vague true sentence beats a precise
    // misleading one; the figure is one tap away under Explain more.
    if (opts.isLiquid) {
      return salt >= 2.25 ? `this is seriously salty.` : null;
    }
    for (const band of SALT_BANDS) if (salt >= band.min) return band.line;
  }

  return null;
}
