// ============================================
// ask-events.js — P1-71/72 (docs/PRD.md F7). Every ask shown/answered is its
// own event row (journey='ask', message_type='system' — a sentinel that
// distinguishes these from the one-row-per-inbound-message rows track()
// writes), so the ask-funnel metrics in the PRD's own success criteria
// (soft-ask accept rate, picklist accept rate) can be measured directly.
//
// Scoped to diet_pick, category_pick, and kitchen_report_offer for the
// shown/accepted/declined funnel — the asks the PRD's cited metrics are
// actually about. strictness is deliberately left out: it spans 3 files
// (worker.js's two chain sites, rebuild-food.js's legacy path,
// rebuild-profile-update.js's resolution) with real legacy-path
// entanglement, and deserves its own focused pass rather than being
// squeezed into this one.
//
// variance_pick doesn't get the shown/accepted/declined funnel either, but
// as of 2026-07-25 both it and category_pick log a separate signal —
// ask_outcome values 'fallback_answer'/'fallback_unclear'/'fallback_unrelated'
// — whenever pending-interpreter.js's context-aware fallback actually had to
// engage (pending-registry.js). That's the data the classify.js fuzzy-regex
// pruning decision (handoff §3.3) is waiting on real prod volume to answer:
// how often deterministic matching alone fails, and how well the fallback
// does when it does.
// ============================================

import { logEvent } from './events.js';

export function logAsk(env, ctx, phone, askType, askOutcome) {
  return logEvent(env, ctx, phone, {
    journey: 'ask',
    message_type: 'system',
    ask_type: askType,
    ask_outcome: askOutcome,
  });
}
