// ============================================
// benchmark.test.js — runs the fixtures in tests/fixtures/benchmark-products.js
// through the REAL tagging path (retagAgainstWatchlist), not hand-picked
// tags, so a tagging bug shows up here the same way it would on a live scan.
//
// Two halves, per INGREDIENT_ENGINE_SPEC.md:
//
//   SAFETY  — evaluateVerdict, built and shipping today. Every assertion in
//             this half is real and must pass.
//
//   PANEL   — the four explain-more sections (blood sugar / sugar / fat /
//             processing), spec'd but not yet built (build steps 4-11).
//             These are `it.todo`, not `it` — they document the EXPECTED
//             behaviour so whoever builds panel-facts.js has a target, and
//             vitest reports them as pending rather than passing or failing.
//             Flip each to `it` as its build step lands; do not write a
//             fake assertion just to turn it green early.
// ============================================
import { describe, it, expect } from 'vitest';
import { evaluateVerdict } from '../src/verdict-eval.js';
import { retagAgainstWatchlist } from '../src/ingredient-tagging.js';
import { triggersForCategory } from '../src/watchlist.js';
import { BENCHMARK_PRODUCTS, SPEC_TABLE_IDS } from './fixtures/benchmark-products.js';

const restriction = (category, label) => ({ category, label, violatingTags: triggersForCategory(category) });
const profile = (label, restrictions, overrides = {}) => ({ hasProfile: true, profileLabel: label, restrictions, overrides });

const VEGAN = profile('Vegan', [restriction('vegan', 'Vegan')]);
const JAIN = profile('Jain', [restriction('jain', 'Jain')]);
const DAIRY_FREE = profile('Dairy-free', [restriction('dairy_free', 'Dairy-free')]);
const SOY_ALLERGY = profile('Soy allergy', [restriction('soy', 'Soy allergy')]);
const FISH_ALLERGY = profile('Fish allergy', [restriction('vegetarian', 'Fish allergy')]); // fish_derivatives sits on 'vegetarian'

function tag(product) {
  return retagAgainstWatchlist(product.ingredients.map((name) => ({ name })));
}

function find(id) {
  const p = BENCHMARK_PRODUCTS.find((x) => x.id === id);
  if (!p) throw new Error(`benchmark fixture missing: ${id}`);
  return p;
}

describe('benchmark — every spec table row has a fixture', () => {
  it('SPEC_TABLE_IDS all resolve to a real product', () => {
    for (const id of SPEC_TABLE_IDS) expect(find(id)).toBeTruthy();
  });
});

describe('benchmark — SAFETY axis (built, real assertions)', () => {
  it('vegetable ghee does not trip Dairy-free (regression for the step-1 fix)', () => {
    const out = evaluateVerdict(tag(find('vegetable_ghee')), DAIRY_FREE);
    expect(out.verdict).not.toBe('not_safe');
  });

  it('pure ghee DOES trip Dairy-free (guard did not overreach)', () => {
    const out = evaluateVerdict(tag(find('pure_ghee')), DAIRY_FREE);
    expect(out.verdict).toBe('not_safe');
    expect(out.deciding.tag).toBe('ghee_butter_cream');
  });

  it('instant noodles trip Jain on onion/garlic', () => {
    const out = evaluateVerdict(tag(find('instant_noodles')), JAIN);
    expect(out.verdict).toBe('not_safe');
  });

  it('commercial kimchi trips both Vegan and Fish allergy on the hidden fish sauce', () => {
    const tagged = tag(find('commercial_kimchi'));
    expect(evaluateVerdict(tagged, VEGAN).verdict).toBe('not_safe');
    expect(evaluateVerdict(tagged, FISH_ALLERGY).verdict).toBe('not_safe');
  });

  it('protein bar with soy lecithin trips a Soy allergy', () => {
    const out = evaluateVerdict(tag(find('protein_bar_canola')), SOY_ALLERGY);
    expect(out.verdict).toBe('not_safe');
  });

  it('whole oats are clean on every profile tested', () => {
    const tagged = tag(find('whole_oats'));
    for (const p of [VEGAN, JAIN, DAIRY_FREE, SOY_ALLERGY]) {
      expect(evaluateVerdict(tagged, p).verdict).not.toBe('not_safe');
    }
  });

  // Regression fixtures for the two live bugs fixed in build step 1 — see
  // tests/watchlist.test.js for the alias-level guard tests. These confirm
  // the fix holds through the FULL evaluate pipeline, not just the tagger.
  // Step 4 landed 2026-08-15 — both flip from "untagged today" to real
  // assertions, per the comment that used to sit on each.
  it('canned tuna tags as fish and trips a fish allergy', () => {
    const tagged = tag(find('canned_tuna'));
    expect(tagged.find((i) => i.name === 'Tuna').tag).toBe('fish_derivatives');
    expect(evaluateVerdict(tagged, FISH_ALLERGY).verdict).toBe('not_safe');
  });

  it('soya chunks tag as soy and trip a soy allergy', () => {
    const tagged = tag(find('soya_chunks'));
    expect(tagged[0].tag).toBe('soy');
    expect(evaluateVerdict(tagged, SOY_ALLERGY).verdict).toBe('not_safe');
  });
});

describe('benchmark — PANEL axis (per spec, not yet built — build steps 4-11)', () => {
  it.todo('date_almond_bar: 🟢 natural sugar with fibre, never 🔴, despite 58g/100g');
  it.todo('orange_juice: 🟡 natural sugar with no fibre, not 🟢');
  it.todo('britannia_good_day: 🔴 added sugar AND 🔴 low fibre — worst quadrant');
  it.todo('date_syrup_energy_ball: names rice syrup, does not claim the full 40g is added');
  it.todo('pure_ghee: 🟢 stable_fat suppressed; satfat 🟡/🔴 names ghee as the source');
  it.todo('protein_bar_canola: canola oil flagged as PRIMARY-position seed oil');
  it.todo('fortified_atta: additive count excludes the four fortificants — reads as 0 additives, not 4');
  it.todo('diet_soda: caramel color + phosphoric acid + aspartame all named, none characterised as unsafe');
  it.todo('commercial_kimchi: PROCESSING section names fish sauce; not silently omitted for a vegan');
  it.todo('chaat_masala: sodium fact does not become the ONLY or dominant panel line for a product eaten by the gram');
  it.todo('aged_cheddar: fibre-to-carb ratio does not compute (totalCarb 1.3g is under the 10g floor)');
  it.todo('instant_noodles: MSG/disodium guanylate named as flavour_enhancer, not characterised as harmful');
  it.todo('every fixture: Btw line on a ✅ never carries a 🔴/🟡 fact (verdict-message rule)');
  it.todo('every fixture: explain-more spine line matches the plainName template, not an LLM call');
});

describe('benchmark — stability (spec requirement: same product, same result)', () => {
  it('tagging the same fixture twice produces identical output (determinism downstream of extraction)', () => {
    for (const p of BENCHMARK_PRODUCTS) {
      expect(tag(p)).toEqual(tag(p));
    }
  });
});
