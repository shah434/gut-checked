import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { identifyImage, extractIngredientsFromLookup, SCAN_TOOL, INGREDIENTS_TOOL } from '../src/identify.js';

const env = { ANTHROPIC_KEY: 'k', KV: null };

// Builds a fake Anthropic response carrying one tool_use block.
function toolReply(input) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      content: [{ type: 'tool_use', name: 'report_scan', input }],
      usage: { input_tokens: 10, output_tokens: 5 },
    }),
  };
}

function rawReply(body, status = 200) {
  return { ok: status === 200, status, json: async () => body };
}

const args = { base64: 'AAAA', mimeType: 'image/jpeg', caption: '', system: 'sys', env, ctx: null };

beforeEach(() => { global.fetch = vi.fn(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('SCAN_TOOL schema', () => {
  it('requires the two fields every downstream branch reads', () => {
    expect(SCAN_TOOL.input_schema.required).toEqual(['kind', 'ingredients_legible']);
  });

  it('constrains kind to the values the handler switches on', () => {
    // rebuild-food.js branches on 'prepared_food', 'ingredient_panel' and
    // 'barcode' by name — a drift here silently degrades those paths to the
    // generic ask rather than erroring.
    expect(SCAN_TOOL.input_schema.properties.kind.enum).toEqual(
      ['ingredient_panel', 'product_front', 'barcode', 'prepared_food', 'unclear']
    );
  });

  it('forces the tool rather than merely offering it', async () => {
    global.fetch.mockResolvedValue(toolReply({ kind: 'unclear', ingredients_legible: false }));
    await identifyImage(args);
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.tool_choice).toEqual({ type: 'tool', name: 'report_scan' });
  });
});

describe('identifyImage — ingredient trust', () => {
  it('keeps ingredients when the panel was legible', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel',
      ingredients_legible: true,
      ingredients: [
        { name: 'Maida', tag: 'wheat', confidence: 0.9 },
        { name: 'Sugar' },
      ],
    }));
    const out = await identifyImage(args);
    expect(out.ingredientsLegible).toBe(true);
    expect(out.ingredients).toEqual([
      { name: 'Maida', tag: 'wheat', confidence: 0.9 },
      { name: 'Sugar', tag: null, confidence: null },
    ]);
  });

  // The safety-critical case. A model that returns a plausible ingredient list
  // alongside ingredients_legible:false has recalled a typical recipe rather
  // than read the label — rendering a confident verdict from that is exactly
  // the wrong-ruling risk this product cannot take.
  it('DISCARDS ingredients when the model said the panel was not legible', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'product_front',
      ingredients_legible: false,
      ingredients: [{ name: 'Gelatin', tag: 'gelatin', confidence: 0.8 }],
    }));
    const out = await identifyImage(args);
    expect(out.ingredientsLegible).toBe(false);
    expect(out.ingredients).toEqual([]);
  });

  it('treats "legible" with an empty list as not legible', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel', ingredients_legible: true, ingredients: [],
    }));
    const out = await identifyImage(args);
    expect(out.ingredientsLegible).toBe(false);
  });

  it('drops entries with no usable name rather than rejecting the array', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel',
      ingredients_legible: true,
      ingredients: [{ name: '  ' }, { tag: 'egg' }, null, { name: 'Salt' }],
    }));
    const out = await identifyImage(args);
    expect(out.ingredients.map((i) => i.name)).toEqual(['Salt']);
  });
});

describe('identifyImage — panelIncomplete (coverage.insufficient detection, build step)', () => {
  it('is true when the model flags it AND the panel was legible', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel', ingredients_legible: true,
      ingredients: [{ name: 'Sugar' }], panel_possibly_incomplete: true,
    }));
    const out = await identifyImage(args);
    expect(out.panelIncomplete).toBe(true);
  });

  it('is false when the model does not flag it', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel', ingredients_legible: true,
      ingredients: [{ name: 'Sugar' }], panel_possibly_incomplete: false,
    }));
    const out = await identifyImage(args);
    expect(out.panelIncomplete).toBe(false);
  });

  it('is false when omitted entirely — defensive default, not a crash', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel', ingredients_legible: true, ingredients: [{ name: 'Sugar' }],
    }));
    const out = await identifyImage(args);
    expect(out.panelIncomplete).toBe(false);
  });

  it('is FALSE even if the model says true, when the panel was NOT legible — only meaningful alongside a real read', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel', ingredients_legible: false, panel_possibly_incomplete: true,
    }));
    const out = await identifyImage(args);
    expect(out.ingredientsLegible).toBe(false);
    expect(out.panelIncomplete).toBe(false);
  });
});

describe('identifyImage — secondImage (coverage.insufficient follow-up build)', () => {
  it('sends both images in one request, first photo before second', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel', ingredients_legible: true, ingredients: [{ name: 'Sugar' }],
    }));
    await identifyImage({ ...args, secondImage: { base64: 'BBBB', mimeType: 'image/png' } });
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    const content = body.messages[0].content;
    const imageBlocks = content.filter((b) => b.type === 'image');
    expect(imageBlocks).toHaveLength(2);
    expect(imageBlocks[0].source.data).toBe('AAAA'); // args' own base64
    expect(imageBlocks[1].source.data).toBe('BBBB');
    expect(imageBlocks[1].source.media_type).toBe('image/png');
    // Images before text, per Anthropic's own placement guidance.
    expect(content.at(-1).type).toBe('text');
  });

  it('tells the model these are two photos of the same label, not two separate products', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel', ingredients_legible: true, ingredients: [{ name: 'Sugar' }],
    }));
    await identifyImage({ ...args, secondImage: { base64: 'BBBB', mimeType: 'image/png' } });
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    const text = body.messages[0].content.find((b) => b.type === 'text').text;
    expect(text).toMatch(/same product/i);
    expect(text).toMatch(/read both together/i);
  });

  it('sends only one image when secondImage is omitted — unchanged single-photo behaviour', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel', ingredients_legible: true, ingredients: [{ name: 'Sugar' }],
    }));
    await identifyImage(args);
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    const imageBlocks = body.messages[0].content.filter((b) => b.type === 'image');
    expect(imageBlocks).toHaveLength(1);
  });
});

describe('identifyImage — barcode handling', () => {
  it('strips non-digits and keeps a plausible barcode', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'barcode', ingredients_legible: false, barcode_digits: '0 12345 67890 5',
    }));
    const out = await identifyImage(args);
    expect(out.barcode).toBe('012345678905');
  });

  it('rejects an implausible length rather than passing it to a lookup', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'barcode', ingredients_legible: false, barcode_digits: '123',
    }));
    const out = await identifyImage(args);
    expect(out.barcode).toBeNull();
  });

  // A barcode is reachable independently of a product name. The nesting this
  // replaces meant a name-extraction failure made a legible barcode invisible.
  it('reports a barcode even when no product name was readable', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'barcode', ingredients_legible: false, barcode_digits: '3136667034533',
    }));
    const out = await identifyImage(args);
    expect(out.barcode).toBe('3136667034533');
    expect(out.productName).toBeNull();
    expect(out.empty).toBe(false);
  });
});

describe('identifyImage — rejects a name fabricated from the first ingredient', () => {
  // Live miss (2026-08-17, Late July corn chips): a back-of-bag photo with no
  // front name in frame, first ingredient "Organic Whole Ground Corn". The
  // model reported product_name "Organic Whole Ground Corn Snack" — the
  // first ingredient's own words plus one invented noun, not a printed name.
  // Same failure shape as the two prior live misses this field's own prompt
  // hardening was written for (see identify.js), just past the exact-copy
  // check that hardening relies on.
  it('drops a name that is the first ingredient plus extra words', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel', ingredients_legible: true,
      ingredients: [
        { name: 'Organic Whole Ground Corn' },
        { name: 'Organic Vegetable Oil (Safflower And/Or Sunflower)' },
        { name: 'Sea Salt' },
      ],
      product_name: 'Organic Whole Ground Corn Snack',
    }));
    const out = await identifyImage(args);
    expect(out.productName).toBeNull();
    expect(out.ingredients).toHaveLength(3);
  });

  it('drops a name that IS the first ingredient, verbatim', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel', ingredients_legible: true,
      ingredients: [{ name: 'Organic Whole Ground Corn' }, { name: 'Sea Salt' }],
      product_name: 'Organic Whole Ground Corn',
    }));
    const out = await identifyImage(args);
    expect(out.productName).toBeNull();
  });

  it('keeps a name that only shares a WORD with the first ingredient, not the whole phrase', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel', ingredients_legible: true,
      ingredients: [{ name: 'Corn Flour' }, { name: 'Sea Salt' }],
      product_name: 'Corn Ridge Tortilla Chips',
    }));
    const out = await identifyImage(args);
    expect(out.productName).toBe('Corn Ridge Tortilla Chips');
  });

  it('keeps an unrelated name untouched', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel', ingredients_legible: true,
      ingredients: [{ name: 'Organic Whole Ground Corn' }, { name: 'Sea Salt' }],
      product_name: 'Late July Restaurant Style Tortilla Chips',
    }));
    const out = await identifyImage(args);
    expect(out.productName).toBe('Late July Restaurant Style Tortilla Chips');
  });
});

describe('identifyImage — failure contract', () => {
  it('returns null when the API errors', async () => {
    global.fetch.mockResolvedValue(rawReply({ error: { type: 'overloaded_error' } }, 529));
    expect(await identifyImage(args)).toBeNull();
  });

  it('returns null when no tool_use block comes back', async () => {
    global.fetch.mockResolvedValue(rawReply({ content: [{ type: 'text', text: 'hi' }] }));
    expect(await identifyImage(args)).toBeNull();
  });

  it('returns null on a network throw rather than propagating', async () => {
    global.fetch.mockRejectedValue(new Error('boom'));
    expect(await identifyImage(args)).toBeNull();
  });

  it('flags empty when nothing usable was established', async () => {
    global.fetch.mockResolvedValue(toolReply({ kind: 'unclear', ingredients_legible: false }));
    const out = await identifyImage(args);
    expect(out.empty).toBe(true);
  });

  it('tolerates a missing kind without throwing', async () => {
    global.fetch.mockResolvedValue(toolReply({ ingredients_legible: false, product_name: 'Parle-G' }));
    const out = await identifyImage(args);
    expect(out.kind).toBe('unclear');
    expect(out.productName).toBe('Parle-G');
    expect(out.empty).toBe(false);
  });
});

describe('extractIngredientsFromLookup', () => {
  const lookupArgs = { productName: 'Parle-G Gold', snippets: 'some text', system: 'sys', env, ctx: null };

  function ingReply(input) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        content: [{ type: 'tool_use', name: 'report_ingredients', input }],
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
    };
  }

  it('returns the ingredients when a real list was found', async () => {
    global.fetch.mockResolvedValue(ingReply({
      ingredients_found: true,
      product_name: 'Parle-G Gold Biscuits',
      ingredients: [{ name: 'Wheat Flour', tag: 'wheat', confidence: 1 }, { name: 'Sugar' }],
    }));
    const out = await extractIngredientsFromLookup(lookupArgs);
    expect(out.productName).toBe('Parle-G Gold Biscuits');
    expect(out.ingredients).toEqual([
      { name: 'Wheat Flour', tag: 'wheat', confidence: 1 },
      { name: 'Sugar', tag: null, confidence: null },
    ]);
  });

  // The caller must treat [] as "ask the user", never as "nothing concerning".
  // Brave commonly returns marketing copy ("plant-based", "allergy-friendly")
  // with no ingredient panel; a verdict rendered from that is a wrong ruling
  // waiting to happen.
  it('returns an empty list when the lookup text had no real ingredient list', async () => {
    global.fetch.mockResolvedValue(ingReply({ ingredients_found: false }));
    const out = await extractIngredientsFromLookup(lookupArgs);
    expect(out.ingredients).toEqual([]);
  });

  it('discards ingredients supplied alongside ingredients_found:false', async () => {
    global.fetch.mockResolvedValue(ingReply({
      ingredients_found: false,
      ingredients: [{ name: 'Gelatin', tag: 'gelatin' }],
    }));
    const out = await extractIngredientsFromLookup(lookupArgs);
    expect(out.ingredients).toEqual([]);
  });

  it('returns null on API failure so the caller can distinguish it from a miss', async () => {
    global.fetch.mockResolvedValue(rawReply({ error: {} }, 500));
    expect(await extractIngredientsFromLookup(lookupArgs)).toBeNull();
  });

  it('forces its own tool', async () => {
    global.fetch.mockResolvedValue(ingReply({ ingredients_found: false }));
    await extractIngredientsFromLookup(lookupArgs);
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.tool_choice).toEqual({ type: 'tool', name: 'report_ingredients' });
    expect(INGREDIENTS_TOOL.input_schema.required).toEqual(['ingredients_found']);
  });

  it('does not request prose — the verdict is rendered in code', async () => {
    global.fetch.mockResolvedValue(ingReply({ ingredients_found: false }));
    await extractIngredientsFromLookup(lookupArgs);
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body.messages[0].content).not.toMatch(/verdict|safe for my diet/i);
  });
});

describe('identifyImage — contains_statement_text (build step 8a, vision follow-up)', () => {
  it('carries a transcribed CONTAINS line through as containsStatementText', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel',
      ingredients_legible: true,
      ingredients: [{ name: 'Wheat Flour', tag: 'wheat' }],
      contains_statement_text: 'Contains: Wheat, Milk, Soy',
    }));
    const out = await identifyImage(args);
    expect(out.containsStatementText).toBe('Contains: Wheat, Milk, Soy');
  });

  it('is null when no such line was visible, never an empty string or invented text', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'ingredient_panel', ingredients_legible: true, ingredients: [{ name: 'Salt' }],
    }));
    const out = await identifyImage(args);
    expect(out.containsStatementText).toBeNull();
  });

});

describe('identifyImage — prepared food', () => {
  it('carries the dish name and concerns through', async () => {
    global.fetch.mockResolvedValue(toolReply({
      kind: 'prepared_food',
      ingredients_legible: false,
      dish_name: 'Pad Thai',
      typical_concerns: ['peanuts', 'egg', 'fish sauce'],
    }));
    const out = await identifyImage(args);
    expect(out.kind).toBe('prepared_food');
    expect(out.dishName).toBe('Pad Thai');
    expect(out.typicalConcerns).toEqual(['peanuts', 'egg', 'fish sauce']);
  });
});
