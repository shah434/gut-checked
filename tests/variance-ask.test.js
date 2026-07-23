// ============================================
// variance-ask.test.js — pure-logic tests for the contextual Jain
// variance-point override ask (P1-46, Jain migration Phase 2/4). Built
// and tested in isolation before the engine cutover wires it in.
// ============================================
import { describe, it, expect } from 'vitest';
import { findVariancePointToAsk, buildVarianceAsk, buildJainCustomizePicker } from '../src/variance-ask.js';

const evald = (tag) => ({
  mode: 'verdict', verdict: 'not_safe',
  deciding: tag ? { name: 'x', tag, detail: null, violates: 'Jain' } : null,
});

describe('findVariancePointToAsk', () => {
  it('returns the deciding tag when it is a Jain variance point', () => {
    expect(findVariancePointToAsk(evald('potato'), {})).toBe('potato');
    expect(findVariancePointToAsk(evald('other_root_veg'), {})).toBe('other_root_veg');
    expect(findVariancePointToAsk(evald('honey'), {})).toBe('honey');
    expect(findVariancePointToAsk(evald('sprouted_pulses'), {})).toBe('sprouted_pulses');
  });

  it('returns null when the deciding tag is NOT a variance point (e.g. onion/garlic, which are universal and non-negotiable, or a hard-banned tag)', () => {
    expect(findVariancePointToAsk(evald('onion'), {})).toBeNull();
    expect(findVariancePointToAsk(evald('garlic'), {})).toBeNull();
    expect(findVariancePointToAsk(evald('gelatin'), {})).toBeNull();
    expect(findVariancePointToAsk(evald('meat_stock'), {})).toBeNull();
  });

  it('returns null when there is no deciding tag (safe verdict, or disclosure mode)', () => {
    expect(findVariancePointToAsk(evald(null), {})).toBeNull();
    expect(findVariancePointToAsk({ mode: 'verdict', verdict: 'safe', deciding: null }, {})).toBeNull();
    expect(findVariancePointToAsk(null, {})).toBeNull();
  });

  it('returns null when the user already has an override for that tag (either direction)', () => {
    const userAllow = { ingredient_overrides: [{ tag: 'potato', action: 'allow' }] };
    const userBlock = { ingredient_overrides: [{ tag: 'potato', action: 'block' }] };
    expect(findVariancePointToAsk(evald('potato'), userAllow)).toBeNull();
    expect(findVariancePointToAsk(evald('potato'), userBlock)).toBeNull();
  });

  it('returns null when the user already declined this exact tag', () => {
    const user = { declined_asks: ['potato'] };
    expect(findVariancePointToAsk(evald('potato'), user)).toBeNull();
  });

  it('still asks about a DIFFERENT tag even if another tag was declined/overridden', () => {
    const user = { declined_asks: ['potato'], ingredient_overrides: [{ tag: 'honey', action: 'allow' }] };
    expect(findVariancePointToAsk(evald('sprouted_pulses'), user)).toBe('sprouted_pulses');
  });

  it('handles a user with no overrides/declines arrays at all without throwing', () => {
    expect(findVariancePointToAsk(evald('potato'), {})).toBe('potato');
    expect(findVariancePointToAsk(evald('potato'), null)).toBe('potato');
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
    for (const tag of ['potato', 'other_root_veg', 'honey', 'brinjal_figs', 'yeast_fermented', 'sprouted_pulses']) {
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

  it('falls back to the raw tag id for an unrecognized tag rather than crashing', () => {
    expect(buildVarianceAsk('not_a_real_tag').body).toContain('not_a_real_tag');
  });
});

describe('buildJainCustomizePicker (self-serve fast-follow)', () => {
  it('lists all 6 Jain variance-point tags, none missing, none extra', () => {
    const { rows, tags } = buildJainCustomizePicker({});
    expect(tags).toEqual([
      'potato', 'other_root_veg', 'sprouted_pulses',
      'honey', 'yeast_fermented', 'brinjal_figs',
    ]);
    expect(rows).toHaveLength(tags.length);
  });

  it('rows and tags share the same order — row i describes tags[i]', () => {
    const { rows, tags } = buildJainCustomizePicker({});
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
    const user = { ingredient_overrides: [{ tag: 'potato', action: 'allow' }] };
    const { rows } = buildJainCustomizePicker(user);
    const potatoRow = rows.find((r) => r.title === 'potato');
    expect(potatoRow.description).toMatch(/tap to avoid/i);
    expect(potatoRow.description).toMatch(/currently allowed/i);
  });

  it('a tag with no override describes the action as allow, current state as avoided', () => {
    const { rows } = buildJainCustomizePicker({});
    const potatoRow = rows.find((r) => r.title === 'potato');
    expect(potatoRow.description).toMatch(/tap to allow/i);
    expect(potatoRow.description).toMatch(/currently avoided/i);
  });

  it('handles a user with no ingredient_overrides array at all without throwing', () => {
    expect(() => buildJainCustomizePicker(null)).not.toThrow();
    expect(() => buildJainCustomizePicker({})).not.toThrow();
  });

  it('every row title and description fit WhatsApp list-row limits (title <=24, description <=72)', () => {
    const { rows } = buildJainCustomizePicker({});
    for (const row of rows) {
      expect(row.title.length).toBeLessThanOrEqual(24);
      expect(row.description.length).toBeLessThanOrEqual(72);
    }
  });
});
