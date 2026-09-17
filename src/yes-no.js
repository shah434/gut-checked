// ============================================
// yes-no.js — tiny, tight, deterministic yes/no recognizer for reply
// classification (2026-07-24). Complements pending-interpreter.js: the
// clearest, most universal affirmative/negative phrasings resolve HERE for
// free, so only genuinely ambiguous off-script replies spend a Haiku call.
//
// Deliberately TIGHT and length-guarded — this is NOT the place to chase
// every phrasing (that is exactly the open-ended regex treadmill the
// context-aware interpreter exists to escape). It only claims a reply it is
// certain about; everything else returns null and falls through to the
// interpreter. The set is closed and stable — universal yes/no words don't
// grow unboundedly the way "every way to ask for a restaurant" does — which
// is what makes expanding THIS safe where expanding intent regexes is not.
//
// Affirmative is checked before negative so "no problem" / "no worries"
// read as yes, not as a "no" that happens to start with the word "no".
//
// FULLY ANCHORED (^...$) on purpose — an earlier draft anchored only the
// START, which meant "ok but what about the sugar?" matched "ok" and was
// misclassified as a flat yes, silently swallowing the real question that
// followed it (caught before shipping, not in prod). Anchoring the whole
// string means this only ever claims a reply that IS one of these phrases,
// never one that merely opens with one — a longer sentence, however it
// starts, always falls through to the interpreter, which reads it in full.
// ============================================

const AFFIRMATIVE = /^(?:yes|yeah|yea|yep|yup|ya|sure|ok|okay|kk|fine|thats fine|that'?s fine|it'?s fine|its fine|sounds good|go ahead|please do|do it|yes please|no problem|no worries|absolutely|definitely|for sure|we eat (?:that|it|those|them)|i eat (?:that|it|those|them)|thats ok(?:ay)?|that'?s ok(?:ay)?|all good)$/i;

// B23 (2026-09-17) — a button's own LABEL must resolve when typed back.
//
// The removal follow-up sends { id: 'NO', title: "No, I'm done" }. Tapping
// works; typing the words the user is looking at fell through to "I can only
// check ingredients from a real label", while a bare "no" resolved fine.
// CLAUDE.md states the convention this breaks: "row/button ids ARE the
// option's own name ... so a tap and a typed name resolve through one path."
//
// Fixed HERE rather than at the button, for two reasons. Changing the id from
// 'NO' to the label would strand every confirmation already armed on someone's
// phone until it expires — the same reason the 2026-07-27 de-numbering kept
// accepting digits. And this recognizer is shared, so every button that uses
// this wording is covered at once instead of one site at a time.
//
// Bare "done" is deliberately NOT included: it is what someone types to mean
// "I've finished sending photos", which is not an answer to a yes/no question.
const NEGATIVE = /^(?:no|nope|nah|naw|never|avoid(?: it)?(?: always)?|don'?t|do ?not|not really|no thanks?|no thank you|we (?:don'?t|do ?not) eat (?:that|it|those|them)|i (?:don'?t|do ?not) eat (?:that|it|those|them)|keep (?:flagging|avoiding)(?: it)?|leave it|skip (?:it|that)|(?:no,? )?i'?m done|no,? i'?m done|that'?s all|thats all|nothing else)$/i;

// Returns 'yes' | 'no' | null. Only claims a reply short enough to
// plausibly BE a bare answer and nothing more — anything longer, or that
// doesn't match one of these phrases exactly, is left to the interpreter,
// which can read the whole thing in context. Trailing punctuation tolerated.
export function classifyYesNo(text) {
  const t = (text || '').trim().replace(/[.!?]+$/, '');
  if (!t || t.length > 24) return null;
  if (AFFIRMATIVE.test(t)) return 'yes';
  if (NEGATIVE.test(t)) return 'no';
  return null;
}
