// ============================================
// why-snapshot.js — the "why"/"details"/"Explain more" snapshot (P1-25).
// Written any time a NEW verdict is shown to the user (a fresh scan) so a
// later "why" explains what was actually just shown.
//
// Supabase-backed (migrations/025_why_snapshots.sql), one row PER SCAN, not
// KV. Replaces a single `why:<phone>` KV key that had two live bugs
// (2026-08-17):
//   1. Cloudflare KV's hard 60-second-minimum edge cache: a tap landing
//      seconds after a fresh scan could still read a DIFFERENT, stale
//      product's snapshot from an edge location that hadn't seen the new
//      write yet — not a race the write side can fix, a limit of the
//      storage layer itself.
//   2. "Last scan for this phone" is the wrong question for a button
//      attached to one specific earlier message.
//
// Each scan gets its own row and its own id, embedded directly in that
// scan's "Explain more" button (verdict.js's explainButton). A tap can only
// ever read the exact row it names. The bare typed "why"/"details" keyword
// (no scan id available) still falls back to "the newest row for this
// phone" — readLatestWhySnapshot — same fallback contract the old KV key
// provided, now backed by something that can actually answer it correctly.
// ============================================
import { hashPhone } from './utils.js';
import { ruleSetVersion } from './rule-set-version.js';

const WHY_SNAPSHOTS_URL = (env) => `${env.SUPABASE_URL}/rest/v1/why_snapshots`;
const SB_HEADERS = (env, extra = {}) => ({
  apikey: env.SUPABASE_KEY,
  Authorization: `Bearer ${env.SUPABASE_KEY}`,
  'Content-Type': 'application/json',
  ...extra,
});

const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000; // 24h — P1-25's acceptance window

// Writes a new row and returns its scan_id (to embed in the "Explain more"
// button), or null on any failure — callers must treat null the same as
// "no button available this turn" (verdict.js's explainButton falls back to
// the bare, phone-scoped 'why' id, never a broken/unresolvable button).
//
// `scanId`, optional: a caller that needs the id BEFORE the full payload is
// assembled (rebuild-food.js attaches the button to `ask.buttons` well
// before writeWhySnapshot's own call site further down) generates it early
// with generateWhySnapshotId() and passes it through here, so the button and
// the row it points at always agree. Callers with no such ordering
// constraint can omit it and let this generate one.
//
// No ordering guard needed here (the old KV version's scannedAt comparison
// is gone) — every scan gets its OWN row now, so there is nothing for a
// slower write to overwrite.
export function generateWhySnapshotId() {
  return crypto.randomUUID();
}

export async function writeWhySnapshot(env, phone, scannedAt, payload, scanId = generateWhySnapshotId()) {
  try {
    const ruleSet = await ruleSetVersion();
    const res = await fetch(WHY_SNAPSHOTS_URL(env), {
      method: 'POST',
      headers: SB_HEADERS(env),
      body: JSON.stringify({
        scan_id: scanId,
        phone_number: phone,
        payload,
        rule_set_version: ruleSet,
        scanned_at: new Date(scannedAt).toISOString(),
        expires_at: new Date(scannedAt + SNAPSHOT_TTL_MS).toISOString(),
      }),
    });
    if (!res.ok) {
      console.log(`[why] snapshot_write_error status=${res.status} phone=${await hashPhone(phone)}`);
      return null;
    }
    return scanId;
  } catch (err) {
    console.log(`[why] snapshot_write_error err=${err.message}`);
    return null;
  }
}

// Scan-specific read (a tapped "Explain more" button, id `why:<scan_id>`).
// Verifies phone_number matches the REQUESTING phone — a scan_id is a
// random UUID (not guessable), but this is the one check that stops a
// leaked/forwarded button from ever serving one phone's allergy data to a
// different phone, and it costs nothing to always apply it.
export async function readWhySnapshot(env, phone, scanId) {
  try {
    const res = await fetch(
      `${WHY_SNAPSHOTS_URL(env)}?scan_id=eq.${encodeURIComponent(scanId)}&phone_number=eq.${encodeURIComponent(phone)}&limit=1`,
      { headers: SB_HEADERS(env) }
    );
    if (!res.ok) {
      console.log(`[why] snapshot_read_error status=${res.status}`);
      return null;
    }
    const data = await res.json();
    const row = Array.isArray(data) && data[0] ? data[0] : null;
    if (!row) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) return null;
    return row.payload;
  } catch (err) {
    console.log(`[why] snapshot_read_error err=${err.message}`);
    return null;
  }
}

// Bare typed "why"/"details" fallback — no scan id in the text, so this
// answers "explain my last scan" the same way the old KV key always did.
export async function readLatestWhySnapshot(env, phone) {
  try {
    const res = await fetch(
      `${WHY_SNAPSHOTS_URL(env)}?phone_number=eq.${encodeURIComponent(phone)}&order=created_at.desc&limit=1`,
      { headers: SB_HEADERS(env) }
    );
    if (!res.ok) {
      console.log(`[why] snapshot_read_error status=${res.status}`);
      return null;
    }
    const data = await res.json();
    const row = Array.isArray(data) && data[0] ? data[0] : null;
    if (!row) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) return null;
    return row.payload;
  } catch (err) {
    console.log(`[why] snapshot_read_error err=${err.message}`);
    return null;
  }
}

// Reset/clean-slate (pending-registry.js's reset_confirm) — drops every
// snapshot for this phone. Same reasoning as deleteScanHistory alongside it:
// nothing scanned since the reset should still be explainable, and a
// pre-reset snapshot recomputing "why" against a profile the user just
// cleared is exactly the bug this existed to prevent even under the old KV
// design (2026-07-25).
export async function deleteWhySnapshots(env, phone) {
  try {
    const res = await fetch(
      `${WHY_SNAPSHOTS_URL(env)}?phone_number=eq.${encodeURIComponent(phone)}`,
      { method: 'DELETE', headers: SB_HEADERS(env, { Prefer: 'return=minimal' }) }
    );
    if (!res.ok) {
      console.log(`[why] snapshot_delete_error status=${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    console.log(`[why] snapshot_delete_error err=${err.message}`);
    return false;
  }
}

// Purge cron (mirrors select-session.js's purgeExpiredSessions) — rows past
// their own expires_at. Called from worker.js's scheduled() alongside it.
export async function purgeExpiredWhySnapshots(env) {
  const cutoff = new Date().toISOString();
  try {
    const res = await fetch(
      `${WHY_SNAPSHOTS_URL(env)}?expires_at=lt.${encodeURIComponent(cutoff)}`,
      { method: 'DELETE', headers: SB_HEADERS(env) }
    );
    if (!res.ok) console.log(`[why] purge_error status=${res.status}`);
  } catch (err) {
    console.log(`[why] purge_error err=${err.message}`);
  }
}
