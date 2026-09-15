-- prod-check.sql — do real users lose photo scans silently?
--
-- Written 2026-09-15 for P5 (docs/TEST_PLAN_SCAN.md). Staging testing produced
-- a large number of scans that died before any verdict, but every attempt to
-- pin the cause pointed back at the test harness. This is the measurement that
-- settles it, because it uses production traffic instead of synthetic load.
--
-- THE IDEA. A scan that dies mid-flight still logs its analytics event --
-- worker.js's track() fires on dispatch, BEFORE any scan work -- but never
-- writes a scan_history row, which src/scan-history.js writes only once a
-- verdict exists. So:
--
--     image messages received  -  photo scans recorded  =  scans that vanished
--
-- Read-only. Safe to paste and run as one batch. Run in PROD.
--
-- Column names verified against migrations/003_events.sql (events.ts) and
-- migrations/006_scan_history.sql (scan_history.scanned_at, input_kind).

-- 1. THE NUMBER THAT SETTLES IT.
--    Photo messages in vs photo scans that produced a verdict, over 30 days.
--    Close together  -> the staging failures were the harness. Nothing to fix.
--    Big gap         -> real users lose scans, and it needs real work.
select
  (select count(*) from events
    where message_type = 'image'
      and ts > now() - interval '30 days')                  as image_messages,
  (select count(*) from scan_history
    where input_kind in ('label_photo','product_front','barcode')
      and scanned_at > now() - interval '30 days')          as photo_scans_recorded;

-- 2. Same thing day by day, to show whether any gap is steady or a one-off
--    (a bad deploy, an outage) -- a steady gap is the worrying shape.
select
  d::date                                                   as day,
  (select count(*) from events
    where message_type = 'image' and ts::date = d::date)     as image_messages,
  (select count(*) from scan_history
    where input_kind in ('label_photo','product_front','barcode')
      and scanned_at::date = d::date)                        as photo_scans_recorded
from generate_series(now() - interval '14 days', now(), interval '1 day') d
order by day desc;

-- 3. Context, not evidence: how often a barcode is even in frame. If this is
--    high, the decoder is on the hot path for most scans and its cost matters
--    regardless of how query 1 comes out.
select
  count(*)                                                     as photo_scans,
  count(*) filter (where barcode_present)                      as barcode_seen,
  count(*) filter (where barcode_present and upc is not null)  as barcode_decoded
from scan_history
where scanned_at > now() - interval '30 days'
  and input_kind in ('label_photo','product_front','barcode');
