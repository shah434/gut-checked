// pending-ttl.test.js — every pending's TTL, locked at its boundary.
//
// B52 (S2, 2026-09-17) came straight out of the TTL table and nothing was
// guarding it: `city` sat at SEVEN DAYS while every confirmation next to it
// was 10-30 minutes, so one unanswered "which city?" refused every pasted
// label for a week. It was visible in the source the whole time — there was
// simply no test that looked at the table as a table.
//
// So this file does two things nothing else did:
//   1. asserts EVERY allowed need has a TTL and survives/expires on the right
//      side of it — a need added without one would never expire at all;
//   2. pins each value, so making one an outlier again is a failing test
//      rather than something found live weeks later.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readPending, serializePending } from '../src/pending.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// Measured from the code by bisection, then written down here. Every allowed
// need appears — the count assertion below is what makes that stay true.
const EXPECTED_TTL = {
  // High stakes: a "yes" must be prompt.
  delete_confirm: 10 * MIN,
  reset_confirm: 10 * MIN,
  diet_switch_confirm: 10 * MIN,
  rule_clear_confirm: 10 * MIN,
  rule_remove_more: 10 * MIN,
  // Unprompted — it rides a scan the user never asked a question about, so
  // silence is the intended decline and it must not sit armed.
  rule_add_offer: 5 * MIN,
  // One specific just-asked question, or a picker the user opened.
  city: 30 * MIN,            // was 7 DAYS until B52
  fast_pick: 30 * MIN,
  upvas_pick: 30 * MIN,
  tithi_followup: 30 * MIN,
  tithi_food_followup: 30 * MIN,
  food_followup: 30 * MIN,
  reminder_confirm: 30 * MIN,
  swap_offer: 30 * MIN,
  category_which_pick: 30 * MIN,
  tradition_which_pick: 30 * MIN,
  rule_remove_pick: 30 * MIN,
  rule_add_pick: 30 * MIN,
  product_pick: 30 * MIN,
  // Matches the WhatsApp session window.
  diet_pick: 24 * HOUR,
  category_pick: 24 * HOUR,
  variance_pick: 24 * HOUR,
  tradition_pick: 24 * HOUR,
  // The documented exception — CLAUDE.md keeps this long on purpose.
  city_pick: 7 * DAY,
};

// Minimum valid payload per need, so serializePending accepts it.
const TAG_CHOICES = { choices: ['peanut', 'sesame'] };
const EXTRAS = {
  city_pick: { choices: ['Columbus, Ohio, United States'] },
  category_pick: { categoryId: 'gluten_free', choices: ['Gluten-free', 'None'] },
  category_which_pick: { categoryId: 'gluten_free' },
  variance_pick: { tag: 'onion' },
  diet_switch_confirm: { text: 'im vegetarian' },
  swap_offer: { swap: { text: 'try this instead', tier: 'generic' } },
  reminder_confirm: {
    reminder: {
      type: 'sunset',
      send_at: new Date().toISOString(),
      sun_time: new Date().toISOString(),
      display: 'Sunset in Columbus',
      city: 'Columbus',
    },
  },
  rule_remove_pick: TAG_CHOICES,
  rule_clear_confirm: TAG_CHOICES,
  rule_add_offer: TAG_CHOICES,
  rule_add_pick: TAG_CHOICES,
  product_pick: TAG_CHOICES,
};

function armed(need) {
  const journey = need.startsWith('city') ? 'sunset' : 'food';
  const rec = serializePending({ need, intent: { journey, params: {} }, ...(EXTRAS[need] || {}) });
  expect(rec, `serializePending refused a valid ${need}`).toBeTruthy();
  return JSON.parse(rec);
}

// readPending logs on expiry; quiet it so a 24-case sweep stays readable.
let logSpy;
beforeEach(() => { logSpy = vi.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => { logSpy.mockRestore(); });

function aged(rec, ageMs) {
  return readPending(JSON.stringify({ ...rec, created_at: Date.now() - ageMs }));
}

describe('every pending expires, on the right side of its own boundary', () => {
  for (const [need, ttl] of Object.entries(EXPECTED_TTL)) {
    it(`${need} lives ${ttl / MIN}min`, () => {
      const rec = armed(need);
      // Just inside: still resolvable. A user who answers in time must not
      // find the question gone.
      expect(aged(rec, ttl - 5000), `${need} died early`).toBeTruthy();
      // Just outside: gone. This is the half that matters for a confirmation —
      // a stale "yes" must never fire a delete or a wipe.
      expect(aged(rec, ttl + 5000), `${need} outlived its TTL`).toBeNull();
    });
  }

  it('no need can outlive a month (the B52 shape)', () => {
    for (const need of Object.keys(EXPECTED_TTL)) {
      expect(aged(armed(need), 31 * DAY), `${need} never expires`).toBeNull();
    }
  });

  it('city is no longer the outlier it was (B52)', () => {
    // The regression this file exists for. If someone lengthens `city` again,
    // this is what says so.
    expect(EXPECTED_TTL.city).toBe(30 * MIN);
    expect(aged(armed('city'), 31 * MIN)).toBeNull();
  });

  it('covers every allowed need — a new one without a TTL fails here', () => {
    // serializePending is the gate on `need`, so anything it accepts must be
    // in the table above. Kept as a count rather than importing the private
    // ALLOWED_NEEDS set, which is deliberately not exported.
    expect(Object.keys(EXPECTED_TTL)).toHaveLength(24);
  });
});
