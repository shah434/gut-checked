// PR-3 Stage A pure-logic tests: interactive-reply normalization, the
// strictness button spec, and sendButtons payload shape + text fallback
// (fetch is stubbed — no network).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { extractInteractiveText } from '../src/utils.js';
import { getCapabilitiesMenu, DIET_PICKLIST, DIET_PICK_MAP } from '../src/onboarding.js';
import { sendButtons, sendReaction, sendTemplate } from '../src/whatsapp.js';
import { classify } from '../src/classify.js';

describe('extractInteractiveText — taps become typed tokens', () => {
  it('button tap → its payload id', () => {
    expect(extractInteractiveText({
      type: 'interactive',
      interactive: { type: 'button_reply', button_reply: { id: '2', title: 'Moderate' } },
    })).toBe('2');
  });

  it('list pick → its row id', () => {
    expect(extractInteractiveText({
      type: 'interactive',
      interactive: { type: 'list_reply', list_reply: { id: '4', title: 'Ayambil' } },
    })).toBe('4');
  });

  it('legacy template quick-reply (type button) → payload', () => {
    expect(extractInteractiveText({
      type: 'button',
      button: { payload: 'yes', text: 'Yes, remind me' },
    })).toBe('yes');
  });

  it('plain text message → null (not interactive)', () => {
    expect(extractInteractiveText({ type: 'text', text: { body: 'hi' } })).toBe(null);
  });

  it('interactive with empty/missing payload → null', () => {
    expect(extractInteractiveText({ type: 'interactive', interactive: {} })).toBe(null);
    expect(extractInteractiveText(null)).toBe(null);
  });
});

// getStrictnessButtons/getDietNudgeListPicker were deleted with the BAPS
// strictness-removal migration — neither Jain nor BAPS has a strictness-
// level picker anymore (see onboarding-strictness.test.js for the
// explainer copy that replaced them).

describe('DIET_PICKLIST — shape + every non-skip id maps to a real pick (P1-39)', () => {
  it('fits WhatsApp list limits (<=10 rows, title <=24, button <=20, body <=1024)', () => {
    expect(DIET_PICKLIST.rows.length).toBeLessThanOrEqual(10);
    expect(DIET_PICKLIST.buttonLabel.length).toBeLessThanOrEqual(20);
    expect(DIET_PICKLIST.body.length).toBeLessThanOrEqual(1024);
    for (const r of DIET_PICKLIST.rows) {
      expect(r.title.length).toBeLessThanOrEqual(24);
      expect(r.id.length).toBeGreaterThan(0);
    }
    expect(DIET_PICKLIST.fallbackText).toContain(DIET_PICKLIST.body);
  });

  // 2026-07-27 (Anish): this is a vegetarian app, so Halal and
  // Non-vegetarian are no longer OFFERED — though DIET_PICK_MAP still
  // resolves both for typed input and existing profiles (below).
  it('has exactly 6 rows: 5 real picks + Skip for now, each ided by NAME', () => {
    expect(DIET_PICKLIST.rows).toHaveLength(6);
    // Ids are titles, not digits (2026-07-27) — the last numbered option list
    // in the app. This is NOT a renumbering: DIET_PICK_MAP is untouched and
    // resolveDietPick still tests digits first, so a tap on a picker sent
    // before the deploy ("1") still resolves to Vegetarian for its full 24h
    // life and can never land on a different diet.
    expect(DIET_PICKLIST.rows.map((r) => r.id))
      .toEqual(['Vegetarian', 'Eggetarian', 'Vegan', 'Jain', 'Swaminarayan', 'Skip for now']);
    for (const r of DIET_PICKLIST.rows) expect(r.id).toBe(r.title);
    expect(DIET_PICKLIST.rows[5].title).toBe('Skip for now');
  });

  it('offers neither halal nor a non-vegetarian diet', () => {
    const titles = DIET_PICKLIST.rows.map((r) => r.title.toLowerCase()).join(' ');
    expect(titles).not.toContain('halal');
    expect(titles).not.toContain('non-vegetarian');
    expect(DIET_PICKLIST.fallbackText.toLowerCase()).not.toContain('halal');
    expect(DIET_PICKLIST.fallbackText.toLowerCase()).not.toContain('non-vegetarian');
  });

  // A TAP now resolves through the same typed path as someone writing the
  // word, so what has to hold is that every row title parses to exactly the
  // diet its legacy digit produced. This is the check that made the change
  // safe to make — if a title ever stops parsing, a tap silently no-ops.
  it('every offered row title parses to the same diet its legacy digit did', async () => {
    const { parseDietAndAllergiesLocally } = await import('../src/diet-allergy-parser.js');
    const legacyIdFor = Object.keys(DIET_PICK_MAP)
      .reduce((m, k) => ({ ...m, [DIET_PICK_MAP[k].label]: k }), {});
    for (const row of DIET_PICKLIST.rows) {
      if (row.title === 'Skip for now') continue;   // handled by the /^skip/ branch
      const typed = parseDietAndAllergiesLocally(row.title).diet;
      const legacy = DIET_PICK_MAP[legacyIdFor[row.title]];
      expect(typed, `"${row.title}" no longer parses as a diet`).toBeTruthy();
      expect(legacy, `no DIET_PICK_MAP entry labelled ${row.title}`).toBeDefined();
      expect(typed.base_diet).toBe(legacy.base_diet);
      expect(typed.religious_overlay || null).toBe(legacy.religious_overlay || null);
    }
  });

  // The machinery stays: a user who TYPES "I'm halal" or "non-veg", or who
  // already has one stored, must still be handled honestly. Not offering it
  // and not understanding it are different things.
  it('keeps the un-offered picks resolvable for typed input and existing profiles', () => {
    // 5 (Halal) removed 2026-08-08 with the halal category.
    expect(DIET_PICK_MAP[5]).toBeUndefined();
    expect(DIET_PICK_MAP[7].base_diet).toBe('non_vegetarian');
  });

  it('religious-overlay picks (Jain, Swaminarayan) set religious_overlay', () => {
    expect(DIET_PICK_MAP[4].religious_overlay).toBe('jain');
    expect(DIET_PICK_MAP[6].religious_overlay).toBe('swaminarayan');
    // base-diet-only picks must NOT set an overlay
    for (const id of [1, 2, 3, 7]) expect(DIET_PICK_MAP[id].religious_overlay).toBeUndefined();
  });
});

describe('getCapabilitiesMenu — shape + every row id still routes to its journey', () => {
  const { body, buttonLabel, rows } = getCapabilitiesMenu();

  it('fits WhatsApp list limits (<=10 rows, title <=24, desc <=72, button <=20)', () => {
    expect(rows.length).toBeLessThanOrEqual(10);
    expect(buttonLabel.length).toBeLessThanOrEqual(20);
    expect(body.length).toBeLessThanOrEqual(1024);
    expect(body.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.title.length).toBeLessThanOrEqual(24);
      expect(r.description.length).toBeLessThanOrEqual(72);
      expect(r.id.length).toBeGreaterThan(0);
    }
  });

  // The whole design hinges on each row id being a phrase the typed flow
  // already routes on — a tap becomes that text upstream. If someone edits an
  // id to something that stops routing, this fails.
  // Only the deterministic, one-shot journeys are tappable rows now (the
  // free-text actions live as examples in the body). Each row id is the exact
  // clean phrase the app receives — it MUST classify to the intended journey
  // so the current routing logic handles it unchanged. Edit an id and this fails.
  const expectedJourney = {
    'What time is sunrise': 'sunset',
    'What time is sunset': 'sunset',
    'What veg friendly restaurants are close by?': 'restaurant',
  };

  it('every row id classifies to the intended journey', () => {
    expect(rows.map(r => r.id)).toEqual(Object.keys(expectedJourney));
    for (const r of rows) {
      expect(classify(r.id).journey).toBe(expectedJourney[r.id]);
    }
  });

  it('body teaches the label-scan magic moment', () => {
    expect(body.toLowerCase()).toContain('photo');
  });
});

// Live bug, 2026-08-20: sendTemplate never built a quick_reply component for
// a template's own quick-reply buttons (only body/url), so a template's
// "Explain more" button always went out with its static approval-time
// payload, never the scan-specific `why:<scanId>` a tap needs to resolve
// anything. See scan-action-templates.js's explainButtonIndex and
// rebuild-food.js's sendActionFollowUp for the callers this protects.
describe('sendTemplate — quick-reply payload overrides', () => {
  const env = { PHONE_NUMBER_ID: 'pnid', WHATSAPP_TOKEN: 'tok' };

  afterEach(() => vi.unstubAllGlobals());

  it('sends a quick_reply button component with the given payload at the given index', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await sendTemplate('1', 'scan_action_flag_explain', 'en', [], 'tok123', env, [
      { index: 1, payload: 'why:abc-123' },
    ]);
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    const btn = payload.template.components.find((c) => c.sub_type === 'quick_reply');
    expect(btn).toEqual({
      type: 'button', sub_type: 'quick_reply', index: '1',
      parameters: [{ type: 'payload', payload: 'why:abc-123' }],
    });
  });

  it('the url button and the quick_reply override coexist as separate components', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await sendTemplate('1', 'scan_action_flags', 'en', [], 'tok123', env, [
      { index: 2, payload: 'why:abc-123' },
    ]);
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.template.components).toEqual([
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: 'tok123' }] },
      { type: 'button', sub_type: 'quick_reply', index: '2', parameters: [{ type: 'payload', payload: 'why:abc-123' }] },
    ]);
  });

  it('no overrides → no quick_reply components at all, unchanged from before this fix', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await sendTemplate('1', 'scan_action_flag_swap', 'en', [], 'tok123', env);
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.template.components.some((c) => c.sub_type === 'quick_reply')).toBe(false);
  });
});

describe('sendButtons', () => {
  const env = { PHONE_NUMBER_ID: 'pnid', WHATSAPP_TOKEN: 'tok' };

  afterEach(() => vi.unstubAllGlobals());

  it('sends a well-formed interactive payload', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await sendButtons('15551234567', 'Pick one', [
      { id: '1', title: 'Strict' }, { id: '2', title: 'Moderate' }, { id: '3', title: 'Flexible' },
    ], env);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.type).toBe('interactive');
    expect(payload.interactive.type).toBe('button');
    expect(payload.interactive.action.buttons).toHaveLength(3);
    expect(payload.interactive.action.buttons[0].reply).toEqual({ id: '1', title: 'Strict' });
  });

  it('caps at 3 buttons and truncates titles to 20 chars', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await sendButtons('1', 'Pick', [
      { id: '1', title: 'A'.repeat(30) }, { id: '2', title: 'B' },
      { id: '3', title: 'C' }, { id: '4', title: 'D' },
    ], env);
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.interactive.action.buttons).toHaveLength(3);
    expect(payload.interactive.action.buttons[0].reply.title).toHaveLength(20);
  });

  it('falls back to a BULLETED text message when the interactive send fails', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 400, text: async () => 'bad request' })
      .mockResolvedValueOnce({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await sendButtons('1', 'Pick one', [{ id: '1', title: 'Strict' }, { id: '2', title: 'Moderate' }], env);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const fallback = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(fallback.type).toBe('text');
    expect(fallback.text.body).toContain('Pick one');
    // Bulleted titles, not "{id} — {title}" (2026-07-27): ids are words now,
    // and numbers are gone from every user-facing option list.
    expect(fallback.text.body).toContain('• Strict');
    expect(fallback.text.body).toContain('• Moderate');
    expect(fallback.text.body).not.toMatch(/^\s*\d+\s*[—\-.)]/m);
  });
});

describe('classify — level-less strictness change shows the picker', () => {
  it('"change my strictness" → profile_update with ask_level', async () => {
    const { classify } = await import('../src/classify.js');
    const intent = classify('change my strictness');
    expect(intent.journey).toBe('profile_update');
    expect(intent.params.ask_level).toBe(true);
  });

  it('"update my level" and "reset my diet level" → ask_level', async () => {
    const { classify } = await import('../src/classify.js');
    for (const msg of ['update my level', 'reset my diet level', 'edit my dietary restrictions']) {
      const intent = classify(msg);
      expect(intent.journey).toBe('profile_update');
      expect(intent.params.ask_level).toBe(true);
    }
  });

  it('"change my diet" (bare, no level/restriction suffix) → ask_level — this is the exact phrase advertised in the strictness-confirmation message', async () => {
    const { classify } = await import('../src/classify.js');
    const intent = classify('change my diet');
    expect(intent.journey).toBe('profile_update');
    expect(intent.params.ask_level).toBe(true);
  });

  // Was: "still extracts the level directly (no picker)". Nothing stores a
  // level since strictness.js was deleted (2026-07-28), so naming one is no
  // longer a shortcut past the picker — it IS the picker. Kept as a routing
  // test so these phrasings can't silently start dead-ending again.
  it('"change my strictness to strict" opens the picker like every other level phrasing', async () => {
    const { classify } = await import('../src/classify.js');
    const intent = classify('change my strictness to strict');
    expect(intent.journey).toBe('profile_update');
    expect(intent.params.ask_level).toBe(true);
    expect(intent.params.strictness_level).toBeUndefined();
  });

  it('"change my diet to moderate" opens the picker too', async () => {
    const { classify } = await import('../src/classify.js');
    const intent = classify('change my diet to moderate');
    expect(intent.journey).toBe('profile_update');
    expect(intent.params.ask_level).toBe(true);
    expect(intent.params.strictness_level).toBeUndefined();
  });

  it('unrelated "change" sentences do not trigger the picker', async () => {
    const { classify } = await import('../src/classify.js');
    expect(classify('can i change ghee for oil?').params.ask_level).toBeUndefined();
    expect(classify('change my city to Boston').journey).toBe('city_update');
  });
});

describe('offerButton — reminder offer as one tap', () => {
  it('strips the "Reply *yes*" tail and carries the yes token', async () => {
    const { offerButton } = await import('../src/reminders.js');
    const r = { type: 'sunset', day: 'today', fire: 'before_sunset', display: '8:31 PM', city: 'Brooklyn' };
    const ob = offerButton(r);
    expect(ob.body).toContain('remind you 1 hour before sunset');
    expect(ob.body).not.toMatch(/reply \*yes\*/i);
    expect(ob.buttons).toEqual([{ id: 'yes', title: 'Yes, remind me' }]);
  });
});

describe('sendButtons — image header (delete-confirm meme)', () => {
  it('includes the header when a URL is passed', async () => {
    const { sendButtons } = await import('../src/whatsapp.js');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await sendButtons('1', 'Sure?', [{ id: 'YES', title: 'Yes, delete me' }], 
      { PHONE_NUMBER_ID: 'p', WHATSAPP_TOKEN: 't' }, 'https://example.com/vin.png');
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.interactive.header).toEqual({ type: 'image', image: { link: 'https://example.com/vin.png' } });
    vi.unstubAllGlobals();
  });
});

describe('sendLocationRequest', () => {
  const env = { PHONE_NUMBER_ID: 'p', WHATSAPP_TOKEN: 't' };
  afterEach(() => vi.unstubAllGlobals());

  it('sends the native location_request_message payload', async () => {
    const { sendLocationRequest } = await import('../src/whatsapp.js');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await sendLocationRequest('1', 'Which city?', env);
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.interactive.type).toBe('location_request_message');
    expect(payload.interactive.action).toEqual({ name: 'send_location' });
    expect(payload.interactive.body.text).toBe('Which city?');
  });

  it('falls back to text + manual share instructions on failure', async () => {
    const { sendLocationRequest } = await import('../src/whatsapp.js');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 400, text: async () => 'nope' })
      .mockResolvedValueOnce({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await sendLocationRequest('1', 'Which city?', env);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const fallback = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(fallback.type).toBe('text');
    expect(fallback.text.body).toContain('Which city?');
    expect(fallback.text.body).toMatch(/Share Current Location/i); // manual instructions restored
  });
});

describe('formatCandidateList — ambiguous city as a tappable list', () => {
  it('row ids are the FULL disambiguated place string, not an index', async () => {
    const { formatCandidateList } = await import('../src/resolveLocation.js');
    const candidates = [
      { name: 'Columbus', admin1: 'Ohio', country: 'United States' },
      { name: 'Columbus', admin1: 'Georgia', country: 'United States' },
      { name: 'Columbus', admin1: 'Indiana', country: 'United States' },
    ];
    const { body, buttonLabel, rows, fallbackText } = formatCandidateList('columbus', candidates);
    // "Columbus" alone is exactly the ambiguity this picker resolves, so a
    // tap has to send the region and country too (2026-07-27). That token
    // lands in the same fuzzy matcher that handles a user TYPING it.
    expect(rows.map(r => r.id)).toEqual([
      'Columbus, Ohio, United States',
      'Columbus, Georgia, United States',
      'Columbus, Indiana, United States',
    ]);
    expect(rows[0].title).toBe('Columbus');
    expect(rows[0].description).toBe('Ohio, United States');
    expect(buttonLabel.length).toBeLessThanOrEqual(20);
    expect(body).toContain('columbus');
    // The text fallback carries the same bulleted options as the list.
    expect(fallbackText).toContain('• Columbus, Ohio, United States');
    expect(fallbackText).not.toMatch(/^\s*\d+\s*[—\-.)]/m);
  });

  it('row title/description respect WhatsApp length caps after send', async () => {
    const { formatCandidateList } = await import('../src/resolveLocation.js');
    const { sendList } = await import('../src/whatsapp.js');
    const { rows } = formatCandidateList('x', [{ name: 'A'.repeat(40), admin1: 'B'.repeat(90), country: 'C' }]);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await sendList('1', 'body', 'Choose your city', rows, { PHONE_NUMBER_ID: 'p', WHATSAPP_TOKEN: 't' });
    const row = JSON.parse(fetchMock.mock.calls[0][1].body).interactive.action.sections[0].rows[0];
    expect(row.title.length).toBeLessThanOrEqual(24);
    expect(row.description.length).toBeLessThanOrEqual(72);
    vi.unstubAllGlobals();
  });
});

describe('sendList fallback', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('uses the provided fallbackText on send failure', async () => {
    const { sendList } = await import('../src/whatsapp.js');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 400, text: async () => 'bad' })
      .mockResolvedValueOnce({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await sendList('1', 'body', 'Pick', [{ id: '1', title: 'A' }],
      { PHONE_NUMBER_ID: 'p', WHATSAPP_TOKEN: 't' }, 'CLASSIC NUMBERED MENU');
    const fallback = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(fallback.type).toBe('text');
    expect(fallback.text.body).toBe('CLASSIC NUMBERED MENU');
  });
});

describe('fasting menus — interactive forms stay in lock-step with the typed flow', () => {
  it('FAST_MENU_LIST rows: ids are fast NAMES that resolve to real rules; caps respected', async () => {
    const { FAST_MENU_LIST, UPVAS_MENU_BUTTONS, rulesFor, resolveFastReply, FAST_MENU } = await import('../src/fasting-rules.js');
    expect(FAST_MENU_LIST.rows).toHaveLength(8);
    for (const row of FAST_MENU_LIST.rows) {
      // A row id is the fast's category id now, not a digit (2026-07-27) —
      // so a tap and a typed name are the same kind of token downstream.
      expect(row.id).not.toMatch(/^\d+$/);
      expect(rulesFor(row.id)).toBeTruthy();          // tap id → real rules
      expect(resolveFastReply(row.id)).toBe(row.id);  // and round-trips
      expect(row.title.length).toBeLessThanOrEqual(24);
      expect(row.description.length).toBeLessThanOrEqual(72);
      // verbatim rule: every row's wording must exist in the classic text menu
      expect(FAST_MENU).toContain(row.title);
      expect(FAST_MENU).toContain(row.description);
    }
    expect(FAST_MENU_LIST.fallbackText).toBe(FAST_MENU);
    expect(UPVAS_MENU_BUTTONS.buttons.map(b => b.id)).toEqual(['upvas_chovihar', 'upvas_tivihar']);
    for (const b of UPVAS_MENU_BUTTONS.buttons) expect(b.title.length).toBeLessThanOrEqual(20);
  });

  it('no user-facing fasting menu offers a numbered option', async () => {
    const { FAST_MENU, UPVAS_MENU, FAST_MENU_LIST, UPVAS_MENU_BUTTONS } = await import('../src/fasting-rules.js');
    // The whole point of the 2026-07-27 pass: numbers are gone from every
    // surface a user reads. "48 min" and "two meals" are prose, so this
    // targets the option-marker shape specifically.
    for (const text of [FAST_MENU, UPVAS_MENU, FAST_MENU_LIST.body, UPVAS_MENU_BUTTONS.body]) {
      expect(text).not.toMatch(/^\s*\d+\s*[—\-.)]/m);
      expect(text).not.toMatch(/type\s+\d/i);
    }
  });
});

describe('resolveFastReply', () => {
  it('resolves a typed name regardless of case and punctuation', async () => {
    const { resolveFastReply } = await import('../src/fasting-rules.js');
    expect(resolveFastReply('Ekasan')).toBe('ekasan');
    expect(resolveFastReply('  ayambil ')).toBe('ayambil');
    expect(resolveFastReply('Upvas Chovihar')).toBe('upvas_chovihar');
    expect(resolveFastReply('upvas-tivihar')).toBe('upvas_tivihar');
  });

  // INVERTED 2026-09-17. fast_pick lives 30 MINUTES, so the window this shim
  // covered shut on the afternoon of 2026-07-27. A bare digit sent for any
  // unrelated reason must not be answered with a fast's rules.
  it('no longer accepts a bare digit', async () => {
    const { resolveFastReply } = await import('../src/fasting-rules.js');
    expect(resolveFastReply('3')).toBe(null);
    expect(resolveFastReply('8')).toBe(null);
    expect(resolveFastReply('9')).toBe(null);
  });

  it('still resolves the row name a tap sends', async () => {
    const { resolveFastReply } = await import('../src/fasting-rules.js');
    expect(resolveFastReply('ekasan')).toBe('ekasan');
    expect(resolveFastReply('Navkarsi')).toBe('navkarsi');
  });

  it('scopes to the rows actually offered', async () => {
    const { resolveFastReply } = await import('../src/fasting-rules.js');
    const upvasOnly = ['upvas_chovihar', 'upvas_tivihar'];
    expect(resolveFastReply('ekasan', upvasOnly)).toBe(null);
    expect(resolveFastReply('upvas tivihar', upvasOnly)).toBe('upvas_tivihar');
  });

  it('accepts the bare "chovihar" short form only where it cannot be ambiguous', async () => {
    const { resolveFastReply } = await import('../src/fasting-rules.js');
    const upvasOnly = ['upvas_chovihar', 'upvas_tivihar'];
    expect(resolveFastReply('chovihar', upvasOnly)).toBe('upvas_chovihar');
    // On the FULL menu, `chauvihar` is its own fast — the short form must not
    // hijack it.
    expect(resolveFastReply('chauvihar')).toBe('chauvihar');
  });

  it('does not match a fast named mid-sentence — that is a verdict question', async () => {
    const { resolveFastReply } = await import('../src/fasting-rules.js');
    expect(resolveFastReply('can I have dal during tivihar?')).toBe(null);
    expect(resolveFastReply('')).toBe(null);
  });
});

describe('sendReaction — emoji parameter (P1-27)', () => {
  const env = { PHONE_NUMBER_ID: '123', WHATSAPP_TOKEN: 'tok' };

  it('defaults to the standard acknowledgment when no emoji is passed', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await sendReaction('15551234567', 'wamid.1', env);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.reaction.emoji).toBe('👀');
    vi.unstubAllGlobals();
  });

  it('uses the passed emoji (image scans pass 🔍)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await sendReaction('15551234567', 'wamid.1', env, '🔍');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.reaction.emoji).toBe('🔍');
    vi.unstubAllGlobals();
  });

  it('undefined (the worker.js non-image call site) falls back to the default, not literal undefined', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    await sendReaction('15551234567', 'wamid.1', env, undefined);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.reaction.emoji).toBe('👀');
    vi.unstubAllGlobals();
  });
});
