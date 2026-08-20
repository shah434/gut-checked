-- scan-metrics.sql — B1 (SPEC_SCAN_IMPROVEMENTS 2026-08-20): the four numbers
-- that decide whether coverage or accuracy is the real bottleneck, and whether
-- B2 (name canonicalization + cache) is worth building.
--
-- Run in BOTH staging and prod Supabase SQL editors. Every statement is a
-- read-only SELECT — safe to paste and run as one batch; each query's result
-- set is returned in order. Queries 1-3 live in migrations/022 and are kept
-- here so the whole decision set is in one place. Query 4 (repeat rate) is new.

-- 0. CONFIRM THE ENUM FIRST. The 022 comment lists label | upc | off_name |
-- brave, but MEMORY.md §7h says USDA paths also write usda_upc / usda_name.
-- If this returns values 022's comment does not mention, the migration comment
-- is stale — read the coverage numbers in query 2 with the REAL values.
select distinct lookup_source
from scan_history
where lookup_source is not null;

-- 1. Branch A/B split — which input mode actually dominates (MEMORY.md §6).
--    product_front is branch B (no readable panel); label_photo is branch A.
select input_kind, count(*)
from scan_history
where scanned_at > now() - interval '30 days'
group by input_kind order by count(*) desc;

-- 2. Where ingredients actually came from (022 query 2).
--    A high brave share = low OFF/USDA coverage = coverage work matters more
--    than anything else in the spec; a low brave share = accuracy work wins.
select lookup_source, count(*), round(100.0 * count(*) / sum(count(*)) over (), 1) as pct
from scan_history
where lookup_source is not null and scanned_at > now() - interval '30 days'
group by lookup_source order by count(*) desc;

-- 3. Barcode present vs decoded (022 query 1).
--    present high + decoded low -> A1/A2/A3 are the right place to spend.
--    present low itself -> they are not.
select
  count(*) filter (where barcode_present)                          as barcode_seen,
  count(*) filter (where barcode_present and upc is not null)      as barcode_decoded,
  count(*)                                                         as photo_scans
from scan_history
where input_kind in ('barcode','product_front','label_photo')
  and scanned_at > now() - interval '30 days';

-- 4. Repeat rate across distinct products (NEW — decides B2).
--    If the top ~200 identities cover most scans, B2 (name canonicalization)
--    pays off; a flat tail means it is nearly worthless and should not be built.
select coalesce(upc, product_name) as identity, count(*)
from scan_history
where scanned_at > now() - interval '30 days'
group by 1 order by count(*) desc limit 200;

-- 5. (C1, only after migration 028 has run) How often are scans blurry?
--    blur_score is variance-of-Laplacian: sharp ~16k, 9x9-blurred ~0.7k.
--    The DECISION on a hard "skip + retake" gate depends on how many scans
--    sit below ~1k — a score to watch once the column has rows, not a gate.
select
  count(*)                                                                       as photo_scans_with_score,
  count(*) filter (where blur_score is not null and blur_score < 200)            as deep_blur,
  count(*) filter (where blur_score is not null and blur_score < 1000)           as very_likely_blurry,
  -- avg() of a `real` column is double precision, which round(x, n) does not
  -- accept — cast to numeric first (the other round() in this file already
  -- operates on numeric from `100.0 *`, which is why it needs no cast).
  round(avg(blur_score) filter (where blur_score is not null)::numeric, 0)       as avg_score
from scan_history
where input_kind in ('barcode','product_front','label_photo')
  and scanned_at > now() - interval '30 days';

