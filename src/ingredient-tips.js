// ============================================
// ingredient-tips.js — proactive "did you know" nudges (2026-08-10).
//
// The lighter half of what "Recall Triage"/"Reformulation Alerts" wanted —
// there is no recall data feed to build those on yet (see MEMORY.md), but a
// short factual note about something the user has ALREADY scanned needs
// nothing external: just their own scan_history and a small, hand-verified
// tip library.
//
// NO OPT-IN NEEDED, and this is a deliberate design change from the earlier
// proposal in this session. WhatsApp's 24-hour customer-service window lets
// a business send ANY free-form message once the user has messaged first —
// the marketing/utility template restriction only applies OUTSIDE that
// window. So the gate is purely a timing check: is the session still open.
// Cut at 23 hours, not 24, for a 1-hour safety margin so a cron tick landing
// right at the edge never fires just past the actual close. Same
// last_message_at field and the same DAY_MS-style math reminders.js already
// uses for its (opt-in) sunset/tithi reminders — one hour tighter here
// because this content is fully opportunistic, not something the user
// explicitly asked to be told.
//
// RATE-LIMITED regardless of how many eligible tags a user has —
// COOLDOWN_MS caps this at once per week per user. This is unsolicited
// content riding an open session; repeated unwanted messages are exactly
// what gets a number blocked/reported by recipients, which directly
// degrades the WhatsApp Business number's quality rating and throttles how
// many people it's allowed to message at all. A quiet number beats a loud
// one that gets throttled — this is a real operational risk, not just an
// annoyance risk, so the cooldown is conservative on purpose.
//
// Tips are sourced from the user's OWN scan history — never a random or
// unrelated fact, always something they personally encountered — and every
// entry below was checked against a live web search before being written,
// not typed from memory (same discipline as tonight's other content:
// E-numbers, FSSAI thresholds). Each hedges where the underlying science is
// genuinely mixed (BHA/BHT, phosphoric acid/bone density) rather than
// stating a settled answer that isn't settled.
// ============================================

import { fetchTipCandidates, updateUser } from './database.js';
import { fetchRecentFlaggedTags } from './scan-history.js';
import { sendMessage } from './whatsapp.js';
import { hashPhone } from './utils.js';

// Small and hand-picked (the tags a scan is most likely to actually flag),
// not exhaustive — same "ships small, ready to extend" move as the swap
// seed table. Add an entry only after checking the claim live; this content
// goes out unprompted, so it carries more weight than a passive footnote.
export const TIP_TEXT = {
  palm_oil: "Palm oil shows up in a huge share of packaged snacks because it's cheap, shelf-stable, and semi-solid at room temperature without needing hydrogenation. It's the most-produced vegetable oil in the world — most of the global supply comes from Indonesia and Malaysia.",
  gelatin: "Gelatin is made by boiling down animal bones, skin, and connective tissue — usually from cows or pigs. It's why gummy candy, marshmallows, and some yogurts aren't vegetarian by default, even when nothing else on the label looks like meat.",
  msg: "MSG (monosodium glutamate) is the sodium salt of glutamic acid, an amino acid your body already produces and uses. The FDA classifies it as generally recognized as safe (GRAS) — decades of controlled studies have failed to confirm the \"MSG symptom complex\" some people report, though the FDA's own review didn't rule out a small sensitive subgroup.",
  bha_bht: "BHA and BHT are synthetic preservatives that stop fats from turning rancid. Both are still FDA-approved (GRAS) in the US — but the EU has banned BHT in food outright and restricts BHA to specific categories at capped levels, classifying both as suspected endocrine disruptors. The FDA opened a new safety review of BHA in 2026.",
  sodium_benzoate: "Sodium benzoate is a common preservative in acidic drinks and foods. In the presence of vitamin C, heat, and light, it can form small amounts of benzene (a known carcinogen) — which is why several major soft drink makers reformulated their recipes after the FDA flagged the issue in the 2000s.",
  artificial_sweetener: "Artificial sweeteners (aspartame, sucralose, acesulfame-K, saccharin) are hundreds of times sweeter than sugar by weight, so a tiny amount replaces a lot of calories. All four are FDA-approved — aspartame specifically requires a bold \"PHENYLKETONURICS: CONTAINS PHENYLALANINE\" warning, because people with the rare genetic condition PKU can't process one of its building blocks.",
  sulfites: "Sulfites are used to stop dried fruit, wine, and some packaged foods from browning, and to slow microbial growth. The FDA requires them to be declared on the label above 10 parts per million — they're one of the more common triggers of asthma-related reactions in sensitive people even at low levels.",
  phosphoric_acid: "Phosphoric acid gives colas their sharp, tangy edge. The long-running Framingham Osteoporosis Study found cola drinkers — but not drinkers of other sodas — had noticeably lower bone density, though only in women, and later studies haven't consistently confirmed a direct cause. The evidence here is genuinely mixed, not settled.",
};

// The first tag WITH a tip, from the user's own recent scans, most recent
// scan first. `recentFlaggedTags` is an array of per-scan tag arrays (see
// fetchRecentFlaggedTags) — never a flattened/deduped set, so "most recent"
// stays meaningful.
export function pickTipTag(recentFlaggedTags) {
  for (const tags of recentFlaggedTags || []) {
    for (const tag of tags || []) {
      if (TIP_TEXT[tag]) return tag;
    }
  }
  return null;
}

export function renderTip(tag) {
  const text = TIP_TEXT[tag];
  return text ? `💡 Did you know? ${text}` : null;
}

export const SESSION_WINDOW_MS = 23 * 60 * 60 * 1000; // 23h — 1h under WhatsApp's 24h window
export const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // at most one tip per user per week

// Pure — easy to test without touching the network. `user` needs
// last_message_at and (optionally) last_ingredient_tip_at.
export function isEligibleForTip(user, nowMs = Date.now()) {
  if (!user?.last_message_at) return false;
  const sessionOpen = (nowMs - Date.parse(user.last_message_at)) <= SESSION_WINDOW_MS;
  if (!sessionOpen) return false;
  if (user.last_ingredient_tip_at && (nowMs - Date.parse(user.last_ingredient_tip_at)) < COOLDOWN_MS) return false;
  return true;
}

// ── Cron dispatch ────────────────────────────────────────────────────────────
// Called from the same 15-min cron as dispatchDueReminders (worker.js), under
// its own KV lock so a slow tip pass never blocks reminder sends or vice
// versa. Best-effort throughout: one user's send/lookup failure never stops
// the batch, same convention as dispatchDueReminders.
export async function dispatchIngredientTips(env, now = new Date()) {
  const nowMs = now.getTime();
  const sinceIso = new Date(nowMs - SESSION_WINDOW_MS).toISOString();
  const candidates = await fetchTipCandidates(env, sinceIso);
  let sent = 0, skipped = 0;

  for (const u of candidates) {
    if (!isEligibleForTip(u, nowMs)) { skipped++; continue; }

    const recentTags = await fetchRecentFlaggedTags(u.phone_number, env);
    const tag = pickTipTag(recentTags);
    if (!tag) continue; // nothing this user scanned has a tip yet — not an error

    const text = renderTip(tag);
    try {
      await sendMessage(u.phone_number, text, env);
      await updateUser(u.phone_number, { last_ingredient_tip_at: now.toISOString() }, env);
      console.log(`[tip] sent tag=${tag} to=${await hashPhone(u.phone_number)}`);
      sent++;
    } catch (err) {
      console.log(`[tip] send_error to=${await hashPhone(u.phone_number)} err=${err.message}`);
    }
  }
  console.log(`[tip] dispatch_done candidates=${candidates.length} sent=${sent} skipped=${skipped}`);
}
