-- 026_rule_undos.sql — per-removal "Undo" records (replaces the single
-- `undo:<phone>` KV key). Staging and prod use SEPARATE Supabase projects —
-- run this in BOTH SQL editors, and run it BEFORE the code that reads/writes
-- it ships to either (same discipline as 025_why_snapshots.sql).
--
-- Why this exists: the old KV key held ONE slot per phone, overwritten on
-- every removal. Two problems, found live (2026-08-17, same bug class as
-- `why:<phone>` — see PLAN_KV_STALE_READ_FIXES_2026-08-17.md):
--
--   1. Cloudflare KV has a hard 60-second-minimum edge cache — a location
--      that recently read the key keeps serving the OLD value for up to a
--      minute after a write, no matter how the write itself is sequenced.
--      A fast "Undo" tap landing seconds after a removal could read nothing
--      back and say "Nothing recent to undo" even though the removal just
--      happened — silently reopening the gap Undo exists to close (a mis-tap
--      could previously only be walked back by typing the ingredient's name
--      again).
--   2. Even without the cache issue, one slot per phone is the wrong shape
--      for a button attached to a SPECIFIC earlier message: remove rule A
--      (Undo #1 sent), remove rule B (Undo #2 sent, overwriting the key),
--      tap Undo #1 — it undoes rule B, the newer, unrelated removal. No
--      timing race needed; it reproduces as soon as two removals happen
--      before the older Undo is tapped.
--
-- Fix: one row PER REMOVAL, keyed by a random id embedded directly in that
-- removal's own "Undo" button (BUTTON id `rule_undo:<undo_id>`). A tap can
-- only ever read the row it names — no shared slot to race or go stale on.
-- Postgres also gives real read-your-writes consistency, unlike KV, closing
-- problem 1 as a side effect of fixing problem 2.
--
-- Unlike why_snapshots, there is NO phone-scoped "latest" index and no bare
-- typed-keyword fallback here: Undo is button-only, so every read is
-- removal-specific by construction.
create table if not exists rule_undos (
  undo_id       text primary key,       -- crypto.randomUUID(), matches the button's own id suffix
  phone_number  text not null,          -- verified on read: a guessed/leaked undo_id must never serve a DIFFERENT phone's data
  rules         jsonb not null,         -- plan.removed, exactly what stashUndo stored under the old KV key
  created_at    timestamptz not null default now(),
  -- 15 min, matching the old KV TTL (UNDO_TTL_SECONDS).
  expires_at    timestamptz not null
);

-- Purge cron (mirrors why_snapshots' own — see 025_why_snapshots.sql): the
-- existing */15 cron in scheduled() deletes rows past expires_at.
create index if not exists rule_undos_expires_idx on rule_undos (expires_at);