import { hasConfirmedDiet } from './profiles.js';
// ============================================
// onboarding.js — Welcome message + strictness question text
// ============================================

// The line every user meets first, on day one. Shared verbatim by the
// welcome message, the capabilities menu, and getAboutMessage() below — a
// user asking "who are you?" should hear the same opening they already
// know, not a second description of the same app. Keep it here, in ONE
// place: typed twice, the two would drift the first time either gets
// reworded (SPEC_ANSWER_ENGINE_2026-08-21.md §2.2).
export const WELCOME_OPENING = "Hello, I'm Gut Checked 😄 — I check every ingredient against your own rules.";

// Plain-text fallback for getCapabilitiesMenu()'s interactive send — NOT a
// second draft of it. Before 2026-08-24 (W3, item 13,
// docs/SPEC_UX_REMEDIATION_2026-08-24.md) this was hand-written independently
// and carried a DIFFERENT "you can also" list than the menu it was meant to
// degrade to (sunset/restaurants/swap here, vs swap/medicine/restaurants/my-
// scans there) — the exact drift the source comment on WELCOME_OPENING above
// already warned about for that constant, just not yet applied to this one.
// getWelcomeMessage() is called from exactly one place other than itself
// (`grep getWelcomeMessage\(` — worker.js and commands.js, both as `sendList`'s
// final fallback arg): it never ships as its own primary message, so there is
// no reason for its body to differ from the thing it stands in for.
export function getWelcomeMessage() {
  const menu = getCapabilitiesMenu();
  return `${menu.body}\n\n${menu.rows.map((r) => `• ${r.title.replace(/^\S+\s/, '')}`).join('\n')}`;
}

// About Gut Checked (SPEC_ANSWER_ENGINE_2026-08-21.md §2.2) — a fixed, hand-written
// answer to "who are you / how do you know this / is my data safe". No model
// ever generates this: a paraphrase of "here's what I can't do" is how a
// promise we can't keep gets invented. Reached only via commands.js's
// isAboutRequest() keyword match — never offered, never a menu row
// (§0.2 — these are questions people already ask; we answer, we don't
// advertise).
export function getAboutMessage() {
  return `${WELCOME_OPENING}

*How I do it*
Send me a photo of any food label — I read every ingredient and flag what might be a problem for you. That checking is done by code against a fixed ingredient list, not guessed from memory.

*Your information*
Your rules and your scans belong to you. Type *delete me* any time and all of it goes.`;
}

// Capabilities welcome — a MIX, shown on a new user's first message, on "help",
// on a bare greeting, and on "what can you do?" questions (all three welcome
// triggers). The label-scan action is taught in the body (the only free-text
// action that needs the user to supply content); it hits the normal food
// journey (no dead-end "signpost" tap, no Claude-routing guesswork). The
// one-shot/deterministic actions (sunrise, sunset, restaurant) are tappable
// rows — a different affordance (tap, not type), which is why they stay even
// though the WRITTEN body below now teaches exactly one thing.
//
// Cut to one action, plus the photo-framing tip (2026-08-24, W3 items 12 +
// 24, docs/SPEC_UX_REMEDIATION_2026-08-24.md). The old body listed five
// things in sequence — greeting, try-this, a profiling nudge ("tell me what
// you'd like flagged"), a four-line "you can also" list, and "type in your
// own words" — before the user had done anything at all. Users scan and
// satisfice: they act on the first plausible instruction and the rest goes
// unread, so a five-item first message effectively taught nothing past the
// first line anyway. The dropped "you can also" content is NOT relocated to
// a post-first-scan message in this pass — that is a real, separate feature
// (a new send trigger plus a one-time flag to avoid repeating it every scan),
// not a copy edit, and was not built without a design decision on its shape.
// The framing tip ("fill the frame with the ingredients list") is new here —
// it existed only in the REACTIVE blurry-photo retry copy
// (rebuild-food.js's SCAN_FAILED_RETRY-adjacent asks), arriving after a
// wasted scan. Teaching it up front prevents a share of those failures
// before they cost anything.
//
// Each row's `id` is the clean phrase the app actually receives and routes on —
// verified to classify to the intended journey, so the current logic is
// untouched. WhatsApp shows the bold title + the question underneath as the
// sent message; only the id reaches routing. getWelcomeMessage() is the
// plain-text fallback if the interactive send fails.
export function getCapabilitiesMenu() {
  const body = `${WELCOME_OPENING}

📸 Send a photo of any food label — fill the frame with the ingredients list — and I'll check every ingredient against your rules.`;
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

// W3 (2026-08-24, docs/SPEC_UX_REMEDIATION_2026-08-24.md) — a bare "hi" from
// a user who has messaged before got the identical first-time welcome,
// re-explaining what Gut Checked is and re-teaching the label-scan action to
// someone who already knows both. Same rows/buttonLabel as
// getCapabilitiesMenu() (they're still useful taps for a returning user);
// only the body changes, dropping WELCOME_OPENING's introduction entirely.
export function getReturningGreeting() {
  const menu = getCapabilitiesMenu();
  return { ...menu, body: 'Hey! What can I help with — scan a label, or pick one below?' };
}

// The Jain/BAPS "no levels" explainers and getStrictnessDetails were DELETED
// 2026-07-28 along with strictness.js. They existed only to explain a feature
// that had already been removed — and every phrase that used to reach them
// ("make me strict", "change my strictness", "details") now opens the
// customize picker instead, which is the thing those users were actually
// after.

// Post-first-scan diet ask (P1-39, F4) — the primary profiling path for the
// pivot's new (non-Jain) audience. Fires once per user, ever, right after
// their first successful disclosure-mode verdict. Row ids are the typed
// tokens the reply handler matches on (same convention as FAST_MENU_LIST).
// Body copy shortened 2026-08-14: it was a headline plus a three-line
// paragraph teaching the typed form ("Tell me your diet and any allergies.
// Just type it — like \"vegetarian, allergic to peanuts and sesame\" — or
// pick below"), riding UNDER a verdict the user is still reading. The rows
// below it already say what to do, and the typed path is discoverable without
// a worked example, so this is now one line. The typed hint survives as four
// words because that path genuinely carries allergies in the same breath
// (diet-allergy-parser.js) and the rows cannot.
const DIET_PICKLIST_BODY =
  '💡 Personalize your scans — pick your diet below, or just type it.';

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

// ── Which rows THIS user should see ─────────────────────────────────────────
// One definition, used by every surface that offers the diet list: the two
// WhatsApp pickers and the web form's screen 2.
//
// "Skip for now" means "don't ask me" — it is only an answer for someone who
// has never picked. Offering it to someone CHANGING their diet invites a tap
// whose outcome is the diet they already hold (PRD-select-form.md §5.1).
//
// The web form has always filtered it (select-form.js's buildScreen2Rows).
// The two WhatsApp re-pick surfaces did NOT (commands.js's "change my diet",
// rebuild-profile-update.js's profile journey), so the same question offered
// different options depending on which surface you reached it through, and
// the WhatsApp one offered a row the form's own rule calls a wrong tap.
// Found 2026-08-14; this function is why it cannot drift again.
//
// A no-diet user gets DIET_PICKLIST.rows unchanged, so every first-run
// surface behaves exactly as before.
export const DIET_SKIP_ROW_ID = 'Skip for now';

export function dietRowsFor(user) {
  return hasConfirmedDiet(user)
    ? DIET_PICKLIST.rows.filter((r) => r.id !== DIET_SKIP_ROW_ID)
    : DIET_PICKLIST.rows;
}

// The plain-text tail a fallback send appends under `body`, matching whatever
// dietRowsFor just offered. Names, never numbers (the ids are deliberately
// gappy — see the block comment in DIET_PICKLIST), and the "skip" sentence
// only where "skip" is actually on the menu.
export function dietFallbackSuffix(user) {
  const names = dietRowsFor(user)
    .filter((r) => r.id !== DIET_SKIP_ROW_ID)
    .map((r) => r.title)
    .join(' · ');
  return hasConfirmedDiet(user)
    ? `\n\n${names}`
    : `\n\n${names}\n\nOr say "skip for now".`;
}

// Re-pick body ("change my diet" from the profile view) — same rows, but a
// returning user already HAS a diet, so the first-run disclosure framing
// above would read as nonsense to them.
export const DIET_REPICK_BODY =
  "What do you follow? I'll check every scan against it from here.";

// Chained body (2026-07-28) — the picker riding a confirmation the user just
// earned by tapping something, rather than arriving unprompted on a scan.
//
// The scan-1 body ("Personalize your scans — pick your diet below") reads
// badly here for one specific reason: they have JUST told us an allergy, so
// arriving with a fresh top-level prompt ignores what they just did.
//
// "One more and you're set" is the load-bearing half. Setup gets abandoned
// when the end of it isn't visible, and this genuinely is the last thing —
// a diet plus what they just flagged is a complete profile. The caller
// prepends its own confirmation line, so this is only the question.
export const DIET_CHAIN_BODY = "One more and you're set: what do you eat?";

// id -> { base_diet?, religious_overlay?, label } for the reply handler.
// Every pick is a template, not a cage — the confirmation always teaches
// customization in the same breath (BUSINESS_PLAN §4.5).
// B44 (2026-09-17) — adding a TRADITION must never loosen the diet underneath.
//
// Live: a vegan with two declared allergies said "I am Jain" and confirmed the
// switch. Jain's entry below hardcodes `base_diet: 'vegetarian'`, so the
// profile became Vegetarian/Jain and `water, milk solids, sugar` came back
// **"✅ Fits your rules"** with only a dairy heads-up. Four messages after
// declaring themselves vegan, the user was told milk was fine.
//
// The consent does not cover it: the button says "switch ... instead", so a
// change WAS agreed to, but nothing in it says the change makes the rules
// looser, and most people read Jain as stricter than vegan rather than as a
// vegetarian base with extra rules on top.
//
// Jain and Swaminarayan are sets of ADDITIONAL restrictions. Applying them on
// top of a vegan base is coherent and strictly stricter, and the schema
// already allows it — `base_diet` and `religious_overlay` are separate
// columns. So the vegetarian in those entries is a DEFAULT for someone with no
// stricter diet, not a ceiling.
//
// Scoped to picks that carry an overlay. Choosing plain "Vegetarian" while
// vegan is a deliberate downgrade and is still honoured exactly as before —
// only the tradition picks are treated as additive.
const DIET_STRICTNESS = { non_vegetarian: 0, eggetarian: 1, vegetarian: 2, vegan: 3 };

export function baseDietForPick(user, pick) {
  if (!pick?.religious_overlay) return pick?.base_diet;
  const current = DIET_STRICTNESS[user?.base_diet] ?? -1;
  const picked = DIET_STRICTNESS[pick.base_diet] ?? -1;
  return current > picked ? user.base_diet : pick.base_diet;
}

export const DIET_PICK_MAP = {
  1: { base_diet: 'vegetarian', label: 'Vegetarian' },
  2: { base_diet: 'eggetarian', label: 'Eggetarian' },
  3: { base_diet: 'vegan', label: 'Vegan' },
  4: { base_diet: 'vegetarian', religious_overlay: 'jain', label: 'Jain' },
  // 7 is no longer OFFERED (see DIET_PICKLIST above) but stays resolvable:
  // someone who types "non-veg" gets an honest answer rather than being told
  // we don't understand them, and an existing profile keeps working.
  // 5 (Halal) was REMOVED 2026-08-08 with the halal category. "I'm halal"
  // now falls through UNRESOLVED on purpose: mapping it to plain vegetarian
  // would assert something false (halal permits meat), and we no longer have
  // halal-specific rules to apply. Better to ask than to guess wrong.
  6: { base_diet: 'vegetarian', religious_overlay: 'swaminarayan', label: 'Swaminarayan' },
  7: { base_diet: 'non_vegetarian', label: 'Non-vegetarian' },
};

