// ============================================
// marketing-claims.js — the "deception" half of use case #2 (2026-08-10).
// "Unmasking Marketing Deception" originally split into two: the ingredients
// half (hidden animal-derived names under technical terms) was already
// covered by the watchlist. This is the other half — a front-of-pack CLAIM
// checked against data this scan already extracted: nutrition-claims.js's
// high-sugar/sodium/satfat calls, and watchlist.js's FOOTNOTE-tier additives.
//
// Pure, no I/O. Deliberately narrow scope: only a claim with a clean,
// checkable counter-signal is handled. A claim this file doesn't recognise
// produces SILENCE, never a guess — the same discipline nutrition-claims.js
// uses for HIGH-only claims. Silence means "we can't verify this one," not
// "it's true."
//
// NOT solved here: "Multigrain"/"Whole Grain" claims need ingredient ORDER
// (is whole wheat flour first, or is it enriched/refined wheat with a token
// whole-grain addition) — a genuinely different kind of check, deferred.
//
// UNVERIFIABLE THE WAY TONIGHT'S OTHER WORK WAS: there is no API to pull real
// front-of-pack marketing text the way OFF/USDA nutriments could be pulled
// and curl'd directly. This module's LOGIC is tested against synthetic
// cases; the vision extraction feeding it (identify.js's `marketing_claims`
// field) can only be verified by scanning a real package on staging.
// ============================================

// Claim TEXT patterns, matched case-insensitively, containment (a claim
// rarely appears as an isolated bare word — "USDA Organic, No Added Sugar"
// is real front-of-pack text, and the badge is a substring of the phrase
// Claude reports).
const SUGAR_CLAIM_RE = /\b(no added sugar|sugar[- ]?free|unsweetened|zero sugar|0g sugar)\b/i;
const SODIUM_CLAIM_RE = /\b(low sodium|reduced sodium|no salt added)\b/i;
const FAT_CLAIM_RE = /\b(low fat|fat[- ]?free|reduced fat)\b/i;
const NATURAL_CLAIM_RE = /\b(all natural|100% natural|no artificial (colou?rs?|flavou?rs?|preservatives?|ingredients?)|no msg|msg[- ]?free)\b/i;

// Tag ids treated as "artificial" for the all-natural check ONLY — a
// separate, NARROWER list than the footnote tier itself, on purpose. Tonight
// added genuinely natural entries (stevia, paprika extract) to the same
// render groups as the synthetic dyes, specifically so they would NOT be
// mislabeled "artificial" in the footnote line (see watchlist.js/verdict.js,
// 2026-08-10). Being in the 'color'/'sweetener' render group is therefore
// NOT evidence of being synthetic — this list is the actual verified subset.
// MSG is included deliberately: "No MSG" is one of the most common claims on
// real packaging, and it is a direct, checkable contradiction when the msg
// footnote tag fires on the same scan.
const SYNTHETIC_TAGS = new Set([
  'dye_red_40', 'dye_red_3', 'dye_yellow_5', 'dye_yellow_6',
  'dye_blue_1', 'dye_blue_2', 'dye_green_3', 'titanium_dioxide',
  'bha_bht', 'artificial_sweetener', 'sodium_benzoate',
  'potassium_sorbate', 'calcium_propionate', 'msg',
]);

// nutritionClaims — evaluateClaims() output (nutrition-claims.js): [{nutrient, ...}]
// footnotes — collectFootnotes() output (verdict-eval.js): [{name, tag, group}]
// Returns [{ claim, contradicts, reason }], empty when nothing contradicts.
export function evaluateMarketingClaims(rawClaims, { nutritionClaims = [], footnotes = [] } = {}) {
  const claims = (rawClaims || []).filter((c) => typeof c === 'string' && c.trim());
  const nutrientSet = new Set((nutritionClaims || []).map((c) => c.nutrient));
  const out = [];
  const seen = new Set(); // one contradiction per DIMENSION, not per claim phrase

  for (const raw of claims) {
    const claim = raw.trim();

    if (SUGAR_CLAIM_RE.test(claim) && nutrientSet.has('sugars') && !seen.has('sugars')) {
      seen.add('sugars');
      out.push({ claim, contradicts: 'sugars', reason: `high in sugar despite the label` });
      continue;
    }
    if (SODIUM_CLAIM_RE.test(claim) && nutrientSet.has('sodium') && !seen.has('sodium')) {
      seen.add('sodium');
      out.push({ claim, contradicts: 'sodium', reason: `high in sodium despite the label` });
      continue;
    }
    if (FAT_CLAIM_RE.test(claim) && nutrientSet.has('satfat') && !seen.has('satfat')) {
      seen.add('satfat');
      out.push({ claim, contradicts: 'satfat', reason: `high in saturated fat despite the label` });
      continue;
    }
    if (NATURAL_CLAIM_RE.test(claim) && !seen.has('synthetic_additive')) {
      const found = (footnotes || []).filter((f) => SYNTHETIC_TAGS.has(f.tag));
      if (found.length) {
        seen.add('synthetic_additive');
        out.push({ claim, contradicts: 'synthetic_additive', reason: found.map((f) => f.name).join(', ') });
      }
    }
  }
  return out;
}
