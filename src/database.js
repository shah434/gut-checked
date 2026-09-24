// ============================================
// database.js — Supabase + KV write-through cache
// ============================================
// KV is a speed layer only — Supabase is always the source of truth.
// Write order: Supabase first, KV second. KV failures are logged
// but non-fatal; the next getUser falls back to Supabase automatically.
// ============================================

import { hashPhone } from './utils.js';
// Deletion-time cleanup only (see deleteUser). Neither module imports this
// one, so there is no cycle.
import { deleteWhySnapshots } from './why-snapshot.js';
import { deleteSessionsForPhone } from './select-session.js';
import { deleteRuleUndos } from './rule-undo.js';
import { deletePendingPhoto } from './pending-photo.js';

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
// Uses select=* rather than naming columns — cheap insurance against a future
// schema change 400ing the whole query; not required for any CURRENT
// environment gap, since migration 007's column drop is now applied to both
// staging and prod (verified 2026-07-24) and every remaining field here is
// present everywhere.
//
// Returns:
//   { exists: true, ...profileFields } — user found
//   { exists: false }                  — no row (KV ghost)
//   undefined                          — fetch error
//
// EXPORTED as the one list (2026-09-24): worker.js used to keep its own
// hand-copied subset for the reconciliation that overwrites the KV copy, and
// the two had already drifted (rule_added_at was fetched fresh here but never
// copied over KV there). A verdict-deciding field missing from the worker's
// list is read from KV — up to 60s stale — which for rule_advisory_warn would
// mean "switch back to strict, scan straight away" still getting the old
// warn-only result. One list, imported by both, cannot drift.
export const PROFILE_SELECT_FIELDS = [
  'city', 'language',
  'religious_overlay', 'base_diet',
  'confirmed_profiles', 'restricted_ingredients', 'ingredient_overrides',
  // Absent until migration 017 runs; profile-edit.js gates every write on it
  // being present here, so an un-migrated environment simply shows no dates.
  'rule_added_at',
  // Absent until migration 023 runs; same gate, same fallback (verdict.js
  // §3.2's "and you said no egg" line simply never fires).
  'rule_first_hit_baseline',
  // Absent until migration 031 runs; same gate (profile-edit.js's
  // ADVISORY_WARN_FIELD) — un-migrated means the "may contain" question is
  // never asked and every allergy stays strict.
  'rule_advisory_warn',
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
    console.log(`[db] fetchProfile_ok religious_overlay=${profile.religious_overlay} base_diet=${profile.base_diet} confirmed_profiles=${JSON.stringify(profile.confirmed_profiles)}`);
    return profile;
  } catch (err) {
    console.log(`[db] fetchProfile_error phone=${await hashPhone(phone)} err=${err.message}`);
    return undefined;
  }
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
    const url = `${env.SUPABASE_URL}/rest/v1/users?scheduled_reminders=neq.${encodeURIComponent('[]')}&select=phone_number,scheduled_reminders,last_message_at,paused`;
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

// Returns TRUE only when the account really went. The caller sends the
// goodbye message, and it used to send it unconditionally while this function
// returned quietly on a failed DELETE — so a Supabase hiccup told someone
// they had been removed while their row sat there untouched
// (docs/SPEC_BUG_FIXES_2026-09-14.md §1). Same discipline updateUser already
// offers with { ok }: report what happened and let the caller decide.
export async function deleteUser(phone, env) {
  // Injected DELETE failure — see FAULT_DELETE_PHONE_PREFIX. Returns `false`
  // before touching anything, which is precisely what a rejected Supabase
  // DELETE returns below, so the caller is exercised as a real outage would
  // exercise it: KV untouched, the four cleanups unrun, and the goodbye
  // unreachable.
  if (env?.TEST_FAIL_WRITES === 'true' && String(phone || '').startsWith(FAULT_DELETE_PHONE_PREFIX)) {
    console.log(`[db] test_fault_injected_delete phone=${await hashPhone(phone)}`);
    return false;
  }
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
    // Don't clear KV if Supabase delete failed — row still exists. And don't
    // run the cleanups below: the account survives, so its snapshots, sessions
    // and undo rows must survive with it.
    return false;
  }

  // 2. The four phone-keyed tables that do NOT cascade.
  //
  // Only scan_history has ON DELETE CASCADE (migration 006). These four are
  // keyed by phone_number with no foreign key, so before this they outlived
  // the account — all verified live on 2026-09-14
  // (docs/SPEC_BUG_FIXES_2026-09-14.md §3):
  //
  //   why_snapshots   24h   "why" replayed the deleted scan, profile and all
  //   select_sessions  7d   the old settings link still WROTE to the account
  //                         recreated afterwards, and messaged the user
  //   rule_undos      15m   tapping the old Undo put a deleted rule back on
  //                         the new account
  //   pending_photos  10m   (same shape; untested — needs a photo)
  //
  // The confirmation the user just accepted says "permanently removes your
  // account and all saved data", so this is what makes that sentence true.
  //
  // allSettled, not all: one failed cleanup must not abort the others or the
  // deletion itself — a leftover row is bad, four leftover rows are worse.
  // Failures are logged individually rather than swallowed, because a row
  // that survives a deletion is a privacy problem and should be visible.
  const cleanups = await Promise.allSettled([
    deleteWhySnapshots(env, phone),
    deleteSessionsForPhone(env, phone),
    deleteRuleUndos(env, phone),
    deletePendingPhoto(env, phone),
  ]);
  const cleanupNames = ['why_snapshots', 'select_sessions', 'rule_undos', 'pending_photos'];
  cleanups.forEach((r, i) => {
    if (r.status === 'rejected') {
      console.log(`[db] delete_cleanup_failed table=${cleanupNames[i]} err=${r.reason?.message || r.reason}`);
    }
  });

  // 3. Clear KV cache entry only after confirmed Supabase delete
  try {
    await env.KV.delete(`${KV_USER_PREFIX}${phone}`);
  } catch (err) {
    console.log(`[cache] kv_delete_error phone=${await hashPhone(phone)} err=${err.message}`);
  }

  console.log(`[db] user_deleted phone=${await hashPhone(phone)}`);
  return true;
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

// Returns { ok, row }. `row` is the PATCHed row Supabase sends back, or null
// if the write failed OR matched no row — PostgREST returns 200 with an EMPTY
// array when a filter matches nothing, so "ok" alone can't tell a real write
// apart from a no-op (PRD-select-form.md §7.4). Every existing caller ignores
// the return value, so this changed nothing about their behaviour; the select
// form is the first caller that needs to know whether its write actually
// landed, and it reads `row` rather than adding a second write path
// (§7.2.1 — a second `updateUserVerified` would mean a second copy of the
// MERGE_ONLY_FIELDS/KV logic below, which is the exact kind of drift this
// file has already been rewritten once to stop).
// What to send when a profile write did not land. Mirrors CLAUDE_UNAVAILABLE's
// job for the API: one string, one meaning, so a failed save never reaches the
// user dressed as a success. Lives here because this is the module that knows
// a write failed.
//
// It says what is TRUE (nothing changed) rather than apologising vaguely — the
// user needs to know their rule is not set, because the next scan will be
// judged without it.
export const PROFILE_WRITE_FAILED =
  "Something went wrong on my end and that didn't save — your settings are unchanged. Please try again in a moment.";

// Fault injection for the failed-write path (B1, 2026-09-17).
//
// B1 was only ever HALF closable by reading code: the announcing paths could be
// audited, but "does the user actually get PROFILE_WRITE_FAILED when the write
// fails?" cannot be answered without making a write fail. The fix spec said so
// outright — "the failure path itself is unproven — it needs fault injection" —
// and it stayed unproven for three days because there was no way to trigger it.
//
// Two independent guards, both required:
//   1. `TEST_FAIL_WRITES` must be "true". It is "false" in the top-level
//      [vars] block, so prod is off by explicit value, not by omission — the
//      same shape TEST_IMAGE_HOOK and SWAP_ENABLED use, for the same reason:
//      absence should never be the thing that keeps a test hook shut.
//   2. The phone must be in a RESERVED range that no real number can occupy.
//      555-01xx is the North American fiction block, and the 1999995501
//      prefix below is longer than any real E.164 subscriber number reaches in
//      that block. So even with the flag on, a live user's write can never be
//      failed by this.
//
// It returns the same shape a genuine failure returns, so every caller is
// exercised exactly as it would be by a real Supabase outage — no special case
// reaches the code being tested.
const FAULT_PHONE_PREFIX = '1999995501';

// A SECOND reserved prefix, for failing the account DELETE only (test-plan row
// 12.3.7, wired 2026-09-17). It has to be separate from the one above: the
// delete path calls updateUser first (resolveDeleteConfirm clears
// pending_action before deleting), and the profile has to be set up at all, so
// a phone whose every write fails could never reach the code under test.
//
// On this prefix updateUser behaves NORMALLY and only deleteUser fails — which
// is exactly the real-world shape this row is about: Supabase answers the
// PATCH and rejects the DELETE.
//
// Same two guards as above: TEST_FAIL_WRITES must be "true" (it is "false" in
// prod's [vars] by explicit value), and the number is in the 555-01xx fiction
// block, longer than any real subscriber number reaches.
const FAULT_DELETE_PHONE_PREFIX = '1999995502';

export async function updateUser(phone, fields, env) {
  if (env?.TEST_FAIL_WRITES === 'true' && String(phone || '').startsWith(FAULT_PHONE_PREFIX)) {
    console.log(`[db] test_fault_injected_write phone=${await hashPhone(phone)}`);
    return { ok: false, row: null };
  }
  // 1. Supabase first — source of truth
  const patchRes = await fetch(
    `${env.SUPABASE_URL}/rest/v1/users?phone_number=eq.${encodeURIComponent(phone)}`,
    {
      method: 'PATCH',
      headers: {
        apikey: env.SUPABASE_KEY,
        Authorization: `Bearer ${env.SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify(fields)
    }
  );
  let row = null;
  if (!patchRes.ok) {
    const errBody = await patchRes.text();
    console.log(`[db] updateUser_error status=${patchRes.status} fields=${JSON.stringify(Object.keys(fields))} body=${errBody.slice(0,200)}`);
  } else {
    try {
      const data = await patchRes.json();
      row = Array.isArray(data) && data[0] ? data[0] : null;
    } catch (err) {
      console.log(`[db] updateUser_parse_error err=${err.message}`);
    }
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
    'flag_hits', 'scheduled_reminders', 'declined_asks', 'ask_state',
    'diet_ask_sent_at',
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

  return { ok: !!row, row };
}