// ============================================
// swap-discovery.js — find a genuinely better product in the same category,
// and prove it is safe for THIS user before naming it (2026-08-11).
//
// This is the tier that replaces the cut Kroger integration (see MEMORY.md
// §7l). Three things make it defensible where that one was not:
//
//   1. IT NEVER BLOCKS THE VERDICT. OpenFoodFacts' category search 503'd on
//      four of five calls while this was written, and the one success took
//      6.2 seconds — unusable on a path a user is waiting on. So a cache MISS
//      returns null immediately and warms the cache in the background; only a
//      cache HIT can produce a suggestion. Candidates for "low-sodium potato
//      crisps" do not change hour to hour, so a stale-by-days answer is fine
//      and the first scan of a category simply pays nothing and gets nothing.
//
//   2. EVERY CANDIDATE GOES THROUGH THE REAL VERDICT ENGINE. The Kroger
//      version checked one nutrient and never the user's own restrictions,
//      so it could have recommended a lower-sugar biscuit containing gelatin
//      to a Jain user. Here a candidate is only ever named if
//      evaluateVerdict(candidate, profile) comes back 'safe'.
//
//   3. IT REFUSES ON MISSING DATA. A record with no measured sodium is not a
//      low-sodium product, it is an unmeasured one — and unmeasured records
//      would otherwise dominate every recommendation, since "not above the
//      threshold" is trivially true when the value is absent.
//
// KNOWN DATA HAZARD, seen live: a Boulder Canyon record in this very category
// carries sodium=428.57 g/100g, a mg-entered-as-g error. The PLAUSIBLE bounds
// in nutrition-claims.js reject that one. The INVERSE error — a wrongly
// near-zero value — would look like an excellent swap, which is why
// MIN_IMPROVEMENT below is a ratio rather than "any lower number wins", and
// why a candidate must still pass the full ingredient-level safety gate.
// ============================================

import { splitIngredientText, toTaggableEntries } from './ingredient-split.js';
import { retagAgainstWatchlist } from './ingredient-tagging.js';
import { evaluateVerdict } from './verdict-eval.js';
import { normalizeOff, LOW_FIBER_SOLID } from './nutrition-claims.js';
import { fetchWithTimeout } from './utils.js';

const OFF_SEARCH = 'https://world.openfoodfacts.org/api/v2/search';
const OFF_UA = 'AskSamtaIngredientBot/1.0 (+https://www.isitjain.us)';
const SEARCH_TIMEOUT_MS = 8000; // generous: this only ever runs in the background
const CACHE_TTL = 60 * 60 * 24 * 7; // 7 days — a category's contents move slowly
const CACHE_VERSION = 'v1';
const MAX_CANDIDATES = 25;
const PAGE_SIZE = 50;

// A swap has to be a MEANINGFUL improvement, not a rounding difference. 25%
// lower is the floor: below that the line is noise, and it is also the band
// where a data-entry error is most likely to masquerade as a real win.
const MIN_IMPROVEMENT = 0.75;

// Categories OFF returns run general -> specific ("en:snacks" ...
// "en:salt-and-vinegar-crisps"). Specific is what we want: a lower-sodium
// salt-and-vinegar crisp is a real swap, where "a lower-sodium snack" could be
// a bag of nuts. The broad head of the list is skipped outright — those match
// most of the database and would produce absurd comparisons.
//
// NOTE the list is NOT reliably ordered general -> specific. OFF appends
// ATTRIBUTE categories after the product-type one, so Coca-Cola Original ends
// "... en:sodas, en:colas, en:sweetened-beverages" — the last entry is the
// broadest. Taking the last usable entry picked en:sweetened-beverages, which
// spans juice and energy drinks; combined with the same-brand rule that could
// have offered Fanta as a swap for Coke. This denylist is what keeps the walk
// honest, and it WILL need extending as new categories show up — a
// `[swap] cache_hit` on a suspiciously broad category is the signal.
const TOO_BROAD = new Set([
  'en:plant-based-foods-and-beverages', 'en:plant-based-foods', 'en:beverages',
  'en:snacks', 'en:groceries', 'en:foods', 'en:desserts', 'en:meals',
  'en:cereals-and-potatoes', 'en:appetizers', 'en:frozen-foods', 'en:canned-foods',
  'en:dairies', 'en:sweeteners', 'en:condiments', 'en:spreads',
  // Beverage attribute/umbrella categories, from the real Coca-Cola record.
  'en:beverages-and-beverages-preparations', 'en:non-alcoholic-beverages',
  'en:carbonated-drinks', 'en:soft-drinks', 'en:sodas', 'en:sweetened-beverages',
  'en:artificially-sweetened-beverages', 'en:sugared-beverages',
  // Generic composition attributes that describe how a food is made, not what
  // it is — they match across wildly different products.
  'en:salty-snacks', 'en:cereals-and-their-products', 'en:legumes-and-their-products',
]);

export function pickSwapCategory(categoriesTags) {
  const list = Array.isArray(categoriesTags) ? categoriesTags : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const c = list[i];
    if (typeof c === 'string' && c.startsWith('en:') && !TOO_BROAD.has(c)) return c;
  }
  return null;
}

export function categoryCacheKey(category) {
  return `swapcat:${CACHE_VERSION}:${category}`;
}

// Compact on purpose: this goes in KV, and only these fields are ever read.
function normalizeCandidate(p) {
  const code = p?.code;
  const name = (p?.product_name || '').trim();
  const text = (p?.ingredients_text_en || p?.ingredients_text || '').trim();
  if (!code || !name || !text) return null; // no ingredients = cannot be safety-checked
  const n = normalizeOff(p?.nutriments || {});
  return {
    code: String(code),
    name,
    brands: (p?.brands || '').split(',')[0].trim() || null,
    sugars: n.sugars, sodium: n.sodium, satfat: n.satfat, fiber: n.fiber,
    text,
  };
}

// Network. Only ever called from the background warm path below.
export async function fetchCategoryCandidates(category, env) {
  const url = `${OFF_SEARCH}?categories_tags=${encodeURIComponent(category)}`
    + `&countries_tags=en:united-states`
    + `&fields=code,product_name,brands,nutriments,ingredients_text_en,ingredients_text`
    + `&page_size=${PAGE_SIZE}`;
  try {
    const res = await fetchWithTimeout(url, { headers: { 'User-Agent': OFF_UA } }, SEARCH_TIMEOUT_MS);
    if (!res.ok) {
      console.log(`[swapcat] http status=${res.status} category=${category}`);
      return null;
    }
    const data = await res.json();
    const products = Array.isArray(data?.products) ? data.products : [];
    const candidates = products.map(normalizeCandidate).filter(Boolean).slice(0, MAX_CANDIDATES);
    console.log(`[swapcat] fetched category=${category} usable=${candidates.length}/${products.length}`);
    return candidates;
  } catch (err) {
    console.log(`[swapcat] error category=${category} err=${err.message}`);
    return null;
  }
}

export async function readCachedCandidates(env, category) {
  try {
    const raw = await env.KV.get(categoryCacheKey(category));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// Fire-and-forget. Deferred via ctx.waitUntil so it cannot add a millisecond
// to time-to-verdict; the NEXT scan in this category is the one that benefits.
export function warmCategoryCache(env, ctx, category) {
  const task = (async () => {
    const candidates = await fetchCategoryCandidates(category, env);
    if (!candidates || !candidates.length) return;
    try {
      await env.KV.put(categoryCacheKey(category), JSON.stringify(candidates), { expirationTtl: CACHE_TTL });
      console.log(`[swapcat] warmed category=${category} n=${candidates.length}`);
    } catch {}
  })();
  if (ctx) ctx.waitUntil(task);
  return task; // returned for tests
}

// THE SAFETY GATE. A candidate is only nameable if the real verdict engine,
// run against this user's real profile, calls it safe. With no profile there
// is no restriction to check, so the floor is "nothing we would mark ❌ for
// anyone" — never recommend a product we would refuse.
export function isSafeCandidate(candidateText, profile) {
  const split = splitIngredientText(candidateText);
  if (!split.usable || !split.ingredients.length) return false;
  // toTaggableEntries, so the candidate's OWN "may contain..." advisory is
  // part of the safety check. With split.ingredients alone the advisory was
  // dropped, and this function's whole promise — "never recommend a product
  // we would refuse" — did not hold for exactly the user it matters most to:
  // a peanut-allergic user could have been offered a swap whose label says
  // "May contain peanuts". Same one-line loss as the paste path in
  // docs/SPEC_BUG_FIXES_2026-09-14.md §2, found by sweeping for it.
  //
  // Dormant when found (SWAP_ENABLED is "false" in both environments), so
  // this never reached a user — it was a landmine for whenever that flag is
  // flipped, not a live bug.
  const tagged = retagAgainstWatchlist(toTaggableEntries(split));
  if (!tagged || !tagged.length) return false;
  const v = evaluateVerdict(tagged, profile);
  if (v.mode === 'verdict') return v.verdict === 'safe';
  return v.vegCall?.verdict !== 'not_safe';
}

// COMPARABILITY. An OFF category is a much blunter instrument than it looks,
// and the first real run of this pipeline proved it: Kraft Mac & Cheese
// (0021000067060) sits in en:durum-wheat-macaroni alongside plain dry penne,
// so the engine proudly recommended "Great Value Whole Wheat Penne — 100% less
// sodium". True, and useless: penne has no cheese sauce, which is the entire
// reason it has no sodium. They are not the same food.
//
// Ingredient count is the cheapest signal that separates them — boxed mac &
// cheese carries ~22 ingredients, dry pasta carries one. A candidate built
// from a third as many ingredients is a simpler KIND of product, not a better
// version of this one. The floor of 3 keeps genuinely simple categories
// (crisps: potatoes, oil, salt) comparing against each other normally.
//
// This is a heuristic and it is admitted as one. It fixes the observed class
// of failure; it does not make an OFF category mean "the same shopping
// decision". The narrow, high-precision alternative is same-brand line
// extensions — see SWAP_SEED in swap-suggestions.js.
export function isComparable(candidateText, scannedIngredientCount) {
  if (!scannedIngredientCount || scannedIngredientCount < 1) return true; // nothing to compare against
  const split = splitIngredientText(candidateText);
  const n = split.usable ? split.ingredients.length : 0;
  return n >= Math.max(3, Math.floor(scannedIngredientCount / 3));
}

// Pure: given candidates and the scanned product's own value, pick the best
// genuinely-better, genuinely-safe, genuinely-comparable one. Returns null
// rather than a weak answer.
export function chooseSaferCandidate({
  candidates, nutrient, scannedValue, scannedUpc, profile,
  scannedIngredientCount = 0, scannedBrand = null,
}) {
  if (!Array.isArray(candidates) || scannedValue == null) return null;
  // Fiber runs the OPPOSITE direction from sugar/sodium/satfat — a genuine
  // improvement is MORE, not less, so the target, the comparison and the
  // sort all flip. When the scanned product has ~none to begin with
  // (scannedValue <= 0, common on refined snacks), dividing by it would blow
  // up — the floor becomes LOW_FIBER_SOLID (nutrition-claims.js's own
  // "source of fibre" bar) instead, so a candidate has to clear a real,
  // citable bar rather than "more than nothing".
  const higherIsBetter = nutrient === 'fiber';
  const target = higherIsBetter
    ? (scannedValue > 0 ? scannedValue / MIN_IMPROVEMENT : LOW_FIBER_SOLID)
    : scannedValue * MIN_IMPROVEMENT;

  const better = candidates
    .filter((c) => c.code !== scannedUpc)
    // SAME BRAND ONLY. Established empirically, twice, on real products: an OFF
    // category is not a shopping decision. Kraft Mac & Cheese
    // (0021000067060) shares en:durum-wheat-macaroni with plain dry penne and
    // angel hair, so category-wide search recommended "100% less sodium" —
    // true, and meaningless, because dry pasta has no cheese sauce. Tightening
    // the ingredient-count heuristic did not fix it, because OFF's own Kraft
    // record lists just 2 ingredients; there was nothing left to compare.
    //
    // Restricting to the scanned product's own brand is the one filter that
    // makes a candidate genuinely comparable: a line extension is the same
    // food, on the same shelf, from the same maker — "Coke Zero" against
    // "Coke", not "angel hair" against "mac & cheese". It trades a lot of
    // recall for precision, which is the correct trade for the only feature
    // here that actively tells someone to eat something.
    .filter((c) => sameBrand(c.brands, scannedBrand))
    // Missing data is not a low value — an unmeasured record must never win.
    .filter((c) => typeof c[nutrient] === 'number' && c[nutrient] >= 0)
    .filter((c) => (higherIsBetter ? c[nutrient] >= target : c[nutrient] <= target))
    .sort((a, b) => (higherIsBetter ? b[nutrient] - a[nutrient] : a[nutrient] - b[nutrient]));

  for (const c of better) {
    if (!isComparable(c.text, scannedIngredientCount)) continue;
    if (isSafeCandidate(c.text, profile)) return c;
  }
  return null;
}

// Brand equality, loose enough for OFF's inconsistent capitalisation and
// punctuation ("Kellogg's" / "Kelloggs"), strict enough that it never matches
// two different makers.
export function sameBrand(a, b) {
  const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const x = norm(String(a || '').split(',')[0]);
  const y = norm(String(b || '').split(',')[0]);
  return !!x && !!y && x === y;
}

// The candidate is guaranteed to be the SAME BRAND as the product just
// scanned, so prefixing the brand adds nothing and reads badly — the first
// real output was "Coca-Cola Coke Zero Sugar". The name alone carries it.
export function candidateLabel(c) {
  if (!c) return null;
  return c.name || c.brands || null;
}
