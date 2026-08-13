// fatsecret-lookup.js — FatSecret Platform API, allergen/vegan FLAGS ONLY
// (2026-08-12).
//
// WHAT THIS IS NOT. FatSecret's food.get (checked directly against their v2,
// v4 and v5 docs before writing a line of this) returns nutrition macros,
// serving sizes, and — Premier tier only — a fixed set of allergen/diet
// flags. It returns NO raw ingredients text, at any tier, for any resource.
// That rules it out as a lookup SOURCE in the ranked chain
// (off-lookup.js/usda-lookup.js): this app's whole architecture is that a
// verdict comes from OUR OWN tagging of the ACTUAL printed ingredients
// (verdict-eval.js), never a third party's pre-computed judgment. There is
// nothing here to feed splitIngredientText or retagAgainstWatchlist, so this
// module produces no `ingredientsText` field and must never be slotted into
// that chain.
//
// WHAT THIS IS: a LAST-RESORT, clearly-labelled fallback for the one case
// nothing else in the pipeline can answer at all — OFF misses, USDA misses,
// the barcode (if any) failed its checksum, and Brave's marketing copy
// yielded no usable extraction. That dead end used to be a flat "couldn't
// get a reliable ingredient list, send the back label" apology
// (rebuild-food.js). If FatSecret's database has THIS exact product and
// marks it vegan/vegetarian with no major allergens, that is worth saying —
// honestly labelled as a database flag, not a label read, exactly the same
// posture verdict.js already uses for a weak (web-sourced) name-only answer
// ("I found this online, but that's not the same as the packet").
//
// NEVER for a user with a declared allergy (gated in rebuild-food.js via
// hasConfirmedAllergy). FatSecret's allergen set is the standard 9 (egg,
// fish, gluten, lactose, milk, nuts, peanuts, sesame, shellfish, soy) — nothing
// for onion/garlic (Jain), gelatin sourcing, or any of the religious/cultural
// rules this app actually differentiates on — and it is someone else's
// judgment call, not ours. A false "no allergens" for a peanut-allergic user
// is exactly the failure this whole app is built to never produce.
//
// Best-effort throughout: any failure (missing keys, HTTP error, network
// throw, no match, Premier not actually enabled) returns null, and the
// caller falls back to the apology text unchanged. FatSecret problems must
// never surface as a broken scan.

import { productNamesExactlyMatch, buildSearchQueries } from './off-lookup.js';

const TOKEN_URL = 'https://oauth.fatsecret.com/connect/token';
const SEARCH_URL = 'https://platform.fatsecret.com/rest/foods/search/v3';
const FOOD_URL = 'https://platform.fatsecret.com/rest/food/v5';
const FETCH_TIMEOUT_MS = 2500;

// Attributes are close to static for a given food_id — a product's allergen
// profile does not change week to week — so this can sit as long as the OFF/
// USDA ingredient caches (30 days). The bearer token is cached far shorter,
// under its own key, so a stale token is never served past its real expiry.
const FLAGS_CACHE_TTL = 60 * 60 * 24 * 30;
const FLAGS_CACHE_VERSION = 'v1';

function credentials(env) {
  const id = env?.FATSECRET_CLIENT_ID;
  const secret = env?.FATSECRET_CLIENT_SECRET;
  return (typeof id === 'string' && id.trim() && typeof secret === 'string' && secret.trim())
    ? { id: id.trim(), secret: secret.trim() }
    : null;
}

async function fetchWithTimeout(url, opts) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// A cached bearer token, or a fresh one via client_credentials. `premier`
// scope specifically — the default omitted-scope grant only returns whatever
// scopes are already on the account, and the whole point of this module is
// the Premier-gated food_attributes block, so ask for it explicitly and fail
// closed (return null) rather than silently degrade to a token that cannot
// see allergens at all.
async function getToken(env) {
  const creds = credentials(env);
  if (!creds) return null;

  const cacheKey = 'fatsecret:token:v1';
  try {
    const cached = await env.KV.get(cacheKey);
    if (cached) return cached;
  } catch {}

  try {
    const basic = btoa(`${creds.id}:${creds.secret}`);
    const res = await fetchWithTimeout(TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials&scope=premier',
    });
    if (!res.ok) {
      console.log(`[fatsecret] token_http_error status=${res.status}`);
      return null;
    }
    const data = await res.json();
    const token = typeof data?.access_token === 'string' ? data.access_token : null;
    if (!token) return null;
    // Cached for a bit under its real lifetime (typically 24h) — a token
    // that expires mid-request just fails that one lookup (best-effort), so
    // trimming the TTL costs nothing and avoids ever serving one past expiry.
    const ttl = Number.isFinite(data?.expires_in) ? Math.max(60, data.expires_in - 300) : 3600;
    try { await env.KV.put(cacheKey, token, { expirationTtl: ttl }); } catch {}
    return token;
  } catch (err) {
    console.log(`[fatsecret] token_fetch_error ${err.name === 'AbortError' ? 'timeout' : err.message}`);
    return null;
  }
}

async function fetchJson(url, token) {
  try {
    const res = await fetchWithTimeout(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      console.log(`[fatsecret] http_error status=${res.status} url=${url.split('?')[0]}`);
      return null;
    }
    return await res.json();
  } catch (err) {
    console.log(`[fatsecret] fetch_error ${err.name === 'AbortError' ? 'timeout' : err.message}`);
    return null;
  }
}

// FatSecret's own allergen vocabulary → this app's, so a reader sees the
// same words the rest of the message uses ("soy", not "Soy"; "dairy", not
// two separate "Milk"/"Lactose" entries that would read as different
// things). Deliberately reuses no shared constant with allergen-relevance.js
// — that module's ASKABLE_CATEGORIES is about tags THIS APP tagged from real
// label text; this is a one-off translation of someone else's fixed list,
// and conflating the two would make a future change to one silently affect
// the other.
const ALLERGEN_LABEL = {
  Egg: 'egg', Fish: 'fish', Gluten: 'gluten', Lactose: 'dairy', Milk: 'dairy',
  Nuts: 'tree nuts', Peanuts: 'peanut', Sesame: 'sesame', Shellfish: 'shellfish', Soy: 'soy',
};

// Raw food_attributes → { flaggedAllergens: string[], vegan: bool, vegetarian: bool }.
// Only POSITIVE facts survive this parse — a 0 or -1 (unknown) is DROPPED,
// never turned into a reassurance. Same asymmetry nutrition-claims.js already
// applies to HIGH-only claims: an allergen flag we're not confident is absent
// must not read as "confirmed absent", and this module has no way to tell a
// genuine 0 apart from FatSecret's own incomplete data for a given product.
function parseAttributes(food) {
  const allergenList = food?.food_attributes?.allergens?.allergen;
  const prefList = food?.food_attributes?.preferences?.preference;
  const flaggedAllergens = [];
  const seen = new Set();
  for (const a of (Array.isArray(allergenList) ? allergenList : [])) {
    if (Number(a?.value) !== 1) continue;
    const label = ALLERGEN_LABEL[a?.name];
    if (label && !seen.has(label)) { seen.add(label); flaggedAllergens.push(label); }
  }
  const prefs = {};
  for (const p of (Array.isArray(prefList) ? prefList : [])) prefs[p?.name] = Number(p?.value);
  return {
    flaggedAllergens,
    vegan: prefs.Vegan === 1,
    vegetarian: prefs.Vegetarian === 1,
  };
}

// Name path only — FatSecret's barcode resource exists but decodes the SAME
// digits our own barcode-decode.js/vision read already produced, so it
// cannot rescue a scan where those digits were the thing that failed
// (validateUpcChecksum already rejected them upstream; a second lookup
// against the identical wrong number would just miss again). Not wired in.
//
// Same strict name gate as OFF/USDA (productNamesExactlyMatch,
// buildSearchQueries) — this module makes NO exception for a looser match,
// because a mismatched product's allergen flags are actively dangerous, not
// merely unhelpful.
export async function lookupFatsecretFlags(productName, env, variant = null) {
  if (!productName) return null;
  const token = await getToken(env);
  if (!token) return null;

  const cacheKey = `fatsecret:${FLAGS_CACHE_VERSION}:name:${productName.toLowerCase().trim()}`;
  try {
    const cached = await env.KV.get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch {}

  const queries = buildSearchQueries(productName, variant);

  let matchId = null;
  let matchName = null;
  for (const q of queries) {
    const url = `${SEARCH_URL}?search_expression=${encodeURIComponent(q)}&max_results=10&format=json`;
    const data = await fetchJson(url, token);
    const results = data?.foods_search?.results?.food;
    const list = Array.isArray(results) ? results : (results ? [results] : []);
    const hit = list.find((f) => productNamesExactlyMatch(productName, f?.food_name, f?.brand_name, variant));
    if (hit) { matchId = hit.food_id; matchName = hit.food_name; break; }
  }
  if (!matchId) {
    console.log(`[fatsecret] name_miss name="${productName}"`);
    return null;
  }

  const foodUrl = `${FOOD_URL}?food_id=${encodeURIComponent(matchId)}&format=json&include_food_attributes=true`;
  const data = await fetchJson(foodUrl, token);
  const food = data?.food;
  if (!food) {
    console.log(`[fatsecret] attributes_miss food_id=${matchId}`);
    return null;
  }
  const result = { productName: matchName || food.food_name || null, ...parseAttributes(food) };
  try { await env.KV.put(cacheKey, JSON.stringify(result), { expirationTtl: FLAGS_CACHE_TTL }); } catch {}
  console.log(`[fatsecret] hit name="${productName}" matched="${matchName}" vegan=${result.vegan} allergens=${result.flaggedAllergens.join(',')}`);
  return result;
}
