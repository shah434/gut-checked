-- 008_diet_ask_tracking.sql — post-first-scan diet ask, fires-once tracking
-- (P1-39, docs/PRD.md F4). Staging and prod use SEPARATE Supabase projects —
-- run this in BOTH SQL editors. Additive and idempotent, safe to run anytime.

-- Set the moment the diet picklist is sent (P1-39 fires once per user, ever —
-- regardless of whether they answer or skip). Nullable: null = never asked.
alter table users
  add column if not exists diet_ask_sent_at timestamptz default null;
