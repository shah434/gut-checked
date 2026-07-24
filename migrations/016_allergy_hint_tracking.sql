-- 016_allergy_hint_tracking.sql — one-time "got allergies?" receipt hint
-- tracking (profiling audit, 2026-07-24). Staging and prod use SEPARATE
-- Supabase projects — run this in BOTH SQL editors. Additive and
-- idempotent, safe to run anytime.

-- Set the moment the allergy hint is shown on a verdict receipt (fires once
-- per user, ever, per rebuild-food.js's allergyHintActive). Nullable:
-- null = never shown. Without this column, every eligible scan's
-- updateUser({ allergy_hint_shown_at }) write fails (logged, not fatal —
-- the app degrades gracefully) and the hint repeats on every scan instead
-- of showing once.
alter table users
  add column if not exists allergy_hint_shown_at timestamptz default null;
