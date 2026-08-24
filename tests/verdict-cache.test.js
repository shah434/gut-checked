// ============================================
// verdict-cache.test.js — pure-logic tests for the verdict-consistency cache
// (PRD P1-29e; rewritten 2026-08-24 for W1). get/set are thin KV wrappers,
// exercised live.
//
// Rewritten rather than extended because the 2026-08-19 design was inverted.
// It keyed on the ingredient fingerprint, so a re-scan only hit when the
// extraction came back byte-identical — and production data showed six of nine
// repeat-scanned products read differently at least once. The old suite
// asserted that behaviour as a feature ("same product name + DIFFERENT read →
// different key"); that test is deliberately gone, replaced by its opposite.
// ============================================
import { describe, it, expect } from 'vitest';
import {
  buildCacheKey, productIdentity, tagsOf, newHardTags, mergeIngredients,
} from '../src/verdict-cache.js';

const ing = (name, tag = null, source = 'dictionary') => ({
  name, tag, confidence: 1, source, conflict: false,
});
const profile = (label, restrictions, overrides = {}) => ({
  hasProfile: true, profileLabel: label, restrictions, overrides,
});

describe('productIdentity', () => {
  it('prefers the UPC when one was read', () => {
    expect(productIdentity('Parle-G Gold', '8901719101234')).toBe('upc:8901719101234');
  });

  it('falls back to the normalized name with no UPC', () => {
    expect(productIdentity('Parle-G Gold', null)).toBe('name:parleggold');
  });

  it('normalizes away the casing and punctuation noise seen in live reads', () => {
    // One cookie packet came back as all three of these (MEMORY.md §7).
    const a = productIdentity('Glucose cook (cookies)', null);
    const b = productIdentity('GLUCOSE COOK COOKIES', null);
    const c = productIdentity('  glucose-cook, cookies  ', null);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  it('returns empty for an unidentifiable scan', () => {
    expect(productIdentity('', null)).toBe('');
    expect(productIdentity(null, undefined)).toBe('');
  });
});

describe('buildCacheKey', () => {
  it('is stable for the same product + profile', async () => {
    const k1 = await buildCacheKey('Parle-G Gold', null, profile('Vegan', []));
    const k2 = await buildCacheKey('Parle-G Gold', null, profile('Vegan', []));
    expect(k1).toBe(k2);
  });

  it('THE FIX: the same product read DIFFERENTLY still hits the same key', async () => {
    // The whole point of W1. The caller passes no ingredients at all now, so a
    // wobbling extraction cannot move the key. Previously these two scans
    // produced different keys and therefore different verdicts.
    const k1 = await buildCacheKey('Santitas White Corn chips', null, profile('Vegan', []));
    const k2 = await buildCacheKey('Santitas White Corn Chips', null, profile('Vegan', []));
    expect(k1).toBe(k2);
  });

  it('differs for a different product', async () => {
    const k1 = await buildCacheKey('Parle-G Gold', null, profile('Vegan', []));
    const k2 = await buildCacheKey('Britannia Good Day', null, profile('Vegan', []));
    expect(k1).not.toBe(k2);
  });

  it('returns null for an unidentifiable scan (not cacheable either way)', async () => {
    expect(await buildCacheKey('', null, profile('Vegan', []))).toBeNull();
  });

  it('differs for a different profile label, same product', async () => {
    const k1 = await buildCacheKey('Parle-G Gold', null, profile('Vegan', []));
    const k2 = await buildCacheKey('Parle-G Gold', null, profile('Jain', []));
    expect(k1).not.toBe(k2);
  });

  it('differs when overrides differ (two "Vegan" users must not share a verdict)', async () => {
    const k1 = await buildCacheKey('X', null, profile('Vegan', [], { honey: 'allow' }));
    const k2 = await buildCacheKey('X', null, profile('Vegan', [], {}));
    expect(k1).not.toBe(k2);
  });

  it('disclosure mode gets its own stable fingerprint, distinct from any profile', async () => {
    const d1 = await buildCacheKey('X', null, null);
    const d2 = await buildCacheKey('X', null, { hasProfile: false });
    const withProfile = await buildCacheKey('X', null, profile('Vegan', []));
    expect(d1).toBe(d2);
    expect(d1).not.toBe(withProfile);
  });

  it('carries a rule-set segment shared across products and profiles', async () => {
    const a = (await buildCacheKey('A', null, profile('Vegan', []))).split(':');
    const b = (await buildCacheKey('B', null, profile('Jain', []))).split(':');
    expect(a[2]).toBe(b[2]);      // same running rule set
    expect(a[3]).not.toBe(b[3]);  // different identity
  });
});

describe('tagsOf', () => {
  it('sorts and dedupes, ignoring untagged ingredients', () => {
    expect(tagsOf([ing('a', 'gelatin'), ing('b'), ing('c', 'egg'), ing('d', 'gelatin')]))
      .toEqual(['egg', 'gelatin']);
  });

  it('handles an empty or missing list', () => {
    expect(tagsOf([])).toEqual([]);
    expect(tagsOf(null)).toEqual([]);
  });
});

describe('newHardTags — the one escalation', () => {
  it('is empty when this read found FEWER tags (the common wobble)', () => {
    const stored = [ing('gelatin', 'gelatin'), ing('egg', 'egg')];
    const thisRead = [ing('gelatin', 'gelatin')];
    expect(newHardTags(thisRead, stored)).toEqual([]);
  });

  it('is empty when the reads match', () => {
    const stored = [ing('egg', 'egg')];
    expect(newHardTags([ing('egg', 'egg')], stored)).toEqual([]);
  });

  it('escalates on a dictionary-sourced tag the stored verdict never saw', () => {
    const stored = [ing('sugar', null)];
    const thisRead = [ing('sugar', null), ing('gelatin', 'gelatin')];
    expect(newHardTags(thisRead, stored)).toEqual(['gelatin']);
  });

  it('does NOT escalate on a model-guessed tag', () => {
    // A model guess pinning a wrong ❌ for the full 90-day TTL is the
    // poisoning case this rule exists to prevent.
    const stored = [ing('sugar', null)];
    const thisRead = [ing('sugar', null), ing('groundnut extract', 'peanut', 'model')];
    expect(newHardTags(thisRead, stored)).toEqual([]);
  });

  it('escalates against an empty stored list', () => {
    expect(newHardTags([ing('egg', 'egg')], [])).toEqual(['egg']);
  });
});

describe('mergeIngredients — what an escalation re-evaluates', () => {
  it('carries a stored violation this scan missed', () => {
    const stored = [ing('gelatin', 'gelatin')];
    const thisRead = [ing('egg', 'egg')];
    expect(tagsOf(mergeIngredients(thisRead, stored))).toEqual(['egg', 'gelatin']);
  });

  it('lets the current read win on a tag collision (fresher source/confidence)', () => {
    const stored = [ing('gelatin', 'gelatin', 'model')];
    const thisRead = [ing('beef gelatin', 'gelatin', 'dictionary')];
    const merged = mergeIngredients(thisRead, stored);
    expect(merged).toHaveLength(1);
    expect(merged[0].name).toBe('beef gelatin');
    expect(merged[0].source).toBe('dictionary');
  });

  it('keeps untagged ingredients from the current read only', () => {
    const merged = mergeIngredients([ing('sugar')], [ing('salt'), ing('egg', 'egg')]);
    expect(merged.map((i) => i.name)).toEqual(['sugar', 'egg']);
  });
});
