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
    expect(potatoOption.title).toBe('potato');
  });

  it('pre-selects only the tags with a current "allow" override', () => {
    const data = buildCustomizeFlowData({
      religious_overlay: 'jain',
      ingredient_overrides: [
        { tag: 'potato', action: 'allow' },
        { tag: 'onion', action: 'allow' }, // onion isn't a jain variance point — should be ignored
      ],
    });
    expect(data.initial_selected).toContain('potato');
    expect(data.initial_selected).not.toContain('onion');
  });

  it('a user with no overrides has nothing pre-selected', () => {
    const data = buildCustomizeFlowData({ religious_overlay: 'jain' });
    expect(data.initial_selected).toEqual([]);
  });

  it('a user with no overlay gets an empty checkbox list, never throws', () => {
    const data = buildCustomizeFlowData({});
    expect(data.checkbox_options).toEqual([]);
    expect(data.initial_selected).toEqual([]);
  });
});

describe('applyCustomizeFlowResponse', () => {
  it('selected tags become allow overrides', () => {
    const result = applyCustomizeFlowResponse({ religious_overlay: 'jain' }, ['potato', 'honey']);
    expect(result.find((o) => o.tag === 'potato')).toMatchObject({ tag: 'potato', action: 'allow', source: 'customize_flow' });
    expect(result.find((o) => o.tag === 'honey')).toMatchObject({ tag: 'honey', action: 'allow', source: 'customize_flow' });
  });

  it('a selected tag that is NOT one of this user\'s overlay variance points is ignored (e.g. onion — non-negotiable for Jain, not a variance point)', () => {
    const result = applyCustomizeFlowResponse({ religious_overlay: 'jain' }, ['onion']);
    expect(result.find((o) => o.tag === 'onion')).toBeUndefined();
  });

  it('a variance-point tag NOT selected loses its existing allow override (full-replace, not delta)', () => {
    const user = {
      religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'potato', action: 'allow', source: 'variance_ask' }],
    };
    const result = applyCustomizeFlowResponse(user, []); // nothing checked this time
    expect(result.find((o) => o.tag === 'potato')).toBeUndefined();
  });

  it('an override OUTSIDE this user\'s variance points is left untouched', () => {
    const user = {
      religious_overlay: 'jain',
      ingredient_overrides: [{ tag: 'peanut', action: 'allow', source: 'conversational_edit' }],
    };
    const result = applyCustomizeFlowResponse(user, []);
    expect(result.find((o) => o.tag === 'peanut')).toMatchObject({ tag: 'peanut', action: 'allow' });
  });

  it('an empty/missing selectedTags list clears every variance-point override, never throws', () => {
    const user = { religious_overlay: 'jain', ingredient_overrides: [{ tag: 'potato', action: 'allow' }] };
    expect(applyCustomizeFlowResponse(user, undefined).find((o) => o.tag === 'potato')).toBeUndefined();
    expect(applyCustomizeFlowResponse(user, null).find((o) => o.tag === 'potato')).toBeUndefined();
  });

  it('a user with no overlay returns their overrides unchanged (nothing to touch)', () => {
    const user = { ingredient_overrides: [{ tag: 'peanut', action: 'allow' }] };
    const result = applyCustomizeFlowResponse(user, ['potato']);
    expect(result).toEqual([{ tag: 'peanut', action: 'allow' }]);
  });
});
