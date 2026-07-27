// ============================================
// utils.js — Utility and helper functions v2.4
// ============================================
// Changes in v2.4 (BAPS strictness removal): the static prompt is ONE
// shared bucket now (RULES_GENERAL for everyone) — RULES_BAPS is gone, same
// as RULES_JAIN before it. BAPS specifics are dynamic per-user now
// (buildOverlayNote), same mechanism Jain already used.
// Changes in v2.3:
//   - All USE_CASE blocks always included in static (cached) layer.
//   - classifyQuery removed (dead code — classify.js + prompt_blocks replaced it)
//   - queryTypes parameter removed from buildSystemPrompt
// ============================================

import {
  CORE_IDENTITY,
  RULES_GENERAL,
  USE_CASE_GENERAL,
  USE_CASE_LABEL_SCAN,
  USE_CASE_RESTAURANT,
  USE_CASE_SUBSTITUTION,
  USE_CASE_MEDICINE,
  USE_CASE_FASTING,
  USE_CASE_CALENDAR,
} from './prompts.js';
import { effectiveRestrictions } from './profiles.js';
import { TAGS } from './watchlist.js';

// All use cases joined once — this is the constant static block per community.
const ALL_USE_CASES =
  USE_CASE_GENERAL +
  USE_CASE_LABEL_SCAN +
  USE_CASE_RESTAURANT +
  USE_CASE_SUBSTITUTION +
  USE_CASE_MEDICINE +
  USE_CASE_FASTING +
  USE_CASE_CALENDAR;

// Returns history as real conversation turns (oldest first) for the messages
// array. The caller appends the current user message at the end.
// Using real turns gives Claude proper multi-turn context vs flat text in the
// system prompt.
export function buildHistoryMessages(user) {
  const messages = [];
  const pairs = [
    [user.history_3_q, user.history_3_a],
    [user.history_2_q, user.history_2_a],
    [user.history_1_q, user.history_1_a],
  ];
  for (const [q, a] of pairs) {
    if (q && a) {
      messages.push({ role: 'user', content: q });
      messages.push({ role: 'assistant', content: a });
    }
  }
  return messages;
}

// Builds the fields object to pass to updateUser for history rotation.
// Call after every Claude response so all journeys save history.
export function buildHistoryUpdate(user, question, answer) {
  // stripLoneSurrogates AFTER the slice: truncating at 500 chars can cut through
  // an emoji's surrogate pair, and the leftover lone surrogate would later break
  // the Claude request JSON when this history is replayed.
  const q = stripLoneSurrogates((question || '').slice(0, 500));
  const a = stripLoneSurrogates((answer || '').slice(0, 500));
  return {
    history_1_q: q,
    history_1_a: a,
    history_2_q: user.history_1_q || '',
    history_2_a: user.history_1_a || '',
    history_3_q: user.history_2_q || '',
    history_3_a: user.history_2_a || '',
    message_count: (user.message_count || 0) + 1,
  };
}

export function stripTags(text) {
  return (text || '').replace(/<[^>]*>/g, '').trim();
}

// Remove unpaired UTF-16 surrogates. A .slice() through an emoji (a surrogate
// pair like 🙏🏾) leaves a lone surrogate; JSON.stringify escapes it to \udXXX
// and the Claude API rejects the body with "no low surrogate in string" (400).
// Strip both a lone high surrogate not followed by a low one, and a lone low
// surrogate not preceded by a high one.
export function stripLoneSurrogates(text) {
  return (text || '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
}

// Short stable hash for phone numbers — the ONLY identifier that may appear in
// logs and the events table. Never log a raw phone number. Memoized because the
// same phone is hashed many times per request across modules.
const phoneHashCache = new Map();
export async function hashPhone(phone) {
  const p = phone || '';
  const cached = phoneHashCache.get(p);
  if (cached) return cached;
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(p));
  const h = Array.from(new Uint8Array(buf))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 8);
  if (phoneHashCache.size < 1000) phoneHashCache.set(p, h);
  return h;
}

// For unset users: Claude sometimes opens with ✋ NOT SAFE (a Step 1 verdict)
// for a level-dependent food like alcohol, then self-corrects to the proper
// threshold line ("✅ SAFE if you're Flexible..."). The opening NOT SAFE
// paragraph is wrong — strip it and keep only the threshold line.
export function stripLeadingFalseVerdict(text) {
  if (!/^✋\s*NOT SAFE/i.test((text || '').trimStart())) return text || '';
  const thresholdMatch = text.match(/((?:✅|✋)[^\n]*if you'?re\b[\s\S]+)/i);
  if (!thresholdMatch) return text;
  return thresholdMatch[1].trim();
}

// Remove any strictness/level menu Claude generated on its own. The prompt tells
// it the system appends that question automatically, but it sometimes tacks on
// "Which level fits you best?\n1 — Very Strict … 5 — Relaxed". We own the ask
// (capped per-user), so this strips Claude's version unconditionally — leaving
// the verdict intact. Our own question, when appended, comes AFTER this runs.
export function stripLevelMenu(text) {
  return (text || '')
    // A "pick your level" question line.
    .replace(/^[^\n]*\b(?:which|what'?s|pick your|choose your)\b[^\n]*\b(?:level|strict\w*)\b[^\n]*\?\s*$/gim, '')
    .replace(/^[^\n]*\blevel fits you\b[^\n]*$/gim, '')
    // Bare numbered level-menu lines: "1 — Very Strict", "5 — Relaxed", etc.
    .replace(/^\s*[1-5]\s*[—–-]\s*(?:very strict|strict|moderate|flex(?:ible)?|relaxed)\b.*$/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Interactive replies (button taps / list picks) carry a payload id we chose
// at send time. IDs are always the exact token the typed flow already accepts
// ("1".."3", "yes", "YES"), so normalizing a tap to plain text makes every
// pending, guard, and classifier work unchanged. Returns null when the
// message isn't interactive or carries nothing usable.
export function extractInteractiveText(message) {
  if (!message) return null;
  if (message.type === 'interactive') {
    return message.interactive?.button_reply?.id
        ?? message.interactive?.list_reply?.id
        ?? null;
  }
  if (message.type === 'button') { // legacy template quick-reply shape
    return message.button?.payload ?? message.button?.text ?? null;
  }
  return null;
}

// Wraps fetch with an AbortController timeout. Throws AbortError if exceeded.
export function fetchWithTimeout(url, options, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(url, { ...options, signal: controller.signal })
    .finally(() => clearTimeout(timer));
}

// Per-user restrictions note (dynamic, never cached) for an overlay with its
// own variance points (jain, baps) — RULES_GENERAL is shared across every
// user including confirmed-Vegan etc, so it can't carry per-overlay
// specifics in its cached STATIC block. Built from the same
// restrictions/overrides verdict-eval.js uses, so it can never drift.
// Replaces the old level-conditional static rule tables (RULES_JAIN,
// RULES_BAPS) for TEXT-only questions — image scans don't need this,
// they're code-computed via evaluateVerdict from the same CATEGORIES data.
// A bare tag id ("other_root_veg") is too abstract for Claude to map a real
// food onto — it was seen conflating "other_root_veg" (allowed for this user)
// with "potato" (still restricted) since both are vaguely "root vegetables".
// Naming actual example foods from the tag's own alias list (the same data
// watchlist.js already carries) disambiguates without hand-maintaining a
// second list. Capped at 2 (was 5, cost review) — these blocks are the ONE
// uncached, per-message part of the prompt.
function describeTag(t) {
  const tagLabel = t.replace(/_/g, ' ');
  const examples = TAGS[t]?.aliases?.slice(0, 2);
  return examples?.length ? `${tagLabel} (e.g. ${examples.join(', ')})` : tagLabel;
}

function buildOverlayNote(dietProfile, categoryId, label) {
  const restriction = dietProfile.restrictions.find((r) => r.category === categoryId);
  if (!restriction) return '';
  const allowedTags = new Set(
    Object.entries(dietProfile.overrides).filter(([, action]) => action === 'allow').map(([tag]) => tag)
  );
  const avoid = restriction.violatingTags.filter((t) => !allowedTags.has(t));
  const allowed = restriction.violatingTags.filter((t) => allowedTags.has(t));
  // A bare tag id ("other_root_veg") is too abstract for Claude to map a
  // real food onto — it was seen conflating "other_root_veg" (allowed for
  // this user) with "potato" (still restricted) since both are vaguely
  // "root vegetables". Naming actual example foods from the tag's own
  // alias list (same data TAGS/watchlist.js already carries) disambiguates
  // without hand-maintaining a second list. Capped at 2 (was 5, cost
  // review) — this block is the ONE uncached, per-message part of the
  // prompt; disambiguation needs one or two concrete examples to break
  // the "root vegetable" ambiguity, not five.
  return `
${label} RESTRICTIONS FOR THIS USER — authoritative, overrides any general ${label} knowledge you have (this reflects THIS user's own customized settings, which may differ from generic ${label} practice). Match foods to these categories by their ACTUAL identity, not by vague association:
Avoid: ${avoid.map(describeTag).join('; ') || 'none'}
${allowed.length ? `Personally allowed for this user (their own override — do NOT flag these even though some ${label} families avoid them): ${allowed.map(describeTag).join('; ')}\n` : ''}For a text-only question, use this list rather than your own general knowledge of ${label} dietary rules — but it is not the user's WHOLE profile: their allergies and personal ingredient rules are listed separately above and apply just as much. For a label/image scan, a separate system computes the verdict from this same data — your job there is just to tag ingredients accurately.`;
}

// The user's OWN allergy and ingredient rules — everything except the
// religious overlay, which buildOverlayNote already covers in detail.
//
// This block did not exist until 2026-07-27, and its absence caused a live
// failure in BOTH directions. The prompt carried only a one-line summary
// ("Dietary profile: Vegetarian, Jain"), so:
//   - A Jain user with NO allergies asked "can I eat peanut butter" and was
//     told "NOT SAFE — your profile shows a peanut allergy". Nothing in the
//     prompt mentioned peanut; Claude filled the gap with a plausible-sounding
//     rule the user did not have.
//   - Worse, and latent: a user who DID have a declared peanut allergy got a
//     JAIN RESTRICTIONS block instructing "answer using exactly this list",
//     and that list holds the overlay's tags only — peanut is not among them.
//     The prompt was actively steering a text answer AWAY from a declared
//     allergen, against the zero-false-negative stance (P1-82).
//
// Built from effectiveRestrictions — the same source evaluateVerdict uses —
// so a text answer and a label scan can never disagree about what this user
// avoids. The empty case is stated OUT LOUD rather than omitted: silence is
// what Claude filled in with an invented allergy, and "none declared" is the
// one sentence that makes inventing one obviously wrong.
// Conversation history is replayed as real assistant turns
// (buildHistoryMessages), so a reply from BEFORE a rule changed is still in
// the context window for the next three messages. That is not an edge case
// now that removal is a first-class flow: every "Done — peanut unflagged"
// leaves an earlier turn behind that still asserts the allergy. Same
// discipline as the tithi block's HISTORY WARNING — name which source wins.
const HISTORY_PRECEDENCE =
  'Conversation history may mention rules this user has since added or removed. '
  + 'This block is the current, authoritative list — ignore any claim in an '
  + 'earlier turn that contradicts it.';

function buildPersonalRulesNote(dietProfile, overlayCategoryId, describeTag) {
  const allowedTags = new Set(
    Object.entries(dietProfile.overrides).filter(([, action]) => action === 'allow').map(([tag]) => tag)
  );
  // Diet identities (Vegetarian/Vegan/Eggless) are already in the profile
  // label and in the shared rules block; repeating their whole trigger list
  // here would be a large per-message cost for nothing. This block is about
  // what makes THIS user different from that baseline.
  const SKIP = new Set([overlayCategoryId, 'vegetarian', 'vegan', 'eggless']);
  const own = (dietProfile.restrictions || []).filter((r) => !SKIP.has(r.category));

  if (!own.length) {
    return `
THIS USER'S OWN ALLERGY / INGREDIENT RULES: none declared.
Do not state or imply that they have an allergy or ingredient rule. If they ask whether they can eat something, judge it on their diet and tradition above and say plainly that they have no allergy on file — never invent one.
${HISTORY_PRECEDENCE}`;
  }

  const lines = own.map((r) => {
    const tags = (r.violatingTags || []).filter((t) => !allowedTags.has(t));
    if (!tags.length) return null;
    // Humanized: a synthetic tag category (profiles.js `tag:onion`) is
    // labelled with the raw tag id, underscores and all.
    return `- ${String(r.label).replace(/_/g, ' ')}: ${tags.slice(0, 8).map(describeTag).join('; ')}`;
  }).filter(Boolean);

  if (!lines.length) {
    return `
THIS USER'S OWN ALLERGY / INGREDIENT RULES: none declared.
Do not state or imply that they have an allergy or ingredient rule. If they ask whether they can eat something, judge it on their diet and tradition above and say plainly that they have no allergy on file — never invent one.
${HISTORY_PRECEDENCE}`;
  }

  return `
THIS USER'S OWN ALLERGY / INGREDIENT RULES — authoritative, and they apply to
text questions exactly as much as to label scans. These are IN ADDITION to
their diet and tradition:
${lines.join('\n')}
Anything not on this list is not one of their rules — do not invent or assume
a restriction they have not declared.
${HISTORY_PRECEDENCE}`;
}

export function buildSystemPrompt(user, calendarData, sunData, searchSnippets = null) {
  // One shared static bucket for everyone — Jain and BAPS no longer have
  // their own strictness-framed rule block; Claude's job for both is now
  // the same as for any other confirmed profile: tag ingredients, the
  // verdict itself is code-computed from CATEGORIES.jain/CATEGORIES.baps.
  const isJain = user.religious_overlay === 'jain';
  const isBaps = user.religious_overlay === 'swaminarayan';

  // STATIC content — cached by Anthropic. Identical for every user now, so
  // this is effectively one shared cache bucket, not per-community.
  const staticContent = CORE_IDENTITY + RULES_GENERAL + ALL_USE_CASES;

  // DYNAMIC content — changes per message, never cached.
  const userTz = user.timezone || 'America/New_York';
  const today = new Date().toLocaleDateString('en-US', {
    timeZone: userTz,
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });

  // Dietary profile line: the pivot's actual base_diet/religious_overlay
  // description, so Claude knows who it's actually talking to. Jain now
  // resolves to a real profileLabel ('Jain') like any other overlay.
  const dietProfile = effectiveRestrictions(user);

  const profile = `
CURRENT USER PROFILE:
Community: ${isJain ? 'jain' : isBaps ? 'baps' : 'general'}
Dietary profile: ${dietProfile.profileLabel || 'not set — first scan, give a plain disclosure'}
Strictness: not applicable
Language: ${user.language || 'en'}
City: ${user.city || 'not set'}
Today's date: ${today}`;

  const overlayCategoryId = isJain ? 'jain' : isBaps ? 'baps' : null;
  const overlayNote = overlayCategoryId
    ? buildOverlayNote(dietProfile, overlayCategoryId, isJain ? 'JAIN' : 'BAPS')
    : '';
  // Allergies and personal ingredient rules, for EVERY user — including the
  // explicit "none declared" case. See buildPersonalRulesNote.
  const personalRules = buildPersonalRulesNote(dietProfile, overlayCategoryId, describeTag);

  const calendar = calendarData
    ? `\nJAIN CALENDAR — NEXT 30 DAYS:\n${calendarData}
TITHI RULE: Never state the tithi name or that today is/isn't a tithi — that line is added separately. If today is a tithi, give ONLY a 2-line explanation of its dietary practice. Do not name it. Do NOT open with any greeting (no "Jai Jinendra", "🙏🏾", etc.) — a greeting is already added separately.
HISTORY WARNING: Conversation history may reference tithis from previous days. TODAY_IS_TITHI above is the only authoritative source for today's fasting status — do NOT infer it from anything mentioned in history.`
    : '';

  const sun    = sunData        ? `\n${sunData}`        : '';
  const search = searchSnippets ? `\n${searchSnippets}` : '';

  // personalRules BEFORE the overlay note: the overlay block refers to it as
  // "listed separately above", and an allergy should be the first thing read.
  const dynamicContent = profile + personalRules + overlayNote + calendar + sun + search;

  return [
    {
      type: 'text',
      text: staticContent,
      // 1h TTL (cost-review decision, was 5-min). Two things changed since
      // the 5-min choice: the BAPS strictness-removal migration collapsed
      // what used to be per-community cache buckets (baps, general) into
      // ONE shared static block for every user — a single write now serves
      // the entire user base, not one community, so the 2x write premium
      // amortizes over far more reads. And Pantry Check/Kitchen Report are
      // explicitly designed to create multi-scan sessions, which is exactly
      // the traffic shape a longer TTL rewards. cacheWrite in claude.js is
      // bumped to 2 to match — keep them in sync if this ever changes back.
      cache_control: { type: 'ephemeral', ttl: '1h' },
    },
    {
      type: 'text',
      text: dynamicContent,
    },
  ];
}
