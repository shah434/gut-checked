// ============================================
// scan-history.js — one row per scan (F2, PRD P1-26).
// Fire-and-forget insert into scan_history (migration 006). Deferred via
// ctx.waitUntil internally, mirrors the existing history write — never
// blocks the reply.
//
// Keyed by the RAW phone (not hashed), unlike events.js: this is user data
// tied to the account, not analytics — it dies with deleteUser via the
// table's ON DELETE CASCADE (BUSINESS_PLAN §5), same posture as history/
// pending/profile fields on the users row itself.
// ============================================

export function logScanHistory(env, ctx, phone, fields) {
  const task = (async () => {
    try {
      const res = await fetch(`${env.SUPABASE_URL}/rest/v1/scan_history`, {
        method: 'POST',
        headers: {
          apikey: env.SUPABASE_KEY,
          Authorization: `Bearer ${env.SUPABASE_KEY}`,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({ phone, ...fields }),
      });
      if (!res.ok) {
        console.log(`[scan_history] insert_failed status=${res.status} input_kind=${fields.input_kind}`);
      }
    } catch (err) {
      console.log(`[scan_history] insert_error err=${err.message}`);
    }
  })();
  if (ctx) ctx.waitUntil(task);
  return task; // returned for tests; production callers ignore it
}

// "Reset my profile" (2026-07-25) clears scan_history too, not just the
// profile fields — a genuine "clean slate" request, unlike deleteUser's
// ON DELETE CASCADE (which only fires on account deletion). AWAITED, not
// fire-and-forget: this is a rare, explicit, already-confirmed ("Yes, reset
// it") action, not a hot-path write — the caller should know whether it
// actually succeeded before telling the user their history is gone.
export async function deleteScanHistory(env, phone) {
  try {
    const res = await fetch(`${env.SUPABASE_URL}/rest/v1/scan_history?phone=eq.${encodeURIComponent(phone)}`, {
      method: 'DELETE',
      headers: {
        apikey: env.SUPABASE_KEY,
        Authorization: `Bearer ${env.SUPABASE_KEY}`,
        Prefer: 'return=minimal',
      },
    });
    if (!res.ok) {
      console.log(`[scan_history] delete_failed status=${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    console.log(`[scan_history] delete_error err=${err.message}`);
    return false;
  }
}

// This user's flagged_tags, most recent scan first — feeds
// ingredient-tips.js's "did you know" pick, so a per-scan array (NOT
// flattened/deduped) so "most recent" stays meaningful. Best-effort: any
// failure returns [], which just means that cron pass skips this user.
export async function fetchRecentFlaggedTags(phone, env, limit = 5) {
  try {
    const res = await fetch(
      `${env.SUPABASE_URL}/rest/v1/scan_history?phone=eq.${encodeURIComponent(phone)}&select=flagged_tags&order=scanned_at.desc&limit=${limit}`,
      {
        headers: {
          apikey: env.SUPABASE_KEY,
          Authorization: `Bearer ${env.SUPABASE_KEY}`,
        },
      }
    );
    if (!res.ok) {
      console.log(`[scan_history] fetch_tags_http_error status=${res.status}`);
      return [];
    }
    const rows = await res.json();
    return (Array.isArray(rows) ? rows : []).map((r) => (Array.isArray(r.flagged_tags) ? r.flagged_tags : []));
  } catch (err) {
    console.log(`[scan_history] fetch_tags_error err=${err.message}`);
    return [];
  }
}
