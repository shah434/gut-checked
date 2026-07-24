// ============================================
// ingredient-tagging.js — parse Claude's structured INGREDIENTS_JSON block
// and reconcile it against the watchlist dictionary (F2, PRD P1-20, P1-82).
//
// Two pure functions, no I/O:
//   parseIngredientsJson(raw)   — pull the block out, tolerant fallback
//   retagAgainstWatchlist(list) — dictionary wins; Claude's tag only for misses
//
// The tolerance is the whole point: a malformed block must degrade to a
// prose-only reply (the block stripped, ingredients=null), NEVER a dropped
// or crashed reply (P1-20 acceptance criterion).
// ============================================

import { findTagByAlias, TAGS } from './watchlist.js';

// The marker Claude appends LAST, after its prose. Matched case-insensitively.
// Captures everything from the marker to end-of-string, so a malformed or
// wrong-shaped payload (an object instead of an array, a half-written array)
// is still fully stripped from what the user sees — the block never leaks.
const BLOCK_RE = /\n*\s*INGREDIENTS_JSON:\s*([\s\S]*)$/i;

// Pull the INGREDIENTS_JSON block out of a Claude response.
// Returns { ingredients, stripped }:
//   ingredients — [{ name, tag|null, confidence|null }] | null   (null = no
//                 valid block; caller falls back to prose-only)
//   stripped    — the response with the block removed; ALWAYS safe to send,
//                 even when parsing failed (that's the fallback guarantee).
export function parseIngredientsJson(raw) {
  if (!raw || typeof raw !== 'string') return { ingredients: null, stripped: raw || '' };
  const m = raw.match(BLOCK_RE);
  if (!m) return { ingredients: null, stripped: raw };

  // Strip the block regardless of whether the JSON parses — a half-written or
  // malformed block must never reach the user.
  const stripped = raw.replace(BLOCK_RE, '').trim();

  let parsed;
  try {
    parsed = JSON.parse(m[1].trim());
  } catch {
    return { ingredients: null, stripped }; // prose-only fallback (P1-20)
  }
  if (!Array.isArray(parsed)) return { ingredients: null, stripped };

  // Normalize each entry; tolerate missing/mistyped fields rather than reject
  // the whole array. An entry with no usable name is dropped.
  const ingredients = parsed
    .filter((e) => e && typeof e === 'object' && typeof e.name === 'string' && e.name.trim())
    .map((e) => ({
      name: e.name.trim(),
      tag: typeof e.tag === 'string' && e.tag ? e.tag : null,
      confidence: typeof e.confidence === 'number' ? e.confidence : null,
    }));

  return { ingredients, stripped };
}

// The optional PRODUCT_NAME line (item 4, in-session running scan list)
// Claude emits on its OWN line, BEFORE the INGREDIENTS_JSON block — branch A
// (full ingredient list visible) never asked for a product name at all before
// this, so scan_history.product_name was null for the majority of scans,
// which only became visible once something actually displayed it back to
// the user (buildRecentScansText). Must be parsed and stripped BEFORE
// parseIngredientsJson runs — putting it after would get swallowed into
// INGREDIENTS_JSON's own "capture to end of string" match and break JSON.parse.
const PRODUCT_NAME_RE = /^PRODUCT_NAME:\s*(.+?)\s*$/im;

// Returns { productName, stripped }: productName is null when the line is
// absent (Claude genuinely couldn't tell, or this is branch B/text where the
// instruction doesn't apply) — same null-means-fall-back-gracefully contract
// as parseIngredientsJson, never a lookup miss the caller has to guard against.
export function parseProductNameLine(raw) {
  if (!raw || typeof raw !== 'string') return { productName: null, stripped: raw || '' };
  const m = raw.match(PRODUCT_NAME_RE);
  if (!m) return { productName: null, stripped: raw };
  return { productName: m[1].trim() || null, stripped: raw.replace(PRODUCT_NAME_RE, '').trim() };
}

// Dictionary-first retagging (P1-20): the watchlist is the tagging authority;
// Claude's tag is only trusted for ingredients the dictionary doesn't know.
// Returns [{ name, tag, confidence, source, conflict }]:
//   source   — 'dictionary' | 'model' | null
//   conflict — true when the dictionary overrode a DIFFERENT model tag
//              (open-question #1 / P1-82: log these for content-team review).
// A model-sourced tag is deliberately kept distinct from a dictionary one so
// the verdict evaluator (F2 step 3) can cap model tags at ❓/disclosure and
// never let them drive a ✅/❌ (P1-82).
export function retagAgainstWatchlist(ingredients) {
  if (!ingredients) return null;
  return ingredients.map((ing) => {
    const dictTag = findTagByAlias(ing.name);
    if (dictTag) {
      return {
        name: ing.name,
        tag: dictTag.id,
        confidence: 1,
        source: 'dictionary',
        conflict: !!(ing.tag && ing.tag !== dictTag.id),
      };
    }
    // Dictionary miss — trust Claude's tag ONLY if it names a real watchlist
    // tag. An invented/unknown tag is discarded (tag: null), never surfaced.
    if (ing.tag && TAGS[ing.tag]) {
      return { name: ing.name, tag: ing.tag, confidence: ing.confidence, source: 'model', conflict: false };
    }
    return { name: ing.name, tag: null, confidence: ing.confidence, source: null, conflict: false };
  });
}
