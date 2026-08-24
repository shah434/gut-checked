// ============================================
// route-profile-fallback.js — Claude PROFILE-COMMAND router (fallback only)
// ============================================
// Same shape and same gate as route-fallback.js (worker.js's `ambiguous`
// block), extended to a second concern: a real profile-management request
// phrased in a way none of commands.js's regexes anticipated. Live bugs,
// 2026-08-22: "Clear my allergens" and "Clear my diet" both dead-ended to
// the food journey and asked for a label photo, because "allergen" and
// "clear" were simply words nobody had thought to add to a pattern yet.
// route-fallback.js's own existing fix for that shape of miss (sunset vs
// restaurant) is a Haiku call with a fixed, validated output enum — this is
// the same fix, widened to profile commands.
//
// THE ONE RULE THIS FILE EXISTS TO ENFORCE: Claude never executes anything.
// It reads one message and returns ONE LABEL from a fixed, closed set
// (ACTIONS below). Every label maps to an ALREADY-BUILT, ALREADY-SHIPPED
// function — the exact same function the matching regex would have called
// had it matched. worker.js's dispatcher (see profileFallbackDispatch
// there) owns the label→function mapping; this file cannot call any of
// them itself, has no side effects, and returns plain data. An unrecognized
// or missing label is 'none' — caller changes nothing and the message falls
// through exactly as it does today.
// ============================================
import { callClaude } from './claude.js';

// The closed set of commands Claude may name. Keep this list, the prompt
// below, and worker.js's dispatch table in sync — a label with no matching
// dispatch entry is worse than the miss this file fixes, since now it FEELS
// handled (Claude answered) while nothing actually happened.
export const PROFILE_FALLBACK_ACTIONS = new Set([
  'profile_view', 'reset', 'clear_allergies', 'rules_picker', 'diet_menu', 'add_allergy', 'none',
]);

const ROUTER_PROMPT = `You are a command router for a WhatsApp diet-safety bot. A user's message did not match any of the bot's known phrasings. Your ONLY job is to decide which ONE existing command they meant — you are not answering their message, you are picking a label. Reply ONLY with compact JSON, no other text:
{"action":"<one of: profile_view|reset|clear_allergies|rules_picker|diet_menu|add_allergy|none>"}

What each command actually does, so you can match intent correctly:
- profile_view: shows the user their own current diet, allergies and rules. Read-only, changes nothing. Pick this ONLY for a clear first-person request about THEIR OWN account/settings — e.g. "what am I set as", "show my allergens", "what's on my profile". Do NOT pick this for a single bare word with no pronoun, verb, or question shape ("allergens", "diet") — that is exactly as likely to be a fragment of a food label the user is describing as a request about their account, and this bot has a deliberate rule to stay silent on that ambiguity rather than guess. Bare single words → none.
- reset: wipes the user's ENTIRE profile — diet, tradition, every rule, and scan history. Only for messages that clearly mean "start completely over" / "reset everything" / "wipe my whole profile". This only ARMS a yes/no confirmation, it never deletes anything itself, so it's fine to pick when genuinely meant.
- clear_allergies: clears ALL of the user's allergy/ingredient rules specifically — not their diet, not their whole profile. Only when "all" or the equivalent ("every rule", "everything I've flagged") is present alongside allergy/allergen/ingredient/rule wording.
- rules_picker: opens a list of the user's current rules so they can pick ONE (or some) to remove/change — for a vaguer "change/edit/remove/manage my allergies or rules" with no "all" and no specific ingredient named.
- diet_menu: opens the diet picker (vegetarian/vegan/eggetarian/Jain/etc.) — for "change/update/clear/reset my diet", picking a new diet, or anything about their DIET TYPE specifically (not allergy rules).
- add_allergy: the user wants to ADD a new allergy/rule but has not said which ingredient — e.g. "add an allergy", "I want to add a rule". If they DID name an ingredient ("I'm allergic to peanut"), that is handled elsewhere — pick none.
- none: anything else, including an ordinary food/ingredient/label question, small talk, or genuine ambiguity. When in doubt, pick none — a miss here just means the existing fallback behaviour continues unchanged, which is always safe.

Reply with JSON only.`;

// Returns { action } or null on any failure/invalid output (caller does
// nothing further — same as today).
export async function routeProfileFallback(text, env) {
  try {
    const raw = await callClaude(
      [{ role: 'user', content: text }],
      ROUTER_PROMPT,
      env
    );
    if (raw === null) return null; // API failure — caller falls through unchanged
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const parsed = JSON.parse(m[0]);
    if (!PROFILE_FALLBACK_ACTIONS.has(parsed.action)) return null;
    return { action: parsed.action };
  } catch (err) {
    console.log(`[profile-router] fail err=${err.message}`);
    return null;
  }
}
