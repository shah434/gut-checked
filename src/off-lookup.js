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

// Standard EAN-8 (8) / UPC-A (12) / EAN-13 (13) check-digit algorithm.
// Alternating odd/even position weights (3 and 1, from the RIGHT, excluding
// the check digit itself) must sum to a multiple of 10. Rejects wrong-length
// or non-numeric input outright — a misread barcode is far more likely to
// fail this than to coincidentally produce a valid checksum.
//
// EAN-8 added 2026-08-10, when the wasm decoder (barcode-decode.js) started
// reading symbols this gate had never been handed before. A Trader Joe's
// peanut butter jar decoded cleanly to 00014892 — a VALID EAN-8, confirmed
// present in OpenFoodFacts — and was thrown away here as `checksum_failed`
// purely for being 8 digits long. The length list was written when the only
// barcode source was a vision model transcribing digits, which effectively
// never produced a short code.
//
// The loop below is already length-agnostic: it walks right-to-left from the
// digit adjacent to the check digit, so the same code validates 7-, 11- and
// 12-digit bodies without a special case. Only the length gate needed to change.
export function validateUpcChecksum(digits) {
  if (typeof digits !== 'string' || !/^(\d{8}|\d{12,13})$/.test(digits)) return false;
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

// What to CALL a product when the photo was a barcode alone, so the model read
// no name off the package and a database is the only source (2026-08-10).
// SHARED by OpenFoodFacts and USDA — both split the name the same way, and
// both were showing the wrong half:
//
//   OFF  0884912129512  product_name "Sweetened Naturally & Artificially
//                                     Flavored Rice Cereal with Real Cocoa"
//                       brands       "Cocoa Pebbles"     <- what the box says
//   USDA 0077948009068  description  "CORN TORTILLA CHIPS, CORN"
//                       brandName    "CALIDAD"           <- what the bag says
//
// The rules, in order, each earned by a real record:
//   - no brand                    -> name                (nothing better available)
//   - name already says the brand -> name                (Oreo/"Oreo": no doubling)
//   - name is a legal description -> brand alone         (the Cocoa Pebbles case)
//     (long)
//   - otherwise                   -> "Brand Name"        (Kettle + "Air Fried
//                                                         Sea salt and vinegar")
//
// DISPLAY ONLY. The matching gates take the raw fields; a prettier label must
// never widen what counts as the same product.
const LEGAL_DESCRIPTION_LEN = 45;

// USDA ships FDA label text, which is ALL CAPS ("SKITTLES, ORIGINAL BITE SIZE
// CANDIES"). Applied only when a string has NO lowercase at all, so a normal
// OFF name ("Air Fried Sea salt and vinegar") is passed through untouched
// rather than being re-cased by a rule it never needed. Tokens carrying a
// digit or an ampersand are left alone — "M&M'S" and "7UP" are how those
// brands are actually written, not shouting.
// Contributors type a name in whatever case they feel like, and this string is
// a verdict HEADER — "CULTURE POP SODA" shouts and "culture pop soda" reads as
// a bug. Both are normalised to title case; a name that already MIXES cases is
// left alone, because that mix is the brand's own styling ("iD Fresh", "Amul
// Taaza") and re-casing it would be the wrong kind of tidy.
function softenAllCaps(s) {
  if (!s) return s;
  const hasLower = /[a-z]/.test(s);
  const hasUpper = /[A-Z]/.test(s);
  if (hasLower && hasUpper) return s;
  return s.replace(/\S+/g, (word) =>
    /[\d&]/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
}

export function displayProductName(result) {
  const name = softenAllCaps((result?.productName || '').trim());
  // Both sources can hand back several brands comma-separated; the first is
  // the one printed largest on the package.
  const brand = softenAllCaps((result?.brands || result?.brand || '').split(',')[0].trim());
  if (!brand) return name || null;
  if (!name) return brand;
  if (name.toLowerCase().includes(brand.toLowerCase())) return name;
  if (name.length > LEGAL_DESCRIPTION_LEN) return brand;
  return `${brand} ${name}`;
}

// STRICT name match — the gate for SOURCING ingredients from a name search
// (lookupIngredientsByName), as opposed to productNamesRoughlyMatch above,
// which only ever gates a corroboration that can't create a false verdict.
//
// The difference matters and is the whole reason both exist. On the barcode
// path, identity is already established by a checksum-valid UPC; the loose
// match is just a sanity check. On the NAME path there is no other identity
// signal at all, so a loose match hands us a DIFFERENT product's ingredient
// list and we render a confident ✅/❌ from it. Measured against the real
// function, the loose one returns true for:
//     "88 Acres Cookies & Cream Seed Bar" vs "Nature Valley Oat Bar"  (on "bar")
//     "Oreo Cookies"                      vs "Trader Joe's Cookies"   (on "cookies")
// Both would be a wrong verdict on someone's allergy.
//
// EXACT-VARIANT MATCH (2026-07-26). An earlier version required only ONE
// non-generic token in common, which is "best match" rather than "same
// product" — and best match is not acceptable for a safety verdict. Observed
// on staging: Claude read a bar as "88 Acres Seed Bar" and this accepted OFF's
// generic "Seed + Oat Bar" on the single token "seed", even though the bar in
// the user's hand was the Cookies & Cream variant. Same brand, same category,
// different recipe — and a different allergen profile.
//
// Three gates, all required. Fails CLOSED at every one.
//   1. BRAND overlap — OFF's `brands` must share a token with the name read
//      off the package. A generic word can never satisfy this.
//   2. VARIANT containment — every flavour/variety word (from the extraction's
//      dedicated `variant` field) must appear in the candidate's name. This is
//      the gate that stops Cookies & Cream matching Seed + Oat.
//   3. SIGNIFICANT TOKEN SET EQUALITY — the distinguishing words must be the
//      same set on both sides, not merely overlapping.
//
// Why not literal string equality, which is what "exact" suggests: OFF lists
// the same product with the category noun attached and different punctuation
// ("Parle-G Gold" vs "Parle G Gold Biscuits"). Requiring identical strings
// would reject essentially every true match. So equality is enforced over the
// tokens that actually distinguish one product from another, with brand names,
// marketing words and category nouns removed from both sides first.
const GENERIC_NAME_TOKENS = new Set([
  'and', 'the', 'with', 'for', 'plus',
  'bar', 'bars', 'pack', 'box', 'size', 'count', 'oz', 'gram', 'grams',
  'original', 'flavor', 'flavour', 'flavored', 'flavoured',
  'snack', 'snacks', 'mix', 'food', 'foods', 'real', 'new', 'free',
]);

// Category nouns — what a product IS, not which product it is. Removed from
// both sides before the set-equality check, because OFF routinely records the
// category and the package front routinely omits it (or vice versa).
//
// Deliberately does NOT include words that double as flavours. "Cookies" stays
// significant: it distinguishes Cookies & Cream from every other variant, and
// dropping it would weaken the gate this function exists to enforce.
// Packaging and pack-format words — how much of it is in the box, not which
// product it is. Stripped from BOTH sides, same as PRODUCT_TYPE_TOKENS.
//
// Found by instrumentation, 2026-08-09. Skittles was resolving through Brave
// instead of OpenFoodFacts because OFF titles the record "Original fruity
// candy ounce party size" while the package front says "Skittles Original
// Fruity Candy". Brand matched, every package word appeared in the listing,
// and the gate still rejected it: `size` was already generic, `ounce` and
// `party` were not, so set-equality failed on words no package front ever
// prints. That is a whole CLASS of OFF titles ("family pack", "value pack",
// "sharing", "12 ounce"), and every one of them costs a Brave call, loses
// the structured label, and skips the splitter entirely.
//
// The tempting fix — accept when our words are a SUBSET of OFF's — is the
// 88 Acres bug rebuilt: {seed} is a subset of {seed, oat}, so Seed Bar would
// match Seed + Oat Bar. The comparison has to stay symmetric; only true noise
// may be removed from it.
//
// Deliberately EXCLUDED, though they look like they belong:
//   variety, assorted — a variety pack is genuinely a different product with
//     different ingredients, which is the exact thing this gate protects.
//   mini, king, jumbo, fun — size words that double as product lines (Mini
//     Oreos are not Oreos; jumbo is a grade for nuts, not a box size).
const PACK_FORMAT_TOKENS = new Set([
  'ounce', 'ounces', 'pounds', 'pound', 'lbs', 'kilogram', 'litre', 'liter',
  'party', 'family', 'value', 'sharing', 'share', 'bulk', 'multipack',
  'twin', 'single', 'serve', 'servings', 'serving', 'resealable', 'refill',
  'bag', 'bags', 'pouch', 'carton', 'canister', 'tub', 'jar', 'bottle',
  'case', 'tray', 'packs', 'packet', 'packets', 'wrapped', 'individually',
]);

const PRODUCT_TYPE_TOKENS = new Set([
  'biscuit', 'biscuits', 'cracker', 'crackers', 'wafer', 'wafers',
  'chip', 'chips', 'crisps', 'cereal', 'noodles', 'pasta',
]);

// Array handling is not defensive padding: OFF's legacy cgi/search.pl returns
// `brands` as a comma-separated STRING ("Parle, Parle-G"), while their newer
// search service returns it as an ARRAY (["88 Acres"]) — confirmed by probe,
// 2026-07-26. Without this, an array reaches .toLowerCase(), throws, and the
// caller's try/catch swallows it into a silent null — a lookup that looks like
// "product not found" but is actually a type error.
function nameTokens(s) {
  const str = Array.isArray(s) ? s.join(' ') : (s || '');
  return String(str).toLowerCase().replace(/[^\w\s]/g, ' ').split(/\s+/).filter(Boolean);
}

// The words that actually distinguish one product from another: everything
// that is not a brand token, a marketing word, or a category noun.
function significantTokens(name, brandTokens) {
  return new Set(
    nameTokens(name).filter(
      (t) =>
        t.length > 2 &&
        !GENERIC_NAME_TOKENS.has(t) &&
        !PRODUCT_TYPE_TOKENS.has(t) &&
        !PACK_FORMAT_TOKENS.has(t) &&
        !brandTokens.has(t)
    )
  );
}

function setsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const t of a) if (!b.has(t)) return false;
  return true;
}

// `variant` is optional — when the extraction supplied a flavour/variety
// string, every one of its words must appear in the candidate. See the block
// comment above for why all three gates exist.
export function productNamesExactlyMatch(claudeName, offName, offBrands, variant = null) {
  const claudeAll = new Set(nameTokens(claudeName));
  if (claudeAll.size === 0) return false;

  // 1. Brand token overlap (string list or array — see nameTokens).
  const brands = nameTokens(offBrands).filter((t) => t.length >= 2);
  if (brands.length === 0) return false;
  if (!brands.some((t) => claudeAll.has(t))) return false;

  const brandSet = new Set(brands);
  const offAll = new Set(nameTokens(offName));

  // 2. Every variant word must be present in the candidate. A flavour the
  //    package states and the listing does not is a different product.
  const variantTokens = nameTokens(variant).filter(
    (t) => t.length > 2 && !GENERIC_NAME_TOKENS.has(t)
  );
  if (variantTokens.some((t) => !offAll.has(t))) return false;

  // 3. The distinguishing tokens must be the SAME SET, not merely overlapping.
  //    One shared word is what let "88 Acres Seed Bar" match "Seed + Oat Bar".
  const claudeSig = significantTokens(claudeName, brandSet);
  const offSig = significantTokens(offName, brandSet);
  if (claudeSig.size === 0 || offSig.size === 0) return false;
  return setsEqual(claudeSig, offSig);
}

// ── Retry ───────────────────────────────────────────────────────────────────
// OFF's cgi/search.pl fails intermittently. Measured 2026-07-26, five
// sequential identical requests one second apart: 200, 503, 200, 200, 503 —
// a 40% failure rate, INTERLEAVED rather than sustained, with no degradation
// across the run. That pattern is backend flakiness, not a rate limit we are
// tripping, which is precisely why retrying works here (retrying through a
// real rate limit would not).
//
//   no retry: ~40% failure    1 retry: ~16%    2 retries: ~6%
//
// Only 5xx and network errors are retried. A 200 with no usable match is a
// legitimate miss — retrying it would just burn the budget re-reading the
// same answer.
//
// Budget: 3 attempts × 1200ms + 2 × 150ms backoff ≈ 3.9s absolute worst case.
// A healthy OFF answers in ~400ms, so the normal path is unaffected. The
// worst case only happens when OFF is fully down, and it replaces a fallback
// that costs a Brave call anyway.
//
// NOTE for whoever tunes this: a comparison probe of OFF's newer search
// service (search.openfoodfacts.org) was run the same day and rejected — it
// returned NO ingredients_text for the requested fields, ranked the target
// product outside the top hits, and uses a different response shape
// (`hits` not `products`, brands as an array). Legacy + retry beat it.
const OFF_ATTEMPTS = 3;
const OFF_ATTEMPT_TIMEOUT_MS = 1200;
const OFF_BACKOFF_MS = 150;

async function offFetchWithRetry(url, label) {
  for (let attempt = 1; attempt <= OFF_ATTEMPTS; attempt++) {
    try {
      const res = await fetchWithTimeout(
        url, { headers: { 'User-Agent': OFF_UA } }, OFF_ATTEMPT_TIMEOUT_MS
      );
      if (res.ok) {
        if (attempt > 1) console.log(`[off] ${label}_retry_ok attempt=${attempt}`);
        return res;
      }
      // 4xx is a real answer (bad query, not found) — don't burn retries on it.
      if (res.status < 500) {
        console.log(`[off] ${label}_http_error status=${res.status} (not retried)`);
        return res;
      }
      console.log(`[off] ${label}_http_error status=${res.status} attempt=${attempt}/${OFF_ATTEMPTS}`);
    } catch (err) {
      console.log(`[off] ${label}_network_error attempt=${attempt}/${OFF_ATTEMPTS} err=${err.message}`);
    }
    if (attempt < OFF_ATTEMPTS) {
      await new Promise((r) => setTimeout(r, OFF_BACKOFF_MS));
    }
  }
  console.log(`[off] ${label}_exhausted attempts=${OFF_ATTEMPTS}`);
  return null;
}

const OFF_API = 'https://world.openfoodfacts.org/api/v2/product';
const OFF_SEARCH_API = 'https://world.openfoodfacts.org/cgi/search.pl';
// ── Cached-record schema version ────────────────────────────────────────────
// BUMP THIS whenever the SHAPE of a cached lookup result changes — a field
// added to the `fields=` query string, a new derived property, a renamed key.
// Same mechanism, and the same reasoning, as CACHE_SCHEMA_VERSION in
// verdict-cache.js: bumping changes every key, so pre-change entries age out
// unread instead of being silently misread under the new code.
//
// v1 -> v2 (2026-08-11): `brands` was added to lookupByUpc's `fields=` list on
// 2026-08-10 (commit 13d247f, the Kettle brand-gate fix), but entries cached
// BEFORE that carry no `brands` key at all — and CACHE_TTL is 30 days, so a
// shipped fix stayed broken on every already-cached product for a month.
//
// Found live: barcode 0884912129512 is Cocoa Pebbles. OpenFoodFacts returns
// brands="Cocoa Pebbles" and product_name="Sweetened Naturally & Artificially
// Flavored Rice Cereal with Real Cocoa" — a 70-character legal description.
// displayProductName exists precisely to render "Cocoa Pebbles" here (its own
// header calls this "the Cocoa Pebbles case"), but it reads `brands`, the
// cached record had none, so it fell through to the legal description and the
// user was shown that as the product name.
//
// The bug was invisible in the code — off-lookup.js was already correct. Only
// the data was old. That is exactly the failure mode a version in the key
// prevents, and why this is a constant rather than a one-off cache purge.
//
// v2 -> v3 (2026-08-11, feature/swap-suggestions merge): `categories_tags` was
// added to lookupByUpc's `fields=` list and to the cached result as
// `categoriesTags`, which swap-discovery.js's pickSwapCategory reads to decide
// whether a flagged scan can offer a same-category swap. A v2-cached entry has
// no `categoriesTags` key, so without this bump every already-cached product
// would silently produce NO swap offer — not a crash, just a feature quietly
// not firing on exactly the products people re-scan most. Same failure shape
// as v1->v2, caught before shipping this time instead of after.
const OFF_CACHE_VERSION = 'v3';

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
// ── English-text selection (2026-08-09) ──────────────────────────────────
// OpenFoodFacts `ingredients_text` is whatever language the contributor
// entered, NOT English. Verified live: product 3017620422003 (Nutella) has
// lang "fr" and
//
//   ingredients_text     "Sucre, huile de palme, NOISETTES 13%, cacao maigre
//                         7,4%, LAIT écrémé en poudre 6,6%, LACTOSERUM ..."
//   ingredients_text_en  "Sugar, palm oil, HAZELNUTS 13%, skimmed MILK powder
//                         8.7%, low-fat cocoa 7.4%, ..."
//
// The watchlist is an English alias list, so the French string matches
// NOTHING: LAIT never resolves to milk_solids, LACTOSERUM never resolves to
// whey_casein. Every tag comes back null, evaluateVerdict inspects only
// ing.tag, and a dairy-flagged user scanning Nutella got a confident SAFE off
// a label nobody could read. A live false negative, not a hypothetical.
//
// Fix: take ingredients_text_en when present; otherwise take ingredients_text
// ONLY when the record is actually English. Anything else returns null and
// falls through to the next source.
//
// Deliberately NOT translating the non-English string. The two fields on that
// same record disagree on substance — the French one lists LACTOSERUM (whey)
// and 6,6% milk powder where the English lists 8.7% and no whey at all — so a
// translation would be a guess about what is in food someone is about to eat.
// A miss re-asks the user; a guess does not.
// A drink → claims-vs-reality uses the per-100ml DRINK thresholds. OFF states
// its nutrition basis directly (nutrition_data_per), and falls back to a
// serving size expressed in ml.
// Found by testing against a REAL product, 2026-08-10: a live Thums Up record
// has no nutrition_data_per and serving_size="200ml" — no space. \b requires
// a transition between a word char and a non-word char, and digits/letters
// are BOTH word chars, so /\bml\b/ does not match inside "200ml" at all (it
// DOES match "200 ml", with a space — confirmed the split, not assumed it).
// Result: a real Coca-Cola bottling soda was silently judged on the SOLID
// sugar threshold instead of the stricter drink one — the same class of miss
// as the Mountain Dew liquid-threshold bug, in the OFF path specifically.
// Anchored on a digit immediately before the unit (with optional space)
// instead of a bare word boundary, so it catches "200ml"/"200 ml"/"1L" alike
// without matching a stray "l" in unrelated text.
const LIQUID_UNIT_RE = /\d\s*m?l\b/i;

export function isLiquidOff(product) {
  if ((product?.nutrition_data_per || '').toLowerCase() === '100ml') return true;
  return LIQUID_UNIT_RE.test(product?.serving_size || '');
}

export function englishIngredientsText(product) {
  const en = product?.ingredients_text_en;
  if (typeof en === 'string' && en.trim()) return en.trim();
  const lang = product?.lang || product?.lc;
  const raw = product?.ingredients_text;
  if (typeof raw === 'string' && raw.trim() && (lang === 'en' || lang === undefined)) return raw.trim();
  return null;
}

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
  const cacheKey = `off:${OFF_CACHE_VERSION}:${upc}`;
  try {
    const cached = await env.KV.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch {}

  try {
    console.log('[off] lookupByUpc: querying', upc);
    const res = await fetch(
      `${OFF_API}/${upc}.json?fields=product_name,brands,categories_tags,ingredients_text,ingredients_text_en,lang,ingredients_analysis_tags,nutriments,nutrition_data_per,nutrition_data_prepared_per,serving_size,additives_tags,allergens_tags`,
      { headers: { 'User-Agent': OFF_UA } }
    );
    if (!res.ok) {
      console.log('[off] http_error status=', res.status);
      return null;
    }
    const data = await res.json();
    const productName = data?.product?.product_name;
    const ingredientsText = englishIngredientsText(data?.product);
    if (!productName || !ingredientsText) {
      console.log(`[off] miss upc=${upc} status=${data?.status} lang=${data?.product?.lang || 'n/a'} had_text=${!!data?.product?.ingredients_text}`);
      return null;
    }
    const result = { productName, brands: data?.product?.brands || null, categoriesTags: data?.product?.categories_tags || null, ingredientsText, nutriments: data?.product?.nutriments || null, isLiquid: isLiquidOff(data?.product), isConcentrate: !!data?.product?.nutrition_data_prepared_per, additivesTags: data?.product?.additives_tags || null, allergensTags: data?.product?.allergens_tags || null, ...analysisStatus(data?.product?.ingredients_analysis_tags) };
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
  const cacheKey = `off:${OFF_CACHE_VERSION}:name:${productName.toLowerCase().trim()}`;
  try {
    const cached = await env.KV.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch {}

  try {
    console.log('[off] lookupByName: searching', productName);
    const query = encodeURIComponent(productName);
    const res = await offFetchWithRetry(
      `${OFF_SEARCH_API}?search_terms=${query}&json=1&page_size=5&fields=product_name,brands,ingredients_analysis_tags`,
      'search',
    );
    if (!res || !res.ok) return null;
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

// ── Name-based INGREDIENT sourcing (branch B, ahead of Brave) ───────────────
// Why this exists: the UPC fast-path can only fire when a barcode is legible
// in the photo — but the barcode and the ingredient list are BOTH on the back
// of the pack. A user who photographs the back gets branch A (ingredients read
// directly, no lookup needed); a user who photographs the FRONT, which is the
// identifying side and therefore the common case, has no barcode to read. So
// the structured-data path was close to unreachable in exactly the situation
// it was built for, and every front-of-pack scan fell to Brave — which returns
// SERP descriptions (marketing copy: "plant-based", "allergy-friendly"), not
// ingredient panels. Live example, 2026-07-26: an 88 Acres Cookies & Cream bar
// was asked for a back-label photo while OpenFoodFacts held the complete
// ingredient list under a name search built from what Claude already had.
//
// Distinct from lookupByName above, which deliberately fetches only the
// analysis tags for upgrade-only corroboration. This fetches the actual
// ingredients_text and is gated on the STRICT matcher, because its result
// drives a real verdict.
//
// OFF's cgi/search.pl is a literal term search, and a long accurate name
// starves it. Measured on staging, 2026-07-26, same product and same database:
//
//   "88 Acres Cookies & Cream Real Food Seed & Oat Bar"  -> candidates=0
//   "88 Acres Seed Bar"                                  -> hit
//
// So a front-of-pack read that correctly captures the full printed name gets
// WORSE retrieval than a lossy one. That is backwards, and it was the actual
// cause of the front path falling through to Brave's marketing copy — not
// missing coverage.
//
// Fix: derive several progressively shorter queries and run them together.
// Ordered longest-first so the most specific phrasing is tried, but every
// candidate still has to clear productNamesExactlyMatch, so a broader query
// can never widen what is ACCEPTED — only what is CONSIDERED.
export function buildSearchQueries(productName, variant = null) {
  const tokens = nameTokens(productName);
  if (tokens.length === 0) return [];

  const marketing = (t) => GENERIC_NAME_TOKENS.has(t);
  const trimmed = tokens.filter((t) => !marketing(t));
  const variantTokens = nameTokens(variant);

  const candidates = [
    productName,                              // as printed
    trimmed.join(' '),                        // minus marketing words
    // brand-ish head + flavour: the shape that actually hits OFF
    variantTokens.length ? [...tokens.slice(0, 2), ...variantTokens].join(' ') : null,
    trimmed.slice(0, 4).join(' '),            // first few significant words
    tokens.slice(0, 2).join(' '),             // brand alone, last resort
  ];

  const out = [];
  const seen = new Set();
  for (const c of candidates) {
    const q = (c || '').trim();
    if (!q || seen.has(q.toLowerCase())) continue;
    seen.add(q.toLowerCase());
    out.push(q);
  }
  return out.slice(0, 3); // cap total load on a flaky, rate-limited public endpoint
}

// Best-effort: any failure returns null and the caller falls through to Brave.
export async function lookupIngredientsByName(productName, env, variant = null) {
  if (!productName) return null;
  const cacheKey = `off:${OFF_CACHE_VERSION}:ing:${productName.toLowerCase().trim()}`;
  try {
    const cached = await env.KV.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch {}

  try {
    const queries = buildSearchQueries(productName, variant);
    console.log('[off] lookupIngredientsByName: searching', productName);

    // A literal, case-insensitive match against the candidate's OWN
    // product_name is accepted even when productNamesExactlyMatch would
    // reject it (2026-08-16 follow-up) — this closes a real loop found live:
    // findBrandOnlyCandidates hands back OFF's own product_name strings
    // ("OREO ORIGINAL") for the user to pick from, but a name like that can
    // itself have zero SIGNIFICANT tokens beyond the brand ("original" is
    // itself in GENERIC_NAME_TOKENS), so re-querying it here would hit the
    // exact same rejection that made it ambiguous in the first place. This
    // is not a loosened fuzzy match — exact string equality against a name
    // OFF itself returned can never introduce a wrong-product risk the way
    // a token-overlap heuristic could.
    const gate = (p) =>
      // englishIngredientsText, not a bare ingredients_text check: a French
      // record passes the "has text" test and then matches zero aliases.
      englishIngredientsText(p) !== null &&
      (productNamesExactlyMatch(productName, p.product_name, p.brands, variant) ||
        (p.product_name && p.product_name.trim().toLowerCase() === productName.trim().toLowerCase()));

    const searchUrl = (q) =>
      `${OFF_SEARCH_API}?search_terms=${encodeURIComponent(q)}&json=1&page_size=5` +
      `&fields=product_name,brands,code,ingredients_text,ingredients_text_en,lang,ingredients_analysis_tags,nutriments,nutrition_data_per,nutrition_data_prepared_per,serving_size,additives_tags,allergens_tags`;

    // Primary query first, with the full retry budget — unchanged behaviour,
    // and it is the query most likely to be right.
    const res = await offFetchWithRetry(searchUrl(queries[0]), 'ing_search');
    if (!res || !res.ok) return null;
    const data = await res.json();
    let products = data?.products || [];
    let match = products.find(gate);

    // Only when the primary genuinely came back with nothing usable do we
    // spend more requests. Deliberately NOT all-concurrent-up-front: each
    // query carries a retry budget, so firing every variant every time would
    // put up to a dozen requests per scan on a rate-limited public endpoint —
    // which would make OFF flakier for everyone, us included.
    //
    // These fallbacks are single-attempt (no retry): three concurrent queries
    // already give redundancy against the ~40% per-request failure rate that
    // the retry exists for, so P(all fail) is ~6%.
    if (!match && queries.length > 1) {
      console.log('[off] ing_search_widen queries=', queries.length - 1);
      const more = await Promise.all(
        queries.slice(1).map((q) =>
          fetchWithTimeout(searchUrl(q), { headers: { 'User-Agent': OFF_UA } }, 2500)
            .then((r) => (r && r.ok ? r.json() : null))
            .catch(() => null)
        )
      );
      const seen = new Set(products.map((p) => p?.code || p?.product_name));
      for (const d of more) {
        for (const p of (d?.products || [])) {
          const key = p?.code || p?.product_name;
          if (!key || seen.has(key)) continue;
          seen.add(key);
          products.push(p);
        }
      }
      // The gate is unchanged, so a wider candidate pool cannot loosen what is
      // ACCEPTED — only what is CONSIDERED.
      match = products.find(gate);
    }

    // Diagnostic only (2026-08-17) — measuring how often `variant` actually
    // matters before deciding whether/how to change its role (see the
    // "flavour field" investigation: variant is a hard reject gate today,
    // and a fabricated flavour reads from vision can silently throw out a
    // correct match). Never changes what's ACCEPTED — `match` above already
    // used the real gate; this only counts what a variant-FREE gate would
    // have accepted, for comparison. Cheap: reuses the products already
    // fetched, no extra requests.
    if (variant) {
      const gateNoVariant = (p) =>
        englishIngredientsText(p) !== null &&
        (productNamesExactlyMatch(productName, p.product_name, p.brands, null) ||
          (p.product_name && p.product_name.trim().toLowerCase() === productName.trim().toLowerCase()));
      const withoutVariant = products.filter(gateNoVariant);
      if (!match && withoutVariant.length) {
        console.log(
          `[off] variant_would_have_matched name="${productName}" variant="${variant}" ` +
          `alt_matches=${withoutVariant.map((p) => p.product_name).join(' | ')}`
        );
      } else if (match && withoutVariant.length > 1) {
        console.log(
          `[off] variant_disambiguated name="${productName}" variant="${variant}" ` +
          `matched="${match.product_name}" other_candidates=${withoutVariant.length - 1}`
        );
      }
    }

    if (!match) {
      console.log(
        '[off] ing_search_miss name=', productName,
        'candidates=', products.length
      );
      return null;
    }
    const result = {
      productName: match.product_name,
      ingredientsText: englishIngredientsText(match),
      nutriments: match.nutriments || null,
      isLiquid: isLiquidOff(match),
      isConcentrate: !!match.nutrition_data_prepared_per,
      additivesTags: match.additives_tags || null,
      allergensTags: match.allergens_tags || null,
      code: match.code || null,
      ...analysisStatus(match.ingredients_analysis_tags),
    };
    try {
      await env.KV.put(cacheKey, JSON.stringify(result), { expirationTtl: NAME_CACHE_TTL });
    } catch {}
    console.log('[off] ing_search_hit name=', productName, 'matched=', match.product_name);
    return result;
  } catch (err) {
    console.log('[off] lookupIngredientsByName error:', err.message);
    return null;
  }
}

// A bare brand name ("Oreo") always fails lookupIngredientsByName's strict
// matcher by design: productNamesExactlyMatch requires the query to carry at
// least one SIGNIFICANT token beyond the brand itself (step 3, claudeSig.size
// === 0 → reject), so a real product genuinely can't be identified from the
// brand word alone -- there could be several. Rather than guess which one (or
// silently fall back to Claude's unverified training-data memory of "Oreo"),
// this finds the REAL distinct products OFF has under that brand so the
// caller can ask the user which one they meant. Text-question use only --
// never called from branch B, which always has a full name from vision, not
// a bare brand.
export async function findBrandOnlyCandidates(productName, env) {
  const queryTokens = new Set(nameTokens(productName));
  if (queryTokens.size === 0) return null;
  try {
    const url = `${OFF_SEARCH_API}?search_terms=${encodeURIComponent(productName)}&json=1&page_size=10` +
      `&fields=product_name,brands,ingredients_text,ingredients_text_en,lang`;
    const res = await offFetchWithRetry(url, 'brand_only');
    if (!res || !res.ok) return null;
    const data = await res.json();
    const products = data?.products || [];

    const seen = new Set();
    const candidates = [];
    for (const p of products) {
      if (!p.product_name || englishIngredientsText(p) === null) continue;
      const brandTokens = nameTokens(p.brands).filter((t) => t.length >= 2);
      if (brandTokens.length === 0 || !brandTokens.some((t) => queryTokens.has(t))) continue;
      // Confirms this really is the "brand-only, no distinguishing word"
      // case against a REAL brand, not just any loose token overlap.
      const brandSet = new Set(brandTokens);
      if (significantTokens(productName, brandSet).size > 0) continue;
      const key = p.product_name.toLowerCase().trim();
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push(p.product_name.trim());
      if (candidates.length >= 4) break;
    }
    // Fewer than 2 distinct products isn't a real disambiguation — either
    // nothing usable was found (falls through to the existing miss path) or
    // there's really only one, which lookupIngredientsByName's own matcher
    // would have already returned above this call site.
    return candidates.length >= 2 ? candidates : null;
  } catch (err) {
    console.log('[off] findBrandOnlyCandidates error:', err.message);
    return null;
  }
}

// findVariantCandidates (2026-08-17) — companion to findBrandOnlyCandidates
// above, for the OTHER shape of ambiguity: the vision-read `variant`
// (flavour) doesn't cleanly resolve lookupIngredientsByName to one candidate.
// Exists because `variant` has its own documented history of fabrication
// (identify.js: four live misses on one Culture Pop can alone, flavours
// invented from the ingredients list) and productNamesExactlyMatch treats it
// as a hard reject gate — a wrong flavour read silently throws out the
// correct product, not just fails to help.
//
// Deliberately does NOT reuse productNamesExactlyMatch(..., null) as the
// filter, even though that looks like the obvious "same check, minus the
// variant step" answer — tried that first and it doesn't work. The realistic
// failure shape isn't a WRONG flavour baked into productName, it's flavour
// MISSING from it entirely (a back-of-pack photo whose front, with the real
// flavour, was never in frame — the same framing every variant live-miss
// happened under). productNamesExactlyMatch's step 3 requires the
// significant-token SETS to be identical on both sides; a real candidate's
// flavour words ("Orange Mango Lime") are significant tokens productName
// never had, so the sets can never match and every genuine candidate gets
// rejected right alongside the wrong ones — confirmed by hand before writing
// this: productNamesExactlyMatch('Culture Pop Kombucha', 'Culture Pop Orange
// Mango Lime Kombucha', 'Culture Pop', null) is false.
//
// So this uses findBrandOnlyCandidates' looser mechanism instead — brand
// TOKEN OVERLAP against a live OFF text search, not full-name equality. Less
// precise (a same-brand product from a genuinely different line could
// surface), but this only ever offers a human a pick-list with a "type it
// out" escape hatch; it never decides anything on its own. That asymmetry —
// cast a slightly wide net when a person confirms, stay strict when the code
// decides alone — is the same one lookupIngredientsByName/
// productNamesExactlyMatch already draw for the auto-accepted path.
//
// Two distinct outcomes, deliberately different shapes so the caller can't
// confuse them:
//   - exactly ONE same-brand candidate — the flavour read was very likely
//     the wrong signal, not the product. Silently recoverable:
//     `{ resolved: <name> }`, no need to ask anything.
//   - 2+ candidates — a real choice exists. `{ candidates: [...] }`, same
//     shape findBrandOnlyCandidates already hands to the product_pick asker.
export async function findVariantCandidates(productName, variant, env) {
  if (!variant || !productName) return null;
  const queryTokens = new Set(nameTokens(productName));
  if (queryTokens.size === 0) return null;
  try {
    const url = `${OFF_SEARCH_API}?search_terms=${encodeURIComponent(productName)}&json=1&page_size=10` +
      `&fields=product_name,brands,ingredients_text,ingredients_text_en,lang`;
    const res = await offFetchWithRetry(url, 'variant_candidates');
    if (!res || !res.ok) return null;
    const data = await res.json();
    const products = data?.products || [];

    const seen = new Set();
    const names = [];
    for (const p of products) {
      if (!p.product_name || englishIngredientsText(p) === null) continue;
      const brandTokens = nameTokens(p.brands).filter((t) => t.length >= 2);
      if (brandTokens.length === 0 || !brandTokens.some((t) => queryTokens.has(t))) continue;
      const key = p.product_name.toLowerCase().trim();
      if (seen.has(key)) continue;
      seen.add(key);
      names.push(p.product_name.trim());
      if (names.length >= 4) break;
    }
    if (names.length === 0) return null;
    if (names.length === 1) {
      console.log(`[off] variant_recovered name="${productName}" variant="${variant}" recovered="${names[0]}"`);
      return { resolved: names[0] };
    }
    console.log(`[off] variant_ambiguous name="${productName}" variant="${variant}" candidates=${names.length}`);
    return { candidates: names };
  } catch (err) {
    console.log('[off] findVariantCandidates error:', err.message);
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
