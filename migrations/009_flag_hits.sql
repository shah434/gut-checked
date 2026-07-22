-- 009_flag_hits.sql — per-user discriminator flag counts, drives the P1-40
-- category-ask trigger (docs/PRD.md F4). Staging and prod use SEPARATE
-- Supabase projects — run this in BOTH SQL editors. Additive and idempotent.

alter table users
  add column if not exists flag_hits jsonb not null default '{}'::jsonb;
