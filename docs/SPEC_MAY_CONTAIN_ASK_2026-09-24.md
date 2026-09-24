# Spec: ask how to treat "may contain" labels when an allergy is set up

Status: **built on branch `feature/may-contain-ask`, not deployed.** Written
2026-09-24. Decisions below were made by Parth in conversation on that date.
Revised the same day after an engineering review and an architecture review.
Tracked in issue #121.

**Where the build differs from this text (2026-09-24):**

- **The ⚠️ row's words.** The verdict no longer has a "Heads up:" allergen
  line; since the 2026-08 redesign it's `🚩 _Allergy_:` under *Worth knowing*.
  The warn-only row is `⚠️ _Heads up_: may contain peanuts — you asked me to
  just warn you about these.`, placed first in *Worth knowing*, and
  warn-only allergens are removed from the 🚩 row. Same intent, current format.
- **"Explain more"** adds the warn-only line to its ✅ Why sentence
  ("…no peanut. But: may contain peanuts — you asked me to just warn you
  about these.").
- **The typed path keeps `allowDietChain: false`.** The table in §5 said true;
  the typed path has never sent the chained diet question, and this feature
  doesn't start. The diet question still follows the may-contain *answer*.
- **One freshness list, whole.** `worker.js` imports all of
  `PROFILE_SELECT_FIELDS` rather than a subset. `select-route.js` (the form)
  now refreshes the same fields too: it read the KV copy only, which would
  have hidden the new column from the form path.
- **`rule_undos.advisory_warn` is only sent when non-empty**, so an
  environment without migration 031 never loses its Undo rows over it.

## Context

Labels often say "may contain peanuts", "made on shared equipment with sesame"
or "processed in a facility with wheat". Today, once someone declares an
allergy, every such line is a hard ❌. That is right for someone with a
severe allergy and wrong for someone with a mild one. People with mild
allergies usually eat these products. They get a ❌ on a large share of
packaged food, learn to ignore our ❌, and that makes the app less safe for
them, not more.

So when someone sets up an allergy, we ask them once how they want these
labels treated: as a no (❌), or as a warning only (⚠️).

## Decisions (locked)

1. **No allergy set → nothing changes.** "May contain" still shows as a ⚠️
   warning, as it does today (PRD P1-13).
2. **One follow-up question, only when an allergy is added.** It covers every
   allergy added in that exchange, and one answer applies to all of them. There
   is no button for choosing differently per allergy.
3. **The strict answer is the default.** If the user ignores the question,
   cancels it, or replies with something unclear, it stays ❌. The only way to
   get "warn only" is to tap or type it.
4. **"Warn only" turns ❌ into a ⚠️ Heads up line, never into nothing.**
   P1-13 holds: a may-contain line is always shown.
5. **Gluten is asked about** like any other allergy.
6. **Dairy is asked about only when the user declared it** (dairy_free added
   as their own rule). A vegan diet on its own never triggers the question.
7. **Diets are never loosened.** Vegetarian, vegan, Jain and BAPS rules stay
   exactly as they are.
8. **Skip an allergy the diet already covers.** If the user's diet already
   makes that "may contain" line a ❌ (example: egg for a vegetarian), leave
   that allergy out of the question. If nothing is left, send no question.
9. **Changing your mind = add the allergy again.** Adding an allergy the user
   already has asks the question again. There is no new typed command.
10. **Undo never asks.** Undo puts back the rule and whatever answer the user
    had before.
11. **Warn only keeps the ✅, with ⚠️ on the Heads up line.** The verdict is
    still "✅ Fits your rules". The may-contain line under it starts with ⚠️
    and says the user chose to be warned only (see section 8).
12. **Wording (Short version):**

    > Some labels say "may contain peanuts and sesame" or "made in a factory
    > that also handles them". That means there could be small traces.
    >
    > Should I treat those as a no for you?
    >
    > [ Yes, avoid these ]  [ Just warn me ]

## Current state (verified 2026-09-24)

**How "may contain" becomes ❌ today.** Each allergy is stored as a category,
and each category's list of forbidden tags includes its
`cross_contamination:*` tag(s) (`src/watchlist.js:954-1015`). The category's
full list comes from `allTriggersForCategory` and is loaded as a restriction in
`effectiveRestrictions` (`src/profiles.js:200-210`). Separately, every
may-contain line also becomes a ⚠️ caution whatever the profile says
(`collectCautions`, `src/verdict-eval.js:167`). So removing the
`cross_contamination:*` tags from one allergy's forbidden list is enough to
turn its ❌ into the ⚠️ that is already there. No new kind of warning is
needed.

**Which categories have a may-contain tag** (output of
`allTriggersForCategory`, run 2026-09-24):

| Category | May-contain tags | Allergy the user can declare? | Asked about? |
|---|---|---|---|
| peanut | `cross_contamination:peanut`, `cross_contamination:nuts_unspecified` | yes | yes |
| tree_nut | `cross_contamination:tree_nut`, `cross_contamination:nuts_unspecified` | yes | yes |
| sesame | `cross_contamination:sesame` | yes | yes |
| soy | `cross_contamination:soy` | yes | yes |
| shellfish | `cross_contamination:shellfish` | yes | yes |
| egg | `cross_contamination:egg` | yes | yes, unless the diet forbids egg |
| gluten_free | `cross_contamination:wheat` | yes | yes |
| dairy_free | `cross_contamination:dairy` | yes, when declared | yes, when declared |
| sulfites | none | yes | never (nothing to ask) |
| eggless | `cross_contamination:egg` | diet only | never (diet) |
| vegan | `cross_contamination:egg` (not dairy) | diet only | never (diet) |
| vegetarian / jain / baps | none | diet only | never |

Details that matter here:

- **The vegetarian diet includes `eggless`** (`src/profiles.js:46`), so "may
  contain egg" is already ❌ for every vegetarian, Jain and vegan user. That is
  why decision 8 exists.
- **Vegan does not forbid "may contain milk" today.** A vegan who also
  declares a dairy allergy should be asked about dairy.
- **`cross_contamination:nuts_unspecified` belongs to both peanut and tree
  nut.** If one of those two is strict, "may contain nuts" stays ❌. This works
  automatically because each category's forbidden list is edited separately.

**Where allergies get added** (every caller of `planAddRules`):

| Where | File:line | Asks the new question? |
|---|---|---|
| Tapping yes on the allergy question after a scan (uses `planConfirmCategory`) | `src/pending-registry.js:1496-1545` | yes |
| Typed message ("I'm allergic to peanuts") | `src/pending-registry.js:506` (`applyConversationalEdit`) | yes |
| Answering the diet question with allergies | `src/pending-registry.js:1201` | yes |
| The "anything else to flag?" loop after a scan | `src/pending-registry.js:1848` | yes, once, when the loop ends |
| Select form | `src/select-apply.js:156` | yes |
| Undo | `src/pending-registry.js:449` | **no** |

**Explain more re-runs the verdict from a saved copy of the profile.** Each
scan saves `{ hasProfile, profileLabel, restrictions, overrides }`
(`src/rebuild-food.js:502`, `:2737`), and "Explain more" calls
`evaluateVerdict(snapshot.taggedIngredients, snapshot.profile, …)`
(`src/commands.js:1224`). Anything that shapes the verdict but isn't inside
those four fields is lost on the re-run. That's how the live `weakSource`
mismatch happened (comment at `src/rebuild-food.js:2716`). **This is why the
setting must live inside `restrictions`, not next to it** (section 2).

**Verdict cache.** `profileFingerprint` (`src/verdict-cache.js:93`) builds the
key from restriction category ids and overrides, not from what each
restriction blocks. Any change to what a category blocks that keeps the same
id serves stale cached verdicts.

**Columns that may not exist yet.** `updateUser` returns `{ ok }` and logs a
failure rather than throwing. A PATCH that names a column missing from the
schema fails the **whole** write. The codebase's pattern is to skip writing a
field when its column isn't present (`planDateStamp`,
`src/profile-edit.js:64-80`). This spec follows that pattern.

**Two freshness lists.** `PROFILE_SELECT_FIELDS` (`src/database.js:82`) and
`PROFILE_FIELDS` (`worker.js:433`) both decide which profile fields are
refreshed from Supabase over the KV copy on each message. A field missing from
the worker list is read from KV and can be up to 60s stale. `rule_added_at` is
already missing from the worker list.

**Follow-up questions after a rule edit.** Six places add rules. Each one
currently decides on its own whether to send the chained diet question
(`sendChainedDietAsk`), the tradition question (`sendTraditionAsk`), or the
allergy form (`offerAllergyForm`). A removal (`applyUnflag`,
`src/pending-registry.js:318`) also offers "remove another?" afterwards
(`rule_remove_pick` or `rule_remove_more`, `:945-962`). Only one question can
wait for an answer at a time (`users.pending_action`).

**Waiting-for-an-answer state.** Allowed states are listed in `ALLOWED_NEEDS`
(`src/pending.js:47`). Any unrelated message already clears a pending
question (see the comment above `CANCEL_WORDS` in `src/pending-registry.js`),
which gives us decision 3 for free.

## Design in one paragraph

The answer is stored **per rule**, in a map keyed by rule id that records when
the user chose warn only. It works the same way as `rule_added_at`. When rules
are read, `effectiveRestrictions` turns that map into **two fields on each
allergy restriction**: which tags are its may-contain tags, and whether they
block or warn. The evaluator uses those fields to mark each warning it
produces (`warnOnly`, `guessed`). The verdict text and "Explain more" read
**only** those marks. Everything that saves or compares `restrictions` then
carries the setting automatically: the explain-more copy, the cache key,
`isRestricted`. Nobody has to remember a separate field. On the question side,
**one function** runs after any rule edit and picks the single follow-up to
send. The six entry points each call it once instead of each ordering
follow-ups themselves.

## Proposed change

### 1. Storage

```sql
-- migrations/031_rule_advisory_warn.sql
-- Staging and prod use SEPARATE Supabase projects: run this in BOTH SQL editors.
alter table users
  add column if not exists rule_advisory_warn jsonb not null default '{}'::jsonb;

-- Undo puts the answer back along with the rule.
alter table rule_undos
  add column if not exists advisory_warn jsonb not null default '{}'::jsonb;
```

- **Shape:** `{ "category:peanut": "2026-09-24T15:02:11.000Z", … }`. Keys are
  rule ids in the existing `category:<id>` form (`categoryRuleId`,
  `src/profile-edit.js:227`). Values are the time the user chose warn only.
  A key that's missing means strict.
- **Why a map, not a list of names:** it uses the same rule-id vocabulary as
  `rule_added_at`, it's cleared in the same place, and the timestamp is a
  durable record of when the user loosened the rule (see "Recorded exception"
  below). The `logProfileEdit` event is best-effort analytics and doesn't
  count as that record.
- **Reading it:** new `readAdvisoryWarn(user)` in `src/profile-edit.js`, same
  shape as `readRuleDates`. Returns `{}` for `null`, a missing field, an array,
  or anything that isn't a plain object. Entries whose key isn't
  `category:<askable id>` are ignored.
- **Skip the write when the column is missing:** new constant
  `ADVISORY_WARN_FIELD = 'rule_advisory_warn'`. Every write is skipped when
  `user[ADVISORY_WARN_FIELD] === undefined`, exactly like `planDateStamp`. An
  environment that hasn't run the migration yet never asks the question
  (section 5), never writes the field, and so never fails a PATCH over it.
  Deploy order is still recommended (migration first), but a mistake there
  can't cause harm.
- **One freshness list:** export `PROFILE_FIELDS` from `src/database.js`
  (the verdict-deciding subset of `PROFILE_SELECT_FIELDS`, now including
  `rule_advisory_warn` and `rule_added_at`) and import it in `worker.js:433`
  instead of the hand-copied list there. The two can't drift apart any more.

### 2. The setting lives on the restriction (`src/profiles.js`)

`effectiveRestrictions` gains two fields on every restriction. Consumers that
only read `violatingTags` are unaffected.

```js
// restriction, after this change
{
  category: 'peanut',
  label: 'Peanut allergy',
  violatingTags: [...],          // what makes it ❌ — unchanged meaning
  advisoryTags: ['cross_contamination:peanut', 'cross_contamination:nuts_unspecified'],
  advisoryMode: 'block' | 'warn',
}
```

In `addCategory(catId)`:

- `advisoryTags` = the `cross_contamination:*` entries of
  `allTriggersForCategory(catId)`. For tag rules (`addTag`) it's `[]`.
- `advisoryMode` = `'warn'` only when **all** of these hold. Otherwise
  `'block'`:
  1. `isAskableAllergy(catId)`: `ALLERGY_ONLY_CATEGORIES` or `dairy_free`
     (new helper in `src/profiles.js`, the one definition used everywhere in
     this spec);
  2. `readAdvisoryWarn(user)` has `category:<catId>`;
  3. `catId` was added through `confirmed_profiles`, not through a base diet
     or an overlay. Base-diet and overlay categories never get `'warn'`, even
     if a bad value names them (decision 7).
- `violatingTags` = the full trigger list when `'block'` (today's behaviour,
  byte-for-byte). When `'warn'` it's the trigger list **minus**
  `advisoryTags`.
- Nothing else changes: `profileLabel`, `profileParts` and display collapsing
  stay the same.

New `dietBlockedTags(user)` in `src/profiles.js`: the union of `violatingTags`
over restrictions whose category is **a diet**, meaning a base-diet category
(`BASE_DIET_CATEGORIES[base_diet]`), the overlay category (`OVERLAY_CATEGORY`),
or a `confirmed_profiles` entry in `DIET_IDENTITY_KEYS` or `eggless`. It's an
explicit "is this a diet?" check, not "everything minus allergies". Used only
by the question (section 5).

### 3. The evaluator marks each warning (`src/verdict-eval.js`)

In `evaluateWithProfile`:

- `blockedTags` = union of every restriction's `violatingTags` (already
  computed as `restrictedTags`, line 413).
- `warnTags` = union of `advisoryTags` over restrictions with
  `advisoryMode === 'warn'`, **minus** `blockedTags`. So if peanut is warn
  only and tree nut is strict, `cross_contamination:nuts_unspecified` stays
  blocked.
- Every `allergens` entry (the `allergenMap` built at lines 425-435) whose raw
  tag is in `warnTags` gets `warnOnly: true`.
- **Guessed may-contain lines.** An ingredient whose tag is in `warnTags` and
  where `isUncertainOnly(ing)` is true is skipped today by both
  `collectCautions` (line 171) and the `allergenMap` loop. Add it to
  `allergens` as `{ name, tag: subjectTag(ing.tag), detail: 'shared facility',
  warnOnly: true, guessed: true }`. Without this, a blurry or oddly worded
  "may contain" for a declared allergy would disappear, where a strict user
  gets ❓ today.
- Uncertain advisories whose tag is **not** in `warnTags` behave exactly as
  today. A user with no allergy still sees nothing for a guessed line.
- The verdict (`safe` / `uncertain` / `not_safe`) is decided exactly as today
  from `violatingTags`. The marks never change it.

Because "Explain more" re-runs `evaluateVerdict` with the saved
`restrictions`, it produces the same marks. **No change to the explain-more
snapshot is needed.**

### 4. Verdict cache key (`src/verdict-cache.js:93`)

Build the fingerprint from what each restriction actually does, not its name:

```js
function restrictionKey(r) {
  const v = [...(r.violatingTags || [])].sort().join('+');
  const w = r.advisoryMode === 'warn' ? [...(r.advisoryTags || [])].sort().join('+') : '';
  return `${r.category}:${v}${w ? `~warn:${w}` : ''}`;
}
// restrictions part of profileFingerprint:
(profile.restrictions || []).map(restrictionKey).sort().join(',')
```

- Bump `CACHE_SCHEMA_VERSION` from `v12` to `v13`. Every cached verdict misses
  once. That's acceptable because the app has no real users yet (MEMORY.md).
- Future changes to what a category blocks are then covered automatically.

### 5. One follow-up function (`src/pending-registry.js`)

```js
// Sends `confirmText` plus AT MOST ONE follow-up question, in one message
// where possible. Returns true once it has sent something (it always sends
// confirmText). Callers no longer send their own confirmation.
async function sendFollowUpAfterRuleEdit({
  phone, user, env, waitCtx, intent,
  confirmText,
  addedRuleIds = [],        // plan.added + plan.alreadyActive (re-add asks again)
  source,                   // 'conversational_edit' | 'category_ask' | 'diet_pick' | 'add_loop' | 'select_form' | 'advisory_pick' | 'undo'
  traditionTag = null,      // set only by the typed path that flagged onion/garlic/…
  allowDietChain = true,
  allowAllergyForm = false,
})
```

**Priority, first match wins:**

| # | Follow-up | When |
|---|---|---|
| 1 | may-contain question (`advisory_pick`) | `source !== 'undo'` and `advisoryAskCategories(user, addedRuleIds)` is non-empty |
| 2 | tradition question | `traditionTag` set and `traditionAskEligible(user)` |
| 3 | chained diet question | `allowDietChain` and `sendChainedDietAsk`'s own gates pass |
| 4 | allergy form | `allowAllergyForm` |
| — | none | `confirmText` alone |

`sendChainedDietAsk` and `sendTraditionAsk` keep their own gates. This
function only decides which one goes first.

**`advisoryAskCategories(user, ruleIds)`** (pure, `src/profile-edit.js`)
returns rule ids (`category:<id>`) in the order given, deduped, for each rule
that meets all of these:

1. After `promoteToCategoryRule`, it's a category rule and
   `isAskableAllergy(id)` is true.
2. `allTriggersForCategory(id)` has at least one `cross_contamination:*` tag.
3. At least one of those tags is **not** in `dietBlockedTags(user)`
   (decision 8).
4. `user[ADVISORY_WARN_FIELD] !== undefined` (the column exists). If it
   doesn't, the answer couldn't be saved, so we don't ask.

It returns `[]` otherwise.

**Who calls it, and with what:**

| Entry point | File:line | `source` | `allowDietChain` | `allowAllergyForm` | Other |
|---|---|---|---|---|---|
| Tapping yes on the allergy question | `pending-registry.js:1496-1545` | `category_ask` | true | false | replaces the direct `sendChainedDietAsk` call at `:1545` |
| Typed edit | `pending-registry.js:506` (`applyConversationalEdit`) | `conversational_edit` | true | false | passes `traditionTag` (replaces the direct call at `:688`) |
| Diet answer with allergies | `pending-registry.js:1201` | `diet_pick` | false (diet just set) | `diet && namedRules.length === 0` | replaces the `sendMessage(confirmMsg)` + `offerAllergyForm` pair |
| Add loop ends (Done / nothing left) | `pending-registry.js:1839`, `:1880` | `add_loop` | true | false | `addedRuleIds` = the loop's accumulated `added_allergies` |
| Select form | `select-apply.js:156` (after its reply) | `select_form` | false | false | — |
| Undo | `pending-registry.js:433` | `undo` | false | false | never asks (decision 10) |
| After the may-contain answer | resolver, section 6 | `advisory_pick` | true | false | `addedRuleIds: []`, so it continues at priority 3 |

**Removal in the same message.** `applyConversationalEdit` works out
`advisoryAskCategories(user, edit.flag)` **before** calling `applyUnflag`. If
the list is non-empty it passes `{ offerRemoveMore: false }`, and `applyUnflag`
skips its "remove another?" offer. The removal's confirmation and **Undo**
button are still sent. Undo reads its own `rule_undos` row, so it keeps
working. Log `logAsk(..., 'rule_remove_more', 'skipped_for_advisory')`.

**The add loop.** The `rule_add_pick` pending gains
`added_allergies: string[]`: rule ids, deduped, max 16. `serializePending`
must accept it. Each tap appends the picked rule's promoted id. At loop end,
that list is `addedRuleIds`. If the loop ends by timing out, nothing is asked
and everything stays strict.

**The question message** (priority 1):

- Pending: `{ need: 'advisory_pick', intent, choices: ['category:peanut', 'category:sesame'] }`.
  Add `advisory_pick` to `ALLOWED_NEEDS` (`src/pending.js:47`) and to the
  handler registry.
- Body: `confirmText`, a blank line, then the decision 12 wording with the
  allergens named from the rule labels, joined naturally ("peanuts and
  sesame", "peanuts, soy and gluten"). If the body is over 1024 characters,
  send `confirmText` on its own first.
- Buttons: `Yes, avoid these` / `Just warn me`. The ids are these same titles,
  never numbers.
- Log `logAsk(..., 'advisory_pick', 'shown')`.

### 6. The answer (`advisory_pick` resolver)

| Reply (trimmed, case-insensitive) | Result | Confirmation |
|---|---|---|
| `Yes, avoid these`, `yes`, `avoid`, `avoid these` | `planAdvisory(user, choices, 'avoid')` | "Got it — I'll treat those as a no." |
| `Just warn me`, `warn`, `warn me`, `just warn` | `planAdvisory(user, choices, 'warn')` | "Got it — I'll just warn you when a label says that. If {allergens} is in the actual ingredients, it's still a no." |
| `no`, `nope` | keep the pending, re-send the two buttons under "Just to be sure — tap one:" | — |
| cancel words (shared escape) | pending cleared, stays strict | shared `CANCELLED_TEXT`; add `advisory_pick: 'how to treat "may contain" labels'` to `CANCEL_SUBJECTS` |
| a bare digit | refused before interpretation, as for every picker (CLAUDE.md) | — |
| anything else | return `false`; normal routing handles it, the pending clears, stays strict | — |

- A bare `no` is never read as "warn". Loosening a safety rule needs a clear
  choice.
- **`planAdvisory(user, ruleIds, mode, now = new Date())`** (pure,
  `src/profile-edit.js`) returns `{ fields }`:
  - `'warn'` sets `map[id] = now.toISOString()` for each id **not already
    warn**. An existing timestamp is kept, since it records when they first
    chose it.
  - `'avoid'` deletes each id from the map.
  - It only touches `ruleIds`. It returns `{}` when nothing changes or the
    column is missing.
- Write `{ ...fields, pending_action: null }` in one `updateUser`. If `ok` is
  false, send `PROFILE_WRITE_FAILED` (same as `pending-registry.js:1220`), send
  no confirmation, and **keep** the pending so a retry can answer it.
- On success, call `sendFollowUpAfterRuleEdit({ source: 'advisory_pick',
  addedRuleIds: [], confirmText, allowDietChain: true })`.
- Log `logProfileEdit(..., 'advisory_pick', { [mode]: choices })`.

### 7. Removing, resetting, undo (`src/profile-edit.js`, `src/rule-undo.js`)

- **`planUnflag`** (`:629`): in the block that already forgets
  `rule_added_at` for rules that are gone (`goneRules`, around `:723-731`),
  also delete those ids from `rule_advisory_warn`. It's gated on the column
  being present in the same way. Return `droppedAdvisory`: the removed
  `{ id: timestamp }` entries.
- **`planResetRules`** (`:592`): set `rule_advisory_warn` to `{}` when the
  column is present.
- **Diet switch:** no change. Allergies survive a diet switch, and so do their
  answers.
- **`planAddRules` / `planConfirmCategory`** don't touch the map. A re-add
  keeps the old answer until the user answers the new question (decision 9).
- **Undo:**
  - `writeRuleUndo(env, phone, rules, advisoryWarn = {})` writes
    `rule_undos.advisory_warn`.
  - `readRuleUndo` and the typed-undo reader return
    `{ rules, advisoryWarn }` instead of the bare array. Update both callers.
  - `applyRuleUndo` (`pending-registry.js:433`) re-adds rules with
    `planAddRules` as today, then merges `advisoryWarn` back into the map with
    the **original** timestamps, in the same `updateUser` call. It calls
    `sendFollowUpAfterRuleEdit({ source: 'undo' })`, so no question is sent.
  - Undo rows written before the migration read as `{}` and restore strict,
    which is the safe direction.

### 8. What the user sees

- **Verdict** (`src/verdict.js`, advisory branch around lines 1497-1510). The
  call is unchanged: a warn-only line alone gives **"✅ Fits your rules"**.
  - `evald.allergens` entries with `warnOnly: true` are **removed** from the
    normal "Heads up:" line and don't count toward its cap of 3.
  - They render as **one ⚠️ line of their own, placed above** the normal Heads
    up line, naming every warn-only allergen with no cap:
    `⚠️ Heads up: may contain peanuts and sesame — you asked me to just warn you about these.`
  - Entries with `guessed: true` render as:
    `⚠️ Heads up: the label might say it may contain peanuts. Check it to be sure.`
  - Everything else, including every user with no allergy, renders exactly as
    today with the plain "Heads up:" line (decisions 1 and 11). ⚠️ is one of
    the emoji P1-21 allows.
- **"Explain more"** reads the same marks from its re-run (section 3). It must
  mention every `warnOnly` / `guessed` entry. It never says "fits your rules"
  or "nothing here goes against your rules" without also mentioning them.
- **Profile view** (`presentProfileView`, `src/commands.js:493`): a restriction
  with `advisoryMode === 'warn'` is listed as
  `Peanut allergy (warn only for "may contain", since 24 Sep)`, with the date
  taken from the map. Strict is the default and gets no label.
- **"Clear all allergies" confirmation** (`pending-registry.js:766`): the
  existing wording is still correct.

## Acceptance criteria

1. A user with **no** allergy scans a "may contain peanuts" label and gets
   output byte-identical to `main`.
2. A user types "I'm allergic to peanuts and sesame". The reply is **one**
   message: the flag confirmation, then the question naming "peanuts and
   sesame", with exactly two buttons.
3. They tap **Just warn me**. A "may contain peanuts" label returns
   "✅ Fits your rules" with "⚠️ Heads up: may contain peanuts — you asked me
   to just warn you about these." `users.rule_advisory_warn` has
   `category:peanut` and `category:sesame` with a timestamp.
4. The same user scans a label with **peanuts in the ingredients**, and it is
   ❌.
5. They ignore the question and send a photo instead. The photo is scanned
   normally and "may contain peanuts" stays ❌.
6. Peanut is warn only and tree nut is strict. "May contain nuts" is ❌.
   "May contain peanuts" is ✅ with the ⚠️ line.
7. A vegetarian declares an egg allergy and no question is sent. An eggetarian
   declares one and the question is sent.
8. A vegan declares a dairy allergy and the question is sent. A vegan with no
   declared dairy allergy is never asked about dairy.
9. Declaring a sulfite allergy on its own sends no question.
10. Declaring gluten-free sends the question. Warn only turns "may contain
    wheat" into the ⚠️ line. Uncertified oats (`oats_cross_contam`) stay ❌.
11. Removing the peanut allergy, then adding it again, asks the question
    again. The profile shows no "warn only" label until they choose it.
12. Peanut is warn only. Remove it, tap **Undo**, then scan "may contain
    peanuts". The result is the ⚠️ line (warn only was restored, with its
    original date), and no question was sent.
13. Replying `1` to the question changes nothing.
14. Switching from warn only back to strict (re-add, then **Yes, avoid
    these**), then scanning within 10 seconds, gives ❌. The wrangler tail
    shows `rule_advisory_warn` refreshed from Supabase.
15. The add loop: flagging peanut, then sesame, then tapping **Done** sends
    one question naming both.
16. Peanut is warn only, and a label says "produced on a line that also
    handles groundnuts" (no dictionary match). The result has the "label might
    say" ⚠️ line, never a plain ✅ with nothing.
17. Peanut is warn only, and a label has "may contain peanuts" plus soy, egg,
    dairy and wheat ingredients (no rules for those). The ⚠️ line names
    peanuts and sits above the normal Heads up line. The normal line has no ⚠️
    and doesn't mention peanuts.
18. On the result from criterion 3, **Explain more** mentions may contain
    peanuts and the warn-only choice.
19. "Remove soy and add peanuts": the reply has the removal confirmation with
    a working **Undo**, no "remove another?" offer, and the waiting question is
    `advisory_pick`.
20. On an environment **without** migration 031, declaring a peanut allergy
    works, no may-contain question is sent, and no profile write fails.
21. With the answer's `updateUser` forced to fail (mocked fetch), the reply is
    `PROFILE_WRITE_FAILED`, no "Got it" goes out, and the pending is kept.
22. A user with no diet declares a peanut allergy, taps **Yes, avoid these**,
    and the diet question comes in that same reply.
23. `npm test` passes, and `scripts/regress-verdicts.mjs` shows no verdict
    change for any existing fixture.
24. Migration 031 is applied in both Supabase projects, checked by selecting
    `rule_advisory_warn` from `users` and `advisory_warn` from `rule_undos`.

## Testing plan

| Layer | What | Count |
|---|---|---|
| Unit | `effectiveRestrictions`: `advisoryTags`/`advisoryMode` on every restriction; `'block'` is byte-identical to today; `'warn'` removes the may-contain tags; diet and overlay categories never become `'warn'`; bad map values are ignored | +6 |
| Unit | `dietBlockedTags` and `isAskableAllergy` | +3 |
| Unit | `advisoryAskCategories`: peanut, egg + vegetarian, egg + eggetarian, dairy declared, dairy via vegan only, sulfites, gluten, a mix, column missing gives `[]` | +9 |
| Unit | `evaluateVerdict`: `warnOnly` marks; `guessed` entries; `nuts_unspecified` with one nut strict stays blocked; the verdict is unchanged by the marks; no-allergy output identical | +5 |
| Unit | explain-more round trip: evaluate, then save `{ restrictions, … }` as the snapshot does, then re-evaluate; the marks match | +1 |
| Unit | verdict rendering: the ⚠️ line comes first with no cap; warn-only allergens are left out of the normal line; the guessed wording; no-allergy output byte-identical | +4 |
| Unit | `profileFingerprint`: changes when `advisoryMode` flips; stable ordering | +2 |
| Unit | `planAdvisory` (warn keeps its first timestamp, avoid deletes, column missing gives `{}`), `planUnflag` (clears and returns `droppedAdvisory`), `planResetRules` | +6 |
| Unit | `sendFollowUpAfterRuleEdit` priority, with the sends mocked: may-contain beats tradition beats diet beats form; undo never asks | +5 |
| Unit (mocked fetch) | `writeRuleUndo`/`readRuleUndo` round-trip the map; an old row restores strict; the resolver on a failed write | +3 |
| Unit | `serializePending`/`readPending` for `advisory_pick` and `rule_add_pick.added_allergies`; `PROFILE_FIELDS` includes `rule_advisory_warn` and is what `worker.js` imports | +3 |
| Regression | `scripts/regress-verdicts.mjs` over existing fixtures, plus one new warn-only fixture | 1 run |
| Live (staging) | criteria 2-22 by messaging the staging number, with `npx wrangler tail --env staging` | 21 checks |

## Rollback

- Revert the PR. The columns can stay: when nothing reads them, every allergy
  is strict again, which is the safe direction. Cached verdicts miss once more
  (`CACHE_SCHEMA_VERSION` goes back), which is harmless.
- To switch off without reverting: clear the column
  (`update users set rule_advisory_warn = '{}'::jsonb`) in each environment.
- Dropping the columns is safe **only** after the code is reverted. Because
  writes are skipped when the column is missing, even a wrong order doesn't
  fail profile writes, but the setting would be silently lost.

## Effort

| Part | Human | CC |
|---|---|---|
| Migration, `readAdvisoryWarn`, write gate, shared `PROFILE_FIELDS` | 1.5h | 15 min |
| Restriction fields, `isAskableAllergy`, `dietBlockedTags` | 2.5h | 20 min |
| Evaluator marks + guessed entries | 2h | 15 min |
| Cache key by content | 1h | 10 min |
| `sendFollowUpAfterRuleEdit` + moving 6 entry points onto it + add-loop list + `offerRemoveMore` | 7h | 60 min |
| `advisory_pick` pending + resolver + write check | 2h | 15 min |
| Unflag / reset / undo (`rule_undos`) | 2h | 15 min |
| Verdict rendering, explain more, profile view | 2.5h | 20 min |
| Unit tests + regression run | 5h | 40 min |
| Live staging checks | 3h | 3h (live, can't be sped up) |
| **Total** | **~3.5 days** | **~7h** |

## Files reference

| File | Change |
|---|---|
| `migrations/031_rule_advisory_warn.sql` | `users.rule_advisory_warn`, `rule_undos.advisory_warn` |
| `src/database.js:82` | add `rule_advisory_warn` to `PROFILE_SELECT_FIELDS`; export `PROFILE_FIELDS` |
| `worker.js:433` | import `PROFILE_FIELDS` instead of the local copy |
| `src/profiles.js` | `isAskableAllergy`, `dietBlockedTags`; `addCategory`/`addTag` set `advisoryTags`/`advisoryMode` (~`:200-233`) |
| `src/profile-edit.js` | `ADVISORY_WARN_FIELD`, `readAdvisoryWarn`, `advisoryAskCategories`, `planAdvisory`; `planUnflag` (`:629`, dates block ~`:723`) and `planResetRules` (`:592`) |
| `src/verdict-eval.js` | `warnTags`; `warnOnly`/`guessed` marks on `allergens` (~`:413-435`) |
| `src/verdict-cache.js` | `restrictionKey`, content-based `profileFingerprint` (`:93`); `CACHE_SCHEMA_VERSION` to `v13` (`:177`) |
| `src/pending.js:47` | `advisory_pick` in `ALLOWED_NEEDS`; accept `added_allergies` on `rule_add_pick` |
| `src/pending-registry.js` | `sendFollowUpAfterRuleEdit`; `advisory_pick` resolver; `CANCEL_SUBJECTS`; `applyUnflag` (`:318`) `offerRemoveMore`; move call sites `:506`/`:688`, `:1201-1270`, `:1496-1545`, `:1839`, `:1848`, `:1880` onto it; `applyRuleUndo` (`:433`) |
| `src/rule-undo.js:41` | `writeRuleUndo`/`readRuleUndo`/typed-undo reader carry `advisoryWarn` |
| `src/select-apply.js:156` | call `sendFollowUpAfterRuleEdit` after the form's reply |
| `src/verdict.js` (~`:1497-1510`) | the ⚠️ line from `warnOnly`/`guessed` marks, kept out of the normal line and its cap |
| `src/commands.js` (`:493`, explain more ~`:1224`) | profile view label; explain more mentions the marked entries |
| `tests/…` | tests from the table above |
| `scripts/regress-verdicts.mjs` fixtures | one warn-only fixture |
| `docs/PRD.md` | P1-82 exception (below), cross-referenced from P1-13 |
| `docs/BUSINESS_PLAN.md` (allergy section), `docs/INGREDIENT_ENGINE_SPEC.md:96`, `MEMORY.md`, `CLAUDE.md` (pending shapes; the follow-up function as the one place for post-edit questions) | record the change |

## Recorded exception to the zero-false-negative rule

This is the first feature that deliberately loosens a declared allergy. Add
this to `docs/PRD.md` under P1-82, and cross-reference it from P1-13:

> **Exception (2026-09-24):** a user may choose, per allergy, to have
> "may contain" / shared-facility lines shown as a ⚠️ warning instead of a ❌.
> Only by an explicit tap or a clear typed choice; the default is ❌. Ingredients
> actually in the recipe are always ❌. The choice and when it was made are
> stored per rule in `users.rule_advisory_warn`.

The per-rule timestamp is the durable record. The `logProfileEdit` event is
analytics only.

## Known limits (stated, not fixed)

- **Diet changes can uncover an unasked allergy.** A vegetarian with an egg
  allergy is never asked (decision 8). If they later switch to eggetarian,
  "may contain egg" stays ❌ and they aren't asked. That's the safe direction;
  adding the egg allergy again asks the question.
- **Two quick writes can overwrite each other.** `planAdvisory` reads the
  map, changes it and writes it back, like every other profile field
  (`confirmed_profiles` has the same issue). Two very close writes could lose
  one change. That problem already exists and isn't fixed here.

## Out of scope

- Users with no allergy (decision 1).
- Asking existing users retroactively. The app has no real users yet
  (MEMORY.md), so there is nothing to backfill.
- A typed command to change the answer (decision 9 covers changing it).
- Different answers per allergy inside one question (decision 2).
- Uncertified oats for gluten (`oats_cross_contam`). The ingredient itself is
  the contamination risk, not a may-contain line, so it stays ❌.
- The known limit that a combined "may contain milk, soy and tree nuts" clause
  tags only part of the list (`docs/INGREDIENT_ENGINE_SPEC.md:98`).
- The restaurant journey's allergy wording.
- **Claude-written replies.** Typed food questions and the restaurant journey
  hand Claude the profile label ("Peanut allergy") without the warn-only
  choice, so Claude may still say to avoid a may-contain product. That errs on
  the safe side. Passing the choice into `buildSystemPrompt` touches the cached
  prompt block, so it gets its own spec.
- Moving the tradition ask's scan-time path or `next-ask.js` onto
  `sendFollowUpAfterRuleEdit`. That function covers follow-ups **after a rule
  edit** only.
