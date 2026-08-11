// ============================================
// identify.js — Stage 1 of the lookup pipeline: extract everything visible
// from a food photo in ONE structured call.
//
// See docs/LOOKUP_ARCHITECTURE_2026-07-26.md §3.
//
// What this replaces: three separate vision calls that existed because the
// old design asked for a strict text format and branched on
// `startsWith('PRODUCT:')`:
//
//   1. identify/analyse    — the compound "read the label OR reply PRODUCT:"
//   2. name_extract_retry  — fired when (1) answered conversationally instead
//   3. dedicated barcode   — fired when (1) omitted the BARCODE: line
//
// (2) and (3) both existed for the same reason: format non-compliance on (1).
// Observed firing on 2 of 2 traced scans, costing ~3.5s and ~49% of scan cost.
//
// Worse than the cost: the barcode block was nested INSIDE the PRODUCT: branch,
// so when name extraction failed the handler returned before it. A user sent a
// back-of-pack photo with a clearly legible barcode, the ingredient text was
// too small to read, and the bot replied "I can see the front of the package"
// without ever looking at the barcode sitting in the frame (2026-07-26).
//
// A forced tool call makes the response shape a constraint rather than a
// request. This returns EVERYTHING it can see in one pass — so an unreadable
// ingredient panel and a readable barcode are both reported, and the caller
// decides what to do with each. No field can make another unreachable.
// ============================================

import { callClaudeStructured } from './claude.js';
import { decodeBarcode } from './barcode-decode.js';

// Mirrors INGREDIENTS_JSON_INSTRUCTION's contract (prompts.js) so the objects
// this produces drop straight into retagAgainstWatchlist unchanged: the
// watchlist stays the tagging authority and a model tag is still capped at
// ❓/disclosure by the verdict evaluator.
export const SCAN_TOOL = {
  name: 'report_scan',
  description:
    'Report everything visible in this food photo. Always call this tool. ' +
    'Report every field you can determine and omit the ones you cannot — ' +
    'omitting a field is always correct when you are unsure, guessing is not.',
  input_schema: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: ['ingredient_panel', 'product_front', 'barcode', 'prepared_food', 'unclear'],
        description:
          'What the photo primarily shows. "ingredient_panel" = an ingredients list is present, ' +
          'whether or not you can read it. "product_front" = the identifying face of a package. ' +
          '"barcode" = mainly a barcode. "prepared_food" = a plated dish or drink, not packaged. ' +
          '"unclear" = you cannot tell.',
      },
      ingredients_legible: {
        type: 'boolean',
        description:
          'True ONLY if you can actually READ the ingredient list well enough to transcribe every ' +
          'item. False if there is no list, or there is one but it is too small, blurry, angled or ' +
          'cut off to read reliably. When in doubt say false — a partial ingredient list is worse ' +
          'than none, because it produces a confident verdict from incomplete information.',
      },
      ingredients: {
        type: 'array',
        description:
          'Every ingredient you can read, in label order. Provide ONLY when ingredients_legible ' +
          'is true. Omit entirely otherwise — never infer a typical recipe here.',
        items: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description:
                'The ingredient exactly as printed. Keep Indian names as-is ' +
                '(maida, sooji, kaju, khoya, hing).',
            },
            tag: {
              type: 'string',
              description:
                'Best guess at a dietary-concern label (gelatin, egg, milk_solids, wheat, peanut, ' +
                'onion, garlic...). Omit if none or unsure. An accurate "name" matters more than a "tag".',
            },
            confidence: { type: 'number', description: '0 to 1.' },
          },
          required: ['name'],
        },
      },
      // Completeness here is a safety property, not a nicety. Staging
      // 2026-07-26: the same bar was read as "88 Acres Cookies & Cream Real
      // Food Seed & Oat Bar" on one scan and "88 Acres Seed Bar" on the next.
      // The shortened read dropped the flavour, and the database lookup then
      // matched a generic seed-and-oat bar — a different recipe with a
      // different allergen profile.
      product_name: {
        type: 'string',
        description:
          'The COMPLETE product name exactly as printed on the package, word for word. ' +
          'Include the flavour, variety, edition and any qualifier ("Dark Chocolate Sea Salt", ' +
          '"No Onion No Garlic", "Unsweetened"). Do NOT shorten, summarise, or drop words to ' +
          'make it tidier — a missing flavour word causes the wrong product to be looked up. ' +
          'Provide whenever any packaging is visible.',
      },
      variant: {
        type: 'string',
        description:
          'The flavour or variety words ON THEIR OWN, if the product has one — ' +
          '"Cookies & Cream", "Masala", "Dark Chocolate Sea Salt", "Unsweetened". ' +
          'Omit only when the product genuinely has no flavour or variety designation. ' +
          'This is used to reject a lookup that matches a different flavour of the same product.',
      },
      brand: { type: 'string', description: 'Brand name as printed.' },
      // Description hardened 2026-08-10 against four failure modes observed on
      // real packaging, all from live staging scans (see MEMORY.md §7k):
      //   - a neighbouring code bled into the answer ("SKU# 01489-02528"
      //     printed beside a Trader Joe's barcode; a "400064681 LAP" lot code
      //     beside a Frito-Lay one),
      //   - a length no real symbology has (10 digits on a Kettle bag,
      //     14 on a Swanson can),
      //   - the outer digit dropped or migrated to the other end
      //     (028400705769 reported as 284007057690),
      //   - two adjacent digits transposed (079480009068 -> 079480090068).
      // The first two are stated as rules because they are checkable by the
      // model itself; the last two are why the digit-by-digit instruction and
      // the "omit rather than approximate" line are here. validateUpcChecksum
      // downstream still rejects anything that slips through.
      barcode_digits: {
        type: 'string',
        description:
          'The digits printed directly beneath the barcode BARS, ONLY if clearly legible. ' +
          'Digits only, no spaces. Read them one at a time, left to right, including the ' +
          'small digit outside each end of the bars — those outer digits are part of the ' +
          'barcode. ' +
          'IGNORE every other number printed nearby: SKU#, SAP#, lot/batch codes, ' +
          '"best by" codes, recycling codes and prices are NOT the barcode, and mixing ' +
          'their digits in produces a number that matches no product. ' +
          'A real barcode is exactly 8, 12 or 13 digits. If what you can read is not one ' +
          'of those lengths, omit this field entirely rather than reporting a partial or ' +
          'padded number. ' +
          'Never guess, approximate or reconstruct — a wrong barcode fetches a different ' +
          'product\'s ingredients. Omitting the field is always safer than an uncertain read.',
      },
      dish_name: {
        type: 'string',
        description: 'For kind=prepared_food only: the dish or drink name.',
      },
      typical_concerns: {
        type: 'array',
        items: { type: 'string' },
        description:
          'For kind=prepared_food only: ingredients typically notable for this dish ' +
          '(dietary/allergy concerns), e.g. ["peanuts", "egg", "fish sauce"].',
      },
      // Deliberately capped. This field is machine-read only and every token
      // spent on it is generation time on the critical path — a shopper is
      // waiting. Staging 2026-07-26 produced 40-token essays here ("Back label
      // or a clearer photo of the ingredient panel would be needed to read
      // ingredients") on every scan. Six words is enough to debug with.
      notes: {
        type: 'string',
        description:
          'AT MOST 6 WORDS. A terse debug tag for why something could not be ' +
          'determined — "text too blurry", "panel cut off", "glare on label". ' +
          'Never a sentence. Omit entirely when nothing was wrong.',
      },
    },
    required: ['kind', 'ingredients_legible'],
  },
};

// ── Branch B: extract ingredients from retrieved text ───────────────────────
// Used after a lookup (OpenFoodFacts or Brave) has returned text about a
// product whose label we could not read.
//
// This replaces a free-text call that asked for a prose verdict AND an
// appended INGREDIENTS_JSON block. Two things were wrong with that:
//
//   1. The prose was discarded. Branch B renders through the same code path
//      as branch A (evaluateVerdict → renderVerdict), so the model's verdict
//      text never reached the user — it was generated and dropped.
//   2. It truncated. Staging 2026-07-26 logged out=700 against a 700 ceiling,
//      taking 5.0s of a 10.3s scan, and a cut-off response can leave the
//      INGREDIENTS_JSON block malformed — which is the likely trigger for the
//      SAFE→UNCERTAIN verdict correction seen on that same scan.
//
// Asking only for the structured part removes the prose, the truncation, and
// most of the latency.
export const INGREDIENTS_TOOL = {
  name: 'report_ingredients',
  description:
    'Report the ingredient list for this product based ONLY on the supplied lookup results.',
  input_schema: {
    type: 'object',
    properties: {
      ingredients_found: {
        type: 'boolean',
        description:
          'True only if the supplied text contains an actual ingredient list for THIS product. ' +
          'False for marketing copy, nutrition-only data, a different product, or a vague ' +
          'description. Say false when unsure — inventing a plausible ingredient list produces ' +
          'a confident verdict about food someone is about to eat.',
      },
      product_name: {
        type: 'string',
        description: 'Product name as given in the lookup results, if clearer than the query.',
      },
      ingredients: {
        type: 'array',
        description: 'Every ingredient, in listed order. Provide only when ingredients_found.',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Ingredient exactly as written.' },
            tag: {
              type: 'string',
              description:
                'Best guess at a dietary-concern label (gelatin, egg, milk_solids, wheat, ' +
                'peanut, onion, garlic...). Omit if none or unsure.',
            },
            confidence: { type: 'number', description: '0 to 1.' },
          },
          required: ['name'],
        },
      },
    },
    required: ['ingredients_found'],
  },
};

// Returns { productName, ingredients } — ingredients is [] when nothing
// reliable was found, which the caller must treat as "ask the user", never as
// "no concerning ingredients". NULL on API failure.
export async function extractIngredientsFromLookup({ productName, snippets, system, env, ctx }) {
  const raw = await callClaudeStructured(
    [{
      role: 'user',
      content:
        `Lookup results for "${productName}":\n\n${snippets}\n\n` +
        `Report this product's ingredients using the report_ingredients tool. ` +
        `Use ONLY what appears above — do not add ingredients from your own knowledge of this product.`,
    }],
    system,
    env,
    INGREDIENTS_TOOL,
    900,
    ctx
  );

  if (!raw) return null;

  const found = raw.ingredients_found === true;
  const list = Array.isArray(raw.ingredients) ? raw.ingredients : [];
  const ingredients = found
    ? list
        .filter((e) => e && typeof e === 'object' && typeof e.name === 'string' && e.name.trim())
        .map((e) => ({
          name: e.name.trim(),
          tag: typeof e.tag === 'string' && e.tag ? e.tag : null,
          confidence: typeof e.confidence === 'number' ? e.confidence : null,
        }))
    : [];

  return {
    productName: typeof raw.product_name === 'string' && raw.product_name.trim()
      ? raw.product_name.trim()
      : null,
    ingredients,
  };
}

// ── Local barcode decode (seam) ─────────────────────────────────────────────
// Deliberately a stub for now. The WASM decoder (zxing) is a separate change:
// it carries a Workers script-size risk that shouldn't gate the extraction
// rewrite, which is where the latency win actually is.
//
// It is wired into the parallel path below already, so landing the real
// decoder is a change to this function alone.
//
// Why it is worth landing later, despite the vision model also reporting
// barcode_digits: the two fail differently, and that is the point. Barcodes
// are engineered for degraded capture — high contrast, fixed geometry, a check
// digit, redundancy. Six-point ingredient text has none of that. A decoder
// routinely reads a barcode from a photo in which a vision model cannot read
// the ingredient list three centimetres away. Two independent shots at the
// strongest identity signal, for ~200ms of wall time that overlaps the vision
// call anyway.
// Landed 2026-08-10 (see barcode-decode.js for the four real failure shapes
// that justified it). mimeType is unused: the decoder reads the image bytes
// directly and sniffs the format itself.
async function decodeBarcodeFromImage(base64 /* , mimeType */) {
  return decodeBarcode(base64);
}

// Normalises the tool's raw input into the shape the caller relies on. Every
// field is defensive: a model can omit anything, and a missing field must
// degrade the pipeline rather than throw.
function normalise(raw, decodedBarcode) {
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

  // A locally decoded barcode is preferred over the model's transcription:
  // the decoder either reads the symbol correctly or fails, whereas a model
  // can silently produce plausible-but-wrong digits. Checksum validation
  // downstream (validateUpcChecksum) still gates both.
  const barcode = decodedBarcode || (str(raw.barcode_digits) || '').replace(/\D/g, '') || null;

  const legible = raw.ingredients_legible === true;
  const list = Array.isArray(raw.ingredients) ? raw.ingredients : [];

  // Only trust the ingredient array when the model also asserted legibility —
  // an array supplied alongside ingredients_legible:false means it inferred a
  // typical recipe rather than reading one, which must never drive a verdict.
  const ingredients = legible
    ? list
        .filter((e) => e && typeof e === 'object' && typeof e.name === 'string' && e.name.trim())
        .map((e) => ({
          name: e.name.trim(),
          tag: typeof e.tag === 'string' && e.tag ? e.tag : null,
          confidence: typeof e.confidence === 'number' ? e.confidence : null,
        }))
    : [];

  return {
    kind: str(raw.kind) || 'unclear',
    ingredientsLegible: legible && ingredients.length > 0,
    ingredients,
    productName: str(raw.product_name),
    variant: str(raw.variant),
    brand: str(raw.brand),
    barcode: barcode && /^\d{8,14}$/.test(barcode) ? barcode : null,
    dishName: str(raw.dish_name),
    typicalConcerns: Array.isArray(raw.typical_concerns)
      ? raw.typical_concerns.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim())
      : [],
    notes: str(raw.notes),
    // True when nothing usable was established at all — the caller uses this
    // to pick a specific degraded ask instead of a generic apology.
    empty: false,
  };
}

// One vision call + a concurrent local decode. Returns the normalised
// extraction, or NULL on API failure (same contract as callClaude — the
// caller must handle null and must not write history or pending on it).
export async function identifyImage({ base64, mimeType, caption, system, env, ctx }) {
  const userText = caption
    ? `The user asked: "${caption}"\n\nReport everything visible in this photo using the report_scan tool.`
    : 'Report everything visible in this photo using the report_scan tool.';

  // Concurrent, not sequential: the decoder does not depend on the model and
  // must not add to time-to-verdict.
  const [raw, decoded] = await Promise.all([
    callClaudeStructured(
      [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mimeType, data: base64 } },
          { type: 'text', text: userText },
        ],
      }],
      system,
      env,
      SCAN_TOOL,
      1200,
      ctx
    ),
    decodeBarcodeFromImage(base64, mimeType).catch(() => null),
  ]);

  if (!raw) {
    // The model call failed. A locally decoded barcode is still a complete
    // identity on its own, so this is NOT necessarily a dead end.
    if (decoded) {
      return {
        kind: 'barcode', ingredientsLegible: false, ingredients: [],
        productName: null, variant: null, brand: null, barcode: decoded,
        dishName: null, typicalConcerns: [], notes: 'vision call failed', empty: false,
      };
    }
    return null;
  }

  const out = normalise(raw, decoded);
  out.empty = !out.ingredientsLegible && !out.productName && !out.barcode && !out.dishName;

  console.log(
    `[identify] kind=${out.kind} legible=${out.ingredientsLegible} ` +
    `ingredients=${out.ingredients.length} name="${out.productName || ''}" ` +
    `variant="${out.variant || ''}" ` +
    `barcode=${out.barcode || 'none'}${decoded ? ' (decoded)' : ''}` +
    (out.notes ? ` notes="${out.notes}"` : '')
  );

  return out;
}
