// ============================================
// swap-suggestions.js — one line of actionable advice when a scan flags
// something worth acting on (2026-08-10).
//
// SCOPE, and why it is this small. The original design had three tiers, the
// first being "find a real, in-stock alternative product via the Kroger API".
// That was cut after checking it against reality rather than documentation:
//
//   - Kroger's Products API has no category browse (the only filters are
//     term/locationId/productId/brand/fulfillment/start/limit), so there is no
//     way to ask "what else is on this shelf";
//   - it carries no nutrition or ingredients at all, so every candidate needed
//     a second lookup in OpenFoodFacts, joined on UPC, on the latency-critical
//     verdict path — against an API that returned 503 on four of five calls
//     while this was being written;
//   - it operates in 36 states with effectively no New York or Northeast
//     presence, which is where this bot's users are;
//   - and OpenFoodFacts, the obvious replacement for discovery, holds ~10,000
//     Indian products against 1,696 US potato crisps alone. The recommendation
//     quality would have been worst exactly where the users are.
//
// The deeper problem was a safety one. A swap is the only thing this app does
// that ACTIVELY tells someone to eat something, and the candidate verification
// checked one nutrient — never the user's own restrictions. Recommending a
// lower-sugar biscuit containing gelatin to a Jain user is worse than any bug
// this codebase has fixed. Naming a product is not worth doing until a
// candidate can be run through the real verdict engine.
//
// So what ships is the part that is honest, useful everywhere (including an
// Indian grocery), needs no API, no store location, and cannot be wrong about
// a specific product: category-level advice, plus an empty table for
// hand-verified pairs.
//
// PURE AND SYNCHRONOUS. No network, no await, no failure path — which is the
// main reason this version is defensible where the previous one was not.
// ============================================

import { plainMultiple } from './nutrition-claims.js';

// fiber joined 2026-08-14 — the same "high sugar, low fiber" signal is now a
// claim (nutrition-claims.js) and belongs here for the same reason sugar
// does: something worth acting on. It is the closest honest stand-in this
// app has for "how refined is this" without reaching for glycemic index,
// which OpenFoodFacts carries only as a crowd-tagged marketing LABEL, not a
// measured value — the wrong kind of fact for a feature whose credibility
// rests entirely on "we checked this".
const NUTRIENT_REASONS = new Set(['sugars', 'sodium', 'satfat', 'fiber']);

// Wording rules, learned from the rest of this codebase: state a fact and a
// thing to look for, never a health claim and never an instruction. "Worth
// knowing" tone, matching the footnote line, not a lecture.
//
// palm_oil names actual alternatives because that advice is specific, true
// anywhere in the world, and checkable on a shelf. The nutrient lines
// deliberately point at label wording the reader can actually scan for rather
// than promising a product exists that we have not verified exists.
const GENERIC_TEXT = {
  sugars: 'Many brands make a no-added-sugar version — worth a look on the same shelf.',
  sodium: 'Look for "reduced sodium" or "no salt added" on the same shelf.',
  satfat: 'A version made with liquid oil instead of palm or hydrogenated fat will usually be lower.',
  fiber: 'A version made with whole grains or added fiber will usually be higher — worth a look on the same shelf.',
  palm_oil: 'Sunflower, rice bran and groundnut oil are the usual alternatives if you want to avoid it.',
};

// Which single issue, if any, is worth one line this scan. The leading
// nutrient claim wins over a palm-oil footnote when both are present —
// arbitrary but stable, and it keeps the "at most one line" promise rather
// than inventing a severity ranking this app has no basis for.
export function pickReason(productClaims, footnotes) {
  const nutrient = productClaims?.[0]?.nutrient;
  if (nutrient && NUTRIENT_REASONS.has(nutrient)) return { kind: 'nutrient', nutrient };
  if ((footnotes || []).some((f) => f?.tag === 'palm_oil')) return { kind: 'palm_oil' };
  return null;
}

function reasonKey(reason) {
  return reason.kind === 'nutrient' ? reason.nutrient : 'palm_oil';
}

export function genericSwap(reason) {
  const text = GENERIC_TEXT[reasonKey(reason)];
  return text ? { text, tier: 'generic' } : null;
}

// Hand-verified specific pairs. EMPTY on purpose — same move as the products
// table in migration 023: the shape is ready, filling it is a deliberate
// follow-up, and an empty table is honest where a generated one would not be.
//
// The intended content is NARROW: same-brand line extensions ("this brand
// makes a no-added-sugar version"), which are the one class of named swap
// worth trusting. They are obviously comparable, sit on the same shelf, carry
// no taste gamble, and can be verified once by hand instead of inferred per
// scan. Do NOT add an entry from a remembered brand or a marketing claim —
// confirm altUpc's real nutriments through off-lookup.js first, the same bar
// as every other fact this app states.
//
// Shape: { forUpc, reasonKind: 'nutrient' | 'palm_oil',
//          reasonValue?: 'sugars' | 'sodium' | 'satfat', altUpc, altName, note }
export const SWAP_SEED = [];

function matchSeed(reason, upc) {
  if (!upc) return null;
  const entry = SWAP_SEED.find((s) =>
    s.forUpc === upc &&
    s.reasonKind === reason.kind &&
    (reason.kind !== 'nutrient' || s.reasonValue === reason.nutrient)
  );
  return entry ? { text: `Try ${entry.altName} instead — ${entry.note}`, tier: 'seed' } : null;
}

// A named product found by swap-discovery.js and already cleared by the real
// verdict engine for THIS user. The copy states the one fact we actually
// verified — the measured difference — and nothing about taste, price or
// whether their store carries it, none of which we know.
export function verifiedSwap(candidateName, nutrient, fromValue, toValue, hasDiet = false) {
  if (!candidateName || typeof fromValue !== 'number' || typeof toValue !== 'number') return null;
  // The diet clause is a CLAIM, and it is only true for a user who has one.
  // Saying "fits your diet too" to someone who never set a diet states
  // something we did not check and they did not ask for.
  const tail = hasDiet ? ', and fits your diet too' : '';

  // Fiber runs the OPPOSITE direction from the other three — a genuine swap
  // here has MORE, not less, so both the arithmetic and the wording flip.
  if (nutrient === 'fiber') {
    if (!(toValue > fromValue)) return null;
    // fromValue <= 0 (no fiber at all, common on refined snacks) would
    // divide by zero — that case is still a real, statable fact on its own.
    if (fromValue <= 0) {
      return { text: `${candidateName} has fiber — this one doesn't${tail}.`, tier: 'verified' };
    }
    // Large gains read as a multiple ("about twice as much fiber"), not a
    // big percentage ("about 400% more") — the same plainMultiple() idiom
    // nutrition-claims.js already uses for saturated fat, reused rather than
    // a second way of saying the same kind of thing. Only small gains, where
    // a multiple would round to nothing useful, fall through to a percent.
    const multiple = plainMultiple(toValue, fromValue);
    if (multiple) {
      return { text: `${candidateName} has ${multiple.replace(/\bthat\b/, 'as much fiber')}${tail}.`, tier: 'verified' };
    }
    const gain = Math.round((toValue / fromValue - 1) * 100);
    if (!Number.isFinite(gain) || gain < 1) return null;
    return { text: `${candidateName} has about ${gain}% more fiber${tail}.`, tier: 'verified' };
  }

  const cut = Math.round((1 - toValue / fromValue) * 100);
  if (!Number.isFinite(cut) || cut < 1) return null;
  const what = { sugars: 'sugar', sodium: 'sodium', satfat: 'saturated fat' }[nutrient];
  if (!what) return null;
  // "no sugar at all" rather than "100% less sugar", which reads like a
  // rounding artefact even when it is exactly true (Coke Zero really is 0g).
  const amount = cut >= 99 ? `no ${what} at all` : `about ${cut}% less ${what}`;
  return { text: `${candidateName} has ${amount}${tail}.`, tier: 'verified' };
}

// The one entry point. Tiers, best first: a verified named product, then a
// hand-checked pair, then category advice. `discovered` is supplied by the
// caller (rebuild-food.js) because finding it is async and cache-gated; this
// function stays pure.
export function suggestSwap({ productClaims = [], footnotes = [], upc = null, discovered = null } = {}) {
  const reason = pickReason(productClaims, footnotes);
  if (!reason) return null;
  return discovered || matchSeed(reason, upc) || genericSwap(reason);
}
