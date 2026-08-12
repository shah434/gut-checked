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
    expect(msg).toContain('🔍 Checked as: Vegan · Nut allergy');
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
    expect(msg).toContain('🔍 Checked as: Peanut allergy');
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
    expect(msg).toContain('🔍 Checked as: Vegetarian · Peanut allergy');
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

  // -- askingAboutTags: the verdict CTA must not duplicate an interactive ask --
  // The bug this closes (2026-07-27): a peanut scan sent the verdict's typed
  // 'Type "flag peanut"' CTA AND, two seconds later, a category ask with
  // [Peanut allergy] [None] — the same question in two modalities, built a
  // month apart, neither aware of the other.
  it('drops the typed flag CTA for an allergen an interactive ask already covers', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Safe Snack', profileLabel: 'Vegetarian',
      deciding: null, hasAllergyTag: true,
      allergens: [{ name: 'peanut oil', tag: 'peanut' }],
      askingAboutTags: new Set(['peanut']),
    });
    // The allergen is still NAMED — only the redundant CTA goes.
    expect(msg).toContain('⚠️ I also found:\n• peanut oil');
    expect(msg).not.toContain('Type "flag');
  });

  // REVERSED 2026-07-27 after live testing. This used to keep the CTA for any
  // allergen the ask didn't cover; in practice a peanut ask still printed
  // 'Type "flag wheat fibre"' directly above the buttons, and the message
  // read as two competing instructions even though they named different
  // ingredients. ANY ask now suppresses the CTA outright.
  it('drops the CTA entirely when an ask rides the message, even for an allergen it does not cover', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Safe Snack', profileLabel: 'Vegetarian',
      deciding: null, hasAllergyTag: true,
      allergens: [{ name: 'peanut oil', tag: 'peanut' }, { name: 'sesame seeds', tag: 'sesame' }],
      askingAboutTags: new Set(['peanut']),
    });
    // Both allergens are still NAMED under "⚠️ I also found:" — only the
    // typed instruction goes. Nothing is stranded: the add loop's picker
    // lists every flaggable tag on the label.
    expect(msg).toContain('• sesame seeds');
    expect(msg).not.toContain('Type "flag');
  });

  it('a cross-contamination caution is covered by its SUBJECT tag, not its raw tag id', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Safe Snack', profileLabel: 'Vegetarian',
      deciding: null, hasAllergyTag: true,
      // verdict-eval reports 'cross_contamination:peanut' as tag 'peanut',
      // so a peanut ask covers the "may contain" line too — confirming it
      // turns both into a hard ❌.
      allergens: [{ name: 'may contain peanuts', detail: 'shared facility', tag: 'peanut' }],
      askingAboutTags: new Set(['peanut']),
    });
    expect(msg).toContain('• may contain peanuts (shared facility)');
    expect(msg).not.toContain('Type "flag');
  });

  it('no ask this turn → every allergen keeps its CTA (absent and empty behave alike)', () => {
    const base = {
      mode: 'verdict', verdict: 'safe',
      productName: 'Safe Snack', profileLabel: 'Vegetarian',
      deciding: null, hasAllergyTag: true,
      allergens: [{ name: 'peanut oil', tag: 'peanut' }],
    };
    expect(renderVerdict(base)).toContain('💡 Type "flag peanut oil"');
    expect(renderVerdict({ ...base, askingAboutTags: new Set() })).toContain('💡 Type "flag peanut oil"');
    expect(renderVerdict({ ...base, askingAboutTags: [] })).toContain('💡 Type "flag peanut oil"');
  });

  it('accepts askingAboutTags as a plain array, not only a Set', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Safe Snack', profileLabel: 'Vegetarian',
      deciding: null, hasAllergyTag: true,
      allergens: [{ name: 'peanut oil', tag: 'peanut' }],
      askingAboutTags: ['peanut'],
    });
    expect(msg).not.toContain('Type "flag');
  });

  it('an untagged allergen is still NAMED, though the CTA goes with the rest', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe',
      productName: 'Safe Snack', profileLabel: 'Vegetarian',
      deciding: null, hasAllergyTag: true,
      allergens: [{ name: 'mystery nut thing' }],
      askingAboutTags: new Set(['peanut']),
    });
    expect(msg).toContain('• mystery nut thing');
    expect(msg).not.toContain('Type "flag');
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
    expect(msg).toContain('🔍 Checked as: Peanut allergy');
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
describe('renderVerdict — the "Checked as:" line', () => {
  const base = {
    mode: 'verdict', verdict: 'safe', productName: 'Snack', deciding: null,
  };

  it('renders identities plain and avoidances with "no"', () => {
    const msg = renderVerdict({
      ...base,
      profileLabel: 'Vegetarian, Jain, Peanut allergy',
      profileParts: [
        { label: 'Vegetarian', kind: 'identity' },
        { label: 'Jain', kind: 'identity' },
        { label: 'Peanut allergy', kind: 'avoid' },
      ],
    });
    expect(msg).toContain('🔍 Checked as: Vegetarian · Jain · no peanut');
  });

  it('strips the "-free" suffix rather than saying "no Gluten-free"', () => {
    const msg = renderVerdict({
      ...base,
      profileParts: [
        { label: 'Vegetarian', kind: 'identity' },
        { label: 'Gluten-free', kind: 'avoid' },
        { label: 'Dairy-free', kind: 'avoid' },
      ],
    });
    expect(msg).toContain('🔍 Checked as: Vegetarian · no gluten · no dairy');
  });

  it('leaves a bare personal ingredient rule alone but for casing', () => {
    const msg = renderVerdict({
      ...base,
      profileParts: [
        { label: 'Jain', kind: 'identity' },
        { label: 'onion', kind: 'avoid' },
      ],
    });
    expect(msg).toContain('🔍 Checked as: Jain · no onion');
  });

  it('never says "no" in front of an identity', () => {
    // The failure this whole split exists to prevent.
    const msg = renderVerdict({
      ...base,
      profileParts: [{ label: 'Vegetarian', kind: 'identity' }],
    });
    expect(msg).toContain('🔍 Checked as: Vegetarian');
    expect(msg).not.toContain('no vegetarian');
  });

  it('falls back to the flat profileLabel when profileParts is absent', () => {
    // A stale "why" snapshot stores the profile it rendered against, and
    // predates profileParts — it must still produce a correct line, not none.
    const msg = renderVerdict({ ...base, profileLabel: 'Vegetarian, Peanut allergy' });
    expect(msg).toContain('🔍 Checked as: Vegetarian · Peanut allergy');
  });

  it('shows nothing at all when there is no profile', () => {
    const msg = renderVerdict({ ...base, profileLabel: null, profileParts: [] });
    expect(msg).not.toContain('Checked as:');
  });

  it('shows the FULL list, including the restriction just named in the verdict', () => {
    // 2026-07-26 call, upheld: a complete list reads as more trustworthy than
    // one that quietly drops the entry it just cited above.
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe', productName: 'Bar',
      violations: [{ name: 'peanut', detail: null, violates: 'Peanut allergy' }],
      profileParts: [
        { label: 'Vegetarian', kind: 'identity' },
        { label: 'Peanut allergy', kind: 'avoid' },
      ],
    });
    expect(msg).toContain('🔍 Checked as: Vegetarian · no peanut');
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
describe('renderVerdict — the violated-rule line', () => {
  it('says "diet" for a diet identity', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe', productName: 'X',
      deciding: { name: 'gelatin', violates: 'Vegetarian' },
      profileParts: [{ label: 'Vegetarian', kind: 'identity' }],
    });
    expect(msg).toContain('_Not suitable for your Vegetarian diet_');
  });

  it('says "you avoid" for a personal ingredient rule', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe', productName: 'X',
      deciding: { name: 'Garlic Powder', violates: 'garlic' },
      profileParts: [
        { label: 'Vegetarian', kind: 'identity' },
        { label: 'garlic', kind: 'avoid' },
      ],
    });
    expect(msg).toContain('_You avoid garlic_');
    expect(msg).not.toContain('garlic diet');
  });

  it('drops the "allergy"/"-free" suffix the same way the Checked as line does', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe', productName: 'X',
      deciding: { name: 'peanut oil', violates: 'Peanut allergy' },
      profileParts: [{ label: 'Peanut allergy', kind: 'avoid' }],
    });
    expect(msg).toContain('_You avoid peanut_');
  });

  it('falls back to the diet phrasing with no profileParts, as every old message did', () => {
    // A stale "why" snapshot stores the profile it rendered against and
    // predates profileParts — it must render as it always did, not break.
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe', productName: 'X',
      deciding: { name: 'gelatin', violates: 'Vegetarian' },
      profileLabel: 'Vegetarian',
    });
    expect(msg).toContain('_Not suitable for your Vegetarian diet_');
  });
});

describe('renderVerdict — the ✅ diet line names an IDENTITY, never a rule', () => {
  it('picks the first identity even when an avoidance sorts ahead of it', () => {
    // Reachable via base_diet 'non_vegetarian', whose BASE_DIET_CATEGORIES
    // entry is [] — so profileLabel can genuinely start with a personal rule.
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe', productName: 'Plain Rice', deciding: null,
      profileParts: [
        { label: 'garlic', kind: 'avoid' },
        { label: 'Vegetarian', kind: 'identity' },
      ],
    });
    expect(msg).toContain('_Suitable for your Vegetarian diet_');
    expect(msg).not.toContain('garlic diet');
  });

  it('says nothing rather than calling a personal rule a diet', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe', productName: 'Plain Rice', deciding: null,
      profileParts: [{ label: 'garlic', kind: 'avoid' }],
    });
    expect(msg).not.toContain('garlic diet');
    expect(msg).toContain('🔍 Checked as: no garlic');
  });

  it('still uses the first part when there are no profileParts (stale snapshot)', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'safe', productName: 'Plain Rice', deciding: null,
      profileLabel: 'Vegetarian, Peanut allergy',
    });
    expect(msg).toContain('_Suitable for your Vegetarian diet_');
  });
});

// ============================================
// The 'default' profileParts kind (2026-07-28) — a base diet nobody picked.
//
// Two wordings were tried against this renderer first and both failed:
// 'identity' gave "_Not suitable for your Vegetarian diet_" (claims a diet
// they never picked) and 'avoid' gave "_You avoid vegetarian_" / "Checked as:
// no vegetarian" (nonsense). The third branch borrows disclosure mode's
// wording, which states a fact about the FOOD and is true for every reader.
// ============================================
describe('renderVerdict — an assumed base diet is never stated as the user’s', () => {
  const assumedVeg = [
    { label: 'Vegetarian', kind: 'default' },
    { label: 'Peanut allergy', kind: 'avoid' },
  ];

  const notSafe = (parts) => renderVerdict({
    mode: 'verdict', verdict: 'not_safe', productName: 'Some Sweet',
    profileLabel: 'Vegetarian, Peanut allergy', profileParts: parts,
    deciding: { name: 'Gelatin', detail: 'animal-derived', violates: 'Vegetarian' },
  });

  const safe = (parts) => renderVerdict({
    mode: 'verdict', verdict: 'safe', productName: 'Plain Biscuits',
    profileLabel: 'Vegetarian, Peanut allergy', profileParts: parts,
  });

  it('❌ states it about the food, not the person', () => {
    expect(notSafe(assumedVeg)).toContain('_Not vegetarian_');
  });

  it('❌ never claims a diet the user did not pick', () => {
    expect(notSafe(assumedVeg)).not.toContain('Not suitable for your Vegetarian diet');
  });

  it('❌ never renders the avoid shape for a diet', () => {
    const msg = notSafe(assumedVeg);
    expect(msg).not.toContain('You avoid vegetarian');
    expect(msg).not.toContain('no vegetarian');
  });

  it('✅ names the food, not a diet the user never claimed', () => {
    const msg = safe(assumedVeg);
    expect(msg).toContain('_Vegetarian_');
    expect(msg).not.toContain('Suitable for your Vegetarian diet');
  });

  it('marks the assumption in the receipt line, and sorts it last', () => {
    expect(notSafe(assumedVeg)).toContain('🔍 Checked as: no peanut · vegetarian (assumed)');
  });

  it('sorts the assumption last even when it arrives first in the array', () => {
    // restrictions are built base-diet-first, so this IS the real input order.
    expect(safe(assumedVeg)).toContain('no peanut · vegetarian (assumed)');
  });

  // Regression guards: a user who DID pick keeps every word they had before.
  it('leaves a picked diet completely unchanged', () => {
    const picked = [
      { label: 'Vegetarian', kind: 'identity' },
      { label: 'Peanut allergy', kind: 'avoid' },
    ];
    expect(notSafe(picked)).toContain('_Not suitable for your Vegetarian diet_');
    expect(safe(picked)).toContain('_Suitable for your Vegetarian diet_');
    expect(notSafe(picked)).toContain('🔍 Checked as: Vegetarian · no peanut');
  });

  // A stale "why" snapshot stores no profileParts at all.
  it('falls back to the pre-2026-07-27 wording with no profileParts', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe', productName: 'Some Sweet',
      profileLabel: 'Vegetarian, Peanut allergy',
      deciding: { name: 'Gelatin', violates: 'Vegetarian' },
    });
    expect(msg).toContain('_Not suitable for your Vegetarian diet_');
    // Unchanged: the no-parts fallback has always split profileLabel and
    // rejoined it with the receipt line's own separator.
    expect(msg).toContain('🔍 Checked as: Vegetarian · Peanut allergy');
  });

  // The personal-rule fix from 2026-07-27 must survive alongside this one.
  it('still says "_You avoid garlic_" for a personal ingredient rule', () => {
    const msg = renderVerdict({
      mode: 'verdict', verdict: 'not_safe', productName: 'Masala Mix',
      profileLabel: 'Vegetarian, Garlic',
      profileParts: [{ label: 'Vegetarian', kind: 'default' }, { label: 'Garlic', kind: 'avoid' }],
      deciding: { name: 'Garlic powder', violates: 'Garlic' },
    });
    expect(msg).toContain('_You avoid garlic_');
    expect(msg).toContain('🔍 Checked as: no garlic · vegetarian (assumed)');
  });
});

// ============================================
// The diet CTA's gate (2026-07-28). It was keyed on `!profileLabel`, which is
// false for anyone carrying a flagged allergy — so a user with a profile but
// no diet saw no diet affordance at all, on any surface. `noDietSet` lets the
// caller pass what it actually knows (hasConfirmedDiet).
// ============================================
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
    expect(msg).toContain('🚫 Contains: peanut oil.');
  });

  it('a MODEL guess says "Might have" — the dictionary never confirmed it', () => {
    // §3.2.2 made an unconfirmed allergen DECIDE the verdict. The ❌ is right
    // (unsure means skip) but "Contains groundnut extract" asserts a fact we
    // do not have, and the one user who checks the packet and finds none
    // stops trusting the app.
    const v = viol({ name: 'groundnut extract', tag: 'peanut', source: 'model' });
    const msg = renderVerdict({ ...base, deciding: v, violations: [v] });
    expect(msg).toContain('🚫 Might have: groundnut extract.');
    expect(msg).not.toContain('Contains');
  });

  it('one guess among several hedges the whole line', () => {
    const msg = renderVerdict({
      ...base,
      violations: [
        viol({ name: 'peanut oil', tag: 'peanut', source: 'dictionary' }),
        viol({ name: 'mystery paste', tag: 'sesame', source: 'model' }),
      ],
    });
    expect(msg).toContain('🚫 Might have ingredients like:');
  });

  it('a missing source stays confident — old cached entries must not all hedge', () => {
    const v = viol({ name: 'peanut oil', tag: 'peanut' });
    expect(renderVerdict({ ...base, deciding: v, violations: [v] })).toContain('🚫 Contains:');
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
    expect(msg).toContain('🚫 Contains: gelatin — made from animal bones and skin.');
  });
});
