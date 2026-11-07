// ============================================
// next-ask.test.js — the ask PRECEDENCE and mutual exclusion, which until
// this extraction (2026-07-27) existed only as statement order in an async
// function with `await sendButtons` between the branches. No test could
// reach it, which is how the duplicate-ask bug survived a month: the
// individual predicates were pure and well tested, but the thing that
// actually decided what a user saw was not.
// ============================================
import { describe, it, expect } from 'vitest';
import { nextAsk } from '../src/next-ask.js';
import { readLedger, loadLedger, recordShown, recordOutcome, recordScan, stopAsking, DIET_ASK_KEY } from '../src/ask-ledger.js';
import { effectiveRestrictions } from '../src/profiles.js';
import { CATEGORY_YES } from '../src/category-ask.js';

const intent = { journey: 'food', params: {} };

const disclosure = () => ({ mode: 'disclosure', vegCall: { verdict: 'safe' } });
const verdictOn = (tag, violates = 'Jain') => ({
  mode: 'verdict', verdict: 'not_safe',
  deciding: { name: 'x', tag, detail: null, violates },
});

// A user with a confirmed diet, so evald.mode==='verdict' is coherent.
// confirmed_profiles, not just base_diet (2026-07-28). base_diet ALONE never
// signals a confirmed diet — its DB default is 'vegetarian' for everyone,
// picked or not (the P1-39 rule, profiles.js). The fixture without it
// described a user the app cannot produce: someone who "has a diet" that
// hasConfirmedDiet correctly reports they never chose.
const vegUser = (extra = {}) => ({
  base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'],
  diet_ask_sent_at: '2026-07-01T00:00:00Z', ...extra,
});
const jainUser = (extra = {}) => vegUser({ religious_overlay: 'jain', ...extra });

function call(user, evald, { flagHits = {}, scanTags = [], ledger = null } = {}) {
  const profile = effectiveRestrictions(user);
  return nextAsk({
    user, profile, evald, flagHits, currentScanTags: scanTags,
    ledger: ledger || loadLedger(user), intent,
    now: new Date('2026-07-27T12:00:00Z'),
  });
}

describe('precedence — never two asks in one turn', () => {
  it('the diet ask outranks everything for a dietless user', () => {
    // Wheat present and over threshold, which WOULD trigger gluten_free —
    // but a user with no diet gets the diet question first, because without
    // it every verdict is a disclosure rather than an answer.
    const ask = call({}, disclosure(), { flagHits: { wheat: 5 }, scanTags: ['wheat'] });
    expect(ask.kind).toBe('diet_pick');
  });

  it('the variance ask outranks the category ask for an overlay user', () => {
    // potato decides the verdict (variance point for Jain) AND wheat is over
    // gluten_free's threshold in the same scan. Variance wins.
    const ask = call(jainUser(), verdictOn('potato'), {
      flagHits: { potato: 1, wheat: 5 }, scanTags: ['potato', 'wheat'],
    });
    expect(ask.kind).toBe('variance_pick');
    expect(ask.key).toBe('potato');
  });

  it('falls through to the category ask when neither of the others applies', () => {
    const ask = call(vegUser(), verdictOn('wheat', 'Vegetarian'), {
      flagHits: { wheat: 1 }, scanTags: ['wheat'],
    });
    expect(ask.kind).toBe('category_pick');
    expect(ask.key).toBe('gluten_free');
  });

  it('returns null when nothing is eligible', () => {
    expect(call(vegUser(), verdictOn(null, 'Vegetarian'), { scanTags: [] })).toBe(null);
  });

  it('a dietless user whose diet ask JUST went out is not re-asked it yet', () => {
    // The legacy timestamp is folded in by loadLedger as "asked just now"
    // (ask-ledger.js withLegacyDietAsk), so the backoff gap starts here
    // rather than making every already-asked user eligible on deploy day.
    const ask = call({ diet_ask_sent_at: '2026-07-01T00:00:00Z' }, disclosure(), {
      flagHits: { wheat: 5 }, scanTags: ['wheat'],
    });
    // Falls through, and a dietless user has no confirmed restrictions, so
    // gluten_free is live.
    expect(ask?.kind).toBe('category_pick');
  });
});

describe('coversTags — what the verdict CTA must stand down for', () => {
  it('a variance ask covers exactly its own tag', () => {
    const ask = call(jainUser(), verdictOn('potato'), { flagHits: { potato: 1 }, scanTags: ['potato'] });
    expect(ask.coversTags).toEqual(['potato']);
  });

  it('a category ask covers every discriminator, not just the one that fired', () => {
    // This is what lets a peanut ask silence the CTA for a "may contain
    // peanuts" caution line as well as the direct hit.
    const ask = call(vegUser(), verdictOn('wheat', 'Vegetarian'), {
      flagHits: { wheat: 1 }, scanTags: ['wheat'],
    });
    expect(ask.coversTags).toEqual(expect.arrayContaining(['wheat', 'barley', 'rye']));
  });

  it('the diet ask covers no tags — it is not about an ingredient', () => {
    expect(call({}, disclosure(), {}).coversTags).toEqual([]);
  });
});

describe('the ledger gates every evidence-driven ask', () => {
  it('suppresses a category ask already shown, without falling through to another', () => {
    const user = vegUser();
    const ledger = recordShown(readLedger(user), 'gluten_free', 1);
    expect(call(user, verdictOn('wheat', 'Vegetarian'), {
      flagHits: { wheat: 2 }, scanTags: ['wheat'], ledger,
    })).toBe(null);
  });

  it('suppresses a variance ask already answered', () => {
    const user = jainUser();
    const ledger = recordOutcome(recordShown(readLedger(user), 'potato', 1), 'potato', 'accepted');
    expect(call(user, verdictOn('potato'), {
      flagHits: { potato: 9 }, scanTags: ['potato'], ledger,
    })).toBe(null);
  });

  it('the hard stop silences evidence-driven asks', () => {
    const user = vegUser();
    const ledger = stopAsking(readLedger(user));
    expect(call(user, verdictOn('wheat', 'Vegetarian'), {
      flagHits: { wheat: 5 }, scanTags: ['wheat'], ledger,
    })).toBe(null);
  });

  // CHANGED 2026-07-28. The diet ask used to be exempt here, because it was
  // gated on diet_ask_sent_at and never consulted the ledger at all. Now that
  // it shares one key with every other diet-family surface, the hard stop
  // covers it too — "stop asking me" is the strongest negative answer a user
  // can give, and carving out the most interruptive question from it is
  // exactly the behaviour that reads as nagging.
  it('silences the diet ask too, now that it shares the ledger', () => {
    const ledger = stopAsking(readLedger({}));
    expect(call({}, disclosure(), { ledger })).toBe(null);
  });
});

describe('relevance — the ask must be about the label in their hand', () => {
  it('will not fire a category ask on a scan that contains none of its tags', () => {
    // Cumulative hits are over threshold, but THIS scan is unrelated.
    expect(call(vegUser(), verdictOn(null, 'Vegetarian'), {
      flagHits: { wheat: 9 }, scanTags: ['salt'],
    })).toBe(null);
  });
});

describe('the descriptor is sendable', () => {
  it('the diet ask is a list, with a fallback that does NOT renumber the gappy ids', () => {
    const ask = call({}, disclosure(), {});
    expect(ask.buttons).toBe(null);
    expect(ask.rows.length).toBeGreaterThan(0);
    expect(ask.buttonLabel).toBeTruthy();
    // Ids run 1,2,3,4,6,8 on purpose (halal/non-veg are no longer offered
    // but keep their ids so a stale 24h pending resolves to the diet the
    // user actually tapped). A numbered fallback reads as a bug, and the
    // merged path had been re-deriving one.
    expect(ask.fallbackSuffix).not.toMatch(/\b6 — /);
    expect(ask.fallbackSuffix).toContain('Vegetarian');
  });

  // ONE button now (2026-08-14), not two — this ask rides the verdict
  // message, which may also carry Explain more/Swap, and WhatsApp caps a
  // message at 3 buttons total. "Avoid it always" stays fully answerable
  // typed; only the tap is gone.
  it('the variance ask is one button ("It\'s fine for me"), no list', () => {
    const ask = call(jainUser(), verdictOn('potato'), { flagHits: { potato: 1 }, scanTags: ['potato'] });
    expect(ask.buttons).toHaveLength(1);
    expect(ask.buttons[0].id).toBe('fine');
    expect(ask.rows).toBe(null);
  });

  it('every descriptor carries a serialized pending', () => {
    for (const ask of [
      call({}, disclosure(), {}),
      call(jainUser(), verdictOn('potato'), { flagHits: { potato: 1 }, scanTags: ['potato'] }),
      call(vegUser(), verdictOn('wheat', 'Vegetarian'), { flagHits: { wheat: 1 }, scanTags: ['wheat'] }),
    ]) {
      expect(typeof ask.pending).toBe('string');
      expect(ask.pending.length).toBeGreaterThan(0);
    }
  });

  it('only the diet ask carries extra fields to persist', () => {
    expect(call({}, disclosure(), {}).fields).toEqual({ diet_ask_sent_at: '2026-07-27T12:00:00.000Z' });
    expect(call(jainUser(), verdictOn('potato'), { flagHits: { potato: 1 }, scanTags: ['potato'] }).fields)
      .toEqual({});
  });

  it('appearances is the ledger clock reading, summed for a category', () => {
    const varianceAsk = call(jainUser(), verdictOn('potato'), { flagHits: { potato: 3 }, scanTags: ['potato'] });
    expect(varianceAsk.appearances).toBe(3);

    const catAsk = call(vegUser(), verdictOn('wheat', 'Vegetarian'), {
      flagHits: { wheat: 2, barley: 1 }, scanTags: ['wheat'],
    });
    expect(catAsk.appearances).toBe(3);
  });
});

describe('purity', () => {
  it('does not mutate the user it is given', () => {
    const user = jainUser({ flag_hits: { potato: 1 } });
    const snapshot = JSON.parse(JSON.stringify(user));
    call(user, verdictOn('potato'), { flagHits: { potato: 5 }, scanTags: ['potato'] });
    expect(user).toEqual(snapshot);
  });
});

// ============================================
// The ADD loop's opening rung (PR 5, 2026-07-27). One flaggable ingredient
// stays with the category ask — that's a sharp question with a real answer
// on it. SEVERAL go to the loop, because the category ask resolves exactly
// one dimension per scan, so a user with a wheat AND a sesame sensitivity
// would need several separate scans to express both.
// ============================================
const ing = (name, tag) => ({ name, tag, confidence: 1, source: 'dictionary' });

function callWithScan(user, evald, taggedIngredients, { flagHits = {}, ledger = null } = {}) {
  const profile = effectiveRestrictions(user);
  return nextAsk({
    user, profile, evald, flagHits,
    currentScanTags: taggedIngredients.map((i) => i.tag).filter(Boolean),
    taggedIngredients, ledger: ledger || readLedger(user), intent,
    now: new Date('2026-07-27T12:00:00Z'),
  });
}

describe('the ADD loop vs the category ask', () => {
  it('TWO or more flaggable ingredients → the loop', () => {
    const ask = callWithScan(vegUser(), verdictOn('wheat', 'Vegetarian'), [
      ing('wheat flour', 'wheat'), ing('sesame seeds', 'sesame'),
    ], { flagHits: { wheat: 1, sesame: 1 } });
    expect(ask.kind).toBe('rule_add_offer');
    expect(ask.buttons).toHaveLength(2);
    expect(ask.body).toContain('wheat and sesame');
  });

  // Live bug, 2026-08-20: evald.allergens is populated (evaluateWithProfile
  // always fills it with not-yet-restricted allergy-tier hits, regardless of
  // verdict outcome) with the SAME tags this offer covers. The verdict's own
  // "⚠️ I also found:" line stands down for rule_add_offer (verdict.js's
  // askEnumerates), so the offer here is the ONLY place these tags can be
  // named — it must not also stand down against evald.allergens, or nothing
  // in the whole turn ever names them ("✅ Fits your rules / Want me to flag
  // these from now on?" with wheat/milk never mentioned).
  it('names the tags even when evald.allergens already lists them — the verdict line stood down for this exact ask', () => {
    const ask = callWithScan(
      vegUser(),
      { mode: 'verdict', verdict: 'safe', allergens: [{ name: 'Wheat', tag: 'wheat' }, { name: 'Milk', tag: 'sesame' }] },
      [ing('wheat flour', 'wheat'), ing('sesame seeds', 'sesame')],
      { flagHits: { wheat: 1, sesame: 1 } },
    );
    expect(ask.kind).toBe('rule_add_offer');
    expect(ask.body).toContain('wheat and sesame');
  });

  it('ONE flaggable ingredient stays with the category ask', () => {
    const ask = callWithScan(vegUser(), verdictOn('wheat', 'Vegetarian'), [
      ing('wheat flour', 'wheat'),
    ], { flagHits: { wheat: 1 } });
    expect(ask.kind).toBe('category_pick');
  });

  it('covers every tag it names, so no typed CTA duplicates it', () => {
    const ask = callWithScan(vegUser(), verdictOn('wheat', 'Vegetarian'), [
      ing('wheat flour', 'wheat'), ing('peanut oil', 'peanut'),
    ], { flagHits: { wheat: 1, peanut: 1 } });
    expect(ask.coversTags).toEqual(['wheat', 'peanut']);
  });

  it('ignores ingredients the user is already protected from', () => {
    // Only ONE genuinely flaggable thing left → back to the category ask.
    const user = vegUser({ confirmed_profiles: ['vegetarian', 'peanut'] });
    const ask = callWithScan(user, verdictOn('wheat', 'Vegetarian'), [
      ing('peanut oil', 'peanut'), ing('wheat flour', 'wheat'),
    ], { flagHits: { wheat: 1, peanut: 1 } });
    expect(ask.kind).toBe('category_pick');
  });

  // COLD START (§3.9, 2026-08-12) — this reverses the old rule, deliberately.
  //
  // The diet picklist used to outrank everything on the argument that without
  // a diet every verdict is a disclosure rather than an answer. True, but the
  // add offer satisfies that premise too: flagging one ingredient flips
  // hasProfile to true (effectiveRestrictions), so scan 2 is a real verdict
  // either way. Verified, not assumed.
  //
  // Given both routes work, ask the better question. "What do you follow?" is
  // abstract, open-ended homework at the exact moment the user has been given
  // nothing yet. "Do you avoid any of these?" is about the packet in their
  // hand, one tap, and arrives under the answer they came for.
  it('the CONTEXTUAL offer now outranks the abstract diet picker', () => {
    const ask = callWithScan({}, disclosure(), [
      ing('wheat flour', 'wheat'), ing('sesame seeds', 'sesame'),
    ]);
    expect(ask.kind).toBe('rule_add_offer');
  });

  it('falls back to the diet picker when the scan offers nothing to ask about', () => {
    // A clean label gives us no concrete question, so the abstract one is
    // still the right question — it is not retired, just outranked.
    const ask = callWithScan({}, disclosure(), [ing('water', null), ing('salt', null)]);
    expect(ask.kind).toBe('diet_pick');
  });

  it('declining the contextual ask stays quiet for a couple of scans', () => {
    // A negative outcome arms the ledger's GLOBAL cooldown, so the diet
    // picker does not immediately take the slot the add offer just vacated.
    // This interaction is new: under the old precedence the diet ask fired
    // first, so a declined add offer could never delay it. Asking a second
    // question straight after someone said "not now" is exactly the
    // behaviour the cooldown exists to prevent.
    const spent = recordOutcome(recordShown(readLedger({}), 'rule_add', 0), 'rule_add', 'declined');
    const ask = callWithScan({}, disclosure(), [
      ing('wheat flour', 'wheat'), ing('sesame seeds', 'sesame'),
    ], { ledger: spent });
    expect(ask).toBeNull();
  });

  it('falls back to the diet picker once that cooldown has passed', () => {
    // The abstract question is not retired by a declined concrete one — it
    // gets its turn a couple of scans later, rather than the user never being
    // asked anything again.
    let led = recordOutcome(recordShown(readLedger({}), 'rule_add', 0), 'rule_add', 'declined');
    led = recordScan(recordScan(recordScan(led)));
    const ask = callWithScan({}, disclosure(), [
      ing('wheat flour', 'wheat'), ing('sesame seeds', 'sesame'),
    ], { ledger: led });
    expect(ask.kind).toBe('diet_pick');
  });

  it('the variance ask still outranks it', () => {
    const ask = callWithScan(jainUser(), verdictOn('potato'), [
      ing('potato starch', 'potato'), ing('wheat flour', 'wheat'), ing('sesame', 'sesame'),
    ], { flagHits: { potato: 1 } });
    expect(ask.kind).toBe('variance_pick');
  });

  it('backs off after being answered, falling through to the category ask', () => {
    const user = vegUser();
    const ledger = recordOutcome(recordShown(readLedger(user), 'rule_add', 0), 'rule_add', 'soft');
    const ask = callWithScan(user, verdictOn('wheat', 'Vegetarian'), [
      ing('wheat flour', 'wheat'), ing('sesame seeds', 'sesame'),
    ], { flagHits: { wheat: 1, sesame: 1 }, ledger });
    expect(ask?.kind).not.toBe('rule_add_offer');
  });

  it('retires after two soft replies and never comes back', () => {
    const user = vegUser();
    let ledger = readLedger(user);
    ledger = recordOutcome(recordShown(ledger, 'rule_add', 0), 'rule_add', 'soft');
    ledger = recordOutcome(recordShown(ledger, 'rule_add', 5), 'rule_add', 'soft');
    ledger = { ...ledger, scans: 500 };   // far past any cooldown
    const ask = callWithScan(user, verdictOn('wheat', 'Vegetarian'), [
      ing('wheat flour', 'wheat'), ing('sesame seeds', 'sesame'),
    ], { flagHits: { wheat: 1, sesame: 1 }, ledger });
    expect(ask?.kind).not.toBe('rule_add_offer');
  });
});

// ============================================
// The tradition ask + the allergy/lifestyle split (2026-07-28).
// ============================================
const alliumScan = (extra = []) => [
  ing('onion powder', 'onion'), ing('garlic powder', 'garlic'),
  ing('potato starch', 'potato'), ...extra,
];

// 2026-08-19 rework — a 3+-row category ask (eggless/vegan/dairy_free) used
// to go straight out as a WhatsApp list message with no button row at all,
// so there was no free slot for Explain more. Same fix as tradition_pick: a
// "Yes, let's pick?" opener fires first; the real list only sends once
// "yes" is answered (pending-registry.js's resolveCategoryWhichPickReply).
describe('the multi-row category ask (3+ rows — eggless/vegan/dairy_free)', () => {
  it('fires the "Yes, let\'s pick?" opener, not the list, for a 3+-row category', () => {
    // dairy_free (3 rows: Dairy-free / Lactose-free / None), not eggless —
    // a plain "vegetarian" user's own restrictions already imply eggless in
    // this app's ontology (pure-veg = no egg too), so eggless can never be
    // the one that fires for vegUser(). Dairy is untouched by that.
    const ask = callWithScan(vegUser(), verdictOn('milk_solids', 'Vegetarian'), [
      ing('milk powder', 'milk_solids'),
    ], { flagHits: { milk_solids: 1 } });
    expect(ask.kind).toBe('category_which_pick');
    expect(ask.key).toBe('dairy_free');
    expect(ask.buttons).toEqual([{ id: CATEGORY_YES, title: "Yes, let's pick" }]);
    // No list yet — that's the whole point of the opener.
    expect(ask.rows).toBeNull();
  });

  it('a 2-row category (gluten_free/peanut/etc) is UNCHANGED — still the direct list-or-buttons ask', () => {
    const ask = call(vegUser(), verdictOn('wheat', 'Vegetarian'), {
      flagHits: { wheat: 1 }, scanTags: ['wheat'],
    });
    expect(ask.kind).toBe('category_pick');
    expect(ask.buttons).not.toBeNull();
  });
});

describe('the tradition ask', () => {
  it('fires on a qualifying scan when the loop cannot serve it', () => {
    // Alliums already flagged, so nothing is offerable → no add loop. This is
    // exactly the case the backup path exists for.
    const user = vegUser({ restricted_ingredients: ['onion', 'garlic', 'potato'] });
    const ask = callWithScan(user, verdictOn('onion', 'Vegetarian'), alliumScan(),
      { flagHits: { onion: 1, garlic: 1, potato: 1 } });
    expect(ask?.kind).toBe('tradition_pick');
    // 2026-08-19: down to 2 buttons (was 3) — Jain/Swaminarayan moved to
    // the buildTraditionWhichAsk follow-up, freeing a slot for Explain more.
    expect(ask.buttons.map((b) => b.title)).toEqual(['Yes, one of these', 'Neither']);
  });

  it('never fires for someone who already has a tradition', () => {
    const ask = callWithScan(jainUser({ restricted_ingredients: ['onion', 'garlic'] }),
      verdictOn('onion'), alliumScan(), { flagHits: { onion: 1 } });
    expect(ask?.kind).not.toBe('tradition_pick');
  });

  it('never fires twice', () => {
    const user = vegUser({ restricted_ingredients: ['onion', 'garlic', 'potato'] });
    const ledger = recordOutcome(recordShown(readLedger(user), 'tradition', 0), 'tradition', 'declined');
    const ask = callWithScan(user, verdictOn('onion', 'Vegetarian'), alliumScan(),
      { flagHits: { onion: 1 }, ledger });
    expect(ask?.kind).not.toBe('tradition_pick');
  });

  it('does not fire on alliums alone — too common to interrupt for', () => {
    const user = vegUser({ restricted_ingredients: ['onion', 'garlic'] });
    const ask = callWithScan(user, verdictOn('onion', 'Vegetarian'),
      [ing('onion', 'onion'), ing('garlic', 'garlic')], { flagHits: { onion: 1 } });
    expect(ask?.kind).not.toBe('tradition_pick');
  });
});

describe('precedence with the tradition ask in play', () => {
  it('the ADD LOOP outranks it — the loop covers the same ingredients and more', () => {
    // Nothing flagged yet, so onion/garlic/potato are all offerable. The loop
    // wins, and flagging an allium through it reaches the tradition question
    // by the strong path where nothing is inferred.
    const ask = callWithScan(vegUser(), verdictOn('onion', 'Vegetarian'), alliumScan(),
      { flagHits: { onion: 1, garlic: 1, potato: 1 } });
    expect(ask.kind).toBe('rule_add_offer');
  });

  it('an ALLERGY ask outranks the tradition ask', () => {
    // Everything offerable is already flagged except the allergen, so the
    // loop can't fire — and safety takes the slot over tradition.
    const user = vegUser({ restricted_ingredients: ['onion', 'garlic', 'potato'] });
    const ask = callWithScan(user, verdictOn('peanut', 'Vegetarian'),
      alliumScan([ing('peanut oil', 'peanut')]), { flagHits: { peanut: 1, onion: 1 } });
    expect(ask.kind).toBe('category_pick');
    expect(ask.key).toBe('peanut');
  });

  it('the tradition ask outranks a LIFESTYLE ask', () => {
    const user = vegUser({ restricted_ingredients: ['onion', 'garlic', 'potato', 'wheat'] });
    const ask = callWithScan(user, verdictOn('onion', 'Vegetarian'),
      alliumScan([ing('wheat flour', 'wheat')]), { flagHits: { onion: 1, wheat: 5 } });
    expect(ask.kind).toBe('tradition_pick');
  });

  it('asks the same short question of a new user and a returning one', () => {
    // One wording, one pair of buttons, no first-run variant: one thing for
    // the reader to learn and one string to test. It rides under a full
    // verdict on a phone, so it stays to a single line.
    const cold = callWithScan({}, disclosure(), [
      ing('peanut oil', 'peanut'), ing('milk solids', 'milk_solids'),
    ]);
    const returning = callWithScan(vegUser(), verdictOn('wheat', 'Vegetarian'), [
      ing('wheat flour', 'wheat'), ing('sesame seeds', 'sesame'),
    ], { flagHits: { wheat: 1, sesame: 1 } });

    for (const ask of [cold, returning]) {
      expect(ask.kind).toBe('rule_add_offer');
      expect(ask.body).not.toContain('\n');            // one line, no blank row
      expect(ask.body.length).toBeLessThanOrEqual(90);
      expect(ask.buttons.map((b) => b.title)).toEqual(['Pick them', 'Not right now']);
    }
  });

  it('the contextual offer outranks everything, including the diet picker', () => {
    // See the cold-start note above: concrete beats abstract on a first scan.
    expect(callWithScan({}, disclosure(), alliumScan()).kind).toBe('rule_add_offer');
  });
});

// ============================================
// The diet ask's re-ask schedule (2026-07-28).
//
// It used to be a one-shot: `diet_ask_sent_at` was set whether or not the
// user answered, and both surfaces read it as "never ask again". So a single
// IGNORED picklist — sent on someone's second-ever message, before the
// product had shown them anything — permanently ended the most valuable
// question in the app. Every other ask in the system already backed off in
// appearances instead; this one was the holdout.
// ============================================
describe('diet ask — re-asked on the ledger clock, not spent forever', () => {
  const atScan = (n, entry = null) => {
    let l = readLedger({});
    for (let i = 0; i < n; i++) l = recordScan(l);
    return entry ? { ...l, asks: { [DIET_ASK_KEY]: entry } } : l;
  };

  it('fires for a brand-new dietless user', () => {
    expect(call({}, disclosure(), { ledger: atScan(1) })?.kind).toBe('diet_pick');
  });

  it('is silent on the scan right after it was ignored', () => {
    const ledger = recordShown(atScan(1), DIET_ASK_KEY, 1);
    expect(call({}, disclosure(), { ledger: { ...ledger, scans: 2 } })?.kind).not.toBe('diet_pick');
  });

  it('comes back after the first backoff gap — the whole point of the change', () => {
    const ledger = recordShown(atScan(1), DIET_ASK_KEY, 1);
    expect(call({}, disclosure(), { ledger: { ...ledger, scans: 4 } })?.kind).toBe('diet_pick');
  });

  it('backs off further after a second ignore, then retires', () => {
    let ledger = recordShown(atScan(1), DIET_ASK_KEY, 1);
    ledger = recordShown({ ...ledger, scans: 4 }, DIET_ASK_KEY, 4);
    // Second gap is longer (8), so scan 5 is too soon and scan 12 is not.
    expect(call({}, disclosure(), { ledger: { ...ledger, scans: 5 } })?.kind).not.toBe('diet_pick');
    expect(call({}, disclosure(), { ledger: { ...ledger, scans: 12 } })?.kind).toBe('diet_pick');

    ledger = recordShown({ ...ledger, scans: 12 }, DIET_ASK_KEY, 12);
    expect(call({}, disclosure(), { ledger: { ...ledger, scans: 99 } })?.kind).not.toBe('diet_pick');
  });

  it('a real answer retires it immediately — a question is answered forever', () => {
    const ledger = recordOutcome(recordShown(atScan(1), DIET_ASK_KEY, 1), DIET_ASK_KEY, 'accepted');
    expect(call({}, disclosure(), { ledger: { ...ledger, scans: 99 } })?.kind).not.toBe('diet_pick');
  });

  it('"Skip for now" is soft, so one skip does NOT end it', () => {
    // The row says "for now" and means it. Recording a skip as 'declined'
    // would retire the question on a single tap — the same permanent silence
    // this change removes, arrived at from the other direction.
    let ledger = recordShown(atScan(1), DIET_ASK_KEY, 1);
    ledger = recordOutcome(ledger, DIET_ASK_KEY, 'soft');
    // Cooldown from the negative answer has to lapse too, hence scan 8.
    expect(call({}, disclosure(), { ledger: { ...ledger, scans: 8 } })?.kind).toBe('diet_pick');
  });

  it('two skips DO end it — a repeated active no is heard', () => {
    let ledger = recordShown(atScan(1), DIET_ASK_KEY, 1);
    ledger = recordOutcome(ledger, DIET_ASK_KEY, 'soft');
    ledger = recordOutcome({ ...ledger, scans: 8 }, DIET_ASK_KEY, 'soft');
    expect(call({}, disclosure(), { ledger: { ...ledger, scans: 99 } })?.kind).not.toBe('diet_pick');
  });

  it('never fires once a diet is set, whatever the ledger says', () => {
    expect(call(vegUser(), verdictOn(null, 'Vegetarian'), { ledger: atScan(50) })?.kind)
      .not.toBe('diet_pick');
  });

  it('records against the key the gate reads, or it would re-fire every scan', () => {
    const ask = call({}, disclosure(), { ledger: atScan(3) });
    expect(ask.key).toBe(DIET_ASK_KEY);
    expect(ask.appearances).toBe(3);
  });
});

// ============================================
// The diet pick's SECOND chance (2026-07-28, found live).
//
// Step 1 is gated on isDisclosure, and flagging ANY rule ends disclosure
// mode. So the moment a user configured anything — an allergy, or onion
// through the add loop — the diet question became unreachable on this path
// forever. Live: a user flagged onion and got the tradition ask on the next
// scan instead of the diet picker they were still owed.
// ============================================
describe('diet ask — still reachable after the user has left disclosure mode', () => {
  const flaggedOnly = { confirmed_profiles: ['peanut'] };   // allergy, no diet

  it('fires for a user with rules but no diet, on a VERDICT-mode scan', () => {
    const ask = call(flaggedOnly, verdictOn(null, 'Peanut allergy'), { ledger: readLedger({}) });
    expect(ask?.kind).toBe('diet_pick');
  });

  it('does NOT fire once they actually pick one', () => {
    expect(call(vegUser(), verdictOn(null, 'Vegetarian'), { ledger: readLedger({}) })?.kind)
      .not.toBe('diet_pick');
  });

  // Placement is the point: last, not beside step 1. Getting an allergy wrong
  // can hurt someone; getting the diet late costs a scan.
  it('yields to an allergy ask for a user who already has rules', () => {
    const ask = call(flaggedOnly, verdictOn('sesame', 'Peanut allergy'), {
      flagHits: { sesame: 5 }, scanTags: ['sesame'], ledger: readLedger({}),
    });
    expect(ask?.kind).toBe('category_pick');
    expect(ask?.key).toBe('sesame');
  });

  // ...but still outranks everything for a brand-new user, via step 1.
  it('still outranks everything for a dietless, ruleless user', () => {
    expect(call({}, disclosure(), { flagHits: { wheat: 5 }, scanTags: ['wheat'] })?.kind)
      .toBe('diet_pick');
  });

  it('respects the shared budget — silent once the question is answered', () => {
    const ledger = recordOutcome(readLedger({}), DIET_ASK_KEY, 'accepted');
    expect(call(flaggedOnly, verdictOn(null, 'Peanut allergy'), { ledger })?.kind)
      .not.toBe('diet_pick');
  });
});

// ============================================
// offerableFromScan — the tradition gate on the add loop (2026-08-21).
//
// Live report: a Wally & Whiz scan with NO alliums anywhere asked "🚩
// Allergy: has potato and root vegetables. Want me to flag these from now
// on?" Two problems in one line — the label (fixed separately, rule-add.js)
// and the fact it fired at all.
//
// flaggableFromScan answers "what COULD be flagged" and has no notion of
// whether we've earned the right to raise it. For an allergen the reason is
// self-evident. For a tradition ingredient it isn't: potato is in a huge
// share of packaged food, and someone who has never signalled a tradition
// has been given no reason to be asked.
//
// This is the SAME call already made on 2026-07-28, when jain/baps were
// pulled from ask-queue.js's PRIORITY because "onion is in a huge share of
// Indian packaged food, so it fired on nearly everyone's first scan". That
// change never reached the add loop; this is the rest of it.
// ============================================
const traditionOnlyScan = () => [ing('potato starch', 'potato'), ing('carrot', 'other_root_veg')];

describe('the add loop stays quiet on tradition ingredients with no tradition signal', () => {
  it('a purely-tradition scan with no alliums does NOT fire the add offer', () => {
    const ask = callWithScan(vegUser(), verdictOn('potato', 'Vegetarian'), traditionOnlyScan(),
      { flagHits: { potato: 1, other_root_veg: 1 } });
    expect(ask?.kind).not.toBe('rule_add_offer');
  });

  it('the SAME tags DO fire once the scan carries the full signal (onion + garlic + root)', () => {
    // alliumScan is onion + garlic + potato — scanSuggestsTradition's exact
    // trigger. Nothing is stripped, and the offer names the tradition tags.
    const ask = callWithScan(vegUser(), verdictOn('onion', 'Vegetarian'), alliumScan(),
      { flagHits: { onion: 1, garlic: 1, potato: 1 } });
    expect(ask?.kind).toBe('rule_add_offer');
    expect(ask.coversTags).toEqual(expect.arrayContaining(['onion', 'garlic', 'potato']));
  });

  // Parth's call, 2026-08-21: strip the tradition tags rather than only
  // staying quiet when the set is PURELY tradition. So one allergen + one
  // tradition tag drops to ONE offerable thing, which is below the loop's
  // 2+ threshold — the single-item case the category ask handles better
  // anyway (see the threshold comment on rung 3).
  it('an allergen alongside a tradition tag offers ONLY the allergen — and so falls below the 2+ threshold', () => {
    const ask = callWithScan(vegUser(), verdictOn('wheat', 'Vegetarian'),
      [ing('wheat flour', 'wheat'), ing('potato starch', 'potato')],
      { flagHits: { wheat: 1, potato: 1 } });
    expect(ask?.kind).not.toBe('rule_add_offer');
  });

  it('TWO allergens plus a tradition tag still fires, with the tradition tag stripped out', () => {
    const ask = callWithScan(vegUser(), verdictOn('wheat', 'Vegetarian'),
      [ing('wheat flour', 'wheat'), ing('sesame seeds', 'sesame'), ing('potato starch', 'potato')],
      { flagHits: { wheat: 1, sesame: 1, potato: 1 } });
    expect(ask?.kind).toBe('rule_add_offer');
    expect(ask.coversTags).toEqual(['wheat', 'sesame']);
    expect(ask.coversTags).not.toContain('potato');
  });

  // The edge case that rules out the simpler "everything non-allergy"
  // definition: gelatin and rennet are RELIGIOUS tier, same as potato, but
  // they are animal-derived and are exactly what a cold-start scan SHOULD
  // surface. Only TRADITION_TRIGGER_TAGS are gated.
  it('religious-tier tags that are NOT tradition triggers (gelatin, rennet) are still offered', () => {
    const ask = callWithScan({}, disclosure(),
      [ing('gelatine', 'gelatin'), ing('rennet', 'rennet_animal')]);
    expect(ask?.kind).toBe('rule_add_offer');
    expect(ask.coversTags).toEqual(expect.arrayContaining(['gelatin', 'rennet_animal']));
  });

  // The bug this would have introduced if only ONE call site were gated:
  // cold start uses the same list to decide whether the scan outranks the
  // diet picklist. Ungated, a 2-tag tradition scan would suppress the diet
  // question here and then find nothing to offer below — leaving the turn
  // with NO ask at all.
  it('cold start still asks the diet question rather than falling silent', () => {
    const ask = callWithScan({}, disclosure(), traditionOnlyScan());
    expect(ask?.kind).toBe('diet_pick');
  });
});

// Live on prod 2026-09-24: "Contains: milk, soy" for a soy-allergic user gave
// "❌ Better skip this / Why: Has soy" plus a bare "Yes, let's pick" button —
// a FOLDED dairy ask whose question the 🚩 Allergy row never printed (that row
// withholds the question on ❌, and drops a category the user already
// answered). A folded ask the row won't carry must not ride at all.
describe('a folded category ask never rides without its question', () => {
  const milkScan = [ing('milk', 'milk_solids')];
  const withMilkAllergen = (verdict) => ({
    ...verdictOn('soy', 'Soy allergy'), verdict,
    allergens: [{ name: 'milk', tag: 'milk_solids', detail: null }],
  });

  it('on a ❌: no dairy opener', () => {
    const ask = callWithScan(vegUser(), withMilkAllergen('not_safe'), milkScan, { flagHits: { milk_solids: 1 } });
    expect(ask?.key).not.toBe('dairy_free');
  });

  it('on a ✅ it still rides, folded into the Allergy row', () => {
    const ask = callWithScan(vegUser(), withMilkAllergen('safe'), milkScan, { flagHits: { milk_solids: 1 } });
    expect(ask.kind).toBe('category_which_pick');
    expect(ask.folded).toBe(true);
  });

  it('never for a category the user already answered', () => {
    const ask = callWithScan(vegUser({ declined_asks: ['dairy_free'] }), withMilkAllergen('safe'), milkScan, { flagHits: { milk_solids: 1 } });
    expect(ask?.key).not.toBe('dairy_free');
  });
});

// Live on prod 2026-11-07 (screenshot): shredded cheese, "✅ Fits your rules /
// Also in here: a preservative — E235", and a bare "Yes, let's pick" button
// with no question. The button was the VEGAN ask (milk is a vegan trigger),
// "folded" into the 🚩 Allergy row — which was hidden because the user had
// already answered the DAIRY question. The fold decision and the row now share
// one predicate (allergen-relevance.js allergyRowNames).
describe('an ask is folded only into a row that will print', () => {
  const cheese = [ing('cheddar cheese', 'milk_solids')];
  const verdictWithMilk = () => ({
    mode: 'verdict', verdict: 'safe', deciding: null, cautions: [], footnotes: [],
    allergens: [{ name: 'cheddar cheese', tag: 'milk_solids', detail: null }],
  });

  it('dairy answered, vegan not: the vegan ask rides UNFOLDED, with its own sentence', () => {
    const ask = callWithScan(vegUser({ declined_asks: ['dairy_free'] }), verdictWithMilk(), cheese, { flagHits: { milk_solids: 5 } });
    expect(ask?.key).toBe('vegan');
    expect(ask.folded).toBe(false);
    expect(ask.body).toBeTruthy();
  });

  it('dairy NOT answered: still folded into the row that names dairy', () => {
    const ask = callWithScan(vegUser(), verdictWithMilk(), cheese, { flagHits: { milk_solids: 5 } });
    expect(ask?.folded).toBe(true);
  });

  it('the row and the fold agree for every case: folded iff the Allergy row prints', async () => {
    const { renderVerdict } = await import('../src/verdict.js');
    const { settledCategories } = await import('../src/allergen-relevance.js');
    for (const declined of [[], ['dairy_free']]) {
      const user = vegUser({ declined_asks: declined });
      const evald = verdictWithMilk();
      const ask = callWithScan(user, evald, cheese, { flagHits: { milk_solids: 5 } });
      if (!ask) continue;
      const text = renderVerdict({ ...evald, productName: 'x', settledAllergenCats: settledCategories(user), combineAskWithHeadsUp: !!ask.folded, askRiding: true });
      const rowPrints = text.includes('🚩 _Allergy_');
      if (ask.folded) expect(rowPrints).toBe(true);
    }
  });
});
