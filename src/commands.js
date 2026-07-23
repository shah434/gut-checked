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
import { getCapabilitiesMenu, getWelcomeMessage, getStrictnessDetails } from './onboarding.js';
import { getProfileViewText } from './profile-view.js';
import { parseProfileEdit } from './edit-parser.js';
import { updateUser, deleteUser } from './database.js';
import { evaluateVerdict, explainIngredients } from './verdict-eval.js';
import { renderWhyExplanation, renderVerdict } from './verdict.js';
import { effectiveRestrictions } from './profiles.js';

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

// Tries every keyword command in priority order. Returns true if one handled
// the message (a reply was already sent — worker.js should return OK), false
// to fall through to the rest of dispatch (location pin, classify, etc.).
export async function handleCommand(phone, text, messageType, user, env, track) {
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
