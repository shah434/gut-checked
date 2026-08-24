# Explain More — ELI5 Redesign

**Status:** Proposed — not built.
**Date:** 2026-08-21
**Owner:** Parth
**Supersedes:** the explain-more *rendering* in `INGREDIENT_ENGINE_SPEC.md` build steps 10–11 and `PRD-verdict-message.md` §7. The facts engine (`panel-facts.js`, `computePanelFacts`) and the verdict message itself are **unchanged** — this is a message-layer/copy redesign only.

## 1. The problem

The shipped explain-more (`renderExplainMorePanel`) is a wall: recap line, a per-state header, a spine, four nutrient sections that *always* render, a sourcing footer, and "Checked as". It reads like a filing cabinet, not an explanation. PRD §7.1 originally said "one recap line, then at most two sections" and warned that a tap landing on a wall of text is not "one tap away", it's gone. This redesign holds the message to the same "simple English" bar the rest of the app's copy already claims.

## 2. The new structure

One message, top to bottom:

```
*{Product name}*

What is it: {takeaway}

Why this is {emoji}: {verdict reason}

🌾 BLOOD SUGAR
{summary}
{bullets}

🫀 FAT
{summary}
{bullets}

🏭 PROCESSING
{summary}
{bullets}

🧂 SALT
{bullets}

-----------------
Based on guidelines from FSSAI (India) and FSA (UK)

🔍 Checked as: {profile}

Write "my profile" to change your profile.
```

Full worked example (a fat-heavy ✅ snack):

```
*Haldiram's Pea Snack*

What is it: A processed pea snack, heavier in fat than
most. Fine once in a while, not something to eat often.

Why this is ✅: nothing here breaks vegetarian, and no
peanuts.

🌾 BLOOD SUGAR
Slow, steady energy.
🟢 Contains peas — a whole food with fibre.

🫀 FAT
Lots of the hard kind of fat.
🔴 Palm oil in the top 3 — high in the hard kind of fat.

🏭 PROCESSING
More than half the ingredients are factory-made.
🟡 Contains soy lecithin — keeps oil and water mixed.

🧂 SALT
🔴 High in salt — every 100g has about half a day's salt.

-----------------
Based on guidelines from FSSAI (India) and FSA (UK)

🔍 Checked as: Vegetarian · no peanut

Write "my profile" to change your profile.
```

## 3. What changed vs. shipped

| Shipped (`renderExplainMorePanel`) | New |
|---|---|
| Recap line `{name} — {call}` | `*{name}*` on top; takeaway is its own `What is it:` line |
| Header `WHY THIS IS ❌` / `WHY I'M NOT SURE` / `WHAT I CHECKED` | `Why this is {emoji}:` |
| Spine `*WHAT THIS IS*` | **not rendered** — the user is holding the packet and can read the label themselves; the section's cost is message length, which is the whole problem this redesign exists to fix. `buildSpine` and its tests **stay in the code**, uncalled, so it can be switched back on without rewriting it (one call site, `verdict.js:1914`). |
| Section titles `BLOOD SUGAR` / `FAT` / `PROCESSING` / `SALT` | **kept** (with emojis) |
| `Based on official nutrition guidelines from FSSAI (India) and FSA (UK).` | `Based on guidelines from FSSAI (India) and FSA (UK)` |
| `Change your profile by typing "my profile".` | `Write "my profile" to change your profile.` |
| Fact/summary copy | ELI5 pass (§6) |

## 4. The takeaway (`What is it:`)

Three slots: **"A {what it is}, {headline fact}. {frequency}."**

| Slot | Source | Example |
|---|---|---|
| what it is | processing adjective + food noun (top ingredient singularised, else `snack`/`drink` from `isLiquid`) | `A processed pea snack` |
| headline fact | top-ranked panel fact, in plain words | `heavier in fat than most` |
| frequency | by overall severity | `Fine once in a while, not something to eat often.` |

Frequency by severity:

| Severity | Close |
|---|---|
| 🔴 | `Fine once in a while, not something to eat often.` |
| 🟡 | `Okay sometimes, just not every day.` |
| 🟢 | `A good everyday pick.` |

Worked variants:

| Read | Takeaway |
|---|---|
| Heavy fat | `A processed pea snack, heavier in fat than most. Fine once in a while, not something to eat often.` |
| Sugar, no fibre | `A sugary biscuit — most of it is sugar. Fine once in a while, not something to eat often.` |
| Salty | `A salty snack — about half a day's salt in 100g. Fine once in a while, not something to eat often.` |
| Mixed | `A processed snack, heavier on salt than most. Okay sometimes, just not every day.` |
| Clean | `A clean whole-food snack. A good everyday pick.` |

**One open decision (blocker to writing the generator):**

1. **"than most" needs category medians** the engine doesn't pull today — the spec deferred per-category medians ("needs median values per category from an OFF data dump"). Today the engine only compares against a fixed "high" bar, so the computable headline fact is `high in the hard kind of fat — about three times the limit`, not `heavier in fat than most`. Write the generator against the buildable form first; "than most" is an upgrade that lands when medians do. Note this affects most of the worked copy above — 3 of the 5 variants in this section, and the §2 example — so those read as the target state, not the v1 output.

**Decided: the frequency close stays** (Parth, 2026-08-21, after review).

It is advice, not description, and that is deliberate. It is a **documented, deliberate exception** to the panel/verdict boundary in `CLAUDE.md` ("nothing in the panel axis may change the verdict, add a product score, or gate on anything the profile didn't set") — recorded here rather than left to silently contradict that rule. The boundary still holds where it matters: the frequency line **never changes the verdict**, never gates on anything, and never suppresses or alters a safety result. It is a closing sentence on the panel axis only.

Known consequence, accepted: on a ✅ whose panel reads badly, the message says both at once — "Why this is ✅: nothing here breaks vegetarian, and no peanuts" three lines under "Fine once in a while, not something to eat often." The rules answer and the nutrition answer genuinely differ there, and showing both is the point.

Two guards worth keeping when this is built:
- The ✅ close (`A good everyday pick.`) is the one line in the product that actively **endorses**. Given the open vision-extraction consistency issue (same photo, different reads), consider suppressing it when coverage is insufficient (`coverageInsufficient`) rather than endorsing off a partial label read.
- The close is computed from panel severity only. It must never read the profile, or it becomes a second verdict.

## 5. `Why this is {emoji}:` per state

| Verdict | Line |
|---|---|
| ❌ | `it has egg — you said no egg. Egg solids are dried egg, in there for texture, not taste.` |
| ⚠️ | `mono- & diglycerides — could come from plants or animals, and the label doesn't say.` |
| ✅ | `nothing here breaks vegetarian, and no peanuts.` |
| 📷 | `I found this online, but that's not the same as your packet.` |
| no profile (disclosure) | keep `What I can tell you:` — no verdict emoji exists |

### 5.1 This needs no new field — it needs `gloss` written

The second half of the ❌ line ("Egg solids are dried egg, in there for
texture, not taste") is **`gloss`**, which already exists on a tag, already
renders through `glossFor` → `violationPhrase`, and is already live in both
the verdict message and explain-more today. No new field, no new plumbing,
and no dependency on `whyRule` in `SPEC_ANSWER_ENGINE_2026-08-21.md` §3.2 —
that one answers *why a tradition avoids something*, which is a different
question from *what this ingredient is and does*.

The voice is already established. Shipped glosses in the same two-slot
shape — **what it does** + **where it's from**:

- `"a dough softener that's sometimes made from feathers"` (L-cysteine)
- `"a red colour made from crushed insects"` (carmine)
- `"a shine made by insects"` (shellac)
- `"made from a calf's stomach"` (rennet)

**The actual gap is coverage: 17 of 126 tags carry a `gloss`.** That is a
content backlog item, not a build blocker.

How to close it:

1. **Don't attempt all 126.** `plainName` took four passes to reach 14
   direct entries; a whole-dictionary sweep is historically slow here.
2. **Rank by real usage, don't guess.** `flag_hits` and the `events` table
   already record which tags actually decide verdicts — write the top ~20
   and most real ❌ messages are covered.
3. **A missing `gloss` stays silent.** `violationPhrase` already falls back
   to the bare ingredient name, so partial coverage ships safely: every
   gloss written is strictly better, and there is no half-rendered state.
   Same discipline as `INGREDIENT_ENGINE_SPEC.md` rule 4 — a missing field
   is not a pass.
4. **One writer for `gloss` and `whyRule`.** They stay separate fields
   (different questions), but they surface a line or two apart, so two
   voices would read as two products.

Cut from the original draft: a trailing `(that's why it doesn't taste
eggy)`. It is a reassurance clause rather than a description — the only
genuinely new shape in the line, and the weakest part of it. The two-slot
gloss pattern already carries the value.

## 6. Section copy (ELI5 pass)

Rules: keep the number + the bar + the same-unit comparison (§7.2); keep the sourcing; **no "thing"** in glosses; kill lab words (`100g` → `in every 100g`, `saturated fat` → `the hard kind of fat` once glossed, `refined` → `processed`, `additives` → `factory-made`).

### BLOOD SUGAR

Summary (`bloodSugarSummary`):

| Before | After |
|---|---|
| `Fast energy, and little fibre to slow it down.` | `Quick energy, and nothing in it to slow it down.` |
| `Fast energy, though there's some fibre to slow it.` | `Quick energy, but a bit of fibre to slow it.` |
| `Leans fast — not much fibre here.` | `Mostly quick energy — not much to slow it.` |
| `Slow, steady energy.` | `Slow, steady energy.` |

Bullets:

| Before | After |
|---|---|
| `High in sugar (about 14 teaspoons per 100g), and not much fibre, so it hits your body fast` | `High in sugar — about 14 teaspoons in every 100g — and no fibre to slow it.` |
| `High in sugar (about 14 teaspoons per 100g), but real fibre too` | `High in sugar — about 14 teaspoons in every 100g — but some fibre to slow it.` |
| `High in sugar (about 14 teaspoons per 100g) — called high at 5 teaspoons per 100g, this has about three times that` | `High in sugar — about 14 teaspoons in every 100g. "High" starts at 5, so that's three times over.` |
| `Sweetened with jaggery — still sugar` | `Sweetened with jaggery — still sugar.` |
| `Mostly maida — fibre stripped out` | `Mostly maida — fibre stripped out.` |
| `Contains maida, a refined starch` | `Contains maida — white flour with the good part taken out.` |
| `Contains oats, a whole grain` | `Contains oats — a whole grain.` |
| `Contains inulin — not the same as fibre from whole food` | `Contains inulin — a lab-made fibre, not from whole food.` |
| `Only 0.8g fibre per 100g` | `Almost no fibre — 0.8g in every 100g.` |

### FAT

Summary (`fatSummary`):

| Before | After |
|---|---|
| `Contains trans fat — the one kind health bodies say to avoid.` | `Has trans fat — the one kind every health body says to skip.` |
| `A mix — good fats, and saturated fat too.` | `A mix — some good fats, some not.` |
| `Heavy on saturated fat.` | `Lots of the hard kind of fat.` |
| `Made with refined oils.` | `Made with processed seed oils.` |
| `The fats here are the better kinds.` | `These are the better kinds of fat.` |

Bullets:

| Before | After |
|---|---|
| `Contains vanaspati, a source of trans fat` | `Contains vanaspati — that means trans fat, the worst kind.` |
| `Soybean oil in the top 3 — a refined seed oil` | `Soybean oil in the top 3 — a processed seed oil.` |
| `Contains soybean oil, a refined seed oil` | `Contains soybean oil — a processed seed oil.` |
| `Palm oil in the top 3 — high in saturated fat` | `Palm oil in the top 3 — high in the hard kind of fat.` |
| `Contains palm oil, high in saturated fat` | `Contains palm oil — high in the hard kind of fat.` |
| `High in saturated fat — mostly from ghee` | `High in the hard kind of fat — mostly from the ghee.` |
| `High in saturated fat — the kind in ghee, coconut oil and palm oil, which is what most Indian snacks are fried in, about three times` | `High in the hard kind of fat — the kind in ghee, coconut and palm oil. About three times the limit.` |
| `Contains walnuts, a source of omega-3` | `Contains walnuts — a source of omega-3.` |
| `No trans fat` | `No trans fat.` |
| `Ghee — a stable fat, not a refined seed oil` | `Ghee — a good fat, not a processed seed oil.` |

### PROCESSING

Summary (`processingSummary`):

| Before | After |
|---|---|
| `Heavily processed — 5 of the 9 ingredients are additives.` | `More than half the ingredients are factory-made.` |
| `Lightly processed — 2 additives out of 7 ingredients.` | `Lightly processed — 2 of the 7 are factory-made.` |
| `No additives.` | `Nothing factory-made.` |

Bullets — the `NAME_ONLY_ATTRIBUTES` labels (no "thing"):

| Label (before) | After |
|---|---|
| `an emulsifier` | `keeps oil and water mixed.` |
| `a flavour enhancer` | `makes it taste stronger.` |
| `a preservative` | `stops it going bad.` |
| `a synthetic dye` | `a man-made colour.` |
| `a processing solvent` | `used to make it.` |
| `an antioxidant` | `keeps it fresh.` |

Count line: `5 additives out of 9 ingredients` → `5 of the 9 ingredients are factory-made.`

### SALT

No summary (unchanged — the spec decided against one).

| Before | After |
|---|---|
| `Contains salt — a concentrated source of salt` | `Contains salt — basically pure salt, a lot in a small pinch.` |
| `High in salt — about half a day's salt in every 100g` | `High in salt — every 100g has about half a day's salt.` |

## 7. The footer block

```
-----------------
Based on guidelines from FSSAI (India) and FSA (UK)

🔍 Checked as: {profile}

Write "my profile" to change your profile.
```

- Divider is the existing `FOOTER_DIVIDER` — **17 dashes** as of 2026-08-21 (shortened from 40; the 40-dash rule wrapped on a phone).
- `{profile}` is the existing `renderCheckedAs` output (e.g. `Vegetarian · no peanut`; disclosure keeps `no diet set yet — general ingredients only`).
- Change-profile wording updated from `Change your profile by typing "my profile".`

## 8. Deliberately unchanged

- The verdict message (`renderVerdict`) — untouched.
- `panel-facts.js` fact *computation* and ranking — only the rendered text changes.
- The weak-source disclosure special case (📷) — still bypasses sections, still says where the data came from.
- Empty-section line `🟢 Nothing to flag.`
- The severity emoji system (🔴/🟡/🟢) and the 3-bullet cap (`pickSectionFacts`).

## 9. Build notes

- Most of the copy is string-level: `SECTION_DISPLAY` titles are unchanged, so the work is in the summary functions (`bloodSugarSummary`, `fatSummary`, `processingSummary`), the fact `text:` strings in `panel-facts.js`, the `NAME_ONLY_ATTRIBUTES` labels, `explainMoreHeader` → `Why this is {emoji}`, `recapLine` → product-name-only + a new takeaway builder, and `sourcingLine`.
- `buildSpine` and its `*WHAT THIS IS*` header are **left in place but no longer called** — delete the one call site (`verdict.js:1914`) and the header push, keep the function and its tests. It is dead code by design, so the section can come back as a one-line change; say so in a comment at the function, or the next cleanup pass will remove it as unused.
- New: a `takeaway()` builder consuming `panel.facts` + `counts` + `isLiquid` (and, if/when category medians land, the "than most" comparison).
- Tests migrate from `tests/panel-render.test.js` / `tests/verdict.test.js` to pin the new copy, the same discipline the old `nutrientSection` tests encoded.
