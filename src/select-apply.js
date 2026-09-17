// ============================================
// select-apply.js — the hosted select-form's submit path
// (PRD-select-form.md §7, §9, §9.4, §9.5).
//
// Split like everywhere else in this codebase: the plan* functions here are
// PURE (user, sanitized payload) -> { fields, ...report } — same contract as
// profile-edit.js's planAddRules/planUnflag, which this module is a caller
// of, not a reimplementation of. The only I/O in this file is applySubmit,
// which does the lease-then-commit dance (select-session.js) around ONE
// updateUser call.
// ============================================

import { CATEGORIES, TAGS, TIERS } from './watchlist.js';
import {
  planAddRules, planUnflag, planVariance, ruleLabel, parseRuleId,
} from './profile-edit.js';
import { ALLERGY_ONLY_CATEGORIES, DIET_IDENTITY_KEYS, hasConfirmedDiet } from './profiles.js';
import { allowedScreen1Ids, DIET_ROW_IDS, currentDietRowId, screen1EligibleIds } from './select-form.js';
import { DIET_PICK_MAP, baseDietForPick } from './onboarding.js';
import { readLedger, resetAsk, loadLedger, recordOutcome } from './ask-ledger.js';
import { PRIORITY } from './ask-queue.js';
import { ADD_ASK_KEY } from './rule-add.js';
import { updateUser } from './database.js';
import { leaseSession, releaseSession, commitSession } from './select-session.js';

// row id ("Jain") -> { base_diet, religious_overlay, label } — built from
// DIET_PICK_MAP (onboarding.js) rather than hand-written, so the select form
// can never name a diet combination the WhatsApp picker doesn't also produce
// (§7.1: "never a second implementation of 'apply a diet'").
const DIET_LABEL_MAP = (() => {
  const m = {};
  for (const v of Object.values(DIET_PICK_MAP)) m[v.label] = v;
  return m;
})();

// ── §9 — allowlisting ────────────────────────────────────────────────────────

// `storedScreen1Ids` are the ids the CTA actually offered for this link (the
// session's own snapshot row list) — unioned in because a legitimately
// offered scan-suggested row (not yet a rule, so a fresh screen1EligibleIds
// computation off the live user wouldn't include it) must still be
// checkable. Everything else is dropped silently, never reported as an
// error — the frontend is untrusted (§9).
export function sanitizePayload(user, storedScreen1Ids, payload) {
  const shownScreen1Ids = Array.isArray(storedScreen1Ids) ? [...new Set(storedScreen1Ids)] : [];
  const allowed1 = new Set([...allowedScreen1Ids(user), ...shownScreen1Ids]);
  const screen1Ids = Array.isArray(payload?.screen1Checked)
    ? [...new Set(payload.screen1Checked.filter((id) => typeof id === 'string' && allowed1.has(id)))]
    : [];

  const dietId = (typeof payload?.diet === 'string' && DIET_ROW_IDS.has(payload.diet)) ? payload.diet : null;

  let variance = null;
  const v = payload?.variance;
  if (v && (v.tradition === 'jain' || v.tradition === 'baps') && Array.isArray(v.ids)) {
    const points = new Set(CATEGORIES[v.tradition]?.variancePoints || []);
    variance = {
      tradition: v.tradition,
      ids: [...new Set(v.ids.filter((id) => typeof id === 'string' && points.has(id)))],
    };
  }

  // The rows screen 1 put in front of the user this visit — NOT the allowlist
  // above, which is deliberately wider (it unions in everything the user
  // holds so a stale link can still submit). computePlan reads this to record
  // the rows left UNCHECKED as answered, and that recording must only ever
  // cover questions actually shown. The caller is responsible for passing []
  // when screen 1 wasn't visible (select-route.js).
  return { screen1Ids, dietId, variance, shownScreen1Ids };
}

// ── §7.1 — the diff ──────────────────────────────────────────────────────────

function isAllergyTierRuleId(ruleId) {
  const { kind, id } = parseRuleId(ruleId);
  return kind === 'category' ? ALLERGY_ONLY_CATEGORIES.includes(id) : TAGS[id]?.tier === TIERS.ALLERGY;
}

// The diet fields a pick writes — mirrors resolveDietPick/
// resolveDietPickFreeText's own field computation in pending-registry.js
// (base_diet + religious_overlay + confirmed_profiles), since §7.1 requires
// one implementation of "apply a diet". This is a second call site of the
// SAME shape (DIET_LABEL_MAP, itself built from DIET_PICK_MAP) rather than a
// shared function, because that logic sits inline in a much larger resolver
// there — extracting it is a reasonable future cleanup, not required for
// this to be correct today.
function dietFieldsFor(user, pick) {
  const existingConfirmed = Array.isArray(user.confirmed_profiles) ? user.confirmed_profiles : [];
  const nonDietEntries = existingConfirmed.filter((c) => !DIET_IDENTITY_KEYS.includes(c));
  // B44 — third write path, same rule: picking Jain or Swaminarayan on the WEB
  // FORM must not drop a vegan to vegetarian either. All three paths now share
  // one definition (onboarding.js's baseDietForPick) rather than three copies
  // of `pick.base_diet`.
  const fields = { base_diet: baseDietForPick(user, pick) };
  if (pick.religious_overlay) {
    fields.religious_overlay = pick.religious_overlay;
    fields.confirmed_profiles = nonDietEntries;
  } else {
    fields.religious_overlay = null;
    fields.confirmed_profiles = [...new Set([...nonDietEntries, pick.base_diet])];
  }
  return fields;
}

function overlayCatFor(dietId) {
  if (dietId === 'Jain') return 'jain';
  if (dietId === 'Swaminarayan') return 'baps';
  return null;
}

// Which per-scan category asks a screen-1 row ANSWERS, whether it was ticked
// or not — the ask-ledger keys to record against (they key on the category
// id, ask-queue.js's PRIORITY).
//
// Usually just the row's own category. The exception is the pair the
// watchlist models as parent/child: "Egg allergy" (`egg`) extends `eggless`,
// and `egg` is not itself an ask key — the question the engine would later
// raise about the very same ingredient is keyed `eggless`. Without the second
// half of this, ticking nothing on a screen that showed "Egg allergy" would
// still produce "do you avoid egg?" two scans later, which is the whole bug
// this function exists to close.
//
// Stated as a subset test rather than a hand-written egg->eggless map so it
// stays true if the watchlist grows another such pair: an ask is answered by
// this row only when EVERY ingredient it would ask about is an ingredient
// this row already covers. That keeps it conservative in the direction that
// matters — `dairy_free` does not silence `vegan` (vegan asks about egg and
// honey too), and nothing on screen 1 silences `vegetarian`.
function askKeysAnsweredBy(catId) {
  const own = CATEGORIES[catId]?.discriminators || [];
  if (!own.length) return [];
  const covered = new Set(own);
  return PRIORITY.filter((key) => {
    const d = CATEGORIES[key]?.discriminators || [];
    return d.length > 0 && d.every((tag) => covered.has(tag));
  });
}

// PURE. Computes everything a submit would do, without writing anything.
// Called once to decide whether a confirm is owed (§7.5/§7.6/§7.6.1) and,
// once the caller has that answer, called again (or reused) to get the
// actual `fields` to write.
export function computePlan(user, sanitized) {
  const { screen1Ids, dietId, variance } = sanitized;

  // -- screen 1: checked-not-held -> add; held-now-unchecked -> remove (§7.1).
  // `held` is exactly what screen 1 rendered as pre-checked (screen1EligibleIds
  // .held) — the same set buildScreen1Rows used, so the diff can never see a
  // different "currently held" picture than the page the user just filled in.
  const held = screen1EligibleIds(user).held;
  const heldNow = new Set(held);
  const checkedSet = new Set(screen1Ids);
  const toAdd = screen1Ids.filter((id) => !heldNow.has(id));
  const toRemove = held.filter((id) => !checkedSet.has(id));

  const addPlan = planAddRules(user, toAdd, 'select_form');
  const afterAdd = { ...user, ...addPlan.fields };
  const removePlan = planUnflag(afterAdd, toRemove, { source: 'select_form' });
  const afterRemove = { ...afterAdd, ...removePlan.fields };

  // -- diet: "Skip for now" and re-picking the SAME diet are both no-ops
  // (§5.1, §7.5) — only a genuinely different named diet counts as a switch.
  const currentDiet = currentDietRowId(user);
  const pick = dietId && dietId !== 'Skip for now' ? DIET_LABEL_MAP[dietId] : null;
  const dietChanging = !!pick && dietId !== currentDiet;
  const dietFields = dietChanging ? dietFieldsFor(afterRemove, pick) : {};
  const afterDiet = { ...afterRemove, ...dietFields };
  const isSwitch = dietChanging && hasConfirmedDiet(user);

  // -- variance (screen 3): only applied if it matches the overlay this
  // submit actually resolves to (freshly picked, or already held) — a
  // mismatched tradition (a stale screen 3 left open after the diet pick
  // changed) is dropped rather than applied to the wrong overlay.
  const expectedOverlay = dietChanging ? overlayCatFor(dietId) : overlayCatFor(currentDiet);
  let variancePlan = { fields: {}, allowed: [], avoided: [], refused: [] };
  // The contextual per-scan variance ask (variance-ask.js's
  // findVariancePointToAsk) fires when a variance point decides a verdict and
  // the user has never DECIDED it. Going through this form IS deciding it: a
  // Jain user who opens "Customize Jain", sees onion checked and submits has
  // confirmed onion should stay flagged. Recording that here is what stops
  // the very next onion scan from asking "is onion actually fine to eat?" —
  // the exact nag the mid-scan ask used to produce for a rule the user just
  // reaffirmed (2026-08-14).
  //
  // recordOutcome(..., 'accepted') — NOT declined_asks — is what actually
  // does this, matching pending-registry.js's resolveVariancePick exactly
  // (both its 'avoid' AND 'fine' branches record 'accepted': in this ledger's
  // vocabulary that means "the question was answered", independent of which
  // way). A first cut of this wrote declined_asks alone and shipped, then
  // failed on the ACTUAL reported user: declined_asks is only a legacy
  // migration source (ask-ledger.js's withLegacyDeclines), and its own guard
  // — `if (asks[key]) continue` — skips folding it in whenever a real
  // ask_state entry for that tag ALREADY exists. Anyone who had been asked
  // about onion even once before opening this form (which is exactly who hits
  // this path — the ask is what usually sends them here) already has that
  // entry, so the write was silently ignored and the contextual ask returned
  // once their appearance count cleared the backoff gap. Verified against the
  // exact shape of the reported user (a pre-existing ask_state.asks.onion
  // entry, no prior declined_asks) before and after this fix.
  //
  // 'accepted' also sidesteps a second problem 'declined' would have caused:
  // recordOutcome arms the global cooldown for 'declined'/'soft' (an ask
  // being IGNORED or refused means "not in a configuring mood right now"),
  // but clears it for 'accepted' — correct here, since submitting this form
  // is the single most engaged, configuring-mood action in the product, not
  // a signal to go quiet on unrelated asks for the next two scans.
  //
  // Recorded for every point on the screen, checked or not — each one was a
  // real, deliberate answer, not just the ones that changed from default.
  // ONE ledger for the whole submit — screen 1's silences below write to the
  // same object. Two independent loadLedger calls each setting `ask_state`
  // would mean whichever spread last silently erased the other, which is
  // exactly how the original variance write was lost (applySubmit, 2026-08-14).
  let ledger = loadLedger(user);
  let ledgerTouched = false;

  if (variance && variance.tradition === expectedOverlay) {
    const points = CATEGORIES[variance.tradition]?.variancePoints || [];
    const checked = new Set(variance.ids);
    const avoid = points.filter((id) => checked.has(id));
    const allow = points.filter((id) => !checked.has(id));
    variancePlan = planVariance(afterDiet, { allow, avoid }, 'select_form');

    for (const tag of points) ledger = recordOutcome(ledger, tag, 'accepted');
    ledgerTouched = ledgerTouched || points.length > 0;
  }

  // -- screen 1's UNCHECKED rows are answers too -------------------------
  //
  // Same principle as the variance block above, applied to the screen that
  // had been missing it. A user who is shown "Sesame allergy" and leaves the
  // box empty has said no; the per-scan engine had no way to know that
  // (findTriggeredCategory only skips a category the user has CONFIRMED), so
  // the next label with sesame on it asked "want me to always flag sesame?"
  // — a question they had answered by omission minutes earlier. The onion
  // screen and the allergy screen were treating the same gesture as two
  // different things.
  //
  // `shownScreen1Ids` is the rendered row list, and it is [] whenever screen
  // 1 wasn't visible (select-route.js) — silence only counts as an answer
  // when the question was actually on the page.
  //
  // UNCHECKED ONLY, deliberately. A ticked row lands in confirmed_profiles,
  // which findTriggeredCategory already honours, so recording it buys
  // nothing — and it would bind a state this form never asked about: if the
  // user later turns that rule off through some other surface, the question
  // becomes live again and should be askable again.
  //
  // Category rows only. The tag rows on this screen are personal rules the
  // user already holds, and no category ask keys on them.
  //
  // 'accepted', matching the variance block: in this ledger's vocabulary it
  // means "the question was answered", not "the answer was yes" — and unlike
  // 'declined' it doesn't arm the global cooldown, which would be backwards
  // for someone who just sat and filled in a form.
  const shownIds = Array.isArray(sanitized.shownScreen1Ids) ? sanitized.shownScreen1Ids : [];
  for (const rowId of shownIds) {
    if (checkedSet.has(rowId)) continue;
    const { kind, id } = parseRuleId(rowId);
    if (kind !== 'category') continue;
    for (const key of askKeysAnsweredBy(id)) {
      ledger = recordOutcome(ledger, key, 'accepted');
      ledgerTouched = true;
    }
  }

  const fields = {
    ...addPlan.fields,
    ...removePlan.fields,
    ...dietFields,
    ...variancePlan.fields,
    ...(ledgerTouched ? { ask_state: ledger } : {}),
  };

  // Removal confirm (§7.6): 2+ rules, or any single allergy-tier one.
  const removalNeedsConfirm = removePlan.removed.length >= 2
    || removePlan.removed.some(isAllergyTierRuleId);

  return {
    fields,
    added: addPlan.added,
    removed: removePlan.removed,
    stillFlagged: removePlan.stillFlagged,
    refused: removePlan.refused,
    dietChanged: dietChanging,
    dietIsSwitch: isSwitch,
    dietFrom: currentDiet,
    dietTo: dietChanging ? dietId : null,
    variance: { allowed: variancePlan.allowed, avoided: variancePlan.avoided },
    // Whether the allergy screen was in front of the user this visit — the
    // same fact the silence-recording above turns on, so the confirmation's
    // "missed something?" line can never be shown for boxes that were never
    // offered, nor withheld from boxes that were.
    screen1Shown: shownIds.length > 0,
    confirmNeeded: isSwitch || removalNeedsConfirm,
  };
}

// ── §7.5/§7.6.1 — one confirm dialog, not two ───────────────────────────────

function removedRuleName(ruleId) {
  return ruleLabel(ruleId).replace(/^./, (c) => c.toUpperCase());
}

function stopSkippingLine(dietFrom) {
  const overlay = overlayCatFor(dietFrom);
  const points = overlay ? (CATEGORIES[overlay]?.variancePoints || []) : [];
  return points.length ? `I'll stop skipping ${namesJoined(points.map(shortName))}.` : null;
}

// Three DISTINCT shapes, not one generic template stitched together — §7.5,
// §7.6 and §7.6.1 each specify their own opening line, their own list style,
// and their own yes-label, and they genuinely differ: the removal-only
// dialog names the count and joins with "·" ("Peanut allergy · Sesame
// allergy"); the combined one folds the count into ONE opening sentence with
// the diet switch and joins removed names with "and" instead. The combined
// case also drops "Your allergy rules aren't affected" entirely — that line
// is only true when nothing else is being removed, and asserting it while
// also removing an allergy rule would be actively wrong.
export function buildConfirmDialog(user, plan) {
  if (!plan.confirmNeeded) return null;
  const removedCount = plan.removed.length;
  const isSwitch = plan.dietIsSwitch;

  // §7.6.1 — both at once, one dialog.
  if (isSwitch && removedCount > 0) {
    const lines = [
      `You're switching from ${plan.dietFrom} to ${plan.dietTo},\nand turning off ${removedCount} rule${removedCount === 1 ? '' : 's'}.`,
    ];
    const stopSkipping = stopSkippingLine(plan.dietFrom);
    if (stopSkipping) lines.push(stopSkipping);
    const names = namesJoined(plan.removed.map(removedRuleName));
    lines.push(`I'll stop flagging ${names}.`);
    return { body: lines.join('\n\n'), yesLabel: 'Yes, save it' };
  }

  // §7.5 — a diet switch, nothing removed.
  if (isSwitch) {
    const lines = [`You're switching from ${plan.dietFrom} to ${plan.dietTo}.`];
    const stopSkipping = stopSkippingLine(plan.dietFrom);
    if (stopSkipping) lines.push(stopSkipping);
    lines.push("Your allergy rules aren't affected.");
    return { body: lines.join('\n\n'), yesLabel: 'Yes, switch' };
  }

  // §7.6 — removal(s), no diet switch.
  if (removedCount === 1) {
    return {
      body: `You're turning off ${removedRuleName(plan.removed[0])}.\n\nI'll stop flagging it on every scan.`,
      yesLabel: 'Yes, turn it off',
    };
  }
  const named = plan.removed.map(removedRuleName).join(' · ');
  return {
    body: `You're turning off ${removedCount} rules:\n${named}\n\nI'll stop flagging these on every scan.`,
    yesLabel: 'Yes, turn them off',
  };
}

// ── §7.4 — never say Saved unless it saved ──────────────────────────────────

// Order-independent deep equality. Needed because Postgres `jsonb` does NOT
// preserve object key order on round-trip (unlike `json`, which is stored as
// text) — the row PATCH returns can legitimately hand back an object with
// the same keys/values in a different order, and a naive
// JSON.stringify(a) === JSON.stringify(b) would call that a verification
// FAILURE for every save touching an object field (ask_state, an overrides
// entry, ...). Found live (2026-08-13): every submission includes ask_state,
// so the naive version failed every single save.
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === 'object') {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    return keysA.length === keysB.length && keysA.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

// Not a re-read — just checks the row Supabase handed back on the same PATCH
// actually contains what was sent.
export function verifyWrittenRow(row, fields) {
  if (!row) return false;
  return Object.keys(fields).every((key) => deepEqual(row[key], fields[key]));
}

// ── §7.3 — lease, apply, commit ─────────────────────────────────────────────

// Orchestrates the one write (§7.2): profile fields + the ask-ledger reset
// (§10.0) ride in the SAME updateUser call. Returns { ok, row } — on ok:false
// the caller must show the "couldn't save" error and leave the link usable
// (release already happened here).
export async function applySubmit(token, phone, user, fields, env) {
  const leased = await leaseSession(token, env);
  if (!leased) return { ok: false, reason: 'lease_failed' };

  // Base the reset on fields.ask_state when computePlan already produced one
  // (the variance-recordOutcome update above), not a fresh readLedger(user) —
  // that would silently discard it, since this key is written unconditionally
  // below and previously always won regardless of what computePlan set. Found
  // and fixed in the same pass as the recordOutcome fix itself (2026-08-14):
  // the two bugs compounded — even a working recordOutcome call in
  // computePlan would have been thrown away right here before ever reaching
  // the database.
  const ledger = readLedger(fields.ask_state ? { ask_state: fields.ask_state } : user);
  const withAskState = { ...fields, ask_state: resetAsk(ledger, ADD_ASK_KEY) };

  let result;
  try {
    result = await updateUser(phone, withAskState, env);
  } catch (err) {
    console.log(`[select-apply] write_error err=${err.message}`);
    result = { ok: false, row: null };
  }

  if (!result?.ok || !verifyWrittenRow(result.row, withAskState)) {
    await releaseSession(token, env);
    return { ok: false, reason: 'write_not_verified' };
  }

  await commitSession(token, env);
  return { ok: true, row: result.row };
}

// ── §7.9 — confirmation copy ─────────────────────────────────────────────────

// "peanut", "dairy", "gluten" — the short food word, same convention as
// profile-edit.js's flaggableRestrictions `short` helper: strip " allergy"/
// "-free" off a category label, humanize a bare tag id. Copy-facing only;
// never used for matching.
function shortName(ruleId) {
  const { kind, id } = parseRuleId(ruleId);
  if (kind === 'category') {
    const label = CATEGORIES[id]?.label || id;
    return label.replace(/\s*allergy$/i, '').replace(/-free$/i, '').toLowerCase();
  }
  return id.replace(/_/g, ' ');
}

function namesJoined(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// Line 1: what I'll watch for from now on — newly added AND anything that
// survived removal, in ONE sentence (§7.9's "why 1 and 3 became one line").
// Added is capped at 3 named then "and N more"; survivors are NEVER trimmed
// and each carries its own "(comes with X)" bracket.
// `asClause` (2026-09-12) — render as a continuation of the diet sentence
// ("..., and I'll watch for peanut too.") instead of a standalone one. The
// two used to be emitted as separate paragraphs, which read as two unrelated
// announcements about the same thirty seconds of work:
//
//     From now on I'll watch for peanut.
//
//     You're Vegan now.
//
// They are one act, so they are now one sentence whenever both happened.
function buildWatchLine(plan, { asClause = false } = {}) {
  const addedNames = plan.added.map(shortName);
  const survivorEntries = [...plan.stillFlagged, ...plan.refused].filter((s) => s.heldBy);
  if (!addedNames.length && !survivorEntries.length) return null;

  // Survived-only gets its OWN sentence (§7.9's "survived only" example) —
  // "I'll keep watching for shellfish — it comes with Vegetarian." — not the
  // "From now on..." bracket style, which is for when something was ALSO
  // just added. A dash reads naturally for one survivor; several fall back
  // to the bracket form, since "it comes with" doesn't pluralize across
  // different reasons.
  if (!addedNames.length) {
    if (survivorEntries.length === 1) {
      const [s] = survivorEntries;
      return `I'll keep watching for ${shortName(s.rule)} — it comes with ${s.heldBy}.`;
    }
    const bracketed = survivorEntries.map((s) => `${shortName(s.rule)} (comes with ${s.heldBy})`);
    return `I'll keep watching for ${namesJoined(bracketed)}.`;
  }

  const addedPart = addedNames.length > 3
    ? `${namesJoined(addedNames.slice(0, 3))} and ${addedNames.length - 3} more`
    : namesJoined(addedNames);
  const survivorParts = survivorEntries.map((s) => `${shortName(s.rule)} (comes with ${s.heldBy})`);
  const parts = [addedPart, ...survivorParts];
  return asClause
    ? `and I'll watch for ${namesJoined(parts)} too.`
    : `From now on I'll watch for ${namesJoined(parts)}.`;
}

// Line 2: what I've stopped watching for — capped at 3 named then "and a few
// more" (a vaguer cap than line 1's, deliberately — this line exists for
// completeness, not to be checked item by item).
function buildStoppedLine(plan) {
  const names = plan.removed.map(shortName);
  if (!names.length) return null;
  const shown = names.length > 3
    ? `${namesJoined(names.slice(0, 3))} and a few more`
    : namesJoined(names);
  return `I've stopped watching for ${shown}.`;
}

// Line 3: the diet, and what it means in practice. Unlike lines 1 and 2, §7.9
// gives this line no cap at all — "never what stayed the same (except the
// diet line, which is the one thing a user re-reads)" — so every still-
// avoided variance point is named, never silently sliced (the app's own
// stated convention: a truncation that doesn't say so is a bug, not a cap).
// The variance points a newly-picked overlay will now skip, already joined
// for copy — or null when there are none (and for every non-overlay diet).
// Pulled out of buildDietLine so buildConfirmationMessage can ask the same
// question without re-deriving it or matching on the rendered string: this
// clause is what makes the diet sentence long and gives it its own trailing
// "too", which is precisely when the watch clause must NOT be joined onto it.
function dietSkipNames(plan) {
  if (!plan.dietChanged || plan.dietTo === 'Skip for now') return null;
  const overlay = overlayCatFor(plan.dietTo);
  if (!overlay) return null;
  const points = CATEGORIES[overlay]?.variancePoints || [];
  const avoided = points.filter((id) => plan.variance.avoided.includes(id) || !plan.variance.allowed.includes(id));
  return avoided.length ? namesJoined(avoided.map(shortName)) : null;
}

function buildDietLine(plan) {
  if (!plan.dietChanged || plan.dietTo === 'Skip for now') return null;
  const overlay = overlayCatFor(plan.dietTo);
  if (overlay) {
    const named = dietSkipNames(plan);
    return named
      ? `You're ${plan.dietTo} now, so I'll skip ${named} too.`
      : `You're ${plan.dietTo} now.`;
  }
  // "You're Vegan now", matching the overlay branch's opening above. It read
  // "You're set as Vegan now" — a third sentence shape for the same fact,
  // and the one that made this line hardest to join onto anything else.
  return `You're ${plan.dietTo} now.`;
}

// Returns { headline, lines } — lines is a plain array of strings, one per
// paragraph, in the fixed order §7.9 specifies. Callers join with blank
// lines for WhatsApp and with <p> tags for the saved screen.
// Line 4 — the recovery path, and the ONLY thing standing between a
// mis-tapped checkbox and a rule that silently never existed.
//
// Submitting this form now SETTLES every allergy box left empty (computePlan
// above): the per-scan engine stops asking about them, which is what the form
// is for — a deliberate blank is an answer, and re-asking is a nag. The cost
// is that an ACCIDENTAL blank — the box someone meant to tick and missed —
// loses the one mechanism that used to catch it later.
//
// The underlying fact is never hidden either way: an unticked allergen still
// prints on every verdict that contains it ("🚩 _Allergy_: has gluten and
// sesame" — verdict.js's allergens block is gated only on whether the user
// already holds the rule, never on an ask). So a forgotten tick costs the ❌,
// not the information. This line is what turns that standing disclosure into
// something the user can act on, shown at the one moment they are looking at
// what they just saved and might think "did I miss one?".
//
// The example phrase is load-bearing, not decoration — same reasoning as the
// verdict CTA's own comment (verdict.js): a bare ingredient name matches
// nothing, so the copy has to demonstrate a phrasing that actually routes.
// "flag sesame" did NOT route until it was made to (edit-parser.js's
// RE_EDIT_SIGNAL, same change as this line); the two must not drift apart.
//
// Shown only when screen 1 actually rendered — on a diet-only or
// tradition-only visit there were no boxes to miss, and the line would be
// answering a question nobody asked.
const MISSED_SOMETHING_LINE = 'Missed something? Just tell me any time — like "flag sesame".';

export function buildConfirmationMessage(plan) {
  // The diet leads when it changed — it is the biggest fact, and the one the
  // user re-reads — and the newly-watched rules ride on the end of that same
  // sentence rather than arriving as their own announcement. Order is
  // therefore diet-then-watch here, the reverse of §7.9's original 1/2/3,
  // because a sentence cannot be continued by something printed above it.
  const dietLine = buildDietLine(plan);
  // Not joined when the diet sentence already carries its own skip clause —
  // that one is long, unbounded by design (§7.9 caps it at nothing), and
  // already ends in "too". Appending a second clause to it produced
  // "...mushroom and honey too, and I'll watch for peanut too."
  const joinable = !!dietLine && plan.added.length > 0 && dietSkipNames(plan) === null;
  const watchLine = buildWatchLine(plan, { asClause: joinable });
  // One ARRAY ENTRY PER PARAGRAPH — never a '\n\n' inside a single entry.
  // The WhatsApp caller joins these with blank lines, but the saved screen
  // wraps each entry in its own <p>, so an embedded break would render as one
  // run-on paragraph there (§7.9).
  const opening = joinable
    // buildDietLine always ends in a period; the clause continues that
    // sentence, so the period comes off and a comma goes in.
    ? [`${dietLine.replace(/\.$/, '')}, ${watchLine}`]
    : [dietLine, watchLine];
  const changes = [...opening, buildStoppedLine(plan)].filter(Boolean);
  // The headline reads off the CHANGES, never off the recovery line — a visit
  // that altered nothing is still "nothing to change", and letting an
  // always-present line flip that to "All set" would state the opposite.
  const lines = plan.screen1Shown ? [...changes, MISSED_SOMETHING_LINE] : changes;
  if (!changes.length) {
    return { headline: 'Nothing to change — you’re all good', lines };
  }
  return { headline: 'All set', lines };
}
