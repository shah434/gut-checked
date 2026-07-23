// BAPS strictness-removal migration: onboarding.js's strictness copy has no
// level-picker branch for EITHER community anymore — Jain lost its
// strictness-level concept first, BAPS's own separate 3-tier scale is now
// gone too. getStrictnessButtons/getDietNudgeListPicker/BAPS_BLURBS are
// deleted entirely, not left dormant.
import { describe, it, expect } from 'vitest';
import {
  getStrictnessDetails,
  JAIN_NO_LEVELS_EXPLAINER,
  BAPS_NO_LEVELS_EXPLAINER,
} from '../src/onboarding.js';

describe('getStrictnessDetails', () => {
  it('Jain gets the no-more-levels explainer, not a level breakdown', () => {
    const text = getStrictnessDetails('jain');
    expect(text).toBe(JAIN_NO_LEVELS_EXPLAINER);
    expect(text).not.toMatch(/\bStrict\b.*—.*\bModerate\b.*—.*\bFlexible\b/s);
  });

  it('BAPS gets its own no-more-levels explainer, not a level breakdown', () => {
    const text = getStrictnessDetails('baps');
    expect(text).toBe(BAPS_NO_LEVELS_EXPLAINER);
    expect(text).not.toMatch(/\bStrict\b.*—.*\bModerate\b.*—.*\bFlexible\b/s);
  });

  it('the Jain explainer mentions the actual mechanism (contextual override), not the old Strict/Moderate/Flexible picker', () => {
    expect(JAIN_NO_LEVELS_EXPLAINER).toMatch(/It's fine for me/);
    expect(JAIN_NO_LEVELS_EXPLAINER).not.toMatch(/\bModerate\b/);
    expect(JAIN_NO_LEVELS_EXPLAINER).not.toMatch(/\bFlexible\b/);
  });

  it('the BAPS explainer mentions the actual mechanism (contextual override), not the old Strict/Moderate/Flexible picker', () => {
    expect(BAPS_NO_LEVELS_EXPLAINER).toMatch(/It's fine for me/);
    expect(BAPS_NO_LEVELS_EXPLAINER).not.toMatch(/\bModerate\b/);
    expect(BAPS_NO_LEVELS_EXPLAINER).not.toMatch(/\bFlexible\b/);
  });

  it('returns null for a community with no strictness concept at all (general, nong, halal, etc)', () => {
    expect(getStrictnessDetails('general')).toBeNull();
    expect(getStrictnessDetails(undefined)).toBeNull();
    expect(getStrictnessDetails('nong')).toBeNull();
  });
});
