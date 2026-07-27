# Lookup architecture — one pipeline, four input modes

**Status:** proposal.
**Date:** 2026-07-26
**Supersedes:** the branch-specific recommendations in
`PERF_LATENCY_PLAN_2026-07-26.md` §4.1, §4.2, §4.7. The measurement items
(§2) and the verdict-call work (§4.3, §4.5, §4.6) still stand.

---

## 1. The problem with the current shape

Four things a user can send:

1. A photo of the **front** of the package
2. A photo of the **back / ingredient panel**
3. A photo of the **barcode**
4. A **typed product name**

The current code handles these as nested special cases inside a decision tree
whose root is a string match on Claude's prose output:

```
call 1 → reply starts with "PRODUCT:" ? ─── yes ──→ branch B
              │                                       └── barcode handling (:353-379)
              │                                       └── OFF by UPC
              │                                       └── OFF by name
              │                                       └── Brave
              ├─ starts with "DISH:" ? ── yes ──→ branch C
              └─ else ─────────────────────────→ branch A (reply IS the verdict)

reply is conversational prose → regex salvage (:266)
                              → name_extract_retry (:274)
                              → FAIL: return (:287)
```

**Two structural consequences.**

*Capabilities are unreachable when an outer step fails.* The barcode logic sits
inside branch B. If name extraction fails, `:287` returns before branch B is
ever entered. Observed 2026-07-26: a user sent a clear back-of-pack photo with
a legible barcode; ingredient text was too small to read, name extraction
failed, and the bot replied "I can see the front of the package" — the message
at `:286`, hardcoded to assume front-of-pack — without ever looking at the
barcode that was sitting in the frame.

*The strongest identity signal is gated behind the weakest.* A barcode is exact.
A name read off prose is fuzzy. Today the exact signal is only reachable after
the fuzzy one succeeds.

*A dead-end is the failure mode.* `:287` and `:421` both `return` on partial
failure rather than continuing with what they have.

---

## 2. The shape it should be

Three independent stages. No nesting, no early returns.

```
                    ┌─────────────────────────────────────┐
   image ──────────▶│  STAGE 1 — EXTRACT                  │
   or text          │  everything visible, in one pass    │
                    └──────────────┬──────────────────────┘
                                   │  { ingredients?, name?, brand?,
                                   │    barcode?, kind, confidence }
                    ┌──────────────▼──────────────────────┐
                    │  STAGE 2 — RESOLVE INGREDIENTS      │
                    │  ranked sources, raced concurrently │
                    └──────────────┬──────────────────────┘
                                   │  { ingredients, source, confidence }
                    ┌──────────────▼──────────────────────┐
                    │  STAGE 3 — VERDICT + PROVENANCE     │
                    └─────────────────────────────────────┘
```

Every input mode enters the same pipeline. What differs is only *which fields
Stage 1 populates* and therefore *which sources Stage 2 can use*.

---

## 3. Stage 1 — Extract

**One vision call, structured output, no branch decision.**

Replace the compound "analyse this OR reply in this format" instruction
(`rebuild-food.js:234-238`) with a forced tool call returning:

```js
{
  kind: 'ingredient_panel' | 'product_front' | 'barcode' | 'prepared_food' | 'unclear',
  ingredients_text: string | null,   // only if actually legible
  ingredients_legible: boolean,
  product_name: string | null,
  brand: string | null,
  barcode_digits: string | null,
  notes: string | null               // e.g. "text too blurry to read"
}
```

Why this fixes the observed bug: the call returns **everything it can see**
rather than choosing a path. A back-label photo with unreadable ingredients but
a visible barcode populates `barcode_digits` and `ingredients_legible: false` —
both facts survive, and Stage 2 can act on the barcode. Today that information
is destroyed by the `startsWith('PRODUCT:')` test.

It also removes prose parsing entirely. `claude.js:62-67` currently sends no
`tools` parameter; branch selection is `startsWith` on model output, and the
regex salvage at `:266` plus the whole `name_extract_retry` call exist only to
patch that. A schema deletes both.

### 3.1 Local barcode decode, in parallel

Run a WASM barcode decoder (zxing) over the image bytes **concurrently with the
vision call**, not after it. ~200ms, no API cost, no added latency since it
overlaps.

This is not redundant with asking the vision model for digits — the two fail
differently, and that is the point. Barcodes are engineered for degraded
capture: high contrast, fixed geometry, check digit, redundancy. Small
ingredient text has none of that. A decoder routinely reads a barcode from a
photo where a vision model cannot read 6pt ingredient text three centimetres
away. Two independent shots at the strongest identity signal, for free.

Verify the WASM bundle against the Workers script size limit before committing.

**Corollary: do not downscale images** (`PERF_LATENCY_PLAN` §4.7 suggested it;
withdrawn). Both fine ingredient text and barcode decode depend on effective
resolution. The 2026-07-26 failure was a resolution failure.

### 3.2 Typed text skips Stage 1 entirely

No download, no vision call. `product_name` is populated directly and the
pipeline continues at Stage 2. This should be the **fastest** path in the
system — see §6.

---

## 4. Stage 2 — Resolve ingredients

Sources ranked by **accuracy**, not speed:

| Rank | Source | Identity | Latency | Available when |
|---|---|---|---|---|
| 1 | Ingredients read off the label | **exact — physical product in hand** | 0ms | `ingredients_legible` |
| 2 | OFF by barcode | exact | ~0.4s | `barcode_digits` (vision or decoder) |
| 3 | Local cache by normalised name | inherited | ~0.05s | `product_name` |
| 4 | OFF by name, strict gate | fuzzy | ~0.4s | `product_name` |
| 5 | Brave snippets | weak — marketing copy, not panels | ~0.8s | `product_name` |

### 4.1 Rank 1 always wins — this is an accuracy rule, not a performance one

If the user photographed a legible ingredient panel, that is the actual
formulation of the actual package in their hand. A database lookup may return a
different regional formulation, a different pack size, or a reformulated
recipe. The current code gets this right by accident (branch A short-circuits);
the new pipeline must state it explicitly and never override rank 1 with a
database result.

### 4.2 Race ranks 2-5 concurrently, resolve by rank

Today these run as a sequential fallback chain (`rebuild-food.js:381-416`):
each miss pays full latency before the next begins, and the parent doc's §5.0b
retries will make the OFF legs slower still. Three misses in series is ~1.6s of
pure waiting.

Instead: fire every source for which identity is available, concurrently, with
a shared deadline (~1.2s). At the deadline, take the **highest-ranked** result
that returned usable data — not the fastest. A rank-2 result that lands at
600ms beats a rank-5 result that landed at 300ms.

Cost of racing: a Brave call that is sometimes discarded. Brave is cheap; three
sequential round trips are not.

### 4.3 Cross-check when two signals are present

When both a barcode and a name exist, verify OFF's returned product name
against the name vision read — `productNamesRoughlyMatch` already does this and
should be kept. It catches a misread or mis-decoded barcode before it produces
a confident verdict on the wrong product.

When ingredients come from *both* the label (rank 1) and a database (rank 2),
compare them. Disagreement means either a reformulation or a wrong match. Log
it; consider degrading the verdict to uncertain. This is free accuracy — the
data is already in hand.

### 4.4 Never dead-end; degrade and ask for what is actually missing

Replace the `return` at `:287` and `:421`. If Stage 2 exhausts every source,
the ask must be specific to what was actually established:

| State | Response |
|---|---|
| Name known, no ingredients anywhere | "I found **Parle-G Gold** but couldn't get its ingredient list. Send a photo of the back label?" |
| Barcode present but undecodable, nothing else | "I can see a barcode but can't read it — try holding a bit steadier or moving closer." |
| Ingredient panel detected but illegible | "That's the ingredient panel but it's too blurry to read. A closer shot of just the panel should do it." |
| Nothing established | "I couldn't make out the product. Try a closer photo, or just type the name." |

The current message — "I can see the front of the package but not the
ingredient list" — was sent for a photo of the **back**. Any user-facing
statement about what the image shows must come from `kind`, never a hardcoded
assumption.

---

## 5. Stage 3 — Verdict with provenance

Two changes.

**Deterministic first.** When ingredients arrive structured (rank 1 or 2), run
`ingredient-tagging.js` and the existing known-ingredient fast path before
invoking Claude at all. Call Claude only for ingredients the dictionary cannot
resolve. On a fully-known ingredient list this removes the verdict call
entirely.

**Carry the source into the answer.** Verdict confidence is a function of
source rank, and the user should see it:

| Source | Framing |
|---|---|
| Rank 1 — label photo | "From the label you sent" — highest confidence |
| Rank 2 — barcode | "From the product database (barcode match)" |
| Rank 4 — name match | "Matched to *<OFF name>* in the product database — check the label if this isn't it" |
| Rank 5 — web snippets | "Based on web results, not an ingredient panel — please verify" |

Today the provenance difference exists only inside the prompt preamble
(`:423-431`) and never reaches the user. For a product where a wrong ruling is
the top reputational risk, the user should know whether the bot read their
label or guessed from a search result.

### 5.1 Cache write policy follows source rank

A bad rank-4 match cached for 7 days keeps being wrong. Cache aggressively for
ranks 1-2 (exact identity, 30 days) and briefly for rank 4 (fuzzy, ~1 day);
never cache rank 5. Store the source alongside the entry so a later exact
result can overwrite a fuzzy one.

Cache **ingredients keyed to product**, not verdicts — verdicts depend on the
user's community and strictness. Re-render the verdict per user from cached
ingredients. Serving one user's verdict to another is a correctness bug waiting
to happen.

---

## 6. Expected behaviour per input mode

| Input | Stage 1 populates | Stage 2 source | Claude calls | Est. latency |
|---|---|---|---|---|
| **Typed name** (cached) | name | rank 3 | 0 | **~1s** |
| **Typed name** (cold) | name | rank 4/5 | 0-1 | **~2.5s** |
| **Barcode photo** | barcode (+ maybe name) | rank 2 | 1 vision, 0-1 verdict | **~3s** |
| **Back label** | ingredients | rank 1 | 1 vision, 0-1 verdict | **~4s** |
| **Front** (cached) | name, brand | rank 3 | 1 vision | **~3.5s** |
| **Front** (cold) | name, brand | rank 2/4/5 | 1 vision + 1 verdict | **~5.5s** |

Against today: front-of-pack 11.5s, barcode photo **dead-ends**, typed name
goes through a generic text path with no structured lookup.

The floor across all modes is the WhatsApp image download (~1.5s, two Meta
round trips, irreducible). Typed name has no download, which is why it is the
fastest path and worth treating as a first-class input rather than a fallback
suggestion.

---

## 7. Code changes

| Change | Where | Note |
|---|---|---|
| Add `tools` / structured output support | `claude.js` | Prerequisite for everything |
| New `identify.js` — Stage 1 | new | Vision call + parallel WASM decode |
| New `resolve-ingredients.js` — Stage 2 | new | Ranked concurrent race, returns `{ingredients, source, confidence, productName}` |
| Collapse branches A/B/C | `rebuild-food.js` | Becomes extract → resolve → verdict. Prepared food becomes `kind: 'prepared_food'`, not a branch |
| Delete `name_extract_retry` | `:274-288` | Schema makes it unnecessary |
| Delete the dedicated barcode Claude call | `:364-379` | Replaced by Stage 1 field + local decoder |
| Remove early returns | `:287`, `:421` | Replaced by §4.4 degradation |
| Source-aware cache TTLs | `off-lookup.js` | §5.1 |
| Provenance in rendered verdict | `verdict.js` | §5 |

Roughly two calls' worth of latency and two failure modes removed, and the four
input modes become one path with different inputs rather than four nested
cases.

---

## 8. Risks

1. **Racing can pick a worse source if a better one is slow.** Mitigated by
   resolving on rank at the deadline rather than on arrival order. Requires the
   deadline to be generous enough that rank 2 usually lands — measure it.
2. **Local decode misreads.** `validateUpcChecksum` already catches most, and
   §4.3's name cross-check catches the rest. Fail closed to the next rank.
3. **OFF coverage on Indian brands is still unmeasured** and still gates how
   much ranks 2-4 are worth. Unchanged from `PERF_LATENCY_PLAN` §2.3 — 30
   barcodes from an Indian grocery answers it.
4. **WASM bundle size** against the Workers limit. Verify before building.
5. **Structured output changes model behaviour on branch A.** Today the model
   writes the verdict prose directly in call 1; under the schema it returns
   ingredients and the verdict is rendered downstream. That is better for
   consistency and provenance, but it is a real behavioural change and needs
   testing against the `Samta Agent - Use Cast Testing` sheet before shipping.
