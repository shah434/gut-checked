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

import { CATEGORIES, TAGS } from './watchlist.js';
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
  // Added 2026-08-14 with the Jain form's expanded option list. Without an
  // entry here varianceLabel falls back to the raw tag id, which would put
  // "Ginger_turmeric_dried" in front of a user.
  leafy_veg: 'leafy vegetables',
  multi_seeded: 'multi-seeded vegetables',
  ginger_turmeric_dried: 'dried ginger/turmeric',
  ginger_turmeric_fresh: 'fresh ginger/turmeric',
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
//
// ASK ONCE, EVER — not the [0,3,8] backoff every other ask in this app uses
// (2026-08-14, explicit product decision). Every other variance point is
// also reachable through the "Customize Jain/Swaminarayan" form, which is
// the better answer to the same question — one visit sets all 12/13 at
// once. Coming back to re-ask the same single ingredient across three
// separate scans (the shared schedule's normal behaviour) just nags at
// someone who has a perfectly good, more complete way to answer already.
// Shown once, silence included, and it never comes back for that tag.
//
// `ledger` (ask-ledger.js, 2026-07-27) — the appearance-based canAsk this
// used to call is gone for this ask type; `ledger.asks?.[tag]` existing AT
// ALL (shown, answered either way, or recorded by the form) is now the
// entire gate, alongside the two checks every ask still respects: the
// global stop switch and the global cooldown before a FIRST showing.
export function findVariancePointToAsk(evald, user, ledger = null) {
  const tag = evald?.deciding?.tag;
  if (!isOverlayVariancePoint(tag, user)) return null;

  const overrides = Array.isArray(user?.ingredient_overrides) ? user.ingredient_overrides : [];
  if (overrides.some((o) => o?.tag === tag)) return null; // already has an override, either direction

  if (ledger) {
    if (ledger.stopped) return null;
    if (ledger.asks?.[tag]) return null; // shown before, in any form — never again
    if (ledger.scans < ledger.cooldown_until) return null; // still honour the cooldown on the FIRST showing
  } else {
    const declined = Array.isArray(user?.declined_asks) ? user.declined_asks : [];
    if (declined.includes(tag)) return null; // already said "avoid it always"
  }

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
// "by default" was WRONG for an opt-in variance point (2026-08-14 finding).
// leafy_veg/multi_seeded/ginger_turmeric_dried carry `category: []` — never
// flagged automatically for anyone — so if one of them decided this verdict,
// it is only because the user personally turned it on (through the form, or
// a typed "flag spinach for me"). Telling them "I flagged this by default"
// misstates why the flag exists. `category.length` distinguishes the two: a
// real category-derived variance point (potato, honey, onion) has one, an
// opt-in point does not.
function isOptIn(tag) {
  return (TAGS[tag]?.category || []).length === 0;
}

export function buildVarianceAsk(tag) {
  const label = VARIANCE_LABELS[tag] || tag;
  const body = isOptIn(tag)
    ? `I flagged ${label} above because you asked me to — still want that, or is ${label} actually fine to eat?`
    : `I flagged ${label} above by default — is that right for you, or is ${label} actually fine to eat?`;
  return {
    body,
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

// buildOverlayCustomizePicker and matchVarianceReply were DELETED 2026-08-14.
//
// They were a WhatsApp tap-one-toggle-repeat list over the same variance
// points the select form's screen 3 renders — a second implementation of one
// screen, and the worse one: it capped at 10 rows against a 13-option list,
// changed one thing per tap and re-sent itself, and needed its own parser to
// match typed ingredient names back to tags.
//
// Everything that reached it now opens the form instead
// (rebuild-profile-update.js's sendCustomizeLink). The contextual per-scan
// ask above (buildVarianceAsk) is untouched — that one asks about a single
// ingredient at the moment it decides a verdict, which is a different job
// this file still owns.
