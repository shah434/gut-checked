// ============================================
// ingredient-tagging.test.js — pure-logic tests for the INGREDIENTS_JSON
// parser + dictionary-first retagger (PRD P1-20, P1-82).
// ============================================
import { describe, it, expect } from 'vitest';
import { parseIngredientsJson, parseProductNameLine, retagAgainstWatchlist, tagsFromAllergensTags } from '../src/ingredient-tagging.js';

describe('parseProductNameLine (item 4 — in-session running scan list)', () => {
  it('extracts the name and strips the line, leaving the rest untouched', () => {
    const raw = [
      '❌ Better skip this — contains gelatin',
      '',
      'PRODUCT_NAME: Haldiram\'s Bhujia',
      'INGREDIENTS_JSON: [{"name":"gelatin","tag":"gelatin","confidence":0.98}]',
    ].join('\n');
    const { productName, stripped } = parseProductNameLine(raw);
    expect(productName).toBe("Haldiram's Bhujia");
    expect(stripped).not.toContain('PRODUCT_NAME');
    // The blank line the PRODUCT_NAME line leaves behind doesn't matter —
    // parseIngredientsJson's own BLOCK_RE eats leading whitespace/newlines
    // before INGREDIENTS_JSON, so nothing extra reaches the user either way.
    const { ingredients } = parseIngredientsJson(stripped);
    expect(ingredients).toEqual([{ name: 'gelatin', tag: 'gelatin', confidence: 0.98 }]);
  });

  it('returns productName=null and the original text when the line is absent', () => {
    const raw = '❌ Better skip this — contains gelatin\n\nINGREDIENTS_JSON: []';
    const { productName, stripped } = parseProductNameLine(raw);
    expect(productName).toBeNull();
    expect(stripped).toBe(raw);
  });

  it('does not consume the INGREDIENTS_JSON block that follows it', () => {
    const raw = 'PRODUCT_NAME: Test Snack\nINGREDIENTS_JSON: [{"name":"sugar","tag":null,"confidence":0.9}]';
    const { stripped } = parseProductNameLine(raw);
    const { ingredients } = parseIngredientsJson(stripped);
    expect(ingredients).toEqual([{ name: 'sugar', tag: null, confidence: 0.9 }]);
  });

  it('returns null for empty/non-string input rather than throwing', () => {
    expect(parseProductNameLine(null)).toEqual({ productName: null, stripped: '' });
    expect(parseProductNameLine('')).toEqual({ productName: null, stripped: '' });
  });
});

describe('parseIngredientsJson', () => {
  it('extracts a valid block and strips it from the prose', () => {
    const raw = [
      '❌ Better skip this — contains gelatin',
      '',
      'INGREDIENTS_JSON: [{"name":"gelatin","tag":"gelatin","confidence":0.98},{"name":"sugar","tag":null,"confidence":0.9}]',
    ].join('\n');
    const { ingredients, stripped } = parseIngredientsJson(raw);
    expect(stripped).toBe('❌ Better skip this — contains gelatin');
    expect(ingredients).toEqual([
      { name: 'gelatin', tag: 'gelatin', confidence: 0.98 },
      { name: 'sugar', tag: null, confidence: 0.9 },
    ]);
  });

  it('returns ingredients=null and the original prose when there is no block', () => {
    const raw = '✅ Safe for you — nothing flagged';
    const { ingredients, stripped } = parseIngredientsJson(raw);
    expect(ingredients).toBeNull();
    expect(stripped).toBe(raw);
  });

  it('malformed JSON → prose-only fallback, block still stripped (P1-20 acceptance)', () => {
    const raw = 'Prose verdict here.\n\nINGREDIENTS_JSON: [{"name":"gelatin", oops not json ]';
    const { ingredients, stripped } = parseIngredientsJson(raw);
    expect(ingredients).toBeNull();
    // The half-written block must NOT reach the user.
    expect(stripped).toBe('Prose verdict here.');
    expect(stripped).not.toContain('INGREDIENTS_JSON');
  });

  it('non-array JSON → null, block stripped', () => {
    const raw = 'Prose.\n\nINGREDIENTS_JSON: {"name":"gelatin"}';
    const { ingredients, stripped } = parseIngredientsJson(raw);
    expect(ingredients).toBeNull();
    expect(stripped).toBe('Prose.');
  });

  it('drops entries with no usable name but keeps the rest', () => {
    const raw = 'P\n\nINGREDIENTS_JSON: [{"name":"gelatin","tag":"gelatin"},{"tag":"sugar"},{"name":"   "}]';
    const { ingredients } = parseIngredientsJson(raw);
    expect(ingredients).toEqual([{ name: 'gelatin', tag: 'gelatin', confidence: null }]);
  });

  it('tolerates missing tag/confidence and coerces bad types to null', () => {
    const raw = 'P\n\nINGREDIENTS_JSON: [{"name":"maida","tag":123,"confidence":"high"}]';
    const { ingredients } = parseIngredientsJson(raw);
    expect(ingredients).toEqual([{ name: 'maida', tag: null, confidence: null }]);
  });

  it('handles null / non-string input without throwing', () => {
    expect(parseIngredientsJson(null)).toEqual({ ingredients: null, stripped: '' });
    expect(parseIngredientsJson(undefined)).toEqual({ ingredients: null, stripped: '' });
  });

  it('is case-insensitive on the marker', () => {
    const raw = 'P\n\ningredients_json: [{"name":"honey","tag":"honey"}]';
    const { ingredients, stripped } = parseIngredientsJson(raw);
    expect(stripped).toBe('P');
    expect(ingredients).toEqual([{ name: 'honey', tag: 'honey', confidence: null }]);
  });
});

describe('retagAgainstWatchlist — dictionary-first (P1-20, P1-82)', () => {
  it('null in → null out', () => {
    expect(retagAgainstWatchlist(null)).toBeNull();
  });

  it('an alias in the dictionary resolves to its tag with source=dictionary', () => {
    const out = retagAgainstWatchlist([{ name: 'gelatine', tag: null, confidence: 0.5 }]);
    expect(out).toEqual([
      { name: 'gelatine', tag: 'gelatin', confidence: 1, source: 'dictionary', conflict: false },
    ]);
  });

  it('the dictionary overrides a DIFFERENT model tag and flags the conflict', () => {
    const out = retagAgainstWatchlist([{ name: 'maida', tag: 'soy', confidence: 0.9 }]);
    expect(out[0].tag).toBe('wheat');
    expect(out[0].source).toBe('dictionary');
    expect(out[0].conflict).toBe(true);
  });

  it('a dictionary miss trusts a REAL model tag with source=model', () => {
    const out = retagAgainstWatchlist([{ name: 'some novel additive', tag: 'carmine', confidence: 0.7 }]);
    expect(out).toEqual([
      { name: 'some novel additive', tag: 'carmine', confidence: 0.7, source: 'model', conflict: false },
    ]);
  });

  it('a dictionary miss with an UNKNOWN model tag discards the tag (never invented)', () => {
    const out = retagAgainstWatchlist([{ name: 'mystery goo', tag: 'not_a_real_tag', confidence: 0.7 }]);
    expect(out).toEqual([
      { name: 'mystery goo', tag: null, confidence: 0.7, source: null, conflict: false },
    ]);
  });

  it('a dictionary miss with no model tag stays untagged', () => {
    const out = retagAgainstWatchlist([{ name: 'water', tag: null, confidence: 1 }]);
    expect(out).toEqual([
      { name: 'water', tag: null, confidence: 1, source: null, conflict: false },
    ]);
  });

  // position/bucket wiring (2026-08-16 follow-up) — this function only ever
  // decides TAGS; it must never invent position, but must never drop it
  // either when the caller already computed it from a real local split
  // (ingredient-split.js's withPosition). panel-facts.js's position-aware
  // facts (refined starch, seed oil) read these two fields directly off
  // what retagAgainstWatchlist returns.
  it('carries position/bucket through on a dictionary hit', () => {
    const out = retagAgainstWatchlist([{ name: 'gelatine', tag: null, confidence: null, position: 3, bucket: 'PRIMARY' }]);
    expect(out[0].position).toBe(3);
    expect(out[0].bucket).toBe('PRIMARY');
  });

  it('carries position/bucket through on a model-tag hit', () => {
    const out = retagAgainstWatchlist([{ name: 'some novel additive', tag: 'carmine', confidence: 0.7, position: 5, bucket: 'MINOR' }]);
    expect(out[0].position).toBe(5);
    expect(out[0].bucket).toBe('MINOR');
  });

  it('carries position/bucket through on an untagged item', () => {
    const out = retagAgainstWatchlist([{ name: 'water', tag: null, confidence: 1, position: 1, bucket: 'PRIMARY' }]);
    expect(out[0].position).toBe(1);
    expect(out[0].bucket).toBe('PRIMARY');
  });

  it('never invents position/bucket when the input never had it (Claude-JSON/vision path)', () => {
    const out = retagAgainstWatchlist([{ name: 'gelatine', tag: null, confidence: 0.5 }]);
    expect('position' in out[0]).toBe(false);
    expect('bucket' in out[0]).toBe(false);
  });

  // Live bug, 2026-08-20: a compound ingredient's raw name (brand + bracket)
  // is one long string, and findTagByAlias on the WHOLE string stops at the
  // first TAG_LIST entry it finds anywhere in it — a real product's own
  // OpenFoodFacts record has "Goodles Macaroni (wheat flour, chickpea
  // protein, wheat protein, nutrients extracted from broccoli, spinach,
  // kale, pumpkin, sweet potato, ...)" mistag as "other_root_veg" (matched
  // on "sweet potato") instead of "wheat", silently missing a real
  // gluten-free violation. Checking each subIngredient (ingredient-split.js's
  // own breakdown, already computed, previously unused for tagging) finds
  // wheat cleanly.
  it('a compound ingredient checks its subIngredients, not just the whole raw string', () => {
    const out = retagAgainstWatchlist([{
      name: 'Goodles Macaroni (wheat flour, chickpea protein, wheat protein, nutrients extracted from broccoli, sweet potato)',
      tag: null,
      confidence: 1,
      subIngredients: [
        { name: 'wheat flour' }, { name: 'chickpea protein' }, { name: 'wheat protein' },
        { name: 'nutrients extracted from broccoli' }, { name: 'sweet potato' },
      ],
    }]);
    expect(out[0].tag).toBe('wheat');
  });

  // When several subIngredients each match a DIFFERENT tag, the higher-
  // severity one wins (allergy beats religious/lifestyle/footnote) rather
  // than whichever happened to be checked first — "wheat" (allergy tier)
  // over "other_root_veg" (religious tier, real for Jain users, but less
  // severe than a declared allergen).
  it('picks the higher-severity tag when subIngredients match different tiers', () => {
    const out = retagAgainstWatchlist([{
      name: 'a blend (sweet potato, wheat flour)',
      tag: null,
      confidence: 1,
      subIngredients: [{ name: 'sweet potato' }, { name: 'wheat flour' }],
    }]);
    expect(out[0].tag).toBe('wheat');
  });

  // B24 (2026-09-17) — the winner is kept AND the losers are kept. Before this,
  // pickBestTag returned one tag per item and every other concern inside the
  // brackets was discarded. Live: a Jain user sent
  // "Vegetable Extracts (spinach, beet, shiitake mushroom)" and got
  // ✅ Fits your rules, because spinach won (leafy_veg, opt-in and OFF by
  // default for Jain) and mushroom — which IS on — was never looked at. 2/2.
  // Reintroduce the bug (return only the primary entry) and this fails.
  it('keeps EVERY concerning sub-ingredient, not only the winning tag', () => {
    const out = retagAgainstWatchlist([{
      name: 'Vegetable Extracts (spinach, beet, shiitake mushroom)',
      tag: null,
      confidence: 1,
      subIngredients: [{ name: 'spinach' }, { name: 'beet' }, { name: 'shiitake mushroom' }],
    }]);
    const tags = out.map((o) => o.tag);
    expect(tags).toContain('mushroom');
    expect(new Set(tags).size).toBe(tags.length); // no duplicate tags
    expect(out.length).toBeGreaterThan(1);
  });

  // The item's own entry must be untouched, so nothing reading the primary
  // sees a change — the extras ride behind it.
  it('leaves the primary entry exactly as it was and marks the extras derived', () => {
    const out = retagAgainstWatchlist([{
      name: 'a blend (sweet potato, wheat flour)',
      tag: null,
      confidence: 1,
      subIngredients: [{ name: 'sweet potato' }, { name: 'wheat flour' }],
    }]);
    expect(out[0].name).toBe('a blend (sweet potato, wheat flour)');
    expect(out[0].tag).toBe('wheat');          // unchanged: highest severity still wins
    expect(out[0].derived).toBeUndefined();    // the printed line is not derived
    expect(out.slice(1).every((e) => e.derived === true)).toBe(true);
    expect(out.map((e) => e.tag)).toContain('other_root_veg'); // the loser survives now
  });

  // Several sub-ingredients sharing one tag must not each add an entry.
  it('adds one entry per distinct tag, not one per sub-ingredient', () => {
    const out = retagAgainstWatchlist([{
      name: 'greens (spinach, kale)',
      tag: null,
      confidence: 1,
      subIngredients: [{ name: 'spinach' }, { name: 'kale' }],
    }]);
    expect(out.length).toBe(1); // both are leafy_veg — the winner covers them
  });

  it('no subIngredients (a plain, non-compound item) behaves exactly as before', () => {
    const out = retagAgainstWatchlist([{ name: 'maida', tag: null, confidence: 1 }]);
    expect(out[0].tag).toBe('wheat');
  });

  // Combined shared-equipment disclosures (2026-08-17) — live miss: a label
  // reading "MANUFACTURED ON EQUIPMENT THAT PROCESSES PEANUT, DAIRY, SOY,
  // SESAME, TREE NUTS, WHEAT AND EGG" arrived as ONE ingredient entry and,
  // before this, fell through to containment matching and mistagged itself
  // as a literal 'egg' ingredient (whichever allergen word sat earliest in
  // TAG_LIST), rendering "Has [the whole sentence] (animal-derived)". See
  // splitCombinedAdvisory's own comment (watchlist.js) for the full story.
  it('expands a combined shared-equipment disclosure into one dictionary-tagged entry per allergen', () => {
    const out = retagAgainstWatchlist([{
      name: 'MANUFACTURED ON EQUIPMENT THAT PROCESSES PEANUT, DAIRY, SOY, SESAME, TREE NUTS, WHEAT AND EGG. MAY CONTAIN NUT SHELL FRAGMENTS.',
      tag: null, confidence: 0.9,
    }]);
    const tags = out.map((o) => o.tag).sort();
    expect(tags).toEqual([
      'cross_contamination:dairy', 'cross_contamination:egg', 'cross_contamination:peanut',
      'cross_contamination:sesame', 'cross_contamination:soy', 'cross_contamination:tree_nut',
      'cross_contamination:wheat',
    ].sort());
    // None of these must ever be a bare 'egg'/'wheat'/etc — that IS the bug
    // (the sentence isn't an egg ingredient, it's a caution about six of them).
    expect(out.every((o) => o.tag.startsWith('cross_contamination:'))).toBe(true);
    expect(out.every((o) => o.source === 'dictionary')).toBe(true);
  });

  it('leaves a SINGLE-allergen disclosure to the existing path untouched', () => {
    const out = retagAgainstWatchlist([{ name: 'may contain peanuts', tag: null, confidence: 0.9 }]);
    expect(out).toEqual([
      { name: 'may contain peanuts', tag: 'cross_contamination:peanut', confidence: 1, source: 'dictionary', conflict: false },
    ]);
  });

  it('leaves an ordinary ingredient list untouched, even alongside other items', () => {
    const out = retagAgainstWatchlist([
      { name: 'Palm Kernel Oil', tag: null, confidence: 0.9 },
      { name: 'Sugar', tag: null, confidence: 0.9 },
    ]);
    expect(out).toHaveLength(2);
    expect(out.map((o) => o.name)).toEqual(['Palm Kernel Oil', 'Sugar']);
  });
});

// ── tagsFromAllergensTags — OFF's pre-structured allergen declaration ──────
// INGREDIENT_ENGINE_SPEC.md build step 8a follow-up.
describe('tagsFromAllergensTags', () => {
  it('maps every OFF slug this file claims to cover, `en:` prefix stripped', () => {
    const out = tagsFromAllergensTags([
      'en:milk', 'en:eggs', 'en:fish', 'en:crustaceans', 'en:molluscs',
      'en:tree-nuts', 'en:nuts', 'en:peanuts', 'en:soybeans', 'en:sesame-seeds',
      'en:sulphur-dioxide-and-sulphites',
    ]);
    expect(out.map((t) => t.tag).sort()).toEqual(
      ['egg', 'fish_derivatives', 'milk_solids', 'peanut', 'sesame', 'shellfish', 'soy', 'sulfites', 'tree_nut'].sort()
    );
  });

  it('crustaceans and molluscs both resolve to the same shellfish tag, deduped to one entry', () => {
    const out = tagsFromAllergensTags(['en:crustaceans', 'en:molluscs']);
    expect(out).toEqual([{ name: 'Crustaceans', tag: 'shellfish', confidence: 1, source: 'dictionary' }]);
  });

  it('nuts and tree-nuts both resolve to tree_nut, deduped', () => {
    const out = tagsFromAllergensTags(['en:tree-nuts', 'en:nuts']);
    expect(out).toHaveLength(1);
    expect(out[0].tag).toBe('tree_nut');
  });

  // gluten/gelatin/pork mapped 2026-08-20 — live bug: OFF declared
  // `en:gluten` for a real barcode scan and this table silently dropped it,
  // so the gluten-free cross-check never fired even though OFF told us
  // directly. celery/mustard/lupin genuinely have no watchlist tag to map
  // to yet (not just an unmapped OFF slug — no tag exists anywhere in the
  // dictionary), so those stay silently ignored rather than invented.
  it('gluten maps to wheat, gelatin and pork map to their own tags', () => {
    const out = tagsFromAllergensTags(['en:gluten', 'en:gelatin', 'en:pork']);
    expect(out.map((t) => t.tag).sort()).toEqual(['gelatin', 'pork', 'wheat'].sort());
  });

  it('celery, mustard and lupin are still silently ignored — no watchlist tag to map to, never invented', () => {
    const out = tagsFromAllergensTags(['en:celery', 'en:mustard', 'en:lupin']);
    expect(out).toEqual([]);
  });

  it('a real declaration alongside a still-unmapped one returns both the mapped ones', () => {
    const out = tagsFromAllergensTags(['en:milk', 'en:gluten', 'en:celery']);
    expect(out.map((t) => t.tag).sort()).toEqual(['milk_solids', 'wheat'].sort());
  });

  it('null/empty/malformed input never throws', () => {
    expect(tagsFromAllergensTags(null)).toEqual([]);
    expect(tagsFromAllergensTags(undefined)).toEqual([]);
    expect(tagsFromAllergensTags([])).toEqual([]);
    expect(() => tagsFromAllergensTags(['', null, 42])).not.toThrow();
  });

  it('every mapped tag id is a real, current watchlist tag — catches a stale id if TAG_LIST ever renames one', async () => {
    const { TAGS } = await import('../src/watchlist.js');
    const out = tagsFromAllergensTags([
      'en:milk', 'en:eggs', 'en:fish', 'en:crustaceans', 'en:tree-nuts',
      'en:peanuts', 'en:soybeans', 'en:sesame-seeds', 'en:sulphur-dioxide-and-sulphites',
    ]);
    for (const t of out) expect(TAGS[t.tag]).toBeDefined();
  });
});
