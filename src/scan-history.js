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
//
// blur_score (C1, SPEC_SCAN_IMPROVEMENTS 2026-08-20): when an image scan's
// base64 is passed as the 4th arg, the sharpness score is computed INSIDE this
// same deferred task — never on the reply path. The JPEG decode is ~200-450ms
// of pure-JS CPU (jpeg-js, image-quality.js), and the one place it is allowed
// to run is off the hot path. A decode failure means the row inserts with
// blur_score null, never a failed insert.
// ============================================

import { blurScoreFromBase64 } from './image-quality.js';

export function logScanHistory(env, ctx, phone, fields, base64 = null) {
  const task = (async () => {
    try {
      // C1: blur telemetry, computed in THIS deferred task — off the reply
      // path (see the module header). Fail-open: a bad/undecodable image
      // yields null, never a thrown insert.
      let blurScore = null;
      if (typeof base64 === 'string' && base64) {
        try { blurScore = blurScoreFromBase64(base64); } catch { blurScore = null; }
      }
      const res = await fetch(`${env.SUPABASE_URL}/rest/v1/scan_history`, {
        method: 'POST',
        headers: {
          apikey: env.SUPABASE_KEY,
          Authorization: `Bearer ${env.SUPABASE_KEY}`,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({ phone, ...fields, ...(blurScore !== null ? { blur_score: blurScore } : {}) }),
      });
      if (!res.ok) {
        console.log(`[scan_history] insert_failed status=${res.status} input_kind=${fields.input_kind} blur=${blurScore !== null ? blurScore.toFixed(0) : 'null'}`);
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
