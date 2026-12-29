// ============================================
// unit.test.js — Pure function tests for Gut Checked
// Covers: classify (classify.js), stripTags (utils.js),
//         detectFastTerm (fasting-match.js),
//         readPending/serializePending (pending.js),
//         cityJourneyClaims (rebuild-city-journey.js)
// Run: npm test
// ============================================

import { describe, it, expect } from 'vitest';
import { stripTags, stripLoneSurrogates, buildHistoryUpdate } from '../src/utils.js';
import { classify } from '../src/classify.js';
import { detectFastTerm } from '../src/fasting-match.js';

describe('stripLoneSurrogates — no unpaired surrogates reach the Claude body', () => {
  it('keeps well-formed emoji intact', () => {
    const s = 'Today is Pancham 🙏🏾 — check 📸';
    expect(stripLoneSurrogates(s)).toBe(s);
    expect(stripLoneSurrogates(s).isWellFormed?.() ?? true).toBe(true);
  });

  it('removes a lone high surrogate left by a slice through an emoji', () => {
    const cut = ('x'.repeat(499) + '🙏🏾').slice(0, 500); // ends in a lone high surrogate
    expect(cut.isWellFormed?.() ?? false).toBe(false);
    const fixed = stripLoneSurrogates(cut);
    expect(fixed.isWellFormed?.() ?? true).toBe(true);
    expect(fixed).toBe('x'.repeat(499));
  });

  it('handles empty / null', () => {
    expect(stripLoneSurrogates('')).toBe('');
    expect(stripLoneSurrogates(null)).toBe('');
  });

  it('buildHistoryUpdate never stores a lone surrogate even when cutting an emoji at 500', () => {
    const answer = 'a'.repeat(499) + '🙏🏾 more text after the cut';
    const upd = buildHistoryUpdate({}, 'q', answer);
    expect(upd.history_1_a.isWellFormed?.() ?? true).toBe(true);
    expect(JSON.stringify(upd).includes('\\ud')).toBe(false); // no escaped lone surrogate
  });
});

// ============================================
// profile_update journey (classify)
// ============================================

describe('profile_update journey', () => {

  // Level words no longer produce a strictness_level — strictness.js is gone
  // (2026-07-28) and nothing stores a level. They are kept ONLY so a habit
  // phrase from the old product doesn't dead-end into a generic Claude
  // answer, and they now open the customize picker, which is what "make me
  // stricter" actually means today.
  it('old level words open the customize picker instead of setting a level', () => {
    // NB: classify's 2nd arg is hasImage (a boolean). Passing {} makes every
    // message look like a photo and routes it straight to the label scan.
    for (const t of ['make me strict', 'set me to moderate', "I'm flexible", 'make me very strict', 'moderate', 'relaxed', 'set me to flex']) {
      const c = classify(t);
      expect(c.journey, t).toBe('profile_update');
      expect(c.params.ask_level, t).toBe(true);
      expect(c.params.strictness_level, t).toBeUndefined();
    }
  });

  // Live bug, 2026-08-22: "Clear my diet" had no route at all and fell
  // through to the food journey, which asked for a label photo. "clear"
  // opens the SAME diet picker "change my diet" already does — it does not
  // clear anything by itself, matching how "reset" already sits unarmed in
  // this same word list.
  it('"clear my diet" opens the diet picker, same as "change my diet"', () => {
    const c = classify('clear my diet');
    expect(c.journey).toBe('profile_update');
    expect(c.params.ask_level).toBe(true);
  });




  it('"I\'m BAPS" → profile_update, community: baps', () => {
    const r = classify("I'm BAPS");
    expect(r.journey).toBe('profile_update');
    expect(r.params.community).toBe('baps');
  });

  it('"I\'m Jain" → profile_update, community: jain', () => {
    const r = classify("I'm Jain");
    expect(r.journey).toBe('profile_update');
    expect(r.params.community).toBe('jain');
  });

  it('"switch me to BAPS" → profile_update', () => {
    const r = classify('switch me to BAPS');
    expect(r.journey).toBe('profile_update');
    expect(r.params.community).toBe('baps');
  });

  it('"I\'m Jain, can I eat paneer?" stays food (not profile_update)', () => {
    const r = classify("I'm Jain, can I eat paneer?");
    expect(r.journey).not.toBe('profile_update');
  });

  // Level-less location-change requests must reach city_update (which arms the
  // city pending + asks), not fall to Claude — otherwise the city never saves.
  it.each(['change my location', 'change my city', 'update my location', 'set my city'])(
    '"%s" → city_update with no city_raw (asks for the city)',
    (t) => {
      const r = classify(t);
      expect(r.journey).toBe('city_update');
      expect(r.params.city_raw).toBeUndefined();
    }
  );

  it('"change my city to Hilliard" still extracts the city inline', () => {
    const r = classify('change my city to Hilliard');
    expect(r.journey).toBe('city_update');
    expect(r.params.city_raw).toBe('Hilliard');
  });
});

// ============================================
// stripTags
// ============================================

describe('stripTags', () => {

  it('returns text unchanged when no tags present', () => {
    const text = '✅ SAFE — tofu is fine at all levels 🙏';
    expect(stripTags(text)).toBe(text);
  });

  it('trims leading/trailing whitespace', () => {
    expect(stripTags('  Some response  ')).toBe('Some response');
  });

  it('handles empty string', () => {
    expect(stripTags('')).toBe('');
  });
});

// ============================================
// stripLevelMenu and stripLeadingFalseVerdict were DELETED on 2026-07-27
// along with the rest of the legacy strictness machinery. Both only ever
// repaired prose that talked about strict/moderate/flexible levels, and the
// prompt now forbids Claude from producing any such prose — see the note
// left in utils.js. Their tests go with them rather than pinning helpers
// nothing calls.
//
// The verdict guards they sat next to in rebuild-food.js are NOT strictness
// machinery and survive: a ✅ SAFE header above a ✗ ingredient line is still
// upgraded to ✋ NOT SAFE, and that upgrade now applies to EVERY user — it
// used to be gated on strictness being unset, which silently left legacy
// users unguarded.
// ============================================


// ============================================
// detectFastTerm
// ============================================

describe('detectFastTerm', () => {

  // --- Exact matches ---
  it('"ayambil" → matched, category ayambil', () => {
    const r = detectFastTerm('ayambil');
    expect(r.matched).toBe(true);
    expect(r.category).toBe('ayambil');
  });

  it('"pachkhan" → matched, category pachkhan_general', () => {
    const r = detectFastTerm('pachkhan');
    expect(r.matched).toBe(true);
    expect(r.category).toBe('pachkhan_general');
  });

  it('"porsi" → matched, category porsi', () => {
    const r = detectFastTerm('porsi');
    expect(r.matched).toBe(true);
    expect(r.category).toBe('porsi');
  });

  it('"upvas" → matched, category upvas', () => {
    const r = detectFastTerm('upvas');
    expect(r.matched).toBe(true);
    expect(r.category).toBe('upvas');
  });

  it('"atthai" → matched, category atthai', () => {
    const r = detectFastTerm('atthai');
    expect(r.matched).toBe(true);
    expect(r.category).toBe('atthai');
  });

  // --- Spelling variants (exact in FAST_TERMS) ---
  it('"ayambhil" → matched, category ayambil', () => {
    const r = detectFastTerm('ayambhil');
    expect(r.matched).toBe(true);
    expect(r.category).toBe('ayambil');
  });

  it('"porsee" → matched, category porsi', () => {
    const r = detectFastTerm('porsee');
    expect(r.matched).toBe(true);
    expect(r.category).toBe('porsi');
  });

  it('"porasi" → matched, category porsi', () => {
    const r = detectFastTerm('porasi');
    expect(r.matched).toBe(true);
    expect(r.category).toBe('porsi');
  });

  it('"navakarsi" → matched, category navkarsi', () => {
    const r = detectFastTerm('navakarsi');
    expect(r.matched).toBe(true);
    expect(r.category).toBe('navkarsi');
  });

  it('"pacchakhan" → matched, category pachkhan_general', () => {
    const r = detectFastTerm('pacchakhan');
    expect(r.matched).toBe(true);
    expect(r.category).toBe('pachkhan_general');
  });

  // --- Gujarati script ---
  it('Gujarati "પચ્ચક્ખાણ" → matched, category pachkhan_general', () => {
    const r = detectFastTerm('પચ્ચક્ખાણ');
    expect(r.matched).toBe(true);
    expect(r.category).toBe('pachkhan_general');
  });

  it('Gujarati "પચખાણ" → matched, category pachkhan_general', () => {
    const r = detectFastTerm('પચખાણ');
    expect(r.matched).toBe(true);
    expect(r.category).toBe('pachkhan_general');
  });

  // --- Term embedded in a sentence ---
  it('fast term in a sentence is found', () => {
    const r = detectFastTerm('I am doing ayambhil today, what can I eat?');
    expect(r.matched).toBe(true);
    expect(r.category).toBe('ayambil');
  });

  // --- No match ---
  it('"tofu" → no match', () => {
    expect(detectFastTerm('tofu').matched).toBe(false);
  });

  it('"is this safe" → no match', () => {
    expect(detectFastTerm('is this safe').matched).toBe(false);
  });

  it('null → no match, no crash', () => {
    const r = detectFastTerm(null);
    expect(r.matched).toBe(false);
  });

  it('empty string → no match', () => {
    expect(detectFastTerm('').matched).toBe(false);
  });

  // --- Short tokens skipped (< 4 chars) ---
  it('very short tokens do not false-positive', () => {
    expect(detectFastTerm('eat').matched).toBe(false);
  });
});
