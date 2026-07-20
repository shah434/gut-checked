# Architecture Audit — pre-pivot state of the codebase

> Snapshot taken July 2026, before the ingredient-intelligence pivot build
> begins. Companion to `BUSINESS_PLAN.md` (the "what"); this is the "what
> exists today, what dies, what gets built".

## 1. What the architecture actually is

```
webhook POST
  → signature verify (X-Hub-Signature-256)
  → dedup (KV seen:<message_id>)
  → interactive-tap normalization (button/list payload → exact typed token)
  → scale brakes: throttle switch · per-user daily cap · global spend ceiling
  → Phase-1 parallel I/O: getUser + calendar + fetchPendingAction + fetchProfile
  → classify() — single-pass regex intent, the ONLY reader of raw text
  → early exits: delete flow · reminders keywords · help/greeting · location pin
  → journey claims in priority order (rebuild-*.js handlers)
  → food catch-all (rebuild-food.js) → Claude (two-block cached prompt)
  → deferred history write, fire-and-forget analytics (events.js)
```

State: one validated `pending_action` column, **10** need types
(`pending.js` `ALLOWED_NEEDS`). Storage: Supabase source of truth, KV cache,
`updateUser` writes both in order. Two crons: calendar pre-warm (midnight
UTC), reminder dispatch (15-min, KV-locked).

### Already the right shape for the pivot

- **`strictness.js` is a prototype watchlist engine.** `THRESHOLD`
  (category → ordinal), `MEMBERS` (category → concrete ingredients, Indian
  vocabulary included), `GATED_INGREDIENTS`, `gatedViolationInLine()` —
  ingredient→tag→rule evaluation in code, hardcoded to one community. The
  pivot generalizes this file into `watchlist.js`/`profiles.js`; it does not
  invent a new engine. Its 260-line test file is the safety net for that
  refactor.
- **Tap normalization already implements the §4.5 "conversational floor".**
  Every structured UI resolves to the same tokens the typed flow accepts.
- **Dispatch discipline held**: classify is the single text reader, pending
  validation refuses unknown shapes, storage write-order is consistent.

### Structural liability

`worker.js` is 833 lines and no longer "dispatch only" — delete flow,
reminder keywords, fasting state machine, orphaned-reply guards all live
inline. The pivot adds more keyword commands (`menu`, `my profile`, share,
digest opt-out). **Extract a `commands.js` keyword dispatcher before adding
them.**

## 2. Dead / stale inventory

### Deleted in the pivot-cleanup PR

| Item | Reason |
|---|---|
| `git-sync-samta.ps1`, `register-task.ps1` | Windows Task Scheduler relics from a retired machine |
| `CONTEXT.md` | Actively misleading: old repo path, nonexistent `test/` layout, removed onboarding state machine + BAPS pre-onboarding grid, outdated KV key list |

### Stale docs on live code (fixed in same PR)

- README described `identifyProduct()` in `search.js` — merged into
  `rebuild-food.js`'s single Claude call long ago; `search.js` is only
  `searchProductIngredients` now.
- CLAUDE.md: journey list was missing `account`; pending-needs list said 4
  values (actual: 10); fasting menu said Claude handles "option 8"
  (actual: 9+).
- `strictness.js` comment said "5 levels" — leftover from the abandoned
  5-level experiment; `LEVELS` is 3.

### Retired by pivot decision (delete during F6 build, not before)

- `src/fasting-rules.js`, `src/fasting-match.js`, the `fast_pick` /
  `upvas_pick` pendings, `FAST_MENU_LIST` / `UPVAS_MENU_BUTTONS`, and the
  `pachkhan` journey in classify — the code-driven fasting menu is removed
  with the pivot (PRD P1-60b). Fasting questions route to the food journey;
  the fasting prompt block in `prompts.js` is retained for Claude context.

### Flagged, not yet actioned

- **Meme URLs in `worker.js`** hardcode
  `raw.githubusercontent.com/shah434/whatsapp-religious-friend@<commit>` —
  the pre-rename repo. Works via GitHub redirect; re-point or move to
  KV/R2-served assets before the redirect becomes a problem.
- **BAPS pathway** (`RULES_BAPS`, onboarding blurbs, `RE_COMMUNITY_UPDATE`)
  is live code — do NOT delete; it becomes the `swaminarayan` row of the
  `religious_overlay` enum during the profile migration.
- `docs/improvement-plan.md`, `docs/future-considerations.md` — review
  against BUSINESS_PLAN.md; absorb what's still relevant, delete the rest.
- `mockup/` — isitjain.us landing assets; needs the rebrand pass, marketing
  workstream, not worker code.
- ~12 merged local + remote feature branches — prune
  (`git branch --merged main`).

## 3. New components mapped to the codebase

| Plan component | Kind | Where |
|---|---|---|
| Watchlist (tags, category triggers, variance points) | new file, existing pattern | `src/watchlist.js` — generalize `THRESHOLD`/`MEMBERS` shape; content-owned like `prompts.js` |
| Profile templates ± overrides | refactor + migration 005 | `src/profiles.js`; users gain `base_diet`, `religious_overlay`, `restricted_ingredients`, `ingredient_overrides`, `declined_asks`, `confirmed_profiles`, `acquired_via`; existing `community`/`strictness` map in (jain → overlay) |
| Structured ingredient tagging | extend | `rebuild-food.js` + `prompts.js`: verdict call also returns tagged-ingredient array |
| Ask queue (interrogation budget) | new file | `src/ask-queue.js`; new needs `restriction_confirm`, `profile_pick` in `pending.js` |
| Restriction-hint mining | extend | `classify.js` adds `restriction_hints` to the intent |
| Picklist inference (cluster → rows) | config | lives in `src/watchlist.js`, fires via ask-queue |
| `scan_history` | migration 006 + one write | write point at end of `handleRebuildFood` (mirrors deferred history write) |
| Reaction-as-input | un-drop + handler | `worker.js` `SILENT_DROP_TYPES` currently drops `reaction`; correlate via KV message-id → pending ask |
| WhatsApp Flows | new surface | `sendFlow()` in `whatsapp.js` + Flow JSON + Meta registration (Phase 2) |
| Profile sharing | migration + journey | `profile_links` table; new journey in classify + `ALLOWED_JOURNEYS` (Phase 2) |
| Digest | extend cron | third `scheduled()` branch; template-send support in `whatsapp.js` (Phase 2) |
| Verdict renderer (§4.5 anatomy) | extend | grow `verdictFooter()` (utils.js) into `renderVerdict()` — one module owns the grammar |
| Journey gating by overlay | trivial | claims functions check `religious_overlay` before claiming tithi/pachkhan/sunset/restaurant |
| Metrics dimensions | extend | `events.js` rows gain profile/diet/restriction/acquired_via dimensions per BUSINESS_PLAN §7 metrics spec |

**Sequencing:** (1) `commands.js` extraction + `strictness.js` →
`watchlist.js`/`profiles.js` generalization + migrations 005/006 first —
five plan components sit on top of them. (2) Everything else layers on
without touching the core again.
