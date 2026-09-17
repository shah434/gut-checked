// ============================================
// panel-facts.js — INGREDIENT_ENGINE_SPEC.md build step 9.
//
// A pure function: tagged ingredients + normalized nutriments in, a ranked
// list of PANEL facts out. Never touches safety. Nothing here may change a
// ❌/❓/✅, add a score, or gate on anything a profile didn't set — §0 rule 1.
// Not wired into rebuild-food.js yet and not displayed anywhere; that's
// build steps 10 (explain more) and 11 (the Btw line). This step only
// computes and ranks — "pure function, ranked output, not displayed" is
// this file's whole job, per the spec's own build-order row.
//
// Input contract, and why it's shaped this way:
//
//   computePanelFacts({ ingredients, nutriments, isLiquid })
//
//   ingredients — [{ name, tag, position?, bucket? }]. The same shape
//   retagAgainstWatchlist already returns, PLUS optional position/bucket.
//   Optional because the live pipeline does not carry position through to
//   taggedIngredients today (rebuild-food.js:1045-1047 drops it on the
//   structured-extraction path, and the Claude-JSON path never had it at
//   all) — a real, separate wiring gap, the same shape as build step 8's
//   parseContainsStatement before 8a. Position-dependent facts below simply
//   don't fire when the field is absent, rather than this function assuming
//   a wiring that doesn't exist yet.
//
//   nutriments — the already-normalized shape from normalizeOff/
//   normalizeUsda in nutrition-claims.js: { sugars, sodium, satfat, fiber,
//   carbs, energy, sodiumServingMg }. This file does not read raw OFF/USDA
//   shapes itself — one normalizer, reused, not a second copy of its
//   unit-conversion logic. sodiumServingMg is null whenever the source has
//   no per-serving sodium figure (always for USDA today; OFF products
//   with no serving_size) — see saltBtwText below for why that means no
//   salt Btw line, not an estimate.
//
// A real finding made while building this: TAG_LIST carries TWO separate
// "this ingredient is notable" vocabularies that predate each other.
// `attributes`/`aliasAttributes` (build step 5/7) is the newer, panel-
// specific one this spec defined. `footnoteGroup` (older, already live —
// it drives verdict.js's own footnote aside today) covers seed oils, dyes,
// sweeteners, preservatives, antioxidants and flavour enhancers, but under
// different ids and inconsistent spelling (`flavor_enhancer` vs this file's
// `flavour_enhancer`). Rather than leaving seed-oil and dye facts unbuilt
// until every tag gets a second, redundant `attributes` entry, this file
// bridges the two for the groups that map cleanly (see
// FOOTNOTE_GROUP_BRIDGE below). A `dye` fact depends entirely on this
// bridge, since no tag carries `attributes: ['dye']` directly yet.
//
// `antioxidant` bridged 2026-08-16 (follow-up pass) — deliberately its OWN
// NAME_ONLY_ATTRIBUTES entry, not folded into `preservative`. The watchlist
// data itself keeps these as two separate footnoteGroups, and while an
// antioxidant like BHA/BHT is often USED to preserve freshness, merging the
// label would blur a distinction real users may care about (some watch for
// "preservatives" specifically) that the data model already preserves.
// ============================================
import { TAGS } from './watchlist.js';
import { shortNotableName } from './utils.js';
import { MODEL_VERDICT_CONFIDENCE } from './verdict-eval.js';
import { HIGH_SOLID, HIGH_LIQUID, LOW_FIBER_SOLID, evaluateClaims, BTW_BAR, teaspoons, plainMultiple } from './nutrition-claims.js';
import { POSITION_BUCKET } from './ingredient-split.js';

// shortNotableName wraps every ingredient .name embedded in a fact's text
// below (2026-08-21 fix) — same class of bug fixed in verdict.js's WHY line
// earlier the same day: a compound ingredient's raw name carries its own
// comma-bearing parenthetical ("Butter (Cream, Salt)"), which was riding
// straight into FAT/BLOOD SUGAR/SALT bullets uncut ("mostly from butter
// (cream, salt)." instead of "mostly from butter."). `evidence.ingredient`
// fields keep the RAW name on purpose — that's the audit trail, not display.

// SUGAR was MERGED INTO BLOOD_SUGAR on 2026-08-17 and the constant removed.
//
// The two sections were telling one story from two ends and splitting it in
// half. Everything in BLOOD_SUGAR (refined starch, fibre, whole grain,
// pseudo-fibre) and everything in SUGAR (how much sugar) answers a single
// question — how fast does this hit, and is anything slowing it down. The
// evidence it was one story: the best line in either section, SUGAR-NO-FIBRE's
// "High in sugar, and not much fibre, so it hits your body fast", already
// needed BOTH halves in one sentence to say anything useful.
//
// It was also actively duplicating. A high-sugar, low-fibre product with no
// refined starch printed the fibre finding TWICE, once per section:
//   [sugar]       High in sugar (about 14 teaspoons per 100g), and not much fibre...
//   [blood_sugar] Only 0.8g fibre per 100g
// There was already a guard against that doubling (see bloodSugarFacts' own
// refined-starch check) — it just couldn't see across the section boundary.
// Merging made it one place, and the guard now covers both cases.
export const SECTION = { BLOOD_SUGAR: 'blood_sugar', FAT: 'fat', PROCESSING: 'processing', SALT: 'salt' };
export const SEVERITY = { RED: 'RED', MAYBE: 'MAYBE', GREEN: 'GREEN' };

// footnoteGroup id → the attribute vocabulary this file (and eventually
// panel display) actually reads. Older mechanism bridged onto the newer
// one, not replaced — see the file header.
const FOOTNOTE_GROUP_BRIDGE = {
  seed_oil: 'seed_oil',
  color: 'dye',
  sweetener: 'sweetener',
  preservative: 'preservative',
  flavor_enhancer: 'flavour_enhancer',
  antioxidant: 'antioxidant',
};

// The full set of attributes an ingredient carries, from whichever
// mechanism names it — attributes/aliasAttributes ∪ the footnoteGroup
// bridge above. aliasAttributes intentionally not consulted here: it's
// keyed by literal alias STRING (e.g. "potato starch"), and retagged
// ingredients only carry a resolved tag id, not which alias string matched
// — the same information retagAgainstWatchlist's own output already
// discards. Recovering it would mean re-running findTagByAlias here, a
// second tagging pass this function has no reason to own.
// `name` is optional and only used to check `aliasAttributes` — a tag-id-
// keyed lookup would miss it entirely, since aliasAttributes is keyed by
// the literal alias STRING that matched (e.g. ghee_butter_cream's own
// `attributes` is empty; `aliasAttributes: { ghee: ['stable_fat'] }` is
// where "ghee is a stable fat" actually lives). retagAgainstWatchlist's
// output only carries the ingredient's raw name and resolved tag id, never
// which alias matched — so this re-derives it with the same whole-word
// containment check findTagByAlias already used to resolve the tag in the
// first place, not a new or looser source of ambiguity.
function attributesOf(tagId, name) {
  const tag = TAGS[tagId];
  if (!tag) return new Set();
  const attrs = new Set(tag.attributes || []);
  const bridged = FOOTNOTE_GROUP_BRIDGE[tag.footnoteGroup];
  if (bridged) attrs.add(bridged);
  if (name && tag.aliasAttributes) {
    const lower = name.toLowerCase();
    for (const [alias, aliasAttrs] of Object.entries(tag.aliasAttributes)) {
      if (new RegExp(`\\b${alias.toLowerCase()}\\b`).test(lower)) {
        for (const a of aliasAttrs) attrs.add(a);
      }
    }
  }
  return attrs;
}

// Ingredients carrying a given attribute, in list order. Each entry keeps
// the ingredient's own name (for evidence / naming) and tag id.
//
// Confidence-gated (2026-08-22, live-bug sweep — see verdict-eval.js's own
// gates on the notable/allergenMap/cautions collectors for the finding this
// mirrors: a Brave-web-sourced scan paired the display name "Powdered
// sugar" with a guessed `potato` tag). This function had the identical gap
// for the panel — an unconfirmed model guess could drive a stated fact like
// "this is a whole food" or "has added sugar" purely because SOME tag
// happened to attach to the name, with no confidence check at all. A
// low-confidence model tag is excluded the same way MODEL_VERDICT_CONFIDENCE
// already excludes one everywhere else; a confident dictionary or model tag
// is untouched.
function withAttribute(ingredients, attribute) {
  return (ingredients || []).filter((i) => {
    if (!i.tag) return false;
    if (i.source === 'model' && (typeof i.confidence !== 'number' || i.confidence < MODEL_VERDICT_CONFIDENCE)) return false;
    return attributesOf(i.tag, i.name).has(attribute);
  });
}

function fact({ ruleId, section, attribute, severity, reasonType, text, evidence, confidence, basis, rank, btwText }) {
  // btwText (2026-08-16, build step 11) — the SAME fact worded for the
  // one-line Btw teaser, or absent when this fact is not Btw-eligible.
  //
  // Eligibility is deliberately NOT "any fact that fired". §"Btw has its
  // own, higher bar": the panel's own HIGH thresholds are tuned for explain
  // more, where the reader already asked for detail, and most packaged
  // snacks clear them — ranking straight off those would put a line on
  // nearly every product. Only facts clearing the MEASURED bars (BTW_BAR /
  // SALT_BANDS, backtested on 599 real products) set this.
  //
  // Lowercase initial, no trailing context: the caller renders it as
  // `Btw, ${text}` — a capital mid-sentence after a comma was a real
  // shipped bug in the function this replaces.
  return { ruleId, section, attribute, severity, reasonType, text, evidence, confidence, basis, rank, btwText: btwText || null };
}

// ── Pillar 2 — Fat ───────────────────────────────────────────────────────
function transFatFacts(ingredients) {
  const hits = withAttribute(ingredients, 'trans_fat');
  if (!hits.length) return [];
  // "Any amount. No safe level" (§ clinical order, rank 1) — no threshold,
  // presence alone qualifies.
  return [fact({
    ruleId: 'FAT-TRANS', section: SECTION.FAT, attribute: 'trans_fat',
    severity: SEVERITY.RED, reasonType: 'MODERATE_CONCERN', rank: 1,
    text: `Contains ${shortNotableName(hits[0].name).toLowerCase()} — that means trans fat, the worst kind.`,
    evidence: { ingredient: hits[0].name, tag: hits[0].tag, source: 'dictionary' },
    confidence: 'HIGH', basis: 'ingredient',
    // Btw-eligible at ANY amount, and the one fact here with no measured
    // bar to clear — §clinical order rank 1: "no safe level; WHO wants it
    // eliminated". It had no historical Btw bar because it wasn't a Btw
    // candidate before this step; it needs none.
    btwText: `this has ${shortNotableName(hits[0].name).toLowerCase()} — that means trans fat.`,
  })];
}

function seedOilPositionFact(ingredients) {
  const hits = withAttribute(ingredients, 'seed_oil');
  if (!hits.length) return [];
  const positioned = hits.find((i) => i.bucket === POSITION_BUCKET.PRIMARY);
  const named = positioned || hits[0];
  const hasPosition = named.position != null;
  return [fact({
    ruleId: 'FAT-SEED-OIL', section: SECTION.FAT, attribute: 'seed_oil',
    severity: positioned ? SEVERITY.MAYBE : SEVERITY.GREEN, reasonType: 'MODERATE_CONCERN', rank: 5,
    text: positioned
      ? `${shortNotableName(named.name)} in the top 3 — a processed seed oil.`
      : `Contains ${shortNotableName(named.name).toLowerCase()} — a processed seed oil.`,
    evidence: hasPosition
      ? { ingredient: named.name, position: named.position, bucket: named.bucket, tag: named.tag }
      : { ingredient: named.name, tag: named.tag, source: 'dictionary' },
    confidence: hasPosition ? 'HIGH' : 'MEDIUM', basis: hasPosition ? 'position' : 'ingredient',
  })];
}

// Palm oil (2026-08-16, build step 10 finding) — carries no `stable_fat`
// (this file reserves that framing for oils described as a GOOD stable fat
// — EVOO, coconut, ghee) and no `seed_oil` (pressed from the fruit, not the
// seed). Matches the spec's own worked FAT-section example exactly: "Palm
// oil in the top 3 — high in saturated fat" when positioned, a plainer
// naming otherwise. MAYBE, not GREEN, when not positioned — unlike seed
// oil's "evidence is contested, no health claim attached" framing, palm
// oil's saturated-fat content is an established measured fact, not a
// contested one, so a neutral GREEN here would be a false reassurance.
function palmOilFact(ingredients) {
  const hits = withAttribute(ingredients, 'palm_oil');
  if (!hits.length) return [];
  const positioned = hits.find((i) => i.bucket === POSITION_BUCKET.PRIMARY);
  const named = positioned || hits[0];
  const hasPosition = named.position != null;
  return [fact({
    ruleId: 'FAT-PALM-OIL', section: SECTION.FAT, attribute: 'palm_oil',
    severity: positioned ? SEVERITY.RED : SEVERITY.MAYBE, reasonType: 'MODERATE_CONCERN', rank: 5,
    text: positioned
      ? `${shortNotableName(named.name)} in the top 3 — high in the hard kind of fat.`
      : `Contains ${shortNotableName(named.name).toLowerCase()} — high in the hard kind of fat.`,
    evidence: hasPosition
      ? { ingredient: named.name, position: named.position, bucket: named.bucket, tag: named.tag }
      : { ingredient: named.name, tag: named.tag, source: 'dictionary' },
    confidence: hasPosition ? 'HIGH' : 'MEDIUM', basis: hasPosition ? 'position' : 'ingredient',
  })];
}

// Ghee/coconut oil are `stable_fat` AND drive the saturated-fat number —
// §"line rule 3b": both facts are true but must not both print. When
// satfat is high, name the stable-fat ingredient IN the satfat line and
// suppress the separate GREEN stable_fat fact for that ingredient.
function fatFacts(ingredients, nutriments, isLiquid) {
  const out = [...transFatFacts(ingredients), ...seedOilPositionFact(ingredients), ...palmOilFact(ingredients)];

  const stableFatHits = withAttribute(ingredients, 'stable_fat');
  const omega3Hits = withAttribute(ingredients, 'omega3');

  const HIGH = isLiquid ? HIGH_LIQUID : HIGH_SOLID;
  const satfat = nutriments?.satfat;
  const satfatHigh = typeof satfat === 'number' && satfat > HIGH.satfat;

  if (satfatHigh) {
    const namedFat = stableFatHits[0];
    // The multiple, spelled in words — restored 2026-08-16 (build step 11
    // found the gap; see the matching note in sugarFacts above). No spoon
    // measure exists for fat, so the multiple is the only unit that lets a
    // reader compare the amount to the bar without doing arithmetic.
    const times = plainMultiple(satfat, HIGH.satfat);
    // Named ONCE, in kitchen terms — the section header already says
    // "FAT" but the line itself says "saturated fat", so this states what
    // that actually means without the reader having to already know.
    // Shortened 2026-08-21 (ELI5 pass) — dropped "which is what most Indian
    // snacks are fried in": true, but a second clause the reader has to
    // hold onto before reaching the actual number. The multiple now reads
    // as its own sentence ("About three times that.") instead of a
    // trailing comma fragment.
    const gloss = 'the kind in ghee, coconut and palm oil';
    out.push(fact({
      ruleId: 'FAT-SATFAT', section: SECTION.FAT, attribute: 'satfat',
      severity: SEVERITY.RED, reasonType: 'MODERATE_CONCERN', rank: 5,
      text: namedFat
        ? `High in the hard kind of fat — mostly from ${shortNotableName(namedFat.name).toLowerCase()}.`
        : `High in the hard kind of fat — ${gloss}.${times ? ` ${times.charAt(0).toUpperCase()}${times.slice(1)}.` : ''}`,
      evidence: { field: 'satfat_100g', value: satfat, threshold: HIGH.satfat, source: 'nutriments' },
      confidence: 'HIGH', basis: 'per_100g',
      // The measured bar (33g/100g, fired on 0.8% of 599 products), NOT
      // the HIGH threshold this fact itself fires on (5g) — "a third of
      // this is fat" has to be literally true of the packet.
      btwText: satfat >= BTW_BAR.satfat ? 'a third of this is fat.' : null,
    }));
    // 3b: the stable_fat ingredient just named in the RED line above does
    // not also get its own GREEN. Any OTHER stable_fat ingredient still can.
    for (const hit of stableFatHits) {
      if (hit === namedFat) continue;
      out.push(stableFatGreen(hit));
    }
  } else {
    for (const hit of stableFatHits) out.push(stableFatGreen(hit));
  }

  for (const hit of omega3Hits) {
    out.push(fact({
      ruleId: 'FAT-OMEGA3', section: SECTION.FAT, attribute: 'omega3',
      severity: SEVERITY.GREEN, reasonType: 'MODERATE_CONCERN', rank: 7,
      text: `Contains ${shortNotableName(hit.name).toLowerCase()} — a source of omega-3.`,
      evidence: { ingredient: hit.name, tag: hit.tag, source: 'dictionary' },
      confidence: 'MEDIUM', basis: 'ingredient',
      btwText: `this has ${shortNotableName(hit.name).toLowerCase()}, a real source of omega-3.`,
    }));
  }

  if (!satfatHigh && satfat != null && !stableFatHits.length) {
    out.push(fact({
      ruleId: 'FAT-SATFAT-OK', section: SECTION.FAT, attribute: 'satfat',
      severity: SEVERITY.GREEN, reasonType: 'MODERATE_CONCERN', rank: 7,
      text: 'No trans fat.',
      evidence: { field: 'satfat_100g', value: satfat, threshold: HIGH.satfat, source: 'nutriments' },
      confidence: 'MEDIUM', basis: 'per_100g',
      btwText: 'there\'s no trans fat in this one.',
    }));
  }

  return out;
}

function stableFatGreen(hit) {
  return fact({
    ruleId: 'FAT-STABLE', section: SECTION.FAT, attribute: 'stable_fat',
    severity: SEVERITY.GREEN, reasonType: 'MODERATE_CONCERN', rank: 7,
    text: `${shortNotableName(hit.name)} — a good fat, not a processed seed oil.`,
    evidence: { ingredient: hit.name, tag: hit.tag, source: 'dictionary' },
    confidence: 'MEDIUM', basis: 'ingredient',
    btwText: `the fat here is ${shortNotableName(hit.name).toLowerCase()}, not a refined seed oil.`,
  });
}

// ── Pillar 1 — Blood sugar & sugar ──────────────────────────────────────
function sugarFacts(ingredients, nutriments, isLiquid) {
  const out = [];
  const HIGH = isLiquid ? HIGH_LIQUID : HIGH_SOLID;
  const sugars = nutriments?.sugars;
  const fiber = nutriments?.fiber;
  const sugarsHigh = typeof sugars === 'number' && sugars > HIGH.sugars;
  const fiberLow = typeof fiber === 'number' && fiber < LOW_FIBER_SOLID;
  const fiberKnown = fiber != null;

  const addedSugarHits = withAttribute(ingredients, 'added_sugar');

  // §"Saying the number in a way a person can act on" — restored 2026-08-16
  // (build step 11 found the gap: panel-facts.js's own sugar facts, built
  // in step 9, never carried this discipline over from the old
  // nutrientSection at all). Teaspoons, not grams — "62g" means nothing to
  // someone holding a packet; "about 8 teaspoons" is checkable against the
  // spoon drawer. Only shown when it rounds to something worth saying (2+;
  // teaspoons() itself returns null for a non-sugar nutrient, unused here).
  const sugarTsp = sugarsHigh ? teaspoons('sugars', sugars) : null;
  // Em-dash wrapped, not parens (2026-08-21 ELI5 pass) — "in every 100g",
  // not "per 100g" (lab phrasing). `tspClause` degrades to '' exactly as
  // before when there's nothing worth saying in spoons.
  const tspFragment = sugarTsp >= 2 ? `about ${sugarTsp} teaspoons in every 100g` : null;
  const tspClause = tspFragment ? ` — ${tspFragment} —` : '';

  if (sugarsHigh && fiberKnown && fiberLow) {
    out.push(fact({
      ruleId: 'SUGAR-NO-FIBRE', section: SECTION.BLOOD_SUGAR, attribute: 'added_sugar',
      severity: SEVERITY.RED, reasonType: 'MODERATE_CONCERN', rank: 2,
      text: `High in sugar${tspClause} and no fibre to slow it.`,
      evidence: { field: 'sugars_100g', value: sugars, threshold: HIGH.sugars, source: 'nutriments' },
      confidence: 'HIGH', basis: 'per_100g',
      // Gated on BTW_BAR.sugars, same as SUGAR-HIGH/SUGAR-WITH-FIBRE below
      // — changed 2026-08-16 (build step 13's own re-measurement). Used to
      // fire at just the ordinary bar, on the documented reasoning that
      // requiring BOTH high sugar AND low fibre would make it rarer than
      // either alone — that was a guess, never measured, and the 2026-08-16
      // OFF re-sample proved it wrong: this was the single largest
      // contributor to the Btw rate (~11%, more than every other RED/MAYBE
      // fact combined), because low fibre and high sugar are CORRELATED in
      // packaged snacks, not independent — requiring both barely thins the
      // ordinary-bar population at all. Now genuinely rare, like its
      // siblings.
      btwText: sugars >= BTW_BAR.sugars ? 'this is mostly sugar with little fibre, so it hits your body fast.' : null,
    }));
  } else if (sugarsHigh && fiberKnown && !fiberLow) {
    out.push(fact({
      ruleId: 'SUGAR-WITH-FIBRE', section: SECTION.BLOOD_SUGAR, attribute: 'added_sugar',
      severity: SEVERITY.MAYBE, reasonType: 'MODERATE_CONCERN', rank: 3,
      text: `High in sugar${tspClause} but some fibre to slow it.`,
      evidence: { field: 'sugars_100g', value: sugars, threshold: HIGH.sugars, source: 'nutriments' },
      confidence: 'HIGH', basis: 'per_100g',
      btwText: sugars >= BTW_BAR.sugars ? 'over half of this is sugar.' : null,
    }));
  } else if (sugarsHigh) {
    // The bar, in the SAME unit as the amount — "high starts at 5
    // teaspoons; this has about three times that" is a comparison a reader
    // can do in their head. "62g vs. 21g" is not, even though both are
    // true; see this file's own historical note on why that shipped wrong
    // once already (nutrition-claims.js's teaspoons/plainMultiple header).
    const bar = teaspoons('sugars', HIGH.sugars);
    const times = plainMultiple(sugars, HIGH.sugars);
    out.push(fact({
      ruleId: 'SUGAR-HIGH', section: SECTION.BLOOD_SUGAR, attribute: 'added_sugar',
      severity: SEVERITY.RED, reasonType: 'MODERATE_CONCERN', rank: 3,
      text: times
        ? `High in sugar${tspClause.replace(/ —$/, '.')} "High" starts at ${bar} teaspoons — this has ${times}.`
        : `High in sugar${tspClause.replace(/ —$/, '.')}`,
      evidence: { field: 'sugars_100g', value: sugars, threshold: HIGH.sugars, source: 'nutriments' },
      confidence: 'HIGH', basis: 'per_100g',
      // 50g/100g, the measured bar (3.2% of 599 products) — not the 21g
      // HIGH threshold this fact fires on. "Over half" must be true.
      btwText: sugars >= BTW_BAR.sugars ? 'over half of this is sugar.' : null,
    }));
  } else if (sugars != null && sugars <= HIGH.sugars && addedSugarHits.length) {
    // Not high enough to flag on its own, but the sweetener is still named —
    // "sweetened with jaggery — still sugar" per §Pillar 1's worked example.
    // No fact at all when nothing is notable — silence, never padding.
    out.push(fact({
      ruleId: 'SUGAR-OK', section: SECTION.BLOOD_SUGAR, attribute: 'added_sugar',
      severity: SEVERITY.GREEN, reasonType: 'MODERATE_CONCERN', rank: 7,
      text: `Sweetened with ${shortNotableName(addedSugarHits[0].name).toLowerCase()} — still sugar.`,
      evidence: { field: 'sugars_100g', value: sugars, threshold: HIGH.sugars, source: 'nutriments' },
      confidence: 'HIGH', basis: 'per_100g',
    }));
  }

  // Names the sweetener even when there's no nutrition panel to size it at
  // all. Only when nothing above already named this same ingredient.
  if (addedSugarHits.length && !out.some((f) => f.evidence?.ingredient === addedSugarHits[0].name)) {
    out.push(fact({
      ruleId: 'SUGAR-NAMED', section: SECTION.BLOOD_SUGAR, attribute: 'added_sugar',
      severity: SEVERITY.MAYBE, reasonType: 'MODERATE_CONCERN', rank: 3,
      text: `Sweetened with ${shortNotableName(addedSugarHits[0].name).toLowerCase()} — still sugar.`,
      evidence: { ingredient: addedSugarHits[0].name, tag: addedSugarHits[0].tag, source: 'dictionary' },
      confidence: 'HIGH', basis: 'ingredient',
    }));
  }

  return out;
}

// `sugarOut` — the facts sugarFacts() just produced for this SAME section
// (2026-08-17, the SUGAR→BLOOD_SUGAR merge). Passed in rather than
// recomputed so the low-fibre guard below can see whether the sugar half of
// the section already reported the fibre finding.
function bloodSugarFacts(ingredients, nutriments, sugarOut = []) {
  const out = [];

  const refinedHits = withAttribute(ingredients, 'refined_starch');
  if (refinedHits.length) {
    const positioned = refinedHits.find((i) => i.bucket === POSITION_BUCKET.PRIMARY);
    const named = positioned || refinedHits[0];
    out.push(fact({
      ruleId: 'BLOODSUGAR-REFINED-STARCH', section: SECTION.BLOOD_SUGAR, attribute: 'refined_starch',
      severity: positioned ? SEVERITY.RED : SEVERITY.MAYBE, reasonType: 'MODERATE_CONCERN', rank: 6,
      // Un-positioned branch generalised, not copied verbatim from the
      // spec's maida-specific example ("white flour with the good part
      // taken out") — this fires for ANY refined_starch ingredient (white
      // rice, cornstarch, ...), not just maida, so a wheat-specific gloss
      // would be wrong most of the time it fires. Matches the sibling
      // positioned branch's own wording instead ("fibre stripped out").
      text: positioned
        ? `Mostly ${shortNotableName(named.name).toLowerCase()} — fibre stripped out.`
        : `Contains ${shortNotableName(named.name).toLowerCase()} — with the fibre stripped out.`,
      evidence: named.position != null
        ? { ingredient: named.name, position: named.position, bucket: named.bucket, tag: named.tag }
        : { ingredient: named.name, tag: named.tag, source: 'dictionary' },
      confidence: named.position != null ? 'HIGH' : 'MEDIUM', basis: named.position != null ? 'position' : 'ingredient',
    }));
  }

  const wholeGrainHits = withAttribute(ingredients, 'whole_grain');
  if (wholeGrainHits.length) {
    out.push(fact({
      ruleId: 'BLOODSUGAR-WHOLE-GRAIN', section: SECTION.BLOOD_SUGAR, attribute: 'whole_grain',
      severity: SEVERITY.GREEN, reasonType: 'MODERATE_CONCERN', rank: 7,
      text: `Contains ${shortNotableName(wholeGrainHits[0].name).toLowerCase()} — a whole grain.`,
      evidence: { ingredient: wholeGrainHits[0].name, tag: wholeGrainHits[0].tag, source: 'dictionary' },
      confidence: 'MEDIUM', basis: 'ingredient',
      // §"On ✅ the same cap applies to 🟢 lines, strongest first" names
      // "whole grains" explicitly.
      btwText: `this has ${shortNotableName(wholeGrainHits[0].name).toLowerCase()}, a whole grain.`,
    }));
  }

  const pseudoFibreHits = withAttribute(ingredients, 'pseudo_fibre');
  if (pseudoFibreHits.length) {
    out.push(fact({
      ruleId: 'BLOODSUGAR-PSEUDO-FIBRE', section: SECTION.BLOOD_SUGAR, attribute: 'pseudo_fibre',
      severity: SEVERITY.MAYBE, reasonType: 'MODERATE_CONCERN', rank: 6,
      text: `Contains ${shortNotableName(pseudoFibreHits[0].name).toLowerCase()} — a lab-made fibre, not from whole food.`,
      evidence: { ingredient: pseudoFibreHits[0].name, tag: pseudoFibreHits[0].tag, source: 'dictionary' },
      confidence: 'MEDIUM', basis: 'ingredient',
    }));
  }

  // fibreCarbRatio() (nutrition-claims.js, build step 8) is NOT consumed
  // here — this uses the same plain LOW_FIBER_SOLID threshold evaluateClaims
  // already applies elsewhere in the app. Wiring in the ratio for a genuine
  // sugar 2×2 read is real, deferred work — see this step's retrospective.
  //
  // Two ways the fibre finding can already have been said, and this line
  // stands down for both (the second added 2026-08-17 with the SUGAR merge —
  // it was a live duplicate before then, invisible only because the two
  // facts rendered under different section headers):
  //   "Mostly maida — fibre stripped out"                   (RED refined starch)
  //   "High in sugar ..., and not much fibre, so it hits your body fast"
  const fibreAlreadySaid = out.some((f) => f.ruleId === 'BLOODSUGAR-REFINED-STARCH' && f.severity === SEVERITY.RED)
    || sugarOut.some((f) => f.ruleId === 'SUGAR-NO-FIBRE');
  const fiber = nutriments?.fiber;
  if (typeof fiber === 'number' && fiber < LOW_FIBER_SOLID && !fibreAlreadySaid) {
    out.push(fact({
      ruleId: 'BLOODSUGAR-LOW-FIBRE', section: SECTION.BLOOD_SUGAR, attribute: 'fiber',
      severity: SEVERITY.MAYBE, reasonType: 'MODERATE_CONCERN', rank: 6,
      text: `Almost no fibre — ${fiber}g in every 100g.`,
      evidence: { field: 'fiber_100g', value: fiber, threshold: LOW_FIBER_SOLID, source: 'nutriments' },
      confidence: 'HIGH', basis: 'per_100g',
    }));
  }

  return out;
}

// ── Salt (Priority 3) — its own explain-more section, not folded into
// PROCESSING ───────────────────────────────────────────────────────────
//
// Confirmed 2026-08-16: the LIVE product already treats salt as its own,
// separately-headed topic — verdict.js's nutrientSection renders a
// standalone `*The salt*` header today, with its own voice (no teaspoon
// math, no bar comparison, just the WHO daily-limit sentence), never
// grouped with additives. A PROCESSING placement would have contradicted
// that existing voice for no reason. `evaluateClaims`'s own sodium claim
// text is reused for the per-100g case rather than re-worded here —
// "about half a day's salt in every 100g" is the phrase this app has
// already spoken to users for a while; inventing a second version of it
// would be exactly the kind of drift this file's own header warns about.
//
// NOT `saltDayWords`/the old per-100g bands from the Btw line. The salt Btw
// trigger (build step 13, 2026-08-16, re-measured against the FDA's own
// definition rather than the 599-product backtest — see
// docs/INGREDIENT_ENGINE_SPEC.md's build-order retrospective) is now the
// FDA "high sodium" nutrient-content-claim threshold, 21 CFR 101.54(dd)(1):
// >=20% of the Daily Value per LABELED SERVING. Sodium's DV is 2300mg
// (21 CFR 101.9), so the trigger is a flat 460mg/serving — this is the
// ONLY salt Btw trigger; there is no per-100g band and no isLiquid special
// case anymore. It needs OFF's own serving-size sodium figure
// (nutrition-claims.js's `sodiumServingMg`, derived from OFF's
// sodium_serving/salt_serving — themselves computed by OFF from the
// product's stated serving_size, not parsed here). When OFF has no
// serving-size data for a product (~39% of products in the 2026-08-16
// re-sample), this returns null — deliberately no per-100g fallback, since
// a nutrient-content claim FDA defines strictly per serving would
// misrepresent the product if estimated from a bulk figure instead.
const SODIUM_DV_MG = 2300;
const HIGH_SODIUM_MG_PER_SERVING = SODIUM_DV_MG * 0.20; // 460mg
function saltBtwText(sodiumServingMg) {
  if (typeof sodiumServingMg !== 'number') return null;
  if (sodiumServingMg < HIGH_SODIUM_MG_PER_SERVING) return null;
  const pctDv = Math.round((sodiumServingMg / SODIUM_DV_MG) * 100);
  return `one serving of this has about ${pctDv}% of a day's sodium.`;
}

function saltFacts(ingredients, nutriments, isLiquid) {
  const sodiumTriggerHits = withAttribute(ingredients, 'sodium_trigger');
  if (sodiumTriggerHits.length) {
    // No per-100g number paired with this — §Priority 3: per-100g is
    // meaningless on condiments eaten by the gram, so the ingredient name
    // alone is the honest signal here, not a number that would mislead.
    return [fact({
      ruleId: 'SALT-TRIGGER', section: SECTION.SALT, attribute: 'sodium_trigger',
      severity: SEVERITY.RED, reasonType: 'MODERATE_CONCERN', rank: 4,
      text: `Contains ${shortNotableName(sodiumTriggerHits[0].name).toLowerCase()} — basically pure salt, a lot in a small pinch.`,
      evidence: { ingredient: sodiumTriggerHits[0].name, tag: sodiumTriggerHits[0].tag, source: 'dictionary' },
      confidence: 'HIGH', basis: 'ingredient',
    })];
  }

  const claim = evaluateClaims(nutriments, { isLiquid }).find((c) => c.nutrient === 'sodium');
  if (!claim) return [];
  // claim.text says "high in sodium (...)" — evaluateClaims' own generic
  // wording, shared across callers that DO say "sodium". The live
  // explain-more voice for this nutrient never says the word "sodium" to a
  // user (NUTRIENT_HEADER, verdict.js:1328, is "*The salt*"; its body says
  // "seriously salty", "salt for the day"). Keep evaluateClaims' number and
  // its saltDayWords phrasing — "about half a day's salt in every 100g" is
  // the reusable part — but say "salt", matching what this app has already
  // been telling users, not a second word for the same thing.
  const dayWords = claim.text.match(/\((.+)\)/)?.[1] || claim.text;
  return [fact({
    ruleId: 'SALT-HIGH', section: SECTION.SALT, attribute: 'sodium',
    severity: SEVERITY.RED, reasonType: 'MODERATE_CONCERN', rank: 4,
    // dayWords is "about half a day's salt in every 100g" (evaluateClaims'
    // saltDayWords + unit suffix) — reordered to "every 100g has about
    // half a day's salt" (2026-08-21 ELI5 pass, §6 SALT table). Strips the
    // trailing " in every ..." rather than assuming a fixed "about " prefix,
    // since the fraction word varies (a third/half/two-thirds/a full).
    text: `High in salt — every 100g has ${dayWords.replace(/ in every .+$/, '')}`,
    evidence: { field: 'sodium_100g', value: claim.value, threshold: claim.threshold, source: 'nutriments' },
    confidence: 'HIGH', basis: 'per_100g',
    btwText: saltBtwText(nutriments.sodiumServingMg),
  })];
}

// Verb-clause labels (2026-08-21 ELI5 pass, §6 PROCESSING table) — what the
// additive class DOES, not a jargon noun phrase ("an emulsifier" ->
// "keeps oil and water mixed"). Deliberately no article/plural agreement
// concern anymore: a verb clause reads the same whether one ingredient or
// three triggered it, unlike the old "a preservative"/"preservatives"
// noun form the pluralization branch below used to have to handle.
const NAME_ONLY_ATTRIBUTES = [
  ['preservative', 'PROCESSING-PRESERVATIVE', 'stops it going bad'],
  ['emulsifier', 'PROCESSING-EMULSIFIER', 'keeps oil and water mixed'],
  ['solvent', 'PROCESSING-SOLVENT', 'used to make it'],
  ['flavour_enhancer', 'PROCESSING-FLAVOUR-ENHANCER', 'makes it taste stronger'],
  ['dye', 'PROCESSING-DYE', 'a man-made colour'],
  ['antioxidant', 'PROCESSING-ANTIOXIDANT', 'keeps it fresh'],
];

function processingFacts(ingredients) {
  const out = [];

  for (const [attribute, ruleId, label] of NAME_ONLY_ATTRIBUTES) {
    const hits = withAttribute(ingredients, attribute);
    if (!hits.length) continue;
    // Name only, never characterise — §"Line rules" 3a. One fact per
    // attribute naming every distinct ingredient found, not one per hit.
    const names = [...new Set(hits.map((h) => h.name))];
    out.push(fact({
      ruleId, section: SECTION.PROCESSING, attribute,
      severity: SEVERITY.MAYBE, reasonType: 'MODERATE_CONCERN', rank: 7,
      // No more article/pluralization branch (2026-08-21) — the labels
      // are verb clauses now ("keeps oil and water mixed"), which need no
      // singular/plural agreement regardless of how many ingredients
      // triggered this fact. The bug this branch used to guard against
      // (fixed 2026-08-17: "a preservative" + "s" -> "a preservatives")
      // can't recur because there's no article/plural form to get wrong.
      text: `Contains ${names.join(', ')} — ${label}.`,
      evidence: { ingredients: names, tags: hits.map((h) => h.tag), source: 'dictionary' },
      confidence: 'HIGH', basis: 'ingredient',
    }));
  }

  // PROCESSING-FERMENTED REMOVED (2026-08-17). It never belonged in this
  // section: every other PROCESSING fact (preservative/emulsifier/solvent/
  // flavour_enhancer/dye/antioxidant) is a synthetic additive a shopper might
  // reasonably want flagged, and PROCESSING-COUNT only ever summed those six.
  // Fermentation is just how cheese, yogurt, kimchi and pickles are MADE —
  // grouping it with additive counts implied a relatedness that isn't there,
  // and it fired on a huge share of real products (any cheese/yogurt/pickle),
  // so it read as noise sitting right next to "No additives." — live
  // confusion this exact shape produced. The underlying `fermented`
  // attribute stays in watchlist.js (kimchi, milk_solids' aliasAttributes,
  // soy's miso/tempeh/tamari/natto, yeast_fermented's sauerkraut) — nothing
  // else currently reads it, but it costs nothing to leave as data, and nuking
  // it would be a bigger, riskier diff than removing the one caller.

  return out;
}

// Additive count — §"Additives & processing": count of tags carrying an
// additive attribute, excluding nutrient_fortification (no tag carries that
// attribute yet, so the exclusion is currently a no-op, kept for when one
// does). Always fires — "no threshold, print the number" per Priority 3.
const ADDITIVE_ATTRIBUTES = ['preservative', 'emulsifier', 'solvent', 'flavour_enhancer', 'dye', 'antioxidant'];
function countFacts(ingredients) {
  // Confidence-gated (2026-08-22) — the same hand-rolled tag+attribute check
  // withAttribute above now gates, duplicated here rather than shared
  // because this one also needs the raw count, not the ingredient list.
  // Without this, an unconfirmed model guess could inflate "N additives" —
  // a number stated as fact — off a mismatched tag.
  const isConfident = (i) => i.source !== 'model' || (typeof i.confidence === 'number' && i.confidence >= MODEL_VERDICT_CONFIDENCE);
  // `derived` entries are extra TAGS pulled out of a bracketed item's
  // sub-ingredients (B24, ingredient-tagging.js) — they carry a real concern
  // for the verdict but they are not separate lines on the label. Both numbers
  // here are spoken to the user as fact ("0 of the 5 ingredients are
  // factory-made"), so they must count what is printed on the packet.
  const printed = (ingredients || []).filter((i) => !i.derived);
  const additiveCount = printed
    .filter((i) => i.tag && isConfident(i) && [...attributesOf(i.tag, i.name)].some((a) => ADDITIVE_ATTRIBUTES.includes(a) && a !== 'nutrient_fortification'))
    .length;
  const total = printed.length;
  return {
    counts: { ingredients: total, additives: additiveCount },
    fact: fact({
      ruleId: 'PROCESSING-COUNT', section: SECTION.PROCESSING, attribute: null,
      // GREEN at zero (2026-08-16, build step 11): "0 additives out of 8
      // ingredients" is good news, and rendering it 🟡 alongside genuine
      // concerns said the opposite. §"On ✅ the same cap applies to 🟢
      // lines, strongest first" names "no additives at all" as the
      // STRONGEST reassurance available, so it also has to be reachable as
      // a Btw line — a ✅ can carry no other kind.
      severity: additiveCount === 0 && total > 0 ? SEVERITY.GREEN : SEVERITY.MAYBE,
      reasonType: 'MODERATE_CONCERN', rank: 7,
      text: `${additiveCount} of the ${total} ingredient${total === 1 ? '' : 's'} ${additiveCount === 1 ? 'is' : 'are'} factory-made.`,
      evidence: { additiveCount, total },
      confidence: 'HIGH', basis: 'count',
      btwText: additiveCount === 0 && total > 0 ? 'no additives or preservatives in this one.' : null,
    }),
  };
}

const SEVERITY_ORDER = { RED: 0, MAYBE: 1, GREEN: 2 };

// §"Suppressed for a genuinely SINGLE-ingredient product" — build step 12
// reconciling the guard rebuild-food.js's productClaims already had
// ("Sugar -> high in sugar" and "Ghee -> high in saturated fat" are true
// and useless: the product name already says it") with this file's richer
// fact model, which didn't exist when that guard was written.
//
// Deliberately narrower than the old guard, not a straight port of it: the
// old mechanism ONLY ever produced nutrition-THRESHOLD claims (a measured
// number compared to a bar), so suppressing "everything" and suppressing
// "the tautological part" were the same thing by construction. This file
// also produces INGREDIENT-naming facts (`basis: 'ingredient'`/`'position'`)
// and the additive/ingredient COUNT (`basis: 'count'`), and those are NOT
// tautological on a single-ingredient product — "Contains vanaspati, a
// source of trans fat" tells a reader what "vanaspati" MEANS, which the
// product's own name does not, and "0 additives out of 1 ingredient" is a
// purity confirmation a name alone can't make either. Suppressing those
// too would silence real information for no reason beyond "the old code
// suppressed everything here". Only `basis === 'per_100g'` facts — a
// measured number restating what the product's own name already implies —
// are dropped.
const SUPPRESS_ON_SINGLE_INGREDIENT_BASIS = 'per_100g';

/**
 * Pure. ingredients: [{name, tag, position?, bucket?}]; nutriments: the
 * normalizeOff/normalizeUsda shape; isLiquid: bool; singleIngredient: bool
 * (build step 12) — true when the LABEL itself named exactly one
 * ingredient, drops every nutrition-threshold fact (see note above).
 * Returns { facts, counts, sources }, facts ranked by the clinical order
 * (§"How the fact is chosen"), severity as tie-break within a rank. Does
 * NOT apply the Btw-line's own higher eligibility bar — that's step 11,
 * layered on top of this ranking, not part of computing it.
 */
export function computePanelFacts({ ingredients, nutriments, isLiquid, singleIngredient } = {}) {
  const ings = ingredients || [];
  const nuts = nutriments || {};

  const { counts, fact: countFact } = countFacts(ings);

  // sugarFacts and bloodSugarFacts both feed the ONE blood-sugar section now
  // (2026-08-17). sugarFacts' output is threaded into bloodSugarFacts so its
  // low-fibre line can stand down when the sugar line already said it.
  const sugarOut = sugarFacts(ings, nuts, isLiquid);

  let facts = [
    ...sugarOut,
    ...bloodSugarFacts(ings, nuts, sugarOut),
    ...fatFacts(ings, nuts, isLiquid),
    ...processingFacts(ings),
    ...saltFacts(ings, nuts, isLiquid),
    countFact,
  ].sort((a, b) => (a.rank - b.rank) || (SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]));

  if (singleIngredient) {
    facts = facts.filter((f) => f.basis !== SUPPRESS_ON_SINGLE_INGREDIENT_BASIS);
  }

  const sources = [];
  if (facts.some((f) => f.basis === 'per_100g')) sources.push('FSSAI', 'FSA');

  return { facts, counts, sources };
}
