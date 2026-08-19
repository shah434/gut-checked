// ============================================
// vocabulary-integrity.test.js — the structural guards behind the recurring
// "hand-made free-text word list silently misses a phrase / matches the WRONG
// one" bug class (2026-08-19 audits: category aliases, diet words, advisory
// words). The audits found the MISSES one list at a time; these tests lock
// the STRUCTURE so the wrong-match class ("non veg" matching the bare "veg")
// and data-entry corruption cannot re-enter silently.
//
// Covers the three user-facing free-text vocabularies:
//   - DIET_WORD_TO_PICK_KEY    (diet-allergy-parser.js) — typed diets
//   - CATEGORY_ALIASES          (watchlist.js) — typed "gluten"/"dairy"
//   - ALLERGEN_WORD_TO_ADVISORY (watchlist.js) — "may contain ..." line splits
// ============================================
import { describe, it, expect } from 'vitest';
import { DIET_PICK_MAP } from '../src/onboarding.js';
import { CATEGORIES, CATEGORY_ALIASES, ALLERGEN_WORD_TO_ADVISORY } from '../src/watchlist.js';
import { __test as dietParserTest } from '../src/diet-allergy-parser.js';

const { DIET_WORD_TO_PICK_KEY } = dietParserTest;

// The whole-word matcher every one of these vocabularies is consumed with
// (\b...\b) — one definition here so the integrity checks can't drift from
// the real matchers.
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wholeWord = (key) => new RegExp(`\\b${escRe(key)}\\b`, 'i');

// CATEGORY_ALIASES is category-id -> alias[], but the free-text words users
// type are the ALIASES — flatten to alias -> category-id so every integrity
// rule below checks the same thing for all three vocabularies.
const CATEGORY_ALIAS_TO_CATEGORY = Object.fromEntries(
  Object.entries(CATEGORY_ALIASES).flatMap(([catId, aliases]) => aliases.map((a) => [a, catId])),
);

const VOCABS = [
  {
    name: 'DIET_WORD_TO_PICK_KEY',
    map: DIET_WORD_TO_PICK_KEY,
    validTarget: (v) => typeof v === 'string' && v in DIET_PICK_MAP,
  },
  {
    name: 'CATEGORY_ALIASES (flattened aliases)',
    map: CATEGORY_ALIAS_TO_CATEGORY,
    validTarget: (v) => typeof v === 'string' && v in CATEGORIES,
  },
  {
    name: 'ALLERGEN_WORD_TO_ADVISORY',
    map: ALLERGEN_WORD_TO_ADVISORY,
    validTarget: (v) => typeof v === 'string' && v.startsWith('may contain'),
  },
];

describe('every user-facing free-text vocabulary', () => {
  for (const { name, map, validTarget } of VOCABS) {
    describe(name, () => {
      const keys = Object.keys(map);

      it('keys are trimmed, non-empty, lowercase, single-spaced and unique', () => {
        for (const k of keys) {
          expect(k, `key ${JSON.stringify(k)}`).toBe(k.trim());
          expect(k, `key ${JSON.stringify(k)}`).not.toBe('');
          expect(k, `key ${JSON.stringify(k)}`).toBe(k.toLowerCase());
          expect(k, `key ${JSON.stringify(k)}`).not.toMatch(/\s{2}/);
        }
        const seen = new Set();
        for (const k of keys) {
          expect(seen.has(k), `duplicate key ${JSON.stringify(k)}`).toBe(false);
          seen.add(k);
        }
      });

      it('every key maps to a valid target', () => {
        for (const [k, target] of Object.entries(map)) {
          expect(validTarget(target), `${JSON.stringify(k)} -> ${JSON.stringify(target)}`).toBe(true);
        }
      });

      // The "non veg" / "tree nuts" guard: when one key is a whole word
      // inside a LONGER key that maps to a DIFFERENT meaning, the longer key
      // must be strictly longer so longest-first matching claims it first.
      // If the shorter key were ever longer, the matcher would hit it first
      // and the longer meaning could never win — a silent wrong match.
      it('a shorter key that is a whole word inside a differently-meaning longer key is always shorter', () => {
        for (const a of keys) {
          for (const b of keys) {
            if (a === b) continue;
            if (map[a] !== map[b] && wholeWord(a).test(b)) {
              expect(a.length, `${JSON.stringify(a)} is a whole word in ${JSON.stringify(b)} but maps differently`)
                .toBeLessThan(b.length);
            }
          }
        }
      });

      it('no key matches a common unrelated word (whole-word safety)', () => {
        // Words that CONTAIN a key as a substring WITHOUT a word boundary
        // must never match: "vegetable" contains "veg", "veganuary" contains
        // "vegan", "vegetative" contains "veg". (The -ism forms are keys now,
        // so they legitimately match and are not in this corpus.)
        const unrelated = ['vegetable oil', 'veganuary', 'vegetative', 'eggplant', 'navigation'];
        for (const k of keys) {
          for (const w of unrelated) {
            expect(wholeWord(k).test(w), `${JSON.stringify(k)} matched "${w}"`).toBe(false);
          }
        }
      });
    });
  }
});
