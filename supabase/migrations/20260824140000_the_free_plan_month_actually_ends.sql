-- "3 STARTED RUNS PER MONTH" NEVER RESET.
--
-- `public.workspaces` carries `runs_used integer not null default 0` and NO period
-- key. Nothing zeroes it: the only writers are `reserve_mission_run` (+1),
-- `release_mission_run` (-1, on an enqueue that created nothing), the signup
-- INSERT, and the founder seed. There is no cron and no trigger. The pg_cron
-- migration schedules `advance` and nothing else.
--
-- So a free customer who spent their three runs in week one was blocked for ever.
-- The user reads "3 started runs per month" (src/pages/Settings.jsx `planSummary`,
-- and base44/shared/billing.js `freeCapReason` sells it in those words), waits
-- for the first of the month, comes back, and the meter still says 3/3 and the
-- 402 still fires. The number is real; the word "month" beside it was a claim
-- the runtime did not implement — and it silently converted a recurring trial
-- into a one-shot one, which is a pricing change nobody made.
--
-- The plane this product LEFT had the missing half. base44/shared/billing.js:
--
--     export function monthKey(d = new Date()) { … `${y}-${mm}` … }
--     const used = ws.runs_month_key === mk ? (ws.runs_this_month ?? 0) : 0;
--
-- A period key beside the counter, and a read that treats a stale key as zero.
-- The Supabase port took the counter and left the key behind. This restores it:
-- the product does what it says rather than the words being edited down to what
-- the runtime happened to do.
--
-- ONE STATEMENT, so a month boundary cannot race. The reset rides the same
-- UPDATE that grants the run — a separate "if new month then zero" write would
-- reopen exactly the read-modify-write gap that `claim_mission_first` was
-- rewritten to close. On a new month the WHERE admits on the key alone and the
-- SET restarts the count at 1.
--
-- UTC, to match `monthKey()` in base44/shared/billing.js and
-- functions/_shared/plan-limits.ts. A test pins the three together.
--
-- Existing rows get `runs_month_key = null`, which is `distinct from` any month
-- key — so every workspace alive today starts its next run in a fresh month.
-- That is the honest reading of "we never recorded a period for this count":
-- it is UNKNOWN, and the migration that added `claim_count` settled how this
-- repository reads UNKNOWN history — give it its chances, do not assume the
-- worst. Nobody is charged for a month the product could not measure.

alter table public.workspaces
  add column if not exists runs_month_key text;

comment on column public.workspaces.runs_month_key is
  'UTC YYYY-MM the runs_used counter belongs to. A stale or null key means the '
  'count is from a previous period and reads as zero. Reset rides reserve_mission_run.';

create or replace function public.reserve_mission_run(p_workspace_id uuid)
returns public.workspaces
language plpgsql
security definer
set search_path = public
as $$
declare
  ws public.workspaces;
  mk text := to_char(timezone('utc', now()), 'YYYY-MM');
begin
  update public.workspaces
  set
    -- A new period restarts the count AT THIS RUN, not at zero: the run being
    -- reserved is the first of the month.
    runs_used = case when runs_month_key is distinct from mk then 1 else runs_used + 1 end,
    runs_month_key = mk,
    updated_at = now()
  where id = p_workspace_id
    and (
      -- UNLIMITED_RUN_PLANS — functions/_shared/plan-limits.ts
      plan in ('founder', 'pro')
      or runs_limit is null
      -- A count from a previous period is not this period's count.
      or runs_month_key is distinct from mk
      or runs_used < runs_limit
    )
  returning * into ws;

  -- No row means the cap refused the run. Answer NULL so the refusal survives
  -- the trip through PostgREST (20260824090000).
  if ws.id is null then
    return null;
  end if;

  return ws;
end;
$$;

revoke all on function public.reserve_mission_run(uuid) from public, anon, authenticated;
grant execute on function public.reserve_mission_run(uuid) to service_role;
