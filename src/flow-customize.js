// ============================================
// flow-customize.js — Phase 2 Customize Flow. A proper WhatsApp Flow
// (single-screen checkbox group, submit once) for setting several
// ingredient overrides at once, replacing the tap-one-row-at-a-time list
// picker (buildOverlayCustomizePicker, variance-ask.js) for clients that
// support Flows. Same underlying data (ingredient_overrides,
// CATEGORIES[overlay].variancePoints) — this is a richer UI on the SAME
// model, not a new one.
//
// Checkbox meaning (2026-07-26, explicit request): checked = "flag this,
// I don't eat it" — matches the "flag peanut for me" language already used
// elsewhere in the app. Since every overlay defaults to the strictest
// ruleset, everything starts checked; unchecking is how a user loosens a
// specific ingredient.
//
// Pure logic only, no I/O — whatsapp.js sends the message, worker.js
// receives the reply. Requires the Flow to already exist as a published
// asset in Meta's WhatsApp Manager (env.FLOW_CUSTOMIZE_ID references it) —
// this module has no way to create that asset; see flows/customize.json,
// the JSON to paste into Meta's Flow Builder to create it.
// ============================================

import { CATEGORIES } from './watchlist.js';
import { overlayCategoryFor } from './profiles.js';
import { planVariance } from './profile-edit.js';
import { varianceLabelCapitalized } from './variance-ask.js';

// True if this user's overlay even has variance points to customize —
// callers use this to decide whether sending the flow (or the list-picker
// fallback) makes sense at all, same guard buildOverlayCustomizePicker's
// caller already applies.
export function hasCustomizableVariancePoints(user) {
  const categoryId = overlayCategoryFor(user);
  return (CATEGORIES[categoryId]?.variancePoints || []).length > 0;
}

// The initial screen data sent WITH the flow message (flow_action_payload).
// Pre-fills the checkbox group with this user's own variance points, checked
// meaning "flag this, I don't eat it" (2026-07-26, explicit request — matches
// the "flag peanut for me" language already used elsewhere in the app,
// rather than the earlier "checked = allow it" framing). Since every
// overlay defaults to the STRICTEST ruleset, a brand-new user sees every box
// checked (nothing has an override yet, so everything's still flagged by
// default) — unchecking one is how they say "actually, this is fine for my
// family." No data-exchange endpoint needed, since this is computed
// server-side at the moment we decide to send the flow.
export function buildCustomizeFlowData(user) {
  const overrides = Array.isArray(user?.ingredient_overrides) ? user.ingredient_overrides : [];
  const allowedTags = new Set(overrides.filter((o) => o?.action === 'allow').map((o) => o.tag));
  const categoryId = overlayCategoryFor(user);
  const tags = CATEGORIES[categoryId]?.variancePoints || [];
  return {
    checkbox_options: tags.map((tag) => ({ id: tag, title: varianceLabelCapitalized(tag) })),
    // Checked = still flagged = NOT already allowed.
    initial_selected: tags.filter((tag) => !allowedTags.has(tag)),
  };
}

// Parse a submitted Flow response (message.interactive.nfm_reply's
// response_json, already JSON.parse'd by the caller) into the new full
// ingredient_overrides array for this user.
//
// Full-replace per variance point, not a delta: every tag in checkedTags
// (still flagged, per the user) has its override REMOVED entirely
// (reverting to default-flagged, if it had a stale 'allow' from before);
// every OTHER variance-point tag this user's overlay carries — the ones
// left UNCHECKED, i.e. "this is fine to eat" — gets an 'allow' override. A
// checkbox group's submission is a complete picture of "what's checked
// right now", not an incremental change, so treating it as a delta would
// leave a stale allow behind for anything the user re-checked. Any override
// OUTSIDE this user's variance points (e.g. an allergy tag set some other
// way) is left untouched — this only ever touches the tags the flow itself
// showed.
export function applyCustomizeFlowResponse(user, checkedTags) {
  const categoryId = overlayCategoryFor(user);
  const variancePoints = [...(CATEGORIES[categoryId]?.variancePoints || [])];
  const stillFlagged = new Set(Array.isArray(checkedTags) ? checkedTags : []);

  // planVariance (profile-edit.js) owns the merge as of 2026-07-27 — this was
  // the last of three places that hand-rolled the same override write, each
  // with its own idea of it and none applying canUnflag. It takes the full
  // picture, which is what a checkbox submission IS, so the full-replace
  // semantics this function has always needed come for free rather than being
  // re-derived here.
  const { fields } = planVariance(user, {
    allow: variancePoints.filter((tag) => !stillFlagged.has(tag)),
    avoid: variancePoints.filter((tag) => stillFlagged.has(tag)),
  }, 'customize_flow');

  return fields.ingredient_overrides;
}
