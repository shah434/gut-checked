-- 012_pantry_check.sql — P1-55 (docs/PRD.md F5). Run in BOTH Supabase SQL
-- editors (staging first, then prod).
--
-- pantry_check_started_at: set once, right after the diet pick — doubles as
-- the "have they been invited" marker (same posture as diet_ask_sent_at,
-- migration 008) so the invite never fires twice.
-- pantry_check_count / pantry_check_flagged_count: progress through the
-- 3-item mission and how many of those 3 were flagged, for the completion
-- report ("3 checked, 1 flagged").
alter table users
  add column if not exists pantry_check_started_at timestamptz default null,
  add column if not exists pantry_check_count integer default 0,
  add column if not exists pantry_check_flagged_count integer default 0;
