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

// Five sanctioned symbols. No decorative emoji anywhere in a verdict (P1-21).
//
// Item 5 (UX review #6) flagged not_safe's ❌ as possibly reading "scolding"
// against the product's otherwise warm voice — considered and DELIBERATELY
// KEPT as-is, not softened. Reasons: (1) this is a safety-critical signal
// for religious/allergy diets — a hard stop needs to read as unambiguous at
// a glance, and every softer alternative (a face emoji, a colored circle)
// trades that clarity for a nicer feeling; (2) the intended source of warmth
// is word choice, not the symbol; (3) changing a symbol a returning user has
// already learned to trust is its own cost, and the review's own concern was
// tone, which the copy already addresses without touching the symbol.
//
// `contains` (🚫, added 2026-07-26) is a DELIBERATE exception to "one symbol
// per verdict" — not_safe's header ❌ and the "Contains:" line used to repeat
// the same symbol, which read as redundant rather than emphatic once both
// appeared in the same message. 🚫 marks "the specific reason," distinct
// from ❌'s "the overall call," so the two lines read as cause-and-effect
// instead of the same fact stated twice.
export const SYMBOL = {
  safe: '✅',
  not_safe: '❌',
  caution: '⚠️',
  uncertain: '❓',
  contains: '🚫',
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

// Order a caller's notable-ingredient list into the P1-22 disclosure sequence.
// Each item: { category, name }. Stable; unknown categories keep input order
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
//   deciding      { name, detail?, violates? } | null  (the single most relevant
//                 violation — kept for variance-ask.js/rebuild-food.js's
//                 auto-lookup, which need exactly one tag, not a list)
//   violations    [{ name, detail?, violates? }]     (2026-07-25 — EVERY
//                 violating ingredient, for the verdict renderer's "Why?"
//                 line; falls back to [deciding] if absent)
//   cautions      [{ name, detail? }]                (cross-contam, folds into `allergens`)
//   allergens     [{ name, detail? }]                (2026-07-25 — every allergy-tier
//                 ingredient present, verdict-mode only; drives "Note -
//                 Other allergens detected")
//   uncertain     { reason, nextAction }             (required when verdict==='uncertain', P1-24)
//
//   -- disclosure mode --
//   vegCall       { verdict:'safe'|'not_safe', deciding? }  (the one allowed call, P1-22)
//   notable       [{ category, name }]               (already ordered, or pass through orderNotable)
//
//   suppressDietCta boolean  (2026-07-25) — true when the caller is about to
//     append the actual diet-ask picklist onto this same turn (see
//     rebuild-food.js's sendVerdictWithOptionalDietAsk) — avoids two
//     competing "set your diet" CTAs back to back in one message. Has no
//     effect when profileLabel is set (the CTA never shows then anyway).
//
// Returns the assembled WhatsApp message string.
//
// Disclosure mode (no diet set) is UNCHANGED from the previous redesign —
// "{name} - checked!" then "Diet Compatibility:"/"Contains:" bullet
// sections — its only real value is surfacing notable ingredients since
// there's no personal preference to call "compatible" or "in conflict"
// (2026-07-25 design discussion, kept deliberately as-is).
//
// Verdict mode (confirmed diet) is a deliberately minimal shape (2026-07-26
// v7): "{symbol} {product}" (plain, no period) then an italic one-line diet
// call ("_Not suitable for your {violated diet} diet_" / "_Suitable for your
// {primary diet} diet_" / "_Can't say for sure_"), then — ❌ only — either a
// single inline "🚫 Contains: {ingredient}." (exactly one violation) or a
// 🚫-prefixed "Contains ingredients like:" bullet list naming up to 2
// violations, with a "details" bullet only when a 3rd+ exists (not a
// repeated ❌ — see SYMBOL.contains), then "🔍 I checked this based on your
// preferences:" naming the FULL profileLabel (unfiltered, including whatever
// was just named in the diet call — 2026-07-26 call: a complete list read as
// more trustworthy than one that quietly drops an entry), then — only when
// allergy-tier ingredients are present — "⚠️ I also found:" plus a 💡
// self-serve invite modeling the actual "flag {ingredient}" trigger phrase
// (a bare-word reply doesn't match RE_EDIT_SIGNAL in commands.js, so the CTA
// must demonstrate working phrasing, not just say "type which ones"). No
// dashed divider in verdict mode — a blank line separates sections;
// disclosure mode keeps the divider and its own, differently-shaped
// preferences section (disclosurePrefBlock).
export function renderVerdict(v) {
  const body = [];
  // Disclosure-mode-only: whether the footer gets the calm allergy variant
  // (see the disclosure branch below for why verdict mode doesn't use this —
  // it shows named allergens in the body instead).
  let allergyCalm = false;

  if (v.mode === 'disclosure') {
    // Allergy-line prominence (see ALLERGY_SELFCHECK above). "Confident safe"
    // = a disclosure whose veg call came back clean. Anything else (❌, or a
    // disclosure that already found an animal-derived ingredient) is a read
    // where being wrong has consequences, so the line gets promoted into the
    // body instead of the footer.
    const confidentSafe = v.vegCall?.verdict === 'safe';
    const allergyProminent = !!v.hasAllergyTag && !confidentSafe;
    allergyCalm = !!v.hasAllergyTag && confidentSafe;

    const sym = v.vegCall ? SYMBOL[v.vegCall.verdict] : '';
    body.push(`${v.productName || 'This'} - checked!`);

    const compatBullets = [];
    if (v.vegCall) {
      compatBullets.push(v.vegCall.verdict === 'not_safe' ? 'Not vegetarian' : 'Vegetarian');
    }
    if (compatBullets.length) {
      body.push('', 'Diet Compatibility:', '', ...compatBullets.map((c) => `• ${c} ${sym}`.trim()));
    }

    const named = (d) => (d.detail ? `${d.name} (${d.detail})` : d.name);
    const containsBullets = [];
    if (v.vegCall?.verdict === 'not_safe' && v.vegCall.deciding) containsBullets.push(named(v.vegCall.deciding));
    for (const n of (v.notable || [])) containsBullets.push(n.name);
    if (containsBullets.length) {
      body.push('', 'Contains:', '', ...containsBullets.map((c) => `• ${c}`));
    }

    // Promoted allergy line sits WITH the body — this is the "we might be
    // wrong and it matters" case.
    if (allergyProminent) body.push('', ALLERGY_SELFCHECK);
    return finishVerdict(v, body, allergyCalm, disclosurePrefBlock(v));
  }

  // -- Verdict mode (confirmed diet): minimal shape (2026-07-26 v6) -----------
  // Line 1 is a plain "{symbol} {product}" (no bold, no trailing period),
  // then an italic one-line diet call ("_Not suitable for your {diet} diet_"),
  // then — for a ❌ only — a 🚫-prefixed "contains ingredients like:" bullet
  // list (up to 2 named, a 3rd bullet points at "details" only when there
  // ARE more than 2 — 2026-07-26: reopens the earlier "name only one, always
  // say 'and more'" call, now that the bullet format reads as complete on
  // its own instead of an obviously-truncated sentence). Then the full
  // preferences line (ALL of profileLabel, unfiltered — 2026-07-26: also
  // reopens the earlier "exclude whatever's already named" call; showing
  // the complete list read as more trustworthy than a list that quietly
  // drops the one diet just named above it). Then, only when allergy-tier
  // ingredients are present, "⚠️ I also found:" plus a 💡 self-serve invite
  // modeling the ACTUAL "flag {ingredient}" trigger phrase — a bare-word
  // reply matches none of RE_EDIT_SIGNAL's tokens (commands.js) and would
  // silently fall through to normal routing, so the CTA must demonstrate
  // working phrasing, not just say "type which ones."
  const named = (d) => (d.detail ? `${d.name} (${d.detail})` : d.name);
  const prefParts = v.profileLabel ? v.profileLabel.split(', ') : [];

  if (v.verdict === 'not_safe') {
    const violations = (v.violations && v.violations.length) ? v.violations : (v.deciding ? [v.deciding] : []);
    // Prefer `deciding` (the canonical single "most relevant" violation —
    // see verdict-eval.js) but fall back to violations[0] so a caller that
    // only passes `violations` still gets the diet line right.
    const violatedLabel = v.deciding?.violates || violations[0]?.violates || null;
    body.push(`❌ ${v.productName || 'This'}`);
    if (violatedLabel) body.push('', `_Not suitable for your ${violatedLabel} diet_`);
    if (violations.length === 1) {
      body.push('', `🚫 Contains: ${named(violations[0])}.`);
    } else if (violations.length > 1) {
      const shown = violations.slice(0, 2).map((viol) => `• ${named(viol)}`);
      body.push('', '🚫 Contains ingredients like:', ...shown);
      // "details" (aliased to "why" in commands.js) is where the full
      // breakdown lives — only pointed at when there's genuinely more to see.
      if (violations.length > 2) body.push('• Type "details" to see the rest.');
    }
  } else if (v.verdict === 'uncertain') {
    body.push(`❓ ${v.productName || 'This'}`);
    body.push('', `_Can't say for sure_`);
    if (v.uncertain?.reason) body.push('', `❓ Why: ${v.uncertain.reason}`);
    if (v.uncertain?.nextAction) body.push(v.uncertain.nextAction);
  } else {
    // Safe: name the user's primary diet pick. profileLabel's parts are in
    // construction order (base_diet/overlay categories first, personal
    // allergy flags last — profiles.js), so the first part is reliably the
    // user's own top-level diet identity, not a personal add-on.
    const dietLabel = prefParts[0] || null;
    body.push(`✅ ${v.productName || 'This'}`);
    if (dietLabel) body.push('', `_Suitable for your ${dietLabel} diet_`);
  }

  if (prefParts.length) {
    body.push('', `🔍 I checked this based on your preferences: ${prefParts.join(', ')}.`);
  }

  // Only lists allergens the user HASN'T already told us about —
  // evaluateWithProfile already excludes anything covered by a confirmed
  // restriction, so whatever's left here is genuinely new information, not
  // a repeat of the diet-clause violation named above.
  if (v.allergens && v.allergens.length) {
    const first = v.allergens[0].name.toLowerCase();
    body.push('', '⚠️ I also found:', ...v.allergens.map((a) => `• ${named(a)}`));
    body.push('', `💡 Type "flag ${first}" (or whichever ones apply) if you'd like me to remember ${first} for future scans.`);
  }

  // No dashed divider in verdict mode (2026-07-26) — a blank line separates
  // sections just as clearly without the heavier visual rule; disclosure
  // mode keeps it (see finishVerdict's default). Preferences/allergens/CTA
  // now live in `body` itself (ordering matters relative to each other), so
  // finishVerdict gets no separate prefBlock/extra for this mode.
  return finishVerdict(v, body, allergyCalm, '', { divider: false });
}

// Shared tail: the calm allergy footer variant, the rotating hint, the
// "no diet set" CTA, and the dashed separator + preferences block. Split
// out so both mode branches above (disclosure/verdict) can build their own
// body + preferences block independently, then converge on identical
// footer logic.
function disclosurePrefBlock(v) {
  const prefBullets = v.profileLabel
    ? v.profileLabel.split(', ')
    : ['No dietary preferences saved yet'];
  return ['🔍 I checked against your preferences:', '', ...prefBullets.map((p) => `• ${p}`)].join('\n');
}

function finishVerdict(v, body, allergyCalm, prefBlock, opts = {}) {
  const { divider = true } = opts;
  // Footer stack: the calm allergy variant (confident ✅ only), the rotating
  // hint, then — permanent, zero-cost (2026-07-24 affordance, moved from the
  // receipt line into the footer, then reworded 2026-07-25) — the "no diet
  // set" prompt. Only when no diet is set at all AND the caller isn't about
  // to append the real diet-ask picklist onto this same message (that would
  // be two competing CTAs back to back — see suppressDietCta above).
  const footer = [];
  if (allergyCalm) footer.push(ALLERGY_SELFCHECK_CALM);
  if (v.hint) footer.push(v.hint);
  if (!v.profileLabel && !v.suppressDietCta) footer.push('💡 Customize further by typing "change my diet"');

  return [
    body.join('\n'),
    divider ? '--------------------' : '',
    prefBlock,
    footer.join('\n'),
  ].filter(Boolean).join('\n\n').replace(/\s+$/, '');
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

// Violations first (2026-07-25, live-testing feedback) — a long ingredient
// list could bury the ❌ lines deep in scan order; leading with what
// actually matters means the user doesn't have to scroll to find it.
// Stable within each group (rank ties keep their original relative order):
// ❌ violates → ⚠️ alwaysWarn → ✅ overridden → · everything else.
function rankIngredient(ing) {
  if (ing.violates) return 0;
  if (ing.alwaysWarn) return 1;
  if (ing.overridden) return 2;
  return 3;
}

export function renderWhyExplanation({ evald, explained, productName, profileLabel }) {
  const lines = [reasoningLine(evald)];
  if (explained.length) {
    const ordered = explained
      .map((ing, idx) => ({ ing, idx }))
      .sort((a, b) => rankIngredient(a.ing) - rankIngredient(b.ing) || a.idx - b.idx)
      .map(({ ing }) => ing);
    lines.push('');
    lines.push('Full ingredient list:');
    for (const ing of ordered) lines.push(ingredientLine(ing));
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
