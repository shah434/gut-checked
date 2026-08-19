// ============================================
// pending-photo.js — the cached first photo behind the "send a clearer
// picture" combine (migrations/027_pending_photos.sql). One row PER PHONE,
// holding the bytes of the most recent incomplete-label photo, 10-min TTL.
//
// Supabase-backed, not KV (2026-08-18, same bug class as why_snapshots /
// rule_undos — see PLAN_KV_STALE_READ_FIXES_2026-08-17.md §3): Cloudflare
// KV's hard ~60s-minimum edge cache could hide the write from a fast
// follow-up photo — a second photo arriving seconds after the ask read
// nothing back and was scanned fresh, silently skipping the combine with the
// first photo. Postgres's read-your-writes consistency closes that.
//
// Unlike why_snapshots/rule_undos this is genuinely single-slot-per-phone
// and CORRECT as such: there is no button carrying an id to scope by, and
// "combine with the most recent incomplete photo from this phone" is the
// right question. Writes are UPSERTS (Prefer: resolution=merge-duplicates),
// so re-arming with the newest photo REPLACES — a third photo never
// accumulates (the combine is bounded to two photos).
// ============================================
import { hashPhone } from './utils.js';

const PENDING_PHOTOS_URL = (env) => `${env.SUPABASE_URL}/rest/v1/pending_photos`;
const SB_HEADERS = (env, extra = {}) => ({
  apikey: env.SUPABASE_KEY,
  Authorization: `Bearer ${env.SUPABASE_KEY}`,
  'Content-Type': 'application/json',
  ...extra,
});

const PENDING_PHOTO_TTL_MS = 10 * 60 * 1000; // 10 min, matching the old KV TTL

// Upserts the most recent incomplete photo for this phone (one row per
// phone, replaced on re-arm). Returns true on success, false on any failure —
// a failed write means the next photo is simply scanned fresh, never a crash.
export async function writePendingPhoto(env, phone, { base64, mimeType }) {
  const now = Date.now();
  try {
    const res = await fetch(PENDING_PHOTOS_URL(env), {
      method: 'POST',
      // Upsert by phone_number (the primary key): re-arming REPLACES the
      // row rather than appending, which is what bounds the combine to the
      // two most recent photos.
      headers: SB_HEADERS(env, { Prefer: 'resolution=merge-duplicates' }),
      body: JSON.stringify({
        phone_number: phone,
        base64,
        mime_type: mimeType,
        expires_at: new Date(now + PENDING_PHOTO_TTL_MS).toISOString(),
      }),
    });
    if (!res.ok) {
      console.log(`[coverage] pending_photo_write_error status=${res.status} phone=${await hashPhone(phone)}`);
      return false;
    }
    return true;
  } catch (err) {
    console.log(`[coverage] pending_photo_write_error err=${err.message}`);
    return false;
  }
}

// The most recent incomplete photo for this phone, or null. Phone-keyed by
// construction (this is the one single-slot-per-phone case in the ephemeral
// state tables), expiry-checked. Returns null on any failure — the caller
// degrades to an ordinary fresh scan, never a crash.
export async function readPendingPhoto(env, phone) {
  try {
    const res = await fetch(
      `${PENDING_PHOTOS_URL(env)}?phone_number=eq.${encodeURIComponent(phone)}&limit=1`,
      { headers: SB_HEADERS(env) }
    );
    if (!res.ok) {
      console.log(`[coverage] pending_photo_read_error status=${res.status}`);
      return null;
    }
    const data = await res.json();
    const row = Array.isArray(data) && data[0] ? data[0] : null;
    if (!row) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) return null;
    return { base64: row.base64, mimeType: row.mime_type };
  } catch (err) {
    console.log(`[coverage] pending_photo_read_error err=${err.message}`);
    return null;
  }
}

// Consume a combined row (pending-registry-style "clears the stash"): the
// first photo was just used, so it must not be left to combine with a third,
// unrelated photo. Returns true on success, false on any failure — best-effort.
export async function deletePendingPhoto(env, phone) {
  try {
    const res = await fetch(
      `${PENDING_PHOTOS_URL(env)}?phone_number=eq.${encodeURIComponent(phone)}`,
      { method: 'DELETE', headers: SB_HEADERS(env, { Prefer: 'return=minimal' }) }
    );
    if (!res.ok) {
      console.log(`[coverage] pending_photo_delete_error status=${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    console.log(`[coverage] pending_photo_delete_error err=${err.message}`);
    return false;
  }
}

// Purge cron (mirrors rule-undo.js's purgeExpiredRuleUndos) — rows past their
// own expires_at. Called from worker.js's scheduled() alongside it.
export async function purgeExpiredPendingPhotos(env) {
  const cutoff = new Date().toISOString();
  try {
    const res = await fetch(
      `${PENDING_PHOTOS_URL(env)}?expires_at=lt.${encodeURIComponent(cutoff)}`,
      { method: 'DELETE', headers: SB_HEADERS(env) }
    );
    if (!res.ok) console.log(`[coverage] pending_photo_purge_error status=${res.status}`);
  } catch (err) {
    console.log(`[coverage] pending_photo_purge_error err=${err.message}`);
  }
}
