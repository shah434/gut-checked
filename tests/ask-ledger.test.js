import { describe, it, expect } from 'vitest';
import {
  readLedger, canAsk, recordShown, recordOutcome, recordScan,
  stopAsking, resumeAsking, withLegacyDeclines, resetAsk, loadLedger, dietClock, DIET_ASK_KEY, __test,
  askShownCount, shouldOfferStop, STOP_ASKING_TOKEN, RESUME_ASKING_TOKEN,
} from '../src/ask-ledger.js';

const { MAX_SOFT, COOLDOWN_SCANS } = __test;

describe('readLedger — never throws, never partial', () => {
  it('returns a fresh ledger for absent, null and non-object state', () => {
    for (const user of [undefined, null, {}, { ask_state: null }, { ask_state: 'nope' }, { ask_state: [] }]) {
      expect(readLedger(user)).toEqual({ scans: 0, all_scans: 0, cooldown_until: 0, stopped: false, asks: {} });
    }
  });

  it('drops garbage entries but keeps good ones alongside them', () => {
    const l = readLedger({ ask_state: { scans: 4, asks: {
      peanut: { shown: 2, at_appearances: 3, at_scan: 1, soft: 0, outcome: null },
      broken: 'not an object',
      alsobroken: null,
    } } });
    expect(Object.keys(l.asks)).toEqual(['peanut']);
    expect(l.scans).toBe(4);
  });

  it('coerces negative and non-numeric counters to 0 rather than trusting them', () => {
    const l = readLedger({ ask_state: { scans: -5, asks: { peanut: { shown: 'x', at_appearances: -2 } } } });
    expect(l.scans).toBe(0);
    expect(l.asks.peanut).toEqual({ shown: 0, at_appearances: 0, at_scan: 0, soft: 0, outcome: null });
  });

  it('drops an outcome it does not recognize instead of preserving it', () => {
    // An unknown outcome must never be able to retire an ask — that is the
    // failure direction that silently loses a safety prompt.
    const l = readLedger({ ask_state: { asks: { peanut: { shown: 1, outcome: 'weird' } } } });
    expect(l.asks.peanut.outcome).toBe(null);
    expect(canAsk(l, 'peanut', 99)).toBe(true);
  });
});

describe('canAsk — the ignore backoff', () => {
  it('asks freely when never asked before', () => {
    expect(canAsk(readLedger({}), 'peanut', 1)).toBe(true);
  });

  it('does not re-ask on the very next appearance', () => {
    // The actual bug: peanut appeared again, so the old code asked again.
    let l = recordShown(readLedger({}), 'peanut', 1);
    expect(canAsk(l, 'peanut', 2)).toBe(false);
  });

  it('re-asks after 3 more appearances, then after 8 more, then never', () => {
    let l = recordShown(readLedger({}), 'peanut', 1);
    expect(canAsk(l, 'peanut', 3)).toBe(false);
    expect(canAsk(l, 'peanut', 4)).toBe(true);      // 1 + 3

    l = recordShown(l, 'peanut', 4);
    expect(canAsk(l, 'peanut', 11)).toBe(false);
    expect(canAsk(l, 'peanut', 12)).toBe(true);     // 4 + 8

    l = recordShown(l, 'peanut', 12);
    expect(canAsk(l, 'peanut', 9999)).toBe(false);  // retired for good
  });

  it('measures the gap from the appearance count at SEND time, per ask', () => {
    let l = recordShown(readLedger({}), 'peanut', 10);
    expect(canAsk(l, 'peanut', 12)).toBe(false);
    expect(canAsk(l, 'peanut', 13)).toBe(true);
  });

  it('keeps separate budgets per key', () => {
    let l = recordShown(readLedger({}), 'peanut', 1);
    expect(canAsk(l, 'peanut', 2)).toBe(false);
    expect(canAsk(l, 'sesame', 2)).toBe(true);
  });

  it('gives once-ever behaviour to asks with no appearance count', () => {
    // diet_pick / kitchen_report pass 0 and can never satisfy a gap.
    let l = recordShown(readLedger({}), 'diet_pick', 0);
    expect(canAsk(l, 'diet_pick', 0)).toBe(false);
  });
});

describe('canAsk — terminal outcomes', () => {
  it('never re-asks after accepted or declined', () => {
    for (const outcome of ['accepted', 'declined']) {
      const l = recordOutcome(recordShown(readLedger({}), 'peanut', 1), 'peanut', outcome);
      expect(canAsk(l, 'peanut', 9999)).toBe(false);
    }
  });

  it(`retires after ${MAX_SOFT} soft replies — sooner than the ignore budget`, () => {
    let l = readLedger({});
    l = recordOutcome(recordShown(l, 'peanut', 1), 'peanut', 'soft');
    l = { ...l, scans: 99 };                       // clear the cooldown
    expect(canAsk(l, 'peanut', 5)).toBe(true);     // one soft: comes back

    l = recordOutcome(recordShown(l, 'peanut', 5), 'peanut', 'soft');
    l = { ...l, scans: 199 };
    expect(canAsk(l, 'peanut', 9999)).toBe(false); // two softs: done
  });

  it('a re-ask reopens the question, clearing a stale soft outcome', () => {
    let l = recordOutcome(recordShown(readLedger({}), 'peanut', 1), 'peanut', 'soft');
    l = recordShown(l, 'peanut', 5);
    expect(l.asks.peanut.outcome).toBe(null);
    expect(l.asks.peanut.soft).toBe(1);            // the soft COUNT survives
  });
});

describe('the global cooldown', () => {
  it('suppresses an opening ask about a DIFFERENT thing after a negative answer', () => {
    let l = recordOutcome(readLedger({}), 'peanut', 'soft');
    expect(canAsk(l, 'sesame', 5)).toBe(false);
    for (let i = 0; i < COOLDOWN_SCANS; i++) l = recordScan(l);
    expect(canAsk(l, 'sesame', 5)).toBe(true);
  });

  it('does NOT suppress a follow-up inside an exchange the user engaged with', () => {
    const l = recordOutcome(readLedger({}), 'peanut', 'soft');
    expect(canAsk(l, 'sesame', 5, { opening: false })).toBe(true);
  });

  it('an accepted answer clears the cooldown instead of arming it', () => {
    let l = recordOutcome(readLedger({}), 'peanut', 'soft');
    expect(canAsk(l, 'sesame', 5)).toBe(false);
    l = recordOutcome(l, 'wheat', 'accepted');
    expect(canAsk(l, 'sesame', 5)).toBe(true);
  });

  it('declined arms the cooldown too, not just soft', () => {
    const l = recordOutcome(readLedger({}), 'peanut', 'declined');
    expect(canAsk(l, 'sesame', 5)).toBe(false);
  });
});

describe('recordScan — the clock', () => {
  it('advances only when called, so a cache hit can never fast-forward a backoff', () => {
    let l = readLedger({});
    l = recordScan(recordScan(l));
    expect(l.scans).toBe(2);
  });
});

describe('the hard stop', () => {
  it('silences every ask, including follow-ups, until resumed', () => {
    const l = stopAsking(readLedger({}));
    expect(canAsk(l, 'peanut', 9999)).toBe(false);
    expect(canAsk(l, 'peanut', 9999, { opening: false })).toBe(false);
    expect(canAsk(resumeAsking(l), 'peanut', 1)).toBe(true);
  });
});

describe('withLegacyDeclines', () => {
  it('folds an existing declined_asks array in as real declines', () => {
    const l = withLegacyDeclines(readLedger({}), { declined_asks: ['peanut', 'jain'] });
    expect(canAsk(l, 'peanut', 9999)).toBe(false);
    expect(canAsk(l, 'jain', 9999)).toBe(false);
  });

  it('never overwrites a ledger entry with the legacy array', () => {
    let l = recordShown(readLedger({}), 'peanut', 1);
    l = withLegacyDeclines(l, { declined_asks: ['peanut'] });
    expect(l.asks.peanut.outcome).toBe(null);      // ledger wins
    expect(l.asks.peanut.shown).toBe(1);
  });

  it('ignores a malformed array without throwing', () => {
    const l = withLegacyDeclines(readLedger({}), { declined_asks: [null, 42, 'peanut'] });
    expect(Object.keys(l.asks)).toEqual(['peanut']);
  });
});

describe('purity', () => {
  it('never mutates the ledger it is given', () => {
    const l = readLedger({ ask_state: { scans: 1, asks: { peanut: { shown: 1 } } } });
    const snapshot = JSON.parse(JSON.stringify(l));
    recordShown(l, 'peanut', 5);
    recordOutcome(l, 'peanut', 'declined');
    recordScan(l);
    stopAsking(l);
    expect(l).toEqual(snapshot);
  });
});

describe('resetAsk — a tool is not a question', () => {
  it('wipes the record so the ask can fire again', () => {
    // The add loop recorded 'accepted' when the user opened its picker, and
    // 'accepted' is terminal — so ONE successful use switched the loop off
    // permanently and the next scan fell through to the old category ask
    // (found live, 2026-07-27). Retirement must come from rejection, never
    // from success.
    let l = recordOutcome(recordShown(readLedger({}), 'rule_add', 0), 'rule_add', 'accepted');
    expect(canAsk(l, 'rule_add', 0)).toBe(false);
    l = resetAsk(l, 'rule_add');
    expect(canAsk(l, 'rule_add', 0)).toBe(true);
  });

  it('clears the global cooldown too', () => {
    let l = recordOutcome(readLedger({}), 'peanut', 'soft');
    expect(canAsk(l, 'sesame', 5)).toBe(false);
    l = resetAsk(l, 'rule_add');
    expect(canAsk(l, 'sesame', 5)).toBe(true);
  });

  it('leaves other asks untouched', () => {
    let l = recordOutcome(readLedger({}), 'peanut', 'declined');
    l = resetAsk(l, 'rule_add');
    expect(canAsk(l, 'peanut', 99)).toBe(false);
  });

  it('does not mutate its input', () => {
    const l = recordOutcome(recordShown(readLedger({}), 'rule_add', 0), 'rule_add', 'accepted');
    const snap = JSON.parse(JSON.stringify(l));
    resetAsk(l, 'rule_add');
    expect(l).toEqual(snap);
  });
});

// ============================================
// loadLedger + the diet ask's legacy seeding (2026-07-28).
//
// `diet_ask_sent_at` was the diet ask's one-shot marker. Moving that question
// onto the ledger means every user already carrying the timestamp needs a
// starting position — without one they all become eligible the moment the
// deploy lands and get re-asked in a single burst.
// ============================================
describe('loadLedger — legacy diet marker', () => {
  it('seeds a shown-once entry for a user carrying the old timestamp', () => {
    const l = loadLedger({ diet_ask_sent_at: '2026-07-01T00:00:00Z' });
    expect(l.asks[DIET_ASK_KEY].shown).toBe(1);
  });

  it('seeds it as ignored, not declined — silence is not an answer', () => {
    const l = loadLedger({ diet_ask_sent_at: '2026-07-01T00:00:00Z' });
    expect(l.asks[DIET_ASK_KEY].outcome).toBe(null);
  });

  it('starts the backoff gap from NOW, so nobody is re-asked on deploy day', () => {
    const user = { diet_ask_sent_at: '2026-07-01T00:00:00Z', ask_state: { scans: 40 } };
    const l = loadLedger(user);
    expect(l.asks[DIET_ASK_KEY].at_appearances).toBe(40);
    expect(canAsk(l, DIET_ASK_KEY, 40)).toBe(false);
    // ...and arrives normally three scans later.
    expect(canAsk(l, DIET_ASK_KEY, 43)).toBe(true);
  });

  it('never overwrites a real ledger entry with the legacy seed', () => {
    const user = {
      diet_ask_sent_at: '2026-07-01T00:00:00Z',
      ask_state: { scans: 5, asks: { [DIET_ASK_KEY]: { shown: 2, at_appearances: 5, at_scan: 5, soft: 0, outcome: 'accepted' } } },
    };
    expect(loadLedger(user).asks[DIET_ASK_KEY].outcome).toBe('accepted');
  });

  it('leaves a user who never saw the ask completely untouched', () => {
    expect(loadLedger({}).asks[DIET_ASK_KEY]).toBeUndefined();
    expect(canAsk(loadLedger({}), DIET_ASK_KEY, 0)).toBe(true);
  });

  it('still folds legacy declines, so it can replace the old two-call idiom', () => {
    expect(loadLedger({ declined_asks: ['peanut'] }).asks.peanut.outcome).toBe('declined');
  });
});

// ============================================
// Two clocks (2026-07-28). Found live: three cache hits in a row froze the
// diet re-ask, because it was reading the counter that deliberately excludes
// them. The arithmetic was right; the counter was the wrong one.
// ============================================
describe('recordScan — evidence clock vs diet clock', () => {
  it('a cache hit advances the diet clock but not the appearance clock', () => {
    const l = recordScan(readLedger({}), { newEvidence: false });
    expect(l.scans).toBe(0);
    expect(dietClock(l)).toBe(1);
  });

  it('a new-evidence scan advances both', () => {
    const l = recordScan(readLedger({}));
    expect(l.scans).toBe(1);
    expect(dietClock(l)).toBe(1);
  });

  // The reason the exclusion exists at all, and why it must stay for asks
  // that ARE evidence-driven: re-scanning one packet must not fast-forward a
  // peanut backoff window.
  it('re-scanning the same packet never advances the appearance clock', () => {
    let l = readLedger({});
    for (let i = 0; i < 10; i++) l = recordScan(l, { newEvidence: false });
    expect(l.scans).toBe(0);
    expect(dietClock(l)).toBe(10);
  });

  it('the diet re-ask now arrives for a user whose scans are all cache hits', () => {
    let l = recordScan(readLedger({}));                 // scan 1, fires
    l = recordShown(l, DIET_ASK_KEY, dietClock(l));
    for (let i = 0; i < 3; i++) l = recordScan(l, { newEvidence: false });
    expect(canAsk(l, DIET_ASK_KEY, dietClock(l))).toBe(true);
  });

  it('backfills all_scans from scans for a ledger written before it existed', () => {
    const l = readLedger({ ask_state: { scans: 7, asks: {} } });
    expect(dietClock(l)).toBe(7);
  });
});

// The global stop offer (2026-08-14) — stopAsking/resumeAsking existed with
// nothing calling them; these cover the gate that decides when the button
// riding a "no" is offered at all.
describe('shouldOfferStop — the global off switch rides a REPEAT no, never first contact', () => {
  const KEY = 'diet';

  it('is silent on the first showing — one ask is not grounds for a terminal option', () => {
    const l = recordShown(readLedger({}), KEY, 0);
    expect(askShownCount(l, KEY)).toBe(1);
    expect(shouldOfferStop(l, KEY)).toBe(false);
  });

  it('offers on the second showing (the +3 rung) and the third (the +8 rung)', () => {
    let l = recordShown(readLedger({}), KEY, 0);
    l = recordShown(l, KEY, 3);
    expect(askShownCount(l, KEY)).toBe(2);
    expect(shouldOfferStop(l, KEY)).toBe(true);

    l = recordShown(l, KEY, 8);
    expect(askShownCount(l, KEY)).toBe(3);
    expect(shouldOfferStop(l, KEY)).toBe(true);
  });

  it('never offers for an ask that has not been shown at all', () => {
    expect(shouldOfferStop(readLedger({}), KEY)).toBe(false);
    expect(askShownCount(readLedger({}), KEY)).toBe(0);
  });

  it('does not re-offer to someone who already stopped', () => {
    let l = recordShown(readLedger({}), KEY, 0);
    l = recordShown(l, KEY, 3);
    expect(shouldOfferStop(stopAsking(l), KEY)).toBe(false);
  });

  it('is per-ask — a repeat diet ask does not arm the offer on an untouched category', () => {
    let l = recordShown(readLedger({}), KEY, 0);
    l = recordShown(l, KEY, 3);
    expect(shouldOfferStop(l, KEY)).toBe(true);
    expect(shouldOfferStop(l, 'gluten_free')).toBe(false);
  });

  it('survives a corrupt ledger rather than throwing', () => {
    expect(shouldOfferStop(null, KEY)).toBe(false);
    expect(askShownCount(null, KEY)).toBe(0);
    expect(askShownCount({ asks: { [KEY]: { shown: 'lots' } } }, KEY)).toBe(0);
  });

  it('threshold sits inside the backoff schedule it is described against', () => {
    // If BACKOFF_APPEARANCES ever shrinks below the offer threshold, the
    // button could only ever appear on a showing that can no longer happen.
    expect(__test.STOP_OFFER_AFTER_SHOWINGS).toBeLessThanOrEqual(__test.BACKOFF_APPEARANCES.length);
  });
});

describe('stop/resume tokens — the button id IS the typed phrase', () => {
  it('stopAsking closes every ask, resumeAsking reopens them', () => {
    const l = recordShown(readLedger({}), 'diet', 0);
    expect(canAsk(stopAsking(l), 'anything')).toBe(false);
    expect(canAsk(resumeAsking(stopAsking(l)), 'anything')).toBe(true);
  });

  it('resuming also clears a cooldown left behind by the no that preceded it', () => {
    const stopped = { ...stopAsking(readLedger({})), scans: 1, cooldown_until: 9 };
    expect(resumeAsking(stopped).cooldown_until).toBe(0);
    expect(canAsk(resumeAsking(stopped), 'fresh')).toBe(true);
  });

  it('tokens are the literal phrases commands.js matches, so a tap and typing are one path', () => {
    expect(STOP_ASKING_TOKEN).toBe('stop asking');
    expect(RESUME_ASKING_TOKEN).toBe('start asking');
    // WhatsApp caps a button title at 20 chars; the id has no such cap, but
    // an id that cannot also be typed comfortably defeats the shared path.
    expect(STOP_ASKING_TOKEN.length).toBeLessThanOrEqual(20);
  });
});
