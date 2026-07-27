# Performance — front-of-pack scan latency & cost

**Status:** measured, not fixed. Nothing in this document has been implemented.
**Date:** 2026-07-26
**Branch at time of writing:** `feature/off-name-ingredient-lookup` (commit `47af587`)
**Measured on:** `asksamta-ingredient-staging`, via `npx wrangler tail --env staging`

Read §1 and §2 first — they're the whole problem. §5 is the proposed work.

---

## 0. Context — how we got here, and what already shipped

A user sent a photo of an 88 Acres Cookies & Cream bar. The bot replied "I can
see this is the product front, but I don't have a readable ingredient
list… send a photo of the back label."

Tracing that produced a **separate, already-committed fix** (commit `47af587`,
not yet merged or pushed to prod): branch B could only reach OpenFoodFacts via
a barcode read off the photo, but on a front-of-pack shot the barcode is on the
*back*, so structured lookup was near-unreachable and every such scan fell to
Brave web snippets — which return marketing copy, not ingredient panels. That
commit adds `lookupIngredientsByName` (OFF search keyed on the product name
Claude already read), gated behind a new strict brand+token matcher.

**That fix is verified working** — see the Bob's Red Mill trace in §2. This
document is about a *different* problem noticed in the same logs: the scan
takes ~11.5 seconds and costs ~$0.011, and roughly half of both is avoidable.

There is also an **open, unresolved question about OFF's endpoint** — see §6.
It touches the same code block, so sequencing matters.

---

## 1. The headline

A front-of-pack photo scan makes **four sequential Claude calls**, three of
which re-upload the image. Two of those four calls are close to pure waste.

- **Latency:** 11.3s and 11.7s on the two observed scans.
- **Cost:** ~$0.0110 per scan at Haiku pricing.
- **Avoidable:** ~3.5s and ~$0.0054 (≈49% of scan cost) on the common path.

The OpenFoodFacts/Brave lookup is *not* the bottleneck — it's 0.4–1.2s of the
~11.5s. The model calls are.

---

## 2. Raw evidence

Two scans, both from `wrangler tail --env staging`, 2026-07-26 ~13:55–13:57.

### Scan A — 88 Acres (OFF returned 503, fell through to Brave)

```
[perf] phase1_parallel=339ms type=image
[perf] image_ready=2004ms
[perf] claude_start=2004ms
[cost] in=2135 cache_w=0 cache_r=9432 out=32
[perf] claude_done=3274ms
[image] name_extract_retry latency=3274ms
[cost] in=1678 cache_w=0 cache_r=9432 out=25
[image] name_extract_retry success="PRODUCT: 88 Acres Cookies & Cream Real Food Seed & Oat Bar"
[image] branch=B product="88 Acres Cookies & Cream Real Food Seed & Oat Bar" latency=4443ms
[cost] in=1683 cache_w=0 cache_r=9432 out=5
[upc] dedicated_call_none response="NONE"
[off] lookupIngredientsByName: searching 88 Acres Cookies & Cream Real Food Seed & Oat Bar
[off] ing_search_http_error status= 503
[search] searchProductIngredients: searching for 88 Acres ...
[search] Brave status: 200 / result count: 3 / snippets length: 817
[perf] claude_start=7185ms
[cost] in=732 cache_w=0 cache_r=9432 out=128
[perf] claude_done=10092ms
[perf] sent=11296ms TOTAL
```

### Scan B — Bob's Red Mill (OFF name lookup HIT — the new path working)

```
[perf] phase1_parallel=252ms type=image
[perf] image_ready=1269ms
[perf] claude_start=1269ms
[cost] in=2135 cache_w=0 cache_r=9432 out=32
[perf] claude_done=3320ms
[image] name_extract_retry latency=3320ms
[cost] in=1678 cache_w=0 cache_r=9432 out=26
[image] name_extract_retry success="PRODUCT: Bob's Red Mill Gluten Free 1 to 1 Baking Flour"
[image] branch=B product="Bob's Red Mill Gluten Free 1 to 1 Baking Flour" latency=5232ms
[cost] in=1683 cache_w=0 cache_r=9432 out=5
[upc] dedicated_call_none response="NONE"
[off] lookupIngredientsByName: searching Bob's Red Mill Gluten Free 1 to 1 Baking Flour
[off] ing_search_hit name= Bob's Red Mill ... matched= Gluten Free 1 To 1 Baking Flour
[off] name_sourced product="Gluten Free 1 To 1 Baking Flour" code=3136667034533
[perf] claude_start=7641ms
[cost] in=476 cache_w=0 cache_r=9432 out=370
[perf] claude_done=10706ms
[tagging] branch=B ingredients=6 tagged=1 conflicts=1
[perf] sent=11673ms TOTAL engine=new verdict=safe cache=miss
```

### Derived breakdown

| Stage | Scan A | Scan B |
|---|---|---|
| Phase 1 parallel I/O | 339ms | 252ms |
| WhatsApp image download | ~1.7s | ~1.0s |
| **Claude 1** — identify/analyse (image) | 1.3s | 2.1s |
| **Claude 2** — `name_extract_retry` (image) | 1.2s | 1.9s |
| **Claude 3** — dedicated barcode (image) | ~1.5s | ~2.0s |
| OFF lookup + Brave | ~1.2s | ~0.4s |
| **Claude 4** — final verdict (text) | 2.9s | 3.1s |
| **Total to send** | **11.3s** | **11.7s** |

Claude 3's duration is inferred (the gap between `branch=B` and
`claude_start`, minus the observed OFF/Brave time) — it has no `[perf]` line
of its own. Adding one is a prerequisite for measuring the fix (§5.0).

### Cost per scan (logged tokens × `PRICES` in `src/claude.js`)

Rates: input $1/M, cacheRead $0.10/M, output $5/M.

| Call | in | cache_r | out | Cost |
|---|---|---|---|---|
| 1 — identify | 2135 | 9432 | 32 | $0.00324 |
| 2 — name retry | 1678 | 9432 | 25 | $0.00275 |
| 3 — barcode | 1683 | 9432 | 5 | $0.00265 |
| 4 — verdict | 732 | 9432 | 128 | $0.00232 |
| | | | | **$0.01096** |

Prompt caching is working correctly — `cache_r=9432` on every call, `cache_w=0`
(reading an existing entry, not rewriting it). That part needs no attention.

**Calls 2 and 3 together are $0.0054 — 49% of the scan.**

At the current $8/day image spend ceiling (`worker.js:235`), $0.011/scan caps
the product at roughly 730 image scans/day. Removing calls 2 and 3 roughly
doubles that headroom.

---

## 3. Root cause A — `name_extract_retry` fires every time

**Where:** `src/rebuild-food.js:264-290`

Claude call 1 is asked to do two things at once: analyse the label if visible,
*otherwise* reply in a strict `PRODUCT:` / `BARCODE:` format and nothing else
(`rebuild-food.js:234-238`). When it instead answers conversationally, a
regex tries to salvage a product name; if that fails, call 2 re-asks for just
the name.

**Observed: the retry fired on 2 of 2 scans.** The existing comment treats this
as an occasional fallback ("Claude sometimes ignores the PRODUCT: format"). On
this sample it is not occasional — it is the normal path, and every
front-of-pack scan is paying ~1.5s and $0.0028 for it.

Worth noting the retry's prompt is nearly identical to the instruction call 1
already had, minus the analysis branch. That it succeeds where call 1 fails
suggests the *compound* instruction is the problem, not the format.

Directions, in rough order of appeal:

1. Tighten call 1's instruction so the format is complied with first time —
   cheapest if it works, zero architectural change. Needs prompt iteration
   against real photos, not reasoning from the desk.
2. Split the decision: a cheap, tiny-`max_tokens` "is the ingredient list
   visible, and what is this product?" call, then branch. Trades a guaranteed
   small call for a probabilistic large one.
3. Widen the salvage regex at `rebuild-food.js:266`. Least satisfying — it's
   chasing model prose with patterns, which is the treadmill `HANDOFF.md` §2a
   explicitly warns against elsewhere.

---

## 4. Root cause B — the dedicated barcode call is structurally near-useless

**Where:** `src/rebuild-food.js:364-379`

When call 1 didn't emit a `BARCODE:` line, call 3 re-uploads the image and asks
only for a barcode.

**Observed: `dedicated_call_none` on 2 of 2 scans**, which is what it must
almost always return — the barcode and the ingredient list are both on the
*back* of a package. If the user photographed the back, branch A reads the
ingredients directly and none of this runs. So the barcode call is spending
~2s and $0.0027 on a photo that structurally can't contain a barcode.

This was a reasonable design *before* `lookupIngredientsByName` existed —
the barcode was the only route to structured data, so it was worth a
speculative call. Now there's a name-keyed route that needs no model call at
all, which changes the calculus.

---

## 5. Proposed work

Ordered. Each is independently shippable and independently measurable.

### 5.0 — Prerequisite: instrument the barcode call

Add a `[perf]` line around `rebuild-food.js:364-379`. Its duration is currently
inferred, and "did the fix help" can't be answered without it. Ten minutes.

### 5.0b — Retry the OFF lookup — ✅ DONE (2026-07-26, uncommitted)

**Effect: lifts expected name-lookup success from ~60% to ~94%.**

Implemented in `src/off-lookup.js` as `offFetchWithRetry` — 3 attempts, 1200ms
per-attempt timeout, 150ms backoff, retrying 5xx and network errors only (a
4xx or a 200-with-no-match is a real answer, not flakiness). Applied to both
`lookupIngredientsByName` and `lookupByName`. Six tests cover recovery,
budget exhaustion, the 4xx no-retry rule, and network-throw recovery.

`lookupByUpc` was deliberately NOT changed — it hits a different endpoint
(`api/v2/product`, a direct key lookup rather than a search) with no evidence
of flakiness. Worth noting though: it still uses a bare `fetch` with **no
timeout at all**, so a hanging OFF request blocks the whole scan until the
Worker's own limits fire. Latent, unmeasured, not addressed here.

### 5.1 — Reorder: OFF name lookup before the barcode call

**Expected saving: ~2s and ~$0.0027 on most front-of-pack scans.**

Today: barcode call → OFF-by-UPC → OFF-by-name → Brave.
Proposed: OFF-by-name → (only on miss) barcode call → OFF-by-UPC → Brave.

Rationale: a product name we already hold beats a barcode we probably can't
see. The barcode path stays fully intact as the fallback, so nothing that works
today stops working.

Caveat worth thinking about: a barcode is a *stronger* identity signal than a
name. Preferring the name path means occasionally accepting a name match where
a barcode would have been exact. The strict gate
(`productNamesConfidentlyMatch`, requiring brand-token + non-generic-name-token
overlap, failing closed) is what makes that acceptable — do not loosen it to
raise the hit rate. See §7.

### 5.2 — Stop `name_extract_retry` firing on every scan

**Expected saving: ~1.5s and ~$0.0028.**

See §3. Start with option 1 (prompt compliance) and measure over ~10 real
photos before reaching for a structural change. This is the larger and less
certain of the two wins.

### 5.3 — Consider parallelism

Once 5.1 lands, the remaining sequence is: image download → Claude 1 →
lookup → Claude 4. The lookup can't start before Claude 1 names the product, so
there's little left to overlap. Probably not worth pursuing; noted so the next
session doesn't re-derive it.

**Combined expected effect: ~11.5s → ~8s, ~$0.011 → ~$0.0055 per scan.**
Both figures are from a 2-scan sample. Re-measure before and after.

---

## 6. Blocking dependency — the OpenFoodFacts endpoint is unreliable

Scan A logged `[off] ing_search_http_error status= 503`. Both
`lookupIngredientsByName` (new) and `lookupByName` (pre-existing) use OFF's
legacy `cgi/search.pl`, which is heavily rate-limited.

**Implication beyond this work:** `resolveUncertainVeganStatus` — the
uncertainty auto-lookup shipped earlier — depends on `lookupByName` and the
same endpoint. It degrades to "no corroboration" rather than an error, so a
persistent failure would be invisible. It may have been effectively dead in
production since it shipped. Worth confirming separately.

### Measured reliability of `cgi/search.pl`

Five sequential requests, same query, 1s apart, from a normal network
(2026-07-26):

```
legacy try 1 200
legacy try 2 503
legacy try 3 200
legacy try 4 200
legacy try 5 503
```

**40% failure.** Note the *pattern*: failures are interleaved, not sustained,
and there's no degradation as the run proceeds. That is backend flakiness, not
a rate limit that we're tripping — which matters, because it means a retry
actually helps. (A sustained rate-limit would not be fixable by retrying.)

So the reliability fix is cheaper than an endpoint migration:

| Strategy | Expected failure rate |
|---|---|
| No retry (today) | ~40% |
| 1 retry | ~16% |
| 2 retries | ~6% |

Each retry costs one HTTP round trip. OFF answered in ~0.4s on scan B, so two
retries add ≤~0.8s worst case — against a Claude call at ~2.0s. Worth it.

**Revised recommendation:** add a short retry (2 attempts, ~200-300ms backoff)
to *both* `lookupIngredientsByName` and `lookupByName`. Do this regardless of
the endpoint decision — it's the higher-value, lower-risk change, and it
applies to whatever endpoint is used.

### The newer OFF search service was probed and REJECTED

`https://search.openfoodfacts.org/search` returned HTTP 200, but three things
ruled it out (probe, 2026-07-26, query `88 acres cookies cream`):

1. **No ingredients.** `ingredients_text` was explicitly requested in `fields`
   and came back absent on every hit. That is the entire reason this lookup
   exists.
2. **Worse relevance.** Top hits were Triple berry crumble, Chocolate Brownie
   Protein Bar, Chocolate chip bar — not Cookies & Cream. The legacy endpoint
   returns the correct product *with* full ingredients as hit #1
   (`0810035110793`).
3. **Different response shape.** `hits` instead of `products`, and `brands` as
   an ARRAY (`["88 Acres"]`) rather than a comma-separated string.

Point 3 also exposed a latent bug in our own code, now fixed: `nameTokens`
called `.toLowerCase()` on the brands value, so an array would throw and be
swallowed by the caller's try/catch into a silent "product not found."

**Decision: stay on `cgi/search.pl`, add retry.** Do not migrate.

**Corrected note on `resolveUncertainVeganStatus`:** an earlier draft of this
doc suggested it may have been effectively dead in production. With 40% rather
than 100% failure, that's too strong — it has been working roughly 60% of the
time and failing silently the rest. That is arguably worse than being dead,
because it looks functional.

Sequencing: §5.1 reorders the same block of code, so land the retry (and any
endpoint change) first rather than editing the block twice.

---

## 7. Open questions someone needs to decide

1. **Endpoint** (§6) — retry alone (measured sufficient: ~40% → ~6% failure),
   or also migrate to OFF's newer search service as primary? The comparison
   probe was never run. Retry is recommended either way.
2. **Regional formulations.** Scan B matched `code=3136667034533`. EAN-13
   prefixes 300–379 are France; Bob's Red Mill is a US brand (prefix 0).
   Probably a mis-entered barcode in OFF, but it could mean an EU listing was
   matched — and EU/US formulations of the same product can genuinely differ.
   For a safety product: prefer country/language-matched entries, or accept
   any? Currently accepts any.
3. **Prompt compliance vs. structural split** (§5.2) — how much prompt
   iteration before restructuring the call?
4. **Is 11.5s actually a problem?** The user gets "Reviewing your request 🔍"
   immediately (`worker.js:255`), so the wait is acknowledged, not silent.
   Nobody has tested whether real users abandon. The *cost* halving is a
   solid win regardless; the latency win may matter less than it looks.

---

## 8. How to reproduce the measurement

```
npx wrangler deploy --env staging
npx wrangler tail --env staging
```

Then send a **front-of-pack** photo (a product's front face, no ingredient
panel visible) to the staging WhatsApp number. Bob's Red Mill 1-to-1 Baking
Flour is a known OFF hit; 88 Acres Cookies & Cream is a known OFF entry whose
lookup 503'd.

Key log lines:

| Line | Meaning |
|---|---|
| `[image] branch=B` | front-of-pack path — the one this doc is about |
| `[image] branch=A` | ingredient list was visible; none of this applies |
| `[image] name_extract_retry` | Claude call 2 fired (§3) |
| `[upc] dedicated_call_none` | Claude call 3 fired and found nothing (§4) |
| `[off] name_sourced` | the new name path succeeded |
| `[off] ing_search_miss` | OFF answered, no candidate cleared the strict gate |
| `[off] ing_search_http_error` | OFF itself failed (§6) |
| `[search] searchProductIngredients` | fell through to Brave |
| `[perf] sent=…ms TOTAL` | end-to-end |
| `[cost] in=… cache_r=… out=…` | one line per Claude call — count them |

---

## 9. Related, deliberately out of scope here

- `[pending] event=corrupt reason=remove_confirm_without_tag` appeared in the
  same logs for a different user. Current `serializePending` refuses to write
  that record without a tag, so it's most likely a stale row from older code —
  but the effect is a silently dead "remove X?" confirmation. Unrelated to
  performance; needs its own look.
- `[tagging] branch=B ingredients=6 tagged=1 conflicts=1` — a dictionary tag
  overrode a different model tag. `ingredient-tagging.js:84` says to log these
  for content-team review; nobody is reviewing them.
- Broader architectural findings are in `docs/CODE_ANALYSIS_2026-07-26.md`,
  including a higher-priority security item (`APP_SECRET` unset, §5.1 there).
