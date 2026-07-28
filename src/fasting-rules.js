// ============================================
// fasting-rules.js — code-driven fast rules + menu (flat: top 7)
// ============================================
// Deterministic. Code emits the menu and rules verbatim — the model never
// touches this flow (Haiku drifts on fixed menus). Option 8 (complex fasts)
// falls through to the prompt, which owns that sub-tree.
// Video links are placeholders for now — swap real URLs in RESOURCE below.
// ============================================

const ELDERS = `Your family's tradition may differ — confirm with your community elders 🙏🏾`;

// Per-fast YouTube resource links
const RESOURCES = {
  upvas_chovihar: `You can find the pachkhan here: 🎥 https://youtu.be/HbOW_otXCbA?si=2vffo2s2SjlQiGF3`,
  upvas_tivihar:  `You can find the pachkhan here: 🎥 https://youtu.be/Au27vybub2w?si=Oe5tyJwgTdovt5v8`,
  ekasan:         `You can find the pachkhan here: 🎥 https://youtu.be/aNsVfkYH-go`,
  ayambil:        `You can find the pachkhan here: 🎥 https://youtu.be/gA5qocBjQB8?si=9bacIZU3JgIkW8IR`,
  biyasan:        `You can find the pachkhan here: 🎥 https://youtu.be/aNsVfkYH-go`,
  chauvihar:      `You can find the pachkhan here: 🎥 https://youtu.be/2mleQQW5ML8?si=F4-ZRyjk_mBbQJYZ`,
  tivihar:        `You can find the pachkhan here: 🎥 https://youtu.be/zooJU5gN810?si=VIPXpmrZSBDjAPvD`,
  navkarsi:       `You can find the pachkhan here: 🎥 https://youtu.be/7xcyNkR1t64`,
};

// category → short rules text (copied from prompts.js USE_CASE_FASTING)
const FAST_RULES = {
  upvas_chovihar: `*Upvas Chovihar* — complete fast, no food and no water at all.`,
  upvas_tivihar:  `*Upvas Tivihar* — complete fast, no food whatsoever. Boiled water is allowed throughout the day.`,
  ekasan:    `*Ekasan* — one meal only, eaten before sunset. Full Jain dietary rules apply. No snacking before or after.`,
  ayambil:   `*Ayambil* — one bland meal. No dairy, oil, sugar, spices, or green vegetables. Only grains and pulses.`,
  biyasan:   `*Biyasan* — two meals only, both before sunset. Full Jain dietary rules apply to both.`,
  chauvihar: `*Chauvihar* — nothing after sunset, including water. Before sunset, full Jain rules apply.`,
  tivihar:   `*Tivihar* — nothing after sunset except boiled water. Before sunset, full Jain rules apply.`,
  navkarsi:  `*Navkarsi* — no food or water for 48 minutes after sunrise. After that, full Jain rules apply.`,
};

// Row order for both menus, and the one place the sequence is declared.
// Numbers are GONE from every user-facing surface (2026-07-27, explicit
// request) — see MENU_ROWS below for the display copy, and rulesForReply for
// what a reply may now say.
//
// The legacy digit → category map stays, and only for that: a `fast_pick`
// pending armed BEFORE this deployed offered a numbered list, lives 30
// minutes, and a user tapping one of its rows still sends '3'. Resolving
// that to Ekasan costs one lookup; refusing it would answer the wrong fast
// or none at all. Nothing renders from this.
const MENU_NUM = {
  1: 'upvas_chovihar', 2: 'upvas_tivihar', 3: 'ekasan', 4: 'ayambil',
  5: 'biyasan', 6: 'chauvihar', 7: 'tivihar', 8: 'navkarsi',
};

// category → { title, detail }. The single source for both the text menus
// and the interactive ones, so the two can no longer drift (they were
// hand-kept in sync as "VERBATIM" duplicates before).
const MENU_ROWS = [
  { id: 'upvas_chovihar', title: 'Upvas Chovihar', detail: 'no food, no water at all' },
  { id: 'upvas_tivihar',  title: 'Upvas Tivihar',  detail: 'no food, boiled water allowed' },
  { id: 'ekasan',         title: 'Ekasan',         detail: 'one meal before sunset' },
  { id: 'ayambil',        title: 'Ayambil',        detail: 'bland meal, no dairy/oil' },
  { id: 'biyasan',        title: 'Biyasan',        detail: 'two meals before sunset' },
  { id: 'chauvihar',      title: 'Chauvihar',      detail: 'nothing after sunset, including water' },
  { id: 'tivihar',        title: 'Tivihar',        detail: 'nothing after sunset, boiled water ok' },
  { id: 'navkarsi',       title: 'Navkarsi',       detail: 'no food 48 min after sunrise' },
];

const bullet = (r) => `• *${r.title}* — ${r.detail}`;

export const UPVAS_MENU = `Which type of Upvas?

${MENU_ROWS.slice(0, 2).map(bullet).join('\n')}

Type the name 🙏🏾`;

export const FAST_MENU = `What fast are you observing?

${MENU_ROWS.map(bullet).join('\n')}

Type the name of your fast, or just ask something else 🙏🏾`;

// Interactive forms of the two menus. A row's `id` IS the fast's category id
// (2026-07-27) — the same discipline the rule-removal picker moved to, and
// for the same reasons: a tap and a typed NAME now arrive as the same kind of
// token, so resolution is membership rather than index arithmetic. What the
// digits cost while they lasted: a typo landed on a DIFFERENT fast, and a
// bare digit sent for any unrelated reason could resolve against an armed
// picker. Rows and copy both derive from MENU_ROWS, so the interactive and
// text menus cannot drift.
export const FAST_MENU_LIST = {
  body: `What fast are you observing?

You can also type the name of your fast, or just ask something else 🙏🏾`,
  buttonLabel: 'Choose your fast',
  rows: MENU_ROWS.map((r) => ({ id: r.id, title: r.title, description: r.detail })),
  fallbackText: FAST_MENU,
};

export const UPVAS_MENU_BUTTONS = {
  body: `Which type of Upvas?

${MENU_ROWS.slice(0, 2).map(bullet).join('\n')}

Tap one, or type the name 🙏🏾`,
  buttons: MENU_ROWS.slice(0, 2).map((r) => ({ id: r.id, title: r.title })),
};

// Build the full reply for a known flat fast. null if not a flat-menu fast.
export function rulesFor(category) {
  const r = FAST_RULES[category];
  if (!r) return null;
  const link = RESOURCES[category];
  return `${r}${link ? `\n\n${link}` : ''}\n\n${ELDERS}`;
}

// number 1-8 → rules. 9+ / invalid → null (caller lets prompt handle).
// Legacy only — see MENU_NUM. New replies go through rulesForReply.
export function rulesForNumber(n) {
  const cat = MENU_NUM[n];
  return cat ? rulesFor(cat) : null;
}

// Resolve a fast_pick/upvas_pick reply to its category id, or null.
//
// Accepts, in order of confidence:
//   1. a row/button id — what a tap on the current menus sends
//   2. the fast's NAME as typed ("ekasan", "Upvas Chovihar", "chauvihar"),
//      punctuation- and case-insensitive
//   3. a bare digit — ONLY from a menu sent before numbers were removed
//      (30-min pending TTL, so this window is short and self-closing)
//
// Deliberately anchored to the WHOLE reply: "can I have dal during tivihar?"
// is a verdict question, not a menu pick, and must fall through to the food
// journey rather than being answered with Tivihar's rules. That is why this
// takes the trimmed reply and not a search over it.
//
// `allowed` scopes the match to the menu actually on screen — upvas_pick
// offers two rows, and without the scope a user replying "ekasan" to the
// Upvas question would get Ekasan's rules for a question that never offered
// it.
export function resolveFastReply(reply, allowed = null) {
  const raw = (reply || '').trim();
  if (!raw) return null;
  const pool = allowed ? MENU_ROWS.filter((r) => allowed.includes(r.id)) : MENU_ROWS;

  const norm = (s) => (s || '').toLowerCase().replace(/[^a-z]+/g, '');
  const target = norm(raw);
  if (!target) {
    // All-punctuation/digits: the only thing left worth trying is the legacy
    // digit, handled below.
    return /^[1-8]$/.test(raw) && pool.some((r) => r.id === MENU_NUM[Number(raw)])
      ? MENU_NUM[Number(raw)]
      : null;
  }

  const hit = pool.find((r) => norm(r.id) === target || norm(r.title) === target);
  if (hit) return hit.id;

  // "Chovihar"/"Chauvihar" alone, when Upvas Chovihar is what's on offer —
  // people drop the "Upvas" prefix constantly. Only applied when it can't be
  // ambiguous: `chauvihar` is ALSO a fast in its own right, so this must
  // never fire when both are in the pool.
  const shortForms = { chovihar: 'upvas_chovihar', chauvihar: 'upvas_chovihar' };
  const short = shortForms[target];
  if (short && pool.some((r) => r.id === short) && !pool.some((r) => r.id === 'chauvihar')) {
    return short;
  }

  if (/^[1-8]$/.test(raw)) {
    const legacy = MENU_NUM[Number(raw)];
    if (legacy && pool.some((r) => r.id === legacy)) return legacy;
  }
  return null;
}
