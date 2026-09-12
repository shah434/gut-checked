// ============================================
// allergen-relevance.test.js — the `Heads up:` relevance gate (§5.3).
//
// The load-bearing test in this file is "no categories → still shows". The
// table is built inverted precisely so that missing data fails toward showing
// an allergen rather than toward silence, and OFF's categories_tags are absent
// on roughly 1 in 9 real products.
// ============================================
import { describe, it, expect } from 'vitest';
import {
  isSurprisingAllergen, relevantAskCategories, askCategoryFor,
  ASKABLE_CATEGORIES, EXPECTED, settledCategories,
} from '../src/allergen-relevance.js';
import { evaluateVerdict } from '../src/verdict-eval.js';
import { renderVerdict } from '../src/verdict.js';
import { effectiveRestrictions } from '../src/profiles.js';

describe('isSurprisingAllergen — fails toward showing', () => {
  it('shows when categoryTags is missing entirely', () => {
    expect(isSurprisingAllergen('peanut', null)).toBe(true);
    expect(isSurprisingAllergen('peanut', undefined)).toBe(true);
  });

  it('shows when categoryTags is empty — ~1 in 9 real OFF products', () => {
    expect(isSurprisingAllergen('peanut', [])).toBe(true);
  });

  it('shows for an unrecognised category', () => {
    expect(isSurprisingAllergen('peanut', ['en:Namkeen', 'en:mystery'])).toBe(true);
  });

  it('shows when the category is known but says nothing about THIS allergen', () => {
    expect(isSurprisingAllergen('sesame', ['en:peanut-butters'])).toBe(true);
  });

  it('survives junk in the category array without throwing', () => {
    expect(isSurprisingAllergen('peanut', [null, 42, undefined, {}])).toBe(true);
  });
});

describe('isSurprisingAllergen — suppresses the genuinely obvious', () => {
  it('peanut in peanut butter is not worth an ask', () => {
    expect(isSurprisingAllergen('peanut', ['en:peanut-butters'])).toBe(false);
  });

  it('tree nut in a packet of cashews is not worth an ask', () => {
    expect(isSurprisingAllergen('tree_nut', ['en:cashew-nuts'])).toBe(false);
  });

  it('soy in soy sauce is not worth an ask', () => {
    expect(isSurprisingAllergen('soy', ['en:soy-sauces'])).toBe(false);
  });

  it('matches on any one of several categories, not just the first', () => {
    expect(isSurprisingAllergen('peanut', ['en:snacks', 'en:spreads', 'en:peanut-butters'])).toBe(false);
  });

  it('is case-insensitive on category ids', () => {
    expect(isSurprisingAllergen('peanut', ['EN:PEANUT-BUTTERS'])).toBe(false);
  });
});

describe('scope — every askable allergy category, milk and gluten included', () => {
  // The line is a QUESTION, not a standing warning. Milk is in ~54% of Indian
  // packaged food, but ask-ledger retires each category after a decline or two
  // soft passes, so one user sees it a handful of times ever. A first-time
  // question is not wallpaper; a permanent warning would be.
  it('dairy is in scope — all four dairy tags ask ONE question', () => {
    for (const t of ['milk_solids', 'whey_casein', 'lactose', 'ghee_butter_cream']) {
      expect(askCategoryFor(t), t).toBe('dairy_free');
      expect(isSurprisingAllergen(t, ['en:crisps']), t).toBe(true);
    }
  });

  it('gluten is in scope, and both grains ask ONE question', () => {
    expect(askCategoryFor('wheat')).toBe('gluten_free');
    expect(askCategoryFor('barley')).toBe('gluten_free');
    expect(isSurprisingAllergen('wheat', ['en:crisps'])).toBe(true);
  });

  it('every askable category fires given no product category', () => {
    const one = { peanut: 'peanut', tree_nut: 'tree_nut', sesame: 'sesame', soy: 'soy',
                  milk_solids: 'dairy_free', wheat: 'gluten_free', egg: 'eggless' };
    for (const [tag, cat] of Object.entries(one)) {
      expect(isSurprisingAllergen(tag, []), tag).toBe(true);
      expect(askCategoryFor(tag), tag).toBe(cat);
    }
  });

  it('a non-allergen tag never produces one', () => {
    expect(isSurprisingAllergen('gelatin', [])).toBe(false);
    expect(isSurprisingAllergen('onion', [])).toBe(false);
    expect(askCategoryFor('gelatin')).toBeNull();
  });

  it('the unspecified-nut advisory resolves to a real ask', () => {
    expect(isSurprisingAllergen('nuts_unspecified', [])).toBe(true);
  });
});

describe('tag id handling', () => {
  it('accepts a raw cross-contamination id as well as a subject tag', () => {
    // "may contain peanuts" and a direct peanut hit must resolve to one entry,
    // so a caller does not have to remember which side of subjectTag it is on.
    expect(isSurprisingAllergen('cross_contamination:peanut', [])).toBe(true);
    expect(isSurprisingAllergen('cross_contamination:peanut', ['en:peanut-butters'])).toBe(false);
  });

  it('never throws on rubbish input', () => {
    expect(isSurprisingAllergen(null, [])).toBe(false);
    expect(isSurprisingAllergen(undefined, null)).toBe(false);
    expect(isSurprisingAllergen(42, [])).toBe(false);
    expect(isSurprisingAllergen('', [])).toBe(false);
  });
});

describe('relevantAskCategories', () => {
  it('returns ask CATEGORIES, in first-seen order', () => {
    const allergens = [
      { name: 'milk solids', tag: 'milk_solids' },
      { name: 'roasted peanuts', tag: 'peanut' },
      { name: 'sesame seeds', tag: 'sesame' },
    ];
    expect(relevantAskCategories(allergens, ['en:snacks']))
      .toEqual(['dairy_free', 'peanut', 'sesame']);
  });

  it('DEDUPES four dairy ingredients into one question', () => {
    // The guardrail this protects: "repeat asks for the same ingredient above
    // 0 = fail". Keyed on the tag, this would be three separate asks.
    const allergens = [
      { name: 'milk solids', tag: 'milk_solids' },
      { name: 'whey', tag: 'whey_casein' },
      { name: 'lactose', tag: 'lactose' },
    ];
    expect(relevantAskCategories(allergens, [])).toEqual(['dairy_free']);
  });

  it('drops what the product category makes obvious', () => {
    const allergens = [{ tag: 'milk_solids' }, { tag: 'peanut' }];
    expect(relevantAskCategories(allergens, ['en:cheeses'])).toEqual(['peanut']);
  });

  it('returns [] for a non-array, rather than throwing', () => {
    expect(relevantAskCategories(null, [])).toEqual([]);
    expect(relevantAskCategories(undefined, [])).toEqual([]);
  });

  it('tolerates null entries in the array', () => {
    expect(relevantAskCategories([null, { tag: 'peanut' }], [])).toEqual(['peanut']);
  });
});

describe('table integrity', () => {
  it('every EXPECTED value names a real askable category', () => {
    // A typo here silently suppresses nothing, which is the quiet kind of bug.
    for (const [cat, tags] of Object.entries(EXPECTED)) {
      for (const t of tags) {
        expect(ASKABLE_CATEGORIES.has(t), `${cat} -> ${t}`).toBe(true);
      }
    }
  });

  it('every EXPECTED key is a lowercase en: category id', () => {
    for (const k of Object.keys(EXPECTED)) {
      expect(k, k).toBe(k.toLowerCase());
      expect(k.startsWith('en:'), k).toBe(true);
    }
  });
});


// ── The line stops once it has been answered ────────────────────────────────
// This module's header always said the row is a question, not a standing
// warning — but only the ASK consulted the ledger, so the row itself ran
// forever. These pin the half that was missing.
function ledger(entries) {
  return { scans: 3, all_scans: 3, cooldown_until: 0, stopped: false, asks: entries };
}
function entry(outcome, extra = {}) {
  return { shown: 1, soft: 0, at_appearances: 0, at_scan: 0, outcome, ...extra };
}

describe('settledCategories — an ANSWER, never a used-up budget', () => {
  it('counts a form box left empty (recorded as "accepted" with no rule)', () => {
    expect([...settledCategories({ ask_state: ledger({ sesame: entry('accepted') }) })]).toEqual(['sesame']);
  });

  it('counts an outright "no" to the ask', () => {
    expect([...settledCategories({ ask_state: ledger({ soy: entry('declined') }) })]).toEqual(['soy']);
  });

  it('counts the legacy declined_asks array', () => {
    expect([...settledCategories({ declined_asks: ['peanut'] })]).toEqual(['peanut']);
  });

  it('does NOT count an ask that merely ran out of turns — nobody answered it', () => {
    expect([...settledCategories({ ask_state: ledger({ soy: entry(null, { shown: 3 }) }) })]).toEqual([]);
    expect([...settledCategories({ ask_state: ledger({ soy: entry(null, { soft: 2 }) }) })]).toEqual([]);
  });

  it('ignores ledger keys that are not askable allergy categories', () => {
    expect([...settledCategories({ ask_state: ledger({ diet_pick: entry('accepted'), onion: entry('accepted') }) })]).toEqual([]);
  });

  it('is empty for a user with no history at all', () => {
    expect([...settledCategories({})]).toEqual([]);
    expect([...settledCategories(null)]).toEqual([]);
  });
});

describe('the allergy row drops categories the user has answered', () => {
  const user = { confirmed_profiles: ['vegetarian'], base_diet: 'vegetarian' };
  const ing = (name, tag) => ({ name, tag, confidence: 1, source: 'dictionary' });
  const label = [ing('Wheat flour', 'wheat'), ing('Sesame seeds', 'sesame'), ing('Sugar', null)];

  function render(u, ingredients) {
    const profile = effectiveRestrictions(u);
    const evald = evaluateVerdict(ingredients, profile);
    return renderVerdict({
      ...evald, productName: 'Til Chikki', profileLabel: profile.label,
      settledAllergenCats: settledCategories(u),
    });
  }

  it('still names an allergen nobody has answered about', () => {
    expect(render(user, label)).toMatch(/has gluten and sesame/);
  });

  it('stops naming it once the user has said no', () => {
    const answered = { ...user, ask_state: ledger({ sesame: entry('accepted'), gluten_free: entry('accepted') }) };
    const msg = render(answered, label);
    expect(msg).not.toMatch(/sesame/i);
    expect(msg).not.toMatch(/Worth knowing/);
  });

  it('NEVER drops a "may contain" advisory — a shared factory is a different risk', () => {
    const answered = {
      ...user,
      ask_state: ledger({ sesame: entry('accepted'), gluten_free: entry('accepted'), peanut: entry('accepted') }),
    };
    const msg = render(answered, [...label, ing('may contain peanuts', 'cross_contamination:peanut')]);
    expect(msg).toMatch(/may contain peanuts/);
  });

  it('keeps an allergen the user was never asked about, even when others are settled', () => {
    const answered = { ...user, ask_state: ledger({ gluten_free: entry('accepted') }) };
    const msg = render(answered, label);
    expect(msg).toMatch(/sesame/);
    expect(msg).not.toMatch(/gluten/);
  });

  it('with no settledAllergenCats passed at all, behaves exactly as before', () => {
    const profile = effectiveRestrictions(user);
    const evald = evaluateVerdict(label, profile);
    expect(renderVerdict({ ...evald, productName: 'Til Chikki', profileLabel: profile.label }))
      .toMatch(/has gluten and sesame/);
  });
});
