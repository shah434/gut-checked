// ============================================
// profile-view.js — "my profile" command (P1-51, docs/PRD.md F5).
//
// Pure text builder: effectiveRestrictions(user) + ingredient_overrides +
// restricted_ingredients → the fixed-anatomy profile message. Template
// restrictions (what the user's diet/tradition says) and personal deltas
// (what THEY customized) are always shown separately — in a religious
// context, blurring what the tradition says vs. what the user personalized
// is the one thing this view must never do.
//
// The view is deliberately read-only for now — it ends with a pointer to
// the edit paths that already exist (conversational "change my diet",
// tap-based overrides on the next scan, the self-serve picker) rather than
// promising an edit command that doesn't exist yet (P1-52's full
// conversational-edit parser and reset flow are separate, unbuilt work).
// ============================================

import { effectiveRestrictions, overlayCategoryFor, hasConfirmedDiet } from './profiles.js';
import { CATEGORIES, TAGS, TIERS } from './watchlist.js';
import { isRestricted } from './profile-edit.js';
import {
  confirmedRemovableCategories, categoryRuleId, parseRuleId, ruleLabel, ruleAddedAt,
  planUnflag,
} from './profile-edit.js';

// Exported 2026-09-17 (B28): commands.js names the user's current diet in the
// "I haven't changed anything yet" reply, and a second copy of this map would
// drift from the profile card that users read it next to.
export const BASE_DIET_LABELS = {
  vegetarian: 'Vegetarian',
  vegan: 'Vegan',
  eggetarian: 'Eggetarian',
  non_vegetarian: 'Non-vegetarian',
};

const OVERLAY_LABELS = {
  jain: 'Jain',
  nong: 'No onion-garlic',
  swaminarayan: 'Swaminarayan',
  satvik: 'Satvik',
};

// Display title for a rule id in a picker row or a nudge — a category keeps
// its own already-capitalized label ("Gluten-free"), a tag gets humanized.
// Replaces humanizeTagCapitalized, which only ever spoke tags.
export function ruleTitle(rule) {
  const label = ruleLabel(rule);
  return parseRuleId(rule).kind === 'category'
    ? label
    : label.charAt(0).toUpperCase() + label.slice(1);
}

function formatDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// Pure — no I/O. Returns the full message text.
export function getProfileViewText(user) {
  const profile = effectiveRestrictions(user);

  if (!profile.hasProfile) {
    // Was "tell me what you follow — 'I'm vegan', 'I'm Jain'" — a promise
    // nothing in the app keeps. base_diet/religious_overlay are only ever
    // written by the picker taps and the "change my diet" repick flow
    // (rebuild-profile-update.js) — no free-text parser sets them (found
    // while wiring the receipt-line affordance, 2026-07-24). Points at
    // "change my diet" instead, which genuinely opens the picker.
    return `You haven't set a diet yet 📋

Just scan a label, or say "change my diet" to pick one — and I'll remember it for every check after that.`;
  }

  const baseDietLabel = BASE_DIET_LABELS[user?.base_diet] || null;
  const overlayLabel = OVERLAY_LABELS[user?.religious_overlay] || null;
  // A user who confirmed only an allergy still carries base_diet's DB default
  // ('vegetarian'), and this view read it straight off the column — so the
  // page they open to CHECK their settings stated a diet they never picked,
  // with no hint it was an assumption. Same fix as the verdict lines
  // (profiles.js hasConfirmedDiet): the rule still applies, it just stops
  // presenting itself as their answer.
  const dietConfirmed = hasConfirmedDiet(user);

  const headerLines = [];
  if (baseDietLabel && dietConfirmed) headerLines.push(`Diet: ${baseDietLabel}`);
  else if (baseDietLabel) headerLines.push(`Diet: not set yet — checking as ${baseDietLabel.toLowerCase()} for now`);
  if (overlayLabel) {
    // B50 (2026-09-17): the view listed only the user's OWN rules, so a Jain
    // profile said "10" while the remove picker on the same profile opened
    // with "(Showing 9 of 20 …)". Both numbers were right and they disagreed,
    // in one session. The tradition's rules ARE enforced — `potato starch` is
    // a ❌ on a profile whose view never mentioned potato — they were just
    // invisible here.
    //
    // A COUNT plus the first two, not the full list: ten more bullets under a
    // heading that says "Allergy & ingredients flagged" would read as ten
    // things the user set themselves, and 10.2.4 already showed the maximal
    // profile is long. The picker behind "Remove ingredient" shows them all.
    const traditionRules = removableRules({ ...user, restricted_ingredients: [] })
      .filter((rule) => parseRuleId(rule).kind !== 'category');
    const extra = traditionRules.length;
    headerLines.push(
      extra > 0
        ? `Tradition: ${overlayLabel} — ${extra} more rules (${traditionRules.slice(0, 2).map(ruleLabel).join(', ')} and ${extra - 2} others)`
        : `Tradition: ${overlayLabel}`
    );
  }
  if (!baseDietLabel && !overlayLabel && profile.profileLabel) {
    headerLines.push(`Diet: ${profile.profileLabel}`);
  }

  // 'allow' overrides are NOT listed (2026-07-27, Anish). The heading says
  // FLAGGED, and every "— allowed for you" bullet under it said the opposite
  // of the heading it sat beneath: a Jain user who'd exempted potato read
  // "Allergy & ingredients flagged: … potato — allowed for you". This list is
  // now exactly one thing — what I will flag — and an ingredient that isn't
  // flagged simply isn't on it.
  //
  // Trade-off, deliberately accepted: an exempted ingredient is now invisible
  // here. The removal picker already excluded it (an allow isn't a rule to
  // remove), so the only way back is to say "flag potato" again, which works.

  // Whole categories the user confirmed ("Gluten-free", "Dairy-free", a
  // tapped allergy). These are enforced on every scan but appeared NOWHERE in
  // this view until now — a user who tapped "Gluten-free" was shown
  // `Allergy / Ingredient flagged: none set` while gluten was in fact being
  // flagged (verified 2026-07-27). These carry a date now too (migration 017):
  // confirmed_profiles itself still has no room for a timestamp, so ruleAddedAt
  // reads the rule_added_at map — which matters most exactly here, since a
  // DECLARED ALLERGY is stored as its category, so peanut/sesame/soy were the
  // rules a user was least able to date.
  // A declared allergy the user chose to be WARNED about on "may contain"
  // lines (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md) says so here — this is
  // the page someone opens to check what they set. Read off the restriction
  // itself, the same thing the verdict obeys. Strict is the default and gets
  // no label.
  const warnOnlyCats = new Set(profile.restrictions
    .filter((r) => r.advisoryMode === 'warn').map((r) => r.category));
  // A note, not part of the name, and with no date of its own: the added-on
  // date already follows every line, and a second one read as a bug
  // ("Soy allergy (… since Sep 24) (Sep 24)", 2026-09-24). When they chose
  // it stays in users.rule_advisory_warn.
  const categoryRules = confirmedRemovableCategories(user)
    .map((catId) => ({
      text: CATEGORIES[catId].label,
      note: warnOnlyCats.has(catId) ? 'warn only for "may contain"' : null,
      date: formatDate(ruleAddedAt(user, categoryRuleId(catId))),
    }));

  // Live bug: "my allergies" kept listing peanut/sesame as flagged even
  // after unflagging them — unflagging only adds an 'allow' override, it
  // never removes the restricted_ingredients entry itself (same root cause
  // just fixed in profiles.js's profileLabel). A tag currently overridden
  // to 'allow' is no longer an active restriction, so it belongs ONLY in
  // "Your own rules" (as an explicit allow), not also under "Allergies"/
  // the generic flagged list.
  const allowedTags = new Set(Object.entries(profile.overrides)
    .filter(([, action]) => action === 'allow').map(([tag]) => tag));
  const restricted = Array.isArray(user?.restricted_ingredients) ? user.restricted_ingredients : [];
  // Same de-duplication as removableRules: a tag that is ALSO listed as a
  // confirmed category above gets one line, not two.
  const shownAsCategory = new Set(confirmedRemovableCategories(user));
  const flagged = restricted.filter(
    (r) => r?.tag && !allowedTags.has(r.tag) && !shownAsCategory.has(r.tag)
  );

  // Allergy-tier flags get their own labeled line — same underlying
  // restricted_ingredients data as everything else, just surfaced the way
  // a user actually asks about it ("my allergies") rather than buried in
  // the generic rules list.
  const allergyRules = flagged
    .filter((r) => TAGS[r.tag]?.tier === TIERS.ALLERGY)
    .map((r) => ({ text: ruleTitle(r.tag), date: formatDate(r.confirmed_at) }));

  const flaggedRules = flagged
    .filter((r) => TAGS[r.tag]?.tier !== TIERS.ALLERGY)
    .map((r) => ({ text: ruleTitle(r.tag), date: formatDate(r.confirmed_at) }));

  // One combined section (2026-07-26 fix) — a separate "Your own rules"
  // heading right below the flagged list read as two competing lists of the
  // same kind of thing and confused users.
  const entries = [...categoryRules, ...allergyRules, ...flaggedRules];

  // Dates are ALL-OR-NOTHING (2026-07-27). Live: a real profile rendered
  // "Gluten-free / Sesame allergy / Dairy-free / Egg allergy" bare and
  // "Peanut allergy (Jul 27) / Soy allergy (Jul 27) / whey casein (Jul 27)"
  // dated, which reads as a bug in the dates. It isn't — it's data vintage.
  // `rule_added_at` (migration 017) only started being written when the last
  // hand-rolled confirmed_profiles writers moved to planConfirmCategory, so
  // every rule confirmed before that has no date and never can: the column it
  // would have come from doesn't exist. Inventing one would be a lie about
  // when the user set a safety rule. Showing a mixed list is worse than
  // showing none, so a single undated rule suppresses the whole column, and
  // it comes back on its own as older rules are removed and re-added.
  const allDated = entries.length > 0 && entries.every((e) => e.date);
  const allRuleLines = entries.map(
    (e) => `• ${e.text}${allDated ? ` (${e.date})` : ''}${e.note ? ` — ${e.note}` : ''}`
  );

  const bodyParts = [headerLines.join('\n')];
  bodyParts.push(
    allRuleLines.length
      ? `Allergy & ingredients flagged:\n${allRuleLines.join('\n')}`
      : `Allergy & ingredients flagged: none set`
  );
  bodyParts.push(`City: ${user?.city || 'not set'}`);

  return bodyParts.join('\n\n');
}

// ── Quick-edit surface (P1-52 path 2, docs/PRD.md F5) ──────────────────────
// The profile view is supposed to be the edit surface's FRONT DOOR, but it
// shipped as a window: its only stated edit path was "just tell me" — i.e.
// typing. That fails the product's own design premise (tap-first; most
// users never type), so the one screen a non-typer opens to see their
// profile gave them no way to change it. These two buttons close that loop.
export const PROFILE_EDIT_BUTTONS = [
  { id: 'profile_remove_rule', title: 'Remove ingredient' },
  { id: 'profile_change_diet', title: 'Change my diet' },
];

// The tags this user is allowed to stop flagging, that are CURRENTLY being
// flagged. Deliberately the same permission set canUnflag() (edit-parser.js)
// enforces for the conversational path — one rule, three entry points
// (typed edit, contextual ask, this picker), so a tap can never do something
// typing wouldn't be allowed to:
//   - their own restricted_ingredients (they added it, they can remove it)
//   - their overlay's variance points (jain: potato/root veg/…; baps:
//     onion/garlic) — the ingredients that tradition genuinely varies on
// Anything else (gelatin, meat, egg, onion for a Jain user) has no override
// mechanism anywhere in the app on purpose, so it never appears here.
export function removableRules(user) {
  // Sanitized overrides again — an 'allow' the user isn't entitled to hold
  // isn't in force, so the rule it shadows is still removable.
  const allowed = new Set(Object.entries(effectiveRestrictions(user).overrides)
    .filter(([, action]) => action === 'allow').map(([tag]) => tag));

  const categoryId = overlayCategoryFor(user);
  const variancePoints = categoryId ? (CATEGORIES[categoryId]?.variancePoints || []) : [];

  const restricted = Array.isArray(user?.restricted_ingredients) ? user.restricted_ingredients : [];
  const personal = restricted.map((r) => (typeof r === 'string' ? r : r?.tag)).filter(Boolean);

  // Currently-flagged only — a tag already overridden to 'allow' isn't a
  // rule anymore, so offering to "remove" it would be a no-op that reads
  // like a bug.
  // A confirmed category is listed below in its own right; a legacy personal
  // entry for the same id (peanut/sesame/soy/tree_nut/shellfish are each both
  // a tag id and a category id) must not produce a second, duplicate row.
  const asCategories = new Set(confirmedRemovableCategories(user));
  const tagRules = [...new Set([...personal, ...variancePoints])]
    .filter((tag) => TAGS[tag] && !allowed.has(tag) && !asCategories.has(tag))
    // B35 (2026-09-17) — and it must be ACTUALLY FLAGGED, not merely
    // flaggable. `variancePoints` includes opt-in tags that are OFF by default
    // (leafy_veg is `optIn: ['jain']`), and the `allowed` filter above only
    // drops tags explicitly overridden to 'allow' — a tag that was never
    // turned on has no override, so it was offered anyway.
    //
    // Live: a Jain user's picker listed "Leafy veg"; typing it answered
    // "Done — leafy veg unflagged. ✏️" and the next picker showed the same
    // count with Leafy veg still in it, two pickers running. The app reported
    // success for a removal that could not happen, because there was nothing
    // to remove.
    //
    // isRestricted is the one definition of "is this on" (profile-edit.js) and
    // is what the verdict itself asks, so the picker can no longer disagree
    // with the scan. The comment above already promised "currently-flagged
    // only"; this is what makes it true.
    .filter((tag) => isRestricted(user, tag));

  // Confirmed categories are rules the user set too, and were removable by
  // no path at all before 2026-07-27 — not the pickers, not a typed edit.
  //
  // Categories FIRST (2026-07-27): a declared allergy is stored as its
  // category, and WhatsApp caps the list at 10 rows. With tags first, a Jain
  // user's six variance points pushed Peanut/Soy/Egg off the bottom of the
  // list — hiding exactly the rules people most want to manage behind
  // potato and yeast.
  return [...confirmedRemovableCategories(user).map(categoryRuleId), ...tagRules];
}

// WhatsApp's hard cap on interactive list rows. Anything past this is not
// merely ugly — it is INVISIBLE (sendList slices), so the builders below have
// to know about it rather than discovering it at send time (live bug,
// 2026-07-27: an 11th rule was silently unreachable, and the plain-text
// fallback listed all 11, so the two renderings disagreed about what existed).
const WA_LIST_MAX_ROWS = 10;

// Sentinel row ids. Deliberately not parseable as rule ids (no bare tag or
// `category:` prefix ever looks like this), so resolveRuleRemovePick can tell
// an action row from a rule row without a second field in the pending record.
export const CLEAR_ALLERGIES_ROW_ID = '__clear_allergies__';
export const DONE_ROW_ID = '__done__';

// Only worth its own row when there's a real bulk to clear — with one or two
// allergies, tapping them is the same number of taps and needs no confirm.
const CLEAR_ALL_MIN_RULES = 3;

// Why this rule can't come all the way off, if it can't. planUnflag is the one
// definition of what removing a rule DOES, so the picker asks it rather than
// re-deriving the answer (live: a vegetarian tapped "Shellfish" from a list
// headed "Which ingredient should I stop applying for you?" and was told the
// rule stays, because shellfish is in the vegetarian template — the offer was
// one the app could not honour). Runs per row against the CURRENT user, so it
// can never drift from what the tap will actually do.
function rowCaveat(user, rule) {
  const { stillFlagged, refused } = planUnflag(user, rule);
  const entry = stillFlagged[0] || refused[0];
  if (!entry) return null;
  const held = entry.heldBy ? `your ${entry.heldBy} rules` : 'your diet';
  return refused[0]
    ? `Can't turn off — part of ${held}`.slice(0, 72)
    : `Also part of ${held} — I'd still flag it`.slice(0, 72);
}

// Shared builder for both removal pickers. Returns `tags` alongside `rows` in
// the SAME order so the caller stores it as pending.choices and the reply
// resolves against THIS list, not a recomputed one (same discipline as
// category_pick).
//
// Row ids are the RULE IDS themselves, not row numbers (2026-07-27). A list
// tap sends the row id back as text, so a rule-id row id makes the reply
// self-describing: no index arithmetic, nothing to keep in step with the
// stored order, and no bare digit that a stale pending could reinterpret
// weeks later. It also means the typed reply and the tapped reply are the
// same token.
function buildRulePicker(user, rules, body, { offerClearAll = false, offerDone = false } = {}) {
  const extraRows = (offerClearAll ? 1 : 0) + (offerDone ? 1 : 0);
  const capacity = WA_LIST_MAX_ROWS - extraRows;
  const shown = rules.slice(0, capacity);
  const hidden = rules.length - shown.length;

  const rows = shown.map((rule) => {
    const description = rowCaveat(user, rule);
    return { id: rule, title: ruleTitle(rule), ...(description ? { description } : {}) };
  });
  if (offerClearAll) {
    rows.push({
      id: CLEAR_ALLERGIES_ROW_ID,
      title: 'Clear all of these',
      description: 'Turn off every rule listed here at once',
    });
  }
  if (offerDone) {
    rows.push({ id: DONE_ROW_ID, title: "Done ✅", description: 'Leave the rest as they are' });
  }

  return {
    // Say so when the list is truncated. Silence here is what made the cap a
    // bug rather than a limit.
    body: hidden > 0
      ? `${body}\n\n(Showing ${shown.length} of ${rules.length} — remove a few and I'll show the rest.)`
      : body,
    buttonLabel: 'Pick one',
    rows,
    // Only what was actually SHOWN — a choice the user never saw must not be
    // resolvable by a typed name either.
    tags: shown,
  };
}

// The generic "Remove ingredient" picker — every removable rule, allergy tier
// or not. `offerDone` is set by the unprompted follow-up offer (the removal
// loop), where the user never asked a question and deserves a one-tap exit
// that also clears the pending; the picker they opened themselves doesn't
// need one, since leaving it alone is already the natural end.
export function buildRemovableRulesPicker(user, opts = {}) {
  const rules = removableRules(user);
  return buildRulePicker(
    user, rules, 'Which allergy or ingredient should I stop flagging for you?',
    {
      offerClearAll: rules.length >= CLEAR_ALL_MIN_RULES,
      offerDone: !!opts.offerDone,
    }
  );
}

// Same removable-tag set as buildRemovableRulesPicker, scoped to ALLERGY
// tier only — the list "change my allergies" shows, so a reply naming a
// religious/lifestyle rule (onion, potato) never appears in an allergy ask.
export function allergyRules(user) {
  return removableRules(user).filter((rule) => {
    const { kind, id } = parseRuleId(rule);
    // Every removable CATEGORY is an allergy/dietary declaration by
    // construction (REMOVABLE_CATEGORIES), so they all belong in the
    // allergy-scoped picker.
    return kind === 'category' || TAGS[id]?.tier === TIERS.ALLERGY;
  });
}

// buildAllergyRemovePicker was deleted 2026-07-27. "Change my allergies"
// showed an ALLERGY-TIER-ONLY list under a body that said
// "Which allergy/ingredient…" — so a Jain user asking to change their rules
// was shown their allergies and silently not shown potato, honey or any other
// ingredient rule they had. Two lists over the same data, differing only in a
// filter the user can't see, is the same taxonomy problem that killed the
// three-button profile split: peanut is both an allergy and an ingredient, so
// "which list is my rule in?" has no answer worth making anyone think about.
// Every entry point now opens buildRemovableRulesPicker. `allergyRules` stays
// — the typed "clear all my allergies" still means the allergy-tier subset.

// The plain-text rendering used when sendList fails. Names, not numbers —
// there are no row numbers anymore, and resolveRuleRemovePick matches a typed
// name against the same choices the list offered.
export function rulePickerFallbackText(picker) {
  const named = picker.rows
    .filter((r) => r.id !== CLEAR_ALLERGIES_ROW_ID && r.id !== DONE_ROW_ID)
    .map((r) => `• ${r.title}`)
    .join('\n');
  return `${picker.body}\n\n${named}\n\nJust reply with the name.`;
}
