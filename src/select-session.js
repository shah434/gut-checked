// ============================================
// select-session.js — the hosted select-form's link lifecycle
// (PRD-select-form.md §7.3, §9, §9.5).
//
// A select session is a short-lived object with its own table
// (migrations/024_select_sessions.sql), not a users column — its lifecycle
// (leased, committed, expired, purged) has nothing to do with the user row's
// own write path.
//
// LEASE THEN COMMIT (§7.3), never a single up-front stamp:
//   1. leaseSession  — atomically claim the row. Fails if already leased,
//      already completed, or expired — this is what stops a double-tap or a
//      second tab from applying the same submit twice.
//   2. (caller applies the profile write)
//   3. commitSession — stamp completed_at and blank prefill (§9.5), only now.
//   4. releaseSession on any failure — the lease clears, the link still
//      works, and the user can just tap Save again.
//
// One live link per person (§9): createSession expires any earlier unused
// link for the same phone before writing the new one.
// ============================================

import { hashPhone } from './utils.js';
import { sbPurgeExpired, sbDelete } from './supabase.js';

const SELECT_SESSIONS_URL = (env) => `${env.SUPABASE_URL}/rest/v1/select_sessions`;
const SB_HEADERS = (env, extra = {}) => ({
  apikey: env.SUPABASE_KEY,
  Authorization: `Bearer ${env.SUPABASE_KEY}`,
  'Content-Type': 'application/json',
  ...extra,
});

// 12h (PRD §9) — shorter than WhatsApp's 24h send window on purpose, so
// every save lands comfortably inside the window we can still confirm in.
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

// A token this random is not guessable; the timing discipline in §9.6 comes
// from ALWAYS performing the lookup below, never from a format short-circuit
// that would return early (and measurably faster) for a malformed token.
function generateToken() {
  return crypto.randomUUID();
}

// Create a new session for `phone`, expiring any earlier UNUSED link for the
// same phone first (§9: "one live link per person" — otherwise a second scan
// leaves two working links, and opening the older one shows a stale picture
// of the user's rules).
//
// `mode` is 'scan' | 'profile_edit', decided by the caller and never
// re-derived later (§3.5 — the page must not be able to infer a scan it
// wasn't opened from). `prefill` is the already-built model (select-form.js)
// — stored once here so opening the link costs one DB read, not two (§9.4).
export async function createSession(phone, mode, prefill, env) {
  // Expire any earlier unused link for this phone. Not a delete — a row a
  // support conversation is mid-investigating should still exist — just no
  // longer usable: pull expires_at to now.
  await fetch(
    `${SELECT_SESSIONS_URL(env)}?phone_number=eq.${encodeURIComponent(phone)}&completed_at=is.null`,
    {
      method: 'PATCH',
      headers: SB_HEADERS(env),
      body: JSON.stringify({ expires_at: new Date().toISOString() }),
    }
  ).catch((err) => console.log(`[select-session] expire_prior_error err=${err.message}`));

  const token = generateToken();
  const now = Date.now();
  const res = await fetch(SELECT_SESSIONS_URL(env), {
    method: 'POST',
    headers: SB_HEADERS(env, { Prefer: 'return=representation' }),
    body: JSON.stringify({
      token,
      phone_number: phone,
      mode,
      prefill,
      expires_at: new Date(now + SESSION_TTL_MS).toISOString(),
    }),
  });
  if (!res.ok) {
    const errBody = await res.text();
    console.log(`[select-session] create_error status=${res.status} phone=${await hashPhone(phone)} body=${errBody.slice(0, 200)}`);
    return null;
  }
  const data = await res.json().catch(() => null);
  if (!Array.isArray(data) || !data[0]) {
    console.log(`[select-session] create_error empty_row phone=${await hashPhone(phone)}`);
    return null;
  }
  return token;
}

// Look up a session by token. ALWAYS performs the query, whatever the token
// looks like (§9.6) — a bad token, an expired token and a used token must
// render identically and take identically long, so there is no early return
// for a malformed-looking token that would answer measurably faster than a
// real lookup.
//
// Returns the raw row (including expired/completed ones — callers decide
// what that means) or null if nothing matches / on any error.
export async function lookupSession(token, env) {
  try {
    const res = await fetch(
      `${SELECT_SESSIONS_URL(env)}?token=eq.${encodeURIComponent(String(token || ''))}&limit=1`,
      { headers: SB_HEADERS(env) }
    );
    if (!res.ok) {
      console.log(`[select-session] lookup_error status=${res.status}`);
      return null;
    }
    const data = await res.json();
    return Array.isArray(data) && data[0] ? data[0] : null;
  } catch (err) {
    console.log(`[select-session] lookup_error err=${err.message}`);
    return null;
  }
}

// Is this row currently openable/submittable? Expired-by-time and
// already-completed both count as "not usable" — §8 renders both identically
// as "already been used" so a probing request can't tell them apart either.
export function sessionIsLive(row) {
  if (!row) return false;
  if (row.completed_at) return false;
  if (!row.expires_at || new Date(row.expires_at).getTime() <= Date.now()) return false;
  return true;
}

// Step 1 of lease-then-commit. Atomic: the PATCH filter itself requires
// leased_at IS NULL, so two concurrent requests for the same token can never
// both succeed — whichever PostgREST applies second finds zero matching rows
// and gets an empty result back, which is exactly the "already leased" signal
// a double-tap or a second tab needs to be told no.
export async function leaseSession(token, env) {
  const res = await fetch(
    `${SELECT_SESSIONS_URL(env)}?token=eq.${encodeURIComponent(token)}&leased_at=is.null&completed_at=is.null`,
    {
      method: 'PATCH',
      headers: SB_HEADERS(env, { Prefer: 'return=representation' }),
      body: JSON.stringify({ leased_at: new Date().toISOString() }),
    }
  );
  if (!res.ok) {
    console.log(`[select-session] lease_error status=${res.status}`);
    return null;
  }
  const data = await res.json().catch(() => null);
  const row = Array.isArray(data) && data[0] ? data[0] : null;
  // A row was leased, but it may still be EXPIRED (leased_at/completed_at
  // being null says nothing about expires_at) — the caller must still check
  // sessionIsLive before treating this as a green light. sessionIsLive
  // doesn't look at leased_at, so it can be checked directly here.
  if (row && !sessionIsLive(row)) {
    // Expired the moment we tried to lease it — release immediately so it
    // doesn't sit falsely "leased" and give a retry the wrong error.
    await releaseSession(token, env);
    return null;
  }
  return row;
}

// Step 4: on any failure after a successful lease, release it — the link
// still works, and the user can just tap Save again (§7.3).
export async function releaseSession(token, env) {
  try {
    await fetch(
      `${SELECT_SESSIONS_URL(env)}?token=eq.${encodeURIComponent(token)}`,
      {
        method: 'PATCH',
        headers: SB_HEADERS(env),
        body: JSON.stringify({ leased_at: null }),
      }
    );
  } catch (err) {
    console.log(`[select-session] release_error err=${err.message}`);
  }
}

// Step 3: stamp completed_at and blank prefill IN THE SAME WRITE (§9.5 — the
// personal part is wiped as soon as they save; there is no reason for an
// allergy list to survive its own submission). Only called after the
// verified profile write (§7.4) has already landed.
export async function commitSession(token, env) {
  try {
    const res = await fetch(
      `${SELECT_SESSIONS_URL(env)}?token=eq.${encodeURIComponent(token)}`,
      {
        method: 'PATCH',
        headers: SB_HEADERS(env),
        body: JSON.stringify({ completed_at: new Date().toISOString(), prefill: {} }),
      }
    );
    if (!res.ok) console.log(`[select-session] commit_error status=${res.status}`);
  } catch (err) {
    console.log(`[select-session] commit_error err=${err.message}`);
  }
}

// Cron cleanup (§9.5) — rows past expires_at + 7 days. The 7-day grace
// answers "did my link work?" from the timestamps alone; prefill is long
// since blanked by commitSession (or was never anything sensitive if the
// link simply expired unused — see note below), so nothing personal survives
// to answer with.
//
// An expired-but-never-opened session still carries its original prefill —
// wiping is tied to a SAVE (§9.5's stated trigger), not to expiry. That is an
// accepted trade: a link nobody ever tapped holds one stale ingredient
// snapshot for at most 7 days past its own 12h expiry, then this purge
// deletes the row outright.
// Every session row for one phone, live or spent — called ONLY from
// deleteUser. A select token is a bearer credential: whoever holds the URL can
// write to whatever account owns that phone number. Before this existed, a
// link issued BEFORE deletion still set diet + tradition on the account
// recreated AFTER it, and messaged the user "All set. You're Jain now"
// (verified live 2026-09-14, docs/SPEC_BUG_FIXES_2026-09-14.md §3).
//
// handleSelectApi's own `submit_no_user` guard does not cover this: any
// inbound message after a deletion recreates the user, so the stale token
// resolves against the new row and the guard never fires. The credential has
// to die with the account.
export async function deleteSessionsForPhone(env, phone) {
  return sbDelete(env, 'select_sessions', `phone_number=eq.${encodeURIComponent(phone)}`, 'select-session');
}

export async function purgeExpiredSessions(env) {
  // The 7-day grace is the ONLY difference from the other tables' purges —
  // see the comment block above for why sessions keep a post-expiry window.
  await sbPurgeExpired(env, 'select_sessions', 'select-session', { cutoffMsAgo: 7 * 24 * 60 * 60 * 1000 });
}
