// ============================================
// variance-ask.test.js — pure-logic tests for the contextual overlay
// variance-point override ask (P1-46; generalized from Jain-only to also
// cover BAPS in the strictness-removal migration). findVariancePointToAsk/
// buildOverlayCustomizePicker resolve which category's variance points
// apply from the USER's own overlay (overlayCategoryFor) — so most tests
// here pass a user with an explicit religious_overlay, not `{}`.
// ============================================
import { describe, it, expect } from 'vitest';
import { findVariancePointToAsk, buildVarianceAsk, buildVarianceReask, buildOverlayCustomizePicker, matchVarianceReply, varianceLabel } from '../src/variance-ask.js';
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

describe('buildOverlayCustomizePicker — Jain', () => {
  it('offers every Jain variance point by name, capping the ROWS at WhatsApp\'s limit', () => {
    const { rows, tags } = buildOverlayCustomizePicker(jainUser());
    // 13 as of 2026-08-14 (was 6). `tags` stays complete because it is the
    // allowlist a TYPED reply matches against, and the body says the list is
    // not everything -- sendList would otherwise slice the tail away silently.
    expect(tags).toEqual(CATEGORIES.jain.variancePoints);
    expect(rows.length).toBeLessThanOrEqual(10);
    expect(rows.length).toBeLessThan(tags.length);
    expect(rows.map((r) => r.id)).toEqual(tags.slice(0, rows.length));
  });

  it('says so when the list is capped, rather than dropping rows in silence', () => {
    const { body } = buildOverlayCustomizePicker(jainUser());
    expect(body).toMatch(/aren't listed/i);
  });

  // The fallback in varianceLabel is the raw tag id, so a new variance point
  // added without a VARIANCE_LABELS entry would surface as
  // "Ginger_turmeric_dried" to a user. Underscores are the tell.
  it('gives every variance point a human label, never a raw tag id', () => {
    for (const tag of CATEGORIES.jain.variancePoints) {
      expect(varianceLabel(tag), tag).not.toMatch(/_/);
    }
  });

  it('rows and tags share the same order — row i describes tags[i]', () => {
    const { rows, tags } = buildOverlayCustomizePicker(bapsUser());
    rows.forEach((row, i) => {
      // A row id IS its tag (2026-07-27) — numbers are gone from every
      // user-facing option list, so a tap and a typed name are one token.
      expect(row.id).toBe(tags[i]);
      expect(row.id).not.toMatch(/^\d+$/);
    });
    // BAPS, so the first row is stable regardless of Jain's ordering.
    expect(tags[0]).toBe('onion');
    expect(rows[0].title).toBe('Onion');
  });

  it('a tag with an allow override describes the ACTION tapping it takes (avoid), not just the passive state', () => {
    // Regression: a description reading only "Currently: allowed for you"
    // was misread live as confirming the state rather than describing what
    // tapping does — a user tapped an "avoided (default)" row expecting it
    // to REINFORCE avoiding it, and it flipped to allowed instead.
    const user = jainUser({ ingredient_overrides: [{ tag: 'potato', action: 'allow' }] });
    const { rows } = buildOverlayCustomizePicker(user);
    const potatoRow = rows.find((r) => r.title === 'Potato');
    expect(potatoRow.description).toMatch(/tap to avoid/i);
    expect(potatoRow.description).toMatch(/currently allowed/i);
  });

  it('a tag with no override describes the action as allow, current state as avoided', () => {
    const { rows } = buildOverlayCustomizePicker(jainUser());
    const potatoRow = rows.find((r) => r.title === 'Potato');
    expect(potatoRow.description).toMatch(/tap to allow/i);
    expect(potatoRow.description).toMatch(/currently avoided/i);
  });

  it('handles a user with no overlay / no ingredient_overrides array without throwing (empty picker)', () => {
    expect(() => buildOverlayCustomizePicker(null)).not.toThrow();
    expect(() => buildOverlayCustomizePicker({})).not.toThrow();
    expect(buildOverlayCustomizePicker({}).tags).toEqual([]);
  });

  it('every row title and description fit WhatsApp list-row limits (title <=24, description <=72)', () => {
    const { rows } = buildOverlayCustomizePicker(jainUser());
    for (const row of rows) {
      expect(row.title.length).toBeLessThanOrEqual(24);
      expect(row.description.length).toBeLessThanOrEqual(72);
    }
  });
});

describe('buildOverlayCustomizePicker — BAPS', () => {
  it('lists exactly onion and garlic — the only BAPS variance points', () => {
    const { rows, tags } = buildOverlayCustomizePicker(bapsUser());
    expect(tags).toEqual(['onion', 'garlic']);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.title)).toEqual(['Onion', 'Garlic']);
  });

  it('reflects an allow override for onion but not garlic', () => {
    const user = bapsUser({ ingredient_overrides: [{ tag: 'onion', action: 'allow' }] });
    const { rows } = buildOverlayCustomizePicker(user);
    expect(rows.find((r) => r.title === 'Onion').description).toMatch(/currently allowed/i);
    expect(rows.find((r) => r.title === 'Garlic').description).toMatch(/currently avoided/i);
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

  it('comes back after enough further appearances', () => {
    const user = jainUser({ flag_hits: { potato: 4 } });
    const ledger = recordShown(readLedger(user), 'potato', 1);
    expect(findVariancePointToAsk(evald('potato'), user, ledger)).toBe('potato');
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
// matchVarianceReply (2026-07-27) — the picker teaches NAMES now, not
// "1, 3". The digit form it replaces scanned the whole reply for any 1-9
// character, so a message that merely CONTAINED a digit could silently
// toggle an ingredient rule.
// ============================================
describe('matchVarianceReply', () => {
  const offered = ['potato', 'other_root_veg', 'honey', 'sprouted_pulses'];

  it('resolves a tap (an exact row id)', () => {
    expect(matchVarianceReply('potato', offered)).toEqual(['potato']);
  });

  it('resolves a typed label, including multi-word ones', () => {
    expect(matchVarianceReply('root vegetables', offered)).toEqual(['other_root_veg']);
    expect(matchVarianceReply('Sprouted Pulses', offered)).toEqual(['sprouted_pulses']);
  });

  it('resolves several names in one reply, comma- or and-separated', () => {
    expect(matchVarianceReply('potato, honey', offered)).toEqual(['potato', 'honey']);
    expect(matchVarianceReply('potato and honey', offered)).toEqual(['potato', 'honey']);
  });

  it('does not shatter a multi-word label on its internal space', () => {
    expect(matchVarianceReply('potato, root vegetables', offered))
      .toEqual(['potato', 'other_root_veg']);
  });

  it('still accepts legacy digits, space- or comma-separated', () => {
    // A picker armed before numbers were removed lives 30 minutes.
    expect(matchVarianceReply('1', offered)).toEqual(['potato']);
    expect(matchVarianceReply('1 3', offered)).toEqual(['potato', 'honey']);
    expect(matchVarianceReply('1, 3', offered)).toEqual(['potato', 'honey']);
  });

  it('drops an unmatched fragment rather than failing the whole batch', () => {
    expect(matchVarianceReply('potato, zzzz, honey', offered)).toEqual(['potato', 'honey']);
  });

  it('drops an out-of-range digit but keeps the valid ones', () => {
    expect(matchVarianceReply('1, 9', offered)).toEqual(['potato']);
  });

  it('dedupes a tag named twice', () => {
    expect(matchVarianceReply('potato, potato', offered)).toEqual(['potato']);
  });

  it('returns nothing for an unrelated message', () => {
    // The old digit scan would have toggled a rule off "I ate 2 rotis".
    expect(matchVarianceReply('I ate 2 rotis today', offered)).toEqual([]);
    expect(matchVarianceReply('', offered)).toEqual([]);
    expect(matchVarianceReply('potato', [])).toEqual([]);
  });
});

describe('buildOverlayCustomizePicker — no numbers anywhere', () => {
  it('teaches typing NAMES, not digits', () => {
    const { body } = buildOverlayCustomizePicker(jainUser());
    expect(body).not.toMatch(/\d/);
    expect(body).toContain('potato');
  });
});
