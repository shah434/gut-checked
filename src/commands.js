// ============================================
// commands.js — keyword early-exit commands (delete flow, reminders
// keywords, help/greeting, details)
// ============================================
// Pulled out of worker.js (P1-01, docs/PRD.md F0) so worker.js can go back
// to dispatch-only. Pure move — no behavior change. Each handler here either
// sends a reply and returns true (worker.js should stop and return OK), or
// returns false (fall through to the rest of dispatch).
// ============================================

import { readPending, serializePending } from './pending.js';
import { sendMessage, sendButtons, sendList } from './whatsapp.js';
import { clearReminders, activeReminders, cancelSummary, listRemindersText } from './reminders.js';
import { getCapabilitiesMenu, getWelcomeMessage, getStrictnessDetails, DIET_PICKLIST, DIET_REPICK_BODY, DIET_PICK_MAP } from './onboarding.js';
import { getProfileViewText, buildRemovableRulesPicker, PROFILE_EDIT_BUTTONS } from './profile-view.js';
import { buildKitchenReportText } from './kitchen-report.js';
import { buildRecentScansText } from './scan-list.js';
import { parseProfileEdit, shouldTryProfileEdit, isActionableEdit } from './edit-parser.js';
import { hasSelfDeclaredDiet, parseDietAndAllergiesLocally } from './diet-allergy-parser.js';
import { updateUser } from './database.js';
import { explainIngredients, evaluateVerdict } from './verdict-eval.js';
import { renderWhyExplanation } from './verdict.js';
import { overlayCategoryFor } from './profiles.js';
import { planAddRules, ruleLabel } from './profile-edit.js';
import {
  armDeleteConfirmation, armResetConfirmation, applyUnflag,
  resolveDietPickFreeText, armDietSwitchConfirmation, presentAllergyRemovePicker,
  presentRemovableRulesPicker,
} from './pending-registry.js';

// The vin family/goodbye/stay images used to accompany this flow lived in a
// now-gone repo — raw.githubusercontent.com can't serve a private repo's
// files either, so a same-repo link doesn't work without a public host.
// Text-only until a real public image host is set up (flagged as a
// follow-up) — the images were silently failing to deliver in prod (the
// send call succeeds on our side; WhatsApp's own fetch of the dead URL
// fails invisibly), so no user could complete account deletion.

export function isBareGreeting(text) {
  const t = (text || '').trim();
  if (/^(hi|hello|hey|hola|namaste|jai jinendra)\b\s*[!.?]?$/i.test(t)) return true;
  // Greeting + bot name ("Hi Samta!", "Hello Samta")
  if (/^(hi|hello|hey|hola|namaste)\s+samta\b[!.?]*$/i.test(t)) return true;
  // Capability questions ("what can you help with?", "what ELSE can you do?",
  // "what more can you help with?", "Hi Samta, what can you do?")
  if (/\bwhat (?:else |more )?can you (?:help|do)\b|\bwhat (?:else )?do you do\b|\bhow (?:else )?can you help\b|\bwhat are you( able to)? (?:do|help)\b/i.test(t)) return true;
  return false;
}

// A bare help / menu ask → show the capabilities picker. Anchored (^…$) so a
// real question that merely CONTAINS "help" ("can you help me check onion?")
// is NOT swallowed — it falls through and gets answered normally.
export function isHelpRequest(text) {
  const t = (text || '').trim().toLowerCase().replace(/[!.?]+$/, '').trim();
  return /^(help|help me|pls help|please help|i need help|need help|can you help( me)?|menu|options|show( me)?( the)? (menu|options))$/.test(t);
}

// -- Spontaneous diet-switch detection (2026-07-25) --------------------------
// Does this user already have a real DIET identity confirmed — not just an
// allergy? Mirrors the exact two ways a diet gets written (pending-
// registry.js's resolveDietPick/resolveDietPickFreeText): religious_overlay
// set, or base_diet itself present in confirmed_profiles. A user with ONLY
// an allergy confirmed (base_diet still at its DB default) has NOT
// confirmed a diet — hasProfile alone can't tell these apart, since both
// set it true.
function hasDietConfirmed(user) {
  if (!user) return false;
  if (user.religious_overlay) return true;
  const confirmed = Array.isArray(user.confirmed_profiles) ? user.confirmed_profiles : [];
  return confirmed.includes(user.base_diet);
}

// Does the newly-parsed diet actually differ from what's currently set?
function isDifferentDiet(user, diet) {
  return (diet.religious_overlay || null) !== (user.religious_overlay || null) || diet.base_diet !== user.base_diet;
}

// Display label for whatever diet is CURRENTLY confirmed — reverse-looks-up
// DIET_PICK_MAP so the confirmation prompt names it the same way the picker
// itself does ("Vegan", "Jain", ...).
function currentDietLabel(user) {
  const entries = Object.values(DIET_PICK_MAP);
  if (user.religious_overlay) {
    return entries.find((p) => p.religious_overlay === user.religious_overlay)?.label || null;
  }
  return entries.find((p) => p.base_diet === user.base_diet && !p.religious_overlay)?.label || null;
}

// Pending-reply resolution for delete_confirm/reset_confirm/remove_confirm/
// rule_remove_pick/kitchen_report_offer now lives in pending-registry.js
// (architecture review — was hand-written inline here, duplicating the same
// need-checking pattern worker.js used for its own set of needs, with no
// single place documenting "what happens when this pending gets a reply").
// worker.js calls resolvePending() before handleCommand; by the time this
// function runs, none of those 5 needs can still be pending_action.
//
// Tries every keyword command in priority order. Returns true if one handled
// the message (a reply was already sent — worker.js should return OK), false
// to fall through to the rest of dispatch (location pin, classify, etc.).
export async function handleCommand(phone, text, messageType, user, env, track, ctx) {
  // -- "kitchen report" keyword — reachable anytime after the first offer -
  const RE_KITCHEN_REPORT = /^(?:my )?kitchen report[?.!]*$/i;
  if (messageType === 'text' && RE_KITCHEN_REPORT.test(text.trim())) {
    track('kitchen_report_command');
    await sendMessage(phone, await buildKitchenReportText(phone, env), env);
    return true;
  }

  // -- "my scans" keyword (item 4, UX review #6) — a mid-session view,
  // reachable any time, not tied to a mission or a milestone the way
  // Pantry Check/Kitchen Report are. Same anchored-phrase discipline as
  // RE_PROFILE_VIEW below so it can't swallow an unrelated sentence.
  const RE_RECENT_SCANS = /^(?:my scans|recent scans|scan history|what have i (?:scanned|checked)|show my scans)[?.!]*$/i;
  if (messageType === 'text' && RE_RECENT_SCANS.test(text.trim())) {
    track('recent_scans_command');
    await sendMessage(phone, await buildRecentScansText(phone, env), env);
    return true;
  }

  // -- bare "delete" — disambiguate reminders vs account deletion ----------
  if (messageType === 'text' && text.trim().toLowerCase() === 'delete') {
    track('delete_disambig');
    await sendMessage(phone, `Did you mean to cancel your reminders, or delete your account?\n\n• Reply *cancel* to remove your reminders\n• Reply *delete me* to delete your account 🙏🏾`, env);
    return true;
  }

  // -- "delete me" keyword -----------------------------------------------
  if (messageType === 'text' && text.trim().toLowerCase() === 'delete me') {
    track('delete_request');
    await armDeleteConfirmation(phone, env);
    return true;
  }

  // -- help / menu request → capabilities picker -------------------------
  if (messageType === 'text' && isHelpRequest(text)) {
    track('help');
    const menu = getCapabilitiesMenu();
    await sendList(phone, menu.body, menu.buttonLabel, menu.rows, env, getWelcomeMessage());
    return true;
  }

  // -- "cancel" keyword — clear all scheduled reminders ------------------
  // Catches "cancel", "cancel reminders", "cancel my reminders".
  // Reads fresh from Supabase so it reliably sees a just-set reminder.
  const cancelNorm = text.trim().toLowerCase();
  if (messageType === 'text' && (cancelNorm === 'cancel' || /^cancel (my |all |all my )?reminders?$/.test(cancelNorm))) {
    track('reminder_cancel');
    const active = await activeReminders(phone, env);
    await clearReminders(phone, user, env);
    // Also clear any pending reminder_confirm so a stray "yes" can't
    // re-add the just-cancelled reminder on the next message.
    const pendingForCancel = readPending(user.pending_action);
    if (pendingForCancel?.need === 'reminder_confirm') {
      await updateUser(phone, { pending_action: null }, env);
      user.pending_action = null;
    }
    await sendMessage(phone, active.length
      ? `✅ Done — I've cancelled your ${cancelSummary(active)}.`
      : `You don't have any reminders set right now 🙏🏾`, env);
    return true;
  }

  // -- "my reminders" keyword — list all active reminders ----------------
  if (messageType === 'text' && /^(my reminders?|reminders?|(list|show|check)( all| my| me| all my)? reminders?|(give|tell|show) me( (about|all|my|all my))? reminders?|what( are)? (all )?my reminders?|what reminders? (do i|have i|i) (have|got|set)?|(when is( my)?|do i have (any|a)?) (next )?reminders?|next reminder)\??$/i.test(text.trim())) {
    track('reminder_list');
    const active = await activeReminders(phone, env);
    await sendMessage(phone, listRemindersText(active), env);
    // One-tap cancel when there's something to cancel. id 'cancel' is the
    // exact token the cancel handler above accepts, so tap === typed.
    if (active.length) {
      await sendButtons(phone, 'Tap to remove your reminders:', [
        { id: 'cancel', title: 'Cancel reminders' },
      ], env);
    }
    return true;
  }

  // -- "details" keyword — strictness level explainer --------------------
  // Fires when strictness question is pending (show the breakdown; the
  // pending stays 'strictness' untouched so the buttons already on screen
  // are still tappable — no need to re-send the menu), OR when the user
  // says "details" with no other pending context (treat as "what does my
  // strictness level mean?").
  if (messageType === 'text' && text.trim().toLowerCase() === 'details') {
    const detailsPending = readPending(user.pending_action);
    if (detailsPending?.need === 'strictness' || !detailsPending) {
      const details = getStrictnessDetails(overlayCategoryFor(user));
      // null for anyone without a strictness concept at all (general/vegan/
      // etc — never had one; nong/halal — never had one either) — fall
      // through to normal routing instead of a confusing non-answer.
      if (details) {
        track('details');
        await sendMessage(phone, details, env);
        return true;
      }
    }
  }

  // -- "my profile" keyword — profile view (P1-51, docs/PRD.md F5) --------
  // Anchored to the WHOLE message (bare phrase only), not a substring match
  // — "does this fit my diet" is a food question, not a profile-view
  // request, and must reach the food journey normally. Bare-phrase anchoring
  // is the same discipline RE_BARE_LEVEL uses in classify.js.
  // Live bug (2026-07-26): a bare "profile" (no "my"/"show me"/etc. prefix)
  // matched nothing here, fell through to classify.js's food journey, and
  // Claude's general fallback answered with an invented, wrong-shaped
  // summary ("Community: General" isn't a real field). "profile" alone is
  // unambiguous — unlike "diet"/"settings"/"restrictions"/"allergies" bare
  // (still prefix-gated below, since a bare "diet" or "allergies" could be a
  // food comment) — so its leading phrase is optional, not just "profile".
  const RE_PROFILE_VIEW = /^(?:(?:what(?:'s| is| are) my |my |show me my |show my |view my |see my |check my )?profile|(?:what(?:'s| is| are) my |my |show me my |show my |view my |see my |check my )(?:restrictions|diet|settings|allergies)|what do you know about me)[?.!]*$/i;
  if (messageType === 'text' && RE_PROFILE_VIEW.test(text.trim())) {
    track('profile_view');
    await sendMessage(phone, getProfileViewText(user), env);
    // Quick-edit buttons (P1-52 path 2) — the view is the edit surface's
    // front door, so it must offer a TAP path, not just "type an edit".
    // "Remove a rule" is only offered when there's actually something
    // removable; a button that opens an empty list is worse than no button.
    const buttons = buildRemovableRulesPicker(user).tags.length
      ? PROFILE_EDIT_BUTTONS
      : PROFILE_EDIT_BUTTONS.filter((b) => b.id !== 'profile_remove_rule');
    await sendButtons(phone, 'Want to change something?', buttons, env);
    return true;
  }

  // -- Quick-edit button: "Remove a rule" ---------------------------------
  // Opens the user's own removable rules as a tap-list. Recomputed fresh
  // here (not cached from the profile view) so a rule changed in between
  // can't leave a stale row on screen.
  if (messageType === 'text' && text.trim() === 'profile_remove_rule') {
    track('profile_remove_rule');
    await presentRemovableRulesPicker(phone, user, env);
    return true;
  }

  // -- Quick-edit button: "Change my diet" ---------------------------------
  // Re-fires the diet picklist with returning-user copy (DIET_REPICK_BODY);
  // the reply resolves through worker.js's existing diet_pick handler, so
  // there's exactly one place that writes a diet pick.
  if (messageType === 'text' && text.trim() === 'profile_change_diet') {
    track('profile_change_diet');
    const rec = serializePending({ need: 'diet_pick', intent: { journey: 'food', params: {} } });
    if (rec) {
      await updateUser(phone, { pending_action: rec }, env);
      await sendList(phone, DIET_REPICK_BODY, DIET_PICKLIST.buttonLabel, DIET_PICKLIST.rows, env, DIET_PICKLIST.fallbackText);
    }
    return true;
  }

  // -- "reset my profile" keyword — P1-52b --------------------------------
  // Bare-phrase anchored (same discipline as RE_PROFILE_VIEW) so it can't
  // swallow an unrelated sentence that happens to contain "reset". Arms a
  // confirmation ask rather than acting immediately — this clears every
  // profile field, so it gets the same one-extra-step treatment as delete.
  const RE_PROFILE_RESET = /^reset (?:my )?(?:profile|diet|restrictions|settings)[?.!]*$/i;
  if (messageType === 'text' && RE_PROFILE_RESET.test(text.trim())) {
    track('reset_profile_request');
    await armResetConfirmation(phone, env);
    return true;
  }

  // -- Bare "change my allergies"/"change my rule" keyword (list to remove) -
  // Live bug: unlike "change my diet" (which reopens a real picklist),
  // "change my allergies" names no specific allergen, so RE_EDIT_SIGNAL's
  // Haiku parser below (parseProfileEdit) comes back "unclear", falls
  // through to the food journey, and Claude's PROFILE UPDATES fallback line
  // fires instead — a canned, unhelpful reply. Mirrors "Remove a rule"
  // (buildRemovableRulesPicker/rule_remove_pick) but scoped to allergy-tier
  // tags only, so the list shows exactly what the user asked about — their
  // CURRENT allergy/ingredient rules. "change my rule(s)" is the same ask in
  // different words — same picker, same machinery, just an alias. Picking
  // one applies immediately (no extra confirmation step). "add" is handled
  // separately below — that's a request for a NEW allergen, not a list of
  // existing ones.
  const RE_ALLERGY_REMOVE_BARE = /^(?:change|update|edit|set|remove|delete)\s+(?:my\s+|an?\s+)?(?:allerg(?:y|ies)|rules?)[?.!]*$/i;
  if (messageType === 'text' && RE_ALLERGY_REMOVE_BARE.test(text.trim())) {
    track('allergy_edit_bare');
    await presentAllergyRemovePicker(phone, user, env);
    return true;
  }

  // -- Bare "add my allergies" keyword (asks for the new allergen) --------
  const RE_ALLERGY_ADD_BARE = /^add\s+(?:my\s+|an?\s+)?allerg(?:y|ies)[?.!]*$/i;
  if (messageType === 'text' && RE_ALLERGY_ADD_BARE.test(text.trim())) {
    track('allergy_edit_bare');
    await sendMessage(phone, `Tell me what you're allergic to — e.g. "I'm allergic to peanut" or "flag shellfish for me" and I'll add it right away 🙏🏾`, env);
    return true;
  }

  // -- Conversational profile edits (P1-35/P1-52, docs/PRD.md F3/F5) ------
  // "remove gelatin", "stop flagging MSG", "I eat potatoes now", "flag peanut
  // for me", "we avoid gelatin" — a dedicated Haiku parser (parseProfileEdit),
  // not a regex, because phrasing varies too much for patterns to be reliable.
  // shouldTryProfileEdit (edit-parser.js) is only a cheap gate on whether the
  // call is worth making; it can false-positive harmlessly (one call back as
  // "not an edit", then normal routing) but must never false-negative, since
  // that is a silent no-op on a safety-critical message.
  //
  // A pending diet_pick must get first crack at "vegetarian, allergic to
  // peanuts and sesame" — that's the only parser that applies a diet AND
  // several allergies from one message. handleCommand runs BEFORE
  // pending-registry.js's PROFILE_ASK_NEEDS resolution (worker.js), so without
  // this guard the edit parser would claim the message and the diet would
  // never be set (live bug, 2026-07-24).
  const hasPendingDietPick = readPending(user.pending_action)?.need === 'diet_pick';

  // -- Spontaneous diet statement ("im vegetarian", no diet_pick pending) --
  // Before this fix, "I'm vegetarian"/"I'm vegan"/etc. only ever did anything
  // as a REPLY to an active diet_pick ask — said any other time it silently
  // did nothing. Worse (2026-07-25), if some OTHER pending was active the
  // statement got reinterpreted against that unrelated question. Runs BEFORE
  // resolvePending sees the message, so it takes priority over whatever's
  // pending and clears it — the user has moved on. hasSelfDeclaredDiet
  // requires "I'm"/"I am" immediately before a diet word, so a food QUESTION
  // ("is this vegetarian?") never misfires here.
  if (messageType === 'text' && !hasPendingDietPick && hasSelfDeclaredDiet(text)) {
    // Diet SWITCH, not a first-time pick (2026-07-25): a user who already has
    // a diet confirmed and casually declares a DIFFERENT one is asked to
    // confirm rather than having the old one silently overwritten.
    const preview = parseDietAndAllergiesLocally(text.trim());
    if (preview.diet && hasDietConfirmed(user) && isDifferentDiet(user, preview.diet)) {
      const fromLabel = currentDietLabel(user) || 'something else';
      await armDietSwitchConfirmation(phone, fromLabel, preview.diet.label, text.trim(), env);
      track('diet_switch_confirm_asked');
      return true;
    }
    const handled = await resolveDietPickFreeText({ phone, trimmed: text.trim(), user, env, waitCtx: ctx });
    if (handled) {
      track('diet_declaration_spontaneous');
      // One message can carry BOTH a diet statement and an edit the diet
      // parser cannot see — it only recognizes "allergic to X" clauses, never
      // an unflag. Returning unconditionally here dropped the second half
      // outright: "I'm vegan now, remove peanut" set the diet and silently
      // discarded the removal (live, 2026-07-27). Fall through to the edit
      // parser ONLY when the diet parser found no restriction clause of its
      // own, so "vegetarian, allergic to peanuts" — which it handles in full
      // — still can't produce a duplicate second reply.
      const dietParserTookRestrictions = preview.resolvedAllergyTags.length > 0
        || preview.resolvedCategories.length > 0
        || preview.unresolvedAllergyTerms.length > 0;
      if (dietParserTookRestrictions || !shouldTryProfileEdit(text)) return true;
    }
  }

  if (messageType === 'text' && !hasPendingDietPick && shouldTryProfileEdit(text)) {
    const edit = await parseProfileEdit(text, env, user);
    // null (API failure) or nothing actionable → fall through to normal
    // routing; nothing was sent and nothing was written.
    if (isActionableEdit(edit)) {
      const parts = [];

      // Removals first — applyUnflag sends its own confirmation, including an
      // honest line for any rule that survived the edit.
      if (edit.unflag.length) await applyUnflag(phone, user, edit.unflag, env);

      let flagged = [];
      let alreadyFlagged = [];
      if (edit.flag.length) {
        const plan = planAddRules(user, edit.flag, 'conversational_edit');
        flagged = plan.added.map(ruleLabel);
        alreadyFlagged = plan.alreadyActive.map(ruleLabel);
        if (plan.added.length) {
          await updateUser(phone, plan.fields, env);
          // Keep the in-memory user in step — anything later in this same
          // request (a re-issued verdict, the profile view) reads `user`.
          Object.assign(user, plan.fields);
          parts.push(`Done — I'll flag ${flagged.join(', ')} for you now. ✏️`);
        }
        if (alreadyFlagged.length) {
          parts.push(plan.added.length
            ? `(Already flagging ${alreadyFlagged.join(', ')}.)`
            : `Already flagging ${alreadyFlagged.join(', ')} for you — nothing to change 🙏🏾`);
        }
      }

      if (edit.refused.length) {
        parts.push(`I'll keep flagging ${edit.refused.map(ruleLabel).join(', ')} — that's a core rule for your profile, not something I can turn off by chat 🙏🏾`);
      }

      // An edit naming a food we have no rule for must SAY SO. Staying silent
      // meant the user believed they'd told us about an allergy we had in
      // fact discarded (profiling audit, 2026-07-24).
      if (edit.unresolved.length) {
        const named = edit.unresolved.map((t) => `"${t}"`).join(', ');
        parts.push(`I can't track ${named} yet — so I don't want to promise I'll catch it 🙏🏾\n\nRight now I can flag peanuts, tree nuts, sesame, soy, shellfish, fish, gluten, dairy and egg. Tell me any of those and I'll watch for them on every scan.`);
      }

      if (parts.length) await sendMessage(phone, parts.join('\n\n'), env);

      // One event per outcome, most significant first.
      if (flagged.length || edit.unflag.length) track('profile_edit_conversational');
      else if (edit.refused.length) track('profile_edit_refused');
      else if (edit.unresolved.length) track('profile_edit_untrackable');
      else track('profile_edit_noop');
      return true;
    }
  }

  // -- "why" keyword — explain the last new-engine verdict (P1-25) --------
  // Reads the snapshot rebuild-food.js wrote at scan time (profile AS IT WAS
  // then, so "why" explains the verdict shown, not a fresh one against a
  // since-changed profile). 24h TTL matches the acceptance window; a missing/
  // expired snapshot (incl. Jain users, who don't get one — legacy path)
  // degrades to a graceful message, never an error.
  // "details" is the same trigger, added 2026-07-25 — the verdict body's
  // "🚫 contains ingredients like:" bullet list points at this exact word
  // (a "Type 'details' to see the rest." bullet, shown once a 3rd violation
  // exists), so it has to resolve here too.
  if (messageType === 'text' && ['why', 'details'].includes(text.trim().toLowerCase())) {
    track('why');
    let snapshot;
    try {
      const raw = await env.KV.get(`why:${phone}`);
      snapshot = raw ? JSON.parse(raw) : null;
    } catch {
      snapshot = null;
    }
    if (!snapshot) {
      await sendMessage(phone, `Nothing recent to explain — scan a label and ask "why" right after 🙏🏾`, env);
      return true;
    }
    const evald = evaluateVerdict(snapshot.taggedIngredients, snapshot.profile);
    const explained = explainIngredients(snapshot.taggedIngredients, snapshot.profile);
    const msg = renderWhyExplanation({
      evald, explained, productName: snapshot.productName, profileLabel: snapshot.profile?.profileLabel,
    });
    await sendMessage(phone, msg, env);
    return true;
  }

  // -- Bare greeting → show welcome --------------------------------------
  if (messageType === 'text' && isBareGreeting(text)) {
    track('greeting');
    const menu = getCapabilitiesMenu();
    await sendList(phone, menu.body, menu.buttonLabel, menu.rows, env, getWelcomeMessage());
    return true;
  }

  return false;
}
