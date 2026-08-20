import { describe, it, expect } from 'vitest';
import {
  pickActionTemplate, explainButtonIndex, ACTION_TEMPLATE_BODY, ACTION_BUTTON_LABEL, TEMPLATE_LANGUAGE,
} from '../src/scan-action-templates.js';

describe('explainButtonIndex — where "Explain more" sits in each template', () => {
  it('no explain button at all → null (nothing to override)', () => {
    expect(explainButtonIndex(true, false)).toBeNull();
    expect(explainButtonIndex(false, false)).toBeNull();
  });

  it('explain only (url@0, explain@1)', () => {
    expect(explainButtonIndex(false, true)).toBe(1);
  });

  it('swap AND explain (url@0, swap@1, explain@2) — swap pushes explain back one slot', () => {
    expect(explainButtonIndex(true, true)).toBe(2);
  });
});

describe('pickActionTemplate — the 6 approved templates (2026-08-15 rework)', () => {
  it('flag + swap + explain → the 3-button template', () => {
    expect(pickActionTemplate('flag', true, true)).toBe('scan_action_flags');
  });

  it('flag + swap only → the swap-only template', () => {
    expect(pickActionTemplate('flag', true, false)).toBe('scan_action_flag_swap');
  });

  it('flag + explain only → the explain-only template', () => {
    expect(pickActionTemplate('flag', false, true)).toBe('scan_action_flag_explain');
  });

  it('flag + neither → null (no template needed, sendCtaUrl handles it alone)', () => {
    expect(pickActionTemplate('flag', false, false)).toBeNull();
  });

  it('diet + swap + explain → the diet 3-button template, never the flag one', () => {
    expect(pickActionTemplate('diet', true, true)).toBe('scan_action_diet');
  });

  it('diet + swap only', () => {
    expect(pickActionTemplate('diet', true, false)).toBe('scan_action_diet_swap');
  });

  it('diet + explain only', () => {
    expect(pickActionTemplate('diet', false, true)).toBe('scan_action_diet_explain');
  });

  it('diet + neither → null', () => {
    expect(pickActionTemplate('diet', false, false)).toBeNull();
  });

  it('an unrecognized actionKind falls back to the flag table rather than throwing', () => {
    expect(pickActionTemplate('nonsense', true, true)).toBe('scan_action_flags');
  });
});

describe('the body/label/language constants stay in sync with what was actually submitted for review', () => {
  it('has an entry for both action kinds', () => {
    expect(ACTION_TEMPLATE_BODY.flag).toBeTruthy();
    expect(ACTION_TEMPLATE_BODY.diet).toBeTruthy();
    expect(ACTION_BUTTON_LABEL.flag).toBe('Flag and customize');
    expect(ACTION_BUTTON_LABEL.diet).toBe('Customize my diet');
  });

  it('button labels stay within WhatsApp\'s 20-char cap', () => {
    expect(ACTION_BUTTON_LABEL.flag.length).toBeLessThanOrEqual(20);
    expect(ACTION_BUTTON_LABEL.diet.length).toBeLessThanOrEqual(20);
  });

  // Was 'en_US' — an unverified assumption, not a checked fact (see
  // scan-action-templates.js's own comment). WhatsApp Manager's template
  // card shows the approved language as plain "English" (the generic `en`
  // locale), and a live sendTemplate call against 'en_US' failed with a real
  // API error (#132001, "does not exist in en_US") even though the template
  // is Active. Corrected against the actual template card, 2026-08-17.
  it('language code matches what WhatsApp Manager actually shows: plain "English"', () => {
    expect(TEMPLATE_LANGUAGE).toBe('en');
  });
});
