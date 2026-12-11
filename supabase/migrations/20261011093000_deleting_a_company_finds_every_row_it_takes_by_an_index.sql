-- DELETING A COMPANY FINDS EVERY ROW IT TAKES BY AN INDEX.
--
-- Deleting a company is one statement on `workspaces`. 20260918091000 and
-- 20260930141100 indexed every key that points AT `workspaces`, so the first
-- hop is found by index. The delete does not stop there: every mission,
-- objective, agent, environment, repository, skill, verdict and learning it
-- cascades away is itself a referenced row, and for EACH ONE PostgreSQL runs
-- the referential action on every table that points at it:
--
--     delete / update … set <col> = null / select 1 … where <col> = $1
--
-- With no index led by <col>, the only plan is a sequential scan of that table
-- across every company — once per row removed. A company with a thousand
-- missions and an unindexed `opportunities.mission_id` is a thousand scans of
-- every tenant's opportunities, inside the statement the user asked for. It grows
-- with other companies' data and can end in a statement timeout, and then the
-- deletion the user asked for fails.
--
-- `scripts/migrations-apply-check.sh` now reads the cascade path out of the
-- catalogue (CASCADE edges from `workspaces`, to a fixed point) and fails on
-- any foreign key into a table on that path without a valid index led by its
-- first column. Before this file it named exactly the twenty-one columns below.
--
-- PARTIAL, AND WHY THE PREDICATE IS SAFE. Every nullable key below is indexed
-- `where <col> is not null`: a row whose key is NULL can never be found by the
-- referential action's `= $1`, which is strict and so implies `is not null` —
-- the planner may use the partial index for it, and the index holds only rows
-- that point somewhere (the `device_pairings` shape, 20260930141100). The three
-- NOT NULL keys get plain indexes.
--
-- MULTI-COLUMN KEYS. `employee_skills_skill_in_same_workspace` is
-- `(skill_id, workspace_id) references skills (id, workspace_id)`; its lookup is
-- `skill_id = $1 and workspace_id = $2`, which an index led by `skill_id`
-- serves. The same index serves the single-column `skill_id` key.
--
-- NOT MEASURED: any timing. On the gate's fixture-sized cluster PostgreSQL
-- rightly prefers a sequential scan; what is claimed is which plans are
-- AVAILABLE, a structural fact. `create index` and not `concurrently`, for the
-- reason 20260918091000 gives: the runner wraps each file in a transaction.
-- What building these costs on the hosted plane's populated tables is
-- NOT_MEASURED here.

-- keys into missions
create index if not exists opportunities_mission_fk_idx
  on public.opportunities (mission_id) where mission_id is not null;
create index if not exists company_maps_mission_fk_idx
  on public.company_maps (mission_id) where mission_id is not null;
create index if not exists founder_rulings_mission_fk_idx
  on public.founder_rulings (mission_id) where mission_id is not null;
create index if not exists founder_rulings_subject_mission_fk_idx
  on public.founder_rulings (subject_mission_id) where subject_mission_id is not null;
create index if not exists idempotency_keys_mission_fk_idx
  on public.idempotency_keys (mission_id) where mission_id is not null;
create index if not exists scheduled_instructions_last_mission_fk_idx
  on public.scheduled_instructions (last_mission_id) where last_mission_id is not null;

-- keys into objectives
create index if not exists approvals_objective_fk_idx
  on public.approvals (objective_id) where objective_id is not null;
create index if not exists social_post_objective_fk_idx
  on public.social_post (objective_id) where objective_id is not null;

-- keys into agents
create index if not exists scheduled_instructions_agent_fk_idx
  on public.scheduled_instructions (agent_id) where agent_id is not null;
create index if not exists social_post_agent_fk_idx
  on public.social_post (agent_id) where agent_id is not null;
create index if not exists missions_agent_fk_idx
  on public.missions (agent_id) where agent_id is not null;
create index if not exists employee_chat_messages_agent_fk_idx
  on public.employee_chat_messages (agent_id);
create index if not exists objectives_owner_agent_fk_idx
  on public.objectives (owner_agent_id) where owner_agent_id is not null;
create index if not exists mission_outcomes_employee_fk_idx
  on public.mission_outcomes (employee_id) where employee_id is not null;

-- keys into environments
create index if not exists missions_environment_fk_idx
  on public.missions (environment_id) where environment_id is not null;
create index if not exists agents_environment_fk_idx
  on public.agents (environment_id) where environment_id is not null;

-- keys into skills, verdicts and session_learnings — also on the path, since
-- each carries `workspace_id … on delete cascade`
create index if not exists employee_skills_skill_fk_idx
  on public.employee_skills (skill_id);
create index if not exists skill_carries_skill_fk_idx
  on public.skill_carries (skill_id);
create index if not exists founder_rulings_subject_skill_fk_idx
  on public.founder_rulings (subject_skill_id) where subject_skill_id is not null;
create index if not exists founder_rulings_subject_verdict_fk_idx
  on public.founder_rulings (subject_verdict_id) where subject_verdict_id is not null;
create index if not exists founder_rulings_subject_learning_fk_idx
  on public.founder_rulings (subject_learning_id) where subject_learning_id is not null;
