// ============================================
// category-ask.js — the P1-40/41/43 contextual category ask (F4, docs/PRD.md).
//
// Complements the one-time diet picklist (P1-39, onboarding.js): once a
// user's CONFIRMED dictionary flags cross a category's discriminator
// threshold (CATEGORIES[id].discriminators / minConfirmed, watchlist.js),
// this fires that category's own ask — for skippers who never answered the
// diet picklist, AND for already-profiled users showing evidence of a
// LAYERED restriction the diet picklist can't capture (e.g. a confirmed
// Vegetarian whose scans keep flagging wheat).
//
// Scoped for this PR: single-category triggering only (no dynamic
// "evidence supports two categories" re-ask from P1-41 — the static "Both"
// row already covers the common case); Jain users are excluded (their
// jain/nong axis is fully resolved by the legacy overlay, and allergy-tier
// layering for Jain users is deferred to a follow-up PR).
// ============================================

import { CATEGORIES, ancestorsOf } from './watchlist.js';
import { PRIORITY } from './ask-queue.js';

// Row label -> the profile fields that picking it writes. 'Both' and the
// "None" rows are resolved separately (see resolveCategoryPick below).
const ROW_ACTIONS = {
  'Vegetarian': { confirmed_profiles: ['vegetarian'] },
  'Eggetarian': { confirmed_profiles: ['vegetarian'], base_diet: 'eggetarian' },
  'Vegan': { confirmed_profiles: ['vegetarian', 'eggless', 'vegan'], base_diet: 'vegan' },
  'Jain': { religious_overlay: 'jain' },
  'No onion-garlic': { religious_overlay: 'nong' },
  'Halal': { religious_overlay: 'halal' },
  'Dairy-free': { confirmed_profiles: ['dairy_free'] },
  // "Certified dairy OK" means only the filler ingredient (lactose) is
  // restricted, not the whole dairy_free category — a single-tag
  // restriction, same mechanism as a soft-ask allergy confirm.
  'Lactose-free (certified dairy OK)': { restricted_ingredient_tag: 'lactose' },
  'Gluten-free': { confirmed_profiles: ['gluten_free'] },
  'Peanut allergy': { confirmed_profiles: ['peanut'] },
  'Tree nut allergy': { confirmed_profiles: ['tree_nut'] },
  'Sesame allergy': { confirmed_profiles: ['sesame'] },
  'Soy allergy': { confirmed_profiles: ['soy'] },
};

function isNoneRow(label) {
  return /^None\s*—/.test(label || '');
}

// Whichever religious_overlay is the more SPECIFIC one wins a merge —
// generic over CATEGORIES' extends graph (watchlist.js), not a hardcoded
// pair. `extends` points child → parent (jain extends nong, like a subclass
// extends a superclass): ancestorsOf('jain') = ['nong', 'jain']. The child
// (jain) already covers everything the parent (nong) restricts PLUS its own
// rules, so it's the correct single value to store. Today's only case is
// jain/nong ("Both" always resolves to jain), but this needs no new branch
// if another overlapping overlay is added later. Incomparable overlays
// (neither extends the other) fall back to whichever is present, preferring
// `a`.
function widerOverlay(a, b) {
  if (!a) return b || undefined;
  if (!b) return a;
  if (a === b) return a;
  if (ancestorsOf(a).includes(b)) return a; // a extends b (a is the specific descendant)
  if (ancestorsOf(b).includes(a)) return b; // b extends a
  return a;
}

function mergeActions(a, b) {
  const confirmed = [...new Set([...(a.confirmed_profiles || []), ...(b.confirmed_profiles || [])])];
  return {
    confirmed_profiles: confirmed,
    base_diet: a.base_diet || b.base_diet || undefined,
    religious_overlay: widerOverlay(a.religious_overlay, b.religious_overlay),
    restricted_ingredient_tag: a.restricted_ingredient_tag || b.restricted_ingredient_tag || undefined,
  };
}

// Sum of confirmed-flag hits across a category's discriminator tags.
function discriminatorHits(catId, flagHits) {
  const cat = CATEGORIES[catId];
  if (!cat) return 0;
  return cat.discriminators.reduce((sum, tag) => sum + (flagHits?.[tag] || 0), 0);
}

// Increment per-tag counts from one scan's tagged ingredients. Pure —
// returns a NEW object, never mutates the input. Counts each distinct tag
// once per scan (repeated mentions of the same ingredient in one label
// don't inflate the count).
export function incrementFlagHits(user, taggedIngredients) {
  const current = (user?.flag_hits && typeof user.flag_hits === 'object') ? user.flag_hits : {};
  const tagsThisScan = new Set((taggedIngredients || []).map((t) => t?.tag).filter(Boolean));
  const next = { ...current };
  for (const tag of tagsThisScan) next[tag] = (next[tag] || 0) + 1;
  return next;
}

// The category (if any) whose discriminator threshold is newly crossed and
// isn't already confirmed or declined. `profile` is effectiveRestrictions(user)
// for the SAME user — passed in rather than recomputed so callers that
// already have it don't pay twice.
//
// currentScanTags — the tags THIS scan actually flagged. Required: without
// it, a category could trigger on a scan totally unrelated to it (e.g. an
// unflavored-chips scan asking about peanut, because peanut showed up in a
// PAST scan and the cumulative count crossed the threshold on THIS turn only
// because incrementFlagHits ran again for unrelated tags). The ask must be
// contextually relevant to what the user is looking at right now — the
// cumulative flagHits count still decides WHEN a category is ready to ask
// about, but only a scan that itself contains one of that category's
// discriminators may be the one that actually asks.
//
// confirmedCats includes every category's ANCESTORS too (ancestorsOf), so a
// confirmed Jain user (whose restriction entry is just 'jain') also counts
// 'nong' as covered — Jain extends nong, so a separate onion/garlic ask would
// be redundant. Generic over the extends graph, not a Jain-specific check
// (this replaced a hardcoded jainLegacy guard once Jain moved onto the same
// evaluator as everyone else — Jain migration Phase 3).
export function findTriggeredCategory(user, flagHits, profile, currentScanTags) {
  const declined = Array.isArray(user?.declined_asks) ? user.declined_asks : [];
  const confirmedCats = new Set(
    (profile?.restrictions || []).flatMap((r) => ancestorsOf(r.category))
  );
  const scanTags = currentScanTags instanceof Set ? currentScanTags : new Set(currentScanTags || []);

  for (const catId of PRIORITY) {
    if (declined.includes(catId)) continue;
    if (confirmedCats.has(catId)) continue;
    const cat = CATEGORIES[catId];
    if (discriminatorHits(catId, flagHits) < cat.minConfirmed) continue;
    if (!cat.discriminators.some((tag) => scanTags.has(tag))) continue;
    return catId;
  }
  return null;
}

// Builds the list-message payload for a category's ask (P1-41). Row ids are
// '1'..N — same typed-token convention as DIET_PICKLIST/fast_pick.
export function buildCategoryAsk(catId) {
  const cat = CATEGORIES[catId];
  const isAllergy = ['peanut', 'tree_nut', 'sesame', 'soy'].includes(catId);
  const body = isAllergy
    ? `I've flagged ${cat.label.replace(' allergy', '').toLowerCase()} a couple of times — want me to always call that out for you?`
    : `I've noticed a few things I'd flag for ${cat.label} — want me to start checking labels against that automatically?`;
  const rows = cat.pickerRows.map((title, i) => ({ id: String(i + 1), title }));
  const fallbackText = `${body}\n\n${rows.map((r) => `${r.id} — ${r.title}`).join('\n')}`;
  return { body, buttonLabel: 'Choose', rows, fallbackText };
}

// Resolves a picked row LABEL (as stored in pending.choices) for the given
// category into the profile-write action. Returns { decline: true } for a
// "None" row, or null if the label isn't recognized (defensive — should
// never happen since choices always come from buildCategoryAsk's own rows).
export function resolveCategoryPick(catId, label) {
  if (isNoneRow(label)) return { decline: true };
  if (label === 'Both') {
    const cat = CATEGORIES[catId];
    const [firstLabel, secondLabel] = cat.pickerRows.filter((r) => r !== 'Both' && !isNoneRow(r));
    const first = ROW_ACTIONS[firstLabel];
    const second = ROW_ACTIONS[secondLabel];
    if (!first || !second) return null;
    return mergeActions(first, second);
  }
  return ROW_ACTIONS[label] || null;
}
