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
import { sendMessage, sendButtons, sendList, sendCtaUrl } from './whatsapp.js';
import { buildSelectModel } from './select-form.js';
import { createSession } from './select-session.js';
import { clearReminders, activeReminders, cancelSummary, listRemindersText } from './reminders.js';
import { getCapabilitiesMenu, getWelcomeMessage, DIET_PICKLIST, DIET_REPICK_BODY, DIET_PICK_MAP, dietRowsFor, dietFallbackSuffix } from './onboarding.js';
import { getProfileViewText, buildRemovableRulesPicker, PROFILE_EDIT_BUTTONS } from './profile-view.js';
import { buildRecentScansText } from './scan-list.js';
import { shouldTryProfileEdit } from './edit-parser.js';
import { hasSelfDeclaredDiet, parseDietAndAllergiesLocally, DIET_WORDS } from './diet-allergy-parser.js';
import { logEvent } from './events.js';
import { updateUser } from './database.js';
import { explainIngredients, evaluateVerdict } from './verdict-eval.js';
import { renderExplainMorePanel } from './verdict.js';
import { computePanelFacts } from './panel-facts.js';
import { readWhySnapshot, readLatestWhySnapshot } from './why-snapshot.js';
import { RULE_UNDO_PREFIX } from './rule-undo.js';
import { overlayCategoryFor } from './profiles.js';
import {
  armDeleteConfirmation, armResetConfirmation, applyConversationalEdit,
  applyDietStatement, armDietSwitchConfirmation,
  presentRemovableRulesPicker, applyRuleUndo,
  armClearAllergiesConfirmation,
} from './pending-registry.js';

// A tapped "Undo" button sends its own id back as text, `rule_undo:<undoId>`
// (worker.js's extractInteractiveText — the id-IS-the-text convention). Only
// an id-carrying tap resolves here: every undo button is scoped to a specific
// removal, so the old literal 'rule_undo' id (which could only ever undo the
// MOST RECENT removal) is gone.
const RULE_UNDO_TAP_RE = new RegExp(`^${RULE_UNDO_PREFIX}:(.+)$`, 'i');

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

// -- Unresolved diet self-declarations: make the miss visible + say so (2026-08-19) --
// A first-person "I'm X" whose X is NOT a known diet word silently does
// nothing — the message falls through to the food journey and the intent is
// lost. Most "I'm X" isn't a diet at all, so this returns the declared term
// only when a word in it LOOKS diet-ish (-arian/-ism/-ivore/-free/-less, a
// meat-family term, or a negated known diet word); handleCommand logs it +
// counts it under journey='diet_unresolved_declared' (visible in
// weekly_journey_mix) so real vocabulary gaps self-report from traffic, and
// replies with a graceful "we don't support that diet" instead of silence.
// Exported + covered by tests/diet-miss-visibility.test.js.
//
// Rules that keep false positives out:
//   - the dietish WORD must be ≥5 chars ("I'm free" = time, not a diet), OR
//   - it's the compound qualifier "free"/"less" with a noun before it
//     ("dairy free", "sugar less") — "free" alone at position 0 doesn't
//     count, and a negator ("not free") isn't a noun.
//   - meat terms ("meat", "fish", "chicken"...) only count as "X eater/lover/
//     person" ("im a meat eater", "im a fish lover") or under the "i eat X"
//     prefix — a bare "im a fish" is the zodiac, not a diet.
//   - "not <known diet word>" ("im not veg", "im not vegetarian") is a
//     meat-family declaration — the negation is the whole point, and it must
//     never be read as the positive word.
const SELF_DECLARE_RE = /i\s*('?m|am|eat)\s+(?:a |an )?([a-z][a-z -]{0,23})/i;
const DIETISH_SUFFIX_RE = /(?:arian|ism|ivore|free|less)$/i;
const MEAT_TERMS = new Set(['meat', 'beef', 'chicken', 'pork', 'fish', 'seafood', 'lamb', 'mutton']);
const MEAT_QUALIFIERS = new Set(['eater', 'lover', 'person']);
const NOT_NOUNS = new Set(['not', 'no', 'a', 'an', 'the']);

export function unrecognizedDietDeclaration(text) {
  const match = (String(text || '').trim().match(SELF_DECLARE_RE) || []);
  const prefix = (match[1] || '').toLowerCase();
  const phrase = match[2];
  if (!phrase || hasSelfDeclaredDiet(text)) return null;
  const words = phrase.split(' ');
  for (let i = 0; i < words.length; i++) {
    const w = words[i].replace(/[^a-z]/gi, '');
    const prev = i > 0 ? words[i - 1].replace(/[^a-z]/gi, '') : '';
    const next = words[i + 1] ? words[i + 1].replace(/[^a-z]/gi, '') : '';
    const negatedDiet = w === 'not' && DIET_WORDS.includes(next);
    const dietish =
      (w.length >= 5 && DIETISH_SUFFIX_RE.test(w)) ||
      (prefix === 'eat' && MEAT_TERMS.has(w)) ||
      (MEAT_TERMS.has(w) && MEAT_QUALIFIERS.has(next)) ||
      negatedDiet;
    const compound = (w === 'free' || w === 'less') && i > 0 && !NOT_NOUNS.has(prev);
    if (dietish || compound) return words.slice(0, i + (negatedDiet ? 2 : 1)).join(' ').trim();
  }
  return null;
}

// Pending-reply resolution for delete_confirm/reset_confirm/remove_confirm/
// rule_remove_pick now lives in pending-registry.js
// (architecture review — was hand-written inline here, duplicating the same
// need-checking pattern worker.js used for its own set of needs, with no
// single place documenting "what happens when this pending gets a reply").
// worker.js calls resolvePending() before handleCommand; by the time this
// function runs, none of those 5 needs can still be pending_action.
//
// Tries every keyword command in priority order. Returns true if one handled
// the message (a reply was already sent — worker.js should return OK), false
// to fall through to the rest of dispatch (location pin, classify, etc.).
// ── Profile-command patterns ────────────────────────────────────────────────
// Module-level, exported, and covered by tests/profile-commands.test.js.
// They used to be inline consts inside handleCommand — rebuilt on every
// message and impossible to test except by driving the whole handler, which
// is how three of them shipped with gaps nobody noticed ("change my
// restrictions" matched nothing at all, 2026-07-27).
//
// Every one is anchored to the WHOLE message. That is deliberate and load-
// bearing: "does this fit my diet" is a food question, and a substring match
// on "my diet" would swallow it. LEAD_IN is the one concession — a polite or
// hedged opener ("can I", "I want to", "how do I") is the same request, and
// anchoring the REST of the phrase keeps the food question out.
const LEAD_IN = "(?:(?:i(?:'d| would)? (?:want|need|like|wanna)(?: to)?|can i|could i|how (?:do|can) i|let me|help me|i want to|please|pls)\\s+)?";

// The noun a user reaches for when they mean "the things you flag for me".
// Deliberately excludes anything with "diet" in it — that word means the
// IDENTITY (vegetarian/vegan/Jain), which is a different picker. classify.js's
// RE_STRICTNESS_MENU owns "change my dietary restrictions" for that reason.
// 'things'/'stuff' added 2026-07-28 (phrasing audit): "stop flagging things"
// dead-ended to Claude's canned line. Safe to be loose here — every noun in
// this set opens the same read-then-pick picker, so a wrong guess costs a
// list the user can ignore, not a mutation.
const RULE_NOUN = '(?:allerg(?:y|ies)|rules?|restrictions?|ingredients?|flags?|preferences?|things?|stuff)';

// "my profile" / "what do you know about me" — the read-only view.
export const RE_PROFILE_VIEW = new RegExp(
  `^${LEAD_IN}(?:(?:what(?:'s| is| are) my |my |show me my |show my |view my |see my |check my |see |show |view )?profile`
  + `|(?:what(?:'s| is| are) my |my |show me my |show my |view my |see my |check my )(?:restrictions|diet|settings|allergies|rules|ingredients|preferences)`
  + `|what (?:do|am) i (?:avoid|avoiding)|what (?:am i|are my settings) set as`
  + `|what do you (?:know about me|flag for me)|show me what you flag)[?.!]*$`,
  'i'
);

// "reset my profile" — the FULL wipe (diet, tradition, every rule, scan
// history), confirmation-gated. Deliberately narrow: "reset my allergies" and
// "reset my rules" are NOT here, because this clears far more than the noun
// they named. Those fall through to the picker below, where the user can see
// what they're turning off. Widening a destructive verb is the one place to
// be stingy.
// Widened 2026-07-28 (phrasing audit): "start over", "start again", "start
// fresh", bare "reset" and "clear everything" all dead-ended to Claude's
// canned line. Still the narrowest widening that covers how people actually
// say it — no noun this doesn't already own, and nothing that could mean a
// partial wipe ("reset my allergies" still falls to the picker, deliberately,
// because it clears far less than this does).
//
// Safe because this verb never mutates anything: it only ARMS a Yes/Cancel
// confirmation (armResetConfirmation). The stinginess this comment used to
// preach applies to the CONFIRM step, which is where the destruction is.
export const RE_PROFILE_RESET = new RegExp(
  `^${LEAD_IN}(?:reset(?: (?:my )?(?:profile|settings|everything))?`
  + `|(?:clear|wipe|erase) (?:my )?everything`
  + `|start (?:over|again|fresh))[?.!]*$`, 'i'
);

// "clear all my allergies" — the bulk wipe of allergy-tier rules only.
// Distinct from reset, which also clears diet, tradition and scan history.
export const RE_ALLERGY_CLEAR_ALL = new RegExp(
  `^${LEAD_IN}(?:clear|remove|delete|turn off|get rid of)\\s+(?:all\\s+)?(?:my\\s+|of\\s+my\\s+)?`
  + `(?:allerg(?:y|ies)|allergy rules?|rules?|restrictions?|ingredients?)(?:\\s+rules?)?[?.!]*$`, 'i'
);

// "change my allergies" / "remove an ingredient" / "edit my rules" — opens the
// ONE removal picker. Every noun in RULE_NOUN lands here; see profile-view.js
// on why there is no longer a separate allergy-scoped list.
export const RE_RULES_PICKER = new RegExp(
  `^${LEAD_IN}(?:change|update|edit|set|remove|delete|clear|manage|fix|modify|reset|turn off|stop flagging)`
  + `\\s+(?:my\\s+|an?\\s+|some\\s+|the\\s+)?${RULE_NOUN}[?.!]*$`, 'i'
);

// "add an allergy" — a request for a NEW allergen, so it asks for the name
// rather than listing what already exists.
export const RE_ALLERGY_ADD_BARE = new RegExp(
  `^${LEAD_IN}add\\s+(?:my\\s+|an?\\s+|some\\s+)?(?:allerg(?:y|ies)|rules?|restrictions?|ingredients?)[?.!]*$`, 'i'
);

export async function handleCommand(phone, text, messageType, user, env, track, ctx) {
  // -- "my scans" keyword (item 4, UX review #6) — a mid-session view,
  // reachable any time. Same anchored-phrase discipline as RE_PROFILE_VIEW
  // below so it can't swallow an unrelated sentence.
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

  // The "details" → strictness-explainer branch was DELETED 2026-07-28 with
  // strictness.js. "details" is still an alias of "why" (see the verdict
  // renderer), which is the meaning that actually survived; the explainer it
  // used to reach only ever described a feature that no longer exists.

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
  if (messageType === 'text' && RE_PROFILE_VIEW.test(text.trim())) {
    track('profile_view');
    await sendMessage(phone, getProfileViewText(user), env);

    // The select form (PRD-select-form.md §10, entry point 2) — one link
    // that edits everything (allergies, diet, tradition), replacing the old
    // two-button split. The old picker stays wired below as the FALLBACK
    // only: no env.SELECT_FORM_ORIGIN configured, or session creation
    // failed — never a second way to do the same job on a good day.
    const legacyButtons = () => {
      const buttons = buildRemovableRulesPicker(user).tags.length
        ? PROFILE_EDIT_BUTTONS
        : PROFILE_EDIT_BUTTONS.filter((b) => b.id !== 'profile_remove_rule');
      return sendButtons(phone, 'Want to change something?', buttons, env);
    };

    if (env.SELECT_FORM_ORIGIN) {
      let token = null;
      try {
        const model = buildSelectModel(user, { mode: 'profile_edit' });
        token = await createSession(phone, 'profile_edit', model, env);
      } catch (err) {
        console.log(`[select-form] profile_edit_cta_error err=${err.message}`);
      }
      if (token) {
        const url = `https://${env.SELECT_FORM_ORIGIN}/select?token=${token}`;
        await sendCtaUrl(phone, 'Want to change something?', 'Edit my settings', url, env, legacyButtons);
        return true;
      }
    }
    await legacyButtons();
    return true;
  }

  // -- Quick-edit button: "Remove a rule" ---------------------------------
  // Opens the user's own removable rules as a tap-list. Recomputed fresh
  // here (not cached from the profile view) so a rule changed in between
  // can't leave a stale row on screen.
  if (messageType === 'text' && text.trim() === 'profile_remove_rule') {
    track('profile_remove_rule');
    await presentRemovableRulesPicker(phone, user, env, ctx);
    return true;
  }

  // -- "Undo" button on a removal confirmation ------------------------------
  // Handled here rather than as a pending because the removal confirmation is
  // immediately followed by the "remove another" picker, which owns
  // pending_action — the two affordances have to be able to coexist. The undo
  // payload lives in Supabase, one row PER REMOVAL (rule-undo.js, migration
  // 026), id `rule_undo:<undoId>` — the id IS the row the tap resolves.
  const undoTapMatch = messageType === 'text' && RULE_UNDO_TAP_RE.exec(text.trim());
  if (undoTapMatch) {
    track('rule_undo');
    await applyRuleUndo(phone, user, undoTapMatch[1], env, ctx);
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
      // dietRowsFor, not DIET_PICKLIST.rows (2026-08-14): this user HAS a
      // diet — they typed "change my diet" — so "Skip for now" is not an
      // answer to the question, and the web form has always hidden it here.
      await sendList(phone, DIET_REPICK_BODY, DIET_PICKLIST.buttonLabel, dietRowsFor(user), env,
        DIET_REPICK_BODY + dietFallbackSuffix(user));
    }
    return true;
  }

  // -- "reset my profile" keyword — P1-52b --------------------------------
  // Bare-phrase anchored (same discipline as RE_PROFILE_VIEW) so it can't
  // swallow an unrelated sentence that happens to contain "reset". Arms a
  // confirmation ask rather than acting immediately — this clears every
  // profile field, so it gets the same one-extra-step treatment as delete.
  if (messageType === 'text' && RE_PROFILE_RESET.test(text.trim())) {
    track('reset_profile_request');
    await armResetConfirmation(phone, env);
    return true;
  }

  // -- Bare "clear all my allergies" — the bulk path -----------------------
  // Distinct from "reset my profile", which also clears diet, tradition and
  // scan history. Someone who wants their allergy rules gone shouldn't have
  // to give up the rest of their profile to get there. Same confirmation the
  // "Clear all allergies" picker row arms, so both entry points land in one
  // place. Checked BEFORE the picker phrase below, which "clear/remove all my
  // allergies" would otherwise not match at all.
  if (messageType === 'text' && /\ball\b/i.test(text) && RE_ALLERGY_CLEAR_ALL.test(text.trim())) {
    track('rule_clear_allergies_asked');
    await armClearAllergiesConfirmation(phone, user, env);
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
  // "clear" is here as well as in the bulk phrase above: without "all" it
  // reads as "let me sort out my allergies", which is the picker, not a wipe.
  // "restrictions"/"ingredients" are the same ask in the user's own words and
  // matched NOTHING before (2026-07-27): "change my restrictions" fell through
  // to Claude, which replied with the canned "say my profile or change my
  // diet" line — a dead end pointing at a different command.
  if (messageType === 'text' && RE_RULES_PICKER.test(text.trim())) {
    track('allergy_edit_bare');
    // ONE list, whatever words the user used to ask for it — see
    // profile-view.js on why the allergy-scoped picker was deleted.
    await presentRemovableRulesPicker(phone, user, env, ctx);
    return true;
  }

  // -- Bare "add my allergies" keyword (asks for the new allergen) --------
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

  // -- Unresolved diet self-declaration: make the miss visible (2026-08-19) --
  // Telemetry for whatever the reply block below (or nothing) ends up doing —
  // always logs + counts under journey='diet_unresolved_declared'. See
  // unrecognizedDietDeclaration for what counts as diet-ish.
  if (messageType === 'text' && !hasPendingDietPick) {
    const declared = unrecognizedDietDeclaration(text);
    if (declared) {
      console.log(`[diet] unresolved_self_declared term="${declared}"`);
      logEvent(env, ctx, phone, { journey: 'diet_unresolved_declared', message_type: 'text' });
    }
  }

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
    // applyDietStatement (pending-registry.js) applies the diet AND, when the
    // diet parser consumed no restriction clause of its own, hands the rest of
    // the message to the edit parser — "I'm vegan now, remove peanut" must not
    // lose the removal. Same function the diet-switch confirmation replays its
    // stored text through, so both paths treat one message identically.
    const handled = await applyDietStatement({
      phone, trimmed: text.trim(), user, env, waitCtx: ctx, track,
    });
    // Returns true whether or not the edit half turned out actionable: the
    // message was claimed by the diet handler either way. Previously a
    // non-actionable edit fell through to the food journey, which answered the
    // same message a SECOND time on top of the diet confirmation — and the
    // switch path can't fall through at all, so keeping that would have left
    // the two paths behaving differently, which is the bug being fixed here.
    if (handled) {
      track('diet_declaration_spontaneous');
      return true;
    }
  }

  // The body of this moved to applyConversationalEdit (pending-registry.js) on
  // 2026-07-27 so the diet-switch confirmation can apply an edit the same way.
  // A false return means the parser failed or found nothing actionable —
  // nothing written, nothing sent, fall through to normal routing.
  if (messageType === 'text' && !hasPendingDietPick && shouldTryProfileEdit(text)) {
    if (await applyConversationalEdit({ phone, user, text, env, track, waitCtx: ctx })) return true;
  }

  // -- Unsupported diet self-declaration: say so instead of silence (2026-08-19) --
  // Runs AFTER the spontaneous-diet and edit paths so a real, handleable
  // message ("im a gluten free vegetarian", "im vegan") is never stolen by
  // this reply — only declarations nothing else claimed reach here ("im a
  // meat eater", "im not veg", "im pescatarian"). The same miss was already
  // logged + counted above (journey='diet_unresolved_declared'); this is the
  // behavior half the user asked for (2026-08-19): we don't offer meat-based
  // diets, so a meat-family or other unsupported declaration gets an honest
  // "we don't support that diet" instead of falling through silently.
  //
  // Reply gates, mirroring the detector's false-positive rules:
  //   - "X free"/"X less" compounds ("gluten free", "meatless") are a
  //     RESTRICTION the app can track, not a diet pick — no reply here; the
  //     edit path (or telemetry) is their home.
  //   - a declared term that already CONTAINS a known diet word is a variant
  //     of a supported diet ("lacto-ovo vegetarian") — don't claim it's
  //     unsupported; only negations ("not veg") are exempt, since those are
  //     the meat-family declarations.
  // Skipped while any pending flow is active — the message is likely an
  // answer to it, not a fresh declaration.
  if (messageType === 'text' && !readPending(user.pending_action)) {
    const declared = unrecognizedDietDeclaration(text);
    const dl = (declared || '').toLowerCase();
    const isRestrictionCompound = /(?:free|less)$/.test(dl);
    const isNegation = /\bnot\b/.test(dl);
    const containsKnownDiet = DIET_WORDS.some((w) => dl.includes(w));
    if (declared && !isRestrictionCompound && (isNegation || !containsKnownDiet)) {
      console.log(`[diet] unsupported_self_declared_replied term="${declared}"`);
      track('diet_unresolved_declared_reply');
      if (isNegation) {
        // "im not veg" IS a meat-family declaration (2026-08-19) — the
        // negation is the point, and it must reach the same outcome as the
        // positive "im non veg" instead of the generic refusal. Deliberately
        // NOT auto-applied and NOT a new DIET_WORD_TO_PICK_KEY key: adding
        // "not vegetarian" as a key would make longest-first matching claim
        // the negation in "im not vegetarian, im vegan" — the wrong-match
        // class the vocabulary-integrity tests exist to stop. So the reply
        // hands over the working incantation ("I'm non veg" resolves via
        // hasSelfDeclaredDiet today) plus the general invitation.
        await sendMessage(phone, `Got it — ${declared} 🙏🏾 We don't offer meat-based diets as a pick, but reply *"I'm non veg"* and I'll set your profile to Non-vegetarian. Tell me any other diet in your own words and I'll set that instead.`, env);
      } else {
        // Genuinely-unsupported diet ("im pescatarian", "im omnivore"): the
        // reply must end with a real next step, not silence (2026-08-19
        // dead-end fix). Arms the SAME diet_pick picker the first-scan flow
        // uses — a tap or typed diet resolves through the normal path, and a
        // photo is never treated as an answer to it (pending-registry.js).
        await sendMessage(phone, `That diet isn't one I support right now — I'm built for Vegetarian, Eggetarian, and Vegan eating 🙏🏾`, env);
        const rec = serializePending({ need: 'diet_pick', intent: { journey: 'food', params: {} } });
        if (rec) {
          const rows = dietRowsFor(user);
          const body = 'Want me to set one of these instead? 👇';
          const fallbackText = `${body}\n\n${rows.map((r) => r.id).join(' · ')}`;
          await updateUser(phone, { pending_action: rec }, env);
          user.pending_action = rec;
          await sendList(phone, body, DIET_PICKLIST.buttonLabel, rows, env, fallbackText);
        }
      }
      return true;
    }
  }

  // -- "why" keyword — explain the last new-engine verdict (P1-25) --------
  // Reads the snapshot rebuild-food.js wrote at scan time (profile AS IT WAS
  // then, so "why" explains the verdict shown, not a fresh one against a
  // since-changed profile). 24h TTL matches the acceptance window; a missing/
  // expired snapshot degrades to a graceful message, never an error.
  // "details" is the same trigger, added 2026-07-25 — the verdict body's
  // "🚫 contains ingredients like:" bullet list points at this exact word
  // (a "Type 'details' to see the rest." bullet, shown once a 3rd violation
  // exists), so it has to resolve here too.
  //
  // Two shapes now (2026-08-17, per-scan snapshot rework — see
  // why-snapshot.js's header for why the old single `why:<phone>` KV key had
  // to go): a TAPPED "Explain more" button sends its own id back as text,
  // `why:<scanId>` (worker.js's extractInteractiveText — the id-IS-the-text
  // convention), which resolves to the EXACT scan that button was attached
  // to. A bare TYPED "why"/"details" carries no scan id at all, so it falls
  // back to "the newest scan for this phone" — the same question the old KV
  // key always answered, just backed by something that gives a correct
  // answer to it now.
  const whyTapMatch = messageType === 'text' && /^why:(.+)$/i.exec(text.trim());
  const isWhyBareKeyword = messageType === 'text' && ['why', 'details'].includes(text.trim().toLowerCase());
  if (whyTapMatch || isWhyBareKeyword) {
    track('why');
    const snapshot = whyTapMatch
      ? await readWhySnapshot(env, phone, whyTapMatch[1])
      : await readLatestWhySnapshot(env, phone);
    if (!snapshot) {
      await sendMessage(phone, `Nothing recent to explain — scan a label and ask "why" right after 🙏🏾`, env);
      return true;
    }
    // claims/btw come from the SNAPSHOT, not recomputed — evaluateVerdict
    // only ever produces the safety verdict, it has no notion of sugar/salt/
    // fat/fiber at all. Without these two fields, renderWhyExplanation's own
    // nutrition section (nutrientSection) gates on evald.btw and silently
    // never renders — found live, 2026-08-14: "why" only ever answered the
    // safety question, never the nutrition one, because this snapshot never
    // carried them until now (rebuild-food.js's writeWhySnapshot call).
    const evald = {
      ...evaluateVerdict(snapshot.taggedIngredients, snapshot.profile),
      claims: snapshot.claims, btw: snapshot.btw,
    };
    const explained = explainIngredients(snapshot.taggedIngredients, snapshot.profile);
    // `why` and `details` are aliases again — there is one answer now. The
    // full ingredient list was briefly its own ask and is cut: nobody needs
    // every ingredient listed back at them when they are holding the packet.
    //
    // renderExplainMorePanel (INGREDIENT_ENGINE_SPEC.md build step 10,
    // wired 2026-08-16) replaces renderWhyExplanation here — the five-
    // section panel format. computePanelFacts reads the SAME
    // snapshot.taggedIngredients/nutriments this scan's own verdict and
    // claims were built from, never recomputed, same "why can't disagree
    // with the scan it's explaining" discipline the claims/btw fields
    // already followed. snapshot.nutriments/isLiquid are absent on any
    // snapshot written before this change or by the known-ingredient fast
    // path (rebuild-food.js's other writeWhySnapshot call, which has no
    // nutrition data at all) — computePanelFacts treats a missing/null
    // nutriments object the same as "nothing measured", not an error, so
    // this degrades to nutrition-free panel sections rather than breaking.
    //
    // renderWhyExplanation and its private helpers (nutrientSection,
    // visibleNutrient, btwNutritionLine) were DELETED 2026-08-16 (build
    // step 11) — fully dead in production since this handler switched to
    // renderExplainMorePanel, confirmed by grep before deleting.
    //
    // singleIngredient (build step 12) — snapshot.singleIngredient is
    // absent (undefined) on any snapshot written before this change,
    // which computePanelFacts treats as false/no-suppression, same
    // graceful-degrade contract as nutriments/isLiquid above.
    const panel = computePanelFacts({
      ingredients: snapshot.taggedIngredients, nutriments: snapshot.nutriments, isLiquid: snapshot.isLiquid,
      singleIngredient: !!snapshot.singleIngredient,
    });
    const msg = renderExplainMorePanel({
      evald, panel, ingredients: snapshot.taggedIngredients, explained, productName: snapshot.productName,
      profileLabel: snapshot.profile?.profileLabel, profileParts: snapshot.profile?.profileParts,
      // coverage.insufficient, panel half (2026-08-16) — absent (undefined)
      // on any snapshot written before this change, same graceful-degrade
      // contract as singleIngredient above: computePanelFacts treats it as
      // false/no-suppression.
      coverageInsufficient: !!snapshot.coverageInsufficient,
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
