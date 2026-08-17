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
import { findTagByAlias } from './watchlist.js';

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

  const m = raw.match(CONTAINS_STATEMENT);
  if (!m) return empty;

  const terms = splitAllergenList(m[1]);
  const allergens = [];
  const seen = new Set();
  for (const term of terms) {
    if (!term) continue;
    const tag = findTagByAlias(term);
    if (!tag || seen.has(tag.id)) continue; // one entry per distinct tag, same rule collectFootnotes/allergenMap already use
    seen.add(tag.id);
    allergens.push({ name: term, tag: tag.id });
  }

  return { found: true, raw: m[1].trim(), allergens };
}
