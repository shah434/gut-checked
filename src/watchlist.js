// ============================================
// watchlist.js — ingredient-tag dictionary + category definitions
// (F1, docs/PRD.md P1-10..13). Content-team owned, same model as prompts.js.
//
// Content sourced from docs/BUSINESS_PLAN.md §3 (Tier-1 flag lists) and §4.5
// (discriminators, variance points). Only Tier-1 categories are here —
// MSG/clean-label, pregnancy, skincare, vrat, diabetes are Tier-2/demoted/
// removed per BUSINESS_PLAN and out of scope for Phase 1.
//
// TAG_LIST is the single source of truth (one entry per ingredient-tag).
// TAGS is a ready-to-use id -> tag lookup, derived from TAG_LIST — never
// hand-duplicate a tag elsewhere. Category trigger sets are likewise
// DERIVED (triggersForCategory), not hand-maintained, so a tag's category
// membership can never drift from what CATEGORIES thinks it has.
// ============================================

// FOOTNOTE (2026-08-08) is the "mention it, never decide on it" tier. A
// footnote tag carries `category: []`, which is what actually makes it
// harmless: evaluateWithProfile only ever tests membership in a restriction's
// violatingTags, and those are derived from `category`, so an empty category
// cannot appear in any restriction and cannot produce a ❌ or ❓. The tier is
// how renderVerdict FINDS them; the empty category is what keeps them inert.
// Both halves are required — a footnote tag that gains a category becomes
// verdict-bearing silently.
export const TIERS = { ALLERGY: 'allergy', RELIGIOUS: 'religious', LIFESTYLE: 'lifestyle', FOOTNOTE: 'footnote' };
export const VEG_STATUS = { ANIMAL: 'animal', POSSIBLY_ANIMAL: 'possibly_animal', PLANT: 'plant' };

export const TAG_LIST = [
  // ── Vegetarian-base (animal-derived, hidden on labels) ─────────────────
  // 'e428' added 2026-08-10, verified against Wikipedia's E-number list AND
  // OpenFoodFacts' additive taxonomy independently before trusting it — several
  // halal-checking sites claim E441 is gelatin, and that claim is wrong (E441
  // is a rapeseed-oil derivative; both real sources agree the correct code is
  // E428). Getting a numeric code backwards on this tier is worse than not
  // having one, so it was worth the extra look rather than typing the popular
  // answer.
  { id: 'gelatin', aliases: ['gelatine', 'e428', 'hydrolyzed collagen', 'kosher gelatin', 'bovine gelatin', 'fish gelatin', 'ins 428'],
    // Source-specific aliases (kosher/bovine/fish gelatin) deliberately left
    // unmapped -- the animal source is real information a reader may need,
    // not jargon to translate away.
    aliasPlainNames: { e428: 'gelatin', 'ins 428': 'gelatin', 'hydrolyzed collagen': 'gelatin' },
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.ANIMAL, gloss: "made from animal bones and skin" },
  { id: 'rennet_animal', phrase: "rennet", aliases: ['rennet', 'enzymes (cheese)', 'traditional rennet'],
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.ANIMAL, gloss: "made from a calf's stomach" },
  { id: 'carmine', aliases: ['cochineal', 'e120', 'natural red 4', 'crimson lake'],
    // cochineal is itself a widely recognised, already-plain name for this
    // insect-derived dye -- left as printed, same as natural red 4/crimson
    // lake. Only the bare numeric code is real jargon.
    aliasPlainNames: { e120: 'carmine' },
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.ANIMAL, gloss: "a red colour made from crushed insects" },
  { id: 'shellac', aliases: ['e904', "confectioner's glaze", 'resinous glaze'],
    // Neither "confectioner's glaze" nor "resinous glaze" says shellac --
    // both are printed names that hide the insect-derived source, same
    // reasoning as the bare E-number.
    aliasPlainNames: { e904: 'shellac', "confectioner's glaze": 'shellac', 'resinous glaze': 'shellac' },
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.ANIMAL, gloss: "a shine made by insects" },
  { id: 'l_cysteine', aliases: ['e920'],
    aliasPlainNames: { e920: 'L-cysteine' },
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.POSSIBLY_ANIMAL, gloss: "a dough softener that's sometimes made from feathers" },
  { id: 'isinglass', aliases: ['fish-derived fining agent'],
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.ANIMAL },
  // No `attributes` (2026-08-15, build step 5) — correcting the spec's own
  // §3.2 table, which said 'lard' should carry `trans_fat`. Lard is
  // rendered animal fat, high in saturated fat; it is not a trans fat
  // (trans fats specifically come from partial hydrogenation, which lard
  // isn't). Left unattributed rather than mis-tagged; 'shortening
  // (unspecified)' is genuinely ambiguous (could be vegetable, could be
  // animal) so a guess there would be worse than silence too.
  { id: 'lard_tallow', aliases: ['lard', 'tallow', 'animal fat', 'shortening (unspecified)', 'dripping'],
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.ANIMAL },
  // tier: ALLERGY and a bare 'fish' alias (2026-07-27). Fish is a recognized
  // major allergen — same reasoning as the egg/dairy reclassification above —
  // but every alias here was a COMPOUND ("fish sauce", "anchovy"), so the
  // plain word a person actually types resolved to nothing, and the RELIGIOUS
  // tier meant resolveAllergyTerm would have rejected it even if it had.
  // "allergic to fish" therefore wrote no rule at all.
  // 'seafood' is deliberately NOT an alias: it colloquially spans fish AND
  // shellfish, so it's ambiguous between two tags — same treatment as "nuts"
  // (peanut vs tree_nut), which is left unresolved so the user gets asked
  // rather than guessed at.
  // Species names added (2026-08-15, INGREDIENT_ENGINE_SPEC.md build step 4)
  // — every alias here was previously a COMPOUND ('fish sauce', 'anchovy'),
  // same shape as the bare-'fish' allergy-tier gap fixed 2026-07-27. A label
  // reading "Salmon, Tuna" named nothing this tag could catch: no species
  // word matched, so a fish-allergic user got a silent ✅ and a vegetarian's
  // veg call went unflagged. Verified none collide with an existing tag —
  // no dictionary entry anywhere else uses any of these words.
  { id: 'fish_derivatives', aliases: ['fish', 'fish sauce', 'fish oil', 'anchovy', 'worcestershire sauce', 'bonito',
              'salmon', 'tuna', 'cod', 'tilapia', 'trout', 'haddock', 'halibut', 'sardine', 'mackerel', 'surimi'],
    category: ['vegetarian', 'vegan'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL },
  { id: 'meat_stock', aliases: ['chicken stock', 'beef stock', 'broth powder', 'meat extract'],
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.ANIMAL },
  { id: 'pepsin_lipase', aliases: ['pepsin', 'lipase (animal)'],
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.ANIMAL },
  { id: 'vitamin_d3_lanolin', phrase: "vitamin D3", aliases: ['vitamin d3', 'cholecalciferol'],
    aliasPlainNames: { cholecalciferol: 'vitamin D3' },
    category: ['vegan'], tier: TIERS.LIFESTYLE, vegStatus: VEG_STATUS.POSSIBLY_ANIMAL, gloss: "vitamin D that usually comes from sheep's wool" },
  { id: 'omega_3_fish', phrase: "fish oil", aliases: ['omega-3', 'fish oil (fortified)'],
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.ANIMAL },
  { id: 'bone_char_sugar', phrase: "bone-char sugar", aliases: ['natural charcoal-filtered sugar', 'bone char sugar'],
    // plainName coverage (2026-08-18): "natural charcoal-filtered sugar"
    // is the marketing euphemism this tag exists to catch — same class as
    // shellac's "confectioner's glaze" → shellac. The spine must not echo
    // the euphemism when the honest plain name is the tag's own meaning.
    aliasPlainNames: { 'natural charcoal-filtered sugar': 'bone char sugar' },
    category: ['vegan'], tier: TIERS.LIFESTYLE, vegStatus: VEG_STATUS.POSSIBLY_ANIMAL, gloss: "sugar that may have been filtered through cattle bone" },

  // ── Eggless ──────────────────────────────────────────────────────────
  // tier: ALLERGY (profiling audit, 2026-07-24 — was RELIGIOUS). Egg is a
  // recognized major food allergen; leaving it RELIGIOUS meant a genuine
  // egg allergy never got ALLERGY_SELFCHECK on ANY verdict, confident or
  // not, the same self-check every other real allergen already carries.
  // Consequence worth knowing: hasAllergyTag (verdict-eval.js) fires on ANY
  // tagged ingredient touching an allergy-tier tag, not just ones the user
  // personally confirmed — so this line now also appears for vegans/
  // vegetarians scanning egg, same generic-reminder rule peanut/gluten
  // already use. Also caps a MODEL-sourced (non-dictionary) egg tag at ❓
  // rather than a hard verdict (isUncertainOnly) — correct for a real
  // allergen, per the zero-false-negative stance (P1-82).
  // 'albumen' added (2026-08-15, build step 4) — a DIFFERENT word from the
  // 'albumin' already here (albumen is the egg white itself; albumin is the
  // protein), and both appear on real labels. Whole-word matching means the
  // existing alias never covered it.
  { id: 'egg', aliases: ['egg white', 'egg yolk', 'albumin', 'albumen', 'ovalbumin', 'meringue'],
    // plainName coverage (2026-08-18): albumin/albumen/ovalbumin are the
    // technical protein names for egg white — same class as milk_solids'
    // lactalbumin → milk protein, obscure to a non-technical reader. The
    // rest of the alias set (egg white, egg yolk, meringue) is already
    // plain and stays as printed.
    aliasPlainNames: { albumin: 'egg white', albumen: 'egg white', ovalbumin: 'egg white' },
    category: ['eggless', 'vegan'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL },
  { id: 'lysozyme', aliases: ['e1105'],
    aliasPlainNames: { e1105: 'lysozyme' },
    category: ['eggless', 'vegan'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL, gloss: "made from egg white" },
  { id: 'egg_lecithin', aliases: ['lecithin (egg)'],
    category: ['eggless', 'vegan'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL },
  { id: 'egg_binders', aliases: ['globulin', 'livetin', 'vitellin'],
    // plainName coverage (2026-08-18): these are named egg proteins, not
    // obviously "egg" to a non-technical reader — same treatment as
    // milk_solids' lactalbumin/lactoglobulin → milk protein.
    aliasPlainNames: { globulin: 'egg protein', livetin: 'egg protein', vitellin: 'egg protein' },
    category: ['eggless', 'vegan'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL },
  { id: 'mayonnaise', aliases: ['aioli'],
    category: ['eggless', 'vegan'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL },
  { id: 'albumen_glaze', aliases: ['egg wash', 'pastry glaze (egg)'],
    category: ['eggless', 'vegan'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL },

  // ── Vegan-only additions ────────────────────────────────────────────
  // `attributes: ['added_sugar']` (2026-08-15, build step 5) — uniform
  // across every form of this tag; honey is always a sugar wherever it
  // appears. Panel-facts §Pillar 1 uses this to say "sweetened with
  // honey — still sugar" without claiming the whole sugar figure is
  // "added" when honey is the ONLY sugar-bearing ingredient present (see
  // the added-vs-natural rule in the spec).
  { id: 'honey', aliases: ['honey powder', 'mel'], attributes: ['added_sugar'],
    aliasPlainNames: { mel: 'honey' },
    category: ['vegan', 'jain'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.ANIMAL },
  { id: 'beeswax', aliases: ['e901'],
    aliasPlainNames: { e901: 'beeswax' },
    category: ['vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.ANIMAL, gloss: "a wax made by bees" },
  { id: 'whey_casein', aliases: ['whey', 'casein', 'caseinate', 'non-dairy creamer (casein)'],
    // plainName coverage (2026-08-18): caseinate is the technical name for
    // a casein salt (sodium/calcium caseinate) — "casein" is what a reader
    // understands. whey/casein themselves are already the plain terms.
    aliasPlainNames: { caseinate: 'casein' },
    category: ['vegan', 'dairy_free'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL },

  // ── Jain ─────────────────────────────────────────────────────────────
  // Onion/garlic are dual-tagged directly onto BOTH 'jain' and 'baps' —
  // there is no standalone "no onion no garlic" identity anymore (product
  // decision 2026-07-23: every onion/garlic-avoiding user is either Jain
  // or BAPS, never a separate NONG identity). Previously these were tagged
  // 'nong' only and inherited by jain/baps via CATEGORIES.*.extends; that
  // extends relationship is gone too (see CATEGORIES.jain/baps below), so
  // each religion now carries its own direct triggers instead of inheriting
  // a shared parent category.
  // notableGroup: 'onion_garlic_potato' — a disclosure-only grouping
  // (verdict-eval.js), separate from `category`. It restores the shared
  // "Onion/Garlic/Potato" bullet a no-diet-set user sees, WITHOUT making
  // this a real selectable CATEGORIES entry the way 'nong' used to be.
  { id: 'onion', aliases: ['onion powder', 'dehydrated onion', 'onion salt', 'fried onion'],
    category: ['jain', 'baps'], notableGroup: 'onion_garlic_potato', tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT },
  { id: 'garlic', aliases: ['garlic powder', 'garlic oil', 'roasted garlic flavor'],
    category: ['jain', 'baps'], notableGroup: 'onion_garlic_potato', tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT },
  // Split from the old single 'root_veg' tag — potato and "everything else
  // root-y" sit at DIFFERENT Jain strictness thresholds (potato is
  // Flexible-only; carrot/beetroot/etc. are Moderate+), which one coarse
  // tag couldn't express. This split (Jain migration Phase 1) is what let
  // Jain move onto this same watchlist engine in Phase 3, instead of staying
  // on the old separate strictness/THRESHOLD prose path.
  //
  // GINGER, corrected 2026-07-28 (Parth: "dried ginger / turmeric powder is
  // allowed"). Only the FRESH root is restricted. 'sunth' — dried ginger
  // powder — used to sit in other_root_veg's alias list, which meant a
  // permitted ingredient was flagged as a violation on every Jain scan that
  // contained it. The old comment called folding dried in a "deliberate
  // simplification" because fresh-vs-powder is hard to read off a label
  // photo; that reasoning cuts the wrong way. Erring toward FLAGGING a
  // permitted food teaches users the flags are wrong, and unlike a missed
  // allergen there is no safety argument for it — a Jain user eating dried
  // ginger has broken no rule.
  //
  // A bare "ginger" on a label stays UNFLAGGED for the same reason: packaged
  // products overwhelmingly use the dried powder, so the permissive read is
  // the accurate one. 'ginger root' (explicitly fresh) still flags.
  // 'potato starch'/'potato flakes' added as EXPLICIT aliases (2026-08-15,
  // build step 5) — they already resolved to this tag via containment on
  // the bare id 'potato' (no verdict change), but aliasAttributes needs a
  // literal alias string to key off. Default `attributes: ['whole_food']`
  // is right for bare potato/aloo (a whole vegetable); the starch/flake
  // forms are processed derivatives and get `refined_starch` instead via
  // the override — same split as wheat/maida vs whole wheat (§3.2a),
  // corrected here from the spec's own §3.2 table, which had wrongly given
  // the whole tag a flat `refined_starch` default.
  { id: 'potato', aliases: ['aloo', 'potato starch', 'potato flakes', 'dehydrated potato flakes'],
    attributes: ['whole_food'],
    aliasAttributes: { 'potato starch': ['refined_starch'], 'potato flakes': ['refined_starch'], 'dehydrated potato flakes': ['refined_starch'] },
    category: ['jain'], notableGroup: 'onion_garlic_potato', tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT },
  // Fresh ginger/turmeric SPLIT OUT of this list 2026-08-14 into their own
  // tag below. Not a change in what is flagged — that tag carries
  // category:['jain'] exactly as this one does, so the same ingredients stay
  // restricted for the same people. The split exists so the Jain form can
  // offer them as their own row: families that avoid carrot and beetroot do
  // not necessarily avoid fresh ginger, and one tag could not express that.
  // cassava/tapioca root added (2026-08-15, resolving build step 7's open
  // question 1 — Parth: "they do count as Jain"). Same treatment potato
  // got in build step 5: root + its processed starch in ONE tag, default
  // attribute for the bare root, aliasAttributes override for the starch
  // forms. tapioca_starch existed as its own separate footnote tag for a
  // few hours (build step 7) before this answer landed — folded in here
  // rather than left standalone, since the root/starch-in-one-tag shape
  // is this file's established pattern (§3.2a) and splitting it would
  // just recreate the wheat/whole-wheat problem that pattern exists to
  // avoid.
  { id: 'other_root_veg', phrase: "root vegetables",
    // 'beet' added 2026-09-17 (B41): US labels overwhelmingly write "beet",
    // not "beetroot", and the bare word tagged as nothing. Guarded below so
    // "beet sugar" does NOT flag — owner's decision, 2026-09-17: refined sugar
    // from beet is not the root vegetable for this purpose.
    aliases: ['carrot', 'beet', 'beetroot', 'radish', 'mooli', 'turnip', 'yam', 'suran', 'sweet potato', 'taro', 'arbi', 'lotus root', 'water chestnut',
              'cassava', 'tapioca', 'tapioca starch', 'sabudana', 'sago'],
    attributes: ['whole_food'],
    aliasAttributes: { 'tapioca starch': ['refined_starch'], 'sabudana': ['refined_starch'], 'sago': ['refined_starch'] },
    category: ['jain'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT },
  // The fresh root only — see the GINGER note above, which this preserves
  // exactly: dried powder is permitted and must never flag, so nothing in
  // this alias list may match a bare "ginger" or "turmeric".
  { id: 'ginger_turmeric_fresh', phrase: "fresh ginger/turmeric",
    aliases: ['ginger root', 'fresh ginger', 'fresh turmeric', 'turmeric root', 'raw turmeric', 'kachi haldi'],
    category: ['jain'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT },
  // No prior representation at all — strictness.js's THRESHOLD table has
  // always tracked this (Moderate+) but the watchlist never carried a tag
  // for it (Jain migration Phase 1).
  { id: 'sprouted_pulses', aliases: ['sprouted moong', 'sprouted lentils', 'sprouts (pulses)', 'sprouted beans'],
    category: ['jain'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT },
  // OPT-IN ONLY (2026-07-28, Parth: "don't flag leafy veg... if they pick
  // Jain, they can start to pick what they want to flag like leafy veg").
  //
  // `category: []` is what makes it opt-in: every Jain rule is derived from
  // CATEGORIES.jain's trigger set, and a tag in no category is in no trigger
  // set, so this can never be flagged automatically for anyone. It becomes a
  // rule only when a user adds it themselves.
  //
  // `optIn` then keeps it OUT of the add loop's offer for everyone whose
  // overlay isn't listed — spinach and coriander are in a huge share of
  // products, and offering "want leafy veg flagged?" to every user would be
  // pure noise. Jain users are offered it once, right after they pick their
  // tradition.
  //
  // Leafy veg is genuinely varied in practice (many families observe it only
  // during Chaturmas), which is the other reason it is offered rather than
  // assumed.
  { id: 'leafy_veg',
    aliases: ['spinach', 'palak', 'methi', 'fenugreek leaves', 'coriander leaves', 'cilantro',
              'mint leaves', 'pudina', 'cabbage', 'kale', 'curry leaves', 'amaranth leaves'],
    category: [], optIn: ['jain'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT },
  // Both OPT-IN, on leafy_veg's exact model and for its exact reasons
  // (2026-08-14, added for the Jain form's own option list).
  //
  // `category: []` is doing the same load-bearing job here: these can never
  // be flagged automatically for anyone, so adding them changes NOTHING for
  // any existing Jain user until they open the form and tick them. That is
  // the whole reason they are shaped this way rather than as ordinary Jain
  // tags — tomato and turmeric are in a vast share of products, and turning
  // them on for people who never asked would produce a wave of ❌ on food
  // they have always eaten.
  { id: 'multi_seeded', phrase: "multi-seeded vegetables",
    aliases: ['tomato', 'cucumber', 'kakdi', 'okra', 'bhindi', 'lady finger', "ladies' finger",
              'capsicum', 'bell pepper', 'green pepper'],
    category: [], optIn: ['jain'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT },
  // The DRIED powder, which the GINGER note above establishes is permitted
  // by default — so this exists purely as a rule a stricter family can
  // switch on for themselves, never as something we assume.
  //
  // Bare 'ginger'/'turmeric' DO belong here, and only here: that same note
  // says a bare mention on a packaged label overwhelmingly means the powder.
  // Reading it as the powder is what makes it correct to leave unflagged by
  // default AND correct to catch once someone has opted in.
  { id: 'ginger_turmeric_dried', phrase: "dried ginger/turmeric",
    aliases: ['ginger', 'turmeric', 'ginger powder', 'turmeric powder', 'dried ginger',
              'sonth', 'sunth', 'saunth', 'haldi'],
    category: [], optIn: ['jain'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT },
  // 'asafoetida' is the scientific/Western name; this app's India-focused
  // audience overwhelmingly recognizes 'hing' instead (plainName coverage,
  // 2026-08-16) — same reasoning as vanaspati above, translate toward what
  // the actual audience knows, not toward a more clinical term.
  { id: 'hing_compounded', aliases: ['asafoetida', 'hing', 'compounded hing'],
    aliasPlainNames: { asafoetida: 'hing' },
    category: ['jain', 'gluten_free'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT,
    note: 'Compounded hing is usually cut on a wheat or rice base — the base is the flag carrier for both the Jain hing identity and gluten, not hing itself.' },
  { id: 'mushroom', aliases: ['fungi', 'mushroom extract'],
    category: ['jain'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT },
  // 'sauerkraut'/'achar'/'pickle'/'pickled' added (2026-08-15, build step 7,
  // §3.3 check) — sauerkraut is plain fermented cabbage, no fish-sauce
  // ambiguity the way kimchi has (see the separate `kimchi` tag below), so
  // it belongs here alone, not split across two tags. Achar/pickle are a
  // narrower reading: not the fermentation itself so much as the very high
  // salt a pickling process implies, hence `sodium_trigger` rather than
  // `fermented` on those two specifically.
  // 'xanthan gum'/'gellan gum' added (2026-08-15, resolving build step 7's
  // open question 2 — Parth: "they do count as Jain"). Both are produced
  // by bacterial fermentation, the same production category vinegar
  // already belongs to on this tag. guar/locust bean/acacia gum are NOT
  // fermentation products (plant seed extracts, tree sap) and correctly
  // stay on the plain natural_gums footnote tag instead.
  { id: 'yeast_fermented', aliases: ['yeast extract', 'vinegar', 'idli batter', 'dosa batter', 'soy sauce (fermented)', 'sauerkraut', 'achar', 'pickle', 'pickled', 'xanthan gum', 'gellan gum'],
    aliasAttributes: { 'sauerkraut': ['fermented'], 'achar': ['sodium_trigger'], 'pickle': ['sodium_trigger'], 'pickled': ['sodium_trigger'], 'xanthan gum': ['natural_gum'], 'gellan gum': ['natural_gum'] },
    category: ['jain'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT },
  { id: 'brinjal_figs', aliases: ['eggplant', 'aubergine', 'figs', 'anjeer'],
    category: ['jain'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT },

  // ── Onion/garlic ambiguity tags (shared by Jain + BAPS) ─────────────────
  // Previously 'nong'-only, inherited by jain/baps via extends; now tagged
  // directly onto both, same treatment as onion/garlic above.
  // 'natural flavours' (British spelling) added as its own alias
  // (2026-08-15, build step 4 Commonwealth sweep) — the tag's own `phrase`
  // field already used it, but the alias list only had the American
  // spelling, so a UK/Canadian label printing "Natural Flavours" matched
  // nothing. Third instance of this exact bug (soya, sulphites, now this).
  // `attributes: ['flavour_enhancer']` (2026-08-15, build step 5) — both
  // aliases are "opaque, unnamed source" flavourings, same panel category
  // as MSG/inosinate/guanylate per Pillar 3's section map.
  { id: 'natural_flavors_opaque', phrase: "natural flavours", aliases: ['natural flavors', 'natural flavours', 'spices (unspecified)'],
    attributes: ['flavour_enhancer'],
    category: ['jain', 'baps'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT, gloss: "could be from anything — the label won't say" },
  { id: 'allium_family', aliases: ['chives', 'leeks', 'shallots', 'scallions'],
    category: ['jain', 'baps'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.PLANT },

  // ── Ex-halal tags, recategorised (2026-08-08) ────────────────────────
  // The halal CATEGORY is gone (product decision: this is a vegetarian-first
  // product, and halal had already been withdrawn from every picker on
  // 2026-07-27 — see ask-queue.js). These four tags were its only members,
  // and deleting them with it would have thrown away real ingredient
  // knowledge, so each was rehomed on its own merits rather than dropped:
  //
  //   pork / animal_shortening — plainly animal, so they belong to
  //     vegetarian+vegan on the same footing as lard_tallow.
  //   emulsifier_471_472 — the important one. Mono- and diglycerides are
  //     among the most common ambiguous ingredients in US packaged food and
  //     the label never says plant or animal. POSSIBLY_ANIMAL + vegetarian
  //     means a vegetarian now gets ❓ ("can't say for sure") rather than a
  //     silent ✅. Expect a visible rise in ❓ — that is the point, but it is
  //     also the one change here worth watching after deploy.
  //   alcohol — no vegetarian bearing at all, so it became a FOOTNOTE tag:
  //     mentioned, never deciding. Empty category is what guarantees that.
  { id: 'pork', aliases: ['bacon', 'bacon bits', 'pork gelatin', 'ham'],
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.ANIMAL },
  // ── Four ingredients the app could not see at all (2026-08-12) ───────────
  //
  // §4 wrote glosses for these and §4.1 found they had no tags, so nothing
  // ever matched them: a vegan scanning a product whose only issue was
  // glycerin got a clean ✅. Writing an explanation for something the app
  // cannot detect is decoration.
  //
  // All four are POSSIBLY_ANIMAL — genuinely either source, which is the whole
  // reason they need a "⚠️ Your call" rather than a verdict. They are
  // vegetarian/vegan questions, not allergy ones, so they carry no allergy
  // tier and cannot escalate under §3.2.2.
  //
  // Deliberately NOT aliased to the specific forms that already resolve:
  // "soy lecithin" and "e322" keep mapping to `soy` (a known source is not an
  // ambiguity), and only a BARE "lecithin" — no source named — lands here.
  { id: 'glycerin', phrase: 'glycerin', aliases: ['glycerin', 'glycerine', 'glycerol', 'e422', 'ins 422'],
    aliasPlainNames: { glycerol: 'glycerin', e422: 'glycerin', 'ins 422': 'glycerin' },
    gloss: "a sweet syrup, sometimes made from animal fat",
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.POSSIBLY_ANIMAL },
  // magnesium/calcium stearate are distinct salts, not renamed the same
  // way glycerol/glycerin are the same substance — left unmapped so the
  // spine doesn't misrepresent one specific compound as another.
  { id: 'stearic_acid', phrase: 'stearic acid', aliases: ['stearic acid', 'e570', 'ins 570', 'magnesium stearate', 'calcium stearate'],
    aliasPlainNames: { e570: 'stearic acid', 'ins 570': 'stearic acid' },
    gloss: "a waxy fat, sometimes made from animals",
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.POSSIBLY_ANIMAL },
  // 'soy' is in the category list deliberately, and it is the difference
  // between this being an improvement and a regression. Before this tag
  // existed, 'e322' resolved to `soy` — asserting a source we don't have, but
  // correctly flagging a soy-allergic user. Moving it here without the soy
  // category would have QUIETLY STOPPED warning them, which is the one
  // direction this app must never move.
  //
  // With it, both readings work: a vegetarian gets "⚠️ Your call" (the source
  // is genuinely unknown), and a soy-allergic user gets a hard ❌, because
  // §3.2.2 escalates an ambiguity that lands on a declared allergy. Unsure
  // means skip.
  { id: 'emulsifier_471_472', phrase: "mono- & diglycerides", aliases: ['e471', 'e472', 'ins 471', 'ins 472', 'mono- and diglycerides', 'mono and diglycerides', 'monoglycerides', 'diglycerides'],
    aliasPlainNames: { e471: 'mono- and diglycerides', e472: 'mono- and diglycerides', 'ins 471': 'mono- and diglycerides', 'ins 472': 'mono- and diglycerides' },
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.POSSIBLY_ANIMAL, gloss: "a fat that's sometimes from animals" },
  // AFTER emulsifier_471_472, same reason as lecithin above: TAG_LIST order is
  // concern priority and the first containment match wins, so a bare
  // "emulsifier" sitting higher stole "Emulsifiers (E471)" — discarding the
  // E-number the label actually printed for a tag that says we don't know.
  // Specific always beats unspecified.
  { id: 'emulsifier_unspecified', phrase: 'an unnamed emulsifier', aliases: ['emulsifier', 'emulsifiers', 'emulsifying agent', 'stabiliser (unspecified)'],
    gloss: "an oil-and-water blender the label never names",
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.POSSIBLY_ANIMAL },
  // The "flavor enhancer" numbers (2026-08-10) — often printed together as
  // "621, 627, 631, 635" on Indian snack labels, one line covering all three.
  // OpenFoodFacts' own taxonomy marks E627/E631/E635 vegetarian:maybe,
  // vegan:maybe (verified live, not assumed): they are traditionally
  // extracted from dried fish or meat stock, though commonly fermentation-
  // derived today, and the label never states which. Same shape as
  // emulsifier_471_472 above — genuinely ambiguous, source unstated, so ❓
  // rather than a silent ✅. E621/E622 (plain MSG) are NOT here — OFF marks
  // them vegan/vegetarian:yes with no ambiguity, so they are a neutral
  // footnote fact below, not a vegetarian question.
  // `attributes: ['flavour_enhancer']` (2026-08-15, build step 5) — uniform
  // across every alias, all are the same class of flavour booster.
  { id: 'ribonucleotides', aliases: ['e627', 'disodium guanylate', 'e631', 'disodium inosinate', 'e635', "disodium 5'-ribonucleotide", 'ribonucleotides', 'ins 627', 'ins 631', 'ins 635'],
    aliasPlainNames: {
      e627: 'ribonucleotides', 'disodium guanylate': 'ribonucleotides', e631: 'ribonucleotides',
      'disodium inosinate': 'ribonucleotides', e635: 'ribonucleotides', "disodium 5'-ribonucleotide": 'ribonucleotides',
      'ins 627': 'ribonucleotides', 'ins 631': 'ribonucleotides', 'ins 635': 'ribonucleotides',
    },
    attributes: ['flavour_enhancer'],
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.POSSIBLY_ANIMAL, gloss: "a flavour booster that's sometimes made from fish or meat" },
  { id: 'animal_shortening', aliases: ['shortening (animal)'],
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.ANIMAL },
  // 'kimchi' (2026-08-15, build step 7) — the trap inside the trap §3.3
  // warns about. Kimchi is nominally cabbage, so a first read says "no
  // allergen, no religious concern" — but commercial kimchi is very often
  // made with fish sauce or shrimp paste, and the label frequently doesn't
  // break it out. NOT routed to fish_derivatives (ALLERGY tier, hard ❌,
  // vegStatus ANIMAL) — that would assert kimchi definitely contains fish,
  // which overstates it: plenty of kimchi is genuinely vegan. Same
  // POSSIBLY_ANIMAL pattern as glycerin/stearic_acid/ribonucleotides just
  // above — a ❓, not a false-certain ❌. A vegetarian/vegan/Jain user
  // scanning it correctly gets "can't say for sure," not a clean ✅ (the
  // failure §3.3 exists to stop) and not a wrong hard ❌ either.
  { id: 'kimchi', aliases: ['kimchi'], attributes: ['fermented'],
    category: ['vegetarian', 'vegan'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.POSSIBLY_ANIMAL, gloss: "often made with fish sauce or shrimp paste" },
  // footnoteLabel for the same reason as palm_oil, and it matters more here:
  // "vanilla extract" and "mirin" do not read as alcohol to anyone who isn't
  // already looking for it, and for this audience that is exactly the fact
  // worth surfacing.
  { id: 'alcohol', aliases: ['ethanol', 'vanilla extract', 'wine vinegar', 'mirin', 'rum flavoring', 'beer batter'],
    footnoteLabel: 'alcohol',
    // plainName deliberately NOT set at the tag level (2026-08-16, plainName
    // coverage build) — unlike footnoteLabel (which exists precisely to
    // surface "this is alcohol" regardless of the printed name), the
    // SPINE's job is only to name an ingredient plainly, not to editorialize.
    // Most aliases here (vanilla extract, mirin, wine vinegar...) are
    // already plain English and must read as printed. Only 'ethanol' is
    // genuine chemistry-lab jargon.
    aliasPlainNames: { ethanol: 'alcohol' },
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },

  // ── Dairy-free / Lactose-free ──────────────────────────────────────
  // tier: ALLERGY (profiling audit, 2026-07-24 — was LIFESTYLE). Milk is a
  // recognized major food allergen, same reasoning as egg above. Known,
  // accepted cost: dairy appears in a large share of scans here, so the
  // CALM self-check line ("a quick look at the label never hurts") will now
  // show up far more often than it did for peanut/tree_nut/sesame/soy/
  // shellfish/gluten — a deliberate scope call (both egg AND dairy), not an
  // oversight. Whey/casein was already LIFESTYLE-but-dairy; moved to match.
  // yogurt/yoghurt, butterfat, lactalbumin, lactoglobulin added (2026-08-15,
  // build step 4). 'butterfat' is a single compound word — the existing
  // WORD_GUARDS 'butter' entry requires a word boundary right after
  // "butter", which "butterfat" never has, so it needed its own alias
  // rather than relying on the guarded one. ('mawa' — the same product as
  // khoya, regional name — added to paneer_khoya_curd below instead, next
  // to 'khoya', not here.)
  // 'kefir' added, `aliasAttributes` added (2026-08-15, build step 7 —
  // INGREDIENT_ENGINE_SPEC.md §3.3's "what is it made of" check). Kefir
  // matches no current tag on its own — the exact trap §3.3 exists to
  // stop: a dairy-free user scanning kefir would otherwise get a clean ✅
  // from a plain 'fermented' footnote tag. It's dairy, so it belongs here,
  // not as a new tag. Same reasoning for kefir/yogurt/yoghurt/cultured
  // milk all getting the `fermented` attribute — cheese/cheddar/milk
  // powder forms don't, since they aren't.
  { id: 'milk_solids', aliases: ['milk', 'milk solids', 'skimmed milk powder', 'whole milk powder', 'milk powder', 'cultured milk', 'cheese', 'cheddar', 'cheddar cheese', 'mozzarella', 'milk protein',
              'yogurt', 'yoghurt', 'butterfat', 'lactalbumin', 'lactoglobulin', 'kefir'],
    aliasAttributes: { 'kefir': ['fermented'], 'yogurt': ['fermented'], 'yoghurt': ['fermented'], 'cultured milk': ['fermented'] },
    // lactalbumin/lactoglobulin are the two named milk proteins -- neither
    // says "milk" to a non-technical reader, unlike the rest of this
    // alias set (cheese, yogurt, etc., which are already distinct plain
    // dairy product names left as printed).
    aliasPlainNames: { lactalbumin: 'milk protein', lactoglobulin: 'milk protein' },
    category: ['dairy_free', 'vegan'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL },
  { id: 'lactose', aliases: ['lactose (filler)'],
    category: ['dairy_free', 'vegan'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL },
  // `aliasAttributes` (2026-08-15, build step 5), no tag-level default —
  // 'ghee'/'butter' are `stable_fat` (Pillar 2's cold-pressed/unrefined
  // fat list); 'cream'/'malai' aren't in that framing, just a dairy fat
  // form, so they get no attribute rather than an inaccurate one.
  { id: 'ghee_butter_cream', phrase: "butter or ghee", aliases: ['ghee', 'butter', 'cream', 'malai'],
    aliasAttributes: { 'ghee': ['stable_fat'], 'butter': ['stable_fat'] },
    category: ['dairy_free', 'vegan'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL },
  // 'mawa' added (2026-08-15, build step 4) — the same product as khoya
  // (reduced milk solids), regional name.
  { id: 'paneer_khoya_curd', phrase: "paneer or khoya", aliases: ['paneer', 'khoya', 'mawa', 'curd', 'dahi'],
    category: ['dairy_free', 'vegan'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL },
  { id: 'buttermilk_milk_fat', phrase: "milk fat", aliases: ['buttermilk', 'milk fat'],
    category: ['dairy_free', 'vegan'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL },

  // ── Gluten-free ──────────────────────────────────────────────────────
  // Wheat-species names + 'suji' spelling added (2026-08-15, build step 4).
  // spelt/durum/kamut/emmer/einkorn/farina/bulgur/triticale/graham
  // flour/freekeh are all real wheat products a US/UK label can print with
  // no other wheat word anywhere on it. 'suji' is the same ingredient as
  // the 'sooji' already here, alternate transliteration.
  //
  // 'whole wheat' added as its own alias, `attributes`/`aliasAttributes`/
  // `plainName`/`aliasPlainNames` added (2026-08-15, build step 5) — the
  // §3.2a worked example. Gluten flags identically whichever form
  // matched (category is unchanged, one tag, no split); only the PANEL
  // reading differs. Default `refined_starch` covers maida/sooji/suji/
  // semolina/rava/atta — the dominant real-world case, since packaged
  // Indian snacks overwhelmingly use refined flour. 'whole wheat' is the
  // one alias that means the opposite, so it overrides both the
  // attribute AND the plain-language name; nothing else in this list
  // needed its own plainName yet (deferred to build step 10, alongside
  // the spine resolver that will actually consume it — guessing at every
  // alias's ideal phrasing now, with no renderer to test it against,
  // risks being wrong work redone later).
  { id: 'wheat', aliases: ['atta', 'maida', 'sooji', 'suji', 'semolina', 'rava', 'daliya', 'seitan', 'vermicelli', 'sevai', 'couscous', 'whole wheat',
              'spelt', 'durum', 'kamut', 'emmer', 'einkorn', 'farina', 'bulgur', 'triticale', 'graham flour', 'freekeh'],
    attributes: ['refined_starch'], plainName: 'white flour',
    aliasAttributes: { 'whole wheat': ['whole_grain'] },
    aliasPlainNames: { 'whole wheat': 'whole wheat flour' },
    category: ['gluten_free'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT },
  // `aliasAttributes` (2026-08-15, build step 5) — same shape as wheat.
  // Default `whole_grain` covers bare barley/jau (a whole cereal grain);
  // 'malt'/'malt extract' are sweetening syrups and override to
  // `added_sugar`. 'malt vinegar' and "brewer's yeast" are neither a
  // grain nor a sugar in the way this matters for the panel, so they
  // inherit the tag default rather than getting a third bespoke value —
  // a minor inaccuracy on two rare aliases, not worth a third category
  // for zero real cases seen yet.
  { id: 'barley', aliases: ['jau', 'malt', 'malt extract', 'malt vinegar', "brewer's yeast"],
    attributes: ['whole_grain'],
    aliasAttributes: { 'malt': ['added_sugar'], 'malt extract': ['added_sugar'] },
    category: ['gluten_free'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT },
  { id: 'rye', aliases: ['rye flour'],
    category: ['gluten_free'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT },
  { id: 'wheat_starch', aliases: ['hydrolyzed wheat protein'],
    category: ['gluten_free'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT },
  { id: 'oats_cross_contam', phrase: "oats", aliases: ['oats (uncertified)'],
    category: ['gluten_free'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT },

  // ── Allergy tiers: peanut / tree nut / sesame / soy — zero false negatives
  { id: 'peanut', aliases: ['groundnut', 'arachis oil', 'peanut flour', 'moongphali'],
    // groundnut/moongphali are already-recognised plain names (British
    // English / Hindi), left as printed. arachis is the Latin genus name
    // for peanut -- real jargon.
    aliasPlainNames: { 'arachis oil': 'peanut oil' },
    category: ['peanut'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT },
  // 'tree nut'/'tree nuts' added (found while building the free-text
  // allergy parser, 2026-07-24) — the aliases only ever listed specific
  // nuts; the plain-English CATEGORY name a real person would type
  // ("allergic to tree nuts") had no alias at all and would have silently
  // failed to resolve.
  // pecan/macadamia/brazil nut/filbert/chestnut/pine nut added (2026-08-15,
  // build step 4). 'chestnut' checked against 'other_root_veg's 'water
  // chestnut' alias (§3.2 collision rule) — safe: other_root_veg sits
  // EARLIER in this list (concern priority) and its alias is the two-word
  // phrase "water chestnut", so the literal string "Water Chestnut" always
  // resolves there first; a bare "Chestnuts" only ever reaches this tag.
  { id: 'tree_nut', aliases: ['almond', 'badam', 'cashew', 'kaju', 'pistachio', 'pista', 'walnut', 'akhrot', 'hazelnut', 'marzipan', 'praline', 'tree nut', 'tree nuts',
              'pecan', 'macadamia', 'brazil nut', 'filbert', 'chestnut', 'pine nut'],
    category: ['tree_nut'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT },
  // `aliasAttributes` (2026-08-15, build step 5) — 'gingelly oil' is the
  // same product as sesame oil, second name for it.
  { id: 'sesame', aliases: ['til', 'tahini', 'gingelly oil', 'til ka tel'],
    aliasAttributes: { 'gingelly oil': ['seed_oil'] },
    aliasPlainNames: { 'gingelly oil': 'sesame oil' },
    category: ['sesame'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT },
  // 'soya' (British/Indian spelling), 'tofu', 'tempeh' added (2026-08-15,
  // build step 4) — same bug class as the sulfites ph/f-spelling miss:
  // 'soy' is whole-word matched, so it never caught 'soya'. Real Indian
  // labels print "Soya Chunks", "Soya Flour" routinely.
  //
  // `aliasAttributes` (build step 5) — no single default fits bare 'soy':
  // it covers whole-bean forms, an oil, an emulsifier and a fermented
  // sauce, each needing a different panel reading. Only the forms with a
  // clear single answer are overridden; 'soy protein'/'tvp'/'edamame'/
  // 'soya' (bare) are left unattributed rather than guessed at.
  // 'natto' added (2026-08-15, build step 7, §3.3 check) — same shape as
  // miso/tempeh: fermented soy, matches no other tag, belongs here.
  { id: 'soy', aliases: ['soy lecithin', 'e322', 'soy protein', 'tvp', 'edamame', 'miso', 'tamari', 'soybean oil', 'soy oil',
              'soya', 'tofu', 'tempeh', 'natto'],
    aliasAttributes: {
      'soybean oil': ['seed_oil'], 'soy oil': ['seed_oil'],
      'soy lecithin': ['emulsifier'], 'e322': ['emulsifier'],
      'miso': ['fermented'], 'tempeh': ['fermented'], 'tamari': ['fermented'], 'natto': ['fermented'],
    },
    // plainName coverage (2026-08-16) — only 'e322' needs a translation;
    // every other alias here (tofu, edamame, miso...) is already the
    // plain, specific name a reader would recognize and must stay as
    // printed in the spine, same reasoning as soybean oil's own comment
    // above about not folding specific forms into one generic label.
    aliasPlainNames: { e322: 'soy lecithin' },
    category: ['soy'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT },
  // Shellfish had NO representation at all before (profiling audit,
  // 2026-07-24) — a top-tier allergen with nothing to match on, so "allergic
  // to shrimp" resolved to no tag and silently wrote nothing. It is also
  // animal-derived, so it carries 'vegetarian'/'vegan' too: before this,
  // shrimp/crab in an ingredient list did not even fail the vegetarian call.
  // Placed AFTER `soy` on purpose. TAG_LIST order is concern priority and the
  // first matching tag wins containment, so sitting above `soy` made
  // "Soy Lecithin (E322)" resolve here — throwing away a source the label
  // actually named, and with it the soy-allergy match.
  // 'e322' deliberately NOT listed — it already belongs to `soy`, and an
  // E-number that is in practice always soy or sunflower lecithin (both plant)
  // is not the ambiguous case. Duplicating it here silently stole the alias
  // and would have stopped warning soy-allergic users. Only a BARE "lecithin",
  // with no source named, is genuinely unknown.
  { id: 'lecithin_unspecified', phrase: 'lecithin', aliases: ['lecithin'],
    gloss: "usually from soy, but sometimes from egg",
    category: ['vegetarian', 'vegan', 'soy'], tier: TIERS.RELIGIOUS, vegStatus: VEG_STATUS.POSSIBLY_ANIMAL },
  // 'crayfish' added (2026-08-15, build step 4) — the British/scientific
  // spelling of the 'crawfish' already here; whole-word matching means one
  // never covered the other.
  { id: 'shellfish', aliases: ['shrimp', 'prawn', 'crab', 'lobster', 'crawfish', 'crayfish', 'krill', 'oyster', 'mussel', 'clam', 'scallop', 'squid', 'calamari', 'shellfish extract'],
    category: ['shellfish', 'vegetarian', 'vegan'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL },
  // Sulfites (2026-08-10) — not one of the US "top 9" allergens, but real:
  // FDA requires "Contains: Sulfites" on any label above 10 ppm, because
  // sulfite-sensitive asthmatics can have a genuine reaction. Plant-derived,
  // so no vegetarian/vegan bearing — this is purely about the reaction.
  //
  // DELIBERATELY SCOPED NARROW: this tag alone is enough for anyone who
  // explicitly flags "allergic to sulfites" (resolves through the same
  // personal-rule path as any tag-only restriction — profiles.js needs no
  // CATEGORIES entry for that) and for the "⚠️ I also found" disclosure line
  // any allergy-tier tag already gets. What this does NOT do: appear in
  // category-ask.js's proactive picker (ALLERGY_CATEGORIES) or get its own
  // CATEGORIES entry — that is real, separate, multi-file work (see the egg
  // category's history above), and is intentionally left for later rather
  // than bundled into this pass.
  // BRITISH/COMMONWEALTH SPELLINGS ADDED 2026-08-11, from a live miss. Every
  // -sulf- alias below now has its -sulph- twin. Canadian and UK labels spell
  // it "Sulphites" universally, and this list had only the American form of
  // the WORD — while already carrying 'sulphur dioxide', so the ph/f split was
  // known here and simply not carried through the rest of the entry.
  //
  // The miss: a Walmart Canada cranberry juice (UPC 0681131911122) whose panel
  // reads "Contains: Sulphites" and lists "grape [sulphites]" tagged NOTHING —
  // 0 of 5 ingredients. An FDA/CFIA "Contains:" declaration is the single most
  // deliberate allergen signal a label carries, and we were spelling-blind to
  // it across two countries.
  //
  // Ordering note: findTagByAlias is containment-based, so 'sulphites' also
  // catches the plural inside "sodium metabisulphites"; the specific compound
  // aliases are kept anyway because a label can name the compound without ever
  // printing the bare word.
  // `attributes: ['preservative']` (2026-08-15, build step 5) — uniform
  // across every compound here; every alias on this tag is a sulfite
  // preservative, no split needed.
  // aliasPlainNames maps each E/INS code to its OWN specific compound —
  // not a blanket "sulfites" — same discipline as magnesium/calcium
  // stearate above: these are five genuinely different salts, and a
  // generic label would be less accurate than the printed name it's
  // replacing, not more.
  { id: 'sulfites', aliases: ['sulfites', 'sulphites', 'sulfur dioxide', 'sulphur dioxide', 'e220', 'sodium sulfite', 'sodium sulphite', 'e221', 'sodium bisulfite', 'sodium bisulphite', 'sodium hydrogen sulfite', 'sodium hydrogen sulphite', 'e222', 'sodium metabisulfite', 'sodium metabisulphite', 'e223', 'potassium metabisulfite', 'potassium metabisulphite', 'e224', 'potassium bisulfite', 'potassium bisulphite', 'e228', 'contains sulfites', 'contains sulphites', 'ins 220', 'ins 221', 'ins 222', 'ins 223', 'ins 224', 'ins 228'],
    aliasPlainNames: {
      e220: 'sulfur dioxide', 'ins 220': 'sulfur dioxide',
      e221: 'sodium sulfite', 'ins 221': 'sodium sulfite',
      e222: 'sodium bisulfite', 'ins 222': 'sodium bisulfite',
      e223: 'sodium metabisulfite', 'ins 223': 'sodium metabisulfite',
      e224: 'potassium metabisulfite', 'ins 224': 'potassium metabisulfite',
      e228: 'potassium bisulfite', 'ins 228': 'potassium bisulfite',
    },
    attributes: ['preservative'],
    category: ['sulfites'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT },

  // ── Footnotes: mentioned, never deciding (2026-08-08) ───────────────
  // Every entry here MUST keep `category: []`. That empty array is the whole
  // safety guarantee: a restriction's violatingTags are derived from
  // `category`, so a tag with none can never be forbidden by any profile and
  // can never produce ❌ or ❓. tier FOOTNOTE is only how renderVerdict finds
  // them. Give one of these a category and it silently becomes verdict-
  // bearing — which, on dyes and seed oils, would fire ⚠️ on a large share of
  // US packaged food and destroy the meaning of the symbol.
  //
  // Deliberately NOT here: carmine (E120) and shellac (E904) are dyes/glazes
  // but they are ANIMAL-derived, so they stay real vegetarian violations
  // above. "Is it a dye" does not decide placement; "does it break a diet"
  // does.
  //
  // Seed oils are recorded as fact, with no health claim attached. The
  // evidence on them is contested, and this product does not take a side —
  // it reports what is in the packet and lets the reader decide.
  //
  // `footnoteGroup` exists only so renderVerdict can collapse a run of related
  // hits into one readable phrase — "Red 40, Yellow 5 (artificial colors)"
  // instead of four separate clauses, which is the difference between a line
  // someone reads and a line they skip. It is OPTIONAL: a footnote tag with no
  // group renders as its own bare name, which is the right output whenever the
  // ingredient's name already says what it is (palm oil, vanilla extract).
  // Only add a group when at least two tags would share it.
  //
  // Titanium dioxide sits in 'color' rather than a group of its own because a
  // whitener IS a color additive — the group label is "artificial colors", not
  // "dyes", specifically so it reads true for E171 as well as for Red 40.
  // Each dye's own number-name ("Red 40") is already the recognized common
  // form — printed on labels, used in nutrition-literacy material — so
  // that's the plainName target, not a generic "food dye".
  { id: 'dye_red_40', aliases: ['red 40', 'red no. 40', 'allura red', 'e129', 'fd&c red no. 40'],
    aliasPlainNames: { 'red no. 40': 'Red 40', 'allura red': 'Red 40', e129: 'Red 40', 'fd&c red no. 40': 'Red 40' },
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'color', vegStatus: VEG_STATUS.PLANT },
  { id: 'dye_red_3', aliases: ['red 3', 'red no. 3', 'erythrosine', 'e127', 'fd&c red no. 3'],
    aliasPlainNames: { 'red no. 3': 'Red 3', erythrosine: 'Red 3', e127: 'Red 3', 'fd&c red no. 3': 'Red 3' },
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'color', vegStatus: VEG_STATUS.PLANT },
  { id: 'dye_yellow_5', aliases: ['yellow 5', 'yellow no. 5', 'tartrazine', 'e102', 'fd&c yellow no. 5'],
    aliasPlainNames: { 'yellow no. 5': 'Yellow 5', tartrazine: 'Yellow 5', e102: 'Yellow 5', 'fd&c yellow no. 5': 'Yellow 5' },
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'color', vegStatus: VEG_STATUS.PLANT },
  { id: 'dye_yellow_6', aliases: ['yellow 6', 'yellow no. 6', 'sunset yellow', 'e110', 'fd&c yellow no. 6'],
    aliasPlainNames: { 'yellow no. 6': 'Yellow 6', 'sunset yellow': 'Yellow 6', e110: 'Yellow 6', 'fd&c yellow no. 6': 'Yellow 6' },
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'color', vegStatus: VEG_STATUS.PLANT },
  { id: 'dye_blue_1', aliases: ['blue 1', 'blue no. 1', 'brilliant blue', 'e133', 'fd&c blue no. 1'],
    aliasPlainNames: { 'blue no. 1': 'Blue 1', 'brilliant blue': 'Blue 1', e133: 'Blue 1', 'fd&c blue no. 1': 'Blue 1' },
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'color', vegStatus: VEG_STATUS.PLANT },
  { id: 'dye_blue_2', aliases: ['blue 2', 'blue no. 2', 'indigotine', 'e132'],
    aliasPlainNames: { 'blue no. 2': 'Blue 2', indigotine: 'Blue 2', e132: 'Blue 2' },
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'color', vegStatus: VEG_STATUS.PLANT },
  { id: 'dye_green_3', aliases: ['green 3', 'green no. 3', 'fast green', 'e143'],
    aliasPlainNames: { 'green no. 3': 'Green 3', 'fast green': 'Green 3', e143: 'Green 3' },
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'color', vegStatus: VEG_STATUS.PLANT },
  { id: 'titanium_dioxide', aliases: ['titanium dioxide', 'e171'], plainName: 'titanium dioxide',
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'color', vegStatus: VEG_STATUS.PLANT },
  // Caramel color joins the SAME 'color' group as the synthetic dyes above —
  // it is the literal ingredient name on far more US labels than any single
  // dye, and it earns the group the same way they did (verified against
  // OpenFoodFacts' additive taxonomy, 2026-08-10: both variants are
  // vegan/vegetarian:yes, no religious bearing, purely a color fact).
  // 'e150'/'ins 150' (bare, no sub-letter) added 2026-08-10 after testing
  // against a REAL product: a live Thums Up record's additives_tags returned
  // only ["en:e150", ...] — no a/b/c/d — even though its own ingredient text
  // said "COLOUR (150 d)". OFF does not always pair a sub-variant with its
  // parent the way it does for e322/e322i; sometimes only the bare parent is
  // recorded. "Caramel" unqualified is still caramel color, so it gets the
  // same tag.
  { id: 'caramel_color', aliases: ['caramel color', 'caramel colour', 'e150', 'e150a', 'e150b', 'e150c', 'e150d', 'ins 150', 'ins 150a', 'ins 150b', 'ins 150c', 'ins 150d'],
    aliasPlainNames: {
      e150: 'caramel color', e150a: 'caramel color', e150b: 'caramel color', e150c: 'caramel color', e150d: 'caramel color',
      'ins 150': 'caramel color', 'ins 150a': 'caramel color', 'ins 150b': 'caramel color', 'ins 150c': 'caramel color', 'ins 150d': 'caramel color',
    },
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'color', vegStatus: VEG_STATUS.PLANT },
  // Paprika extract (2026-08-10) — found on a real Kurkure Masala Munch
  // record: additives_tags included "en:e160c", which was resolving to
  // nothing. Joins the SAME group as the synthetic dyes and caramel color —
  // see the renamed group label below for why "artificial color" stopped
  // being an accurate name for that group the moment a natural extract
  // joined it.
  { id: 'paprika_extract', aliases: ['paprika extract', 'e160c', 'ins 160c'], plainName: 'paprika extract',
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'color', vegStatus: VEG_STATUS.PLANT },
  // Phosphoric acid (2026-08-10) — found on a real Thums Up record
  // ("ACIDITY REGULATOR (338)"). Ungrouped, like palm_oil: ordinary acidity
  // regulators (citric, malic, tartaric) are deliberately NOT tracked here as
  // too mundane to be worth a line, but phosphoric acid carries its own
  // distinct public conversation (cola beverages, bone/dental health) the way
  // BHA/BHT do — the same bar that earned BHA/BHT their own group rather than
  // being folded into generic "preservative".
  { id: 'phosphoric_acid', aliases: ['phosphoric acid', 'e338', 'ins 338'], plainName: 'phosphoric acid',
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'seed_oil_canola', aliases: ['canola oil', 'rapeseed oil'],
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'seed_oil', vegStatus: VEG_STATUS.PLANT },
  // NO seed_oil_soybean tag. findTagByAlias does containment matching, so
  // "soybean oil" already resolves to the `soy` ALLERGY tag — and it must
  // keep doing so. A soy-allergic user seeing "soybean oil" filed under a
  // seed-oil footnote instead of their allergy is a false negative on the
  // zero-false-negative tier. The footnote loses; the allergen wins.
  { id: 'seed_oil_sunflower', aliases: ['sunflower oil', 'high oleic sunflower oil'],
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'seed_oil', vegStatus: VEG_STATUS.PLANT },
  { id: 'seed_oil_corn', aliases: ['corn oil'],
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'seed_oil', vegStatus: VEG_STATUS.PLANT },
  { id: 'seed_oil_cottonseed', aliases: ['cottonseed oil'],
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'seed_oil', vegStatus: VEG_STATUS.PLANT },
  { id: 'seed_oil_safflower', aliases: ['safflower oil'],
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'seed_oil', vegStatus: VEG_STATUS.PLANT },
  // NOT in the seed_oil group, and not an oversight: palm oil is pressed from
  // the fruit, not the seed. Filing it under "seed oils" would state something
  // false on a line whose entire claim to attention is that it only reports
  // facts.
  //
  // `footnoteLabel` (2026-08-12) — what to CALL it when the packet doesn't.
  // This tag was ungrouped on the reasoning that its own name already says
  // what it is; a backtest of 345 real Indian products killed that: 30 of them
  // print it as "Edible Vegetable Oil", "Refined Palmolein" or "Edible
  // Vegetable Oil (Palmolein)", and the aside rendered those verbatim — true,
  // and telling the reader nothing. With a label it reads "palm oil (listed as
  // Edible Vegetable Oil)", which names the thing AND keeps the packet's own
  // words so the line stays checkable. Only set it where the alias set is
  // genuinely wider than the common name; a tag whose aliases all say
  // themselves (phosphoric_acid) must not have one, or the aside repeats
  // itself.
  // `attributes: ['palm_oil']` (2026-08-16, build step 10) — found testing
  // the spine builder against this spec's own worked example ("held
  // together with palm oil"): palm oil carried no fat-related attribute at
  // all before this. It correctly does NOT get `seed_oil` (see the comment
  // above — pressed from the fruit, not the seed) and does not fit
  // `stable_fat` either, which this file reserves for oils described as a
  // GOOD stable fat (EVOO, coconut, ghee) — palm oil is the opposite of
  // that framing everywhere else in this spec (its own worked FAT-section
  // example reads "Palm oil in the top 3 — high in saturated fat", the same
  // satfat-driver role ghee/coconut play in the 3b suppression rule). Its
  // own attribute id, not folded into either existing group.
  { id: 'palm_oil', aliases: ['palm oil', 'palm kernel oil', 'palm olein', 'palmolein'],
    footnoteLabel: 'palm oil', attributes: ['palm_oil'], plainName: 'palm oil',
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },

  // Additional footnote groups (2026-08-10), every entry verified against
  // OpenFoodFacts' additive taxonomy before being added — see the module
  // header for why that check matters (E441/gelatin was a real trap).
  //
  // Every numeric alias below also has an 'ins N' twin. FSSAI-regulated labels
  // print "INS 621" as often as "E621" — confirmed against real Indian
  // labelling guidance, not assumed.
  //
  // KNOWN GAP, not solved here: a real Indian label reads "Flavour Enhancer
  // (INS 621, 627, 631)" — ONE prefixed number, then bare ones in the same
  // list. 'ins 621' matches the first; '627' and '631' alone do not, and
  // deliberately cannot: a bare 3-digit number as a whole-word alias would
  // match stray digits anywhere in ingredient text (a weight, a percentage, a
  // UPC fragment) — a false-positive risk this tier does not accept. Catching
  // the rest of a comma list needs the SPLITTER to understand "these numbers
  // share the preceding class word," which is a parsing change, not a
  // dictionary one. Same shape as the combined cross-contamination clause gap
  // elsewhere in this file.
  //
  // Deliberately NOT added, even though they are common: citric acid,
  // ascorbic acid (vitamin C), and the common gums/thickeners (guar, xanthan,
  // locust bean, carrageenan). All are near-universal and low-signal — adding
  // them would turn "🧾 Worth knowing" into wallpaper on most scans, the exact
  // failure mode ALLERGY_SELFCHECK_CALM was retired for (verdict.js).
  //
  // Preservatives — benzoates, sorbate, propionate, and the cured-meat pair
  // (nitrite/nitrate). All confirmed vegan/vegetarian:yes; this is a
  // disclosure, not a religious or allergy concern.
  // Three distinct compounds sharing one tag — each E-number mapped to
  // ITS OWN name, not folded into "sodium benzoate" generically.
  { id: 'sodium_benzoate', aliases: ['sodium benzoate', 'e211', 'benzoic acid', 'e210', 'potassium benzoate', 'e212', 'ins 211', 'ins 210', 'ins 212'],
    aliasPlainNames: {
      e211: 'sodium benzoate', 'ins 211': 'sodium benzoate',
      e210: 'benzoic acid', 'ins 210': 'benzoic acid',
      e212: 'potassium benzoate', 'ins 212': 'potassium benzoate',
    },
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'preservative', vegStatus: VEG_STATUS.PLANT },
  { id: 'potassium_sorbate', aliases: ['potassium sorbate', 'e202', 'ins 202'], plainName: 'potassium sorbate',
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'preservative', vegStatus: VEG_STATUS.PLANT },
  // Natamycin (2026-08-19) — a real gap, not a variant of an existing entry:
  // had zero matches anywhere in this file before now. Live miss: a cheese
  // blend's own label named it explicitly ("NATAMYCIN (NATURAL MOLD
  // INHIBITOR)") and it was invisible to both the watchlist AND
  // panel-facts.js's additive counter (PROCESSING-COUNT only counts tagged
  // ingredients carrying a `preservative`/etc. attribute), so a scan with a
  // real preservative on the label read "0 additives out of 6 ingredients."
  // Fermentation-derived (produced by Streptomyces natalensis), not animal —
  // same disclosure-only vegStatus as every other preservative in this
  // group, per the group comment above.
  { id: 'natamycin', aliases: ['natamycin', 'e235', 'ins 235', 'pimaricin'], plainName: 'natamycin',
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'preservative', vegStatus: VEG_STATUS.PLANT },
  { id: 'calcium_propionate', aliases: ['calcium propionate', 'e282', 'ins 282'], plainName: 'calcium propionate',
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'preservative', vegStatus: VEG_STATUS.PLANT },
  // sodium nitrite and sodium nitrate are different compounds sharing one
  // tag — each E-number mapped to its own name.
  { id: 'sodium_nitrite', aliases: ['sodium nitrite', 'e250', 'sodium nitrate', 'e251', 'ins 250', 'ins 251'],
    aliasPlainNames: { e250: 'sodium nitrite', 'ins 250': 'sodium nitrite', e251: 'sodium nitrate', 'ins 251': 'sodium nitrate' },
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'preservative', vegStatus: VEG_STATUS.PLANT },

  // Antioxidants — kept as their OWN group rather than folded into
  // 'preservative': BHA/BHT carry their own public-health conversation
  // (California Prop 65 lists BHA) distinct from a benzoate or a nitrite, and
  // a reader who recognises "BHA" wants to see it named as itself.
  // BHA/BHT are already the recognized short forms — their own FULL
  // chemical names are more jargon, not less, so those get mapped BACK to
  // the short acronym, same direction as the E-numbers.
  { id: 'bha_bht', aliases: ['bha', 'butylated hydroxyanisole', 'e320', 'bht', 'butylated hydroxytoluene', 'e321', 'ins 320', 'ins 321'],
    aliasPlainNames: {
      'butylated hydroxyanisole': 'BHA', e320: 'BHA', 'ins 320': 'BHA',
      'butylated hydroxytoluene': 'BHT', e321: 'BHT', 'ins 321': 'BHT',
    },
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'antioxidant', vegStatus: VEG_STATUS.PLANT },

  // Artificial sweeteners — the group most likely to matter for "claims vs
  // reality": a "no added sugar" product that's still very sweet usually owes
  // it to one of these.
  // Four distinct sweeteners sharing one tag — each E-number mapped to
  // its own name.
  { id: 'artificial_sweetener', aliases: ['aspartame', 'e951', 'acesulfame potassium', 'acesulfame k', 'e950', 'sucralose', 'e955', 'saccharin', 'e954', 'ins 951', 'ins 950', 'ins 955', 'ins 954'],
    aliasPlainNames: {
      e951: 'aspartame', 'ins 951': 'aspartame',
      'acesulfame k': 'acesulfame potassium', e950: 'acesulfame potassium', 'ins 950': 'acesulfame potassium',
      e955: 'sucralose', 'ins 955': 'sucralose',
      e954: 'saccharin', 'ins 954': 'saccharin',
    },
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'sweetener', vegStatus: VEG_STATUS.PLANT },
  // Stevia (2026-08-10) — found on a real Thums Up record: "SWEETENER (960)"
  // in the ingredient text, additives_tags "en:e960", resolving to nothing.
  // Deliberately its OWN tag id (not folded into artificial_sweetener):
  // steviol glycosides are plant-derived, and calling stevia "artificial"
  // would be exactly the kind of inaccuracy this file has been careful to
  // avoid all day. It joins the SAME render group as aspartame/sucralose —
  // see the renamed group label below.
  { id: 'stevia', aliases: ['stevia', 'steviol glycosides', 'e960', 'ins 960'],
    aliasPlainNames: { 'steviol glycosides': 'stevia', e960: 'stevia', 'ins 960': 'stevia' },
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'sweetener', vegStatus: VEG_STATUS.PLANT },

  // Plain MSG only — E621/E622 carry NO vegetarian ambiguity in OpenFoodFacts'
  // own data (vegan/vegetarian: yes, verified), unlike E627/E631/E635 above,
  // which is why they are split into a separate tag rather than joining the
  // ribonucleotides one. No health claim attached, same posture as seed oils:
  // MSG's evidence base is contested and this product does not take a side.
  // e622/monopotassium glutamate is a genuinely different salt from MSG
  // (potassium, not sodium) — kept distinct, not folded into 'MSG'.
  { id: 'msg', aliases: ['msg', 'monosodium glutamate', 'e621', 'monopotassium glutamate', 'e622', 'ins 621', 'ins 622'],
    aliasPlainNames: {
      'monosodium glutamate': 'MSG', e621: 'MSG', 'ins 621': 'MSG',
      e622: 'monopotassium glutamate', 'ins 622': 'monopotassium glutamate',
    },
    category: [], tier: TIERS.FOOTNOTE, footnoteGroup: 'flavor_enhancer', vegStatus: VEG_STATUS.PLANT },

  // ── Cross-contamination (P1-13) ─────────────────────────────────────
  // Distinct tags, not a property of the allergen tag itself — always
  // surface as ⚠️, never suppressed by any profile or override. For a user
  // whose allergy is stored as a CATEGORY (peanut/tree_nut/sesame/soy/
  // shellfish are, via promoteToCategoryRule), the tag is also in that
  // category's allTriggersForCategory, so "may contain X" becomes a hard ❌ —
  // which is the intended fail-closed behaviour for a real allergy.
  //
  // ALIAS WIDENING (2026-08-10). Real US labels state a shared-facility risk
  // in many forms, and the earlier lists caught only one or two. A miss here
  // is silent on the zero-false-negative tier, so the phrasings are
  // deliberately exhaustive. Why EXACT phrasings and not a bare "nuts": these
  // are exact aliases, and findTagByAlias resolves an exact match (step 1)
  // BEFORE containment (step 2). That ordering is load-bearing — without the
  // full phrase, "made on shared equipment with tree nuts" matched the DIRECT
  // `tree_nut` tag by containment and rendered as "contains tree nuts" (a ❌ on
  // presence), not the ⚠️ shared-facility caution it actually is.
  //
  // Known limit, not solved here: a COMBINED clause ("may contain milk, soy
  // and tree nuts") is one advisory item and exact-matches nothing, so it
  // falls to containment and tags only the first allergen found. Splitting an
  // advisory per-allergen is a splitter change, deferred.
  { id: 'cross_contamination:peanut',
    aliases: ['may contain peanuts', 'may contain traces of peanuts', 'may contain traces of peanut',
              'processed in a facility with peanuts', 'made on shared equipment with peanuts',
              'made in a facility that also processes peanuts', 'manufactured in a facility that also processes peanuts',
              'produced in a facility that also processes peanuts'],
    category: ['peanut'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT, alwaysWarn: true },
  { id: 'cross_contamination:tree_nut',
    aliases: ['may contain tree nuts', 'may contain traces of tree nuts',
              'processed in a facility with tree nuts', 'made on shared equipment with tree nuts',
              'made in a facility that also processes tree nuts', 'manufactured in a facility that also processes tree nuts',
              'produced in a facility that also processes tree nuts'],
    category: ['tree_nut'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT, alwaysWarn: true },
  // Unspecified "nuts" — the label names no specific nut, so it must warn BOTH
  // the peanut and the tree-nut groups. Two categories is the whole point: a
  // peanut-allergic AND a tree-nut-allergic user each get it, via
  // triggersForCategory picking this tag up under both. "processed in a
  // facility with nuts" was MOVED here off cross_contamination:tree_nut, where
  // it silently missed peanut-allergic users entirely.
  { id: 'cross_contamination:nuts_unspecified',
    aliases: ['may contain nuts', 'may contain traces of nuts', 'may contain tree nuts and peanuts',
              'processed in a facility with nuts', 'made on shared equipment with nuts',
              'made in a facility that also processes nuts', 'manufactured in a facility that also processes nuts',
              'produced in a facility that also processes nuts'],
    category: ['peanut', 'tree_nut'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT, alwaysWarn: true },
  { id: 'cross_contamination:sesame',
    aliases: ['may contain sesame', 'may contain traces of sesame', 'processed in a facility with sesame',
              'made on shared equipment with sesame', 'made in a facility that also processes sesame',
              'manufactured in a facility that also processes sesame'],
    category: ['sesame'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT, alwaysWarn: true },
  { id: 'cross_contamination:soy',
    aliases: ['may contain soy', 'may contain traces of soy', 'processed in a facility with soy',
              'made on shared equipment with soy', 'made in a facility that also processes soy',
              'manufactured in a facility that also processes soy'],
    category: ['soy'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT, alwaysWarn: true },
  { id: 'cross_contamination:shellfish',
    aliases: ['may contain shellfish', 'may contain traces of shellfish', 'processed in a facility with shellfish',
              'made on shared equipment with shellfish', 'made in a facility that also processes shellfish',
              'manufactured in a facility that also processes shellfish'],
    category: ['shellfish'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL, alwaysWarn: true },
  // Added alongside the egg/dairy ALLERGY tier reclassification above —
  // "may contain egg"/"may contain milk" is routine on real packaging, same
  // treatment every other allergy already gets.
  { id: 'cross_contamination:egg',
    aliases: ['may contain egg', 'may contain eggs', 'may contain traces of egg',
              'processed in a facility with egg', 'made on shared equipment with egg',
              'made in a facility that also processes egg', 'manufactured in a facility that also processes egg'],
    category: ['eggless'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL, alwaysWarn: true },
  { id: 'cross_contamination:dairy',
    aliases: ['may contain milk', 'may contain dairy', 'may contain traces of milk',
              'processed in a facility with milk', 'made on shared equipment with milk',
              'made in a facility that also processes milk', 'manufactured in a facility that also processes milk'],
    category: ['dairy_free'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.ANIMAL, alwaysWarn: true },
  // Added 2026-08-17, same reasoning as egg/dairy above — a gluten-free user
  // deserves the same shared-equipment caution as any other allergy. Was
  // missing entirely, which mattered once splitCombinedAdvisory (below) started
  // naming wheat as one of the allergens in a combined shared-equipment clause
  // — with no tag to land on, that split would have silently dropped wheat.
  { id: 'cross_contamination:wheat',
    aliases: ['may contain wheat', 'may contain traces of wheat', 'processed in a facility with wheat',
              'made on shared equipment with wheat', 'made in a facility that also processes wheat',
              'manufactured in a facility that also processes wheat'],
    category: ['gluten_free'], tier: TIERS.ALLERGY, vegStatus: VEG_STATUS.PLANT, alwaysWarn: true },

  // ══════════════════════════════════════════════════════════════════════
  // Build step 7 (2026-08-15, INGREDIENT_ENGINE_SPEC.md §3.3) — the
  // "genuinely new" ingredient list. Every one of these was individually
  // run through the three-part check before landing here: (a) any of the
  // nine allergens, or animal-derived? (b) touches onion/garlic/root veg/
  // leafy veg/alcohol/fermentation? (c) sometimes MADE WITH one of those,
  // even when the name doesn't say? All answered no, which is what makes
  // `category: []` (footnote tier, describe-never-decide) correct for
  // every tag below. Where a candidate answered yes, it went onto an
  // EXISTING tag instead, above — see the aliasAttributes additions to
  // milk_solids (kefir), soy (natto), yeast_fermented (sauerkraut/achar/
  // pickle), and the standalone `kimchi` tag, all landed earlier in this
  // file as part of this same build step.
  //
  // Two open questions were flagged here when this block first landed
  // (2026-08-15) and were answered the same day — Parth: "they do count
  // as Jain," for both. Resolved, not left as footnotes:
  //   1. Cassava/tapioca root and its starch (tapioca starch, sabudana,
  //      sago) — merged into other_root_veg above, same root+starch-in-
  //      one-tag shape potato already uses. The standalone tapioca_starch
  //      footnote tag this block originally created is gone; folded in.
  //   2. Xanthan gum and gellan gum — moved onto yeast_fermented above,
  //      alongside vinegar (same bacterial-fermentation production
  //      category). guar/locust bean/acacia gum are not fermentation
  //      products and correctly stayed on natural_gums, below.
  // ══════════════════════════════════════════════════════════════════════

  { id: 'traditional_sugar', phrase: 'jaggery, gur, or misri', aliases: ['jaggery', 'gur', 'khand', 'khandsari', 'misri'],
    attributes: ['added_sugar'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  // `suppressFootnoteRow` (2026-08-21, Parth's call) — corn starch stays
  // TIERS.FOOTNOTE (the tag-shape invariant test requires every tag to
  // carry a real tier, and correctly so: a tierless, empty-category tag
  // is indistinguishable from the "invisible oversight" that invariant
  // exists to catch) but is explicitly opted OUT of the verdict's "🧾 Also
  // in here" row specifically. It was showing up on every scan that had
  // it (live report: "who cares?") — too common/benign to clear the same
  // "worth knowing" bar citric acid and vitamin C were already
  // deliberately left off this tier for (see this file's own header on
  // that pruning). Still feeds the BLOOD SUGAR panel section via
  // `attributes: ['refined_starch']`, untouched — collectFootnotes
  // (verdict-eval.js) is the only reader of this flag.
  { id: 'corn_starch', aliases: ['corn starch', 'cornstarch'],
    attributes: ['refined_starch'], suppressFootnoteRow: true,
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  // Bare "modified starch"/"modified food starch" is deliberately NOT
  // routed to the wheat allergen tag. US/CFIA labelling law requires a
  // wheat-derived modified starch to declare it ("Contains: Wheat") — same
  // reasoning this file already uses for e322 defaulting to soy rather
  // than an unstated source. A label naming wheat separately still catches
  // it via the existing `wheat` tag.
  { id: 'modified_starch', phrase: 'modified starch', aliases: ['modified starch', 'modified food starch'],
    attributes: ['refined_starch'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'maltodextrin', aliases: ['maltodextrin', 'dextrin'],
    attributes: ['refined_starch'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'flattened_puffed_rice', phrase: 'poha or murmura', aliases: ['poha', 'murmura', 'puffed rice'],
    attributes: ['refined_starch'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  // One tag for the whole "added fibre that isn't really fibre" group
  // (Pillar 1) — panel purposes need "an added fibre filler is present,"
  // not which specific one; splitting five near-identical footnote tags
  // would be detail nothing consumes yet.
  // No plainName (2026-08-16, plainName coverage build) — deliberately
  // skipped, not an oversight: unlike kala_namak/vanaspati below, these
  // aliases are five genuinely DIFFERENT specific ingredients ("chicory
  // root", "polydextrose", "inulin"...), not synonyms for one thing. A
  // blanket plainName here would misrepresent an already-plain, already-
  // specific printed name (e.g. "Chicory Root") as the vaguer "a fibre
  // supplement" — the same mistake `alcohol` above was just corrected out
  // of. `phrase` stays a generic FOOTNOTE-aside label on purpose; the spine
  // has different needs.
  // footnoteLabel added to this tag and several below it (2026-08-17,
  // same pass as whole_grains_misc above/below) — a real category-teaching
  // gap, not cosmetic: this tag exists specifically to flag "not real
  // dietary fibre" (Pillar 1), and none of its aliases (isomalto-
  // oligosaccharides, chicory root fiber, inulin...) say that on their own.
  // Without the label, "Also in here: Chicory Root Fiber." states a fact
  // and communicates nothing — the exact failure whole_grains_misc's own
  // comment describes.
  { id: 'pseudo_fibre_filler', phrase: 'a fibre supplement', footnoteLabel: 'a fibre supplement',
    aliases: ['isomalto-oligosaccharides', 'imo', 'polydextrose', 'soluble corn fiber', 'soluble corn fibre', 'chicory root', 'chicory root fiber', 'inulin'],
    attributes: ['pseudo_fibre'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'kala_namak', phrase: 'black salt', footnoteLabel: 'black salt', aliases: ['kala namak', 'black salt'], plainName: 'black salt',
    attributes: ['sodium_trigger'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'chaat_masala', aliases: ['chaat masala'],
    attributes: ['sodium_trigger'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'papad', phrase: 'papad or papadum', aliases: ['papad', 'papadum', 'papad khar'],
    attributes: ['sodium_trigger'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  // One tag for the whole-grain/millet group — quinoa is a pseudocereal,
  // not technically a millet, grouped here anyway since all six get the
  // identical single attribute and identical treatment.
  //
  // `footnoteLabel` (2026-08-17) — same field palm_oil/alcohol already use,
  // reusing the tag's own `phrase` wording rather than inventing new copy.
  // Missing here was a real live bug, not just a stylistic gap: a packet's
  // OWN wording for a compound ingredient ("Quinoa Crisps", "Millet Puffs")
  // told a reader nothing on its own — found live when "Also in here: Quinoa
  // Crisps." landed on someone's screen with no indication that meant
  // "a whole grain" (positive, category-teaching information, the entire
  // point of this footnote tier) rather than an unexplained ingredient name.
  // The category label doesn't replace the packet's wording — footnoteRow
  // renders both ("a whole grain, listed as 'Quinoa Crisps'") — it just puts
  // the meaningful part first.
  { id: 'whole_grains_misc', phrase: 'a whole grain', footnoteLabel: 'a whole grain',
    aliases: ['quinoa', 'brown rice', 'millet', 'bajra', 'jowar', 'ragi'],
    attributes: ['whole_grain'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  // Deliberately NOT merged with kefir/yogurt/miso/tempeh above — this is
  // the bare marketing phrase itself ("Live Active Cultures" as its own
  // printed ingredient line), not a specific dairy/soy food.
  { id: 'live_cultures', phrase: 'live cultures', aliases: ['live active cultures', 'live cultures'],
    attributes: ['fermented'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  // 'vegetable ghee' added here (2026-08-15) — this is the tag build step 1
  // deferred: "vegetable ghee flagged as dairy" was fixed with a WORD_GUARDS
  // exclusion that left it matching NOTHING, on the grounds that this tag
  // didn't exist yet. It exists now.
  // plainName: 'vanaspati', not a more clinical "hydrogenated vegetable
  // oil" — this app's audience (India-focused, per CLAUDE.md) already
  // recognizes the term; unifying 'dalda' (a brand name) and 'vegetable
  // ghee' onto it is the actual gap this closes.
  { id: 'vanaspati', phrase: 'vanaspati', footnoteLabel: 'vanaspati', aliases: ['vanaspati', 'dalda', 'vegetable ghee'], plainName: 'vanaspati',
    attributes: ['trans_fat'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  // No plainName — "interesterified fat" already IS the common name for
  // this process; there's no simpler real-world term to translate it to.
  { id: 'interesterified_fat', aliases: ['interesterified fat', 'esterified oil'],
    attributes: ['trans_fat'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  // footnoteLabel (2026-08-17) — this tag already solved "the packet prints
  // the long chemical name" for the SPINE via aliasPlainNames, but the
  // footnote aside is a separate render path that only reads footnoteLabel,
  // so a packet printing "Polyglycerol Polyricinoleate" still showed that
  // in full here even though the short form was already known. Same gap,
  // same fix, on cmc/ssl/tbhq below.
  { id: 'pgpr', phrase: 'PGPR', footnoteLabel: 'PGPR', aliases: ['pgpr', 'polyglycerol polyricinoleate', 'e476', 'ins 476'],
    aliasPlainNames: { 'polyglycerol polyricinoleate': 'PGPR', e476: 'PGPR', 'ins 476': 'PGPR' },
    attributes: ['emulsifier'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'carrageenan', aliases: ['carrageenan', 'e407', 'ins 407'], plainName: 'carrageenan',
    attributes: ['emulsifier'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  // Per-number mapping, not a generic "polysorbate" fallback — verified
  // against real sources before writing it in (same discipline the
  // gelatin/E441 comment above set for this file): E432=20, E433=80,
  // E434=40, E435=60. Getting a numeric code backwards is worse than not
  // having one at all.
  { id: 'polysorbates', phrase: 'polysorbate',
    aliases: ['polysorbate 80', 'polysorbate 60', 'polysorbate 40', 'polysorbate 20', 'e433', 'e435', 'e434', 'e432'],
    aliasPlainNames: {
      e432: 'polysorbate 20', e433: 'polysorbate 80', e434: 'polysorbate 40', e435: 'polysorbate 60',
    },
    attributes: ['emulsifier'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'cmc', phrase: 'CMC', footnoteLabel: 'CMC', aliases: ['cmc', 'carboxymethylcellulose', 'cellulose gum', 'e466', 'ins 466'],
    aliasPlainNames: { carboxymethylcellulose: 'CMC', e466: 'CMC', 'ins 466': 'CMC' },
    attributes: ['emulsifier'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'ssl', phrase: 'SSL', footnoteLabel: 'SSL', aliases: ['ssl', 'sodium stearoyl lactylate', 'e481', 'ins 481'],
    aliasPlainNames: { 'sodium stearoyl lactylate': 'SSL', e481: 'SSL', 'ins 481': 'SSL' },
    attributes: ['emulsifier'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'hexane_solvent', phrase: 'hexane', aliases: ['hexane'],
    attributes: ['solvent'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'tbhq', phrase: 'TBHQ', footnoteLabel: 'TBHQ', aliases: ['tbhq', 'tertiary butylhydroquinone', 'e319', 'ins 319'],
    aliasPlainNames: { 'tertiary butylhydroquinone': 'TBHQ', e319: 'TBHQ', 'ins 319': 'TBHQ' },
    attributes: ['preservative'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'propyl_gallate', aliases: ['propyl gallate', 'e310', 'ins 310'], plainName: 'propyl gallate',
    attributes: ['preservative'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'potassium_bromate', aliases: ['potassium bromate', 'e924', 'ins 924'], plainName: 'potassium bromate',
    attributes: ['preservative'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  // xanthan gum + gellan gum REMOVED from here (2026-08-15, resolving
  // build step 7's open question 2 — Parth: "they do count as Jain") —
  // both are bacterial-fermentation products, same production category as
  // vinegar, and now live on yeast_fermented below instead. guar/locust
  // bean/acacia/gum arabic stay here: they're plant seed extracts and tree
  // sap, not fermentation products, so the same concern doesn't apply.
  { id: 'natural_gums', phrase: 'a thickening gum', footnoteLabel: 'a thickening gum',
    aliases: ['guar gum', 'locust bean gum', 'acacia gum', 'gum arabic'],
    attributes: ['natural_gum'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'olive_oil', aliases: ['olive oil', 'extra virgin olive oil', 'evoo'],
    // plainName coverage (2026-08-18): "evoo" is a recipe-abbreviation
    // acronym, opaque to anyone not reading food blogs — translate toward
    // the full plain form, the same direction the BHA/BHT mappings run.
    aliasPlainNames: { evoo: 'extra virgin olive oil' },
    attributes: ['stable_fat'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'avocado_oil', aliases: ['avocado oil'],
    attributes: ['stable_fat'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'coconut_oil', aliases: ['coconut oil', 'virgin coconut oil', 'cold-pressed coconut oil'],
    attributes: ['stable_fat'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'flaxseed', aliases: ['flaxseed', 'flax seed', 'linseed'],
    attributes: ['omega3'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
  { id: 'chia', aliases: ['chia', 'chia seeds'],
    attributes: ['omega3'],
    category: [], tier: TIERS.FOOTNOTE, vegStatus: VEG_STATUS.PLANT },
];

// id -> tag lookup, derived from TAG_LIST.
export const TAGS = TAG_LIST.reduce((acc, tag) => {
  acc[tag.id] = tag;
  return acc;
}, {});

// Category definitions: discriminators (the triggers that separate a
// category from its neighbors — drives ask timing, P1-40), minConfirmed
// (how many discriminator hits before the category ask fires), pickerRows
// (cluster→rows table for the picklist ask, P1-41, max 4 rows), variancePoints
// (the tags real families genuinely diverge on — content-team owned,
// BUSINESS_PLAN §4.5; only Jain and BAPS have documented variance points
// today, so the rest are empty rather than invented), and extends (the
// category/categories this one is a strict SUPERSET of — declared once here
// so nothing else has to hand-restate the relationship; see
// allTriggersForCategory below). Vegan extends vegetarian+eggless (a vegan
// is also vegetarian and eggless). Jain and BAPS do NOT extend each other or
// a shared parent — onion/garlic/allium_family/natural_flavors_opaque are
// tagged directly onto both in TAG_LIST instead (2026-07-23: NONG retired
// as a standalone category — see the TAG_LIST comment above 'onion').
export const CATEGORIES = {
  vegetarian: {
    label: 'Vegetarian',
    discriminators: ['gelatin', 'rennet_animal', 'meat_stock', 'fish_derivatives'],
    minConfirmed: 1,
    pickerRows: ['Vegetarian', 'Eggetarian', 'Vegan', 'None — just those ingredients'],
    variancePoints: [],
  },
  eggless: {
    label: 'Eggless',
    discriminators: ['egg'],
    minConfirmed: 1,
    pickerRows: ['Eggetarian', 'Vegan', 'None — just those ingredients'],
    variancePoints: [],
  },
  vegan: {
    label: 'Vegan',
    discriminators: ['milk_solids', 'ghee_butter_cream', 'honey', 'whey_casein'],
    minConfirmed: 2,
    pickerRows: ['Vegan', 'Vegetarian', 'Both', 'None — just those ingredients'],
    variancePoints: [],
    extends: ['vegetarian', 'eggless'],
  },
  jain: {
    label: 'Jain',
    discriminators: ['potato', 'other_root_veg', 'onion', 'garlic', 'mushroom', 'hing_compounded'],
    minConfirmed: 2,
    pickerRows: ['Jain', 'None — just those ingredients'],
    // potato/other_root_veg replace the old single 'root_veg' variance point
    // (Jain migration Phase 1) — families genuinely diverge on these at
    // different strictness thresholds (potato Flexible-only, other roots
    // Moderate+), which is exactly why they needed separate tags.
    //
    // ONION/GARLIC ARE VARIANCE POINTS NOW (2026-08-14, product decision).
    // This list used to end with a note that they were deliberately excluded
    // — "non-negotiable for Jain, unlike BAPS". That is reversed: a Jain user
    // can switch them off, the same as a BAPS user always could. The reason
    // is the one the app applies everywhere else — we describe what a person
    // actually eats rather than what the tradition prescribes — and refusing
    // the switch never made anyone observe the rule, it just made their
    // verdicts wrong for them. Mushroom moves for the same reason.
    //
    // ORDER IS THE FORM'S DISPLAY ORDER (the Jain screen renders this list
    // top to bottom), so it is grouped the way someone reads it, not the way
    // the tags happen to have been added.
    //
    // Four of these carry `category: []` (leafy_veg, multi_seeded,
    // ginger_turmeric_dried — see their entries in TAG_LIST). Being a
    // variance point does NOT flag them by default; it only means the form
    // may offer them. That is deliberate: an existing Jain user's verdicts do
    // not change at all until they tick one.
    variancePoints: [
      'onion', 'garlic',
      'potato',
      'leafy_veg',
      'brinjal_figs',
      'other_root_veg',
      'multi_seeded',
      'yeast_fermented',
      'sprouted_pulses',
      'ginger_turmeric_dried',
      'ginger_turmeric_fresh',
      'mushroom',
      'honey',
    ],
  },
  // No standalone "no onion no garlic" category anymore (product decision
  // 2026-07-23: retired NONG as a user identity — every onion/garlic-
  // avoiding user is Jain or BAPS, never a separate third option). BAPS no
  // longer extends a shared parent; onion/garlic/allium_family/
  // natural_flavors_opaque are tagged directly onto 'jain' and 'baps' in
  // TAG_LIST instead. Onion/garlic ARE variance points here (BAPS's own
  // dietary rules describe them as "flexible: permitted").
  //
  // They are variance points for JAIN too, as of commit 78a4a3b (2026-08-13),
  // which replaced the Jain list and removed the comment that had said the
  // opposite. That became a live finding (B34, 2026-09-16): a Jain user can
  // say "onion is fine for me" and onion then passes on every scan. Confirmed
  // as INTENDED by the product owner on 2026-09-17 — onion stays switchable
  // for Jain. Stated here because this sentence used to claim the reverse and
  // was read as the rule.
  baps: {
    label: 'BAPS Swaminarayan',
    discriminators: ['onion', 'garlic'],
    minConfirmed: 1,
    pickerRows: ['Swaminarayan', 'None — just those ingredients'],
    variancePoints: ['onion', 'garlic'],
  },
  dairy_free: {
    label: 'Dairy-free',
    discriminators: ['milk_solids', 'lactose'],
    minConfirmed: 1,
    pickerRows: ['Dairy-free', 'Lactose-free (certified dairy OK)', 'None — just those ingredients'],
    variancePoints: [],
  },
  gluten_free: {
    label: 'Gluten-free',
    discriminators: ['wheat', 'barley', 'rye'],
    minConfirmed: 1,
    pickerRows: ['Gluten-free', 'None — just those ingredients'],
    variancePoints: [],
  },
  peanut: {
    label: 'Peanut allergy',
    discriminators: ['peanut'],
    minConfirmed: 1,
    pickerRows: ['Peanut allergy', 'None — just this ingredient'],
    variancePoints: [],
  },
  tree_nut: {
    label: 'Tree nut allergy',
    discriminators: ['tree_nut'],
    minConfirmed: 1,
    pickerRows: ['Tree nut allergy', 'None — just this ingredient'],
    variancePoints: [],
  },
  sesame: {
    label: 'Sesame allergy',
    discriminators: ['sesame'],
    minConfirmed: 1,
    pickerRows: ['Sesame allergy', 'None — just this ingredient'],
    variancePoints: [],
  },
  soy: {
    label: 'Soy allergy',
    discriminators: ['soy'],
    minConfirmed: 1,
    pickerRows: ['Soy allergy', 'None — just this ingredient'],
    variancePoints: [],
  },
  shellfish: {
    label: 'Shellfish allergy',
    discriminators: ['shellfish'],
    minConfirmed: 1,
    pickerRows: ['Shellfish allergy', 'None — just this ingredient'],
    variancePoints: [],
  },
  // Registered so the tag isn't orphaned (every findTagByAlias.category must
  // resolve to a real CATEGORIES entry — a consistency check that caught this
  // exact gap on first write). Deliberately NOT added to category-ask.js's
  // ALLERGY_CATEGORIES: this makes "allergic to sulfites" resolve correctly
  // and lets it be removed/managed like any other confirmed category, but the
  // PROACTIVE "hey, want to flag this?" ask on an unconfirmed sulfite hit is
  // separate, larger work, deferred on purpose (2026-08-10).
  sulfites: {
    label: 'Sulfite sensitivity',
    discriminators: ['sulfites'],
    minConfirmed: 1,
    pickerRows: ['Sulfite sensitivity', 'None — just this ingredient'],
    variancePoints: [],
  },
  // A DECLARED egg allergy, as distinct from the `eggless` a diet drags in
  // (2026-07-27). cross_contamination:egg already existed but sat only under
  // `eggless`, so it was reachable by a VEGAN and not by someone who had
  // explicitly said "I'm allergic to egg" — that user got SAFE on a "may
  // contain egg" label while every other declared allergy got a hard no. The
  // same asymmetry peanut/sesame/soy/shellfish were given their own category
  // to fix; egg was simply never given one.
  //
  // `extends` rather than a re-listed trigger set: egg's tags are exactly
  // eggless's, and allTriggersForCategory walks the extends chain, so this
  // cannot drift from TAG_LIST the way a hand-copied list would.
  //
  // Deliberately NOT added to PRIORITY (ask-queue.js): `eggless` already owns
  // the egg-triggered ask, offering Eggetarian/Vegan. This category is a
  // storage-and-enforcement target for an allergy the user DECLARES, not a
  // second ask competing for the same discriminator.
  egg: {
    label: 'Egg allergy',
    extends: ['eggless'],
    discriminators: ['egg'],
    minConfirmed: 1,
    pickerRows: ['Egg allergy', 'None — just this ingredient'],
    variancePoints: [],
  },
};

// ── Free-text category aliases (2026-07-27) ────────────────────────────────
// The words a person actually types for a restriction that NO SINGLE TAG can
// express. "Gluten" spans wheat/barley/rye/wheat_starch/oats_cross_contam;
// "dairy" spans milk_solids/lactose/ghee_butter_cream/paneer_khoya_curd/
// buttermilk_milk_fat. Both resolved to NOTHING in findTagByAlias before this
// (they're category ids, not tag ids or aliases), so "allergic to gluten" —
// one of the eight things commands.js's own copy promises it can flag — wrote
// nothing at all, while TAPPING "Gluten-free" worked. Typed input was
// strictly weaker than tapped input for exactly the multi-tag allergens.
//
// Deliberately an explicit alias list, NOT a match against CATEGORIES' own
// ids: peanut/tree_nut/sesame/soy/shellfish are each a category id AND a tag
// id, and they must keep resolving to the TAG. A category carries its
// matching cross_contamination:* tag too, so confirming one would turn a
// "may contain peanuts" ⚠️ caution into a hard ❌ — a different product
// decision (P1-13) that this has no business making silently.
export const CATEGORY_ALIASES = {
  gluten_free: ['gluten', 'gluten free', 'gluten-free', 'celiac', 'coeliac',
    'celiac disease', 'coeliac disease', 'gluten intolerant', 'gluten intolerance', 'gluten sensitivity'],
  // 'milk' resolves HERE rather than to the milk_solids tag: a milk allergy
  // covers ghee/paneer/butter too, and tapping "Dairy-free" already restricts
  // all of them, so the typed path was the weaker one (a user who typed
  // "allergic to milk" got a ✅ on a ghee-only label). Lactose words are
  // deliberately absent — "lactose intolerant" is the narrower `lactose` tag,
  // which is what the category ask's own "Lactose-free (certified dairy OK)"
  // row writes.
  // The intolerant/intolerance/sensitivity forms mirror gluten_free's
  // (2026-08-19, alias-symmetry audit): "dairy intolerant" previously
  // resolved to NOTHING while "gluten intolerant" worked — same concept,
  // incomplete vocabulary.
  dairy_free: ['dairy', 'dairy free', 'dairy-free', 'dairy products',
    'all dairy', 'milk', 'milk products', 'milk allergy',
    'dairy intolerant', 'dairy intolerance', 'milk intolerant', 'milk intolerance', 'dairy sensitivity'],
};

// EXACT match only, like findTagByExactAlias — the caller has already split
// a clause into individual terms, so containment would only add false
// positives ("gluten free oats" is a product claim, not a declaration).
export function findCategoryByAlias(text) {
  const norm = (text || '').trim().toLowerCase();
  if (!norm) return null;
  for (const [catId, aliases] of Object.entries(CATEGORY_ALIASES)) {
    if (aliases.includes(norm)) return catId;
  }
  return null;
}

// Which category words appear ANYWHERE in a free-form sentence, as whole
// phrases. The exact-match lookup above is for callers that have already split
// a clause into terms; this is for the ones that haven't — notably the Haiku
// edit path, whose prompt only knows TAG ids and so answers "I'm sensitive to
// dairy" with a single arbitrary dairy tag (`whey_casein`, live 2026-07-27),
// leaving milk solids / ghee / paneer / lactose unflagged.
//
// Containment is safe HERE only because of the guard its one caller applies:
// the promotion fires just when a tag the parser ALREADY resolved falls inside
// the named category, so a product claim ("gluten free oats") can't confirm a
// category on its own. Do not use this as a standalone resolver.
// The ONE guarded widening rule, shared by every path that resolves a
// restriction word (2026-07-27). Its two callers had drifted into the same
// bug from opposite directions:
//
//   findCategoryByAlias is EXACT-match; findTagByAlias is fuzzy containment.
//   So any phrasing that isn't a verbatim category alias sails past the
//   category and lands on a narrow tag -- "all milk products" resolved to the
//   milk_solids TAG, leaving ghee/paneer/whey/lactose reading safe. The Haiku
//   paths had the same hole for a different reason (their prompts list tag ids
//   only, so "dairy" came back as an arbitrary member tag).
//
// Given the user's own words and a tag something already resolved to: if the
// words name a category and the tag lives inside it, the category is the
// honest reading. BOTH halves are required -- the tag alone would over-widen
// a deliberate narrow request, and the words alone would let a product claim
// ("gluten free oats") confirm a category.
//
// Returns a category id or null. Callers own the rule-id prefix (that's
// profile-edit.js's convention, which this module deliberately doesn't know).
export function categoryMentionedForTag(text, tag) {
  if (!tag) return null;
  return categoriesMentionedIn(text).find((c) => allTriggersForCategory(c).includes(tag)) || null;
}

function categoriesMentionedIn(text) {
  // Punctuation → spaces, so "dairy," and "(milk)" still match, and pad the
  // ends so a leading/trailing alias has a boundary on both sides. Hyphens
  // survive because 'gluten-free' is itself an alias.
  const norm = ` ${String(text || '').toLowerCase().replace(/[^a-z0-9-]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
  if (norm === '  ') return [];
  return Object.entries(CATEGORY_ALIASES)
    .filter(([, aliases]) => aliases.some((a) => norm.includes(` ${a} `)))
    .map(([catId]) => catId);
}

// The full trigger set for a category — every tag whose `category` array
// includes it. Derived, not hand-maintained, so it can't drift from TAG_LIST.
export function triggersForCategory(categoryId) {
  return TAG_LIST.filter(t => t.category.includes(categoryId)).map(t => t.id);
}

// categoryId plus every ancestor it `extends` (recursively), ancestors first,
// categoryId last, deduped. Walks CATEGORIES' extends graph — the single
// declared source of the "is X a superset of Y" relationship (see the
// CATEGORIES doc comment above). Cycles aren't expected (extends only ever
// points at simpler root categories) but the seen-set guards against one
// anyway rather than infinite-looping on a future data-entry mistake.
export function ancestorsOf(categoryId, seen = new Set()) {
  if (seen.has(categoryId)) return [];
  seen.add(categoryId);
  const cat = CATEGORIES[categoryId];
  const parents = cat?.extends || [];
  const chain = parents.flatMap((p) => ancestorsOf(p, seen));
  return [...chain, categoryId];
}

// Every trigger tag for a category AND everything it extends — e.g. Jain
// inherits NONG's onion/garlic (plus anything else NONG's own triggers cover,
// such as natural_flavors_opaque/allium_family) without those tags needing a
// second, hand-maintained 'jain' entry in their TAG_LIST category array.
export function allTriggersForCategory(categoryId) {
  const tags = ancestorsOf(categoryId).flatMap(triggersForCategory);
  return [...new Set(tags)];
}

// Resolve free text to a tag. Real labels give compound names like
// "Cheddar Cheese (Cultured Milk, Salt, Enzymes)", so exact match alone misses
// almost everything — we also match an alias appearing as a whole word/phrase
// INSIDE the text. That containment match is guarded against the classic
// false positives (plant milks, non-dairy butters/creams, negations) because a
// wrong dictionary tag drives a hard ✅/❌ (P1-82 only caps MODEL tags, not
// dictionary ones), and a wrong safety verdict is the one unacceptable failure.

const RE_ESC = /[.*+?^${}()|[\]\\]/g;
const esc = (s) => s.replace(RE_ESC, '\\$&');

// Aliases prone to homographs → require a clean context to count. Keyed by
// alias; value = words that, immediately before the alias, mean it is NOT
// the tagged sense ("coconut milk", "cocoa butter", "cream of tartar",
// "sweet potato" — the last one added for the potato/other_root_veg split:
// "potato" matches as a whole word inside "sweet potato", but sweet potato
// belongs to the looser other_root_veg threshold, not bare potato's
// stricter one, so it needs the same guard treatment as the dairy cases).
const WORD_GUARDS = {
  milk: { before: ['coconut', 'almond', 'soy', 'soya', 'oat', 'rice', 'cashew', 'hemp', 'macadamia', 'hazelnut', 'pea', 'plant', 'vegan', 'nut', 'breast'], afterOf: [] },
  cream: { before: ['coconut', 'cashew', 'soy', 'oat', 'almond', 'sour'], afterOf: ['tartar', 'wheat'] },
  butter: { before: ['cocoa', 'shea', 'peanut', 'nut', 'almond', 'apple', 'seed', 'sunflower', 'coconut', 'cashew', 'body'], afterOf: [] },
  // "Vegetable ghee" is vanaspati — hydrogenated palm oil, no dairy at all —
  // not a dairy word with a qualifier in front of it, the way "coconut milk"
  // is. Without this guard it matched ghee_butter_cream (ALLERGY tier) and
  // produced a wrong ❌ for a dairy-free/dairy-allergic user on a product
  // that contains no dairy (2026-08-15, spec review finding). Left untagged
  // for now rather than pointed at a trans-fat tag — that tag doesn't exist
  // yet (INGREDIENT_ENGINE_SPEC.md build step 7).
  ghee: { before: ['vegetable'], afterOf: [] },
  // "Beet sugar" is refined sucrose — chemically identical to cane sugar and
  // with none of the root left in it. It appears in a large share of US
  // packaged food, so tagging it as a root vegetable would flag most of the
  // shelf for Jain users. Owner's decision, 2026-09-17: beet sugar does not
  // flag. Beet JUICE and beet POWDER are not excluded — those are the
  // vegetable itself.
  beet: { before: [], after: ['sugar'], afterOf: [] },
  // "Sunflower lecithin" is unambiguously plant, no soy in it at all.
  // lecithin_unspecified carries category ['vegetarian','vegan','soy'] —
  // built for the genuinely-ambiguous bare "lecithin" case (soy or egg,
  // label doesn't say). A named, non-ambiguous source should never resolve
  // there; same reasoning as 'soy lecithin' already being excluded via its
  // own exact alias on the `soy` tag above. Without this guard, a
  // soy-allergic user got a wrong ❌ and a vegetarian got a needless ❓ on
  // an ingredient that is plant-only either way (2026-08-15, spec review
  // finding).
  lecithin: { before: ['sunflower'], afterOf: [] },
  potato: { before: ['sweet'], afterOf: [] },
  // Same guard, extended to the starch/flake aliases added 2026-08-15
  // (build step 5) — without this, "Sweet Potato Starch" matched the
  // unguarded 'potato starch' alias BEFORE the guarded bare 'potato'
  // candidate was ever reached (candidates are checked longest-first),
  // wrongly claiming other_root_veg's ingredient. Caught by the existing
  // "Sweet Potato Starch resolves to other_root_veg" regression test.
  'potato starch': { before: ['sweet'], afterOf: [] },
  'potato flakes': { before: ['sweet'], afterOf: [] },
  'dehydrated potato flakes': { before: ['sweet'], afterOf: [] },
};
// Words right after "<alias>[- ]" that negate the dairy sense ("milk-free").
const NEGATING_SUFFIX = new Set(['free', 'substitute', 'alternative', 'replacer']);
// Words right before the alias that negate presence ("no milk", "without milk").
const NEGATING_PREFIX = new Set(['no', 'without', 'non', 'not', 'sans']);

// B12 (2026-09-17) — a dairy WORD inside a name that declares itself plant-based
// is not dairy.
//
// Live: "Organic Vegan Ricotta-Style Cheese" (tofu-based, the word Vegan
// printed in the ingredient's own name) was flagged animal-derived FOR A VEGAN.
// Also hits "Vegan Cheese", "Plant-Based Cheddar Style Slices", "Dairy-Free
// Cream Cheese", "Vegan Butter". The failure direction is safe — nobody eats
// something they shouldn't — but it makes the app useless in the one aisle
// these users shop in.
//
// WORD_GUARDS already solves the adjacent case ("oat milk", "coconut cream")
// and could not solve this one: it inspects only the word immediately before
// the alias, and on that ingredient that word is "style". Measured, not
// assumed. So this reads the WHOLE name instead.
//
// Scoped to tags carrying the `dairy_free` category, deliberately. This is the
// one direction where a manufacturer's printed claim is load-bearing enough to
// trust: "vegan" on an ingredient name is a legal claim about that ingredient.
// It is NOT extended to allergens like peanut or gluten, where "may contain"
// and shared equipment make the same inference unsafe.
const PLANT_CLAIM_RE = /\b(?:vegan|plant[\s-]?based|dairy[\s-]?free|non[\s-]?dairy)\b/i;

function claimsPlantBased(text) {
  return PLANT_CLAIM_RE.test(text || '');
}

// Is this tag one whose match should defer to a plant claim in the name?
function isDairyTag(tag) {
  return Array.isArray(tag?.category) && tag.category.includes('dairy_free');
}

// Does `alias` appear as a clean whole-word match in `text` (word guards applied)?
function aliasPresent(alias, text) {
  // Optional trailing "s" or "es" so English plurals match (peanuts, eggs,
  // almonds, AND the -o -> -oes plurals a bare "s?" misses entirely —
  // "potato"/"tomato" need "es", found live 2026-08-17 when a Jain user's
  // Kettle chips ("Potatoes...") sailed through ✅ because \bpotatos?\b
  // cannot match "Potatoes" at all: after "potato" the next character is
  // "e", not "s", so even the empty match of `s?` still fails the trailing
  // \b (both "o" and "e" are word characters, no boundary between them).
  const guard = WORD_GUARDS[alias];
  if (!guard) {
    return new RegExp(`\\b${esc(alias)}(?:es|s)?\\b`, 'i').test(text);
  }
  // Capture the word before and the qualifier after each occurrence.
  const re = new RegExp(`(\\b[\\w']+\\b[\\s-]+)?\\b${esc(alias)}(?:es|s)?\\b(?:[\\s-]+(\\w+))?`, 'ig');
  let m;
  while ((m = re.exec(text)) !== null) {
    const before = (m[1] || '').trim().replace(/[-\s]+$/, '').toLowerCase();
    const after = (m[2] || '').toLowerCase();
    if (NEGATING_SUFFIX.has(after)) continue;                 // "milk-free"
    if (guard.after?.includes(after)) continue;               // "beet sugar"
    if (guard.before.includes(before)) continue;              // "coconut milk"
    if (NEGATING_PREFIX.has(before)) continue;                // "no milk"
    if (after === 'of' && guard.afterOf.length) {
      // "cream of tartar" — peek the next word.
      const rest = text.slice(m.index + m[0].length).trim().split(/[\s,.)]/)[0]?.toLowerCase();
      if (guard.afterOf.includes(rest)) continue;
    }
    return true; // a clean dairy occurrence
  }
  return false;
}

// splitCombinedAdvisory (2026-08-17) — the "Known limit, not solved here"
// case documented on the cross_contamination tags above: a shared-equipment
// disclosure naming SEVERAL allergens in one clause ("manufactured on
// equipment that also processes peanut, dairy, soy, sesame, tree nuts, wheat
// and egg") exact-matches none of the single-allergen aliases and falls to
// whole-word containment, which grabs whichever allergen word happens to
// appear earliest in TAG_LIST and tags the WHOLE sentence as if that one
// allergen were a literal ingredient. Found live: the exact sentence above
// mistagged itself as 'egg' — a real ingredient tag with vegStatus ANIMAL —
// and rendered "Has [sentence] (animal-derived)", not the six separate
// shared-equipment cautions it actually states.
//
// Deliberately narrow, not a general-purpose sentence parser: only fires
// when TWO OR MORE distinct allergen words are found together with a
// generic disclosure keyword. A single-allergen disclosure ("may contain
// peanuts") is already handled correctly by the existing exact/containment
// match and is intentionally left alone here — rewriting it through this
// path too would just be a second way to reach the same answer.
//
// Returns each recognized allergen as its own synthetic ingredient name,
// spelled using the EXACT alias text the matching cross_contamination tag
// already carries ("may contain peanuts", "may contain dairy", ...) — so
// each one resolves through findTagByAlias's existing, already-tested EXACT
// match (step 1), not containment. No new alias vocabulary invented here;
// this only recombines what already exists into one item per allergen
// instead of one blob covering all of them. An allergen word with no
// matching tag (there is no `nuts` line here — 'tree nut'/'nuts' both exist,
// this is about words with no home at all) is silently dropped rather than
// guessed at.
const ADVISORY_DISCLOSURE_RE = /\b(facility|equipment|shared|manufactured|processed|produced|contains?)\b/i;
export const ALLERGEN_WORD_TO_ADVISORY = {
  'tree nuts': 'may contain tree nuts', 'tree nut': 'may contain tree nuts',
  peanuts: 'may contain peanuts', peanut: 'may contain peanuts',
  sesame: 'may contain sesame',
  soy: 'may contain soy', soya: 'may contain soy', soybeans: 'may contain soy',
  shellfish: 'may contain shellfish',
  // 2026-08-19 advisory audit (same class as the category/diet audits): the
  // EU family terms and the two-word spelling were MISSED, so a combined
  // line like "may contain crustaceans and peanuts" split to peanuts only —
  // the shellfish half was silently lost.
  crustaceans: 'may contain shellfish', crustacean: 'may contain shellfish',
  molluscs: 'may contain shellfish', mollusc: 'may contain shellfish',
  'shell fish': 'may contain shellfish',
  egg: 'may contain egg', eggs: 'may contain egg',
  dairy: 'may contain dairy', milk: 'may contain milk',
  wheat: 'may contain wheat',
  nuts: 'may contain nuts',
};
// Longest phrase first so "tree nuts" claims its words before the bare
// "nuts" entry can.
const ALLERGEN_WORDS_BY_LENGTH = Object.keys(ALLERGEN_WORD_TO_ADVISORY).sort((a, b) => b.length - a.length);

// An allergy paragraph often states BOTH what the line does touch and what it
// explicitly does NOT. Amy's Kitchen prints both in consecutive sentences
// (tests/fixtures/photos/IMG_6044.JPG, verbatim):
//
//   "This product is made in a facility that processes foods containing wheat,
//    milk, soy, tree nuts, sesame and other seeds (including sunflower seeds).
//    Amy's Kitchen does not use any peanuts, fish, shellfish or eggs."
//
// Scanning that whole paragraph for allergen WORDS tags peanut, shellfish and
// egg off the sentence that exists to rule them out — turning a correct "fits
// your rules" into a wrong "better skip this" for a peanut-allergic user, on a
// label that says the opposite in plain English. Verified live before this
// existed: retagAgainstWatchlist on the paragraph returned all eight tags.
//
// So clauses are dropped per SENTENCE, and only on an explicit exclusion with
// no disclosure wording of its own. The asymmetry is deliberate and is the
// whole safety argument: keeping a sentence we should have dropped costs a
// false alarm, dropping one we should have kept costs a missed allergen. A
// sentence that does both ("...processes tree nuts but does not use peanuts")
// is therefore KEPT whole and over-tags, rather than being split further by
// guesswork.
const EXCLUSION_CLAUSE_RE = new RegExp(
  '\\b(?:'
  + "(?:does|do|did)\\s+n(?:o|')?t\\s+(?:use|contain|process|handle|add)"
  + '|never\\s+(?:uses?|contains?|processes|handles)'
  + '|free\\s+(?:from|of)'
  + '|contains\\s+no'
  + '|no\\s+(?:peanuts?|tree\\s+nuts?|nuts?|sesame|soy|soya|dairy|milk|eggs?|fish|shellfish|wheat|gluten)'
  + ')\\b',
  'i'
);

// Wording that makes a sentence a POSITIVE disclosure. Its presence vetoes the
// exclusion test above, so a mixed sentence stays in.
const DISCLOSURE_CLAUSE_RE = /\b(?:may\s+contain|facility|equipment|shared\s+line|also\s+processes|processed\s+(?:in|on)|manufactured\s+(?:in|on)|made\s+(?:in|on))\b/i;

/**
 * Drop sentences that exist to EXCLUDE an allergen, so their allergen names
 * are not read as a warning. Returns the surviving text (possibly empty).
 * Exported for testing — the tagging path reaches it via splitCombinedAdvisory.
 */
export function stripExclusionClauses(text) {
  const raw = String(text || '');
  if (!raw.trim()) return '';
  return raw
    .split(/(?<=[.;])\s+/)
    .filter((sentence) => !(EXCLUSION_CLAUSE_RE.test(sentence) && !DISCLOSURE_CLAUSE_RE.test(sentence)))
    .join(' ')
    .trim();
}

// True when `text` is nothing but exclusion sentences ("Contains no
// peanuts.", "Amy's Kitchen does not use any peanuts or eggs.") — it names
// allergens only to rule them out, so NOTHING in it may be tagged. Without
// this the ordinary containment match read "Contains no peanuts" as peanut
// (a false ❌), on both the ingredient-list and the Contains-field paths.
export function isExclusionOnly(text) {
  const raw = String(text || '');
  return !!raw.trim() && !stripExclusionClauses(raw);
}

export function splitCombinedAdvisory(name) {
  const text = String(name || '');
  if (!text.trim() || !ADVISORY_DISCLOSURE_RE.test(text)) return null;
  // Exclusion sentences first — see stripExclusionClauses above for the
  // Amy's Kitchen paragraph that made this necessary.
  const kept = stripExclusionClauses(text);
  if (!kept) return null;
  const lower = kept.toLowerCase();
  const claimed = new Set(); // character positions already spoken for, so "tree nuts" blocks its own "nuts"
  const found = [];
  for (const word of ALLERGEN_WORDS_BY_LENGTH) {
    const re = new RegExp(`\\b${word}\\b`, 'gi');
    let m;
    while ((m = re.exec(lower)) !== null) {
      const span = `${m.index}-${m.index + word.length}`;
      if ([...claimed].some((c) => {
        const [cs, ce] = c.split('-').map(Number);
        return m.index < ce && m.index + word.length > cs;
      })) continue;
      claimed.add(span);
      const advisory = ALLERGEN_WORD_TO_ADVISORY[word];
      if (!found.includes(advisory)) found.push(advisory);
    }
  }
  return found.length >= 2 ? found : null;
}

// ── Allergen STATEMENTS, read one sentence at a time (2026-09-24) ─────────
// A label's allergen paragraph mixes two statements that mean opposite
// things, and until now they were read as one:
//
//   DECLARATION  "Contains: milk, soy."            — it IS in there.
//   PRECAUTION   "May contain peanuts." / "Made in a facility that also
//                handles peanuts." / "Traces of sesame." — it MIGHT be.
//
// Two live failures, both found probing real wordings for the "may contain"
// warn-only setting (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md):
//
//   1. A DECLARATION was tagged as a precaution. splitCombinedAdvisory's
//      disclosure test includes the word "contains", so "Contains: milk, soy"
//      came back as cross_contamination:dairy + cross_contamination:soy. Harmless
//      while a declared allergy blocked both kinds; with warn-only it turned a
//      soy-allergic user's "Contains: soy" into ✅. The same happened INSIDE an
//      ingredient: "Milk chocolate (contains soy lecithin)".
//   2. A PRECAUTION in any wording outside the few exact aliases fell to
//      containment and was tagged as the allergen ITSELF — "Made in a
//      facility that handles peanuts" read as "has peanuts" — or matched
//      nothing at all ("May contain traces of gluten", "…crustaceans").
//
// So: split into sentences, drop exclusion sentences (stripExclusionClauses),
// and classify each surviving sentence by its WORDING, not by which allergen
// words appear. A precaution names allergens that get their
// cross_contamination tag; a declaration names allergens that get their real
// tag. A sentence that is neither is left alone, and if NO sentence
// qualifies this returns null so the ordinary per-ingredient path runs
// exactly as before — "Milk chocolate (contains soy lecithin)" is an
// ingredient that mentions "contains", not a declaration, and is tagged as
// milk + soy the ordinary way.
//
// Names keep the label's own word ("may contain crustaceans", "gluten"), so
// the verdict quotes what was printed; the TAG carries meaning.

// Precaution wording. Deliberately does NOT include a bare "packed in" /
// "processed with": "Sardines (packed in soybean oil)" and "cocoa (processed
// with alkali)" are ingredients, not warnings.
const PRECAUTION_RE = new RegExp(
  '\\b(?:'
  + 'may\\s+(?:also\\s+)?contain'
  + '|traces?\\s+of'
  + '|may\\s+be\\s+present'
  + '|facility|factory|premises|equipment'
  + '|(?:shared|same|production)\\s+line'
  + '|(?:a|the)\\s+line\\s+(?:that|which|where)'
  + '|(?:plant|site)\\s+(?:that|which|where)'
  + '|not\\s+suitable\\s+for\\b[^.;]*\\ballerg'
  + ')',
  'i'
);

// A declaration OPENS its sentence: "Contains: …", "Contains …",
// "Allergens: …", "Allergen information: contains …". Not "contains 2% or
// less of" (an ingredient-list header) and not "contains no …" (an
// exclusion, already dropped above).
const DECLARATION_RE = /^\W*(?:allerg(?:en|ens|y)\s*(?:information|info|advice|statement)?\s*[:\-–]\s*)?(?:contains?\b(?!\s+(?:no|less|\d))\s*[:\-–]?|allergens?\s*[:\-–])\s*/i;

// word → { advisory: the cross_contamination tag a precaution maps to,
//          direct: the tag a declaration maps to (null = resolve normally) }.
// Longest first at use, so "tree nuts" claims its words before "nuts".
const ALLERGEN_STATEMENT_WORDS = (() => {
  const w = {};
  const add = (words, advisory, direct = null) => { for (const x of words) w[x] = { advisory, direct }; };
  add(['peanuts', 'peanut', 'groundnuts', 'groundnut', 'arachis'], 'cross_contamination:peanut', 'peanut');
  add(['tree nuts', 'tree nut', 'almonds', 'almond', 'cashews', 'cashew', 'hazelnuts', 'hazelnut',
    'walnuts', 'walnut', 'pistachios', 'pistachio', 'pecans', 'pecan', 'brazil nuts', 'brazil nut',
    'macadamias', 'macadamia', 'pine nuts'], 'cross_contamination:tree_nut', 'tree_nut');
  // An unnamed "nuts": a precaution warns BOTH nut groups (nuts_unspecified);
  // a declaration means tree nuts (labels declare peanuts separately).
  add(['nuts', 'nut'], 'cross_contamination:nuts_unspecified', 'tree_nut');
  add(['sesame seeds', 'sesame seed', 'sesame'], 'cross_contamination:sesame', 'sesame');
  add(['soybeans', 'soybean', 'soya', 'soy'], 'cross_contamination:soy', 'soy');
  add(['shellfish', 'shell fish', 'crustaceans', 'crustacean', 'molluscs', 'mollusc', 'mollusks',
    'mollusk', 'shrimp', 'prawns', 'prawn', 'crab', 'lobster'], 'cross_contamination:shellfish', 'shellfish');
  add(['eggs', 'egg'], 'cross_contamination:egg', 'egg');
  add(['milk products', 'milk solids', 'milk', 'dairy', 'lactose'], 'cross_contamination:dairy', 'milk_solids');
  // Gluten-bearing cereals: the one precaution tag gluten_free has is
  // cross_contamination:wheat; a declared "gluten" is carried by the wheat
  // tag, which is what makes it a gluten_free ❌.
  add(['wheat', 'gluten', 'barley', 'rye', 'spelt'], 'cross_contamination:wheat', 'wheat');
  return w;
})();
const STATEMENT_WORDS_BY_LENGTH = Object.keys(ALLERGEN_STATEMENT_WORDS).sort((a, b) => b.length - a.length);

// Every allergen word in `sentence`, in order of appearance, longest phrase
// winning its span. Returns the words (lowercase).
// "May contain nut shell fragments" / "…pit fragments" is a warning about
// hard bits, not an allergen — blanked out before any word is matched (an
// existing fixture: MANUFACTURED ON EQUIPMENT … MAY CONTAIN NUT SHELL
// FRAGMENTS must not add a "may contain nuts").
const NOT_AN_ALLERGEN_RE = /\b(?:nut\s*shells?|shells?|pits?|stones?)\s+(?:fragments?|pieces?)\b/gi;

function allergenWordsIn(sentence) {
  const lower = sentence.toLowerCase().replace(NOT_AN_ALLERGEN_RE, (m) => ' '.repeat(m.length));
  const hits = [];
  const claimed = [];
  for (const word of STATEMENT_WORDS_BY_LENGTH) {
    const re = new RegExp(`\\b${word.replace(/ /g, '\\s+')}\\b`, 'gi');
    let m;
    while ((m = re.exec(lower)) !== null) {
      const start = m.index; const end = start + m[0].length;
      if (claimed.some(([s, e]) => start < e && end > s)) continue;
      claimed.push([start, end]);
      hits.push({ word, at: start });
    }
  }
  return hits.sort((a, b) => a.at - b.at).map((h) => h.word);
}

/**
 * readAllergenStatement(text) → [{ name, tag, kind: 'precaution'|'declaration' }] | null
 *
 * null when `text` holds no allergen statement at all — the caller tags it
 * the ordinary way. One entry per distinct tag.
 */
export function readAllergenStatement(text) {
  const raw = String(text || '');
  if (!raw.trim()) return null;
  const kept = stripExclusionClauses(raw);
  if (!kept) return null;
  const out = [];
  const seen = new Set();
  let qualified = false;
  for (const sentence of kept.split(/(?<=[.;])\s+|[.;]\s*$/).map((x) => x.trim()).filter(Boolean)) {
    let kind = null;
    let body = sentence;
    if (PRECAUTION_RE.test(sentence)) kind = 'precaution';
    else {
      const d = sentence.match(DECLARATION_RE);
      if (d) { kind = 'declaration'; body = sentence.slice(d[0].length); }
    }
    if (!kind) continue;
    const words = allergenWordsIn(body);
    if (!words.length) continue;
    qualified = true;
    for (const word of words) {
      const entry = ALLERGEN_STATEMENT_WORDS[word];
      const tag = kind === 'precaution' ? entry.advisory : (entry.direct || findTagByAlias(word)?.id);
      if (!tag || !TAGS[tag] || seen.has(tag)) continue;
      seen.add(tag);
      // A declaration is named by the word alone ("soy") so the verdict reads
      // "Has soy", not "Has contains soy"; a precaution keeps its "may
      // contain" so it's never read as an ingredient.
      out.push({ name: kind === 'precaution' ? `may contain ${word}` : word, tag, kind });
    }
  }
  return qualified && out.length ? out : null;
}

// EXACT match only (id or alias, case-insensitive) — no whole-word
// containment. Deliberately stricter than findTagByAlias(): safe to use for
// interpreting a short standalone PHRASE out of context (e.g. "onion" as
// the entire subject of a typed question), where containment's "is this
// substring anywhere in a longer string" logic would false-positive on
// something like "onion the same as garlic" and misread a comparison
// question as a bare "is onion safe" one. findTagByAlias itself starts with
// this exact check before falling through to containment; this just stops
// there instead of falling through.
export function findTagByExactAlias(text) {
  const norm = (text || '').trim().toLowerCase();
  if (!norm) return null;
  return TAG_LIST.find(
    (t) => t.id.toLowerCase() === norm || t.aliases.some((a) => a.toLowerCase() === norm)
  ) || null;
}

export function findTagByAlias(text) {
  const norm = (text || '').trim().toLowerCase();
  if (!norm) return null;

  // 1. Exact match (id or alias) — fast, unambiguous.
  const exact = TAG_LIST.find(
    (t) => t.id.toLowerCase() === norm || t.aliases.some((a) => a.toLowerCase() === norm)
  );
  if (exact) return exact;

  // 2. Whole-word containment inside a compound name. The tag id is included as
  //    a candidate (many ids are real words: onion, wheat, peanut, honey);
  //    snake_case ids simply never whole-word-match normal text. Longest
  //    candidate first so "cheddar cheese" beats "cheese", and the first
  //    matching tag (TAG_LIST order = concern priority) wins.
  const plantClaim = claimsPlantBased(norm);
  for (const t of TAG_LIST) {
    // B12 — skip dairy tags entirely when the name declares itself plant-based.
    if (plantClaim && isDairyTag(t)) continue;
    const candidates = [t.id, ...t.aliases].sort((a, b) => b.length - a.length);
    for (const c of candidates) {
      if (aliasPresent(c.toLowerCase(), norm)) return t;
    }
  }
  return null;
}

// EVERY tag present in `text`, not just the first (2026-08-09).
//
// findTagByAlias answers "what is this ingredient?" and stops at the first
// match, which is right when the input is one ingredient. This answers a
// different question: "what concerning things does this whole label mention?"
// — and the whole point is completeness, so it cannot stop early.
//
// It exists for the split-verification check in ingredient-tagging.js: run it
// over the RAW label and over the split items, and anything present in the
// first but missing from the second was destroyed by the splitter. That is an
// outcome check rather than a rules check, which is what makes it useful — it
// catches split bugs nobody anticipated, including ones in rules not yet
// written.
//
// Deliberately reuses aliasPresent, so the same word guards apply: "coconut
// milk" and "milk-free" don't count as milk here either. A checker with looser
// matching than the tagger would report phantom drops on every scan and train
// everyone to ignore it.
export function findAllTagsByAlias(text) {
  const norm = (text || '').trim().toLowerCase();
  if (!norm) return [];
  const found = [];
  // B12 — same plant-claim rule as findTagByAlias. This checker's own comment
  // requires it: "A checker with looser matching than the tagger would report
  // phantom drops on every scan and train everyone to ignore it."
  const plantClaim = claimsPlantBased(norm);
  for (const t of TAG_LIST) {
    if (plantClaim && isDairyTag(t)) continue;
    const candidates = [t.id, ...t.aliases];
    if (candidates.some((c) => aliasPresent(c.toLowerCase(), norm))) found.push(t.id);
  }
  return found;
}

// TAG_LABELS — the ONE human name for a tag, for every surface.
//
// B47 (2026-09-17): the WhatsApp rule picker printed raw ids —
// "Brinjal figs", "Ginger turmeric fresh", "Yeast fermented" — because
// ruleLabel humanized a tag with `id.replace(/_/g, ' ')` and nothing else,
// while THREE other label tables sat unused (select-form's SCREEN3_LABELS,
// variance-ask's own map, and the `phrase` field here). The same rule had
// four names depending on where you saw it; "Brinjal figs" reads as one food
// and is two.
//
// It lives in watchlist.js because this is where tags are defined and this
// file imports nothing from the display layer — select-form.js and
// profile-view.js both already import from here, so neither direction cycles.
//
// Written to survive WhatsApp's 24-CHARACTER row cap before the parenthesis:
// a row is cut at 24, so everything before " (" must be distinct and readable
// on its own. `screen3Label` shows the full string; the picker shows the head.
export const TAG_LABELS = {
  onion: 'Onion',
  garlic: 'Garlic',
  potato: 'Potato',
  leafy_veg: 'Leafy veg (spinach, methi, coriander, mint, cabbage, kale)',
  brinjal_figs: 'Brinjal & figs',
  other_root_veg: 'Root vegetables (carrot, beetroot, radish, yam, taro…)',
  multi_seeded: 'Multi-seeded fruit (tomato, cucumber, okra, capsicum…)',
  yeast_fermented: 'Yeast & fermented (vinegar, idli/dosa, soy sauce)',
  sprouted_pulses: 'Sprouted pulses',
  ginger_turmeric_dried: 'Ginger / turmeric powder (dried only)',
  ginger_turmeric_fresh: 'Fresh ginger / turmeric root',
  mushroom: 'Mushrooms / fungi',
  honey: 'Honey',
};

// The head of a label — what a 24-char WhatsApp row can actually show.
//
// The full string is the FORM's copy and is not touched: shortening
// "Fresh ginger / turmeric root" in the table to fit a row would have changed
// the web form's wording to satisfy a different surface's limit (a test caught
// exactly that). The cap belongs here instead.
//
// Two steps: drop the parenthetical, then — if still too long — cut on a word
// boundary rather than mid-word. Generic, so a label added later cannot
// reintroduce the problem.
const ROW_CAP = 24;
export function tagLabelShort(id) {
  const full = TAG_LABELS[id];
  if (!full) return null;
  const head = (full.split(' (')[0] || full).trim() || full;
  if (head.length <= ROW_CAP) return head;
  const cut = head.slice(0, ROW_CAP);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : cut).replace(/[\s/,&-]+$/, '');
}
