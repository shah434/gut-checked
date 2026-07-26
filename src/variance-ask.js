// ============================================
// variance-ask.js — contextual Jain variance-point override ask (P1-46,
// docs/PRD.md F4 — part of the Jain engine migration, Phase 2/4).
//
// Once Jain moves off the strictness-level engine onto the structured
// watchlist one (migration Phase 3, not yet shipped — this module is
// built and tested in isolation first, same "inert infra before wiring
// in" pattern as the ask-queue governor), Jain defaults to the STRICTEST
// ruleset: every variance-point ingredient restricted. This is how users
// loosen it contextually — the moment a scan's verdict hinges on a
// variance-point tag (root vegetables, onion/garlic, mushroom, honey,
// sprouted pulses, fermented, brinjal/figs), ask right there:
// "contains potato — is that ok for you? [Avoid it always] [It's fine for me]".
//
// Two-button, verb-restating labels (P1-32) — never Yes/No, which a
// low-attention reply answers against the wrong implied question.
// ============================================

import { CATEGORIES } from './watchlist.js';
import { overlayCategoryFor } from './profiles.js';

// Human-readable phrasing for each variance-point tag — short, generic
// concept names (not the specific ingredient text as scanned), matching
// the tone of CATEGORIES' own labels. Deliberately NOT derived from the
// scanned ingredient's exact printed name ("Potato Starch") — the ask is
// about the CONCEPT the user is customizing, not the specific product.
const VARIANCE_LABELS = {
  potato: 'potato',
  other_root_veg: 'root vegetables',
  onion: 'onion',
  garlic: 'garlic',
  mushroom: 'mushroom',
  honey: 'honey',
  brinjal_figs: 'eggplant/figs',
  yeast_fermented: 'fermented ingredients',
  sprouted_pulses: 'sprouted pulses',
};

// Is this tag one of THIS user's own overlay's documented variance points?
// Resolved via overlayCategoryFor (profiles.js) — jain and baps each carry
// their own variancePoints list (deliberately different sets — see
// watchlist.js's CATEGORIES.baps comment for why onion/garlic are a variance
// point for BAPS but not Jain), never hand-duplicated here.
// Shared label lookup so callers outside this file (pending-registry.js's
// multi-toggle confirmation) don't hand-duplicate VARIANCE_LABELS.
export function varianceLabel(tag) {
  return VARIANCE_LABELS[tag] || tag;
}

// Capitalized variant for standalone display (list-picker row titles,
// Flow checkbox option titles) — deliberately separate from varianceLabel
// itself, since that's also used mid-sentence ("I flagged potato above by
// default...") where a capital would read oddly.
export function varianceLabelCapitalized(tag) {
  const label = varianceLabel(tag);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function isOverlayVariancePoint(tag, user) {
  if (!tag) return false;
  const categoryId = overlayCategoryFor(user);
  return !!categoryId && (CATEGORIES[categoryId]?.variancePoints || []).includes(tag);
}

// Given a JUST-COMPUTED verdict (verdict-eval.js's evaluateVerdict output)
// and the user it was computed for, find the tag (if any) worth asking a
// contextual override for. Reuses evald.deciding — the single most
// relevant, timely thing to ask about, not a separate re-scan of every
// tagged ingredient. Returns null when there's nothing to ask (no
// variance-point tag decided this verdict, or the user already has an
// override or previously declined this exact tag).
export function findVariancePointToAsk(evald, user) {
  const tag = evald?.deciding?.tag;
  if (!isOverlayVariancePoint(tag, user)) return null;

  const overrides = Array.isArray(user?.ingredient_overrides) ? user.ingredient_overrides : [];
  if (overrides.some((o) => o?.tag === tag)) return null; // already has an override, either direction

  const declined = Array.isArray(user?.declined_asks) ? user.declined_asks : [];
  if (declined.includes(tag)) return null; // already said "avoid it always"

  return tag;
}

// Builds the 2-button ask payload for a single tag. Row/button ids are
// the typed tokens the pending reply handler matches on ('avoid'/'fine'),
// same convention as every other tap-or-type ask in this codebase.
// Body wording (2026-07-25 live-testing fix): the verdict just shown ABOVE
// this ask already gave a definitive ❌/conflict call using the strict-by-
// default assumption — the old "Contains potato — is that ok for you?"
// phrasing read as if the bot hadn't already decided, re-litigating a
// question the user just saw answered. This is really a DIFFERENT, forward-
// looking question ("was that default right for you, going forward?"), so
// it now says so explicitly instead of repeating the same shape of question.
export function buildVarianceAsk(tag) {
  const label = VARIANCE_LABELS[tag] || tag;
  return {
    body: `I flagged ${label} above by default — is that right for you, or is ${label} actually fine to eat?`,
    buttons: [
      { id: 'avoid', title: 'Avoid it always' },
      { id: 'fine', title: "It's fine for me" },
    ],
  };
}

// Same buttons, shorter and more direct body — used when a free-text reply
// came back genuinely ambiguous (pending-registry.js's interpreter
// 'unclear' branch), instead of re-sending the original ask verbatim.
// Names the default it'll fall back to (flag it — the strict-by-default
// posture every overlay already starts from) so a second unclear reply
// still leaves the user knowing what happens.
export function buildVarianceReask(tag) {
  const label = VARIANCE_LABELS[tag] || tag;
  return {
    body: `Are you sure? I can flag ${label} for you 🙏🏾`,
    buttons: [
      { id: 'avoid', title: 'Avoid it always' },
      { id: 'fine', title: "It's fine for me" },
    ],
  };
}

// Self-serve picker: every variance-point tag THIS user's overlay carries,
// with its current status, so a user can browse/edit their whole
// customization list at once instead of waiting for each ingredient to come
// up in a scan (the contextual ask above). Same underlying data
// (ingredient_overrides) and same tags (CATEGORIES[overlay].variancePoints)
// as the contextual path — this is just a different entry point into it,
// triggered by "change my diet" (rebuild-profile-update.js's ask_level
// branch) instead of a scan. Works for any overlay with variance points
// (jain, baps) via overlayCategoryFor — not hardcoded to Jain. Returns
// `tags` alongside `rows` in the SAME order, so the caller can store it as
// pending.choices — the reply handler resolves a numbered tap against THIS
// exact list, not a freshly recomputed one, so a mid-flight watchlist.js
// change can't shift what a stale pending record thinks was offered (same
// discipline as category_pick).
export function buildOverlayCustomizePicker(user) {
  const overrides = Array.isArray(user?.ingredient_overrides) ? user.ingredient_overrides : [];
  const allowedTags = new Set(overrides.filter((o) => o?.action === 'allow').map((o) => o.tag));
  const categoryId = overlayCategoryFor(user);
  const tags = CATEGORIES[categoryId]?.variancePoints || [];
  // Description states the ACTION tapping this row takes, not just the
  // passive current state — a user tapped a row reading only "Currently:
  // avoided (default)" expecting that to REINFORCE avoiding it, not flip it
  // to allowed (caught live on staging testing). Tap is always a toggle;
  // the wording now says so explicitly on every row.
  const rows = tags.map((tag, i) => ({
    id: String(i + 1),
    title: varianceLabelCapitalized(tag),
    description: allowedTags.has(tag)
      ? 'Tap to avoid — currently allowed'
      : 'Tap to allow — currently avoided',
  }));
  return {
    // WhatsApp's list UI only lets you tap one row at a time (no native
    // multi-select) — typing several numbers is the only way to toggle more
    // than one in a single reply, so the body teaches that explicitly
    // (2026-07-26, explicit request: users need to toggle multiple at once).
    body: 'Tap an ingredient to toggle it, or type a few numbers at once (like "1, 3") to toggle several:',
    buttonLabel: 'Customize',
    rows,
    tags,
  };
}
