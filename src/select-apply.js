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
import { DIET_PICK_MAP } from './onboarding.js';
import { readLedger, resetAsk, loadLedger, recordOutcome } from './ask-ledger.js';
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
  const allowed1 = new Set([...allowedScreen1Ids(user), ...(Array.isArray(storedScreen1Ids) ? storedScreen1Ids : [])]);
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

  return { screen1Ids, dietId, variance };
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
  const fields = { base_diet: pick.base_diet };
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
  if (variance && variance.tradition === expectedOverlay) {
    const points = CATEGORIES[variance.tradition]?.variancePoints || [];
    const checked = new Set(variance.ids);
    const avoid = points.filter((id) => checked.has(id));
    const allow = points.filter((id) => !checked.has(id));
    variancePlan = planVariance(afterDiet, { allow, avoid }, 'select_form');

    let ledger = loadLedger(user);
    for (const tag of points) ledger = recordOutcome(ledger, tag, 'accepted');
    variancePlan = { ...variancePlan, fields: { ...variancePlan.fields, ask_state: ledger } };
  }

  const fields = {
    ...addPlan.fields,
    ...removePlan.fields,
    ...dietFields,
    ...variancePlan.fields,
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
function buildWatchLine(plan) {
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
  return `From now on I'll watch for ${namesJoined(parts)}.`;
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
function buildDietLine(plan) {
  if (!plan.dietChanged || plan.dietTo === 'Skip for now') return null;
  const overlay = overlayCatFor(plan.dietTo);
  if (overlay) {
    const points = CATEGORIES[overlay]?.variancePoints || [];
    const avoided = points.filter((id) => plan.variance.avoided.includes(id) || !plan.variance.allowed.includes(id));
    const named = avoided.length ? namesJoined(avoided.map(shortName)) : null;
    return named
      ? `You're ${plan.dietTo} now, so I'll skip ${named} too.`
      : `You're ${plan.dietTo} now.`;
  }
  return `You're set as ${plan.dietTo} now.`;
}

// Returns { headline, lines } — lines is a plain array of strings, one per
// paragraph, in the fixed order §7.9 specifies. Callers join with blank
// lines for WhatsApp and with <p> tags for the saved screen.
export function buildConfirmationMessage(plan) {
  const lines = [buildWatchLine(plan), buildStoppedLine(plan), buildDietLine(plan)].filter(Boolean);
  if (!lines.length) {
    return { headline: 'Nothing to change — you’re all good 🙏🏾', lines: [] };
  }
  return { headline: 'All set 🙏🏾', lines };
}
