# Plan — fix the remaining KV stale-read risks (`undo`, `pending_photo`)

**Status:** §2 (`undo`) BUILT 2026-08-18 — `src/rule-undo.js`, `pending-registry.js`,
`commands.js`, `worker.js`, migration 026, plus tests. §3 (`pending_photo`)
BUILT 2026-08-18 — `src/pending-photo.js`, `rebuild-food.js`, `worker.js`,
migration 027, plus tests. Written 2026-08-17, after the "why"/"Explain more" fix
(`src/why-snapshot.js`, `migrations/025_why_snapshots.sql`) surfaced the same
bug class and a follow-up audit found two more live instances.
**Read first:** `src/why-snapshot.js`'s header comment — the mechanism this
plan reuses twice — and `migrations/024_select_sessions.sql` /
`src/select-session.js`, the original precedent for "state that must be
correct, not just fast, belongs in Supabase, not KV."

---

## 1. The root cause, once, so it isn't re-derived per fix

Cloudflare KV has a **hard ~60-second-minimum edge cache**. A location that
recently read a key keeps serving the OLD value for up to a minute after a
write, no matter how the write is sequenced. `await`ing the write before
sending a reply (the fix already applied at three call sites — see `git log
--oneline -S writeWhySnapshot`) closes a write-*ordering* race, but cannot
touch this: it's a read-propagation limit of the storage layer, not a
sequencing bug application code can fix by waiting longer or writing more
carefully.

**The tell**, in every instance below: a single KV key **shared across
requests for the same phone**, written once, expected to be read back
correctly by a *different*, fast-following request (a button tap or a quick
follow-up message). That shape is what to grep for if this class of bug
shows up a fourth time — `grep -n "KV.put\|KV.get\|KV.delete" src/*.js
worker.js` and look for anything keyed by `${phone}` alone with an
expiration under a few minutes.

**Already fixed, no action needed:** `pending_action` and the whole profile
(`restricted_ingredients`, `ingredient_overrides`, `base_diet`, etc.) —
`database.js`'s `fetchPendingAction`/`fetchProfile`, called in parallel with
`getUser` on every message and reconciled over the KV value
(`worker.js:344-397`), predating this plan. **Already fixed, this session:**
`why:<phone>` → `why_snapshots` (Supabase, per-scan rows).

**Checked and safe, no action needed:** `swap-discovery.js`'s category cache
(keyed by category, not phone — cross-user, a miss just skips a swap
suggestion, never shows wrong data), `calendar.js`/`sunset.js`/
`off-lookup.js`/`usda-lookup.js`/`fatsecret-lookup.js` (external-data caches,
no tight same-user timing), `claude.js`/`select-route.js` counters (already
documented best-effort, low stakes).

---

## 2. `undo:<phone>` — higher priority, this one has a SECOND bug too

**Where:** `src/pending-registry.js:376-408` (`stashUndo`, `applyRuleUndo`,
`RULE_UNDO_TOKEN`).

**Current design:** removing a rule stashes what was removed under one KV key
per phone, `undo:${phone}` (15 min TTL), and sends an "Undo" button. The
write is `await`ed before the send (`pending-registry.js:346`) — same
discipline `why-snapshot.js` had before its own fix, and equally insufficient
against the edge-cache floor.

### Bug A (the KV-lag one, same shape as `why`)

A fast tap on "Undo" can land on an edge location that hasn't seen the write
yet. `applyRuleUndo` reads nothing back and says *"Nothing recent to undo"*
— even though the removal happened seconds ago. The comment directly above
this code states the whole point of Undo: *"a mis-tap could previously only
be walked back by knowing to type the ingredient's name again"* — this bug
silently reopens exactly that gap.

### Bug B (worse, and NOT a KV-timing bug — a real design gap)

`undo:<phone>` is **one shared slot**, the same "last write wins" shape
`why:<phone>` had. If a user removes rule A (Undo button #1 sent), then
removes rule B (Undo button #2 sent, **overwriting** the same KV key), and
then taps button #1 (the older one, still visible in the chat) — tapping
"Undo" on the OLDER message undoes rule B, the newer, unrelated removal. This
is not a propagation-lag edge case; it reproduces on a single request, no
timing race needed, as soon as two removals happen before the older Undo is
tapped.

**Verified, not speculative** (checked 2026-08-17, before writing this
plan): `commands.js:314` resolves an Undo tap with
`text.trim() === RULE_UNDO_TOKEN` — a literal, unscoped string match against
the constant `'rule_undo'` (`pending-registry.js:375`), and
`pending-registry.js:348` sends that exact same id on every single Undo
button, regardless of which removal it's attached to. There is no
per-message scoping anywhere in the current path — confirmed by reading
both call sites directly, not inferred from the write side alone.

### The fix — same shape as `why_snapshots`, applied twice in one plan

1. **New migration**, `migrations/026_rule_undos.sql`, mirroring
   `025_why_snapshots.sql` closely:
   ```sql
   create table if not exists rule_undos (
     undo_id       text primary key,     -- crypto.randomUUID(), embedded in the button id
     phone_number  text not null,        -- verified on read, same reasoning as why_snapshots
     rules         jsonb not null,       -- plan.removed, exactly what stashUndo stores today
     created_at    timestamptz not null default now(),
     expires_at    timestamptz not null  -- 15 min, matching UNDO_TTL_SECONDS today
   );
   create index if not exists rule_undos_expires_idx on rule_undos (expires_at);
   ```
   No phone-scoped "latest" index needed this time — unlike `why`, there is no
   bare-typed-keyword fallback for Undo (it is button-only), so every read is
   scan-specific (here, removal-specific) by construction. That also means
   Bug B cannot recur: each button carries its own id, so an older button can
   only ever undo its own removal.

2. **`src/rule-undo.js`** (new, small — or fold into a `why-snapshot.js`-style
   sibling if the maintainer prefers one shared "ephemeral Supabase state"
   module; not decided here, pick whichever reads better once both exist
   side by side): `writeRuleUndo(env, phone, rules)` returns an `undoId`;
   `readRuleUndo(env, phone, undoId)` returns `rules` or `null`, phone-
   verified, expiry-checked — same shapes as `writeWhySnapshot`/
   `readWhySnapshot`. Add `purgeExpiredRuleUndos`, wired into the same
   `*/15 * * * *` cron block as `purgeExpiredWhySnapshots`
   (`worker.js:80-93`).

3. **`pending-registry.js`**: `stashUndo` returns the new `undoId`; the
   button becomes `{ id: \`rule_undo:${undoId}\`, title: 'Undo' }` instead of
   the static `RULE_UNDO_TOKEN`. `applyRuleUndo`'s caller needs the id off
   the incoming text — mirror `commands.js`'s `whyTapMatch` regex
   (`/^rule_undo:(.+)$/i`) at `commands.js:314`, the one resolve site
   (verified 2026-08-17: `grep -rn RULE_UNDO_TOKEN src/*.js` finds exactly
   four occurrences — the constant definition, the one send site
   `pending-registry.js:348`, the one resolve site `commands.js:314`, and
   its import on `commands.js:30` — no other call sites to find).

4. **Tests**: mirror `tests/why-snapshot.test.js` and
   `tests/commands-why.test.js` structurally — a live-row read, an
   expired-row read, a wrong-phone read (must return null), and the one
   test that actually encodes the fix: tapping an OLDER Undo button after a
   NEWER removal undoes the OLDER removal, not the newer one.

---

## 3. `pending_photo:<phone>` — lower priority, safer failure direction

**Where:** `src/rebuild-food.js:587-607` (read/gate), `:706-716` (write).

**Current design:** when a label's ingredient panel might continue past what
one photo captured (`panelIncomplete`), the bot asks for a second photo and
caches the first photo's bytes under `pending_photo:${phone}` (10 min TTL).
Two problems stack, neither of which is the ordering race `why`/`undo`
already had fixed once:

- **The write is `ctx.waitUntil`, not `await`** (`rebuild-food.js:712-715`)
  — unlike every other write in this file that feeds a near-term read, this
  one was never even brought up to the "await before the send" discipline
  the `why` bug's 2026-08-15 fix established elsewhere. A fast second photo
  can arrive before the write has even started.
- **The read is gated on an unreconciled field.** Whether to *attempt* the
  `pending_photo` read at all depends on
  `user.history_1_a.includes(COVERAGE_INSUFFICIENT_MARKER)`
  (`rebuild-food.js:591`) — and `history_1_a` comes straight from the
  KV-cached `user` object. Unlike `pending_action` and the profile fields,
  conversation-history fields are **not** in `worker.js`'s fresh-from-
  Supabase reconciliation (`worker.js:344-397` only touches
  `pending_action` and `PROFILE_FIELDS`). So even a same-edge, well-
  propagated write can be gated OFF by a stale KV-cached `user` object that
  hasn't picked up the history update yet.

**Failure mode, and why this is lower priority than `undo`:** the combine
silently fails to happen. The second photo is scanned on its own. Given
`coverage.insufficient` already downgrades a would-be ✅ to ❓ when a panel
might be incomplete (`INGREDIENT_ENGINE_SPEC.md`, build step covering
`panelIncomplete`/`coverageInsufficient`), this fails TOWARD caution, not
away from it — worst case is "ask again" or an extra ❓, never a wrong ✅ on
a label that had more allergens further down. Real, worth fixing, not
urgent the way `undo` is.

### The fix

1. **New migration**, `migrations/027_pending_photos.sql` (or fold into a
   shared "ephemeral scan state" table if `rule_undos` above already exists
   by the time this is built — three near-identical tables is a sign to
   generalize, don't decide that here, decide it with both in front of you):
   ```sql
   create table if not exists pending_photos (
     phone_number  text primary key,     -- ONE row per phone is correct here (unlike why/undo) —
                                          -- this is genuinely "the most recent incomplete photo
                                          -- for this phone", never button-scoped, so upsert-by-phone
                                          -- is the right shape, not a new id per photo.
     base64        text not null,
     mime_type     text not null,
     created_at    timestamptz not null default now(),
     expires_at    timestamptz not null  -- 10 min, matching today's TTL
   );
   ```
   Note this is the ONE case in this plan where a single-slot-per-phone
   design is still CORRECT, not the bug — there is no button carrying an id
   to scope by, and "combine with the most recent incomplete photo from this
   same phone" is genuinely the right question, unlike `why`/`undo` where a
   specific earlier MESSAGE needed to be addressable. Use `upsert` (Prefer:
   `resolution=merge-duplicates` or an `ON CONFLICT (phone_number) DO
   UPDATE`) so the "re-arm with the most recent photo" behavior
   (`rebuild-food.js:707-710`, "bounded to combining the two most recent
   photos at once") still works with one row, not an accumulating table.

2. **Simplification this move enables**: drop the `history_1_a` marker gate
   entirely. Always attempt `readPendingPhoto(env, phone)` when a photo
   message arrives (cheap, one indexed lookup); combine if a live row comes
   back, proceed as a fresh scan if not. This removes the unreconciled-field
   dependency instead of adding it to `worker.js`'s reconciliation list —
   fewer moving parts than option B (reconcile `history_1_a` too), and it
   stops conflating "did we ask for another photo" (a UX/copy question) with
   "is there a photo worth combining" (a data question) — they were only
   coupled because KV had no cheaper way to ask the second question
   directly.

3. **`await` the write**, replacing the `ctx.waitUntil` at
   `rebuild-food.js:712-715` — small, mechanical, do this even if the
   Supabase move is deferred; it's the same "closes the ordering race, not
   the whole bug, but still worth doing" step `why`/`undo` both had.

4. **Tests**: a combine that succeeds, a combine attempted with no row
   present (falls through to a normal single-photo scan, no error), and the
   "bounded to two photos" re-arm behavior (a THIRD photo does not
   accumulate — verify the upsert actually replaces rather than appends).

---

## 4. Suggested build order

1. `undo` first — it's the one with a reproducible-without-timing Bug B, and
   it's a safety-framed feature (undoing an allergy rule removal).
2. `pending_photo` second — real, but bounded/self-correcting failure mode
   (re-asking, not a wrong verdict), fine to defer a session.
3. While both are open, reconsider whether `why_snapshots` / `rule_undos` /
   (if built) a `pending_photos` id-scoped table should collapse into one
   generalized "ephemeral per-scan state" table with a `kind` column,
   instead of three near-identical ones. Don't design that speculatively now
   — decide it once `rule_undos` exists and the shape is proven twice, not
   once.
