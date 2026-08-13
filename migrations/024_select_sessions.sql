-- 024_select_sessions.sql — the hosted multi-select form's link table
-- (PRD-select-form.md). Staging and prod use SEPARATE Supabase projects —
-- run this in BOTH SQL editors, and run it BEFORE any of this feature's
-- code ships to either (PRD §12.0): if the code sends a column this table
-- doesn't have yet, Postgres rejects the whole PATCH, silently dropping
-- every rule in that submission while the page still says "Saved".
--
-- New table, not a users column — a select session is a short-lived object
-- with its own lifecycle (leased, committed, expired, purged) that has
-- nothing to do with the user row's own write path, and giving it a table
-- means the purge cron (§9.5) can delete rows outright instead of hunting
-- through users for stale JSON.
--
-- One row per link. `token` is the only thing the URL carries (PRD §9: the
-- phone number never appears in the URL) — looking it up is the entire
-- session mechanism.
create table if not exists select_sessions (
  token         text primary key,
  phone_number  text not null,

  -- 'scan' | 'profile_edit' — decided when the link is made and never
  -- re-derived, so the page can't pick up a scan it wasn't opened from
  -- (PRD §3.5: "scan context never leaks into profile-edit mode").
  mode          text not null check (mode in ('scan', 'profile_edit')),

  -- The rendered prefill (screen 1/2/3 rows, checked/highlighted state,
  -- both traditions' variance points) — PRD §9.4: read once at CTA-send
  -- time so opening the link costs one lookup, not two. Blanked to '{}' the
  -- moment the save commits (PRD §9.5) — this is the one column that can
  -- hold someone's allergy list, and it has no reason to outlive the save.
  prefill       jsonb not null default '{}'::jsonb,

  -- Lease-then-commit (PRD §7.3). NULL = not currently leased. Set right
  -- before the one updateUser call, cleared again on any failure — that's
  -- what lets a failed save retry on the SAME link instead of dying with it.
  leased_at     timestamptz,

  -- Set only once the verified write (PRD §7.4) has actually landed. A spent
  -- link has completed_at set; "already used" (§8) means this is non-null,
  -- not that expires_at has passed.
  completed_at  timestamptz,

  created_at    timestamptz not null default now(),
  -- 12h, not 24h (PRD §9): WhatsApp only allows a normal send within 24h of
  -- the user's last message, and that clock starts at nearly the same
  -- moment as this one — 12h keeps every save inside the window we can
  -- still confirm in.
  expires_at    timestamptz not null
);

-- Token lookup is the only read path this table has (PRD §9.6: a bad token,
-- an expired token and a used token all render identically, so the lookup
-- always runs — this index is what keeps that lookup cheap even under the
-- junk-request load §9.3 is rate-limiting against).
create index if not exists select_sessions_token_idx on select_sessions (token);

-- "One live link per person" (PRD §9) — creating a new one expires any
-- earlier unused link for the same phone, found via this index at send time.
create index if not exists select_sessions_phone_idx on select_sessions (phone_number)
  where completed_at is null;

-- Purge cron (PRD §9.5): the existing */15 cron in scheduled() deletes rows
-- past expires_at + 7 days. The 7-day grace is for "did my link work?"
-- support questions — by then prefill is long since blanked, so nothing
-- personal survives to answer with, only the token and the timestamps.
create index if not exists select_sessions_expires_idx on select_sessions (expires_at);
