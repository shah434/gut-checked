# PRD — Hosted multi-select form

Status: proposed
Date: 2026-08-12
Owner: Parth
Implements: `MEMORY.md` §7c ("Still open") and roadmap item 0b
Supersedes: `flows/customize.json` + `src/flow-customize.js` (built, wired, never switched on)

---

## 1. Summary

A user with several things to flag currently needs several round-trips. WhatsApp
caps a list at 10 rows and every picker applies **one rule per tap**, so the app
asks the same question five times to learn five facts.

Replace that, whenever a scan turns up **two or more** flaggable things, with
**one link, up to three screens, one submit**: allergies, then diet, then — only
if they pick Jain or Swaminarayan — that tradition's variance points. Then a
WhatsApp confirmation.

**There is no WhatsApp Flow in this design, anywhere.** The link opens a plain
HTML page this worker serves itself. Flows need Meta business verification the
business does not have, which is the entire reason this document exists; every
screen below is our own HTML, and the half-built Flow assets get deleted (§11).

Two ways in — after a scan, and "edit my profile" (§3.5). Same page, same code.

Every screen is conditional. A user is only shown a screen that has a live
question for them (§4.0, §5.0, §6.0) — a form with a dead screen in it is
paperwork, and this audience is on WhatsApp precisely to avoid that.

Two things matter more than the page design:

- **The checkbox state IS the profile** (§7). Checking adds, unchecking removes.
  A checkbox that only ever adds is lying, and people notice.
- **Only the user's own rules arrive checked** (§4.3). Allergens found in the scan
  are highlighted, not pre-checked — they earn attention, not consent. Checking a
  box is the one act that creates a permanent safety rule, and nothing but a
  deliberate tap may do it.

This adds an HTTP surface to a worker that has had exactly one (the webhook)
since it was written. That is the main risk, and §9 is about containing it.

---

## 2. Problem

**The 10-row cap truncates silently, and the overflow is unreachable.** The add
picker shows 9 rules plus a Done row (`rule-add.js:230`); the removal picker gets
8–10 depending on its Clear-all and Done rows (`profile-view.js:280`). Both print
an honest "(Showing 9 of 11.)" — but there is nothing to tap, and a hidden tag
cannot be resolved by typing its name either, because `choices` was truncated
alongside the rows. The rest simply waits for the next scan.

**One tap, one rule — and this is the real cost, not the truncation.**
`resolveRuleAddPick` applies exactly one pick, then re-sends the picker with the
remainder (`pending-registry.js:1405`). Five rules is five messages, five
notifications, five chances to drop out. It is already bad at **two**, which is
why the form takes over at two rather than at the 10-row boundary (§10).

**The engine was never the constraint.** `planAddRules` and `planUnflag` both take
lists and return structured reports (`profile-edit.js:447`, `:552`), and
`planVariance` is explicitly shaped for "the FULL picture, not a delta, because a
checkbox submission is one" (`MEMORY.md:338-348`). The batch path has been sitting
there unused. This is a transport problem wearing a profile-logic costume.

**Flows would have solved it and are unavailable.** Meta requires business
verification the business does not have. Recorded 2026-07-28: external form, not
a Flow (`MEMORY.md:519-525`).

---

## 3. The journey

```
WhatsApp                          Web page                      WhatsApp
────────                          ────────                      ────────
scan turns up 2+ things
to decide on

  ✅ Fits your rules

  Heads up: has gluten,
  milk and soy. Want me to
  flag these from now on?

  [ Open my settings ]  ──────▶   Screen 1 — Allergies
                                  (skipped if the scan had none)
                                  ☐ Soy allergy   ·just scanned·  ◄ tinted
                                  ☐ Sesame allergy ·just scanned· ◄ tinted
                                  ☑ Peanut allergy
                                  …
                                       [ Next → ]

                                  Screen 2 — Diet
                                  (skipped if diet set & no
                                   tradition question open)
                                  ◉ Vegetarian
                                  ○ Jain    ○ Swaminarayan
                                       [ Next → ]   ◄ label flips
                                                      on a tradition pick

                                  Screen 3 — Tradition detail
                                  (ONLY after Jain / Swaminarayan)
                                  ☑ potato   ☑ honey
                                  ☑ other root veg …
                                       [ Save ]

                                  ✅ Saved.
                                  Head back to WhatsApp.  ──────▶  All set 🙏🏾

                                       (we send this, not     From now on I'll
                                        the user — §7.8)      watch for sesame
                                                              and gluten.

                                                              You're Jain now,
                                                              so I'll skip potato
                                                              and honey too.

                                                              [ Edit again ]
```

Plain HTML on our own page at every step — **no WhatsApp Flow, no Meta asset**.

The page is a **temporary extension of the conversation**, never a destination.
It has no navigation, no account, no second visit — the token is single-use.
Every screen is skippable; the shortest real path is a single screen.

---

## 3.5 Two ways in: after a scan, and "edit my profile"

The same page, the same code, two moods. This is not a second feature — it is the
same editor reached from a different place.

| | **After a scan** | **Profile edit** |
|---|---|---|
| Opened by | tapping the link on a verdict | asking for their profile in WhatsApp |
| Screen 1 | only if the scan found allergens | **always** |
| Screen 2 | only if a diet or tradition question is open | **always** |
| Screen 3 | only if they pick Jain/Swaminarayan | if they pick **or already hold** one |
| Highlights | `·just scanned·` rows, sorted to top | **none** — there is no scan |
| Rows on screen 1 | the eight, plus what the scan found, plus what they hold | the eight, plus everything they hold (§4.1) |
| Ticks | their rules, plus nothing else | their rules, exactly as they are |
| Back-off | on the shared ask counter (§10.0) | **never gated** — they asked |
| Subhead | mentions the scan | drops that line |

Profile edit is the mode that finally fixes rule **removal**. Today the removal
picker shows 8–10 rows out of however many the user has and says "remove a few
and I'll show the rest" (`profile-view.js:280`). Here they see every rule at
once, tick and untick freely, and it saves in one go.

"Every rule" is meant literally, and it is why screen 1 is driven by
`removableRules(user)` rather than a fixed list of eight (§4.1). The form replaces
the removal picker, so anything the picker could turn off the form must be able to
turn off — otherwise this ships as a **regression** for every user who ever tapped
a row in the add loop.

This is the "eventually a real profile editor" half of roadmap item 0b
(`MEMORY.md:1243`), and it arrives in the same build as the first half.

The only rule that changes between the two modes is what starts ticked on
screen 3 (§6.2) — a fresh tradition pick starts strict, an existing one shows
what they actually have.

**Scan context never leaks into profile-edit mode.** No highlights, no badges, no
"just scanned" wording, even if the person scanned something a minute earlier.
The mode is decided when the link is made and stored with it; the page cannot
pick up a scan it was not opened from. A highlight that refers to a product the
user is no longer holding is worse than no highlight at all.

---

## 4. Screen 1 — Allergies

### 4.0 When it appears

**Always shown in profile-edit mode** (§3.5) — that is what they came for.

After a scan, shown when the scan turned up **anything allergy-tier to offer**.

**Skipped entirely** when the scan's flaggable set is purely tradition
ingredients — onion, garlic, potato and the rest — with no allergen among them.
That scan has nothing to ask on this screen, and opening on an all-unchecked list
of eight allergies the product does not contain is a worse first impression than
the question we actually have. The form opens on **Screen 2** instead.

A form is a sequence of questions we have earned the right to ask. A screen with
no live question does not belong in it.

### 4.1 The options

**The eight in `REMOVABLE_CATEGORIES` (`profiles.js:367`), plus every rule the
user already holds.** Rendered with their existing `ruleTitle` / `CATEGORIES[id].label`
— never a hand-written string:

```
Peanut allergy · Tree nut allergy · Sesame allergy · Soy allergy
Shellfish allergy · Egg allergy · Gluten-free · Dairy-free
```

The rules they hold come from `removableRules(user)` (`profile-view.js:202`) —
the **same function the WhatsApp removal picker already uses**, so the form can
never offer less than the thing it replaces.

**Why this is not just the eight.** A tag only becomes one of those eight if it
has exactly one category and that category is allergy-only. `peanut` widens to
`category:peanut`; `wheat` widens to `category:gluten_free`. But most tags carry
two categories, so the widening never fires and the **bare tag** is stored:

| Tag | Categories | Stored as |
|---|---|---|
| `whey_casein` | `dairy_free` + `vegan` | `whey_casein` |
| `egg_lecithin` | `eggless` + `vegan` | `egg_lecithin` |
| `sulfites` | `sulfites` (not one of the eight) | `sulfites` |
| `bone_char_sugar` | `vegan` only — a *vegetarian* is not covered | `bone_char_sugar` |
| `honey` | `vegan` + `jain` — so a **BAPS** user can hold it | `honey` |
| `onion` | `jain` + `baps` — so a user with no tradition can hold it | `onion` |

The path is ordinary: a vegetarian with no dairy rule scans a milk chocolate, the
add loop offers "whey", they tap it. Under a fixed eight that rule is invisible
and permanent — and worse, `Dairy-free` sits **unticked** on the same screen while
dairy is being flagged on every scan, so the page states something false.

Driving the list from `removableRules` handles all of it at once, including any
tag added to the watchlist later, with no change here.

**Order:** rules they hold first, then the remaining eight. `removableRules` puts
categories first for a reason recorded on 2026-07-27 — a Jain user's six variance
points were pushing Peanut and Soy off the bottom of WhatsApp's 10-row list. There
is no row cap on a web page, so that reason is gone; what matters now is that the
things they can turn **off** are what they came for.

**In scan mode** the list is the eight plus anything the scan turned up plus
anything they hold — a scan can only surface what was on the label, so in practice
this is the eight and a few more.

No search, no grouping, no "other" field. This is still a closed set — it is just
the closed set of what the app can actually enforce **for this user**, rather than
a fixed eight that happens to be wrong for anyone who used the add loop.

**One known rough edge, not a blocker.** `ruleTitle` renders a bare tag from its
id: `whey_casein` → "Whey casein", `other_root_veg` → "Other root veg". That is
fine in a WhatsApp row you are scanning past, and it reads like a database field
on a settings page. A display-name pass over the tag table would fix it for the
form and the picker at once. Separate job — this form should not grow its own
second set of names, which is the thing `ruleTitle` exists to prevent.

### 4.1.1 A held variance point belongs to screen 3, not screen 1

`removableRules` returns the user's overlay variance points too (a Jain user's
potato, honey, brinjal…). Screen 3 already owns those. **Subtract the current
overlay's `variancePoints` from screen 1** so no rule can appear on two screens.

Two rows for one rule is not a cosmetic problem — it is a form that can submit
`potato` both checked and unchecked, and whichever screen the person edited second
silently wins. Screen 1 shows what has no other home; screen 3 shows the tradition.

A variance point held by someone **without** that tradition (a vegetarian who
flagged onion) has no screen 3, so it stays on screen 1 — which is exactly right,
because for them it is just a rule they set.

### 4.2 States per row

| State | Renders as | Meaning |
|---|---|---|
| Held | **checked**, plain | the user's existing rule |
| From this scan | **unchecked**, highlighted + badge | found in the product just scanned |
| Held **and** in scan | **checked**, highlighted + badge | one row, never two |
| Neither | unchecked, plain | offered, not suggested |

**Checked means "the user chose this."** Nothing else may pre-check a row.

### 4.3 Why scan rows are highlighted but not checked

A held rule reflects a decision the user already made — checking it is just
showing them their own state, and unchecking it is how they undo it.

A scan row is a **suggestion**. If it arrived pre-checked, the default outcome of
doing nothing would be "yes" — and `rule-add.js:19-26` already decided that is
the wrong default: it deliberately refuses a bulk "flag all" button because
over-flagging is the failure mode. A rule wrongly added turns every future scan
into a false ❌, and the user's trust in the ❌ is the product.

So the scan's contribution is **attention, not consent**. Highlighting moves the
relevant rows to the top of the user's eye without moving their finger.

Highlight = a tinted row background plus a short badge, never a sentence:

```
·just scanned·
```

"just scanned", not "found here" — *here* is ambiguous the moment you are on a
web page rather than looking at the verdict. This badge is the only thing
carrying the whole checked-vs-highlighted distinction, so it must be the
clearest string on the page.

Colour alone is not information (PRODUCT.md:36) — the badge text carries the
meaning, and the tint must clear AA contrast against the row's own text.

Scan-derived rows sort to the top of the list. Everything else keeps
`REMOVABLE_CATEGORIES` order.

### 4.4 Copy

```
Header:    What should I watch for?
Subhead:   Nothing is saved until you tap Save.
           Checked items get flagged on every scan.
           Highlighted ones turned up in what you just scanned.
Button:    Next →   (or Save if no screen follows — see §5.0)
```

No count ("3 selected"). No "choose all that apply" — the checkboxes say that.
The subhead's second line is dropped entirely when the form was opened from the
profile view, where there is no scan to refer to.

---

## 5. Screen 2 — Diet

### 5.0 When it appears

Same form, second page — **not a separate form and not a separate link**. A
second link would mean a second token, a second CTA button and a second
notification, which is the round-tripping this whole document exists to remove.
One token, one submit, one confirmation.

But it is **conditional**, decided server-side when the page is built. Shown when
**either** is true:

- `!hasConfirmedDiet(user)` — no diet on file, the picker is still owed; **or**
- `traditionAskEligible(user)` **and** the scan tripped `scanSuggestsTradition` —
  a tradition question is open.

The second clause is not redundant, and leaving it out is a real bug: **the diet
picker and the tradition picker are the same list.** `Jain` and `Swaminarayan`
are rows in `DIET_PICKLIST`, so a user confirmed as `Vegetarian` who scans a
samosa mix still needs this screen — gating on `hasConfirmedDiet` alone would
hide the only route to a tradition from exactly the people being asked about one.

| Entry | Screen 2 |
|---|---|
| No confirmed diet | shown |
| Diet set, tradition question open | shown |
| Diet set, tradition set (or not suggested) | **skipped** |
| Profile view → edit | shown |

Re-asking a settled question is how a form starts feeling like paperwork, and
this audience reaches for WhatsApp specifically to avoid that (PRODUCT.md:9).

**Button labels.** Screen 1's is knowable server-side (`Next →` if screen 2
follows, else `Save`) and must be rendered with the page — a user who sees
`Next →` and gets a save has been lied to about where they are. Screen 2's is the
one exception: it depends on a live choice, so it flips to `Next →` the moment
`Jain` or `Swaminarayan` is selected and back to `Save` otherwise (§6).

### 5.1 The options

Single-select, from `DIET_PICKLIST.rows` (`onboarding.js:109`) with the ids
unchanged:

```
Vegetarian · Eggetarian · Vegan · Jain · Swaminarayan · Skip for now
```

The user's current diet arrives pre-selected. "Skip for now" is a real option and
must not be styled as a lesser one — it means "don't ask", never "remove what I
have".

These are **mutually exclusive and final state**, exactly like the tickboxes: the
one selected when you tap Save is the one you have afterwards. So moving away
from a diet you already hold *drops* it, which is why §7.5 makes that confirm
before anything is written.

**"Skip for now" is the one row that is not final state**, and the page has to say
so rather than leave someone to find out. It means "don't ask me", never "remove
what I have". So it is only ever offered to a user with **no confirmed diet** —
for anyone else it is not a row at all, because "skip" and "the diet you already
have" are the same outcome and showing both invites the wrong tap.

Halal and Non-vegetarian stay off the list, same as the WhatsApp picker
(`onboarding.js:84-88`) — this is a vegetarian app, and the picker is where it
says so. Anyone who already holds one keeps it and sees it rendered honestly.

```
Header:    What do you follow?
Subhead:   I'll check every scan against this.
Button:    Save
```

---

## 6. Screen 3 — Tradition detail

### 6.0 When it appears

**Only when `Jain` or `Swaminarayan` was picked on screen 2** (or is already the
user's overlay and they arrived from the profile view). Every other diet ends the
form at screen 2.

This screen delivers what `flows/customize.json` was *meant* to do. It is **not**
that Flow and shares no machinery with it — it is HTML on our own page, like
screens 1 and 2. The dead Flow asset is referenced here only for its semantics
(§6.2), and it gets deleted (§11).

### 6.1 The options

Driven entirely by `CATEGORIES[<overlay category>].variancePoints` — never a
hand-written list, because the two traditions differ and getting it wrong offers
a rule the app cannot deliver:

| Tradition | Rows |
|---|---|
| Jain | potato · other root veg · sprouted pulses · honey · yeast fermented · brinjal & figs |
| Swaminarayan (`baps`) | onion · garlic |

Note the asymmetry, and that it is the whole reason this screen is data-driven:
**onion and garlic are variance points for Swaminarayan but core for Jain.** A
Jain user must never be offered a way to un-flag them — `canUnflag` would refuse
it, and `MEMORY.md:476` records that "the picker no longer offers what it cannot
deliver" as an already-fixed class of bug. Do not reintroduce it here.

The overlay→category mapping is `OVERLAY_CATEGORY` (`profiles.js`):
`religious_overlay: 'swaminarayan'` → category `baps`.

### 6.2 What starts checked depends on how they got here

| How they arrived | Screen 3 opens with |
|---|---|
| Just picked Jain/Swaminarayan on screen 2 | **all rows checked** — the strict default |
| Already had that tradition (profile edit) | **their actual current state** |

The second row is not a detail. Someone who set Jain last month and deliberately
turned potato off must not open this page and find potato quietly turned back on.
That would use a settings page to silently undo a setting — the worst thing a
settings page can do, and it would happen to the users most likely to open it.

Their real state is `effectiveRestrictions(user).overrides` — the same `'allow'`
overrides `canUnflag` already governs. An unchecked box here means an existing
allow-override; a checked one means the rule is live.

### 6.2.1 Why "all checked" is still right for a fresh pick

§4.2 says nothing but a deliberate tap may check a box. Screen 3 arrives with
**every row checked**, and that is consistent, not an exception:

- On screen 1 a checked box would be *us* suggesting a rule the user never chose.
- On screen 3 the user chose one sentence earlier. Picking `Jain` **is** picking
  the strict ruleset; the checkboxes are showing them what they just adopted.
  Unchecking is how they loosen it.

Same rule in both places — **checked reflects a choice the user made** — applied
to a choice made on the previous screen. This is `flow-customize.js:10-15`'s
semantics preserved verbatim: *"checked = flag this, I don't eat it… everything
starts checked; unchecking is how a user loosens a specific ingredient."*

### 6.3 Copy

```
Header:    A few things families differ on
Subhead:   These are flagged by default. Uncheck anything you do eat.
Button:    Save
```

"families differ on" rather than "customize your restrictions" — it says the
variation is normal and expected, which is the actual reason this screen exists.
No tradition is named in the body; the user just named it themselves.

### 6.4 Mechanics

The tradition is chosen **on screen 2, client-side**, so the server cannot know
which variance set to render when it builds the page. Therefore:

- the prefill payload carries variance points for **both** traditions;
- the client reveals whichever set matches the pick;
- the server **re-validates** the submitted variance ids against the
  `variancePoints` of whichever tradition was actually submitted, and drops
  anything that does not belong to it.

Applied through `planVariance` (`profile-edit.js:485`), which already takes the
full picture rather than a delta — "because a checkbox submission is one"
(`MEMORY.md:338-348`). Nothing new is needed on the write side.

---

## 7. What a submit means

### 7.0 Nothing changes until Save

**The whole form is one transaction.**

- Every tick, every radio button, every screen is held **in the browser only**.
- Nothing reaches the profile until Save.
- Save sends **one request** and applies **one change**.
- Close the page, lose signal, walk away halfway — **the profile is untouched**.

There is no such thing as a partly-saved form. Someone cannot end up with their
allergies updated but their diet lost.

This one rule is why several other things in this document are safe: Back can go
backwards freely (§8.1), a failed save can keep every tick on screen (§8), and
"never mind" needs no undo (§7.7).

### 7.1 What the submit contains

**Checked = flagged. Unchecked = not flagged.** The form submits the full picture
and the server diffs it against what the user actually holds:

- checked, not held → `planAddRules`
- held, now unchecked → `planUnflag`
- unchanged → nothing written

`planUnflag` can refuse. Two buckets come back that mean *the rule survived the
edit*, and the confirmation **must** report both — silently dropping them would
tell a user a rule is gone when it is not:

- `stillFlagged` — the user's own entry went, but a diet or overlay still covers
  the tag
- `refused` — nothing to remove and no override permitted

The diet applies through the existing single path
(`resolveDietPickFreeText` / `DIET_PICK_MAP`). Never a second implementation of
"apply a diet" — two parallel ones is the condition that produced the
vegan→vegetarian switch bug (`onboarding.js:104-108`).

### 7.2 One write, not four

Compute every plan first, merge the `fields`, then call `updateUser` **once**:

```
planAddRules(user, toAdd)                       → fieldsA
planUnflag({...user, ...fieldsA}, toRemove)     → fieldsB
diet + variance plans                            → fieldsC
resetAsk(ledger, ADD_ASK_KEY)                    → { ask_state }   (§10.0)
updateUser(phone, { ...fieldsA, ...fieldsB, ...fieldsC, ask_state })  ← the only write
```

`planUnflag` must still be computed against the user **merged with** `fieldsA`,
since an add can change what a removal is allowed to do. Only the *write* is
merged, never the reasoning.

Two reasons this matters beyond tidiness. Separate writes leave a window where
the profile is half-applied if the second fails. And none of these fields are in
`MERGE_ONLY_FIELDS` (`database.js`), so **each** `updateUser` deletes the cached
user in KV — one write means one invalidation instead of four.

**The ask ledger rides along, and does not call `saveLedger`.** `saveLedger` is a
separate `updateUser` wrapped in its own try/catch, deliberately best-effort so
"ask bookkeeping can never take the real write down" (`ask-ledger.js:350-357`).
Here that trade goes the other way on purpose: `ask_state` is one JSON column
computed by `resetAsk` from a ledger we just read, so there is nothing in it that
can fail on its own — and a form that saves the profile but loses the reset would
nag someone who just configured everything. Pass the field, not the helper.

### 7.2.1 The write path: change `updateUser`, don't add a second one

§7.4 needs the save to confirm a row actually changed. [`updateUser`](src/database.js:292)
cannot do that today: it PATCHes without `Prefer`, and on a bad response it logs
a line and carries on. There are two ways out, and only one is safe.

**Do this:** change `updateUser` itself to always send
`Prefer: return=representation`, read the returned row, and return
`{ ok, row }`. Every existing caller ignores the return value, so their behaviour
is unchanged — same single call, same KV merge/invalidate rules, no migration.
The form is the only caller that looks at what comes back.

**Not this:** a second `updateUserVerified` alongside it. That means a second copy
of the `MERGE_ONLY_FIELDS` logic and the KV invalidation, and that copy drifting
out of step with the original is the exact bug class this codebase keeps paying
for (the stale-merge default that `database.js:310-320` was rewritten to end).

Cost of the change: a PATCH now returns the row body instead of nothing, on every
write in the app. Rows are a few KB and the request was already being made, so
this is bytes, not round-trips.

### 7.3 The link is spent only after the save lands

The single-use claim (§3) is a **lease, then a commit** — never a single
up-front stamp:

1. **Lease** — atomically mark the row in-flight. Fails if already leased or
   expired, which is what stops a double-tap or a second tab.
2. **Apply** — the one `updateUser` above.
3. **Commit** — stamp `completed_at` only now.
4. **On any failure** — release the lease. The link still works, and the user can
   simply tap Save again.

Stamping `completed_at` up front would mean a failed save leaves the user with an
error message *and* a dead link, no way back and nothing they can do about it.
The lease gives us both properties at once: no double-apply, and no dead end.

### 7.4 Never say "Saved" unless it saved

This is the most important rule in the document, because today the code would
happily lie.

**`updateUser` never reports failure.** It PATCHes Supabase and, if that comes
back bad, it *logs a line and carries on* (`database.js:293-309`). Every existing
caller is fine with that — they are replying in a chat, and a dropped write costs
one setting. A form that shows a green "Saved" screen is different: the person
walks away believing their allergy list is set.

**And "success" from the database does not mean anything was written.** A PATCH
whose filter matches no row still returns OK. So checking for an error is not
enough — we have to confirm a row actually changed.

So the save path must:

1. Ask Supabase to **return the updated row** (`Prefer: return=representation`) —
   which is a change to `updateUser` itself, not a second write path (§7.2.1).
2. Treat **an empty result as failure**, exactly like an error. No row changed.
3. Check the returned row **contains what we sent** — the rules, the diet, the
   variance points. Not a re-read; just look at what came back.
4. Only then commit the link (§7.3), show "Saved", and send the WhatsApp message.
5. On any failure: release the link, keep every tick on screen, and show
   `Couldn't save that. Your settings haven't changed — try again.`

That error line must stay literally true. If we ever cannot tell whether the
write landed, say so instead of guessing — a person who thinks a peanut allergy
is recorded when it is not is the worst outcome this product has.

**One more way a save can silently vanish.** If we send a column the database
does not have, Postgres rejects the **whole** PATCH — so one unknown field drops
every rule in the same save. `profile-edit.js` already guards this (it only
writes `rule_added_at` and `rule_first_hit_baseline` when those columns exist on
the loaded user), and the form must not invent fields outside that discipline.
This is also why migration 024 has to be run in **both** the staging and prod
databases before the code ships to either.

### 7.5 Changing an existing diet asks first

The radio buttons are final state, exactly like the tickboxes. So switching from
Jain to Vegetarian is not "picking Vegetarian" — it is **dropping Jain**, and
with it every rule that came from it.

WhatsApp already treats this as a real decision: there is a separate confirm step
(`diet_switch_confirm`) precisely because someone who already has a diet should
not change it by accident. The form must not become the way around that.

So: when the person **already has a confirmed diet** and picks a different one,
the page asks before it posts:

```
You're switching from Jain to Vegetarian.

I'll stop skipping onion, garlic, potato and honey.
Your allergy rules aren't affected.

[ Go back ]   [ Yes, switch ]
```

Three things this copy has to get right:

- **Name both ends** — "from Jain to Vegetarian", never "change your diet?".
- **Say what stops happening**, in ingredients, not rule names. "I'll stop
  skipping onion, garlic and potato" is checkable; "removes tradition rules" is
  not.
- **Say what survives.** Allergies are held separately and are not touched. Not
  saying so makes people abandon a change they actually wanted.

**Picking the same diet you already have is not a switch** and never confirms.
**"Skip for now" never clears an existing diet** — it means "don't ask", not
"remove". Only picking a *different* named diet is a switch.

Screen 3 disappears the moment the new pick is not Jain or Swaminarayan, since
that tradition's variance points no longer apply.

### 7.6 Removing several rules asks first

Unticking everything and tapping Save would clear every allergy rule in one
action. The app already treats that as high-stakes — `rule_clear_confirm` exists
as a **separate confirmation step** for exactly this in WhatsApp, and the removal
picker was rebuilt so it can never remove more than the user can see
(`MEMORY.md:476`). The form must not quietly become the way around that.

So: when a submit would remove **two or more rules, or any single allergy-tier
one**, the page shows an in-page confirm before it posts:

```
You're turning off 3 rules:
Peanut allergy · Sesame allergy · Dairy-free

I'll stop flagging these on every scan.

[ Go back ]   [ Yes, turn them off ]
```

It names them — a count alone ("remove 3 rules?") is not something anyone can
check. Adding rules never confirms; only removal is hard to notice and hard to
undo. Everything still arrives in the same single submit.

**Turning off exactly one** gets its own sentence, not the plural one with a 1 in
it. Seven of the eight rows on screen 1 are allergy-tier, so this is the common
case, not the rare one:

```
You're turning off Peanut allergy.

I'll stop flagging it on every scan.

[ Go back ]   [ Yes, turn it off ]
```

### 7.6.1 When both confirms would fire

Switching an existing diet (§7.5) and turning rules off (§7.6) can happen in one
submit. **One dialog, not two.** Two sequential confirms is the round-tripping
this document exists to remove, and the second one arrives after the person has
already committed, where nobody reads it.

The diet goes first inside the single dialog, because it is the bigger change and
it explains some of the removals:

```
You're switching from Jain to Vegetarian,
and turning off 2 rules.

I'll stop skipping onion, garlic, potato and honey.
I'll stop flagging Peanut allergy and Sesame allergy.

[ Go back ]   [ Yes, save it ]
```

`Go back` returns to the screen they were on with every tick untouched — it is
the same in-page state the whole form already holds (§7.0), so there is nothing
to restore.

### 7.7 "Never mind" — closing the page

Closing the page changes nothing. That falls straight out of §7.0, and it is the
right behaviour, but it has to be **said on the page** or people won't trust it.

The subhead on screen 1 carries it:

```
Nothing is saved until you tap Save.
```

**No Cancel button.** On a form that writes nothing until Save, Cancel is a
decision people have to stop and think about for no gain — and a button labelled
Cancel next to a button labelled Save invites the wrong tap. Closing the tab and
tapping Cancel would do exactly the same thing, so we offer the one everybody
already knows.

The link is not consumed by abandoning. They can reopen it until it expires.

### 7.8 Getting back to WhatsApp

**Our server sends the confirmation. Not the user.**

The moment the save is committed (§7.4), the worker sends the WhatsApp message
itself. The message never depends on the person tapping anything else. The page's
"Head back to WhatsApp" button is a convenience for returning to the app — if
they ignore it, close the tab, or put the phone down, the message still arrives.

The alternative — waiting for them to tap a deep link and treating that as the
trigger — makes the whole thing depend on one more action from someone who has
already finished the job. It is rejected.

**If the save works but the message can't be sent**, the profile change stands
(it is saved; unwinding it would be worse) and the page's saved screen becomes
the receipt:

```
✅ Saved.

I couldn't message you just now — your settings are updated.
Send Gut Checked any message to pick up where you left off.
```

This is the failure the 12-hour link limit exists to make rare (§9): WhatsApp
only lets us message within 24 hours of the person's last message, and a shorter
link keeps every save inside that window.

### 7.9 Confirmation copy

One message, facts first, caveats after:

```
All set 🙏🏾

From now on I'll watch for sesame, gluten and shellfish
(shellfish comes with Vegetarian).

I've stopped watching for dairy.

You're Jain now, so I'll skip potato and honey too.

[ Edit again ]
```

**Say it the way a person would.** "Now flagging sesame" is how the code thinks;
"I'll watch for sesame" is how a friend would say it, and it is already the app's
own voice — the add loop says *"I'll watch for it from now on."* Reusing that
wording means the form does not sound like a different product.

Three small things doing the work:

- **"I'll watch for"**, not "flagging" — nobody outside the app says flagging.
- **"comes with Vegetarian"**, not "part of your Vegetarian rules" — shorter, and
  it explains *why* rather than citing a category.
- **"You're Jain now, so…"** — the "so" links the diet to what changes because of
  it, instead of leaving two facts side by side.

Rules: name what changed, never what stayed the same (except the diet line, which
is the one thing a user re-reads). No counts. No "your profile has been updated."

**Fixed order.** Three lines, not five:

1. **what I'll watch for from now on** — newly added, *and* anything that
   survived removal, in one sentence
2. what I've stopped watching for
3. the diet, and what it means in practice

**Why 1 and 3 became one line.** Both answer the same question — *what will you
warn me about?* Splitting them made the message read as two separate
announcements when it is one list. Worse, the survivors landed several lines
below the additions, so the sentence that mattered most ("that one did **not**
come off") was the easiest to skim past.

**The two halves keep different rules inside that one line:**

| Half | Cap |
|---|---|
| newly added | 3 named, then "and N more" |
| survived removal (`stillFlagged` / `refused`) | **never trimmed** |

The survivors stay uncapped even now they share a line. Their **names** are never
dropped — the person thinks they removed one and it is still live, and cutting it
from the list recreates the belief the line exists to fix.

**One flat sentence. No "still", no second clause.** A survivor is named in the
same list as everything else, with the reason it is there in brackets:

```
both        From now on I'll watch for sesame, gluten and shellfish
            (shellfish comes with Vegetarian).

added only  From now on I'll watch for sesame and gluten.

survived    I'll keep watching for shellfish — it comes with Vegetarian.
only
```

The bracket does the work "still" was doing, without turning one fact into two
sentences. It answers the only question the person actually has — *why is that
one on when I turned it off?*

When survivors come from **different** rules, each carries its own bracket rather
than cramming into a shared one:

```
From now on I'll watch for sesame, shellfish (comes with Vegetarian)
and egg (comes with Vegan).
```

Line 2 caps at 3 named, then "and a few more" — not "and 3 more". A count is
something to check; "a few" is something to read past, which is what we want on
the line that is only there for completeness.

### 7.9.1 One button on the confirmation

```
[ Edit again ]
```

Reopens the form with their new state already loaded — the same profile-edit mode
as "my profile" (§3.5), on a fresh link, since the one they just used is spent.

**No Undo button.** A save can add rules, remove rules, switch the diet and
change variance points all at once. An undo that reverses only part of that is
worse than none, and a full reversal is a separate feature with its own storage
and expiry rules — not something to bolt onto this.

`Edit again` covers the same need without pretending: someone who changed their
mind gets every setting back in front of them, showing exactly what is true now,
and can put it however they like. It is one extra tap than Undo would have been,
and it can never half-work.

The two moments that would have needed Undo are already handled earlier, before
anything is written — removing several rules asks first (§7.6), and switching an
existing diet asks first (§7.5). Confirming at the point of danger beats
reversing after it.

Nothing changed at all:

```
Nothing to change — you're all good 🙏🏾

[ Edit again ]
```

The most common real message is much shorter than the example above:

```
All set 🙏🏾

From now on I'll watch for sesame and gluten.

[ Edit again ]
```

---

## 8. Page states

| State | Copy |
|---|---|
| Loading | (none — server-rendered, no spinner) |
| Ready | §4 / §5 / §6 |
| Submitting | button reads `Saving…`, disabled |
| Saved | `✅ Saved. Head back to WhatsApp.` |
| Expired / already used | `This link has already been used. Send us a message and we'll open a fresh one.` |
| Bad or missing token | same as expired — never distinguish, it leaks whether a token exists |
| Server error on submit | `Couldn't save that. Your settings haven't changed — try again.` |

**A failed submit keeps every tick exactly as it was.** The error is shown above
the form, the form stays on screen with the user's choices intact, and the button
returns to `Save`. Nothing resets. Re-filling three screens because of one
network blip is how a person decides not to bother a second time — and thanks to
the lease (§7.3) the link is still live, so tapping Save again just works.

The saved screen does **not** auto-redirect. A `wa.me` deep link is offered as a
button, not forced — an automatic app-switch on a page the user may still be
reading reads as a crash.

### 8.1 Moving between screens

**Every screen after the first has a Back link.** Forward-only is fine for a
payment; it is wrong for a settings form, where realising on screen 2 that you
mis-tapped on screen 1 is the *expected* case. Back never loses state — the
screens are one page, so going back is showing a div, not a reload.

Back sits top-left as a text link, not a button competing with `Next →`.

### 8.2 Progress

**Dots, not "Step 1 of 3".** The step count is genuinely unknowable at the start:
screen 3 only exists if the user picks Jain or Swaminarayan, which hasn't
happened yet on screen 1. A number would be a promise we can't keep, and
correcting it mid-flow ("of 2" quietly becoming "of 3") reads as a bug.

So: one dot per screen currently known, filled for done, hollow for ahead. A
third dot appears when a tradition is picked. Growth is legible; a changing
denominator is not.

Skipped screens have no dot. Someone whose form is one screen sees one dot —
which is to say, effectively no progress indicator at all, correctly.

---

## 9. Constraints

- **Page weight**: one self-contained HTML document. Inline CSS, no external
  fonts, no CDN, no framework, no images. It loads on a bad connection or it is
  worse than the picker it replaces.
- **No login, no account, no navigation.** The token is the session.
- **The phone number never appears** in the URL, the HTML, or any client payload.
  The token row is the only mapping.
- **The frontend is untrusted.** Every submitted id is allowlisted server-side
  before it reaches a planner, against exactly four sets: `REMOVABLE_CATEGORIES`,
  the diet ids, and the submitted tradition's own `variancePoints` — **plus the
  ids in `removableRules(user)` for the live user**, since screen 1 now renders
  those (§4.1). Built from the freshly-read user on submit, never from the
  snapshot, so the allowlist cannot be widened by an old page.

  Anything else is dropped silently. Note this is a **narrower** guard than it
  looks: `canUnflag` still governs whether a removal is permitted at all, so an id
  that clears the allowlist can still be refused by the planner, and §7.1 requires
  that refusal to be reported.
- **Single-use**, via the lease-then-commit in §7.3, so a double-tap or a second
  tab cannot double-apply or double-send.
- **12h expiry.** Long enough that someone who taps tomorrow morning is fine —
  this audience does not always open things straight away, and 10 minutes buys
  nothing once the link is single-use. But **shorter than 24h on purpose**:
  WhatsApp only lets us send a normal message within 24 hours of the person's
  last message to us, and that clock starts at almost the same moment as the
  link's. At 24h they could save successfully, see "Saved", and get **no reply
  at all**, because our confirmation would be refused. 12h keeps every save
  comfortably inside the window we can still answer in.
- **One live link per person.** Creating a new one expires any earlier unused
  one. Otherwise a second scan leaves two working links, and opening the older
  shows an out-of-date picture of their rules.

### 9.1 Accessibility, specifically

"WCAG AA" is not a spec. For an audience that skews older (PRODUCT.md:9), these
are the requirements:

- **Real `<input type="checkbox">` and `<input type="radio">`**, never divs styled
  to look like them. Styled divs lose keyboard access, screen-reader semantics
  and the OS's own larger-text and high-contrast settings.
- **`<label>` wraps the whole row**, so the entire row is the touch target
  natively — ≥44px, no JS click handler needed.
- **A visible focus ring** on every control. Never `outline: none`.
- **`<fieldset>` + `<legend>` per screen**, so a screen reader announces what the
  group of choices is actually for.
- **The highlight is never colour alone.** The `just scanned` badge is real text
  inside the label, so it is read aloud; the tint is decoration on top of it.
- **Respect the OS text size.** Relative units throughout — a layout that breaks
  at 200% zoom fails the users this form exists for.

### 9.2 Response headers

The worker sets headers on none of its ~35 responses today, so every one of these
is new ground and easy to omit:

| Header | Why |
|---|---|
| `Referrer-Policy: no-referrer` | the saved screen links out to `wa.me`; without this the browser hands WhatsApp the full URL **including the token** |
| `Content-Security-Policy` | the page is inline-everything, so it needs an explicit policy — `default-src 'none'`, inline style/script only, `form-action 'none'` (we post via fetch) |
| `X-Frame-Options: DENY` | otherwise any site can iframe this and clickjack a profile edit |
| `Cache-Control: no-store` | a tokenised page must not sit in the cache of a shared family phone |
| `Content-Type: text/html; charset=utf-8` | explicit, not inferred |

**Also strip the token from the URL on load** — `history.replaceState` to the bare
`/select` as the first thing the page does. That removes it from the address bar,
from browser history, and from anything the OS share-sheet would copy.

**But hand it to `sessionStorage` before you strip it, never to a variable alone.**
Keeping it only in memory means a refresh destroys it, and the page reloads at a
bare `/select` with no token — which under §9.6 renders as "this link has already
been used", with no way back, on a link that is in fact still perfectly live. Pull
to refresh is the reflex when a page feels slow, and this audience is on mobile
data. So:

1. read the token from the URL;
2. write it to `sessionStorage`;
3. `replaceState` to `/select`;
4. on load, if the URL has no token, read `sessionStorage` before deciding the
   page is tokenless.

`sessionStorage` dies with the tab, so it does not outlive the visit, and it is
not shared with another tab on a family phone. If it is unavailable (private mode
on some browsers), skip the strip entirely and leave the token in the URL —
`Referrer-Policy: no-referrer` and `Cache-Control: no-store` are already doing the
real protection. A working link in the address bar beats a dead one that is tidy.

**Escaping the data we embed, done the right way.** The form model ships inside a
`<script type="application/json">` block. HTML-escaping it there is *wrong twice
over*: browsers do not decode HTML entities inside script tags, so the page would
break — and it would not stop the actual risk, which is the text `</script>`
appearing inside a value and ending the block early.

The correct rule: `JSON.stringify(model)`, then replace every `<` with `\\u003c`. Valid
JSON, impossible to escape the block. Every visible label still goes through
`escapeHtml` where it is written into **HTML**; the two are different jobs and
must not be swapped.

Low risk today — every label comes from our own tables — but this is the kind of
thing that stops being true the first time a product name reaches the page.

### 9.3 Rate limiting

Guessing a 128-bit token is infeasible, so this is not about brute force — it is
that **every junk request still costs a database lookup**. Cap requests per
`CF-Connecting-IP` per minute on both `/select` and `/api/select`, using the same
KV counter shape as the existing `ratelimit:${phone}` key.

The existing per-phone limiter cannot be reused: we have no phone number until
*after* the token lookup, which is the thing being protected.

**The number is 30 per minute per IP, deliberately loose.** Phone networks put
large numbers of real users behind one address, so a tight cap punishes exactly
the people this form is for — and WhatsApp's own link crawler will spend requests
from its own addresses too. One person's whole visit is a handful of requests, so
30 blocks a script and never touches a household.

Reject with a plain `429` and no body — never an explanation that helps someone
tune their attempts.

### 9.3.1 A forwarded link is a forwarded profile

The token is the session, so anyone holding the URL can edit that person's rules
until it expires. This is the same exposure as any emailed password-reset link and
is accepted for the same reason: it arrives in the person's own chat, it dies in
12h, and it is spent on first save.

What keeps it small is that the page **shows nothing until it is opened** and
carries no phone number, no name and no scan history (§9). The worst a forwarded
link does is let someone change settings, which the owner will read about in the
confirmation message we send them (§7.8) — the message is not just a receipt, it
is the tell.

### 9.4 The page is built from a snapshot, the save is not

When the CTA is sent we **already have the user loaded** — so the session row
stores the rendered prefill (screen 1's rows with their checked/highlighted state,
the diet, both traditions' variance points) alongside the token.

Opening the link then costs **one** database read instead of two — the token row
already carries what the page needs, so there is no second lookup for the user.
That is the whole saving, and it is on the open, which is the moment the person is
staring at a blank screen. The submit still costs its own read (below).

**The snapshot is for drawing the page only.** On submit the server re-reads the
user and diffs against **live** state, never the snapshot. The link lives 12h (§9)
and the profile can change inside that window — by a WhatsApp reply, another scan,
a second device. A save computed against a stale picture would silently undo
whatever happened in between.

Practical consequence: a link opened long after it was sent can show a tick that
no longer matches reality. That is acceptable — it is one stale checkbox, and the
diff on submit corrects it. Reversed (stale writes winning) it would be data loss.

### 9.5 The personal part is wiped as soon as they save

The `prefill` column holds someone's allergy list. That is health-adjacent data,
and it has no reason to exist after the form is submitted.

- **On save:** blank the `prefill` column immediately, in the same write that
  stamps `completed_at`. The row keeps only the token, the phone number and the
  timestamps.
- **After that:** the `*/15 * * * *` cron already running in `scheduled()` deletes
  rows past `expires_at + 7 days`.

The week's grace answers "did my link work?" without keeping anyone's allergies
around to answer it. Support needs the timestamps, not the contents.

### 9.6 Telling nothing apart

A bad token, an expired token and a used token all render the identical page
(§8). Validate the token's **format first and always do the lookup anyway**, so a
malformed token doesn't return measurably faster than a real-but-expired one and
leak which codes exist.

---

## 10. Where the link appears

Two entry points. Neither takes a new precedence slot in `next-ask.js` — the
one-ask-per-turn rule and the ask-ledger backoff are unchanged.

1. **Two or more decisions from one scan.**

   The rule, in product terms: **one decision, ask in the chat. Two or more, open
   the form.**

   A "decision" is anything the scan turns up that would need its own separate
   exchange in WhatsApp to settle. Concretely, that is everything
   `flaggableFromScan` returns — and it deliberately spans all three kinds:

   | Counts | Example |
   |---|---|
   | an allergy-tier item | peanut, soy, gluten |
   | a tradition item | onion, garlic, potato |
   | a lifestyle item | gelatin, honey |

   | Does **not** count | Why |
   |---|---|
   | anything already in their rules | nothing to decide |
   | a footnote-tier item | palm oil, dyes — never flaggable |
   | a cross-contamination note | you state an allergy, not a warning |
   | an opt-in item outside their tradition | not offerable to them |

   So one peanut **plus** one onion is **two** — because in WhatsApp that is two
   questions, two taps and two notifications. The count is about **how many
   exchanges we would otherwise cost the user**, not about how many allergens
   were found.

   Stating it this way rather than as a tag count means the rule survives new
   kinds of profile settings: anything that would need its own round-trip counts,
   automatically.

   The form replaces the add loop's picker outright at this threshold — the same
   threshold that opens the loop today (`next-ask.js`) — not just its 10-row
   overflow.

   The overflow is the visible symptom; **one-rule-per-round-trip is the actual
   cost**, and it starts at two. A picker that needs five taps and five
   notifications to learn five facts is the thing being replaced, and it is
   already bad at two.

   This is also what keeps the verdict's own copy honest. When the "Heads up:"
   line names three allergens and the riding ask is a single-category picker,
   "want me to flag these?" over-promises — tapping flags one of the three. With
   the form as the 2+ ask, the button covers everything the line named, so
   **"these" means these**.

2. **Profile edit** (§3.5). Replaces the `profile_remove_rule` button beside
   `profile_change_diet` (`profile-view.js:187`), and is what "my profile",
   "change my rules" and the confirmation message's own
   `Changed your mind? Just say "my profile"` all now open.

   The old removal picker stays in the code as the send-failure fallback only —
   not as a second way to do the same job.

### 10.0 It backs off like every other ask

The scan-triggered CTA records against the ask ledger under the **existing
`ADD_ASK_KEY` (`'rule_add'`)** — it does not get a new key.

It is the same question the add loop was asking ("want to set these up?"), just
delivered better, so it inherits the same backoff, the same soft-no budget and
the same retirement. A user who has ignored this three times stops being asked,
and someone who declined the picker last week does not get the link this week as
though the slate were clean.

Without this the link would return on every qualifying scan forever, which is
precisely the "asked about someone's religion off the back of a snack label"
failure `tradition-ask.js` was written to end.

`recordShown` fires when the CTA is **sent**, not when the link is opened —
consistent with every other ask, and the only thing we can actually observe at
send time. Opening and submitting are recorded separately via `logProfileEdit`.

**What a completed save does to the counter**, which the WhatsApp picker settles
with `resetAsk` and this must settle too:

| What happened | Counter |
|---|---|
| Saved the form | **reset** — they engaged; the loop stays open for a later scan |
| Ignored the link | normal back-off, same as an ignored picker |
| Opened it, never saved | treated as ignored |

Getting this backwards in either direction is a real cost: reset on *send* and
we would nag someone who just configured everything; back off on *save* and we
would go quiet on someone who is clearly willing to answer.

Deliberately **not** `recordOutcome('accepted')`. That is terminal, and it is the
exact bug found live on 2026-07-27 — it killed the add loop permanently after one
use. `resetAsk` is what that fix put in its place, and it is what belongs here.

The profile-view entry point is **not** ledger-gated: the user asked for it.

### 10.1 The tradition clause rides the same sentence

When the scan also trips `scanSuggestsTradition` (onion **and** garlic **and** a
root/rare/ginger marker) and the user has no tradition set, the alliums join the
Heads-up sentence rather than arriving as a second, differently-shaped question:

```
Heads up: has gluten, milk and soy, plus onion and garlic
that some traditions avoid. Want me to flag these from now on?

[ Open my settings ]
```

- **"some traditions", never a named one.** `tradition-ask.js:14` rule #1 — never
  guess which tradition; a samosa mix cannot tell a Jain from a Swaminarayan.
  The form's screen 2 is where they pick, and both are offered there.
- **Onion/garlic are named, not gestured at.** "other things traditions avoid
  (like onion, garlic)" makes the recognisable part read as an aside.
- **Only valid because the button is the form.** The form covers the allergens
  *and* the tradition (via screen 2), so one CTA answers the whole sentence. The
  standalone 3-button tradition ask keeps its own wording when it fires alone —
  "Want me to flag these?" answered by tapping `Jain` would be incoherent.
- **Only when no tradition is set** (`traditionAskEligible`). Once one is, onion
  and garlic are violations and belong on the ❌ reason line instead.

Implementation note: onion/garlic are `religious` tier, so they are **not** in
`evald.allergens` — this clause needs its own input to `renderVerdict`, not a
widening of the allergen set, which would put them in Heads-up on every scan.

**Exactly one flaggable thing** keeps the existing single-tap ask (the folded
Heads-up question, or a category ask). One tap beats a browser for one rule, and
at one item there is no list to overflow and no ambiguity about what "this"
means.

If the CTA send fails, fall back to the truncated list picker — the user must
never be left with a question they cannot answer (the discipline every sender in
`whatsapp.js` already follows).

### 10.2 The chat stays answerable while the link is open

Sending the link does **not** empty `pending_action`. The CTA arms the existing
`{ need: 'rule_add_offer', intent, choices: flaggable }` exactly as the add loop
does today.

Why: the link is a better way to answer, not the only way. Someone who reads
"want me to flag these?" and types `yes`, or types `peanut`, is answering the
question we asked. With no pending armed, that reply falls through to a normal
scan and the app looks like it forgot what it just said — one message ago.

So there are two live routes to the same answer, and the rule between them is
**last writer wins, and neither may clobber the other**:

| What happens | Result |
|---|---|
| They tap the link and save | the save clears `pending_action` — but **only if it is still the `rule_add_offer` this CTA armed**. If the pending is now something else, the chat has moved on and the form leaves it alone. |
| They answer in the chat instead | the normal resolver runs, the pending resolves, and the link still works. Opening it later shows their **new** state, because the page is drawn from the snapshot but the save diffs against live state (§9.4). |
| They do both | whichever lands second sees the first one's rules already in place. The diff is against live state, so nothing is applied twice and nothing is undone. |

The form must re-read `pending_action` inside the same read it already does on
submit (§9.4). No extra round-trip.

### 10.3 `sendCtaUrl` is a new message type

`whatsapp.js` has four interactive senders today — buttons, list, flow, and the
plain text one. **None of them sends a URL button.** This is a new
`interactive.type: 'cta_url'` payload with its own body shape, its own
`display_text` cap, and its own way of failing, and it is the one piece of this
build that cannot be tested without deploying.

It gets the same treatment as every other sender in that file: log the failure
under `sendCtaUrl_error`, return falsy, and let the caller fall back (§10.1).
Budget it as real work, not a line in the routing step.

---

## 11. Explicitly not in scope

- **The capabilities menu** ("What can Gut Checked help you with?"). A journey router is
  a different product question and is not what the 10-row cap is blocking.
- **A general settings site.** No second visit, no bookmarking, no link that
  works twice.
- **Any WhatsApp Flow.** No Flow asset, no `sendFlow`, no `nfm_reply` handling, no
  business verification. `flows/customize.json`, `src/flow-customize.js` and their
  wiring are **deleted**, not migrated.
- **Editing anything but the rules the user set themselves, their diet, and their
  tradition variance points.** Not city, not reminders, not scan history. What
  counts as "rules they set themselves" is `removableRules(user)`, not a list
  written here (§4.1) — so this scope line cannot drift from the code.

- **Adding a rule the app doesn't offer.** The form **removes** anything in
  `removableRules`, but **adds** only from the eight categories and what the scan
  found. So a footnote rule like `red 40` — reachable only by typing "flag red
  40", never by a picker (`rule-add.js:88`) — shows up on screen 1 if they hold it
  and can be turned off there, but there is no row to turn it on. That asymmetry
  is deliberate: the typed path is the considered one, and putting 26 dyes and
  seed oils on a checkbox screen is exactly the noise the footnote tier exists to
  keep out of the offer.

- **Animal-derived ingredients as a choice.** `gelatin`, `lard_tallow`, `carmine`
  and the rest are flagged automatically by the vegetarian and vegan templates —
  no user picks them, and the add loop never offers them to anyone who has a diet
  set. The one exception is a user with **no confirmed diet**, who can be offered
  them before they pick; if they do, the rule lands in `restricted_ingredients`,
  so `removableRules` picks it up and screen 1 shows it like any other. Nothing
  special needed.
- **Replacing the single-item ask.** One flaggable thing keeps the existing
  one-tap question; the form starts at two.
- **A custom domain.** `asksamta.greenbitenyc.workers.dev` ships first; a domain
  is a Cloudflare route change with no code impact and can follow.

---

## 12. Build order

There is no local dev server. Staging is the test environment, and the only way
to see this work is to deploy it and message the number.

### 12.0 The database goes first, in both places

**Run migration `024_select_sessions.sql` in the staging *and* production SQL
editors before any code ships to either.** They are separate Supabase projects
(CLAUDE.md), so this is two manual steps, not one.

This is first because of how it fails. If the code sends a column the database
does not have, Postgres rejects the **whole** save — so one missing column does
not lose the token, it loses **every rule in that submission**, silently, while
the page says "Saved" (§7.4).

The table is additive and touches nothing existing, so it is safe to run well
ahead of the code.

### 12.1 Order

| # | Build | Why here |
|---|---|---|
| 1 | Migration 024, both databases | §12.0 |
| 2 | `select-session.js` — make link, lease, commit, release, purge | everything else needs a link to exist |
| 3 | `select-form.js` + `select-apply.js` — build the model, draw the page, work out the difference, check what came back | all plain functions, so all testable |
| 3b | **The tests for step 3** | §12.1.1 — same commit, not a follow-up |
| 4 | Worker routing + `sendCtaUrl` (§10.3) | the first step that changes live behaviour |
| 5 | Wire the two ways in (§3.5) + the cron cleanup | |
| 6 | Verify on staging (§12.2) | |
| 7 | Merge to `main`, deploy to prod | |
| 8 | **Separate commit:** delete the dead Flow code | only after live proof |

Steps 2 and 3 change nothing a user can see. The behaviour change lands at 4–5,
so everything risky sits in one reviewable chunk.

### 12.1.1 What gets a unit test

The repo tests pure logic only (CLAUDE.md), and the diff is the purest and most
dangerous logic in this feature — it is the thing that decides whether a peanut
rule goes away. It is also the one part that **cannot** be checked properly on
staging, because you would have to build each user state by hand through the chat.

Tests, all mock-free:

- **the diff** — checked-not-held adds; held-now-unchecked removes; unchanged
  writes nothing; a `stillFlagged` and a `refused` each survive and are reported
- **the allowlist** — a submitted id outside the four sets in §9 is dropped, and
  an id that is in `removableRules` for *another* user is dropped for this one
- **the row list** — a user holding `whey_casein` gets a `Whey casein` row; a Jain
  user's `potato` appears on screen 3 and **not** on screen 1 (§4.1.1); a
  vegetarian's `onion` appears on screen 1, since they have no screen 3
- **variance re-validation** — Jain variance ids submitted with a `baps` pick are
  dropped, and the reverse
- **the confirmation builder** — the three shapes in §7.9, the "nothing changed"
  case, the 3-then-"a few more" cap, and survivors never trimmed
- **the model builder** — scan rows come out highlighted and **unchecked**, held
  rules come out checked, and profile-edit mode produces no highlights at all
- **`serializePending`** round-trips the CTA's `rule_add_offer` unchanged (§10.2)

The escaping rule in §9.2 gets one too: a label containing `</script>` must come
out as valid JSON that cannot end the block.

**Step 8 stays separate and stays last.** `flows/customize.json`,
`src/flow-customize.js`, its test, and the wiring at `worker.js:29,151-163,210,
453-463`, `rebuild-profile-update.js:13,51-63` and `whatsapp.js:139-180`
(`sendFlow`) all go — but not until the form is proven on real traffic. Deleting
a fallback before its replacement is trusted is how a bad afternoon starts.

### 12.2 What to check on staging

```bash
npx wrangler deploy --env staging
```

1. Meta's webhook still verifies, and normal scans still reply. The new routing
   sits in front of everything, so this is the first thing that could break.
2. Scan a label with several flaggable things → the link button appears.
3. Open it: own rules ticked, scanned items highlighted and **unticked**.
4. Untick a rule you hold, tick a new one, pick Jain, adjust screen 3, save.
5. The WhatsApp reply names what changed, including anything that survived
   removal. Ask for the profile — it matches.
6. **Open the same link again** → "already used". Nothing re-applied, no second
   message.
7. Say "my profile" → the form opens in edit mode: **every** rule, no highlights.
   Test this on a user carrying a bare tag rule — flag `whey` or `onion` through
   the add loop first, then open the form and confirm the row is there, ticked,
   and unticking it actually removes it. A fixed list of eight would pass every
   other item on this list and fail only this one.
8. Kill the network mid-save → error shown, **every tick still there**, and the
   link still works when you retry.
9. Scan twice, open the **older** link → it is expired.
10. `npx wrangler tail --env staging` — no `sendCtaUrl_error`, no database errors.

Item 8 is the one to spend real time on. It covers the lease, the "never say
Saved unless it saved" rule, and not wiping someone's answers — the three things
that would quietly hurt people rather than visibly break.

### 12.3 Not a staged rollout

Everyone gets it at once. The form only appears where a picker already appeared,
the picker stays as the fallback if a send fails, and there is no way to run both
against the same user to compare — the ask counter is shared, so one would
suppress the other.

---

## 13. How we'll know it worked

- Users who reach the form finish with **more rules set per exchange** than the
  picker's one-per-tap ceiling allowed.
- The `(Showing N of M.)` truncation stops being a dead end — measured as: do
  users end a session with rules still unoffered?
- `logProfileEdit(source: 'select_form')` gives the volume and the
  added/removed/still-flagged split directly.

Failure signal to watch for first: **rules being added that the user did not
intend** — a spike in `select_form` adds immediately followed by removals. With
scan rows now arriving unchecked (§4.3) this should be near zero; if it is not,
the highlight is reading as "already on" rather than "look here."

The opposite signal matters too: if highlighted rows are almost never checked,
the scan is contributing nothing and the highlight is just decoration.
