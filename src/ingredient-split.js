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
// understand nesting for TAGGING. It only needs to find TOP-LEVEL boundaries
// and hand back each item's text intact, brackets and all. Two consequences:
//
//   1. Behaviour is unchanged vs the model path — same string in, same tag
//      out, because the same matcher runs on the same text.
//   2. It avoids a real bug. Splitting sub-ingredients into separate TOP-
//      LEVEL items would turn one violation into four, and evaluateVerdict
//      builds `violations` from distinct ingredients and `deciding` from
//      violations[0] — so the "Contains:" list AND the headline ingredient
//      would both change. `ingredients` below therefore NEVER changes shape
//      because of this: a compound item is always exactly one array entry.
//
// EVERY HAZARD BELOW WAS VERIFIED AGAINST LIVE OPENFOODFACTS RECORDS
// (2026-08-09), not inferred. Sources cited per rule.
//
// FAILURE DIRECTION. If this mangles a name, the watchlist stops recognising
// it and it falls through to the model fallback in rebuild-food.js. That
// loses the cost saving, never the safety. Deliberate, not incidental.
//
// POSITION + COMPOUND PARSING (2026-08-15, INGREDIENT_ENGINE_SPEC.md build
// step 6, merged in from a separate ingredient-position.js module the same
// day). Each returned item ALSO carries `position`/`bucket` and a
// `subIngredients` breakdown of its own bracket contents, for the PANEL
// only — nothing reads these fields yet. This is purely additive: no
// existing caller reads more than `.name` off an item (verified against
// every consumer before merging), so the fields are inert to everything
// that came before this comment. The safety guarantee two paragraphs up is
// unaffected — `ingredients` is still exactly one entry per top-level item;
// sub-ingredients live in a nested `subIngredients` array, never promoted
// to a sibling entry.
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
// Exported so a caller can gate on "does this message even carry a labeled
// list" BEFORE handing arbitrary text to the splitter — the same pattern
// used internally, so the gate and the strip can never drift apart.
export const LEADING_LABEL = /^\s*(?:ingredients?|ingredient\s+list|contains\s+2%\s+or\s+less\s+of)\s*[:.—-]\s*/i;
const INLINE_HEADER = /,?\s*contains\s+2%\s+or\s+less\s+of\s*:\s*/gi;

// Allergen advisory clauses. Split these off BEFORE item splitting or
// "Salt. May contain traces of nuts" becomes one item named
// "Salt. May contain traces of nuts".
//
// Openers widened 2026-09-24 (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md): "made
// in a facility…", "processed on shared equipment…", "packed in a facility…",
// "this product may contain…", "may also contain…", "allergens:", "traces
// of…" and "not suitable for…" all stayed glued to the last ingredient before,
// so "salt. Made in a facility that handles peanuts" became one ingredient
// tagged as the allergen itself. What counts as a declaration vs a
// precaution is decided later, per sentence (watchlist.js
// readAllergenStatement) — this only has to cut the clause off.
const ADVISORY_SPLIT = /(?:^|[.;])\s*((?:contains|may\s+(?:also\s+)?contain|allergens?\b|allergy\s+advice|traces?\s+of|not\s+suitable\s+for|this\s+product\s+(?:may|is|was)|(?:produced|manufactured|made|processed|packed|packaged)\s+(?:in|on)\s+(?:a|an|the|shared|same|equipment|lines?)\b)[\s\S]*)$/i;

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
//
// Reused below (build step 6) to split the CONTENTS of a bracket group for
// the position/compound-parsing work — the same digit-comma-digit and
// hyphen-comma exceptions apply inside parens as at the top level ("Vitamin
// A (1,000 IU)" needs the same decimal exception a level down as "Vitamin A
// 1,000 IU" needs at depth 0), so that work calls this SAME function rather
// than a second copy of the same rules.
function scanSplit(s, { trackDepth = true } = {}) {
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

function cleanItem(t) {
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

// ── Position + compound parsing (§2.3, §2.4) — PANEL only ──────────────────
//
// One shared position-bucket definition. No pillar rule may define its own
// "top 3" — everything reads this.
export const POSITION_BUCKET = { PRIMARY: 'PRIMARY', SECONDARY: 'SECONDARY', MINOR: 'MINOR' };

export function bucketFor(position) {
  if (position <= 3) return POSITION_BUCKET.PRIMARY;
  if (position <= 7) return POSITION_BUCKET.SECONDARY;
  return POSITION_BUCKET.MINOR;
}

// Depth-aware: pull every TOP-LEVEL bracket group out of `s`, plus the
// "head" text with those groups removed. A group's OWN contents may still
// contain further-nested brackets ("Cocoa Butter (Fair Trade)") — those are
// left intact inside that sub-item's name, never recursed into. Same one-
// level-only philosophy as the top-level split above: depth 0 is where
// boundaries are decided, anything deeper is atomic.
function extractBracketGroups(s) {
  let head = '';
  const groups = [];
  let depth = 0;
  let buf = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if ('([{'.includes(ch)) {
      if (depth === 0) buf = '';
      else buf += ch;
      depth++;
      continue;
    }
    if (')]}'.includes(ch)) {
      depth = Math.max(0, depth - 1);
      if (depth === 0) { groups.push(buf); buf = ''; }
      else buf += ch;
      continue;
    }
    if (depth === 0) head += ch;
    else buf += ch;
  }
  return { head: cleanItem(head), groups };
}

// A top-level item's own bracket group(s), split into individual sub-
// ingredient names — reuses scanSplit so "Vitamin A (1,000 IU), Vitamin D"
// inside a group splits exactly as correctly as it would at the top level.
function subNamesOf(name) {
  const { groups } = extractBracketGroups(name);
  const names = [];
  for (const g of groups) {
    for (const piece of scanSplit(g).items) {
      const cleaned = cleanItem(piece);
      if (cleaned) names.push(cleaned);
    }
  }
  return names;
}

// Adds position/bucket/subIngredients to each already-split top-level item,
// in place, based on FINAL array order (after empty/junk items have already
// been dropped — position 1 is whatever the first REAL item turned out to
// be, not the first raw comma-split piece). Sub-ingredients inherit the
// PARENT's position/bucket — §2.3's "the sugar above is position 1, not
// position 2" — which is how sugar hiding inside a compound item like
// "Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy Lecithin)" gets
// caught by a top-3 rule even though it's never its own bracket-free item.
function withPosition(out) {
  return out.map((item, i) => {
    const position = i + 1;
    const bucket = bucketFor(position);
    const { head } = extractBracketGroups(item.name);
    const subIngredients = subNamesOf(item.name).map((name) => ({ name, position, bucket }));
    return { ...item, position, bucket, head, subIngredients };
  });
}

// Top-level count is what's shown as "the" ingredient count (§2.3) — sub-
// ingredients are never added into it, only reported separately.
export function ingredientCounts(positioned) {
  const topLevel = (positioned || []).length;
  const subIngredients = (positioned || []).reduce((sum, p) => sum + (p.subIngredients?.length || 0), 0);
  return { topLevel, subIngredients };
}

// "23 ingredients, plus 10+ inside them" (§2.3's own worked example) —
// rounded DOWN to the nearest 5, never an exact number. A further-nested
// bracket is deliberately left unrecursed (one level only, matching the
// philosophy above), so an exact sub-count would overstate the parsing's
// real precision.
export function ingredientCountLine(counts) {
  const c = counts || { topLevel: 0, subIngredients: 0 };
  if (!c.subIngredients) return `${c.topLevel} ingredients`;
  if (c.subIngredients < 5) return `${c.topLevel} ingredients, plus a few inside them`;
  const rounded = Math.floor(c.subIngredients / 5) * 5;
  return `${c.topLevel} ingredients, plus ${rounded}+ inside them`;
}

/**
 * Split a raw ingredient string into items.
 *
 * Returns:
 *   ingredients — [{ name, position, bucket, head, subIngredients }], ready
 *                 for retagAgainstWatchlist (which reads only `.name` and
 *                 `.tag` — everything else is inert to it). `position`
 *                 (1-based) and `bucket` (PRIMARY/SECONDARY/MINOR) are for
 *                 the panel only (§2.4); `subIngredients` is that same
 *                 item's own bracket contents broken out, each one
 *                 inheriting the PARENT's position (§2.3) — nothing reads
 *                 either yet. NEVER trust an empty array as "nothing
 *                 concerning": see `usable`.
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

  return { ingredients: withPosition(out), advisory, usable: out.length > 0, warnings };
}

// toTaggableEntries(split) — the split turned into the entry list the tagger
// takes. ONE definition, exported, because the caller that inlined its own
// copy dropped `advisory` and shipped a live safety bug: a peanut-allergy
// user pasting "...salt. May contain peanuts." got ✅ (3/3 on staging,
// 2026-09-14). The unit tests all passed throughout, because they built their
// own entry list and never exercised the assembly.
//
// So the test and the app now call THIS, and a regression in the join fails
// the suite instead of only showing up on someone's phone.
//
// position/bucket are null for an advisory on purpose: it has no place in the
// printed ingredient order, and bucketFor asks how much of the product an
// ingredient is — neither question applies to a contamination warning.
export function toTaggableEntries(split) {
  return [
    // subIngredients carried through (B24, 2026-09-17). This map used to drop
    // them, so on every path that assembles entries here — pasted text and the
    // labeled-list branch — the tagger only ever saw the whole bracketed string
    // and never its parts. Live: a Jain user's
    // "Vegetable Extracts (spinach, beet, shiitake mushroom)" came back
    // ✅ Fits your rules, 2/2. The breakdown was being computed correctly the
    // whole time and thrown away one step before the only consumer that wants
    // it. retagAgainstWatchlist already reads the field (2026-08-20) — it just
    // never arrived from this direction.
    ...(split?.ingredients || []).map((i) => ({
      name: i.name, tag: null, confidence: null, position: i.position, bucket: i.bucket,
      subIngredients: i.subIngredients || [],
    })),
    ...(split?.advisory || []).map((name) => ({
      name, tag: null, confidence: null, position: null, bucket: null,
    })),
  ];
}
