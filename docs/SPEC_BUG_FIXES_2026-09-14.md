# SPEC — bug fixes from the 2026-09-14 test run

**Where these came from.** One day of live testing against staging, ~250 test
conversations, driven through synthetic webhooks with reply logging switched on
(`LOG_REPLIES`, branch `feature/staging-reply-log`). Every bug below was seen
on the running app, not inferred from reading code. Repro counts are real. The
full transcripts are in `docs/TEST_PLAN_SCAN.md`.

**What is NOT in here.** Anything needing a photo. The barcode groups, partial
panels and the two-photo combine are untested — see §12.

---

## Status — updated 2026-09-14, branch `feature/bug-fixes-2026-09-14`

Staging `50f35f9f`. Every fix verified LIVE on staging, not only unit-tested.
Full suite green throughout (2717 tests).

| # | State | Verified |
|---|---|---|
| B9 | **Fixed** | "May contain peanuts" + peanut allergy → ❌ *"Why: May contain peanuts."* Unspecified "may contain nuts" → ❌. No advisory → ✅. Unrelated allergy → ✅. 5 new tests, **checked to fail when the bug is reintroduced**. |
| B10 | **Fixed** | POST of a pre-deletion token → `400`/`410`, never a write. |
| B8 | **Fixed** | All four leaks: "why" → *"Nothing recent to explain"*; old Undo → *"Nothing recent to undo"*; old link → expired page, no profile data. |
| B1 | **Partly fixed** | Four announcing paths now check the write first (delete, unflag, flag, diet-set) and send `PROFILE_WRITE_FAILED` instead of a false confirmation. Happy paths regression-tested. **The failure path itself is unproven — it needs fault injection.** |
| B4 | **Fixed** | "add sesame and remove peanut" → the removal happens AND *"I haven't done the one to add. Send it on its own…"*. Plain adds and plain removals do not pick up the line. |
| B5 | **Fixed** | "alergic to peanut" and "I have a peanut alergy" both add Peanut allergy. Tests cover the misspellings and the ordinary messages that must NOT start matching. |
| B2 | **Fixed** | Vegetarian + "stop flagging sesame" → *"sesame isn't on your list — nothing is flagging that right now."* Vegetarian + shellfish keeps the "core rule" wording and still returns ❌. |
| B3 | **Fixed** | Typed "undo" → *"Put back — I'll keep flagging peanut for you."* With nothing pending → *"Nothing recent to undo"*. |
| B6 | **Fixed** | Explain more on a ❌ now reads *"A clean snack, 0 of the 5 ingredients are factory-made."* — the fact stays, "A good everyday pick." is gone. |
| B7 | **Fixed** | "I'm not vegan anymore" now opens *"I haven't changed anything yet — …"* instead of "Got it — not vegan". |
| B11 | **Fixed** | A payload with none of the keys the form sends → `400 bad_payload`, session NOT consumed; a correct submission on the same token still works. |
| B12 | **Reverted deliberately** | See below. |

### B12 was not a bug — I was wrong

The refusal *"I'm built for Vegetarian, Eggetarian, and Vegan eating"* omits Jain
and Swaminarayan **on purpose** (copy decision 2026-08-19, pinned by
`tests/diet-miss-visibility.test.js`, which asserts the sentence does NOT
mention Jain). The picker sent immediately after offers all of them, so listing
them twice would lengthen the refusal without adding anything. My change broke
that test; I reverted it and left a comment pointing at the decision.

**The real question underneath it is still open, and it is a product call, not a
fix:** the sibling branch DOES offer *"I'm non veg"* → Non-vegetarian. So
"I'm not vegan anymore" is offered a meat diet while "im a meat eater" is told
the app doesn't do meat diets. Someone should decide which is right.

### What B1 still needs

`updateUser` has 109 call sites; the great majority write history, pending state
and analytics, which are deliberately best-effort — making those abort a turn
would be a worse bug than the one being fixed. So the fix went where a user is
TOLD something happened. Those four were found by pattern-matching, not an
exhaustive audit, so one or two may remain.

### Side-findings while fixing

- **`toTaggableEntries` was extracted** to `ingredient-split.js` so the B9 test
  drives the real assembly instead of a copy. The first version of that test
  mirrored the code and would have passed straight through the live bug — the
  trap MEMORY.md §7i describes. Proven by reintroducing the bug and watching
  two tests fail.
- **B4 was deeper than this spec assumed.** §4 guessed a prompt example would
  fix it. It would not: the parser is single-action by construction — 
  `VALID_ACTIONS` is `{flag, unflag, unclear}` and the model returns ONE `tag`.
  A mixed add+remove cannot be represented by ANY path. The fix therefore makes
  the loss visible rather than pretending to handle it; carrying both halves is
  a schema change, still unbuilt.
- **MEMORY.md's CRLF list is one file stale.** `src/rebuild-food.js` is LF in
  HEAD now. The other four (CLAUDE.md, the PERF doc, `off-lookup.js`,
  `off-lookup.test.js`) are still CRLF and were left untouched.

---

## 0. The list

| # | What a user sees | How bad | Fix size |
|---|---|---|---|
| B9 | A label saying "may contain peanuts" gets a green tick, for someone with a peanut allergy | Worst | 1 line |
| B10 | An old settings link still works after you delete your account — and can change the new one | Worst | ~10 lines |
| B8 | Deleting your account leaves your scan, your settings link and your undo behind | Worst | same fix as B10 |
| B1 | "You're set as Vegan" when the save failed | Worst | ~20 lines, several callers |
| B4 | "add sesame and remove peanut" removes peanut, never adds sesame, never says so | Worst | needs a look at the parser |
| B5 | "alergic to peanut" (one typo) is ignored completely | Worst | 1 line |
| B2 | "I'll keep flagging sesame" when nothing is flagging sesame | Bad | ~5 lines |
| B7 | "Got it — not vegan" while leaving you vegan | Bad | small, part of B1 |
| B3 | Typing "undo" dead-ends; only the button works | Annoying | ~5 lines |
| B6 | "A good everyday pick" printed above "Why this is ❌" | Cosmetic | ~3 lines |
| B11 | "✅ Saved." for a form submission that saved nothing | Annoying | part of B1 |
| B12 | One message offers a Non-vegetarian diet, another says it isn't supported | Cosmetic | copy edit |

**Five of these are one habit, not five bugs.** B1, B4, B7, B11 and the delete
confirmation all do the same thing: *tell the user it worked without checking
that it did.* §1 handles them together.

---

## 1. The "says done when it isn't" family — B1, B7, B11

### What a user sees

Say "I am vegan". The app says **"Got it — you're set as Vegan."** The database
write times out. Ask "my profile" and it says **"You haven't set a diet yet."**

Nothing tells the user. Every check after that is done against a profile they
believe they have.

### Why

`updateUser` (`src/database.js`) already returns `{ ok, row }` — `ok` is false
when the Supabase PATCH failed. **Every caller ignores it.** The function logs
`updateUser_error` and returns; the caller sends its confirmation regardless.

The signal exists. Nobody reads it.

### Fix

1. Find every caller of `updateUser` that sends a confirmation message. Make
   each one `await` the result and branch on `ok`.
2. On `ok === false`, send a failure line instead of the confirmation:
   > Something went wrong saving that — your settings are unchanged. Please try again.
3. Do NOT write history, pending state or an event on a failed write. A half-
   applied turn is worse than a clean failure.
4. Same treatment for the delete path: `deleteUser` returns early when the
   Supabase DELETE fails, and `resolveDeleteConfirm` sends *"You've been removed
   from the family"* unconditionally. Make `deleteUser` return a boolean and
   only send the goodbye on true.
5. B11 is the same rule on the web form: `handleSelectApi` returns
   `{"ok":true,"headline":"✅ Saved."}` even when the computed plan applied
   nothing. Return "nothing changed" when the plan is empty, and do **not**
   consume the one-shot session in that case.

### Why this shape and not a retry

A retry hides the problem and doubles the write. The user is standing there in
WhatsApp; telling them plainly and letting them resend is honest and costs one
message.

### Test

- Force a Supabase failure (bad key, or a 500 fault injection) and confirm no
  success line is sent on any of: diet set, allergy add, rule remove, delete.
- Add a unit test that fails if a caller sends a confirmation without reading
  `ok` — or at minimum a test per caller.

### B7 specifically

"I'm not vegan anymore" answers *"Got it — not vegan"* and leaves the profile
as Vegan. Here nothing was even attempted, so the fix is the wording, not the
write: lead with the question, not with a confirmation.

> You're set as Vegan at the moment. What should I change it to? Reply "I'm non
> veg" for Non-vegetarian, or name any other diet.

---

## 2. B9 — "may contain peanuts" gets a green tick

### What a user sees

> **me:** I'm allergic to peanuts
> **bot:** Done — I'll flag Peanut allergy for you now.
> **me:** Ingredients: rolled oats, sugar, salt. **May contain peanuts.**
> **bot:** ✅ **Fits your rules**

3 out of 3, with the allergy confirmed on screen first.

### Why

Not the engine. Checked directly:

```
retagAgainstWatchlist([..., {name:'May contain peanuts.'}]) → tag: 'peanut'
evaluateVerdict(tagged, peanut-allergy profile)             → not_safe
tests/cross-contamination-nuts.test.js                      → 10/10 pass
splitIngredientText('… salt. May contain peanuts.')
   → { ingredients: [3], advisory: ['May contain peanuts'] }
```

Everything works. One line throws the advisory away —
`src/rebuild-food.js:1469`, the pasted-label branch:

```js
preExtractedIngredients = split.ingredients.map((i) => ({ ... }));
```

`split.advisory` is never read, so the warning never reaches the tagger.

The lookup and Brave branches do NOT have this bug: they go through
`buildExtractionInput`, which appends the advisory ("Allergen advisory from the
same label:").

### Fix

Append the advisory lines as ingredient entries before tagging:

```js
preExtractedIngredients = [
  ...split.ingredients.map((i) => ({ name: i.name, tag: null, confidence: null, position: i.position, bucket: i.bucket })),
  ...(split.advisory || []).map((name) => ({ name, tag: null, confidence: null, position: null, bucket: null })),
];
```

This matches how the PHOTO path already carries advisories — `identify.js`'s
SCAN_TOOL asks the model to report them *inside* the ingredients array, for
exactly this reason. One path should not be quieter than the other.

### Test

- Live: the three transcripts in the test plan's fourth-pass findings.
- Unit: extend `tests/cross-contamination-nuts.test.js` with a full-string case
  that goes through `splitIngredientText` → tagging → `evaluateVerdict`, so the
  path is covered end to end and not just the tagger.

### Open question — do this first

**The photo path is untested.** The schema suggests it is fine, but that is an
inference. Test it with a real photo of a label carrying "may contain" before
assuming only the paste path is affected.

---

## 3. B10 + B8 — deleting your account doesn't delete your data

### What a user sees

After *"You've been removed from the family. Take care."*:

| Do this | Window | What happens |
|---|---|---|
| Type "why" | 24h | The whole explanation of the deleted scan comes back, ending "Checked as: Vegan" |
| Open the old settings link | 7 days | Loads fine, with the deleted diet already ticked |
| Tap the old Undo button | 15 min | **The old rule is written onto the new account** |
| POST the old settings link | 7 days | **Sets diet and tradition on the new account**, and messages the user "All set. You're Jain now…" |

The confirmation promises "all saved data". For up to a week that isn't true.

B10 (the settings link) is the serious one: the token in that URL is a key to
whoever owns that phone number. It lives in chat history, browser history and
screenshots, and it survives the account it was made for.

### Why

`deleteUser` deletes the users row and the KV entry. `scan_history` goes with
it because migration 006 is the only one with `ON DELETE CASCADE`. These four
are keyed by phone and nothing removes them:

| Table | Migration | Life |
|---|---|---|
| `why_snapshots` | 025 | 24h |
| `select_sessions` | 024 | 7d |
| `rule_undos` | 026 | 15min |
| `pending_photos` | 027 | 10min |

`handleSelectApi` does guard on the user being missing (`submit_no_user` → 500),
but the guard never fires: any message after deletion recreates the user, and
the stale token then resolves against the new row.

### Fix

Inside `deleteUser`, after the users row is confirmed deleted, delete all four
by phone. Each already has a purge helper to copy the shape from
(`purgeExpiredWhySnapshots`, `purgeExpiredSessions`, `purgeExpiredRuleUndos`,
`purgeExpiredPendingPhotos`).

```js
// Deletion has to mean deletion. Only scan_history cascades (migration 006);
// these four are keyed by phone and would otherwise outlive the account —
// verified live 2026-09-14, including a pre-deletion /select token that still
// wrote a diet to the recreated account.
await Promise.allSettled([
  deleteWhySnapshotsForPhone(env, phone),
  deleteSelectSessionsForPhone(env, phone),
  deleteRuleUndosForPhone(env, phone),
  deletePendingPhotosForPhone(env, phone),
]);
```

`allSettled`, not `all`: one failing cleanup must not abort the others or the
deletion itself. Log each failure — a leftover row is a privacy issue and
should be visible, not silent.

### Also worth doing

Reset clears the profile but keeps the account. It should drop `why_snapshots`
too, or "why" still answers from a pre-reset scan. (§12.5.4, untested.)

### Test

- Each row of the table above, re-run after the fix.
- `pending_photos` needs a photo — do it with the corpus.
- Whether a stale token can write after a *reset* (not just a delete).

---

## 4. B4 — half an edit is dropped, and it's the protective half

### What a user sees

> **me:** add sesame and remove peanut
> **bot:** Done — peanut unflagged.

Sesame is never added and never mentioned. Afterwards neither rule is set.
3 out of 3.

The half that survives is the one that *removes* protection.

### Why

Not yet pinned down — it is one of:
1. `parseProfileEdit` returns an empty `flag` bucket for a mixed add+remove
   message, or
2. it returns both and the caller only acts on `unflag`.

CLAUDE.md is explicit that every non-empty bucket must be reported, so
whichever it is, it is a departure from the contract.

### Fix

1. Log the parsed object for a mixed message to find out which of the two it is
   (one live run with the raw bucket logged).
2. If the parser is dropping it: the prompt needs an explicit mixed-intent
   example.
3. If the caller is dropping it: apply both buckets and report both.
4. Either way, add the guard that would have caught this: if the message
   produced any actionable edit, the reply must mention every bucket that came
   back non-empty. A reply that names fewer rules than were parsed is a bug.

### Test

Live: "add sesame and remove peanut" from a user with a peanut allergy. Both
must be reported, and `my profile` must show sesame and not peanut.

---

## 5. B5 — a misspelled allergy is ignored

### What a user sees

> **me:** alergic to peanut
> **bot:** I can only check ingredients from a real label. Send a photo of the ingredients list…

No rule, no sign it was read as an allergy. 2 out of 2.

### Why

`shouldTryProfileEdit` (`src/edit-parser.js:362`) is the cheap pre-filter.
`RE_EDIT_SIGNAL` matches `\ballergic\b` and `\ballerg(?:y|ies|ens?)\b`. One
missing "L" and neither matches, so the parser is never called.

CLAUDE.md already says this filter should *"bias toward firing, since a miss is
a silent no-op on a safety-critical message."* It just doesn't cover the
obvious misspelling.

### Fix

Widen the allergy alternative to tolerate the common slips:

```js
// Was \ballergic\b|\ballerg(?:y|ies|ens?)\b — "alergic" (one L) missed
// entirely and the parser was never called (live, 2026-09-14). This
// deliberately over-fires: the cost of a false positive is one cheap parser
// call that returns nothing; the cost of a miss is a declared allergy
// silently discarded.
\b[ae]l+erg\w*\b
```

That covers allergic, alergic, allergy, alergy, allergies, allergen.

### Test

- Unit: `shouldTryProfileEdit` returns true for alergic / allergic / alergy /
  allergies / allergen / "im alergic to peanut".
- Unit: still false for a bare question ("can I eat gelatin?").
- Live: "alergic to peanut" adds Peanut allergy.

### Worth considering separately

Run the pre-filter over a list of real misspellings of "allergy". This fix
covers the letter-doubling family; it will not catch "alergy" spelled very
differently. A cheap fallback for any message that *mentions* a known
ingredient and fails to parse might be a better long-term answer.

---

## 6. B2 — claiming to flag something that isn't flagged

### What a user sees

A plain vegetarian who never mentioned sesame:

> **me:** stop flagging sesame
> **bot:** I'll keep flagging sesame — that's a core rule for your profile, not something I can turn off by chat

Sesame is not one of vegetarian's 21 triggers. Nothing is flagging it. Someone
with a sesame allergy could read this as "covered". 2 out of 2.

### Why

`src/pending-registry.js:504` renders `parseProfileEdit`'s `refused` bucket —
the *model's* judgement — as a statement of fact, without checking whether the
rule is actually in force.

### Fix

Before rendering that line, check reality with the code that owns the question:

```js
const reallyRestricted = edit.refused.filter((r) => isRestricted(user, parseRuleId(r).id));
const notEvenSet      = edit.refused.filter((r) => !isRestricted(user, parseRuleId(r).id));
```

- `reallyRestricted` → keep the current "core rule" wording.
- `notEvenSet` → *"sesame isn't on your list — nothing is flagging it. Say
  'flag sesame' if you'd like me to."*

The same check belongs on the `planUnflag` refusal path
(`pending-registry.js:338`), which already carries `heldBy` and is therefore
already honest — worth confirming rather than changing.

### Test

- Vegetarian + "stop flagging sesame" → "isn't on your list".
- Vegetarian + "stop flagging shellfish" → unchanged "core rule" wording (this
  one is genuinely held by the diet; verified working today).

---

## 7. B3 — typed "undo" dead-ends

### What a user sees

Remove a rule and you get an **Undo** button. Tapping works. Typing "undo"
gets *"I can only check ingredients from a real label"*, and the rule stays
removed — right after the user switched off a safety rule by accident.

### Why

The button id is `rule_undo:<uuid>`, which nobody can type. This is the one
place CLAUDE.md's rule — *a tap and a typed name resolve through one path* —
does not hold, because the id is not a name.

### Fix

Accept a bare typed "undo" (and "undo that", "put it back") by looking up the
most recent live `rule_undos` row for that phone. The row already exists and is
already phone-scoped, and `readRuleUndo` already takes a phone. Resolve to the
newest unexpired row.

When there is no live row, the existing message is already right:
*"Nothing recent to undo — say 'my profile' to see your rules"* (verified).

### Test

- Remove a rule, type "undo" → rule restored.
- Type "undo" with nothing pending → "Nothing recent to undo".
- 16 minutes later → "Nothing recent to undo" (verified today for the button).

---

## 8. B6 — "A good everyday pick" on a product the user must skip

### What a user sees

Explain more, on a ❌:

> What is it: A clean snack, 0 of the 5 ingredients are factory-made. **A good everyday pick.**
> Why this is ❌: has gelatin — made from animal bones and skin. Also milk solids and peanut butter.

### Why

`src/verdict.js:1596` — `GREEN: 'A good everyday pick.'` It describes the
PROCESSING tier only. It is not changing the verdict (CLAUDE.md's separation
holds), but it reads as a verdict.

### Fix

Suppress the editorial half of the green processing line whenever the safety
verdict is `not_safe` or `uncertain`. Keep the fact, drop the recommendation:

> What is it: A clean snack, 0 of the 5 ingredients are factory-made.

The fact is still true and still useful. "A good everyday pick" is advice, and
advice contradicting the verdict directly above it is the problem.

### Also

The short verdict names gelatin and milk solids and hides the user's own
allergen behind "and more". Consider ordering the named violations so a
declared-allergy hit is always named first — it is the one the user most needs
to see, and the most likely to be truncated.

---

## 9. B12 — two messages disagree about meat diets

"I'm not vegan anymore" → *"reply 'I'm non veg' and I'll set your profile to
Non-vegetarian."*
"I eat chicken" → *"That diet isn't one I support right now — I'm built for
Vegetarian, Eggetarian, and Vegan eating."*

One offers Non-vegetarian; the other says it doesn't exist. The same reply's
own picker also lists Jain and Swaminarayan, which that sentence omits.

**Fix:** pick one truth and use it in both places. If Non-vegetarian is
settable (it is — `DIET_IDENTITY_KEYS` includes `non_vegetarian`), the second
message is simply wrong and should offer it the same way the first does.

---

## 10. Stale comments to correct while you are in here

Both say onion/garlic are non-negotiable for Jain. Commit `78a4a3b`
(2026-08-13) deliberately reversed that. The live behaviour is correct; the
comments are not, and they cost a verification round during this run and nearly
produced a false bug report.

1. `src/watchlist.js` — the comment above the `baps` entry.
2. `src/profiles.js` — the comment inside `effectiveRestrictions`.

(MEMORY.md is clean on this; checked.)

---

## 11. Order of work

1. **B9** — one line, engine already correct underneath, and the failing case
   is a peanut warning shown a green tick. **But test the photo path first.**
2. **B10 + B8** — one function, four deletes. A live key that outlives account
   deletion is the kind of thing you want fixed before anyone asks about it.
3. **B5** — one regex. A silently discarded allergy.
4. **B1 family** — the biggest job, and the one that stops five symptoms.
5. **B4**, then **B2**, **B3**.
6. **B6**, **B12**, §10 comments — whenever.

---

## 12. What is still untested

Everything needing a photo, which is most of `docs/TEST_PLAN_SCAN.md` §§1-8:
barcode decoding, front vs back, partial panels, vision consistency, the
two-photo combine, weak-source verdicts, and the `pending_photos` leak in §3
above.

**The open question that matters most: does the photo path also drop "may
contain"?** If it does, B9 is far more serious than this spec says.

One known limit, not a bug: a Hindi ingredient list pasted as text is refused
("I can only check ingredients from a real label"). `splitIngredientText` bails
on non-Latin script by design. Refusing beats guessing, but it is a real gap on
the paste path for Indian users, and the photo path may already handle it.

---

## 13. Pattern sweep — what else had the same shape

Each bug was turned into a question and asked of the whole codebase. Three more
were found, all verified live before filing, plus one that was checked and
cleared.

### S1 — "Find a swap" would recommend a product carrying a "may contain" warning (S1, dormant)

`isSafeCandidate` (`src/swap-discovery.js`) did
`retagAgainstWatchlist(split.ingredients)` — the same one-line loss as B9. Its
own comment promises *"never recommend a product we would refuse"*, and that
promise did not hold for the user it matters most to: a peanut-allergic user
could have been offered a swap whose label reads "May contain peanuts".

**Worse than B9 in kind** — B9 fails to warn about a product the user chose;
this actively suggests one.

**Never reached a user:** `SWAP_ENABLED` is `"false"` in both environments
(CLAUDE.md), so the whole feature is parked. It was a landmine for whenever
that flag is flipped, not a live bug. **Fixed** (`toTaggableEntries`).

### S2 — a form link from before a RESET could rewrite the profile afterwards (S1, live) — FIXED

Reset cleared `scan_history`, `why_snapshots` and `rule_undos`, but not
`select_sessions` or `pending_photos`. Verified live:

> reset → YES → *"Done — your profile and scan history are back to a clean slate."*
> *[POST the pre-reset link]* → *"✅ Saved."*
> the bot then messages: *"All set. You're Jain now, so I'll skip onion, garlic, potato…"*
> "my profile" → **Diet: Vegetarian, Tradition: Jain**

The user cleared their profile and a stale link put a different one back,
announced as though they had done it themselves. Exactly B10's shape — reset
was simply missing two of the four tables `deleteUser` now clears.
**Fixed**; the same POST now returns `410 expired`.

### S3 — typing the button's own label dead-ended (S3, live) — FIXED

The why button is titled **"Explain more"**. The typed keywords accepted were
`why` and `details` — not `explain more`. A user who read the button and typed
it got *"I can only check ingredients from a real label"* (verified live). Same
shape as the typed-"undo" dead-end in B3. **Fixed**; `explain more` and
`explain` now resolve.

### Checked and cleared

- **Fire-and-forget writes.** All 12 `waitUntil(updateUser(...))` sites write
  history, `flag_hits`, `allergy_hint_shown_at` or `last_message_at`. None
  announces its own write, so none is a B1. Correct as they are.
- **`applySubmit` already does B1 properly** (`src/select-apply.js`): it leases
  the session, checks `result.ok`, VERIFIES the written row, releases the
  session on failure and commits only on success. It is the model the WhatsApp
  paths should be measured against.
- **`planUnflag`'s own `refused`** carries `heldBy` — computed, not guessed —
  so the B2 fix was not needed there.
- **The photo path does not have B9.** Branch A sets
  `preExtractedIngredients = scan.ingredients`, and SCAN_TOOL explicitly asks
  the model to report advisory sentences inside that array, with
  `contains_statement_text` merged separately. Structurally sound.

### One robustness gap worth knowing (not a bug)

After this fix the PASTE path carries advisories **deterministically** — the
splitter finds them and the code appends them. The PHOTO and LOOKUP paths
carry them only if the MODEL repeats them: the photo path relies on SCAN_TOOL's
instruction, and the lookup path on `buildExtractionInput` appending them to
the prompt.

So the weakest input is now the strongest-guaranteed, and the two richest ones
depend on model compliance. A deterministic backstop — re-scan the raw label
text for advisory phrasings after extraction and append anything the model
left out — would make all three equal. **This is what §3 of the test plan
should measure once the photo corpus exists**, and it is the open question
from §12.
