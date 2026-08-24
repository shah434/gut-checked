# Photo-Combine Identity Check — Specification

**Status:** Draft, nothing built.

**Date:** 2026-08-24 (rewritten same day — see §9 for what changed and why)

**Covers:** the two-photo combine (`pending-photo.js` +
`rebuild-food.js`'s `readPendingPhoto`/`identifyImage` wiring) merging photos
of two **different, unrelated products** as if they were the front and back of
one package.

**Companion to:** `docs/SPEC_WEAK_SOURCE_2026-08-23.md`, whose §5 documents
this exact failure and explicitly accepted it as a known risk. Where the two
disagree, this spec is the newer decision. Nothing here revisits that spec's
copy, retry-count or panel-suppression choices.

---

## 0. The problem

### 0.1 The live report

A WhatsApp thread, 2026-08-24. A photo with a perfectly legible panel —
"Ingredientes reales: Harina de Kamut, harina de arroz, chips de algarrobo
(12%), aceite de oliva, jengibre en polvo. Contiene gluten." — came back as:

> **Jules Destrooper Galletas de arroz crujiente recubierto de chocolate**
>
> I found the product online but no label with the ingredient list for me to
> read. Send a photo of the ingredients list or barcode and I'll confirm.

"Jules Destrooper" is a real, unrelated snack brand. It appears nowhere in the
photo the user sent. The scan exited through
`evald.mode === 'weak_source_unresolved'`
([`verdict-eval.js:297`](../src/verdict-eval.js#L297)) — meaning the pictured
label was never read as a label at all.

### 0.2 Root cause

[`rebuild-food.js:744-751`](../src/rebuild-food.js#L744):

```js
const first = await readPendingPhoto(env, phone);
if (first?.base64 && first?.mimeType) {
  identifyBase64 = first.base64;
  identifyMimeType = first.mimeType;
  secondImage = { base64, mimeType }; // this NEW photo is the follow-up
  combinedWithPending = true;
}
```

`readPendingPhoto` returns "the most recent incomplete photo **from this
phone**" — phone-keyed, not product-keyed, 10-minute TTL
([`pending-photo.js:23`](../src/pending-photo.js#L23)). Nothing checks that
the two photos are the same product.

The vision call then does not *ask* — it **asserts**
([`identify.js:630`](../src/identify.js#L630)):

> "These are TWO photos of the SAME product's ingredient label — the first
> photo did not capture the whole panel, so read both together as ONE
> continuous list, in the order given."

So an earlier, unrelated "Jules Destrooper" scan armed the slot; this Kamut
product was photographed inside the 10-minute window; the two were merged and
declared identical to the model. It read the identity off the stale photo and
could not reconcile an unrelated ingredient panel against it.

**Second, compounding fault:** the pixel barcode decoders
(`decodeBarcodeFromImage`, `decodeBarcodeCropped`,
[`identify.js:648`](../src/identify.js#L648)) run on the **first** photo's
bytes only, never `secondImage`'s. A stale held photo can therefore also send
the *wrong product's UPC* into the lookup chain, not merely misname the result.

### 0.3 Known risk, widened today

`SPEC_WEAK_SOURCE_2026-08-23.md` §5 names this outright:

> "**Known, accepted risk (pre-existing):** an unrelated photo sent within 10
> minutes will be combined instead."

That call was made for the narrow `coverageInsufficient` case (a genuinely
cut-off panel). The same spec then widened arming to fire on **every**
weak-source exit — including scans where no label was read at all. Merged to
main today (`b85b5b1`, `19f7d4e`, `f9e3432`). The window got wider hours
before this report arrived.

---

## 1. Decision, and the order of work

Three phases, **strictly in this order**, each shippable and measurable on its
own:

| Phase | Change | Model risk | Unit-testable |
|---|---|---|---|
| 1 | TTL 10 min → **2 min** | none | yes |
| 2 | Store + compare product identity | none | yes |
| 3 | Ask the model to confirm | yes | no |

**Phases 1 and 2 may be enough. Phase 3 does not begin until they have shipped
and been measured.** The ordering is the point, not a formality: phase 3 is
the only part whose correctness cannot be proven by a test, so it is the last
thing tried, not the first.

The safety default across all three phases is identical:

> **When we cannot confirm the two photos are the same product, do not
> combine. Read the new photo on its own.**

Direction of failure, argued once and inherited by every phase below:

- Different products, correctly separated → the entire point.
- Same product, new photo complete on its own (the common case — that is what
  "send a clearer picture" asks for) → no loss.
- Same product, panel genuinely split across both photos → the one real cost.
  The new photo alone comes back incomplete and the existing re-ask fires,
  exactly as it does for any first incomplete photo.

Asking once more is cheap and honest. A confident answer about the wrong
product is neither.

---

## 2. Phase 1 — TTL 10 minutes → 2 minutes

[`pending-photo.js:23`](../src/pending-photo.js#L23):

```js
const PENDING_PHOTO_TTL_MS = 2 * 60 * 1000; // was 10 * 60 * 1000
```

Pure code change. `expires_at` is computed in JS and written per-row, so **no
migration is required** and existing rows age out on their own old value.

**Why 2 minutes.** The window's only job is to span the gap between "send a
clearer picture" and the user taking that picture — someone standing in an
aisle with the packet already in hand. Two minutes covers that comfortably.
Ten minutes covers a shopping trip, which is how an unrelated product ends up
in the slot.

This does not fix the bug. It shrinks the aperture, deterministically, at zero
risk — and it is the single highest value-per-risk change in this document.

---

## 3. Phase 2 — store the identity, compare it in code

### 3.1 What we already know and throw away

The scan that arms the slot has **already computed a product name** — that is
precisely how "Jules Destrooper" reached the user in §0.1. It is discarded.
`pending_photos` stores only bytes.

The codebase also already owns the comparison tools:

- [`productNamesRoughlyMatch`](../src/off-lookup.js#L62) — already imported
  into `rebuild-food.js`.
- [`productIdentity(name, upc)`](../src/verdict-cache.js#L60) — the normalizer
  hardened against real OCR noise ("Glucoe" / "Glucose cook", MEMORY.md §7).

### 3.2 Migration 030

```sql
-- 030_pending_photo_identity.sql
-- Run in BOTH staging and prod Supabase SQL editors, BEFORE the code ships.
alter table pending_photos add column if not exists product_name text;
alter table pending_photos add column if not exists barcode      text;
```

Both nullable: a row written before this migration, or by a scan that resolved
no name, simply carries `null` and is treated as "no identity to compare"
(§3.4).

`writePendingPhoto` gains `{ productName, barcode }`; `readPendingPhoto`
returns them. Both arming sites already have the values in scope —
[`:858`](../src/rebuild-food.js#L858) (`scan.productName`, `scannedUpc`) and
[`:1823`](../src/rebuild-food.js#L1823) (`productName`, `upcUsed`).

### 3.3 Decode the new photo's barcode before deciding

Today the decoders only ever see the first photo. This phase decodes **both**
— a local operation, already run concurrently with the vision call, ~200ms,
no model involvement.

That single change does two jobs:

1. Supplies the free deterministic gate in §3.4.
2. Fixes §0.2's second fault outright — on any path where the held photo is
   disqualified, the barcode in play is the **new** photo's.

### 3.4 The gate

Evaluated before the vision call, on `readPendingPhoto`'s result:

| Held row | New photo | Decision |
|---|---|---|
| barcode present | barcode present, **differs** | **Do not combine.** Proof of mismatch. |
| barcode present | barcode present, matches | Combine. Proof of match. |
| name present | name not yet known | Inconclusive → §3.5 |
| no identity stored | — | Inconclusive → §3.5 |

A product name for the *new* photo cannot be known before the vision call
without spending a second one, so the name comparison is not usable as a
pre-gate. It is used in phase 3 instead, where it is genuinely cheap (§4.2).
`productNamesRoughlyMatch` is deliberately **not** called here; it exists in
this spec only as the phase-3 fallback comparator.

### 3.5 What "inconclusive" does in phase 2

**Combine, as today.** Phase 2 alone only ever *removes* wrong merges that a
barcode can prove wrong; it never adds new refusals. That keeps phase 2 a pure
subtraction from the bug — nothing that works today can regress — and leaves
the "cannot confirm" case for phase 3, which is the only phase equipped to
judge it.

### 3.6 Stale rows are dropped, not kept

On a proven mismatch, the held row is **deleted** before the new photo is
scanned fresh. It is stale by definition — the user has moved to a different
product.

This is also what bounds §5.3's loop: a mismatch cannot be re-litigated
against the same stale row on the next photo.

---

## 4. Phase 3 — ask the model, only if 1 and 2 prove insufficient

**Gated on evidence.** Phase 3 is written here so the shape is agreed, but
does not get built until §6's telemetry shows mismatches still reaching users
after phases 1 and 2. If it does get built, it needs live testing with a
deliberately mismatched pair before prod — no test can prove it.

### 4.1 New `SCAN_TOOL` field

```js
same_product_as_first_photo: {
  type: 'boolean',
  description:
    'ONLY when two photos were provided AND the first photo\'s product was ' +
    'named in the instruction. True if the second photo shows that same ' +
    'product. False if it shows a different product, OR if you cannot tell. ' +
    'This field is REQUIRED whenever two photos are provided — do not omit ' +
    'it. Omitting or guessing true merges two different products into one ' +
    'answer about food someone is about to eat.',
}
```

The explicit "REQUIRED... do not omit" is load-bearing and deliberately
overrides `EXTRACTION_SYSTEM`'s global "omit any field you are unsure of"
([`identify.js:60`](../src/identify.js#L60)) **for this field only**. That
global rule is right everywhere else in the tool: an omitted ingredient is
handled gracefully. An omitted verdict here is not — see §4.3.

### 4.2 The instruction names the known product

```js
const baseInstruction = secondImage
  ? `The FIRST photo was identified as: "${heldProductName}". The SECOND photo `
    + 'may show that same product, or may be a different product photographed '
    + 'shortly afterwards. Decide which, and report it in '
    + 'same_product_as_first_photo. If it IS the same product, read both photos '
    + 'together as ONE continuous ingredient list, in the order given. If it is '
    + 'a different product, or you cannot tell, report ONLY what the SECOND '
    + 'photo shows and ignore the first entirely.'
  : 'Report everything visible in this photo using the report_scan tool.';
```

Checking a candidate against a **named** product is a far easier question than
open-ended visual similarity, and it is the question the front/back pairing
can actually answer: a back panel carries the brand, and an ingredient list
either is or is not plausible for a named product. "Do these two photos look
alike?" is not answerable for a colourful branded front versus a plain white
panel — see §9.2.

When the held row carries no `product_name` (a pre-migration row, or a scan
that resolved no name), phase 3 **does not run** and the behaviour is phase
2's. There is nothing to compare against, and asking for a visual-similarity
judgment instead is the version this spec rejected.

### 4.3 Reading the answer

```js
// null (field omitted) is treated exactly as false. The dangerous direction
// is merging when unsure, so only an explicit `true` may merge.
const sameProduct = scan.sameProductAsFirst === true;
```

**No re-run of `identifyImage`.** §4.2 already instructs the model to report
only the second photo on a mismatch, so its output is usable as-is, and §3.3
already put the correct barcode in hand. A second vision call would cost ~3s
to re-derive data we already have.

---

## 5. What this breaks

Stated plainly, matching `SPEC_WEAK_SOURCE_2026-08-23.md` §7's house style, so
none of it is rediscovered later as a bug.

**5.1 — A legitimate follow-up more than 2 minutes late is no longer
combined.** Phase 1, by construction. That user gets an ordinary fresh scan of
their second photo. If it is complete, they get a real answer and lose
nothing; if it is incomplete, they are asked again. Watch §6's
`combine_ttl_expired` count — if it is high, 2 minutes is too tight and this
is the number to move, not the design.

**5.2 — Some multi-photo scans that used to succeed silently will now ask once
more.** Phase 3 only. This is §1's accepted cost. Net user-facing change: some
scans that succeeded (sometimes on the *wrong* product) now ask again before
succeeding on the right one.

**5.3 — The retry counter's meaning changes, and it is not a no-op.**
`SPEC_WEAK_SOURCE_2026-08-23.md` §6 counts rounds structurally:
`combinedWithPending === true` **is** the second failure, and is what fires
the terminal "type out the ingredients" message.

A disqualified photo sets `combinedWithPending = false`, so that scan is round
1 for the new product — correct, but it means the terminal message does not
fire on that turn. **Left unbounded, that is a nag loop with no exit**, not a
"free extra round." §3.6's delete-on-mismatch is what bounds it: a stale row
is dropped rather than re-matched against every subsequent photo, so each
product gets its own clean two rounds. This interaction must be re-checked if
§3.6 is ever changed.

**5.4 — A false merge is silent, so telemetry can only ever measure the
conservative direction.** We can count refusals. We cannot count the wrong
merges that still get through, because they produce a confident, plausible
answer with no error anywhere. Any read of §6's numbers must carry this
asymmetry — a low refusal rate is not evidence the bug is gone.

**5.5 — Phase 3 narrows the window; it does not close it.** Two visually
near-identical packages (different flavours of one line) can still be judged a
match. No prompt-based check eliminates this. It moves the failure rate from
"always merges, unconditionally" to "merges only on real evidence."

**5.6 — Migration 030 must run in both Supabase projects before phase 2
ships.** Staging and prod are separate projects (CLAUDE.md). Code that writes
`product_name` against a table without the column fails the write —
`writePendingPhoto` already returns `false` on any failure and degrades to "no
combine next time," so the failure mode is safe, but the combine silently
stops working until the migration lands.

---

## 6. Telemetry

Read alongside §5.4 — every number below measures over-refusal only.

- `[coverage] combine_barcode_mismatch` — phase 2's deterministic refusal.
  Expected to be the smaller number; a barcode is not always readable.
- `[coverage] combine_ttl_expired` — a pending row found already expired.
  Direct feedback on whether 2 minutes is right (§5.1).
- `[coverage] combine_model_rejected` — phase 3 only.
- Existing `[coverage] combining_with_pending_photo` stays as the denominator.

**The number that decides whether phase 3 is built at all:** mismatch reports
still arriving after phases 1 and 2 are live. If they stop, phase 3 is not
built.

---

## 7. Tests

Phases 1 and 2 are fully testable and every item below is a real unit test, not
a live check:

- `PENDING_PHOTO_TTL_MS` is 2 minutes; a row written now expires inside that
  window and not before it.
- `writePendingPhoto`/`readPendingPhoto` round-trip `productName` and
  `barcode`, including the `null` cases (pre-migration row, no name resolved).
- The §3.4 gate: differing barcodes → no combine; matching → combine; either
  missing → combine (phase 2's inconclusive default, §3.5).
- §3.6: a proven mismatch deletes the held row.
- §3.3: the new photo's barcode is the one used once the held photo is
  disqualified.

Phase 3 is **not** unit-testable — same limit this repo already accepts for
vision behaviour (CLAUDE.md: "Network-dependent code is tested live"). What
*is* testable there, with `identifyImage` mocked: `sameProductAsFirst === null`
must behave identically to `false` (§4.3). That is the single most important
assertion in phase 3 and it is a pure-logic one.

---

## 8. Out of scope

- Any change to `SPEC_WEAK_SOURCE_2026-08-23.md`'s copy, two-round retry
  policy, or panel-facts suppression.
- Asking the user to confirm the two photos match. Closes the gap more
  completely, at the cost of a turn on every genuinely-split-panel case — the
  common good path this spec is trying not to harm.
- Fuzzy product-name matching beyond `productNamesRoughlyMatch`.
  `verdict-cache.js`'s own comment already documents why that is a rabbit hole
  with its own false merges.

---

## 9. What changed from the first draft, and why

The first version of this spec proposed phase 3 **only**, as a single change.
Design review found three blocking faults in it. Recorded here so they are not
reintroduced:

**9.1 — The uncertain case merged.** The draft argued at length for "when
unsure, do not combine," then wired omitted-field → `null` → merge. Worse,
`EXTRACTION_SYSTEM` globally instructs the model to *omit any field it is
unsure of*, so "unsure" would have been the common output, not a rare one. The
draft defeated its own thesis in the wiring. Fixed by §4.1's explicit override
and §4.3's `=== true`.

**9.2 — It would have broken the pairing it was meant to protect.** The draft
asked the model to match on "colours, printed style, packaging material" and
"ingredient text that continues from one photo into the other." But per
`SPEC_WEAK_SOURCE` §5 the pair is **front + back of one package**: the front
carries no ingredient list at all, so the text criterion is impossible, and a
branded front versus a plain panel is the least visually similar pair one
package can produce. Combined with the correct conservative default, the draft
would have systematically disabled the pairing that spec calls "a good one."
Fixed by §4.2 — check against a *named* product instead of by appearance.

**9.3 — It reached for model judgment while ignoring signals already in the
codebase.** The arming scan's product name was already computed and thrown
away; `productNamesRoughlyMatch`, `productIdentity` and a free local barcode
decode all already existed. None were mentioned. Fixed by making them phases 1
and 2, and by making phase 3 conditional on their measured insufficiency.

Also corrected: the draft spent a second ~3s vision call to re-read the new
photo, whose only real justification was recovering the barcode — a ~200ms
local decode (§3.3).
