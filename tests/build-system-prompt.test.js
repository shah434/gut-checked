// ============================================
// build-system-prompt.test.js — regression tests for the three-way community
// rules selection. A confirmed-Vegan (or any non-Jain/BAPS) user's Claude
// call must NEVER receive Jain-strictness framing — found via a P1-39
// staging test where buildSystemPrompt defaulted every non-BAPS user to
// RULES_JAIN, confusing Claude into skipping the INGREDIENTS_JSON
// instruction for a confirmed-Vegan user's label scan.
// ============================================
import { describe, it, expect } from 'vitest';
import { buildSystemPrompt } from '../src/utils.js';

// buildSystemPrompt returns [staticBlock, dynamicBlock]; helpers to read both.
const staticText = (blocks) => blocks[0].text;
const dynamicText = (blocks) => blocks[1].text;

describe('buildSystemPrompt — community rules selection', () => {
  it('a Jain user gets RULES_GENERAL now (Jain migration Phase 3 — no more strictness rule table)', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'jain', overlay_strictness: 'moderate' }, '', null);
    const text = staticText(blocks);
    expect(text).not.toContain('JAIN DIETARY RESTRICTIONS');
    expect(text).toContain('There is no "strictness level" concept for ANY user anymore');
  });

  it('a BAPS user gets RULES_GENERAL now (BAPS strictness removal — no more strictness rule table)', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'swaminarayan' }, '', null);
    const text = staticText(blocks);
    expect(text).not.toContain('BAPS SWAMINARAYAN DIETARY RULES');
    expect(text).toContain('There is no "strictness level" concept for ANY user anymore');
  });

  it('a user with NO community (disclosure mode / confirmed Vegan etc.) gets RULES_GENERAL, not the old Jain/BAPS rule tables', () => {
    const blocks = buildSystemPrompt({ base_diet: 'vegan', confirmed_profiles: ['vegan'] }, '', null);
    const text = staticText(blocks);
    expect(text).toContain('DIETARY FRAMEWORK');
    expect(text).not.toContain('JAIN DIETARY RESTRICTIONS');
    expect(text).not.toContain('BAPS SWAMINARAYAN DIETARY RULES');
    // RULES_GENERAL itself explicitly denies the strictness-level concept.
    expect(text).toContain('There is no "strictness level" concept for ANY user anymore');
  });
});

describe('buildSystemPrompt — dynamic profile line', () => {
  it('does NOT default an unset community to "jain" (the exact bug)', () => {
    const blocks = buildSystemPrompt({ base_diet: 'vegan' }, '', null);
    expect(dynamicText(blocks)).toContain('Community: general');
    expect(dynamicText(blocks)).not.toContain('Community: jain');
  });

  // 2026-07-25: profileLabel now collapses to the most-specific pick only
  // (Vegan implies vegetarian+eggless internally — see profiles.js — but a
  // user who picked "Vegan" doesn't want to see all three named back at
  // them). The underlying restriction matching is unaffected, only display.
  it('shows the real dietary profile label for a confirmed non-Jain user (Vegan collapses to just "Vegan", not its expanded ancestor categories)', () => {
    const blocks = buildSystemPrompt({ confirmed_profiles: ['vegan'], base_diet: 'vegan' }, '', null);
    expect(dynamicText(blocks)).toContain('Dietary profile: Vegan');
    expect(dynamicText(blocks)).not.toContain('Vegetarian, Eggless, Vegan');
  });

  it('a Jain user now shows a real Dietary profile label and "not applicable" strictness (Jain migration Phase 3)', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'jain', overlay_strictness: 'strict' }, '', null);
    expect(dynamicText(blocks)).toContain('Community: jain');
    expect(dynamicText(blocks)).toContain('Dietary profile: Vegetarian, Jain');
    expect(dynamicText(blocks)).toContain('Strictness: not applicable');
  });

  it('a Jain user with backfilled overrides gets a JAIN RESTRICTIONS block reflecting their real settings, not generic Jain knowledge (regression: text Q&A was answering from Claude training data, ignoring ingredient_overrides entirely)', () => {
    const blocks = buildSystemPrompt({
      religious_overlay: 'jain',
      overlay_strictness: 'moderate',
      ingredient_overrides: [
        { tag: 'other_root_veg', action: 'allow' },
        { tag: 'brinjal_figs', action: 'allow' },
        { tag: 'yeast_fermented', action: 'allow' },
        { tag: 'sprouted_pulses', action: 'allow' },
      ],
    }, '', null);
    const text = dynamicText(blocks);
    expect(text).toContain('JAIN RESTRICTIONS FOR THIS USER');
    expect(text).toMatch(/Avoid:.*\bpotato\b/);
    expect(text).toMatch(/Personally allowed.*\bother root veg\b/);
    expect(text).not.toMatch(/Avoid:.*\bother root veg\b/);
  });

  it('a Jain user with NO overrides (fresh pick / strict) shows every jain-restricted tag under Avoid, nothing under allowed', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'jain' }, '', null);
    const text = dynamicText(blocks);
    expect(text).toContain('JAIN RESTRICTIONS FOR THIS USER');
    expect(text).toMatch(/Avoid:.*\bpotato\b/);
    expect(text).not.toContain('Personally allowed');
  });

  it('a non-Jain user never gets a JAIN RESTRICTIONS block', () => {
    const blocks = buildSystemPrompt({ base_diet: 'vegan', confirmed_profiles: ['vegan'] }, '', null);
    expect(dynamicText(blocks)).not.toContain('JAIN RESTRICTIONS');
  });

  it('a BAPS user now shows a real Dietary profile label and "not applicable" strictness (BAPS strictness removal)', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'swaminarayan' }, '', null);
    expect(dynamicText(blocks)).toContain('Community: baps');
    expect(dynamicText(blocks)).toContain('Dietary profile: Vegetarian, BAPS Swaminarayan');
    expect(dynamicText(blocks)).toContain('Strictness: not applicable');
  });

  it('a BAPS user with a backfilled onion override gets a BAPS RESTRICTIONS block reflecting their real settings', () => {
    const blocks = buildSystemPrompt({
      religious_overlay: 'swaminarayan',
      ingredient_overrides: [{ tag: 'onion', action: 'allow' }],
    }, '', null);
    const text = dynamicText(blocks);
    expect(text).toContain('BAPS RESTRICTIONS FOR THIS USER');
    expect(text).toMatch(/Avoid:.*\bgarlic\b/);
    expect(text).toMatch(/Personally allowed.*\bonion\b/);
    expect(text).not.toMatch(/Avoid:.*\bonion\b/);
  });

  it('a BAPS user with NO overrides shows both onion and garlic under Avoid, nothing under allowed', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'swaminarayan' }, '', null);
    const text = dynamicText(blocks);
    expect(text).toContain('BAPS RESTRICTIONS FOR THIS USER');
    expect(text).toMatch(/Avoid:.*\bonion\b/);
    expect(text).toMatch(/Avoid:.*\bgarlic\b/);
    expect(text).not.toContain('Personally allowed');
  });

  it('a non-BAPS user never gets a BAPS RESTRICTIONS block', () => {
    const blocks = buildSystemPrompt({ base_diet: 'vegan', confirmed_profiles: ['vegan'] }, '', null);
    expect(dynamicText(blocks)).not.toContain('BAPS RESTRICTIONS');
  });
});

describe('buildSystemPrompt — MULTILEVEL reminder no longer exists (Jain migration Phase 3)', () => {
  it('a Jain user never gets the MULTILEVEL reminder, even with strictness unset', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'jain', overlay_strictness: null }, '', null);
    expect(dynamicText(blocks)).not.toContain('MULTILEVEL');
  });

  it('a non-Jain user (no strictness concept at all) NEVER gets the MULTILEVEL reminder, even with no profile', () => {
    const blocks = buildSystemPrompt({}, '', null);
    expect(dynamicText(blocks)).not.toContain('MULTILEVEL');
    expect(dynamicText(blocks)).toContain('Strictness: not applicable');
  });

  it('a BAPS user never gets the MULTILEVEL reminder', () => {
    const blocks = buildSystemPrompt({ religious_overlay: 'swaminarayan', overlay_strictness: null }, '', null);
    expect(dynamicText(blocks)).not.toContain('MULTILEVEL');
  });
});
