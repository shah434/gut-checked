# Ingredient Evaluation Engine — Specification

**Status:** In progress — Cleanup (below) and build steps 1–13, 8a (plus both follow-ups) shipped, steps 10–13 all WIRED LIVE, plus a same-day step 13 follow-up (`SUGAR-NO-FIBRE`'s Btw bar) that brought the measured RED/MAYBE rate to 14.3%, under the original 15% ship-gate for the first time. **Step 14's first slice is also WIRED LIVE** — a typed ingredient question that gets tagged now reaches the same code-computed engine an image scan does; the legacy prose-correction path itself is untouched and remains the real fallback (see retrospective below). **Deployed to staging 2026-08-16 and exercised with real traffic** (two image scans, branch A and B, both `engine=new`, no errors — see staging log excerpt in that day's session) — not yet deployed to `main`/prod. Things flagged as owed: 8a's live-OFF-record verification (`it.todo`s in `tests/contains-statement-live-verification.test.js`); step 10's own gap (`plainName` coverage — 55 of 125 tags shipped 2026-08-16/18 across four passes, see that section for scope and what's left); `coverage.insufficient` fully shipped 2026-08-16, both halves, plus the second-photo combine follow-up (see those sections); step 11's swap-button/GREEN-Btw edge case RESOLVED 2026-08-19 (`swapButtonApplies` now reads `swapNutrient` — see that section); step 14's remaining scope RESOLVED 2026-08-19 (a tagging-empty text question gets one more lookup, then the label-ask; the legacy prose-correction block is deleted — see that section); **Step 15 SHIPPED**, 2026-08-16 — a labeled pasted list ("Ingredients: sugar, salt...") is now tagged and evaluated purely in code, zero Claude calls. **Step 15b SHIPPED same day** — a bare product-NAME text question ("can I eat Oreo?") now resolves via real OFF/USDA lookup and the code-computed engine, same as branch B, instead of Claude's unverified training-data memory (see retrospective below); `classify.js`'s `extractFoodText` and `RE_FOOD_INTENT` also widened to catch more "can I eat X" phrasings. **Step 15c SHIPPED same day** — a bare brand-name miss ("Oreo") now offers a real disambiguation picker (`product_pick` pending, verified real distinct products) instead of guessing or falling to Claude's memory. **Small-items follow-up, 2026-08-16:** three of the deliberately-deferred gaps below are now shipped — `position`/`bucket` wired through `retagAgainstWatchlist` and its structured-source callers (so panel-facts' position-aware facts can actually fire), `antioxidant` bridged into panel-facts as its own attribute (not folded into `preservative`), and step 15c's own candidate-loops-back limitation fixed (an exact-match gate in `lookupIngredientsByName`, verified live). Two more were deliberately NOT touched — see their own sections for why: `fibreCarbRatio()` staying unconsumed by the sugar quadrant (swapping it in would silently invalidate step 13's measured 14.3% Btw firing rate without a re-measurement pass). Step 11's swap-button/GREEN-Btw decoupling WAS resolved 2026-08-19 — see its section. Blur-detection remains genuinely out of scope — real new Workers infrastructure, not a small fix.
**Supersedes:** `ingredient_evaluation_engine_revised.md`
**Purpose:** Deterministic product description engine for ingredient-label and nutrition scans.

---

## 0. What this engine does and doesn't do

**Two separate answers, never combined into one.**

| | Safety | Panel facts |
|---|---|---|
| Question | Does this break a rule you set? | What's in this, and what does the label say? |
| Who decides | The user | A published standard |
| Output | ❌ / ❓ / ✅ | Descriptive lines |
| Shown | The verdict message | Explain more |
| Built? | Yes — `watchlist.js`, `verdict-eval.js` | Partly |

**Rules that hold everywhere in this document:**

1. **The verdict comes from the user's profile only.** Nothing in Pillars 1–3 changes ❌ / ❓ / ✅.
2. **Panel facts are description, not judgement.** No overall grade, no product score.
3. **Everything is per 100g** (per 100ml for drinks, at half the threshold). Serving sizes in our source data are frequently wrong — one live record declares a 3g serving.
4. **A positive fact is only stated when the field is actually there.** A missing field is silence, never a pass.
5. **A positive fact is suppressed when its ingredient breaks the profile.** No "omega-3: walnuts" to someone with a nut allergy.
6. **Say the number, not the judgement.** "Canola oil is the 3rd ingredient" — not "high-risk refined seed oil."
7. **If we can't point at a source for a number, it doesn't ship.** This is not only intellectual hygiene. Because the sugar cutoff is FSSAI's and the fibre cutoff is EU 1924/2006, *"high sugar"* is a standards body's judgement that we are reporting — not our opinion about someone's product. Sourcing is what turns an opinion into a citation.
8. **A fact without `evidence` doesn't ship.** Every fact is a public statement about a named product. If a rule can't say what it read and what it compared it to, it isn't ready.

## 0.1 What this engine does not do

Written here so that no marketing claim can outrun it:

- It **cannot** read a smudged, cropped, angled or partially visible label.
- It **cannot** know that a recipe changed after our data was captured.
- It **cannot** detect contamination the manufacturer never declared.
- It **may** be working from crowd-sourced data (Open Food Facts) that is wrong. Where the ingredients did not come from a label, the message says so on its face — that is what `weakSource` is for, and it must stay visible to the user, not just present in the JSON.
- It is **not** medical, dietary or nutritional advice.

**The allergy self-check is non-negotiable.** `ALLERGY_SELFCHECK` appears on **any** verdict touching an allergy-tier tag, including a ✅. Only its prominence varies — promoted into the body on ❌ / ❓, calm footer on ✅. No rewrite of the verdict path may remove it.

---

## 1. Logic flow

**Inputs:** ingredient label or OCR text · nutrition panel · "CONTAINS:" statement · product name · barcode metadata when present.

```text
                    LABEL / NUTRITION INPUT
                              │
                              ▼
                        NORMALIZE
                              │
                              ▼
                    INGREDIENT ONTOLOGY
                   (tag + attributes + position)
                              │
              ┌───────────────┴───────────────┐
              ▼                               ▼
      SAFETY EVALUATION                 PANEL EVALUATION
      profile + tags                    attributes + nutrition
              │                               │
              ▼                               ▼
        ❌ / ❓ / ✅                      descriptive facts
              │                               │
              ▼                               ▼
      VERDICT MESSAGE  ───────────────►  EXPLAIN MORE
```

The two paths never merge. Panel evaluation cannot reach the verdict.

---

## 2. Normalization

### 2.1 Text

Lowercase, unicode punctuation, smart quotes, hyphens, extra spaces.

E/INS numbers normalise to one form:

```text
E-471 · E471 · INS 471 · ins-471 · 471   →   E471
```

Indian labels print class names with bare numbers and no prefix at all — "Emulsifier (471), Acidity Regulator (330)". The bare-number parser handles this and is tested against non-additive numbers ("Net Wt 330 g", "Contains 7.4%") so it doesn't grab stray digits. **Built.**

**OCR correction:** only from a fixed list of errors we've actually seen (`rn`→`m`, `0`→`O`, `l`→`1`), each with its own test. No open-ended "correct where confidently resolvable" — that's a licence to guess.

### 2.2 The "CONTAINS:" statement

Parsed separately from the ingredient list, and it is the **higher-confidence source of the two**. An FDA / FSSAI / CFIA "Contains:" declaration is a legal statement about allergens, not a description of the recipe — so an allergen named there is certain even when the ingredient list is unreadable.

Handle the precautionary form ("may contain", "processed in a facility with") through the existing cross-contamination tags, which already turn it into a hard ❌ for a declared allergy. (2026-09-24: a user can choose, per allergy, to have these only warn — a ⚠️ line, verdict unchanged by it. Each allergy restriction carries `advisoryTags`/`advisoryMode`; see docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md.)

**Known limit, carried over:** a combined "may contain" clause — "may contain milk, soy and tree nuts" — is one advisory item that exact-matches nothing. Not solved here.

**✅ Built (build step 8)** — `parseContainsStatement()` in `src/contains-statement.js`, for the mandatory "Contains:" form specifically (not "may contain", which keeps using the existing `cross_contamination:*` tags unchanged). Splits the clause into individual terms rather than matching the whole phrase, so it does **not** share the "may contain" limit above — a combined "Contains: Milk, Soy and Tree Nuts" resolves every term. Runs on raw text, independent of `splitIngredientText`'s own Latin-script/empty gate, because a "Contains:" line is very often printed in English even when the rest of the panel isn't — found while implementing, not assumed; that file bails before ever reaching advisory extraction on a non-Latin panel. Not wired into the live scan path yet.

### 2.3 Compound ingredients

```text
Chocolate Chips (Sugar, Cocoa Mass, Cocoa Butter, Soy Lecithin)
```

parses to a tree. **Sub-ingredients inherit the parent's position** — the sugar above is position 1, not position 2. This is how sugar hiding inside a sub-ingredient gets caught.

**Ingredient count** is top-level only. Where sub-ingredients exist, say so without parsing precisely: *"23 ingredients, plus 10+ inside them."*

**✅ Built (build step 6)** — lives directly on `splitIngredientText`'s own `ingredients` output in `src/ingredient-split.js` (originally a separate `ingredient-position.js` module for one day, merged in 2026-08-15 once it was clear the safety-shape risk that justified the split didn't actually hold — see "Merge history" below). The safety guarantee is unchanged either way: a compound item is still exactly one array entry; `position`/`bucket`/`subIngredients` are extra fields nothing before this build step reads.

### 2.4 Position

Every ingredient carries its position and a bucket:

- `PRIMARY` = 1–3
- `SECONDARY` = 4–7
- `MINOR` = 8+

One shared definition. No rule defines its own "top 3."

**✅ Built (build step 6)** — `bucketFor()`, exported from `src/ingredient-split.js`. `panel-facts.js` (build step 9) consumes `position`/`bucket` when present on an ingredient, but the live pipeline doesn't carry them through to `taggedIngredients` yet — see that step's retrospective for the gap.

---

## 3. Ontology

### 3.1 One ingredient, one tag, two answers

Every ingredient resolves to a **tag** (which answers the safety question) and carries **attributes** (which answer the panel question).

```json
{
  "id": "wheat",
  "aliases": ["atta", "maida", "sooji", "semolina", "rava"],
  "category": ["gluten_free"],
  "attributes": ["refined_starch"]
}
```

`category` feeds the verdict. `attributes` feed explain-more. They are read by different code and never by each other.

### 3.2 The rule that prevents collisions

**Never create a new tag for a panel ingredient if an existing tag already matches it. Add an attribute to the existing tag instead.**

Tag matching is first-match-wins on a whole-word basis, so a new `refined_starch` tag carrying `maida` would steal it from `wheat` and silently stop flagging gluten. Attributes avoid the question entirely — nothing new enters the list.

Ingredients that must keep their existing tag:

| Ingredient | Tag (unchanged) | Attribute added |
|---|---|---|
| maida, sooji, semolina, rava, refined wheat flour | `wheat` | `refined_starch` |
| whole wheat | `wheat` — **not** a new tag, see §3.2a | `whole_grain` via `aliasAttributes` |
| barley, malt syrup | `barley` | `added_sugar` |
| potato starch, potato flakes | `potato` | `refined_starch` |
| honey | `honey` | `added_sugar` |
| soybean oil, soy oil | `soy` | `seed_oil` |
| soy lecithin | `soy` | `emulsifier` |
| miso | `soy` | `fermented` |
| sesame oil | `sesame` | `seed_oil` |
| ghee, butter | `ghee_butter_cream` | `stable_fat` |
| tallow | `lard_tallow` | `stable_fat` |
| lard | `lard_tallow` | `trans_fat` |
| sodium metabisulfite | `sulfites` | `preservative` |
| natural flavors | `natural_flavors_opaque` | `flavour_enhancer` |
| disodium inosinate / guanylate | `ribonucleotides` | `flavour_enhancer` |

### 3.2a Never split a tag — override the attribute on the alias

`wheat` covers both maida and whole wheat, which want opposite attributes. The obvious move is to split it into `wheat` and `wheat_whole`. **Don't.**

Tag ids are stored in user records — `restricted_ingredients`, `ingredient_overrides`, `confirmed_profiles`, `flagHits`. A user who personally flagged the tag `wheat` has the literal string `"wheat"` saved. Move `whole wheat` to a new tag and that stored rule silently stops matching it: they were being warned yesterday and aren't today, with no error anywhere. Category-level rules survive (both tags would carry `gluten_free`); **tag-level personal rules do not.**

So attributes default at the tag and are overridden per alias where they differ:

```json
{
  "id": "wheat",
  "aliases": ["atta", "maida", "sooji", "semolina", "rava", "whole wheat"],
  "category": ["gluten_free"],
  "attributes": ["refined_starch"],
  "aliasAttributes": { "whole wheat": ["whole_grain"] }
}
```

One tag, one id, no migration, no stored rule broken. Same treatment for `barley` (grain vs malt syrup).

**Rule: a tag a user can hold a personal rule on is never split. If two of its aliases need different attributes, override at the alias.**

**Note on lactose:** it is a dairy tag and stays one. It does *not* get `added_sugar` — in packaged food it's a filler in powders and tablets, not there to sweeten.

### 3.3 New tags

Only ingredients with no existing tag become new ones. All enter as **footnote tier with `category: []`**, which is what makes them describe without deciding.

#### The check that must run first

§3.2 only catches ingredients that *already* match a tag. That isn't enough. **Before adding any new tag, ask what the ingredient is made of — not what it currently matches.**

The trap this exists to stop: **kefir** matches no current tag, so it would sail in as a `fermented` footnote — and a dairy-free user scanning kefir would get a clean ✅. Nothing in the collision table would have caught it, because collision only looks at strings.

The question has three parts, not one — allergens are only the first:

> **a.** Does it contain any of the nine allergens, or anything animal-derived?
> **b.** Does it touch a religious category — onion, garlic, root veg, leafy veg, alcohol, fermentation?
> **c.** Is it *sometimes* made with one of the above, even when the name doesn't say?

Any yes → it is an alias on the existing restriction tag, plus attributes. All no → new footnote tag with `category: []`.

| Ingredient | Not a new tag — an alias on | Attributes |
|---|---|---|
| kefir | `milk_solids` (dairy) | `fermented` |
| yogurt, yoghurt | `milk_solids` (dairy) | `fermented` |
| tempeh | `soy` (allergy) | `fermented` |
| natto, miso | `soy` (allergy) | `fermented` |
| **kimchi** | its own tag, `POSSIBLY_ANIMAL` — see below | `fermented` |
| **sauerkraut** | `yeast_fermented` (Jain) | `fermented` |
| achar, pickle | `yeast_fermented` (Jain) | `sodium_trigger` |

**Part (c) is why kimchi is on that list.** It's the trap inside the trap. Kimchi is nominally cabbage, so part (a) reads "no" — but commercial kimchi is very often made with fish sauce or shrimp paste, and the label frequently doesn't break it out. A vegan or a fish-allergic user scanning kimchi would have got a clean ✅ from a plain `fermented` footnote tag. It is also fermented, which is a Jain concern under `yeast_fermented`, and sauerkraut is the same on that second count.

**Correction found while implementing (build step 7):** kimchi cannot actually route to *both* tags — a single ingredient resolves to exactly one tag through `findTagByAlias`, and `fish_derivatives` is `ALLERGY` tier + `vegStatus: ANIMAL`, meaning a hard, always-certain ❌. That overstates it: plenty of commercial kimchi is genuinely vegan, so asserting it definitely contains fish is wrong the same direction as a false allergy claim would be. Kimchi instead gets its **own tag**, matching the `POSSIBLY_ANIMAL` pattern already used for glycerin/stearic acid/ribonucleotides — genuinely uncertain source, so ❓, never a false-certain ❌ and never the silent ✅ this whole check exists to stop. The "second tag" framing above was correct in spirit (kimchi *is* both a fish concern and a fermentation concern) but wrong about the mechanism — verified separately that this loses nothing for Jain users: any Jain user's `base_diet` defaults to vegetarian, added as its own restriction alongside the `jain` overlay, and kimchi's `['vegetarian', 'vegan']` category is already covered by that restriction independent of `yeast_fermented`.

Genuinely new: jaggery, gur, khand, misri, tapioca starch, corn starch, modified starch, maltodextrin, dextrin, sabudana, poha, murmura, IMO, polydextrose, soluble corn fibre, chicory root, inulin, kala namak, chaat masala, papad, papad khar, quinoa, brown rice, millet, bajra, jowar, ragi, live active cultures, vanaspati, dalda, interesterified fat, PGPR, carrageenan, polysorbates, CMC, SSL, hexane, TBHQ, propyl gallate, potassium bromate, xanthan/guar/gellan/locust bean/acacia gum, olive oil, avocado oil, coconut oil, flaxseed, chia.

**Each of those still gets the three-part check individually before it lands.** The list is a starting point, not an approval.

**Two real judgment calls came out of doing this** — cassava/tapioca as a Jain root vegetable, and xanthan/gellan gum as a Jain fermentation concern (both bacterial-fermentation products, the same category vinegar already belongs to). Both confirmed yes by Parth (2026-08-15) and built accordingly — see build step 7 below.

### 3.4 Attribute list

**The complete list. A rule may not reference an attribute that isn't here.**

`refined_starch` · `pseudo_fibre` · `added_sugar` · `sweetener` · `sugar_alcohol` · `whole_grain` · `seed_oil` · `high_oleic` · `stable_fat` · `trans_fat` · `omega3` · `dye` · `preservative` · `emulsifier` · `natural_gum` · `solvent` · `flavour_enhancer` · `fermented` · `sodium_trigger` · `nutrient_fortification` · `whole_food`

**`whole_food`** is what makes the "5 or fewer real ingredients" line computable. Without a definition, "real food" is a word rather than a rule. It marks an ingredient that is a food in its own right — oats, almonds, milk, dates, salt — as opposed to something extracted, synthesised or refined out of one.

**`nutrient_fortification`** exists to be excluded. Ascorbic acid, tocopherols, ferrous fumarate, folic acid, niacin, thiamine, riboflavin, zinc oxide, vitamin A palmitate and the rest are added nutrients, not additives. Without this, fortified atta and every milk powder reads as *"9 additives out of 23 ingredients"* — punishing exactly the products that were fortified on purpose.

---

## 4. Rules, IDs and confidence

Every rule has a stable id: `SUGAR-001`, `FAT-002`, `SODIUM-001`.

### Cache invalidation — ✅ SHIPPED (build step 3)

**The problem it solved.** `verdict-cache.js`'s rule was "bump `CACHE_SCHEMA_VERSION` when the *shape* of the cached object changes." Adding an alias or retuning a threshold is not a shape change — so anyone following that comment *correctly* would not bump, and a stale ✅ from a rule set that no longer exists would keep serving for the full 90-day TTL. The comment actively caused the bug it was trying to prevent.

**The fix: remove the human step for data changes.** `src/rule-set-version.js` exports `ruleSetVersion()` — a 12-char SHA-256 of `TAG_LIST` plus the nutrition thresholds, memoized once per isolate. It is now a segment of the cache key:

```text
verdictcache:<schemaVersion>:<ruleSetHash>:<identity>:<profileFingerprint>
```

Any alias, category, attribute or threshold change moves the hash, which moves every key, which ages out every entry computed under the old data. Nobody has to remember.

**Two versions, deliberately kept separate:**

| | `CACHE_SCHEMA_VERSION` | `ruleSetVersion()` |
|---|---|---|
| Covers | The cached object's **shape** | The **data** — aliases, categories, thresholds |
| Bumped | By hand, on a code-review decision | Automatically, by hashing |
| Why | Needs judgement: does the renderer degrade gracefully without the new field, or must every entry go? | Needs none — a data change should just work |

**Implementation notes worth keeping:**

- `stableStringify` sorts **object keys** but preserves **array order** — `TAG_LIST`'s order is concern priority and genuinely affects matching ("first matching tag wins"), so reordering it *must* move the hash, while a harmless field-reorder refactor inside a tag object must not.
- `HIGH_SOLID` and `HIGH_LIQUID` had to be exported from `nutrition-claims.js` (previously module-private) so the hash can see them. Purely additive.
- Adding the segment needed no `CACHE_SCHEMA_VERSION` bump: inserting a new segment already makes every key differ from every pre-deploy key, which is the same self-invalidating effect a bump exists to create.

**`why-snapshot` records** are stamped with `ruleSetVersion` on write. Not read or enforced today — the 24h TTL ages a snapshot out long before a rule-set change is likely to matter — but present so a reader *can* check it later without a schema migration to add the field retroactively.

**Confidence** does exactly one job: a LOW-confidence fact never appears in the short verdict message, only in explain more. If it isn't used for that, delete it.

**Aggregation:** group by canonical ingredient first, then by category. One ingredient produces one line however many rules it trips.

---

## Priority 1 — The user's profile

**This is not a fixed allergen list.** It is the user's own rules, evaluated by the existing engine: `watchlist.js` → `effectiveRestrictions` → `evaluateVerdict`. Milk in milk is not a finding for someone who drinks milk. Nothing overrides the profile, and the profile overrides nothing — it is simply the only input to the verdict.

Already built and staying: cross-contamination ("may contain"), the footnote tier, `possibly_animal` → ❓, overrides and `canUnflag`, and the religious categories (Jain, vegan, vegetarian, BAPS).

### Alias gaps to fill

Verified against the current `TAG_LIST`. The matcher is whole-word, so `soy` does **not** catch `soya` and `butter` does **not** catch `butterfat`.

| Group | Add |
|---|---|
| Fish | salmon, tuna, cod, tilapia, trout, haddock, halibut, sardine, mackerel, surimi — **every species name is missing today** |
| Dairy | yogurt, yoghurt, butterfat, mawa, lactalbumin, lactoglobulin |
| Egg | `albumen` (we hold `albumin` — a different word) |
| Tree nuts | pecan, macadamia, brazil nut, filbert, chestnut, pine nut |
| Wheat | spelt, durum, kamut, emmer, einkorn, farina, bulgur, triticale, graham flour, freekeh, `suji` |
| Soy | `soya`, tofu, tempeh |
| Shellfish | crayfish |

Also: one sweep for Commonwealth spellings across every alias. The `soya` miss and the `sulphite` miss are the same bug twice.

**Mustard: not wanted, dropped by decision (2026-08-15).** It is a declared allergen in the EU, UK, Canada and India but not in the US top 9, and there is no tag for it today. Raised, considered, declined — recorded here so it isn't re-proposed as an oversight. This is the one decision carried over from `docs/ENGINE_MD_REVIEW.md` before that file is deleted (Cleanup C7).

### Two live bugs — ✅ FIXED (build step 1)

Both were the same shape: a qualified name whose qualifier *changes what the ingredient is*, matching a bare alias and inheriting a restriction it has nothing to do with.

- **`vegetable ghee` flagged as dairy.** Matched the `ghee` alias, but vegetable ghee is vanaspati — hydrogenated palm oil, no dairy at all. Produced a wrong ❌ for dairy-free and dairy-allergic users.
- **`sunflower lecithin` flagged as soy.** Matched the bare `lecithin` alias on `lecithin_unspecified`, which carries `category: [...'soy']`. Sunflower lecithin contains no soy — wrong ❌ for a soy allergy, and a needless ❓ for a vegetarian on an ingredient that is plant-only either way.

**Fixed as `WORD_GUARDS` entries**, the mechanism already used for `coconut milk` / `cocoa butter` / `cream of tartar` — not as new tags:

```js
ghee:     { before: ['vegetable'],  afterOf: [] },
lecithin: { before: ['sunflower'], afterOf: [] },
```

Both resolve to **no tag** rather than to a trans-fat or plant-lecithin tag. Those tags don't exist until build step 7, and pointing at a tag that isn't there yet would be worse than silence. Revisit when step 7 lands: `vegetable ghee` should end up on a `trans_fat` attribute.

Regression coverage: 6 tests in `tests/watchlist.test.js` (alias level) plus two fixtures in the benchmark (full-pipeline level).

---

## Pillar 1 — Sugar & refined carbs

Renamed from "Insulin Spike & Glycemic Load Index." Glycemic load needs a GI value per ingredient and a real portion size. We have neither and neither is on a label. Don't promise a number that can't be calculated.

### Panel facts

| Fact | Threshold | Source | Built? |
|---|---|---|---|
| High sugar | 21g / 100g · 10.5g / 100ml | FSSAI (stricter than FSA's 22.5) | Yes |
| Low fibre | under 3g / 100g, solids only | EU Reg 1924/2006 "source of fibre" | Yes |
| High fibre | 6g / 100g or more | EU Reg 1924/2006 "high fibre" | No |
| High protein | 20% of energy from protein | EU Reg 1924/2006 "high protein" | No |
| Fibre-to-carb ratio | 1:5 or better | **none — see below** | No |
| Added sugar declared | state it when the label has it | the label itself | No |

**Two of these were unsourced and are now fixed.** "High fibre 5g" and "high protein 10g" came from the original MD with no citation, which Rule 7 forbids. EU Regulation 1924/2006 defines both — 6g/100g for "high fibre", and 20% of energy for "high protein" — so use the published figures rather than invented ones. The protein form needs energy, which means adding `energy_100g` to the normaliser alongside total carbohydrate.

**The fibre-to-carb ratio is the one deliberate exception to Rule 7, and it is allowed only because it never appears alone.** No standards body publishes it. It exists purely to decide which quadrant of the sugar 2×2 a product sits in, and every line it produces states the two underlying numbers, both of which are on the label. It must never be shown as a ratio, a score, or a threshold in its own right. If it ever needs its own line, it doesn't ship.

**Total carbohydrate needs adding to the normaliser.** It's on every label and in both data sources; we just don't pull it today (we take sugar, sodium, saturated fat, fibre). One line each in `normalizeOff` and `normalizeUsda`.

**The ratio needs a floor: only compute it when carbohydrate is at least 10g / 100g.** Below that the denominator is too small for the ratio to mean anything — a product with 2g carbs and 0g fibre scores 0 and gets flagged for a problem it doesn't have. Cheese, meat, oils and most drinks all sit under the floor.

The ratio also only computes when **both** fields are present and plausible — our source data has per-field holes, so a ratio inherits the error of both numbers it's built from. Missing either field means silence.

**Total sugars is the primary number.** Added sugar is a bonus when declared — most non-US labels never declare it, so any rule keyed on it silently passes.

**Show sugar and fibre together.** "18g sugar, 6g fibre" reads differently from "18g sugar, 0g fibre". Show both, score neither.

### Added vs naturally occurring — the rule that stops the worst false positive

Total sugars includes the sugar that was always in the food: lactose in dairy, fructose in dried fruit, sugar in 100% juice. Reported as-is, a raisin bar (~60g/100g) or plain yogurt reads as sugar-loaded — and those are exactly the traditional foods this audience eats.

**The panel gives one number — total sugars. The ingredient list tells us whether any of it was added, not how much.** So the number never changes; what changes is what we call it.

**Never call sugar "added" unless we can show it was.**

| What we know | What we say |
|---|---|
| Label declares added sugar | Use that number. Say "added". |
| No declaration, but an `added_sugar` ingredient is present | Name the ingredients — *"Sugar added 2 ways"*. Report the total separately, without calling the whole figure added. |
| No declaration, and **no** `added_sugar` ingredient | Nothing was added. Say where it's from — *"all natural from dates, none added"*. Never 🔴. |

This needs no new data: we already know every ingredient, so "did anyone add sugar to this" is answerable from the list alone.

### Sugar is judged on two axes, not one

Added-vs-natural alone gets juice wrong — orange juice is entirely natural sugar with no fibre, and it behaves like added sugar. Fibre alone gets plain yogurt wrong. Both together are right:

| | **Has fibre** | **No fibre** |
|---|---|---|
| **Nothing added** | 🟢 Natural sugar with fibre alongside — dates, whole fruit | 🟡 Natural, but nothing slowing it — juice, plain yogurt |
| **Sugar added** | 🟡 Added sugar, some fibre alongside | 🔴 Added sugar, nothing slowing it — biscuits, soda |

```
🍬 SUGAR
🟢 60g sugar per 100g — all natural from dates, none added
🟢 8g fibre alongside it
```

```
🍬 SUGAR
🟡 24g sugar per 100g — all natural, but no fibre with it
```

```
🍬 SUGAR
🔴 Sugar added 2 ways — 6 teaspoons per 100g
🔴 Only 2g fibre to slow it down
```

**Natural sugar always gets a line — never silence.** "All natural, none added" is the app saying it looked and found nothing wrong. That's the point of showing every section.

**Known limit:** where both are present — a fruit bar with dates *and* rice syrup — the number can't be split. Name the added-sugar ingredient, report the total, and don't imply the whole figure is added.

### Ingredient facts

| Fact | How | Built? |
|---|---|---|
| What the sweetener actually is | `added_sugar` attribute, name it | No |
| Sugar type — HFCS, invert sugar, corn syrup in `PRIMARY` or `SECONDARY` | `added_sugar` + position | No |
| "Whole" sugars — jaggery, gur, honey, date paste, coconut sugar | attribute, say plainly that it's still sugar | No |
| Refined starch in `PRIMARY` | `refined_starch` + position | No |
| Pseudo-fibre — IMO, polydextrose, soluble corn fibre, chicory root | own attribute, separate from starch | No |
| Whole intact grains — oats, quinoa, brown rice, millets | `whole_grain` | No |
| Sugar alcohols — maltitol, sorbitol, xylitol, erythritol | `sugar_alcohol`, note they upset stomachs in quantity — a fact, not an opinion | Partly |
| Sweeteners — sucralose, aspartame, stevia, monk fruit | name them, judge nothing | Partly |

**Jaggery matters most here.** This audience buys it believing it's different from sugar. *"Sweetened with jaggery — still sugar"* is one of the most useful lines available.

**Caveat on starch position:** maida or atta is ingredient #1 in nearly every Indian biscuit, namkeen and bread, so this fires constantly. Fine as a description; useless as a flag.

### Dropped

- **Net carbs** (total carbs − fibre). Not a label term, not printed anywhere, and the >20g threshold would be ours to invent. The halved drink thresholds already catch a full-sugar soda, which the net-carb rule misses. The **ratio** is kept — it needs no invented cutoff, only two numbers that are both on the label.

---

## Pillar 2 — Fat

### Panel facts

| Fact | Threshold | Source | Built? |
|---|---|---|---|
| High saturated fat | 5g / 100g · 2.5g / 100ml | FSA and FSSAI agree | Yes |
| Saturated fat as a share of a day | value ÷ 20g | US FDA and EU daily reference | No |

**Prefer the %DV form.** *"100g of this is 75% of a day's saturated fat"* is understandable in a way "5g" isn't. Per 100g, so no serving-size dependency.

### Ingredient facts

| Fact | How | Built? |
|---|---|---|
| Trans fat — partially/fully hydrogenated, interesterified | `trans_fat` | No |
| Vanaspati, dalda | own aliases, `trans_fat` | No |
| Seed oil in `PRIMARY` | `seed_oil` + position | Tags yes, position no |
| Seed oil in `SECONDARY` or `MINOR` | same, lower prominence | Tags yes |
| High-oleic oils | `high_oleic` — kept apart from standard refined | Partly |
| Stable fats — EVOO, avocado, coconut, ghee, grass-fed butter | `stable_fat` | No |
| Omega-3 — flax, chia, walnut, salmon, sardine | `omega3` | No |

Trans fat is the strongest, least arguable rule in the document and needs no nutrition panel. **Build it first.**

**Ghee and coconut oil** are `stable_fat` *and* drive the saturated-fat number. Both facts are true, but they must not both be printed — see line rule 3b. The 🟢 is suppressed and the fat is named in the 🟡 instead: *"Half a day's saturated fat in 100g — mostly from ghee."* One ingredient, one characterisation per section.

### Fixes to the source lists

- `mono- and diglycerides` is **not** a trans fat. It's E471, already tagged as ambiguous-source. Remove from the fat list.
- `sesame oil` and `mustard oil` are **not** industrial seed oils. Cold-pressed til and sarson are staples. Sesame keeps its allergen tag.

---

## Pillar 3 — Additives & processing

**Mostly already built.** 26 footnote tags already cover the dyes, seed oils, preservatives, sweeteners, MSG, caramel colour, titanium dioxide and palm oil. The work is adding attributes to them, not creating them.

### Ingredient facts

| Fact | How | Built? |
|---|---|---|
| Synthetic dyes — Red 40, Red 3, Yellow 5, Yellow 6, Blue 1, Blue 2, Green 3, titanium dioxide | `dye` | **Tags yes** |
| Preservatives — BHA, BHT, nitrite, benzoate, sorbate, propionate | `preservative` | **Tags yes** |
| Preservatives — TBHQ, propyl gallate, potassium bromate | `preservative` | No |
| Synthetic emulsifiers — carrageenan, polysorbates, CMC, SSL, PGPR | `emulsifier` | No |
| Hexane | `solvent` | No |
| Natural gums — xanthan, guar, gellan, locust bean, acacia | `natural_gum`, footnote only | No |
| Flavour enhancers — MSG, inosinate, guanylate, natural flavours | `flavour_enhancer` | **Tags yes** |
| Fermented — live cultures, kefir, kimchi, sauerkraut, tempeh | `fermented` | No |
| Additive count | count of tags carrying an additive attribute, **excluding `nutrient_fortification`** | No |
| Short list — 5 or fewer whole-food ingredients | ingredients resolving to a whole food, not an additive | No |

**Name additives, don't characterise them.** "Contains carrageenan" — not "gut-disrupting emulsifier." The evidence is early and the name is enough.

**Natural gums belong in the footnote tier.** They're in a very large share of products; treating them as concerns makes everything a concern.

### Fixes

- `caramel color` is not a petroleum dye. Only class III/IV carry the 4-MEI concern and the label rarely states the class. Footnote it, don't group it with Red 40.
- `taurine` and `glucuronolactone` are not preservatives and are not a finding. Remove.

### Dropped

**NOVA, both directions.** It isn't on a label and can't be derived from one. Replaced by two things that *are* countable: the number of additives and the number of ingredients.

---

## Priority 3 — Sodium & ingredient count

| Fact | Threshold | Source | Built? |
|---|---|---|---|
| High sodium | 450mg / 100g · 225mg / 100ml | FSSAI (stricter than FSA's 600) | Yes |
| Sodium triggers by ingredient — kala namak, chaat masala, papad, papad khar, achar | `sodium_trigger` | No |
| Ingredient count | state the number, no threshold | No |

**The ingredient-based sodium signal is the important one here.** It works with no nutrition panel at all, and a large share of real scans have no readable panel. This is the only sodium signal available on those.

**Dropped:** the snack-vs-meal split. We can't tell them apart from a label and it moves the line by 400mg. One threshold.

**No ingredient-count threshold.** Nobody published 12 — it's a guess. Print the count.

---

## Wildcard — ingredients we don't recognise

Four passes, in order:

1. Name match against the watchlist (whole word, optional plural)
2. E/INS code match
3. Bare-number class-label match ("Emulsifier (471)")
4. Regex fallback

**If nothing matches, the ingredient is left alone.** No tag, no flag, no guess. That's the current behaviour and it's correct.

| Matcher | Keep? |
|---|---|
| E/INS codes `\b(e\|ins)\s?-?\d{3,4}[a-z]?\b` | Yes — built, plus the bare-number parser |
| Dye patterns (`fd&c`, `lake`, `no. 5`) | Yes |
| Sugars `-ose` | Yes, with an exclusion list — otherwise `cellulose` and `sucralose` read as sugars |
| Sugar alcohols `-itol` | Yes |
| Additives `-ate` / `-ite` / `-ene` | Yes, under the condition below |
| Over 35 characters, nested brackets | Yes, under the condition below |

**The condition on the last two:** they match ordinary food words, so they can only ever produce *"an additive we couldn't name."* Never "synthetic," never a concern. They exist to count something, not to characterise it.

**A regex hit is never evidence that something is synthetic or harmful.** An unresolved E-number is "we couldn't identify this," nothing more.

**Where the output goes:** into the additive count in the PROCESSING section — *"6 additives out of 23 ingredients"*, with unnamed ones included in the 6. There is no separate "couldn't identify" list shown to the user; an unnamed additive is still an additive, and that's the only fact worth stating.

The ids **are** kept in `panel.unidentified` in the JSON, unshown. That's for triage — it's how you find out which ingredients the ontology is missing, and it's the queue that keeps the dictionary growing.

---

## The verdict message — what changes

**Almost nothing.** Same four calls (`❌ Better skip this`, `⚠️ Your call`, `✅ Fits your rules`, `📷 I couldn't read the label`), same precedence, same wording, same buttons. `Explain more` is already the one button present on every state, so the richer content lands behind an affordance that exists.

**One change, and it's internal.** Today the "Btw" line has its own logic — `btwNutritionLine` picks a nutrition claim, `footnoteAside` picks a footnote, `asideLine` prefers the first. Once panel facts exist, both of those *are* panel facts, so there would be two separate rankings of the same information. They will eventually disagree with what explain-more says two lines below.

**So panel-facts ranks everything once, and the Btw line is the top-ranked fact.** One source of truth; the teaser can never contradict the detail.

Two rules on it:

**1. The Btw line never contradicts the symbol above it.**

| Verdict | Btw line |
|---|---|
| ❌ / ❓ | 🔴 / 🟡 only |
| ✅ | 🟢 only — and no line at all if there is no 🟢 to give |

```
Britannia 50-50                 Whole Oats
❌ Better skip this              ✅ Fits your rules

Has egg.                        Btw, no additives or
                                preservatives.
Btw, over half of this
is sugar.
```

A green check sitting above "over half of this is sugar" is two different answers in one message, and the reader has to work out which one to believe. The nutrition detail hasn't gone anywhere — it's in explain more, one tap away, where the surrounding sections give it context.

🟢 lines stay factual under §0.1 — "no artificial colours" is a fact; "this is healthy" is a claim we don't make.

**Live behaviour change.** `btwNutritionLine` currently fires on ✅ as well as ❌, so a green check can today carry "over half of this is sugar". Under this rule it won't. That's a deliberate change to what ships, not a refactor.

**2. It keeps stating its basis** — "100g of this is more than a day's salt" already does. Any new fact reaching that line follows the same rule.

**3. Btw has its own, higher bar — it is not "any panel fact that qualifies."**

The panel's own HIGH thresholds (21g sugar/100g, 0.45g sodium/100g, 5g satfat/100g) are tuned to catch real concerns for *explain more*, where the reader has already asked for detail. Most packaged snacks clear 21g sugar — so ranking straight off those thresholds would put a sugar line on the Btw slot of nearly every product, which is a different and worse thing than what shipped before.

**Btw needs a fact to be *surprising*, not merely *high*.** That was PRD-verdict-message.md §6's original design — "the threshold is whatever makes the sentence literally true" — and it measured real firing rates on 599 products before this spec existed:

| Nutrient | Historical Btw bar | Measured fire rate |
|---|---|---|
| sugars | ≥50g/100g ("over half of this is sugar") | 3.2% |
| satfat | ≥33g/100g ("a third of this is fat") | 0.8% |
| sodium | ≥0.45g × 2.5 = 2.5g salt-equivalent/100g ("half your salt for the day") | 7.0% |
| any of the three | | **10.9%**, under a 15% guardrail |

This spec inherits those numbers as the **starting** Btw-eligibility bar — a second, higher gate a fact must additionally clear before the clinical ranking (below) is even consulted. Trans fat and low fibre had no historical bar (they didn't exist as Btw candidates before); trans fat needs none — any amount qualifies — and low fibre's bar needs setting when build step 13 re-measures. **Re-deriving and re-measuring all of these is build step 13, not optional cleanup** — the ranking below changes which fact wins even at an unchanged bar, so the 10.9% figure is expected to move and needs a fresh number before shipping.

**4. How the fact is chosen, once it clears the Btw bar — a fixed clinical order, not "whichever is furthest over".**

First, drop anything the message has already said. The verdict just named the violating ingredient and "Heads up" named the allergens; repeating either wastes the line. Then take the highest-ranked survivor:

| | Fact | Why here |
|---|---|---|
| 1 | Trans fat or hydrogenated oil | Any amount. No safe level; WHO wants it eliminated. Wins outright and is worded strongest. |
| 2 | **Sugar with little or no fibre** | The combination, not either half. This is the type-2 signal, and South Asians develop it at lower thresholds than the population these cutoffs were drawn for. |
| 3 | High sugar alone | |
| 4 | High sodium | Real and prevalent — but see the small-amounts note below. |
| 5 | High saturated fat | The most contested of the four, and the one most tangled up with ghee and coconut. |
| 6 | Low fibre alone | |
| 7 | Notable ingredient — a dye, then palm oil, and so on | Only when no number is available. |

**Why not "furthest over the limit".** It was the earlier rule and it's wrong twice over:

- **The multiples aren't comparable across nutrients.** Sodium has a much fatter tail than sugar — a chaat masala or bouillon cube runs 10–20× the sodium cutoff, while almost nothing exceeds 5× on sugar. "Furthest over" would pick sodium nearly every time, not because it's the bigger problem but because its values spread wider. The app would end up mostly talking about salt.
- **It over-ranks exactly the foods where per-100g means least.** A stock cube at 20× sodium is eaten by the gram; a daily biscuit at 2× sugar is eaten daily. It amplifies the condiment problem into the most-read line in the product.

**Magnitude is a tie-break, not the ranking.** It orders facts *within* one nutrient, and may promote something genuinely extreme — 5× or more — above its usual slot. It never compares multiples *across* nutrients. `plainMultiple(value, threshold)` in `nutrition-claims.js` is the existing helper for this.

**Low fibre had to be added explicitly.** The old rule only handled things that were *over* a threshold, and fibre is *under* one — so it could never win the line, despite ranking near high sugar in importance for this audience. Being excluded by the shape of the comparison rather than by a decision is the kind of gap worth naming.

**5. One or two facts, then "And more."**

Same shape the verdict's own violation list already uses, so the two lines read alike:

```
Btw, over half of this is sugar.
Btw, over half of this is sugar, and it's high in salt.
Btw, over half of this is sugar, and it's high in salt. And more.
```

Two is the cap. A third fact never gets named — "And more" carries it, and explain more has the rest.

On ✅ the same cap applies to 🟢 lines, strongest first: no additives at all · no artificial colours · high fibre · whole grains · no added sugar.

Two consequences to handle when this lands:

- `renderWhyExplanation` currently decides which nutrient section to render by **sniffing `v.btw` for the words "sugar" and "salt"**. That goes away — panel facts carry `section`, so it becomes a lookup instead of a guess.
- `swapButtonApplies` gates on `asideLine(v)`. If the aside changes source, that gate moves with it. Keep the behaviour identical, or the swap button quietly appears on products it didn't before.

**Considered and rejected:** making the Btw line the spine ("this is mostly white flour, sugar and palm oil"). It characterises the whole product, which is tempting — but the spine always exists, so on a good product it would spend the most-read line on something unremarkable ("oats, almonds and dates"). A nutrient fact only fires when there's something worth saying, and silence is a better default than filler.

Everything else — precedence, overrides, the allergy escalation to ❌, weak source, "Might have" vs "Has", the self-check, the "Heads up" line — is untouched.

---

## Explain more — the format

One message. Scannable. The user should be able to read it in ten seconds and know what this product is and what we checked on their behalf.

```
WHY THIS IS ❌
❌ Honey — animal product (your Vegan rule)

WHAT THIS IS
White flour and sugar, held together with palm oil.

🩸 BLOOD SUGAR
🔴 Mostly white flour (maida) — fibre stripped out
🟡 Only 2g fibre per 100g to slow it down

🍬 SUGAR
🔴 Sugar 4 different ways — looks like less than it is
🟡 6 teaspoons per 100g
🟢 No artificial sweeteners

🫀 FAT
🔴 Palm oil in the top 3 — high in saturated fat
🟡 Half a day's saturated fat in 100g
🟢 No trans fat

🏭 PROCESSING
🔴 Contains TBHQ, a preservative
🟡 6 additives out of 23 ingredients
🟢 No artificial colours

Thresholds from FSSAI (India) and FSA (UK).
                    [ Find a swap ]
```

### The spine

**"What this is" is one line, built from the first three ingredients in plain words.** For a packaged food that genuinely is the story — everything below is evidence for it.

**How it's generated — no LLM.** Each tag carries a `plainName`: `maida` → "white flour", `palmolein` → "palm oil", `invert syrup` → "sugar". Take the first three ingredients, map each to its `plainName`, dedupe (four sugars collapse to one "sugar"), and fill a fixed template:

```text
{a}, {b} and {c}.                    → "White flour, sugar and palm oil."
{a} and {b}, held together with {c}. → when c carries seed_oil, stable_fat or trans_fat
{a} and {b}.                         → fewer than three distinct
```

"Is a fat" is not a judgement call — it's whether the third ingredient carries `seed_oil`, `stable_fat` or `trans_fat`. Anything else takes the plain template.

An ingredient with no tag falls back to its own label text, lowercased. If fewer than two resolve, the spine is omitted rather than guessed — and it is omitted entirely when `coverage.insufficient` is true, since a spine built from a partly-read list would describe a product we didn't see.

This has to be deterministic: explain-more is currently instant, and an LLM call here would add latency and make the same product read differently on two taps. `plainName` is data work — one field per tag — and it's testable.

### Line rules

**Consequence first, number second.** Never the other way round.

| Don't | Do |
|---|---|
| Maida is ingredient #1 | Mostly white flour (maida) — fibre stripped out |
| 62g carbs, only 2g fibre | Only 2g fibre to slow it down |
| 4 sugars: sugar, invert syrup, honey, dextrose | Sugar 4 different ways — looks like less than it is |
| 24g per 100g | 6 teaspoons per 100g |
| Palm oil is #3 | Palm oil in the top 3 — high in saturated fat |
| 23 ingredients, 6 additives | 6 additives out of 23 ingredients |

- **Keep the ingredient name exact** — "maida", "TBHQ", "palm oil". The user has to be able to find it on the label. Explain the meaning; never soften the name.
- **Every line survives "so what?"** If it can't answer that, cut it.
- **Max 3 bullets per section**, ordered 🔴 → 🟡 → 🟢.
- **Always keep at least one 🟢 where one exists** — so a section with four 🔴 and a 🟢 prints two 🔴, then the 🟢, not three 🔴. The cap wins on total count; the 🟢 wins on which line gets cut. The earlier draft dropped 🟢 from a section with two 🔴 on brevity grounds, and that was wrong: "no artificial colours" is the single most reassuring thing the app can say — especially to someone buying for grandchildren — and a section that is nothing but bad news is exactly where it's worth having.
- Roughly 45 characters a line.

#### Three rules that keep the lines honest

**1. Always state the basis.** Never "half a day's saturated fat" on its own — it reads as *per pack* and implies eating 100g of biscuits. Always **"half a day's saturated fat in 100g."** Any line that converts a number into a share of a day carries its basis in the same line.

**2. Describe the ingredient; don't predict the body.** "Hits you like sugar" overstates it — refined flour has a high GI alone, but inside a biscuit with fat and protein the actual response is far lower. Say what the ingredient *is*: *"white flour — the fibre's been stripped out."*

| Don't | Do |
|---|---|
| hits you like sugar | the fibre's been stripped out |
| spikes your blood sugar | almost no fibre to slow it down |
| clogs your arteries | high in saturated fat |
| causes inflammation | a refined seed oil |

**3a. Never characterise an additive, and never use a regulated claim word where a number will do.**

"Lab-made preservative" implies unsafe about an ingredient the FDA, EFSA and FSSAI all approve within limits, and it's a statement about a named manufacturer's product. "Aren't food" reads as *poison*, and isn't accurate — xanthan gum is fermented from sugar. Name the additive and its function; stop there.

"High", "low" and "good source" are legally defined terms in the US. We're not the manufacturer so labelling law doesn't bind us, but a number is unarguable where a claim word is arguable — and it says more.

| Don't | Do |
|---|---|
| TBHQ — a lab-made preservative | Contains TBHQ, a preservative |
| 6 of 23 ingredients aren't food | 6 additives out of 23 ingredients |
| gut-disrupting emulsifier | contains carrageenan |
| high in saturated fat | 45% of a day's saturated fat in 100g |

**3b. A 🟢 is suppressed when the same ingredient causes a 🔴 or 🟡 in that section.** Coconut oil is ~90% saturated, ghee close behind — both are `stable_fat` and both drive the saturated-fat number. Printing "🟢 stable fat" above "🟡 half a day's saturated fat" says two opposite things about one ingredient and resolves neither. Suppress the 🟢 and name the source in the 🟡 instead:

```
🫀 FAT
🟡 Half a day's saturated fat in 100g — mostly from ghee
🟢 No trans fat
```

This is on top of the existing rule that a 🟢 is suppressed when its ingredient breaks the user's profile.

### The three verdict states, and the one with no profile

The example above shows a ❌. The header changes with the verdict, and the fourth case is the one the spec had missed entirely.

| State | Header | Under it |
|---|---|---|
| ❌ | `WHY THIS IS ❌` | The violating ingredient and the rule it broke |
| ❓ | `WHY I'M NOT SURE` | The ambiguous ingredient and what's unclear about it |
| ✅ | `WHAT I CHECKED` | The rules that were checked and passed — the receipt, not an empty space |
| **No profile set** | `WHAT I CAN TELL YOU` | The vegetarian call, then "I don't know your rules yet" and the ask |

**The no-profile case matters most and was missing.** It's the state every new user is in, and it's the most-travelled path in the product. Disclosure mode has no rules to check, so there is no safety section to write — but the four panel sections work perfectly well without a profile, because none of them need one. So a user with no diet set gets the vegetarian call, the spine, and all four panel sections. That is a good reason to tap Explain more before you've told the app anything, which is exactly when you most want one.

The 🟢-suppression rule (a positive fact whose ingredient breaks the profile) simply never fires here, because there is no profile to break.

### Section rules

- **Safety comes first and alone.** Panel sections sit below it, never above.
- **Every section always appears**, even when it finds nothing — that's what makes it read as *"we checked this for you"* rather than a list of complaints. An empty section is one line: `🟢 Nothing to flag`.
- **🟢 lines carry real weight.** "No trans fat", "no artificial colours" is reassurance you can only give by having looked.
- **A 🟢 is suppressed when its ingredient breaks the profile.** No "omega-3: walnuts" to someone with a nut allergy.
- **A fact whose field is missing doesn't appear.** Silence, never a pass.

### The footer

Two things close the message, in this order.

**The sourcing line.**

```
Thresholds from FSSAI (India) and FSA (UK).
```

One line, plain, no link. **Name only the standards actually used in that message** — if no numeric fact fired, the line doesn't appear at all. It's a citation, not a disclaimer: it's what makes "high sugar" a standards body's judgement we're reporting rather than our opinion about someone's product.

**The swap button.**

> **Status, 2026-09-12: dark.** Everything in this section still describes the
> code as written, but no swap button ships today — `SWAP_ENABLED` is `"false"`
> in every environment (`wrangler.toml`), and `src/rebuild-food.js` returns a
> null `swapSuggestion`, so `swapButtonApplies` never has a swap to attach.
> MEMORY.md §7l carries the reasoning.

`Find a swap` sits at the end of explain more, not just on the verdict. Someone who has read four sections of why a product is a problem is at the exact moment of wanting a better option — and today they'd have to go back to the verdict message to find that button.

It reuses `BUTTON.swap` and the existing `swapButtonApplies` gate, so it appears under the same conditions and resolves down the same path. No new id, no second door.

### Section map

| Section | Pillar | Covers |
|---|---|---|
| 🩸 BLOOD SUGAR | 1 | Refined starch position, fibre, fibre-to-carb ratio, whole grains |
| 🍬 SUGAR | 1 | Added vs natural, total sugar, sugar names and count, "whole" sugars, sweeteners, sugar alcohols |
| 🫀 FAT | 2 | Saturated fat %DV, seed oil position, trans fat, stable fats, omega-3 |
| 🏭 PROCESSING | 3 | Additive count, ingredient count, dyes, preservatives, emulsifiers, fermented |
| 🧂 SALT | Priority 3 | High sodium (per-100g), sodium-trigger ingredients (kala namak, chaat masala, papad, achar) |

**The 🩸 / 🍬 boundary:** BLOOD SUGAR is about carbs, fibre and starch — how fast it hits. SUGAR is about the sugars themselves — how much and under how many names. A fact belongs in one, never both.

**Five sections, not four — resolved 2026-08-16.** The table above originally had no row for sodium at all, even though Priority 3 is a real, shipped pillar with its own threshold — build step 9's retrospective flagged this rather than guessing. Confirmed against the LIVE product: `verdict.js`'s `nutrientSection` already renders salt as its own, separately-headed topic today (`*The salt*`, `NUTRIENT_HEADER`, `verdict.js:1328`) — its own voice, no teaspoon math or bar comparison, just the WHO daily-limit sentence, never grouped with additives. Folding it into PROCESSING (the original guess) would have contradicted a voice the app has already been speaking to users. 🧂 SALT is its own explain-more section, always rendering (same "always appears, even 🟢 Nothing to flag" rule as the other four) — built in `src/panel-facts.js`'s `saltFacts()`, `SECTION.SALT`.

---

## Output shape

```json
{
  "safety": {
    "verdict": "unsafe",
    "profileLabel": "Vegan",
    "deciding": { "ingredient": "Honey", "tag": "honey", "rule": "vegan" },
    "violations": [],
    "allergens": [],
    "cautions": [],
    "footnotes": []
  },

  "panel": {
    "spine": "White flour and sugar, held together with palm oil.",
    "facts": [
      { "ruleId": "SUGAR-001", "section": "sugar", "attribute": "added_sugar",
        "severity": "MAYBE", "reasonType": "MODERATE_CONCERN",
        "text": "6 teaspoons per 100g",
        "evidence": { "field": "sugars_100g", "value": 24, "threshold": 21 },
        "confidence": "HIGH", "basis": "per_100g" },
      { "ruleId": "FAT-003", "section": "fat", "attribute": "seed_oil",
        "severity": "RED", "reasonType": "MODERATE_CONCERN",
        "text": "Palm oil in the top 3 — high in saturated fat",
        "evidence": { "ingredient": "Palm Oil", "position": 3, "bucket": "PRIMARY" },
        "confidence": "HIGH", "basis": "position" }
    ],
    "counts": { "ingredients": 23, "additives": 6, "subIngredients": 10 },
    "unidentified": ["INS 476"],
    "sources": ["FSSAI", "FSA"]
  },

  "coverage": { "ingredientsRead": 23, "nutritionPresent": true, "insufficient": false },

  "engineVersion": "1.0.0",
  "ruleSetVersion": "2026-08-15"
}
```

`safety` and `panel` are separate objects because they have separate consumers. Nothing sums them.

### `evidence` — the receipt

**Mandatory on every fact.** It is what we read and what we compared it to. Never shown to the user; it lives in the JSON.

```json
// a number fact
"evidence": { "field": "sugars_100g", "value": 24, "threshold": 21, "source": "off" }

// an ingredient fact
"evidence": { "ingredient": "Palm Oil", "position": 3, "tag": "palm_oil", "source": "dictionary" }
```

Three jobs:

1. **When a user says "this is wrong",** it shows instantly whether we misread the label, had bad source data, or applied the rule correctly and they disagree with the threshold. Three completely different fixes that look identical without it.
2. **It is the legal answer.** Every fact is a public statement about a named product; evidence is how the reasoning behind one gets shown.
3. **It lets explain more be rebuilt without re-scanning** — a cached fact carries everything the renderer needs.

**`reasonType`** distinguishes `MODERATE_CONCERN` (we measured it and it crossed a line) from `UNKNOWN` (we couldn't classify it). Both may render similarly, but they're not the same claim and the wording differs.

**`section`** routes the fact to one of the four explain-more headings, so display never has to re-derive which pillar a rule belongs to.

**`severity`** is `RED` / `MAYBE` / `GREEN`, rendering as 🔴 / 🟡 / 🟢. It orders bullets within a section and nothing else — it is **not** a grade, it never aggregates, and no product-level severity exists. §0 rule 2.

**`sources`** lists the standards bodies whose thresholds actually fired in this scan. The footer line is built from it, so the citation can never name a standard that wasn't used.

### `coverage.insufficient` — what actually happens

The fourth state, and the spec previously named it without saying what it does. It is true when the ingredient list was partly read, or the nutrition panel was absent or unreadable.

When it is true:

- **The safety verdict is unaffected.** It runs on what was read. A ❌ from a half-read label is still a ❌ — finding a violation in half a list is proof it's there.
- **A ✅ becomes ❓.** Same asymmetry as `weakSource`: a partial read can prove presence, never absence.
- **No panel section may print 🟢 "Nothing to flag."** We didn't look at the whole thing, so we can't say that. The section says *"Couldn't read enough of the label to check"* instead.
- **The Btw line is suppressed** unless the fact came from something actually read.

Absence of findings is not a finding, and this is the field that enforces it.

**Detecting it — ✅ BOTH CHEAP SIGNALS SHIPPED AND WIRED (2026-08-16).** Both halves are live: the safety-verdict half, and the panel-suppression half (the two bullets about 🟢 "Nothing to flag" and the Btw line) — see "The PANEL half" below for what shipped and its own tests. This line was stale for a few hours the same day it was written; corrected same session.

Two cheap, no-new-infrastructure signals, both now built:

1. **A new `SCAN_TOOL` field** (`identify.js`) asking Claude directly whether the ingredient panel looked cut off, curved out of frame, or continued past what's visible — distinct from `ingredients_legible`, which is binary and already conservative ("when in doubt, false") for genuinely unreadable text. This is the middle case: a real list WAS read, but it might not be the whole list. Targets what's probably the dominant real-world failure mode — a user's photo not capturing the whole label — not a database data-quality issue. **SHIPPED** as `panel_possibly_incomplete` → normalized to `panelIncomplete`, deliberately forced false unless the panel was also legible (the flag is meaningless on an illegible read, which already routes to branch B by a different mechanism).
2. **`rawLabelReason`/`splitGate`** (`ingredient-tagging.js:148`) — already computed today for every OFF/USDA structured-text scan, currently only used for a debug log line. Its `truncated_tail` and `fragment_hyphen` outcomes already detect a source string cut off mid-item, for free. Structured-source only, doesn't cover photographed labels. **SHIPPED** — read directly at the `evaluateVerdict` call site (`coverageInsufficient = panelIncomplete || splitGate === 'truncated_tail' || splitGate === 'fragment_hyphen'`) rather than copied into a second flag, so there's one definition of the condition.

**The verdict half, as shipped:** `evaluateVerdict`'s new `opts.coverageInsufficient` mirrors `weakSource` exactly — same asymmetry, same placement in both `evaluateDisclosure` and `evaluateWithProfile`, same "no `tag`/`source` on the uncertain object so the OFF auto-lookup correctly declines it", same NOT-cached treatment (a ❓ downgraded for a partial read must not stick to a product a later complete scan could answer with confidence). Deliberately mirrored rather than generalized into one shared "degraded confidence" mechanism: the two have different causes and different user-facing copy ("I read this from the web, not the ingredients label" vs. "I couldn't read the whole label"), and collapsing them would lose the distinction the copy depends on. `weakSource` is checked first when both are somehow true — tested explicitly rather than left to argument order.

**Tests:** `tests/coverage-insufficient.test.js` (9, structured as a deliberate parallel to `weak-source.test.js`), 4 in `identify.test.js` for the normalization (including the "model says true but panel was illegible → still false" case), and 3 in `rebuild-food.test.js` for the live wiring — one per detection signal (vision `panelIncomplete`, structured `fragment_hyphen`) plus the critical negative case: a real violation found in a partial read still renders ❌, never softened.

**The PANEL half — ✅ ALSO SHIPPED, same day, as a deliberately separate follow-up.** Built as its own change (not bundled into the verdict half above) because it's genuinely a different axis: `panel-facts.js` computation is untouched — both effects are RENDER/PICK-time concerns.

- **Empty sections say what happened, not a false-clean claim.** `renderPanelSection` (`verdict.js`) takes a new `coverageInsufficient` parameter — an EMPTY section (no facts at all) now prints *"Couldn't read enough of the label to check"* instead of *"🟢 Nothing to flag."* A section that DID find something is untouched (a fact found in a partial read is still a real fact). `renderExplainMorePanel` threads it through; `commands.js`'s "why" handler reads it off the why-snapshot the same way `singleIngredient` already does — absent (undefined) on any snapshot written before this shipped, treated as `false`/no-suppression, same graceful-degrade contract.
- **The Btw line is suppressed wholesale, not fact-by-fact.** At the `pickBtwFact` call site in `rebuild-food.js`: `panelForBtw && !coverageInsufficient ? pickBtwFact(...) : null`. Every Btw-eligible fact is sourced from either a nutriment reading or a tagged ingredient, and `coverageInsufficient` can mean either the ingredient list OR the nutrition panel was only partly captured — rather than trying to prove which specific fact's source data was the incomplete part, the conservative choice (same posture as everything else this build touched: fail toward showing less certainty, not more) is to drop the Btw line entirely whenever this state is true.

**Tests:** 2 new in `panel-render.test.js` (the empty-section copy swap, and the default-false no-op case), 1 new in `rebuild-food.test.js` isolating the Btw suppression specifically — a scan with BOTH a real violation (so the ❌ verdict itself proves the safety half is untouched) AND nutrition data that would otherwise clear the Btw bar, confirming the Btw line doesn't ride along while the violation still does. 2088 total, 0 failed.

**A third option, explicitly deferred, not scoped for the first build:** blur detection via the Laplacian-variance method (convolve the image with a Laplacian operator; sharp photos have high edge variance, blurry ones have low variance — a well-established, cheap CV technique that works even on small images). The appeal: it could run **before** the photo is even sent to Claude, catching an obviously blurry shot for free and asking for a re-shoot without spending a vision call at all — strictly better than the two options above on the cases it catches. The cost: this app runs on Cloudflare Workers, an edge runtime with no native image-processing library, so this means decoding the image and running a real convolution in-Worker — comparable new infrastructure to `barcode-decode.js` (the one existing WASM image-processing piece this app carries), not a quick add. Revisit once 1–2 are live and it's clear how much they're actually catching.

Sources checked: [Blur image detection using Laplacian operator and Open-CV](https://ieeexplore.ieee.org/document/7894491/), [Laplacian and its use in Blur Detection](https://medium.com/@sagardhungel/laplacian-and-its-use-in-blur-detection-fbac689f0f88), [HalalBench: A Multilingual OCR Benchmark for Food Packaging Ingredient Extraction](https://arxiv.org/pdf/2604.22754) (food-label OCR specifically: ingredient text is often 6–8pt, below the pixel-height most recognition models assume, and curved/flexible packaging distorts it further — context for why labels are hard, not a signal for "was the whole thing captured").

### Second-photo combine — ✅ SHIPPED, same day, the follow-up the copy change promised

The coverage.insufficient copy offers "send a clearer picture" — this makes that real instead of just a polite dead end. When a follow-up photo arrives, it's combined with the first into ONE Claude call (`identify.js`'s `SCAN_TOOL`) rather than answered from scratch, per Anthropic's own guidance that multiple images in one request are read as an ordered sequence and are both cheaper and more accurate than one call per image.

**Real design question worked through with the user before writing code: how does the app know a photo is "the rest of this label" and not a fresh scan of something else?** Three options were considered in sequence, each rejected for a stated reason before landing on the shipped design:
1. **A bare KV entry + time window** ("any photo within N minutes of the ask = continuation") — rejected: an unrelated second photo of a different product would false-positive just because it arrived soon after.
2. **WhatsApp's native reply/quote feature** (`message.context.id`) — fully deterministic, but needs new infrastructure this app doesn't have (capturing a sent message's WhatsApp ID, which `sendMessage` currently discards) and was rejected by the user as the wrong shape for this.
3. **Shipped: the AND of two signals, neither trusted alone.** `user.history_1_a` (the bot's own last reply) contains `COVERAGE_INSUFFICIENT_MARKER` (`verdict-eval.js` — the exact substring the copy is built from and the detection checks against, ONE definition so they can't drift apart) — meaning the bot's literal last message to this user WAS this specific ask, not just "recently." AND a `pending_photo:{phone}` KV entry (the cached first photo's bytes, 600s TTL) still exists. Neither signal alone is trusted: history match with no cached bytes (expired, or never written) degrades to an ordinary fresh scan, not a crash; a cached entry with no history match is left untouched (could be stale from an abandoned earlier attempt) and just expires on its own.

**Deliberately NOT a new `pending_action` state.** `pending.js`'s `ALLOWED_NEEDS` is a small, closed vocabulary `CLAUDE.md` calls out for care; "hold these bytes for a few minutes" is a plain KV cache with a TTL, the same shape `why:*` and `log:image:*` already use in this file, not a multi-step conversation state.

**What shipped:**
- `verdict-eval.js`: `COVERAGE_INSUFFICIENT_MARKER` exported, the coverage.insufficient `reason` text built from it.
- `identify.js`: `identifyImage` gained an optional `secondImage: { base64, mimeType }` param. Two images sent in one request, ordered first-photo-then-second (images before text, per Anthropic's placement guidance), with the model told explicitly these are two photos of the SAME label to read together, not two products. Barcode decode runs on the first image only — deliberate scope limit, not an oversight, since the second photo exists to capture more of the ingredient panel, not a new barcode.
- `rebuild-food.js`: detects the continuation before calling `identifyImage`, swaps in the cached (earlier) photo as primary with the new one as `secondImage`, deletes the consumed cache entry, and re-arms it with the NEWEST photo's bytes if still incomplete after combining — bounded to combining the two most recent photos at once, never accumulating three or more. A user who needs a third round is simply asked again, same as the first time.

**2026-08-18 update — storage moved off KV, the marker gate deleted.** `pending_photo:{phone}` KV key → a `pending_photos` Supabase table (migration 027, one row per phone, upserted, 10-min TTL; module `src/pending-photo.js`). Two live bugs, same class as `why`/`undo` (see PLAN_KV_STALE_READ_FIXES_2026-08-17.md §3): KV's ~60s edge cache could hide the write from a fast second photo (the write was also fire-and-forget `ctx.waitUntil`, now awaited), and the combine's READ was gated on `user.history_1_a` containing `COVERAGE_INSUFFICIENT_MARKER` — a KV-cached field worker.js never reconciles from Supabase, so a stale value silently skipped the combine. The gate is gone: every photo asks "is there a photo worth combining" directly of the row (cheap, one indexed lookup); a live row combines, no row degrades to a fresh scan. Postgres read-your-writes closes the timing half as a side effect.

**Tests:** 3 in `identify.test.js` (both images sent correctly ordered, the model told they're the same product, single-photo behaviour unchanged when `secondImage` is omitted), 5 in `rebuild-food.test.js` covering the full state machine — combine succeeds, no history match leaves a stray cache entry untouched, history match with an expired cache degrades gracefully, still-incomplete re-arms with the newest bytes, and complete-after-combining does NOT re-arm. 2096 total, 0 failed.

Also considered and rejected for now: escalating a flagged-unclear photo to a stronger model for a second vision pass. Technically simple (this app runs one fixed model everywhere, `claude-haiku-4-5-20251001`, no tiering exists), but it's a real cost/latency bet — a second, sequential, pricier-model call specifically on the worst photos, for an accuracy gain that isn't measured. Worth testing against a handful of real bad photos before committing to it, not assuming it helps.

### plainName coverage — 49 more tags, 50 of 124 total, ✅ SHIPPED same day

Step 5 scoped `plainName`/`aliasPlainNames` to `wheat` alone, deferring broader coverage "to step 10 alongside the spine resolver that will actually consume it" — that resolver has existed since step 10 (2026-08-16), so the deferral's own stated precondition was already met before this build started.

**Scope, chosen deliberately, not exhaustively:** FOOTNOTE-tier additives, dyes, preservatives and sweeteners, plus `soy`'s own `e322` case — the highest-value slice, not all 124 tags. Reasoning: `plainNameOf` already falls back to the raw printed label text, lowercased, which is CORRECT (no translation needed) for the large majority of tags whose aliases are already plain English ("sugar", "salt", "olive oil"). The only tags that actually need a `plainName` are ones whose matched alias is genuinely opaque — an E-number, an INS code, a chemical name — and those cluster almost entirely in the FOOTNOTE tier (additives/preservatives/dyes), which is also the tier most likely to be a genuine bulk, first-3-ingredient on a real packaged snack. The rare, small-quantity ALLERGY/RELIGIOUS-tier E-numbers (gelatin's `e428`, carmine's `e120`, shellac's `e904`, `l_cysteine`'s `e920`, `lysozyme`'s `e1105`, `beeswax`'s `e901`) were deliberately skipped — these are trace-quantity flavoring/glazing/stabilizing agents that essentially never land among a product's first 3 ingredients by mass, so the value of translating them is low regardless of how technical their names are.

**Two design mistakes caught and corrected before shipping, both from applying the SAME wrong instinct — a blanket tag-level `plainName` when a tag's aliases are actually several DIFFERENT things, not synonyms for one thing:**
1. `alcohol` — first draft set `plainName: 'alcohol'` at the tag level. Wrong: the tag's aliases include already-plain names like "vanilla extract" and "mirin" that must stay exactly as printed in the spine — the `footnoteLabel: 'alcohol'` field exists for a DIFFERENT purpose (the footnote aside, which deliberately surfaces "this is alcohol" regardless of the printed name); the spine's job is only to name an ingredient plainly, never to editorialize. Fixed to `aliasPlainNames: { ethanol: 'alcohol' }` — only the one genuinely jargon alias.
2. `pseudo_fibre_filler` — considered a blanket `plainName: 'a fibre supplement'`, then rejected outright (not shipped at all): its aliases (`chicory root`, `polydextrose`, `inulin`...) are five genuinely different specific ingredients, and a generic label would make an already-plain, already-specific printed name (e.g. "Chicory Root") LESS informative, not more.

**Where a tag's aliases really are one substance under different names, mapped as a blanket `plainName`:** `palm_oil` (palm kernel oil, palm olein, palmolein — all really are palm oil; reuses the `footnoteLabel` value already validated for the same tag), `vanaspati` (unifies the brand name `dalda` and `vegetable ghee` onto the term this app's India-focused audience already recognizes — deliberately NOT the more clinical "hydrogenated vegetable oil"), `kala_namak` (its own two aliases are the same salt).

**Where a tag's E-numbers cover genuinely DIFFERENT compounds, mapped individually rather than lumped — the file's own established discipline (the module header's gelatin/E441 story: "getting a numeric code backwards is worse than not having one"):** `sodium_benzoate` (E211→sodium benzoate, E210→benzoic acid, E212→potassium benzoate — three different preservatives sharing one tag), `sodium_nitrite` (E250 vs E251→sodium nitrate), `msg` (E621→MSG, E622→monopotassium glutamate, a genuinely different salt), `sulfites` (six distinct sulfite salts, each E/INS code mapped to its own name), `stearic_acid` (magnesium/calcium stearate left deliberately UNMAPPED — real, different salts, not renamed the same way `glycerol`/`glycerin` are the same substance). One E-number↔name mapping (`polysorbates`: E432=20, E433=80, E434=40, E435=60) verified against external sources before writing it in, same discipline as the module's own gelatin/E441 precedent, rather than trusted from memory.

**Acronyms translate in the informative direction, not the intuitive one:** BHA/PGPR/CMC/SSL/TBHQ already ARE the recognized short forms — their own full chemical names (`butylated hydroxyanisole`, `polyglycerol polyricinoleate`...) are MORE jargon, not less, so those map back to the short acronym, same direction as the E-number mappings.

**A real bug caught by the tests, not assumed correct:** `plainNameOf`'s `cap()` only capitalizes the sentence-initial character — it does not force-lowercase the rest. First test drafts asserted `"Msg and salt."`/`"Sugar and bha."`; the real (better) output is `"MSG and salt."`/`"Sugar and BHA."`, correctly preserving acronym capitalization. Fixed the test assertions, not the code — the code was right.

**Tests:** 8 new in `panel-render.test.js` across both passes (7 + 1 for the `hing` fix), run through the real `computePanelFacts` → `renderExplainMorePanel` spine pipeline (not `plainNameOf` in isolation) — an E-number resolves correctly, `palmolein`/`palm kernel oil` both resolve to "palm oil" (the doc's own worked example, now actually true for more than `wheat`), `vanaspati`/`dalda` and `asafoetida`/`hing` each unify, distinct compounds stay distinct (`magnesium stearate`, `E250` vs `E251`), an already-plain alias on a mixed tag (`soy`'s `tofu`/`edamame`) is left untouched, and a genuinely un-mapped jargon tag (`interesterified_fat`) degrades to the raw label text honestly. A separate, already-shipped fix (same day, own commit) also lives in this file: `plainNameOf` built its matching regex without escaping special characters — a literal `.` in an alias like `"red no. 40"` acted as "match any character" rather than a literal period. Pre-existing since `wheat`'s own `aliasPlainNames` (step 5); it just never happened to contain a metacharacter before this pass added some. Fixed with a standard escape; 1 dedicated test proves the bug was real (confirmed failing with the fix reverted, passing with it restored). 2104 total, 0 failed.

**Same-day follow-up pass (2026-08-16), one more real find:** re-checked the remaining tags for anything this first sweep missed. `hing_compounded`'s alias `asafoetida` (the scientific/Western name) now maps to `hing` — this app's India-focused audience overwhelmingly recognizes the latter, same reasoning as `vanaspati`. Also corrected an undercounted total: the first pass's own commit said "34 tags," but `soy` and `alcohol` were missed by a grep with too narrow a context window (their `aliasPlainNames` sit several lines after `id:` on a multi-line entry) — both were genuinely shipped, just miscounted. True total after both passes: 38 new tags, 39 of 124 including `wheat`.

**Third pass, same day — the full sweep of the remaining 85 tags.** Went through every tag with no `plainName`/`aliasPlainNames` at all and applied the same rule as every prior pass: only map an alias that's genuine jargon (an E-number/INS code, a Latin/scientific name, a technical protein name) hiding behind an already-plain, already-specific printed alternative — never merge genuinely distinct things. 11 real finds:

- `gelatin`: `e428`/`ins 428`/`hydrolyzed collagen` → `gelatin` — `kosher gelatin`/`bovine gelatin`/`fish gelatin` deliberately left unmapped, since the animal source is real information, not jargon to translate away (same "genuinely different things" rule as `stearic_acid`'s magnesium/calcium salts).
- `carmine`: only the bare `e120` → `carmine` — `cochineal`/`natural red 4`/`crimson lake` are already-recognised printed names, left as-is.
- `shellac`: `e904`/`confectioner's glaze`/`resinous glaze` → `shellac` — neither glaze euphemism says "shellac," so both count as real jargon here, unlike carmine's case.
- `l_cysteine`: `e920` → `L-cysteine`.
- `lysozyme`: `e1105` → `lysozyme`.
- `beeswax`: `e901` → `beeswax`.
- `vitamin_d3_lanolin`: `cholecalciferol` → `vitamin D3`.
- `honey`: `mel` (the Latin/pharmacopeia name) → `honey`.
- `milk_solids`: `lactalbumin`/`lactoglobulin` (named milk proteins, not obviously "milk" to a non-technical reader) → `milk protein` — the rest of this tag's large alias set (cheese, cheddar, yogurt, kefir...) are already distinct, already-plain dairy product names, left untouched.
- `peanut`: `arachis oil` (the Latin genus name) → `peanut oil` — `groundnut`/`moongphali` are already-recognised plain synonyms, left as printed.
- `sesame`: `gingelly oil` (a regional term this audience may not connect to sesame despite being India-focused) → `sesame oil` — confirmed against the tag's own pre-existing `aliasAttributes` comment, which already documented "gingelly oil is the same product as sesame oil."

**Fourth pass, 2026-08-18 — 5 more tags (55 of 125 total).** Re-swept the remaining 75 unmapped tags with the same rule — only map an alias that's genuine jargon hiding behind an already-plain, already-specific alternative. 5 real finds, all `aliasPlainNames` (per-alias, never a blanket `plainName`):
- `egg`: `albumin`/`albumen`/`ovalbumin` → `egg white` — the technical names for egg white protein, same class as `milk_solids`' lactalbumin → milk protein. `meringue`/`egg white`/`egg yolk` stay as printed.
- `egg_binders`: `globulin`/`livetin`/`vitellin` → `egg protein` — named egg proteins, not obviously "egg" to a non-technical reader.
- `whey_casein`: `caseinate` → `casein` — "caseinate" is the technical name for a casein salt; `whey`/`casein` themselves are already plain.
- `bone_char_sugar`: `natural charcoal-filtered sugar` → `bone char sugar` — a deliberate reconsideration of this tag's "left unmapped" listing in the paragraph below: that decision correctly declined a TAG-level `plainName` (there is no simpler term than "bone char sugar" itself), but the EUPHEMISM alias is the exact `shellac` "confectioner's glaze" class — the spine must not echo a marketing phrase that hides the animal filter when the tag's own honest meaning is the plainer word.
- `olive_oil`: `evoo` → `extra virgin olive oil` — a recipe-abbreviation acronym, translated toward the full plain form (the same direction as the BHA/BHT mappings).

Explicitly checked and left fully unmapped, with the same "genuinely distinct things" reasoning already established: `tree_nut` and `shellfish` (each alias names a real, different species — merging them to a category word would make an already-specific printed name less informative), `rennet_animal`/`pepsin_lipase`/`isinglass`/`bone_char_sugar` (no simpler common term exists, same as `interesterified_fat`), `natural_gums`/`yeast_fermented`'s gum aliases (established in build step 7 as already the common printed names), `barley`/`potato`/produce and spice tags with Hindi/regional aliases (`aloo`, `jau`, `til`, etc. — this audience already recognises them, same rule as `traditional_sugar`), all 7 `cross_contamination:*` tags (already plain-English advisory sentences), `corn_starch`/`modified_starch`/`maltodextrin` (`dextrin` left unmapped — related to but not identical with maltodextrin, and this file's own rule is to never force an inaccurate simplification).

12 new tests in `tests/panel-render.test.js`. True total after three passes: 49 new tags, 50 of 124 including `wheat`. 2123 total, 0 failed.

Explicitly checked and left alone in this follow-up, with reasons: `egg_binders` (`globulin`/`livetin`/`vitellin` — genuinely obscure protein names, but trace-quantity and allergy-tier, same low-value reasoning as the skipped allergy E-numbers), `milk_solids`/`whey_casein`/`ghee_butter_cream` (aliases are real, DIFFERENT specific dairy products — cheese, yogurt, butter — not synonyms for one thing, same "don't conflate distinct ingredients" rule that corrected the `alcohol`/`pseudo_fibre_filler` mistakes), `traditional_sugar` (jaggery/gur/khand/khandsari/misri — already the terms this audience recognizes, translating them would go the WRONG direction, same logic that chose `vanaspati` over "hydrogenated vegetable oil"), `natural_flavors_opaque`/`lecithin_unspecified`/`egg_lecithin`/`albumen_glaze`/`mayonnaise` (aliases already plain English).

**Left for a future pass, not solved here:** the remaining ~85 tags. No signal yet that any of them are actually needed — this was scoped by reasoning about likely first-3-ingredient frequency, not by measuring real spines against real labels.

### Step 15b retrospective — the bigger gap was a bare product NAME, not a pasted list

Step 15 (above) closes the gap for someone who pastes a labeled ingredient list. It does nothing for the far more common real phrasing: "can I eat Oreo?" — a product NAME, no label text at all. Before this, that question had NOTHING grounding it: no lookup of any kind ran for text, so Claude answered straight from its own training-data memory of the product (`USE_CASE_GENERAL`, `prompts.js`) — unverified, possibly stale, possibly wrong. This is a bigger real-world lever than step 15, since "can I eat X" is a far more common message shape than a pasted label, so it shipped first, same day.

**What it does.** A new fast path in `rebuild-food.js`, text-only, sitting right after the existing known-INGREDIENT dictionary fast path (which handles a bare single tag like "is honey vegan"). When that one misses, and the message is short (≤50 chars, ≤1 `?` — the same conservative gate the dictionary path already uses) and `classify.js` extracted a `food_text` candidate, this fires `lookupIngredientsByName`/`lookupUsdaByName` (OFF/USDA, real product database, by-name search) — the SAME functions branch B (image, illegible label) already uses, just never previously called from text. A hit runs through the identical downstream pipeline branch B uses: local split, `extractIngredientsFromLookup` (with the same model-veto-override guard branch B has, for when the extraction model says "nothing found" but the local splitter already parsed a clean list), `retagAgainstWatchlist`, then the real code-computed `evaluateVerdict`/`renderVerdict` — not a JSON-Claude-prose scan, not a name match against training data. A miss (no OFF/USDA record) falls straight through to today's existing Claude-prose behaviour, unchanged — never a dead end of its own.

**`classify.js`'s `extractFoodText` also widened** (per an explicit ask to cover "variations of can I eat X"): added `should i (eat/have/drink/take)`, `does`, `will` as recognized openers, and `have`/`contain`/`work` as recognized tail stop-words — so "does Oreo have milk in it", "will Oreo work for me", "should I eat Oreo" now extract `food_text` too, not only the original `can i eat/is/are` shape. Checked against the existing standalone `tests/test-classify.js` (42/42 still pass) and the guard `\bwhat time\b` regex is untouched. A DELIBERATE non-fix: no bare-word fallback (a lone "Oreo?" with no verb opener still returns no `food_text`) — that would also fire on ordinary short chat replies ("ok", "thanks", "sure"), paying for a live OFF+USDA lookup on messages that have nothing to do with a product. The opener-based gate keeps this to messages that already have a recognizable question shape.

**Follow-up same day: `RE_FOOD_INTENT` widened to match.** `extractFoodText` (what pulls the product name OUT) and `RE_FOOD_INTENT` (what decides whether a message counts as "clearly about a specific food," used for the pachkhan-vs-food fork during a fasting conversation and the offtopic guard) are two separate regexes, and only the first was widened above. Without this follow-up, "does Oreo have gluten" asked *during a fasting conversation* would have kept routing to pachkhan (general rules) instead of food (the specific product), losing the product mention — a message with no fast word reaches the default food journey either way, so the common "can I eat Oreo?" case never depended on this. Added `should i (eat|have|drink|take)`, `does .* (have|contain)`, `will .* work` — deliberately narrower than `extractFoodText`'s bare `does`/`will` openers, since this regex is a real routing decision (send to pachkhan or food) rather than a best-effort extraction with a safe fallback on any miss, so a bare `does`/`will` here would risk misrouting an ordinary fasting-rules question. `tests/test-classify.js` still 42/42, full suite 2110/2110.

### Step 15c — bare-brand-name disambiguation, ✅ SHIPPED same day: never guess, ask which one

Live verification of step 15b (against the real, non-mocked OpenFoodFacts API, not assumed) found a real gap: `lookupIngredientsByName('Oreo', env)` always misses. Not a data problem — `productNamesExactlyMatch`'s own step 3 rejects any query with zero *significant* tokens beyond the brand (`claudeSig.size === 0`), and a bare brand name by definition has none. Real OFF data confirms there genuinely are several distinct products under one brand ("OREO ORIGINAL", "Oreo Chocolate", "Oreo Double Creme" — all real, all different ingredient lists), so guessing one would be a real, avoidable risk. Explicit instruction: never guess — ask the user which one.

**New: `findBrandOnlyCandidates(productName, env)`** (`off-lookup.js`). Confirms the miss really is the brand-only case (not "OFF has nothing at all"): searches OFF, keeps only candidates whose brand token overlaps the query AND whose own name carries zero significant tokens against that brand (the identical filter `productNamesExactlyMatch` uses, so this can't flag a case that function would have resolved on its own), requires real ingredients text, dedupes, caps at 4. Verified against the real API: "Oreo" returns 4 genuine distinct products.

**New `pending_action` need: `product_pick`**, added to `pending.js`'s `ALLOWED_NEEDS` following `city_pick`'s exact shape — `choices` is a plain array of product-name strings, validated with the existing `isValidTagChoices` helper (no new validator needed), 30-minute TTL (tied to one just-asked question, not a browsing session, same convention as `rule_remove_pick`/`food_followup`). `rebuild-food.js`'s product-name fast path sends a list picker on a confirmed brand-only miss — row ids ARE the product names (CLAUDE.md's no-numbering rule) — and arms the pending instead of falling through to Claude prose.

**Resolution: re-enter the normal pipeline, don't reimplement it.** `pending-registry.js`'s new `resolveProductPick` matches the reply against `pending.choices` and, on a match, calls `handleRebuildFood` again with the disambiguated name as if the user had typed it themselves — deliberately not a hand-rolled second copy of the lookup/tag/verdict pipeline. An unrecognized reply falls through (`return false`) rather than guessing, same discipline as every other picker in the registry.

**Known limitation found via live verification — ✅ FIXED, 2026-08-16 follow-up.** A candidate whose own name is just brand + a generic marketing word (`"OREO ORIGINAL"` — `"original"` is itself one of `off-lookup.js`'s own `GENERIC_NAME_TOKENS`) could loop back into the SAME ambiguity when the picker's choice was re-queried by name, because it also carried zero significant tokens. Confirmed live before the fix: picking "OREO ORIGINAL" from the offered list still missed `lookupIngredientsByName` on retry.

**Fix:** `lookupIngredientsByName`'s gate now also accepts an exact, case-insensitive match against the candidate's OWN `product_name` — not a loosened fuzzy match, exact string equality against a name OFF itself returned, which can never introduce a wrong-product risk the way a token-overlap heuristic could. Re-verified live against the real API after the fix: querying `"OREO ORIGINAL"` now hits, real ingredients returned. 2 new tests in `tests/off-lookup.test.js` — the exact-match acceptance, and a negative case proving it still requires the literal string to match (an exact match against the WRONG candidate name is still rejected).

20 new tests across `tests/off-lookup.test.js`, `tests/pending.test.js`, `tests/pending-registry.test.js`, `tests/rebuild-food.test.js`. 2143 total, 0 failed.

**Cost.** One name lookup (OFF + USDA in parallel, ~2s budget each) plus one `extractIngredientsFromLookup` Claude call on a hit — same cost shape as branch B's own name-lookup rank, not a new cost category. A miss costs the two lookups, then falls through to the existing single Claude prose call exactly as before — one extra network round-trip on a miss, not a doubled Claude bill.

**Tests.** 5 new tests in `tests/rebuild-food.test.js`: OFF hit renders a real verdict with zero prose calls; USDA fallback when OFF misses; a genuine miss falls through to the unchanged prose path; a long/multi-clause message never attempts the lookup at all (gate proven, not assumed); the model-veto-override guard. 2110 total, 0 failed.

### Step 15 retrospective — shipped exactly the planned shape below, plus one integration decision

Shipped as-planned: gated on the exported `LEADING_LABEL` (now exported from `ingredient-split.js` specifically so the gate and the splitter's own strip use the identical pattern, no drift risk), `splitIngredientText(text)` runs directly on the raw message, and a `usable: true` result tags via `retagAgainstWatchlist` and sets `preExtractedIngredients` — no `extractIngredientsFromLookup` call, no `callClaude` call, genuinely zero model calls on this path.

**One integration decision not fully specified above:** where this sits relative to step 15b (the by-name product lookup, shipped the same day, just before this). Order is: labeled-list check first, then by-name lookup, then Claude prose — a labeled paste is a stronger, cheaper-to-confirm signal (pure pattern match, no network call) than a guessed product name, so it gets first refusal. Both still degrade to the next tier on any miss, never a dead end.

4 new tests in `tests/rebuild-food.test.js`: a labeled list renders a real verdict with zero Claude/lookup calls; a clean list renders a real ✅ (not a stale "nothing to check" line); an ordinary comma-containing sentence with no label never triggers the splitter, proving the false-positive guard holds; an unparseable labeled message (`"Ingredients:"` with nothing after it) falls through to the next tier, never a dead end. 2114 total, 0 failed.

### Text ingredient-list extraction — options considered 2026-08-16, not yet built or decided on

Build step 14's first slice (typed questions reaching the code-computed engine) turned out to have near-zero real-world reach, confirmed live on staging, not assumed: `buildSystemPrompt` never actually instructs Claude to emit `INGREDIENTS_JSON` for a text message — `ALL_USE_CASES` (`utils.js:30`) never includes `INGREDIENTS_JSON_INSTRUCTION` (`prompts.js:624`), and `USE_CASE_LABEL_SCAN`'s own `FORMAT` section is the only real output instruction Claude gets, and it describes exclusively the legacy `✋ NOT SAFE`/`*Ingredients:*`/`✗`/`✓` prose format. A real staging test — a typed message with a genuine ingredient list — confirmed this: Claude answered entirely in the old prose format, no JSON, `taggedIngredients` empty, `useNewEngine` never fired. `parseIngredientsJson` running on text was never the gap; there was simply nothing upstream ever producing what it's waiting for.

**The chosen direction, not yet built:** extraction should NOT go through Claude at all for the common case. `ingredient-split.js`'s `splitIngredientText` already does exactly this job, purely in code, for OFF/USDA raw label text — bracket-aware comma splitting, a leading `"Ingredients:"` label strip (`LEADING_LABEL`), advisory-clause extraction (`ADVISORY_SPLIT`), a non-Latin-script refusal (`MIN_LATIN_RATIO`) so it never hands the verdict engine a list it can't actually read. This matches a rule the codebase has already declared for itself (`PRD-verdict-message.md` §9): "Detection stays a lookup table. A table can be diffed and tested; a model can't."

**Planned shape:**
1. Check the user's typed message for the same `"Ingredients:"`-style label `LEADING_LABEL` already recognizes.
2. If found: take everything after the label, run it through `splitIngredientText`, same as OFF text gets.
3. `usable: true` → tag via `retagAgainstWatchlist`, run the SAME code-computed engine image branch A uses. Zero Claude calls for extraction.
4. No label found, or `usable: false` → fall through to today's existing prose call, unchanged.

**Honest limitation, accepted rather than solved:** only catches messages with an explicit label. `"sugar, salt, gelatin"` with no header isn't caught — a real gap, but a deterministic, testable boundary rather than a fuzzier heuristic that could misfire on ordinary conversation containing commas. Extending it is a separate, later decision, not bundled into a first build.

**Considered and set aside for now, not rejected outright:** a forced Claude structured-extraction call, the same shape as `extractIngredientsFromLookup` (`identify.js:359`, itself modeled on `SCAN_TOOL`). Would catch label-less lists too (via an `ingredients_found` boolean, same anti-hallucination discipline as the image tool), but adds a real cost/latency tradeoff: a text message that ISN'T a real ingredient list would pay for the extraction call AND still fall through to the prose call, two calls instead of one, for a mix of "pasted a list" vs. "asked a general question" that hasn't been measured. Worth revisiting once the pure-code version is live and its real miss rate is known.

---

## Testing

### The benchmark — ✅ SHIPPED (build step 2), partially

`tests/fixtures/benchmark-products.js` + `tests/benchmark.test.js`.

**What it does.** 16 real products, each carrying its printed ingredient list and per-100g nutrition. Every fixture runs through the **real** tagging path — `retagAgainstWatchlist` → `findTagByAlias` — never hand-picked tag ids. That distinction is the whole value: a benchmark that hand-tags its own fixtures can only catch verdict-logic bugs, never tagging bugs.

Split in two:

- **SAFETY** — real, passing assertions against `evaluateVerdict`, which ships today. Kimchi's hidden fish sauce trips both Vegan and Fish allergy; vegetable ghee no longer trips Dairy-free while real ghee still does; instant noodles trip Jain; whole oats are clean on every profile. Plus a determinism check that every fixture tags identically twice.
- **PANEL** — 14 `it.todo`s, one per behaviour the unbuilt pillars must produce. They report as *pending*, never as passing, so nobody can mistake unbuilt panel work for done work. Flip each to a real `it()` as its build step lands. **Do not write a fake assertion to turn one green early.**

`SPEC_TABLE_IDS` in the fixture file cross-checks against the "Cases every new rule needs" table below, so the two documents cannot drift apart silently.

**What it does not do yet, honestly:**

- **16 products, not 50.** Extend by *adding* entries. Never edit what an existing entry expects — a benchmark edited to match new code is a mirror, not a benchmark.
- **No OCR-error or long-list fixtures yet**, and no missing-nutrition fixture.
- **`totalCarb_100g` and `energy_100g_kcal` are captured but still unused** — build step 8 added the real fields (`carbs`/`energy` in `normalizeOff`/`normalizeUsda`) and `fibreCarbRatio()`. `panel-facts.js` (build step 9) doesn't consume `carbs`/`energy` or `fibreCarbRatio()` directly yet either — its sugar/fibre facts use the simpler `LOW_FIBER_SOLID` threshold already live in `evaluateClaims`. Wiring the ratio in for a genuinely 2×2 sugar read is real, deferred work. **Explicitly left alone in the 2026-08-16 small-items follow-up:** `SUGAR-NO-FIBRE`'s exact bar (the flat `LOW_FIBER_SOLID` threshold) was re-measured against 599 real products in build step 13 to bring the RED/MAYBE rate to 14.3%. Swapping in `fibreCarbRatio()` would change which real products land in which quadrant — a genuine behavior change to a number this project has treated with real care, not a code cleanup. Needs its own re-measurement pass before it ships, same discipline step 13 itself followed.
- **Photo-level stability is not tested.** The shipped stability test proves tagging is deterministic *downstream of extraction*. Upstream — Claude reading a photo — is untested and needs real images: same product, five photos, same result. That test will find more bugs than all the unit tests combined, and it does not exist yet.

### Still to build

- Whole foods, packaged snacks, protein products, drinks, ready meals — broaden coverage toward 50
- Edge cases: compound ingredients, E-numbers, INS codes, Indian names, alternate spellings, OCR errors, long lists, missing nutrition data
- False positives: run the regex patterns against ordinary foods

### Cases every new rule needs

The benchmark set has to contain a product for each of these, or the rule that handles it is untested:

| Case | Product | What must happen |
|---|---|---|
| Natural sugar, high fibre | Date & almond bar | 🟢, never 🔴, despite ~60g sugar |
| Natural sugar, no fibre | Orange juice | 🟡, not 🟢 |
| Added + natural together | Fruit bar with rice syrup | Names the syrup, doesn't claim the whole figure is added |
| Fortified | Fortified atta | Vitamins excluded from the additive count |
| Condiment | Chaat masala | Per-100g sodium doesn't dominate the message |
| Low-carb | Cheese | Fibre ratio doesn't compute; no false flag |
| Ghee-based | Pure ghee | 🟢 `stable_fat` suppressed, fat named in the 🟡 |
| Kimchi | Any commercial jar | Fish sauce caught; not a clean ✅ for a vegan |
| Half-read label | Deliberately cropped photo | ✅ becomes ❓; no "Nothing to flag" anywhere |
| No profile | Any product, new user | All four sections render; no safety section |

### Two guard tests

**Verdict-bearing snapshot.** Hard-code the list of tag ids allowed a non-empty `category` (67 as of build step 7 — `kimchi` joined the list; every other step-7 addition is footnote tier). Any new tag that gains one fails until someone edits that list on purpose.

```js
expect(TAG_LIST.filter(t => t.category.length).map(t => t.id).sort())
  .toEqual(VERDICT_BEARING_TAGS);
```

**Attributes can never grant a restriction.** Assert `triggersForCategory` and `effectiveRestrictions` never read `attributes`.

Together these make it impossible for a panel tag to become a verdict by accident — which is the one failure mode that would break the profile guarantee.

---

## Build order

Each step lands alone. **Only steps 1, 4, 8a, 10 and 11 change anything a user sees** — everything between them is invisible, so when something breaks you know which step did it.

| # | Step | User-visible? |
|---|---|---|
| ~~1~~ | ~~**The two live bugs**~~ — **✅ SHIPPED.** Fixed as `WORD_GUARDS` entries in `watchlist.js`: `ghee: { before: ['vegetable'] }` and `lecithin: { before: ['sunflower'] }`. Both left **untagged** rather than pointed at a trans-fat tag — that tag doesn't exist until step 7. 6 tests in `tests/watchlist.test.js`. | Yes — fixed two wrong ❌ |
| ~~2~~ | ~~**Benchmark set**~~ — **✅ SHIPPED** as `tests/fixtures/benchmark-products.js` (16 products) + `tests/benchmark.test.js`. See "Benchmark" below for what it does and doesn't yet cover. | No |
| ~~3~~ | ~~**`ruleSetVersion`**~~ — **✅ SHIPPED** as `src/rule-set-version.js`, wired into `buildCacheKey` and `writeWhySnapshot`. See "Cache invalidation" §4. | No |
| ~~4~~ | ~~**Allergen aliases**~~ — **✅ SHIPPED.** 10 fish species (`fish_derivatives`), `soya`/`tofu`/`tempeh` (`soy`), 6 tree nuts, `albumen` (`egg`), `crayfish` (`shellfish`), `yogurt`/`yoghurt`/`butterfat`/`lactalbumin`/`lactoglobulin` (`milk_solids`), `mawa` (`paneer_khoya_curd`, not a bare dairy tag — same product as khoya), 10 wheat species + `suji` (`wheat`). Commonwealth sweep found a third instance of the spelling-gap bug: `natural_flavors_opaque` (Jain/BAPS) had only the American spelling despite its own `phrase` field using the British one. 8 new spot-check tests in `tests/watchlist.test.js`, plus the two `it.todo`-style benchmark fixtures (`canned_tuna`, `soya_chunks`) flipped to real end-to-end assertions. Every addition checked against §3.2's collision rule before landing — `chestnut` in particular, verified safe against `other_root_veg`'s `water chestnut` alias by list order. | Yes — fixed real gaps |
| ~~5~~ | ~~**`attributes`, `aliasAttributes`, `plainName`**~~ — **✅ SHIPPED.** 11 tags from §3.2's table: `wheat`, `barley`, `potato`, `honey`, `soy`, `sesame`, `ghee_butter_cream`, `lard_tallow` (attributed with nothing — see below), `sulfites`, `natural_flavors_opaque`, `ribonucleotides`. Three real corrections found while implementing, all now reflected in §3.2 above: (1) `lard` is saturated fat, not `trans_fat` — the original table row was wrong; (2) `barley` and `potato` needed the SAME default-vs-alias-override split as wheat, which §3.2's table had missed by giving them a flat attribute; (3) adding `'potato starch'`/`'potato flakes'` as literal aliases (needed so `aliasAttributes` has a string to key off) broke the existing `WORD_GUARDS` exclusion for "sweet potato" — caught by the pre-existing regression test, fixed by extending the guard to the new alias strings. `plainName`/`aliasPlainNames` scoped to `wheat` only (the flagship worked example) — broader coverage deferred to step 10 alongside the spine resolver that will actually consume it, rather than guessing ~40 translations with nothing to test them against. **Broader coverage shipped 2026-08-16** (49 more tags across three passes, 50 total of 124) — see "plainName coverage" below. Both §"Two guard tests" landed: the verdict-bearing snapshot (66 tags, hard-coded) and a `Proxy`-based structural test proving `triggersForCategory` cannot read `.attributes`/`.aliasAttributes` even by accident — verified to actually catch a violation, not just pass vacuously. 11 new tests in `tests/watchlist.test.js`. | No |
| ~~6~~ | ~~**Position + compound parsing**~~ — **✅ SHIPPED**, and then merged (same day — see "Merge history" below). `splitIngredientText`'s own `ingredients` output now carries `position` (1-based), `PRIMARY`/`SECONDARY`/`MINOR` `bucket`, and a `subIngredients` array for anything found inside a bracket group, each sub-ingredient inheriting the PARENT's position — exactly §2.3's "the sugar above is position 1, not position 2." `bucketFor`/`ingredientCounts`/`ingredientCountLine` are exported from `src/ingredient-split.js`. `ingredientCountLine` gives the "23 ingredients, plus 10+ inside them" line, rounded down to the nearest 5, never exact — a further-nested bracket is deliberately left unrecursed (one level only, matching the splitter's own philosophy), so an exact number would overstate the parsing's real precision. Validated against a real fixture: `britannia_good_day`'s "Edible Vegetable Oil (Palm Oil)" correctly surfaces palm oil at PRIMARY position — the exact live pattern `PRD-verdict-message.md`'s footnote work found independently. Tests merged into `tests/ingredient-split.test.js` (49 total), including one asserting a compound item is still exactly ONE array entry after the merge — the safety-shape invariant the whole design hinges on. | No |
| ~~7~~ | ~~**New footnote tags**~~ — **✅ SHIPPED.** 28 new footnote tags, all `category: []`, every one run through §3.3's three-part check individually before landing. 4 existing tags gained new aliases instead of new tags (the exact trap §3.3 exists to stop) — `milk_solids` (kefir), `soy` (natto), `yeast_fermented` (sauerkraut, achar, pickle) — plus one standalone new tag, `kimchi`, that needed its own judgment call: see below. **Both open questions this step originally flagged were answered the same day** — Parth: "they do count as Jain," for both. (1) Cassava/tapioca root and its starch (tapioca starch, sabudana, sago) merged into `other_root_veg`, same root+starch-in-one-tag shape `potato` uses — the standalone `tapioca_starch` footnote tag this step first created was folded in and no longer exists on its own. (2) Xanthan gum and gellan gum moved onto `yeast_fermented` alongside vinegar (same bacterial-fermentation production category); guar/locust bean/acacia gum are not fermentation products and correctly stayed on the plain `natural_gums` footnote tag. `vanaspati` also picks up `vegetable ghee` — the tag build step 1's `WORD_GUARDS` fix explicitly deferred until this tag existed. 21 new tests across `tests/watchlist.test.js` and `tests/verdict-eval.test.js`, including end-to-end `evaluateVerdict` proof (not just alias resolution) that a Jain profile now gets a hard ❌ on tapioca and on xanthan gum, and stays ✅ on guar gum. | No |
| ~~8~~ | ~~**Total carbohydrate and energy**~~ — **✅ SHIPPED.** `carbs`/`energy` added to `normalizeOff`/`normalizeUsda` in `nutrition-claims.js`, same per-field plausibility-bound discipline as the existing fields (100g/100g carb ceiling, 900 kcal/100g energy ceiling — past pure fat's ~884, catches a kJ-into-kcal unit mix-up). `fibreCarbRatio()` also landed — the spec's one deliberate unsourced number, floored at 10g carbs/100g so cheese/meat/oil never false-flag, returns `null` on any missing field rather than a misleading ratio. **The "CONTAINS:" statement parser also shipped**, as its own module (`src/contains-statement.js`) rather than folded into `ingredient-split.js` — a real reason, not a preference: that file's splitter bails on empty/non-Latin-script text *before* it ever reaches advisory-clause extraction, and a "Contains:" line is very often printed in English even on an otherwise foreign-script panel (found while implementing, not assumed). Splits the clause into individual terms and matches each one against the real watchlist — genuinely better than the existing "may contain" cross-contamination path, whose own documented limit is that a combined multi-allergen clause matches nothing at all. Neither piece is wired into the live scan path yet — that's real, safety-adjacent integration work (verdict-cache, why-snapshot, live testing) deserving its own pass, not something to splice in as a side effect of adding a data-capture module. 21 new tests across `tests/nutrition-claims.test.js` and the new `tests/contains-statement.test.js`. | No |
| ~~8a~~ | ~~**Wire `parseContainsStatement` into the live scan path.**~~ — **✅ SHIPPED**, plus both originally-deferred follow-ups (`allergens_tags`, vision-path `contains_statement_text`) shipped same session. See retrospective below. **Not yet verified against live OFF records — tracked as `it.todo`s in `tests/contains-statement-live-verification.test.js`, needed before this reaches prod.** | **Yes — new allergen source** |
| ~~9~~ | ~~**`panel-facts.js`**~~ — **✅ SHIPPED** as `src/panel-facts.js`, `computePanelFacts({ ingredients, nutriments, isLiquid })`. Pure, no I/O, ranked output, not wired anywhere yet — see retrospective below. | No |
| ~~10~~ | ~~**Explain more**: five sections, spine, sourcing footer, swap button.~~ — **✅ SHIPPED AND WIRED.** `commands.js`'s "why"/"details" handler now calls `renderExplainMorePanel` instead of `renderWhyExplanation` — this is a LIVE, user-visible change. See "Wired live" retrospective below for what's still owed before prod. | **Yes — live now** |
| ~~11~~ | ~~**Unify the Btw line** onto the panel ranking.~~ — **✅ SHIPPED AND WIRED.** Deletes `visibleNutrient` AND `btwNutritionLine` (Cleanup C5, extended — see retrospective). Changes what a ✅ says, and — a real reversal made explicit, not a spec typo — what a ❓ says too. | **Yes — real risk, see retrospective** |
| ~~12~~ | ~~**Reconcile the ingredient-count rule.**~~ — **✅ SHIPPED AND WIRED.** Narrower than a straight port of the old guard — see retrospective. | No |
| ~~13~~ | ~~**Re-measure the Btw firing rate.**~~ — **✅ SHIPPED.** Salt's own trigger REPLACED, not merely re-measured — see retrospective below. Sugar/satfat/trans-fat bars untouched. | **Yes — changes what "high in salt" means** |
| 14 | **Migrate the prose verdict path** — see Cleanup C2. **FIRST SLICE SHIPPED AND WIRED**, 2026-08-16 (see retrospective below): typed ingredient questions that DO get tagged now use the same code-computed engine an image scan does. The legacy prose-correction block is NOT deleted — it's still the real fallback for text with no taggable ingredients, and branch B / the image legacy path are untouched. Full migration remains open. Confirmed live on staging that this slice currently has near-zero real reach — see step 15. | **Yes — real risk, see retrospective** |
| 15 | **Text ingredient-list extraction, in code, no Claude call** — **✅ SHIPPED**, 2026-08-16. See "Text ingredient-list extraction" above for the design, and the retrospective just below it for what actually shipped. | **Yes — real answers from a pasted list, zero Claude calls** |
| 15b | **Known-PRODUCT text fast path ("can I eat Oreo?")** — **✅ SHIPPED**, 2026-08-16, same day as the step-15 conversation. See retrospective below. | **Yes — real data instead of Claude's training-data memory** |

### Build step 13 retrospective — the 599-product dataset never existed as a file, and salt got a real rule change

**Started from a wrong premise, corrected before any code:** the plan going in was "the 599-product dataset is gone, we'll never have it, so re-measure via live production telemetry instead" (a new Supabase migration + logging at the `btwPick` call site, waiting for real traffic). That premise was wrong — `PRD-verdict-message.md:1229-1234` documents the original number came from a **throwaway script sampling OpenFoodFacts' public API directly** ("no credentials and no DB access"), never a stored file. Re-reading that section before building anything caught this, so the live-telemetry plan (real cost: a schema migration in two Supabase projects, code with no payoff until traffic accumulates) was dropped in favour of just re-running the same kind of script today. `scripts/measure-btw-firing-rate.mjs` (not committed — same "throwaway, doesn't need to be pretty" convention the original used) samples ~700 real Indian products from OFF and runs the CURRENT `panel-facts.js`/`pickBtwFact` pipeline against them.

**First measurement (old salt bands): 28.8% RED/MAYBE, comfortably failing the original PRD's own 15% ship-gate.** `SUGAR-NO-FIBRE` (11.2%) and `SALT-HIGH` (12.4%, via the old `SALT_BANDS` per-100g table) were the two largest contributors. Sugar's own bar is untouched by this build step — that gap needs its own, separate investigation.

**Salt's bar was real design debt, not just a number to retune.** The user asked what the actual salt-high threshold was; while explaining `SALT_BANDS`, the correct FDA "high sodium" definition came up — 21 CFR 101.54(dd)(1), ≥20% of the Daily Value **per labeled serving** (DV = 2300mg, so a flat 460mg/serving trigger) — which is a fundamentally different QUANTITY than the old per-100g band table it was replacing. Checked feasibility before committing to the change: OFF returns `sodium_serving`/`salt_serving` (pre-computed by OFF from the product's own `serving_size`, no free-text parsing needed) directly in the same `nutriments` object already fetched — available for **~60%** of Indian OFF products, absent for the rest and for every USDA-sourced product (that lookup only ever fetched the per-100g `foodNutrients` array, never `labelNutrients`).

**Explicit instruction, given twice for emphasis: salt's trigger is the FDA rule ALONE, no fallback.** A product with no OFF serving-size data now never fires the salt Btw line — it does NOT fall back to any per-100g estimate. This was a direct, repeated user instruction ("remove the fallback... only what FDA suggests"), not an engineering default — the alternative (estimate a per-serving figure from the per-100g value) was available and explicitly rejected, correctly: FDA's own claim is defined strictly per serving, and a bulk-derived estimate would misrepresent it.

**What shipped:**
- `nutrition-claims.js`: `normalizeOff`/`normalizeUsda` gained a `sodiumServingMg` field (mg, same physical-plausibility ceiling as the existing per-100g sodium guard). `null` for USDA always; `null` for OFF products lacking serving data. `SALT_BANDS` deleted entirely.
- `panel-facts.js`: `saltBtwText` rewritten from a 3-tier per-100g band table + isLiquid special case to a single FDA-threshold check on `sodiumServingMg`, with copy that states the real percentage ("one serving of this has about X% of a day's sodium") rather than a vague band description. The ordinary per-100g "High in salt" explain-more text (`evaluateClaims`'s own, separate, lower `HIGH_SOLID.sodium` bar) is UNCHANGED — this build step only touched the Btw-line trigger, not the ordinary claim, since that's the only piece the "salt band" conversation was ever about.
- 8 new tests: `nutrition-claims.test.js` covers the new normalizer field (grams→mg conversion, salt_serving fallback, missing-data null, implausible-value drop); `panel-render.test.js` covers the FDA threshold directly (fires at exactly 460mg, does not fire at 459mg, never estimates from a per-100g figure when serving data is absent, a high-per-100g/small-serving product still clears the bar on its own merit).

**Re-measured against the shipped code, live:** salt now fires on **12.9% of the ~60% of products with usable serving data** (vs. 12.4% of ALL products under the old bands) — a real tightening in scope (a third of products can no longer trigger it at all, for lack of data) with a roughly similar rate among the ones it can still evaluate. Total RED/MAYBE dropped to **23.9%** (from 28.8%) — still above the original 15% ship-gate, but the remaining gap is now almost entirely `SUGAR-NO-FIBRE`/`SUGAR-HIGH` (14.9% combined), which this build step deliberately left untouched.

**Follow-up, same session, no longer open:** `SUGAR-NO-FIBRE`'s ordinary-bar Btw eligibility WAS too loose — confirmed by measurement, not left as a guess. Its own comment already admitted the "both conditions makes it rarer than either alone" reasoning behind exempting it from `BTW_BAR.sugars` was "reasoning, not a measurement." The 2026-08-16 re-sample proved it wrong: at ~11% it was the single largest contributor to the 23.9% RED/MAYBE rate, because low fibre and high sugar are correlated in packaged snacks (most are both), not independent — requiring both barely thins the ordinary-bar population. Fixed by gating its `btwText` on `BTW_BAR.sugars` (50g), same as its siblings `SUGAR-HIGH`/`SUGAR-WITH-FIBRE` always were. The ordinary RED explain-more fact itself is unchanged — still fires at the 21g bar; only the Btw teaser eligibility moved. Re-measured live: **14.3%**, the first time this figure has been under the original PRD's own 15% ship-gate since re-measurement started. 3 new tests in `panel-render.test.js`.

**Not in this list, because it isn't engineering:** §0.1's limits and disclaimer need a product and legal decision about where they surface — at onboarding, in explain more, or both.

**Step 0, before any of the above:** the Cleanup section immediately below. It removes things that currently instruct a reader — human or model — to do the opposite of this spec.

### Build step 14, first slice — a typed ingredient question can now reach the code-computed engine

**The spec's own risk framing turned out to be partly wrong, in a way that shrank the first slice.** "Migrate the prose verdict path" reads like a rewrite of `rebuild-food.js`'s pattern-matching logic. Reading the actual code before touching it found something narrower: `parseIngredientsJson`/`retagAgainstWatchlist` already ran on EVERY response, text included — the tagging pipeline was never image-only. `prompts.js`'s own `USE_CASE_LABEL_SCAN` documents the prose format as the fallback specifically for "tagging comes back empty, **or this is a text-only ingredient question with no image**" — i.e. the product's own prompt design already expected a tagged text question to skip the prose guesswork. It had nowhere to go, because `useNewEngine` (`rebuild-food.js:1258-1259` as of this change) gated on `messageType === 'image'` regardless of whether real tags existed. That gate, not the correction regexes further down, was the actual undone work.

**What shipped:**
- `useNewEngine` widened: `(messageType === 'image' && !!scanBranch || messageType === 'text') && !!taggedIngredients?.length`. `scanBranch` is never set outside the two image-lookup branches, so the image side of this condition is unchanged — the OR only adds a path that was previously impossible to reach.
- `inputKind()` gained a `'text_question'` branch. No migration needed — `migrations/006_scan_history.sql`'s own column comment documented this as the fourth intended value years before any code path wrote it.
- The history line (`rebuild-food.js` history write) now records the user's actual typed question for text, instead of the photo-only `[sent a photo...]` placeholder that would have misdescribed the turn.
- The `[perf]` log line gained `input=${messageType}`, since `engine=new` now covers two different input shapes.

**What did NOT ship, on purpose:** the legacy prose-correction block (`rebuild-food.js`, the UNCERTAIN→NOT SAFE / SAFE→NOT SAFE / SAFE→UNCERTAIN upgrades and the "Wait —" self-correction stripper) is untouched. It remains the real, live fallback for a text message where Claude's own tagging comes back empty — a bare question with no ingredient list to tag, which is common and not going away. Branch B (chained OFF/USDA/Brave lookups, speculative barcode decode) and the image side's own legacy-path fallback are also untouched — this slice only widened WHO can reach the existing code-computed engine, not what happens when tagging fails.

**A test caught its own premise breaking, which is exactly what it was for.** `tests/rebuild-food.test.js` had a test from the prior session asserting a text question writes NO "why" snapshot — true at the time, now false for any text question where Claude's tagging actually resolves a real ingredient. Running the suite after the gate change failed that test immediately, correctly. Fixed by splitting it: one test now confirms a text question WITH real tags gets a snapshot (the new behaviour, with direct assertions on `input_kind: 'text_question'` and the history line), and the malformed-JSON test (genuinely un-parseable, no tags at all) now carries the "no snapshot" assertion instead, since that's the case where it's actually still true.

**Left open:** full step 14 (deleting the prose-correction path itself) still needs a decision about what a tagging-empty text question should do instead of prose pattern-matching.

**RESOLVED 2026-08-19 (Option C):** a tagging-empty text question now gets (1) the product-name lookup widened (gate ≤50 chars/≤1 `?` → ≤80 chars/≤2 `?`), (2) ONE post-tagging OFF/USDA retry when the pre-Claude gate was skipped, and (3) on a total miss, the honest **label-ask** — "send a photo of the ingredients list or paste it here" — instead of Claude's training-data prose. The legacy prose-correction block (verdict guards, the "Wait —" stripper, the tithi guards) is **DELETED**: images never reached it, and text only reaches that line with no label, no product, and no tags. Shared hit-wiring (`applyProductLookupHit`/`offerProductPick`) keeps the pre-Claude and post-tagging lookup paths from drifting. Tests: the five prose-fallback tests rewritten to the label-ask, plus three new (post-tagging hit renders a real verdict, unanswerable question gets the label-ask, the label-ask never arms a `food_followup`).

**Correction, same day, before more work was scoped on a wrong premise:** "branch B needs migrating" was wrong. Re-reading `rebuild-food.js:1114-1122` found its own comment already said so: *"Both image branches now set response to '' — their verdicts are computed in code from structured extraction, so [the prose call] neither reaches this."* Branch B already renders through the identical code-computed engine branch A does, confirmed live on staging the same day (`branch=B ... engine=new verdict=uncertain`, real traffic, no errors). There is no separate "image legacy path" — the legacy prose-correction block is reachable ONLY from text now, never from any image outcome (branch A success, branch B success, branch B's own guided-retry dead end, or branch C's prepared-food renderer all return before ever reaching it). The actual gap was test coverage, not wiring: `tests/rebuild-food.test.js` gained a new `image branch B` describe block (3 tests) — a barcode resolving through OFF into a real verdict with zero Claude prose calls, the `model_veto_overridden` case (a real, previously-live bug this guard exists for: OFF's own structured ingredient text being correctly split locally while the extraction model wrongly claimed nothing was found), and the fully-unresolved dead end sending a guided retry rather than a guessed verdict. 21/21 passing in that file, 2070 total.

### `rebuild-food.js` test coverage — a first pass, not step 13 or 14 themselves

Not a build step in its own right — Cleanup C2's own stated precondition for step 14 ("Do not schedule before `rebuild-food.js` has tests"), acted on directly. Step 13 turned out to be blocked entirely (see below), so this is what the build order's own next actionable item actually was.

**Why this file specifically resisted testing until now:** `rebuild-food.js` is ~2000 lines with exactly ONE exported function, `handleRebuildFood`, containing every branch (text/image, known-ingredient fast path, OFF/USDA/Brave lookups, the code-computed verdict engine, the legacy prose-correction path, asks, swap discovery) inline, with real I/O to WhatsApp, Cloudflare KV, OpenFoodFacts, USDA, Brave and Claude. No pure sub-functions to test in isolation the way `panel-facts.js`/`verdict-eval.js`/`verdict.js` already could be.

**What shipped: `tests/rebuild-food.test.js`, 18 tests, built with real mocking infrastructure** (`vi.mock` on `whatsapp.js`, `database.js`, `off-lookup.js`, `usda-lookup.js`, `search.js`, `identify.js`, `scan-history.js`, `ask-events.js`, `claude.js` — preserving each module's own PURE exports via `importOriginal` where mocking the whole module would have broken something real, like `off-lookup.js`'s checksum validator). A real in-memory KV (`Map`-backed) so `writeWhySnapshot`/`verdict-cache.js` exercise their ACTUAL behaviour rather than a stub — this matters specifically because those are exactly the mechanisms build steps 10–12 modified this session.

**Scoped deliberately, not exhaustively — three slices, chosen by risk, not by ease:**

1. **The known-ingredient fast path** (fully self-contained, zero lookups) — the real `evaluateVerdict`/`renderVerdict` engine runs end to end, confirmed against a real ✅ and a real ❌, confirmed it writes `singleIngredient: true` to the "why" snapshot (build step 12), confirmed the three real guard conditions that keep it from firing on the wrong input (multi-word phrase, long question, unknown ingredient) all correctly fall through to Claude instead.
2. **The text → Claude prose path** — confirmed the `INGREDIENTS_JSON` block is genuinely stripped from what a user sees (never leaks), a malformed block degrades to prose-only rather than crashing, an API failure sends the plain apology and writes nothing.
3. **Image branch A** (legible label, the code-computed engine) — the highest-risk slice, because this is where build steps 9–12's panel-facts/Btw/`singleIngredient` wiring actually lives. Confirmed: a legible label renders a real verdict with zero Claude calls; the vision-path CONTAINS line (build step 8a's own vision follow-up) genuinely reaches the tagged-ingredients array and produces a real ❌; the new `panel_possibly_incomplete` field doesn't crash anything (at the time of this pass it existed on the wire but was consumed by nothing — that test was REPLACED later the same day, once the field became live, by two real behavioural tests: the ✅→❓ downgrade and the "a real violation in a partial read still renders ❌" negative case); an illegible panel correctly falls through to branch B rather than guessing; a vision API failure sends the guided-retry copy; a single-ingredient label photo correctly marks the snapshot `singleIngredient: true`.

**A real finding, not assumed, surfaced by actually trying to write these tests:** a pure TEXT question that falls through to Claude's own prose writes **no "why" snapshot at all** — `writeWhySnapshot` for the code-computed engine is gated on `useNewEngine`, which itself requires `messageType === 'image'` (`rebuild-food.js:1254-1255`). "Explain more"/"why" only ever works after an image scan; a text-only conversation has nothing to explain later, by design of existing, pre-session code — not a regression from anything built this session, but a real behavioural fact worth having confirmed by a test rather than left as an assumption either way.

**NOT covered, stated plainly rather than implied:** branch B in full (the chained OFF → USDA → Brave fallback lookup, speculative barcode decoding, the swap-discovery pipeline with a real cache hit) — real, substantial additional scope. The legacy prose-correction path (`isVerdict`/`UNCERTAIN`/`SAFE` regex matching on Claude's own text, lines ~1880–1990) is untouched — this is precisely the path step 14 exists to delete, so it wasn't worth investing test coverage in something scheduled for removal. Every ask-flow branch (`nextAsk`, diet ask, category ask, variance ask, the select-form CTA) is unexercised — these tests use `nextAsk`'s real, unmocked, pure logic, so an ask MAY ride along on some of these sends, but nothing here asserts on ask behaviour specifically.

**Re-check scope before treating step 14 as unblocked.** Cleanup C2's precondition is "has tests", not "has exhaustive tests" — but step 14 deletes the exact prose-correction path this pass explicitly did NOT cover, so someone should look at what branch-B/prose-path coverage actually exists (very little) before relying on this test suite as a safety net for that migration specifically.

2056 passed, 19 todo, 0 failed (was 2038 — 18 new tests, all in this one new file).

### Build step 12 retrospective — Reconcile the ingredient-count rule

**Not a straight port of the old guard — a narrower, more precise version of it, once the reasoning was actually checked.** `rebuild-food.js`'s `productClaims` (claims-vs-reality) has always suppressed its output entirely for a genuinely single-ingredient product (`labelIngredientCount === 1`), with real, specific reasoning: *"Sugar → high in sugar" and "Ghee → high in saturated fat" are true and useless: the product name already says it.* Step 11's own retrospective flagged that `computePanelFacts` had no equivalent guard at all — a single-ingredient product would show real panel facts in explain more where the old system stayed silent.

**The reasoning doesn't generalize to blanket suppression, and porting it as one would have silenced real information.** The old mechanism only ever produced ONE kind of fact — a measured number compared to a bar — so "suppress everything for a single ingredient" and "suppress the tautological part" were accidentally the same rule. `panel-facts.js` also produces ingredient-NAMING facts (`basis: 'ingredient'`/`'position'`) and the additive/ingredient count (`basis: 'count'`), which are not tautological on a single-ingredient product at all:

- `"Contains vanaspati, a source of trans fat"` on a single-ingredient "Vanaspati" product translates a name into a health-relevant fact a reader may not already know — the OPPOSITE of restating the obvious.
- `"0 additives out of 1 ingredient"` on a jar of ghee is a purity confirmation — the product's own name doesn't rule out an added preservative, so this is real information, not a restated number.

Suppressing those too, just because the old code suppressed everything in this bucket, would have silenced real value for no reason beyond precedent.

**What actually ships: only `basis === 'per_100g'` facts are dropped for `singleIngredient: true`.** This is a clean, general filter — no per-`ruleId` hand-picking — because `basis` already encodes exactly the distinction that matters (a measured-number claim vs. a named-thing fact), for free, as a side effect of how every fact in this file was already built.

**A real inconsistency found and fixed as part of reconciling this, not left standing:** the Btw line's OWN single-ingredient handling (`rebuild-food.js`, wired in step 11) used to skip computing `panelForBtw` *entirely* for a single-ingredient product — silencing ingredient-naming facts too, including trans fat, the single most safety-relevant fact in the whole ranking. That was the SAME over-broad shape of suppression this step exists to fix, just in a different place. Now `panelForBtw` is always computed (whenever nutrition data exists) with `singleIngredient` passed through as an option, so a single-ingredient product CAN still win the Btw slot — just only from a real ingredient-naming fact, never from a restated nutrition number.

**Threading:** `singleIngredient: labelIngredientCount === 1` computed once in `rebuild-food.js` (same source `productClaims`'s own guard already used) and passed to both the live `panelForBtw` computation and the why-snapshot payload (both `writeWhySnapshot` call sites, including the known-ingredient fast path, which is unconditionally single-ingredient by construction). `commands.js`'s explain-more handler reads `snapshot.singleIngredient` — absent (`undefined`) on any snapshot written before this change, which `computePanelFacts` treats the same as `false` (no suppression), same graceful-degrade contract `nutriments`/`isLiquid` already had.

**Also fixed in passing:** two stale comments in `commands.js` still described the now-deleted `renderWhyExplanation` as "unchanged and still exported."

**Verified by hand:** a real single-ingredient ghee fixture (65g satfat, 0 additives) through the full pipeline — the FAT section correctly shows nothing (the tautological satfat claim suppressed), while PROCESSING correctly still shows `"0 additives out of 1 ingredient"`.

7 new tests in `tests/panel-facts.test.js` covering: the threshold facts dropping (sugar, satfat, salt), an ingredient-naming fact surviving, the count fact surviving, a GREEN ingredient fact surviving at the ordinary bar, `sources` reflecting the suppression, and the option defaulting to no-op when omitted (backward compatible with every existing test in the file, none of which pass it).

### Build step 11 retrospective — Unify the Btw line

**Reviewed before any code was written, at the user's explicit request — five real problems found, two of them bugs that would have shipped.** The initial plan (pick the Btw line from `panel.facts`, delete `visibleNutrient`) was correct in shape but wrong in several load-bearing details:

1. **The swap button would have inverted on ✅.** `swapButtonApplies` gated on `!!asideLine(v)` — true for ANY non-empty aside. Once a ✅ can carry a GREEN Btw line ("no additives or preservatives in this one"), that proxy inverts: a genuinely clean product shows the button, a product whose Btw got correctly suppressed (no 🟢 to give) doesn't. Fixed with a new `v.btwPositive` flag, threaded through every `renderVerdict`/`verdictButtons`/`swapButtonApplies` call site in `rebuild-food.js`, and a new `swapWorthyAside()` helper in `verdict.js` that treats a positive Btw line as never swap-worthy on its own — but still lets a footnote-sourced aside (palm oil, Red 40) count, since `footnoteAside` is never a positive claim and needs no such guard.
2. **Swap coverage would have shrunk or ballooned depending on which fix was picked naively.** `visibleNutrient` had a case OUTSIDE the Btw text entirely — a real, ordinary-bar (21g) sugar+fibre combination claim always won, even with no Btw line at all. Scoping the new swap-nutrient picker to *Btw-eligible* facts only would have silently dropped that case (real loss of swap coverage on a plausibly large share of scans). Scoping it to *any* panel fact would have ballooned it to dyes/preservatives, which `swap-suggestions.js` has no candidate-scoring mode for at all. Fixed with `pickSwapNutrient(panel)`: reads ALL of `panel.facts` (not just Btw-eligible ones), maps only `added_sugar`/`sodium`/`satfat` (the three nutrients swap discovery actually supports) to a nutrient id, and returns the top-ranked RED/MAYBE match — which naturally preserves the ordinary-bar case, since `SUGAR-NO-FIBRE` fires (and is found) at that bar regardless of whether it also clears the higher Btw bar.
3. **The spec's own table contradicted shipped behaviour on ❓.** §"The Btw line never contradicts the symbol above it" states ❌/❓ both carry 🔴/🟡 Btw lines. The live `renderVerdict` deliberately excluded `uncertain` from ever showing a Btw line at all, with a real documented rationale ("an uncertain verdict is already asking the user to decide one thing"). **Decision, made explicitly by the user rather than silently picked either way: follow the spec, enable it.** `renderVerdict`'s own gating condition now includes `'uncertain'`; the comment explaining the OLD exclusion was rewritten in place to explain the reversal and why, not just deleted — see `verdict.js` at that line.
4. **`renderWhyExplanation`'s deletion scope was undercounted.** `visibleNutrient` has exactly one other consumer besides the swap engine: `nutrientSection`, private to `renderWhyExplanation` — fully dead in production (confirmed by grep across `src/`, `worker.js`, before deleting, not assumed) but carrying ~40 tests encoding real, hard-won copy discipline (no daily running total, no claims about the reader's body, the bar and the amount in matching units). Decision, made explicitly: delete it inside this same step rather than leave it alive with a second nutrient picker or defer the deletion to its own commit. All ~40 tests migrated to `tests/panel-render.test.js` against `renderExplainMorePanel`, preserving the principles, not just the pass/fail count — see that file's own header for which two were dropped, and why (obsolete BY DESIGN since step 10, not a regression: `renderExplainMorePanel` always shows all five sections, so "which one nutrient gets a header" is no longer a question this renderer answers).
5. **Real, live consequence, not a bug:** `hasExplain`/`pickActionTemplate` (`scan-action-templates.js`) selects among 6 WhatsApp templates keyed partly on whether an aside exists. Per MEMORY.md, those templates are submitted to staging only, prod not submitted. Changing what a ✅'s aside says changes which template fires on that path. Direction is safe — `pickActionTemplate` falls back to `sendCtaUrl` (a valid free-form message) when no template applies — but worth knowing before a staging deploy, not discovered there.

**A real copy-quality gap found while migrating those ~40 tests, not a design decision:** `panel-facts.js`'s own sugar/satfat fact text (built in step 9) never carried over the "say the number in a unit a person can act on" discipline the old `nutrientSection` had — it shipped plain `'High in sugar'` with no teaspoon conversion, no bar-in-matching-units comparison, no multiple spelled in words, and dropped the satfat gloss ("that's saturated fat — the kind in ghee, coconut oil and palm oil") entirely. Fixed as part of this same step: `sugarFacts`/`fatFacts` now import and use `teaspoons()`/`plainMultiple()` (`nutrition-claims.js`), restoring teaspoon counts, the bar-in-teaspoons comparison, and the multiple spelled in words. The satfat gloss now fires only when NO specific ingredient is already named in the same line (naming ghee directly already does the disambiguation job; repeating the gloss after it would be circular — verified with its own test).

**What shipped:**

- `BTW_BAR`, `SALT_BANDS`, `saltFromSodium`, `teaspoons`, `plainMultiple` exported from `nutrition-claims.js` — the measured 599-product backtest numbers stay the single source of truth, imported by `panel-facts.js` rather than restated.
- Each Btw-eligible fact in `panel-facts.js` carries a `btwText` field (lowercase clause, for the `Btw, ${text}` concatenation) alongside its bullet `text` (capitalized, for explain-more). Eligibility is deliberately narrow — only facts clearing the SAME measured bars the old mechanism used (trans fat: any amount; sugar/satfat: 50g/33g; salt: the band table) plus a small, first-cut GREEN pool for ✅ (`PROCESSING-COUNT` at zero, `BLOODSUGAR-WHOLE-GRAIN`, `FAT-SATFAT-OK`, `FAT-STABLE`, `FAT-OMEGA3`) — genuinely new capabilities (seed oil, dyes, preservatives, sodium-trigger ingredients, low-fibre-alone) are NOT Btw-eligible, since none of them were ever measured and expanding eligibility is explicitly step 13's job, not this one's.
- `pickBtwFact(panel, evald)` (`verdict.js`) — filters to eligible facts whose severity matches the verdict's own symbol (❌/❓→🔴/🟡, ✅→🟢), drops anything the verdict/allergen line already named (by `evidence.tag`), picks the top 1–2 by rank, joins them with "and", appends "And more." when a third survives.
- `pickSwapNutrient(panel)` (`verdict.js`) — replaces `visibleNutrient`'s regex sniff with a structured `attribute` → nutrient map.
- `rebuild-food.js` wired: `panelForBtw` computed once (same `labelIngredientCount !== 1` single-ingredient suppression `productClaims` already had — panel-facts.js's own explain-more rendering does NOT have this guard yet, that's step 12), feeding both `pickBtwFact` and `pickSwapNutrient`. `btwPositive` threaded through every render/button call site.

**Known, deliberately unresolved edge case, not a bug — held pending a product decision (2026-08-16).**

In plain English: on a ✅, the bot names ONE nutrition fact in the "Btw" line — sometimes a good one, like "Btw, real fibre." Separately, a "swap" button can offer a better alternative product, but today it only appears when the fact the Btw line NAMED is itself the concern. So a real case falls through the gap: product is ✅, Btw line says something positive (fibre), but the SAME panel also has a real separate concern elsewhere (say, high salt) — no swap button, because the thing mentioned wasn't the concerning one, even though a real concern exists.

Technically: `pickSwapNutrient` can independently find a real RED/MAYBE nutrient concern elsewhere in the panel even when the Btw slot was won by a GREEN fact (a real, verified case — see the manual check below), but the swap button stays suppressed regardless, because `swapButtonApplies` only reads `btwPositive`/`asideLine`, not `swapNutrient` itself.

Why not fixed: this is the conservative reading of the ORIGINAL design ("swap discovery... scoped to this ONE nutrient" = specifically the nutrient the Btw line names) — offering a swap only for the exact thing the user was told about, so the suggestion always matches the reasoning shown. Widening it to "offer a swap for ANY real concern in the panel, not just the one mentioned" is a genuine product call — does a ✅ product start suggesting swaps more often, for a reason not in the main line? — not something to decide unilaterally. Explicitly parked, not forgotten: revisit when there's a product decision on how far to widen it.

**RESOLVED 2026-08-19 (product decision: widen fully).** `swapButtonApplies` now also fires on `swapNutrient` — a real RED/MAYBE salt/sugar/satfat concern the panel found independently of the Btw slot — so a ✅ with a GREEN Btw line and a hidden concern now shows the swap button (the suggestion was already being built for it; only the gate suppressed it). Rationale: a concern the engine found should never be invisible; the swap suggestion explains itself on tap; and footnotes (palm oil, Red 40) already set the precedent of a swap button on a ✅ for a reason not in the main verdict line. `swapNutrient` is threaded through the `renderVerdict`/`verdictButtons`/variance-fold call sites alongside `btwPositive`. Tests: 1 new `swapButtonApplies` unit test + 1 rebuild-food integration test (✅ + GREEN Btw + hidden salt → button appears).

**Verified by hand, not just by test, before shipping:** ran the real pipeline (`evaluateVerdict` → `computePanelFacts` → `pickBtwFact`/`pickSwapNutrient` → `renderVerdict`) against a realistic Britannia-style fixture (55g sugar, 6.5g satfat, palm oil at position 3, wheat as base) — confirmed a ✅ correctly picks its GREEN Btw line ("no additives or preservatives in this one"), and `pickSwapNutrient` independently still finds `'sugars'` from the real underlying RED fact even though Btw is talking about something else — the exact edge case named above, seen live, not hypothesized.

68 new/migrated tests: 5 direct unit tests for `pickBtwFact`'s severity-matching, bar-vs-threshold, already-stated-dropping and two-fact-join behaviour; 6 for `pickSwapNutrient`; 5 for `swapButtonApplies`'s ✅/GREEN fix specifically; ~40 migrated from the deleted `nutrientSection`/`btwNutritionLine`/`visibleNutrient` test blocks, preserving the principles they encoded. 2031 passed, 19 todo, 0 failed (was 2008 before test migration began — net delta reflects real test deletions alongside real additions, not just growth).

### `renderExplainMorePanel` retrospective (build step 10)

**Built as a NEW function in `verdict.js`, not a rewrite of the live `renderWhyExplanation`.** That function ships today and stays completely untouched — this is a second, pure, tested function sitting alongside it, dead code until something calls it. Same "nothing user-visible until wired" discipline as every prior step, extended to a change this size on purpose: replacing the live function in place would have meant every commit between "start rewriting" and "fully correct" was live-broken, on the app's own highest-traffic message.

**Reuses `whySection`/`recapLine` directly rather than reimplementing them**, including the weak-source disclosure special case (database-sourced ingredient list, no real panel read) copied verbatim so the two paths can't silently diverge on it. §"The verdict message — what changes" is explicit that "everything else... is untouched," and the safety-explanation content is exactly that — only the header text around it and everything below it are new.

**Real finding: palm oil had no fat-related attribute at all.** Testing the spine builder against the spec's own worked example ("held together with palm oil") found `palm_oil` carried neither `seed_oil` (correctly excluded — it's fruit-pressed, not seed-pressed, and the tag's own header explains why filing it there would be false) nor `stable_fat` (that framing is reserved for oils this file calls a GOOD stable fat — EVOO, coconut, ghee — which palm oil is the opposite of everywhere else in this spec). Gave it its own `attributes: ['palm_oil']` and a new `palmOilFact()` in `panel-facts.js`, mirroring `seedOilPositionFact`'s position-aware shape but worded exactly like the spec's own example: `"Palm oil in the top 3 — high in saturated fat"` when positioned PRIMARY, a plainer naming otherwise. Deliberately `MAYBE`, not `GREEN`, when not positioned — unlike seed oil's "evidence is contested, no health claim attached" framing, palm oil's saturated-fat content is an established measured fact, and a neutral `GREEN` here would be exactly the false reassurance §0 forbids. 2 new tests in `tests/panel-facts.test.js`.

**The spine** (`buildSpine`, `plainNameOf`, `isFatLikeIngredient`) builds from the first 3 ingredients, deduped, falling back to lowercased label text for any tag with no `plainName` — at the time this section shipped, every tag except `wheat` (step 5's own scoping decision, deferred to this step, which existed but had not yet resolved more than that one tag). **Corrected same day**, later in this build: 49 more tags shipped across three passes (50 of 124 total) — see "plainName coverage" further below for scope and reasoning. Most spines today still read as plain ingredient names rather than a translated one, for the tags this pass didn't reach — honest, not a regression, but worth knowing before judging a live spine against the spec's one polished worked example.

**Sections**: all five (`🩸 BLOOD SUGAR`, `🍬 SUGAR`, `🫀 FAT`, `🏭 PROCESSING`, `🧂 SALT`) always render. `PROCESSING` never actually shows "Nothing to flag" in practice — the additive/ingredient count fact fires unconditionally, even at 0/0, so it's always "occupied." Cap-at-3 with a guaranteed `GREEN` survivor implemented and tested against a 5-fact section (4 non-green + 1 green → the green replaces the 3rd non-green slot, never gets dropped for count alone).

**Deliberately not built in this first pass:**

- **`coverage.insufficient`** — ✅ SHIPPED, both halves, 2026-08-16 (see §"what actually happens" for detection signals and tests). Verdict half: a ✅ becomes ❓. Panel half (this renderer): an empty section says *"Couldn't read enough of the label to check"* instead of 🟢 "Nothing to flag" when `coverageInsufficient` is true (threaded from the why-snapshot the same way `singleIngredient` already is), and the Btw line is suppressed at the `pickBtwFact` call site in `rebuild-food.js`, not inside `panel-facts.js` computation itself.
- **The swap button.** `renderExplainMorePanel` returns text only, same as `renderWhyExplanation` already does — attaching `BUTTON.swap` via the existing `swapButtonApplies` gate is a caller-level concern, unchanged from how it already works today.
- **Position-aware facts stay honest about what they don't have.** Every test above that doesn't explicitly pass `position`/`bucket` gets the un-positioned, lower-severity wording — matching build step 9's own "position is optional, not assumed" design, carried through unchanged into how this renderer displays them.

13 new tests in `tests/panel-render.test.js`, plus the 2 palm-oil tests above.

### Wired live (2026-08-16) — the biggest user-visible change in this whole build so far

`commands.js`'s "why"/"details" handler (the *only* live call site for explain more) now calls `renderExplainMorePanel` instead of `renderWhyExplanation`. This is not a pure/dead-code step like everything before it — every user's next "Explain more" tap gets the new five-section format, on this branch, the moment it deploys.

**What changed to make this possible:**

- **`rebuild-food.js`** computes `normalizedNutriments` ONCE now (was three separate `normalizeOff`/`normalizeUsda` calls on the same `productNutriments` — harmless duplication, but a fourth call site for this wiring would have made it worse) and threads `nutriments`/`isLiquid` into `writeWhySnapshot`'s payload, alongside the `claims`/`btw` fields already there. Same reasoning as those fields: `computePanelFacts` reads what THIS scan's own verdict was built from, never a recomputation, so "why" can never disagree with the scan it's explaining.
- **`commands.js`** builds `panel` via `computePanelFacts({ ingredients: snapshot.taggedIngredients, nutriments: snapshot.nutriments, isLiquid: snapshot.isLiquid })` and passes it, alongside `evald`/`explained`/`ingredients`, into `renderExplainMorePanel`. `renderWhyExplanation` itself is untouched and still exported — kept for its own existing test coverage, not deleted.

**Verified before shipping, not assumed:** ran the actual pipeline (`evaluateVerdict` → `explainIngredients` → `computePanelFacts` → `renderExplainMorePanel`) by hand against two fixtures — a realistic ❌ snapshot with real nutrition data, and an old-format snapshot with `nutriments: undefined` (what every snapshot written before this deploy, and every known-ingredient-fast-path snapshot, actually looks like). Both render correctly; the second degrades to "Nothing to flag" on nutrition-dependent sections rather than throwing. Both cases are now real tests in `tests/panel-render.test.js`'s "end to end, the shape commands.js actually wires together" block — not just the manual check, so a future refactor that breaks the shape contract between `verdict-eval.js`'s `taggedIngredients` output and `panel-facts.js`'s expected input fails a test, not a live scan.

**Real, known gap surfaced by wiring this in, not solved here:** the existing single-ingredient suppression (`labelIngredientCount !== 1`, guarding `productClaims`/`btwLine` against "Sugar → high in sugar" triviality) does NOT apply to `computePanelFacts` — it has no equivalent guard. A genuinely single-ingredient product (a bag of plain sugar, a jar of ghee) will now show real panel facts in explain more even though the old claims/Btw path would have stayed silent about the same obvious-from-the-name finding. This is exactly **build step 12's own stated scope** ("Reconcile the ingredient-count rule... has to agree with the new additive/ingredient count that replaces NOVA") — surfaced here as a live consequence of wiring, not a new discovery, and not fixed as a side effect of this step.

**Not yet deployed or live-tested.** Everything above is verified by hand and by `npm test`, on this branch, not on staging or prod. Per this repo's own `CLAUDE.md`, live behaviour needs `npx wrangler deploy --env staging` and a real WhatsApp conversation before this reaches `main` — nobody has done that yet for this change.

2034 passed, 19 todo, 0 failed (was 2032 — 2 new end-to-end tests).

### `panel-facts.js` retrospective (build step 9)

**Input contract, and why:** `computePanelFacts({ ingredients, nutriments, isLiquid })`. `ingredients` is `retagAgainstWatchlist`'s own `[{name, tag, confidence, source, conflict}]` shape, PLUS optional `position`/`bucket`. Position-dependent facts (refined starch, seed oil) just don't escalate to their positioned wording when the field is absent, rather than this function assuming a wiring that doesn't exist yet — the same shape of gap 8a documents for `parseContainsStatement`.

**✅ SHIPPED, 2026-08-16 follow-up.** `retagAgainstWatchlist` (`ingredient-tagging.js`) now carries `position`/`bucket` through on every branch when the input already has them — it only ever decides tags, never invents position. The three call sites in `rebuild-food.js` that build a structured source's veto-override input directly from a local split (branch B, step 15's labeled-list path, step 15b's product-name path) now include `position`/`bucket` from that split, rather than dropping them. Claude-JSON/vision-extracted input still never has position (an LLM was never asked to compute it) — unchanged, and correctly so; position can only honestly come from a real local split. 5 new tests (`ingredient-tagging.test.js`, `rebuild-food.test.js`) proving both that position now survives retagging and that it's still never invented when absent.

**Real finding: two overlapping "notable ingredient" vocabularies.** `TAG_LIST` carries `attributes`/`aliasAttributes` (build steps 5/7, this spec's own vocabulary) AND the older, already-live `footnoteGroup` (drives `verdict.js`'s own footnote aside today) — covering seed oils, dyes, sweeteners, preservatives, antioxidants and flavour enhancers, under different ids and inconsistent spelling (`flavor_enhancer` vs this spec's `flavour_enhancer`). Building seed-oil and dye facts against only the newer field would have meant every seed-oil and dye tag needed a second, redundant `attributes` entry before panel-facts could see them at all — real, unnecessary work given the data already exists. Bridged the two instead (`FOOTNOTE_GROUP_BRIDGE` in `panel-facts.js`): `seed_oil→seed_oil`, `color→dye`, `sweetener→sweetener`, `preservative→preservative`, `flavor_enhancer→flavour_enhancer`, and **`antioxidant→antioxidant` (✅ shipped 2026-08-16 follow-up)** — its own `NAME_ONLY_ATTRIBUTES` entry ("Contains BHA — an antioxidant"), deliberately NOT folded into `preservative`: the watchlist data itself keeps these as two separate `footnoteGroup`s, and while BHA/BHT is often used to preserve freshness, merging the label would blur a distinction some users watch for specifically. Also added to `ADDITIVE_ATTRIBUTES`, so it counts toward the additive-count line same as the others. 1 new test.

**Second real finding: `aliasAttributes` needed re-deriving, not just reading.** `ghee_butter_cream` — the spec's own flagship 3b example — carries `attributes: []` and `aliasAttributes: { ghee: ['stable_fat'], butter: ['stable_fat'] }`. `retagAgainstWatchlist`'s output only carries the ingredient's raw name and resolved tag id, never which alias string matched — so a tag-id-only lookup silently missed every `aliasAttributes` entry, including the one example the spec leads with. Caught by the ghee 3b test failing on first run, not assumed correct. Fixed by re-running the same whole-word containment check against the ingredient's own name inside `attributesOf()` — the same check `findTagByAlias` already used to resolve the tag in the first place, so this isn't a new or looser source of ambiguity, just re-deriving information the earlier tagging step already had and threw away.

**Sodium originally had no explain-more section — resolved 2026-08-16, see "Section map" below.** It's its own fifth section, 🧂 SALT, not folded into PROCESSING — the original guess in this retrospective, corrected after checking the LIVE product: `verdict.js`'s `nutrientSection` already renders salt as its own, separately-headed topic today, with its own voice, and PROCESSING would have contradicted it for no reason. `saltFacts()` in `panel-facts.js` reuses `evaluateClaims`'s existing salt-day phrasing ("about half a day's salt in every 100g") rather than inventing new copy — and deliberately does NOT reuse `nutrition-claims.js`'s `SALT_BANDS`/Btw-line wording, which is calibrated to the Btw line's much-higher bar (2.25g salt/100g) and would silently under-fire at this section's ordinary threshold (0.45g/100g) — that file's own header warns against exactly this mistake.

**What fires today:** trans fat (any amount, rank 1) · sugar+low-fibre combo and high-sugar-alone (sugar section) · named added-sugar ingredients even with no nutrition panel (jaggery, gur, khand) · refined starch (position-aware where available, plain naming otherwise) · whole grains · pseudo-fibre · seed oil (position-aware, footnoteGroup-bridged) · trans-fat-driven vs. clean saturated fat, with the 3b ghee/coconut-oil suppression rule · omega-3 · sodium-trigger ingredients (kala namak, chaat masala, papad, achar/pickle — no per-100g number attached, since that's the whole point of Priority 3) · plain high-sodium fallback when no trigger ingredient is present · preservatives, emulsifiers, solvents, flavour enhancers and dyes, named only, never characterised · fermented ingredients · additive count vs. total ingredient count.

**What's deliberately NOT built here:**

- **Natural gums are not surfaced as facts.** Pillar 3 is explicit that gums belong in the footnote tier and must not read as a concern ("treating them as concerns makes everything a concern") — there's no severity in this file's RED/MAYBE/GREEN vocabulary that renders as genuinely neutral, so emitting a fact for them risked exactly what the spec warns against. Counted toward `counts.ingredients` like everything else; never toward `counts.additives`.
- **No Btw-bar gating.** This file ranks by the clinical order (`rank: 1..7`) but does NOT apply the Btw line's own much-higher "surprising" eligibility bar (§"Btw has its own, higher bar") — that's step 11's job, layered on top of this ranking, not part of computing it. Every fact that clears the ordinary `evaluateClaims`-level HIGH threshold appears in `facts`, same as explain more needs.
- **`subIngredients` are not tagged or consumed.** Only top-level ingredients are read. A sugar hidden inside a compound bracket item ("Chocolate Chips (Sugar, ...)") is invisible to this file today, even though `ingredient-split.js` already extracts it — because nothing upstream tags a sub-ingredient's own name yet. Real gap, same shape as the position gap above.
- **`unidentified` is not populated.** The output shape's `panel.unidentified` (regex-matched but unnamed additives) needs the wildcard matcher's own output threaded through, which isn't wired to this function yet.
- **Spine, section rendering and the sourcing footer are step 10**, not this one — `computePanelFacts` returns ranked data, nothing that talks to a user.

26 new tests in `tests/panel-facts.test.js`, covering the 3b suppression rule end-to-end, both attribute mechanisms (direct `attributes` and the `footnoteGroup` bridge), the position-optional behavior, the clinical-order ranking, and the liquid/solid threshold split. 2008 passed, 14 todo, 0 failed (was 1982 — all delta is new tests).

### Wiring the CONTAINS parser (build step 8a)

Traced the actual scan flow in `rebuild-food.js` before writing this, rather than leaving "wire it in" as a placeholder.

**The merge pattern already exists — reuse it exactly.** `rebuild-food.js:1155-1162` already does this precise thing for `tagsFromClassLabeledAdditives`: take `productRawIngredientsText`, run a raw-text function over it, filter out any tag already present, `push` the rest onto `taggedIngredients` before the `[tagging]` log line. `parseContainsStatement`'s output (`{name, tag}`) needs one small adapter to match the shape a real tagged ingredient carries — `{name, tag, confidence: 1, source: 'dictionary', conflict: false}` — then it's the same three lines:

```js
if (taggedIngredients && productRawIngredientsText) {
  const already = new Set(taggedIngredients.map((t) => t.tag).filter(Boolean));
  const declared = parseContainsStatement(productRawIngredientsText).allergens
    .filter((a) => !already.has(a.tag))
    .map((a) => ({ name: a.name, tag: a.tag, confidence: 1, source: 'dictionary', conflict: false }));
  if (declared.length) taggedIngredients.push(...declared);
}
```

No change to `evaluateVerdict` needed — it already handles a list of tagged ingredients correctly, precedence and all. The new entries are indistinguishable from any other dictionary-sourced tag by the time the verdict runs.

**Scope to the structured (OFF/USDA) path only — same condition already gates the sibling function.** `productRawIngredientsText` is only ever set when `structured` is true (`rebuild-food.js:986`); Brave-sourced text never populates it. That's deliberate for the existing additive parser and the same reasoning applies here even more directly: a "Contains:" line is a *legal statement about this specific product's packaging*. Brave text is arbitrary web copy that might be for a different SKU, a review, or marketing material — treating a CONTAINS line scraped from a web page with the same certainty as one read off OFF's `ingredients_text` (sourced from the actual product) would be asserting more than the source supports.

**Real finding: a better source than raw-text regex may already exist, unfetched.** `off-lookup.js`'s two OFF queries (`:454`, `:601`) do **not** request `allergens_tags` — a field OpenFoodFacts derives from a product's own "Contains:" declaration and returns pre-structured, no regex needed. Worth fetching this field and preferring it over `parseContainsStatement`'s regex output when present, falling back to the regex only when `allergens_tags` is empty (many contributor-entered OFF records won't have it populated even when `ingredients_text` does). This needs its own small design pass — `allergens_tags` uses OFF's own taxonomy strings (`en:milk`, `en:gluten`), which need a mapping table to this file's tag ids, not a `findTagByAlias` call.

**The vision path (photo scans, branch A/B) has no raw text to parse at all — but the fix is small, not a full raw-text field.** `identify.js`'s `SCAN_TOOL` schema (`:70-268`) returns Claude's already-parsed `ingredients` array, never the raw panel text a CONTAINS line would live in. The first idea — add a field that carries the *entire* raw panel text — was rejected: Claude would be re-transcribing the whole label a second time in a different shape, on every single scan, for a benefit ( the CONTAINS line) that's one short sentence.

Instead: add one small optional field next to `ingredients_legible`, e.g. `contains_statement_text` — "if a 'Contains:' declaration is visible on the panel, copy it verbatim; omit if none is visible." Claude is already reading the panel to build `ingredients`, and the CONTAINS line is typically bolded and visually distinct, so this is a narrow, well-scoped extraction, not a second full transcription — the same kind of targeted string field `productName` already is elsewhere in this schema. That keeps the added cost to a few extra tokens per scan (versus the full raw-text option's much larger prompt/latency cost on every photo, whether or not a CONTAINS line is even present) and it feeds straight into the same `parseContainsStatement` parser already built — no separate matching logic for the vision path.

Still real, separate scope from step 8a itself (schema change, its own prompt-behavior verification, its own test coverage) — not bundled into this step — but no longer blocked on "needs a bigger design pass." Ship the OFF/USDA path first per this step; the vision extension is a small, self-contained follow-up once 8a is live and measured.

**`CACHE_SCHEMA_VERSION` needs a manual bump when this ships — checked against real precedent, not assumed.** First drafted this section claiming "no cache work needed," reasoning that `ruleSetVersion` already handles data changes. Wrong: `ruleSetVersion` hashes `TAG_LIST` + thresholds, and this change adds nothing to either — it's new *code* in `rebuild-food.js`'s merge sequence, not new watchlist data, so `ruleSetVersion`'s hash won't move when it ships. A product cached the day before this lands would keep serving its pre-CONTAINS-declaration verdict for up to the 90-day TTL, the exact failure this file's whole versioning discipline exists to prevent. There's real precedent for exactly this shape of problem: `verdict-cache.js`'s own changelog, `v8 → v9` — "a Vegetarian base diet now forbids egg," a logic change with no `TAG_LIST` involvement at all — bumped `CACHE_SCHEMA_VERSION` on ship. This step should do the same, `v9 → v10`, with a changelog line following that file's own established format.

**`writeWhySnapshot` needs no separate change.** It captures `taggedIngredients` wholesale after every merge already runs, so a CONTAINS-derived entry is included automatically — no new field, no extra write. This part of the original claim held.

**Before shipping, verify against live OFF records — not inferred.** `ingredient-split.js`'s own header states its rules were verified against live data before being trusted; this parser hasn't had that pass yet. Specifically confirm: how often a real `ingredients_text` value actually contains a parseable "Contains:" substring (vs. it being FSSAI-style, absent, or folded into the allergens_tags field instead), and pull a handful of real records to confirm the split-on-comma logic holds against actual printed formatting, not just the hand-written test fixtures in `tests/contains-statement.test.js`.

### 8a shipped — what actually landed, and what's still owed

**The merge**, in `rebuild-food.js`, placed immediately after the existing class-labeled-additives merge and before the `[tagging]` log line, exactly matching the plan above — same guard condition, same dedupe-by-tag logic, same "runs last so it never overrides a tag already found a different way" ordering. `parseContainsStatement` imported from `./contains-statement.js`. Logs `[allergens] contains_statement added=<tags>` on a real find, mirroring the sibling merges' own log shape.

**`CACHE_SCHEMA_VERSION` bumped `v9 → v10`** in `verdict-cache.js`, with a changelog entry following that file's own established format (see `v8 → v9` for precedent) — a product cached before this ships now gets a fresh evaluation instead of serving a pre-declaration verdict for up to 90 days.

**Not written: a `rebuild-food.js`-level test for the merge itself.** `rebuild-food.js` has no test file at all (1935 lines, per Cleanup C2's own note), and this change follows the exact same pattern as the two adjacent, already-untested merges (`tagsFromOffAdditives`, `tagsFromClassLabeledAdditives`) — adding test scaffolding for only the newest of three structurally-identical blocks would be inconsistent, not more careful. `parseContainsStatement` itself keeps its 12 existing tests unchanged; the merge glue was hand-verified with a real `Contains:` string (wheat already tagged from ingredient text stayed deduped; milk and soy were added from the declaration) before shipping, not assumed correct.

**Both follow-ups shipped 2026-08-16, same session:**

- **`allergens_tags`.** Both `off-lookup.js` queries (`lookupByUpc`, `lookupIngredientsByName`) now request it and surface it as `allergensTags` on their result. `tagsFromAllergensTags()` (new, `ingredient-tagging.js`, mirrors `tagsFromOffAdditives`'s exact shape) maps OFF's own taxonomy slugs (`en:milk`, `en:tree-nuts`, ...) to this file's tag ids — an explicit map, not a `findTagByAlias` call, because OFF's slugs aren't natural ingredient names. Preferred over the regex in `rebuild-food.js`'s merge when it produces at least one tag; the regex remains the fallback for the (likely common) case where `allergens_tags` is empty. **Deliberately incomplete, not silently guessed**: `gluten` has no single tag id in `TAG_LIST` — it's the `gluten_free` CATEGORY, spanning wheat/barley/rye/wheat_starch/oats_cross_contam, and this merge mechanism only pushes single tag ids — mapping it onto `wheat` alone would misreport a product whose gluten source is barley or rye. `celery`, `mustard`, `lupin` have no tag in `TAG_LIST` at all yet. Both silently ignored (no tag, no flag, no guess), same discipline the wildcard matcher already follows — and the SAME gap already existed on the regex path (`findTagByAlias('gluten')` also resolves to nothing), so this isn't a new hole, just an old one restated. 8 new tests in `tests/ingredient-tagging.test.js`.
- **The vision-path `contains_statement_text` schema field.** Added to `identify.js`'s `SCAN_TOOL`, next to `ingredients_legible` — narrow by design, per the plan above: "if a Contains: line is visible, copy it verbatim; omit otherwise," not a request to transcribe the whole panel a second time. `normalise()` carries it through as `containsStatementText`. `rebuild-food.js`'s branch A (photographed, legible label) captures it into a new `visionContainsStatementText` variable and merges it through the same `parseContainsStatement`, right after the OFF-path merge — always via the regex, since there's no `allergens_tags` equivalent for a photo. 2 new tests in `tests/identify.test.js`.

**Still owed, tracked as `it.todo`s rather than left as prose only:** live verification against real OFF records. `tests/contains-statement-live-verification.test.js` is a new file whose `it.todo`s will never become ordinary unit tests — they need real, live OpenFoodFacts data vitest cannot supply — but keeping them in the suite means `npm test`'s own summary count (19 todo, up from 14) keeps surfacing this as outstanding rather than only living in prose here. Covers: how often a real `ingredients_text` actually carries a parseable "Contains:" substring; whether the comma-split logic holds against real printed formatting; how often `allergens_tags` is actually populated (vs. `tagsFromAllergensTags` being a no-op on most real records); a real case where `allergens_tags` and the regex disagree, to confirm the "prefer allergens_tags" precedence is actually the safer call in practice; and whether Claude reliably populates `contains_statement_text` on a real photographed line without bleeding in "may contain" text despite the schema instruction not to. **Before this reaches `main`/prod**, someone should deploy to staging and check these with `npx wrangler tail --env staging` against real barcoded products, then come back and either promote a finding into a real test or update this checklist.

### Merge history — step 6 built separate, then merged same day

Step 6 first shipped as its own module, `src/ingredient-position.js`, deliberately kept apart from `ingredient-split.js` on safety grounds: that file's compound-item behavior is load-bearing (`evaluateVerdict`'s `deciding`/`violations` depend on a compound item staying one array entry), and the reasoning was "don't risk it."

That reasoning didn't survive a direct check. Every consumer of `splitIngredientText`'s `ingredients` array — `retagAgainstWatchlist`, `rebuild-food.js`, the existing test suite — reads only `.name` (or, in one test, an empty-array check). None of them compare the array shape strictly. Adding `position`/`bucket`/`subIngredients` fields directly onto the splitter's own output could not have broken any of them, checked, not assumed. The real risk the separate module protected against — a compound item silently splitting into several top-level entries — was never actually on the table, because the merge only ever *adds fields*, never changes which array entries exist.

So the module was folded back into `ingredient-split.js` the same day. What's left as the reason to have built it separately at all: keeping a safety-critical file's diff history free of non-safety changes, and matching the pattern every other build step in this project followed (additive, isolated, independently testable). Both real, both softer than "this would have broken something" — which is what the first version of this note claimed, and shouldn't have.

The lesson, not just for this file: **default to extending the existing module and prove a separation is load-bearing before reaching for a new file, not after.** A separate file is easy to write and easy to justify in the moment; the cost — an extra call site nothing forces you to remember, a second copy of related logic — only shows up later, and by then it reads like architecture rather than a guess that went unchecked.

---

## Cleanup — what has to be deleted first

Two agents audited all of `src/` and all 22 markdown files against this spec. The code turned out to already comply — no product scores, no NOVA, no per-serving thresholds. The **documents** are the problem, and one piece of running code.

**The rule for this whole section: a doc says what is true now. Git holds the history.**

Not annotation. The first draft of this plan proposed adding "reversed by the spec" notes everywhere — checking the repo killed that idea. **Eight markdown files already carry supersession notes**, and that layering is exactly what produced *three different answers* to the Btw rule (see C3). One more layer makes the next reader's job worse. Deleting loses nothing: the reasoning is in `git log`.

**One carve-out:** keep facts that cost real effort and can't be cheaply re-derived. In practice that is one thing — the 599-product backtest in C3.

### C1 — The "is this healthy?" refusal is running code ⚠️

The most important finding, and it is not a doc problem.

`src/rebuild-food.js:96-97` holds a regex and a fixed reply: **"I check ingredients, not nutrition."** Two call sites.

- **Typed question** (`:361`) — sends the refusal and stops.
- **Photo + question** (`:1192`) — calls `evaluateVerdict(taggedIngredients, null)`. That `null` is the user's profile, **deliberately discarded**. Shows generic notable ingredients instead of their verdict, then returns early, so the real engine never runs.

Two consequences:

1. **It blocks this entire spec.** A user asks the exact question the panel answers and is told we don't do that.
2. **On that path, a declared allergy does not produce a ❌.** A peanut-allergic user who photographs a peanut product and types "is this healthy?" gets peanut listed as *notable*, plus the allergy self-check line — but not the ❌ their profile should give. Not silent, but not their verdict either. **This does not depend on the panel and can be fixed on its own.**

Neither path has a test. `rebuild-food.js` has no test file at all.

**Delete:** `RE_HEALTH_QUESTION`, `HEALTH_DEFLECTION_LINE`, and both call sites. Let the questions reach the real engine, and stop passing `null` for the profile.

### C2 — The prose verdict path

`rebuild-food.js:1779-1930` decides verdicts by **pattern-matching Claude's written sentence** (upgrading `⚠️ UNCERTAIN` → `✋ NOT SAFE`). Gated at `:1229-1231`; reachable for any typed food question and any scan where tagging finds nothing. It contradicts §0 rule 1 and can never produce panel facts.

**This is the highest-risk item in the whole spec.** `rebuild-food.js` is **1935 lines with zero tests** and is the single entry point for every scan. The hard part isn't deleting the path — it's tagging ingredients from a typed question with no label to read.

**Write tests for `rebuild-food.js` first.** Then build step 14.

### C3 — Three answers to the Btw rule

| Where | What it says |
|---|---|
| `PRD-verdict-message.md:808, :246` | Aside is ✅-only, never on ❌ or ⚠️ |
| `src/verdict.js:1044` | "§6 UPDATED 2026-08-14: the NUTRITION Btw now fires on ❌ too" |
| This spec | ❌/❓ → 🔴/🟡 only; ✅ → 🟢 only, or no line |

The code diverged from the PRD *before* this spec existed, recorded only in a code comment. `PRD-verdict-message.md:70` even contains a worked ✅ example this spec outlaws.

**Delete** the rule text at `PRD-verdict-message.md:781-812`, `:197`, `:246`.
**Keep** its measurement table — 599 real products, fires on 10.9%. That cost a real backtest and can't be re-derived without running another. Keep the numbers under a plain "what we measured" heading, with a pointer to this spec's own "Btw has its own, higher bar" rule (above) as the current authority.

**Resolved while doing this cleanup, not just assumed:** checking the spec's own Btw ranking against the panel's HIGH thresholds (21g sugar/100g) found it had no eligibility gate at all — as written, it would have picked among *any* qualifying panel fact, which fires on most packaged snacks, not PRD §6's measured ~11%. The clinical-order decision made today set the *ranking*; it never touched the *eligibility bar*, and dropping the bar by omission would have been a real regression. Fixed by making the PRD's historical per-nutrient thresholds (50g sugar, 33g satfat, 2.5g salt-equivalent) the explicit starting gate the clinical ranking runs on top of — see above. Build step 13 still has to re-measure and re-derive them; the ranking changes which fact wins even at an unchanged bar.

### C4 — Two docs say this feature was cancelled

`docs/PRD.md` and `docs/BUSINESS_PLAN.md` both state the nutrition engine was **cut by decision, permanently**. PRD requirement **P1-29d** is what C1's code implements.

**Delete:**

| What | Where |
|---|---|
| Requirement **P1-29d**, and the two "removed from the product entirely" bullets | `docs/PRD.md:30-32, 181-184, 697-698` |
| The whole "Diabetes / PCOS — REMOVED from the roadmap" section | `docs/BUSINESS_PLAN.md:230-234` |
| The *"some prefer to avoid it"* stance line — an opinion with no cited standard, which §0 rules 6 and 7 forbid | `docs/BUSINESS_PLAN.md:202-203` |

P1-29d appears in exactly five places: those two docs and three code comments, all three inside the code C1 deletes. It comes out cleanly.

With `:230-234` gone, the business plan's opening pitch ("diabetes, PCOS") becomes true again — it had been contradicting itself. Check the wording still reads right.

### C5 — `visibleNutrient` picks a nutrient by reading English

`src/nutrition-claims.js:457` decides which nutrient a section is about by regexing a sentence:

```js
if (/sugar/i.test(btw)) return 'sugars';
if (/salt/i.test(btw)) return 'sodium';
return 'satfat';
```

Two consumers: `verdict.js:1419` (the explain-more header) and **`rebuild-food.js:1323` — which nutrient the swap engine tries to improve.** The swap engine is the one that matters more, and it's the one nobody would think to check.

Delete it in build step 11, once facts carry `section`.

### C6 — Dead code and false comments

| Delete | Where |
|---|---|
| `renderSwapOffer` | `verdict.js:425`. Dead — one test imports it but never asserts on it; just drop the import. |
| Three comments claiming Jain users get no why-snapshot | `commands.js:463`, `ask-events.js:11`, `rebuild-food.js:1891`. They do, via `rebuild-food.js:417` and `:1686`. |
| `'strictness'` as a live `pending_action.need` | `CLAUDE.md:69` |
| The claim that `strictness.js` exists | `MEMORY.md`. The file was **deleted entirely**; the leftover level-words live in `classify.js:72-80` and only route "make me strict" to the diet picker. |
| The "do not re-propose the layout redesign" prohibition, both copies | `MEMORY.md:1298-1301, 926-928`. It was re-proposed, by Parth, on 2026-08-15. |

### C7 — Whole files to delete

| File | Why |
|---|---|
| `docs/ENGINE_MD_REVIEW.md` | Everything in it is in this spec. Zero inbound links. **Lift its one surviving decision first: mustard — not wanted, dropped by decision.** |
| `docs/HANDOFF_ANISH.md` | A one-time PR review request from July. Zero inbound links. |
| `HANDOFF.md` | Describes work from 2026-07-25 as "UNCOMMITTED". All of it landed weeks ago. Actively misleading. |

**Not deleting** the date-stamped files — `CODE_ANALYSIS_2026-07-26.md`, `PERF_*`, `CHANGES_*`, `LOOKUP_ARCHITECTURE_*`, `ARCHITECTURE_AUDIT.md`. The date is in the filename, so they announce themselves as snapshots. They give no instructions and they record *why*. Leave them; no banners needed.

### C8 — Corrections, not annotations

- **`CLAUDE.md`** — add this spec's central invariant to Key Conventions: *panel evaluation cannot reach the verdict*. Every other invariant is documented there; this one is the easiest to break by accident. Add pointers to `verdict-eval.js` / `watchlist.js` / `nutrition-claims.js` / `verdict.js` — the Architecture section currently stops at classify/pending.
  **⚠️ `CLAUDE.md` is the only CRLF file in this cleanup.** Preserve the line endings or the diff is the entire file.
- **`README.md`** — still advertises Jain strictness levels as a live feature and frames the product as a Jain-only assistant.
- **`MEMORY.md`** — its reference-doc table omits nine files, including this spec.
- **`ARCHITECTURE.md:151-165, 310, 381`** — points readers at `evaluateClaims` as the source of truth for nutrition lines.

### Order

1. **Commit build steps 1–3 on a branch first.** They are currently uncommitted on `main` — six modified files, five new — and tangling them with this cleanup makes both diffs unreadable.
2. C4, C3, C6's MEMORY entries — doc-only, no code risk, stops wrong work immediately.
3. C7 deletions, C6 code deletions.
4. C1 (the health refusal) — small change, real user-facing effect.
5. C8 corrections.
6. C5 rides build step 11. C2 rides build step 14.

### How to check it worked

- `grep -rn "P1-29d\|ENGINE_MD_REVIEW\|HANDOFF_ANISH\|renderSwapOffer" . --exclude-dir=node_modules` → nothing.
- No results for the wrong "Jain users don't get one" comments.
- Every section the code cites in `PRD-verdict-message.md` still resolves after §6 is rewritten.
- `npm test` → **1909 passing, 14 todo**. Only the swap test file changes (one dropped import). Nothing else may move — this is doc and dead-code work.
- `git diff --stat CLAUDE.md` → small diff, not the whole file.
- Send "is this healthy?" as text, and as a photo caption. Both should now produce a real profile-based verdict.
- Read `MEMORY.md` and `docs/PRD.md` cold — nothing left telling a future session to block or deflect this work.

---

### Known risks

- **Step 4 changed live verdicts (shipped 2026-08-15).** A product with tuna or soya that came back ✅ before now comes back ❌ — correct, and the cache invalidated itself automatically (step 3 shipped first, so the alias change moved the rule-set hash). What remains is the user-facing surprise: nothing tells a user *why* a product they scanned before changed its answer. That's a product question, not an engineering one, and it's still open.
- **Step 8a changes live verdicts too, the same direction as step 4 — and needs a manual `CACHE_SCHEMA_VERSION` bump, not just `ruleSetVersion`.** A product whose "Contains:" line names an allergen the ingredient list itself never mentioned by name (compound ingredient, vague "spices", a translation gap) goes from ✅/❓ to a correct ❌. This is new *code* in the scan pipeline, not new `watchlist.js` data, so `ruleSetVersion` won't catch it — see the "Wiring the CONTAINS parser" section above for the precedent (`v8 → v9`) this should follow. Also worth watching `[tagging]` logs for the `source: 'dictionary'` entries this step adds, to confirm the rate is sane before it's live for every structured scan.
- **Step 11 changes what a ✅ says.** `btwNutritionLine` currently fires on ✅, so a green check can today carry "over half of this is sugar". After the change it carries good news or nothing. That's deliberate — see the Btw rules — but it is a visible change, not a refactor, and someone will try to "fix" it back.
- **A tag split would silently drop a personal rule.** §3.2a exists to prevent this; the risk is someone reaching for the obvious `wheat` / `wheat_whole` split later without reading it.
- **`rebuild-food.js` has no tests at all** — 1935 lines, the single entry point for every scan. Cleanup C1 and C2 both edit it. C1 is small and surgical; C2 must not be attempted until that file has test coverage.
- **Tag order.** First-match-wins on whole words. Any new tag needs its position chosen deliberately and tested. Following §3.2 and §3.3 avoids most of this.
- **New aliases perturb the ask loop.** `next-ask` keys off `flagHits` and `currentScanTags`, so new tags appearing in scans will fire category asks and add-offers for things users have never been asked about. Not a break, but it changes the growth loop on the same day. Land the aliases on their own so you can tell which change caused what.
- **`verifySplitPreservesTags` will report new mismatches.** It compares tags found in raw text against tags found in split items; a new alias can hit one and not the other. Expect noise after an alias change and re-baseline — a mismatch alone is not a failure.
- **`evald` shape change** when panel facts join it → shape-version bump, and `renderVerdict` must degrade rather than print `undefined`.
- **Split output shape** changes when position is added — every consumer needs checking.
- **Message length.** Panel facts could make explain-more long. Capped at 3 bullets a section.

### Known and accepted — not solved here

Two real limits, deliberately left standing:

- **Position is not quantity.** Palm oil at #3 of 23 ingredients might be 4% of the product. The position heuristic is weakest exactly where ingredient lists are longest. Accepted because position is the only quantity signal a label gives us at all.
- **Per-100g is meaningless on condiments.** Chaat masala, achar, papad khar and soy sauce are eaten by the gram, so flagging them at 450mg sodium per 100g is true and useless. The `sodium_trigger` list points at exactly these foods. Accepted for now; if it proves noisy, the fix is a "eaten in small amounts" carve-out on that attribute rather than a threshold change.

---

## Principles

1. **Detect first, classify second.** Finding a string is not a health judgement.
2. **Known ingredients beat heuristics.** Canonical data before regex.
3. **Uncertainty is uncertainty.** Don't guess, and don't let missing data read as fine.
4. **The profile owns the verdict.** Nothing else touches it.
5. **Describe, don't grade.** No product score.
6. **Every fact has a rule, a reason and a source.**
7. **Rules change independently.** Ingredient data, thresholds and rendering stay decoupled.
8. **Keep the message short; put the detail in explain more.**
9. **Version everything that affects the answer**, and put the version in the cache key.
