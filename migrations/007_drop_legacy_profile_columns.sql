-- 007_drop_legacy_profile_columns.sql — drop community, strictness, observance
-- (P1-03, docs/PRD.md F0). PRD says this runs in Phase 2, after the 005
-- backfill is verified in prod AND every call site is rewired off these
-- columns (F1-F6). It is being run early, in STAGING ONLY, per an explicit
-- decision to accept the consequence: the deployed worker code still reads
-- user.community and user.strictness on every message (BAPS/Jain routing,
-- verdict thresholds via profiles.js) — this WILL break staging's food
-- verdicts and community-based journeys until that code is rewired to read
-- religious_overlay / overlay_strictness instead.
--
-- DO NOT run this against prod. Prod still serves real users on the
-- current code — dropping these columns there breaks the live bot.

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
