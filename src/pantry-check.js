// ============================================
// pantry-check.js — P1-55 (docs/PRD.md F5). Activation mission: right after
// the diet pick, invite a 3-item pantry check (snack · sauce · a trusted
// brand). The next 3 NEW scans (cache hits don't count — same discipline as
// category-ask's flag_hits) chain a footer hint toward the next target, then
// a completion report. Guided-discovery tone only — no points, streaks,
// badges, or progress bars, ever (brand rule). Skippable and silent-failing:
// nothing here ever chases a user who doesn't continue.
// ============================================

// Temporarily disabled (2026-07-26, explicit request) — every send site
// (the invite in pending-registry.js, the progress hint + completion report
// in rebuild-food.js) gates on this one flag. Flip back to true to resume;
// nothing else needs to change. Proactive surfacing only — this doesn't
// touch any typed command.
export const PANTRY_CHECK_ENABLED = false;

export const PANTRY_CHECK_INVITE =
  `Quick idea: grab 3 things from your kitchen — a snack, a sauce, and a brand you always trust — and send me a photo of each. I'll tell you exactly what's really in them 🙏🏾`;

const NEXT_TARGET = ['a sauce', 'a trusted brand you always buy'];

// count = how many pantry-check scans have landed so far, INCLUDING the one
// that just completed (1 or 2). Returns the footer hint for that scan, or
// null once the mission is complete (caller sends the completion report
// instead of a hint at count 3).
export function nextPantryHint(count) {
  if (count >= 1 && count <= 2) {
    return `That's ${count} of 3 pantry checks — try ${NEXT_TARGET[count - 1]} next 🛒`;
  }
  return null;
}

// The completion report (P1-55): "3 checked, 1 flagged" + a chat-pinning
// tip. A separate message, not a footer line — the mission finishing is
// worth its own moment, same as the kitchen-report offer.
export function buildPantryCompletionText(flaggedCount) {
  const flagLine = flaggedCount > 0
    ? `3 checked, ${flaggedCount} flagged.`
    : `3 checked, nothing flagged — nice pantry!`;
  return `Pantry check complete! ✅ ${flagLine}\n\nTip: pin this chat (long-press it → Pin) so I'm easy to find next time you're in the kitchen or at the store 📌\n\nWant the fuller picture? Just say "kitchen report".`;
}
