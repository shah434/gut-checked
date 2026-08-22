// ============================================
// verdict-cache.js — verdict consistency cache (F2, PRD P1-29e).
// "Same product identity + same effective profile → same verdict." A trust
// requirement, not a latency optimization: re-scanning a product must never
// silently produce a different answer.
//
// Scope note: with no barcode/perceptual-image-hash today, a scan's identity
// is only knowable AFTER Claude reads the label (productName from branch B,
// or the extracted ingredient list for branch A) — so this cannot skip the
// Claude call. What it guarantees is narrower but is the literal ask: once
// identity is known, a noisy re-extraction of the SAME product can never
// flip the verdict the user already saw and trusted.
//
// buildCacheKey is pure (easy to test); get/set are the only KV I/O.
//
// The key carries TWO independent versions (INGREDIENT_ENGINE_SPEC.md §4):
// CACHE_SCHEMA_VERSION below (manual — bumped on a code review decision
// about the cached object's SHAPE) and ruleSetVersion() from
// rule-set-version.js (automatic — a hash of watchlist.js + the nutrition
// thresholds, so a DATA change invalidates on its own with no human step).
// ============================================

import { ruleSetVersion } from './rule-set-version.js';

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Product identity: the product NAME alone (branch B) or the ingredient
// fingerprint alone (branch A, when no name was read) — PLUS the ingredient
// fingerprint always (2026-08-19).
//
// The fingerprint is the "what was actually read" half, and it is what makes
// a re-scan of a CHANGED label produce a fresh verdict instead of a stale
// cache hit. Before this change, identity was name-only whenever a name
// existed, so a reformulated product that was re-photographed (or whose OFF
// record updated) served the OLD verdict for up to 90 days even though the
// pipeline had just re-read the new label. Now a re-read of the same label
// yields the same fingerprint and still hits (consistency preserved), while
// a genuinely different read yields a different key and a fresh evaluation.
// The deliberate cost: OCR/extraction noise on a re-scan of the SAME
// unchanged label can also miss the cache — that re-scan re-evaluates,
// which is never wrong, just not cached. Names sorted + lowercased so
// trivial casing/whitespace noise doesn't fragment the cache.
function productIdentity(productName, taggedIngredients) {
  const names = (taggedIngredients || []).map((i) => (i.name || '').trim().toLowerCase()).filter(Boolean).sort();
  const ingredientFingerprint = names.join('|');
  if (productName && productName.trim()) {
    return `name:${productName.trim().toLowerCase()}|ingredients:${ingredientFingerprint}`;
  }
  return `ingredients:${ingredientFingerprint}`;
}

// Profile fingerprint: the exact rule set the verdict was computed against.
// Two users both labeled "Vegan" but with different ingredient_overrides must
// NOT share a cached verdict. Disclosure mode (profile null) gets its own
// stable fingerprint so it's still covered by the consistency guarantee.
function profileFingerprint(profile) {
  if (!profile || !profile.hasProfile) return 'disclosure';
  const restrictions = (profile.restrictions || []).map((r) => r.category).sort().join(',');
  const overrides = Object.entries(profile.overrides || {}).sort().map(([k, v]) => `${k}=${v}`).join(',');
  return `${profile.profileLabel || 'none'}|${restrictions}|${overrides}`;
}

// Bump whenever the SHAPE of a cached evald object changes (new/renamed
// fields renderVerdict or evaluateVerdict depend on) — a stored object from
// an old shape is silently wrong under the new code (e.g. notable's
// {category, text} → {category, name} rename, 2026-07-25, produced literal
// "undefined" bullets on a cache hit), never an error you'd notice without
// this. Bumping changes every key, so old entries just age out unread
// instead of being misread.
//
// v2 → v3 (2026-07-25, verdict-mode minimal redesign): added `violations`
// (every violating ingredient, not just `deciding`) and `allergens` (every
// allergy-tier ingredient present) to evaluateWithProfile's output.
// renderVerdict degrades gracefully without them (falls back to `deciding`
// alone, omits the "Note" section) rather than crashing — but silently
// omitting "Note" would mean a stale-cached verdict drops the P1-29b
// non-negotiable allergy self-check entirely, not just show it differently.
// That's a correctness gap, not just a cosmetic one, so bump anyway.
//
// v3 → v4 (same day, live-testing follow-up): `allergens`' CONTENT changed,
// not just its presence — it now excludes tags already covered by a
// confirmed restriction (previously included them, duplicating the Why?
// line). A v3-cached entry from the few minutes between those two deploys
// would still show the over-inclusive list, so bump again rather than let a
// handful of scans serve the pre-fix behavior until they age out.
// v4 → v5 (2026-07-28) — TWO content changes, either of which alone would
// justify the bump:
//
//  - 'sunth' (dried ginger powder) was removed from other_root_veg's aliases,
//    because dried ginger is PERMITTED. A v4 entry cached before that still
//    says ❌ for a Jain user on a product containing it, and would keep
//    saying so for the full 90-day TTL — flagging permitted food, which is
//    exactly the bug the alias removal fixed.
//  - `profileParts` was added to the evald object. Without it renderVerdict
//    falls back to the old phrasing, so a v4 entry would still render
//    "_Not suitable for your garlic diet_" (a personal rule described as a
//    diet) and the flat "Checked as: Vegetarian · Peanut allergy" instead of
//    "· no peanut".
//
// Same reasoning as v3 → v4: don't let a stale entry serve pre-fix behaviour
// until it ages out.
//
// v5 → v6 (2026-08-10): weak-source capping. Before this, a Brave-sourced scan
// could be cached as a confident ✅ (the live Mountain Dew case — "Vegetarian"
// with no ingredients actually read). That cached entry is wrong under the new
// rule and would otherwise keep answering the SAME wrong way for up to 90 days,
// defeating the entire fix on exactly the products it exists to protect. Every
// entry gets recomputed once; cheap, and correct beats fast here.
// v6 → v7 (2026-08-12): an ambiguity landing on a declared allergy now returns
// a hard ❌ instead of ❓ (verdict-eval.js, isAllergyRestriction). Every cached
// ❓ for a peanut/tree_nut/sesame/soy/shellfish user is wrong under the new rule
// and would otherwise keep serving "your call" for up to 90 days — on exactly
// the scans this change exists to protect. Same reasoning as v5 → v6.
// v7 → v8 (2026-08-12): `violations[].source` added, and the renderer now
// depends on it to choose "Contains" vs "Might have". A v7 entry has no
// `source`, so every cached ❌ would render as the confident "Contains" —
// including the model-guessed allergens v7 itself introduced. Same reasoning
// as every bump above: don't let a stale entry serve pre-fix behaviour.
// v8 → v9 (2026-08-12): a Vegetarian base diet now forbids egg. Every cached
// ✅ for a vegetarian user on an egg-containing product is wrong under the new
// rule, and would keep saying ✅ for up to 90 days on exactly the products
// this fixes.
// v9 → v9 (2026-08-15): no bump needed for the ruleSetVersion addition
// below — it inserts a NEW segment into the key string, so every key this
// deploy produces already differs from every key before it, which is the
// same self-invalidating effect a bump exists to create. CACHE_SCHEMA_VERSION
// stays reserved for changes to the cached evald object's shape, per the
// full changelog above.
// v9 → v10 (2026-08-16): rebuild-food.js now merges a "Contains:" label
// declaration (parseContainsStatement, INGREDIENT_ENGINE_SPEC.md build step
// 8a) into taggedIngredients before evaluateVerdict runs. This is new CODE
// in the merge sequence, not new watchlist.js data — ruleSetVersion's hash
// (TAG_LIST + thresholds only) does not move for it, so without this bump a
// product cached the day before this ships would keep serving its
// pre-declaration verdict for up to the 90-day TTL, same failure every
// bump above exists to prevent.
// v10 → v11 (2026-08-17): aliasPresent()'s plural regex (watchlist.js) fixed
// to match -o -> -oes plurals ("potatoes", "tomatoes"), not just a bare
// trailing "s". Same blind spot as v9 → v10: this is a change to the
// MATCHING ALGORITHM, not to TAG_LIST's data, so ruleSetVersion's hash never
// moves for it either — caught live when a Jain profile's potato rule still
// missed Kettle chips (verdict=safe, cache=hit) on the FIRST scan after this
// exact fix was deployed, because the pre-fix ✅ was already sitting in KV
// under a key this fix does not change.
// v11 → v11 (2026-08-19): productIdentity now appends the ingredient
// fingerprint to the name segment (see its comment) — a NEW SEGMENT in the
// key string, so every key this deploy produces already differs from every
// key before it, which is the same self-invalidating effect a bump exists to
// create. CACHE_SCHEMA_VERSION stays reserved for changes to the cached evald
// object's shape, per the changelog above.
// v11 → v11 (2026-08-22): printed free-from claims (label-claims.js) can now
// clear a ❓, and the cached evald gained a `resolvedSafe` field recording
// which tags were cleared. Both would normally argue for a bump — the first
// is a MATCHING-ALGORITHM change, whose blind spot v9→v10 and v10→v11 both
// describe (a stale ❓ would keep serving on every product already in KV for
// the full 90-day TTL, so the fix would be invisible to exactly the users who
// had already hit the bug); the second is a shape change (a pre-v11 entry has
// no resolvedSafe, so the snapshot written from it records that nothing was
// cleared, and "Explain more" then contradicts the ✅ the user just read —
// the weakSource bug's exact shape, 2026-08-21).
// No bump is needed for either, because label-claims.js's CLAIM_RULES was
// added to ruleSetVersion()'s hashed payload in the same change: every key
// this deploy produces already differs from every key before it, which is the
// same self-invalidating effect a bump exists to create. Same reasoning as
// the v11 → v11 entry directly above.
const CACHE_SCHEMA_VERSION = 'v11';

export async function buildCacheKey(productName, taggedIngredients, profile) {
  const identity = await sha256Hex(productIdentity(productName, taggedIngredients));
  const fingerprint = await sha256Hex(profileFingerprint(profile));
  const ruleSet = await ruleSetVersion();
  return `verdictcache:${CACHE_SCHEMA_VERSION}:${ruleSet}:${identity.slice(0, 16)}:${fingerprint.slice(0, 16)}`;
}

// 90 days — long enough that "the same product" stays consistent across
// normal re-purchases, short enough that a genuine recipe reformulation
// eventually falls out of the cache rather than serving a stale verdict
// forever. No code currently invalidates it early; that's a deliberate
// simplicity trade-off for Phase 1 (content-team process, not automated).
const CACHE_TTL = 60 * 60 * 24 * 90;

// Best-effort — a cache read/write failure must never block or alter the
// reply; it only means this scan skips the consistency guarantee this once.
export async function getCachedVerdict(env, key) {
  try {
    const raw = await env.KV.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function setCachedVerdict(env, key, evald) {
  try {
    await env.KV.put(key, JSON.stringify(evald), { expirationTtl: CACHE_TTL });
  } catch {}
}
