// ============================================
// footer-hints.js — P1-53 (docs/PRD.md F5). The verdict footer shows AT MOST
// ONE hint (P1-21) — this rotates which one, instead of always showing the
// same "why" reminder, so menu/my profile/kitchen report get discovered too.
//
// Deliberately stateless: rotates off user.message_count (already
// incremented every message) rather than a dedicated counter — good enough
// for "don't always show the same line," no new column needed.
//
// Scoped to the new-engine verdict path only (rebuild-food.js) — same
// scoping decision as the kitchen-report offer and pantry-check hint. The
// legacy prose path (BAPS strictness scans) predates renderVerdict's hint
// mechanism entirely and isn't touched here.
// ============================================

const HINTS = [
  'Reply "why" for details',
  'Say "my profile" to see everything I know about you',
  'Say "menu" to see everything I can do',
  'Say "kitchen report" for a summary of what you\'ve checked',
];

export function nextFooterHint(rotationSeed) {
  const n = Number.isFinite(rotationSeed) ? rotationSeed : 0;
  const idx = ((n % HINTS.length) + HINTS.length) % HINTS.length;
  return HINTS[idx];
}
