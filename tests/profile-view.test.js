// profile-view.test.js — P1-51 "my profile" command, pure-logic tests.
import { describe, it, expect } from 'vitest';
import {
  getProfileViewText, removableRuleTags, buildRemovableRulesPicker, PROFILE_EDIT_BUTTONS,
  allergyRuleTags, buildAllergyRemovePicker,
} from '../src/profile-view.js';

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
  it('omits the "Your own rules" section entirely when there are none', () => {
    const text = getProfileViewText({ base_diet: 'vegetarian', religious_overlay: 'jain' });
    expect(text).not.toContain('Your own rules');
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
      restricted_ingredients: [{ tag: 'onion', source: 'category_ask', confirmed_at: '2026-07-20T10:00:00Z' }],
    };
    const text = getProfileViewText(user);
    expect(text).toContain('onion — flagged');
    expect(text).toMatch(/you confirmed on a scan/);
    expect(text).toMatch(/Jul 20/);
  });

  it('lists an allergy-tier restricted_ingredients entry under Allergies, not the generic rules list', () => {
    const user = {
      base_diet: 'vegetarian',
      confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [{ tag: 'peanut', source: 'category_ask', confirmed_at: '2026-07-20T10:00:00Z' }],
    };
    const text = getProfileViewText(user);
    expect(text).toContain('Allergy / Ingredient:\n• peanut allergy');
    expect(text).not.toContain('peanut — flagged');
  });

  // Live bug: "my allergies" kept listing peanut/sesame as flagged even
  // after unflagging them — unflagging only adds an 'allow' override to
  // ingredient_overrides, it never removes the restricted_ingredients
  // entry, so the Allergies section (which read restricted_ingredients
  // directly) still showed them as active.
  it('an allergy-tier restricted_ingredients entry overridden to allow no longer shows under Allergies', () => {
    const user = {
      base_diet: 'vegan', confirmed_profiles: ['vegan'],
      restricted_ingredients: [
        { tag: 'peanut', source: 'conversational_edit', confirmed_at: '2026-07-26T10:00:00Z' },
        { tag: 'sesame', source: 'conversational_edit', confirmed_at: '2026-07-26T10:00:00Z' },
      ],
      ingredient_overrides: [
        { tag: 'peanut', action: 'allow', source: 'conversational_edit', confirmed_at: '2026-07-26T10:00:00Z' },
        { tag: 'sesame', action: 'allow', source: 'conversational_edit', confirmed_at: '2026-07-26T10:00:00Z' },
      ],
    };
    const text = getProfileViewText(user);
    expect(text).not.toContain('Allergy / Ingredient:\n• peanut allergy');
    expect(text).not.toContain('peanut allergy');
    expect(text).not.toContain('sesame allergy');
    expect(text).toContain('Allergy / Ingredient: none set');
    // Still shown under "Your own rules" as the explicit personal allow.
    expect(text).toContain('peanut — allowed for you');
    expect(text).toContain('sesame — allowed for you');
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

// ── Quick-edit surface (P1-52 path 2) ──────────────────────────────────────
describe('removableRuleTags — same permission set as canUnflag, currently-flagged only', () => {
  it('offers a Jain user their own variance points', () => {
    const tags = removableRuleTags({ religious_overlay: 'jain' });
    expect(tags).toEqual(expect.arrayContaining(['potato', 'other_root_veg', 'honey']));
  });

  it('offers a BAPS user onion/garlic (their variance points), not Jain-only ones', () => {
    const tags = removableRuleTags({ religious_overlay: 'swaminarayan' });
    expect(tags).toEqual(expect.arrayContaining(['onion', 'garlic']));
    expect(tags).not.toContain('potato');
  });

  it('offers a personally-added restriction regardless of overlay', () => {
    const tags = removableRuleTags({ restricted_ingredients: [{ tag: 'peanut' }] });
    expect(tags).toEqual(['peanut']);
  });

  it('EXCLUDES a tag already overridden to allow — it is not a rule anymore', () => {
    const tags = removableRuleTags({
      religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'potato', action: 'allow' }],
    });
    expect(tags).not.toContain('potato');
    expect(tags).toContain('other_root_veg');
  });

  it('never offers a core non-negotiable tag (onion for a JAIN user, gelatin for anyone)', () => {
    const jain = removableRuleTags({ religious_overlay: 'jain' });
    expect(jain).not.toContain('onion');
    expect(jain).not.toContain('gelatin');
    const vegan = removableRuleTags({ confirmed_profiles: ['vegan'], base_diet: 'vegan' });
    expect(vegan).not.toContain('gelatin');
  });

  it('returns an empty list for a user with nothing removable, and never throws on a null user', () => {
    expect(removableRuleTags({})).toEqual([]);
    expect(() => removableRuleTags(null)).not.toThrow();
  });

  it('ignores an unknown tag sitting in restricted_ingredients', () => {
    expect(removableRuleTags({ restricted_ingredients: [{ tag: 'not_a_real_tag' }] })).toEqual([]);
  });
});

describe('buildRemovableRulesPicker', () => {
  it('rows and tags share the same order, ids are the typed tokens', () => {
    const { rows, tags } = buildRemovableRulesPicker({ religious_overlay: 'jain' });
    expect(rows).toHaveLength(tags.length);
    rows.forEach((row, i) => expect(row.id).toBe(String(i + 1)));
  });

  it('capitalizes the row title, no description underneath', () => {
    const { rows } = buildRemovableRulesPicker({ restricted_ingredients: [{ tag: 'peanut' }] });
    expect(rows[0].title).toBe('Peanut');
    expect(rows[0].description).toBeUndefined();
  });

  it('every row fits WhatsApp list limits (title <=24, description <=72)', () => {
    const { rows } = buildRemovableRulesPicker({ religious_overlay: 'jain' });
    for (const row of rows) {
      expect(row.title.length).toBeLessThanOrEqual(24);
      if (row.description) expect(row.description.length).toBeLessThanOrEqual(72);
    }
  });
});

describe('allergyRuleTags — same removable set, allergy tier only', () => {
  it('includes an allergy-tier restricted_ingredients entry', () => {
    expect(allergyRuleTags({ restricted_ingredients: [{ tag: 'peanut' }] })).toEqual(['peanut']);
  });

  it('excludes a Jain variance point (religious, not allergy tier)', () => {
    const tags = allergyRuleTags({ religious_overlay: 'jain' });
    expect(tags).not.toContain('potato');
    expect(tags).not.toContain('other_root_veg');
  });

  it('excludes a non-allergy restricted_ingredients entry', () => {
    expect(allergyRuleTags({ restricted_ingredients: [{ tag: 'onion' }] })).toEqual([]);
  });
});

describe('buildAllergyRemovePicker', () => {
  it('rows and tags share the same order, ids are the typed tokens', () => {
    const { rows, tags } = buildAllergyRemovePicker({ restricted_ingredients: [{ tag: 'peanut' }, { tag: 'tree_nut' }] });
    expect(rows).toHaveLength(tags.length);
    rows.forEach((row, i) => expect(row.id).toBe(String(i + 1)));
  });

  it('returns no rows for a user with no allergy-tier flags', () => {
    const { rows, tags } = buildAllergyRemovePicker({ religious_overlay: 'jain' });
    expect(rows).toEqual([]);
    expect(tags).toEqual([]);
  });
});

describe('PROFILE_EDIT_BUTTONS', () => {
  it('fits WhatsApp button limits (<=3 buttons, title <=20 chars)', () => {
    expect(PROFILE_EDIT_BUTTONS.length).toBeLessThanOrEqual(3);
    for (const b of PROFILE_EDIT_BUTTONS) {
      expect(b.title.length).toBeLessThanOrEqual(20);
      expect(b.id.length).toBeGreaterThan(0);
    }
  });
});
