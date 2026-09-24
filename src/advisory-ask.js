// ============================================
// advisory-ask.js — the words of the "may contain" question and its answer
// (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md, issue #121). Pure: no I/O.
//
// Asked once, right after a user sets up an allergy: should "may contain X" /
// "made in a factory that also handles X" be a no (❌, the default) or only a
// warning (⚠️)? One question covers every allergy added in that exchange, and
// one answer applies to all of them.
//
// Wording decisions (Parth, 2026-09-24): plain, consequence first, two named
// buttons, never numbers. The button ids ARE their titles (CLAUDE.md — "never
// number a user-facing option list"), so a tap and the same words typed
// resolve through one path.
// ============================================

import { parseRuleId } from './profile-edit.js';

export const ADVISORY_AVOID_ID = 'Yes, avoid these';
export const ADVISORY_WARN_ID = 'Just warn me';
export const ADVISORY_BUTTONS = [
  { id: ADVISORY_AVOID_ID, title: ADVISORY_AVOID_ID },
  { id: ADVISORY_WARN_ID, title: ADVISORY_WARN_ID },
];

// The word a LABEL prints — what the question quotes ("may contain peanuts").
const LABEL_WORD = {
  peanut: 'peanuts', tree_nut: 'tree nuts', sesame: 'sesame', soy: 'soy',
  shellfish: 'shellfish', egg: 'egg', gluten_free: 'wheat', dairy_free: 'milk',
};

// The word for the thing itself — what the "still a no" line names ("If
// gluten is in the actual ingredients"). Differs from LABEL_WORD only where
// the category is broader than the one word a label prints.
const THING_WORD = {
  peanut: 'peanuts', tree_nut: 'tree nuts', sesame: 'sesame', soy: 'soy',
  shellfish: 'shellfish', egg: 'egg', gluten_free: 'gluten', dairy_free: 'dairy',
};

function joinList(xs) {
  if (xs.length <= 1) return xs[0] || '';
  if (xs.length === 2) return `${xs[0]} and ${xs[1]}`;
  return `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
}

function wordsFor(ruleIds, table) {
  const out = [];
  for (const r of ruleIds || []) {
    const { id } = parseRuleId(r);
    const w = table[id] || id.replace(/_/g, ' ');
    if (!out.includes(w)) out.push(w);
  }
  return joinList(out);
}

export function advisoryLabelWords(ruleIds) { return wordsFor(ruleIds, LABEL_WORD); }
export function advisoryThingWords(ruleIds) { return wordsFor(ruleIds, THING_WORD); }

export function buildAdvisoryQuestion(ruleIds) {
  const words = advisoryLabelWords(ruleIds);
  return `Some labels say "may contain ${words}" or "made in a factory that also handles them". `
    + `That means there could be small traces.\n\nShould I treat those as a no for you?`;
}

// Typed-reply fallback for when buttons don't render.
export function advisoryFallbackText(ruleIds) {
  return `${buildAdvisoryQuestion(ruleIds)}\n\nReply "${ADVISORY_AVOID_ID}" or "${ADVISORY_WARN_ID}".`;
}

export const ADVISORY_REASK_TEXT = 'Just to be sure — tap one:';
export const ADVISORY_AVOID_CONFIRM = "Got it — I'll treat those as a no.";
export function advisoryWarnConfirm(ruleIds) {
  const things = advisoryThingWords(ruleIds);
  // "peanuts are", "gluten is" — plural when there are several, or when the
  // one word is itself plural (found live on staging: "If peanuts is in…").
  const PLURAL = new Set(['peanuts', 'tree nuts']);
  const verb = (ruleIds || []).length > 1 || PLURAL.has(things) ? 'are' : 'is';
  return `Got it — I'll just warn you when a label says that. If ${things} ${verb} in the actual ingredients, it's still a no.`;
}

// 'avoid' | 'warn' | 'unsure' | null.
//   'unsure' — a bare "no"/"nope". To "should I treat those as a no?", a
//   "no" reads as "warn me", but loosening a safety rule needs a clear
//   choice, so it's asked again rather than guessed (spec §6).
//   null — not an answer to this question at all; the caller lets normal
//   routing have the message, and the strict default stands.
export function matchAdvisoryReply(text) {
  const t = String(text || '').trim().toLowerCase().replace(/[.!]+$/, '');
  if (!t) return null;
  if (t === ADVISORY_AVOID_ID.toLowerCase() || ['yes', 'avoid', 'avoid these', 'avoid them'].includes(t)) return 'avoid';
  if (t === ADVISORY_WARN_ID.toLowerCase() || ['warn', 'warn me', 'just warn', 'just warn me'].includes(t)) return 'warn';
  if (t === 'no' || t === 'nope') return 'unsure';
  return null;
}
