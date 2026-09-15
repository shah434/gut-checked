-- Does the barcode-decoder failure happen to REAL users in production?
--
-- A scan that dies in the decoder still logs its analytics event (worker.js
-- track() fires on dispatch, before any scan work) but never writes a
-- scan_history row (src/scan-history.js, written only after a verdict).
-- So: image events with no matching scan = scans that started and vanished.
--
-- Run in the PROD Supabase SQL editor. Read-only.

-- 1. THE NUMBER THAT SETTLES IT.
--    Photo messages received vs photo scans that produced a verdict.
--    A big gap = silent failures are real in production.
--    A small gap = the staging failures are an artifact of the test hook.
select
  date_trunc('day', e.created_at)::date            as day,
  count(*)                                         as image_messages,
  (select count(*) from scan_history s
     where s.scanned_at::date = date_trunc('day', e.created_at)::date) as scans_recorded
from events e
where e.message_type = 'image'
  and e.created_at > now() - interval '30 days'
group by 1
order by 1 desc;

-- 2. Same thing as one ratio over the whole window.
select
  (select count(*) from events
     where message_type = 'image' and created_at > now() - interval '30 days')  as image_messages,
  (select count(*) from scan_history
     where scanned_at > now() - interval '30 days')                             as scans_recorded;

-- 3. Context: how often a barcode is even in frame, and how often it decodes.
--    If barcode_present is high, the decoder is on the hot path for most scans.
select
  count(*)                                                     as photo_scans,
  count(*) filter (where barcode_present)                      as barcode_seen,
  count(*) filter (where barcode_present and upc is not null)  as barcode_decoded
from scan_history
where scanned_at > now() - interval '30 days';
