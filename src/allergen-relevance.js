// ============================================
// allergen-relevance.js — which undeclared allergens are worth a `Heads up:`
// line (PRD-verdict-message.md §5.3).
//
// By the time an allergen reaches this line it is BY DEFINITION one the user
// never told us about: anything they declared is already a restriction and
// produces a ❌.
//
// THE LINE IS A QUESTION, NOT A STANDING WARNING. That is the whole design,
// and it decides everything below:
//
//   Heads up: has peanuts. Want me to remember that?
//
// Answer yes and it becomes a rule — every future scan gets a hard ❌, which
// is a far stronger signal than this line. Answer no, or ignore it twice, and
// `ask-ledger.js` retires the key permanently and we never raise it again.
//
// So the number that matters is NOT "what share of products contain milk"
// (54% of Indian packaged food — a rate that would make a standing warning
// wallpaper). It is "how many times does one user ever see this", and the
// ledger caps that at 3 appearances per allergen category, less if they
// answer. A first-time question is not noise; a permanent one would be.
//
// This module answers only "is this allergen worth asking about, for this
// product". WHEN to ask is `ask-ledger.js` (§5.4) and WHICH one wins is
// `ALLERGY_PRIORITY` in `ask-queue.js` (§5.5). Both already exist.
// ============================================

import { TAGS } from './watchlist.js';
import { subjectTag } from './verdict-eval.js';
import { readLedger } from './ask-ledger.js';
import { shortNotableName } from './utils.js';

// ── The ask is per CATEGORY, never per ingredient ───────────────────────────
//
// milk_solids, whey_casein, lactose and ghee_butter_cream are four tags and
// ONE question. Keying the ask on the tag would ask a user about milk solids,
// then whey, then lactose across three scans — which is exactly the "repeat
// asks for the same ingredient" failure §11 lists as a guardrail.
//
// These are the categories a user can actually hold as a rule, so they are
// also the only things an ask can turn into one.
export const ASKABLE_CATEGORIES = new Set([
  'peanut', 'tree_nut', 'sesame', 'soy', 'shellfish',  // ALLERGY_PRIORITY order
  'dairy_free', 'gluten_free', 'eggless',
]);

// A tag id → the category to ask about, or null if there's nothing to ask.
//
// Accepts a raw tag id or an already-subject tag, because callers sit on both
// sides of subjectTag(): the evaluator's `allergens` array carries subject
// tags ('peanut'), while a raw watchlist hit carries the full id
// ('cross_contamination:peanut'). Both must resolve to one question, or a
// "may contain peanuts" trace and a direct peanut hit become two asks.
export function askCategoryFor(tagId) {
  if (typeof tagId !== 'string' || !tagId) return null;
  const tag = TAGS[tagId] || TAGS[`cross_contamination:${subjectTag(tagId)}`] || TAGS[subjectTag(tagId)];
  const cats = tag?.category;
  if (!Array.isArray(cats)) return null;
  for (const c of cats) if (ASKABLE_CATEGORIES.has(c)) return c;
  return null;
}

// Will the verdict's "🚩 Allergy" row actually NAME this allergen? ONE
// predicate, shared by the two places that must agree (2026-11-07):
// verdict.js prints the row, and next-ask.js decides whether an ask's question
// can be folded into it. They used to decide separately, and disagreed — live,
// cheese for a user who had already answered the DAIRY question: the row
// dropped milk (its category was settled), yet a VEGAN ask — whose triggers
// include milk — was still "folded" into that vanished row, so its "Yes,
// let's pick" button arrived with no question.
//
// Named when: it is a precaution ("may contain …" — never dropped by a
// settled category, a different risk), or its category is not one the user
// already answered. A warn-only precaution has a row of its own and is not
// part of this one.
// The ONE definition of "this entry's name is a precaution sentence" (a
// cross-contamination line quotes the label, so it is never prefixed with
// "has"). verdict.js uses it too — it used to carry two private copies.
export const ADVISORY_NAME = /^(may contain|made (on|in)|processed in|manufactured in)/i;
export function allergyRowNames(allergen, settledCats) {
  if (!allergen || allergen.warnOnly) return false;
  const n = String(shortNotableName(allergen.name) || '').toLowerCase();
  if (ADVISORY_NAME.test(n)) return true;
  const cat = askCategoryFor(allergen.tag);
  return !(cat && settledCats?.has?.(cat));
}

// ── Relevance: is this worth spending an ask on, in THIS product? ───────────
//
// Built INVERTED on purpose: it lists categories where an allergen is EXPECTED
// and suppresses those. Everything not listed shows.
//
// That direction is the safety-critical detail. OFF's `categories_tags` are
// inconsistent and absent entirely on ~1 in 9 real products, so a missing or
// unrecognised category must fail toward SHOWING. An expected-pairs list fails
// toward showing; a surprising-pairs list would fail toward silence, and on an
// allergen line silence is the failure that hurts someone.
//
// Accepted cost: we will occasionally ask about peanuts in a peanut butter
// whose category tag is missing. Mildly redundant, never dangerous.
//
// Keys are values actually observed in Indian OFF data. They are shallow
// (`en:snacks`, `en:plant-based-foods`), which caps how much this gate can do —
// it earns its place on the cases that would make the app look stupid, not on
// the firing rate.
export const EXPECTED = {
  // dairy
  'en:cheeses': ['dairy_free'], 'en:yogurts': ['dairy_free'], 'en:butters': ['dairy_free'],
  'en:milks': ['dairy_free'], 'en:creams': ['dairy_free'], 'en:dairies': ['dairy_free'],
  'en:ice-creams': ['dairy_free'], 'en:ghees': ['dairy_free'], 'en:paneer': ['dairy_free'],
  'en:condensed-milks': ['dairy_free'], 'en:milk-powders': ['dairy_free'],
  'en:milks-liquid-and-powder': ['dairy_free'], 'en:milk-chocolates': ['dairy_free'],
  'en:dairy-desserts': ['dairy_free'], 'en:cheese-products': ['dairy_free'],
  // gluten
  'en:breads': ['gluten_free'], 'en:pastas': ['gluten_free'], 'en:noodles': ['gluten_free'],
  'en:biscuits': ['gluten_free'], 'en:biscuits-and-cakes': ['gluten_free'],
  'en:biscuits-and-crackers': ['gluten_free'], 'en:crackers': ['gluten_free'],
  'en:flours': ['gluten_free'], 'en:wheat-flours': ['gluten_free'],
  'en:breakfast-cereals': ['gluten_free'], 'en:rusks': ['gluten_free'],
  'en:vermicelli': ['gluten_free'], 'en:pastries': ['gluten_free', 'dairy_free', 'eggless'],
  'en:cakes': ['gluten_free', 'dairy_free', 'eggless'],
  'en:pizzas': ['gluten_free', 'dairy_free'],
  // egg
  'en:mayonnaises': ['eggless'], 'en:eggs': ['eggless'],
  // nuts
  'en:peanut-butters': ['peanut'], 'en:peanuts': ['peanut'], 'en:roasted-peanuts': ['peanut'],
  'en:nut-butters': ['tree_nut', 'peanut'], 'en:nut-based-spreads': ['tree_nut', 'peanut'],
  'en:nuts': ['tree_nut'], 'en:nuts-and-their-products': ['tree_nut'],
  'en:almonds': ['tree_nut'], 'en:cashew-nuts': ['tree_nut'],
  'en:pistachios': ['tree_nut'], 'en:walnuts': ['tree_nut'],
  // soy / sesame / shellfish
  'en:soy-sauces': ['soy'], 'en:tofu': ['soy'], 'en:soy-milks': ['soy'],
  'en:soy-based-foods': ['soy'], 'en:soy-yogurts': ['soy'],
  'en:tahini': ['sesame'], 'en:hummus': ['sesame'], 'en:halva': ['sesame'],
  'en:sesame-seeds': ['sesame'],
  'en:seafood': ['shellfish'], 'en:crustaceans': ['shellfish'],
  'en:molluscs': ['shellfish'], 'en:prawns': ['shellfish'],
};

// Is this allergen worth asking about for this product?
// Pure, no I/O.
export function isSurprisingAllergen(tagId, categoryTags) {
  const cat = askCategoryFor(tagId);
  if (!cat) return false;

  const cats = Array.isArray(categoryTags) ? categoryTags : [];
  for (const c of cats) {
    if (typeof c !== 'string') continue;
    if ((EXPECTED[c.toLowerCase()] || []).includes(cat)) return false;
  }
  // No category, unknown category, or a category with nothing to say about
  // this allergen → ASK. See the comment on EXPECTED.
  return true;
}

// Evaluator `allergens` array → the ask CATEGORIES worth raising, deduped and
// in first-seen order. Returns categories rather than ingredients because the
// ask, the ledger key and the resulting rule are all category-level; the
// caller still has the original array if it wants to name the ingredient in
// the copy ("has pistachios" reads better than "has tree nuts").
//
// The caller MUST still pass each category through `canAsk` (§5.4) — this
// function has no memory and will happily return one the user already
// declined.
export function relevantAskCategories(allergens, categoryTags) {
  if (!Array.isArray(allergens)) return [];
  const out = [];
  for (const a of allergens) {
    if (!a || !isSurprisingAllergen(a.tag, categoryTags)) continue;
    const cat = askCategoryFor(a.tag);
    if (cat && !out.includes(cat)) out.push(cat);
  }
  return out;
}

// ── Settled categories: the line is a QUESTION, so it stops once answered ───
//
// This module's own header states the design: "Answer no, or ignore it twice,
// and ask-ledger.js retires the key permanently and we never raise it again."
// That was true of the ASK and false of the LINE — `findTriggeredCategory`
// consulted the ledger, the render never did, so a user who had answered
// still read "🚩 _Allergy_: has gluten and sesame." on every scan for the
// rest of time. A permanent line is precisely what the header says this is
// not ("A first-time question is not noise; a permanent one would be").
//
// It became worth fixing the moment the select form started recording an
// unticked allergy box as an answer (2026-09-12, select-apply.js): before
// that, most users had answered nothing, so the line was usually still a
// fair question. Now someone can tick "peanut" on a form, say no to seven
// other boxes in the same breath, and be told about two of those seven
// forever.
//
// SETTLED means the user gave an answer, not that the ask ran out of road:
//
//   'accepted'  — they answered. Either they said yes (and hold a rule now,
//                 so the allergen never reaches this line anyway — it is a
//                 ❌ instead), or they left the form's box empty, which
//                 select-apply.js records with this same outcome.
//   'declined'  — they said no to the ask outright ("just this ingredient").
//   declined_asks — the legacy array the ledger was migrated from. Read
//                 directly because withLegacyDeclines only folds it in for
//                 keys with no ask_state entry yet.
//
// Deliberately NOT settled: an ask retired by exhausting its 3-appearance
// budget, or by two soft "not now"s. Nobody answered those, so the fact is
// still news, and `isRetired` is therefore the wrong predicate here even
// though it is the right one for whether to ASK again.
export function settledCategories(user) {
  const out = new Set();
  for (const cat of (Array.isArray(user?.declined_asks) ? user.declined_asks : [])) {
    if (ASKABLE_CATEGORIES.has(cat)) out.add(cat);
  }
  const asks = readLedger(user).asks || {};
  for (const [key, entry] of Object.entries(asks)) {
    if (!ASKABLE_CATEGORIES.has(key)) continue;
    if (entry?.outcome === 'accepted' || entry?.outcome === 'declined') out.add(key);
  }
  return out;
}
