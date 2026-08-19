// ============================================
// category-ask.test.js — P1-40/41/43 contextual category-ask trigger (F4).
// Pure-logic only: flag counting, threshold detection, and the row-pick →
// profile-write mapping. Sending and pending wiring are exercised live.
// ============================================
import { describe, it, expect } from 'vitest';
import { incrementFlagHits, findTriggeredCategory, buildCategoryAsk, buildCategoryReask, resolveCategoryPick, appearancesForCategory } from '../src/category-ask.js';
import { readLedger, recordShown, recordOutcome, withLegacyDeclines } from '../src/ask-ledger.js';
import { effectiveRestrictions } from '../src/profiles.js';

describe('incrementFlagHits', () => {
  it('counts each distinct tag once per scan', () => {
    const hits = incrementFlagHits({}, [
      { name: 'Wheat flour', tag: 'wheat' },
      { name: 'Wheat gluten', tag: 'wheat' },
      { name: 'Salt', tag: null },
    ]);
    expect(hits).toEqual({ wheat: 1 });
  });

  it('accumulates across scans without mutating the input', () => {
    const user = { flag_hits: { wheat: 1 } };
    const hits = incrementFlagHits(user, [{ name: 'Barley malt', tag: 'barley' }]);
    expect(hits).toEqual({ wheat: 1, barley: 1 });
    expect(user.flag_hits).toEqual({ wheat: 1 }); // untouched
  });

  it('handles a user with no flag_hits yet', () => {
    expect(incrementFlagHits(null, [{ tag: 'peanut' }])).toEqual({ peanut: 1 });
  });
});

describe('findTriggeredCategory', () => {
  it('fires gluten_free once wheat hits reach minConfirmed', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { wheat: 1 }, profile, ['wheat'])).toBe('gluten_free');
  });

  it('does not fire below minConfirmed', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    // vegan's discriminators need 2 combined hits; honey only counts toward vegan.
    expect(findTriggeredCategory(user, { honey: 1 }, profile, ['honey'])).toBeNull();
  });

  it('fires vegan once discriminator hits reach minConfirmed across tags', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { milk_solids: 1, honey: 1 }, profile, ['honey'])).toBe('vegan');
  });

  it('never re-asks a category already confirmed', () => {
    const user = { confirmed_profiles: ['gluten_free'] };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { wheat: 5 }, profile, ['wheat'])).toBeNull();
  });

  it('never re-asks a category the user already declined', () => {
    const user = { declined_asks: ['gluten_free'] };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { wheat: 5 }, profile, ['wheat'])).toBeNull();
  });

  it('a Jain user is never re-asked about jain itself', () => {
    const user = { religious_overlay: 'jain' };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { potato: 5 }, profile, ['potato'])).toBeNull();
  });

  // Onion/garlic are now direct discriminators of BOTH jain and baps
  // (NONG retirement, 2026-07-23) — without the religious_overlay guard, a
  // confirmed Jain user scanning onion would get asked "are you also BAPS?"
  it('a confirmed Jain user is never asked about baps either, even on a shared onion/garlic discriminator', () => {
    const user = { religious_overlay: 'jain' };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { onion: 5, garlic: 5 }, profile, ['onion', 'garlic'])).toBeNull();
  });

  it('a confirmed BAPS user is never asked about jain either', () => {
    const user = { religious_overlay: 'swaminarayan' };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { onion: 5, garlic: 5, potato: 5 }, profile, ['onion', 'garlic', 'potato'])).toBeNull();
  });

  // REVERSED 2026-07-28. This used to be the desired behaviour and turned out
  // to be the worst ask in the product: onion is in a huge share of Indian
  // packaged food, so a single hit asked nearly every new user whether they
  // were Swaminarayan — guessing one tradition, off a snack label.
  // tradition-ask.js replaces it with a combo trigger and a choice of both.
  it('an onion/garlic hit NO LONGER fires a tradition ask from here', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { onion: 1 }, profile, ['onion'])).toBe(null);
    expect(findTriggeredCategory(user, { onion: 5, garlic: 5 }, profile, ['onion', 'garlic'])).toBe(null);
  });

  it('a Jain user CAN still be asked about an allergy category (peanut)', () => {
    const user = { religious_overlay: 'jain' };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { peanut: 1 }, profile, ['peanut'])).toBe('peanut');
  });

  // Live bug (2026-08-14): a confirmed Jain user got asked to opt into Vegan
  // tracking on top of the tradition they'd already given — the overlay
  // guard only ever covered RELIGIOUS_OVERLAY_CATS (jain/baps), never the
  // lifestyle categories layered on top of it.
  it('a Jain user is NOT asked about vegan (or any lifestyle category) — their diet is already fully specified', () => {
    const user = { religious_overlay: 'jain' };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { milk_solids: 5, honey: 5 }, profile, ['honey'])).toBeNull();
    expect(findTriggeredCategory(user, { wheat: 5 }, profile, ['wheat'])).toBeNull(); // gluten_free
  });

  it('a confirmed BAPS user is likewise not asked about lifestyle categories', () => {
    const user = { religious_overlay: 'swaminarayan' };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { milk_solids: 5, honey: 5 }, profile, ['honey'])).toBeNull();
  });

  it('allergy categories outrank lifestyle categories in the same turn', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    const hits = { wheat: 1, peanut: 1 }; // both gluten_free and peanut are eligible
    expect(findTriggeredCategory(user, hits, profile, ['wheat', 'peanut'])).toBe('peanut');
  });

  // Live bug (caught in prod after the Jain migration deploy): a Lay's chips
  // scan (potatoes, vegetable oil, salt — no peanut) asked "want me to
  // always flag peanut?" because peanut's CUMULATIVE count from past scans
  // had crossed the threshold. The ask must be contextually relevant to what
  // the user is looking at right now, not just "ready" from prior evidence.
  it('does NOT fire on a scan unrelated to the category, even after past scans already crossed the threshold', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { peanut: 3 }, profile, ['potato', 'vegetable_oil'])).toBeNull();
  });

  it('fires once a scan that DOES contain the category discriminator arrives, even if the threshold was already crossed earlier', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { peanut: 3 }, profile, ['peanut'])).toBe('peanut');
  });

  it('treats a missing currentScanTags as "nothing in this scan" — never fires, not a silent default-to-old-behavior', () => {
    const user = {};
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { wheat: 5 }, profile)).toBeNull();
  });

  // Live bug (2026-07-25): a user who'd already typed "allergic to peanut"
  // (stored as a restricted_ingredients tag, not a confirmed_profiles
  // category — see profiles.js addTag) still got asked "want me to always
  // call that out for you?" for peanut, because confirmedCats only ever
  // resolved via ancestorsOf(r.category), and a tag-level restriction's
  // category is the synthetic 'tag:peanut', which has no ancestor mapping
  // back to the real 'peanut' category id.
  it('never re-asks a category whose discriminators are already covered by a free-text-confirmed restricted ingredient', () => {
    const user = { restricted_ingredients: [{ tag: 'peanut' }] };
    const profile = effectiveRestrictions(user);
    expect(findTriggeredCategory(user, { peanut: 3 }, profile, ['peanut'])).toBeNull();
  });
});

describe('buildCategoryAsk', () => {
  it('builds NAME-ided rows matching the category pickerRows', () => {
    const ask = buildCategoryAsk('gluten_free');
    expect(ask.rows.map((r) => r.title)).toEqual(['Gluten-free', 'None — just those ingredients']);
    // A row id IS its title (2026-07-27) — a tap and a typed name arrive as
    // the same token, and numbers are gone from every user-facing option list.
    expect(ask.rows[0].id).toBe('Gluten-free');
    expect(ask.fallbackText).toContain('• Gluten-free');
    expect(ask.fallbackText).not.toMatch(/^\s*\d+\s*[—\-.)]/m);
  });

  // Live finding (2026-07-25): a 2-option ask was forcing a list's extra
  // "open" tap for a binary choice. buildCategoryAsk now also produces a
  // buttons rendering — only when it's safe to (2 rows, both title-length
  // fitting WhatsApp's 20-char button cap).
  it('produces a 2-button rendering for a 2-row category, with a short "None" label', () => {
    const ask = buildCategoryAsk('peanut');
    // The button ID keeps the FULL row title even though the DISPLAY title
    // is shortened/prefixed to fit WhatsApp's 20-char cap and read as an
    // action — the id is what resolution matches on, so it must keep naming
    // the row it came from.
    expect(ask.buttons).toEqual([
      { id: 'Peanut allergy', title: 'Flag Peanut allergy' },
      { id: 'None — just this ingredient', title: "Don't flag" },
    ]);
    // Every button title must actually fit WhatsApp's 20-char cap.
    for (const b of ask.buttons) expect(b.title.length).toBeLessThanOrEqual(20);
  });

  // Live user report (2026-08-19): a bare "Peanut allergy" button read as a
  // label, not an action — the sentence above it asks a yes/no question,
  // and the button answering it should read like an answer. The id stays
  // untouched (resolution still matches on it); only the display title
  // gains the "Flag " prefix.
  it('prefixes the main option button with "Flag " so it reads as an action, not a label', () => {
    const ask = buildCategoryAsk('peanut');
    expect(ask.buttons[0].title).toBe('Flag Peanut allergy');
    expect(ask.buttons[0].id).toBe('Peanut allergy');
  });

  // Two of today's categories overflow the 20-char cap once "Flag " is
  // prepended ("Flag Tree nut allergy" = 21, "Flag Shellfish allergy" = 22)
  // — both drop the trailing "allergy" word rather than truncate mid-word,
  // since the ask's own body sentence already said "allergy" a line above.
  it('drops the trailing "allergy"/"sensitivity" word when "Flag " + the full label would overflow', () => {
    expect(buildCategoryAsk('tree_nut').buttons[0].title).toBe('Flag Tree nut');
    expect(buildCategoryAsk('shellfish').buttons[0].title).toBe('Flag Shellfish');
  });

  it('produces no buttons for a 3-row category (dairy_free) — stays list-only', () => {
    expect(buildCategoryAsk('dairy_free').buttons).toBeNull();
  });

  it('produces no buttons for a 4-row category (vegan) — stays list-only', () => {
    expect(buildCategoryAsk('vegan').buttons).toBeNull();
  });

  // Every 2-row category's actual title must independently fit a button —
  // this would catch a future category whose main label is too long for
  // the button cap, not just the ones fitting today.
  it('every 2-row category currently defined produces button titles within the 20-char cap', () => {
    for (const catId of ['jain', 'baps', 'gluten_free', 'peanut', 'tree_nut', 'sesame', 'soy', 'shellfish']) {
      const ask = buildCategoryAsk(catId);
      expect(ask.buttons, `${catId} should have produced buttons`).not.toBeNull();
      for (const b of ask.buttons) {
        expect(b.title.length, `${catId} button "${b.title}" exceeds 20 chars`).toBeLessThanOrEqual(20);
      }
    }
  });

  // The gap this whole fix started from: shellfish was added as a tag/
  // category this session but never added to the allergy-phrasing list,
  // so its ask silently used the generic non-allergy wording.
  it('shellfish gets the allergy-specific phrasing, not the generic one', () => {
    expect(buildCategoryAsk('shellfish').body).toContain("I've flagged shellfish a couple of times");
  });
});

describe('buildCategoryReask', () => {
  it('is a shorter, more direct nudge — not the original ask repeated verbatim', () => {
    const ask = buildCategoryAsk('peanut');
    const reask = buildCategoryReask('peanut');
    expect(reask.body).not.toBe(ask.body);
    expect(reask.body).toContain('Are you sure?');
    expect(reask.body).toContain('peanut');
  });

  it('carries the SAME rows/buttons as the original ask — still answerable the same way', () => {
    expect(buildCategoryReask('peanut').rows).toEqual(buildCategoryAsk('peanut').rows);
    expect(buildCategoryReask('peanut').buttons).toEqual(buildCategoryAsk('peanut').buttons);
  });

  // Caught by hand-inspecting the rendered output before deploying: an
  // earlier version spread buildCategoryAsk's fallbackText unchanged, so a
  // failed interactive send would have degraded to the ORIGINAL ask's text
  // instead of the nudge that was actually meant to go out.
  it('fallbackText reflects the nudge body, not the original ask\'s body', () => {
    const reask = buildCategoryReask('peanut');
    expect(reask.fallbackText).toContain('Are you sure?');
    expect(reask.fallbackText).not.toContain("I've flagged peanut a couple of times");
  });
});

describe('resolveCategoryPick', () => {
  it('a single-category row resolves to its confirmed_profiles', () => {
    expect(resolveCategoryPick('gluten_free', 'Gluten-free')).toEqual({ confirmed_profiles: ['gluten_free'] });
  });

  it('a religious-overlay row resolves to religious_overlay', () => {
    expect(resolveCategoryPick('jain', 'Jain')).toEqual({ religious_overlay: 'jain' });
  });

  it('a "None" row declines regardless of category', () => {
    expect(resolveCategoryPick('gluten_free', 'None — just those ingredients')).toEqual({ decline: true });
    expect(resolveCategoryPick('peanut', 'None — just this ingredient')).toEqual({ decline: true });
  });

  // isNoneRow relaxed to just the leading word "None" (2026-07-25) — a
  // button's "None" label has no trailing "— just this ingredient" clause
  // (20-char cap), so it must still be recognized as a decline.
  it('a bare "None" (the short button-channel label) also declines', () => {
    expect(resolveCategoryPick('peanut', 'None')).toEqual({ decline: true });
  });

  // Real bug found live-testing (2026-07-25): shellfish was added as a
  // category this session but never got a ROW_ACTIONS entry — tapping
  // "Shellfish allergy" silently did nothing at all.
  it('shellfish allergy resolves to confirmed_profiles — was missing entirely until now', () => {
    expect(resolveCategoryPick('shellfish', 'Shellfish allergy')).toEqual({ confirmed_profiles: ['shellfish'] });
  });

  it('the lactose-free row restricts only the lactose tag, not the whole dairy_free category', () => {
    expect(resolveCategoryPick('dairy_free', 'Lactose-free (certified dairy OK)'))
      .toEqual({ restricted_ingredient_tag: 'lactose' });
  });

  // Jain and BAPS no longer have a 'Both'/'No onion-garlic' row (NONG
  // retirement, 2026-07-23) — each picker is just its own identity vs None.
  it('the baps picker resolves Swaminarayan to religious_overlay swaminarayan', () => {
    expect(resolveCategoryPick('baps', 'Swaminarayan')).toEqual({ religious_overlay: 'swaminarayan' });
  });

  it('"Both" on vegan merges to the full vegan expansion', () => {
    const action = resolveCategoryPick('vegan', 'Both');
    expect(action.base_diet).toBe('vegan');
    expect(action.confirmed_profiles.sort()).toEqual(['eggless', 'vegan', 'vegetarian']);
  });

  it('an unrecognized label returns null', () => {
    expect(resolveCategoryPick('gluten_free', 'Not a real row')).toBeNull();
  });
});

// ============================================
// Ask-ledger integration (2026-07-27). The trigger's ONLY suppression used
// to be an explicit decline; an ignored ask repeated on every qualifying
// scan forever. These pin the backoff at the boundary the trigger owns —
// ask-ledger.test.js owns the schedule arithmetic itself.
// ============================================
describe('findTriggeredCategory — ask ledger', () => {
  const glutenUser = () => ({});
  const hits = (n) => ({ wheat: n });

  it('still fires the first time, with an empty ledger', () => {
    const user = glutenUser();
    const ledger = readLedger(user);
    expect(findTriggeredCategory(user, hits(1), effectiveRestrictions(user), ['wheat'], ledger))
      .toBe('gluten_free');
  });

  it('does NOT re-fire on the very next appearance after being shown', () => {
    // The bug: this returned 'gluten_free' again, and again, indefinitely.
    const user = glutenUser();
    let ledger = recordShown(readLedger(user), 'gluten_free', 1);
    expect(findTriggeredCategory(user, hits(2), effectiveRestrictions(user), ['wheat'], ledger))
      .toBe(null);
  });

  it('re-fires once enough further appearances have accumulated', () => {
    const user = glutenUser();
    let ledger = recordShown(readLedger(user), 'gluten_free', 1);
    expect(findTriggeredCategory(user, hits(4), effectiveRestrictions(user), ['wheat'], ledger))
      .toBe('gluten_free');
  });

  it('never re-fires once answered', () => {
    const user = glutenUser();
    let ledger = recordOutcome(recordShown(readLedger(user), 'gluten_free', 1), 'gluten_free', 'accepted');
    expect(findTriggeredCategory(user, hits(99), effectiveRestrictions(user), ['wheat'], ledger))
      .toBe(null);
  });

  it('measures backoff against the CATEGORY appearance count, summing its discriminators', () => {
    // gluten_free's discriminators are wheat/barley/rye — the clock is their
    // sum, which is what appearancesForCategory exists to keep in one place.
    expect(appearancesForCategory('gluten_free', { wheat: 2, barley: 1, rye: 1 })).toBe(4);
    const user = glutenUser();
    let ledger = recordShown(readLedger(user), 'gluten_free', 1);
    // 1 + 3 required: wheat alone is short, but wheat+barley clears it.
    expect(findTriggeredCategory(user, { wheat: 3 }, effectiveRestrictions(user), ['wheat'], ledger))
      .toBe(null);
    expect(findTriggeredCategory(user, { wheat: 3, barley: 1 }, effectiveRestrictions(user), ['wheat'], ledger))
      .toBe('gluten_free');
  });

  it('honours a legacy declined_asks entry once folded in', () => {
    const user = { declined_asks: ['gluten_free'] };
    const ledger = withLegacyDeclines(readLedger(user), user);
    expect(findTriggeredCategory(user, hits(9), effectiveRestrictions(user), ['wheat'], ledger))
      .toBe(null);
  });

  it('falls back to declined_asks when NO ledger is passed', () => {
    // An optional argument must never default toward MORE asking.
    const user = { declined_asks: ['gluten_free'] };
    expect(findTriggeredCategory(user, hits(9), effectiveRestrictions(user), ['wheat']))
      .toBe(null);
  });

  it('the global cooldown suppresses an unrelated category too', () => {
    const user = glutenUser();
    const ledger = recordOutcome(readLedger(user), 'peanut', 'soft');
    expect(findTriggeredCategory(user, hits(5), effectiveRestrictions(user), ['wheat'], ledger))
      .toBe(null);
  });
});
