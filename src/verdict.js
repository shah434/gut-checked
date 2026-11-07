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

import { findTagByAlias, TIERS, TAGS, CATEGORIES } from './watchlist.js';
import { ADD_PICK_TOKEN } from './rule-add.js';
import { ruleLabel, CATEGORY_RULE_PREFIX } from './profile-edit.js';
import { askCategoryFor, allergyRowNames } from './allergen-relevance.js';
import { SEVERITY } from './panel-facts.js';
import { shortNotableName } from './utils.js';
import { advisoryLabelWords } from './advisory-ask.js';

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

// shortNotableName moved to utils.js (2026-08-17) so panel-facts.js can use
// it too, without a circular import (verdict.js already imports FROM
// panel-facts.js). See utils.js for the full "why" comment.

// ── Footnotes → the `Btw,` aside (2026-08-09, rehomed 2026-08-12) ────────────
//
// Red 40 and the rest USED to be their own line, "🧾 Worth knowing: Red 40
// (color additive)", last in the body of every scan that hit a FOOTNOTE-tier
// tag. §3.5 cut that line: a fifth glyph and a permanent extra row for trivia,
// firing even on a ❌ the reader had already been told to put down. For a few
// hours it had no surface at all, which was worse — the tier still computed,
// nothing rendered.
//
// It now rides the ONE aside slot, `Btw,` (§6), behind the nutrition line.
// That is the right home for three reasons:
//   - the slot's job is already "one true thing about the food that isn't the
//     verdict", which is exactly what a footnote is;
//   - it inherits the slot's suppression rules for free — ✅ and cold start
//     only, never on a ❌ or a ⚠️ (see asideLine), which is precisely the
//     misfire that got the old line cut;
//   - one slot means it can never stack with the sugar line into a panel.
//
// Nutrition WINS the slot when both are available. "over half of this is
// sugar" is the more consequential fact and the rarer one (~11% of real
// products vs. a color or preservative on most of the aisle), so ranking
// additives above it would make the aside wallpaper and bury the line people
// actually act on.
//
// The tier's promise is unchanged and load-bearing: no verdict symbol, no
// adjective, no implied advice. "has color additives (Red 40)" states a fact
// and stops. The moment it says "contains artificial dyes ⚠️" it is making a
// health claim this product cannot support, and it starts competing with ❌
// for attention — the one thing the tier exists to prevent.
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

// One plain fact appended after the group/name, for the footnotes people
// actually ask "so what is that" about (2026-08-14, live request). Everything
// else in this tier stays name-only on purpose — see FOOTNOTE_ASIDE_ORDER's
// comment: the tier forbids a health judgement, and most of these entries
// (colors, preservatives, sweeteners) have no single fact that's true of the
// whole group without becoming one. Every entry here is different: each
// clause is a fixed fact about what the thing IS, true every time, never a
// verdict on whether that's good or bad — the reader still decides that part.
//
// seed_oil: what the group name doesn't explain by itself to someone who has
// never seen the term — it's a category of oils, not one thing.
//
// palm_oil: composition, not measurement. Palm oil runs ~50% saturated fat by
// its nature — a fixed fact about the ingredient, unlike the per-scan
// nutrition Btw line (nutrition-claims.js), which reads a specific product's
// OFF/USDA record and is only as reliable as that one entry. "High in
// saturated fat" here is always true; that per-product number sometimes
// isn't, which is exactly why the two lines are built differently.
//
// coconut_oil/olive_oil/avocado_oil (2026-08-22, live bug — "Also in here:
// Coconut oil" named the ingredient and said nothing else) and
// flaxseed/chia/vanaspati/interesterified_fat/traditional_sugar (same sweep,
// added together): every wording below already exists verbatim as an
// Explain-More panel fact in panel-facts.js (stableFatGreen's "a good fat,
// not a refined seed oil", FAT-OMEGA3's "a source of omega-3", FAT-TRANS's
// "that means trans fat, the worst kind", SUGAR-OK's "still sugar") — copied
// here, not reworded, so the quick verdict and the deep panel never say two
// different things about the same fact. The other ~25 solo footnote tags
// (dyes, preservatives, sodium triggers, ...) are deliberately NOT given one
// yet — several would need real judgment calls this file's own header warns
// against making casually (verdict-eval.js's isUncertainOnly/collectFootnotes
// discipline is about WHETHER to report a tag; this is the same "don't imply
// a verdict the tier forbids" discipline applied to HOW to word it).
const FOOTNOTE_FACT = {
  seed_oil: 'pressed from seeds like sunflower, canola or corn',
  palm_oil: 'high in saturated fat',
  coconut_oil: 'a good fat, not a refined seed oil',
  olive_oil: 'a good fat, not a refined seed oil',
  avocado_oil: 'a good fat, not a refined seed oil',
  flaxseed: 'a source of omega-3',
  chia: 'a source of omega-3',
  vanaspati: 'trans fat, the worst kind',
  interesterified_fat: 'trans fat, the worst kind',
  traditional_sugar: 'still sugar',
};

// One aside, so one group — "assuming that's the most important one" is the
// whole design. This is the ranking that decides which.
//
// It is ordered by how much someone would want to know, not by any health
// judgement (the tier forbids one). Colors and sweeteners are the "what is
// this doing in my food" items people scan labels for; palm oil is named
// explicitly because it is the single additive this audience asks about most
// and it carries no group, so it would otherwise sort behind an antioxidant.
// Preservatives and antioxidants are on almost everything, so they rank last —
// a fact that is true of the entire aisle is not worth the one slot.
//
// palm_oil MOVED UP 2026-08-17, from behind flavor_enhancer to second. Found
// while giving the footnote its own row (see footnoteRow below): MAGGI
// carries palm oil, MSG AND guar gum, and because only ONE group is ever
// named, the line said "this has a flavor enhancer — Flavour Enhancer (INS
// 621)" and never mentioned the palm oil at all. This list's own comment
// above already calls palm oil "the single additive this audience asks about
// most" — it just sat below a group that outranked it, contradicting its own
// stated reason. Colors stay first (the "what is this doing in my food"
// items people scan labels for).
const FOOTNOTE_ASIDE_ORDER = [
  'color', '__solo:palm_oil', 'sweetener', 'flavor_enhancer', 'seed_oil',
  'preservative', 'antioxidant',
];

// ASKABLE_CATEGORIES (allergen-relevance.js), said as a plain noun for the
// "Heads up: has X" line — not the picker's own label ("Peanut allergy",
// "Gluten-free"), which doesn't compose with "has" ("has gluten-free" isn't
// a sentence). This is the display-only counterpart to firstHitClause below,
// which solves the identical "picker label doesn't compose with plain
// prose" problem for a different sentence shape.
const HEADS_UP_ALLERGEN_LABEL = {
  peanut: 'peanut', tree_nut: 'tree nuts', sesame: 'sesame', soy: 'soy',
  shellfish: 'shellfish', dairy_free: 'dairy', gluten_free: 'gluten', eggless: 'egg',
};

// At most two named, then a count. Three names in an aside is a list, and the
// point of the line is that it can be read without stopping.
const ASIDE_NAMES = 2;

function article(word) {
  return /^[aeiou]/i.test(word) ? 'an' : 'a';
}

// Indian labels are very often set in full caps, and the old 🧾 line got away
// with printing them verbatim because it was explicitly a TRANSCRIPTION — caps
// read as "this is what the packet says". Inside a sentence they read as
// shouting: "Btw, this has REFINED PALM OIL." was 16 of the 345 products in
// the backtest sample, the single most common aside there is.
//
// Only a name that is ENTIRELY caps is touched, and only word by word, so a
// genuine acronym survives: BHA and MSG are single short words and are left
// alone, E322 and INS 471 contain digits and are left alone, while "REFINED
// PALM OIL" becomes "Refined Palm Oil". A name that already has any lowercase
// is the author's own casing and is never second-guessed.
// The allowlist is the additive-code vocabulary this domain actually prints,
// and it exists because a length rule cannot separate "OIL" from "INS": both
// are three caps. Guessing by length gave "Refined Palm OIL" one way and
// "Ins 471" the other.
// PGPR/CMC/SSL added (2026-08-17, found writing the footnoteLabel tests for
// these three) — same acronym-preservation gap BHA/BHT/TBHQ were already
// added for; a packet printing "PGPR" was becoming "Pgpr".
const CAPS_KEEP = /^(E|INS|SIN|FD|C|BHA|BHT|TBHQ|EDTA|MSG|GMO|UHT|PGPR|CMC|SSL)$/;

function softenCaps(name) {
  const s = String(name || '');
  if (/[a-z]/.test(s)) return s;
  return s.replace(/[A-Za-z]+/g, (w) =>
    CAPS_KEEP.test(w) ? w : w.charAt(0) + w.slice(1).toLowerCase());
}

// An ingredient name, or a sentence that happens to sit in the ingredient
// list? Real Indian labels print batch-code legends inside the ingredients
// panel — the sample contained "MATCH THE SYMBOL (^ OR AA WITH THE LAST
// CHARACTER OF BATCH NUMBER WHEREIN A DENOTES REFINED PALMOLEIN…", 150
// characters of it, and the aside rendered the whole thing.
//
// The old line survived this by luck: it was bounded by COUNT (six entries),
// never by length, so one junk entry was one junk line. Bounds are on the
// shape of an ingredient name instead — "REFINED PALM OIL & INTERESTERIFIED
// VEGETABLE FAT" is a real one at 6 words, and nothing real is longer.
const MAX_ASIDE_NAME = 50;
function looksLikeAnIngredient(name) {
  const s = String(name || '').trim();
  return !!s && s.length <= MAX_ASIDE_NAME && s.split(/\s+/).length <= 6;
}

// Same word, ignoring case, plural and punctuation — "Colours" vs "color
// additive" is not caught by this, but "Colours" vs "colour" is, which is the
// shape the real products take.
function sameWord(a, b) {
  // British spellings are the norm on Indian labels — "Colours" against the
  // group word "color" is the actual case, and without the fold it slipped
  // through as "a color additive — Colours".
  const norm = (x) => String(x || '').toLowerCase()
    .replace(/our/g, 'or').replace(/[^a-z]/g, '').replace(/s$/, '');
  const na = norm(a);
  return !!na && (na === norm(b) || na === norm(b.split(' ')[0]));
}

// Returns the aside CLAUSE (lowercase, no `Btw,` prefix — the caller adds it,
// same contract as btwNutritionLine), or null.
export function footnoteAside(footnotes) {
  const list = (footnotes || []).filter(Boolean);
  if (!list.length) return null;

  // Ungrouped entries each get their own bucket so they never merge with one
  // another under a shared label they don't have.
  const order = [];
  const byGroup = new Map();
  const labelled = new Map();   // group key → the tag's footnoteLabel, if any
  for (const f of list) {
    const name = softenCaps(shortNotableName(f.name));
    // A group whose every name is unprintable is skipped entirely rather than
    // rendered label-only ("this has a color additive." names nothing and
    // answers nothing), so the ranking below falls through to the next group.
    if (!looksLikeAnIngredient(name)) continue;
    const group = FOOTNOTE_GROUP_LABEL[f.group] ? f.group : null;
    // "a color additive — Colours" — three real products in the sample list
    // the additive class as the ingredient, so the name added nothing but a
    // stutter. Nothing else in the entry is wrong, so drop just the name.
    if (group && sameWord(name, FOOTNOTE_GROUP_LABEL[group].one)) continue;
    const key = group || `__solo:${f.tag}`;
    if (!byGroup.has(key)) { byGroup.set(key, []); order.push(key); }
    byGroup.get(key).push(name);
    if (!group) {
      const lab = TAGS[f.tag]?.footnoteLabel;
      // Only when the packet didn't already say it — "palm oil (listed as
      // Palm Oil)" is the stutter this exists to avoid.
      if (lab && !name.toLowerCase().includes(lab.toLowerCase())) labelled.set(key, lab);
    }
  }
  if (!order.length) return null;

  const rank = (k) => {
    const i = FOOTNOTE_ASIDE_ORDER.indexOf(k);
    return i === -1 ? FOOTNOTE_ASIDE_ORDER.length : i;
  };
  // Stable: equal ranks keep the order the ingredients appeared in.
  const key = order.slice().sort((a, b) => rank(a) - rank(b))[0];
  const names = byGroup.get(key);
  const label = FOOTNOTE_GROUP_LABEL[key];

  // No group means no group LABEL, and inventing one would be the E441
  // mistake. The tag's own footnoteLabel is not an invention — it is the
  // common name for the thing the alias already matched — so it renders with
  // the packet's wording kept alongside it.
  // The fact clause only when there's ONE name being said — parallel to
  // labelled's own single-name gate above. "this has palm oil and mustard
  // oil, high in saturated fat" would misattribute the fact to a name it
  // doesn't apply to; silence is correct there, not a fallback worth forcing.
  const soloTag = key.startsWith('__solo:') ? key.slice('__solo:'.length) : null;
  const factFor = (groupOrTag) => (names.length === 1 ? FOOTNOTE_FACT[groupOrTag] : null);

  if (!label) {
    const shownSolo = names.slice(0, ASIDE_NAMES);
    const lab = labelled.get(key);
    const fact = factFor(soloTag);
    // Quoted, not bracketed: the packet's own wording routinely carries its
    // own brackets ("Edible Vegetable Oil (Palmolein)"), and "palm oil (listed
    // as Edible Vegetable Oil (Palmolein))" was the real output. Quotes also
    // do the honest work here — they mark the words as the LABEL's, not ours.
    if (lab && shownSolo.length === 1) {
      return fact
        ? `this has ${lab} — ${fact}, listed as "${shownSolo[0]}".`
        : `this has ${lab}, listed as "${shownSolo[0]}".`;
    }
    return fact
      ? `this has ${shownSolo.join(' and ')} — ${fact}.`
      : `this has ${shownSolo.join(' and ')}.`;
  }

  const head = names.length > 1 ? label.many : `${article(label.one)} ${label.one}`;
  const shown = names.slice(0, ASIDE_NAMES);
  const rest = names.length - shown.length;
  // "and more", not "and N more" (2026-08-17) — one tail phrase across the
  // whole message now that every row sits in the same labelled block. The
  // reason line already says "and more" with no count; a count here and none
  // there read as two different features rather than one shared rule.
  const inside = rest > 0
    ? `${shown.join(', ')}, and more`
    : shown.join(' and ');
  const fact = factFor(key);
  // An em-dash, not brackets: real ingredient names carry their own brackets
  // ("Tartrazine (Yellow 5)" is how labels print it, and shortNotableName
  // keeps a short alias like that deliberately), so "(Red 40 and Tartrazine
  // (Yellow 5))" was the actual output. The fact clause reuses the same
  // dash rather than a second one, so a solo seed-oil line reads as one
  // sentence: "this has a seed oil — vegetable oil, pressed from seeds..."
  return fact
    ? `this has ${head} — ${inside}, ${fact}.`
    : `this has ${head} — ${inside}.`;
}

// The same clause, worded for the labelled `🧾 _Also in here_:` row
// (2026-08-17, the §Worth-knowing rework).
//
// footnoteAside's own return string is UNCHANGED on purpose — two callers
// (swapWorthyAside below, and rebuild-food.js's hasExplain) read it only as a
// truthy/falsy predicate, and one of them carries a documented near-miss bug
// about exactly this field. Changing what those callers test for would smuggle
// a behaviour change inside what should be a pure copy change, which is how
// that bug got in the first time. So the leading "this has " is stripped HERE,
// at the one place the string is now actually rendered to a user — "🧾 Also in
// here: this has color additives" says "has" twice; the label already carries
// that job.
export function footnoteRow(footnotes) {
  const clause = footnoteAside(footnotes);
  return clause ? clause.replace(/^this has /, '') : null;
}

// "X" / "X and Y" / "X, Y and Z" — shared by the Allergy row in both modes
// (2026-08-17; previously redeclared inline inside verdict mode's allergen
// block only, so cold start had no access to it).
function joinList(xs) {
  if (!xs.length) return '';
  if (xs.length === 1) return xs[0];
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

// At most 2 named, then "and more" — the one cap and one tail phrase used
// everywhere in the message now (2026-08-17: matches the ❌ reason line's own
// "and more", see ASIDE_NAMES and the footnote's own tail above). Shared here
// so the Allergy row's cap can't drift from the rest of the message's.
function namedPhrase(xs, cap = ASIDE_NAMES) {
  const shown = xs.slice(0, cap);
  const more = xs.length - shown.length;
  return more > 0 ? `${shown.join(', ')}, and more` : joinList(shown);
}

// The cold-start Allergy/Tradition rows (2026-08-17) — built from `notable`
// (verdict-eval.js's evaluateDisclosure), which turns out to BE the same data
// the Allergy row uses in verdict mode: NOTABLE_LABEL's 9 categories are the
// 8 allergen categories HEADS_UP_ALLERGEN_LABEL already knows, plus
// onion_garlic_potato (a tradition concern, not an allergen — pulled into its
// own row rather than mislabelled). So this reuses HEADS_UP_ALLERGEN_LABEL
// rather than importing verdict-eval.js's NOTABLE_LABEL, which keeps both
// modes saying identical words for the same category by construction, with
// no second label table to keep in sync.
//
// `notable` keeps only the FIRST ingredient hit per category (verdict-eval.js
// comment: "Deduped by category"), so for the tradition row we only ever have
// ONE of onion/garlic/potato to name, never all three. Naming the one we
// actually have is the honest choice — better than a fixed "onion and garlic"
// clause that may not be what actually matched (rule-add.js's own tradition
// clause has this exact gap; not fixed here, see open item in
// docs/PLAN_VERDICT_ROWS_2026-08-17.md §11.1).
// `suppressIdentity` (2026-08-19 fix) — live report: a disclosure-mode scan
// with a folded category ask riding it ("I've flagged peanut a couple of
// times...") showed NO Worth knowing block at all, even when the label also
// had an unrelated nutrition fact to report. The caller used to gate this
// WHOLE function on `!asking.size`, on the reasoning that the Tradition/
// Allergy rows can repeat a riding ask's own wording (buildTraditionAsk's
// body already says "has onion, garlic..."; a category ask names the same
// tags the Allergy row would) — true for those two, but Wellness and the
// footnote tier are never about identity/flagging, so a riding ask can never
// duplicate them. Verdict mode's own Worth-knowing block (renderVerdict,
// below) already has this exact split — Wellness/footnote fire
// unconditionally, only the Allergy row's question is ever gated — this
// brings disclosure mode in line with it instead of a blunter whole-block
// gate.
function disclosureWorthKnowingRows(v, { suppressIdentity = false } = {}) {
  const notable = Array.isArray(v.notable) ? v.notable : [];
  const traditionHit = notable.find((n) => n.category === 'onion_garlic_potato');

  // B21 (2026-09-17) — a "may contain" advisory must not be reported as
  // "contains".
  //
  // This row hardcoded one verb and never asked where the tag came from, so a
  // user with no declared allergy scanning Just Date syrup — whose entire
  // ingredient list is "ORGANIC DATES" and whose label reads "ALLERGEN
  // ADVISORY: MANUFACTURED IN A FACILITY THAT PROCESSES PEANUTS AND TREE
  // NUTS" — was told the product "contains tree nuts and peanut". False on
  // its face, and it pushes people off food they can eat. Seen on 5+ products
  // in one run.
  //
  // The VERDICT path (renderVerdict, ~900 lines below) already gets this
  // right: it splits `v.allergens` into advisory and direct, tests each name
  // against ADVISORY_NAME_RE, and gives each its own voice. This is that same
  // rule applied here — the same regex, already defined in this file for the
  // same purpose — rather than a second, parallel idea of what an advisory is.
  //
  // Split on the notable's own NAME (the label's words), while the row still
  // renders the CATEGORY label, which is what makes "peanut" read as "peanut"
  // rather than "manufactured in a facility that processes peanuts".
  const directLabels = [];
  const advisoryLabels = [];
  const seen = new Set();
  for (const n of notable) {
    if (n === traditionHit) continue;
    const label = HEADS_UP_ALLERGEN_LABEL[n.category] || n.category.replace(/_/g, ' ');
    if (seen.has(label)) continue;
    seen.add(label);
    (ADVISORY_NAME_RE.test(shortNotableName(n.name) || '') ? advisoryLabels : directLabels).push(label);
  }
  const catLabels = [...directLabels, ...advisoryLabels];

  const rows = [];
  if (!suppressIdentity && traditionHit) {
    rows.push(`🍽 _Tradition_: has ${shortNotableName(traditionHit.name)} — some traditions avoid this.`);
  }
  if (v.btw) rows.push(`💡 _Wellness_: ${v.btw}`);
  const footnote = footnoteRow(v.footnotes);
  if (footnote) rows.push(`🧾 _Also in here_: ${footnote}`);
  if (!suppressIdentity && catLabels.length) {
    // Each keeps its own verb. Mixed reads as two short sentences, the same
    // shape the verdict path uses when it has both kinds.
    const said = [
      directLabels.length ? `contains ${namedPhrase(directLabels)}` : null,
      advisoryLabels.length ? `may contain ${namedPhrase(advisoryLabels)}` : null,
    ].filter(Boolean).join('. ');
    rows.push(`🚩 _Allergy_: ${said}.`);
  }
  return rows;
}

// renderClaims (the short "📊 By the numbers" line) was DELETED 2026-08-14 —
// built 2026-08-10, never actually called from anywhere live (worker.js,
// commands.js, rebuild-food.js all confirmed clean by grep). Confusing to
// keep around: it was fully documented and tested, which made it look like
// shipped behavior, and it was mistaken for live output more than once.
// Nutrition claims now reach the user exclusively through nutrientSection,
// the deeper "why"/"Explain more" explanation below — see the why-snapshot
// fix in rebuild-food.js/commands.js that made THAT path actually
// reachable, which is the real fix this dead code was standing in for.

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
//     found live 2026-07-27) — now enforced by whySection's `parts` filter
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

// WhatsApp markdown characters stripped BEFORE the length cap (2026-08-17,
// the §Worth-knowing rework — the product name is now wrapped in `*…*`). An
// OFF title is an arbitrary string; one stray `*` or `_` inside it closes the
// bold/italic run early and every character after it renders as literal
// formatting for the rest of the line. Display only — history, the cache key
// and Explain more still get the untouched name.
function stripMarkdown(s) {
  return s.replace(/[*_~`]/g, '');
}

// B15 (2026-09-17) — a PANEL HEADING is not a product name.
//
// Live, more than once: "*Nutrition Facts*" was shown as the product name
// (IMG_6060, IMG_6074). The verdict under it was correct, but a heading
// printed where the product belongs makes a right answer look broken.
//
// Only headings are rejected — text that is definitionally not a name, on
// every label in the corpus. Database typos ("Mini Marsgmallows",
// "Berry Schambering Frosted") are deliberately NOT touched: correcting a
// name means guessing what it should have said, and guessing wrong renames
// the product the user is holding. Those stay as filed under B15's note.
const PANEL_HEADING_RE = /^(?:nutrition(?:al)? (?:facts?|information|info)|ingredients?|ingredient list|allergen(?:s| advisory| information)?|contains|serving size|distributed by|manufactured (?:by|for)|net (?:wt|weight)|best (?:before|by)|directions|storage)\b[\s:.,-]*$/i;

// One fallback, shared by every caller (2026-09-17). The three call sites each
// wrote their own bare 'This', which reads as a truncation rather than a
// deliberate choice — "*This*" alone looks like the name failed to print.
export const UNNAMED_PRODUCT = 'This product';

export function displayName(name) {
  const raw = stripMarkdown(String(name || '').trim()).trim();
  if (!raw) return null;
  if (PANEL_HEADING_RE.test(raw)) return null;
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
// `safe` reworded 2026-08-12: "Fits your rules", not "Fits your custom
// diet" — a user whose only rule is a flagged allergy (no diet set at all,
// `hasConfirmedDiet` false) still reaches a real ✅ here (verdict mode only
// needs SOME restriction, per profiles.js's hasConfirmation), and calling
// that a "diet" is the exact mislabeling §3.2.1's "a personal rule is never
// called a diet" already exists to prevent (see the disclosure-mode `Not
// vegetarian` line, which never says "diet" either). "Rules" is true
// whether someone has a diet, a flagged allergy, or both — the earlier
// "You're good" said nothing about WHY, which read as generic; this says
// something was actually checked, without asserting a diet that may not
// exist.
export const CALL = {
  not_safe: '❌ Better skip this',
  uncertain: '⚠️ Your call',
  safe: '✅ Fits your rules',
  unread: "📷 I couldn't read the label",
};

// The one source-disclosure string, reused verbatim everywhere a weak-sourced
// hit renders a real verdict (SPEC_WEAK_SOURCE_2026-08-23.md §2). One string,
// so the copy can't drift between the not_safe/uncertain/disclosure call
// sites that each attach it.
export const WEAK_SOURCE_DISCLOSURE =
  "📷 _Heads up_: I read this off the web, not the label. They don't always match.\n" +
  "Send a photo of the *ingredients list* or *barcode* and I'll confirm.";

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
//
// `shortNotableName` before `softenCaps` (2026-08-19 fix — live bug: a
// multi-cheese blend's watchlist hit carried its own label sub-ingredient
// list straight into this row, "Medium White Cheddar Cheese (Cultured Milk,
// Salt, Enzymes) (animal-derived)" — the exact shape shortNotableName exists
// to strip (utils.js's own doc comment uses this string as the textbook
// example), just never wired into this call site. Every other row that
// names an ingredient already runs it (verdict.js:312, :461, :1344); the Why
// row was the one gap.
function violationPhrase(d) {
  const name = softenCaps(shortNotableName(d.name));
  const gloss = glossFor(d.tag);
  if (gloss) return `${name} — ${gloss}`;
  return d.detail ? `${name} (${d.detail})` : name;
}

// A cross-contamination violation's `name` IS a sentence already (the
// label's/model's own words, "may contain sesame") — prefixing "Has"/"Might
// have" produces "Has may contain sesame." Same detection the Heads-up
// allergens block already uses for the identical reason.
const ADVISORY_NAME_RE = /^(may contain|made (on|in)|processed in|manufactured in)/i;
function isAdvisoryViolation(d) {
  return typeof d?.name === 'string' && ADVISORY_NAME_RE.test(d.name.trim());
}

// "and you said no egg" (§3.2, migration 023) — the clause naming the rule.
// NOT ruleLabel() verbatim: ruleLabel returns the PICKER's own words
// ("Peanut allergy", "Gluten-free"), and "no" doesn't compose with either —
// "and you said no peanut allergy" reads as its own opposite (like they said
// they DON'T have the allergy), and "and you said no gluten-free" is simply
// not a sentence. Three shapes, by what kind of rule id this is:
function firstHitClause(ruleId) {
  if (!ruleId) return '';
  let base;
  if (ruleId.startsWith(CATEGORY_RULE_PREFIX)) {
    const catId = ruleId.slice(CATEGORY_RULE_PREFIX.length);
    const label = CATEGORIES[catId]?.label || catId.replace(/_/g, ' ');
    // Declared allergy — "Peanut allergy" → "you flagged a peanut allergy"
    // ("Egg allergy" → "an egg allergy" — same article() the footnote aside
    // uses, reused here for the same reason).
    if (/\b(allergy|sensitivity)$/i.test(label)) {
      const lower = label.toLowerCase();
      base = `you flagged ${article(lower)} ${lower}`;
    } else if (/-free$/i.test(label)) {
      // A "-free" diet category — "Gluten-free" → "you said no gluten".
      base = `you said no ${label.replace(/-free$/i, '').toLowerCase()}`;
    } else {
      base = `you said no ${label.toLowerCase()}`;
    }
  } else {
    // A bare personal tag rule — "egg" → "you said no egg".
    base = `you said no ${ruleLabel(ruleId).toLowerCase()}`;
  }
  // The clause names the rule ONCE — the "from now on" tail makes it read as
  // a one-time teaching note, so its absence on the next scan reads as
  // "already explained", never "the rule stopped working".
  return ` — and ${base}, so I'll flag it from now on`;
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
  // Bare fallback only — a live scan should always have a whyScanId and go
  // through explainButton() below instead. Kept as the id-less shape for
  // any caller that genuinely has no scan id to attach (a snapshot write
  // that failed, or old tests), so "why" typed as plain text still resolves
  // against it (commands.js's phone-scoped fallback read).
  explain: { id: 'why', title: 'Explain more' },
};

// Scan-scoped "Explain more" (2026-08-17) — see why-snapshot.js's header for
// the full story: a shared `why` id answered "explain my LAST scan", which
// broke on a fast tap racing Cloudflare KV's 60-second edge-cache floor
// (found live: a tap 8 seconds after a fresh scan showed a DIFFERENT
// product's verdict). Embedding the snapshot's own scan_id in the button id
// means a tap can only ever read the exact row it names — no shared slot to
// go stale on. Falls back to the bare `why` id when no scanId is available
// (the write failed) — resolves via commands.js's phone-scoped fallback
// rather than a button that points at nothing.
export function explainButton(scanId) {
  return scanId ? { id: `why:${scanId}`, title: 'Explain more' } : BUTTON.explain;
}

// Priority: avoid → swap → explain, capped at 3, dropping from the middle.
// `Explain more` therefore always survives — it is the only button present on
// every state, which makes it the one permanent affordance in the product.
//
// Its id is `why` (bare) or `why:<scanId>` (scoped) — either way it starts
// with the command that already exists, so a tap and a typed "why" resolve
// down one path (the id-IS-the-name convention in CLAUDE.md), just with the
// scoped form ALSO carrying which scan to answer about.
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
  if (swapButtonApplies(v)) out.push(BUTTON.swap);
  out.push(explainButton(v?.whyScanId));
  if (out.length > 3) out.splice(1, out.length - 3);
  return out;
}

// The ⚠️ reason, in the ambiguity's own words where we have them.
//
// §4: "`⚠️ Your call` is asking someone to make a decision, and they cannot
// make it if they don't understand what the question is." The evaluator's own
// reason — "Glycerin — source isn't specified for Vegetarian" — states the
// mechanism, not the worry. The gloss states the worry, which is the whole
// point of writing them.
function uncertainReason(u) {
  if (!u) return null;
  const gloss = glossFor(u.tag);
  // shortNotableName + softenCaps here too (2026-08-20 fix) — same bug as
  // whySection's violations loop, just in the ❓ sibling path that fix
  // didn't touch: a raw, ALL-CAPS, comma-bearing compound name ("Has WHITE
  // COATING (SUGAR, PALM KERNEL OIL, NATURAL FLAVOR, SUNFLOWER LECITHIN (AN
  // EMULSIFIER), SALT)") went straight into "WHY I'M NOT SURE" uncut.
  if (gloss && u.name) return `Has ${softenCaps(shortNotableName(u.name))} — ${gloss}.`;
  const r = u.reason;
  return r ? `${r.charAt(0).toUpperCase()}${r.slice(1)}.` : null;
}

// The ONE aside (§6). Nutrition first, then the footnote — see the ranking
// note above FOOTNOTE_ASIDE_ORDER for why that way round.
//
// `v.btw` stays nutrition-ONLY and is not overloaded with the footnote text:
// renderWhyExplanation keys its nutrient section off it and falls back to
// sniffing the sentence for "sugar"/"salt", so a footnote sentence in that
// field would silently render "🧾 ... (color additive)" under a *The fat*
// header.
export function asideLine(v) {
  return v?.btw || footnoteAside(v?.footnotes);
}

// Real bug caught while building step 11, before it shipped: `v.btw` used to
// ALWAYS mean "a nutrition concern" — btwNutritionLine had no ✅-only,
// reassuring output, so `!!asideLine(v)` was a safe proxy for "there's a
// real reason to swap". Once a ✅ can carry a GREEN Btw line ("no additives
// or preservatives in this one"), that proxy inverts: a genuinely clean
// product would show the swap button (truthy aside), and a product whose
// Btw line got suppressed for having no 🟢 to give would not — backwards
// either way. `v.btwPositive` (set by pickBtwFact's caller) is what makes
// the distinction: a positive Btw line never counts as a swap reason on its
// own, but a footnote-sourced aside (palm oil, Red 40) still does — footnoteAside
// is never a positive claim, so it needs no such guard.
function swapWorthyAside(v) {
  if (v?.btw && v?.btwPositive) return footnoteAside(v?.footnotes);
  return asideLine(v);
}

// Same gate verdictButtons uses for its own swap button, exported so a
// caller composing buttons OUTSIDE the normal verdict flow (rebuild-food.js's
// variance ask, 2026-08-14) can ask the identical question rather than
// re-deriving it and risking drift. `swapWorthyAside`, not `asideLine`
// directly — see that function's own comment for the ✅/GREEN Btw bug this
// guards against.
//
// `swapNutrient` added to the gate 2026-08-19 (INGREDIENT_ENGINE_SPEC.md
// step 11's deliberately-unresolved edge case, now resolved): a ✅ whose Btw
// slot was won by a GREEN fact can still hide a real RED/MAYBE nutrient
// concern (salt/sugar/satfat) elsewhere in the panel — pickSwapNutrient
// finds it and the swap suggestion is built for it, but nothing showed the
// button. A real, findable concern is never invisible: if swapNutrient
// exists, the button appears for it.
export function swapButtonApplies(v) {
  return !!v?.swap && (
    v.verdict === 'not_safe' || v.verdict === 'uncertain'
    || !!swapWorthyAside(v) || !!v.swapNutrient
  );
}

// ============================================
// pickBtwFact / pickSwapNutrient — INGREDIENT_ENGINE_SPEC.md build step 11.
//
// Replaces btwNutritionLine (nutrition-claims.js) and visibleNutrient (same
// file, both deleted). The Btw line is now the top-ranked eligible fact out
// of panel-facts.js's OWN clinical ranking, instead of a second, separate
// priority order — one source of truth for the one-line teaser and the
// full explain-more detail two taps below it.
// ============================================

// The verdict's own SYMBOL, independent of mode — disclosure mode's
// equivalent of ❌/❓/✅ lives on vegCall, not v.verdict directly.
function verdictSymbol(v) {
  return v?.mode === 'disclosure' ? v?.vegCall?.verdict : v?.verdict;
}

// §"The Btw line never contradicts the symbol above it": ❌/❓ → 🔴/🟡 only,
// ✅ → 🟢 only. Returns null (no Btw line at all is possible) rather than a
// default, matching "and no line at all if there is no 🟢 to give".
const ALLOWED_SEVERITY = {
  not_safe: [SEVERITY.RED, SEVERITY.MAYBE],
  uncertain: [SEVERITY.RED, SEVERITY.MAYBE],
  safe: [SEVERITY.GREEN],
};

// The verdict's own violating ingredient(s) and the "Heads up" allergen
// line — §"First, drop anything the message has already said." Keyed by
// tag, the same identity `fact.evidence.tag` carries, so a fact naming the
// SAME ingredient the verdict/allergen line already named never repeats it.
function alreadyStatedTags(evald) {
  const tags = new Set();
  const violations = evald?.violations?.length ? evald.violations : (evald?.deciding ? [evald.deciding] : []);
  for (const v of violations) if (v?.tag) tags.add(v.tag);
  for (const a of (evald?.allergens || [])) if (a?.tag) tags.add(a.tag);
  if (evald?.vegCall?.deciding?.tag) tags.add(evald.vegCall.deciding.tag);
  return tags;
}

/**
 * panel — computePanelFacts' output. evald — evaluateVerdict's output.
 * Returns null, or { text, positive, facts } — text is the full rendered
 * clause (no "Btw," prefix, caller adds it, matching btwNutritionLine's own
 * contract); positive is true when every picked fact is GREEN (a ✅'s
 * reassuring line — see swapWorthyAside above for why callers need this);
 * facts is the winning fact(s), for pickSwapNutrient below.
 *
 * §"One or two facts, then 'And more.'" — panel.facts is already rank-
 * sorted, so the first N eligible survivors ARE the top-ranked ones; no
 * re-sorting here.
 */
export function pickBtwFact(panel, evald) {
  const allowed = ALLOWED_SEVERITY[verdictSymbol(evald)];
  if (!allowed) return null;
  const already = alreadyStatedTags(evald);
  const candidates = (panel?.facts || []).filter((f) =>
    f.btwText && allowed.includes(f.severity) && !(f.evidence?.tag && already.has(f.evidence.tag))
  );
  if (!candidates.length) return null;

  const picked = candidates.slice(0, 2);
  const hasMore = candidates.length > 2;
  // Two clauses joined with "and" — reads acceptably for same-severity
  // pairs ("over half of this is sugar, and a third of this is fat.") since
  // every btwText is already written as a lowercase, self-contained clause
  // for exactly this "Btw, X" concatenation. NOT hand-tuned per combination
  // — the spec's own worked example covers one pairing, not the general
  // case, and build step 13 (re-measure the firing rate) is the natural
  // point to revisit actual joined-sentence quality against real products.
  const text = picked.length === 1
    ? picked[0].btwText
    : `${picked[0].btwText.replace(/\.\s*$/, '')}, and ${picked[1].btwText.charAt(0).toLowerCase()}${picked[1].btwText.slice(1)}`;
  return {
    text: hasMore ? `${text.replace(/\.\s*$/, '.')} And more.` : text,
    positive: picked[0].severity === SEVERITY.GREEN,
    facts: picked,
  };
}

// Replaces visibleNutrient's text-sniffing (/sugar/i, /salt/i, else satfat)
// with a structured lookup — panel facts carry `attribute` directly, so
// this becomes a map instead of a regex guess. Deliberately reads ALL of
// panel.facts, not just Btw-eligible ones: the swap engine needs to keep
// working on the ORDINARY bar (a high-sugar-low-fibre product that never
// clears the higher Btw bar still deserves a swap suggestion), and
// panel.facts is already rank-sorted, so the first nutrient-bearing
// RED/MAYBE fact is the same one the verdict treats as most important.
//
// trans_fat is deliberately NOT mapped — swap-discovery.js has no
// candidate-scoring mode for it (no product database field to compare
// against), unlike the three plain nutrients. The old default-to-satfat
// fallback (visibleNutrient's own `return 'satfat'` when nothing else
// matched) is NOT carried over either: that default only ever fired
// because the old mechanism could only ever produce sugar/salt/satfat text
// in the first place, so "not sugar, not salt" safely meant satfat by
// elimination. This function's input can now be a trans-fat or ingredient-
// named fact that isn't satfat at all, so guessing satfat by elimination
// would be wrong, not just imprecise.
const ATTRIBUTE_TO_SWAP_NUTRIENT = { added_sugar: 'sugars', sodium: 'sodium', satfat: 'satfat' };
export function pickSwapNutrient(panel) {
  const hit = (panel?.facts || []).find((f) =>
    (f.severity === SEVERITY.RED || f.severity === SEVERITY.MAYBE) && ATTRIBUTE_TO_SWAP_NUTRIENT[f.attribute]
  );
  return hit ? ATTRIBUTE_TO_SWAP_NUTRIENT[hit.attribute] : null;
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

    // Bolded (2026-08-17, the §Worth-knowing rework) — matches verdict mode's
    // name line, which is bolded for the same reason. displayName already
    // strips *_~` so a stray character in an OFF title can't break the run.
    body.push(`*${displayName(v.productName) || UNNAMED_PRODUCT}*`);

    // The veg call is the one thing we CAN say without a profile, so it leads
    // — as a plain statement about the food, not a verdict about the user.
    //
    // weakSource (2026-08-23, SPEC_WEAK_SOURCE_2026-08-23.md): the OLD
    // "clean read off a weak source" branch that used to live here is GONE —
    // that case no longer reaches this function at all. evaluateVerdict
    // returns `{ mode: 'weak_source_unresolved' }` for it, and the caller
    // (rebuild-food.js) sends the ask (§2.3) directly, never renderVerdict.
    // What CAN still reach here with `v.vegCall.weakSource` true is a real
    // HIT found in web copy — not_safe or uncertain below — which renders
    // exactly as it would off a label, plus the disclosure block appended
    // after it.
    if (v.vegCall) {
      if (v.vegCall.verdict === 'not_safe' && v.vegCall.deciding) {
        // Two sentences, not one clause. violationPhrase may already carry an
        // em-dash for its gloss, and "Not vegetarian — has gelatin — made from
        // animal bones and skin" reads as a list of asides.
        body.push('', `Not vegetarian. Has ${violationPhrase(v.vegCall.deciding)}.`);
      } else if (v.vegCall.verdict === 'uncertain' && v.vegCall.deciding) {
        body.push('', `Might not be vegetarian. ${softenCaps(v.vegCall.deciding.name)} could come from plants or animals, and the label doesn't say.`);
      } else {
        body.push('', 'Vegetarian.');
      }
      if (v.vegCall.weakSource) {
        body.push('', WEAK_SOURCE_DISCLOSURE);
        // Nothing else on a weak-sourced disclosure message — §2.5.
        return finishVerdict(v, body);
      }
    }

    // The rest of what we found, unless the ask below is about to list the
    // same things — the same finding twice, in two registers, was a live bug
    // (2026-07-28) and the rule that fixed it still applies.
    //
    // §Worth-knowing rework (2026-08-17): this used to be one unlabelled
    // "Also has wheat flour, sugar, milk solids." line built from the raw
    // ingredient NAME, plus a separate `Btw,` aside below it. Both are now
    // rows in the same labelled block as verdict mode's, and — same fix
    // verdict mode got on 2026-08-12 after a live "i dont know what chocolate
    // chips means" report — named by CATEGORY, not by the ingredient that
    // happened to carry it. disclosureWorthKnowingRows also pulls the
    // footnote tier (Red 40, palm oil, ...) into its own row rather than
    // fighting the nutrition line for one slot — see verdict mode's own
    // comment on the same change, below.
    const asking = v.askingAboutTags instanceof Set
      ? v.askingAboutTags
      : new Set(v.askingAboutTags || []);
    // Only the Tradition/Allergy rows are ever suppressed now — see
    // disclosureWorthKnowingRows' own comment for why Wellness/footnote no
    // longer are.
    const rows = disclosureWorthKnowingRows(v, { suppressIdentity: !!asking.size || !!v.askEnumerates });
    if (rows.length) body.push('', '*Worth knowing*', ...rows);

    // Promoted allergy line sits WITH the body — this is the "we might be
    // wrong and it matters" case.
    if (allergyProminent) body.push('', ALLERGY_SELFCHECK);
    return finishVerdict(v, body);
  }

  // -- Verdict mode (confirmed diet) ------------------------------------------
  //
  // ── The anatomy (§Worth-knowing rework, 2026-08-17; supersedes §3.1–3.3's
  // 2026-08-12 minimal shape, itself kept below as history) ─────────────────
  //
  //   *Britannia Good Day*        line 1: the name, bold
  //   *❌ Better skip this*        line 2: the call, bold
  //   ▶︎ _Why_: Has egg.           the reason — ❌ / ⚠️ only, never on ✅
  //                               blank
  //   *Worth knowing*             header — printed only if a row below fired
  //   💡 _Wellness_: ...
  //   🧾 _Also in here_: ...
  //   🚩 _Allergy_: ...            LAST — its question sits right above the
  //                               buttons that answer it, not two rows above
  //
  // This is a layout and labelling change, not a copy rewrite: the WORDING
  // inside every row is byte-for-byte what the 2026-08-12 shape said, modulo
  // three explicit, separately-decided exceptions —
  //   - the footnote tier (Red 40, palm oil, ...) gets its OWN row instead of
  //     fighting the nutrition line for the one `Btw,` slot, and now fires on
  //     every state instead of ✅ only (see §5 of the rework plan);
  //   - "also has" is gone — it existed purely to point back at unlabelled
  //     prose above it ("has X" if nothing was named yet, "also has X" if
  //     something was); a labelled row needs no antecedent, so every case now
  //     just says "has";
  //   - the Allergy row's cap dropped from 3 names to 2, and its tail from
  //     ", and N more" to ", and more" — one cap, one tail phrase, matching
  //     the Why row, used everywhere in the message.
  //
  // What stayed removed from the shape before THIS one, and why each was
  // carrying its weight badly (history, 2026-08-12):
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
  const nameLine = displayName(v.productName) || UNNAMED_PRODUCT;

  if (v.verdict === 'not_safe') {
    const violations = (v.violations && v.violations.length) ? v.violations : (v.deciding ? [v.deciding] : []);
    body.push(`*${nameLine}*`, `*${CALL.not_safe}*`);
    const verb = containsVerb(violations) === 'Contains' ? 'Has' : 'Might have';
    if (violations.length === 1) {
      // "and you said no egg" (§3.2, migration 023) — the FIRST verdict a
      // rule actually catches something on, and only that one, names the
      // rule. `firstHitRuleId` is the caller's (rebuild-food.js) call: it
      // compares rule_first_hit_baseline against this scan's updated
      // flag_hits and passes through at most one qualifying id, already
      // consumed (deleted from the stored map) so it can never fire twice.
      // Scoped to the single-violation case on purpose — the two-line tail
      // below already exists to keep a multi-violation ❌ from turning into a
      // list, and grafting a second clause onto ONE of several named things
      // would make it look like this one mattered more than the others.
      const named = (v.firstHitRuleId && violations[0].ruleId === v.firstHitRuleId)
        ? firstHitClause(v.firstHitRuleId)
        : '';
      const phrase = violationPhrase(violations[0]);
      const sentence = isAdvisoryViolation(violations[0])
        ? phrase.charAt(0).toUpperCase() + phrase.slice(1)
        : `${verb} ${phrase}`;
      body.push('', `▶︎ _Why_: ${sentence}${named}.`);
    } else if (violations.length > 1) {
      // Two named inline, then an honest tail. §3.4: with no gloss the tail
      // attaches to the sentence; with one it gets its own, because a gloss
      // has already closed the sentence.
      // B17/B38 (2026-09-17) — the user's OWN declared rules get the two
      // slots first.
      //
      // Live: someone allergic to peanut, sesame AND milk scanned the Vosges
      // bar and read "May contain egg (animal-derived). May contain peanuts.
      // And more." — the first slot went to the vegetarian DEFAULT (egg), and
      // two of the three allergies they typed in themselves appeared nowhere
      // in the message. The Worth-knowing row cannot rescue them either: it
      // deliberately lists only allergens the user has NOT declared (see its
      // comment below), so a declared allergy that loses its slot here is
      // invisible.
      //
      // `profileParts` already classifies every restriction as 'avoid' (a rule
      // the user declared) or 'identity'/'default' (their diet or tradition),
      // so no new judgement is invented here — the ordering just reads a
      // distinction profiles.js has always drawn. Sort is stable, so within
      // each group the evaluator's own order is preserved and a scan with only
      // declared rules, or only diet rules, is completely unchanged.
      //
      // The CAP stays at two, deliberately: B17's own note records that the
      // two-line tail exists to stop a multi-violation ❌ turning into a list,
      // and "Explain more" already names every violation.
      const declaredLabels = new Set(
        (v.profileParts || []).filter((p) => p?.kind === 'avoid').map((p) => p.label)
      );
      const ownRuleFirst = declaredLabels.size
        ? [...violations].sort((a, b) =>
            (declaredLabels.has(a?.violates) ? 0 : 1) - (declaredLabels.has(b?.violates) ? 0 : 1))
        : violations;
      const shownViolations = ownRuleFirst.slice(0, 2);
      const shown = shownViolations.map(violationPhrase);
      const more = ownRuleFirst.length > 2;
      const lastHasGloss = /—/.test(shown[shown.length - 1]);
      let reason;
      if (shownViolations.some(isAdvisoryViolation)) {
        // At least one of the two named violations is a cross-contamination
        // sentence already ("may contain soy") — same problem as the
        // single-violation case above, just with a second violation
        // alongside it. Sharing one verb across a real ingredient and an
        // already-a-sentence advisory doesn't read right either way it's
        // ordered, so each keeps its own voice and they join as two short
        // sentences instead of one clause.
        const sentences = shown.map((phrase, i) => isAdvisoryViolation(shownViolations[i])
          ? phrase.charAt(0).toUpperCase() + phrase.slice(1)
          : `${verb} ${phrase}`);
        reason = `${sentences.join('. ')}.${more ? ' And more.' : ''}`;
      } else if (more && lastHasGloss) reason = `${verb} ${shown.join(', ')}. And more.`;
      else if (more) reason = `${verb} ${shown.join(' and ')}, and more.`;
      else reason = `${verb} ${shown.join(' and ')}.`;
      body.push('', `▶︎ _Why_: ${reason}`);
    }
    // A ❌ with an empty `violations` AND no `deciding` names nothing, and
    // gets no Why row at all — it must not claim it did (cannot actually
    // happen: `violations` is only ever built inside verdict-eval.js's own
    // `if (hardHits.length)`, and nothing outside that file constructs a
    // not_safe — but the empty-array guard above is left in place rather
    // than assumed away).
  } else if (v.verdict === 'uncertain') {
    body.push(`*${nameLine}*`, `*${CALL.uncertain}*`);
    // §4's glosses put the reason IN the message, which is what retired the
    // separate "Why?" button — so this row has to carry its weight.
    const reason = uncertainReason(v.uncertain);
    if (reason) body.push('', `▶︎ _Why_: ${reason}`);
  } else {
    // ✅ names no diet, and gets no Why row — "✅ Vegetarian" for a user who
    // told us they are vegetarian spends the most valuable line on the least
    // surprising fact (§2), and it is not an answer to "should I buy this"
    // (§1). The blank line before `*Worth knowing*` below still prints
    // unconditionally, so a ✅ keeps the same breathing room a Why row would
    // have used.
    body.push(`*${nameLine}*`, `*${CALL.safe}*`);
  }

  // weakSource (2026-08-23, SPEC_WEAK_SOURCE_2026-08-23.md §2.1/§2.2): a real
  // hit found in web copy rather than a label. `v.verdict` is always
  // not_safe or uncertain here — evaluateVerdict never sets weakSource on a
  // 'safe' result (a clean weak-sourced read returns the
  // `weak_source_unresolved` sentinel instead, handled entirely by the
  // caller before renderVerdict is ever invoked). Nothing else may print
  // alongside it — §2.5 — so this returns immediately, before Worth knowing.
  if (v.weakSource) {
    body.push('', WEAK_SOURCE_DISCLOSURE);
    return finishVerdict(v, body);
  }

  // renderCheckedAs is deliberately NOT called here any more — §3.2.1 moved
  // profile visibility off the verdict. It still serves "why" and the
  // prepared-food path, which have no other surface for it.

  // ── Worth knowing: Wellness, Also in here, Allergy ────────────────────────
  //
  // Three independent rows, collected here and printed together under one
  // header — the header shows iff at least one of them fired.
  const rows = [];

  // Wellness — nutrition ONLY now. Previously this slot ALSO carried the
  // footnote tier when there was no nutrition line to show (asideLine's
  // "Btw, X" fallback, kept ✅-only) — the footnote now has its own row below,
  // so there is no fallback left to express here.
  //
  // Fires on every state (❌/❓/✅ alike). Extended from ✅-only across two
  // separate product calls before this rework: 2026-08-14 added ❌ ("Btw,
  // 100g of this is more than a day's salt" is category-teaching information
  // worth carrying to the next scan even on a skip — live example: MAGGI
  // Masala scanned ❌ for a Jain user and the salt line, which the data
  // supports, sat quietly suppressed), then 2026-08-16 added ❓ on the same
  // reasoning (INGREDIENT_ENGINE_SPEC.md: "no principled reason a ❓ should be
  // told less about the packet than a ❌ is").
  if (v.btw) rows.push(`💡 _Wellness_: ${v.btw}`);

  // Also in here — the footnote tier (Red 40, palm oil, preservatives, ...),
  // now its OWN row rather than sharing Wellness's slot (§5 of the rework
  // plan). Was ✅-only, "trivia... reads as noise after the user has already
  // been told to put it down." Reversed 2026-08-17: a labelled row inside a
  // block already marked secondary carries much less of that risk than the
  // bare fifth line it used to be, and this is the same "category-teaching
  // information is worth carrying regardless of the call" reasoning already
  // applied twice to Wellness, just applied a third time. Expect this to be
  // the most-shown row of the three — colours and preservatives are on most
  // of the aisle — which is exactly why the dictionary was already pruned
  // (citric acid, vitamin C, the common gums left out on purpose,
  // watchlist.js) and why the tier still forbids any judgement: this can be
  // good news (chia, olive oil, live cultures) as easily as a caution.
  const footnote = footnoteRow(v.footnotes);
  if (footnote) rows.push(`🧾 _Also in here_: ${footnote}`);

  // Allergy — the fact appears on EVERY state; only the QUESTION is withheld,
  // and only on ❌ (asking while someone is putting the packet back is bad
  // timing, and they'll give a better answer on a scan where they might
  // actually eat it — we don't know they won't; we know we told them not to).
  //
  // Only lists allergens the user HASN'T already told us about —
  // evaluateWithProfile already excludes anything covered by a confirmed
  // restriction, so whatever's left here is genuinely new information, not a
  // repeat of the Why row's violation.
  // `askEnumerates` — the riding ask shows its OWN full list of everything it
  // can flag (the add loop's picker). Then this row must stand down, or the
  // message contradicts itself: live 2026-07-28, the verdict listed ONE thing
  // and the picker beneath it offered TWO, because this block is allergy-tier
  // only while flaggableFromScan returns everything flaggable.
  //
  // Named by ALLERGEN, not by the ingredient that happened to carry it
  // (2026-08-12, live user report — "why would i care about those things...
  // i dont know what chocolate chips means and why its bad for me"). The fix
  // is the same reframing `askCategoryFor` already applies for the ASK this
  // row offers: group by the CONCERN, not the carrier.
  // "May contain" lines for an allergy the user chose to be WARNED about
  // rather than blocked (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md). Their own
  // row, FIRST in this block and outside the Allergy row's cap: folded into
  // that row, the ⚠️ would make undeclared allergens look like warnings too,
  // and "and more" could hide the one allergen the user asked us to call out.
  // Rendered even when a riding ask enumerates its own list — this is a
  // standing safety line about a declared allergy, not a question.
  // Read from the evaluator's marks (warnOnly/guessed) alone, so "Explain
  // more", which re-runs the evaluator from the saved restrictions, says the
  // same thing.
  const warnRow = warnOnlyRow(v.allergens);
  if (warnRow) rows.unshift(warnRow);

  const listed = (v.allergens || []).filter((a) => !a?.warnOnly);
  if (listed.length && !v.askEnumerates) {
    // A cross-contamination advisory IS a sentence already — its name is the
    // label's own words ("may contain peanuts"), so prefixing "has" produces
    // "has may contain peanuts". Those keep their own phrasing; real
    // ingredients get the verb.
    const advisory = [];
    const direct = [];
    const seenCategory = new Set();
    for (const a of listed) {
      // The ONE predicate for "does this row name this allergen" — shared with
      // next-ask.js, which must fold an ask's question into this row only when
      // the row will really print (allergen-relevance.js allergyRowNames).
      if (!allergyRowNames(a, v.settledAllergenCats)) continue;
      const n = shortNotableName(a.name).toLowerCase();
      if (/^(may contain|made (on|in)|processed in|manufactured in)/.test(n)) {
        advisory.push(n);
        continue;
      }
      // The category IS the label whenever one exists — "soy", not "soy
      // lecithin" or "chocolate chips". This also dedupes for free: milk
      // solids, whey and ghee are three tags and one concern, so they now
      // collapse to one "dairy" the same way the ask itself already does
      // (allergen-relevance.js's whole point). Falls back to the shortened
      // ingredient name only for the rare allergy-tier tag with no askable
      // category (e.g. a declared sulfite sensitivity) — naming SOMETHING
      // beats silence on a safety row, even if it can't be grouped.
      const cat = askCategoryFor(a.tag);
      // Already answered -> not news. `settledAllergenCats` is the set of
      // categories this user has actually given an answer on
      // (allergen-relevance.js's settledCategories — a form box they saw and
      // left empty, or an ask they said no to), and this row is a QUESTION by
      // design, not a standing warning. Asking it again forever is the thing
      // that module's header says it must not become.
      //
      // Applied HERE, and only to `direct`, for three separate reasons:
      //
      //   1. The ADVISORY branch above has already `continue`d. A "may
      //      contain sesame" is a different risk from sesame in the recipe —
      //      the watchlist marks those tags `alwaysWarn` and the evaluator
      //      never filters them by anyone's profile — so they survive this
      //      regardless of what was ticked. That is the safety floor under
      //      this change.
      //   2. In the RENDERER, not the evaluator: `evald.allergens` stays
      //      complete, so "explain more" still lists everything, and nothing
      //      that reasons about allergens (next-ask's fold, pickBtwFact's
      //      dedupe) starts seeing a shorter list than the label actually has.
      //      Only the sentence gets shorter.
      //   3. Absent/empty set = today's behaviour exactly, which is what
      //      keeps every existing caller and test unaffected. The scan path
      //      opts in by passing it.
      // (the settled-category skip now lives in allergyRowNames, above)
      const label = cat ? HEADS_UP_ALLERGEN_LABEL[cat] || cat.replace(/_/g, ' ') : n;
      if (!seenCategory.has(label)) { seenCategory.add(label); direct.push(label); }
    }
    // 2 shown + "and more" (2026-08-17) — was capped at 3 with a count
    // ("and N more"), a different rule from every other row in the message.
    // namedPhrase applies the one shared cap+tail.
    const directPhrase = namedPhrase(direct);
    // The question is asked ONLY when a tap can answer it (2026-08-20
    // decision): either the riding ask's own buttons cover these tags
    // (combineAskWithHeadsUp — its buttons are the answer), or the "Yes,
    // avoid it" flag button is armed (flagPendingArmed — never set today;
    // verdictButtons keeps the coupling explicit). Asking "want me to
    // remember that?" with no tappable answer would leave a question the user
    // can only answer by typing. The FACT renders either way — safety info is
    // never withheld — only the question waits for an affordance. The
    // decision lives in next-ask.js (combineAskWithHeadsUp) so the pending's
    // `folded` flag can never disagree with what this row renders.
    const ridingSameTags = !!v.combineAskWithHeadsUp;
    const askable = v.verdict !== 'not_safe' && (ridingSameTags || !!v.flagPendingArmed);
    const phrases = [];
    if (direct.length) phrases.push(`has ${directPhrase}`);
    if (advisory.length) phrases.push(joinList(advisory));
    const said = phrases.join(', and ');
    const question = ridingSameTags ? 'Want me to flag these for future?' : 'Want me to remember that?';
    if (said) {
      rows.push(askable
        ? `🚩 _Allergy_: ${said}. ${question}`
        : `🚩 _Allergy_: ${said}.`);
    }
  }

  if (rows.length) body.push('', '*Worth knowing*', ...rows);

  // The swap is not a line, it is a BUTTON (§3.7, 2026-08-12 — still true). A
  // line reading "Want a swap suggestion? Reply *swap*" was the same offer
  // twice once a button existed — the button is the better half, since one
  // tap beats typing.
  return finishVerdict(v, body);
}

// The ⚠️ row for warn-only "may contain" lines (see renderVerdict). Confirmed
// lines are quoted in the label's own words ("may contain peanuts"); a
// GUESSED one (the model read it, not the dictionary) never states it as
// fact. Returns null when there is nothing warn-only.
export function warnOnlyRow(allergens) {
  const marked = (allergens || []).filter((a) => a?.warnOnly);
  if (!marked.length) return null;
  const seen = (arr, x) => (arr.includes(x) ? arr : [...arr, x]);
  let confirmed = [];
  let guessed = [];
  for (const a of marked) {
    if (a.guessed) {
      const cat = askCategoryFor(a.tag);
      guessed = seen(guessed, cat ? advisoryLabelWords([`category:${cat}`]) : String(a.tag || '').replace(/_/g, ' '));
      continue;
    }
    const n = shortNotableName(a.name).toLowerCase();
    confirmed = seen(confirmed, ADVISORY_NAME_RE.test(n) ? n : `may contain ${n}`);
  }
  const parts = [];
  if (confirmed.length) {
    parts.push(`⚠️ _Heads up_: ${joinList(confirmed)} — you asked me to just warn you about these.`);
  }
  if (guessed.length) {
    parts.push(`⚠️ _Heads up_: the label might say it may contain ${joinList(guessed)}. Check it to be sure.`);
  }
  return parts.join('\n');
}

// Shared tail: the calm allergy footer variant and the rotating hint. Both
// mode branches above build their own body, then converge on this identical
// footer logic.
//
// The typed "💡 Customize further by typing \"change my diet\"" CTA that used
// to live here is GONE (2026-08-12, live user report). Removed rather than
// reworded: `next-ask.js`'s "Set my diet" BUTTON (2026-07-28) already covers
// the same job — a tappable affordance is strictly better than a typed hint
// nobody could be sure would parse — so this was a second, weaker path to the
// same outcome, permanently occupying the footer of every no-diet scan. Its
// `noDietSet`/`suppressDietCta` plumbing went with it; nothing else read them.
function finishVerdict(v, body) {
  const footer = [];
  if (v.hint) footer.push(v.hint);

  return [
    body.join('\n'),
    footer.join('\n'),
  ].filter(Boolean).join('\n\n').replace(/\s+$/, '');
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

// The recap: product name only, bold (SPEC_EXPLAIN_MORE_ELI5.md §2/§3,
// 2026-08-21). The verdict call used to ride this same line
// ("Product — better skip this"); it moved to its own `Why this is {emoji}:`
// line below, so this is just the one repeated fact worth paying for — what
// the verdict was ABOUT — not restating the verdict itself a second time.
function recapLine(productName) {
  const name = displayName(productName) || UNNAMED_PRODUCT;
  return `*${name}*`;
}

// lowercase the first character only — used to fold a full sentence
// ("Has Milk.") into a colon-led line ("Why this is ❌: has Milk.") without
// re-casing anything AFTER the first letter (a second sentence starting
// with a capital, mid-string, is still correct English and must survive).
function lowerFirst(s) {
  return s ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}

// §5 — `Why this is {emoji}:` replaces the old standalone ALL-CAPS header
// (`WHY THIS IS ❌` / `WHY I'M NOT SURE` / `WHAT I CHECKED`) with one prefix
// that folds directly into the same line as whySection's sentence, instead
// of a header line above it. Disclosure keeps its own wording — there is no
// verdict emoji for "no profile set", so `Why this is ✅:` would be a claim
// this mode never makes.
function whyLinePrefix(evald) {
  if (evald?.mode === 'disclosure') return 'What I can tell you:';
  // Pulls the emoji out of CALL (the verdict message's own header text,
  // e.g. "⚠️ Your call"), not SYMBOL — those two maps disagree for
  // 'uncertain' (SYMBOL is ❓, CALL is ⚠️), which made this line show a
  // different emoji than the verdict message above it for the exact same
  // scan (live bug, 2026-08-21, found immediately after fixing the
  // weakSource verdict-disagreement bug this line sits next to). CALL is
  // the one already displayed to the user, so it's the only correct source
  // here — a single first "word" split, not a separate map that can drift.
  const call = CALL[evald?.verdict];
  const emoji = call?.split(' ')[0];
  return emoji ? `Why this is ${emoji}:` : null;
}

// §4 — the one-sentence takeaway that leads Explain more: "A {what it is},
// {headline fact}. {frequency}." Two DELIBERATE simplifications versus the
// spec's own worked examples, recorded rather than silently guessed at:
//
//   - "than most" needs category medians the engine doesn't compute yet —
//     the spec itself defers this ("needs median values per category from
//     an OFF data dump"). The headline fact is the top panel bullet's own
//     (already-ELI5'd) text, not a category comparison.
//   - "top ingredient singularised" (e.g. "pea snack") is real NLP with
//     real failure modes — a top ingredient like "chickpea protein"
//     singularises into nonsense. This ships the spec's own named safe
//     fallback instead: plain "snack"/"drink" from `isLiquid`, every time.
const TAKEAWAY_CLOSE = {
  RED: 'Fine once in a while, not something to eat often.',
  MAYBE: 'Okay sometimes, just not every day.',
  GREEN: 'A good everyday pick.',
};

function overallPanelSeverity(facts) {
  if ((facts || []).some((f) => f.severity === 'RED')) return 'RED';
  if ((facts || []).some((f) => f.severity === 'MAYBE')) return 'MAYBE';
  return 'GREEN';
}

// suppressClose — drop the RECOMMENDATION half ("A good everyday pick.") while
// keeping the FACT half, whenever the safety verdict says skip or unsure.
//
// Live, 2026-09-14: a vegan with a peanut allergy scanned sugar/gelatin/
// peanut butter/milk solids and Explain more read
//
//   What is it: A clean snack, 0 of the 5 ingredients are factory-made.
//                A good everyday pick.
//   Why this is ❌: has gelatin ... Also milk solids and peanut butter.
//
// two contradictory sentences, adjacent. The panel axis is NOT reaching the
// verdict (CLAUDE.md's separation holds — it is still ❌); the problem is that
// TAKEAWAY_CLOSE is advice, and advice contradicting the verdict directly
// above it is worse than no advice. The processing FACT stays because it is
// true and useful either way; only "a good everyday pick" goes.
function takeawayLine(panel, isLiquid, { suppressClose = false } = {}) {
  const facts = panel?.facts || [];
  if (!facts.length) return null;
  const overall = overallPanelSeverity(facts);
  const additiveCount = panel?.counts?.additives || 0;
  const noun = isLiquid ? 'drink' : 'snack';
  const adjective = additiveCount > 0 ? 'processed' : (overall === 'GREEN' ? 'clean' : null);
  const subject = adjective ? `A ${adjective} ${noun}` : `A ${noun}`;
  // The vacuous "0 additives out of 0 ingredients" (no label data at all)
  // must never become the headline — it isn't a fact about the food, it's
  // an admission nothing was read.
  const headlineCandidates = facts.filter((f) => !(f.ruleId === 'PROCESSING-COUNT' && f.evidence?.total === 0));
  const headline = [...headlineCandidates].sort((a, b) =>
    (PANEL_SEVERITY_ORDER[a.severity] - PANEL_SEVERITY_ORDER[b.severity]) || (a.rank - b.rank))[0];
  const close = suppressClose ? '' : TAKEAWAY_CLOSE[overall];
  if (!headline) return close ? `${subject}. ${close}` : `${subject}.`;
  const headlineClause = lowerFirst(headline.text).replace(/\.$/, '');
  return close ? `${subject}, ${headlineClause}. ${close}` : `${subject}, ${headlineClause}.`;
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
    // A warn-only "may contain" line for a declared allergy must be named
    // right here (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md): "Nothing here has
    // peanut" on a may-contain-peanuts label, with nothing after it, is the
    // exact verdict-vs-Explain-more contradiction the weakSource bug was.
    const warned = warnOnlyRow(evald.allergens);
    const tail = warned ? ` ${warned.replace(/⚠️ _Heads up_: /g, 'But: ')}` : '';
    if (identities.length && avoids.length) {
      return `Nothing here breaks ${humanJoin(identities)}, and ${humanJoin(avoids)}.${tail}`;
    }
    if (identities.length) return `Nothing here breaks ${humanJoin(identities)}.${tail}`;
    if (avoids.length) return `Nothing here has ${humanJoin(avoids.map((a) => a.replace(/^no /, '')))}.${tail}`;
    return `Nothing here breaks any rule you have set.${tail}`;
  }

  if (evald?.mode === 'disclosure') {
    // weakSource (2026-08-23): a real hit found in web copy still gets its
    // normal Why sentence below — the disclosure is a separate line the
    // renderer appends, not a reason to withhold the Why itself. The old
    // "clean read, weakSource true, deciding null" shape this guarded
    // against no longer reaches whySection at all — evaluateVerdict returns
    // the weak_source_unresolved sentinel for it, and the caller never builds
    // a snapshot or an Explain-more panel from that outcome.
    if (evald.vegCall?.verdict === 'not_safe' && evald.vegCall.deciding) {
      return `Not vegetarian. Has ${violationPhrase(evald.vegCall.deciding)}.`;
    }
    if (evald.vegCall?.verdict === 'uncertain' && evald.vegCall.deciding) {
      return `${softenCaps(evald.vegCall.deciding.name)} could come from plants or animals, and the label doesn't say.`;
    }
    return 'Nothing here breaks vegetarian.';
  }

  if (evald?.verdict === 'uncertain') return uncertainReason(evald.uncertain);

  const violations = (evald?.violations?.length ? evald.violations : (evald?.deciding ? [evald.deciding] : []));
  if (!violations.length) return null;
  let glossed = 0;
  const parts = violations.map((v) => {
    // shortNotableName here too (2026-08-20 fix) — this WHY builder had its
    // own inline `name`/`gloss` logic that never routed through it, unlike
    // violationPhrase (the main verdict message's equivalent), so a compound
    // ingredient's comma-bearing parenthetical rode straight into Explain
    // more's WHY line uncut: live bug, "Has Gooles Macaron (Wheat Flour,
    // Chickpea Protein, Wheat Protein)." instead of "Has Goodles macaroni".
    const name = softenCaps(shortNotableName(v.name));
    const gloss = glossFor(v.tag);
    if (gloss && glossed < MAX_GLOSSES) { glossed += 1; return `${name} — ${gloss}`; }
    return name;
  });
  const verb = containsVerb(violations) === 'Contains' ? 'Has' : 'Might have';
  if (violations.some(isAdvisoryViolation)) {
    // Same problem as the main ❌ message (renderVerdict, above): a
    // cross-contamination violation's name is already a full sentence
    // ("may contain soy"), so it can't share one verb with a real
    // ingredient's noun phrase. Each violation gets its own sentence
    // instead of being forced into one "Has X. Also Y." clause.
    return parts
      .map((part, i) => (isAdvisoryViolation(violations[i])
        ? `${part.charAt(0).toUpperCase()}${part.slice(1)}`
        : `${verb} ${part}`) + '.')
      .join(' ');
  }
  if (parts.length === 1) return `${verb} ${parts[0]}.`;
  return `${verb} ${parts[0]}. Also ${humanJoin(parts.slice(1))}.`;
}

function humanJoin(xs) {
  if (xs.length <= 1) return xs[0] || '';
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

// renderWhyExplanation, nutrientSection, NUTRIENT_HEADER and SATFAT_GLOSS
// were DELETED here 2026-08-16 (INGREDIENT_ENGINE_SPEC.md build step 11).
// renderExplainMorePanel below is their sole successor and has been the
// only LIVE call site since build step 10 was wired (commands.js) — this
// function had been fully dead code since then, confirmed by grep before
// deleting, not assumed. nutrientSection's own reason for existing —
// picking a nutrient section via visibleNutrient's regex sniff of the
// rendered Btw sentence — is exactly the bug build step 11 removes
// (visibleNutrient is deleted too, nutrition-claims.js); keeping this
// function alive would have meant giving it a second, parallel nutrient
// picker to keep working, maintaining two mechanisms for one job.
//
// Its ~40 tests migrated to tests/panel-render.test.js against
// renderExplainMorePanel, preserving the copy discipline they encoded —
// no daily running totals (§9), no claims about the reader's body
// (§7.2), the bar and the amount in matching units, salt getting no
// teaspoon figure. See that file for where each one landed.

// ============================================
// renderExplainMorePanel — INGREDIENT_ENGINE_SPEC.md build step 10.
//
// The four/five-section explain-more format: safety recap, a per-state
// header, the spine, then BLOOD SUGAR / SUGAR / FAT / PROCESSING / SALT,
// each always rendering, then the sourcing footer. Pure, no I/O.
//
// Deliberately a NEW function, not a rewrite of renderWhyExplanation above —
// that one is LIVE today and stays untouched. This is built and tested in
// isolation, same "nothing user-visible until wired" discipline as every
// prior build step. Wiring it in means solving how the caller (commands.js)
// assembles `panel` (computePanelFacts' output) and `ingredients` (for the
// spine) at the point explain-more is requested — real, separate work, not
// done here.
//
// Reuses whySection/recapLine directly (same file, no export needed) rather
// than duplicating their logic — §"The verdict message — what changes" is
// explicit that "everything else... is untouched", and that includes the
// weak-source disclosure special case below, copied verbatim from
// renderWhyExplanation so the two paths cannot silently diverge on it.
// ============================================

// The old ALL-CAPS per-state header (`WHY THIS IS ❌` / `WHAT I CHECKED` /
// etc.) was replaced 2026-08-21 by `whyLinePrefix`, which folds the same
// four states into one inline `Why this is {emoji}:` line instead of a
// standalone header (SPEC_EXPLAIN_MORE_ELI5.md §5).

// §"The spine" — plainName wins, aliasPlainNames wins over that when the
// matched alias carries its own override (same containment check
// panel-facts.js's attributesOf uses for aliasAttributes — re-deriving the
// alias that matched rather than assuming a plain tag-id lookup, for the
// same reason: retagAgainstWatchlist's output never keeps which alias hit).
// Escapes regex metacharacters so an alias like "Red No. 40" matches its
// literal period, not "any character" — found 2026-08-16 while adding
// plainName entries containing one. Pre-existing since step 5 (wheat's own
// aliasPlainNames never happened to contain a metacharacter, so it never
// surfaced); fixed here rather than worked around per-alias.
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function plainNameOf(ingredient) {
  const tag = TAGS[ingredient?.tag];
  const name = typeof ingredient?.name === 'string' ? ingredient.name : '';
  if (tag?.aliasPlainNames) {
    const lower = name.toLowerCase();
    for (const [alias, plain] of Object.entries(tag.aliasPlainNames)) {
      if (new RegExp(`\\b${escapeRegExp(alias.toLowerCase())}\\b`).test(lower)) return plain;
    }
  }
  if (tag?.plainName) return tag.plainName;
  // No tag, or a tag with no plainName yet — falls back to the label text
  // itself, lowercased, exactly as §"The spine" specifies. Coverage is a
  // deliberate subset of TAG_LIST; the honest fallback IS the designed
  // behavior for everything not mapped (see INGREDIENT_ENGINE_SPEC.md's
  // "plainName coverage" section).
  return name.toLowerCase();
}

// "Is a fat" (§"The spine") — whether the third ingredient carries
// seed_oil/stable_fat/trans_fat, which flips the template to "held together
// with {c}". Bridges footnoteGroup:'seed_oil' the same way panel-facts.js's
// attributesOf does, since most seed-oil tags still only carry it that way.
const SPINE_FAT_ATTRS = new Set(['seed_oil', 'stable_fat', 'trans_fat', 'palm_oil']);
function isFatLikeIngredient(ingredient) {
  const tag = TAGS[ingredient?.tag];
  if (!tag) return false;
  const attrs = new Set(tag.attributes || []);
  if (tag.footnoteGroup === 'seed_oil') attrs.add('seed_oil');
  for (const a of attrs) if (SPINE_FAT_ATTRS.has(a)) return true;
  return false;
}

// Exported 2026-08-21 so its own tests (plainName coverage) can call it
// directly instead of round-tripping through renderExplainMorePanel, which
// no longer renders the spine at all (see the ELI5 redesign comment at that
// function's own call site).
export function buildSpine(ingredients) {
  const first3 = (ingredients || []).slice(0, 3).filter((i) => i && typeof i.name === 'string' && i.name.trim());
  // "If fewer than two resolve, the spine is omitted rather than guessed."
  if (first3.length < 2) return null;

  const plainNames = first3.map(plainNameOf);
  const seen = new Set();
  const distinct = [];
  for (const p of plainNames) {
    const key = p.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    distinct.push(p);
  }
  if (distinct.length < 2) return null;

  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  if (distinct.length >= 3) {
    const [a, b, c] = distinct;
    if (isFatLikeIngredient(first3[2])) return `${cap(a)} and ${b}, held together with ${c}.`;
    return `${cap(a)}, ${b} and ${c}.`;
  }
  const [a, b] = distinct;
  return `${cap(a)} and ${b}.`;
}

// §"Section map" — display order fixed here; panel-facts.js's own SECTION
// constants are the source of truth for the section KEY, this only decides
// how each one is titled and emoji'd on screen.
// 🍬 SUGAR is GONE as its own row (2026-08-17) — merged into BLOOD SUGAR, see
// panel-facts.js's SECTION comment for why. 🩸 → 🌾 with it: the section is
// now half about grain, and the blood-drop was the most clinical glyph in the
// panel.
const SECTION_DISPLAY = [
  { key: 'blood_sugar', emoji: '🌾', title: 'BLOOD SUGAR' },
  { key: 'fat', emoji: '🫀', title: 'FAT' },
  { key: 'processing', emoji: '🏭', title: 'PROCESSING' },
  { key: 'salt', emoji: '🧂', title: 'SALT' },
];

const PANEL_SEVERITY_EMOJI = { RED: '🔴', MAYBE: '🟡', GREEN: '🟢' };
const PANEL_SEVERITY_ORDER = { RED: 0, MAYBE: 1, GREEN: 2 };

// ── The section summary line (2026-08-17) ───────────────────────────────────
//
// One italic sentence directly under the header, above the bullets: the
// section's answer, not more evidence. The bullets stay exactly as they were
// and become the support for it.
//
// Why: a section handed the reader three coloured facts and left them to do
// the arithmetic. Nobody standing in a shop weighs "14 teaspoons of sugar"
// against "0.8g fibre" to reach a conclusion — and we had already reached it,
// which is what the severity colours encode. So say it.
//
// Only TWO sections get one, and the reason is the same test in both
// directions: a summary has to RESOLVE something the bullets leave open.
//
//   BLOOD SUGAR — yes. A real tension (sugar and refined starch speeding it
//   up, fibre and whole grain slowing it down) that resolves to a direction
//   the bullets never state.
//   PROCESSING  — yes, and it already HAD one: the additive count. It was
//   just printed last, as though it were another finding. Promoted to the
//   top and worded as the answer; it is no longer also a bullet.
//   SALT        — no. Two rules exist, both RED, both saying "salty". A
//   summary would repeat the single bullet below it, which is padding, and
//   panel-facts.js's own rule is "silence, never padding".
//   FAT         — a summary here was argued against on 2026-08-17 (once the
//   ranking of fat KINDS is removed, every honest option either restates a
//   bullet or claims proportions we don't measure) and then DECIDED IN
//   FAVOUR anyway, deliberately, by the product owner. Kept conservative
//   where it could be: the trans-fat judgement is attributed to health
//   bodies rather than asserted by us, and the saturated-fat line states
//   the amount only. It does still rank kinds ("the better kinds"), which
//   the bullets deliberately don't — that is the known cost of this line,
//   recorded rather than hidden.
//
// None of these claims anything about the READER's body (§7.2, pinned by a
// test): they describe the food, or attribute a judgement to a named source.
const BLOOD_SUGAR_BRAKES = new Set(['BLOODSUGAR-WHOLE-GRAIN', 'SUGAR-WITH-FIBRE']);

function bloodSugarSummary(facts) {
  const has = (id) => facts.some((f) => f.ruleId === id);
  const brake = facts.some((f) => BLOOD_SUGAR_BRAKES.has(f.ruleId));
  const red = facts.some((f) => f.severity === 'RED');
  if (red && brake) return "Quick energy, but a bit of fibre to slow it.";
  if (red) return 'Quick energy, and nothing in it to slow it down.';
  // No RED at all. A GREEN-only section is the genuinely good case; anything
  // with a 🟡 in it is leaning fast without being bad enough to call RED.
  if (facts.some((f) => f.severity === 'MAYBE')) return 'Mostly quick energy — not much to slow it.';
  if (has('BLOODSUGAR-WHOLE-GRAIN') || facts.length) return 'Slow, steady energy.';
  return null;
}

const FAT_HARSH = new Set(['FAT-TRANS', 'FAT-SATFAT', 'FAT-PALM-OIL', 'FAT-SEED-OIL']);
const FAT_GOOD = new Set(['FAT-STABLE', 'FAT-OMEGA3', 'FAT-SATFAT-OK']);

function fatSummary(facts) {
  const ids = new Set(facts.map((f) => f.ruleId));
  const harsh = [...ids].some((id) => FAT_HARSH.has(id));
  const good = [...ids].some((id) => FAT_GOOD.has(id));
  // Trans fat outranks everything, including a mix — it is the one kind with
  // an unambiguous public-health position, and burying it inside "a mix"
  // would be the one genuinely misleading outcome here.
  if (ids.has('FAT-TRANS')) return 'Has trans fat — the one kind every health body says to skip.';
  if (harsh && good) return 'A mix — some good fats, some not.';
  if (ids.has('FAT-SATFAT') || ids.has('FAT-PALM-OIL')) return 'Lots of the hard kind of fat.';
  if (ids.has('FAT-SEED-OIL')) return 'Made with processed seed oils.';
  if (good) return 'These are the better kinds of fat.';
  return null;
}

// The count fact IS the summary (see the block comment above). Reads its own
// evidence rather than re-counting or parsing its rendered text.
function processingSummary(facts) {
  const count = facts.find((f) => f.ruleId === 'PROCESSING-COUNT');
  if (!count) return null;
  const { additiveCount, total } = count.evidence || {};
  if (typeof additiveCount !== 'number' || typeof total !== 'number') return null;
  // No ingredients read at all is not "no additives" — that would turn a
  // failure to read the label into a positive claim about the food. The bare
  // count fact ("0 additives out of 0 ingredients") stays as the bullet
  // instead, self-evidently vacuous the way it always was.
  if (total === 0) return null;
  if (additiveCount === 0) return 'Nothing factory-made.';
  // "More than half the ingredients are factory-made" is the spec's own
  // worked example for this branch, but it's only TRUE when additiveCount
  // actually exceeds total/2 — the branch itself only requires
  // additiveCount > 2, so 3-of-20 would hit this same line and "more than
  // half" would be a false claim. Keeping the real count instead (§6's own
  // preamble rule: "keep the number") rather than a proportion word that
  // isn't always accurate.
  if (additiveCount <= 2) return `Lightly processed — ${additiveCount} of the ${total} are factory-made.`;
  return `Heavily processed — ${additiveCount} of the ${total} ingredients are factory-made.`;
}

const SECTION_SUMMARY = {
  blood_sugar: bloodSugarSummary,
  fat: fatSummary,
  processing: processingSummary,
};

// §"Line rules" — max 3 bullets, RED → MAYBE → GREEN, and "the cap wins on
// total count; the 🟢 wins on which line gets cut": a section with 4 RED and
// 1 GREEN prints 2 RED then the GREEN, never 3 RED with the GREEN dropped.
function pickSectionFacts(facts, cap = 3) {
  const sorted = [...facts].sort((a, b) => PANEL_SEVERITY_ORDER[a.severity] - PANEL_SEVERITY_ORDER[b.severity]);
  if (sorted.length <= cap) return sorted;
  const hasGreen = sorted.some((f) => f.severity === 'GREEN');
  const picked = sorted.slice(0, cap);
  if (hasGreen && !picked.some((f) => f.severity === 'GREEN')) {
    const green = sorted.find((f) => f.severity === 'GREEN');
    picked[picked.length - 1] = green;
  }
  return picked;
}

// "Every section always appears, even when it finds nothing" — an empty
// section is one line: "🟢 Nothing to flag".
//
// coverageInsufficient (2026-08-16, INGREDIENT_ENGINE_SPEC.md's
// coverage.insufficient — the panel half; the verdict half, evaluateVerdict's
// ✅→❓ downgrade, shipped separately) — an EMPTY section from a partially
// read label is not evidence the section is clean, only that nothing in
// that category turned up in the PART that was read. "🟢 Nothing to flag"
// asserts the whole thing was checked; this says what actually happened
// instead. Only changes the EMPTY case — a section that found something
// still reports it (finding something in a partial read is still proof
// it's there, same reasoning as the verdict half).
function renderPanelSection(meta, allFacts, coverageInsufficient) {
  const inSection = (allFacts || []).filter((f) => f.section === meta.key);
  // BOLD header, ITALIC summary (2026-08-17). The header was italic too until
  // the summary line landed directly beneath it — two adjacent italic lines
  // read as the same weight, so the section title stopped looking like a
  // title. Bold/italic separates them: the header names the topic, the
  // summary answers it.
  const lines = [`${meta.emoji} *${meta.title}*`];
  if (!inSection.length) {
    lines.push(coverageInsufficient ? "Couldn't read enough of the label to check" : '🟢 Nothing to flag');
    return lines;
  }
  const summary = SECTION_SUMMARY[meta.key]?.(inSection) || null;
  if (summary) lines.push(`_${summary}_`);
  // PROCESSING's count fact has been promoted INTO the summary above, so it
  // must not ALSO appear as a bullet naming the same number again — that's
  // the duplication this whole pass exists to remove.
  //
  // BUT only when something else is left to show. A genuinely clean product
  // (0 additives, the count is the section's ONLY fact) used to strip the
  // count unconditionally, leaving the section with an italic "No
  // additives." and nothing else — no 🟢 pip at all, unlike every other
  // clean section's "🟢 Nothing to flag" (live bug, found on Health-Ade
  // Kombucha, 2026-08-17: the section had no green marker anywhere). The
  // count fact IS the "all clear" bullet for this section; it only becomes
  // redundant once a named additive is also on screen to look at instead.
  const otherProcessingFacts = inSection.some((f) => f.ruleId !== 'PROCESSING-COUNT');
  const bullets = summary && meta.key === 'processing' && otherProcessingFacts
    ? inSection.filter((f) => f.ruleId !== 'PROCESSING-COUNT')
    : inSection;
  for (const f of pickSectionFacts(bullets)) lines.push(`${PANEL_SEVERITY_EMOJI[f.severity]} ${f.text}`);
  return lines;
}

// §"The footer" — sourcing line. "Name only the standards actually used" —
// panel.sources is already gated on that by computePanelFacts (empty unless
// a per-100g fact fired), so this only has to format it, never decide it.
const SOURCE_NAME = { FSSAI: 'FSSAI (India)', FSA: 'FSA (UK)' };
const FOOTER_DIVIDER = '-----------------';
// Always-on footer (2026-08-21, Parth's call) — this used to skip the whole
// divider+footer block when panel.sources was empty (computePanelFacts only
// populates it when a per-100g fact fired, e.g. a real sugar/fat/salt
// number). Live report: a scan whose panel was entirely ingredient-based
// (corn starch, coconut oil — no nutrition-panel numbers at all) rendered
// with NO footer, NO divider, and NO "Checked as" separation at all, which
// read as broken rather than as "nothing was measured".
//
// panel.sources ITSELF is unchanged and still means what it always did —
// "did a per-100g fact actually fire" — panel-facts.test.js pins that
// directly. Only the DISPLAY policy changed here: the footer always names
// both standards now, regardless of whether this particular scan's facts
// happened to use a measured number. Known cost, accepted: on an all-
// ingredient-basis panel this now cites FSSAI/FSA a touch more generally
// than "we measured against exactly this" — traded for a message that
// never looks like it lost its own footer.
function sourcingLine() {
  return `Based on guidelines from ${SOURCE_NAME.FSSAI} and ${SOURCE_NAME.FSA}`;
}

/**
 * evald — evaluateVerdict's output. panel — computePanelFacts' output
 * ({facts, counts, sources}). ingredients — the SAME array passed into
 * computePanelFacts, reused here only for the spine. explained — used only
 * by the weak-source disclosure special case, same as renderWhyExplanation.
 *
 * The swap button is NOT rendered here — §"The footer" says it "reuses
 * BUTTON.swap and the existing swapButtonApplies gate", which is a
 * caller-level concern (same as it already is for the verdict message and
 * for renderWhyExplanation above); this function returns text only.
 */
export function renderExplainMorePanel({ evald, panel, ingredients, explained, productName, profileLabel, profileParts = evald?.profileParts || null, coverageInsufficient = false, isLiquid = false }) {
  const v = { ...evald, profileLabel, profileParts };
  const out = [];

  const recap = recapLine(productName);
  if (recap) out.push(recap);

  // weakSource (2026-08-23, SPEC_WEAK_SOURCE_2026-08-23.md §2.5): a real hit
  // found in web copy rather than a label. Explains the hit itself — same
  // Why sentence the verdict message showed — then stops: no panel sections
  // (sugar/salt/additives), no sourcing footer, no "Checked as". Those
  // describe a product we did not actually read; a weak source may raise a
  // concern, never anything else (§1). Works identically in both modes —
  // `v.weakSource` (verdict mode) and `v.vegCall?.weakSource` (disclosure)
  // both only ever mean "a real hit, weakly sourced" now; the OLD "clean
  // read, weak source" shape this block used to special-case cannot reach
  // here at all — evaluateVerdict returns the weak_source_unresolved
  // sentinel for it, and no snapshot is ever written from that outcome.
  const isWeakSourceHit = v.mode === 'disclosure' ? !!v.vegCall?.weakSource : !!v.weakSource;
  if (isWeakSourceHit) {
    const whyPrefix = whyLinePrefix(v);
    const why = whySection(v);
    if (whyPrefix) out.push('', why ? `${whyPrefix} ${lowerFirst(why)}` : whyPrefix);
    out.push('', WEAK_SOURCE_DISCLOSURE);
    return assemble([out.join('\n')]);
  }

  // §2/§4 (ELI5 redesign, 2026-08-21) — the one-sentence takeaway that
  // leads the message, so the reader isn't the one averaging four sections
  // into an opinion. `panel` is profile-independent (computePanelFacts
  // never reads `v`), so this renders in every mode, disclosure included.
  // The recommendation is dropped on ❌ and ❓ — see takeawayLine. Disclosure
  // mode is deliberately NOT included: there is no personal verdict there for
  // the line to contradict.
  const takeaway = takeawayLine(panel, isLiquid, {
    suppressClose: v?.verdict === 'not_safe' || v?.verdict === 'uncertain',
  });
  if (takeaway) out.push('', `What is it: ${takeaway}`);

  // §5 — one inline line, `{prefix} {sentence}`, replacing the old
  // standalone ALL-CAPS header + separate sentence below it.
  const whyPrefix = whyLinePrefix(v);
  const why = whySection(v);
  if (whyPrefix) {
    out.push('', why ? `${whyPrefix} ${lowerFirst(why)}` : whyPrefix);
    // mode === 'disclosure' means no profile is set, by construction
    // (evaluateVerdict dispatches here only when !profile.hasProfile) — the
    // ask always applies, no extra condition to get wrong.
    if (v.mode === 'disclosure') {
      out.push("I don't know your rules yet — tell me what you eat (vegetarian, vegan, allergies) and I'll check for you.");
    }
  }

  // The spine (*WHAT THIS IS*, buildSpine) is intentionally NOT rendered
  // here (2026-08-21 ELI5 redesign, Parth's call): the reader is holding
  // the packet and can read the ingredient list themselves, and the
  // section's only cost was message length — the exact thing this
  // redesign exists to cut. `buildSpine` and its tests stay in the code,
  // uncalled, so this is a one-line change to bring back
  // (`const spine = buildSpine(ingredients); if (spine) out.push('', spine);`)
  // rather than a rewrite.

  for (const meta of SECTION_DISPLAY) out.push('', ...renderPanelSection(meta, panel?.facts, coverageInsufficient));

  const sourcing = sourcingLine(panel);
  // A plain rule divider ahead of it — visually separates the nutrient
  // sections above (facts about the product) from the footer below
  // (sourcing + what this was checked against + how to change it), which
  // are a different kind of information (2026-08-17, requested after
  // seeing the two run together with nothing marking the switch).
  if (sourcing) out.push('', FOOTER_DIVIDER, sourcing);

  // "Checked as:" (2026-08-17) — re-wired in, not new. §3.2.1 (2026-08-12)
  // pulled this off the terse verdict for restating the user's own setting
  // on the most-read line, but always said the fact itself belongs in
  // Explain more — "where someone who tapped BECAUSE a verdict surprised
  // them will actually look for it" (see the anatomy comment above). The
  // function survived that whole time as dead code; nothing was ever wired
  // to it until now. Kept LAST, after sourcing, so the panel reads facts
  // first and "what was this checked against" only once someone has read
  // the whole thing and still wants to know.
  const checkedAs = renderCheckedAs(v);
  if (checkedAs) out.push('', checkedAs, '', 'Write "my profile" to change your profile.');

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

// ── The "couldn't get an ingredient list" dead end, with an optional
// second-source bonus (2026-08-12) ──────────────────────────────────────────
//
// The apology itself is unchanged from before this existed: OFF missed, USDA
// missed, the barcode (if any) failed its checksum, Brave's snippets didn't
// extract into anything usable. `flags` is null on the common path (the
// second source also missed, or the caller never even tried it — see
// rebuild-food.js's hasConfirmedAllergy gate), and the message is
// byte-for-byte what it always was.
//
// The source is deliberately UNNAMED. Naming a specific vendor ("FatSecret's
// database") reads as jargon to someone just trying to find out if a rice bag
// is safe to eat — same "simple English" bar the rest of this app's copy is
// held to — and it invites a false sense of authority a low-confidence flag
// hasn't earned. "Somewhere else" says exactly as much as the reader needs:
// this isn't the packet.
//
// When a flag IS available, it is a bonus, not a replacement — the apology
// and the "send the back label" offer both stay, because a database flag is
// a weaker fact than reading the packet and must never read as a substitute
// for it.
const NO_INGREDIENTS_SEND_BACK = "Send a photo of the back label and I'll check it directly.";

function secondSourceClause(flags) {
  if (!flags) return null;
  const diet = flags.vegan ? 'vegan' : (flags.vegetarian ? 'vegetarian' : null);
  const allergens = flags.flaggedAllergens || [];
  const allergenPhrase = allergens.length
    ? (allergens.length === 1 ? allergens[0]
      : `${allergens.slice(0, -1).join(', ')} and ${allergens[allergens.length - 1]}`)
    : null;

  // Nothing POSITIVE to say either way — same asymmetry the fields
  // themselves already apply (parseAttributes drops 0/-1, never turns
  // "not flagged" into a claim). Let the apology stand alone rather than
  // print an empty sentence.
  if (!diet && !allergenPhrase) return null;

  if (diet && allergenPhrase) return `Somewhere else, it looks ${diet}, but lists ${allergenPhrase}.`;
  if (diet) return `Somewhere else, it looks ${diet}, with no major allergens listed.`;
  return `Somewhere else, it lists ${allergenPhrase}.`;
}

export function renderNoIngredientsFallback(productName, flags = null) {
  const apology = `I found *${productName}* but couldn't get a reliable ingredient list for it 🙏🏾`;
  const clause = secondSourceClause(flags);
  const tail = clause
    ? `${clause} That's not the same as your actual packet, though — ${NO_INGREDIENTS_SEND_BACK.charAt(0).toLowerCase()}${NO_INGREDIENTS_SEND_BACK.slice(1)}`
    : NO_INGREDIENTS_SEND_BACK;
  return `${apology}\n\n${tail}`;
}
