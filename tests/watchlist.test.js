// ============================================
// watchlist.test.js — structural integrity tests for the F1 tag dictionary
// (PRD P1-10..13 acceptance criteria).
// ============================================
import { describe, it, expect } from 'vitest';
import {
  TAG_LIST, TAGS, CATEGORIES, TIERS, VEG_STATUS,
  triggersForCategory, findTagByAlias,
} from '../src/watchlist.js';

describe('watchlist — tag shape', () => {
  it('every tag has a unique id, aliases, category, tier, and vegStatus', () => {
    const seen = new Set();
    for (const tag of TAG_LIST) {
      expect(tag.id).toBeTruthy();
      expect(seen.has(tag.id)).toBe(false);
      seen.add(tag.id);
      expect(Array.isArray(tag.aliases)).toBe(true);
      expect(Array.isArray(tag.category)).toBe(true);
      expect(tag.category.length).toBeGreaterThan(0);
      expect(Object.values(TIERS)).toContain(tag.tier);
      expect(Object.values(VEG_STATUS)).toContain(tag.vegStatus);
    }
  });

  it('every alias resolves back to its own tag via findTagByAlias', () => {
    for (const tag of TAG_LIST) {
      for (const alias of tag.aliases) {
        const found = findTagByAlias(alias);
        expect(found, `alias "${alias}" should resolve`).not.toBeNull();
        expect(found.id).toBe(tag.id);
      }
      // The id itself is also a valid lookup key.
      expect(findTagByAlias(tag.id)?.id).toBe(tag.id);
    }
  });

  it('findTagByAlias is case-insensitive (both id and alias lookup) and returns null for unknown text', () => {
    expect(findTagByAlias('GELATIN')?.id).toBe('gelatin');
    expect(findTagByAlias('Gelatine')?.id).toBe('gelatin');
    expect(findTagByAlias('kombucha')).toBeNull();
    expect(findTagByAlias('')).toBeNull();
  });

  it('no tag is orphaned — every category it lists exists in CATEGORIES', () => {
    for (const tag of TAG_LIST) {
      for (const catId of tag.category) {
        expect(CATEGORIES[catId], `tag "${tag.id}" references unknown category "${catId}"`).toBeDefined();
      }
    }
  });
});

describe('watchlist — category shape', () => {
  it('every category has discriminators that reference real tags in its own trigger set', () => {
    for (const [catId, cat] of Object.entries(CATEGORIES)) {
      const triggers = triggersForCategory(catId);
      expect(triggers.length, `category "${catId}" has no triggers`).toBeGreaterThan(0);
      for (const d of cat.discriminators) {
        expect(TAGS[d], `discriminator "${d}" on "${catId}" is not a real tag`).toBeDefined();
        expect(triggers, `discriminator "${d}" on "${catId}" is not one of its own triggers`).toContain(d);
      }
    }
  });

  it('every variancePoint references a real tag that is a trigger of its category', () => {
    for (const [catId, cat] of Object.entries(CATEGORIES)) {
      const triggers = triggersForCategory(catId);
      for (const v of cat.variancePoints) {
        expect(TAGS[v], `variance point "${v}" on "${catId}" is not a real tag`).toBeDefined();
        expect(triggers).toContain(v);
      }
    }
  });

  it('pickerRows are at most 4 (WhatsApp list message row cap, P1-41)', () => {
    for (const [catId, cat] of Object.entries(CATEGORIES)) {
      expect(cat.pickerRows.length, `"${catId}" has more than 4 picker rows`).toBeLessThanOrEqual(4);
    }
  });

  it('minConfirmed is a positive integer', () => {
    for (const cat of Object.values(CATEGORIES)) {
      expect(Number.isInteger(cat.minConfirmed)).toBe(true);
      expect(cat.minConfirmed).toBeGreaterThan(0);
    }
  });
});

describe('watchlist — content spot checks', () => {
  it('compounded hing carries both its Jain identity and gluten (P1-10 acceptance)', () => {
    const hing = TAGS.hing_compounded;
    expect(hing.category).toContain('jain');
    expect(hing.category).toContain('gluten_free');
  });

  it('allergy cross-contamination tags always warn and are never a plain trigger', () => {
    const ccTags = TAG_LIST.filter(t => t.id.startsWith('cross_contamination:'));
    expect(ccTags.length).toBe(4);
    for (const tag of ccTags) {
      expect(tag.alwaysWarn).toBe(true);
      expect(tag.tier).toBe(TIERS.ALLERGY);
    }
  });

  it('gelatin triggers vegetarian, vegan, and halal (cross-cutting tag)', () => {
    expect(TAGS.gelatin.category.sort()).toEqual(['halal', 'vegan', 'vegetarian']);
  });

  it('Jain variance points match BUSINESS_PLAN §4.5 exactly', () => {
    expect(CATEGORIES.jain.variancePoints.sort()).toEqual(
      ['brinjal_figs', 'honey', 'root_veg', 'yeast_fermented'].sort()
    );
  });
});
