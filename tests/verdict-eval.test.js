// ============================================
// verdict-eval.test.js — pure-logic tests for the verdict brain
// (PRD P1-22, P1-23, P1-24, P1-45, P1-82). Also exercises the full
// evaluate → renderVerdict pipeline on a couple of cases.
// ============================================
import { describe, it, expect } from 'vitest';
import { evaluateVerdict, explainIngredients, currentUncertain } from '../src/verdict-eval.js';
import { renderVerdict } from '../src/verdict.js';

// Helpers to build the input contracts tersely.
const ing = (name, tag, source = 'dictionary', confidence = 1) => ({ name, tag, confidence, source, conflict: false });
const restriction = (category, label, violatingTags) => ({ category, label, violatingTags });
const profile = (label, restrictions, overrides = {}) => ({
  hasProfile: true, profileLabel: label, restrictions, overrides,
});

describe('evaluateVerdict — disclosure mode (no diet)', () => {
  it('names the veg violator on line 1 and discloses other notables (P1-22)', () => {
    const out = evaluateVerdict(
      [ing('gelatin', 'gelatin'), ing('maida', 'wheat'), ing('sugar', null)],
      null
    );
    expect(out.mode).toBe('disclosure');
    // `tag` carried so the renderer can reach the gloss — disclosure mode is
    // the audience least served by a bare "(animal-derived)".
    expect(out.vegCall).toEqual({ verdict: 'not_safe', deciding: { name: 'gelatin', tag: 'gelatin', detail: 'animal-derived' }, weakSource: false });
    expect(out.notable).toContainEqual({ category: 'gluten_free', name: 'maida' });
    expect(out.profileLabel).toBeNull();
  });

  it('a clean vegetarian product gets a safe veg call, no false NOT-SAFE', () => {
    const out = evaluateVerdict([ing('milk', 'milk_solids'), ing('salt', null)], null);
    expect(out.vegCall.verdict).toBe('safe');
    expect(out.notable).toContainEqual({ category: 'dairy_free', name: 'milk' });
  });

  // Live bug, 2026-08-22: a Brave-web-sourced scan of "Wally and Whiz Pink
  // Grapefruit" (label unreadable, weakSource) reported "🍽 Tradition: has
  // Powdered sugar — some traditions avoid this." Claude's own extraction
  // had paired the display name "Powdered sugar" with a guessed `potato` tag
  // while parsing messy web-search text — a low-confidence, model-sourced
  // mismatch, the same shape isUncertainOnly already exists to catch. The
  // notable-collection loop just had no gate at all, unlike its two
  // neighbours (vegViolator/vegUncertain right above it, and
  // collectFootnotes) which both already check it.
  // Each test below includes a confident onion+garlic pair alongside the
  // ingredient under test, so the scan satisfies scanSuggestsTradition and
  // the ONLY thing being isolated is the isUncertainOnly confidence gate —
  // see the "scanSuggestsTradition gate" describe block further down for
  // the SEPARATE gate this scan-level signal enforces.
  const alliums = [ing('onion powder', 'onion'), ing('garlic powder', 'garlic')];

  it('a low-confidence MODEL tag does not appear in the notable/Worth-knowing list', () => {
    const guess = ing('Powdered sugar', 'potato', 'model', 0.5);
    const out = evaluateVerdict([...alliums, guess, ing('sugar', null)], null);
    expect(out.notable).not.toContainEqual(expect.objectContaining({ name: 'Powdered sugar' }));
  });

  it('a CONFIDENT model tag still surfaces in notable — the gate is about certainty, not source', () => {
    // potato tagged by the MODEL at high confidence — isUncertainOnly's
    // confidence bar applies (potato is RELIGIOUS tier, not allergy-tier),
    // matching the "CONFIDENT non-allergen model tag" cases already proven
    // for the veg call earlier in this file.
    // Potato listed FIRST so it wins the first-hit dedup slot (verdict-eval.js
    // keeps only the first ingredient per notable category, in scan order) —
    // that is what proves THIS ingredient, not onion/garlic, was accepted.
    const confident = ing('aloo', 'potato', 'model', 0.9);
    const out = evaluateVerdict([confident, ...alliums, ing('sugar', null)], null);
    expect(out.notable).toContainEqual({ category: 'onion_garlic_potato', name: 'aloo' });
  });

  it('a genuine dictionary hit is untouched by the gate', () => {
    const out = evaluateVerdict([...alliums, ing('aloo', 'potato'), ing('sugar', null)], null);
    expect(out.notable).toContainEqual(expect.objectContaining({ category: 'onion_garlic_potato' }));
  });

  // 2026-08-22 — disclosure mode (no diet set) is what every user sees BEFORE
  // telling us anything, and it had NO way to honor a printed label claim: a
  // "Vegan" pack with an ambiguous mono-/diglyceride still got a hedged veg
  // call even with the word printed on the front. This is what
  // opts.resolvedSafe on evaluateDisclosure fixes.
  it('opts.resolvedSafe clears a possibly-animal ingredient the same way it does in verdict mode', () => {
    const ambiguous = ing('mono- and diglycerides', 'emulsifier_471_472', 'dictionary');
    const uncleared = evaluateVerdict([ambiguous, ing('sugar', null)], null);
    expect(uncleared.vegCall.verdict).toBe('uncertain');

    const cleared = evaluateVerdict([ambiguous, ing('sugar', null)], null, {
      resolvedSafe: new Set(['emulsifier_471_472']),
    });
    expect(cleared.vegCall.verdict).toBe('safe');
  });

  it('resolvedSafe cannot clear an actual violator — upgrade-only, never from a hard hit', () => {
    const out = evaluateVerdict([ing('gelatin', 'gelatin')], null, {
      resolvedSafe: new Set(['gelatin']),
    });
    expect(out.vegCall.verdict).toBe('not_safe');
  });

  it('surfaces cross-contamination as a caution and flags allergy self-check (P1-13, P1-29b)', () => {
    const out = evaluateVerdict(
      [ing('may contain tree nuts', 'cross_contamination:tree_nut')],
      null
    );
    // `tag` is the SUBJECT tag ('tree_nut', not 'cross_contamination:tree_nut')
    // — added 2026-07-27 so renderVerdict can tell which allergens an
    // interactive ask already covers. Nothing renders it.
    expect(out.cautions).toEqual([{ name: 'may contain tree nuts', detail: 'shared facility', tag: 'tree_nut' }]);
    expect(out.hasAllergyTag).toBe(true);
  });

  // 2026-08-22 — the third and most consequential sibling found in the sweep
  // after the "Powdered sugar"/potato mismatch. `cautions` bypasses BOTH the
  // notable-loop and allergenMap gates fixed above via an unconditional
  // merge in evaluateWithProfile, so a MODEL-hallucinated pairing of some
  // ordinary ingredient's name with a real `cross_contamination:*` tag id
  // would have stated "may contain traces of peanut" as fact with zero
  // confidence check — the same shape as the live bug, but landing as a
  // cross-contamination warning instead of a tradition trivia line.
  it('a MODEL-tagged cross-contamination guess is held back — cross_contamination is allergy-tier, always uncertain from a model source', () => {
    const guess = ing('Sea salt', 'cross_contamination:peanut', 'model', 0.95);
    const out = evaluateVerdict([guess], null);
    expect(out.cautions).toEqual([]);
  });

  // notableGroup (tag.notableGroup, not tag.category) restores a shared
  // "Onion/Garlic/Potato" disclosure bullet for a no-diet-set user, without
  // making onion/garlic/potato a real selectable CATEGORIES entry the way
  // 'nong' used to be (2026-07-23, NONG retirement).
  //
  // Gated on scanSuggestsTradition (2026-08-22, live bug — the SAME scan as
  // the isUncertainOnly finding above, a second real bug on one report). A
  // lone onion, garlic, or potato used to print "🍽 Tradition: has X — some
  // traditions avoid this" on its own — but tradition-ask.js's own rule
  // (2026-07-28, Parth) is explicit that a single one of these "tells you
  // nothing about the person," which is exactly why the ASK requires
  // onion+garlic+a rootish marker before it fires. This bullet is the same
  // claim in statement form, and had no such gate: any one of the three,
  // alone, was always enough. These three tests now prove the FULL trigger
  // is required — a bare hit does nothing, and the combination does.
  it('a LONE onion does NOT surface the Tradition bullet', () => {
    const out = evaluateVerdict([ing('onion powder', 'onion')], null);
    expect(out.notable).not.toContainEqual(expect.objectContaining({ category: 'onion_garlic_potato' }));
  });

  it('a LONE potato does NOT surface the Tradition bullet — the exact live bug', () => {
    const out = evaluateVerdict([ing('aloo', 'potato')], null);
    expect(out.notable).not.toContainEqual(expect.objectContaining({ category: 'onion_garlic_potato' }));
  });

  it('onion + garlic ALONE, with no rootish marker, still does not surface it', () => {
    const out = evaluateVerdict([ing('onion powder', 'onion'), ing('garlic powder', 'garlic')], null);
    expect(out.notable).not.toContainEqual(expect.objectContaining({ category: 'onion_garlic_potato' }));
  });

  it('onion + garlic + potato TOGETHER surfaces the shared bullet, naming the first hit', () => {
    const out = evaluateVerdict(
      [ing('onion powder', 'onion'), ing('garlic powder', 'garlic'), ing('aloo', 'potato')], null
    );
    const hits = out.notable.filter((n) => n.category === 'onion_garlic_potato');
    expect(hits).toHaveLength(1);
    expect(hits[0].name).toBe('onion powder');
  });
});

describe('evaluateVerdict — verdict mode', () => {
  const veganTags = ['gelatin', 'milk_solids', 'egg', 'honey'];

  it('❌ names the ingredient AND the restriction it violates (P1-23)', () => {
    const out = evaluateVerdict(
      [ing('gelatin', 'gelatin'), ing('sugar', null)],
      profile('Vegan', [restriction('vegan', 'Vegan', veganTags)])
    );
    expect(out.verdict).toBe('not_safe');
    // `source` carried through so the renderer can say "Might have" for a
    // model guess instead of asserting "Contains" (2026-08-12).
    expect(out.deciding).toEqual({ name: 'gelatin', tag: 'gelatin', detail: 'animal-derived', violates: 'Vegan', source: 'dictionary', ruleId: 'category:vegan' });
  });

  it('milk violates a Vegan profile', () => {
    const out = evaluateVerdict(
      [ing('milk solids', 'milk_solids')],
      profile('Vegan', [restriction('vegan', 'Vegan', veganTags)])
    );
    expect(out.verdict).toBe('not_safe');
    expect(out.deciding.violates).toBe('Vegan');
  });

  it('an ingredient_override "allow" beats the template → safe (P1-46)', () => {
    const out = evaluateVerdict(
      [ing('potato starch', 'root_veg')],
      profile('Jain (Strict)', [restriction('jain', 'Jain', ['root_veg', 'onion', 'garlic'])], { root_veg: 'allow' })
    );
    expect(out.verdict).toBe('safe');
  });

  it('a CONFIDENT non-allergen model tag CAN drive a hard ❌ (refined P1-82)', () => {
    // gelatin is a religious-tier (non-allergen) tag; a high-confidence model
    // tag on it is trusted to drive a verdict (the model knows its dietary sense).
    const out = evaluateVerdict(
      [ing('fish-derived gelatine', 'gelatin', 'model', 0.95)],
      profile('Vegan', [restriction('vegan', 'Vegan', ['gelatin'])])
    );
    expect(out.verdict).toBe('not_safe');
    expect(out.deciding.violates).toBe('Vegan');
  });

  it('a LOW-confidence non-allergen model tag stays at ❓ (refined P1-82)', () => {
    const out = evaluateVerdict(
      [ing('some novel emulsifier', 'gelatin', 'model', 0.5)],
      profile('Vegan', [restriction('vegan', 'Vegan', ['gelatin'])])
    );
    expect(out.verdict).toBe('uncertain');
    expect(out.uncertain.reason).toContain('some novel emulsifier');
  });

  // Live bug, 2026-08-21: found sweeping for every remaining raw `.name`
  // interpolation after fixing the same class of bug in whySection and
  // uncertainReason's gloss branch. This is a THIRD, gloss-less sibling
  // neither fix touched — `reason` is rendered verbatim by uncertainReason
  // whenever the tag has no gloss (most tags don't), so a compound
  // ingredient's raw, comma-bearing parenthetical rode straight into "Why
  // I'm not sure" uncut.
  it('a compound ingredient name is trimmed in the uncertain reason, not embedded raw', () => {
    const out = evaluateVerdict(
      [ing('Cheddar Cheese Blend (Cultured Milk, Whey, Buttermilk, Salt, Enzymes)', 'gelatin', 'model', 0.5)],
      profile('Vegan', [restriction('vegan', 'Vegan', ['gelatin'])])
    );
    expect(out.verdict).toBe('uncertain');
    expect(out.uncertain.reason).toContain('Cheddar Cheese Blend');
    expect(out.uncertain.reason).not.toContain('Cultured Milk, Whey');
  });

  // ── An ambiguity on a DECLARED ALLERGY is ❌, never ❓ (2026-08-12) ──────────
  // Supersedes the old "an ALLERGEN model tag ALWAYS stays at ❓" test, which
  // asserted the opposite. That rule was written to stop a model GUESS asserting
  // a hard verdict; the guess is still not trusted, but the resolution moved
  // from "ask the user" to "say skip". "Your call" is not a question a
  // peanut-allergic person can safely be handed.
  it('a model-guessed allergen on a DECLARED allergy is a hard ❌, not ❓', () => {
    const out = evaluateVerdict(
      [ing('groundnut extract', 'peanut', 'model', 0.99)],
      profile('Peanut allergy', [restriction('peanut', 'Peanut allergy', ['peanut'])])
    );
    expect(out.verdict).toBe('not_safe');
    expect(out.deciding.name).toBe('groundnut extract');
    expect(out.deciding.violates).toBe('Peanut allergy');
  });

  it('escalates at LOW model confidence too — unsure means skip', () => {
    const out = evaluateVerdict(
      [ing('mystery nut paste', 'peanut', 'model', 0.3)],
      profile('Peanut allergy', [restriction('peanut', 'Peanut allergy', ['peanut'])])
    );
    expect(out.verdict).toBe('not_safe');
  });

  it('escalates a possibly-animal ambiguity too, not just a model guess', () => {
    // The OTHER route into ❓ — vegStatus POSSIBLY_ANIMAL, dictionary-sourced.
    // The gate is on the restriction, so how we became unsure is irrelevant.
    //
    // Synthetic pairing on purpose: no POSSIBLY_ANIMAL tag currently carries an
    // allergy category, so this combination can't arise from a real profile
    // today. It's here so the gate stays honest if one ever is added (an
    // ambiguous "vegetable oil — may be groundnut" is exactly that shape), and
    // so nobody narrows the check to `source === 'model'` later.
    const out = evaluateVerdict(
      [ing('E471', 'emulsifier_471_472')],
      profile('Peanut allergy', [restriction('peanut', 'Peanut allergy', ['emulsifier_471_472'])])
    );
    expect(out.verdict).toBe('not_safe');
  });

  it('does NOT escalate the same tag when the user has no allergy rule for it', () => {
    // Identical ingredient, non-allergy restriction: still ❓. The escalation is
    // gated on the restriction, so a vegan does not inherit allergy strictness.
    const out = evaluateVerdict(
      [ing('groundnut extract', 'peanut', 'model', 0.99)],
      profile('Vegan', [restriction('vegan', 'Vegan', ['peanut'])])
    );
    expect(out.verdict).toBe('uncertain');
  });

  it('does NOT escalate a diet category that merely looks allergy-shaped', () => {
    // dairy_free/eggless/gluten_free can't distinguish an allergy from a diet —
    // a vegan and a dairy-allergic user hold the identical category — so they
    // stay on the ❓ path rather than silently hardening for everyone.
    const out = evaluateVerdict(
      [ing('unspecified milk derivative', 'milk_solids', 'model', 0.4)],
      profile('Dairy-free', [restriction('dairy_free', 'Dairy-free', ['milk_solids'])])
    );
    expect(out.verdict).toBe('uncertain');
  });

  it('a dictionary-confirmed allergen is still ❌ (regression)', () => {
    const out = evaluateVerdict(
      [ing('peanut oil', 'peanut')],
      profile('Peanut allergy', [restriction('peanut', 'Peanut allergy', ['peanut'])])
    );
    expect(out.verdict).toBe('not_safe');
  });

  it('an override still clears an allergy ambiguity (escalation runs after overrides)', () => {
    const out = evaluateVerdict(
      [ing('groundnut extract', 'peanut', 'model', 0.99)],
      profile('Peanut allergy', [restriction('peanut', 'Peanut allergy', ['peanut'])], { peanut: 'allow' })
    );
    expect(out.verdict).toBe('safe');
  });

  it('a possibly-animal tag (E471) reaches ❓, not ❌ (P1-24)', () => {
    const out = evaluateVerdict(
      [ing('E471', 'emulsifier_471_472')],
      profile('Halal', [restriction('halal', 'Halal', ['emulsifier_471_472', 'pork', 'alcohol'])])
    );
    expect(out.verdict).toBe('uncertain');
  });

  it('uncertain result exposes tag/category/source for the auto-lookup caller (item 2)', () => {
    const out = evaluateVerdict(
      [ing('E471', 'emulsifier_471_472')],
      profile('Vegan', [restriction('vegan', 'Vegan', ['emulsifier_471_472'])])
    );
    expect(out.uncertain.tag).toBe('emulsifier_471_472');
    expect(out.uncertain.category).toBe('vegan');
    expect(out.uncertain.source).toBe('dictionary');
  });

  it('opts.resolvedSafe clears a possibly-animal tag from both hard and uncertain consideration (item 2)', () => {
    const out = evaluateVerdict(
      [ing('E471', 'emulsifier_471_472')],
      profile('Vegan', [restriction('vegan', 'Vegan', ['emulsifier_471_472'])]),
      { resolvedSafe: new Set(['emulsifier_471_472']) }
    );
    expect(out.verdict).toBe('safe');
  });

  // INGREDIENT_ENGINE_SPEC.md build step 7 (2026-08-15) — kimchi is
  // POSSIBLY_ANIMAL, same pattern as E471 above, not routed to
  // fish_derivatives (ALLERGY tier, hard ❌). A bare "Kimchi" with no
  // other clues on the label is genuinely uncertain — plenty of kimchi is
  // vegan — so this must land on ❓, never a false-certain ❌ and never a
  // silent ✅ (the exact trap §3.3 exists to stop).
  it('bare "Kimchi" with no other clues reaches ❓ for a vegan profile, not ❌ or ✅', () => {
    const out = evaluateVerdict(
      [ing('Kimchi', 'kimchi')],
      profile('Vegan', [restriction('vegan', 'Vegan', ['kimchi'])])
    );
    expect(out.verdict).toBe('uncertain');
  });

  it('a Jain profile also reaches ❓ on bare kimchi, via the base-diet vegetarian restriction (kimchi carries no jain category of its own)', () => {
    const out = evaluateVerdict(
      [ing('Kimchi', 'kimchi')],
      profile('Jain', [
        restriction('vegetarian', 'Vegetarian', ['kimchi']),
        restriction('jain', 'Jain', ['onion', 'garlic']),
      ])
    );
    expect(out.verdict).toBe('uncertain');
  });

  // Both resolved the same day build step 7 flagged them, once Parth
  // confirmed they count as Jain — proving the resolution end-to-end
  // through evaluateVerdict, not just alias resolution.
  it('tapioca/cassava is a hard ❌ for a Jain profile (root vegetable, resolved open question 1)', () => {
    const out = evaluateVerdict(
      [ing('Tapioca Starch', 'other_root_veg')],
      profile('Jain', [restriction('jain', 'Jain', ['other_root_veg', 'onion', 'garlic'])])
    );
    expect(out.verdict).toBe('not_safe');
  });

  it('xanthan gum is a hard ❌ for a Jain profile (bacterial fermentation, resolved open question 2)', () => {
    const out = evaluateVerdict(
      [ing('Xanthan Gum', 'yeast_fermented')],
      profile('Jain', [restriction('jain', 'Jain', ['yeast_fermented', 'onion', 'garlic'])])
    );
    expect(out.verdict).toBe('not_safe');
  });

  it('guar gum stays safe for a Jain profile — not a fermentation product, correctly excluded', () => {
    const out = evaluateVerdict(
      [ing('Guar Gum', 'natural_gums')],
      profile('Jain', [restriction('jain', 'Jain', ['yeast_fermented', 'onion', 'garlic'])])
    );
    expect(out.verdict).toBe('safe');
  });

  it('opts.resolvedSafe on one tag does not suppress a separate hard hit (item 2 upgrade-only)', () => {
    const out = evaluateVerdict(
      [ing('E471', 'emulsifier_471_472'), ing('gelatin', 'gelatin')],
      profile('Vegan', [restriction('vegan', 'Vegan', ['emulsifier_471_472', 'gelatin'])]),
      { resolvedSafe: new Set(['emulsifier_471_472']) }
    );
    expect(out.verdict).toBe('not_safe');
    expect(out.deciding.name).toBe('gelatin');
  });

  it('a hard hit outranks an uncertain hit for the verdict', () => {
    const out = evaluateVerdict(
      [ing('E471', 'emulsifier_471_472'), ing('pork', 'pork')],
      profile('Halal', [restriction('halal', 'Halal', ['emulsifier_471_472', 'pork', 'alcohol'])])
    );
    expect(out.verdict).toBe('not_safe');
    expect(out.deciding.name).toBe('pork');
  });

  it('nothing violating → safe', () => {
    const out = evaluateVerdict(
      [ing('sugar', null), ing('salt', null)],
      profile('Vegan', [restriction('vegan', 'Vegan', veganTags)])
    );
    expect(out.verdict).toBe('safe');
    expect(out.deciding).toBeNull();
  });

  it('cross-contamination still warns even on an otherwise-safe verdict (P1-13)', () => {
    const out = evaluateVerdict(
      [ing('sugar', null), ing('may contain peanuts', 'cross_contamination:peanut')],
      profile('Vegan', [restriction('vegan', 'Vegan', veganTags)])
    );
    expect(out.verdict).toBe('safe');
    expect(out.cautions).toHaveLength(1);
    expect(out.hasAllergyTag).toBe(true);
  });

  // 2026-07-25: "Why?" in the redesigned verdict now names EVERY violating
  // ingredient, not just the first — `deciding` stays single (other callers
  // need exactly one tag), but `violations` carries the full list.
  it('violations lists EVERY hard-hit ingredient, not just the first (deciding stays the first, for back-compat callers)', () => {
    const out = evaluateVerdict(
      [ing('gelatin', 'gelatin'), ing('milk solids', 'milk_solids')],
      profile('Vegan', [restriction('vegan', 'Vegan', veganTags)])
    );
    expect(out.deciding.name).toBe('gelatin');
    expect(out.violations.map((v) => v.name)).toEqual(['gelatin', 'milk solids']);
    expect(out.violations.every((v) => v.violates === 'Vegan')).toBe(true);
  });

  // 2026-07-25 live-testing follow-up: a confirmed Peanut-allergy user
  // scanning peanuts saw "Dry Roasted Peanuts" in BOTH Why? and Note —
  // redundant, since the main verdict already catches anything the user
  // confirmed. `allergens` now excludes any tag already covered by a
  // confirmed restriction; a genuinely OTHER allergy-tier ingredient (one
  // the user never told us about) still gets named, and cross-contamination
  // cautions are never filtered (P1-13: always-warn, regardless of profile).
  it('allergens excludes tags already covered by a confirmed restriction, but keeps other allergy-tier ingredients and cross-contamination cautions', () => {
    const out = evaluateVerdict(
      [
        ing('peanut butter', 'peanut'), // already a confirmed restriction — excluded
        ing('sesame seeds', 'sesame'), // allergy-tier, NOT confirmed — kept
        ing('sesame seeds', 'sesame'), // duplicate name — deduped
        ing('may contain tree nuts', 'cross_contamination:tree_nut'), // caution — always kept
      ],
      profile('Peanut allergy', [restriction('peanut', 'Peanut allergy', ['peanut'])])
    );
    expect(out.allergens).toEqual([
      { name: 'sesame seeds', detail: null, tag: 'sesame' },
      { name: 'may contain tree nuts', detail: 'shared facility', tag: 'tree_nut' },
    ]);
  });

  // Sibling of the disclosure-mode notable-list bug (2026-08-22) — the
  // verdict-mode "Note" line (allergens) makes the same kind of flat factual
  // claim off the same collection pattern, and had the identical missing
  // gate. A model-sourced allergy-tier tag is ALWAYS isUncertainOnly
  // (zero-false-negative rule, regardless of confidence), so this stops any
  // unconfirmed allergy guess from being stated here as a fact.
  it('a MODEL-sourced allergy-tier tag does not appear in the "Note" allergens list', () => {
    const out = evaluateVerdict(
      [ing('vegetable protein', 'peanut', 'model', 0.95)],
      profile('Vegan', [restriction('vegan', 'Vegan', veganTags)])
    );
    expect(out.allergens).toEqual([]);
  });

  it('a MODEL-tagged cross-contamination guess does not reach "Note" either — the caution-merge bypass', () => {
    // Verdict-mode sibling of the disclosure-mode cautions fix: `cautions`
    // merges into `allergens` unconditionally after the gated first pass, so
    // this proves the merge itself is now clean, not just collectCautions.
    const guess = ing('Sea salt', 'cross_contamination:peanut', 'model', 0.95);
    const out = evaluateVerdict([guess], profile('Vegan', [restriction('vegan', 'Vegan', veganTags)]));
    expect(out.allergens).toEqual([]);
  });

  it('allergens is empty when nothing allergy-tier is present', () => {
    const out = evaluateVerdict(
      [ing('sugar', null)],
      profile('Vegan', [restriction('vegan', 'Vegan', veganTags)])
    );
    expect(out.allergens).toEqual([]);
  });
});

describe('evaluate → renderVerdict pipeline', () => {
  it('vegan + gelatin renders the full P1-23 message', () => {
    const evald = evaluateVerdict(
      [ing('gelatin', 'gelatin')],
      profile('Vegan', [restriction('vegan', 'Vegan', ['gelatin'])])
    );
    const msg = renderVerdict({ ...evald, productName: 'Gummy Bears', hint: 'Reply "why" for details' });
    expect(msg.split('\n').slice(0,2).join('\n')).toBe('*Gummy Bears*\n*❌ Better skip this*');
    // The gloss replaces the bare detail: "animal-derived" restates what ❌
    // already implied, the gloss says the thing the reader didn't know.
    expect(msg).toContain('Has gelatin — made from animal bones and skin.');
  });

  it('fresh user + gelatin+wheat renders the disclosure message (F2 acceptance)', () => {
    const evald = evaluateVerdict(
      [ing('gelatin', 'gelatin'), ing('maida', 'wheat')],
      null
    );
    const msg = renderVerdict({ ...evald, productName: 'Mystery Snack' });
    expect(msg.split('\n')[0]).toBe('*Mystery Snack*');
    expect(msg).toContain('Not vegetarian. Has');
    // The gloss replaces the bare detail: "animal-derived" restates what ❌
    // already implied, the gloss says the thing the reader didn't know.
    expect(msg).toContain('Not vegetarian. Has gelatin — made from animal bones and skin.');
    // Named by CATEGORY now, not by the raw ingredient name — cold start
    // joined verdict mode's own 2026-08-12 fix in the 2026-08-17
    // §Worth-knowing rework (see verdict.js's disclosureWorthKnowingRows).
    expect(msg).toContain('🚩 _Allergy_: contains gluten.');
  });
});

describe('explainIngredients (P1-25 "why" breakdown)', () => {
  const veganTags = ['gelatin', 'milk_solids', 'egg', 'honey'];

  it('marks the violating ingredient, leaves the rest unflagged', () => {
    const out = explainIngredients(
      [ing('gelatin', 'gelatin'), ing('sugar', null)],
      profile('Vegan', [restriction('vegan', 'Vegan', veganTags)])
    );
    expect(out).toEqual([
      { name: 'gelatin', tag: 'gelatin', violates: 'Vegan', overridden: false, alwaysWarn: false, source: 'dictionary' },
      { name: 'sugar', tag: null, violates: null, overridden: false, alwaysWarn: false, source: 'dictionary' },
    ]);
  });

  it('marks an overridden ingredient as overridden, not violating', () => {
    const out = explainIngredients(
      [ing('potato starch', 'root_veg')],
      profile('Jain (Strict)', [restriction('jain', 'Jain', ['root_veg'])], { root_veg: 'allow' })
    );
    expect(out[0].violates).toBeNull();
    expect(out[0].overridden).toBe(true);
  });

  it('marks cross-contamination as alwaysWarn regardless of profile', () => {
    const out = explainIngredients(
      [ing('may contain peanuts', 'cross_contamination:peanut')],
      profile('Vegan', [restriction('vegan', 'Vegan', veganTags)])
    );
    expect(out[0].alwaysWarn).toBe(true);
  });

  it('null profile (disclosure mode) never marks anything as violating', () => {
    const out = explainIngredients([ing('gelatin', 'gelatin')], null);
    expect(out[0].violates).toBeNull();
  });
});

// ── ruleId on each violation (migration 023) ─────────────────────────────────
// The seam that lets rebuild-food.js check rule_first_hit_baseline without
// re-deriving profiles.js's tag:/category: convention a second time. Two
// different prefixes meet here: a restriction's OWN `category` field uses
// `tag:x` for a personal tag rule and the bare category id for a confirmed
// category — profile-edit.js's rule ids use the opposite shape, a bare tag id
// and a `category:`-prefixed id. This is the one place that translates.
describe('violations carry a ruleId (migration 023)', () => {
  it('a personal TAG rule (restriction.category = "tag:x") becomes the bare id', () => {
    const out = evaluateVerdict(
      [ing('lactose', 'lactose')],
      profile('Lactose', [restriction('tag:lactose', 'lactose', ['lactose'])])
    );
    expect(out.deciding.ruleId).toBe('lactose');
  });

  it('a confirmed CATEGORY (restriction.category = bare id) gets the category: prefix', () => {
    const out = evaluateVerdict(
      [ing('peanut oil', 'peanut')],
      profile('Peanut allergy', [restriction('peanut', 'Peanut allergy', ['peanut'])])
    );
    expect(out.deciding.ruleId).toBe('category:peanut');
  });

  it('every named violation carries its own ruleId, not just `deciding`', () => {
    const out = evaluateVerdict(
      [ing('egg', 'egg'), ing('gelatin', 'gelatin')],
      profile('Vegan', [restriction('vegan', 'Vegan', ['egg', 'gelatin'])])
    );
    expect(out.violations.map((v) => v.ruleId)).toEqual(['category:vegan', 'category:vegan']);
  });
});

// ── allergens dedupe by TAG, not raw name (2026-08-12 live bug) ─────────────
// The same allergen printed under two different label strings — a standalone
// "Soy Lecithin" AND "Chocolate Chips (... Soy Lecithin ...)" — used to count
// as two entries, because the map was keyed on the raw name. One allergen is
// one fact regardless of how many places on the label spell it out (same
// reasoning collectFootnotes already applies to footnote tags).
describe('allergens dedupe by subject tag (2026-08-12)', () => {
  it('collapses two differently-worded mentions of the same allergen into one', () => {
    const out = evaluateVerdict(
      [ing('Soy Lecithin', 'soy'), ing('Chocolate Chips (Sugar, Soy Lecithin)', 'soy')],
      profile('Vegan', [restriction('vegan', 'Vegan', ['gelatin'])])
    );
    expect(out.allergens).toHaveLength(1);
    expect(out.allergens[0].name).toBe('Soy Lecithin');
  });

  it('still keeps genuinely different allergens apart', () => {
    const out = evaluateVerdict(
      [ing('Soy Lecithin', 'soy'), ing('Whey Protein', 'whey_casein')],
      profile('Vegan', [restriction('vegan', 'Vegan', ['gelatin'])])
    );
    expect(out.allergens.map((a) => a.tag)).toEqual(['soy', 'whey_casein']);
  });
});

// currentUncertain (2026-08-22) — the one thing rebuild-food.js's label-claim
// loop needs from either mode, read from whichever field shape produced it.
// Built because the loop originally read `evald.uncertain` directly, which
// silently did nothing for disclosure mode (no `.uncertain` field there —
// its one uncertain fact lives at `.vegCall`), leaving a "Vegan"-labelled
// product still hedged for any user with no diet set.
describe('currentUncertain', () => {
  it('reads verdict mode\'s uncertain field', () => {
    const restr = profile('Gluten-free', [restriction('gluten_free', 'Gluten-free', ['wheat', 'barley', 'rye'])]);
    const gf = evaluateVerdict([ing('modified starch', 'wheat', 'model', 0.5), ing('sugar', null)], restr);
    expect(gf.verdict).toBe('uncertain');
    expect(currentUncertain(gf)).toEqual({ tag: 'wheat', category: 'gluten_free', name: 'modified starch', source: 'model' });
  });

  it('reads disclosure mode\'s vegCall field, hardcoding category to vegetarian', () => {
    const out = evaluateVerdict([ing('mono- and diglycerides', 'emulsifier_471_472'), ing('sugar', null)], null);
    expect(out.mode).toBe('disclosure');
    expect(out.vegCall.verdict).toBe('uncertain');
    expect(currentUncertain(out)).toEqual({
      tag: 'emulsifier_471_472', category: 'vegetarian', name: 'mono- and diglycerides', source: 'dictionary',
    });
  });

  // 2026-08-22, second gap: rebuild-food.js's OFF-corroboration lookup
  // (resolveUncertainVeganStatus) gates on `u.source === 'dictionary'`, and
  // disclosure mode's `vegCall.deciding` never carried a `source` at all until
  // now — so that lookup silently never fired for a no-profile scan, even
  // though it fires for the identical ambiguity in verdict mode.
  it('carries source through for disclosure mode too, so the OFF-lookup gate can see it', () => {
    const dictionary = evaluateVerdict([ing('mono- and diglycerides', 'emulsifier_471_472', 'dictionary')], null);
    expect(currentUncertain(dictionary).source).toBe('dictionary');

    const modelGuess = evaluateVerdict([ing('vegetable protein', 'emulsifier_471_472', 'model', 0.5)], null);
    expect(currentUncertain(modelGuess)?.source).toBe('model');
  });

  it('is null when there is no uncertain fact at all', () => {
    expect(currentUncertain(evaluateVerdict([ing('salt', null)], null))).toBeNull();
    expect(currentUncertain(evaluateVerdict([ing('gelatin', 'gelatin')], null))).toBeNull();
  });

  it('is null for the weakSource/coverageInsufficient uncertain varieties in both modes — no specific ingredient to resolve', () => {
    expect(currentUncertain(evaluateVerdict([ing('salt', null)], null, { weakSource: true }))).toBeNull();
    const restr = profile('Vegan', [restriction('vegan', 'Vegan', ['gelatin'])]);
    expect(currentUncertain(evaluateVerdict([ing('salt', null)], restr, { coverageInsufficient: true }))).toBeNull();
  });

  it('handles a null evald without throwing', () => {
    expect(currentUncertain(null)).toBeNull();
    expect(currentUncertain(undefined)).toBeNull();
  });
});
