// ============================================
// ingredient-split.js — turn a raw ingredient-list STRING into the
// [{ name }] shape retagAgainstWatchlist expects, without a model call.
//
// WHY THIS IS A PARSER AND NOT AN NLP STEP. An ingredient list is not prose;
// it is a punctuation-delimited grammar whose boundaries are printed on the
// packet. There is no ambiguity to resolve statistically. Three reasons that
// settles it: this sits on a safety path and a parser is exhaustively
// testable where a model is not; the whole point of this module is to REMOVE
// a model call, so adding one back defeats it; and verdict-cache.js
// guarantees a re-scan can never flip a verdict, which a stochastic splitter
// would break at the root.
//
// THE INSIGHT THAT KEEPS THIS SMALL. findTagByAlias does CONTAINMENT
// matching — findTagByAlias('Cheddar Cheese (Cultured Milk, Salt)') already
// returns milk_solids (watchlist.test.js). So this module does NOT need to
// understand nesting. It only needs to find TOP-LEVEL boundaries and hand
// back each item's text intact, brackets and all. Two consequences:
//
//   1. Behaviour is unchanged vs the model path — same string in, same tag
//      out, because the same matcher runs on the same text.
//   2. It avoids a real bug. Splitting sub-ingredients into separate items
//      would turn one violation into four, and evaluateVerdict builds
//      `violations` from distinct ingredients and `deciding` from
//      violations[0] — so the "Contains:" list AND the headline ingredient
//      would both change.
//
// EVERY HAZARD BELOW WAS VERIFIED AGAINST LIVE OPENFOODFACTS RECORDS
// (2026-08-09), not inferred. Sources cited per rule.
//
// FAILURE DIRECTION. If this mangles a name, the watchlist stops recognising
// it and it falls through to the model fallback in rebuild-food.js. That
// loses the cost saving, never the safety. Deliberate, not incidental.
// ============================================

// Zero-width and invisible characters. U+00AD (soft hyphen) survives NFKC and
// silently breaks alias matching. U+200B..U+200D matter here specifically:
// ZWNJ is common in Indic text, which this product sees on imported labels.
// Written as escapes on purpose: a literal invisible character in source is
// unreviewable and survives a bad copy/paste as something else entirely.
const INVISIBLES = /[\u00AD\u200B-\u200D\uFEFF]/g;

// Label prefixes. "Contains 2% or less of:" is an FDA convention and appears
// constantly on US packaging — it is a HEADER, not an ingredient, and without
// this it becomes a bogus item mid-list.
const LEADING_LABEL = /^\s*(?:ingredients?|ingredient\s+list|contains\s+2%\s+or\s+less\s+of)\s*[:.—-]\s*/i;
const INLINE_HEADER = /,?\s*contains\s+2%\s+or\s+less\s+of\s*:\s*/gi;

// Allergen advisory clauses. Split these off BEFORE item splitting or
// "Salt. May contain traces of nuts" becomes one item named
// "Salt. May contain traces of nuts".
const ADVISORY_SPLIT = /(?:^|[.;])\s*((?:contains|may\s+contain|produced\s+in\s+a\s+facility|manufactured\s+(?:in|on)|made\s+(?:in|on)\s+shared)\b[\s\S]*)$/i;

// Footnote legends ("*organic") are NOT stripped (2026-08-09). An earlier
// draft removed them as noise, which also removed "*may contain milk" — a real
// allergen statement in footnote form. Anything the tagger might need has to
// survive to the tagger; deciding it is noise is the tagger's call, not the
// splitter's. A stray "*organic" item costs one line and matches nothing.

// MEASURED, not guessed. The enriched-flour group in the live Oreo record
// (044000032029) is 133 characters, and it is entirely legitimate — a first
// draft of this file capped at 120 on an eyeballed estimate and shredded that
// exact fixture into six fragments. Vitamin-fortified flour groups run longer
// still, so the cap sits at 300: high enough to leave real nesting intact,
// low enough to catch a genuine blob (an unsplit label is 400-2000 chars).
//
// A long item is only RE-SPLIT when brackets are already known to be broken;
// otherwise it is merely warned about. A long, balanced group is normal data,
// and re-splitting it would be the bug this constant was meant to prevent.
const MAX_ITEM_LEN = 300;
const MAX_ITEMS = 200;

// Latin-script ratio below this means the text is in a script whose words
// cannot match an English alias list. Returning items anyway would produce a
// confident ✅ off a label nobody read — the exact silent false-negative this
// module must never cause. See `usable` in the return value.
const MIN_LATIN_RATIO = 0.5;

function normalise(raw) {
  return String(raw)
    .normalize('NFKC')            // full-width ，, ligatures
    .replace(INVISIBLES, '')
    .replace(/-\s*\n\s*/g, '')    // hyphen at a line wrap: "mono-\nglycerides"
    .replace(/\s+/g, ' ')         // includes NBSP after NFKC
    .trim();
}

// Should the comma/semicolon at `i` actually end an item?
//
// Two verified exceptions, both from live OFF data:
//
//  1. DIGIT,DIGIT — European decimals and chemical locants. Nutella's French
//     record carries "cacao maigre 7,4%" and "LAIT écrémé en poudre 6,6%";
//     splitting those yields "cacao maigre 7" and "4%". Same rule covers
//     1,2-propanediol and thousands separators (Vitamin A 1,000 IU).
//
//  2. HYPHEN-COMMA — "Mono-, Di- and Triglycerides" is a routine label form.
//     Splitting gives "Mono-" and "Di- and Triglycerides", NEITHER of which
//     matches emulsifier_471_472. That tag is verdict-bearing for vegetarians
//     as of 2026-08-08, so this rule is the difference between that change
//     working and silently not working.
//
// Deliberately NOT split on: " and " / " and/or " ("palm and/or canola oil",
// "Mono- and Diglycerides" — part of names far more often than a separator)
// or ":" ("émulsifiants: lécithines" — a class name introducing the real
// substance, which containment matching resolves on its own).
function isRealSeparator(s, i) {
  const prev = s[i - 1];
  const next = s[i + 1];
  if (prev === '-') return false;
  if (/\d/.test(prev || '') && /\d/.test(next || '')) return false;
  return true;
}

// Depth-aware scan. Math.max(0, ...) matters: a stray closing bracket must not
// drive depth negative and silently disable splitting for the rest of the
// string. Live data really is malformed — Nutella's French record contains
// "lécithines [SOJA)", opened with [ and closed with ).
// Exported (2026-08-15, INGREDIENT_ENGINE_SPEC.md build step 6) so
// ingredient-position.js can reuse the SAME decimal-safe, hyphen-comma-safe
// comma-splitting rules when splitting the CONTENTS of a bracket group —
// the same grammar applies inside parens as at the top level ("Vitamin A
// (1,000 IU)" needs the same digit-comma-digit exception a bracket group
// down as "Vitamin A 1,000 IU" needs at depth 0). Purely additive: this
// function's behaviour and every existing caller are unchanged.
export function scanSplit(s, { trackDepth = true } = {}) {
  const out = [];
  let depth = 0;
  let buf = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (trackDepth && '([{'.includes(ch)) depth++;
    else if (trackDepth && ')]}'.includes(ch)) depth = Math.max(0, depth - 1);
    else if ((ch === ',' || ch === ';') && depth === 0 && isRealSeparator(s, i)) {
      out.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
  }
  out.push(buf);
  return { items: out, unbalanced: depth > 0 };
}

// Exported alongside scanSplit for the same reason (build step 6).
export function cleanItem(t) {
  return t
    .replace(/^[\s.,;:*†‡–—-]+/, '')
    .replace(/[\s.,;:]+$/, '')
    .trim();
}

function latinRatio(s) {
  const letters = s.match(/\p{L}/gu) || [];
  if (!letters.length) return 0;
  const latin = s.match(/\p{Script=Latin}/gu) || [];
  return latin.length / letters.length;
}

/**
 * Split a raw ingredient string into items.
 *
 * Returns:
 *   ingredients — [{ name }], ready for retagAgainstWatchlist. NEVER trust an
 *                 empty array as "nothing concerning": see `usable`.
 *   advisory    — allergen advisory clauses, kept separate from ingredients so
 *                 a "may contain" line can be tagged as cross-contamination
 *                 rather than eaten by the last real ingredient.
 *   usable      — FALSE when the text could not be read with confidence
 *                 (empty, or not predominantly Latin script). The caller MUST
 *                 treat false as a lookup MISS and fall through, never as a
 *                 clean verdict. Same contract identify.js states for its own
 *                 empty result: "[] means ask the user, never no concerning
 *                 ingredients".
 *   warnings    — diagnostic strings for logging; never user-facing.
 */
export function splitIngredientText(raw) {
  const warnings = [];
  if (!raw || typeof raw !== 'string') {
    return { ingredients: [], advisory: [], usable: false, warnings: ['empty_input'] };
  }

  let s = normalise(raw);
  if (!s) return { ingredients: [], advisory: [], usable: false, warnings: ['empty_after_normalise'] };

  const ratio = latinRatio(s);
  if (ratio < MIN_LATIN_RATIO) {
    // A Devanagari/Gujarati panel on an imported label parses fine and matches
    // zero aliases. Reporting items here would hand the verdict engine an
    // ingredient list it cannot read and get back a confident ✅.
    return { ingredients: [], advisory: [], usable: false, warnings: [`non_latin_script:${ratio.toFixed(2)}`] };
  }

  s = s.replace(LEADING_LABEL, '').replace(INLINE_HEADER, ', ');

  const advisory = [];
  const m = s.match(ADVISORY_SPLIT);
  if (m) {
    advisory.push(cleanItem(m[1]));
    s = s.slice(0, m.index).trim();
  }

  let { items, unbalanced } = scanSplit(s);
  if (unbalanced) {
    // Brackets never closed, so everything after the stray opener collapsed
    // into one item. Re-scan ignoring depth: over-splitting a malformed tail
    // is recoverable (containment still matches each piece); leaving a
    // 400-char blob is not.
    warnings.push('unbalanced_brackets');
    items = scanSplit(s, { trackDepth: false }).items;
  }

  // No dedupe (2026-08-09). Removing a repeated name saves nothing and can
  // discard a real second listing (the same ingredient qualified two ways).
  // Duplicates are harmless downstream — retagAgainstWatchlist tags each
  // independently and evaluateVerdict already dedupes violations by ingredient.
  const out = [];
  for (const rawItem of items) {
    let name = cleanItem(rawItem);
    if (!name) continue;
    if (!/\p{L}/u.test(name)) continue;          // digits/punctuation only
    if (name.length > MAX_ITEM_LEN) {
      warnings.push(`long_item:${name.length}`);
      if (unbalanced) {
        // Only tear a long item apart when we already know the brackets are
        // broken. A long BALANCED group is ordinary nested data (the live
        // Oreo flour group is 133 chars) and splitting it would change the
        // tag set — the precise bug this guard is supposed to prevent.
        for (const piece of scanSplit(name, { trackDepth: false }).items) {
          const p = cleanItem(piece);
          if (p && /\p{L}/u.test(p)) out.push({ name: p });
        }
        continue;
      }
    }
    out.push({ name });
  }

  if (out.length > MAX_ITEMS) {
    warnings.push(`too_many_items:${out.length}`);
    return { ingredients: [], advisory, usable: false, warnings };
  }

  return { ingredients: out, advisory, usable: out.length > 0, warnings };
}
