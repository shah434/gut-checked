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
import { sbTableUrl, sbHeaders, sbSelectFirst, sbSelectMany, sbDelete, sbPurgeExpired } from './supabase.js';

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
    const res = await fetch(sbTableUrl(env, 'why_snapshots'), {
      method: 'POST',
      headers: sbHeaders(env),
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
  const row = await sbSelectFirst(
    env, 'why_snapshots',
    `scan_id=eq.${encodeURIComponent(scanId)}&phone_number=eq.${encodeURIComponent(phone)}&limit=1`,
    'why'
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return row.payload;
}

// Bare typed "why"/"details" fallback — no scan id in the text, so this
// answers "explain my last scan" the same way the old KV key always did.
export async function readLatestWhySnapshot(env, phone) {
  const row = await sbSelectFirst(
    env, 'why_snapshots',
    `phone_number=eq.${encodeURIComponent(phone)}&order=created_at.desc&limit=1`,
    'why'
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return row.payload;
}

// Two most recent scans for this phone (SPEC_ANSWER_ENGINE_2026-08-21.md
// §5.3, comparison — no button, typed trigger only). Same 24h TTL as every
// other read here, applied per row: a scan that fell out of the window is
// filtered out, not returned as if it were still current, so a comparison
// never pairs a fresh scan with a stale one silently — the caller sees
// fewer than 2 rows and says so, per §5.3's "fewer than two → say what's
// needed, don't error."
export async function readRecentWhySnapshots(env, phone, limit = 2) {
  const rows = await sbSelectMany(
    env, 'why_snapshots',
    `phone_number=eq.${encodeURIComponent(phone)}&order=created_at.desc&limit=${limit}`,
    'why'
  );
  const now = Date.now();
  return rows
    .filter((r) => new Date(r.expires_at).getTime() > now)
    .map((r) => r.payload);
}

// Reset/clean-slate (pending-registry.js's reset_confirm) — drops every
// snapshot for this phone. Same reasoning as deleteScanHistory alongside it:
// nothing scanned since the reset should still be explainable, and a
// pre-reset snapshot recomputing "why" against a profile the user just
// cleared is exactly the bug this existed to prevent even under the old KV
// design (2026-07-25).
export async function deleteWhySnapshots(env, phone) {
  return sbDelete(env, 'why_snapshots', `phone_number=eq.${encodeURIComponent(phone)}`, 'why');
}

// Purge cron (mirrors select-session.js's purgeExpiredSessions) — rows past
// their own expires_at. Called from worker.js's scheduled() alongside it.
export async function purgeExpiredWhySnapshots(env) {
  await sbPurgeExpired(env, 'why_snapshots', 'why');
}
