-- 018_egg_allergy_backfill.sql — one-time data backfill for the egg-allergy
-- category. Staging and prod use SEPARATE Supabase projects — run this in
-- BOTH SQL editors, staging first.
--
-- CONTEXT: `cross_contamination:egg` ("may contain egg", "processed in a
-- facility with egg") has always existed, but it hung off the `eggless`
-- CATEGORY only. A declared egg allergy was stored as the bare `egg` TAG,
-- which does not reach it. Measured before the fix:
--
--   declared peanut/sesame/soy/shellfish -> "may contain X"   = not_safe
--   declared egg                         -> "may contain egg" = SAFE   <-- wrong
--   a VEGAN who never declared anything  -> "may contain egg" = not_safe
--
-- So the user who explicitly told us about an egg allergy was the one we did
-- not protect. The code fix gives `egg` its own category (watchlist.js) and
-- promoteToCategoryRule now stores a DECLARED egg allergy as `category:egg`,
-- exactly as peanut/tree_nut/sesame/soy/shellfish already were.
--
-- That fixes every FUTURE declaration. This backfill covers users who
-- already declared one and would otherwise stay on the narrow tag until they
-- happened to say it again.
--
-- SEQUENCING: safe in either order relative to the deploy. Adding 'egg' to
-- confirmed_profiles only ever ADDS coverage (it cannot un-flag anything),
-- and the old restricted_ingredients entry stays put and keeps working.
--
-- SAFE TO RE-RUN: guarded on 'egg' not already being in confirmed_profiles,
-- so a second run is a no-op and it can never double-append.
--
-- NOTE ON restricted_ingredients: deliberately left alone. The tag entry is
-- harmless once the category is confirmed (profile-view.js de-duplicates a
-- tag that is also a confirmed category — verified), and it carries the
-- original `confirmed_at`, which is the date "my profile" shows for that
-- rule. Deleting it would silently reset the user's allergy to today's date.

-- ── STEP 1 — DRY RUN. Run this first. Read the output. Write nothing. ──────
-- Every user carrying a personal egg rule, and whether they'd be updated.
select
  phone_number,
  base_diet,
  confirmed_profiles,
  restricted_ingredients,
  (confirmed_profiles ? 'egg')  as already_has_category,
  (confirmed_profiles ? 'egg') = false as would_update
from users
where restricted_ingredients @> '[{"tag":"egg"}]'::jsonb
order by would_update desc;

-- Sanity check on the blast radius before writing:
select count(*) as rows_that_would_update
from users
where restricted_ingredients @> '[{"tag":"egg"}]'::jsonb
  and (confirmed_profiles ? 'egg') = false;

-- ── STEP 2 — THE REAL WRITE. Only run after reviewing Step 1's output. ─────
update users
set confirmed_profiles = coalesce(confirmed_profiles, '[]'::jsonb) || '["egg"]'::jsonb
where restricted_ingredients @> '[{"tag":"egg"}]'::jsonb
  and (confirmed_profiles ? 'egg') = false;

-- ── STEP 3 — VERIFY. Re-run Step 1's SELECT. every row should now show
-- already_has_category = true, would_update = false. ──────────────────────
--
-- Then confirm live: as one of those users, scan or describe a product whose
-- label says "may contain egg" — it must now come back not_safe, where it
-- previously came back safe.
--
-- RUN LOG:
-- (not yet run — fill in date, environment, and row count when you do)
