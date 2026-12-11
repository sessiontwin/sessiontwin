-- 2026-09-29 · A free company has one employee, however many hires arrive at
-- once (audit F7).
--
-- The free plan sells one employee. `hire_agent`, `employee_create` (its
-- flip to live) and `restore_agent` each read the team and then, several
-- round trips later, wrote the row that joined it. Two hires sent together
-- both read an empty seat and both wrote a live employee; ten gave ten.
-- Nothing in the schema stood behind the read.
--
-- This trigger is that something. Before a row BECOMES live — inserted live,
-- or updated from not-live to live — it locks the company's row (so a second
-- hire for the same company waits for the first to commit) and counts the
-- OTHER live employees. On the free plan, one is the limit: the write is
-- refused with the message `free_agent_cap`, which the handlers answer as the
-- same 402 their own read gives.
--
-- "Live" is the handlers' own definition: status is not 'archived' and
-- hire_phase is not 'failed' (NULLs read as 'active' / 'ready', as the
-- handlers read them). Rows that are already live are never re-judged, so a
-- company that is over the cap today (downgraded from a paid plan) keeps its
-- team; it only cannot add to it.

create or replace function public.agents_free_plan_one_live()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_plan text;
  v_live integer;
begin
  if coalesce(new.status, 'active') = 'archived' or coalesce(new.hire_phase, 'ready') = 'failed' then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and coalesce(old.status, 'active') <> 'archived'
     and coalesce(old.hire_phase, 'ready') <> 'failed' then
    return new;
  end if;

  select w.plan into v_plan
  from public.workspaces w
  where w.id = new.workspace_id
  for update;
  if v_plan is distinct from 'free' then
    return new;
  end if;

  select count(*) into v_live
  from public.agents a
  where a.workspace_id = new.workspace_id
    and coalesce(a.status, 'active') <> 'archived'
    and coalesce(a.hire_phase, 'ready') <> 'failed'
    and a.id <> new.id;
  if v_live >= 1 then
    raise exception 'free_agent_cap'
      using hint = 'Free plan: 1 employee. Upgrade to the company for unlimited employees.';
  end if;
  return new;
end;
$$;

revoke all on function public.agents_free_plan_one_live() from public, anon, authenticated;

drop trigger if exists agents_free_plan_one_live on public.agents;
create trigger agents_free_plan_one_live
  before insert or update of status, hire_phase on public.agents
  for each row execute function public.agents_free_plan_one_live();
