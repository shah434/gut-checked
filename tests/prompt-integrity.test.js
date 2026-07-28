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
// Rewritten alongside the CORE_IDENTITY audit that found the block still
// taught the pre-migration strict/moderate/flexible framework independent
// of RULES_JAIN/RULES_BAPS (both already deleted) — CORE_IDENTITY is the
// FIRST, most-weighted block, sent to every user regardless of overlay, so
// it silently outlived both the Jain and BAPS strictness-removal
// migrations. Live-caught: a non-Jain user got an unprompted "want me to
// start checking labels for Jain?" suggestion on an unrelated dairy scan,
// traced to the old "assistant for the Jain community" framing; a stray
// "change my strictness" message got Claude's own stale scripted reply
// ("send Strict/Moderate/Flexible") because PROFILE UPDATES still assumed
// levels existed. Meat/fish/gelatin/alcohol being non-negotiable regardless
// of profile is a real, still-needed safety instruction — it's restored
// here level-agnostic instead of as the old multi-level Step 1.
describe('CORE_IDENTITY — never-negotiable foods (level-agnostic)', () => {
  it('contains the never-permitted override for hard-banned foods', () => {
    expect(CORE_IDENTITY).toMatch(/never permitted at any level/i);
  });

  it('lists the always-banned foods (meat, fish, gelatin)', () => {
    for (const food of ['meat', 'fish', 'gelatin']) {
      expect(CORE_IDENTITY.toLowerCase()).toContain(food);
    }
  });

  it('instructs Claude to name only the banned food, not other ingredients', () => {
    expect(CORE_IDENTITY).toMatch(/naming only that food/i);
  });

  it('never frames the bot as Jain-specific — general-audience identity', () => {
    expect(CORE_IDENTITY).not.toMatch(/assistant for the Jain community/i);
  });

  it('has no leftover strict/moderate/flexible level-reasoning instructions', () => {
    // The bare word MULTILEVEL survives as a defensive "never emit it"
    // instruction — what must be gone is the actual marker SYNTAX Claude
    // used to be told to output, and the old multi-level reasoning steps.
    expect(CORE_IDENTITY).not.toMatch(/MULTILEVEL:true/);
    expect(CORE_IDENTITY).not.toMatch(/STRICTNESS TRAP/);
    expect(CORE_IDENTITY).not.toMatch(/Step 1 —/);
  });

  it('does not suggest an unrelated tradition (e.g. Jain) unprompted', () => {
    expect(CORE_IDENTITY).toMatch(/not suggest, imply, or ask about a tradition/i);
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
  // Common fasts are code-driven for RULES requests only.
  it('tells Claude common fasts are code-handled', () => {
    expect(USE_CASE_FASTING).toContain('code-handled when the user asks for their RULES');
  });

  // The old wording said Claude "will never see those", which was false:
  // worker.js falls through to Claude whenever food_text is present
  // ("can I have dal during ekasan?"), so Claude DOES get common fasts on the
  // verdict path and needs their rules. Pin the correction.
  it('tells Claude it still gets per-food verdict questions during common fasts', () => {
    expect(USE_CASE_FASTING).toContain('You WILL still be asked per-food verdict');
    expect(USE_CASE_FASTING).not.toContain('you will never see those');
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

  // The prose sub-menu decision tree was deleted 2026-07-28. Code owns every
  // fasting menu the user actually sees (FAST_MENU_LIST / UPVAS_MENU_BUTTONS
  // in fasting-rules.js); a second Claude-authored copy could only drift from
  // it. A vague fasting message now gets a one-line "name your fast" ask.
  it('does NOT carry a prose sub-menu (code owns the menus)', () => {
    expect(USE_CASE_FASTING).not.toContain('Time-based eating windows (Porsi');
    expect(USE_CASE_FASTING).not.toContain('USER REPLIES TO SUB-MENU');
  });

  it('asks the user to name their fast when the message is vague', () => {
    expect(USE_CASE_FASTING).toContain("observing? Tell me the name");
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
