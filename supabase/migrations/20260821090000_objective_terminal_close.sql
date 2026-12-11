-- 2026-08-21 · U4: no objective could ever reach a terminal state on the
-- live plane. The only objectives status write in supabase/functions was
-- advance's open→'executing' (workspace/index.ts) — and even if code had
-- tried to close one, the check constraint below did not ADMIT the status
-- the UI renders as done: src/lib/objective-presentation.js renders
-- 'achieved' (OS.runtime, ObjectivesView, founder-next and living-loop all
-- treat achieved/failed/cancelled as closed), while the original check
-- allowed 'completed' — a word no UI renders. This migration makes the
-- honest close representable, three pieces:
--
--   · admit 'achieved' in the status check. Every previously legal value
--     stays legal — no existing row is stranded.
--   · outcome_summary text — the sentence the UI already reads
--     (objectiveWaitingOn falls back to it for achieved and failed).
--   · outcome_evidence jsonb — the verdict id(s) / denial approval id, so
--     a close is wired to EVIDENCE a founder can audit, never to a
--     worker's or a model's opinion. There was no existing jsonb column on
--     objectives to reuse, which is why this is a migration and not a code
--     change alone.
--
-- Nothing here closes anything by itself. workspace advance writes the
-- close only from a verdicts row (independent PASS, verify/index.ts) or a
-- founder-denied recovery escalation, and records which one it was.

alter table public.objectives
  drop constraint if exists objectives_status_check;
alter table public.objectives
  add constraint objectives_status_check
  check (status in (
    'open', 'planning', 'executing', 'blocked',
    'completed', 'achieved', 'failed', 'cancelled'
  ));

alter table public.objectives
  add column if not exists outcome_summary text,
  add column if not exists outcome_evidence jsonb;
