// ============================================
// footnotes.test.js — the FOOTNOTE tier, end to end: watchlist shape →
// collectFootnotes → footnoteAside → the assembled message.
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
import { renderVerdict, footnoteAside } from '../src/verdict.js';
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
    //
    // seed_oil carries a trailing fact clause since 2026-08-14 (FOOTNOTE_FACT)
    // — the pattern below accepts an optional ", <fact>" before the period so
    // this stays a general shape check rather than special-casing one group.
    const grouped = TAG_LIST.filter((t) => t.tier === TIERS.FOOTNOTE && t.footnoteGroup);
    for (const t of grouped) {
      const line = footnoteAside([{ name: 'x', tag: t.id, group: t.footnoteGroup }]);
      expect(line, t.id).toMatch(/^this has an? .+ — x(, .+)?\.$/);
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

  // Live bug, 2026-08-21: corn starch showed up in the verdict's "🧾 Also
  // in here" row on every scan that had it — too common/benign to be
  // "worth knowing" (live report: "who cares?"). Removed from footnote
  // tier entirely (no tier at all now, see watchlist.js's own comment);
  // collectFootnotes gates purely on tier === FOOTNOTE, so this alone is
  // enough to drop it from the footnote row for good.
  it('corn starch never appears in footnotes — removed from the tier, too common to be "worth knowing"', () => {
    const out = evaluateVerdict([ing('Corn Starch', 'corn_starch')], null);
    expect(out.footnotes).toEqual([]);
  });
});

describe('footnoteAside — the clause, not the old 🧾 line', () => {
  it('returns null when there is nothing to say', () => {
    expect(footnoteAside([])).toBeNull();
    expect(footnoteAside(null)).toBeNull();
    expect(footnoteAside(undefined)).toBeNull();
  });

  it('is a lowercase clause with no glyph — the caller supplies "Btw, "', () => {
    // Same contract as btwNutritionLine, because they compete for one slot
    // and renderVerdict must not care which one it got.
    const line = footnoteAside([{ name: 'Red 40', tag: 'dye_red_40', group: 'color' }]);
    expect(line).toBe('this has a color additive — Red 40.');
    expect(line).not.toContain('🧾');
  });

  it('collapses a group into one phrase and pluralizes it', () => {
    expect(footnoteAside([
      { name: 'Red 40', tag: 'dye_red_40', group: 'color' },
      { name: 'Yellow 5', tag: 'dye_yellow_5', group: 'color' },
    ])).toBe('this has color additives — Red 40 and Yellow 5.');
  });

  it('gets the article right on a vowel', () => {
    expect(footnoteAside([{ name: 'BHA', tag: 'anti_bha', group: 'antioxidant' }]))
      .toBe('this has an antioxidant — BHA.');
  });

  it('uses an em-dash, so a name that carries its own brackets does not nest', () => {
    // "(Red 40 and Tartrazine (Yellow 5))" was the real output of the first
    // cut — shortNotableName KEEPS a short parenthetical alias on purpose.
    const line = footnoteAside([
      { name: 'Tartrazine (Yellow 5)', tag: 'dye_yellow_5', group: 'color' },
    ]);
    expect(line).toBe('this has a color additive — Tartrazine (Yellow 5).');
  });

  it('renders an ungrouped tag as its bare name — no invented label', () => {
    expect(footnoteAside([{ name: 'Palm Oil', tag: 'palm_oil', group: null }]))
      .toBe('this has Palm Oil — high in saturated fat.');
  });

  // Live bug, 2026-08-22: "Also in here: Coconut oil" named the ingredient
  // and said nothing about why it's worth knowing — unlike palm_oil/seed_oil
  // just above, this tag had no FOOTNOTE_FACT at all. Fixed alongside its
  // two stable-fat siblings and the other easy, already-stated-elsewhere
  // facts found in the same sweep (omega-3, trans fat, jaggery). Every
  // wording is copied verbatim from panel-facts.js's own fact for the same
  // tag, so the quick verdict and the Explain More panel never disagree.
  it('coconut/olive/avocado oil get the same "good fat" fact as their Explain More panel entry', () => {
    expect(footnoteAside([{ name: 'Coconut Oil', tag: 'coconut_oil', group: null }]))
      .toBe('this has Coconut Oil — a good fat, not a refined seed oil.');
    expect(footnoteAside([{ name: 'Olive Oil', tag: 'olive_oil', group: null }]))
      .toBe('this has Olive Oil — a good fat, not a refined seed oil.');
    expect(footnoteAside([{ name: 'Avocado Oil', tag: 'avocado_oil', group: null }]))
      .toBe('this has Avocado Oil — a good fat, not a refined seed oil.');
  });

  it('flaxseed/chia get the same omega-3 fact as FAT-OMEGA3', () => {
    expect(footnoteAside([{ name: 'Flaxseed', tag: 'flaxseed', group: null }]))
      .toBe('this has Flaxseed — a source of omega-3.');
    expect(footnoteAside([{ name: 'Chia Seeds', tag: 'chia', group: null }]))
      .toBe('this has Chia Seeds — a source of omega-3.');
  });

  it('vanaspati/interesterified fat get the same trans-fat fact as FAT-TRANS', () => {
    expect(footnoteAside([{ name: 'Vanaspati', tag: 'vanaspati', group: null }]))
      .toBe('this has Vanaspati — trans fat, the worst kind.');
    expect(footnoteAside([{ name: 'Interesterified Fat', tag: 'interesterified_fat', group: null }]))
      .toBe('this has Interesterified Fat — trans fat, the worst kind.');
  });

  it('jaggery gets the same "still sugar" fact as SUGAR-OK', () => {
    expect(footnoteAside([{ name: 'Jaggery', tag: 'traditional_sugar', group: null }]))
      .toBe('this has Jaggery — still sugar.');
  });

  it('drops a sub-ingredient gloss, keeps a short alias', () => {
    expect(footnoteAside([{ name: 'Palm Oil (fully refined, bleached, deodorized)', tag: 'palm_oil', group: null }]))
      .toBe('this has Palm Oil — high in saturated fat.');
  });

  // "and more", not "and N more" (2026-08-17) — unified with the ❌ reason
  // line and the Allergy row, all of which now share one cap (2) and one
  // tail phrase across the whole message.
  it('names at most two, then says "and more"', () => {
    const many = ['dye_red_40', 'dye_red_3', 'dye_yellow_5', 'dye_yellow_6']
      .map((tag, i) => ({ name: `Dye ${i}`, tag, group: 'color' }));
    expect(footnoteAside(many)).toBe('this has color additives — Dye 0, Dye 1, and more.');
  });

  it('picks ONE group — the ranked one, not the first seen', () => {
    // One aside slot, so one group. A preservative is on most of the aisle;
    // a color is the thing people scan a label for.
    const line = footnoteAside([
      { name: 'Sodium Benzoate', tag: 'pres_benzoate', group: 'preservative' },
      { name: 'Red 40', tag: 'dye_red_40', group: 'color' },
    ]);
    expect(line).toBe('this has a color additive — Red 40.');
    expect(line).not.toContain('Benzoate');
  });

  it('ranks palm oil above an antioxidant despite carrying no group', () => {
    expect(footnoteAside([
      { name: 'BHA', tag: 'anti_bha', group: 'antioxidant' },
      { name: 'Palm Oil', tag: 'palm_oil', group: null },
    ])).toBe('this has Palm Oil — high in saturated fat.');
  });

  it('softens a SHOUTED name but keeps a real additive code', () => {
    // 19 of 345 real Indian products in the backtest print "REFINED PALM OIL".
    // The old 🧾 line got away with caps because it was openly a transcription;
    // inside a sentence they read as shouting.
    expect(footnoteAside([{ name: 'REFINED PALM OIL', tag: 'palm_oil', group: null }]))
      .toBe('this has Refined Palm Oil — high in saturated fat.');
    expect(footnoteAside([{ name: 'INS 471', tag: 'dye_red_40', group: 'color' }]))
      .toBe('this has a color additive — INS 471.');
    expect(footnoteAside([{ name: 'BHA', tag: 'anti_bha', group: 'antioxidant' }]))
      .toBe('this has an antioxidant — BHA.');
  });

  it('refuses a batch-code legend that is sitting in the ingredient list', () => {
    // Verbatim from a real product. The old line was bounded by COUNT and
    // never by length, so it rendered all 140 characters of this.
    const junk = 'MATCH THE SYMBOL (^ OR AA WITH THE LAST CHARACTER OF BATCH NUMBER WHEREIN A DENOTES REFINED PALMOLEIN AND AA DENOTES REFINED RICE BRAN OIL.';
    expect(footnoteAside([{ name: junk, tag: 'palm_oil', group: null }])).toBeNull();
    // …and it falls through to the next group rather than going silent.
    expect(footnoteAside([
      { name: junk, tag: 'palm_oil', group: null },
      { name: 'Red 40', tag: 'dye_red_40', group: 'color' },
    ])).toBe('this has a color additive — Red 40.');
  });

  it('names the thing when the packet does not — keeping the packet\'s words', () => {
    // 30 of 345 sample products list palm oil under a name that never says
    // "palm": the aside said "this has Edible Vegetable Oil", which is true
    // and tells the reader nothing.
    expect(footnoteAside([{ name: 'Edible Vegetable Oil', tag: 'palm_oil', group: null }]))
      .toBe('this has palm oil — high in saturated fat, listed as "Edible Vegetable Oil".');
    expect(footnoteAside([{ name: 'Vanilla Extract', tag: 'alcohol', group: null }]))
      .toBe('this has alcohol, listed as "Vanilla Extract".');
  });

  it('does not stutter when the packet already said it', () => {
    expect(footnoteAside([{ name: 'Refined Palm Oil', tag: 'palm_oil', group: null }]))
      .toBe('this has Refined Palm Oil — high in saturated fat.');
  });

  // footnoteLabel extended to more ungrouped tags (2026-08-17) — same fix as
  // palm_oil/alcohol above, applied to every tag whose `phrase` was a real
  // category abstraction (not just a synonym of its own single alias) but
  // had never been wired to footnoteLabel. Live miss that started this:
  // "Also in here: Quinoa Crisps." said nothing about why quinoa was worth
  // mentioning at all.
  it('names the category for tags whose packet wording says nothing on its own', () => {
    expect(footnoteAside([{ name: 'Quinoa Crisps', tag: 'whole_grains_misc', group: null }]))
      .toBe('this has a whole grain, listed as "Quinoa Crisps".');
    expect(footnoteAside([{ name: 'Chicory Root Fiber', tag: 'pseudo_fibre_filler', group: null }]))
      .toBe('this has a fibre supplement, listed as "Chicory Root Fiber".');
    expect(footnoteAside([{ name: 'Kala Namak', tag: 'kala_namak', group: null }]))
      .toBe('this has black salt, listed as "Kala Namak".');
    // vanaspati now also carries a FOOTNOTE_FACT (2026-08-22 sweep) — the
    // "listed as" clause and the fact clause compose, they don't compete.
    expect(footnoteAside([{ name: 'Vegetable Ghee', tag: 'vanaspati', group: null }]))
      .toBe('this has vanaspati — trans fat, the worst kind, listed as "Vegetable Ghee".');
    expect(footnoteAside([{ name: 'Guar Gum', tag: 'natural_gums', group: null }]))
      .toBe('this has a thickening gum, listed as "Guar Gum".');
  });

  // These four already solved "the packet prints the long chemical name" for
  // the SPINE via aliasPlainNames (buildSpine, elsewhere in verdict.js) — but
  // the footnote aside is a completely separate render path that only reads
  // footnoteLabel, so the same long names still leaked through here
  // unabridged until this same pass added it.
  it('uses the short acronym already established for the spine, here too', () => {
    expect(footnoteAside([{ name: 'Polyglycerol Polyricinoleate', tag: 'pgpr', group: null }]))
      .toBe('this has PGPR, listed as "Polyglycerol Polyricinoleate".');
    expect(footnoteAside([{ name: 'Carboxymethylcellulose', tag: 'cmc', group: null }]))
      .toBe('this has CMC, listed as "Carboxymethylcellulose".');
    expect(footnoteAside([{ name: 'Sodium Stearoyl Lactylate', tag: 'ssl', group: null }]))
      .toBe('this has SSL, listed as "Sodium Stearoyl Lactylate".');
    expect(footnoteAside([{ name: 'Tertiary Butylhydroquinone', tag: 'tbhq', group: null }]))
      .toBe('this has TBHQ, listed as "Tertiary Butylhydroquinone".');
  });

  it('still does not stutter on any of the newly-labelled tags when the packet already used the plain word', () => {
    expect(footnoteAside([{ name: 'Black Salt', tag: 'kala_namak', group: null }]))
      .toBe('this has Black Salt.');
    expect(footnoteAside([{ name: 'PGPR', tag: 'pgpr', group: null }]))
      .toBe('this has PGPR.');
  });

  it('drops a "name" that is just the group word, British spelling included', () => {
    // Three real products list the additive CLASS as the ingredient, giving
    // "a color additive — Colours".
    expect(footnoteAside([{ name: 'Colours', tag: 'dye_red_40', group: 'color' }])).toBeNull();
    expect(footnoteAside([
      { name: 'Colours', tag: 'dye_red_40', group: 'color' },
      { name: 'Palm Oil', tag: 'palm_oil', group: null },
    ])).toBe('this has Palm Oil — high in saturated fat.');
    // But a class name that carries the actual code still says something.
    expect(footnoteAside([{ name: 'Preservative (INS 211)', tag: 'pres_benzoate', group: 'preservative' }]))
      .toBe('this has a preservative — Preservative (INS 211).');
  });

  it('makes no health claim and carries no verdict symbol', () => {
    const line = footnoteAside([{ name: 'Red 40', tag: 'dye_red_40', group: 'color' }]);
    for (const sym of ['❌', '⚠️', '✅', '❓', '🚫']) expect(line).not.toContain(sym);
    expect(line).not.toMatch(/avoid|unhealthy|harmful|bad|risk/i);
  });
});

describe('the footnote gets its own row — 🧾 _Also in here_ (§Worth-knowing rework, 2026-08-17)', () => {
  // §3.5 (2026-08-12) took it off the verdict as its own 🧾 line and folded it
  // into the ONE `Btw,` slot, sharing with nutrition and losing to it, ✅-only.
  // This rework (docs/PLAN_VERDICT_ROWS_2026-08-17.md §5) gives it its own row
  // back — the exact home the original 🧾 line had — under the `*Worth
  // knowing*` header, and reverses the ✅-only gate: it now fires on every
  // state, same reasoning already applied twice to the nutrition Wellness row
  // (❌ on 2026-08-14, ❓ on 2026-08-16).
  it('appears on a ✅ as its own row, alongside the header', () => {
    const evald = evaluateVerdict(
      [ing('Sugar', null), ing('Red 40', 'dye_red_40')],
      profile('Vegetarian', [restriction('vegetarian', 'Vegetarian', ['gelatin'])])
    );
    expect(renderVerdict({ ...evald, productName: 'Fruit Snacks' })).toBe(
      "*Fruit Snacks*\n*✅ Fits your rules*\n\n*Worth knowing*\n🧾 _Also in here_: a color additive — Red 40."
    );
  });

  it('never displaces the ❌ or its reason, but no longer stays off it either', () => {
    const evald = evaluateVerdict(
      [ing('Gelatin', 'gelatin'), ing('Red 40', 'dye_red_40')],
      profile('Vegetarian', [restriction('vegetarian', 'Vegetarian', ['gelatin'])])
    );
    const msg = renderVerdict({ ...evald, productName: 'Gummies' });
    expect(msg).toContain('*Gummies*\n*❌ Better skip this*');
    expect(msg).toContain('Has Gelatin — made from animal bones and skin.');
    // Reversed: the footnote now DOES show on a ❌, as its own row.
    expect(msg).toContain('🧾 _Also in here_: a color additive — Red 40.');
  });

  it('shares the block with Wellness — both can show at once, not one or the other', () => {
    // Previously "yields the slot to the nutrition line": Wellness and the
    // footnote competed for one shared slot, nutrition winning. They are
    // separate rows now, so both fire together.
    const evald = evaluateVerdict([ing('Red 40', 'dye_red_40')], null);
    const msg = renderVerdict({ ...evald, productName: 'Fruit Snacks', btw: 'over half of this is sugar.' });
    expect(msg).toContain('💡 _Wellness_: over half of this is sugar.');
    expect(msg).toContain('🧾 _Also in here_: a color additive — Red 40.');
  });

  it('shows on cold start too — it needs no profile', () => {
    const evald = evaluateVerdict([ing('Sugar', null), ing('Red 40', 'dye_red_40')], null);
    expect(renderVerdict({ ...evald, productName: 'Fruit Snacks' }))
      .toContain('🧾 _Also in here_: a color additive — Red 40.');
  });
});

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
    const { renderExplainMorePanel } = await import('../src/verdict.js');
    const { computePanelFacts } = await import('../src/panel-facts.js');
    const { explainIngredients } = await import('../src/verdict-eval.js');
    const items = [ing('mono- and diglycerides', 'emulsifier_471_472')];
    const evald = evaluateVerdict(items, null);
    const panel = computePanelFacts({ ingredients: items, nutriments: {} });
    const why = renderExplainMorePanel({
      evald, panel, ingredients: items, explained: explainIngredients(items, null), productName: 'Bread', profileLabel: null,
    });
    expect(why).not.toContain('Nothing here breaks vegetarian');
    expect(why).toContain("could come from plants or animals, and the label doesn't say");
  });
});
