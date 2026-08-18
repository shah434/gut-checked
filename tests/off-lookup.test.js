// ============================================
// off-lookup.test.js — pure-logic tests for the OpenFoodFacts barcode
// fast-path (F2, PRD P1-29f). lookupByUpc is a thin network+KV wrapper
// (same convention as search.js's searchProductIngredients and
// verdict-cache.js's get/set) — exercised live, not unit tested here.
// ============================================
import { describe, it, expect, afterEach } from 'vitest';
import {
  validateUpcChecksum, productNamesRoughlyMatch,
  productNamesExactlyMatch, lookupIngredientsByName, buildSearchQueries,
  englishIngredientsText, isLiquidOff, displayProductName,
  findBrandOnlyCandidates, findVariantCandidates,
} from '../src/off-lookup.js';

describe('validateUpcChecksum', () => {
  it('accepts a known-real EAN-13', () => {
    expect(validateUpcChecksum('4006381333931')).toBe(true);
  });

  it('accepts a known-real UPC-A', () => {
    expect(validateUpcChecksum('036000291452')).toBe(true);
  });

  it('rejects a single flipped data digit (the misread case this exists to catch)', () => {
    expect(validateUpcChecksum('4006381333921')).toBe(false);
  });

  it('rejects a flipped check digit', () => {
    expect(validateUpcChecksum('4006381333930')).toBe(false);
  });

  it('rejects wrong-length strings', () => {
    expect(validateUpcChecksum('40063813339')).toBe(false); // 11 digits
    expect(validateUpcChecksum('40063813339312')).toBe(false); // 14 digits
  });

  // EAN-8 (2026-08-10). Short retail codes only started reaching this function
  // when the wasm decoder landed; before that a vision transcription
  // effectively never produced one, so 8 digits was rejected on length alone.
  describe('EAN-8', () => {
    it('accepts a real EAN-8 read off a real jar', () => {
      // Trader Joe's peanut butter, decoded on staging and confirmed present
      // in OpenFoodFacts — this exact code was being discarded before.
      expect(validateUpcChecksum('00014892')).toBe(true);
    });

    it('accepts the textbook EAN-8', () => {
      expect(validateUpcChecksum('96385074')).toBe(true);
    });

    it('still rejects an 8-digit code with a bad check digit', () => {
      expect(validateUpcChecksum('00014891')).toBe(false);
      expect(validateUpcChecksum('96385075')).toBe(false);
    });

    // The lengths a misread actually produced on real packaging tonight —
    // widening to 8 must not accidentally admit these.
    it('rejects the near-miss lengths a bad read produces', () => {
      expect(validateUpcChecksum('0841149019')).toBe(false); // 10, truncated
      expect(validateUpcChecksum('00510001211414')).toBe(false); // 14, padded
      // 12 digits, so it clears the LENGTH gate — and the check digit still
      // catches it. This is the layer that has to hold when a misread happens
      // to land on a plausible length.
      expect(validateUpcChecksum('005100012114')).toBe(false);
      expect(validateUpcChecksum('0001489')).toBe(false); // 7
      expect(validateUpcChecksum('000148921')).toBe(false); // 9
    });
  });

  it('rejects non-numeric input', () => {
    expect(validateUpcChecksum('400638133393x')).toBe(false);
    expect(validateUpcChecksum('')).toBe(false);
  });

  it('rejects non-string input without throwing', () => {
    expect(validateUpcChecksum(null)).toBe(false);
    expect(validateUpcChecksum(undefined)).toBe(false);
    expect(validateUpcChecksum(4006381333931)).toBe(false);
  });
});

// Every case below is a REAL OpenFoodFacts record fetched while debugging a
// live staging scan on 2026-08-10 — not invented shapes.
describe('displayProductName — what to call a product on a barcode-only scan', () => {
  it('uses the brand when product_name is a legal description (the bug that prompted this)', () => {
    // 0884912129512. The box says COCOA PEBBLES; OFF's product_name is the
    // FDA statement of identity.
    expect(displayProductName({
      productName: 'Sweetened Naturally & Artificially Flavored Rice Cereal with Real Cocoa',
      brands: 'Cocoa Pebbles',
    })).toBe('Cocoa Pebbles');
  });

  it('prefixes the brand onto a short descriptive name', () => {
    // 0084114901941 — "Air Fried Sea salt and vinegar" alone names no product.
    expect(displayProductName({
      productName: 'Air Fried Sea salt and vinegar',
      brands: 'Kettle',
    })).toBe('Kettle Air Fried Sea salt and vinegar');
  });

  it('does not double a brand the product name already contains', () => {
    // 7622201428501 — both fields are "Oreo".
    expect(displayProductName({ productName: 'Oreo', brands: 'Oreo' })).toBe('Oreo');
    expect(displayProductName({ productName: 'Kettle Sea Salt Chips', brands: 'Kettle' }))
      .toBe('Kettle Sea Salt Chips');
  });

  it('takes only the first of OFF\'s comma-separated brands', () => {
    expect(displayProductName({ productName: 'Corn Flakes', brands: 'Kellogg\'s, Kelloggs' }))
      .toBe('Kellogg\'s Corn Flakes');
  });

  it('degrades to whichever field exists', () => {
    expect(displayProductName({ productName: 'Parle-G', brands: null })).toBe('Parle-G');
    expect(displayProductName({ productName: '', brands: 'Amul' })).toBe('Amul');
  });

  it('returns null when there is nothing to show, rather than an empty header', () => {
    expect(displayProductName({ productName: '', brands: '' })).toBeNull();
    expect(displayProductName({})).toBeNull();
    expect(displayProductName(null)).toBeNull();
  });

  // 2026-08-14: this string became a verdict HEADER on label photos too (the
  // branch-A barcode cross-check in rebuild-food.js), not just barcode-only
  // scans, so contributor casing now shows up front and centre.
  describe('casing — this is a header, not a database field', () => {
    it('title-cases an all-lowercase record', () => {
      // 0850017346000, the real record. Was rendering "culture pop soda".
      expect(displayProductName({ productName: 'culture pop soda', brands: 'culture pop' }))
        .toBe('Culture Pop Soda');
    });

    it('still softens an ALL-CAPS record', () => {
      expect(displayProductName({ productName: 'CORN TORTILLA CHIPS', brands: 'CALIDAD' }))
        .toBe('Calidad Corn Tortilla Chips');
    });

    it("leaves a brand's own mixed-case styling alone", () => {
      expect(displayProductName({ productName: 'iD Fresh Idli Batter', brands: 'iD Fresh' }))
        .toBe('iD Fresh Idli Batter');
    });

    it('does not mangle words carrying digits or ampersands', () => {
      expect(displayProductName({ productName: 'cookies & cream 100g bar', brands: '88 acres' }))
        .toBe('88 Acres Cookies & Cream 100g Bar');
    });
  });

  // USDA hands back FDA label text — same name/brand split as OFF, but the
  // field is `brand` (singular) and the text is ALL CAPS.
  describe('USDA records', () => {
    it('uses USDA\'s brand and softens the shouting', () => {
      // 0077948009068, the bag scanned on staging: description is the FDA
      // statement of identity, brandName is what is printed on the front.
      expect(displayProductName({
        productName: 'CORN TORTILLA CHIPS, CORN',
        brand: 'CALIDAD',
      })).toBe('Calidad Corn Tortilla Chips, Corn');
    });

    // Deliberately NOT shortened to "Skittles" even though it is long: the
    // name already carries the brand, so the length rule (which exists to
    // replace a name that identifies nothing) must not fire and strip the
    // variant. Dropping "Original Bite Size Candies" would throw away exactly
    // the words productNamesExactlyMatch exists to protect — different
    // Skittles varieties are different recipes.
    it('keeps a long description that already names the brand, variant intact', () => {
      expect(displayProductName({
        productName: 'SKITTLES, ORIGINAL BITE SIZE CANDIES, ORIGINAL',
        brand: 'SKITTLES',
      })).toBe('Skittles, Original Bite Size Candies, Original');
    });

    it('leaves a name that already contains the brand alone', () => {
      expect(displayProductName({
        productName: 'ORGANIC CREAMY PEANUT BUTTER',
        brand: 'TRADER JOE\'S',
      })).toBe('Trader Joe\'s Organic Creamy Peanut Butter');
    });

    it('does not re-case a name that is already mixed case', () => {
      // The OFF path must not be disturbed by a rule written for USDA.
      expect(displayProductName({
        productName: 'Air Fried Sea salt and vinegar',
        brands: 'Kettle',
      })).toBe('Kettle Air Fried Sea salt and vinegar');
    });

    it('leaves brand tokens with digits or ampersands as written', () => {
      expect(displayProductName({ productName: 'MILK CHOCOLATE', brand: 'M&M\'S' }))
        .toBe('M&M\'S Milk Chocolate');
      expect(displayProductName({ productName: 'LEMON LIME SODA', brand: '7UP' }))
        .toBe('7UP Lemon Lime Soda');
    });
  });
});

describe('productNamesRoughlyMatch', () => {
  it('matches the same product phrased differently', () => {
    expect(productNamesRoughlyMatch('Parle-G Gold', 'Parle-G Gold Biscuits')).toBe(true);
  });

  // The two live 2026-08-10 barcode scans that made rebuild-food.js check OFF's
  // BRAND field as well as its product_name. Both directions matter: the first
  // is the false rejection that change fixes, the second is the true rejection
  // it must not break — a decoder that locked onto a different product's
  // barcode in the same frame.
  it('matches a package front against OFF\'s brand field (Kettle — was a false reject)', () => {
    expect(productNamesRoughlyMatch('Air Fried Sea salt and vinegar', 'Kettle Brand')).toBe(false);
    expect(productNamesRoughlyMatch('Kettle', 'Kettle Brand')).toBe(true);
  });

  it('still refuses a genuinely different product (Amul photo, Oreo barcode)', () => {
    expect(productNamesRoughlyMatch('Oreo', 'Amul Butter')).toBe(false);
  });

  it('matches regardless of case and punctuation', () => {
    expect(productNamesRoughlyMatch('PARLE-G GOLD', 'parle g gold, original')).toBe(true);
  });

  it('does not match genuinely different products', () => {
    expect(productNamesRoughlyMatch('Britannia Good Day Cashew', 'Parle-G Gold')).toBe(false);
  });

  it('ignores short/common words when the only overlap', () => {
    // "the" and "of" are both <=2... actually test a realistic short-word-only case
    expect(productNamesRoughlyMatch('A to Z', 'B or C')).toBe(false);
  });

  it('returns false for empty or missing input rather than throwing', () => {
    expect(productNamesRoughlyMatch('', 'Parle-G Gold')).toBe(false);
    expect(productNamesRoughlyMatch('Parle-G Gold', '')).toBe(false);
    expect(productNamesRoughlyMatch(null, undefined)).toBe(false);
  });

  // Documents WHY the strict matcher below exists. These are not bugs in this
  // function — it is only ever used to gate an upgrade-only corroboration on
  // the barcode path, where a checksum-valid UPC already established identity.
  // They are the exact reason it must NOT be reused to source ingredients.
  it('is too loose to source ingredients — matches on one generic word', () => {
    expect(productNamesRoughlyMatch('88 Acres Cookies & Cream Seed Bar', 'Nature Valley Oat Bar')).toBe(true);
    expect(productNamesRoughlyMatch('Oreo Cookies', "Trader Joe's Cookies")).toBe(true);
  });
});

describe('productNamesExactlyMatch (gates ingredient sourcing)', () => {
  it('matches the real 88 Acres case that motivated this path', () => {
    expect(productNamesExactlyMatch(
      '88 Acres Cookies & Cream Real Food Seed & Oat Bar',
      'Cookies and cream seed + oat bar',
      '88 Acres',
    )).toBe(true);
  });

  it('rejects the generic-word false positives the loose matcher accepts', () => {
    expect(productNamesExactlyMatch(
      '88 Acres Cookies & Cream Seed Bar', 'Nature Valley Oat Bar', 'Nature Valley',
    )).toBe(false);
    expect(productNamesExactlyMatch(
      'Oreo Cookies', "Trader Joe's Cookies", "Trader Joe's",
    )).toBe(false);
  });

  it('rejects a brand match with no distinctive product-name overlap', () => {
    // Same brand, different product — brand alone must never be enough.
    expect(productNamesExactlyMatch(
      '88 Acres Dark Chocolate Sea Salt Bar', 'Original seed bar', '88 Acres',
    )).toBe(false);
  });

  it('fails closed when OFF has no brand recorded', () => {
    expect(productNamesExactlyMatch(
      '88 Acres Cookies & Cream Bar', 'Cookies and cream seed + oat bar', '',
    )).toBe(false);
    expect(productNamesExactlyMatch(
      '88 Acres Cookies & Cream Bar', 'Cookies and cream seed + oat bar', null,
    )).toBe(false);
  });

  it('handles a comma-separated brands list', () => {
    expect(productNamesExactlyMatch(
      'Parle-G Gold Biscuits', 'Parle G Gold', 'Parle, Parle-G',
    )).toBe(true);
  });

  // OFF's legacy endpoint returns brands as a comma-separated string; their
  // newer search service returns an array (probe, 2026-07-26). Without array
  // handling this throws inside the caller's try/catch and degrades to a
  // silent "not found".
  it('accepts brands as an array, not just a string', () => {
    expect(productNamesExactlyMatch(
      '88 Acres Cookies & Cream Seed + Oat Bar',
      'Cookies and cream seed + oat bar',
      ['88 Acres'],
    )).toBe(true);
  });

  it('does not throw on unexpected brand types', () => {
    expect(() => productNamesExactlyMatch('x y z', 'x y z', 42)).not.toThrow();
    expect(() => productNamesExactlyMatch('x y z', 'x y z', {})).not.toThrow();
  });

  it('returns false for empty or missing input rather than throwing', () => {
    expect(productNamesExactlyMatch('', 'x', 'y')).toBe(false);
    expect(productNamesExactlyMatch(null, undefined, undefined)).toBe(false);
  });
});

describe('lookupIngredientsByName', () => {
  const kv = () => ({ get: async () => null, put: async () => {} });
  const withFetch = (payload, ok = true) => {
    globalThis.fetch = async () => ({ ok, json: async () => payload });
  };
  afterEach(() => { delete globalThis.fetch; });

  it('returns the ingredients when a candidate clears the strict gate', async () => {
    withFetch({ products: [{
      product_name: 'Cookies and cream seed + oat bar',
      brands: '88 Acres',
      code: '0810035110793',
      ingredients_text: 'Oats, pumpkin seeds, sunflower seeds.',
    }] });
    const r = await lookupIngredientsByName('88 Acres Cookies & Cream Seed + Oat Bar', { KV: kv() });
    expect(r.ingredientsText).toBe('Oats, pumpkin seeds, sunflower seeds.');
    expect(r.code).toBe('0810035110793');
  });

  it('returns null rather than a different product when only the loose match would pass', async () => {
    withFetch({ products: [{
      product_name: 'Nature Valley Oat Bar',
      brands: 'Nature Valley',
      code: '0000000000000',
      ingredients_text: 'Oats, honey, peanuts.',
    }] });
    const r = await lookupIngredientsByName('88 Acres Cookies & Cream Seed Bar', { KV: kv() });
    expect(r).toBe(null);
  });

  // 2026-08-16 follow-up: findBrandOnlyCandidates hands back OFF's own
  // product_name strings for a user to pick from (e.g. "OREO ORIGINAL"),
  // but a name like that can itself have zero significant tokens beyond
  // the brand ("original" is generic noise), so re-querying it here would
  // otherwise hit the exact same rejection that made it ambiguous in the
  // first place — confirmed live against the real API before this fix
  // shipped. An exact, case-insensitive match against the candidate's own
  // name is accepted regardless, since it can never introduce a
  // wrong-product risk the way a token-overlap heuristic could.
  it('accepts an exact (case-insensitive) match against the candidate name even when it has no significant token beyond the brand', async () => {
    withFetch({ products: [{
      product_name: 'OREO ORIGINAL', brands: 'Oreo', code: '1',
      ingredients_text: 'Wheat flour, sugar, palm oil.',
    }] });
    const r = await lookupIngredientsByName('oreo original', { KV: kv() });
    expect(r.productName).toBe('OREO ORIGINAL');
  });

  it('does NOT accept an exact match against the WRONG candidate — still requires the literal string to match', async () => {
    withFetch({ products: [{
      product_name: 'Oreo Chocolate', brands: 'Oreo', code: '1',
      ingredients_text: 'Wheat flour, sugar, cocoa.',
    }] });
    const r = await lookupIngredientsByName('oreo original', { KV: kv() });
    expect(r).toBe(null);
  });

  it('skips candidates with no ingredients_text and takes a later valid one', async () => {
    withFetch({ products: [
      { product_name: 'Cookies and cream seed + oat bar', brands: '88 Acres', code: '1', ingredients_text: '' },
      { product_name: 'Cookies and cream seed + oat bar', brands: '88 Acres', code: '2', ingredients_text: 'Oats, cocoa.' },
    ] });
    const r = await lookupIngredientsByName('88 Acres Cookies & Cream Seed + Oat Bar', { KV: kv() });
    expect(r.code).toBe('2');
  });

  it('returns null on an HTTP error without throwing', async () => {
    withFetch({}, false);
    expect(await lookupIngredientsByName('anything', { KV: kv() })).toBe(null);
  });

  it('returns null on a network throw without propagating', async () => {
    globalThis.fetch = async () => { throw new Error('network down'); };
    expect(await lookupIngredientsByName('anything', { KV: kv() })).toBe(null);
  });

  it('returns null for a missing product name without calling the network', async () => {
    let called = false;
    globalThis.fetch = async () => { called = true; return { ok: true, json: async () => ({}) }; };
    expect(await lookupIngredientsByName('', { KV: kv() })).toBe(null);
    expect(called).toBe(false);
  });
});

// findBrandOnlyCandidates (2026-08-16) — a bare brand name ("Oreo") always
// fails lookupIngredientsByName's strict matcher (no significant token
// beyond the brand). This finds the real distinct products under that brand
// so the caller can ask which one, instead of falling back to Claude's
// unverified training-data memory.
describe('findBrandOnlyCandidates', () => {
  const kv = () => ({ get: async () => null, put: async () => {} });
  const withFetch = (payload, ok = true) => {
    globalThis.fetch = async () => ({ ok, json: async () => payload });
  };
  afterEach(() => { delete globalThis.fetch; });

  it('returns the distinct real products sharing the brand, deduped', async () => {
    withFetch({ products: [
      { product_name: 'OREO ORIGINAL', brands: 'Oreo', ingredients_text: 'Wheat flour, sugar.' },
      { product_name: 'OREO ORIGINAL', brands: 'Oreo', ingredients_text: 'Wheat flour, sugar.' }, // dup
      { product_name: 'Oreo Chocolate', brands: 'Oreo', ingredients_text: 'Wheat flour, cocoa.' },
      { product_name: 'Oreo Double Creme', brands: 'Oreo, Mondelez', ingredients_text: 'Wheat flour, sugar, cream.' },
    ] });
    const r = await findBrandOnlyCandidates('Oreo', { KV: kv() });
    expect(r).toEqual(['OREO ORIGINAL', 'Oreo Chocolate', 'Oreo Double Creme']);
  });

  it('a query that already has a distinguishing word is not treated as brand-only — returns null', async () => {
    // "Chocolate" is a real significant token beyond the brand (unlike
    // "Original", which off-lookup.js's own GENERIC_NAME_TOKENS treats as
    // marketing noise, not a real distinguisher — confirmed live: "Oreo
    // Original" misses lookupIngredientsByName's strict matcher too, for
    // the exact same reason). This case should have been resolved by
    // lookupIngredientsByName's own strict matcher already — this function
    // correctly declines to offer a picker for a query that isn't
    // genuinely bare-brand.
    withFetch({ products: [
      { product_name: 'OREO ORIGINAL', brands: 'Oreo', ingredients_text: 'Wheat flour, sugar.' },
      { product_name: 'Oreo Chocolate', brands: 'Oreo', ingredients_text: 'Wheat flour, cocoa.' },
    ] });
    const r = await findBrandOnlyCandidates('Oreo Chocolate', { KV: kv() });
    expect(r).toBe(null);
  });

  it('fewer than 2 distinct candidates is not a real disambiguation — returns null', async () => {
    withFetch({ products: [
      { product_name: 'OREO ORIGINAL', brands: 'Oreo', ingredients_text: 'Wheat flour, sugar.' },
    ] });
    const r = await findBrandOnlyCandidates('Oreo', { KV: kv() });
    expect(r).toBe(null);
  });

  it('candidates with no ingredients_text are skipped — never offered as a pick with nothing to look up', async () => {
    withFetch({ products: [
      { product_name: 'OREO ORIGINAL', brands: 'Oreo', ingredients_text: '' },
      { product_name: 'Oreo Chocolate', brands: 'Oreo', ingredients_text: 'Wheat flour, cocoa.' },
    ] });
    const r = await findBrandOnlyCandidates('Oreo', { KV: kv() });
    expect(r).toBe(null); // only 1 usable candidate left
  });

  it('a candidate under an unrelated brand is never offered, even if the name loosely overlaps', async () => {
    withFetch({ products: [
      { product_name: 'OREO ORIGINAL', brands: 'Oreo', ingredients_text: 'Wheat flour, sugar.' },
      { product_name: 'Oreo Cookie Dough Ice Cream', brands: 'Ben & Jerrys', ingredients_text: 'Milk, cream, oreo cookies.' },
    ] });
    const r = await findBrandOnlyCandidates('Oreo', { KV: kv() });
    expect(r).toBe(null); // only 1 real Oreo-brand candidate — not a real disambiguation
  });

  it('caps at 4 candidates', async () => {
    withFetch({ products: Array.from({ length: 8 }, (_, i) => ({
      product_name: `Oreo Variant ${i}`, brands: 'Oreo', ingredients_text: 'Wheat flour, sugar.',
    })) });
    const r = await findBrandOnlyCandidates('Oreo', { KV: kv() });
    expect(r.length).toBe(4);
  });

  it('returns null on an HTTP error without throwing', async () => {
    withFetch({}, false);
    expect(await findBrandOnlyCandidates('Oreo', { KV: kv() })).toBe(null);
  });

  it('returns null on a network throw without propagating', async () => {
    globalThis.fetch = async () => { throw new Error('network down'); };
    expect(await findBrandOnlyCandidates('Oreo', { KV: kv() })).toBe(null);
  });

  it('returns null for empty input without calling the network', async () => {
    let called = false;
    globalThis.fetch = async () => { called = true; return { ok: true, json: async () => ({}) }; };
    expect(await findBrandOnlyCandidates('', { KV: kv() })).toBe(null);
    expect(called).toBe(false);
  });
});

// findVariantCandidates (2026-08-17) — the vision-read `variant` (flavour)
// field is a documented fabrication risk (identify.js), and
// productNamesExactlyMatch treats it as a hard reject gate. This finds real
// same-brand candidates when a variant mismatch blocks lookupIngredientsByName,
// via brand-token overlap rather than full-name equality — see the function's
// own comment for why the stricter check doesn't work here (a real
// candidate's flavour words are significant tokens productName never had,
// since the front-of-pack flavour was out of frame).
describe('findVariantCandidates', () => {
  const withFetch = (payload, ok = true) => {
    globalThis.fetch = async () => ({ ok, json: async () => payload });
  };
  afterEach(() => { delete globalThis.fetch; });

  it('recovers the single real candidate when a fabricated flavour blocked it', async () => {
    withFetch({ products: [
      { product_name: 'Culture Pop Orange Mango Lime Kombucha', brands: 'Culture Pop', ingredients_text: 'Water, cane sugar, kombucha culture.' },
    ] });
    const r = await findVariantCandidates('Culture Pop Kombucha', 'Sparkling Ginger', {});
    expect(r).toEqual({ resolved: 'Culture Pop Orange Mango Lime Kombucha' });
  });

  it('asks when 2+ real candidates share the brand — does not guess', async () => {
    withFetch({ products: [
      { product_name: 'Culture Pop Orange Mango Lime Kombucha', brands: 'Culture Pop', ingredients_text: 'Water, cane sugar, kombucha culture.' },
      { product_name: 'Culture Pop Ginger Lemon Kombucha', brands: 'Culture Pop', ingredients_text: 'Water, cane sugar, ginger, kombucha culture.' },
    ] });
    const r = await findVariantCandidates('Culture Pop Kombucha', 'Sparkling Ginger', {});
    expect(r).toEqual({ candidates: ['Culture Pop Orange Mango Lime Kombucha', 'Culture Pop Ginger Lemon Kombucha'] });
  });

  it('the stricter full-name gate would have found nothing here — confirms why this needed its own mechanism', () => {
    expect(productNamesExactlyMatch(
      'Culture Pop Kombucha', 'Culture Pop Orange Mango Lime Kombucha', 'Culture Pop', null
    )).toBe(false);
  });

  it('returns null when nothing under the brand was found', async () => {
    withFetch({ products: [] });
    const r = await findVariantCandidates('Culture Pop Kombucha', 'Sparkling Ginger', {});
    expect(r).toBe(null);
  });

  it('a candidate under an unrelated brand is never offered', async () => {
    withFetch({ products: [
      { product_name: 'Some Other Kombucha', brands: 'Health-Ade', ingredients_text: 'Water, tea, sugar.' },
    ] });
    const r = await findVariantCandidates('Culture Pop Kombucha', 'Sparkling Ginger', {});
    expect(r).toBe(null);
  });

  it('returns null with no variant supplied — nothing to disambiguate', async () => {
    let called = false;
    globalThis.fetch = async () => { called = true; return { ok: true, json: async () => ({}) }; };
    expect(await findVariantCandidates('Culture Pop Kombucha', null, {})).toBe(null);
    expect(called).toBe(false);
  });

  it('caps at 4 candidates', async () => {
    withFetch({ products: Array.from({ length: 8 }, (_, i) => ({
      product_name: `Culture Pop Flavor ${i} Kombucha`, brands: 'Culture Pop', ingredients_text: 'Water, cane sugar.',
    })) });
    const r = await findVariantCandidates('Culture Pop Kombucha', 'Sparkling Ginger', {});
    expect(r.candidates.length).toBe(4);
  });

  it('returns null on an HTTP error without throwing', async () => {
    withFetch({}, false);
    expect(await findVariantCandidates('Culture Pop Kombucha', 'Sparkling Ginger', {})).toBe(null);
  });

  it('returns null on a network throw without propagating', async () => {
    globalThis.fetch = async () => { throw new Error('network down'); };
    expect(await findVariantCandidates('Culture Pop Kombucha', 'Sparkling Ginger', {})).toBe(null);
  });
});

// OFF's cgi/search.pl failed 2 of 5 identical sequential requests when measured
// (2026-07-26) — interleaved, not sustained, so retrying genuinely recovers.
describe('lookupIngredientsByName — retry on OFF flakiness', () => {
  const kv = () => ({ get: async () => null, put: async () => {} });
  const hit = { products: [{
    product_name: 'Cookies and cream seed + oat bar',
    brands: '88 Acres', code: '0810035110793',
    ingredients_text: 'Oats, pumpkin seeds.',
  }] };
  afterEach(() => { delete globalThis.fetch; });

  it('recovers from a 503 and returns the result on a later attempt', async () => {
    let n = 0;
    globalThis.fetch = async () => {
      n++;
      if (n < 3) return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => hit };
    };
    const r = await lookupIngredientsByName('88 Acres Cookies & Cream Seed + Oat Bar', { KV: kv() });
    expect(r?.code).toBe('0810035110793');
    expect(n).toBe(3);
  });

  it('gives up after the attempt budget rather than hanging', async () => {
    let n = 0;
    globalThis.fetch = async () => { n++; return { ok: false, status: 503, json: async () => ({}) }; };
    expect(await lookupIngredientsByName('anything at all', { KV: kv() })).toBe(null);
    expect(n).toBe(3);
  });

  it('does NOT retry a 4xx — that is a real answer, not flakiness', async () => {
    let n = 0;
    globalThis.fetch = async () => { n++; return { ok: false, status: 404, json: async () => ({}) }; };
    expect(await lookupIngredientsByName('anything at all', { KV: kv() })).toBe(null);
    expect(n).toBe(1);
  });

  it('retries a network throw, not just an HTTP status', async () => {
    let n = 0;
    globalThis.fetch = async () => {
      n++;
      if (n === 1) throw new Error('socket hang up');
      return { ok: true, status: 200, json: async () => hit };
    };
    const r = await lookupIngredientsByName('88 Acres Cookies & Cream Seed + Oat Bar', { KV: kv() });
    expect(r?.code).toBe('0810035110793');
    expect(n).toBe(2);
  });

  it('does not RETRY a successful response that simply has no match', async () => {
    // A 200 with no results is a real answer, not flakiness — the primary
    // query must not be repeated. It does trigger the widen (below), so the
    // assertion is on total requests staying within the query budget, not on
    // a single request.
    let n = 0;
    globalThis.fetch = async () => { n++; return { ok: true, status: 200, json: async () => ({ products: [] }) }; };
    expect(await lookupIngredientsByName('anything at all', { KV: kv() })).toBe(null);
    expect(n).toBeLessThanOrEqual(3); // primary + at most 2 widen queries, no retries
  });

  it('widens to shorter queries when the primary returns nothing usable', async () => {
    // OFF starves on long names (staging: full name -> candidates=0, short
    // name -> hit). The widen is what recovers that.
    const urls = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      const isPrimary = urls.length === 1;
      return {
        ok: true, status: 200,
        json: async () => ({
          products: isPrimary ? [] : [{
            product_name: 'Cookies and cream seed + oat bar',
            brands: '88 Acres', code: '0810035110793',
            ingredients_text: 'Oats, cocoa.',
          }],
        }),
      };
    };
    const r = await lookupIngredientsByName(
      '88 Acres Cookies & Cream Real Food Seed & Oat Bar', { KV: kv() }, 'Cookies & Cream',
    );
    expect(r?.code).toBe('0810035110793');
    expect(urls.length).toBeGreaterThan(1);
  });

  it('does not widen once the primary already found a match', async () => {
    let n = 0;
    globalThis.fetch = async () => {
      n++;
      return {
        ok: true, status: 200,
        json: async () => ({ products: [{
          product_name: 'Cookies and cream seed + oat bar',
          brands: '88 Acres', code: '0810035110793',
          ingredients_text: 'Oats, cocoa.',
        }] }),
      };
    };
    await lookupIngredientsByName('88 Acres Cookies & Cream Seed + Oat Bar', { KV: kv() });
    expect(n).toBe(1);
  });
});

// ── Exact-variant matching (2026-07-26) ─────────────────────────────────────
// "Best match" is not acceptable for a safety verdict. These lock the
// behaviour that motivated the change: same brand + same category + one
// shared word must NOT be treated as the same product.
describe('productNamesExactlyMatch — variant safety', () => {
  it('rejects a generic listing matching a flavoured product (the staging bug)', () => {
    // Claude read "88 Acres Seed Bar"; OFF offered "Seed + Oat Bar". The old
    // gate accepted this on the single token "seed" — but the bar in the
    // user's hand was Cookies & Cream, a different recipe and allergen set.
    expect(productNamesExactlyMatch(
      '88 Acres Seed Bar', 'Seed + Oat Bar', '88 Acres',
    )).toBe(false);
  });

  it('rejects on the variant gate even when the names would otherwise agree', () => {
    expect(productNamesExactlyMatch(
      '88 Acres Seed Oat Bar', 'Seed + Oat Bar', '88 Acres', 'Cookies & Cream',
    )).toBe(false);
  });

  it('accepts when the variant is present in the candidate', () => {
    expect(productNamesExactlyMatch(
      '88 Acres Cookies & Cream Seed & Oat Bar',
      'Cookies and cream seed + oat bar',
      '88 Acres',
      'Cookies & Cream',
    )).toBe(true);
  });

  it('rejects two flavours of the same product line', () => {
    expect(productNamesExactlyMatch(
      'Lays Masala Chips', 'Lays Classic Chips', 'Lays',
    )).toBe(false);
  });

  it('still ignores category nouns so a true match is not lost', () => {
    expect(productNamesExactlyMatch(
      'Parle-G Gold Biscuits', 'Parle G Gold', 'Parle, Parle-G',
    )).toBe(true);
  });

  it('fails closed when neither side has a distinguishing word', () => {
    expect(productNamesExactlyMatch('Lays', 'Lays', 'Lays')).toBe(false);
  });

  // THE COST OF THIS GATE, recorded deliberately rather than discovered later.
  //
  // A package front often prints a shorter name than OFF records. Here the
  // front says "Cookies & Cream Bar" while OFF holds "Cookies and cream seed +
  // oat bar" — almost certainly the same product, and this REJECTS it.
  //
  // That is the accepted trade: a false negative falls through to the next
  // source or asks the user, whereas a false positive renders a confident
  // verdict from another product's ingredients. If the answer rate proves too
  // low in practice, the fix is better name capture upstream (identify.js
  // requires the complete printed name) or richer candidate data — NOT
  // loosening this back to "one token in common".
  it('rejects a partial front-of-pack name against a fuller listing (accepted false negative)', () => {
    expect(productNamesExactlyMatch(
      '88 Acres Cookies & Cream Bar', 'Cookies and cream seed + oat bar', '88 Acres',
    )).toBe(false);
  });
});

describe('buildSearchQueries — OFF starves on long names', () => {
  it('derives shorter fallbacks from a full printed name', () => {
    // Staging: the full name returned candidates=0 while a short one hit.
    const qs = buildSearchQueries('88 Acres Cookies & Cream Real Food Seed & Oat Bar', 'Cookies & Cream');
    expect(qs[0]).toBe('88 Acres Cookies & Cream Real Food Seed & Oat Bar');
    expect(qs.length).toBeGreaterThan(1);
    expect(qs.length).toBeLessThanOrEqual(4);
    // Marketing words must be gone from the derived queries.
    expect(qs.slice(1).join(' ')).not.toMatch(/real food/i);
  });

  it('de-duplicates and tolerates a short name', () => {
    const qs = buildSearchQueries('Oreo');
    expect(new Set(qs).size).toBe(qs.length);
    expect(qs.length).toBeGreaterThan(0);
  });

  it('returns nothing for an empty name rather than querying blindly', () => {
    expect(buildSearchQueries('')).toEqual([]);
    expect(buildSearchQueries(null)).toEqual([]);
  });
});

// ── englishIngredientsText (2026-08-09) ─────────────────────────────────────
// Guards a live false negative: OFF's `ingredients_text` is whatever language
// the contributor typed, and the watchlist is an English alias list. A French
// string parses fine, matches nothing, and evaluateVerdict — which only ever
// inspects ing.tag — returns a confident SAFE.
describe('englishIngredientsText — language gate', () => {
  // Verbatim from OpenFoodFacts product 3017620422003 (Nutella), 2026-08-09.
  const NUTELLA_FR = 'Sucre, huile de palme, NOISETTES 13%, cacao maigre 7,4%, LAIT écrémé en poudre 6,6%, LACTOSERUM en poudre, émulsifiants: lécithines [SOJA), vanilline. Sans gluten.';
  const NUTELLA_EN = 'Sugar, palm oil, HAZELNUTS 13%, skimmed MILK powder 8.7%, low-fat cocoa 7.4%, emulsifiers: lecithin [SOYA]; vanillin. Gluten free';

  it('prefers ingredients_text_en over a non-English ingredients_text', () => {
    expect(englishIngredientsText({
      lang: 'fr', ingredients_text: NUTELLA_FR, ingredients_text_en: NUTELLA_EN,
    })).toBe(NUTELLA_EN);
  });

  it('returns NULL for a French record with no English field — the live bug', () => {
    // Before this gate, the French string was handed to the watchlist, LAIT
    // never resolved to milk_solids, and a dairy-flagged user got a ✅.
    expect(englishIngredientsText({ lang: 'fr', ingredients_text: NUTELLA_FR })).toBeNull();
  });

  it('accepts ingredients_text when the record is English', () => {
    expect(englishIngredientsText({ lang: 'en', ingredients_text: 'Sugar, Salt' })).toBe('Sugar, Salt');
  });

  it('accepts ingredients_text when lang is absent (older records)', () => {
    expect(englishIngredientsText({ ingredients_text: 'Sugar, Salt' })).toBe('Sugar, Salt');
  });

  it('treats an empty or whitespace-only English field as absent, not as clean', () => {
    expect(englishIngredientsText({ lang: 'fr', ingredients_text: NUTELLA_FR, ingredients_text_en: '   ' })).toBeNull();
    expect(englishIngredientsText({ lang: 'en', ingredients_text: '  ' })).toBeNull();
  });

  it('returns null for a missing product rather than throwing', () => {
    expect(englishIngredientsText(null)).toBeNull();
    expect(englishIngredientsText({})).toBeNull();
  });
});

// ============================================
// PACK_FORMAT_TOKENS — found by instrumentation, 2026-08-09, not by review.
// The first five instrumented scans all resolved through Brave; one of them
// was Skittles, which OpenFoodFacts definitely has. The gate was rejecting a
// record whose brand matched exactly and every one of whose package words
// appeared in the listing, purely because OFF's title carries pack-format
// words no package front prints.
// ============================================
describe('productNamesExactlyMatch — pack-format noise in OFF titles', () => {
  it('accepts the LIVE Skittles record that was falling through to Brave', () => {
    // OFF 0040000227021, fetched 2026-08-09.
    expect(productNamesExactlyMatch(
      'Skittles Original Fruity Candy',
      'Original fruity candy ounce party size',
      'Skittles'
    )).toBe(true);
  });

  it('strips the pack-format family, not just the one word that broke', () => {
    for (const pack of ['family pack', 'value pack', 'sharing bag', 'twin pack', 'resealable pouch']) {
      expect(productNamesExactlyMatch('Brandy Fruity Candy', `Fruity candy ${pack}`, 'Brandy'), pack).toBe(true);
    }
  });

  it('STILL rejects 88 Acres — the bug the strict gate was built for', () => {
    // The subset shortcut ({seed} ⊆ {seed, oat}) would have accepted this.
    // Set-equality has to survive the pack-token change or the gate is gone.
    expect(productNamesExactlyMatch('88 Acres Seed Bar', 'Seed + Oat Bar', '88 Acres')).toBe(false);
  });

  it('does not treat a variety pack as packaging — different ingredients', () => {
    expect(productNamesExactlyMatch('Pringles Variety Pack', 'Pringles Original', 'Pringles')).toBe(false);
  });

  it('does not treat size words that name a product line as packaging', () => {
    // Mini Oreos are not Oreos, and jumbo is a grade for nuts, not a box size.
    expect(productNamesExactlyMatch('Oreo Mini', 'Oreo', 'Oreo')).toBe(false);
    expect(productNamesExactlyMatch('Planters Jumbo Cashews', 'Planters Cashews', 'Planters')).toBe(false);
  });

  it('keeps rejecting a genuine flavour mismatch', () => {
    expect(productNamesExactlyMatch('Oreo Cookies & Cream', 'Golden Oreo party size', 'Oreo')).toBe(false);
  });

  it('leaves category nouns significant — potato chips are not corn chips', () => {
    // A deliberate accepted miss: this costs a Brave call. Stripping 'potato'
    // would let a corn product's label render as a potato product's, which on
    // a corn allergy is the failure this gate exists to prevent.
    expect(productNamesExactlyMatch('Lays Classic', 'Classic Potato Chips Party Size', 'Lays')).toBe(false);
  });
});

// ============================================
// isLiquidOff — found by testing against a REAL product, 2026-08-10.
//
// A live Thums Up record has no nutrition_data_per and serving_size="200ml"
// (no space). \b requires a word/non-word transition, and digits and letters
// are BOTH word characters — /\bml\b/ does not match anywhere inside "200ml"
// at all (confirmed the split with a direct regex test, not assumed). Result:
// a real soda was silently judged on the SOLID sugar threshold (21g) instead
// of the stricter drink one (10.5g) — same class of miss as the Mountain Dew
// liquid-threshold bug from earlier the same day, in the OFF path
// specifically.
// ============================================
describe('isLiquidOff — drink detection for claims-vs-reality', () => {
  it('detects the LIVE Thums Up format: "200ml", no space — the bug this fixes', () => {
    expect(isLiquidOff({ serving_size: '200ml' })).toBe(true);
  });

  it('also detects the spaced form, and a bare litre unit', () => {
    expect(isLiquidOff({ serving_size: '200 ml' })).toBe(true);
    expect(isLiquidOff({ serving_size: '1L' })).toBe(true);
    expect(isLiquidOff({ serving_size: '1 l' })).toBe(true);
  });

  it('detects a multipack notation', () => {
    expect(isLiquidOff({ serving_size: '6x330ml' })).toBe(true);
  });

  it('prefers nutrition_data_per when present', () => {
    expect(isLiquidOff({ nutrition_data_per: '100ml' })).toBe(true);
    expect(isLiquidOff({ nutrition_data_per: '100ML' })).toBe(true);
  });

  it('does NOT flag a solid serving size as liquid', () => {
    expect(isLiquidOff({ serving_size: '250g' })).toBe(false);
    expect(isLiquidOff({ nutrition_data_per: '100g' })).toBe(false);
  });

  it('is false-safe on missing or empty data', () => {
    expect(isLiquidOff({})).toBe(false);
    expect(isLiquidOff(null)).toBe(false);
    expect(isLiquidOff({ serving_size: '' })).toBe(false);
  });

  it('known gap, not solved here: US "fl oz" servings are not detected', () => {
    // Out of scope for this fix — this audience's OFF records are
    // predominantly metric. Documented so it isn't silently assumed covered.
    expect(isLiquidOff({ serving_size: '12 fl oz' })).toBe(false);
  });
});
