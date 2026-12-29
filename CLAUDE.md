# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## gstack

Use the `/browse` skill from gstack for all web browsing. Never use
`mcp__claude-in-chrome__*` tools directly.

Available gstack skills: `/office-hours`, `/plan-ceo-review`, `/plan-eng-review`,
`/plan-design-review`, `/design-consultation`, `/design-shotgun`, `/design-html`,
`/review`, `/ship`, `/land-and-deploy`, `/canary`, `/benchmark`, `/browse`,
`/connect-chrome`, `/qa`, `/qa-only`, `/design-review`, `/setup-browser-cookies`,
`/setup-deploy`, `/setup-gbrain`, `/retro`, `/investigate`, `/document-release`,
`/document-generate`, `/codex`, `/cso`, `/autoplan`, `/plan-devex-review`,
`/devex-review`, `/careful`, `/freeze`, `/guard`, `/unfreeze`, `/gstack-upgrade`,
`/learn`.

## Read MEMORY.md first

`MEMORY.md` carries cross-session context: decisions and the reasons behind
them, environment traps that will otherwise cost you time (mixed line endings,
git and deploy limits), open questions that are unmeasured, and what was
deliberately not done. Read it before starting work, and update it when a
decision is made or an assumption is disproved.

## Commands

```bash
npm test                                  # run all vitest tests (pure-logic only)
npx vitest run tests/foo.test.js          # run a single test file
npx wrangler deploy                       # deploy to prod (main branch only)
npx wrangler deploy --env staging         # deploy to gut-checked-staging (feature branches)
npx wrangler tail                         # stream live logs from production
npx wrangler tail --env staging           # stream live logs from staging
```

There is no local dev server — the worker runs exclusively on Cloudflare. Live behaviour is tested by deploying and messaging the WhatsApp number directly.

## Branch & Staging Workflow

- Feature work happens on a branch: `git checkout -b feature/my-feature`
- Deploy to staging for live testing: `npx wrangler deploy --env staging`
  - Staging worker URL: `gut-checked-staging.<your-subdomain>.workers.dev`
  - Staging has its own KV namespace (isolated from prod data)
  - Staging has its OWN Supabase project (separate from prod) — schema migrations must be run in BOTH SQL editors
- When satisfied, open a PR → merge to `main` → `npx wrangler deploy`
- Never deploy to prod directly from a feature branch

## Architecture

See `ARCHITECTURE.md` for the full picture. Key points for day-to-day work:

**Entry point:** `worker.js` handles WhatsApp webhook POSTs. It does dispatch only — no business logic lives here. A scheduled cron (midnight UTC) pre-warms the Jain calendar in KV.

**Classify → dispatch.** `classify.js` is the only place raw text is read for routing. It returns one structured intent:
```js
{ journey, params: { city_raw?, food_text?, fast_term?, sun_kind?, sun_date?, has_image? }, prompt_blocks: [] }
```
`worker.js` never re-reads `text` to decide routing — only the intent object.

**Journey list** (must stay in sync between `classify.js` and `ALLOWED_JOURNEYS` in `pending.js`):
`food | tithi | sunset | restaurant | city_update | profile_update | pachkhan | greeting | account | offtopic`

**City-needing journeys** (sunset, restaurant, tithi, city_update) all share one resolve/pending/resume core in `rebuild-city-journey.js`. To add a new city journey, supply only an `askCityPrompt` string and an `answer(phone, user, place, intent, env)` function — the shared core handles geocoding, picker, pending, and resume.

**Pending state** is ONE validated JSON column (`users.pending_action`). Shape:
```js
{ need: 'city' | 'city_pick' | 'fast_pick' | 'upvas_pick' | 'tithi_followup' | 'tithi_food_followup' | 'food_followup' | 'delete_confirm' | 'reminder_confirm' | 'advisory_pick' | …, intent, choices?, reminder? }
```
`readPending()` returns `null` on any corruption — always treat null as "start fresh". `serializePending()` refuses unknown `need` values or journeys. Never write `pending_action` directly to KV — always use `updateUser`.

**Prompt cache.** `buildSystemPrompt(user, calendarData, sunData, searchSnippets)` returns a two-block array. Block 1 (CORE_IDENTITY + community rules + ALL use cases) is `cache_control: ephemeral, ttl: 1h` — shared across all users of the same community. Block 2 (profile, history, calendar, search data) is dynamic and never cached. Static content must stay first or the cache breaks.

**Storage write order.** `updateUser` always writes Supabase then merges into KV. Never write user data KV-only — it won't survive eviction.

## Key Conventions

- **Panel evaluation cannot reach the verdict.** The ingredient/nutrition engine (`docs/INGREDIENT_ENGINE_SPEC.md`) has two axes that are never combined: safety (`watchlist.js`, `verdict-eval.js`, `verdict.js` — decides ❌/❓/✅) and panel facts (`nutrition-claims.js`, and the panel-facts work still landing — sugar/fat/additive description shown in explain more). Nothing in the panel axis may change the verdict, add a product score, or gate on anything the profile didn't set. Read the spec before touching any of those four files.
- **"Find a swap" is off behind one flag.** `SWAP_ENABLED` is declared `"false"` in BOTH the top-level `[vars]` and `[env.staging.vars]` blocks of `wrangler.toml`, and read as `env.SWAP_ENABLED === 'true'` in exactly one place — `src/rebuild-food.js`, where `swapSuggestion` is built. That one value darkens all four surfaces (the verdict button row, the variance ask's 3rd button, the `scan_action_*_swap` WhatsApp templates via `hasSwap`, and the typed "swap"/"yes" offer), because every surface derives from it. Absence means OFF. Flipping it needs a deploy — deliberate, so no per-scan KV read is added for a parked feature. Don't add a second gate at a surface; add it here or nowhere. The two RESOLVERS (`worker.js`'s `swap_offer` branch, `src/pending-registry.js`'s `variance_pick` "swap" branch) are deliberately left ungated so buttons already on a phone still resolve until their pending expires. Full decision record: MEMORY.md §7l.
- **"May contain" can be set to warn only, per declared allergy** (docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md). The setting lives ON each restriction (`advisoryTags`, `advisoryMode: 'block' | 'warn'`, set in `effectiveRestrictions` from `users.rule_advisory_warn`), never beside it — so the explain-more snapshot, the verdict-cache key and `isRestricted` carry it for free. The evaluator marks warnings `warnOnly`/`guessed`; the renderer reads only those marks. Diets are never loosened. Write it only through `planAdvisory`/`planRestoreAdvisory`; every write is skipped when the column is missing.
- **One place decides the follow-up question after a rule edit:** `sendFollowUpAfterRuleEdit` (`src/pending-registry.js`) — may-contain, then tradition, then chained diet, then allergy form, at most one. A new entry point that adds rules calls it once; don't send a follow-up question from the entry point itself.
- **Profile fields refreshed from Supabase on every message come from ONE list,** `PROFILE_SELECT_FIELDS` (`src/database.js`), which `worker.js` and `select-route.js` both import. A new verdict-deciding column goes there, or it's read from KV up to 60s stale.
- All dietary rules and prompt text live in `src/prompts.js`. Edit there; nowhere else.
- **Never write `restricted_ingredients` / `ingredient_overrides` / `confirmed_profiles` directly.** Go through `planAddRules`/`planUnflag` in `src/profile-edit.js` — they're pure, return `{ fields, ...report }` for `updateUser`, and own the one definition of what "turn this rule on/off" means. A caller MUST report `stillFlagged`/`refused` back to the user: those mean the rule survived the edit. See MEMORY.md §7b for the write paths not yet migrated.
- A personal rule is a **tag** (`egg`) or a whole **category** (`category:gluten_free`). Declared allergies that are BOTH a tag id and a category id (peanut/tree_nut/sesame/soy/shellfish) are stored as the category — `promoteToCategoryRule` does this centrally, and it's what makes "may contain peanuts" a hard ❌. `ruleLabel`/`ruleTitle` render either; don't hand-humanize a rule id.
- `parseProfileEdit` returns exactly one shape — `{ flag, unflag, refused, unresolved, reason }`, arrays always present, or `null` on API failure. Report every non-empty bucket to the user; `isActionableEdit()` gates whether to reply at all. `shouldTryProfileEdit()` is the cheap pre-filter — bias it toward firing, since a miss is a silent no-op on a safety-critical message.
- `canUnflag` (`src/profiles.js`) is the one permission rule, and `effectiveRestrictions` enforces it at **read** time — an `allow` override the user isn't entitled to hold never reaches a verdict. Don't add a second copy of that predicate.
- `resolveLocation()` returns `resolved | ambiguous | missing | error`. `missing` = re-ask; `error` = geocoder down. Never conflate them.
- `routeFallback()` (Haiku, JSON-only) is called only when classify defaults to `food` with no food signal AND text is ≥ 3 chars. It re-routes to `sunset` or `restaurant` only.
- Fasting is code-driven (`fasting-rules.js`) for the eight named fasts. Claude is only invoked for anything beyond the menu (complex fasts). The fasting menu is sent verbatim — never paraphrase it. It goes out as a tappable list (`FAST_MENU_LIST`) whose rows carry the same wording; `FAST_MENU` text remains as the fallback. Both derive from one `MENU_ROWS` table, so they cannot drift.
- **Never number a user-facing option list.** Row/button ids ARE the option's own name (`ekasan`, `Peanut allergy`, `Columbus, Ohio, United States`), so a tap and a typed name resolve through one path — membership, not index arithmetic. Numbers were removed everywhere on 2026-07-27: a typo landed on a DIFFERENT option, a bare digit sent for an unrelated reason could resolve against an armed picker, and gappy sequences read as a bug. Digit replies are no longer accepted anywhere (removed 2026-09-17): the longest migration window, `city_pick`'s 7 days, closed on 2026-08-03. Removing the deterministic shortcuts was **not sufficient on its own** — `interpretPendingReply` is handed `options` with ids "1", "2", …, so a bare "1" still looked like a valid option id to the model and still set a rule (verified live). A bare-digit reply is now refused before the interpreter too. A digit inside a real sentence is untouched.
- Tests cover pure-logic only: `classify`, `readPending`/`serializePending`, `cityJourneyClaims`, `detectFastTerm`, `stripTags`, `hashPhone`, `verdictFooter`, plus mocked-fetch tests for `callClaude`'s null sentinel and `logEvent`. Network-dependent code is tested live.
- `callClaude` returns `null` on any API failure. Every caller must handle null: send `CLAUDE_UNAVAILABLE` and skip history/pending writes. Never let an apology string reach verdict correction or history.
- Never log a raw phone number — use `hashPhone()` from `src/utils.js` (same hash keys the `events` analytics table).
- `sun_date: 'tomorrow'` in intent params causes `getSunForPlace(place, 'tomorrow')` to fetch the next day's times. The sunrise-sunset.org API accepts a `date` param.
- Spend tracking in `claude.js` is best-effort (KV has no atomic increment). Thresholds are set conservatively; the Anthropic billing alert is the real backstop.

## Skill routing

When the user's request matches an available skill, invoke it via the Skill tool. When in doubt, invoke the skill.

Key routing rules:
- Product ideas/brainstorming → invoke /office-hours
- Strategy/scope → invoke /plan-ceo-review
- Architecture → invoke /plan-eng-review
- Design system/plan review → invoke /design-consultation or /plan-design-review
- Full review pipeline → invoke /autoplan
- Bugs/errors → invoke /investigate
- QA/testing site behavior → invoke /qa or /qa-only
- Code review/diff check → invoke /review
- Visual polish → invoke /design-review
- Ship/deploy/PR → invoke /ship or /land-and-deploy
- Save progress → invoke /context-save
- Resume context → invoke /context-restore
- Author a backlog-ready spec/issue → invoke /spec
