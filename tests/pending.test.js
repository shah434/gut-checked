// ============================================
// pending.test.js — tests for the validated pending record
// Run: npm test
// ============================================
// No network — pure serialize/validate logic. The intent objects here are
// hand-made stand-ins for what classify() emits (classify is frozen, so the
// shape is stable). The real bot-emitted intents meet this code at the wiring
// step, which is tested locally.
// ============================================

import { describe, it, expect } from 'vitest';
import { serializePending, readPending } from '../src/pending.js';

// A minimal valid intent, shaped like classify() output.
function intent(journey = 'food', params = {}) {
  return { journey, params, prompt_blocks: ['general'] };
}

// ── ROUND TRIP: serialize then read gives the same thing back ───────────────
describe('pending — round trip', () => {

  it('city need round-trips', () => {
    const stored = serializePending({ need: 'city', intent: intent('tithi') });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.need).toBe('city');
    expect(back.intent.journey).toBe('tithi');
    expect(back.choices).toBeUndefined();
  });

  // The 'strictness' need was DELETED 2026-07-28 with strictness.js. It had
  // not been armed by anything for weeks — no community has levels — so this
  // pins that it is refused rather than silently accepted.
  it('refuses the retired strictness need', () => {
    expect(serializePending({ need: 'strictness', intent: intent() })).toBe(null);
  });

  it('diet_pick need round-trips (P1-39)', () => {
    const stored = serializePending({ need: 'diet_pick', intent: intent('food') });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.need).toBe('diet_pick');
    expect(back.intent.journey).toBe('food');
  });

  it('city_pick round-trips WITH choices', () => {
    const choices = [
      { name: 'London', admin1: 'England', country: 'United Kingdom' },
      { name: 'London', admin1: 'Ontario', country: 'Canada' },
    ];
    const stored = serializePending({ need: 'city_pick', intent: intent('sunset'), choices });
    const back = readPending(stored);
    expect(back.need).toBe('city_pick');
    expect(back.choices.length).toBe(2);
    expect(back.choices[0].name).toBe('London');
  });

  it('product_pick round-trips WITH choices (plain product-name strings)', () => {
    const choices = ['OREO ORIGINAL', 'Oreo Chocolate', 'Oreo Double Creme'];
    const stored = serializePending({ need: 'product_pick', intent: intent('food'), choices });
    const back = readPending(stored);
    expect(back.need).toBe('product_pick');
    expect(back.choices).toEqual(choices);
  });

  it('reminder_confirm round-trips WITH the reminder payload', () => {
    const reminder = {
      type: 'sunset', day: 'today',
      send_at: '2026-06-16T23:30:00.000Z',
      sun_time: '2026-06-17T00:30:00.000Z',
      display: '08:30 PM', city: 'New York, NY, USA',
    };
    const stored = serializePending({ need: 'reminder_confirm', intent: intent('sunset'), reminder });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.need).toBe('reminder_confirm');
    expect(back.reminder.type).toBe('sunset');
    expect(back.reminder.send_at).toBe('2026-06-16T23:30:00.000Z');
    expect(back.reminder.display).toBe('08:30 PM');
  });

  it('refuses reminder_confirm without a valid reminder', () => {
    expect(serializePending({ need: 'reminder_confirm', intent: intent('sunset') })).toBeNull();
    expect(serializePending({ need: 'reminder_confirm', intent: intent('sunset'), reminder: { type: 'noon' } })).toBeNull();
    expect(serializePending({ need: 'reminder_confirm', intent: intent('sunset'), reminder: { type: 'sunset', send_at: 'nope', sun_time: 'x', display: 'y', city: 'z' } })).toBeNull();
  });

  it('swap_offer round-trips WITH the swap payload', () => {
    const swap = { text: 'Coke Zero Sugar has no sugar at all.', tier: 'verified' };
    const stored = serializePending({ need: 'swap_offer', intent: intent('food'), swap });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.need).toBe('swap_offer');
    expect(back.swap).toEqual(swap);
  });

  it('refuses swap_offer without a valid swap', () => {
    expect(serializePending({ need: 'swap_offer', intent: intent('food') })).toBeNull();
    expect(serializePending({ need: 'swap_offer', intent: intent('food'), swap: { text: '' } })).toBeNull();
    expect(serializePending({ need: 'swap_offer', intent: intent('food'), swap: { text: 'x', tier: 'bogus' } })).toBeNull();
  });

  it('category_pick round-trips WITH categoryId and choices (P1-40/41)', () => {
    const stored = serializePending({
      need: 'category_pick', intent: intent('food'),
      categoryId: 'gluten_free', choices: ['Gluten-free', 'None — just those ingredients'],
    });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.need).toBe('category_pick');
    expect(back.categoryId).toBe('gluten_free');
    expect(back.choices).toEqual(['Gluten-free', 'None — just those ingredients']);
  });

  it('variance_pick round-trips WITH tag (Jain migration Phase 2/4)', () => {
    const stored = serializePending({ need: 'variance_pick', intent: intent('food'), tag: 'potato' });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.need).toBe('variance_pick');
    expect(back.tag).toBe('potato');
  });

  // jain_customize_pick was DELETED 2026-08-14 with the WhatsApp picker it
  // armed. Asserted as REFUSED rather than removed: a pending armed before
  // the deploy is still sitting in a column for up to 30 minutes, and it must
  // read as corrupt (start fresh) rather than resurrect a picker that no
  // longer has a handler.
  it('jain_customize_pick no longer serializes, so a stale one cannot re-arm', () => {
    expect(serializePending({
      need: 'jain_customize_pick', intent: intent('food'),
      choices: ['potato', 'other_root_veg', 'onion'],
    })).toBeNull();
    expect(readPending(JSON.stringify({
      need: 'jain_customize_pick', intent: intent('food'),
      choices: ['potato'], created_at: new Date().toISOString(),
    }))).toBeNull();
  });

  it('reset_confirm round-trips (P1-52b)', () => {
    const stored = serializePending({ need: 'reset_confirm', intent: intent('food') });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.need).toBe('reset_confirm');
    expect(back.tag).toBeUndefined();
  });

  // remove_confirm was removed entirely (2026-07-26) — allergy-tier
  // unflagging no longer gets an extra Yes/Cancel step, so it's no longer a
  // valid need at all.
  it('remove_confirm is no longer a recognized need', () => {
    expect(serializePending({ need: 'remove_confirm', intent: intent('food'), tags: ['peanut'] })).toBeNull();
    expect(readPending(JSON.stringify({ need: 'remove_confirm', intent: intent('food'), tags: ['peanut'] }))).toBeNull();
  });

  // 2026-07-25 (bug 2 of the diet-switch fix): holds the ORIGINAL free-text
  // message so a "Yes" confirmation can just re-run it.
  it('diet_switch_confirm round-trips WITH the original text', () => {
    const stored = serializePending({ need: 'diet_switch_confirm', intent: intent('food'), text: 'im vegetarian' });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.need).toBe('diet_switch_confirm');
    expect(back.text).toBe('im vegetarian');
  });

  it('diet_switch_confirm without text → null', () => {
    expect(serializePending({ need: 'diet_switch_confirm', intent: intent('food') })).toBeNull();
  });

  it('rule_remove_pick round-trips WITH choices (P1-52 quick-edit picker)', () => {
    const stored = serializePending({
      need: 'rule_remove_pick', intent: intent('food'), choices: ['peanut', 'potato'],
    });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.need).toBe('rule_remove_pick');
    expect(back.choices).toEqual(['peanut', 'potato']);
  });

  it('refuses rule_remove_pick with no choices', () => {
    expect(serializePending({ need: 'rule_remove_pick', intent: intent('food') })).toBeNull();
    expect(serializePending({ need: 'rule_remove_pick', intent: intent('food'), choices: [] })).toBeNull();
  });

  it('rule_clear_confirm round-trips WITH the rules it confirmed', () => {
    const stored = serializePending({
      need: 'rule_clear_confirm', intent: intent('food'), choices: ['peanut', 'category:gluten_free'],
    });
    const back = readPending(stored);
    expect(back.need).toBe('rule_clear_confirm');
    expect(back.choices).toEqual(['peanut', 'category:gluten_free']);
  });

  it('refuses rule_clear_confirm with no rules to clear', () => {
    expect(serializePending({ need: 'rule_clear_confirm', intent: intent('food') })).toBeNull();
  });

  // The UNPROMPTED picker (the removal loop's offer) expires in 5 minutes
  // rather than 30. Silence is the intended way to leave that loop, but a
  // pending armed for half an hour after the user walked away is a tripwire,
  // not a quiet exit — it resolves ahead of every other handler.
  it('the auto-offered picker expires far sooner than one the user opened', () => {
    const twentyMinsAgo = Date.now() - 20 * 60 * 1000;
    const asked = JSON.parse(serializePending({
      need: 'rule_remove_pick', intent: intent('food'), choices: ['peanut'],
    }));
    const offered = JSON.parse(serializePending({
      need: 'rule_remove_pick', intent: intent('food'), choices: ['peanut'], auto: true,
    }));
    expect(offered.auto).toBe(true);
    expect(asked.auto).toBeUndefined();

    expect(readPending(JSON.stringify({ ...asked, created_at: twentyMinsAgo }))).not.toBeNull();
    expect(readPending(JSON.stringify({ ...offered, created_at: twentyMinsAgo }))).toBeNull();
  });

  it('rule_remove_more round-trips with just need + intent', () => {
    const stored = serializePending({ need: 'rule_remove_more', intent: intent('food') });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.need).toBe('rule_remove_more');
  });


  it('preserves intent params through the round trip', () => {
    const stored = serializePending({
      need: 'city',
      intent: intent('restaurant', { city_raw: 'Surat' }),
    });
    const back = readPending(stored);
    expect(back.intent.params.city_raw).toBe('Surat');
  });
});

// ── SERIALIZE REFUSES bad input (returns null, never stores garbage) ────────
describe('pending — serialize refuses bad input', () => {

  it('unknown need → null', () => {
    expect(serializePending({ need: 'banana', intent: intent() })).toBeNull();
  });

  it('missing intent → null', () => {
    expect(serializePending({ need: 'city', intent: null })).toBeNull();
  });

  it('intent with unknown journey → null', () => {
    expect(serializePending({ need: 'city', intent: intent('sportsball') })).toBeNull();
  });

  it('city_pick with no choices → null', () => {
    expect(serializePending({ need: 'city_pick', intent: intent('sunset') })).toBeNull();
  });

  it('city_pick with empty choices array → null', () => {
    expect(serializePending({ need: 'city_pick', intent: intent('sunset'), choices: [] })).toBeNull();
  });

  it('product_pick with no choices → null', () => {
    expect(serializePending({ need: 'product_pick', intent: intent('food') })).toBeNull();
  });

  it('product_pick with empty choices array → null', () => {
    expect(serializePending({ need: 'product_pick', intent: intent('food'), choices: [] })).toBeNull();
  });

  it('category_pick without categoryId → null', () => {
    expect(serializePending({ need: 'category_pick', intent: intent('food'), choices: ['A', 'B'] })).toBeNull();
  });

  it('category_pick without choices → null', () => {
    expect(serializePending({ need: 'category_pick', intent: intent('food'), categoryId: 'vegan' })).toBeNull();
  });

  it('category_pick with empty choices array → null', () => {
    expect(serializePending({ need: 'category_pick', intent: intent('food'), categoryId: 'vegan', choices: [] })).toBeNull();
  });

  it('variance_pick without a tag → null', () => {
    expect(serializePending({ need: 'variance_pick', intent: intent('food') })).toBeNull();
  });

  it('variance_pick with a non-string tag → null', () => {
    expect(serializePending({ need: 'variance_pick', intent: intent('food'), tag: 123 })).toBeNull();
  });

});

// ── READ resets on ANY corruption (returns null, never throws) ──────────────
describe('pending — read validates and resets', () => {

  it('null stored value → null', () => {
    expect(readPending(null)).toBeNull();
  });

  it('empty string → null', () => {
    expect(readPending('')).toBeNull();
  });

  it('unparseable JSON → null (no throw)', () => {
    expect(readPending('{not json')).toBeNull();
  });

  it('valid JSON but not an object → null', () => {
    expect(readPending('"just a string"')).toBeNull();
    expect(readPending('42')).toBeNull();
  });

  it('object with unknown need → null', () => {
    expect(readPending(JSON.stringify({ need: 'xyz', intent: intent() }))).toBeNull();
  });

  it('object with bad intent journey → null', () => {
    expect(readPending(JSON.stringify({ need: 'city', intent: { journey: 'nope' } }))).toBeNull();
  });

  it('city_pick missing choices → null', () => {
    expect(readPending(JSON.stringify({ need: 'city_pick', intent: intent('sunset') }))).toBeNull();
  });

  it('city_pick with non-array choices → null', () => {
    expect(readPending(JSON.stringify({
      need: 'city_pick', intent: intent('sunset'), choices: 'oops',
    }))).toBeNull();
  });

  it('product_pick missing choices → null', () => {
    expect(readPending(JSON.stringify({ need: 'product_pick', intent: intent('food') }))).toBeNull();
  });

  it('product_pick with empty choices → null', () => {
    expect(readPending(JSON.stringify({
      need: 'product_pick', intent: intent('food'), choices: [],
    }))).toBeNull();
  });

  it('accepts a pre-parsed object (not just a string)', () => {
    const back = readPending({ need: 'city', intent: intent('tithi') });
    expect(back.need).toBe('city');
  });
});

// ── INTENT params tolerance: shallow validation only ────────────────────────
describe('pending — intent validation is shallow by design', () => {

  it('intent with no params is fine (params optional)', () => {
    const stored = serializePending({ need: 'city', intent: { journey: 'food' } });
    expect(stored).not.toBeNull();
    expect(readPending(stored).intent.journey).toBe('food');
  });

  it('intent with non-object params → rejected', () => {
    expect(serializePending({
      need: 'city', intent: { journey: 'food', params: 'nope' },
    })).toBeNull();
  });
});

// 2026-08-14 — variance_pick can optionally carry a swap suggestion, so
// "Find a swap" is answerable while the ask is riding a verdict. Optional
// and separately validated from swap_offer's own required one.
describe('variance_pick — optional swap payload', () => {
  const intent = () => ({ journey: 'food', params: {} });
  const swap = { tier: 'generic', text: 'Look for a lower-sodium version.' };

  it('serializes and round-trips with a swap attached', () => {
    const rec = serializePending({ need: 'variance_pick', intent: intent(), tag: 'potato', swap });
    expect(rec).not.toBeNull();
    const back = readPending(rec);
    expect(back.tag).toBe('potato');
    expect(back.swap).toEqual(swap);
  });

  it('still serializes fine with no swap at all — most variance asks have none', () => {
    const rec = serializePending({ need: 'variance_pick', intent: intent(), tag: 'potato' });
    expect(rec).not.toBeNull();
    expect('swap' in readPending(rec)).toBe(false);
  });

  it('refuses a malformed swap rather than storing it silently', () => {
    expect(serializePending({ need: 'variance_pick', intent: intent(), tag: 'potato', swap: { bad: true } }))
      .toBeNull();
  });

  it('a stored record with a malformed swap reads back as corrupt (null), not partially trusted', () => {
    const raw = JSON.stringify({
      need: 'variance_pick', intent: intent(), tag: 'potato', swap: { bad: true },
      created_at: new Date().toISOString(),
    });
    expect(readPending(raw)).toBeNull();
  });
});
