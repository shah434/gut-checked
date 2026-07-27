// profile-view.test.js — P1-51 "my profile" command, pure-logic tests.
import { describe, it, expect } from 'vitest';
import {
  getProfileViewText, removableRules, buildRemovableRulesPicker, PROFILE_EDIT_BUTTONS,
  allergyRules, rulePickerFallbackText,
  CLEAR_ALLERGIES_ROW_ID, DONE_ROW_ID,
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

describe('getProfileViewText — personal rules (one combined "Allergy & ingredients flagged" section)', () => {
  it('shows "none set" and no leftover "Your own rules" heading when there are no personal rules at all', () => {
    const text = getProfileViewText({ base_diet: 'vegetarian', religious_overlay: 'jain' });
    expect(text).not.toContain('Your own rules');
    expect(text).toContain('Allergy & ingredients flagged: none set');
  });

  it('lists an ingredient_overrides allow entry under the combined section, with just a date, no source phrase, no separate heading', () => {
    const user = {
      base_diet: 'vegetarian', religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'potato', action: 'allow', source: 'variance_ask', confirmed_at: '2026-07-22T10:00:00Z' }],
    };
    const text = getProfileViewText(user);
    expect(text).not.toContain('Your own rules');
    expect(text).toContain('Allergy & ingredients flagged:\n• potato — allowed for you (Jul 22)');
    expect(text).not.toMatch(/It's fine for me/);
  });

  it('an allow override from any source shows the same plain "(date)" form, no source phrase', () => {
    const user = {
      base_diet: 'vegetarian', religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'other_root_veg', action: 'allow', source: 'self_serve', confirmed_at: '2026-07-22T10:00:00Z' }],
    };
    const text = getProfileViewText(user);
    expect(text).toContain('other root veg — allowed for you (Jul 22)');
    expect(text).not.toMatch(/you customized it/);
  });

  it('lists a restricted_ingredients entry with just the tag and date, no "flagged" suffix, no source phrase', () => {
    const user = {
      base_diet: 'vegetarian',
      confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [{ tag: 'onion', source: 'category_ask', confirmed_at: '2026-07-20T10:00:00Z' }],
    };
    const text = getProfileViewText(user);
    expect(text).toContain('• onion (Jul 20)');
    expect(text).not.toContain('onion — flagged');
    expect(text).not.toMatch(/you confirmed on a scan/);
  });

  it('lists an allergy-tier restricted_ingredients entry with just the tag and date, no "allergy" suffix', () => {
    const user = {
      base_diet: 'vegetarian',
      confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [{ tag: 'peanut', source: 'category_ask', confirmed_at: '2026-07-20T10:00:00Z' }],
    };
    const text = getProfileViewText(user);
    expect(text).toContain('Allergy & ingredients flagged:\n• peanut (Jul 20)');
    expect(text).not.toContain('peanut allergy');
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
    expect(text).not.toContain('peanut allergy');
    expect(text).not.toContain('sesame allergy');
    expect(text).not.toContain('Allergy & ingredients flagged: none set');
    // Still shown, under the same combined section, as the explicit personal allow.
    expect(text).not.toContain('Your own rules');
    expect(text).toContain('peanut — allowed for you (Jul 26)');
    expect(text).toContain('sesame — allowed for you (Jul 26)');
  });

  it('does not list a "block" override as a personal rule (only allow overrides show here)', () => {
    const user = {
      base_diet: 'vegetarian', religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'potato', action: 'block' }],
    };
    const text = getProfileViewText(user);
    expect(text).not.toContain('potato — allowed for you');
  });

  it('handles a missing confirmed_at gracefully — no date shown, no trailing empty parens, no crash', () => {
    const user = {
      base_diet: 'vegetarian', religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'potato', action: 'allow', source: 'variance_ask' }],
    };
    expect(() => getProfileViewText(user)).not.toThrow();
    const text = getProfileViewText(user);
    expect(text).toContain('• potato — allowed for you');
    expect(text).not.toContain('()');
  });

  it('an unrecognized source does not crash and still shows the plain tag line', () => {
    const user = {
      base_diet: 'vegetarian', religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'potato', action: 'allow', source: 'something_new' }],
    };
    expect(getProfileViewText(user)).toContain('potato — allowed for you');
  });
});

describe('getProfileViewText — City is always the last line, edit-pointer sentence removed', () => {
  it('does not mention the removed "just tell me" edit-pointer sentence (buttons cover it now)', () => {
    const text = getProfileViewText({ base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'] });
    expect(text).not.toMatch(/to change anything/i);
  });

  it('ends the message with the City line', () => {
    const text = getProfileViewText({ base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'], city: 'Mumbai' });
    expect(text.trim().endsWith('City: Mumbai')).toBe(true);
  });

  it('City appears after the combined "Allergy & ingredients flagged" section when personal rules exist', () => {
    const user = {
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'], city: 'Mumbai',
      restricted_ingredients: [{ tag: 'onion', source: 'category_ask', confirmed_at: '2026-07-20T10:00:00Z' }],
    };
    const text = getProfileViewText(user);
    expect(text.indexOf('• onion')).toBeLessThan(text.indexOf('City: Mumbai'));
    expect(text.trim().endsWith('City: Mumbai')).toBe(true);
  });
});

// ── Quick-edit surface (P1-52 path 2) ──────────────────────────────────────
describe('removableRules — same permission set as canUnflag, currently-flagged only', () => {
  it('offers a Jain user their own variance points', () => {
    const tags = removableRules({ religious_overlay: 'jain' });
    expect(tags).toEqual(expect.arrayContaining(['potato', 'other_root_veg', 'honey']));
  });

  it('offers a BAPS user onion/garlic (their variance points), not Jain-only ones', () => {
    const tags = removableRules({ religious_overlay: 'swaminarayan' });
    expect(tags).toEqual(expect.arrayContaining(['onion', 'garlic']));
    expect(tags).not.toContain('potato');
  });

  it('offers a personally-added restriction regardless of overlay', () => {
    const tags = removableRules({ restricted_ingredients: [{ tag: 'peanut' }] });
    expect(tags).toEqual(['peanut']);
  });

  it('EXCLUDES a tag already overridden to allow — it is not a rule anymore', () => {
    const tags = removableRules({
      religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'potato', action: 'allow' }],
    });
    expect(tags).not.toContain('potato');
    expect(tags).toContain('other_root_veg');
  });

  it('never offers a core non-negotiable tag (onion for a JAIN user, gelatin for anyone)', () => {
    const jain = removableRules({ religious_overlay: 'jain' });
    expect(jain).not.toContain('onion');
    expect(jain).not.toContain('gelatin');
    const vegan = removableRules({ confirmed_profiles: ['vegan'], base_diet: 'vegan' });
    expect(vegan).not.toContain('gelatin');
  });

  it('returns an empty list for a user with nothing removable, and never throws on a null user', () => {
    expect(removableRules({})).toEqual([]);
    expect(() => removableRules(null)).not.toThrow();
  });

  it('ignores an unknown tag sitting in restricted_ingredients', () => {
    expect(removableRules({ restricted_ingredients: [{ tag: 'not_a_real_tag' }] })).toEqual([]);
  });
});

describe('buildRemovableRulesPicker', () => {
  // Row ids ARE rule ids (2026-07-27). A tap sends the row id back as text, so
  // this is what makes the reply self-describing — no row numbers to type,
  // mistype, or reinterpret against a stale pending.
  it('rows and tags share the same order, and each id is its own rule id', () => {
    const { rows, tags } = buildRemovableRulesPicker({ religious_overlay: 'jain' });
    const ruleRows = rows.filter((r) => !r.id.startsWith('__'));
    expect(ruleRows).toHaveLength(tags.length);
    ruleRows.forEach((row, i) => expect(row.id).toBe(tags[i]));
    expect(rows.every((r) => !/^\d+$/.test(r.id))).toBe(true);
  });

  it('capitalizes the row title, and adds no description when the rule comes off cleanly', () => {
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

describe('allergyRules — same removable set, allergy tier only', () => {
  it('includes an allergy-tier restricted_ingredients entry', () => {
    expect(allergyRules({ restricted_ingredients: [{ tag: 'peanut' }] })).toEqual(['peanut']);
  });

  it('excludes a Jain variance point (religious, not allergy tier)', () => {
    const tags = allergyRules({ religious_overlay: 'jain' });
    expect(tags).not.toContain('potato');
    expect(tags).not.toContain('other_root_veg');
  });

  it('excludes a non-allergy restricted_ingredients entry', () => {
    expect(allergyRules({ restricted_ingredients: [{ tag: 'onion' }] })).toEqual([]);
  });
});

// The allergy-scoped picker was deleted 2026-07-27 — every entry point opens
// the SAME list now. Live bug: a Jain user typing "change my allergies" got an
// allergy-tier-only list under a body promising "allergy/ingredient", so their
// potato/honey/root-veg rules were silently absent from the one screen that
// exists to change them.
describe('one removal list for every entry point', () => {
  it('a Jain user sees their ingredient rules, not just allergies', () => {
    const jainWithAllergy = {
      religious_overlay: 'jain', restricted_ingredients: [{ tag: 'peanut' }],
    };
    const titles = buildRemovableRulesPicker(jainWithAllergy).rows.map((r) => r.title);
    expect(titles).toContain('Peanut');
    expect(titles).toContain('Potato');
    expect(titles).toContain('Honey');
  });

  it('the body names both, since the list holds both', () => {
    const { body } = buildRemovableRulesPicker({ restricted_ingredients: [{ tag: 'peanut' }] });
    expect(body).toMatch(/allergy or ingredient/i);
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

// ============================================
// Confirmed categories in the view (2026-07-27). A user who tapped
// "Gluten-free" had gluten enforced on every scan while this view said
// `Allergy & ingredients flagged: none set`, and no picker or typed edit
// could turn it off. Enforced-but-invisible-and-unmanageable.
// ============================================
describe('confirmed categories', () => {
  const glutenUser = {
    base_diet: 'vegetarian', confirmed_profiles: ['vegetarian', 'gluten_free'],
    restricted_ingredients: [], ingredient_overrides: [], city: 'Mumbai',
  };

  it('lists a confirmed category in the profile view', () => {
    const text = getProfileViewText(glutenUser);
    expect(text).toContain('• Gluten-free');
    expect(text).not.toMatch(/flagged: none set/i);
  });

  // Migration 017. Before it, tag rules showed "(Jul 27)" and category rules
  // showed nothing — and a DECLARED ALLERGY is stored as its category, so the
  // rules a user most wants dated were the ones with no date.
  it('dates a confirmed category from rule_added_at', () => {
    const text = getProfileViewText({
      ...glutenUser,
      confirmed_profiles: ['vegetarian', 'gluten_free', 'peanut'],
      rule_added_at: {
        'category:gluten_free': '2026-03-04T10:00:00.000Z',
        'category:peanut': '2026-07-27T10:00:00.000Z',
      },
    });
    expect(text).toContain('• Gluten-free (Mar 4)');
    expect(text).toContain('• Peanut allergy (Jul 27)');
  });

  // An environment where migration 017 hasn't run must still render, just
  // without dates — the column is absent, not empty.
  it('renders without dates when the column is absent', () => {
    const text = getProfileViewText(glutenUser);
    expect(text).toContain('• Gluten-free');
    expect(text).not.toMatch(/Gluten-free \(/);
  });

  it('does NOT list a diet identity as an ingredient rule', () => {
    const vegan = {
      base_diet: 'vegan', confirmed_profiles: ['vegetarian', 'eggless', 'vegan'],
      restricted_ingredients: [], ingredient_overrides: [],
    };
    expect(getProfileViewText(vegan)).toMatch(/flagged: none set/i);
  });

  it('offers the category in the removal picker, with its real label', () => {
    expect(removableRules(glutenUser)).toEqual(['category:gluten_free']);
    expect(buildRemovableRulesPicker(glutenUser).rows).toEqual([{ id: 'category:gluten_free', title: 'Gluten-free' }]);
  });

  // allergyRules still exists — it is the set the typed "clear all my
  // allergies" acts on, even though it no longer drives a picker of its own.
  it('counts a confirmed category as an allergy rule for the bulk clear', () => {
    expect(allergyRules(glutenUser)).toEqual(['category:gluten_free']);
  });
});

// An 'allow' the user isn't entitled to hold is dropped by
// effectiveRestrictions, so it must not be shown here as if it were in force
// — this view contradicting the verdicts is the exact failure it exists to
// prevent.
describe('unentitled overrides are not displayed', () => {
  const stale = {
    base_diet: 'vegetarian', religious_overlay: 'jain',
    restricted_ingredients: [], city: 'Mumbai',
    ingredient_overrides: [{ tag: 'onion', action: 'allow', source: 'variance_ask' }],
  };

  it('does not list an override the verdict does not honour', () => {
    expect(getProfileViewText(stale)).not.toMatch(/onion — allowed for you/);
  });

  it('lists the same override for the overlay that documents it', () => {
    expect(getProfileViewText({ ...stale, religious_overlay: 'swaminarayan' }))
      .toMatch(/onion — allowed for you/);
  });
});

// ============================================
// Removal picker, 2026-07-27 rebuild. Row numbers are gone: the row id IS the
// rule id, so a tap and a typed name are the same token. The rest of these
// cover the three things the numbered picker got wrong in the same message —
// offering rules it could not actually remove, silently truncating past
// WhatsApp's 10-row cap, and having no bulk or exit affordance.
// ============================================
describe('removal picker rows', () => {
  it('warns on a row the removal cannot fully honour', () => {
    // shellfish is in the vegetarian template, so deleting the personal rule
    // does not stop the flagging — the picker must say so BEFORE the tap.
    const { rows } = buildRemovableRulesPicker({
      base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [{ tag: 'shellfish' }],
    });
    expect(rows[0].title).toBe('Shellfish');
    expect(rows[0].description).toMatch(/still flag it/i);
  });

  it('offers a bulk clear once there are enough rules to be worth it', () => {
    const three = {
      restricted_ingredients: [{ tag: 'peanut' }, { tag: 'sesame' }, { tag: 'tree_nut' }],
    };
    const ids = buildRemovableRulesPicker(three).rows.map((r) => r.id);
    expect(ids).toContain(CLEAR_ALLERGIES_ROW_ID);
  });

  it('does NOT offer a bulk clear for one or two rules — tapping them is the same effort', () => {
    const two = { restricted_ingredients: [{ tag: 'peanut' }, { tag: 'sesame' }] };
    const ids = buildRemovableRulesPicker(two).rows.map((r) => r.id);
    expect(ids).not.toContain(CLEAR_ALLERGIES_ROW_ID);
  });

  // A row inside a list must act on THAT list. The Clear-all row used to say
  // "Clear all allergies" while sitting in a list that also showed potato and
  // gelatin — clearing 3 of the 9 rules on screen.
  it('scopes the bulk clear to everything shown, not an invisible subset', () => {
    const mixed = {
      religious_overlay: 'jain',
      restricted_ingredients: [{ tag: 'peanut' }, { tag: 'sesame' }],
    };
    const clearRow = buildRemovableRulesPicker(mixed).rows
      .find((r) => r.id === CLEAR_ALLERGIES_ROW_ID);
    expect(clearRow.title).toBe('Clear all of these');
    expect(clearRow.description).toMatch(/listed here/i);
  });

  it('offers a Done row ONLY on the unprompted follow-up picker', () => {
    const user = { restricted_ingredients: [{ tag: 'peanut' }, { tag: 'sesame' }] };
    expect(buildRemovableRulesPicker(user).rows.map((r) => r.id)).not.toContain(DONE_ROW_ID);
    expect(buildRemovableRulesPicker(user, { offerDone: true }).rows.map((r) => r.id))
      .toContain(DONE_ROW_ID);
  });

  // Live bug (2026-07-27): an 11th rule was invisible AND unreachable, while
  // the text fallback listed all 11 — the two renderings disagreed about what
  // existed, and nothing said the list had been cut.
  it('never exceeds WhatsApp\'s 10-row cap, and says when it truncated', () => {
    const many = {
      religious_overlay: 'jain',
      confirmed_profiles: ['peanut', 'sesame', 'soy', 'tree_nut', 'gluten_free', 'dairy_free'],
      restricted_ingredients: [{ tag: 'gelatin' }, { tag: 'msg' }],
    };
    const picker = buildRemovableRulesPicker(many);
    expect(removableRules(many).length).toBeGreaterThan(10);
    expect(picker.rows.length).toBeLessThanOrEqual(10);
    expect(picker.body).toMatch(/Showing \d+ of \d+/);
    // choices must be exactly what was SHOWN — a rule the user never saw must
    // not be resolvable by a typed name either.
    expect(picker.tags).toHaveLength(picker.rows.filter((r) => !r.id.startsWith('__')).length);
  });

  it('the text fallback names the rules instead of numbering them', () => {
    const picker = buildRemovableRulesPicker({
      restricted_ingredients: [{ tag: 'peanut' }, { tag: 'sesame' }],
    });
    const text = rulePickerFallbackText(picker);
    expect(text).toContain('• Peanut');
    expect(text).toContain('reply with the name');
    expect(text).not.toMatch(/^\d+ —/m);
  });
});
