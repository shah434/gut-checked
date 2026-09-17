// ============================================
// verdict.test.js — pure-logic tests for the §4.5 message-anatomy renderer
// (PRD P1-21..24, P1-28, P1-29b).
// ============================================
import { describe, it, expect } from 'vitest';
import {
  renderVerdict, receiptLine, orderNotable, renderExplainMorePanel, renderPreparedFoodVerdict,
  verdictButtons, explainButton, swapButtonApplies, displayName, renderNoIngredientsFallback,
  SYMBOL, ALLERGY_SELFCHECK, ALLERGY_SELFCHECK_CALM, DISCLOSURE_ORDER,
} from '../src/verdict.js';
import * as nc from '../src/nutrition-claims.js';
import { computePanelFacts } from '../src/panel-facts.js';

describe('receiptLine', () => {
  it('names the profile when set', () => {
    expect(receiptLine('Parle-G Gold', 'Vegan, Nut allergy'))
      .toBe('Parle-G Gold · checked against: Vegan, Nut allergy');
  });
  it('uses the no-diet framing verbatim when no profile (P1-21)', () => {
    expect(receiptLine('Parle-G Gold', null))
      .toBe('Parle-G Gold · checked against: no diet set — say "change my diet" anytime');
  });
  it('omits the product prefix when the product is unknown', () => {
    expect(receiptLine(null, 'Vegan')).toBe('checked against: Vegan');
  });
});

describe('orderNotable (P1-22 disclosure order)', () => {
  it('sorts into gluten→peanut→onion/garlic/potato→egg→dairy', () => {
    const input = [
      { category: 'dairy_free', text: 'd' },
      { category: 'peanut', text: 'p' },
      { category: 'gluten_free', text: 'g' },
      { category: 'eggless', text: 'e' },
      { category: 'onion_garlic_potato', text: 'o' },
    ];
    expect(orderNotable(input).map((n) => n.text)).toEqual(['g', 'p', 'o', 'e', 'd']);
  });
  it('keeps unknown categories after known ones, stably', () => {
    const input = [
      { category: 'mystery', text: 'm1' },
      { category: 'gluten_free', text: 'g' },
      { category: 'other', text: 'm2' },
    ];
    expect(orderNotable(input).map((n) => n.text)).toEqual(['g', 'm1', 'm2']);
  });
  // 'onion_garlic_potato' replaces the old 'nong' entry (2026-07-23, NONG
  // retirement) — same disclosure bullet, now driven by tag.notableGroup
  // instead of tag.category, and expanded to also cover potato.
  it('exposes the canonical order for reuse', () => {
    expect(DISCLOSURE_ORDER).toEqual(['gluten_free', 'peanut', 'onion_garlic_potato', 'eggless', 'dairy_free']);
  });
});

describe('renderVerdict — the new anatomy (§3.1–3.3, 2026-08-12; rows relabelled 2026-08-17)', () => {
  const P = [{ label: 'Vegetarian', kind: 'identity' }, { label: 'Peanut allergy', kind: 'avoid' }];
  const base = { mode: 'verdict', profileLabel: 'Vegetarian, Peanut allergy', profileParts: P };
  const viol = (name, tag, over = {}) => ({ name, tag, detail: null, violates: 'Vegetarian', source: 'dictionary', ...over });

  it('is the name alone, then the call — nothing about the user', () => {
    // §2's three complaints, all on these two lines: the symbol answered two
    // unrelated questions, the message restated the user's own settings, and
    // it opened with a glyph rather than the thing they photographed.
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'Amul Butter Cookies' });
    expect(msg).toBe("*Amul Butter Cookies*\n*✅ Fits your rules*");
  });

  it('uses ONE fixed sentence per symbol — the reader learns each once', () => {
    const call = (verdict, extra = {}) =>
      renderVerdict({ ...base, verdict, productName: 'X', ...extra }).split('\n')[1];
    expect(call('safe')).toBe("*✅ Fits your rules*");
    expect(call('not_safe', { violations: [viol('egg', 'egg')] })).toBe('*❌ Better skip this*');
    expect(call('uncertain', { uncertain: { reason: 'E471 — source unclear' } })).toBe('*⚠️ Your call*');
  });

  it('states the reason plainly, with no second symbol', () => {
    // "🚫" two lines under "❌" read as a second verdict. The header already
    // said which way this went.
    const msg = renderVerdict({ ...base, verdict: 'not_safe', productName: 'Britannia Good Day',
      violations: [viol('egg solids', 'egg')] });
    expect(msg).toContain('Has egg solids.');
    expect(msg).not.toContain('🚫');
  });

  // Live bug (2026-08-19): the Why row named the ingredient straight from
  // `d.name` with no shortNotableName pass, so a multi-cheese blend's raw
  // label sub-ingredient list ("Medium White Cheddar Cheese (Cultured Milk,
  // Salt, Enzymes)") rendered in full — the exact shape shortNotableName
  // exists to strip (its own doc comment in utils.js uses this string as the
  // textbook example), just never wired into violationPhrase. Every other
  // row that names an ingredient already ran it; this was the one gap.
  it('strips a raw label sub-ingredient list from the Why row (shortNotableName)', () => {
    const msg = renderVerdict({ ...base, verdict: 'not_safe', productName: 'Tillamook Mexican Blend',
      violations: [viol('Medium White Cheddar Cheese (Cultured Milk, Salt, Enzymes)', 'milk_solids')] });
    expect(msg).not.toContain('Cultured Milk, Salt, Enzymes');
    expect(msg).toContain('Medium White Cheddar Cheese');
  });

  it('never puts a reason on a ✅ — silence means it passed', () => {
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'X' });
    expect(msg.split('\n').filter(Boolean)).toHaveLength(2);
  });

  it('names two violations inline and tails the rest honestly', () => {
    const msg = renderVerdict({ ...base, verdict: 'not_safe', productName: 'X',
      violations: [viol('egg', 'egg'), viol('whey', 'whey_casein'), viol('lard', 'lard')] });
    expect(msg).toContain('Has egg and whey, and more.');
  });

  it('gives the tail its own sentence when a gloss already closed one (§3.4)', () => {
    const msg = renderVerdict({ ...base, verdict: 'not_safe', productName: 'X',
      violations: [viol('egg', 'egg'), viol('gelatin', 'gelatin'), viol('lard', 'lard')] });
    expect(msg).toContain('And more.');
  });

  // Reversed 2026-08-14: the nutrition Btw now fires on ❌ too. "Btw, 100g of
  // this is more than a day's salt" is category-teaching information the user
  // carries to the next scan; withholding it wastes the scan they asked us to
  // check. Live case: MAGGI Masala scanned ❌ for a Jain user and the salt
  // line sat suppressed.
  //
  // Reversed AGAIN, ⚠️ this time, 2026-08-16 (build step 11): the exclusion
  // this comment used to describe ("an uncertain verdict is already asking
  // one decision, and a second consideration muddies it") didn't survive
  // contact with INGREDIENT_ENGINE_SPEC.md's own table, which states ❌/❓
  // both carry 🔴/🟡 Btw lines — a real product decision, not a spec typo,
  // made explicit when reversing rather than left to drift silently.
  it('the Wellness row appears on ✅, ❌ and ❓ alike (product Btw only, not the footnote)', () => {
    const btw = 'over half of this is sugar.';
    expect(renderVerdict({ ...base, verdict: 'safe', productName: 'X', btw }))
      .toContain('💡 _Wellness_: over half of this is sugar.');
    expect(renderVerdict({ ...base, verdict: 'not_safe', productName: 'X', btw,
      violations: [viol('egg', 'egg')] })).toContain('💡 _Wellness_: over half of this is sugar.');
    expect(renderVerdict({ ...base, verdict: 'uncertain', productName: 'X', btw,
      uncertain: { source: 'dictionary', category: 'vegan', tag: 'sugar' } }))
      .toContain('💡 _Wellness_: over half of this is sugar.');
  });

  // REVERSED 2026-08-17 (docs/PLAN_VERDICT_ROWS_2026-08-17.md §5): the
  // footnote (palm_oil, red_40) used to stay ✅-only, folded into the same
  // slot as Wellness. It now has its own `🧾 _Also in here_` row under the
  // `*Worth knowing*` header and fires on every state — same "category-
  // teaching information is worth carrying regardless of the call" reasoning
  // already applied twice to Wellness (❌ 2026-08-14, ❓ 2026-08-16).
  it('the footnote (palm oil, Red 40) now shows on ❌ too, as its own row', () => {
    const footnotes = [{ tag: 'palm_oil', name: 'Palm Oil' }];
    expect(renderVerdict({ ...base, verdict: 'safe', productName: 'X', footnotes }))
      .toContain('🧾 _Also in here_: Palm Oil — high in saturated fat.');
    expect(renderVerdict({ ...base, verdict: 'not_safe', productName: 'X', footnotes,
      violations: [viol('egg', 'egg')] })).toContain('🧾 _Also in here_: Palm Oil — high in saturated fat.');
  });

  it('the Allergy row FACT appears on every state, including ❌', () => {
    // The row splits: the fact is safety information and is never withheld;
    // only the question waits — for a scan where they might actually eat it
    // AND (2026-08-20) for a tappable answer to exist. With no ask riding and
    // no flag button armed, "want me to remember that?" would be a question
    // the user can only answer by typing, so it is suppressed; the fact stays.
    //
    // Named by the ALLERGEN CATEGORY, not by "pistachios" the ingredient
    // (2026-08-12, live user report — see the shortens/caps/category tests
    // below for the fuller story). "tree nuts" is what the reader can act
    // on; "pistachios" is one carrier of it.
    const allergens = [{ name: 'pistachios', tag: 'tree_nut' }];
    const ok = renderVerdict({ ...base, verdict: 'safe', productName: 'X', allergens });
    const no = renderVerdict({ ...base, verdict: 'not_safe', productName: 'X', allergens,
      violations: [viol('egg', 'egg')] });
    expect(ok).toContain('🚩 _Allergy_: has tree nuts.');
    // No ask riding and no flag button armed → no question (2026-08-20).
    expect(ok).not.toContain('Want me to remember');
    // "also has" is gone (2026-08-17) — it existed to point back at
    // unlabelled prose above it; a labelled row needs no antecedent.
    expect(no).toContain('🚩 _Allergy_: has tree nuts.');
    expect(no).not.toContain('Want me to remember');
  });

  it('lets a shared-facility advisory keep its own words', () => {
    // Its name IS a sentence — "has may contain peanuts" is what prefixing gives.
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'X',
      allergens: [{ name: 'May contain peanuts', tag: 'peanut' }] });
    expect(msg).toContain('🚩 _Allergy_: may contain peanuts.');
    expect(msg).not.toContain('has may contain');
  });

  it('drops the allergen question when an interactive ask already covers it', () => {
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'X',
      allergens: [{ name: 'peanut oil', tag: 'peanut' }], askingAboutTags: new Set(['peanut']) });
    expect(msg).not.toContain('Want me to remember');
  });

  it('stands down entirely when an ask enumerates the same things', () => {
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'X',
      allergens: [{ name: 'peanut oil', tag: 'peanut' }], askEnumerates: true });
    expect(msg).not.toContain('🚩');
    expect(msg).not.toContain('Worth knowing');
  });

  // Live bug, first pass (2026-08-12): a Betty Crocker cake mix's Heads up:
  // line named "enriched flour bleached (wheat flour, niacin, iron, thiamin
  // mononitrate, riboflavin, folic acid)" verbatim — the raw label string,
  // brackets and all. `a.name` is kept deliberately WHOLE by identify.js's
  // extraction schema (a forbidden sub-ingredient hides in exactly those
  // brackets), which is correct for TAGGING.
  //
  // Second pass, same bug report: shortening the name to "enriched flour
  // bleached" was still wrong — the user's actual objection was "i dont know
  // what chocolate chips means and why its bad for me". Naming the CARRIER at
  // all was the mistake; the fix is naming the CONCERN (gluten, soy, dairy),
  // via askCategoryFor — same grouping the ask itself already uses.
  it('names the allergen CATEGORY, never the raw ingredient that carried it', () => {
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'X',
      allergens: [{
        name: 'Enriched Flour Bleached (Wheat Flour, Niacin, Iron, Thiamin Mononitrate, Riboflavin, Folic Acid)',
        tag: 'wheat',
      }] });
    expect(msg).toBe('*X*\n*✅ Fits your rules*\n\n*Worth knowing*\n🚩 _Allergy_: has gluten.');
  });

  it('collapses milk, whey and ghee — three tags, one concern — into one "dairy"', () => {
    const allergens = [
      { name: 'Whey Protein Isolate', tag: 'whey_casein' },
      { name: 'Butter', tag: 'ghee_butter_cream' },
      { name: 'Sweetened Condensed Milk', tag: 'milk_solids' },
    ];
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'X', allergens });
    expect(msg).toContain('🚩 _Allergy_: has dairy.');
    expect(msg).not.toMatch(/dairy.*dairy/);
  });

  it('falls back to the shortened ingredient name for an allergy-tier tag with no askable category', () => {
    // Sulfite sensitivity is a real declared restriction (watchlist.js) but
    // not one of the 8 ASKABLE_CATEGORIES — naming SOMETHING beats silence.
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'X',
      allergens: [{ name: 'Sodium Metabisulphite (INS 223)', tag: 'sulfites' }] });
    expect(msg).toContain('🚩 _Allergy_: has sodium metabisulphite (ins 223).');
  });

  // Cap dropped from 3 (with a count, "and N more") to 2 with "and more"
  // (2026-08-17) — one cap, one tail phrase shared across every row in the
  // message now, matching the ❌ reason line's own rule.
  it('caps at two named categories, with "and more" for the rest', () => {
    // All 8 ASKABLE_CATEGORIES on one product — the genuine edge case the
    // cap exists for, not the common one (which rarely exceeds 2-3).
    const allergens = ['peanut', 'tree_nut', 'sesame', 'soy', 'shellfish', 'dairy_free', 'gluten_free', 'eggless']
      .map((tag) => ({ name: tag, tag }));
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'X', allergens });
    expect(msg).toContain('🚩 _Allergy_: has peanut, tree nuts, and more.');
  });

  it('caps the product name on a word boundary (§3.6)', () => {
    const msg = renderVerdict({ ...base, verdict: 'safe',
      productName: 'Maggi 2-Minute Masala Noodles Instant Noodles 70g Pack of 12' });
    const line = msg.split('\n')[0];
    // 45 (NAME_CAP) + '…' + the two bolding asterisks the name line now wraps in.
    expect(line.length).toBeLessThanOrEqual(48);
    expect(line.endsWith('…*')).toBe(true);
    expect(line).not.toMatch(/\s…\*$/);
  });

  it('carries no swap LINE — that moved behind a button', () => {
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'X',
      swap: { text: 'try another' } });
    expect(msg).not.toContain('swap');
    expect(msg).not.toContain('try another');
  });

  it('the footnote now gets its own labelled row on a ✅ — 🧾 _Also in here_', () => {
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'X',
      footnotes: [{ name: 'Palm Oil', tag: 'palm_oil' }] });
    expect(msg).toContain('*Worth knowing*');
    expect(msg).toContain('🧾 _Also in here_: Palm Oil — high in saturated fat.');
  });

  // REVERSED 2026-08-17: the footnote used to be suppressed on a ❌/⚠️ — "the
  // misfire that got the old 🧾 line cut" in the first place. It now shows on
  // every state as its own row (see docs/PLAN_VERDICT_ROWS_2026-08-17.md §5
  // for the full reasoning).
  it('now appears on a ❌ and a ⚠️ too, not just a ✅', () => {
    for (const verdict of ['not_safe', 'uncertain']) {
      const msg = renderVerdict({ ...base, verdict, productName: 'X',
        violations: [viol('gelatin', 'gelatin')],
        uncertain: { name: 'shellac', tag: 'shellac', reason: 'source unclear' },
        footnotes: [{ name: 'Palm Oil', tag: 'palm_oil' }] });
      expect(msg, verdict).toContain('🧾 _Also in here_: Palm Oil — high in saturated fat.');
    }
  });

  it('Wellness and the footnote are separate rows now — both show together', () => {
    // Previously "nutrition wins the one aside slot": the two competed for
    // one shared slot and nutrition always won. §5 of the rework plan split
    // them into independent rows, so both fire when both are available.
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'X',
      btw: 'over half of this is sugar.',
      footnotes: [{ name: 'Red 40', tag: 'dye_red_40', group: 'color' }] });
    expect(msg).toContain('💡 _Wellness_: over half of this is sugar.');
    expect(msg).toContain('🧾 _Also in here_: a color additive — Red 40.');
  });

  it('falls back to `deciding` when `violations` is absent (older callers)', () => {
    const msg = renderVerdict({ ...base, verdict: 'not_safe', productName: 'X',
      deciding: viol('gelatin', 'gelatin') });
    expect(msg).toContain('Has gelatin — made from animal bones and skin.');
  });
});

describe('verdictButtons (§3.7)', () => {
  it('every id is a token that already resolves — none is invented', () => {
    // A tap sends the id back as text. An unmatched token does not error, it
    // falls through to normal routing and answers something else, silently.
    const b = verdictButtons({ verdict: 'safe', btw: 'x', swap: { text: 'y' },
      allergens: [{ name: 'p', tag: 'peanut' }], flagPendingArmed: true });
    expect(b.map((x) => x.id)).toEqual(['__add_pick__', 'swap', 'why']);
  });

  it('never offers "Yes, avoid it" without the pending that makes it work', () => {
    // The silent-failure guard: __add_pick__ only resolves against an armed
    // rule_add_offer pending. Unmatched, it falls through to normal routing
    // and answers something else — a button that looks right and isn't.
    const b = verdictButtons({ verdict: 'safe', allergens: [{ name: 'p', tag: 'peanut' }] });
    expect(b.map((x) => x.id)).not.toContain('__add_pick__');
  });

  it('Explain more always survives the cap — it is the one permanent button', () => {
    const b = verdictButtons({ verdict: 'not_safe', swap: { text: 'y' },
      allergens: [{ name: 'p', tag: 'peanut' }], flagPendingArmed: true });
    expect(b[b.length - 1].id).toBe('why');
    expect(b.length).toBeLessThanOrEqual(3);
  });

  it('offers no swap on a clean pass with nothing to act on', () => {
    expect(verdictButtons({ verdict: 'safe' }).map((x) => x.id)).toEqual(['why']);
  });

  it('yields the whole row to a riding ask — two button rows cannot coexist', () => {
    expect(verdictButtons({ verdict: 'not_safe', swap: { text: 'y' }, askRiding: true })).toEqual([]);
  });

  it('fits WhatsApp: 3 buttons, 20-character titles', () => {
    const b = verdictButtons({ verdict: 'not_safe', swap: { text: 'y' },
      allergens: [{ name: 'p', tag: 'peanut' }] });
    expect(b.length).toBeLessThanOrEqual(3);
    for (const x of b) expect(x.title.length).toBeLessThanOrEqual(20);
  });

  // Scan-scoped Explain more (2026-08-17) — see why-snapshot.js's header for
  // the live bug this exists to fix: a shared `why` id answered "explain my
  // LAST scan", which broke on a fast tap racing Cloudflare KV's ~60s-
  // minimum edge cache (a tap 8 seconds after a fresh scan showed a
  // DIFFERENT product's verdict). Embedding the scan's own id in the button
  // means a tap can only ever read the exact row it names.
  it('embeds whyScanId in the Explain more button id when provided', () => {
    const b = verdictButtons({ verdict: 'safe', whyScanId: 'abc-123' });
    expect(b.map((x) => x.id)).toEqual(['why:abc-123']);
  });

  it('falls back to the bare "why" id when whyScanId is absent (e.g. the write failed)', () => {
    const b = verdictButtons({ verdict: 'safe' });
    expect(b.map((x) => x.id)).toEqual(['why']);
  });

  it('whyScanId rides alongside the other buttons, still capped at 3', () => {
    const b = verdictButtons({ verdict: 'not_safe', swap: { text: 'y' },
      allergens: [{ name: 'p', tag: 'peanut' }], flagPendingArmed: true, whyScanId: 'abc-123' });
    expect(b[b.length - 1].id).toBe('why:abc-123');
    expect(b.length).toBeLessThanOrEqual(3);
  });
});

describe('explainButton', () => {
  it('returns a scan-scoped id when given a scanId', () => {
    expect(explainButton('abc-123')).toEqual({ id: 'why:abc-123', title: 'Explain more' });
  });

  it('returns the bare BUTTON.explain shape with no scanId', () => {
    expect(explainButton(null)).toEqual({ id: 'why', title: 'Explain more' });
    expect(explainButton(undefined)).toEqual({ id: 'why', title: 'Explain more' });
    expect(explainButton()).toEqual({ id: 'why', title: 'Explain more' });
  });

  it('the title never changes shape or length regardless of which id it carries', () => {
    expect(explainButton('some-uuid').title).toBe('Explain more');
    expect(explainButton('some-uuid').title.length).toBeLessThanOrEqual(20);
  });
});

// Exported 2026-08-14 so rebuild-food.js's variance ask (a different message
// than the ordinary verdict) can ask the identical question when deciding
// whether to combine "Find a swap" onto its own button row, rather than
// re-deriving the gate and risking drift from verdictButtons' own.
describe('swapButtonApplies — the shared gate, exported for reuse outside verdictButtons', () => {
  it('is exactly what decides the swap button inside verdictButtons itself', () => {
    for (const v of [
      { verdict: 'not_safe', swap: { text: 'y' } },
      { verdict: 'uncertain', swap: { text: 'y' } },
      { verdict: 'safe', swap: { text: 'y' }, btw: 'x' },
      { verdict: 'safe', swap: { text: 'y' } }, // no aside at all — should NOT apply
      { verdict: 'not_safe', swap: null },       // no swap at all — should NOT apply
    ]) {
      const inRow = verdictButtons(v).some((b) => b.id === 'swap');
      expect(swapButtonApplies(v), JSON.stringify(v)).toBe(inRow);
    }
  });

  it('a palm-oil-only footnote aside is a valid antecedent, same as a nutrition Btw', () => {
    // suggestSwap's own pickReason keys on the palm_oil footnote — gating on
    // v.btw alone hid the button on exactly this case (verdictButtons' own
    // comment).
    expect(swapButtonApplies({
      verdict: 'safe', swap: { text: 'y' },
      footnotes: [{ tag: 'palm_oil', name: 'Palm Oil' }],
    })).toBe(true);
  });
});

describe('renderVerdict — disclosure mode (no diet), mirrors verdict mode\'s shape (2026-07-26 v8)', () => {
  it('is the name, a plain veg statement, and what else is in it (§3.9.2)', () => {
    const msg = renderVerdict({
      mode: 'disclosure',
      productName: 'Parle-G Gold',
      profileLabel: null,
      // `tag` is what the evaluator actually supplies, and what lets the
      // gloss replace the bare "(animal-derived)".
      vegCall: { verdict: 'not_safe', deciding: { name: 'gelatin', tag: 'gelatin', detail: 'animal-derived' } },
      notable: orderNotable([
        { category: 'gluten_free', name: 'wheat (maida)' },
      ]),
    });
    expect(msg.split('\n')[0]).toBe('*Parle-G Gold*');
    expect(msg).toContain('Not vegetarian. Has');
    expect(msg).toContain('Not vegetarian. Has gelatin — made from animal bones and skin.');
    // Named by CATEGORY now, not by the raw ingredient name — cold start
    // joined verdict mode's own 2026-08-12 fix in the §Worth-knowing rework
    // (2026-08-17), so "wheat (maida)" no longer appears; "gluten" does.
    expect(msg).toContain('🚩 _Allergy_: contains gluten.');
    expect(msg).not.toContain('--------------------');
  });

  it('a plain vegetarian product discloses without a false NOT-SAFE (P1-22)', () => {
    const msg = renderVerdict({
      mode: 'disclosure', productName: 'Lay\'s Classic', profileLabel: null,
      vegCall: { verdict: 'safe' },
      notable: [{ category: 'dairy_free', name: 'milk solids' }],
    });
    expect(msg.split('\n')[0]).toBe("*Lay's Classic*");
    expect(msg).toContain('Vegetarian.');
    expect(msg).toContain('🚩 _Allergy_: contains dairy.');
    expect(msg).not.toContain('Not vegetarian');
  });

  // Live bug (2026-08-19): a folded category ask riding a disclosure-mode
  // scan ("I've flagged peanut a couple of times...") hid the ENTIRE Worth
  // knowing block, even for a product with an unrelated Wellness fact to
  // report — the whole block used to be gated on `!askingAboutTags.size`.
  // Wellness/the footnote tier are never about identity/flagging, so a
  // riding ask can never actually duplicate them; only Tradition/Allergy
  // can (a tradition ask's own body already says "has onion, garlic...",
  // a category ask names the same tags the Allergy row would) — verdict
  // mode's own Worth-knowing block already had exactly this split.
  it('an ask riding the message still shows Wellness/footnote — only Tradition/Allergy are ever suppressed', () => {
    const msg = renderVerdict({
      mode: 'disclosure', productName: 'Bloem Cool', profileLabel: null,
      vegCall: { verdict: 'safe' },
      notable: [{ category: 'peanut', name: 'peanut' }],
      btw: 'over half of this is sugar.',
      footnotes: [{ tag: 'palm_oil', name: 'Palm Oil' }],
      askingAboutTags: new Set(['peanut']),
    });
    expect(msg).toContain('*Worth knowing*');
    expect(msg).toContain('💡 _Wellness_: over half of this is sugar.');
    expect(msg).toContain('🧾 _Also in here_: Palm Oil — high in saturated fat.');
    expect(msg).not.toContain('🚩 _Allergy_');
  });

  it('with no ask riding at all, Tradition/Allergy show too (unchanged from before the fix)', () => {
    const msg = renderVerdict({
      mode: 'disclosure', productName: 'Bloem Cool', profileLabel: null,
      vegCall: { verdict: 'safe' },
      notable: [{ category: 'peanut', name: 'peanut' }],
    });
    expect(msg).toContain('🚩 _Allergy_: contains peanut.');
  });
});

describe('never repeats a customization count (2026-07-25, dropped)', () => {
  it('never shows a "customized to you" count, even when customizedCount is passed — every customization is already one of the named bullets above it', () => {
    const msg = viaExplain({
      mode: 'verdict', verdict: 'safe',
      productName: 'Tillamook Creamery Cheese Blend', profileLabel: 'Vegetarian',
      customizedCount: 2, deciding: null,
    });
    expect(msg).not.toMatch(/customi[sz]ed to you/i);
    expect(msg).not.toContain('customized to you');
  });

  it('never shows it in disclosure mode either — and disclosure mode has no preferences section at all now (2026-07-26 v8)', () => {
    const msg = viaExplain({
      mode: 'disclosure', productName: 'Lay\'s Classic', profileLabel: null,
      customizedCount: 3, vegCall: { verdict: 'safe' },
    });
    expect(msg).not.toContain('customized to you');
    expect(msg).not.toContain('No dietary preferences saved yet');
    expect(msg).not.toContain('checked against your preferences');
  });
});

describe('renderVerdict — transcript ends on strength (P1-28)', () => {
  it('never ends on a blank line or a question mark for a completed verdict', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe',
      productName: 'X', profileLabel: 'Vegan',
      deciding: { name: 'gelatin', violates: 'Vegan' },
    });
    expect(msg.endsWith('\n')).toBe(false);
    expect(msg.trimEnd().endsWith('?')).toBe(false);
  });

  it('the compatibility symbol is always one of the five sanctioned symbols (P1-21) — other footer/section emoji (🔍, 💡) are deliberate, separate from that constraint', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe',
      productName: 'X', profileLabel: 'Vegan',
      deciding: { name: 'gelatin', detail: 'animal-derived', violates: 'Vegan' },
      cautions: [{ name: 'may contain nuts' }],
      hasAllergyTag: true,
    });
    // Normalize away U+FE0F variation selectors so multi-codepoint symbols
    // like ⚠️ compare on their base pictographic code point.
    const stripVS = (s) => s.replace(/️/g, '');
    // '▶' (U+25B6, the Why row's arrow — used with a text-style U+FE0E
    // selector, which stripVS above does not strip, but the bare base
    // character still needs to be on the allow-list), '🚩'/'🧾'/'🍽' (the
    // Allergy/Also-in-here/Tradition rows) added 2026-08-17, the
    // §Worth-knowing rework.
    const allowed = new Set([...Object.values(SYMBOL), '🔍', '💡', '▶', '🚩', '🧾', '🍽'].map(stripVS));
    const emojiInMsg = [...stripVS(msg)].filter((ch) => /\p{Extended_Pictographic}/u.test(ch));
    for (const e of emojiInMsg) {
      expect(allowed.has(e), `unexpected emoji ${e}`).toBe(true);
    }
  });
});

describe('there is no ingredient list anywhere (2026-08-12)', () => {
  // Cut entirely, not moved. Nobody needs every ingredient listed back at them
  // when they are holding the packet — the reason it matters is the only part
  // they cannot read for themselves, and that is what *Why* says.
  //
  // ingredientLine() and rankIngredient() went with it. They carried the
  // marker-precedence fix (a declared allergy beating the shared-facility
  // notice) and that information survives in the *Why* sentence, which is
  // where a reader would look for it anyway — pinned below.
  const why = (evald, explained = []) => renderExplainMorePanel({
    evald, panel: computePanelFacts({ ingredients: [], nutriments: {} }), ingredients: [],
    explained, productName: 'Gummy Bears',
    profileLabel: evald.profileLabel || null, profileParts: evald.profileParts || null,
  });

  it('explains, and does not enumerate', () => {
    const msg = why({
      mode: 'verdict', verdict: 'not_safe',
      profileParts: [{ label: 'Vegan', kind: 'identity' }],
      violations: [{ name: 'gelatin', tag: 'gelatin', violates: 'Vegan', source: 'dictionary' }],
    }, [
      { name: 'gelatin', tag: 'gelatin', violates: 'Vegan', overridden: false, alwaysWarn: false, source: 'dictionary' },
      { name: 'sugar', tag: null, violates: null, overridden: false, alwaysWarn: false, source: 'dictionary' },
    ]);
    expect(msg).toContain('has gelatin — made from animal bones and skin.');
    expect(msg).not.toContain('sugar');
    expect(msg).not.toContain('*Everything in it*');
    expect(msg).not.toMatch(/^·/m);
  });

  it('still names a declared allergy on a shared-facility line', () => {
    // What the deleted marker precedence protected, in a sentence.
    const msg = why({
      mode: 'verdict', verdict: 'not_safe',
      profileParts: [{ label: 'Peanut allergy', kind: 'avoid' }],
      violations: [{ name: 'may contain peanuts', tag: 'cross_contamination:peanut', violates: 'Peanut allergy', source: 'dictionary' }],
    });
    // Capitalized as its own sentence inside whySection, not "Has may
    // contain peanuts" — the name is already a full advisory sentence
    // (2026-08-17 fix). lowerFirst then re-lowercases just the very first
    // character when this folds into the "Why this is {emoji}:" line
    // (2026-08-21 ELI5 redesign) — expected here in its final, rendered form.
    expect(msg).toContain('may contain peanuts.');
  });

  it('disclosure mode explains the veg call rather than listing', () => {
    const msg = why({
      mode: 'disclosure',
      vegCall: { verdict: 'not_safe', deciding: { name: 'gelatin', tag: 'gelatin', detail: 'animal-derived' } },
    });
    expect(msg).toContain('not vegetarian. Has gelatin — made from animal bones and skin.');
  });
});

describe('renderPreparedFoodVerdict (P1-29a)', () => {
  it('is ALWAYS uncertain — line 1 leads with the uncertain symbol, never safe/not-safe', () => {
    const msg = renderPreparedFoodVerdict({
      dishName: 'Pad Thai', typicalConcerns: ['peanuts', 'egg', 'fish sauce', 'gluten (noodles)'],
      productName: null, profileLabel: 'Peanut allergy',
    });
    expect(msg.startsWith(SYMBOL.uncertain)).toBe(true);
    expect(msg).not.toMatch(/^[✅❌]/);
    expect(msg).toContain('Typically contains: peanuts, egg, fish sauce, gluten (noodles)');
    expect(msg).toContain('ask the cook');
  });

  it('flags the allergy self-check line when a typical concern is allergy-tier', () => {
    const msg = renderPreparedFoodVerdict({
      dishName: 'Pad Thai', typicalConcerns: ['peanuts'], productName: null, profileLabel: null,
    });
    expect(msg).toContain(ALLERGY_SELFCHECK);
  });

  // Ghee is dairy, and dairy is ALLERGY tier now (profiling audit,
  // 2026-07-24) — it correctly DOES show the self-check line, so this case
  // moved to the test above. Onion/garlic/potato stays RELIGIOUS tier
  // (Jain/BAPS identity, not a recognized allergen), so it's the case that
  // still proves "nothing allergy-tier" suppresses the line.
  it('does NOT show the allergy self-check line when nothing typical is allergy-tier', () => {
    const msg = renderPreparedFoodVerdict({
      dishName: 'Jain Thali', typicalConcerns: ['onion', 'potato'], productName: null, profileLabel: null,
    });
    expect(msg).not.toContain(ALLERGY_SELFCHECK);
  });

  it('ghee (dairy) now flags the allergy self-check line too', () => {
    const msg = renderPreparedFoodVerdict({
      dishName: 'Aloo Gobi', typicalConcerns: ['ghee'], productName: null, profileLabel: null,
    });
    expect(msg).toContain(ALLERGY_SELFCHECK);
  });

  it('works with no typical concerns at all (Claude gave a bare dish name)', () => {
    const msg = renderPreparedFoodVerdict({ dishName: 'Mystery Curry', typicalConcerns: [], productName: null, profileLabel: null });
    expect(msg.startsWith(SYMBOL.uncertain)).toBe(true);
    expect(msg).not.toContain('Typically contains');
  });

  it('carries the receipt line and an optional hint, matching other verdict messages', () => {
    const msg = renderPreparedFoodVerdict({
      dishName: 'Beer', typicalConcerns: ['alcohol'], productName: null,
      profileLabel: 'Vegan', hint: 'Reply "why" for details',
    });
    expect(msg).toContain('checked against: Vegan');
    expect(msg).toContain('Reply "why" for details');
  });
});

// ============================================
// "🔍 Checked as:" (2026-07-27) — replaces "I checked this based on your
// preferences: Vegetarian, Jain, Peanut allergy".
//
// The point is not brevity. A wrong profile is otherwise INVISIBLE: it just
// quietly produces wrong answers, and the user has no reason to suspect the
// profile rather than the app. Stating it on every verdict is what lets
// someone notice "no onion" is wrong and fix it — which matters more as
// customizing gets faster, since the same speed fills a WRONG profile in too.
// ============================================

// ── Profile visibility moved to Explain more (§3.2.1, 2026-08-12) ───────────
// These blocks used to call renderVerdict. The line they test is the same
// line; it just isn't on the verdict any more, because restating the user's
// own settings there was §2's central complaint. Running the identical inputs
// through renderExplainMorePanel (2026-08-16, build step 11 — was
// renderWhyExplanation, deleted) keeps the fixes they encode under test:
// never call a personal rule a diet, never state an assumed diet as the
// user's own. whySection itself is unchanged by that deletion — only the
// header/wrapper around it moved — so these fixes are exercised exactly as
// before, just through the current live renderer.
const viaExplain = (v) => renderExplainMorePanel({
  evald: v, panel: computePanelFacts({ ingredients: [], nutriments: {} }), ingredients: [],
  explained: [], productName: v.productName || null,
  profileLabel: v.profileLabel || null, profileParts: v.profileParts || null,
});

describe('what Explain more says it checked against (§7.1.3)', () => {
  // There is NO "*What I checked against*" section — §7.1.2 cuts it, along
  // with the ingredient list and the thresholds table. On a ✅ the *Why*
  // section answers the same question in a sentence, which is what the user
  // actually asked by tapping.
  const why = (parts) => renderExplainMorePanel({
    evald: { mode: 'verdict', verdict: 'safe', profileParts: parts, deciding: null },
    panel: computePanelFacts({ ingredients: [], nutriments: {} }), ingredients: [],
    explained: [], productName: 'Snack', profileLabel: null, profileParts: parts,
  });

  it('names the rules it passed, in a sentence', () => {
    expect(why([
      { label: 'Vegetarian', kind: 'identity' },
      { label: 'Peanut allergy', kind: 'avoid' },
    ])).toContain('nothing here breaks vegetarian, and no peanut.');
  });

  it('reads as English with an identity alone', () => {
    expect(why([{ label: 'Vegetarian', kind: 'identity' }]))
      .toContain('nothing here breaks vegetarian.');
  });

  it('reads as English with only personal rules', () => {
    // "breaks no peanut" does not parse — a rule is a thing the food HAS.
    expect(why([{ label: 'Peanut allergy', kind: 'avoid' }]))
      .toContain('nothing here has peanut.');
  });

  it('carries no section headers beyond Why', () => {
    const msg = why([{ label: 'Vegetarian', kind: 'identity' }]);
    expect(msg).not.toContain('*What I checked against*');
    expect(msg).not.toContain('Full ingredient list');
  });
});

describe('cold start states no profile line at all (§3.9.2)', () => {
  // "🔍 Checked as: no diet set yet — general ingredients only" is GONE.
  // §3.2.1 took the profile line off the verdict because it restated the
  // user's own settings; here it restated OUR limitation, which is worse — a
  // line spent telling someone what the product can't do, at the exact moment
  // they are deciding whether to keep using it.
  it('says nothing about diets, set or unset', () => {
    const msg = renderVerdict({
      mode: 'disclosure', productName: 'Some Snack', profileLabel: null,
      vegCall: { verdict: 'safe' },
    });
    expect(msg).toContain('*Some Snack*\n\nVegetarian.');
    expect(msg).not.toContain('Checked as');
  });

  it('leads with the name, not a symbol — there is no verdict to give', () => {
    const msg = renderVerdict({
      mode: 'disclosure', productName: 'Some Snack', profileLabel: null,
      vegCall: { verdict: 'safe' },
    });
    expect(msg.split('\n')[0]).toBe('*Some Snack*');
    expect(msg).not.toMatch(/^[✅❌⚠️❓]/);
  });
});

describe('a personal rule is never called a diet (§3.2.1 successor)', () => {
  // The italic "_Not suitable for your Vegetarian diet_" line left the verdict
  // with §3.2.1 — it restated the user's own setting on the most-read line.
  // The FIX it carried has to outlive it: someone whose only rule is an
  // ingredient must never be told about their "garlic diet" (found live
  // 2026-07-27). That now rests on whySection reading profileParts.kind
  // instead of guessing from list order.
  const why = (parts, label) => renderExplainMorePanel({
    evald: { mode: 'verdict', verdict: 'safe', profileLabel: label, profileParts: parts, deciding: null },
    panel: computePanelFacts({ ingredients: [], nutriments: {} }), ingredients: [],
    explained: [], productName: null, profileLabel: label, profileParts: parts,
  });

  it('never attaches the word "diet" to a personal ingredient rule', () => {
    const msg = why([{ label: 'garlic', kind: 'avoid' }], 'garlic');
    expect(msg).not.toMatch(/garlic diet/i);
  });

  it('names what it actually checked, rules and identities alike', () => {
    const msg = why(
      [{ label: 'Vegetarian', kind: 'identity' }, { label: 'Peanut allergy', kind: 'avoid' }],
      'Vegetarian, Peanut allergy',
    );
    expect(msg).toContain('Why this is ✅:');
    expect(msg).toContain('vegetarian, and no peanut');
  });

  it('the verdict itself no longer carries any of this', () => {
    // The whole point of the move: one fixed sentence, nothing about the user.
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe', productName: 'X',
      violations: [{ name: 'gelatin', tag: 'gelatin', violates: 'Vegetarian', source: 'dictionary' }],
      profileParts: [{ label: 'Vegetarian', kind: 'identity' }],
    });
    expect(msg).toContain('❌ Better skip this');
    expect(msg).not.toMatch(/_.*diet_/);
    expect(msg).not.toContain('Checked as');
  });
});

describe('Explain more names an IDENTITY, never a personal rule', () => {
  // Same fix, the ✅ side. "_Suitable for your garlic diet_" was reachable via
  // base_diet 'non_vegetarian' (BASE_DIET_CATEGORIES entry is []), so
  // profileLabel could genuinely start with a personal rule. The ✅ diet line
  // is gone from the verdict; checkedAsPart carries the distinction now.
  const why = (parts) => renderExplainMorePanel({
    evald: { mode: 'verdict', verdict: 'safe', profileParts: parts, deciding: null },
    panel: computePanelFacts({ ingredients: [], nutriments: {} }), ingredients: [],
    explained: [], productName: null, profileLabel: null, profileParts: parts,
  });

  it('renders an avoidance as "no X" and an identity plain, whatever the order', () => {
    const msg = why([{ label: 'garlic', kind: 'avoid' }, { label: 'Vegetarian', kind: 'identity' }]);
    expect(msg).toContain('no garlic');
    expect(msg).toContain('vegetarian');
    expect(msg).not.toMatch(/no Vegetarian/);
  });

  it('a ✅ verdict names no diet at all any more', () => {
    // §2: "✅ Vegetarian" for a user who told us they are vegetarian spends the
    // most valuable line in the message on the least surprising fact.
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe', productName: 'Plain Rice',
      profileParts: [{ label: 'Vegetarian', kind: 'identity' }],
    });
    expect(msg).toContain("*Plain Rice*\n*✅ Fits your rules*");
  });
});

describe('an assumed base diet is never stated as the user’s', () => {
  // Someone who never picked a diet is defaulted to vegetarian so they get a
  // real verdict at all. The message must never repay that by claiming they
  // told us (2026-07-28). The italic lines that carried this left the verdict
  // with §3.2.1; the fix now rests on kind:'default' in whySection and
  // checkedAsPart.
  const assumed = [{ label: 'Vegetarian', kind: 'default' }, { label: 'Peanut allergy', kind: 'avoid' }];
  const picked = [{ label: 'Vegetarian', kind: 'identity' }, { label: 'Peanut allergy', kind: 'avoid' }];
  const why = (parts, evald = {}) => renderExplainMorePanel({
    evald: { mode: 'verdict', verdict: 'safe', profileParts: parts, deciding: null, ...evald },
    panel: computePanelFacts({ ingredients: [], nutriments: {} }), ingredients: [],
    explained: [], productName: null, profileLabel: 'Vegetarian, Peanut allergy', profileParts: parts,
  });

  it('marks an assumed diet as assumed, and never as the user’s own', () => {
    const msg = why(assumed);
    // An assumed diet is never named as a rule the user set — the *Why*
    // line lists only what they chose, and they chose nothing here.
    expect(msg).toContain('nothing here has peanut.');
    expect(msg).not.toMatch(/your Vegetarian diet/);
  });

  it('names only what the user actually chose in the reasoning', () => {
    // "Nothing here matches your Vegetarian, Peanut allergy restrictions" for
    // someone who only ever flagged peanut is the same unearned claim.
    const msg = why(assumed);
    expect(msg).not.toMatch(/your Vegetarian, Peanut allergy restrictions/);
  });

  it('leaves a picked diet completely unchanged', () => {
    const msg = why(picked);
    expect(msg).toContain('vegetarian, and no peanut');
    expect(msg).not.toContain('assumed');
  });

  it('the verdict says nothing about the user either way', () => {
    const both = [assumed, picked].map((parts) => renderVerdict({
      mode: 'verdict', verdict: 'safe', productName: 'Some Sweet',
      profileLabel: 'Vegetarian, Peanut allergy', profileParts: parts,
    }));
    expect(both[0]).toBe(both[1]);
    expect(both[0]).toBe("*Some Sweet*\n*✅ Fits your rules*");
  });
});

// The "💡 Customize further by typing \"change my diet\"" footer CTA that used
// to live here is gone (2026-08-12, live user report) — next-ask.js's "Set my
// diet" BUTTON already covers the job with a tap instead of a typed hint, so
// this was a second, weaker path to the same outcome. See verdict.js's
// finishVerdict.
describe('renderVerdict — no stray diet CTA', () => {
  it('never shows the removed footer line, on any state', () => {
    const cases = [
      { mode: 'verdict', verdict: 'safe', productName: 'Plain Biscuits' },
      { mode: 'verdict', verdict: 'safe', productName: 'Plain Biscuits', profileLabel: null },
      { mode: 'disclosure', productName: 'Plain Biscuits', vegCall: { verdict: 'safe' } },
    ];
    for (const c of cases) expect(renderVerdict(c)).not.toContain('Customize further');
  });
});

// ============================================
// Streamlining the disclosure verdict (2026-07-28, from a live message).
// A ✅ cheese scan carried, in order: the veg call, a full sub-ingredient
// dump, the receipt line, a calm allergy line, a typed diet CTA, and then an
// ask naming the SAME ingredients again. Six blocks, two of them duplicates.
// ============================================
describe('renderVerdict — disclosure verdicts do not repeat themselves', () => {
  const cheese = (extra = {}) => renderVerdict({
    mode: 'disclosure', productName: 'Cheese Blend',
    vegCall: { verdict: 'safe' }, hasAllergyTag: true,
    notable: [
      { category: 'dairy_free', name: 'Cheddar Cheese (cultured milk, salt, enzymes)' },
      { category: 'onion_garlic_potato', name: 'Potato Starch (added to prevent caking)' },
    ],
    ...extra,
  });

  it('drops "Also found" when an ask is about to name the same things', () => {
    expect(cheese({ askingAboutTags: new Set(['milk_solids', 'potato']) })).not.toContain('Also found');
  });

  it('keeps the Worth-knowing rows when nothing else is asking', () => {
    // Was "Also found"/"Also has" — replaced by the labelled Tradition and
    // Allergy rows (2026-08-17).
    expect(cheese()).toContain('*Worth knowing*');
    expect(cheese()).toContain('🚩 _Allergy_: contains dairy.');
  });

  it('drops a sub-ingredient list from the Tradition row\'s ingredient name', () => {
    // The dairy category is now named by CATEGORY, not by "Cheddar Cheese"
    // (2026-08-12's fix, joined by cold start in the 2026-08-17 rework), so
    // only the Tradition row still names a raw ingredient — shortNotableName's
    // sub-ingredient-list drop is only observable there now.
    const msg = cheese();
    expect(msg).toContain('Potato Starch');
    expect(msg).not.toContain('prevent caking');
    expect(msg).not.toContain('Cheddar Cheese');
    expect(msg).not.toContain('cultured milk');
  });

  it('the Tradition row KEEPS a short alias, which is often the word the reader knows', () => {
    const msg = renderVerdict({
      mode: 'disclosure', productName: 'Snack', vegCall: { verdict: 'safe' },
      notable: [{ category: 'onion_garlic_potato', name: 'onion (pyaz)' }],
    });
    expect(msg).toContain('onion (pyaz)');
  });

  it('no longer carries the calm allergy line on a confident ✅', () => {
    expect(cheese()).not.toContain(ALLERGY_SELFCHECK_CALM);
  });

  // The prominent variant is the safety one (P1-29b) and must survive.
  it('still promotes the ⚠️ self-check when the read is NOT confident', () => {
    const msg = renderVerdict({
      mode: 'disclosure', productName: 'Some Sweet', hasAllergyTag: true,
      vegCall: { verdict: 'not_safe', deciding: { name: 'Gelatin' } },
    });
    expect(msg).toContain(ALLERGY_SELFCHECK);
  });
});

// ============================================
// The unearned-diet claim, on the two surfaces the first fix MISSED
// (2026-07-28). Both bypass renderVerdict's profileParts machinery and read
// profileLabel directly, so both were still telling an allergy-only user they
// were Vegetarian after the main verdict stopped doing it.
// ============================================
describe('receiptLine / why — never claim an unpicked diet either', () => {
  const assumed = [{ label: 'Vegetarian', kind: 'default' }, { label: 'Peanut allergy', kind: 'avoid' }];
  const picked = [{ label: 'Vegan', kind: 'identity' }];

  it('receiptLine marks an assumed diet instead of stating it', () => {
    expect(receiptLine(null, 'Vegetarian, Peanut allergy', assumed))
      .toBe('checked against: no peanut · vegetarian (assumed)');
  });

  it('receiptLine is unchanged for a diet the user picked', () => {
    expect(receiptLine(null, 'Vegan', picked)).toBe('checked against: Vegan');
  });

  it('receiptLine keeps its old behaviour with no parts (stale snapshots)', () => {
    expect(receiptLine('Parle-G', 'Vegan')).toBe('Parle-G · checked against: Vegan');
    expect(receiptLine(null, null)).toContain('no diet set');
  });

  it('prepared food stops claiming the diet', () => {
    const msg = renderPreparedFoodVerdict({
      dishName: 'samosa', typicalConcerns: ['potato'],
      profileLabel: 'Vegetarian, Peanut allergy', profileParts: assumed,
    });
    expect(msg).toContain('no peanut · vegetarian (assumed)');
    expect(msg).not.toContain('checked against: Vegetarian, Peanut allergy');
  });

  it('"why" names only what the user actually chose', () => {
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe', profileLabel: 'Vegetarian, Peanut allergy', profileParts: assumed },
      panel: computePanelFacts({ ingredients: [], nutriments: {} }), ingredients: [],
      explained: [], productName: 'Snack', profileLabel: 'Vegetarian, Peanut allergy', profileParts: assumed,
    });
    expect(msg).toContain('nothing here has peanut.');
    expect(msg).not.toContain('your Vegetarian, Peanut allergy restrictions');
  });

  it('"why" says nothing was flagged when the user chose nothing at all', () => {
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe', profileLabel: 'Vegetarian', profileParts: [{ label: 'Vegetarian', kind: 'default' }] },
      panel: computePanelFacts({ ingredients: [], nutriments: {} }), ingredients: [],
      explained: [], productName: 'Snack',
    });
    expect(msg).toContain('nothing here breaks');
  });

  it('"why" is unchanged for a picked diet', () => {
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe', profileLabel: 'Vegan', profileParts: picked },
      panel: computePanelFacts({ ingredients: [], nutriments: {} }), ingredients: [],
      explained: [], productName: 'Snack', profileLabel: 'Vegan', profileParts: picked,
    });
    expect(msg).toContain('nothing here breaks vegan.');
  });
});

// ============================================
// "Contains" vs "Might have", and the ambiguity glosses (§3.2.2, §4)
// ============================================
describe('the deciding line does not claim more than we know', () => {
  const base = {
    mode: 'verdict', verdict: 'not_safe', productName: 'Test',
    profileLabel: 'Peanut allergy', profileParts: [{ label: 'Peanut allergy', kind: 'avoid' }],
  };
  const viol = (over) => ({ name: 'x', tag: null, detail: null, violates: 'Peanut allergy', ...over });

  it('a DICTIONARY match says "Contains" — the alias was on the label', () => {
    const v = viol({ name: 'peanut oil', tag: 'peanut', source: 'dictionary' });
    const msg = renderVerdict({ ...base, deciding: v, violations: [v] });
    expect(msg).toContain('Has peanut oil.');
  });

  it('a MODEL guess says "Might have" — the dictionary never confirmed it', () => {
    // §3.2.2 made an unconfirmed allergen DECIDE the verdict. The ❌ is right
    // (unsure means skip) but "Contains groundnut extract" asserts a fact we
    // do not have, and the one user who checks the packet and finds none
    // stops trusting the app.
    const v = viol({ name: 'groundnut extract', tag: 'peanut', source: 'model' });
    const msg = renderVerdict({ ...base, deciding: v, violations: [v] });
    expect(msg).toContain('Might have groundnut extract.');
    expect(msg).not.toContain('Has groundnut');
  });

  it('one guess among several hedges the whole line', () => {
    const msg = renderVerdict({
      ...base,
      violations: [
        viol({ name: 'peanut oil', tag: 'peanut', source: 'dictionary' }),
        viol({ name: 'mystery paste', tag: 'sesame', source: 'model' }),
      ],
    });
    expect(msg).toContain('Might have peanut oil and mystery paste.');
  });

  it('a missing source stays confident — old cached entries must not all hedge', () => {
    const v = viol({ name: 'peanut oil', tag: 'peanut' });
    expect(renderVerdict({ ...base, deciding: v, violations: [v] })).toContain('Has peanut oil.');
  });

  it('the gloss replaces the bare detail — it says what the reader did not know', () => {
    // "gelatin (animal-derived)" restates what ❌ already implied.
    const v = viol({ name: 'gelatin', tag: 'gelatin', detail: 'animal-derived', violates: 'Vegetarian', source: 'dictionary' });
    const msg = renderVerdict({ ...base, deciding: v, violations: [v] });
    expect(msg).toContain('gelatin — made from animal bones and skin');
    expect(msg).not.toContain('(animal-derived)');
  });

  it('falls back to detail for the ~76 tags with no gloss', () => {
    const v = viol({ name: 'lard', tag: 'lard', detail: 'animal-derived', violates: 'Vegetarian', source: 'dictionary' });
    const msg = renderVerdict({ ...base, deciding: v, violations: [v] });
    expect(msg).toContain('lard (animal-derived)');
  });

  it('reaches disclosure mode too — the audience most likely to need it', () => {
    const msg = renderVerdict({
      mode: 'disclosure', productName: 'Gummy Bears',
      vegCall: { verdict: 'not_safe', deciding: { name: 'gelatin', tag: 'gelatin', detail: 'animal-derived' } },
    });
    expect(msg).toContain('Not vegetarian. Has gelatin — made from animal bones and skin.');
  });
});

// ── The health section, said in one unit (§7.1, 2026-08-12) ─────────────────
//
// Migrated 2026-08-16 (build step 11) from renderWhyExplanation's
// nutrientSection, deleted along with btwNutritionLine/visibleNutrient.
// Real copy-quality gap found while migrating, not just a rename: these
// principles were tested against nutrientSection's specific teaspoon/
// multiple-in-words computation, and panel-facts.js's OWN fact text (built
// in step 9) never carried that discipline over at all — it shipped plain
// "High in sugar" with no unit conversion. Fixed in panel-facts.js
// (sugarFacts, fatFacts) as part of this same step, verified here against
// the real computePanelFacts() -> renderExplainMorePanel() pipeline rather
// than a hand-built claims/btw fixture, since that fixture shape (raw
// nutrient claims + a bare btw string) no longer exists anywhere in the
// live path.
//
// Two tests from the original block are NOT migrated, deliberately, not
// dropped by oversight: "headers the nutrient the ASIDE is about" and
// "says nothing at all when no aside fired" both tested nutrientSection's
// job of picking ONE visible nutrient section. That mechanism is gone BY
// DESIGN, not lost — build step 10's whole point was that all five panel
// sections always render regardless of what (if anything) won the Btw
// line, so "which one nutrient gets shown" is no longer a question this
// renderer answers.
describe('the FAT/SUGAR sections say numbers in a unit a person can act on (§7.1)', () => {
  const why = (ingredients, nutriments) => {
    const evald = { mode: 'verdict', verdict: 'safe', profileParts: [{ kind: 'identity', label: 'Vegetarian' }] };
    const panel = computePanelFacts({ ingredients, nutriments });
    return renderExplainMorePanel({ evald, panel, ingredients, explained: [], productName: 'Test Product' });
  };

  it('states the sugar bar in TEASPOONS, the same unit as the amount', () => {
    const msg = why([], { sugars: 58 });
    expect(msg).toContain('about 15 teaspoons in every 100g');
    expect(msg).toMatch(/"High" starts at 5 teaspoons.*about (three|3) times/);
    // The lab figure alone, with no unit conversion, is what this replaced.
    expect(msg).not.toMatch(/\b58g\b/);
  });

  it('spells the multiple in words — a decimal is a thing to decode', () => {
    const msg = why([], { satfat: 35 });
    expect(msg).toMatch(/about seven times/i);
    expect(msg).not.toContain('7x');
    expect(msg).not.toMatch(/\b7\.0\b/);
  });

  it('gives salt no teaspoon figure — its own line is already in the better unit', () => {
    const msg = why([], { sodium: 2.7 });
    expect(msg).not.toMatch(/teaspoons? of salt/);
    expect(msg).not.toContain('times that');
  });

  it('names saturated fat once, in kitchen terms, only when no specific ingredient is already named', () => {
    const msg = why([], { satfat: 35 });
    expect(msg).toContain('the kind in ghee, coconut and palm oil');
    // When ghee itself is the named ingredient, the gloss would be
    // circular ("mostly from ghee — the kind in ghee...") — 3b's own
    // ingredient-naming already does the disambiguation job in that case.
    const namedMsg = why([{ name: 'Ghee', tag: 'ghee_butter_cream' }], { satfat: 35 });
    expect(namedMsg).toContain('mostly from ghee');
    expect(namedMsg).not.toContain('the kind in ghee, coconut and palm oil');
  });

  it('carries no daily running total — this app is not a tracker (§9)', () => {
    for (const nutriments of [{ sugars: 58 }, { sodium: 1.8 }, { satfat: 35 }]) {
      const msg = why([], nutriments);
      expect(msg, JSON.stringify(nutriments)).not.toMatch(/add up|across a day|adds to that/i);
    }
  });

  it("makes no claim about the reader's body (§7.2)", () => {
    const msg = why([], { sugars: 58 });
    expect(msg).not.toMatch(/diabet|heart disease|your health|\brisk\b|you should/i);
  });
});

// High sugar AND low fiber, BOTH required (2026-08-14) — the SUGAR-NO-FIBRE
// fact in panel-facts.js, migrated the same way as the block above. Fires
// independent of the Btw aside, which needs a much higher, rarer bar
// (~50%+ sugar) than the ordinary claim threshold (21g) this fact itself
// uses.
describe('the sugar+fibre combination fact — must have BOTH (2026-08-14)', () => {
  const why = (sugars, fiber) => {
    const evald = { mode: 'verdict', verdict: 'safe', profileParts: [{ kind: 'identity', label: 'Vegetarian' }] };
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars, fiber } });
    return renderExplainMorePanel({ evald, panel, ingredients: [], explained: [], productName: 'Test Product' });
  };

  it('flags an ORDINARY high-sugar, low-fibre product — no Btw bar needed', () => {
    const msg = why(32, 1.2);
    expect(msg).toContain('and no fibre to slow it');
  });

  it('stays SILENT on high sugar alone — fibre must also be low', () => {
    const msg = why(32, 8); // real fibre present
    expect(msg).not.toContain('hits your body fast');
  });

  it('stays SILENT on low fibre alone — sugar must also be high', () => {
    const msg = why(5, 1.2); // sugar not high
    expect(msg).not.toContain('hits your body fast');
  });

  // Scoped to the SUGAR-NO-FIBRE finding itself (2026-08-21) — the message
  // AS A WHOLE now legitimately can say "fine"/"okay": the takeaway's
  // frequency close (SPEC_EXPLAIN_MORE_ELI5.md §4) is a deliberate,
  // documented exception to the panel/verdict-boundary rule this test
  // originally encoded (see the spec's own "Decided: the frequency close
  // stays" section). What the exception does NOT cover is the finding's
  // OWN sentence — the BLOOD SUGAR bullet and summary must still be pure
  // description, never editorializing on their own.
  it('never says the FINDING itself is fine — only the two facts and the mechanism', () => {
    const msg = why(32, 1.2);
    const bloodSugarBlock = msg.split('🌾 *BLOOD SUGAR*')[1]?.split('🫀')[0] || '';
    expect(bloodSugarBlock).not.toMatch(/\bfine\b|\bokay\b|don'?t worry|\bhealthy\b/i);
  });
});


// ── "and you said no egg" (§3.2, migration 023, 2026-08-12) ─────────────────
//
// Scoped to the SINGLE-violation ❌: the multi-violation tail already exists
// to keep a crowded ❌ from turning into a list, and naming the rule on only
// ONE of several would make that item look like it mattered more than the
// others named right beside it. renderVerdict only ever sees a `ruleId` the
// caller (rebuild-food.js) has already decided qualifies THIS scan — the
// render layer's whole job here is composing the sentence, never deciding
// whether it fires.
describe('the "and you said no X" first-hit clause (§3.2)', () => {
  const base = { mode: 'verdict', profileLabel: 'Vegetarian' };
  const viol = (over = {}) => ({ name: 'egg', tag: 'egg', detail: null, violates: 'Egg allergy', source: 'dictionary', ...over });

  it('appends the clause when the violation matches firstHitRuleId', () => {
    const v = viol({ ruleId: 'egg' });
    const msg = renderVerdict({ ...base, verdict: 'not_safe', productName: 'X',
      violations: [v], firstHitRuleId: 'egg' });
    expect(msg).toContain('Has egg — and you said no egg, so I\'ll flag it from now on.');
  });

  it('stays silent when firstHitRuleId is unset — the common case, most scans', () => {
    const v = viol({ ruleId: 'egg' });
    const msg = renderVerdict({ ...base, verdict: 'not_safe', productName: 'X', violations: [v] });
    expect(msg).toContain('Has egg.');
    expect(msg).not.toContain('and you said');
  });

  it('never matches when BOTH sides are simply unset (undefined === undefined)', () => {
    // The actual live bug found building this: a violation with no ruleId and
    // no firstHitRuleId passed in are both `undefined`, and `undefined ===
    // undefined` is true — which fired the clause on every single ❌ with no
    // gloss until this guard was added.
    const v = viol();
    delete v.ruleId;
    const msg = renderVerdict({ ...base, verdict: 'not_safe', productName: 'X', violations: [v] });
    expect(msg).not.toContain('and you said');
  });

  it('does not fire when the id names a DIFFERENT rule than the one that decided this scan', () => {
    const v = viol({ ruleId: 'egg' });
    const msg = renderVerdict({ ...base, verdict: 'not_safe', productName: 'X',
      violations: [v], firstHitRuleId: 'peanut' });
    expect(msg).not.toContain('and you said');
  });

  it('never fires with more than one violation named', () => {
    const a = viol({ name: 'egg', tag: 'egg', ruleId: 'egg' });
    const b = { name: 'lard', tag: 'lard', detail: 'animal-derived', violates: 'Vegetarian', source: 'dictionary', ruleId: 'lard' };
    const msg = renderVerdict({ ...base, verdict: 'not_safe', productName: 'X',
      violations: [a, b], firstHitRuleId: 'egg' });
    expect(msg).not.toContain('and you said');
  });

  it('phrases a declared allergy as "flagged", never "said no" — that reads backwards', () => {
    // "and you said no peanut allergy" parses as its own opposite. This is a
    // rendering-layer decision, not a copy nitpick: verdict.js owns wording,
    // verdict-eval.js only owns judgment.
    const v = { name: 'peanut oil', tag: 'peanut', detail: null, violates: 'Peanut allergy',
      source: 'dictionary', ruleId: 'category:peanut' };
    const msg = renderVerdict({ ...base, verdict: 'not_safe', productName: 'X',
      violations: [v], firstHitRuleId: 'category:peanut' });
    expect(msg).toContain('and you flagged a peanut allergy, so I\'ll flag it from now on.');
    expect(msg).not.toContain('said no peanut allergy');
  });

  it('gets the article right on a vowel-led allergy label', () => {
    const v = { name: 'egg solids', tag: 'egg', detail: null, violates: 'Egg allergy',
      source: 'dictionary', ruleId: 'category:egg' };
    const msg = renderVerdict({ ...base, verdict: 'not_safe', productName: 'X',
      violations: [v], firstHitRuleId: 'category:egg' });
    expect(msg).toContain('and you flagged an egg allergy, so I\'ll flag it from now on.');
  });

  it('strips "-free" for a diet category rather than saying "said no gluten-free"', () => {
    const v = { name: 'wheat flour', tag: 'wheat', detail: null, violates: 'Gluten-free',
      source: 'dictionary', ruleId: 'category:gluten_free' };
    const msg = renderVerdict({ ...base, verdict: 'not_safe', productName: 'X',
      violations: [v], firstHitRuleId: 'category:gluten_free' });
    expect(msg).toContain('and you said no gluten, so I\'ll flag it from now on.');
  });
});

// ── The second-source last-resort fallback (2026-08-12) ─────────────────────
// Live bug: a rice product's ingredient list couldn't be resolved by barcode
// (misread digits failed checksum) or by name (OFF/USDA both missed), and the
// dead-end apology gave up with nothing else offered. A second source's
// allergen/vegan FLAGS — never ingredient text, which that source's API does
// not expose at any tier — are worth adding as a bonus when available. Never
// a replacement: the apology and the "send the back label" offer both survive
// every case, because a database flag is weaker than reading the actual
// packet.
//
// The source is deliberately UNNAMED in the copy (2026-08-12, live feedback:
// "don't mention FatSecret... make that text more user friendly and
// simple") — naming a vendor is jargon to someone just checking a rice bag,
// and "somewhere else" says exactly as much as the reader needs.
describe('renderNoIngredientsFallback', () => {
  it('is byte-for-byte the original apology when there is nothing to add', () => {
    expect(renderNoIngredientsFallback('Success Jasmine Rice', null)).toBe(
      "I found *Success Jasmine Rice* but couldn't get a reliable ingredient list for it 🙏🏾\n\n"
      + "Send a photo of the back label and I'll check it directly."
    );
  });

  it('adds a vegan clause plus the allergen-free bonus, but keeps the send-the-back offer', () => {
    const msg = renderNoIngredientsFallback('Success Jasmine Rice',
      { vegan: true, vegetarian: true, flaggedAllergens: [] });
    expect(msg).toContain("Somewhere else, it looks vegan, with no major allergens listed.");
    expect(msg).toContain("send a photo of the back label and I'll check it directly.");
  });

  it('names flagged allergens alongside a diet flag', () => {
    const msg = renderNoIngredientsFallback('X', { vegan: false, vegetarian: true, flaggedAllergens: ['soy'] });
    expect(msg).toContain("Somewhere else, it looks vegetarian, but lists soy.");
  });

  it('names allergens with no diet flag at all', () => {
    const msg = renderNoIngredientsFallback('X', { vegan: false, vegetarian: false, flaggedAllergens: ['peanut', 'tree nuts'] });
    expect(msg).toContain("Somewhere else, it lists peanut and tree nuts.");
  });

  it('never names the vendor', () => {
    const msg = renderNoIngredientsFallback('X', { vegan: true, vegetarian: true, flaggedAllergens: ['soy'] });
    expect(msg).not.toMatch(/FatSecret/i);
  });

  it('falls back to the plain apology when the second source has nothing POSITIVE to say', () => {
    // Not vegan, not vegetarian, no allergens flagged — could mean anything
    // (unknown data, or a genuinely unremarkable product); asserting either
    // way would be a claim the data doesn't support.
    const msg = renderNoIngredientsFallback('X', { vegan: false, vegetarian: false, flaggedAllergens: [] });
    expect(msg).not.toContain('Somewhere else');
    expect(msg).toContain("Send a photo of the back label and I'll check it directly.");
  });
});


// B15 (2026-09-17) — a panel HEADING is not a product name. Live, more than
// once: "*Nutrition Facts*" appeared where the product name belongs
// (IMG_6060, IMG_6074). The verdict was correct; the heading made it look
// broken.
describe('displayName rejects panel headings (B15)', () => {
  it.each([
    'Nutrition Facts', 'NUTRITION FACTS', 'Nutritional Information',
    'Ingredients', 'Ingredients:', 'Allergen Advisory', 'Contains',
    'Serving Size', 'Distributed by', 'Best Before',
  ])('%j is not a product name', (n) => {
    expect(displayName(n), n).toBe(null);
  });

  // The guard that matters: a real name that merely STARTS with one of those
  // words must survive. Anchored to the whole string for exactly this reason.
  it.each([
    'Nutrition Bar',
    'Contains Nuts Granola',
    'Bonne Maman Four Fruits Preserve',
    'Just Date Organic Date Syrup',
  ])('%j is kept', (n) => {
    expect(displayName(n), n).toBe(n);
  });
});
