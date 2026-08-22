// ============================================
// rule-add.test.js — the ADD loop (PR 5, 2026-07-27). Mirrors the removal
// loop's shape deliberately; these pin the parts that differ, plus the
// lessons the removal loop already paid for and this must not re-lose.
// ============================================
import { describe, it, expect } from 'vitest';
import { TAGS, TIERS } from '../src/watchlist.js';
import {
  flaggableFromScan, buildAddOffer, buildFormOfferBody, buildAddPicker, matchAddReply,
  ruleIdForTag, humanList, ADD_DONE_ROW_ID, ADD_PICK_TOKEN, ADD_NOT_NOW_TOKEN, tagPhrase } from '../src/rule-add.js';

const ing = (name, tag) => ({ name, tag, confidence: 1, source: 'dictionary' });
const vegUser = (extra = {}) => ({ base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'], ...extra });

describe('flaggableFromScan', () => {
  it('offers the tags this scan found, in label order', () => {
    expect(flaggableFromScan(vegUser(), [
      ing('wheat flour', 'wheat'),
      ing('peanut oil', 'peanut'),
      ing('sesame seeds', 'sesame'),
    ])).toEqual(['wheat', 'peanut', 'sesame']);
  });

  it('dedupes a tag the label names twice', () => {
    expect(flaggableFromScan(vegUser(), [
      ing('wheat flour', 'wheat'), ing('wheat gluten', 'wheat'),
    ])).toEqual(['wheat']);
  });

  it('skips untagged ingredients', () => {
    expect(flaggableFromScan(vegUser(), [ing('salt', null), ing('peanut', 'peanut')]))
      .toEqual(['peanut']);
  });

  it('skips cross-contamination tags — a factory property, not an ingredient rule', () => {
    // The SUBJECT tag is offered separately whenever the label names it
    // directly, so nothing is lost by excluding these.
    expect(flaggableFromScan(vegUser(), [
      ing('may contain peanuts', 'cross_contamination:peanut'),
    ])).toEqual([]);
  });

  it('never offers something the user is already protected from', () => {
    // isRestricted covers the diet template, personal rules and entitled
    // overrides in one call — the same predicate evaluateVerdict uses, so the
    // list can't offer a rule a scan would already have flagged.
    const user = vegUser({ confirmed_profiles: ['vegetarian', 'peanut'] });
    expect(flaggableFromScan(user, [ing('peanut oil', 'peanut'), ing('wheat', 'wheat')]))
      .toEqual(['wheat']);
  });

  it('offers a tag the user explicitly UNflagged, since it no longer protects them', () => {
    const user = vegUser({
      restricted_ingredients: [],
      ingredient_overrides: [{ tag: 'onion', action: 'allow' }],
    });
    expect(flaggableFromScan(user, [ing('onion powder', 'onion')])).toContain('onion');
  });

  it('handles an empty or missing scan', () => {
    expect(flaggableFromScan(vegUser(), [])).toEqual([]);
    expect(flaggableFromScan(vegUser(), null)).toEqual([]);
  });
});

describe('ruleIdForTag', () => {
  it('promotes a declared allergy to its CATEGORY, not the bare tag', () => {
    // Only the category carries the matching cross_contamination trigger —
    // storing the tag let "may contain peanuts" come back safe for a declared
    // peanut allergy.
    expect(ruleIdForTag('peanut')).toBe('category:peanut');
    expect(ruleIdForTag('sesame')).toBe('category:sesame');
  });

  it('leaves an ordinary ingredient tag alone', () => {
    expect(ruleIdForTag('onion')).toBe('onion');
  });
});

describe('buildAddOffer — the opening rung', () => {
  it('names what was found and offers exactly two ways out', () => {
    const offer = buildAddOffer(['peanut', 'wheat', 'sesame']);
    expect(offer.body).toContain('peanut, wheat and sesame');
    expect(offer.buttons.map((b) => b.id)).toEqual([ADD_PICK_TOKEN, ADD_NOT_NOW_TOKEN]);
    for (const b of offer.buttons) expect(b.title.length).toBeLessThanOrEqual(20);
  });

  it('offers NO bulk "flag all" — an allergen set on one label is arbitrary', () => {
    // Nobody is allergic to peanut AND soy AND gluten AND sesame. A bulk
    // button there mostly serves the anxious, and over-flagging is what makes
    // every later scan a ❌ and reads as the app being broken.
    const offer = buildAddOffer(['peanut', 'soy', 'wheat', 'sesame']);
    expect(offer.buttons).toHaveLength(2);
    expect(JSON.stringify(offer.buttons).toLowerCase()).not.toContain('all');
  });

  it('reads correctly for a single ingredient', () => {
    expect(buildAddOffer(['peanut']).body).toContain('Also spotted peanut.');
  });

  it('stays on one line — it rides under a full verdict on a phone', () => {
    // Tightened 2026-08-12 from two paragraphs. The blank line spent a whole
    // screen row on punctuation, and "Want any of these flagged" is just the
    // passive of "flag any".
    const offer = buildAddOffer(['peanut', 'wheat', 'sesame']);
    expect(offer.body).not.toContain('\n');
    expect(offer.body.length).toBeLessThanOrEqual(90);
  });
});

describe('humanList', () => {
  it('joins with commas and a final "and"', () => {
    expect(humanList(['peanut', 'wheat', 'sesame'])).toBe('peanut, wheat and sesame');
    expect(humanList(['peanut', 'wheat'])).toBe('peanut and wheat');
    expect(humanList(['peanut'])).toBe('peanut');
    expect(humanList([])).toBe('');
  });
});

describe('buildAddPicker', () => {
  it('ids each row by its TAG, never a number', () => {
    const { rows } = buildAddPicker(['peanut', 'wheat']);
    expect(rows[0].id).toBe('peanut');
    expect(rows[1].id).toBe('wheat');
    for (const r of rows) expect(r.id).not.toMatch(/^\d+$/);
  });

  it('always carries a Done row so leaving is as cheap as continuing', () => {
    const { rows } = buildAddPicker(['peanut']);
    expect(rows[rows.length - 1].id).toBe(ADD_DONE_ROW_ID);
  });

  it('reads as CONTINUING, not restarting, after a pick', () => {
    // Re-sending the original body verbatim after a tap looks like the tap
    // did nothing.
    const { body } = buildAddPicker(['wheat'], { justFlagged: 'peanut' });
    expect(body).toContain('Flagged peanut');
    expect(body).toContain('Anything else');
  });

  it('respects WhatsApp caps and SAYS SO when truncating', () => {
    const many = ['peanut', 'wheat', 'sesame', 'soy', 'onion', 'garlic', 'potato', 'honey', 'mushroom', 'barley', 'rye'];
    const { rows, tags, body } = buildAddPicker(many);
    expect(rows).toHaveLength(10);                 // 9 + Done
    expect(tags).toHaveLength(9);
    expect(body).toContain('Showing 9 of 11');
    for (const r of rows) {
      expect(r.title.length).toBeLessThanOrEqual(24);
      expect((r.description || '').length).toBeLessThanOrEqual(72);
    }
  });

  it('returns only the tags actually SHOWN — an unseen choice must not resolve', () => {
    const many = Array.from({ length: 11 }, (_, i) => ['peanut', 'wheat', 'sesame', 'soy', 'onion', 'garlic', 'potato', 'honey', 'mushroom', 'barley', 'rye'][i]);
    const { tags } = buildAddPicker(many);
    expect(tags).not.toContain('rye');
    expect(matchAddReply('rye', tags)).toBe(null);
  });
});

describe('matchAddReply', () => {
  const offered = ['peanut', 'wheat', 'sesame'];

  it('resolves a tap (the row id)', () => {
    expect(matchAddReply('peanut', offered)).toBe('peanut');
  });

  it('resolves a typed name, case- and punctuation-insensitively', () => {
    expect(matchAddReply('Peanut', offered)).toBe('peanut');
    expect(matchAddReply(' wheat! ', offered)).toBe('wheat');
  });

  it('resolves the category label a declared allergy is stored under', () => {
    expect(matchAddReply('Peanut allergy', offered)).toBe('peanut');
  });

  it('resolves Done from the row id and from the obvious typed words', () => {
    expect(matchAddReply(ADD_DONE_ROW_ID, offered)).toBe(ADD_DONE_ROW_ID);
    for (const w of ['done', 'Done', "that's all", 'nothing else', 'no thanks']) {
      expect(matchAddReply(w, offered)).toBe(ADD_DONE_ROW_ID);
    }
  });

  it('returns null for anything it cannot place, rather than guessing', () => {
    // Flagging the wrong thing is worse than not understanding.
    expect(matchAddReply('what time is sunset?', offered)).toBe(null);
    expect(matchAddReply('', offered)).toBe(null);
    expect(matchAddReply('peanut', [])).toBe(null);
    expect(matchAddReply('1', offered)).toBe(null);   // no numbers anywhere
  });
});

// ============================================
// Live-testing fixes, 2026-07-27 (Parth, staging).
// ============================================
describe('wheat widens to gluten', () => {
  it('flags the GLUTEN category, not the bare wheat tag', () => {
    // "shouldn't wheat be flagged as gluten?" — yes. wheat lives in
    // category ['gluten_free'], so a bare wheat rule left barley, rye and
    // wheat_starch unprotected. Same failure family as "sensitive to dairy"
    // flagging whey_casein alone.
    expect(ruleIdForTag('wheat')).toBe('category:gluten_free');
    expect(ruleIdForTag('barley')).toBe('category:gluten_free');
    expect(ruleIdForTag('rye')).toBe('category:gluten_free');
  });

  it('does NOT widen a tag with more than one category', () => {
    // milk_solids is ['dairy_free','vegan'] — which one did they mean?
    expect(ruleIdForTag('milk_solids')).toBe('milk_solids');
    expect(ruleIdForTag('whey_casein')).toBe('whey_casein');
  });

  it('NEVER widens a religious tag into setting a tradition', () => {
    // onion is ['jain','baps']. One tap must not enrol someone in a
    // tradition they never claimed — the ALLERGY_ONLY guard is what stops it.
    expect(ruleIdForTag('onion')).toBe('onion');
    expect(ruleIdForTag('garlic')).toBe('garlic');
  });

  it('says out loud what a widened rule also covers', () => {
    const { rows } = buildAddPicker(['wheat']);
    expect(rows[0].title).toBe('Gluten-free');
    expect(rows[0].description).toContain('barley');
    // A row titled "Gluten-free" reached by tapping wheat must not quietly
    // start flagging barley and rye without saying so.
    expect(rows[0].description.length).toBeLessThanOrEqual(72);
  });

  it('a rule covering only its own tag says so plainly', () => {
    const { rows } = buildAddPicker(['onion']);
    expect(rows[0].description).toBe('Always flag onion from now on');
  });
});

describe('buildAddOffer — no repetition with the verdict above it', () => {
  it('drops its own list when the verdict already named some of them', () => {
    // Live: "⚠️ I also found: Peanuts, Wheat Fibre" followed two lines later
    // by "I also spotted peanut, onion, garlic and wheat."
    const offer = buildAddOffer(['peanut', 'onion', 'garlic', 'wheat'], {
      alreadyNamed: ['peanut', 'wheat'],
    });
    expect(offer.body).toBe('Flag any of these for future scans?');
    expect(offer.body).not.toContain('onion');
  });

  it('still enumerates when the verdict named nothing', () => {
    const offer = buildAddOffer(['onion', 'garlic'], { alreadyNamed: [] });
    expect(offer.body).toContain('onion and garlic');
  });

  it('treats a non-overlapping alreadyNamed as no overlap at all', () => {
    const offer = buildAddOffer(['onion', 'garlic'], { alreadyNamed: ['peanut'] });
    expect(offer.body).toContain('onion and garlic');
  });
});

// The select-form CTA's own wording (PRD-select-form.md §10, §10.1) — found
// live (2026-08-14) still sending buildAddOffer's "Also spotted... Flag any
// for future scans?" text under the "Flag and customize" link, when the spec
// calls for "Heads up: ... Want me to flag these from now on?" instead.
//
// Prefixed 🚩 _Allergy_ / 🍽 _Tradition_ (2026-08-17, the §Worth-knowing
// rework) — this was the last surviving "Heads up:" in the app; see
// rule-add.js's own header comment for why it moved to match verdict.js's
// rows rather than being the one place the old wording lingered.
describe('buildFormOfferBody — the select-form CTA\'s own wording', () => {
  it('plain case: "🚩 _Allergy_: has X, Y and Z. Want me to flag these from now on?"', () => {
    expect(buildFormOfferBody(['wheat', 'milk_solids', 'soy']))
      .toBe('🚩 _Allergy_: has wheat, milk solids and soy. Want me to flag these from now on?');
  });

  it('overlap with the verdict\'s own line drops the enumeration, same rule as buildAddOffer', () => {
    expect(buildFormOfferBody(['wheat', 'soy'], { alreadyNamed: ['wheat'] }))
      .toBe('Want me to flag these from now on?');
  });

  it('§10.1 — onion/garlic fold into their own Tradition row, not repeated in the Allergy row', () => {
    const body = buildFormOfferBody(['wheat', 'milk_solids', 'garlic', 'soy', 'onion'], { includeTradition: true });
    expect(body).toBe(
      '🚩 _Allergy_: has wheat, milk solids and soy.\n'
      + '🍽 _Tradition_: has onion and garlic that some traditions avoid. Want me to flag these from now on?'
    );
    // Named once each, not duplicated between the Allergy row and the
    // Tradition row.
    expect(body.match(/onion/g)).toHaveLength(1);
    expect(body.match(/garlic/g)).toHaveLength(1);
  });

  it('§10.1 with nothing else flaggable: the Tradition row stands alone', () => {
    expect(buildFormOfferBody(['onion', 'garlic'], { includeTradition: true }))
      .toBe('🍽 _Tradition_: has onion and garlic that some traditions avoid. Want me to flag these from now on?');
  });

  // Live bug, 2026-08-21: a Wally & Whiz scan (no onion, no garlic — just
  // potato/root veg) got "🚩 _Allergy_: has potato and root vegetables."
  // Potato and root veg are TIERS.RELIGIOUS (Jain), never an allergy —
  // this used to default EVERYTHING to Allergy unless includeTradition was
  // true, and that flag only ever fires when onion AND garlic are BOTH
  // present (scanSuggestsTradition's separate gate), so a religious-tier
  // tag with no alliums on the label was mislabeled every time.
  it('potato/root veg with no alliums on the label still gets the Tradition row, never Allergy', () => {
    expect(buildFormOfferBody(['potato', 'other_root_veg']))
      .toBe('🍽 _Tradition_: has potato and root vegetables. Want me to flag these from now on?');
  });

  it('a real allergen alongside a religious-tier tag splits correctly even with includeTradition false', () => {
    const body = buildFormOfferBody(['wheat', 'potato']);
    expect(body).toBe(
      '🚩 _Allergy_: has wheat.\n'
      + '🍽 _Tradition_: has potato. Want me to flag these from now on?'
    );
  });

  it('onion alone (garlic not flaggable) never gets the shared allium clause — named on its own', () => {
    // includeTradition can be true (scanSuggestsTradition looked at the
    // WHOLE label) while only one allium is actually flaggable (the other
    // already restricted) — the allium clause must not claim garlic is
    // being offered when it isn't.
    expect(buildFormOfferBody(['onion', 'potato'], { includeTradition: true }))
      .toBe('🍽 _Tradition_: has onion and potato. Want me to flag these from now on?');
  });
});

// ============================================
// Prose phrasing (2026-08-12)
//
// Found live on a new user's FIRST scan: "Also spotted wheat, milk solids and
// ghee butter cream." A tag id is a stable key, not English.
// ============================================
describe('tagPhrase — a tag id is a key, not a sentence', () => {
  it('uses the tag\'s prose phrase where the id is not one', () => {
    expect(tagPhrase('ghee_butter_cream')).toBe('butter or ghee');
    expect(tagPhrase('emulsifier_471_472')).toBe('mono- & diglycerides');
    expect(tagPhrase('natural_flavors_opaque')).toBe('natural flavours');
  });

  it('falls back to the id for the tags whose id already IS the word', () => {
    expect(tagPhrase('wheat')).toBe('wheat');
    expect(tagPhrase('milk_solids')).toBe('milk solids');
  });

  it('no offerable tag reads as run-together words or an internal suffix', () => {
    // The actual bug class: three foods jammed together, a bare E-number pair,
    // or a qualifier that only means something inside the codebase.
    const offerable = Object.values(TAGS).filter((t) =>
      t.tier !== TIERS.FOOTNOTE && !t.id.includes(':') && !Array.isArray(t.optIn));
    for (const t of offerable) {
      const p = tagPhrase(t.id);
      expect(p, t.id).not.toMatch(/\d{3}/);
      // Trailing qualifiers only — "animal shortening" is real prose, while
      // "rennet animal" and "natural flavors opaque" are the id leaking out.
      expect(p, t.id).not.toMatch(/\b(opaque|unspecified|contam)\b/);
      expect(p, t.id).not.toMatch(/\s(animal|free)$/);
      expect(p, t.id).not.toMatch(/^other\s/);
      expect(p.split(' ').length, `${t.id} → "${p}"`).toBeLessThanOrEqual(3);
    }
  });
});
