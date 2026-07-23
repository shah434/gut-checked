// PR-4 pure-logic tests: welcome message CTA.
import { describe, it, expect } from 'vitest';
import { getWelcomeMessage } from '../src/onboarding.js';

describe('getWelcomeMessage — single magic-moment CTA', () => {
  const msg = getWelcomeMessage();

  it('leads with the label-photo call to action', () => {
    expect(msg).toMatch(/photo of any packaged food label/i);
    // CTA must appear before the "you can also" list
    expect(msg.indexOf('photo')).toBeLessThan(msg.indexOf('You can also'));
  });

  it('keeps the also-list short (3 examples max)', () => {
    const bullets = msg.split('\n').filter(l => l.trim().startsWith('•'));
    expect(bullets.length).toBeLessThanOrEqual(3);
  });

  it('still covers sunset / ingredient swaps / restaurants as examples', () => {
    expect(msg).toMatch(/sunset/i);
    expect(msg).toMatch(/swap/i);
    expect(msg).toMatch(/restaurants/i);
  });

  it('never assumes Jain — no community-specific framing for a fresh general-disclosure user', () => {
    expect(msg).not.toMatch(/jain/i);
    expect(msg).not.toMatch(/tithi/i);
  });
});
