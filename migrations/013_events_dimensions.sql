-- 013_events_dimensions.sql — P1-54 + P1-70 (docs/PRD.md F5/F7). Run in BOTH
-- Supabase SQL editors (staging first, then prod).
--
-- 1. acquired_via on users — infra for P1-54 (default 'organic' already set
--    by migration 005; nothing to add here, createUser now stamps a real
--    slug when one is derivable from the signup message).
--
-- 2. events gains base_diet, overlay (renamed from community — the pivot's
--    actual naming, promised by the comment at worker.js's track() since
--    migration 003), and acquired_via. Safe rename: neither starter view
--    (daily_actives, weekly_journey_mix, weekly_retention) references the
--    community/overlay column at all.
--
-- verdict/flagged_tags/input_kind are DELIBERATELY not duplicated onto
-- events — scan_history (migration 006, P1-26) already carries all three
-- per scan, keyed by phone + timestamp. Duplicating them here would be pure
-- redundancy for no analytical gain the join can't already answer.
alter table events rename column community to overlay;
alter table events
  add column if not exists base_diet    text,
  add column if not exists acquired_via text;
