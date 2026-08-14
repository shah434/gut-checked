import { describe, it, expect } from 'vitest';
import {
  buildScreen1Rows, screen1Visible, buildScreen2Rows, screen2Visible,
  buildScreen3Traditions, buildSelectModel, allowedScreen1Ids, currentDietRowId,
  escapeHtml, embedJson, screen3Label,
} from '../src/select-form.js';
import { dietRowsFor, dietFallbackSuffix } from '../src/onboarding.js';

describe('buildScreen1Rows — the row list (§4.1)', () => {
  it('includes a bare-tag rule the add loop would have written (whey_casein), not just the eight', () => {
    const user = {
      confirmed_profiles: ['vegetarian', 'peanut'],
      restricted_ingredients: [{ tag: 'whey_casein' }],
    };
    const rows = buildScreen1Rows(user, { mode: 'profile_edit' });
    const whey = rows.find((r) => r.id === 'whey_casein');
    expect(whey).toBeTruthy();
    expect(whey.checked).toBe(true);
    // Still 10 total: the 8 categories + whey_casein aren't already counted twice.
    expect(rows.length).toBe(9);
  });

  it('excludes a variance point of the CURRENT overlay (§4.1.1) — it belongs to screen 3, not screen 1', () => {
    const user = { religious_overlay: 'jain', confirmed_profiles: ['vegetarian'] };
    const rows = buildScreen1Rows(user, { mode: 'profile_edit' });
    expect(rows.find((r) => r.id === 'potato')).toBeUndefined();
    expect(rows.find((r) => r.id === 'honey')).toBeUndefined();
  });

  it('keeps a variance-shaped tag on screen 1 for a user who holds it WITHOUT that tradition', () => {
    const user = { confirmed_profiles: ['vegetarian'], restricted_ingredients: [{ tag: 'onion' }] };
    const rows = buildScreen1Rows(user, { mode: 'profile_edit' });
    const onion = rows.find((r) => r.id === 'onion');
    expect(onion).toBeTruthy();
    expect(onion.checked).toBe(true);
  });

  it('scan mode highlights an unchecked ALLERGY-tier hit and never checks it (§4.3)', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const rows = buildScreen1Rows(user, { mode: 'scan', taggedIngredients: [{ tag: 'whey_casein' }] });
    const whey = rows.find((r) => r.id === 'whey_casein');
    expect(whey.checked).toBe(false);
    expect(whey.highlighted).toBe(true);
  });

  it('scan mode does NOT surface a tradition-tier hit on screen 1 (onion stays off this screen)', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const rows = buildScreen1Rows(user, { mode: 'scan', taggedIngredients: [{ tag: 'onion' }] });
    expect(rows.find((r) => r.id === 'onion')).toBeUndefined();
  });

  it('a rule that is both held and scan-matched renders as one row, checked AND highlighted (§4.2)', () => {
    const user = { confirmed_profiles: ['vegetarian', 'peanut'] };
    const rows = buildScreen1Rows(user, { mode: 'scan', taggedIngredients: [{ tag: 'peanut' }] });
    const matches = rows.filter((r) => r.id === 'category:peanut');
    expect(matches.length).toBe(1);
    expect(matches[0].checked).toBe(true);
    expect(matches[0].highlighted).toBe(true);
  });
});

describe('screen1Visible (§4.0)', () => {
  const user = { confirmed_profiles: ['vegetarian'] };

  it('always true in profile-edit mode', () => {
    expect(screen1Visible(user, 'profile_edit', [])).toBe(true);
  });

  it('scan mode: false when the scan is purely tradition ingredients', () => {
    expect(screen1Visible(user, 'scan', [{ tag: 'onion' }, { tag: 'garlic' }])).toBe(false);
  });

  it('scan mode: true when something allergy-tier is genuinely offerable', () => {
    expect(screen1Visible(user, 'scan', [{ tag: 'peanut' }])).toBe(true);
  });

  it('scan mode: an already-held allergen alone does not open the screen (nothing left to offer)', () => {
    const holder = { confirmed_profiles: ['vegetarian', 'peanut'] };
    expect(screen1Visible(holder, 'scan', [{ tag: 'peanut' }])).toBe(false);
  });
});

describe('screen2 (§5)', () => {
  it('"Skip for now" is offered only with no confirmed diet (§5.1)', () => {
    const noDiet = buildScreen2Rows({ confirmed_profiles: [] });
    expect(noDiet.some((r) => r.id === 'Skip for now')).toBe(true);

    const withDiet = buildScreen2Rows({ confirmed_profiles: ['vegetarian'] });
    expect(withDiet.some((r) => r.id === 'Skip for now')).toBe(false);
  });

  it('pre-selects the current diet, sourced from confirmed_profiles not base_diet', () => {
    // base_diet deliberately absent/wrong-looking — confirmed_profiles is authoritative.
    const user = { confirmed_profiles: ['vegetarian'] };
    expect(currentDietRowId(user)).toBe('Vegetarian');
    const rows = buildScreen2Rows(user);
    expect(rows.find((r) => r.id === 'Vegetarian').checked).toBe(true);
  });

  it('visible in scan mode when no diet confirmed, even with no tradition signal', () => {
    expect(screen2Visible({ confirmed_profiles: [] }, { mode: 'scan', taggedIngredients: [] })).toBe(true);
  });

  it('hidden in scan mode when diet is set and no tradition question is open', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    expect(screen2Visible(user, { mode: 'scan', taggedIngredients: [{ tag: 'peanut' }] })).toBe(false);
  });

  it('always visible in profile-edit mode', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    expect(screen2Visible(user, { mode: 'profile_edit', taggedIngredients: [] })).toBe(true);
  });
});

describe('screen3 (§6.2) — checked state depends on how they arrived', () => {
  it('a tradition the user does NOT currently hold starts all checked (fresh-pick default)', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const t = buildScreen3Traditions(user);
    expect(t.jain.rows.every((r) => r.checked)).toBe(true);
    expect(t.baps.rows.every((r) => r.checked)).toBe(true);
  });

  it('a tradition the user DOES hold shows their real state — an allow override unchecks it', () => {
    const user = {
      religious_overlay: 'jain',
      confirmed_profiles: ['vegetarian'],
      ingredient_overrides: [{ tag: 'potato', action: 'allow' }],
    };
    const t = buildScreen3Traditions(user);
    expect(t.jain.rows.find((r) => r.id === 'potato').checked).toBe(false);
    expect(t.jain.rows.find((r) => r.id === 'honey').checked).toBe(true);
    // The OTHER tradition is still the strict fresh-pick default for this user.
    expect(t.baps.rows.every((r) => r.checked)).toBe(true);
  });
});

describe('allowedScreen1Ids (§9) matches what buildScreen1Rows actually renders as eligible', () => {
  it('a variance point of the current overlay is not in the allowlist', () => {
    const user = { religious_overlay: 'jain', confirmed_profiles: ['vegetarian'] };
    const allowed = allowedScreen1Ids(user);
    expect(allowed.has('potato')).toBe(false);
  });

  it('a held bare-tag rule IS in the allowlist', () => {
    const user = { confirmed_profiles: ['vegetarian'], restricted_ingredients: [{ tag: 'onion' }] };
    expect(allowedScreen1Ids(user).has('onion')).toBe(true);
  });
});

describe('buildSelectModel — the whole thing composes', () => {
  it('scan mode with a purely-tradition scan skips screen 1 and opens on screen 2', () => {
    const user = { confirmed_profiles: [] };
    const model = buildSelectModel(user, { mode: 'scan', taggedIngredients: [{ tag: 'onion' }, { tag: 'garlic' }] });
    expect(model.screen1.visible).toBe(false);
    expect(model.screen2.visible).toBe(true);
  });
});

describe('§9.2 escaping — two different jobs', () => {
  it('escapeHtml neutralizes markup for display', () => {
    expect(escapeHtml('<script>alert(1)</script>')).not.toContain('<script>');
  });

  it('embedJson defuses a literal </script> without breaking JSON validity', () => {
    const model = { title: 'a</script><script>alert(1)</script>' };
    const embedded = embedJson(model);
    expect(embedded).not.toContain('</script>');
    expect(JSON.parse(embedded)).toEqual(model);
  });
});

// 2026-08-14 — the WhatsApp pickers and the form's screen 2 must offer the
// SAME options for the same user. They didn't: the "Skip for now" rule lived
// only in buildScreen2Rows, so "change my diet" on WhatsApp offered a row the
// form's own rule (§5.1) calls a wrong tap. dietRowsFor owns it for both now.
describe('the WhatsApp diet picker and the form offer the same rows', () => {
  const NEW_USER = {};
  const HAS_DIET = { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'] };
  const HAS_TRADITION = {
    base_diet: 'vegetarian', religious_overlay: 'jain', confirmed_profiles: ['vegetarian'],
  };

  for (const [label, user] of [
    ['a brand-new user', NEW_USER],
    ['a user with a diet', HAS_DIET],
    ['a user with a tradition', HAS_TRADITION],
  ]) {
    it(`agrees for ${label}`, () => {
      expect(dietRowsFor(user).map((r) => r.id))
        .toEqual(buildScreen2Rows(user).map((r) => r.id));
    });
  }

  it('offers "Skip for now" to a new user — it is a real answer for them', () => {
    expect(dietRowsFor(NEW_USER).map((r) => r.id)).toContain('Skip for now');
  });

  it('withholds "Skip for now" from anyone re-picking, on BOTH surfaces', () => {
    for (const user of [HAS_DIET, HAS_TRADITION]) {
      expect(dietRowsFor(user).map((r) => r.id)).not.toContain('Skip for now');
      expect(buildScreen2Rows(user).map((r) => r.id)).not.toContain('Skip for now');
    }
  });

  it('never drops a real diet — only the skip row is ever filtered', () => {
    for (const user of [NEW_USER, HAS_DIET, HAS_TRADITION]) {
      for (const id of ['Vegetarian', 'Eggetarian', 'Vegan', 'Jain', 'Swaminarayan']) {
        expect(dietRowsFor(user).map((r) => r.id)).toContain(id);
      }
    }
  });

  it('the text fallback matches the rows it accompanies', () => {
    // A fallback naming an option the list did not offer is the same bug in
    // the degraded path.
    expect(dietFallbackSuffix(NEW_USER)).toContain('skip for now');
    expect(dietFallbackSuffix(HAS_DIET)).not.toContain('skip for now');
    for (const id of ['Vegetarian', 'Jain', 'Swaminarayan']) {
      expect(dietFallbackSuffix(HAS_DIET)).toContain(id);
    }
  });
});

// 2026-08-14 — the link sent right after a diet pick (offerAllergyForm) opens
// on allergies alone. Re-presenting the picker they used seconds ago is
// redundant, and screen 3 follows screen 2 by construction.
describe('hideDiet — the post-diet-pick allergy link', () => {
  const VEG = { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'] };
  const JAIN = {
    base_diet: 'vegetarian', religious_overlay: 'jain', confirmed_profiles: ['vegetarian'],
  };

  it('shows allergies and hides the diet screen', () => {
    for (const user of [VEG, JAIN]) {
      const m = buildSelectModel(user, { mode: 'profile_edit', hideDiet: true });
      expect(m.screen1.visible).toBe(true);
      expect(m.screen2.visible).toBe(false);
    }
  });

  it('still carries allergy rows to pick from — hiding the diet must not empty the form', () => {
    const m = buildSelectModel(VEG, { mode: 'profile_edit', hideDiet: true });
    expect(m.screen1.rows.length).toBeGreaterThan(0);
  });

  it('leaves the ordinary profile-edit link alone', () => {
    // "my profile" must keep both screens — this flag is opt-in only.
    const m = buildSelectModel(JAIN, { mode: 'profile_edit' });
    expect(m.screen1.visible).toBe(true);
    expect(m.screen2.visible).toBe(true);
  });

  it('keeps the session mode profile_edit, which is what the DB constrains', () => {
    // migration 024: mode text not null check (mode in ('scan','profile_edit')).
    // hideDiet is a render flag precisely so it needs no schema change.
    const m = buildSelectModel(VEG, { mode: 'profile_edit', hideDiet: true });
    expect(m.mode).toBe('profile_edit');
  });
});

// 2026-08-14 — the Jain form's own option list.
describe('screen 3 — the Jain option list', () => {
  const rows = () => buildScreen3Traditions({}).jain.rows;

  it('offers all 12 options, in the order the form displays them', () => {
    expect(rows().map((r) => r.title)).toEqual([
      'Onion',
      'Garlic',
      'Potato',
      'Leafy veg (spinach, methi, coriander, mint, cabbage, kale)',
      'Brinjal & figs',
      'Root vegetables (carrot, beetroot, radish, yam, taro…)',
      'Multi-seeded fruit (tomato, cucumber, okra, capsicum…)',
      'Yeast & fermented (vinegar, idli/dosa, soy sauce)',
      'Sprouted pulses',
      'Ginger / turmeric powder (dried only)',
      'Fresh ginger / turmeric root',
      'Mushrooms / fungi',
      'Honey',
    ]);
  });

  it('never renders a raw tag id — every row reads as words', () => {
    for (const r of rows()) {
      expect(r.title, r.id).not.toMatch(/_/);
    }
  });

  it('falls back to ruleTitle for a variance point with no label of its own', () => {
    // A tag added to variancePoints without a SCREEN3_LABELS entry must still
    // render something, never a blank row.
    expect(screen3Label('sprouted_pulses')).toBeTruthy();
    expect(screen3Label('not_a_real_tag')).toBeTruthy();
  });

  it('keeps dried and fresh ginger as separate, distinguishable rows', () => {
    // The whole point of the split: dried is permitted by default, fresh is
    // not, and a single row could not say that.
    const titles = rows().map((r) => r.title);
    expect(titles.filter((t) => /ginger/i.test(t))).toHaveLength(2);
    expect(titles.some((t) => /dried only/i.test(t))).toBe(true);
  });

  it('a fresh Jain pick starts every option ticked (the strict default)', () => {
    expect(rows().every((r) => r.checked)).toBe(true);
  });

  it("an existing Jain user's opt-in rows start UNticked — adding them changed nothing for them", () => {
    const jain = {
      base_diet: 'vegetarian', religious_overlay: 'jain', confirmed_profiles: ['vegetarian'],
    };
    const byId = Object.fromEntries(
      buildScreen3Traditions(jain).jain.rows.map((r) => [r.id, r.checked])
    );
    expect(byId.leafy_veg).toBe(false);
    expect(byId.multi_seeded).toBe(false);
    expect(byId.ginger_turmeric_dried).toBe(false);
    // ...while everything their tradition already flagged stays ticked.
    expect(byId.potato).toBe(true);
    expect(byId.onion).toBe(true);
    expect(byId.ginger_turmeric_fresh).toBe(true);
  });
});

// 2026-08-14 — the follow-up sent right after someone picks Jain/Swaminarayan
// opens on the tradition list ALONE. Screen 3 is normally reachable only via a
// visible screen 2 (the client seeds the diet from it), so this covers the
// explicit opt-in that makes it openable on its own.
describe('traditionOnly — the post-tradition-pick link', () => {
  const jain = {
    base_diet: 'vegetarian', religious_overlay: 'jain', confirmed_profiles: ['vegetarian'],
  };
  const baps = {
    base_diet: 'vegetarian', religious_overlay: 'swaminarayan', confirmed_profiles: ['vegetarian'],
  };

  it('shows the tradition list and nothing else', () => {
    const m = buildSelectModel(jain, { mode: 'profile_edit', traditionOnly: true });
    expect(m.screen1.visible).toBe(false);   // no allergies — they didn't raise it
    expect(m.screen2.visible).toBe(false);   // no diet picker they just used
    expect(m.screen3.forced).toBe(true);
    expect(m.screen3.traditions.jain.rows.length).toBe(13);
  });

  it('still carries the diet on screen 2 rows, which is what the client seeds from', () => {
    // Screen 3 is ordered off state.diet; with screen 2 hidden, the checked
    // row is the only thing that can supply it.
    const m = buildSelectModel(jain, { mode: 'profile_edit', traditionOnly: true });
    expect(m.screen2.rows.filter((r) => r.checked).map((r) => r.id)).toEqual(['Jain']);
    expect(m.screen3.initialOverlay).toBe('jain');
  });

  it('works the same for Swaminarayan', () => {
    const m = buildSelectModel(baps, { mode: 'profile_edit', traditionOnly: true });
    expect(m.screen3.forced).toBe(true);
    expect(m.screen2.rows.filter((r) => r.checked).map((r) => r.id)).toEqual(['Swaminarayan']);
    expect(m.screen3.traditions.baps.rows.map((r) => r.title)).toEqual(['Onion', 'Garlic']);
  });

  it('leaves every other link untouched — the flag is opt-in only', () => {
    const normal = buildSelectModel(jain, { mode: 'profile_edit' });
    expect(normal.screen1.visible).toBe(true);
    expect(normal.screen2.visible).toBe(true);
    expect(normal.screen3.forced).toBe(false);

    // ...including the allergy follow-up, which hides only the diet.
    const allergy = buildSelectModel(jain, { mode: 'profile_edit', hideDiet: true });
    expect(allergy.screen1.visible).toBe(true);
    expect(allergy.screen3.forced).toBe(false);
  });
});
