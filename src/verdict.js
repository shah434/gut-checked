// ============================================
// verdict.js — the §4.5 message anatomy renderer (F2, PRD P1-21..24, P1-28,
// P1-29b). This module owns the verdict grammar for BOTH the code-rendered
// path and (later, P1-85) the slotted Sonnet-prose path, so the two can
// never diverge in shape.
//
// renderVerdict() is a PURE ASSEMBLER: it trusts its structured input and
// only decides wording/layout. The judgment — which ingredient is worst-case,
// which restriction a tag violates, what's notable — is computed by the caller
// (F2 verdict evaluation) and handed in already-decided. Ordering of the
// disclosure list is anatomy, so its RULE lives here (DISCLOSURE_ORDER +
// orderNotable), but the renderer itself never re-derives a verdict.
// ============================================

import { findTagByAlias, TIERS } from './watchlist.js';

// The only four symbols. No decorative emoji anywhere in a verdict (P1-21).
//
// Item 5 (UX review #6) flagged not_safe's ❌ as possibly reading "scolding"
// against the product's otherwise warm voice — considered and DELIBERATELY
// KEPT as-is, not softened. Reasons: (1) this is a safety-critical signal
// for religious/allergy diets — a hard stop needs to read as unambiguous at
// a glance, and every softer alternative (a face emoji, a colored circle)
// trades that clarity for a nicer feeling; (2) P1-21's ban on decorative
// emoji is itself a locked decision (see verdict-copy-decisions memory,
// 2026-07-21) — the intended source of warmth is word choice, not the
// symbol (VERDICT_PHRASE below already carries that: "Better skip this",
// not "WRONG" or "Blocked"); (3) changing a symbol a returning user has
// already learned to trust is its own cost, and the review's own concern
// was tone, which the copy already addresses without touching the symbol.
export const SYMBOL = {
  safe: '✅',
  not_safe: '❌',
  caution: '⚠️',
  uncertain: '❓',
};

// Line-1 verdict phrase per verdict kind.
const VERDICT_PHRASE = {
  safe: 'Safe for you',
  not_safe: 'Better skip this',
  uncertain: "Can't say for sure",
};

// Non-negotiable, same status as the medicine disclaimer (P1-29b): SOME
// allergy self-check line appears on ANY verdict touching an allergy-tier
// tag, including a ✅. What varies is PROMINENCE, not presence.
//
// Design note (UX review): a warning that renders identically on 100% of
// allergy-relevant scans becomes wallpaper by the third scan — so the one
// time it genuinely matters (an uncertain read, where we could be wrong)
// it carries no more weight than the twenty times it didn't. Splitting it
// preserves the signal: a confident ✅ gets the calm footer variant; an
// uncertain/negative read gets the ⚠️ variant promoted into the message
// body alongside the cautions, where the eye actually lands.
export const ALLERGY_SELFCHECK =
  '⚠️ For your allergy, double-check the printed label yourself before eating.';

export const ALLERGY_SELFCHECK_CALM =
  'For allergies, a quick look at the label never hurts.';

// First-scan disclosure ordering (P1-22): veg status is line 1 (handled
// separately as the one allowed verdict call), then the rest in this fixed
// order. Categories from watchlist.js. `orderNotable` sorts a caller's notable
// list into this sequence; anything unlisted sorts last, stably.
// 'onion_garlic_potato' replaces the old 'nong' entry (2026-07-23, NONG
// retirement — see watchlist.js): onion/garlic/potato still get their own
// disclosure bullet for a no-diet-set user, now via tag.notableGroup
// (verdict-eval.js) rather than tag.category — decoupled from the
// jain/baps selectable-identity machinery.
export const DISCLOSURE_ORDER = ['gluten_free', 'peanut', 'onion_garlic_potato', 'eggless', 'dairy_free'];

// ── helpers ────────────────────────────────────────────────────────────────

// The receipt line present on EVERY verdict (P1-21). With a confirmed profile
// it names it; with none it states the disclosure framing AND, as of
// 2026-07-24, a permanent, zero-cost affordance — every disclosure-mode scan
// carries its own escape hatch, forever, at no interruption cost, instead of
// relying on a one-time onboarding ask the user may have skipped or never
// seen. Points at "change my diet" specifically, NOT "my diet" — "my diet"
// only opens the read-only profile view (commands.js's RE_PROFILE_VIEW);
// "change my diet" is what actually triggers the picker (classify.js's
// RE_STRICTNESS_MENU → ask_level). Wording here must stay in sync with that
// trigger phrase, not the other one.
export function receiptLine(productName, profileLabel) {
  const against = profileLabel
    ? `checked against: ${profileLabel}`
    : 'checked against: no diet set — say "change my diet" anytime';
  return productName ? `${productName} · ${against}` : against;
}

// Personalized variant: only when a diet IS set AND the user has at least
// one of their own customizations on top of it (restricted_ingredients or
// an override — see profiles.js effectiveRestrictions' customizedCount).
// Callers with zero customizations keep the standard receiptLine() above —
// "customized to you" would be misleading for someone on the stock template.
function personalizedReceiptLine(productName, profileLabel, customizedCount) {
  const n = customizedCount || 0;
  const body = `I checked against your ${profileLabel} diet and ${n} ingredient${n === 1 ? '' : 's'} customized to you`;
  return productName ? `${productName} · ${body}` : body;
}

// Order a caller's notable-ingredient list into the P1-22 disclosure sequence.
// Each item: { category, text }. Stable; unknown categories keep input order
// after the known ones.
export function orderNotable(notable) {
  const rank = (c) => {
    const i = DISCLOSURE_ORDER.indexOf(c);
    return i === -1 ? DISCLOSURE_ORDER.length : i;
  };
  return [...notable]
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => rank(a.item.category) - rank(b.item.category) || a.idx - b.idx)
    .map(({ item }) => item);
}

// A single deciding clause: "gelatin (animal-derived), which isn't Vegan".
// `detail` and `violates` are both optional.
function decidingClause(deciding) {
  if (!deciding) return '';
  let s = deciding.name;
  if (deciding.detail) s += ` (${deciding.detail})`;
  if (deciding.violates) s += `, which isn't ${deciding.violates}`;
  return s;
}

// Join non-empty parts with single blank lines, trimming trailing whitespace so
// the message never ends on a blank (P1-28: end on strength, not housekeeping).
function assemble(parts) {
  return parts.filter(Boolean).join('\n').replace(/\s+$/, '');
}

// ── the renderer ─────────────────────────────────────────────────────────────
//
// Input contract (all fields optional unless noted):
//   mode          'verdict' | 'disclosure'          (required)
//   productName   string | null
//   profileLabel  string | null                     (null ⇒ disclosure framing)
//   hasAllergyTag boolean                            (adds the self-check line)
//   hint          string | null                     (≤1 footer hint, P1-21)
//
//   -- verdict mode --
//   verdict       'safe' | 'not_safe' | 'uncertain' (required in verdict mode)
//   deciding      { name, detail?, violates? } | null  (the ✅/❌ ingredient)
//   cautions      [{ name, detail? }]                (⚠️ lines, e.g. cross-contam)
//   uncertain     { reason, nextAction }             (required when verdict==='uncertain', P1-24)
//
//   -- disclosure mode --
//   vegCall       { verdict:'safe'|'not_safe', deciding? }  (the one allowed call, P1-22)
//   notable       [{ category, text }]               (already ordered, or pass through orderNotable)
//
// Returns the assembled WhatsApp message string.
export function renderVerdict(v) {
  const lines = [];

  // Allergy-line prominence (see ALLERGY_SELFCHECK above). "Confident safe"
  // = a ✅ verdict, or a disclosure whose veg call came back clean. Anything
  // else (❌, ❓, or a disclosure that already found an animal-derived
  // ingredient) is a read where being wrong has consequences, so the line
  // gets promoted into the body instead of the footer.
  const confidentSafe = v.mode === 'disclosure'
    ? v.vegCall?.verdict === 'safe'
    : v.verdict === 'safe';
  const allergyProminent = !!v.hasAllergyTag && !confidentSafe;
  const allergyCalm = !!v.hasAllergyTag && confidentSafe;

  // Subject for line 1 — the product name when known, folded straight into
  // the verdict sentence ("Tillamook is ✅ Vegetarian") instead of living
  // only in the receipt line (2026-07-24, product decision). Falls back to
  // "This is" when productName is null (a bare food question, no label).
  const subject = v.productName ? `${v.productName} is` : 'This is';

  if (v.mode === 'disclosure') {
    // Line 1 is the veg call — the only ✅/❌ we make without a profile.
    if (v.vegCall) {
      const sym = SYMBOL[v.vegCall.verdict];
      const clause = decidingClause(v.vegCall.deciding);
      const label = v.vegCall.verdict === 'not_safe' ? 'Not vegetarian' : 'Vegetarian';
      lines.push(clause ? `${subject} ${sym} ${label} — contains ${clause}` : `${subject} ${sym} ${label}`);
    }
    // The rest is disclosure only — no verdict symbols (P1-22).
    for (const n of (v.notable || [])) {
      lines.push(`• ${n.text}`);
    }
  } else {
    // Verdict mode.
    const sym = SYMBOL[v.verdict];
    const phrase = VERDICT_PHRASE[v.verdict];

    if (v.verdict === 'uncertain') {
      // ❓ always names its reason + one next action (P1-24).
      const reason = v.uncertain?.reason ? ` — ${v.uncertain.reason}` : '';
      lines.push(`${subject} ${sym} ${phrase}${reason}`);
      if (v.uncertain?.nextAction) lines.push(v.uncertain.nextAction);
    } else {
      const clause = decidingClause(v.deciding);
      if (v.verdict === 'not_safe') {
        lines.push(clause ? `${subject} ${sym} ${phrase} — contains ${clause}` : `${subject} ${sym} ${phrase}`);
      } else {
        lines.push(clause ? `${subject} ${sym} ${phrase} — ${clause}` : `${subject} ${sym} ${phrase} — nothing flagged`);
      }
    }

    // ⚠️ caution lines (cross-contamination etc.), after line 1.
    for (const c of (v.cautions || [])) {
      const detail = c.detail ? ` (${c.detail})` : '';
      lines.push(`${SYMBOL.caution} Heads up: ${c.name}${detail}`);
    }
  }

  // Promoted allergy line sits WITH the cautions (body), not in the footer —
  // this is the "we might be wrong and it matters" case.
  if (allergyProminent) lines.push(ALLERGY_SELFCHECK);

  // Receipt line — blank line then the receipt, on every verdict. productName
  // is NEVER passed here — it's already in line 1's subject above, and
  // repeating it would be redundant. Diet set + at least one personal
  // customization gets the personalized phrasing; everyone else (no diet, or
  // diet with zero customizations) gets the standard receipt.
  const receipt = (v.profileLabel && v.customizedCount > 0)
    ? personalizedReceiptLine(null, v.profileLabel, v.customizedCount)
    : receiptLine(null, v.profileLabel);

  // Footer stack: the calm allergy variant (confident ✅ only), then at most
  // one rotating hint.
  const footer = [];
  if (allergyCalm) footer.push(ALLERGY_SELFCHECK_CALM);
  if (v.hint) footer.push(v.hint);

  return assemble([
    lines.join('\n'),
    '',
    receipt,
    footer.length ? footer.join('\n') : '',
  ]);
}

// ── "why" (P1-25) ────────────────────────────────────────────────────────────
// Reasoning FIRST, then the full ingredient list — the terse verdict
// deliberately drops the old ✓/✗ breakdown; "why" is where it comes back.
// Only appears here, nowhere else, per the copy decision this replaces.
//
// Input:
//   evald      — evaluateVerdict() output for the SAME scan (mode/verdict/
//                vegCall/deciding/uncertain/profileLabel)
//   explained  — explainIngredients() output: [{name,tag,violates,overridden,
//                alwaysWarn,source}]
//   productName
function reasoningLine(evald) {
  if (evald.mode === 'disclosure') {
    return evald.vegCall.verdict === 'not_safe'
      ? `${evald.vegCall.deciding.name} is animal-derived, so this isn't vegetarian.`
      : `Nothing here breaks vegetarian.`;
  }
  if (evald.verdict === 'not_safe') {
    const violates = evald.deciding.violates;
    return `${evald.deciding.name} is flagged${evald.deciding.detail ? ` (${evald.deciding.detail})` : ''}, which isn't ${violates}.`;
  }
  if (evald.verdict === 'uncertain') {
    return evald.uncertain.reason.charAt(0).toUpperCase() + evald.uncertain.reason.slice(1) + '.';
  }
  return evald.profileLabel
    ? `Nothing here matches your ${evald.profileLabel} restrictions.`
    : `Nothing here was flagged.`;
}

function ingredientLine(ing) {
  if (ing.alwaysWarn) return `⚠️ ${ing.name} — shared-facility warning, always shown`;
  if (ing.violates) return `❌ ${ing.name} — ${ing.violates}${ing.source === 'model' ? " (Claude's read)" : ''}`;
  if (ing.overridden) return `✅ ${ing.name} — you said this is fine`;
  return `· ${ing.name}`;
}

export function renderWhyExplanation({ evald, explained, productName, profileLabel }) {
  const lines = [reasoningLine(evald)];
  if (explained.length) {
    lines.push('');
    lines.push('Full ingredient list:');
    for (const ing of explained) lines.push(ingredientLine(ing));
  }
  return assemble([
    lines.join('\n'),
    '',
    receiptLine(productName, profileLabel),
  ]);
}

// ── Prepared-food photos (P1-29a) ────────────────────────────────────────────
// Deterministic by construction: this NEVER calls evaluateVerdict, so there is
// no code path by which a confidently-tagged typical ingredient could produce
// a hard ✅/❌ here — the "always uncertain" guarantee doesn't depend on trusting
// Claude's confidence score, it's structural. The watchlist lookup below is
// used ONLY to decide whether to show the allergy self-check line (P1-45:
// inferred-but-unconfirmed evidence may ADD caution, never relax or verdict).
export function renderPreparedFoodVerdict({ dishName, typicalConcerns, productName, profileLabel, hint }) {
  const concerns = typicalConcerns || [];
  const hasAllergyTag = concerns.some((c) => {
    const t = findTagByAlias(c);
    return t && t.tier === TIERS.ALLERGY;
  });

  const lines = [`${SYMBOL.uncertain} Can't say for sure — ${dishName} is a prepared dish, not a packaged label`];
  if (concerns.length) lines.push(`Typically contains: ${concerns.join(', ')}`);
  lines.push(`Best to ask the cook, or check the label if it has one 🙏🏾`);
  // Always the prominent variant here: a prepared dish is uncertain by
  // construction, which is exactly the case the promoted line exists for.
  if (hasAllergyTag) lines.push(ALLERGY_SELFCHECK);

  const footer = [];
  if (hint) footer.push(hint);

  return assemble([
    lines.join('\n'),
    '',
    receiptLine(productName, profileLabel),
    footer.length ? footer.join('\n') : '',
  ]);
}
