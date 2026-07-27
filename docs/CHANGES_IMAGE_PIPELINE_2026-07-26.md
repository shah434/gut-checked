# Image scan pipeline — what changed, 2026-07-26

**Branch:** `feature/off-name-ingredient-lookup`
**Status:** deployed to staging, validated with live photos. Not yet merged to prod.
**Files:** `src/identify.js` (new), `src/claude.js`, `src/rebuild-food.js`,
`src/off-lookup.js`, plus tests.

---

## Summary

Two problems, fixed together.

**Speed.** A front-of-pack photo scan took ~11.5 seconds and made four separate
calls to Claude. Two of those four contributed nothing to the answer. It now
makes one or two calls and takes 4.7–8.4 seconds.

**Correctness.** The pipeline could match a product to the wrong item in the
ingredient database and render a confident verdict from it. It could also
dead-end on a perfectly good photo. Both are fixed.

| | Before | After |
|---|---|---|
| Claude calls per scan | 4 | 1 (label readable) or 2 |
| Front-of-pack scan | 11.3s, often failed | 8.4s, answers |
| Back-label scan | 5.8s, or dead-ended | 4.8s |
| Cost per scan | $0.0110 | ~$0.0063 |
| Product matching | best match | exact match |

---

## 1. Why it was slow: three vision calls doing one job

The old code sent the photo to Claude with a compound instruction — *"analyse
the ingredient list if you can see it, OTHERWISE reply in exactly this format:
`PRODUCT: <name>`"* — and then chose what to do next by checking whether the
reply literally started with the text `PRODUCT:`.

Claude frequently answered conversationally instead of in that format. So two
more calls existed purely to recover from that:

- **Call 2** re-sent the whole image asking only "what product is this?"
- **Call 3** re-sent the whole image asking only "is there a barcode?"

Both fired on 2 of 2 traced scans. Together they cost ~3.5 seconds and 49% of
the money spent on a scan, and neither produced anything the answer used.

**The fix:** one call using the API's structured-output (tool) feature. The
response shape is now a *constraint* rather than a request, so it can't come
back in the wrong format. One call returns everything visible at once:

```
kind, ingredients_legible, ingredients[], product_name, variant, brand, barcode_digits
```

Calls 2 and 3 were deleted.

---

## 2. Why it dead-ended: capabilities nested inside each other

A user sent a photo of the **back** of an 88 Acres bar. Nutrition panel,
barcode, and ingredient text all clearly in frame. The bot replied:

> "I can see the front of the package but not the ingredient list. Send a photo
> of the back label."

It was already looking at the back label.

The cause: the barcode-handling code lived *inside* the branch that only ran
when Claude replied `PRODUCT:`. Claude couldn't read the small ingredient text,
so name extraction failed, so the function returned — twelve lines before the
barcode code it would have reached. A legible barcode sat in that photo and was
never looked at.

**The fix:** the extraction returns every field independently. An unreadable
ingredient panel and a readable barcode are now both reported, and no field can
make another unreachable. The handler also never gives up early any more — when
something fails, it asks for the specific thing that's missing rather than
assuming the photo was a front-of-pack shot.

---

## 3. Why verdicts could be wrong: "best match" on product name

This is the most important change.

When the ingredient list can't be read, the bot looks the product up in
OpenFoodFacts by name. The old matching rule required the brand to agree plus
**one** meaningful word in common.

Observed on staging: Claude read a bar as *"88 Acres Seed Bar"*, and the lookup
accepted OpenFoodFacts' generic *"Seed + Oat Bar"* — matching on the single
word "seed". The bar in the user's hand was the Cookies & Cream variant. Same
brand, same category, **different recipe and different allergens.** The verdict
would have been rendered from the wrong product's ingredients.

**The fix — three gates, all required, all failing closed:**

1. **Brand** must agree.
2. **Variant** — every flavour word ("Cookies & Cream", "Masala") must appear in
   the candidate.
3. **Significant tokens must be equal as a set**, not merely overlap.

Not literal string equality, which would reject "Parle-G Gold" against
OpenFoodFacts' "Parle-G Gold Biscuits" — the same product, listed with its
category noun. Equality is enforced over the words that actually distinguish
one product from another, after removing brand names, marketing words ("Real
Food", "Original") and category nouns ("biscuits", "chips") from both sides.

**Accepted cost:** this produces false negatives. If a package front says
"Cookies & Cream Bar" and the database says "Cookies and cream seed + oat bar",
that is almost certainly the same product and we now reject it. A false negative
falls through to another source or asks the user. A false positive gives someone
a confident verdict about food they're about to eat, based on a different
product. There's a test recording this trade explicitly so it isn't rediscovered
as a bug later.

Related: the extraction now demands the **complete** printed product name
including flavour, because a shortened read is what caused the bad match above.

---

## 4. Why the front-of-pack path kept failing: bad database queries

We assumed OpenFoodFacts didn't carry these products. The logs say otherwise —
same product, same database, two queries:

```
"88 Acres Cookies & Cream Real Food Seed & Oat Bar"  ->  0 results
"88 Acres Seed Bar"                                  ->  hit
```

OpenFoodFacts' search is a literal term match and chokes on long names. So a
scan that correctly captured the *full* printed name got **worse** retrieval
than a sloppy one. The front path wasn't short on coverage — it was asking
badly, then falling through to a web search that returns marketing copy
("plant-based", "allergy-friendly") rather than ingredient panels.

**The fix:** if the primary query returns nothing usable, two shorter variants
fire concurrently (full name minus marketing words; brand plus flavour). A wider
pool of candidates can't loosen what gets *accepted* — every candidate still has
to clear the three gates above — it only gives those gates more chances to find
the right product.

This works. On staging the 88 Acres front scan now goes:
primary query → two 503s → retry succeeds → still no match → widen → **hit**,
and returns a verdict where every previous run failed.

*Note for review:* the first version of this fired four queries each with a full
retry budget — up to twelve requests per scan against a rate-limited public API.
The test suite caught it. It's now bounded at three, with retries only on the
primary.

---

## 5. Smaller changes

- **No more discarded output.** Both branches compute the verdict in code from
  the ingredient tags. The old code asked Claude for a prose verdict as well and
  then threw it away — on one scan that was 700 tokens, truncated at the ceiling,
  taking 5.0 of that scan's 10.3 seconds.
- **Debug notes capped at six words.** They were 40-token paragraphs, generated
  on every scan, read by nobody. Output tokens are wall-clock time.
- **Barcodes seen on a readable-label photo** are recorded in `scan_history`
  without being allowed to override the label. A label in hand beats any
  database — see §6.

---

## 6. Known issues, not fixed here

**Vision cannot read barcodes.** The same 88 Acres barcode came back as
`100351107979`, `10035110079`, and `100351107379` across three scans. The
checksum rejected the bad ones, so nothing incorrect reached a user, but it
means we effectively never get a usable barcode. A local barcode decoder (WASM,
runs in the Worker, no API call) would fix this and is the obvious next step —
barcodes are designed to survive blur and angle in a way that small print isn't.

**Product names read inconsistently.** One cookie packet has come back as
"Glucoe Cook Cookies", "Glucose cook (cookies)", and "G Gluco Cook". Harmless
today, but it matters for any future product-keyed ingredient cache — one
product would fragment into three entries. Another reason to want barcodes.

**Answer rate.** The exact-match gate is stricter than what it replaced, so some
scans that previously produced an answer will now ask for a back-label photo
instead. The wider queries (§4) offset this. The next lever, not yet built, is
fetching the actual product page from web-search results instead of using the
search-result snippets, which are marketing copy.

**OpenFoodFacts is flaky.** ~40% of individual requests fail. One lookup on
staging took five requests. Retries handle it, but it's worth watching if volume
grows.

---

## 7. Testing

93 tests passing across the touched modules, including new coverage for:

- ingredients being **discarded** when the model says the panel wasn't legible
  (it sometimes supplies a plausible list anyway — that's a recalled recipe, not
  a reading, and it must never drive a verdict)
- the exact-match gate, including the staging bug case and the accepted false
  negative
- query widening firing on a miss and *not* firing on a hit
- structured-call failures returning null rather than throwing

Live-validated on staging with front-of-pack, back-label, and barcode photos.

---

## 8. Reference

- `docs/PERF_FRONT_OF_PACK_2026-07-26.md` — original latency measurement
- `docs/PERF_LATENCY_PLAN_2026-07-26.md` — analysis and options
- `docs/LOOKUP_ARCHITECTURE_2026-07-26.md` — the pipeline design this implements
