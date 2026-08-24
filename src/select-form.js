// ============================================
// select-form.js — the hosted select-form's model + page
// (PRD-select-form.md §4, §5, §6, §9, §9.1, §9.2).
//
// buildSelectModel is PURE: (user, { mode, taggedIngredients }) -> a
// JSON-serializable model. renderSelectPage turns that model into the
// self-contained HTML document. Split the same way profile-edit.js splits
// judgment from wording: this file decides WHAT is on each screen; the HTML
// string at the bottom only decides how it looks.
// ============================================

import { TAGS, CATEGORIES, TIERS } from './watchlist.js';
import { REMOVABLE_CATEGORIES, hasConfirmedDiet, overlayCategoryFor } from './profiles.js';
import { categoryRuleId, parseRuleId, isRestricted, promoteToCategoryRule } from './profile-edit.js';
import { removableRules, ruleTitle } from './profile-view.js';
import { flaggableFromScan } from './rule-add.js';
import { scanSuggestsTradition, traditionAskEligible } from './tradition-ask.js';
import { DIET_PICKLIST, dietRowsFor } from './onboarding.js';

const TRADITION_CATEGORY_IDS = ['jain', 'baps'];

// ── Screen 1 — Allergies ────────────────────────────────────────────────────

// The eight REMOVABLE_CATEGORIES, plus every rule the user already holds,
// EXCLUDING the current overlay's variance points (§4.1.1 — those belong to
// screen 3; showing one on both screens would let it be submitted checked on
// one and unchecked on the other). This is also the eligibility set for
// submission (§9) — exported separately so select-apply.js's allowlist can
// never drift from what screen 1 actually renders.
export function screen1EligibleIds(user) {
  const currentOverlayCat = overlayCategoryFor(user);
  const overlayVariance = new Set(
    currentOverlayCat ? (CATEGORIES[currentOverlayCat]?.variancePoints || []) : []
  );
  const held = removableRules(user).filter((ruleId) => {
    const { kind, id } = parseRuleId(ruleId);
    return !(kind === 'tag' && overlayVariance.has(id));
  });
  const eightIds = REMOVABLE_CATEGORIES.map(categoryRuleId);
  return { eightIds, held, all: new Set([...eightIds, ...held]) };
}

// Every ALLERGY-tier tag actually present in what was scanned, promoted the
// same way a flag would be (§4.2's "held AND in scan" row) — deliberately
// NOT flaggableFromScan, which excludes anything already restricted (it
// answers "what's offerable", not "what's in this product"). A tag already
// held by the user still deserves its "just scanned" badge; flaggableFromScan
// would silently drop it, since from an OFFER's point of view there's
// nothing left to ask.
function scanHighlightIds(user, taggedIngredients) {
  const tags = (taggedIngredients || [])
    .map((ing) => ing?.tag)
    .filter((tag) => tag && !tag.includes(':') && TAGS[tag]?.tier === TIERS.ALLERGY);
  return new Set(tags.map(promoteToCategoryRule));
}

// §4.1 — screen 1 replaces the WhatsApp removal picker, so it must never
// show less than that picker did.
export function buildScreen1Rows(user, { mode, taggedIngredients } = {}) {
  const { eightIds, held, all: eligibleIds } = screen1EligibleIds(user);
  const heldIds = new Set(held);

  // Only ALLERGY-tier scan hits highlight on screen 1 (§4.0) — a tradition
  // ingredient (onion, potato) from the same scan belongs to screens 2/3,
  // never to this one.
  const scanIds = mode === 'scan' ? scanHighlightIds(user, taggedIngredients) : new Set();

  const allIds = new Set([...eligibleIds, ...scanIds]);

  // Order (§4.1): highlighted first, then held, then the remaining eight —
  // within a group, categories-first/removableRules order is preserved.
  const orderIndex = new Map();
  [...eightIds, ...held].forEach((id, i) => { if (!orderIndex.has(id)) orderIndex.set(id, i); });

  const rows = [...allIds].map((id) => ({
    id,
    title: ruleTitle(id),
    checked: heldIds.has(id),
    highlighted: scanIds.has(id),
  }));
  rows.sort((a, b) => {
    const rank = (r) => (r.highlighted ? 0 : r.checked ? 1 : 2);
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return (orderIndex.get(a.id) ?? 999) - (orderIndex.get(b.id) ?? 999);
  });
  return rows;
}

// §4.0 — always shown in profile-edit mode; in scan mode, only when the scan
// actually surfaced something allergy-tier to OFFER — flaggableFromScan, not
// the (deliberately broader) highlight set above. A tag the user already
// holds still gets its badge if the screen is showing for some other reason,
// but its presence alone must not be what opens the screen: there is nothing
// left to decide about it. A scan whose flaggable set is purely tradition
// ingredients has nothing to ask here either, and the form opens on screen 2.
export function screen1Visible(user, mode, taggedIngredients) {
  if (mode === 'profile_edit') return true;
  return flaggableFromScan(user, taggedIngredients || [])
    .some((tag) => TAGS[tag]?.tier === TIERS.ALLERGY);
}

// ── Screen 2 — Diet ─────────────────────────────────────────────────────────

// The DIET_PICKLIST row id matching this user's CURRENT diet, or null if
// they have none confirmed. Read-only mirror of the field computation in
// pending-registry.js's resolveDietPick/resolveDietPickFreeText — this only
// has to answer "what should start pre-selected", never write anything.
export function currentDietRowId(user) {
  if (user?.religious_overlay === 'jain') return 'Jain';
  if (user?.religious_overlay === 'swaminarayan') return 'Swaminarayan';
  // confirmed_profiles, not base_diet (2026-08-13, found writing this file):
  // base_diet defaults to 'vegetarian' in the DB for EVERY user, picked or
  // not (migration 007) — it is not a confirmation signal, which is exactly
  // why hasConfirmedDiet(profiles.js) reads confirmed_profiles instead. A
  // diet pick writes the SAME field (resolveDietPickFreeText/resolveDietPick
  // in pending-registry.js), so reading base_diet here disagreed with
  // hasConfirmedDiet about whether a diet was ever actually confirmed.
  const confirmed = Array.isArray(user?.confirmed_profiles) ? user.confirmed_profiles : [];
  if (confirmed.includes('vegetarian')) return 'Vegetarian';
  if (confirmed.includes('eggetarian')) return 'Eggetarian';
  if (confirmed.includes('vegan')) return 'Vegan';
  return null; // non_vegetarian has no row on this list (§5.1), or truly unconfirmed
}

// "Skip for now" only offered to a user with no confirmed diet (§5.1) — it
// means "don't ask", and showing it to someone switching an existing diet
// invites the wrong tap (that outcome is already the diet they hold).
export function buildScreen2Rows(user) {
  const currentId = hasConfirmedDiet(user) ? currentDietRowId(user) : null;
  // dietRowsFor owns the "Skip for now" rule now (onboarding.js) — it was
  // duplicated here and NOT applied on either WhatsApp picker, which is how
  // the two surfaces came to offer different options for the same question.
  return dietRowsFor(user)
    .map((r) => ({ id: r.id, title: r.title, checked: r.id === currentId }));
}

// §5.0 — shown when a diet is still owed, OR a tradition question is open;
// always shown in profile-edit mode (§3.5).
export function screen2Visible(user, { mode, taggedIngredients } = {}) {
  if (mode === 'profile_edit') return true;
  if (!hasConfirmedDiet(user)) return true;
  return traditionAskEligible(user) && scanSuggestsTradition(taggedIngredients || []);
}

// ── Screen 3 — Tradition detail ─────────────────────────────────────────────

// Both traditions' variance points, always (§6.4) — the pick happens
// client-side on screen 2, so the server can't know which set to render and
// ships both; the client reveals whichever matches the radio, and the server
// re-validates on submit against whichever was actually sent (select-apply.js).
//
// Checked state (§6.2): a tradition the user does NOT currently hold starts
// ALL CHECKED (the strict default for a fresh pick — §6.2.1). A tradition
// they DO currently hold shows their actual state — an unchecked row is an
// existing 'allow' override, not a rule the app is about to silently turn
// back on.
// Screen-3 row labels (2026-08-14). ruleTitle humanizes a tag id, which is
// right where a rule is named in passing ("I'll stop flagging Potato") but
// wrong on a form someone is reading to DECIDE: "Multi seeded" and "Other
// root veg" do not tell you what is in them, and "Ginger turmeric dried"
// hides the one distinction that matters — dried is permitted by default,
// fresh is not (see the GINGER note in watchlist.js).
//
// Overrides only, and only for this screen. ruleTitle stays exactly as it is
// for every other surface; a tag with no entry here falls through to it, so
// adding a variance point can never leave a blank row.
const SCREEN3_LABELS = {
  onion: 'Onion',
  garlic: 'Garlic',
  potato: 'Potato',
  leafy_veg: 'Leafy veg (spinach, methi, coriander, mint, cabbage, kale)',
  brinjal_figs: 'Brinjal & figs',
  other_root_veg: 'Root vegetables (carrot, beetroot, radish, yam, taro…)',
  multi_seeded: 'Multi-seeded fruit (tomato, cucumber, okra, capsicum…)',
  yeast_fermented: 'Yeast & fermented (vinegar, idli/dosa, soy sauce)',
  sprouted_pulses: 'Sprouted pulses',
  ginger_turmeric_dried: 'Ginger / turmeric powder (dried only)',
  ginger_turmeric_fresh: 'Fresh ginger / turmeric root',
  mushroom: 'Mushrooms / fungi',
  honey: 'Honey',
};

export function screen3Label(tag) {
  return SCREEN3_LABELS[tag] || ruleTitle(tag);
}

export function buildScreen3Traditions(user) {
  const currentOverlayCat = overlayCategoryFor(user);
  const out = {};
  for (const catId of TRADITION_CATEGORY_IDS) {
    const cat = CATEGORIES[catId];
    if (!cat) continue;
    const isCurrent = currentOverlayCat === catId;
    out[catId] = {
      label: cat.label,
      rows: (cat.variancePoints || []).map((tag) => ({
        id: tag,
        title: screen3Label(tag),
        checked: isCurrent ? isRestricted(user, tag) : true,
      })),
    };
  }
  return out;
}

// ── The whole model ──────────────────────────────────────────────────────────

// mode: 'scan' | 'profile_edit' — decided by the caller and baked into the
// stored session (select-session.js), never re-derived from the page itself.
//
// hideDiet (2026-08-14) — force screen 2 off for a link sent to someone who
// has JUST answered the diet question (pending-registry.js's
// offerAllergyForm). Re-presenting the picker they used seconds ago is
// redundant, so that link opens on allergies alone.
//
// A flag rather than a third mode, deliberately: `mode` is a stored column
// with a CHECK constraint (migration 024) and carries the session's SECURITY
// context — §3.5's "scan context never leaks into profile-edit mode" — which
// is genuinely profile_edit here. A new value there would mean a schema change
// in both Supabase projects to alter which SCREEN renders, which is not what
// that column is for.
//
// Screen 3 follows automatically: the client only seeds `state.diet` when
// screen 2 is visible, and screen 3 is ordered on that value, so hiding the
// diet hides the tradition detail with it. That matches what a WhatsApp
// tradition pick already does — it applies the strict default and customizes
// through the contextual asks, not through this form.
// traditionOnly (2026-08-14) — the follow-up sent right after someone picks
// Jain or Swaminarayan: open on the tradition detail and NOTHING else. They
// just answered the diet question, and allergies are a separate conversation
// that would bury the thing this link exists for.
//
// `screen3.forced` is what makes screen 3 reachable with screen 2 hidden. The
// client normally seeds the diet only from a VISIBLE screen 2, deliberately —
// otherwise screen 3 would appear on any scan-mode visit by a user who simply
// happens to be Jain. This flag is the explicit opt-in that gate was missing,
// not a removal of it.
export function buildSelectModel(
  user,
  { mode, taggedIngredients = [], hideDiet = false, traditionOnly = false } = {},
) {
  const screen1Rows = buildScreen1Rows(user, { mode, taggedIngredients });
  const screen2Rows = buildScreen2Rows(user);
  const traditions = buildScreen3Traditions(user);
  return {
    mode,
    screen1: {
      visible: !traditionOnly && screen1Visible(user, mode, taggedIngredients),
      rows: screen1Rows,
    },
    screen2: {
      visible: !hideDiet && !traditionOnly && screen2Visible(user, { mode, taggedIngredients }),
      rows: screen2Rows,
    },
    screen3: { traditions, initialOverlay: overlayCategoryFor(user), forced: traditionOnly },
  };
}

// The ids screen 1 is allowed to submit for THIS user (§9) — exactly the same
// set screen1EligibleIds renders, so the allowlist can never be looser or
// tighter than what the page actually showed. Built fresh from the live user
// on submit (select-apply.js), never from the stored snapshot — a scan-
// suggested id from the session's own prefill is allowed too (a legitimately
// offered row this fresh computation wouldn't know about), which the caller
// unions in separately.
export function allowedScreen1Ids(user) {
  return screen1EligibleIds(user).all;
}

export const DIET_ROW_IDS = new Set(DIET_PICKLIST.rows.map((r) => r.id));

// ── HTML escaping (two different jobs — §9.2) ───────────────────────────────

// For text written into HTML markup.
export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// For the model embedded inside <script type="application/json">. HTML-
// escaping is wrong here twice over: browsers don't decode entities inside a
// script tag, and the actual risk is the literal text `</script>` ending the
// block early — not `<` in general. JSON.stringify first (so the result is
// guaranteed valid JSON), then defuse every `<`.
export function embedJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

// ── Status page (§8) — bad/expired/used token, or a server error on GET ────
// Deliberately the SAME rendering for all three (§8: "never distinguish, it
// leaks whether a token exists"), and deliberately minimal — there is no
// model to embed, so none of the §9.2 escaping machinery is needed here.
export function renderStatusPage(message) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Update your settings</title>
<style>${PAGE_STYLE}
</head>
<body>
<p>${escapeHtml(message)}</p>
</body>
</html>`;
}

// ── The page ─────────────────────────────────────────────────────────────────

const PAGE_STYLE = `
:root {
  color-scheme: light dark;
  /* Accent green, split in two because one value cannot pass WCAG AA in both
     modes (W8, docs/SPEC_UX_REMEDIATION_2026-08-24.md). The old #0a7 measured
     2.99:1 on white — failing as link text AND as the submit button's fill,
     which carries white text and so fails in dark mode too, where the fill
     never changed.

     --accent      green used as TEXT, border or outline. Must clear 4.5:1
                   against the mode's own background, so it flips:
                   #067a55 on white = 5.35:1, #00aa77 on #121212 = 6.26:1.
     --accent-solid  the submit button's fill, which always carries white
                   text. Fixed in both modes: white on #067a55 = 5.35:1.
                   Do NOT point this at --accent — the dark-mode value would
                   drop the button back to 2.99:1. */
  --accent: #067a55;
  --accent-solid: #067a55;
}
@media (prefers-color-scheme: dark) { :root { --accent: #00aa77; } }
* { box-sizing: border-box; }
body {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  max-width: 32rem; margin: 0 auto; padding: 1.25rem 1rem 3rem;
  color: #1a1a1a; background: #fff; line-height: 1.45;
}
@media (prefers-color-scheme: dark) { body { color: #f0f0f0; background: #121212; } }
h1 { font-size: 1.25rem; margin: 0.25rem 0 0.25rem; }
.subhead { color: #666; font-size: 0.92rem; margin-bottom: 1.1rem; }
@media (prefers-color-scheme: dark) { .subhead { color: #aaa; } }
.back { display: inline-block; margin-bottom: 0.75rem; color: var(--accent); text-decoration: none; font-size: 0.95rem; }
.dots { display: flex; gap: 6px; margin-bottom: 0.9rem; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #ccc; }
.dot.filled { background: var(--accent); }
fieldset { border: none; padding: 0; margin: 0 0 1.25rem; }
legend { font-weight: 600; padding: 0; margin-bottom: 0.5rem; }
.row {
  display: flex; align-items: flex-start; gap: 0.6rem; padding: 0.7rem 0.5rem;
  border-radius: 10px; cursor: pointer; min-height: 44px;
}
.row.highlighted { background: #fff3cd; }
@media (prefers-color-scheme: dark) { .row.highlighted { background: #4a3c12; } }
.row input { width: 20px; height: 20px; flex-shrink: 0; margin-top: 2px; }
.row input:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
.row .label { flex: 1; }
.badge { display: block; font-size: 0.78rem; color: #8a6d00; margin-top: 2px; }
@media (prefers-color-scheme: dark) { .badge { color: #e0c25a; } }
.btn {
  display: block; width: 100%; padding: 0.85rem; border-radius: 10px; border: none;
  background: var(--accent-solid); color: #fff; font-size: 1rem; font-weight: 600; cursor: pointer;
  margin-top: 0.5rem;
}
.btn:disabled { opacity: 0.6; }
.btn:focus-visible { outline: 3px solid #06503f; outline-offset: 2px; }
.error {
  background: #fde2e2; color: #7a1212; padding: 0.7rem 0.9rem; border-radius: 10px;
  margin-bottom: 1rem; font-size: 0.92rem;
}
@media (prefers-color-scheme: dark) { .error { background: #4a1414; color: #ffb3b3; } }
.overlay {
  position: fixed; inset: 0; background: rgba(0,0,0,0.5); display: flex;
  align-items: center; justify-content: center; padding: 1rem;
}
.dialog {
  background: #fff; color: #1a1a1a; border-radius: 12px; padding: 1.25rem; max-width: 26rem;
}
@media (prefers-color-scheme: dark) { .dialog { background: #1e1e1e; color: #f0f0f0; } }
.dialog .btn.secondary { background: transparent; color: var(--accent); border: 1px solid var(--accent); }
.screen { display: none; }
.screen.active { display: block; }
</style>`;

// Rendered directly from the model — never a hand-written screen. The client
// script is intentionally small and framework-free (§9: "one self-contained
// HTML document ... no framework").
export function renderSelectPage(model, token) {
  const modelJson = embedJson(model);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Update your settings</title>
<style>${PAGE_STYLE}
</head>
<body>
<div id="app"></div>
<script type="application/json" id="select-model">${modelJson}</script>
<script>
(function () {
  var model = JSON.parse(document.getElementById('select-model').textContent);
  var token = ${JSON.stringify(token)};

  // §9.2 — hold the token in memory + sessionStorage, strip it from the URL.
  // A pull-to-refresh must not turn a perfectly live link into "already used".
  try {
    if (token) sessionStorage.setItem('select_token', token);
    if (window.history && window.history.replaceState) {
      window.history.replaceState({}, '', '/select');
    }
  } catch (e) { /* sessionStorage unavailable — leave the token in the URL */ }
  function currentToken() {
    if (token) return token;
    try { return sessionStorage.getItem('select_token'); } catch (e) { return null; }
  }

  var state = {
    screen1: {},
    diet: null,
    variance: {},
  };
  model.screen1.rows.forEach(function (r) { state.screen1[r.id] = r.checked; });
  // Only seed the diet pick from a pre-checked row when screen 2 is actually
  // shown. If it isn't (a scan-mode user with a settled diet and no open
  // tradition question), there is no pick happening this visit, and screen 3
  // must not appear just because the stored diet happens to be Jain/BAPS.
  // ...or when screen 3 was opened deliberately (traditionOnly), where the
  // stored diet IS the subject of the visit rather than an accident of it.
  if (model.screen2.visible || model.screen3.forced) {
    model.screen2.rows.forEach(function (r) { if (r.checked) state.diet = r.id; });
  }
  ['jain', 'baps'].forEach(function (cat) {
    var t = model.screen3.traditions[cat];
    if (!t) return;
    state.variance[cat] = {};
    t.rows.forEach(function (r) { state.variance[cat][r.id] = r.checked; });
  });

  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    for (var k in attrs || {}) {
      var v = attrs[k];
      if (v == null) continue;
      if (k === 'class') el.className = v;
      else if (k.indexOf('on') === 0) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    (children || []).forEach(function (c) {
      if (c == null) return;
      el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return el;
  }

  function dietPicksTradition(id) { return id === 'Jain' || id === 'Swaminarayan'; }
  function dietToOverlayCat(id) { return id === 'Jain' ? 'jain' : id === 'Swaminarayan' ? 'baps' : null; }

  // Screen 3 shows whenever the CURRENT diet pick (from screen 2's radio
  // state, which starts pre-selected to the user's existing diet — see the
  // seeding above) is Jain or Swaminarayan. That one condition covers both
  // §6.0 cases at once: a fresh pick this visit, or an existing tradition
  // shown because profile-edit mode's screen 2 is always visible and starts
  // pre-selected to it.
  function screenOrder() {
    var order = [];
    if (model.screen1.visible) order.push('screen1');
    if (model.screen2.visible) order.push('screen2');
    if (dietToOverlayCat(state.diet)) order.push('screen3');
    return order;
  }

  var current = 0;

  function rowEl(row, groupName, inputType, onChange) {
    var input = h('input', {
      type: inputType, name: groupName, id: groupName + '_' + row.id, onchange: onChange,
    });
    input.checked = !!row.checked;
    var badge = row.highlighted ? h('span', { class: 'badge' }, ['\\u00b7just scanned\\u00b7']) : null;
    var label = h('label', { class: 'row' + (row.highlighted ? ' highlighted' : ''), for: input.id },
      [input, h('span', { class: 'label' }, [row.title, badge])]);
    return label;
  }

  function renderScreen1() {
    var legend = h('legend', {}, ['What should I watch for?']);
    var sub = [ 'Nothing is saved until you tap Save.', h('br'), 'Checked items get flagged on every scan.' ];
    if (model.mode === 'scan') sub.push(h('br'), 'Highlighted ones turned up in what you just scanned.');
    var fs = h('fieldset', {}, [legend]);
    model.screen1.rows.forEach(function (row) {
      var el = rowEl({ id: row.id, title: row.title, checked: state.screen1[row.id], highlighted: row.highlighted },
        'screen1', 'checkbox', function (e) { state.screen1[row.id] = e.target.checked; });
      fs.appendChild(el);
    });
    return h('div', {}, [
      h('h1', {}, ['What should I watch for?']),
      h('p', { class: 'subhead' }, sub),
      fs,
    ]);
  }

  function renderScreen2() {
    var fs = h('fieldset', {}, [h('legend', {}, ['What do you follow?'])]);
    model.screen2.rows.forEach(function (row) {
      var el = rowEl({ id: row.id, title: row.title, checked: state.diet ? state.diet === row.id : row.checked },
        'screen2', 'radio', function () { state.diet = row.id; rerender(); });
      fs.appendChild(el);
    });
    return h('div', {}, [
      h('h1', {}, ['What do you follow?']),
      h('p', { class: 'subhead' }, ["I'll check every scan against this."]),
      fs,
    ]);
  }

  function renderScreen3() {
    var cat = dietToOverlayCat(state.diet);
    var t = model.screen3.traditions[cat];
    var fs = h('fieldset', {}, [h('legend', {}, ['A few things families differ on'])]);
    if (t) {
      t.rows.forEach(function (row) {
        var checked = state.variance[cat] && (row.id in state.variance[cat]) ? state.variance[cat][row.id] : row.checked;
        var el = rowEl({ id: row.id, title: row.title, checked: checked, highlighted: false },
          'screen3_' + cat, 'checkbox', function (e) {
            state.variance[cat] = state.variance[cat] || {};
            state.variance[cat][row.id] = e.target.checked;
          });
        fs.appendChild(el);
      });
    }
    return h('div', { 'data-tradition': cat || '' }, [
      h('h1', {}, ['A few things families differ on']),
      h('p', { class: 'subhead' }, ['These are flagged by default. Uncheck anything you do eat.']),
      fs,
    ]);
  }

  function isLastScreen(order, i) { return i === order.length - 1; }

  function nextLabel(order, i) { return isLastScreen(order, i) ? 'Save' : 'Next \\u2192'; }

  function rerender() {
    var order = screenOrder();
    if (current >= order.length) current = order.length - 1;
    var app = document.getElementById('app');
    app.innerHTML = '';
    if (window.__selectError) app.appendChild(h('div', { class: 'error' }, [window.__selectError]));
    var dots = h('div', { class: 'dots' });
    order.forEach(function (_, i) { dots.appendChild(h('span', { class: 'dot' + (i <= current ? ' filled' : '') })); });
    if (current > 0) {
      app.appendChild(h('a', { class: 'back', href: '#', onclick: function (e) { e.preventDefault(); current -= 1; rerender(); } }, ['\\u2190 Back']));
    }
    app.appendChild(dots);
    var name = order[current];
    var body = name === 'screen1' ? renderScreen1() : name === 'screen2' ? renderScreen2() : renderScreen3();
    app.appendChild(body);
    var btn = h('button', { class: 'btn', onclick: function () { advance(order); } }, [nextLabel(order, current)]);
    app.appendChild(btn);
  }

  function advance(order) {
    if (isLastScreen(order, current)) { trySubmit(); return; }
    current += 1;
    rerender();
  }

  function collectPayload() {
    var screen1 = Object.keys(state.screen1).filter(function (id) { return state.screen1[id]; });
    var variance = null;
    var cat = dietToOverlayCat(state.diet);
    if (cat && state.variance[cat]) {
      variance = { tradition: cat, ids: Object.keys(state.variance[cat]).filter(function (id) { return state.variance[cat][id]; }) };
    }
    return { screen1Checked: screen1, diet: state.diet || null, variance: variance };
  }

  function trySubmit(force) {
    var payload = collectPayload();
    var btn = document.querySelector('.btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Saving\\u2026'; }
    // A bounded timeout, not just a bare fetch (found live, 2026-08-13): if
    // the connection dies mid-request, some mobile browsers leave the fetch
    // promise pending forever rather than rejecting it — the button would
    // stay stuck disabled/"Saving…" with no error and no way to retry short
    // of a full reload. 20s is generous for a small JSON POST on a bad
    // connection; AbortController turns a hang into a normal rejection,
    // which the existing .catch() below already handles correctly.
    var controller = ('AbortController' in window) ? new AbortController() : null;
    var timeoutId = controller ? setTimeout(function () { controller.abort(); }, 20000) : null;
    fetch('/api/select', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: currentToken(), payload: payload, confirmed: !!force }),
      signal: controller ? controller.signal : undefined,
    }).then(function (res) {
      if (timeoutId) clearTimeout(timeoutId);
      return res.json().then(function (data) { return { status: res.status, data: data }; });
    })
      .then(function (r) {
        if (r.status === 409 && r.data && r.data.confirm) {
          showConfirm(r.data.confirm, function () { trySubmit(true); });
          return;
        }
        if (r.status !== 200 || !r.data || !r.data.ok) {
          window.__selectError = "Couldn't save that. Your settings haven't changed \\u2014 try again.";
          if (btn) { btn.disabled = false; }
          rerender();
          return;
        }
        showSaved(r.data);
      })
      .catch(function () {
        if (timeoutId) clearTimeout(timeoutId);
        window.__selectError = "Couldn't save that. Your settings haven't changed \\u2014 try again.";
        if (btn) { btn.disabled = false; }
        rerender();
      });
  }

  function showConfirm(confirm, onYes) {
    var overlay = h('div', { class: 'overlay' });
    var dialog = h('div', { class: 'dialog' }, [
      h('p', {}, [confirm.body]),
      h('button', { class: 'btn', onclick: function () { document.body.removeChild(overlay); onYes(); } }, [confirm.yesLabel || 'Yes, save it']),
      h('button', { class: 'btn secondary', onclick: function () { document.body.removeChild(overlay); var btn = document.querySelector('.btn'); if (btn) btn.disabled = false; } }, ['Go back']),
    ]);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
  }

  function showSaved(data) {
    var app = document.getElementById('app');
    app.innerHTML = '';
    var lines = (data.confirmationLines || []).map(function (l) { return h('p', {}, [l]); });
    app.appendChild(h('h1', {}, [data.headline || '\\u2705 Saved.']));
    lines.forEach(function (l) { app.appendChild(l); });
    // wa.me/<number> (found live, 2026-08-14 — the bare https://wa.me tried
    // first confused WhatsApp's own Universal Link router into "This link
    // cannot be opened", shown inside WhatsApp itself rather than falling
    // back to the browser). data.waLink now carries the real per-environment
    // number, built server-side (select-route.js) from
    // env.SELECT_FORM_WA_NUMBER — never guessed client-side. If the server
    // omitted it (var unset on some environment), fall back to plain text
    // rather than a link that might not work: the confirmation message is
    // already sent server-side (§7.8) regardless of this button.
    if (data.waLink) {
      app.appendChild(h('a', { class: 'btn', style: 'text-align:center;text-decoration:none;display:block', href: data.waLink }, ['Head back to WhatsApp']));
    } else {
      app.appendChild(h('p', { class: 'subhead' }, ['You can close this and go back to WhatsApp.']));
    }
  }

  rerender();
})();
</script>
</body>
</html>`;
}
