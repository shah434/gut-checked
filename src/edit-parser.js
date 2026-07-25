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
import { TAGS, CATEGORIES } from './watchlist.js';
import { overlayCategoryFor } from './profiles.js';
import { extractAllergyClauseTerms, resolveAllergyTerm } from './diet-allergy-parser.js';

const VALID_ACTIONS = new Set(['flag', 'unflag', 'unclear']);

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
//   { action: 'flag'|'unflag', tag }          — apply it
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
  // audit. Falls through to Claude untouched if no term resolves — this
  // only ever SKIPS the call on a confident hit, never changes what a term
  // Claude would otherwise see gets parsed as.
  for (const term of extractAllergyClauseTerms(text)) {
    const tag = resolveAllergyTerm(term);
    if (tag) return { action: 'flag', tag };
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
