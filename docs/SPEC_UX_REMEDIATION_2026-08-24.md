# SPEC — UX remediation, 2026-08-24

Status: proposed, not built
Owner: Parth
Source: design review 2026-08-23/24, items 1, 2, 6, 8, 9, 12, 13, 14, 15, 17, 18,
19, 20, 21, 22, 24, 26, 32, 38, 39, plus two added on 2026-08-24 (hedges, escape
from a waiting question)

---

## 0. Scope

### In

Twelve workstreams, W1..W12 below.

### Hard constraint, applies everywhere in this spec

**Do not touch the verdict message or "Explain more."** Nothing in
`verdict.js`, and nothing in the explain-more snapshot path, is modified by any
workstream here. Where a fix would have reached into either — the allergy
self-check line in W10 is the only case — that portion is dropped, not deferred.

The verdict voice is the reference every other surface moves toward (W4). It is
already right; the work is elsewhere.

### Out, and removed from this spec everywhere

- **Pachkhan, tithi, sunset.** Not worked on. Where a fix would have touched
  them (the `routeFallback` widening, calendar-driven reminders, the
  `CLAUDE_UNAVAILABLE` call sites in `rebuild-sunset.js` and `rebuild-tithi.js`),
  that portion is dropped rather than deferred. Item 10 and item 11 from the
  review list are cut entirely.
- **Gujarati / Hindi rendering.** Items 28 and 29 are cut. The code-rendered
  verdict stays English-only. Do not add i18n scaffolding "for later" — it
  changes the shape of every string constant touched below.
- **Screen-reader / VoiceOver pass.** Item 31 is cut.

### Deferred, not cut

**W4 (voice) runs last**, after every other workstream. It is prompt-only, it
has no test coverage, and under the hard constraint above it cannot touch the
verdict at all — so it is the cheapest thing to delay and the most expensive
thing to verify. Nothing else in this spec depends on it.

### Already answered — item 37

Both questions resolved 2026-08-24, from the owner. Recorded as **owner
judgement, not a pasted query result** — if either turns out to be wrong, the
sections that lean on them are named below.

**1. Most users will never set a diet.** Disclosure mode is the majority
experience, not a waiting room people pass through. Consequences: W5's
completion rule (§W5), and the welcome's promise (§W3).

**2. Users do not abandon during the wait.** The ~11.5s scan is tolerated. This
closes an assumption that had been carried unmeasured for months. Consequences:
W1's deploy-day cost is acceptable (§W1), and W7's argument shifts off "they
already waited" (§W7).

---

## 1. What is already built

The single most useful finding of the evaluation: five of the twenty items are
substantially built, and two others are built better than the backlog claimed.
Specifying them as new work would have produced duplicate mechanisms.

| Item | Actual state |
|---|---|
| 1 verdict consistency | **Built, with a known trade-off that is the bug.** `verdict-cache.js` exists: 90-day TTL, profile fingerprint, `ruleSetVersion()` auto-invalidation, 11 documented schema versions. |
| 2 low confidence | **Built.** `weakSource` and `coverageInsufficient` both downgrade to ❓ and attach a reason. The third case (unstable extraction) is not a confidence problem after all — W1's rewrite makes it a non-event, since noise no longer changes the answer. Nothing to add. |
| 18 ask-fatigue ceiling | **Half built.** `COOLDOWN_SCANS = 2` already suppresses the opening rung of *any* ask after a negative answer. Missing: a cap for a user who keeps answering yes. |
| 20 typed-phrase coverage | **Stronger than the backlog says.** `route-profile-fallback.js` (Haiku, 6 labels) landed recently, alongside `route-fallback.js`. `classify.js` also defaults to `food`, not rejection. |
| 21 dead-end floor | **Mostly a non-issue.** Same reason. The one true dead end is the `offtopic` reply. |
| 26 empty states | **Built.** `scan-list.js:67` and `profile-view.js:67` both have written empty states. |
| 24 photo guidance | Reactive copy is built and good (`rebuild-food.js:1239`, `:1248`). Only the proactive line is missing — folded into W3's single welcome line. |
| escape from a question (W11) | **4 of 24 built** — and all four are destructive confirmations. The 20 everyday ones have none. |
| hedges (W10) | Four exist. Two fire on every reply (in scope); one is fasting-only (dropped journey); one is verdict-only (hard constraint). |

Everything else is genuinely absent.

---

## W1 — Verdict consistency (items 1, 2 — item 2 needs no build)

**Priority: first. Nothing else on this list matters if the same packet gives
two answers.**

### Built

`verdict-cache.js`. `buildCacheKey(productName, taggedIngredients, profile)`
composes: schema version, rule-set hash, product identity hash, profile
fingerprint hash.

### The bug, in the code's own words

`productIdentity()` was changed on 2026-08-19 to append the full ingredient
fingerprint to the name segment. Its comment states the trade-off plainly:

> The deliberate cost: OCR/extraction noise on a re-scan of the SAME unchanged
> label can also miss the cache — that re-scan re-evaluates, which is never
> wrong, just not cached.

"Never wrong" is the incorrect claim. A re-evaluation from a noisy extraction
produces a *different verdict*, which is exactly the live symptom already
recorded: the same label re-scanned twice gave different violations. The
change bought reformulation detection and paid for it with the consistency
guarantee the module exists to provide.

Second, smaller gap: `rebuild-food.js:1774` refuses to cache when
`weakSource || coverageInsufficient`. So the least reliable reads — the ones
most likely to vary — carry no consistency guarantee at all.

### Design — key on the PRODUCT, escalate on new danger — BUILT 2026-08-24

Two earlier drafts were wrong and are recorded here so they are not retried.

**Draft 1 — fuzzy similarity on ingredient names.** Rejected: a tuning knob
and a blocking measurement for a problem with an exact answer.

**Draft 2 — key on the tag set.** Rejected by data. It fixes product-NAME
noise but not the actual bug, which is that the tags themselves wobble.
Measured on production `scan_history`, repeat scans grouped by product:

| Product | Scans | Distinct tag sets |
|---|---|---|
| Made Good Chocolate Chip | 6 | 3 |
| Health-Ade Ginger Spice Kombucha | 6 | 3 |
| Kettle Air Fried Sea Salt & Vinegar | 6 | 2 |
| Tillamook Mexican Blend Shreds | 5 | 2 |
| Solely Fruit Gummies Mango & Guava | 3 | 2 |
| Santitas White Corn Chips | 2 | 2 |
| Mezcla / Culture Pop / Goodles | 2–6 | 1 |

**Six of nine** repeat-scanned products read differently at least once.
Santitas produced two readings in two scans. Extraction instability is the
normal case, so anything derived from a single read is the wrong key.

**Shipped design.**

- **Key** = product identity (UPC when read, else the name lowercased and
  stripped to letters and digits) + profile fingerprint + `ruleSetVersion()`.
  No ingredients. No `opts`.
- **Stored value** = `{ evald, ingredients }` — the verdict, and the tagged
  list it was computed from.
- **On a hit**, serve the stored verdict verbatim. That is the guarantee.
- **One escalation**: this read found a **dictionary-sourced** tag the stored
  verdict never accounted for. Re-evaluate on `mergeIngredients` — this scan's
  list plus any stored ingredient whose tag this scan missed — so an earlier
  violation is never lost to a later omission.

The asymmetry runs one way on purpose: fewer tags means a missed read, serve
stored; a new tag means escalate. A stale ✅ over a freshly-seen allergen is
the one outcome worth breaking consistency for.

**Model-guessed tags never escalate.** A dictionary hit means the alias was
literally on the label; a model tag is a reading of a blurry panel. Letting a
guess escalate would pin a wrong ❌ on a product for the full 90-day TTL, with
no way for the user to clear it.

### Known limit, stated not hidden

Name normalization does not rescue a misread *letter* — "Glucoe" vs "Glucose"
still produces a different key and therefore a miss. That is a lost
consistency guarantee, not a wrong answer. Fuzzy name matching has its own
false merges; revisit only if repeat-scan misses appear in traffic.

A reformulation that REMOVES an ingredient no longer triggers a fresh
evaluation on its own — only the 90-day TTL clears it. That is the safe
direction: the stale answer is the more cautious one.

### Caching the uncertain reads

**Reversed 2026-08-24 — the spec was wrong and the existing code was right.**

An earlier draft proposed putting `weakSource` / `coverageInsufficient` in the
key and caching those reads. Reading the call site showed why that would
break working behaviour. `rebuild-food.js` deliberately lets a weak
Brave-sourced scan **hit** a strong label-sourced entry (real label data
already read beats web copy read now) while never letting it **write** one.

Putting the flags in the key gives the weak scan its own slot: it stops
finding the good answer, and starts pinning weak ones. The exclusion stays
exactly as it was.

### Not telling the user — decided 2026-08-24

An earlier draft added a line when a re-scan differed from the stored read
("this label reads differently than last time"). **Dropped**, for two reasons:

1. There is no action the user can take on it. It reports our uncertainty and
   hands them nothing to do with it.
2. It would have to render inside the verdict message, which §0 forbids. The
   earlier draft asked for something the same spec banned.

Consistency still works. The user simply is not told when a re-read differed.

### What breaks

- **`CACHE_SCHEMA_VERSION` must bump** (v11 → v12). Every key this deploy
  produces changes, which is the intended self-invalidation.
- **Deploy-day cost — costed, and acceptable.** The bump invalidates every
  stored verdict at once, so the next scan of every product re-evaluates: a
  one-off spike in Claude calls and in per-scan latency. Item 37 settled the
  half that mattered — users do not abandon during the wait — so the latency
  half is tolerable. The spend half is real but bounded by the 90-day TTL
  turnover it would have paid anyway. Ship it; do not schedule it for a
  high-traffic moment.
- **`tests/verdict-cache.test.js` needs rewriting**, not extending —
  `buildCacheKey`'s inputs change shape.
- **`isUncertainOnly` becomes load-bearing for caching**, not just for
  verdicts. Any future change to it silently changes cache behaviour too.
  `ruleSetVersion()` hashes `watchlist.js` and the thresholds, so a
  `MODEL_VERDICT_CONFIDENCE` change already self-invalidates — but a change to
  the *function's logic* does not. Note it beside the existing
  `CACHE_SCHEMA_VERSION` changelog, which documents this exact blind spot
  twice already (v9→v10, v10→v11).
- The 90-day TTL with no early invalidation is unchanged and remains the
  backstop.

### How we know it worked

Retroactive check, before writing any code: `scan_history` already stores
`flagged_tags` per scan. Group by `product_name` (or `upc`) and check whether
repeat scans of the same product produced stable tag sets. That validates the
design against real traffic — and it is possible today, which the fuzzy-
similarity design was not: `scan_history` never stored ingredient lists, so the
measurement that draft called blocking could never have been run.

Live acceptance, on staging:

1. Scan a label. Note the verdict.
2. Re-scan the same label from a different angle, in different light. **Same
   verdict, and `cache=hit` in the `[perf]` log line.**
3. Scan a product with a genuinely different recipe. **Fresh evaluation,
   `cache=miss`.**
4. Scan a product where the panel is half cut off. **Cached with the
   `coverageInsufficient` hedge intact; re-scanning it hits.**

---

## W2 — Restaurants honour the profile (item 6) — BUILT 2026-08-24

### Built

`rebuild-restaurant.js` on the shared `cityJourneyClaims` core.
`restaurantDietTag(user)` reads `religious_overlay` and `base_diet` only, and
returns one search string. `formatPlaces()` renders name, address, phone,
website, rating, open-now — straight from Google Places.

### Gap

`effectiveRestrictions(user)` is never consulted. A user who spent five scans
teaching Samta about a peanut allergy gets a restaurant list that has never
heard of it.

### Design — shipped as disclosure only, not two changes

The spec's "feed the profile into the search term" half was **not built as
originally worded**. Reading the non-goal below during implementation showed
it cuts against itself: putting allergy words into the Google Places text
query does not filter anything — it is Google full-text-matching a business
description — so it would produce the exact "looks checked, isn't" list the
non-goal forbids. Building it would have shipped a violation of the rule
sitting three lines below it in the same spec.

What shipped instead: `allergyDisclosure(user)`, appended once, after real
results only — `"I can't see their kitchen — worth asking about peanut when
you call."` `restaurantDietTag`'s existing diet-tag search term is the only
"feed into search" that happens, and it predates this workstream.

**Which restrictions get named — corrected mid-build.** The first version
matched on `TAGS[tag].tier === TIERS.ALLERGY` against each restriction's
`violatingTags`. That over-fired: a vegetarian/eggless base-diet restriction
legitimately lists `egg` among its `violatingTags` (it restricts
egg-containing products), so every plain vegetarian user got told to "ask
about egg" — noise on the majority of users, not the declared-allergy minority
the disclosure is for. Caught by the test suite before shipping (8 of 9 new
tests failed on the tier-based version).

Rewritten to match on the restriction's own `category` field against
`profiles.js`'s `ALLERGY_ONLY_CATEGORIES` — the existing, reviewed constant
(`peanut`/`tree_nut`/`sesame`/`soy`/`shellfish`/`egg`/`gluten_free`) that
`hasConfirmedAllergy` and `select-apply.js` already use for exactly this
distinction: a category only reads this way when the user explicitly
confirmed the allergy itself, never as a side effect of a diet pick.

### Explicit non-goal — this is why half 1 was dropped, not merely narrowed

Never present a restaurant as allergy-safe. A list that *appears* filtered but
is not is worse than one that visibly is not — it converts a user's caution
into misplaced trust, which is the failure this whole product exists to
prevent.

### What broke, and what's covered

`tests/rebuild-restaurant.test.js` gained 17 tests (was 5): `restaurantDietTag`
unchanged, plus `allergyDisclosureNames` (empty for disclosure mode, empty for
plain vegetarian/vegan, names a confirmed allergy however it was set — picker
or free text, dedupes, does NOT fire on a base-diet side effect) and
`allergyDisclosure` (empty string, names the allergy without ever implying a
guarantee, joins multiple allergies in one line). The shared city-journey core
(`rebuild-city-journey.js`) was not touched — the change stayed inside
`rebuild-restaurant.js`'s own `answer()`, as scoped.

---

## W3 — First contact (items 8, 9, 12, 13, 15, 24) — BUILT 2026-08-24

All six items shipped across two passes the same day. Item 15 (emoji) moved to
W12 earlier and is unaffected here.

### Built

`WELCOME_OPENING` is shared verbatim by `getWelcomeMessage()`,
`getCapabilitiesMenu()` and `getAboutMessage()` — one constant, deliberately.
The image-first path already skips the menu (`worker.js:463`) and folds a
short identity line into the verdict instead.

### Where the welcome actually fires — three sites, none user-aware

| Site | Trigger | Gated on new user? |
|---|---|---|
| `worker.js:464` | First message ever, when it isn't a photo | Yes — inside `createUser` |
| `commands.js:558` | `isHelpRequest` — "help", "what can you do" | **No** |
| `commands.js:1205` | `isBareGreeting` — "hi", "hello", "namaste" | **No** |

All three send the identical `getCapabilitiesMenu()` with `getWelcomeMessage()`
as the text fallback. Site 3 is why a regular gets the beginner welcome, and it
is the same call as sites 1 and 2, which is why it went unnoticed.

Target behaviour:

| When | What they get |
|---|---|
| First message ever, any kind | The welcome — one action |
| First message carries a real question | The answer only, no menu on top |
| Asks for help, any time | The menu |
| Bare greeting from a known user | Short returning line, not the welcome |

### Gaps

- **Text-first new user gets both** the capabilities menu and their answer, as
  two messages. Their actual question arrives underneath a menu they did not
  ask for. The image path was fixed for this exact reason; the text path was
  not.
- **No returning-user variant.** `isHelpRequest` and a bare greeting both send
  `getCapabilitiesMenu()` unconditionally. Eighty scans in, "hi" returns
  "Try this: send a photo of any food label."

### `message_count` cannot be used to tell new from returning — confirmed, worked around, NOT fixed

`message_count` is incremented in exactly **one** place: `buildHistoryUpdate`
(`utils.js:73`). The picker paths in `pending-registry.js` do not write
history, so a user who tapped through five setup questions has a
`message_count` that barely moved.

**Shipped: `last_message_at` used instead**, exactly as this spec proposed. It
is stamped on every existing user's every message unconditionally
(`worker.js`), and read here BEFORE this request's own stamp lands (that write
is deferred via `ctx.waitUntil`, not synchronous) — so its presence reliably
means "this phone number has messaged before."

**Not fixed: the underlying inconsistency.** This sidesteps the broken signal
for this one use; it does not repair `message_count` itself, and nothing else
in the app that might rely on it was audited. Still owned by W11's history
work, per the original note here.

### Shipped: items 8 and 9

**Item 8 — the collision.** `worker.js`'s new-user block now computes
`isRealQuestion` (text, non-empty, not a bare greeting, not a help request —
the exact inverse of the existing `isJustGreeting` check, reused rather than
re-derived) and skips the menu send when true. A new user's first real
question gets answered once, not buried under a menu.

**A gap the fix itself created, closed in the same pass.** Skipping the menu
means the identity line that used to come from the menu is simply gone unless
something replaces it. `rebuild-food.js` already had exactly this mechanism
for the image path (`imageIntro`, gated on `messageType === 'image'`) — widened
to `newUserIntro`, covering `'image'` OR `'text'`. **A second, separate copy of
the same gate was needed** for the known-ingredient fast path ("is honey
vegan?"), which bypasses the main tagging pipeline entirely and builds its own
`verdictMsg` — found by tracing every `sendMessage` call reachable from a
first-ever text message, not by inspection of the main path alone. Two call
sites, same guard, same copy.

**Item 9 — the returning-user greeting.** `onboarding.js` gained
`getReturningGreeting()`: same rows and button label as `getCapabilitiesMenu()`
(still useful taps), body replaced with one line that does not re-introduce
Samta. `commands.js`'s bare-greeting handler branches on `!!user?.last_message_at`.
`isHelpRequest` ("help", "what can you do") is **unaffected on purpose** — the
target table says "asks for help, any time → the menu," so only the bare-
greeting branch was touched.

### Shipped, second pass: items 12, 13, 24 — the copy rewrite

**Item 12 (cut to one action) + item 24 (photo tip), together.** The old body
taught five things in sequence before the user had done anything: greeting,
try-this, a profiling nudge, a four-line "you can also" list, "type in your
own words." Users scan and satisfice — they act on the first plausible
instruction, so everything past line one was mostly unread anyway. New body
teaches exactly one action, with the framing tip folded into the same
sentence: *"Send a photo of any food label — fill the frame with the
ingredients list — and I'll check every ingredient against your rules."* The
tip previously existed only in the REACTIVE blurry-photo retry copy
(`rebuild-food.js`), arriving after a wasted scan; it now arrives before one.

**Item 13 (stop the two bodies drifting), fixed structurally, not just for
now.** `getWelcomeMessage()` no longer contains its own text. It calls
`getCapabilitiesMenu()` and renders `menu.body` plus its rows as plain-text
bullets. This was the fix the design called for and more than a copy edit: the
two bodies **cannot drift again** by construction — editing
`getCapabilitiesMenu()` moves `getWelcomeMessage()` with it, since there is no
longer a second draft to fall out of sync. (Confirmed this was true drift, not
theoretical: the two bodies' "you can also" lists named different things —
sunset/restaurants/swap vs. swap/medicine/restaurants/my-scans — before this
fix.)

**Scoped out, on purpose:** the "you can also" content is not relocated to a
post-first-scan message. That's a real, separate feature — a new send trigger
plus a one-time flag to avoid repeating it every scan — not a copy edit, and
it has no settled shape (what exactly does it say, and exactly when does it
fire — folded into the verdict, or a second message?). Building it without
that decision risks shipping the wrong shape of something that then has to be
undone. Flagging rather than guessing.

### What broke, and what's covered

`tests/onboarding-footer.test.js` was **rewritten, not patched** — its old
assertions tested content that was deliberately removed (bullet-list length,
"covers sunset/swap/restaurants as examples"). New assertions check the
actual design constraints: exactly one written action, the photo tip present,
`getWelcomeMessage()` provably derived from `getCapabilitiesMenu()` rather than
independently authored, and the returning-greeting tests carried over from the
first pass. `tests/buttons.test.js` and `tests/answer-engine.test.js` needed no
changes — both were checking structural invariants (`WELCOME_OPENING` prefix,
row ids routing correctly) that the rewrite preserved. Full suite: 2,641 passed
(was 2,638 after the first W3 pass).

### What broke, and what's covered

- `tests/rebuild-food.test.js` gained 2 tests on the fast-path intro (a new
  user gets it, a returning user does not) — the only place a change here
  could silently regress into "menu skipped, no introduction, and no test
  would know."
- `tests/onboarding-footer.test.js` gained 3 tests on `getReturningGreeting()`.
- New file `tests/commands-greeting.test.js` (4 tests), mirroring
  `commands-compare.test.js`'s fetch-stub pattern: the default-to-full-welcome
  safety net when `last_message_at` is absent, the returning short line when
  present, the rows surviving the switch, and "help" staying unaffected.
- Full suite: 2,638 passed (was 2,629 before this workstream).
- WhatsApp list-row titles cap at 24 characters — untouched by this pass,
  still relevant once the copy rewrite happens.

---

## W4 — One voice (item 14) — *runs last*

### Built

Two complete and internally consistent voices. `prompts.js` specifies the
conversational one: 3-line maximum, no preamble, "warm friend", one relevant
emoji, a mandatory affirming close, and a well-drafted ONE CLOSE PER RESPONSE
rule. `verdict.js` renders the other: fixed sentences, five sanctioned
symbols, no decorative emoji, `SYMBOL` and `CALL` as closed sets.

### Gap

They are different products. A user who scans a label and then asks a question
crosses a seam.

### Design

Make the verdict voice the reference and pull the prose toward it. Concretely:
drop the *mandatory* affirming touch (keep it permitted), keep the one-close
rule, keep the 3-line budget.

**The verdict itself is not touched.** `verdict.js` — `SYMBOL`, `CALL`,
`WEAK_SOURCE_DISCLOSURE`, the Contains/Might-have rule — is the reference, not
the subject. Same for the explain-more path. All changes are confined to
`prompts.js`.

### What breaks — and why this is the riskiest item to verify

This is prompt-only. No unit test covers model output, so **nothing in the
suite will catch a regression here.** It can only be verified by messaging the
staging bot. Budget live-testing time explicitly; do not treat a green test run
as evidence this worked.

`RULESET_VERSION` in `prompts.js` must be bumped so the 1h shared prompt cache
does not serve the old rules.

---

## W5 — The ask layer gets a finish line (items 17, 18)

### Built

`ask-ledger.js` is well designed and does more than the review credited.
`BACKOFF_APPEARANCES = [0, 3, 8]` with permanent retirement past the end.
`MAX_SOFT = 2`. `COOLDOWN_SCANS = 2` already suppresses the opening rung of
*any* ask after a negative answer — a genuine cross-ask cooldown. `next-ask.js`
is pure, has a documented precedence, and enforces one ask per turn.

### Gaps

- **No completion state.** `DIET_CHAIN_BODY`'s "One more and you're set" is the
  only finish line in the product and it fires in one branch only.
- **No ceiling for a cooperative user.** Every backoff is keyed on negative or
  absent answers. Someone who keeps saying yes is asked something on every
  scan, indefinitely.

### Design — shaped by item 37 answer 1

**"A diet plus at least one rule" was the wrong definition** and is corrected
here. If most users never set a diet, that condition almost never fires: the
finish line would exist and nobody would cross it.

A diet is not required for a real verdict. `effectiveRestrictions` flips
`hasProfile` as soon as a single rule exists — `next-ask.js` records this
directly: *"flagging one ingredient flips hasProfile, so scan 2 is a real
verdict either way."* One rule is enough to leave disclosure mode.

- Define `profile_complete` as **a confirmed diet OR at least one rule**, or an
  explicit "I'm done". Under answer 1, the rule route is the one most users
  will actually take.
- On reaching it, send one confirmation naming what Samta now knows, and link
  the profile view (this is also item 19's delivery vehicle — see W6).
- `nextAsk()` returns `null` while complete. It is already pure and clock-
  injected, so this is testable.
- Global cap: at most N asks per M scans regardless of answer.

### Not blocked — split the two halves

Item 37 answer 1 also reorders the work. The two halves are no longer equal:

- **The finish line is the valuable half.** Build it.
- **The cap is the minor half.** It only bites on users who keep saying *yes* —
  the most engaged minority, and under answer 1 a small one. The existing ledger
  already handles the common case (backoff on silence and on a soft no).
  **Demote it; ship the finish line without it.**

Pick conservative values for N and M, keep them as two named constants in one
place, and revisit if the assumption proves wrong. Do not hold the workstream
for a number that changes two integers.

### If answer 1 is wrong

If most users *do* set a diet, this inverts: fatigue becomes the larger cost,
the cap gets promoted back, and the completion rule should tighten to "diet AND
one rule". Both are small edits — the design does not change shape, only its
two constants and one boolean.

### What breaks

`tests/next-ask.test.js`, `tests/ask-ledger.test.js`. Both test pure functions,
so they are cheap to extend — but `nextAsk`'s documented precedence chain
(cold-start offer > diet > variance > add loop > category) gains a gate above
all five, and that ordering is where a duplicate-ask bug already lived for a
month.

---

## W6 — Profile reachability and the one real dead end (items 19, 20, 21, 26)

### Built — more than the backlog claims

- `route-profile-fallback.js` (Haiku, closed set: `profile_view`, `reset`,
  `clear_allergies`, `rules_picker`, `diet_menu`, `add_allergy`, `none`) is a
  real safety net for unanticipated profile phrasings, and it is recent.
- `route-fallback.js` covers the food-vs-other misses.
- `classify.js` step 13 defaults to `food`, not rejection — an unmatched
  on-topic message becomes a food answer.
- Empty states exist: `scan-list.js:67` ("You haven't checked anything with me
  yet") and `profile-view.js:67` ("You haven't set a diet yet"). **Item 26 is
  done.** No work.

### Remaining gaps

- The profile is *findable*, never *offered*. There is no moment where Samta
  shows it unprompted.
- The `offtopic` reply is the one genuine dead end — it rejects with no next
  tap.
- Command phrasing has still never been audited against real phrasings.

### Design

- Offer the profile at the W5 completion moment and after any rule change.
- Give the `offtopic` reply a next action.
- Run a phrasing audit **scoped to in-scope journeys only**: food, restaurant,
  profile, account. Sunset, tithi and pachkhan phrasings drop out entirely.
  Treat the two fallback routers as the net, and use the audit to find what
  reaches neither.

### What breaks

`tests/command-phrasing.test.js`. Note that the audit's *output* is a list of
missing phrasings, not code — plan for a second pass to act on it.

---

## W7 — Recovery from our own failure (item 22)

### Built

`CLAUDE_UNAVAILABLE` (`claude.js:24`): *"Sorry — I could not process that right
now. Please try again in a moment 🙏🏾"*. Eight call sites across four files;
two of those files (`rebuild-sunset.js`, `rebuild-tithi.js`) are out of scope,
so in-scope work is `claude.js` and `rebuild-food.js` only. The photo-failure
copy for blurry panels and unreadable barcodes is already written and good.

### Gap

The reply does not say what happened, whether their photo survived, how long "a
moment" is, or give them a way to retry without re-sending.

Item 37 answer 2 shifts the argument here without weakening it. The original
case rested on "they already waited 11 seconds, and got nothing" — but users
tolerate the wait, so impatience is not the injury. **The injury is not knowing
whether their photo survived.** A patient user who re-takes a photo they did not
need to re-take is the failure this fixes.

### Design

Rewrite the string, hold the photo, offer a one-tap retry.

### Dependency — check before starting

Retry-with-held-photo sits on top of the `pending_photo` mechanism, which
`docs/PLAN_KV_STALE_READ_FIXES_2026-08-17.md` documents as **carrying a known,
unfixed live bug**. Building a retry affordance on a broken hold produces a
button that loses the user's photo, which is worse than the current apology.
Read that plan first and decide whether W7 absorbs the fix or waits on it.

### What breaks

`tests/hash-and-claude.test.js` asserts on the null sentinel and the string.

---

## W8 — Form contrast (item 32)

### Built

`PAGE_STYLE` in `select-form.js`: 44px minimum touch targets, `focus-visible`
outlines, a dark-mode block, `color-scheme: light dark`. Structurally sound.

### Gap

`#0a7` measures **2.99:1 against white** — fails WCAG AA. It is the fill of the
primary submit button (white text on it), the `.back` link, `.dot.filled`, the
focus outline, and the secondary dialog button. Against the dark background
`#121212` the same colour is 6.3:1 and passes.

### Design

Light mode → approximately `#067a55` (≈4.6:1). **Verify the replacement in dark
mode before shipping**: darkening a colour that currently passes at 6.3:1 on
`#121212` moves it the wrong way, and may require a separate dark-mode token
rather than one shared value.

### What breaks

Nothing under test. Visual verification only.

---

## W12 — Remove 🙏🏾 everywhere (decided 2026-08-24)

The decision is **everywhere**, not the welcome line. That makes this a
workstream in its own right rather than a clause inside W3.

### Actual size

**127 occurrences across 26 files.** Not the four surfaces named in the original
review.

| Group | Files | Count | Do it? |
|---|---|---|---|
| Ordinary user-facing copy | `commands.js` (20), `pending-registry.js` (31), `rebuild-food.js` (9), `worker.js` (12), `prompts.js` (8), `rebuild-city-journey.js` (6), and 12 more | **106** | **Yes** |
| Dropped journeys | 6 files | 18 | **No — out of scope** |
| Hard constraint | `verdict.js` (2), `verdict-eval.js` (1) | 3 | **No** |

**106 edits.** Not 127, and not 124.

### The 21 that stay, and why

Two separate exclusions, both deliberate:

- **Dropped journeys (18).** Out of scope per §0. An earlier draft of this spec
  argued for including them anyway, on the grounds that stripping an emoji is
  not really "working on" a journey. That was overreach — the scope decision
  was already made and this spec does not get to reopen it. They stay.
- **Hard constraint (3).** `verdict.js` and `verdict-eval.js`, untouched per §0.

### Known consequence — accept it or reverse the scope

The emoji will survive in the out-of-scope replies. A user who scans labels sees
it disappear; the same user asking about a fast still gets it. That
inconsistency is a real cost and it is being accepted knowingly, not overlooked.

If it turns out to matter, the fix is 18 one-character edits and can be done at
any time. Record the exclusion in DESIGN.md (W9) so it reads as a decision
rather than an unfinished job.

### What breaks

- **Some strings are structural, not decorative.** `whatsapp.js` carries one;
  check whether any WhatsApp template body was approved *with* the emoji in it.
  An approved template's text cannot be edited unilaterally — changing it means
  re-approval, and a mismatch sends nothing at all. Verify before touching that
  one.
- `prompts.js` (8) is prompt text and shares a block with W10 — do both in one
  pass and bump `RULESET_VERSION` once.
- Several are inside the AI's *instructions* ("end with 🙏🏾"), not inside
  literal replies. Removing the instruction changes model behaviour and cannot
  be verified by tests — staging only.
- Any test asserting on exact reply text will fail. Expect breakage across most
  of the 15 files in §12, not a targeted subset.

### Overlaps

- **W10** — same `prompts.js` block. One pass.
- **W3** — the welcome line is 1 of the 127. It stops being a W3 decision.
- **W7** — `CLAUDE_UNAVAILABLE` is being rewritten anyway. Write it without the
  emoji rather than stripping it twice.

---

## W10 — Cut two of the three hedges (added 2026-08-24)

### Built

A single reply can carry three separate "don't fully trust me" messages:

| Hedge | Lives in | In scope? |
|---|---|---|
| "For your allergy, double-check the printed label yourself" | `verdict.js:59` (`ALLERGY_SELFCHECK`) | **No — hard constraint** |
| "Formulations change — remind users to check current labels" | `prompts.js:49` | Yes |
| "You are never the final word — defer to elders" | `prompts.js:50` | Yes |
| "Your family's tradition may differ — confirm with your community elders" | `prompts.js:531` | **No — fasting block, dropped journey** |

A fourth hedge exists at `prompts.js:531`, but it sits inside the FASTING
use-case block and fires only on fasting questions. Fasting is out of scope, so
it is **not** part of this workstream and does not contribute to the
stacked-hedge problem on an ordinary scan.

W12 still strips its emoji — that is a separate job.

**Two lines are in scope: 49 and 50.** Both live in `CORE_IDENTITY`, which is
sent to every user on every reply, which is exactly why they stack.

### Gap

Each is defensible alone. Stacked, they read as a product that does not believe
itself, and readers skim past all three — so the hedging costs confidence
*and* fails to deliver the warning.

There is precedent for the fix inside the codebase: `ALLERGY_SELFCHECK_CALM`
was retired on 2026-07-28 for this exact reason, and `verdict.js` records the
reasoning — a warning that fires on every scan becomes wallpaper, so the one
time it matters it carries no weight.

### Design

Remove the two `CORE_IDENTITY` lines (49, 50), or gate them so they fire only
where they are load-bearing rather than on every reply.

The allergy line survives untouched. That is the right outcome independent of
the constraint: it is the only one of the three tied to a concrete risk, and
removing the other two is what restores its weight.

### What breaks

Prompt text only — **no test in the suite will catch a regression.** Verify by
messaging staging.

`RULESET_VERSION` in `prompts.js` must be bumped, or the 1h shared prompt cache
keeps serving the old rules to every user in the community.

### Overlap

If the 🙏🏾 decision in W3 turns out to mean "everywhere", it lands on the same
`prompts.js` block. Do the two together.

---

## W11 — One way out of a waiting question, and clean up after it — BUILT 2026-08-24

**Shipped, and closed as-is: the typed word only.** A tappable button was
scoped and explicitly declined by the owner (2026-08-24) — see "Decided
against: the button" below. Do not re-open this as a gap in a future review;
it is a decision, not an omission.

### Built

`pending.js:47`'s `ALLOWED_NEEDS` lists **24** pending shapes. Each arms the app
to read the user's next message as an answer to a specific question.

Exactly **4** offer a visible way out, and the pattern is not random — all four
are destructive yes/no confirmations:

| Pending | Escape offered |
|---|---|
| `delete_confirm` | "Cancel" |
| `reset_confirm` | "Cancel" |
| `rule_clear_confirm` | "Cancel" |
| `diet_switch_confirm` | "Keep current" |

The other 20 — the pickers and offers a user meets on ordinary scans — have
none. There *is* an invisible escape (an unrelated message clears the pending)
but nothing tells anyone it exists.

**The affordance is backwards.** The rare, deliberate, dangerous questions have
an exit. The everyday ones the user meets scan after scan do not.

### Real scope is smaller than 24

Five belong to dropped journeys — `fast_pick`, `upvas_pick`, `tithi_followup`,
`tithi_food_followup`, and `reminder_confirm` (reminders are settable only for
sunrise/sunset, both out of scope). Four already have the escape. **About 15
need it.**

### The half that matters — history

History is a rolling window of the **last 3 question/answer pairs**, flat
columns on the user row (`history_1_q/a` .. `history_3_q/a`), each truncated to
500 characters, written by `buildHistoryUpdate` and replayed to Claude on the
next message.

Two things do not line up:

1. **The question enters history.** `next-ask.js` merges the ask into the
   verdict body — one notification, not two — and the verdict *is* written to
   history (`rebuild-food.js:2516`).
2. **The answer usually does not.** The picker paths in `pending-registry.js`
   resolve taps without writing history.

So when a user ignores an ask and moves on, Claude's replayed history reads:

```
You:    [sent a photo of ...]
Samta:  Better skip this. Has egg. Want me to always flag peanut?
You:    is paneer ok
```

Claude sees a question it asked, immediately followed by what looks like the
answer. It has no way to know the question was abandoned. **This is happening
today, before any change.**

It is also non-deterministic: the 500-character truncation can push the merged
ask out of the stored entry, so whether Claude sees the dangling question
depends on how long that particular verdict was.

### What's actually done

**Half 1, the typed word — shipped.** `resolvePending` (`pending-registry.js`)
now checks for `cancel` / `nevermind` / `never mind` / `stop` **once, at the
shared dispatch layer**, before handing off to whichever of the 15 registered
handlers owns the pending. Not copy-pasted per handler — deliberately, to avoid
reproducing the exact drift ("Cancel" vs "Keep current") the existing four
confirmations already show.

**Excluded on purpose:** `delete_confirm`, `reset_confirm`,
`diet_switch_confirm`, `rule_clear_confirm`. Each already resolves ANY
non-"YES" text as its own cancel inside its own handler — `resolveDeleteConfirm`
is the pattern. Wiring a second, generic cancel into those risks two
mechanisms disagreeing rather than fixing anything.

**Half 2, the history note — shipped.** A cancelled question writes
`[declined to answer: <subject>]` to history via `buildHistoryUpdate`, keyed off
a short per-need label ("which diet you follow", "whether to flag an
ingredient", etc.) rather than the literal word "cancel" — so a later Claude
call sees a dropped question, not an answered one.

**The invisible escape is untouched** — an unrelated message still clears the
pending exactly as it did before. This adds an option; it removes nothing.

### Decided against: the button — owner call, 2026-08-24

The escape is a typed word, not a tappable button. The spec's original
language ("visibly-worded", "same position") implied UI; it was scoped —
there is no shared arm/send function, each of the 15 pickers calls
`sendButtons` or `sendList` directly with its own body and button set, and
several already sit at WhatsApp's 3-button cap, so a button pass touches all
15 arm sites individually, not the one dispatch-layer change that shipped —
and the owner declined it. **Not a gap to re-raise; a closed decision.**

The typed word ships as the complete fix. It is discoverable by pattern, the
same way `delete_confirm` already works today, not by seeing it on screen.

### A bug the tests caught before this shipped

The first draft called `updateUser` (writes Supabase) but never updated the
in-memory `user` object passed into the handler. Every other handler in this
file does both — see `resolveDeleteConfirm`. Without it, a same-request check
later in the same message would still see the pending as armed even though the
database had already cleared it. The new test suite caught this immediately
(4 of 8 new tests failed on the first run); fixed by mirroring the existing
`Object.assign(user, fields)` convention.

### What broke, and what's covered now

- `tests/pending-registry.test.js` gained 8 tests: dispatch clears the
  pending and replies; the three synonyms; case/whitespace insensitivity; the
  history note's shape; the four destructive confirms are unaffected; a real
  reply is never swallowed as a cancel; a non-text `messageType` (a tap) is
  never treated as a cancel.
- No other test file needed a change — `tests/pending.test.js`,
  `tests/category-ask.test.js`, `tests/commands-profile-edit.test.js`,
  `tests/rebuild-profile-update.test.js`, `tests/profile-view.test.js` all
  still pass unmodified. The predicted blast radius did not materialize
  because the change stayed inside `resolvePending`'s dispatch, never touching
  an individual handler's own matching logic.
- Full suite: 2,617 passed (was 2,610 before this workstream).

### Interactions

- **W5 shrinks this.** Fewer asks after `profile_complete` means fewer people
  ever get stuck in a question they did not want.
- **W3's `message_count` question is unresolved.** `tryCancel` writes history
  via `buildHistoryUpdate`, which is also what increments `message_count` — so
  a cancelled question now counts as a message, same as a real answer would.
  It does **not** fix the underlying gap: the 15 handlers' own successful-answer
  paths still write history inconsistently (some do, some rely on the caller).
  That audit was not part of this workstream and W3 should not assume it is
  done.

---

## W9 — Documentation (items 38, 39) — *write last*

### PRODUCT.md

Currently describes a Jain-community product centred on tithi, fasting and
calendar. The code defaults every new user to general disclosure mode and has
dropped tithi and pachkhan from the default menu; Jain is one row in a six-row
picker. It is the brief every design decision calibrates against, including
this spec, so being wrong is expensive.

### DESIGN.md

Does not exist. The decisions are real but live as comments scattered across
files. Sources to consolidate:

- `verdict.js` — the `SYMBOL` and `CALL` closed sets, and the recorded
  reasoning for keeping ❌ rather than softening it
- `prompts.js` — the 3-line budget, the ONE CLOSE PER RESPONSE rule, the
  follow-up-offer table
- `onboarding.js` — row ids are the option's own name
- `CLAUDE.md` — never number a user-facing option list, and why

### Why last

Both documents should record what shipped, not what was intended. Writing them
first guarantees a third artefact that drifts from the code, which is the
problem being fixed.

---

## 10. Sequencing

```
W1   verdict consistency       ← first, blocks nothing, matters most
W8   form contrast             ← independent, small, do anytime
W2   restaurants
W6   profile reachability
W11  escape + history cleanup  ← unblocks part of W3
W12  remove 🙏🏾 (106 edits)     ← do BEFORE W3/W7 rewrite the same copy
W10  hedges                    ← same prompts.js pass as W12
W3   first contact             ← uses W11's history fix; inherits W12
W5   ask finish line          ← finish line only; cap demoted (see W5)
W7   recovery                  ← blocked on the pending_photo bug check
W4   voice                     ← LAST; live-verify only
W9   documentation             ← after everything, from what shipped
```

W11 moves ahead of W3 because W3's `message_count` defect and W11's history
problem are the same root cause. Doing W11 first may remove the W3 decision
entirely.

W12 and W10 sit before W3 and W7 for a mechanical reason: both of those
workstreams rewrite copy that currently carries the emoji. Rewriting first and
stripping second means editing the same strings twice and risks reintroducing
it. W12 and W10 share the `prompts.js` block — one pass, one
`RULESET_VERSION` bump.

---

## 11. Blocking questions

**None. All four resolved 2026-08-24.**

1. ~~`🙏🏾` — welcome line only, or everywhere?~~ **Everywhere.** Now W12: 106 of
   127 occurrences, with dropped journeys and `verdict.js` / `verdict-eval.js`
   excluded. W3 unblocked.
2. ~~Item 37's numbers.~~ **Answered by the owner** — see §0. Most users never
   set a diet; users do not abandon during the wait. W5 rewritten around the
   first; W1 and W7 adjusted by the second. W5 unblocked.
3. ~~Fingerprint similarity threshold (W1).~~ **No threshold exists.** W1 keys
   on the canonical verdict input (tag + `isUncertainOnly`, plus the three
   `opts` flags). Nothing to tune, nothing to measure. W1 unblocked.
4. ~~Tell the user when a re-read differs?~~ **No.** No action available to
   them, and it would have required `verdict.js`. Dropped from W1.

### Assumptions this spec now rests on

Two, both from owner judgement rather than a query result. Named here so a
later reader can find what depends on them:

| Assumption | If wrong, revisit |
|---|---|
| Most users never set a diet | W5's completion rule and cap priority; W3's welcome promise |
| Users tolerate the ~11.5s wait | W1's deploy-day spike; W7's justification |

### The one item still waiting on work, not answers

**W7** — `pending_photo` carries an unfixed bug
(`docs/PLAN_KV_STALE_READ_FIXES_2026-08-17.md`). Check before building a retry
on top of it.

## 12. Test blast radius

Fifteen files touch in-scope surfaces:

```
tests/verdict-cache.test.js           W1 — rewrite, signature changes
tests/off-lookup.test.js              W1, indirect
tests/rebuild-restaurant.test.js      W2
tests/onboarding-footer.test.js       W3
tests/buttons.test.js                 W3
tests/answer-engine.test.js           W3
tests/next-ask.test.js                W5
tests/ask-ledger.test.js              W5
tests/command-phrasing.test.js        W6
tests/hash-and-claude.test.js         W7
tests/pending.test.js                 W11
tests/category-ask.test.js            W11
tests/commands-profile-edit.test.js   W11
tests/rebuild-profile-update.test.js  W11
tests/profile-view.test.js            W11
```

**W4, W8 and W10 have no test coverage.** W8 is verified visually; W4 and W10
are prompt text and can only be verified by messaging the staging bot. There is
no local dev server — staging is the test environment. Do not read a green suite
as evidence that any of the three worked.

## 13. Rules that apply across every workstream

Pulled from `CLAUDE.md` and the code, because more than one workstream below
can violate them:

- **Never number a user-facing option list.** A row or button id is the
  option's own name. Applies to W11's escape and W3's rows.
- **Never write `pending_action` directly** — always `serializePending` /
  `updateUser`. Applies to W11.
- **Never write `restricted_ingredients` / `ingredient_overrides` /
  `confirmed_profiles` directly** — go through `planAddRules` / `planUnflag`,
  and report `stillFlagged` / `refused` back to the user. Applies to W5, W6.
- **Bump `RULESET_VERSION`** on any `prompts.js` content change, or the shared
  1h prompt cache serves stale rules community-wide. Applies to W4, W10.
- **Bump `CACHE_SCHEMA_VERSION`** on any change to the cached verdict object's
  shape. Applies to W1.
- **A pending armed before a deploy must still resolve after it** (`city_pick`
  lives 7 days). Resolver changes are additive, never re-matching. Applies to
  W11.
