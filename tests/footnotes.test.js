// ============================================
// footnotes.test.js — the FOOTNOTE tier, end to end: watchlist shape →
// collectFootnotes → renderFootnotes → the assembled message.
//
// The tier's entire promise is "mentioned, never deciding." Two things could
// break it silently, so both are pinned here rather than left to review:
//   1. a footnote tag gaining a `category`, which makes it verdict-bearing
//      (restrictions derive violatingTags from category);
//   2. the footnote line displacing or outranking something that matters —
//      the ❌, the allergy self-check, the ask.
// ============================================
import { describe, it, expect } from 'vitest';
import { evaluateVerdict } from '../src/verdict-eval.js';
import { renderVerdict, renderWhyExplanation, renderIngredientList, renderFootnotes } from '../src/verdict.js';
import { TAG_LIST, TAGS, TIERS } from '../src/watchlist.js';

const ing = (name, tag, source = 'dictionary', confidence = 1) => ({ name, tag, confidence, source, conflict: false });
const restriction = (category, label, violatingTags) => ({ category, label, violatingTags });
const profile = (label, restrictions, overrides = {}) => ({
  hasProfile: true, profileLabel: label, restrictions, overrides,
});

describe('watchlist — the FOOTNOTE tier invariant', () => {
  // The one that actually matters. `category: []` is the safety guarantee, not
  // the tier name: give a dye a category and it starts producing ❌ on a large
  // share of US packaged food, and nothing in the render path would object.
  it('EVERY footnote tag has an empty category', () => {
    const offenders = TAG_LIST
      .filter((t) => t.tier === TIERS.FOOTNOTE)
      .filter((t) => (t.category || []).length)
      .map((t) => t.id);
    expect(offenders).toEqual([]);
  });

  it('every declared footnoteGroup has a label to render with', () => {
    // A group with no entry in FOOTNOTE_GROUP_LABEL renders as a bare name —
    // not a crash, but silently not what the author intended.
    const grouped = TAG_LIST.filter((t) => t.tier === TIERS.FOOTNOTE && t.footnoteGroup);
    for (const t of grouped) {
      const line = renderFootnotes([{ name: 'x', tag: t.id, group: t.footnoteGroup }]);
      expect(line, t.id).toMatch(/\(.+\)$/);
    }
  });

  it('palm oil is NOT grouped with the seed oils — it is a fruit oil', () => {
    expect(TAGS.palm_oil.tier).toBe(TIERS.FOOTNOTE);
    expect(TAGS.palm_oil.footnoteGroup).toBeUndefined();
  });

  it('"soybean oil" still resolves to the soy ALLERGEN, not a seed-oil footnote', () => {
    // Containment matching means a seed_oil_soybean tag would steal this
    // string from the zero-false-negative tier. There must be no such tag.
    expect(TAG_LIST.some((t) => t.id === 'seed_oil_soybean')).toBe(false);
    expect(TAGS.soy.aliases).toContain('soybean oil');
  });
});

describe('collectFootnotes', () => {
  it('collects footnote hits alongside a normal verdict', () => {
    const out = evaluateVerdict(
      [ing('Sugar', null), ing('Red 40', 'dye_red_40'), ing('Canola Oil', 'seed_oil_canola')],
      profile('Vegetarian', [restriction('vegetarian', 'Vegetarian', ['gelatin'])])
    );
    expect(out.verdict).toBe('safe');
    expect(out.footnotes.map((f) => f.tag)).toEqual(['dye_red_40', 'seed_oil_canola']);
  });

  it('does not change the verdict — a footnote can never make a product not-safe', () => {
    const dyesOnly = [ing('Red 40', 'dye_red_40'), ing('Yellow 5', 'dye_yellow_5'), ing('Palm Oil', 'palm_oil')];
    const withDiet = evaluateVerdict(dyesOnly, profile('Vegan', [restriction('vegan', 'Vegan', ['gelatin', 'milk_solids'])]));
    expect(withDiet.verdict).toBe('safe');
    expect(withDiet.footnotes).toHaveLength(3);

    const noDiet = evaluateVerdict(dyesOnly, null);
    expect(noDiet.vegCall.verdict).toBe('safe');
    expect(noDiet.footnotes).toHaveLength(3);
  });

  it('reports one entry per TAG, not per mention', () => {
    const out = evaluateVerdict(
      [ing('Palm Oil', 'palm_oil'), ing('Palm Kernel Oil', 'palm_oil')],
      null
    );
    expect(out.footnotes).toHaveLength(1);
  });

  it('drops a LOW-CONFIDENCE model guess — the line must not print an invention', () => {
    const out = evaluateVerdict(
      [ing('Vegetable Oil', 'seed_oil_canola', 'model', 0.4)],
      null
    );
    expect(out.footnotes).toEqual([]);
  });

  it('keeps a confident model tag', () => {
    const out = evaluateVerdict(
      [ing('Rapeseed Oil', 'seed_oil_canola', 'model', 0.95)],
      null
    );
    expect(out.footnotes).toHaveLength(1);
  });

  it('is identical across profiles — no restriction or override touches it', () => {
    const items = [ing('Red 40', 'dye_red_40')];
    const bare = evaluateVerdict(items, null).footnotes;
    const vegan = evaluateVerdict(items, profile('Vegan', [restriction('vegan', 'Vegan', ['milk_solids'])])).footnotes;
    // An override naming the tag directly must not suppress it either.
    const overridden = evaluateVerdict(
      items,
      profile('Vegan', [restriction('vegan', 'Vegan', ['milk_solids'])], { dye_red_40: 'allow' })
    ).footnotes;
    expect(vegan).toEqual(bare);
    expect(overridden).toEqual(bare);
  });
});

describe('renderFootnotes', () => {
  it('returns null when there is nothing to say', () => {
    expect(renderFootnotes([])).toBeNull();
    expect(renderFootnotes(null)).toBeNull();
    expect(renderFootnotes(undefined)).toBeNull();
  });

  it('collapses a group into one phrase and pluralizes it', () => {
    const line = renderFootnotes([
      { name: 'Red 40', tag: 'dye_red_40', group: 'color' },
      { name: 'Yellow 5', tag: 'dye_yellow_5', group: 'color' },
    ]);
    expect(line).toBe('🧾 Worth knowing: Red 40, Yellow 5 (color additives)');
  });

  it('uses the singular when a group has one member', () => {
    expect(renderFootnotes([{ name: 'Canola Oil', tag: 'seed_oil_canola', group: 'seed_oil' }]))
      .toBe('🧾 Worth knowing: Canola Oil (seed oil)');
  });

  it('renders an ungrouped tag as its bare name — no invented label', () => {
    expect(renderFootnotes([{ name: 'Palm Oil', tag: 'palm_oil', group: null }]))
      .toBe('🧾 Worth knowing: Palm Oil');
  });

  it('never merges two ungrouped tags under one label', () => {
    const line = renderFootnotes([
      { name: 'Palm Oil', tag: 'palm_oil', group: null },
      { name: 'Vanilla Extract', tag: 'alcohol', group: null },
    ]);
    expect(line).toBe('🧾 Worth knowing: Palm Oil · Vanilla Extract');
  });

  it('drops a sub-ingredient gloss, keeps a short alias', () => {
    expect(renderFootnotes([{ name: 'Palm Oil (fully refined, bleached, deodorized)', tag: 'palm_oil', group: null }]))
      .toBe('🧾 Worth knowing: Palm Oil');
  });

  it('caps the line and says so', () => {
    const many = ['dye_red_40', 'dye_red_3', 'dye_yellow_5', 'dye_yellow_6', 'dye_blue_1', 'dye_blue_2', 'dye_green_3']
      .map((tag, i) => ({ name: `Dye ${i}`, tag, group: 'color' }));
    const line = renderFootnotes(many);
    expect(line).toContain('and more');
    expect(line).not.toContain('Dye 6');
  });

  it('makes no health claim and carries no verdict symbol', () => {
    const line = renderFootnotes([{ name: 'Red 40', tag: 'dye_red_40', group: 'color' }]);
    for (const sym of ['❌', '⚠️', '✅', '❓', '🚫']) expect(line).not.toContain(sym);
    expect(line).not.toMatch(/avoid|unhealthy|harmful|bad|risk/i);
  });
});

describe('the footnote moved out of the verdict and onto the list ask', () => {
  // §3.5: the footnote is trivia — true, unactionable, and it fired even on a
  // ❌ the reader had already been told to put down. The verdict keeps only
  // what answers "should I buy this"; Explain more is where someone asked for
  // everything, so that is where everything goes.
  // Footnotes live with the ingredient list, not the explanation: "Worth
  // knowing: Red 40" is a fact about the packet, which is what that ask is
  // for. §7.1's Explain more is one recap line and at most two sections.
  const why = (evald, name) => renderIngredientList({
    evald, explained: [{ name: 'Red 40', tag: 'dye_red_40', violates: null, overridden: false, alwaysWarn: false, source: 'dictionary' }],
    productName: name,
  });

  it('is absent from a ✅ verdict, and present under Explain more', () => {
    const evald = evaluateVerdict(
      [ing('Sugar', null), ing('Red 40', 'dye_red_40')],
      profile('Vegetarian', [restriction('vegetarian', 'Vegetarian', ['gelatin'])])
    );
    expect(renderVerdict({ ...evald, productName: 'Fruit Snacks' }))
      .toBe("Fruit Snacks\n✅ You're good");
    expect(why(evald, 'Fruit Snacks')).toContain('🧾 Worth knowing: Red 40 (color additive)');
  });

  it('never displaces the ❌ or its reason', () => {
    const evald = evaluateVerdict(
      [ing('Gelatin', 'gelatin'), ing('Red 40', 'dye_red_40')],
      profile('Vegetarian', [restriction('vegetarian', 'Vegetarian', ['gelatin'])])
    );
    const msg = renderVerdict({ ...evald, productName: 'Gummies' });
    expect(msg).toContain('Gummies\n❌ Better skip this');
    expect(msg).toContain('Has Gelatin — made from animal bones and skin.');
    expect(msg).not.toContain('Worth knowing');
  });

  it('sits last under Explain more, below the reasoning and the rules', () => {
    const evald = evaluateVerdict(
      [ing('Gelatin', 'gelatin'), ing('Red 40', 'dye_red_40')],
      profile('Vegetarian', [restriction('vegetarian', 'Vegetarian', ['gelatin'])])
    );
    const msg = why(evald, 'Gummies');
    expect(msg.indexOf('🧾 Worth knowing:')).toBeGreaterThan(msg.indexOf('*Everything in it*'));
  });

  it('is absent entirely when the label has no footnote ingredient', () => {
    const evald = evaluateVerdict([ing('Sugar', null), ing('Salt', null)], null);
    expect(why(evald, 'Salted Sugar')).not.toContain('Worth knowing');
  });

  it('renders fine for a caller that passes no footnotes at all', () => {
    // A stale cached verdict, or the "why" snapshot path — both predate this
    // field and must still render rather than throw.
    const msg = renderVerdict({ mode: 'verdict', verdict: 'safe', productName: 'Old Cache', profileLabel: 'Vegetarian' });
    expect(msg).toContain("Old Cache\n✅ You're good");
    expect(msg).not.toContain('Worth knowing');
  });
});


// ============================================
// The disclosure-mode veg call, found on staging 2026-08-09.
//
// The bug: this call had two states and matched only on vegStatus === ANIMAL,
// so a POSSIBLY_ANIMAL ingredient fell through to `safe` — and `safe` renders
// as the affirmative "✅ Vegetarian", not as "nothing disqualifying found".
// Verdict mode returned ❓ for the identical tag. Same evaluator, two answers,
// decided by whether the user happened to have set a diet.
//
// Disclosure mode is what every user sees BEFORE they tell us anything, so it
// was the more-travelled path carrying the wrong answer.
// ============================================
describe('disclosure veg call — the third state', () => {
  const uncertainTags = ['emulsifier_471_472', 'l_cysteine'];

  it('returns ❓, not ✅, for a possibly-animal vegetarian-category tag', () => {
    for (const tag of uncertainTags) {
      const out = evaluateVerdict([ing('mono- and diglycerides', tag)], null);
      expect(out.vegCall.verdict, tag).toBe('uncertain');
      expect(out.vegCall.deciding.name, tag).toBe('mono- and diglycerides');
    }
  });

  it('agrees with verdict mode on the same ingredient — the contradiction is gone', () => {
    const items = [ing('mono- and diglycerides', 'emulsifier_471_472')];
    const withDiet = evaluateVerdict(items, profile('Vegetarian', [
      restriction('vegetarian', 'Vegetarian', ['gelatin', 'emulsifier_471_472']),
    ]));
    const noDiet = evaluateVerdict(items, null);
    expect(withDiet.verdict).toBe('uncertain');
    expect(noDiet.vegCall.verdict).toBe('uncertain');
  });

  it('a HARD violator still outranks an uncertain one', () => {
    const out = evaluateVerdict(
      [ing('mono- and diglycerides', 'emulsifier_471_472'), ing('gelatin', 'gelatin')],
      null
    );
    expect(out.vegCall.verdict).toBe('not_safe');
    expect(out.vegCall.deciding.name).toBe('gelatin');
  });

  it('leaves a genuinely clean product alone', () => {
    const out = evaluateVerdict([ing('sugar', null), ing('milk', 'milk_solids')], null);
    expect(out.vegCall.verdict).toBe('safe');
  });

  it('renders ❓ with a self-contained reason, never a bare shrug', () => {
    const out = evaluateVerdict([ing('mono- and diglycerides', 'emulsifier_471_472')], null);
    const msg = renderVerdict({ ...out, productName: 'Sandwich Bread' });
    expect(msg).toContain('Sandwich Bread');
    expect(msg).toContain('Might not be vegetarian.');
    expect(msg).toContain("the label doesn't say");
    expect(msg).not.toContain('_Vegetarian_');
  });

  it('does not repeat the deciding ingredient in the notable list', () => {
    const out = evaluateVerdict([ing('L-cysteine', 'l_cysteine')], null);
    expect(out.notable.map((n) => n.name)).not.toContain('L-cysteine');
  });

  it('"why" explains the ❓ instead of claiming nothing was found', async () => {
    const { renderWhyExplanation } = await import('../src/verdict.js');
    const { explainIngredients } = await import('../src/verdict-eval.js');
    const items = [ing('mono- and diglycerides', 'emulsifier_471_472')];
    const evald = evaluateVerdict(items, null);
    const why = renderWhyExplanation({
      evald, explained: explainIngredients(items, null), productName: 'Bread', profileLabel: null,
    });
    expect(why).not.toContain('Nothing here breaks vegetarian');
    expect(why).toContain("could come from plants or animals, and the label doesn't say");
  });
});
