// Handles "I'm BAPS", "change my strictness"/"change my diet" for Jain/BAPS.
// No Claude call — deterministic save + confirm. Neither community has a
// strictness-level concept anymore (BAPS strictness-removal migration
// completed Jain's own earlier one) — both default to the strictest
// ruleset and customize contextually via the per-scan variance-ask, or
// proactively via the self-serve picker below.

import { serializePending } from './pending.js';
import { sendMessage, sendList } from './whatsapp.js';
import { updateUser } from './database.js';
import { JAIN_NO_LEVELS_EXPLAINER, BAPS_NO_LEVELS_EXPLAINER } from './onboarding.js';
import { buildOverlayCustomizePicker } from './variance-ask.js';

export function profileUpdateClaims(user, intent, text) {
  return intent.journey === 'profile_update';
}

export async function handleProfileUpdate(phone, text, user, intent, env) {
  const isJain = user.community === 'jain';
  const isBaps = user.community === 'baps';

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
      const { body, buttonLabel, rows, tags } = buildOverlayCustomizePicker(user);
      const rec = serializePending({ need: 'jain_customize_pick', intent: { journey: 'food', params: {} }, choices: tags });
      if (rec) {
        await updateUser(phone, { pending_action: rec }, env);
        await sendList(phone, body, buttonLabel, rows, env, `${body}\n\n${rows.map((r) => `${r.id} — ${r.title} (${r.description})`).join('\n')}`);
      }
      return true;
    }
    // No strictness concept applies to any other community — nothing to show.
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
