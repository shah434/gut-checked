// ============================================
// profiles.js — profile templates and effective-restriction resolution.
//
// Front door for "what does this user's profile restrict" — callers import
// strictness primitives through here instead of reaching into strictness.js
// directly. strictness.js remains the Jain template's internals unchanged;
// this file re-exports its exports as-is (P1-02, docs/PRD.md F0) and adds
// effectiveRestrictions(user), which will grow to fold in per-user overrides
// once migration 005 (ingredient_overrides) ships.
// ============================================

import {
  LEVELS, ORDINAL, LABELS, LEVEL_BY_NUMBER, LEVEL_WORD_PATTERN,
  THRESHOLD, MEMBERS, GATED_INGREDIENTS, RULESET_VERSION,
  parseStrictnessInput, labelFor, shouldAskStrictness,
  gatedViolationInLine, renderJainRules,
} from './strictness.js';
import { CATEGORIES, TAGS, allTriggersForCategory, ancestorsOf } from './watchlist.js';

export {
  LEVELS, ORDINAL, LABELS, LEVEL_BY_NUMBER, LEVEL_WORD_PATTERN,
  THRESHOLD, MEMBERS, GATED_INGREDIENTS, RULESET_VERSION,
  parseStrictnessInput, labelFor, shouldAskStrictness,
  gatedViolationInLine, renderJainRules,
};

// base_diet → the watchlist categories it expands to. Vegetarian is the
// default lens (its animal-derived flags); vegan is the superset; eggetarian
// eats eggs so it's just the vegetarian flags (egg lives in the eggless
// category, which eggetarian does NOT get); non_vegetarian adds no base flags.
// vegetarian/vegan's chains are GENERATED from CATEGORIES.vegan.extends
// (watchlist.js) rather than hand-typed, so this can't drift from the single
// declared hierarchy — each ancestor still gets its OWN restriction entry
// below (addCategory), which is what drives the "Vegetarian, Eggless, Vegan"
// receipt line. eggetarian/non_vegetarian aren't part of that graph (no
// watchlist category of their own) and stay hand-written.
const BASE_DIET_CATEGORIES = {
  vegetarian: ancestorsOf('vegetarian'),
  eggetarian: ['vegetarian'],
  vegan: ancestorsOf('vegan'),
  non_vegetarian: [],
};

// religious_overlay → the binary watchlist category it maps to. jain is
// DELIBERATELY absent: it stays on the strictness THRESHOLD engine (see
// effectiveRestrictions). swaminarayan/satvik have no dedicated category yet,
// so they map to their common denominator, no-onion-garlic, for Phase 1.
const OVERLAY_CATEGORY = {
  nong: 'nong',
  halal: 'halal',
  swaminarayan: 'nong',
  satvik: 'nong',
};

// effectiveRestrictions(user) → the `profile` contract consumed by
// verdict-eval.js evaluateVerdict:
//   { hasProfile, profileLabel, restrictions:[{category,label,violatingTags}],
//     overrides:{[tag]:'allow'|'block'}, legacyOverlay, strictness }
//
// legacyOverlay: when 'jain', the caller must route the verdict through the
// existing strictness/THRESHOLD prose engine, NOT the watchlist evaluator —
// the watchlist's coarse root_veg tag (potato + carrot in one tag) can't
// express Jain's per-level root-veg rules (potato flex-only, carrot
// moderate-ok), so forcing it through the evaluator would regress Jain
// behavior (P1-61). Everyone else uses the evaluator.
//
// Cross-schema: reads the new profile columns, falling back to the old
// community/strictness (prod hasn't run migration 005), so it's correct in
// both environments — same approach as the logEvent cross-schema fix.
export function effectiveRestrictions(user) {
  const empty = { hasProfile: false, profileLabel: null, restrictions: [], overrides: {}, legacyOverlay: null, strictness: null };
  if (!user) return empty;

  const overlay = user.religious_overlay
    ?? (user.community === 'jain' ? 'jain' : user.community === 'baps' ? 'swaminarayan' : null);
  const strictness = user.overlay_strictness ?? user.strictness ?? null;
  const baseDiet = user.base_diet ?? 'vegetarian';
  const confirmed = Array.isArray(user.confirmed_profiles) ? user.confirmed_profiles : [];
  const restrictedIngredients = Array.isArray(user.restricted_ingredients) ? user.restricted_ingredients : [];
  const overrideList = Array.isArray(user.ingredient_overrides) ? user.ingredient_overrides : [];

  // No active confirmation of ANY kind → disclosure mode. base_diet defaults
  // to 'vegetarian' in the DB for everyone, so it is NOT a confirmation signal
  // on its own; the vegetarian default still applies as the disclosure veg
  // call (verdict-eval.js), just not as a full verdict-mode restriction.
  const hasConfirmation =
    confirmed.length > 0 || !!overlay || restrictedIngredients.length > 0 || overrideList.length > 0;
  if (!hasConfirmation) return empty;

  const legacyOverlay = overlay === 'jain' ? 'jain' : null;

  const restrictions = [];
  const addCategory = (catId) => {
    const cat = CATEGORIES[catId];
    if (!cat || restrictions.some((r) => r.category === catId)) return;
    // allTriggersForCategory (not the direct triggersForCategory) so a
    // single-category confirm — e.g. a future 'jain' entry in
    // confirmed_profiles — correctly inherits everything its ancestor
    // (nong) restricts too, without needing its own ancestor-array
    // expansion the way BASE_DIET_CATEGORIES gets above.
    restrictions.push({ category: catId, label: cat.label, violatingTags: allTriggersForCategory(catId) });
  };
  const addTag = (tag) => {
    if (!tag || !TAGS[tag] || restrictions.some((r) => r.violatingTags.includes(tag))) return;
    restrictions.push({ category: `tag:${tag}`, label: TAGS[tag].id, violatingTags: [tag] });
  };

  for (const c of (BASE_DIET_CATEGORIES[baseDiet] || [])) addCategory(c);
  if (overlay && OVERLAY_CATEGORY[overlay]) addCategory(OVERLAY_CATEGORY[overlay]);
  for (const c of confirmed) addCategory(c);
  for (const ri of restrictedIngredients) addTag(typeof ri === 'string' ? ri : ri?.tag);

  const overrides = {};
  for (const o of overrideList) {
    if (o?.tag && (o.action === 'allow' || o.action === 'block')) overrides[o.tag] = o.action;
  }
  for (const [tag, action] of Object.entries(overrides)) if (action === 'block') addTag(tag);

  const labelParts = [...new Set(restrictions.map((r) => r.label))];
  const profileLabel = labelParts.length ? labelParts.join(', ') : (legacyOverlay ? 'Jain' : null);

  return { hasProfile: true, profileLabel, restrictions, overrides, legacyOverlay, strictness };
}
