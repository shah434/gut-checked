// ============================================
// strictness.js — legacy level-word recognition ONLY.
//
// Neither Jain nor BAPS has a strictness-level system anymore (Jain
// migration, then the BAPS strictness-removal migration) — nothing in this
// codebase WRITES a level anywhere. What's left here exists purely so a
// stray habit phrase ("make me strict", "very strict", bare "moderate")
// still gets RECOGNIZED (by classify.js, via LEVEL_WORD_PATTERN/
// parseStrictnessInput) and routed to rebuild-profile-update.js's explainer
// instead of falling through to confused generic routing. LEVELS/ORDINAL/
// LABELS/LEVEL_BY_NUMBER/labelFor/shouldAskStrictness — everything that
// used to WRITE or DISPLAY a level — are gone.
// ============================================

// Bump on any prompt-content rule change (not just level-related). Embedded
// in CORE_IDENTITY so a deploy busts the 1h shared cache instead of serving
// stale rules.
export const RULESET_VERSION = 'jain-v8';

const LEVELS = ['strict', 'moderate', 'flex'];
const LEVEL_BY_NUMBER = { 1: 'strict', 2: 'moderate', 3: 'flex' };

// Old 5-level synonyms (very strict, monk, maharaj, relaxed) are kept so
// existing users' language continues to work after every level collapse.
const SYNONYMS = {
  strict:   ['strict', 'very strict', 'verystrict', 'very-strict', 'monk', 'monk-level', 'monk level', 'maharaj'],
  moderate: ['moderate', 'mod'],
  flex:     ['flex', 'flexible', 'relaxed', 'relax', 'relaxed.'],
};

// Accepts a number 1–3, a canonical key, a label, or a common synonym.
// Returns a canonical level key, or null. The returned key itself is never
// written anywhere anymore — its only use is as a truthy "this WAS a level
// word" signal for classify.js/rebuild-profile-update.js.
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
