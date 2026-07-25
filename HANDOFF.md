# Session handoff — 2026-07-24 → 2026-07-25

Read this top to bottom before touching anything. It's ordered by what you need first: current repo state → what's live vs. not → the design decisions that explain *why* the code looks the way it does → what's explicitly left undone → exact next actions.

If you're a future Claude instance picking this up cold: the user (Parth) has been running this as a long, iterative pairing session — propose, get critiqued, ship, live-test, fix, repeat. Match that cadence. Don't silently re-litigate decisions marked LOCKED below; if you think one is wrong, say so and ask, don't just change it.

---

## 0. Repo state (verify before trusting anything below)

```yaml
current_branch: main
open_prs: none — #88 merged to main
merged_this_session:
  - {pr: 85, title: "Onboarding copy, NONG retirement, and profiling-path audit fixes"}
  - {pr: 86, title: "fix: add missing migration for allergy_hint_shown_at"}
  - {pr: 87, title: "fix: three bugs found live-testing #85 on staging"}
  - {pr: 88, title: "feat: context-aware fallback for off-script pending-ask replies"}
main_head: 5e97e50
test_count: 709 passing, 40 files (run `npm test` to reverify — this drifts every commit)
prod_deploy_status: DEPLOYED 2026-07-25T14:57:56Z — main (through #88) is live in
  prod for the first time this session. Migration 016 (allergy_hint_shown_at)
  confirmed present on prod Supabase (information_schema query) before deploying.
  No errors observed on a brief `wrangler tail` connect immediately after.
```

**First command to run when resuming:** `git status --short && git branch --show-current && gh pr list --state open` — confirm this file isn't already stale.

---

## 1. What's DONE and MERGED to `main` (PRs #85, #86, #87)

### 1a. Onboarding copy + first-scan UX
- Fresh number's first message being a photo no longer gets the full capabilities menu ahead of the scan — one-line identity intro folds into the verdict instead (`worker.js`, `rebuild-food.js`).
- Welcome/capabilities copy rewritten (`onboarding.js`).
- Verdict format changed: product name folds into line 1 (`"Tillamook is ✅ Vegetarian"`) instead of only appearing in the receipt line. **LOCKED** — user explicitly chose this over the alternative (receipt-only) after seeing both rendered. Touches `src/verdict.js`'s `renderVerdict`.
- Personalized receipt line: `"I checked against your Vegetarian diet and 2 ingredients customized to you"` — only when `profileLabel` is set AND `customizedCount > 0`. See `hasConfirmedAllergy`-adjacent logic in `profiles.js` (`customizedCount` field on `effectiveRestrictions()`).
- Receipt line for disclosure mode (no diet set) now reads `"checked against: no diet set — say 'change my diet' anytime"` — a permanent, zero-cost affordance. **Important:** it says "change my diet", NOT "my diet" — those trigger two different things (`RE_STRICTNESS_MENU` vs `RE_PROFILE_VIEW` in `classify.js`/`commands.js`). Don't accidentally swap this.

### 1b. NONG retirement (2026-07-23, carried into this session)
- No standalone "no onion no garlic" identity. Every onion/garlic-avoiding user is Jain or BAPS. **LOCKED** product decision, don't reintroduce NONG.
- `CATEGORIES.nong` deleted from `watchlist.js`. `jain`/`baps` no longer `extends` a shared parent — each carries `onion`/`garlic`/`allium_family`/`natural_flavors_opaque` directly in `TAG_LIST`.
- Legacy `'nong'`/`'satvik'` overlay values remap to `baps` in `profiles.js`'s `OVERLAY_CATEGORY` — no DB migration needed, existing prod rows still resolve.
- Disclosure mode kept a shared bullet via new `tag.notableGroup` field (`'onion_garlic_potato'`) — display-only, decoupled from the selectable-category graph. Covers potato too, per user request.
- **Guard added:** religious overlays are mutually exclusive in `findTriggeredCategory` (`category-ask.js`) — a confirmed Jain user is never asked "are you also BAPS?" even though onion/garlic are now discriminators of both.

### 1c. Profiling-path audit (silent data-loss bugs found and fixed)
- `RE_EDIT_SIGNAL` (`commands.js`) had no "allergic to X" pattern at all — added.
- `edit-parser.js`'s `parseProfileEdit` now distinguishes `reason: 'no_matching_tag'` (a real edit request naming something untrackable — must tell the user) from `'not_an_edit'` (silently falls through, as before). Untrackable → explicit reply, never silence.
- **Shellfish added as a full allergy tag** (`watchlist.js`) — was completely missing before this session. Animal-derived (also breaks the vegetarian call), allergy-tier, own cross-contamination pair.
- Prepared-food scans (branch C in `rebuild-food.js`) used to `return true` before the diet-ask ever ran — extracted `maybeSendFirstScanDietAsk` so both the packaged-label path and the prepared-food path call it.
- Duplicate-flag guard: re-flagging something already flagged now says so instead of writing a duplicate.

### 1d. Egg/dairy → ALLERGY tier (deliberate scope call, both together)
- `egg`, `lysozyme`, `egg_lecithin`, `egg_binders`, `mayonnaise`, `albumen_glaze`, `milk_solids`, `lactose`, `ghee_butter_cream`, `paneer_khoya_curd`, `buttermilk_milk_fat`, `whey_casein` reclassified from RELIGIOUS/LIFESTYLE to ALLERGY tier.
- **Known, accepted cost:** the `ALLERGY_SELFCHECK` line now shows up far more often, since dairy is in most Indian packaged snacks. User chose "both egg and dairy" over "egg only" after being shown this tradeoff explicitly.
- New cross-contamination tags: `cross_contamination:egg`, `cross_contamination:dairy`.
- `hasConfirmedAllergy()` in `profiles.js` — the trap it exists to avoid: a vegan's ordinary `eggless`+`dairy_free`+`vegan` restriction chain NOW carries allergy-tier tags too (since egg/dairy are ALLERGY tier), so a naive "any allergy-tier tag in `profile.restrictions`" check would wrongly mark every vegan as already covered. It checks category membership instead (`peanut`/`tree_nut`/`sesame`/`soy`/`shellfish`/`gluten_free` — never silently pulled in by any diet/overlay chain).

### 1e. Existing-user allergy hint
- One-time receipt-line hint — *"Got allergies? Just tell me — like 'peanut and sesame' — and I'll watch for them"* — for confirmed-diet users with zero confirmed allergies. Fires on `rebuild-food.js`'s verdict-mode path, gated by `user.allergy_hint_shown_at` (new column, migration `016_allergy_hint_tracking.sql`).
- **Deliberately passive** — rides a reply already being sent, never an outbound broadcast (WhatsApp requires an approved template for that; user explicitly ruled out proactive broadcast as a "later, if" not a "now").

### 1f. Migration needed and applied
- `migrations/016_allergy_hint_tracking.sql` — adds `allergy_hint_shown_at`. **Must be run in BOTH staging and prod Supabase SQL editors** (separate projects) before that field's writes stop silently failing. Confirmed applied to staging this session; **unknown/unconfirmed whether applied to prod** — prod hasn't been deployed at all, so this doesn't matter yet, but note it for whoever eventually preps the prod deploy.

### 1g. Three live bugs found testing #85 on staging, fixed in #87
1. **"Set my diet" UX** — was a single CTA button that revealed the real picklist on a second round trip. Now the merged verdict+diet-ask message shows the real 8-row `DIET_PICKLIST` directly (`sendList`, not `sendButtons`) — one tap resolves it.
2. **Real precedence bug (data loss):** `"vegetarian, allergic to peanuts and sesame"` → bot replied `"Done — I'll flag peanut for you now"` — sesame silently dropped, vegetarian never applied. Root cause: `worker.js` runs `handleCommand` (which owns `RE_EDIT_SIGNAL`) BEFORE `resolvePending(PROFILE_ASK_NEEDS)` ever sees the message. Fixed with a targeted guard in `commands.js`: skip `RE_EDIT_SIGNAL` when a `diet_pick` is actively pending, so the newer, smarter `diet_pick` resolver gets first crack. **This same precedence risk exists structurally for `variance_pick`/`category_pick` too** — see §3 below, partially addressed by #88.
3. **"Shrimp" not resolving** in the *general* conversational-edit path (`edit-parser.js`) — Claude-only, no dictionary check, so it had to guess "shrimp" → "shellfish" from a bare tag-ID list with no aliases. Added a dictionary-first shortcut (`extractAllergyClauseTerms`/`resolveAllergyTerm`, exported from `diet-allergy-parser.js`) that resolves known aliases with zero Claude calls before ever asking the model.

---

## 2. What's BUILT but NOT YET MERGED (PR #88, on `feature/context-aware-pending-fallback`)

This is the "stop building fuzzy regex" architectural work. Full design rationale is in the conversation, condensed here:

### 2a. The core insight (read this before touching pending-registry.js)
There are two fundamentally different kinds of regex/matching in this app:
- **Exact-token dispatch** (button payloads, bare digits, literal keywords) — stable, cheap, was never the problem.
- **Fuzzy-intent matching** (`classify.js`'s ~30 hand-written regexes for "does this mean restaurant/sunset/food question") — the actual maintenance treadmill.

The strategy agreed with the user: **don't expand `classify.js`'s fuzzy regexes further.** Instead, build a context-aware LLM fallback that activates only when deterministic matching fails, ship it *additively* (alongside existing regex, not replacing), prove it in prod, and only THEN start pruning the regexes it's shown it can replace. This PR is step 1 of that plan — **do not skip ahead to deleting `classify.js` content**, that's explicitly gated on this proving out first.

### 2b. `src/pending-interpreter.js` (new file)
Generic primitive: `interpretPendingReply({question, options, reply}, env)`.
- Caller does the cheap exact-token match FIRST (a tap, a digit, a literal token never reaches this).
- Only a genuinely off-script reply to an ACTIVE pending ask spends one Haiku call.
- Returns `{decision: 'answer', id}` | `{decision: 'unrelated'}` | `{decision: 'unclear'}` | `null` (API/parse failure).
- `'unrelated'` → caller falls through unchanged (a fresh question routes normally). `'unclear'` → caller RE-ASKS, never guesses. An answer naming an id not in the offered set is downgraded to `'unclear'` — never act on an unoffered choice.
- Knows NOTHING about diets/allergies/variance points — each caller reconstructs its own question+options from its OWN ask-builder (`buildVarianceAsk`/`buildCategoryAsk`), so there's one source of truth for "what was actually asked."

### 2c. `src/yes-no.js` (new file)
Tight, FULLY-ANCHORED (`^...$`), length-guarded (24 chars) deterministic yes/no classifier. Sits as a pre-check BEFORE `pending-interpreter.js` — the most common replies ("yeah", "its fine", "nope", "avoid it always") resolve for free, skipping the Haiku call entirely.
- **Real bug caught before shipping:** an early draft anchored only the START of the string, so `"ok but what about the sugar?"` matched the "ok" prefix and was misclassified as a flat yes — silently swallowing the real question. Fully anchoring both ends fixed it. If you touch this file, re-run `tests/yes-no.test.js` which locks this exact case in.
- This is the ONE regex surface the user approved expanding (bounded, closed set) — explicitly NOT `classify.js`'s open-ended intent regexes.

### 2d. Wired into `pending-registry.js`
- `resolveVariancePick`: exact token (`'avoid'`/`'fine'`) → `classifyYesNo` pre-check → `interpretPendingReply` → `'unclear'` sends `buildVarianceReask` (a SHORTER nudge, not the original ask repeated) and keeps the pending open.
- `resolveCategoryPickReply`: same shape. The yes/no pre-check ONLY applies when `pending.choices.length === 2` — a 3+ row ask (e.g. `dairy_free`: Dairy-free/Lactose-free/None) makes a bare "yes" genuinely ambiguous, so those always go to the interpreter.
- `diet_pick` was NOT touched by this PR — it already has its own richer free-text path (`resolveDietPickFreeText` in `pending-registry.js`, dictionary-first via `diet-allergy-parser.js`) built in an earlier PR this session.
- `jain_customize_pick` was deliberately NOT wired — list-based, low real-world frequency. Same primitive would take ~5 lines to add; left as a documented next step, not done speculatively.

### 2e. Category-ask UX fixes (found live-testing #88 on staging, same PR)
- **2-row category asks now send as buttons, not a list.** A binary choice ("Peanut allergy" / "None") was forcing WhatsApp's list UI, which needs an extra "Choose" tap before the two options even show. `buildCategoryAsk` (`category-ask.js`) now also returns a `buttons` field whenever there are exactly 2 rows, with a SHORTENED "None" label (the real "None — just this ingredient" text is 27-29 chars, over WhatsApp's 20-char button cap). `isNoneRow` relaxed from requiring the full `"None — ..."` phrase to just a leading `"None"` so the short button label still resolves as a decline. 3+/4-row asks (`dairy_free`, `eggless`, `vegetarian`, `vegan`) stay list-only.
- **`buildCategoryReask`/`buildVarianceReask`** (new exports) — a shorter, more direct nudge body (`"Are you sure? I can flag X for you 🙏🏾"`) used specifically on the interpreter's `'unclear'` branch, instead of re-sending the original ask verbatim. Same rows/buttons as the original ask, so it's still answerable the same way.
- **Real functional bug found in the process, unrelated to the above but caught while fixing it:** `ROW_ACTIONS` in `category-ask.js` had NO entry for `'Shellfish allergy'` at all — tapping it did literally nothing (silently fell through as if unrecognized). Also, `buildCategoryAsk`'s allergy-phrasing check (`ALLERGY_CATEGORIES` list) was missing `'shellfish'` too — its ask used the generic non-allergy wording. Both fixed. **If you add a new allergy-tier category in the future, both of these lists need the new category id, or it'll silently half-work again.**
- A `fallbackText` bug: `buildCategoryReask` initially inherited `fallbackText` unchanged from `buildCategoryAsk`, so a failed interactive send would degrade to the ORIGINAL ask's plain-text version, not the nudge. Fixed — `fallbackText` is rebuilt from the reask's own body.

### 2f. Test coverage for all of #88
709 tests passed at merge time (now 710 — see §3 item 2's fix, done after merge). New/relevant files: `tests/pending-interpreter.test.js`, `tests/yes-no.test.js`, plus additions to `tests/pending-registry.test.js`, `tests/category-ask.test.js`, `tests/variance-ask.test.js`. Notably: assertions that the fast paths NEVER call `api.anthropic.com` (grep the mock's recorded calls), and that every currently-2-row category's button titles independently fit the 20-char cap (would catch a FUTURE category with a too-long label, not just today's).

---

## 3. Known, NOT-yet-fixed issues (found, explained, deliberately deferred)

These were surfaced and explicitly agreed to leave for later. Don't be surprised by them; don't silently "fix" them without checking they're still wanted as follow-ups first.

1. **`jain_customize_pick` has no context-aware fallback wired.** Same primitive as variance/category, ~5 lines, not done. List-based ask, lower real-world frequency than variance_pick was.
2. ~~`category_pick`'s stale-pending-on-coincidental-match risk~~ **FIXED 2026-07-25.** Both `resolveCategoryPickReply` and `resolveVariancePick` (`src/pending-registry.js`) now clear `pending_action` immediately when the interpreter returns a confirmed `'unrelated'` decision, instead of leaving the pending stranded until its 24h TTL while some other journey handles the fresh topic. A `null` (API failure) still falls through untouched — no state discarded on an uncertain outage. Tests updated/added in `tests/pending-registry.test.js`.
3. **`classify.js`'s fuzzy-intent regexes are untouched.** This is intentional — see §2a. Pruning them is Option 4b of the plan, explicitly gated on #88 (or its merged descendant) proving itself in real prod traffic first. Don't start this without re-confirming with the user that enough live signal exists.
   - **Tracking confirmed ready 2026-07-25:** `ask_events` (`src/ask-events.js`) already logs `shown`/`accepted`/`declined` for `diet_pick`/`category_pick` — the funnel the PRD's own success criteria are about. Additionally, as of this session, `category_pick` and `variance_pick` now log a distinct `fallback_answer`/`fallback_unclear`/`fallback_unrelated` `ask_outcome` whenever `pending-interpreter.js`'s context-aware fallback actually had to engage (see `ask-events.js`'s header comment). That's the specific "how often does deterministic matching fail, and how well does the LLM fallback do" signal this decision is waiting on — nothing further to build here, just needs real prod volume to accumulate before pulling the data.
4. **Egg/dairy allergy tier reclassification's downstream cost is "known and accepted" but UNMEASURED.** The user chose "both" knowing the self-check line will appear more often; nobody has actually looked at real usage data to confirm how much more often, or whether it reads as "wallpaper" in practice.
   - **Tracking confirmed ready 2026-07-25:** no new logging needed — `scan_history.flagged_tags` (migration 006, written on every scan via `logScanHistory`) already carries every tagged ingredient per scan. `ALLERGY_SELFCHECK`'s trigger (`hasAllergyTag` in `verdict.js`) is fully derivable from `flagged_tags` against the watchlist's ALLERGY tier — egg/dairy tags included — so the frequency question can be answered directly from existing data once there's meaningful prod traffic. Nothing to build, just needs a query later.
5. **The bigger onboarding-redesign items from the original design spec are only partially built.** Built: merged verdict+diet-ask message, dictionary-first diet+allergy typed parser, receipt-line affordance. NOT built: the tap-based multi-select "allergy loop" (repeated list re-render minus picked items) — this was designed on paper (see the published design artifact from earlier in the session, if still accessible) but never implemented, since the typed path + lazy `category_pick`/`variance_pick` asks were judged sufficient for now.
6. ~~Prod has never been deployed or tested this whole session.~~ **DEPLOYED 2026-07-25T14:57:56Z.** See §0.

---

## 4. Architecture decisions that are LOCKED (don't silently reopen)

- **NONG is retired.** No "no onion no garlic" as a standalone identity, ever. Onion/garlic-avoiders are Jain or BAPS, full stop.
- **Verdict format is `"{ProductName} is {symbol} {label}"`** (product name in line 1), not the old receipt-only format. User picked this explicitly after a side-by-side comparison.
- **Egg AND dairy are both ALLERGY tier** (not egg-only). Explicit tradeoff accepted knowing the frequency cost.
- **No proactive/broadcast messaging to existing users.** Anything reaching an existing user must ride a reply they're already getting (WhatsApp session-window + template-approval reasons, and the user's own preference for passive over proactive).
- **Additive-first, prune-later for the regex-replacement strategy.** Don't jump to deleting `classify.js` content.
- **"change my diet" is the canonical trigger phrase**, not "my diet" (which opens a different, read-only view). Any new copy pointing users to update their diet must say "change my diet."

---

## 5. Recommended next actions, in order

1. ~~Get user confirmation that PR #88's staging retest actually passed.~~ **DONE — confirmed 2026-07-25.**
2. ~~Merge #88.~~ **DONE.**
3. ~~Prod deploy.~~ **DONE — 2026-07-25T14:57:56Z.** Migration 016 confirmed on prod first.
4. **Decide + implement `jain_customize_pick`'s context-aware wiring** (§3.1) — cheapest remaining gap, same pattern already proven. Next up.
5. **Now that prod is live** — watch `wrangler tail` for a while during real traffic to catch anything staging testing missed, then pull `ask_events` acceptance-rate data for `diet_pick`/`category_pick` asks before considering Option 4b (pruning `classify.js`'s fuzzy regex).

---

## 6. Quick reference — files touched this session, by concern

```
NONG retirement:          src/watchlist.js, src/profiles.js, src/category-ask.js,
                          src/ask-queue.js, src/verdict.js, src/verdict-eval.js,
                          src/onboarding.js, src/pending-registry.js
Onboarding UX:            worker.js, src/rebuild-food.js, src/onboarding.js,
                          src/verdict.js, src/profile-view.js
Profiling audit fixes:    src/commands.js, src/edit-parser.js, src/watchlist.js,
                          src/rebuild-food.js
Egg/dairy allergy tier:   src/watchlist.js, src/profiles.js, src/rebuild-food.js
Diet+allergy typed path:  src/diet-allergy-parser.js (new), src/pending-registry.js
Context-aware fallback:   src/pending-interpreter.js (new), src/yes-no.js (new),
                          src/pending-registry.js, src/category-ask.js,
                          src/variance-ask.js, src/rebuild-food.js
Migration:                migrations/016_allergy_hint_tracking.sql
```

Full detail on any of these lives in the actual commit messages on `main`/PR #88 — they were written verbosely on purpose, treat them as extended documentation, not just changelog noise.
