# Weak-Source Verdicts — Specification

**Status:** Draft, nothing built.

**Date:** 2026-08-23

**Covers:** what Samta says when the ingredient text came from a Brave web
search rather than a label or a structured database — `lookupSource === 'brave'`,
today's `opts.weakSource`.

**Companion to:** `docs/INGREDIENT_ENGINE_SPEC.md`, whose §0 rules govern this
document too. Where the two disagree, the ingredient spec wins.

**Decisions taken in review, 2026-08-23** — all reflected below:

1. A weak-sourced verdict is issued **only** when something the user actually
   set is hit. Nothing set, nothing hit → no verdict at all (§2, §3).
2. The source disclosure moves **inside the verdict body**. It is no longer a
   hint that can be dropped (§4.1).
3. On any weak-sourced message, **nothing else prints** — no `*Worth knowing*`,
   no `🧾 Also in here`, no `🚩 Allergy` offer (§2.4).
4. The "no verdict" message deliberately understates what we found. This is
   protective, not an accident (§2.3).
5. The two-photo combine is armed on every weak-source exit (§5).
6. Two rounds of asking, then stop (§6).

---

## 0. The problem

### 0.1 How a scan gets here

`lookupSource = 'brave'` is set in exactly one place —
[`rebuild-food.js:1189`](../src/rebuild-food.js#L1189) — and only inside the
**image** branch. It is reached when:

1. The user sent a photo, and
2. the ingredient list was **not** legible in it (so not branch A), and
3. every structured lookup failed — barcode → OpenFoodFacts, barcode → USDA,
   name → OFF, name → USDA, and
4. a Brave web search for the product name returned *something*.

**This never happens from typed text.** The typed path only ever reaches
`off_name` / `usda_name` (`applyProductLookupHit`,
[`rebuild-food.js:577`](../src/rebuild-food.js#L577)).

The consequence that matters for §5: **there is always a photo already in
hand** when we get here. It is usually the front of the pack — enough to read a
product name off, not enough to read a panel.

### 0.2 What's wrong with today's behaviour

Today [`verdict-eval.js:498`](../src/verdict-eval.js#L498) applies one rule:
web copy can prove **presence** but never **absence**, so a would-be ✅
degrades to ❓ while a ❌ passes through untouched.

The asymmetry is right and this spec keeps it. Two things around it are wrong:

**(a) The disclosure does not reliably appear.** The hard-violation and
uncertain-hit branches ([`verdict-eval.js:419`](../src/verdict-eval.js#L419),
[`:448`](../src/verdict-eval.js#L448)) `return` *before* execution ever
reaches the `weakSource` check on line 498. So a weak-sourced ❌ carries no
source caveat in the verdict at all. The only mention is `braveHint`
([`rebuild-food.js:1937`](../src/rebuild-food.js#L1937)) — which is dropped
whenever an ask rides the message and loses to `allergyHint` when one doesn't:

```js
hint: ask ? null : (allergyHint || braveHint),   // rebuild-food.js:2250
```

This violates the engine spec's own rule, which says the non-label source
"must stay visible to the user, not just present in the JSON"
([`INGREDIENT_ENGINE_SPEC.md:39`](INGREDIENT_ENGINE_SPEC.md)).

Observed live, 2026-08-22 — a Wally & Whiz scan rendered `⚠️ Your call` with a
`🚩 Allergy` question attached, and the "I read this from the web" line was
suppressed by the `ask ? null` gate above.

**(b) "⚠️ Your call" asks for a decision the user cannot make.** When the
downgrade fires, the user knows exactly what we know: nothing bad was found in
web copy. Handing that back as *their* call relabels our uncertainty as their
problem without giving them a way to resolve it.

---

## 1. The rule

> **A weak source may raise a concern. It may never clear one, and it may never
> carry anything other than the concern it raised.**

Three consequences, in order of how often they fire:

| Web text says | Rule the user set | Result |
|---|---|---|
| Names a violator | Hit | ❌ + disclosure (§2.1) |
| Names an ambiguous ingredient | Hit | ⚠️ + disclosure (§2.2) |
| Nothing that hits | — | **No verdict.** Ask for the label (§2.3) |

The third row is the change. Everything that used to render as
"⚠️ Your call — I read this from the web" now renders as §2.3 instead.

---

## 2. The four shapes

Copy below is final and verbatim. The disclosure block is one string, reused
identically in §2.1, §2.2 and §2.4:

```
📷 _Heads up_: I read this off the web, not the label. They don't always match.
Send a photo of the *ingredients list* or *barcode* and I'll confirm.
```

### 2.1 Hard violation from web text

```
*Haribo Goldbears*
*❌ Better skip this*

▶︎ _Why_: Has gelatin — made from animal bones and skin.

📷 _Heads up_: I read this off the web, not the label. They don't always match.
Send a photo of the *ingredients list* or *barcode* and I'll confirm.
```

Lines 1–4 are unchanged from what
[`verdict.js:1255`](../src/verdict.js#L1255) renders today. The `📷` block is
new and sits in the verdict body, after the `▶︎ _Why_` row.

### 2.2 Ambiguous ingredient against a set rule

```
*Some Brand Cookies*
*⚠️ Your call*

▶︎ _Why_: Mono- and diglycerides — source isn't specified for Vegetarian.

📷 _Heads up_: I read this off the web, not the label. They don't always match.
Send a photo of the *ingredients list* or *barcode* and I'll confirm.
```

This is the **only** surviving `⚠️ Your call` on a weak source, and it is
honest: the doubt names a specific ingredient the reader can act on, rather
than being doubt about the source itself.

### 2.3 Nothing hit — no verdict

```
*Wally and Whiz Pink Grapefruit with Apricot*

I found the product online but no label with the ingredient list for me to read. Send a photo of the *ingredients list* or *barcode* and I'll confirm.
```

No headline, no verdict symbol, no `▶︎ _Why_` row.

**On the wording.** We *did* find ingredient text, tag it, and find nothing
that breaks a rule. "No label with the ingredient list for me to read" reads as
*found nothing*, which understates it. This is deliberate: saying "I found a
list online and it looked clean" invites exactly the trust this whole
mechanism exists to withhold. The sentence is true as written — there is no
label — and it is the one framing that does not leak a clean-looking result we
are refusing to stand behind.

### 2.4 No profile set (disclosure mode)

Violator found in web text:

```
*Haribo Goldbears*

Not vegetarian. Has gelatin — made from animal bones and skin.

📷 _Heads up_: I read this off the web, not the label. They don't always match.
Send a photo of the *ingredients list* or *barcode* and I'll confirm.
```

Nothing found → §2.3, unchanged.

Disclosure mode's one question is "is this vegetarian?", so a "rule the user
set" means the implicit vegetarian check.

### 2.5 What never prints

On **every** shape above:

- no `*Worth knowing*` header
- no `💡 _Wellness_` row
- no `🧾 _Also in here_` row
- no `🚩 _Allergy_` row and no flag offer
- no footnote tier (Red 40, palm oil, …)
- no `Btw,` fact

A weak source carries the concern it raised and nothing else. Panel facts
describe a product we have not actually read.

---

## 3. Code changes

### 3.1 `src/verdict-eval.js`

**Delete** the `opts.weakSource` branch at
[`:498`](../src/verdict-eval.js#L498). A weak source no longer produces a
verdict object of its own.

**Add** a `weakSource: true` marker to the two branches that already return
before it, so the renderer can attach the disclosure:

- `hardHits.length` return, [`:435`](../src/verdict-eval.js#L435)
- `uncertainHit` return, [`:449`](../src/verdict-eval.js#L449)

Carried as a top-level flag on the returned object, not inside `uncertain` —
the ❌ branch has no `uncertain` key to hang it on, and one field read the same
way in both shapes is what keeps the renderer from growing two code paths.

**Return a sentinel for the "nothing hit" case** so the caller knows to ask
rather than render. Proposed shape:

```js
{ mode: 'weak_source_unresolved' }
```

Placed where line 498's branch is today — i.e. **after** `hardHits` and
`uncertainHit`, **before** `coverageInsufficient`. Order matters: a real hit
still outranks the source problem.

**Disclosure mode**, [`:263`](../src/verdict-eval.js#L263): the
`else if (opts.weakSource)` arm that sets
`vegCall = { verdict: 'uncertain', deciding: null, weakSource: true }` is
deleted for the same reason. `vegViolator` / `vegUncertain` above it gain the
same top-level marker; a clean read returns the same sentinel.

**`coverageInsufficient` is untouched.** It stays exactly as it is
([`:518`](../src/verdict-eval.js#L518)) — a partial read of a *real* label is a
different situation with different copy, and the two were deliberately never
merged. `weakSource` is still checked first when both are somehow true.

### 3.2 `src/verdict.js`

- Attach the §2 disclosure block after the `▶︎ _Why_` row whenever
  `evald.weakSource` is set, in both verdict mode and disclosure mode.
- Suppress the whole `*Worth knowing*` section on `weakSource`
  ([`:1203`](../src/verdict.js#L1203), [`:1441`](../src/verdict.js#L1441)).
- **Delete** the disclosure-mode `weakSource` render at
  [`:1141`](../src/verdict.js#L1141) ("📷 I couldn't read the label. / I found
  this online…") — that state no longer exists; a clean weak read never reaches
  the renderer at all.
- `whySection`'s `if (evald.vegCall?.weakSource) return null`
  ([`:1586`](../src/verdict.js#L1586)) — re-check against the new marker
  placement; it must not swallow a real violation's Why row.
- `renderExplainMorePanel`'s disclosure-mode `weakSource` arm
  ([`:1977`](../src/verdict.js#L1977)) — same.

### 3.3 `src/rebuild-food.js`

- **Delete `braveHint`** ([`:1937`](../src/rebuild-food.js#L1937)) and its use
  in the hint slot ([`:2250`](../src/rebuild-food.js#L2250)). Its job now lives
  inside the verdict body, where it cannot be dropped.
- **New exit** at the `evaluateVerdict` call site
  ([`:1692`](../src/rebuild-food.js#L1692)): when the result is the §3.1
  sentinel, arm the pending photo (§5), send §2.3, log
  `verdict: 'unresolved'`, `return true`. Do not render, do not write history
  as a verdict, do not run the next-ask machinery.

  This is a **second, later exit** than the existing unresolved ask at
  [`:1199`](../src/rebuild-food.js#L1199) — we cannot know the read came back
  clean until tagging and evaluation have run, ~500 lines further down. The two
  are not merged; they answer different questions and print different copy.

- **Arm the combine on weak-source verdicts too** (§2.1 / §2.2), not only on
  the §2.3 exit — the disclosure asks for a label photo, so the follow-up must
  combine.
- Caching is unchanged: `if (!weakSource && !coverageInsufficient)` at
  [`:1768`](../src/rebuild-food.js#L1768) already refuses to cache these, and
  a cache **hit** from a strong source still wins on a Brave scan.

### 3.4 `src/commands.js`

`weakSource` is re-supplied from the stored snapshot at three independent call
sites that each re-run `evaluateVerdict` on saved data:

- `safetyAxis()` / quantity handler, [`:920`](../src/commands.js#L920)
- compare handler, [`:992`](../src/commands.js#L992) (reads `safetyAxis` too)
- "why" / "details" handler, [`:1103`](../src/commands.js#L1103) — spreads the
  result directly: `{ ...evaluateVerdict(...), claims, btw }`

**This is not a future edge case — it fires on day one.** Under today's code,
`opts.weakSource` is only ever reached *after* `hardHits`/`uncertainHit` have
already returned early ([verdict-eval.js:419](../src/verdict-eval.js#L419),
[:448](../src/verdict-eval.js#L448)). So every why_snapshot
row saved before this ships has `weakSource: true` **only** on what was, by
construction, a "nothing hit" scan — the §2.1/§2.2 shape (weak source + a real
hit) does not exist in stored data yet. The instant this ships, any user who
scanned a clean-looking weak-sourced product and later types "why" or "how
much is okay?" against that still-live snapshot (24h TTL) will hit the new
sentinel in code that has never seen one.

**Fix, at all three call sites:** check for the §3.1 sentinel *before* reading
`.mode` / `.verdict` / `.vegCall`, and short-circuit with an honest message,
e.g.:

```
That one couldn't be confirmed off the label — scan it again and I'll check it properly 🙏🏾
```

`safetyAxis()` itself is the cleanest place to centralize this, since both the
quantity and compare handlers call it — have it detect the sentinel and return
a distinct shape (e.g. `{ verdict: 'unconfirmed' }`) that both callers branch
on the same way, rather than duplicating the sentinel check three times.

A §2.3 scan going forward writes **no** snapshot at all, so `readLatestWhySnapshot`
simply won't find one for a *new* scan of this shape — no sentinel reaches
these handlers from a fresh scan. The exposure above is specifically old rows,
live until their 24h TTL expires, plus the resolvedSafe interaction in §9 test
6, which is not time-limited.

---

## 4. Why the disclosure moves into the body

The hint slot is a single-occupancy channel that other things win. Both
`allergyHint` and any riding `ask` displace it, and an `ask` is *common* on
exactly the scans where the source caveat matters most.

Putting it in the verdict body means it is emitted by the same code that
emitted the `▶︎ _Why_` row it qualifies, so there is no arrangement of asks,
buttons or hints that can separate a weak-sourced claim from the sentence
saying where it came from.

---

## 5. The two-photo combine

The mechanism already exists and needs no new plumbing:

- [`pending-photo.js`](../src/pending-photo.js) — one Supabase row per phone,
  10-minute TTL, upsert-on-rearm (migration 027).
- Every incoming photo already calls `readPendingPhoto` and, on a live row,
  passes **both images to one vision call**
  ([`rebuild-food.js:715`](../src/rebuild-food.js#L715)).
- Branch A consumes the row on use ([`:821`](../src/rebuild-food.js#L821)) and
  re-arms only on `panelIncomplete` ([`:829`](../src/rebuild-food.js#L829)).

**This spec adds one more arming site:** every weak-source exit — §2.1, §2.2
and §2.3 alike — writes the photo just received into the slot.

The pairing is a good one. The held photo is the **front** (product name
legible, panel not); the photo we are asking for is the **back**. Read
together, one vision call gets both the identity and the ingredients, and
lands on branch A — `lookupSource = 'label'`, the strongest source there is.

The upsert bounds this to two photos: a third replaces rather than accumulates.

**Known, accepted risk (pre-existing):** an unrelated photo sent within 10
minutes will be combined instead. This is already true of the
`coverageInsufficient` arming and is not made worse here.

---

## 6. Retry policy

Two rounds, then stop.

- **Round 1** — weak source. Arm the slot, send §2.1 / §2.2 / §2.3.
- **Round 2** — the follow-up photo arrives, combines with the held one, and
  the combined read *still* fails to produce a legible panel. Do **not** re-arm
  and do **not** ask a third time. Send:

```
I still can't read the label 🙏🏾

Type out the ingredients and I'll check them.
```

**No schema change needed to count rounds.** `combinedWithPending`
([`:712`](../src/rebuild-food.js#L712)) is already true exactly when the
current scan consumed a held photo. A weak-source or unresolved outcome
*while* `combinedWithPending` is true **is** the second failure, by
construction.

Three asks to someone standing in a shop holding a packet is nagging. Two is
persistent.

---

## 7. What this gives up

Stated plainly so it is not rediscovered as a bug:

1. **Panel facts vanish on weak sources.** The Wally & Whiz message loses
   `🧾 Also in here: Corn starch` and the `🚩 Allergy` offer for potato and
   root vegetables. Both were real observations. They are dropped because they
   describe a product we did not read.
2. **The flag offer vanishes with them**, so a weak-sourced scan can no longer
   start a "want me to flag these from now on?" conversation. Users reach the
   same offer on their next label scan.
3. **Some scans that used to end in a ❓ now end in a question.** Measurable as
   a rise in `verdict: 'unresolved'` against a fall in weak-sourced
   `uncertain`. That trade is the point, not a regression.

---

## 8. Telemetry

- §2.3 logs `verdict: 'unresolved'`, `lookup_source: 'brave'` — distinguishable
  from the [`:1199`](../src/rebuild-food.js#L1199) dead end, which logs
  `lookup_source: null`.
- §2.1 / §2.2 log their real verdicts, unchanged.
- Worth watching after ship: what share of §2.3 asks actually produce a
  follow-up photo. If it is low, the copy is not persuading and §2.3 is
  strictly worse than the ❓ it replaced.

---

## 9. Tests

**`tests/weak-source.test.js` is rewritten wholesale**, not extended — every
existing case in it (lines 29-96) asserts the ❓ downgrade this spec deletes,
in both verdict mode and disclosure mode. New cases:

1. weak source + hard hit → `not_safe`, `weakSource: true` on the object
2. weak source + uncertain hit → `uncertain`, marker set, `uncertain.tag` still
   present (the OFF auto-lookup keys off it)
3. weak source + clean → the §3.1 sentinel, **not** a verdict
4. disclosure mode, all three of the above
5. `resolvedSafe` clearing the last ❓ on a weak source → falls through to the
   sentinel, never to ✅

**`tests/coverage-insufficient.test.js:89`** ("weakSource and
coverageInsufficient both true does not crash — weakSource wins") stays, but
its assertion (`out.uncertain.weakSource`) needs re-checking against the new
marker placement — the case it exercises is a clean weak-sourced read, which
under this spec no longer returns an `uncertain` object at all, so the test
itself needs to assert the sentinel instead.

**`tests/verdict-eval.test.js:663`** (`currentUncertain` returns null for
weakSource/coverageInsufficient) — re-verify against the new sentinel shape;
`currentUncertain` may need to handle the sentinel explicitly rather than
relying on `deciding: null`.

**`tests/panel-render.test.js:103`** constructs
`{ mode: 'disclosure', vegCall: { weakSource: true } }` directly — **delete**
this test, not update it; the shape it exercises no longer exists.

New render tests in `tests/panel-render.test.js`: no `*Worth knowing*` block
on any of the four weak-source shapes (§2.1-§2.4).

New tests in `tests/commands.test.js` (or wherever the quantity/compare/why
handlers are covered): each of the three call sites in §3.4 handles the
sentinel without throwing, on a snapshot with `weakSource: true` and no hit —
the exact shape every pre-ship why_snapshot row has.

---

## 10. Not doing

- **Merging `weakSource` with `coverageInsufficient`.** Different causes,
  different copy, deliberately separate — see
  [`INGREDIENT_ENGINE_SPEC.md:889`](INGREDIENT_ENGINE_SPEC.md).
- **A confidence score on the product name.** Ingredient tags carry
  `confidence: 0–1` and it gates the verdict
  ([`verdict-eval.js:188`](../src/verdict-eval.js#L188)); the front-of-pack
  name read has no equivalent and gets none here. It is binary — reported or
  omitted — governed by prompt rules at
  [`identify.js:182`](../src/identify.js#L182).
- **Trusting Brave for a ✅ under any condition.** No corroboration count, no
  multi-source agreement, no "two sources said clean". Absence is not provable
  from web copy.
