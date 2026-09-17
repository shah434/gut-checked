// ============================================
// diet-allergy-parser.js — free-text "vegetarian, allergic to peanuts and
// sesame" parsing for the onboarding redesign's typed path (item 2 of the
// sequencing plan, 2026-07-24).
//
// Two-tier, matching the two agreed approaches:
//   1. Dictionary-first — reuses the SAME sources of truth as everywhere
//      else in the app (DIET_PICK_MAP for diet words, TAGS/findTagByAlias
//      for allergy words). Zero Claude calls, zero hallucination risk, for
//      the (expected-common) case where the user's phrasing matches known
//      vocabulary. parseDietAndAllergiesLocally is pure — no I/O, always
//      safe to call, always instant.
//   2. Ask, don't guess — whatever the dictionary can't resolve gets ONE
//      Claude call (resolveUnresolvedAllergyTerms), constrained to the same
//      known-tag vocabulary and the same "never invent a tag, null beats a
//      wrong guess" discipline as edit-parser.js. Whatever is STILL
//      unresolved after that must become a targeted clarifying question —
//      this module never silently drops a term and never guesses one, on
//      either tier. Building that question is the caller's job (it depends
//      on message-flow context this module doesn't have); this module's
//      contract is just to always tell the caller exactly which raw terms,
//      if any, still need a human answer.
//
// NOT wired into worker.js/rebuild-food.js yet — the merged verdict+button
// message this typed path lives inside hasn't been built. This is the
// derisking piece: get the parsing contract right and well-tested in
// isolation first.
// ============================================

import {
  TAG_LIST, TAGS, TIERS, findTagByAlias, findCategoryByAlias, categoryMentionedForTag,
} from './watchlist.js';
// categoryRuleId only — profile-edit.js owns the 'category:' prefix convention
// and this module must not re-spell it. No cycle: profile-edit.js imports only
// profiles.js and watchlist.js, neither of which reaches back here.
import { categoryRuleId } from './profile-edit.js';
import { DIET_PICK_MAP } from './onboarding.js';
import { callClaude } from './claude.js';

// word/phrase -> DIET_PICK_MAP key. Derived references, not a hand-typed
// duplicate of the picks themselves (DIET_PICK_MAP stays the single source
// of truth for what base_diet/religious_overlay a pick actually writes) —
// this only adds the free-text SPELLINGS a picker row doesn't need. No
// synonym for "no onion garlic": NONG was retired as a standalone identity
// (2026-07-24) — that phrasing should fall through unresolved, not silently
// resolve to Jain or BAPS on our own guess.
const DIET_WORD_TO_PICK_KEY = {
  // 2026-08-19 diet-word audit (same class as the category-alias audit):
  // 'veggie'/'vegetarianism'/'veganism'/'jainism'/'eggitarian' were MISSES —
  // "I'm veggie" silently fell through unresolved. Worse, 'non veg' (the
  // space variant) matched the bare 'veg' entry and resolved to VEGETARIAN —
  // the exact opposite of what it means. Longest-first matching (below) keeps
  // every two-word entry ahead of the bare 'veg' it contains.
  vegetarian: '1', veg: '1', veggie: '1', vegetarianism: '1',
  eggetarian: '2', eggitarian: '2',
  vegan: '3', veganism: '3',
  jain: '4', jainism: '4',
  swaminarayan: '6', baps: '6',
  'non-vegetarian': '7', 'non vegetarian': '7', nonveg: '7', 'non-veg': '7', nonvegetarian: '7', 'non veg': '7',
};

const RE_ESC = /[.*+?^${}()|[\]\\]/g;
const esc = (s) => s.replace(RE_ESC, '\\$&');

// Longest phrase first so "non-vegetarian" wins over a bare "veg" appearing
// inside it, same convention watchlist.js's alias matching already uses.
const DIET_WORDS_BY_LENGTH = Object.keys(DIET_WORD_TO_PICK_KEY).sort((a, b) => b.length - a.length);

// The plain (unsorted) word list, same single source of truth. commands.js's
// unrecognizedDietDeclaration uses it to recognize a NEGATED known diet
// ("im not veg", "im not vegetarian") as a meat-family declaration rather
// than a miss of the positive word — the negation is the whole point, and
// "im not veg" must never resolve to Vegetarian.
export const DIET_WORDS = Object.keys(DIET_WORD_TO_PICK_KEY);

// Exposed for tests/vocabulary-integrity.test.js — the structural guards
// behind the recurring "hand-made word list silently misses a phrase /
// matches the wrong one" bug class. Same __test convention as ask-ledger.js.
export const __test = { DIET_WORD_TO_PICK_KEY };

function findDietWord(text) {
  const norm = (text || '').toLowerCase();
  for (const word of DIET_WORDS_BY_LENGTH) {
    if (new RegExp(`\\b${esc(word)}\\b`, 'i').test(norm)) return word;
  }
  return null;
}

// First-person self-declaration gate (2026-07-25) — required before a bare
// diet word is treated as "the user is stating THEIR OWN diet" rather than
// an incidental mention. Without this, "is this vegetarian?" (a food
// question) would be indistinguishable from "I'm vegetarian" (a profile
// statement) to anything that just checks for the word "vegetarian".
// Requires the self-declaration phrase to IMMEDIATELY precede the diet word
// ("i'm vegetarian", "i am a vegan", "im jain") — not just present anywhere
// in the message. Exported for commands.js's spontaneous-diet-statement
// handler; separate from parseDietAndAllergiesLocally above, which is used
// ONLY as a reply to an active diet_pick ask, where the question itself
// already establishes context and no first-person signal is needed.
export function hasSelfDeclaredDiet(text) {
  const norm = (text || '').toLowerCase();
  return DIET_WORDS_BY_LENGTH.some((word) =>
    new RegExp(`\\bi\\s*(?:'?m|am)\\s+(?:a\\s+)?${esc(word)}\\b`, 'i').test(norm)
  );
}

// Requires an explicit signal word ("allergic"/"allergy"/"allergies") before
// treating anything as an allergy claim — deliberately conservative. Without
// this, "halal, peanuts and tree nuts" would have to GUESS whether "peanuts"
// means "I have a peanut allergy" or "this product has peanuts in it,
// unrelated to me" — on a safety-critical field, that ambiguity has to
// resolve to "ask," not "assume," and requiring the signal word is the
// cheapest way to avoid ever needing to ask about the common case at all.
const ALLERGY_CLAUSE_RE = /\ballerg(?:ic|y|ies)\w*\b\s*(?:to|:)?\s*(.+)/i;

// Splits the captured allergy clause into candidate terms. ","/"and"/"&"/"+"
// all commonly join a list in this shape of sentence.
// B42 (2026-09-17) — a term whose leading word NEGATES it is an exclusion, not
// an allergy.
//
// Live: "I am also allergic to sesame, not almonds" answered "Done — I'll flag
// Sesame allergy, Tree nut allergy for you now." The split returned
// ["sesame", "not almonds"] and the resolver found the food inside the second
// while ignoring the word in front of it.
//
// Dropped here, in the splitter, rather than at the resolver: this is the one
// place that decides what counts as a term, and it already trims punctuation
// for the same reason. Over-flagging is the safe direction and the user can
// remove it, which is why this was S4 — but telling someone you have flagged
// the exact thing they just ruled out is its own small betrayal.
const NEGATED_TERM_RE = /^(?:not|no|never|except|apart from|other than|besides)\b/i;

function splitAllergyClause(clause) {
  return clause
    .split(/,|\band\b|&|\+/i)
    .map((s) => s.trim().replace(/[.!?]+$/, ''))
    .filter(Boolean)
    .filter((s) => !NEGATED_TERM_RE.test(s));
}

// Given free text, returns the candidate allergy terms following an
// "allergic to"/"allergy:"-style signal — [] if no such signal is present
// at all. Exported so edit-parser.js's general conversational-edit path can
// reuse the SAME extraction (rather than re-deriving its own), for phrasing
// this specific ("allergic to X") rather than its own broader "flag X for
// me"/"I eat X now" cases.
export function extractAllergyClauseTerms(text) {
  const match = (text || '').match(ALLERGY_CLAUSE_RE);
  return match ? splitAllergyClause(match[1]) : [];
}

// Trailing form: "add peanut and sesame allergy"/"...allergies" — the
// signal word comes AFTER the terms, not before ("allergic to X"). Live
// bug, 2026-07-26: "add peanut and seasame allergy" fell through to
// edit-parser.js's Claude-only single-{action,tag} fallback (no dictionary
// path recognized this word order at all), which silently kept only
// "peanut" and dropped the second term with zero explanation — same bug
// class the leading form and "flag X, Y for me" were already fixed for,
// just a different sentence shape neither of those regexes covers.
// `\w*` after allerg(?:y|ies|ens?) absorbs a trailing "s" typo etc;
// deliberately does NOT match "allergic" (that's the leading form's signal
// word). The `ens?` alternative (2026-08-22) covers "allergen"/"allergens" —
// a different word from "allergy" (allerg-EN vs allerg-Y), which `\w*`
// alone can never bridge since it only extends a match, never changes the
// letters immediately after "allerg". Same fix as RE_EDIT_SIGNAL
// (edit-parser.js) and commands.js's RULE_NOUN family.
const ALLERGY_TRAILING_RE = /^(?:i'?m\s+|i\s*am\s+)?(?:also\s+)?(?:add|flag|include)?\s*(.+?)\s*allerg(?:y|ies|ens?)\w*\b/i;

export function extractTrailingAllergyClauseTerms(text) {
  const match = (text || '').match(ALLERGY_TRAILING_RE);
  return match ? splitAllergyClause(match[1]) : [];
}

// Only ALLERGY-tier tags are accepted here — a term resolving to a
// RELIGIOUS/LIFESTYLE-tier tag (e.g. someone typing "allergic to onion" by
// mistake) is treated as unresolved, not silently written as an allergy.
// Exported for the same reuse reason as extractAllergyClauseTerms above.
export function resolveAllergyTerm(term) {
  const tag = findTagByAlias(term);
  if (tag && tag.tier === TIERS.ALLERGY) return tag.id;
  return null;
}

// Resolve ONE declared restriction term to whatever actually expresses it —
// a whole watchlist CATEGORY when no single tag can ("gluten", "dairy"), or
// an allergy-tier TAG otherwise. Returns { kind: 'category'|'tag', id } or
// null when nothing matches.
//
// Category FIRST, deliberately (2026-07-27): "milk" matches both the
// milk_solids tag and the dairy_free category, and the category is the
// honest reading of a declared milk allergy — it's also exactly what the
// user would have got by TAPPING "Dairy-free", which is the asymmetry this
// closes. Everything else falls through to the existing tag path unchanged,
// so peanut/sesame/soy/shellfish/egg keep resolving to their tag.
// The exact-alias lookup above is not enough on its own, because the TAG
// lookup underneath it is fuzzy containment while this one is exact: any
// phrasing that isn't a verbatim alias sails past the category and lands on a
// narrow tag. Live on staging 2026-07-27 via the sibling Haiku path, and
// reproduced here with no Claude call at all —
//   "allergic to all milk products" -> the milk_solids TAG
// which left ghee, paneer, whey and lactose reading SAFE for a declared milk
// allergy. categoryMentionedForTag re-checks the user's own words against the
// tag we landed on and widens only when the tag is genuinely inside the
// category they named. See watchlist.js for why both halves are required.
export function resolveRestrictionTerm(term) {
  const categoryId = findCategoryByAlias(term);
  if (categoryId) return { kind: 'category', id: categoryId };
  const tagId = resolveAllergyTerm(term);
  if (!tagId) return null;
  const widened = categoryMentionedForTag(term, tagId);
  return widened ? { kind: 'category', id: widened } : { kind: 'tag', id: tagId };
}

// Pure, no I/O. Given raw free text, resolves whatever the dictionary can
// on its own and reports back exactly what's left over.
//
// Returns:
//   diet                  — DIET_PICK_MAP entry (has base_diet, optionally
//                            religious_overlay, and label) | null if no diet
//                            word was found in the text at all
//   resolvedCategories    — [categoryId, ...] — terms that name a whole
//                            watchlist category rather than one tag
//                            ("gluten", "dairy"); see resolveRestrictionTerm
//   resolvedAllergyTags   — [tagId, ...] — dictionary-confirmed allergy tags
//   unresolvedAllergyTerms — [rawTerm, ...] — text that followed an
//                            "allergic to"-style signal but didn't match any
//                            known allergy tag. Empty array (not null) when
//                            no allergy clause was found at all — that's a
//                            valid "diet only, no allergies mentioned" input,
//                            not a parse failure.
// "<something>-free" said ANYWHERE in the message, not only inside an
// "allergic to ..." clause.
//
// B49 (2026-09-17, S1): "I am gluten free and allergic to peanuts" flagged
// peanut and dropped gluten SILENTLY — no rule, no refusal, nothing said —
// and a wheat-flour label then returned ✅ to someone who had declared
// themselves gluten free one message earlier. The allergy clause is the only
// thing that was being read, so a free-from declaration sitting OUTSIDE it
// (before it, or after a second "I am") fell on the floor.
//
// Resolution goes through resolveRestrictionTerm, which is the resolver that
// knows CATEGORIES. Its sibling resolveAllergyTerm returns null for every one
// of them — `gluten`, `dairy`, `celiac`, `coeliac` — which is the root cause
// B49 traced, and the reason "flag gluten" is refused by a message that
// advertises gluten as flaggable three lines later.
//
// Only CATEGORY results are taken. A bare tag matching "<x> free" would be a
// coincidence of wording rather than a declaration, and the allergy clause
// already owns the tag case.
const RE_FREE_FROM_TERM = /\b([a-z][\w-]{2,})[\s-]free\b/gi;

// Negation has to be checked, or "I'm not gluten free anymore" would ADD the
// rule it is removing. Same guard family as edit-parser's NEGATED_ALLERGY_RE.
const RE_FREE_FROM_NEGATED = /\b(?:not|no longer|isn'?t|aren'?t|never)\b[^.!?]{0,24}?[\w-]+[\s-]free\b/i;

// Words that appear as "<x>-free" on packaging as MARKETING, never as a rule
// somebody sets. Without this, a sentence mentioning "sugar free" would try to
// create a sugar rule the app has no concept of.
const FREE_FROM_NOT_A_RULE = new Set(['sugar', 'fat', 'alcohol', 'caffeine', 'calorie', 'carb', 'cholesterol', 'hassle', 'worry', 'risk']);

export function extractFreeFromCategories(text) {
  const t = (text || '').trim();
  if (!t || RE_FREE_FROM_NEGATED.test(t)) return [];
  const out = [];
  for (const m of t.matchAll(RE_FREE_FROM_TERM)) {
    const term = m[1].toLowerCase();
    if (FREE_FROM_NOT_A_RULE.has(term)) continue;
    const resolved = resolveRestrictionTerm(`${term} free`);
    if (resolved?.kind === 'category' && !out.includes(resolved.id)) out.push(resolved.id);
  }
  return out;
}

export function parseDietAndAllergiesLocally(text) {
  const raw = (text || '').trim();
  const dietWord = findDietWord(raw);
  const diet = dietWord ? DIET_PICK_MAP[DIET_WORD_TO_PICK_KEY[dietWord]] : null;

  const clauseMatch = raw.match(ALLERGY_CLAUSE_RE);
  const resolvedAllergyTags = [];
  const resolvedCategories = [];
  const unresolvedAllergyTerms = [];

  if (clauseMatch) {
    for (const term of splitAllergyClause(clauseMatch[1])) {
      // A diet word leaking into the tail via comma-splitting ("allergic to
      // peanuts, vegetarian") is diet info, not a missed allergy — it was
      // already captured above; drop it here rather than reporting it as
      // an unresolved allergy term.
      if (findDietWord(term)) continue;
      const resolved = resolveRestrictionTerm(term);
      if (!resolved) {
        unresolvedAllergyTerms.push(term);
        continue;
      }
      const bucket = resolved.kind === 'category' ? resolvedCategories : resolvedAllergyTags;
      if (!bucket.includes(resolved.id)) bucket.push(resolved.id);
    }
  }

  // B49: merge in any "<x>-free" declaration from anywhere in the message.
  // After the loop above, so an explicit allergy clause still wins the
  // ordering, and de-duped so "gluten free and allergic to gluten" is one rule.
  for (const categoryId of extractFreeFromCategories(raw)) {
    if (!resolvedCategories.includes(categoryId)) resolvedCategories.push(categoryId);
  }

  // A term the clause splitter could not place ("I am gluten free" — it keeps
  // the repeated "I am ") must not ALSO be reported as untrackable once the
  // free-from pass has resolved it. Leaving it in produced the worst of both:
  // the rule is created AND the user is told "I can't track that yet".
  const placed = new Set(resolvedCategories);
  for (let i = unresolvedAllergyTerms.length - 1; i >= 0; i--) {
    const fromTerm = extractFreeFromCategories(unresolvedAllergyTerms[i]);
    if (fromTerm.length && fromTerm.every((c) => placed.has(c))) {
      unresolvedAllergyTerms.splice(i, 1);
    }
  }

  return { diet, resolvedAllergyTags, resolvedCategories, unresolvedAllergyTerms };
}

// The vocabulary offered to the residue parser — allergy-tier tags only,
// cross-contamination ids excluded (a user states an allergy, never a
// cross-contamination warning).
function allergyTagIdList() {
  return TAG_LIST
    .filter((t) => t.tier === TIERS.ALLERGY && !t.id.startsWith('cross_contamination:'))
    .map((t) => t.id)
    .join(', ');
}

function buildResidueParserPrompt(terms) {
  return `A user is telling a food-safety bot about their food allergies in free text. For each of the UNRECOGNIZED terms below, decide whether it names one of the KNOWN ALLERGY TAG IDS, or genuinely matches none of them. Reply ONLY with a compact JSON array, same order as the terms, no other text:
[{"term":"<the term exactly as given>","tag":"<one tag id from the list below, or null>"}]

KNOWN ALLERGY TAG IDS: ${allergyTagIdList()}

TERMS: ${JSON.stringify(terms)}

RULES:
- Never invent a tag id that isn't in the list above.
- Match by MEANING, not spelling — "prawns" -> shellfish, "gluten intolerant" -> gluten_free, "lactose intolerant" -> lactose... but only if "lactose" is itself in the list; otherwise use the closest listed tag or null.
- If a term is genuinely AMBIGUOUS between two tags (e.g. "nuts" could mean peanut or tree_nut), use null — never guess between them.
- If nothing in the list matches, use null. null is always safer than a wrong tag.

Reply with JSON only.`;
}

// I/O — one Claude call for whatever parseDietAndAllergiesLocally couldn't
// resolve on its own. Only ever called with the LEFTOVER terms, never the
// whole message — keeps the prompt small and keeps this call skippable
// entirely when the dictionary already resolved everything.
//
// Returns [{ term, tag }] in the SAME order as `terms`. `tag` is a real tag id,
// a `category:` RULE id when the term names a whole category (this prompt lists
// tag ids only, so "any dairy" comes back as one arbitrary member tag —
// widened here by the same rule the dictionary path uses, since a caller
// feeding this to planAddRules must not get the narrow reading), or null
// (never invented, never a guess between two candidates — matches
// edit-parser.js's discipline). Returns `terms.map(term => ({term, tag:
// null}))` on any API/parse failure — same null-means-fall-back-gracefully
// contract as callClaude itself, just shaped as "nothing resolved" rather
// than a bare null, since the caller needs to know WHICH terms to ask about
// even when this call fails outright.
export async function resolveUnresolvedAllergyTerms(terms, env) {
  const fallback = () => terms.map((term) => ({ term, tag: null }));
  if (!terms.length) return [];
  try {
    const raw = await callClaude(
      [{ role: 'user', content: 'Parse the terms.' }],
      buildResidueParserPrompt(terms),
      env,
      200
    );
    if (raw === null) return fallback();
    const m = raw.match(/\[[\s\S]*\]/);
    if (!m) return fallback();
    const parsed = JSON.parse(m[0]);
    if (!Array.isArray(parsed)) return fallback();

    // Re-key by term rather than trusting array order/length from the
    // model — a dropped or reordered entry must not silently misattribute
    // one term's resolution to a different term.
    const byTerm = new Map();
    for (const entry of parsed) {
      if (!entry || typeof entry.term !== 'string') continue;
      const tagId = typeof entry.tag === 'string' ? entry.tag : null;
      const valid = tagId && TAGS[tagId] && TAGS[tagId].tier === TIERS.ALLERGY;
      byTerm.set(entry.term, valid ? tagId : null);
    }
    return terms.map((term) => {
      const tag = byTerm.has(term) ? byTerm.get(term) : null;
      const widened = categoryMentionedForTag(term, tag);
      return { term, tag: widened ? categoryRuleId(widened) : tag };
    });
  } catch (err) {
    console.log(`[diet-allergy-parser] residue_parse_fail err=${err.message}`);
    return fallback();
  }
}
