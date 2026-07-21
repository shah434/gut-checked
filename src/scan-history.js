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
