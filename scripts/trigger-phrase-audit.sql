-- trigger-phrase-audit.sql — real phrasing for the answer-engine trigger
-- lists (SPEC_ANSWER_ENGINE_2026-08-21.md Appendix A), which were written
-- from judgement because the `events` analytics table carries no message
-- text by design (events.js). It was wrong to conclude from that that NO
-- text is saved anywhere — `users.history_1_q/2_q/3_q` is real message
-- text, per user, and this is a live read against it.
--
-- Run in BOTH staging and prod Supabase SQL editors. Every statement is a
-- read-only SELECT.
--
-- Two honest limits on what this can show, not fixable by a better query:
--   1. It's a ROLLING 3-slot window per user, not a log — this shows only
--      each user's most recent few messages, not their full history. A
--      question asked, then buried under 3 later messages, is already gone.
--   2. This is live conversation content on real users' rows, not an
--      anonymized table — read it, use it to widen the trigger lists, don't
--      copy raw rows out of the SQL editor into anything that leaves it.

-- 1. Every non-null recent question, most recent first — the raw material.
-- Skim this by hand for phrasings the current trigger lists would miss:
-- who-are-you/trust/privacy (About, §2.2), personal-health (§2.1),
-- "how much" (§4), "which one"/compare (§5), "why do X avoid Y" (§3).
select phone_number, history_1_q as q, last_message_at
from users
where history_1_q is not null and history_1_q <> ''
order by last_message_at desc
limit 500;

-- 2. Cheap keyword pre-filter for the SAME question families, across all
-- three history slots — narrows the skim in query 1 down to the messages
-- actually worth reading closely first.
select phone_number, 1 as slot, history_1_q as q from users where history_1_q ~* '\y(who|are you|bot|ai|robot|trust|accurate|data|safe|private)\y'
union all
select phone_number, 2, history_2_q from users where history_2_q ~* '\y(who|are you|bot|ai|robot|trust|accurate|data|safe|private)\y'
union all
select phone_number, 3, history_3_q from users where history_3_q ~* '\y(who|are you|bot|ai|robot|trust|accurate|data|safe|private)\y'
order by phone_number, slot;

select phone_number, 1 as slot, history_1_q as q from users where history_1_q ~* '\y(pregnant|diabetic|diabetes|blood pressure|bp|cholesterol|thyroid|kidney|liver|doctor|medication|prescription)\y'
union all
select phone_number, 2, history_2_q from users where history_2_q ~* '\y(pregnant|diabetic|diabetes|blood pressure|bp|cholesterol|thyroid|kidney|liver|doctor|medication|prescription)\y'
union all
select phone_number, 3, history_3_q from users where history_3_q ~* '\y(pregnant|diabetic|diabetes|blood pressure|bp|cholesterol|thyroid|kidney|liver|doctor|medication|prescription)\y'
order by phone_number, slot;

select phone_number, 1 as slot, history_1_q as q from users where history_1_q ~* '\y(how much|how many|quantity|little|limit|moderation|bite)\y'
union all
select phone_number, 2, history_2_q from users where history_2_q ~* '\y(how much|how many|quantity|little|limit|moderation|bite)\y'
union all
select phone_number, 3, history_3_q from users where history_3_q ~* '\y(how much|how many|quantity|little|limit|moderation|bite)\y'
order by phone_number, slot;

select phone_number, 1 as slot, history_1_q as q from users where history_1_q ~* '\y(compare|versus|\bvs\b|which one|which is|better|difference)\y'
union all
select phone_number, 2, history_2_q from users where history_2_q ~* '\y(compare|versus|\bvs\b|which one|which is|better|difference)\y'
union all
select phone_number, 3, history_3_q from users where history_3_q ~* '\y(compare|versus|\bvs\b|which one|which is|better|difference)\y'
order by phone_number, slot;

select phone_number, 1 as slot, history_1_q as q from users where history_1_q ~* '\y(why (do|does|is|cant|can''t))\y'
union all
select phone_number, 2, history_2_q from users where history_2_q ~* '\y(why (do|does|is|cant|can''t))\y'
union all
select phone_number, 3, history_3_q from users where history_3_q ~* '\y(why (do|does|is|cant|can''t))\y'
order by phone_number, slot;

-- 3. What's currently falling to Claude with no deterministic answer at
-- all — no journey filter is possible (events carries no text to join on),
-- so this is a proxy: text-shaped questions that name none of the app's
-- own keywords (sunset/sunrise/restaurant/fast/tithi/scan), which is where
-- an unmatched "who are you" or "how much" would most likely be hiding.
select phone_number, history_1_q as q, last_message_at
from users
where history_1_q is not null and history_1_q <> ''
  and history_1_q !~* '\y(sunset|sunrise|restaurant|fast|tithi|scan|delete|profile|reminder)\y'
order by last_message_at desc
limit 300;
