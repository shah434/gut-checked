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

import { findTagByAlias, TIERS, TAGS } from './watchlist.js';
import { ADD_PICK_TOKEN } from './rule-add.js';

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

// RETIRED 2026-07-28. It rode every confident-✅ scan that happened to
// contain an allergy-tier ingredient, which for a cheese or a biscuit is most
// of them — so it became a line users stopped reading, sitting between the
// answer and the actual next action.
//
// The PROMINENT variant above is untouched and still non-negotiable (P1-29b):
// it fires on ❌ and on any read where being wrong has consequences. Dropping
// the calm one removes noise from the case where we are confident and the
// news is good; it removes no warning from the case where we are not.
//
// Kept exported so a stale cached verdict or an old test referencing it
// resolves rather than throwing.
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
// `profileParts` (optional) is what makes this honest for a user who never
// picked a diet. Without it this line read "checked against: Vegetarian,
// Peanut allergy" straight off profileLabel — the same unearned claim fixed
// in the main verdict on 2026-07-28, still live on the two surfaces that use
// THIS function (prepared-food photos and "why"), because both bypass the
// profileParts machinery entirely. Found by auditing for other places the
// bug shows up rather than assuming the first fix covered them.
//
// The "checked against:" wording is left alone on purpose. The main verdict
// says "🔍 Checked as:" and these say "checked against:" — a real
// inconsistency, but unifying it is a shape change on two surfaces and a
// separate decision from removing a false statement.
export function receiptLine(productName, profileLabel, profileParts = null) {
  const parts = Array.isArray(profileParts) && profileParts.length
    ? [...profileParts]
        .sort((a, b) => (a.kind === 'default' ? 1 : 0) - (b.kind === 'default' ? 1 : 0))
        .map(checkedAsPart)
    : null;
  const label = parts ? parts.join(' · ') : profileLabel;
  const against = label
    ? `checked against: ${label}`
    : 'checked against: no diet set — say "change my diet" anytime';
  return productName ? `${productName} · ${against}` : against;
}

// Two very different things arrive in parentheses on a label, and only one is
// worth showing in a one-line summary:
//
//   "wheat (maida)"                                    ← an ALIAS. Keep it:
//       it is often the word the reader actually knows the thing by.
//   "Cheddar Cheese (cultured milk, salt, enzymes)"    ← a SUB-INGREDIENT
//       list. Drop it: it turns a scannable line into a paragraph and tells
//       the reader nothing they can act on. Live example, 2026-07-28.
//
// The heuristic is commas and length, and it is deliberately biased toward
// KEEPING: a gloss with no comma and under 20 characters is an alias, and
// wrongly keeping one costs a few characters, while wrongly dropping one
// could remove the name someone recognises. Nothing here affects matching —
// display only, and the full name still appears under "why".
function shortNotableName(name) {
  return String(name || '')
    .replace(/\s*\(([^)]*)\)/g, (whole, inner) =>
      (inner.includes(',') || inner.length > 20) ? '' : whole)
    .trim();
}

// ── Footnotes (2026-08-09) ───────────────────────────────────────────────────
// One line, last in the body, on EVERY scan that hits a FOOTNOTE-tier tag —
// identical for every profile, because footnote tags carry no category and so
// no profile has anything to say about them (see collectFootnotes).
//
// It is deliberately the plainest line in the message: no verdict symbol, no
// adjective, no implied advice. "🧾 Worth knowing: Red 40 (artificial colors)"
// states a fact and stops. The moment it says "contains artificial dyes ⚠️" it
// is making a health claim this product does not make and cannot support, and
// it starts competing with ❌ for the reader's attention — which is the one
// thing the tier exists to prevent.
//
// 🧾 rather than reusing 🔍, which was the first cut: disclosure mode already
// prints "🔍 Also found: Peanuts." two lines up, and "🔍 Also in here: Red 40"
// under it read as the same line written twice — nothing told the reader why
// peanuts and Red 40 were separated. The marker AND the wording both had to
// diverge. 🧾 is the label itself: this line is a transcription, not a
// finding. Still functional, not decorative, so P1-21 holds.
//
// Named groups collapse a run of related hits into one phrase; an ungrouped
// tag renders as its bare name (watchlist.js explains when to add a group).
// 'color' and 'sweetener' were "artificial color(s)"/"artificial
// sweetener(s)" until 2026-08-10, when real product testing put a natural
// entry in each group — paprika extract (color) and stevia (sweetener),
// both found on live Indian-market records. Calling either "artificial"
// would misstate a real ingredient the same way the E441/gelatin claim
// misstated a real one; the label was renamed neutral rather than accepting
// that.
const FOOTNOTE_GROUP_LABEL = {
  color: { one: 'color additive', many: 'color additives' },
  seed_oil: { one: 'seed oil', many: 'seed oils' },
  preservative: { one: 'preservative', many: 'preservatives' },
  antioxidant: { one: 'antioxidant', many: 'antioxidants' },
  sweetener: { one: 'sweetener', many: 'sweeteners' },
  flavor_enhancer: { one: 'flavor enhancer', many: 'flavor enhancers' },
};

// Bounded so a heavily-additive label can't turn the last line of the message
// into its longest one. Six is roughly two phrases' worth; past that the line
// has stopped being a footnote and the "why" breakdown is the right surface.
const FOOTNOTE_MAX = 6;

export function renderFootnotes(footnotes) {
  const list = (footnotes || []).slice(0, FOOTNOTE_MAX);
  if (!list.length) return null;
  const order = [];
  const byGroup = new Map();
  for (const f of list) {
    // Ungrouped entries each get their own bucket so they never merge with
    // one another under a shared label they don't have.
    const key = f.group || `__solo:${f.tag}`;
    if (!byGroup.has(key)) { byGroup.set(key, []); order.push(key); }
    byGroup.get(key).push(shortNotableName(f.name));
  }
  const phrases = order.map((key) => {
    const names = byGroup.get(key).join(', ');
    const label = FOOTNOTE_GROUP_LABEL[key];
    if (!label) return names;
    return `${names} (${byGroup.get(key).length > 1 ? label.many : label.one})`;
  });
  const more = (footnotes || []).length > FOOTNOTE_MAX ? ' and more' : '';
  return `🧾 Worth knowing: ${phrases.join(' · ')}${more}`;
}

// ── Claims vs reality (2026-08-10, use case #2) ──────────────────────────────
// The retention line: after the safety verdict, one line naming what the front
// of the pack won't. Fed by nutrition-claims.js, which emits only HIGH claims
// off structured OFF/USDA nutriment data — never a "low/healthy" claim, so this
// line can only ever ADD a concern, never reassure.
//
// 📊 is a new, non-verdict glyph on purpose. The five verdict symbols
// (✅❌⚠️❓🚫) are reserved for the safety call; reusing one here would make a
// nutrition fact read as a safety verdict, which it is not. 🧾 belongs to the
// ingredient footnote. This is the third and last non-verdict marker.
//
// FIRST-PASS COPY. The lead word and glyph are deliberately tunable — this is
// new user-facing content, not the parked layout redesign, but the exact
// wording deserves a look on a real screen before it settles.
export function renderClaims(claims) {
  const list = claims || [];
  if (!list.length) return null;
  return `📊 By the numbers: ${list.map((c) => c.text).join(' · ')}`;
}

// ── Swap suggestion (2026-08-10) ────────────────────────────────────────────
// One line of what-to-look-for, when the scan flagged something worth acting
// on. See swap-suggestions.js for why this is category-level advice and not a
// named product — briefly: no free catalogue covers this bot's users, and a
// named recommendation would be the only thing here that actively tells
// someone to eat something without running it through the verdict engine.
//
// 🔄 — a fourth non-verdict glyph, distinct from 📊 (a number found), 🧾 (an
// ingredient found) and the five reserved verdict symbols. Placed LAST of the
// informational stack, below the footnote: it is the least certain line in the
// message and must not compete with the safety call for attention.
export function renderSwapSuggestion(swap) {
  if (!swap || !swap.text) return null;
  return `🔄 ${swap.text}`;
}

// The offer that rides the verdict itself (2026-08-11). Previously the swap
// text landed inline on every scan that had one — now it's held back behind
// a yes/no, and sent as its OWN message (renderSwapSuggestion, above) once
// the user actually asks for it. Same "worth knowing, not worth insisting
// on" tone as the rest of this stack; no health claim, no product name here
// even for the verified tier — that's what the follow-up message is for.
export function renderSwapOffer(swap) {
  if (!swap || !swap.text) return null;
  return `🔄 Want a swap suggestion? Reply *swap*`;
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
//   allergens     [{ name, detail?, tag? }]           (2026-07-25 — every allergy-tier
//                 ingredient present, verdict-mode only; drives "Note -
//                 Other allergens detected". `tag` is the SUBJECT tag, added
//                 2026-07-27 solely so askingAboutTags below can match it)
//   uncertain     { reason, nextAction }             (required when verdict==='uncertain', P1-24)
//
//   -- disclosure mode --
//   vegCall       { verdict:'safe'|'not_safe', deciding? }  (the one allowed call, P1-22)
//   notable       [{ category, name }]               (already ordered, or pass through orderNotable)
//
//   askingAboutTags Set<string> | string[]  (2026-07-27) — the tags an
//     INTERACTIVE ask is about to cover in this same turn. Any allergen whose
//     `tag` is in here loses its typed 'Type "flag X"' CTA, because the
//     buttons already ask that exact question and asking it twice in two
//     modalities is what this field exists to stop. The caller must therefore
//     decide its ask BEFORE rendering — see rebuild-food.js, where
//     findTriggeredCategory is hoisted above the render for this reason.
//     Empty/absent means "no ask this turn": every allergen keeps its CTA.
//
//   suppressDietCta boolean  (2026-07-25) — true when the caller is about to
//     append the actual diet-ask picklist onto this same turn (see
//     rebuild-food.js's sendVerdictWithOptionalDietAsk) — avoids two
//     competing "set your diet" CTAs back to back in one message. Has no
//     effect when profileLabel is set (the CTA never shows then anyway).
//
// Returns the assembled WhatsApp message string.
//
// Disclosure mode (no diet set) now mirrors verdict mode's shape (2026-07-26
// v8 — was a much heavier "{name} - checked!" / "Diet Compatibility:" /
// "Contains:" / dashed-divider / "checked against your preferences" layout
// that read as a visibly different, older product once a user's cousin
// compared screenshots side by side). Same anatomy as verdict mode below:
// "{symbol} {product}", an italic one-line veg call, a "🚫 Contains:" line
// when not vegetarian, a "🔍 Also found:" line for other notable ingredients,
// the allergy self-check line when relevant, no divider. The only things
// that couldn't carry over 1:1: there's no profileLabel to name (that's
// what makes this disclosure, not verdict), so no preferences line — the
// footer's "customize further" CTA already says so.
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
// dashed divider in either mode (2026-07-26) — a blank line separates
// sections in both now.
// "no peanut" reads; "no Peanut allergy" and "no Gluten-free" do not. Turns a
// restriction's display label into the thing being avoided.
//
// Only the two documented label SHAPES are rewritten — "X allergy" and
// "X-free" — because those are the two CATEGORIES.label conventions. Anything
// else (a personal ingredient rule like `onion`, whose label is the tag id)
// is already the bare thing and only needs lowercasing. No attempt is made to
// be clever about unknown shapes: a wrong rewrite here misstates someone's
// safety rules back to them.
function avoidPhrase(label) {
  const s = (label || '').trim();
  const allergy = s.match(/^(.+?)\s+allergy$/i);
  if (allergy) return `no ${allergy[1].toLowerCase()}`;
  const free = s.match(/^(.+?)-free$/i);
  if (free) return `no ${free[1].toLowerCase()}`;
  return `no ${s.toLowerCase()}`;
}

// "🔍 Checked as: Vegetarian · no peanut · no onion" (2026-07-27, replacing
// "🔍 I checked this based on your preferences: Vegetarian, Jain, Peanut
// allergy").
//
// The point is not brevity. It is that the profile a verdict was computed
// against should be VISIBLE on every verdict, because a wrong profile is
// otherwise invisible — it just quietly produces wrong answers, and the user
// has no reason to suspect the profile rather than the app. Seeing it stated
// is what makes someone notice "no onion" is wrong and fix it. That matters
// more as customizing gets faster: the same speed that fills a profile in
// also fills a wrong one in.
//
// Identities render plain, avoidances take "no" — see profileParts
// (profiles.js) for why that split can only be made there. Falls back to the
// flat profileLabel when profileParts is absent, so a caller that hasn't been
// updated (or a stale "why" snapshot, which stores the profile it rendered
// against) still produces a correct line rather than nothing.
// Disclosure mode's version of the same line. A user with no diet set is
// EXACTLY who most needs to know what the answer was measured against —
// otherwise a disclosure reads as if it were a personal verdict, which is
// the specific confusion the diet picklist's own copy was rewritten to
// address ("from their side the first scan read as a dodged question").
// Stating the gap is also how the line gets DISCOVERED: profiled users learn
// to trust and check it because they saw it before they had a profile.
//
// Status only, no call to action — the footer already carries 'Customize
// further by typing "change my diet"', and repeating the instruction one
// line above it reads as nagging. This says what happened; the footer says
// what to do about it.
const CHECKED_AS_NO_DIET = '🔍 Checked as: no diet set yet — general ingredients only';

// A 'default' part (profiles.js) is a base diet the user never picked — it
// still governs the verdict, so it must be stated, but stated as the
// assumption it is. Sorted to the END regardless of restriction order: the
// rules they actually chose read first, the caveat last.
function checkedAsPart(p) {
  if (p.kind === 'avoid') return avoidPhrase(p.label);
  if (p.kind === 'default') return `${p.label.toLowerCase()} (assumed)`;
  return p.label;
}

function renderCheckedAs(v) {
  const raw = Array.isArray(v.profileParts) && v.profileParts.length
    ? [...v.profileParts].sort((a, b) => (a.kind === 'default' ? 1 : 0) - (b.kind === 'default' ? 1 : 0))
    : (v.profileLabel ? v.profileLabel.split(', ').map((label) => ({ label, kind: 'identity' })) : []);
  const parts = raw.map(checkedAsPart);
  if (parts.length) return `🔍 Checked as: ${parts.join(' · ')}`;
  return v.mode === 'disclosure' ? CHECKED_AS_NO_DIET : null;
}

// "_Not suitable for your Vegetarian diet_" is right for a diet identity and
// nonsense for a personal ingredient rule — a live scan (2026-07-27) produced
// "_Not suitable for your garlic diet_" for a user who had simply flagged
// garlic. A rule you added is not a diet you follow.
//
// Identity vs avoidance is already decided in profiles.js (profileParts), so
// this reuses that classification rather than inventing a second, drifting
// opinion about it. With no profileParts to consult (a stale "why" snapshot),
// it falls back to the diet phrasing — the shape every pre-2026-07-27 message
// used, so an old snapshot renders as it always did.
// A 'default' base diet gets disclosure mode's phrasing — "_Not vegetarian_"
// is a statement about the FOOD, true regardless of who is reading it, and
// it is already the wording a no-diet user sees. Neither of the other two
// shapes survives here: "_Not suitable for your Vegetarian diet_" claims a
// diet they never picked, and routing it through the avoid branch renders
// "_You avoid vegetarian_". Both were checked against the real renderer
// before this third branch was added.
// violationLine() and avoidTerm() were REMOVED here (2026-08-12).
//
// They rendered the italic diet line — "_Not suitable for your Vegetarian
// diet_" / "_You avoid garlic_" / "_Not vegetarian_" — which §3.2.1 took off
// the verdict: it restated the user's own setting on the most-read line in
// the product, §2's central complaint.
//
// The two fixes they carried are NOT lost, and that mattered more than the
// code itself:
//   - never call a personal rule a diet ("_Suitable for your garlic diet_",
//     found live 2026-07-27) — now enforced by reasoningLine's `chosen` filter
//     and by checkedAsPart, both of which read profileParts.kind rather than
//     guessing from list order.
//   - never state an ASSUMED base diet as the user's own (2026-07-28) — the
//     same two render kind:'default' as "(assumed)".
// Their tests moved to renderWhyExplanation, with the behaviour.


// ── Product name (PRD-verdict-message.md §3.6) ──────────────────────────────
// Line 1 is the name alone and it is the first thing in the notification
// preview, so it cannot be allowed to push the verdict out of view. OFF titles
// routinely run past 60 characters ("Maggi 2-Minute Masala Noodles Instant
// Noodles 70g Pack of 12").
//
// Two wrapped lines is acceptable; three is not. Break on a word boundary,
// never mid-word. Display only — the full name still goes to history, the
// cache key and Explain more.
const NAME_CAP = 45;

export function displayName(name) {
  const raw = String(name || '').trim();
  if (!raw) return null;
  if (raw.length <= NAME_CAP) return raw;
  const cut = raw.slice(0, NAME_CAP);
  const lastSpace = cut.lastIndexOf(' ');
  // A single 45-character word has no boundary to break on; cutting mid-word
  // is still better than three wrapped lines, so fall back to the hard slice.
  return (lastSpace > 20 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:-]+$/, '') + '…';
}

// ── The call: one fixed sentence per symbol (§3.2) ──────────────────────────
// The reader learns each one once. An earlier draft had seven headline strings
// across four symbols — "Vegetarian", "You're good", "Nothing you avoid",
// "Your call", "I'd skip this one", "I only found this online" — which is
// glyph sprawl traded for string sprawl.
export const CALL = {
  not_safe: '❌ Better skip this',
  uncertain: '⚠️ Your call',
  safe: "✅ You're good",
  unread: "📷 I couldn't read the label",
};

// "Contains" vs "Might have" (PRD-verdict-message.md §3.2.2, step 8).
//
// A dictionary match is a fact: the alias was on the label. A MODEL tag is
// Claude's reading of a blurry panel, and the dictionary did not confirm it.
// Saying "Contains groundnut extract" about a guess asserts something we do
// not know.
//
// This matters more since an unconfirmed allergen started DECIDING the verdict
// (§3.2.2): the ❌ is right — unsure means skip — but the sentence under it has
// to be honest about which kind of certainty it rests on, or the one user who
// checks the packet finds no groundnut and stops trusting the app.
//
// Only the deciding line hedges. "Might have" on every ingredient would make
// the whole message sound unsure.
function containsVerb(violations) {
  const anyGuess = (violations || []).some((x) => x && x.source === 'model');
  return anyGuess ? 'Might have' : 'Contains';
}

// The plain-English gloss for a tag, when the dictionary has one (§4).
//
// Preferred over `detail` because it says more with the same space: "gelatin
// (animal-derived)" tells a reader the category they already inferred from ❌,
// while "gelatin — made from animal bones and skin" tells them the thing they
// did not know. `detail` stays as the fallback for the ~76 tags with no gloss.
function glossFor(tag) {
  return (tag && TAGS[tag] && TAGS[tag].gloss) || null;
}

// One violation, rendered. Gloss wins over detail; neither is required.
function violationPhrase(d) {
  const gloss = glossFor(d.tag);
  if (gloss) return `${d.name} — ${gloss}`;
  return d.detail ? `${d.name} (${d.detail})` : d.name;
}


// ── Buttons (PRD-verdict-message.md §3.7) ───────────────────────────────────
//
// Three fixed labels, no per-scan text. Nothing has to be generated or
// truncated per scan, and each one means the same thing every time.
//
// This supersedes the earlier "one CTA per message" discipline, which existed
// because every CTA was a TYPED instruction ("Reply *swap*", 'Type "flag
// peanut"') and two typed instructions in one message read as competing
// orders. Buttons don't compete the same way: they sit in a row, they are
// visibly optional, and WhatsApp gives us three. What that rule was really
// protecting — never ask the same question twice in two modalities — is kept
// below by yielding the whole set to a riding ask.
//
// `Flag` was rejected as a label: to this audience it reads as report-for-
// abuse. The button answers the question the line above it asked, in the
// user's own words.
// Every id is a token that ALREADY RESOLVES. None of them is new:
//
//   __add_pick__  rule-add.js ADD_PICK_TOKEN — opens the existing picker, the
//                 same one the typed offer opens. The Heads up: line asks
//                 "want me to remember that?" and this is its yes.
//   swap          worker.js:629, the swap_offer pending accepts /^swap$/i
//   why           commands.js:443, alongside "details"
//
// This is the id-IS-the-name convention from CLAUDE.md doing its job: a tap
// sends the id back as text, so tap and typed word take one path. Inventing
// `avoid_it` here — as a first draft did — would have shipped a button that
// resolved nowhere, silently, since an unmatched token just falls through to
// normal routing and answers something else.
export const BUTTON = {
  avoid: { id: ADD_PICK_TOKEN, title: 'Yes, avoid it' },
  swap: { id: 'swap', title: 'Find a swap' },
  explain: { id: 'why', title: 'Explain more' },
};

// Priority: avoid → swap → explain, capped at 3, dropping from the middle.
// `Explain more` therefore always survives — it is the only button present on
// every state, which makes it the one permanent affordance in the product.
//
// Its id is `why`, the command that already exists, so a tap and a typed
// "why" resolve down one path (the id-IS-the-name convention in CLAUDE.md).
// Two doors into the same room is how one of them rots unnoticed.
//
// Returns [] when an ask is riding this message: the ask brings its own
// buttons, and two button rows cannot both be sent. That is the part of the
// one-CTA rule worth keeping.
export function verdictButtons(v) {
  if (v?.askRiding) return [];
  const out = [];
  // The allergen line asked a question — this is its answer.
  //
  // `flagPendingArmed` is REQUIRED, and it is the guard that stops a silent
  // failure. A tap sends `__add_pick__` back as text, which only resolves
  // against a rule_add_offer pending. With no pending armed the token matches
  // nothing — and an unmatched token does not error, it falls through to
  // normal routing and answers something else entirely. The button would look
  // right and quietly do the wrong thing.
  //
  // So the caller must SET this only in the same breath as it writes the
  // pending. Today nothing does, which is correct: the pending is written by
  // the add-offer ask, and an ask takes the whole button row (above). The flag
  // exists so that when someone wires it up, the coupling is explicit rather
  // than assumed.
  if (v?.flagPendingArmed && v?.allergens?.length && v.verdict !== 'not_safe' && !v.askEnumerates) {
    out.push(BUTTON.avoid);
  }
  if (v?.swap && (v.verdict === 'not_safe' || v.verdict === 'uncertain' || v.btw)) out.push(BUTTON.swap);
  out.push(BUTTON.explain);
  if (out.length > 3) out.splice(1, out.length - 3);
  return out;
}

export function renderVerdict(v) {
  const body = [];
  if (v.mode === 'disclosure') {
    // ── Cold start is not a verdict (§3.9.2) ─────────────────────────────
    //
    // Nobody has told us anything, so there is no rule to check and nothing
    // to put a ✅/❌ against. Answering as though there were is what produced
    // "✅ Britannia Good Day / _Vegetarian_ / 🔍 Checked as: no diet set yet"
    // — a tick, a claim and a disclaimer, three lines saying we cannot
    // actually answer.
    //
    // So: the name, then the facts, then (from the caller) the one question
    // that turns this into a real verdict next time.
    //
    // "🔍 Checked as: no diet set yet — general ingredients only" is GONE for
    // the same reason it left verdict mode in §3.2.1. There it restated the
    // user's own settings; here it restates OUR limitation, which is worse —
    // it spends a line telling someone what the product can't do at the exact
    // moment they are deciding whether to keep using it.
    const confidentSafe = v.vegCall?.verdict === 'safe';
    const allergyProminent = !!v.hasAllergyTag && !confidentSafe;

    body.push(displayName(v.productName) || 'This');

    // The veg call is the one thing we CAN say without a profile, so it leads
    // — as a plain statement about the food, not a verdict about the user.
    if (v.vegCall) {
      if (v.vegCall.weakSource) {
        // Doubt about the SOURCE, not the ingredients. "Might not be
        // vegetarian" would point at the wrong thing — it implies we saw
        // something suspicious. We saw no label at all.
        body.push('', "📷 I couldn't read the label.",
          "I found this online, but that's not the same as the packet. Send a photo of the ingredients and I'll check properly.");
      } else if (v.vegCall.verdict === 'not_safe' && v.vegCall.deciding) {
        // Two sentences, not one clause. violationPhrase may already carry an
        // em-dash for its gloss, and "Not vegetarian — has gelatin — made from
        // animal bones and skin" reads as a list of asides.
        body.push('', `Not vegetarian. Has ${violationPhrase(v.vegCall.deciding)}.`);
      } else if (v.vegCall.verdict === 'uncertain' && v.vegCall.deciding) {
        body.push('', `Might not be vegetarian. ${v.vegCall.deciding.name} could come from plants or animals, and the label doesn't say.`);
      } else {
        body.push('', 'Vegetarian.');
      }
    }

    // The rest of what we found, unless the ask below is about to list the
    // same things — the same finding twice, in two registers, was a live bug
    // (2026-07-28) and the rule that fixed it still applies.
    const asking = v.askingAboutTags instanceof Set
      ? v.askingAboutTags
      : new Set(v.askingAboutTags || []);
    if (v.notable && v.notable.length && !asking.size && !v.askEnumerates) {
      body.push('', `Also has ${v.notable.map((n) => shortNotableName(n.name)).join(', ')}.`);
    }

    // §6's aside still applies — it is about the food, and needs no profile.
    if (v.btw) body.push('', `Btw, ${v.btw}`);

    // Promoted allergy line sits WITH the body — this is the "we might be
    // wrong and it matters" case.
    if (allergyProminent) body.push('', ALLERGY_SELFCHECK);
    return finishVerdict(v, body);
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

  // ── The new anatomy (§3.1–3.3, 2026-08-12) ───────────────────────────────
  //
  //   Britannia Good Day          line 1: the name, alone
  //   ❌ Better skip this          line 2: the call, one fixed sentence
  //                               blank
  //   Has egg.                     the reason — ❌ / ⚠️ only, never on ✅
  //
  // What was removed, and why each was carrying its weight badly:
  //
  //   "_Not suitable for your Vegetarian diet_" — restates the user's own
  //   setting on the most-read line in the product. §2's central complaint.
  //   Profile visibility moved to the three surfaces in §3.2.1.
  //
  //   "🔍 Checked as: Vegetarian · no peanut" — same fact, second time, in the
  //   same message. Now lives in Explain more, where someone who tapped
  //   BECAUSE a verdict surprised them will actually look for it.
  //
  //   "🚫" on the reason line — the header symbol already says which way this
  //   went. A second symbol two lines down reads as a second verdict.
  const nameLine = displayName(v.productName) || 'This';

  if (v.verdict === 'not_safe') {
    const violations = (v.violations && v.violations.length) ? v.violations : (v.deciding ? [v.deciding] : []);
    body.push(nameLine, CALL.not_safe);
    const verb = containsVerb(violations) === 'Contains' ? 'Has' : 'Might have';
    if (violations.length === 1) {
      body.push('', `${verb} ${violationPhrase(violations[0])}.`);
    } else if (violations.length > 1) {
      // Two named inline, then an honest tail. §3.4: with no gloss the tail
      // attaches to the sentence; with one it gets its own, because a gloss
      // has already closed the sentence.
      const shown = violations.slice(0, 2).map(violationPhrase);
      const more = violations.length > 2;
      const lastHasGloss = /—/.test(shown[shown.length - 1]);
      if (more && lastHasGloss) body.push('', `${verb} ${shown.join(', ')}. And more.`);
      else if (more) body.push('', `${verb} ${shown.join(' and ')}, and more.`);
      else body.push('', `${verb} ${shown.join(' and ')}.`);
    }
  } else if (v.verdict === 'uncertain') {
    body.push(nameLine, CALL.uncertain);
    // §4's glosses put the reason IN the message, which is what retired the
    // separate "Why?" button — so this line has to carry its weight.
    if (v.uncertain?.reason) body.push('', `${v.uncertain.reason.charAt(0).toUpperCase()}${v.uncertain.reason.slice(1)}.`);
  } else {
    // ✅ names no diet. "✅ Vegetarian" for a user who told us they are
    // vegetarian spends the most valuable line on the least surprising fact
    // (§2), and it is not an answer to "should I buy this" (§1).
    body.push(nameLine, CALL.safe);
  }

  // renderCheckedAs is deliberately NOT called here any more — §3.2.1 moved
  // profile visibility off the verdict. It still serves "why" and the
  // prepared-food path, which have no other surface for it.

  // Only lists allergens the user HASN'T already told us about —
  // evaluateWithProfile already excludes anything covered by a confirmed
  // restriction, so whatever's left here is genuinely new information, not
  // a repeat of the diet-clause violation named above.
  // `askEnumerates` — the riding ask shows its OWN full list of everything it
  // can flag (the add loop's picker). Then this block must stand down, or the
  // message contradicts itself: live 2026-07-28, the verdict listed ONE thing
  // ("⚠️ I also found: • Cultured milk") and the picker beneath it offered
  // TWO (milk AND potato), because this block is allergy-tier only while
  // flaggableFromScan returns everything flaggable. The user read the
  // one-item list as the whole story and was surprised by the picker.
  //
  // Deliberately NOT extended to every ask. A category ask offers two rows
  // about one category, so the list still adds real information beside it —
  // that was the 2026-07-27 call (the CTA yields, the list stays) and it
  // stands. Only an ask that already enumerates a SUPERSET replaces it.
  // §6: one aside, ✅ only. On a ❌ they have been told to put it down, so
  // sugar content is not why; on a ⚠️ they are already being asked to decide
  // one thing and a second consideration muddies it.
  if (v.btw && v.verdict === 'safe') body.push('', `Btw, ${v.btw}`);

  // ── Heads up: the allergen line (§3.3) ───────────────────────────────────
  //
  // Two things with different costs, and splitting them is what let the FACT
  // survive on a ❌:
  //   the fact     "has pistachios"              one short line, safety info
  //   the question "Want me to remember that?"   an ask slot, an interruption
  //
  // The fact appears on EVERY state. No verdict, threshold or prediction can
  // withhold it. Only the question is withheld, and only on ❌ — asking while
  // someone is putting the packet back is bad timing, and they will give a
  // better answer on a scan where they might actually eat it.
  //
  // We do not know they won't eat it. We know we told them not to.
  if (v.allergens && v.allergens.length && !v.askEnumerates) {
    // A cross-contamination advisory IS a sentence already — its name is the
    // label's own words ("may contain peanuts"), so prefixing "has" produces
    // "has may contain peanuts". Those keep their own phrasing; real
    // ingredients get the verb.
    const advisory = [];
    const direct = [];
    for (const a of v.allergens) {
      const n = a.name.toLowerCase();
      (/^(may contain|made (on|in)|processed in|manufactured in)/.test(n) ? advisory : direct).push(n);
    }
    const joinList = (xs) => xs.length === 1 ? xs[0]
      : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
    const asking = v.askingAboutTags instanceof Set
      ? v.askingAboutTags
      : new Set(v.askingAboutTags || []);
    // The question is suppressed on ❌ and whenever an interactive ask is
    // already covering it in this same turn.
    const askable = v.verdict !== 'not_safe' && !asking.size;
    const phrases = [];
    if (direct.length) phrases.push(`${askable ? 'has' : 'also has'} ${joinList(direct)}`);
    if (advisory.length) phrases.push(joinList(advisory));
    const said = phrases.join(', and ');
    body.push('', askable
      ? `Heads up: ${said}. Want me to remember that?`
      : `Heads up: ${said}.`);
  }

  // Claims-vs-reality, then the footnote — both below everything actionable,
  // claims first because a "high in sugar" is more use to the reader than a
  // dye note.
  // Footnotes and the swap offer are NOT lines any more (§3.5, 2026-08-12).
  //
  // The footnote ("Worth knowing: Palm Oil") is trivia: true, unactionable,
  // and it fired even on a ❌ the reader had already been told to put down.
  // It moves to Explain more, which exists to hold exactly this.
  //
  // The swap is not gone, it is a BUTTON (§3.7). A line reading "Want a swap
  // suggestion? Reply *swap*" was the same offer twice once a button existed —
  // and the button is the better half, since one tap beats typing.
  return finishVerdict(v, body);
}

// Shared tail: the calm allergy footer variant, the rotating hint, and the
// "no diet set" CTA. Both mode branches above build their own body, then
// converge on this identical footer logic.
function finishVerdict(v, body) {
  // Footer stack: the calm allergy variant (confident ✅ only), the rotating
  // hint, then — permanent, zero-cost (2026-07-24 affordance, moved from the
  // receipt line into the footer, then reworded 2026-07-25) — the "no diet
  // set" prompt. Only when no diet is set at all AND the caller isn't about
  // to append the real diet-ask picklist onto this same message (that would
  // be two competing CTAs back to back — see suppressDietCta above).
  const footer = [];
  if (v.hint) footer.push(v.hint);
  // `noDietSet` when the caller knows (it consults hasConfirmedDiet), falling
  // back to the old `!profileLabel` test for callers that don't pass it —
  // including stale "why" snapshots. The fallback is why this line was
  // invisible to the very users who most need it: someone who flagged a
  // peanut allergy has a profileLabel ("Vegetarian, Peanut allergy") and no
  // diet, so the CTA suppressed itself for the one group with no other way in.
  const noDietSet = v.noDietSet ?? !v.profileLabel;
  if (noDietSet && !v.suppressDietCta) footer.push('💡 Customize further by typing "change my diet"');

  return [
    body.join('\n'),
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
    if (evald.vegCall.verdict === 'not_safe') {
      return `${evald.vegCall.deciding.name} is animal-derived, so this isn't vegetarian.`;
    }
    // Without this branch an uncertain veg call explained itself as "Nothing
    // here breaks vegetarian" — the ❓ in the message and the ✅ reasoning
    // under "why", from the same evaluation.
    if (evald.vegCall.verdict === 'uncertain') {
      return `${evald.vegCall.deciding.name} can be plant- or animal-derived, and the label doesn't say which.`;
    }
    return `Nothing here breaks vegetarian.`;
  }
  if (evald.verdict === 'not_safe') {
    const violates = evald.deciding.violates;
    return `${evald.deciding.name} is flagged${evald.deciding.detail ? ` (${evald.deciding.detail})` : ''}, which isn't ${violates}.`;
  }
  if (evald.verdict === 'uncertain') {
    return evald.uncertain.reason.charAt(0).toUpperCase() + evald.uncertain.reason.slice(1) + '.';
  }
  // Same unearned claim as the receipt line, in prose: "Nothing here matches
  // your Vegetarian, Peanut allergy restrictions" for a user who only ever
  // flagged peanut. With parts available, name only what they actually chose;
  // with nothing chosen at all, say so plainly rather than inventing a diet.
  const chosen = (Array.isArray(evald.profileParts) ? evald.profileParts : [])
    .filter((x) => x.kind !== 'default')
    .map((x) => x.label);
  if (chosen.length) return `Nothing here matches your ${chosen.join(', ')} restrictions.`;
  if (Array.isArray(evald.profileParts) && evald.profileParts.length) return `Nothing here was flagged.`;
  return evald.profileLabel
    ? `Nothing here matches your ${evald.profileLabel} restrictions.`
    : `Nothing here was flagged.`;
}

// Marker precedence: violation → override → caution → plain (2026-08-12).
//
// `alwaysWarn` used to be checked FIRST, which inverted the one case that
// matters most. A user with a declared peanut allergy scanning "may contain
// peanuts" gets a hard ❌ from the evaluator (promoteToCategoryRule puts the
// cross-contamination tag in their restrictions), and the message says so —
// but this list rendered it as:
//
//   ⚠️ May Contain Peanuts — shared-facility warning, always shown
//
// "always shown" reads as ROUTINE, everybody gets this. For the one reader it
// could actually hurt, the most important line on the screen was dressed as
// boilerplate, and it contradicted the ❌ they had just been given.
//
// rankIngredient below already sorted violations above cautions, so the render
// was disagreeing with its own sort order.
//
// Nothing is suppressed by this change: an alwaysWarn tag the user has NO rule
// for still renders ⚠️, exactly as before. P1-13 stands — "may contain X" warns
// everyone, and only that user telling us they don't have that allergy removes
// it. This only decides which marker wins when BOTH apply.
function ingredientLine(ing) {
  if (ing.violates) {
    // A violation that is ALSO a shared-facility line keeps saying so. The
    // marker changes (❌, because it broke their rule); the explanation does
    // not, because "may contain peanuts" and "contains peanuts" are different
    // risks and an allergic reader is exactly the person who needs to know
    // which one this is. Dropping it would trade one kind of wrong marker for
    // a missing fact.
    const why = ing.alwaysWarn ? `${ing.violates} (shared facility)` : ing.violates;
    return `❌ ${ing.name} — ${why}${ing.source === 'model' ? " (Claude's read)" : ''}`;
  }
  if (ing.overridden) return `✅ ${ing.name} — you said this is fine`;
  if (ing.alwaysWarn) return `⚠️ ${ing.name} — shared-facility warning, always shown`;
  return `· ${ing.name}`;
}

// Violations first (2026-07-25, live-testing feedback) — a long ingredient
// list could bury the ❌ lines deep in scan order; leading with what
// actually matters means the user doesn't have to scroll to find it.
// Stable within each group (rank ties keep their original relative order):
// violates → alwaysWarn → overridden → everything else.
//
// This is READING order, a different question from ingredientLine's marker
// precedence above (which decides the symbol when an ingredient is both
// overridden and alwaysWarn). A caution outranks an override for attention,
// even though an explicit "this is fine" outranks it for labelling. Don't
// collapse the two orderings — they answer different questions.
function rankIngredient(ing) {
  if (ing.violates) return 0;
  if (ing.alwaysWarn) return 1;
  if (ing.overridden) return 2;
  return 3;
}

// ── The full ingredient list — a SEPARATE ask (§7.1.2) ──────────────────────
//
// §7.1.2 cuts the list from Explain more: "this message exists to EXPLAIN, and
// a data dump is not an explanation. A user who wants the full list can ask
// for it; that's a separate ask with a separate answer."
//
// This is that separate answer. `why` and `details` were aliases in
// commands.js; they are now two questions with two shapes — "why did you say
// that" and "what's actually in it". Splitting them is what lets Explain more
// stay short WITHOUT deleting the list, and it keeps ingredientLine's marker
// precedence (a declared allergy beats the shared-facility notice) on a real
// surface instead of orphaning it.
export function renderIngredientList({ evald, explained, productName }) {
  const name = displayName(productName);
  const out = name ? [name, ''] : [];
  if (!explained || !explained.length) {
    out.push("I don't have an ingredient list for this one.");
    return assemble([out.join('\n')]);
  }
  const ordered = explained
    .map((ing, idx) => ({ ing, idx }))
    .sort((a, b) => rankIngredient(a.ing) - rankIngredient(b.ing) || a.idx - b.idx)
    .map(({ ing }) => ing);
  out.push('*Everything in it*');
  for (const ing of ordered) out.push(ingredientLine(ing));
  const foot = renderFootnotes(evald?.footnotes);
  if (foot) { out.push(''); out.push(foot); }
  return assemble([out.join('\n')]);
}

// ── Explain more (§7.1) ─────────────────────────────────────────────────────
//
//   Britannia Good Day — better skip this
//
//   *Why*
//   Has egg solids. Also gelatin — made from animal bones and skin.
//
//   *The sugar*
//   A quarter of this is sugar. High starts at 21g per 100g; this is 24g.
//
// A SECOND message, sent only after the tap, so it costs nothing on the scans
// nobody taps — which is most of them.
//
// One recap line, then at most two sections. §7.1.2 is explicit about what is
// NOT here and each was in an earlier draft: no ingredient list, no "What I
// checked against" section, no thresholds table, no buttons. This message
// exists to EXPLAIN, and a data dump is not an explanation.

// The recap: product name and the call, on one line. By the time this arrives
// the verdict may have scrolled away, so this is the one repetition worth
// paying for. A line, not a section.
const RECAP_CALL = {
  not_safe: 'better skip this',
  uncertain: 'your call',
  safe: "you're good",
};

function recapLine(evald, productName) {
  const name = displayName(productName);
  if (evald?.mode === 'disclosure') return name;
  const call = RECAP_CALL[evald?.verdict];
  if (!name) return call ? call.charAt(0).toUpperCase() + call.slice(1) : null;
  return call ? `${name} — ${call}` : name;
}

// *Why* — what we found AND what it means, in the same sentence.
//
// An earlier draft split these into "What I found" then "What that means".
// Merging them is deliberate: repeating "Has egg." at the top wastes the
// screen (they read it two seconds ago and tapped BECAUSE they wanted more),
// and nobody speaks in two sections — real speech is "it's got egg solids,
// that's just dried egg."
//
// Glosses are capped at two (§7.1.1). Findings scale fine — one clause each —
// but explanations don't: four is four paragraphs, the wall of text this
// design exists to avoid. So a gloss is gated on UNFAMILIARITY, not on count.
// Nobody needs egg explained; everybody needs mono- & diglycerides explained.
const MAX_GLOSSES = 2;

function whySection(evald) {
  // ✅ — name the rules it passed (§7.1.3). This is the §2 sin on the verdict
  // line and correct here: they tapped a button asking what was checked, so
  // answering that is the whole job, and it is where someone notices "no
  // onion" is wrong.
  if (evald?.mode === 'verdict' && evald.verdict === 'safe') {
    // "breaks Vegetarian and no peanut" does not parse. Identities are a thing
    // the food can break; avoidances are a list. So: "Nothing here breaks
    // vegetarian, and no peanuts." Identities lowercase — mid-sentence they
    // are ordinary words, not proper nouns.
    const parts = (Array.isArray(evald.profileParts) ? evald.profileParts : [])
      .filter((x) => x.kind !== 'default');
    const identities = parts.filter((x) => x.kind === 'identity').map((x) => x.label.toLowerCase());
    const avoids = parts.filter((x) => x.kind !== 'identity').map(checkedAsPart);
    if (identities.length && avoids.length) {
      return `Nothing here breaks ${humanJoin(identities)}, and ${humanJoin(avoids)}.`;
    }
    if (identities.length) return `Nothing here breaks ${humanJoin(identities)}.`;
    if (avoids.length) return `Nothing here has ${humanJoin(avoids.map((a) => a.replace(/^no /, '')))}.`;
    return 'Nothing here breaks any rule you have set.';
  }

  if (evald?.mode === 'disclosure') {
    if (evald.vegCall?.weakSource) return null;
    if (evald.vegCall?.verdict === 'not_safe' && evald.vegCall.deciding) {
      return `Not vegetarian. Has ${violationPhrase(evald.vegCall.deciding)}.`;
    }
    if (evald.vegCall?.verdict === 'uncertain' && evald.vegCall.deciding) {
      return `${evald.vegCall.deciding.name} could come from plants or animals, and the label doesn't say.`;
    }
    return 'Nothing here breaks vegetarian.';
  }

  if (evald?.verdict === 'uncertain') {
    const r = evald.uncertain?.reason;
    return r ? `${r.charAt(0).toUpperCase()}${r.slice(1)}.` : null;
  }

  const violations = (evald?.violations?.length ? evald.violations : (evald?.deciding ? [evald.deciding] : []));
  if (!violations.length) return null;
  let glossed = 0;
  const parts = violations.map((v) => {
    const gloss = glossFor(v.tag);
    if (gloss && glossed < MAX_GLOSSES) { glossed += 1; return `${v.name} — ${gloss}`; }
    return v.name;
  });
  const verb = containsVerb(violations) === 'Contains' ? 'Has' : 'Might have';
  if (parts.length === 1) return `${verb} ${parts[0]}.`;
  return `${verb} ${parts[0]}. Also ${humanJoin(parts.slice(1))}.`;
}

function humanJoin(xs) {
  if (xs.length <= 1) return xs[0] || '';
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

// *The sugar* / *The salt* — named after the nutrient, not headed "Health".
// A filing label carries no information, and "Health" invites the wellness-app
// tone §9 exists to prevent. Naming the nutrient keeps the sentence on the
// packet and off the person (§7.2). Omitted when nothing fired, which is most
// scans.
const NUTRIENT_HEADER = { sugars: '*The sugar*', sodium: '*The salt*', satfat: '*The fat*' };

function nutrientSection(evald) {
  if (!evald?.btw) return null;
  const claim = (evald.claims || [])[0];
  const header = NUTRIENT_HEADER[claim?.nutrient]
    || (/sugar/i.test(evald.btw) ? '*The sugar*' : /salt/i.test(evald.btw) ? '*The salt*' : '*The fat*');
  const body = [evald.btw.charAt(0).toUpperCase() + evald.btw.slice(1)];
  // The figure and the bar in the same breath — that is what separates this
  // from a wellness app with opinions, and why the threshold is inline rather
  // than in a sources footer nobody reads.
  if (claim) body.push(`High starts at ${claim.threshold}g per 100g; this is ${Math.round(claim.value * 10) / 10}g.`);
  return [header, body.join(' ')];
}

export function renderWhyExplanation({ evald, explained, productName, profileLabel, profileParts = evald?.profileParts || null }) {
  const v = { ...evald, profileLabel, profileParts };
  const out = [];

  const recap = recapLine(v, productName);
  if (recap) out.push(recap);

  // 📷 — we never read their packet. Say what we have and where it came from
  // (§7.1.3): showing a database record unlabelled presents it as if we read
  // the label, which is the exact thing this state exists to be honest about.
  if (v.mode === 'disclosure' && v.vegCall?.weakSource) {
    out.push('', '*What I could check*',
      'I have an ingredient list from an online database — not from your packet, and recipes change.');
    const names = (explained || []).map((i) => i.name).filter(Boolean);
    if (names.length) out.push('', '*What that list says*', names.join(', ') + '.');
    out.push('', "Send a photo of the ingredients and I'll check properly.");
    return assemble([out.join('\n')]);
  }

  const why = whySection(v);
  if (why) out.push('', '*Why*', why);

  const nutrient = nutrientSection(v);
  if (nutrient) out.push('', ...nutrient);

  // Footnotes live with the ingredient list, not here — "🧾 Worth knowing:
  // Red 40" is a fact about the packet, which is what that ask is for. §7.1's
  // shape is one recap line and at most two sections, and a third would be
  // exactly the data dump §7.1.2 cuts.

  return assemble([out.join('\n')]);
}

// ── Prepared-food photos (P1-29a) ────────────────────────────────────────────
// Deterministic by construction: this NEVER calls evaluateVerdict, so there is
// no code path by which a confidently-tagged typical ingredient could produce
// a hard ✅/❌ here — the "always uncertain" guarantee doesn't depend on trusting
// Claude's confidence score, it's structural. The watchlist lookup below is
// used ONLY to decide whether to show the allergy self-check line (P1-45:
// inferred-but-unconfirmed evidence may ADD caution, never relax or verdict).
export function renderPreparedFoodVerdict({ dishName, typicalConcerns, productName, profileLabel, profileParts, hint }) {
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
    receiptLine(productName, profileLabel, profileParts),
    footer.length ? footer.join('\n') : '',
  ]);
}
