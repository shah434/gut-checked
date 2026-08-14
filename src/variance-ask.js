// ============================================
// variance-ask.js — contextual Jain variance-point override ask (P1-46,
// docs/PRD.md F4 — part of the Jain engine migration, Phase 2/4).
//
// Once Jain moves off the strictness-level engine onto the structured
// watchlist one (migration Phase 3, not yet shipped — this module is
// built and tested in isolation first, same "inert infra before wiring
// in" pattern as the ask-queue governor), Jain defaults to the STRICTEST
// ruleset: every variance-point ingredient restricted. This is how users
// loosen it contextually — the moment a scan's verdict hinges on a
// variance-point tag (root vegetables, onion/garlic, mushroom, honey,
// sprouted pulses, fermented, brinjal/figs), ask right there:
// "contains potato — is that ok for you? [Avoid it always] [It's fine for me]".
//
// Two-button, verb-restating labels (P1-32) — never Yes/No, which a
// low-attention reply answers against the wrong implied question.
// ============================================

import { CATEGORIES } from './watchlist.js';
import { overlayCategoryFor } from './profiles.js';
import { canAsk } from './ask-ledger.js';

// Human-readable phrasing for each variance-point tag — short, generic
// concept names (not the specific ingredient text as scanned), matching
// the tone of CATEGORIES' own labels. Deliberately NOT derived from the
// scanned ingredient's exact printed name ("Potato Starch") — the ask is
// about the CONCEPT the user is customizing, not the specific product.
const VARIANCE_LABELS = {
  potato: 'potato',
  other_root_veg: 'root vegetables',
  onion: 'onion',
  garlic: 'garlic',
  mushroom: 'mushroom',
  honey: 'honey',
  brinjal_figs: 'eggplant/figs',
  yeast_fermented: 'fermented ingredients',
  sprouted_pulses: 'sprouted pulses',
  // Added 2026-08-14 with the Jain form's expanded option list. Without an
  // entry here varianceLabel falls back to the raw tag id, which would put
  // "Ginger_turmeric_dried" in front of a user.
  leafy_veg: 'leafy vegetables',
  multi_seeded: 'multi-seeded vegetables',
  ginger_turmeric_dried: 'dried ginger/turmeric',
  ginger_turmeric_fresh: 'fresh ginger/turmeric',
};

// Is this tag one of THIS user's own overlay's documented variance points?
// Resolved via overlayCategoryFor (profiles.js) — jain and baps each carry
// their own variancePoints list (deliberately different sets — see
// watchlist.js's CATEGORIES.baps comment for why onion/garlic are a variance
// point for BAPS but not Jain), never hand-duplicated here.
// Shared label lookup so callers outside this file (pending-registry.js's
// multi-toggle confirmation) don't hand-duplicate VARIANCE_LABELS.
export function varianceLabel(tag) {
  return VARIANCE_LABELS[tag] || tag;
}

// Capitalized variant for standalone display (list-picker row titles,
// Flow checkbox option titles) — deliberately separate from varianceLabel
// itself, since that's also used mid-sentence ("I flagged potato above by
// default...") where a capital would read oddly.
export function varianceLabelCapitalized(tag) {
  const label = varianceLabel(tag);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function isOverlayVariancePoint(tag, user) {
  if (!tag) return false;
  const categoryId = overlayCategoryFor(user);
  return !!categoryId && (CATEGORIES[categoryId]?.variancePoints || []).includes(tag);
}

// Given a JUST-COMPUTED verdict (verdict-eval.js's evaluateVerdict output)
// and the user it was computed for, find the tag (if any) worth asking a
// contextual override for. Reuses evald.deciding — the single most
// relevant, timely thing to ask about, not a separate re-scan of every
// tagged ingredient. Returns null when there's nothing to ask (no
// variance-point tag decided this verdict, or the user already has an
// override or previously declined this exact tag).
// `ledger` (ask-ledger.js, 2026-07-27) subsumes the declined_asks check —
// and adds the case it never covered, an ask the user simply ignored. The
// appearance count is flag_hits for this tag, i.e. how many scans have
// actually contained it, which is the only honest clock for "have they had
// enough chances to answer this". Passing null keeps the pre-ledger
// behaviour for callers not yet migrated.
export function findVariancePointToAsk(evald, user, ledger = null) {
  const tag = evald?.deciding?.tag;
  if (!isOverlayVariancePoint(tag, user)) return null;

  const overrides = Array.isArray(user?.ingredient_overrides) ? user.ingredient_overrides : [];
  if (overrides.some((o) => o?.tag === tag)) return null; // already has an override, either direction

  if (ledger) {
    const appearances = Number(user?.flag_hits?.[tag]) || 0;
    if (!canAsk(ledger, tag, appearances)) return null;
  } else {
    const declined = Array.isArray(user?.declined_asks) ? user.declined_asks : [];
    if (declined.includes(tag)) return null; // already said "avoid it always"
  }

  return tag;
}

// Builds the 2-button ask payload for a single tag. Row/button ids are
// the typed tokens the pending reply handler matches on ('avoid'/'fine'),
// same convention as every other tap-or-type ask in this codebase.
// Body wording (2026-07-25 live-testing fix): the verdict just shown ABOVE
// this ask already gave a definitive ❌/conflict call using the strict-by-
// default assumption — the old "Contains potato — is that ok for you?"
// phrasing read as if the bot hadn't already decided, re-litigating a
// question the user just saw answered. This is really a DIFFERENT, forward-
// looking question ("was that default right for you, going forward?"), so
// it now says so explicitly instead of repeating the same shape of question.
export function buildVarianceAsk(tag) {
  const label = VARIANCE_LABELS[tag] || tag;
  return {
    body: `I flagged ${label} above by default — is that right for you, or is ${label} actually fine to eat?`,
    buttons: [
      { id: 'avoid', title: 'Avoid it always' },
      { id: 'fine', title: "It's fine for me" },
    ],
  };
}

// Same buttons, shorter and more direct body — used when a free-text reply
// came back genuinely ambiguous (pending-registry.js's interpreter
// 'unclear' branch), instead of re-sending the original ask verbatim.
// Names the default it'll fall back to (flag it — the strict-by-default
// posture every overlay already starts from) so a second unclear reply
// still leaves the user knowing what happens.
export function buildVarianceReask(tag) {
  const label = VARIANCE_LABELS[tag] || tag;
  return {
    body: `Are you sure? I can flag ${label} for you 🙏🏾`,
    buttons: [
      { id: 'avoid', title: 'Avoid it always' },
      { id: 'fine', title: "It's fine for me" },
    ],
  };
}

// Self-serve picker: every variance-point tag THIS user's overlay carries,
// with its current status, so a user can browse/edit their whole
// customization list at once instead of waiting for each ingredient to come
// up in a scan (the contextual ask above). Same underlying data
// (ingredient_overrides) and same tags (CATEGORIES[overlay].variancePoints)
// as the contextual path — this is just a different entry point into it,
// triggered by "change my diet" (rebuild-profile-update.js's ask_level
// branch) instead of a scan. Works for any overlay with variance points
// (jain, baps) via overlayCategoryFor — not hardcoded to Jain. Returns
// `tags` alongside `rows` in the SAME order, so the caller can store it as
// pending.choices — the reply handler resolves a numbered tap against THIS
// exact list, not a freshly recomputed one, so a mid-flight watchlist.js
// change can't shift what a stale pending record thinks was offered (same
// discipline as category_pick).
const WA_LIST_MAX_ROWS = 10;

export function buildOverlayCustomizePicker(user) {
  const overrides = Array.isArray(user?.ingredient_overrides) ? user.ingredient_overrides : [];
  const allowedTags = new Set(overrides.filter((o) => o?.action === 'allow').map((o) => o.tag));
  const categoryId = overlayCategoryFor(user);
  const tags = CATEGORIES[categoryId]?.variancePoints || [];
  // Description states the ACTION tapping this row takes, not just the
  // passive current state — a user tapped a row reading only "Currently:
  // avoided (default)" expecting that to REINFORCE avoiding it, not flip it
  // to allowed (caught live on staging testing). Tap is always a toggle;
  // the wording now says so explicitly on every row.
  // A row's id IS its tag (2026-07-27) — numbers are gone from every
  // user-facing option list, and this is the same discipline the rule-removal
  // picker moved to: a tap sends the row id, so a tap and a typed NAME
  // resolve through one path instead of two.
  // Jain went from 6 variance points to 13 on 2026-08-14, past WhatsApp's
  // 10-row cap — and sendList caps by SLICING, so without this the tail
  // (mushroom, honey…) would vanish with nothing said. Same discipline as
  // profile-view.js's buildRulePicker: cap, then say so.
  //
  // `tags` deliberately stays the FULL list, unlike that picker. Typing is a
  // first-class input here — the body teaches it — and it is the allowlist a
  // typed reply is matched against, so a held-back row must still resolve
  // when named. Every entry is a real variance point of this overlay either
  // way, so nothing unsafe becomes reachable.
  const shownTags = tags.slice(0, WA_LIST_MAX_ROWS);
  const hidden = tags.length - shownTags.length;
  const rows = shownTags.map((tag) => ({
    id: tag,
    title: varianceLabelCapitalized(tag),
    description: allowedTags.has(tag)
      ? 'Tap to avoid — currently allowed'
      : 'Tap to allow — currently avoided',
  }));
  return {
    // WhatsApp's list UI only lets you tap one row at a time (no native
    // multi-select) — typing is the only way to toggle more than one in a
    // single reply, so the body teaches that explicitly (2026-07-26, explicit
    // request: users need to toggle multiple at once). It now teaches NAMES
    // rather than "1, 3": a mistyped digit landed on a DIFFERENT ingredient
    // silently, and a bare digit sent for any unrelated reason could resolve
    // against an armed picker.
    // Digit-free on purpose: this list teaches typing NAMES, and a count in
    // the body is the nearest thing to reintroducing numbers to an option
    // list. It still says plainly that the list is not everything.
    body: hidden > 0
      ? 'Tap an ingredient to toggle it, or type a few at once (like "potato, honey") to toggle several.\n\n(A few more aren\'t listed — type any name and I\'ll toggle it.)'
      : 'Tap an ingredient to toggle it, or type a few at once (like "potato, honey") to toggle several:',
    buttonLabel: 'Customize',
    rows,
    tags,
  };
}

// Resolve a customize-picker reply to the tags it names. Returns [] when
// nothing matches, so the caller falls through to normal routing rather than
// acting on a guess.
//
// Accepts a tap (one row id), one or more typed names, or — for a picker
// armed before numbers were removed, which lives 30 minutes — bare digits
// against the offered order. Splits on commas, slashes and "and", then
// matches each fragment against the tag id or its label.
//
// An UNMATCHED fragment is dropped rather than failing the whole reply: a
// batch that names three ingredients and one typo should still toggle the
// three. An AMBIGUOUS fragment is dropped too — on a rule the user relies
// on, doing nothing beats doing the wrong thing.
export function matchVarianceReply(reply, tags) {
  const offered = Array.isArray(tags) ? tags : [];
  const raw = (reply || '').trim();
  if (!raw || !offered.length) return [];

  const norm = (s) => (s || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();

  // Exact row-id match first — that's a tap, and it must never be re-parsed
  // as prose (a tag like 'honey' is also a word someone might type).
  if (offered.includes(raw)) return [raw];

  // Split on separators only — NOT on whitespace, or "root vegetables" and
  // "sprouted pulses" would each shatter into fragments that match nothing.
  // The one exception is an all-digits fragment ("1 2"), which the legacy
  // numbered picker accepted space-separated; it's unambiguous because no
  // label contains a digit.
  const fragments = raw.split(/[,;/]|\band\b|\+/i)
    .flatMap((f) => (/^[\s\d]+$/.test(f) ? f.trim().split(/\s+/) : [f]));

  const out = [];
  for (const frag of fragments) {
    // Digits FIRST — `norm` strips them to the empty string, so checking
    // emptiness before this would silently drop every legacy numbered reply.
    const digits = frag.trim().match(/^([1-9])$/);
    if (digits) {
      const legacy = offered[Number(digits[1]) - 1];
      if (legacy) out.push(legacy);
      continue;
    }
    const t = norm(frag);
    if (!t) continue;
    const hits = offered.filter((tag) => norm(tag) === t || norm(varianceLabel(tag)) === t);
    if (hits.length === 1) { out.push(hits[0]); continue; }
    const partial = offered.filter((tag) => norm(varianceLabel(tag)).startsWith(t) || norm(tag).startsWith(t));
    if (partial.length === 1) out.push(partial[0]);
  }
  return [...new Set(out)];
}
