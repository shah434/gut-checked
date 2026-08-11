// ============================================
// try-swap.mjs — run the real swap pipeline against live OpenFoodFacts data.
//
//   node scripts/try-swap.mjs <upc> [<upc> ...]
//
// Same discipline as scripts/try-decode.mjs: the logic is unit-tested against
// fixtures, but the thing that actually matters is what it recommends from the
// real catalogue, for a real user, on a real product. This prints the whole
// chain — category chosen, candidates found, who was rejected and WHY — so a
// bad suggestion can be attributed rather than guessed at.
// ============================================
import {
  pickSwapCategory, fetchCategoryCandidates, chooseSaferCandidate,
  isSafeCandidate, isComparable, sameBrand, candidateLabel,
} from '../src/swap-discovery.js';
import { splitIngredientText } from '../src/ingredient-split.js';
import { verifiedSwap } from '../src/swap-suggestions.js';
import { normalizeOff } from '../src/nutrition-claims.js';
import { isLiquidOff } from '../src/off-lookup.js';
import { evaluateClaims } from '../src/nutrition-claims.js';

const UA = 'AskSamtaIngredientBot/1.0 (+https://www.isitjain.us)';

// The profile a Jain user actually carries, built to the same contract
// effectiveRestrictions() produces.
const JAIN_ISH = {
  hasProfile: true, profileLabel: 'Vegetarian', overrides: {},
  restrictions: [{
    category: 'vegetarian', label: 'Vegetarian',
    violatingTags: ['gelatin', 'carmine', 'rennet', 'fish', 'chicken', 'beef', 'pork', 'lard'],
  }],
};

async function offProduct(upc) {
  const url = `https://world.openfoodfacts.org/api/v2/product/${upc}.json`
    + `?fields=product_name,brands,categories_tags,nutriments,nutrition_data_per,serving_size,ingredients_text_en,ingredients_text`;
  for (let i = 0; i < 4; i++) {
    const r = await fetch(url, { headers: { 'User-Agent': UA } });
    if (r.ok) return (await r.json()).product;
    await new Promise((res) => setTimeout(res, 1500));
  }
  return null;
}

for (const upc of process.argv.slice(2)) {
  console.log(`\n${'='.repeat(70)}\nSCANNED ${upc}`);
  const p = await offProduct(upc);
  if (!p) { console.log('  product lookup failed'); continue; }

  const n = normalizeOff(p.nutriments || {});
  const liquid = isLiquidOff(p);
  const claims = evaluateClaims(n, { isLiquid: liquid });
  console.log(`  ${p.brands} — ${p.product_name}`);
  console.log(`  sugars=${n.sugars} sodium=${n.sodium} satfat=${n.satfat} liquid=${liquid}`);
  console.log(`  claims: ${claims.map((c) => c.nutrient).join(', ') || 'none — no swap line'}`);
  if (!claims.length) continue;

  const category = pickSwapCategory(p.categories_tags);
  console.log(`  category chosen: ${category || 'NONE (all too broad)'}`);
  if (!category) continue;

  const candidates = await fetchCategoryCandidates(category, {});
  if (!candidates) { console.log('  category search failed (OFF 503)'); continue; }
  console.log(`  candidates with usable ingredients: ${candidates.length}`);

  const scannedText = p.ingredients_text_en || p.ingredients_text || '';
  const scannedCount = splitIngredientText(scannedText).ingredients.length;
  console.log(`  scanned ingredient count: ${scannedCount}`);
  const { nutrient, value } = claims[0];
  const target = value * 0.75;
  console.log(`  looking for ${nutrient} <= ${target.toFixed(3)} (scanned ${value})`);

  // Show the rejections, which is where the interesting failures live.
  let betterCount = 0, unsafeCount = 0;
  for (const c of candidates) {
    if (c.code === upc || typeof c[nutrient] !== 'number' || c[nutrient] > target) continue;
    betterCount++;
    if (!sameBrand(c.brands, p.brands)) {
      console.log(`    REJECTED (different brand) ${candidateLabel(c)} — ${c[nutrient]}`);
      continue;
    }
    if (!isComparable(c.text, scannedCount)) {
      console.log(`    REJECTED (not comparable) ${candidateLabel(c)} — ${c[nutrient]} — "${c.text.slice(0, 55)}..."`);
      continue;
    }
    const safe = isSafeCandidate(c.text, JAIN_ISH);
    if (!safe) {
      unsafeCount++;
      console.log(`    REJECTED (diet) ${candidateLabel(c)} — ${c[nutrient]} — "${c.text.slice(0, 55)}..."`);
    }
  }
  console.log(`  better on ${nutrient}: ${betterCount}, of which rejected by the diet gate: ${unsafeCount}`);

  const pick = chooseSaferCandidate({
    candidates, nutrient, scannedValue: value, scannedUpc: upc,
    profile: JAIN_ISH, scannedIngredientCount: scannedCount, scannedBrand: p.brands,
  });
  const line = pick ? verifiedSwap(candidateLabel(pick), nutrient, value, pick[nutrient]) : null;
  console.log(`\n  >>> ${line ? '🔄 ' + line.text : 'no verified swap — falls back to generic advice'}`);
}
