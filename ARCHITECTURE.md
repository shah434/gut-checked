# Gut Checked — Architecture

## Overview

```
WhatsApp → worker.js → classify() → journey handler → WhatsApp
```

Every message goes through four stages: parallel I/O, early exits, journey dispatch, and handler execution.

**Claude is not on the end of that chain any more.** A packaged-label scan is
decided in code — `evaluateVerdict` computes the verdict and `renderVerdict`
writes the message. Claude's job on that path is narrower and earlier: read
what is visible in the photo (`identify.js`) and label ingredient strings.
Text questions still get Claude prose. If you are looking for where a ✅ or ❌
is decided, it is `verdict-eval.js`, never a prompt.

---

## Stage 1 — Parallel I/O

Before any logic runs, three things fire simultaneously:

- Send a reaction (👍) to the message
- Load the user from KV (~5ms hit) or Supabase (~200ms on miss)
- Load the Jain calendar from KV cache

For images, the download also starts here and runs in parallel with everything else.

---

## Stage 2 — Early Exits

Handled before `classify()`. No Claude involved.

| Trigger | Response |
|---|---|
| `help` | Welcome message |
| Bare greeting | Welcome message |
| `delete me` | Confirmation flow (KV TTL + image meme) |
| Pending delete + any reply | Confirm or cancel deletion |
| Rate limit / spend cap | Block message |
| New user | Create row + welcome, then continue |

---

## Stage 3 — classify() → Journey Dispatch

`classify()` reads the text once and returns a structured intent:

```js
{ journey, params: { city_raw?, food_text?, fast_term?, sun_kind?, sun_date?, ... }, prompt_blocks: [] }
```

`worker.js` checks each journey's claim function in priority order:

| Priority | Journey | Handles |
|---|---|---|
| 1 | `sunset` | Sunset / sunrise time queries (today or tomorrow) |
| 2 | `restaurant` | Find places to eat |
| 3 | `city_update` | "my city is X", "I live in X" |
| 4 | `profile_update` | Diet / community / personal-rule changes |
| 5 | `tithi_food_followup` | Short reply after tithi response ending with `?` |
| 6 | `food_followup` | Short reply after food response ending with `?` |
| 7 | `tithi_followup` | "yes" after sunset offers fast-day check (Jain only) |
| 8 | `tithi` | Calendar / fast day questions |
| 9 | `routeFallback` | Ambiguous messages (≥3 chars) — Haiku re-routes to sunset or restaurant |
| 10 | `upvas_pick` | Chovihar/Tivihar reply after bare "upvas" |
| 11 | fasting (code-driven) | Pachkhan menu, 1–8 picks, named fasts |
| 12 | stale pending clear | Nothing claimed it → user moved on → clear pending_action |
| 13 | **food** (catch-all) | Everything else, including images |

Each handler returns `true` if it handled the turn. `worker.js` returns 200 immediately after.

---

## Stage 4 — Inside Each Handler

### City journeys (sunset, restaurant, tithi, city_update)

All share one resolve/pending/resume core in `rebuild-city-journey.js`. Each journey supplies only its ask-city prompt and `answer()` function.

```
Fresh request with city_raw → geocode → save → answer
                              └ ambiguous → offer picker → save on reply
Saved city, no city_raw     → answer directly (no re-asking)
No city anywhere            → store pending_action → ask
Next message is bare reply  → resume stored intent → answer
```

### Sunset handler (rebuild-sunset.js)

Detects `sun_date: 'tomorrow'` from classify and passes it to `getSunForPlace(place, date)`.
The sunrise-sunset.org API accepts a date param — today and tomorrow both work correctly.

### Food handler (rebuild-food.js)

The verdict is computed in code, not written by Claude. Claude reads the
photo and labels ingredient strings; everything after that is deterministic.

```
Image → identifyImage()  (identify.js — one vision call, structured output:
        │                 kind, product name, variant, barcode, ingredients)
        │
        ├ Branch A: ingredient panel readable
        │     → use those strings directly. The label in hand outranks
        │       every database, including a barcode on the same photo.
        │
        └ Branch B: no readable panel → resolve ingredients by RANK,
              strongest identity first:
                 1. OpenFoodFacts by barcode   (checksum-gated)
                 2. OpenFoodFacts by name      (strict brand+token gate)
                 3. USDA FoodData Central      (barcode, then name — the SAME
                                                strict gate, reused unchanged)
                 4. Brave web search           (last resort — marketing copy)
              Nothing resolved AND a barcode was never tried → ask for the
              BARCODE, not the label. Cheaper for the user, and it sidesteps
              the mono-brand gate problem below (a barcode never consults
              productNamesExactlyMatch at all). A barcode WAS already tried
              and still missed → ask for the label instead, so the advice
              never loops.

Then, for a STRUCTURED source only (OFF or USDA — never Brave):
  → splitIngredientText()            split the label locally
  → verifySplitPreservesTags()       every watchlist tag in the raw label
                                      must survive into some item
  → rawLabelReason()                 clean → send the numbered list
                                      (cheap); anything else → raw label too
  → extractIngredientsFromLookup()   Claude labels each item
  → tagsFromOffAdditives()           OFF's OWN structured additive list
                                      (additives_tags), merged in — catches
                                      what ingredient-text matching misses
                                      entirely (OFF-only; USDA has nothing
                                      equivalent)
  → tagsFromClassLabeledAdditives()  bare numbers sitting next to a
                                      recognised additive CLASS WORD
                                      ("Acidity Regulator (330)") — the
                                      format real Indian labels actually use.
                                      The class word is the whole safety
                                      guard; a bare number is never matched
                                      without one immediately before it.

Then, every path:
  → retagAgainstWatchlist()  dictionary wins; Claude's tag only fills misses
  → evaluateVerdict()        the verdict brain (verdict-eval.js). A
                              Brave-sourced ("weak") read is capped at ❓ —
                              it can prove an ingredient IS present (web copy
                              naming gelatin is still real), never that
                              nothing concerning is absent, so only a ✅
                              degrades, never a ❌.
  → evaluateClaims()         claims-vs-reality (nutrition-claims.js): high
                              sugar / sodium / saturated fat, from OFF/USDA
                              nutriments — STRUCTURED sources only, same as
                              the additive merges above. HIGH claims only,
                              NEVER a "healthy/low" claim: real nutriment
                              data has field-level quality gaps (a real Oreo
                              record has correct sugar and garbage sodium),
                              and a bad-data zero read as "low sodium" would
                              be a false reassurance pointing the wrong way.
                              Suppressed on a single-ingredient product
                              ("Sugar" → "high in sugar" is true and useless)
                              and on a concentrate reports "as sold" rather
                              than a computed dilution — OFF has no dilution
                              ratio, and inventing one would be exactly the
                              kind of unverified number this module avoids.
                              This is the panel-evaluation half described
                              above — see docs/INGREDIENT_ENGINE_SPEC.md for
                              the current spec: more nutrient/ingredient
                              facts landing here, always ranked and shown in
                              explain more, never feeding the verdict.
  → renderVerdict()          the message (verdict.js)
  → nextAsk()                at most one profiling ask rides the message
  → sendMessage
  → ctx.waitUntil: scan_history, why-snapshot, history, events
```

Text questions still take a Claude call, except when the question resolves to
exactly one known ingredient (`findTagByExactAlias`) — then it runs the same
`evaluateVerdict`/`renderVerdict` path an image scan does, with no model call
at all, so the two engines cannot disagree.

Prepared-food photos (a plate, not a packet) are uncertain BY CONSTRUCTION:
that path never calls `evaluateVerdict`, so no confidence score can promote
one to a hard ✅/❌.

**The mono-brand gate problem, and why it's a routing fix, not a matching
fix.** `productNamesExactlyMatch` requires the significant tokens of both
names to be an equal SET. For a product that IS its brand ("Mountain Dew",
"Sprite") there are no tokens left to compare, so every candidate is
rejected — but relaxing the gate to allow a brand-only match reopens the
"Lay's" problem the gate exists for: a bare-brand OFF record could be ANY
variant, and two flavours of the same product can differ by a real allergen.
The fix is not a looser gate; it's routing the unresolved-scan recovery
message at the barcode instead, since `lookupByUpc` identifies by UPC and
never consults this gate at all.

### Profile update (rebuild-profile-update.js)

Direct Supabase write — no Claude involved.

Strictness LEVELS are legacy. Jain and BAPS both moved onto the watchlist
evaluator, and `strictness.js` now only recognises the old level words so an
existing user's saved value still resolves. A new profile is a diet identity
plus a set of personal rules; there is no level to pick.

Personal rules are never written directly. Everything goes through
`planAddRules` / `planUnflag` in `profile-edit.js`, which own the single
definition of what turning a rule on or off means — and a caller MUST report
their `stillFlagged` / `refused` back to the user, because those mean the rule
survived the edit.

### Fasting (code-driven in worker.js)

Flat lookup against `fasting-rules.js`. No Claude for any named fast. Eight
options: Upvas Chovihar, Upvas Tivihar, Ekasan, Ayambil, Biyasan, Chauvihar,
Tivihar, Navkarsi.

NOT numbered, anywhere. A row's id IS its own name (`ekasan`), so a tap and a
typed name resolve through one path — membership, not index arithmetic.
Numbers were removed everywhere on 2026-07-27: a typo landed on a DIFFERENT
option, and a bare digit sent for an unrelated reason could resolve against an
armed picker. Digits are still ACCEPTED by each resolver, purely so a picker
armed before that change still works until its pending expires.

`FAST_MENU_LIST` (tappable) and `FAST_MENU` (text fallback) both derive from
one `MENU_ROWS` table, so they cannot drift.

Each reply = rules text + YouTube link + elders disclaimer. Claude is invoked
only for fasts beyond the menu.

Bare "upvas" → `upvas_pick` pending → UPVAS_MENU → Chovihar or Tivihar reply.
Compound terms ("upvas chovihar") detected by pre-pass in `fasting-match.js` before the token loop.

---

## Multi-Turn State

One column: `users.pending_action` (Supabase + KV mirror). Shape:

```js
{ need: 'city' | 'city_pick' | 'fast_pick' | 'upvas_pick' | 'tithi_followup' |
        'tithi_food_followup' | 'food_followup' | 'delete_confirm' |
        'reminder_confirm' | 'diet_pick' | 'category_pick' | 'variance_pick' |
        'jain_customize_pick' | 'reset_confirm' | 'rule_remove_pick' |
        'diet_switch_confirm' | 'rule_remove_more' | 'rule_clear_confirm' |
        'rule_add_offer' | 'rule_add_pick' | 'tradition_pick',
  intent, choices?, reminder? }
```

- `readPending()` validates on every read. Returns `null` on any corruption → start fresh.
- `serializePending()` refuses unknown `need` values or journeys.
- A fresh classified intent always wins over any pending record.
- A bare reply ("London", "Ekasan", "Peanut allergy") is claimed by whichever journey is currently pending. Option ids ARE their own names — never indexes.
- Any real food/question message that reaches the stale pending clear → pending is wiped.

---

## Storage

```
KV (fast, ~5ms)                  Supabase (source of truth, ~200ms)
────────────────────────         ──────────────────────────────────
user:{phone}                     users table (one row per phone)
jain_calendar_events               community, strictness, city, timezone,
ratelimit:{phone}:{date}           latitude, longitude, pending_action,
spend:{date}                       history_1_q/a … history_3_q/a,
pending_delete:{phone}             message_count
log:image:{timestamp}            events table (one row per handled message —
seen:{messageId}                   hashed phone + journey; analytics only,
                                   written fire-and-forget via events.js)
```

`getUser` reads KV first. On miss, fetches Supabase and writes KV. `updateUser` always writes Supabase then merges into KV. City writes must go through `updateUser` — never KV-only.

Spend tracking is best-effort — KV has no atomic increment so concurrent requests can undercount. Thresholds are set conservatively ($8 image cap, $10 full cap) and the Anthropic billing alert is the real backstop.

---

## Prompt Cache

Two cache buckets, shared across all users of the same community:

```
Static (cached, 1h TTL):   CORE_IDENTITY + RULES_JAIN/BAPS + all USE_CASEs
Dynamic (never cached):    user profile, history (3 turns), calendar data, search snippets
```

Always sending all USE_CASEs in the static block means the cache key is identical for every Jain user regardless of query type. Cache reads cost ~10× less than regular input tokens.

`buildSystemPrompt(user, calendarData, sunData, searchSnippets)` — no `googleResults` param, restaurant handler builds its own output directly.

---

## File Map

Sixty files in `src/`. Grouped by what they own rather than listed
alphabetically — the grouping is the part worth knowing.

```
worker.js                      Entry point. Dispatch only — no business logic.
src/
  -- routing --
  classify.js                  Single classify() call. Returns structured intent.
  route-fallback.js            Haiku re-router, fallback only (sunset/restaurant).
  commands.js                  Keyword early exits (delete, reminders, profile view).
  pending.js                   The ONE validated pending record. Null on corruption.
  pending-registry.js          Single dispatch point for pending replies.
  pending-interpreter.js       Context-aware fallback for pending-ask replies.
  yes-no.js                    Deterministic yes/no recognizer.

  -- the scan pipeline (see Stage 4) --
  identify.js                  Vision call. Structured output, not prose.
  off-lookup.js                OpenFoodFacts by barcode and by name. Strict gates.
  usda-lookup.js               USDA FoodData Central. Reuses OFF's strict gate.
  nutrition-claims.js          Claims-vs-reality: high sugar/sodium/satfat.
  search.js                    Brave web search — last resort for ingredients.
  ingredient-split.js          Raw label string -> items. Pure, no model.
  ingredient-tagging.js        Parse/retag + the split-verification gate.
  watchlist.js                 The ingredient dictionary. Content-team owned.
  verdict-eval.js              The verdict brain. Where a call is DECIDED.
  verdict.js                   The message renderer. Where it is WORDED.
  verdict-cache.js             Same product + same profile -> same answer.
  why-snapshot.js              KV snapshot backing "why" / "details".
  scan-history.js              One row per scan (+ the lookup metrics).
  scan-list.js                 Mid-session view of what has been scanned.

  -- profile: who the user is, and what they may change --
  profiles.js                  Templates + effectiveRestrictions (read-time truth).
  profile-edit.js              The ONE place a personal rule is written.
  profile-view.js              "my profile".
  edit-parser.js               Conversational profile edits.
  diet-allergy-parser.js       Free-text "vegetarian, allergic to peanuts".
  rule-add.js                  The add loop: several flags from one scan.
  rebuild-profile-update.js    Direct DB write, no Claude.

  -- asking: at most one ask per turn, budgeted --
  next-ask.js                  Which ask (if any) fires on this scan.
  ask-queue.js                 Shared priority ordering.
  ask-ledger.js                What we asked, when, and what came back.
  category-ask.js              Contextual category ask.
  variance-ask.js              Jain variance-point override ask.
  tradition-ask.js             Resurfacing for users who never answered.
  diet-counterfactual.js       "What a diet you have not set would have said."
  onboarding.js                Welcome, diet picklist.
  flow-customize.js            WhatsApp Flow for customization.

  -- other journeys --
  rebuild-city-journey.js      Shared resolve/pending/resume core.
  rebuild-food.js              Food + image handler (catch-all). The big one.
  rebuild-sunset.js            Thin. Passes sun_date for tomorrow.
  rebuild-restaurant.js        Thin.
  rebuild-tithi.js             Thin.
  rebuild-city-update.js       Explicit "my city is X".
  fasting-rules.js             Code-driven fasts. No Claude.
  fasting-match.js             Fuzzy transliterated fast names.
  pachkhan-times.js            Deterministic Navkarsi clock time.
  reminders.js                 Reminder text + storage.
  reminder-schedule.js         Reminder scheduling.

  -- platform --
  claude.js                    API wrapper. Returns NULL on any failure.
  whatsapp.js                  Meta API. sendMessage / sendList / sendButtons.
  database.js                  getUser / updateUser. Supabase first, then KV.
  utils.js                     buildSystemPrompt (two-block cache), hashPhone.
  prompts.js                   All dietary rules and prompt text. Edit HERE.
  calendar.js                  Jain tithi calendar + KV cache.
  sunset.js                    Sunrise/sunset lookup.
  location.js                  Google Places.
  resolveLocation.js           Geocoder. resolved/ambiguous/missing/error.
  reverseGeocode.js            Coordinates -> place.
  events.js                    One analytics row per handled message.
  ask-events.js                Ask funnel telemetry.
  edit-events.js               What a profile edit wrote or dropped.
  acquisition.js               acquired_via stamped at signup.
```

## Where to look first

| Question | File |
|---|---|
| Why did this scan get ✅ / ❌ / ❓ ? | `verdict-eval.js` |
| Why does the message read like that? | `verdict.js` |
| Why was this ingredient flagged (or not)? | `watchlist.js` |
| Why did we not find the product? | `off-lookup.js` (the strict gates) |
| Why did a ✅ turn into a ❓? | `verdict-eval.js` — `weakSource`, or check `lookup_source='brave'` |
| Why does the sugar/sodium line say what it says? | `nutrition-claims.js`, and `docs/INGREDIENT_ENGINE_SPEC.md` for the full panel design |
| Why was the user asked that? | `next-ask.js` -> `ask-queue.js` |
| What can a user change about their profile? | `profiles.js` (`canUnflag`) |
| What is actually being measured? | `migrations/022_scan_lookup_metrics.sql` |
