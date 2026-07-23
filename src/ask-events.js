// ============================================
// ask-events.js — P1-71/72 (docs/PRD.md F7). Every ask shown/answered is its
// own event row (journey='ask', message_type='system' — a sentinel that
// distinguishes these from the one-row-per-inbound-message rows track()
// writes), so the ask-funnel metrics in the PRD's own success criteria
// (soft-ask accept rate, picklist accept rate) can be measured directly.
//
// Scoped to diet_pick, category_pick, and kitchen_report_offer for this
// pass — the asks the PRD's cited metrics are actually about. variance_pick
// and strictness are deliberately left out: strictness spans 3 files
// (worker.js's two chain sites, rebuild-food.js's legacy path,
// rebuild-profile-update.js's resolution) with real legacy-path
// entanglement, and both deserve their own focused pass rather than being
// squeezed into this one.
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
