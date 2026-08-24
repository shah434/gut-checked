// ============================================
// pending-photo.js — the cached first photo behind the "send a clearer
// picture" combine (migrations/027_pending_photos.sql). One row PER PHONE,
// holding the bytes of the most recent incomplete-label photo, 2-min TTL.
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
//
// TTL 10min -> 2min (2026-08-24, docs/SPEC_PHOTO_COMBINE_IDENTITY_CHECK_2026-08-24.md
// phase 1) — live bug: a phone-keyed, product-blind 10-minute window let an
// unrelated LATER product get silently merged with a stale held photo from
// an earlier, different scan ("Jules Destrooper" leaking into a completely
// different product's identification). This window's only real job is to
// span the gap between "send a clearer picture" and someone standing in an
// aisle taking that second photo — a few seconds to at most a couple of
// minutes, not a whole shopping trip. Shrinking it is phase 1 of that spec:
// zero model risk, fully testable, and shrinks the bug's exposure on its
// own before any smarter same-product check (phase 2/3) is even built.
// ============================================
import { hashPhone } from './utils.js';
import { sbTableUrl, sbHeaders, sbSelectFirst, sbDelete, sbPurgeExpired } from './supabase.js';

const PENDING_PHOTO_TTL_MS = 2 * 60 * 1000; // 2 min — see TTL comment above

// productName/barcode (2026-08-24, phase 2 of the identity-check spec) —
// whatever this scan already resolved, so a LATER combine attempt can check
// identity before trusting the merge (readPendingPhoto below). Both
// optional: a scan that never resolved either passes null/undefined here,
// same as it always implicitly did, and the combine falls back to today's
// unconditional-merge behaviour for that row (spec §3.5) — this can only
// ever ADD a way to catch a proven mismatch, never remove today's default.
//
// Upserts the most recent incomplete photo for this phone (one row per
// phone, replaced on re-arm). Returns true on success, false on any failure —
// a failed write means the next photo is simply scanned fresh, never a crash.
export async function writePendingPhoto(env, phone, { base64, mimeType, productName = null, barcode = null }) {
  const now = Date.now();
  try {
    const res = await fetch(sbTableUrl(env, 'pending_photos'), {
      method: 'POST',
      // Upsert by phone_number (the primary key): re-arming REPLACES the
      // row rather than appending, which is what bounds the combine to the
      // two most recent photos.
      headers: sbHeaders(env, { Prefer: 'resolution=merge-duplicates' }),
      body: JSON.stringify({
        phone_number: phone,
        base64,
        mime_type: mimeType,
        product_name: productName,
        barcode,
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
//
// productName/barcode come back as whatever was stored (null for a
// pre-migration row, or a scan that resolved neither) — the caller decides
// what "no identity on file" means, this function only reports what's there.
export async function readPendingPhoto(env, phone) {
  const row = await sbSelectFirst(env, 'pending_photos', `phone_number=eq.${encodeURIComponent(phone)}&limit=1`, 'coverage');
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return {
    base64: row.base64, mimeType: row.mime_type,
    productName: row.product_name ?? null, barcode: row.barcode ?? null,
  };
}

// Consume a combined row (pending-registry-style "clears the stash"): the
// first photo was just used, so it must not be left to combine with a third,
// unrelated photo. Returns true on success, false on any failure — best-effort.
export async function deletePendingPhoto(env, phone) {
  return sbDelete(env, 'pending_photos', `phone_number=eq.${encodeURIComponent(phone)}`, 'coverage');
}

// Purge cron (mirrors rule-undo.js's purgeExpiredRuleUndos) — rows past their
// own expires_at. Called from worker.js's scheduled() alongside it.
export async function purgeExpiredPendingPhotos(env) {
  await sbPurgeExpired(env, 'pending_photos', 'coverage');
}
