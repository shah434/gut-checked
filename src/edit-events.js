// ============================================
// edit-events.js — telemetry on WHAT a profile edit wrote or dropped
// (migration 019).
//
// `track()` records the outcome NAME only ('profile_edit_conversational'), so
// the one bug family this area actually has — a term silently disappearing —
// is invisible in `events`. Every instance so far was found by a person
// noticing a wrong reply days later: "allergic to wheat" flagging wheat but
// not barley/rye, "I'm sensitive to dairy" flagging whey_casein alone, a diet
// switch swallowing the removal in the same message. None of them would have
// registered here.
//
// One row per RULE, not per message, so "which foods do users name that we
// can't track" and "which entry point drops things" are both a group-by rather
// than a string-parsing exercise. Same fire-and-forget/never-on-the-critical-
// path contract as events.js: this must never be able to fail a profile write.
//
// PRIVACY: every edit_rule is a closed-vocabulary rule id ('peanut',
// 'category:dairy_free') EXCEPT on `untrackable` rows, where it is the food
// word the user typed — which is the entire point, since coverage can't be
// fixed for a word we never see. That word is sanitized here, before it leaves
// the request, and anything that doesn't look like a food name is replaced
// wholesale. events.js's rule stands: raw message text never leaves.
// ============================================

import { logEvent } from './events.js';

// A term is only allowed through if it LOOKS like a food name: letters,
// spaces and hyphens, at most three words, at most 40 chars. Everything else
// becomes '(other)' — still counted, so a spike in junk is visible, but its
// content never lands in the table. Deliberately a whitelist: the failure mode
// of a blacklist is that the one thing it didn't anticipate is exactly the
// thing worth not storing.
const FOOD_WORD = /^[a-z][a-z\s-]{0,39}$/;

export function sanitizeTerm(term) {
  const t = String(term || '').trim().toLowerCase();
  if (!t || !FOOD_WORD.test(t)) return '(other)';
  return t.split(/\s+/).length > 3 ? '(other)' : t;
}

// buckets — { [editAction]: [ruleId | term, ...] }, any subset, empties fine.
// `untrackable` entries are sanitized; everything else is a closed-vocabulary
// rule id and goes through as-is.
export function logProfileEdit(env, ctx, phone, source, buckets) {
  const tasks = [];
  for (const [action, items] of Object.entries(buckets || {})) {
    for (const item of items || []) {
      // stillFlagged/refused arrive as { rule, heldBy } objects from planUnflag;
      // everything else is a bare id. One shape out either way.
      const id = typeof item === 'string' ? item : item?.rule;
      if (!id) continue;
      tasks.push(logEvent(env, ctx, phone, {
        journey: 'profile_edit',
        message_type: 'system',
        edit_action: action,
        edit_rule: action === 'untrackable' ? sanitizeTerm(id) : id,
        edit_source: source,
      }));
    }
  }
  return Promise.all(tasks); // returned for tests; production callers ignore it
}
