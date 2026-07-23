// ============================================
// prompt-integrity.test.js — guard rails on prompts.js
// Run: npm test
// ============================================
// No network, no Claude calls. These tests assert that the dietary rules,
// safety overrides, and structural markers in prompts.js haven't been
// accidentally edited or deleted. They catch the most common failure mode:
// someone refactors a prompt block and silently removes a critical rule.
// ============================================

import { describe, it, expect } from 'vitest';
import {
  CORE_IDENTITY,
  USE_CASE_FASTING,
  USE_CASE_CALENDAR,
  USE_CASE_LABEL_SCAN,
} from '../src/prompts.js';

// ── CORE_IDENTITY ───────────────────────────────────────────────────────────
describe('CORE_IDENTITY — always-banned food override', () => {
  it('contains the always-banned (never-permitted) override step', () => {
    expect(CORE_IDENTITY).toMatch(/never permitted at any level/i);
  });

  it('lists the foods banned at every level (meat, fish, gelatin)', () => {
    // Under the 5-level model only these are banned at ALL levels.
    // Egg/honey/alcohol are now level-dependent and must NOT be in this set.
    for (const food of ['meat', 'fish', 'gelatin']) {
      expect(CORE_IDENTITY.toLowerCase()).toContain(food);
    }
  });

  it('instructs Claude to name only the banned food, not other ingredients', () => {
    expect(CORE_IDENTITY).toMatch(/naming only that food/i);
  });

});


// RULES_BAPS (level-conditional dietary prose) was deleted with the BAPS
// strictness-removal migration — BAPS's onion/garlic verdict is now
// code-computed (CATEGORIES.baps, watchlist.js) like every other overlay,
// same as Jain. Its Ekadashi/farari-food facts weren't lost — they already
// lived independently in USE_CASE_FASTING's own BAPS FASTING block, which
// the "USE_CASE_FASTING — Jain/BAPS separation" describe block below
// exercises. This describe block asserts that content directly, so a future
// edit can't silently drop it either.
describe('USE_CASE_FASTING — BAPS Ekadashi/farari facts', () => {
  it('contains the BAPS FASTING section', () => {
    expect(USE_CASE_FASTING).toContain('BAPS FASTING');
  });

  it('lists sabudana as permitted on Ekadashi farari', () => {
    expect(USE_CASE_FASTING.toLowerCase()).toContain('sabudana');
  });

  it('notes rennet-free cheese is acceptable on Ekadashi', () => {
    expect(USE_CASE_FASTING).toContain('Rennet-free cheese acceptable on Ekadashi');
  });
});

// ── USE_CASE_FASTING ─────────────────────────────────────────────────────────
describe('USE_CASE_FASTING — code-driven menu note', () => {
  // Common fasts are code-driven — Claude should be told it never sees them.
  it('tells Claude common fasts are code-handled', () => {
    expect(USE_CASE_FASTING).toContain('code-handled before you are called');
  });

  it('still contains Ekasan rules in FAST TYPE RULES', () => {
    expect(USE_CASE_FASTING).toContain('Ekasan:');
  });

  it('still contains Ayambil rules in FAST TYPE RULES', () => {
    expect(USE_CASE_FASTING).toContain('Ayambil:');
  });

  it('still contains Navkarsi rules in FAST TYPE RULES', () => {
    expect(USE_CASE_FASTING).toContain('Navkarsi:');
  });

  it('contains complex fasts sub-menu', () => {
    expect(USE_CASE_FASTING).toContain('Time-based eating windows (Porsi');
  });
});

describe('USE_CASE_FASTING — Jain/BAPS separation', () => {
  it('warns never to use Ekadashi for Jain users', () => {
    expect(USE_CASE_FASTING).toContain('Never use the word Ekadashi for Jain users');
  });

  it('warns Ekadashi is BAPS only', () => {
    expect(USE_CASE_FASTING).toContain('Ekadashi is a BAPS observance');
  });
});

// ── USE_CASE_CALENDAR ────────────────────────────────────────────────────────
describe('USE_CASE_CALENDAR — tithi guard', () => {
  it('contains TODAY_IS_TITHI: true marker', () => {
    expect(USE_CASE_CALENDAR).toContain('TODAY_IS_TITHI: true');
  });

  it('contains TODAY_IS_TITHI: false marker', () => {
    expect(USE_CASE_CALENDAR).toContain('TODAY_IS_TITHI: false');
  });

  it('instructs Claude NEVER to mention tithi unless calendar confirms it', () => {
    expect(USE_CASE_CALENDAR).toContain('NEVER mention today\'s tithi');
  });

  it('forbids estimating tithi from training data', () => {
    expect(USE_CASE_CALENDAR).toContain('Inferring tithi from training data');
  });

  it('instructs Claude to copy sunset time verbatim', () => {
    expect(USE_CASE_CALENDAR).toContain('time string verbatim');
  });
});

// ── USE_CASE_LABEL_SCAN ──────────────────────────────────────────────────────
describe('USE_CASE_LABEL_SCAN — always-flag ingredients', () => {
  it('flags gelatin', () => {
    expect(USE_CASE_LABEL_SCAN.toLowerCase()).toContain('gelatin');
  });

  it('flags carmine / E120', () => {
    expect(USE_CASE_LABEL_SCAN.toLowerCase()).toContain('carmine');
    expect(USE_CASE_LABEL_SCAN).toContain('E120');
  });

  it('flags honey', () => {
    expect(USE_CASE_LABEL_SCAN.toLowerCase()).toContain('honey');
  });

  it('flags natural flavors as uncertain', () => {
    expect(USE_CASE_LABEL_SCAN.toLowerCase()).toContain('natural flavors');
  });

  it('flags Vitamin D3 as uncertain', () => {
    expect(USE_CASE_LABEL_SCAN).toContain('Vitamin D3');
  });
});
