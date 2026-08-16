// ============================================
// panel-render.test.js — INGREDIENT_ENGINE_SPEC.md build step 10,
// renderExplainMorePanel (src/verdict.js).
// ============================================
import { describe, it, expect } from 'vitest';
import { renderExplainMorePanel } from '../src/verdict.js';
import { computePanelFacts } from '../src/panel-facts.js';

function ing(name, tag, extra = {}) {
  return { name, tag, ...extra };
}

describe('renderExplainMorePanel — header per verdict state', () => {
  const panel = computePanelFacts({ ingredients: [], nutriments: {} });

  it('❌ gets "WHY THIS IS ❌"', () => {
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Honey', tag: 'honey' } },
      panel, ingredients: [], productName: 'Cereal Bar',
    });
    expect(msg).toContain('*WHY THIS IS ❌*');
  });

  it('❓ gets "WHY I\'M NOT SURE"', () => {
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'uncertain', uncertain: { name: 'Glycerin', tag: 'glycerin' } },
      panel, ingredients: [], productName: 'Cereal Bar',
    });
    expect(msg).toContain("*WHY I'M NOT SURE*");
  });

  it('✅ gets "WHAT I CHECKED"', () => {
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe', profileParts: [{ label: 'Vegan', kind: 'identity' }] },
      panel, ingredients: [], productName: 'Cereal Bar',
    });
    expect(msg).toContain('*WHAT I CHECKED*');
    expect(msg).toContain('Nothing here breaks vegan');
  });

  it('no profile gets "WHAT I CAN TELL YOU" plus the ask', () => {
    const msg = renderExplainMorePanel({
      evald: { mode: 'disclosure', vegCall: { verdict: 'safe' } },
      panel, ingredients: [], productName: 'Cereal Bar',
    });
    expect(msg).toContain('*WHAT I CAN TELL YOU*');
    expect(msg).toContain("I don't know your rules yet");
  });
});

describe('renderExplainMorePanel — weak-source disclosure special case, untouched', () => {
  it('bypasses spine and panel sections entirely, matching renderWhyExplanation verbatim', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 60, fiber: 1 } });
    const msg = renderExplainMorePanel({
      evald: { mode: 'disclosure', vegCall: { weakSource: true } },
      panel, ingredients: [ing('Sugar', null)],
      explained: [{ name: 'Sugar' }, { name: 'Palm Oil' }],
      productName: 'Web Result Snack',
    });
    expect(msg).toContain('*What I could check*');
    expect(msg).toContain('online database');
    expect(msg).not.toContain('BLOOD SUGAR');
    expect(msg).not.toContain('*What this is*');
  });
});

describe('renderExplainMorePanel — the spine', () => {
  it('three distinct ingredients, no fat third: comma-and template', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: {} });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' },
      panel,
      // 'traditional_sugar' carries no plainName yet (only 'wheat' does, per
      // step 5's scoping) — falls back to the ingredient's own label text,
      // lowercased, per §"The spine"'s own fallback rule.
      ingredients: [ing('Maida', 'wheat'), ing('Jaggery', 'traditional_sugar'), ing('Salt', null)],
      productName: 'Biscuit',
    });
    expect(msg).toContain('*What this is*');
    expect(msg).toContain('White flour, jaggery and salt.');
  });

  it('third ingredient is a fat: "held together with" template', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: {} });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' },
      panel,
      ingredients: [ing('Maida', 'wheat'), ing('Sugar', null), ing('Palm Oil', 'palm_oil')],
      productName: 'Biscuit',
    });
    expect(msg).toContain('White flour and sugar, held together with palm oil.');
  });

  it('fewer than two ingredients resolve — spine omitted, not guessed', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: {} });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' },
      panel, ingredients: [ing('Water', null)],
      productName: 'Water',
    });
    expect(msg).not.toContain('*What this is*');
  });

  it('an untagged ingredient falls back to its own lowercased label text', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: {} });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' },
      panel, ingredients: [ing('Rolled Oats', null), ing('Almonds', 'tree_nut')],
      productName: 'Granola',
    });
    expect(msg).toContain('Rolled oats and almonds.');
  });
});

describe('renderExplainMorePanel — the five sections, always present', () => {
  it('all five sections render even when nothing fires', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: {} });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' },
      panel, ingredients: [], productName: 'Plain Water',
    });
    for (const title of ['BLOOD SUGAR', 'SUGAR', 'FAT', 'PROCESSING', 'SALT']) {
      expect(msg).toContain(title);
    }
    // PROCESSING never shows "Nothing to flag" — the additive/ingredient
    // count fact always fires, even at 0/0 (§Priority 3: "no threshold,
    // print the number"), so it's the one section always "occupied".
    expect((msg.match(/Nothing to flag/g) || []).length).toBe(4);
    expect(msg).toContain('0 additives out of 0 ingredients');
  });

  it('a real fact appears under its own section header', () => {
    const panel = computePanelFacts({
      ingredients: [ing('Vanaspati', 'vanaspati')],
      nutriments: {},
    });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Vanaspati', tag: 'vanaspati' } },
      panel, ingredients: [ing('Vanaspati', 'vanaspati')], productName: 'Namkeen',
    });
    expect(msg).toMatch(/🫀 FAT[\s\S]*trans fat/);
  });

  it('caps a section at 3 bullets but always keeps a GREEN when one exists', () => {
    const ingredients = [
      ing('TBHQ', 'tbhq'), ing('Red 40', 'dye_red_40'), ing('Sodium Benzoate', 'sodium_benzoate'),
      ing('MSG', 'msg'), ing('Yeast', 'live_cultures'),
    ];
    const panel = computePanelFacts({ ingredients, nutriments: {} });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' },
      panel, ingredients, productName: 'Snack',
    });
    const processingBlock = msg.split('🏭 PROCESSING')[1].split(/🧂|$/)[0];
    const bulletCount = (processingBlock.match(/^[🔴🟡🟢]/gm) || []).length;
    expect(bulletCount).toBeLessThanOrEqual(3);
    expect(processingBlock).toContain('🟢');
  });
});

describe('renderExplainMorePanel — the sourcing footer', () => {
  it('names only the standards actually used', () => {
    const panel1 = computePanelFacts({ ingredients: [], nutriments: {} });
    const msg1 = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' }, panel: panel1, ingredients: [], productName: 'X',
    });
    expect(msg1).not.toContain('Thresholds from');

    const panel2 = computePanelFacts({ ingredients: [], nutriments: { sugars: 60, fiber: 1 } });
    const msg2 = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' }, panel: panel2, ingredients: [], productName: 'X',
    });
    expect(msg2).toContain('Thresholds from FSSAI (India) and FSA (UK).');
  });
});
