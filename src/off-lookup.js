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
const CACHE_TTL = 60 * 60 * 24 * 30; // 30 days — community cache; long enough to
// amortize repeat scans of the same product, short enough that a product a
// community member later corrects on OFF eventually refreshes here too.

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
    const res = await fetch(`${OFF_API}/${upc}.json?fields=product_name,ingredients_text`);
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
    const result = { productName, ingredientsText };
    try {
      await env.KV.put(cacheKey, JSON.stringify(result), { expirationTtl: CACHE_TTL });
    } catch {}
    return result;
  } catch (err) {
    console.log('[off] lookupByUpc error:', err.message);
    return null;
  }
}
