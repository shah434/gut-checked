// ============================================
// rule-undo.js — per-removal "Undo" rows in Supabase (migrations/026_rule_undos.sql).
// Written any time a rule is REMOVED (applyUnflag in pending-registry.js) so a
// later "Undo" tap can put back exactly what that one removal took off.
//
// Supabase-backed, one row PER REMOVAL, not KV. Replaces a single `undo:<phone>`
// KV key that had two live bugs (2026-08-17, same class as why-snapshot.js's):
//   1. Cloudflare KV's hard 60-second-minimum edge cache: a fast "Undo" tap
//      landing seconds after a removal could read nothing back and say
//      "Nothing recent to undo" — silently reopening the gap Undo exists to
//      close (a mis-tap could previously only be walked back by typing the
//      ingredient's name again).
//   2. One slot per phone meant the LAST removal always won: remove rule A
//      (Undo #1 sent), remove rule B (Undo #2 sent, overwriting the key), tap
//      Undo #1 — it undoes rule B, the newer, unrelated removal. No timing
//      race needed; it reproduces as soon as two removals happen before the
//      older Undo is tapped.
//
// Each removal gets its own row and its own id, embedded directly in that
// removal's "Undo" button (id `rule_undo:<undo_id>`). A tap can only ever read
// the exact row it names. Unlike why_snapshots there is NO phone-scoped
// "latest" fallback: Undo is button-only, so every read is removal-specific by
// construction, and Postgres's read-your-writes consistency (vs KV's edge
// cache) closes the timing half as a side effect of fixing the shape.
// ============================================
import { hashPhone } from './utils.js';

const RULE_UNDOS_URL = (env) => `${env.SUPABASE_URL}/rest/v1/rule_undos`;
const SB_HEADERS = (env, extra = {}) => ({
  apikey: env.SUPABASE_KEY,
  Authorization: `Bearer ${env.SUPABASE_KEY}`,
  'Content-Type': 'application/json',
  ...extra,
});

const UNDO_TTL_MS = 15 * 60 * 1000; // 15 min, matching the old KV TTL

export const RULE_UNDO_PREFIX = 'rule_undo';

export function generateRuleUndoId() {
  return crypto.randomUUID();
}

// Writes a row for one removal and returns its undo_id (to embed in that
// removal's "Undo" button), or null on any failure. Callers must treat null
// as "no Undo button available this turn" — send the confirmation without
// the button rather than a button that can never resolve.
export async function writeRuleUndo(env, phone, rules) {
  const undoId = generateRuleUndoId();
  const now = Date.now();
  try {
    const res = await fetch(RULE_UNDOS_URL(env), {
      method: 'POST',
      headers: SB_HEADERS(env),
      body: JSON.stringify({
        undo_id: undoId,
        phone_number: phone,
        rules,
        expires_at: new Date(now + UNDO_TTL_MS).toISOString(),
      }),
    });
    if (!res.ok) {
      console.log(`[undo] write_error status=${res.status} phone=${await hashPhone(phone)}`);
      return null;
    }
    return undoId;
  } catch (err) {
    console.log(`[undo] write_error err=${err.message}`);
    return null;
  }
}

// Removal-specific read (a tapped "Undo" button, id `rule_undo:<undo_id>`).
// Verifies phone_number matches the REQUESTING phone — an undo_id is a random
// UUID (not guessable), but this is the one check that stops a leaked or
// forwarded button from ever undoing a DIFFERENT phone's removal, and it
// costs nothing to always apply it. Returns the removed rules array or null.
export async function readRuleUndo(env, phone, undoId) {
  try {
    const res = await fetch(
      `${RULE_UNDOS_URL(env)}?undo_id=eq.${encodeURIComponent(undoId)}&phone_number=eq.${encodeURIComponent(phone)}&limit=1`,
      { headers: SB_HEADERS(env) }
    );
    if (!res.ok) {
      console.log(`[undo] read_error status=${res.status}`);
      return null;
    }
    const data = await res.json();
    const row = Array.isArray(data) && data[0] ? data[0] : null;
    if (!row) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) return null;
    return row.rules;
  } catch (err) {
    console.log(`[undo] read_error err=${err.message}`);
    return null;
  }
}

// Consume a successfully-undone row (the old KV design deleted its key after
// reading; this keeps that "clears the stash" behavior so a second tap of the
// same button says "Nothing recent to undo" instead of re-running the undo).
// Scoped to undo_id, never a blanket phone delete.
export async function deleteRuleUndo(env, undoId) {
  try {
    const res = await fetch(
      `${RULE_UNDOS_URL(env)}?undo_id=eq.${encodeURIComponent(undoId)}`,
      { method: 'DELETE', headers: SB_HEADERS(env, { Prefer: 'return=minimal' }) }
    );
    if (!res.ok) {
      console.log(`[undo] delete_error status=${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    console.log(`[undo] delete_error err=${err.message}`);
    return false;
  }
}

// Reset/clean-slate (pending-registry.js's reset_confirm) — drops every
// pending undo row for this phone. Same reasoning as deleteWhySnapshots
// alongside it: an "Undo" button sent before a profile reset should not be
// able to resurrect rules onto the freshly-cleared profile the user just set
// up (the rows would otherwise linger up to their 15-min TTL).
export async function deleteRuleUndos(env, phone) {
  try {
    const res = await fetch(
      `${RULE_UNDOS_URL(env)}?phone_number=eq.${encodeURIComponent(phone)}`,
      { method: 'DELETE', headers: SB_HEADERS(env, { Prefer: 'return=minimal' }) }
    );
    if (!res.ok) {
      console.log(`[undo] delete_error status=${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    console.log(`[undo] delete_error err=${err.message}`);
    return false;
  }
}

// Purge cron (mirrors why-snapshot.js's purgeExpiredWhySnapshots) — rows past
// their own expires_at. Called from worker.js's scheduled() alongside it.
export async function purgeExpiredRuleUndos(env) {
  const cutoff = new Date().toISOString();
  try {
    const res = await fetch(
      `${RULE_UNDOS_URL(env)}?expires_at=lt.${encodeURIComponent(cutoff)}`,
      { method: 'DELETE', headers: SB_HEADERS(env) }
    );
    if (!res.ok) console.log(`[undo] purge_error status=${res.status}`);
  } catch (err) {
    console.log(`[undo] purge_error err=${err.message}`);
  }
}
