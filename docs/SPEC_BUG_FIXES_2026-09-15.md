# SPEC — open bugs from the 2026-09-15 photo test run

**Where these came from.** A day of live testing against staging using the
103-photo corpus shot at Whole Foods, replayed through the `TEST_IMAGE_HOOK`
harness. Every bug below was seen on the running app. Repro counts are real and
full transcripts are in `docs/TEST_PLAN_SCAN.md`.

**Already fixed and shipped on 2026-09-15** (not in this spec): P4 (advisory
arriving in `contains_statement_text` was discarded), P1 (advisory never
reported — `allergy_advisory_text` added, plus `stripExclusionClauses` so an
"Amy's does not use peanuts" sentence is not read as a warning), B10 + its
sub-bug (verified already fixed).

**The through-line.** Four of the five below are the same underlying problem
seen from different angles: **the app trusts a single vision read completely,
and has no way to tell a good one from a bad one.** P7 is that problem at its
worst. Fixing P7's root cause would blunt P6 and part of B13 too. Read P7 first.

---

## Priority

| # | Sev | What a user hits | Fix size |
|---|---|---|---|
| **P7** | S1 | An unreadable photo produces a whole **invented recipe**, and confident allergy verdicts on it | Large — needs a cross-check |
| **P6** | S1 | The allergy warning line is missed **9 times in 10** | Medium |
| **B12** | S2 | A vegan is told vegan food is animal-derived | Medium — has a safety trap |
| **B13** | S3 | A vegan product answers "not sure" to vegans | Unknown — needs diagnosis first |
| **B14** | S3 | One product becomes two in the cache | Small |

---

## P7 — the model invents ingredients (S1)

> **ESCALATED AGAIN 2026-09-16 — the first measured FALSE ✅, and the band is
> located.** `IMG_6071` degraded one axis at a time, vegetarian user, gelatin
> deciding the verdict. Correct at 100%, 50%, 20° rotation, blur 2.5, low
> contrast. Refuses safely at 25%, 18%, blur 5, 180°. **At 35% scale it replaced
> GELATIN with GUM ARABIC and answered "✅ Fits your rules".** At 90° it invented
> a different product carrying seven may-contain allergens, none of them printed.
>
> Three consequences for the fix:
>
> 1. **A legibility gate cannot fix this.** The app already refuses everything
>    below the band. The false ✅ came from inside its confident range, one step
>    above its own floor — and raising the floor to cover 35% discards 50%, which
>    reads correctly.
> 2. **Fix B (two reads, compare) is the right shape**, and must compare the
>    ITEM LISTS: 35% and 50% both returned 8 items and disagreed on the one that
>    decides the verdict.
> 3. **Rotation is part of the problem** — 20° is fine, 90° fabricates. The app
>    is not orientation-invariant.
>
> Full ladder and the verbatim extraction in `docs/TEST_PLAN_SCAN.md`,
> "where reading stops and inventing starts".

### What a user sees

A vegetarian scans Whole Foods Mini Marshmallows and is told:

> ❌ Better skip this — Has Gelatin — made from animal bones and skin **and
> Confectioner's Glaze — a shine made by insects.**

Confectioner's glaze is not on that packet.

### What is actually happening

The packet prints **seven** ingredients. Confirmed three ways: read off the
photo, read off a zoomed crop, and matched against OpenFoodFacts' record for
that exact barcode, which agrees word for word.

> Corn syrup\*, cane sugar, modified cornstarch\*, gelatin, water, natural
> flavors, tetrasodium pyrophosphate.

**This is not confined to one photo.** Two of the three photos in the
consistency run fabricate; `IMG_6049` (granola) invents "Almonds" — a tree nut
not in the product — in 3 of 4 runs. Three scans of the marshmallow photo
returned three different lists:

| run | extracted |
|---|---|
| A | Corn Syrup, **Dextrose**, Gelatin, **Gum Arabic**, Cornstarch, **Citric Acid**, **Sodium Bicarbonate**, **Artificial Flavor**, **Carmine**, **Beeswax**, **Carnauba Wax** |
| B | Corn Syrup, **Dextrose**, Gelatin, **Gum Arabic**, Modified Corn Starch, **Carnauba Wax**, **Artificial Flavor**, **Red 40** |
| C | included **Confectioner's Glaze**, **Gum Arabic** |

Bold items are not on the packet. Cane sugar, water, natural flavors and
tetrasodium pyrophosphate were dropped every time.

These are not misreadings of the printed words — they are the ingredients a
generic marshmallow has. The text on this bag is small, sideways and
low-contrast, so the model produced a plausible recipe instead of a transcript.

### Why nothing catches it

- `ingredients_legible` was `true` on all three runs.
- `panel_possibly_incomplete` did not fire.
- A count-based coverage floor would also pass: 11 items is *more* than 7.

All three are honest answers to the questions they ask. The model believes it
read the label. There is no signal anywhere in the current pipeline that
separates a transcript from a fabrication.

### ESCALATED 2026-09-16 — it is not a few invented items, it is a different food

`IMG_6060.JPG`, the Nature's Path pastry box photographed **upside down**. The
packet's first ingredient is wheat flour and it states **"Contains milk and
wheat."** Eight scans in one sweep produced **eight completely different
fabricated recipes** — a granola bar, a spice mix, a jam glaze, a berry
compote, an artificial-colour list. **None contained wheat flour. Only 2 of 8
contained whey.** One listed **"Homeopathic"** as an ingredient.

So on a packet that declares milk in bold, a milk-allergic user is warned about
**2 times in 8**.

**And it now produces false ALLERGY verdicts in the wild**, both found in the
2026-09-16 sweep:

| user | told | reality |
|---|---|---|
| shellfish allergy | ❌ "Has Carmine — a red colour made from crushed insects" | carmine is not on that packet |
| sulfite allergy | ❌ "Has Sulfur Dioxide — and you said no sulfites, so I'll flag it from now on" | not on that packet |

**Correction, 2026-09-16:** an earlier version of this entry said the invented
allergen was written into the user's standing rules. That was wrong. The "so
I'll flag it from now on" clause is `verdict.js`'s copy explaining the rule the
user ALREADY set ("you said no sulfites") — its own comment calls it "a one-time
teaching note". No rule is written. The bug is the invented ingredient and the
false ❌, which is bad enough without the embellishment.

**Scope:** four photos now, not one (marshmallows, granola, Field Roast,
pastry). The pattern is dose-dependent — **the worse the photo, the more
complete the fabrication.** Small sideways text yields some invented items
inside a mostly-right list; upside down yields a different product entirely.

**This changes the fix priority.** Fix A (cross-check against the OFF record
when a UPC decoded) catches the pastry outright — it has a barcode and OFF holds
the real list. Fix A is now clearly first, not merely first-listed.

### Why it is the most serious open bug

1. **Invented ingredients create a wrong ❌.** Carmine, beeswax and
   confectioner's glaze are all non-vegetarian and none are in this product.
2. **Dropped ingredients create a wrong ✅.** Four real ones vanished here.
   Nothing protects the scan where the dropped one is the user's allergen.
3. It is silent. Every other bug found this week is the app mishandling
   something the label really says; this is the app acting on something the
   label does not say.

### Proposed fix — A, then B

**A. Cross-check against the database when a UPC decoded.** 46 of 95 corpus
scans decoded one, and for this product OFF holds the exact printed list. If the
extracted list and the OFF list disagree beyond a threshold, the read is not
trustworthy: prefer OFF's list, or cap at ❓ and ask for a clearer photo.

This is cheap (the lookup already happens), covers roughly half of all scans,
and would have caught this product outright. Note the existing asymmetry in
`rebuild-food.js`: branch A currently keeps the photo-sourced list on purpose.
This changes that rule, so it needs its own decision and its own tests.

**B. For the other half (no barcode), a second independent read — comparing the
ITEM LISTS, never the count.** Measured, not assumed: `IMG_6049` returned
exactly 10 ingredients on all four runs while the content changed underneath
("Almonds" invented in 3 of 4, "Evercrisp pressed cane juice" and "Wheat germ"
in all 4, four real ingredients dropped in all 4). A count-based comparison
passes every one of those runs. A list comparison fails 3 of 4.

The control says this is viable: a clear photo (`IMG_5987`) returned 18
ingredients on five consecutive runs, identical every time. So disagreement
between two reads is signal, not noise.

**Evidence that fix B is viable.** The same marshmallow product appears in three
corpus photos of differing quality:

| Photo | quality | read | correct? |
|---|---|---|---|
| `IMG_6071` | clear, flat, well lit | **7** | **exactly right** |
| `IMG_6067` | clear | 8 | close |
| `IMG_6074` | small, sideways, low contrast | 11, then 8, then a third list | all fabricated |

The packet prints 7. **The fabrication is triggered by photo quality, not by the
product** — a good photo of the same item reads exactly right. So two reads of a
good photo should agree, and two reads of a bad one already demonstrably do not.
Disagreement is a usable signal rather than noise. (Being confirmed by the §4
consistency run — if two reads of a GOOD photo also disagree, fix B is dead.)

**Explicitly rejected:** anything that asks the model to grade itself. Measured
and disproven on 2026-09-14 (P4-RC): asked how many ingredients were printed,
it answered `printed=1 read=1` on all three runs of a panel printing three.

### Tests

- Fixture from `IMG_6074.JPG`'s real vs extracted lists: the cross-check must
  flag it.
- A true read of a product whose OFF record differs harmlessly (wording,
  ordering, `*` footnotes) must NOT flag — otherwise the answer rate collapses.
- A product with no OFF record must fall through to today's behaviour, not ❓.

---

## P6 — the allergen line is missed about 10 times in 11 (S1)

> **MEASURED IN FULL 2026-09-16.** The heading's old "6 in 7" came from 7
> photos. All 31 candidates have since been checked by eye. Final numbers:
> **10 printed allergen lines missed, 1 captured, and 21 labels that print
> nothing correctly reported as nothing.** The rate barely moved; what changed
> is the SIZE of the problem. Seven of the ten misses are redundant — a legal
> Contains: line restating an ingredient already in the list, which the
> watchlist tags anyway. **Only three misses can actually change a verdict:**
> `IMG_6030` (peanut-allergy warning) and `IMG_6049`/`IMG_6050` (the same
> granola's MAY CONTAIN TREE NUTS…SESAME, missed on both shots).
>
> So the fix is still worth building — a ✅ on a label that says MAY CONTAIN
> TREE NUTS is exactly the failure this product exists to prevent — but it
> should be scoped as "three products in 103", not "thirty-one". Anyone sizing
> this work off the old candidate count will over-build it.

### What a user sees

A tree-nut-allergic user scans Whole Foods granola whose label says
**MAY CONTAIN TREE NUTS, WHEAT, SOY AND SESAME** and gets ✅.
A peanut-allergic user scans a Field Roast sausage whose label says it
**may not be suitable for people with a peanut allergy** and gets ✅.

### What is actually happening

Not a code bug. Both of today's shipped fixes handle these sentences correctly
once they arrive — `splitCombinedAdvisory` tags both of the above. The model
simply does not report the sentence.

Twenty of the 31 candidate photos have now been checked against the packet.
**Ten print an allergen line. One was captured.**

| Photo | Printed | Captured | Redundant? |
|---|---|---|---|
| `IMG_6042` | CONTAINS TREE NUT (COCONUT) INGREDIENTS. | **yes** | — |
| `IMG_6041` | *same sentence, same bottle, other shot* | no | yes |
| `IMG_6031` | CONTAINS: WHEAT. | no | yes |
| `IMG_6036` | CONTAINS WHEAT INGREDIENTS. | no | yes |
| `IMG_6060` | \*Organic. Contains milk and wheat. | no | yes |
| `IMG_6061` | *same pastry box, other shot* | no | yes\* |
| `IMG_6018` | CONTAINS: ALMONDS, SESAME SEEDS | no | yes |
| **`IMG_6030`** | **…MAY NOT BE SUITABLE FOR PEOPLE WITH A PEANUT ALLERGY.** | no | **NO** |
| **`IMG_6049`** | **MAY CONTAIN TREE NUTS, WHEAT, SOY AND SESAME.** | no | **NO** |
| **`IMG_6050`** | *same granola, other shot — same sentence* | no | **NO** |

\* `IMG_6061` read only 6 ingredients off a ~20-item panel, so "redundant" is not
safe to assume there — if milk was not among the 6, nothing flagged it at all.

Six misses are harmless: a legal `Contains:` line restating an allergen already
in the ingredient list, which the watchlist tags anyway. That is luck, not
design. Three name allergens absent from the recipe, and **two products missed
their warning on BOTH shots** — so this is not just a bad-angle problem.

The remaining ten checked photos print no allergen line and correctly reported
none, so the field itself works. This is recall on the sentences that are there.

### The proposed fix was tested before building — it works, with two caveats

**2026-09-16.** Cropping each missed label to its panel and re-sending it
through the ordinary photo path captured the advisory on **6 of 6** scans. The
same labels shot whole captured **0**. So the sentence is legible and the miss
is caused by the surrounding frame — a narrower re-ask is worth building.

Two things the fix must handle, both found by that run:

1. **Do not scope it to "the panel region".** `IMG_6030`'s panel prints only
   CONTAINS: WHEAT; its peanut warning is ~800px away beside the barcode, in
   small white-on-black type at right angles to the panel. One of the three
   dangerous misses would survive a panel-only re-ask untouched.
2. **Watch the resolution floor.** Both Field Roast crops came back "too blurry
   to read" (4/4). Narrowing the frame is what makes the advisory readable, and
   past some point it is what makes it unreadable. Whatever selects the region
   has to hold both.

### Proposed fix

**Not P7's fix B.** An earlier draft of this spec said the two were the same
mechanism and should be built once. The consistency run disproved it:
`advisory=false` on **all 14 logged runs**, including five scans of `IMG_6049`,
whose packet prints MAY CONTAIN TREE NUTS, WHEAT, SOY AND SESAME. The miss is
**deterministic, not flaky** — asking the same question twice returns the same
blind spot twice.

What is needed is a differently-SHAPED ask, not a repeat of the same one: a
narrow call on the panel region that asks only *"is an allergy sentence printed
here, and what does it say, word for word?"* — no ingredient list, no product
name, no barcode. That is a much smaller task than transcribing a panel, and it
is the one question the current call is demonstrably bad at answering while
busy doing everything else.

Untested. Before building it, run that narrow ask against the ten labels below
and see whether recall actually moves. If it does not, the sentence is not
reachable through this model at all and the honest fallback is to tell the user
so — "I can't reliably read warning lines; check the packet yourself if you have
an allergy" — rather than ship a fix that does not work.

The rate is now measured: **1 in 10**, on 20 photos. 11 candidates remain
unchecked, all of them repeat shots of products already covered, so the figure
is unlikely to move much.

### Tests

- The seven labels above as fixtures, with their printed sentences.
- The exclusion case must keep working: Amy's "does not use any peanuts" must
  still not flag peanut (`stripExclusionClauses`, already tested).

---

## B12 — a vegan is told vegan food is animal-derived (S2)

### What a user sees

Amy's **Vegan** Spinach & Cheeze Ravioli, scanned by a vegan:

> ❌ Better skip this — Has Organic **Vegan** Ricotta-Style Cheese *(animal-derived)*

### What is actually happening

`findTagByAlias` matches by containment, so "cheese" inside the printed name
wins. The whole category is affected:

| printed name | tagged |
|---|---|
| Organic Vegan Ricotta-Style Cheese | `milk_solids` |
| Vegan Cheese | `milk_solids` |
| Vegan Mozzarella-Style Shreds | `milk_solids` |
| Plant-Based Cheddar Style Slices | `milk_solids` |
| Dairy-Free Cream Cheese | `milk_solids` |
| Vegan Butter | `ghee_butter_cream` |

Failure direction is safe — a false ❌, never a false ✅. Nobody is endangered;
the app is close to useless for a vegan in the plant-based aisle.

### The trap — read before fixing

The obvious fix (suppress the dairy tag when the name says vegan / plant-based /
dairy-free) is **not safe as stated**. `milk_solids` serves two different users:
a vegan (diet) and a milk-ALLERGIC user (safety). Suppressing it outright makes
a "vegan cheese" invisible to someone with a dairy allergy — trading a harmless
false ❌ for a possible false ✅. That is the same trade P1-RC nearly made with
Amy's exclusion clause.

### Proposed fix

Use the qualifier **plus** the compound's own contents, which
`ingredient-split.js` already parses into `subIngredients`. For this ingredient
those are tofu, filtered water, coconut milk — no dairy. "Says vegan AND nothing
dairy inside the brackets" is a far stronger signal than the qualifier alone.

**Measured 2026-09-16:** a milk-ALLERGY user also gets ❌ on the ravioli, so the
mis-tag hits both axes. For a correctly-labelled vegan product, suppressing the
tag is the right answer for the vegan AND the milk-allergic user — the ingredient
genuinely contains no dairy, and its own bracket contents (tofu, coconut milk)
say so.

The residual risk is narrower than first written: only a MISLABELLED product —
one calling itself "vegan cheese" while containing casein — would be hidden, and
the sub-ingredient check would have to be fooled too. Decide explicitly, but the
sub-ingredient evidence makes suppressing both defensible.

### Tests

- The six names above: no dairy tag for a vegan.
- A bare "Cheese" or "Cream Cheese" still tags.
- A milk-allergic user still gets flagged on "Vegan Cheese" (the split above).
- `IMG_6045` end to end: ✅ for a vegan, ❌ for Jain (onion/garlic), unchanged.

---

## B13 — a vegan product answers "not sure" to vegans (S3)

`IMG_6031`/`IMG_6030`, Field Roast sausage, labelled Vegan on the pack, returned
`uncertain` for both veg and vegan on all three profile-matrix runs — while the
same photo returned a clean ❌ for Jain.

**Not diagnosed.** Answer-rate problem, not a safety one. Needs a look at what
tag is driving `uncertain` before any fix is proposed. Possibly the same
containment problem as B12 ("wheat gluten", "smoke flavor"), possibly a
`coverageInsufficient` cap.

---

## B14 — one product becomes two in the cache (S3)

Three of 46 decoded UPCs came back without a leading zero, and the same physical
product decoded both ways across photos:

```
IMG_5987  0708953651033      IMG_5986   708953651033     same tom yum cup
IMG_6004  0865174000337      IMG_6005   865174000337     same date syrup
```

Both pass the checksum; OFF resolves both to the same product (verified live).
But nothing normalises the string:

```js
// verdict-cache.js — productIdentity
const code = (upc || '').trim();
if (code) return `upc:${code}`;      // upc:0708953651033 !== upc:708953651033

// off-lookup.js — lookupByUpc
const cacheKey = `off:${OFF_CACHE_VERSION}:${upc}`;
```

Consequence: two OFF cache entries and two API calls per product, and — the part
that matters — **two verdict-cache identities**. `verdict-cache.js` exists to
guarantee "a re-scan can never flip a verdict"; across the two forms that
guarantee silently does not apply. Given P7, that guarantee is doing real work.

### Fix

Normalise to 13 digits (left-pad) before building either key. Bump
`CACHE_SCHEMA_VERSION` and `OFF_CACHE_VERSION` so existing entries age out
rather than being read under the new key.

### Tests

- `productIdentity(null, '708953651033') === productIdentity(null, '0708953651033')`
- 8-digit EAN-8 is left alone (it is a different symbology, not a short UPC).
- `validateUpcChecksum` still rejects `7777440001007` and `2867889985913`.

---

## What is NOT in this spec

Untested areas, from `docs/TEST_PLAN_SCAN.md`: same photo scanned repeatedly
(§4, open since 2026-08-19 and now partly evidenced by P7), two-photo combine
(§5), partial panels (§3), weak/Brave-sourced answers (§7), front-of-pack claims,
and the after-the-verdict actions on the photo path (§8).

P6's recall is now measured at 1 in 10 across 20 photos; the 11 unchecked
candidates are repeat shots of products already covered.

---

## B17 — a user with three allergies is told about one of them

**Severity S3.** The verdict is correct; the explanation is not.

### What happens

A user allergic to peanut, sesame and milk scans the Vosges bar:

```
*Vosges Coconut ash banana superdark…*
*❌ Better skip this*

▶︎ _Why_: May contain egg (animal-derived). May contain peanuts. And more.

*Worth knowing*
🚩 _Allergy_: may contain tree nuts, may contain wheat and may contain soy.
```

Sesame and milk appear nowhere. The user cannot tell that the app knows about
them.

### Why

Two rules that are each reasonable alone, and bad together:

1. `src/verdict.js:1299` names at most two violations, then "And more." This is
   deliberate (§3.4 — a multi-violation ❌ should not become a list).
2. A declared allergy is promoted to a hard violation, which removes it from
   the "Worth knowing" advisory list. Correct: it is no longer merely worth
   knowing.

Together, an allergy past the second slot is deleted from the message. And the
first slot is often not even an allergy — a user who never picked a diet is
treated as vegetarian, so "may contain egg" outranks everything the user
actually declared.

### The shape of a fix (not decided)

Options, cheapest first:

- **Rank the user's declared allergies above diet-derived violations** when
  choosing which two to name. Does not fix three allergies, fixes the common
  two.
- **Count the hidden ones**: "And 2 more." Honest, tiny, tells the user there is
  something to ask about.
- **Keep promoted allergens visible somewhere** — a separate line listing every
  declared rule that fired, with the two-item cap applying only to the prose.

The last is the only one that fully solves it, and it is the one that risks
turning the ❌ into the list §3.4 exists to prevent. Worth a copy decision
before any code.

### How it was found

2026-09-16, five-user live run on staging; see `docs/TEST_PLAN_SCAN.md`,
"several allergies at once, through a photo". The underlying mechanism passed
5/5 — this is purely what the user is shown.
