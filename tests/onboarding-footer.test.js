// PR-4 pure-logic tests: welcome message CTA.
//
// Rewritten 2026-08-24 (W3 items 12/13/24, docs/SPEC_UX_REMEDIATION_2026-08-24.md)
// for the copy rewrite: the welcome dropped its "you can also" bullet list
// and "type in your own words" line (cut to one action), gained the photo-
// framing tip inline (item 24), and getWelcomeMessage() stopped being a
// second, independently-hand-written draft of getCapabilitiesMenu() (item 13)
// — it now derives from it, so the two literally cannot drift again. The old
// assertions here ("keeps the also-list short", "covers sunset / swap /
// restaurants as examples") tested content that was deliberately removed;
// they are gone, not patched.
import { describe, it, expect } from 'vitest';
import { getWelcomeMessage, getCapabilitiesMenu, getReturningGreeting } from '../src/onboarding.js';

describe('getCapabilitiesMenu — single magic-moment CTA', () => {
  const { body } = getCapabilitiesMenu();

  it('teaches exactly one written action: the label scan', () => {
    expect(body).toMatch(/photo of any food label/i);
    // No second instruction competing for attention — the old "you can
    // also" list and "type in your own words" line are both gone.
    expect(body).not.toMatch(/you can also/i);
    expect(body).not.toMatch(/type in your own words/i);
  });

  it('folds in the photo-framing tip up front (item 24) — not only after a failed scan', () => {
    expect(body).toMatch(/fill the frame/i);
  });

  it('never assumes Jain — no community-specific framing for a fresh general-disclosure user', () => {
    expect(body).not.toMatch(/jain/i);
    expect(body).not.toMatch(/tithi/i);
  });

  it('the tappable rows (a different affordance from the written body) still cover sunrise/sunset/restaurants', () => {
    const { rows } = getCapabilitiesMenu();
    const titles = rows.map((r) => r.title).join(' ');
    expect(titles).toMatch(/sunrise/i);
    expect(titles).toMatch(/sunset/i);
    expect(titles).toMatch(/restaurants/i);
  });
});

describe('getWelcomeMessage — derived fallback, not a second draft (item 13)', () => {
  it('is built FROM getCapabilitiesMenu(), not independently authored', () => {
    const menu = getCapabilitiesMenu();
    const fallback = getWelcomeMessage();
    expect(fallback.startsWith(menu.body)).toBe(true);
  });

  it('renders the rows as plain-text bullets, so the fallback loses no options a tap would have offered', () => {
    const fallback = getWelcomeMessage();
    const { rows } = getCapabilitiesMenu();
    for (const row of rows) {
      // Emoji prefix stripped, bare title kept — "🌅 Sunrise" -> "Sunrise".
      const bareTitle = row.title.replace(/^\S+\s/, '');
      expect(fallback).toContain(bareTitle);
    }
  });

  it('the two can never drift again — same body by construction', () => {
    // Guards against a future edit re-introducing two independent drafts:
    // if someone edits getCapabilitiesMenu()'s body, getWelcomeMessage()
    // moves with it automatically, because it is not a copy.
    const before = getWelcomeMessage();
    const menuBodyLength = getCapabilitiesMenu().body.length;
    expect(before.length).toBeGreaterThan(menuBodyLength); // body + bullets
    expect(before.startsWith(getCapabilitiesMenu().body)).toBe(true);
  });
});

// getReturningGreeting — no re-introduction for a known user
// (W3, docs/SPEC_UX_REMEDIATION_2026-08-24.md).
describe('getReturningGreeting — no re-introduction for a known user', () => {
  it('does not open with WELCOME_OPENING (no "I\'m Gut Checked", no re-explaining the product)', () => {
    const { body } = getReturningGreeting();
    expect(body).not.toMatch(/I'm Gut Checked/);
  });

  it('is short — a line, not the full onboarding body', () => {
    const { body } = getReturningGreeting();
    expect(body.length).toBeLessThan(100);
  });

  it('reuses the SAME rows and button label as the first-time menu — still useful taps, just not re-taught', () => {
    const first = getCapabilitiesMenu();
    const returning = getReturningGreeting();
    expect(returning.rows).toEqual(first.rows);
    expect(returning.buttonLabel).toBe(first.buttonLabel);
  });
});
