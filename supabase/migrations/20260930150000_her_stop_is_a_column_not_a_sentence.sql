-- THEIR STOP IS A COLUMN, NOT A SENTENCE (TECH-DEBT E5).
--
-- `cancel_mission` (functions/workspace/index.ts) records a founder's stop as
-- `status = 'failed'`, the only terminal word this plane has for it, and
-- `advance` must not read that as a failure: it holds the work and asks them
-- (`founderStopped`, functions/_shared/super-agent-observe-edge.ts). Until this
-- file the only mark that told the two apart was prose — the summary
-- "Stopped by <their email> — reason" — and the observer found it with a regex.
-- A worker's own close summary could imitate that sentence, and the day anyone
-- reworded it every stop the user made would have been retried as a failure, with
-- no test able to tell.
--
-- `founder_stopped_at` is the marker. `cancel_mission` alone writes it, as the
-- service role, after the owner gate and the person check; RLS denies browser
-- roles every write to `missions` (20260813023000), and no worker door —
-- `report`'s steps and close, `close_mission` — names it. When the column is
-- read, it decides: set is their stop, null is not, whatever the summary says.
--
-- THE BACKFILL. Rows their stops wrote before this file carry the sentence and a
-- null column. They are marked here, once, by the same pattern the observer
-- used (`^Stopped by [^\s@]+@[^\s@]+`, spelled in POSIX classes), with the
-- time the row was last written, which is the stop's own `updated_at`.
--
-- DEPLOY ORDER. Functions and migrations ship on two commands. Edge first: the
-- stop write and the `advance` read both meet a missing column by name, retry
-- without it (`isMissingFounderStopColumn`), and the observer falls back to
-- the sentence for rows that carry no column — and this backfill then marks
-- those rows too. Migration first: an Edge that predates this file keeps
-- reading the sentence, but a stop it writes after this backfill ran leaves
-- the column null. If the migration is applied first, re-run the `update`
-- below once after the Edge deploy; it is idempotent (`is null`).

alter table public.missions
  add column if not exists founder_stopped_at timestamptz;

comment on column public.missions.founder_stopped_at is
  'Set by cancel_mission alone: the founder stopped this mission. Read by advance (founderStopped) so their stop is held and asked about, never retried as a failure. Null is not a stop.';

update public.missions
   set founder_stopped_at = updated_at
 where founder_stopped_at is null
   and status = 'failed'
   and summary ~ '^Stopped by [^[:space:]@]+@[^[:space:]@]+';
