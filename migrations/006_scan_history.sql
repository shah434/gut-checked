-- 006_scan_history.sql — one row per scan/question (P1-04, docs/PRD.md F0).
-- Table per docs/BUSINESS_PLAN.md §5. Staging and prod use SEPARATE Supabase
-- projects — run this in BOTH SQL editors. No code writes to this table yet
-- (the write point lands with P1-26 in F2) — this migration only creates the
-- table so F2 has somewhere to write.

create table if not exists scan_history (
  id bigint generated always as identity primary key,
  phone text not null references users(phone_number) on delete cascade,
  scanned_at timestamptz not null default now(),
  input_kind text not null,        -- label_photo | product_front | barcode | text_question
  product_name text,               -- from identifyProduct / UPC lookup, null if unresolved
  upc text,
  flagged_tags jsonb not null default '[]'::jsonb,     -- watchlist hits, e.g. ["gelatin","msg"]
  verdict text not null,           -- safe | not_safe | uncertain | disclosure_only
  profile_snapshot jsonb not null default '[]'::jsonb  -- active restrictions at scan time, so
                                                         -- history stays interpretable after the
                                                         -- profile later changes
);

-- `on delete cascade` above is the retention mechanism for account deletion —
-- deleteUser's existing hard-delete of the users row wipes scan_history for
-- free, no code change needed. The separate 12-month ROLLING retention (for
-- users who never delete their account) needs a periodic cleanup job once
-- there's real data to prune — not needed until P1-26 starts writing rows.

create index if not exists scan_history_phone_ts on scan_history (phone, scanned_at);

-- RLS is ON, same posture as events (003_events.sql) — this table is keyed
-- by a real phone number (user data, not analytics), so it gets the same
-- service-role-only access.
alter table scan_history enable row level security;
revoke all on scan_history from anon, authenticated;
