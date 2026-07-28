// ============================================
// ask-queue.js — shared ask priority ordering (F3, docs/PRD.md P1-31).
//
// A session-wide ask budget (P1-31's "max one interrogation ask per
// session") was built and briefly wired into diet-ask/category-ask, then
// reverted: the actual product intent is for the profile to build up
// AS a user scans — each category's own discriminator threshold is
// already the throttle (you only get asked once real evidence exists),
// and an additional blanket "one ask per 24h" cap delayed real signals
// (e.g. a peanut-allergy ask suppressed for a day because an unrelated
// diet-ask fired earlier that session) in a way that worked against that
// goal, confirmed live. If a genuine over-asking problem shows up later,
// revisit with a narrower fix (e.g. only throttle WITHIN a single turn,
// which the existing dietAskFiredThisTurn-style flags already do per call
// site) rather than reintroducing a blanket cross-session budget.
//
// What's left here: the shared priority ordering every ask type uses when
// more than one is eligible in the same turn. Relocated from
// category-ask.js, which owned a copy of this exact ordering with a
// comment admitting it belonged here "since F3 doesn't exist yet" — this
// is that promise coming due; category-ask.js now imports it back.
// ============================================

// Priority when more than one ask is eligible in the same turn — allergy-tier
// confirms outrank religious, which outrank lifestyle.
//
// 'baps' replaces 'nong' here (2026-07-23, NONG retirement — see
// watchlist.js): previously 'nong' had minConfirmed:1 so a single onion/
// garlic hit could still trigger AN ask even before Jain's own minConfirmed:2
// threshold; 'baps' now fills that same immediate-responsiveness role
// (also minConfirmed:1) instead of a bare onion/garlic hit going un-asked.
// 'halal' is deliberately absent (2026-07-27, Anish — this is a vegetarian
// app, so we never offer or suggest it). findTriggeredCategory iterates
// PRIORITY, so dropping it here is what stops a pork/alcohol scan from
// proactively asking "are you Halal?" — the category itself, its rows and its
// ROW_ACTIONS all still exist, so an existing halal profile is unaffected and
// nothing else needed touching.
// 'jain' and 'baps' were REMOVED 2026-07-28. The category ask raised them off
// a single onion/garlic hit and guessed one tradition outright ("Are you
// Swaminarayan?") — onion is in a huge share of Indian packaged food, so it
// fired on nearly everyone's first scan. tradition-ask.js replaces it: a
// stricter combo trigger, and both traditions offered as a choice rather than
// one of them guessed. As with halal, dropping them here is what stops the
// category ask reaching them; the CATEGORIES entries, their rules and every
// existing profile are untouched.
export const PRIORITY = [
  'peanut', 'tree_nut', 'sesame', 'soy', 'shellfish',
  'vegetarian', 'eggless', 'vegan', 'dairy_free', 'gluten_free',
];

// The allergy-tier slice of PRIORITY. next-ask.js runs these ABOVE the
// tradition ask and the rest BELOW it: getting an allergy wrong can hurt
// someone, getting a tradition wrong is annoying. Before the tradition ask
// existed, one ordered list was enough; now the split has to be explicit or
// it would be decided by accident.
export const ALLERGY_PRIORITY = ['peanut', 'tree_nut', 'sesame', 'soy', 'shellfish'];

// Given a list of category ids that are all independently eligible this
// turn, return the one that wins per PRIORITY (or null if the list is
// empty). Pure — the actual "is X eligible" decision stays with each
// caller (findTriggeredCategory today; more ask types later).
export function highestPriority(eligibleCatIds) {
  for (const catId of PRIORITY) {
    if (eligibleCatIds.includes(catId)) return catId;
  }
  return null;
}
