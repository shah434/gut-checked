// ============================================
// edit-parser.js — conversational profile-edit parser (P1-35/P1-52,
// docs/PRD.md F3/F5). Haiku-backed, not a regex: phrasing varies too much
// ("remove gelatin", "stop flagging MSG", "I eat potatoes now", "but I eat
// eggs") for pattern matching to cover reliably. This is the minority path
// — most users tap, they don't type — so it exists to make THAT path
// correct, not so any feature depends on it.
//
// Returns a structured action or the null sentinel on any failure (same
// contract as callClaude/route-fallback.js) — the caller must handle null
// by NOT applying any edit and falling through to normal routing.
// ============================================

import { callClaude } from './claude.js';
import {
  TAGS, findTagByAlias, findCategoryByAlias, categoryMentionedForTag,
} from './watchlist.js';
import { canUnflag, categoryRuleId, CATEGORY_RULE_PREFIX } from './profile-edit.js';
import { extractAllergyClauseTerms, extractTrailingAllergyClauseTerms, resolveRestrictionTerm, extractFreeFromCategories } from './diet-allergy-parser.js';

const VALID_ACTIONS = new Set(['flag', 'unflag', 'unclear']);

// Multi-target "flag X, Y[, and Z] for me" (2026-07-25 live bug): the
// Claude-based parser below has a strict single-{action,tag} contract —
// "can you flag peanut, shellfish for me?" silently kept only "peanut" and
// dropped "shellfish" with no error, no message, nothing. Dictionary-first,
// general tag lookup (not allergy-tier-restricted — "flag onion for me" is
// a real, valid single-tag request too, just never a multi one in
// practice). Only engages when the clause actually names 2+ terms; a
// single-item "flag honey for me" still goes to Claude unchanged below —
// this only ever ADDS coverage for the multi-item shape Claude's prompt was
// never asked to produce, never changes the single-item outcome.
// Two shapes: "flag X, Y for me" (the "for me" wrapper marks the clause
// end) and "also flag X, Y" (no "for me" required — "also flag" is itself
// an unambiguous signal, so the clause just runs to the end of the string).
const FLAG_CLAUSE_RE = /\bflag\b\s*(.+?)\s*\bfor me\b/i;
const ALSO_FLAG_CLAUSE_RE = /\balso flag\b\s*(.+)$/i;

// "add X, Y as/to (my) restriction(s)/profile/diet" (2026-07-26 fix): same
// bug class as the two clauses above and the trailing-allergy form below —
// "add peanut and sesame as restriction" matched none of them (no "flag"
// verb, no "allergy" signal word) and fell straight through to Claude's
// single-tag contract, which silently kept only "peanut". RE_EDIT_SIGNAL in
// commands.js already treats `add ... restrictions?|profile|diet` as an edit
// signal — this clause covers the same phrasing on the multi-term side so it
// doesn't silently degrade to one tag once it gets here.
const ADD_RESTRICTION_CLAUSE_RE = /\badd\b\s*(.+?)\s*(?:as|to)\s*(?:my\s+)?(?:restrictions?|profile|diet)\b/i;

// "I avoid X, Y and Z" / "we don't eat X, Y and Z" (B36, 2026-09-17) — the
// fourth clause shape, and the one an ordinary person actually uses. Same bug
// class as the three above and fixed the same way, because it was still
// falling through to Claude's single-tag contract and silently keeping one.
//
// Measured live before the fix, on clean users:
//   "I avoid mushroom, onion and garlic" -> flagged mushroom only
//   "I avoid mushroom and honey"         -> flagged mushroom only
//   "I avoid onion, garlic and mushroom" -> flagged allium family only
// Always the FIRST item, whatever it was — plain positional truncation, not
// the onion+garlic->allium grouping (which is correct, and merely disguised
// the pattern in the original report). The reply said "Done", so the user is
// told their rules are set when they are not, and a later scan of the dropped
// food came back "✅ Fits your rules".
//
// Verbs kept to the unambiguous avoidance ones. "I don't eat X" is included
// here for its MULTI-term form only: the single-term case still goes to
// Claude below, which is what tells "I don't eat eggs" apart from "I eat eggs
// now" — this clause never sees a single-term input, because the shared
// `terms.length < 2` guard returns null first.
const AVOID_CLAUSE_RE = /\b(?:avoid|avoiding|(?:do(?:es)?n'?t|do not|cannot|can'?t|won'?t)\s+eat|stay away from|steer clear of)\b\s*(.+)$/i;

function splitClauseTerms(clause) {
  return clause
    .split(/,|\band\b|&|\+/i)
    .map((s) => s.trim().replace(/[.!?]+$/, ''))
    .filter(Boolean);
}

// One term -> a rule id, for the general (non-allergy-worded) clauses below.
// Category first, same precedence and reasoning as resolveRestrictionTerm;
// then the general tag lookup, which — unlike resolveRestrictionTerm's — is
// NOT restricted to allergy tier, because "flag onion for me" is a real and
// valid request here.
function resolveClauseTerm(term) {
  const categoryId = findCategoryByAlias(term);
  if (categoryId) return categoryRuleId(categoryId);
  const tagId = findTagByAlias(term)?.id || null;
  if (!tagId) return null;
  // Same exact-vs-fuzzy asymmetry resolveRestrictionTerm has to correct: the
  // category lookup above is exact, this one is containment, so "flag all milk
  // products and peanut for me" landed on the milk_solids TAG (2026-07-27).
  const widened = categoryMentionedForTag(term, tagId);
  return widened ? categoryRuleId(widened) : tagId;
}

// Returns { tags: [tagId,...], unresolvedTerms: [term,...] } — tags deduped,
// in first-seen order. null when the clause has fewer than 2 terms (the
// caller falls back to the single-tag Claude path unchanged).
function tryMultiFlagClause(text) {
  const match = (text || '').match(FLAG_CLAUSE_RE)
    || (text || '').match(ALSO_FLAG_CLAUSE_RE)
    || (text || '').match(ADD_RESTRICTION_CLAUSE_RE)
    || (text || '').match(AVOID_CLAUSE_RE);
  if (!match) return null;
  const terms = splitClauseTerms(match[1]);
  if (terms.length < 2) return null;
  const tags = [];
  const unresolvedTerms = [];
  for (const term of terms) {
    const rule = resolveClauseTerm(term);
    if (rule) {
      if (!tags.includes(rule)) tags.push(rule);
    } else {
      unresolvedTerms.push(term);
    }
  }
  return { tags, unresolvedTerms };
}

// The 'unflag' permission rule now lives in profile-edit.js (canUnflag),
// next to the code that applies the write — it was defined here and
// re-derived independently in profile-view.js's removableRules, two
// implementations of one rule that were only informally kept in step.
// Checked HERE rather than at each call site so a future caller can't skip
// it: without it, "I eat gelatin now" would silently turn a hard religious/
// allergy ❌ into ✅ for every future scan.

// Dictionary unflag (2026-07-25 fix, same bug class as the flag side
// above): "remove peanut and shellfish"/"I don't have peanut or shellfish
// allergies anymore" used to silently keep only ONE tag via Claude's
// single-tag contract. Bounded to the clear, unambiguous verb triggers
// RE_EDIT_SIGNAL itself already recognizes for unflag (remove/unflag/stop
// flagging/don't flag/no longer flag) — NOT "I eat X now"/"I don't eat X"
// phrasing, which stays Claude-only: per-item tense genuinely varies
// message to message ("I eat gelatin but not honey") in a way a naive
// comma/and split can't safely disambiguate, and this module's whole
// reason for existing is refusing to guess on that kind of ambiguity.
// canUnflag is applied per tag here (not deferred to the caller) — same
// safety posture as the single-tag path, just partitioned three ways
// instead of two: allowed to unflag, refused (core tag, no override
// mechanism), or unresolved (no matching tag at all).
//
// It takes ONE term as readily as several (2026-07-27). It used to require
// two, which sent every single-term removal to Claude — whose prompt lists
// TAG ids only, so it cannot express "gluten" or "dairy" at all and answers
// with an arbitrary member tag instead. The result was a removal that got
// REFUSED for naming a rule the user is perfectly entitled to drop:
//
//   "remove gluten and peanut" -> unflag [category:gluten_free, peanut]  (right)
//   "remove gluten"            -> refused [wheat]                        (wrong)
//
// The 2+ bound is right on the FLAG side, where it exists so a single-item
// "flag honey for me" keeps Claude's broader alias understanding. Removal is
// different: the verbs above are unambiguous, and a term the dictionary can't
// place still falls through to Claude untouched, because the caller only takes
// this path when something actually resolved.
const UNFLAG_CLAUSE_RE = /\b(?:remove|unflag|stop flagging|don'?t flag|no longer flag)\b\s*(.+)$/i;

function tryUnflagClause(text, user) {
  const match = (text || '').match(UNFLAG_CLAUSE_RE);
  if (!match) return null;
  const terms = splitClauseTerms(match[1]);
  if (!terms.length) return null;
  const allowedTags = [];
  const refusedTags = [];
  const unresolvedTerms = [];
  for (const term of terms) {
    const rule = resolveClauseTerm(term);
    if (!rule) { unresolvedTerms.push(term); continue; }
    if (allowedTags.includes(rule) || refusedTags.includes(rule)) continue; // dedupe
    // A confirmed CATEGORY is removable on the same principle as a personal
    // tag — the user set it themselves — so it never goes through canUnflag,
    // which only speaks tags. planUnflag enforces REMOVABLE_CATEGORIES and
    // reports anything it refuses.
    if (rule.startsWith(CATEGORY_RULE_PREFIX) || canUnflag(user, rule)) allowedTags.push(rule);
    else refusedTags.push(rule);
  }
  return { allowedTags, refusedTags, unresolvedTerms };
}

// Haiku's prompt lists TAG ids only — it has no way to answer "dairy" or
// "gluten", which no single tag expresses. Asked to pick one anyway, it picks
// an arbitrary member: "I'm sensitive to dairy" came back as `whey_casein`
// live (2026-07-27), which flagged whey and left milk solids, ghee, paneer and
// lactose all reading SAFE — the same coverage hole the wheat/barley/rye fix
// closed for the dictionary paths, still open on this one. (Round 4's
// avoidance patterns are what made this phrasing reach the parser at all, so
// the gap and its reachability landed together.)
//
// So: when the user's own words name a CATEGORY, and the tag the parser
// resolved is inside it, store the category instead. Both halves are required
// — the tag alone would over-widen a plain "flag milk_solids", and the word
// alone would let a product claim confirm a category.
//
// FLAG direction only, deliberately. Widening a flag errs toward flagging more
// than asked, which is the safe direction; widening an UNFLAG would strip more
// protection than the user asked to remove. The removal side already fails
// honestly instead — planUnflag deletes the tag rule it was given and then
// tells the user the category rule survived ("I've removed your own wheat rule
// — but I'll still flag wheat, because it's part of your Gluten-free
// profile"), which is a correct, if wordy, answer rather than a silent one.
function widenToNamedCategory(text, tag) {
  const categoryId = categoryMentionedForTag(text, tag);
  return categoryId ? categoryRuleId(categoryId) : tag;
}

function buildParserPrompt() {
  const tagIds = Object.keys(TAGS).join(', ');
  return `You parse ONE WhatsApp message as a request to edit a dietary profile, for a Jain/vegetarian food-safety bot. Reply ONLY with compact JSON, no other text:
{"action":"flag"|"unflag"|"unclear","tag":"<one tag id from the list below, or empty>","reason":"<only when action is unclear: no_matching_tag | not_an_edit>","term":"<only when reason is no_matching_tag: the food/ingredient word the user actually used>"}

KNOWN TAG IDS (use ONLY these — never invent one, never use a synonym as the tag value):
${tagIds}

RULES:
- "unflag": the user wants an ingredient to STOP being flagged going forward — "remove gelatin", "stop flagging MSG", "I eat potatoes now", "but I eat eggs", "unflag onion", "don't flag garlic".
- "flag": the user wants an ingredient to START being flagged — "flag peanut", "flag peanut for me", "also flag soy", "I don't eat mushrooms", "add dairy to my restrictions".
- "unclear": the message isn't a profile-edit request at all, OR it names something with no matching tag id in the list above. Never guess a close-but-wrong tag — "unclear" with an empty tag is always safer than a wrong tag. ALWAYS set "reason" when action is "unclear":
    - "no_matching_tag" — the user IS asking to flag/avoid a food, but nothing in the tag list matches it ("allergic to shellfish", "flag mustard for me", "I can't eat celery"). Also set "term" to the food word they used, lowercase, singular. This includes AMBIGUOUS words that could map to more than one tag ("nuts" — could be peanut or tree_nut): set term to that word rather than picking one.
    - "not_an_edit" — the message isn't a profile-edit request at all (a question, a greeting, a scan comment).
- Map the food/ingredient NAME the user used to the closest matching tag id's CONCEPT (e.g. "onion powder" → onion tag id if one exists in the list, "eggs" → the egg tag id). If genuinely nothing in the list matches, use "unclear".
- This is about the dietary/religious/allergy PROFILE only. A question ("is this vegan?", "can I eat gelatin?") is NOT an edit request — that's "unclear".

Reply with JSON only.`;
}

// ONE return shape, always (or `null` on API/parse failure — the caller must
// then apply nothing and fall through to normal routing).
//
//   flag:       [ruleId, ...]  rules to start applying
//   unflag:     [ruleId, ...]  rules to stop applying — already permission-
//                              checked (canUnflag), so the caller may apply
//                              them directly
//   refused:    [ruleId, ...]  the user asked to stop applying these, but
//                              they're core to the profile they confirmed and
//                              have no override mechanism anywhere in the app
//   unresolved: [term, ...]    they named a food we can't map to anything —
//                              the caller MUST say so out loud
//   reason:     null | 'not_an_edit'
//
// Previously this returned FOUR different shapes ({tag} / {tags,
// unresolvedTerms} / {tags, refusedTags, unresolvedTerms} / {action:
// 'refused', tag}, plus an 'unclear' variant), and every caller wrote
// `parsed.tags || [tag]`. That is how terms kept getting silently dropped:
// each new sentence shape someone typed in production landed in a bucket the
// caller hadn't destructured, and a dropped allergy is invisible — no error,
// no message, nothing. Fixed shape, always-present arrays, so a caller cannot
// fail to notice a bucket it forgot about.
const emptyEdit = () => ({ flag: [], unflag: [], refused: [], unresolved: [], reason: null });

// Did the parser find anything at all worth acting on or replying about?
export function isActionableEdit(edit) {
  return !!edit && (
    edit.flag.length > 0 || edit.unflag.length > 0
    || edit.refused.length > 0 || edit.unresolved.length > 0
  );
}

// Split resolved rule ids into "may be turned off" vs "may not".
function partitionUnflag(rules, user) {
  const unflag = [];
  const refused = [];
  for (const rule of rules) {
    // A confirmed CATEGORY is removable on the same principle as a personal
    // tag — the user set it themselves. canUnflag only speaks tags; planUnflag
    // enforces REMOVABLE_CATEGORIES and reports anything it won't do.
    if (rule.startsWith(CATEGORY_RULE_PREFIX) || canUnflag(user, rule)) unflag.push(rule);
    else refused.push(rule);
  }
  return { unflag, refused };
}

// ── Mixed add+remove detection ──────────────────────────────────────────────
// The whole parser — dictionary shortcuts AND the Claude path — is single-
// action by construction: VALID_ACTIONS is {flag, unflag, unclear} and the
// model returns ONE `tag`. So "add sesame and remove peanut" cannot be
// represented at all. What happened live (3/3, 2026-09-14) is that
// tryUnflagClause matched the removal, returned unflag-only, and the addition
// vanished with nothing said — and the half that vanished was the one that
// ADDS protection.
//
// This does NOT make the parser multi-action; that is a schema change (see
// docs/SPEC_BUG_FIXES_2026-09-14.md §4). It detects the shape so the caller
// can tell the user which half it did not do, which turns a silent loss into
// a visible one. That is the whole point: a user who is told "Done — peanut
// unflagged" and nothing else believes sesame is now flagged.
//
// Both sides must be UNAMBIGUOUS, because a false positive here adds a
// confusing line to an ordinary edit:
//   - ADD avoids a bare \bflag\b, since "don't flag X" and "stop flagging X"
//     are removals that contain it.
//   - REMOVE is the same verb set RE_EDIT_SIGNAL uses for removals.
const RE_ADD_HALF = /\b(?:add|also flag)\b|\b[ae]l+erg\w*\b/i;
const RE_REMOVE_HALF = /\b(?:remove|unflag|stop flagging|don'?t flag|no longer flag)\b/i;

// B43 (2026-09-17) — "flag sesame, stop flagging peanut" was NOT recognised as
// two changes, so its add half vanished silently. Both verbs are ones
// RE_EDIT_SIGNAL already knows, and "stop flagging X" is the exact wording the
// app SUGGESTS in its own reply ("Send it on its own and I'll apply it, like
// 'flag sesame' or 'stop flagging peanut'") — so it was teaching a phrasing its
// own detector could not see.
//
// A bare "flag" could not simply be added to RE_ADD_HALF: "don't flag peanut"
// contains the word "flag", so every plain removal would have read as a mixed
// edit. Instead the removal clause is REMOVED from the string first, and the
// add half is looked for in what is left. That is order-independent and needs
// no lookbehind.
const RE_REMOVE_HALF_G = new RegExp(RE_REMOVE_HALF.source, 'gi');

export function looksMixedEdit(text) {
  const t = (text || '').trim();
  if (!t) return false;
  if (!RE_REMOVE_HALF.test(t)) return false;
  const withoutRemoval = t.replace(RE_REMOVE_HALF_G, ' ');
  return RE_ADD_HALF.test(withoutRemoval) || /\bflag\b/i.test(withoutRemoval);
}

export async function parseProfileEdit(text, env, user) {
  // Dictionary-first shortcut for "allergic to X"-style phrasing, reusing
  // diet-allergy-parser.js's extraction (same "allergic"/"allergy" signal it
  // requires). "Allergic to X" is unambiguously a flag, unlike this module's
  // other phrasings ("I eat X now" vs "I don't eat X" — genuinely needs
  // Claude to tell apart), so a confident dictionary hit skips the Claude
  // call entirely: free, instant, zero hallucination risk. Handles the
  // leading form ("allergic to X and Y") and the trailing one ("add X and Y
  // allergy"); leading wins on the rare input matching both.
  // B19 (2026-09-17) — a NEGATED allergy sentence must never take the flag
  // shortcut below.
  //
  // Live, 2/2: "I am not allergic to peanuts anymore" and "I'm no longer
  // allergic to peanuts" both ADDED a peanut allergy. ALLERGY_CLAUSE_RE
  // (diet-allergy-parser.js) matches "allergic to <rest>" with no view of what
  // came before it, and the shortcut then treats every resolved term as a flag
  // and returns BEFORE Claude is ever called. So the app did the exact
  // opposite of what was asked, and said "Done" doing it.
  //
  // This does not try to decide flag-vs-unflag itself — it just declines the
  // shortcut, so the sentence reaches Claude, which already distinguishes the
  // two and has "I don't have peanut allergy anymore" in its unflag examples.
  // Deciding here would mean re-implementing that judgement in a regex.
  //
  // Written to catch the negation ONLY where it governs the allergy word:
  // "not/never/no longer allergic", "isn't allergic", or a trailing
  // "anymore"/"no more" on the clause. It must NOT fire on
  // "allergic to peanuts, not almonds", where "not" governs a listed term and
  // the sentence really is a flag request — that case is covered by a test.
  const NEGATED_ALLERGY_RE =
    /\b(?:not|never|no longer|isn'?t|aren'?t|ain'?t|don'?t have|do not have|doesn'?t have|dont have)\b[^.!?]{0,20}?\ballerg/i;
  const TRAILING_NO_MORE_RE = /\ballerg[\w]*\b[^.!?]*\b(?:anymore|any more|no more|no longer)\b/i;
  const negatedAllergy = NEGATED_ALLERGY_RE.test(text || '') || TRAILING_NO_MORE_RE.test(text || '');

  const allergyTerms = negatedAllergy ? [] : extractAllergyClauseTerms(text).length
    ? extractAllergyClauseTerms(text)
    : extractTrailingAllergyClauseTerms(text);
  // B49 (2026-09-17, S1): a "<x>-free" declaration sitting OUTSIDE the
  // "allergic to ..." clause was dropped silently. extractAllergyClauseTerms
  // only ever looked inside the clause, so "I am gluten free and allergic to
  // peanuts" flagged peanut, said nothing about gluten, and a wheat-flour
  // label then returned ✅. Resolved here as well as in
  // parseDietAndAllergiesLocally because THIS is the path a live message
  // actually takes — fixing only the other one left the bug in place, which
  // is how it was caught on staging.
  const freeFromCategories = negatedAllergy ? [] : extractFreeFromCategories(text);

  if (!negatedAllergy && (allergyTerms.length || freeFromCategories.length)) {
    const edit = emptyEdit();
    for (const categoryId of freeFromCategories) {
      const rule = categoryRuleId(categoryId);
      if (!edit.flag.includes(rule)) edit.flag.push(rule);
    }
    for (const term of allergyTerms) {
      // resolveRestrictionTerm, not resolveAllergyTerm: a term naming a whole
      // category ("gluten", "dairy") comes back as a 'category:' rule id.
      const resolved = resolveRestrictionTerm(term);
      if (!resolved) { edit.unresolved.push(term); continue; }
      const rule = resolved.kind === 'category' ? categoryRuleId(resolved.id) : resolved.id;
      if (!edit.flag.includes(rule)) edit.flag.push(rule);
    }
    // A term the splitter could not place ("I am gluten free" — it keeps the
    // repeated "I am ") must not ALSO be reported untrackable once the
    // free-from pass has already flagged it, or the user gets the rule AND
    // "I can't track that yet" in one reply.
    if (freeFromCategories.length && edit.unresolved.length) {
      edit.unresolved = edit.unresolved.filter((t) => {
        const fromTerm = extractFreeFromCategories(t);
        return !(fromTerm.length && fromTerm.every((c) => freeFromCategories.includes(c)));
      });
    }

    // Nothing resolved at all → fall through to Claude, which may still place
    // a term the dictionary can't (unchanged behaviour).
    if (edit.flag.length) return edit;
  } else {
    const multiFlag = tryMultiFlagClause(text);
    if (multiFlag && multiFlag.tags.length) {
      return { ...emptyEdit(), flag: multiFlag.tags, unresolved: multiFlag.unresolvedTerms };
    }
    const multiUnflag = tryUnflagClause(text, user);
    if (multiUnflag && (multiUnflag.allowedTags.length || multiUnflag.refusedTags.length)) {
      return {
        ...emptyEdit(),
        unflag: multiUnflag.allowedTags,
        refused: multiUnflag.refusedTags,
        unresolved: multiUnflag.unresolvedTerms,
      };
    }
  }

  try {
    const raw = await callClaude([{ role: 'user', content: text }], buildParserPrompt(), env, 60);
    if (raw === null) return null; // API failure — caller must not apply any edit
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const parsed = JSON.parse(m[0]);
    if (!VALID_ACTIONS.has(parsed.action)) return null;

    if (parsed.action === 'unclear') {
      // "This wasn't an edit request" vs "this WAS an edit naming a food we
      // can't track" — the latter used to be indistinguishable, so "allergic
      // to shellfish" silently wrote nothing and the user was never told
      // (profiling audit, 2026-07-24). An untrackable food is just an
      // `unresolved` term now; only a genuine non-edit carries a reason.
      const term = typeof parsed.term === 'string' ? parsed.term.trim().slice(0, 40) : '';
      if (parsed.reason === 'no_matching_tag' && term) {
        return { ...emptyEdit(), unresolved: [term] };
      }
      return { ...emptyEdit(), reason: 'not_an_edit' };
    }

    // Hallucinated/unknown tag — refuse, never guess.
    if (typeof parsed.tag !== 'string' || !TAGS[parsed.tag]) return null;
    if (parsed.action === 'flag') return { ...emptyEdit(), flag: [widenToNamedCategory(text, parsed.tag)] };
    return { ...emptyEdit(), ...partitionUnflag([parsed.tag], user) };
  } catch (err) {
    console.log(`[edit-parser] fail err=${err.message}`);
    return null;
  }
}

// ── The gate ────────────────────────────────────────────────────────────────
// Whether a message is worth spending one Haiku call on. This is a cheap
// PRE-filter, not a decision: a false positive costs one call that comes back
// "not an edit" and falls through harmlessly, while a false NEGATIVE is a
// silent no-op on safety-critical input — the user believes they've recorded
// an allergy that was in fact discarded. So it is deliberately biased toward
// firing, and lives here rather than in commands.js so the gate and the
// parser it gates can't drift apart.
//
// RE_EDIT_SIGNAL covers explicit edit verbs. It missed every indirect way a
// real person states a restriction — all of these wrote nothing at all before
// 2026-07-27: "I'm sensitive to dairy", "we avoid gelatin", "my son cannot
// have nuts", "peanuts are a problem for me", "no peanuts for me please",
// "keep peanut away", "I have a peanut issue", "dairy makes me sick".
// allerg(?:y|ies|ens?) (2026-08-22) — "allergen"/"allergens" is a different
// word from "allergy"/"allergies" (allerg-EN vs allerg-Y), not a typo of it,
// so it never matched here. Same fix applied together with the identical gap
// in commands.js's RULE_NOUN/RE_ALLERGY_CLEAR_ALL/RE_ALLERGY_ADD_BARE and
// diet-allergy-parser.js's ALLERGY_TRAILING_RE.
// `\bflag\s+[a-z]` (2026-09-12) — bare "flag sesame" wrote NOTHING before
// today. The only `flag` branch was the one immediately after it, which
// requires a trailing "for me", so the two shortest, most obvious ways to say
// this ("flag sesame", "flag sesame please") both fell silently through to the
// food journey — the exact silent no-op on safety-critical input this gate's
// own header calls the failure to avoid. Found while adding the select-form
// save message, which now teaches this phrase: copy that names a trigger
// phrase has to be checked against the trigger, not assumed.
//
// Widening `flag` is cheap in the direction that matters. A false positive
// ("do you flag nuts?") costs one Haiku call that comes back with nothing
// actionable and falls through to normal routing (commands.js's
// applyConversationalEdit returns false and the handler continues) — and
// "what do you flag for me" is claimed by RE_PROFILE_VIEW well before this
// gate is ever consulted.
// The allergy alternative is \b[ae]l+erg\w*\b, not \ballergic\b — it has to
// survive a misspelling. "alergic to peanut" (one L) matched nothing, so
// shouldTryProfileEdit returned false, parseProfileEdit was never called, and
// a declared peanut allergy was discarded in silence; the user got "I can only
// check ingredients from a real label" (live, 2/2, 2026-09-14 —
// docs/SPEC_BUG_FIXES_2026-09-14.md §5).
//
// It DELIBERATELY over-fires. It covers allergic/alergic/allergy/alergy/
// allergies/allergen/allergen(s) and nonsense like "aelergic" too. That is the
// right direction to be wrong in: a false positive costs one cheap parser call
// that returns nothing, and a miss silently drops the single most
// safety-critical thing a user can type. CLAUDE.md says this filter should be
// biased toward firing for exactly this reason.
export const RE_EDIT_SIGNAL = /\b(?:remove|unflag|stop flagging|don'?t flag|no longer flag)\b|\bflag\s+[a-z]|\bflag\b[^.?!]*\bfor me\b|\balso flag\b|\badd\b[^.?!]*\b(?:restrictions?|profile|diet)\b|\bi (?:eat|can eat|do eat)\b|\bi don'?t eat\b|\b(?:is|are) (?:fine|ok|okay) (?:for|with) me\b|\bi(?:'m| am) (?:ok|okay|fine) with\b|\b[ae]l+erg\w*\b|\bi can'?t (?:eat|have)\b|\bintolerant\b|\bintolerance\b/i;

// Indirect avoidance phrasing. Fires even when the food named is one we don't
// track: "I can't track celery yet" is a far better answer than silence, and
// only the parser can tell which case it is.
// B30/B32 (2026-09-17) — three gaps measured directly against this function,
// each a silent no-op on a message about someone's diet:
//
//   "I do not eat onion"   -> false   ("don't" worked, the expanded form did not)
//   "we don't eat garlic"  -> false   (plural subject was only accepted on `avoid`)
//   "I am gluten free"     -> false   ("I am allergic to gluten" worked)
//   "I am dairy free"      -> false   (found while checking the above)
//   "we are vegetarian"    -> false   (ditto)
//
// The last three are the app's OWN labels for its rules — it prints
// "Gluten-free" and "Dairy-free" in the profile card and then does not
// recognise them when typed back. CLAUDE.md's rule for this function is
// explicit: "bias it toward firing, since a miss is a silent no-op on a
// safety-critical message." A false positive costs one parser call and an
// honest "I couldn't make that a rule"; a false negative costs the user a
// rule they believe they set.
//
// Added below: the expanded do-not form, first-person-plural and third-person
// subjects on the eat/have verbs, and the "<subject> is/am/are <food>-free"
// shape.
//
// DIET words are deliberately NOT added here. "I am vegan" must stay false —
// `tests/edit-parser.test.js` asserts it, because a diet statement is routed
// by classify.js to the diet-setting journey, not to this ingredient-rule
// parser. Sending it here would put two owners on one message. "I am gluten
// free" is a different thing despite the similar shape: Gluten-free is a
// CATEGORY RULE this parser owns, not a diet. So the pattern matches
// "<something>-free" and stops short of the diet vocabulary.
const RE_FREE_FROM_SIGNAL = /\b(?:i|we|they|he|she)\s*(?:'m|'re)?\s*(?:am|are|is)?\s*(?:a|an)?\s*[\w-]+[\s-]free\b/i;

const RE_AVOIDANCE_SIGNAL = /\b(?:i|we|they|he|she)\s+(?:do(?:es)?\s+not|do(?:es)?n'?t)\s+(?:eat|have|take|touch)\b|\b(?:can'?t|cannot|can not|couldn'?t|won'?t)\s+(?:eat|have|take|touch|do)\b|\bsensitive to\b|\bstay(?:s)? away from\b|\bkeep\s+[\w\s]{0,20}?\s*away\b|\b(?:i|we|they|he|she)\s+avoid\b|\bavoid(?:s|ing)?\b|\breact(?:s|ion)?\s+to\b|\bmakes?\s+(?:me|him|her|them|us)\s+(?:sick|ill)\b|\b(?:is|are)\s+an?\s+problem\b|\b(?:is|are)\s+a\s+problem\b|\bhave\s+an?\s+[\w\s]{0,20}?(?:issue|problem)\b|\bno\s+[\w\s]{0,20}?\s+for me\b|\bwatch out for\b|\bnot? good (?:for|with)\b/i;

// B29 (2026-09-17) — "did this message STATE an avoidance?", which is a
// narrower question than shouldTryProfileEdit's "is it worth parsing?".
//
// The difference matters at exactly one call site. When the parser comes back
// with nothing placeable, rebuild-food.js's fallback says "I can only check
// ingredients from a real label" — fine for "what's in this", wrong for
// "I don't eat cold things", where the user has told us something about their
// diet and is left unable to tell that no rule was made.
//
// Deliberately excludes RE_EDIT_SIGNAL. That pattern is checked BEFORE the
// trailing-"?" guard and so fires on ordinary questions — "can I eat
// gelatin?" contains "i eat". Answering that with "I couldn't make that a
// rule" would be worse than the label ask, not better. Only the indirect
// STATEMENT patterns qualify, and those are already question-guarded.
export function looksLikeAvoidanceStatement(text) {
  const t = (text || '').trim();
  if (!t) return false;
  if (/\?\s*$/.test(t)) return false;
  return RE_AVOIDANCE_SIGNAL.test(t) || RE_FREE_FROM_SIGNAL.test(t);
}

export function shouldTryProfileEdit(text) {
  const t = (text || '').trim();
  if (!t) return false;
  if (RE_EDIT_SIGNAL.test(t)) return true;
  // A message whose primary act is a QUESTION goes to the food journey — the
  // indirect patterns above are common in ordinary questions ("can I eat
  // gelatin?", "what should I avoid?") and this is the one cheap way to keep
  // them out without narrowing the patterns themselves.
  if (/\?\s*$/.test(t)) return false;
  return RE_AVOIDANCE_SIGNAL.test(t) || RE_FREE_FROM_SIGNAL.test(t);
}
