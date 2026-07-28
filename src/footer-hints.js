// ============================================
// footer-hints.js — P1-53 (docs/PRD.md F5). The verdict footer shows AT MOST
// ONE hint (P1-21) — this rotates which one, instead of always showing the
// same "why" reminder, so menu/my profile get discovered too.
//
// Deliberately stateless: rotates off user.message_count (already
// incremented every message) rather than a dedicated counter — good enough
// for "don't always show the same line," no new column needed.
//
// Scoped to the new-engine verdict path only (rebuild-food.js) — same
// scoping decision as the kitchen-report offer and pantry-check hint. The
// legacy prose path (BAPS strictness scans) predates renderVerdict's hint
// mechanism entirely and isn't touched here.
//
// "kitchen report" dropped from rotation (2026-07-26, explicit request,
// temporary) — matches PANTRY_CHECK_ENABLED/KITCHEN_REPORT_OFFER_ENABLED
// (pantry-check.js / rebuild-food.js) hiding the rest of that surfacing;
// the typed "kitchen report" command itself is untouched.
// ============================================

// 'Say "my profile" to see everything I know about you' was REMOVED
// 2026-07-27 (Parth, live testing). Two reasons: verdicts were already
// carrying several trailing lines and it read as clutter, and the new
// "🔍 Checked as: Vegetarian · no peanut" line on every verdict now shows
// the profile inline — which is strictly better than inviting a round trip
// to go and look at it. The typed "my profile" command is untouched.
const HINTS = [
  'Say "menu" to see everything I can do',
];

export function nextFooterHint(rotationSeed) {
  const n = Number.isFinite(rotationSeed) ? rotationSeed : 0;
  const idx = ((n % HINTS.length) + HINTS.length) % HINTS.length;
  return HINTS[idx];
}
