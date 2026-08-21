// ============================================
// supabase.js — shared REST boilerplate for the per-row "ephemeral state"
// tables: select_sessions (024), why_snapshots (025), rule_undos (026),
// pending_photos (027). Each module used to re-implement the URL builder,
// the auth headers, the "first row or null" read, the scoped DELETE, and
// the "delete rows past expires_at" cron purge — four copies of ~40 lines.
//
// Extracted 2026-08-18. Deliberately NOT a full client: POST bodies and the
// row→value mapping stay in each module (they genuinely differ). This is the
// boilerplate only. The SCHEMAS stay separate too — why/undo are id-scoped
// append-only rows, pending_photo is a phone-keyed upsert, select_sessions
// carries prefill. One shared table would force a weird kind+upsert hybrid
// (the conclusion PLAN_KV_STALE_READ_FIXES_2026-08-17.md §4 told us to reach
// once the shape was proven twice).
// ============================================

export function sbTableUrl(env, table) {
  return `${env.SUPABASE_URL}/rest/v1/${table}`;
}

export function sbHeaders(env, extra = {}) {
  return {
    apikey: env.SUPABASE_KEY,
    Authorization: `Bearer ${env.SUPABASE_KEY}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

// GET ...?query and return the first row (or null). Never throws — callers
// map the row to their own shape and apply their own expiry check.
export async function sbSelectFirst(env, table, query, logLabel) {
  try {
    const res = await fetch(
      `${sbTableUrl(env, table)}?${query}`,
      { headers: sbHeaders(env) }
    );
    if (!res.ok) {
      console.log(`[${logLabel}] read_error status=${res.status}`);
      return null;
    }
    const data = await res.json();
    return Array.isArray(data) && data[0] ? data[0] : null;
  } catch (err) {
    console.log(`[${logLabel}] read_error err=${err.message}`);
    return null;
  }
}

// GET ...?query and return every matching row (or []). Same never-throws
// contract as sbSelectFirst — for a caller that genuinely needs more than
// one row (comparison, SPEC_ANSWER_ENGINE_2026-08-21.md §5.3, which reads
// the two most recent why_snapshots rows for a phone).
export async function sbSelectMany(env, table, query, logLabel) {
  try {
    const res = await fetch(
      `${sbTableUrl(env, table)}?${query}`,
      { headers: sbHeaders(env) }
    );
    if (!res.ok) {
      console.log(`[${logLabel}] read_error status=${res.status}`);
      return [];
    }
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.log(`[${logLabel}] read_error err=${err.message}`);
    return [];
  }
}

// Scoped DELETE (...?col=eq.val). Returns true/false, never throws. Used for
// both single-row consumption (undo_id) and phone-scoped clean-slate deletes.
export async function sbDelete(env, table, query, logLabel) {
  try {
    const res = await fetch(
      `${sbTableUrl(env, table)}?${query}`,
      { method: 'DELETE', headers: sbHeaders(env, { Prefer: 'return=minimal' }) }
    );
    if (!res.ok) {
      console.log(`[${logLabel}] delete_error status=${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    console.log(`[${logLabel}] delete_error err=${err.message}`);
    return false;
  }
}

// The cron purge every ephemeral table runs: DELETE rows whose expires_at is
// before the cutoff. Default cutoff is "now" (rows past their own TTL);
// select_sessions passes cutoffMsAgo = 7 days for its post-expiry grace.
export async function sbPurgeExpired(env, table, logLabel, { cutoffMsAgo = 0 } = {}) {
  const cutoff = new Date(Date.now() - cutoffMsAgo).toISOString();
  try {
    const res = await fetch(
      `${sbTableUrl(env, table)}?expires_at=lt.${encodeURIComponent(cutoff)}`,
      { method: 'DELETE', headers: sbHeaders(env) }
    );
    if (!res.ok) console.log(`[${logLabel}] purge_error status=${res.status}`);
  } catch (err) {
    console.log(`[${logLabel}] purge_error err=${err.message}`);
  }
}
