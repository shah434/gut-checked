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
import { TAGS, CATEGORIES, findTagByAlias } from './watchlist.js';
import { overlayCategoryFor } from './profiles.js';
import { extractAllergyClauseTerms, extractTrailingAllergyClauseTerms, resolveAllergyTerm } from './diet-allergy-parser.js';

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

function splitClauseTerms(clause) {
  return clause
    .split(/,|\band\b|&|\+/i)
    .map((s) => s.trim().replace(/[.!?]+$/, ''))
    .filter(Boolean);
}

// Returns { tags: [tagId,...], unresolvedTerms: [term,...] } — tags deduped,
// in first-seen order. null when the clause has fewer than 2 terms (the
// caller falls back to the single-tag Claude path unchanged).
function tryMultiFlagClause(text) {
  const match = (text || '').match(FLAG_CLAUSE_RE)
    || (text || '').match(ALSO_FLAG_CLAUSE_RE)
    || (text || '').match(ADD_RESTRICTION_CLAUSE_RE);
  if (!match) return null;
  const terms = splitClauseTerms(match[1]);
  if (terms.length < 2) return null;
  const tags = [];
  const unresolvedTerms = [];
  for (const term of terms) {
    const found = findTagByAlias(term);
    if (found) {
      if (!tags.includes(found.id)) tags.push(found.id);
    } else {
      unresolvedTerms.push(term);
    }
  }
  return { tags, unresolvedTerms };
}

// Safety guard, checked HERE (not left to each call site) so a future
// caller can't accidentally skip it: conversational 'unflag' may only turn
// off a tag the user could ALREADY turn off some other way — one of THIS
// user's own overlay's variance points (jain or baps — the same tags the
// contextual ask / self-serve picker cover, resolved via overlayCategoryFor
// so this isn't hardcoded to Jain) or a tag the user personally added
// themselves (restricted_ingredients — an allergy or lifestyle flag THEY
// set, so THEY can unset it). Everything else (gelatin, meat, egg, dairy
// for a confirmed vegan, onion/garlic for a Jain user, ...) is core to
// whatever profile the user confirmed and has no override mechanism
// ANYWHERE in the app on purpose — this must not be the one path that can
// quietly disable it. Without this, "I eat gelatin now" would silently
// turn a hard religious/allergy ❌ into ✅ for every future scan.
function canUnflag(tag, user) {
  const categoryId = overlayCategoryFor(user);
  if (categoryId && (CATEGORIES[categoryId]?.variancePoints || []).includes(tag)) return true;
  const restricted = Array.isArray(user?.restricted_ingredients) ? user.restricted_ingredients : [];
  return restricted.some((r) => r?.tag === tag);
}

// Multi-target unflag (2026-07-25 fix, same bug class as the flag side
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
const UNFLAG_CLAUSE_RE = /\b(?:remove|unflag|stop flagging|don'?t flag|no longer flag)\b\s*(.+)$/i;

function tryMultiUnflagClause(text, user) {
  const match = (text || '').match(UNFLAG_CLAUSE_RE);
  if (!match) return null;
  const terms = splitClauseTerms(match[1]);
  if (terms.length < 2) return null;
  const allowedTags = [];
  const refusedTags = [];
  const unresolvedTerms = [];
  for (const term of terms) {
    const found = findTagByAlias(term);
    if (!found) { unresolvedTerms.push(term); continue; }
    if (allowedTags.includes(found.id) || refusedTags.includes(found.id)) continue; // dedupe
    if (canUnflag(found.id, user)) allowedTags.push(found.id);
    else refusedTags.push(found.id);
  }
  return { allowedTags, refusedTags, unresolvedTerms };
}

function buildParserPrompt() {
  const tagIds = Object.keys(TAGS).join(', ');
  return `You parse ONE WhatsApp message as a request to edit a dietary profile, for a Jain/vegetarian food-safety bot. Reply ONLY with compact JSON, no other text:
{"action":"flag"|"unflag"|"unclear","tag":"<one tag id from the list below, or empty>","reason":"<only when action is unclear: no_matching_tag | not_an_edit>","term":"<only when reason is no_matching_tag: the food/ingredient word the user actually used>"}

KNOWN TAG IDS (use ONLY these — never invent one, never use a synonym as the tag value):
${tagIds}

RULES:
- "unflag": the user wants an ingredient to STOP being flagged going forward — "remove gelatin", "stop flagging MSG", "I eat potatoes now", "but I eat eggs", "unflag onion", "don't flag garlic".
- "flag": the user wants an ingredient to START being flagged — "flag peanut for me", "also flag soy", "I don't eat mushrooms", "add dairy to my restrictions".
- "unclear": the message isn't a profile-edit request at all, OR it names something with no matching tag id in the list above. Never guess a close-but-wrong tag — "unclear" with an empty tag is always safer than a wrong tag. ALWAYS set "reason" when action is "unclear":
    - "no_matching_tag" — the user IS asking to flag/avoid a food, but nothing in the tag list matches it ("allergic to shellfish", "flag mustard for me", "I can't eat celery"). Also set "term" to the food word they used, lowercase, singular. This includes AMBIGUOUS words that could map to more than one tag ("nuts" — could be peanut or tree_nut): set term to that word rather than picking one.
    - "not_an_edit" — the message isn't a profile-edit request at all (a question, a greeting, a scan comment).
- Map the food/ingredient NAME the user used to the closest matching tag id's CONCEPT (e.g. "onion powder" → onion tag id if one exists in the list, "eggs" → the egg tag id). If genuinely nothing in the list matches, use "unclear".
- This is about the dietary/religious/allergy PROFILE only. A question ("is this vegan?", "can I eat gelatin?") is NOT an edit request — that's "unclear".

Reply with JSON only.`;
}

// Returns one of:
//   { action: 'flag'|'unflag', tag }          — apply it (single target)
//   { action: 'flag', tags, unresolvedTerms }  — apply ALL of `tags` (2026-
//                                                07-25: a message naming
//                                                several foods at once —
//                                                "allergic to peanut and
//                                                shellfish", "flag peanut,
//                                                shellfish for me" — used to
//                                                silently keep only one).
//                                                unresolvedTerms names
//                                                anything in the same
//                                                request that didn't match
//                                                a tag; caller must report
//                                                both, never silently drop
//                                                either.
//   { action: 'unflag', tags, refusedTags,
//     unresolvedTerms }                        — multi-target unflag (2026-
//                                                07-25, same fix as flag
//                                                above): `tags` already
//                                                passed canUnflag and are
//                                                safe to apply (caller still
//                                                splits allergy-tier ones
//                                                into the confirm flow);
//                                                `refusedTags` failed
//                                                canUnflag (core rule, no
//                                                override mechanism);
//                                                `unresolvedTerms` matched no
//                                                tag at all. Caller must
//                                                report all three groups.
//   { action: 'refused', tag }                — a real edit request, but
//                                                unflagging this tag isn't
//                                                allowed by chat (canUnflag)
//   { action: 'unclear', tag: null,
//     reason: 'no_matching_tag'|'not_an_edit',
//     term }                                  — 'no_matching_tag' means the
//                                                user DID ask to flag a food
//                                                we have no tag for (term =
//                                                what they called it); the
//                                                caller must say so out loud
//                                                rather than stay silent
//   null                                      — API/parse failure
export async function parseProfileEdit(text, env, user) {
  // Dictionary-first shortcut for "allergic to X"-style phrasing, reusing
  // diet-allergy-parser.js's extraction (same "allergic"/"allergy" signal
  // it requires). "Allergic to X" is unambiguously a flag, unlike this
  // module's other phrasings ("I eat X now" vs "I don't eat X" — genuinely
  // needs Claude to tell apart), so a confident dictionary hit here can
  // skip the Claude call entirely: free, instant, zero hallucination risk.
  // Live bug this fixes: "allergic to a shrimp cocktail" got Claude's
  // model-only guess wrong (it had only the tag ID list, not the alias
  // list, to work from) and replied "I can't track shellfish yet" — even
  // though 'shrimp' has been a known shellfish alias since the profiling
  // audit. Falls through to Claude untouched if NOTHING resolves — this
  // only ever SKIPS the call on a confident hit, never changes what a term
  // Claude would otherwise see gets parsed as.
  //
  // Collects EVERY resolved term now, not just the first (2026-07-25 fix —
  // "allergic to peanut and shellfish" used to return on the first hit and
  // silently drop the second, identical in shape to the "flag X, Y for me"
  // bug below). A single cleanly-resolved term with nothing left over still
  // returns the plain single-tag shape, unchanged for every existing caller.
  // "allergic to X and Y" (leading signal word) or "add X and Y allergy"
  // (trailing signal word, 2026-07-26 fix — "add peanut and seasame
  // allergy" used to match NEITHER this nor the "flag X, Y for me" clause
  // below, so it fell straight to Claude's single-tag contract and dropped
  // sesame silently). Leading takes priority on the rare input matching
  // both shapes; either way every term still goes through the same
  // resolve-or-report loop below.
  const allergyTerms = extractAllergyClauseTerms(text).length
    ? extractAllergyClauseTerms(text)
    : extractTrailingAllergyClauseTerms(text);
  if (allergyTerms.length) {
    const tags = [];
    const unresolvedTerms = [];
    for (const term of allergyTerms) {
      const tag = resolveAllergyTerm(term);
      if (tag) { if (!tags.includes(tag)) tags.push(tag); }
      else unresolvedTerms.push(term);
    }
    if (tags.length === 1 && !unresolvedTerms.length) return { action: 'flag', tag: tags[0] };
    if (tags.length) return { action: 'flag', tags, unresolvedTerms };
    // Nothing resolved at all → fall through to Claude, unchanged behavior.
  } else {
    // No "allergic to" signal at all — try the general "flag X, Y for me"
    // clause (2026-07-25) before falling to Claude's single-tag contract.
    const multiFlag = tryMultiFlagClause(text);
    if (multiFlag && multiFlag.tags.length) {
      if (multiFlag.tags.length === 1 && !multiFlag.unresolvedTerms.length) return { action: 'flag', tag: multiFlag.tags[0] };
      return { action: 'flag', tags: multiFlag.tags, unresolvedTerms: multiFlag.unresolvedTerms };
    }
    // Try the general "remove/unflag/stop flagging X, Y" clause (2026-07-25).
    const multiUnflag = tryMultiUnflagClause(text, user);
    if (multiUnflag && (multiUnflag.allowedTags.length || multiUnflag.refusedTags.length)) {
      const { allowedTags, refusedTags, unresolvedTerms } = multiUnflag;
      // Exactly one resolved term, nothing left over → collapse to the
      // plain single-tag shapes every existing caller already handles.
      if (allowedTags.length + refusedTags.length === 1 && !unresolvedTerms.length) {
        return allowedTags.length
          ? { action: 'unflag', tag: allowedTags[0] }
          : { action: 'refused', tag: refusedTags[0] };
      }
      return { action: 'unflag', tags: allowedTags, refusedTags, unresolvedTerms };
    }
  }
  try {
    const raw = await callClaude(
      [{ role: 'user', content: text }],
      buildParserPrompt(),
      env,
      60
    );
    if (raw === null) return null; // API failure — caller must not apply any edit
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const parsed = JSON.parse(m[0]);
    if (!VALID_ACTIONS.has(parsed.action)) return null;
    if (parsed.action === 'unclear') {
      // `reason` separates "this wasn't an edit request" (fall through to
      // normal routing, as always) from "this WAS an edit request naming a
      // food we can't track" — the latter used to be indistinguishable, so
      // "allergic to shellfish" silently wrote nothing and the user was
      // never told (profiling audit, 2026-07-24). `term` is only trusted as
      // display text, never as a lookup key.
      const reason = parsed.reason === 'no_matching_tag' ? 'no_matching_tag' : 'not_an_edit';
      const term = typeof parsed.term === 'string' ? parsed.term.trim().slice(0, 40) : '';
      return { action: 'unclear', tag: null, reason, term: term || null };
    }
    if (typeof parsed.tag !== 'string' || !TAGS[parsed.tag]) return null; // hallucinated/unknown tag — refuse, never guess
    if (parsed.action === 'unflag' && !canUnflag(parsed.tag, user)) {
      return { action: 'refused', tag: parsed.tag };
    }
    return { action: parsed.action, tag: parsed.tag };
  } catch (err) {
    console.log(`[edit-parser] fail err=${err.message}`);
    return null;
  }
}
