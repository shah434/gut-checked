-- 022_scan_lookup_metrics.sql — the three numbers that gate what gets built
-- next. Staging and prod use SEPARATE Supabase projects — run this in BOTH
-- SQL editors.
--
-- RUN THIS BEFORE DEPLOYING THE CODE THAT WRITES IT. Not interchangeable:
-- PostgREST rejects an insert naming a column that does not exist, and it
-- rejects the WHOLE ROW, so a worker deployed ahead of this migration loses
-- every scan_history row — not just the three new fields — until it runs.
-- logScanHistory swallows the failure (by design, it must never break a
-- verdict), so the only symptom is `[scan_history] insert_failed status=400`
-- in the tail and a silently empty table.
--
-- The other order is safe: all three columns are nullable with no default, so
-- a worker still running the old code simply omits them and existing rows
-- stay null — correctly, since nobody measured them.
--
-- Why these three cannot be derived from what scan_history already stores:
--
--   barcode_present — the existing `upc` column only holds barcodes that
--     PASSED the checksum, so a barcode the user aimed at and we failed to
--     decode looks identical to no barcode at all. Those are opposite
--     conclusions: one says ship a real decoder (zxing-wasm), the other says
--     barcode scanning is not how people use this and the effort belongs
--     elsewhere. Today one row answers for both.
--
--   lookup_source — input_kind collapses OpenFoodFacts-by-name and Brave web
--     search into a single 'product_front', so there is currently no way to
--     ask how often the free structured source beat the paid web one. That
--     ratio is the entire case for or against building the products table.
--
--   split_gate — 'clean' means the local split held and the scan took the
--     cheap path. Anything else is the splitter asking for the raw label.
--     The DISTRIBUTION of reasons is the point, not the rate: one recurring
--     reason is a bug worth fixing, reasons spread evenly across every value
--     mean the approach itself does not hold on real labels.

alter table scan_history add column if not exists barcode_present boolean;
alter table scan_history add column if not exists lookup_source text;
alter table scan_history add column if not exists split_gate text;

comment on column scan_history.barcode_present is
  'A barcode was DETECTED on the photo, before the checksum ran. Distinct from `upc`, which is only set when the checksum passed.';
comment on column scan_history.lookup_source is
  'Which rank answered: label | upc | off_name | brave. Null when nothing resolved, or on a text question.';
comment on column scan_history.split_gate is
  'clean = the local split held and no raw label was sent. Otherwise the gate reason (dropped_tags:X, warn:X, single_long_item, fragment_hyphen, truncated_tail, unusable). Null when the splitter did not run (Brave, or a label photo read directly).';

-- Partial, because the interesting slice is always "scans where we tried a
-- lookup" — the label-photo majority resolves without one and would otherwise
-- dominate every scan of this index.
create index if not exists scan_history_lookup_source
  on scan_history (lookup_source, scanned_at)
  where lookup_source is not null;

-- ── The three queries this migration exists to make answerable ─────────────
-- Kept here rather than in a separate doc so they can't drift from the
-- columns. Each is scoped to photo scans, since text questions never reach a
-- lookup and would only dilute the denominators.

-- 1. Barcode-present rate, and how many of those we could actually decode.
--    If present is high and decoded is low, a real decoder (zxing-wasm) is
--    worth building. If present itself is low, it is not.
-- select
--   count(*) filter (where barcode_present)                          as barcode_seen,
--   count(*) filter (where barcode_present and upc is not null)      as barcode_decoded,
--   count(*)                                                         as photo_scans
-- from scan_history
-- where input_kind in ('barcode','product_front','label_photo')
--   and scanned_at > now() - interval '30 days';

-- 2. Where ingredients actually came from. The off_name : brave ratio is the
--    case for or against caching structured records ourselves.
-- select lookup_source, count(*), round(100.0 * count(*) / sum(count(*)) over (), 1) as pct
-- from scan_history
-- where lookup_source is not null and scanned_at > now() - interval '30 days'
-- group by lookup_source order by count(*) desc;

-- 3. Split gate distribution. Anything other than 'clean' spent the extra
--    ~120 tokens; a reason that recurs is a splitter bug with a name.
-- select split_gate, count(*)
-- from scan_history
-- where split_gate is not null and scanned_at > now() - interval '30 days'
-- group by split_gate order by count(*) desc;
