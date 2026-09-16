# Menu Scan — Specification

**Status:** Draft, not built.

- Written 2026-09-07.
- Revised the same day after reviewing prior art (§15). The trust model in §3.4
  changed from a text comparison to a confidence score, following DoorDash's
  production design.
- Revised 2026-09-08 after a UX pass: the moment this happens in (§0.4), real
  message copy as the source of truth (§7), tone rules (§7.4), the menu wording
  of the allergy line (§7.5), and two post-v1 experiments (§16).
- Revised 2026-09-09 after an architecture pass: one evaluator, not two (§6.0),
  offline fixtures so the safety logic is testable (§11.1a), lists bound to
  their own scan (§8.2), the label-regression risk in `identify.js` (§3.1),
  who owns the tables and their size ceiling (§5.5), the injected-description
  hole (§8.4), and cost controls (§10.1).
- Same day: §3.1 gained the actual menu-or-label rule (seven ordered checks, a
  three-item threshold, and the caption as a tie-break only). It previously
  named the risk and demanded a regression test without ever saying how the
  decision is made. §12 was rewritten as a dependency-ordered build order with
  its blockers stated first.

**Purpose:** A traveller photographs a restaurant menu they cannot read. We tell
them which dishes fit their restrictions, and give them the exact sentence to
say to the waiter, in the local language.

---

## 0. What this is and who it is for

### 0.1 The core use

Someone is abroad. The menu is in Thai, or Japanese, or Spanish. They cannot
read it, and they cannot type it either — you cannot type a script you do not
know. The photo is the only way in.

This is why the feature is a camera feature and not a typed question. "Can I
eat pad thai?" is already answerable by typing. "What on this page can I eat?"
is not, and that is the whole value.

**Language is therefore part of version 1, not a later phase.** An
English-only first version would miss the reason the feature exists.

### 0.2 Who it is for

Everyone the app already serves: vegetarians, vegans, people with allergies,
people with personal rules, **and Jain and BAPS users**.

**Jain and BAPS users are in scope, and for them almost every dish will come
back as "ask the waiter". That is the feature working, not failing.**

Onion and garlic are in nearly everything at a normal restaurant, so the
shortlist for a strict profile will often be empty. It was tempting to scope
those users out for that reason. That was wrong: for a Jain traveller in Tokyo
the shortlist was never the point. Knowing how to ask "is there onion or garlic
in this?" in Japanese is the whole product.

**The consequence: the questions are the deliverable, not the shortlist.**
The shortlist is what a vegetarian gets. The question card is what everyone
gets. Design decisions break in favour of the question card whenever the two
compete — see §6.6, which exists only because of this.

The risk columns in §5 therefore keep onion, garlic and root vegetables
alongside dairy, egg, nuts, gelatin, meat stock, fish sauce and shared fryers.

### 0.3 What this cannot do

Written here so no message we send can outrun it.

- It **cannot** see the kitchen. Every answer about an undescribed dish is an
  informed guess about how that dish is usually made.
- It **cannot** know that this restaurant does it differently.
- It **cannot** read a blurry, angled, or distant photo, and it must say so
  rather than guess.
- It has **seen one page**, not the menu. Every message must say "on this page".
- It is **not** medical or dietary advice.

The allergy self-check appears here with the same weight it has on a label
scan, but **not the same words** — the standing line tells people to check the
printed label, and there is no label at a restaurant. See §7.5.

### 0.4 The moment this happens in

They are seated. The menu is in front of them. **The waiter has not arrived
yet** — this is the reading-the-menu part of a meal, not the ordering part.

That was checked, not assumed, and it relaxes one thing and tightens another:

- **Relaxed:** there is no one standing over them. A few seconds of reading, a
  tap, and a follow-up message are all realistic. §7.9's loop is not fantasy.
- **Tightened:** the whole exchange still has to finish before the waiter
  arrives. That is a few minutes, not a few seconds — but it is a hard stop
  someone else controls, so every avoidable step is worth removing (§7.2 sends
  the first question unprompted for exactly this reason).

They are also, often, in a dark room, on foreign data or hotel wifi, holding
one phone. Everything in §7 assumes small screen, low light, one hand.

---

## 1. The three rules

Everything below follows from these. If a design decision conflicts with one
of them, the rule wins.

**Rule 1 — A poor read makes us more careful, never less.**
A misread that produces "ask the waiter" costs a small annoyance. A misread
that produces "this one is fine" is how someone eats what they cannot eat.
Those are not equal errors and the code must not treat them equally. Only text
we read clearly may move a dish onto the good list. Anything shaky moves it to
"ask".

**Rule 2 — "Fits you" needs a source. "Skip it" needs printed text.**
A dish goes on the good list only when something real cleared it: the
restaurant's own description, or a table row with a note attached. A dish is
called out as unsuitable only when the menu text itself says so. Everything
between those is "ask the waiter", and most of a menu will land there. That is
correct, not a failure.

**Rule 3 — A guess never clears a declared allergy.**
For a declared allergy, only printed text or a waiter's answer can move a dish
to safe. Table knowledge and cuisine knowledge can only add doubt, never
remove it.

### 1.1 The safeguard that does not work here

On a label scan, the user can check our reading — the label is in their hand
and in their language.

**A traveller cannot.** They cannot tell whether we read the Thai correctly.
The person-as-checker safeguard is gone for the core use case, and the machine
checks in §3 have to carry that weight instead. This is the single biggest
difference between this feature and every scan the app does today.

---

## 2. The flow

```text
                    PHOTO OF ONE MENU PAGE
                              |
                              v
                          READ THE PAGE
              (two readers -> one confidence score per dish)
                              |
                              v
                     IS THE PROFILE ENOUGH?
                              |
             no --> send the reading + translation, say
              |      we cannot check it against them yet
              |
             yes
              |
              v
                     SORT EVERY DISH IN CODE
              description -> dish table -> cuisine table
                              |
                              v
              SHORTLIST: what fits, best evidence first
                              |
                              v
                    THEY PICK OR TYPE A DISH
                              |
                              v
              DISH CARD + THE SENTENCE TO ASK THE WAITER
                              |
                              v
                THEY REPORT WHAT THE WAITER SAID
                              |
                              v
                  ANSWER AGAIN, WITH REAL EVIDENCE
```

One page per scan. Multi-page collecting is deliberately not built — people
photograph the section they care about, and another page is simply another
scan.

---

## 3. Reading the page

### 3.1 Recognise a menu

`identify.js` already reports what kind of photo it is looking at. Add `menu`
to that list. The user sends a photo like any other; nothing new to learn.

If the photo turns out to be a food label or a packaged product, hand it to the
existing scan path unchanged.

**`kind` does not decide this on its own.** That file's own header records why:
the old design branched on one field, and the barcode check sat *inside* that
branch — so when name extraction failed, a perfectly legible barcode in the
frame was never read. The rule it settled on is that no field may make another
unreachable. `kind: 'menu'` is one input to a decision made in code, not a
switch.

#### What actually separates them: one thing, or many

**A label describes one thing.** One product, then the parts that make it up.
Nobody orders "soy lecithin".

**A menu lists many things.** Each line is a whole dish someone could order,
independent of the lines around it.

So the test is **how many separate orderable items are on the page** — not
prices. Set menus, tasting menus and chalkboards often print none, so prices
are supporting evidence and never the test.

This also shows up in the layout, which we can read in code from the OCR boxes
(§3.3): an ingredient list is one dense block of flowing text; a menu is many
separate blocks with gaps down the page.

**The case that breaks a simpler rule.** Some menus print ingredients under
each dish:

> Green curry — coconut milk, bamboo shoots, basil, fish sauce

That is a comma-separated ingredient list, so "does it have an ingredient
list?" would call it a label and send it to a product lookup. It is a menu —
and a good one for us, because those descriptions are our best evidence (§6.2).

Counting is what resolves it: **one name with one list under it is a label;
several names each with their own list is a menu.**

#### The order of checks

Seven, in order. Each one leans toward label, per the asymmetry below.

| # | Condition | Route | Why it sits here |
|---|---|---|---|
| 1 | Valid barcode | label | The hardest evidence in the frame. Menus carry none, and `barcode_digits` is checksum-validated upstream, so a QR code on a menu cannot reach this |
| 2 | Readable ingredient list | label — **unless** several items **and** prices or section headings | The only place prices decide anything: a menu taking an ingredient list away must clear a higher bar |
| 3 | Several orderable items, no ingredient list | menu | Nothing to protect, so counting alone is enough |
| 4 | One named product | label | The ordinary front-of-pack photo. It must keep reaching the existing lookup |
| 5 | Caption says menu or package | that | Only now, with nothing harder left |
| 6 | One or two items, nothing else | ask | Guessing here is how a label becomes a menu |
| 7 | Nothing menu-like at all | label | Every unreadable-label photo the app answers today lands here and must keep reaching the same path |

**"Several" is three, not two.** A multipack names two products on one panel
("Chocolate & Vanilla"), and a label photographed beside a second package puts
two names in frame. Both are labels. Three independent dish names is the first
count a package does not produce by accident.

**Item count alone can never override a readable ingredient list.** That is
check 2 and it is the load-bearing line in this whole section — it is what
stops a dense back-of-pack panel, misread as six items, from being routed away
from the path that already works.

**The caption is a free answer, but only a tie-break.** WhatsApp allows text
with a photo and `classify.js` already reads it alongside `has_image`. It
settles check 5 and nothing above it: people type loosely, and a checksum-valid
barcode does not. A caption naming both ("is this menu item on the label?") or
neither resolves to nothing at all.

**Do not add a second call** to ask "is this a menu?" before reading it. That
doubles the vision cost on every scan in the app, for a question the one call
already answers. One call, more fields.

#### When it is close, call it a label

The two mistakes are not equally bad.

- **A label read as a menu** throws away a real ingredient list — the strongest
  evidence there is — and replaces it with table guesses. It also breaks a
  feature that already works.
- **A menu read as a label** produces "I can't read the ingredients, try the
  back of the pack." Useless in a restaurant, but nobody gets a wrong answer.

So the tie-break goes to label, and the general form of that rule is: **prefer
the strongest evidence actually in the frame.**

**This edits a live, safety-critical file.** Two risks come with it:

- **A label read as a menu.** A back-of-pack panel is a lot of small text in
  rows, which is what a menu looks like. Before any of this ships, run a batch
  of ordinary label photos and confirm they still classify as labels. That
  regression test is not optional — it protects a feature that already works.
  Include the awkward ones: a multipack naming several products on one panel,
  and a label photographed next to a second package.
- **The prompt cache resets once.** The cache prefix is tools → system →
  messages, so changing the tool definition invalidates the cached prefix for
  existing structured scans. A one-time cost, but a surprise if nobody expects
  the bill.

### 3.2 What we extract

One structured call. For every dish on the page:

| Field | Notes |
|---|---|
| `as_printed` | Exactly as printed, original script, character for character |
| `script` | e.g. `thai`, `latin`, `han` |
| `romanised` | How to say it out loud, where the script is not Latin |
| `english` | What the dish is called in English, or a short gloss |
| `description` | The restaurant's own words, in the original language |
| `description_english` | Translated |
| `price`, `section` | As printed |
| `box` | Where it sits on the page |
Ingredient explanations — "nam pla: fish sauce, from fermented anchovies" — are
**not** produced here. They are only ever shown on the dish card (§7.8), so
generating fifteen to show one is waste (§10.1, rule 4). They come from the
dish-card call instead. Borrowed from MenuGenie (§15.2).

They are description, never judgement (§1, Rule 2): they explain a word the
traveller has never seen, and decide nothing.

`as_printed` is never discarded and never tidied. It is what the user points
at, and it is what the second reader is compared against.

### 3.3 Two readers

Send the same photo to a plain OCR service as well. It returns every word with
a box and a real confidence number.

This matters more here than it would for English. A traveller cannot catch our
mistakes, and OCR services handle many scripts well and report which script
they found.

**A third arrangement is worth testing (§11.3):** let OCR read the image and
give the language model only the words OCR found, so it never sees the photo at
all. The model then cannot invent a dish, because it has nothing to invent
from. MenuGenie is built this way and it works (§15.2). The cost is that the
model loses the layout information a photo carries. DoorDash runs both and
lets the confidence layer choose — that is the arrangement this spec assumes.

### 3.4 How much we trust a dish — the confidence score

**This section follows DoorDash's production design (§15.1), not a text
comparison.**

The obvious approach is to compare the two readers' text and drop anything only
one of them saw. That is one weak signal, and a fragile one: `Palak Paneer`
against `PALAK PANEER .... 12` against `Palak Pane er` is a fuzzy match with a
threshold, and plain OCR is known to struggle with decorative menu fonts, so it
will miss dishes we read correctly. A delete rule built on that alone could
easily remove more real dishes than invented ones.

DoorDash solved the same problem by scoring trustworthiness from several
measurable signals rather than from any one reader's opinion. We do the same,
with signals we mostly already have:

| Signal | Where it comes from |
|---|---|
| Photo blur, darkness | `image-quality.js`, already built |
| Text size relative to the page | The dish's own box |
| OCR's own confidence | Google Vision reports this per word |
| Do the two readers agree | Fuzzy match — now one input among many, not the decision |
| Is there a price nearby | Menus are regular; a "dish" with no price is often not one |
| Is it at the edge of the frame | Possibly cut off |
| Is the record complete | Name, section and price all present, or gaps |

These combine into one score per dish, with a threshold.

**No machine learning.** DoorDash found a plain decision tree beat neural
networks on this — faster and more accurate. At our size a weighted sum with
thresholds tuned on the thirty test photos (§11) is the same idea, and it is
inspectable, which matters for a safety answer.

**What the score gates, per Rule 1:**

- High score → eligible for the good list.
- Low score → "ask the waiter" only. Never deleted.
- Only one reader saw it, and the score is low → still shown as "ask",
  and recorded in telemetry as a possible invention.

**Their fallback is a human reviewer. Ours is the waiter.** Same architecture,
and ours costs nothing and is already in the design. This is why a low score
never has to delete anything: an uncertain dish becomes a question instead.

### 3.5 Descriptions

The restaurant's own description is the only real evidence on the page, and
attaching it to the wrong dish is how a wrong "this is fine" happens — a
description from the right column landing on a dish in the left one.

**Use a description only when the layout is obviously simple**: single column,
description directly beneath its dish, no ambiguity nearby. Otherwise ignore
descriptions entirely for that page.

Ignoring a description is safe. It only means more dishes land on "ask". A
general layout engine — leader dots, wrapped text, interleaved columns, photo
menus — is an unbounded problem and is explicitly out of scope.

### 3.6 Photo quality — read what you can

Restaurants are dark on purpose. A dim photo is the normal case here, not the
exception, and the quality check is **not** a pass-or-fail gate.

**Never judge the photo as a whole.** Bad light is never even — there is a
candle, or a window, or a lamp over one side of the table. The top of the page
reads fine and the bottom does not. The per-dish confidence score (§3.4)
already handles this: read every dish, keep the ones that scored well, and say
plainly what could not be read.

> I could read the top of this page. 3 dishes look OK for you. The bottom was
> too dark — send a closer shot if you want those too.

**Refuse outright only when we read nothing at all.** Someone is standing at a
table with a waiter waiting. Handing back nothing is the worst outcome this
feature can produce — worse than a short list.

A dish sitting at the very edge of the frame may be cut off. Show it, never
shortlist it.

### 3.6a Telling the person what to fix

Two problems look the same to the user and need **opposite** advice, so the
retake message must name the right one. Two signals we already have separate
them: text height (from the dish's own box) and the blur score
(`image-quality.js`).

| Text size | Sharpness | What went wrong | What we say |
|---|---|---|---|
| Small | Sharp | Too far away | Fill the frame with one section |
| Large | Blurry | Too close, or focus missed | Back off a little, tap the screen on the text |
| Small | Blurry | Dark room, unsteady hands | Hold steady, tap the screen to focus |
| Large | Sharp | Nothing — read it | — |

**Never say "get as close as you can."** Phone cameras stop focusing at around
10cm, so that advice creates the second row of the table. The instruction is
**"fill the frame with one section"** — that lands around 20–30cm, well inside
focus range, and it is something a person can judge on their own screen.

**Never lead with the flash.** On a laminated menu it puts a white blob in the
middle that hides more text than the darkness did. If it is genuinely pitch
dark, flash held slightly off to one side so the reflection misses the lens.

**The single most useful instruction in a dark room is "tap the text before you
shoot."** In low light autofocus hunts and often settles on the wrong thing.
One tap fixes more dark-menu photos than anything else here.

### 3.7 Brightening a dark photo

We cannot process images in the Worker — `image-quality.js` is already capped
at ~150ms of decode after a live crash at `cpuTime=2020ms`.

**Cloudflare Images can do it off our CPU**, either as options on a `fetch` or
through the Images binding. It supports brightness, contrast, gamma and
sharpen. Gamma is the useful one: it lifts the middle tones without blowing out
the bright parts, which is exactly a dim menu photo — grey text on slightly
lighter grey.

Flow: photo arrives → if the darkness signals fire, send a brightened copy to
the readers → use whichever read scores better (§3.4).

Two things to confirm before relying on it (§14): it is a paid feature, and it
must work on a photo we fetched from WhatsApp, not only on images served
through our own domain.

---

## 4. Language

### 4.1 What the user sees

Dish names appear **as printed**, so they can point at the menu. The English
version sits alongside, never instead.

If we rewrite `ผัดไทย` as "Pad Thai", they cannot find it on the page. If we
tidy `Dal Makhani` to `dal makhani (black lentils)`, we have also made our own
misreadings harder to notice.

### 4.2 The waiter sentence

**In the language of the menu**, with the English underneath so the user knows
what they are asking.

One natural sentence a kitchen can answer — not a list of questions. It has to
be readable on a phone screen held out across a counter, and forwardable.

### 4.3 Cuisine is inferred from the page

The script and the dish names tell us the cuisine, which sets the risk profile
(§5.3). A Thai menu carries fish sauce and shrimp paste. A Japanese one carries
dashi. This is the cheapest large win in the whole feature.

---

## 5. The knowledge

### 5.1 Choose the columns from real data first

Before building anything: count what restrictions your existing users have
actually set. Let that pick the columns.

The expected set, given §0.2: dairy, egg, nuts (peanut and tree nut
separately), gelatin, meat stock, fish sauce or shrimp paste, shellfish,
honey, alcohol, gluten, shared fryer, **onion and garlic, and root
vegetables** — the last two because Jain and BAPS users are in scope.

**Column names must be the app's existing ingredient and category ids**, so
"dairy" means here exactly what it means in `effectiveRestrictions`. Never a
second, parallel definition of the same rule.

### 5.2 Dish table

About 40 dishes to start. Each row:

```text
id, cuisine, names (every spelling and script), english gloss,
one cell per risk column, and a note per non-empty cell
```

Cells hold `always | usually | sometimes | never | unknown`. `unknown` is a
real answer, not a gap.

Per the ingredient engine's own rule that a fact without evidence does not
ship, every non-empty cell carries a one-line note saying why.

**Names are the hard half.** `dal makhani`, `daal makhni`, `makhani dal`,
`ผัดไทย`, `pad thai`, `phat thai`. Lean on the alias matching already in
`watchlist.js`.

### 5.3 Cuisine table

About 20 cuisines, same columns. Covers every dish not yet in the dish table,
which will be most of them for a long time.

### 5.4 Version stamp

Both tables carry a version number, stamped onto every saved scan. When a wrong
row is corrected, this is how you find who received the old answer. Follows the
pattern already used for user rules.

### 5.5 How the table grows

- **From your own logs.** Every dish name scanned is recorded (§8.3). After a
  couple of hundred scans the log names the curation queue in frequency order.
  You never guess what to add.
- **Claude drafts, a person checks the cells.** About a minute per dish.
- **Never bulk-copied from a competitor's product.** Their answers carry no
  sources, so we would inherit their mistakes with no way to tell the sound
  rows from the shaky ones — and it is a terms-of-service and database-rights
  problem. Comparing a handful of dishes against a competitor to find gaps in
  our own table is ordinary and fine.
- **A waiter's answer is remembered for that restaurant only.** One kitchen
  using ghee never updates the table for every kitchen.

**Someone has to own this, by name.** It is roughly half an hour a week,
forever. If nobody does it, nothing breaks loudly — the cuisine table answers
everything, every dish becomes "ask", and the feature quietly degrades into a
translator. A silent failure mode needs a named owner and a recurring slot, not
good intentions.

**And it has a ceiling.** The tables ship inside the Worker bundle, like
`watchlist.js` does, and there is a size limit on that bundle. A few hundred
dishes with notes is fine. A few thousand is not — at that point the tables
move to Supabase and the lookup becomes a query, which is a different piece of
work. Know the ceiling before building toward it.

---

## 6. Deciding

### 6.0 One place decides what a rule means

The rest of this app decides safety one way: ingredients → tags → verdict,
through `evaluateVerdict(taggedIngredients, profile)`.

A menu has no ingredient list, so this feature cannot use that path — and
§6.3's fits / ask / skip is a second vocabulary sitting next to ❌ / ❓ / ✅.
That is a fork in a codebase whose standing rule is not to write a second copy
of a rule that already exists.

**The split that keeps it honest:**

| Shared, never duplicated | New, and small |
|---|---|
| What this person cannot eat — `effectiveRestrictions` (`profiles.js`) | Comparing a dish's risk columns to that list |
| What each rule id means, what it covers, who may unflag it | Turning `always` / `usually` / `unknown` into fits / ask / skip |
| Whether an override is allowed to apply | Choosing which questions to ask |

**Do not push dish columns through `verdict-eval.js`.** Its inputs are
definite ingredient text; ours are weighted guesses. Forcing one into the other
would bend the label path, which is the part that already works.

**And the new code must never re-define a restriction.** If anything here ever
decides for itself what "dairy" covers, or which override applies, the fork has
become a second rulebook and the two will drift. It reads the restriction
objects; it does not interpret them.

### 6.1 When we do not know enough about them

A confident shortlist built on an empty profile is the worst thing this feature
could produce. So if the profile is nearly empty, **we do not sort dishes.**

But we do not stop either. Read the page, send the reading and the translation,
and say plainly what is missing:

> Read 14 dishes on this page — here's what they are. I don't know your
> restrictions yet, so I can't tell you which ones work for you.

They are sitting in a restaurant abroad. A translated menu is genuinely useful
on its own, and "I can't help you" hands back nothing at the exact moment they
needed something. **Useful beats nothing; a guess beats neither.**

**Write down which profile fields are read.** The restaurant journey once
ignored the profile that five scans had built (`SPEC_UX_REMEDIATION_2026-08-24`,
W2). Naming the fields in code prevents a repeat.

**No profile questions during a menu scan.** Even with a few minutes before the
waiter arrives (§0.4), a five-question onboarding is not what someone opened
this for. We answer with what we already know; we learn about them at home.

### 6.2 Three sources, in order of strength

1. The restaurant's own description, tagged through `splitIngredientText` and
   `watchlist.js` — the existing pipeline, unchanged.
2. The dish table.
3. The cuisine table.

### 6.3 The three outcomes

| Outcome | When |
|---|---|
| **Fits you** | A source cleared it, confidence was high, no rule hit |
| **Ask about it** | Anything uncertain — this is most of a menu |
| **Skip it** | The printed menu text itself names the violation |

### 6.4 Ordering the good list

By strength of evidence: description-cleared dishes first, then dish-table
dishes, then cuisine-table dishes.

### 6.5 Two questions maximum

A dish that touches three rules still gets at most two questions. Allergy
first, then diet, then personal rules. Three questions is not a sentence
anyone can say to a waiter.

**Merge related rules into one question.** Onion, garlic and root vegetables
are three separate rules but one natural sentence: "no onion, garlic or
potato?" A kitchen answers that once. Counting them as three questions would
push out a genuinely separate one — a nut allergy, say. The two-question limit
counts *questions a waiter has to answer*, not rules.

### 6.6 Ordering the "ask" list

For a strict profile almost every dish lands here (§0.2), so this list is the
main output for those users and cannot be left unordered.

**Order by how few questions it takes to resolve.** A dish needing one question
is more useful than one needing two, because it is more likely to end in an
answer rather than a shrug. Then by confidence (§3.4) — a dish we read clearly
beats one we half-read.

A dish whose questions no waiter can realistically answer ranks last. See §6.7.

### 6.7 Rules a restaurant cannot answer

Read the whole restriction set through `effectiveRestrictions` (`profiles.js`)
— never hand-pick fields, and never silently drop one.

But not every rule is answerable at a table. Split them:

| Applied here | Skipped here |
|---|---|
| Allergies | Additives and E-numbers |
| Base diet — vegetarian, vegan, eggless | Preservatives, sweeteners |
| Tradition — onion, garlic, root vegetables | Specific oils |
| Rules a kitchen knows — beef, shellfish, alcohol, gelatin | Anything only a printed label can answer |

The right column is skipped because "does this have E471?" is not a question a
waiter can answer. Applying it would turn every dish into an unresolvable
"ask", which is noise, not caution.

**Skipped is not silent.** Say it once, the way the restaurant journey already
names what it could not check:

> I checked your dairy and peanut rules. I can't check additives from a menu.

---

## 7. What we send

The message copy below is the source of truth, not an illustration. It was
designed against the moment in §0.4 and the two-message shape in §7.2. Copy
changes belong here first.

### 7.1 What goes in every message, and what is said once

The temptation is to attach every honest caveat to every result. That produces
a wall of grey text on a small screen, which people stop reading — and a
warning nobody reads is worse than no warning, because it looks like we warned
them.

| Line | When |
|---|---|
| Count line, the dishes, the allergy line | Every scan |
| "I haven't seen the kitchen, recipes change" (§0.3) | Once, on their first ever menu scan |
| "I can't check additives from a menu" (§6.7) | Only in the dish card, only if they hold such a rule |
| Full reasoning for a dish | Dish card only |
| Retake request (§7.7) | Its own message, sent after the results |

### 7.2 The results — two messages

**Message 1 — what fits.** English name first, because that is what they read.
Original underneath, because that is what they point at.

> Read 14 dishes on this page. 3 look OK for you.
>
> **Clear vegetable soup**
> แกงจืดผัก
> Menu says vegetable stock.
>
> **Stir-fried mixed vegetables**
> ผัดผักรวมมิตร
> Usually just vegetables and oil.
>
> **Plain steamed rice**
> ข้าวสวย
>
> ⚠️ For your peanut allergy, confirm with the kitchen before ordering.
>
> `[ Check another dish ]`

"On this page" is doing real work. Someone who photographed the starters must
not think we checked the mains.

**Message 2 — the question for the top dish. Sent straight away, no tap.**

> To check the soup, show them this:
>
> **น้ำซุปนี้ใส่น้ำปลาหรือถั่วไหมครับ**
>
> *nam sup nee sai nam-pla reu tua mai krap*
>
> "Does this soup have fish sauce or peanuts?"

Two reasons it is its own message and not part of message 1:

- It has to be **shown to a waiter**, so it must sit alone on screen and be
  easy to scroll back to. Buried three lines under a shortlist, it is not.
- Sending it unprompted removes a step. The common case becomes one exchange
  instead of three (§0.4).

**Romanised as well as written.** Some people would rather say it than hold up
a phone. We already romanise dish names (§3.2); the question needs it too.

**Keep it to one line.** A paragraph of Thai in small grey text, held across a
counter in a dark room, does not get read.

### 7.3 When nothing is on the good list

**For a strict profile this is the normal result, not a failure** (§0.2), so it
must not be worded as one. No apology, no "unfortunately". Lead with what they
can do:

> Read 14 dishes on this page. None are clearly OK without asking — that's
> normal for Jain rules here.
>
> These 3 need the fewest questions:
>
> **Plain steamed rice**
> ข้าวสวย
> Just needs: cooked separately?
>
> **Stir-fried morning glory**
> ผัดผักบุ้ง
> Usually has garlic.
>
> **Clear vegetable soup**
> แกงจืดผัก
> Usually has onion.
>
> `[ Check another dish ]`

Same shape as §7.2, same second message. Ordered by §6.6 — fewest questions
first.

A vegetarian who sees this is in a genuinely poor restaurant for them, and the
same wording works. Only the frequency differs.

### 7.4 How it sounds

We are telling someone in a foreign country that their food might make them
ill. That is an anxious moment, and tone changes what they do.

"Usually made with cream" and "may contain dairy" are the same fact. The first
sounds like how food is cooked; the second sounds like a hazard label. People
act differently on each.

**Rules:**

- **Describe the cooking, don't warn about the food.** "This is usually made
  with fish sauce" — not "contains a possible allergen".
- **Say what to do, not what to fear.** Every uncertain dish ends in a
  question, never in a shrug.
- **No hedging stacked on hedging.** One uncertainty marker per statement.
  "Usually" and "may" and "possibly" in one line reads as panic and carries no
  more information than one of them.
- **Never apologise for the menu.** An empty good list is the restaurant's
  doing, not a failure of ours.
- **The one exception is the allergy line.** It is allowed to sound like a
  warning, because it is one. That is why nothing else may.

### 7.5 The allergy line needs a menu version

The standing line is:

> ⚠️ For your allergy, double-check the printed label yourself before eating.

**There is no printed label at a restaurant.** Sent as-is it is nonsense to
someone holding a menu, and a line that reads as nonsense stops being read at
all — including on label scans.

Menu wording, same weight, same non-negotiable status:

> ⚠️ For your peanut allergy, confirm with the kitchen before ordering.

Appears on any menu result touching an allergy-tier tag, exactly as elsewhere.

### 7.6 Picking a dish

A tappable list of the results. Per the app's standing convention, **no
numbered options** — the row id is the dish's own name.

### 7.7 Typing a dish name

For anything not in the results, they may type its name; both the romanised and
the English form must resolve.

**Known limit, accepted for version 1 (§14):** this does not work on a
non-Latin menu. Someone looking at ผัดกะเพรา cannot type it and does not know
what it is called. On those menus, the shortlist plus "check another dish" is
all they get. See §16 for the fix we are not building yet.

### 7.8 The dish card

What is likely in it, which of their rules it might touch, and the sentence to
ask — in the menu's language, romanised, with English underneath.

Plus the ingredient explanations from §3.2, for words in the description the
traveller will not know. "Nam pla: fish sauce, made from fermented anchovies."
This is the difference between translating a menu and understanding it, and it
is a large part of why someone abroad opens this at all.

This is also where the "I can't check additives from a menu" note lives
(§6.7) — not on the results message.

### 7.9 The follow-up

They type what the waiter said. We answer again, this time with real evidence,
through the existing verdict path.

Realistic because of §0.4: they usually have a few minutes, not seconds.

### 7.10 "That's not right"

They eat there; we do not. A way to tell us this restaurant's version has no
cream. Recorded against that restaurant only (§5.5).

### 7.11 Asking for a better photo

Sent **after** whatever we did manage to read (§3.6), never instead of it, and
never before it — results first, or the whole thing reads as a failure.

One retake ask per scan. Wording follows the four-way check in §3.6a, two
instructions maximum:

> Too dark to read the bottom half. Try one section filling the screen, and tap
> the text before you shoot.

Never "get as close as you can" (§3.6a). Never lead with the flash.

### 7.12 Telling people this exists

The app is a label scanner. Nothing currently suggests a menu will work, and
the moment it is most useful — abroad, at a table — is the moment nobody goes
exploring for new features.

**Do not try to detect travel.** We do not reliably know where anyone is.

Instead: after a successful label scan, once, mention that a restaurant menu
works too. Then make sure it does — §3.1 means someone who simply tries it
gets a real answer rather than a confused one. Discovery is one sentence plus
a feature that works when guessed at.

---

## 8. Storage

**8.0 We never store the photo.** Only the text read out of it. Images are the
one thing here that would cost real money to keep, and keeping them buys
nothing: the dish text is what every later step reads, and the extracted row is
what §11.1a's fixtures need. §10.1's "never pay twice" rule stores a **hash**
of the image against the read, not the image.

This also means §16.1 (marking up the photo) works on the copy WhatsApp still
holds, within its window — it is not a reason to start keeping images.

**8.1** One Supabase row per menu scan, with the table version stamped on it.
Not KV — the 60-second edge cache floor caused a wrong-product bug before
(`why-snapshot`).

**8.2 Two pending states**: waiting for a dish pick, and waiting for the
waiter's answer.

**Every list belongs to one scan.** A pending carries the scan id, and a tap
resolves against *that scan's* dishes — never against "whatever we are
currently waiting for."

Without this there is a real bug waiting: someone photographs the starters,
gets three dishes, photographs the mains, then taps a dish from the first list.
This app has already shipped that shape of bug once — the wrong-product answer
that `why-snapshot` was built to fix. Same cause, same fix.

**A tap that resolves to nothing gets an answer.** `readPending` returns null
on expiry or corruption and the app starts fresh, which is right everywhere
else and silent here: someone taps a dish in a restaurant and nothing happens.
Say so instead:

> That menu was a while ago — send the photo again and I'll take another look.

**8.2a Retention.** Menu rows hold 15 dishes with original text, translations
and boxes — a few KB each, growing forever. Set a retention window when the
table is created, not later.

**8.3** Log every dish name scanned, from day one. Two lines of code, and it is
the entire growth plan for the tables.

**8.4 Menu text is untrusted data, never instructions.** Text printed on a
photographed page must never be able to steer the app.

**And one hole is worth naming, because the parts that close it look
removable.** The verdict is computed in code, so a hostile menu cannot make us
say "safe" directly. But descriptions are our best evidence, and a printed line
reading "no dairy" is evidence we would act on. Someone could print that.

Three existing rules bound the damage, and all three are load-bearing:

- Descriptions only clear a dish when the layout is obviously simple (§3.5).
- And only when the read scored high (§3.4).
- And an allergy can never be cleared by anything but printed text the reader
  trusted or a waiter's answer (Rule 3).

Relaxing any one of them re-opens this. Written here so that whoever relaxes
one knows what it was holding up.

---

## 9. When things fail

- **Claude returns nothing** → send `CLAUDE_UNAVAILABLE`, write no history and
  no pending. The app's existing rule, unchanged.
- **OCR is down** → continue with one reader, at reduced confidence, so nothing
  reaches the good list on a single unverified read.
- **Bad restaurant wifi** → a failed upload fails clearly and is easy to retry.

**Test the degraded paths, do not assume them.** A menu scan needs Anthropic,
Google Vision, and possibly Cloudflare Images — three outside services, over
hotel wifi, in another country. That is more moving parts than a label scan
has ever had. The one-reader path (OCR down) and the no-brightening path are
the ones that run on a bad day, so they get their own test runs, not a line in
this document.

Google Vision also means a new secret, set separately in staging and
production.

---

## 10. Cost and speed

Per scan, one page, roughly 15 dishes, on Haiku 4.5 ($1 / $5 per million):

| Step | Cost |
|---|---|
| Read the photo | ~$0.010 |
| Second reader (Google Vision, $1.50 per 1,000) | $0.0015 |
| Sorting | $0 — pure code |
| One dish card | ~$0.003 |
| **Total** | **~1.5 cents** |

**That is the best case, not the typical one.** A real scan in a dark
restaurant can read, brighten, read again, check close-ups — and then the
person retakes the photo and it all runs again. Budget **~5 cents per menu
someone is actually happy with**, and measure cost per satisfied user, not per
call.

At 1,000 scans a month, $15 at best case, $50 at the honest one.

### 10.1 Keeping it there

Five rules, all cheap to build, in rough order of what they save:

1. **Never pay twice for the same photo.** Hash the image; a repeat within the
   session returns the stored read. WhatsApp retries webhooks and people resend
   on bad wifi, so this is real money, not a rounding error.
2. **Brighten and re-read only when the first read scored badly** (§3.7), and
   only once. Never a loop, never by default.
3. **Close-up recheck only for borderline dishes** we are about to shortlist
   (§3.4) — not all five. On a clean photo this is zero extra calls.
4. **Ingredient explanations only for the dish they tapped**, not all fifteen.
   They are only ever shown on the dish card (§7.8), so they are generated
   there, in a call we are already making.
5. **A daily cap per person**, so one runaway loop cannot become a bill. Spend
   tracking in `claude.js` is best-effort and not a limit.

Rules 3 and 4 are the two that stop the quoted number drifting: both are work
we would otherwise do fifteen times to show three.

Moving only the reading step to Sonnet 5 takes it to about 3 cents; Opus 5 to
about 7 cents. **Choose on §11's results, not on price** — three cents is not
the deciding factor on a safety answer.

Expect 6–10 seconds. The existing slow-scan notice fires at 12s; menu scans
may want their own wording that sets expectations up front.

---

## 11. Testing and the ship gate

**11.1** Thirty real menu photos with the correct dish list typed out by hand.
Must include non-Latin scripts, multi-column layouts, chalkboards, photo menus
and dim lighting. Build these before writing the reading stage — you cannot
judge it without them.

**11.1a Save every run as fixtures — do this on the first run.**

The project's convention is that only pure logic is unit-tested and anything
network-dependent is tested live. The entire reading stage is network. So the
ship gate below is a manual, paid, slow run — and under pressure a manual gate
is a skipped gate, protecting a safety answer.

Fix it with a split. Run the thirty photos once, and store:

- the extracted dishes for each photo, and
- the raw signals that feed the confidence score (§3.4).

Then the safety-critical half — sorting, applying the profile, choosing the
questions, ordering the lists, the message copy — becomes ordinary offline
tests that run in a second and cost nothing. Only the reading itself still
needs live runs.

Two things follow, both worth the effort on their own:

- **The confidence score can be tuned offline** (§11.2a), over and over, for
  free. Tuning against live calls means paying per attempt, which means fewer
  attempts, which means a worse threshold.
- **Regressions get caught.** Change the sorting rules a month later and the
  fixtures tell you what moved.

**11.2 Four numbers, measured separately:**

1. How many real dishes we found.
2. How many we invented. Target zero.
3. How many real dishes the confidence score wrongly demoted to "ask".
   Separate on purpose — otherwise a badly tuned score looks like a missed
   dish.
4. Whether descriptions landed on the right dish.

Number 4 is the one to watch. It is the one that becomes a wrong "this is
fine".

**11.2a Tuning the confidence score.** The weights and threshold in §3.4 are
set on these photos, against numbers 2 and 3 together: raise the threshold and
inventions fall but real dishes get demoted. Record the chosen weights next to
the table version (§5.4), because changing them changes every answer.

**11.3 Three reading arrangements, same thirty photos:**

- Vision model reads the photo (the assumed design).
- OCR reads, the model only structures the words it found (§3.3) — the model
  cannot invent, but loses layout.
- Haiku against Sonnet on whichever of those wins.

Choose on results. The price gap is about three cents.

**11.3a Menu-or-label tests (§3.1).** Two batches, both before anything ships:

- **Labels that could read as menus** — a dense back-of-pack panel, a multipack
  naming several products, a label shot beside a second package. Every one must
  still come out as a label.
- **Menus that could read as labels** — a menu with ingredients printed under
  each dish, a set menu with no prices, a chalkboard, a page shot at an angle.

The first batch protects a feature that already works, so it is the one that
blocks a release.

**11.3b Where the label batch came from.**

[HalalBench](https://github.com/halallens-no/halalbench) v1.0.0, pulled
2026-09-10 to `../halalbench` — deliberately outside the repo, 58 MB, never
committed. Licence is **CC BY-SA 4.0**: fine for testing, but any derivative we
publish would have to carry the same licence, so it stays out of the product
and out of git.

**What is actually in it, as opposed to what the README advertises:**

- **50 real images.** About 24 are phone photos of whole packages — these are
  the §11.3a batch, and it is more than the twenty we wanted. Roughly 19 are
  cropped ingredient panels rather than photos, which test a different thing
  (a panel with no package around it) and are worth keeping separate.
- **993 synthetic images.** Generated, so they carry none of the real photo
  conditions — angle, glare, dim light — that this feature actually fails on.
  Low value for our regression, whatever their language coverage.
- **The "14 languages" claim is mostly the synthetic set.** Real primary
  languages: en 15, no 8, fr 6, tr 5, de 3, sv 3, ja 3, da 2, it 2, plus one
  each of nl, fi, pt. Only three are non-Latin, all Japanese. **There is no
  real Thai, Arabic, Korean or Malay** — a correction to the reason this
  dataset was chosen.
- **But real packages are multilingual anyway**, which the metadata's single
  `language` field hides. One Turkish chocolate bar in the set carries Turkish,
  Arabic, Russian, Spanish, Portuguese and English on one panel, sideways, with
  a barcode. That is a harder menu-or-label case than a clean Thai label would
  have been, and there are several like it.

**Still missing: menu photos.** No public dataset of real menu photos exists —
searched 2026-09-10. Blocker 0.1 stands.

**11.4** Profile tests: the same menu against a vegetarian, a vegan, a peanut
allergy and a **strict Jain profile**. The answers must actually differ.

The Jain run is the one to read closely. Expect an empty good list and a long
"ask" list — check that it is ordered fewest-questions-first (§6.6), that the
onion/garlic/root-vegetable questions merged into one sentence (§6.5), and that
the message reads as normal rather than as a failure (§7.2). That run is the
proof the feature works for a strict profile, not the proof it does not.

**11.5 Dark-photo tests.** Several of the thirty photos must be genuinely dim,
and at least one of each failure in §3.6a — small-and-sharp, large-and-blurry,
small-and-blurry. Check two things: that partial reads come back with the
readable dishes rather than a refusal (§3.6), and that the retake advice sent
matches the actual problem. Wrong advice makes the second photo worse than the
first.

**11.6 Brightening.** Run the dim photos with and without the Cloudflare
brightening step (§3.7). Keep it only if it measurably lifts dishes into the
readable range.

**11.7 Ship gate:** zero invented dishes on the test set, and no
description-attachment error that produces a wrong "fits you".

---

## 12. Build order

Ordered by dependency, not by size. Three things gate everything and none of
them are code — they are first on purpose.

### Step 0 — the four blockers (not code)

Nothing downstream can be judged without these, and all four are cheap.

| # | What | Why it blocks |
|---|---|---|
| 0.1 | **Thirty menu photos** with the right answers typed by hand (§11.1). Non-Latin scripts, multi-column, chalkboards, photo menus, dim light, and one of each §3.6a failure | Every later step is unmeasurable without them |
| 0.2 | ~~Twenty label photos~~ **DONE — HalalBench, see §11.3b** | This is the batch that blocks a release — it protects a live feature |
| 0.3 | **Count what restrictions real users have set** — one Supabase query | Decides the risk columns in §5.1. The spec's list is a guess |
| 0.4 | **Confirm the two services**: a Google Vision key on the existing GCP project, and whether Cloudflare Images can brighten a photo fetched from WhatsApp (§3.7, open question 6) | Both are paid, and 3.7 has no fallback if the answer is no |

### Step 1 — a throwaway spike, half a day

Before building anything properly: run five of the photos from 0.1 through a
scratch script and look at what comes back.

The point is to find out whether §3.2's fields are the right fields. Everything
after this assumes a shape, and assuming the wrong one is expensive to unpick
later. Expect to change §3.2 as a result — that is the spike working.

Throw the script away afterwards. It is not the reader.

### Step 2 — reading (the risky part)

| # | What | Notes |
|---|---|---|
| 2.1 | Extend `SCAN_TOOL`: `menu` in the `kind` enum, plus the §3.2 fields | `tests/identify.test.js` asserts the enum exactly and will fail — that tripwire is working; update it deliberately, with a comment |
| 2.2 | **The label regression run** (§11.3a) | Ships *with* 2.1, not after. Twenty labels, all still labels |
| 2.3 | The menu-or-label decision (§3.1) | Pure logic. Unit-testable, no photos, no API |
| 2.4 | The extraction call itself (§3.2, §4.1) | |
| 2.5 | The second reader — plain OCR (§3.3) | |
| 2.6 | Description-to-dish matching by position (§3.5) | Only the obvious-layout case. Do not build a layout engine |

### Step 3 — fixtures. Do not skip this one.

Run the thirty photos once and save what comes back: the extracted dishes, and
the raw signals that feed the confidence score (§11.1a).

**Everything after this point then becomes free to iterate on.** Skip it and
every later step needs live paid calls to test, which is how the ship gate ends
up skipped. It is the highest-leverage hour in this document.

### Step 4 — the confidence score (§3.4)

Tuned against the fixtures, offline, for free. Record the weights and threshold
next to the table version (§11.2a) — changing them changes every answer.

Settles before the tables, because which dishes we trust decides what the
tables are even asked about.

### Step 5 — the knowledge (§5)

| # | What | Notes |
|---|---|---|
| 5.1 | Columns, from 0.3's real numbers | Not from this document's guess |
| 5.2 | Table format + version stamp + the note-per-cell rule | |
| 5.3 | Name matching, including other spellings and scripts | The boring half, and the one that decides hit rate |
| 5.4 | ~40 dishes and ~20 cuisines | Claude drafts, a person checks the cells |

### Step 6 — deciding (§6)

All pure logic, all testable offline against step 3's fixtures.

| # | What |
|---|---|
| 6.1 | Read restrictions through `effectiveRestrictions`, filtered by §6.7 |
| 6.2 | Combine description → dish table → cuisine table (§6.2) |
| 6.3 | Sort into fits / ask / skip (§6.3) |
| 6.4 | Order both lists (§6.4, §6.6) |
| 6.5 | Build the questions — merge related rules, two maximum (§6.5) |

### Step 7 — wiring and messages (§7, §8)

| # | What |
|---|---|
| 7.1 | The Supabase table, with retention set at creation (§8.2a) |
| 7.2 | Two pending states, each bound to its own scan id (§8.2) |
| 7.3 | Journey and classify wiring — keep `classify.js` and `ALLOWED_JOURNEYS` in sync |
| 7.4 | The two result messages (§7.2), the empty case (§7.3), the menu allergy line (§7.5) |
| 7.5 | Dish card and the waiter sentence (§7.8) |
| 7.6 | Photo-quality handling and retake wording (§3.6, §3.6a, §7.11) |
| 7.7 | The follow-up loop (§7.9) |
| 7.8 | Cost controls (§10.1) — the photo hash especially, since it is money |

### Step 8 — measure, then decide

Run §11 in full. Then make the three calls this spec deliberately left open:

- Haiku or Sonnet, and vision-only or OCR-first (§11.3).
- Does the cross-check earn its place, or only lower confidence (§3.4)?
- Does brightening measurably help (§11.6)?

### Anywhere, whenever

**Dish-name logging (§8.3)** goes in with the first working read, whatever else
slips. It is two lines, and it is the entire growth plan for the tables. Every
scan that happens before it exists is a scan whose data is gone.

### What can be built while step 0 is outstanding

Only 2.3 — the menu-or-label decision. It takes the reader's *output* as its
input, so it needs no photos, no keys and no API calls, and it is the piece
carrying the most risk to a live feature.

Everything else waits. Building the tables or the sorter before the spike (step
1) means building against a guessed shape.

---

## 13. Deliberately not built

- **Multi-page collecting.** People photograph the section they care about.
- **Looking the restaurant up online.** We do not reliably know which
  restaurant they are in, names collide, and asking would be friction at the
  worst moment.
- **Recipe databases as a source of ingredients.** A recipe on the internet is
  weak evidence about this kitchen — the same problem `weakSource` exists to
  flag. Search may later be used to answer *what a dish is*, never *what is in
  it*.
- **A general menu layout engine.** See §3.5.
- **The Jain and BAPS custom-order flow** — "ask them to make you plain rice and
  roti". A real and probably valuable feature, but a different one. Note that
  Jain and BAPS users *are* served by this spec (§0.2); what is not built is
  the custom-order request, only the per-dish question.

---

## 14. Open questions

1. **Where does the confidence threshold sit?** (§3.4, §11.2a) Unmeasured.
   Too high and real dishes get demoted to "ask" and the shortlist empties;
   too low and invented dishes reach it. Which signals actually carry weight
   is also unknown — DoorDash found photo quality mattered most, but their
   photos are taken by restaurant staff, not by a traveller in dim light.
2. **Which risk columns?** (§5.1) Must come from real user data, not from this
   document's guess.
3. **How often is the layout "obviously simple"?** (§3.5) If it is rare, we
   almost never use descriptions, and the tables carry everything.
4. **Restaurant allergen charts.** In the UK and EU restaurants must provide
   allergen information and some publish it. Where that exists it beats every
   guess here. Not investigated.
5. **Google Cloud access.** Vision needs a GCP key. The app already uses Google
   Places, so a project likely exists — unconfirmed.
6. **Does Cloudflare brightening work here?** (§3.7) Two unknowns: it is a paid
   feature, and it must apply to a photo fetched from WhatsApp rather than only
   to images served through our own domain. Cheap to test, and it is the only
   way to actually process an image on this stack. Test it early.
7. **Do the retake asks work?** (§3.6a) A person at a table may simply give up
   rather than take a second photo. Measure how often a retake is asked for and
   how often one arrives — if it is rare, put the effort into §3.7 and the
   confidence score instead.
8. **WhatsApp message costs** are not priced in §10. §7.2 sends two messages
   per scan, not one.
11. **Does §10.1 hold the cost down?** The 1.5-cent best case and the 5-cent
    honest case are both estimates. Measure the real spread once the reading
    works, before promising anyone a number.
9. **Does anyone find it?** (§7.12) One mention after a label scan is the whole
   discovery plan. If menu scans stay near zero, the feature is fine and the
   telling is broken — measure those separately before changing the feature.
10. **Known limit, accepted:** on a non-Latin menu there is no way to ask about
    a dish we did not shortlist (§7.7). The fix is §16.2, deliberately not
    built. Watch for people replying with dish names we cannot resolve.

---

## 15. Prior art — what we looked at and what we took

Reviewed 2026-09-07. Recorded so nobody re-does this search, and so the
borrowed decisions carry their reasons.

### 15.1 DoorDash — the architecture we copied

`careersatdoordash.com/blog/doordash-llm-transcribe-menu/`

A production system transcribing restaurant menu photos at scale. Their
pipeline: validate the photo → read it (OCR plus a language model, later a
vision model too) → **a separate guardrail model predicts whether the reading
is trustworthy** → confident readings publish automatically, unsure ones go to
a human.

**Taken:** the guardrail idea, which is now §3.4. Trust is scored from
measurable signals — photo quality, OCR confidence, structural completeness —
rather than from asking a reader how sure it feels. They also found a plain
decision tree beat neural networks here, which is why §3.4 is a weighted sum
and not a model.

**Taken:** running both readers and letting the confidence layer arbitrate.
Vision models read layout better; OCR is steadier on bad photos.

**The one difference:** their uncertain cases go to a human reviewer. Ours go
to the waiter. Same shape, and ours is free — which is why a low score in §3.4
never has to delete anything.

**Confirmed, not guessed:** their three failure modes are multi-column
layouts, cropped photos, and poor lighting. Those are exactly §3.5, §3.6 and
§1.1. Useful to know a system at their scale hit the same three.

### 15.2 MenuGenie — MIT licensed, aimed at the same user

`github.com/karangupta8/MenuGenie`

A traveller-facing menu reader: OCR plus a language model, translation,
allergen flags, dietary labels. MIT licensed, so its logic is legally reusable.

**Taken:** ingredient explanations (§3.2, §7.5). Their output explains
unfamiliar words in a description, which is exactly what a traveller needs and
which this spec had missed.

**Confirmed:** they keep the original *and* the translated form of both the
dish name and the description. Same conclusion §4.1 reached independently.

**Confirmed:** their model never sees the photo — OCR reads it, the model only
structures the words OCR found. A working example of the third arrangement in
§3.3, which is why §11.3 tests it.

**Deliberately NOT taken:** their model decides the dietary answer directly —
it outputs `vegetarian: true`, allergen lists, even calorie estimates. That is
the one thing this app must never do: a verdict comes from code reading the
user's own profile, never from a model's opinion. Their schema is a good
reading format and a bad deciding format; §3.2 takes the first half only.

**Also not taken:** they ask the model to score its own confidence 0–100.
§3.4's approach — scoring from measurable signals — is the better answer to the
same question, and the contrast is the reason it is written down here.

### 15.3 Plate Parser — not usable, but it pointed at DoorDash

`github.com/easycase00/Plate_Parser_Menu_AI`

A student project: EasyOCR, OpenCV image cleanup, a Groq model for structuring,
MongoDB. Its cleanup steps (greyscale, denoise, sharpen, straighten) are a
sensible checklist but need OpenCV, which cannot run on Cloudflare Workers. Its
real value was citing DoorDash.

### 15.4 OCR-menu — dead end

`github.com/salvogalati/OCR-menu`

Seven commits, no stars, no accuracy numbers, API tokens pasted into the
source, and it runs a model that needs a GPU. Nothing usable.

### 15.5 Menu Decoder — the closest competitor

`hellosafelyfed.appforgelabs.com/menu-decoder/`

A shipping product doing nearly what this spec describes: photograph a menu in
any language, red/yellow/green per dish, translated questions for staff, 40+
languages, 50 scans a day.

**Not a source for our tables** — see §5.5. Their answers carry no sources, so
copying them means inheriting their mistakes with no way to tell the sound rows
from the shaky ones, and bulk-copying a paid product's output is a
terms-of-service and database-rights problem. Comparing a handful of dishes to
find gaps in our own table is ordinary competitor work and is fine.

**Where we differ:** they ask a new user their restrictions once. This app
already knows — the tags, the personal rules, the traditions, the scan history.
That profile is the advantage, and §6.1 is what makes sure we actually use it.

---

## 16. After version 1 — two experiments worth an afternoon each

Not in the build. Recorded because both would change how the feature feels, and
both are cheap to test once the reading works.

### 16.1 Send the photo back with the good dishes marked

We know where every dish sits on the page (§3.2's `box`). We could send the
person's own photo back with the three shortlisted dishes marked.

This answers "which of these can I eat" the way a person actually thinks about
it — by pointing at the thing in their hands. No reading, no scrolling, no
translating. It works identically in every language, which is more than the
text version manages.

**Two versions, one easy and one uncertain:**

- **Crop.** Send back a small crop of the menu showing just that dish's line.
  This is only a crop; Cloudflare Images does it trivially and the existing
  barcode path already crops images. Instantly recognisable, needs no reading.
- **Mark the full page.** Cloudflare Images can draw one image over another at
  a given position and size, so in principle a translucent box over each dish's
  coordinates. Plausible, **unverified** — do not plan around it until someone
  has actually done it.

Test the second; keep the first as the fallback. If the marked page works, it
is the best thing in the feature.

### 16.2 A close-up photo instead of typing a dish name

§7.7's typed escape hatch does not work on a non-Latin menu — someone looking
at ผัดกะเพรา cannot type it and does not know its name.

The fix is a second photo of just that one line, which we read on its own.
Reading one dish from a tight crop is the easiest reading job in this whole
document, and it reuses §3 unchanged.

Deferred deliberately: §0.4 says they usually have a few minutes, and the
shortlist plus "check another dish" covers most of the need. Revisit if the
logs show people asking about dishes we did not shortlist.
