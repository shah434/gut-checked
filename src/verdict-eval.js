// ============================================
// verdict-eval.js — the verdict brain (F2, PRD P1-22, P1-23, P1-24, P1-45,
// P1-82). Pure logic: tagged ingredients + a resolved profile → the structured
// verdict object that renderVerdict() consumes. No I/O, no model calls.
//
// The judgment lives here; the wording lives in verdict.js. This module never
// produces user-facing prose — it decides verdict/deciding/cautions/notable and
// hands them to the renderer.
//
// INPUT CONTRACT
//   taggedIngredients — retagAgainstWatchlist() output:
//     [{ name, tag|null, confidence, source: 'dictionary'|'model'|null, conflict }]
//   profile — effectiveRestrictions() output (built in F2 #3b):
//     { hasProfile, profileLabel, restrictions, overrides }
//       hasProfile   — false ⇒ disclosure mode (no diet set)
//       profileLabel — receipt string ("Vegan, Nut allergy") | null
//       profileParts — same entries tagged identity|avoid, for the
//         "Checked as: Vegan · no peanut" line (verdict.js)
//       restrictions — [{ category, label, violatingTags: string[] }]
//                       violatingTags = the tag ids this restriction forbids,
//                       already resolved for strictness/overrides upstream
//       overrides    — { [tagId]: 'allow' | 'block' } (ingredient_overrides)
//
// OUTPUT: an object ready to spread into renderVerdict() (the caller adds
// productName + hint).
// ============================================

import { TAGS, TIERS, VEG_STATUS } from './watchlist.js';
import { ALLERGY_PRIORITY } from './ask-queue.js';
import { CATEGORY_RULE_PREFIX } from './profile-edit.js';
import { shortNotableName } from './utils.js';
import { scanSuggestsTradition } from './tradition-ask.js';

// Shared with rebuild-food.js's second-photo build (2026-08-16) — the exact
// substring the coverage.insufficient reason text below is built from, and
// the same substring rebuild-food.js checks a user's history_1_a against to
// recognize a follow-up photo as a reply to THIS ask, not a fresh scan. ONE
// definition, so the copy and the detection can never silently drift apart.
export const COVERAGE_INSUFFICIENT_MARKER = "couldn't read the whole label";

// A restriction's `category` back to the rule id profile-edit.js writes and
// reads (rule_added_at, rule_first_hit_baseline): a personal tag rule is
// `tag:${id}` on the restriction but the BARE tag id as a rule id; a
// confirmed category is the bare category id on the restriction but
// `category:${id}` as a rule id. Two different prefix conventions meeting at
// this one seam — see profiles.js's effectiveRestrictions (the `tag:` side)
// and profile-edit.js's categoryRuleId (the `category:` side).
//
// Returns null for a restriction with no id to give (there is none today,
// but a defensive null is cheaper than a crash if one is ever added).
function ruleIdForRestriction(restriction) {
  const cat = restriction?.category;
  if (typeof cat !== 'string' || !cat) return null;
  return cat.startsWith('tag:') ? cat.slice(4) : `${CATEGORY_RULE_PREFIX}${cat}`;
}

// Categories a disclosure-mode scan surfaces, and how each notable line reads.
// Order itself is applied by verdict.js orderNotable(); this only maps a hit
// category → its human label for the "• Gluten: contains wheat" line.
// 'onion_garlic_potato' is keyed off tag.notableGroup (below), not
// tag.category — a disclosure-only grouping, decoupled from the
// jain/baps category graph (2026-07-23, NONG retirement): onion/garlic/
// potato still get ONE shared disclosure bullet, but that grouping no
// longer implies a selectable "no onion-garlic" identity or feeds
// allTriggersForCategory/discriminators the way tag.category does.
const NOTABLE_LABEL = {
  gluten_free: 'Gluten',
  peanut: 'Peanut',
  tree_nut: 'Tree nut',
  sesame: 'Sesame',
  soy: 'Soy',
  shellfish: 'Shellfish',
  onion_garlic_potato: 'Onion/Garlic/Potato',
  eggless: 'Egg',
  dairy_free: 'Dairy',
};

// Is this tag an allergy-tier concern (drives the P1-29b self-check line)?
function isAllergyTag(tagId) {
  const t = TAGS[tagId];
  return !!t && t.tier === TIERS.ALLERGY;
}

// Is this RESTRICTION a declared allergy — as opposed to a diet?
//
// Deliberately NOT isAllergyTag: TIERS.ALLERGY is broad (it covers meat, egg,
// dairy and gluten), and a vegetarian is not someone who goes to hospital over
// a trace of gelatin. ALLERGY_PRIORITY is the app's existing definition of a
// declared allergy — the five that are both a tag id and a category id, stored
// as the category by promoteToCategoryRule — so reuse it rather than writing a
// second opinion about what counts.
//
// eggless/dairy_free/gluten_free are deliberately NOT here: the category can't
// tell an allergy apart from a diet (a vegan and a dairy-allergic user hold the
// identical `dairy_free`), so escalating them would silently harden a diet
// preference into a safety rule for everyone who holds it.
function isAllergyRestriction(restriction) {
  return ALLERGY_PRIORITY.includes(restriction?.category);
}

// Confidence at/above which a MODEL-tagged NON-allergen ingredient may drive a
// hard ✅/❌ instead of being capped at ❓. The model reliably knows "cheddar is
// dairy," so blanket-capping every model tag at ❓ (the original P1-82) was too
// conservative and pushed the alias dictionary to chase completeness. We trust
// the model for the low-stakes majority and keep the dictionary as the
// high-stakes backstop.
// Exported (2026-08-22) — panel-facts.js's withAttribute needed the same
// bar for the same reason (see that file's own comment): a model-tagged
// ingredient below this line shouldn't drive a stated fact there either.
export const MODEL_VERDICT_CONFIDENCE = 0.8;

// May this tagged ingredient ONLY ever produce ❓ (never a hard ✅/❌)?
//  - possibly-animal status (E471, "natural flavors") → always ❓ (genuinely
//    ambiguous source; P1-24).
//  - MODEL-sourced (a dictionary miss, per P1-82):
//      • allergen-tier → ❓ ALWAYS. A model guess must never assert a hard
//        allergen verdict — dictionary confirmation is required (zero-false-
//        negative stance). This is the one place we stay strict.
//      • non-allergen → ❓ only when the model's confidence is below threshold;
//        a confident non-allergen model tag is trusted to drive a verdict.
//  - dictionary-sourced → trusted.
function isUncertainOnly(ing) {
  const t = TAGS[ing.tag];
  if (t && t.vegStatus === VEG_STATUS.POSSIBLY_ANIMAL) return true;
  if (ing.source === 'model') {
    if (t && t.tier === TIERS.ALLERGY) return true;
    const conf = typeof ing.confidence === 'number' ? ing.confidence : 0;
    return conf < MODEL_VERDICT_CONFIDENCE;
  }
  return false;
}

// Human detail for a deciding/notable ingredient, e.g. "animal-derived".
function tagDetail(tagId) {
  const t = TAGS[tagId];
  if (!t) return null;
  if (t.vegStatus === VEG_STATUS.ANIMAL) return 'animal-derived';
  if (t.vegStatus === VEG_STATUS.POSSIBLY_ANIMAL) return 'source unclear';
  return null;
}

// Cross-contamination tags (alwaysWarn) → ⚠️ cautions, never suppressed by any
// profile or override (P1-13). Returns [{ name, detail, tag }].
//
// `tag` is the SUBJECT tag, not the raw tag id: 'cross_contamination:peanut'
// is reported as 'peanut'. The only consumer is renderVerdict's ask-dedupe
// check (which allergens is an interactive ask already covering this turn),
// and an ask is about the subject — a category ask for peanut covers both the
// direct hit and the "may contain peanuts" line, since confirming it turns
// both into a hard ❌. Renders are unaffected: nothing prints `tag`.
// isUncertainOnly gate (2026-08-22) — same sweep as the notable/allergenMap
// fixes above. This one is the most consequential of the three: `cautions`
// bypasses BOTH of those gates entirely, via the unconditional merge into
// allergenMap right after this function's call site ("for (const c of
// cautions) ..." a few lines down) — a model-hallucinated
// `cross_contamination:*` pairing (Claude naming a REAL watchlist tag for
// the wrong ingredient, the exact "Powdered sugar"/potato shape) would have
// stated "may contain traces of X" as fact regardless of confidence, on a
// tag tier where isUncertainOnly ALWAYS treats a model source as uncertain
// — the same zero-false-negative rule every other allergy-tier path in this
// file already honours. Does not weaken P1-13's "never suppressed by
// PROFILE" rule above — that rule is about a user's own settings never
// hiding a real caution; this is about not stating an unconfirmed guess as
// one in the first place. A dictionary match (the literal "may contain X"
// phrase) always carries confidence 1, so this is a no-op for every real
// caution this function has ever reported.
function collectCautions(taggedIngredients) {
  const cautions = [];
  for (const ing of taggedIngredients) {
    const t = TAGS[ing.tag];
    if (t && t.alwaysWarn && !isUncertainOnly(ing)) {
      cautions.push({ name: ing.name, detail: 'shared facility', tag: subjectTag(ing.tag) });
    }
  }
  return cautions;
}

// FOOTNOTE-tier hits (2026-08-09): reported, never deciding. Returns
// [{ name, tag, group }] in scan order, one entry per distinct TAG (a label
// naming palm oil three times is one footnote, not three).
//
// This runs on both modes and is deliberately independent of `profile`: a
// footnote tag carries `category: []`, so no restriction can forbid it and
// no override can clear it. There is nothing for a profile to say about it.
// That is the whole tier — the line appears identically for a vegan, for a
// peanut-allergic user, and for someone who has set no diet at all.
//
// A MODEL-sourced tag is admitted only above the same confidence bar a model
// tag needs to drive a verdict. The dictionary holds exact strings for these
// ("red 40", "e129", "cottonseed oil"), so a model tag here means the
// dictionary did NOT match and Claude supplied the id itself — which is how
// "vegetable oil" becomes a confident-sounding "canola oil" that was never on
// the label. A line whose only claim to attention is that it reports facts
// cannot afford to print a guess.
function collectFootnotes(taggedIngredients) {
  const seen = new Set();
  const out = [];
  for (const ing of taggedIngredients) {
    const t = TAGS[ing.tag];
    // suppressFootnoteRow (2026-08-21) — a footnote-tier tag can opt out of
    // the "🧾 Also in here" row specifically (too common/benign to be
    // "worth knowing" — corn starch, the first case) while staying
    // FOOTNOTE tier for the tag-shape invariant (watchlist.test.js) that
    // requires every tag to carry a real tier.
    if (!t || t.tier !== TIERS.FOOTNOTE || t.suppressFootnoteRow || seen.has(ing.tag)) continue;
    if (ing.source === 'model') {
      const conf = typeof ing.confidence === 'number' ? ing.confidence : 0;
      if (conf < MODEL_VERDICT_CONFIDENCE) continue;
    }
    seen.add(ing.tag);
    out.push({ name: ing.name, tag: ing.tag, group: t.footnoteGroup || null });
  }
  return out;
}

// 'cross_contamination:peanut' → 'peanut'; every other tag id unchanged.
export function subjectTag(tagId) {
  if (typeof tagId !== 'string') return null;
  const i = tagId.indexOf(':');
  return i === -1 ? tagId : tagId.slice(i + 1);
}

// ── Disclosure mode (P1-22): no diet set ─────────────────────────────────────
// Line 1 is the veg call (the one verdict allowed without a profile), then the
// notable watchlist hits. No ✅/❌ beyond the veg call.
function evaluateDisclosure(taggedIngredients, opts = {}) {
  const cautions = collectCautions(taggedIngredients);
  const hasAllergyTag = taggedIngredients.some((i) => isAllergyTag(i.tag)) || cautions.length > 0;

  // Veg call: any animal-derived tag in the vegetarian category → not vegetarian.
  // A low-confidence or possibly-animal model guess can't assert "not vegetarian"
  // (isUncertainOnly), but a confident non-allergen model tag can (same gating
  // as verdict mode).
  const vegViolator = taggedIngredients.find((i) => {
    const t = TAGS[i.tag];
    return t && t.category.includes('vegetarian') && t.vegStatus === VEG_STATUS.ANIMAL
      && !isUncertainOnly(i);
  });

  // ❓ is a THIRD veg-call state, added 2026-08-09 after live staging testing.
  //
  // The bug it fixes: this call had only safe/not_safe, and only matched on
  // vegStatus === ANIMAL. POSSIBLY_ANIMAL is not ANIMAL, so mono- and
  // diglycerides fell through to `safe` — and `safe` here is not "nothing
  // disqualifying found", it renders as the affirmative claim "✅ Vegetarian".
  // The identical ingredient returned ❓ in verdict mode, which had the third
  // state all along. Same tag, same evaluator, two contradictory answers,
  // decided by whether the user had set a diet.
  //
  // Disclosure mode is what every user sees BEFORE they tell us anything, so
  // it was the more-travelled of the two paths carrying the wrong one.
  //
  // Precedence deliberately mirrors evaluateWithProfile: a hard violator
  // outranks an uncertain one, so a product containing both gelatin and E471
  // still reads ❌, not ❓.
  // opts.resolvedSafe (2026-08-22) — same contract as evaluateWithProfile's:
  // a tag an external source (OFF, or now a printed label claim — see
  // rebuild-food.js) has cleared for THIS verdict is skipped entirely, same
  // as a user override. Only checked here, in the UNCERTAIN candidate — never
  // in vegViolator above. Upgrade-only: this can turn a ❓ into a ✅, and must
  // never be able to turn a ❌ into anything else.
  const resolvedSafe = opts.resolvedSafe || new Set();
  const vegUncertain = vegViolator ? null : taggedIngredients.find((i) => {
    const t = TAGS[i.tag];
    return t && t.category.includes('vegetarian') && isUncertainOnly(i) && !resolvedSafe.has(i.tag);
  });

  let vegCall;
  if (vegViolator) {
    // `tag` carried (2026-08-12) so the renderer can reach the ambiguity gloss.
    // Disclosure mode is a user with NO profile — the audience most likely to
    // be reading "gelatin" for the first time and least served by the bare
    // "(animal-derived)", which only restates what the ❌ already implied.
    // weakSource (2026-08-23, SPEC_WEAK_SOURCE) marks a real hit found in
    // web copy rather than a label — hardHits/uncertainHit-equivalent for
    // disclosure mode. Unlike the deleted "clean read" branch below, a HIT
    // off a weak source is still trusted (presence, not absence) and renders
    // normally, just with the source disclosure attached.
    vegCall = { verdict: 'not_safe', deciding: { name: vegViolator.name, tag: vegViolator.tag, detail: tagDetail(vegViolator.tag) }, weakSource: !!opts.weakSource };
  } else if (vegUncertain) {
    // `source` carried (2026-08-22) so currentUncertain can hand this fact to
    // rebuild-food.js's OFF-corroboration lookup the same way verdict mode's
    // `uncertain.source` already does — that lookup only trusts a
    // DICTIONARY-tagged ambiguity, never a model guess (see its own comment
    // in rebuild-food.js). Not on vegViolator above: nothing downstream reads
    // a violator's source, and adding it there would be an unused field.
    vegCall = { verdict: 'uncertain', deciding: { name: vegUncertain.name, tag: vegUncertain.tag, detail: tagDetail(vegUncertain.tag), source: vegUncertain.source }, weakSource: !!opts.weakSource };
  } else if (opts.weakSource) {
    // SPEC_WEAK_SOURCE_2026-08-23 §1: a weak source may raise a concern, never
    // clear one. Nothing was found above (no violator, no uncertain hit), so
    // there is nothing to report — nothing here may claim "Vegetarian" off
    // web copy that named no violation, and there is no ingredient-level
    // fact to hand back as a ❓ either. This is a WEAK_SOURCE_UNRESOLVED
    // signal, handled by the caller (rebuild-food.js) as "ask for the label",
    // never rendered as a verdict of any kind. Replaces the old
    // `{ verdict: 'uncertain', deciding: null, weakSource: true }` downgrade.
    return { mode: 'weak_source_unresolved' };
  } else if (opts.coverageInsufficient) {
    // INGREDIENT_ENGINE_SPEC.md's coverage.insufficient (2026-08-16) — same
    // asymmetry as weakSource, different cause: this time a real label WAS
    // read, but only PART of it (cut off, curved out of frame, or a
    // structured source's own text truncated mid-item). A partial read can
    // still prove presence (anything found IS really there — hardHits/
    // uncertainHit above already returned), but it cannot prove absence: a
    // "Vegetarian" claim asserts the WHOLE list was checked.
    vegCall = { verdict: 'uncertain', deciding: null, coverageInsufficient: true };
  } else {
    vegCall = { verdict: 'safe' };
  }

  // Notable list: first hit per notable category (excluding whichever
  // ingredient line 1 already named). Deduped by category.
  const decided = vegViolator || vegUncertain;
  const seen = new Set();
  const notable = [];
  // scanSuggestsTradition gate (2026-08-22, live bug — 2nd finding on the
  // same scan). onion_garlic_potato is the one notable category that names a
  // TRADITION concern, not an allergen, and tradition-ask.js's own rule
  // (2026-07-28, Parth) is explicit that a single onion/garlic/potato "tells
  // you nothing about the person" — it is a volume control, never evidence,
  // which is exactly why the ASK requires onion+garlic+a rootish marker
  // before it fires (scanSuggestsTradition). This loop was never given that
  // same gate: a bare potato (or a bare onion, or a bare garlic) with
  // NOTHING else has been enough to print "🍽 Tradition: has X — some
  // traditions avoid this" ever since notableGroup shipped, because
  // `notable` fires on the FIRST hit per category with no signal check.
  // That is the identical over-disclosure problem the ask was built to fix,
  // just in the STATEMENT instead of the QUESTION — a fact stated about a
  // religion off one ingredient is no more honest than a question asked
  // about one. Computed once, outside the loop: it is a property of the
  // whole scan, not of any single ingredient.
  const traditionSignal = scanSuggestsTradition(taggedIngredients);
  for (const ing of taggedIngredients) {
    const t = TAGS[ing.tag];
    if (!t) continue;
    // isUncertainOnly gate (2026-08-22, live bug): a Brave-web-sourced scan
    // of "Wally and Whiz Pink Grapefruit" reported "🍽 Tradition: has
    // Powdered sugar — some traditions avoid this" — Claude's own extraction
    // had paired the name "Powdered sugar" with a guessed `potato` tag while
    // parsing messy web-search text (see rebuild-food.js's own comment on
    // why Brave snippets are "arbitrary web text"), and this loop had NO
    // confidence check at all, unlike its two neighbours: vegViolator/
    // vegUncertain just above both gate on isUncertainOnly, and
    // collectFootnotes gates model tags on the same MODEL_VERDICT_CONFIDENCE
    // bar. This is the third copy of that same fact-from-a-guess shape,
    // just missing the check the other two already had. A confident
    // DICTIONARY match is untouched — this only holds back a low-confidence
    // or possibly-animal MODEL guess from being stated as a fact.
    if (isUncertainOnly(ing)) continue;
    // notableGroup is a disclosure-only grouping (e.g. onion/garlic/potato
    // sharing one bullet) on top of the regular category list — see
    // NOTABLE_LABEL comment above.
    const cats = t.notableGroup ? [...t.category, t.notableGroup] : t.category;
    for (const cat of cats) {
      if (!NOTABLE_LABEL[cat] || seen.has(cat)) continue;
      if (cat === 'onion_garlic_potato' && !traditionSignal) continue;
      if (ing === decided) continue;
      seen.add(cat);
      notable.push({ category: cat, name: ing.name });
    }
  }

  return {
    mode: 'disclosure', profileLabel: null, vegCall, notable, cautions, hasAllergyTag,
    footnotes: collectFootnotes(taggedIngredients),
  };
}

// ── Verdict mode (P1-23): confirmed profile / any restrictions ───────────────
// Worst-case across every effective restriction. ❌ names the specific
// ingredient AND the restriction it violates. A possibly-animal or model-tagged
// violator only reaches ❓ (P1-82, P1-24), never ❌.
//
// opts.resolvedSafe (item 2, uncertainty auto-lookup): a Set of tag ids that
// an external corroborating source (OpenFoodFacts) has cleared as safe for
// THIS specific verdict. Treated exactly like a user override — skipped
// entirely, never counted as a hard OR uncertain hit. The caller is
// responsible for only populating this after a first pass already confirmed
// the tag was the SOLE uncertain factor (see rebuild-food.js) — this
// function itself has no opinion on when that's warranted.
function evaluateWithProfile(taggedIngredients, profile, opts = {}) {
  const overrides = profile.overrides || {};
  const resolvedSafe = opts.resolvedSafe || new Set();
  const cautions = collectCautions(taggedIngredients);
  const hasAllergyTag = taggedIngredients.some((i) => isAllergyTag(i.tag)) || cautions.length > 0;
  const footnotes = collectFootnotes(taggedIngredients);

  // Every OTHER allergy-tier ingredient present, named — "other" meaning not
  // already something the user told us about. A tag the user has ALREADY
  // confirmed as a restriction (e.g. a confirmed Peanut allergy) is excluded
  // here: the main verdict's Why/violations already catches it whenever
  // present (it's in profile.restrictions, so evaluateWithProfile's hardHit
  // loop below sees it too), so re-flagging it in "Note" would just repeat
  // the headline conflict (2026-07-25, live-testing finding — a confirmed
  // Peanut-allergy user scanning peanuts saw "Dry Roasted Peanuts" in both
  // Why? AND Note). Cross-contamination cautions are the one exception —
  // NOT filtered here, since P1-13 treats "may contain X" as always-warn
  // regardless of profile, a genuinely separate risk from a direct
  // ingredient match. Deduped by name (OCR sometimes repeats an ingredient
  // line), in scan order. Cautions are applied as a second pass that
  // OVERRIDES the detail (never the map's key order) — a cross-contamination
  // hit's "shared facility" detail must win over the plainer tagDetail() the
  // first pass would otherwise set for the same name, without moving it to
  // the end of the list just because it was touched twice.
  // Keyed by the SUBJECT tag, not the raw ingredient name (2026-08-12, live
  // bug: a Betty Crocker cake mix's "Heads up:" line named EIGHT separate
  // label entries — "chocolate chips (sugar, chocolate liquor, cocoa butter,
  // soy lecithin, ...)" AND a standalone "Soy Lecithin" both counted, because
  // they are different raw strings for the one same allergen). One allergen
  // is one fact, however many places on the label spell it out — the same
  // reasoning collectFootnotes already applies ("one entry per distinct TAG,
  // a label naming palm oil three times is one footnote, not three").
  const restrictedTags = new Set((profile.restrictions || []).flatMap((r) => r.violatingTags || []));
  const allergenMap = new Map();
  for (const ing of taggedIngredients) {
    const subject = subjectTag(ing.tag);
    // isUncertainOnly gate (2026-08-22) — the same sibling gap as the
    // disclosure-mode notable loop just above evaluateWithProfile (see its
    // comment for the live bug: a Brave-web-sourced scan stating "has
    // Powdered sugar" off a guessed tag). This "Note" line makes the same
    // kind of flat factual claim ("also found: X"), and had the same missing
    // check — a model-tagged allergy guess is ALWAYS isUncertainOnly
    // (zero-false-negative rule), so this also stops an unconfirmed guess
    // from being stated here as a fact.
    if (ing.tag && isAllergyTag(ing.tag) && !isUncertainOnly(ing) && !restrictedTags.has(ing.tag) && !allergenMap.has(subject)) {
      allergenMap.set(subject, { name: ing.name, detail: tagDetail(ing.tag), tag: subject });
    }
  }
  for (const c of cautions) {
    if (allergenMap.has(c.tag)) {
      allergenMap.get(c.tag).detail = c.detail;
    } else {
      allergenMap.set(c.tag, { name: c.name, detail: c.detail, tag: c.tag });
    }
  }

  // "May contain" set to warn only (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md).
  // The restriction already dropped these tags from violatingTags, so they
  // can't make this ❌; here they're MARKED so the renderer and "Explain more"
  // can say why a declared allergen is only a warning — from this result
  // alone, never by re-reading the profile. A tag another restriction still
  // blocks (peanut warn-only, tree nut strict: "may contain nuts") is not
  // warn-only at all, so it's subtracted.
  const warnTags = new Set();
  for (const r of profile.restrictions || []) {
    if (r.advisoryMode !== 'warn') continue;
    for (const t of r.advisoryTags || []) if (!restrictedTags.has(t)) warnTags.add(t);
  }
  if (warnTags.size) {
    for (const ing of taggedIngredients) {
      if (!warnTags.has(ing.tag)) continue;
      const subject = subjectTag(ing.tag);
      if (!isUncertainOnly(ing)) {
        const entry = allergenMap.get(subject);
        if (entry) entry.warnOnly = true;
        continue;
      }
      // A GUESSED may-contain line (unusual wording, a blurry photo — the
      // model supplied the tag, not the dictionary). Strict, it would have
      // been a ❓; collectCautions and the loop above both skip it, so with
      // warn only it would vanish entirely — a declared allergen turning into
      // a plain ✅ with nothing said. Reported instead, marked `guessed` so
      // the wording never states it as fact. Never changes the verdict.
      if (!allergenMap.has(subject)) {
        allergenMap.set(subject, { name: ing.name, detail: 'shared facility', tag: subject, warnOnly: true, guessed: true });
      }
    }
  }

  const hardHits = [];     // ALL { ing, restriction } hard violations, not just the first
  let uncertainHit = null; // { ing, restriction } → drives ❓ when no hard hit at all

  for (const restriction of profile.restrictions) {
    const forbidden = new Set(restriction.violatingTags);
    for (const ing of taggedIngredients) {
      if (!ing.tag || !forbidden.has(ing.tag)) continue;
      if (overrides[ing.tag] === 'allow') continue; // user override beats template
      if (resolvedSafe.has(ing.tag)) continue; // OFF-corroborated, treat like an override
      // An ambiguity landing on a declared ALLERGY is a hard ❌, never a ❓
      // (2026-08-12). "Your call" asks the reader to make a judgement, which is
      // fair for "is this gelatin from a cow or a plant" — their diet, their
      // weighing. It is not fair for an allergy: the downside is a hospital,
      // and there is no answer a peanut-allergic person should give but no.
      // Asking is making them do our job at their own risk.
      //
      // Gated on the RESTRICTION, not the tag, and not inside isUncertainOnly —
      // that predicate also gates footnotes and the vegetarian call, so
      // changing it there would silently move two unrelated things.
      //
      // Direction of error: this produces MORE false ❌ (skip something that was
      // actually fine) and FEWER false ✅. Same trade §5.3 makes for the
      // allergen relevance gate, and the same one the zero-false-negative
      // comment on isUncertainOnly already commits to.
      if (isUncertainOnly(ing) && !isAllergyRestriction(restriction)) {
        uncertainHit = uncertainHit || { ing, restriction };
      } else if (!hardHits.some((h) => h.ing === ing)) {
        // Each distinct ingredient counts once, attributed to whichever
        // restriction it matched first in priority order (restrictions are
        // already in the user's priority order from effectiveRestrictions) —
        // but unlike before, we no longer stop after the first ingredient:
        // "Why?" now names every violating ingredient, not just one
        // (2026-07-25, verdict redesign — user explicitly wanted the full
        // list rather than a single representative).
        hardHits.push({ ing, restriction });
      }
    }
  }

  // A cross-contamination caution that is ALSO the thing that just decided
  // this ❌ (the user declared an allergy to it, so it landed in hardHits
  // above) is not a second, separate risk — it's the same fact the reason
  // line already states. Repeating it in the Heads-up "Note" line duplicated
  // it word-for-word (live bug, 2026-08-16: a declared sesame allergy on a
  // "may contain traces of sesame" product printed sesame twice). Only
  // excludes a tag that actually decided THIS verdict, not merely one the
  // profile restricts — a cross-contamination caution for an allergen the
  // user has NOT declared still belongs in Note, same as before.
  const violatingSubjects = new Set(hardHits.map((h) => subjectTag(h.ing.tag)));
  const allergens = [...allergenMap.values()].filter((a) => !violatingSubjects.has(a.tag));

  if (hardHits.length) {
    // `source` carried through (2026-08-12) so the renderer can tell a
    // dictionary MATCH from a model GUESS. Without it the message says
    // "Contains X" about something Claude believed it read on a blurry label —
    // asserting a fact we do not have. Matters most on the path §3.2.2 just
    // created, where an unconfirmed allergen now DECIDES the verdict: the call
    // is right, but the sentence under it must not claim more than we know.
    const violations = hardHits.map((h) => ({
      name: h.ing.name, tag: h.ing.tag, detail: tagDetail(h.ing.tag),
      violates: h.restriction.label, source: h.ing.source || null,
      // `ruleId` (2026-08-12) — which personal rule or confirmed category
      // this violation traces to, in profile-edit.js's own id shape. Lets
      // rebuild-food.js check rule_first_hit_baseline without re-deriving
      // the tag:/category: seam a second time.
      ruleId: ruleIdForRestriction(h.restriction),
    }));
    return {
      mode: 'verdict', verdict: 'not_safe', profileLabel: profile.profileLabel, profileParts: profile.profileParts,
      // `deciding` stays the FIRST violation only — other callers
      // (variance-ask.js's findVariancePointToAsk, rebuild-food.js's
      // uncertainty auto-lookup) key off "the one tag that just decided this
      // verdict" and must keep seeing exactly one. `violations` is the new,
      // additive full list the verdict renderer uses for "Why?".
      deciding: violations[0],
      violations,
      // weakSource (2026-08-23, SPEC_WEAK_SOURCE) — a real hit found in web
      // copy rather than a label is still trusted (presence, not absence),
      // but the renderer must attach the source disclosure so a weak-sourced
      // ❌ never looks identical to a label-sourced one.
      weakSource: !!opts.weakSource,
      cautions, hasAllergyTag, allergens, footnotes,
    };
  }

  if (uncertainHit) {
    return {
      mode: 'verdict', verdict: 'uncertain', profileLabel: profile.profileLabel, profileParts: profile.profileParts,
      weakSource: !!opts.weakSource,
      uncertain: {
        // shortNotableName (2026-08-21 fix) — this reason string is the
        // fallback uncertainReason (verdict.js) renders VERBATIM whenever
        // the tag has no gloss (109 of 126 tags don't), so a compound
        // ingredient's raw, comma-bearing parenthetical was riding
        // straight into "Why I'm not sure" uncut. Same bug already fixed
        // in uncertainReason's OTHER branch (the gloss one) and in
        // whySection — this is the third, gloss-less sibling that neither
        // fix touched, found by sweeping for every remaining raw `.name`
        // interpolation in the codebase.
        reason: `${shortNotableName(uncertainHit.ing.name)} — source isn't specified for ${uncertainHit.restriction.label}`,
        nextAction: 'Want me to check the manufacturer, or is the label clearer up close?',
        // Exposed for the auto-lookup caller (item 2) to decide whether an
        // OFF corroboration attempt is even applicable — tag/category so it
        // can build resolvedSafe, source so it can exclude model-guessed
        // (as opposed to dictionary-confirmed-but-source-ambiguous) hits.
        tag: uncertainHit.ing.tag,
        // `name` so the renderer can build "Has X — <gloss>." The `reason`
        // above states the MECHANISM ("source isn't specified for Vegetarian");
        // the gloss states the worry, and §4 is explicit that a reader cannot
        // make the decision we are asking for without it.
        name: uncertainHit.ing.name,
        category: uncertainHit.restriction.category,
        source: uncertainHit.ing.source,
      },
      cautions, hasAllergyTag, allergens, footnotes,
    };
  }

  // WEAK SOURCE (2026-08-10, revised 2026-08-23 per SPEC_WEAK_SOURCE): the
  // ingredients did not come from a label. A Brave web result is marketing
  // copy, so it can still prove PRESENCE — if it names gelatin, gelatin is
  // really there — but it can never prove ABSENCE. "Nothing concerning
  // found" in marketing text is not evidence that nothing concerning is in
  // the product.
  //
  // That asymmetry is the whole rule: hardHits and uncertainHit above return
  // before this point untouched (still carrying weakSource:true, added
  // above), so a weak-sourced ❌ stays ❌ (fail closed). By the time
  // execution reaches HERE, both have already come back empty — there is no
  // hit of any kind to report, and a weak source is never enough on its own
  // to assert a clean read (the ✅ this used to render as, then the ❓ it was
  // downgraded to). Nothing left to say except "go read the real label" —
  // the caller (rebuild-food.js) turns this into that ask, never a verdict.
  //
  // Live case: Mountain Dew rendered "✅ Vegetarian" with no ingredients
  // surfaced at all — the name gate rejected every structured source, Brave
  // answered with web copy, and the missing Yellow 5 was invisible. A confident
  // ✅ off no label data is the failure this prevents; asking for the real
  // label is what replaces it, once "⚠️ Your call" turned out to hand back a
  // decision the reader had no way to make either.
  if (opts.weakSource) {
    return { mode: 'weak_source_unresolved' };
  }

  // COVERAGE INSUFFICIENT (2026-08-16, INGREDIENT_ENGINE_SPEC.md) — a real
  // label WAS read (unlike weakSource above), but only part of it: cut off,
  // curved out of frame, or a structured source's own text truncated mid-item
  // (rawLabelReason's truncated_tail/fragment_hyphen). hardHits/uncertainHit
  // above already returned for anything actually FOUND — a violation in half
  // a list is still proof it's there, so a ❌/❓ from a real hit is untouched.
  // Only a would-be ✅ downgrades: "nothing found" in a partial read is not
  // evidence nothing is there, only that nothing was found in the part read.
  if (opts.coverageInsufficient) {
    return {
      mode: 'verdict', verdict: 'uncertain', profileLabel: profile.profileLabel, profileParts: profile.profileParts,
      uncertain: {
        // Folded into ONE string, not a separate reason/nextAction pair —
        // uncertainReason() (verdict.js) only ever renders `reason`.
        // `nextAction` looked right but was dead on arrival: grepping the
        // whole codebase turns up zero readers of `.nextAction` anywhere,
        // including on weakSource's own identically-shaped (and equally
        // unrendered) field above. Fixed here rather than by reviving that
        // generic mechanism, which would also change weakSource's already-
        // shipped, already-tested output — out of scope for this ask.
        // Offers the barcode as a second route, same house pattern as the
        // branch B "nothing resolved" ask (rebuild-food.js) — snapping a
        // barcode is easier than re-photographing a curved or cut-off panel.
        // No trailing emoji: uncertainReason() (verdict.js) always appends
        // a literal period to whatever `reason` ends with — an emoji there
        // would render as "🙏🏾." — so this ends in a word, same as
        // weakSource's own reason above.
        reason: `I ${COVERAGE_INSUFFICIENT_MARKER}. Send a clearer picture of the label — or snap the *barcode* if that's easier`,
        coverageInsufficient: true,
      },
      cautions, hasAllergyTag, allergens, footnotes,
    };
  }

  return {
    mode: 'verdict', verdict: 'safe', profileLabel: profile.profileLabel, profileParts: profile.profileParts,
    deciding: null, cautions, hasAllergyTag, allergens, footnotes,
  };
}

// The ONE uncertain fact this evald is currently reporting, in whichever of
// the two shapes produced it — { tag, category, name } or null.
//
// Verdict mode's `evald.uncertain` and disclosure mode's `evald.vegCall`
// (when its own verdict is 'uncertain') carry the same underlying fact
// through two different field layouts, because disclosure mode has no
// `profile.restrictions` to name a category from — it only ever asks one
// question, "is this vegetarian?", so `category` is hardcoded to that.
//
// Built for rebuild-food.js's label-claim resolution loop, which needs to
// find and clear this SAME fact regardless of which mode the scan is
// running under (2026-08-22 — disclosure mode was the one path a printed
// claim didn't reach yet). Returns null for the weakSource/coverageInsufficient
// varieties of 'uncertain' (deciding is null in both) — there is no specific
// ingredient there for a claim to vouch for.
export function currentUncertain(evald) {
  if (!evald) return null;
  if (evald.mode === 'disclosure') {
    const d = evald.vegCall?.verdict === 'uncertain' ? evald.vegCall.deciding : null;
    return d ? { tag: d.tag, category: 'vegetarian', name: d.name, source: d.source } : null;
  }
  const u = evald.verdict === 'uncertain' ? evald.uncertain : null;
  return u && u.tag ? { tag: u.tag, category: u.category, name: u.name, source: u.source } : null;
}

// Entry point: dispatch on whether the user has a confirmed profile.
export function evaluateVerdict(taggedIngredients, profile, opts = {}) {
  const list = taggedIngredients || [];
  if (!profile || !profile.hasProfile) return evaluateDisclosure(list, opts);
  return evaluateWithProfile(list, profile, opts);
}

// Per-ingredient breakdown for the "why" handler (P1-25): every scanned
// ingredient → which restriction (if any) it violates, whether an override
// cleared it, whether it always warns, and where its tag came from. Reuses
// the exact same restriction-matching evaluateWithProfile uses, so "why"
// can never disagree with the verdict it's explaining.
export function explainIngredients(taggedIngredients, profile) {
  const overrides = profile?.overrides || {};
  const restrictions = profile?.restrictions || [];
  return (taggedIngredients || []).map((ing) => {
    if (!ing.tag) {
      return { name: ing.name, tag: null, violates: null, overridden: false, alwaysWarn: false, source: ing.source };
    }
    const t = TAGS[ing.tag];
    const overridden = overrides[ing.tag] === 'allow';
    let violates = null;
    if (!overridden) {
      for (const r of restrictions) {
        if (r.violatingTags.includes(ing.tag)) { violates = r.label; break; }
      }
    }
    return {
      name: ing.name, tag: ing.tag, violates, overridden,
      alwaysWarn: !!(t && t.alwaysWarn), source: ing.source,
    };
  });
}
