// ============================================
// verdict.test.js — pure-logic tests for the §4.5 message-anatomy renderer
// (PRD P1-21..24, P1-28, P1-29b).
// ============================================
import { describe, it, expect } from 'vitest';
import {
  renderVerdict, receiptLine, orderNotable, renderWhyExplanation, renderPreparedFoodVerdict,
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

describe('renderVerdict — verdict mode (minimal shape, 2026-07-26 v6)', () => {
  it('❌ names the specific violated diet in italics on its own line, and 🚫 introduces a bullet list of up to 2 violations plus a "details" bullet when a 3rd exists', () => {
    const msg = renderVerdict({
      mode: 'verdict',
      verdict: 'not_safe',
      productName: 'Parle-G Gold',
      profileLabel: 'Vegan, Nut allergy',
      deciding: { name: 'gelatin', detail: 'animal-derived', violates: 'Vegan' },
      violations: [
        { name: 'gelatin', detail: 'animal-derived', violates: 'Vegan' },
        { name: 'tree nut paste', detail: null, violates: 'Nut allergy' },
        { name: 'whey', detail: null, violates: 'Nut allergy' },
      ],
      cautions: [{ name: 'may contain tree nuts', detail: 'shared facility' }],
      allergens: [{ name: 'tree nut paste' }, { name: 'may contain tree nuts', detail: 'shared facility' }],
      hasAllergyTag: true,
      hint: 'Reply "why" for details',
    });
    expect(msg.split('\n')[0]).toBe('❌ Parle-G Gold');
    expect(msg).toContain('_Not suitable for your Vegan diet_');
    // Up to 2 violations named as bullets (no blank line before the list), a
    // 3rd exists → "details" bullet appended.
    expect(msg).toContain('🚫 Contains ingredients like:\n• gelatin (animal-derived)\n• tree nut paste\n• Type "details" to see the rest.');
    // Preferences line now shows the FULL profileLabel, unfiltered (2026-07-26).
    expect(msg).toContain('🔍 I checked this based on your preferences: Vegan, Nut allergy.');
    expect(msg).toContain('⚠️ I also found:\n• tree nut paste\n• may contain tree nuts (shared facility)');
    // Self-serve invite models the actual "flag X" trigger phrase — a bare
    // reply doesn't match RE_EDIT_SIGNAL (commands.js), so the CTA must not
    // just say "type which ones."
    expect(msg).toContain('💡 Type "flag tree nut paste" (or whichever ones apply) if you\'d like me to remember tree nut paste for future scans.');
    expect(msg).not.toContain('Diet Compatibility');
    expect(msg).not.toContain('Why?');
    expect(msg).not.toContain('--------------------');
    expect(msg).toContain('Reply "why" for details');
  });

  it('exactly 2 violations are both named, no "details" bullet tacked on', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe',
      productName: 'Nutty Bar', profileLabel: 'Peanut allergy',
      violations: [
        { name: 'peanut', detail: null, violates: 'Peanut allergy' },
        { name: 'peanut oil', detail: null, violates: 'Peanut allergy' },
      ],
    });
    expect(msg).toContain('🚫 Contains ingredients like:\n• peanut\n• peanut oil');
    expect(msg).not.toContain('details');
  });

  it('a single violation is shown inline, not as a bullet list', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe',
      productName: 'Nutty Bar', profileLabel: 'Peanut allergy',
      violations: [{ name: 'peanut', detail: null, violates: 'Peanut allergy' }],
    });
    expect(msg).toContain('🚫 Contains: peanut.');
    expect(msg).not.toContain('Contains ingredients like');
    expect(msg).not.toContain('details');
    // The one preference IS the violated one — still shown in full (unfiltered list).
    expect(msg).toContain('🔍 I checked this based on your preferences: Peanut allergy.');
  });

  it('✅ safe names the user\'s primary diet pick in italics, no ingredient listing when nothing is allergy-tier', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Amul Cheese', profileLabel: 'Vegetarian, Peanut allergy',
      deciding: null, hint: 'Reply "menu" for options',
    });
    expect(msg.split('\n')[0]).toBe('✅ Amul Cheese');
    expect(msg).toContain('_Suitable for your Vegetarian diet_');
    expect(msg).not.toContain('I also found');
    expect(msg).not.toContain('contains ingredients');
    // Full profile list shown, unfiltered.
    expect(msg).toContain('🔍 I checked this based on your preferences: Vegetarian, Peanut allergy.');
  });

  it('a ✅ still names allergens under "⚠️ I also found:" (P1-29b non-negotiable self-check, now with specifics instead of a generic sentence) and invites a flag with working phrasing', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Safe Snack', profileLabel: 'Peanut allergy',
      deciding: null, hasAllergyTag: true, allergens: [{ name: 'peanut oil' }],
    });
    expect(msg.startsWith('✅ Safe Snack')).toBe(true);
    expect(msg).toContain('⚠️ I also found:\n• peanut oil');
    expect(msg).toContain('💡 Type "flag peanut oil" (or whichever ones apply) if you\'d like me to remember peanut oil for future scans.');
    // The old generic sentence is gone from verdict mode — replaced by named allergens.
    expect(msg).not.toContain(ALLERGY_SELFCHECK_CALM);
    expect(msg).not.toContain(ALLERGY_SELFCHECK);
  });

  it('❓ uncertain gets its own "Can\'t say for sure" italic line, reason under "❓ Why:", allergens still noted, full preferences shown', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'uncertain',
      productName: 'Mystery Mix', profileLabel: 'Peanut allergy',
      uncertain: { reason: 'natural flavors — source unclear', nextAction: 'Want me to check the maker?' },
      hasAllergyTag: true, allergens: [{ name: 'peanut flour' }],
      hint: 'Reply "why" for details',
    });
    expect(msg.split('\n')[0]).toBe(`❓ Mystery Mix`);
    expect(msg).toContain(`_Can't say for sure_`);
    expect(msg).toContain('❓ Why: natural flavors — source unclear');
    expect(msg).toContain('Want me to check the maker?');
    expect(msg).toContain('⚠️ I also found:\n• peanut flour');
    expect(msg).toContain('🔍 I checked this based on your preferences: Peanut allergy.');
  });

  it('never shows the "I also found" section at all when no allergy-tier ingredient is present', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Plain Rice', profileLabel: 'Vegetarian', deciding: null,
    });
    expect(msg).not.toContain('I also found');
  });

  it('falls back to `deciding` alone (shown inline) when `violations` is absent (back-compat with older callers)', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe',
      productName: 'Nutty Bar', profileLabel: 'Peanut allergy',
      deciding: { name: 'peanut', detail: null, violates: 'Peanut allergy' },
    });
    expect(msg).toContain('🚫 Contains: peanut.');
  });

  it('omits the italic diet line and the preferences line gracefully when there is no profileLabel at all (edge case, verdict mode always implies a confirmed profile in practice)', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Mystery Item', profileLabel: null, deciding: null,
    });
    expect(msg.split('\n')[0]).toBe('✅ Mystery Item');
    expect(msg).not.toContain('_Suitable for');
    expect(msg).not.toContain('checked against');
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

describe('renderVerdict — preferences section never repeats a customization count (2026-07-25, dropped)', () => {
  it('never shows a "customized to you" count, even when customizedCount is passed — every customization is already one of the named bullets above it', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Tillamook Creamery Cheese Blend', profileLabel: 'Vegetarian',
      customizedCount: 2, deciding: null,
    });
    expect(msg.split('\n')[0]).toBe('✅ Tillamook Creamery Cheese Blend');
    expect(msg).toContain('_Suitable for your Vegetarian diet_');
    expect(msg).not.toContain('customized to you');
  });

  it('never shows it in disclosure mode either — and disclosure mode has no preferences section at all now (2026-07-26 v8)', () => {
    const msg = renderVerdict({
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
    expect(msg).toContain('Gummy Bears · checked against: Vegan');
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

  it('disclosure mode explains the veg call', () => {
    const evald = { mode: 'disclosure', vegCall: { verdict: 'not_safe', deciding: { name: 'gelatin', detail: 'animal-derived' } } };
    const msg = renderWhyExplanation({ evald, explained: [], productName: 'Mystery Snack', profileLabel: null });
    expect(msg.split('\n')[0]).toBe("gelatin is animal-derived, so this isn't vegetarian.");
    expect(msg).toContain('checked against: no diet set — say "change my diet" anytime');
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
