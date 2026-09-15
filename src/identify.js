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
import { decodeBarcodeWithVariants, decodeBarcodeCropped } from './barcode-decode.js';
import { normalizeBbox } from './image-quality.js';

// ── Why these two calls carry their OWN tiny system prompt ──────────────────
// Both calls used to be handed buildSystemPrompt()'s full output — ~7,600
// tokens of CORE_IDENTITY, community rules and every USE_CASE block. Neither
// can use any of it: `tool_choice` forces a single tool call, so no prose is
// generated, and the verdict is computed in code by evaluateVerdict from the
// tags these calls return. The rulebook was being shipped and ignored.
//
// The real cost was not the tokens, it was the CACHE. Anthropic's cache
// prefix is tools -> system -> messages, so the `tools` array sits AHEAD of
// the cached system block. Three different tools values meant three separate
// cached copies of the same 7,600-token block:
//
//   callClaude          (no tools)      <- the text journeys
//   callClaudeStructured + SCAN_TOOL    <- identifyImage
//   callClaudeStructured + INGREDIENTS_TOOL <- extractIngredientsFromLookup
//
// Each copy is written at the 2x premium (~$0.0176) and expires on its own 1h
// TTL, so a quiet hour meant the next scan paid to rebuild two of them —
// roughly 5x the steady-state cost of a scan. Giving the structured calls a
// ~120-token system of their own collapses this to ONE cached prefix (the
// text path), and these two calls stop paying cache writes altogether.
//
// Nothing profile-specific belongs here on purpose: these calls only report
// what is physically visible. Who the user is, and what that makes safe, is
// decided later in code.
const EXTRACTION_SYSTEM =
  'You extract facts from food packaging. You never judge whether a food is '
  + 'safe, suitable, healthy, or permitted for anyone — a separate system does '
  + 'that from what you report. Report only what is actually present. Omit any '
  + 'field you are unsure of: an omitted field is handled gracefully, a guessed '
  + 'one becomes a confident wrong answer about food someone is about to eat. '
  + 'Keep Indian ingredient names exactly as printed (maida, sooji, kaju, khoya, hing).';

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
          'is true. Omit entirely otherwise — never infer a typical recipe here. ' +
          // Both rules below used to live in prompts.js (USE_CASE_LABEL_SCAN) and
          // reached this call only as a side effect of it being sent the whole
          // system prompt. They are stated HERE now, because they are extraction
          // rules — what to report — not evaluation rules, and this call no
          // longer receives that prompt. See EXTRACTION_SYSTEM above.
          'Keep a compound ingredient WHOLE, with its parenthetical contents intact: report ' +
          '"Vegetable Extracts (spinach, beet, shiitake mushroom)", never just "Vegetable Extracts". ' +
          'A forbidden sub-component hidden inside the brackets is exactly what the downstream ' +
          'check is looking for, and it cannot find what you did not transcribe. ' +
          'ALSO report any allergy advisory sentence — but ONLY if one is actually printed on ' +
          'THIS label. Worded exactly as printed, e.g. a sentence starting "May contain..." or ' +
          '"Made in a facility that also processes...". Never invent or assume one: most labels ' +
          'carry no such sentence at all, and reporting one that is not really there is worse than ' +
          'omitting it, the same way a guessed ingredient would be. These are not ingredients, but ' +
          'they are treated as one here on purpose: for someone with a declared allergy they decide ' +
          'the answer.',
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
      // coverage.insufficient (2026-08-16, INGREDIENT_ENGINE_SPEC.md) —
      // distinct from ingredients_legible, which is binary and already
      // conservative ("when in doubt, false") for genuinely UNREADABLE text.
      // This is the middle case: a real list WAS read (ingredients_legible
      // is true), but there is reason to think it might not be the WHOLE
      // list — likely the dominant real-world failure mode (a photo that
      // doesn't capture the full panel), not a data-quality issue. Only
      // meaningful when ingredients_legible is true; omit or ignore
      // otherwise.
      panel_possibly_incomplete: {
        type: 'boolean',
        description:
          'True if the ingredient panel looked cut off, curved out of frame, continued past ' +
          'what is visible, or otherwise suggested MORE ingredients exist beyond what you ' +
          'transcribed — even though what you DID read was legible enough to report. ' +
          'False when the panel\'s natural end (a period, a closing bracket, "Contains:" or ' +
          'similar) is visible and nothing suggests more follows. Only meaningful when ' +
          'ingredients_legible is true. When in doubt, true — a confident verdict from a ' +
          'partial list is the failure this exists to prevent.',
      },
      // Completeness here is a safety property, not a nicety. Staging
      // 2026-07-26: the same bar was read as "88 Acres Cookies & Cream Real
      // Food Seed & Oat Bar" on one scan and "88 Acres Seed Bar" on the next.
      // The shortened read dropped the flavour, and the database lookup then
      // matched a generic seed-and-oat bar — a different recipe with a
      // different allergen profile.
      // Added 2026-08-16 (INGREDIENT_ENGINE_SPEC.md build step 8a, vision
      // follow-up) — narrow and deliberate, NOT a request to transcribe the
      // whole panel a second time. The mandatory "Contains:" line is a legal
      // allergen declaration distinct from the ingredient LIST above (which
      // already separately captures "May contain..." advisory sentences) —
      // it needs its own field because it feeds a different, higher-
      // confidence parser (parseContainsStatement) than the ingredient
      // array's own per-item `tag` guesses do.
      contains_statement_text: {
        type: 'string',
        description:
          'If a "Contains:" allergen declaration is ACTUALLY VISIBLE on THIS panel, copy it ' +
          'verbatim, including the word "Contains". Omit this field entirely otherwise — most ' +
          'products carry no such line at all, and inventing or assuming one is worse than leaving ' +
          'it out, the same way a guessed ingredient would be. Do NOT include a "may contain..." ' +
          'precautionary sentence here — those go in allergy_advisory_text below, worded as ' +
          'printed.',
      },
      // allergy_advisory_text (2026-09-14, TEST_PLAN_SCAN.md P1). The
      // PRECAUTIONARY sentence gets its own slot, for the same reason
      // contains_statement_text has one: a dedicated field is answered, a
      // clause buried in another field's description is not.
      //
      // The ingredients array above has asked for this sentence since build
      // step 8, and the model does supply it there — sometimes. Live, staging,
      // 3/3 on a sharp crop of IMG_6044.JPG with no barcode in frame: all 19
      // ingredients came back in order with brackets intact, and
      // contains_statement_text correctly held "CONTAINS WHEAT AND SOY." —
      // while the paragraph two lines below it, "This product is made in a
      // facility that processes foods containing wheat, milk, soy, TREE NUTS,
      // sesame...", was returned in NEITHER field. A tree-nut-allergic user
      // got "fits your rules". The panel was read almost perfectly; the
      // advisory simply was not reported.
      //
      // That is a prompt-shaped failure, and P1's own write-up called the
      // trap: "a prompt instruction that is already there and already ignored
      // is not a fix." What demonstrably DOES work on this same call is a
      // named field of its own — contains_statement_text is filled correctly
      // and consistently, including (on the Vosges bar, P4) with an advisory
      // sentence the model chose to put there unasked.
      //
      // Copy it VERBATIM, exclusion sentences included: deciding what an
      // advisory means is stripExclusionClauses' job (watchlist.js), in code,
      // where it is testable. Never ask the model to judge.
      allergy_advisory_text: {
        type: 'string',
        description:
          'If a PRECAUTIONARY allergy sentence is ACTUALLY PRINTED on this label, copy the whole ' +
          'thing verbatim — every sentence of it, including any sentence saying which allergens ' +
          'are NOT used. These are the sentences about what the food may have picked up rather ' +
          'than what is in the recipe, and they are worded many ways: "May contain...", "Made in ' +
          'a facility that also processes...", "Processed on shared equipment with...", ' +
          '"Individuals with Food Allergies: ...". Report it wherever it appears on the label, ' +
          'including under a heading of its own, and even when it sits well below the ingredient ' +
          'list. This is SEPARATE from contains_statement_text, which is for the legal ' +
          '"Contains: X, Y" declaration of what IS in the product. A label may carry both, one, ' +
          'or neither — when it carries both, fill in both. Omit this field entirely if no such ' +
          'sentence is printed: most labels carry none, and inventing one is worse than leaving ' +
          'it out, exactly as for a guessed ingredient.',
      },
      product_name: {
        type: 'string',
        description:
          'The COMPLETE product name exactly as printed on the package, word for word. ' +
          'Include the flavour, variety, edition and any qualifier ("Dark Chocolate Sea Salt", ' +
          '"No Onion No Garlic", "Unsweetened"). Do NOT shorten, summarise, or drop words to ' +
          'make it tidier — a missing flavour word causes the wrong product to be looked up. ' +
          'Provide ONLY when an actual product/brand name is printed and visible. ' +
          // Hardened 2026-08-11 from a live miss: a Canadian juice bottle's
          // ingredient PANEL was photographed with no name anywhere in frame,
          // and "Provide whenever any packaging is visible" (the panel itself
          // counts as packaging) pushed this field to report
          // "Concentrated Fruit Juices (Grape, Pear, Apple, Cranberry)" —
          // which is ingredient #2 off the list, not a name. A wrong name here
          // does real damage downstream: it becomes the verdict header, and on
          // branch B it is the ONLY signal the by-name lookup ranks key off —
          // an invented name sends the lookup chain after a product that does
          // not exist.
          'An ingredients panel with NO name/brand printed on it is not packaging for this ' +
          'purpose — omit the field rather than construct a name from the ingredient list or ' +
          'the product category. Omitting is always correct when unsure; a wrong name here ' +
          'both misleads the person reading the verdict and sends the lookup after the wrong ' +
          'product entirely. ' +
          // Hardened 2026-08-14 from a live miss: a Culture Pop can's product_name
          // came back "Organic Juice Blend" — the opening words of its OWN
          // ingredients list ("Organic juice blend from concentrate (white grape,
          // orange...)"), not a name printed on the front. The rule above already
          // said not to construct a name from the ingredient list; this failed
          // anyway because the text LOOKED like packaging copy rather than an
          // obvious ingredient. The test that actually catches it: check what the
          // phrase is followed by. Text immediately followed by "from concentrate",
          // an ingredient in parentheses, or a comma-separated list of foods is
          // ingredient-list wording, wherever on the package it appears — never a
          // product name, no matter how name-like it reads in isolation.
          'A phrase that LOOKS like a name is still ingredient-list text, not a name, if what ' +
          'follows it is "from concentrate", a parenthetical list of foods, or a comma-separated ' +
          'list of foods — "Organic Juice Blend" followed by "from concentrate (white grape, ' +
          'orange, lime...)" is the ingredients list, not the product name, even though it reads ' +
          'like one on its own. ' +
          // Same live miss as `variant` below: back-of-can photo, front label
          // out of frame, four scans of ONE can produced four different names.
          // Reporting the brand alone is the correct answer there — it is the
          // part that was actually legible, and the barcode fills in the rest.
          'Report only the words you can actually READ. Never complete a partly visible name from ' +
          'sideways, cut-off or curving-away text, and never add a flavour you inferred rather ' +
          'than read. If only the brand is legible, report just the brand.',
      },
      variant: {
        type: 'string',
        description:
          'The flavour or variety words ON THEIR OWN, if the product has one — ' +
          '"Cookies & Cream", "Masala", "Dark Chocolate Sea Salt", "Unsweetened". ' +
          'This is used to reject a lookup that matches a different flavour of the same product. ' +
          // Rewritten 2026-08-14 from a live miss. This previously read "Omit
          // ONLY when the product genuinely has no flavour or variety
          // designation" — which gave no permission to omit a flavour that
          // EXISTS but is not readable, and so instructed the model to supply
          // one regardless. A Culture Pop can photographed from the BACK (front
          // label curving out of frame) was scanned four times and produced
          // four different invented flavours: "slightly sweet", "Sparkling
          // Ginger", "Spicy Turmeric", "Fire Tart Sparkling Guess". The real
          // flavour was Orange Mango & Lime, printed on the front, never in
          // frame. Two of those were assembled out of the INGREDIENTS (chili
          // powder, mango) and the partial sideways letters of the wrapped
          // front label.
          'Omit this field whenever you cannot actually READ the flavour words off the package — ' +
          'including when the front label is angled away, cut off, curving out of frame, or only ' +
          'partly visible. A product that clearly HAS a flavour whose name you cannot read is an ' +
          'omission, not a guess: never assemble a flavour out of partially visible letters, and ' +
          'never infer one from the ingredients list (chili powder and mango in the ingredients do ' +
          'not make the flavour "Spicy Mango"). An omitted flavour is handled correctly downstream; ' +
          'an invented one names a DIFFERENT product than the one in the photo.',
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
      // A2 (SPEC_SCAN_IMPROVEMENTS 2026-08-20): the barcode's LOCATION, used to
      // crop + upscale + re-decode when the local decoder missed on the full
      // frame. Normalized 0-1 fractions of the image, deliberately — Claude
      // resizes images internally, and pixel coordinates would be relative to
      // ITS resized copy, not the original we crop. The decoder's measured
      // limit is ~200px absolute barcode width, so this only rescues a symbol
      // that is small-in-frame but still resolvable — never sub-130px. Omit
      // when no barcode is visible or the location is uncertain: a wrong crop
      // is just a second miss, but a missing field must not gate anything.
      barcode_bbox: {
        type: 'object',
        description:
          'The bounding box of the barcode, ONLY if a barcode is clearly visible and its location is certain: ' +
          'an object {x, y, w, h} where x,y are the top-left corner and w,h the width and height, ' +
          'each as a fraction of the image (0 to 1). Omit entirely if no barcode is present or its position is uncertain.',
        properties: {
          x: { type: 'number', description: 'left edge as a fraction of image width (0-1)' },
          y: { type: 'number', description: 'top edge as a fraction of image height (0-1)' },
          w: { type: 'number', description: 'width as a fraction of image width (0-1)' },
          h: { type: 'number', description: 'height as a fraction of image height (0-1)' },
        },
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
        description:
          'Every ingredient, in listed order. Provide only when ingredients_found. ' +
          // Same two extraction rules as SCAN_TOOL, and for the same reason —
          // both calls feed retagAgainstWatchlist, which can only tag text it
          // is actually given.
          'Keep a compound ingredient WHOLE, with its parenthetical contents intact ' +
          '("Natural Flavors (chicken, celery)", never just "Natural Flavors"). ' +
          'ALSO report any allergy advisory sentence as its own entry, worded as it appears ' +
          '("May contain peanuts", "Made on shared equipment with tree nuts").',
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

// ── Ingredient-tag cache (2026-08-20, latency: skip the ~2.2s extract call) ─
// extractIngredientsFromLookup labels the SAME ingredient text on every scan —
// a second Haiku call after the vision call, seen running even on verdict-cache
// hits. The tags are deterministic given the text (temperature 0, fixed model,
// prompt: "use ONLY what appears above"), and retagAgainstWatchlist re-applies
// the dictionary afterward anyway, so caching the labeled result keyed on the
// EXACT text is safe. Bump TAGS_CACHE_VERSION when INGREDIENTS_TOOL /
// EXTRACTION_SYSTEM / MODEL changes, or cached tags go stale (same convention
// as verdict-cache.js's CACHE_SCHEMA_VERSION).
const TAGS_CACHE_VERSION = 'v1';
// 30d — matches the OFF/USDA record caches. A reformulation changes the text,
// which changes the key; it never needs early invalidation.
const TAGS_CACHE_TTL = 60 * 60 * 24 * 30;

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function tagsCacheKey(snippets) {
  return `ingtags:${TAGS_CACHE_VERSION}:${await sha256Hex(snippets)}`;
}

// Returns { productName, ingredients } — ingredients is [] when nothing
// reliable was found, which the caller must treat as "ask the user", never as
// "no concerning ingredients". NULL on API failure.
//
// Cached by the exact ingredient text (see above). Fail-open both ways: a
// cache read/write error or a miss just means the Claude call runs, exactly as
// before these lines existed. On a hit the object is a fresh JSON.parse copy,
// so callers that mutate `extracted.ingredients` (the model-veto override) are
// never mutating shared cache state.
export async function extractIngredientsFromLookup({ productName, snippets, env, ctx }) {
  let cacheKey = null;
  if (env?.KV && typeof snippets === 'string' && snippets) {
    try {
      cacheKey = await tagsCacheKey(snippets);
      const cached = await env.KV.get(cacheKey);
      if (cached) {
        console.log(`[extract] cache_hit`);
        return JSON.parse(cached);
      }
    } catch (err) {
      console.log(`[extract] cache_error err=${err.message}`);
    }
  }

  const raw = await callClaudeStructured(
    [{
      role: 'user',
      content:
        `Lookup results for "${productName}":\n\n${snippets}\n\n` +
        `Report this product's ingredients using the report_ingredients tool. ` +
        `Use ONLY what appears above — do not add ingredients from your own knowledge of this product.`,
    }],
    EXTRACTION_SYSTEM,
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

  const result = {
    productName: typeof raw.product_name === 'string' && raw.product_name.trim()
      ? raw.product_name.trim()
      : null,
    ingredients,
  };

  // Write-back, best-effort — a failed write just means the next scan pays
  // the Claude call again. Never cache a null result (that means API failure,
  // not "no ingredients" — the caller treats null as retry-worthy).
  if (cacheKey) {
    try {
      await env.KV.put(cacheKey, JSON.stringify(result), { expirationTtl: TAGS_CACHE_TTL });
    } catch (err) {
      console.log(`[extract] cache_write_error err=${err.message}`);
    }
  }

  return result;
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
  // A3 (SPEC_SCAN_IMPROVEMENTS 2026-08-20): primary option set first, then the
  // bounded rescue ladder (binarizer / add-on / downscale) on a clean miss.
  return decodeBarcodeWithVariants(base64);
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

  // Belt-and-suspenders on top of product_name's own prompt hardening
  // (2026-08-11 juice-bottle miss, 2026-08-14 Culture Pop miss — both
  // documented on that field above): a THIRD live miss (2026-08-17, Late
  // July corn chips, back-of-bag photo with no front name in frame) got past
  // both rounds by not copying the ingredient list verbatim — it read
  // "ORGANIC WHOLE GROUND CORN, ORGANIC VEGETABLE OIL..." and reported the
  // name as "Organic Whole Ground Corn Snack", one invented word past the
  // first ingredient's own text, which sidesteps a prompt instruction phrased
  // around exact copying. Prompting alone has now failed this exact shape
  // three times; this is a code-level net for the same signal, not a
  // replacement for it — the case where a product's real printed name
  // legitimately opens with its first ingredient's words (rare) is an
  // acceptable miss against the alternative, per this field's own rule:
  // "Omitting is always correct when unsure."
  const rawProductName = str(raw.product_name);
  const firstIngredientName = ingredients[0]?.name?.toLowerCase().replace(/\s+/g, ' ').trim() || null;
  const normalizedName = rawProductName?.toLowerCase().replace(/\s+/g, ' ').trim() || null;
  const nameIsIngredientDerived = !!(firstIngredientName && normalizedName
    && (normalizedName === firstIngredientName || normalizedName.startsWith(`${firstIngredientName} `)));
  if (nameIsIngredientDerived) {
    console.log(`[identify] name_rejected_ingredient_derived name="${rawProductName}" first_ingredient="${ingredients[0].name}"`);
  }

  return {
    kind: str(raw.kind) || 'unclear',
    ingredientsLegible: legible && ingredients.length > 0,
    ingredients,
    // Only meaningful alongside a legible read — an illegible panel already
    // routes to branch B via a different mechanism, not this flag.
    panelIncomplete: legible && ingredients.length > 0 && raw.panel_possibly_incomplete === true,
    // See allergy_advisory_text in SCAN_TOOL. NOT gated on `legible`: the
    // advisory is a separate sentence from the ingredient list and stays true
    // when the list itself could not be transcribed — the same reasoning
    // contains-statement.js's header gives for not gating that parser on the
    // splitter.
    allergyAdvisoryText: str(raw.allergy_advisory_text),
    productName: nameIsIngredientDerived ? null : rawProductName,
    variant: str(raw.variant),
    brand: str(raw.brand),
    barcode: barcode && /^\d{8,14}$/.test(barcode) ? barcode : null,
    containsStatementText: str(raw.contains_statement_text),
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
// `onBarcode` (optional) is called the MOMENT the local decode succeeds,
// which is typically ~200ms in — roughly four seconds before the vision call
// it runs alongside comes back. Both were already concurrent, but Promise.all
// meant the decoded barcode sat idle until the slower half finished, so the
// database lookup it enables could not start until then either. Handing the
// barcode out early lets the caller overlap that lookup with the vision call
// instead of queueing behind it (see rebuild-food.js).
//
// It is a notification, not a control point: the returned `barcode` field is
// still the authority, the callback's return value is ignored, and a throwing
// callback cannot break the scan.
// secondImage (2026-08-16, coverage.insufficient follow-up build) — when the
// FIRST photo of a label came back panel_possibly_incomplete, the caller can
// hold that photo and combine it with a follow-up one into ONE call here,
// rather than two separate reads stitched together in code. Anthropic's own
// guidance: multiple images in one request are read as an ordered sequence
// and are cheaper AND more accurate than one call per image — exactly the
// property a label split across two photos needs (an ingredient whose name
// is cut across the boundary reads correctly in one pass, not two halves
// tagged separately). Images are ordered first-photo-then-second, images
// before text (Anthropic's own placement guidance).
//
// Barcode decode runs on the FIRST image only — deliberate scope limit, not
// an oversight: the second photo exists specifically to capture MORE of the
// ingredient panel, not a new barcode, and decoding both would race two
// results against each other for no expected benefit.
export async function identifyImage({ base64, mimeType, caption, env, ctx, onBarcode = null, secondImage = null }) {
  const baseInstruction = secondImage
    ? 'These are TWO photos of the SAME product\'s ingredient label — the first photo did not capture the ' +
      'whole panel, so read both together as ONE continuous list, in the order given. Report everything ' +
      'visible across both photos using the report_scan tool.'
    : 'Report everything visible in this photo using the report_scan tool.';
  const userText = caption ? `The user asked: "${caption}"\n\n${baseInstruction}` : baseInstruction;

  // Concurrent, not sequential: the decoder does not depend on the model and
  // must not add to time-to-verdict.
  const decodePromise = decodeBarcodeFromImage(base64, mimeType)
    .catch(() => null)
    .then((d) => {
      if (d && onBarcode) {
        try { onBarcode(d); } catch (err) {
          console.log(`[identify] on_barcode_error err=${err.message}`);
        }
      }
      return d;
    });

  const imageBlocks = [{ type: 'image', source: { type: 'base64', media_type: mimeType, data: base64 } }];
  if (secondImage?.base64) {
    imageBlocks.push({
      type: 'image',
      source: { type: 'base64', media_type: secondImage.mimeType, data: secondImage.base64 },
    });
  }

  const [raw, primaryDecoded] = await Promise.all([
    callClaudeStructured(
      [{
        role: 'user',
        content: [...imageBlocks, { type: 'text', text: userText }],
      }],
      EXTRACTION_SYSTEM,
      env,
      SCAN_TOOL,
      1200,
      ctx
    ),
    decodePromise,
  ]);

  if (!raw) {
    // The model call failed. A locally decoded barcode is still a complete
    // identity on its own, so this is NOT necessarily a dead end.
    if (primaryDecoded) {
      return {
        kind: 'barcode', ingredientsLegible: false, ingredients: [],
        productName: null, variant: null, brand: null, barcode: primaryDecoded,
        containsStatementText: null, allergyAdvisoryText: null,
        dishName: null, typicalConcerns: [], notes: 'vision call failed', empty: false,
      };
    }
    return null;
  }

  // A2 (SPEC_SCAN_IMPROVEMENTS 2026-08-20): the full-frame decode (with the A3
  // ladder) missed, but the model located the barcode. Crop + upscale + sharpen
  // that region and re-decode — the only chance a small-in-frame symbol has.
  // Runs AFTER the vision call (the bbox comes from the model) and only on a
  // miss, so the ~300-500ms jpeg-decode cost is bounded and off the common
  // path. A wrong crop is just a second miss; the same ambiguity/checksum gates
  // apply downstream either way. onBarcode fires here too so the speculative
  // lookup overlaps the caller's downstream work, same as the primary decode.
  let decoded = primaryDecoded;
  const bbox = normalizeBbox(raw.barcode_bbox);
  if (!decoded && bbox) {
    decoded = await decodeBarcodeCropped(base64, bbox);
    if (decoded && onBarcode) {
      try { onBarcode(decoded); } catch (err) {
        console.log(`[identify] on_barcode_error err=${err.message}`);
      }
    }
  }

  const out = normalise(raw, decoded);
  out.empty = !out.ingredientsLegible && !out.productName && !out.barcode && !out.dishName;

  console.log(
    `[identify] kind=${out.kind} legible=${out.ingredientsLegible} ` +
    `ingredients=${out.ingredients.length} name="${out.productName || ''}" ` +
    `variant="${out.variant || ''}" ` +
    `barcode=${out.barcode || 'none'}${decoded ? ' (decoded)' : ''}` +
    (out.allergyAdvisoryText ? ' advisory=yes' : '') +
    (out.notes ? ` notes="${out.notes}"` : '')
  );

  return out;
}
