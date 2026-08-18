-- 025_why_snapshots.sql — per-scan "why"/"Explain more" snapshot table
-- (replaces the single `why:<phone>` KV key). Staging and prod use SEPARATE
-- Supabase projects — run this in BOTH SQL editors, and run it BEFORE the
-- code that reads/writes it ships to either.
--
-- Why this exists: the old KV key held ONE slot per phone, overwritten on
-- every scan. Two problems, found live (2026-08-17):
--
--   1. Cloudflare KV has a hard 60-second-minimum edge cache — a location
--      that recently read the key keeps serving the OLD value for up to a
--      minute after a write, no matter how the write itself is sequenced.
--      A "why"/"Explain more" tap landing 8 seconds after a fresh scan
--      showed a DIFFERENT, earlier product's verdict — a genuinely unsafe
--      failure for an app whose whole job is allergy/diet flags. An
--      earlier fix (2026-08-15, awaiting the write before the send) closed
--      a write-ORDERING race but could not touch this — it's a read-
--      propagation limit of the storage layer itself, not a sequencing bug.
--   2. Even without the cache issue, "last scan for this phone" is the
--      wrong question for a button attached to a SPECIFIC earlier message —
--      two scans close together will always have the second one win,
--      whichever button gets tapped.
--
-- Fix: one row PER SCAN, keyed by a random id embedded directly in that
-- scan's own "Explain more" button (BUTTON id `why:<scan_id>`). A tap can
-- only ever read the row it names — no shared slot to race or go stale on.
-- Postgres also gives real read-your-writes consistency, unlike KV, closing
-- problem 1 as a side effect of fixing problem 2.
--
-- The bare typed "why"/"details" keyword (no scan id in the text) still
-- needs "explain my last scan" — that falls back to the newest row for this
-- phone (see why_snapshots_phone_idx below), same fallback contract KV used
-- to provide, just backed by a table that can actually answer it correctly.
create table if not exists why_snapshots (
  scan_id           text primary key,       -- crypto.randomUUID(), matches the button's own id suffix
  phone_number      text not null,          -- verified on read: a guessed/leaked scan_id must never serve a DIFFERENT phone's data
  payload           jsonb not null,         -- {productName, taggedIngredients, claims, btw, nutriments, isLiquid, singleIngredient, coverageInsufficient, profile}
  rule_set_version  text,
  scanned_at        timestamptz not null,   -- the triggering request's own start time (kept for parity/debugging)
  created_at        timestamptz not null default now(),
  -- 24h, matching the old KV TTL (P1-25's acceptance window).
  expires_at        timestamptz not null
);

-- Scan-specific lookup — the primary key already indexes scan_id, this is
-- documentation of that fact, not a second index.
-- (no separate index needed: primary key on scan_id covers it)

-- Bare "why"/"details" fallback: newest row for this phone.
create index if not exists why_snapshots_phone_idx on why_snapshots (phone_number, created_at desc);

-- Purge cron (mirrors select_sessions' own — see 024_select_sessions.sql):
-- the existing */15 cron in scheduled() deletes rows past expires_at.
create index if not exists why_snapshots_expires_idx on why_snapshots (expires_at);
