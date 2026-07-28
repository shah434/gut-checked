// ============================================
// onboarding.js — Welcome message + strictness question text
// ============================================

// One clear first action (the label scan is the "magic moment"), then a short
// "you can also" list. Resist growing this back into a six-bullet menu — a new
// user should know exactly what to do first.
export function getWelcomeMessage() {
  return `Hello 🙏🏾 I'm Samta 😄 — I help check your ingredients so you can eat healthy.

📸 *Try this:* send a photo of any food label and I'll check every ingredient and flag what I think might be high risk.

As you scan, tell me what you'd like flagged every time — I'll build that into your profile.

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
  const body = `Hello 🙏🏾 I'm Samta 😄 — I help check your ingredients so you can eat healthy.

📸 Try this: send a photo of any food label and I'll check every ingredient and flag what I think might be high risk.

As you scan, tell me what you'd like flagged every time — I'll build that into your profile.

You can also ask me to:
• Swap ingredients — onion, garlic, gelatin & more
• Check medicines — if they are vegetarian
• Find veg-friendly restaurants nearby
• Show "my scans" — a quick list of what you've checked recently`;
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

// Neither Jain nor BAPS has a strictness-level concept anymore (Jain
// migration first, then the BAPS strictness-removal migration completed the
// same treatment) — both default to the strictest ruleset and customize
// contextually via the per-scan "Avoid it always / It's fine for me" ask
// (variance-ask.js) as specific ingredients come up, not an upfront level
// pick. These are the two pieces of copy that explain that model when a
// user asks about it directly (the "details" command, or "change my
// strictness"/"what level am I").
export const JAIN_NO_LEVELS_EXPLAINER =
  `Jain profiles don't use a fixed strictness level anymore 🙏🏾 I check every scan against the strictest Jain rules by default — no onion, garlic, potato, mushroom, honey, and a few others.

If something's fine for your family (like other root vegetables or sprouted pulses), just tell me when I flag it — tap *It's fine for me* and I'll remember for every scan after that.`;

export const BAPS_NO_LEVELS_EXPLAINER =
  `BAPS profiles don't use a fixed strictness level anymore 🙏🏾 I check every scan against the strictest BAPS rules by default — no onion or garlic in any form.

If that's not how your family practices, just tell me when I flag it — tap *It's fine for me* and I'll remember for every scan after that.`;

export function getStrictnessDetails(community) {
  if (community === 'jain') return JAIN_NO_LEVELS_EXPLAINER;
  if (community === 'baps') return BAPS_NO_LEVELS_EXPLAINER;
  // No strictness concept applies to any other community — the caller
  // should not have intercepted "details" for them in the first place.
  return null;
}

// Post-first-scan diet ask (P1-39, F4) — the primary profiling path for the
// pivot's new (non-Jain) audience. Fires once per user, ever, right after
// their first successful disclosure-mode verdict. Row ids are the typed
// tokens the reply handler matches on (same convention as FAST_MENU_LIST).
// Body copy names the mode boundary out loud (UX review): a first-time user
// gets a DISCLOSURE (what's in it), not a verdict (what's safe for them),
// because we don't know their diet yet — but nothing in the product ever
// said so, and from their side the first scan read as a dodged question.
// This connects the two causally, in the message that immediately follows
// that first disclosure.
const DIET_PICKLIST_BODY =
  '💡 Want more personalized scans?\n\nTell me your diet and any allergies. Just type it — like "vegetarian, allergic to peanuts and sesame" — or pick below.';

export const DIET_PICKLIST = {
  body: DIET_PICKLIST_BODY,
  buttonLabel: 'Choose your diet',
  // Halal and Non-vegetarian are deliberately NOT offered (2026-07-27,
  // Anish): this is a vegetarian app, and the picker is the place it says so.
  // The machinery behind both stays — DIET_PICK_MAP still resolves them, the
  // parser still recognizes them typed, and any user who already has one
  // keeps it and sees it rendered honestly in their profile.
  //
  // A row's id IS its title (2026-07-27) — the last numbered option list in
  // the app. Two separate things were being conflated before:
  //
  //   RENUMBERING (never do this) — collapsing the gappy 1,2,3,4,6,8 into a
  //   contiguous 1..6 would mean a user who tapped "6" (Swaminarayan) on a
  //   list sent before the deploy lands on "Skip for now" after it, since a
  //   diet_pick pending lives 24h. A silent diet corruption.
  //
  //   MOVING TO NAMES (this change) — remaps nothing. DIET_PICK_MAP stays
  //   keyed by the same digits and resolveDietPick still tests them first,
  //   so a stale tap sending "1" still resolves to Vegetarian for the whole
  //   24h window. Verified before making the change: all six titles parse to
  //   exactly the diet their digit produced.
  //
  // The effect is that a tap and a typed reply now take ONE path
  // (resolveDietPickFreeText), which is the better-tested one and also
  // handles "vegetarian, allergic to peanuts". Two parallel implementations
  // of "apply a diet" is the condition that produced the vegan→vegetarian
  // switch bug.
  rows: [
    { id: 'Vegetarian', title: 'Vegetarian' },
    { id: 'Eggetarian', title: 'Eggetarian' },
    { id: 'Vegan', title: 'Vegan' },
    { id: 'Jain', title: 'Jain' },
    { id: 'Swaminarayan', title: 'Swaminarayan' },
    { id: 'Skip for now', title: 'Skip for now' },
  ],
  // No standalone "No onion-garlic" row (2026-07-23, NONG retirement — see
  // watchlist.js): every onion/garlic-avoiding user picks Jain or
  // Swaminarayan now, never a separate third option.
  //
  // Names, not numbers: the ids above are non-contiguous now, and a fallback
  // reading "1, 2, 3, 4, 6, 8" looks like a bug. The typed path already
  // understands every one of these words (parseDietAndAllergiesLocally), so
  // asking for the name is both cleaner and the same code path.
  fallbackText: DIET_PICKLIST_BODY
    + '\n\nVegetarian · Eggetarian · Vegan · Jain · Swaminarayan\n\nOr say "skip for now".',
};

// Re-pick body ("change my diet" from the profile view) — same rows, but a
// returning user already HAS a diet, so the first-run disclosure framing
// above would read as nonsense to them.
export const DIET_REPICK_BODY =
  "What do you follow? I'll check every scan against it from here.";

// id -> { base_diet?, religious_overlay?, label } for the reply handler.
// Every pick is a template, not a cage — the confirmation always teaches
// customization in the same breath (BUSINESS_PLAN §4.5).
export const DIET_PICK_MAP = {
  1: { base_diet: 'vegetarian', label: 'Vegetarian' },
  2: { base_diet: 'eggetarian', label: 'Eggetarian' },
  3: { base_diet: 'vegan', label: 'Vegan' },
  4: { base_diet: 'vegetarian', religious_overlay: 'jain', label: 'Jain' },
  // 5 and 7 are no longer OFFERED (see DIET_PICKLIST above) but stay
  // resolvable: a user who types "I'm halal" or "non-veg" still gets an
  // honest answer rather than being told we don't understand them, and any
  // existing profile carrying one keeps working unchanged.
  5: { base_diet: 'vegetarian', religious_overlay: 'halal', label: 'Halal' },
  6: { base_diet: 'vegetarian', religious_overlay: 'swaminarayan', label: 'Swaminarayan' },
  7: { base_diet: 'non_vegetarian', label: 'Non-vegetarian' },
};

