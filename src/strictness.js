// ============================================
// strictness.js — Level enum shared by BAPS's 3-tier strictness system.
//
// Jain moved off this engine onto the structured watchlist evaluator (Jain
// migration Phase 3) — the THRESHOLD table, gated-ingredient backstop, and
// Jain rule-text renderer that used to live here are gone. LEVELS/ORDINAL/
// LABELS and the parsing/copy helpers stay: BAPS still uses this same
// strict/moderate/flex scale for its own (unrelated) onion-garlic rules.
// ============================================

// Bump on any rule change. Embedded in the cached prompt block so a deploy
// busts the 1h shared cache instead of serving stale rules.
export const RULESET_VERSION = 'jain-v6';

// Ordinal order: 1 = strictest … 3 = most relaxed.
export const LEVELS = ['strict', 'moderate', 'flex'];

export const ORDINAL = {
  strict: 1, moderate: 2, flex: 3,
};

export const LABELS = {
  strict:   'Strict',
  moderate: 'Moderate',
  flex:     'Flexible',
};

export const LEVEL_BY_NUMBER = {
  1: 'strict', 2: 'moderate', 3: 'flex',
};

// ── Parsing ──────────────────────────────────────────────────────────────
// Accepts a number 1–3, a canonical key, a label, or a common synonym.
// Old 5-level synonyms (very strict, monk, maharaj, relaxed) are kept so
// existing users' language continues to work after the level collapse.
// Returns a canonical level key, or null.
const SYNONYMS = {
  strict:   ['strict', 'very strict', 'verystrict', 'very-strict', 'monk', 'monk-level', 'monk level', 'maharaj'],
  moderate: ['moderate', 'mod'],
  flex:     ['flex', 'flexible', 'relaxed', 'relax', 'relaxed.'],
};

export function parseStrictnessInput(text) {
  let t = (text || '').trim().toLowerCase().replace(/[.!?]+$/, '').replace(/\s+/g, ' ');
  if (!t) return null;
  if (/^[1-3]$/.test(t)) return LEVEL_BY_NUMBER[Number(t)];
  for (const key of LEVELS) {
    if (t === key) return key;
    if (SYNONYMS[key]?.includes(t)) return key;
  }
  return null;
}

// Regex fragment (no anchors, no flags) matching any spoken level word.
// Longest / multi-word alternatives first so "very strict" wins over "strict".
export const LEVEL_WORD_PATTERN =
  '(?:very[ -]?strict|monk(?:[ -]level)?|maharaj|strict|moderate|flexible|flex|relaxed|relax)';

// ── Reactive strictness ask ────────────────────────────────────────────────
// Pure decision: append the "specify your diet" nudge this turn?
// We nudge ONLY when the level genuinely changes the answer — signalled by
// the MULTILEVEL marker Claude emits for a level-dependent food/label/
// medicine verdict. Safe-at-all-levels and never-permitted answers carry no
// marker, so they never trigger a nudge. No lifetime cap — every MULTILEVEL
// verdict to an unset user gets the nudge, since it's a low-friction inline
// button rather than a blocking question.
export function shouldAskStrictness({
  strictnessSet,
  multiLevelVerdict,
  isFasting = false,
  isGreeting = false,
}) {
  return (
    !strictnessSet &&
    !!multiLevelVerdict &&
    !isFasting &&
    !isGreeting
  );
}

export function labelFor(key) {
  return LABELS[key] || 'not set';
}
