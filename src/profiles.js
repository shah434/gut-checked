// ============================================
// profiles.js — profile templates and effective-restriction resolution.
//
// Front door for "what does this user's profile restrict".
//
// strictness.js is GONE (2026-07-28). No community has had strictness levels
// since the Jain and BAPS migrations; what survived was recognition of the
// old level words so a habit phrase ("make me strict") reached an explainer
// rather than confused routing. Those phrases now open the customize picker
// instead — which is what they actually mean today — so the explainer, the
// level words and the overlay_strictness column are all retired together.
// ============================================

import { CATEGORIES, TAGS, allTriggersForCategory, ancestorsOf } from './watchlist.js';

// base_diet → the watchlist categories it expands to. Vegetarian is the
// default lens (its animal-derived flags); vegan is the superset; eggetarian
// eats eggs so it's just the vegetarian flags (egg lives in the eggless
// category, which eggetarian does NOT get); non_vegetarian adds no base flags.
// vegetarian/vegan's chains are GENERATED from CATEGORIES.vegan.extends
// (watchlist.js) rather than hand-typed, so this can't drift from the single
// declared hierarchy — each ancestor still gets its OWN restriction entry
// below (addCategory), which is what drives the "Vegetarian, Eggless, Vegan"
// receipt line. eggetarian/non_vegetarian aren't part of that graph (no
// watchlist category of their own) and stay hand-written.
//
// vegetarian is NOT ancestorsOf('vegetarian'), and the distinction is the
// whole point (2026-08-12). The watchlist CATEGORY called 'vegetarian' means
// "no animal flesh" — meat, fish, gelatin, rennet. The DIET people mean when
// they say vegetarian, in this app's market, also means no egg. Egg lives in
// its own 'eggless' category so that EGGETARIAN can take the flesh-free base
// without it, which is exactly what eggetarian is: vegetarian, plus eggs.
//
// Before this, both base diets resolved to ['vegetarian'] and were therefore
// IDENTICAL: someone who picked Vegetarian in the diet picker got ✅ on a
// biscuit containing egg solids, and the picker's own Vegetarian/Eggetarian
// choice changed nothing. The comment below has said "egg lives in the
// eggless category, which eggetarian does NOT get" since it was written — the
// code just never gave it to vegetarian either.
//
// Deliberately hand-written rather than added to CATEGORIES.vegetarian's
// `extends`: putting eggless in the category graph would drag it into
// eggetarian too (which resolves through the same category) and break the one
// thing that separates them.
const BASE_DIET_CATEGORIES = {
  vegetarian: [...ancestorsOf('vegetarian'), 'eggless'],
  eggetarian: ['vegetarian'],
  vegan: ancestorsOf('vegan'),
  non_vegetarian: [],
};

// DISPLAY label for base diets that have no watchlist category of their own.
// eggetarian expands to the 'vegetarian' category (correct for matching — an
// eggetarian avoids the same animal-derived ingredients, egg just lives in
// the separate 'eggless' category they don't get), but the label was read
// straight off that category, so profileLabel — and every receipt line built
// from it — called an eggetarian user "Vegetarian" (live bug 2026-07-27:
// "Suitable for your Vegetarian diet" for a user whose diet is Eggetarian).
// Only affects the label; the restrictions/matching side is untouched.
//
// vegetarian and vegan added 2026-08-12, alongside vegetarian gaining
// 'eggless'. A base diet expands to SEVERAL categories but the user picked ONE
// thing, so all of them render as that one name and the existing Set dedupes
// them. Without this a vegetarian's profile read "Vegetarian, Eggless" — true,
// redundant, and it invites "wait, are those different?".
//
// The graph-based collapsing below cannot do this job: eggless is deliberately
// NOT an ancestor of vegetarian (that would drag it into eggetarian too), so
// there is no `extends` edge for it to follow.
const BASE_DIET_DISPLAY_LABEL = {
  vegetarian: 'Vegetarian',
  eggetarian: 'Eggetarian',
  vegan: 'Vegan',
};

// The confirmed_profiles entries that represent a DIET IDENTITY the user
// actually picked, as opposed to an allergy/lifestyle entry ('peanut',
// 'gluten_free') that lives in the same array. pending-registry.js imports
// this to replace the old identity on a diet switch; hasConfirmedDiet below
// is the read-side use.
export const DIET_IDENTITY_KEYS = ['vegetarian', 'eggetarian', 'vegan', 'non_vegetarian'];

// Did this user ever actually TELL us their diet?
//
// `base_diet` cannot answer this: its DB default is 'vegetarian' for every
// user, picked or not (migration 007). So a user who only ever confirmed a
// peanut allergy still carries base_diet='vegetarian', and effectiveRestrictions
// expands it into real vegetarian restrictions — protective, and correct to
// keep, but NOT something they said about themselves. Rendering it as an
// identity produced "_Suitable for your Vegetarian diet_" and
// "🔍 Checked as: Vegetarian · no peanut" for someone who never claimed to be
// vegetarian (found 2026-07-28) — the exact "a default silently becomes a
// claim" failure disclosure mode exists to prevent, leaking back in the
// moment any OTHER confirmation lands.
//
// A pick is evidenced by an overlay (Jain/Swaminarayan/Halal all set one) or
// by a diet identity in confirmed_profiles — the two things every diet write
// path produces (pending-registry.js's resolveDietPick / applyDietSwitch).
export function hasConfirmedDiet(user) {
  if (!user) return false;
  if (user.religious_overlay) return true;
  const confirmed = Array.isArray(user.confirmed_profiles) ? user.confirmed_profiles : [];
  return confirmed.some((c) => DIET_IDENTITY_KEYS.includes(c));
}

// religious_overlay → the binary watchlist category it maps to. jain and
// swaminarayan (BAPS) both resolve through the same watchlist evaluator as
// everyone else — CATEGORIES.jain/CATEGORIES.baps each carry their own
// variancePoints/discriminators/triggers directly now (no shared 'nong'
// parent — retired 2026-07-23, see watchlist.js). 'nong' and 'satvik' are
// LEGACY overlay values only — no picker or ask can produce them anymore,
// but existing users already stored with either value must keep resolving
// (no DB migration for this), so both remap to 'baps' here.
const OVERLAY_CATEGORY = {
  jain: 'jain',
  swaminarayan: 'baps',
  nong: 'baps',
  satvik: 'baps',
};

// The watchlist category id a user's overlay resolves to (or null for no
// overlay/no matching category) — the single source of truth every variance-
// point-aware module (variance-ask.js, edit-parser.js) resolves through,
// instead of each hardcoding its own overlay→category logic or, worse,
// hardcoding 'jain' specifically and missing every other overlay that also
// carries variance points (BAPS). Mirrors the exact overlay-resolution
// logic effectiveRestrictions() already uses internally.
export function overlayCategoryFor(user) {
  const overlay = user?.religious_overlay;
  return overlay ? (OVERLAY_CATEGORY[overlay] || null) : null;
}

// May this tag be turned off for this user AT ALL? A user may switch off one
// of their OWN overlay's variance points (the ingredients that tradition
// genuinely varies on), or a rule THEY added themselves
// (restricted_ingredients). Everything else — gelatin, meat, egg, onion for a
// Jain user — is core to the profile they confirmed and has no override
// mechanism anywhere in the app, on purpose.
//
// Lives HERE rather than in profile-edit.js (where the rest of the edit logic
// sits) for one reason: effectiveRestrictions below has to apply the SAME
// rule when it resolves overrides, and profile-edit.js already imports from
// this file — defining it there and importing back would be a cycle.
// profile-edit.js re-exports it, so write-side callers still have one import
// site and there is still only one implementation.
export function canUnflag(user, tag) {
  const categoryId = overlayCategoryFor(user);
  if (categoryId && (CATEGORIES[categoryId]?.variancePoints || []).includes(tag)) return true;
  const restricted = Array.isArray(user?.restricted_ingredients) ? user.restricted_ingredients : [];
  if (restricted.some((r) => (typeof r === 'string' ? r : r?.tag) === tag)) return true;
  // peanut/tree_nut/sesame/soy/shellfish are each BOTH a tag id and a category
  // id, and a declared allergy is stored as the CATEGORY (2026-07-27). A plain
  // "remove peanut" names the tag, so it has to recognise the category form
  // too, or the user would be refused a rule they set themselves.
  const confirmed = Array.isArray(user?.confirmed_profiles) ? user.confirmed_profiles : [];
  return REMOVABLE_CATEGORIES.includes(tag) && confirmed.includes(tag);
}

// 'milk_solids' → 'Milk solids'. Underscores out, first letter up; nothing
// cleverer, because a tag id is already a deliberate short name and any
// further prettifying would just be guessing at words we didn't choose.
function humanizeTagId(id) {
  const words = String(id || '').replace(/_/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : words;
}

// effectiveRestrictions(user) → the `profile` contract consumed by
// verdict-eval.js evaluateVerdict:
//   { hasProfile, profileLabel, profileParts, restrictions, overrides }
//
// `strictness` was removed from this contract 2026-07-28 with strictness.js.
//
// Reads the pivot profile columns directly — migration 007 dropped the
// legacy community/strictness columns from BOTH staging and prod (verified
// 2026-07-24), so there's no cross-schema fallback to carry here anymore.
export function effectiveRestrictions(user) {
  const empty = { hasProfile: false, profileLabel: null, profileParts: [], restrictions: [], overrides: {} };
  if (!user) return empty;

  const overlay = user.religious_overlay;
  const baseDiet = user.base_diet ?? 'vegetarian';
  const confirmed = Array.isArray(user.confirmed_profiles) ? user.confirmed_profiles : [];
  const restrictedIngredients = Array.isArray(user.restricted_ingredients) ? user.restricted_ingredients : [];
  const overrideList = Array.isArray(user.ingredient_overrides) ? user.ingredient_overrides : [];
  // Count of the user's OWN personal customizations — ingredients they added
  // beyond their base diet/overlay template (restricted_ingredients) plus
  // any allow/block override — as distinct from restrictions inherited from
  // the diet/overlay template itself. Drives the "N ingredients customized
  // to you" receipt line (verdict.js) — only meaningful once hasProfile.

  // No active confirmation of ANY kind → disclosure mode. base_diet defaults
  // to 'vegetarian' in the DB for everyone, so it is NOT a confirmation signal
  // on its own; the vegetarian default still applies as the disclosure veg
  // call (verdict-eval.js), just not as a full verdict-mode restriction.
  const hasConfirmation =
    confirmed.length > 0 || !!overlay || restrictedIngredients.length > 0 || overrideList.length > 0;
  if (!hasConfirmation) return empty;

  const restrictions = [];
  const advisoryWarn = readAdvisoryWarn(user);
  // `fromConfirmed` — true only for a category reached through
  // confirmed_profiles (an allergy the user declared). A base-diet or overlay
  // category is always added FIRST (below), so when the same id arrives both
  // ways the diet's 'block' entry wins the dedupe: a diet is never loosened.
  const addCategory = (catId, fromConfirmed = false) => {
    const cat = CATEGORIES[catId];
    if (!cat || restrictions.some((r) => r.category === catId)) return;
    // allTriggersForCategory (not the direct triggersForCategory) so a
    // single-category confirm correctly inherits everything any ANCESTOR
    // category restricts too (e.g. a future 'vegan' entry in
    // confirmed_profiles inheriting vegetarian+eggless's triggers),
    // without needing its own ancestor-array expansion the way
    // BASE_DIET_CATEGORIES gets above.
    const triggers = allTriggersForCategory(catId);
    // The "may contain" setting (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md)
    // lives ON the restriction, not beside it: everything that stores or
    // compares `restrictions` — the explain-more snapshot, the verdict-cache
    // fingerprint, isRestricted — then carries it without having to know it
    // exists. 'block' is today's behaviour byte-for-byte; 'warn' only drops
    // this category's own cross_contamination:* tags from what makes it ❌,
    // and the evaluator reports them as ⚠️ instead.
    const advisoryTags = triggers.filter(isAdvisoryTag);
    const warn = fromConfirmed && advisoryTags.length > 0 && isAskableAllergy(catId)
      && advisoryWarn[`category:${catId}`] !== undefined;
    restrictions.push({
      category: catId, label: cat.label,
      violatingTags: warn ? triggers.filter((t) => !isAdvisoryTag(t)) : triggers,
      advisoryTags, advisoryMode: warn ? 'warn' : 'block',
    });
  };
  const addTag = (tag) => {
    if (!tag || !TAGS[tag] || restrictions.some((r) => r.violatingTags.includes(tag))) return;
    // A tag flagged via free text ("allergic to peanut") never went through
    // the category picker, so it has no CATEGORIES entry of its own to pull
    // a label from by default — but for the common case where the tag id
    // also happens to be a CATEGORIES key (peanut, sesame, tree_nut, soy,
    // shellfish, ...), reuse that category's real display label ("Peanut
    // allergy") instead of the bare tag id ("peanut"). Bare id stays the
    // fallback for tags with no matching category. Fixes profileLabel/
    // deciding.violates reading as lowercase raw ids ("Vegetarian, peanut,
    // sesame" / a verdict bullet "Not peanut") — found 2026-07-25 live-
    // testing the verdict reformat.
    // Humanised, not the raw tag id (2026-07-27). The fallback used to be
    // TAGS[tag].id verbatim, so a personal rule rendered as "garlic" beside
    // properly-cased category labels ("Vegetarian, garlic") and an
    // underscored id rendered as "milk_solids" — visible in the profile
    // view, the scan_history snapshot and anywhere else profileLabel is
    // shown. Display only: `category` stays `tag:<id>`, so nothing that
    // MATCHES on a rule id is affected, including the verdict cache
    // fingerprint (which keys on category, not label).
    const label = CATEGORIES[tag]?.label || humanizeTagId(TAGS[tag].id);
    restrictions.push({ category: `tag:${tag}`, label, violatingTags: [tag], advisoryTags: [], advisoryMode: 'block' });
  };

  // An 'allow' override only counts if this user is actually entitled to
  // hold it (canUnflag). Enforcing the permission rule ONLY at write time
  // meant an override could outlive the profile that authorized it: a BAPS
  // user taps "It's fine for me" on onion (a documented BAPS variance point),
  // later switches to Jain, and the stale override kept clearing onion on
  // every scan, through a path canUnflag itself refuses, with no way to see or
  // undo it (verified 2026-07-27).
  //
  // CAVEAT on that worked example (B34, 2026-09-17): onion became a Jain
  // variance point in 78a4a3b (2026-08-13) and the owner has confirmed it
  // stays that way. So a Jain user IS entitled to an onion override, and this
  // guard no longer strips it — the example above no longer describes live
  // behaviour. The GUARD itself is untouched and still does its job for any
  // tag the target profile does not entitle; only its illustration went
  // stale. Do not "fix" the example by re-locking onion. Checked here rather than in verdict-eval.js because this is
  // the one place that has the whole user; every consumer (verdict, "why",
  // the profile view, the verdict-cache fingerprint) then sees the same
  // corrected set instead of each re-deriving it.
  const overrides = {};
  for (const o of overrideList) {
    if (!o?.tag) continue;
    if (o.action === 'block') { overrides[o.tag] = 'block'; continue; }
    if (o.action === 'allow' && canUnflag(user, o.tag)) overrides[o.tag] = 'allow';
  }

  for (const c of (BASE_DIET_CATEGORIES[baseDiet] || [])) addCategory(c);
  if (overlay && OVERLAY_CATEGORY[overlay]) addCategory(OVERLAY_CATEGORY[overlay]);
  for (const c of confirmed) addCategory(c, true);
  // Skip a restricted_ingredients tag the user has since overridden to
  // 'allow' (unflagged) — verdict-eval.js already excludes it from the
  // actual safety check, but profileLabel/restrictions used to list it
  // anyway. Live bug: "Done — peanut unflagged" immediately followed by
  // "I checked this based on your preferences: ... Peanut allergy" in the
  // very same reissued verdict — the override wasn't respected here even
  // though it was respected by the check itself.
  for (const ri of restrictedIngredients) {
    const tag = typeof ri === 'string' ? ri : ri?.tag;
    if (tag && overrides[tag] === 'allow') continue;
    addTag(tag);
  }
  for (const [tag, action] of Object.entries(overrides)) if (action === 'block') addTag(tag);

  // Display collapsing (2026-07-25 fix): a Vegan pick writes THREE separate
  // restriction entries (vegetarian/eggless/vegan, each with its own
  // violatingTags — see BASE_DIET_CATEGORIES above, this part is
  // intentional and unchanged) but a user who picked "Vegan" doesn't want
  // to see "Vegetarian, Eggless, Vegan" — they picked one thing. Drop any
  // restriction whose category is a strict ANCESTOR of another restriction
  // present (per CATEGORIES' extends graph) — vegan's presence subsumes
  // vegetarian/eggless for display purposes only; the underlying
  // restrictions array (verdict matching) is untouched.
  const catIds = restrictions.map((r) => r.category);
  const isSubsumedByAnother = (catId) =>
    catIds.some((other) => other !== catId && ancestorsOf(other).includes(catId));
  // Substitute the user's real diet name for the category it expands to —
  // see BASE_DIET_DISPLAY_LABEL above (eggetarian showing as "Vegetarian").
  const dietLabelOverride = BASE_DIET_DISPLAY_LABEL[baseDiet] || null;
  const baseDietCats = new Set(BASE_DIET_CATEGORIES[baseDiet] || []);
  const displayLabel = (r) =>
    dietLabelOverride && baseDietCats.has(r.category) ? dietLabelOverride : r.label;
  const shownRestrictions = restrictions.filter((r) => !isSubsumedByAnother(r.category));
  const labelParts = [...new Set(shownRestrictions.map(displayLabel))];
  const profileLabel = labelParts.length ? labelParts.join(', ') : null;

  // profileParts — the same list, but tagged with what KIND of thing each
  // entry is, so a renderer can say "Vegetarian · no peanut" instead of
  // listing an identity and an avoidance in one undifferentiated run
  // ("Vegetarian, Peanut allergy"). Only the classification lives here;
  // the wording is verdict.js's business.
  //
  // The split is who PUT the restriction there, which is knowable only at
  // this point: a category reached through the user's base diet or their
  // overlay is an IDENTITY they chose ("I'm Vegetarian", "I'm Jain").
  // Anything else — a confirmed allergy, a category ask, a personal
  // ingredient rule, a block override — is something they asked to AVOID.
  // Deriving it downstream from the label text would be guesswork, and
  // "no Vegetarian" is exactly the failure that invites.
  //
  // THIRD KIND: 'default' (2026-07-28) — a base-diet category the user never
  // picked, reached only through base_diet's DB default (hasConfirmedDiet
  // above). It is neither: calling it an identity states something they
  // never said, and calling it an avoidance renders as "no vegetarian" —
  // both were tried live and both are wrong. It gets its own kind so
  // verdict.js can phrase it as a fact about the FOOD ("_Not vegetarian_",
  // disclosure mode's existing wording) rather than a claim about the
  // person, and mark it "(assumed)" in the receipt line so the assumption is
  // visible and correctable.
  //
  // The RESTRICTIONS are deliberately untouched by this — those rules still
  // apply in full. Removing them would flip a live user's gelatin verdict
  // from ❌ to ✅, which is a safety regression, not a fix. Only the wording
  // changes here.
  //
  // profileLabel is deliberately unchanged and still the full flat string:
  // the profile view, the "why" snapshot and the verdict's own diet line all
  // consume it, and a complete list reads as more trustworthy than one that
  // quietly drops entries (2026-07-26 call, reopened and upheld).
  const overlayCat = overlay ? OVERLAY_CATEGORY[overlay] : null;
  const identityCats = new Set([...baseDietCats, ...(overlayCat ? [overlayCat] : [])]);
  const dietConfirmed = hasConfirmedDiet(user);
  const seenPart = new Set();
  const profileParts = [];
  for (const r of shownRestrictions) {
    const label = displayLabel(r);
    if (seenPart.has(label)) continue;
    seenPart.add(label);
    const kind = identityCats.has(r.category)
      ? (dietConfirmed ? 'identity' : 'default')
      : 'avoid';
    profileParts.push({ label, kind });
  }

  return { hasProfile: true, profileLabel, profileParts, restrictions, overrides };
}

// The categories that can ONLY ever mean "the user confirmed a real
// allergy" — never a side-effect of picking a base diet or overlay. Egg
// (2026-07-24) reclassified eggless/dairy_free's underlying TAGS to
// TIERS.ALLERGY, which means a vegan's ordinary restriction chain now
// carries allergy-tier tags too (egg, milk_solids, ...) even though they
// never confirmed an actual egg/dairy allergy — so this deliberately does
// NOT check "any allergy-tier tag in profile.restrictions" (that would
// wrongly count every vegan as already covered). It checks the categories
// themselves: peanut/tree_nut/sesame/soy/shellfish/gluten_free are never
// silently pulled in by BASE_DIET_CATEGORIES or any overlay — they only
// ever land in confirmed_profiles/restricted_ingredients via an explicit
// allergy ask or edit, so their presence is an unambiguous signal.
// 'egg' joined 2026-07-27 — it is a tag id AND a category id like the five
// above, so promoteToCategoryRule stores a declared egg allergy as the
// CATEGORY, which is what reaches cross_contamination:egg. Before that, "may
// contain egg" came back SAFE for a declared egg allergy.
export const ALLERGY_ONLY_CATEGORIES = ['peanut', 'tree_nut', 'sesame', 'soy', 'shellfish', 'egg', 'gluten_free'];

// Categories that only ever land in confirmed_profiles by an EXPLICIT user act
// — an allergy ask, or a typed declaration — never as a side effect of picking
// a diet identity. Those are the user's OWN rules, so they're theirs to
// remove. Diet identities (vegetarian/vegan/eggetarian/non_vegetarian, and the
// 'eggless' a Vegan pick drags in) are deliberately absent: changing one is
// "change my diet", not an ingredient rule.
export const REMOVABLE_CATEGORIES = [...ALLERGY_ONLY_CATEGORIES, 'dairy_free'];

// ── "May contain" setting (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md) ─────────
// A user with a declared allergy may choose to have "may contain X" /
// shared-facility lines shown as a ⚠️ warning instead of a ❌. Stored per
// rule in users.rule_advisory_warn (migration 031): { 'category:peanut':
// '<ISO time chosen>' }. A missing key is strict — the default.
//
// Lives here, not in profile-edit.js, for the same reason canUnflag does:
// effectiveRestrictions has to read it, and profile-edit.js imports this
// file. profile-edit.js re-exports these.
export const ADVISORY_WARN_FIELD = 'rule_advisory_warn';

const ADVISORY_TAG_PREFIX = 'cross_contamination:';
export function isAdvisoryTag(tagId) {
  return typeof tagId === 'string' && tagId.startsWith(ADVISORY_TAG_PREFIX);
}

// The ONE definition of which rules may be loosened this way: an allergy the
// user declared themselves. dairy_free counts — it only reaches
// confirmed_profiles by an explicit act (a Vegan pick doesn't write it). Diets
// never do (decision 7), and neither does anything outside this list.
export function isAskableAllergy(catId) {
  return ALLERGY_ONLY_CATEGORIES.includes(catId) || catId === 'dairy_free';
}

// The stored map, sanitized. Anything malformed — null, an array, a missing
// column, a key that isn't 'category:<askable id>' — reads as strict. A bad
// value can only ever fail toward ❌.
export function readAdvisoryWarn(user) {
  const raw = user?.[ADVISORY_WARN_FIELD];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, when] of Object.entries(raw)) {
    if (typeof key !== 'string' || !key.startsWith('category:')) continue;
    if (!isAskableAllergy(key.slice('category:'.length))) continue;
    if (typeof when !== 'string' || !when) continue;
    out[key] = when;
  }
  return out;
}

// Every tag this user's DIET already makes a ❌ — base diet, overlay, or a
// diet identity they confirmed. An explicit "is this a diet" test rather than
// "everything minus the allergies", so a new allergy category can never be
// mistaken for a diet by omission. Used by the "may contain" question to skip
// an allergy whose may-contain line the diet already blocks (egg for a
// vegetarian): asking would change nothing.
export function dietBlockedTags(user) {
  const profile = effectiveRestrictions(user);
  const baseDiet = user?.base_diet ?? 'vegetarian';
  const overlayCat = overlayCategoryFor(user);
  const dietCats = new Set([
    ...(BASE_DIET_CATEGORIES[baseDiet] || []),
    ...(overlayCat ? [overlayCat] : []),
    ...DIET_IDENTITY_KEYS,
    'eggless',
  ]);
  const out = new Set();
  for (const r of profile.restrictions) {
    if (!dietCats.has(r.category) || isAskableAllergy(r.category)) continue;
    for (const t of r.violatingTags || []) out.add(t);
  }
  return out;
}

// Has this user EVER explicitly confirmed a real allergy (as opposed to a
// lifestyle/religious diet whose restrictions happen to overlap allergy-tier
// ingredients)? Drives the one-time "got allergies?" receipt hint
// (rebuild-food.js) — must stay false for a vegan/vegetarian with zero
// confirmed allergies, or they'd never see the invite.
export function hasConfirmedAllergy(user) {
  const confirmed = Array.isArray(user?.confirmed_profiles) ? user.confirmed_profiles : [];
  if (confirmed.some((c) => ALLERGY_ONLY_CATEGORIES.includes(c))) return true;

  const restricted = Array.isArray(user?.restricted_ingredients) ? user.restricted_ingredients : [];
  return restricted.some((r) => {
    const tag = typeof r === 'string' ? r : r?.tag;
    const t = TAGS[tag];
    return !!t && t.category.some((c) => ALLERGY_ONLY_CATEGORIES.includes(c));
  });
}
