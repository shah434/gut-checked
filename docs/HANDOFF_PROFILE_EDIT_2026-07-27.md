# HANDOFF — profile-edit consolidation (2026-07-27)

**Read this file if you are resuming work on how the bot writes personal
dietary rules (allergies, "don't flag onion", "I'm sensitive to dairy",
etc.).** It is written to be read cold, by a human or a future Claude
session with zero prior context on this thread.

```yaml
status: shipped_to_prod              # updated 2026-07-27 (later same day)
commit: b81db728f6fdb3010672ed3b66686f2162f68f78   # rounds 1-4; see "Round 5+" below
branch: main
pushed_to_origin: true
deployed_to:
  staging: true
  prod:    true      # worker asksamta-ingredient, version 359dccee, 2026-07-27
tests: "45 files, 979 passing, 0 failing"
db_migration_required: true          # 017/018/019 — ALL RUN in both projects
migrations:
  017_rule_added_at:        run      # dates on personal rules
  018_egg_allergy_backfill: run      # existing declared egg allergies -> category
  019_profile_edit_events:  run      # per-rule edit telemetry + 2 views
new_files:
  - src/profile-edit.js
  - src/edit-events.js
  - tests/profile-edit.test.js
  - tests/commands-profile-edit.test.js
  - tests/edit-events.test.js
entry_point_for_resuming: "MEMORY.md section '7b. Profile-edit surface'"
```

> **This document describes rounds 1–4 only.** Everything after them — the
> diet-switch fix, the dairy/gluten widening, the egg category, rule dates,
> per-rule telemetry, and the last writers moving into the module — landed the
> same day and is recorded in MEMORY.md §7b, which is the authoritative list.
> The "still open" section below (§5) has been kept current; the round-by-round
> narrative has not been extended past round 5.

---

## 1. Why this work happened

The user asked for a review of "how do we make changes to
ingredients/allergies — what's brittle?" That review (not committed as a
document, but summarized in this chat thread) found **eight independent call
sites** hand-writing to the same two/three DB columns
(`restricted_ingredients`, `ingredient_overrides`, `confirmed_profiles`),
each with its own merge logic, dedupe behavior, and idea of what "turn a rule
off" means. Every prior fix to this area (visible in the git history and in
code comments dated 2026-07-24 through 2026-07-26) was a patch to ONE of
those eight sites for ONE reported bug. The review's thesis: the bug class
recurs because there is no single place that owns "what does editing a
personal rule mean," not because any individual patch was wrong.

The user approved a plan to fix this in four rounds. All four are done.

## 2. What changed, precisely

### Round 1 — the write module + outcome-based unflag

**New file: `src/profile-edit.js`.** Two rules it enforces that nothing
enforced before:

1. **A write is defined by its OUTCOME, not by which column it touches.**
   `planUnflag(user, tags)` does not just delete a `restricted_ingredients`
   row — it checks, AFTER the deletion, whether the tag is `isRestricted()`
   for that user, and if so:
   - if it is one of the user's overlay's documented `variancePoints`
     (`CATEGORIES[overlay].variancePoints` in `watchlist.js`), writes an
     `allow` override — the one sanctioned mechanism.
   - otherwise, refuses to invent an override, and reports the tag under
     `stillFlagged` (user's own entry deleted, but a template rule still
     covers it) or `refused` (nothing to delete, and no override permitted).
2. **`isRestricted(user, tag)` is derived from `effectiveRestrictions()`**,
   the exact function `verdict-eval.js` uses to decide real verdicts. There
   is a test (`profile-edit.test.js` — "isRestricted agrees with
   evaluateVerdict") pinning these two never diverging.

**The bug this closes, reproduced and verified before the fix:**
```
vegetarian user has personally flagged shellfish (their own allergy).
shellfish ALSO carries category:['shellfish','vegetarian','vegan'], so
the vegetarian diet template ALSO already forbids it.

OLD behavior: "remove shellfish" -> delete the restricted_ingredients row
             -> no override written -> "Done — shellfish unflagged" SENT
             -> next scan of a shrimp product: still not_safe.
NEW behavior: same delete, but the reply says "I've removed your own
             shellfish rule — but I'll still flag shellfish, because it's
             part of your Vegetarian profile."
```

Also migrated in this round: `applyUnflag` (pending-registry.js), the
conversational flag path (commands.js), and the category-ask write
(pending-registry.js — this was the one write site with NO dedupe at all;
picking the same category-ask row twice used to create a duplicate entry).

**Read-time permission enforcement.** `canUnflag(user, tag)` moved to
`src/profiles.js` (it has to live there — `effectiveRestrictions` needs to
call it, and `profile-edit.js` already imports `profiles.js`, so defining it
in `profile-edit.js` would be a cycle). `profile-edit.js` re-exports it.
`effectiveRestrictions()` now drops an `allow` override the user is not
CURRENTLY entitled to hold, not just refusing to WRITE one they should not
have. This closes a second verified bug: a BAPS user allows onion (a
documented BAPS variance point) via "It's fine for me," then switches to
Jain — where onion is NOT a variance point — and the stale override kept
clearing onion on every future scan, with no picker able to show or undo it
(it was not "flagged" from Jain's perspective, and its overlay-scoped
picker only shows the CURRENT overlay's variance points).

### Round 2 — categories are a first-class rule type

**The problem:** `restricted_ingredients` can only ever hold a single TAG.
Some restrictions genuinely span multiple tags — "gluten" is
`wheat`+`barley`+`rye`+`wheat_starch`+`oats_cross_contam`; "dairy" is
`milk_solids`+`ghee_butter_cream`+`paneer_khoya_curd`+`buttermilk_milk_fat`+
`lactose`+`whey_casein`. The category-ASK (tapping "Gluten-free") has always
written to `confirmed_profiles` (a different column) to express this
correctly. But NOTHING in the typed/conversational path could produce a
`confirmed_profiles` entry. So typing "allergic to wheat" only ever flagged
`wheat` — barley and rye stayed unflagged, a real coverage gap for a celiac
user, verified with a probe script before the fix.

**The design:** a "rule id" is now either a bare tag id (`'egg'`) or a
prefixed category id (`'category:gluten_free'`). `parseRuleId` /
`categoryRuleId` / `ruleLabel` in `profile-edit.js` are the only place that
knows the prefix convention. `planAddRules(user, ruleIds)` is the new single
front door for flagging — it dispatches each id to `planFlag` (tags) or
`planConfirmCategory` (categories) and returns one merged report, so a
caller never has to know which kind a given word turned out to be.

`CATEGORY_ALIASES` in `watchlist.js` maps free-text words with NO single-tag
equivalent (`gluten`, `celiac`, `dairy`, `milk`) to the category id.
`resolveRestrictionTerm(term)` in `diet-allergy-parser.js` tries the
category first, then falls back to the existing tag resolver.

**Deliberately excluded from the category-alias list:** `lactose` — it is a
TAG inside `dairy_free`, not its own category, and stays narrow on purpose
(that narrowness is the entire reason the category ask has a separate
"Lactose-free (certified dairy OK)" row).

### Round 2.5 — the user's correction (read this if you are touching allergen tags)

After round 2 shipped, the user said: **"keep peanut / sesame / soy /
lactose because they are their own category."** I verified this against the
actual `CATEGORIES` object before changing anything (do the same before
touching this area again):

```
peanut, tree_nut, sesame, soy, shellfish  -> each a CATEGORY *and* a TAG id
lactose                                    -> a TAG only, no matching category
```

Each of `peanut`/`tree_nut`/`sesame`/`soy`/`shellfish`'s CATEGORY (not tag)
trigger set includes its own `cross_contamination:*` tag
(`allTriggersForCategory('peanut') === ['peanut', 'cross_contamination:peanut']`).
So confirming the CATEGORY is what makes "may contain peanuts" a hard ❌;
confirming only the bare TAG leaves that a ✅. Verified with a probe before
and after:

```
"May contain peanuts" for a declared peanut allergy:
  before this fix (stored as bare tag 'peanut'):      verdict = safe   <- WRONG, an allergen false negative
  after  this fix (stored as 'category:peanut'):      verdict = not_safe
```

**The fix:** `promoteToCategoryRule(ruleId)` in `profile-edit.js` — if a
resolved rule id is a tag AND `REMOVABLE_CATEGORIES` (which is
`ALLERGY_ONLY_CATEGORIES` + `dairy_free`) contains it as a category, promote
it. Applied centrally inside `planAddRules`, so every entry point (the
dictionary "allergic to X" clause, the Haiku single-tag fallback, the diet
ask's typed path) lands in the same state. `canUnflag` and `planUnflag` were
both widened to recognize the TAG word ("remove peanut") and correctly clear
the CATEGORY it was promoted to — otherwise a user would type the natural
phrasing to remove their own allergy and be refused.

`lactose` was NOT touched by this — it correctly stays a bare tag; there is
a test (`profile-edit.test.js` — "promotes an allergen that is its own
category") asserting BOTH directions so this distinction cannot silently
regress.

**Also fixed in this round:** duplicate display when a tag is both a legacy
`restricted_ingredients` entry AND a newly-confirmed category (dedupe in
`profile-view.js`'s `removableRules`/`getProfileViewText`).

### Round 3 — the profile view

`confirmedRemovableCategories(user)` in `profile-edit.js` — the categories
this user confirmed that they are entitled to remove (i.e. in
`REMOVABLE_CATEGORIES`, which deliberately EXCLUDES diet identities like
`vegetarian`/`vegan` — those are "change my diet," not an ingredient rule).

Before this round, verified live:
```
user taps "Gluten-free":
  - enforced on every scan:        YES (via confirmed_profiles, always worked)
  - shown in "my profile":         NO  ("Allergy / Ingredient flagged: none set")
  - removable via any picker:      NO  (removableRuleTags returned [])
```
Now all three are consistent. `getProfileViewText` and both removal pickers
(`buildRemovableRulesPicker`, `buildAllergyRemovePicker`) read
`confirmedRemovableCategories` alongside the tag-level rules.
`profile-view.js` also switched to reading `profile.overrides` (the
SANITIZED map `effectiveRestrictions` returns) instead of the raw
`ingredient_overrides` column, so a stale/unentitled override (round 1's
fix) can no longer be DISPLAYED as active even though the verdict does not
honor it — the view must never contradict the verdicts it explains.

### Round 4 — the parser and the gate

**`parseProfileEdit` (`src/edit-parser.js`) now returns exactly ONE shape,
always:**
```js
{ flag: [], unflag: [], refused: [], unresolved: [], reason: null }
// or `null` on API/parse failure — caller must apply nothing
```
It used to return FOUR different shapes depending on how many terms
resolved and whether it was a flag or unflag (`{tag}`, `{tags,
unresolvedTerms}`, `{tags, refusedTags, unresolvedTerms}`, `{action:
'refused', tag}`, plus an `'unclear'` variant). Every caller wrote
`parsed.tags || [tag]`. **This arity-dependent shape-switching is the
mechanical reason terms kept getting silently dropped** across at least
four prior "live bug" fixes visible in the code comments (2026-07-24
through 2026-07-26) — each fix patched ONE new sentence shape that had
landed in a bucket the caller had not destructured. `isActionableEdit(edit)`
tells the caller whether to reply at all.

**`commands.js`'s conversational-edit block** (~100 lines) was rewritten
against the single shape and is now much shorter — it iterates the five
buckets unconditionally instead of branching on `parsed?.action`.

**`shouldTryProfileEdit(text)`** (new, exported from `edit-parser.js`,
replacing the inline `RE_EDIT_SIGNAL` regex check that used to live directly
in `commands.js`) is the pre-filter deciding whether a Haiku call is worth
making at all. `RE_EDIT_SIGNAL` (explicit verbs: "flag X for me", "remove
X", "allergic to X", etc.) is unchanged. A NEW pattern,
`RE_AVOIDANCE_SIGNAL`, catches indirect phrasing that previously matched
NOTHING and silently wrote nothing at all:
```
"I'm sensitive to dairy"     "we avoid gelatin"        "my son cannot have nuts"
"peanuts are a problem"      "dairy makes me sick"     "keep peanut away"
"I have a peanut issue"      "she reacts to soy"       "I can't have shellfish"
```
Anything ending in `?` is excluded from the avoidance pattern (a QUESTION —
"what should I avoid?" — belongs to the food journey, not an edit).

**The ordering bug:** `hasSelfDeclaredDiet` ("I'm vegan") fires BEFORE the
edit parser gets a turn, and used to `return true` unconditionally after
applying the diet — so `"I'm vegan now, remove peanut"` applied the diet
and SILENTLY DROPPED the removal, verified before the fix. The fix: only
return early when the diet parser itself consumed a restriction clause
(`resolvedAllergyTags`/`resolvedCategories`/`unresolvedAllergyTerms` all
empty means it did not); otherwise fall through to
`shouldTryProfileEdit`/`parseProfileEdit` for the rest of the message.
Verified in both directions in `tests/commands-profile-edit.test.js`.

**`commands.js` had NO test file before this round** — that is the
structural reason the ordering bug survived: every `parseProfileEdit` UNIT
test passed while the CALLER threw half the message away before the parser
ever ran. `tests/commands-profile-edit.test.js` is new — it drives real
`handleCommand()` dispatch with `fetch` stubbed by URL for all three
outbound services (Supabase, WhatsApp Graph API, Anthropic).

**Fish:** `fish_derivatives` in `watchlist.js` had only COMPOUND aliases
("fish sauce", "anchovy") and was `TIERS.RELIGIOUS` — so a plain "allergic
to fish" resolved to nothing (no alias match), and even if it had, the
allergy resolver rejects non-ALLERGY-tier tags. Added the bare `fish` alias
and reclassified to `TIERS.ALLERGY` (mirrors the earlier egg/dairy
reclassification). `seafood` was deliberately NOT added — it is
ambiguous between fish and shellfish, same treatment as "nuts" (peanut vs
tree_nut): left unresolved so the user gets asked rather than guessed at.

### Round 5 — the diet-switch confirmation carries the whole message (2026-07-27, later)

Round 4 fixed `"I'm vegan now, remove peanut"` only for a user with NO diet
confirmed yet. When a diet IS already confirmed, the statement doesn't apply
directly — `armDietSwitchConfirmation` stores the raw text and asks
"switch to Vegan?". The "Yes" path replayed that text through
`resolveDietPickFreeText` ALONE, so everything the diet parser cannot see was
dropped again, one round trip later. Both directions were live:

```
"I'm vegan now, remove peanut"          -> diet switched, removal discarded
"I'm vegan now, and sesame makes me sick" -> diet switched, ALLERGY discarded
```

The second is the severe one — a restriction the user declared and we then
never enforce, the same false-negative class as round 2.5.

**The fix is a de-duplication, not a patch.** The ~55-line conversational-edit
block that lived inline in `handleCommand` is now
`applyConversationalEdit({ phone, user, text, env, track })` in
`pending-registry.js` (it goes there, not in `commands.js`, because
`pending-registry.js` cannot import `commands.js` — it would be a cycle — and
it already owns `applyUnflag`). On top of it,
`applyDietStatement({ phone, trimmed, user, env, waitCtx, track })` applies a
diet statement AND, when the diet parser consumed no restriction clause of its
own, hands the same text to the edit parser. `handleCommand` and
`resolveDietSwitchConfirm` both call that one function, so a switch and a
first-time declaration cannot treat one message differently again.

Two smaller things fixed alongside, both required for the above to be correct:

- `resolveDietPickFreeText` now `Object.assign`s its write into the in-memory
  `user`, not just `pending_action`. The edit parser runs against that object
  microseconds later, and a stale `base_diet`/`confirmed_profiles` would have
  made `planUnflag` judge "is this still flagged?" against the diet the user
  just LEFT.
- `handleCommand` now returns `true` after a handled diet statement whether or
  not the edit half turned out actionable. It used to fall through to the food
  journey in that case, which answered the same message a second time on top
  of the diet confirmation — and the switch path has no such fall-through, so
  keeping it would have preserved the very divergence being fixed.

Three tests added to `tests/commands-profile-edit.test.js`, driving the real
round trip (`handleCommand` arms → `resolvePending` answers "yes"). Verified
they FAIL against the pre-fix line and pass after.

## 3. Files touched (rounds 1–4 committed in `b81db72`; round 5 separately)

```
NEW    src/profile-edit.js                  the write module (~330 lines)
NEW    tests/profile-edit.test.js           32 tests
NEW    tests/commands-profile-edit.test.js  8 tests, real handleCommand dispatch
MOD    src/profiles.js                      canUnflag + REMOVABLE_CATEGORIES moved here (cycle);
                                             effectiveRestrictions enforces canUnflag on overrides
MOD    src/watchlist.js                     CATEGORY_ALIASES, findCategoryByAlias, fish reclass
MOD    src/diet-allergy-parser.js           resolveRestrictionTerm, resolvedCategories in output
MOD    src/edit-parser.js                   single return shape, shouldTryProfileEdit, canUnflag
                                             now imported from profile-edit.js (was defined here)
MOD    src/pending-registry.js              applyUnflag/category-ask route through profile-edit.js
MOD    src/commands.js                      conversational-edit block rewritten; ordering fix
MOD    src/profile-view.js                  confirmed categories shown + removable; sanitized
                                             overrides; ruleTitle replaces humanizeTagCapitalized
MOD    tests/profiles.test.js               override-guard fixture fix + 2 new tests
MOD    tests/profile-view.test.js           category visibility/removal tests
MOD    tests/diet-allergy-parser.test.js    resolveRestrictionTerm tests
MOD    tests/edit-parser.test.js            fully rewritten against the single shape (64 tests)
MOD    tests/pending-registry.test.js       1 new test (partial-unflag honesty)
MOD    CLAUDE.md                            3 new "Key Conventions" bullets (see below)
MOD    MEMORY.md                            section "7b. Profile-edit surface" rewritten
```

**Deleted (dead code found and removed along the way, confirmed dead
against `git show HEAD` before removal each time):**
- `TIERS`, `allergyRuleTags` imports in `pending-registry.js` (already dead
  before this session)
- `humanizeTagCapitalized` in `profile-view.js` (replaced by `ruleTitle`,
  which handles both tags and categories)

**Known but deliberately NOT deleted:** `customizedCount` (computed in
`profiles.js`, threaded through all 3 `evaluateWithProfile` return shapes in
`verdict-eval.js`) is DEAD — nothing renders it, the receipt line that used
to show it was removed 2026-07-25 and there is a test
(`tests/verdict.test.js:227`) pinning it removed. **A background task is
already queued for this** (see section 6) — do not re-discover it as new.

## 4. Read before touching this area again

**In `CLAUDE.md`, "Key Conventions" section, verbatim, three new bullets:**
> Never write `restricted_ingredients` / `ingredient_overrides` /
> `confirmed_profiles` directly. Go through `planAddRules`/`planUnflag` in
> `src/profile-edit.js`... A caller MUST report `stillFlagged`/`refused`
> back to the user: those mean the rule survived the edit.
>
> A personal rule is a tag (`egg`) or a whole category
> (`category:gluten_free`). Declared allergies that are BOTH a tag id and a
> category id (peanut/tree_nut/sesame/soy/shellfish) are stored as the
> category — `promoteToCategoryRule` does this centrally...
>
> `parseProfileEdit` returns exactly one shape — `{ flag, unflag, refused,
> unresolved, reason }`... `canUnflag` (`src/profiles.js`) is the one
> permission rule, and `effectiveRestrictions` enforces it at READ time...

**In `MEMORY.md`, section "7b. Profile-edit surface"** — the authoritative,
up-to-date list of what remains open (reproduced in section 5 below so this
document is self-contained, but MEMORY.md is the one to keep current if
anything here changes).

## 5. What is still open, in priority order

Copied from `MEMORY.md` §7b at the time of this handoff — check that file
for anything more recent than this handoff:

1. **Four un-migrated writers still bypass `profile-edit.js`:**
   `resolveVariancePick`, `resolveJainCustomizePick` (both
   `pending-registry.js`), the Customize Flow reply (`worker.js` calling
   `flow-customize.js`'s `applyCustomizeFlowResponse`), and
   `resolveResetConfirm` (which wipes the columns directly — arguably fine
   as-is since "reset" means "wipe everything," but not yet routed through
   the module for consistency).
2. **No telemetry on WHAT a profile edit wrote or dropped.** `track()`
   records only the outcome NAME (`profile_edit_conversational`,
   `profile_edit_refused`, etc.), never the actual tags/terms. Given the
   entire bug class this session addressed was "a term silently
   disappears," this is the metric that would have caught every one of them
   without needing a user to notice and report it.
3. ~~**A diet SWITCH that also carries an edit still drops the edit.**~~
   **FIXED 2026-07-27 (round 5, below).** The conversational-edit block moved
   out of `commands.js` into `applyConversationalEdit`
   (`pending-registry.js`), and both the spontaneous path and the switch
   confirmation's "Yes" now go through one `applyDietStatement`.
4. **`seafood` is deliberately unresolved** (ambiguous fish/shellfish, same
   treatment as "nuts"). Not a bug — a discipline. Do not "fix" this by
   guessing one.
5. **Fish is not counted by `hasConfirmedAllergy`** (`profiles.js`) — its
   `ALLERGY_ONLY_CATEGORIES` list has no `fish` entry because
   `fish_derivatives` has no CATEGORY of its own (unlike peanut/etc.). This
   only affects the one-time "got allergies?" receipt-line invite; a real
   fish allergy IS correctly enforced on scans. Giving fish its own category
   (with a `cross_contamination:fish` tag, matching the peanut/etc.
   pattern) is the properly-scoped fix, and is content-team-shaped work
   (deciding the category's `discriminators`/`pickerRows` per
   `watchlist.js`'s existing conventions), not a quick patch.
6. **A typed SINGLE-term category removal ("remove gluten") still goes to
   Haiku**, which only knows tag ids from its prompt — it may fail to place
   it. The MULTI-term clause (`tryMultiUnflagClause`) and both pickers
   handle it correctly via `resolveClauseTerm`. A tag-WORDED single removal
   ("remove peanut") works via the `canUnflag`/`promoteToCategoryRule`
   widening in round 2.5.
7. **`customizedCount` is dead code** — see section 3 above and section 6
   below (already queued as a background task, do not duplicate).

## 6. Already-queued follow-up (do not re-create)

A background task titled **"Remove dead customizedCount field"** was
spawned via `spawn_task` during this session, targeting: delete the field
from `src/profiles.js`'s `effectiveRestrictions` (both the computation and
the two places it appears in returned objects) and from the three return
shapes in `src/verdict-eval.js`'s `evaluateWithProfile`. It explicitly does
NOT touch `tests/verdict.test.js`'s existing regression test (which asserts
the line stays absent from rendered output) and does NOT bump
`CACHE_SCHEMA_VERSION` (the field is unread, so a stale cached verdict
carrying it is not misread). If that task chip is still pending when you
read this, do not start the same work again from scratch — check its status
first.

## 7. Promoting to production — DONE 2026-07-27

Left undone by the session that wrote this document; carried out later the
same day, after migrations 017/018/019 were run in both Supabase projects and
the staging smoke test below was walked. Recorded here for the next promotion:

```bash
git status                    # confirm working tree matches commit b81db72, nothing else pending
npx vitest run                # confirm still green (44 files / 936 tests as of this handoff)
npx wrangler deploy           # NO --env flag == prod. Main branch only, per CLAUDE.md.
```

No DB migration is required — every column this work touches
(`restricted_ingredients`, `ingredient_overrides`, `confirmed_profiles`)
already exists in both the staging and prod Supabase schemas. This is a
pure application-logic change.

**Before promoting, actually exercise it live on staging** — this session's
verification was unit tests plus one-off Node probe scripts against the
pure functions, NOT a live WhatsApp conversation against the deployed
staging worker. CLAUDE.md's own standing instruction: "Live behaviour is
tested by deploying to staging and messaging the WhatsApp number directly."
That step has not happened yet for this change. Suggested smoke test
script against the staging number:
```
1. "I'm vegetarian"
2. "allergic to peanuts and gluten"        -> expect BOTH confirmed; "my profile"
                                               should show "Peanut allergy" AND
                                               "Gluten-free" as separate lines
3. scan/describe a product containing barley -> expect not_safe (gluten coverage)
4. "remove peanut"                          -> expect a plain confirmation
                                               (canUnflag recognizes the tag word
                                               even though it is stored as a category)
5. "I'm sensitive to dairy"                 -> expect it to actually flag something,
                                               not a conversational non-answer
6. "I'm vegan now, remove peanut" (after re-adding peanut and setting a
   different diet first) -> expect BOTH the diet switch confirmation AND,
   after confirming, the peanut removal to actually apply — this is item 3
   in section 5, known NOT yet fixed, so this step is expected to reveal
   that gap live, not a regression to be alarmed by.
```

## 8. Session housekeeping

- MEMORY.md's warnings about git (`.git/index.lock`) and wrangler (no
  Cloudflare auth in the sandbox) were STALE and have been superseded by
  this session's direct observation: `git status`/`commit`/`push` all
  worked cleanly with no lock file, and `wrangler whoami` showed an
  authenticated OAuth token (account "Ask Samta",
  `asksamtahelper@gmail.com`) with `workers:write` scope already present.
  If a future session hits the OLD documented problems, that means the
  environment regressed — do not assume the old warning is still accurate
  without checking.
- `CLAUDE.md` is committed with CRLF line endings; the rest of the touched
  files are LF (except `src/rebuild-food.js`, unrelated to this work, which
  is also CRLF — see MEMORY.md §2). An editing pass on `CLAUDE.md` silently
  converted it to LF partway through this session; it was caught and
  restored to CRLF (`perl -i -pe 's/\r?\n/\r\n/' CLAUDE.md`) BEFORE staging,
  so the actual commit diff is a clean 4-line addition, not a whole-file
  rewrite. Check line endings with `grep -c $'\r' <file>` before committing
  anything in this repo — this is a real, current trap, not a historical
  one.
