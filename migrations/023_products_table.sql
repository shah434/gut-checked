-- 023_products_table.sql — shared product cache, created empty (same move as
-- 006_scan_history: the table exists so the write path has somewhere to land
-- once it's justified, but nothing reads or writes it yet).
-- Staging and prod use SEPARATE Supabase projects — run this in BOTH SQL editors.
--
-- ── Why this isn't wired up yet ─────────────────────────────────────────────
-- The whole idea only pays off if the SAME product (by barcode) gets scanned
-- by more than one person. That number isn't known — the app hasn't launched.
-- `scan_history.upc` is already populated on every barcode-resolved scan
-- (rebuild-food.js, 4 call sites), so the repeat-scan rate is one query away
-- once there's real traffic — see the query at the bottom of this file. Don't
-- wire a write path here until that query says it's worth it.
--
-- Even when it is: this table only fast-paths the LOOKUP step (skip OFF/Brave
-- for a product already known). It does NOT let a scan skip the Claude call —
-- identity isn't trustworthy until Claude has actually read something, same
-- reasoning as verdict-cache.js's cache-key design. And it must never be
-- fed by a weak source (Brave) — same asymmetry as evaluateVerdict's
-- weakSource capping (2026-08-10): an unverified guess can't be allowed to
-- seed an answer that then gets served to everyone else who scans it.

create table if not exists products (
  upc text primary key,
  product_name text,
  ingredients jsonb not null default '[]'::jsonb,      -- tagged ingredient array, same shape as
                                                          -- taggedIngredients (name/tag/confidence)
  nutriments jsonb,                                      -- normalized per normalizeOff/normalizeUsda
  additives_tags jsonb not null default '[]'::jsonb,
  is_liquid boolean,
  is_concentrate boolean,
  source text not null,             -- off | usda | vision — NEVER brave (weak-source data must
                                     -- never seed a record other users' scans will trust)
  verified_count integer not null default 1,   -- independent scans that agreed with this record
  disputed boolean not null default false,     -- a later scan disagreed; needs review before
                                                 -- being trusted again, never silently overwritten
  first_seen_at timestamptz not null default now(),
  last_verified_at timestamptz not null default now()
);

-- Not user data (no phone number, nothing personal) — same RLS posture as
-- every other table in this project regardless, so a future read path still
-- has to go through the service role rather than being opened up by default.
alter table products enable row level security;
revoke all on products from anon, authenticated;

-- ── The one query that decides whether to build the write path ─────────────
-- If this comes back near-zero, stop here — a shared cache has nothing to
-- cache. If it's meaningful, THEN scope the write path (and pair it with
-- real barcode decoding — today barcode digits are read via a Claude vision
-- call same as everything else, so without local decode this table only
-- saves the OFF/Brave lookup, not the Claude call itself).
-- select upc, count(*) as scans
-- from scan_history
-- where upc is not null and scanned_at > now() - interval '30 days'
-- group by upc
-- having count(*) > 1
-- order by scans desc;

-- Supports the query above at scale; harmless no-op until there's enough
-- data for it to matter.
create index if not exists scan_history_upc on scan_history (upc) where upc is not null;
