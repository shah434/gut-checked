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

import { findTagByAlias, findAllTagsByAlias, TAGS, TIERS, readAllergenStatement, isExclusionOnly } from './watchlist.js';

// Tie-break once a compound ingredient's sub-ingredients match more than one
// watchlist tag (2026-08-20 fix, see retagAgainstWatchlist below). A real
// allergy must never lose to a religious/lifestyle/informational one just
// because of scan order — lower number wins.
const TIER_PRIORITY = {
  [TIERS.ALLERGY]: 0, [TIERS.RELIGIOUS]: 1, [TIERS.LIFESTYLE]: 2, [TIERS.FOOTNOTE]: 3,
};

// Picks the single most severe tag among candidates found for ONE ingredient
// entry (whole-string match first, then each sub-ingredient's own match).
// Ties (equal tier, including "both untiered") keep whichever candidate came
// first — the existing whole-string match, when it exists — so behavior is
// unchanged for every ingredient that doesn't have this collision.
//
// NOT a full fix for two DIFFERENT concerns hiding in one compound line
// (e.g. this ingredient is both wheat AND a root vegetable a Jain user
// avoids) — only one tag survives per entry, so the lower-severity one is
// still silently dropped in that case. Catching every simultaneous concern
// would mean letting one ingredient carry more than one tag, a bigger schema
// change deliberately not made here (see ingredient-split.js's own "a
// compound item is always exactly one array entry" invariant).
function pickBestTag(candidates) {
  let best = null;
  for (const t of candidates) {
    if (!t) continue;
    if (!best) { best = t; continue; }
    if ((TIER_PRIORITY[t.tier] ?? 99) < (TIER_PRIORITY[best.tier] ?? 99)) best = t;
  }
  return best;
}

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
  return ingredients.flatMap((ing) => {
    // A combined shared-equipment disclosure ("...processes peanut, dairy,
    // soy...") is ONE ingredient entry but names SEVERAL allergens — split it
    // into one dictionary-sourced entry per allergen before the normal
    // single-item path below ever runs, so it can't fall through to
    // containment and mistag itself as whichever allergen word appears
    // earliest in TAG_LIST (see splitCombinedAdvisory's own comment,
    // watchlist.js, for the live miss this fixes). Position/bucket are
    // dropped for these — they describe where in a SPLIT ingredient list an
    // item sat, which doesn't mean anything once one entry becomes several.
    //
    // readAllergenStatement (2026-09-24) replaced splitCombinedAdvisory here.
    // It reads the entry sentence by sentence and tells a DECLARATION
    // ("Contains: milk, soy" — it IS in there, real tags) from a PRECAUTION
    // ("may contain…", "made in a facility that handles…", "traces of…" —
    // cross_contamination tags), including a single allergen in any wording.
    // The old path read "Contains: milk, soy" as a precaution, which the
    // "may contain" warn-only setting turned into a ✅ for a soy-allergic user;
    // see the watchlist.js comment above readAllergenStatement.
    if (isExclusionOnly(ing.name)) {
      return [{ name: ing.name, tag: null, confidence: null, source: null, conflict: false }];
    }
    const statement = readAllergenStatement(ing.name);
    if (statement) {
      return statement.map((s) => ({
        name: s.name, tag: s.tag, confidence: 1, source: 'dictionary', conflict: false,
      }));
    }
    // Carried through, never computed here — this function only decides
    // TAGS, never item order. Absent on Claude-JSON/vision-extracted input
    // (an LLM was never asked to compute position); present when the caller
    // built its input from a local split (ingredient-split.js's own
    // withPosition), the only source position can honestly come from. See
    // panel-facts.js's own "PLUS optional position/bucket" contract.
    const pos = (ing.position != null) ? { position: ing.position, bucket: ing.bucket } : {};
    // A compound ingredient's own sub-ingredient breakdown
    // (ingredient-split.js's subIngredients — computed for every bracketed
    // item, previously read by nothing) is checked too, not just the whole
    // raw string. Live bug, 2026-08-20: findTagByAlias on "Goodles macaroni
    // (wheat flour, chickpea protein, wheat protein, nutrients extracted
    // from broccoli, spinach, kale, pumpkin, sweet potato, ...)" stopped at
    // the FIRST TAG_LIST entry it found ANYWHERE in that whole blob —
    // "other_root_veg" (matched on "sweet potato") — well before it ever
    // reached "wheat", silently missing a real gluten-free violation.
    // Checking each piece on its own finds "wheat" cleanly, since there's
    // nothing else in that short phrase to collide with; picking the
    // highest-severity match via pickBestTag when several pieces match
    // different tags (allergy beats religious/lifestyle/footnote) means a
    // real restriction no longer loses to an incidental word share.
    const subTags = (ing.subIngredients || [])
      .map((sub) => ({ sub, tag: findTagByAlias(sub.name) }))
      .filter((x) => x.tag);
    const candidates = [findTagByAlias(ing.name), ...subTags.map((x) => x.tag)];
    const dictTag = pickBestTag(candidates);
    if (dictTag) {
      // B24 (2026-09-17) — EVERY concerning sub-ingredient is emitted, not just
      // the winner. pickBestTag keeps one tag per item, and that silently drops
      // the rest: "Vegetable Extracts (spinach, beet, shiitake mushroom)" tagged
      // `leafy_veg` off spinach and stopped, so a Jain user (for whom leafy veg
      // is opt-in and OFF by default, while mushroom is ON) was told the product
      // fits their rules. Live, 2/2. Ties go to whichever candidate came first,
      // so which rule survives is an accident of ingredient order.
      //
      // The item's OWN entry is unchanged — same name, same winning tag — so
      // nothing that reads the primary entry sees a difference. The extra tags
      // ride along as additional entries named after the sub-ingredient they
      // came from, which is also what the verdict then says ("Has Shiitake
      // Mushroom" rather than "Has Vegetable Extracts").
      //
      // `derived: true` marks them as not-a-real-line-on-the-label. panel-facts
      // excludes them from its ingredient COUNT, which is user-facing prose
      // ("0 of the 5 ingredients are factory-made") and must keep matching what
      // is printed on the packet.
      //
      // One entry per distinct tag: several sub-ingredients sharing a tag
      // ("spinach, kale" → both leafy_veg) add one entry, not one each.
      const seen = new Set([dictTag.id]);
      const extras = [];
      for (const { sub, tag } of subTags) {
        if (seen.has(tag.id)) continue;
        seen.add(tag.id);
        extras.push({
          name: sub.name,
          tag: tag.id,
          confidence: 1,
          source: 'dictionary',
          conflict: false,
          derived: true,
          ...pos,
        });
      }
      return [{
        name: ing.name,
        tag: dictTag.id,
        confidence: 1,
        source: 'dictionary',
        conflict: !!(ing.tag && ing.tag !== dictTag.id),
        ...pos,
      }, ...extras];
    }
    // Dictionary miss — trust Claude's tag ONLY if it names a real watchlist
    // tag. An invented/unknown tag is discarded (tag: null), never surfaced.
    if (ing.tag && TAGS[ing.tag]) {
      return [{ name: ing.name, tag: ing.tag, confidence: ing.confidence, source: 'model', conflict: false, ...pos }];
    }
    return [{ name: ing.name, tag: null, confidence: ing.confidence, source: null, conflict: false, ...pos }];
  });
}

// ── Split verification (2026-08-09) ─────────────────────────────────────────
// The safety net that makes it acceptable to send Claude the SPLIT items
// instead of the raw label.
//
// The risk with sending only the split list is that a bad split is
// unrecoverable: Claude never sees the label, so it cannot notice that
// "Mono-, Di- and Triglycerides" arrived as two fragments that match nothing.
// Rather than pay to send the label on every scan, check the split in code and
// send the label only when the check fails.
//
// The check is deliberately an OUTCOME test, not a rules test: every watchlist
// tag findable in the raw label must still be findable in at least one split
// item. It therefore catches split bugs that no rule anticipated — including
// ones in rules not yet written — which a per-rule assertion never would.
//
// It cannot see an ingredient that is concerning but absent from the watchlist;
// there is no alias to look for. That gap is covered by the other half of the
// design, where Claude tags names the dictionary doesn't recognise.
export function verifySplitPreservesTags(rawText, items) {
  const inRaw = findAllTagsByAlias(rawText);
  if (!inRaw.length) return { ok: true, dropped: [] };
  const inItems = new Set();
  for (const it of items || []) {
    for (const id of findAllTagsByAlias(it?.name || '')) inItems.add(id);
  }
  const dropped = inRaw.filter((id) => !inItems.has(id));
  return { ok: dropped.length === 0, dropped };
}

// Should this scan send Claude the raw label alongside the split items?
//
// TRUE is the safe answer and the expensive one (roughly +120 input tokens, so
// ~8% on the extraction call). FALSE is the common case: an ordinary comma list
// that split cleanly and preserved every tag.
//
// Returns a REASON rather than a bare boolean so the logs say which trigger
// fired — that is how you learn whether the splitter needs work, or whether a
// label format is showing up that nobody has seen.
export function rawLabelReason(splitResult, verification) {
  if (!splitResult || !splitResult.usable) return 'unusable';
  if (verification && !verification.ok) return `dropped_tags:${verification.dropped.join('+')}`;
  const w = splitResult.warnings || [];
  if (w.length) return `warn:${w[0].split(':')[0]}`;
  const items = splitResult.ingredients || [];
  // One item off a label long enough to be a list means the split almost
  // certainly did not happen — no separator matched, or the whole thing is
  // inside one bracket pair.
  if (items.length === 1 && (items[0].name || '').length > 60) return 'single_long_item';
  // A trailing hyphen is the signature of a fragment: "Mono-" on its own is
  // what a missed hyphen-comma rule leaves behind.
  if (items.some((i) => /-\s*$/.test(i.name || ''))) return 'fragment_hyphen';
  // A source string cut off mid-word leaves a final item with no closing
  // bracket for an opener it contains.
  const last = items.at(-1)?.name || '';
  if ((last.match(/\(/g) || []).length > (last.match(/\)/g) || []).length) return 'truncated_tail';
  return null;
}

// ── OFF structured additives (2026-08-10) ───────────────────────────────────
// OpenFoodFacts parses additives into a STRUCTURED field (`additives_tags`)
// independent of whatever ingredient text a photo or search snippet produced
// — so it catches a code the model never transcribed, or transcribed with no
// name a human would recognise. Values arrive like "en:e322" or "en:e322i".
//
// Deliberately NO suffix-stripping. A live OFF record for Oreo returned
// ["en:e322","en:e322i","en:e500","en:e500ii"] — the PARENT code is already
// present alongside its roman-numeral sub-variant, so nothing is lost by
// leaving "e322i" unmatched on its own. Stripping the suffix would actively
// break a different case: e150a/b/c/d are four genuinely DIFFERENT caramel-
// color substances, not sub-variants of one "e150" — trimming to "e150" would
// match nothing (no such tag exists) where the untrimmed code matches exactly
// right.
//
// Only emits an entry for a code that resolves to a real watchlist tag —
// nothing is invented for an additive we don't recognise. `name` is the bare
// code itself (e.g. "E621"): this field carries no human-readable ingredient
// text, so that is genuinely all that's confirmed. Caller de-dupes against
// text-derived tags, so a nicer name found by the label always wins.
export function tagsFromOffAdditives(additivesTags) {
  const seen = new Set();
  const out = [];
  for (const raw of additivesTags || []) {
    const code = String(raw || '').replace(/^en:/i, '').trim().toLowerCase();
    if (!code) continue;
    const tag = findTagByAlias(code);
    if (!tag || seen.has(tag.id)) continue;
    seen.add(tag.id);
    out.push({ name: code.toUpperCase(), tag: tag.id, confidence: 1, source: 'dictionary' });
  }
  return out;
}

// ── OFF's own pre-structured allergen declaration (build step 8a follow-up,
// INGREDIENT_ENGINE_SPEC.md) ────────────────────────────────────────────────
//
// `allergens_tags` is OFF's own parse of the SAME "Contains:" legal
// declaration parseContainsStatement's regex reads off ingredients_text —
// but pre-structured by OFF into its own taxonomy, no regex needed.
// Preferred by the caller when present; the regex stays as the fallback for
// the common case where a contributor filled in ingredients_text but never
// allergens_tags.
//
// OFF's taxonomy uses ITS OWN slugs (`en:milk`, `en:gluten`), not this
// file's tag ids — a findTagByAlias('gluten') call would either miss or (a
// real risk worth naming) resolve to something that isn't right, so this
// needs an explicit map, not a dictionary lookup.
//
// Deliberately NOT every EU/FSSAI major allergen:
//
//   - `gluten` has no single tag id in watchlist.js — it's a CATEGORY
//     (`gluten_free`, see CATEGORY_ALIASES in watchlist.js) spanning
//     wheat/barley/rye/wheat_starch/oats_cross_contam. This merge mechanism
//     pushes single TAG ids onto taggedIngredients, not categories, and
//     mapping "gluten" onto `wheat` alone would misreport a product whose
//     gluten source is actually barley or rye. Real gap, not solved here —
//     needs a category-aware merge path.
//   - `celery`, `mustard`, `lupin` — real EU-recognised allergens with no
//     tag in TAG_LIST at all yet. Silently ignored, same "no tag, no flag,
//     no guess" discipline the wildcard matcher already follows (§"Wildcard
//     — ingredients we don't recognise").
const OFF_ALLERGEN_MAP = {
  milk: { tag: 'milk_solids', label: 'Milk' },
  eggs: { tag: 'egg', label: 'Eggs' },
  fish: { tag: 'fish_derivatives', label: 'Fish' },
  crustaceans: { tag: 'shellfish', label: 'Crustaceans' },
  molluscs: { tag: 'shellfish', label: 'Molluscs' },
  'tree-nuts': { tag: 'tree_nut', label: 'Tree nuts' },
  nuts: { tag: 'tree_nut', label: 'Tree nuts' },
  peanuts: { tag: 'peanut', label: 'Peanuts' },
  soybeans: { tag: 'soy', label: 'Soybeans' },
  'sesame-seeds': { tag: 'sesame', label: 'Sesame' },
  'sulphur-dioxide-and-sulphites': { tag: 'sulfites', label: 'Sulphites' },
  // Added 2026-08-20 — live bug: OFF declared `en:gluten` for a barcode scan
  // and this table silently dropped it (no entry), so the gluten-free
  // cross-check never fired even though OFF told us directly. gelatin/pork
  // were missing the same way — checked against every id OFF's own allergens
  // taxonomy actually uses (static.openfoodfacts.org/data/taxonomies/
  // allergens.json), not guessed. celery/mustard/lupin/beef/chicken are ALSO
  // on that taxonomy but have no matching watchlist tag yet — out of scope
  // here, would need new tags defined first, not just a table entry.
  gluten: { tag: 'wheat', label: 'Gluten' },
  gelatin: { tag: 'gelatin', label: 'Gelatin' },
  pork: { tag: 'pork', label: 'Pork' },
};

// OFF's `traces_tags` — its "may contain" list (2026-09-24). Same slugs as
// allergens_tags, but each is a PRECAUTION: mapped to the cross_contamination
// tag, never the allergen itself, so it follows the user's "may contain"
// setting like a printed "may contain" line does. A slug with no precaution
// tag (fish, sulphites, gelatin, pork, celery, mustard …) is dropped rather
// than guessed at, same discipline as the allergens table.
const OFF_TRACE_MAP = {
  milk: 'cross_contamination:dairy', eggs: 'cross_contamination:egg',
  crustaceans: 'cross_contamination:shellfish', molluscs: 'cross_contamination:shellfish',
  'tree-nuts': 'cross_contamination:tree_nut', nuts: 'cross_contamination:nuts_unspecified',
  peanuts: 'cross_contamination:peanut', soybeans: 'cross_contamination:soy',
  'sesame-seeds': 'cross_contamination:sesame', gluten: 'cross_contamination:wheat',
};
const TRACE_WORD = {
  milk: 'milk', eggs: 'egg', crustaceans: 'crustaceans', molluscs: 'molluscs', 'tree-nuts': 'tree nuts',
  nuts: 'nuts', peanuts: 'peanuts', soybeans: 'soy', 'sesame-seeds': 'sesame', gluten: 'gluten',
};
export function tagsFromTracesTags(tracesTags) {
  const seen = new Set();
  const out = [];
  for (const raw of tracesTags || []) {
    const slug = String(raw || '').replace(/^en:/i, '').trim().toLowerCase();
    const tag = OFF_TRACE_MAP[slug];
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push({ name: `may contain ${TRACE_WORD[slug]}`, tag, confidence: 1, source: 'dictionary' });
  }
  return out;
}

export function tagsFromAllergensTags(allergensTags) {
  const seen = new Set();
  const out = [];
  for (const raw of allergensTags || []) {
    const slug = String(raw || '').replace(/^en:/i, '').trim().toLowerCase();
    const mapped = OFF_ALLERGEN_MAP[slug];
    if (!mapped || seen.has(mapped.tag)) continue;
    seen.add(mapped.tag);
    out.push({ name: mapped.label, tag: mapped.tag, confidence: 1, source: 'dictionary' });
  }
  return out;
}

// ── Class-labeled additive codes (2026-08-10) ───────────────────────────────
// Found by testing the E-number work against five REAL products: zero of them
// printed "INS 621" the way the FSSAI/ins-prefix aliases assumed. Real labels
// read "Acidity Regulators (330, 296, 334)", "COLOUR (150 d)", "SWEETENER
// (960)" — bare numbers, no E or INS prefix at all. That is the Codex/FSSAI
// DECLARATION convention itself (class name + numeric identification), not a
// shortcut any one manufacturer took, so it needed its own extractor rather
// than a bigger alias list.
//
// SAFETY: a bare 3-4 digit number is never matched in isolation anywhere else
// in this codebase, on purpose — a stray weight, percentage, or UPC fragment
// would false-positive. What makes it safe HERE is the anchor: a number only
// counts when a recognised additive CLASS WORD (Acidity Regulator, Colour,
// Preservative, Emulsifier, Sweetener, Stabiliser, Thickener, ...) appears
// immediately before it, in the same clause. "Acidity Regulator (330)" is
// unambiguous; a bare "330" anywhere else in the text is never touched.
//
// Tested adversarially before being trusted: "Net Wt 330 g", "Contains 7.4%
// cocoa", "Best before 12/2026", and "may contain traces of 330" all
// correctly produce nothing — none carry a class word. "Preservative
// (0.15%)" was a REAL false positive found during that testing (the "15" in
// "0.15%" looked like a 2-digit code) — fixed by requiring 3-4 digits (real
// E/INS numbers start at 100) and rejecting a match immediately after a
// decimal point. Residual, accepted risk: a percentage with exactly 3 digits
// after the decimal ("0.338%") sitting right after a class word with no real
// code present would still slip through. Rare in practice — ingredient
// declarations almost always use 1-2 significant decimal digits — and
// unsolved rather than silently assumed impossible.
//
// The vocabulary is the Codex Alimentarius / FSSAI functional class list
// (CXG 36-1989, cross-checked against Wikipedia's INS article and FSSAI's own
// labelling guidance), not typed from memory.
const ADDITIVE_CLASS_WORDS = [
  'acidity regulator', 'anti-?caking agent', 'anti-?foaming agent', 'antioxidant',
  'bulking agent', "colou?r stabili[sz]er", 'colou?r', 'emulsifying salt', 'emulsifier',
  'firming agent', 'flavou?r enhancer', 'flour treatment agent', 'foaming agent',
  'gelling agent', 'glazing agent', 'humectant', 'preservative', 'propellant',
  'raising agent', 'sequestrant', 'stabili[sz]er', 'sweetener', 'thickener', 'packaging gas',
];
const CLASS_WORD_RE = new RegExp(`\\b(?:${ADDITIVE_CLASS_WORDS.join('|')})s?`, 'gi');
// 3-4 digits, optional single-letter sub-code (with or without a space before
// it), optional 'ins '/'e' prefix already present. The negative lookbehind
// rejects a match starting right after a decimal point (a percentage's
// fractional digits) — see the false positive this caught, above.
const CLASS_TOKEN_RE = /(?<!\.)\b(?:ins\s+|e)?(\d{3,4})\s*([a-d])?\b/gi;

export function tagsFromClassLabeledAdditives(text) {
  const s = String(text || '');
  const codes = [];
  let m;
  CLASS_WORD_RE.lastIndex = 0;
  while ((m = CLASS_WORD_RE.exec(s)) !== null) {
    const after = s.slice(m.index + m[0].length);
    const isParen = /^\s*\(/.test(after);
    const rest = after.replace(/^\s*[:(]?\s*/, '');
    let segment;
    if (isParen) {
      const closeIdx = rest.indexOf(')');
      segment = closeIdx === -1 ? rest.slice(0, 40) : rest.slice(0, closeIdx);
    } else {
      // No paren — colon or bare form. Stop at the next strong boundary
      // (period, semicolon, stray close-paren) or the start of a new
      // Capitalized clause, whichever comes first.
      const boundary = rest.search(/[.;)\n]|\s[A-Z][a-z]/);
      segment = boundary === -1 ? rest.slice(0, 40) : rest.slice(0, boundary);
    }
    CLASS_TOKEN_RE.lastIndex = 0;
    let tm;
    while ((tm = CLASS_TOKEN_RE.exec(segment)) !== null) {
      codes.push(`e${tm[1]}${(tm[2] || '').toLowerCase()}`);
    }
  }
  // Same dictionary, same discipline as tagsFromOffAdditives: only a code
  // that resolves to a real watchlist tag is ever emitted. Nothing invented
  // for a class-labeled number this file doesn't recognise.
  const seen = new Set();
  const out = [];
  for (const code of codes) {
    const tag = findTagByAlias(code);
    if (!tag || seen.has(tag.id)) continue;
    seen.add(tag.id);
    out.push({ name: code.toUpperCase(), tag: tag.id, confidence: 1, source: 'dictionary' });
  }
  return out;
}

// What Claude actually receives on a STRUCTURED-source scan (OpenFoodFacts or
// USDA), given a split and the gate's verdict.
//
// The split list replaces the raw label rather than accompanying it, because
// it carries the same words in the same order — renumbering costs ~12 tokens
// where sending both costs ~120. What it buys is that item boundaries are
// decided by code, so Claude cannot drop, merge, or invent one. That matters:
// this call has truncated before under load (identify.js records a 700-token
// cut-off), and a silently shortened ingredient list produces a clean verdict
// with no gap to notice.
//
// When the gate fires the label rides along and Claude gets the last look, at
// the higher token cost. That path is the exception by design — all three live
// OpenFoodFacts records tested parse clean and open no gate.
//
// NOT for the Brave path. Brave returns arbitrary web text, so the splitter
// would produce confident nonsense from marketing copy, and Claude's real job
// there is judging whether the text describes this product at all
// (`ingredients_found`) — a judgment a numbered list would quietly discard.
export function buildExtractionInput(rawText, split, reason) {
  const list = (split?.ingredients || []).map((i, n) => `${n + 1}. ${i.name}`).join('\n');
  const advisory = (split?.advisory || []).length
    ? `\n\nAllergen advisory from the same label:\n${split.advisory.join('\n')}`
    : '';
  if (!reason) {
    return `This product's ingredient list, already split into ${split.ingredients.length} items.\n`
      + `Label each one. Do not add, merge, or drop any:\n${list}${advisory}`;
  }
  return `Full label text:\n${rawText}\n\n`
    + `I split this into ${split.ingredients.length} items, but the split may be unreliable `
    + `(${reason}). Use the full text above to correct it if needed:\n${list}${advisory}`;
}
