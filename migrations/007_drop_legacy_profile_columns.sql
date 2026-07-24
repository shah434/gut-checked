-- 007_drop_legacy_profile_columns.sql — drop community, strictness, observance
-- (P1-03, docs/PRD.md F0).
--
-- STATUS (verified 2026-07-24): already applied to BOTH staging and prod.
-- It was originally run in staging only, on the explicit understanding
-- that prod's live code still read user.community/user.strictness on every
-- message and dropping them there would break the bot until the code was
-- rewired. That rewire (Phase 2 cleanup, this same session) is done — every
-- call site now reads religious_overlay/overlay_strictness directly, and
-- the in-memory community/strictness backfill shim (database.js's
-- normalizeUserProfile) has been removed as dead code. Prod's columns were
-- separately confirmed already gone via a live query
-- (information_schema.columns) — how/when that happened isn't fully
-- reconstructed, but the current state on both environments is verified
-- and code no longer depends on either column existing anywhere.
--
-- Kept in the repo as a record of what was dropped and why — do not run
-- again, and do not treat the "DO NOT run against prod" framing in git
-- history/PR descriptions for this migration as still current.

-- observance is the one genuinely dead column here: nothing in the codebase
-- ever writes to it, and its one read site (utils.js buildSystemPrompt)
-- already falls back to 'none' when absent — dropping it is a true no-op,
-- safe in any environment, prod included.
alter table users
  drop column if exists observance;

-- community / strictness — see header. Live code depends on these until
-- F1-F6 land; this half of the migration is staging-only until then.
alter table users
  drop column if exists community,
  drop column if exists strictness;
