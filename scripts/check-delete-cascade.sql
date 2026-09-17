-- check-delete-cascade.sql — fills test-plan row 12.3.1.
--
-- Run in BOTH Supabase SQL editors (staging and prod are separate projects).
--
-- Why this is a query and not a live test: after B16 (migration 030 had never
-- been applied in either environment and failed silently for three weeks), a
-- migration existing in migrations/ is NOT evidence it ran. 006_scan_history
-- DECLARES `on delete cascade`; only the catalogue proves it is there.

-- 1. Is the cascade actually on the live table?
select
  tc.constraint_name,
  kcu.column_name,
  rc.delete_rule            -- must read CASCADE
from information_schema.table_constraints tc
join information_schema.key_column_usage kcu
  on kcu.constraint_name = tc.constraint_name
join information_schema.referential_constraints rc
  on rc.constraint_name = tc.constraint_name
where tc.table_name = 'scan_history'
  and tc.constraint_type = 'FOREIGN KEY';

-- 2. Any scan_history row whose account no longer exists?
--    Expected: 0. Anything here outlived a deletion.
select count(*) as orphaned_scans
from scan_history sh
left join users u on u.phone_number = sh.phone
where u.phone_number is null;

-- 3. The same question for the four phone-keyed tables that do NOT cascade
--    and are cleaned up in code by deleteUser (database.js:307).
--    Expected: 0 for each.
--
--    NOTE the column name. These four use `phone_number`; scan_history above
--    uses plain `phone`. That inconsistency is real and cost a failed run.
select 'why_snapshots'   as tbl, count(*) as orphaned from why_snapshots   s left join users u on u.phone_number = s.phone_number where u.phone_number is null
union all select 'select_sessions', count(*) from select_sessions s left join users u on u.phone_number = s.phone_number where u.phone_number is null
union all select 'rule_undos',      count(*) from rule_undos      s left join users u on u.phone_number = s.phone_number where u.phone_number is null
union all select 'pending_photos',  count(*) from pending_photos  s left join users u on u.phone_number = s.phone_number where u.phone_number is null;
