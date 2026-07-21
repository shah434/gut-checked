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

export {
  LEVELS, ORDINAL, LABELS, LEVEL_BY_NUMBER, LEVEL_WORD_PATTERN,
  THRESHOLD, MEMBERS, GATED_INGREDIENTS, RULESET_VERSION,
  parseStrictnessInput, labelFor, shouldAskStrictness,
  gatedViolationInLine, renderJainRules,
};

// Which engine backs each community today. Only 'jain' has a code-driven
// threshold table; every other community (BAPS/swaminarayan etc.) is
// prose-only (RULES_BAPS in prompts.js) until F1 generalizes them into
// watchlist.js.
export const PROFILE_TEMPLATES = {
  jain: { engine: 'strictness' },
};

// effectiveRestrictions(user) = expand(profile, strictness) ± overrides.
// No per-user overrides exist yet (ingredient_overrides ships in migration
// 005) — today this is a pure pass-through of the Jain threshold engine for
// Jain users, and null for every other community (unchanged, prose-only
// path stays exactly as it is).
export function effectiveRestrictions(user) {
  if (user?.community !== 'jain') return null;
  return {
    template: 'jain',
    ordinal: ORDINAL[user.strictness] ?? null,
    threshold: THRESHOLD,
    gatedIngredients: GATED_INGREDIENTS,
  };
}
