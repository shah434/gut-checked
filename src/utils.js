// ============================================
// utils.js — Utility and helper functions v2.3
// ============================================
// Changes in v2.3:
//   - All USE_CASE blocks always included in static (cached) layer.
//     Two cache buckets total: one for Jain, one for BAPS.
//     Cache hits shared across all users of the same community.
//   - classifyQuery removed (dead code — classify.js + prompt_blocks replaced it)
//   - queryTypes parameter removed from buildSystemPrompt
// ============================================

import {
  CORE_IDENTITY,
  RULES_BAPS,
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

// Attribution footer for label-scan verdicts only. A forwarded verdict loses
// all context — this line survives the forward and carries the way back to the
// bot. Appended at SEND time only, never stored in history, so Claude never
// sees it and can't start mimicking it.
export function verdictFooter(isLabelScan, botLink) {
  if (!isLabelScan) return '';
  return `\n\n— Forward this to friends & family${botLink ? ` · ${botLink}` : ''}`;
}

// Wraps fetch with an AbortController timeout. Throws AbortError if exceeded.
export function fetchWithTimeout(url, options, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return fetch(url, { ...options, signal: controller.signal })
    .finally(() => clearTimeout(timer));
}

export function buildSystemPrompt(user, calendarData, sunData, searchSnippets = null) {
  // Two cache buckets: baps, general (everyone else — disclosure mode or a
  // confirmed profile, INCLUDING Jain since the Jain migration — Jain no
  // longer has its own strictness-framed rule block; Claude's job for Jain
  // is now the same as for any other confirmed profile: tag ingredients,
  // the verdict itself is code-computed from CATEGORIES.jain).
  const isJain = user.community === 'jain';
  const isBaps = user.community === 'baps';
  const rules = isBaps ? RULES_BAPS : RULES_GENERAL;

  // STATIC content — cached by Anthropic.
  // Always identical for the same community → reliable cache hits.
  const staticContent = CORE_IDENTITY + rules + ALL_USE_CASES;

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
Dietary profile: ${isBaps ? 'n/a — see community' : (dietProfile.profileLabel || 'not set — first scan, give a plain disclosure')}
Strictness: not applicable
Language: ${user.language || 'en'}
Observance: ${user.observance || 'none'}
City: ${user.city || 'not set'}
Today's date: ${today}`;

  // Jain restrictions, per-user (dynamic, never cached) — RULES_GENERAL is
  // shared across every non-BAPS user including confirmed-Vegan etc, so it
  // can't carry Jain specifics in its cached STATIC block. This is what
  // replaces RULES_JAIN's static threshold table for TEXT-only questions
  // (image scans don't need this — they're code-computed from the same
  // CATEGORIES.jain data via evaluateVerdict). Built from the same
  // restrictions/overrides the evaluator uses, so it can never drift.
  const jainRestriction = isJain ? dietProfile.restrictions.find((r) => r.category === 'jain') : null;
  const jainNote = jainRestriction
    ? (() => {
        const allowedTags = new Set(
          Object.entries(dietProfile.overrides).filter(([, action]) => action === 'allow').map(([tag]) => tag)
        );
        const avoid = jainRestriction.violatingTags.filter((t) => !allowedTags.has(t));
        const allowed = jainRestriction.violatingTags.filter((t) => allowedTags.has(t));
        // A bare tag id ("other_root_veg") is too abstract for Claude to map
        // a real food onto — it was seen conflating "other_root_veg" (allowed
        // for this user) with "potato" (still restricted) since both are
        // vaguely "root vegetables". Naming actual example foods from the
        // tag's own alias list (same data TAGS/watchlist.js already carries)
        // disambiguates without hand-maintaining a second list.
        const describeTag = (t) => {
          const label = t.replace(/_/g, ' ');
          const examples = TAGS[t]?.aliases?.slice(0, 5);
          return examples?.length ? `${label} (e.g. ${examples.join(', ')})` : label;
        };
        return `
JAIN RESTRICTIONS FOR THIS USER — authoritative, overrides any general Jain
knowledge you have (this reflects THIS user's own customized settings, which
may differ from generic Jain practice). Match foods to these categories by
their ACTUAL identity, not by vague association ("root vegetable" is not one
category here — potato and other root vegetables are listed and treated
separately, on purpose):
Avoid: ${avoid.map(describeTag).join('; ') || 'none'}
${allowed.length ? `Personally allowed for this user (their own override — do NOT flag these even though some Jain families avoid them): ${allowed.map(describeTag).join('; ')}\n` : ''}For a text-only question, answer using exactly this list, not your own general knowledge of Jain dietary rules. For a label/image scan, a separate system computes the verdict from this same data — your job there is just to tag ingredients accurately.`;
      })()
    : '';

  const calendar = calendarData
    ? `\nJAIN CALENDAR — NEXT 30 DAYS:\n${calendarData}
TITHI RULE: Never state the tithi name or that today is/isn't a tithi — that line is added separately. If today is a tithi, give ONLY a 2-line explanation of its dietary practice. Do not name it. Do NOT open with any greeting (no "Jai Jinendra", "🙏🏾", etc.) — a greeting is already added separately.
HISTORY WARNING: Conversation history may reference tithis from previous days. TODAY_IS_TITHI above is the only authoritative source for today's fasting status — do NOT infer it from anything mentioned in history.`
    : '';

  const sun    = sunData        ? `\n${sunData}`        : '';
  const search = searchSnippets ? `\n${searchSnippets}` : '';

  const dynamicContent = profile + jainNote + calendar + sun + search;

  return [
    {
      type: 'text',
      text: staticContent,
      // 5-min TTL (the default — no ttl key). Write premium is 1.25x vs 2x for
      // '1h'. Traffic is bursty (a few messages, then quiet for hours), so the
      // 1h window rarely amortised its higher write cost. If you ever raise this
      // back to '1h', also bump the cache_creation multiplier in claude.js to 2.
      cache_control: { type: 'ephemeral' },
    },
    {
      type: 'text',
      text: dynamicContent,
    },
  ];
}
