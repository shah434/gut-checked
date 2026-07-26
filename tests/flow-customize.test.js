// ============================================
// flow-customize.test.js — pure-logic tests for the Customize Flow
// (Phase 2). buildCustomizeFlowData/applyCustomizeFlowResponse have no I/O
// — the send (whatsapp.js's sendFlow) and receive (worker.js's flow_reply
// branch) wiring is network-dependent and tested live, per CLAUDE.md.
// ============================================
import { describe, it, expect } from 'vitest';
import {
  hasCustomizableVariancePoints, buildCustomizeFlowData, applyCustomizeFlowResponse,
} from '../src/flow-customize.js';

describe('hasCustomizableVariancePoints', () => {
  it('true for a Jain user (has variance points)', () => {
    expect(hasCustomizableVariancePoints({ religious_overlay: 'jain' })).toBe(true);
  });

  it('true for a BAPS/swaminarayan user', () => {
    expect(hasCustomizableVariancePoints({ religious_overlay: 'swaminarayan' })).toBe(true);
  });

  it('false for no overlay at all', () => {
    expect(hasCustomizableVariancePoints({})).toBe(false);
  });

  it('false for a halal overlay (no variance points declared)', () => {
    expect(hasCustomizableVariancePoints({ religious_overlay: 'halal' })).toBe(false);
  });
});

describe('buildCustomizeFlowData', () => {
  it('lists every variance point as a checkbox option, human-labeled', () => {
    const data = buildCustomizeFlowData({ religious_overlay: 'jain', ingredient_overrides: [] });
    const ids = data.checkbox_options.map((o) => o.id);
    expect(ids).toContain('potato');
    expect(ids).toContain('honey');
    const potatoOption = data.checkbox_options.find((o) => o.id === 'potato');
    expect(potatoOption.title).toBe('Potato');
  });

  // Checked = "still flagged" (2026-07-26 flip — checked now means "flag
  // this, I don't eat it", matching the "flag X for me" language used
  // elsewhere). A tag WITH a current "allow" override is the one case that
  // should NOT be pre-checked — everything else defaults to checked.
  it('pre-selects (checks) every variance point EXCEPT ones with a current "allow" override', () => {
    const data = buildCustomizeFlowData({
      religious_overlay: 'jain',
      ingredient_overrides: [
        { tag: 'potato', action: 'allow' },
        { tag: 'onion', action: 'allow' }, // onion isn't a jain variance point — should be ignored
      ],
    });
    expect(data.initial_selected).not.toContain('potato'); // already allowed — leave unchecked
    expect(data.initial_selected).toContain('honey'); // no override — still flagged, so checked
    expect(data.initial_selected).not.toContain('onion');
  });

  it('a user with no overrides at all has EVERY variance point pre-checked (still flagged by default)', () => {
    const data = buildCustomizeFlowData({ religious_overlay: 'jain' });
    expect(data.initial_selected.sort()).toEqual(data.checkbox_options.map((o) => o.id).sort());
  });

  it('a user with no overlay gets an empty checkbox list, never throws', () => {
    const data = buildCustomizeFlowData({});
    expect(data.checkbox_options).toEqual([]);
    expect(data.initial_selected).toEqual([]);
  });
});

describe('applyCustomizeFlowResponse', () => {
  // checkedTags = still flagged; anything left OFF the list (unchecked) is
  // what the user is saying is fine to eat, so THOSE get the allow override.
  it('unchecked variance points become allow overrides; checked ones do not', () => {
    const result = applyCustomizeFlowResponse({ religious_overlay: 'jain' }, ['potato', 'honey']);
    expect(result.find((o) => o.tag === 'potato')).toBeUndefined(); // still checked/flagged
    expect(result.find((o) => o.tag === 'honey')).toBeUndefined(); // still checked/flagged
    // other_root_veg wasn't in checkedTags — left unchecked, so it's now allowed.
    expect(result.find((o) => o.tag === 'other_root_veg')).toMatchObject({ tag: 'other_root_veg', action: 'allow', source: 'customize_flow' });
  });

  it('a checked tag that is NOT one of this user\'s overlay variance points is ignored either way (e.g. onion — non-negotiable for Jain, not a variance point)', () => {
    const result = applyCustomizeFlowResponse({ religious_overlay: 'jain' }, ['onion']);
    expect(result.find((o) => o.tag === 'onion')).toBeUndefined();
    // Every real Jain variance point was left off checkedTags (unchecked) — all become allowed.
    expect(result.find((o) => o.tag === 'potato')).toMatchObject({ tag: 'potato', action: 'allow' });
  });

  it('re-checking a variance-point tag removes its existing allow override (full-replace, not delta)', () => {
    const user = {
      religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'potato', action: 'allow', source: 'variance_ask' }],
    };
    const result = applyCustomizeFlowResponse(user, ['potato']); // re-checked this time — flag it again
    expect(result.find((o) => o.tag === 'potato')).toBeUndefined();
  });

  it('an override OUTSIDE this user\'s variance points is left untouched', () => {
    const user = {
      religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'peanut', action: 'allow', source: 'conversational_edit' }],
    };
    const result = applyCustomizeFlowResponse(user, ['potato', 'honey', 'other_root_veg', 'sprouted_pulses', 'yeast_fermented', 'brinjal_figs']);
    expect(result.find((o) => o.tag === 'peanut')).toMatchObject({ tag: 'peanut', action: 'allow' });
  });

  it('an empty/missing checkedTags list allows every variance point (nothing left checked), never throws', () => {
    const user = { religious_overlay: 'jain', ingredient_overrides: [] };
    for (const empty of [undefined, null, []]) {
      const result = applyCustomizeFlowResponse(user, empty);
      expect(result.find((o) => o.tag === 'potato')).toMatchObject({ tag: 'potato', action: 'allow' });
    }
  });

  it('a user with no overlay returns their overrides unchanged (nothing to touch)', () => {
    const user = { ingredient_overrides: [{ tag: 'peanut', action: 'allow' }] };
    const result = applyCustomizeFlowResponse(user, ['potato']);
    expect(result).toEqual([{ tag: 'peanut', action: 'allow' }]);
  });
});
