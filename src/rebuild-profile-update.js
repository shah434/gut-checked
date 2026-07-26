// Handles "I'm BAPS", "change my strictness"/"change my diet" for Jain/BAPS.
// No Claude call — deterministic save + confirm. Neither community has a
// strictness-level concept anymore (BAPS strictness-removal migration
// completed Jain's own earlier one) — both default to the strictest
// ruleset and customize contextually via the per-scan variance-ask, or
// proactively via the self-serve picker below.

import { serializePending } from './pending.js';
import { sendMessage, sendList, sendFlow } from './whatsapp.js';
import { updateUser } from './database.js';
import { JAIN_NO_LEVELS_EXPLAINER, BAPS_NO_LEVELS_EXPLAINER, DIET_PICKLIST, DIET_REPICK_BODY } from './onboarding.js';
import { buildOverlayCustomizePicker } from './variance-ask.js';
import { hasCustomizableVariancePoints, buildCustomizeFlowData } from './flow-customize.js';

export function profileUpdateClaims(user, intent, text) {
  return intent.journey === 'profile_update';
}

// The original tap-one-toggle-repeat picker (list message + pending_action)
// — kept as the send path for anyone without FLOW_CUSTOMIZE_ID set, and as
// the fallback when a Flow send itself fails (sendFlow's fallback param).
async function sendListCustomizePicker(phone, user, env) {
  const { body, buttonLabel, rows, tags } = buildOverlayCustomizePicker(user);
  const rec = serializePending({ need: 'jain_customize_pick', intent: { journey: 'food', params: {} }, choices: tags });
  if (rec) {
    await updateUser(phone, { pending_action: rec }, env);
    await sendList(phone, body, buttonLabel, rows, env, `${body}\n\n${rows.map((r) => `${r.id} — ${r.title} (${r.description})`).join('\n')}`);
  }
}

export async function handleProfileUpdate(phone, text, user, intent, env) {
  const isJain = user.religious_overlay === 'jain';
  const isBaps = user.religious_overlay === 'swaminarayan';

  // A stray level word ("very strict", "moderate", "flex") — classify.js
  // still recognizes these as habit/muscle-memory from before either
  // migration. For Jain/BAPS, explain the new model instead of silently
  // doing nothing (there's no overlay_strictness write anymore — the field
  // is meaningless for every community now). For anyone else, this was
  // never actionable anyway — fall through to normal routing.
  if (intent.params.strictness_level) {
    if (isJain || isBaps) {
      await updateUser(phone, { pending_action: null }, env);
      await sendMessage(phone, isJain ? JAIN_NO_LEVELS_EXPLAINER : BAPS_NO_LEVELS_EXPLAINER, env);
      return true;
    }
    return false;
  }

  // Level-less change request ("change my strictness"/"change my diet") →
  // explainer PLUS the self-serve ingredient picker — no level to pick, but
  // there IS a real list of current customizations to browse and toggle
  // (the proactive counterpart to the scan-triggered contextual ask — same
  // underlying ingredient_overrides data, different entry point).
  if (intent.params.ask_level) {
    if (isJain || isBaps) {
      await sendMessage(phone, isJain ? JAIN_NO_LEVELS_EXPLAINER : BAPS_NO_LEVELS_EXPLAINER, env);
      // Customize Flow (Phase 2): a proper checkbox screen, set several
      // ingredients at once, instead of the list picker's tap-one-toggle-
      // repeat. Only usable once the Flow is published in Meta's WhatsApp
      // Manager and its id is set as env.FLOW_CUSTOMIZE_ID (flows/customize.json
      // is the asset to publish there) — until then, or if there's nothing
      // to customize, falls straight back to the existing list picker.
      // No pending_action needed for the Flow path: unlike the list picker
      // (which needs a stored pending to interpret a bare numbered reply),
      // the flow submission arrives self-contained with everything selected.
      if (env.FLOW_CUSTOMIZE_ID && hasCustomizableVariancePoints(user)) {
        const flowData = buildCustomizeFlowData(user);
        await sendFlow(
          phone, env.FLOW_CUSTOMIZE_ID,
          'Customize your profile', 'Tap below to set which of these are OK for you.', 'Customize', 'CUSTOMIZE',
          flowData, env,
          () => sendListCustomizePicker(phone, user, env)
        );
        return true;
      }
      await sendListCustomizePicker(phone, user, env);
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
      await sendList(phone, DIET_REPICK_BODY, DIET_PICKLIST.buttonLabel, DIET_PICKLIST.rows, env, DIET_PICKLIST.fallbackText);
      return true;
    }
    return false;
  }

  // Fresh: explicit community declaration. Same cross-schema reasoning as
  // above — write religious_overlay (new column, present on both projects),
  // never the dropped-on-staging `community` column.
  const community = intent.params.community;
  if (community) {
    const religious_overlay = community === 'baps' ? 'swaminarayan' : 'jain';
    await updateUser(phone, { religious_overlay, pending_action: null }, env);
    const label = community === 'baps' ? 'BAPS' : 'Jain';
    await sendMessage(phone, `Got it 🙏🏾 set your community to ${label}. Ask me anything!`, env);
    return true;
  }

  return false;
}
