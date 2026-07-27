# Samta — code & architecture analysis

Read of `main` @ `5e97e50`: `worker.js` plus all 53 modules in `src/`
(10,789 lines), the test suite, migrations, `wrangler.toml` and CI. Every
claim below cites a file and line.

---

## Part 1 — What the system does

A WhatsApp bot that answers one question: **"can I eat this?"**

A user sends a photo of a food label (or types a product/ingredient question)
and gets back a verdict — ✅ Safe for you / ❌ Better skip this / ❓ Can't say
for sure — judged against a dietary profile the bot builds up about them over
time. Supported profiles are vegetarian, eggetarian, vegan, Jain, BAPS
Swaminarayan, halal, dairy-free, gluten-free, and five allergy categories
(peanut, tree nut, sesame, soy, shellfish).

Carried over from the pre-pivot Jain-only product, it also answers: sunset and
sunrise times, tithi/calendar questions, fasting (pachkhan) rules, Navkarsi
timing, restaurant and temple lookup, and scheduled fast reminders.

A user who has never set a diet still gets value on their first scan —
"disclosure mode" reports whether the product is vegetarian plus a list of
notable ingredients, and only *then* asks what they follow.

---

## Part 2 — How it does it

### 2.1 Runtime shape

A single Cloudflare Worker. No server, no framework, no build step, no local
runtime. `worker.js` is the webhook endpoint; `src/` is 53 plain ES modules.
State lives in Supabase (source of truth) with Cloudflare KV as a speed layer.
Two crons: a midnight calendar pre-warm and a 15-minute reminder dispatcher
(`worker.js:57-86`).

### 2.2 The request lifecycle

`worker.js`'s `fetch` runs a fixed sequence. Order is load-bearing:

1. **Verify** — `hub.verify_token` on GET; HMAC-SHA256 of the raw body on POST
   (`worker.js:106-117`).
2. **Normalise** — a button/list tap is converted to the exact text token the
   typed path already accepts (`worker.js:145-154`). Everything downstream is
   tap-agnostic. Genuinely elegant.
3. **Dedup** — Meta retries after ~20s; a KV `seen:<messageId>` key drops the
   duplicate before any spend (`worker.js:165-174`).
4. **Brakes** — three KV reads fired in parallel: a manual kill switch, a
   200/day per-user cap, and a global daily spend ceiling that degrades image
   scans first, then everything (`worker.js:205-246`).
5. **Classify** — `classify(text, hasImage)` runs *synchronously, before any
   I/O*, so the result can decide whether a pending-state read is even needed
   (`worker.js:264-267`).
6. **Phase 1 parallel I/O** — user, calendar, pending action and profile
   fetched together (`worker.js:281-288`), then reconciled against KV with four
   explicit cases including ghost-user eviction (`worker.js:295-334`).
7. **Dispatch** — early pendings → keyword commands → location pins → journey
   handlers (sunset, restaurant, city, profile, account) → profile-ask pendings
   → follow-ups → fasting menu → stale-pending cleanup → orphan guards.
8. **Catch-all** — anything unclaimed falls to `handleRebuildFood`.

### 2.3 Intent classification

`classify.js` is a single-pass, 26-regex classifier returning one structured
intent: `{ journey, params, prompt_blocks }`. Precedence is encoded purely by
position in the function — account (163) beats image (172) beats greeting (186)
beats bare topic (194), down to a default of `food` at line 404. The stated
contract is that nothing downstream re-reads raw text.

### 2.4 Pending state — the conversational memory

One validated JSON column, `users.pending_action`. `readPending` returns `null`
on any corruption, and `serializePending` refuses unknown needs or journeys
(`pending.js:44-51`). 18 need types are registered. This single record replaced
three colliding boolean flags, and the file comment names that as the whole
reason it exists.

### 2.5 The verdict engine — the actual product

This is the part worth understanding. It is a four-stage pipeline where **the
model does perception and code does judgment**:

```
Claude Haiku (vision)  →  ingredient list as JSON      [perception]
retagAgainstWatchlist  →  dictionary tags win          [reconciliation]
evaluateVerdict        →  pure function, no I/O        [judgment]
renderVerdict          →  pure assembler, no judgment  [wording]
```

- `watchlist.js` holds ~60 ingredient tags with aliases, a tier
  (allergy/religious/lifestyle), a veg status, and category membership.
  `TAGS`, `triggersForCategory` and `ancestorsOf` are all *derived* from
  `TAG_LIST` — category membership cannot drift from the dictionary
  (`watchlist.js:222-379`).
- `retagAgainstWatchlist` gives the dictionary authority; Claude's own tag is
  used only for words the dictionary doesn't know, and an invented tag is
  discarded outright (`ingredient-tagging.js:88-107`).
- `evaluateVerdict` walks the user's restrictions in priority order, applies
  overrides, and takes the worst case. Pure — no I/O, no model call.
- **The trust ladder** (`verdict-eval.js:73-82`) is the sharpest idea in the
  codebase. A dictionary tag can drive a hard ✅/❌. A model-sourced tag can
  only ever reach ❓ if it is allergy-tier, or if confidence < 0.8. Anything
  flagged `possibly_animal` (E471, "natural flavors") is always ❓. The
  system's confidence in an answer is explicitly tied to the provenance of the
  evidence.

### 2.6 Profile resolution

`effectiveRestrictions(user)` (`profiles.js:72-129`) composes five inputs —
`base_diet`, `religious_overlay`, `confirmed_profiles`, `restricted_ingredients`
and `ingredient_overrides` — into `{ hasProfile, profileLabel, restrictions[],
overrides }`. A default `base_diet` of vegetarian is deliberately *not* treated
as a confirmation, which is what keeps disclosure mode reachable
(`profiles.js:93-95`).

### 2.7 Progressive profiling

The product never front-loads a questionnaire. Instead:

1. First scan runs with zero questions.
2. Immediately after that first verdict, one diet ask rides on the same message
   (`rebuild-food.js:103-127`).
3. Thereafter, asks are *lazy and evidence-driven* — a category ask fires only
   once confirmed dictionary flags cross that category's `minConfirmed`
   discriminator threshold; a variance ask fires on the tag that just decided
   the verdict.
4. A strict "never two asks in one turn" precedence chain runs diet → variance
   → category → kitchen report (`rebuild-food.js:643-805`).

### 2.8 Cost engineering

Deliberate and pervasive: a two-block system prompt where the static block is
`cache_control: ephemeral` at 1h TTL and shared across all users; per-call
`max_tokens` tuned per journey (250 default, 700 for search, 20 for a barcode
read); a UPC/OpenFoodFacts fast path that skips a Brave search; a
known-ingredient fast path that answers a bare "is X ok" with **zero** model
calls (`rebuild-food.js:185-207`); and a deterministic yes/no classifier that
short-circuits the LLM fallback (`yes-no.js`).

---

## Part 3 — The architectural approach, named

Six principles are visible in the code:

1. **Model for perception, code for judgment.** The LLM reads labels; it does
   not decide safety.
2. **Classify once, dispatch on structure.** Raw text is read in one place.
3. **One validated state record.** Corruption resets to "start fresh" rather
   than crashing mid-flow.
4. **Derive, never duplicate.** Category triggers, ancestor chains and tag
   lookups are all computed from one list.
5. **Deterministic first, LLM as fallback.** Exact token → yes/no regex →
   Haiku interpreter, in that order, and only for genuinely off-script replies.
6. **Every failure has a cheaper next action.** `callClaude` returns `null` on
   any failure and every caller handles it; a failed scan suggests typing the
   product name instead of apologising.

---

## Part 4 — What works well

**The perception/judgment split.** For a product where a wrong answer means
someone breaks a religious vow or eats an allergen, keeping the verdict in
deterministic code and letting the model only extract text is the correct call.
Most teams building this would have asked the LLM for the verdict directly.

**The trust ladder.** Tying answer confidence to evidence provenance —
dictionary vs. model, allergy-tier vs. not, confidence threshold — is
unusually sophisticated, and the reasoning is documented at the decision site.

**The derived category graph.** `allTriggersForCategory` walking an `extends`
chain means adding one tag to `TAG_LIST` automatically propagates to every
category that should inherit it. A whole class of drift bug is structurally
impossible.

**Failure design.** Best-effort writes are wrapped so they can never block a
reply; `ctx.waitUntil` defers everything off the critical path; a KV write
failure degrades a feature rather than dropping a message.

**The comments.** Genuinely rare quality. They record *why*, name the bug that
motivated the change, and mark decisions as LOCKED with the tradeoff that was
accepted. `verdict.js:19-33` argues for keeping ❌ and lists three reasons and
the counter-argument. This codebase is unusually resistant to being
accidentally un-fixed — including by an AI assistant.

**Prompt-cache integrity is tested.** `tests/prompt-integrity.test.js` and
`tests/build-system-prompt.test.js` lock the static-block-first ordering that
the cache depends on. The right invariant to have pinned.

---

## Part 5 — Where it's lacking

### 5.1 The webhook signature check is optional, and the secret isn't set — HIGH

```js
if (env.APP_SECRET) {          // worker.js:108
  ...verify X-Hub-Signature-256...
}
```

If `APP_SECRET` is unset the check is skipped entirely and the worker accepts
any POST. `APP_SECRET` appears nowhere except those two lines — it is not in
`.dev.vars.example`, not in `wrangler.toml`, not among the eight secrets
`deploy.yml` pushes to prod, and not in the eight `wrangler secret list --env
staging` returned.

The sender's phone number is read straight from the request body
(`worker.js:133`), and everything keys off it: profile reads and writes, the
per-user rate limit, history. So on the evidence, an unauthenticated POST to
the worker URL can impersonate any phone number — read and modify that user's
dietary profile, and consume the global spend ceiling. The per-user rate limit
doesn't help, since the attacker chooses the phone number it keys on.

I have not attempted to confirm this by sending a request — that's yours to
verify. Fix is to set `APP_SECRET` in both environments and make the check
unconditional, failing closed if the secret is missing.

### 5.2 Two verdict engines that can disagree — HIGH

A photo of a product goes through the code engine. A *typed* question about the
same product goes to Claude prose, then through ~120 lines of regex correction
that rewrite the model's own verdict header after the fact
(`rebuild-food.js:810-977`) — upgrading ⚠️ to ✋, ✅ to ❌, stripping
"Wait —" self-corrections, stripping hallucinated tithi claims.

The code says so itself at `rebuild-food.js:163-170`:

> "Two engines can currently answer 'is X okay for me' … grounded by the same
> data but reasoning independently, which is a correctness risk for a safety
> product (nothing guarantees they agree)."

The known-ingredient fast path added afterwards patches only the narrowest
case: a bare question that resolves to exactly one dictionary alias, under 50
characters, one question mark. Everything broader — "is Oreo vegan?", "can I
have this if I'm Jain?" — still runs on prose plus correction regex. Two
answers to the same question, from the same data, by different logic, is the
central correctness risk in the product.

### 5.3 Test coverage is inverted — HIGH

709 tests, 40 files, all green. But mapping test imports to source modules:

| | Lines | Tests |
|---|---|---|
| `worker.js` — dispatch chain | 746 | **none** |
| `rebuild-food.js` — verdict orchestration | 978 | **none** |
| `commands.js` — keyword routing | 411 | **none** |

That's **2,135 lines of the highest-branching, most order-dependent code in the
system with zero tests**, while pure leaf modules like `watchlist`,
`verdict-eval` and `pending` are thoroughly covered. Ten more modules
(`calendar`, `reminders`, `sunset`, `route-fallback`, `search`, `fasting-rules`,
`location`, `reverseGeocode`, `rebuild-sunset`, `rebuild-tithi`,
`rebuild-city-update`) have no test import either.

Risk coverage is exactly inverted: the well-tested code is the code least
likely to break, because it's pure.

This compounds with there being **no local runtime**. The only way to exercise
`worker.js` is to deploy to staging and message WhatsApp by hand. Every
ordering change is validated manually, by a human, once.

### 5.4 `rebuild-food.js` is a 978-line function with 22 imports — MEDIUM

One function handles: health-question deflection (twice, text and image),
the known-ingredient fast path, three image branches, a UPC fast path with two
safeguards, a Brave fallback, ingredient tagging, verdict caching, uncertainty
auto-lookup, pantry-check progress, a one-time allergy hint, rotating footer
hints, the merged diet ask, the variance ask, the category ask, the kitchen
report offer, the entire legacy prose path, and history writes — coordinated by
four interleaved boolean flags. It is the least testable and most frequently
edited file in the repo, which is the worst combination.

### 5.5 The stated "classify once" invariant isn't actually held — MEDIUM

`classify.js`'s header says nothing downstream reads the raw message again.
`worker.js` then reads `text` directly at least eight times after
classification — `isShortAffirmative` (503), the upvas regex (604), the
`fast_pick` digit test (617), the open-ended-food regex (676), the orphan
affirmative/negative guard (713), and the bare-number guard (723).

Related: `classify()` runs *before* pending state is loaded (`worker.js:264`),
so intent is computed with no knowledge of what the bot just asked. The
consequence is the long chain of `if (pending?.need === …)` blocks that
re-derive conversational state afterwards. The two facts are the same problem
seen from either end.

### 5.6 The strictness machinery is vestigial but still executing — MEDIUM

`overlay_strictness` is written in exactly one place, and the value is `null`
(`pending-registry.js:164`). The system prompt hardcodes `Strictness: not
applicable` (`utils.js:227`). So `!user.overlay_strictness` is **always true**,
and the two "unset user" correction branches at `rebuild-food.js:823` and `:867`
— written as a special case for a minority — now run for 100% of users on every
text verdict.

Meanwhile `strictness.js`, `parseStrictnessInput`, `LEVEL_WORD_PATTERN`,
`RE_STRICTNESS_UPDATE`, `RE_BARE_LEVEL` and a whole `profile_update` journey
still exist to parse level words that nothing ever stores.

### 5.7 The pre-pivot Jain surface is ~21% of the codebase, undecided — MEDIUM

Sunset, tithi, calendar, pachkhan, fasting rules, reminders, restaurant lookup
and geocoding total ~2,234 lines across 14 modules, plus `USE_CASE_FASTING`
(195 lines) and `USE_CASE_CALENDAR` (77 lines) sitting inside the *cached*
static prompt block that every user of every diet pays for on cache write.

Post-pivot the product is an ingredient checker for the Indian diaspora. Keeping
this is defensible — it's the existing user base. But it's currently *undecided*
rather than decided: it costs classify precedence slots, prompt tokens, test
surface and reading time on every change. Worth an explicit call, either way.

### 5.8 Smaller items

- **Spend tracking can't be correct.** KV has no atomic increment, so concurrent
  requests undercount (`claude.js:94-96`, acknowledged in comments). Fine now,
  breaks under real concurrency. The Anthropic billing alert is the real
  backstop.
- **Verdict cache has no invalidation path.** 90-day TTL, nothing invalidates
  early. Profile changes are handled (the profile is in the key), but a genuine
  recipe reformulation serves a stale verdict for up to 90 days. Acknowledged
  as a Phase 1 tradeoff (`verdict-cache.js:49-54`).
- **`.claude/settings.local.json` and `.DS_Store` are tracked in git** despite
  `.gitignore` covering the latter.
- **No `.gitattributes`.** The CRLF churn that hit this clone will hit the next
  Windows clone too.
- **`wrangler` isn't a declared dependency** — `npx wrangler` locally resolves
  a floating version while CI pins `wrangler@4`.

---

## Part 6 — Recommended order

1. **Set `APP_SECRET` in both environments and make the signature check fail
   closed** (§5.1). Hours of work; it's the only item here with an
   externally-exploitable shape.
2. **Add integration tests for `worker.js`'s dispatch order** (§5.3). The
   handler is already parameterised on `env`, so a fake `env` with stub KV and
   fetch is achievable without restructuring. This is the prerequisite for
   safely doing anything in §5.4 or §5.5.
3. **Close the two-engine gap** (§5.2) — widen the code path to cover typed
   questions that resolve to known tags, and shrink the prose-correction block
   as its cases get absorbed.
4. **Delete the vestigial strictness machinery** (§5.6). Small, self-contained,
   and removes always-true branches from the hot path.
5. **Decide explicitly on the Jain journeys** (§5.7) — keep, extract, or retire.
   Any of the three is better than the current default of carrying it.
6. **Break up `rebuild-food.js`** (§5.4) — last, and only once step 2 makes it
   safe.
