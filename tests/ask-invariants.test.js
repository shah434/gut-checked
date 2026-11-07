// ============================================
// ask-invariants.test.js — a property sweep, not a scenario test.
//
// THE RULE: if a verdict message carries an ask's BUTTONS, it must also carry
// that ask's QUESTION — either appended as the ask's own sentence, or folded
// into the 🚩 Allergy row, which must then really print and really ask.
//
// Written 2026-11-07 after two live reports of a bare "Yes, let's pick" button
// (2026-09-24 on a ❌, 2026-11-07 on shredded cheese). Both were the same
// shape: next-ask.js decided "fold this question into the Allergy row" and
// verdict.js separately decided what the row prints, and the two disagreed.
// Fixing each case as it was seen would have meant a third report; this runs
// every combination of diet × answered-before state × label × scan count
// through the real code, so the next disagreement fails the suite instead.
// ============================================
import { describe, it, expect } from 'vitest';
import { effectiveRestrictions } from '../src/profiles.js';
import { evaluateVerdict } from '../src/verdict-eval.js';
import { nextAsk } from '../src/next-ask.js';
import { renderVerdict } from '../src/verdict.js';
import { settledCategories } from '../src/allergen-relevance.js';
import { loadLedger } from '../src/ask-ledger.js';

const ing = (name, tag) => ({ name, tag, confidence: 1, source: 'dictionary' });
const LABELS = {
  cheese: [ing('cheddar cheese', 'milk_solids')],
  wheat: [ing('wheat flour', 'wheat')],
  peanut: [ing('peanuts', 'peanut')],
  mayPeanut: [ing('May contain peanuts', 'cross_contamination:peanut')],
  gelatin: [ing('gelatin', 'gelatin')],
  allium: [ing('onion powder', 'onion'), ing('garlic powder', 'garlic'), ing('potato starch', 'potato')],
  soy: [ing('soy lecithin', 'soy')],
  egg: [ing('egg white', 'egg')],
  honey: [ing('honey', 'honey')],
  mix: [ing('wheat flour', 'wheat'), ing('milk powder', 'milk_solids'), ing('soy lecithin', 'soy'), ing('May contain peanuts', 'cross_contamination:peanut')],
  clean: [ing('sugar', null), ing('salt', null)],
};
const DIETS = {
  none: {},
  veg: { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'] },
  vegan: { base_diet: 'vegan', confirmed_profiles: ['vegetarian', 'eggless', 'vegan'] },
  egg: { base_diet: 'eggetarian', confirmed_profiles: ['vegetarian'] },
  jain: { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian'], religious_overlay: 'jain' },
  vegPeanutWarn: { base_diet: 'vegetarian', confirmed_profiles: ['vegetarian', 'peanut'], rule_advisory_warn: { 'category:peanut': 'x' } },
};
const ANSWERED = [
  [], ['dairy_free'], ['gluten_free'], ['vegan'],
  ['dairy_free', 'gluten_free', 'vegan', 'peanut', 'soy', 'eggless', 'tree_nut', 'sesame', 'shellfish'],
];

describe('an ask never rides as a bare button', () => {
  const failures = [];
  let checked = 0;
  let withButtons = 0;

  for (const [dn, d] of Object.entries(DIETS)) {
    for (const answered of ANSWERED) {
      for (const [ln, tagged] of Object.entries(LABELS)) {
        for (const hits of [1, 5]) {
          const user = { diet_ask_sent_at: '2026-07-01T00:00:00Z', ...d, declined_asks: answered };
          const profile = effectiveRestrictions(user);
          const evald = evaluateVerdict(tagged, profile);
          const flagHits = {};
          for (const t of tagged) if (t.tag) flagHits[t.tag] = hits;
          const ask = nextAsk({
            user, profile, evald, flagHits,
            currentScanTags: new Set(tagged.map((t) => t.tag).filter(Boolean)),
            taggedIngredients: tagged, ledger: loadLedger(user),
            intent: { journey: 'food', params: {} }, now: new Date('2026-11-07T12:00:00Z'),
          });
          checked++;
          if (!ask?.buttons?.length) continue;
          withButtons++;
          // Mirrors rebuild-food.js: only category asks fold, and only when flagged folded.
          const fold = (ask.kind === 'category_pick' || ask.kind === 'category_which_pick') && !!ask.folded;
          const text = renderVerdict({
            ...evald, productName: 'P', askRiding: true, combineAskWithHeadsUp: fold,
            askEnumerates: ask.kind === 'rule_add_offer', askingAboutTags: new Set(ask.coversTags || []),
            settledAllergenCats: settledCategories(user),
          });
          const questionPresent = (!fold && !!ask.body) || (fold && /Want me to (flag|remember)/.test(text));
          if (!questionPresent) failures.push(`${dn} | answered=[${answered}] | ${ln} | scans=${hits} → ${ask.kind}(${ask.key}) fold=${fold} verdict=${evald.verdict}`);
        }
      }
    }
  }

  it('covers a real spread (guards against the sweep silently checking nothing)', () => {
    expect(checked).toBeGreaterThan(500);
    expect(withButtons).toBeGreaterThan(20);
  });

  it('no combination sends buttons without their question', () => {
    expect(failures).toEqual([]);
  });

  it('a category the user already answered is never asked again', () => {
    for (const answered of ANSWERED.slice(1)) {
      const user = { diet_ask_sent_at: '2026-07-01T00:00:00Z', ...DIETS.veg, declined_asks: answered };
      const profile = effectiveRestrictions(user);
      for (const [ln, tagged] of Object.entries(LABELS)) {
        const evald = evaluateVerdict(tagged, profile);
        const flagHits = {};
        for (const t of tagged) if (t.tag) flagHits[t.tag] = 5;
        const ask = nextAsk({
          user, profile, evald, flagHits, currentScanTags: new Set(tagged.map((t) => t.tag).filter(Boolean)),
          taggedIngredients: tagged, ledger: loadLedger(user), intent: { journey: 'food', params: {} },
          now: new Date('2026-11-07T12:00:00Z'),
        });
        if (ask && (ask.kind === 'category_pick' || ask.kind === 'category_which_pick')) {
          expect(answered, `${ln}: ${ask.key} was already answered`).not.toContain(ask.key);
        }
      }
    }
  });
});
