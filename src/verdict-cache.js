// ============================================
// verdict-cache.js — verdict consistency cache (F2, PRD P1-29e).
// "Same product + same effective profile → same verdict." A trust
// requirement, not a latency optimization: re-scanning a product must never
// silently produce a different answer.
//
// buildCacheKey / tagsOf / newHardTags are PURE (easy to test); get/set are
// the only KV I/O.
//
// ── 2026-08-24 rewrite (W1, docs/SPEC_UX_REMEDIATION_2026-08-24.md) ────────
//
// The 2026-08-19 version put the full ingredient fingerprint in the KEY, so a
// re-scan only hit when the extraction came back byte-identical. Its own
// comment called the resulting miss "never wrong, just not cached". That was
// the bug: a miss means re-evaluating from a NOISY read, and a noisy read
// produces a different verdict. Consistency was traded away to gain
// reformulation detection.
//
// How much noise is there? Measured on production `scan_history` (2026-08-24),
// grouping repeat scans by product and counting distinct `flagged_tags`:
//
//   Made Good Chocolate Chip .................. 6 scans, 3 distinct tag sets
//   Health-Ade Ginger Spice Kombucha .......... 6 scans, 3 distinct tag sets
//   Kettle Air Fried Sea Salt & Vinegar ....... 6 scans, 2 distinct tag sets
//   Tillamook Mexican Blend Shreds ............ 5 scans, 2 distinct tag sets
//   Solely Fruit Gummies Mango & Guava ........ 3 scans, 2 distinct tag sets
//   Santitas White Corn Chips ................. 2 scans, 2 distinct tag sets
//   Mezcla / Culture Pop / Goodles ............ stable
//
// SIX OF NINE products with a repeat scan read differently at least once, and
// Santitas managed two readings in two scans. Extraction instability is the
// normal case here, not an edge case — so anything derived from a single read
// (raw ingredient names, or the tag set alone) is the wrong cache key.
//
// The key is therefore the PRODUCT, and the stored tag set is used only to
// escalate. See `newHardTags` below for the one exception that re-evaluates.
// ============================================

import { ruleSetVersion } from './rule-set-version.js';

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Product identity. A UPC is checksum-validated upstream, so it is preferred
// whenever we actually got one; otherwise the product NAME, normalized.
//
// Normalization is deliberately blunt — lowercase, strip everything that is
// not a letter or digit, collapse the rest. Live reads of one cookie packet
// came back as "Glucoe Cook Cookies", "Glucose cook (cookies)" and
// "G Gluco Cook" (MEMORY.md §7), so casing and punctuation noise must not
// fragment the cache.
//
// KNOWN LIMIT, stated rather than hidden: normalization does NOT rescue
// "Glucoe" vs "Glucose" — a misread letter still produces a different key and
// therefore a miss. That miss is a lost consistency guarantee, not a wrong
// answer, and fuzzy name matching is its own rabbit hole with its own false
// merges. Revisit only if repeat-scan misses show up in traffic.
// canonicalUpc (B14, 2026-09-17) — one barcode must produce one identity.
// The same packet decodes as `708953651033` (UPC-A, 12 digits) or
// `0708953651033` (EAN-13, which IS a UPC-A with a zero in front) depending on
// which symbology the decoder reports, and the raw strings were being used as
// two different cache identities holding two different verdicts.
//
// Canonical form is GTIN-14: digits only, zero-padded on the LEFT to 14. Chosen
// over stripping leading zeros because padding is lossless — every EAN-8,
// UPC-A, EAN-13 and GTIN-14 maps onto exactly one 14-digit string and no two
// distinct barcodes can collide. Stripping would turn a genuine leading zero
// inside a short code into a different number.
//
// Anything that is not a recognised GTIN length is left exactly as it was
// rather than guessed at: an unknown-shaped code should miss the cache, not
// silently merge with something else.
function canonicalUpc(upc) {
  const digits = (upc || '').replace(/\D/g, '');
  if (!digits) return '';
  if (![8, 12, 13, 14].includes(digits.length)) return digits;
  return digits.padStart(14, '0');
}

export function productIdentity(productName, upc) {
  const code = canonicalUpc(upc);
  if (code) return `upc:${code}`;
  const name = (productName || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  return name ? `name:${name}` : '';
}

// Profile fingerprint: the exact rule set the verdict was computed against.
// Two users both labeled "Vegan" but with different ingredient_overrides must
// NOT share a cached verdict. Disclosure mode (profile null) gets its own
// stable fingerprint so it's still covered by the consistency guarantee.
//
// Keyed on what each restriction DOES, not just its name (2026-09-24). The
// old key was the category id alone, so anything that changed what a
// category blocks while keeping its id — the "may contain" warn-only setting
// is the first, docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md — kept serving the
// verdict cached before the change. Hashing the actual tag sets makes every
// future change of that kind safe by construction.
function restrictionKey(r) {
  const v = [...(r.violatingTags || [])].sort().join('+');
  const w = r.advisoryMode === 'warn' ? [...(r.advisoryTags || [])].sort().join('+') : '';
  return `${r.category}:${v}${w ? `~warn:${w}` : ''}`;
}

export function profileFingerprint(profile) {
  if (!profile || !profile.hasProfile) return 'disclosure';
  const restrictions = (profile.restrictions || []).map(restrictionKey).sort().join(',');
  const overrides = Object.entries(profile.overrides || {}).sort().map(([k, v]) => `${k}=${v}`).join(',');
  return `${profile.profileLabel || 'none'}|${restrictions}|${overrides}`;
}

// The tag set of a read, for storage alongside the verdict. Sorted + deduped
// so two reads that found the same things compare equal regardless of the
// order the ingredients happened to be listed in.
export function tagsOf(taggedIngredients) {
  const tags = (taggedIngredients || []).map((i) => i && i.tag).filter(Boolean);
  return [...new Set(tags)].sort();
}

// THE ONE ESCALATION. A cache hit normally serves the stored verdict verbatim
// — that is the whole point, and it is what makes a re-scan consistent even
// though the underlying read wobbles (see the measurement above).
//
// The exception: this read found a tag the stored verdict never accounted
// for. Serving a stale ✅ over a freshly-seen allergen is the one outcome
// worth breaking consistency for, so that case re-evaluates.
//
// The asymmetry is deliberate and runs one way only:
//
//   fewer tags than stored  → treat as a missed read. Serve stored. This is
//                             the common case per the measurement, and
//                             re-evaluating here is exactly the live bug.
//   new tag appears         → escalate. Re-evaluate on the UNION, so a
//                             violation seen on an earlier scan is never lost
//                             to this scan's omissions.
//
// MODEL-SOURCED TAGS DO NOT ESCALATE. A dictionary hit means the alias was
// literally on the label; a model tag is Claude's reading of a blurry panel
// (the same distinction verdict.js already draws for "Contains" vs "Might
// have"). Letting a model guess escalate would let one bad read pin a wrong
// ❌ onto a product for the full 90-day TTL — poisoning, with no way for the
// user to clear it. Dictionary hits carry no such risk: the text was there.
export function newHardTags(taggedIngredients, storedIngredients) {
  const known = new Set(tagsOf(storedIngredients));
  const fresh = (taggedIngredients || [])
    .filter((i) => i && i.tag && i.source !== 'model' && !known.has(i.tag))
    .map((i) => i.tag);
  return [...new Set(fresh)].sort();
}

// The union used when an escalation re-evaluates: this scan's ingredients,
// plus any stored ingredient whose tag this scan did not find. Keeping the
// INGREDIENTS (not just their tags) is what makes the re-evaluation real —
// evaluateVerdict reads each ingredient's tag, source and confidence, so a
// bare tag list could not be fed back into it.
//
// Current-scan entries win on a tag collision: when both reads saw the same
// thing, the fresher read's source/confidence is the better record of it.
export function mergeIngredients(taggedIngredients, storedIngredients) {
  const current = (taggedIngredients || []).filter(Boolean);
  const seen = new Set(current.map((i) => i.tag).filter(Boolean));
  const carried = (storedIngredients || []).filter((i) => i && i.tag && !seen.has(i.tag));
  return [...current, ...carried];
}

// Bump whenever the SHAPE of a cached entry changes — a stored object from an
// old shape is silently wrong under the new code, never an error you'd
// notice without this. Bumping changes every key, so old entries age out
// unread instead of being misread.
//
// (Changelog for v2..v11 removed 2026-08-24 — every one of those entries
// described a change to the OLD ingredient-fingerprint key, which no longer
// exists. The reasoning that outlived them is captured in the two rules
// below.)
//
// Two blind spots that history proved, and that still apply:
//
//   1. A change to MATCHING LOGIC (not to watchlist data) does not move
//      `ruleSetVersion()`, which hashes TAG_LIST + thresholds + CLAIM_RULES
//      only. v9→v10 and v10→v11 were both this. Bump manually for those.
//   2. `newHardTags` is now load-bearing for caching, not just for verdicts.
//      Changing what counts as a "hard" tag changes cache behaviour too, and
//      `ruleSetVersion()` will not notice. Bump manually.
//
// v11 → v12 (2026-08-24, W1): the key no longer contains the ingredient
// fingerprint, and the stored value gained `ingredients`. Both halves are
// shape changes; a v11 entry has no `ingredients` and would escalate on every
// hit.
//
// v12 → v13 (2026-09-24): the profile fingerprint now hashes each
// restriction's tag sets, not just its id (restrictionKey above). Every key
// changes, so every entry misses once — deliberate, and cheap with no real
// users yet.
//
// v13 → v14 (2026-09-24, same day): MATCHING logic changed — allergen
// statements are now read sentence by sentence (watchlist.js
// readAllergenStatement), so "Contains: soy" is a real soy tag, not a
// may-contain one. ruleSetVersion() doesn't see matching changes (blind spot
// 1 above), and a verdict cached under the old reading would keep telling a
// warn-only soy-allergic user ✅ on "Contains: soy".
const CACHE_SCHEMA_VERSION = 'v14';

// `opts` (weakSource / coverageInsufficient) is deliberately NOT in the key.
// rebuild-food.js relies on that: a weak Brave-sourced scan is allowed to HIT
// a strong label-sourced entry (real label data already read beats web copy
// read now), while never being allowed to WRITE one. Putting the flags in the
// key would give the weak scan its own slot, breaking that asymmetry in both
// directions at once.
export async function buildCacheKey(productName, upc, profile) {
  const identity = productIdentity(productName, upc);
  if (!identity) return null; // unidentifiable scan — not cacheable either way
  const id = await sha256Hex(identity);
  const fingerprint = await sha256Hex(profileFingerprint(profile));
  const ruleSet = await ruleSetVersion();
  return `verdictcache:${CACHE_SCHEMA_VERSION}:${ruleSet}:${id.slice(0, 16)}:${fingerprint.slice(0, 16)}`;
}

// 90 days — long enough that "the same product" stays consistent across
// normal re-purchases, short enough that a genuine reformulation eventually
// falls out rather than serving a stale verdict forever.
//
// The TTL now carries more weight than it did: a reformulation that REMOVES
// an ingredient no longer produces a fresh evaluation on its own (only added
// dictionary tags escalate — see newHardTags), so the TTL is the only thing
// that eventually clears it. That is the safe direction to be wrong in: the
// stale answer is the more cautious one.
const CACHE_TTL = 60 * 60 * 24 * 90;

// Returns { evald, ingredients } or null. Best-effort — a cache read/write
// failure must never block or alter the reply; it only means this scan skips
// the consistency guarantee this once.
export async function getCachedVerdict(env, key) {
  if (!key) return null;
  try {
    const raw = await env.KV.get(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    // Shape guard, same posture as readPending: anything unexpected is
    // treated as "no cache" rather than trusted into a verdict.
    if (!parsed || typeof parsed !== 'object' || !parsed.evald) return null;
    return {
      evald: parsed.evald,
      ingredients: Array.isArray(parsed.ingredients) ? parsed.ingredients : [],
    };
  } catch {
    return null;
  }
}

export async function setCachedVerdict(env, key, evald, ingredients) {
  if (!key) return;
  try {
    await env.KV.put(
      key,
      JSON.stringify({ evald, ingredients: ingredients || [] }),
      { expirationTtl: CACHE_TTL },
    );
  } catch {}
}
