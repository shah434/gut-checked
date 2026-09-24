-- 031_rule_advisory_warn.sql — docs/SPEC_MAY_CONTAIN_ASK_2026-09-24.md (issue #121).
-- Staging and prod use SEPARATE Supabase projects — run this in BOTH SQL
-- editors, and run it BEFORE the code that uses it ships to either.
--
-- Unlike 028-030, a wrong order here is not a hazard: every write of these
-- columns is gated on the column being present (profile-edit.js's
-- ADVISORY_WARN_FIELD, same pattern as rule_added_at / migration 017), and
-- the "may contain" question is never asked where the answer couldn't be
-- saved. The order is still the right one — without the column the feature
-- is simply off.
--
-- What this is for: a user with a declared allergy can choose to have
-- "may contain X" / shared-facility lines shown as a ⚠️ warning instead of a
-- ❌. Stored PER RULE, keyed by rule id ('category:peanut'), value = when the
-- user chose it. A missing key means strict (❌), which is the default.
-- The timestamp is the durable record of the choice — the PRD's P1-82
-- exception points here, not at the best-effort events table.
alter table users
  add column if not exists rule_advisory_warn jsonb not null default '{}'::jsonb;

-- Undo puts the answer back along with the rule it belonged to. Rows written
-- before this migration read as '{}' and restore strict — the safe direction.
alter table rule_undos
  add column if not exists advisory_warn jsonb not null default '{}'::jsonb;
