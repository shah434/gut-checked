// profile-view.test.js — P1-51 "my profile" command, pure-logic tests.
import { describe, it, expect } from 'vitest';
import { getProfileViewText } from '../src/profile-view.js';

describe('getProfileViewText — disclosure mode (no profile at all)', () => {
  it('tells the user they have not set a diet yet', () => {
    const text = getProfileViewText({});
    expect(text).toMatch(/haven't set a diet yet/i);
  });
});

describe('getProfileViewText — header', () => {
  it('shows base_diet as Diet', () => {
    const text = getProfileViewText({ base_diet: 'vegan', confirmed_profiles: ['vegan'] });
    expect(text).toContain('Diet: Vegan');
  });

  it('shows religious_overlay as Tradition, separate from Diet', () => {
    const text = getProfileViewText({ base_diet: 'vegetarian', religious_overlay: 'jain' });
    expect(text).toContain('Diet: Vegetarian');
    expect(text).toContain('Tradition: Jain');
  });

  it('never shows a strictness level for Jain (Jain migration Phase 3 — no more levels)', () => {
    const text = getProfileViewText({ base_diet: 'vegetarian', religious_overlay: 'jain', overlay_strictness: 'moderate' });
    expect(text).not.toMatch(/\bStrict\b/);
    expect(text).not.toMatch(/\bModerate\b/);
    expect(text).not.toMatch(/\bFlexible\b/);
  });
});

describe('getProfileViewText — personal rules (template vs. personal, always separate)', () => {
  it('shows no personal customizations yet when there are none', () => {
    const text = getProfileViewText({ base_diet: 'vegetarian', religious_overlay: 'jain' });
    expect(text).toMatch(/No personal customizations yet/i);
  });

  it('lists an ingredient_overrides allow entry as a personal rule with provenance and date', () => {
    const user = {
      base_diet: 'vegetarian', religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'potato', action: 'allow', source: 'variance_ask', confirmed_at: '2026-07-22T10:00:00Z' }],
    };
    const text = getProfileViewText(user);
    expect(text).toContain('potato — allowed for you');
    expect(text).toMatch(/It's fine for me/);
    expect(text).toMatch(/Jul 22/);
  });

  it('lists a self_serve-sourced override with the self-serve provenance label', () => {
    const user = {
      base_diet: 'vegetarian', religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'other_root_veg', action: 'allow', source: 'self_serve', confirmed_at: '2026-07-22T10:00:00Z' }],
    };
    const text = getProfileViewText(user);
    expect(text).toContain('other root veg — allowed for you');
    expect(text).toMatch(/you customized it/);
  });

  it('lists a restricted_ingredients entry as flagged, with provenance', () => {
    const user = {
      base_diet: 'vegetarian',
      confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [{ tag: 'peanut', source: 'category_ask', confirmed_at: '2026-07-20T10:00:00Z' }],
    };
    const text = getProfileViewText(user);
    expect(text).toContain('peanut — flagged');
    expect(text).toMatch(/you confirmed on a scan/);
    expect(text).toMatch(/Jul 20/);
  });

  it('does not list a "block" override as a personal rule (only allow overrides show here)', () => {
    const user = {
      base_diet: 'vegetarian', religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'potato', action: 'block' }],
    };
    const text = getProfileViewText(user);
    expect(text).not.toContain('potato — allowed for you');
  });

  it('handles a missing confirmed_at gracefully — no date shown, no crash', () => {
    const user = {
      base_diet: 'vegetarian', religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'potato', action: 'allow', source: 'variance_ask' }],
    };
    expect(() => getProfileViewText(user)).not.toThrow();
    expect(getProfileViewText(user)).toContain('potato — allowed for you');
  });

  it('handles an unrecognized source without crashing — falls back to a generic phrase', () => {
    const user = {
      base_diet: 'vegetarian', religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'potato', action: 'allow', source: 'something_new' }],
    };
    expect(getProfileViewText(user)).toContain('you told me');
  });
});

describe('getProfileViewText — always ends with an edit pointer', () => {
  it('mentions how to change the profile', () => {
    const text = getProfileViewText({ base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'] });
    expect(text).toMatch(/change my diet/i);
  });
});
