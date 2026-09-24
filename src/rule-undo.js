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
import { sbTableUrl, sbHeaders, sbSelectFirst, sbDelete, sbPurgeExpired } from './supabase.js';

const UNDO_TTL_MS = 15 * 60 * 1000; // 15 min, matching the old KV TTL

export const RULE_UNDO_PREFIX = 'rule_undo';

export function generateRuleUndoId() {
  return crypto.randomUUID();
}

// Writes a row for one removal and returns its undo_id (to embed in that
// removal's "Undo" button), or null on any failure. Callers must treat null
// as "no Undo button available this turn" — send the confirmation without
// the button rather than a button that can never resolve.
//
// `advisoryWarn` (migration 031): the "may contain" answers this removal took
// away ({ 'category:peanut': '<ISO time>' }), so Undo puts them back too.
// Only sent when non-empty — an environment without migration 031 would
// reject the whole row over an unknown column, and losing the Undo button for
// every removal is worse than losing the answer for the rare one that had it.
export async function writeRuleUndo(env, phone, rules, advisoryWarn = {}) {
  const undoId = generateRuleUndoId();
  const now = Date.now();
  try {
    const res = await fetch(sbTableUrl(env, 'rule_undos'), {
      method: 'POST',
      headers: sbHeaders(env),
      body: JSON.stringify({
        undo_id: undoId,
        phone_number: phone,
        rules,
        ...(advisoryWarn && typeof advisoryWarn === 'object' && Object.keys(advisoryWarn).length
          ? { advisory_warn: advisoryWarn } : {}),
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
  const entry = await readRuleUndoEntry(env, phone, undoId);
  return entry ? entry.rules : null;
}

// The same read, with the "may contain" answers the removal took away
// (migration 031). A row written before that migration — or one whose removal
// had none — reads as {}, which restores strict: the safe direction.
export async function readRuleUndoEntry(env, phone, undoId) {
  const row = await sbSelectFirst(
    env, 'rule_undos',
    `undo_id=eq.${encodeURIComponent(undoId)}&phone_number=eq.${encodeURIComponent(phone)}&limit=1`,
    'undo'
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  const aw = row.advisory_warn;
  return {
    rules: row.rules,
    advisoryWarn: aw && typeof aw === 'object' && !Array.isArray(aw) ? aw : {},
  };
}

// The most recent LIVE row for this phone, for a TYPED "undo".
//
// The button carries its own undo_id; a typed word carries nothing, and the
// id (`rule_undo:<uuid>`) is not something a person can type. So typing
// "undo" used to fall through to the food journey and answer "I can only
// check ingredients from a real label" — right after the user had removed a
// safety rule by accident (live, 2026-09-14).
//
// Newest-first with the expiry filtered in the query, so an expired row is
// never picked over a live one. Same phone scoping as readRuleUndo: only this
// phone's own removals are reachable.
export async function readLatestRuleUndo(env, phone) {
  const row = await sbSelectFirst(
    env, 'rule_undos',
    `phone_number=eq.${encodeURIComponent(phone)}&expires_at=gt.${encodeURIComponent(new Date().toISOString())}`
      + '&order=created_at.desc&limit=1',
    'undo'
  );
  if (!row) return null;
  return { undoId: row.undo_id, rules: row.rules };
}

// Consume a successfully-undone row (the old KV design deleted its key after
// reading; this keeps that "clears the stash" behavior so a second tap of the
// same button says "Nothing recent to undo" instead of re-running the undo).
// Scoped to undo_id, never a blanket phone delete.
export async function deleteRuleUndo(env, undoId) {
  return sbDelete(env, 'rule_undos', `undo_id=eq.${encodeURIComponent(undoId)}`, 'undo');
}

// Reset/clean-slate (pending-registry.js's reset_confirm) — drops every
// pending undo row for this phone. Same reasoning as deleteWhySnapshots
// alongside it: an "Undo" button sent before a profile reset should not be
// able to resurrect rules onto the freshly-cleared profile the user just set
// up (the rows would otherwise linger up to their 15-min TTL).
export async function deleteRuleUndos(env, phone) {
  return sbDelete(env, 'rule_undos', `phone_number=eq.${encodeURIComponent(phone)}`, 'undo');
}

// Purge cron (mirrors why-snapshot.js's purgeExpiredWhySnapshots) — rows past
// their own expires_at. Called from worker.js's scheduled() alongside it.
export async function purgeExpiredRuleUndos(env) {
  await sbPurgeExpired(env, 'rule_undos', 'undo');
}
