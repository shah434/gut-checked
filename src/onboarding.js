// ============================================
// onboarding.js — Welcome message + strictness question text
// ============================================

import { LEVELS, LABELS, ORDINAL } from './profiles.js';

// One clear first action (the label scan is the "magic moment"), then a short
// "you can also" list. Resist growing this back into a six-bullet menu — a new
// user should know exactly what to do first.
export function getWelcomeMessage() {
  return `Hello 🙏🏾 I'm Samta — I check ingredient labels so you can eat with confidence. You can chat with me like a friend.

📸 *Try this:* send a photo of any packaged food label, and I'll check every ingredient for you.

You can also ask:
• What time is sunset in my city?
• Find veg restaurants near me
• Swap onion, garlic, gelatin & more

Just type in your own words!`;
}

// Capabilities welcome — a MIX, shown on a new user's first message, on "help",
// on a bare greeting, and on "what can you do?" questions (all three welcome
// triggers). The two free-text actions that need the user to supply content —
// label scan and food/swap questions — are taught as EXAMPLES in the body, so
// the user just types/sends and hits the normal food journey (no dead-end
// "signpost" tap, no Claude-routing guesswork). The one-shot/deterministic
// actions (tithi, sunrise, sunset, pachkhan, restaurant) are tappable rows.
//
// Each row's `id` is the clean phrase the app actually receives and routes on —
// verified to classify to the intended journey, so the current logic is
// untouched. WhatsApp shows the bold title + the question underneath as the
// sent message; only the id reaches routing. getWelcomeMessage() is the
// plain-text fallback if the interactive send fails.
export function getCapabilitiesMenu() {
  const body = `Hello 🙏🏾 I'm Samta — I check ingredient labels so you can eat with confidence. You can chat with me like a friend.

📸 Try this: send a photo of any food label and I'll check every ingredient.

You can also ask me to:
• Swap ingredients — onion, garlic, gelatin & more
• Check medicines — if they are vegetarian
• Find veg-friendly restaurants nearby
• Show your "kitchen report" — a summary of what you've scanned

Just type what you need or tap below 👇`;
  const buttonLabel = 'See what else to ask';
  // Tithi/pachkhan are Jain-specific (community-gated elsewhere) — dropped
  // from this DEFAULT menu since every new user starts in general disclosure
  // mode now (see worker.js's new-user creation), not the Jain path; a Jain
  // user can still ask for either directly and gets the same answer as before.
  const rows = [
    { id: 'What time is sunrise',                        title: '🌅 Sunrise',            description: 'What time is sunrise today?' },
    { id: 'What time is sunset',                         title: '🌇 Sunset',             description: 'What time is sunset today?' },
    { id: 'What veg friendly restaurants are close by?', title: '🍴 Restaurants nearby', description: 'What veg-friendly restaurants are close by?' },
  ];
  return { body, buttonLabel, rows };
}

// Jain no longer has a strictness-level concept (Jain migration Phase 3) —
// it defaults to the strictest ruleset and customizes contextually via the
// per-scan "Avoid it always / It's fine for me" ask (variance-ask.js) as
// specific ingredients come up, not an upfront level pick. This is the one
// piece of copy that explains that model when a user asks about it directly
// (the "details" command, or "change my strictness"/"what level am I" for a
// Jain user). BAPS is unaffected — it keeps its own separate 3-tier scale
// below, untouched by the Jain migration.
export const JAIN_NO_LEVELS_EXPLAINER =
  `Jain profiles don't use a fixed strictness level anymore 🙏🏾 I check every scan against the strictest Jain rules by default — no onion, garlic, potato, mushroom, honey, and a few others.

If something's fine for your family (like other root vegetables or sprouted pulses), just tell me when I flag it — tap *It's fine for me* and I'll remember for every scan after that.`;

export function getStrictnessDetails(community) {
  if (community === 'baps') {
    return `Here's what each level means for BAPS:

*Strict* — No onion or garlic in any form (powder, extract, flakes, sauces). No meat, fish, eggs, poultry, seafood, or alcohol in any form including cooking wine.

*Moderate* — No onion or garlic in obvious forms (curry paste, gravies, spice blends). Core rules apply: no meat, fish, eggs, or alcohol.

*Flexible* — Basic vegetarian rules. Onion and garlic are permitted. Only meat, fish, eggs, seafood, and alcohol are avoided.`;
  }
  if (community === 'jain') return JAIN_NO_LEVELS_EXPLAINER;
  // No strictness concept applies to any other community — the caller
  // should not have intercepted "details" for them in the first place.
  return null;
}

// One source for BAPS's per-level one-liners — used by both the typed
// question and the button body so the two can never drift.
const BAPS_BLURBS = {
  strict:   'no onion/garlic in any form',
  moderate: 'core rules, flexible on edge cases',
  flex:     'basic vegetarian rules',
};

// Button form of the strictness question — BAPS only now. IDs are '1'..'3'
// — the exact tokens the typed pending flow already parses, so a tap and a
// typed digit take the identical code path. Used with sendButtons(); typed
// replies keep working. Callers must not invoke this for Jain (or anyone
// else) — check community first and use JAIN_NO_LEVELS_EXPLAINER instead.
export function getStrictnessButtons(community) {
  const body = `So I can tailor future answers — which fits you?

*${LABELS.strict}* — ${BAPS_BLURBS.strict}

*${LABELS.moderate}* — ${BAPS_BLURBS.moderate}

*${LABELS.flex}* — ${BAPS_BLURBS.flex}

Tap one below.`;
  const buttons = LEVELS.map(k => ({ id: String(ORDINAL[k]), title: LABELS[k] }));
  return { body, buttons };
}

// List-picker form of the reactive "specify your diet" nudge sent after a
// MULTILEVEL verdict (rebuild-food.js) — BAPS only now (RULES_GENERAL, which
// Jain also uses since the migration, never emits MULTILEVEL, so this path
// is already unreachable for Jain; rebuild-food.js still guards it
// explicitly for clarity). Uses sendList with a single "Choose your diet"
// opener — a compact one-line reveal instead of showing all 3 options up
// front. Body stays short; blurbs live in the sheet row descriptions
// instead. NOTE: tapping a row echoes its title AND description back into
// the chat as "what the user sent" (WhatsApp's own list-reply rendering) —
// accepted trade-off for showing the blurbs where the user actually picks.
// IDs are '1'..'3' — the exact tokens the typed pending flow already
// parses, so a tap and a typed digit take the identical code path.
// Descriptions share BAPS_BLURBS with the buttons above so wording never
// drifts, capped at WhatsApp's 72-char list-row description limit.
export function getDietNudgeListPicker(community) {
  const body = 'Specify your diet, so we can customize further.';
  const buttonLabel = 'Choose your diet';
  const rows = LEVELS.map(k => ({ id: String(ORDINAL[k]), title: LABELS[k], description: BAPS_BLURBS[k] }));
  return { body, buttonLabel, rows };
}

// Post-first-scan diet ask (P1-39, F4) — the primary profiling path for the
// pivot's new (non-Jain) audience. Fires once per user, ever, right after
// their first successful disclosure-mode verdict. Row ids are the typed
// tokens the reply handler matches on (same convention as FAST_MENU_LIST).
export const DIET_PICKLIST = {
  body: "Want me to check everything against your diet automatically? What do you follow?",
  buttonLabel: 'Choose your diet',
  rows: [
    { id: '1', title: 'Vegetarian' },
    { id: '2', title: 'Eggetarian' },
    { id: '3', title: 'Vegan' },
    { id: '4', title: 'Jain' },
    { id: '5', title: 'No onion-garlic' },
    { id: '6', title: 'Halal' },
    { id: '7', title: 'Swaminarayan' },
    { id: '8', title: 'Non-vegetarian' },
    { id: '9', title: 'Skip for now' },
  ],
  fallbackText:
    "Want me to check everything against your diet automatically? What do you follow?\n\n"
    + '1 — Vegetarian\n2 — Eggetarian\n3 — Vegan\n4 — Jain\n5 — No onion-garlic\n'
    + '6 — Halal\n7 — Swaminarayan\n8 — Non-vegetarian\n9 — Skip for now',
};

// id -> { base_diet?, religious_overlay?, label } for the reply handler.
// Every pick is a template, not a cage — the confirmation always teaches
// customization in the same breath (BUSINESS_PLAN §4.5).
export const DIET_PICK_MAP = {
  1: { base_diet: 'vegetarian', label: 'Vegetarian' },
  2: { base_diet: 'eggetarian', label: 'Eggetarian' },
  3: { base_diet: 'vegan', label: 'Vegan' },
  4: { base_diet: 'vegetarian', religious_overlay: 'jain', label: 'Jain' },
  5: { base_diet: 'vegetarian', religious_overlay: 'nong', label: 'No onion-garlic' },
  6: { base_diet: 'vegetarian', religious_overlay: 'halal', label: 'Halal' },
  7: { base_diet: 'vegetarian', religious_overlay: 'swaminarayan', label: 'Swaminarayan' },
  8: { base_diet: 'non_vegetarian', label: 'Non-vegetarian' },
};

