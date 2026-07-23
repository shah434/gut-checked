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
import { getCapabilitiesMenu, getWelcomeMessage, getStrictnessDetails, DIET_PICKLIST, DIET_REPICK_BODY } from './onboarding.js';
import { getProfileViewText, buildRemovableRulesPicker, PROFILE_EDIT_BUTTONS } from './profile-view.js';
import { buildKitchenReportText } from './kitchen-report.js';
import { logAsk } from './ask-events.js';
import { parseProfileEdit } from './edit-parser.js';
import { updateUser, deleteUser } from './database.js';
import { evaluateVerdict, explainIngredients } from './verdict-eval.js';
import { renderWhyExplanation, renderVerdict } from './verdict.js';
import { effectiveRestrictions } from './profiles.js';
import { TAGS, TIERS } from './watchlist.js';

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

// Shared by the "delete me" keyword and the classified `account` journey —
// both arm the same delete_confirm pending and send the same YES/Cancel
// buttons, so there is only one confirm mechanism for both entry points.
export async function armDeleteConfirmation(phone, env) {
  const rec = serializePending({ need: 'delete_confirm', intent: { journey: 'food', params: {} } });
  await updateUser(phone, { pending_action: rec }, env);
  await sendButtons(
    phone,
    'Are you sure you want to leave the family? This permanently removes your account and all saved data.',
    [
      { id: 'YES', title: 'Yes, delete me' },
      { id: 'cancel', title: 'Cancel' },
    ],
    env
  );
}

// P1-52b — "reset my profile" arms a confirmation button ask before
// clearing anything. Reset ≠ delete: scan_history and the account itself
// are untouched; only the profile fields that make up "what I know about
// you" go back to zero (disclosure mode), same as a brand-new user.
async function armResetConfirmation(phone, env) {
  const rec = serializePending({ need: 'reset_confirm', intent: { journey: 'food', params: {} } });
  await updateUser(phone, { pending_action: rec }, env);
  await sendButtons(
    phone,
    'Reset your whole profile? This clears your diet, tradition, and every rule you\'ve set — but keeps your scan history and account. (To delete your account entirely, say "delete me" instead.)',
    [
      { id: 'YES', title: 'Yes, reset it' },
      { id: 'cancel', title: 'Cancel' },
    ],
    env
  );
}

// P1-52b — removing an allergy-tier restriction is the one place friction
// is correct (mirrors the override rule in BUSINESS_PLAN §4.5: relaxing a
// safety warning deserves a deliberate second step, unlike every other
// edit which applies immediately). Non-allergy unflags never go through
// this — only this one extra gate, only for this one tier.
async function armRemoveConfirmation(phone, tag, env) {
  const rec = serializePending({ need: 'remove_confirm', intent: { journey: 'food', params: {} }, tag });
  await updateUser(phone, { pending_action: rec }, env);
  const label = tag.replace(/_/g, ' ');
  await sendButtons(
    phone,
    `Just checking — you want me to stop flagging ${label}? That's an allergy safety warning, so I want to be sure before I turn it off.`,
    [
      { id: 'YES', title: 'Yes, remove it' },
      { id: 'cancel', title: 'Cancel' },
    ],
    env
  );
}

// Shared by the direct unflag path and the post-confirmation remove_confirm
// YES path — one place that writes the override, confirms, and re-issues
// the in-flow verdict (P1-35), so the two entry points can't drift.
async function applyUnflag(phone, user, tag, env) {
  const label = tag.replace(/_/g, ' ');
  const now = new Date().toISOString();
  const existing = Array.isArray(user.ingredient_overrides) ? user.ingredient_overrides : [];
  const updatedOverrides = [...existing.filter((o) => o?.tag !== tag), {
    tag, action: 'allow', source: 'conversational_edit', confirmed_at: now,
  }];
  const updatedRestricted = Array.isArray(user.restricted_ingredients) ? user.restricted_ingredients : [];
  await updateUser(phone, { ingredient_overrides: updatedOverrides }, env);
  await sendMessage(phone, `Done — ${label} unflagged. ✏️`, env);

  try {
    const raw = await env.KV.get(`why:${phone}`);
    const snapshot = raw ? JSON.parse(raw) : null;
    if (snapshot?.taggedIngredients?.length) {
      const updatedProfile = effectiveRestrictions({
        ...user, ingredient_overrides: updatedOverrides, restricted_ingredients: updatedRestricted,
      });
      const evald = evaluateVerdict(snapshot.taggedIngredients, updatedProfile);
      const verdictMsg = renderVerdict({ ...evald, productName: snapshot.productName, hint: 'Reply "why" for details' });
      await sendMessage(phone, `Updated verdict for your last scan:\n\n${verdictMsg}`, env);
    }
  } catch (err) {
    console.log(`[profile_edit] reissue_verdict_error err=${err.message}`);
  }
}

// Tries every keyword command in priority order. Returns true if one handled
// the message (a reply was already sent — worker.js should return OK), false
// to fall through to the rest of dispatch (location pin, classify, etc.).
export async function handleCommand(phone, text, messageType, user, env, track, ctx) {
  // -- Pending delete confirmation ---------------------------------------
  // Stored in pending_action (Supabase-backed) so it survives KV eventual
  // consistency lag. Previously used a separate KV key which could be
  // invisible to the next request if it landed on a different edge node.
  const pendingDeleteRecord = readPending(user.pending_action);
  if (pendingDeleteRecord?.need === 'delete_confirm') {
    track('delete_confirm');
    // Any message type cancels unless it's the exact text "YES".
    // Images and location pins arriving mid-flow are treated as a cancel —
    // they should never silently leave delete_confirm active to fire later.
    await updateUser(phone, { pending_action: null }, env);
    if (messageType === 'text' && text.trim().toUpperCase() === 'YES') {
      await deleteUser(phone, env);
      await sendMessage(phone, "You've been removed from the family. Take care. 🙏🏾", env);
    } else {
      await sendMessage(phone, "Deletion cancelled — you're still family. 🙏🏾", env);
    }
    return true;
  }

  // -- Pending reset confirmation (P1-52b) --------------------------------
  const pendingResetRecord = readPending(user.pending_action);
  if (pendingResetRecord?.need === 'reset_confirm') {
    track('reset_confirm');
    await updateUser(phone, { pending_action: null }, env);
    if (messageType === 'text' && text.trim().toUpperCase() === 'YES') {
      await updateUser(phone, {
        base_diet: 'vegetarian',
        religious_overlay: null,
        overlay_strictness: null,
        confirmed_profiles: [],
        restricted_ingredients: [],
        ingredient_overrides: [],
        declined_asks: [],
        // Back to TRUE disclosure mode — a reset user re-earns the P1-39
        // diet ask and starts the P1-55 pantry-check mission fresh, same
        // as a brand-new user, rather than silently carrying over
        // "already asked"/"already invited" markers from before the reset.
        diet_ask_sent_at: null,
        pantry_check_started_at: null,
        pantry_check_count: 0,
        pantry_check_flagged_count: 0,
      }, env);
      await sendMessage(phone, "Done — your profile is back to a clean slate. Scan a label or tell me what you follow whenever you're ready. 🙏🏾", env);
    } else {
      await sendMessage(phone, "Reset cancelled — your profile is unchanged. 🙏🏾", env);
    }
    return true;
  }

  // -- Pending removal confirmation for an allergy-tier restriction (P1-52b) --
  const pendingRemoveRecord = readPending(user.pending_action);
  if (pendingRemoveRecord?.need === 'remove_confirm') {
    track('remove_confirm');
    await updateUser(phone, { pending_action: null }, env);
    if (messageType === 'text' && text.trim().toUpperCase() === 'YES') {
      await applyUnflag(phone, user, pendingRemoveRecord.tag, env);
    } else {
      const label = pendingRemoveRecord.tag.replace(/_/g, ' ');
      await sendMessage(phone, `Okay, still flagging ${label} — nothing changed. 🙏🏾`, env);
    }
    return true;
  }

  // -- Pending "remove a rule" pick (P1-52 path 2) -------------------------
  // Numbered tap resolves against pending.choices (tag ids in row order),
  // same discipline as category_pick. Allergy-tier tags route through the
  // SAME extra-confirmation gate the conversational path uses (P1-52b) —
  // relaxing a safety warning deserves a deliberate second step no matter
  // which entry point asked for it.
  const pendingRulePick = readPending(user.pending_action);
  if (pendingRulePick?.need === 'rule_remove_pick') {
    const norm = text.trim().toLowerCase();
    const idx = /^[1-9]$/.test(norm) ? Number(norm) - 1 : -1;
    const tag = idx >= 0 ? pendingRulePick.choices[idx] : null;
    if (tag) {
      track('rule_remove_pick');
      await updateUser(phone, { pending_action: null }, env);
      if (TAGS[tag]?.tier === TIERS.ALLERGY) {
        await armRemoveConfirmation(phone, tag, env);
      } else {
        await applyUnflag(phone, user, tag, env);
      }
      return true;
    }
    // Unrecognized reply falls through to normal routing — the picker never
    // blocks the conversation (same rule as every other ask in this codebase).
  }

  // -- Pending kitchen-report offer (P1-56) --------------------------------
  const pendingKitchenRecord = readPending(user.pending_action);
  if (pendingKitchenRecord?.need === 'kitchen_report_offer') {
    track('kitchen_report_offer');
    await updateUser(phone, { pending_action: null }, env);
    if (messageType === 'text' && text.trim() === 'kitchen_yes') {
      await sendMessage(phone, await buildKitchenReportText(phone, env), env);
      logAsk(env, ctx, phone, 'kitchen_report_offer', 'accepted');
    } else {
      await sendMessage(phone, `No worries — just say "kitchen report" whenever you want to see it. 🙏🏾`, env);
      logAsk(env, ctx, phone, 'kitchen_report_offer', 'declined');
    }
    return true;
  }

  // -- "kitchen report" keyword — reachable anytime after the first offer -
  const RE_KITCHEN_REPORT = /^(?:my )?kitchen report[?.!]*$/i;
  if (messageType === 'text' && RE_KITCHEN_REPORT.test(text.trim())) {
    track('kitchen_report_command');
    await sendMessage(phone, await buildKitchenReportText(phone, env), env);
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
      const details = getStrictnessDetails(user.community);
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
  const RE_PROFILE_VIEW = /^(?:my profile|my restrictions|my diet|show my (?:profile|restrictions|settings)|what do you know about me)[?.!]*$/i;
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
    const picker = buildRemovableRulesPicker(user);
    if (!picker.tags.length) {
      await sendMessage(phone, `You don't have any rules I can turn off right now 🙏🏾`, env);
      return true;
    }
    const rec = serializePending({
      need: 'rule_remove_pick', intent: { journey: 'food', params: {} }, choices: picker.tags,
    });
    if (rec) {
      await updateUser(phone, { pending_action: rec }, env);
      await sendList(phone, picker.body, picker.buttonLabel, picker.rows, env,
        `${picker.body}\n\n${picker.rows.map((r) => `${r.id} — ${r.title}`).join('\n')}`);
    }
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

  // -- Conversational profile edits (P1-35/P1-52, docs/PRD.md F3/F5) ------
  // "remove gelatin", "stop flagging MSG", "I eat potatoes now", "flag
  // peanut for me" — works at any time, any phrasing, via a dedicated Haiku
  // parser (parseProfileEdit), not a regex (phrasing varies too much for
  // pattern matching to be reliable). This regex is only a cheap PRE-filter
  // to decide whether an extra Claude call is worth making — it can false-
  // positive (wasting one Haiku call that comes back "unclear", then falls
  // through to normal routing) but must never false-negative on the
  // examples above. A real food question ("can I eat gelatin?") may match
  // this gate too — the parser itself is what tells edit intent from a
  // genuine question, and returns "unclear" for the latter, so it falls
  // through safely either way.
  const RE_EDIT_SIGNAL = /\b(?:remove|unflag|stop flagging|don'?t flag|no longer flag)\b|\bflag\b[^.?!]*\bfor me\b|\balso flag\b|\badd\b[^.?!]*\b(?:restrictions?|profile|diet)\b|\bi (?:eat|can eat|do eat)\b|\bi don'?t eat\b|\b(?:is|are) (?:fine|ok|okay) (?:for|with) me\b|\bi(?:'m| am) (?:ok|okay|fine) with\b/i;
  if (messageType === 'text' && RE_EDIT_SIGNAL.test(text)) {
    const parsed = await parseProfileEdit(text, env, user);
    if (parsed?.action === 'refused') {
      const label = parsed.tag.replace(/_/g, ' ');
      track('profile_edit_refused');
      await sendMessage(phone, `I'll keep flagging ${label} — that's a core rule for your profile, not something I can turn off by chat 🙏🏾`, env);
      return true;
    }
    if (parsed && parsed.action !== 'unclear') {
      const { action, tag } = parsed;
      const label = tag.replace(/_/g, ' ');
      const now = new Date().toISOString();
      let updatedOverrides;
      let updatedRestricted = Array.isArray(user.restricted_ingredients) ? user.restricted_ingredients : [];
      if (action === 'unflag') {
        // P1-52b: removing an allergy-tier restriction gets one extra
        // explicit confirmation before it takes effect — the one place
        // friction is correct (relaxing a safety warning). Every other
        // unflag (Jain variance points, non-allergy personal restrictions)
        // still applies immediately, same as before.
        if (TAGS[tag]?.tier === TIERS.ALLERGY) {
          await armRemoveConfirmation(phone, tag, env);
          track('profile_edit_conversational');
          return true;
        }
        // Same mechanism as every other override path (variance-ask,
        // self-serve picker) — an 'allow' override beats ANY restriction on
        // that tag regardless of source (verdict-eval.js checks it first),
        // so this doesn't need to know whether the tag was template-driven
        // or a personal restricted_ingredients entry. canUnflag (edit-parser.js)
        // already confirmed this tag is a variance point or a personal
        // restriction, so it's always safe to override once we get here.
        const existing = Array.isArray(user.ingredient_overrides) ? user.ingredient_overrides : [];
        updatedOverrides = [...existing.filter((o) => o?.tag !== tag), {
          tag, action: 'allow', source: 'conversational_edit', confirmed_at: now,
        }];
        await updateUser(phone, { ingredient_overrides: updatedOverrides }, env);
        await sendMessage(phone, `Done — ${label} unflagged. ✏️`, env);
      } else {
        // 'flag': clear any earlier 'allow' override for this tag (re-
        // flagging something previously allowed) AND ensure a personal
        // restriction exists (flagging something new the template doesn't
        // already cover) — one write handles both cases without needing to
        // know which one applies.
        const existingOverrides = Array.isArray(user.ingredient_overrides) ? user.ingredient_overrides : [];
        updatedOverrides = existingOverrides.filter((o) => o?.tag !== tag);
        updatedRestricted = [...updatedRestricted.filter((r) => r?.tag !== tag), {
          tag, source: 'conversational_edit', confirmed_at: now,
        }];
        await updateUser(phone, {
          ingredient_overrides: updatedOverrides,
          restricted_ingredients: updatedRestricted,
        }, env);
        await sendMessage(phone, `Done — I'll flag ${label} for you now. ✏️`, env);
      }
      track('profile_edit_conversational');

      // In-flow correction (P1-35): if this edit was made right after a
      // scan, re-issue that scan's verdict against the JUST-updated
      // profile, so "but I eat eggs" doesn't just confirm the edit silently
      // while the verdict the user is actually looking at stays stale and
      // wrong. Best-effort — a missing/expired snapshot (or Jain's legacy
      // path, which never writes one) just means no follow-up, never an error.
      try {
        const raw = await env.KV.get(`why:${phone}`);
        const snapshot = raw ? JSON.parse(raw) : null;
        if (snapshot?.taggedIngredients?.length) {
          const updatedProfile = effectiveRestrictions({
            ...user, ingredient_overrides: updatedOverrides, restricted_ingredients: updatedRestricted,
          });
          const evald = evaluateVerdict(snapshot.taggedIngredients, updatedProfile);
          const verdictMsg = renderVerdict({ ...evald, productName: snapshot.productName, hint: 'Reply "why" for details' });
          await sendMessage(phone, `Updated verdict for your last scan:\n\n${verdictMsg}`, env);
        }
      } catch (err) {
        console.log(`[profile_edit] reissue_verdict_error err=${err.message}`);
      }

      return true;
    }
    // null (API failure) or 'unclear' → fall through to normal routing,
    // nothing was sent, nothing was written.
  }

  // -- "why" keyword — explain the last new-engine verdict (P1-25) --------
  // Reads the snapshot rebuild-food.js wrote at scan time (profile AS IT WAS
  // then, so "why" explains the verdict shown, not a fresh one against a
  // since-changed profile). 24h TTL matches the acceptance window; a missing/
  // expired snapshot (incl. Jain users, who don't get one — legacy path)
  // degrades to a graceful message, never an error.
  if (messageType === 'text' && text.trim().toLowerCase() === 'why') {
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
