-- Model C outcome ownership, on the plane the founder actually hires from.
--
-- `outcome_owner` / `leads_department_id` have existed in the Base44 runtime
-- since 2026-08-11 (base44/shared/outcome-ownership.js) and HirePanel has been
-- sending `outcome_owner` ever since. The Supabase `agents` table never grew
-- the columns, so `hire_agent` dropped the flag in silence: the founder ticked
-- "Lead — owns department outcomes" and nothing was written. A checkbox that
-- steers nothing is a screen pretending to steer the company (§14), and Social
-- cannot have a lead until the column exists.
--
-- docs/SOCIAL-SUPER-AGENT.md §2: at most one ready lead per department.
alter table public.agents
  add column if not exists outcome_owner boolean not null default false,
  add column if not exists leads_department_id text;

-- The Model C invariant: a specialist cannot lead. Enforced in the table, not
-- only in the handler, because a second writer (Formation, a repair script)
-- must not be able to produce a row the resolver would read as a lead.
alter table public.agents
  drop constraint if exists agents_lead_fields_agree;
alter table public.agents
  add constraint agents_lead_fields_agree
  check (outcome_owner or leads_department_id is null);

-- One lead per department per workspace. Partial, so archived and failed hires
-- do not hold the seat: firing a Social lead must free `social` for the next
-- one. `hire_agent` checks this first and returns a named refusal; this index
-- is what makes the race lose rather than produce two leads.
create unique index if not exists agents_one_ready_lead_per_department
  on public.agents (workspace_id, leads_department_id)
  where outcome_owner
    and leads_department_id is not null
    and status <> 'archived'
    and coalesce(hire_phase, 'ready') = 'ready';
