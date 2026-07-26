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

import { effectiveRestrictions, overlayCategoryFor } from './profiles.js';
import { CATEGORIES, TAGS, TIERS } from './watchlist.js';

const BASE_DIET_LABELS = {
  vegetarian: 'Vegetarian',
  vegan: 'Vegan',
  eggetarian: 'Eggetarian',
  non_vegetarian: 'Non-vegetarian',
};

const OVERLAY_LABELS = {
  jain: 'Jain',
  nong: 'No onion-garlic',
  halal: 'Halal',
  swaminarayan: 'Swaminarayan',
  satvik: 'Satvik',
};

// How a personal rule was set, in plain English — matches the `source`
// values actually written by the two call sites that populate
// ingredient_overrides/restricted_ingredients today. Falls back to a
// generic phrase for anything else (defensive — new sources shouldn't
// need a onboarding.js/commands.js round-trip just to display correctly).
const SOURCE_LABELS = {
  variance_ask:        'you tapped "It\'s fine for me"',
  self_serve:          'you customized it',
  category_ask:        'you confirmed on a scan',
  conversational_edit: 'you told me',
};

function humanizeTag(tag) {
  return (tag || '').replace(/_/g, ' ');
}

export function humanizeTagCapitalized(tag) {
  const label = humanizeTag(tag);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function formatDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function describeSource(source) {
  return SOURCE_LABELS[source] || 'you told me';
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

  const headerLines = [];
  if (baseDietLabel) headerLines.push(`Diet: ${baseDietLabel}`);
  if (overlayLabel) headerLines.push(`Tradition: ${overlayLabel}`);
  if (!baseDietLabel && !overlayLabel && profile.profileLabel) {
    headerLines.push(`Diet: ${profile.profileLabel}`);
  }
  headerLines.push(`City: ${user?.city || 'not set'}`);

  // Personal rules: ingredient_overrides ('allow' entries — things the
  // template would flag but this user personally allows) and
  // restricted_ingredients (things THEY added on top of the template,
  // e.g. a lactose-only allergy pick). Both carry the same provenance
  // shape ({tag, source, confirmed_at}) at the two live call sites, so
  // one render path covers both.
  const overrides = Array.isArray(user?.ingredient_overrides) ? user.ingredient_overrides : [];
  const allowedRules = overrides
    .filter((o) => o?.tag && o?.action === 'allow')
    .map((o) => {
      const date = formatDate(o.confirmed_at);
      return `• ${humanizeTag(o.tag)} — allowed for you (${describeSource(o.source)}${date ? ` · ${date}` : ''})`;
    });

  // Live bug: "my allergies" kept listing peanut/sesame as flagged even
  // after unflagging them — unflagging only adds an 'allow' override, it
  // never removes the restricted_ingredients entry itself (same root cause
  // just fixed in profiles.js's profileLabel). A tag currently overridden
  // to 'allow' is no longer an active restriction, so it belongs ONLY in
  // "Your own rules" (as an explicit allow), not also under "Allergies"/
  // the generic flagged list.
  const allowedTags = new Set(overrides.filter((o) => o?.action === 'allow' && o?.tag).map((o) => o.tag));
  const restricted = Array.isArray(user?.restricted_ingredients) ? user.restricted_ingredients : [];
  const flagged = restricted.filter((r) => r?.tag && !allowedTags.has(r.tag));

  // Allergy-tier flags get their own labeled line — same underlying
  // restricted_ingredients data as everything else, just surfaced the way
  // a user actually asks about it ("my allergies") rather than buried in
  // the generic rules list.
  const allergyRules = flagged
    .filter((r) => TAGS[r.tag]?.tier === TIERS.ALLERGY)
    .map((r) => {
      const date = formatDate(r.confirmed_at);
      return `• ${humanizeTag(r.tag)} allergy (${describeSource(r.source)}${date ? ` · ${date}` : ''})`;
    });

  const flaggedRules = flagged
    .filter((r) => TAGS[r.tag]?.tier !== TIERS.ALLERGY)
    .map((r) => {
      const date = formatDate(r.confirmed_at);
      return `• ${humanizeTag(r.tag)} — flagged (${describeSource(r.source)}${date ? ` · ${date}` : ''})`;
    });

  const bodyParts = [headerLines.join('\n')];
  bodyParts.push(
    allergyRules.length
      ? `Allergy / Ingredient:\n${allergyRules.join('\n')}`
      : `Allergy / Ingredient: none set`
  );

  const otherLines = [...allowedRules, ...flaggedRules];
  if (otherLines.length) {
    bodyParts.push(`Your own rules:\n${otherLines.join('\n')}`);
  }
  bodyParts.push(
    `To change anything, just tell me — e.g. "change my diet or allergies"`
  );

  return bodyParts.join('\n\n');
}

// ── Quick-edit surface (P1-52 path 2, docs/PRD.md F5) ──────────────────────
// The profile view is supposed to be the edit surface's FRONT DOOR, but it
// shipped as a window: its only stated edit path was "just tell me" — i.e.
// typing. That fails the product's own design premise (tap-first; most
// users never type), so the one screen a non-typer opens to see their
// profile gave them no way to change it. These two buttons close that loop.
export const PROFILE_EDIT_BUTTONS = [
  { id: 'profile_remove_rule', title: 'Remove a rule' },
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
export function removableRuleTags(user) {
  const overrides = Array.isArray(user?.ingredient_overrides) ? user.ingredient_overrides : [];
  const allowed = new Set(
    overrides.filter((o) => o?.action === 'allow' && o?.tag).map((o) => o.tag)
  );

  const categoryId = overlayCategoryFor(user);
  const variancePoints = categoryId ? (CATEGORIES[categoryId]?.variancePoints || []) : [];

  const restricted = Array.isArray(user?.restricted_ingredients) ? user.restricted_ingredients : [];
  const personal = restricted.map((r) => (typeof r === 'string' ? r : r?.tag)).filter(Boolean);

  // Currently-flagged only — a tag already overridden to 'allow' isn't a
  // rule anymore, so offering to "remove" it would be a no-op that reads
  // like a bug.
  return [...new Set([...personal, ...variancePoints])]
    .filter((tag) => TAGS[tag] && !allowed.has(tag));
}

// List-message payload for the removable rules. Returns `tags` alongside
// `rows` in the SAME order so the caller stores it as pending.choices and
// the reply resolves against THIS list, not a recomputed one (same
// discipline as category_pick / jain_customize_pick).
// No description on these rows (matches buildAllergyRemovePicker) — just
// the capitalized name, nothing else underneath. Picking a row applies the
// removal directly, no extra confirmation step.
export function buildRemovableRulesPicker(user) {
  const tags = removableRuleTags(user);
  const rows = tags.map((tag, i) => ({
    id: String(i + 1),
    title: humanizeTagCapitalized(tag),
  }));
  return {
    body: 'Which rule should I stop applying for you?',
    buttonLabel: 'Pick a rule',
    rows,
    tags,
  };
}

// Same removable-tag set as buildRemovableRulesPicker, scoped to ALLERGY
// tier only — the list "change my allergies" shows, so a reply naming a
// religious/lifestyle rule (onion, potato) never appears in an allergy ask.
export function allergyRuleTags(user) {
  return removableRuleTags(user).filter((tag) => TAGS[tag]?.tier === TIERS.ALLERGY);
}

// No description on these rows — "Peanut" and nothing else underneath.
// Picking a row applies the removal directly, no extra confirmation step.
export function buildAllergyRemovePicker(user) {
  const tags = allergyRuleTags(user);
  const rows = tags.map((tag, i) => ({
    id: String(i + 1),
    title: humanizeTagCapitalized(tag),
  }));
  return {
    body: 'Which allergy/ingredient should I stop flagging for you?',
    buttonLabel: 'Pick one',
    rows,
    tags,
  };
}
