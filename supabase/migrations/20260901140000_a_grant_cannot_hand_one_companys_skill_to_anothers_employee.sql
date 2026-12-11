-- 2026-09-01 · A grant cannot hand one company's skill to another's employee.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE DEFECT: THREE FOREIGN KEYS THAT NEVER MEET
-- ═══════════════════════════════════════════════════════════════════════════
--
-- `employee_skills` (20260827100000_skills.sql) binds a tenant, an employee and
-- an instruction with three INDEPENDENT keys:
--
--     workspace_id uuid not null references public.workspaces (id) on delete cascade,
--     agent_id     uuid not null references public.agents     (id) on delete cascade,
--     skill_id     uuid not null references public.skills     (id) on delete cascade,
--     constraint employee_skills_agent_skill_uidx unique (agent_id, skill_id)
--
-- Each key is valid on its own and NOTHING requires any two of them to agree.
-- No constraint in this schema says `agents.workspace_id = employee_skills
-- .workspace_id`, and none says it of `skills.workspace_id` either.
--
-- WHY THAT IS REACHABLE AND NOT THEORETICAL. `workspace_id` is resolved
-- server-side from the session; `agent_id` and `skill_id` arrive in a request
-- body. So a caller authenticated to workspace A can write a binding whose
-- `workspace_id` is honestly A and whose `agent_id`, or `skill_id`, or both,
-- belong to workspace B. What that buys is worse here than in
-- `employee_definitions`: a skill body is rendered verbatim into the SKILL.md
-- the employee carries into every mission (`_shared/skill-carriage.ts`), so a
-- crossed row is company A's standing instructions executing inside company B's
-- worker on its next claim — the transport aimed the wrong way.
--
-- THE `unique` MAKES IT WORSE, NOT BETTER, in the same way it did for
-- `employee_definitions`. `unique (agent_id, skill_id)` is global, so whoever
-- writes a pair first owns it forever. A caller in workspace A who names B's
-- agent and B's skill takes that pair permanently, and B's own grant is then
-- refused with a uniqueness violation whose cause B cannot see. A cross-tenant
-- write turns into a cross-tenant denial of service.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHY THIS IS A SEPARATE FILE, AND WHY IT IS SAFE TO WRITE NOW
-- ═══════════════════════════════════════════════════════════════════════════
--
-- 20260901120000 closed the identical hole on `employee_definitions` and named
-- this table in its own header as the next one, deliberately NOT fixed there:
-- that table had never been pushed, this one is on the live plane and holds
-- rows, so an ALTER against it can FAIL on real data and needed its own reading
-- of what is in there. That reading has now happened. MEASURED BY THE FOUNDER
-- against the live project, evening 2026-08-31 — their query, not this lane's;
-- nothing in this repository can ask the hosted database:
--
--     workspaces            18
--     agents                50
--     skills                 1
--     employee_skills        1
--     agent_crosses_tenant   0        -- bindings whose agent is in another workspace
--     skill_crosses_tenant   0        -- bindings whose skill is in another workspace
--
-- Zero in both directions. The single binding is `graphify-first` → "Demo
-- Engineer", both in workspace 2a6733eb-89b5-4bea-86ac-850010c24f2b. So the
-- constraints below cannot be refused by existing data, and that is the whole
-- argument for doing it while the table holds one row rather than ten thousand.
-- The counts above are theirs and are true of the moment the user ran them; this file
-- does not re-check them and cannot. If a crossing row is somehow written
-- between that query and the push, the `alter` REFUSES rather than deleting it
-- — a migration that silently discards a row to make itself apply is not a fix.
--
-- 20260827100000 IS NOT EDITED. The hosted project has definitely seen that
-- file, so it is history; new behaviour is a new timestamped file. Nothing in
-- this tree can ask the live database what it has already applied, which is
-- exactly why the directory is append-only.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE SHAPE — THE PRECEDENT, APPLIED TWICE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- 20260901120000 was the first composite tenancy tie in this schema. It is now
-- the precedent, and this file matches it rather than inventing a second shape:
-- a composite unique on the parent, plus a composite foreign key from the
-- child, so the child's tenant column is not merely present but is the SAME
-- tenant the parent belongs to, checked by the database on every insert and
-- every update. Here it is applied once per body-supplied identifier.
--
--     agents: reuse. `agents_id_workspace_uidx unique (id, workspace_id)` was
--       added by 20260901120000 and is exactly what a second child needs; a
--       parent's composite unique is not per-child. The guarded block below
--       therefore FINDS it and adds nothing. The `if not exists` remains so the
--       file is self-contained and a re-apply is a no-op — it is a reuse check,
--       not a duplicate.
--
--     skills: new. `skills` has no composite unique, so this file adds
--       `skills_id_workspace_uidx unique (id, workspace_id)`. Like the agents
--       one it can never REFUSE a row — `id` is already the primary key, so if
--       `id` is unique then `(id, workspace_id)` is unique for free. It exists
--       only so a composite foreign key has something to reference; PostgreSQL
--       will not reference a column set that is not uniquely constrained.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE DECISIONS INSIDE THE FIX, EACH ONE THE SAME AS THE PRECEDENT'S
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ON DELETE CASCADE on both new keys, matching the single-column keys they
-- strengthen. A binding whose employee is gone grants to nobody, and a binding
-- whose skill is gone grants nothing. Deleting an agent, deleting a skill, or
-- deleting the workspace above either still SUCCEEDS and still takes the
-- binding with it. Tenant deletion stays TOTAL — closing a tenancy hole must
-- never be paid for by making a tenant undeletable.
--
-- NO `on update` ACTION, so the default NO ACTION stands and an attempt to move
-- an agent, or a skill, between workspaces is REFUSED rather than quietly
-- followed. Moving an employee or an instruction to another company is not an
-- operation this product has; if it ever becomes one it needs a migration that
-- says what happens to the definition, the grants, the missions and the
-- verdicts together, not a cascade that relabels one row. Precisely: NO ACTION
-- refuses the UPDATE while a dependent binding exists — moving an agent or a
-- skill that nothing has bound is still allowed, and always was.
--
-- THE THREE SINGLE-COLUMN FOREIGN KEYS ARE LEFT IN PLACE. Each is implied by a
-- composite one (or, for `workspace_id`, is the tenant key itself) and the
-- agent/skill pair is now redundant — but dropping them means naming
-- PostgreSQL's auto-generated `employee_skills_agent_id_fkey` and
-- `employee_skills_skill_id_fkey`, and a migration that hard-codes a generated
-- name is a migration that fails on a database where the name came out
-- differently. Redundant is cheaper than fragile; all of them cascade, and the
-- second cascade finds nothing to do.
--
-- `unique (agent_id, skill_id)` IS UNCHANGED and still correct — one grant per
-- (employee, skill), so pressing Grant twice is refused by the database and the
-- handler reads that violation as "already granted" (workspace/index.ts). It
-- was never the defect; it was the amplifier, and once both composite ties hold
-- it can only ever collide inside one tenant.
--
-- THE EDGE GUARD STAYS AND IS NOT MADE REDUNDANT BY THIS. `guardSkillGrantTenancy`
-- (functions/_shared/skills-edge.ts) refuses a cross-workspace grant with a 403
-- and a reason a caller can read; a foreign_key_violation is a 500-shaped
-- surprise. That is the right division: the Edge gives the good error, the
-- database makes the guarantee. This file exists so the guarantee survives that
-- check being refactored away or raced past — which is the entire reason the
-- claim cap and the dedupe uniqueness live down here too.
--
-- NOTHING HERE TOUCHES RLS. `employee_skills` and `skills` are both already
-- `enable row level security` with deny-all policies for `anon` and
-- `authenticated` (20260827100000, following 20260813023000_rls_fail_closed.sql),
-- and all real access is service_role through the Edge. A constraint added to a
-- table inherits that table's policies; nothing below widens reach.
--
-- NO NEW INDEX beyond the unique constraint the composite key requires. That is
-- not restraint for its own sake: PostgreSQL cannot reference a column set that
-- is not uniquely constrained, so `skills_id_workspace_uidx` is the price of the
-- check rather than a guess about a read pattern. Whether a cascade delete of a
-- skill would want an index on `employee_skills (skill_id)` is a PERFORMANCE
-- question and NOT_MEASURED — the live table holds one row.
--
-- STATUS: written, not applied. It reaches the live project only when the
-- founder runs `supabase db push`. Deploy is their action; no agent performs it.

do $$
begin
  -- ── THE PARENT SIDE, ONE: agents — REUSE, NOT A SECOND CONSTRAINT ─────────
  --
  -- 20260901120000 already added this for `employee_definitions`. A parent's
  -- composite unique is shared by every child that references it, so on any
  -- database that has seen that migration this branch does nothing. It is kept
  -- so this file is idempotent and readable on its own, and it must never
  -- become a second constraint under a second name: two identical uniques mean
  -- two identical indexes and a maintenance cost for nothing.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.agents'::regclass
      and conname = 'agents_id_workspace_uidx'
  ) then
    alter table public.agents
      add constraint agents_id_workspace_uidx unique (id, workspace_id);
  end if;

  -- ── THE PARENT SIDE, TWO: skills — NEW ────────────────────────────────────
  --
  -- Cannot fail on existing data: `id` is the primary key, so `(id,
  -- workspace_id)` is unique for free. Safe on a populated live table for the
  -- same reason the agents one was.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.skills'::regclass
      and conname = 'skills_id_workspace_uidx'
  ) then
    alter table public.skills
      add constraint skills_id_workspace_uidx unique (id, workspace_id);
  end if;

  -- ── THE CHILD SIDE, ONE: the employee must live in this tenant ────────────
  --
  -- After this, an INSERT or UPDATE naming an agent that belongs to a different
  -- workspace than the row's own `workspace_id` is refused by the database with
  -- a foreign_key_violation — not by an Edge check that can be refactored away,
  -- and not by a trigger that has to be reasoned about.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.employee_skills'::regclass
      and conname = 'employee_skills_agent_in_same_workspace'
  ) then
    alter table public.employee_skills
      add constraint employee_skills_agent_in_same_workspace
      foreign key (agent_id, workspace_id)
      references public.agents (id, workspace_id)
      on delete cascade;
  end if;

  -- ── THE CHILD SIDE, TWO: the instruction must live in this tenant ─────────
  --
  -- The half `employee_definitions` never needed. A skill body is rendered into
  -- the employee's SKILL.md verbatim, so a `skill_id` from another company is
  -- that company's standing instructions running inside this one's worker.
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.employee_skills'::regclass
      and conname = 'employee_skills_skill_in_same_workspace'
  ) then
    alter table public.employee_skills
      add constraint employee_skills_skill_in_same_workspace
      foreign key (skill_id, workspace_id)
      references public.skills (id, workspace_id)
      on delete cascade;
  end if;
end $$;

comment on constraint skills_id_workspace_uidx on public.skills is
  'Not a uniqueness requirement — `id` is already the primary key, so this can never refuse a row. It exists so that a child table can declare a COMPOSITE foreign key on (skill_id, workspace_id) and have the database check that the skill it names lives in the workspace it claims. PostgreSQL will not reference a column set that is not uniquely constrained; this is that constraint. The sibling of agents_id_workspace_uidx (20260901120000). First used by employee_skills_skill_in_same_workspace (20260901140000).';

comment on constraint employee_skills_agent_in_same_workspace on public.employee_skills is
  'The tenancy tie on the employee half of a grant. Before 20260901140000 this table had three INDEPENDENT foreign keys — workspace_id to workspaces, agent_id to agents, skill_id to skills — and nothing required agents.workspace_id to equal employee_skills.workspace_id. workspace_id is resolved server-side from the session, but agent_id arrives in a request body, so a caller in workspace A could write a binding carrying workspace_id = A and an agent_id belonging to workspace B; the unique on (agent_id, skill_id) then meant that caller had permanently taken B''s slot for that pair and B''s own grant would be refused with a uniqueness violation whose cause it could not see. Enforced here, in the database, so it survives guardSkillGrantTenancy (functions/_shared/skills-edge.ts) being refactored away or raced past. on delete cascade so deleting the agent or the workspace above it still succeeds and takes the binding with it; NO on-update action, so moving an agent between workspaces is refused rather than quietly followed.';

comment on constraint employee_skills_skill_in_same_workspace on public.employee_skills is
  'The tenancy tie on the instruction half of a grant, and the half employee_definitions never needed. A skill body is rendered verbatim into the SKILL.md the employee carries into every mission (_shared/skill-carriage.ts), so a skill_id from another company is that company''s standing instructions executing inside this company''s worker on its next claim. skill_id arrives in a request body and workspace_id does not, so without this tie the two could name different companies. on delete cascade: a binding whose skill is gone grants nothing, and skill deletion (and workspace deletion above it) must stay total. NO on-update action, so moving a skill between workspaces is refused rather than quietly followed. Note that skill_retire sets status = ''retired'' and never deletes — a verdict cites {slug, version} and the pair must stay resolvable (20260830090000).';

comment on column public.employee_skills.agent_id is
  'The employee this grant binds the skill to. on delete cascade: a binding whose employee is gone grants to nobody. It is ALSO half of employee_skills_agent_in_same_workspace (20260901140000), the composite foreign key that requires the named agent to live in this row''s own workspace: agent_id comes from a request body and workspace_id does not, and without that tie the two could name different companies.';

comment on column public.employee_skills.skill_id is
  'The instruction being granted. on delete cascade: a binding whose skill is gone grants nothing. It is ALSO half of employee_skills_skill_in_same_workspace (20260901140000), the composite foreign key that requires the named skill to live in this row''s own workspace — the grant is what puts a skill body into an employee''s SKILL.md, so a cross-tenant skill_id is one company''s standing instructions running inside another''s.';

comment on column public.employee_skills.workspace_id is
  'The tenant, resolved server-side from the session and never taken from a request body. Since 20260901140000 it is not merely present but TIED: it is the shared column of two composite foreign keys, so the database itself requires the agent and the skill this row names to belong to this same workspace.';
