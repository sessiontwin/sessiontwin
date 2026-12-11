-- 2026-09-01 · An employee definition cannot name another company's employee.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE DEFECT: TWO FOREIGN KEYS THAT NEVER MEET
-- ═══════════════════════════════════════════════════════════════════════════
--
-- `employee_definitions` (20260901103000) ties itself to a tenant and to an
-- employee with two INDEPENDENT keys:
--
--     workspace_id uuid not null references public.workspaces (id) …
--     agent_id     uuid not null unique references public.agents (id) …
--
-- Each is valid on its own and NOTHING requires them to agree. There is no
-- constraint anywhere in this schema that says
-- `agents.workspace_id = employee_definitions.workspace_id`.
--
-- WHY THAT IS REACHABLE AND NOT THEORETICAL. `workspace_id` is resolved
-- server-side from the session — the column comment says so and that is the
-- correct design — but `agent_id` is an identifier that arrives in a request
-- body. A caller authenticated to workspace A can therefore write a definition
-- whose `workspace_id` is honestly A and whose `agent_id` belongs to workspace
-- B. Every subsequent read scoped `where workspace_id = A` returns it, and
-- every read scoped `where agent_id = …` in workspace B returns it too. The
-- row is simultaneously inside both tenants.
--
-- THE `unique` MAKES IT WORSE, NOT BETTER. `agent_id` is UNIQUE across the
-- whole table, so an employee has exactly one definition slot — and the first
-- writer to claim it owns it. A caller in workspace A who names workspace B's
-- agent takes B's only slot, permanently, and B's own attempt to define its
-- employee is then refused by a uniqueness violation it cannot see the cause
-- of. A cross-tenant write turns into a cross-tenant denial of service.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE SHAPE, AND AN HONEST NOTE ABOUT "MATCHING THE EXISTING ONE"
-- ═══════════════════════════════════════════════════════════════════════════
--
-- The standard PostgreSQL construction is a composite unique on the parent
-- plus a composite foreign key from the child, so that the child's tenant
-- column is not merely present but is the SAME tenant the parent belongs to,
-- checked by the database on every insert and every update:
--
--     alter table public.agents add unique (id, workspace_id);
--     … foreign key (agent_id, workspace_id) references public.agents (id, workspace_id);
--
-- That is what this file adds. It is NOT copied from an existing table here,
-- and the brief that asked for it to be matched was working from an assumption
-- worth correcting: MEASURED 2026-08-31, `grep -rn "(id, workspace_id"` and
-- `grep -rn "foreign key ("` over `supabase/migrations/` return NOTHING. There
-- is no composite tenancy tie anywhere in this schema today. This is the first.
--
-- WHICH MEANS THE SAME HOLE IS OPEN ELSEWHERE, and it should be said here
-- rather than left to be rediscovered. `employee_skills` (20260827100000) has
-- the identical two-independent-keys shape —
--
--     workspace_id uuid not null references public.workspaces (id) …
--     agent_id     uuid not null references public.agents (id) …
--     skill_id     uuid not null references public.skills (id) …
--     constraint employee_skills_agent_skill_uidx unique (agent_id, skill_id)
--
-- — and a grant written there can pair a workspace with another workspace's
-- agent or another workspace's skill. It is NOT fixed in this file, deliberately:
-- unlike `employee_definitions`, that table is on the live plane and may hold
-- rows, so adding a composite key to it is an ALTER that can FAIL on real data
-- and needs its own migration, its own reading of what is in there, and its own
-- decision about what to do with a row that already crosses. Written down, not
-- smuggled in. NOT_MEASURED: whether any live `employee_skills` row crosses a
-- tenancy line — nothing in this repository can ask the hosted database.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE TWO DECISIONS INSIDE THE FIX
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ON DELETE CASCADE, matching the single-column key it strengthens: a
-- definition whose employee is gone defines nobody. Deleting an agent, or the
-- workspace above it, still succeeds and still takes the definition with it —
-- tenant deletion stays TOTAL, which is the constraint every guard in this
-- directory has to answer to.
--
-- NO `on update` ACTION, so the default NO ACTION stands and an attempt to
-- move an agent between workspaces is REFUSED rather than followed. Moving an
-- employee to another company is not an operation this product has; if it ever
-- becomes one, it needs a migration that says what happens to the definition,
-- the skills, the missions and the outcomes together, not a cascade that
-- quietly relabels one row.
--
-- THE SINGLE-COLUMN `agent_id` FOREIGN KEY IS LEFT IN PLACE. It is implied by
-- the composite one and therefore redundant, but dropping it means naming
-- PostgreSQL's auto-generated `employee_definitions_agent_id_fkey`, and a
-- migration that hard-codes a generated name is a migration that fails on a
-- database where the name came out differently. Redundant is cheaper than
-- fragile; both cascade, and the second cascade finds nothing to do.
--
-- The `unique (agent_id)` is likewise unchanged and still correct — one
-- definition per employee, so the question has exactly one answer. It was never
-- the defect; it was the amplifier.
--
-- STATUS: written, not applied. It reaches the live project only when the
-- founder runs `supabase db push`. RLS untouched: `employee_definitions` is
-- enabled and deny-all for `anon` and `authenticated` (20260901103000,
-- following 20260813023000_rls_fail_closed.sql), and `agents` likewise. No new
-- index beyond the unique constraint the composite key requires — which is not
-- speculative: PostgreSQL cannot reference a set of columns that is not
-- uniquely constrained, so this one is the price of the check, not a guess
-- about a read pattern.

do $$
begin
  -- ── THE PARENT SIDE ───────────────────────────────────────────────────────
  --
  -- `id` is already the primary key, so this unique can never fail to be
  -- satisfied by existing rows and is safe to add to a populated live table:
  -- if `id` is unique then `(id, workspace_id)` is unique for free. It exists
  -- only so a composite foreign key has something to reference.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.agents'::regclass
      and conname = 'agents_id_workspace_uidx'
  ) then
    alter table public.agents
      add constraint agents_id_workspace_uidx unique (id, workspace_id);
  end if;

  -- ── THE CHILD SIDE ────────────────────────────────────────────────────────
  --
  -- This is the tie. After it, an INSERT or UPDATE naming an agent that
  -- belongs to a different workspace than the row's own `workspace_id` is
  -- refused by the database with a foreign_key_violation — not by an Edge
  -- check that can be refactored away, and not by a trigger that has to be
  -- reasoned about.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.employee_definitions'::regclass
      and conname = 'employee_definitions_agent_in_same_workspace'
  ) then
    alter table public.employee_definitions
      add constraint employee_definitions_agent_in_same_workspace
      foreign key (agent_id, workspace_id)
      references public.agents (id, workspace_id)
      on delete cascade;
  end if;
end $$;

comment on constraint agents_id_workspace_uidx on public.agents is
  'Not a uniqueness requirement — `id` is already the primary key, so this can never refuse a row. It exists so that a child table can declare a COMPOSITE foreign key on (agent_id, workspace_id) and have the database check that the agent it names lives in the workspace it claims. PostgreSQL will not reference a column set that is not uniquely constrained; this is that constraint. First used by employee_definitions_agent_in_same_workspace (20260901120000).';

comment on constraint employee_definitions_agent_in_same_workspace on public.employee_definitions is
  'The tenancy tie. Before 20260901120000 this table had two INDEPENDENT foreign keys — workspace_id to workspaces, agent_id to agents — and nothing at all required agents.workspace_id to equal employee_definitions.workspace_id. workspace_id is resolved server-side from the session, but agent_id arrives in a request body, so a caller in workspace A could write a definition carrying workspace_id = A and an agent_id belonging to workspace B; the unique on agent_id then meant that caller had permanently taken B''s only definition slot and B''s own write would be refused with a uniqueness violation whose cause it could not see. Enforced here, in the database, so it survives an Edge check being refactored away or raced past. on delete cascade so deleting the agent or the workspace above it still succeeds and takes the definition with it; NO on-update action, so moving an agent between workspaces is refused rather than quietly followed.';

comment on column public.employee_definitions.agent_id is
  'The employee this defines, UNIQUE — one definition per employee, so the question has exactly one answer. on delete cascade: a definition whose employee is gone defines nobody, the same line employee_skills takes. It is ALSO half of employee_definitions_agent_in_same_workspace (20260901120000), the composite foreign key that requires the named agent to live in this row''s own workspace: agent_id comes from a request body and workspace_id does not, and without that tie the two could name different companies.';
