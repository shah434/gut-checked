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

  it('strictness need round-trips', () => {
    const stored = serializePending({ need: 'strictness', intent: intent('food') });
    const back = readPending(stored);
    expect(back.need).toBe('strictness');
    expect(back.intent.journey).toBe('food');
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

  it('jain_customize_pick round-trips WITH choices (self-serve ingredient picker fast-follow)', () => {
    const stored = serializePending({
      need: 'jain_customize_pick', intent: intent('food'),
      choices: ['potato', 'other_root_veg', 'onion'],
    });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.need).toBe('jain_customize_pick');
    expect(back.choices).toEqual(['potato', 'other_root_veg', 'onion']);
  });

  it('reset_confirm round-trips (P1-52b)', () => {
    const stored = serializePending({ need: 'reset_confirm', intent: intent('food') });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.need).toBe('reset_confirm');
    expect(back.tag).toBeUndefined();
  });

  it('remove_confirm round-trips WITH tags, accepting a single `tag` for caller convenience (P1-52b allergy extra-confirm)', () => {
    const stored = serializePending({ need: 'remove_confirm', intent: intent('food'), tag: 'peanut' });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.need).toBe('remove_confirm');
    expect(back.tags).toEqual(['peanut']);
  });

  // 2026-07-25 multi-target unflag fix: remove_confirm now covers several
  // allergy tags with ONE confirmation instead of forcing them one at a time.
  it('remove_confirm round-trips with MULTIPLE tags', () => {
    const stored = serializePending({ need: 'remove_confirm', intent: intent('food'), tags: ['peanut', 'shellfish'] });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.tags).toEqual(['peanut', 'shellfish']);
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

  it('kitchen_report_offer round-trips (P1-56)', () => {
    const stored = serializePending({ need: 'kitchen_report_offer', intent: intent('food') });
    expect(stored).not.toBeNull();
    const back = readPending(stored);
    expect(back.need).toBe('kitchen_report_offer');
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

  it('jain_customize_pick without choices → null', () => {
    expect(serializePending({ need: 'jain_customize_pick', intent: intent('food') })).toBeNull();
  });

  it('jain_customize_pick with empty choices array → null', () => {
    expect(serializePending({ need: 'jain_customize_pick', intent: intent('food'), choices: [] })).toBeNull();
  });

  it('remove_confirm without a tag → null', () => {
    expect(serializePending({ need: 'remove_confirm', intent: intent('food') })).toBeNull();
  });

  it('remove_confirm with a non-string tag → null', () => {
    expect(serializePending({ need: 'remove_confirm', intent: intent('food'), tag: 123 })).toBeNull();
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

  it('remove_confirm missing tag → null', () => {
    expect(readPending(JSON.stringify({ need: 'remove_confirm', intent: intent('food') }))).toBeNull();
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
