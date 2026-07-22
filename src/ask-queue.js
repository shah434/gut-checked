// ============================================
// ask-queue.js — the ask-queue governor (F3, docs/PRD.md P1-31/P1-31b).
//
// v1 scope (intentionally leaner than the full PRD spec): a session-wide
// ask budget and the shared priority ordering every ask type routes
// through. Ships as new, INERT infrastructure — not yet wired into the
// three existing ask call sites (diet-ask, category-ask, the strictness
// chain in worker.js); that retrofit is separate follow-up work, one call
// site at a time, given how many live bugs surfaced in exactly those three
// flows under testing.
//
// Cut from v1 (deliberate, not an oversight — see the PRD's P1-31 note):
//   - verdict-diffing eligibility ("would this ask's answer change the
//     current verdict"). Real bug risk: applied uniformly it can starve
//     allergy-tier asks — the HIGHEST-priority category — indefinitely for
//     a user whose scans keep tripping on something else first. Needs an
//     allergy-tier exemption before it's safe to build; revisit then.
//   - declined_asks cooldown timestamps (the 60-day re-ask window). Scope
//     creep past the demonstrated bug (no shared budget existed at all);
//     revisit when the cooldown itself is being built.
// ============================================

// Priority when more than one ask is eligible in the same turn — allergy-tier
// confirms outrank religious, which outrank lifestyle. Relocated here from
// category-ask.js, which owned a copy of this exact ordering with a comment
// admitting it belonged here "since F3 doesn't exist yet" — this is that
// promise coming due; category-ask.js now imports it back from here.
export const PRIORITY = [
  'peanut', 'tree_nut', 'sesame', 'soy',
  'jain', 'nong', 'halal',
  'vegetarian', 'eggless', 'vegan', 'dairy_free', 'gluten_free',
];

// Given a list of category ids that are all independently eligible this
// turn, return the one that wins per PRIORITY (or null if the list is
// empty). Pure — the actual "is X eligible" decision stays with each
// caller (findTriggeredCategory today; more ask types later).
export function highestPriority(eligibleCatIds) {
  for (const catId of PRIORITY) {
    if (eligibleCatIds.includes(catId)) return catId;
  }
  return null;
}

// -- Session budget (P1-31: "max one interrogation ask per session, session
// = 24h WhatsApp window") ---------------------------------------------------
// A KV key with a 24h TTL IS the session window — no new Supabase column, no
// migration, and it self-expires exactly on the boundary the PRD describes
// instead of needing manual date-math against a stored timestamp. Best-effort
// like every other KV read/write in this codebase (verdict-cache.js,
// scan-history.js): a KV failure must never block or alter the reply, so a
// failed budget check just means "assume allowed" (mayAsk fails open) and a
// failed record-write just means the budget resets a little early next time —
// never worse than today's total lack of a budget.
const SESSION_TTL = 24 * 60 * 60; // seconds

function sessionKey(phone) {
  return `ask_session:${phone}`;
}

// May we send ANY interrogation ask to this user right now? False means
// "another ask already went out this session — defer, try again later."
export async function mayAsk(phone, env) {
  try {
    const existing = await env.KV.get(sessionKey(phone));
    return !existing;
  } catch {
    return true; // fail open — see header note
  }
}

// Call this in the SAME turn an ask is actually SENT (not before — a caller
// that decides not to send after all must not consume the budget).
export async function recordAskSent(phone, env) {
  try {
    await env.KV.put(sessionKey(phone), '1', { expirationTtl: SESSION_TTL });
  } catch {}
}
