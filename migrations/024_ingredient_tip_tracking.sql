-- 024_ingredient_tip_tracking.sql — when a user last got a proactive
-- "did you know" ingredient tip (ingredient-tips.js).
--
-- Run in BOTH Supabase SQL editors (prod AND staging have separate projects).
-- RUN BEFORE deploying the code that writes it, same reasoning as migration
-- 022: PostgREST rejects an insert/update naming an unknown column, and the
-- write happens through updateUser's merge path (MERGE_ONLY_FIELDS), so a
-- missing column here means the tip cron's writes silently fail rather than
-- corrupt anything — but it will never actually send more than once until
-- this exists.
--
-- Additive and safe to run twice.

ALTER TABLE users ADD COLUMN IF NOT EXISTS last_ingredient_tip_at TIMESTAMPTZ;

COMMENT ON COLUMN users.last_ingredient_tip_at IS
  'Last time the proactive ingredient-tip cron (ingredient-tips.js) sent this user a "did you know" nudge. Cooldown-gated (see COOLDOWN_MS) so it never fires more than once per week per user.';
