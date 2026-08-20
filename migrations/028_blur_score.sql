-- 028_blur_score.sql — C1 (SPEC_SCAN_IMPROVEMENTS): blur telemetry. Staging and
-- prod use SEPARATE Supabase projects — run this in BOTH SQL editors.
--
-- RUN THIS BEFORE DEPLOYING THE CODE THAT WRITES IT. Same ordering rule as
-- migration 022: PostgREST rejects an insert naming a column that does not
-- exist, and it rejects the WHOLE ROW, so a worker deployed ahead of this
-- migration loses every scan_history row — not just the blur score — until it
-- runs. logScanHistory swallows the failure (by design), so the only symptom
-- is `[scan_history] insert_failed status=400` in the tail and a silently
-- empty table.
--
-- The other order is safe: the column is nullable with no default, so a worker
-- still running the old code simply omits it and existing rows stay null —
-- correctly, since nobody measured them.

alter table scan_history add column if not exists blur_score real;

comment on column scan_history.blur_score is
  'Variance-of-Laplacian sharpness of the scan photo, higher = sharper (sharp ~16k, 9x9-blurred ~0.7k, measured 2026-08-20). Null when the image was not decodable JPEG or the scan was a text question. Telemetry only — nothing branches on it yet (C1 v1).';
