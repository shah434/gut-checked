// ============================================
// database.js — Supabase + KV write-through cache
// ============================================
// KV is a speed layer only — Supabase is always the source of truth.
// Write order: Supabase first, KV second. KV failures are logged
// but non-fatal; the next getUser falls back to Supabase automatically.
// ============================================

import { hashPhone } from './utils.js';

const KV_USER_PREFIX = 'user:';
const KV_USER_TTL = 86400; // 24h safety net — not the freshness mechanism

// ── Private KV helpers ──────────────────────────────────────────────────────

async function getUserFromKV(phone, env) {
  try {
    const cached = await env.KV.get(`${KV_USER_PREFIX}${phone}`);
    if (cached) return JSON.parse(cached);
  } catch (err) {
    console.log(`[cache] kv_read_error phone=${await hashPhone(phone)} err=${err.message}`);
  }
  return null;
}

async function writeUserToKV(phone, user, env) {
  try {
    await env.KV.put(
      `${KV_USER_PREFIX}${phone}`,
      JSON.stringify(user),
      { expirationTtl: KV_USER_TTL }
    );
  } catch (err) {
    console.log(`[cache] kv_write_error phone=${await hashPhone(phone)} err=${err.message}`);
    // Non-fatal — next getUser will fall back to Supabase
  }
}

// Merge fields into KV only — no Supabase write.
// Use for temporary flags (e.g. pending_strictness_ask) where speed matters
// and the Supabase write can be deferred to ctx.waitUntil.
async function mergeUserKVOnly(phone, fields, env) {
  try {
    const cached = await env.KV.get(`${KV_USER_PREFIX}${phone}`);
    if (cached) {
      const user = JSON.parse(cached);
      await env.KV.put(
        `${KV_USER_PREFIX}${phone}`,
        JSON.stringify({ ...user, ...fields }),
        { expirationTtl: KV_USER_TTL }
      );
    }
  } catch (err) {
    console.log(`[cache] kv_merge_error phone=${await hashPhone(phone)} err=${err.message}`);
  }
}

// ── Public functions ────────────────────────────────────────────────────────

// Fetch pending_action directly from Supabase — always fresh, never stale.
// Run this in parallel with getUser so it adds no wall-clock latency.
// Always reads profile fields fresh from Supabase — KV is unreliable for these
// because KV eventual consistency means a write at one edge PoP may not be
// visible at another PoP for up to 60s.
//
// Uses select=* rather than naming columns: staging and prod have DIVERGENT
// schemas during the pivot (staging dropped community/strictness in migration
// 007; prod hasn't added the new columns until 005 runs), and a select naming
// a column that doesn't exist 400s the WHOLE query. select=* returns whatever
// columns exist in each environment, so the refresh works on both.
//
// Returns:
//   { exists: true, ...profileFields } — user found (new + old columns as present)
//   { exists: false }                  — no row (KV ghost)
//   undefined                          — fetch error
const PROFILE_SELECT_FIELDS = [
  'strictness', 'community', 'city', 'language',                 // legacy
  'religious_overlay', 'overlay_strictness', 'base_diet',        // pivot
  'confirmed_profiles', 'restricted_ingredients', 'ingredient_overrides',
];
export async function fetchProfile(phone, env) {
  try {
    const res = await fetch(
      `${env.SUPABASE_URL}/rest/v1/users?phone_number=eq.${encodeURIComponent(phone)}&select=*&limit=1`,
      { headers: { apikey: env.SUPABASE_KEY, Authorization: `Bearer ${env.SUPABASE_KEY}` } }
    );
    const data = await res.json();
    if (!res.ok || !Array.isArray(data)) {
      console.log(`[db] fetchProfile http_error status=${res.status}`);
      return undefined;
    }
    if (data.length === 0) return { exists: false };
    const row = data[0];
    const profile = { exists: true };
    // Only surface fields that are actually present in this env's schema, so
    // the caller's reconciliation never overwrites a live value with undefined.
    for (const f of PROFILE_SELECT_FIELDS) {
      if (row[f] !== undefined) profile[f] = row[f];
    }
    console.log(`[db] fetchProfile_ok religious_overlay=${profile.religious_overlay} community_key_present=${'community' in profile} base_diet=${profile.base_diet} confirmed_profiles=${JSON.stringify(profile.confirmed_profiles)}`);
    return profile;
  } catch (err) {
    console.log(`[db] fetchProfile_error phone=${await hashPhone(phone)} err=${err.message}`);
    return undefined;
  }
}

// Back-fill the legacy in-memory fields (community, strictness) from the new
// pivot columns when the old ones are absent (staging dropped them). Keeps the
// ~8 legacy read sites — the Jain THRESHOLD path, calendar gating, prompt
// building — working WITHOUT touching each call site. Mutates and returns user.
// swaminarayan ⇒ community 'baps' (its legacy identity); other overlays ⇒ jain
// only when the overlay is actually jain, else leaves community unset (the
// legacy code treats a non-jain/non-baps community as the default lens).
export function normalizeUserProfile(user) {
  if (!user) return user;
  if (user.community == null && user.religious_overlay != null) {
    user.community = user.religious_overlay === 'swaminarayan' ? 'baps'
      : user.religious_overlay === 'jain' ? 'jain'
      : user.community;
  }
  if (user.strictness == null && user.overlay_strictness != null) {
    user.strictness = user.overlay_strictness;
  }
  return user;
}

// Run this in parallel with getUser so it adds no wall-clock latency.
// The result overwrites user.pending_action from the KV cache.
// Returns:
//   { exists: true,  pending_action: string|null } — user found in Supabase
//   { exists: false }                               — no Supabase row (KV ghost)
//   undefined                                       — fetch error; caller falls back to KV
export async function fetchPendingAction(phone, env) {
  try {
    const res = await fetch(
      `${env.SUPABASE_URL}/rest/v1/users?phone_number=eq.${encodeURIComponent(phone)}&select=pending_action&limit=1`,
      {
        headers: {
          apikey: env.SUPABASE_KEY,
          Authorization: `Bearer ${env.SUPABASE_KEY}`
        }
      }
    );
    const data = await res.json();
    if (!res.ok || !Array.isArray(data)) {
      // HTTP error or unexpected shape — treat as fetch error, not as missing row
      console.log(`[db] fetchPendingAction http_error status=${res.status}`);
      return undefined;
    }
    if (data.length === 0) {
      return { exists: false };
    }
    const pending_action = data[0]?.pending_action ?? null;
    console.log(`[db] fetchPendingAction status=${res.status} rows=1 val=${JSON.stringify(pending_action)?.slice(0,60)}`);
    return { exists: true, pending_action };
  } catch (err) {
    console.log(`[cache] fetchPendingAction_error phone=${await hashPhone(phone)} err=${err.message}`);
    return undefined; // undefined = caller should fall back to KV value
  }
}

export async function getUser(phone, env) {
  // KV first (~5ms on hit)
  const cached = await getUserFromKV(phone, env);
  if (cached) {
    console.log(`[cache] hit phone=${await hashPhone(phone)}`);
    return cached;
  }

  // Cache miss — fetch from Supabase, then cache the result
  console.log(`[cache] miss phone=${await hashPhone(phone)}`);
  const t = Date.now();
  const res = await fetch(
    `${env.SUPABASE_URL}/rest/v1/users?phone_number=eq.${encodeURIComponent(phone)}&limit=1`,
    {
      headers: {
        apikey: env.SUPABASE_KEY,
        Authorization: `Bearer ${env.SUPABASE_KEY}`
      }
    }
  );
  const data = await res.json();
  console.log(`[cache] supabase_getUser=${Date.now() - t}ms status=${res.status}`);

  if (!res.ok || !Array.isArray(data)) {
    console.log(`[cache] supabase_getUser_error status=${res.status} body=${JSON.stringify(data)}`);
    return undefined; // undefined = fetch error (caller must not treat as new user)
  }

  const user = data[0] || null; // null = genuinely new user
  if (user) await writeUserToKV(phone, user, env);
  return user;
}

export async function createUser(phone, fields, env) {
  const res = await fetch(
    `${env.SUPABASE_URL}/rest/v1/users`,  // POST — no phone in URL
    {
      method: 'POST',
      headers: {
        apikey: env.SUPABASE_KEY,
        Authorization: `Bearer ${env.SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation'
      },
      body: JSON.stringify({ phone_number: phone, ...fields })
    }
  );
  const data = await res.json();
  console.log(`[db] createUser status=${res.status}`);
  if (!Array.isArray(data) || !data[0]) {
    console.log(`[db] createUser_error status=${res.status} body=${JSON.stringify(data)}`);
  }
  const user = data[0];
  // Cache the new user immediately so their second message is a KV hit
  if (user) await writeUserToKV(phone, user, env);
  return user;
}

// Users with a non-empty reminder queue. Filtering the actual due/unsent items
// happens in JS (PostgREST can't index into the JSONB array cheaply). At small
// scale a select over the few rows with reminders is fine; add the gin index in
// migration 001 once the row count grows.
export async function fetchUsersWithDueReminders(env) {
  try {
    const url = `${env.SUPABASE_URL}/rest/v1/users?scheduled_reminders=neq.${encodeURIComponent('[]')}&select=phone_number,scheduled_reminders,last_message_at`;
    const res = await fetch(url, {
      headers: {
        apikey: env.SUPABASE_KEY,
        Authorization: `Bearer ${env.SUPABASE_KEY}`,
      },
    });
    if (!res.ok) {
      console.log(`[db] fetchUsersWithDueReminders http_error status=${res.status}`);
      return [];
    }
    return await res.json();
  } catch (err) {
    console.log(`[db] fetchUsersWithDueReminders error=${err.message}`);
    return [];
  }
}

// Read a user's reminder queue FRESH from Supabase (source of truth), bypassing
// KV. Used by cancel + commit so a stale cross-PoP KV copy can't make us miss
// or clobber a just-set reminder. Returns [] on any miss/error.
export async function fetchScheduledReminders(phone, env) {
  try {
    const res = await fetch(
      `${env.SUPABASE_URL}/rest/v1/users?phone_number=eq.${encodeURIComponent(phone)}&select=scheduled_reminders&limit=1`,
      { headers: { apikey: env.SUPABASE_KEY, Authorization: `Bearer ${env.SUPABASE_KEY}` } }
    );
    if (!res.ok) {
      console.log(`[db] fetchScheduledReminders http_error status=${res.status}`);
      return [];
    }
    const rows = await res.json();
    const arr = rows?.[0]?.scheduled_reminders;
    return Array.isArray(arr) ? arr : [];
  } catch (err) {
    console.log(`[db] fetchScheduledReminders error=${err.message}`);
    return [];
  }
}

export async function deleteUser(phone, env) {
  // 1. Supabase first — hard delete the row
  const res = await fetch(
    `${env.SUPABASE_URL}/rest/v1/users?phone_number=eq.${encodeURIComponent(phone)}`,
    {
      method: 'DELETE',
      headers: {
        apikey: env.SUPABASE_KEY,
        Authorization: `Bearer ${env.SUPABASE_KEY}`
      }
    }
  );
  if (!res.ok) {
    const errBody = await res.text();
    console.log(`[db] deleteUser_error status=${res.status} body=${errBody.slice(0, 200)}`);
    return; // Don't clear KV if Supabase delete failed — row still exists
  }

  // 2. Clear KV cache entry only after confirmed Supabase delete
  try {
    await env.KV.delete(`${KV_USER_PREFIX}${phone}`);
  } catch (err) {
    console.log(`[cache] kv_delete_error phone=${await hashPhone(phone)} err=${err.message}`);
  }

  console.log(`[db] user_deleted phone=${await hashPhone(phone)}`);
}

export async function setFlagKV(phone, fields, env) {
  return mergeUserKVOnly(phone, fields, env);
}

// Invalidate the KV cache entry for a user, forcing the next getUser to
// read fresh data from Supabase. Use after writes where KV consistency
// matters (e.g. city saves) to avoid stale reads on other edge nodes.
export async function invalidateUserKV(phone, env) {
  try {
    await env.KV.delete(`${KV_USER_PREFIX}${phone}`);
  } catch (err) {
    console.log(`[cache] kv_invalidate_error phone=${await hashPhone(phone)} err=${err.message}`);
  }
}

export async function updateUser(phone, fields, env) {
  // 1. Supabase first — source of truth
  const patchRes = await fetch(
    `${env.SUPABASE_URL}/rest/v1/users?phone_number=eq.${encodeURIComponent(phone)}`,
    {
      method: 'PATCH',
      headers: {
        apikey: env.SUPABASE_KEY,
        Authorization: `Bearer ${env.SUPABASE_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(fields)
    }
  );
  if (!patchRes.ok) {
    const errBody = await patchRes.text();
    console.log(`[db] updateUser_error status=${patchRes.status} fields=${JSON.stringify(Object.keys(fields))} body=${errBody.slice(0,200)}`);
  }

  // 2. KV update — invalidate by default (architect review #3), merge is the
  // explicit opt-in exception. This used to be the other way round (a small
  // PROFILE_FIELDS allowlist triggered invalidation, everything else merged
  // by default) — that default is what let history_1..3 go stale in KV
  // after a direct Supabase edit bypassed the app's own write path (the
  // merge branch happily re-merged the OLD cached values forever, since
  // nothing ever told it those specific fields needed a refresh). Inverting
  // means a NEW field added to any updateUser call site with no updates
  // here defaults to the SAFE behavior (invalidate, one extra Supabase read
  // next message) instead of the unsafe one (silently stale merge).
  // MERGE_ONLY_FIELDS is an exhaustive accounting of every field this
  // codebase currently writes via updateUser that ISN'T profile identity —
  // high write frequency (most fire on every message), low staleness risk
  // (the app is the only writer, so a merge always reflects what THIS
  // request itself just computed). Grep `updateUser(` across the repo
  // before removing anything from this set — it exists to keep runtime
  // behavior/cost identical to before this change, not to add new caching.
  const MERGE_ONLY_FIELDS = new Set([
    'pending_action',
    'history_1_q', 'history_1_a', 'history_2_q', 'history_2_a', 'history_3_q', 'history_3_a',
    'message_count', 'last_message_at',
    'flag_hits', 'scheduled_reminders', 'declined_asks',
    'diet_ask_sent_at', 'pantry_check_started_at', 'pantry_check_count', 'pantry_check_flagged_count',
    'kitchen_report_offered_at',
  ]);
  const keys = Object.keys(fields);
  const touchesMergeOnly = keys.length > 0 && keys.every(k => MERGE_ONLY_FIELDS.has(k));

  try {
    if (touchesMergeOnly) {
      const cached = await env.KV.get(`${KV_USER_PREFIX}${phone}`);
      if (cached) {
        const user = JSON.parse(cached);
        await env.KV.put(
          `${KV_USER_PREFIX}${phone}`,
          JSON.stringify({ ...user, ...fields }),
          { expirationTtl: KV_USER_TTL }
        );
      }
    } else {
      await env.KV.delete(`${KV_USER_PREFIX}${phone}`);
    }
  } catch (err) {
    console.log(`[cache] kv_update_error phone=${await hashPhone(phone)} err=${err.message}`);
  }
}