# PRD — Verdict message redesign

Status: proposed
Date: 2026-08-11
Owner: Parth
Supersedes: the §4.5 message anatomy currently implemented in `src/verdict.js`

---

## 1. Summary

Rewrite the scan verdict message around one rule: **every state answers "should I
buy this."** Today's message reports facts and leaves the reader to judge. Eight
glyphs, up to nine lines, and a modal message that reads as a lecture.

The new message is four symbols with **one fixed sentence each**, and at most two
supporting lines under it. Everything else moves behind a button.

Two things sit alongside the message and matter more than it does:

- **Cold start** (§3.9). The first scan currently answers with a shrug and asks
  for homework. It should answer the scan, then learn one thing about the user
  from the packet already in their hand. This is where users are won or lost.
- **The states that aren't verdicts** (§3.8) — waiting, and the four ways a photo
  fails. Every user hits these. The earlier draft designed none of them.

This is a message-layer change with **one deliberate exception**: an ingredient
that might be an allergen the user declared now returns `❌` instead of `⚠️`
(§3.2.2). Unsure means skip. Everything else in `evaluateVerdict` — restriction
priority, `deciding` — is unchanged.

---

## 2. Problem

Three things are wrong with the current message.

**One symbol answers two unrelated questions.** "Does this fit my rules" and "is
this good for me" are independent. A product can pass every rule and be 50%
sugar. `verdict.js` resolved this by making nutrition a footnote that can never
change the verdict, which is correct — but it left nutrition with no way to ever
matter.

**It restates the user's own settings.** `✅ Vegetarian` on every scan for a user
who told us they're vegetarian spends the most valuable line in the message on
the least surprising fact.

**It tells people what they already know, in a disapproving voice.** Nobody
scanning an Oreo needs to be told it contains sugar. A health line that fires on
every packaged food is noise by the third scan, and phrasing it warmly makes it
worse, not better — it reads as being gently managed.

---

## 3. The message

### 3.1 States

```
Amul Butter Cookies
✅ Fits your rules

[ Explain more ]
```

```
Haldiram's Soan Papdi
✅ Fits your rules

Btw, over half of this is sugar.

Heads up: has pistachios. Want me to remember that?

[ Yes, avoid it ]   [ Explain more ]
```

```
Amul Ice Cream
⚠️ Your call

Has mono- & diglycerides — a fat that's sometimes from animals.

[ Find a swap ]   [ Explain more ]
```

```
Britannia Good Day
❌ Better skip this

Has egg.

[ Find a swap ]   [ Explain more ]
```

```
Bikaji Bhujia
❌ Better skip this

Might have peanuts, and you're allergic.

[ Find a swap ]   [ Explain more ]
```

```
Mountain Dew
📷 I couldn't read the label

I found this online, but that's not the same as the packet.
Send me a photo of the ingredients and I'll check properly.

[ Explain more ]
```

The first verdict after a new rule is set — and only that one — names the rule,
so the user sees their setting doing work:

```
Britannia Good Day
❌ Better skip this

Has egg — and you said no egg.

[ Find a swap ]   [ Explain more ]
```

Cold start (no rules yet) is not a verdict state at all. See §3.9.

### 3.2 Hierarchy

**1. The call.** Decided by rules only. Nothing below can change this symbol.
**One string per symbol** — the reader learns each one once.

| Symbol | Line | When |
|---|---|---|
| `❌` | `Better skip this` | Breaks a rule they set |
| `⚠️` | `Your call` | An ambiguous ingredient hits a rule — **never an allergy, see §3.2.2** |
| `✅` | `Fits your rules` | Passes |
| `📷` | `I couldn't read the label` | No real label was read — see §3.8.2 |

`📷` is new, and it is the correction of a real mistake in the earlier draft:
"I couldn't read the packet" is **not a verdict**, it's a failure to produce one.
Filing it under `⚠️` made that glyph mean three unrelated things, so seeing it
once taught the reader nothing about the next time.

#### 3.2.1 Profile visibility — no longer on the verdict

The earlier draft put the diet on the tick (`✅ Vegetarian`) so a wrong setting
couldn't hide. The need is real; the placement was wrong. It spent the
most-read line in the product on the least surprising fact, which is the exact
failure §2 indicts.

The risk being managed is not "the user forgot their own settings" — they set
them. It is **a wrong setting silently producing wrong answers.** That is caught
at the three moments where it's actually visible:

| Moment | Surface |
|---|---|
| The rule is set | One confirmation, in their words: `Got it — no egg.` |
| A verdict surprises them | The recap line in Explain more names the call, and `Why` names the rule that fired (§7.1) |
| They want to check | Typed `my rules` — `profile-view.js` already does this |

None of those is the verdict line. If the profile is set, `✅ Fits your rules` is the
entire message.

#### 3.2.2 An allergy is never a `⚠️` — ✅ BUILT (`isAllergyRestriction`, [verdict-eval.js:88](src/verdict-eval.js:88))

**If an ingredient might be something the user is allergic to, the answer is
`❌`.** Not "your call", not a softer symbol. Unsure means skip.

`⚠️ Your call` asks the reader to make a judgement. That's reasonable for
"is this gelatine from a cow or a plant" — the stakes are their diet, and they're
the one who gets to weigh it. It is not reasonable for an allergy: the stakes are
a hospital, and there is no version of "your call" that a peanut-allergic person
should answer with anything but no. Asking is just making them do our job at
their own risk.

**Half of this already works.** A dictionary-matched "may contain peanuts"
against a declared peanut allergy is a hard hit today, so the message already
says `❌`. `promoteToCategoryRule` is what makes that true, and it stays.

**The half that doesn't:** `isUncertainOnly`
([verdict-eval.js:75](src/verdict-eval.js:75)) routes a **model-sourced** allergy
tag to `⚠️` — Claude reading a blurry label and believing it says peanut, with no
dictionary confirmation. Today that produces "your call." It must produce `❌`.

The existing comment there calls this the zero-false-negative stance and "the one
place we stay strict." The change keeps that stance and goes further in the same
direction: an unconfirmed allergen now decides the verdict rather than softening
it. The cost is more false `❌` — telling someone to skip something that was
actually fine. For an allergy that is the correct direction to be wrong in, and
it's the same argument §5.3 already makes about failing toward showing.

Scope note: this **is** a change to `evaluateVerdict`, which §9 otherwise
excludes. It is the one exception, it is deliberate, and it needs its own tests
and a cache-version bump (§10.2).

**2. The reason.** `❌` and `⚠️` only. Never on `✅`.

**3. The aside** (`Btw,`). `✅` only. Maximum one per message.

**4. The heads-up** (`Heads up:`). **Every state**, no exceptions. Undeclared
allergens, one line, combined if several. See §3.3 — the line splits into a fact
and a question, and only the question is ever withheld.

**5. Buttons.** Three fixed labels — see §3.7.

The rules list is **cut**. It existed to carry profile visibility, and §3.2.1
moved that elsewhere.

### 3.3 What appears where

The `Heads up:` line is really two things with different costs:

| Part | Example | Costs |
|---|---|---|
| **The fact** | `has pistachios` | One short line. It is safety information. |
| **The question** | `Want me to remember that?` | A slot in the ask budget, and an interruption. |

They were one line, so suppressing the question suppressed the fact with it.
Split them, and the rule falls out with no judgement call left in it:

| Verdict | `Btw,` health | Allergen **fact** | Allergen **question** |
|---|---|---|---|
| `✅` | yes | **yes** | yes |
| `⚠️` | no | **yes** | yes |
| `❌` | no | **yes** | no |
| `📷` | no | n/a — no label was read | no |

```
Britannia Good Day
❌ Better skip this

Has egg.

Heads up: also may contain peanuts.
```

**The fact appears on every state.** There is no verdict, no threshold and no
prediction that can withhold it.

**Only the question is withheld, and only on `❌`.** Asking "want me to remember
pistachios?" while someone is putting the packet back is bad timing — they're
thinking about the egg. The question waits for a scan where they might actually
eat the thing, which is also when they'll give a better answer.

Nutrition still suppresses on `❌` and `⚠️`: on a `❌` they've been told to put it
down, and sugar content is not why.

**Rejected: showing the fact only when we predict the user might override their
rule.** It requires guessing, per scan, in the one place the code must not be
clever — and when the guess is wrong, someone doesn't hear about peanuts. It also
mistakes the reason for the original suppression. `❌` means *breaks a rule you
set*; the allergen line means *contains something you never told us about*. Two
different facts. The second was never made redundant by the first.

**And we do not know they won't eat it.** We know we told them not to. The gap
between those two is exactly where someone gets hurt.

### 3.4 Truncation

- `❌`, no gloss, so the tail attaches inline: `Has soy, and more.`
- `⚠️`, gloss closes the sentence, so the tail is its own: `Has mono- & diglycerides — a fat that's sometimes from animals. And other stuff too.`

The form follows the sentence, not the state. If a gloss is ever added to `❌`,
it takes the `⚠️` treatment.

### 3.5 Longest possible message

**Measured in characters, not lines.** "Four lines" was the earlier draft's
budget and it was not a real number: `Has mono- & diglycerides — a fat that's
sometimes from animals.` wraps to two lines on a 375pt phone, and a 45-character
product name wraps to two more. Four logical lines rendered as eight.

**Ceiling: 200 characters of body text** (everything under the product name,
excluding buttons). That is four short lines or two long ones, and it holds on
the narrowest phone anyone uses.

The renderer must count and, if over, drop the `Btw,` line. That is the whole
list of things it may drop.

**A `Heads up:` allergen line is never shortened, never trimmed, and never
dropped for length.** If a message runs long because it carries both a reason and
an allergen warning, it runs long. Nutrition is the only line in this message
that exists to be cut — see §7.4.

### 3.6 Product name

Line 1 is the product name alone, and it is the first thing in the notification
preview, so it cannot be allowed to push the verdict out of view.

OFF titles routinely run past 60 characters — `Maggi 2-Minute Masala Noodles
Instant Noodles 70g Pack of 12`. Rules:

- **Cap at 45 characters.** Two wrapped lines is acceptable; three is not.
- **Break on a word boundary**, never mid-word, and append `…`.
- **Strip pack-format noise first** — weights, counts, "pack of N". `off-lookup.js`
  already carries pack-format word handling for title matching; reuse it rather
  than writing a second list.
- Truncation is display-only. The full name still goes to history, the cache
  key, and Explain more.

### 3.7 Buttons

**Three fixed labels. No per-scan text.**

| Label | Appears when | Does |
|---|---|---|
| `Yes, avoid it` | A `Heads up:` allergen line is present | Adds that allergen as a rule |
| `Find a swap` | `❌`, `⚠️`, or a `Btw,` line fired | Existing swap flow |
| `Send a photo` | `📷` only | §3.8 — instructions, not a camera |
| `Explain more` | Always | §7 |

Priority order is `Yes, avoid it` / `Send a photo` → `Find a swap` →
`Explain more`, capped at 3, dropping from the middle. `Yes, avoid it` and
`Send a photo` never co-occur.

Fixed labels rather than `Yes, flag nuts`: nothing has to be generated or
truncated per scan, and the button means the same thing every time.

**`Flag` was rejected as a label.** To this audience it reads as *report for
abuse*. The button has to answer the question the line above it asked, in the
same words the user would use: the line says `want me to remember that?`, so the
button says `Yes, avoid it`.

**There is no `No` button, deliberately.** Ignoring is already a complete answer,
and a second button spends the scarcest real estate in the product on the
outcome we don't want. The cost is that `ask-ledger` can't tell "declined" from
"didn't see it" — so **two ignores is a no**: tune `MAX_SOFT` down rather than
backing off and retrying. Without that, the §11 guardrail on flag-offer
acceptance measures tapping, not interest.

`Why?` was considered for `⚠️` and dropped. It existed to signal that a reason
was available — but §4's glosses now put the reason *in the message*, so
`Explain more` is accurate.

`sendButtons` already enforces WhatsApp's real limits — 3 buttons, 20-character
titles. Every label above fits with room to spare.

**The 24-hour session window is not a constraint here**, contrary to the earlier
draft of this document. That window opens when the user messages us, and a scan
*is* a user message, so a verdict reply is always inside it. Interactive buttons
are always available on a verdict.

It matters only for messages we initiate (reminders), which this PRD doesn't
touch. The existing typed commands (`why`, `details`, `swap`) stay working
regardless — they are the fallback when a button send fails, and the path for
anyone who prefers typing.

### 3.8 The states that aren't verdicts

Every user hits these, and the earlier draft designed none of them. They were
listed in the test plan (§10.3) and nowhere else — the test list was longer than
the design.

#### 3.8.1 Waiting — ✅ BUILT

A scan is a lookup plus an evaluation. WhatsApp gives no spinner, no typing
indicator we control, and no delivery signal beyond two grey ticks. For those
seconds the user cannot tell the difference between *working* and *broken*.

**Send one line the moment the image lands, before any work starts:**

```
Got it — reading the label…
```

Rules: fire on receipt, never after; never mention how long; never send a second
one. It is a read receipt with manners, not a progress bar.

**The 8-second follow-up is deliberately NOT built.** It needs a timer racing
the main work, and a cancellation miss would double-message someone on the hot
path — a worse failure than the silence it fixes. The ack already answers the
question people actually have, which is "did that send?", not "how long will
this take?". Revisit only if staging shows a fat tail.

**Ordering risk to watch on staging.** The ack is fire-and-forget while the scan
runs, so in principle a very fast scan could deliver the verdict first and leave
`Got it — reading the label…` arriving after it. In practice every scan pays for
a vision call before anything else, so the ack (one POST) wins by seconds. Worth
one deliberate look on a cached product, which is the fastest path there is.

#### 3.8.2 Couldn't read it — ✅ MOSTLY ALREADY BUILT

**Correction to an earlier draft of this PRD, which said "the earlier draft
designed none of them."** The code did. `rebuild-food.js` already branches five
ways and each one already hands the user a cheaper next action:

| Situation | Existing copy |
|---|---|
| Product known, no ingredient list | `I found *X* but couldn't get its ingredient list` → asks for the **barcode**, the cheaper ask |
| Barcode already tried, still nothing | → asks for the back label |
| Ingredient panel present but illegible | `That's the ingredient panel, but it's too blurry for me to read` |
| Barcode seen, no product match | `I can see a barcode but couldn't match it to a product` |
| Nothing identifiable | `I couldn't make out the product` |

That is better than this PRD credited, and it is already instrumented —
`verdict: 'unresolved'` rows exist precisely so the failure rate is visible.

**Genuinely missing, and left for step 8:** "that's not a food label" and "there
are two packets in frame." `identify.js` has a `kind` enum
(`ingredient_panel | product_front | barcode | prepared_food | unclear`), so a
non-food photo lands in `unclear` and gets the generic line. Splitting it needs
a vision-prompt change, not a copy change, so it does not belong in a copy step.
Two-packets is not detected at all and needs a new enum value.

The remaining gap is **tone**: the existing copy uses 🙏🏾 and "Couldn't read that
one clearly," which is fine but is not the §4 voice. Align it in step 8 with the
rest of the renderer rather than editing the same strings twice.

### 3.9 Cold start

**This is the highest-value section in the PRD.** Everything else improves scans
for people who already stayed. This is where they decide to.

#### 3.9.1 What was wrong

The earlier draft's no-rules state answered the first scan with a shrug:

```
Maggi Masala Noodles
Vegetarian. Has peanuts and milk.
I don't know your rules yet. Tell me what you avoid and I'll make the call next time.
[ Set my rules ]
```

Three failures in four lines. It spends the first impression explaining our own
limitations. It says *has peanuts* to someone who may be allergic and delivers
it as a footnote. And `Set my rules` reads as homework — a vague, open-ended
request made before we've given anything.

#### 3.9.2 The four rules — ✅ PARTLY BUILT

**1. Answer first. Never ask first.** ✅ Already true. The ask rides on the same
message as the verdict (`nextAsk` returns a descriptor the renderer appends), so
the answer is always above the question.

**2. Build the profile from the packet in their hand.** ✅ **BUILT — and it
needed no new module, only a precedence change.**

`rule-add.js` already does exactly what §3.9 describes: a list built from the
scanned ingredients, one tap each, row ids that ARE the rule names, dismissible
in one tap, ledger-backed. It was simply unreachable for a profile-less user,
because the diet picklist returned first.

The old rule was "diet outranks everything — without a diet every verdict is a
disclosure rather than an answer." Still true, but **the add offer satisfies that
premise too**: flagging one ingredient flips `hasProfile` (verified, not
assumed — `effectiveRestrictions` on a peanut-only user returns
`hasProfile: true`), so scan 2 is a real verdict either way. Given both routes
work, ask the better question.

What a first scan asks now:

```
Also spotted wheat, peanut and milk solids. Flag any for future scans?

[ Pick them ]   [ Not right now ]
```

versus what it used to ask:

```
💡 Want more personalized scans?

Tell me your diet and any allergies. Just type it — like
"vegetarian, allergic to peanuts and sesame" — or pick below.

[ Choose your diet ▾ ]
```

**One wording, one pair of buttons — no first-run variant.** A cold-start
variant was written and then reverted: the mechanism is already built and
already learned, so a second string would mean two things to test and two
things for a reader to learn, for a question that is the same question either
way.

**It is one line.** It was two paragraphs, and it rides UNDER a full verdict on
a phone. "I" added nothing, "Want any of these flagged" is the passive of "flag
any", and the blank line spent a whole screen row on punctuation. Pinned by a
test: no newline, 90 characters.

**The picklist is not retired.** It keeps its own ledger key and clock, so it
still fires on a scan with nothing concrete to ask about, and on a later scan
if the contextual ask goes unanswered.

**One new interaction, found by a test rather than by reasoning:** declining the
contextual ask arms the ledger's global cooldown, so the diet picklist does not
immediately take the slot the add offer just vacated. Under the old order that
could not happen. It is the correct behaviour — asking a second question
straight after someone said "not now" is what the cooldown exists to prevent —
and it now has a test.

**3. The second scan must feel different.** ✅ BUILT (2026-08-12, migration
023 + [verdict.js](src/verdict.js)'s `firstHitClause`). The FIRST verdict a
rule actually catches something on, and only that one, names the rule: "Has
egg — and you said no egg." Told apart from every later scan by comparing
`flag_hits` against a baseline captured the moment the rule was confirmed —
see the migration file for the mechanism. Scoped to a single-violation `❌`;
a declared allergy and a `-free` diet category each get their own grammar
("you flagged a peanut allergy" / "you said no gluten") because "and you said
no peanut allergy" reads as its own opposite.

**4. One question per scan, and it stops.** ✅ Already true — `next-ask.js`
precedence returns exactly one descriptor, and `ask-ledger` caps and retires it.

#### 3.9.3 If they type `hi` instead of scanning

Don't onboard. One line, then get out of the way:

```
Send me a photo of any packet and I'll tell you what's in it.
```

Setup can wait for a real packet. An onboarding flow that fires before the user
has a reason to care is a form standing between them and the thing they came
for.

#### 3.9.4 Confirming a rule

Whenever a rule is set — from cold start, from a `Yes, avoid it` tap, or from
typed text — confirm it once, in their words:

```
Got it — no peanuts.
```

This is a load-bearing line, not a pleasantry: it is the first of the three
profile-visibility surfaces in §3.2.1, and the only one that fires at the moment
a mistake is still fresh enough to notice.

---

## 4. Copy rules

**Grammar.** The prefix tells you what kind of line it is:

| Prefix | Meaning |
|---|---|
| *(none)* | This is the reason for the verdict |
| `Btw,` | An aside. Never on a reason, never on an allergen |
| `Heads up:` | Something to actually notice. Allergen line only |

Never two `Btw` lines in one message.

**Bold and italic were proposed as a second tier marker and rejected.** The
argument for them: nutrition and the verdict currently look identical, so
formatting could separate what we're certain of from what we merely noticed. The
argument against, which wins: the prefixes already do that job in words, WhatsApp
formatting renders inconsistently across clients, and a message this short does
not need two systems saying the same thing. `Btw,` and `Heads up:` carry the
tier.

**The `Btw,` tension, recorded so it isn't rediscovered.** §6 spends a page
raising the threshold so this line is rare enough to be news — and then labels it
with the English word for *this doesn't matter*. That is a real contradiction and
it was argued both ways. It stays because `Btw,` is doing a second job the
threshold can't: it marks the line as **not about their rules**, which is the
distinction §9 exists to protect. The risk to watch is the line getting ignored
outright; §11's `Btw,` firing rate is the check.

**Banned words:** suitable, restrictions, dietary preferences, detected, based on
your profile, concerns. Add: sorry, unfortunately, oops — see §3.8.2.

**Say what's wrong, never what's fine.** Silence means it passed. No restating
the user's own rules back at them.

**Glosses explain the ambiguity in words a normal person already knows.** This
is the single most important copy in the PRD: `⚠️ Your call` is asking someone
to make a decision, and they cannot make it if they don't understand what the
question is. Nobody knows what a diglyceride is. That is not a failing on their
part — it's the whole reason they're using this.

Two rules. **Say what the thing IS, in everyday words** (a fat, a shine, a
thickener), **then what's uncertain about it.** And **no chemistry** — not the
E-number's meaning, not "emulsifier", not "derived from glycerol". Twelve words
or fewer.

| Ingredient | Gloss |
|---|---|
| Mono- & diglycerides / E471 | a fat that's sometimes from animals |
| Natural flavours | could be from anything — the label won't say |
| Glycerin / E422 | sometimes from animals, sometimes from plants |
| Lecithin / E322 | usually from soy, but sometimes egg |
| Stearic acid / E570 | sometimes made from animal fat |
| Shellac / E904 | a shine made by insects |
| Rennet | sometimes from a calf's stomach |
| Emulsifier (unspecified) | could come from animals or plants |

The test for every one of these: read it to someone who doesn't cook and doesn't
read labels. If they can tell you what the worry is, it passes.

#### 4.1 What building this actually found — ✅ DONE, and the estimate was wrong

**"~40 ambiguity glosses" was off by roughly 8×. There are five.**

`POSSIBLY_ANIMAL` is the entire `⚠️ Your call` population, and the watchlist
holds exactly five: `emulsifier_471_472`, `l_cysteine`, `vitamin_d3_lanolin`,
`bone_char_sugar`, `ribonucleotides`. All five are now glossed, which was the
mandatory part — a "your call" with nothing to go on is the one thing this
section exists to prevent.

Seven more were glossed beyond the brief. `gelatin`, `carmine`, `shellac`,
`rennet_animal`, `lysozyme`, `beeswax` and `natural_flavors_opaque` are all
`ANIMAL`, so the verdict is certain and no decision is being asked for — but the
INGREDIENT NAME is still opaque, and it lands in the `❌` reason line and in
Explain more's `Why`. "Has carmine" tells a reader nothing; "a red colour made
from crushed insects" tells them everything. 12 glossed in total.

**✅ FIXED (2026-08-12).** Four of §4's own gloss table had no tag at all, so
they were never detected, never glossed, and never produced any verdict:
`glycerin`, `stearic_acid`, `lecithin_unspecified` and `emulsifier_unspecified`
now all exist in `watchlist.js`, tier POSSIBLY_ANIMAL, each glossed. A vegan
scanning a product whose only issue is glycerin now gets `⚠️ Your call`, not a
clean `✅`. `lecithin_unspecified` carries `soy` in its categories so a
soy-allergic user gets `❌` via §3.2.2 while a vegetarian gets `⚠️`.

**Out of scope here, deliberately.** Adding tags changes verdicts — it is not
the data-only, no-behaviour-change step this one is — and it needs its own
tests, its own review of what `vegStatus` each should carry, and a cache bump.
Tracked as its own task. Two of §4's remaining entries were also already
`ANIMAL` rather than ambiguous (`shellac`, `rennet`), and one is `PLANT`
(`natural flavors`), so the original table conflated three different situations.

Failing versions, for contrast — each is real label or dictionary language, and
each leaves the reader exactly where they started:

| Don't | Why it fails |
|---|---|
| `an emulsifier derived from glycerol` | Two words nobody knows explaining a third |
| `E471` | The name of the problem, not the problem |
| `may contain animal-derived fatty acids` | Label-speak; reads as legal boilerplate |
| `could be animal or plant` | True, but never says what the thing *is* |

**The app never expresses an opinion.** An earlier draft had a second `⚠️`
variant — `I'd skip this one` — for an ambiguity landing on a declared allergy.
It's gone: that case is now a plain `❌` (§3.2.2), so there is nothing left for an
opinion to be about. `⚠️ Your call` means we genuinely don't know and the user
does. It never means we know and are hinting.

---

## 5. ⭐ The allergen relevance engine

**This is the only genuinely new logic in the PRD. Everything else is copy and
wiring.**

### 5.1 The question

On a `✅`, we want `Heads up: has pistachios.` But which allergens? Declared ones
are already rules and produce a `❌`, so by definition every allergen reaching
this line is one the user never mentioned. Listing all of them is how the
current message got to nine lines.

"Which allergens does the user care about" decomposes into four gates. **Three
are already built.**

### 5.2 Gate 1 — Scope — ✅ BUILT `src/allergen-relevance.js`

**Every askable allergy category, milk and gluten included:**

```
peanut · tree_nut · sesame · soy · shellfish · dairy_free · gluten_free · eggless
```

**The line is a QUESTION, not a standing warning.** That single fact decides
the scope, and an earlier draft of this section got it wrong by forgetting it.

That draft measured per-product firing rates — milk in 53.8% of Indian packaged
products, wheat in 46.8% — concluded the line would become wallpaper, and cut
both. **That is the right analysis for a permanent warning and the wrong one for
an ask.** Answer yes and it becomes a rule, so every future scan gets a hard `❌`.
Answer no, or ignore it twice, and `ask-ledger.js` retires the key permanently.
The user never sees it again either way.

So the number that matters is per-user-lifetime, not per-product. Simulated over
400 users × 40 scans against the real product sample, one ask per turn:

| User behaviour | Asks over 40 scans | In first 10 scans | In last 10 |
|---|---|---|---|
| declines | 5.9 | 3.5 | **0.2** |
| "not now" | 10.8 | 4.1 | 1.3 |
| ignores everything | 15.5 | 5.8 | 2.1 |

It decays to nothing on its own. Cutting dairy and gluten would have removed the
two most common questions in the product to solve a problem the cadence
machinery already solves.

#### 5.2.1 The ask is per CATEGORY, never per ingredient

`milk_solids`, `whey_casein`, `lactose` and `ghee_butter_cream` are four tags
and **one** question. Keyed on the tag, a user gets asked about milk solids,
then whey, then lactose across three scans — which is exactly the "repeat asks
for the same ingredient" failure §11 lists as a guardrail.

`askCategoryFor(tagId)` maps a tag to the category to ask about, and
`relevantAskCategories()` dedupes. It accepts a raw tag id or a subject tag,
because callers sit on both sides of `subjectTag()` — otherwise "may contain
peanuts" and a direct peanut hit become two asks.

The category is also the only thing an ask can turn into: a rule is held at
category level, so that is what the question has to be about.

### 5.3 Gate 2 — Relevance — ✅ BUILT

Is this worth spending an ask on, in THIS product? Peanuts in peanut butter are
not. Peanuts in Maggi noodles are.

**Built inverted.** It lists categories where an allergen is EXPECTED and
suppresses those; everything not listed shows.

Why inverted is the safety-critical detail: **a missing or unrecognised category
means the allergen shows.** OFF has no `categories_tags` at all on ~1 in 9 real
products. An expected-pairs list fails toward showing; a surprising-pairs list
would fail toward silence. On an allergen line, silence is the failure that hurts
someone. That property has its own test and must not be traded for a lower rate.

Accepted cost: we will occasionally ask about peanuts in a peanut butter whose
category tag is missing. Mildly redundant, never dangerous.

Expect modest suppression. OFF's Indian categories are shallow — the sample's
most common values are `en:snacks`, `en:plant-based-foods`, `en:Namkeen`, none
of which a table can reason about. This gate earns its place on the cases that
would make the app look stupid, not on the firing rate.

```js
askCategoryFor(tagId) -> categoryId | null            // pure, no I/O
isSurprisingAllergen(tagId, categoryTags) -> boolean
relevantAskCategories(allergens, categoryTags) -> categoryId[]
```

Ships dark — nothing imports it until step 9, so no user-visible change and no
cache bump.

#### 5.3.1 Watch the front-loading

The simulation's one uncomfortable number: a user who never answers sees an ask
on ~58% of their first ten scans. The tail is fine; the opening is heavy, and
cold start (§3.9) is asking its own question in the same window.

`next-ask.js` precedence already guarantees one ask per turn, so they queue
rather than collide. But an IGNORED ask records no outcome, so it arms no
cooldown — which is why the ignore row is the worst of the three. **Treating two
ignores as a soft decline** (§3.7) closes that gap and is the cheapest available
fix if the opening proves too heavy in staging.

### 5.4 Gate 3 — Cadence — ✅ BUILT

Everything needed already exists in `ask-ledger.js`:

| Need | Existing primitive |
|---|---|
| Have we asked before? | `canAsk(ledger, key, appearances)` |
| Record that we asked | `recordShown(ledger, key, appearances)` |
| They said yes / no / ignored | `recordOutcome(ledger, key, outcome)` |
| Back off after repeats | `BACKOFF_APPEARANCES`, `MAX_SOFT`, `COOLDOWN_SCANS` |
| Stop asking entirely | `stopAsking(ledger)` |
| How often has this come up | `incrementFlagHits` / `appearancesForCategory` |
| Never two asks in one turn | `next-ask.js` precedence |

The "ask once per ingredient, then stop" rule this PRD depends on is not new
work. It is `canAsk` with the allergen tag as the key.

**No work beyond passing the right key.**

### 5.5 Gate 4 — Priority — ✅ BUILT

`ALLERGY_PRIORITY` in `ask-queue.js` (`peanut, tree_nut, sesame, soy, shellfish`)
and `highestPriority()`. When several allergens qualify, this already picks.

**No work.**

### 5.6 Net

One new pure function and one hand-written table. The rest is calling machinery
that already exists with an allergen key instead of a category key.

---

## 6. The `Btw,` bar

**The threshold is whatever makes the sentence literally true.** Not a multiple
of the HIGH bar — that was the earlier draft's proposal and the backtest killed
it (§10.0.1).

| Nutrient | Line | Fires at | Rate |
|---|---|---|---|
| sugars | `Over half of this is sugar.` | ≥ 50 g/100g | 3.2% |
| satfat | `A third of this is fat.` | ≥ 33 g/100g | 0.8% |
| sodium | `100g of this is half your salt for the day.` | ≥ 2.5 g salt/100g (`sodium × 2.5`) | 7.0% |
| | **any of the three** | | **10.9%** |

Measured on 599 real Indian products from OpenFoodFacts. Comfortably under
§11's 15% guardrail, with room for the data to be worse than the sample.

### 6.1 The footnote shares the slot (2026-08-12)

`Btw,` is **one slot with two possible fillers**, ranked. Nutrition first; if
no nutrition line fired, the ingredient footnote — `Btw, this has a color
additive — Red 40.`

Red 40 and the other FOOTNOTE-tier tags used to own a line of their own
(`🧾 Worth knowing: Red 40 (color additive)`). §3.5 cut it: a fifth glyph and a
permanent extra row for trivia, firing even on a `❌` the reader had already
been told to put down. For a few hours it had no surface at all, which was
worse — the tier still computed and nothing rendered.

Riding the aside slot is the right home because it inherits the slot's rules
for free: **`✅` and cold start only, never on a `❌` or a `⚠️`** — precisely the
misfire that got the old line cut — and one slot means it can never stack with
the sugar line into a nutrition panel.

**Nutrition outranks it.** "over half of this is sugar" is the more
consequential fact and the rarer one; a color or preservative is on most of the
aisle. Ranking additives first would make the aside wallpaper and bury the line
people act on.

**Measured** on the 345 products of the backtest sample with a usable
ingredient list: the aside fires on **43.8%** of them — nutrition 15.9%,
footnote 27.8%. Higher than the nutrition line alone, and worth watching in
§11: it is a `✅`-only line, so it never competes with a safety call, but if it
reads as wallpaper the lever is `FOOTNOTE_ASIDE_ORDER`, not the copy.

Four things the real data forced, none of which the old line had to handle
because a transcription can get away with what a sentence cannot:

| Found | Fix |
|---|---|
| `Btw, this has REFINED PALM OIL.` — 19 of 345 products print full caps | Soften an all-caps name to title case, with an allowlist so `INS 471`, `BHA` and `E322` survive |
| A 140-character batch-code legend sitting in the ingredients panel rendered verbatim | Reject anything that isn't shaped like an ingredient name (>50 chars or >6 words); fall through to the next group |
| `this has Edible Vegetable Oil.` — 30 products list palm oil under a name that never says "palm" | `footnoteLabel` on the tag: `this has palm oil, listed as "Edible Vegetable Oil".` Names the thing AND keeps the packet's words, so the line stays checkable |
| `a color additive — Colours` — three products list the additive class as the ingredient | Drop a name that is just the group word (British spellings folded) |

**Why derive the bar from the sentence.** The 2× proposal had the copy and the
threshold drifting apart: at 2× the satfat bar is 10 g/100g, and the line says
"a third of this is fat" — the message would have been **false** on most scans
that triggered it. Deriving the number from the claim makes that impossible by
construction. It also removes a tuning knob nobody could defend: "2×" was a
guess, "over half" is a fact about the packet.

Existing HIGH thresholds stay exactly where they are, for `renderClaims` and
`The numbers` in Explain more. This is a separate, much higher bar layered on
top — HIGH means "high," which most packaged food clears; this line means
"surprising," which is a different question.

### 6.1 Phrasing, per nutrient

Nothing here may depend on serving size. `nutrition-claims.js` already documents
that OFF serving sizes are unreliable (the live Oreo record says 3g), so any
"three bags of chips in this pack" phrasing inherits that unreliability and must
not ship. Everything below derives from per-100g alone.

| Nutrient | Line | Basis |
|---|---|---|
| sugars | `Over half of this is sugar.` | Share of the product |
| satfat | `A third of this is fat.` | Share of the product |
| sodium | `100g of this is half your salt for the day.` | Share of the daily limit |

**Sugar and fat work as a share of the product; salt doesn't.** Salt is harmful
in small quantities, so its share is always a small number — 2.8 g/100g renders
as "2.8% salt", which lands as nothing at all.

**Salt is a share of the daily limit instead.** The WHO recommends under 5 g of
salt a day, which is the most widely cited nutrition figure in existence and is
what FSSAI's own reference values are built against. It needs no pack size, no
food knowledge, and no comparison object.

A food benchmark was considered and rejected. "Saltier than crisps" fails twice:
*crisps* is British and reads as nothing to this audience, and fixing it to
*chips* makes it circular — bhujia and chips are the same category, so the
comparison says only that a salty snack is salty. The daily limit has neither
problem, and unlike a snack it's a number someone can actually act on.

Bands, so the line never claims precision it doesn't have:

| Salt per 100g | Share of a 5 g day | Line |
|---|---|---|
| 2.25–3.75 g | ~½ | `100g of this is about half your salt for the day.` |
| 3.75–6.25 g | ~1 | `100g of this is a whole day's salt.` |
| 6.25 g+ | 1½+ | `100g of this is more than a day's salt.` |

The `100g` is deliberate and must not be softened to "a handful" or "a small
bowl." 100 g is the basis printed on the label, so the reader can check it —
which is the property that makes this line trustworthy rather than preachy, and
it's the same reason `nutrition-claims.js` already reports figures per 100 g.

Sodium is stored as sodium; the salt figure is `sodium × 2.5`, the conversion
`saltFromSodium` already does.

Fallback for a drink, where 100 g of it is not a meaningful thing to picture:
`This is seriously salty.` Plain, no number, figure one tap away under Explain
more. A vague true sentence beats a precise misleading one.

### 6.2 Follow-ons

The **claim-contradiction** detector (a "high protein" bar with more sugar than a
Snickers) is a stronger version of this line and needs no new data — just the
front-of-pack text already fetched, plus a ~30-entry keyword table mapping a
claim to the nutrient it implies. Recommended as a fast follow, not v1.

Category-relative comparison ("more sugar than most cereals") needs median values
per category from an OFF data dump. Deferred.

---

## 7. Explain more

This is a **second message**, sent only after the user taps the button. It costs
nothing on the scans where nobody taps, which is most of them.

**It is not a screen.** An earlier draft called it one and concluded "length is
not a constraint here." Both are wrong. This is another grey bubble in the same
thread: a long one pushes the verdict off-screen, cannot be scrolled on its own,
and cannot be reopened without scrolling back up past it. The whole design rests
on *the depth is one tap away* — if the tap lands on a wall of text, the cut
content is not one tap away, it's gone.

### 7.1 Structure

**One recap line, then at most two sections.**

```
Britannia Good Day — better skip this

*Why*
Egg solids: dried egg, powdered. It's in there for
texture, not taste, which is why it doesn't taste eggy.

*The sugar*
Over half of this is sugar. In every 100g there's about
15 teaspoons.

Food is called high in sugar at 5 teaspoons per 100g.
This has about three times that.
```

**The recap line** is the product name and the call, on one line. By the time
this arrives the verdict may have scrolled away, so this is the one repetition
worth paying for. It is a line, not a section.

**`Why`** — what we found **and** what it means, in the same sentence. These
were two separate sections in an earlier draft (`What I found`, then `What that
means`) and merging them is deliberate:

- Repeating `Has egg.` at the top wastes the screen. They read it two seconds
  ago and tapped a button *because* they wanted more than that.
- Nobody speaks in two sections. Real speech is "it's got egg solids — that's
  just dried egg." Split apart, the reader has to match each explanation back to
  the thing it explains.

**`The sugar` / `The salt`** — named after the actual nutrient, not headed
`Health`. A filing label carries no information, and `Health` invites the
wellness-app tone §9 exists to prevent. Naming the nutrient keeps the sentence on
the packet and off the person (§7.2).

Omitted when nothing fired. Most scans will have no second section at all.

##### One quantity, one unit (2026-08-12)

The version this replaced was three true sentences that meant nothing:

> Over half of this is sugar. That's about 15 teaspoons in every 100g.
> High starts at 21g per 100g; this is 58g.

1. **It states one quantity three times in three systems** — a share, a kitchen
   measure, a lab figure. The reader has to reconcile them before they learn
   anything, and reconciling them is arithmetic.
2. **`100g` appears twice and means nothing alone.** Nobody knows what 100g of a
   biscuit is. It cannot be dropped (per-100g is the only basis OFF reports
   reliably) but it can be said once.
3. **The bar and the amount were in different units.** `15 teaspoons` against
   `high starts at 21g` is not a comparison anyone can do in their head — it is
   two facts sitting next to each other. Putting both in teaspoons is the whole
   fix, and it is why the multiple is spelled in words (`about three times
   that`) rather than printed as `2.8×`.

So each nutrient gets its own shape, because what makes each understandable
differs:

| | Kitchen unit | The comparison |
|---|---|---|
| sugar | teaspoons (4 g each) | the HIGH bar, also in teaspoons, then the multiple |
| salt | none given | `The usual advice is under 1 teaspoon of salt a day, counting everything you eat.` The aside already says "a whole day's salt", which is the better unit — and a teaspoon figure **contradicted** it at the edges (6.75 g of salt is "more than a day's salt" *and* "about 1 teaspoon", one sentence apart) |
| fat | none exists | the multiple alone, plus one line naming what saturated fat *is* — the aside says "fat" and the bar says "saturated fat", and the gap between them is where trust goes |

**No daily running total.** Both the sugar and salt sections used to close on
"chai, mithai and biscuits already add up across a day". That is the
running-total framing §9 rules out, and the teaspoon comparison already does the
explaining. The one context line that survives is on saturated fat, because
"where is all this fat coming from" is a real question with a specific answer —
and it stays on the food, never the reader's body (§7.2).

#### 7.1.1 Explain only what needs explaining

The two parts scale differently, and this is the rule that keeps the message
short.

**Findings scale fine** — one line each, the thing that drove the verdict first.
The evaluator already returns every hard hit rather than just the first
([verdict-eval.js:305](src/verdict-eval.js:305)), which was a deliberate change
for exactly this.

**Glosses don't.** Four explanations is four paragraphs, and that's the wall of
text this design exists to avoid. So a gloss is gated on **unfamiliarity, not on
count**: nobody needs egg explained; everybody needs mono- & diglycerides
explained.

**Cap: two glosses.** If everything found is a household word, there is no gloss
at all and the `Why` section is one short line. Don't pad it.

```
Bikaji Bhujia — better skip this

*Why*
Peanut oil, and you're allergic.
Also mono- & diglycerides: a fat that's sometimes from
animals, and the label won't say which.
May contain sesame.

*The salt*
100g of this is half your salt for the day.
```

Three findings, one gloss. Peanuts and sesame are household words, and the first
line already says why the peanut matters.

**The gate is already built.** §4's gloss table *is* the list of what needs
explaining. If an ingredient has a gloss, it gets one; if not, it doesn't. There
is nothing new to author and no second opinion to maintain.

#### 7.1.3 The two states that had no answer — decided 2026-08-12

**On a clean `✅`: name the rules it passed.**

```
Amul Butter Cookies — you're good

*Why*
Nothing here breaks vegetarian, and no peanuts.
```

This is the §2 sin — restating the user's own settings — and it is correct
here for the same reason it was wrong there. §2 objects to spending the
*verdict line* on the least surprising fact. This is not the verdict line: the
user tapped a button asking what was checked, so answering that question is the
whole job. It is also the §3.2.1 profile-visibility surface, which is where
someone notices "no onion" is wrong.

**On `📷`: say what we have, and where it came from.**

```
Mountain Dew

*What I could check*
I have an ingredient list from an online database — not from
your packet, and recipes change.

*What that list says*
Carbonated water, sugar, citric acid…

Send a photo of the ingredients and I'll check properly.
```

The provenance line is not a disclaimer, it is the point. Showing a database
record without saying so presents it as if we read their packet — the exact
thing the `📷` state exists to be honest about. The ask repeats at the bottom
because it is still the only thing that gets them a real answer.

#### 7.1.2 What is deliberately not here

No ingredient list, no `What I checked against` section, no thresholds table, no
buttons. Each was in an earlier draft and each is cut for the same reason: this
message exists to *explain*, and a data dump is not an explanation. A user who
wants the full list can ask for it; that's a separate ask with a separate answer.

Profile visibility loses a surface here. It still has the two in §3.2.1 — the
confirmation when a rule is set, and typed `my rules` — and those are the ones
that fire when a mistake is fresh.

### 7.2 The nutrient section is facts, never advice

The moment the app says a product is mostly sugar, "says who" is a fair
question — so the section names the amount and the bar in the same breath and
**in the same unit**: `Food is called high in sugar at 5 teaspoons per 100g.
This has about three times that.` That's what separates this from a wellness app
with opinions, and it's why the threshold is inline rather than in a sources
footer nobody reads.

`nutrition-claims.js` already documents the provenance in comments — FSSAI's
Indian Nutrition Rating reference values and the UK FSA front-of-pack cutoffs,
stricter of the two per nutrient. Attribute in one short clause when it fits.

**The sentence stays on the packet, never on the person:**

| Allowed | Not allowed |
|---|---|
| `A quarter of this is sugar.` | `You should cut down on sugar.` |
| `100g of this is half your salt for the day.` | `Not a great choice.` |

The first column describes the food. The second describes the reader. §9 and §11
both depend on that line holding.

### 7.3 The button

`Explain more` appears on every state (§3.7) and is the **only** button that
always does — `Yes, avoid it` needs an allergen, `Find a swap` needs a problem.
That makes it the one permanent affordance in the product, so four things about
it are load-bearing:

**1. Its id is the typed command.** A tap sends text back into the thread, so the
button id must be `why` — the command that already exists — not a new string.
One door into the room, per the id-is-the-name convention in `CLAUDE.md`. The
visible title can differ; the id cannot.

**2. It has to know which scan.** WhatsApp buttons stay tappable forever. Someone
scrolls up three weeks and taps this on an old scan, and today that tap gets
answered against whatever the app thinks is current — a different product,
silently. Carry the product in the id (`why:<barcode>`) and answer the scan they
actually tapped. If `why-snapshot.js` can't support that, the fallback is to
answer the latest scan but **name it**, so a wrong match is visible instead of
silent.

**3. It never drops.** §3.7's priority caps at 3 and drops from the middle, so
this one always survives. Stated here so it isn't left as a side effect.

**4. It has to survive its own failure.** `sendButtons` falls back to plain text
on any API error, and then there is no button at all. The typed `why` / `details`
commands therefore stay alive permanently, and the fallback text should say so:
`Reply "why" for more.`

### 7.4 Not a second verdict

This explains the call that was already made. It never introduces a new one,
never contradicts the message, and never adds a concern the message didn't
mention. `explainIngredients` already reuses the evaluator's own
restriction-matching for exactly this reason — so "why" can't disagree with the
verdict it's explaining. That property must survive the rewrite.

**Allergy warnings are the exception, and they are not negotiable.**

A `⚠️` cross-contamination line — "may contain peanuts", "may contain milk" —
shows to **everyone**, always. The only thing that removes it is that user
telling us they don't have that allergy. It is not gated on relevance, not gated
on cadence, and not tidied away for being redundant.

This was argued the other way during review — that an undeclared allergen is
noise, and §5's `Heads up:` line covers it anyway — and that argument is
rejected. The failure modes are not comparable. Showing a warning to someone who
doesn't need it costs a line. Hiding one costs a hospital visit. There is no
version of this app where the second is an acceptable price for a shorter
screen. `P1-13` got this right the first time; it stands.

The permission model already enforces the "unless they said no" half correctly:
`canUnflag` ([profiles.js:115](src/profiles.js:115)) only lets a user switch off
a rule **they set themselves**, so someone who never declared a peanut allergy
cannot turn peanut warnings off, by accident or otherwise. Don't add a second
copy of that predicate, and don't loosen it.

#### 7.4.1 The bug this described no longer has code to have it

`ingredientLine` doesn't exist any more — the whole ingredient-list surface it
rendered was cut in the §3.5/§7 rewrite (no ingredient list anywhere, ever;
"why" explains, it doesn't enumerate). The marker precedence this section was
protecting survives as a rule, not a render order: `isAllergyRestriction`
([verdict-eval.js:88](src/verdict-eval.js:88)) makes an allergy hit a `❌`
before any `⚠️`/cross-contamination line is even reachable, so the failure
mode this section traced (a `⚠️` reading as boilerplate under a `❌` that
contradicts it) can't recur — there's no `⚠️` on that path any more, full stop.

Trace a user who declared a peanut allergy, scanning a packet marked "may contain
peanuts". `promoteToCategoryRule` makes it a hard hit, so the message correctly
says `❌ Better skip this`. Explain more then renders:

```
⚠️ May Contain Peanuts — shared-facility warning, always shown
```

**"Always shown" means *this is routine, everybody gets this*.** For the one
reader it could actually hurt, the most important line on the screen is dressed
as boilerplate — and it contradicts the ❌ they were just given.

It must read:

```
❌ May Contain Peanuts — Peanut allergy
```

The fix is the order of two lines: check `violates` first, then `overridden`,
then `alwaysWarn`. Nothing else changes — every user who sees a `⚠️` today still
sees it. `rankIngredient` directly below already sorts violations above cautions,
so the render is currently disagreeing with its own sort order.

Ships on its own, ahead of everything else in this PRD. No cache bump, no
dependency, pure logic.

**Tests** (`tests/verdict.test.js`, near the existing block at line 367):

- declared peanut allergy + "may contain peanuts" → `❌`, names the allergy —
  **fails today**
- no peanut rule + "may contain peanuts" → still `⚠️`, unchanged
- direct violation still `❌`, override still `✅`
- markers and `rankIngredient` agree

`tests/cross-contamination-nuts.test.js` is where P1-13's current behaviour is
recorded. Read it before touching this; the second test above must keep passing.

---

## 8. Where Claude is and isn't used

**Not** for the message. The three lines are safety copy: they must be identical
every time, a rewrite adds seconds and cost to every scan, and drift on the one
line that must never drift is the worst failure available.

**Yes** for:
- The `Explain more` body — long, forgiving, one tap
- Drafting the ~40 ambiguity glosses and the ~30 claim keywords, **once,
  offline, into the dictionary**, reviewed and approved before shipping

Detection stays a lookup table. A table can be diffed and tested; a model can't.

---

## 9. Explicitly not in scope

- Changing `evaluateVerdict`'s judgment, **with one exception**: an unconfirmed
  allergen now decides `❌` instead of `⚠️` (§3.2.2). Tier 1 is otherwise
  untouched.
- Any per-scan model call for message copy.
- Serving-size-based comparisons — the data doesn't support them.
- Category-median nutrition comparison — deferred, needs an OFF dump.
- A user-settable "avoid high salt / sugar" rule type. Considered and rejected —
  nutrition stays advisory, never a verdict. Consequence to watch: the `Btw,`
  line is the only place nutrition can surface, so future requests to say more
  about nutrition will all push on that one line. Hold the sentence-derived bar (§6).

---

## 10. Rollout

### 10.0 Backtest first — before any code

**Two hours of work that removes most of the risk in this document, and the
earlier draft skipped it.**

Two numbers in this PRD are guesses: how often the §5.3 allergen gate fires, and
how often the §6 nutrition bar fires. §11 sets failure thresholds on both (~25%
and ~15%) — but nobody has measured the current rate, so those thresholds are
guesses about guesses, and we'd only find out we were wrong after shipping to
everyone at once (§10.4).

We don't have to wait. `logScanHistory` already holds real scans with real
products. Replay them offline:

```
for each historical scan:
  → run isSurprisingAllergen() against its allergens + categoryTags
  → run the 2× nutrition bar against its per-100g values
  → count how many scans would show each line
```

Ship-gate: if the allergen line fires on more than 25% or the nutrition line on
more than 15% of real scans, **the table or the threshold is wrong and gets
fixed before the renderer is written.** Also read the 30 highest-firing products
by hand — that's how missing `EXPECTED` entries surface, and it's much cheaper
than finding them in production.

This is a throwaway script, not a shipped artefact. It doesn't need to be pretty
and it doesn't need to be committed.

#### 10.0.1 Results — run 2026-08-12 ✅ DONE

**Sample:** 599 real Indian packaged products from the OpenFoodFacts API.

`scan_history` (migration 006) turned out to be the wrong source: it stores
`product_name`, `upc`, `flagged_tags`, `verdict` and `profile_snapshot` — **no
`categories_tags` and no `nutriments`**, which are the two fields both gates
need. Sampling OFF directly answers the same question (how often does each line
fire on real Indian packaged food) with no credentials and no DB access. If a
user-population figure is ever wanted, the upgrade is to read `upc` out of
`scan_history` and re-fetch those specific products from OFF.

**Both gates failed as specified. Both are now fixed.**

**1. The 2× nutrition bar was roughly double its own guardrail.**

| Bar | Fires on | vs 15% guardrail |
|---|---|---|
| 1× (existing HIGH) | 43.7% | fail |
| 2× *(as proposed)* | **29.4%** | **fail** |
| 3× | 14.2% | ok |
| Sentence-derived *(adopted)* | **10.9%** | **ok** |

Per-nutrient at 2×: sugar 4.5%, salt 8.3%, **satfat 20.5%**. Saturated fat alone
blew the guardrail — Indian packaged snacks are fried in palm oil, and a 10 g
satfat bar catches most of the category. A uniform multiplier could never have
worked, because the three nutrients are not distributed alike. See §6 for the
replacement.

**2. The allergen gate scraped through, which is not a pass.**

24.9% against a 25% guardrail — a coin flip, not a margin. Two structural
reasons, both worth knowing before §5.3 is built:

- **10.9% of products carry no `categories_tags` at all.** Those always show, by
  design (fail toward showing). That is a hard floor the table cannot get under.
- **OFF's Indian categories are shallow.** Real values are `en:snacks`,
  `en:plant-based-foods`, `en:Namkeen` — too generic to match an `EXPECTED`
  entry. The inverted table suppresses less here than the PRD assumed, because
  the data it keys on is thinner than the PRD assumed.

Accept it and watch the metric, or deepen the table against Indian categories
specifically. **Do not** solve it by failing toward silence.

**3. Two bugs the run caught, which would otherwise have shipped:**

- `allergens_tags` contains the literal value `en:none` on some products. Passed
  straight through, that renders `Heads up: contains none.`
- OFF reports allergens the app does not track — `mustard`,
  `sulphur-dioxide-and-sulphites`. Both would have produced heads-up lines for
  concerns with no rule behind them.

**The gate must filter to app-tracked allergens before anything else**, and that
filter needs its own test. Neither bug is visible by reading the code; both took
about ninety seconds to find by running it.

### 10.1 Order

1. **The allergy-is-never-`⚠️` change** (§3.2.2) — engine change, own tests,
   cache bump. Safety, and it removes a whole verdict state.
2. **The `⚠️` precedence fix** (§7.4.1) — a declared allergy currently renders
   as a routine notice in Explain more. Pure logic, no cache bump, no
   dependency on anything else here. Ships first because it's a safety bug.
3. ~~**Backtest** (§10.0)~~ — ✅ **DONE 2026-08-12**, results in §10.0.1. Killed the 2× bar, resized both gates, found two bugs.
4. **Allergen relevance gate** (§5.3) — new file, pure, no call sites touched.
   Ships dark. Nothing changes for users.
5. ~~**Glosses into the watchlist** (§4)~~ — ✅ **DONE**. 12 glossed, not ~40 (§4.1).
   Data only, unread until the renderer uses them. Found 4 ingredients in §4's
   own table with no tag at all — separate task, see §4.1.
6. ~~**Waiting + failure states** (§3.8)~~ — ✅ **DONE**. Ack built; the four
   read-failure messages turned out to already exist and are better than this
   PRD credited (§3.8.2). Tone alignment folded into step 8.
7. ~~**Cold start** (§3.9)~~ — ✅ **MOSTLY DONE**. Rules 1, 2 and 4 built; rule 3
   (the "and you said no egg" line) is renderer work and moves to step 8.
8. **Renderer rewrite** — the visible change. Everything above must be in first.
9. **Call-site wiring** in `rebuild-food.js`.

Steps 1, 2 and 4–7 are independently shippable to prod ahead of the rest, and
should be, so the risky step is small.

**If only one thing ships, it's step 7.** Everything else improves scans for
people who already stayed; cold start decides whether they do.

### 10.1.1 The steps, concretely

Each step below is one PR. Every one lists the files it touches, what it does,
what proves it works, and whether it needs a cache bump. **A step that says "no
cache bump" must not touch the shape of anything stored by `verdict-cache.js`.**

---

**Step 1 — Allergy is never `⚠️`** · §3.2.2 · 🔴 cache bump

| | |
|---|---|
| Files | `src/verdict-eval.js`, `src/verdict-cache.js`, `tests/verdict-eval.test.js` |
| Change | In `isUncertainOnly` ([verdict-eval.js:75](src/verdict-eval.js:75)), a model-sourced `TIERS.ALLERGY` tag currently returns `true` (→ `⚠️`). It must not route to `uncertainHit` when the matched restriction is an allergy — it becomes a hard hit. |
| Careful | Don't invert `isUncertainOnly` wholesale; it also gates footnotes and veg calls. Gate at the **call site** in `evaluateWithProfile` ([verdict-eval.js:295](src/verdict-eval.js:295)): if the restriction is an allergy, skip the uncertain branch and push a hard hit. |
| Tests | model-sourced peanut tag + declared peanut allergy → `not_safe`; same tag + **no** peanut rule → unchanged; model-sourced *non*-allergen + low confidence → still `⚠️`; dictionary-sourced allergen → still `not_safe` (regression). |
| Cache | `CACHE_SCHEMA_VERSION` `v6` → `v7`, **in this same commit**. Old entries hold the pre-fix `⚠️` for up to 90 days otherwise — the exact failure the v5→v6 comment already documents. |

---

**Step 2 — `⚠️`/`❌` precedence in the ingredient list** · §7.4.1 · no cache bump

| | |
|---|---|
| Files | `src/verdict.js`, `tests/verdict.test.js` |
| Change | Reorder `ingredientLine` ([verdict.js:736](src/verdict.js:736)) to `violates` → `overridden` → `alwaysWarn` → `·`. Four lines moved, nothing else. |
| Tests | declared peanut allergy + "may contain peanuts" → `❌`, names the allergy (**fails today**); no peanut rule + same → still `⚠️`; direct violation `❌`, override `✅`; markers agree with `rankIngredient`. |
| Careful | `tests/cross-contamination-nuts.test.js` records the current behaviour. Read it first — the second test above must keep passing. |

---

**Step 3 — Backtest** · §10.0 · no code shipped

Throwaway script, not committed. Read `logScanHistory` rows, run the proposed
`isSurprisingAllergen` and the 2× nutrition bar over each, count firing rates.
**Gate:** allergen line ≤25%, nutrition line ≤15%. Read the 30 highest-firing
products by hand to find missing `EXPECTED` entries. If either rate is over,
fix the table or the threshold before step 4.

---

**Step 4 — Allergen relevance gate** · §5.3 · no cache bump *(ships dark)*

| | |
|---|---|
| Files | new `src/allergen-relevance.js`, `tests/allergen-relevance.test.js` |
| Change | `isSurprisingAllergen(tagId, categoryTags) -> boolean` plus the ~30-entry `EXPECTED` table. Pure, no I/O, no imports beyond the table. |
| Tests | milk + `en:cheeses` → false; milk + `en:crisps` → true; **missing/empty `categoryTags` → true** (fails toward showing — this is the safety-critical case); unknown category → true. |
| Careful | Nothing imports it yet. Do not wire it up in this PR. |

---

**Step 5 — Glosses into the watchlist** · §4 · no cache bump *(data only)*

| | |
|---|---|
| Files | `src/watchlist.js`, `tests/watchlist.test.js` |
| Change | Add a `gloss` field to the ~40 ambiguity tags. Drafted by Claude offline, **reviewed by a human before commit** (§8) — this is copy that ships verbatim. |
| Tests | every tag whose `vegStatus` is `POSSIBLY_ANIMAL` has a gloss; no gloss exceeds 12 words; no gloss contains a banned word (`emulsifier`, `derived`, an E-number). |
| Careful | Nothing reads `gloss` until step 8. Adding the field alone changes no output. |

---

**Step 6 — Waiting + failure states** · §3.8 · no cache bump

| | |
|---|---|
| Files | `src/rebuild-food.js`, `src/prompts.js` |
| Change | Send `Got it — reading the label…` on image receipt, before the OFF lookup starts. Add the four `📷` failure messages, each with its own next step. Copy lives in `prompts.js` like everything else. |
| Tests | live only — deploy to staging and send a blurry photo, a photo of a chair, and two packets in frame. |
| Careful | The waiting line fires **on receipt**, not after the lookup, or it defeats its own purpose. Never send it twice. The 8-second follow-up needs a timer that a fast scan cancels. |

---

**Step 7 — Cold start** · §3.9 · no cache bump

| | |
|---|---|
| Files | `src/rebuild-food.js`, `src/onboarding.js`, `src/pending.js`, `src/ask-ledger.js` |
| Change | When `!profile.hasProfile`: answer the scan with facts, then offer the contextual ask built from the parsed ingredients, ranked by `ALLERGY_PRIORITY`. Add the confirmation line. Add the `hi`-with-no-scan reply. |
| Pending | The ask needs a new `need` value — add it to the shape in `pending.js` **and** to `ALLOWED_JOURNEYS` if it introduces a journey. `serializePending` refuses unknown values, so a miss here is a silent no-op. |
| Tests | `tests/pending.test.js` for the new `need` round-tripping and rejecting corruption. The sequence itself is live-only. |
| Careful | Walk it end to end **on a phone number with no history**, every time it changes. The bug here lives in the sequence, not in any single message. |

---

**Step 8 — Renderer rewrite** · §3, §6, §7 · 🔴 cache bump

| | |
|---|---|
| Files | `src/verdict.js`, `src/nutrition-claims.js`, `src/prompts.js`, `tests/verdict.test.js` |
| Change | `renderVerdict` ([verdict.js:445](src/verdict.js:445)) → the four fixed sentences, the `Btw,`/`Heads up:` lines, the 200-character ceiling. `renderWhyExplanation` ([verdict.js:755](src/verdict.js:755)) → the recap line + `Why` + the nutrient section. Raise the `Btw,` bar to 2× HIGH in `nutrition-claims.js`. |
| Tests | one per state; the 200-char ceiling drops the `Btw,` line and **never** an allergen line; a 60-char product name truncates on a word boundary; `Heads up:` fact present on `❌` with the question absent. |
| ✅ Carried debt — PAID | Step 1 shipped a known overstatement. A model-guessed allergen now renders `🚫 Contains: groundnut extract.` — flat assertion — when the dictionary never confirmed it. The verdict is right; the sentence claims more than we know. **This step is where it gets fixed:** when the deciding tag is `source === 'model'`, the reason line must hedge — `Might have peanuts, and you're allergic.` (§3.1). Accepted deliberately on 2026-08-12 rather than patching the old renderer twice. **Paid the same day:** `violations[].source` now reaches the renderer, which says `Might have` for a model guess and `Contains` for a dictionary match. Cache v7 → v8. |
| Cache | Bump again if `categoryTags` now has to reach the renderer. Verify the bump landed in the merge commit — this has been missed twice (cf4cf1f). |

---

**Step 9 — Call-site wiring** · no cache bump

| | |
|---|---|
| Files | `src/rebuild-food.js` |
| Change | Pass `categoryTags` through to the renderer; wire `isSurprisingAllergen` and the ask-ledger key into the `Heads up:` path. Four `renderVerdict` call sites exist (lines 295, 985, 1260 and the prepared-food path) — **update all four**, they drift otherwise. |
| Tests | live, using the §10.3 test set. |

### 10.2 The cache is the trap

`verdict-cache.js` stores the *evaluation*, not the rendered message, so copy
changes alone need no invalidation. But §5.3 requires `categoryTags` to reach
the renderer, and §6 changes which claims produce a line. **Any new field the
verdict path depends on means a cache-version bump.**

This has bitten twice already — the v2→v3 bump for `categoriesTags`, and a
version bump that "never actually landed in the merge commit" (cf4cf1f). Bump
it deliberately, in the same commit as the field, and verify it landed.

### 10.3 Staging

Staging has its own KV and its own Supabase, so a schema or cache change must be
applied in both SQL editors. Live behaviour is only testable by deploying and
messaging the number — there is no local dev server.

Test set, at minimum one real product per state: clean `✅`, `✅` with a `Btw,`
line, `✅` with a `Heads up:` line, `✅` with both, `⚠️` ambiguous, `❌` from an unconfirmed
allergen (§3.2.2), `❌` single reason, `❌` with `and more`, no nutrition data, and a
60-character product name.

Plus the non-verdict states, which need a real phone rather than a unit test:
the waiting line and the 8-second follow-up (§3.8.1), all four read failures
(§3.8.2), and the **full cold-start walkthrough from a phone number with no
history** — first scan, the tap, the confirmation, the second scan naming the
rule. That last one has to be walked end to end on a genuinely fresh number
every time it changes; it is the only path where the bug is in the *sequence*
rather than in any single message.

### 10.4 Not a staged rollout

Straight swap on merge. There is no user-level flag infrastructure, and building
one for a copy change would cost more than the change. The safety net is
staging plus the test suite, not a percentage rollout.

---

## 11. How we'll know it worked

Instrumentation already exists — `logScanHistory`, the `events` table, and
`ask-events` for ask outcomes.

**Primary — does anyone keep using it**

| Measure | Now | Target |
|---|---|---|
| New numbers whose **first scan** ends with a rule set | ~0 | ≥ 60% |
| New numbers that scan a **second** time, same week | measure it | ≥ 40% |
| Scans per active user, week 2 | measure it | rising, not flat |

**These come first, and the earlier draft had none of them.** Every measure in
that version was about message shape — median lines, tick-with-no-supporting-line
— and every one of them can go green while the product quietly stops being used.
A shorter message that nobody comes back to is not a win; it's the same failure,
better typeset.

The first row is the cold-start test (§3.9) and is the single number this whole
document lives or dies by. If someone's first scan doesn't end with us knowing
one thing about them, there is no second scan to design for.

The second row needs no new instrumentation — `logScanHistory` already has phone
hash and timestamp. It has probably never been queried. Query it **before**
shipping, so there's a before to compare against.

**Secondary — did the message get better**

| Measure | Now | Target |
|---|---|---|
| Median body characters per verdict | measure it | ≤ 200 |
| Scans where `✅` appears with no supporting line | rare | ≥ 50% |
| Explain more tap rate | n/a | 10–30% of scans |

The last one validates the message/depth split. Everything cut went behind that
button on the argument that people who want depth will ask. Below 10%, the depth
isn't wanted and the message should absorb more. Above 30%, the message is too
thin and people are tapping because it didn't answer them — which, given §7's
12-line ceiling, is the more expensive direction to be wrong in.

**Guardrails — these are failure signals, not goals**

| Measure | Fails if |
|---|---|
| Scans showing a `Btw,` line | above ~15%. Backtest says 10.9% (§10.0.1) — a real margin, so any drift means the thresholds moved |
| Scans showing a `Heads up:` line | above ~25%. Backtest says 24.9% (§10.0.1) — **no margin at all**. Watch this one from day one |
| Allergen offers accepted | below ~10%. We're asking the wrong people about the wrong things |
| Repeat asks for the same ingredient | above 0. `canAsk` is being called with the wrong key |
| Scans that end in a read failure (§3.8.2) | above ~20%. The problem is the photo instructions, not the parser |

Both firing-rate rows should already have a real baseline from the §10.0
backtest. If they don't, the backtest didn't happen.

**Not measured, deliberately:** anything resembling "healthier choices made."
This app reports what's on a label. It does not have an opinion about what
people should eat, and a metric that rewards nudging would quietly turn it into
one.

---

## 12. Open questions

All resolved. Recorded here so the reasoning survives.

| Was open | Resolution |
|---|---|
| Ordering when `Btw,` and `Heads up:` both fire | Aside, then heads-up (§3.3) |
| Product-name truncation | 45 chars, word boundary (§3.6) |
| Buttons outside the 24h window | Not a constraint — a scan opens the window (§3.7) |
| The salt comparison object | Dropped entirely for share-of-daily-limit (§6.1) |
| Profile visibility on the `✅` line | Removed. Three other surfaces carry it (§3.2.1) |
| Bold/italic as a second tier marker | Rejected. The `Btw,` and `Heads up:` prefixes already carry it (§4) |
| A `No` button on the allergen ask | No button. Two ignores counts as a no (§3.7) |
| Where "couldn't read the label" lives | Its own `📷` state, out of the verdict alphabet (§3.2) |
| An ambiguity landing on a declared allergy | `❌`, not a softer `⚠️`. Unsure means skip (§3.2.2) |
| **Who the product is for** | **The new audience wins. See below.** |

Still open, and worth resolving before the renderer:

| Open | Why it matters |
|---|---|
| Does `Btw,` get the nutrition line ignored outright? | It labels the line with the word for *this doesn't matter*, on a line §6 worked to make rare. Argued both ways and kept (§4); §11's firing rate is the check. |
| Is `Your call` clear to a Tier-2 user, or does it read as a dodge? | It's the one state that hands the decision back. §4's glosses are the mitigation; whether they're enough is untested. |
| Cold-start ask on scan 1 vs. scan 2 | Asking immediately catches peak intent but interrupts the first answer. Only a live test settles it. |

### Audience — decided

**20–40s, no religious framing.** This is now the product's audience, and every
copy decision in §4 follows from it.

`PRODUCT.md` still describes the old one — Jain families across all generations,
brand personality "calm, precise, spiritual," accessibility as "legible at all
sizes for older users," and a purpose written around fasting rules, tithi and
Paryushana. That document is now stale, not merely inconsistent.

**Action: `PRODUCT.md` needs rewriting to match.** Until it is, it remains the
most authoritative-looking wrong document in the repo, and anyone reading it
cold — a contributor, a future session, a reviewer — will calibrate against an
audience the product no longer serves. Out of scope for this PRD; tracked as its
own task.
