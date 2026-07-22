-- 010_jain_variance_backfill.sql — one-time data backfill for the Jain
-- engine migration (Phase 2). Staging and prod use SEPARATE Supabase
-- projects — run this in BOTH SQL editors, staging first.
--
-- CONTEXT: the migration cutover (a separate PR, ships after this backfill
-- is verified) moves Jain off the strictness-level engine onto the
-- structured watchlist engine, defaulting to the STRICTEST ruleset (every
-- variance-point ingredient restricted: potato, other_root_veg, onion,
-- garlic, mushroom, honey, brinjal_figs, yeast_fermented, sprouted_pulses).
-- Existing users whose CURRENT strictness level allows some of these must
-- get an equivalent ingredient_overrides entry backfilled, or their
-- verdicts silently regress on cutover day (the release-gate requirement:
-- "existing Jain users experience zero feature loss").
--
-- MAPPING (derived from strictness.js's THRESHOLD table — see this
-- session's Jain-migration plan for the full derivation):
--   strict (or unset/null strictness) -> NO overrides needed. The new
--     strictest default already matches this level's old behavior exactly.
--   moderate -> allow: other_root_veg, brinjal_figs, yeast_fermented,
--     sprouted_pulses  (everything at old THRESHOLD 2)
--   flex     -> allow: ALL of the above PLUS potato, onion, garlic,
--     mushroom, honey  (everything at old THRESHOLD 2 or 3)
--
-- SEQUENCING: this backfill MUST be run and verified BEFORE the engine-
-- cutover code deploys. Reversed order means moderate/flex users see a
-- real (if brief) verdict regression until the backfill lands.
--
-- SAFE TO RE-RUN: the UPDATE below only touches rows where
-- ingredient_overrides is still the column default ('[]'::jsonb) — running
-- it twice is a no-op the second time, it will never double-append.

-- SCHEMA NOTE (corrected 2026-07-22): both staging AND prod have already
-- dropped the legacy `strictness`/`community` columns (migration 007) --
-- confirmed live by a "column strictness does not exist" error on PROD, not
-- just staging. The queries below read `overlay_strictness` only, no
-- coalesce/fallback needed. (This migration file originally assumed prod
-- still had the old column; that assumption was wrong.)

-- ── STEP 1 — DRY RUN. Run this first. Read the output. Write nothing. ──────
-- One row per Jain user, showing their current level and exactly what
-- ingredient_overrides this migration WOULD write for them.
select
  phone_number,
  religious_overlay,
  overlay_strictness as effective_level,
  ingredient_overrides as current_overrides,
  case overlay_strictness
    when 'moderate' then
      '[{"tag":"other_root_veg","action":"allow"},{"tag":"brinjal_figs","action":"allow"},{"tag":"yeast_fermented","action":"allow"},{"tag":"sprouted_pulses","action":"allow"}]'::jsonb
    when 'flex' then
      '[{"tag":"potato","action":"allow"},{"tag":"other_root_veg","action":"allow"},{"tag":"onion","action":"allow"},{"tag":"garlic","action":"allow"},{"tag":"mushroom","action":"allow"},{"tag":"honey","action":"allow"},{"tag":"brinjal_figs","action":"allow"},{"tag":"yeast_fermented","action":"allow"},{"tag":"sprouted_pulses","action":"allow"}]'::jsonb
    else '[]'::jsonb
  end as would_write_overrides
from users
where religious_overlay = 'jain'
order by effective_level nulls first;

-- ── STEP 2 — THE REAL WRITE. Only run after reviewing Step 1's output. ─────
-- Scoped to moderate/flex only (strict/null need no write — see mapping
-- above) and guarded to untouched rows only (see "SAFE TO RE-RUN" above).
update users
set ingredient_overrides = (
  case overlay_strictness
    when 'moderate' then
      '[{"tag":"other_root_veg","action":"allow"},{"tag":"brinjal_figs","action":"allow"},{"tag":"yeast_fermented","action":"allow"},{"tag":"sprouted_pulses","action":"allow"}]'::jsonb
    when 'flex' then
      '[{"tag":"potato","action":"allow"},{"tag":"other_root_veg","action":"allow"},{"tag":"onion","action":"allow"},{"tag":"garlic","action":"allow"},{"tag":"mushroom","action":"allow"},{"tag":"honey","action":"allow"},{"tag":"brinjal_figs","action":"allow"},{"tag":"yeast_fermented","action":"allow"},{"tag":"sprouted_pulses","action":"allow"}]'::jsonb
  end
)
where religious_overlay = 'jain'
  and overlay_strictness in ('moderate', 'flex')
  and ingredient_overrides = '[]'::jsonb;

-- ── STEP 3 — VERIFY. Re-run Step 1's SELECT; current_overrides should now
-- match would_write_overrides for every moderate/flex row. ─────────────────
--
-- RUN LOG:
-- 2026-07-22 — run against PROD. 115 Jain users total (101 unset, 3 strict,
-- 7 moderate, 4 flex). 11 rows updated (7 moderate + 4 flex), verified —
-- ingredient_overrides matches would_write_overrides exactly for all 11.
-- Staging has zero Jain users (no-op there, nothing to verify against).
