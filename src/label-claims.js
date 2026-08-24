// ============================================
// label-claims.js — free-from claims PRINTED ON THE LABEL (2026-08-22).
//
// The live bug that produced this file: a Wally and Whiz gummy whose label
// literally reads "MODIFIED STARCH (GLUTEN-FREE WHEAT, MAIZE, POTATO)" —
// and whose product name literally starts with the word "Vegan" — came back
// as "⚠️ Your call · MODIFICERET STIVELSE (GLUTENFRI HVEDE, MAJS, KARTOFFEL)
// — source isn't specified for Gluten-free." The source WAS specified. It
// was specified inside the very parentheses the message quoted back.
//
// Root cause: nothing anywhere read a free-from claim. `nutrition-claims.js`
// reads NUTRITION thresholds (sugar/salt/sat-fat) and is unrelated;
// `contains-statement.js` reads the mandatory "Contains: Wheat" declaration,
// which points the opposite way. The word "Vegan" reached the engine only as
// part of the productName string, and nothing looked at it.
//
// ── What a claim may and may not do ──────────────────────────────────────
//
// UPGRADE-ONLY, and only from ❓. A claim can turn an uncertain into a safe;
// it can never introduce a violation, never clear a hard ❌, and never
// downgrade anything. Exactly the shape of the one mechanism that already
// existed for this (resolveUncertainVeganStatus / `resolvedSafe`, off-lookup.js
// — an Open Food Facts vegan flag clearing a ❓). This file is a second,
// cheaper producer of the same `resolvedSafe` set: no network call, and the
// evidence is the label in the user's hand rather than a crowd-sourced record.
//
// It CANNOT reach a declared allergy, and that is structural rather than a
// check written here: evaluateVerdict routes any ambiguity landing on an
// allergy restriction to a hard ❌, never to `uncertainHit`
// (verdict-eval.js — `isUncertainOnly(ing) && !isAllergyRestriction(...)`).
// A ❓ that a claim could clear is by construction NOT a declared allergy.
// The free-text allergy path is walled off a second way too: it produces
// `category: 'tag:<id>'` (profiles.js addTag), which is not in CLAIMABLE.
//
// ── Why trusting the print is defensible here ────────────────────────────
//
// This only ever fires when the engine was GUESSING. A ❓ means we never
// proved the thing is present — most often a model-tagged ingredient capped
// at ❓ by isUncertainOnly's zero-false-negative rule. Weighing a regulated
// printed claim against our own unproven guess is not the same trade as
// letting a claim override a dictionary-certain hit, which it cannot do.
//
// "Gluten-free" in particular is a legally defined threshold (<20 ppm) under
// EU 828/2014, retained UK law, and FSSAI — it is the exact statement a
// coeliac shops on. "Vegan" is less regulated but is a claim the manufacturer
// is still legally accountable for not making falsely.
//
// ── Scope: product-level vs ingredient-level ─────────────────────────────
//
// Claims are matched in TWO places with deliberately different reach:
//
//   productName ......... covers the whole product. "Vegan Pink Grapefruit
//                         Gummies" clears a dairy/egg/honey ❓ on any
//                         ingredient in it.
//   the ❓ ingredient's
//   OWN name ............ covers ONLY that ingredient. "Modified starch
//                         (gluten-free wheat, maize, potato)" clears the
//                         gluten ❓ on THAT starch — and says nothing about
//                         a barley malt three lines further down.
//
// The whole ingredient list is deliberately NOT scanned as one blob. Doing
// that is what would let one ingredient's inline "gluten-free" silently
// vouch for a different ingredient that is nothing of the sort.
// ============================================

// Which restriction categories a printed claim is allowed to speak to.
//
// Deliberately an ALLOWLIST, not "everything except allergies". Two entries
// that look like they belong and do not:
//
//   jain / baps — a "vegan" pack says nothing about onion, garlic or root
//     vegetables. Same reason resolveUncertainVeganStatus excludes them.
//   egg — the DECLARED egg allergy category (watchlist.js), as distinct from
//     `eggless`, which is the diet-derived one. An "egg-free" print may clear
//     a vegan's ❓; it may not clear an allergy someone told us they have.
//     (Unreachable anyway per the header, but named here so a future edit
//     that changes the routing doesn't quietly gain this.)
export const CLAIMABLE = new Set(['vegan', 'vegetarian', 'eggless', 'dairy_free', 'gluten_free']);

// A claim covers every category it logically contains. Vegan is the only one
// with real reach: a vegan product is necessarily vegetarian, egg-free and
// dairy-free. The converse does NOT hold and the table must never grow one —
// vegetarian implies nothing about eggs or dairy (that is the whole point of
// `eggless` existing as a separate category), and dairy-free implies nothing
// about eggs.
const CLAIM_COVERS = {
  vegan: ['vegan', 'vegetarian', 'eggless', 'dairy_free'],
  vegetarian: ['vegetarian'],
  eggless: ['eggless'],
  dairy_free: ['dairy_free'],
  gluten_free: ['gluten_free'],
};

// Patterns per claim.
//
// Non-English forms are included on purpose and are not scope creep: the
// packaging that triggered this file is a Danish/German/English trilingual
// panel, and the vision pass returns the ingredient strings in the language
// they were PRINTED in even when it renders the product name in English. The
// gluten-free set is the widest because that is the claim most often printed
// as one word in a language we'd otherwise miss ("GLUTENFRI").
const PATTERNS = {
  // vegansk (da/no/sv), veganes/vegane (de), vegano/vegana (es/it).
  vegan: [/\bvegan(?:sk|es|e|o|a)?\b/i],
  // Not /\bveg\b/ — "veg" alone is a menu abbreviation that appears on plenty
  // of things this should not vouch for, and "pure veg" is a restaurant
  // signal handled elsewhere (rebuild-restaurant.js), not a pack claim.
  vegetarian: [/\bvegetari(?:an|sch|ano|ana)\b/i, /\bvegetarisk\b/i],
  gluten_free: [
    /\bgluten[\s\-]?free\b/i,
    /\bglutenfri(?:tt)?\b/i,       // da/no/sv
    /\bglutenfrei\b/i,             // de
    /\bsans\s+gluten\b/i,          // fr
    /\bsin\s+gluten\b/i,           // es
    /\bsenza\s+glutine\b/i,        // it
  ],
  // LACTOSE-free is deliberately absent. This app already draws that exact
  // distinction as a user-facing choice — category-ask.js offers "Dairy-free"
  // and "Lactose-free (certified dairy OK)" as two different picks, because
  // lactose-free dairy is still dairy. Reading "lactose free" as a dairy-free
  // claim would clear a ❓ for someone who picked the stricter of the two.
  dairy_free: [/\b(?:dairy|milk)[\s\-]?free\b/i, /\bmilchfrei\b/i, /\bmælkefri\b/i],
  eggless: [/\begg[\s\-]?free\b/i, /\beggless\b/i, /\beifrei\b/i],
};

// How far back to look for a negation, and what counts as one.
//
// The window is short and the pattern is ANCHORED to the end of it ($) so the
// negation has to sit immediately before the claim. A wider unanchored search
// gets this wrong in the common case: "Gluten free. Does not contain nuts.
// Vegan." would have its "Vegan" thrown away by the "not" 20 characters
// earlier, which belongs to an entirely different sentence.
//
// "not suitable for vegans" is the phrasing this exists for — it is how a UK
// label says the opposite of a claim, and it contains the claim word verbatim.
const NEGATION_WINDOW = 24;
const NEGATION = /(?:\bnot\b|\bnon\b|\bunsuitable\b)[\s\-]*(?:suitable[\s\-]*(?:for)?[\s\-]*)?$/i;

// Does `text` carry claim `claim`, un-negated?
function textClaims(text, claim) {
  if (!text || typeof text !== 'string') return false;
  for (const re of PATTERNS[claim] || []) {
    // Fresh regex per test: the literals above are un-flagged with /g, but
    // constructing a new one keeps lastIndex irrelevant even if one ever
    // gains it.
    const m = text.match(re);
    if (!m) continue;
    const before = text.slice(Math.max(0, m.index - NEGATION_WINDOW), m.index);
    if (NEGATION.test(before)) continue;
    return true;
  }
  return false;
}

// Every claim category asserted by `text`, expanded through CLAIM_COVERS.
// Exported for tests and for anything that later wants to SHOW the claims
// (e.g. a "label says: Vegan, Gluten-free" line) rather than act on them.
export function detectClaims(text) {
  const covered = new Set();
  for (const claim of Object.keys(PATTERNS)) {
    if (!textClaims(text, claim)) continue;
    for (const cat of CLAIM_COVERS[claim]) covered.add(cat);
  }
  return covered;
}

// THE entry point for the verdict path.
//
// Returns true when a printed claim vouches for `category` for the specific
// ingredient `ingredientName`. `productName` claims reach every ingredient;
// a claim printed inside one ingredient's own text reaches only itself.
//
// `category` is checked against CLAIMABLE here rather than at the call site so
// there is exactly one place that decides what a claim may speak to.
export function labelClaimClears(category, productName, ingredientName) {
  if (!CLAIMABLE.has(category)) return false;
  if (detectClaims(productName).has(category)) return true;
  return detectClaims(ingredientName).has(category);
}

// Plain-data snapshot of everything in this file that can move a verdict,
// for rule-set-version.js's cache-invalidation hash.
//
// Why this file has to be in that hash: adding a language to PATTERNS, or
// widening the negation, changes what verdict the SAME product gets — which
// is a DATA change in exactly the sense rule-set-version.js exists for
// ("a new alias, a retuned threshold"). Without this, a pattern fix would
// deploy and then be invisible on every product already sitting in KV, for
// up to the 90-day TTL. That is the precise failure the v9→v10 and v10→v11
// changelog entries in verdict-cache.js both describe.
//
// Regex SOURCE strings, not the literals: JSON.stringify(/x/) is "{}", so
// hashing the objects directly would produce an identical hash for every
// possible pattern set and silently do nothing.
export const CLAIM_RULES = {
  claimable: [...CLAIMABLE].sort(),
  covers: CLAIM_COVERS,
  patterns: Object.fromEntries(
    Object.entries(PATTERNS).map(([claim, res]) => [claim, res.map((re) => re.source)])
  ),
  negation: NEGATION.source,
  negationWindow: NEGATION_WINDOW,
};
