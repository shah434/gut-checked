// usda-lookup.js — USDA FoodData Central, Branded Foods (2026-08-09).
//
// WHY this exists, when OpenFoodFacts already does: OFF is community-
// contributed and skews European. A live example that motivated this file —
// Skittles — has a US OFF record that is a bare STUB: name and brand, no
// ingredients at all, so OFF-by-name matched and returned nothing usable, and
// the scan fell to Brave marketing copy. USDA's Branded Foods set is FDA label
// data for US products, which is exactly this product's market, and it carries
// the full ingredient string.
//
// RANKING (rebuild-food.js): USDA sits ABOVE Brave and BELOW OpenFoodFacts on
// both keys. OFF first is a deliberate call, not alphabetical: OFF exposes an
// English-vs-contributor-language split (englishIngredientsText) that USDA's
// single `ingredients` field does not, and OFF's `ingredients_analysis_tags`
// feed the vegan/vegetarian corroboration path. USDA is the stronger US
// INGREDIENT source but the weaker STRUCTURED one, so it backs OFF up rather
// than leading.
//
// THE GATE IS THE SAME STRICT ONE. productNamesExactlyMatch, unchanged and
// reused, not a looser USDA-specific variant. That is a safety decision, not
// laziness: USDA's top hit for "Skittles" is a Skittles ENERGY DRINK from a
// different manufacturer with entirely different ingredients, and only a gate
// that refuses a brand-only match keeps that off a verdict. The known cost is
// that USDA's terse descriptions ("SKITTLES, ORIGINAL BITE SIZE CANDIES")
// rarely share a significant-token SET with a package front ("Skittles
// Original Fruity Candy"), so USDA-BY-NAME will often decline. That is
// acceptable and instrumented: lookup_source records usda_upc vs usda_name vs
// brave, and the by-UPC path (exact key, no name gap) is where USDA earns its
// place until a barcode decoder makes UPCs common. See MEMORY.md §7h.
//
// All functions are best-effort: any failure — missing key, HTTP error,
// network throw, no match — returns null, and rebuild-food.js falls through to
// the next rank. USDA problems must never surface to a user as a broken scan.

import { productNamesExactlyMatch, buildSearchQueries } from './off-lookup.js';

const USDA_SEARCH = 'https://api.nal.usda.gov/fdc/v1/foods/search';
const USDA_BY_UPC = 'https://api.nal.usda.gov/fdc/v1/foods/search'; // same endpoint, UPC as query
const USDA_TIMEOUT_MS = 2500;
const USDA_CACHE_TTL = 60 * 60 * 24 * 30; // 30 days — FDA label data is stable

// Same contract as OFF_CACHE_VERSION in off-lookup.js — bump when the SHAPE of
// a cached result changes (a new field read off the USDA record, a renamed or
// derived key), so pre-change entries age out unread rather than being misread
// under new code. Added here preventively on 2026-08-11, the day the identical
// un-versioned OFF cache was found serving records with no `brands` key for a
// month after `brands` started being read — the code was correct and the data
// was old, which is invisible without this.
const USDA_CACHE_VERSION = 'v1';

function usdaKey(env) {
  const k = env?.USDA_API_KEY;
  return typeof k === 'string' && k.trim() ? k.trim() : null;
}

async function fetchJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), USDA_TIMEOUT_MS);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) {
      console.log(`[usda] http status=${r.status}`);
      return null;
    }
    return await r.json();
  } catch (err) {
    console.log(`[usda] fetch_error ${err.name === 'AbortError' ? 'timeout' : err.message}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// USDA's `ingredients` string is upper-case FDA label text, e.g.
//   "MADE OF: SUGAR, CORN SYRUP, HYDROGENATED PALM KERNEL OIL; LESS THAN 2% OF: ..."
// The splitter downstream already handles the "; LESS THAN 2% OF:" header and
// the semicolon separator, so this only trims and rejects the empty string —
// no cleaning that would change what the splitter sees.
function ingredientsOf(food) {
  const s = food?.ingredients;
  return typeof s === 'string' && s.trim() ? s.trim() : null;
}

// USDA describes a product's identity across three fields; `brandName` is the
// closest to OFF's `brands` and is what the gate should see. brandOwner is the
// legal manufacturer ("Wm. Wrigley Jr. Company"), which a package front never
// prints, so passing it to a brand-token gate would only ever fail to match.
function brandOf(food) {
  return food?.brandName || food?.brandOwner || '';
}

// A drink, so claims-vs-reality uses the per-100ml DRINK thresholds. USDA
// gives a serving unit; ml (or the ISO "MLT") means a liquid.
function isLiquidUsda(food) {
  return /^(ml|mlt)$/i.test(food?.servingSizeUnit || '');
}

// UPC path: the exact one, and the reason USDA is worth having before a
// barcode decoder exists to feed it broadly. No name gate — a UPC IS the
// identity, same reasoning as OFF's lookupByUpc on a barcode-only photo.
export async function lookupUsdaByUpc(upc, env) {
  const key = usdaKey(env);
  if (!key || !upc) return null;
  const cacheKey = `usda:${USDA_CACHE_VERSION}:upc:${upc}`;
  try {
    const cached = await env.KV.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch {}

  const url = `${USDA_BY_UPC}?api_key=${key}&query=${encodeURIComponent(upc)}`
    + `&dataType=Branded&pageSize=5`;
  const data = await fetchJson(url);
  const foods = data?.foods || [];
  // The query matches the UPC as a search term, so confirm the returned record
  // actually carries it — a search can rank a near-miss first.
  const match = foods.find((f) => String(f.gtinUpc || '').replace(/^0+/, '') === String(upc).replace(/^0+/, '') && ingredientsOf(f))
    || null;
  if (!match) {
    console.log(`[usda] upc_miss upc=${upc} candidates=${foods.length}`);
    return null;
  }
  const result = { productName: match.description || null, brand: brandOf(match) || null, ingredientsText: ingredientsOf(match), code: match.gtinUpc || upc, nutriments: match.foodNutrients || null, isLiquid: isLiquidUsda(match) };
  try { await env.KV.put(cacheKey, JSON.stringify(result), { expirationTtl: USDA_CACHE_TTL }); } catch {}
  console.log(`[usda] upc_hit upc=${upc} desc="${match.description}"`);
  return result;
}

// Name path: same strict gate as OFF, same query builder, so the two sources
// cannot disagree about what "a confident name match" means. See the header
// for why this often declines and why that is acceptable.
export async function lookupUsdaByName(productName, env, variant = null) {
  const key = usdaKey(env);
  if (!key || !productName) return null;
  const cacheKey = `usda:${USDA_CACHE_VERSION}:name:${productName.toLowerCase().trim()}`;
  try {
    const cached = await env.KV.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch {}

  const queries = buildSearchQueries(productName, variant);
  const gate = (f) => ingredientsOf(f) && productNamesExactlyMatch(productName, f.description, brandOf(f), variant);
  // Same variant diagnostic as off-lookup.js's lookupIngredientsByName — see
  // that comment. gateNoVariant is checked on every query's results, same as
  // the real gate, so the two stay comparable.
  const gateNoVariant = (f) => ingredientsOf(f) && productNamesExactlyMatch(productName, f.description, brandOf(f), null);

  let match = null;
  let withoutVariantMiss = null;
  for (const q of queries) {
    const url = `${USDA_SEARCH}?api_key=${key}&query=${encodeURIComponent(q)}`
      + `&dataType=Branded&pageSize=10`;
    const data = await fetchJson(url);
    const foods = data?.foods || [];
    match = foods.find(gate) || null;
    if (match) break;
    if (variant && !withoutVariantMiss) withoutVariantMiss = foods.find(gateNoVariant) || null;
  }
  if (!match) {
    if (withoutVariantMiss) {
      console.log(
        `[usda] variant_would_have_matched name="${productName}" variant="${variant}" ` +
        `alt_match="${withoutVariantMiss.description}"`
      );
    }
    console.log(`[usda] name_miss name="${productName}"`);
    return null;
  }
  const result = { productName: match.description || null, brand: brandOf(match) || null, ingredientsText: ingredientsOf(match), code: match.gtinUpc || null, nutriments: match.foodNutrients || null, isLiquid: isLiquidUsda(match) };
  try { await env.KV.put(cacheKey, JSON.stringify(result), { expirationTtl: USDA_CACHE_TTL }); } catch {}
  console.log(`[usda] name_hit name="${productName}" matched="${match.description}"`);
  return result;
}
