-- 019_profile_edit_events.sql — telemetry on WHAT a profile edit wrote or
-- dropped. Run in BOTH Supabase SQL editors (staging first, then prod).
--
-- WHY: track() records only the outcome NAME ('profile_edit_conversational',
-- 'profile_edit_refused', …), never which rules were involved. The entire bug
-- family in this area is "a term silently disappears" — every instance so far
-- was found by a human noticing a wrong reply, and each one was live for days:
--
--   "allergic to wheat"      flagged wheat, not barley/rye     (coverage gap)
--   "I'm sensitive to dairy" flagged whey_casein only          (found on staging)
--   "I'm vegan now, remove X" dropped the removal entirely     (found by reading code)
--
-- Not one of them would have shown up in `events` as it stands. With these
-- columns, "which terms do users name that we can't track" and "which entry
-- point drops things" are both a group-by.
--
-- SHAPE: one row per RULE (or per dropped term), journey='profile_edit',
-- message_type='system' — the same sentinel and the same "nullable columns,
-- only populated where relevant" posture logAsk/migration 014 established.
-- One message naming three things writes three rows; that is what makes the
-- group-by trivial.
--
-- PRIVACY: edit_rule holds a closed-vocabulary rule id ('peanut',
-- 'category:dairy_free') on every row EXCEPT the untrackable ones, where it
-- holds the food word the user actually typed — which is the whole point of
-- the metric, since we cannot fix coverage for a word we never see. That word
-- is sanitized before it leaves the request (see FOOD_WORD in edit-events.js):
-- lowercased, <= 40 chars, letters/spaces/hyphens only, at most 3 words, or it
-- is replaced with the literal '(other)'. Raw message text still never leaves.

alter table events
  add column if not exists edit_action text,  -- flagged | already_active | unflagged | still_flagged | refused | untrackable
  add column if not exists edit_rule   text,  -- rule id, or a sanitized food word on untrackable rows
  add column if not exists edit_source text;  -- which entry point: conversational | diet_pick | category_ask | picker | …

-- The coverage question: which foods do users keep naming that we can't track?
-- Ordered by how often, so the next watchlist addition is chosen by evidence.
create or replace view untrackable_terms as
select edit_rule as term,
       count(*)                  as times_named,
       count(distinct phone_hash) as users,
       max(created_at)           as last_seen
from events
where journey = 'profile_edit' and edit_action = 'untrackable'
group by 1
order by times_named desc, users desc;

alter view untrackable_terms set (security_invoker = on);
revoke all on untrackable_terms from anon, authenticated;

-- The silent-drop question: per entry point, how much of what users say do we
-- actually apply? A source whose applied share falls is the alarm the bugs
-- above never rang.
create or replace view profile_edit_outcomes as
select edit_source,
       count(*) filter (where edit_action = 'flagged')       as flagged,
       count(*) filter (where edit_action = 'unflagged')     as unflagged,
       count(*) filter (where edit_action = 'already_active') as already_active,
       count(*) filter (where edit_action = 'still_flagged')  as still_flagged,
       count(*) filter (where edit_action = 'refused')        as refused,
       count(*) filter (where edit_action = 'untrackable')    as untrackable
from events
where journey = 'profile_edit'
group by 1 order by 1;

alter view profile_edit_outcomes set (security_invoker = on);
revoke all on profile_edit_outcomes from anon, authenticated;
