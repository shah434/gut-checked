// acquisition.test.js — P1-54. Pure logic.
import { describe, it, expect } from 'vitest';
import { deriveAcquiredVia } from '../src/acquisition.js';

describe('deriveAcquiredVia', () => {
  it('extracts a slug from "ref:<slug>"', () => {
    expect(deriveAcquiredVia('ref:masjid_diwali')).toBe('masjid_diwali');
  });

  it('extracts a slug from "ref <slug>" (space separator)', () => {
    expect(deriveAcquiredVia('ref temple-qr-2026')).toBe('temple-qr-2026');
  });

  it('is case-insensitive on the "ref" keyword and lowercases the slug', () => {
    expect(deriveAcquiredVia('REF:Diwali2026')).toBe('diwali2026');
  });

  it('trims surrounding whitespace', () => {
    expect(deriveAcquiredVia('  ref:diwali2026  ')).toBe('diwali2026');
  });

  it('returns null for an ordinary greeting or question', () => {
    expect(deriveAcquiredVia('Hi Gut Checked!')).toBeNull();
    expect(deriveAcquiredVia('Is this vegan?')).toBeNull();
  });

  it('returns null for empty/null/undefined text', () => {
    expect(deriveAcquiredVia('')).toBeNull();
    expect(deriveAcquiredVia(null)).toBeNull();
    expect(deriveAcquiredVia(undefined)).toBeNull();
  });

  it('requires the WHOLE message to be the ref token — not a substring match', () => {
    expect(deriveAcquiredVia('hey I got your ref: diwali2026 from a friend')).toBeNull();
  });

  it('rejects a slug with disallowed characters', () => {
    expect(deriveAcquiredVia('ref:diwali 2026')).toBeNull();
  });
});
