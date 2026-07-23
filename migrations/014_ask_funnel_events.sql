-- 014_ask_funnel_events.sql — P1-71/72 (docs/PRD.md F7). Run in BOTH
-- Supabase SQL editors (staging first, then prod).
--
-- ask_type / ask_outcome: nullable, only populated on the dedicated
-- journey='ask' rows logAsk() writes (src/ask-events.js) — ordinary
-- per-message rows leave both null, same "nullable; only populated where
-- relevant" posture P1-70 already established for the other dimensions.
alter table events
  add column if not exists ask_type    text,
  add column if not exists ask_outcome text;

-- Starter view for the PRD's own cited success criteria (soft-ask accept
-- rate >= 50%, picklist accept rate >= 70%).
create or replace view ask_funnel as
select ask_type,
       count(*) filter (where ask_outcome = 'shown')    as shown,
       count(*) filter (where ask_outcome = 'accepted')  as accepted,
       count(*) filter (where ask_outcome = 'declined')  as declined
from events
where ask_type is not null
group by 1 order by 1;

alter view ask_funnel set (security_invoker = on);
revoke all on ask_funnel from anon, authenticated;
