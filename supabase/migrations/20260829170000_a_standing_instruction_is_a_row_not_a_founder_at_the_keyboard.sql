-- A standing instruction is a row, not a founder at the keyboard.
--
-- Measured 2026-08-29: the only recurring concept on this plane was the Social
-- calendar. "Every morning at 9, have the engineer run the suite" had no row,
-- no clock and no door — the founder could operate an employee only by typing
-- into the chat at the moment the user wanted the work to start, which is the exact
-- babysitting this product exists to end (NOW.md §4: "Cron UI, skill-on-Agent
-- … do not exist").
--
-- The shape is social_slot's, deliberately (20260822140000):
--   · weekday/hour/minute + NAMED timezone, never a cron string — a UTC cron
--     drifts an hour twice a year and the founder finds out from work that ran
--     at the wrong time. weekday NULL means daily.
--   · retired via `active`, never deleted — "why did this run on a Thursday"
--     must stay answerable after the user changes the rhythm.
--   · done_when is a verifier NAME (same 64-char rule as fleet_streams) — the
--     worker resolves it against its own table; free text never reaches a
--     shell from here.
--
-- What this table cannot do: spend. Each due tick enqueues one machine mission
-- through the same gates a chat work order passes — reserve_mission_run,
-- registered repo, executor block — in the schedules_due handler. A schedule
-- is a rhythm, not a permission.
create table if not exists public.scheduled_instructions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- The employee this instruction belongs to. NULL survives a fired agent:
  -- the schedule then needs re-binding, visibly, instead of vanishing.
  agent_id uuid references public.agents (id) on delete set null,
  goal text not null check (char_length(goal) between 8 and 500),
  -- 0 = Monday … 6 = Sunday; NULL = daily.
  weekday smallint check (weekday between 0 and 6),
  hour smallint not null check (hour between 0 and 23),
  minute smallint not null default 0 check (minute between 0 and 59),
  timezone text not null default 'UTC',
  repo text,
  executor text,
  done_when text check (done_when is null or char_length(done_when) <= 64),
  active boolean not null default true,
  -- The clock's read shape. Recomputed by the handler after every enqueue.
  next_due_at timestamptz,
  last_enqueued_at timestamptz,
  last_mission_id uuid references public.missions (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on column public.scheduled_instructions.weekday is
  'NULL means daily. 0=Monday … 6=Sunday, read in the row''s own timezone.';
comment on column public.scheduled_instructions.next_due_at is
  'NULL means the handler could not compute a next occurrence (unknown zone) — the schedule is visible and inert, never silently rescheduled.';

-- Pressing "add" twice must not create two rows racing for the same instant.
-- coalesce because weekday NULL (daily) would otherwise never collide.
create unique index if not exists scheduled_instructions_slot_uidx
  on public.scheduled_instructions (
    workspace_id,
    coalesce(agent_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(weekday, -1),
    hour,
    minute
  );

-- The clock reads exactly this: active rows whose moment has arrived.
create index if not exists scheduled_instructions_due_idx
  on public.scheduled_instructions (workspace_id, next_due_at)
  where active;

alter table public.scheduled_instructions enable row level security;

drop policy if exists scheduled_instructions_anon_deny on public.scheduled_instructions;
drop policy if exists scheduled_instructions_authenticated_deny on public.scheduled_instructions;
create policy scheduled_instructions_anon_deny on public.scheduled_instructions
  for all to anon using (false) with check (false);
create policy scheduled_instructions_authenticated_deny on public.scheduled_instructions
  for all to authenticated using (false) with check (false);
