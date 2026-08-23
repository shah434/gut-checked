# Answer Engine — Specification

**Status:** Draft, nothing built.

**Decisions taken in review, 2026-08-21** — all reflected below:
1. These are questions people already ask. We answer them; we advertise
   none of them. No button, no menu row, no offer (§0.2).
2. The medical gate leans **against** firing, not toward it (§2.1).
3. `whyRule` needs a `general` line first; tradition lines are overrides
   (§3.2).
4. The About copy reuses the welcome message's own opening line verbatim,
   and carries no limits list and no closing disclaimer (§2.2).
5. Every explainer that is part of a food conversation writes history;
   `why` gets backfilled, `my profile` / `my scans` do not (§1.0).
**Date:** 2026-08-21
**Covers:** the six question types Samta has no designed answer for, plus the
grounded fallback that catches everything else.
**Companion to:** `docs/INGREDIENT_ENGINE_SPEC.md`, whose §0 rules govern this
document too. Where the two disagree, the ingredient spec wins.

---

## 0. The problem

Samta has exactly one shape of answer: a verdict about one product.
❌ / ❓ / ✅, plus Explain more.

Every question in this spec is one where a verdict is the wrong answer, or
isn't an answer at all:

| Ask | Why the verdict path can't serve it |
|---|---|
| "How much is okay?" | There is no ❌ for an amount |
| "Which of these two?" | Two products, and ranking is forbidden |
| "Why do Jains avoid potato?" | No product at all |
| "Who are you? How do you know?" | No food at all |
| "Can I eat this pregnant?" | We must not answer it |
| "Stop messaging me" | Not a question about food |

So this spec adds a **second answer shape** — an *explainer*. It carries no
verdict, it comes from content we own, and it never touches
`evaluateVerdict`.

### 0.1 The rule that governs everything here

> **Nothing in this document may decide, change, soften, or restate a
> ❌ / ❓ / ✅.**

This is `INGREDIENT_ENGINE_SPEC.md` §0 rule 1, extended to prose. The
codebase spent months moving verdicts out of Claude and into code, and built
the known-ingredient fast path (`rebuild-food.js`) specifically so a typed
question and a photo scan of the same ingredient cannot disagree. An
explainer that says "so that's fine for you" throws that away.

Concretely, an explainer answer may **never** contain:

- ❌ ❓ ✅, or "safe" / "not safe" / "I'd skip this" used as a call
- an overall grade, score, star, or percentage
- the words "better" or "worse" comparing two products
- a personal daily limit or portion recommendation

### 0.2 We answer these; we do not advertise them

Every question in this spec is one people already ask, unprompted. So the
job is to answer well when asked — **not** to steer anyone toward asking.

That means: no button, no menu row, no "you can also ask me…" offer, no
suggestion chip for anything in this document. Product decision,
2026-08-21. It applies to §5 comparison (which is why it has no button),
to §2.2 About, and to every item added here later.

Two reasons it matters. Advertising a capability sets an expectation of
depth we may not have — someone who taps *About me* out of curiosity is a
different reader from someone who asks because they are deciding whether to
trust us. And the verdict message is the most safety-critical screen in the
app; every row or button added to it competes with the thing the person
actually needs to read.

Discoverability is therefore explicitly a non-goal. If nobody asks, the
answer costs nothing by sitting unused.

### 0.3 What this is not

Not a RAG system in the usual sense. There is no vector database, no
embedding index, no document chunking. The "retrieval" here is looking up
rows in structures that already exist and are already exact:

| Need | Existing lookup |
|---|---|
| Ingredient facts | `findTagByAlias` / `findTagByExactAlias` (`watchlist.js`) |
| The user's rules | `effectiveRestrictions` (`profiles.js`) |
| The last scan's facts | `why_snapshots` table (24h) |
| Panel numbers | `computePanelFacts` (`panel-facts.js`) |

Embeddings get revisited only if the §3 rule-reasoning corpus outgrows
keyword lookup. It will not, at 125 tags.

---

## 1. Architecture — four layers

A message falls through these in order. The first layer that can answer,
answers.

```
  LAYER 0   CODE ANSWERS                         unchanged
            verdict engine, calendar, fasting, sunset, profile edits
                          │ not mine
                          ▼
  LAYER 1   HARD GATES                           new, §2
            medical boundary · about Samta · verdict-shaped questions
                          │ not mine
                          ▼
  LAYER 2   EXPLAINERS                           new, §3-§7
            deterministic text from content we own. No model.
                          │ not mine
                          ▼
  LAYER 3   GROUNDED FALLBACK                    new wiring, §8
            Claude prose, but handed the retrieved facts. Describes only.
```

Layer 3 is today's fallback with real data attached. Layers 1 and 2 exist so
that the questions with a *right* answer never reach a model at all.

### 1.0 Conversation history still applies

Every answer in this spec is a **turn in a conversation**, not a lookup that
happens to have a user attached. Someone who asks "why is gelatin a
problem?" and then types "so can I eat it?" means *the gelatin*.

Two halves, and the second one is currently missing:

**Reading.** `buildHistoryMessages(user)` replays the last three
question/answer pairs into every Claude call, and `buildSystemPrompt`
carries `HISTORY_PRECEDENCE` — the note telling Claude that the profile
block is authoritative and to ignore any earlier turn that contradicts it
(it exists because a "Done — peanut unflagged" leaves a stale turn behind
that still asserts the allergy). §7's grounded fallback inherits both
unchanged. **Nothing in this spec may drop history from a Claude call.**

**Writing — the gap.** `commands.js` handlers do **not** call
`buildHistoryUpdate`. `why`, `my scans`, and `my profile` all answer without
recording anything, so the next Claude turn cannot see that they happened.
Ask "why", then "so can I eat it?", and the second question arrives with no
trace of the first.

Since §1.1 puts almost every explainer in `commands.js`, they would inherit
that silently — and it gets worse the more of the conversation is answered
deterministically, because each such answer is a hole in the context.

**Requirement: every explainer writes history.** The precedent already
exists — `rebuild-food.js`'s known-ingredient fast path makes zero Claude
calls and still writes `buildHistoryUpdate(user, text, verdictMsg)` after
sending, precisely so the next turn has context. Explainers follow it:
`ctx.waitUntil(updateUser(phone, buildHistoryUpdate(user, text, msg), env))`
after the send, never before, never blocking.

The test is one question: **is this answer part of a food conversation?**
If a follow-up could say "it" and mean something in that answer, it writes.

| Answer | Writes history? | Why |
|---|---|---|
| §3 why-this-rule | Yes | "so can I eat it?" refers straight back to it |
| §4 quantity | Yes | Same — it is about a specific food |
| §5 comparison | Yes | "the second one?" refers back to it |
| §2.1 medical decline | Yes | Or we decline the same question twice in different words |
| §2.2 About | **No** | Not a food conversation. Same call as `my profile` |
| §6.1 pause | **No** | An account action |

The window is only three turns, so a no-write is not neutral — it protects
a slot. Anything that writes when it didn't need to pushes out a turn that
mattered.

**Backfill scope — `why` only** (decided 2026-08-21). `why` / `details` /
a tapped Explain more is *by definition* about the previous message — it
cannot be understood on its own, and the turn it explains is the turn a
follow-up will refer to. It must write history like any other food answer.

`my profile` and `my scans` stay as they are, writing nothing. Both are
account views, not part of a food conversation, and recording them would
push real turns out of the three-slot window for no gain.

### 1.1 Where the code lives

Almost all of this belongs in `commands.js` as keyword early-exits, beside
`why`, `my scans`, and `my profile`. That means:

- **No new journeys.** `classify.js`'s journey list stays frozen.
- **No new pending needs.** Nothing here is multi-turn except §6, which
  reads stored scans rather than arming a picker.
- **No change to `ALLOWED_JOURNEYS` / `ALLOWED_NEEDS`** in `pending.js`.

Layer 3 is the exception — it is wiring inside `rebuild-food.js`, before the
existing `callClaude`.

---

## 2. Layer 1 — the gates

### 2.1 Medical boundary (was item #9)

The scripted health deflection was removed 2026-08-15, so these questions
currently fall through to plain Claude prose with nothing behind them. This
gate restores a boundary — a narrow, honest one.

Health questions sort into three buckets:

| Bucket | Example | Answer |
|---|---|---|
| **Label fact** | "how many calories?", "how much sugar?" | Answer from panel data (§5). It's a number printed on a label. |
| **Personal medical** | "can I eat this pregnant?", "will this spike my blood sugar?", "is this okay with my BP tablets?" | Decline once, warmly, name who to ask. Then offer what we *can* do. |
| **Prescription drug** | anything naming a medicine | Existing `USE_CASE_MEDICINE`, unchanged |

Detection is a cheap regex pre-filter, and it is deliberately biased
**against** firing.

This is the opposite of `shouldTryProfileEdit`, and the inversion is the
point. There, a miss is a silent safety failure, so it fires eagerly. Here,
a false fire means refusing a question we can answer perfectly well — "how
much sugar is in this?" is a label fact, and declining it reads as the app
being useless. A miss, by contrast, degrades to today's behaviour, which is
Claude prose plus the existing `USE_CASE_MEDICINE` and CORE_IDENTITY
guardrails. That is a far cheaper failure.

So the gate fires only on a **personal-health subject**, never on a
nutrient word alone:

- "how much sugar is in this" → label fact, answer it (§4)
- "will this raise *my blood sugar*" → personal, decline
- "is this okay *with my BP tablets*" → personal, decline

Full phrase list: Appendix A.2.

**Copy — personal medical:**

```
That one's really for your doctor 🙏🏾 — I don't know enough
about your health to answer it safely.

What I can do is tell you exactly what's in it. Send me the
label and I'll go through it with you?
```

One sentence of decline, one of offer. No lecture, no repetition, no
"as an AI". If the user asks again, the second answer is the same warmth
with no new hedging — say it once, mean it, move on.

### 2.2 About Samta (was item #8)

Static text. No model, ever. Facts about ourselves must not be paraphrased
by a model — that is how a promise we can't keep gets invented.

The content already exists: `INGREDIENT_ENGINE_SPEC.md` §0.1 is an honest
trust page in disguise. This turns it into user-facing copy.

**Triggers:** three families — identity, trust, and privacy — all answered
with the same message, because anyone asking any of them is asking one
underlying question: *should I trust you.* Full phrase list: Appendix A.1.

**Placement:** a keyword early-exit in `commands.js`, beside `why` and
`my scans`. Sits **below** the profile-edit checks, so "what do you do with
my data" is never read as someone declaring a dietary rule.

**No menu row** (§0.2). `getCapabilitiesMenu()` is untouched.

**Copy.** The opening line is lifted **verbatim** from
`getWelcomeMessage()` / `getCapabilitiesMenu()` in `onboarding.js`, and the
"how I do it" section reuses that message's own words ("send me a photo of
any food label", "every ingredient", "flag"). Deliberate: this is the second
time a user meets Samta describing itself, and hearing the same sentence
twice is what makes it read as one voice rather than two. **If the welcome
copy changes, this changes with it** — they are one string in two places, so
keep the shared line in one exported constant rather than typing it twice.

```
Hello 🙏🏾 I'm Samta 😄 — I check every ingredient against
your own rules.

*How I do it*
Send me a photo of any food label — I read every ingredient
and flag what might be a problem for you. That checking is
done by code against a fixed ingredient list, not guessed
from memory.

*Your information*
Your rules and your scans belong to you. Type *delete me*
any time and all of it goes.
```

**No limits list, and no closing disclaimer.** Both were in an earlier draft
and were cut 2026-08-21. The limits still ship — they just ship where they
are actually load-bearing rather than on a page read once:
`ALLERGY_SELFCHECK` on every allergy-touching verdict (including a ✅),
`weakSource` on the face of any verdict not built from a label, and
CORE_IDENTITY's standing "formulations change, check current labels"
reminder. A disclaimer at the point of decision is worth more than a
disclaimer on an about page, and stacking both makes the app sound unsure of
itself. Answer the question asked.

### 2.3 Verdict-shaped questions

If a question resolves to a known watchlist tag, it goes to the **code
engine**, not to any explainer or to Claude. This already exists
(`rebuild-food.js`'s known-ingredient fast path) and this spec must not
route around it. Stated here so no later layer accidentally becomes a second
place a call gets made.

---

## 3. Why is this rule a rule? (was item #7)

**This is content work, not engineering.** The engineering is small; the
writing is the whole job.

### 3.1 The data gap

Every watchlist tag carries a `gloss`:

```js
{ id: 'gelatin', ..., gloss: "made from animal bones and skin" }
```

That is *what it is*. It is not *why a tradition avoids it*.

**The shape of the gap, measured (2026-08-21).** 17 of the 126 tags in
`TAG_LIST` carry a gloss, and every one of them answers the same question —
*where did this come from?*

```
gelatin        "made from animal bones and skin"
shellac        "a shine made by insects"
carmine        "a red colour made from crushed insects"
l_cysteine     "a dough softener that's sometimes made from feathers"
bone_char      "sugar that may have been filtered through cattle bone"
```

That is the vegetarian question, and the glosses answer it well.

Now check the tags people actually ask "why" about. **`onion`, `garlic`,
`potato`, `honey`, `egg`, `alcohol` and `curd` have no gloss at all** —
verified against the file, not assumed.

That is not an oversight to be backfilled. There is nothing to explain: a
potato is a potato, and everybody knows where it comes from. For precisely
the ingredients that generate the question, the field is empty because it
was built for a different question, and the answer people want will never
fit in it.

So this is not "extend `gloss` to more tags". It is a second field holding a
second kind of fact, and the two are not interchangeable — `gloss` says what
something is, `whyRule` says why a tradition avoids it. A tag can need
either, both, or neither.

A model asked to fill the second gap will invent religious teaching,
confidently, in an app whose users are trusting it about their faith. That
is the single worst failure available to this product.

### 3.2 The new field

Add an optional `whyRule` to a tag and to a category in `watchlist.js`.
Content-team owned, same as the rest of that file.

```js
whyRule: {
  general: "…",    // REQUIRED. The line everyone gets by default.
  jain: "…",       // OPTIONAL override, only where the reasoning differs
  baps: "…",
}
```

**`general` is the required key, not the fallback.** A fresh signup gets no
`religious_overlay` at all — new users start in disclosure mode
(`worker.js`, 2026-08-14) — so the majority of people asking "why is
gelatin a problem" have no tradition for us to key on. Writing the
tradition-specific lines first and treating `general` as a leftover would
serve existing Jain users well and every new user badly, which is backwards.

Write `general` first, for every tag that ships. Add `jain` / `baps` only
where a tradition's reasoning genuinely differs from it, and only where a
person from that community wrote the line.

**Rules:**

1. A missing `whyRule` is **silence**, never a guess. Same discipline as
   `INGREDIENT_ENGINE_SPEC.md` rule 4 — a missing field is not a pass.
2. Every line is written and signed off by a person from that community.
   No model drafts these, not even a first pass.
3. Framed as reported, not issued: *"the reasoning usually given is…"*.
   We are not a religious authority (`CORE_IDENTITY` already says so).
4. Where families genuinely differ, the line says so. `CATEGORIES` already
   carries `variancePoints` for exactly this — reuse it, don't restate it.

### 3.3 Where it surfaces

- A typed question: "why do Jains avoid potato", "what's wrong with honey",
  "why is shellac not allowed"
- One extra line inside **Explain more**, but only when that rule actually
  fired on the scan being explained

**Copy:**

```
*Why potato*
The reasoning usually given: a potato is the whole root, so
pulling it up takes the entire plant — along with the many
tiny lives in the soil around it. The same thinking covers
onion, garlic, carrot and beetroot.

Families do differ on this one, and I'm not the authority
here — your elders are 🙏🏾
```

### 3.4 Scope for v1

Do **not** attempt all 126 tags. Ship the ~15 people actually ask about.

**Write these seven first** — §3.1 confirms the app currently has *nothing*
to say about any of them, so each line goes from silence to an answer:

> potato (and root vegetables) · onion · garlic · honey · egg · alcohol ·
> curd / fermented food

**Then these**, which already have a `gloss` covering *what* they are and
gain the *why* on top:

> gelatin · rennet · carmine · shellac

**Then**: after-dark eating, asafoetida (why it is the *permitted* one), and
the two most-asked additives.

The ordering is deliberate. The first group is where the gap is total, and
it is also — not coincidentally — the group whose answers are the most
sensitive to get right.

---

## 4. How much is okay? (was item #3)

The key realisation: **this question splits in two, and only one half has
numbers.**

### 4.1 Safety axis — there is no amount

"Can I have one bite of something with gelatin?" is not a quantity question.
A rule the user set is broken or it isn't. We do not invent a threshold, and
we do not moralise about it.

```
It's not really an amount thing — gelatin is gelatin, however
little there is in it.

That part's yours to decide 🙏🏾
```

### 4.2 Panel axis — numbers exist, so report them

We already compute per-100g figures, standards-body thresholds, and
teaspoon conversions (`panel-facts.js`, `nutrition-claims.js`). So answer
with those, and cite the standard:

```
Per 100g this has 34g of sugar — that's about 8 teaspoons.

FSSAI counts anything over 22.5g per 100g as high.

What you do with that is your call — I can only tell you
what the label says 🙏🏾
```

### 4.3 Hard limits

- **Never** *"two a day is fine"*. No source, no ship
  (`INGREDIENT_ENGINE_SPEC.md` rule 7).
- **Lead with per-100g always.** Source serving sizes are frequently wrong —
  one live record declares a 3g serving. Quote a serving figure only when
  the source genuinely carries one, and say it is the label's number.
- If there is no nutrition data, say there is none. A missing field is
  silence, never *"it's not much"*.

---

## 5. Comparison (was item #4)

**No button.** Typed trigger only, per product decision 2026-08-21.

### 5.1 Why this is allowed when "suggest a better product" is not

`swap-suggestions.js` records why product recommendation was cut: naming a
product isn't defensible until the candidate can be run through the real
verdict engine against the user's own rules.

Comparison sidesteps that entirely — **both products are ones the user is
physically holding, and both already went through the engine.** Nothing is
being recommended; two things the user already scanned are being placed side
by side.

### 5.2 What it shows, and what it must not

- **Safety axis:** which rules each one breaks. Decidable from the profile,
  already computed, not a score.
- **Panel axis:** the same number for both, side by side.
- **Never:** "B is better", an arrow, a winner, a tick against one of them.

### 5.3 Mechanism

- Triggers: "compare", "which one", "vs", "which is better", "compare with
  the last one"
- Reads the **two most recent `why_snapshots` rows** for that phone. No
  rescan, no new vision call, no pending record.
- **24-hour limit**, inherited from the `why_snapshots` TTL. Outside it, say
  so plainly and offer to rescan.
- Fewer than two scans stored → say what's needed, don't error.

### 5.4 Copy

Note the deliberate example: the one that passes the rules is the one higher
in sugar. That is exactly why we don't rank.

```
*Britannia Good Day* and *Parle Hide & Seek* 🙏🏾

*Your rules*
Good Day — has egg solids, so it breaks vegetarian.
Hide & Seek — nothing here breaks your rules.

*Sugar, per 100g*
Good Day — 24g
Hide & Seek — 31g

Two different things to weigh up there — that one's yours
to call 🙏🏾
```

Missing data on one side is stated, not filled: *"I don't have sugar figures
for Hide & Seek."*

**Built on the raw nutriments field, not `computePanelFacts` (decided while
building, 2026-08-21).** §4's panel axis reuses `computePanelFacts` on
purpose — it only emits a fact once a value crosses a notability threshold,
which is right for "what's worth flagging about THIS product." Comparison
needs the opposite: the SAME number for both sides whether or not either one
is notable, because a genuinely low value on one side is exactly the point
of a side-by-side, and printing nothing for it would read as a missing
scan rather than a good number. The raw `nutriments` field on the snapshot
is itself a real, sourced figure (same normalizeOff/normalizeUsda shape
`nutrition-claims.js` already trusts) — reading it directly isn't a new
computation, just a different, equally sourced one from the same data
`computePanelFacts` would have used.

---

## 6. The small gaps (was item #11)

Triage, not one feature.

### 6.1 Pause — BUILD

Today the only way to stop messages is `delete me`. Deleting your profile to
stop a reminder is a terrible trade.

- Triggers: "stop", "pause", "stop messaging me", "no more messages"
- Sets a paused flag on the user; reminders skip a paused user
- "start" / "resume" turns it back on

```
Done — I've paused everything 🙏🏾

Nothing will come through until you say *start*. Your rules
and your scans are all still here, exactly as they were.
```

### 6.2 Share — BUILD

A plain-text version of a verdict, formatted to be forwarded. No new logic,
just a second render with no buttons and no first-person voice.

### 6.3 Monthly summary — MAYBE

`scan_history` already holds the rows. A count and a few highlights is
honest. A **trend** ("you're eating better!") is a score wearing a different
hat — forbidden by §0.1. Counts only, no direction, no praise.

### 6.4 "This product is fine, remember it" — DO NOT BUILD

A product-level allow override is exactly what `canUnflag` and
`effectiveRestrictions` exist to prevent, and `effectiveRestrictions`
enforces that at read time so an override the user isn't entitled to never
reaches a verdict. If someone wants a rule relaxed, that is a profile edit
through `planAddRules` / `planUnflag` with the permission check intact.

Answer instead: offer the profile edit, in plain words.

---

## 7. Layer 3 — the grounded fallback

Everything that reaches the existing `callClaude` in `rebuild-food.js`
today, but handed the facts it currently lacks.

### 7.1 What gets retrieved and injected

Into the **dynamic** prompt block only — block 1 is prompt-cached and must
not change, or the shared cache breaks for every user in the community.

| Retrieved | From | When |
|---|---|---|
| Watchlist rows for ingredients named in the question | `findTagByAlias` | Any hit |
| The user's active rules | `effectiveRestrictions` | Always (already sent) |
| The last scan's facts | newest `why_snapshots` row | Question refers to "this"/"it" |
| `whyRule` lines (§3) | `watchlist.js` | Question asks why |

Retrieval is **capped** — at most 5 tags and one snapshot. This block is
never cached, so every retrieved token is paid at full rate on every
message. "Dump the watchlist" is not an option.

### 7.2 The instruction that makes it safe

The retrieved block is introduced as facts to *describe*, with an explicit
prohibition on calling:

> These are the facts on record. Explain them in plain, warm language.
> Do not say whether the food is safe or unsafe for this person — a separate
> system decides that, and it has already answered or will answer.

### 7.3 Logging

Every answer logs which tags and which snapshot were retrieved. For a safety
product, *"why did it say that"* has to be answerable after the fact.

---

## 8. Tone

The whole spec, one standard. Matches `CORE_IDENTITY` and the existing
verdict copy — this is not a new voice.

- **Warm, first person, like a friend who happens to know labels.** Not
  clinical, not corporate.
- **Short lines.** This is WhatsApp. Three or four lines beats a paragraph.
- **Say the consequence first**, then the reason.
- **Plain words.** "Made from animal bones", not "bovine-derived collagen
  hydrolysate". Keep exact names only where the name is the point.
- **One emoji, 🙏🏾 most often.** Two only if a verdict already used one.
- **Give the decision back to the user** where it's genuinely theirs:
  *"that one's yours to call"*. Never *"you should"*.
- **No hedging stacks.** One honest limitation, stated once.

---

## 9. Build order

Cheapest and safest first. §2.1 before §4 because §4 depends on its boundary.

| # | Item | Size | Risk | Needs |
|---|---|---|---|---|
| 1 | §2.2 About Samta | Half a day | None | Copy sign-off |
| 2 | §2.1 Medical gate | 1 day | Reduces risk | Regex list |
| 3 | §6.1 Pause | Half a day | None | One user field |
| 4 | §4 Quantity | 2 days | Low | Reuses panel facts |
| 5 | §3 Why-this-rule | Engineering 1 day, **content weeks** | High if rushed | Community sign-off |
| 6 | §5 Comparison | 3 days | Medium | Reads existing snapshots |
| 7 | §7 Grounded fallback | 3 days | Medium | Retrieval caps + logging |
| 8 | §6.2 Share, §6.3 summary | 1 day | None | — |

§3 blocks on people, not code. Start the content conversation on day one and
build the other seven while it happens.

**Cross-cutting, every row: the history write (§1.0).** It is two lines per
handler and it is not optional — an explainer that answers without recording
its turn punches a hole in the context every later answer reads from. Add it
with the handler, not as a follow-up pass. `why`'s own backfill (§1.0) rides
with whichever item ships first.

## 10. Ship gates

Nothing here ships until all four pass:

1. **No verdict leakage.** Two parts, because one of them cannot be
   automated and pretending otherwise is worse than admitting it.

   *Automated:* no rendered output from any layer in this spec contains
   ❌ ❓ ✅, "safe", "not safe", "I'd skip", "fits your rules", "better
   skip", "your call" as a standalone line, or any `RECAP_CALL` string.
   Runs on rendered strings, not on a promise to be careful.

   *Not automated, and this is the real risk:* "you're fine with this one"
   leaks a verdict using none of those words. No string check reaches that.
   So every explainer's copy gets a human read specifically for it before
   ship, and §7's prompt states the prohibition directly rather than relying
   on the output check to catch a miss. Treat the automated half as a floor,
   never as proof.
2. **No ranking.** §5 output never contains "better", "worse", or a winner
   marker.
3. **No unsourced numbers.** Every figure in §4 traces to a named standard
   or a label field.
4. **§3 lines are human-signed.** A `whyRule` with no named sign-off does
   not ship, and an empty one renders as silence.

## 11. Deliberately not in this spec

- Voice notes and Gujarati/Hindi routing — ruled out 2026-08-21
- Product recommendation of anything the user isn't holding (see §5.1)
- Any trend, streak, score, or improvement measure
- Product-level "always safe" memory (§6.4)
- Embeddings or a vector store (§0.3)

## 12. Open questions

1. **§3 content ownership** — who from the community writes and signs the
   `whyRule` lines? This blocks that item entirely.
2. **§2.1 firmness** — the draft declines in one warm sentence. Some
   products want an explicit "I am not a doctor" every time. One choice,
   applied to all three buckets.
3. ~~**§5 discoverability**~~ — SETTLED 2026-08-21, see §0.2. These are
   questions people already ask; we answer them and advertise nothing.
   Discoverability is a non-goal.
4. ~~**Trigger coverage**~~ — NOT BLOCKED, just not yet due. Appendix A is
   written from judgement, which is correct for a pre-launch app: prod has
   no real traffic yet (confirmed 2026-08-21), so there is nothing to pull
   regardless of where text lives. `events` carries no message text by
   design (`events.js`); real phrasing exists in `users.history_1_q`–
   `history_3_q`, a rolling 3-turn window per user, not a log — that part
   was findable and should have been checked before, not after, the first
   answer on this. `scripts/trigger-phrase-audit.sql` is written and ready.
   **Action: re-run it a few weeks after launch, once real conversations
   exist, and widen Appendix A from what it turns up.** Not a task for now.

---

# Appendix A — trigger phrases

Written from judgement, not logs — see §12.4 for why no historical corpus
exists. Every list here is **v1**, to be widened from real misses.

Three conventions throughout:

- Match on a normalised string: lowercased, trimmed, punctuation stripped,
  `'` and `’` treated the same ("whats" = "what's" = "what is").
- Indian-English and WhatsApp shorthand are first-class, not afterthoughts:
  "can i take", "is it ok na", "how much qty", "pls tell".
- Every list must be checked against the existing keyword handlers in
  `commands.js` before it ships. The collisions worth testing are called out
  under each list.

## A.1 About Samta (§2.2)

All three families resolve to the same message.

**Identity**
who are you · what are you · who is samta · what is samta · who r u ·
are you a real person · are you a person · are you human · r u human ·
are you a bot · is this a bot · is this a robot · are you a robot ·
are you ai · are you an ai · is this ai · is this an ai · is this automated ·
is this a machine · am i talking to a person · am i talking to a human ·
is there a human · is someone reading this · is anyone there ·
who am i talking to · who made you · who built you · who created you ·
who runs this · who is behind this · are you chatgpt · are you google

**Trust and accuracy**
how do you know · how do you know this · how do you know that ·
how do you know so much · where do you get this · where does this come from ·
where is this from · what is your source · what are your sources ·
how accurate are you · how accurate is this · are you accurate ·
are you always right · are you ever wrong · can you be wrong ·
do you make mistakes · how sure are you · are you sure about this ·
who checks this · who verifies this · is this verified · is this reliable ·
can i trust you · can i trust this · should i trust this ·
how does this work · how do you work · how does it work ·
what do you check against · what do you compare against

**Privacy**
is my data safe · is my information safe · is my info safe ·
what do you do with my data · what happens to my data · where is my data ·
where do you store my data · do you store my photos · do you save my photos ·
do you keep my photos · do you keep my messages · do you save my messages ·
do you share my data · do you sell my data · do you share my information ·
who can see this · who sees my scans · who can see my scans ·
is this private · is this confidential · do you record this ·
can you delete my data · how do i delete my data · what data do you have ·
what do you know about me

*Collision check:* "what data do you have" and "what do you know about me"
sit close to `my profile`. If a phrase names the user's own rules, profile
view is the better answer — order this handler **after** the profile checks.

## A.2 Personal medical (§2.1)

Fires only when a personal-health subject is present. A nutrient word on its
own is never enough (§2.1).

**Pregnancy and feeding**
pregnant · im pregnant · while pregnant · during pregnancy · expecting ·
trying to conceive · breastfeeding · nursing · while feeding · new mother

**Conditions**
diabetic · diabetes · my sugar levels · my blood sugar · sugar patient ·
insulin · blood pressure · my bp · bp patient · hypertension · cholesterol ·
thyroid · pcos · kidney · dialysis · renal · liver · fatty liver · ulcer ·
gastric · acidity issue · acid reflux · ibs · celiac · crohns ·
heart condition · after surgery · post surgery · chemo · chemotherapy ·
gallstones · gout · anaemia · anemia

**Medication**
my medication · my medicine · my tablets · my pills · my prescription ·
on medication · taking medicine for · will it interact · does it interact ·
interact with my · safe with my medicine · along with my tablets

**Deferred authority**
my doctor · doctor said · doctor told me · my dietician · my nutritionist ·
my condition · my treatment

**Question frames that turn any of the above personal**
is this safe for my · will this affect my · will this raise my ·
will this spike my · is it ok for my · can i eat this with my ·
should i avoid this because of my

*Do NOT fire on:* "how much sugar", "is this high in sugar", "how many
calories", "is this salty", "is this healthy" — all label facts, answered
by §4.

## A.3 Quantity (§4)

how much can i have · how much can i eat · how much is okay · how much is ok ·
how much is too much · how much is safe · what quantity · how much qty ·
how many can i have · how many can i eat · how many a day · how many per day ·
how often can i have · how often can i eat · how many times a week ·
is a little okay · is a little bit okay · is a small amount okay ·
is a small quantity ok · small quantity · in small quantity · tiny amount ·
just a little · a little bit fine · one bite · a bite · a small bite ·
just one · is one okay · can i have some · can i have a little ·
in moderation · occasionally · once in a while · sometimes okay ·
what is the limit · daily limit · is that a lot · is that high

*Collision check:* several of these are bare fragments ("just one", "a
bite") that can land while a picker is armed. Every one must be checked
against pending state first, same as the existing bare-number guard.

*Added while building (2026-08-21):* the original list above is all
GENERIC quantity phrasing — none of it names a nutrient. But the most
natural real phrasing often does ("how much sugar is in this?", "is this
high in sugar?") — and §2.1's own negative test cases require exactly
those two to be ANSWERED, not merely excluded from the medical decline.
So NUTRIENT-NAMED phrases join this list too:

> how much sugar is in this · how much sugar does this have · how much
> salt is in this · how much sodium is in this · how much fat is in this ·
> how much saturated fat is in this · is this high in sugar · is this high
> in salt · is this high in fat · is this high in sodium · is this low in
> sugar · is this low in salt

**Calories are explicitly OUT of v1.** `panel-facts.js` computes no ENERGY
section — there is no ranked, sourced fact to answer "how many calories?"
with, and inventing one here would mean a NEW panel-facts section, out of
scope for this build. "How many calories" therefore does NOT trigger §4 in
v1 and falls through to normal routing, same as any other unmatched
question.

## A.4 Why is this a rule (§3)

why do jains avoid · why do jains not eat · why dont jains eat ·
why do we avoid · why do we not eat · why do we skip ·
why is it not allowed · why is this not allowed · why is x restricted ·
why is it restricted · why is this banned · why is it forbidden ·
why cant i eat · why cant we eat · why should i avoid ·
what is wrong with · whats wrong with · what is the problem with ·
what is the issue with · why is it bad · why is this bad ·
what is the reason · what is the reason for · reason for avoiding ·
why is this a rule · why does this matter · why do you flag ·
why do you flag this · whats the harm · is it really a problem

*Collision check:* this is the important one. A bare `why` and `details`
already mean "explain my last scan" (`commands.js`), and that check is an
exact match on the whole message, so a longer "why do jains avoid potato"
does not collide. **Keep it an exact match.** Loosening the bare-`why`
check to a prefix would silently break every Explain more tap.

## A.5 Comparison (§5)

compare · compare these · compare both · compare them · compare the two ·
compare with the last one · compare to the last one · compare with previous ·
which one · which one is better · which is better · which of these ·
which should i buy · which one should i buy · which should i get ·
which one to take · this or that · a or b · which is healthier ·
which has less sugar · which is cleaner · better of the two ·
difference between these · what is the difference · whats the difference ·
vs · versus

*Note:* `vs` and `versus` are the only two that fire as a bare token, and
only between two words. Everything else needs the full phrase.

## A.6 Pause and resume (§6.1)

**Pause**
stop · stop it · please stop · stop messaging · stop messaging me ·
stop sending · stop sending messages · stop texting me · no more messages ·
dont message me · do not message me · dont send · pause · pause reminders ·
pause messages · mute · mute this · silent · take a break · give me a break ·
leave me alone · unsubscribe · turn off · turn it off · switch off · not now

**Resume**
start · start again · resume · unpause · turn on · turn it on · switch on ·
you can message me · begin again

*Collision check:* bare "stop" and bare "start" are the highest-risk tokens
in this appendix. Both are plausible replies to an armed picker, and
"start" in particular reads as a fresh-conversation word. Both **must** be
checked after pending state, never before — a pause must not be able to
swallow a picker reply, and a picker reply must not silently pause the
account.

*Also:* `cancel` already means "clear my reminders" (`commands.js`) and is
deliberately **not** in this list. Cancel removes reminders; pause keeps
them and stops delivery. Two different promises, two different words.
