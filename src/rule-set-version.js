// ============================================
// rule-set-version.js — INGREDIENT_ENGINE_SPEC.md §4 "Cache invalidation".
//
// verdict-cache.js's CACHE_SCHEMA_VERSION is bumped BY HAND whenever the
// SHAPE of a cached evald object changes — that's a code review decision,
// documented inline there with a full changelog. It is NOT bumped for a
// data change (a new alias, a retuned threshold), and the comment above it
// says so explicitly: adding an alias or retuning a cutoff is not a shape
// change, so nobody bumps it, and a stale ✅ from a rule set that no longer
// exists keeps serving for up to 90 days.
//
// ruleSetVersion() closes that gap by removing the human step for DATA
// changes specifically: it hashes watchlist.js's TAG_LIST plus the
// nutrition thresholds, memoized once per isolate. Any alias, category,
// attribute or threshold change moves the hash, which moves the cache key,
// which age out every entry computed under the old data on its own.
//
// Deliberately separate from CACHE_SCHEMA_VERSION, not a replacement for it:
// shape changes still need a human decision (does the renderer degrade
// gracefully without the new field, or does every cached entry need to go).
// Data changes don't need that judgement call — they should just work.
// ============================================
import { TAG_LIST } from './watchlist.js';
import { HIGH_SOLID, HIGH_LIQUID, LOW_FIBER_SOLID } from './nutrition-claims.js';
import { CLAIM_RULES } from './label-claims.js';

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Sorted-key JSON so a harmless field-reorder refactor in watchlist.js can
// never move the hash on its own — only an actual content change should
// invalidate the cache. Array order IS preserved (TAG_LIST's order is
// concern priority and genuinely affects matching, per watchlist.js's own
// "first matching tag wins" rule), so arrays are walked in place while only
// object keys are sorted.
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// Memoized: TAG_LIST and the thresholds are static module-level data, so
// this can never change within one running isolate — no reason to re-hash
// (and re-await crypto.subtle) on every scan.
let cached = null;
export async function ruleSetVersion() {
  if (cached) return cached;
  const payload = stableStringify({
    tags: TAG_LIST,
    thresholds: { HIGH_SOLID, HIGH_LIQUID, LOW_FIBER_SOLID },
    // Printed free-from claims (2026-08-22). Same rule as the two above:
    // this is DATA that decides verdicts, so changing it must age out every
    // entry computed under the old version by itself. Adding a language to
    // the gluten-free patterns is the same kind of edit as adding a
    // watchlist alias, and would be just as invisible on already-cached
    // products without this.
    claims: CLAIM_RULES,
  });
  cached = (await sha256Hex(payload)).slice(0, 12);
  return cached;
}
