// ============================================
// acquisition.js — P1-54 (docs/PRD.md F5). acquired_via stamped at signup:
// 'organic' by default (the users table column default, migration 005 — we
// simply don't pass the field), a campaign/org slug when the wa.me link's
// prefilled text carries one.
//
// Placeholder convention, not a finalized scheme: PRD open question #4
// explicitly defers the real wa.me keyword format to "the first org
// partner" and says it must be finalized BEFORE any QR poster is printed.
// This is a reasonable stand-in (a wa.me link's ?text= prefill arrives
// verbatim as the new user's first message) that keeps the plumbing — the
// createUser call site, the events dimension — ready now, with a single
// call site to update once the real format is agreed.
// ============================================

const RE_REF = /^ref[:\s]+([a-z0-9_-]+)$/i;

// Only ever called for a message that's about to create a brand-new user
// (worker.js checks !user first) — an existing user's later "ref: x" text
// is just a message, never re-stamps acquired_via.
export function deriveAcquiredVia(text) {
  const m = RE_REF.exec((text || '').trim());
  return m ? m[1].toLowerCase() : null;
}
