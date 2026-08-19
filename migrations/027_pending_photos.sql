-- 027_pending_photos.sql — the cached first photo behind the "send a clearer
-- picture" combine (coverage.insufficient), replacing the single
-- `pending_photo:<phone>` KV key. Staging and prod use SEPARATE Supabase
-- projects — run this in BOTH SQL editors, and run it BEFORE the code that
-- reads/writes it ships to either (same discipline as 025/026).
--
-- Why this exists: the old KV key had two problems, found live (2026-08-17,
-- same bug class as `why:<phone>` — see PLAN_KV_STALE_READ_FIXES_2026-08-17.md):
--
--   1. Cloudflare KV has a hard 60-second-minimum edge cache — a fast second
--      photo could land on a location that hadn't seen the write yet, read
--      nothing back, and be scanned on its own, silently skipping the combine
--      with the first photo.
--   2. The combine's READ was gated on `user.history_1_a` containing the ask's
--      marker text — a KV-cached field worker.js never reconciles from
--      Supabase, so a stale value silently disabled the combine.
--
-- Fix: ONE row PER PHONE (unlike why/undo, single-slot is CORRECT here —
-- there is no button carrying an id to scope by, and "combine with the most
-- recent incomplete photo from this phone" is genuinely the right question).
-- Writes upsert by phone_number (Prefer: resolution=merge-duplicates) so
-- re-arming REPLACES — a third photo never accumulates (the combine is
-- bounded to two photos). The history-marker gate is deleted entirely: every
-- photo now asks "is there a photo worth combining" directly of this table,
-- and Postgres's read-your-writes consistency closes problem 1 as a side
-- effect.
create table if not exists pending_photos (
  phone_number  text primary key,       -- one row per phone, upserted on write
  base64        text not null,          -- the first (incomplete) photo's bytes
  mime_type     text not null,
  created_at    timestamptz not null default now(),
  -- 10 min, matching the old KV TTL (600s in rebuild-food.js).
  expires_at    timestamptz not null
);

-- Purge cron (mirrors rule_undos' own — see 026_rule_undos.sql): the existing
-- */15 cron in scheduled() deletes rows past expires_at.
create index if not exists pending_photos_expires_idx on pending_photos (expires_at);
