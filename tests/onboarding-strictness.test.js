// Jain migration Phase 3 fast-follow: onboarding.js's strictness copy no
// longer has a Jain branch (Jain has no strictness-level concept anymore).
// BAPS keeps its own separate 3-tier scale, untouched.
import { describe, it, expect } from 'vitest';
import {
  getStrictnessDetails,
  getStrictnessButtons,
  getDietNudgeListPicker,
  JAIN_NO_LEVELS_EXPLAINER,
} from '../src/onboarding.js';

describe('getStrictnessDetails', () => {
  it('BAPS still gets its own 3-level breakdown', () => {
    const text = getStrictnessDetails('baps');
    expect(text).toContain('BAPS');
    expect(text).toMatch(/Strict/);
    expect(text).toMatch(/Moderate/);
    expect(text).toMatch(/Flexible/);
  });

  it('Jain gets the no-more-levels explainer, not a level breakdown', () => {
    const text = getStrictnessDetails('jain');
    expect(text).toBe(JAIN_NO_LEVELS_EXPLAINER);
    expect(text).not.toMatch(/\bStrict\b.*—.*\bModerate\b.*—.*\bFlexible\b/s);
  });

  it('the Jain explainer mentions the actual mechanism (contextual override), not the old Strict/Moderate/Flexible picker', () => {
    expect(JAIN_NO_LEVELS_EXPLAINER).toMatch(/It's fine for me/);
    expect(JAIN_NO_LEVELS_EXPLAINER).not.toMatch(/\bModerate\b/);
    expect(JAIN_NO_LEVELS_EXPLAINER).not.toMatch(/\bFlexible\b/);
  });

  it('returns null for a community with no strictness concept at all (general, nong, halal, etc)', () => {
    expect(getStrictnessDetails('general')).toBeNull();
    expect(getStrictnessDetails(undefined)).toBeNull();
    expect(getStrictnessDetails('nong')).toBeNull();
  });
});

describe('getStrictnessButtons / getDietNudgeListPicker — BAPS-only now', () => {
  it('getStrictnessButtons still renders BAPS-flavored copy', () => {
    const { body, buttons } = getStrictnessButtons('baps');
    expect(body).toMatch(/onion\/garlic in any form/);
    expect(buttons).toHaveLength(3);
  });

  it('getDietNudgeListPicker still renders BAPS-flavored row descriptions', () => {
    const { rows } = getDietNudgeListPicker('baps');
    expect(rows.map((r) => r.description)).toEqual([
      'no onion/garlic in any form',
      'core rules, flexible on edge cases',
      'basic vegetarian rules',
    ]);
  });
});
