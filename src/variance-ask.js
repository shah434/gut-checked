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
