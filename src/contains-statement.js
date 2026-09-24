// ============================================
// contains-statement.js — INGREDIENT_ENGINE_SPEC.md build step 8, §2.2.
//
// A "Contains: Milk, Wheat, Soy" line is a LEGAL statement about allergens
// under FDA/FSSAI/CFIA rules, not a description of the recipe — the label
// printer is asserting it, not us. That makes it the higher-confidence of
// the two sources this file's sibling, ingredient-split.js, already
// extracts (the other being the precautionary "may contain X" form, which
// keeps using the existing cross_contamination:* tags unchanged).
//
// Built as its OWN small module rather than folded into ingredient-split.js
// for one reason: it must survive when the rest of the label can't be read.
// splitIngredientText bails early on empty or non-Latin-script text (a
// correct, deliberate gate — see that file's own header) BEFORE it ever
// reaches the advisory-clause extraction. A "Contains:" line is very often
// printed in English even on an otherwise foreign-script panel (FDA/FSSAI
// convention), so gating this parser on the SAME Latin-ratio check the main
// splitter uses would throw away exactly the case §2.2 cares about most —
// the ingredient list is unreadable, but the allergen line still is.
//
// NOT wired into rebuild-food.js's live scan path yet. This module is
// built and tested in isolation, matching build step 8's own "nothing
// user-visible yet" scope — wiring a new dictionary-certain allergen
// source into the safety path is real work deserving its own careful pass
// (verdict-cache implications, why-snapshot, live testing), not something
// to splice in as a side effect of adding a data-capture module.
// ============================================
import { findTagByAlias, readAllergenStatement, isExclusionOnly } from './watchlist.js';
import { retagAgainstWatchlist } from './ingredient-tagging.js';

// Matches "Contains: X, Y, Z" but never "may contain X" — the negative
// lookbehind is deliberate and load-bearing: FDA convention uses "contains"
// (plural, no "may") for the mandatory declaration and "may contain"
// (singular, always with "may") for the precautionary one. A label that
// misuses grammar ("May Contains traces of...") still won't match here,
// because "may" precedes it either way.
//
// Captures up to the next sentence boundary (period/semicolon) or the end
// of the string — NOT commas, since the whole point is a comma-separated
// list of allergens.
const CONTAINS_STATEMENT = /(?<!may\s)\bcontains\s*:?\s*([^.;\n]+)/i;

// Splits the captured clause on commas and "and"/"&", the way a real
// allergen list is printed ("Milk, Wheat, Soy" or "Milk, Wheat and Soy").
// Deliberately simpler than ingredient-split.js's scanSplit — a CONTAINS
// clause is a flat list of allergen names, never nested/bracketed the way
// a full ingredient list can be, so the decimal/hyphen-comma exceptions
// that logic exists for don't apply here.
function splitAllergenList(clause) {
  return clause
    .split(/,|\band\b|&/i)
    .map((s) => s.trim().replace(/^[\s.,;:]+|[\s.,;:]+$/g, ''))
    .filter(Boolean);
}

/**
 * Extract and tag the "Contains:" declaration from raw label text, RAW
 * text — not the split ingredient list, and not gated on it being usable.
 *
 * Returns:
 *   found     — true if a "Contains:" clause was located at all (distinct
 *               from "no allergens named" — a label with no such line at
 *               all returns found:false, allergens:[]).
 *   raw       — the clause exactly as matched, for logging/debugging.
 *   allergens — [{ name, tag }], one entry per comma-separated term that
 *               resolved to a real watchlist tag. A term that resolves to
 *               NOTHING is silently dropped — same "only report what the
 *               dictionary actually knows" discipline retagAgainstWatchlist
 *               already uses, never an invented tag.
 *
 * Every entry here is `source: 'dictionary'`-equivalent by construction —
 * this function never guesses, it only matches literal named terms against
 * the same watchlist retagAgainstWatchlist uses.
 */
export function parseContainsStatement(raw) {
  const empty = { found: false, raw: null, allergens: [] };
  if (!raw || typeof raw !== 'string') return empty;

  // ONE reader for allergen sentences (2026-09-24): watchlist.js's
  // readAllergenStatement, the same one the ingredient tagger uses. This
  // file's own regex used to read any "contains" anywhere as a declaration,
  // so "Contains NO peanuts" came back as peanut (a false ❌), "This product
  // contains traces of peanuts" / "…a facility that contains peanuts" as a
  // real peanut rather than a precaution, and "Contains traces of nuts" as
  // nothing. Only DECLARATIONS come back from here — the caller merges them
  // as hard, present-for-certain tags; precautions arrive through the
  // ingredient tagger's advisory path instead.
  const m = raw.match(CONTAINS_STATEMENT);
  const declared = (readAllergenStatement(raw) || []).filter((x) => x.kind === 'declaration');
  if (!declared.length) return m ? { found: true, raw: m[1].trim(), allergens: [] } : empty;
  return {
    found: true,
    raw: m ? m[1].trim() : raw.trim(),
    allergens: declared.map((x) => ({ name: x.name, tag: x.tag })),
  };
}

/**
 * Tag the vision path's `contains_statement_text` field (identify.js's
 * SCAN_TOOL), which in practice carries EITHER form of allergen sentence.
 *
 * SCAN_TOOL asks this field for the legal declaration only ("Contains: Milk,
 * Soy") and tells the model to put a precautionary sentence in the ingredient
 * list instead. The model does not always comply, and the consequence was a
 * silent safety failure rather than a cosmetic one: parseContainsStatement is
 * deliberately blind to the precautionary form (its regex excludes "may
 * contain" by design, and "Processed on equipment that also processes..."
 * contains no "contains" at all), so a precautionary sentence landing here was
 * read off the label, carried through the whole scan, and then dropped.
 *
 * Live, reproduced 3/3 on staging (TEST_PLAN_SCAN.md P4, IMG_6014.JPG): a
 * sharp, fully-legible Vosges panel put "Processed on equipment that also
 * processes milk, soy, wheat, eggs, peanuts, sesame and tree nuts." in THIS
 * field, and the scan returned a confident "fits your rules" to a user
 * allergic to peanuts and tree nuts. The same bar shot from another angle
 * returned a correct "not safe" — for no better reason than that the model put
 * the identical sentence in the ingredients ARRAY that time, where
 * retagAgainstWatchlist's splitCombinedAdvisory has always handled it.
 *
 * The two forms get DIFFERENT treatment, and that is the point:
 *   - a legal "Contains:" declaration  -> source:'dictionary', confidence 1,
 *     the direct tag. The label printer is asserting the allergen is present.
 *   - a precautionary sentence         -> whatever retagAgainstWatchlist makes
 *     of it, i.e. the cross_contamination:* tags. Weaker signal, weaker tag —
 *     and identical to what the ingredients-array door already produces for
 *     the same words, so which door a sentence arrives through stops changing
 *     the answer.
 *
 * Pure: returns entries in retagAgainstWatchlist's shape. Deduping against
 * tags the caller already holds is the caller's job.
 */
export function tagsFromContainsField(raw) {
  if (!raw || typeof raw !== 'string') return [];

  // Both kinds, sentence by sentence (2026-09-24). This used to return the
  // declaration ALONE whenever one was found, so a field reading "Contains:
  // milk. May contain peanuts." dropped the peanut warning entirely — a
  // missed allergen for a strict peanut user whenever that sentence reached
  // the scan only through this field.
  if (isExclusionOnly(raw)) return [];
  const statement = readAllergenStatement(raw);
  if (statement) {
    return statement.map((x) => ({
      name: x.name, tag: x.tag, confidence: 1, source: 'dictionary', conflict: false,
    }));
  }

  // No allergen statement the reader recognises — hand the text to the same
  // tagger the ingredients array uses, as before.
  return retagAgainstWatchlist([{ name: raw }]).filter((t) => t.tag);
}
