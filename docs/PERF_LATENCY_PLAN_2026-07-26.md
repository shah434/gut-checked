# Latency plan — addendum to PERF_FRONT_OF_PACK_2026-07-26.md

**Status:** proposal. Nothing here is implemented or measured beyond what the
parent doc measured.
**Date:** 2026-07-26 (revised same day — see §1.1)
**Relationship to the parent doc:** the parent measured the problem correctly.
This disagrees with its *conclusion* — that §5's list is the right work.

Read §1 and §4. §4 is the actual plan.

---

## 1. The premise this document now assumes

**Branch B is the dominant path and will stay that way.**

A shopper sees the front of a package on a shelf. The front is the identifying
face — it's what's visible without touching anything. The natural first action
is to photograph what they're already looking at, frequently without picking
the product up at all.

Everything follows from that. Specifically, it means:

- The ingredient panel is not available. (Back of pack.)
- **The barcode is not available either.** (Also back of pack.)
- Product identity can only come from the front image.
- Ingredients can only come from an external database.

So the sequence `identify → look up → judge` is structural, and each stage is a
network round trip that depends on the previous one's output.

### 1.1 What this revises

An earlier revision of this document recommended local barcode decoding
(WASM/zxing) as the primary fix. **That recommendation is withdrawn as the
primary path.** It assumed a barcode would be in frame; under the premise
above it almost never is. A user holding the product close enough to decode a
barcode could simply photograph the label and land on branch A.

Barcode decoding remains worthwhile as a *secondary* path — it is cheap, and it
does serve the subset who do pick the product up — but it is not the answer to
branch B and should not be sequenced first.

It also revises the "redirect users to the back label" recommendation. Copy can
shift some traffic, but it fights the natural gesture, and a user who has to be
told to pick up and rotate a package has already lost the thing that makes this
better than a competitor's app.

---

## 2. Measure these first

Two of these gate real decisions. All are ~a day, total.

### 2.1 Branch A / B split

Grep production logs for `[image] branch=A` vs `branch=B`. The premise in §1 is
behavioural reasoning, not observation, and it is cheap to confirm. Note that
the current bot *replies* "send a photo of the back label" on branch B failure,
so users may be partially trained already — which would show up here.

Branch A's latency is also unmeasured (estimated ~5-6s).

### 2.2 Repeat rate across users

**This is the one that decides §4.6.** From `scan_history` (migration 006):
how concentrated are scans across distinct products? If the top 200 SKUs cover
most scans, verdict caching is the single largest remaining win. If the tail is
flat, it is nearly worthless.

Community shopping behaviour suggests high concentration — the same brands
recur across a diaspora community — but this is an assumption until queried.

### 2.3 OpenFoodFacts coverage on products users actually scan

The parent doc's §5.0b claims a retry lifts name-lookup success from ~60% to
~94%. That conflates two things. §6's evidence is five HTTP requests returning
200/503 — that measures **endpoint uptime**, not whether usable ingredients
come back. The real rate is:

```
P(endpoint up) × P(product is in OFF) × P(it clears productNamesConfidentlyMatch)
```

Terms 2 and 3 are unmeasured, and the strict gate deliberately fails closed.
OFF is crowdsourced, well-covered on US/EU packaged goods, unknown on Parle-G,
MDH, Haldiram, Gits — plausibly a large share of this user base.

**Test:** 30 barcodes from an Indian grocery through `lookupByUpc`; report hit
rate. Low coverage means most scans fall to Brave snippets, which are marketing
copy rather than ingredient panels — a quality problem as much as a latency one.

---

## 3. Where branch B's 11.5s actually goes

From the parent doc's two traces, with the stage it omitted added back:

| Stage | Scan A | Scan B | Removable? |
|---|---|---|---|
| Phase 1 parallel I/O | 339ms | 252ms | no |
| WhatsApp image download | ~1.7s | ~1.0s | no — Meta needs 2 round trips |
| Claude 1 — identify | 1.3s | 2.1s | no — this is the only identity source |
| Claude 2 — `name_extract_retry` | 1.2s | 1.9s | **yes** — §4.2 |
| Claude 3 — dedicated barcode | ~1.5s | ~2.0s | **yes** — §4.1 |
| OFF + Brave lookup | ~1.2s | ~0.4s | partly — §4.4 |
| Claude 4 — verdict | 2.9s | 3.1s | partly — §4.3 |
| **post-verdict → sent** | **1.2s** | **0.97s** | partly — §4.5 |
| **Total** | **11.3s** | **11.7s** | |

The parent doc's own table omits the last row; its stages sum to ~10.1s of an
11.3s total. That ~1.2s is verdict evaluation, tagging, scan-history write, and
the WhatsApp send — 10% of the wait, after all model work, uninstrumented.

**Two of the four Claude calls do not contribute to the answer.** Both exist
because call 1 fails to comply with the reply format it was given.

---

## 4. Branch B improvements, ranked

Ordered by (latency saved × confidence) ÷ effort.

### 4.1 Delete the dedicated barcode call outright — ~2s

`rebuild-food.js:364-379`. When call 1 emits no `BARCODE:` line, the code
re-uploads the image and asks Claude to find a barcode. It returned `NONE` on
2 of 2 observed scans.

Under §1's premise this call can *never* succeed on the dominant path — the
barcode is not in frame. The parent doc's §5.1 proposes reordering it behind
the OFF name lookup; that is too conservative. Delete it. Keep the `BARCODE:`
line in call 1's output schema so a barcode is still used when one happens to
be visible, at zero marginal cost.

~2s and $0.0027 (25% of scan cost). Trivial effort, highest confidence item
here.

### 4.2 Force structured output on call 1 — ~1.5s

`claude.js:62-67` sends no `tools` parameter — the API is used for free-text
completion where a schema is wanted. The branch is then chosen by string
matching model prose (`startsWith('PRODUCT:')`), and when Claude answers
conversationally instead, a regex salvage at `:266` runs, and failing that a
whole extra vision call (`name_extract_retry`).

Replace with a forced tool call:
`{ingredients_visible, product_name, barcode, ingredients[]}`. Format
compliance becomes deterministic rather than probabilistic, and branch
detection stops being prose parsing.

The parent doc's §5.2 proposes prompt iteration for this. Prompt tuning
reduces the failure rate; a schema eliminates the failure mode.

### 4.3 Stream and shorten the verdict call — ~1-1.5s

Claude 4 is the largest single stage and the parent doc's §5 proposes nothing
for it. Scan B generated 370 output tokens against `max_tokens: 700` — roughly
~1.5s time-to-first-token plus ~1.5s generation.

Two levers:
- **Shorten.** 370 tokens is a lot for "is this safe." Lower `max_tokens` and
  prompt for brevity.
- **Stream.** Set `stream: true` in `claude.js` and send the verdict line as
  its own WhatsApp message the moment it exists, with reasoning following.
  Time-to-verdict drops by most of the generation time even though total time
  is unchanged.

Helps branch A equally.

### 4.4 Run OFF and Brave concurrently — ~0.5-0.8s on OFF misses

Today the lookup is a sequential fallback chain: OFF-by-UPC → OFF-by-name →
Brave (`rebuild-food.js:404-416`). Each miss pays full latency before the next
starts, and §5.0b's retries will make the OFF leg slower.

Fire OFF-by-name and Brave together; prefer OFF's structured result when it
arrives, fall back to Brave otherwise. Costs a Brave call that is sometimes
discarded — Brave is cheap and this is the difference between one round trip
and three.

### 4.5 Instrument and attack the post-verdict second — up to ~1s

~1.0-1.2s between `claude_done` and `sent`, entirely unexamined. Some is the
WhatsApp API round trip and irreducible. Some is verdict evaluation, tagging,
and the scan-history write, and may belong in `ctx.waitUntil` rather than on
the critical path. Instrument before assuming which.

### 4.6 Verdict cache keyed on normalised product name — ~2.5s on repeats

**Gated on §2.2.** The largest remaining win if the repeat rate supports it,
because it skips *both* the lookup and the verdict call. A cache hit reduces
branch B to: download → identify → KV read → send.

The existing cache keys on Claude's raw free-text product name, so "Parle-G
Gold Biscuits" and "Parle G Gold" are separate entries and the hit rate is
structurally poor. Normalise: lowercase, strip punctuation, drop size/count
tokens, sort remaining tokens. The `GENERIC_NAME_TOKENS` set in
`off-lookup.js:81` is a starting point.

**Pre-warm it.** A cron already runs at midnight UTC for the Jain calendar.
Extend it to resolve and cache verdicts for the top N products in
`scan_history`. Then the cache is warm for common products on first scan rather
than second, which is what makes this worth building at current user volume.

Safety note: cache the *ingredients and tagging*, keyed to product. Verdicts
depend on the user's community and strictness, so either key those in or
re-render the verdict from cached ingredients — do not serve one user's verdict
to another.

### 4.7 Downscale the image for the identity call — ~0.3-0.7s, with a caveat

Call 1's `in=2135` is mostly image tokens (~1600). Identity from front-of-pack
branding does not need full resolution — logos and product names are legible
well below what a phone captures. A smaller image is faster to upload and
cheaper to process.

The caveat: branch A needs full resolution to read fine-print ingredient
panels, and the branch is unknown until after the call. Under §1's premise
(branch B dominant) downscaling by default and re-requesting at full resolution
for branch A may be the right trade — but it makes branch A *worse*, so
sequence it after §2.1 confirms the split.

### 4.8 Perceptual-hash identity cache — speculative, flagged not recommended

A dHash of the downloaded image matched against previously-seen hashes could
skip the vision call entirely on a repeat scan, taking branch B to ~2s.

**The risk is disqualifying without careful work:** product variants share
packaging design. Lay's Classic and Lay's Masala, or a regular and a "no onion
garlic" variant, differ by a small region of the label. A false match serves
the wrong ingredient list and produces a confident wrong verdict — the exact
failure the strategy doc names as the top reputational threat. Any
implementation needs a very tight Hamming threshold and must fail open to the
vision call. Recorded for completeness; do not start here.

---

## 5. Expected result

Applying §4.1-§4.5:

```
download 1.5s + identify 2.0s + lookup 0.5s + verdict 1.5s + send 0.5s ≈ 6.0s
```

Plus §4.6 on a cache hit:

```
download 1.5s + identify 2.0s + cache 0.05s + send 0.5s ≈ 4.0s
```

**Branch B's honest floor is ~4s**, set by the image download and one
unavoidable vision call. It is not 2.5s; the earlier revision of this document
was wrong because it assumed a barcode.

Getting materially below 4s requires eliminating the vision call (§4.8, not
recommended) or changing the input away from a WhatsApp photo entirely — which
is a product decision, not an engineering one.

---

## 6. Therefore: the two-message pattern is part of the design

Not a consolation prize. If the floor is ~4s and the cold path is ~6s, what the
user experiences during that window is a design surface, not a gap to apologise
for.

`worker.js:255` currently sends "Reviewing your request... 🔍" *before any work
starts*, so it carries no information and goes stale for eleven seconds.
Replace with:

1. **At ~3.5s, once call 1 has identified the product:** *"Parle-G Gold —
   checking ingredients…"* Non-blocking. This also surfaces misidentification
   immediately, which today is invisible until the verdict is already wrong.
2. **The verdict line as its own message** the moment it exists (§4.3's
   streaming makes this possible), reasoning following.

A user who gets the right product name back at 3.5 seconds knows the system
heard them, which is most of what the wait costs.

---

## 7. Sequencing

| Order | Work | Effect | Gated on |
|---|---|---|---|
| 1 | Measure §2.1, §2.2, §2.3 | none | — |
| 2 | Instrument call 3, the lookup, and post-verdict | none | — |
| 3 | §4.1 delete barcode call | ~2s | — |
| 4 | §4.2 structured output | ~1.5s | — |
| 5 | §4.3 shorten + stream verdict | ~1-1.5s | — |
| 6 | §6 two-message pattern | perceived | §4.3 for part 2 |
| 7 | §4.5 post-verdict second | up to ~1s | step 2 |
| 8 | §4.4 parallel OFF + Brave | ~0.5-0.8s | §2.3 |
| 9 | §4.6 verdict cache + pre-warm | ~2.5s on repeats | §2.2 |
| 10 | §4.7 downscale | ~0.3-0.7s | §2.1 |

Steps 3-5 are ~4.5s for a few days of work and carry no dependency on any
measurement. They are the place to start.

Note that §4.1 and §4.2 supersede the parent doc's §5.1 and §5.2 respectively —
delete rather than reorder, schema rather than prompt iteration. The parent's
§5.0b (OFF retry) remains valid and independent.
