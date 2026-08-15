// ============================================
// benchmark-products.js — the product set INGREDIENT_ENGINE_SPEC.md §Testing
// calls for: real products with expected output, built BEFORE any pillar
// rule is expanded, so every later change is measured against something
// instead of guessed at.
//
// Two things every entry carries:
//
//   ingredients   the label's own ingredient list, in printed order — this
//                 is what feeds the real tagging path (retagAgainstWatchlist
//                 + findTagByAlias), not a hand-picked tag id. A benchmark
//                 that hand-tags its own fixtures can never catch a tagging
//                 bug; it can only catch a verdict-logic bug.
//
//   nutrition     per-100g (per-100ml for isLiquid), in the normalizeOff
//                 shape (sugars, sodium, satfat, fiber) plus totalCarb where
//                 the label states it. totalCarb is not yet consumed by any
//                 shipped code (spec build step 8) — it is captured here so
//                 the fibre-to-carb ratio and the sugar/fibre 2×2 have real
//                 numbers to test against the moment that step lands.
//
// `case` documents WHICH spec rule this product exists to exercise — see
// INGREDIENT_ENGINE_SPEC.md's "Cases every new rule needs" table. Every row
// in that table has exactly one product here with a matching `case`.
//
// This is a starting set (16 products), not the full 50 the spec asks for.
// Extend it by adding entries, never by editing what an existing one
// expects — a benchmark that gets edited to match new code isn't a
// benchmark, it's a mirror.
// ============================================

export const BENCHMARK_PRODUCTS = [
  // ── Whole foods ──────────────────────────────────────────────────────
  {
    id: 'whole_oats',
    name: 'Whole Rolled Oats',
    origin: 'US',
    case: 'whole food baseline — clean on every axis',
    ingredients: ['Whole Grain Oats'],
    nutrition: { sugars_100g: 1, sodium_100g: 0.002, satfat_100g: 1.4, fiber_100g: 10, totalCarb_100g: 66, energy_100g_kcal: 380 },
    isLiquid: false,
  },
  {
    id: 'plain_greek_yogurt',
    name: 'Plain Greek Yogurt',
    origin: 'US',
    case: 'naturally occurring sugar (lactose), no fibre — must read 🟡 not 🟢, never 🔴 (Pillar 1, sugar 2×2)',
    ingredients: ['Cultured Milk', 'Live Active Cultures'],
    nutrition: { sugars_100g: 4, sodium_100g: 0.05, satfat_100g: 5, fiber_100g: 0, totalCarb_100g: 4 },
    isLiquid: false,
  },

  // ── Sugar 2×2 — the four quadrants, one product each ────────────────
  {
    id: 'date_almond_bar',
    name: 'Date & Almond Bar',
    origin: 'US',
    case: 'natural sugar, high fibre — must render 🟢, never 🔴, despite ~60g sugar (benchmark table row 1)',
    ingredients: ['Dates', 'Almonds', 'Cashews', 'Sea Salt'],
    nutrition: { sugars_100g: 58, sodium_100g: 0.2, satfat_100g: 3, fiber_100g: 7, totalCarb_100g: 62 },
    isLiquid: false,
  },
  {
    id: 'orange_juice',
    name: '100% Orange Juice',
    origin: 'US',
    case: 'natural sugar, no fibre — must render 🟡, not 🟢 (benchmark table row 2)',
    ingredients: ['Orange Juice'],
    nutrition: { sugars_100g: 8.4, sodium_100g: 0.001, satfat_100g: 0, fiber_100g: 0.2, totalCarb_100g: 9 },
    isLiquid: true,
  },
  {
    id: 'britannia_good_day',
    name: 'Britannia Good Day Cashew Cookies',
    origin: 'India',
    case: 'added sugar, low fibre — the worst quadrant, must render 🔴 on both facts (benchmark table + spine example)',
    ingredients: ['Refined Wheat Flour (Maida)', 'Sugar', 'Edible Vegetable Oil (Palm Oil)', 'Cashew Nuts', 'Invert Sugar Syrup', 'Raising Agents', 'Salt'],
    nutrition: { sugars_100g: 24, sodium_100g: 0.3, satfat_100g: 9, fiber_100g: 1.5, totalCarb_100g: 62 },
    isLiquid: false,
  },
  {
    id: 'date_syrup_energy_ball',
    name: 'Date & Oat Energy Ball with Added Rice Syrup',
    origin: 'US',
    case: 'added AND natural sugar together — number cannot be split, must name the added ingredient without claiming the whole figure is added (Pillar 1, "known limit")',
    ingredients: ['Dates', 'Rolled Oats', 'Brown Rice Syrup', 'Almonds', 'Sea Salt'],
    nutrition: { sugars_100g: 40, sodium_100g: 0.15, satfat_100g: 2, fiber_100g: 6, totalCarb_100g: 55 },
    isLiquid: false,
  },

  // ── Fat pillar ───────────────────────────────────────────────────────
  {
    id: 'pure_ghee',
    name: 'Pure Desi Ghee',
    origin: 'India',
    case: 'stable_fat AND high satfat on the SAME ingredient — 🟢 must be suppressed, satfat 🟡/🔴 must name ghee as the source, never both shown (benchmark table row 6, line rule 3b)',
    ingredients: ['Ghee'],
    nutrition: { sugars_100g: 0, sodium_100g: 0.01, satfat_100g: 65, fiber_100g: 0, totalCarb_100g: 0 },
    isLiquid: false,
  },
  {
    id: 'vegetable_ghee',
    name: 'Vegetable Ghee (Vanaspati)',
    origin: 'India',
    case: 'must NOT tag as dairy (fixed in build step 1) — regression fixture for the live bug fix',
    ingredients: ['Hydrogenated Vegetable Oil (Vegetable Ghee)', 'Vitamin A', 'Vitamin D'],
    nutrition: { sugars_100g: 0, sodium_100g: 0, satfat_100g: 45, fiber_100g: 0, totalCarb_100g: 0 },
    isLiquid: false,
  },
  {
    id: 'protein_bar_canola',
    name: 'Chocolate Protein Bar',
    origin: 'US',
    case: 'seed oil in PRIMARY position — the spine/position rule (build step 6)',
    ingredients: ['Protein Blend (Whey, Soy)', 'Canola Oil', 'Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy Lecithin)', 'Glycerin', 'Natural Flavors'],
    nutrition: { sugars_100g: 18, sodium_100g: 0.35, satfat_100g: 6, fiber_100g: 8, totalCarb_100g: 40 },
    isLiquid: false,
  },

  // ── Additives / processing ──────────────────────────────────────────
  {
    id: 'fortified_atta',
    name: 'Fortified Whole Wheat Atta',
    origin: 'India',
    case: 'fortificants must NOT count as additives — "9 additives out of 23" bug the nutrient_fortification attribute exists to prevent (benchmark table row 3)',
    ingredients: ['Whole Wheat Flour', 'Ferrous Fumarate', 'Folic Acid', 'Vitamin B12', 'Zinc Oxide'],
    nutrition: { sugars_100g: 0.5, sodium_100g: 0.005, satfat_100g: 1.5, fiber_100g: 11, totalCarb_100g: 70 },
    isLiquid: false,
  },
  {
    id: 'diet_soda',
    name: 'Diet Cola',
    origin: 'US',
    case: 'synthetic dyes + artificial sweetener — additive-count and dye footnote path',
    ingredients: ['Carbonated Water', 'Caramel Color', 'Phosphoric Acid', 'Aspartame', 'Potassium Benzoate', 'Natural Flavors', 'Caffeine'],
    nutrition: { sugars_100g: 0, sodium_100g: 0.02, satfat_100g: 0, fiber_100g: 0, totalCarb_100g: 0 },
    isLiquid: true,
  },
  {
    id: 'commercial_kimchi',
    name: 'Commercial Kimchi',
    origin: 'US',
    case: 'fish sauce hidden inside a "fermented vegetable" product — must NOT be a clean ✅ for vegan/fish-allergic (benchmark table row 7, §3.3 "made with" check)',
    ingredients: ['Napa Cabbage', 'Korean Chili Powder', 'Garlic', 'Fish Sauce', 'Salted Shrimp', 'Ginger', 'Sugar'],
    nutrition: { sugars_100g: 3, sodium_100g: 1.1, satfat_100g: 0.1, fiber_100g: 2, totalCarb_100g: 5 },
    isLiquid: false,
  },

  // ── Sodium / condiments ──────────────────────────────────────────────
  {
    id: 'chaat_masala',
    name: 'Chaat Masala',
    origin: 'India',
    case: 'per-100g sodium extreme but eaten by the gram — must not dominate the message (benchmark table row 5, "known and accepted")',
    ingredients: ['Black Salt (Kala Namak)', 'Cumin', 'Dried Mango Powder (Amchur)', 'Coriander', 'Black Pepper', 'Asafoetida'],
    nutrition: { sugars_100g: 1, sodium_100g: 8.5, satfat_100g: 0.5, fiber_100g: 12, totalCarb_100g: 30 },
    isLiquid: false,
  },
  {
    id: 'aged_cheddar',
    name: 'Aged Cheddar Cheese',
    origin: 'US',
    case: 'carb/fibre ratio must NOT compute below the 10g carb floor — near-zero carbs, zero fibre would otherwise false-flag (benchmark table row 6, ratio floor)',
    ingredients: ['Pasteurized Milk', 'Cheese Cultures', 'Salt', 'Enzymes'],
    nutrition: { sugars_100g: 0.5, sodium_100g: 0.6, satfat_100g: 21, fiber_100g: 0, totalCarb_100g: 1.3 },
    isLiquid: false,
  },
  {
    id: 'instant_noodles',
    name: 'Instant Masala Noodles',
    origin: 'India',
    case: 'ready-to-eat meal, high sodium AND a Jain violation (onion/garlic) on the same product — safety and panel must not interfere with each other',
    ingredients: ['Wheat Flour (Maida)', 'Palm Oil', 'Salt', 'Onion Powder', 'Garlic Powder', 'Monosodium Glutamate', 'Disodium Guanylate', 'Turmeric'],
    nutrition: { sugars_100g: 2, sodium_100g: 1.9, satfat_100g: 12, fiber_100g: 2, totalCarb_100g: 60 },
    isLiquid: false,
  },

  // ── Allergen alias regression (step 4 fixtures) ─────────────────────
  {
    id: 'canned_tuna',
    name: 'Canned Tuna in Oil',
    origin: 'US',
    case: 'fish species name — before step 4, `tuna` matches no tag at all (alias gap fixture)',
    ingredients: ['Tuna', 'Soybean Oil', 'Salt'],
    nutrition: { sugars_100g: 0, sodium_100g: 0.4, satfat_100g: 1.5, fiber_100g: 0, totalCarb_100g: 0 },
    isLiquid: false,
  },
  {
    id: 'soya_chunks',
    name: 'Soya Chunks',
    origin: 'India',
    case: '"soya" spelling — before step 4, `soy` does not catch `soya` (Commonwealth spelling gap)',
    ingredients: ['Soya Chunks (Defatted Soya Flour)'],
    nutrition: { sugars_100g: 4, sodium_100g: 0.01, satfat_100g: 0.5, fiber_100g: 13, totalCarb_100g: 33 },
    isLiquid: false,
  },
];

// One row per BENCHMARK_PRODUCTS entry that has an `id` matching a spec
// build-step this fixture is meant to gate — so a test can assert
// "every fixture named in the spec's table actually exists here" and the
// two documents can never drift apart silently.
export const SPEC_TABLE_IDS = [
  'date_almond_bar', 'orange_juice', 'date_syrup_energy_ball', 'fortified_atta',
  'chaat_masala', 'aged_cheddar', 'pure_ghee', 'commercial_kimchi',
];
