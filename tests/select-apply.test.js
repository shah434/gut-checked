import { describe, it, expect } from 'vitest';
import { buildScreen1Rows } from '../src/select-form.js';
import { CATEGORIES } from '../src/watchlist.js';
import {
  sanitizePayload, computePlan, buildConfirmDialog, buildConfirmationMessage,
  verifyWrittenRow,
} from '../src/select-apply.js';

function heldIds(user, mode = 'profile_edit') {
  return buildScreen1Rows(user, { mode }).map((r) => r.id);
}

describe('sanitizePayload — the frontend is untrusted (§9)', () => {
  const user = { confirmed_profiles: ['vegetarian', 'peanut'] };
  const stored = heldIds(user);

  it('drops a screen1 id outside the allowlist', () => {
    const s = sanitizePayload(user, stored, { screen1Checked: ['category:peanut', 'not_a_real_rule'] });
    expect(s.screen1Ids).toEqual(['category:peanut']);
  });

  it('allows a scan-suggested id from the stored session even though it is not yet a held rule', () => {
    const s = sanitizePayload(user, [...stored, 'whey_casein'], { screen1Checked: ['whey_casein'] });
    expect(s.screen1Ids).toEqual(['whey_casein']);
  });

  it('drops a diet id that is not one of the six rows', () => {
    const s = sanitizePayload(user, stored, { diet: 'Non-vegetarian' });
    expect(s.dietId).toBeNull();
  });

  // As of 2026-08-14 onion/garlic are variance points of BOTH traditions, so
  // there is no longer a BAPS-only id to test the reverse direction with —
  // Jain's list is a superset. The gate that matters is unchanged: an id the
  // submitted tradition does not vary is dropped.
  it('drops variance ids the submitted tradition does not vary', () => {
    const s1 = sanitizePayload(user, stored, { variance: { tradition: 'baps', ids: ['potato', 'onion'] } });
    expect(s1.variance.ids).toEqual(['onion']); // potato is Jain-only, dropped

    const s2 = sanitizePayload(user, stored, { variance: { tradition: 'baps', ids: ['honey', 'mushroom', 'garlic'] } });
    expect(s2.variance.ids).toEqual(['garlic']); // honey/mushroom are Jain-only

    // Shared ids survive against either tradition.
    const s3 = sanitizePayload(user, stored, { variance: { tradition: 'jain', ids: ['onion', 'potato'] } });
    expect(s3.variance.ids).toEqual(['onion', 'potato']);
  });

  it('rejects a malformed variance block outright rather than partially trusting it', () => {
    const s = sanitizePayload(user, stored, { variance: { tradition: 'not_a_tradition', ids: ['potato'] } });
    expect(s.variance).toBeNull();
  });
});

describe('computePlan — the diff (§7.1)', () => {
  it('checked-not-held becomes an add', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: ['category:peanut'] }));
    expect(plan.added).toEqual(['category:peanut']);
    expect(plan.fields.confirmed_profiles).toContain('peanut');
  });

  it('held-now-unchecked becomes a removal', () => {
    const user = { confirmed_profiles: ['vegetarian', 'peanut'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: [] }));
    expect(plan.removed).toEqual(['category:peanut']);
  });

  it('unchanged adds/removes nothing (planAddRules/planUnflag still echo the unchanged arrays back, by existing contract)', () => {
    const user = { confirmed_profiles: ['vegetarian', 'peanut'], restricted_ingredients: [] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: ['category:peanut'] }));
    expect(plan.added).toEqual([]);
    expect(plan.removed).toEqual([]);
    expect(plan.fields.restricted_ingredients).toEqual([]);
    expect(plan.fields.ingredient_overrides).toEqual([]);
    expect(plan.fields.base_diet).toBeUndefined();
    expect(plan.fields.confirmed_profiles).toBeUndefined();
  });

  it('stillFlagged is reported, never silently dropped, when a diet template covers the same tag', () => {
    // A vegan removing "Dairy-free" is still covered by Vegan for every dairy tag.
    const user = { confirmed_profiles: ['vegan', 'dairy_free'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: [] }));
    expect(plan.stillFlagged.length).toBeGreaterThan(0);
    expect(plan.stillFlagged[0].rule).toBe('category:dairy_free');
  });

  it('picking the same diet you already have is not a switch and needs no confirm', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: [], diet: 'Vegetarian' }));
    expect(plan.dietChanged).toBe(false);
    expect(plan.confirmNeeded).toBe(false);
  });

  it('"Skip for now" never clears an existing diet', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: [], diet: 'Skip for now' }));
    expect(plan.fields.base_diet).toBeUndefined();
    expect(plan.fields.confirmed_profiles).toBeUndefined();
  });

  it('a genuine diet switch needs a confirm and states both ends (§7.5 — "Yes, switch")', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: [], diet: 'Jain' }));
    expect(plan.confirmNeeded).toBe(true);
    expect(plan.dietIsSwitch).toBe(true);
    const dialog = buildConfirmDialog(user, plan);
    expect(dialog.body).toContain('Vegetarian to Jain');
    expect(dialog.body).toContain("Your allergy rules aren't affected.");
    expect(dialog.yesLabel).toBe('Yes, switch');
  });

  it('removing a single allergy-tier rule needs a confirm (§7.6 — "Yes, turn it off"); removing a single non-allergy one does not', () => {
    const allergyUser = { confirmed_profiles: ['vegetarian', 'peanut'] };
    const allergyPlan = computePlan(allergyUser, sanitizePayload(allergyUser, heldIds(allergyUser), { screen1Checked: [] }));
    expect(allergyPlan.confirmNeeded).toBe(true);
    const dialog = buildConfirmDialog(allergyUser, allergyPlan);
    expect(dialog.body).toBe("You're turning off Peanut allergy.\n\nI'll stop flagging it on every scan.");
    expect(dialog.yesLabel).toBe('Yes, turn it off');

    const traditionUser = { confirmed_profiles: ['vegetarian'], restricted_ingredients: [{ tag: 'onion' }] };
    const traditionPlan = computePlan(traditionUser, sanitizePayload(traditionUser, heldIds(traditionUser), { screen1Checked: [] }));
    expect(traditionPlan.removed).toEqual(['onion']);
    expect(traditionPlan.confirmNeeded).toBe(false);
  });

  it('removing two non-allergy rules still needs a confirm (2+ threshold), §7.6 — "Yes, turn them off", names joined with "·"', () => {
    const user = {
      confirmed_profiles: ['vegetarian'],
      restricted_ingredients: [{ tag: 'onion' }, { tag: 'honey' }],
    };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: [] }));
    expect(plan.removed.length).toBe(2);
    expect(plan.confirmNeeded).toBe(true);
    const dialog = buildConfirmDialog(user, plan);
    expect(dialog.body).toBe("You're turning off 2 rules:\nOnion · Honey\n\nI'll stop flagging these on every scan.");
    expect(dialog.yesLabel).toBe('Yes, turn them off');
  });

  it('§7.6.1 — a diet switch AND a removal in one submit gets ONE combined dialog, "Yes, save it", no "allergy rules unaffected" line', () => {
    const user = { confirmed_profiles: ['vegetarian', 'peanut'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: [], diet: 'Jain' }));
    expect(plan.dietIsSwitch).toBe(true);
    expect(plan.removed).toEqual(['category:peanut']);
    const dialog = buildConfirmDialog(user, plan);
    expect(dialog.body).toContain("You're switching from Vegetarian to Jain,\nand turning off 1 rule.");
    expect(dialog.body).toContain("I'll stop flagging Peanut allergy.");
    expect(dialog.body).not.toContain("Your allergy rules aren't affected");
    expect(dialog.yesLabel).toBe('Yes, save it');
  });

  it('a stale screen-3 submission for a tradition that no longer matches the diet pick is dropped', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const payload = { screen1Checked: [], diet: 'Vegetarian', variance: { tradition: 'jain', ids: ['potato'] } };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), payload));
    // No 'allow' override was written for potato — the mismatched variance
    // block was never applied, even though ingredient_overrides is still
    // present in fields (planUnflag always echoes the array back, unchanged).
    expect(plan.fields.ingredient_overrides || []).toEqual([]);
  });

  it('Jain variance re-validates against the diet just picked this submit, all-checked default clears no overrides', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    // The FULL list, not a hardcoded copy — it grew from 6 to 13 on
    // 2026-08-14, and a stale copy here would silently be testing "most
    // checked" (which DOES write overrides) rather than "all checked".
    const allChecked = [...CATEGORIES.jain.variancePoints];
    const payload = { screen1Checked: [], diet: 'Jain', variance: { tradition: 'jain', ids: allChecked } };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), payload));
    expect(plan.fields.religious_overlay).toBe('jain');
    // Everything stayed checked (avoided), so no 'allow' overrides were written.
    expect((plan.fields.ingredient_overrides || []).length).toBe(0);
  });
});

describe('buildConfirmationMessage (§7.9)', () => {
  it('nothing changed reads as "nothing to change", not "All set"', () => {
    const user = { confirmed_profiles: ['vegetarian', 'peanut'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: ['category:peanut'] }));
    const msg = buildConfirmationMessage(plan);
    expect(msg.headline).toMatch(/Nothing to change/);
    expect(msg.lines).toEqual([]);
  });

  it('a survivor (stillFlagged), nothing added: the "survived only" sentence (§7.9), not the bracket style', () => {
    const user = { confirmed_profiles: ['vegan', 'dairy_free'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: [] }));
    const msg = buildConfirmationMessage(plan);
    expect(msg.lines[0]).toBe("I'll keep watching for dairy — it comes with Vegan.");
  });

  it('added AND a survivor together: bracket style on the shared "From now on" line', () => {
    const user = { confirmed_profiles: ['vegan', 'dairy_free'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: ['category:peanut'] }));
    const msg = buildConfirmationMessage(plan);
    expect(msg.lines[0]).toBe("From now on I'll watch for peanut and dairy (comes with Vegan).");
  });

  it('newly added caps at 3 named then "and N more"', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const ids = ['category:peanut', 'category:tree_nut', 'category:sesame', 'category:soy'];
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: ids }));
    const msg = buildConfirmationMessage(plan);
    expect(msg.lines[0]).toMatch(/and 1 more/);
  });
});

describe('verifyWrittenRow (§7.4)', () => {
  it('fails on a null row (empty PATCH result)', () => {
    expect(verifyWrittenRow(null, { base_diet: 'jain' })).toBe(false);
  });

  it('fails when the row does not actually contain what was sent', () => {
    expect(verifyWrittenRow({ base_diet: 'vegetarian' }, { base_diet: 'jain' })).toBe(false);
  });

  it('passes when every written field matches, deep-equal for arrays/objects', () => {
    const fields = { restricted_ingredients: [{ tag: 'onion' }] };
    expect(verifyWrittenRow({ restricted_ingredients: [{ tag: 'onion' }], other: 'x' }, fields)).toBe(true);
  });

  it('passes when an object field comes back with keys in a DIFFERENT order — jsonb does not preserve key order (found live 2026-08-13)', () => {
    const sent = { ask_state: { scans: 0, all_scans: 0, cooldown_until: 0, stopped: false, asks: {} } };
    const returnedReordered = { ask_state: { all_scans: 0, scans: 0, stopped: false, asks: {}, cooldown_until: 0 } };
    expect(verifyWrittenRow(returnedReordered, sent)).toBe(true);
  });

  it('still fails when a reordered object actually differs in value', () => {
    const sent = { ask_state: { scans: 0, stopped: false } };
    const returned = { ask_state: { stopped: true, scans: 0 } };
    expect(verifyWrittenRow(returned, sent)).toBe(false);
  });

  it('handles nested reordering (an override entry inside an array)', () => {
    const sent = { ingredient_overrides: [{ tag: 'potato', action: 'allow', source: 'select_form' }] };
    const returned = { ingredient_overrides: [{ source: 'select_form', action: 'allow', tag: 'potato' }] };
    expect(verifyWrittenRow(returned, sent)).toBe(true);
  });
});

// 2026-08-14 — a Jain user who customizes the tradition form has DECIDED
// those rules, so the mid-scan variance ask (variance-ask.js) must not then
// nag "is onion actually fine to eat?" about a rule they just reaffirmed.
// computePlan records the kept-checked points in declined_asks, the same
// signal the "Avoid it always" button writes and loadLedger folds in.
describe('computePlan — form submission records tradition decisions (declined_asks)', () => {
  const jain = () => ({
    base_diet: 'vegetarian', religious_overlay: 'jain', confirmed_profiles: ['vegetarian'],
    declined_asks: [],
  });

  it('keeping a variance point checked records it as decided', () => {
    const allChecked = [...CATEGORIES.jain.variancePoints];
    const payload = { screen1Checked: [], variance: { tradition: 'jain', ids: allChecked } };
    const plan = computePlan(jain(), sanitizePayload(jain(), heldIds(jain()), payload));
    expect(plan.fields.declined_asks).toEqual(expect.arrayContaining(['onion', 'garlic', 'potato']));
  });

  it('unchecking (allowing) a point keeps it OUT of declined_asks', () => {
    const kept = CATEGORIES.jain.variancePoints.filter((t) => t !== 'onion');
    const payload = { screen1Checked: [], variance: { tradition: 'jain', ids: kept } };
    const plan = computePlan(jain(), sanitizePayload(jain(), heldIds(jain()), payload));
    expect(plan.fields.declined_asks).not.toContain('onion');
    // ...and it is an allow override instead, which suppresses the ask its own way.
    expect((plan.fields.ingredient_overrides || []).some((o) => o.tag === 'onion' && o.action === 'allow')).toBe(true);
  });

  it('re-checking a previously-allowed point moves it from allow back to decided', () => {
    const allowedFirst = {
      ...jain(),
      ingredient_overrides: [{ tag: 'onion', action: 'allow', source: 'select_form' }],
      declined_asks: [],
    };
    const allChecked = [...CATEGORIES.jain.variancePoints];
    const payload = { screen1Checked: [], variance: { tradition: 'jain', ids: allChecked } };
    const plan = computePlan(allowedFirst, sanitizePayload(allowedFirst, heldIds(allowedFirst), payload));
    expect(plan.fields.declined_asks).toContain('onion');
    expect((plan.fields.ingredient_overrides || []).some((o) => o.tag === 'onion' && o.action === 'allow')).toBe(false);
  });

  it('does not touch declined_asks when there is no variance submission', () => {
    const plan = computePlan(jain(), sanitizePayload(jain(), heldIds(jain()), { screen1Checked: [] }));
    expect(plan.fields.declined_asks).toBeUndefined();
  });

  it('preserves declined_asks the user already had for other asks', () => {
    const withPrior = { ...jain(), declined_asks: ['some_category'] };
    const allChecked = [...CATEGORIES.jain.variancePoints];
    const payload = { screen1Checked: [], variance: { tradition: 'jain', ids: allChecked } };
    const plan = computePlan(withPrior, sanitizePayload(withPrior, heldIds(withPrior), payload));
    expect(plan.fields.declined_asks).toContain('some_category');
    expect(plan.fields.declined_asks).toContain('onion');
  });
});
