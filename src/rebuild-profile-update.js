// Handles "I'm BAPS", "change my strictness"/"change my diet" for Jain/BAPS.
// No Claude call — deterministic save + confirm. Neither community has a
// strictness-level concept anymore (BAPS strictness-removal migration
// completed Jain's own earlier one) — both default to the strictest
// ruleset and customize contextually via the per-scan variance-ask, or
// proactively via the self-serve picker below.

import { serializePending } from './pending.js';
import { sendMessage, sendList } from './whatsapp.js';
import { updateUser, PROFILE_WRITE_FAILED } from './database.js';
import { DIET_PICKLIST, DIET_REPICK_BODY, dietRowsFor, dietFallbackSuffix } from './onboarding.js';
import { sendProfileEditLink } from './pending-registry.js';
import { BASE_DIET_LABELS } from './profile-view.js';

export function profileUpdateClaims(user, intent, text) {
  return intent.journey === 'profile_update';
}

// A typed "change my diet"/"change my strictness" from a Jain/BAPS user now
// opens the FORM (2026-08-14). It used to send a tap-one-toggle-repeat
// WhatsApp list built by buildOverlayCustomizePicker, which is deleted: that
// was a second, worse implementation of the form's own tradition screen — it
// capped at 10 rows against a 13-option list, changed one thing per tap, and
// carried its own parser for typed names.
//
// The form shows every option at once, with labels that say what is in each
// ("Root vegetables (carrot, beetroot, radish, yam, taro…)"), and screen 3
// opens automatically for a user whose diet is already Jain or Swaminarayan.
//
// The fallback is the plain instruction rather than the old picker: there is
// deliberately no second way to do this now.
async function sendCustomizeLink(phone, user, env) {
  await sendProfileEditLink(phone, user, env, {
    body: "Here's everything you can turn on or off",
    displayText: 'Customize my diet',
    fallback: () => sendMessage(
      phone,
      `Tell me what to change and I'll do it — like "onion is fine for me" or "flag mushrooms"`,
      env,
    ),
  });
}

export async function handleProfileUpdate(phone, text, user, intent, env) {
  const isJain = user.religious_overlay === 'jain';
  const isBaps = user.religious_overlay === 'swaminarayan';

  // The `strictness_level` branch was DELETED 2026-07-28 with strictness.js.
  // classify.js no longer produces that param at all: a stray level word
  // ("very strict", "moderate", "flex") now sets ask_level, so it lands in
  // the SAME customize picker below instead of reaching an explainer that
  // only described a feature which no longer existed.

  // Level-less change request ("change my strictness"/"change my diet") →
  // explainer PLUS the self-serve ingredient picker — no level to pick, but
  // there IS a real list of current customizations to browse and toggle
  // (the proactive counterpart to the scan-triggered contextual ask — same
  // underlying ingredient_overrides data, different entry point).
  if (intent.params.ask_level) {
    if (isJain || isBaps) {
      await sendCustomizeLink(phone, user, env);
      return true;
    }
    // No strictness concept applies to any other community — but "change my
    // diet" still has something real to offer: the same diet re-pick list
    // the profile-view quick-edit BUTTON already fires (DIET_REPICK_BODY /
    // DIET_PICKLIST, commands.js's 'profile_change_diet' handler). Without
    // this, returning false here fell through to Claude's own "Say 'change
    // my diet'..." fallback text (prompts.js, item 1's fix) — which loops
    // back on itself verbatim for anyone who typed exactly that phrase, a
    // real bug this session's live-testing surfaced (unrelated to the
    // KV-invalidate change on this branch, but caught during its staging
    // round the same way item 1's strictness-leftovers bug was).
    const rec = serializePending({ need: 'diet_pick', intent: { journey: 'food', params: {} } });
    if (rec) {
      await updateUser(phone, { pending_action: rec }, env);
      // Same fix as commands.js's "change my diet" (2026-08-14) — one rule,
      // in dietRowsFor: a user re-picking already HAS a diet, so "Skip for
      // now" is not one of the answers.
      await sendList(phone, DIET_REPICK_BODY, DIET_PICKLIST.buttonLabel, dietRowsFor(user), env,
        DIET_REPICK_BODY + dietFallbackSuffix(user));
      return true;
    }
    return false;
  }

  // B45 (2026-09-17): leaving a tradition by chat. Before this, "I am not Jain
  // anymore" was a silent no-op — the overlay stayed on and nothing said so.
  //
  // Clears the OVERLAY ONLY. The base diet and every allergy survive, which is
  // what the picker already does when you choose a plain diet (11.7.4), so
  // both routes out of a tradition now land in the same state.
  if (intent.params.community_remove) {
    const had = user?.religious_overlay;
    if (!had) {
      await sendMessage(phone, `You don't have a tradition set right now — nothing to remove.`, env);
      return true;
    }
    const label = had === 'swaminarayan' ? 'BAPS' : 'Jain';
    // Checked, same reasoning as the declaration below: this tells the user a
    // whole rule set no longer applies. Being wrong about that in the loosening
    // direction is the worse half.
    // The overlay was CARRYING the diet confirmation. When B44's additive path
    // set the tradition it wrote `confirmed_profiles = nonDietEntries`,
    // dropping 'vegan' from the list, because `hasConfirmedDiet` returns true
    // for any user with an overlay (profiles.js:101). Clearing the overlay
    // therefore dropped the user out of confirmed state, and the profile read
    // "Diet: not set yet — checking as vegan for now" for someone who had said
    // "I am vegan" four messages earlier. Caught live on the first run of this
    // fix, not by the unit tests.
    //
    // Re-assert the base diet in confirmed_profiles, which is exactly what the
    // picker writes when you choose a plain diet — so both routes out of a
    // tradition land in the same state.
    const existing = Array.isArray(user?.confirmed_profiles) ? user.confirmed_profiles : [];
    const fields = { religious_overlay: null, pending_action: null };
    if (user?.base_diet && !existing.includes(user.base_diet)) {
      fields.confirmed_profiles = [...existing, user.base_diet];
    }
    const { ok } = await updateUser(phone, fields, env);
    if (!ok) {
      await sendMessage(phone, PROFILE_WRITE_FAILED, env);
      return true;
    }
    Object.assign(user, fields);
    const dietLabel = BASE_DIET_LABELS[user?.base_diet] || 'your diet';
    await sendMessage(
      phone,
      `Done — I've removed your ${label} rules. You're still set as ${dietLabel}, and your allergies are unchanged.`,
      env
    );
    return true;
  }

  // Fresh: explicit community declaration. Same cross-schema reasoning as
  // above — write religious_overlay (new column, present on both projects),
  // never the dropped-on-staging `community` column.
  const community = intent.params.community;
  if (community) {
    const religious_overlay = community === 'baps' ? 'swaminarayan' : 'jain';
    // B1 audit (2026-09-17) — checked. Same reasoning as the tradition ask in
    // pending-registry.js: this sets the user's community, and the line below
    // tells them it is set. A silent failure leaves them believing a whole
    // rule set applies when it does not.
    const { ok: communityWriteOk } = await updateUser(
      phone, { religious_overlay, pending_action: null }, env
    );
    if (!communityWriteOk) {
      await sendMessage(phone, PROFILE_WRITE_FAILED, env);
      return true;
    }
    const label = community === 'baps' ? 'BAPS' : 'Jain';
    await sendMessage(phone, `Got it — set your community to ${label}. Ask me anything!`, env);
    return true;
  }

  return false;
}
