// ============================================
// verdict-cache.test.js — pure-logic tests for the verdict-consistency cache
// key construction (PRD P1-29e). get/set are thin KV wrappers, exercised live.
// ============================================
import { describe, it, expect } from 'vitest';
import { buildCacheKey } from '../src/verdict-cache.js';

const ing = (name) => ({ name, tag: null, confidence: 1, source: 'dictionary', conflict: false });
const profile = (label, restrictions, overrides = {}) => ({
  hasProfile: true, profileLabel: label, restrictions, overrides,
});

describe('buildCacheKey — identity', () => {
  it('is stable for the same product name + profile', async () => {
    const k1 = await buildCacheKey('Parle-G Gold', [], profile('Vegan', []));
    const k2 = await buildCacheKey('Parle-G Gold', [], profile('Vegan', []));
    expect(k1).toBe(k2);
  });

  it('is case/whitespace insensitive on product name (OCR noise)', async () => {
    const k1 = await buildCacheKey('  Parle-G Gold ', [], profile('Vegan', []));
    const k2 = await buildCacheKey('parle-g gold', [], profile('Vegan', []));
    expect(k1).toBe(k2);
  });

  it('differs for a different product name', async () => {
    const k1 = await buildCacheKey('Parle-G Gold', [], profile('Vegan', []));
    const k2 = await buildCacheKey('Britannia Good Day', [], profile('Vegan', []));
    expect(k1).not.toBe(k2);
  });

  it('falls back to a sorted ingredient-name fingerprint when there is no product name (branch A)', async () => {
    const k1 = await buildCacheKey(null, [ing('Milk'), ing('Sugar')], profile('Vegan', []));
    const k2 = await buildCacheKey(null, [ing('sugar'), ing('milk')], profile('Vegan', [])); // different order, same set
    expect(k1).toBe(k2);
  });

  it('differs when the ingredient set differs (no product name)', async () => {
    const k1 = await buildCacheKey(null, [ing('Milk')], profile('Vegan', []));
    const k2 = await buildCacheKey(null, [ing('Milk'), ing('Sugar')], profile('Vegan', []));
    expect(k1).not.toBe(k2);
  });

  // Re-scan freshness (2026-08-19): the key now carries the ingredient
  // fingerprint even when a product name exists, so a re-scan of a CHANGED
  // label gets a fresh verdict instead of a stale 90-day cache hit.
  it('same product name + same read → same key (consistency preserved)', async () => {
    const k1 = await buildCacheKey('Parle-G Gold', [ing('Milk'), ing('Sugar')], profile('Vegan', []));
    const k2 = await buildCacheKey('Parle-G Gold', [ing('sugar'), ing('Milk')], profile('Vegan', [])); // OCR casing/order noise
    expect(k1).toBe(k2);
  });

  it('same product name + DIFFERENT read → different key (a reformulated label is never served stale)', async () => {
    const k1 = await buildCacheKey('Parle-G Gold', [ing('Milk'), ing('Sugar')], profile('Vegan', []));
    const k2 = await buildCacheKey('Parle-G Gold', [ing('Milk'), ing('Sugar'), ing('Gelatin')], profile('Vegan', []));
    expect(k1).not.toBe(k2);
  });
});

describe('buildCacheKey — profile fingerprint', () => {
  it('differs for a different profile label, same product', async () => {
    const k1 = await buildCacheKey('X', [], profile('Vegan', []));
    const k2 = await buildCacheKey('X', [], profile('Vegetarian', []));
    expect(k1).not.toBe(k2);
  });

  it('differs when ingredient_overrides differ (two "Vegan" users with different rules must not share a verdict)', async () => {
    const k1 = await buildCacheKey('X', [], profile('Vegan', [], { honey: 'allow' }));
    const k2 = await buildCacheKey('X', [], profile('Vegan', [], {}));
    expect(k1).not.toBe(k2);
  });

  it('disclosure mode (no profile) gets its own stable fingerprint, distinct from any confirmed profile', async () => {
    const k1 = await buildCacheKey('X', [], null);
    const k2 = await buildCacheKey('X', [], { hasProfile: false });
    const k3 = await buildCacheKey('X', [], profile('Vegan', []));
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
  });
});

// INGREDIENT_ENGINE_SPEC.md §4 — the key carries the rule-set hash so a
// data change (alias/threshold) invalidates every cached entry on its own.
describe('buildCacheKey — carries the rule-set version', () => {
  it('includes a rule-set segment distinct from the identity/profile segments', async () => {
    const key = await buildCacheKey('X', [], profile('Vegan', []));
    // verdictcache:<schema>:<ruleSet>:<identity>:<profile> — five segments.
    expect(key.split(':')).toHaveLength(5);
  });

  it('the rule-set segment is identical across two different products/profiles (same running rule set)', async () => {
    const k1 = await buildCacheKey('Parle-G Gold', [], profile('Vegan', []));
    const k2 = await buildCacheKey('Britannia Good Day', [], profile('Jain', []));
    const ruleSetOf = (k) => k.split(':')[2];
    expect(ruleSetOf(k1)).toBe(ruleSetOf(k2));
  });
});
