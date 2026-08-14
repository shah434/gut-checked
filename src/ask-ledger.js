// ============================================
// ask-ledger.js — one record of what we asked, when, and what came back.
//
// Replaces four bespoke suppression mechanisms that between them could not
// express the single most common outcome: the user ignored it.
//
//   declined_asks        — only written on an explicit "None" tap
//   diet_ask_sent_at     — one-shot timestamp
//   allergy_hint_shown_at— one-shot timestamp
//
// The gap that mattered (recommendation-engine review, 2026-07-27): silence
// wrote NOTHING. `flag_hits` only grows, so a user who scanned peanut snacks
// and never answered got the same "want me to always flag peanut?" on every
// single peanut scan, forever, with no cap and no decay. The system rewarded
// the one response we least want (a permanent decline, one tap) and punished
// the one people actually give (silence, free). This module makes silence a
// recorded outcome with a backoff schedule.
//
// PURE. No I/O, no env, no clock — every function takes the ledger and
// returns a new one. The caller persists it via updateUser like any other
// field. Deliberately not a class: this is data plus predicates, and the
// same discipline as pending.js (readPending returns null on any corruption,
// callers treat that as "start fresh") applies here — readLedger NEVER
// throws and NEVER returns a partial shape.
//
// ── The clock is APPEARANCES, not days or scans ──────────────────────────
// Backoff is measured in "how many more times has this thing shown up in
// something the user scanned", not elapsed time and not total scans. Time
// can't tell apart someone who scans peanut products daily from someone who
// hit one by accident; appearances can. It also needs no new counter —
// `flag_hits` already counts exactly this, and for a CATEGORY the caller
// sums its discriminators (category-ask.js's discriminatorHits). The ledger
// itself never computes appearances; the caller passes the number in, which
// is what keeps this module generic over asks that aren't tag-shaped.
// ============================================

// Extra appearances required before re-asking, indexed by how many times
// this ask has ALREADY been shown. Index 0 is unused (never shown = ask
// freely). Past the end of this table the ask is retired for good.
//
// 3 then 8: the first gap is short because a single ignore is weak evidence
// (they may simply have been busy), the second is long because two ignores
// is not. A third showing has never been answered twice and won't be.
const BACKOFF_APPEARANCES = [0, 3, 8];

// An ask retires permanently after this many soft "not right now" replies.
// Two is deliberate and lower than the ignore budget: a soft no is an ACTIVE
// answer, and someone who keeps buying peanut things and keeps saying "not
// right now" is telling us they eat peanuts, not that our timing is off.
const MAX_SOFT = 2;

// After any negative answer (soft or declined), the OPENING rung of any ask
// is suppressed for this many scans — including asks about entirely
// different ingredients. The signal isn't about the ingredient, it's that
// the user isn't in a configuring mood, and "I just said no and it asked me
// something else immediately" is the specific thing that reads as nagging.
// Follow-ups INSIDE an exchange the user already engaged with are exempt —
// those are cheap (see the loop in §7c) and this never sees them.
const COOLDOWN_SCANS = 2;

const EMPTY = () => ({ scans: 0, all_scans: 0, cooldown_until: 0, stopped: false, asks: {} });

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function num(v) {
  return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
}

// One ask's record, normalized. Unknown outcomes are dropped to null rather
// than preserved — an outcome this code doesn't understand must not be able
// to silently retire an ask (which is the failure direction that loses a
// safety prompt).
const OUTCOMES = new Set(['accepted', 'declined', 'soft']);

function normalizeEntry(e) {
  if (!isPlainObject(e)) return null;
  return {
    shown: num(e.shown),
    at_appearances: num(e.at_appearances),
    at_scan: num(e.at_scan),
    soft: num(e.soft),
    outcome: OUTCOMES.has(e.outcome) ? e.outcome : null,
  };
}

// Never throws, never returns a partial shape. Anything unrecognizable
// becomes a fresh ledger — same "treat null as start fresh" discipline as
// readPending. Losing a ledger costs at most a repeated ask; refusing to
// read a corrupt one would cost every ask the user has ever answered.
export function readLedger(user) {
  const raw = user?.ask_state;
  if (!isPlainObject(raw)) return EMPTY();
  const asks = {};
  if (isPlainObject(raw.asks)) {
    for (const [key, entry] of Object.entries(raw.asks)) {
      const clean = normalizeEntry(entry);
      if (clean) asks[key] = clean;
    }
  }
  return {
    scans: num(raw.scans),
    // Backfilled from `scans` for any ledger written before all_scans existed
    // (2026-07-28). Undercounts their cache hits to date, which is the safe
    // direction: it can only delay a re-ask, never fire one early.
    all_scans: Math.max(num(raw.all_scans), num(raw.scans)),
    cooldown_until: num(raw.cooldown_until),
    stopped: raw.stopped === true,
    asks,
  };
}

// Has this ask been settled for good? Accepted and declined are terminal by
// definition; the other two are the budgets running out.
function isRetired(entry) {
  if (!entry) return false;
  if (entry.outcome === 'accepted' || entry.outcome === 'declined') return true;
  if (entry.soft >= MAX_SOFT) return true;
  return entry.shown >= BACKOFF_APPEARANCES.length;
}

// May we show this ask right now?
//
// `appearances` — how many times the SUBJECT of this ask has turned up in
// the user's scans to date (flag_hits[tag], or the summed discriminator hits
// for a category). Callers that have no meaningful appearance count for an
// ask (the one-shot offers, e.g. the diet pick) pass 0 and get
// once-ever behaviour for free, since the shown>=1 branch can then never be
// satisfied.
//
// `opening` — is this the FIRST rung of an exchange (an unprompted ask
// riding a verdict), as opposed to a follow-up to something the user just
// tapped? Only opening rungs are subject to the global cooldown.
// `followUp` — this ask is riding a confirmation the user just tapped, not
// arriving unprompted. It skips the cooldown AND the appearance gap, because
// both exist to space out INTERRUPTIONS, and a follow-up inside an exchange
// the user opted into is not one: they are looking at the screen right now.
//
// Retirement is NOT skipped. An accepted, declined or twice-softly-refused
// ask stays closed, and `shown` still increments, so the schedule's total
// budget still caps how many times the question can ever appear.
//
// Added 2026-07-28: the chained diet ask fired almost never in live testing.
// The user skipped the scan-1 picklist, which armed a 3-appearance backoff,
// so by the time they were actively flagging ingredients — the single most
// engaged moment there is — the gap silently blocked the question.
export function canAsk(ledger, key, appearances = 0, { opening = true, followUp = false } = {}) {
  if (!ledger || ledger.stopped) return false;
  if (opening && !followUp && ledger.scans < ledger.cooldown_until) return false;

  const entry = ledger.asks?.[key];
  if (!entry) return true;              // never asked
  if (isRetired(entry)) return false;
  if (followUp) return true;

  const required = BACKOFF_APPEARANCES[entry.shown];
  if (required === undefined) return false;
  return num(appearances) >= entry.at_appearances + required;
}

// Record that the ask went out. Stores the appearance count AT SEND TIME,
// which is what the next canAsk measures the gap against — storing the gap
// itself would go stale the moment the schedule changed.
export function recordShown(ledger, key, appearances = 0) {
  const base = ledger || EMPTY();
  const entry = base.asks?.[key] || normalizeEntry({});
  return {
    ...base,
    asks: {
      ...base.asks,
      [key]: {
        ...entry,
        shown: entry.shown + 1,
        at_appearances: num(appearances),
        at_scan: base.scans,
        outcome: null,   // a re-ask reopens the question
      },
    },
  };
}

// Record what came back. 'soft' ("not right now") increments its own counter
// AND arms the global cooldown, as does 'declined'; 'accepted' clears the
// cooldown instead, because willingness is state-dependent and someone who
// just said yes is plainly in a configuring mood.
export function recordOutcome(ledger, key, outcome) {
  const base = ledger || EMPTY();
  if (!OUTCOMES.has(outcome)) return base;
  const entry = base.asks?.[key] || normalizeEntry({});
  const negative = outcome === 'soft' || outcome === 'declined';
  return {
    ...base,
    cooldown_until: negative ? base.scans + COOLDOWN_SCANS : 0,
    asks: {
      ...base.asks,
      [key]: {
        ...entry,
        outcome,
        soft: outcome === 'soft' ? entry.soft + 1 : entry.soft,
      },
    },
  };
}

// Wipe an ask's record entirely, so its next offer starts from scratch.
//
// For a QUESTION, 'accepted' is terminal and correct: "yes, I have a peanut
// allergy" answers that question for good. For a TOOL, it isn't — using the
// add loop successfully means the tool works and should stay available, not
// that the user is done with it forever.
//
// Recording the loop's success as 'accepted' switched it off permanently
// after ONE use (found live, 2026-07-27: a second scan of the same product
// fell through to the old category ask, because the loop had retired itself
// the moment it worked). Retirement must be driven by rejection, never by
// success.
//
// Also clears the global cooldown: someone who just tapped through a picker
// is plainly in a configuring mood, and suppressing the next ask for them is
// exactly backwards.
export function resetAsk(ledger, key) {
  const base = ledger || EMPTY();
  const asks = { ...base.asks };
  delete asks[key];
  return { ...base, cooldown_until: 0, asks };
}

// One scan's tick of the clock. Called ONLY for scans that carry new
// evidence — a cache hit is a re-scan of a product already seen, and letting
// it advance the clock would let someone re-scan the same packet to fast-
// forward through a backoff window. Same premise as flag_hits' own cache-hit
// exclusion, and the two counters must stay in step for the appearance
// arithmetic above to mean anything.
// `newEvidence` false = a cache hit, i.e. a re-scan of a product already
// seen. It still advances `all_scans` but not `scans`, because the two
// counters answer different questions and only one of them can be gamed:
//
//   scans      — "how much NEW evidence have I seen". Drives every
//                appearance-based ask. Must exclude cache hits, or someone
//                could re-scan one packet to fast-forward a backoff window.
//   all_scans  — "how much has this person used the product". Drives the
//                DIET ask, which is not evidence-driven at all: a re-scan is
//                still a use, and someone who scans the same three snacks
//                repeatedly is still building a habit. Nobody games their way
//                toward being ASKED a question, so the exclusion buys nothing
//                here and costs the ask its clock.
//
// Found live 2026-07-28: three cache hits in a test run left the diet clock
// frozen, so the scan-4 re-ask never arrived. The arithmetic was right; the
// counter was the wrong one.
export function recordScan(ledger, { newEvidence = true } = {}) {
  const base = ledger || EMPTY();
  return {
    ...base,
    scans: newEvidence ? base.scans + 1 : base.scans,
    all_scans: num(base.all_scans) + 1,
  };
}

// The hard escape: "stop asking me". Global, permanent, and deliberately not
// expressible any other way — having a real off switch is what lets every
// other rule above stay relatively relaxed. Reversible only by an explicit
// resume (a user who later engages with the profile editor).
export function stopAsking(ledger) {
  return { ...(ledger || EMPTY()), stopped: true };
}

export function resumeAsking(ledger) {
  return { ...(ledger || EMPTY()), stopped: false, cooldown_until: 0 };
}

// The button id IS the phrase, so a tap and a typed "stop asking" resolve
// through one path (CLAUDE.md's rule for every option list in this app).
// commands.js owns the handler for both.
export const STOP_ASKING_TOKEN = 'stop asking';
export const RESUME_ASKING_TOKEN = 'start asking';

// How many times this ask has gone out, INCLUDING the showing the user is
// replying to right now (recordShown ran before the send). So a reply to the
// very first showing reads 1.
export function askShownCount(ledger, key) {
  return num(ledger?.asks?.[key]?.shown);
}

// Whether a "no" to this ask should carry the global stop offer (2026-08-14).
//
// Gated on this NOT being first contact. BACKOFF_APPEARANCES is [0, 3, 8], so
// showing 1 is unprompted, showing 2 comes after a 3-appearance gap and
// showing 3 after an 8-appearance gap — this fires on the latter two, the
// ones where we have already come back to someone who did not engage.
//
// Offering it on showing 1 would put the most terminal answer in the app in
// front of someone who has been asked once, which is the same mistake
// `declined_asks` made and this module was written to undo. Withholding it
// forever is the opposite mistake: `stopAsking` existed for a month with
// nothing calling it, so the "real off switch" the comment above promises
// was not reachable at all.
const STOP_OFFER_AFTER_SHOWINGS = 2;

export function shouldOfferStop(ledger, key) {
  if (!ledger || ledger.stopped) return false;
  return askShownCount(ledger, key) >= STOP_OFFER_AFTER_SHOWINGS;
}

// Migration shim: an existing user's `declined_asks` array predates this
// module and still carries real, user-given declines that must keep
// suppressing their asks. Folded in at READ time rather than by a backfill,
// because the array is the only record and a backfill would have to run
// before any deploy that stopped writing it. Entries already in the ledger
// win — the ledger is the newer, richer record.
export function withLegacyDeclines(ledger, user) {
  const declined = Array.isArray(user?.declined_asks) ? user.declined_asks : [];
  if (!declined.length) return ledger;
  const asks = { ...ledger.asks };
  for (const key of declined) {
    if (typeof key !== 'string' || asks[key]) continue;
    asks[key] = { shown: 1, at_appearances: 0, at_scan: 0, soft: 0, outcome: 'declined' };
  }
  return { ...ledger, asks };
}

// The diet ask's own legacy marker, folded in the same way (2026-07-28).
//
// `diet_ask_sent_at` was a one-shot timestamp: set the first time the picker
// went out, whether or not the user answered, and read as "never ask again".
// So a single ignored picklist on someone's second-ever message ended the
// most valuable question in the product, permanently. The ledger replaces it
// with a backoff schedule — but every user already carrying the timestamp
// needs a starting position, or they would all become eligible at once on
// deploy and get re-asked in a burst.
//
// Seeded as shown-once with `at_appearances = ledger.scans`: "as if we asked
// them just now", so the normal +3 gap runs from deploy rather than from
// whenever the original ask went out. outcome stays null — silence is not a
// decline, which is the entire premise of this module.
export function withLegacyDietAsk(ledger, user, key) {
  if (!user?.diet_ask_sent_at) return ledger;
  if (ledger.asks?.[key]) return ledger;
  return {
    ...ledger,
    asks: {
      ...ledger.asks,
      [key]: { shown: 1, at_appearances: dietClock(ledger), at_scan: num(ledger.scans), soft: 0, outcome: null },
    },
  };
}

// The one way to read a ledger. Both legacy folds are applied here rather
// than at each call site: a site that forgot withLegacyDietAsk would re-ask
// every already-asked user immediately, which is precisely the burst the
// seeding exists to prevent. Callers should never compose these by hand.
export function loadLedger(user, dietAskKey = DIET_ASK_KEY) {
  return withLegacyDietAsk(withLegacyDeclines(readLedger(user), user), user, dietAskKey);
}

// One key for the whole diet question, whatever surface raises it — the
// scan-1 picklist, a later re-ask, or a chained offer after an allergy
// confirm. Same rule as TRADITION_ASK_KEY: asked once, however it was
// reached. Three surfaces with three independent budgets is how a user ends
// up prompted about their diet on five scans in a row.
//
// Lives here, not in onboarding.js, because ask-ledger is what every
// consumer already imports and the key must not travel with the picklist's
// presentation.
export const DIET_ASK_KEY = 'diet';

// The diet ask's clock — every scan, including re-scans. See recordScan for
// why this question uses a different counter from the evidence-driven asks.
// One accessor so no caller has to remember which of the two it wants.
export function dietClock(ledger) {
  return Math.max(num(ledger?.all_scans), num(ledger?.scans));
}

export const __test = { BACKOFF_APPEARANCES, MAX_SOFT, COOLDOWN_SCANS, STOP_OFFER_AFTER_SHOWINGS };

// Persist the ledger ON ITS OWN, never bundled with anything else.
//
// updateUser sends ONE PATCH containing every field it's given, so a single
// unwritable column fails the whole request. Bundling ask_state with a
// profile write meant that on a database where migration 020 hasn't run yet,
// tapping "Peanut allergy" would silently fail to store the allergy — the
// ledger update took the real write down with it. Ask bookkeeping must never
// be able to do that.
//
// Kept deliberately best-effort: losing a ledger write costs at most a
// repeated ask, which is the failure this module exists to reduce, not one it
// must never allow. The caller decides whether to await (an ask being SHOWN,
// where the record matters this turn) or defer it via waitUntil.
export async function saveLedger(updateUser, phone, ledger, env) {
  try {
    await updateUser(phone, { ask_state: ledger }, env);
  } catch (err) {
    console.log(`[ask-ledger] save_failed err=${err.message}`);
  }
}
