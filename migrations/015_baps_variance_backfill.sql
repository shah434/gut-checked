-- 015_baps_variance_backfill.sql — one-time data backfill for the BAPS
-- strictness-removal migration (PR 2 of 3). Staging and prod use SEPARATE
-- Supabase projects — run this in BOTH SQL editors, staging first.
--
-- CONTEXT: the migration cutover (a separate PR, ships after this backfill
-- is verified) removes BAPS's strict/moderate/flexible strictness levels
-- entirely, defaulting to the STRICTEST ruleset (onion/garlic always
-- flagged — this is already true today for image scans, see PR 1's
-- investigation notes; this backfill is about not regressing existing
-- Flexible users the moment text questions ALSO stop honoring their level).
-- Existing users whose CURRENT overlay_strictness allowed onion/garlic must
-- get an equivalent ingredient_overrides entry backfilled, or they'd see a
-- real regression on cutover day.
--
-- MAPPING (derived from prompts.js's RULES_BAPS prose — the BAPS
-- equivalent of the Jain THRESHOLD table this mirrors, migration 010):
--   strict/moderate (or unset/null) -> NO overrides needed. RULES_BAPS's
--     own prose treats moderate the same as strict for onion/garlic ("not
--     permitted" / "not permitted — flag obvious sources") — no finer
--     distinction the new engine's binary allow/block can express, and the
--     strictest default already matches this outcome.
--   flex -> allow: onion, garlic  (RULES_BAPS: "flexible: permitted")
--
-- SEQUENCING: this backfill MUST be run and verified BEFORE the engine-
-- cutover PR deploys. Reversed order means Flexible users see a real (if
-- brief) verdict regression until the backfill lands.
--
-- SAFE TO RE-RUN: the UPDATE below only touches rows where
-- ingredient_overrides is still the column default ('[]'::jsonb) — running
-- it twice is a no-op the second time, it will never double-append.

-- ── STEP 1 — DRY RUN. Run this first. Read the output. Write nothing. ──────
select
  phone_number,
  religious_overlay,
  overlay_strictness as effective_level,
  ingredient_overrides as current_overrides,
  case overlay_strictness
    when 'flex' then
      '[{"tag":"onion","action":"allow"},{"tag":"garlic","action":"allow"}]'::jsonb
    else '[]'::jsonb
  end as would_write_overrides
from users
where religious_overlay = 'swaminarayan'
order by effective_level nulls first;

-- ── STEP 2 — THE REAL WRITE. Only run after reviewing Step 1's output. ─────
-- Scoped to flex only (strict/moderate/null need no write — see mapping
-- above) and guarded to untouched rows only (see "SAFE TO RE-RUN" above).
update users
set ingredient_overrides =
  '[{"tag":"onion","action":"allow"},{"tag":"garlic","action":"allow"}]'::jsonb
where religious_overlay = 'swaminarayan'
  and overlay_strictness = 'flex'
  and ingredient_overrides = '[]'::jsonb;

-- ── STEP 3 — VERIFY. Re-run Step 1's SELECT; current_overrides should now
-- match would_write_overrides for every flex row. ──────────────────────────
--
-- RUN LOG:
-- 2026-07-23 — dry run (Step 1) on staging: 1 row, a manual test account
-- with effective_level=null and a pre-existing garlic override from PR 1
-- testing — would_write_overrides=[] (no flex level set), and the row
-- already has a non-empty ingredient_overrides, so Step 2's WHERE guard
-- would skip it entirely regardless. Confirmed via a follow-up query that
-- prod has ZERO users with religious_overlay='swaminarayan' (and no legacy
-- `community` column exists on prod to check either — already dropped,
-- same as the Jain migration found). No real BAPS users on either
-- environment — Step 2 is a confirmed no-op, not run for real; there is
-- nothing to regress, so PR 3's cutover can proceed without waiting on any
-- backfill verification.
