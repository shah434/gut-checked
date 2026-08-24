-- 029_paused.sql — SPEC_ANSWER_ENGINE_2026-08-21.md §6.1 (pause/resume).
-- Staging and prod use SEPARATE Supabase projects — run this in BOTH SQL
-- editors, and run it BEFORE the code that reads/writes it ships to either
-- (same ordering rule as migration 028: a worker writing a column that
-- doesn't exist yet gets the WHOLE row rejected by PostgREST).
--
-- What this is for: "stop messaging me" today only has one answer —
-- `delete me`, which wipes the profile and every scan to silence a
-- reminder. This column lets a user stop OUTBOUND messages (reminders)
-- without losing anything. It does NOT stop the app from answering a
-- message the user themselves just sent — pausing is about what we send
-- unprompted, not about refusing to reply. See reminders.js's
-- dispatchDueReminders, the only reader.

alter table users add column if not exists paused boolean not null default false;

comment on column users.paused is
  'Set by the "stop"/"pause" keyword (commands.js), cleared by "start"/"resume". dispatchDueReminders (reminders.js) skips a paused user''s due reminders — marks them sent without sending, same skip pattern already used for a closed WhatsApp session. Nothing else in the app checks this column, ON PURPOSE (decided 2026-08-21, see SPEC_ANSWER_ENGINE_2026-08-21.md §6.1): a paused user who sends a photo or a question still gets answered normally, AND still sees the ordinary [0,3,8] profiling ask (ask-ledger.js) riding on that reply if one is due. Pause means "stop the app from starting a conversation on its own" (reminders) — a profiling ask only ever attaches to a reply the user themselves triggered by scanning, so it is not something pause is meant to silence, and suppressing it would also interfere with ask-ledger''s own silence-is-a-signal backoff counter for a reason unrelated to the ask itself.';
