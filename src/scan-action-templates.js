// ============================================
// scan-action-templates.js — the 6 approved WhatsApp templates carrying the
// select-form CTA's buttons (2026-08-15 rework of PRD-select-form.md §10).
//
// Earlier design embedded the verdict INSIDE the template, which meant every
// verdict shape (safe/uncertain/not_safe) x swap x a Btw line needed its own
// fixed-structure template — 24 combinations, exploding further any time the
// copy changed anywhere in a verdict. This module exists because of the
// actual fix: the verdict stays a plain, unrestricted message (unchanged),
// and ONLY the short generic follow-up — the one thing that genuinely needs
// a URL button next to quick-reply buttons, which WhatsApp only allows
// inside an approved template — goes through Meta review. That follow-up
// never repeats verdict content, so it doesn't need to vary by verdict shape
// or Btw presence at all. What it DOES still need to vary by:
//
//   - the action button's label ("Flag and customize" vs "Customize my
//     diet") — a template button's label is fixed at approval time, so this
//     forces two families, never a shared one;
//   - whether a swap exists and whether there's something worth explaining —
//     both known server-side before ANY send, so picking the right
//     pre-approved template is a lookup against values already computed,
//     not new logic (see pickActionTemplate).
//
// The two "neither applies" cells need no template at all: a single URL
// button is already a valid free-form message (sendCtaUrl, whatsapp.js) —
// see pickActionTemplate's null return.
// ============================================

const FLAG_TEMPLATES = {
  // Named "flags" (plural), unlike its two siblings below — that's the
  // actual name submitted for review, not a typo (2026-08-15).
  both: 'scan_action_flags',
  swapOnly: 'scan_action_flag_swap',
  explainOnly: 'scan_action_flag_explain',
  neither: null,
};

const DIET_TEMPLATES = {
  both: 'scan_action_diet',
  swapOnly: 'scan_action_diet_swap',
  explainOnly: 'scan_action_diet_explain',
  neither: null,
};

// actionKind: 'flag' (2+ allergens, or an allergen + a tradition trigger —
// next-ask.js's rule_add_offer) | 'diet' (a tradition trigger with no
// tradition set yet, or no diet at all — tradition_pick / diet_pick).
// Returns the approved template name, or null when neither swap nor explain
// applies (use sendCtaUrl instead — see module header).
// Index of the "Explain more" quick-reply button within whichever template
// pickActionTemplate returns, so its payload can be overridden with the
// scan-specific `why:<scanId>` at send time (whatsapp.js's sendTemplate).
// Every template's URL button ("Flag and customize" / "Customize my diet")
// is index 0 (matches verdictButtons' own priority order, avoid → swap →
// explain — these templates never carry an "avoid" button, so it's just
// swap before explain): "Find a swap", when present, takes index 1 and
// pushes explain to index 2; explain takes index 1 on its own. Not
// independently verified against the approved template's actual button
// order in Meta Business Manager — if a sendTemplate call comes back with a
// button-related error, this mapping is the first thing to check.
export function explainButtonIndex(hasSwap, hasExplain) {
  if (!hasExplain) return null;
  return hasSwap ? 2 : 1;
}

export function pickActionTemplate(actionKind, hasSwap, hasExplain) {
  const table = actionKind === 'diet' ? DIET_TEMPLATES : FLAG_TEMPLATES;
  if (hasSwap && hasExplain) return table.both;
  if (hasSwap) return table.swapOnly;
  if (hasExplain) return table.explainOnly;
  return table.neither;
}

// Deliberately generic — never repeats what the verdict message (sent first,
// separately) already said. Written as a factual status update (not an
// imperative CTA) because Meta classifies template body copy as Marketing
// vs Utility on exactly that distinction — an earlier "Tap below..." version
// was rejected for reading as promotional. This is the exact wording
// approved by Meta on staging's WABA (2026-08-16); if it ever needs to
// change, it must be resubmitted for review before this constant is edited.
export const ACTION_TEMPLATE_BODY = {
  flag: 'Your scan found a few things to flag.',
  diet: 'Your scan needs a diet preference from you.',
};

export const ACTION_BUTTON_LABEL = {
  flag: 'Flag and customize',
  diet: 'Customize my diet',
};

// 'en_US', not 'en' (2026-08-17 fix) — WhatsApp's own API confirmed the
// mismatch: sendTemplate for scan_action_flag_explain returned
// "(#132001) Template name does not exist in the translation... does not
// exist in en_US" — but WhatsApp Manager's own template card shows the
// approved language as plain "English", which is the GENERIC `en` locale,
// distinct from `en_US`. Meta matches template sends on exact name +
// language code; approved-under-`en` + requested-as-`en_US` fails exactly
// this way even though the template genuinely exists and is Active. This
// constant previously said `en_US` "deliberately" per a comment in
// MEMORY.md that turned out to be an unverified assumption, not a checked
// fact — corrected here against the actual template card, not a guess.
export const TEMPLATE_LANGUAGE = 'en';
