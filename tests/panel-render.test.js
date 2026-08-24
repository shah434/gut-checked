// ============================================
// panel-render.test.js — INGREDIENT_ENGINE_SPEC.md build step 10,
// renderExplainMorePanel (src/verdict.js).
// ============================================
import { describe, it, expect } from 'vitest';
import { renderExplainMorePanel, pickBtwFact, pickSwapNutrient, swapButtonApplies, buildSpine } from '../src/verdict.js';
import { computePanelFacts, SEVERITY } from '../src/panel-facts.js';
import { evaluateVerdict, explainIngredients } from '../src/verdict-eval.js';

function ing(name, tag, extra = {}) {
  return { name, tag, ...extra };
}

// Header format changed 2026-08-21 (SPEC_EXPLAIN_MORE_ELI5.md §5): the old
// standalone ALL-CAPS header line ("*WHY THIS IS ❌*") was replaced by one
// inline `Why this is {emoji}:` prefix folded onto the same line as the
// sentence itself.
describe('renderExplainMorePanel — the Why-this-is line per verdict state', () => {
  const panel = computePanelFacts({ ingredients: [], nutriments: {} });

  it('❌ gets "Why this is ❌:"', () => {
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Honey', tag: 'honey' } },
      panel, ingredients: [], productName: 'Cereal Bar',
    });
    expect(msg).toContain('Why this is ❌:');
  });

  it('❓ gets "Why this is ⚠️:" — the uncertain state\'s own emoji is a warning sign, not a question mark', () => {
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'uncertain', uncertain: { name: 'Glycerin', tag: 'glycerin' } },
      panel, ingredients: [], productName: 'Cereal Bar',
    });
    // Pulled from CALL (the verdict message's own "⚠️ Your call" header),
    // not a separate SYMBOL map — the two disagreed for 'uncertain' (SYMBOL
    // is ❓, CALL is ⚠️), which showed a different emoji here than the
    // verdict message above it for the same scan (live bug, 2026-08-21).
    expect(msg).toContain('Why this is ⚠️:');
  });

  // Live bug, 2026-08-20: uncertainReason (the Why-this-is-⚠️ line) is a
  // sibling of whySection's violations loop, and had the same un-trimmed
  // name bug independently — "Has WHITE COATING (SUGAR, PALM KERNEL OIL,
  // NATURAL FLAVOR, SUNFLOWER LECITHIN (AN EMULSIFIER), SALT)" instead of
  // "Has white coating." Fixing whySection earlier didn't touch this path.
  it('Why this is ⚠️ (uncertain) trims a compound name the same way ❌ does', () => {
    const msg = renderExplainMorePanel({
      evald: {
        mode: 'verdict', verdict: 'uncertain',
        uncertain: { name: 'WHITE COATING (SUGAR, PALM KERNEL OIL, NATURAL FLAVOR, SALT)', tag: 'glycerin' },
      },
      panel, ingredients: [], productName: 'Mezcla',
    });
    // Folded into the colon-led line now — lowerFirst only re-cases the
    // very first character of the whole sentence, so "Has" (mid-string,
    // after "Why this is ⚠️: ") stays capitalized correctly.
    expect(msg).toContain('has White Coating —');
    expect(msg).not.toContain('SUGAR, PALM KERNEL OIL');
  });

  it('✅ gets "Why this is ✅:"', () => {
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe', profileParts: [{ label: 'Vegan', kind: 'identity' }] },
      panel, ingredients: [], productName: 'Cereal Bar',
    });
    expect(msg).toContain('Why this is ✅:');
    expect(msg).toContain('nothing here breaks vegan');
  });

  it('no profile gets "What I can tell you:" plus the ask', () => {
    const msg = renderExplainMorePanel({
      evald: { mode: 'disclosure', vegCall: { verdict: 'safe' } },
      panel, ingredients: [], productName: 'Cereal Bar',
    });
    expect(msg).toContain('What I can tell you:');
    expect(msg).toContain("I don't know your rules yet");
  });

  // Live bug, 2026-08-20: the WHY row named a compound ingredient with its
  // raw, comma-bearing parenthetical still attached ("Has Goodles macaroni
  // (wheat flour, chickpea protein, wheat protein).") instead of the
  // trimmed name the main verdict message's own Why row already uses for
  // the identical case (violationPhrase → shortNotableName). This builder
  // had its own separate, un-trimmed name/gloss logic that skipped
  // shortNotableName entirely.
  it('WHY row trims a compound violation name the same way the verdict message does', () => {
    const msg = renderExplainMorePanel({
      evald: {
        mode: 'verdict', verdict: 'not_safe',
        violations: [{ name: 'Goodles macaroni (wheat flour, chickpea protein, wheat protein)', tag: 'wheat' }],
      },
      panel, ingredients: [], productName: 'Goodles Cheddy Mac',
    });
    expect(msg).toContain('has Goodles macaroni.');
    expect(msg).not.toContain('wheat flour, chickpea protein');
  });
});

// SPEC_WEAK_SOURCE_2026-08-23.md §2.5/§3.2 — the OLD "clean read off a weak
// source" shape this describe block used to exercise (mode: 'disclosure',
// vegCall: { weakSource: true, verdict: undefined }) can no longer occur:
// evaluateVerdict returns the `weak_source_unresolved` sentinel for a clean
// weak-sourced read, handled by rebuild-food.js before any snapshot is
// written or renderExplainMorePanel is ever called. What CAN reach here with
// `weakSource: true` is a real HIT (not_safe/uncertain with a deciding
// ingredient) — see below.
describe('renderExplainMorePanel — weak-source HIT, both modes', () => {
  it('disclosure mode: explains the violator, then the disclosure, nothing else', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 60, fiber: 1 } });
    const msg = renderExplainMorePanel({
      evald: {
        mode: 'disclosure',
        vegCall: { verdict: 'not_safe', weakSource: true, deciding: { name: 'gelatin', tag: 'gelatin', detail: 'animal-derived' } },
      },
      panel, ingredients: [ing('Gelatin', 'gelatin')],
      productName: 'Haribo Goldbears',
    });
    expect(msg).toContain('not vegetarian. Has gelatin');
    expect(msg).toContain("I read this off the web, not the label");
    expect(msg).not.toContain('*WHAT THIS IS*');
    expect(msg).not.toContain('Based on guidelines');
  });

  it('verdict mode: explains the violation, then the disclosure, no panel sections', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 60, fiber: 1 } });
    const msg = renderExplainMorePanel({
      evald: {
        mode: 'verdict', verdict: 'not_safe', weakSource: true,
        violations: [{ name: 'gelatin', tag: 'gelatin', detail: 'animal-derived', violates: 'Vegetarian' }],
        profileLabel: 'Vegetarian', profileParts: [{ kind: 'identity', label: 'Vegetarian' }],
      },
      panel, ingredients: [ing('Gelatin', 'gelatin')],
      productName: 'Haribo Goldbears',
    });
    expect(msg).toContain('has gelatin');
    expect(msg).toContain("I read this off the web, not the label");
    expect(msg).not.toContain('Based on guidelines');
  });
});

// buildSpine itself, called directly (2026-08-21) — renderExplainMorePanel
// no longer renders the spine at all (ELI5 redesign; the function stays in
// the code, uncalled, for a one-line revert — see its own call site
// comment). These tests protect buildSpine's own correctness independent
// of whether/where it's wired into a message.
describe('buildSpine', () => {
  it('three distinct ingredients, no fat third: comma-and template', () => {
    // 'traditional_sugar' carries no plainName yet (only 'wheat' does, per
    // step 5's scoping) — falls back to the ingredient's own label text,
    // lowercased, per §"The spine"'s own fallback rule.
    const spine = buildSpine([ing('Maida', 'wheat'), ing('Jaggery', 'traditional_sugar'), ing('Salt', null)]);
    expect(spine).toBe('White flour, jaggery and salt.');
  });

  it('third ingredient is a fat: "held together with" template', () => {
    const spine = buildSpine([ing('Maida', 'wheat'), ing('Sugar', null), ing('Palm Oil', 'palm_oil')]);
    expect(spine).toBe('White flour and sugar, held together with palm oil.');
  });

  it('fewer than two ingredients resolve — spine omitted, not guessed', () => {
    expect(buildSpine([ing('Water', null)])).toBeNull();
  });

  it('an untagged ingredient falls back to its own lowercased label text', () => {
    const spine = buildSpine([ing('Rolled Oats', null), ing('Almonds', 'tree_nut')]);
    expect(spine).toBe('Rolled oats and almonds.');
  });
});

// Confirms the ELI5 redesign's actual decision: the spine's CONTENT is
// still correct (tested above), but renderExplainMorePanel never prints it.
describe('renderExplainMorePanel — the spine is not rendered', () => {
  it('a real ingredient list produces no *WHAT THIS IS* block anywhere in the message', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: {} });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' },
      panel,
      ingredients: [ing('Maida', 'wheat'), ing('Jaggery', 'traditional_sugar'), ing('Salt', null)],
      productName: 'Biscuit',
    });
    expect(msg).not.toContain('*WHAT THIS IS*');
    expect(msg).not.toContain('White flour, jaggery and salt.');
  });
});

// FOUR sections since 2026-08-17 — 🍬 SUGAR merged into 🌾 BLOOD SUGAR
// (panel-facts.js's SECTION comment has the why), so 'SUGAR' now only ever
// appears as part of 'BLOOD SUGAR'.
describe('renderExplainMorePanel — the four sections, always present', () => {
  it('all four sections render even when nothing fires', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: {} });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' },
      panel, ingredients: [], productName: 'Plain Water',
    });
    for (const title of ['BLOOD SUGAR', 'FAT', 'PROCESSING', 'SALT']) {
      expect(msg).toContain(title);
    }
    // There is no standalone SUGAR section any more.
    expect(msg).not.toContain('🍬');
    // PROCESSING never shows "Nothing to flag" — the additive/ingredient
    // count fact always fires, even at 0/0 (§Priority 3: "no threshold,
    // print the number"), so it's the one section always "occupied".
    expect((msg.match(/Nothing to flag/g) || []).length).toBe(3);
    // At 0 ingredients the count stays a bare bullet rather than becoming
    // the "No additives." summary — see processingSummary's total===0 guard:
    // reading nothing is not a finding that there is nothing.
    expect(msg).toContain('0 of the 0 ingredients are factory-made.');
  });

  it('coverageInsufficient replaces "Nothing to flag" with an honest "couldn\'t check" line, on empty sections only', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: {} });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' },
      panel, ingredients: [], productName: 'Plain Water',
      coverageInsufficient: true,
    });
    expect(msg).not.toContain('Nothing to flag');
    expect((msg.match(/Couldn't read enough of the label to check/g) || []).length).toBe(3);
    // PROCESSING isn't an empty section (the count fact always fires) —
    // unaffected either way, still shows the real count.
    expect(msg).toContain('0 of the 0 ingredients are factory-made.');
  });

  it('coverageInsufficient defaults to false — unchanged behaviour when the caller omits it', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: {} });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' },
      panel, ingredients: [], productName: 'Plain Water',
    });
    expect(msg).not.toContain("Couldn't read enough");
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
    expect(msg).toMatch(/🫀 \*FAT\*[\s\S]*trans fat/);
  });

  // Moved off PROCESSING (2026-08-17) — PROCESSING-FERMENTED was this
  // section's only possible GREEN fact and was removed (it never belonged
  // there; see panel-facts.js's own comment), so PROCESSING can no longer
  // exercise the "always keeps a GREEN" rule at all. FAT still can
  // (FAT-SEED-OIL is GREEN when not positioned), so the invariant — a
  // general rule in pickSectionFacts, not specific to any one section —
  // is tested there instead.
  it('caps a section at 3 bullets but always keeps a GREEN when one exists', () => {
    const ingredients = [
      ing('Vanaspati', 'vanaspati'), ing('Palm Oil', 'palm_oil'), ing('Canola Oil', 'seed_oil_canola'),
    ];
    const panel = computePanelFacts({ ingredients, nutriments: { satfat: 20 } });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' },
      panel, ingredients, productName: 'Snack',
    });
    const fatBlock = msg.split('🫀 *FAT*')[1].split(/🏭|$/)[0];
    const bulletCount = (fatBlock.match(/^[🔴🟡🟢]/gm) || []).length;
    expect(bulletCount).toBeLessThanOrEqual(3);
    expect(fatBlock).toContain('🟢');
  });
});

// Always-on now (2026-08-21, Parth's call) — used to skip the whole
// divider+footer when panel.sources was empty (no per-100g fact fired).
// Live report: an all-ingredient-basis panel (corn starch, coconut oil — no
// nutrition-panel numbers) rendered with NO footer and NO divider at all,
// which read as broken. panel.sources ITSELF is unchanged (still means "did
// a per-100g fact fire" — see panel-facts.test.js) — only sourcingLine's
// display policy changed.
describe('renderExplainMorePanel — the sourcing footer', () => {
  it('shows the footer even when the panel is entirely ingredient-basis, no per-100g numbers at all', () => {
    const panel1 = computePanelFacts({ ingredients: [], nutriments: {} });
    const msg1 = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' }, panel: panel1, ingredients: [], productName: 'X',
    });
    expect(msg1).toContain('Based on guidelines from FSSAI (India) and FSA (UK)');
    expect(msg1).toContain('-----------------');

    const panel2 = computePanelFacts({ ingredients: [], nutriments: { sugars: 60, fiber: 1 } });
    const msg2 = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' }, panel: panel2, ingredients: [], productName: 'X',
    });
    expect(msg2).toContain('Based on guidelines from FSSAI (India) and FSA (UK)');
  });
});

// The exact pipeline commands.js's "why"/"details" handler now runs (build
// step 10 wiring, 2026-08-16): evaluateVerdict + explainIngredients (from
// the KV snapshot's taggedIngredients/profile) feeding computePanelFacts +
// renderExplainMorePanel, together — not each piece tested only in
// isolation, since a shape mismatch between panel-facts.js's expected
// ingredient shape and verdict-eval.js's own taggedIngredients shape is
// exactly the kind of bug unit tests of either module alone would miss.
describe('renderExplainMorePanel — end to end, the shape commands.js actually wires together', () => {
  it('a ❌ snapshot with real nutrition data renders every section correctly', () => {
    const taggedIngredients = [
      { name: 'Refined Wheat Flour (Maida)', tag: 'wheat', confidence: 1, source: 'dictionary', conflict: false },
      { name: 'Sugar', tag: null, confidence: null, source: null, conflict: false },
      { name: 'Honey', tag: 'honey', confidence: 1, source: 'dictionary', conflict: false },
    ];
    const profile = {
      hasProfile: true, profileLabel: 'Vegan',
      restrictions: [{ category: 'vegan', label: 'Vegan', violatingTags: ['honey'] }],
      overrides: {},
    };
    const nutriments = { sugars: 55, fiber: 1, sodium: 0.1, satfat: 1 };

    const evald = { ...evaluateVerdict(taggedIngredients, profile), claims: [], btw: null };
    const explained = explainIngredients(taggedIngredients, profile);
    const panel = computePanelFacts({ ingredients: taggedIngredients, nutriments, isLiquid: false });
    const msg = renderExplainMorePanel({
      evald, panel, ingredients: taggedIngredients, explained, productName: 'Honey Snack',
      profileLabel: profile.profileLabel, profileParts: evald.profileParts,
    });

    expect(msg).toContain('Why this is ❌:');
    expect(msg).toContain('has Honey.');
    // Sugar facts now land in the merged 🌾 BLOOD SUGAR section (2026-08-17),
    // under its italic summary line.
    expect(msg).toMatch(/🌾 \*BLOOD SUGAR\*[\s\S]*(sugar|fibre)/);
    expect(msg).toContain('_Quick energy, and nothing in it to slow it down._');
    // The spine is no longer rendered (2026-08-21 ELI5 redesign) — the
    // takeaway line is now the whole-message end-to-end check for this.
    expect(msg).toContain('What is it: A snack,');
    expect(msg).not.toContain('*WHAT THIS IS*');
  });

  it('a snapshot with no nutriments (old-format or the known-ingredient fast path) degrades cleanly, never throws', () => {
    const taggedIngredients = [{ name: 'Honey', tag: 'honey', confidence: 1, source: 'dictionary', conflict: false }];
    const profile = {
      hasProfile: true, profileLabel: 'Vegan',
      restrictions: [{ category: 'vegan', label: 'Vegan', violatingTags: ['honey'] }],
      overrides: {},
    };
    const evald = { ...evaluateVerdict(taggedIngredients, profile) };
    const explained = explainIngredients(taggedIngredients, profile);

    expect(() => {
      const panel = computePanelFacts({ ingredients: taggedIngredients, nutriments: undefined, isLiquid: undefined });
      renderExplainMorePanel({
        evald, panel, ingredients: taggedIngredients, explained, productName: 'Old Snapshot',
        profileLabel: profile.profileLabel, profileParts: evald.profileParts,
      });
    }).not.toThrow();
  });
});

// plainName coverage — build step, 2026-08-16. Scoped to FOOTNOTE-tier
// additives/dyes/preservatives/sweeteners (the highest-value slice: most
// likely to be genuinely bulk, first-3 ingredients on a real label) plus
// soy's own e322 case. Deliberately NOT full 124-tag coverage — see
// INGREDIENT_ENGINE_SPEC.md for the scoping rationale and what's still
// deferred (allergy/religious-tier E-numbers rarely land in the first 3;
// tags whose aliases are genuinely distinct ingredients, not synonyms).
describe('the spine — plainName coverage (build step, 2026-08-16)', () => {
  const ing = (name, tag) => ({ name, tag, confidence: 1, source: 'dictionary', conflict: false });

  // Calls buildSpine directly (2026-08-21) — renderExplainMorePanel no
  // longer renders the spine at all (ELI5 redesign), so round-tripping
  // through the full message would test nothing. buildSpine itself is
  // unchanged; only where it's called from changed.
  function spine(ingredients) {
    return buildSpine(ingredients);
  }

  it('an E-number resolves to its real name, not the raw code', () => {
    expect(spine([ing('E150', 'caramel_color'), ing('Salt', null)])).toBe('Caramel color and salt.');
    expect(spine([ing('E322', 'soy'), ing('Salt', null)])).toBe('Soy lecithin and salt.');
    // MSG keeps its correct acronym capitalization — plainName isn't
    // force-lowercased by the spine template, only the FIRST character
    // gets cap()'d when it leads the sentence.
    expect(spine([ing('INS 621', 'msg'), ing('Salt', null)])).toBe('MSG and salt.');
  });

  it('palmolein and palm kernel oil both resolve to "palm oil" — the doc\'s own worked example', () => {
    expect(spine([ing('Sugar', null), ing('Palmolein', 'palm_oil')])).toBe('Sugar and palm oil.');
    expect(spine([ing('Sugar', null), ing('Palm Kernel Oil', 'palm_oil')])).toBe('Sugar and palm oil.');
  });

  it('vanaspati and dalda (a brand name) both resolve to the same plain term', () => {
    expect(spine([ing('Sugar', null), ing('Dalda', 'vanaspati')])).toBe('Sugar and vanaspati.');
    expect(spine([ing('Sugar', null), ing('Vanaspati', 'vanaspati')])).toBe('Sugar and vanaspati.');
  });

  it('asafoetida (the scientific name) resolves to hing — what this audience actually recognizes', () => {
    expect(spine([ing('Sugar', null), ing('Asafoetida', 'hing_compounded')])).toBe('Sugar and hing.');
    expect(spine([ing('Sugar', null), ing('Hing', 'hing_compounded')])).toBe('Sugar and hing.');
  });

  it('does NOT conflate genuinely distinct compounds sharing one tag', () => {
    // magnesium/calcium stearate are real, different salts from stearic
    // acid — left unmapped on purpose, must print as themselves.
    expect(spine([ing('Sugar', null), ing('Magnesium Stearate', 'stearic_acid')])).toBe('Sugar and magnesium stearate.');
    // sodium nitrite vs sodium nitrate — E250 and E251 are different.
    expect(spine([ing('E250', 'sodium_nitrite'), ing('Salt', null)])).toBe('Sodium nitrite and salt.');
    expect(spine([ing('E251', 'sodium_nitrite'), ing('Salt', null)])).toBe('Sodium nitrate and salt.');
  });

  it('BHA/BHT: the long chemical name maps back to the SHORT recognized form, not the other way', () => {
    expect(spine([ing('Sugar', null), ing('Butylated Hydroxyanisole', 'bha_bht')])).toBe('Sugar and BHA.');
  });

  it('an already-plain alias on a mixed tag is left untouched — only the jargon alias is overridden', () => {
    // soy's own 'Tofu'/'Edamame' must stay exactly as printed, not get
    // pulled toward 'soy lecithin' just because they share a tag.
    expect(spine([ing('Sugar', null), ing('Tofu', 'soy')])).toBe('Sugar and tofu.');
    expect(spine([ing('Sugar', null), ing('Edamame', 'soy')])).toBe('Sugar and edamame.');
  });

  it('a genuinely un-mapped jargon tag still falls back to the raw label text, honestly — not a crash', () => {
    // interesterified_fat has no plainName by design (no simpler common
    // term exists) — confirms the deferred case degrades exactly as
    // documented, not silently.
    expect(spine([ing('Sugar', null), ing('Interesterified Fat', 'interesterified_fat')])).toBe('Sugar and interesterified fat.');
  });

  it('an alias containing a literal period matches only that literal text — regex-escaping fix, 2026-08-16', () => {
    // Before the fix, the unescaped "." in "red no. 40" acted as "any
    // character" in the matching regex — harmless in practice (no real
    // label reads "red noX40"), but not what the code looked like it did.
    // The real, meaningful check: it must NOT match a stray same-length
    // string that only an unescaped "." would let through.
    expect(spine([ing('Sugar', null), ing('FD&C Red No. 40', 'dye_red_40')])).toBe('Sugar and Red 40.');
    // Same length, period swapped for a different single character, space
    // kept — only an UNESCAPED "." (matching "any character") would let
    // this through as a match too.
    expect(spine([ing('Sugar', null), ing('FD&C Red NoX 40', 'dye_red_40')])).not.toBe('Sugar and Red 40.');
  });

  // Second plainName sweep (build step, 2026-08-16 follow-up) — 11 more
  // tags, all E-number/jargon aliases on tags that had NO plainName at all
  // before this pass.
  it('gelatin: the E-number and the chemistry term resolve to "gelatin" — the animal-source variants stay as printed', () => {
    expect(spine([ing('Sugar', null), ing('E428', 'gelatin')])).toBe('Sugar and gelatin.');
    expect(spine([ing('Sugar', null), ing('Hydrolyzed Collagen', 'gelatin')])).toBe('Sugar and gelatin.');
    expect(spine([ing('Sugar', null), ing('Fish Gelatin', 'gelatin')])).toBe('Sugar and fish gelatin.');
  });

  it('carmine/shellac: only the bare code and the glaze euphemisms resolve, cochineal stays as printed', () => {
    expect(spine([ing('Sugar', null), ing('E120', 'carmine')])).toBe('Sugar and carmine.');
    expect(spine([ing('Sugar', null), ing('Cochineal', 'carmine')])).toBe('Sugar and cochineal.');
    expect(spine([ing('Sugar', null), ing("Confectioner's Glaze", 'shellac')])).toBe('Sugar and shellac.');
  });

  it('l-cysteine, lysozyme, beeswax: bare E-numbers resolve to their real names', () => {
    expect(spine([ing('Sugar', null), ing('E920', 'l_cysteine')])).toBe('Sugar and L-cysteine.');
    expect(spine([ing('Sugar', null), ing('E1105', 'lysozyme')])).toBe('Sugar and lysozyme.');
    expect(spine([ing('Sugar', null), ing('E901', 'beeswax')])).toBe('Sugar and beeswax.');
  });

  it('cholecalciferol resolves to "vitamin D3" via aliasPlainNames; an unmapped printed name falls back to the label text, lowercased, same as any other ingredient', () => {
    expect(spine([ing('Sugar', null), ing('Cholecalciferol', 'vitamin_d3_lanolin')])).toBe('Sugar and vitamin D3.');
    expect(spine([ing('Sugar', null), ing('Vitamin D3', 'vitamin_d3_lanolin')])).toBe('Sugar and vitamin d3.');
  });

  it('mel (Latin) resolves to "honey"', () => {
    expect(spine([ing('Sugar', null), ing('Mel', 'honey')])).toBe('Sugar and honey.');
  });

  it('lactalbumin/lactoglobulin resolve to "milk protein" — cheese/yogurt/etc. on the same tag stay distinct', () => {
    expect(spine([ing('Sugar', null), ing('Lactalbumin', 'milk_solids')])).toBe('Sugar and milk protein.');
    expect(spine([ing('Sugar', null), ing('Lactoglobulin', 'milk_solids')])).toBe('Sugar and milk protein.');
    expect(spine([ing('Sugar', null), ing('Cheddar', 'milk_solids')])).toBe('Sugar and cheddar.');
  });

  it('arachis oil resolves to "peanut oil" — groundnut/moongphali (already-plain synonyms) stay as printed', () => {
    expect(spine([ing('Sugar', null), ing('Arachis Oil', 'peanut')])).toBe('Sugar and peanut oil.');
    expect(spine([ing('Sugar', null), ing('Groundnut', 'peanut')])).toBe('Sugar and groundnut.');
  });

  it('gingelly oil resolves to "sesame oil" — til/tahini stay as printed', () => {
    expect(spine([ing('Sugar', null), ing('Gingelly Oil', 'sesame')])).toBe('Sugar and sesame oil.');
    expect(spine([ing('Sugar', null), ing('Tahini', 'sesame')])).toBe('Sugar and tahini.');
  });

  it('tree_nut and shellfish stay fully unmapped — genuinely distinct species, not synonyms', () => {
    expect(spine([ing('Sugar', null), ing('Cashew', 'tree_nut')])).toBe('Sugar and cashew.');
    expect(spine([ing('Sugar', null), ing('Shrimp', 'shellfish')])).toBe('Sugar and shrimp.');
  });

  // Fourth plainName sweep (2026-08-18) — 5 more tags, all jargon aliases
  // hiding behind technical protein names, a marketing euphemism, or a
  // recipe abbreviation. Same discipline as every prior pass: only map the
  // opaque alias, never merge genuinely distinct things.
  it('albumin/albumen/ovalbumin resolve to "egg white" — meringue stays as printed', () => {
    expect(spine([ing('Sugar', null), ing('Albumin', 'egg')])).toBe('Sugar and egg white.');
    expect(spine([ing('Sugar', null), ing('Albumen', 'egg')])).toBe('Sugar and egg white.');
    expect(spine([ing('Sugar', null), ing('Ovalbumin', 'egg')])).toBe('Sugar and egg white.');
    expect(spine([ing('Sugar', null), ing('Meringue', 'egg')])).toBe('Sugar and meringue.');
  });

  it('globulin/livetin/vitellin resolve to "egg protein" — technical names for egg binders', () => {
    expect(spine([ing('Sugar', null), ing('Globulin', 'egg_binders')])).toBe('Sugar and egg protein.');
    expect(spine([ing('Sugar', null), ing('Livetin', 'egg_binders')])).toBe('Sugar and egg protein.');
    expect(spine([ing('Sugar', null), ing('Vitellin', 'egg_binders')])).toBe('Sugar and egg protein.');
  });

  it('caseinate resolves to "casein" — whey/casein already plain, stay as printed', () => {
    expect(spine([ing('Sugar', null), ing('Caseinate', 'whey_casein')])).toBe('Sugar and casein.');
    expect(spine([ing('Sugar', null), ing('Whey', 'whey_casein')])).toBe('Sugar and whey.');
  });

  it('"natural charcoal-filtered sugar" (the bone-char euphemism) resolves to "bone char sugar"', () => {
    expect(spine([ing('Sugar', null), ing('Natural Charcoal-Filtered Sugar', 'bone_char_sugar')])).toBe('Sugar and bone char sugar.');
  });

  it('evoo (the recipe abbreviation) resolves to "extra virgin olive oil"', () => {
    expect(spine([ing('Sugar', null), ing('EVOO', 'olive_oil')])).toBe('Sugar and extra virgin olive oil.');
    expect(spine([ing('Sugar', null), ing('Extra Virgin Olive Oil', 'olive_oil')])).toBe('Sugar and extra virgin olive oil.');
  });
});

// ============================================
// pickBtwFact / pickSwapNutrient / swapButtonApplies —
// INGREDIENT_ENGINE_SPEC.md build step 11. Direct unit tests for the three
// functions that replaced btwNutritionLine + visibleNutrient — this is
// exactly where the real bugs were caught during review (severity/symbol
// mismatch, the swap-button inversion), so each of those gets its own
// explicit, isolated test here rather than only indirect coverage through
// renderVerdict/renderExplainMorePanel.
// ============================================
describe('pickBtwFact — severity must match the verdict symbol', () => {
  it('❌ only picks RED/MAYBE facts, never a GREEN one', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { satfat: 2 } }); // FAT-SATFAT-OK, GREEN
    const evald = { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Egg', tag: 'egg' } };
    expect(pickBtwFact(panel, evald)).toBeNull();
  });

  it('✅ only picks GREEN facts, never a RED/MAYBE one', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 60, fiber: 1 } }); // SUGAR-NO-FIBRE, RED
    const evald = { mode: 'verdict', verdict: 'safe' };
    expect(pickBtwFact(panel, evald)).toBeNull();
  });

  it('✅ WITH a real green fact picks it', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { satfat: 2 } }); // FAT-SATFAT-OK, GREEN
    const evald = { mode: 'verdict', verdict: 'safe' };
    const picked = pickBtwFact(panel, evald);
    expect(picked).not.toBeNull();
    expect(picked.positive).toBe(true);
    expect(picked.text).toContain('no trans fat');
  });

  it('❓ (uncertain) picks RED/MAYBE facts too, per the spec table', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 60, fiber: 1 } });
    const evald = { mode: 'verdict', verdict: 'uncertain', uncertain: { name: 'Glycerin', tag: 'glycerin' } };
    const picked = pickBtwFact(panel, evald);
    expect(picked).not.toBeNull();
    expect(picked.positive).toBe(false);
  });

  it('disclosure mode reads vegCall.verdict, not v.verdict', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { satfat: 2 } });
    const evald = { mode: 'disclosure', vegCall: { verdict: 'safe' } };
    expect(pickBtwFact(panel, evald)?.positive).toBe(true);
  });

  it('an unrecognised verdict state returns null rather than guessing a severity', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 60, fiber: 1 } });
    expect(pickBtwFact(panel, { mode: 'verdict', verdict: 'something_new' })).toBeNull();
  });
});

describe('pickBtwFact — the measured bar, not the ordinary HIGH threshold', () => {
  it('does not fire at the ordinary 21g sugar bar — only at the measured 50g Btw bar', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 30, fiber: 8 } }); // HIGH but not >=50, real fibre so SUGAR-WITH-FIBRE
    const evald = { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Egg', tag: 'egg' } };
    expect(pickBtwFact(panel, evald)).toBeNull();
  });

  it('fires once sugars clears 50g/100g', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 55, fiber: 8 } });
    const evald = { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Egg', tag: 'egg' } };
    expect(pickBtwFact(panel, evald)?.text).toContain('over half of this is sugar');
  });

  it('trans fat is Btw-eligible at ANY amount — the one fact with no measured bar', () => {
    const panel = computePanelFacts({ ingredients: [{ name: 'Vanaspati', tag: 'vanaspati' }], nutriments: {} });
    const evald = { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Vanaspati', tag: 'vanaspati' } };
    // The deciding ingredient IS the trans-fat one, so it's dropped as
    // already-stated — use a DIFFERENT violator to isolate the bar check.
    const evald2 = { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Egg', tag: 'egg' } };
    expect(pickBtwFact(panel, evald2)?.text).toContain('trans fat');
  });
});

describe('pickBtwFact — salt uses ONLY the FDA >=20% DV-per-serving rule (build step 13)', () => {
  it('does not fire below 460mg sodium per serving', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sodium: 3, sodiumServingMg: 459 } });
    const evald = { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Egg', tag: 'egg' } };
    expect(pickBtwFact(panel, evald)).toBeNull();
  });

  it('fires at exactly 460mg (20% DV) per serving', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sodium: 3, sodiumServingMg: 460 } });
    const evald = { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Egg', tag: 'egg' } };
    expect(pickBtwFact(panel, evald)?.text).toContain('% of a day\'s sodium');
  });

  it('never falls back to a per-100g estimate when serving data is missing, no matter how salty the 100g figure is', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sodium: 10 } }); // no sodiumServingMg
    const evald = { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Egg', tag: 'egg' } };
    expect(pickBtwFact(panel, evald)).toBeNull();
  });

  it('a high per-100g figure with a small serving can still clear the bar (small servings are not exempt)', () => {
    // 15g serving of something very salty: 460mg+ in that one serving.
    const panel = computePanelFacts({ ingredients: [], nutriments: { sodium: 3, sodiumServingMg: 500 } });
    const evald = { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Egg', tag: 'egg' } };
    expect(pickBtwFact(panel, evald)?.text).toContain('sodium');
  });
});

describe('pickBtwFact — SUGAR-NO-FIBRE now needs the measured 50g bar too (build step 13 re-measurement)', () => {
  it('does not fire at the ordinary 21g bar, even with low fibre — was the biggest single contributor before this fix', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 30, fiber: 1 } }); // high sugar, low fibre, but < 50g
    const evald = { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Egg', tag: 'egg' } };
    expect(pickBtwFact(panel, evald)).toBeNull();
  });

  it('fires once it clears the measured 50g bar too', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 55, fiber: 1 } });
    const evald = { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Egg', tag: 'egg' } };
    expect(pickBtwFact(panel, evald)?.text).toContain('mostly sugar');
  });

  it('the ordinary RED fact still fires below 50g — only the Btw teaser is gated, not the explain-more fact itself', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 30, fiber: 1 } });
    const f = panel.facts.find((x) => x.ruleId === 'SUGAR-NO-FIBRE');
    expect(f).toBeDefined();
    expect(f.severity).toBe(SEVERITY.RED);
    expect(f.btwText).toBeNull();
  });
});

describe('pickBtwFact — drops what the verdict already said', () => {
  it('never repeats the deciding ingredient', () => {
    const panel = computePanelFacts({
      ingredients: [{ name: 'Chaat Masala', tag: 'chaat_masala' }],
      nutriments: {},
    });
    const evald = { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Chaat Masala', tag: 'chaat_masala' } };
    // SALT-TRIGGER has no btwText (not Btw-eligible at all — see panel-facts.js),
    // so this exercises the "nothing left" path cleanly.
    expect(pickBtwFact(panel, evald)).toBeNull();
  });

  it('never repeats an allergen already on the Heads-up line', () => {
    const panel = computePanelFacts({
      ingredients: [{ name: 'Vanaspati', tag: 'vanaspati' }],
      nutriments: { sugars: 60, fiber: 1 },
    });
    const evald = {
      mode: 'verdict', verdict: 'not_safe',
      deciding: { name: 'Vanaspati', tag: 'vanaspati' },
      allergens: [{ name: 'Vanaspati', tag: 'vanaspati' }],
    };
    // trans fat is rank 1 but already-named twice over; the sugar combo
    // (rank 2, untouched) should win instead.
    const picked = pickBtwFact(panel, evald);
    expect(picked.text).not.toContain('trans fat');
    expect(picked.text).toContain('sugar');
  });
});

describe('pickBtwFact — one or two facts, then "And more."', () => {
  it('joins exactly two facts with "and", no more', () => {
    const panel = computePanelFacts({
      ingredients: [],
      nutriments: { sugars: 60, satfat: 40, sodium: 3.0, sodiumServingMg: 700 }, // sugar (rank2/3) + satfat (rank5) + salt (rank4) all fire
    });
    const evald = { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Egg', tag: 'egg' } };
    const picked = pickBtwFact(panel, evald);
    expect(picked.facts).toHaveLength(2);
    expect(picked.text).toMatch(/, and /);
    expect(picked.text).toContain('And more.');
  });

  it('a single eligible fact needs no join and no "And more."', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 55, fiber: 8 } });
    const evald = { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Egg', tag: 'egg' } };
    const picked = pickBtwFact(panel, evald);
    expect(picked.facts).toHaveLength(1);
    expect(picked.text).not.toContain('And more.');
    expect(picked.text).not.toMatch(/, and /);
  });
});

describe('pickSwapNutrient — structured lookup, not text-sniffing', () => {
  it('preserves the ORDINARY-bar sugar+fibre case even when nothing clears the Btw bar', () => {
    // 30g sugar clears the ordinary 21g bar with REAL fibre present
    // (SUGAR-WITH-FIBRE, MAYBE) but not the measured 50g Btw bar —
    // visibleNutrient's old sugarClaim+fiberClaim special case existed for
    // exactly this: the swap engine should still work here even with no
    // Btw line at all.
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 30, fiber: 8 } });
    expect(pickBtwFact(panel, { mode: 'verdict', verdict: 'not_safe', deciding: { name: 'Egg', tag: 'egg' } })).toBeNull();
    expect(pickSwapNutrient(panel)).toBe('sugars');
  });

  it('reads the top-ranked RED/MAYBE nutrient-bearing fact', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 60, fiber: 1, sodium: 3 } });
    expect(pickSwapNutrient(panel)).toBe('sugars'); // rank 2, beats salt at rank 4
  });

  it('trans fat is NOT mapped — swap-discovery has no candidate-scoring mode for it', () => {
    const panel = computePanelFacts({ ingredients: [{ name: 'Vanaspati', tag: 'vanaspati' }], nutriments: {} });
    expect(pickSwapNutrient(panel)).toBeNull();
  });

  it('an ingredient-named fact with no nutrient mapping returns null, never a guessed default', () => {
    const panel = computePanelFacts({ ingredients: [{ name: 'Chaat Masala', tag: 'chaat_masala' }], nutriments: {} });
    expect(pickSwapNutrient(panel)).toBeNull();
  });

  it('returns null on a genuinely clean product', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 5, satfat: 1, sodium: 0.1 } });
    expect(pickSwapNutrient(panel)).toBeNull();
  });
});

describe('swapButtonApplies — the ✅/GREEN-Btw bug caught in review', () => {
  it('a GREEN Btw line on its own is NOT a reason to show the swap button', () => {
    // Before the fix: any truthy v.btw made the button appear, so a
    // genuinely clean product ("no additives or preservatives in this
    // one") would have shown "Find a swap" — backwards.
    expect(swapButtonApplies({
      verdict: 'safe', btw: 'no additives or preservatives in this one.', btwPositive: true, swap: {},
    })).toBe(false);
  });

  it('a RED/MAYBE Btw line still shows the button on a ✅ (a real reason to swap)', () => {
    expect(swapButtonApplies({
      verdict: 'safe', btw: 'over half of this is sugar.', btwPositive: false, swap: {},
    })).toBe(true);
  });

  it('a footnote-sourced aside (palm oil, Red 40) still counts even when btwPositive is true', () => {
    // btwPositive only guards the NUTRITION line; a footnote is never a
    // positive claim in the first place, so it must not be swept up by
    // the same guard.
    expect(swapButtonApplies({
      verdict: 'safe', btw: null, btwPositive: false,
      footnotes: [{ tag: 'palm_oil', name: 'Palm Oil' }], swap: {},
    })).toBe(true);
  });

  it('❌/❓ always show the button when a swap exists, regardless of the aside', () => {
    expect(swapButtonApplies({ verdict: 'not_safe', btw: null, swap: {} })).toBe(true);
    expect(swapButtonApplies({ verdict: 'uncertain', btw: null, swap: {} })).toBe(true);
  });

  it('no swap candidate at all means no button, no matter what the aside says', () => {
    expect(swapButtonApplies({ verdict: 'safe', btw: 'over half of this is sugar.', swap: null })).toBe(false);
  });

  // Step 11's deliberately-unresolved edge case, resolved 2026-08-19: a ✅
  // whose Btw slot was won by a GREEN fact can still hide a real RED/MAYBE
  // nutrient concern elsewhere in the panel. pickSwapNutrient finds it and
  // the swap suggestion is built for it — the button must now appear.
  it('a hidden RED/MAYBE nutrient concern (swapNutrient set) shows the button even when the Btw line is GREEN', () => {
    expect(swapButtonApplies({
      verdict: 'safe', btw: 'no additives or preservatives in this one.', btwPositive: true,
      swapNutrient: 'sodium', swap: {},
    })).toBe(true);
    // Still no button without a real swap candidate.
    expect(swapButtonApplies({
      verdict: 'safe', btwPositive: true, swapNutrient: 'sodium', swap: null,
    })).toBe(false);
  });
});

// ============================================
// The section summary line (2026-08-17).
//
// One italic sentence under the header: the section's ANSWER, above the
// bullets that support it. Only sections that RESOLVE something get one —
// see verdict.js's own block comment above bloodSugarSummary for why SALT
// doesn't and why FAT's was argued against before being decided in favour.
// ============================================
describe('the section summary line — BLOOD SUGAR', () => {
  const summaryOf = (nutriments, ingredients = []) => {
    const panel = computePanelFacts({ ingredients, nutriments });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' }, panel, ingredients, productName: 'X',
    });
    return msg.split('\n').find((l) => l.startsWith('_') && l.endsWith('_')) || null;
  };

  it('fast with no brake: high sugar, low fibre', () => {
    expect(summaryOf({ sugars: 55, fiber: 0.8 }))
      .toBe('_Quick energy, and nothing in it to slow it down._');
  });

  it('fast WITH a brake: high sugar but real fibre alongside it', () => {
    // SUGAR-WITH-FIBRE is MAYBE, so this needs a RED from elsewhere in the
    // section to be the "fast, but braked" case rather than "leans fast".
    const ingredients = [ing('Refined Wheat Flour (Maida)', 'wheat', { position: 0, bucket: 'PRIMARY' })];
    expect(summaryOf({ sugars: 30, fiber: 8 }, ingredients))
      .toBe('_Quick energy, but a bit of fibre to slow it._');
  });

  it('leans fast: a 🟡 and no 🔴', () => {
    expect(summaryOf({ fiber: 0.5 })).toBe('_Mostly quick energy — not much to slow it._');
  });

  it('slow and steady: whole grain, nothing speeding it up', () => {
    expect(summaryOf({ fiber: 9 }, [ing('Whole Wheat Atta', 'whole_grains_misc')]))
      .toBe('_Slow, steady energy._');
  });

  it('no summary at all when the section found nothing', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: {} });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' }, panel, ingredients: [], productName: 'X',
    });
    expect(msg).toMatch(/🌾 \*BLOOD SUGAR\*\n🟢 Nothing to flag/);
  });
});

describe('the section summary line — FAT', () => {
  const fatBlock = (ingredients, nutriments = {}) => {
    const panel = computePanelFacts({ ingredients, nutriments });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' }, panel, ingredients, productName: 'X',
    });
    return msg.split('🫀 *FAT*')[1].split('\n\n')[0];
  };

  // Trans fat outranks even a mix — the one kind with an unambiguous
  // public-health position, and the judgement is ATTRIBUTED, not asserted.
  it('trans fat wins outright, and attributes the judgement', () => {
    expect(fatBlock([ing('Vanaspati', 'vanaspati'), ing('Olive Oil', 'olive_oil')]))
      .toContain('_Has trans fat — the one kind every health body says to skip._');
  });

  it('a mix names both sides', () => {
    expect(fatBlock([ing('Palm Oil', 'palm_oil'), ing('Olive Oil', 'olive_oil')]))
      .toContain('_A mix — some good fats, some not._');
  });

  it('saturated fat alone states the amount, no verdict on it', () => {
    expect(fatBlock([ing('Palm Oil', 'palm_oil')])).toContain('_Lots of the hard kind of fat._');
  });

  it('the good case', () => {
    expect(fatBlock([ing('Olive Oil', 'olive_oil')]))
      .toContain('_These are the better kinds of fat._');
  });
});

describe('the section summary line — PROCESSING owns the count', () => {
  const proc = (ingredients) => {
    const panel = computePanelFacts({ ingredients, nutriments: {} });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' }, panel, ingredients, productName: 'X',
    });
    return msg.split('🏭 *PROCESSING*')[1].split('\n\n')[0];
  };

  it('promotes the count to the summary and does NOT repeat it as a bullet', () => {
    const block = proc([
      ing('MSG', 'msg'), ing('Sodium Benzoate', 'sodium_benzoate'),
      ing('Caramel Colour', 'caramel_color'), ing('Wheat', null),
    ]);
    expect(block).toContain('_Heavily processed — 3 of the 4 ingredients are factory-made._');
    // The number appears once, in the summary — never also as a 🟡 bullet.
    expect(block).not.toMatch(/🟡 3 of the 4 ingredients are factory-made/);
  });

  // Live bug, Health-Ade Kombucha, 2026-08-17: a genuinely clean product
  // (the count fact is the section's ONLY fact) had the count stripped as
  // "redundant" unconditionally, leaving the section with an italic "No
  // additives." and no 🟢 pip anywhere — unlike every other clean section's
  // "🟢 Nothing to flag". The count fact IS this section's all-clear bullet;
  // it's only redundant once a named additive bullet is also on screen.
  it('says nothing added when there is genuinely nothing added, AND keeps the 🟢 pip', () => {
    const block = proc([ing('Wheat', null), ing('Water', null)]);
    expect(block).toContain('_Nothing factory-made._');
    expect(block).toContain('🟢 0 of the 2 ingredients are factory-made.');
  });

  it('a light touch reads as light, with the count kept', () => {
    expect(proc([ing('MSG', 'msg'), ing('Wheat', null), ing('Water', null)]))
      .toContain('_Lightly processed — 1 of the 3 are factory-made._');
  });
});

describe('SALT deliberately has no summary line', () => {
  // Two rules exist, both RED, both saying "salty" — a summary would repeat
  // the one bullet below it. panel-facts.js's rule is "silence, never
  // padding".
  it('renders the bullet only', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sodium: 1.9 } });
    const msg = renderExplainMorePanel({
      evald: { mode: 'verdict', verdict: 'safe' }, panel, ingredients: [], productName: 'X',
    });
    const block = msg.split('🧂 *SALT*')[1].split('\n\n')[0];
    expect(block).toMatch(/🔴 High in salt/);
    expect(block).not.toMatch(/\n_[^\n]+_/);
  });
});

// The merge's own payoff: the fibre finding used to print TWICE, once per
// section, because the guard against it couldn't see across the boundary.
describe('the SUGAR→BLOOD SUGAR merge removes the duplicate fibre line', () => {
  it('says "not much fibre" once, not once per section', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { sugars: 55, fiber: 0.8 } });
    expect(panel.facts.find((f) => f.ruleId === 'SUGAR-NO-FIBRE')).toBeDefined();
    expect(panel.facts.find((f) => f.ruleId === 'BLOODSUGAR-LOW-FIBRE')).toBeUndefined();
  });

  it('still reports fibre on its own when the sugar line did NOT mention it', () => {
    const panel = computePanelFacts({ ingredients: [], nutriments: { fiber: 0.8 } });
    expect(panel.facts.find((f) => f.ruleId === 'BLOODSUGAR-LOW-FIBRE')).toBeDefined();
  });

  it('every sugar and starch fact now lands in one section', () => {
    const panel = computePanelFacts({
      ingredients: [ing('Refined Wheat Flour (Maida)', 'wheat'), ing('Sugar', 'cane_sugar')],
      nutriments: { sugars: 55, fiber: 0.9 },
    });
    const sections = new Set(panel.facts
      .filter((f) => f.attribute === 'added_sugar' || f.attribute === 'refined_starch' || f.attribute === 'fiber')
      .map((f) => f.section));
    expect([...sections]).toEqual(['blood_sugar']);
  });
});

// The article was dropped along with the singular when pluralizing, so any
// product with two of the same additive class rendered "a preservatives".
// Labels are verb clauses now (2026-08-21 ELI5 pass — "stops it going bad",
// not "a preservative"), which need no singular/plural article agreement
// regardless of how many ingredients triggered the fact. Renamed from "...
// pluralizes cleanly" — there is no pluralization branch left to test; these
// confirm the SAME clause is used whether one ingredient or several matched.
describe('an additive class named more than once uses the same verb clause either way', () => {
  it('one ingredient or several — same clause, just more names', () => {
    const panel = computePanelFacts({
      ingredients: [ing('Sodium Benzoate', 'sodium_benzoate'), ing('TBHQ', 'tbhq')],
      nutriments: {},
    });
    const f = panel.facts.find((x) => x.ruleId === 'PROCESSING-PRESERVATIVE');
    expect(f.text).toBe('Contains Sodium Benzoate, TBHQ — stops it going bad.');
  });

  it('keeps the same clause when singular', () => {
    const panel = computePanelFacts({
      ingredients: [ing('Sodium Benzoate', 'sodium_benzoate')], nutriments: {},
    });
    expect(panel.facts.find((x) => x.ruleId === 'PROCESSING-PRESERVATIVE').text)
      .toBe('Contains Sodium Benzoate — stops it going bad.');
  });
});
