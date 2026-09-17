// B45 / B46 / B47 / B50 — the four small ones, 2026-09-17.
import { describe, it, expect } from 'vitest';
import { classify } from '../src/classify.js';
import { ruleLabel } from '../src/profile-edit.js';
import { TAG_LABELS, tagLabelShort } from '../src/watchlist.js';
import { getProfileViewText, removableRules } from '../src/profile-view.js';

describe('B45 — leaving a tradition by chat', () => {
  // Before: every one of these fell through to the food path and did nothing,
  // leaving the tradition on with no word to the user.
  const removals = [
    'I am not Jain anymore', 'I am no longer Jain', 'remove Jain',
    'I stopped being Jain', "I'm not jain", 'drop my jain rules',
    'I dont follow jain', 'I am not BAPS anymore',
  ];
  for (const t of removals) {
    it(`treats ${JSON.stringify(t)} as a removal`, () => {
      expect(classify(t, false).params.community_remove).toBe(true);
    });
  }

  // The half that matters more: a loose pattern here would hijack ordinary
  // messages, and "I am not Jain, can I eat this?" is a FOOD question.
  const notRemovals = ['I am Jain', 'im jain', 'I am not Jain, can I eat this?', 'is this jain?', 'jain'];
  for (const t of notRemovals) {
    it(`leaves ${JSON.stringify(t)} alone`, () => {
      expect(classify(t, false).params.community_remove).toBeUndefined();
    });
  }
});

describe('B47 — one label table, and it fits a WhatsApp row', () => {
  it('names the rules that used to print as raw ids', () => {
    expect(ruleLabel('brinjal_figs')).toBe('Brinjal & figs');
    expect(ruleLabel('yeast_fermented')).toBe('Yeast & fermented');
    expect(ruleLabel('other_root_veg')).toBe('Root vegetables');
    expect(ruleLabel('ginger_turmeric_fresh')).toBe('Fresh ginger / turmeric');
  });

  it('every short label fits the 24-char row cap and never ends mid-punctuation', () => {
    for (const id of Object.keys(TAG_LABELS)) {
      const short = tagLabelShort(id);
      expect(short.length, id).toBeLessThanOrEqual(24);
      expect(short, id).not.toMatch(/[\s/,&-]$/);
    }
  });

  it('short labels stay distinct — a cap that collides is worse than a long name', () => {
    const shorts = Object.keys(TAG_LABELS).map(tagLabelShort);
    expect(new Set(shorts).size).toBe(shorts.length);
  });

  it("does NOT shorten the web form's own copy", () => {
    // A first attempt trimmed the table itself to fit the picker, changing the
    // form's wording to satisfy a different surface. The cap belongs in
    // tagLabelShort, not in the shared table.
    expect(TAG_LABELS.ginger_turmeric_fresh).toBe('Fresh ginger / turmeric root');
  });

  it('leaves an ordinary tag to the id fallback', () => {
    expect(ruleLabel('gelatin')).toBe('gelatin');
  });
});

describe('B50 — the view and the picker agree on the count', () => {
  const jain = {
    base_diet: 'vegetarian', religious_overlay: 'jain',
    confirmed_profiles: ['vegetarian', 'peanut'],
    restricted_ingredients: [], ingredient_overrides: [],
  };

  it('names the tradition rules the view used to hide', () => {
    const text = getProfileViewText(jain);
    expect(text).toMatch(/Tradition: Jain — 10 more rules/);
    // Named, not just counted — "10 more rules" alone says nothing about what.
    expect(text).toMatch(/Onion, Garlic and 8 others/);
  });

  it('the two numbers add up to what the remove picker offers', () => {
    const text = getProfileViewText(jain);
    const shownExtra = Number(text.match(/— (\d+) more rules/)[1]);
    const ownRules = (text.match(/^• /gm) || []).length;
    expect(ownRules + shownExtra).toBe(removableRules(jain).length);
  });

  it('a profile with no tradition gains no extra line', () => {
    const vegan = {
      base_diet: 'vegan', confirmed_profiles: ['vegan'],
      restricted_ingredients: [], ingredient_overrides: [],
    };
    expect(getProfileViewText(vegan)).not.toMatch(/more rules/);
  });
});
