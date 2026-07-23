// Handles "make me strict", "I'm BAPS", and 1/2/3 replies to the strictness ask.
// No Claude call — deterministic save + confirm.

import { readPending, serializePending } from './pending.js';
import { sendMessage, sendButtons, sendList } from './whatsapp.js';
import { updateUser } from './database.js';
import { parseStrictnessInput, labelFor } from './profiles.js';
import { getStrictnessButtons, JAIN_NO_LEVELS_EXPLAINER } from './onboarding.js';
import { buildOverlayCustomizePicker } from './variance-ask.js';

// Claims when:
//   a) fresh profile_update intent (explicit statement)
//   b) pending.need === 'strictness' AND text is a valid reply
export function profileUpdateClaims(user, intent, text) {
  if (intent.journey === 'profile_update') return true;
  if (intent.journey !== 'food') return false;
  const pending = readPending(user.pending_action);
  if (!pending || pending.need !== 'strictness') return false;
  return parseStrictnessInput(text) !== null;
}

export async function handleProfileUpdate(phone, text, user, intent, env) {
  const pending = readPending(user.pending_action);
  // Jain has no strictness-level concept anymore (Jain migration Phase 3) —
  // it defaults to the strictest ruleset and customizes contextually via the
  // per-scan variance-ask instead. Checked once, guards both branches below.
  const isJain = user.community === 'jain';

  // Fresh explicit declaration takes priority — classify already extracted the level.
  // Check this BEFORE pending so "set my strictness to strict" always wins over
  // a stale pending strictness ask.
  const strictness = intent.params.strictness_level
    // Fallback: 1–3 reply to a pending strictness ask
    || (pending?.need === 'strictness' ? parseStrictnessInput(text) : null);
  if (strictness && isJain) {
    // Stale pending / a level word from an old habit — explain the new
    // model instead of writing now-meaningless overlay_strictness data.
    await updateUser(phone, { pending_action: null }, env);
    await sendMessage(phone, JAIN_NO_LEVELS_EXPLAINER, env);
    return true;
  }
  if (strictness) {
    // Write the new pivot column only (overlay_strictness) — the old
    // `strictness` column was dropped in migration 007 on staging (prod
    // still has it but reads overlay_strictness first anyway, per
    // effectiveRestrictions' cross-schema fallback), so writing to it here
    // 400s on staging and leaves this pending record stuck forever.
    await updateUser(phone, { overlay_strictness: strictness, pending_action: null }, env);
    await sendMessage(phone, `Got it 🙏🏾 set you to *${labelFor(strictness)}*.\n\nYou can always change your diet by writing *change my diet*.`, env);
    return true;
  }

  // Level-less change request ("change my strictness") → show the picker
  // buttons and arm the strictness pending, so the tap (or typed digit/word)
  // resolves through the exact same path as the reactive ask. Jain gets the
  // explainer PLUS the self-serve ingredient picker instead — no level to
  // pick, but there IS a real list of their current customizations to browse
  // and toggle (the proactive counterpart to the scan-triggered contextual
  // ask — same underlying ingredient_overrides data, different entry point).
  if (intent.params.ask_level) {
    if (isJain) {
      await sendMessage(phone, JAIN_NO_LEVELS_EXPLAINER, env);
      const { body, buttonLabel, rows, tags } = buildOverlayCustomizePicker(user);
      const rec = serializePending({ need: 'jain_customize_pick', intent: { journey: 'food', params: {} }, choices: tags });
      if (rec) {
        await updateUser(phone, { pending_action: rec }, env);
        await sendList(phone, body, buttonLabel, rows, env, `${body}\n\n${rows.map((r) => `${r.id} — ${r.title} (${r.description})`).join('\n')}`);
      }
      return true;
    }
    const rec = serializePending({ need: 'strictness', intent: { journey: 'food', params: {} } });
    if (rec) await updateUser(phone, { pending_action: rec }, env);
    const { body, buttons } = getStrictnessButtons(user.community);
    await sendButtons(phone, body, buttons, env);
    return true;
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
