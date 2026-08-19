// ============================================
// diet-allergy-parser.test.js — the typed onboarding path's parser
// (2026-07-24). parseDietAndAllergiesLocally is pure; resolveUnresolvedAllergyTerms
// is I/O (fetch stubbed, mirrors edit-parser.test.js's pattern).
// ============================================
import { describe, it, expect, vi, afterEach } from 'vitest';
import { parseDietAndAllergiesLocally, resolveUnresolvedAllergyTerms, hasSelfDeclaredDiet, resolveRestrictionTerm } from '../src/diet-allergy-parser.js';

describe('parseDietAndAllergiesLocally — diet only', () => {
  it('resolves a plain diet word to the matching DIET_PICK_MAP entry', () => {
    const out = parseDietAndAllergiesLocally('vegetarian');
    expect(out.diet).toEqual({ base_diet: 'vegetarian', label: 'Vegetarian' });
    expect(out.resolvedAllergyTags).toEqual([]);
    expect(out.unresolvedAllergyTerms).toEqual([]);
  });

  it('resolves a religious overlay word to base_diet + religious_overlay together', () => {
    const out = parseDietAndAllergiesLocally('Jain');
    expect(out.diet).toEqual({ base_diet: 'vegetarian', religious_overlay: 'jain', label: 'Jain' });
  });

  it('is case-insensitive and tolerates surrounding text', () => {
    expect(parseDietAndAllergiesLocally('VEGAN').diet.base_diet).toBe('vegan');
    expect(parseDietAndAllergiesLocally("I'm vegan please").diet.base_diet).toBe('vegan');
  });

  it('recognizes common non-vegetarian spellings', () => {
    for (const phrase of ['non-vegetarian', 'non vegetarian', 'nonveg', 'non-veg', 'non veg']) {
      expect(parseDietAndAllergiesLocally(phrase).diet.base_diet).toBe('non_vegetarian');
    }
  });

  // Diet-word audit (2026-08-19): 'non veg' (space variant) used to match the
  // bare 'veg' entry and resolve to VEGETARIAN — the opposite of what it
  // means. Longest-first matching must keep the two-word entry ahead of 'veg'.
  it('"non veg" is non-vegetarian, never vegetarian — the space-variant bug', () => {
    expect(parseDietAndAllergiesLocally('non veg').diet.base_diet).toBe('non_vegetarian');
  });

  // Diet-word audit (2026-08-19): common casual and derived spellings were
  // all MISSES — "I'm veggie" silently fell through unresolved.
  it('recognizes the common casual/derived spellings (veggie, -ism forms)', () => {
    expect(parseDietAndAllergiesLocally('veggie').diet.base_diet).toBe('vegetarian');
    expect(parseDietAndAllergiesLocally('vegetarianism').diet.base_diet).toBe('vegetarian');
    expect(parseDietAndAllergiesLocally('eggitarian').diet.base_diet).toBe('eggetarian');
    expect(parseDietAndAllergiesLocally('veganism').diet.base_diet).toBe('vegan');
    expect(parseDietAndAllergiesLocally('jainism').diet.religious_overlay).toBe('jain');
  });

  it('recognizes baps as a synonym for swaminarayan', () => {
    expect(parseDietAndAllergiesLocally('baps').diet.religious_overlay).toBe('swaminarayan');
  });

  it('does NOT resolve "no onion garlic" — NONG was retired, this must fall through unresolved rather than guess jain or baps', () => {
    expect(parseDietAndAllergiesLocally('no onion garlic').diet).toBeNull();
  });

  it('returns null diet when no diet word is present at all', () => {
    expect(parseDietAndAllergiesLocally('hello there').diet).toBeNull();
  });

  it("doesn't false-positive 'veg' inside an unrelated word", () => {
    // "vegetable" contains "veg" — must not resolve as a bare diet word.
    expect(parseDietAndAllergiesLocally('I like vegetables').diet).toBeNull();
  });
});

describe('parseDietAndAllergiesLocally — allergies only', () => {
  it('requires an explicit "allergic"/"allergy" signal — bare ingredient words are never assumed to be allergies', () => {
    const out = parseDietAndAllergiesLocally('peanuts and tree nuts');
    expect(out.resolvedAllergyTags).toEqual([]);
    expect(out.unresolvedAllergyTerms).toEqual([]);
  });

  it('resolves a single allergy after the signal word', () => {
    const out = parseDietAndAllergiesLocally('allergic to peanuts');
    expect(out.resolvedAllergyTags).toEqual(['peanut']);
  });

  it('resolves multiple allergies split on "and"', () => {
    const out = parseDietAndAllergiesLocally('allergic to peanuts and sesame');
    expect(out.resolvedAllergyTags.sort()).toEqual(['peanut', 'sesame']);
  });

  it('resolves multiple allergies split on commas', () => {
    const out = parseDietAndAllergiesLocally('I have allergies: peanuts, tree nuts, shellfish');
    expect(out.resolvedAllergyTags.sort()).toEqual(['peanut', 'shellfish', 'tree_nut']);
  });

  it('dedupes a repeated allergy mention', () => {
    const out = parseDietAndAllergiesLocally('allergic to peanuts and peanut butter');
    expect(out.resolvedAllergyTags).toEqual(['peanut']);
  });

  it('reports a genuinely unknown term as unresolved, not dropped', () => {
    const out = parseDietAndAllergiesLocally('allergic to durian');
    expect(out.resolvedAllergyTags).toEqual([]);
    expect(out.unresolvedAllergyTerms).toEqual(['durian']);
  });

  it('a term matching a non-allergy-tier tag (onion is RELIGIOUS, not ALLERGY) is unresolved, not silently accepted', () => {
    const out = parseDietAndAllergiesLocally('allergic to onion');
    expect(out.resolvedAllergyTags).toEqual([]);
    expect(out.unresolvedAllergyTerms).toEqual(['onion']);
  });

  it('mixes resolved and unresolved terms in one message', () => {
    const out = parseDietAndAllergiesLocally('allergic to peanuts and durian');
    expect(out.resolvedAllergyTags).toEqual(['peanut']);
    expect(out.unresolvedAllergyTerms).toEqual(['durian']);
  });
});

describe('parseDietAndAllergiesLocally — diet and allergies together', () => {
  it('resolves the exact motivating example', () => {
    const out = parseDietAndAllergiesLocally('vegetarian, allergic to peanuts and sesame');
    expect(out.diet.base_diet).toBe('vegetarian');
    expect(out.resolvedAllergyTags.sort()).toEqual(['peanut', 'sesame']);
    expect(out.unresolvedAllergyTerms).toEqual([]);
  });

  it('does not report a diet word that leaked into the allergy clause as an unresolved allergy term', () => {
    const out = parseDietAndAllergiesLocally('allergic to peanuts, vegetarian');
    expect(out.diet.base_diet).toBe('vegetarian');
    expect(out.resolvedAllergyTags).toEqual(['peanut']);
    expect(out.unresolvedAllergyTerms).toEqual([]);
  });

  it('handles diet + allergy in either order', () => {
    const out = parseDietAndAllergiesLocally('jain, allergic to shellfish');
    expect(out.diet.religious_overlay).toBe('jain');
    expect(out.resolvedAllergyTags).toEqual(['shellfish']);
  });

  // 'halal' was removed from DIET_WORD_TO_PICK_KEY on 2026-08-08 along with
  // the category. It must fall through UNRESOLVED rather than resolve to
  // plain vegetarian: halal permits meat, so that mapping would assert
  // something false about the user. Same stance as the ambiguous phrasings.
  it('halal no longer resolves to a diet, and does not swallow the allergy', () => {
    const out = parseDietAndAllergiesLocally('halal, allergic to shellfish');
    expect(out.diet).toBeNull();
    expect(out.resolvedAllergyTags).toEqual(['shellfish']);
  });
});

const env = { ANTHROPIC_KEY: 'test' };
function mockClaudeReply(text) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    status: 200,
    json: async () => ({ content: [{ text }] }),
  }));
}
afterEach(() => vi.unstubAllGlobals());

describe('resolveUnresolvedAllergyTerms — the residue Claude call', () => {
  it('returns an empty array without calling Claude when there is nothing to resolve', async () => {
    vi.stubGlobal('fetch', vi.fn());
    expect(await resolveUnresolvedAllergyTerms([], env)).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('maps a term Claude confidently resolves', async () => {
    mockClaudeReply('[{"term":"prawns","tag":"shellfish"}]');
    expect(await resolveUnresolvedAllergyTerms(['prawns'], env))
      .toEqual([{ term: 'prawns', tag: 'shellfish' }]);
  });

  // Same hole as the edit parser's (staging, 2026-07-27): this prompt lists
  // ALLERGY TAG ids only, so a term naming a whole category comes back as one
  // arbitrary member — and the caller feeds this straight to planAddRules.
  it('widens a category-worded term Claude answered with a single member tag', async () => {
    mockClaudeReply('[{"term":"any dairy","tag":"milk_solids"}]');
    expect(await resolveUnresolvedAllergyTerms(['any dairy'], env))
      .toEqual([{ term: 'any dairy', tag: 'category:dairy_free' }]);
  });

  it('leaves a term that names no category exactly as resolved', async () => {
    mockClaudeReply('[{"term":"prawn crackers","tag":"shellfish"}]');
    expect(await resolveUnresolvedAllergyTerms(['prawn crackers'], env))
      .toEqual([{ term: 'prawn crackers', tag: 'shellfish' }]);
  });

  it('keeps an ambiguous term as null rather than guessing', async () => {
    mockClaudeReply('[{"term":"nuts","tag":null}]');
    expect(await resolveUnresolvedAllergyTerms(['nuts'], env))
      .toEqual([{ term: 'nuts', tag: null }]);
  });

  it('rejects a hallucinated tag id not in the real vocabulary', async () => {
    mockClaudeReply('[{"term":"weird thing","tag":"not_a_real_tag"}]');
    expect(await resolveUnresolvedAllergyTerms(['weird thing'], env))
      .toEqual([{ term: 'weird thing', tag: null }]);
  });

  it('rejects a hallucinated tag that IS real but not allergy-tier (e.g. onion)', async () => {
    mockClaudeReply('[{"term":"onions","tag":"onion"}]');
    expect(await resolveUnresolvedAllergyTerms(['onions'], env))
      .toEqual([{ term: 'onions', tag: null }]);
  });

  it('re-keys by term rather than trusting array position — a dropped entry does not misattribute to the wrong term', async () => {
    // Model only returned ONE of the two requested terms.
    mockClaudeReply('[{"term":"prawns","tag":"shellfish"}]');
    const out = await resolveUnresolvedAllergyTerms(['prawns', 'durian'], env);
    expect(out).toEqual([
      { term: 'prawns', tag: 'shellfish' },
      { term: 'durian', tag: null },
    ]);
  });

  it('falls back to all-null on malformed JSON, never throws', async () => {
    mockClaudeReply('not json at all');
    expect(await resolveUnresolvedAllergyTerms(['durian', 'jackfruit'], env))
      .toEqual([{ term: 'durian', tag: null }, { term: 'jackfruit', tag: null }]);
  });

  it('falls back to all-null on an API failure, never throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 529, json: async () => ({}) }));
    expect(await resolveUnresolvedAllergyTerms(['durian'], env))
      .toEqual([{ term: 'durian', tag: null }]);
  });

  it('falls back to all-null on a network error, never throws', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('boom')));
    expect(await resolveUnresolvedAllergyTerms(['durian'], env))
      .toEqual([{ term: 'durian', tag: null }]);
  });
});

// 2026-07-25: live bug — "im vegetarian" said spontaneously (no diet_pick
// pending) did nothing, or worse, got reinterpreted against an unrelated
// pending ask. hasSelfDeclaredDiet is the gate commands.js uses to catch a
// genuine self-declaration anywhere, anytime — deliberately tight (first-
// person phrase immediately before the diet word) so a food QUESTION never
// misfires as a profile statement.
describe('hasSelfDeclaredDiet', () => {
  it('recognizes "im X"/"i\'m X"/"i am X" immediately before a diet word', () => {
    expect(hasSelfDeclaredDiet('im vegetarian')).toBe(true);
    expect(hasSelfDeclaredDiet("i'm vegan")).toBe(true);
    expect(hasSelfDeclaredDiet('i am a vegan')).toBe(true);
    expect(hasSelfDeclaredDiet('i am jain')).toBe(true);
  });

  it('does NOT fire on a food question that merely mentions a diet word', () => {
    expect(hasSelfDeclaredDiet('is this vegetarian?')).toBe(false);
    expect(hasSelfDeclaredDiet('is maggi vegan friendly?')).toBe(false);
  });

  it('does not fire on a diet word with no self-declaration signal at all', () => {
    expect(hasSelfDeclaredDiet('vegetarian')).toBe(false);
    expect(hasSelfDeclaredDiet('vegan options please')).toBe(false);
  });

  it('recognizes it even mid-sentence, alongside other content', () => {
    expect(hasSelfDeclaredDiet('hey just so you know im vegetarian ok thanks')).toBe(true);
  });

  it('returns false for empty/missing text, never throws', () => {
    expect(hasSelfDeclaredDiet('')).toBe(false);
    expect(hasSelfDeclaredDiet(null)).toBe(false);
    expect(hasSelfDeclaredDiet(undefined)).toBe(false);
  });
});

// ============================================
// Category-level terms (2026-07-27). "gluten" and "dairy" — two of the eight
// things commands.js's own copy promises it can flag — resolved to NOTHING
// before this: they're category ids, not tag ids or aliases.
// ============================================
describe('resolveRestrictionTerm — category vs tag', () => {
  it('resolves the words with no single tag to a category', () => {
    for (const term of ['gluten', 'celiac', 'coeliac', 'gluten intolerant', 'gluten intolerance',
      'celiac disease', 'coeliac disease', 'gluten sensitivity']) {
      expect(resolveRestrictionTerm(term)).toEqual({ kind: 'category', id: 'gluten_free' });
    }
    for (const term of ['dairy', 'milk', 'dairy products', 'dairy intolerant', 'dairy intolerance',
      'milk intolerant', 'milk intolerance', 'dairy sensitivity']) {
      expect(resolveRestrictionTerm(term)).toEqual({ kind: 'category', id: 'dairy_free' });
    }
  });

  // These are each a category id AND a tag id, and must stay on the tag path:
  // the category also carries the matching cross_contamination:* tag, so
  // confirming it would turn a "may contain peanuts" ⚠️ into a hard ❌ (P1-13).
  it('keeps peanut/sesame/soy/shellfish on the TAG path', () => {
    for (const term of ['peanut', 'sesame', 'soy', 'shrimp']) {
      expect(resolveRestrictionTerm(term).kind).toBe('tag');
    }
  });

  // "lactose intolerant" is the narrower `lactose` tag — the distinction the
  // category ask's own "Lactose-free (certified dairy OK)" row exists for.
  it('does not widen lactose to the whole dairy category', () => {
    expect(resolveRestrictionTerm('lactose')).toEqual({ kind: 'tag', id: 'lactose' });
  });

  // Alias-symmetry audit (2026-08-19): the dairy list was missing the
  // intolerant/intolerance/sensitivity forms gluten_free already had, so
  // "dairy intolerant" resolved to NOTHING (fell through to Claude) while
  // "gluten intolerant" worked. Same-construction phrasings must behave
  // identically across both categories.
  it('dairy and gluten tolerate the SAME phrasing shapes (alias symmetry)', () => {
    for (const shape of ['intolerant', 'intolerance', 'sensitivity']) {
      expect(resolveRestrictionTerm(`dairy ${shape}`)).toEqual({ kind: 'category', id: 'dairy_free' });
      expect(resolveRestrictionTerm(`gluten ${shape}`)).toEqual({ kind: 'category', id: 'gluten_free' });
    }
    // The UK spelling must work as well as the US one.
    expect(resolveRestrictionTerm('coeliac disease')).toEqual({ kind: 'category', id: 'gluten_free' });
  });

  it('returns null for something genuinely unknown', () => {
    expect(resolveRestrictionTerm('celery')).toBeNull();
  });

  // The alias lookup is EXACT while the tag lookup underneath it is fuzzy
  // containment, so a phrasing that isn't a verbatim alias used to sail past
  // the category onto a narrow tag: "all milk products" resolved to the
  // milk_solids TAG, leaving ghee/paneer/whey/lactose reading safe for a
  // declared milk allergy (2026-07-27, no Claude call involved).
  it('widens a non-verbatim phrasing that still names a category', () => {
    for (const term of ['all milk products', 'milk and dairy', 'all dairy']) {
      expect(resolveRestrictionTerm(term)).toEqual({ kind: 'category', id: 'dairy_free' });
    }
  });

  // The widening needs the tag to be INSIDE the category named — a category
  // word sitting next to an unrelated allergen must not drag it in.
  it('does not widen a tag that is outside the category named', () => {
    expect(resolveRestrictionTerm('peanut')).toEqual({ kind: 'tag', id: 'peanut' });
    expect(resolveRestrictionTerm('buttermilk').id).not.toBe('dairy_free');
  });

  it('parseDietAndAllergiesLocally reports categories separately from tags', () => {
    const out = parseDietAndAllergiesLocally('vegetarian, allergic to gluten and peanuts');
    expect(out.diet.label).toBe('Vegetarian');
    expect(out.resolvedCategories).toEqual(['gluten_free']);
    expect(out.resolvedAllergyTags).toEqual(['peanut']);
    expect(out.unresolvedAllergyTerms).toEqual([]);
  });
});
