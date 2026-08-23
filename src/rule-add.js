// ============================================
// rule-add.js — the ADD loop: flag several ingredients from one scan, one
// tap each, without leaving the conversation.
//
// The mirror of the removal loop (profile-view.js's buildRemovableRulesPicker
// + rule_remove_pick), and deliberately so. Copying its shape means users
// learn ONE interaction, and it means the lessons that flow already paid for
// carry over rather than being rediscovered:
//
//   - A row's id IS the rule id. A tap sends the row id back as text, so
//     tap and typed name are the same token and resolution is membership,
//     not index arithmetic. No bare digit a stale pending can reinterpret.
//   - No per-item confirmation. Tapping a row IS the deliberate act; a
//     Yes/Cancel step after it read as pointless double-checking (live
//     feedback, twice).
//   - A Done row, plus the typed words, so leaving is as cheap as continuing.
//   - The list is truncated honestly, saying so, never silently sliced.
//
// WHY A LOOP AND NOT A BULK "FLAG ALL" BUTTON (2026-07-27, Parth): for a
// TRADITION the bundle is coherent — someone who avoids garlic plausibly
// avoids onion and potato too, so "all of them" is a real answer. For
// ALLERGENS it is not: the set on any given label is an arbitrary
// intersection, and nobody is allergic to peanut AND soy AND gluten AND
// sesame. Offering "flag all 5" there mostly serves the anxious, and
// over-flagging is the failure that makes every later scan a ❌ and reads as
// the app being broken rather than the profile being wrong.
//
// The ONE genuine difference from the removal loop: that one is
// user-initiated ("remove an allergy"), so the whole exchange is wanted.
// This one is app-initiated off a scan, so its FIRST rung has to be
// dismissible in one tap and its silence has to be recorded (ask-ledger.js).
// Everything after that first tap is a follow-up inside an exchange the user
// opted into, which is cheap — see canAsk's `opening` flag.
// ============================================

import { TAGS, CATEGORIES, TIERS } from './watchlist.js';
import { isRestricted, promoteToCategoryRule, ruleLabel } from './profile-edit.js';
import { ruleTitle } from './profile-view.js';
import { overlayCategoryFor } from './profiles.js';
import { TRADITION_TRIGGER_TAGS, scanSuggestsTradition } from './tradition-ask.js';

// WhatsApp's hard cap, minus the Done row this list always carries.
const WA_LIST_MAX_ROWS = 10;

// The ledger key for the whole loop — ONE key, not one per ingredient. What's
// being asked is "do you want to configure right now", and answering it about
// peanut answers it about wheat too. A per-ingredient key would give every
// ingredient on one label its own backoff budget and re-ask the same question
// five times over.
//
// Lives here rather than in pending-registry.js so next-ask.js can read it
// without importing the whole resolver registry (and risking a cycle).
export const ADD_ASK_KEY = 'rule_add';

export const ADD_DONE_ROW_ID = '__add_done__';
export const ADD_PICK_TOKEN = '__add_pick__';
export const ADD_NOT_NOW_TOKEN = '__add_not_now__';

// Tags from THIS scan the user could usefully be offered.
//
// Excluded, in order:
//   - anything with no watchlist tag (nothing to flag)
//   - cross-contamination tags — "may contain peanuts" is a property of the
//     factory, not an ingredient to add a rule about; the SUBJECT tag is
//     already offered separately when the label also names it directly
//   - anything already restricted for this user (isRestricted covers the
//     diet template, personal rules and entitled overrides in one call, and
//     is the same predicate evaluateVerdict uses — so the list can never
//     offer something a scan would already have flagged)
//
// Ordered by first appearance on the label, deduped. Deliberately NOT sorted
// by severity: the label's own order is the one the user just read, and any
// other order invites "why is that first?".
export function flaggableFromScan(user, taggedIngredients) {
  const out = [];
  const seen = new Set();
  for (const ing of taggedIngredients || []) {
    const tag = ing?.tag;
    if (!tag || seen.has(tag)) continue;
    if (tag.includes(':')) continue;              // cross_contamination:*
    const def = TAGS[tag];
    if (!def) continue;
    // OPT-IN tags (leafy_veg) are offered only to the overlays that list
    // them. They're in no category, so they can never be auto-flagged; this
    // keeps them out of everyone ELSE's offer, where they'd be pure noise —
    // spinach and coriander are in a huge share of products.
    if (Array.isArray(def.optIn) && !def.optIn.includes(overlayCategoryFor(user))) continue;
    // FOOTNOTE tags (dyes, seed oils, palm oil, alcohol — 2026-08-08) are
    // reported at the bottom of a verdict and never decide one. They are
    // excluded from the OFFER for the same reason optIn tags are: they appear
    // in a huge share of packaged food, so offering "flag canola oil" on every
    // other scan is pure noise. This is not a ban — a typed "flag red 40" goes
    // through parseProfileEdit/planAddRules, a different path, and still works
    // for anyone who genuinely wants it as a personal rule.
    if (def.tier === TIERS.FOOTNOTE) continue;
    if (isRestricted(user, tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

// What we've actually EARNED the right to offer on this scan — flaggable
// (above) minus the tradition triggers, unless the scan itself carries the
// strong tradition signal (onion AND garlic AND a root/rare/ginger marker,
// scanSuggestsTradition).
//
// WHY (2026-08-21, Parth — live report: a Wally & Whiz scan with no alliums
// at all asked "has potato and root vegetables. Want me to flag these from
// now on?"). flaggableFromScan answers "what COULD be flagged"; it has no
// notion of whether we have a reason to raise it. For an allergen the reason
// is self-evident — it's on the label and it can hurt someone. For a
// tradition ingredient it is not: potato is in a huge share of packaged
// food, and someone who has never signalled a tradition has been given no
// reason to be asked about it.
//
// This is the SAME call already made for the category-ask path on
// 2026-07-28, when 'jain'/'baps' were removed from ask-queue.js's PRIORITY
// for exactly this reason ("onion is in a huge share of Indian packaged
// food, so it fired on nearly everyone's first scan"). tradition-ask.js's
// stricter combo trigger replaced it there; this applies the same rule to
// the add loop, which that change never reached.
//
// SCOPED TO TRADITION_TRIGGER_TAGS, not "every non-allergy tag" — the
// broader read would silently stop offering gelatin, rennet and carmine to
// a user with no diet set, which are animal-derived and exactly what a
// cold-start scan SHOULD surface. This list is tradition-ask.js's own, so
// the set asked about and the set gated on can never drift apart.
//
// Not gated on traditionAskEligible: a user who already has an overlay has
// these tags restricted already (isRestricted, above), so they never reach
// here — except potato for a BAPS user, where staying quiet is the same
// right answer. A typed "flag potato" still works either way
// (parseProfileEdit/planAddRules), the same escape hatch footnote tags have.
export function offerableFromScan(user, taggedIngredients) {
  const flaggable = flaggableFromScan(user, taggedIngredients);
  if (scanSuggestsTradition(taggedIngredients)) return flaggable;
  return flaggable.filter((tag) => !TRADITION_TRIGGER_TAGS.includes(tag));
}

// The rule id a tag becomes when flagged.
//
// Two widenings, both of which exist because flagging the bare tag leaves the
// user less protected than they just asked to be:
//
//  1. promoteToCategoryRule — a declared allergy whose tag id IS also a
//     category id (peanut, sesame, soy, tree_nut, shellfish, egg) is stored
//     as the CATEGORY, because only the category carries the matching
//     cross_contamination:* trigger. Storing the tag let "may contain
//     peanuts" come back SAFE for a declared peanut allergy.
//
//  2. Single-category ALLERGY tags widen to that category (2026-07-27,
//     Parth, found live: "shouldn't wheat be flagged as gluten?"). `wheat`
//     lives in category ['gluten_free'] — a different id, so promotion #1
//     doesn't fire — and flagging the bare tag left barley, rye and
//     wheat_starch unprotected. Someone tapping a wheat row means "I can't
//     have gluten", not "I can't have this one grain". Same failure family
//     as "I'm sensitive to dairy" flagging whey_casein alone (MEMORY §7b).
//
// The second widening is deliberately narrow, and the guards matter:
//   - EXACTLY ONE category. milk_solids is ['dairy_free','vegan'] — widening
//     is ambiguous, so it stays a tag.
//   - The category must be ALLERGY_ONLY (profiles.js): those "can only ever
//     mean the user confirmed a real allergy", never a side effect of a diet
//     or tradition. Without this guard, onion (['jain','baps']) would widen
//     a single tap into setting a religious overlay the user never claimed.
// Both widenings now live in promoteToCategoryRule (profile-edit.js) — this
// is a straight delegation. The single-category one was implemented HERE
// first and moved (2026-07-27) the moment it turned out the typed path
// ("flag wheat") didn't get it: tapping wrote category:gluten_free while
// typing wrote the bare tag, so two users asking for the same thing ended up
// with different protection. One definition, per CLAUDE.md.
export function ruleIdForTag(tag) {
  return promoteToCategoryRule(tag);
}

// The other tags a rule would ALSO start flagging, beyond the one the user
// tapped — so a widened row can say so instead of silently doing more than
// it appears to. Empty for a rule that covers only its own tag.
function alsoCoveredBy(tag) {
  const rule = ruleIdForTag(tag);
  if (!rule.startsWith('category:')) return [];
  const cat = CATEGORIES[rule.slice('category:'.length)];
  return (cat?.discriminators || []).filter((t) => t !== tag);
}

// The plain INGREDIENT word for a tag — "peanut", "milk solids".
//
// Deliberately the tag's own name, not ruleLabel(ruleIdForTag(tag)): that
// returns the RULE's label ("Peanut allergy"), which is right on a picker row
// (it names the rule being created) and wrong in prose. "I also spotted
// peanut allergy, wheat and sesame allergy" both misreads the label and tells
// the user they have an allergy they haven't claimed.
export function tagPhrase(tag) {
  // `phrase` when the tag carries one. A tag id is a stable key, not English:
  // ghee_butter_cream reads as "ghee butter cream", which is three foods run
  // together, and emulsifier_471_472 as "emulsifier 471 472". Found live on a
  // new user's very first scan (2026-08-12), which is the worst place for the
  // app to look unfinished. Underscore-stripping stays as the fallback — it is
  // right for the ~77 tags whose id already IS the word.
  const def = TAGS[tag];
  if (def && def.phrase) return def.phrase;
  return String(tag || '').replace(/_/g, ' ');
}

// Human list for the offer body: "peanut, wheat and sesame".
export function humanList(tags) {
  const labels = (tags || []).map(tagPhrase);
  if (labels.length <= 1) return labels[0] || '';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

// -- The opening rung -----------------------------------------------------
// Two buttons, not three. The third option a three-way answer would carry
// ("not an issue", a permanent no) belongs on a SINGLE-ingredient ask where
// it's unambiguous what's being dismissed — here it would mean "none of
// these five", which is a different and much less likely claim than "not
// right now". Silence and "Not right now" both land as a soft outcome; the
// ledger's own budget retires the ask after two.
// `alreadyNamed` — tags the VERDICT above this offer has already listed under
// "⚠️ I also found:". Naming them again two lines later is the same
// repetition the duplicate-ask fix removed, just in prose: a live scan
// (2026-07-27) showed "⚠️ I also found: Peanuts, Wheat Fibre" followed
// immediately by "I also spotted peanut, onion, garlic and wheat."
//
// When the verdict already enumerated, the offer drops its own list entirely
// rather than trying to merge two of them — the picker one tap away shows the
// FULL set anyway, including the tags the verdict didn't name (onion, garlic:
// not allergy-tier, so they never reach the ⚠️ block).
// ONE offer, one wording, one pair of buttons — no cold-start variant. A
// first-time and a returning user meet the same question, so there is one
// thing to learn and one string to test.
//
// Tightened 2026-08-12. It was two paragraphs — "I also spotted X.\n\nWant any
// of these flagged for future scans?" — riding UNDER a full verdict, on a
// phone. The words carried no information the shorter form doesn't: "I" adds
// nothing, "Want any of these ... flagged" is the passive of "flag any", and
// the blank line spent a whole screen row on punctuation.
export function buildAddOffer(tags, { alreadyNamed = [] } = {}) {
  const named = new Set(alreadyNamed || []);
  const overlaps = tags.some((t) => named.has(t));
  return {
    body: overlaps
      ? 'Flag any of these for future scans?'
      : `Also spotted ${humanList(tags)}. Flag any for future scans?`,
    buttons: [
      { id: ADD_PICK_TOKEN, title: 'Pick them' },
      { id: ADD_NOT_NOW_TOKEN, title: 'Not right now' },
    ],
  };
}

// The select-form CTA's own wording (PRD-select-form.md §10, §10.1) — a
// DIFFERENT sentence from buildAddOffer above, which leads into the old
// Pick-them/Not-now buttons and keeps its own wording unchanged for that
// fallback path. This one leads into the "Flag and customize" link.
//
// Prefixed 🚩 _Allergy_ / 🍽 _Tradition_ (2026-08-17, the §Worth-knowing
// rework) — this is the LAST surviving "Heads up:" in the app (verdict.js's
// own copy became these same two rows first), so it moved to match rather
// than be the one place the old wording lingered. `askBody` is concatenated
// onto the verdict message with a blank line between them
// (rebuild-food.js:248 — `${verdictMsg}\n\n${askBody}`, a plain freeform
// message, never a WhatsApp template parameter), so a two-row body here reads
// as a continuation of the same `*Worth knowing*` block rather than a new one
// — deliberately not repeating the header.
//
// `includeTradition` folds in the allium clause (§10.1: "Onion/garlic are
// named, not gestured at... never a named tradition"). The caller
// (rebuild-food.js) owns the decision of WHEN to pass it true —
// scanSuggestsTradition tripped AND the user has no tradition set yet — since
// that needs `user` and the full taggedIngredients list, neither of which
// this module has. When true, onion/garlic are pulled OUT of the main list
// into their own row rather than named twice, and — unlike the verdict's own
// Tradition row, which only ever has ONE ingredient to name (notable keeps
// the first hit per category) — this caller's `tags` can carry both onion
// AND garlic, so both are named here rather than picking one.
// Split by the tag's OWN tier (2026-08-21 fix) — TIERS.ALLERGY is a real
// allergen; anything else this offer can cover (TIERS.RELIGIOUS/LIFESTYLE —
// potato, root vegetables, onion, garlic, ...) is a Tradition concern, never
// an Allergy. Live bug: this used to label EVERY tag "🚩 Allergy" unless
// `includeTradition` was true, and that flag only fires when onion AND
// garlic are BOTH on the label (scanSuggestsTradition's own, separate
// "should we also ask the big are-you-Jain question" gate) — a scan with
// just potato, or just root vegetables, and no alliums at all got its
// religious-tier tag mislabeled as an allergy every time.
function isAllergyTag(t) {
  return TAGS[t]?.tier === TIERS.ALLERGY;
}

export function buildFormOfferBody(tags, { alreadyNamed = [], includeTradition = false } = {}) {
  const named = new Set(alreadyNamed || []);
  const overlaps = tags.some((t) => named.has(t));
  if (overlaps) return 'Want me to flag these from now on?';

  const allergyTags = tags.filter(isAllergyTag);
  const traditionTags = tags.filter((t) => !isAllergyTag(t));

  const rows = [];
  if (allergyTags.length) rows.push(`🚩 _Allergy_: has ${humanList(allergyTags)}.`);

  if (traditionTags.length) {
    // §10.1's allium clause: only when onion AND garlic are BOTH actually
    // among the flaggable tags (not just true in general — a user who
    // already restricted one of them would have it excluded from `tags`
    // by flaggableFromScan, so re-checking here rather than trusting
    // includeTradition alone avoids naming an allium that isn't offered)
    // AND the caller has decided the bigger tradition question rides this
    // same turn. Named together with the generic clause, matching the
    // tradition_pick ask's own wording, so the two can't disagree.
    const hasBothAlliums = traditionTags.includes('onion') && traditionTags.includes('garlic');
    if (includeTradition && hasBothAlliums) {
      const rest = traditionTags.filter((t) => t !== 'onion' && t !== 'garlic');
      const alliumClause = 'onion and garlic that some traditions avoid';
      rows.push(`🍽 _Tradition_: has ${alliumClause}${rest.length ? `, and ${humanList(rest)}` : ''}.`);
    } else {
      rows.push(`🍽 _Tradition_: has ${humanList(traditionTags)}.`);
    }
  }

  // Trailing "Want me to flag these from now on?" dropped (2026-08-22,
  // Parth) — this body's ONLY consumer (rebuild-food.js's selectCta
  // construction) always sends the "Flag and customize" template right
  // after it, whose fixed body ("Your scan found a few things to flag.")
  // already asks the same thing. The facts (which allergy/tradition tags)
  // stay — they're the one place this offer names them at all — only the
  // redundant closing question is gone.
  return rows.join('\n');
}

// -- The picker, re-sent after every pick ---------------------------------
// `justFlagged` makes the loop's second and later rungs read as continuing
// rather than restarting — without it, the same "Want any of these flagged?"
// body comes back verbatim after a tap and looks like the tap did nothing.
//
// Returns `tags` alongside `rows` in the SAME order, so the caller stores it
// as pending.choices and the reply resolves against THIS list rather than a
// recomputed one — a mid-flight watchlist change can't shift what a stale
// pending thinks was offered (same discipline as category_pick).
function describeCoverage(tag) {
  const also = alsoCoveredBy(tag).map(tagPhrase);
  if (!also.length) return `Always flag ${tagPhrase(tag)} from now on`;
  const shown = also.slice(0, 2).join(', ');
  return `Covers ${tagPhrase(tag)}, ${shown}${also.length > 2 ? ' and more' : ''}`;
}

export function buildAddPicker(tags, { justFlagged = null } = {}) {
  const capacity = WA_LIST_MAX_ROWS - 1;           // reserve the Done row
  const shown = tags.slice(0, capacity);
  const hidden = tags.length - shown.length;

  const rows = shown.map((tag) => {
    const rule = ruleIdForTag(tag);
    return {
      id: tag,
      title: ruleTitle(rule),
      // Title names the RULE that gets created ("Gluten-free"); the
      // description names what it COVERS. When the rule is wider than the
      // tag tapped, say so — a row titled "Gluten-free" that the user
      // reached by tapping wheat should not quietly also start flagging
      // barley and rye without mentioning it.
      description: describeCoverage(tag),
    };
  });
  rows.push({ id: ADD_DONE_ROW_ID, title: 'Done ✅', description: "That's everything" });

  let body = justFlagged
    ? `Flagged ${tagPhrase(justFlagged)} 🙏🏾 Anything else from this label?`
    : 'Tap anything you want me to always flag:';
  // Say so when the list is truncated. Silence there is what made the cap a
  // bug rather than a limit in the removal picker.
  if (hidden > 0) body += `\n\n(Showing ${shown.length} of ${tags.length}.)`;

  return { body, buttonLabel: 'Pick one', rows, tags: shown };
}

// Match a reply against the tags THIS picker offered. Mirrors the removal
// loop's matchRuleReply: the row id, or the rule's own name typed. An
// AMBIGUOUS name resolves to NOTHING rather than a guess — on a safety rule,
// flagging the wrong thing is worse than not understanding.
export function matchAddReply(reply, tags) {
  const offered = Array.isArray(tags) ? tags : [];
  const raw = (reply || '').trim();
  if (!raw) return null;
  if (raw === ADD_DONE_ROW_ID) return ADD_DONE_ROW_ID;
  if (offered.includes(raw)) return raw;

  const norm = (s) => (s || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
  const target = norm(raw);
  if (!target) return null;
  if (/^(done|that s all|nothing else|no thanks)$/.test(target)) return ADD_DONE_ROW_ID;

  const hits = offered.filter((tag) => {
    const rule = ruleIdForTag(tag);
    return [tag, ruleLabel(rule), ruleTitle(rule), CATEGORIES[tag]?.label]
      .some((name) => name && norm(name) === target);
  });
  return hits.length === 1 ? hits[0] : null;
}
