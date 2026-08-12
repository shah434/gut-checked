// ============================================
// verdict.test.js — pure-logic tests for the §4.5 message-anatomy renderer
// (PRD P1-21..24, P1-28, P1-29b).
// ============================================
import { describe, it, expect } from 'vitest';
import {
  renderVerdict, receiptLine, orderNotable, renderWhyExplanation, renderPreparedFoodVerdict,
  verdictButtons, displayName,
  SYMBOL, ALLERGY_SELFCHECK, ALLERGY_SELFCHECK_CALM, DISCLOSURE_ORDER,
} from '../src/verdict.js';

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

describe('renderVerdict — the new anatomy (§3.1–3.3, 2026-08-12)', () => {
  const P = [{ label: 'Vegetarian', kind: 'identity' }, { label: 'Peanut allergy', kind: 'avoid' }];
  const base = { mode: 'verdict', profileLabel: 'Vegetarian, Peanut allergy', profileParts: P, noDietSet: false };
  const viol = (name, tag, over = {}) => ({ name, tag, detail: null, violates: 'Vegetarian', source: 'dictionary', ...over });

  it('is the name alone, then the call — nothing about the user', () => {
    // §2's three complaints, all on these two lines: the symbol answered two
    // unrelated questions, the message restated the user's own settings, and
    // it opened with a glyph rather than the thing they photographed.
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'Amul Butter Cookies' });
    expect(msg).toBe("Amul Butter Cookies\n✅ You're good");
  });

  it('uses ONE fixed sentence per symbol — the reader learns each once', () => {
    const call = (verdict, extra = {}) =>
      renderVerdict({ ...base, verdict, productName: 'X', ...extra }).split('\n')[1];
    expect(call('safe')).toBe("✅ You're good");
    expect(call('not_safe', { violations: [viol('egg', 'egg')] })).toBe('❌ Better skip this');
    expect(call('uncertain', { uncertain: { reason: 'E471 — source unclear' } })).toBe('⚠️ Your call');
  });

  it('states the reason plainly, with no second symbol', () => {
    // "🚫" two lines under "❌" read as a second verdict. The header already
    // said which way this went.
    const msg = renderVerdict({ ...base, verdict: 'not_safe', productName: 'Britannia Good Day',
      violations: [viol('egg solids', 'egg')] });
    expect(msg).toContain('Has egg solids.');
    expect(msg).not.toContain('🚫');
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

  it('the Btw, aside is ✅ only — a ❌ has been told to put it down', () => {
    const btw = 'over half of this is sugar.';
    expect(renderVerdict({ ...base, verdict: 'safe', productName: 'X', btw }))
      .toContain('Btw, over half of this is sugar.');
    expect(renderVerdict({ ...base, verdict: 'not_safe', productName: 'X', btw,
      violations: [viol('egg', 'egg')] })).not.toContain('Btw,');
  });

  it('the Heads up: FACT appears on every state, including ❌', () => {
    // The line splits: the fact is safety information and is never withheld;
    // only the question waits for a scan where they might actually eat it.
    // We do not know they won't eat it — we know we told them not to.
    const allergens = [{ name: 'pistachios', tag: 'tree_nut' }];
    const ok = renderVerdict({ ...base, verdict: 'safe', productName: 'X', allergens });
    const no = renderVerdict({ ...base, verdict: 'not_safe', productName: 'X', allergens,
      violations: [viol('egg', 'egg')] });
    expect(ok).toContain('Heads up: has pistachios. Want me to remember that?');
    expect(no).toContain('Heads up: also has pistachios.');
    expect(no).not.toContain('Want me to remember');
  });

  it('lets a shared-facility advisory keep its own words', () => {
    // Its name IS a sentence — "has may contain peanuts" is what prefixing gives.
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'X',
      allergens: [{ name: 'May contain peanuts', tag: 'peanut' }] });
    expect(msg).toContain('Heads up: may contain peanuts.');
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
    expect(msg).not.toContain('Heads up:');
  });

  it('caps the product name on a word boundary (§3.6)', () => {
    const msg = renderVerdict({ ...base, verdict: 'safe',
      productName: 'Maggi 2-Minute Masala Noodles Instant Noodles 70g Pack of 12' });
    const line = msg.split('\n')[0];
    expect(line.length).toBeLessThanOrEqual(46);
    expect(line.endsWith('…')).toBe(true);
    expect(line).not.toMatch(/\s…$/);
  });

  it('carries no footnote and no swap LINE — those moved behind a tap', () => {
    const msg = renderVerdict({ ...base, verdict: 'safe', productName: 'X',
      footnotes: [{ name: 'Palm Oil', tag: 'palm_oil' }], swap: { text: 'try another' } });
    expect(msg).not.toContain('Palm Oil');
    expect(msg).not.toContain('swap');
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
});

describe('renderVerdict — disclosure mode (no diet), mirrors verdict mode\'s shape (2026-07-26 v8)', () => {
  it('line 1 is "{symbol} {product}", an italic veg call, a Contains line, notable ingredients, and the CTA footer', () => {
    const msg = renderVerdict({
      mode: 'disclosure',
      productName: 'Parle-G Gold',
      profileLabel: null,
      vegCall: { verdict: 'not_safe', deciding: { name: 'gelatin', detail: 'animal-derived' } },
      notable: orderNotable([
        { category: 'gluten_free', name: 'wheat (maida)' },
      ]),
    });
    expect(msg.split('\n')[0]).toBe('❌ Parle-G Gold');
    expect(msg).toContain('_Not vegetarian_');
    expect(msg).toContain('🚫 Contains: gelatin (animal-derived).');
    expect(msg).toContain('🔍 Also found: wheat (maida).');
    expect(msg).toContain('💡 Customize further by typing "change my diet"');
    expect(msg).not.toContain('--------------------');
  });

  it('a plain vegetarian product discloses without a false NOT-SAFE (P1-22)', () => {
    const msg = renderVerdict({
      mode: 'disclosure', productName: 'Lay\'s Classic', profileLabel: null,
      vegCall: { verdict: 'safe' },
      notable: [{ category: 'dairy_free', name: 'milk solids' }],
    });
    expect(msg.split('\n')[0]).toBe('✅ Lay\'s Classic');
    expect(msg).toContain('_Vegetarian_');
    expect(msg).toContain('🔍 Also found: milk solids.');
    expect(msg).not.toContain('🚫 Contains');
  });

  it('suppresses the "customize your diet" footer CTA when the caller is about to append the real diet-ask picklist', () => {
    const msg = renderVerdict({
      mode: 'disclosure', productName: 'Lay\'s Classic', profileLabel: null,
      vegCall: { verdict: 'safe' }, suppressDietCta: true,
    });
    expect(msg).not.toContain('Customize further');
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
    const allowed = new Set([...Object.values(SYMBOL), '🔍', '💡'].map(stripVS));
    const emojiInMsg = [...stripVS(msg)].filter((ch) => /\p{Extended_Pictographic}/u.test(ch));
    for (const e of emojiInMsg) {
      expect(allowed.has(e), `unexpected emoji ${e}`).toBe(true);
    }
  });
});

describe('renderWhyExplanation (P1-25)', () => {
  it('leads with reasoning, then the full list — the ONLY place it appears', () => {
    const evald = {
      mode: 'verdict', verdict: 'not_safe', profileLabel: 'Vegan',
      deciding: { name: 'gelatin', detail: 'animal-derived', violates: 'Vegan' },
    };
    const explained = [
      { name: 'gelatin', tag: 'gelatin', violates: 'Vegan', overridden: false, alwaysWarn: false, source: 'dictionary' },
      { name: 'sugar', tag: null, violates: null, overridden: false, alwaysWarn: false, source: 'dictionary' },
    ];
    const msg = renderWhyExplanation({ evald, explained, productName: 'Gummy Bears', profileLabel: 'Vegan' });
    const lines = msg.split('\n');
    expect(lines[0]).toBe("gelatin is flagged (animal-derived), which isn't Vegan.");
    expect(msg).toContain('Full ingredient list:');
    expect(msg).toContain('❌ gelatin — Vegan');
    expect(msg).toContain('· sugar');
    // The receipt footer became the *What I checked against* section.
    expect(msg).toContain('*What I checked against*');
    // "why" must lead with reasoning, not open on the ingredient list.
    expect(lines[0]).not.toMatch(/^[❌✅⚠️❓·]/);
  });

  it('marks a model-sourced tag distinctly from a dictionary one', () => {
    const evald = { mode: 'verdict', verdict: 'safe', profileLabel: 'Vegan', deciding: null };
    const explained = [
      { name: 'mystery emulsifier', tag: 'gelatin', violates: 'Vegan', overridden: false, alwaysWarn: false, source: 'model' },
    ];
    const msg = renderWhyExplanation({ evald, explained, productName: null, profileLabel: 'Vegan' });
    expect(msg).toContain("mystery emulsifier — Vegan (Claude's read)");
  });

  it('marks an overridden ingredient as user-cleared, not violating', () => {
    const evald = { mode: 'verdict', verdict: 'safe', profileLabel: 'Jain (Strict)', deciding: null };
    const explained = [
      { name: 'potato starch', tag: 'root_veg', violates: null, overridden: true, alwaysWarn: false, source: 'dictionary' },
    ];
    const msg = renderWhyExplanation({ evald, explained, productName: null, profileLabel: 'Jain (Strict)' });
    expect(msg).toContain('✅ potato starch — you said this is fine');
  });

  it('cross-contamination always shows the shared-facility warning', () => {
    const evald = { mode: 'verdict', verdict: 'safe', profileLabel: 'Peanut allergy', deciding: null };
    const explained = [
      { name: 'may contain peanuts', tag: 'cross_contamination:peanut', violates: null, overridden: false, alwaysWarn: true, source: 'dictionary' },
    ];
    const msg = renderWhyExplanation({ evald, explained, productName: null, profileLabel: 'Peanut allergy' });
    expect(msg).toContain('⚠️ may contain peanuts — shared-facility warning, always shown');
  });

  // ── Marker precedence (2026-08-12) ────────────────────────────────────────
  // alwaysWarn used to be checked first, so the one case that matters most
  // rendered as boilerplate: a DECLARED peanut allergy against "may contain
  // peanuts" is a hard ❌ from the evaluator, but this list called it a
  // "shared-facility warning, always shown" — routine, everybody gets this.
  it('a declared allergy beats the shared-facility marker: ❌, but keeps the reason', () => {
    const evald = {
      mode: 'verdict', verdict: 'not_safe', profileLabel: 'Peanut allergy',
      deciding: { name: 'may contain peanuts', detail: null, violates: 'Peanut allergy' },
    };
    const explained = [
      { name: 'may contain peanuts', tag: 'cross_contamination:peanut', violates: 'Peanut allergy', overridden: false, alwaysWarn: true, source: 'dictionary' },
    ];
    const msg = renderWhyExplanation({ evald, explained, productName: null, profileLabel: 'Peanut allergy' });
    expect(msg).toContain('❌ may contain peanuts — Peanut allergy (shared facility)');
    // The marker changes; the shared-facility fact must NOT be lost with it —
    // "may contain" and "contains" are different risks.
    expect(msg).toContain('shared facility');
    expect(msg).not.toContain('always shown');
  });

  it('the explanation cannot contradict the ❌ the message already gave', () => {
    // The property this whole ordering exists to protect: if the verdict says
    // not_safe because of an ingredient, the list must mark that same
    // ingredient as the violation — not as a generic notice.
    const evald = {
      mode: 'verdict', verdict: 'not_safe', profileLabel: 'Tree nut allergy',
      deciding: { name: 'may contain nuts', detail: null, violates: 'Tree nut allergy' },
    };
    const explained = [
      { name: 'may contain nuts', tag: 'cross_contamination:nuts_unspecified', violates: 'Tree nut allergy', overridden: false, alwaysWarn: true, source: 'dictionary' },
      { name: 'sugar', tag: null, violates: null, overridden: false, alwaysWarn: false, source: 'dictionary' },
    ];
    const msg = renderWhyExplanation({ evald, explained, productName: null, profileLabel: 'Tree nut allergy' });
    // Marker lines only — the reasoning line at the top also names the
    // ingredient, and it deliberately carries no marker.
    const listed = msg.split('\n')
      .filter((l) => /^[❌✅⚠️·]/.test(l))
      .find((l) => l.includes('may contain nuts'));
    expect(listed.startsWith('❌')).toBe(true);
  });

  it('an explicit override still beats the caution — the user said this is fine', () => {
    const evald = { mode: 'verdict', verdict: 'safe', profileLabel: 'Peanut allergy', deciding: null };
    const explained = [
      { name: 'may contain peanuts', tag: 'cross_contamination:peanut', violates: null, overridden: true, alwaysWarn: true, source: 'dictionary' },
    ];
    const msg = renderWhyExplanation({ evald, explained, productName: null, profileLabel: 'Peanut allergy' });
    expect(msg).toContain('✅ may contain peanuts — you said this is fine');
  });

  it('P1-13 regression: an UNDECLARED allergen still warns, unchanged', () => {
    // Nothing is suppressed by the reorder. A user with no nut rule at all
    // still sees the ⚠️ — that is the whole of P1-13 and it must not move.
    const evald = { mode: 'verdict', verdict: 'safe', profileLabel: 'Vegan', deciding: null };
    const explained = [
      { name: 'may contain peanuts', tag: 'cross_contamination:peanut', violates: null, overridden: false, alwaysWarn: true, source: 'dictionary' },
    ];
    const msg = renderWhyExplanation({ evald, explained, productName: null, profileLabel: 'Vegan' });
    expect(msg).toContain('⚠️ may contain peanuts — shared-facility warning, always shown');
  });

  it('markers and sort order agree: the ❌ line is first', () => {
    const evald = {
      mode: 'verdict', verdict: 'not_safe', profileLabel: 'Peanut allergy',
      deciding: { name: 'may contain peanuts', detail: null, violates: 'Peanut allergy' },
    };
    const explained = [
      { name: 'wheat flour', tag: null, violates: null, overridden: false, alwaysWarn: false, source: 'dictionary' },
      { name: 'may contain peanuts', tag: 'cross_contamination:peanut', violates: 'Peanut allergy', overridden: false, alwaysWarn: true, source: 'dictionary' },
    ];
    const msg = renderWhyExplanation({ evald, explained, productName: null, profileLabel: 'Peanut allergy' });
    const list = msg.split('\n').filter((l) => /^[❌✅⚠️·]/.test(l));
    expect(list[0]).toContain('may contain peanuts');
    expect(list[0].startsWith('❌')).toBe(true);
  });

  it('disclosure mode explains the veg call', () => {
    const evald = { mode: 'disclosure', vegCall: { verdict: 'not_safe', deciding: { name: 'gelatin', detail: 'animal-derived' } } };
    const msg = renderWhyExplanation({ evald, explained: [], productName: 'Mystery Snack', profileLabel: null });
    expect(msg.split('\n')[0]).toBe("gelatin is animal-derived, so this isn't vegetarian.");
    // No profile → the section states the gap rather than printing nothing,
    // which is the one place the "no diet set" affordance still lives.
    expect(msg).toContain('no diet set');
  });

  // 2026-07-25 live-testing feedback: a long ingredient list buried the ❌
  // violations deep in scan order. Violations now lead, in this priority:
  // ❌ violates → ⚠️ alwaysWarn → ✅ overridden → · everything else — stable
  // within each group.
  it('reorders the full list so violations lead, then cautions, then overrides, then everything else — stable within each group', () => {
    const evald = {
      mode: 'verdict', verdict: 'not_safe', profileLabel: 'Peanut allergy, Sesame allergy',
      deciding: { name: 'peanuts', detail: null, violates: 'Peanut allergy' },
    };
    const explained = [
      { name: 'corn flour', tag: null, violates: null, overridden: false, alwaysWarn: false, source: 'dictionary' },
      { name: 'onion powder', tag: 'onion', violates: null, overridden: false, alwaysWarn: false, source: 'dictionary' },
      { name: 'may contain peanuts', tag: 'cross_contamination:peanut', violates: null, overridden: false, alwaysWarn: true, source: 'dictionary' },
      { name: 'potato starch', tag: 'root_veg', violates: null, overridden: true, alwaysWarn: false, source: 'dictionary' },
      { name: 'peanuts', tag: 'peanut', violates: 'Peanut allergy', overridden: false, alwaysWarn: false, source: 'dictionary' },
      { name: 'sesame seeds', tag: 'sesame', violates: 'Sesame allergy', overridden: false, alwaysWarn: false, source: 'dictionary' },
    ];
    const msg = renderWhyExplanation({ evald, explained, productName: null, profileLabel: 'Peanut allergy, Sesame allergy' });
    // Order via relative position in the string — more robust than parsing
    // names back out (⚠️'s variation selector makes leading-char stripping fiddly).
    const posOf = (name) => msg.indexOf(name);
    const order = ['peanuts', 'sesame seeds', 'may contain peanuts', 'potato starch', 'corn flour', 'onion powder'];
    for (let i = 0; i < order.length - 1; i++) {
      expect(posOf(order[i])).toBeLessThan(posOf(order[i + 1]));
    }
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
// through renderWhyExplanation keeps the fixes they encode under test:
// never call a personal rule a diet, never state an assumed diet as the
// user's own.
const viaExplain = (v) => renderWhyExplanation({
  evald: v, explained: [], productName: v.productName || null,
  profileLabel: v.profileLabel || null, profileParts: v.profileParts || null,
});

describe('what Explain more says it checked against', () => {
  const base = {
    mode: 'verdict', verdict: 'safe', productName: 'Snack', deciding: null,
  };

  it('renders identities plain and avoidances with "no"', () => {
    const msg = viaExplain({
      ...base,
      profileLabel: 'Vegetarian, Jain, Peanut allergy',
      profileParts: [
        { label: 'Vegetarian', kind: 'identity' },
        { label: 'Jain', kind: 'identity' },
        { label: 'Peanut allergy', kind: 'avoid' },
      ],
    });
    expect(msg).toContain('Vegetarian · Jain · no peanut');
  });

  it('strips the "-free" suffix rather than saying "no Gluten-free"', () => {
    const msg = viaExplain({
      ...base,
      profileParts: [
        { label: 'Vegetarian', kind: 'identity' },
        { label: 'Gluten-free', kind: 'avoid' },
        { label: 'Dairy-free', kind: 'avoid' },
      ],
    });
    expect(msg).toContain('Vegetarian · no gluten · no dairy');
  });

  it('leaves a bare personal ingredient rule alone but for casing', () => {
    const msg = viaExplain({
      ...base,
      profileParts: [
        { label: 'Jain', kind: 'identity' },
        { label: 'onion', kind: 'avoid' },
      ],
    });
    expect(msg).toContain('Jain · no onion');
  });

  it('never says "no" in front of an identity', () => {
    // The failure this whole split exists to prevent.
    const msg = viaExplain({
      ...base,
      profileParts: [{ label: 'Vegetarian', kind: 'identity' }],
    });
    expect(msg).toContain('Vegetarian');
    expect(msg).not.toContain('no vegetarian');
  });

  it('falls back to the flat profileLabel when profileParts is absent', () => {
    // A stale "why" snapshot stores the profile it rendered against, and
    // predates profileParts — it must still produce a correct line, not none.
    const msg = viaExplain({ ...base, profileLabel: 'Vegetarian, Peanut allergy' });
    expect(msg).toContain('Vegetarian · Peanut allergy');
  });

  it('shows nothing at all when there is no profile', () => {
    const msg = viaExplain({ ...base, profileLabel: null, profileParts: [] });
    expect(msg).not.toContain('Checked as:');
  });

  it('shows the FULL list, including the restriction just named in the verdict', () => {
    // 2026-07-26 call, upheld: a complete list reads as more trustworthy than
    // one that quietly drops the entry it just cited above.
    const msg = viaExplain({
      mode: 'verdict', verdict: 'not_safe', productName: 'Bar',
      deciding: { name: 'peanut', detail: null, violates: 'Peanut allergy' },
      violations: [{ name: 'peanut', detail: null, violates: 'Peanut allergy' }],
      profileParts: [
        { label: 'Vegetarian', kind: 'identity' },
        { label: 'Peanut allergy', kind: 'avoid' },
      ],
    });
    expect(msg).toContain('Vegetarian · no peanut');
  });
});

// ============================================
// Disclosure mode's "Checked as:" (2026-07-27). A user with no diet set is
// exactly who most needs to know what the answer was measured against —
// without it a disclosure reads as though it were a personal verdict, which
// is the confusion the diet picklist copy was already rewritten to address.
// It's also how the line gets DISCOVERED: someone learns to trust and check
// it before they have a profile at all.
// ============================================
describe('renderVerdict — "Checked as:" in disclosure mode', () => {
  const disclosure = (extra = {}) => renderVerdict({
    mode: 'disclosure', productName: 'Some Snack',
    vegCall: { verdict: 'safe' }, notable: [], cautions: [], ...extra,
  });

  it('states the gap instead of a profile', () => {
    expect(disclosure()).toContain('🔍 Checked as: no diet set yet — general ingredients only');
  });

  it('carries no call to action — the footer already has one', () => {
    // Status here, instruction in the footer. Repeating "change my diet" one
    // line above itself reads as nagging.
    const msg = disclosure();
    const checkedLine = msg.split('\n').find((l) => l.startsWith('🔍 Checked as:'));
    expect(checkedLine).not.toContain('change my diet');
    expect(msg).toContain('💡 Customize further by typing "change my diet"');
  });

  it('still appears when the diet picklist is riding this same message', () => {
    // suppressDietCta drops the FOOTER cta only — the status line is not a
    // competing CTA, and the picklist below it makes more sense with it.
    const msg = disclosure({ suppressDietCta: true });
    expect(msg).toContain('🔍 Checked as: no diet set yet');
    expect(msg).not.toContain('💡 Customize further');
  });

  it('sits above the promoted allergy line, so the escalation reads last', () => {
    const msg = disclosure({
      vegCall: { verdict: 'not_safe', deciding: { name: 'gelatin' } },
      hasAllergyTag: true,
    });
    expect(msg.indexOf('🔍 Checked as:')).toBeLessThan(msg.indexOf(ALLERGY_SELFCHECK));
  });

  it('a verdict-mode message with no profile at all still shows nothing', () => {
    // Only disclosure mode gets the no-diet wording; an empty verdict-mode
    // profile is a bug, not a state to narrate.
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe', productName: 'Snack',
      deciding: null, profileLabel: null, profileParts: [],
    });
    expect(msg).not.toContain('Checked as:');
  });
});

// ============================================
// "_Not suitable for your garlic diet_" (live, 2026-07-27). A rule you ADDED
// is not a diet you FOLLOW. Reuses profileParts' identity/avoid split rather
// than inventing a second opinion about which is which.
// ============================================
describe('a personal rule is never called a diet (§3.2.1 successor)', () => {
  // The italic "_Not suitable for your Vegetarian diet_" line left the verdict
  // with §3.2.1 — it restated the user's own setting on the most-read line.
  // The FIX it carried has to outlive it: someone whose only rule is an
  // ingredient must never be told about their "garlic diet" (found live
  // 2026-07-27). That now rests on reasoningLine reading profileParts.kind
  // instead of guessing from list order.
  const why = (parts, label) => renderWhyExplanation({
    evald: { mode: 'verdict', verdict: 'safe', profileLabel: label, profileParts: parts, deciding: null },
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
    expect(msg).toContain('*What I checked against*');
    expect(msg).toContain('Vegetarian · no peanut');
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
  const why = (parts) => renderWhyExplanation({
    evald: { mode: 'verdict', verdict: 'safe', profileParts: parts, deciding: null },
    explained: [], productName: null, profileLabel: null, profileParts: parts,
  });

  it('renders an avoidance as "no X" and an identity plain, whatever the order', () => {
    const msg = why([{ label: 'garlic', kind: 'avoid' }, { label: 'Vegetarian', kind: 'identity' }]);
    expect(msg).toContain('no garlic');
    expect(msg).toContain('Vegetarian');
    expect(msg).not.toMatch(/no Vegetarian/);
  });

  it('a ✅ verdict names no diet at all any more', () => {
    // §2: "✅ Vegetarian" for a user who told us they are vegetarian spends the
    // most valuable line in the message on the least surprising fact.
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe', productName: 'Plain Rice',
      profileParts: [{ label: 'Vegetarian', kind: 'identity' }],
    });
    expect(msg).toContain("Plain Rice\n✅ You're good");
  });
});

describe('an assumed base diet is never stated as the user’s', () => {
  // Someone who never picked a diet is defaulted to vegetarian so they get a
  // real verdict at all. The message must never repay that by claiming they
  // told us (2026-07-28). The italic lines that carried this left the verdict
  // with §3.2.1; the fix now rests on kind:'default' in reasoningLine and
  // checkedAsPart.
  const assumed = [{ label: 'Vegetarian', kind: 'default' }, { label: 'Peanut allergy', kind: 'avoid' }];
  const picked = [{ label: 'Vegetarian', kind: 'identity' }, { label: 'Peanut allergy', kind: 'avoid' }];
  const why = (parts, evald = {}) => renderWhyExplanation({
    evald: { mode: 'verdict', verdict: 'safe', profileParts: parts, deciding: null, ...evald },
    explained: [], productName: null, profileLabel: 'Vegetarian, Peanut allergy', profileParts: parts,
  });

  it('marks an assumed diet as assumed, and never as the user’s own', () => {
    const msg = why(assumed);
    expect(msg).toContain('vegetarian (assumed)');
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
    expect(msg).toContain('Vegetarian · no peanut');
    expect(msg).not.toContain('assumed');
  });

  it('the verdict says nothing about the user either way', () => {
    const both = [assumed, picked].map((parts) => renderVerdict({
      mode: 'verdict', verdict: 'safe', productName: 'Some Sweet',
      profileLabel: 'Vegetarian, Peanut allergy', profileParts: parts, noDietSet: false,
    }));
    expect(both[0]).toBe(both[1]);
    expect(both[0]).toBe("Some Sweet\n✅ You're good");
  });
});

describe('renderVerdict — the "no diet set" CTA', () => {
  const base = {
    mode: 'verdict', verdict: 'safe', productName: 'Plain Biscuits',
  };
  const CTA = '💡 Customize further by typing "change my diet"';

  it('shows for a user with an allergy but no diet — the case it used to miss', () => {
    const msg = renderVerdict({
      ...base,
      profileLabel: 'Vegetarian, Peanut allergy',
      profileParts: [{ label: 'Vegetarian', kind: 'default' }, { label: 'Peanut allergy', kind: 'avoid' }],
      noDietSet: true,
    });
    expect(msg).toContain(CTA);
  });

  it('does not show once a diet is actually set', () => {
    const msg = renderVerdict({
      ...base,
      profileLabel: 'Vegan',
      profileParts: [{ label: 'Vegan', kind: 'identity' }],
      noDietSet: false,
    });
    expect(msg).not.toContain(CTA);
  });

  it('stands down when the "Set my diet" button is riding the same message', () => {
    const msg = renderVerdict({ ...base, noDietSet: true, suppressDietCta: true });
    expect(msg).not.toContain(CTA);
  });

  it('stands down when the real picklist is riding the same message', () => {
    const msg = renderVerdict({ mode: 'disclosure', vegCall: { verdict: 'safe' }, suppressDietCta: true });
    expect(msg).not.toContain(CTA);
  });

  // Stale "why" snapshots and any caller not yet passing the field.
  it('falls back to the old profileLabel test when noDietSet is absent', () => {
    expect(renderVerdict({ ...base, profileLabel: null })).toContain(CTA);
    expect(renderVerdict({ ...base, profileLabel: 'Vegan' })).not.toContain(CTA);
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

  it('keeps "Also found" when nothing else is asking', () => {
    expect(cheese()).toContain('🔍 Also found:');
  });

  it('drops a sub-ingredient list from the name', () => {
    const msg = cheese();
    expect(msg).toContain('Cheddar Cheese, Potato Starch');
    expect(msg).not.toContain('cultured milk');
    expect(msg).not.toContain('prevent caking');
  });

  it('KEEPS a short alias, which is often the word the reader knows', () => {
    const msg = renderVerdict({
      mode: 'disclosure', productName: 'Parle-G', vegCall: { verdict: 'safe' },
      notable: [{ category: 'gluten_free', name: 'wheat (maida)' }],
    });
    expect(msg).toContain('wheat (maida)');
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
    const msg = renderWhyExplanation({
      evald: { mode: 'verdict', verdict: 'safe', profileLabel: 'Vegetarian, Peanut allergy', profileParts: assumed },
      explained: [], productName: 'Snack', profileLabel: 'Vegetarian, Peanut allergy', profileParts: assumed,
    });
    expect(msg).toContain('Nothing here matches your Peanut allergy restrictions.');
    expect(msg).not.toContain('your Vegetarian, Peanut allergy restrictions');
  });

  it('"why" says nothing was flagged when the user chose nothing at all', () => {
    const msg = renderWhyExplanation({
      evald: { mode: 'verdict', verdict: 'safe', profileLabel: 'Vegetarian', profileParts: [{ label: 'Vegetarian', kind: 'default' }] },
      explained: [], productName: 'Snack',
    });
    expect(msg).toContain('Nothing here was flagged.');
  });

  it('"why" is unchanged for a picked diet', () => {
    const msg = renderWhyExplanation({
      evald: { mode: 'verdict', verdict: 'safe', profileLabel: 'Vegan', profileParts: picked },
      explained: [], productName: 'Snack', profileLabel: 'Vegan', profileParts: picked,
    });
    expect(msg).toContain('Nothing here matches your Vegan restrictions.');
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
    expect(msg).toContain('Contains: gelatin — made from animal bones and skin.');
  });
});
