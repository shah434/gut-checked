// ============================================
// pending-registry.js — single dispatch point for the pending-reply
// handlers that used to be scattered ad-hoc across worker.js's fetch
// handler and commands.js's handleCommand (architecture review). Before
// this: each need's resolution logic was hand-written inline wherever it
// happened to get added, ALLOWED_NEEDS (pending.js) had to be manually
// kept in sync against wherever a need's handler lived, and there was no
// single place to look to answer "what happens when this pending gets a
// reply."
//
// Every handler here has the SAME shape:
//   async (ctx) => boolean
// where ctx = { phone, text, trimmed, messageType, user, env, ctx (the
// Workers execution context, kept as `waitCtx` to avoid shadowing),
// track, pending }. Returning false means "not actually handled" (e.g. an
// unrecognized reply to a list picker) — the caller falls through to
// normal dispatch, exactly like handleCommand's existing true/false
// contract. Handlers that mutate `user.pending_action` do it on the SAME
// object the caller holds (objects are references), so the caller sees
// the update immediately without re-reading.
//
// SCOPE: the 9 needs whose resolution was genuinely fragmented across the
// two files (diet_pick/category_pick/variance_pick
// were inline in worker.js; delete_confirm/reset_confirm/remove_confirm/
// rule_remove_pick was inline in commands.js).
//
// NOT migrated here, deliberately: city/city_pick (already have a clean
// shared core in rebuild-city-journey.js) and fast_pick/upvas_pick/
// tithi_followup/tithi_food_followup/food_followup/reminder_confirm
// (these don't resolve in isolation — they fall through into surrounding
// worker.js dispatch logic via flags like hadFoodFollowup, and reminder
// confirmation is entangled with isShortAffirmative/isShortNegative
// parsing shared by other checks). Pulling those in would be a bigger,
// riskier restructuring than this pass is scoped for — call sites for
// resolvePending() run ALONGSIDE that inline logic, not instead of it.
//
// Called from TWO positions in worker.js, matching where these needs
// resolved before (preserves existing cross-journey precedence — a fresh
// classified intent like "sunset in NYC" can still preempt a stale
// diet_pick pending exactly as it could before; this refactor changes HOW
// each need's logic is organized, not WHEN in the request it runs):
//   1. Early, before other keyword commands (delete_confirm, reset_confirm,
//      rule_remove_pick, rule_remove_more).
//   2. After journey-claim checks, where the profile-building asks resolved
//      before (diet_pick, category_pick, variance_pick).
// ============================================

import { serializePending, readPending } from './pending.js';
import { sendMessage, sendButtons, sendList, sendCtaUrl } from './whatsapp.js';
import { renderSwapSuggestion } from './verdict.js';
import { updateUser, deleteUser, PROFILE_WRITE_FAILED } from './database.js';
import { buildHistoryUpdate } from './utils.js';
import { DIET_PICK_MAP, DIET_PICKLIST, DIET_CHAIN_BODY, baseDietForPick } from './onboarding.js';
import { parseDietAndAllergiesLocally, resolveUnresolvedAllergyTerms } from './diet-allergy-parser.js';
import { resolveCategoryPick, buildCategoryAsk, buildCategoryReask, CATEGORY_YES } from './category-ask.js';
import { buildVarianceAsk, buildVarianceReask, varianceLabel } from './variance-ask.js';
import { interpretPendingReply } from './pending-interpreter.js';
import { classifyYesNo } from './yes-no.js';
import {
  removableRules, allergyRules, buildRemovableRulesPicker,
  ruleTitle, rulePickerFallbackText, CLEAR_ALLERGIES_ROW_ID, DONE_ROW_ID,
  BASE_DIET_LABELS,
} from './profile-view.js';
import {
  planFlag, planUnflag, planAddRules, planConfirmCategory, ruleLabel, categoryRuleId,
  flaggableRestrictions, planVariance, planResetRules, readOverrides,
  parseRuleId, isVariancePoint, isRestricted,
  advisoryAskCategories, planAdvisory, planRestoreAdvisory,
} from './profile-edit.js';
import { DIET_IDENTITY_KEYS, hasConfirmedDiet, hasConfirmedAllergy } from './profiles.js';
import { buildSelectModel } from './select-form.js';
import { createSession, deleteSessionsForPhone } from './select-session.js';
import { parseProfileEdit, shouldTryProfileEdit, isActionableEdit, looksMixedEdit } from './edit-parser.js';
import { looksLikeIngredientList } from './classify.js';
import { logAsk } from './ask-events.js';
import { loadLedger, recordOutcome, resetAsk, saveLedger, canAsk, recordShown, dietClock, DIET_ASK_KEY } from './ask-ledger.js';
import {
  traditionAskEligible, buildTraditionAsk, buildTraditionWhichAsk, resolveTraditionPick, traditionExtras,
  flagSuggestsTradition, TRADITION_ASK_KEY, TRADITION_DECLINED_TEXT,
} from './tradition-ask.js';
import {
  buildAddPicker, matchAddReply, ruleIdForTag, tagPhrase,
  ADD_ASK_KEY, ADD_DONE_ROW_ID, ADD_PICK_TOKEN, ADD_NOT_NOW_TOKEN,
} from './rule-add.js';
import { logProfileEdit } from './edit-events.js';
import { deleteScanHistory } from './scan-history.js';
import { deleteWhySnapshots } from './why-snapshot.js';
import { deletePendingPhoto } from './pending-photo.js';
import { deleteRuleUndo, deleteRuleUndos, readRuleUndoEntry, RULE_UNDO_PREFIX, writeRuleUndo } from './rule-undo.js';
import {
  ADVISORY_BUTTONS, ADVISORY_REASK_TEXT, ADVISORY_AVOID_CONFIRM,
  buildAdvisoryQuestion, advisoryWarnConfirm, matchAdvisoryReply,
} from './advisory-ask.js';
import { handleRebuildFood } from './rebuild-food.js';

// base_diet values that represent a DIET IDENTITY pick when written into
// confirmed_profiles (2026-07-25) — as opposed to a category-ask-confirmed
// allergy/lifestyle entry (e.g. 'peanut', 'gluten_free') that also lives in
// the same array. Used to replace the OLD diet identity on a switch while
// preserving everything else already confirmed there.
// Imported from profiles.js (2026-07-28) rather than declared here: the READ
// side (hasConfirmedDiet) now depends on exactly the same list to tell "picked
// a diet" from "carrying base_diet's DB default", and two copies of that list
// drifting apart would silently mislabel a user's profile.

// ── Shared helpers ──────────────────────────────────────────────────────────
// Each also used by call sites OUTSIDE pending resolution (armDeleteConfirmation
// by the "delete me" keyword and the classified `account` journey; applyUnflag
// by the direct conversational-unflag path in commands.js), so they're
// exported, not private to a single handler.

// -- After a diet pick: offer the allergy screen (2026-08-14) ---------------
// A diet is half a profile. The moment someone has just answered the diet
// question is the moment they are most likely to answer the other half, and
// until now nothing followed the confirmation at all — the allergy side was
// left to the contextual add offer, which only fires when a LABEL happens to
// contain something flaggable.
//
// Deliberately NOT sent when:
//   - the same message already named allergies ("vegetarian, allergic to
//     peanuts"). They answered it before we asked; re-asking is the exact
//     mistake DIET_CHAIN_BODY's comment documents.
//   - the user already holds allergy rules. This is the "you have none yet"
//     prompt; someone who has already done this does not need walking
//     through it again, and can say "flag sesame" any time.
//
// No ledger key. It is a follow-up inside an exchange the user just engaged
// with — the case canAsk's `followUp` flag exists to exempt — and it can only
// fire on a diet pick, which is itself rare and deliberate. Adding a
// suppression clock to something that can barely repeat buys nothing.
//
// profile_edit mode so screen 1 (allergies) is visible, with hideDiet so
// screen 2 is NOT: they answered the diet question seconds ago, and showing
// them the picker they just used is redundant. Screen 3 goes with it (see
// buildSelectModel), which matches what a WhatsApp tradition pick already
// does — strict default, customized through the contextual asks. So this
// link opens on allergies and nothing else.
//
// Same failure posture as rebuild-food.js's CTA: SELECT_FORM_ORIGIN unset or
// createSession failing degrades to the typed instruction. This must never be
// able to fail the diet pick that preceded it, so the whole thing is wrapped.
const ALLERGY_OFFER_BODY =
  "One more thing — anything you're allergic to?";
const ALLERGY_OFFER_TYPED =
  `${ALLERGY_OFFER_BODY}\n\nJust type it, like "allergic to peanuts and sesame"`;

// Send the profile-edit form link. The one way to reach the full editor —
// allergies, diet, and (for Jain/Swaminarayan) the tradition detail list.
//
// Extracted 2026-08-14 when the WhatsApp tradition picker was deleted. That
// picker was a second, worse implementation of this screen: a 10-row cap on a
// 13-option list, one toggle per tap, and its own parser for typed names. The
// form shows every option at once with real labels. `fallback` runs when the
// link cannot be built (origin unset, session write failed), so a bad day
// degrades to plain text instead of a dead end.
export async function sendProfileEditLink(phone, user, env, { body, displayText, fallback }) {
  if (env?.SELECT_FORM_ORIGIN) {
    try {
      const model = buildSelectModel(user, { mode: 'profile_edit' });
      const token = await createSession(phone, 'profile_edit', model, env);
      if (token) {
        await sendCtaUrl(
          phone, body, displayText,
          `https://${env.SELECT_FORM_ORIGIN}/select?token=${token}`, env, fallback,
        );
        return true;
      }
    } catch (err) {
      console.log(`[select-form] profile_edit_link_error err=${err.message}`);
    }
  }
  if (fallback) { await fallback(); return true; }
  return false;
}

// A tradition pick gets a DIFFERENT follow-up (2026-08-14): the tradition's
// own option list, not allergies.
//
// Someone who just chose Jain has said something with a lot of detail behind
// it — potato, ginger, leafy veg and nine others are all still open questions,
// and they are the questions this person plainly has opinions about. Asking
// about allergies first buries that behind a topic they did not raise.
// Allergies are still one message away ("allergic to peanuts") and still get
// offered by the contextual add loop on a scan.
//
// traditionOnly, so the link opens on screen 3 alone — no diet picker they
// used seconds ago, no allergy screen.
const TRADITION_EXAMPLES = {
  jain: 'potato, ginger, leafy veg',
  swaminarayan: 'onion and garlic',
};

async function offerTraditionForm({ phone, user, env, overlay }) {
  const label = overlay === 'swaminarayan' ? 'Swaminarayan' : 'Jain';
  const examples = TRADITION_EXAMPLES[overlay] || 'the ingredients you avoid';
  const body = `You can go further and tell me exactly what you avoid — things like ${examples}.`;
  const typed = `${body}\n\nOr just tell me, like "potato is fine for me"`;
  const fallback = () => sendMessage(phone, typed, env);
  try {
    if (!env?.SELECT_FORM_ORIGIN) { await fallback(); return true; }
    const model = buildSelectModel(user, { mode: 'profile_edit', traditionOnly: true });
    const token = await createSession(phone, 'profile_edit', model, env);
    if (!token) { await fallback(); return true; }
    await sendCtaUrl(
      phone, body, `Customize ${label}`.slice(0, 20),
      `https://${env.SELECT_FORM_ORIGIN}/select?token=${token}`, env, fallback,
    );
    return true;
  } catch (err) {
    console.log(`[select-form] tradition_offer_error err=${err.message}`);
    return false;
  }
}

export async function offerAllergyForm({ phone, user, env }) {
  // A tradition was just picked -> customize the tradition instead.
  const overlay = user?.religious_overlay;
  if (overlay === 'jain' || overlay === 'swaminarayan') {
    return offerTraditionForm({ phone, user, env, overlay });
  }
  if (hasConfirmedAllergy(user)) return false;
  try {
    if (!env?.SELECT_FORM_ORIGIN) {
      await sendMessage(phone, ALLERGY_OFFER_TYPED, env);
      return true;
    }
    const model = buildSelectModel(user, { mode: 'profile_edit', hideDiet: true });
    const token = await createSession(phone, 'profile_edit', model, env);
    if (!token) {
      await sendMessage(phone, ALLERGY_OFFER_TYPED, env);
      return true;
    }
    await sendCtaUrl(
      phone,
      `${ALLERGY_OFFER_BODY}\n\nPick from the list, or just type it — like "allergic to peanuts and sesame".`,
      'Add allergies',
      `https://${env.SELECT_FORM_ORIGIN}/select?token=${token}`,
      env,
      () => sendMessage(phone, ALLERGY_OFFER_TYPED, env),
    );
    return true;
  } catch (err) {
    console.log(`[select-form] allergy_offer_error err=${err.message}`);
    return false;
  }
}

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

// 2026-07-25 — a spontaneous diet statement ("im vegetarian") that DIFFERS
// from a diet the user already has confirmed no longer applies silently.
// `text` is the ORIGINAL message, stored so a "Yes" can just re-run it
// through applyDietStatement exactly as if it had applied directly — the same
// entry point handleCommand uses, so a switch and a first-time declaration
// treat one message identically. (It was resolveDietPickFreeText until
// 2026-07-27, which is why the confirmation kept dropping anything the diet
// parser can't see; see applyDietStatement.)
export async function armDietSwitchConfirmation(phone, currentLabel, newLabel, text, env, { additive = false } = {}) {
  const rec = serializePending({ need: 'diet_switch_confirm', intent: { journey: 'food', params: {} }, text });
  await updateUser(phone, { pending_action: rec }, env);
  // B44 (2026-09-17) — say ADD when it is an add. A vegan declaring Jain used
  // to be asked "want to switch to Jain instead?", tapped yes, and lost the
  // vegan rule without being told; milk came back ✅ minutes later. The base
  // diet is kept now (onboarding.js's baseDietForPick), so "switch ... instead"
  // would describe something that no longer happens. `additive` is decided by
  // the caller, which is the only place that knows both the user and the pick.
  const body = additive
    ? `You're set as ${currentLabel}. ${newLabel} adds its own rules on top — I'll keep your ${currentLabel} rules as well. Add it?`
    : `You're currently set as ${currentLabel} — want to switch to ${newLabel} instead?`;
  await sendButtons(
    phone,
    body,
    [
      { id: 'YES', title: additive ? 'Yes, add it' : 'Yes, switch' },
      { id: 'cancel', title: 'Keep current' },
    ],
    env
  );
}

export async function armResetConfirmation(phone, env) {
  const rec = serializePending({ need: 'reset_confirm', intent: { journey: 'food', params: {} } });
  await updateUser(phone, { pending_action: rec }, env);
  await sendButtons(
    phone,
    'Reset your whole dietary profile?\n\nThis clears your diet, tradition, every rule you\'ve set, and your scan history — but keeps your account.',
    [
      { id: 'YES', title: 'Yes, reset it' },
      { id: 'cancel', title: 'Cancel' },
    ],
    env
  );
}

// Accepts a single tag OR an array (2026-07-25, multi-target unflag fix) —
// "remove peanut and shellfish" covers both in one write instead of forcing
// them through one at a time.
//
// The write itself is planUnflag (profile-edit.js) — one implementation of
// "what does turning a rule off actually mean," shared with every other
// mutation path. This function is now just I/O plus wording.
//
// It reports the OUTCOME rather than assuming it (2026-07-27). Deleting the
// user's own restricted_ingredients entry does not necessarily stop the
// flagging: a tag can be both a personal rule AND part of the diet template
// (shellfish carries 'vegetarian'/'vegan'; milk_solids carries 'vegan'), in
// which case the old code deleted the personal entry, wrote no override,
// and sent "Done — shellfish unflagged" while every later scan still hard-
// failed on it. planUnflag hands back exactly which tags came off and which
// ones survived, and each gets its own honest line.
// `offerRemoveMore` (2026-09-24): false when the SAME message also added an
// allergy that gets the "may contain" question. Only one question can wait for
// an answer at a time, so the "remove another?" offer would be left on screen
// doing nothing once the may-contain question took the slot. The confirmation
// and its Undo button still go out — Undo reads its own rule_undos row.
export async function applyUnflag(phone, user, tags, env, { waitCtx, source = 'conversational', offerRemoveMore = true } = {}) {
  const plan = planUnflag(user, tags);
  const label = ruleLabel;

  // The write is checked before anything is reported. It used to be fire-and-
  // hope: on a failed PATCH the user still got "Done — peanut unflagged" and
  // the rule was still on at the next scan (docs/SPEC_BUG_FIXES_2026-09-14.md
  // §1). Object.assign below would ALSO have made the in-memory user disagree
  // with the database for the rest of the request, so a re-issued verdict in
  // this same turn would have used a profile that was never saved.
  const { ok: writeOk } = await updateUser(phone, plan.fields, env);
  if (!writeOk) {
    await sendMessage(phone, PROFILE_WRITE_FAILED, env);
    return;
  }
  Object.assign(user, plan.fields);

  // What actually came off vs what survived (migration 019). stillFlagged and
  // refused are the interesting rows: the user asked, and the rule is still on.
  logProfileEdit(env, waitCtx, phone, source, {
    unflagged: plan.removed,
    still_flagged: plan.stillFlagged,
    refused: plan.refused,
  });

  const lines = [];
  if (plan.removed.length) {
    lines.push(`Done — ${plan.removed.map(label).join(', ')} unflagged. ✏️`);
  }
  // "your X rules", never "your X profile" (2026-07-27): the holder is
  // sometimes a diet or tradition and sometimes just another rule the user
  // added, and the profile wording turned the second case into nonsense
  // ("part of your whey_casein profile").
  for (const { rule, heldBy } of plan.stillFlagged) {
    lines.push(
      `I've removed your own ${label(rule)} rule — but I'll still flag ${label(rule)}`
      + `${heldBy ? `, because it's part of your ${heldBy} rules` : ''}. `
      + `Say "change my diet" if that's what you want to change`
    );
  }
  for (const { rule, heldBy } of plan.refused) {
    lines.push(
      `I'll keep flagging ${label(rule)} — that's a core rule for your`
      + `${heldBy ? ` ${heldBy}` : ''} profile, not something I can turn off by chat`
    );
  }
  // Undo, offered on the confirmation the app is already sending — no extra
  // message, no extra step. Removal stays instant (the tap IS the deliberate
  // act, confirmed by live feedback twice), but instant AND irreversible is
  // the wrong pair on a safety rule: a mis-tap could previously only be walked
  // back by knowing to type the ingredient's name again.
  if (plan.removed.length) {
    const undoId = await stashUndo(phone, plan.removed, env, plan.droppedAdvisory);
    // A failed stash means no resolvable row to point a button at — send the
    // confirmation without the button rather than a dead one (same contract
    // why-snapshot.js's writeWhySnapshot null carries: null = no button).
    if (undoId) {
      await sendButtons(phone, lines.join('\n\n'), [
        { id: `${RULE_UNDO_PREFIX}:${undoId}`, title: 'Undo' },
      ], env);
    } else {
      await sendMessage(phone, lines.join('\n\n'), env);
    }
  } else if (lines.length) {
    await sendMessage(phone, lines.join('\n\n'), env);
  }

  // Offer to remove another rule — regardless of HOW this got here
  // (conversational "remove peanut", the generic "Remove ingredient"
  // picker, or the "change my allergies" picker) and regardless of whether
  // the tag just removed was allergy-tier. Previously this only fired when
  // the JUST-REMOVED tag was allergy-tier, AND only re-offered the
  // allergy-tier remainder — live bug (2026-07-27): unflagging peanut (an
  // allergy) left sesame (allergy) AND potato (a Jain variance-point rule,
  // non-allergy) still active, but the nudge named only sesame, silently
  // never mentioning potato at all, because it filtered the remaining list
  // to allergy tier only rather than showing every removable rule the
  // generic picker already listed. maybeOfferAnotherRule itself no-ops
  // when nothing remains, so this is always safe to call unconditionally.
  if (offerRemoveMore) {
    await maybeOfferAnotherRule(phone, user, env, waitCtx);
  } else {
    logAsk(env, waitCtx, phone, 'rule_remove_more', 'skipped_for_advisory');
  }
}

// ── Undo ────────────────────────────────────────────────────────────────────
// Deliberately NOT a pending_action: a removal is immediately followed by the
// "remove another" picker, which OWNS pending_action — so parking undo there
// would mean the two affordances could not coexist, and the picker (arriving
// second) would always win. The Undo button also stays live across whatever
// the user does in between.
//
// Storage is Supabase, one row PER REMOVAL (rule-undo.js, migration 026), not
// KV. The old `undo:<phone>` KV key had two live bugs (2026-08-17, same class
// as why-snapshot.js's): Cloudflare KV's hard ~60s-minimum edge cache could
// serve "nothing to undo" to a fast tap right after a removal, and — worse,
// with no timing race needed — one shared slot per phone meant the LAST
// removal always won, so tapping an OLDER Undo button undid the newer,
// unrelated removal. Each button now carries its own removal's id, so a tap
// can only ever read the exact row it names.
async function stashUndo(phone, rules, env, advisoryWarn = {}) {
  // Best-effort: writeRuleUndo never throws, returns null on any failure.
  // Losing an undo offer is survivable; failing the removal reply over it is
  // not — and a null means "no button" (see applyUnflag).
  // `advisoryWarn` — the "may contain" answers this removal took away, so
  // Undo puts them back with the rule (migration 031).
  return writeRuleUndo(env, phone, rules, advisoryWarn);
}

// Put back exactly what one specific removal took off. Two mechanisms, because
// that's how the rules came off: a VARIANCE POINT was switched off with an
// 'allow' override (so undo is removing that override — planVariance's
// `avoid` side), while everything else was a rule the user owned (so undo is
// re-adding it — planAddRules). Using planAddRules for both would leave a
// variance point with a personal restricted_ingredients entry it never had,
// which planUnflag's own docs call out as the thing not to do.
//
// `undoId` comes off the tapped button's own id (`rule_undo:<undoId>` —
// commands.js's RULE_UNDO_TAP_RE), so this can only ever read the exact row
// that button was attached to — never a different, newer removal.
export async function applyRuleUndo(phone, user, undoId, env, waitCtx) {
  const entry = await readRuleUndoEntry(env, phone, undoId);
  const rules = entry?.rules;
  if (!Array.isArray(rules) || !rules.length) {
    await sendMessage(phone, `Nothing recent to undo — say "my profile" to see your rules`, env);
    return;
  }

  const variance = rules.filter((r) => parseRuleId(r).kind === 'tag' && isVariancePoint(user, r));
  const owned = rules.filter((r) => !variance.includes(r));

  if (variance.length) {
    const plan = planVariance(user, { avoid: variance }, 'undo');
    await updateUser(phone, plan.fields, env);
    Object.assign(user, plan.fields);
  }
  if (owned.length) {
    const plan = planAddRules(user, owned, 'undo');
    // The "may contain" answers go back in the SAME write as the rules they
    // belong to, with their original timestamps — undo restores what the
    // user had, and never asks the question again (spec decision 10).
    const restore = planRestoreAdvisory({ ...user, ...plan.fields }, entry.advisoryWarn);
    const fields = { ...plan.fields, ...restore.fields };
    if (Object.keys(fields).length) {
      await updateUser(phone, fields, env);
      Object.assign(user, fields);
    }
  }

  // Consumed — the old KV design deleted its stash after reading, so a second
  // tap of the same button says "nothing to undo" instead of re-running the
  // undo. Best-effort (deleteRuleUndo never throws), scoped to undo_id so it
  // never touches a DIFFERENT removal's still-live row.
  try { await deleteRuleUndo(env, undoId); } catch {}

  // Undo also cancels whatever the removal armed — the picker offered off the
  // back of a change the user has just taken back.
  if (readPending(user.pending_action)?.need?.startsWith('rule_remove')) {
    await updateUser(phone, { pending_action: null }, env);
    user.pending_action = null;
  }

  logProfileEdit(env, waitCtx, phone, 'undo', { flagged: rules });
  await sendMessage(
    phone,
    `Put back — I'll keep flagging ${rules.map(ruleLabel).join(', ')} for you.`,
    env
  );
}

// Run the conversational edit parser over one message and apply everything it
// found. Lived inline in handleCommand until 2026-07-27; it moved here because
// the diet-SWITCH confirmation needs the exact same treatment for the message
// it replays, and a second copy of this is precisely how the "one bucket the
// caller forgot to destructure" bug family kept reproducing.
//
// Caller decides WHETHER to try (shouldTryProfileEdit) — this decides whether
// anything was actually claimed. Returns false when the parser failed (null,
// an API error) or found nothing actionable: nothing was written and nothing
// was sent, so the caller falls through to normal routing.
export async function applyConversationalEdit({
  phone, user, text, env, track = () => {}, waitCtx, source = 'conversational',
}) {
  const edit = await parseProfileEdit(text, env, user);
  if (!isActionableEdit(edit)) return false;

  const parts = [];

  // Removals first — applyUnflag sends its own confirmation, including an
  // honest line for any rule that survived the edit. It logs its own outcome.
  // Worked out against the user AS THEY'LL BE after the add (planAddRules is
  // pure): whether this message's add will get the "may contain" question,
  // in which case the removal must not arm its own "remove another?" offer.
  const willAskAdvisory = edit.flag.length > 0
    && advisoryAskCategories({ ...user, ...planAddRules(user, edit.flag, 'conversational_edit').fields }, edit.flag).length > 0;
  if (edit.unflag.length) {
    await applyUnflag(phone, user, edit.unflag, env, { waitCtx, source, offerRemoveMore: !willAskAdvisory });
  }

  let flagged = [];
  let alreadyFlagged = [];
  // Rule IDS for telemetry, kept separate from the LABELS the reply uses —
  // a group-by on "Peanut allergy" vs "peanut" would split the same rule.
  let plannedAdded = [];
  let plannedAlready = [];
  if (edit.flag.length) {
    const plan = planAddRules(user, edit.flag, 'conversational_edit');
    plannedAdded = plan.added;
    plannedAlready = plan.alreadyActive;
    flagged = plan.added.map(ruleLabel);
    alreadyFlagged = plan.alreadyActive.map(ruleLabel);
    if (plan.added.length) {
      // B46 (2026-09-17): declaring a rule ANSWERS the "Got allergies? Just
      // tell me" nudge, so it must not fire afterwards. Live, a user said
      // "I'm vegan" then "I'm allergic to dairy", was told "Done — I'll flag
      // Dairy-free", and eleven seconds later the next verdict asked whether
      // they had any allergies.
      //
      // The gate is `hasConfirmedAllergy`, which reads ALLERGY_ONLY_CATEGORIES
      // — and `dairy_free` is deliberately NOT in that list, because a Vegan
      // pick drags it in on its own and the nudge must still reach plain
      // vegans. So the gate genuinely cannot tell a TYPED dairy allergy from
      // the diet's side effect, and adding dairy_free to that list would
      // silence the nudge for every vegan, which is the case the exclusion
      // exists for.
      //
      // Recording it on the ASK instead sidesteps that entirely: the question
      // has been answered, whatever the answer widened to, and it needs no
      // migration (B16 — a new column is not free).
      const flagFields = { ...plan.fields };
      if (!user.allergy_hint_shown_at) flagFields.allergy_hint_shown_at = new Date().toISOString();
      // Checked, not assumed — see applyUnflag above. A failed write here is
      // the worst of the set: the user has just declared an allergy and is
      // told it is flagged when it is not.
      const { ok: flagWriteOk } = await updateUser(phone, flagFields, env);
      if (!flagWriteOk) {
        await sendMessage(phone, PROFILE_WRITE_FAILED, env);
        return true;
      }
      // Keep the in-memory user in step — anything later in this same
      // request (a re-issued verdict, the profile view) reads `user`.
      Object.assign(user, flagFields);
      parts.push(`Done — I'll flag ${flagged.join(', ')} for you now. ✏️`);
    }
    if (alreadyFlagged.length) {
      // B33 (2026-09-17) — say WHICH kind of "already". A rule the user set
      // themselves and a rule their diet covers are different facts, and
      // "Already flagging gelatin for you" on a vegetarian was followed by a
      // profile card reading "none set". Mirrors the wording the removal side
      // already uses for the same situation.
      const dietCovered = new Set(plan.coveredByDiet || []);
      const byDiet = plan.alreadyActive.filter((r) => dietCovered.has(r)).map(ruleLabel);
      const byUser = plan.alreadyActive.filter((r) => !dietCovered.has(r)).map(ruleLabel);
      // Named the same way the REMOVAL side names it (see plan.refused's
      // `heldBy` below): the diet word is dropped entirely when we don't have
      // it, rather than substituted, which is what produced "Your your diet".
      // base_diet through the shared label map — the same source the profile
      // card reads. `profile_label`/`diet` are not populated on this path, and
      // reading them printed the sentence with the diet name missing (seen
      // live twice, in B33 and again in B37).
      const dietName = BASE_DIET_LABELS[user?.base_diet] || user.profile_label || user.diet || '';
      if (byUser.length) {
        parts.push(plan.added.length
          ? `(Already flagging ${byUser.join(', ')}.)`
          : `Already flagging ${byUser.join(', ')} for you — nothing to change`);
      }
      if (byDiet.length) {
        // B37 (2026-09-17) — "I eat chicken" from a vegan is a CONTRADICTION,
        // not a request to add a rule.
        //
        // Live: "I'm vegan" then "I eat chicken" answered "Already flagging
        // meat stock for you — nothing to change" (and, after the B33 fix,
        // "Your profile already covers meat stock"). Three things wrong: it
        // never asks which statement is right, it names "meat stock" when the
        // user said chicken, and it reads as a reply about a rule when the
        // user was talking about their diet.
        //
        // Fires only on the eating phrasing, so an ordinary "flag gelatin for
        // me" from a vegetarian keeps B33's wording. Nothing is written either
        // way — the stricter diet survives untouched, which is why this was
        // only ever a trust problem and never a safety one.
        const saysTheyEatIt = /\bi\s+(?:eat|can eat|do eat|still eat)\b/i.test(text || '');
        parts.push(saysTheyEatIt
          ? `You're set as ${dietName || 'your current diet'}, and that doesn't include ${byDiet.join(', ')}.`
            + ` I haven't changed anything. Which is right — should I keep you as ${dietName || 'you are'},`
            + ` or would you like to change your diet? Say "change my diet" and I'll show you the options.`
          : `Your${dietName ? ` ${dietName}` : ''} profile already covers ${byDiet.join(', ')}`
            + `, so there's nothing to add — I'll keep flagging it either way.`);
      }
    }
  }

  // Two changes in one message, and the parser can only carry one (it is
  // single-action by construction — see looksMixedEdit). Say which half did
  // not happen. Before this the other half vanished in silence and the reply
  // read as complete success, so a user who typed "add sesame and remove
  // peanut" was told "Done — peanut unflagged" and reasonably believed sesame
  // was now flagged (live, 3/3, 2026-09-14).
  //
  // Only fires when exactly ONE bucket came back, so a message the parser DID
  // handle in full never picks up this line.
  // B27 (2026-09-17) — the condition used to be an exclusive-or on the two
  // buckets, which cannot fire when the parser filled NEITHER. Live:
  // "add peanut, remove peanut" on a vegetarian returned only "peanut isn't on
  // your list — nothing is flagging that right now", and the add half was
  // never mentioned. That sentence lands in `refused`, leaving flag AND unflag
  // empty, so the exclusive-or was false and this line was skipped.
  //
  // Now it fires whenever the message looked like two changes and the parser
  // did NOT carry both of them through. A message genuinely handled in full
  // (both buckets non-empty) still never picks the line up, which is the
  // property the original condition was protecting.
  const didFlag = edit.flag.length > 0;
  const didUnflag = edit.unflag.length > 0;
  if (looksMixedEdit(text) && !(didFlag && didUnflag)) {
    const missing = !didFlag ? 'the one to add' : 'the one to remove';
    parts.push(
      `That looked like two changes in one message and I can only do one at a time — I haven't done ${missing}. `
      + `Send it on its own and I'll apply it, like "flag sesame" or "stop flagging peanut".`
    );
  }

  if (edit.refused.length) {
    // `refused` is the PARSER's judgement, and it was being printed as fact.
    // A plain vegetarian asking to stop flagging sesame was told "I'll keep
    // flagging sesame — that's a core rule for your profile" when sesame is
    // not one of vegetarian's 21 triggers and nothing was flagging it at all
    // (live, 2/2, 2026-09-14). Someone with a sesame allergy could read that
    // as confirmation they are covered, which is the opposite of true.
    //
    // isRestricted is the code that actually owns the question, so ask it
    // before making a claim about the user's own rules.
    const stillOn = edit.refused.filter((r) => isRestricted(user, parseRuleId(r).id));
    const neverOn = edit.refused.filter((r) => !isRestricted(user, parseRuleId(r).id));
    if (stillOn.length) {
      parts.push(`I'll keep flagging ${stillOn.map(ruleLabel).join(', ')} — that's a core rule for your profile, not something I can turn off by chat`);
    }
    if (neverOn.length) {
      const names = neverOn.map(ruleLabel).join(', ');
      parts.push(`${names} ${neverOn.length > 1 ? "aren't" : "isn't"} on your list — nothing is flagging ${neverOn.length > 1 ? 'those' : 'that'} right now. Say "flag ${ruleLabel(neverOn[0])}" if you'd like me to.`);
    }
  }

  // An edit naming a food we have no rule for must SAY SO. Staying silent
  // meant the user believed they'd told us about an allergy we had in
  // fact discarded (profiling audit, 2026-07-24).
  if (edit.unresolved.length) {
    const named = edit.unresolved.map((t) => `"${t}"`).join(', ');
    // The list is DERIVED (flaggableRestrictions) rather than written out:
    // untrackable_terms exists to tell us what to add next, and a hardcoded
    // list would start denying a food the moment someone acts on it.
    const canFlag = flaggableRestrictions();
    const canFlagList = `${canFlag.slice(0, -1).join(', ')} and ${canFlag.at(-1)}`;
    parts.push(`I can't track ${named} yet — so I don't want to promise I'll catch it\n\nRight now I can flag ${canFlagList}. Tell me any of those and I'll watch for them on every scan.`);
  }

  // Per-rule rows (migration 019). `untrackable` is the one that names a word
  // the user typed rather than a rule id — it is what tells us which foods to
  // add to the watchlist next, and it is sanitized inside logProfileEdit.
  logProfileEdit(env, waitCtx, phone, source, {
    flagged: plannedAdded,
    already_active: plannedAlready,
    refused: edit.refused,
    untrackable: edit.unresolved,
  });

  // One event per outcome, most significant first.
  if (flagged.length || edit.unflag.length) track('profile_edit_conversational');
  else if (edit.refused.length) track('profile_edit_refused');
  else if (edit.unresolved.length) track('profile_edit_untrackable');
  else track('profile_edit_noop');

  // ENTRY POINT 2 for the tradition ask — the TYPED path ("I don't eat
  // potato"). Same strength as flagging through the picker: the user has
  // stated something about themselves, so nothing is inferred. Fires only on
  // rules that genuinely imply a tradition (TRADITION_TRIGGER_TAGS —
  // mushroom and honey are excluded, being far more often a dislike or
  // veganism), and only on a rule that was actually ADDED this turn.
  //
  // Sent AFTER the confirmation above, so the reply to what they asked for
  // always lands first. It never blocks that reply: sendTraditionAsk returns
  // false rather than throwing if anything is off.
  //
  // One follow-up at most, chosen in one place (sendFollowUpAfterRuleEdit):
  // the "may contain" question outranks the tradition one, which still has
  // its scan-time backup (next-ask.js). The confirmation above rides along in
  // the same message. allowDietChain stays false — the typed path never sent
  // the chained diet question and this change doesn't start.
  const traditionTag = plannedAdded
    .map((rule) => parseRuleId(rule).id)
    .find((id) => flagSuggestsTradition(id));
  await sendFollowUpAfterRuleEdit({
    phone, user, env, waitCtx,
    confirmText: parts.join('\n\n'),
    addedRuleIds: [...plannedAdded, ...plannedAlready],
    source: 'conversational_edit',
    traditionTag,
    allowDietChain: false,
  });
  return true;
}

// Apply a self-declared diet statement AND whatever else the same message
// carried. The diet parser only understands diet words and "allergic to X"
// clauses; an unflag ("I'm vegan now, remove peanut") or an indirect flag
// ("I'm vegan now, dairy makes me sick") is invisible to it, and returning
// straight after the diet write silently discarded that half of the message
// (live, 2026-07-27 — fixed in handleCommand then, but the diet-SWITCH
// confirmation replayed the stored text through resolveDietPickFreeText alone
// and kept dropping it; one function now, used by both).
//
// The edit parser only gets a turn when the diet parser consumed NO
// restriction clause of its own — otherwise "vegetarian, allergic to peanuts",
// which it handles in full, would produce a duplicate second reply.
export async function applyDietStatement({ phone, trimmed, user, env, waitCtx, track = () => {} }) {
  const preview = parseDietAndAllergiesLocally(trimmed);
  const handled = await resolveDietPickFreeText({ phone, trimmed, user, env, waitCtx });
  if (!handled) return false;

  const dietParserTookRestrictions = preview.resolvedAllergyTags.length > 0
    || preview.resolvedCategories.length > 0
    || preview.unresolvedAllergyTerms.length > 0;
  if (!dietParserTookRestrictions && shouldTryProfileEdit(trimmed)) {
    await applyConversationalEdit({ phone, user, text: trimmed, env, track, waitCtx });
  }
  return true;
}

// Shared by the initial "change my allergies" bare-phrase handler
// (commands.js) and the "want to remove another?" follow-up below — same
// picker either way. Skips the list-menu widget entirely when there's
// exactly one allergy flagged (nothing to pick between — just applies it),
// shows the full list when there's more than one, and says so when there's
// none. No extra Yes/Cancel confirmation on top — live feedback (twice):
// picking a specific allergy from ITS OWN dedicated list, or from the
// generic "Remove a rule" picker, IS the deliberate act; a second
// confirmation step after that was redundant friction, not safety.
// One send path for both pickers. `auto` marks the UNPROMPTED offer (the
// removal loop) — it gets a much shorter TTL, because the user never asked a
// question and their next message is far more likely to be something else
// entirely (see pending.js's TTL table).
async function sendRulePicker(phone, user, picker, env, { auto = false } = {}) {
  const rec = serializePending({
    need: 'rule_remove_pick', intent: { journey: 'food', params: {} }, choices: picker.tags, auto,
  });
  if (!rec) return;
  await updateUser(phone, { pending_action: rec }, env);
  user.pending_action = rec;
  await sendList(phone, picker.body, picker.buttonLabel, picker.rows, env,
    rulePickerFallbackText(picker));
}

// Bulk clear gets the one confirmation step in this whole flow. Two reasons a
// single tap doesn't: it's several rules at once (so a mis-tap costs more than
// one undo), and clearing an allergy stored as a CATEGORY also drops its
// cross_contamination coverage — "may contain peanuts" goes from a hard ❌ back
// to fine. That consequence is invisible in the rule's name, so it gets said
// out loud here rather than discovered on a later scan.
// `rules` defaults to the allergy-tier subset (the typed "clear all my
// allergies"), but the picker's own Clear-all row passes the rules IT
// showed — a row inside a list must act on that list, not on a differently
// filtered one the user can't see.
export async function armClearAllergiesConfirmation(phone, user, env, rules = null) {
  const list = (rules && rules.length ? rules : allergyRules(user));
  if (!list.length) {
    await sendMessage(phone, `You don't have any rules to clear`, env);
    return;
  }
  const rec = serializePending({
    need: 'rule_clear_confirm', intent: { journey: 'food', params: {} }, choices: list,
  });
  if (!rec) return;
  await updateUser(phone, { pending_action: rec }, env);
  user.pending_action = rec;
  await sendButtons(
    phone,
    `Clear all ${list.length} of these rules?\n\n${list.map((r) => `• ${ruleTitle(r)}`).join('\n')}\n\n`
    + `I'll stop flagging these, including "may contain" warnings for any allergies. Your diet stays as it is.`,
    [
      { id: 'YES', title: 'Yes, clear them' },
      { id: 'cancel', title: 'Cancel' },
    ],
    env
  );
}

// Same shape as presentAllergyRemovePicker above, but over the FULL
// removable-rule set (allergy AND non-allergy) — shared by commands.js's
// generic "Remove ingredient" button and the "want to remove another?"
// follow-up below, so both entry points show the exact same remaining list.
export async function presentRemovableRulesPicker(phone, user, env, waitCtx, { auto = false } = {}) {
  const picker = buildRemovableRulesPicker(user, { offerDone: auto });
  if (!picker.tags.length) {
    await sendMessage(phone, `You don't have any rules I can turn off right now`, env);
    return;
  }
  // Applying a single remaining rule outright is right when the user OPENED
  // this picker (they asked to remove something and there's only one thing to
  // remove), and wrong for the unprompted follow-up offer — there, nothing has
  // been chosen yet, so it falls through to the list/Yes-No path instead.
  if (picker.tags.length === 1 && !auto) {
    await applyUnflag(phone, user, picker.tags[0], env, { waitCtx, source: 'picker' });
    return;
  }
  await sendRulePicker(phone, user, picker, env, { auto });
}

// ── Handlers ────────────────────────────────────────────────────────────────

async function resolveDeleteConfirm({ phone, text, messageType, user, env, track }) {
  // B31 (2026-09-17) — only a clear yes/no claims this reply.
  //
  // Before this, ANY message arriving while the confirmation was armed was
  // treated as a decline: the confirmation cancelled and the message itself
  // was thrown away. Live, the worst case — "I am allergic to sesame" typed
  // while this was open answered "Deletion cancelled — you're still family." and the allergy was never
  // added and never mentioned, leaving the user believing it was flagged.
  // A PHOTO fared worse still: the user got the cancellation line and nothing
  // else, no verdict at all, which is the whole product failing on a message
  // that was never an answer to this question.
  //
  // `resolveDietSwitchConfirm` and `resolveRuleClearConfirm` already worked
  // this way; this is their rule, applied to the two that missed it. Falling
  // through leaves the confirmation ARMED, so the question is still on the
  // table and the user's real message gets handled on its own terms.
  //
  // 'cancel' is the Cancel button's own id and is not a word classifyYesNo
  // treats as "no", so it needs naming explicitly — same as the diet-switch
  // resolver does.
  if (messageType !== 'text') return false;
  const trimmedAnswer = text.trim();
  const answer = trimmedAnswer.toLowerCase() === 'cancel' ? 'no'
    : (trimmedAnswer.toUpperCase() === 'YES' ? 'yes' : classifyYesNo(trimmedAnswer));
  if (!answer) return false;
  track('delete_confirm');
  await updateUser(phone, { pending_action: null }, env);
  user.pending_action = null;
  if (answer === 'yes') {
    // The goodbye is sent ONLY on a confirmed delete. It used to go out
    // regardless, so a failed Supabase DELETE told the user their account and
    // all their data were gone while the row was still there — the worst
    // possible thing to be wrong about on this particular message
    // (docs/SPEC_BUG_FIXES_2026-09-14.md §1).
    const deleted = await deleteUser(phone, env);
    if (!deleted) {
      await sendMessage(phone, "Something went wrong on my end — your account has NOT been deleted. Please try again in a moment.", env);
      return true;
    }
    await sendMessage(phone, "You've been removed from the family. Take care.", env);
  } else {
    await sendMessage(phone, "Deletion cancelled — you're still family.", env);
  }
  return true;
}

async function resolveResetConfirm({ phone, text, messageType, user, env, track }) {
  // B31 (2026-09-17) — only a clear yes/no claims this reply.
  //
  // Before this, ANY message arriving while the confirmation was armed was
  // treated as a decline: the confirmation cancelled and the message itself
  // was thrown away. Live, the worst case — "I am allergic to sesame" typed
  // while this was open answered "Reset cancelled — your profile is unchanged." and the allergy was never
  // added and never mentioned, leaving the user believing it was flagged.
  // A PHOTO fared worse still: the user got the cancellation line and nothing
  // else, no verdict at all, which is the whole product failing on a message
  // that was never an answer to this question.
  //
  // `resolveDietSwitchConfirm` and `resolveRuleClearConfirm` already worked
  // this way; this is their rule, applied to the two that missed it. Falling
  // through leaves the confirmation ARMED, so the question is still on the
  // table and the user's real message gets handled on its own terms.
  //
  // 'cancel' is the Cancel button's own id and is not a word classifyYesNo
  // treats as "no", so it needs naming explicitly — same as the diet-switch
  // resolver does.
  if (messageType !== 'text') return false;
  const trimmedAnswer = text.trim();
  const answer = trimmedAnswer.toLowerCase() === 'cancel' ? 'no'
    : (trimmedAnswer.toUpperCase() === 'YES' ? 'yes' : classifyYesNo(trimmedAnswer));
  if (!answer) return false;
  track('reset_confirm');
  await updateUser(phone, { pending_action: null }, env);
  user.pending_action = null;
  if (answer === 'yes') {
    await updateUser(phone, {
      base_diet: 'vegetarian',
      religious_overlay: null,
      ...planResetRules(user).fields,
      declined_asks: [],
      // Back to TRUE disclosure mode — a reset user re-earns the P1-39
      // diet ask, same as a brand-new user, rather than silently carrying
      // an "already asked" marker across the reset.
      diet_ask_sent_at: null,
    }, env);
    // The ask ledger is part of the same clean slate, written separately so
    // it can never fail the reset itself (see saveLedger). Leaving it would
    // carry every backoff window and retirement across the reset, so a user
    // who reset precisely BECAUSE their profile was wrong would find the app
    // had quietly stopped offering to fix it.
    await saveLedger(updateUser, phone, {}, env);
    // 2026-07-25: "reset" is now a genuine clean slate — scan_history isn't
    // touched by ON DELETE CASCADE the way it is on full account deletion
    // (that only fires on deleteUser), so a reset alone used to leave every
    // past scan sitting there. Also drop the "why" snapshot — leaving it in
    // place caused a real bug: a later "why" recomputed against the STALE
    // pre-reset profile stored in the snapshot (e.g. a since-cleared Jain
    // restriction reappearing), not the user's actual current profile.
    // Nothing scanned since the reset, so there's nothing for "why" to
    // meaningfully explain anyway — it should say so, not resurrect old data.
    await deleteScanHistory(env, phone);
    await deleteWhySnapshots(env, phone);
    // Same clean-slate reasoning as the why snapshots just above: an "Undo"
    // button sent before the reset must not be able to resurrect rules onto
    // the freshly-cleared profile.
    await deleteRuleUndos(env, phone);
    // select_sessions and pending_photos, for the same reason the undo rows
    // above are cleared: a link or a held photo issued BEFORE the reset must
    // not be able to write to the profile the user just cleared.
    //
    // Verified live 2026-09-14: a /select link from before a reset was POSTed
    // after it and set Diet: Vegetarian + Tradition: Jain on the freshly-reset
    // profile, announcing "All set. You're Jain now" as though the user had
    // done it. Same shape as the deletion leak in
    // docs/SPEC_BUG_FIXES_2026-09-14.md §3 — reset was simply missing two of
    // the four tables deleteUser now clears.
    await deleteSessionsForPhone(env, phone);
    await deletePendingPhoto(env, phone);
    await sendMessage(phone, "Done — your profile and scan history are back to a clean slate. Scan a label or tell me what you follow whenever you're ready.", env);
  } else {
    await sendMessage(phone, "Reset cancelled — your profile is unchanged.", env);
  }
  return true;
}

// Called from applyUnflag after ANY tag is removed (any entry point) —
// no-ops if nothing removable remains. Uses the FULL removable-rule set
// (allergy AND non-allergy), not just allergy tier — live bug (2026-07-27):
// naming only the allergy-tier remainder here silently dropped a still-
// active non-allergy rule (e.g. a Jain variance-point tag) from the nudge
// entirely, even though it was right there in the picker that led here.
//
// Live feedback (2026-07-27): with 2+ still removable, a Yes/No gate before
// the picklist was an extra round-trip for no reason — if the user doesn't
// want to remove anything else, they just leave the list alone, same as any
// other picklist in the app. So 2+ goes straight to the picklist now, no
// Yes/No first. Exactly one left still asks a plain yes/no naming that one
// tag — a list with a single row is pointless, and presentRemovableRulesPicker's
// single-tag path applies it immediately, which would be wrong for an
// unprompted OFFER (the user hasn't chosen to remove it yet).
async function maybeOfferAnotherRule(phone, user, env, waitCtx) {
  const remaining = removableRules(user);
  if (!remaining.length) return;

  // Never talk over a question already on the table. This offer is
  // UNPROMPTED, and it writes pending_action wholesale — so a conversational
  // "remove peanut" sent while some other ask was open (a city ask, a food
  // follow-up) used to discard that ask silently and leave the user answering
  // a question the app had forgotten. A rule_remove_* pending is ours to
  // replace; anything else outranks an offer nobody asked for.
  const open = readPending(user.pending_action);
  if (open && !open.need.startsWith('rule_remove')) return;

  if (remaining.length >= 2) {
    await presentRemovableRulesPicker(phone, user, env, waitCtx, { auto: true });
    return;
  }

  const rec = serializePending({
    need: 'rule_remove_more', intent: { journey: 'food', params: {} },
  });
  await updateUser(phone, { pending_action: rec }, env);
  user.pending_action = rec || null;
  await sendButtons(
    phone,
    `Want to remove another allergy/ingredient? You still have: ${ruleTitle(remaining[0])}`,
    [
      { id: 'YES', title: 'Yes' },
      { id: 'NO', title: 'No, I\'m done' },
    ],
    env
  );
}

// Same swallow-the-next-message bug class as rule_remove_more (2026-07-27):
// this fires reactively off the user's OWN spontaneous diet statement, but
// their VERY NEXT message could still be something unrelated ("add peanut
// allergy") — treating any non-"YES" text as an implicit decline discarded
// it silently. Only a clear yes/no claims the reply now; anything else
// falls through to normal dispatch, leaving the switch offer armed.
async function resolveDietSwitchConfirm({ phone, text, messageType, user, env, track, pending }) {
  if (messageType !== 'text') return false;
  const trimmed = text.trim();
  // 'cancel' is the "Keep current" button's own id (armDietSwitchConfirmation
  // below) — not a word classifyYesNo recognizes as "no" on its own, so it
  // needs its own explicit check alongside the general recognizer.
  const answer = trimmed.toLowerCase() === 'cancel' ? 'no' : classifyYesNo(trimmed);
  if (!answer) return false;
  track('diet_switch_confirm');
  await updateUser(phone, { pending_action: null }, env);
  user.pending_action = null;
  if (answer === 'yes') {
    // applyDietStatement, not resolveDietPickFreeText directly: the stored
    // text is the user's ORIGINAL message, which can carry an edit the diet
    // parser cannot see ("I'm vegan now, remove peanut"). Replaying it through
    // the diet parser alone dropped that half silently — including an indirect
    // FLAG ("I'm vegan now, dairy makes me sick"), i.e. a declared restriction
    // we'd never enforce (2026-07-27).
    await applyDietStatement({ phone, trimmed: pending.text, user, env, track });
  } else {
    await sendMessage(phone, `No changes — sticking with what you had.`, env);
  }
  return true;
}

// Match a reply against the rules THIS picker offered. Two ways in, both
// exact-ish and both closed over pending.choices:
//   - the row id itself (what a tap sends — row ids ARE rule ids now)
//   - the rule's own name, typed ("peanut", "gluten-free", "Peanut allergy")
// Nothing else resolves. Row numbers are gone entirely (2026-07-27): they were
// clunky to type, easy to mistype into a DIFFERENT rule, unreachable past 9
// because of the single-digit parse, and — worst — a bare digit sent for any
// unrelated reason could land on an armed picker and silently remove an
// allergy rule.
//
// An ambiguous typed name resolves to NOTHING rather than guessing. On a
// safety rule, removing the wrong one is worse than not understanding.
function matchRuleReply(reply, choices) {
  const norm = (s) => (s || '').trim().toLowerCase().replace(/[-_\s]+/g, ' ');
  const target = norm(reply);
  if (!target) return null;

  if (choices.includes(reply.trim())) return reply.trim();

  const hits = choices.filter((rule) => {
    const { id } = parseRuleId(rule);
    return [ruleTitle(rule), ruleLabel(rule), id].some((name) => norm(name) === target);
  });
  return hits.length === 1 ? hits[0] : null;
}

async function resolveRuleRemovePick({ phone, text, messageType, user, env, track, ctx: waitCtx, pending }) {
  // A list tap arrives normalized to 'text' (worker.js), so this rejects only
  // genuine non-text messages — notably an image whose CAPTION happens to name
  // a rule, which must be scanned, not treated as a picker reply.
  if (messageType !== 'text') return false;

  // The typed word too, not just the row — "done" is the obvious thing to
  // write, and it must not fall through to be answered as a food question.
  if (text.trim() === DONE_ROW_ID || /^(?:done|that'?s all|nothing else)[.!]*$/i.test(text.trim())) {
    track('rule_remove_done');
    await updateUser(phone, { pending_action: null }, env);
    user.pending_action = null;
    await sendMessage(phone, `Okay — leaving the rest as they are.`, env);
    return true;
  }

  if (text.trim() === CLEAR_ALLERGIES_ROW_ID) {
    track('rule_clear_allergies_asked');
    await armClearAllergiesConfirmation(phone, user, env, pending.choices);
    return true;
  }

  const tag = matchRuleReply(text, pending.choices);
  if (!tag) return false; // unrecognized reply — never blocks the conversation
  track('rule_remove_pick');
  await updateUser(phone, { pending_action: null }, env);
  user.pending_action = null;
  // No extra confirmation for allergy-tier tags anymore, from EITHER picker
  // — picking a row (this list, allergy-scoped OR the generic "Remove a
  // rule" list) is already the deliberate act (live feedback, twice: a
  // Yes/Cancel step after that read as pointless double-checking).
  // applyUnflag itself decides whether to offer removing another allergy —
  // uniform across every entry point, not just this one.
  await applyUnflag(phone, user, tag, env, { waitCtx, source: 'picker' });
  return true;
}

// The one confirmation step left in the removal flow — see
// armClearAllergiesConfirmation for why bulk earns one and a single tap
// doesn't. Same discipline as delete_confirm: only an explicit yes/no
// resolves it, so an unrelated next message isn't read as a decline.
async function resolveRuleClearConfirm({ phone, text, messageType, user, env, track, ctx: waitCtx, pending }) {
  if (messageType !== 'text') return false;
  const trimmed = text.trim();
  const answer = trimmed.toLowerCase() === 'cancel' ? 'no' : classifyYesNo(trimmed);
  if (!answer) return false;
  track('rule_clear_confirm');
  await updateUser(phone, { pending_action: null }, env);
  user.pending_action = null;
  if (answer !== 'yes') {
    await sendMessage(phone, `No changes — your allergy rules are as they were.`, env);
    return true;
  }
  // The rules stored at ARM time, not a fresh list: the user confirmed the
  // set they were shown, and anything added since is not what they agreed to.
  // applyUnflag reports per rule, so a member of the set that can't fully come
  // off still gets its honest line.
  await applyUnflag(phone, user, pending.choices, env, { waitCtx, source: 'clear_all' });
  return true;
}

// Live bug (2026-07-27): this used to treat ANY non-"YES" text as an
// implicit "no" — cleared the pending, replied "Okay, done — nothing else
// changed," and silently discarded whatever the user actually typed. Since
// this nudge fires unprompted (the user didn't ask a question, the bot
// offered), a genuinely unrelated next message ("add potato, peanut and
// sesame as restriction") got swallowed by it instead of being processed.
// Only a clear yes/no (classifyYesNo — the same tight, closed recognizer
// used elsewhere) resolves here; anything else returns false and falls
// through to normal dispatch UNCHANGED, leaving the pending armed so a
// later bare "yes" can still land it (same discipline resolveRuleRemovePick
// already uses for an unrecognized list reply).
async function resolveRuleRemoveMore({ phone, text, messageType, user, env, track, ctx: waitCtx }) {
  if (messageType !== 'text') return false;
  const answer = classifyYesNo(text);
  if (!answer) return false;
  track('rule_remove_more');
  await updateUser(phone, { pending_action: null }, env);
  user.pending_action = null;
  if (answer === 'yes') {
    await presentRemovableRulesPicker(phone, user, env, waitCtx);
  } else {
    await sendMessage(phone, `Okay, done — nothing else changed.`, env);
  }
  return true;
}

// The typed reply to the merged verdict message's diet ask (onboarding
// redesign item 2+3, 2026-07-24) — "vegetarian, allergic to peanuts and
// sesame" in one message, no picker tap required. Dictionary-first via
// parseDietAndAllergiesLocally (free, instant, zero hallucination risk),
// Claude only for whatever's left over (resolveUnresolvedAllergyTerms), and
// whatever's STILL unresolved after both gets named back to the user rather
// than silently dropped or guessed — the exact failure shape this session's
// profiling audit found and fixed elsewhere, not reintroduced here.
// Exported (2026-07-25) — reused by commands.js for a SPONTANEOUS diet
// statement ("im vegetarian" with no diet_pick pending at all), not just as
// a reply to the diet_pick ask. Same dictionary-first diet+allergy parsing
// either way; the caller decides when it's appropriate to invoke this.
export async function resolveDietPickFreeText({ phone, trimmed, user, env, waitCtx }) {
  const {
    diet, resolvedAllergyTags, resolvedCategories, unresolvedAllergyTerms,
  } = parseDietAndAllergiesLocally(trimmed);

  // Nothing in this message matched a diet word OR an "allergic to..."
  // signal at all — not a reply to this pending, let it fall through to
  // normal routing (it might be an unrelated question).
  if (!diet && resolvedAllergyTags.length === 0 && resolvedCategories.length === 0
      && unresolvedAllergyTerms.length === 0) {
    return false;
  }

  let residueTags = [];
  let finalUnresolved = unresolvedAllergyTerms;
  if (unresolvedAllergyTerms.length > 0) {
    const residue = await resolveUnresolvedAllergyTerms(unresolvedAllergyTerms, env);
    residueTags = residue.filter((r) => r.tag).map((r) => r.tag);
    finalUnresolved = residue.filter((r) => !r.tag).map((r) => r.term);
  }
  const allAllergyTags = [...new Set([...resolvedAllergyTags, ...residueTags])];

  const fields = { pending_action: null };
  if (diet) {
    // B44 — the free-text path ("I am Jain") writes the same way the picker
    // does, so it needs the same rule: a tradition never loosens the base.
    fields.base_diet = baseDietForPick(user, diet);
    // Keep any non-diet-identity entry (a category-ask-confirmed allergy
    // like "Peanut allergy" also lives in confirmed_profiles — see
    // category-ask.js's ROW_ACTIONS), but REPLACE whatever diet identity
    // was there before (2026-07-25 fix — a real live bug: switching Vegan
    // → Vegetarian via "im vegetarian" left 'vegan' still sitting in
    // confirmed_profiles alongside the new 'vegetarian' entry, so verdicts
    // kept flagging dairy as a Vegan violation even after the switch,
    // because BOTH restrictions were active at once). The naive merge-only
    // fix from earlier today solved the "don't erase an unrelated allergy"
    // problem but reintroduced this one — a diet SWITCH has to actually
    // replace the old diet, not just add the new one alongside it.
    const existingConfirmed = Array.isArray(user.confirmed_profiles) ? user.confirmed_profiles : [];
    const nonDietEntries = existingConfirmed.filter((c) => !DIET_IDENTITY_KEYS.includes(c));
    if (diet.religious_overlay) {
      fields.religious_overlay = diet.religious_overlay;
      fields.confirmed_profiles = nonDietEntries;
    } else {
      // Explicitly clear any prior overlay too — switching to a plain,
      // overlay-less diet (e.g. Jain → Vegetarian) must actually drop Jain,
      // not just leave it stacked underneath the new base_diet.
      fields.religious_overlay = null;
      // base_diet alone never signals confirmation to effectiveRestrictions
      // (its DB default is 'vegetarian' regardless) — confirmed_profiles
      // still needs the new pick written to actually leave disclosure mode.
      fields.confirmed_profiles = [...new Set([...nonDietEntries, diet.base_diet])];
    }
  }
  // planAddRules (profile-edit.js) rather than a hand-rolled append: it
  // dedupes, and it routes a CATEGORY-level term ("allergic to gluten",
  // "allergic to dairy") into confirmed_profiles — the same field tapping
  // "Gluten-free" writes — instead of dropping it, which is what happened
  // before 2026-07-27 since no single tag expresses either word. Evaluated
  // against the post-diet-write user so the category confirm sees the diet
  // identity this same message just set.
  const ruleIds = [...allAllergyTags, ...resolvedCategories.map(categoryRuleId)];
  // B46, same reasoning as applyConversationalEdit — and this is the path most
  // first-time allergies actually arrive through ("vegetarian, allergic to
  // peanuts and sesame"), so leaving it out would fix the rarer half only.
  if (ruleIds.length > 0 && !user.allergy_hint_shown_at) {
    fields.allergy_hint_shown_at = new Date().toISOString();
  }
  let namedRules = [];
  let editLog = { untrackable: finalUnresolved };
  if (ruleIds.length > 0) {
    const plan = planAddRules({ ...user, ...fields }, ruleIds, 'diet_pick_freetext');
    Object.assign(fields, plan.fields);
    // Everything the user named, whether or not it was already in force —
    // confirming back only the NEW ones would read as having ignored the rest.
    namedRules = [...plan.added, ...plan.alreadyActive];
    editLog = { flagged: plan.added, already_active: plan.alreadyActive, untrackable: finalUnresolved };
  }
  // This path is how most allergies are first declared ("vegetarian, allergic
  // to peanuts and sesame"), so it needs the same per-rule visibility as the
  // conversational one — and finalUnresolved here is the richest source of
  // "which foods do people name that we can't track" in the whole app.
  logProfileEdit(env, waitCtx, phone, 'diet_pick', editLog);
  // Checked before the confirmation goes out. This is the exact path caught
  // live on 2026-09-14: "I am vegan" answered "Got it — you're set as Vegan"
  // while the PATCH 504'd, and "my profile" a moment later said "You haven't
  // set a diet yet" (docs/SPEC_BUG_FIXES_2026-09-14.md §1). It is also the
  // path most first-time allergies arrive through, so a silent loss here is
  // the costliest of the three.
  const { ok: dietWriteOk } = await updateUser(phone, fields, env);
  if (!dietWriteOk) {
    // `true` = handled. The function's success path returns true and callers
    // treat a falsy result as "not mine, keep routing" — returning undefined
    // here would send the failure line AND let the message fall through to
    // another handler, so the user would get two replies to one message.
    await sendMessage(phone, PROFILE_WRITE_FAILED, env);
    return true;
  }
  // Keep the in-memory user in step, not just pending_action: applyDietStatement
  // may hand this same object to the edit parser immediately afterwards, and a
  // stale base_diet/confirmed_profiles there would have planUnflag judge
  // "still flagged?" against the diet the user just LEFT.
  Object.assign(user, fields);

  const parts = [];
  if (diet) parts.push(`you're set as ${diet.label}`);
  if (namedRules.length > 0) {
    parts.push(`I'll flag ${namedRules.map(ruleLabel).join(', ')}`);
  }

  let confirmMsg;
  if (parts.length > 0) {
    confirmMsg = `Got it — ${parts.join(' and ')}.`;
    if (finalUnresolved.length > 0) {
      const named = finalUnresolved.map((t) => `"${t}"`).join(', ');
      confirmMsg += `\n\nDidn't catch ${named} though — if that's something to avoid, just tell me again, like "also flag ${finalUnresolved[0]}".`;
    }
  } else {
    // Something was clearly attempted (an "allergic to..." signal fired)
    // but nothing — not even with Claude's help — could be placed. Say so
    // plainly rather than a "Got it" for something that wasn't gotten.
    const named = finalUnresolved.map((t) => `"${t}"`).join(', ');
    confirmMsg = `I didn't recognize ${named} — if that's something to avoid, just tell me again, like "flag ${finalUnresolved[0]} for me", and I'll try to place it.`;
  }
  // Only a real DIET answers the diet question. This path also accepts
  // allergy-only replies ("allergic to peanuts") and unresolvable ones, and
  // 'accepted' is terminal — recording it for either would retire the diet
  // ask for a user who never told us a diet, reintroducing the exact
  // permanent-silence bug this key was created to fix.
  if (diet) {
    await saveLedger(updateUser, phone, recordOutcome(loadLedger(user), DIET_ASK_KEY, 'accepted'), env);
  }
  logAsk(env, waitCtx, phone, 'diet_pick', 'accepted');

  // The other half of the profile (2026-08-14) — see offerAllergyForm. Only
  // after a real DIET, and only when this same message did not already name
  // allergies (namedRules), which is the case where they have just answered
  // the question we would be about to ask. The "may contain" question
  // outranks it (sendFollowUpAfterRuleEdit) — and can only fire when
  // allergies WERE named, so the two never actually compete here.
  await sendFollowUpAfterRuleEdit({
    phone, user, env, waitCtx,
    confirmText: confirmMsg,
    addedRuleIds: namedRules,
    source: 'diet_pick',
    allowDietChain: false,
    allowAllergyForm: !!diet && namedRules.length === 0,
  });

  return true;
}

async function resolveDietPick({ phone, trimmed, messageType, user, env, ctx: waitCtx, track }) {
  // A photo isn't an answer to this pending — fall through to the normal
  // image-scan path. Button/list taps normalize to messageType 'text'
  // upstream (worker.js), so this only excludes genuine photos.
  if (messageType !== 'text') return false;

  const norm = trimmed.toLowerCase();
  if (norm === '8' || /^skip/.test(norm)) {
    await updateUser(phone, { pending_action: null }, env);
    user.pending_action = null;
    await sendMessage(phone, "No worries — I'll keep learning as you scan", env);
    // 'soft', NOT 'declined' (2026-07-28). "Skip for now" is what the row
    // literally says, and `declined` is terminal — recording it there would
    // retire the diet question on one tap, which is the behaviour this whole
    // change exists to remove. Two skips still retire it (MAX_SOFT), so a
    // user who keeps saying no is still heard; they just have to say it
    // twice. The analytics event below keeps its own name.
    await saveLedger(updateUser, phone, recordOutcome(loadLedger(user), DIET_ASK_KEY, 'soft'), env);
    logAsk(env, waitCtx, phone, 'diet_pick', 'declined');
    return true;
  }

  // The LEGACY digit branch was REMOVED 2026-09-17, and with it ~75 lines
  // that were a SECOND copy of the diet write. It existed only for a
  // diet_pick armed before the 2026-07-27 de-numbering (24h TTL) — a window
  // that shut seven weeks ago. Its own comment recorded that the typed path
  // "resolves all six titles to exactly the diets these digits produce
  // (verified before the change)", so deleting it changes no outcome.
  //
  // Worth more than the line count: two write paths for one action is what
  // made B44 a three-place fix. One path now.
  return resolveDietPickFreeText({ phone, trimmed, user, env, waitCtx });
}

// A profile ask ("want me to always flag peanut?") fires UNPROMPTED off a
// scan and then sits for 24h. The user's next message is very often not an
// answer to it — and when that message is a QUESTION, it never is.
//
// Live bug (2026-07-27): with a peanut category ask armed, "can i eat peanut
// butter?" was handed to the interpreter, which called it `unclear` rather
// than `unrelated` — the topics match, after all — so the app re-asked "Are
// you sure? I can flag peanut for you" and the user's actual question went
// unanswered. The escape hatch already existed (`unrelated` clears the
// pending and falls through); the model just judged wrong on a case where
// topical similarity is high and answer-ness is nil.
//
// Same heuristic shouldTryProfileEdit already uses, and for the same reason:
// "a message whose primary act is a QUESTION goes to the food journey".
// Cheaper too — it skips the interpreter call entirely.
//
// Clearing rather than leaving it armed matches the `unrelated` branch: the
// ask can re-fire on a later scan (flag_hits persist and nothing is added to
// declined_asks), so nothing is lost, and the question can't be swallowed a
// second time.
function isQuestionNotAnswer(trimmed) {
  return /\?\s*$/.test(trimmed || '');
}

async function resolveCategoryPickReply({ phone, trimmed, messageType, user, env, ctx: waitCtx, track, pending }) {
  // B48 (2026-09-17, 3/3): a fresh ingredients paste arriving while this ask
  // was armed came back as "Got it — I'll leave that alone" and NOTHING else.
  // The label was never scanned, and the decline branch below writes
  // declined_asks plus the ledger, so the offer was retired for good — a
  // following `barley malt, wheat flour, salt` then returned a bare ✅ with no
  // gluten offer at all. The user was opted out of a rule they never declined,
  // by a message that was not an answer.
  //
  // The interpreter further down has exactly the right branch for this
  // (`decision === 'unrelated'` clears the pending and falls through); it was
  // simply calling a label a DECLINE instead. This check runs before any of
  // that, on the same principle as B53: a pasted label is data, never a reply.
  //
  // Returning false leaves the pending ARMED, so the question stays on the
  // table and the user's real answer still resolves later — the same shape as
  // the sibling resolveCategoryWhichPickReply, which has always been immune
  // because it returns false on anything that is not a clear yes/no.
  if (messageType === 'text' && looksLikeIngredientList(trimmed)) return false;
  // Membership, not index arithmetic (2026-07-27): a row id IS its title
  // now, so a tap and a typed name arrive as the same token and both resolve
  // here with no model call. Matched case- and punctuation-insensitively
  // against the choices THIS pending stored, so a mid-flight wording change
  // can't shift what a stale record thinks was offered.
  //
  // The bare-digit shortcut was REMOVED 2026-09-17. It existed only so a
  // category_pick armed before the 2026-07-27 de-numbering — 24h TTL — still
  // resolved; that window shut seven weeks ago. What it left behind was the
  // exact risk CLAUDE.md warns about in the same breath: "a bare digit sent
  // for an unrelated reason could resolve against an armed picker", and this
  // picker's rows SET ALLERGY RULES. Ambiguity resolves to NOTHING rather
  // than a guess: on a safety rule, doing nothing beats doing the wrong thing.
  const norm = (s) => (s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const target = norm(trimmed);
  const label0 = pending.choices.find((c) => norm(c) === target) || null;
  let label = label0;
  if (!label) {
    // A reply that uniquely PREFIXES one row ("peanut" for "Peanut allergy",
    // "none" for "None — just this ingredient"). One hit resolves; two or
    // more fall through to the interpreter rather than picking a side.
    const hits = pending.choices.filter((c) => target && norm(c).startsWith(target));
    if (hits.length === 1) label = hits[0];
  }

  // Cheap deterministic yes/no pre-check (2026-07-24) — ONLY safe when
  // there are exactly 2 rows (the main confirm + "None"), the shape most
  // category asks actually have. A 3+ row ask (e.g. dairy_free: Dairy-free
  // / Lactose-free / None) makes a bare "yes" genuinely ambiguous — which
  // one? — so those always go straight to the interpreter, which reads the
  // real row labels. Skips a Claude call entirely for the common two-row
  // case's most common replies.
  if (!label && messageType === 'text' && pending.choices.length === 2) {
    const yn = classifyYesNo(trimmed);
    if (yn === 'yes') label = pending.choices[0];
    else if (yn === 'no') label = pending.choices[1];
  }

  // Off-script free-text reply ("yeah go for it", "the first one", "sounds
  // good") — interpret it against the exact question that was posed, reusing
  // buildCategoryAsk as the single source of truth (2026-07-24).
  if (!label && messageType === 'text' && isQuestionNotAnswer(trimmed)) {
    await updateUser(phone, { pending_action: null }, env);
    user.pending_action = null;
    logAsk(env, waitCtx, phone, 'category_pick', 'unrelated_question');
    return false; // falls through to normal dispatch — answer the question
  }

  // A BARE DIGIT never reaches the interpreter (2026-09-17). Removing the
  // deterministic digit shortcut above achieved nothing on its own — verified
  // live, a plain "1" still set Gluten-free — because the interpreter is
  // handed `options` with ids "1", "2", …, so a reply of "1" looks to the
  // model exactly like a valid option id and comes back as `answer id=1`.
  // The numbering was removed from the UI, not from this prompt. Refusing it
  // here is what actually closes "a bare digit sent for an unrelated reason
  // could resolve against an armed picker" — and this picker sets ALLERGY
  // RULES. A digit inside a real sentence ("flag the 1st one") is untouched:
  // only a reply that is nothing but digits is refused.
  const bareDigits = /^\d{1,3}$/.test((trimmed || '').trim());
  if (!label && !bareDigits && messageType === 'text' && trimmed) {
    const ask = buildCategoryAsk(pending.categoryId);
    // When this ask's question was folded into the verdict's "Heads up:"
    // line (pending.folded — set by next-ask.js when it decided that,
    // rendered by verdict.js, 2026-08-12), buildCategoryAsk's own body is
    // NOT what the user was shown — interpreting their reply against it
    // would feed the LLM the wrong question. The folded phrasing itself
    // (verdict.js) is reconstructed here rather than stored verbatim, since
    // it's a fixed sentence with no per-scan variation worth persisting.
    const question = pending.folded ? 'Want me to flag these for future?' : ask.body;
    const interp = await interpretPendingReply({
      question,
      options: pending.choices.map((choice, i) => ({ id: String(i + 1), label: choice })),
      reply: trimmed,
    }, env);
    // Logged distinctly from the final accepted/declined outcome below —
    // this is the "did the LLM fallback have to engage, and how did it
    // resolve" signal the classify.js-pruning decision (handoff §3.3) is
    // waiting on real prod volume to answer. A null interp (API failure)
    // logs nothing — it's not a fallback outcome, it's an outage.
    if (interp?.decision) {
      logAsk(env, waitCtx, phone, 'category_pick', `fallback_${interp.decision}`);
    }
    if (interp?.decision === 'answer') {
      label = pending.choices[Number(interp.id) - 1] || null;
    } else if (interp?.decision === 'unclear') {
      // A shorter, more direct nudge (buildCategoryReask), not the
      // original ask repeated verbatim — 2026-07-25. Buttons when the
      // 2-row shape allows it, same reasoning as the initial send below.
      const reask = buildCategoryReask(pending.categoryId);
      if (reask.buttons) {
        await sendButtons(phone, reask.body, reask.buttons, env);
      } else {
        await sendList(phone, reask.body, reask.buttonLabel, reask.rows, env, reask.fallbackText);
      }
      return true;
    } else if (interp?.decision === 'unrelated') {
      // Positive confirmation (not just absence of a match) that this reply
      // isn't answering the category ask — clear the pending now instead of
      // leaving it stranded until its 24h TTL while some other journey
      // handles the fresh topic (2026-07-25 fix for the coincidental-match
      // stale-pending risk noted in the handoff). A failed/null interpreter
      // call still falls through untouched — we're not confident enough to
      // discard state on an API error.
      await updateUser(phone, { pending_action: null }, env);
      user.pending_action = null;
    }
    // interpreter failure (null) → fall through unchanged.
  }

  const action = label ? resolveCategoryPick(pending.categoryId, label) : null;
  if (!action) return false;

  user.pending_action = null;
  if (action.decline) {
    // declined_asks is still written alongside the ledger (2026-07-27).
    // Dual-write on purpose for now: the array is the only record existing
    // users have, withLegacyDeclines reads it, and a rollback that dropped
    // the ledger must not silently un-decline everyone. It comes out in its
    // own migration once the ledger has had time to fill in.
    const declined = Array.isArray(user.declined_asks) ? user.declined_asks : [];
    await updateUser(phone, {
      pending_action: null,
      declined_asks: [...new Set([...declined, pending.categoryId])],
    }, env);
    // Separate write, always — see saveLedger. Bundled, a missing ask_state
    // column would take the decline down with it.
    await saveLedger(updateUser, phone,
      recordOutcome(loadLedger(user), pending.categoryId, 'declined'), env);
    await sendMessage(phone, `Got it — I'll leave that alone and just flag the specific ingredients`, env);
    logAsk(env, waitCtx, phone, 'category_pick', 'declined');
    return true;
  }

  // Retiring the ask on ACCEPT matters beyond bookkeeping: picking
  // "Lactose-free (certified dairy OK)" writes a lactose tag but neither a
  // confirmed_profiles entry nor a declined_asks one, so findTriggeredCategory
  // had nothing to suppress dairy_free with and re-asked on the next
  // qualifying scan indefinitely. The ledger closes that generically — an
  // answered ask is answered, whatever shape the answer happened to write.
  const fields = { pending_action: null };
  const acceptLedger = recordOutcome(loadLedger(user), pending.categoryId, 'accepted');
  if (action.base_diet) fields.base_diet = action.base_diet;
  if (action.religious_overlay) fields.religious_overlay = action.religious_overlay;
  if (action.confirmed_profiles?.length) {
    // planConfirmCategory, not a bare merge (2026-07-27): the tapped path is
    // where a declared allergy is MOST often set, and this was the last writer
    // still appending to confirmed_profiles by hand — so it recorded no date
    // (migration 017) and cleared no stale 'allow' override, both of which the
    // typed path had been doing since the profile-edit consolidation.
    const catPlan = planConfirmCategory(user, action.confirmed_profiles);
    Object.assign(fields, catPlan.fields);
    logProfileEdit(env, waitCtx, phone, 'category_ask', {
      flagged: catPlan.confirmed.map(categoryRuleId),
      already_active: catPlan.alreadyConfirmed.map(categoryRuleId),
    });
  }
  if (action.restricted_ingredient_tag) {
    // planFlag, not a bare append (2026-07-27): this was the one
    // restricted_ingredients writer with no dedupe at all, and the ask CAN
    // fire twice for the same category — picking "Lactose-free (certified
    // dairy OK)" writes a lactose tag but no confirmed_profiles entry and no
    // declined_asks entry, so findTriggeredCategory has nothing to suppress
    // dairy_free on the next qualifying scan. Picking it again appended a
    // second identical lactose entry, which showed as a duplicate bullet in
    // the profile view and inflated the "N ingredients customized to you"
    // count to 2 for one ingredient.
    const tagPlan = planFlag(user, [action.restricted_ingredient_tag], 'category_ask');
    Object.assign(fields, tagPlan.fields);
    logProfileEdit(env, waitCtx, phone, 'category_ask', {
      flagged: tagPlan.flagged, already_active: tagPlan.alreadyFlagged,
    });
  }
  // B1 audit (2026-09-17) — this write is CHECKED now. The comment below
  // already called it "the one that matters": the user has just tapped yes to
  // a safety question and is about to be told "I'll check labels for that from
  // now on". If the PATCH fails, that sentence is false and the next scan is
  // judged without the rule. The 2026-09-14 fix covered four announcing paths
  // found by pattern-matching; this was not among them.
  const { ok: categoryWriteOk } = await updateUser(phone, fields, env);
  if (!categoryWriteOk) {
    await sendMessage(phone, PROFILE_WRITE_FAILED, env);
    return true;
  }
  // The PROFILE write above must land on its own — this is the one that
  // matters, and it must not be able to fail because of ask bookkeeping.
  await saveLedger(updateUser, phone, acceptLedger, env);
  // The chained diet ask rides this confirmation when the user still has no
  // diet — they just tapped yes to a safety question, which is the most
  // engaged they are ever going to be. It returns false (and sends nothing)
  // whenever it isn't allowed, so the confirmation always goes out exactly
  // once, either as the ask's own lead-in or on its own.
  Object.assign(user, fields);
  const confirmText = `Got it — I'll check labels for that from now on. If anything's different for you, just tell me and I'll remember.`;
  // One follow-up at most: the "may contain" question (a declared allergy
  // was just confirmed) outranks the chained diet question, which then rides
  // the ANSWER instead (resolveAdvisoryPick).
  await sendFollowUpAfterRuleEdit({
    phone, user, env, waitCtx, intent: pending.intent,
    confirmText,
    addedRuleIds: (action.confirmed_profiles || []).map(categoryRuleId),
    source: 'category_ask',
    allowDietChain: true,
  });
  logAsk(env, waitCtx, phone, 'category_pick', 'accepted');
  return true;
}

// The "Yes, let's pick?" opener's own resolver (2026-08-19) — see
// next-ask.js's categoryDescriptor for why this exists (a 3+-row category
// has no free button slot for Explain more without this extra step).
// Deliberately simple: a real yes/no question, not an N-way choice, so a
// plain classifyYesNo pre-check is enough — no interpreter fallback, same
// as this codebase treats every other bare yes/no. An ambiguous reply
// just falls through (returns false) rather than guessing.
async function resolveCategoryWhichPickReply({ phone, trimmed, messageType, user, env, ctx: waitCtx, track, pending }) {
  if (messageType !== 'text') return false;
  const norm = (trimmed || '').trim().toLowerCase();
  const isYes = norm === CATEGORY_YES.toLowerCase() || classifyYesNo(trimmed) === 'yes';
  const isNo = !isYes && classifyYesNo(trimmed) === 'no';

  if (isNo) {
    // Same outcome the real list's own "None" row already resolves to
    // (resolveCategoryPickReply's decline branch) — reproduced directly
    // here since this step never built the list, so there's no row to
    // resolve against, only a bare yes/no.
    track('category_which_declined');
    const declined = Array.isArray(user.declined_asks) ? user.declined_asks : [];
    await updateUser(phone, {
      pending_action: null,
      declined_asks: [...new Set([...declined, pending.categoryId])],
    }, env);
    user.pending_action = null;
    await saveLedger(updateUser, phone,
      recordOutcome(loadLedger(user), pending.categoryId, 'declined'), env);
    await sendMessage(phone, `Got it — I'll leave that alone and just flag the specific ingredients`, env);
    logAsk(env, waitCtx, phone, 'category_pick', 'declined');
    return true;
  }

  if (!isYes) return false; // not an answer to this — falls through to routing

  track('category_which_yes');
  const ask = buildCategoryAsk(pending.categoryId);
  const rec = serializePending({
    need: 'category_pick', intent: pending.intent, categoryId: pending.categoryId,
    choices: ask.rows.map((r) => r.title), folded: pending.folded,
  });
  if (!rec) {
    // Can't arm the real list — fall back to the plain-text version rather
    // than leave the user stuck with an unanswerable "yes".
    await updateUser(phone, { pending_action: null }, env);
    user.pending_action = null;
    await sendMessage(phone, ask.fallbackText, env);
    return true;
  }
  await updateUser(phone, { pending_action: rec }, env);
  user.pending_action = rec;
  // Short, no recap — "yes" was just said, same reasoning as
  // buildTraditionWhichAsk's own follow-up body.
  await sendList(phone, 'Pick one:', ask.buttonLabel, ask.rows, env, `Pick one:\n\n${ask.rows.map((r) => `• ${r.title}`).join('\n')}`);
  logAsk(env, waitCtx, phone, 'category_pick', 'shown');
  return true;
}

async function resolveVariancePick({ phone, trimmed, messageType, user, env, ctx: waitCtx, pending }) {
  const tag = pending.tag;

  // "Find a swap" (2026-08-14) — checked FIRST, ahead of everything else in
  // this function, including the yes/no pre-check and the interpreter. It
  // must never reach the interpreter: a Claude call being asked "does 'swap'
  // answer 'is potato actually fine to eat?'" has no reason to say yes, so it
  // would very plausibly come back 'unclear' and fire buildVarianceReask
  // instead of showing the swap the user asked for.
  //
  // Only reachable when this specific ask actually offered one — pending.swap
  // is set at send time by rebuild-food.js only when swapButtonApplies(v) was
  // true for this exact scan (verdict.js's shared gate with the ordinary
  // verdict button), so a stale or swap-less pending just falls through to
  // the normal avoid/fine handling below, same as any other reply.
  //
  // Per product decision: showing the swap DROPS the variance question,
  // exactly as if the user had ignored it — no ledger outcome is recorded,
  // so it still returns on a future scan through the normal [0,3,8] schedule
  // if the same ingredient decides another verdict.
  if (messageType === 'text' && trimmed.trim().toLowerCase() === 'swap' && pending.swap) {
    await updateUser(phone, { pending_action: null }, env);
    user.pending_action = null;
    await sendMessage(phone, renderSwapSuggestion(pending.swap), env);
    logAsk(env, waitCtx, phone, 'variance_pick', 'swap_tapped');
    return true;
  }

  // Exact token first (a tap becomes 'avoid'/'fine' upstream) — free,
  // instant, the common case.
  let choice = null;
  const norm = trimmed.toLowerCase();
  if (norm === 'avoid' || norm === 'fine') {
    choice = norm;
  } else if (messageType === 'text' && trimmed) {
    // Cheap deterministic yes/no pre-check (2026-07-24), before spending a
    // Claude call. "yes"-shaped → fine (it's ok for them, allow it);
    // "no"-shaped → avoid (keep flagging). Skips the interpreter entirely
    // for the most common short replies.
    const yn = classifyYesNo(trimmed);
    if (yn === 'yes') choice = 'fine';
    else if (yn === 'no') choice = 'avoid';
  }
  if (!choice && messageType === 'text' && isQuestionNotAnswer(trimmed)) {
    await updateUser(phone, { pending_action: null }, env);
    user.pending_action = null;
    logAsk(env, waitCtx, phone, 'variance_pick', 'unrelated_question');
    return false; // same reasoning as the category ask above
  }
  if (!choice && messageType === 'text' && trimmed) {
    // Off-script free-text reply to an active variance ask ("yeah that's
    // fine", "no keep avoiding it"). Before this, ANY non-exact reply
    // returned false and fell through — a clear yes/no answer to the ask
    // silently ignored, the pending left unresolved (live finding,
    // 2026-07-24). Interpret it in the context of the exact question that
    // was posed, reusing buildVarianceAsk as the single source of truth for
    // the question text and the option set.
    const ask = buildVarianceAsk(tag);
    const interp = await interpretPendingReply({
      question: ask.body,
      options: ask.buttons.map((b) => ({ id: b.id, label: b.title })),
      reply: trimmed,
    }, env);
    // Same fallback-usage signal as resolveCategoryPickReply — logged
    // separately from the final accepted/declined outcome (2026-07-25).
    if (interp?.decision) {
      logAsk(env, waitCtx, phone, 'variance_pick', `fallback_${interp.decision}`);
    }
    if (interp?.decision === 'answer') {
      choice = interp.id; // 'avoid' | 'fine' — guaranteed one of the offered ids
    } else if (interp?.decision === 'unclear') {
      // Looks like an attempt but ambiguous — re-ask, don't guess or drop.
      // Pending stays intact so the re-answer resolves next turn. A
      // shorter, more direct nudge (buildVarianceReask), not the original
      // ask repeated verbatim — 2026-07-25.
      const reask = buildVarianceReask(tag);
      await sendButtons(phone, reask.body, reask.buttons, env);
      return true;
    } else if (interp?.decision === 'unrelated') {
      // Same stale-pending fix as resolveCategoryPickReply above: a
      // confirmed off-topic reply clears the pending immediately rather
      // than leaving it stranded until its 24h TTL (2026-07-25).
      await updateUser(phone, { pending_action: null }, env);
      user.pending_action = null;
    }
    // interpreter failure (null) → fall through unchanged, exactly as
    // before (a fresh question routes normally, pending untouched).
  }
  if (!choice) return false;

  user.pending_action = null;
  const ledger = loadLedger(user);
  if (choice === 'avoid') {
    // 'accepted', not 'declined' — the user answered the question and chose
    // the strict side. Recording it as a decline would arm the global
    // cooldown (ask-ledger.js), suppressing an unrelated ask on the next
    // couple of scans, which is precisely backwards for someone who just
    // engaged. See the dual-write note on the category decline above for why
    // declined_asks is still written alongside.
    const declined = Array.isArray(user.declined_asks) ? user.declined_asks : [];
    await updateUser(phone, {
      pending_action: null,
      declined_asks: [...new Set([...declined, tag])],
    }, env);
    await saveLedger(updateUser, phone, recordOutcome(ledger, tag, 'accepted'), env);
    await sendMessage(phone, `Got it — I'll flag that for you`, env);
  } else {
    // planVariance, not a hand-rolled merge (2026-07-27): it applies canUnflag,
    // so a pending armed under one overlay can't write an override the user's
    // CURRENT overlay doesn't sanction — this ask can sit for 24h, and a diet
    // switch in between used to leave the stale row applying anyway.
    const plan = planVariance(user, { allow: [tag] }, 'variance_ask');
    // B1 audit (2026-09-17) — checked. The reply says "X unflagged". A failed
    // write leaves the rule ON, which is the SAFE direction, but the user is
    // still told something untrue about their own profile and will expect the
    // next scan to allow it.
    const { ok: varianceWriteOk } = await updateUser(
      phone, { pending_action: null, ...plan.fields }, env
    );
    if (!varianceWriteOk) {
      await sendMessage(phone, PROFILE_WRITE_FAILED, env);
      return true;
    }
    await saveLedger(updateUser, phone, recordOutcome(ledger, tag, 'accepted'), env);
    Object.assign(user, plan.fields);
    logProfileEdit(env, waitCtx, phone, 'variance_ask', {
      unflagged: plan.allowed, refused: plan.refused,
    });
    await sendMessage(
      phone,
      plan.allowed.length
        ? `Got it — I won't flag that for you anymore. If that ever changes, just tell me`
        : `That one's part of your profile's core rules, so I'll keep flagging it`,
      env
    );
  }
  return true;
}

// resolveJainCustomizePick was DELETED 2026-08-14 with the picker it
// answered (variance-ask.js). The form owns tradition customization now.



// ── The ADD loop (rule-add.js, 2026-07-27) ─────────────────────────────────
// Two needs: the unprompted OFFER that rides a scan, and the PICKER the user
// opens by tapping through it. Mirrors the removal loop's resolvers, with the
// one difference that matters — the offer is app-initiated, so its outcome
// is recorded against the ask ledger, silence included (via its 5-min TTL).
//
// ADD_ASK_KEY is defined in rule-add.js — see its note on why one key.

// Arms rule_add_pick and sends the list. Shared by the offer's "Pick them"
// and by every subsequent rung of the loop, so the pending and the message
// can never disagree about what was offered.
async function sendAddPicker(phone, user, tags, env, { justFlagged = null, ledger = null, addedAllergies = [] } = {}) {
  const picker = buildAddPicker(tags, { justFlagged });
  const rec = serializePending({
    need: 'rule_add_pick', intent: { journey: 'food', params: {} }, choices: picker.tags,
    addedAllergies,
  });
  if (!rec) return false;
  await updateUser(phone, { pending_action: rec }, env);
  if (ledger) await saveLedger(updateUser, phone, ledger, env);
  user.pending_action = rec;
  await sendList(
    phone, picker.body, picker.buttonLabel, picker.rows, env,
    `${picker.body}\n\n${picker.rows.map((r) => `• ${r.title}`).join('\n')}`
  );
  return true;
}

async function resolveRuleAddOffer({ phone, trimmed, messageType, user, env, ctx: waitCtx, track, pending }) {
  if (messageType !== 'text') return false;
  const reply = (trimmed || '').trim();

  if (reply === ADD_NOT_NOW_TOKEN || /^(not right now|not now|no thanks|nope|no)$/i.test(reply)) {
    track('rule_add_not_now');
    // 'soft', NOT 'declined'. They didn't say these ingredients are
    // irrelevant — they said not now, which is what most people actually mean
    // and what the old two-way asks never let them express, leaving silence
    // as the only way to say it. The ledger retires the ask after two softs
    // and arms the short global cooldown, so the next scan doesn't turn round
    // and ask about something else.
    const ledger = recordOutcome(loadLedger(user), ADD_ASK_KEY, 'soft');
    await updateUser(phone, { pending_action: null }, env);
    await saveLedger(updateUser, phone, ledger, env);
    user.pending_action = null;
    await sendMessage(phone, `No problem — I'll keep pointing things out as I find them`, env);
    logAsk(env, waitCtx, phone, 'rule_add_offer', 'declined');
    return true;
  }

  if (reply === ADD_PICK_TOKEN || /^(pick them|pick|yes|sure|ok|okay|yeah)$/i.test(reply)) {
    track('rule_add_open');
    // resetAsk, NOT recordOutcome('accepted') — 'accepted' is terminal, and
    // recording it here switched the loop off permanently after ONE use
    // (found live, 2026-07-27). The loop is a tool, not a question: using it
    // successfully means it works and should stay available for the next
    // scan that turns up something new. Only rejection retires it.
    // resetAsk also clears the global cooldown, which is right for someone
    // who just opted into configuring.
    const ledger = resetAsk(loadLedger(user), ADD_ASK_KEY);
    logAsk(env, waitCtx, phone, 'rule_add_offer', 'accepted');
    return sendAddPicker(phone, user, pending.choices, env, { ledger });
  }

  // Not an answer to this — fall through to normal routing rather than
  // swallowing a real message. The offer's own short TTL clears it.
  return false;
}

async function resolveRuleAddPick({ phone, trimmed, messageType, user, env, ctx: waitCtx, track }) {
  // A list tap arrives normalized to 'text' (worker.js), so this rejects only
  // genuine non-text messages — notably an image whose CAPTION happens to
  // name an ingredient, which must be scanned, not treated as a picker reply.
  if (messageType !== 'text') return false;
  const pending = readPending(user.pending_action);
  const offered = pending?.choices || [];
  const picked = matchAddReply(trimmed, offered);
  if (!picked) return false;   // unrecognized reply never blocks the conversation

  if (picked === ADD_DONE_ROW_ID) {
    track('rule_add_done');
    await updateUser(phone, { pending_action: null }, env);
    user.pending_action = null;
    // "Done" is the OTHER way out of this loop, and it was the one the chain
    // missed (found live 2026-07-28: a scan with two flaggable ingredients
    // routes to the add loop instead of the category ask, so tapping Done
    // was the common exit and it led nowhere). Someone who has just finished
    // flagging is exactly as engaged as someone the loop ran out of rows for.
    const doneText = `Okay — that's everything`;
    // ONE "may contain" question for every allergy flagged in this loop,
    // asked now that the loop is over rather than interrupting it.
    await sendFollowUpAfterRuleEdit({
      phone, user, env, waitCtx, intent: pending?.intent,
      confirmText: doneText,
      addedRuleIds: pending?.added_allergies || [],
      source: 'add_loop',
      allowDietChain: true,
    });
    return true;
  }

  track('rule_add_pick');
  // planAddRules, never a hand-rolled write: it promotes a declared allergy
  // to its CATEGORY (so cross-contamination is covered), records rule_added_at
  // and clears any stale 'allow' override, none of which a bare append does.
  const plan = planAddRules(user, [ruleIdForTag(picked)], 'add_loop');
  await updateUser(phone, plan.fields, env);
  Object.assign(user, plan.fields);
  logProfileEdit(env, waitCtx, phone, 'add_loop', {
    flagged: plan.added, already_active: plan.alreadyActive,
  });
  // Allergies flagged so far in this loop that will get the "may contain"
  // question when it ends — carried on the pending, since each tap is its own
  // request.
  const addedAllergies = [...new Set([
    ...(pending?.added_allergies || []),
    ...advisoryAskCategories(user, [...plan.added, ...plan.alreadyActive]),
  ])];

  // ENTRY POINT 1 for the tradition ask — the STRONGEST one. Flagging garlic
  // is a statement about the person, not the packet, so nothing is being
  // inferred here. It interrupts the loop deliberately: setting a whole
  // tradition is worth more than the next row, and the remaining ingredients
  // are still offered on the next scan.
  if (flagSuggestsTradition(picked) && traditionAskEligible(user)) {
    // An allergy already flagged in this loop outranks the tradition
    // question (it has a scan-time backup; the "may contain" one doesn't).
    if (addedAllergies.length) {
      await updateUser(phone, { pending_action: null }, env);
      user.pending_action = null;
      await sendFollowUpAfterRuleEdit({
        phone, user, env, waitCtx, intent: pending?.intent,
        confirmText: `Flagged ${tagPhrase(picked)}. I'll watch for it from now on.`,
        addedRuleIds: addedAllergies,
        source: 'add_loop',
        allowDietChain: true,
      });
      return true;
    }
    if (await sendTraditionAsk(phone, user, env, { justFlagged: picked })) return true;
  }

  // Keep going while they're engaged. A follow-up inside an exchange the user
  // just tapped into is cheap — they're looking at the screen — which is a
  // different thing entirely from an unprompted ask across days. The loop
  // ends on Done, on silence (30-min TTL), or when nothing is left.
  const remaining = offered.filter((t) => t !== picked);
  if (remaining.length) {
    const sent = await sendAddPicker(phone, user, remaining, env, { justFlagged: picked, addedAllergies });
    if (sent) return true;
  }
  await updateUser(phone, { pending_action: null }, env);
  user.pending_action = null;
  // End of the add loop — nothing left to offer, and the user has just
  // flagged at least one thing by hand. Same chain as the category ask's
  // accept: it only fires for someone who still has no diet, and it takes
  // the pending back over from the null just written above.
  const doneText = `Flagged ${tagPhrase(picked)}. I'll watch for it from now on.`;
  await sendFollowUpAfterRuleEdit({
    phone, user, env, waitCtx, intent: pending?.intent,
    confirmText: doneText,
    addedRuleIds: addedAllergies,
    source: 'add_loop',
    allowDietChain: true,
  });
  return true;
}

// ── Follow-ups after a rule edit (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md §5)
// Every place that adds rules used to decide on its own which follow-up
// question to send — the chained diet ask, the tradition ask, the allergy
// form — and each new follow-up meant touching all of them. The comments in
// this file are a record of how that goes ("the one path that forgot", B46).
// This is the one place that decides, in a fixed order, and sends AT MOST ONE
// question — only one can wait for an answer (users.pending_action).
//
//   1. the "may contain" question — an allergy was just added that has a
//      may-contain tag its diet doesn't already block. Never on undo.
//   2. the tradition question — only the typed path passes a traditionTag.
//   3. the chained diet question — its own gates still apply.
//   4. the allergy form — only the diet-pick path asks for it.
//
// Always sends `confirmText` (when non-empty), riding the question's message
// where it can. Callers no longer send their own confirmation. Pass the user
// AFTER the edit was written — the diet test in (1) reads their rules.
export async function sendFollowUpAfterRuleEdit({
  phone, user, env, waitCtx, intent = null,
  confirmText = '', addedRuleIds = [], source,
  traditionTag = null, allowDietChain = true, allowAllergyForm = false,
}) {
  if (source !== 'undo') {
    const askIds = advisoryAskCategories(user, addedRuleIds);
    if (askIds.length && await sendAdvisoryAsk(phone, user, env, waitCtx, intent, askIds, confirmText)) {
      return true;
    }
  }
  if (traditionTag && traditionAskEligible(user)) {
    // The tradition ask sends its own message; the confirmation goes first so
    // the reply to what they asked for always lands before the question.
    if (confirmText) await sendMessage(phone, confirmText, env);
    await sendTraditionAsk(phone, user, env, { justFlagged: traditionTag });
    return true;
  }
  if (allowDietChain && await sendChainedDietAsk(phone, user, env, waitCtx, intent, confirmText || null)) {
    return true;
  }
  if (confirmText) await sendMessage(phone, confirmText, env);
  if (allowAllergyForm) await offerAllergyForm({ phone, user, env });
  return true;
}

// Arms advisory_pick and sends the question, with `leadIn` (the caller's
// confirmation) above it in the same message. Returns false — having sent
// nothing — if the pending can't be armed: a question whose answer we couldn't
// match would just be noise, and silence keeps the strict default.
async function sendAdvisoryAsk(phone, user, env, waitCtx, intent, ruleIds, leadIn) {
  const rec = serializePending({
    need: 'advisory_pick',
    intent: intent && intent.journey ? intent : { journey: 'food', params: {} },
    choices: ruleIds,
  });
  if (!rec) return false;
  const { ok } = await updateUser(phone, { pending_action: rec }, env);
  if (!ok) return false;
  user.pending_action = rec;
  const question = buildAdvisoryQuestion(ruleIds);
  const combined = leadIn ? `${leadIn}\n\n${question}` : question;
  // Same cap sendChainedDietAsk checks: an interactive body over 1024 chars
  // is rejected, so a long confirmation goes out on its own first.
  if (combined.length > 1024 && leadIn) {
    await sendMessage(phone, leadIn, env);
    await sendButtons(phone, question, ADVISORY_BUTTONS, env);
  } else {
    await sendButtons(phone, combined, ADVISORY_BUTTONS, env);
  }
  logAsk(env, waitCtx, phone, 'advisory_pick', 'shown');
  return true;
}

// The answer. Only a clear choice changes anything: a tap or the same words
// typed. A bare "no" is asked again rather than read as "warn me" — loosening
// a safety rule needs a clear choice. Anything else isn't an answer to this
// question, so normal routing takes the message and the strict default stands.
async function resolveAdvisoryPick({ phone, trimmed, messageType, user, env, ctx: waitCtx, track, pending }) {
  if (messageType !== 'text') return false;
  const answer = matchAdvisoryReply(trimmed);
  if (!answer) return false;
  const choices = pending?.choices || [];

  if (answer === 'unsure') {
    await sendButtons(phone, ADVISORY_REASK_TEXT, ADVISORY_BUTTONS, env);
    return true;
  }

  const plan = planAdvisory(user, choices, answer);
  // One write: the answer and the cleared pending together. If it fails,
  // nothing changed — the pending is still armed, so a retry can answer it —
  // and the user is told, never "Got it" for an answer that wasn't saved.
  const fields = { pending_action: null, ...plan.fields };
  const { ok } = await updateUser(phone, fields, env);
  if (!ok) {
    await sendMessage(phone, PROFILE_WRITE_FAILED, env);
    return true;
  }
  Object.assign(user, fields);
  track(`advisory_${answer}`);
  logAsk(env, waitCtx, phone, 'advisory_pick', `answered_${answer}`);
  logProfileEdit(env, waitCtx, phone, 'advisory_pick', { [`advisory_${answer}`]: choices });

  await sendFollowUpAfterRuleEdit({
    phone, user, env, waitCtx, intent: pending?.intent,
    confirmText: answer === 'warn' ? advisoryWarnConfirm(choices) : ADVISORY_AVOID_CONFIRM,
    addedRuleIds: [],
    source: 'advisory_pick',
    allowDietChain: true,
  });
  return true;
}

// ── The chained diet ask (2026-07-28) ──────────────────────────────────────
// The best moment to ask someone their diet is not their second-ever message.
// It is the moment they have just TAPPED something — they are looking at the
// screen, they are in a configuring mood, and they have just seen the app do
// something for them. The ledger's own rules say as much: a follow-up inside
// an exchange the user engaged with is exempt from the global cooldown and
// treated as cheap, unlike an unprompted ask arriving days apart.
//
// Rides the confirmation the user just earned rather than arriving as a
// second notification — the caller hands its confirmation text in as
// `leadIn`, and gets back false if the ask didn't fire, in which case it must
// send that text itself. One message either way.
//
// FOUR gates, all of them load-bearing:
//
//  1. hasConfirmedDiet — NOT `profile.hasProfile`. Flagging an allergy is
//     itself a confirmation, so the user has left disclosure mode by the time
//     this runs while still having told us nothing about their diet. That
//     distinction is exactly what hasConfirmedDiet exists to make.
//  2. canAsk on the SHARED key — this is a third surface for one question,
//     and three surfaces with three budgets is how someone gets asked on five
//     scans running.
//  3. opening:false — a follow-up, not an unprompted ask, so the global
//     cooldown doesn't apply. It still respects retirement and backoff.
//  4. The caller only calls this on a POSITIVE answer. Someone who just
//     declined an allergy question is not in a configuring mood, and
//     following a "no" with a bigger question is the precise thing that
//     reads as bait-and-switch.
//
// The tradition ask deliberately outranks this: at its call site it returns
// early when it fires, so an allium flag gets the question it was designed
// for and this never doubles up on the same turn.
async function sendChainedDietAsk(phone, user, env, waitCtx, intent, leadIn) {
  if (hasConfirmedDiet(user)) return false;
  const ledger = loadLedger(user);
  const appearances = dietClock(ledger);
  if (!canAsk(ledger, DIET_ASK_KEY, appearances, { opening: false, followUp: true })) return false;

  const rec = serializePending({ need: 'diet_pick', intent: intent || { journey: 'food', params: {} } });
  if (!rec) return false;

  const body = leadIn ? `${leadIn}\n\n${DIET_CHAIN_BODY}` : DIET_CHAIN_BODY;
  // Same cap and same reason as rebuild-food.js's merged verdict: check the
  // one deterministic failure (a long body) before spending the round-trip,
  // rather than relying on sendList's blind degrade-to-text.
  if (body.length > 1024) return false;
  const fallbackText = `${body}\n\n${DIET_PICKLIST.rows.map((r) => r.title).join(' · ')}\n\nOr say "skip for now".`;

  await updateUser(phone, { pending_action: rec, diet_ask_sent_at: new Date().toISOString() }, env);
  user.pending_action = rec;
  // Its own write — a missing ask_state column must never fail the pending
  // that arms the reply (saveLedger).
  await saveLedger(updateUser, phone, recordShown(ledger, DIET_ASK_KEY, appearances), env);
  await sendList(phone, body, DIET_PICKLIST.buttonLabel, DIET_PICKLIST.rows, env, fallbackText);
  logAsk(env, waitCtx, phone, 'diet_pick', 'shown');
  return true;
}

// ── The tradition ask (tradition-ask.js, 2026-07-28) ───────────────────────
// Reached three ways, all landing on the same three-button question:
//   1. the user flags onion/garlic/potato/… through the add loop
//   2. the user TYPES it ("I don't eat potato")
//   3. a scan matches the combo trigger (the backup, in next-ask.js)
//
// Only (3) competes for the one-ask-per-scan slot. (1) and (2) are follow-ups
// to something the user just did, inside an exchange they opted into.

// Arms tradition_pick and sends the ask. Shared by all three entry points, so
// the pending and the message can never disagree. Returns false if the
// pending can't be serialized — the caller's own reply must still go out.
async function sendTraditionAsk(phone, user, env, { justFlagged = null } = {}) {
  if (!traditionAskEligible(user)) return false;
  const ledger = loadLedger(user);
  // opening:false — every caller here is a follow-up or an already-won slot,
  // so the global cooldown (which exists to stop unprompted asks stacking up)
  // must not suppress it.
  if (!canAsk(ledger, TRADITION_ASK_KEY, 0, { opening: false })) return false;

  const rec = serializePending({ need: 'tradition_pick', intent: { journey: 'food', params: {} } });
  if (!rec) return false;
  const ask = buildTraditionAsk({ justFlagged });
  await updateUser(phone, { pending_action: rec }, env);
  user.pending_action = rec;
  await saveLedger(updateUser, phone, recordShown(ledger, TRADITION_ASK_KEY, 0), env);
  await sendButtons(phone, ask.body, ask.buttons, env);
  return true;
}

// Shared by both resolvers below (2026-08-19 two-step rework) — the actual
// decline/accept outcome is identical whichever question it was answered
// from: "Neither" typed at the "Which one?" follow-up is just as much a
// change-of-mind decline as "Neither" at the opening question, and Jain/
// Swaminarayan resolve the same way whether typed straight at the opener
// (skipping the two-step dance entirely) or picked from the follow-up.
async function applyTraditionOutcome(action, { phone, user, env, ctx: waitCtx, track, ledger }) {
  if (action.decline) {
    track('tradition_declined');
    await updateUser(phone, { pending_action: null }, env);
    user.pending_action = null;
    await saveLedger(updateUser, phone, recordOutcome(ledger, TRADITION_ASK_KEY, 'declined'), env);
    // Names the exact phrases that work — verified against the diet parser in
    // tradition-ask.test.js, because an instruction that dead-ends is worse
    // than no instruction at all.
    await sendMessage(phone, TRADITION_DECLINED_TEXT, env);
    logAsk(env, waitCtx, phone, 'tradition_pick', 'declined');
    return true;
  }

  track('tradition_accepted');
  const overlay = action.religious_overlay;
  // B1 audit (2026-09-17) — checked. This sets the user's TRADITION, and the
  // reply that follows says "you're set as Jain"/"Swaminarayan". A silent
  // failure leaves them told a whole rule set applies when none of it does.
  const { ok: overlayWriteOk } = await updateUser(
    phone, { pending_action: null, religious_overlay: overlay }, env
  );
  if (!overlayWriteOk) {
    await sendMessage(phone, PROFILE_WRITE_FAILED, env);
    return true;
  }
  user.religious_overlay = overlay;
  user.pending_action = null;
  await saveLedger(updateUser, phone, recordOutcome(ledger, TRADITION_ASK_KEY, 'accepted'), env);
  logProfileEdit(env, waitCtx, phone, 'tradition_ask', { flagged: [`overlay:${overlay}`] });
  logAsk(env, waitCtx, phone, 'tradition_pick', 'accepted');

  const label = overlay === 'jain' ? 'Jain' : 'Swaminarayan';
  await sendMessage(
    phone,
    `Got it — I'll check everything against ${label} rules from now on. `
    + `If something's different for your family, just tell me when I flag it`,
    env
  );

  // The extras step. Optional additions this tradition does NOT assume —
  // leafy veg for Jain today — offered through the SAME add-loop picker the
  // user already knows, seeded with these tags instead of a scan's. An empty
  // list (Swaminarayan, until Parth sends that set) skips it entirely.
  const extras = traditionExtras(overlay).filter((t) => !isRestricted(user, t));
  if (extras.length) await sendAddPicker(phone, user, extras, env);
  return true;
}

async function resolveTraditionPickReply({ phone, trimmed, messageType, user, env, ctx: waitCtx, track }) {
  if (messageType !== 'text') return false;
  const action = resolveTraditionPick(trimmed);
  if (!action) return false;   // not an answer to this — falls through to routing

  const ledger = loadLedger(user);

  // "Yes, one of these" (tap or typed) — not a final answer, arm the
  // follow-up instead of writing a profile field. A typed "I'm Jain"/"I'm
  // Swaminarayan" never reaches this branch at all — resolveTraditionPick
  // resolves those directly, so the two-step dance is a BUTTON-UI necessity
  // (WhatsApp's 3-button cap), never forced on someone who just typed the
  // answer outright.
  if (action.needsFollowUp) {
    track('tradition_yes');
    const rec = serializePending({ need: 'tradition_which_pick', intent: { journey: 'food', params: {} } });
    if (!rec) {
      // Can't arm the follow-up — fall back to a typed instruction rather
      // than leave the user stuck with an unanswerable "yes".
      await updateUser(phone, { pending_action: null }, env);
      user.pending_action = null;
      await sendMessage(phone, 'Which one — Jain or Swaminarayan?', env);
      return true;
    }
    await updateUser(phone, { pending_action: rec }, env);
    user.pending_action = rec;
    const which = buildTraditionWhichAsk();
    await sendButtons(phone, which.body, which.buttons, env);
    logAsk(env, waitCtx, phone, 'tradition_pick', 'yes');
    return true;
  }

  return applyTraditionOutcome(action, { phone, user, env, ctx: waitCtx, track, ledger });
}

// The "Which one?" follow-up's own resolver — armed only after "Yes, one of
// these". "Neither" here reads as a change of mind (decline), same outcome
// as declining the opener; "yes" is meaningless here (nothing left to say
// yes to) so it falls through unresolved rather than looping the follow-up.
async function resolveTraditionWhichPickReply({ phone, trimmed, messageType, user, env, ctx: waitCtx, track }) {
  if (messageType !== 'text') return false;
  const action = resolveTraditionPick(trimmed);
  if (!action || action.needsFollowUp) return false;
  const ledger = loadLedger(user);
  return applyTraditionOutcome(action, { phone, user, env, ctx: waitCtx, track, ledger });
}

// product_pick (2026-08-16) — rebuild-food.js's text product-name fast path
// found several real, distinct products sharing one bare brand name ("Oreo")
// and asked which one, rather than guessing or falling back to Claude's
// unverified training-data memory. `choices` holds the exact product names
// offered — a match resolves against what the user actually saw, same
// discipline as rule_remove_pick/matchRuleReply above. Row ids ARE the
// product names (no numbering), so a tap and a typed name resolve the same
// way.
function matchProductPick(reply, choices) {
  const norm = (s) => (s || '').trim().toLowerCase();
  const target = norm(reply);
  if (!target) return null;
  return choices.find((name) => norm(name) === target) || null;
}

// On a match, this re-enters handleRebuildFood with the DISAMBIGUATED name
// as if the user had typed it themselves — deliberately not a hand-rolled
// re-implementation of the lookup/tag/verdict pipeline. The chosen name
// carries a real distinguishing word (it's OFF's own product_name, not the
// bare brand), so lookupIngredientsByName's strict matcher should now
// resolve it; if it somehow still doesn't, this falls through to the exact
// same safe Claude-prose fallback a fresh miss would.
async function resolveProductPick({ phone, text, trimmed, messageType, user, env, ctx: waitCtx, pending }) {
  if (messageType !== 'text') return false;
  const chosen = matchProductPick(trimmed || text, pending.choices);
  if (!chosen) return false; // unrecognized reply — never blocks the conversation, never guesses
  await updateUser(phone, { pending_action: null }, env);
  user.pending_action = null;
  const syntheticIntent = { journey: 'food', params: { food_text: chosen }, prompt_blocks: [] };
  return handleRebuildFood(phone, chosen, user, syntheticIntent, env, {
    messageType: 'text', imagePromise: null, t0: Date.now(), ctx: waitCtx, isNewUser: false,
  });
}

// ── The shared escape (W11, docs/SPEC_UX_REMEDIATION_2026-08-24.md) ────────
//
// 24 pending shapes exist (pending.js's ALLOWED_NEEDS). Before this, exactly
// 4 offered a visible way out — delete_confirm, reset_confirm,
// rule_clear_confirm, diet_switch_confirm — and all four are destructive
// yes/no confirmations. The 20 everyday asks a user actually meets on a
// normal scan (category_pick, diet_pick, tradition_pick, ...) had none. An
// INVISIBLE escape already existed (any unrelated message quietly clears the
// pending — worker.js's fallback), but nothing told anyone it was there.
//
// This is the visible half. One word, matched exactly the way every other
// row id in this app is: the option's own name, never a number
// (CLAUDE.md — "never number a user-facing option list"). Placed at the
// SHARED dispatch layer specifically so it cannot drift into two different
// words per-picker — which is exactly how the four existing confirmations
// ended up split between "Cancel" and "Keep current".
const CANCEL_WORDS = new Set(['cancel', 'nevermind', 'never mind', 'stop']);

function isCancelReply(trimmed) {
  return CANCEL_WORDS.has((trimmed || '').trim().toLowerCase());
}

// One line, reused everywhere, so it is the thing a user learns once. Does
// NOT claim anything was deleted or changed — this cancels a QUESTION, most
// of which (unlike delete/reset) never touched the profile in the first
// place.
const CANCELLED_TEXT = "No worries — I'll drop that. 🙏🏾".replace(' 🙏🏾', '');
// (🙏🏾 stripped per W12, same pass — see docs/SPEC_UX_REMEDIATION_2026-08-24.md)

// The history note (see the block comment above HANDLERS below for why this
// exists). `subject` is a short, human phrase naming what was asked — each
// call site supplies its own, matching the [sent a photo of ...] /
// [asked why about ...] synthetic-question convention already used elsewhere
// in this file and in rebuild-food.js.
function cancelHistoryNote(subject) {
  return `[declined to answer: ${subject}]`;
}

// Shared handling for a cancel reply. Called ONCE, from resolvePending
// itself, before dispatch to the specific handler — not copy-pasted into
// each of the 15 handlers below. That placement is deliberate: a per-handler
// copy is exactly how the four existing destructive confirms ended up split
// between "Cancel" and "Keep current" in the first place (two different
// people wrote two different words for the same idea).
//
// Text-only: a cancel is something the user TYPES. The four destructive
// confirms (delete_confirm, reset_confirm, diet_switch_confirm,
// rule_clear_confirm) already resolve ANY non-"YES" text as a cancel inside
// their own handler — see resolveDeleteConfirm above for the pattern — so
// they are excluded here entirely rather than given a second, possibly
// conflicting cancel path.
const CANCEL_EXCLUDED_NEEDS = new Set([
  'delete_confirm', 'reset_confirm', 'diet_switch_confirm', 'rule_clear_confirm',
]);

// What the history note calls each question, so "[declined to answer: ...]"
// reads sensibly. Missing on purpose from this map: the four excluded needs
// above (never reach here) and rule_remove_pick/rule_remove_more, both of
// which already have their own complete, safe exit ("done" / a plain
// yes-no) and don't need a second one.
const CANCEL_SUBJECTS = {
  diet_pick: 'which diet you follow',
  category_pick: 'whether to flag an ingredient',
  category_which_pick: 'which ingredient to flag',
  variance_pick: 'a tradition detail',
  rule_add_offer: 'whether to always flag an ingredient',
  rule_add_pick: 'which ingredient to flag',
  tradition_pick: 'which tradition you follow',
  tradition_which_pick: 'a tradition detail',
  product_pick: 'which product you meant',
  advisory_pick: 'how to treat "may contain" labels',
};

// Returns true if this call consumed the message (a cancel matched and was
// handled); false means "not a cancel, dispatch to the handler as normal."
async function tryCancel({ phone, trimmed, messageType, user, env }, need) {
  if (CANCEL_EXCLUDED_NEEDS.has(need)) return false;
  if (messageType !== 'text' || !isCancelReply(trimmed)) return false;
  const subject = CANCEL_SUBJECTS[need] || 'a question';
  const historyUpdate = buildHistoryUpdate(user, trimmed, cancelHistoryNote(subject));
  const fields = { pending_action: null, ...historyUpdate };
  await updateUser(phone, fields, env);
  // Mutate the in-memory user too, same convention every handler in this file
  // follows (see resolveDeleteConfirm etc.) — later checks in the SAME
  // request must see the cleared pending, not a stale copy.
  Object.assign(user, fields);
  await sendMessage(phone, CANCELLED_TEXT, env);
  return true;
}

// ── Registry ─────────────────────────────────────────────────────────────────

const HANDLERS = {
  delete_confirm: resolveDeleteConfirm,
  reset_confirm: resolveResetConfirm,
  rule_remove_pick: resolveRuleRemovePick,
  diet_pick: resolveDietPick,
  category_pick: resolveCategoryPickReply,
  category_which_pick: resolveCategoryWhichPickReply,
  variance_pick: resolveVariancePick,
  diet_switch_confirm: resolveDietSwitchConfirm,
  rule_remove_more: resolveRuleRemoveMore,
  rule_clear_confirm: resolveRuleClearConfirm,
  rule_add_offer: resolveRuleAddOffer,
  rule_add_pick: resolveRuleAddPick,
  tradition_pick: resolveTraditionPickReply,
  tradition_which_pick: resolveTraditionWhichPickReply,
  product_pick: resolveProductPick,
  advisory_pick: resolveAdvisoryPick,
};

// The needs this registry actually owns — pending.js's ALLOWED_NEEDS can be
// diffed against this instead of trusting a hand-synced comment.
export const REGISTERED_NEEDS = Object.keys(HANDLERS);

// The two groups worker.js calls resolvePending() with, at the SAME two
// positions in the request these needs resolved at before this refactor:
// EARLY_NEEDS at the top (where commands.js's handleCommand used to check
// each inline), PROFILE_ASK_NEEDS after journey-claim checks (where
// worker.js's own inline checks used to sit). This isn't cosmetic — a fresh
// classified intent (e.g. "sunset in NYC") can still preempt a stale
// diet_pick pending exactly as it could before, because diet_pick is only
// even LOOKED UP after those journey claims run. Collapsing both groups
// into a single early call would silently change that precedence.
export const EARLY_NEEDS = ['delete_confirm', 'reset_confirm', 'rule_remove_pick', 'diet_switch_confirm', 'rule_remove_more', 'rule_clear_confirm'];
// rule_add_offer/rule_add_pick join the PROFILE_ASK group, not EARLY_NEEDS.
// EARLY_NEEDS resolve BEFORE journey-claim checks, which is right for a
// confirmation the user is mid-way through; a profiling ask must not outrank
// a fresh "sunset in NYC". The removal loop's own unprompted picker sits in
// EARLY_NEEDS and needed a 5-min TTL and an ownership guard to stop a stale
// one swallowing real messages — putting these in the later group avoids
// that class of problem rather than mitigating it.
export const PROFILE_ASK_NEEDS = ['diet_pick', 'category_pick', 'category_which_pick', 'variance_pick', 'rule_add_offer', 'rule_add_pick', 'tradition_pick', 'tradition_which_pick', 'product_pick', 'advisory_pick'];

// params: { phone, text, trimmed?, messageType, user, env, ctx, track, pending }
// `trimmed` is optional — derived from `text` if omitted, so callers that
// already computed it (worker.js) don't pay for it twice.
// `allowedNeeds`: optional allowlist (e.g. EARLY_NEEDS/PROFILE_ASK_NEEDS) —
// when given, a pending whose need isn't in it is treated as unhandled here
// (returns false) rather than resolved, so a caller can own only ITS slice
// of the registry without touching the others.
export async function resolvePending(params, allowedNeeds = null) {
  const need = params.pending?.need;
  if (!need) return false;
  if (allowedNeeds && !allowedNeeds.includes(need)) return false;
  const handler = HANDLERS[need];
  if (!handler) return false;
  const trimmed = params.trimmed ?? (params.text || '').trim();
  const withTrimmed = { ...params, trimmed };
  // W11 — the shared escape, checked BEFORE the specific handler so it can
  // never be shadowed by a handler's own matching logic (e.g. category_pick's
  // prefix match, which could otherwise swallow "cancel" as a hit against
  // some row starting with "can..."). See tryCancel above for what's excluded
  // and why.
  if (await tryCancel(withTrimmed, need)) return true;
  return handler(withTrimmed);
}
