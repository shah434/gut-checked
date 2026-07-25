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
// two files (diet_pick/category_pick/variance_pick/jain_customize_pick
// were inline in worker.js; delete_confirm/reset_confirm/remove_confirm/
// rule_remove_pick/kitchen_report_offer were inline in commands.js).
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
//      remove_confirm, rule_remove_pick, kitchen_report_offer).
//   2. After journey-claim checks, where the profile-building asks resolved
//      before (diet_pick, category_pick, variance_pick, jain_customize_pick).
// ============================================

import { serializePending } from './pending.js';
import { sendMessage, sendButtons, sendList } from './whatsapp.js';
import { updateUser, deleteUser } from './database.js';
import { DIET_PICK_MAP } from './onboarding.js';
import { parseDietAndAllergiesLocally, resolveUnresolvedAllergyTerms } from './diet-allergy-parser.js';
import { resolveCategoryPick, buildCategoryAsk, buildCategoryReask } from './category-ask.js';
import { buildOverlayCustomizePicker, buildVarianceAsk, buildVarianceReask } from './variance-ask.js';
import { interpretPendingReply } from './pending-interpreter.js';
import { classifyYesNo } from './yes-no.js';
import { buildKitchenReportText } from './kitchen-report.js';
import { evaluateVerdict } from './verdict-eval.js';
import { renderVerdict } from './verdict.js';
import { effectiveRestrictions } from './profiles.js';
import { TAGS, TIERS } from './watchlist.js';
import { logAsk } from './ask-events.js';
import { PANTRY_CHECK_INVITE } from './pantry-check.js';

// ── Shared helpers ──────────────────────────────────────────────────────────
// Each also used by call sites OUTSIDE pending resolution (armDeleteConfirmation
// by the "delete me" keyword and the classified `account` journey; applyUnflag
// by the direct conversational-unflag path in commands.js), so they're
// exported, not private to a single handler.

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

export async function armResetConfirmation(phone, env) {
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

export async function armRemoveConfirmation(phone, tag, env) {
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

export async function applyUnflag(phone, user, tag, env) {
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

// ── Handlers ────────────────────────────────────────────────────────────────

async function resolveDeleteConfirm({ phone, text, messageType, user, env, track }) {
  track('delete_confirm');
  await updateUser(phone, { pending_action: null }, env);
  user.pending_action = null;
  if (messageType === 'text' && text.trim().toUpperCase() === 'YES') {
    await deleteUser(phone, env);
    await sendMessage(phone, "You've been removed from the family. Take care. 🙏🏾", env);
  } else {
    await sendMessage(phone, "Deletion cancelled — you're still family. 🙏🏾", env);
  }
  return true;
}

async function resolveResetConfirm({ phone, text, messageType, user, env, track }) {
  track('reset_confirm');
  await updateUser(phone, { pending_action: null }, env);
  user.pending_action = null;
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

async function resolveRemoveConfirm({ phone, text, messageType, user, env, track, pending }) {
  track('remove_confirm');
  await updateUser(phone, { pending_action: null }, env);
  user.pending_action = null;
  if (messageType === 'text' && text.trim().toUpperCase() === 'YES') {
    await applyUnflag(phone, user, pending.tag, env);
  } else {
    const label = pending.tag.replace(/_/g, ' ');
    await sendMessage(phone, `Okay, still flagging ${label} — nothing changed. 🙏🏾`, env);
  }
  return true;
}

async function resolveRuleRemovePick({ phone, text, user, env, track, ctx: waitCtx, pending }) {
  const norm = text.trim().toLowerCase();
  const idx = /^[1-9]$/.test(norm) ? Number(norm) - 1 : -1;
  const tag = idx >= 0 ? pending.choices[idx] : null;
  if (!tag) return false; // unrecognized reply — never blocks the conversation
  track('rule_remove_pick');
  await updateUser(phone, { pending_action: null }, env);
  user.pending_action = null;
  if (TAGS[tag]?.tier === TIERS.ALLERGY) {
    await armRemoveConfirmation(phone, tag, env);
  } else {
    await applyUnflag(phone, user, tag, env);
  }
  return true;
}

async function resolveKitchenReportOffer({ phone, text, messageType, user, env, ctx: waitCtx, track, pending }) {
  track('kitchen_report_offer');
  await updateUser(phone, { pending_action: null }, env);
  user.pending_action = null;
  if (messageType === 'text' && text.trim() === 'kitchen_yes') {
    await sendMessage(phone, await buildKitchenReportText(phone, env), env);
    logAsk(env, waitCtx, phone, 'kitchen_report_offer', 'accepted');
  } else {
    await sendMessage(phone, `No worries — just say "kitchen report" whenever you want to see it. 🙏🏾`, env);
    logAsk(env, waitCtx, phone, 'kitchen_report_offer', 'declined');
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
async function resolveDietPickFreeText({ phone, trimmed, user, env, waitCtx }) {
  const { diet, resolvedAllergyTags, unresolvedAllergyTerms } = parseDietAndAllergiesLocally(trimmed);

  // Nothing in this message matched a diet word OR an "allergic to..."
  // signal at all — not a reply to this pending, let it fall through to
  // normal routing (it might be an unrelated question).
  if (!diet && resolvedAllergyTags.length === 0 && unresolvedAllergyTerms.length === 0) {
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
    fields.base_diet = diet.base_diet;
    if (diet.religious_overlay) {
      fields.religious_overlay = diet.religious_overlay;
    } else {
      // Same reasoning as the bare-digit path: base_diet alone never
      // signals confirmation to effectiveRestrictions (its DB default is
      // 'vegetarian' regardless), so a base-diet-only pick also needs
      // confirmed_profiles written to actually leave disclosure mode.
      fields.confirmed_profiles = [diet.base_diet];
    }
  }
  if (allAllergyTags.length > 0) {
    const now = new Date().toISOString();
    const existing = Array.isArray(user.restricted_ingredients) ? user.restricted_ingredients : [];
    const existingTags = new Set(existing.map((r) => r?.tag));
    const additions = allAllergyTags
      .filter((t) => !existingTags.has(t))
      .map((tag) => ({ tag, source: 'diet_pick_freetext', confirmed_at: now }));
    fields.restricted_ingredients = [...existing, ...additions];
  }
  await updateUser(phone, fields, env);
  user.pending_action = null;

  const parts = [];
  if (diet) parts.push(`you're set as ${diet.label}`);
  if (allAllergyTags.length > 0) {
    const labels = allAllergyTags.map((t) => (TAGS[t]?.id || t).replace(/_/g, ' '));
    parts.push(`I'll flag ${labels.join(', ')}`);
  }

  let confirmMsg;
  if (parts.length > 0) {
    confirmMsg = `Got it — ${parts.join(' and ')}. 🙏🏾`;
    if (finalUnresolved.length > 0) {
      const named = finalUnresolved.map((t) => `"${t}"`).join(', ');
      confirmMsg += `\n\nDidn't catch ${named} though — if that's something to avoid, just tell me again, like "also flag ${finalUnresolved[0]}".`;
    }
  } else {
    // Something was clearly attempted (an "allergic to..." signal fired)
    // but nothing — not even with Claude's help — could be placed. Say so
    // plainly rather than a "Got it" for something that wasn't gotten.
    const named = finalUnresolved.map((t) => `"${t}"`).join(', ');
    confirmMsg = `I didn't recognize ${named} — if that's something to avoid, just tell me again, like "flag ${finalUnresolved[0]} for me", and I'll try to place it. 🙏🏾`;
  }
  await sendMessage(phone, confirmMsg, env);
  logAsk(env, waitCtx, phone, 'diet_pick', 'accepted');

  // Pantry Check invite — gated on an actual diet being set, matching the
  // bare-digit path's own semantics: this is the reward for completing the
  // diet ask specifically, not for an allergy-only reply.
  if (diet && !user.pantry_check_started_at) {
    await updateUser(phone, { pantry_check_started_at: new Date().toISOString(), pantry_check_count: 0 }, env);
    await sendMessage(phone, PANTRY_CHECK_INVITE, env);
  }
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
    await sendMessage(phone, "No worries — I'll keep learning as you scan 🙏🏾", env);
    logAsk(env, waitCtx, phone, 'diet_pick', 'declined');
    return true;
  }

  const pick = /^[1-7]$/.test(norm) ? DIET_PICK_MAP[norm] : null;
  if (!pick) {
    // Not a recognized digit/skip/button token — try the typed path
    // ("vegetarian, allergic to peanuts and sesame") before giving up.
    return resolveDietPickFreeText({ phone, trimmed, user, env, waitCtx });
  }

  const fields = { pending_action: null, base_diet: pick.base_diet };
  if (pick.religious_overlay) {
    fields.religious_overlay = pick.religious_overlay;
  } else {
    // Base-diet-only picks (Vegetarian/Eggetarian/Vegan/Non-vegetarian) set
    // no overlay, and base_diet ALONE never signals confirmation to
    // effectiveRestrictions (its DB default is 'vegetarian' for every user,
    // picked or not) -- push into confirmed_profiles so the hasConfirmation
    // gate actually fires and this user leaves disclosure mode. Safe to
    // overwrite (not append): this is the user's first-ever confirmation.
    fields.confirmed_profiles = [pick.base_diet];
  }
  await updateUser(phone, fields, env);
  user.pending_action = null;

  // Every pick is a template, not a cage — the confirmation teaches
  // customization in the same breath (BUSINESS_PLAN §4.5). Both Jain and
  // Swaminarayan default to the strictest ruleset now (BAPS strictness
  // removal) and customize via the same contextual "It's fine for me"
  // ask — only the example ingredient differs per overlay.
  const customizeLine = pick.religious_overlay === 'swaminarayan'
    ? `If your family's practice differs — like being flexible on onion/garlic — just tell me and I'll remember.`
    : pick.religious_overlay
    ? `If your family's practice differs — like eating potatoes — just tell me and I'll remember.`
    : `If anything's different for you, just tell me and I'll remember.`;
  await sendMessage(
    phone,
    `Got it — you're set as ${pick.label}. From now on I'll check labels against that automatically. ${customizeLine}`,
    env
  );
  logAsk(env, waitCtx, phone, 'diet_pick', 'accepted');

  // Pantry Check invite (P1-55, F5) — fired once right after the diet pick.
  // Guarded on the marker, not just on reaching this line: this handler is
  // reachable a SECOND time via the profile view's "Change my diet" button,
  // and an unguarded write would silently reset a returning user's pantry
  // progress and re-invite them to a mission they already finished.
  if (!user.pantry_check_started_at) {
    await updateUser(phone, { pantry_check_started_at: new Date().toISOString(), pantry_check_count: 0 }, env);
    await sendMessage(phone, PANTRY_CHECK_INVITE, env);
  }
  return true;
}

async function resolveCategoryPickReply({ phone, trimmed, messageType, user, env, ctx: waitCtx, track, pending }) {
  // Exact digit first (a tap/typed number) — the common case, no model call.
  const norm = trimmed.toLowerCase();
  const idx = /^[1-9]$/.test(norm) ? Number(norm) - 1 : -1;
  let label = idx >= 0 ? pending.choices[idx] : null;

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
  if (!label && messageType === 'text' && trimmed) {
    const ask = buildCategoryAsk(pending.categoryId);
    const interp = await interpretPendingReply({
      question: ask.body,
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
    const declined = Array.isArray(user.declined_asks) ? user.declined_asks : [];
    await updateUser(phone, {
      pending_action: null,
      declined_asks: [...new Set([...declined, pending.categoryId])],
    }, env);
    await sendMessage(phone, `Got it — I'll leave that alone and just flag the specific ingredients 🙏🏾`, env);
    logAsk(env, waitCtx, phone, 'category_pick', 'declined');
    return true;
  }

  const fields = { pending_action: null };
  if (action.base_diet) fields.base_diet = action.base_diet;
  if (action.religious_overlay) fields.religious_overlay = action.religious_overlay;
  if (action.confirmed_profiles?.length) {
    const existing = Array.isArray(user.confirmed_profiles) ? user.confirmed_profiles : [];
    fields.confirmed_profiles = [...new Set([...existing, ...action.confirmed_profiles])];
  }
  if (action.restricted_ingredient_tag) {
    const existing = Array.isArray(user.restricted_ingredients) ? user.restricted_ingredients : [];
    fields.restricted_ingredients = [
      ...existing,
      { tag: action.restricted_ingredient_tag, source: 'category_ask', confirmed_at: new Date().toISOString() },
    ];
  }
  await updateUser(phone, fields, env);
  await sendMessage(
    phone,
    `Got it — I'll check labels for that from now on. If anything's different for you, just tell me and I'll remember.`,
    env
  );
  logAsk(env, waitCtx, phone, 'category_pick', 'accepted');
  return true;
}

async function resolveVariancePick({ phone, trimmed, messageType, user, env, ctx: waitCtx, pending }) {
  const tag = pending.tag;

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
  if (choice === 'avoid') {
    const declined = Array.isArray(user.declined_asks) ? user.declined_asks : [];
    await updateUser(phone, {
      pending_action: null,
      declined_asks: [...new Set([...declined, tag])],
    }, env);
    await sendMessage(phone, `Got it — I'll flag that for you 🙏🏾`, env);
  } else {
    const existing = Array.isArray(user.ingredient_overrides) ? user.ingredient_overrides : [];
    await updateUser(phone, {
      pending_action: null,
      ingredient_overrides: [...existing.filter((o) => o?.tag !== tag), {
        tag, action: 'allow', source: 'variance_ask', confirmed_at: new Date().toISOString(),
      }],
    }, env);
    await sendMessage(phone, `Got it — I won't flag that for you anymore. If that ever changes, just tell me 🙏🏾`, env);
  }
  return true;
}

async function resolveJainCustomizePick({ phone, trimmed, user, env, pending }) {
  const norm = trimmed.toLowerCase();
  const idx = /^[1-9]$/.test(norm) ? Number(norm) - 1 : -1;
  const tag = idx >= 0 ? pending.choices[idx] : null;
  if (!tag) return false;

  const existing = Array.isArray(user.ingredient_overrides) ? user.ingredient_overrides : [];
  const currentlyAllowed = existing.some((o) => o?.tag === tag && o?.action === 'allow');
  const updatedOverrides = currentlyAllowed
    ? existing.filter((o) => o?.tag !== tag)
    : [...existing.filter((o) => o?.tag !== tag), {
        tag, action: 'allow', source: 'self_serve', confirmed_at: new Date().toISOString(),
      }];
  // Mirrors the row's own action verb ("Tap to allow"/"Tap to avoid") so
  // the confirmation doesn't switch framing mid-flow.
  const confirmLine = currentlyAllowed
    ? `Got it — I'll go back to avoiding that for you 🙏🏾`
    : `Got it — I'll allow that for you from now on 🙏🏾`;
  // Spread the real user so overlayCategoryFor (inside
  // buildOverlayCustomizePicker) can still resolve religious_overlay/
  // community — only ingredient_overrides needs the just-toggled value.
  const { body, buttonLabel, rows, tags } = buildOverlayCustomizePicker({ ...user, ingredient_overrides: updatedOverrides });
  const rec = serializePending({ need: 'jain_customize_pick', intent: pending.intent, choices: tags });
  await updateUser(phone, {
    ingredient_overrides: updatedOverrides,
    pending_action: rec || null,
  }, env);
  user.pending_action = rec || null;
  await sendMessage(phone, confirmLine, env);
  if (rec) {
    await sendList(phone, body, buttonLabel, rows, env, `${body}\n\n${rows.map((r) => `${r.id} — ${r.title} (${r.description})`).join('\n')}`);
  }
  return true;
}

// ── Registry ─────────────────────────────────────────────────────────────────

const HANDLERS = {
  delete_confirm: resolveDeleteConfirm,
  reset_confirm: resolveResetConfirm,
  remove_confirm: resolveRemoveConfirm,
  rule_remove_pick: resolveRuleRemovePick,
  kitchen_report_offer: resolveKitchenReportOffer,
  diet_pick: resolveDietPick,
  category_pick: resolveCategoryPickReply,
  variance_pick: resolveVariancePick,
  jain_customize_pick: resolveJainCustomizePick,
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
export const EARLY_NEEDS = ['delete_confirm', 'reset_confirm', 'remove_confirm', 'rule_remove_pick', 'kitchen_report_offer'];
export const PROFILE_ASK_NEEDS = ['diet_pick', 'category_pick', 'variance_pick', 'jain_customize_pick'];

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
  return handler({ ...params, trimmed });
}
