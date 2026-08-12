// ============================================
// allergen-relevance.js — which undeclared allergens are worth a `Heads up:`
// line (PRD-verdict-message.md §5.3).
//
// By the time an allergen reaches this line it is BY DEFINITION one the user
// never told us about: anything they declared is already a restriction and
// produces a ❌. So the question is not "is this an allergen" — it's "would
// this surprise them, here, in this product."
//
// Two gates, in this order. The first matters far more than the second.
// ============================================

import { subjectTag } from './verdict-eval.js';

// ── Gate 1: scope ───────────────────────────────────────────────────────────
//
// Only the five anaphylactic allergens, plus the unspecified-nut advisory that
// stands in for two of them.
//
// This is the gate that actually works, and it was found by measurement rather
// than argument. Backtest over 327 real Indian products with usable ingredient
// text (§10.0.1):
//
//   every allergy-tier tag, no category gate   55.7%   guardrail is 25%
//   every allergy-tier tag, WITH category gate 35.2%   still fails
//   these five only, no category gate          24.2%   passes
//   these five only, WITH category gate        22.0%   passes
//
// The category table cannot rescue the broad set — it only gets 55.7% to
// 35.2%. What blows the budget is milk_solids (53.8% of products) and wheat
// (46.8%): in Indian packaged food they are in almost everything, so a line
// that names them fires on every other scan.
//
// Excluding them is a SAFETY argument, not a tidiness one. A heads-up that
// appears on half of all scans is one people stop reading — and the scan where
// it stops being read is the peanut one. Milk and gluten are also genuinely
// different: someone who reacts to them sets a rule and gets a hard ❌ from the
// evaluator, which is a stronger signal than this line could ever be.
//
// Subject tags, not raw tag ids — 'cross_contamination:peanut' arrives here as
// 'peanut' via subjectTag(), so a declared trace and a direct ingredient both
// resolve to one entry.
export const HEADS_UP_ALLERGENS = new Set([
  'peanut',
  'tree_nut',
  'nuts_unspecified', // label says "nuts" without naming which — covers both groups
  'sesame',
  'soy',
  'shellfish',
]);

// ── Gate 2: relevance ───────────────────────────────────────────────────────
//
// Built INVERTED on purpose: this lists categories where an allergen is
// EXPECTED and needs no mention. Everything not listed shows.
//
// That direction is the safety-critical detail. OFF's `categories_tags` are
// inconsistent and frequently absent, so a missing or unrecognised category
// must fail toward SHOWING. A surprising-pairs list would fail toward silence,
// and on an allergen line silence is the failure that hurts someone.
//
// Accepted cost: we will occasionally say "has peanuts" about peanut butter
// whose category tag is missing. Mildly redundant, never dangerous.
//
// Keys are real values observed in Indian OFF data, not invented ones. The
// sample's most common categories are shallow (`en:snacks`,
// `en:plant-based-foods`), which is exactly why this gate is worth only ~2
// points on its own — it can only speak where OFF was specific. It earns its
// place on the cases that would make the app look stupid: peanuts in peanut
// butter, cashews in a packet of cashews.
export const EXPECTED = {
  'en:peanut-butters': ['peanut'],
  'en:nut-butters': ['tree_nut', 'peanut', 'nuts_unspecified'],
  'en:nuts': ['tree_nut', 'nuts_unspecified'],
  'en:nuts-and-their-products': ['tree_nut', 'nuts_unspecified'],
  'en:almonds': ['tree_nut'],
  'en:cashew-nuts': ['tree_nut'],
  'en:pistachios': ['tree_nut'],
  'en:walnuts': ['tree_nut'],
  'en:peanuts': ['peanut'],
  'en:roasted-peanuts': ['peanut'],
  'en:nut-based-spreads': ['tree_nut', 'peanut'],
  'en:soy-sauces': ['soy'],
  'en:tofu': ['soy'],
  'en:soy-milks': ['soy'],
  'en:soy-based-foods': ['soy'],
  'en:soy-yogurts': ['soy'],
  'en:tahini': ['sesame'],
  'en:hummus': ['sesame'],
  'en:sesame-seeds': ['sesame'],
  'en:halva': ['sesame'],
  'en:seafood': ['shellfish'],
  'en:crustaceans': ['shellfish'],
  'en:molluscs': ['shellfish'],
  'en:prawns': ['shellfish'],
};

// Should this allergen be mentioned for this product?
//
// Pure, no I/O. `tagId` may be a raw tag id or an already-subject tag — both
// resolve, so callers don't have to remember which side of subjectTag() they
// are on.
export function isSurprisingAllergen(tagId, categoryTags) {
  const tag = subjectTag(tagId);
  if (!tag || !HEADS_UP_ALLERGENS.has(tag)) return false;

  const cats = Array.isArray(categoryTags) ? categoryTags : [];
  for (const c of cats) {
    if (typeof c !== 'string') continue;
    if ((EXPECTED[c.toLowerCase()] || []).includes(tag)) return false;
  }
  // No category, unknown category, or a category with nothing to say about
  // this allergen → SHOW. See the comment on EXPECTED.
  return true;
}

// Filter an evaluator `allergens` array down to the ones worth a line.
// Order is preserved; the caller applies ALLERGY_PRIORITY if it needs to pick
// just one (§5.5).
export function relevantAllergens(allergens, categoryTags) {
  if (!Array.isArray(allergens)) return [];
  return allergens.filter((a) => a && isSurprisingAllergen(a.tag, categoryTags));
}
