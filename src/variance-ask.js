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

// Is this tag one of Jain's documented variance points? Derived from
// CATEGORIES.jain.variancePoints — never hand-duplicated here.
function isJainVariancePoint(tag) {
  return !!tag && (CATEGORIES.jain?.variancePoints || []).includes(tag);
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
  if (!isJainVariancePoint(tag)) return null;

  const overrides = Array.isArray(user?.ingredient_overrides) ? user.ingredient_overrides : [];
  if (overrides.some((o) => o?.tag === tag)) return null; // already has an override, either direction

  const declined = Array.isArray(user?.declined_asks) ? user.declined_asks : [];
  if (declined.includes(tag)) return null; // already said "avoid it always"

  return tag;
}

// Builds the 2-button ask payload for a single tag. Row/button ids are
// the typed tokens the pending reply handler matches on ('avoid'/'fine'),
// same convention as every other tap-or-type ask in this codebase.
export function buildVarianceAsk(tag) {
  const label = VARIANCE_LABELS[tag] || tag;
  return {
    body: `Contains ${label} — is that ok for you?`,
    buttons: [
      { id: 'avoid', title: 'Avoid it always' },
      { id: 'fine', title: "It's fine for me" },
    ],
  };
}

// Self-serve picker: every Jain variance-point tag with its current status,
// so a user can browse/edit their whole customization list at once instead
// of waiting for each ingredient to come up in a scan (the contextual ask
// above). Same underlying data (ingredient_overrides) and same tags
// (CATEGORIES.jain.variancePoints) as the contextual path — this is just a
// different entry point into it, triggered by "change my diet"/"change my
// strictness" (rebuild-profile-update.js's ask_level branch) instead of a
// scan. Returns `tags` alongside `rows` in the SAME order, so the caller can
// store it as pending.choices — the reply handler resolves a numbered tap
// against THIS exact list, not a freshly recomputed one, so a mid-flight
// watchlist.js change can't shift what a stale pending record thinks was
// offered (same discipline as category_pick).
export function buildJainCustomizePicker(user) {
  const overrides = Array.isArray(user?.ingredient_overrides) ? user.ingredient_overrides : [];
  const allowedTags = new Set(overrides.filter((o) => o?.action === 'allow').map((o) => o.tag));
  const tags = CATEGORIES.jain?.variancePoints || [];
  // Description states the ACTION tapping this row takes, not just the
  // passive current state — a user tapped a row reading only "Currently:
  // avoided (default)" expecting that to REINFORCE avoiding it, not flip it
  // to allowed (caught live on staging testing). Tap is always a toggle;
  // the wording now says so explicitly on every row.
  const rows = tags.map((tag, i) => ({
    id: String(i + 1),
    title: VARIANCE_LABELS[tag] || tag,
    description: allowedTags.has(tag)
      ? 'Tap to avoid — currently allowed'
      : 'Tap to allow — currently avoided',
  }));
  return {
    body: 'Tap an ingredient to toggle it on or off for you:',
    buttonLabel: 'Customize',
    rows,
    tags,
  };
}
