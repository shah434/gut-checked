// ============================================
// category-ask.js — the P1-40/41/43 contextual category ask (F4, docs/PRD.md).
//
// Complements the one-time diet picklist (P1-39, onboarding.js): once a
// user's CONFIRMED dictionary flags cross a category's discriminator
// threshold (CATEGORIES[id].discriminators / minConfirmed, watchlist.js),
// this fires that category's own ask — for skippers who never answered the
// diet picklist, AND for already-profiled users showing evidence of a
// LAYERED restriction the diet picklist can't capture (e.g. a confirmed
// Vegetarian whose scans keep flagging wheat).
//
// Scoped for this PR: single-category triggering only (no dynamic
// "evidence supports two categories" re-ask from P1-41 — the static "Both"
// row already covers the common case).
//
// Once a user has a confirmed religious overlay (Jain/Swaminarayan), every
// LIFESTYLE category (vegetarian/eggless/vegan/dairy_free/gluten_free) is
// excluded too, not just the overlay categories themselves (LIFESTYLE_CATS,
// below) — their diet is already fully specified via the overlay, and
// re-litigating it one axis at a time reads as not having listened
// (2026-08-14, live bug: a confirmed Jain user was asked to opt into Vegan
// tracking). Allergy-tier categories (peanut, tree_nut, sesame, soy,
// shellfish) are NOT covered by this — a Jain user's allergy is still real
// evidence worth asking about.
// ============================================

import { CATEGORIES, ancestorsOf } from './watchlist.js';
import { PRIORITY } from './ask-queue.js';
import { canAsk } from './ask-ledger.js';

// Row label -> the profile fields that picking it writes. 'Both' and the
// "None" rows are resolved separately (see resolveCategoryPick below).
const ROW_ACTIONS = {
  'Vegetarian': { confirmed_profiles: ['vegetarian'] },
  'Eggetarian': { confirmed_profiles: ['vegetarian'], base_diet: 'eggetarian' },
  'Vegan': { confirmed_profiles: ['vegetarian', 'eggless', 'vegan'], base_diet: 'vegan' },
  'Jain': { religious_overlay: 'jain' },
  'Swaminarayan': { religious_overlay: 'swaminarayan' },
  'Dairy-free': { confirmed_profiles: ['dairy_free'] },
  // "Certified dairy OK" means only the filler ingredient (lactose) is
  // restricted, not the whole dairy_free category — a single-tag
  // restriction, same mechanism as a soft-ask allergy confirm.
  'Lactose-free (certified dairy OK)': { restricted_ingredient_tag: 'lactose' },
  'Gluten-free': { confirmed_profiles: ['gluten_free'] },
  'Peanut allergy': { confirmed_profiles: ['peanut'] },
  'Tree nut allergy': { confirmed_profiles: ['tree_nut'] },
  'Sesame allergy': { confirmed_profiles: ['sesame'] },
  'Soy allergy': { confirmed_profiles: ['soy'] },
  // Missing entirely until now (found fixing the buttons-vs-list bug,
  // 2026-07-25) — shellfish was added as a tag/category this session but
  // never got a ROW_ACTIONS entry, so tapping "Shellfish allergy" silently
  // did nothing at all (resolveCategoryPick returned null → the whole
  // resolver fell through as if the tap were unrecognized).
  'Shellfish allergy': { confirmed_profiles: ['shellfish'] },
};

// Relaxed to just the word "None" (was `/^None\s*—/`, requiring the full
// "None — just this ingredient" phrasing) — a button's title has to fit
// WhatsApp's 20-char cap, so the button-channel "None" is a bare, short
// label with no trailing clause. Still matches the long list-row phrasing
// too ("None — just this ingredient" starts with "None").
function isNoneRow(label) {
  return /^None\b/i.test(label || '');
}

// The "Yes, let's pick?" opener's own sentinel (2026-08-19) — see
// next-ask.js's categoryDescriptor for the full shape. A 3+-row category
// (buildCategoryAsk's `buttons: null` case below) has no free button slot
// for Explain more, since WhatsApp's list message can't carry buttons
// alongside it. Same fix as tradition_pick: a short opener with a real
// button slot fires first; "yes" arms the actual list as its own
// category_pick pending, unchanged from how it already worked.
export const CATEGORY_YES = '__cat_yes__';

// Whichever religious_overlay is the more SPECIFIC one wins a merge —
// generic over CATEGORIES' extends graph (watchlist.js), not a hardcoded
// pair. `extends` points child → parent, e.g. vegan extends vegetarian.
// Neither jain nor baps extends anything today (NONG retirement,
// 2026-07-23), so this currently always falls to the "incomparable" case
// below — kept generic rather than deleted, since a future overlapping
// overlay would need it again. Incomparable overlays (neither extends the
// other) fall back to whichever is present, preferring `a`.
function widerOverlay(a, b) {
  if (!a) return b || undefined;
  if (!b) return a;
  if (a === b) return a;
  if (ancestorsOf(a).includes(b)) return a; // a extends b (a is the specific descendant)
  if (ancestorsOf(b).includes(a)) return b; // b extends a
  return a;
}

function mergeActions(a, b) {
  const confirmed = [...new Set([...(a.confirmed_profiles || []), ...(b.confirmed_profiles || [])])];
  return {
    confirmed_profiles: confirmed,
    base_diet: a.base_diet || b.base_diet || undefined,
    religious_overlay: widerOverlay(a.religious_overlay, b.religious_overlay),
    restricted_ingredient_tag: a.restricted_ingredient_tag || b.restricted_ingredient_tag || undefined,
  };
}

// The appearance count for a CATEGORY ask — how many scans have contained
// something this category would flag. Exported because the ask ledger
// measures its backoff against exactly this number, and re-deriving it at
// the call site would let the two definitions drift (the trigger threshold
// and the backoff clock have to agree or the arithmetic means nothing).
export function appearancesForCategory(catId, flagHits) {
  return discriminatorHits(catId, flagHits);
}

// Sum of confirmed-flag hits across a category's discriminator tags.
function discriminatorHits(catId, flagHits) {
  const cat = CATEGORIES[catId];
  if (!cat) return 0;
  return cat.discriminators.reduce((sum, tag) => sum + (flagHits?.[tag] || 0), 0);
}

// Increment per-tag counts from one scan's tagged ingredients. Pure —
// returns a NEW object, never mutates the input. Counts each distinct tag
// once per scan (repeated mentions of the same ingredient in one label
// don't inflate the count).
export function incrementFlagHits(user, taggedIngredients) {
  const current = (user?.flag_hits && typeof user.flag_hits === 'object') ? user.flag_hits : {};
  const tagsThisScan = new Set((taggedIngredients || []).map((t) => t?.tag).filter(Boolean));
  const next = { ...current };
  for (const tag of tagsThisScan) next[tag] = (next[tag] || 0) + 1;
  return next;
}

// The category (if any) whose discriminator threshold is newly crossed and
// isn't already confirmed or declined. `profile` is effectiveRestrictions(user)
// for the SAME user — passed in rather than recomputed so callers that
// already have it don't pay twice.
//
// currentScanTags — the tags THIS scan actually flagged. Required: without
// it, a category could trigger on a scan totally unrelated to it (e.g. an
// unflavored-chips scan asking about peanut, because peanut showed up in a
// PAST scan and the cumulative count crossed the threshold on THIS turn only
// because incrementFlagHits ran again for unrelated tags). The ask must be
// contextually relevant to what the user is looking at right now — the
// cumulative flagHits count still decides WHEN a category is ready to ask
// about, but only a scan that itself contains one of that category's
// discriminators may be the one that actually asks.
//
// confirmedCats includes every category's ANCESTORS too (ancestorsOf) —
// still generic over the extends graph for any future overlapping category,
// though today (post-NONG-retirement) neither jain nor baps extends
// anything, so this only ever adds the category itself.
//
// RELIGIOUS_OVERLAY_CATS: jain/baps/halal are mutually exclusive — a user
// can only ever have ONE religious_overlay stored. Once any one of them is
// set, none of the others should ever be asked about, regardless of shared
// discriminators. This matters now specifically because onion/garlic are
// direct discriminators of BOTH jain and baps (2026-07-23, NONG retirement
// — see watchlist.js): without this guard, a confirmed Jain user scanning
// any onion-containing product would get asked "are you also BAPS
// Swaminarayan?" on every such scan, since jain's own minConfirmed(2)
// threshold and baps's minConfirmed(1) threshold are independent checks.
const RELIGIOUS_OVERLAY_CATS = ['jain', 'baps'];

// LIFESTYLE_CATS: once a religious overlay is confirmed, none of these
// should be offered either (2026-08-14, live bug — a confirmed Jain user got
// asked "want me to always check for Vegan?" on top of the tradition they'd
// already given). The module doc comment at the top of this file has always
// claimed "Jain users are excluded" from the category ask entirely, but the
// code only ever enforced that for RELIGIOUS_OVERLAY_CATS itself — the
// lifestyle categories were never actually gated on the overlay, so the
// claim was aspirational, not implemented. A user who picked Jain has
// already told us their diet in full; re-litigating it one axis at a time
// (vegan? dairy-free? gluten-free?) reads as not having listened.
const LIFESTYLE_CATS = ['vegetarian', 'eggless', 'vegan', 'dairy_free', 'gluten_free'];

// `ledger` (ask-ledger.js, 2026-07-27) replaces the declined_asks lookup that
// used to be the only suppression here. The difference that matters: an
// IGNORED ask now suppresses too, on an appearance-based backoff, where
// before only an explicit "None" tap did — so a user who never answered got
// the identical ask on every qualifying scan forever. The appearance count
// the backoff measures against is discriminatorHits, which this function
// already computes for the threshold check, so nothing new is derived.
// Passing null keeps the old always-eligible behaviour for callers that
// haven't been migrated.
// `only` (2026-07-28) restricts the search to a subset of PRIORITY, so
// next-ask.js can run the ALLERGY-tier categories above the tradition ask and
// the lifestyle ones below it. Getting an allergy wrong can hurt someone;
// getting a tradition wrong is annoying. That ordering used to be implicit in
// one list — with a third ask now sitting between the two halves, it has to
// be explicit or it gets decided by accident.
export function findTriggeredCategory(user, flagHits, profile, currentScanTags, ledger = null, only = null) {
  // Legacy fallback, same shape as findVariancePointToAsk's: with no ledger
  // the raw declined_asks array is still honoured. Without this a caller
  // that forgot the argument would silently re-ask everything every user has
  // ever declined — a default that fails toward MORE asking is the wrong way
  // for this argument to be optional.
  const declined = ledger ? [] : (Array.isArray(user?.declined_asks) ? user.declined_asks : []);
  const confirmedCats = new Set(
    (profile?.restrictions || []).flatMap((r) => ancestorsOf(r.category))
  );
  // A restriction added via free text ("allergic to peanut") is stored under
  // a synthetic `tag:peanut` category (profiles.js addTag), which has no
  // node in the category graph — ancestorsOf(r.category) above never
  // resolves it back to the REAL category id ('peanut'), so confirmedCats
  // alone misses it. Falling back to "does this category's own discriminator
  // set already sit entirely inside the user's restricted tags" catches that
  // case generically: a category is effectively already confirmed once every
  // tag it would ask about is already permanently flagged, regardless of
  // which path put it there. Found live-testing: a user who'd already typed
  // "allergic to peanut" still got asked "want me to always call that out
  // for you?" as if peanut had never been confirmed (2026-07-25).
  const restrictedTags = new Set((profile?.restrictions || []).flatMap((r) => r.violatingTags || []));
  const overlayAlreadySet = !!user?.religious_overlay;
  const scanTags = currentScanTags instanceof Set ? currentScanTags : new Set(currentScanTags || []);

  const pool = only ? PRIORITY.filter((c) => only.includes(c)) : PRIORITY;
  for (const catId of pool) {
    if (declined.includes(catId)) continue;
    if (confirmedCats.has(catId)) continue;
    if (overlayAlreadySet && (RELIGIOUS_OVERLAY_CATS.includes(catId) || LIFESTYLE_CATS.includes(catId))) continue;
    const cat = CATEGORIES[catId];
    if (cat.discriminators.every((tag) => restrictedTags.has(tag))) continue;
    const hits = discriminatorHits(catId, flagHits);
    if (hits < cat.minConfirmed) continue;
    if (!cat.discriminators.some((tag) => scanTags.has(tag))) continue;
    // Ledger last: it's the only check that needs the appearance count, and
    // putting it after the cheap structural gates keeps a retired ask from
    // costing anything on the scans where it wouldn't have fired anyway.
    if (ledger && !canAsk(ledger, catId, hits)) continue;
    return catId;
  }
  return null;
}

// Every allergy-tier category (checked here, not derived from CATEGORIES,
// since the phrasing distinction is content, not structural). 'shellfish'
// was missing until now — added as a tag/category this session but never
// added here, so it silently got the generic non-allergy phrasing instead
// of the allergy-specific one.
const ALLERGY_CATEGORIES = ['peanut', 'tree_nut', 'sesame', 'soy', 'shellfish'];

// Short, button-safe label for the "None" option — WhatsApp buttons cap
// titles at 20 chars, and every category's actual "None — just this/those
// ingredient(s)" row is 27-29 chars, too long to render as a button. The
// LIST channel keeps the full, more descriptive phrasing; this is ONLY the
// short display text for the button channel.
//
// "Don't flag" (2026-08-19, live request) — reads as the direct answer to
// the ask's own yes/no question, matching "Flag X" above it. The row's id
// stays "None — just this ingredient/those ingredients" (unchanged) —
// resolution matches on that, and isNoneRow's `/^None\b/i` check still
// recognizes it regardless of what this display constant says, so this is
// purely cosmetic, same as the "Flag " prefix change above it.
const NONE_BUTTON_LABEL = "Don't flag";

// Button-only display text for the main option (2026-08-19, live user
// report: a bare "Peanut allergy" button reads as a label, not something to
// tap — the sentence above it asks a yes/no question, and the button
// answering it should read like an answer). Same split NONE_BUTTON_LABEL
// already uses: the id stays the row's own untouched title (what resolution
// matches on, and what buildCategoryReask/pending-registry.js's re-sent ask
// still expects to find); only the BUTTON channel's display text changes.
//
// Every current 2-row category's label fits "Flag " + label under the
// 20-char cap except two ("Tree nut allergy", "Shellfish allergy") — those
// drop the trailing "allergy"/"sensitivity" word rather than truncate
// mid-word, since the ask's own body sentence already establishes "allergy"
// a line above. Falls back to a hard truncation only if some future
// category's label is long enough that even the stripped form overflows —
// should not happen with today's data, but a button that fails to send
// (WhatsApp rejects a >20-char title) is worse than one that reads oddly.
const BUTTON_TITLE_CAP = 20;
function flagButtonTitle(label) {
  const withFlag = `Flag ${label}`;
  if (withFlag.length <= BUTTON_TITLE_CAP) return withFlag;
  const stripped = label.replace(/\s+(allergy|sensitivity)$/i, '');
  const strippedWithFlag = `Flag ${stripped}`;
  if (strippedWithFlag.length <= BUTTON_TITLE_CAP) return strippedWithFlag;
  return `${withFlag.slice(0, BUTTON_TITLE_CAP - 1).trimEnd()}…`;
}

// Builds the list-message payload for a category's ask (P1-41). A row's id
// IS its title (2026-07-27) — numbers are gone from every user-facing option
// list, and this is the same discipline the rule-removal picker moved to:
// a tap sends the row id, so making the id the title means a tap and a typed
// name arrive as the same token and resolution is membership, not index
// arithmetic. It also removes the failure the digit form had — a bare digit
// sent for an unrelated reason could resolve against an armed picker. ALSO
// returns `buttons` — a 2-button rendering (main option + short "None") —
// whenever there are exactly 2 rows, so the caller can send a one-tap
// button message instead of a list that needs an extra "open" tap first
// (live finding, 2026-07-25: a 2-option ask forcing the list's "Choose"
// step read as one step too many, same lesson as the diet-picker fix).
// Categories with 3+ rows (dairy_free, eggless) or 4 rows (vegetarian,
// vegan) always stay list-only — WhatsApp caps buttons at 3, and dairy_free
// additionally has a row too long to fit a button title at all.
export function buildCategoryAsk(catId) {
  const cat = CATEGORIES[catId];
  const isAllergy = ALLERGY_CATEGORIES.includes(catId);
  const body = isAllergy
    ? `I've flagged ${cat.label.replace(' allergy', '').toLowerCase()} a couple of times — want me to always call that out for you?`
    : `I've noticed a few things I'd flag for ${cat.label} — want me to start checking labels against that automatically?`;
  const rows = cat.pickerRows.map((title) => ({ id: title, title }));
  // The button's id stays the FULL row title even where its display title is
  // shortened to fit WhatsApp's 20-char cap ("None — just this ingredient" →
  // "None"): the id is what resolution matches on, and it must keep naming
  // the row it came from.
  const buttons = rows.length === 2
    ? [{ id: rows[0].id, title: flagButtonTitle(rows[0].title) }, { id: rows[1].id, title: NONE_BUTTON_LABEL }]
    : null;
  const fallbackText = `${body}\n\n${rows.map((r) => `• ${r.title}`).join('\n')}`;
  return { body, buttonLabel: 'Choose', rows, buttons, fallbackText };
}

// Same rows/buttons as buildCategoryAsk, but a shorter, more direct nudge
// body — used when a free-text reply came back genuinely ambiguous
// (pending-registry.js's interpreter 'unclear' branch), instead of
// re-sending the original ask verbatim. Names the default it'll fall back
// to (flag it) so a second unclear reply still leaves the user knowing
// what happens, rather than looping the identical question forever.
export function buildCategoryReask(catId) {
  const cat = CATEGORIES[catId];
  const label = ALLERGY_CATEGORIES.includes(catId)
    ? cat.label.replace(' allergy', '').toLowerCase()
    : cat.label;
  const ask = buildCategoryAsk(catId);
  const body = `Are you sure? I can flag ${label} for you 🙏🏾`;
  // fallbackText must be rebuilt from THIS body, not inherited from ask —
  // otherwise a failed interactive send degrades to the ORIGINAL ask's
  // text, not the nudge that was actually intended (caught by hand-
  // inspecting the rendered output before deploying, 2026-07-25).
  const fallbackText = `${body}\n\n${ask.rows.map((r) => `• ${r.title}`).join('\n')}`;
  return { ...ask, body, fallbackText };
}

// Resolves a picked row LABEL (as stored in pending.choices) for the given
// category into the profile-write action. Returns { decline: true } for a
// "None" row, or null if the label isn't recognized (defensive — should
// never happen since choices always come from buildCategoryAsk's own rows).
export function resolveCategoryPick(catId, label) {
  if (isNoneRow(label)) return { decline: true };
  if (label === 'Both') {
    const cat = CATEGORIES[catId];
    const [firstLabel, secondLabel] = cat.pickerRows.filter((r) => r !== 'Both' && !isNoneRow(r));
    const first = ROW_ACTIONS[firstLabel];
    const second = ROW_ACTIONS[secondLabel];
    if (!first || !second) return null;
    return mergeActions(first, second);
  }
  return ROW_ACTIONS[label] || null;
}
