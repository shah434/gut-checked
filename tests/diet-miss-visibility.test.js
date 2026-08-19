// ============================================
// diet-miss-visibility.test.js — the 2026-08-19 "make the miss visible" half
// of the hand-maintained-word-list bug-class fix. unrecognizedDietDeclaration
// is the detector that surfaces a first-person "I'm X" whose X is NOT a known
// diet word (telemetry only: handleCommand logs + counts the return value
// under journey='diet_unresolved_declared').
// ============================================
import { describe, it, expect } from 'vitest';
import { unrecognizedDietDeclaration } from '../src/commands.js';

describe('unrecognizedDietDeclaration', () => {
  it('returns the term for a diet-ISH declaration with no known diet word', () => {
    expect(unrecognizedDietDeclaration("i'm pescatarian")).toBe('pescatarian');
    expect(unrecognizedDietDeclaration('im omnivore')).toBe('omnivore');
    expect(unrecognizedDietDeclaration('i am a flexitarian')).toBe('flexitarian');
    expect(unrecognizedDietDeclaration("I'm pollotarian")).toBe('pollotarian');
    expect(unrecognizedDietDeclaration("i'm meatless")).toBe('meatless');
    expect(unrecognizedDietDeclaration("i'm gluten free")).toBe('gluten free');
    expect(unrecognizedDietDeclaration('i am dairy free now')).toBe('dairy free');
    expect(unrecognizedDietDeclaration("i'm pescatarian now")).toBe('pescatarian');
  });

  it('returns null for a KNOWN diet declaration (not a miss)', () => {
    expect(unrecognizedDietDeclaration("i'm vegan")).toBeNull();
    expect(unrecognizedDietDeclaration('i am vegetarian')).toBeNull();
    expect(unrecognizedDietDeclaration('i am a jain')).toBeNull();
    expect(unrecognizedDietDeclaration('im non veg')).toBeNull();
  });

  it('returns null when the first-person word is not diet-ish (no false positives)', () => {
    expect(unrecognizedDietDeclaration("i'm confused")).toBeNull();
    expect(unrecognizedDietDeclaration("i'm new here")).toBeNull();
    expect(unrecognizedDietDeclaration('i am free')).toBeNull(); // 'free' < 5 chars
    expect(unrecognizedDietDeclaration('i am a runner')).toBeNull();
    expect(unrecognizedDietDeclaration('is this vegan?')).toBeNull(); // not first-person
  });

  it('never throws on null/undefined', () => {
    expect(unrecognizedDietDeclaration(null)).toBeNull();
    expect(unrecognizedDietDeclaration(undefined)).toBeNull();
    expect(unrecognizedDietDeclaration('')).toBeNull();
  });
});
