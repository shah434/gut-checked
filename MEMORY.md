# MEMORY.md — durable context across sessions

**Purpose:** things that are expensive to rediscover. Decisions and their
reasons, environment traps, open questions, and what was deliberately NOT done.

**This is not documentation.** Architecture lives in `ARCHITECTURE.md`, commands
in `CLAUDE.md`, product in `PRODUCT.md`. Do not duplicate them here — a stale
copy is worse than no copy.

**Updating:** append to the relevant section, date anything time-sensitive, and
delete entries once they stop being true. Prune aggressively; length is the
enemy of this file being read.

**Last updated:** 2026-08-19

---

## 1. Working preferences

- Be skeptical, not agreeable. Lead with the weakest part of an idea.
- Warn before anything token-heavy.
- Concise. Cut words that don't change the meaning.
- **Simple English.** Talk to a non-technical founder: short sentences, plain
  words, no jargon unless the jargon IS the subject. If a term can't be
  avoided, define it in the same sentence. (Requested 2026-08-19.)
- Don't relitigate a point once it's been settled — it wastes a turn and is
  irritating.
- Numbers over adjectives. "11.3s → 8.4s", not "much faster".

---

## 2. Environment traps

Every one of these cost real time. Check here first.

**Line endings — CHECK, don't trust this list.** Verified 2026-09-24:
`git show HEAD:CLAUDE.md` and `HEAD:src/rebuild-food.js` both have ZERO
CRLFs, so at least two of the five below are LF now. Run
`grep -c $'\r' <file>` before assuming either way. The older note:
Exactly FIVE files were committed as CRLF; everything else is LF:

```
CLAUDE.md   docs/PERF_FRONT_OF_PACK_2026-07-26.md
src/off-lookup.js   src/rebuild-food.js   tests/off-lookup.test.js
```

- Check before committing: `grep -c $'\r' <file>`. A file that comes back 0 is
  LF and must stay LF; the five above must stay CRLF. An editing pass silently
  converted CLAUDE.md to LF once (2026-07-27) — caught before staging and
  restored with `perl -i -pe 's/\r?\n/\r\n/' CLAUDE.md`.
- Still not fixed properly. The fix is `.gitattributes` with `* text=auto
  eol=lf` plus `git add --renormalize .` as its own standalone commit.
- **Corrected 2026-07-27:** this entry used to say the working tree was CRLF
  throughout and that `git status` showed ~133 files modified, so `git add -A`
  was banned. That is no longer true — `git status` is clean apart from real
  edits, and scoped `git add -A <paths>` produced clean diffs all session.

**Claude CAN run git and deploy** (verified 2026-07-27, replacing three
entries that said otherwise). This session ran `git commit`/`merge`/`push`,
`wrangler deploy --env staging` repeatedly and `wrangler deploy` to PROD, with
no `.git/index.lock` and no auth problem — `wrangler whoami` shows an
authenticated OAuth token (account "Ask Samta", `asksamtahelper@gmail.com`)
with `workers:write`. If a future session hits the OLD symptoms, the
environment regressed; don't assume the old warning is accurate without
checking.

**Tests are fast.** The full suite is ~6s on macOS / node 26 (`npx vitest
run`). The old entry claimed ~30s startup, a stalling suite and a required
`npm i @rollup/rollup-linux-x64-gnu` — that was a Linux sandbox with
Windows-installed node_modules, not this machine. Do run the suite more than
once when adding concurrent code: a genuinely flaky test was found on
2026-07-27 only by running it three times.

**No local dev server.** The worker only runs on Cloudflare. Live behaviour is
tested by deploying to staging and messaging the WhatsApp number.

---

## 3. Security — outstanding

**Live secrets in a shared Google Sheet** ("Samta Agent - Tech", in the
`Samta - Whatsapp` Drive folder): Anthropic API key, WhatsApp permanent tokens,
Supabase **service-role** JWTs, Cloudflare API token, Brave keys. The
service-role JWT bypasses row-level security on the production user database.

Should be rotated and moved to `wrangler secret`. Raised 2026-07-26, not yet
actioned.

Also flagged in `docs/CODE_ANALYSIS_2026-07-26.md` §5.1: `APP_SECRET` unset.

---

## 4. Current state

**`main` is deployed to PRODUCTION** (2026-09-14, worker `asksamta-ingredient`,
HEAD `1234727` — the 2026-09-14 test run: a staging reply-logging harness and 12
bug fixes, all verified live, then regression re-run 10/10. Read
`docs/SPEC_BUG_FIXES_2026-09-14.md` and `docs/TEST_PLAN_SCAN.md` before touching
the profile-edit, delete or paste-scan paths. Previously 2026-08-19 / `f854e97`; prod deploys via CI on every push, staging via `npx wrangler
deploy --env staging`). **Migrations 022–027 have all been run in BOTH Supabase
projects** (026/027 run by Parth on 2026-08-17). The 2026-08-19 sessions are
§7m (vocabulary integrity + meat-diet replies) and §7n (cost/UX review fixes,
6a early message, fresh re-scans).

**Read §7i before touching the scan path, claims, or the watchlist's numeric
aliases.** The short version: this was the session where "fixture-tested" and
"actually works on a real product" turned out to be two different claims,
repeatedly. PRs #95–#98, in order:

- **#95 — USDA FoodData Central** as a lookup source, ranked below OFF, reusing
  OFF's strict name gate unchanged.
- **#96 — `cross_contamination:nuts_unspecified`** — an advisory naming no
  specific nut now warns BOTH the peanut and tree-nut allergy groups. Was
  approved and unbuilt for a while; now shipped. (§8's old item 4 — done.)
- **#97 — Claims vs reality** (the pivot's use case #2) plus the E-number
  decoding pass. The big one — see §7i.
- **#98 — Two follow-up fixes** found by testing #97 against real products:
  suppressed the claim on a single-ingredient product ("Sugar" → "high in
  sugar" is true and useless), and added an "as sold" qualifier for
  concentrates (Rooh Afza) rather than a computed dilution guess.

Also live, from the tail end of the previous session (2026-08-09): the
disclosure-mode veg call has a third state. It previously answered
"✅ Vegetarian" for mono- and diglycerides while verdict mode answered ❓ for
the identical tag — same evaluator, two answers, decided by whether the user
had set a diet. §7h covers that session in full.

Before that, `9ba1bd8d` (2026-07-28) carried the diet-question work, PRs #89
and #90 — see §7g, and read it before touching anything diet- or ask-shaped.
The ask-layer rebuild is §7e.

CAUTION carried forward from that deploy: ~3,300 lines across 38 files shipped
after roughly twenty minutes of live testing, during which THREE real bugs
surfaced (§7e). Two were wrong models rather than wrong code, so no test would
have caught them. Treat unreviewed surfaces there as unproven, not proven.

Everything the profile-edit review opened is now closed except the items in
§7b's "still open" list, none of which is a known defect.

The image pipeline was rewritten on 2026-07-26 — see
`docs/CHANGES_IMAGE_PIPELINE_2026-07-26.md` for the full write-up (that doc is
written for someone with no prior context; read it before touching this area).

Headline from that rewrite: 4 Claude calls per scan → 1 or 2. Front-of-pack
11.3s → 8.4s. Back-label 5.8s → 4.8s. Cost $0.0110 → $0.0063.

## 5. Decisions and why

Reasons matter more than the decisions. Don't reverse one without reading why.

**A readable label always outranks a database lookup.** It's the actual
formulation of the actual package in the user's hand. A lookup can return a
different regional variant or a reformulated recipe. Never let a lookup override
ingredients read off the photo.

**Product matching is exact, not best-match** (`productNamesExactlyMatch`).
Brand must agree, every variant word must be present, and significant tokens
must be **equal as a set**. Anish's call, 2026-07-26: "best match on name is not
acceptable."

- Not literal string equality — that would reject "Parle-G Gold" vs "Parle-G
  Gold Biscuits". Equality is over tokens that distinguish products, after
  removing brands, marketing words and category nouns.
- **It produces false negatives on purpose.** A false negative asks the user; a
  false positive gives someone a confident verdict from a different product's
  ingredients. If answer rate is too low, fix name capture or candidate data —
  **do not loosen this back to "one token in common."**
- There's a test recording an accepted false negative so it isn't "fixed" later.

**Verdicts are computed in code, never taken from model prose.**
`evaluateVerdict` + `renderVerdict` from tags. Both image branches now use
structured extraction and generate no prose at all. Historically the code asked
for prose *and* tags, then discarded the prose.

**A profile edit is defined by its OUTCOME, not by which column it wrote**
(2026-07-27, `src/profile-edit.js`). "Unflag peanut" means "peanut is not
restricted when the next scan is evaluated" — deleting a `restricted_ingredients`
row and writing an `allow` override are just the two available mechanisms.
Callers ask for the outcome; `planUnflag`/`planFlag` pick the mechanism and
report back what could NOT be achieved.

- Why it matters: a tag can be a personal rule AND part of the diet template
  (`shellfish` carries `vegetarian`/`vegan`; `milk_solids` carries `vegan`).
  The old code deleted the personal row, wrote no override, and sent "Done —
  shellfish unflagged" while every later scan still hard-failed. Verified,
  not theoretical.
- **Never invent an override for a template rule.** Only a documented
  variance point (`CATEGORIES[overlay].variancePoints`) may be switched off
  that way. Anything else gets an honest "your own rule is gone, but X is
  still flagged because you're set as Vegetarian." Loosening a core rule the
  user never asked to loosen is the worse failure.
- `isRestricted()` deliberately mirrors `evaluateWithProfile`'s own check. If
  those two ever diverge the app starts asserting things its verdicts
  contradict — there's a test pinning them together.

**Never dead-end.** On partial failure, ask for the specific missing thing.
Never state what a photo shows from an assumption — use the extracted `kind`.
This came from a real bug: a back-label photo was told "I can see the front of
the package, send the back label."

**Don't render verdicts from web-search snippets.** Brave returns marketing copy
("plant-based", "allergy-friendly"), not ingredient panels. The extractor
refuses these deliberately. Asking is the honest outcome.

**Be polite to OpenFoodFacts.** It's a free public API and it's flaky (~40% of
individual requests fail). A first version of query-widening fired up to 12
requests per scan; now bounded at 3, retries on the primary query only.

**Don't downscale images.** Considered for speed, rejected: both fine ingredient
text and barcode legibility depend on resolution, and resolution failures are
already the main cause of falling back to lookups.

---

**Halal and non-vegetarian are never OFFERED** (2026-07-27, Anish). This is a
vegetarian app. Removed from every surface that could suggest them: the
`DIET_PICKLIST` rows and its fallback text, `PRIORITY` in ask-queue.js (which
is what stopped a pork/alcohol scan from asking "are you Halal?"), and the
places `prompts.js` let Claude volunteer either — plus an explicit CORE_IDENTITY
rule never to recommend a meat/fish dish or present either as an option.

The MACHINERY stays on purpose, and the distinction matters: not offering
something is not the same as not understanding it. `DIET_PICK_MAP[5]`/`[7]`
still resolve, the parser still recognizes "halal"/"non-veg" typed, the `halal`
CATEGORY and its ROW_ACTIONS still exist, and `profile-view.js` still renders
both labels — a user who already holds one keeps it, sees it stated honestly,
and gets answers judged against it. The prompt says so explicitly, so Claude
doesn't treat an existing halal profile as something to talk the user out of.

Picker ids are NOT renumbered (5 and 7 are simply absent, so the visible ids
run 1,2,3,4,6,8). A row id is the token a tap sends and a `diet_pick` pending
lives 24h — renumbering would have given a user who tapped a list sent before
the deploy a different diet than the one they tapped. The text fallback
switched to NAMES for the same reason it did in the rule picker: gappy numbers
read as a bug, and the typed path already understands every word.

## 6. Open questions — three of these are now MEASURABLE

Migration 022 (2026-08-09) added `barcode_present`, `lookup_source` and
`split_gate` to `scan_history`. The queries are IN that migration file. Most
of what follows stopped being an argument and became a query nobody has run
yet.

**Branch A vs branch B split in production.** Now derivable:
`select input_kind, count(*) from scan_history group by input_kind`. Anish's
position is that branch B (front of pack) dominates, because users photograph
what they see on the shelf without picking the product up. Still unconfirmed,
but no longer needs a log grep.

**OpenFoodFacts coverage on Indian brands.** Still open and it matters —
Parle-G, MDH, Haldiram, Gits are plausibly a large share of scans. Now partly
answerable from `lookup_source`: a high `brave` share IS low OFF coverage.
The first five instrumented scans were 3 brave / 2 label, but they were one
user, one session, and Western products — see §7h.

**Repeat rate across users.** From `scan_history`: how concentrated are scans
across distinct products? Decides whether an ingredient cache is the biggest
remaining win or nearly worthless.

**Do users actually abandon?** The 11.5s wait was assumed intolerable, never
measured. The `events` table could answer it (a scan with no follow-up).

**How often does the split gate open?** New, and it decides whether the
splitter is trustworthy. `clean` means the cheap path held. The DISTRIBUTION
of the other reasons is the signal, not the rate: one recurring reason is a
bug with a name; reasons spread evenly mean the approach does not hold on
real labels.

**`disclosure_only` share of scans.** Proposed six times now, still never run.
It is one query and it says what fraction of users never set a diet — which
is the fraction for whom the disclosure path IS the product.

---

## 7. Known issues

**Vision cannot read barcodes.** The same 88 Acres barcode read three different
ways across three scans (`100351107979`, `10035110079`, `100351107379`). The
checksum rejects the bad ones so nothing wrong reaches a user, but we
effectively never get a usable barcode. This also means recording barcodes in
`scan_history` currently yields nothing.

**Product names read inconsistently.** One cookie packet came back as "Glucoe
Cook Cookies", "Glucose cook (cookies)", and "G Gluco Cook". Harmless for
verdicts; breaks any name-keyed cache into fragments.

**`variant` is sometimes empty** on products that have one, which weakens the
variant gate (set equality still applies).

**Prompt cache has two prefixes now** — one with tool definitions, one without.
Any schema change forces a fresh `cache_w` at 2× rate. At low traffic the 1h TTL
may expire between users.

---

## 7b. Profile-edit surface

`src/profile-edit.js` owns the writes. **A rule is a tag OR a whole
category** — `'egg'` vs `'category:gluten_free'`. Category rules live in
`confirmed_profiles`, the same field the category ask writes when a user
TAPS the same thing, so typed and tapped land in one state. Use
`planAddRules`/`planUnflag`; they dispatch on the prefix.

**A declared allergy is stored as the CATEGORY, never the bare tag**
(Anish's call, 2026-07-27). `peanut`/`tree_nut`/`sesame`/`soy`/`shellfish`
are each a tag id AND a category id, and only the category carries the
matching `cross_contamination:*` tag. Storing the tag meant
"may contain peanuts" returned **safe** for a declared peanut allergy while
the tapped path returned not_safe — a false negative on an allergen.
`promoteToCategoryRule` applies this centrally in `planAddRules`, so the
dictionary clause, the Haiku single-tag fallback and the diet ask all agree.
`canUnflag`/`planUnflag` recognise the tag WORD ("remove peanut") and clear
the category.

- `gluten`/`dairy` are the other direction: category-only, no tag can express
  them, resolved via `CATEGORY_ALIASES` in watchlist.js.
- **`findCategoryByAlias` is EXACT-match; `findTagByAlias` is fuzzy
  containment.** That asymmetry is a bug generator: any phrasing that isn't a
  verbatim alias sails past the category and lands on a narrow tag.
  `categoryMentionedForTag(text, tag)` (watchlist.js) is the one correction —
  widen to the category when the user's words name it AND the resolved tag is
  inside it. Both halves are required. Applied at all four resolvers
  (`resolveRestrictionTerm`, `resolveClauseTerm`, the Haiku edit path, the
  residue resolver); found live 2026-07-27 when "I'm sensitive to dairy"
  flagged `whey_casein` alone and left ghee/paneer/milk-solids/lactose SAFE.
  **FLAG direction only** — widening a flag errs safe, widening an unflag
  strips protection the user didn't ask to remove.
- **`lactose` is NOT a category** — it's a tag inside `dairy_free`, and stays
  narrow on purpose. That distinction is exactly what the category ask's
  "Lactose-free (certified dairy OK)" row exists for.

**Egg is its own CATEGORY** (2026-07-27), `extends: ['eggless']` so its
trigger set stays derived rather than hand-copied. `cross_contamination:egg`
always existed but hung off `eggless` alone, so a VEGAN was protected from
"may contain egg" while someone who had explicitly declared an egg allergy got
**safe** — the declared-allergy path was the unprotected one. Egg is in
`ALLERGY_ONLY_CATEGORIES` now, so `promoteToCategoryRule` stores it as the
category like peanut/sesame. Deliberately NOT in `PRIORITY` (ask-queue.js):
`eggless` already owns the egg-triggered ask, and a second category on the same
discriminator would compete with it. Existing users need migration 018.

**Permission is enforced at READ time**, in `effectiveRestrictions` — an
`allow` override the user isn't entitled to hold is dropped when the profile
resolves, not merely refused when written. Enforcing it only on write let an
override outlive the overlay that authorized it (BAPS allows onion → switches
to Jain → onion kept passing, unremovable because no picker listed it).
`canUnflag` lives in `profiles.js` for this reason and is re-exported from
`profile-edit.js`; do not add a second copy.

**Every writer now goes through `profile-edit.js`** (completed 2026-07-27).
The last five were the category ask, `resolveVariancePick`,
`resolveJainCustomizePick`, the Customize Flow reply and `resolveResetConfirm`.
Two functions absorbed them:

- `planVariance(user, { allow, avoid }, source)` — the overlay pickers.
  Override-ONLY: these tags belong to the template, and the sanctioned way to
  switch a template rule off is the `allow` override, never a personal
  `restricted_ingredients` entry (which is what `planFlag` would add if a
  caller reached for it to mean "go back to avoiding"). Takes the FULL picture,
  not a delta, because a checkbox submission is one. It applies `canUnflag`,
  which none of the three hand-rolled versions did — so a pending armed under
  BAPS and answered after switching to Jain is now refused at write instead of
  stored and silently dropped at read. There is a test for exactly that.
- `planResetRules(user)` — the wipe. It lives here because this module owns the
  list of what a personal rule consists OF: keeping that list in the handler is
  why `rule_added_at` was missed the day it was added, which would have left
  stale dates for first-added-wins to resurrect onto a re-added rule.

**Every profile edit logs one row PER RULE** (`edit-events.js`, migration
019): `journey='profile_edit'`, `edit_action` (flagged/unflagged/still_flagged/
refused/untrackable/already_active), `edit_rule`, `edit_source`. Rationale: the
only bug family this area has is "a term silently disappears", and `track()`
records the outcome NAME only, so not one of the four instances found so far
would have shown up in `events` — each was caught by a human reading a reply,
days late. Two views ship with it: `untrackable_terms` (which foods do users
name that we can't track — picks the next watchlist addition by evidence) and
`profile_edit_outcomes` (per entry point, how much of what users say we
actually apply).

`untrackable` rows are the ONLY place a fragment of a user's own message
reaches Supabase, and they are the point of the metric — you cannot fix
coverage for a word you never see. `sanitizeTerm` whitelists it first:
lowercase, ≤40 chars, letters/spaces/hyphens, ≤3 words, else the literal
`(other)`. A whitelist because a blacklist's failure mode is that the one
thing it didn't anticipate is the thing worth not storing.

**parseProfileEdit returns ONE shape**, always:
`{ flag, unflag, refused, unresolved, reason }` — arrays always present, or
`null` on API failure. It used to return four shapes and every caller wrote
`parsed.tags || [tag]`; that is *how* terms kept being silently dropped, since
each new sentence shape landed in a bucket the caller hadn't destructured.
`isActionableEdit()` decides whether to reply at all. Do not add a fifth field
that a caller can forget.

**`shouldTryProfileEdit()` (edit-parser.js) is the gate**, not a decision. A
false positive costs one Haiku call that comes back "not an edit" and falls
through harmlessly; a false NEGATIVE is a silent no-op on safety input. Bias
it toward firing. It covers indirect phrasing ("I'm sensitive to dairy", "we
avoid gelatin", "my son cannot have nuts", "dairy makes me sick") that the old
verb-only regex missed entirely, and skips anything ending in `?`.

**One message = one diet statement + whatever else it carried.** The diet
parser only sees diet words and "allergic to X"; an unflag ("I'm vegan now,
remove peanut") or an indirect flag ("…and sesame makes me sick") is invisible
to it. `applyDietStatement` (pending-registry.js) applies the diet and then —
only when the diet parser consumed no restriction clause of its own — hands the
same text to `applyConversationalEdit`. Both the spontaneous path
(`handleCommand`) and the diet-SWITCH confirmation's "Yes" go through it;
fixing only the first (2026-07-27 morning) left the switch replaying the stored
text through `resolveDietPickFreeText` alone and dropping the edit a second
time, one round trip later. `resolveDietPickFreeText` now `Object.assign`s its
write into the in-memory user, because the edit parser runs against that object
immediately afterwards and must judge "still flagged?" against the NEW diet.

`commands.js` now has a test file (`tests/commands-profile-edit.test.js`) —
it had none, which is why the caller could throw half a message away while
every parser unit test passed.

Still open, roughly by severity:

1. `seafood` is deliberately unresolved — it spans fish AND shellfish, so it's
   ambiguous between two tags, same treatment as "nuts" (peanut vs tree_nut).
2. A fish allergy isn't counted by `hasConfirmedAllergy`: fish_derivatives'
   categories are vegetarian/vegan, and there's no `fish` CATEGORY entry.
   Giving fish its own category is the content-team-shaped follow-up — and
   unlike egg (fixed 2026-07-27, below) there is no `cross_contamination:fish`
   TAG either, so it's real content work, not a rewiring.
3. ~~A typed single-term category REMOVAL still goes to Haiku~~ — FIXED
   2026-07-27. `tryUnflagClause` takes one term as readily as several, so
   "remove gluten" resolves from the dictionary and never reaches a parser
   that cannot express the word. It used to come back REFUSED for `wheat`.
4. ~~`customizedCount` is DEAD code~~ — REMOVED 2026-07-27 from `profiles.js`
   and all three `evaluateWithProfile` return shapes. `tests/verdict.test.js`'s
   regression test still passes the field in and asserts it is never rendered,
   which is still worth keeping. `CACHE_SCHEMA_VERSION` deliberately NOT bumped
   — the field was unread, so a stale cached verdict carrying it is not
   misread.

## 7c. Rule REMOVAL surface (rebuilt 2026-07-27)

The engine was always fine — `planUnflag` takes a list and reports outcomes
per rule. Everything wrong here was presentation, so this is a UI rebuild on
an unchanged model.

**Row numbers are gone.** A picker row's `id` IS the rule id
(`peanut`, `category:gluten_free`), and a list tap sends the row id back as
text — so tap and typed name are the same token and `resolveRuleRemovePick`
does membership, not index arithmetic. What the digit parse cost us: row 10
was unreachable (`/^[1-9]$/`), a typo landed on a DIFFERENT rule, a typed
ingredient NAME — the most natural reply to "which one?" — fell through to the
food journey, and worst, a bare digit sent for any unrelated reason could
resolve against an armed picker and silently remove a safety rule.
`matchRuleReply` refuses an AMBIGUOUS typed name rather than guessing.

**The loop stays; its exit got cheaper.** Anish built the auto-re-offer
deliberately (a Yes/No gate between removals was annoying) on the premise that
silence ends it. Silence was NOT free: `rule_remove_pick` sits in
`EARLY_NEEDS`, so a stale one outranked every other handler. The UNPROMPTED
picker now carries `auto: true` and expires in **5 min** vs 30 for one the
user opened, and carries a `Done ✅` row. It also refuses to overwrite a
pending it doesn't own — the offer used to discard an in-flight city/food ask.

**Undo, not a confirm step.** Removal stays instant (the tap IS the deliberate
act — live feedback, twice). The confirmation the app already sends now
carries an `Undo` button; payload per-removal in Supabase (`rule_undos`,
migration 026, button id `rule_undo:<undoId>`, 15 min), NOT in
`pending_action`, because the "remove another" picker owns that field and
would always win. It left KV on 2026-08-18 for the same two live bugs as
`why` (PLAN_KV_STALE_READ_FIXES_2026-08-17.md): KV's ~60s edge-cache lag made
a fast tap say "nothing to undo", and one shared slot per phone meant the
LAST removal won, so an older Undo button undid the newer unrelated removal.
Undo routes variance points through `planVariance.avoid`
(dropping the `allow` override) and everything else through `planAddRules` —
using the latter for both would give a variance point a personal
`restricted_ingredients` entry it never had. Note it restores a declared
allergy as its CATEGORY (`promoteToCategoryRule`), i.e. slightly stricter than
whatever shape it was in; on a safety rule that is the right way to round.

**Bulk clear without a taxonomy.** Splitting the profile into allergy vs
ingredient sections with three edit buttons was CONSIDERED AND REJECTED
(2026-07-27): peanut/sesame/soy/tree_nut/shellfish are each a tag id AND a
category id, so "is peanut an allergy or an ingredient?" has no user-facing
answer and picking wrong is a dead end. The combined profile list stayed for
the same reason a split was reverted on 2026-07-26 — two headings read as two
competing kinds of thing. Instead the bulk path is a ROW inside the picker
already being sent (`__clear_allergies__`, shown at 3+ allergy rules), plus
the typed "clear all my allergies". Rows are cheap; messages are expensive.
That row is the ONE place a confirmation survives: it is several rules at
once, and clearing an allergy stored as a category also drops its
`cross_contamination` coverage — invisible in the rule's name, so it is said
out loud.

**The picker no longer offers what it cannot deliver.** Rows dry-run
`planUnflag` and carry the caveat as a row description ("Also part of your
Vegetarian profile — I'd still flag it"). A vegetarian tapping "Shellfish" used
to get told, after the fact, that the rule stays. Also: the 10-row cap is now
handled in the builder (truncates BOTH rows and `choices`, and says "Showing 9
of 11") — `sendList` used to slice silently while the text fallback listed all
of them.

**Four live bugs found on staging, 2026-07-27 (Parth), all now fixed:**

1. **One list, not two.** "Change my allergies" opened an ALLERGY-TIER-ONLY
   picker under a body promising "allergy/ingredient" — so a Jain user's
   potato/honey/root-veg rules were absent from the one screen that exists to
   change them. `buildAllergyRemovePicker`/`presentAllergyRemovePicker` are
   DELETED; every entry point opens `buildRemovableRulesPicker`. `allergyRules`
   survives as the set the typed "clear all my allergies" acts on.
2. **"Change my restrictions" was a dead end** — matched nothing, fell to
   Claude's canned "say my profile or change my diet" line. `restrictions?`
   and `ingredients?` added to `RE_ALLERGY_REMOVE_BARE`.
3. **`stillFlagged` was lying, and had been all along** — the row descriptions
   just surfaced it before the tap instead of after. Two defects: (a) the
   category branch treated ANY surviving trigger as "still flagged", and
   trigger sets overlap for unrelated reasons — `gluten_free` carries
   `hing_compounded`, so a Jain user removing "Gluten-free" was told it was
   "part of your Jain profile". Jain restricts hing, not gluten. Now tested
   against the category's DISCRIMINATORS. (b) `restrictionHolding` returns the
   raw tag id for a personal rule, producing "part of your whey_casein
   profile". Humanized, and the copy is "your X rules" everywhere now, since
   the holder is sometimes a diet and sometimes just another rule.
4. **Mixed dates are data vintage, not a code bug.** `rule_added_at` only
   started being written when the last hand-rolled `confirmed_profiles`
   writers moved to `planConfirmCategory` (commit 4e6a27a, same day), so
   anything confirmed before that has no date and never can — the column it
   would come from doesn't exist. Dates are ALL-OR-NOTHING now: one undated
   rule suppresses the column for the whole list. Inventing a date for when a
   user set a safety rule was not an option.

Also: `removableRules` returns CATEGORIES FIRST. With tags first, a Jain user's
six variance points pushed Peanut/Soy/Egg past the 10-row cap — hiding the
rules people most want to manage behind potato and yeast. And the picker's
bulk row is scoped to the list it sits in ("Clear all of these"), not to an
invisible allergy subset of it.

**Still open:** the real fix for 3+ rules is a hosted multi-select form opened
from a link (WhatsApp in-app browser) — the worker can serve it itself, no Meta
Flow asset and no business verification, which Flows would need and the
business does not have. Deferred, not rejected; still the plan as of
2026-07-28 (Parth confirmed: external form, not a Flow). `flows/customize.json`
and `flow-customize.js` are consequently DEAD WEIGHT — built, wired, never
switched on, and now superseded. Delete them when the hosted form lands.

`resolveJainCustomizePick` no longer uses digit replies (2026-07-27 numbers
purge, §7e) — it matches names via `matchVarianceReply`.


## 7d. The prompt never carried the user's allergies (fixed 2026-07-27)

Found on PROD by Parth: a Jain user with NO allergies asked "can I eat peanut
butter" and got "✋ NOT SAFE — your profile shows a peanut allergy". Nothing in
the prompt mentioned peanut. `buildSystemPrompt` sent the profile as ONE
summary line (`Dietary profile: Vegetarian, Jain`) and Claude filled the
silence with a plausible-sounding rule the user did not have.

The same gap ran the other way and that direction is worse: a user who HAD
declared a peanut allergy got a JAIN/BAPS RESTRICTIONS block saying "for a
text-only question, answer using **exactly this list**" — and that list is the
overlay's tags only. The prompt was actively steering a text answer AWAY from
a declared allergen, against the zero-false-negative stance (P1-82). Label
scans were always fine: those are code-computed by `evaluateVerdict`. It was
only the text path, which is exactly where "can I eat X" lands.

Fix: `buildPersonalRulesNote` (utils.js) emits the user's own allergy and
ingredient rules with their trigger tags, for EVERY user, built from
`effectiveRestrictions` — the same source `evaluateVerdict` uses, so a text
answer and a scan cannot disagree. Three things matter about it:

- **The empty case is stated out loud** ("none declared … never invent one").
  Silence is what got filled in with an invented allergy; omitting the block
  when there are no rules would have left the original bug in place.
- **It sits BEFORE the overlay note**, which now refers to it rather than
  claiming to be the whole profile.
- **Diet identities are skipped** (vegetarian/vegan/eggless and the overlay
  itself). They're already in the profile label and the shared static block,
  and repeating their full trigger lists per message would cost tokens on the
  one uncached part of the prompt and drown the actual allergy.

An entitled 'allow' removes the tag from this block too, so a customized
ingredient can't be re-asserted at Claude after the user turned it off.

## 7e. The ask layer (rebuilt 2026-07-27/28)

The engine that asks users to customize their profile as they scan. Read this
before touching `next-ask.js`, `ask-ledger.js`, `rule-add.js` or verdict copy.

**One pure function decides the ask.** `nextAsk()` (`next-ask.js`) returns a
descriptor or null; the caller sends, persists and logs. Precedence: diet >
variance > add-loop > category, never two in one turn. It was extracted
because the precedence existed ONLY as statement order between three
`await send...` calls in `rebuild-food.js` — no test could reach it, which is
how a duplicate ask survived a month. Add new asks HERE, not at the call site.

**The ask rides the verdict's own message.** One notification, not two,
falling back to two sends when the merged body would exceed 1024 chars.

**`ask_state` (migration 020) is the one suppression record.** Backoff is
measured in APPEARANCES, not days — `flag_hits` already counts exactly that,
and time can't tell apart someone who buys peanut products weekly from someone
who hit one by accident. Ignored → re-ask after +3 appearances, then +8, then
retired. Two soft "not right now" replies retire it SOONER than ignoring does,
because a soft no is an active answer. Any negative answer arms a 2-scan
global cooldown on OPENING asks; follow-ups inside an engaged exchange are
exempt and cheap.

- **`ask_state` is ALWAYS written on its own** (`saveLedger`). `updateUser`
  PATCHes every field in one request, so bundling it meant a missing column
  failed the profile write it rode along with — tapping "Peanut allergy"
  would silently not store the allergy. Ask bookkeeping must never be able to
  fail a real write. Do not re-bundle it.
- **`declined_asks` is still dual-written** and folded in at read time
  (`withLegacyDeclines`). Dropping the column needs its own migration once the
  ledger has filled in.

**'accepted' is terminal — so it is WRONG for a tool.** Recording the add
loop's success as 'accepted' switched the loop off permanently after one use
(found live). A question is answered forever; a tool should stay available.
Use `resetAsk` for tools, `recordOutcome` for questions.

**NEVER number a user-facing option list.** A row id IS the option's name, so
a tap and a typed name resolve through one path — membership, not index
arithmetic. Digits are still ACCEPTED by every resolver purely so pickers sent
before 2026-07-27 resolve until they expire (7 days for `city_pick`, the
longest). See CLAUDE.md for the full rule.

**Widening is FLAG-DIRECTION ONLY.** `promoteToCategoryRule` widens a tag to
its category in two cases: tag-id-equals-category-id (peanut, sesame, …), and
a tag whose ONLY category is allergy-tier (`wheat` → `gluten_free`, added
2026-07-28 after "shouldn't wheat be flagged as gluten?" — bare `wheat` left
barley and rye unprotected). Guards: exactly one category, and ALLERGY_ONLY —
without the second, `onion` (`['jain','baps']`) would widen one flag into a
religious overlay the user never claimed. It is called from `planAddRules` and
nowhere else, which is what makes it safe. Widening an UNFLAG would strip
protection nobody asked to remove.

**Verdict copy.** "🔍 Checked as: Vegetarian · no peanut" states the profile on
every verdict, including disclosure mode ("no diet set yet"). Rationale: a
wrong profile is otherwise invisible — it silently produces wrong answers and
the user blames the app. This matters MORE as customizing gets faster, since
the same speed fills a wrong profile in too. Identity-vs-avoidance is decided
once, in `profileParts` (`profiles.js`), because only that layer knows who put
a restriction there; deriving it from label text downstream is how you get
"_Not suitable for your garlic diet_" (a real bug, 2026-07-27).

**Three bugs found live in ~20 minutes, all wrong MODELS not wrong code:**
accepted-retires-a-tool; wheat flagged narrowly; the typed CTA firing beside a
button ask (tag-scoped suppression was tried first and still read as two
competing instructions — ANY ask now suppresses it outright).

**Disproved:** MEMORY's warning against renumbering the diet picklist did NOT
apply to moving its ids to NAMES — that warning is about remapping which diet
a number means. Names remap nothing, `DIET_PICK_MAP` is untouched, and a stale
"1" still resolves to Vegetarian. Verified all six titles parse to the same
diet their digit produced before making the change.

**Also disproved:** the `!user.overlay_strictness` gate on the prose verdict
guards claimed "the hasSafeVerdict block below covers set users". No such
block exists anywhere in the file — it was deleted at some point and the gate
outlived it, so any user carrying a stale `overlay_strictness` got NO ✅→✋
upgrade at all. Un-gated 2026-07-27. **Nobody has measured how many users
that was.**

**What the app understands is narrower than what people say.** Three of the
live bugs came from typing something natural: "fasting menu" hit Claude's
improvised sub-menu because only "pachkhan" reached the real one. The other
entry points ("change my diet", "my scans", "kitchen report") have NOT been
audited for the same gap.

## 7f. The tradition ask (shipped 2026-07-28)

`tradition-ask.js`. Replaces the worst ask the product had: the category ask
raised `baps` off a SINGLE onion/garlic hit and guessed one tradition outright
("Are you Swaminarayan?"). Onion is in a huge share of Indian packaged food,
so it asked nearly every new user about their religion off a snack label.
jain/baps are out of `ask-queue`'s PRIORITY; the CATEGORIES entries, their
rules and every existing profile are untouched.

**Two rules that decided the whole design:**

1. **Never guess which tradition.** Jain and Swaminarayan share the
   onion/garlic rule and differ on nearly everything else — BAPS eat potato
   and root veg freely — so label contents genuinely cannot tell them apart.
   Both are offered as buttons; the user picks. A menu is also far less
   presumptuous than guessing at someone's identity.
2. **The product tells you NOTHING about the person.** A samosa mix has onion,
   garlic and potato, and a Jain, a Swaminarayan and someone with no rules at
   all all scan the same packet. The label trigger is therefore a VOLUME
   CONTROL, not evidence — it decides how often we ask, never how confident we
   are. Real evidence is what the user DOES.

**Three entry points, one ask.** (1) they flag onion/garlic/potato through the
add loop — strongest, nothing inferred; (2) they type it ("I don't eat
potato"); (3) a scan matches onion + garlic + (potato/root veg/ginger) — the
backup, and the only one competing for the per-scan slot.

**mushroom and honey are deliberately NOT triggers.** "I don't eat mushroom"
is usually a dislike; "I don't eat honey" is usually vegan. Answering "are you
Jain?" to either is a non-sequitur.

**Ginger counts in any form, read off the ingredient NAME, not a tag.** Dried
ginger is PERMITTED (Parth, 2026-07-28) and therefore untagged — `sunth` came
out of `other_root_veg`'s aliases, where it had been flagging permitted food.
A broad `ginger` alias would risk shadowing `ginger root`, which IS
restricted, since alias lookup is fuzzy containment. Keeping the hint in a
regex over names keeps it completely separate from the rule: ginger nudges
toward asking a question, never toward flagging food.

**`leafy_veg` is the first OPT-IN tag.** `category: []` is what makes it
opt-in — every restriction derives from a category's trigger set, so a tag in
no category can never be auto-flagged. `optIn: ['jain']` then keeps it out of
everyone else's add-loop offer (spinach and coriander are in a huge share of
products). Offered once, right after someone picks Jain. The watchlist shape
test allows an empty category ONLY when `optIn` is present.

**Final ask precedence** (next-ask.js): diet > variance > **add-loop** >
allergy > tradition > lifestyle.

The add-loop sitting above the allergy ask was a CHANGE from the agreed plan,
made because the tests showed the plan was wrong: the loop OFFERS the allergen
too, alongside everything else on the label, so it serves the same safety
purpose while resolving more per exchange — and flagging an allium through it
is what reaches the tradition question by the strong path. Allergies still
outrank tradition, which was the point of that ordering.

**Bump CACHE_SCHEMA_VERSION whenever a change alters what a verdict SAYS.**
Missed on the first tradition-ask deploy and caught by asking "what did this
break": the sunth removal and the new `profileParts` field both change
rendered output, so v4 entries would have served pre-fix behaviour for the
full 90-day TTL. Now v5.

**Open:** Swaminarayan extras (Parth sending). And users who declined the OLD
"Are you Swaminarayan?" ask carry `jain`/`baps` in `declined_asks` — whether
`withLegacyDeclines` should let that suppress the NEW, differently-worded ask
has NOT been decided or checked.

## 7g. The diet question (2026-07-28) — PRs #89 + #90, both shipped

Two bugs and three new surfaces, all from one thread: "is the disclosure path
worth it?" It is — it is the zero-setup first answer, it stops a DB default
becoming a claim, and `isDisclosure` is the trigger for the only profiling ask
there is. What was broken was its EXIT.

**BUG 1 (#89): `base_diet`'s DB default was being stated as the user's own
diet.** It defaults to `vegetarian` for every user, picked or not. The moment
ANY other confirmation landed — one tapped allergy — `hasConfirmation` opened,
the default expanded into real restrictions, and `profileParts` labelled them
an IDENTITY. So someone who had never mentioned a diet was told "_Suitable for
your Vegetarian diet_", "Checked as: Vegetarian · no peanut", and "Diet:
Vegetarian" in the profile view.

Both obvious fixes were run against the REAL renderer first and both are
wrong: `identity` claims the diet, `avoid` renders "_You avoid vegetarian_" /
"no vegetarian". Hence a THIRD kind, `default` — phrased as a fact about the
food (`_Not vegetarian_`), which is disclosure mode's existing wording, plus
"(assumed)" in the receipt line. **The restrictions are deliberately
untouched**: dropping the unearned vegetarian rules would flip a live user's
gelatin verdict ❌→✅, a safety regression, not a fix. `hasConfirmedDiet()`
(profiles.js) is the one predicate for "did they actually tell us"; it is the
gate every new surface below uses.

**STILL OPEN:** separating "picked vegetarian" from "never asked" in the RULES
(not just the copy) needs a `base_diet_confirmed_at` column. Not done.

**BUG 2 (#90): the typed "change my diet" CTA was gated on `!profileLabel`.**
False for anyone carrying a flagged allergy — so the exact population with a
profile but no diet got NO diet affordance on any surface. Same root cause as
bug 1: the code kept treating "has a profile" as "has a diet".

**ONE KEY FOR THE WHOLE DIET QUESTION (`DIET_ASK_KEY`).** It was the last ask
still on a one-shot marker: `diet_ask_sent_at` was set whether or not the user
answered, so a picklist IGNORED on someone's second-ever message ended the most
valuable question in the product forever. Now on the ledger, clock = total
scans (it has no subject tag), giving scan 1 → ~4 → ~12 → retired. Four
surfaces share that ONE key — scan-1 picklist, re-ask, the allergy chain, the
button — because three surfaces with three budgets is how someone gets asked on
five scans running. `loadLedger()` is now the only way to read a ledger; a
caller that forgot the new legacy fold would re-ask every existing user at once
on deploy, so composing the folds by hand is no longer possible.

- **"Skip for now" records `soft`, NOT `declined`.** Declined is terminal; the
  row says "for now" and means it. Two skips still retire it.
- **`accepted` is gated on a REAL diet** on the free-text path, which also
  accepts allergy-only replies — recording those would retire the diet ask for
  someone who never gave a diet.
- **BEHAVIOUR REVERSED:** `stopAsking()` now silences the diet ask too. It was
  explicitly carved out, with a test documenting that as deliberate. Nothing
  calls `stopAsking` in `src` today.

**The best moment to ask is right after a tap, not on arrival.** The chained
picker rides the confirmation of a POSITIVE allergy answer — the ledger already
treats a follow-up inside an engaged exchange as cheap. Never after a "no":
following a decline with a bigger question is bait-and-switch. Tradition ask
still wins its own trigger (it returns early when it fires).

**`diet-counterfactual.js` extends §7f's rule to a second module.** It runs the
real evaluator against the five OFFERED diets, subtracts what the user's own
rules already catch, and names the INGREDIENT — never a diet, never a
tradition. "If you were Jain this would be ❌" was rejected outright: it names
an identity off a snack label and raises an alarm about food that is fine for
the reader. The label decides WHETHER to speak, never WHO the user is. The
subtraction is what keeps it honest — someone already protected from gelatin is
not "missing" gelatin.

**UNMEASURED, and it matters:**
- What share of scans are `disclosure_only`. `scan_history` has logged it all
  along; the query has been proposed four times and never run. It is the
  baseline for whether ANY of this worked.
- How often the counterfactual actually speaks. If most Indian packaged labels
  produce a gap (onion and dairy are everywhere), it will read as repetitive —
  fix is its own appearance clock, but only worth doing against real labels.
- #89's RE-ASK schedule has never run end to end on staging. Only the bug-1
  wording was checked live.

**FOUR MORE BUGS, all found by LIVE testing, none catchable by unit tests —
every one was correct logic wired to the wrong input:**

1. **The diet clock froze.** `recordScan` only ticked on new evidence, and
   three cache hits left the counter at 1 across six scans. That exclusion is
   right for appearance-based asks (it stops re-scanning one packet to
   fast-forward a peanut backoff) and wrong for the diet ask, which is not
   evidence-driven — a re-scan is still a use, and nobody games their way
   toward BEING ASKED something. Two clocks now: `scans` (evidence) and
   `all_scans` via `dietClock()` (diet only).
2. **The ask became unreachable the moment anyone configured anything.** Step
   1 of next-ask is gated on `isDisclosure`, and flagging ANY rule ends
   disclosure mode. A second rung now runs LAST, gated on `hasConfirmedDiet`
   — last on purpose, so it never preempts an allergy ask for a user who
   already carries rules.
3. **The chained ask almost never fired.** Skipping the scan-1 picklist arms a
   3-appearance backoff, which then blocked the question at the single most
   engaged moment there is. `canAsk({ followUp: true })` skips the cooldown
   AND the gap — both exist to space out INTERRUPTIONS — while retirement and
   the `shown` count still cap the total.
4. **The add loop's "Done" led nowhere.** Two or more flaggable ingredients
   routes to the loop rather than the category ask, so Done is the common
   exit, and the chain was only on the "ran out of rows" branch.

**THE LESSON, stated plainly because it recurred FIVE times in one day:**
`profile.hasProfile` is not `hasConfirmedDiet(user)`. Flagging one allergy
gives a user a profile while they have still told us nothing about their diet.
Every surface that conflated the two got it wrong the same way — the verdict
copy, the profile view, the typed CTA, the receipt line on prepared food and
"why", and the ask gate. When touching anything diet-shaped, ask which of the
two you actually mean.

**Verdict copy streamlined the same day** (from a live ✅ cheese scan carrying
six blocks, two of them duplicates): "Also found" stands down when an ask
names the same things; sub-ingredient glosses are dropped from notable names
but SHORT aliases kept ("wheat (maida)" survives, a test caught the
over-trim); the calm allergy line is retired (the prominent ⚠️ one is
untouched and still P1-29b non-negotiable); ANY ask suppresses the typed diet
CTA; and the verdict's "⚠️ I also found" stands down for an ask that
enumerates a superset — the add loop only, since a category ask's two rows
don't replace the list (the 2026-07-27 call, upheld by four tests that
blocked the broader version).

**Deliberately not done:** the typed path ("I don't eat potato") does not chain
to the picker; only the two tapped paths do. Prepared-food scans still carry
NO diet affordance at all — no button, no CTA — so a user who mostly photos
cooked food is never offered a diet on that path. The receipt line also reads
"🔍 Checked as:" in the main verdict and "checked against:" on prepared
food/"why" — a real inconsistency, left alone as a shape change needing
sign-off.

## 7h. The scan path, and what instrumentation cost us to learn (2026-08-09)

**The lesson, stated plainly: a day of fixture-based testing established less
than five instrumented rows did.**

PR #91 shipped a local ingredient splitter with 50 tests, built against three
verbatim live OpenFoodFacts records (Oreo `044000032029`, Nutella
`3017620422003` in FR and EN). Every claim about it was true. It was also
nearly irrelevant, because those records were fetched BY UPC DIRECTLY, and the
pipeline almost never gets there. PR #92 shipped instrumentation the same day;
the first five real scans all carried `lookup_source='brave'` and
`split_gate=null`. The splitter had never executed in production.

The cause was one gate. `productNamesExactlyMatch` compares the DISTINGUISHING
tokens of both names as SETS and requires equality:

```
package front  Skittles Original Fruity Candy   -> {fruity, candy}
OFF listing    Original fruity candy ounce
               party size  (brands: Skittles)   -> {fruity, candy, ounce, party}
```

Brand matched exactly. Every word on the package appeared in the listing. It
failed on `ounce` and `party` — words no package front prints. `size` was
already in `GENERIC_NAME_TOKENS`; those two were not. That is a CLASS of OFF
title ("family pack", "value pack", "sharing", "12 ounce"), and every instance
cost a Brave call, discarded the structured label, and skipped the splitter.
`PACK_FORMAT_TOKENS` (PR #93) strips them from both sides.

**Three things about that gate that must not be undone:**

1. **The comparison stays SYMMETRIC.** Accepting when our tokens are a SUBSET
   of OFF's is the 88 Acres bug rebuilt: `{seed}` is a subset of
   `{seed, oat}`, so Seed Bar would match Seed + Oat Bar. There is a test
   pinning that rejection.
2. **`variety`/`assorted` are NOT packaging.** A variety pack has genuinely
   different ingredients — the exact thing the gate protects.
3. **Category nouns stay significant, and this costs us.** "Lays Classic"
   does NOT match "Classic Potato Chips Party Size" because `potato` remains
   distinguishing. Stripping it would let a corn product's label render as a
   potato product's. The miss costs a Brave call; the alternative costs a
   wrong verdict on a corn allergy. Pinned by a test as an ACCEPTED miss so
   the next person sees it was a decision, not an oversight.

**On the splitter itself.** It finds top-level boundaries only and does not
parse nesting, because containment matching already handles nesting.
`verifySplitPreservesTags` is an OUTCOME check, not a rules check: every
watchlist tag findable in the raw label must survive into some item, which
catches split bugs no rule anticipated. `usable: false` returns no items AND
says so — an empty ingredient list reaching `evaluateVerdict` reads as ✅.

`MAX_ITEM_LEN` is 300 and MEASURED. It was a guess of 120 whose comment
claimed "~110 chars"; the real Oreo flour group is 133, so the cap shredded
the fixture. A test pins 133 so a future tightening fails loudly.

**The footnote tier.** 14 dye/seed-oil tags, `category: []`. That empty array,
not the tier name, is the safety guarantee — restrictions derive
`violatingTags` from `category`, so a footnote tag can never produce ❌ or ❓.
There is NO `seed_oil_soybean` tag: containment means "soybean oil" already
resolves to the `soy` ALLERGY tag and must keep doing so. `palm_oil` is
ungrouped because it is a fruit oil, not a seed oil.

**Where staging actually is.** The WhatsApp webhook points at the STAGING
worker, confirmed by tail on 2026-08-09. Messaging the number tests staging,
not prod. `wrangler tail` kept exiting after ~15s during that session and was
the wrong tool anyway — the decisive check was one SQL query against
`scan_history`, and it should have been the first thing tried, not the fourth.

---

## 7i. Claims vs reality, weak-source capping, and E-numbers made robust (2026-08-10)

**The pivot, briefly, for context.** The product is three use cases: (1) hidden
non-veg / label literacy — the existing verdict engine, already built; (2)
claims vs reality — sugar/refined-carbs/sodium/marketing buzzwords, the
retention hook, built THIS session; (3) uncertainty resolution — photo
fallback + write-back cache, half built (the barcode-ask half; the write-back
product-store half is still §8 item 2, blocked on traffic data). Plus swaps as
the action, diet as a lens never the pitch, four verdict tiers, no 0–100
score. The message-layout redesign, parked here as of 2026-08-09, was
reopened by Parth on 2026-08-15 — see `docs/INGREDIENT_ENGINE_SPEC.md`,
which is now the live spec for the verdict message and the panel work.

**The session's actual lesson, again, harder than §7h's version:** every
single fix below was found by testing against something REAL — a real
product, a real regex input, a real API response — not by reasoning about the
code. Fixture tests all passed the whole time. Three separate regex/logic
bugs shipped clean through 1500+ passing tests and were only caught by
deliberately going and looking at real data.

### Claims vs reality — the feature itself

`nutrition-claims.js`, new module. After the safety verdict: `📊 By the
numbers: high in sugar (41.2g per 100g)`. Not a nutrition tracker — no
logging, no daily totals, no score. States one per-100g/100ml fact and stops.

**Thresholds combine UK FSA and Indian FSSAI, taking the STRICTER per
nutrient** — sugar 21g (FSSAI, not FSA's 22.5), sodium 0.45g/450mg (FSSAI, not
FSA's 0.6), sat fat 5g (both agree). Parth's correction, not my first draft —
I shipped FSA-only first and he caught that the audience reaches metabolic
risk at LOWER thresholds than the FSA numbers were calibrated for. The
combination is documented with the exact source values in the file, not just
asserted.

**HIGH claims only, NEVER "healthy/low."** This is the single most important
safety property in the file. A real Oreo record has correct sugar (41g) and
GARBAGE sodium (0.0004g, when the true figure is close to 1g) — same record,
one field right, one field wrong. If "low sodium" were ever emitted, that
garbage zero would render as a false reassurance pointing the exact wrong
direction. Silence means "couldn't say," never "certified fine." A
plausibility guard drops absurd values too — but see the sodium-ceiling bug
below, this guard was ALSO wrong for a day.

**Drinks get their own, stricter threshold** (half the solid cutoff). Found
because Mountain Dew (13g sugar/100ml via USDA) passed the 21g SOLID cutoff
clean — a full-sugar soda reading as fine is the single worst miss this
feature could make. `isLiquid` is detected from OFF's `nutrition_data_per` /
`serving_size`, or USDA's `servingSizeUnit`.

**Single-ingredient products are suppressed** (#98). "Sugar" → "high in
sugar" is true and tells the reader nothing their eyes didn't. Guarded on
`labelIngredientCount === 1` EXACTLY — snapshotted BEFORE the additive merges
below push synthetic entries onto the same array, or a genuinely
single-ingredient product would miscount as multi-ingredient. `0` (no
ingredient data at all, e.g. Maggi — nutriments but no `ingredients_text`)
still fires the claim; that's real signal, not the same case.

**Concentrates say "as sold"** (#98), not a computed diluted figure — there is
no dilution ratio anywhere in OFF's data, and inventing one would be exactly
the unverified-number problem this whole file exists to avoid. Gated on OFF's
OWN `nutrition_data_prepared_per` field's mere presence, confirmed live on a
real Rooh Afza record (barcode `8901453000024`), which carries BOTH an
as-sold and an as-prepared nutrition set. OFF-only; USDA has nothing
equivalent.

**Two bugs found testing against real products, both fixed same-session:**

- The sodium plausibility ceiling was 10 g/100g with a comment asserting that
  was "well past any food." Wrong — pure salt is ~39g/100g, and the guard was
  silently DROPPING real high-sodium staples (bouillon ~20g, chaat masala
  ~15g) as if they were bad data. Fixed to 40, set by the physics.
- `isLiquidOff`'s regex `/\bml\b/i` does not match `"200ml"` — `\b` needs a
  word/non-word transition, and digits and letters are both word characters,
  so there is no boundary between `0` and `m`. Confirmed with a direct regex
  test before believing it. A real Thums Up record (`serving_size: "200ml"`,
  no space) would have been silently judged on the wrong threshold. Fixed by
  anchoring on a digit before the unit instead of a bare `\b`.

### Weak-source capping — a confident ✅ needs a label behind it

Found live, not by review: a Mountain Dew scan rendered "✅ Vegetarian" with
NO ingredients surfaced at all. Cause: the strict name gate rejected the OFF
record (see mono-brand below), Brave answered with marketing copy, and the
missing Yellow 5 was invisible.

**The rule is an asymmetry.** A weak (Brave) source can prove PRESENCE — web
text naming gelatin means gelatin is really there — but never ABSENCE.
"Nothing concerning found" in marketing copy is not evidence nothing
concerning is present. So only the ✅ degrades to ❓; a weak-sourced ❌ stays
❌, fails closed. `weakSource = (lookupSource === 'brave')`, both disclosure
and verdict mode handle it, an ingredient-specific ❓ (e.g. E471) keeps its
own more specific reason rather than being overwritten by the generic one.

**Weak verdicts are NOT cached** — caching one would pin a wrong-strength
answer onto a product a later barcode scan could answer properly. A cache HIT
from a STRONG source is still honoured on a later Brave scan of the same
product (real label data already read beats web copy read now).

**Cache schema bumped v5→v6 the same day**, because the FIRST bad-answer
lesson didn't stick the first time: the weakSource fix deployed, and a
re-scan STILL came back wrong, because the original bad verdict had already
been cached before the fix existed, and a cache HIT bypasses `evaluateVerdict`
entirely — the new logic never got a chance to run. Same pattern this file
already used for v3→v4→v5; the fix is always "bump the version," never
"trust that nothing old survived."

### Mono-brand OFF matching — fixed by rerouting, not by loosening

`productNamesExactlyMatch` needs the significant tokens of both names to be
an equal SET. A product that IS its brand ("Mountain Dew", "Sprite",
"Parle-G") has no tokens left, so every candidate is rejected. **Relaxing the
gate was the obvious fix and the WRONG one** — an existing test already
encoded why (`productNamesExactlyMatch('Lays','Lays','Lays')` must be
`false`): a bare-brand record could be ANY variant, and two Lay's flavours
differ by MILK. An allowlist doesn't save it either — Mountain Dew has Code
Red, Oreo has Golden, Nutella has Biscuits; the set of genuinely
single-product brands is close to empty.

The actual fix: the unresolved-scan recovery message asks for the BARCODE,
not the label — `lookupByUpc` never consults this gate at all, so a
mono-brand product resolves perfectly from one. Split on whether a barcode
was already tried (`barcodePresent`), so the advice never loops.

### E-numbers, made robust (real testing, not more guessing)

Started from 16 hand-typed codes. **Verified every new mapping against
OpenFoodFacts' own additive taxonomy before writing it down** — caught a real
trap: several halal-checking sites claim E441 is gelatin. It ISN'T. Wikipedia
and OFF's taxonomy independently agree the real code is E428. Pinned as a
test so it can't regress to the popular wrong answer.

**Genuine new safety finding, not decoration:** the Indian-snack "flavour
enhancer" trio (621/627/631/635, printed together) is not one thing. OFF's
own data marks E627/E631/E635 `vegetarian:maybe` — traditionally fish- or
meat-extract derived, source never stated on the label. New `ribonucleotides`
tag, POSSIBLY_ANIMAL, same shape as `emulsifier_471_472` — produces ❓, not a
silent ✅. Plain MSG (E621/E622) carries no such ambiguity, stays a neutral
footnote.

**Sulfites got the real ALLERGY tier** (FDA-required declaration above
10ppm) — deliberately scoped narrow: works for anyone who already knows to
ask, but NOT wired into `category-ask.js`'s proactive picker (bigger, separate
work, on purpose).

**Then tested against FIVE REAL products** (Kurkure, Maggi, Parle-G, Thums Up,
Haldiram's — live OFF barcodes), not just verified fixtures. That's what found
the gap that mattered most:

**ZERO of five real products used the `INS 621` format** the FSSAI regulation
recommends and that the `ins NNN` aliases were built for. Every one used bare
numbers next to a class word instead — `"Acidity Regulators (330, 296, 334)"`,
`"SWEETENER (960) COLOUR (150 d)"`. That is the Codex/FSSAI DECLARATION
convention itself, not a shortcut any one manufacturer took. Built
`tagsFromClassLabeledAdditives()`: a bare 3-4 digit number is matched ONLY
when a recognised additive class word (the Codex CXG 36-1989 vocabulary)
appears immediately before it in the same clause — that anchor IS the safety
mechanism. Iteratively tested adversarially before trusting it; caught and
fixed a real false positive along the way (`"Preservative (0.15%)"` matched a
fake `e15` from the percentage's own digits — fixed with a 3-digit minimum
and a decimal-point guard).

Also found testing the real Thums Up record specifically: **OFF's own
`additives_tags` can be genuinely incomplete** — that record's structured
additives list omits E960 (stevia) entirely, even though the ingredient text
says `"SWEETENER (960)"` right there. Neither the text-alias path nor the
structured-additive path caught it alone; the class-labeled extractor is
what closes it. Confirms structured data and text matching are
COMPLEMENTARY, not redundant — don't trust either alone again.

`caramel_color` needed a bare `e150`/`ins 150` alias too — the same Thums Up
record's `additives_tags` returns `["en:e150"]` with no sub-letter, breaking
the assumption (drawn from the Oreo record) that OFF always pairs a parent
code with its sub-variant. It doesn't, universally.

`paprika_extract` (E160c) and `phosphoric_acid` (E338) were both found on
real labels and resolved to nothing before being added. `stevia` (E960) is
deliberately its OWN tag, not folded into `artificial_sweetener` — steviol
glycosides are plant-derived, and calling it "artificial" would be the exact
class of mistake the E441 check exists to catch. Both the `color` and
`sweetener` footnote-group labels were renamed from "artificial X" to neutral
"X additive"/"X" once a natural entry joined each group.

**Verified working, not just claimed:** the free-text allergy parser
(`diet-allergy-parser.js`) builds its recognised-tag vocabulary dynamically
FROM `TAG_LIST`, filtered on `tier === ALLERGY`. Checked directly rather than
assumed — `sulfites` is automatically in it, no separate wiring needed.
USDA's raw API response was also checked directly (not assumed): confirmed no
additive-code field exists anywhere in it, so `tagsFromOffAdditives` and
`tagsFromClassLabeledAdditives` are correctly OFF-only.

## 7k. The barcode path, rebuilt on measurement (2026-08-10)

Branch `feature/barcode-decoder`, off `main`. Prompted by six real staging
scans of real packaging where the vision model's barcode transcription failed
four distinct ways: a neighbouring code bled in (`SKU# 01489-02528`), an
impossible length (10 digits, 14 digits), an outer digit dropped or migrated
(`028400705769` → `284007057690`), and adjacent digits transposed.

**The decoder (`barcode-decode.js`).** zxing-wasm reader, ~1MB, running inside
the existing `Promise.all` with the vision call so it adds no wall time. The
integration point already existed as a stub in `identify.js` with `normalise`
already preferring a decoded barcode — landing it was one function.

Measured, not assumed:
- script size 461KB → 1566KB (free-plan limit 3MB)
- `Worker Startup Time` unchanged at 2ms — the wasm does not compile at startup
- cpuTime 25-133ms before → 95-204ms after, every request `outcome: ok`.
  **The "10ms CPU on the free plan" figure quoted earlier in this session is
  wrong or unenforced** — do not re-plan around it without re-measuring.

**Reader options are all evidence-backed** (see the file). `tryHarder` was
turned on the same night after a `decode_miss` at 41ms CPU. Format list is
restricted to retail 1D specifically because the Frito-Lay bag carries a QR
code beside the barcode — scanning all formats finds two symbols and trips the
ambiguity guard.

**`scripts/try-decode.mjs`** runs the decoder over local image files with five
option variants. Built because debugging a miss through WhatsApp → staging →
tail is a slow loop. It is how the limit below was found in minutes.

**MEASURED LIMIT: ~200px absolute barcode width.** 130px and 180px miss under
every option combination; 200px and 260px decode. 95 modules in an EAN-13
means <2px per bar below that, and JPEG destroys it. A phone photo of a real
package gives 800-1500px; a ~500px retailer catalog thumbnail does not. This
is the one case where the model's transcription is the STRONGER signal (printed
digits are larger features than bars), which is why both run and neither is
authoritative.

**Three bugs the decoder exposed downstream, all fixed here:**

1. `validateUpcChecksum` rejected EAN-8 on length. A Trader Joe's jar decoded
   correctly to `00014892`, is present in OFF, and was discarded. The loop was
   already length-agnostic; only the regex needed widening.
2. **`product_name` vs `brands` — the same split in BOTH sources.** OFF
   `0884912129512` is `product_name` "Sweetened Naturally & Artificially
   Flavored Rice Cereal with Real Cocoa" / `brands` "Cocoa Pebbles"; USDA
   `0077948009068` is `description` "CORN TORTILLA CHIPS, CORN" / `brandName`
   "CALIDAD". We only ever read the first field. `displayProductName`
   (off-lookup.js) is now shared by both, and also softens USDA's ALL-CAPS.
   The same missing field caused false `name_mismatch` rejections, so the
   barcode cross-check now tests `brands` too — verified it still refuses the
   real true-negative (an Amul photo whose decoded barcode is an OREO record,
   because the decoder locked onto a different product in frame).
3. **The cheap model could veto structured data.** `ingredients_found:false` is
   the right question for Brave marketing copy and the wrong one for an OFF
   `ingredients_text` field. Swanson Chicken Broth returned a clean 9-item
   split from OFF and was answered "couldn't get a reliable ingredient list".
   A `false` on a structured source with a usable split now falls back to the
   split (`[extract] model_veto_overridden`). Scan went 13s → 4.7s.

**Latent, deliberately NOT changed:** `lookupIngredientsByName` and
`lookupByName` both fetch `brands`, use it for matching, then discard it for
display. Neither can currently surface a bad name. They will bite if someone
routes a display name through them.

**Checked and ruled out:** `product_name_en` mirrors `product_name` even when
that is German (`lang:"en"`, name "Orangensaft"), and
`abbreviated_product_name` is a retailer code. Neither helps.

## 7l. Swap suggestions, and why the named-product tier was cut (2026-08-10)

> **OFF EVERYWHERE SINCE 2026-09-12.** Parth parked the whole feature — it
> isn't ready — behind `SWAP_ENABLED` in `wrangler.toml`: `"false"` in BOTH
> prod and staging. The first cut kept staging `"true"` for testability and
> Parth rejected that: it would have meant every staging QA pass exercising
> the opposite branch from prod, so the one path real users take (including a
> different pre-approved `scan_action_*` template) would be the path nothing
> ever ran. Same path in both environments now. The var is still declared
> per-environment so picking the feature back up is a one-line flip: set
> staging `"true"`, deploy staging only, prod stays dark.
> The switch is read in exactly ONE
> place, `rebuild-food.js` where `swapSuggestion` is built, because all four
> visible surfaces derive from that one value (the verdict button row; the
> variance ask's 3rd button; the approved `scan_action_*_swap` WhatsApp
> templates, picked via `hasSwap`; and the typed "swap"/"yes" offer, which is
> the `swap_offer` pending). Off also skips the OFF category lookup and cache
> warm, so a parked feature stops paying for candidates nobody will see.
> The two RESOLVERS are deliberately NOT gated (`worker.js`'s `swap_offer`
> branch, `pending-registry.js`'s `variance_pick` "swap" branch): a button
> already on someone's phone keeps working until its pending expires (30 min
> / 24h). Gating them would make that tap fall through to normal routing and
> answer something unrelated — worse than honouring an offer we made.
> Flipping the switch needs a deploy; a KV toggle was rejected because it puts
> an extra read on every scan.
>
> **A FIFTH surface, found by the ship red-team pass and not obvious:** turning
> the swap off also removes the *Explain more* BUTTON from one class of scan.
> `sendVerdictWithAsk`'s §3.7 furniture rule is `if (buttons.length > 1 ||
> !isCleanPass)`. A clean ✅ carrying a swap used to send `[Find a swap,
> Explain more]` (length 2) through `sendButtons`; with the swap gone the row
> is `[Explain more]` alone (length 1) on a clean pass, which that rule
> deliberately downgrades to a plain message with no buttons. So a ✅ with a
> hidden RED nutrient concern (the crackers case in the tests) loses its tap;
> typed `why` still works. This is the documented baseline behaviour, not a
> regression — but it IS user-visible and it is why the off-state test had to
> move to a ❌ to observe a button row at all.
>
> **Re-enabling is NOT a one-line flip — read this first.** The template
> surface carries a "Find a swap" quick-reply that resolves NOWHERE, and the
> switch is currently masking it. `selectCta` is built only for
> `CTA_ASK_KINDS` (`rule_add_offer`/`tradition_pick`/`diet_pick`), so `ask` is
> always truthy there, so `swapOfferActive` (which needs `!ask`) is always
> false and no `swap_offer` pending is ever armed on that path — while
> `pickActionTemplate` still returns `scan_action_flag_swap` /
> `scan_action_diet_swap`, whose button sends the text `swap`. worker.js:660
> honours that only for `need === 'swap_offer'`, and pending-registry's
> variance branch needs `pending.swap`; neither holds, so the tap falls
> through to classify's `RE_SUBSTITUTE` and answers something unrelated.
> Before setting this back to `"true"`: either stash the suggestion on the
> ask's own pending (`pending.js` already accepts an optional `swap` on
> `variance_pick`) or drop the swap cells from the template table until a
> resolver exists.
>
> **Stale-pending note.** `else if (swapOfferActive)` was the only
> `pending_action` write on the no-ask scan path, so with the switch off a
> scan no longer clobbers whatever was armed. Combined with worker.js
> resolving pendings only for `messageType === 'text'` (an image never clears
> one), a swap offer for product A can outlive a photo scan of product B
> inside its 30-minute window. Self-limiting: no new `swap_offer` is ever
> armed while the switch is off, so this drains within 30 minutes of the
> deploy and cannot recur.
>
> Everything below still stands for whenever it comes back on.

Branch `feature/swap-suggestions`, PR #100. Shipped as ONE line of
category-level advice (`swap-suggestions.js`, pure and synchronous) plus an
empty hand-verified seed table. An earlier version of this PR had a Kroger
Products API tier that found real in-stock alternatives; it was removed before
merge. **Do not rebuild it without reading this section** — the reasons are
external facts, not preferences, and none of them have changed.

**What was checked, against the live API and real store data, not docs:**

- **No category browse.** Kroger's product search accepts only `filter.term`,
  `locationId`, `productId`, `brand`, `fulfillment`, `start`, `limit`. The
  original code was written against a `filter.categoryId` that does not exist
  and would have silently returned nothing.
- **No nutrition or ingredients at all** in the Kroger response, so every
  candidate needed a second OpenFoodFacts lookup joined on UPC, on the
  latency-critical verdict path — against an API that 503'd on four of five
  calls the same evening.
- **36 states, effectively no NYC/Northeast presence.** This bot's users are
  the NYC-area Jain community. The "in stock nearby" tier — the entire reason
  to name a product — would rarely fire correctly for them.
- **`filter.locationId` is required** for price/availability/aisle, which needs
  a zip and a Locations API call the scan flow does not have.

**The safety reason, which outranks all of the above.** A swap is the only
thing this app does that ACTIVELY tells someone to eat something. The cut
version's `verifyCandidate` checked the one flagged nutrient (or a palm-oil
regex) and **never the user's own restrictions** — so it could recommend a
lower-sugar biscuit containing gelatin to a Jain user, or a lower-sodium snack
with peanut traces to someone with a peanut allergy. Any future named-product
tier MUST run each candidate through `evaluateVerdict` against the real
profile. That is the gate, not a nice-to-have.

**Discovery alternatives, measured:**

- OpenFoodFacts category search works (`categories_tags` + `countries_tags`,
  nutriments in the same call) and US data is good — 1,696 US potato crisps,
  0% missing sodium/sugars, real brands (Lay's 0.826, Kirkland 0.393 g/100g,
  a genuine >50% reduction). BUT: 4 of 5 calls 503'd, the one success took
  6.2s, and a live record showed `sodium=428.57 g/100g` (a mg/g unit error).
  The inverse of that error — a wrongly near-zero value — would look like an
  excellent swap and passes every check we have.
- **Coverage is worst exactly where the users are**: ~10,000 Indian products in
  OFF, against 1,696 US potato crisps alone.
- Spoonacular is the only source found with nutrient-RANGE filters
  (`maxSugar`, `maxSodium`) — i.e. the swap query in one call, $0-149/mo.
  FatSecret has better regional coverage and veg/vegan + allergen flags, but
  text search only, and those flags are gated behind a separate access
  conversation and are still rolling out for BRANDED foods.

**If this is revisited, the high-quality version is narrow:** same-brand line
extensions ("this brand makes a no-added-sugar version") — obviously
comparable, same shelf, no taste gamble, verifiable once by hand. That is what
`SWAP_SEED` is shaped for. Broad "search a category for something healthier"
produces mediocre suggestions for this user base at the highest cost.

---

## 7m. The hand-maintained-vocabulary bug class, miss visibility, and meat-diet declarations (2026-08-19)

Three commits, all from the recurring "a hand-maintained free-text word list
silently misses a phrase / matches the wrong one" bug class:

- **e8033fd — structural prevention instead of another audit.**
  `tests/vocabulary-integrity.test.js` walks every user-facing free-text
  vocabulary (`DIET_WORD_TO_PICK_KEY`, `CATEGORY_ALIASES`,
  `ALLERGEN_WORD_TO_ADVISORY`) and locks the invariants: keys trimmed/unique,
  targets valid, whole-word matching, and the shadowing rule — a shorter key
  that is a whole word inside a differently-meaning longer key must be strictly
  shorter so longest-first matching claims the longer one (`non veg` over
  `veg`, `tree nuts` over `nuts`). It exposes the two private maps for this
  (`diet-allergy-parser.js`'s `__test`, `watchlist.js`'s export).
- **Advisory audit (same commit):** `crustaceans`/`crustacean`/`molluscs`/
  `mollusc`/`'shell fish'` were missing from the advisory split — "may contain
  crustaceans and peanuts" split to peanuts only, silently losing the
  shellfish half. Now splits correctly.
- **Miss visibility (same commit):** a first-person "I'm X" whose X is not a
  known diet word used to fall through silently. `unrecognizedDietDeclaration`
  (commands.js) detects diet-ish declarations (`pescatarian`, `omnivore`,
  `gluten free`); handleCommand logs each + counts them under
  `journey='diet_unresolved_declared'` in the events table (visible in
  `weekly_journey_mix`). Telemetry only at that point.

**Meat-related diets (3fe214a) — the product call.** Parth: "we don't account
for meat related diets"; decision was *say "we don't support it currently"*
rather than resolve or offer (§5's halal/non-veg never-offered decision
stands). An unsupported first-person diet declaration now gets a real reply
("That diet isn't one I support right now — I'm built for Vegetarian,
Eggetarian, and Vegan eating 🙏🏾 …"). The copy names only the plant-based base
diets — Parth cut Jain/Swaminarayan from the list (5ea6779); a test locks the
exact copy.

The detector was widened to the meat family: "im a meat eater" / "i eat meat" /
"im a fish lover" (meat term + eater/lover/person, or the "i eat X" prefix) and
negated known diets ("im not veg", "im not vegetarian") via a new `DIET_WORDS`
export from diet-allergy-parser — the negation is the point, never the positive
word. False-positive guards: a bare "im a fish" is the zodiac; "im not free"
isn't a noun+free compound; "i eat cheese" isn't meat.

Reply placement + gates are what keep it from being a wrong answer: it runs
AFTER the spontaneous-diet and edit paths, is skipped while any pending flow is
active, and never fires for a KNOWN diet ("im vegan" resolves as before), a
trackable restriction ("im gluten free", "meatless"), or a variant of a
supported diet ("lacto-ovo vegetarian").

**Deliberately NOT done:**
- Meat-family phrasings are NOT mapped to the existing `non_vegetarian`
  profile (`DIET_PICK_MAP[7]`) — Parth chose the honest "not supported" reply
  over resolving, and offering in the picker stays off (§5). The positive
  "im non veg" still resolves to non_vegetarian exactly as before.
- `'not vegetarian'`/`'not veg'` were deliberately NOT added as
  `DIET_WORD_TO_PICK_KEY` keys: longest-first matching would then claim the
  negation and misresolve "im not vegetarian, im vegan" to non_vegetarian —
  the exact wrong-match class the integrity tests exist to stop.
- `omnivore`/`no onion garlic` still resolve to nothing (no such setting) —
  but they now self-report through the telemetry instead of needing a fifth
  audit.

Test count 2,281 → 2,306. All pushed; prod via CI; staging deployed.

---

## 7n. Cost/UX review fixes + fresh re-scans (2026-08-19)

Two commits after §7m's three, from a user-perspective walkthrough of the bot:

- **6a — early product-name acknowledgment (9d8cc15).** Front-of-pack (branch
  B) scans send "*<name>* — let me check the ingredients… 🙏🏾" the moment the
  vision read lands, before the ~2s lookup — fire-and-forget via
  `ctx.waitUntil` (zero wall time). Gated to branch B with a readable name
  (branch A is already fast; a barcode-only frame has nothing honest to show).
  This is PERF_LATENCY_PLAN's §6 "two-message pattern" — and it surfaces a
  misread name immediately, by design.
- **#1 negated diets (961301a).** "im not veg" was getting the generic
  "not supported" refusal while "im non veg" applied the profile — same
  meaning, opposite outcomes. Negations now get a meat-family reply with the
  working incantation ("reply \"I'm non veg\" to set Non-vegetarian").
  Deliberately NOT new `DIET_WORD_TO_PICK_KEY` keys: longest-first matching
  would misresolve "im not vegetarian, im vegan" — the wrong-match class.
- **#2 dead-end reply (961301a).** A genuinely-unsupported diet ("im
  pescatarian") now ends with the supported-diet picker — arms the same
  `diet_pick` pending the first-scan flow uses; a photo is never treated as
  an answer to it (pending-registry's "a photo mid-flow" test proves it).
- **#4 (961301a).** The 6a early copy is deliberately soft ("let me check",
  not "checking") so a later lookup failure or name correction doesn't read
  as a broken promise.
- **#6 photo-failure reasons (961301a).** Verified ALREADY BUILT — every
  failure path names the cause + next step (`SCAN_FAILED_RETRY`, and the
  "too blurry" / "couldn't make out the product" asks in rebuild-food.js).
- **Fresh re-scans (961301a).** `buildCacheKey` now appends the ingredient
  fingerprint to the name segment. A re-scan of a CHANGED label (reformulation,
  OFF record update) produces a different key → fresh verdict, instead of the
  stale 90-day cached one; a same-read re-scan still hits. New key segment =
  self-invalidating, so NO `CACHE_SCHEMA_VERSION` bump (v11 → v11, same
  precedent as v9 → v9's ruleSetVersion segment). Deliberate cost: OCR noise
  on a same-label re-scan can miss the cache and re-evaluate — never wrong,
  just not cached.

Watch in traffic: the 6a name bubble uses the VISION name while the verdict
header uses the lookup-corrected one — a user may see two slightly different
names in one flow. That's the intended misread-surfacing, but if it bothers
real users, the fix is a generic "checking…" bubble (drop the name).

Test count 2,306 → 2,311. All pushed; prod via CI; staging deployed.

## 7o. Scan pipeline: barcode rescue, blur telemetry, ingredient cache — and a CPU ceiling that broke asks (2026-08-20)

Full spec: `docs/SPEC_SCAN_IMPROVEMENTS.md`. Shipped in one commit (`39622bf`), deployed to prod (`cc5d84ef`) and staging (`85bf67f0`).

**What landed (the good half):**
- **S0 — the decoder choice.** jpeg-js (pure JS) over @jsquash/jpeg: the latter needs `new Worker` (browser) / `worker_threads` (Node), neither of which exists in Cloudflare Workers. jpeg-js is guaranteed to run anywhere JS runs — at a CPU price (below).
- **A3 — zxing rescue ladder.** Primary options unchanged; on a clean miss only, tries binarizer GlobalHistogram → eanAddOnSymbol Read → explicit downscale. `normalizeAddOn` strips a 2/5-digit supplement before the ambiguity check (14/15/18-digit reads are base+add-on, not two symbols). Ambiguous primary refuses immediately.
- **A2 — bbox crop rescue.** `SCAN_TOOL` gained optional `barcode_bbox` (normalized 0-1 coords — Claude resizes images, so pixel coords would be relative to its copy). On a miss + a bbox, crop + 2x-upscale + sharpen the region and re-decode via `readBarcodes(ImageData)`. A wrong crop is just `crop_failed`, never a wrong barcode.
- **C1 — blur telemetry.** `blur_score` (variance-of-Laplacian; sharp ~16k vs 9x9-blurred ~0.7k) written through scan_history. **No hard skip in v1** — a skip can regress answer rate (a blurry name/barcode still resolves today via branch B).
- **A1/C2 — copy.** The barcode recovery ask now distinguishes "barcode seen but NOT decoded" (→ move closer / fill the frame) from "decoded but unmatched" (→ coverage). Specific blur retake guidance.
- **Ingredient-tag cache.** `extractIngredientsFromLookup` results cached by the EXACT ingredient text (`ingtags:v1:<sha256>`), so repeat scans of the same product skip the ~2.2s second Claude call (was running even on verdict-cache hits). Deterministic (temperature 0, "use ONLY what appears above") and retagAgainstWatchlist re-applies the dictionary afterward, so caching is safe. Bump `TAGS_CACHE_VERSION` if INGREDIENTS_TOOL/EXTRACTION_SYSTEM/MODEL changes.

**The CPU ceiling, and the two bugs it caused (the ugly half):**

`outcome: exceededCpu` at `cpuTime≈2000ms`. Cloudflare's enforced budget here is ~2s — neither the 10ms free-plan figure nor the 30s paid figure in the docs. Three lessons:

1. **jpeg-js is pure-JS and costs pixels.** Measured 141ms @1MP → 357ms @4MP → ~1.4s @16MP. A phone photo through the A2 crop decode killed the scan BEFORE the verdict (user got nothing back). Fixed with a **JPEG-header dimension gate** (`MAX_DECODE_PIXELS = 1.5MP`): every decode first reads width/height from the SOF marker (~1-20ms, no pixel decode) and refuses anything over budget. Over-budget images no-op the crop AND the blur. Raising the gate requires measuring real scan cpuTime in the tail first.
2. **waitUntil CPU counts toward the same invocation budget.** "Fire-and-forget" is not free — a decode in a waitUntil task can still kill the invocation.
3. **exceededCpu aborts pending waitUntil tasks.** This is the sneaky one: a killed invocation loses EVERYTHING still queued in waitUntil — scan_history, events, history, AND the ask-ledger save. That produced two live user-visible bugs:
   - **Repeated flag offers.** The ask-ledger "shown" record was saved via `ctx.waitUntil(saveLedger(...))` (rebuild-food.js). On an exceededCpu death the save was lost, so the NEXT scan genuinely believed it had never asked → the 0/3/8 backoff never engaged → the same offer every scan (user saw it 3× in a row). **Fix:** await the ledger save on turns where an ask was shown — the message is already sent by then, so no perceived latency; the backoff now survives a later CPU death.
   - **Buttonless "Want me to remember that?"** — pre-existing, unrelated to CPU, fixed by decision (below).

**The no-button question (2026-08-20 decision):** the verdict's inline `🚩 _Allergy_: … Want me to remember that?` rendered whenever no dedicated ask rode the message, but its "Yes, avoid it" button requires `flagPendingArmed` — deliberately NEVER set (verdict.js scaffolding, verdictButtons keeps the coupling explicit). So it asked a question with no tappable answer. **Decision: suppress the question when no tap can answer it.** `askable` is now `verdict !== 'not_safe' && (combineAskWithHeadsUp || flagPendingArmed)`. The FACT always renders (safety info never withheld); only the question waits for an affordance.

**Also in this commit** (same-day WIP, had been uncommitted): whatsapp sendTemplate quickReplyOverrides, the rule_add_offer naming fix (next-ask.js), scan-action-templates. Commit everything together because the working-tree deploys had already shipped it.

Test count 2,311 → 2,383.

---

## 7p. The select form's silence is an answer (2026-09-12)

Branch `feature/form-answers-settle-asks`. One question started it: *if a
user sets diet and allergies through the web form, do we ask them about
allergies again later?* We did — and the audit turned up two live bugs on the
way to fixing it.

**The asymmetry.** Screen 3 (Jain/BAPS variance) had always treated an
unticked box as a real answer: `computePlan` records `recordOutcome(tag,
'accepted')` for every point on that screen, ticked or not. Screen 1
(allergies) recorded nothing. `findTriggeredCategory` only skips a category
the user has CONFIRMED, so someone shown "Sesame allergy", who left it empty
and submitted, got *"want me to always flag sesame?"* two scans later — a
question they had answered by omission minutes earlier. Worse, `applySubmit`
resets `ADD_ASK_KEY` and clears the global cooldown on every save, so the
re-ask arrived sooner than it otherwise would. Not a considered difference —
the two screens were written to different rules.

**What landed:**

- **Unticked screen-1 rows are now recorded as answered** (`select-apply.js`).
  Three guards: only rows actually RENDERED (`sanitized.shownScreen1Ids`,
  which `select-route.js` passes as `[]` whenever `prefill.screen1.visible` is
  false — a diet-only link never showed a box, so its silence means nothing);
  only UNTICKED rows (a ticked one lands in `confirmed_profiles`, which the
  engine already honours, and recording it would bind a state the form never
  asked about); category rows only. Outcome is `'accepted'`, matching the
  variance block — in this ledger's vocabulary that means "answered", and
  unlike `'declined'` it doesn't arm the global cooldown, which would be
  backwards for someone who just filled in a form.
- **`askKeysAnsweredBy(catId)`** — an unticked "Egg allergy" (`egg`) also
  settles `eggless`, since `egg` is not itself an ask key and `eggless` is the
  key the engine would later raise about the same ingredient. Written as a
  discriminator-subset test, not an egg→eggless map, so it stays true if the
  watchlist grows another such pair — and stays conservative: `dairy_free`
  does NOT settle `vegan` (vegan asks about egg and honey too).
- **`settledCategories(user)`** (`allergen-relevance.js`) + the `🚩 _Allergy_`
  row now drops categories the user has answered on. That module's header
  always said the row is "a question, not a standing warning… we never raise
  it again" — but only the ASK consulted the ledger; the RENDER never did, so
  the row ran forever. Recording form silence is what made it urgent: a user
  can now say no to seven boxes in one breath and be told about two of them
  on every scan for the rest of time.

**Three deliberate boundaries on that filter:**
1. SETTLED means answered (`'accepted'`/`'declined'`/legacy `declined_asks`),
   never merely retired. An ask that exhausted its 3-appearance budget or took
   two soft "not now"s was never answered, so the fact is still news.
   `isRetired` is the right predicate for whether to ASK and the wrong one
   here.
2. Cross-contamination advisories are NEVER dropped — the `direct`/`advisory`
   split happens before the filter. "May contain sesame" is a different risk
   class (`alwaysWarn`, never profile-filtered) and is the safety floor under
   this whole change.
3. Filtered in the RENDERER, not the evaluator. `evald.allergens` stays
   complete, so "explain more" still lists everything, `next-ask`'s fold and
   `pickBtwFact`'s dedupe still see the real list — and **the verdict cache
   needed no schema bump**, because what gets stored is unchanged. Only the
   sentence got shorter.

**Two live bugs found on the way, both fixed here:**

- **`flag sesame` wrote nothing.** `RE_EDIT_SIGNAL`'s only `flag` branch was
  `\bflag\b[^.?!]*\bfor me\b` — the trailing "for me" was mandatory, so the
  two shortest forms ("flag sesame", "flag sesame please") fell silently
  through to the food journey. Exactly the silent no-op on safety-critical
  input that gate's own header exists to prevent. Found only because the new
  save-message copy teaches that phrase: **copy naming a trigger phrase must
  be checked against the trigger, not assumed.** There is now a test that
  extracts the phrase from the rendered sentence and asserts it routes, so the
  two can't drift. Single-term flags still go to Haiku (unchanged — they
  always did, even with "for me"); 2+ terms resolve from the dictionary.
- **A paragraph break inside one confirmation line.** The WhatsApp caller
  joins `lines` with blank lines, but the saved web screen wraps each entry in
  its own `<p>` (`select-form.js:639`), so an embedded `\n\n` would have
  rendered as one run-on paragraph there. Caught by a test, not by reading.

**Copy (§7.9).** The save message read as two unrelated announcements about
the same thirty seconds of work — "From now on I'll watch for peanut." /
"You're Vegan now." Now one sentence: *"You're Vegan now, and I'll watch for
peanut too."* The diet leads (bigger fact, the line users re-read) and the
rules ride on the end. `"You're set as X now"` → `"You're X now"`, matching
the overlay branch — a third sentence shape for one fact was what made the
line hard to join onto anything. NOT joined when the overlay skip clause is
present (`dietSkipNames`), since that sentence is long and already ends in
"too". New last line, shown only when screen 1 actually rendered:
*Missed something? Just tell me any time — like "flag sesame".*

**The trade, stated plainly.** A deliberately empty box is now honoured, and
an ACCIDENTALLY empty one loses its most visible reminder. Three recovery
paths remain: "may contain" advisories still print, "explain more" still
lists every ingredient, and the save message now teaches the fix. Judged worth
it — the noise was on every scan for every user; a missed tick is occasional
and still recoverable. **Live effect beyond form users:** anyone who has ever
tapped "don't flag that" on an allergy ask stops seeing that row immediately.

Test count 2,669 → 2,696.

---

## 7q. "May contain" can be warn-only, per allergy (2026-09-24, issue #121)

Built on `feature/may-contain-ask`; **not deployed, migration 031 not run
anywhere yet.** Full record: `docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md`
(decisions, two reviews, and where the build differs from the text).

**Decisions (Parth):** after a user sets up an allergy, ONE question for all
allergies added in that exchange — "may contain X" a no (❌, default) or just
a warning. No allergy → nothing changes. Gluten asked; dairy only when
declared (never via vegan); diets never loosened; skip an allergy the diet
already blocks (egg for a vegetarian); re-adding asks again; undo never asks.
Warn-only keeps "✅ Fits your rules" with a `⚠️ _Heads up_:` row first in
*Worth knowing*.

**Design that matters for future work:**
- The setting lives ON each restriction (`advisoryTags`, `advisoryMode`), not
  beside it. Reason: "Explain more" re-runs the verdict from a saved copy of
  only `{hasProfile, profileLabel, restrictions, overrides}` — a side field
  would have been lost there (same class as the weakSource bug).
- Cache key now hashes each restriction's tag sets (`CACHE_SCHEMA_VERSION`
  v13), so ANY future change to what a category blocks is covered.
- `sendFollowUpAfterRuleEdit` is the one place that picks the follow-up after
  a rule edit. Add new post-edit questions there, not at entry points.
- `PROFILE_SELECT_FIELDS` is the one freshness list (worker.js AND the form
  route import it). Before this, the worker kept its own drifted copy
  (`rule_added_at` was never refreshed) and the form route read KV only.
- A deliberate exception to P1-82 (zero-false-negative), recorded in the PRD.
  The durable record of the choice is the per-rule timestamp in
  `users.rule_advisory_warn`, not the events table.

**Allergen statements are read sentence by sentence (2026-09-24, same day,
`watchlist.js` readAllergenStatement).** Probing real "may contain" wordings
found that "Contains: milk, soy" (a DECLARATION) was tagged as may-contain
since the combined-advisory splitter's disclosure test included the word
"contains" — harmless while a declared allergy blocked both, a false ✅ once
warn-only shipped. And most precaution wordings outside the exact aliases
("made in a facility that handles peanuts") were tagged as the allergen
ITSELF, or nothing ("may contain traces of gluten"). Now: precaution wording
→ cross_contamination tag, a sentence OPENING with "Contains/Allergens:" →
real tag, anything else → the ordinary path. Verdict cache bumped to v14 for
it (matching changes don't move ruleSetVersion). `splitCombinedAdvisory` is
no longer called by the tagger; kept only for its own tests.
Same sweep, same day: `contains-statement.js` (the SECOND "Contains:" reader,
run on raw OFF/pasted text and the photo's Contains field) now goes through
the same reader — it had read "Contains NO peanuts" as peanut, "contains
traces of"/"a facility that contains" as declarations, and dropped the
precaution half of "Contains: milk. May contain peanuts." A pure exclusion
sentence now tags nothing on every path (`isExclusionOnly`). OFF's
`traces_tags` (its "may contain" list — on many records the ONLY place a
precaution appears; Twix glacé: nuts, peanuts) was never requested; now
fetched and merged as precaution tags (OFF cache → v4). Also: a folded
category ask (question inside the 🚩 Allergy row) no longer sends its
buttons when the row won't print the question (❌, or already answered) —
live on prod, a bare "Yes, let's pick" under a ❌.

**To ship:** run migration 031 in BOTH Supabase SQL editors → deploy staging →
acceptance criteria 2-22 live (spec) + `scripts/regress-verdicts.mjs` (now
13 cases) → PR → prod.

---

## 8. Next, in order

**Handoff as of 2026-09-14.** State: `main` = `1234727`, prod (via CI) +
staging deployed, 2,717 tests passing. There is no local dev server — staging
IS the test environment, and `LOG_REPLIES` + `scripts/send-msg.mjs` +
`scripts/run-scenarios.mjs` now let you drive it with NO phone at all (the
harness that found 12 bugs in a day; see `docs/TEST_PLAN_SCAN.md`).

**Two items below were overtaken on 2026-09-14 and are struck through rather
than deleted, because the expectations they carried are now the OPPOSITE of
what ships.**

1. **Live-test the shipped fixes on staging (~5 min).** Message the staging
   bot and confirm:
   - "im a meat eater" / "im pescatarian" → the "isn't one I support" reply
     **plus the supported-diet picker** (the 2026-08-19 dead-end fix)
   - ~~"im not veg" → the meat-family reply~~ **REVERSED 2026-09-14 (Parth):
     the app is not meant for meat eaters, so it no longer offers
     Non-vegetarian anywhere. "im not veg" now gets the SAME refusal +
     picker as "im a meat eater". Typing "I'm non veg" still SETS it, though
     — closing that is a separate, still-open decision.**
   - "im omnivore" → same (was telemetry-only before this session)
   - "im vegan" → resolves normally, NO not-supported reply
   - a "may contain crustaceans and peanuts" label → BOTH halves flagged
   - a front-of-pack photo → "*<name>* — let me check the ingredients…" early
     bubble, then the verdict (watch for the vision-name vs lookup-name
     mismatch — §7n's "watch in traffic")
   - re-scan the SAME product after a cacheable verdict → same answer, fast
     (and a re-scan of a CHANGED label now re-evaluates — §7n)
2. **~~Watch the telemetry before deciding the meat-diet question.~~ DECIDED
   2026-09-14 (Parth): the app is not for meat eaters — do not resolve them to
   `non_vegetarian`, do not add them to the picker, do not offer it in copy.
   The telemetry note below is kept only as the record of how the question was
   framed.** The
   `diet_unresolved_declared` journey count in `weekly_journey_mix` (and its
   reply sibling) decides the open product question: should meat-eaters be
   resolved to the existing `non_vegetarian` profile, or offered in the
   picker? Both were deliberately NOT done (§7m/§5). Real traffic tells you
   whether the reply alone is enough.
3. **CONTAINS-statement live verification** — the five `it.todo`s in
   `tests/contains-statement-live-verification.test.js`: pull real OFF
   records and check `parseContainsStatement` against real printed
   formatting, `allergens_tags` population share, and regex-vs-
   allergens_tags disagreement.
4. **`fibreCarbRatio()` re-measurement** before it can be consumed by the
   sugar quadrant (`panel-facts.js:447` comment) — swapping it in would
   silently invalidate step 13's measured 14.3% Btw firing rate without a
   re-measurement pass.
5. **`plainName` coverage** — 55 of 125 tags have human-friendly names; the
   rest are still owed (`docs/INGREDIENT_ENGINE_SPEC.md`, step 10 section).
6. **Remaining vocabulary sweeps** — "may contain" and command-phrase word
   lists. The integrity tests now guard the lists from breaking; the sweeps
   find words still missing. (Diet words now self-report via §7m's telemetry.)

**Older backlog — still valid, lower priority:**

**Open from the ask-layer rebuild (§7e):**

0a. **Audit the other entry points for phrasing coverage.** Three of the three
    live bugs found on 2026-07-28 came from typing something natural that the
    app didn't recognise. "change my diet", "my scans", "kitchen report",
    "my profile" have not been checked. Cheapest bug-per-minute available.
0b. **Hosted multi-select form** (§7c) — the overflow row from the add loop's
    picker, and eventually a real profile editor. Worker-served, token in the
    URL, never the phone number.
0c. ~~Tradition resurfacing~~ — SHIPPED 2026-07-28, see §7f.
0d. **Wire prepared-food and legacy-Jain scans into `nextAsk`.** They still
    get only the diet ask. `next-ask.js` makes this small now, but their data
    shapes differ enough to check rather than assume.
0e. **Measure the stale-`overlay_strictness` population** (§7e) — one query,
    tells you the blast radius of the ✅→✋ hole that was open.
0f. **Drop `declined_asks`** once the ledger has filled in.

**Longer-standing — each now has a NUMBER that decides it (§6, migration 022).
Run the query before building any of these:**

1. **Fetch the real product page from Brave results** instead of using SERP
   snippets. Was "highest-value remaining lever on answer rate" — that ranking
   predates `lookup_source`. If the brave share is small because OFF-by-name
   now works (PR #93), this is worth much less than it looked. CHECK FIRST.
2. **Own the ingredient data.** Write every successful label read into a
   product-keyed table; hand-curate the top ~100-200 SKUs. Only fix that
   compounds — OFF's coverage won't improve, ours would. Gate: the
   `off_name : brave` ratio. Needs a stable key, which needs barcodes (below).
   Watch the licensing split — OFF data is ODbL, USDA is CC0, photos differ
   again; they cannot be commingled in one column.
3. **Local WASM barcode decode** (zxing). Gate: `barcode_present` vs how many
   of those got a `upc`. High present + low decoded means build it; low
   present means users do not photograph barcodes and it is wasted work.
   Verify bundle size against the Workers script limit first. Does nothing for
   front-of-pack.
4. ~~`cross_contamination:nuts_unspecified`~~ — SHIPPED 2026-08-10, PR #96.
5. Verdict-call streaming, so the verdict line can send before the full
   response completes.

**From the 2026-09-14 test run, still open (read
`docs/SPEC_BUG_FIXES_2026-09-14.md` §§12-13 first):**

A. **The photo half of `docs/TEST_PLAN_SCAN.md` is untested** — barcode
   decoding, front vs back, partial panels, the vision-consistency
   measurement, the two-photo combine, weak-source verdicts, and the
   `pending_photos` leak. All of it needs a real photo corpus (§9 of that doc
   lists the shots to take). **The first thing to check: does a "may contain"
   advisory survive the PHOTO path?** The paste path now carries advisories
   deterministically; photo and lookup carry them only if the MODEL repeats
   them. If photos drop it, that is worse than the bug already fixed.

B. **§8 stale-read scenarios not re-run against the fixed code.** The
   2026-09-14 regression run was 10/10, but staging's KV daily write quota was
   exhausted throughout, so dedup and the user-cache write were both failing —
   the caching layer was never exercised. Re-run after 00:00 UTC. (~250 test
   messages exhausts the free-tier quota, and when it goes, webhook dedup stops
   silently.)

C. **B4 — two edits in one message, and one reply instead of three.** The
   parser is single-action by construction (`VALID_ACTIONS` = flag|unflag|
   unclear, one `tag`), so "add sesame and remove peanut" cannot be
   represented; today it does the removal and SAYS it skipped the addition.
   Fixing it means a multi-action schema. Bundle it with making `applyUnflag`
   RETURN its lines instead of sending them — otherwise a mixed edit still
   costs three messages (confirmation, "remove another?", then the leftover
   explanation, in that order). Parth's requirement: one message. ~half a day
   plus a couple of hours, mostly proving the model splits real sentences
   reliably.

D. **The B1 failure paths have never been seen fire.** Four paths now check
   `updateUser`'s `{ ok }` before confirming, but proving the failure message
   appears needs fault injection. Also: those four were found by pattern-
   matching, not an exhaustive audit of all 109 call sites.

E. **"I'm non veg" still SETS a meat diet** even though nothing offers it any
   more (resolves via `diet-allergy-parser`'s own map). Open decision.

F. **Two stale comments claim Jain onion/garlic are non-negotiable** —
   `src/watchlist.js` (above the `baps` entry) and `src/profiles.js` (inside
   `effectiveRestrictions`). Commit `78a4a3b` (2026-08-13) deliberately
   reversed that. They cost a verification round and nearly produced a false
   high-severity bug report on 2026-09-14.

G. **A Hindi ingredient list pasted as TEXT is refused** ("I can only check
   ingredients from a real label") — `splitIngredientText` bails on non-Latin
   script by design. Refusing beats guessing, but it is a real gap on the paste
   path for Indian users. The photo path may already handle it; §6.6 of the
   test plan settles it.

**From the 2026-08-10 session, still open:**

6. **Watch the real numbers for a few days before building anything else.**
   Claims-vs-reality and the E-number work are both live now, generating real
   `lookup_source` / `split_gate` / `barcode_present` / `[claims]` log lines
   for the first time. Items 1–3 above all have gates that this traffic now
   feeds — check them before guessing again.
7. **Front-of-pack marketing-claims reading.** The other half of "unmasking
   marketing deception" (the pivot's use case list) — "no added sugar" vs
   what's actually in the ingredients. `identify.js`'s vision schema
   (`SCAN_TOOL`) does not currently capture front-of-pack text claims at all,
   only ingredients/name/barcode. Needs a new field on that schema before
   anything can be built on top of it.
8. **Audit `off-lookup.js`'s other regexes for the same word-boundary class of
   bug** the `isLiquidOff` fix caught. That one shipped clean through 1500+
   tests for however long it existed before someone tested it against a real
   `"200ml"` string. There is no reason to believe it was the only one.

Deliberately deprioritised: parallelising the old calls 2 and 3 (deleted),
reordering the OFF lookup ahead of the barcode call (obsolete),
prompt-compliance iteration (structured output made it moot).

**The verdict message layout redesign** was parked by Parth on 2026-08-09 and
reopened by him on 2026-08-15. It is now in progress — see
`docs/INGREDIENT_ENGINE_SPEC.md`, which is the current spec for the verdict
message, the ingredient/nutrition panel, and explain more. Read that first
before touching `verdict.js`, `verdict-eval.js`, `watchlist.js` or
`nutrition-claims.js`.

---

## 9. Reference docs

| File | What it is |
|---|---|
| `docs/CHANGES_IMAGE_PIPELINE_2026-07-26.md` | The pipeline rewrite, written for a colleague with no context |
| `docs/LOOKUP_ARCHITECTURE_2026-07-26.md` | Pipeline design: extract → resolve → verdict |
| `docs/PERF_LATENCY_PLAN_2026-07-26.md` | Latency analysis, options, what was rejected |
| `docs/PERF_FRONT_OF_PACK_2026-07-26.md` | Original measurement (pre-rewrite; historical) |
| `docs/CODE_ANALYSIS_2026-07-26.md` | Broader audit incl. security items |
| `docs/HANDOFF_PROFILE_EDIT_2026-07-27.md` | Profile-edit consolidation (§7b below): every fix verified, files touched, what's still open. Read this first if resuming §7b work — machine-readable status block at the top. |

---

## Rename: Samta → Gut Checked (2026-12-28)

Code, website and living docs use the new name. Older entries above keep the old
worker and account names as history. `docs/RENAME_GUT_CHECKED.md` is the
checklist. **Merging the rename to `main` is the production cutover**: it creates
new workers (`gut-checked`, `gut-checked-staging`), so secrets, the Meta webhook
and the old workers' schedules have to be handled with it. Domain and email stay
`asksamta.com` until new ones are chosen.
