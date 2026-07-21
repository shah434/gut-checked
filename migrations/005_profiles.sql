-- 005_profiles.sql — pivot profile columns (P1-03, docs/PRD.md F0).
-- Staging and prod use SEPARATE Supabase projects — run this in BOTH SQL
-- editors (staging first for live pivot-mode testing, prod before the prod
-- deploy that starts reading these columns). Safe to run more than once —
-- every ADD COLUMN and UPDATE below is idempotent.

alter table users
  add column if not exists base_diet              text default 'vegetarian',
  add column if not exists religious_overlay       text default null,  -- jain | satvik | halal | swaminarayan | nong
  add column if not exists overlay_strictness      text default null,  -- strict | moderate | flex
  add column if not exists restricted_ingredients  jsonb not null default '[]'::jsonb,
  add column if not exists ingredient_overrides    jsonb not null default '[]'::jsonb,
  add column if not exists declined_asks           jsonb not null default '[]'::jsonb,
  add column if not exists confirmed_profiles      jsonb not null default '[]'::jsonb,
  add column if not exists acquired_via            text default 'organic';

-- Backfill existing users. base_diet needed no UPDATE — the column DEFAULT
-- above already back-filled every existing row to 'vegetarian' at ADD
-- COLUMN time (Postgres applies a scalar DEFAULT to existing rows).

-- Jain and BAPS/Swaminarayan are the two communities live today (see
-- docs/ARCHITECTURE_AUDIT.md) — the BAPS pathway is kept, not dead code, and
-- becomes the `swaminarayan` row of the religious_overlay enum here.
update users set religious_overlay = 'jain'
  where community = 'jain' and religious_overlay is null;
update users set religious_overlay = 'swaminarayan'
  where community = 'baps' and religious_overlay is null;

-- overlay_strictness mirrors the existing strictness column for anyone who
-- has one set — both communities ask a strictness question today, not just
-- Jain (see onboarding.js getStrictnessButtons).
update users set overlay_strictness = strictness
  where strictness is not null and overlay_strictness is null;

-- community, strictness, observance are NOT dropped here — migration 007
-- drops them in Phase 2, after this backfill is verified in prod (PRD §3 F0).
