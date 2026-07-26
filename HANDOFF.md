# Session handoff — 2026-07-25 (afternoon → night)

Read this top to bottom before touching anything. This supersedes the previous handoff in this file entirely — that session's work (PR #88 and earlier) is merged and deployed; everything below is NEW, uncommitted work from this same day's continuation.

If you're a future Claude instance picking this up cold: the user (Parth) has been running this as a long, iterative, live-testing pairing session — propose, get critiqued, ship to staging, live-test on WhatsApp, fix, repeat. Match that cadence. Don't silently re-litigate decisions marked LOCKED below; if you think one is wrong, say so and ask, don't just change it. A huge amount of real, user-reported bugs got fixed this session by tracing root causes through the code — when the user reports something confusing, assume it's a real bug findable in the code, not a fluke, and trace it before guessing.

---

## 0. Repo state (verify before trusting anything below)

```yaml
current_branch: main
committed_state: |
  ONE commit landed on main this session before the work below started:
  c16c755 "fix: clear stale category_pick/variance_pick pending on confirmed unrelated reply"
  (already deployed to both staging and prod as of 2026-07-25T15:05 UTC).
uncommitted_state: |
  EVERYTHING described in sections 1-4 below is UNCOMMITTED — sitting as
  working-tree changes on main. Run `git status --short` to see the full
  file list (~28 modified files + 1 new file, src/why-snapshot.js).
  This is a LOT of accumulated work with no commit checkpoint. Confirm with
  the user before committing (they've been asked after each prior commit in
  this session, never assume).
test_count: 746 passing, 40 files (run `npm test` to reverify — drifts every commit)
prod_deploy_status: |
  Last prod deploy: 2026-07-25T15:05 UTC (commit c16c755 only — the
  category_pick/variance_pick stale-pending fix). NOTHING from sections 1-4
  below has ever been deployed to prod. Prod is running CODE FROM BEFORE
  the entire verdict-format redesign, the "why" snapshot race fix, the
  multi-tag flag/unflag fix, the spontaneous-diet-declaration fix, and the
  reset/scan-history fix.
staging_deploy_status: |
  Last staging deploy: 2026-07-26T03:32 UTC (version eccd892a) — includes
  EVERYTHING through the spontaneous-diet-declaration fix (section 1, item
  10 below). Staging is fully current with the working tree as of that
  deploy; if you make further changes, redeploy before assuming staging
  reflects them.
```

**First commands to run when resuming:**
```bash
git status --short && git diff --stat && npm test
```

---

## 1. What's been built this session (chronological — each item was live-tested on staging and confirmed working unless noted)

### 1a. WhatsApp typing indicator (replaces text message)
- Image scans now trigger WhatsApp's native "..." typing indicator instead of sending `"Reviewing your request... 🔍"` as a visible message.
- New: `sendTypingIndicator(to, messageId, env)` in `src/whatsapp.js` — POSTs `{status:'read', message_id, typing_indicator:{type:'text'}}`.
- Wired in `worker.js` where the old `sendMessage` call used to be.

### 1b. Verdict format — went through THREE redesigns this session, final state below
**Do not re-litigate the shape below without the user's explicit sign-off — it's been iterated live multiple times already.**

Disclosure mode (no diet set) — **UNCHANGED all session**, explicitly kept as-is per user request:
```
{ProductName} - checked!

Diet Compatibility:

• Vegetarian ✅

Contains:

• Peanuts

--------------------

🔍 I checked against your preferences:

• No dietary preferences saved yet

💡 Customize further by typing "change my diet"
```

Verdict mode (confirmed diet) — **current final shape (v3)**:
```
❌ {ProductName}.

_Not suitable for {violated diet} diet_

❌ Contains: {first violation} and more. Type "details" to see them all.

Note - other allergens detected:
• {allergen name}

--------------------

🔍 I also checked this against: {remaining preferences, comma-separated}
```
- `✅` case: `_Suitable for {primary diet} diet_` instead of the "Not suitable" line, no Contains section.
- `❓` case: `_Can't say for sure_`, then `❓ Why: {reason}`, then the next-action line.
- "Not suitable for X diet" names the SPECIFIC restriction violated (`deciding.violates`), not the user's whole diet label.
- "Suitable for X diet" (safe case) names the user's PRIMARY diet pick — inferred as `profileLabel.split(', ')[0]`, since `effectiveRestrictions` builds restrictions in base-diet/overlay-first order (see 1d below). **Known limitation**: for a Jain user this shows "Vegetarian" (the base diet) as primary, not "Jain" — flagged to the user as a judgment call, not yet corrected.
- "I also checked this against" — the preferences list MINUS whichever one was already named in the italic status line above (not just always showing everything).
- Multi-violation handling: only the FIRST violating ingredient is named; the rest collapse to "and more. Type \"details\" to see them all." **"details" is now a working alias for "why"** (see 1c).
- The old exhaustive "Diet Compatibility"/"Contains" bulleted sections from verdict mode's SECOND redesign iteration are GONE — replaced by the minimal shape above. Only disclosure mode still has bulleted sections.
- The old "N ingredients customized to you" bullet is GONE (dropped per user request — redundant with bullets already shown).
- `src/verdict.js` is the file — `renderVerdict()` branches hard on `v.mode === 'disclosure'` vs everything else; shared tail logic split into `finishVerdict()`/`disclosurePrefBlock()` helper functions at the bottom.

### 1c. "why" / "details" — full ingredient breakdown, reordered
- Typing **"details"** now works as an alias for **"why"** (`commands.js` — both check the same condition).
- `renderWhyExplanation`'s ingredient list (`src/verdict.js`) now sorts: ❌ violations first, then ⚠️ cross-contamination cautions, then ✅ user overrides, then everything else — stable within each group. Previously it was pure scan order, which could bury the actual violation deep in a long ingredient list.

### 1d. `profileLabel` collapsing (the "Vegetarian, Eggless, Vegan" bug)
- **Root cause**: picking "Vegan" writes THREE separate restriction entries internally (vegetarian/eggless/vegan — `CATEGORIES.vegan.extends = ['vegetarian','eggless']` in `watchlist.js`, each with its own `violatingTags`, by design — needed for correct verdict matching). The DISPLAY label just joined all three labels, unfiltered.
- **Fix**: `src/profiles.js`'s `effectiveRestrictions()` now filters out any restriction whose category is a strict ANCESTOR of another restriction present (via the existing `ancestorsOf` extends graph) before building `profileLabel`. The underlying `restrictions` array (verdict matching) is completely untouched — display-only fix.
- A Vegan pick now shows just "Vegan"; a Jain user still correctly shows "Vegetarian, Jain" (Jain doesn't extend vegetarian, so no collapsing there — this is intentional, not a bug).

### 1e. The "Jain apparition" bug — stale "why" snapshot after a profile edit
- **Root cause #1 (race condition)**: the `why:${phone}` KV snapshot (used by "why"/"details") is written fire-and-forget via `ctx.waitUntil`. Two scans' background writes could complete OUT OF ORDER, letting an OLDER scan's write silently clobber a NEWER one — "why" would then explain a completely different, earlier product. Symptom seen live: a Lay's Classic Potato Chips scan's "why" showed an unrelated Ching's Masala breakdown.
- **Root cause #2 (stale profile after edit reissue)**: after a conversational edit ("flag peanut for me") re-issues an "Updated verdict for your last scan" message using a freshly recomputed profile, that reissue never wrote the NEW profile back into the snapshot. A later bare "why" recomputed against the STALE pre-edit profile still in KV — this is exactly how a cleared Jain restriction reappeared in "why" output minutes after a profile reset.
- **Fix**: new shared module `src/why-snapshot.js` — `writeWhySnapshot(env, phone, scannedAt, payload)`. Stamps every write with the triggering request's own timestamp and REFUSES to overwrite a newer snapshot with an older one (fixes race). ALL 4 write call sites (2 fresh-scan writes in `rebuild-food.js`, 2 reissue writes — `commands.js`'s flag-edit reissue and `pending-registry.js`'s `applyUnflag`) now go through this one function (fixes the reissue staleness).
- Verdict cache (`src/verdict-cache.js`) bumped through `v2` → `v3` → `v4` this session as `evald`'s shape/content changed (see comments in that file for the full history) — each bump documented with WHY, so don't re-bump without checking whether the current version already covers your change.

### 1f. Multi-item flag/unflag — the "regex only catches one item" bug class
Found via a live bug report: "can you flag peanut, shellfish for me?" only flagged peanut. Root cause: `parseProfileEdit` (`src/edit-parser.js`) had a strict single-{action,tag} contract on BOTH the dictionary shortcut (returned on first match) and Claude's own prompt (asked for exactly one tag).
- **Flag side, fixed**: dictionary loop now collects EVERY resolved allergy term (`"allergic to X and Y"`). New `tryMultiFlagClause` regex handles `"flag X, Y for me"` / `"also flag X, Y"` phrasing, general tag lookup (not allergy-tier-restricted). Returns `{action:'flag', tags, unresolvedTerms}` for 2+ terms, collapses to the old `{action:'flag', tag}` shape for exactly one — every existing caller stays compatible.
- **Unflag side, fixed too** (same bug class, user explicitly asked to extend the fix): new `tryMultiUnflagClause`, bounded to the same clear verb triggers (`remove/unflag/stop flagging/don't flag/no longer flag`) — deliberately NOT extended to "I eat X now" phrasing (genuinely needs per-item Claude judgment). `canUnflag` still applied per tag, partitioning into `tags` (safe), `refusedTags` (core rule, no override mechanism), `unresolvedTerms`.
- `commands.js`'s flag/unflag branches both now loop over multiple tags, reporting every outcome (flagged / already-flagged / refused / unresolved) in one combined message — nothing silently dropped.
- **P1-52b safety rule extended, not weakened**: removing an ALLERGY-tier restriction still requires explicit confirmation — `remove_confirm`'s pending shape changed from a single `tag` to a `tags` ARRAY (`src/pending.js`), so one "Yes" can now confirm removing several allergy tags at once instead of forcing them through one at a time. `armRemoveConfirmation`/`applyUnflag` (`src/pending-registry.js`) both accept a single tag OR an array now.
- A stale pre-deploy single-`tag` `remove_confirm` pending record fails the new validation and resets to null automatically (same "corrupt → start fresh" contract as everywhere else) — harmless given its 10-minute TTL.

### 1g. Reset now clears scan history too
- `resolveResetConfirm` (`src/pending-registry.js`) now calls new `deleteScanHistory(env, phone)` (`src/scan-history.js`) and deletes the `why:phone` KV snapshot outright.
- Confirmation copy updated to say so honestly: `"This clears your diet, tradition, every rule you've set, and your scan history — but keeps your account."`

### 1h-pre. Two smaller live-testing fixes (category-ask + variance-ask copy)
These landed earlier in this same uncommitted batch, before the verdict-format work:
- **`findTriggeredCategory` (`src/category-ask.js`) "already flagged" bug**: a restriction added via free text ("allergic to peanut") is stored under a synthetic `tag:peanut` category (`profiles.js`'s `addTag`), which has no node in the category graph — the existing `ancestorsOf(r.category)`-based "already confirmed" check never resolved it back to the real `peanut` category id. Symptom: a user who'd already typed "allergic to peanut" still got asked "want me to always call that out for you?" as if peanut had never been confirmed. Fixed with a fallback check: a category is now ALSO treated as already-confirmed if every one of its discriminator tags is already covered by the user's restricted tags, regardless of which path (category picker vs free text) confirmed it.
- **Variance-ask copy fix (`src/variance-ask.js`)**: `buildVarianceAsk`'s body used to read "Contains {X} — is that ok for you?" — confusing, because the verdict shown ABOVE it already gave a definitive conflict call using the strict-by-default assumption; the old wording read as if the bot hadn't already decided. Reworded to "I flagged {X} above by default — is that right for you, or is {X} actually fine to eat?" — makes clear it's a forward-looking preference question, not re-litigating the verdict just shown.

### 1h. Spontaneous diet declaration ("im vegetarian" with no pending ask)
Found via a live bug: user typed "im vegetarian" and got back "Are you sure? I can flag Jain for you 🙏🏾" (a `category_pick` reask about Jain).
- **Root cause**: `rebuild-food.js`'s category-ask trigger DELIBERATELY allows a later category ask to replace an earlier UNANSWERED `diet_pick` — "an unanswered ask must never permanently block a later one" (see that file's own comment — this is an intentional tradeoff, don't reverse it). A second scan between the original diet ask and the user's reply silently swapped the pending `diet_pick` for a `category_pick` about Jain, and "im vegetarian" got reinterpreted against the wrong question.
- Separately: even without that collision, a bare "im vegetarian" with NO pending ask at all previously did NOTHING — there was no handler for a spontaneous, unprompted diet statement anywhere in the app (only worked as a `diet_pick` reply, or after "change my diet").
- **Fix**: new `hasSelfDeclaredDiet(text)` gate in `src/diet-allergy-parser.js` — requires "I'm"/"I am"/"im" IMMEDIATELY before a diet word (tight, so a food question like "is this vegetarian?" never misfires). Wired into `commands.js`, running BEFORE any pending resolution — takes priority over whatever's pending and clears it. Reuses the existing, now-exported `resolveDietPickFreeText` (`pending-registry.js`), so it composes correctly with an allergy clause in the same message ("im vegetarian, allergic to peanuts and sesame" sets both).
- `handleCommand`'s signature gained a trailing `ctx` parameter (threaded from `worker.js`) so this new code path can properly background its analytics write via `ctx.waitUntil` instead of an orphaned promise.
- **Bonus bug found and fixed while building this**: `resolveDietPickFreeText` was REPLACING `confirmed_profiles` wholesale on a base-diet-only pick (`fields.confirmed_profiles = [diet.base_diet]`). Barely mattered when this only ran once at onboarding (before any category could be confirmed yet) — but a category-ask-confirmed allergy (e.g. "Peanut allergy", which lives in `confirmed_profiles` too — see `category-ask.js`'s `ROW_ACTIONS`) would have been silently erased the moment a user later restated their diet in passing. Now MERGES instead of replacing.

---

## 2. Known, deliberately-deferred items (from the earlier PR #88 session, still open)

1. `jain_customize_pick` still has no context-aware fallback wired (same primitive as `variance_pick`/`category_pick`, ~5 lines, not done).
2. `classify.js`'s fuzzy-intent regexes are untouched by design — pruning them is gated on real prod traffic proving out the context-aware fallback pattern first. **Still blocked**: prod has had almost no traffic on the new code since none of THIS session's work has reached prod yet.
3. Egg/dairy → ALLERGY tier reclassification's downstream self-check-line frequency is still unmeasured (no new work needed to measure it — `scan_history.flagged_tags` already has what's needed, just needs a query once there's real traffic).
4. The bigger onboarding-redesign's tap-based multi-select "allergy loop" was designed on paper, never implemented (typed path + lazy asks were judged sufficient).

## 3. New items surfaced THIS session, not yet acted on

1. **"Suitable for X diet" primary-diet inference is a heuristic, not verified for Jain/BAPS users.** It uses `profileLabel.split(', ')[0]`, which is reliable for base-diet picks (Vegetarian/Vegan/Eggetarian) but would show "Vegetarian" instead of "Jain" for a Jain user's safe verdict. Flagged to the user, not yet corrected — ask before changing since it may be intentional-enough as-is.
2. **`classify.js` has no general handler for other spontaneous profile statements** beyond diet declarations (e.g., "I follow a halal diet", "I only eat vegetarian food" — phrasings that don't match `hasSelfDeclaredDiet`'s tight "I'm X" pattern). Deliberately scoped narrow to avoid false positives; broadening it is a real, reasonable follow-up if more live bugs surface the same class.
3. **Prod is now significantly behind staging** — see §0. Every fix in §1 needs a prod deploy at some point; confirm with the user first (explicitly the one hard-to-reverse, high-blast-radius action in this whole session, per the standing safety posture).

---

## 4. Architecture decisions LOCKED this session (don't silently reopen)

- **Verdict format v3 (§1b) is the current locked shape** — supersedes the two earlier verdict-format iterations from earlier in this same session. If you're tempted to "simplify" it further, ask first; it's already been through three rounds of live-tested revision.
- **Disclosure mode (no diet set) keeps its fuller "Diet Compatibility"/"Contains" bulleted shape, permanently different from verdict mode's minimal shape** — this was an explicit, deliberate choice (disclosure mode's only value is surfacing notable ingredients, since there's no personal preference to call "compatible"/"in conflict" against).
- **P1-29b's allergy self-check is non-negotiable and NOT deduplicated against the "Contains"/"Why" line** — even if the same ingredient already caused the violation, it's still allowed to appear again in "Note - other allergens detected" ONLY when it's genuinely an "other" (different) allergen; an allergen already covered by a CONFIRMED restriction is excluded from "Note" (§1e's sibling fix, see `verdict-eval.js`'s `allergens` field) — but this exclusion is keyed on "already in the user's confirmed restrictions," not on "already named in this specific Why line."
- **Multi-item flag/unflag never weakens the P1-52b allergy-removal confirmation** — it extends to cover several allergy tags in one confirmation, never skips it.
- **"details" is now a permanent alias for "why"**, not a one-off — any future copy pointing at the ingredient breakdown should feel free to say either.
- **`hasSelfDeclaredDiet` requires literal "I'm"/"I am" immediately before the diet word** — this is deliberately conservative to avoid misfiring on food questions. Don't loosen it without a specific reported gap driving the change.

---

## 5. Recommended next actions, in order

1. **Confirm with the user whether to commit** the ~28 modified files + `src/why-snapshot.js` — nothing from this session has a commit checkpoint yet. Given the volume, consider whether they want ONE large commit or several logical ones (verdict redesign / bug-fix batch / etc.) — ask, don't assume.
2. **Once committed**, this is a `main`-branch session (no feature branch was used) — matches how the PRIOR session in this same file also ended up, so this may be accepted practice for this user, but the repo's own `CLAUDE.md` documents a branch→staging→PR→merge→prod workflow. Worth a quick gut-check with the user on whether to formalize this batch into a PR before it goes further.
3. **Prod deploy** is fully outstanding for everything in §1 — confirm explicitly before running `npx wrangler deploy` (no `--env`), matching this session's own established practice of treating prod deploys as requiring active confirmation. Migration-wise: no NEW schema migrations were added this session (only KV/logic changes), so no Supabase migration prep is needed before a prod deploy — just the code.
4. Consider the 3 "new items surfaced this session" (§3) as the next round of live-testing targets once prod catches up, or continue finding bugs on staging.

---

## 6. Quick reference — files touched this session, by concern

```
Typing indicator:          src/whatsapp.js, worker.js
Verdict redesign (x3):     src/verdict.js, src/verdict-eval.js, src/verdict-cache.js
profileLabel collapsing:   src/profiles.js
"why" snapshot bug:        src/why-snapshot.js (NEW), src/rebuild-food.js,
                            src/commands.js, src/pending-registry.js
Multi-tag flag/unflag:     src/edit-parser.js, src/commands.js, src/pending.js,
                            src/pending-registry.js
Reset + scan history:      src/scan-history.js, src/pending-registry.js
Spontaneous diet decl.:    src/diet-allergy-parser.js, src/commands.js,
                            src/pending-registry.js, worker.js
Onboarding copy:            src/onboarding.js (DIET_PICKLIST body reworded
                            alongside the verdict redesign, references
                            "details" and the new footer CTA)
```

Test files updated in lockstep with every source change above — `npm test` is green (746/40) as of this handoff. If it isn't when you read this, something changed since — investigate before trusting anything above.
