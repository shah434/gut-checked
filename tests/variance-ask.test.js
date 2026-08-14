// ============================================
// variance-ask.test.js — pure-logic tests for the contextual overlay
// variance-point override ask (P1-46; generalized from Jain-only to also
// cover BAPS in the strictness-removal migration). findVariancePointToAsk/
// findVariancePointToAsk resolves which category's variance points
// apply from the USER's own overlay (overlayCategoryFor) — so most tests
// here pass a user with an explicit religious_overlay, not `{}`.
// ============================================
import { describe, it, expect } from 'vitest';
import { findVariancePointToAsk, buildVarianceAsk, buildVarianceReask, varianceLabel } from '../src/variance-ask.js';
import { CATEGORIES } from '../src/watchlist.js';
import { readLedger, recordShown, recordOutcome } from '../src/ask-ledger.js';

const jainUser = (extra = {}) => ({ religious_overlay: 'jain', ...extra });
const bapsUser = (extra = {}) => ({ religious_overlay: 'swaminarayan', ...extra });

const evald = (tag) => ({
  mode: 'verdict', verdict: 'not_safe',
  deciding: tag ? { name: 'x', tag, detail: null, violates: 'Jain' } : null,
});

describe('findVariancePointToAsk', () => {
  it('returns the deciding tag when it is a Jain variance point, for a Jain user', () => {
    expect(findVariancePointToAsk(evald('potato'), jainUser())).toBe('potato');
    expect(findVariancePointToAsk(evald('other_root_veg'), jainUser())).toBe('other_root_veg');
    expect(findVariancePointToAsk(evald('honey'), jainUser())).toBe('honey');
    expect(findVariancePointToAsk(evald('sprouted_pulses'), jainUser())).toBe('sprouted_pulses');
  });

  it('returns null for a Jain user on a hard-banned tag, which is never negotiable', () => {
    expect(findVariancePointToAsk(evald('gelatin'), jainUser())).toBeNull();
    expect(findVariancePointToAsk(evald('meat_stock'), jainUser())).toBeNull();
    // A Jain rule that is not a variance point is not askable either.
    expect(findVariancePointToAsk(evald('hing_compounded'), jainUser())).toBeNull();
  });

  // Onion/garlic became Jain variance points on 2026-08-14 — this asserted
  // null for Jain until then, as "the one difference from BAPS".
  it('returns onion/garlic for BOTH traditions now', () => {
    expect(findVariancePointToAsk(evald('onion'), jainUser())).toBe('onion');
    expect(findVariancePointToAsk(evald('garlic'), jainUser())).toBe('garlic');
    expect(findVariancePointToAsk(evald('onion'), bapsUser())).toBe('onion');
    expect(findVariancePointToAsk(evald('garlic'), bapsUser())).toBe('garlic');
  });

  it('returns null for a BAPS user when the deciding tag is a Jain-only variance point (potato) — BAPS has no such flexibility on it', () => {
    expect(findVariancePointToAsk(evald('potato'), bapsUser())).toBeNull();
  });

  it('returns null for a user with no overlay at all — nothing to resolve a variance-point category from', () => {
    expect(findVariancePointToAsk(evald('potato'), {})).toBeNull();
    expect(findVariancePointToAsk(evald('onion'), {})).toBeNull();
  });

  it('returns null when there is no deciding tag (safe verdict, or disclosure mode)', () => {
    expect(findVariancePointToAsk(evald(null), jainUser())).toBeNull();
    expect(findVariancePointToAsk({ mode: 'verdict', verdict: 'safe', deciding: null }, jainUser())).toBeNull();
    expect(findVariancePointToAsk(null, jainUser())).toBeNull();
  });

  it('returns null when the user already has an override for that tag (either direction)', () => {
    const userAllow = jainUser({ ingredient_overrides: [{ tag: 'potato', action: 'allow' }] });
    const userBlock = jainUser({ ingredient_overrides: [{ tag: 'potato', action: 'block' }] });
    expect(findVariancePointToAsk(evald('potato'), userAllow)).toBeNull();
    expect(findVariancePointToAsk(evald('potato'), userBlock)).toBeNull();
  });

  it('returns null when the user already declined this exact tag', () => {
    const user = jainUser({ declined_asks: ['potato'] });
    expect(findVariancePointToAsk(evald('potato'), user)).toBeNull();
  });

  it('still asks about a DIFFERENT tag even if another tag was declined/overridden', () => {
    const user = jainUser({ declined_asks: ['potato'], ingredient_overrides: [{ tag: 'honey', action: 'allow' }] });
    expect(findVariancePointToAsk(evald('sprouted_pulses'), user)).toBe('sprouted_pulses');
  });

  it('handles a user with no overrides/declines arrays at all without throwing', () => {
    expect(findVariancePointToAsk(evald('potato'), jainUser())).toBe('potato');
    expect(findVariancePointToAsk(evald('potato'), null)).toBeNull();
  });
});

describe('buildVarianceAsk', () => {
  it('builds a 2-button ask with verb-restating labels, never Yes/No', () => {
    const ask = buildVarianceAsk('potato');
    expect(ask.body).toContain('potato');
    expect(ask.buttons).toHaveLength(2);
    expect(ask.buttons.map((b) => b.id)).toEqual(['avoid', 'fine']);
    expect(ask.buttons.map((b) => b.title)).toEqual(['Avoid it always', "It's fine for me"]);
  });

  // 2026-08-14 fix: "I flagged X above by default" is FALSE for an opt-in
  // point (category: []) — it is never flagged automatically for anyone, only
  // when the user personally turns it on. Reachable since leafy_veg/
  // multi_seeded/ginger_turmeric_dried joined Jain's variancePoints this
  // session (previously they couldn't decide a verdict AND be a variance
  // point at the same time, so this ask never had to describe one).
  it('says "by default" for a category-derived variance point (true)', () => {
    for (const tag of ['potato', 'onion', 'garlic', 'honey', 'other_root_veg']) {
      expect(buildVarianceAsk(tag).body, tag).toContain('by default');
    }
  });

  it('says "because you asked me to" for an opt-in point, never "by default"', () => {
    for (const tag of ['leafy_veg', 'multi_seeded', 'ginger_turmeric_dried']) {
      const body = buildVarianceAsk(tag).body;
      expect(body, tag).toContain('because you asked me to');
      expect(body, tag).not.toContain('by default');
    }
  });

  it('every button title fits WhatsApp\'s 20-char cap', () => {
    for (const tag of ['potato', 'other_root_veg', 'honey', 'brinjal_figs', 'yeast_fermented', 'sprouted_pulses', 'onion', 'garlic']) {
      const ask = buildVarianceAsk(tag);
      for (const b of ask.buttons) {
        expect(b.title.length).toBeLessThanOrEqual(20);
      }
    }
  });

  it('uses a human-readable label for other_root_veg, not the raw tag id', () => {
    expect(buildVarianceAsk('other_root_veg').body).toContain('root vegetables');
    expect(buildVarianceAsk('other_root_veg').body).not.toContain('other_root_veg');
  });
});

describe('buildVarianceReask', () => {
  it('is a shorter, more direct nudge — not the original ask repeated verbatim', () => {
    const ask = buildVarianceAsk('potato');
    const reask = buildVarianceReask('potato');
    expect(reask.body).not.toBe(ask.body);
    expect(reask.body).toContain('Are you sure?');
    expect(reask.body).toContain('potato');
  });

  it('carries the SAME buttons as the original ask — still answerable the same way', () => {
    expect(buildVarianceReask('potato').buttons).toEqual(buildVarianceAsk('potato').buttons);
  });

  it('falls back to the raw tag id for an unrecognized tag rather than crashing', () => {
    expect(buildVarianceAsk('not_a_real_tag').body).toContain('not_a_real_tag');
  });
});



// ============================================
// Ask-ledger integration (2026-07-27). Before this, only an explicit "Avoid
// it always" tap suppressed the ask — silence repeated it on every scan
// whose verdict hinged on that variance point.
// ============================================
describe('findVariancePointToAsk — ask ledger', () => {
  it('fires the first time with an empty ledger', () => {
    const user = jainUser({ flag_hits: { potato: 1 } });
    expect(findVariancePointToAsk(evald('potato'), user, readLedger(user))).toBe('potato');
  });

  it('does NOT re-ask on the very next appearance', () => {
    const user = jainUser({ flag_hits: { potato: 2 } });
    const ledger = recordShown(readLedger(user), 'potato', 1);
    expect(findVariancePointToAsk(evald('potato'), user, ledger)).toBeNull();
  });

  // Reversed 2026-08-14 (explicit product decision): this ask no longer uses
  // the shared [0,3,8] backoff — it fires once, ever, and every other
  // variance point is reachable through the "Customize Jain/Swaminarayan"
  // form, which answers all 12/13 in one visit. This test asserted a re-ask
  // at +3 appearances until then.
  it('does NOT come back no matter how many further appearances — shown once, ever', () => {
    const user = jainUser({ flag_hits: { potato: 4 } });
    const ledger = recordShown(readLedger(user), 'potato', 1);
    expect(findVariancePointToAsk(evald('potato'), user, ledger)).toBeNull();

    const userMany = jainUser({ flag_hits: { potato: 9999 } });
    const ledgerMany = recordShown(readLedger(userMany), 'potato', 1);
    expect(findVariancePointToAsk(evald('potato'), userMany, ledgerMany)).toBeNull();
  });

  it('never re-asks once answered either way', () => {
    const user = jainUser({ flag_hits: { potato: 99 } });
    for (const outcome of ['accepted', 'declined']) {
      const ledger = recordOutcome(recordShown(readLedger(user), 'potato', 1), 'potato', outcome);
      expect(findVariancePointToAsk(evald('potato'), user, ledger)).toBeNull();
    }
  });

  it('falls back to declined_asks when no ledger is passed', () => {
    const user = jainUser({ declined_asks: ['potato'] });
    expect(findVariancePointToAsk(evald('potato'), user)).toBeNull();
  });

  it('an existing override still wins regardless of the ledger', () => {
    const user = jainUser({ ingredient_overrides: [{ tag: 'potato', action: 'allow' }] });
    expect(findVariancePointToAsk(evald('potato'), user, readLedger(user))).toBeNull();
  });
});

// ============================================
// (the customize picker and its parser were deleted 2026-08-14) — was:
// "1, 3". The digit form it replaces scanned the whole reply for any 1-9
// character, so a message that merely CONTAINED a digit could silently
// toggle an ingredient rule.
// ============================================

