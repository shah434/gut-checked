// ============================================
// variance-ask.test.js — pure-logic tests for the contextual overlay
// variance-point override ask (P1-46; generalized from Jain-only to also
// cover BAPS in the strictness-removal migration). findVariancePointToAsk/
// buildOverlayCustomizePicker resolve which category's variance points
// apply from the USER's own overlay (overlayCategoryFor) — so most tests
// here pass a user with an explicit religious_overlay, not `{}`.
// ============================================
import { describe, it, expect } from 'vitest';
import { findVariancePointToAsk, buildVarianceAsk, buildVarianceReask, buildOverlayCustomizePicker } from '../src/variance-ask.js';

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

  it('returns null for a Jain user when the deciding tag is onion/garlic (universal and non-negotiable for Jain) or a hard-banned tag', () => {
    expect(findVariancePointToAsk(evald('onion'), jainUser())).toBeNull();
    expect(findVariancePointToAsk(evald('garlic'), jainUser())).toBeNull();
    expect(findVariancePointToAsk(evald('gelatin'), jainUser())).toBeNull();
    expect(findVariancePointToAsk(evald('meat_stock'), jainUser())).toBeNull();
  });

  it('returns the deciding tag when it is onion/garlic, for a BAPS user (the one difference from Jain)', () => {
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
  it('lists all 6 Jain variance-point tags, none missing, none extra', () => {
    const { rows, tags } = buildOverlayCustomizePicker(jainUser());
    expect(tags).toEqual([
      'potato', 'other_root_veg', 'sprouted_pulses',
      'honey', 'yeast_fermented', 'brinjal_figs',
    ]);
    expect(rows).toHaveLength(tags.length);
  });

  it('rows and tags share the same order — row i describes tags[i]', () => {
    const { rows, tags } = buildOverlayCustomizePicker(jainUser());
    rows.forEach((row, i) => {
      expect(row.id).toBe(String(i + 1));
    });
    expect(tags[0]).toBe('potato');
    expect(rows[0].title).toBe('potato');
  });

  it('a tag with an allow override describes the ACTION tapping it takes (avoid), not just the passive state', () => {
    // Regression: a description reading only "Currently: allowed for you"
    // was misread live as confirming the state rather than describing what
    // tapping does — a user tapped an "avoided (default)" row expecting it
    // to REINFORCE avoiding it, and it flipped to allowed instead.
    const user = jainUser({ ingredient_overrides: [{ tag: 'potato', action: 'allow' }] });
    const { rows } = buildOverlayCustomizePicker(user);
    const potatoRow = rows.find((r) => r.title === 'potato');
    expect(potatoRow.description).toMatch(/tap to avoid/i);
    expect(potatoRow.description).toMatch(/currently allowed/i);
  });

  it('a tag with no override describes the action as allow, current state as avoided', () => {
    const { rows } = buildOverlayCustomizePicker(jainUser());
    const potatoRow = rows.find((r) => r.title === 'potato');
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
    expect(rows.map((r) => r.title)).toEqual(['onion', 'garlic']);
  });

  it('reflects an allow override for onion but not garlic', () => {
    const user = bapsUser({ ingredient_overrides: [{ tag: 'onion', action: 'allow' }] });
    const { rows } = buildOverlayCustomizePicker(user);
    expect(rows.find((r) => r.title === 'onion').description).toMatch(/currently allowed/i);
    expect(rows.find((r) => r.title === 'garlic').description).toMatch(/currently avoided/i);
  });
});
