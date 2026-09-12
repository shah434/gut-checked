import { describe, it, expect } from 'vitest';
import { buildScreen1Rows } from '../src/select-form.js';
import { CATEGORIES } from '../src/watchlist.js';
import {
  sanitizePayload, computePlan, buildConfirmDialog, buildConfirmationMessage,
  verifyWrittenRow,
} from '../src/select-apply.js';
import { findVariancePointToAsk } from '../src/variance-ask.js';
import { findTriggeredCategory } from '../src/category-ask.js';
import { shouldTryProfileEdit } from '../src/edit-parser.js';
import { loadLedger, readLedger, resetAsk } from '../src/ask-ledger.js';
import { ADD_ASK_KEY } from '../src/rule-add.js';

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
  it('nothing changed reads as "nothing to change", not "All set" — the recovery line must not flip the headline', () => {
    const user = { confirmed_profiles: ['vegetarian', 'peanut'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: ['category:peanut'] }));
    const msg = buildConfirmationMessage(plan);
    expect(msg.headline).toMatch(/Nothing to change/);
    expect(msg.lines).toEqual(['Missed something? Just tell me any time — like "flag sesame".']);
  });

  it('no lines at all when screen 1 was never shown and nothing changed', () => {
    // No held rules, so an empty submission removes nothing — this isolates
    // the "screen 1 invisible" case (a diet-only link) from a removal.
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, [], {}));
    const msg = buildConfirmationMessage(plan);
    expect(msg.headline).toMatch(/Nothing to change/);
    expect(msg.lines).toEqual([]);
  });

  it('the recovery line comes LAST, after the real changes', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: ['category:peanut'] }));
    const msg = buildConfirmationMessage(plan);
    expect(msg.headline).toBe('All set');
    expect(msg.lines[0]).toMatch(/From now on I'll watch for peanut/);
    expect(msg.lines[msg.lines.length - 1]).toMatch(/Missed something\?/);
  });

  // The line names a trigger phrase, so the phrase has to trigger. "flag
  // sesame" routed to NOTHING until edit-parser.js's RE_EDIT_SIGNAL was
  // widened in the same change; this is what stops the copy and the gate
  // from drifting apart.
  it('the phrase the recovery line teaches actually reaches the profile-edit path', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: [] }));
    const line = buildConfirmationMessage(plan).lines.find((l) => /Missed something/.test(l));
    const taught = line.match(/like "([^"]+)"/)[1];
    expect(shouldTryProfileEdit(taught)).toBe(true);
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

  // The diet and the newly-watched rules are one act, so they are one
  // sentence. They used to print as two unrelated announcements about the
  // same thirty seconds of work ("From now on I'll watch for peanut." /
  // "You're Vegan now.").
  it('a diet change and an added rule read as ONE sentence', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: ['category:peanut'], diet: 'Vegan' }));
    const msg = buildConfirmationMessage(plan);
    expect(msg.lines[0]).toBe("You're Vegan now, and I'll watch for peanut too.");
  });

  it('does NOT join when the diet sentence already carries its own skip clause — that produced two "too"s', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: ['category:peanut'], diet: 'Jain' }));
    const msg = buildConfirmationMessage(plan);
    expect(msg.lines[0]).toMatch(/^You're Jain now, so I'll skip .* too\.$/);
    expect(msg.lines[1]).toBe("From now on I'll watch for peanut.");
    expect(msg.lines[0]).not.toMatch(/too,/);
  });

  it('a plain diet change keeps one sentence shape with the overlay branch', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), { screen1Checked: [], diet: 'Vegan' }));
    expect(buildConfirmationMessage(plan).lines[0]).toBe("You're Vegan now.");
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
//
// A first cut of this recorded the decision in declined_asks. That shipped,
// then failed on the actually-reported user, because declined_asks is only a
// legacy migration source: ask-ledger.js's withLegacyDeclines skips folding
// it in whenever ask_state.asks[tag] ALREADY EXISTS — which is true for
// anyone who had been asked contextually even once (exactly who reaches this
// form, since the ask is usually what sends them here). The real mechanism,
// matching pending-registry.js's resolveVariancePick exactly, is
// recordOutcome(ledger, tag, 'accepted') written to ask_state — 'accepted'
// meaning "the question was answered", independent of which way.
describe('computePlan — form submission records tradition decisions in ask_state', () => {
  const jain = () => ({
    base_diet: 'vegetarian', religious_overlay: 'jain', confirmed_profiles: ['vegetarian'],
  });

  // The exact shape of the reported bug: a prior contextual ask already left
  // an ask_state entry for onion (shown once, never answered) before the user
  // ever opened the form. Enough flag_hits that the natural backoff gap would
  // otherwise have re-armed the ask.
  const jainAlreadyAskedAboutOnion = () => ({
    ...jain(),
    ask_state: {
      scans: 20, all_scans: 20, cooldown_until: 0, stopped: false,
      asks: { onion: { shown: 1, at_appearances: 0, at_scan: 1, soft: 0, outcome: null } },
    },
    flag_hits: { onion: 10 },
  });

  it('keeping a variance point checked suppresses the contextual ask for it — the reported case', () => {
    const user = jainAlreadyAskedAboutOnion();
    const allChecked = [...CATEGORIES.jain.variancePoints];
    const payload = { screen1Checked: [], variance: { tradition: 'jain', ids: allChecked } };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), payload));
    const after = { ...user, ...plan.fields };
    expect(findVariancePointToAsk({ deciding: { tag: 'onion' } }, after, loadLedger(after))).toBeNull();
  });

  it('unchecking (allowing) a point ALSO suppresses it, via an override rather than the ledger alone', () => {
    const user = jainAlreadyAskedAboutOnion();
    const kept = CATEGORIES.jain.variancePoints.filter((t) => t !== 'onion');
    const payload = { screen1Checked: [], variance: { tradition: 'jain', ids: kept } };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), payload));
    const after = { ...user, ...plan.fields };
    expect((after.ingredient_overrides || []).some((o) => o.tag === 'onion' && o.action === 'allow')).toBe(true);
    expect(findVariancePointToAsk({ deciding: { tag: 'onion' } }, after, loadLedger(after))).toBeNull();
  });

  it('records the outcome as "accepted", not "declined" — declined would arm the global cooldown', () => {
    // Submitting this form is an engaged, configuring-mood action; it must
    // not read as "leave me alone" and pause unrelated asks for two scans the
    // way an ignored/declined ask does.
    const allChecked = [...CATEGORIES.jain.variancePoints];
    const payload = { screen1Checked: [], variance: { tradition: 'jain', ids: allChecked } };
    const plan = computePlan(jain(), sanitizePayload(jain(), heldIds(jain()), payload));
    expect(plan.fields.ask_state.asks.onion.outcome).toBe('accepted');
    expect(plan.fields.ask_state.cooldown_until).toBe(0);
  });

  it('records every point on the screen, not just the ones that changed from default', () => {
    const allChecked = [...CATEGORIES.jain.variancePoints];
    const payload = { screen1Checked: [], variance: { tradition: 'jain', ids: allChecked } };
    const plan = computePlan(jain(), sanitizePayload(jain(), heldIds(jain()), payload));
    for (const tag of CATEGORIES.jain.variancePoints) {
      expect(plan.fields.ask_state.asks[tag]?.outcome, tag).toBe('accepted');
    }
  });

  it('does not touch ask_state when there is no variance submission and screen 1 was not shown', () => {
    // [] for the shown rows is what select-route.js passes when screen 1 was
    // invisible — nothing was asked on this visit, so nothing is answered.
    const plan = computePlan(jain(), sanitizePayload(jain(), [], { screen1Checked: [] }));
    expect(plan.fields.ask_state).toBeUndefined();
  });

  it('preserves an unrelated ask already recorded in ask_state', () => {
    const withPrior = {
      ...jain(),
      ask_state: {
        scans: 5, all_scans: 5, cooldown_until: 0, stopped: false,
        asks: { some_category: { shown: 1, at_appearances: 0, at_scan: 1, soft: 0, outcome: 'declined' } },
      },
    };
    const allChecked = [...CATEGORIES.jain.variancePoints];
    const payload = { screen1Checked: [], variance: { tradition: 'jain', ids: allChecked } };
    const plan = computePlan(withPrior, sanitizePayload(withPrior, heldIds(withPrior), payload));
    expect(plan.fields.ask_state.asks.some_category.outcome).toBe('declined');
    expect(plan.fields.ask_state.asks.onion.outcome).toBe('accepted');
  });
});

// applySubmit's own ask_state write (an ADD_ASK_KEY reset) must COMPOSE with
// computePlan's variance ledger update, not clobber it — a real bug found in
// the same pass as the recordOutcome fix above. applySubmit itself is
// network-dependent (leaseSession/updateUser/commitSession) and untested
// here, per this file's convention — this pins the pure compose expression
// it uses, taken verbatim from select-apply.js, so a future edit to either
// side can't silently reintroduce the clobber.
describe('applySubmit\'s ask_state compose — pins the fix for the clobber bug', () => {
  it('keeps the variance outcome AND resets ADD_ASK_KEY in the same write', () => {
    const user = {
      base_diet: 'vegetarian', religious_overlay: 'jain', confirmed_profiles: ['vegetarian'],
      ask_state: {
        scans: 5, all_scans: 5, cooldown_until: 0, stopped: false,
        asks: { [ADD_ASK_KEY]: { shown: 2, at_appearances: 0, at_scan: 3, soft: 0, outcome: null } },
      },
    };
    const allChecked = [...CATEGORIES.jain.variancePoints];
    const payload = { screen1Checked: [], variance: { tradition: 'jain', ids: allChecked } };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), payload));

    // Verbatim from applySubmit (select-apply.js).
    const ledger = readLedger(plan.fields.ask_state ? { ask_state: plan.fields.ask_state } : user);
    const withAskState = { ...plan.fields, ask_state: resetAsk(ledger, ADD_ASK_KEY) };

    expect(withAskState.ask_state.asks.onion.outcome).toBe('accepted');
    expect(withAskState.ask_state.asks[ADD_ASK_KEY]).toBeUndefined();
  });

  it('without the fix, the naive readLedger(user)-only compose would have lost the variance outcome', () => {
    // Documents the bug this pins against, rather than just asserting the fix.
    const user = { base_diet: 'vegetarian', religious_overlay: 'jain', confirmed_profiles: ['vegetarian'] };
    const allChecked = [...CATEGORIES.jain.variancePoints];
    const payload = { screen1Checked: [], variance: { tradition: 'jain', ids: allChecked } };
    const plan = computePlan(user, sanitizePayload(user, heldIds(user), payload));

    const naiveLedger = readLedger(user); // the pre-fix version: always from `user`, never `fields`
    const naiveWithAskState = { ...plan.fields, ask_state: resetAsk(naiveLedger, ADD_ASK_KEY) };
    expect(naiveWithAskState.ask_state.asks.onion).toBeUndefined();
  });
});

// An UNCHECKED box on screen 1 is an answer — the same rule the tradition
// screen above has always applied, extended to the screen that was missing
// it. Before this, a user who was shown "Sesame allergy", left it empty and
// submitted got asked "want me to always flag sesame?" on their next label
// with sesame in it.
describe('computePlan — screen 1 silence is an answer', () => {
  const shown = ['category:peanut', 'category:sesame', 'category:egg'];

  it('records an unticked row as answered, so the per-scan ask stops', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, shown, { screen1Checked: ['category:peanut'] }));
    expect(plan.fields.ask_state.asks.sesame.outcome).toBe('accepted');
  });

  it('does NOT record a ticked row — that rule is confirmed, and turning it off later should be askable again', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, shown, { screen1Checked: ['category:peanut'] }));
    expect(plan.fields.ask_state.asks.peanut).toBeUndefined();
  });

  it('records nothing for rows that were never rendered', () => {
    // tree_nut was not on the shown list, so it was never asked and must
    // stay askable.
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, shown, { screen1Checked: [] }));
    expect(plan.fields.ask_state.asks.tree_nut).toBeUndefined();
  });

  it('an unticked "Egg allergy" also answers the eggless ask, which keys on the same ingredient', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, shown, { screen1Checked: [] }));
    expect(plan.fields.ask_state.asks.eggless.outcome).toBe('accepted');
  });

  it('an unticked dairy row does NOT answer the vegan ask — vegan asks about egg and honey too', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, ['category:dairy_free'], { screen1Checked: [] }));
    expect(plan.fields.ask_state.asks.dairy_free.outcome).toBe('accepted');
    expect(plan.fields.ask_state.asks.vegan).toBeUndefined();
    expect(plan.fields.ask_state.asks.vegetarian).toBeUndefined();
  });

  it('uses "accepted", which leaves the global cooldown clear — a form submit is not "leave me alone"', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const plan = computePlan(user, sanitizePayload(user, shown, { screen1Checked: [] }));
    expect(plan.fields.ask_state.cooldown_until).toBe(0);
  });

  it('composes with a tradition submission instead of clobbering it', () => {
    const user = {
      base_diet: 'vegetarian', religious_overlay: 'jain', confirmed_profiles: ['vegetarian'],
    };
    const payload = {
      screen1Checked: [],
      variance: { tradition: 'jain', ids: [...CATEGORIES.jain.variancePoints] },
    };
    const plan = computePlan(user, sanitizePayload(user, shown, payload));
    expect(plan.fields.ask_state.asks.onion.outcome).toBe('accepted');
    expect(plan.fields.ask_state.asks.sesame.outcome).toBe('accepted');
  });
});

// The end-to-end point of the change: the engine that raises the ask must
// actually go quiet afterwards. findTriggeredCategory is the gate.
describe('an unticked allergy box silences the per-scan category ask', () => {
  it('asks before the form, and not after', () => {
    const user = { confirmed_profiles: ['vegetarian'] };
    const profile = { restrictions: [] };
    const flagHits = { sesame: 3 };
    const scanTags = ['sesame'];

    const before = findTriggeredCategory(user, flagHits, profile, scanTags, loadLedger(user));
    expect(before).toBe('sesame');

    const plan = computePlan(
      user,
      sanitizePayload(user, ['category:sesame'], { screen1Checked: [] })
    );
    const after = { ...user, ...plan.fields };
    expect(findTriggeredCategory(after, flagHits, profile, scanTags, loadLedger(after))).toBeNull();
  });
});
