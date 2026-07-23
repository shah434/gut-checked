// ============================================
// off-lookup.js — OpenFoodFacts barcode lookup (F2, PRD P1-29f).
//
// A fast-path for branch B (product front, no ingredient list visible):
// when Claude also reads a legible barcode off the photo, try resolving
// ingredients from OpenFoodFacts (free, keyless, public) BEFORE falling
// back to the existing Brave web search. Brave stays fully in place as the
// fallback for everything this doesn't cover — no barcode visible, a
// checksum failure, an OpenFoodFacts miss, or a product-name mismatch all
// fall straight through to the unchanged Brave path.
//
// There's no barcode-decode capability in this codebase — the only way to
// get a UPC is Claude reading the digits off the photo, which risks a
// misread confidently fetching the WRONG product's data. Two safeguards:
// validateUpcChecksum (catches most misreads before any API call, for
// free) and productNamesRoughlyMatch (the caller cross-checks OFF's
// returned name against what Claude independently identified — a mismatch
// means discard the OFF result, not trust it).
// ============================================

import { fetchWithTimeout } from './utils.js';

// Standard UPC-A (12 digit) / EAN-13 (13 digit) check-digit algorithm.
// Alternating odd/even position weights (3 and 1, from the RIGHT, excluding
// the check digit itself) must sum to a multiple of 10. Rejects wrong-length
// or non-numeric input outright — a misread barcode is far more likely to
// fail this than to coincidentally produce a valid checksum.
export function validateUpcChecksum(digits) {
  if (typeof digits !== 'string' || !/^\d{12,13}$/.test(digits)) return false;
  const nums = digits.split('').map(Number);
  const checkDigit = nums.pop();
  let sum = 0;
  // Walk from the rightmost digit (excluding the check digit) inward,
  // alternating weight 3/1 starting with 3 on the digit adjacent to the
  // check digit — the standard GS1 algorithm, works identically for
  // 11-digit UPC-A and 12-digit EAN-13 bodies.
  for (let i = nums.length - 1, weight = 3; i >= 0; i--, weight = weight === 3 ? 1 : 3) {
    sum += nums[i] * weight;
  }
  const expected = (10 - (sum % 10)) % 10;
  return expected === checkDigit;
}

// Loose product-name cross-check: Claude's identification and OpenFoodFacts'
// listing routinely phrase the same product differently ("Parle-G Gold" vs
// "Parle-G Gold Biscuits", different capitalization/punctuation). Not an
// exact match — a meaningful word in common (length > 2, so "the"/"of"
// noise doesn't count) is enough; genuinely different products essentially
// never share one.
export function productNamesRoughlyMatch(a, b) {
  const words = (s) =>
    (s || '').toLowerCase().replace(/[^\w\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2);
  const aWords = new Set(words(a));
  const bWords = words(b);
  if (aWords.size === 0 || bWords.length === 0) return false;
  return bWords.some((w) => aWords.has(w));
}

const OFF_API = 'https://world.openfoodfacts.org/api/v2/product';
const OFF_SEARCH_API = 'https://world.openfoodfacts.org/cgi/search.pl';
const CACHE_TTL = 60 * 60 * 24 * 30; // 30 days — community cache; long enough to
// amortize repeat scans of the same product, short enough that a product a
// community member later corrects on OFF eventually refreshes here too.
const NAME_CACHE_TTL = 60 * 60 * 24 * 7; // 7 days — name search is a noisier
// match than an exact barcode, so a bad match self-corrects sooner.
const OFF_UA = 'AskSamtaIngredientBot/1.0 (+https://www.isitjain.us)'; // OFF's
// API usage policy asks for an identifying User-Agent on every request.

// Reduces OFF's ingredients_analysis_tags array (e.g. ["en:vegan",
// "en:vegetarian", "en:palm-oil-free"]) to a simple yes/no/maybe/unknown per
// axis. Used to corroborate (never solely decide) an uncertain ❓ verdict —
// item 2, uncertainty auto-lookup.
function analysisStatus(tags) {
  const t = tags || [];
  const has = (s) => t.includes(s);
  const vegan = has('en:vegan') ? 'yes' : has('en:non-vegan') ? 'no' : has('en:maybe-vegan') ? 'maybe' : 'unknown';
  const vegetarian = has('en:vegetarian') ? 'yes' : has('en:non-vegetarian') ? 'no' : has('en:maybe-vegetarian') ? 'maybe' : 'unknown';
  return { veganStatus: vegan, vegetarianStatus: vegetarian };
}

// Best-effort, same pattern as search.js's searchProductIngredients: any
// failure (network, non-200, missing fields) returns null and logs, never
// throws — a lookup miss just means the caller falls through to Brave.
export async function lookupByUpc(upc, env) {
  const cacheKey = `off:${upc}`;
  try {
    const cached = await env.KV.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch {}

  try {
    console.log('[off] lookupByUpc: querying', upc);
    const res = await fetch(
      `${OFF_API}/${upc}.json?fields=product_name,ingredients_text,ingredients_analysis_tags`,
      { headers: { 'User-Agent': OFF_UA } }
    );
    if (!res.ok) {
      console.log('[off] http_error status=', res.status);
      return null;
    }
    const data = await res.json();
    const productName = data?.product?.product_name;
    const ingredientsText = data?.product?.ingredients_text;
    if (!productName || !ingredientsText) {
      console.log('[off] miss upc=', upc, 'status=', data?.status);
      return null;
    }
    const result = { productName, ingredientsText, ...analysisStatus(data?.product?.ingredients_analysis_tags) };
    try {
      await env.KV.put(cacheKey, JSON.stringify(result), { expirationTtl: CACHE_TTL });
    } catch {}
    return result;
  } catch (err) {
    console.log('[off] lookupByUpc error:', err.message);
    return null;
  }
}

// Name-based fallback for item 2 (uncertainty auto-lookup) when there's no
// barcode to key off — only used for products already flagged CODE-side as
// having no other hard violation, so this never needs to identify a product
// with barcode-level certainty; productNamesRoughlyMatch just needs to rule
// out "the top search hit is a different product entirely". A short 2s
// budget keeps a slow/unresponsive OFF search from delaying time-to-verdict.
export async function lookupByName(productName, env) {
  if (!productName) return null;
  const cacheKey = `off:name:${productName.toLowerCase().trim()}`;
  try {
    const cached = await env.KV.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch {}

  try {
    console.log('[off] lookupByName: searching', productName);
    const query = encodeURIComponent(productName);
    const res = await fetchWithTimeout(
      `${OFF_SEARCH_API}?search_terms=${query}&json=1&page_size=5&fields=product_name,ingredients_analysis_tags`,
      { headers: { 'User-Agent': OFF_UA } },
      2000
    );
    if (!res.ok) {
      console.log('[off] search_http_error status=', res.status);
      return null;
    }
    const data = await res.json();
    const products = data?.products || [];
    const match = products.find((p) => productNamesRoughlyMatch(productName, p.product_name));
    if (!match) {
      console.log('[off] search_miss name=', productName, 'candidates=', products.length);
      return null;
    }
    const result = { productName: match.product_name, ...analysisStatus(match.ingredients_analysis_tags) };
    try {
      await env.KV.put(cacheKey, JSON.stringify(result), { expirationTtl: NAME_CACHE_TTL });
    } catch {}
    return result;
  } catch (err) {
    console.log('[off] lookupByName error:', err.message);
    return null;
  }
}

// The single entry point rebuild-food.js calls for item 2. Upgrade-only by
// design (see the auto-lookup scoping decision): returns 'safe' when OFF
// corroborates the axis in question, otherwise null — NEVER a stronger
// signal than that, so a noisy name match can only fail to help, not
// introduce a false ❌ that wasn't already in our own tagging.
export async function resolveUncertainVeganStatus({ productName, upc, category, env }) {
  const axis = category === 'vegan' ? 'veganStatus' : 'vegetarianStatus';
  let data = null;
  if (upc) data = await lookupByUpc(upc, env); // cache-hit in practice — same upc already fetched this request
  if (!data || data[axis] === 'unknown') {
    const byName = await lookupByName(productName, env);
    if (byName) data = byName;
  }
  return data && data[axis] === 'yes' ? 'safe' : null;
}
