-- 011_kitchen_report.sql — P1-56 (docs/PRD.md F5). Run in BOTH Supabase SQL
-- editors (staging first, then prod), same as every other migration here.
--
-- Only one column needed: the "offered once, ever" marker (same pattern as
-- diet_ask_sent_at, migration 008). The scan COUNT itself is NOT persisted
-- here — it's derived live from scan_history's row count (PostgREST
-- `Prefer: count=exact`), so there's nothing to keep in sync and no risk of
-- the counter drifting from the table it's supposed to describe.
alter table users
  add column if not exists kitchen_report_offered_at timestamptz default null;
