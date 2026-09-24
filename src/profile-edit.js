// ============================================
// profile-edit.js — the ONE place a personal dietary rule is written.
//
// Before this, EIGHT call sites hand-rolled their own merge into the same
// two columns (restricted_ingredients, ingredient_overrides): the
// conversational flag path in commands.js, applyUnflag, the diet-pick
// free-text resolver, the category ask, the variance ask, the self-serve
// picker, the Customize Flow reply, and the profile reset. They disagreed
// on dedupe, on provenance, and — the expensive one — on what "turn this
// off" even means. Each disagreement showed up as its own live bug.
//
// Two rules this module exists to enforce:
//
//   1. A write is described by its OUTCOME, not by which column it touches.
//      "Unflag peanut" means "peanut is no longer restricted for this user
//      when the next scan is evaluated" — not "delete a row" or "add an
//      override," which are merely the two mechanisms available. Callers ask
//      for the outcome; this module picks the mechanism and, crucially,
//      reports back when the outcome could NOT be achieved.
//
//   2. isRestricted() mirrors verdict-eval.js's own check exactly (a tag is
//      restricted when some restriction lists it AND no 'allow' override
//      covers it). Anything that decides whether a rule is on must agree
//      with the code that actually decides verdicts, or the app will keep
//      telling users things that aren't true.
//
// The plan* functions are PURE: (user, tags) -> { fields, ...report }.
// `fields` goes straight to updateUser; the report is structured, never
// prose — wording stays with the caller, same split as verdict-eval.js
// (judgment) vs verdict.js (words).
// ============================================

import {
  effectiveRestrictions, overlayCategoryFor, canUnflag, REMOVABLE_CATEGORIES,
  ALLERGY_ONLY_CATEGORIES, ADVISORY_WARN_FIELD, readAdvisoryWarn, isAskableAllergy,
  isAdvisoryTag, dietBlockedTags,
} from './profiles.js';
import { CATEGORIES, TAGS, TIERS, allTriggersForCategory, tagLabelShort } from './watchlist.js';
import { appearancesForCategory } from './category-ask.js';

// ── Reading ─────────────────────────────────────────────────────────────────

// restricted_ingredients has carried TWO shapes historically — a bare tag
// string and a { tag, source, confirmed_at } object. No writer produces the
// bare string today, but half the readers in the app still branch on it and
// half don't, so a string entry would be an ACTIVE restriction that the
// profile view never lists (effectiveRestrictions accepts it; profile-view
// drops it). Normalizing on read once, here, is what lets every caller stop
// guessing.
export function readRestrictedRules(user) {
  const raw = Array.isArray(user?.restricted_ingredients) ? user.restricted_ingredients : [];
  return raw
    .map((r) => (typeof r === 'string' ? { tag: r } : r))
    .filter((r) => r && typeof r.tag === 'string' && r.tag);
}

// ── When a rule was added ───────────────────────────────────────────────────
// A tag rule carries its own `confirmed_at` inside its restricted_ingredients
// entry. A CATEGORY rule has nowhere to put one — confirmed_profiles is a bare
// array of ids — and since promoteToCategoryRule, that is exactly where a
// DECLARED ALLERGY lives. So the profile view could date a lactose rule but
// not a peanut allergy. `rule_added_at` (migration 017) is one map keyed by
// rule id, covering both kinds.
//
// Every write is gated on the column being PRESENT (see planDateStamp): a
// PATCH naming a column that doesn't exist yet fails the WHOLE update, and
// updateUser only logs that failure — it doesn't throw — so an ungated write
// would silently discard the rule itself on any environment where migration
// 017 hasn't run. Absent column = no dates, never a lost rule.
export const RULE_DATES_FIELD = 'rule_added_at';

export function readRuleDates(user) {
  const raw = user?.[RULE_DATES_FIELD];
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

// The fields patch that records `ruleIds` as added now — or {} when the column
// isn't in this environment's schema yet.
function planDateStamp(user, ruleIds, now) {
  if (user?.[RULE_DATES_FIELD] === undefined || !ruleIds.length) return {};
  const dates = { ...readRuleDates(user) };
  // First-added wins: re-confirming a rule already in force is not a new rule,
  // and overwriting would make an old allergy look like it was declared today.
  for (const id of ruleIds) if (!dates[id]) dates[id] = now;
  return { [RULE_DATES_FIELD]: dates };
}

// ── First-hit baseline (migration 023) ───────────────────────────────────────
// PRD-verdict-message.md §3.2: "the second scan must feel different" — the
// FIRST verdict that a rule actually catches something on, and only that one,
// names the rule ("Has egg — and you said no egg."). Telling that scan apart
// from the twentieth needs a baseline to compare against.
//
// `flag_hits` (migration 009) already counts, per tag, how many scans have
// contained it — it exists for the ask-ledger backoff clock and keeps
// incrementing regardless of whether anything is restricted. So the baseline
// is simply "what flag_hits read the moment this rule was confirmed"; a later
// scan whose flag_hits has grown past that number is the first one this rule
// could actually have decided.
//
// This module only ARMS the baseline. Consuming it — deciding a scan qualifies,
// then deleting the entry so it can never fire twice — is rebuild-food.js's
// job: that is the one place holding both the freshly-evaluated verdict and
// the write-back, the same split flag_hits itself uses.
export const FIRST_HIT_FIELD = 'rule_first_hit_baseline';

export function readFirstHitBaseline(user) {
  const raw = user?.[FIRST_HIT_FIELD];
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

// Appearances so far for a rule id — flag_hits directly for a tag rule, the
// summed discriminator count for a category rule. Reuses category-ask.js's
// OWN definition (appearancesForCategory) rather than re-deriving it, because
// the ask-ledger backoff clock is measured against that exact function and
// the two must never drift apart from each other.
function appearancesForRule(user, ruleId) {
  const { kind, id } = parseRuleId(ruleId);
  const flagHits = (user?.flag_hits && typeof user.flag_hits === 'object') ? user.flag_hits : {};
  return kind === 'category' ? appearancesForCategory(id, flagHits) : (flagHits[id] || 0);
}

// The fields patch that arms `ruleIds` with today's appearance count — or {}
// when the column isn't in this environment's schema yet (same gate as
// planDateStamp, same reasoning: an ungated write on a pre-migration
// environment would fail the WHOLE update and silently drop the rule itself).
//
// First-armed wins, same as planDateStamp's first-added-wins: re-confirming
// an already-active rule must not reset a baseline that has already been
// consumed, or the rule's next completely unrelated scan would read as its
// first hit again.
function planFirstHitBaseline(user, ruleIds) {
  if (user?.[FIRST_HIT_FIELD] === undefined || !ruleIds.length) return {};
  const baseline = { ...readFirstHitBaseline(user) };
  for (const id of ruleIds) if (!(id in baseline)) baseline[id] = appearancesForRule(user, id);
  return { [FIRST_HIT_FIELD]: baseline };
}

// The consuming half — called from rebuild-food.js, the one place holding
// both a freshly-evaluated verdict and THIS SCAN's updated flag_hits (not yet
// persisted onto `user`, which is why it's a separate argument rather than
// read off `user.flag_hits`).
//
// `candidateRuleIds` are the violation ruleIds THIS scan actually produced —
// in practice always a single-item array, since verdict.js only renders the
// clause on a single-violation ❌ (see renderVerdict). Returns the first one
// that is both armed and has genuinely crossed its baseline, plus the fields
// patch that deletes it — so a caller who writes that patch back can never
// show the line for the same rule twice, and a caller who DOESN'T write it
// back (a dry run, a duplicate send) leaves the baseline untouched rather
// than losing the "first hit" moment.
export function takeFirstHit(user, currentFlagHits, candidateRuleIds) {
  if (user?.[FIRST_HIT_FIELD] === undefined) return { ruleId: null, fields: {} };
  const baseline = readFirstHitBaseline(user);
  const flagHits = (currentFlagHits && typeof currentFlagHits === 'object') ? currentFlagHits : {};
  for (const ruleId of (candidateRuleIds || [])) {
    if (!ruleId || !(ruleId in baseline)) continue;
    const { kind, id } = parseRuleId(ruleId);
    const now = kind === 'category' ? appearancesForCategory(id, flagHits) : (flagHits[id] || 0);
    if (now > baseline[ruleId]) {
      const next = { ...baseline };
      delete next[ruleId];
      return { ruleId, fields: { [FIRST_HIT_FIELD]: next } };
    }
  }
  return { ruleId: null, fields: {} };
}

// When this rule was added, as an ISO string, or null if unknown. Prefers the
// tag entry's own confirmed_at so rules written before migration 017 keep the
// date they already had.
export function ruleAddedAt(user, ruleId) {
  const { id } = parseRuleId(ruleId);
  // Same-named tag entry first, for BOTH kinds. A category rule looks one up
  // too because the promoted allergens (peanut/egg/sesame/…) are a tag id and
  // a category id at once: a rule declared before promotion existed — or
  // backfilled by migration 018 — still has its ORIGINAL confirmed_at sitting
  // in restricted_ingredients, and that is the honest date. Without this, a
  // years-old egg allergy would render undated, or later re-date to whenever
  // the row happened to be touched.
  const entry = readRestrictedRules(user).find((r) => r.tag === id);
  if (entry?.confirmed_at) return entry.confirmed_at;
  return readRuleDates(user)[ruleId] || null;
}

export function readOverrides(user) {
  const raw = Array.isArray(user?.ingredient_overrides) ? user.ingredient_overrides : [];
  return raw.filter((o) => o && typeof o.tag === 'string' && o.tag);
}

// Is this tag actually restricted for this user right now? Deliberately
// derived from effectiveRestrictions + overrides in the SAME order
// verdict-eval.js's evaluateWithProfile applies them, so "the app says it's
// flagged" and "the verdict flags it" can never disagree.
export function isRestricted(user, tag) {
  if (!tag) return false;
  const profile = effectiveRestrictions(user);
  if (profile.overrides?.[tag] === 'allow') return false;
  return (profile.restrictions || []).some((r) => (r.violatingTags || []).includes(tag));
}

// WHICH restriction is holding this tag on — the label to name when we have
// to tell a user their rule survived the edit. Same first-match-in-priority-
// order attribution evaluateWithProfile uses for `deciding`.
export function restrictionHolding(user, tag) {
  const profile = effectiveRestrictions(user);
  const hit = (profile.restrictions || []).find((r) => (r.violatingTags || []).includes(tag));
  // Humanized (2026-07-27): a rule the user added by hand has no profile of
  // its own, so effectiveRestrictions labels it with the raw tag id — which
  // reached the user verbatim as "part of your whey_casein profile". Callers
  // phrase this as "your X rules", never "your X profile", for the same
  // reason: the holder is sometimes a diet, sometimes just another rule.
  return hit ? String(hit.label).replace(/_/g, ' ') : null;
}

// ── Rules: a tag OR a whole category ────────────────────────────────────────
// Most personal rules are one watchlist TAG. Some can only be expressed as a
// whole CATEGORY — "gluten" spans wheat/barley/rye/…, "dairy" spans
// milk_solids/ghee_butter_cream/… — and those live in `confirmed_profiles`,
// which is what the category ask has always written when a user TAPS
// "Gluten-free". A rule id is therefore either a bare tag id ('peanut') or a
// prefixed category id ('category:gluten_free'), matching the `tag:` prefix
// convention profiles.js already uses for synthetic restriction categories.
// Bare tag ids stay unprefixed so every existing caller, picker and stored
// pending choice keeps working untouched.
export const CATEGORY_RULE_PREFIX = 'category:';

export function categoryRuleId(categoryId) {
  return `${CATEGORY_RULE_PREFIX}${categoryId}`;
}

export function parseRuleId(ruleId) {
  const s = String(ruleId || '');
  return s.startsWith(CATEGORY_RULE_PREFIX)
    ? { kind: 'category', id: s.slice(CATEGORY_RULE_PREFIX.length) }
    : { kind: 'tag', id: s };
}

// Display name for a rule id — a category's real label ("Gluten-free"), or a
// tag id humanized ("tree nut"). One place, so a picker row, a confirmation
// line and the profile view can't drift apart.
export function ruleLabel(ruleId) {
  const { kind, id } = parseRuleId(ruleId);
  if (kind === 'category') return CATEGORIES[id]?.label || id.replace(/_/g, ' ');
  // B47 (2026-09-17): a real name where one exists. Before this, a TAG got
  // `id.replace(/_/g, ' ')` and nothing else, so the picker offered "Brinjal
  // figs" (one food, and it is two) and "Ginger turmeric fresh" while the web
  // form said "Brinjal & figs" and "Fresh ginger / turmeric root". One table
  // now, in watchlist.js. The id fallback stays for every tag without an
  // entry — those are ordinary single words (gelatin, whey_casein) that
  // already read fine.
  return tagLabelShort(id) || id.replace(/_/g, ' ');
}

// Defined in profiles.js (canUnflag needs it, and importing back from here
// would be a cycle); re-exported so rule-side callers have one import site.
export { REMOVABLE_CATEGORIES };
// Same reason for the "may contain" setting: effectiveRestrictions reads it,
// so it's defined there and re-exported here.
export { ADVISORY_WARN_FIELD, readAdvisoryWarn, isAskableAllergy };

// peanut/tree_nut/sesame/soy/shellfish are each a TAG id and a CATEGORY id at
// once. A declared allergy must be stored as the CATEGORY: the category also
// carries the matching cross_contamination:* tag, so confirming it is what
// makes "may contain peanuts" a hard ❌ rather than only a ⚠️ caution.
// Tapping "Peanut allergy" has always done this; typing "allergic to peanut"
// wrote the bare tag and returned SAFE on a may-contain label — a false
// negative on an allergen, against the zero-false-negative stance (P1-82).
// Applied centrally in planAddRules so every entry point — the dictionary
// clause, the Haiku single-tag fallback, the multi-term clauses and the diet
// ask's typed path — lands in the same state.
// SECOND widening, 2026-07-27 (Parth, live: "shouldn't wheat be flagged as
// gluten?"). A tag whose ONLY category is an allergy-tier one widens to that
// category. `wheat` lives in ['gluten_free'] — a different id, so the
// tag-id-equals-category-id rule above never fired — and flagging the bare
// tag left barley, rye and wheat_starch unprotected. Someone flagging wheat
// means "I can't have gluten", not "I can't have this one grain". Same
// failure family as "I'm sensitive to dairy" flagging whey_casein alone.
//
// It lives HERE rather than in the add loop that found it, so the typed and
// tapped paths land in one state: before this, tapping a wheat row wrote
// category:gluten_free while typing "flag wheat" wrote the bare tag, giving
// two users who asked for the same thing different protection.
//
// Two guards, both load-bearing:
//   EXACTLY ONE category — milk_solids is ['dairy_free','vegan'], so widening
//     is ambiguous and it stays a tag.
//   ALLERGY_ONLY — those categories "can only ever mean the user confirmed a
//     real allergy". Without it, onion (['jain','baps']) would widen a single
//     flag into a religious overlay the user never claimed.
//
// FLAG DIRECTION ONLY. promoteToCategoryRule is called from planAddRules and
// nowhere else, which is what makes this safe: widening a flag errs toward
// protection, widening an UNFLAG would strip protection the user never asked
// to remove (MEMORY §7b). Do not reach for this from an unflag path.
export function promoteToCategoryRule(ruleId) {
  const { kind, id } = parseRuleId(ruleId);
  if (kind !== 'tag') return ruleId;
  if (REMOVABLE_CATEGORIES.includes(id) && CATEGORIES[id]) return categoryRuleId(id);
  const cats = TAGS[id]?.category || [];
  if (cats.length === 1 && ALLERGY_ONLY_CATEGORIES.includes(cats[0]) && CATEGORIES[cats[0]]) {
    return categoryRuleId(cats[0]);
  }
  return ruleId;
}

// The categories this user has confirmed that they're entitled to remove.
// Drives both the profile view's rule list and the removal pickers — before
// this, a confirmed category was enforced on every scan but appeared in
// neither, so "my profile" told a user who had tapped "Gluten-free"
// `Allergy / Ingredient flagged: none set` (verified 2026-07-27).
export function confirmedRemovableCategories(user) {
  const confirmed = Array.isArray(user?.confirmed_profiles) ? user.confirmed_profiles : [];
  return confirmed.filter((c) => REMOVABLE_CATEGORIES.includes(c) && CATEGORIES[c]);
}

// Everything this app can actually flag, as the short words a person uses —
// "peanut", "dairy", "gluten" — for the "I can't track X yet" reply.
//
// Derived, because that sentence was a hardcoded list ("peanuts, tree nuts,
// sesame, soy, shellfish, fish, gluten, dairy and egg") sitting a long way
// from the watchlist it describes. It happened to be correct, but the whole
// point of the untrackable_terms metric (migration 019) is to tell us which
// food to ADD next — and the moment someone acts on that, a hardcoded list
// starts telling users we can't do something we now can. That's a promise
// drifting out of date, which is worse than a plain gap.
//
// A restriction is named by its removable CATEGORY where it has one (so all
// six dairy tags read as one word, "dairy") and by its own tag name where it
// doesn't (fish). Category order first, so the sentence keeps reading
// allergens-first the way it was written.
export function flaggableRestrictions() {
  const owner = new Map();
  for (const c of REMOVABLE_CATEGORIES) {
    for (const t of allTriggersForCategory(c)) if (!owner.has(t)) owner.set(t, c);
  }
  const allergyTags = Object.values(TAGS).filter((t) => t.tier === TIERS.ALLERGY);
  const covered = REMOVABLE_CATEGORIES.filter(
    (c) => CATEGORIES[c] && allergyTags.some((t) => owner.get(t.id) === c)
  );
  // "Peanut allergy" -> "peanut", "Dairy-free" -> "dairy": the label is written
  // for a profile listing, this sentence needs the bare food word.
  const short = (label) => label.replace(/\s*allergy$/i, '').replace(/-free$/i, '').toLowerCase();
  const loose = allergyTags
    .filter((t) => !owner.has(t.id) && !t.id.startsWith('cross_contamination:'))
    .map((t) => t.id.replace(/_derivatives$/, '').replace(/_/g, ' '));
  return [...covered.map((c) => short(CATEGORIES[c].label)), ...loose];
}

// A tag the user's own overlay documents as varying between families
// (jain: potato/root veg/…; baps: onion/garlic). These are the ONLY
// template-derived rules an 'allow' override may switch off.
export function isVariancePoint(user, tag) {
  const categoryId = overlayCategoryFor(user);
  return !!categoryId && (CATEGORIES[categoryId]?.variancePoints || []).includes(tag);
}

// The 'unflag' permission rule. Defined in profiles.js (effectiveRestrictions
// has to apply the same rule when resolving overrides, and importing back
// from here would be a cycle) and re-exported so write-side callers —
// edit-parser.js, profile-view.js, planUnflag below — have one import site
// and there is exactly one implementation.
export { canUnflag };

// ── Writing ─────────────────────────────────────────────────────────────────

// Add personal restrictions. Returns:
//   fields         — { restricted_ingredients, ingredient_overrides }
//   flagged        — tags newly written
//   alreadyFlagged — tags that were already in force (nothing written)
//
// Runs against a RUNNING pair so tag N's already-flagged check sees tag
// N-1's write within the same message.
export function planFlag(user, tags, source = 'conversational_edit') {
  const tagList = [...new Set((Array.isArray(tags) ? tags : [tags]).filter(Boolean))];
  const now = new Date().toISOString();
  let rules = readRestrictedRules(user);
  let overrides = readOverrides(user);
  const flagged = [];
  const alreadyFlagged = [];
  // B33 (2026-09-17) — `alreadyFlagged` merges two facts that read very
  // differently to a user: "you already set this rule yourself" and "your DIET
  // already excludes this". Live: a vegetarian typing "flag gelatin for me"
  // was told "Already flagging gelatin for you — nothing to change", and "my
  // profile" then showed "Allergy & ingredients flagged: none set". Both true,
  // together a contradiction, and the wording implies the user had set it.
  // Tracked separately so the caller can say which one it is. The REMOVAL side
  // already words this well ("that's a core rule for your Vegetarian profile,
  // not something I can turn off by chat"); the add side had no equivalent.
  const coveredByDiet = [];

  for (const tag of tagList) {
    // Never store a rule for a tag the watchlist doesn't know: profiles.js
    // ignores it when resolving restrictions (so it would never actually
    // flag anything) but profile-view WOULD list it — a rule that reads as
    // active and isn't.
    if (!TAGS[tag]) continue;
    const hadAllowOverride = overrides.some((o) => o.tag === tag && o.action === 'allow');
    const alreadyPersonal = rules.some((r) => r.tag === tag);
    const covered = isRestricted(
      { ...user, restricted_ingredients: rules, ingredient_overrides: overrides }, tag
    );
    // An allergy-tier tag ALWAYS gets its own personal entry even when the
    // user's diet already excludes it (shellfish for a vegetarian, milk for
    // a vegan). "My diet happens to exclude this" and "I am allergic to
    // this" are different facts, and only the second one belongs under "my
    // allergies" or in the allergy-removal picker.
    const isAllergyTier = TAGS[tag].tier === TIERS.ALLERGY;
    if (!hadAllowOverride && (alreadyPersonal || (covered && !isAllergyTier))) {
      alreadyFlagged.push(tag);
      // Personal rule wins the label when both are true — the user really did
      // set it, and that is the more specific thing to say.
      if (!alreadyPersonal) coveredByDiet.push(tag);
      continue;
    }
    // One write covers both cases: clear any earlier 'allow' (re-flagging
    // something previously allowed) AND ensure a personal entry exists.
    overrides = overrides.filter((o) => o.tag !== tag);
    rules = [...rules.filter((r) => r.tag !== tag), { tag, source, confirmed_at: now }];
    flagged.push(tag);
  }

  return {
    fields: {
      restricted_ingredients: rules,
      ingredient_overrides: overrides,
      ...planDateStamp(user, flagged, now),
      ...planFirstHitBaseline(user, flagged),
    },
    flagged,
    alreadyFlagged,
    coveredByDiet,
  };
}

// Confirm whole CATEGORIES ("allergic to gluten"). Writes confirmed_profiles
// — the exact field the category ask writes when a user TAPS the same thing,
// so typed and tapped land in one state with one set of downstream behaviours.
// Returns { fields, confirmed, alreadyConfirmed }; `fields` is empty when
// there is nothing to write, so the caller must skip the update.
export function planConfirmCategory(user, categoryIds) {
  const list = [...new Set((Array.isArray(categoryIds) ? categoryIds : [categoryIds]).filter(Boolean))]
    .filter((c) => CATEGORIES[c]);
  const confirmed = Array.isArray(user?.confirmed_profiles) ? user.confirmed_profiles : [];
  const added = list.filter((c) => !confirmed.includes(c));
  const alreadyConfirmed = list.filter((c) => confirmed.includes(c));
  if (!added.length) return { fields: {}, confirmed: [], alreadyConfirmed };

  const fields = {
    confirmed_profiles: [...confirmed, ...added],
    ...planDateStamp(user, added.map(categoryRuleId), new Date().toISOString()),
    ...planFirstHitBaseline(user, added.map(categoryRuleId)),
  };
  // Re-confirming clears any stale 'allow' on the tags this category covers,
  // same rule planFlag applies per tag — declaring an allergy has to beat an
  // earlier "that's fine for me".
  const triggers = new Set(added.flatMap((c) => allTriggersForCategory(c)));
  const overrides = readOverrides(user);
  const kept = overrides.filter((o) => !(o.action === 'allow' && triggers.has(o.tag)));
  if (kept.length !== overrides.length) fields.ingredient_overrides = kept;

  return { fields, confirmed: added, alreadyConfirmed };
}

// Add rules of EITHER kind in one call — the front door for any "start
// flagging this" request. Takes a flat list of rule ids and dispatches
// internally, so a caller never has to know whether "gluten" happened to
// need a category and "peanut" a tag. Deliberately one return shape: `added`
// and `alreadyActive` are rule-id arrays, always. The four-different-shapes
// habit on the parse side is exactly how terms got silently dropped, and
// this side shouldn't repeat it.
export function planAddRules(user, ruleIds, source = 'conversational_edit') {
  const parsed = [...new Set((Array.isArray(ruleIds) ? ruleIds : [ruleIds]).filter(Boolean))]
    .map(promoteToCategoryRule)
    .map(parseRuleId);
  const tagPlan = planFlag(user, parsed.filter((r) => r.kind === 'tag').map((r) => r.id), source);
  // Evaluated against the state AFTER the tag writes, so a category confirm
  // sees any override those just cleared.
  const catPlan = planConfirmCategory(
    { ...user, ...tagPlan.fields }, parsed.filter((r) => r.kind === 'category').map((r) => r.id)
  );
  return {
    fields: { ...tagPlan.fields, ...catPlan.fields },
    added: [...tagPlan.flagged, ...catPlan.confirmed.map(categoryRuleId)],
    alreadyActive: [...tagPlan.alreadyFlagged, ...catPlan.alreadyConfirmed.map(categoryRuleId)],
    // B33 — the subset of alreadyActive that is covered by the DIET rather
    // than by a rule the user set. Categories are never diet-covered, so this
    // comes from the tag side only.
    coveredByDiet: [...tagPlan.coveredByDiet],
  };
}

// Switch documented VARIANCE POINTS on and off — the overlay pickers (the
// variance ask's "that's fine for me", the Jain/BAPS customize list, the
// Customize Flow's checkbox group). Those three hand-rolled this write until
// 2026-07-27, each with its own idea of the merge, and NONE of them checked
// whether the user was entitled to the override at all.
//
// Override-ONLY, deliberately. These tags belong to the overlay template, and
// the sanctioned way to switch a template rule off is an 'allow' override —
// never a personal restricted_ingredients entry, which is what planFlag would
// add if a caller reached for it to express "go back to avoiding this". Going
// back to avoiding is the ABSENCE of the override, since every overlay
// defaults to its strictest ruleset.
//
// Takes the full picture ({ allow, avoid }) rather than a delta, because the
// checkbox group submits one: treating a submission as a delta leaves a stale
// allow behind for anything the user re-checked.
//
// `refused` is the new part — canUnflag decides, so a tag that is not a
// variance point for THIS user's current overlay can no longer be allowed by
// tapping a stale picker row. effectiveRestrictions already drops such an
// override at read time; refusing it here means it never gets stored either.
// Is this variance point already restricted BY the user's overlay, so that
// turning it on/off is purely a matter of overrides?
//
// False for an OPT-IN variance point (2026-08-14): leafy_veg, multi_seeded
// and ginger_turmeric_dried carry `category: []` precisely so they flag for
// nobody by default, which means they are in no category's trigger set and
// there is no underlying rule for an override to lift or restore. Those need
// a real personal rule instead — see planVariance.
function coveredByOverlay(user, tag) {
  const cat = overlayCategoryFor(user);
  return !!cat && allTriggersForCategory(cat).includes(tag);
}

export function planVariance(user, { allow = [], avoid = [] } = {}, source = 'self_serve') {
  const now = new Date().toISOString();
  let overrides = readOverrides(user);
  let rules = readRestrictedRules(user);
  const allowed = [];
  const avoided = [];
  const refused = [];
  const added = [];

  for (const tag of new Set(avoid)) {
    if (coveredByOverlay(user, tag)) {
      // The overlay already restricts it; "avoid" just means stop allowing.
      const had = overrides.some((o) => o.tag === tag && o.action === 'allow');
      overrides = overrides.filter((o) => !(o.tag === tag && o.action === 'allow'));
      if (had) avoided.push(tag);
      continue;
    }
    // OPT-IN point: nothing underneath to un-allow, so ticking it has to
    // WRITE the rule. Without this the tick was a silent no-op — the override
    // was cleared, no category rule existed to take effect, and the user was
    // told it had been turned on.
    if (!TAGS[tag]) continue;
    overrides = overrides.filter((o) => o.tag !== tag);
    if (!rules.some((r) => r.tag === tag)) {
      rules = [...rules, { tag, source, confirmed_at: now }];
      added.push(tag);
    }
    avoided.push(tag);
  }

  for (const tag of new Set(allow)) {
    if (!canUnflag(user, tag)) { refused.push(tag); continue; }
    if (coveredByOverlay(user, tag)) {
      overrides = [
        ...overrides.filter((o) => o.tag !== tag),
        { tag, action: 'allow', source, confirmed_at: now },
      ];
      allowed.push(tag);
      continue;
    }
    // OPT-IN point: unticking means DELETE the personal rule, not write an
    // 'allow' against a rule that was never there. Leaving a dangling
    // override would also fail effectiveRestrictions' canUnflag check at read
    // time and sit in the column unreachable by any picker.
    const had = rules.some((r) => r.tag === tag);
    rules = rules.filter((r) => r.tag !== tag);
    overrides = overrides.filter((o) => o.tag !== tag);
    if (had) allowed.push(tag);
  }

  return {
    fields: {
      ingredient_overrides: overrides,
      restricted_ingredients: rules,
      ...planDateStamp(user, added, now),
      ...planFirstHitBaseline(user, added),
    },
    allowed,
    avoided,
    refused,
  };
}

// Wipe every personal rule — "reset my profile". The one write whose whole
// job is to clear these columns, so it belongs here for the same reason the
// others do: this module owns the list of what a personal rule consists OF.
// Keeping the list in the handler meant `rule_added_at` was missed the day it
// was added (2026-07-27), which would have left stale dates behind for
// planDateStamp's first-added-wins to resurrect onto a re-added rule.
export function planResetRules(user) {
  const fields = {
    confirmed_profiles: [],
    restricted_ingredients: [],
    ingredient_overrides: [],
  };
  if (user?.[RULE_DATES_FIELD] !== undefined) fields[RULE_DATES_FIELD] = {};
  if (user?.[FIRST_HIT_FIELD] !== undefined) fields[FIRST_HIT_FIELD] = {};
  if (user?.[ADVISORY_WARN_FIELD] !== undefined) fields[ADVISORY_WARN_FIELD] = {};
  return { fields };
}

// ── The "may contain" setting (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md) ─────

// Which of these just-added (or re-added) rules get the "may contain"
// question. Returns category rule ids, in the order given, deduped. Pass the
// user AFTER the add has been applied — the diet test reads their rules.
//
// Four conditions, all required:
//   1. an allergy the user can declare (isAskableAllergy) — never a diet;
//   2. the category has a may-contain tag at all (sulfites has none);
//   3. at least one of those tags isn't already a ❌ through their DIET
//      (egg for a vegetarian) — asking would change nothing;
//   4. the column exists. Where the answer couldn't be saved, don't ask.
export function advisoryAskCategories(user, ruleIds) {
  if (user?.[ADVISORY_WARN_FIELD] === undefined) return [];
  const list = [...new Set((Array.isArray(ruleIds) ? ruleIds : [ruleIds]).filter(Boolean).map(promoteToCategoryRule))];
  let blocked = null;
  const out = [];
  for (const ruleId of list) {
    const { kind, id } = parseRuleId(ruleId);
    if (kind !== 'category' || !isAskableAllergy(id)) continue;
    const advisory = allTriggersForCategory(id).filter(isAdvisoryTag);
    if (!advisory.length) continue;
    blocked = blocked || dietBlockedTags(user);
    if (advisory.every((t) => blocked.has(t))) continue;
    out.push(ruleId);
  }
  return out;
}

// Write the answer for exactly these rules. 'warn' records when the user
// chose it (an existing timestamp is kept — it records when they FIRST chose
// it); 'avoid' deletes the entry (missing = strict). Returns { fields }, empty
// when nothing changes or the column doesn't exist in this environment.
export function planAdvisory(user, ruleIds, mode, now = new Date()) {
  if (user?.[ADVISORY_WARN_FIELD] === undefined) return { fields: {} };
  const ids = [...new Set((Array.isArray(ruleIds) ? ruleIds : [ruleIds]).filter(Boolean))]
    .filter((r) => { const p = parseRuleId(r); return p.kind === 'category' && isAskableAllergy(p.id); });
  const map = { ...readAdvisoryWarn(user) };
  let changed = false;
  for (const id of ids) {
    if (mode === 'warn' && map[id] === undefined) { map[id] = now.toISOString(); changed = true; }
    if (mode === 'avoid' && map[id] !== undefined) { delete map[id]; changed = true; }
  }
  return changed ? { fields: { [ADVISORY_WARN_FIELD]: map } } : { fields: {} };
}

// Undo's half: put back exactly the entries a removal took away, with their
// ORIGINAL timestamps. Returns { fields }, empty when there is nothing to
// restore or no column.
export function planRestoreAdvisory(user, entries) {
  if (user?.[ADVISORY_WARN_FIELD] === undefined) return { fields: {} };
  const clean = readAdvisoryWarn({ [ADVISORY_WARN_FIELD]: entries });
  if (!Object.keys(clean).length) return { fields: {} };
  return { fields: { [ADVISORY_WARN_FIELD]: { ...readAdvisoryWarn(user), ...clean } } };
}

// Turn rules OFF, defined by outcome. Accepts tag ids and/or category rule
// ids ('category:gluten_free'). Returns:
//   fields       — { restricted_ingredients, ingredient_overrides }
//   removed      — tags that are genuinely no longer restricted afterwards
//   stillFlagged — [{ tag, heldBy }] the user's OWN entry was removed, but a
//                  diet/overlay template rule still covers the tag, and there
//                  is no sanctioned way to switch that off. The caller MUST
//                  say so: this is the case that used to send "Done — X
//                  unflagged" while every later scan kept hard-failing on X
//                  (live: any vegetarian removing a shellfish allergy, any
//                  vegan removing a dairy one — shellfish/milk_solids are
//                  in those diets' own trigger sets, so deleting the personal
//                  entry changed nothing at all).
//   refused      — [{ tag, heldBy }] nothing to remove and no override
//                  permitted; the rule is untouched.
//
// Mechanism, per tag, in order:
//   1. Delete the user's own restricted_ingredients entry — a rule they
//      added is always theirs to delete.
//   2. If the tag is STILL restricted after that and it's one of their
//      overlay's variance points, write the 'allow' override — the one
//      sanctioned way to switch off a template rule.
//   3. If it's still restricted and it is NOT a variance point, stop. Do
//      not invent an override: that would silently disable a core rule of
//      the profile the user confirmed, through a path canUnflag refuses.
//      Report it instead.
export function planUnflag(user, ruleIds, { source = 'conversational_edit' } = {}) {
  const list = [...new Set((Array.isArray(ruleIds) ? ruleIds : [ruleIds]).filter(Boolean))];
  const parsed = list.map(parseRuleId);
  const tagList = parsed.filter((r) => r.kind === 'tag').map((r) => r.id);
  const catList = parsed.filter((r) => r.kind === 'category').map((r) => r.id);

  const rules = readRestrictedRules(user);
  const overrides = readOverrides(user);

  const personal = tagList.filter((tag) => rules.some((r) => r.tag === tag));
  const nextRules = rules.filter((r) => !personal.includes(r.tag));

  // A confirmed category is the user's own rule when it could only have been
  // set by an explicit act (REMOVABLE_CATEGORIES) — otherwise it's part of a
  // diet identity and belongs to "change my diet", not here.
  const confirmed = Array.isArray(user?.confirmed_profiles) ? user.confirmed_profiles : [];
  // Both the explicit category rules AND any TAG rule that names a confirmed
  // category — "remove peanut" has to clear the user's confirmed Peanut
  // allergy, not just a personal tag entry, since that's where a declared
  // allergy now lives. Outcome framing again: turning a rule off means
  // removing every rule the user owns that causes the tag to be flagged.
  const namedByTag = tagList.filter((t) => confirmed.includes(t));
  const droppedCats = [...new Set([...catList, ...namedByTag])]
    .filter((c) => REMOVABLE_CATEGORIES.includes(c) && confirmed.includes(c));
  const nextConfirmed = confirmed.filter((c) => !droppedCats.includes(c));

  // Evaluated against the post-deletion state: an override is only needed
  // for a rule that OUTLIVES removing the user's own entry.
  const afterDelete = {
    ...user, restricted_ingredients: nextRules, ingredient_overrides: overrides,
    confirmed_profiles: nextConfirmed,
  };
  const needsOverride = tagList.filter(
    (tag) => isRestricted(afterDelete, tag) && isVariancePoint(user, tag)
  );
  const now = new Date().toISOString();
  const nextOverrides = [
    ...overrides.filter((o) => !needsOverride.includes(o.tag)),
    ...needsOverride.map((tag) => ({ tag, action: 'allow', source, confirmed_at: now })),
  ];

  const next = {
    ...user, restricted_ingredients: nextRules, ingredient_overrides: nextOverrides,
    confirmed_profiles: nextConfirmed,
  };
  const removed = [];
  const stillFlagged = [];
  const refused = [];

  for (const tag of tagList) {
    if (!isRestricted(next, tag)) {
      removed.push(tag);
      continue;
    }
    const entry = { rule: tag, heldBy: restrictionHolding(next, tag) };
    // Personal entry deleted but the template rule stands = a partial edit.
    // Anything else = nothing happened at all.
    (personal.includes(tag) ? stillFlagged : refused).push(entry);
  }

  for (const cat of catList) {
    const rule = categoryRuleId(cat);
    if (!droppedCats.includes(cat)) {
      refused.push({ rule, heldBy: CATEGORIES[cat]?.label || cat });
      continue;
    }
    // Dropping the category doesn't necessarily stop the flagging: a vegan
    // who removes "Dairy-free" is still covered by Vegan for every dairy tag.
    // Report that rather than implying the ingredients are now allowed.
    //
    // Tested against the category's DISCRIMINATORS, not every trigger it
    // carries (2026-07-27). Trigger sets overlap for reasons that have nothing
    // to do with the category being removed: `gluten_free` carries
    // `hing_compounded`, which is restricted for every Jain user — so a Jain
    // user removing "Gluten-free" was told "I'll still flag Gluten-free,
    // because it's part of your Jain profile", which is simply false. Jain
    // restricts hing; it does not restrict gluten. The discriminators are the
    // tags that DEFINE the category, so they're the honest test of whether the
    // thing the user asked about is still being flagged. Falls back to the
    // full trigger set for any category that declares no discriminators.
    const defining = CATEGORIES[cat]?.discriminators?.length
      ? CATEGORIES[cat].discriminators
      : allTriggersForCategory(cat);
    const survivor = defining.find((t) => isRestricted(next, t));
    if (survivor) stillFlagged.push({ rule, heldBy: restrictionHolding(next, survivor) });
    else removed.push(rule);
  }

  const fields = { restricted_ingredients: nextRules, ingredient_overrides: nextOverrides };
  // Only written when a category rule was actually involved — an unconditional
  // write would clobber confirmed_profiles with [] if the in-memory user were
  // ever missing the field.
  if (droppedCats.length) fields.confirmed_profiles = nextConfirmed;

  // Forget the dates of rules that are actually gone, so re-adding one later
  // dates it from when the user re-added it. planDateStamp's first-added-wins
  // rule would otherwise resurrect the original date on a rule they had
  // deliberately removed in between.
  const goneRules = [...personal, ...droppedCats.map(categoryRuleId)];
  if (user?.[RULE_DATES_FIELD] !== undefined && goneRules.length) {
    const dates = { ...readRuleDates(user) };
    for (const id of goneRules) delete dates[id];
    fields[RULE_DATES_FIELD] = dates;
  }
  // Same reasoning, same shape: forget the baseline of a rule that's actually
  // gone, so planFirstHitBaseline's first-armed-wins re-arms cleanly (against
  // TODAY's appearance count) if it's ever re-added, instead of silently
  // keeping a baseline captured while the rule was off.
  if (user?.[FIRST_HIT_FIELD] !== undefined && goneRules.length) {
    const baseline = { ...readFirstHitBaseline(user) };
    for (const id of goneRules) delete baseline[id];
    fields[FIRST_HIT_FIELD] = baseline;
  }
  // And the "may contain" answer (migration 031): a removed allergy forgets
  // it, so re-adding starts strict and asks again. `droppedAdvisory` hands the
  // removed entries back so the Undo row can restore them with their
  // original timestamps (applyRuleUndo) — undo puts back the answer too.
  let droppedAdvisory = {};
  if (user?.[ADVISORY_WARN_FIELD] !== undefined && goneRules.length) {
    const map = { ...readAdvisoryWarn(user) };
    for (const id of goneRules) {
      if (map[id] !== undefined) { droppedAdvisory[id] = map[id]; delete map[id]; }
    }
    if (Object.keys(droppedAdvisory).length) fields[ADVISORY_WARN_FIELD] = map;
  }

  return { fields, removed, stillFlagged, refused, droppedAdvisory };
}
