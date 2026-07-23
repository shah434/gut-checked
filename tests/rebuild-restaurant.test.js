// rebuild-restaurant.test.js — restaurantDietTag pure logic. Fixes the bug
// where every non-BAPS user (including plain vegetarian/vegan users with no
// religious overlay) got searched/labeled against "Jain friendly".
import { describe, it, expect } from 'vitest';
import { restaurantDietTag } from '../src/rebuild-restaurant.js';

describe('restaurantDietTag', () => {
  it('BAPS/swaminarayan overlay → BAPS tag', () => {
    expect(restaurantDietTag({ religious_overlay: 'swaminarayan' })).toBe('BAPS Swaminarayan friendly');
    expect(restaurantDietTag({ community: 'baps' })).toBe('BAPS Swaminarayan friendly'); // legacy field fallback
  });

  it('Jain overlay → Jain tag', () => {
    expect(restaurantDietTag({ religious_overlay: 'jain' })).toBe('Jain friendly');
    expect(restaurantDietTag({ community: 'jain' })).toBe('Jain friendly'); // legacy field fallback
  });

  it('vegan base_diet with no overlay → vegan tag, NOT Jain', () => {
    expect(restaurantDietTag({ base_diet: 'vegan' })).toBe('vegan friendly');
  });

  it('plain vegetarian user with no overlay → vegetarian tag, NOT Jain (the bug this fixes)', () => {
    expect(restaurantDietTag({ base_diet: 'vegetarian' })).toBe('vegetarian friendly');
    expect(restaurantDietTag({})).toBe('vegetarian friendly');
  });

  it('a nong/halal overlay (no dedicated restaurant tag) falls back to vegetarian, not Jain', () => {
    expect(restaurantDietTag({ religious_overlay: 'nong' })).toBe('vegetarian friendly');
    expect(restaurantDietTag({ religious_overlay: 'halal' })).toBe('vegetarian friendly');
  });
});
