-- Fixed hours. The founder's actual sentence: "publish automatically at set
-- times." docs/SOCIAL-SUPER-AGENT.md §3 ("standing defaults") · §4.
--
-- WHY THIS IS NOT AN AUTO-GENERATED CONTENT CALENDAR (§13 says no):
-- a slot never invents a post. It is a recurring TIME with no words in it. The
-- founder still writes every post; the slot only decides which hour the next
-- unscheduled one takes. Nothing publishes that the user did not write — the thing
-- §13 forbids is the machine writing content, not the machine keeping a rhythm.
--
-- WHY A ROW RATHER THAN A CRON EXPRESSION: "every Tuesday and Thursday at
-- 09:00 Asia/Jerusalem, to LinkedIn" has to survive daylight saving. A cron
-- string in UTC does not — it silently drifts by an hour twice a year, and the
-- founder discovers it from a post that went out at the wrong time. Weekday +
-- local time + named zone is resolved to an instant at scheduling time, so the
-- zone's own rules apply.
create table if not exists public.social_slot (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  -- 0 = Monday … 6 = Sunday. Matches the week grid the founder is looking at.
  weekday smallint not null check (weekday between 0 and 6),
  -- Local wall-clock time in `timezone`, not UTC. See the DST note above.
  hour smallint not null check (hour between 0 and 23),
  minute smallint not null default 0 check (minute between 0 and 59),
  timezone text not null default 'UTC',
  networks text[] not null default '{}',
  active boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),

  -- One slot per weekday-and-time: pressing "add" twice must not create two
  -- slots that both claim Tuesday 09:00 and race for the same post.
  unique (workspace_id, weekday, hour, minute)
);

create index if not exists social_slot_workspace_idx
  on public.social_slot (workspace_id, weekday, hour, minute);

alter table public.social_slot enable row level security;

drop policy if exists social_slot_anon_deny on public.social_slot;
drop policy if exists social_slot_authenticated_deny on public.social_slot;
create policy social_slot_anon_deny on public.social_slot
  for all to anon using (false) with check (false);
create policy social_slot_authenticated_deny on public.social_slot
  for all to authenticated using (false) with check (false);
