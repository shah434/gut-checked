// ============================================
// tradition-ask.js — resurfacing Jain / Swaminarayan for users who never
// picked one.
//
// THE PROBLEM THIS REPLACES. The old ask fired after a SINGLE onion or garlic
// hit and guessed one tradition outright ("Are you Swaminarayan?"). Onion is
// in a huge share of Indian packaged food, so it fired on nearly everyone's
// first scan — and it asked about someone's religion off the back of a snack
// label. It is deleted with this module (jain/baps come out of ask-queue's
// PRIORITY, so the category ask can no longer raise either).
//
// TWO DESIGN RULES, both from live discussion (2026-07-28, Parth):
//
//  1. NEVER GUESS WHICH TRADITION. Show both and let the user pick. Jain and
//     Swaminarayan share the onion/garlic rule and differ on almost
//     everything else (BAPS eat potato and root veg freely), so label
//     contents genuinely cannot tell them apart. A menu is also far less
//     presumptuous than a guess at someone's identity.
//
//  2. THE PRODUCT TELLS YOU NOTHING ABOUT THE PERSON. A samosa mix has onion,
//     garlic and potato; a Jain, a Swaminarayan and someone with no rules at
//     all all scan the same packet. So the label-based trigger is a VOLUME
//     CONTROL, not evidence — it decides how often we ask, not how confident
//     we are. The real evidence is what the user DOES, which is why the
//     strongest path here is the follow-up after they flag onion or garlic
//     themselves (see TRADITION_TRIGGER_TAGS): at that point nothing is being
//     inferred.
//
// PURE. No I/O. The caller sends, persists and logs.
// ============================================

import { TAGS } from './watchlist.js';

// One key for the whole question — asked once, ever, however it was reached.
export const TRADITION_ASK_KEY = 'tradition';

export const TRADITION_JAIN = '__trad_jain__';
export const TRADITION_BAPS = '__trad_baps__';
export const TRADITION_NEITHER = '__trad_neither__';

// -- The label-based trigger (backup path) --------------------------------
// Both alliums, plus at least one of the "root-ish" markers. Parth's call
// over the simpler onion+garlic: alliums alone appear on too much of the
// shelf to be worth interrupting for.
//
// `ginger` here means ANY ginger, dried or fresh. That is deliberately
// looser than the RESTRICTION — dried ginger is permitted and is not
// flagged in a verdict (see watchlist.js). Presence of ginger is only ever a
// hint that a tradition might be in play; it never marks food as a problem.
const TRIGGER_ALLIUMS = ['onion', 'garlic'];
const TRIGGER_ROOTISH = ['potato', 'other_root_veg'];

// Rare enough that seeing one alongside alliums is worth asking about even
// though the combo above didn't complete.
const TRIGGER_RARE = ['mushroom', 'honey', 'sprouted_pulses', 'brinjal_figs'];

// Ginger in ANY form counts (Parth: "make it just ginger, doesn't matter if
// it's dried or not"), so this reads the ingredient NAME rather than a tag.
//
// Deliberately not a watchlist tag. Dried ginger is permitted and therefore
// untagged, and adding a broad `ginger` alias would risk shadowing
// `ginger root` / `fresh ginger` — which ARE restricted — because alias
// lookup is fuzzy containment. Reading the name keeps the hint completely
// separate from the restriction, which is the whole point: ginger nudges us
// toward asking a question, and never toward marking food as a problem.
//
// `\bginger\b` so "gingerbread" doesn't count.
const RE_ANY_GINGER = /\bginger\b/i;

// Does THIS scan justify raising the question?
export function scanSuggestsTradition(taggedIngredients) {
  const list = taggedIngredients || [];
  const tags = new Set(list.map((i) => i?.tag).filter(Boolean));
  const hasAlliums = TRIGGER_ALLIUMS.every((t) => tags.has(t));
  if (!hasAlliums) return false;
  return TRIGGER_ROOTISH.some((t) => tags.has(t))
    || TRIGGER_RARE.some((t) => tags.has(t))
    || list.some((i) => RE_ANY_GINGER.test(i?.name || ''));
}

// -- The user-action trigger (primary path) -------------------------------
// Flagging one of these — through the add loop, or by typing "I don't eat
// potato" — is a statement about the PERSON, not the packet, so it earns the
// question immediately with no accumulation.
//
// mushroom and honey are deliberately EXCLUDED (Parth, 2026-07-28): most
// people who say "I don't eat mushroom" simply dislike mushrooms, and "I
// don't eat honey" is usually vegan. Answering "are you Jain?" to either
// reads as a non-sequitur.
export const TRADITION_TRIGGER_TAGS = [
  'onion', 'garlic', 'potato', 'other_root_veg', 'brinjal_figs', 'sprouted_pulses',
];

export function flagSuggestsTradition(tag) {
  return TRADITION_TRIGGER_TAGS.includes(tag);
}

// May we raise this at all? Never for someone who already has a tradition —
// that question is answered — and never twice (the ledger enforces the rest).
export function traditionAskEligible(user) {
  return !user?.religious_overlay;
}

// -- The ask ---------------------------------------------------------------
// `justFlagged` distinguishes the two paths. After a user flags garlic
// themselves the question is a natural next sentence and should read like
// one; raised off a scan it has to explain itself first.
export function buildTraditionAsk({ justFlagged = null } = {}) {
  const label = justFlagged ? (TAGS[justFlagged]?.id || justFlagged).replace(/_/g, ' ') : null;
  const body = label
    ? `A lot of people who avoid ${label} follow one of these. Does either match how you eat?`
    : 'This has onion, garlic and a few other things some traditions avoid. Does either match how you eat?';
  return {
    body,
    buttons: [
      { id: TRADITION_JAIN, title: 'Jain' },
      { id: TRADITION_BAPS, title: 'Swaminarayan' },
      { id: TRADITION_NEITHER, title: 'Neither' },
    ],
  };
}

// What a pick writes. Mirrors category-ask.js's ROW_ACTIONS shape so the
// existing profile-write path can consume it unchanged.
export function resolveTraditionPick(token) {
  const norm = (token || '').trim().toLowerCase();
  if (norm === TRADITION_JAIN || norm === 'jain') return { religious_overlay: 'jain' };
  if (norm === TRADITION_BAPS || norm === 'swaminarayan' || norm === 'baps') {
    return { religious_overlay: 'swaminarayan' };
  }
  if (norm === TRADITION_NEITHER || norm === 'neither' || norm === 'no' || norm === 'none') {
    return { decline: true };
  }
  return null;
}

// Optional extras offered right after a pick — never auto-applied. Only
// leafy_veg today; the list is per-overlay so BAPS can get its own when
// Parth sends it. An empty list skips the step entirely.
const TRADITION_EXTRAS = {
  jain: ['leafy_veg'],
  swaminarayan: [],
};

export function traditionExtras(overlay) {
  return TRADITION_EXTRAS[overlay] || [];
}

// The "Neither" reply. Names the exact phrases that work, because a dead-end
// instruction is worse than none — all of these are verified to resolve
// through the diet parser (see tests).
export const TRADITION_DECLINED_TEXT =
  `No problem 🙏🏾 If you ever want the full set of rules, just say "I'm Jain" or "I'm Swaminarayan" and I'll set it up.`;
