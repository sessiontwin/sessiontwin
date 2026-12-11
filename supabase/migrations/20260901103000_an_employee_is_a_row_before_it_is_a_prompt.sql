-- 2026-09-01 · An employee is a row before it is a prompt.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHAT THIS HOLDS THAT `agents` AND `skills` CANNOT
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Today an employee is scattered across three places and no single row says
-- what it IS. `docs/PLAN-EMPLOYEES.md` §1 tabulates it field by field:
-- `display_name`, `role_title`, `department_id` and `id` live in `agents`;
-- the instructions live in `skills` × `employee_skills` (20260827100000);
-- `code_context` comes from `repositories.understanding`; and
-- `materializeEmployee` (morning/lib/knowledge-pack.js) renders a SKILL.md out
-- of whatever the claim happened to return. The DEFINITION — the document a
-- human wrote that says what this employee is for, what it may do, what
-- "good" means for it — exists only as the output of that renderer, and is
-- reassembled from scratch on every claim.
--
-- This table stores it as what it is: one schema-versioned document per
-- employee, authored once and readable later without re-running the renderer
-- that produced it.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE OBJECTION FROM §1, STATED BEFORE ANYONE ELSE STATES IT
-- ═══════════════════════════════════════════════════════════════════════════
--
-- §1 resolved `autonomy_level` by DELETING it at both ends, under a rule this
-- file has to answer to: "It has three ends and no middle — a producer, a
-- waiting consumer, no column. Adding the column would add a field whose only
-- reader prints a word." And for the one genuinely new field in that section
-- it wrote: "**standard_of_work** (new) | `skills` row, slug `<role>-standard`
-- | ... | **no new schema**."
--
-- By that rule, this table is DEAD WEIGHT until a writer exists. That is the
-- honest reading and it is written here rather than left for a reviewer to
-- discover:
--
--   · Nothing writes `employee_definitions`. No producer in
--     `supabase/functions/` (edge-hand's territory), none in `morning/`, none
--     in the site. `grep -rn "employee_definitions"` over this repository
--     returns this file alone (measured 2026-08-31).
--   · Nothing reads it either. The claim selects `id, display_name,
--     role_title, department_id` from `agents` (report/index.ts:411) and knows
--     nothing about this table.
--   · So the table is EMPTY on arrival, and an empty table measures nothing.
--     NOT_MEASURED: that any employee is better defined for its existence.
--
-- What it is NOT is a fourth copy of a fact already stored. It holds the
-- authored document, which `agents` (fixed columns) and `skills` (one
-- instruction per row, 8000 chars each) have no shape for. If no writer lands,
-- the correct move is a later migration that DROPS it — not a table left to
-- rot with a plausible name.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE `schema` COLUMN IS AN ALLOW-LIST OF ONE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- `skills.schema` defaults to 'sessiontwin.skill.v1' and `deliberations.schema`
-- to 'sessiontwin.brain.v1', both with no CHECK at all — so a writer can put
-- any string there and every reader that switches on it silently falls through.
-- This one is constrained the way `session_learnings.standing` is
-- (20260830103000): "an ALLOW-LIST of one, not a deny-list", because a
-- deny-list on the wrong word lets the next wrong word through and still reads
-- like a guard.
--
-- The cost is named and accepted: shipping `sessiontwin.employee.v2` requires
-- dropping `employee_definitions_schema_is_v1` in a new timestamped migration,
-- where a reviewer sees the version change happen instead of finding two
-- shapes in one column six months later. That is the point, not a side effect.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- BOUNDS ON THE DOCUMENT
-- ═══════════════════════════════════════════════════════════════════════════
--
-- `definition` must be a jsonb OBJECT — a top-level array or a bare string
-- would parse, store, and break the first reader that asks for a key — and is
-- capped at 24,000 characters. The number is not invented: `MAX_CLAIM_SKILL_CHARS
-- = 24_000` (`supabase/functions/_shared/employee-claim.ts:54`) is the measured
-- ceiling on what a claim will carry, and §1's designed pack ceiling is far
-- below it at 12,000 B. A definition larger than the transport is a definition
-- no employee will ever be handed, and storing one would only move the failure
-- to a place with no error message.
--
-- STATUS: written, not applied. It reaches the live project only when the
-- founder runs `supabase db push`. RLS is fail-closed exactly as
-- 20260813023000_rls_fail_closed.sql requires: enabled, `anon` and
-- `authenticated` denied `using (false) with check (false)`. All real access is
-- service_role through the Edge, which is why the Edge must scope every query
-- by `workspace_id` itself. No index beyond the two keys: no read pattern has
-- been measured, and `agent_id` is unique, which is the lookup a renderer
-- would use.

create table if not exists public.employee_definitions (
  id uuid primary key default gen_random_uuid(),

  -- Resolved by the Edge from the session, never read off a request body. A
  -- tenant key a client can name is a tenant key a client can cross.
  workspace_id uuid not null references public.workspaces (id) on delete cascade,

  -- One definition per employee. UNIQUE, so "what is this employee" has
  -- exactly one answer; a second row would make the answer depend on which one
  -- the reader found first. on delete cascade: a definition whose employee is
  -- gone defines nobody, and `employee_skills` (20260827100000) already takes
  -- this line for the same reason.
  agent_id uuid not null unique references public.agents (id) on delete cascade,

  -- An allow-list of one. See the header: a deny-list would let the next wrong
  -- word through and still read like a guard, and v2 is meant to cost a
  -- migration a reviewer can see.
  schema text not null default 'sessiontwin.employee.v1'
    constraint employee_definitions_schema_is_v1
    check (schema = 'sessiontwin.employee.v1'),

  -- The authored document itself.
  definition jsonb not null
    constraint employee_definitions_is_a_bounded_object check (
      jsonb_typeof(definition) = 'object'
      and char_length(definition::text) <= 24000
    ),

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.employee_definitions is
  'One schema-versioned document per employee: what it is for, what it may do, what good means for it — the thing docs/PLAN-EMPLOYEES.md §1 currently reassembles on every claim out of agents, skills and repositories.understanding, and which no single row holds. It is not a copy of those: agents has fixed columns and skills holds one instruction per row, and neither has a shape for an authored document. NOTHING WRITES OR READS IT YET (grep -rn "employee_definitions" → this migration alone, 2026-08-31), so by §1''s own dead-weight rule it earns its place only when a writer lands; if none does, the right move is a migration that drops it.';

comment on column public.employee_definitions.workspace_id is
  'Resolved by the Edge from the authenticated session, never taken from the request body. on delete cascade so tenant deletion stays total.';

comment on column public.employee_definitions.agent_id is
  'The employee this defines, UNIQUE — one definition per employee, so the question has exactly one answer. on delete cascade: a definition whose employee is gone defines nobody, the same line employee_skills takes.';

comment on column public.employee_definitions.schema is
  'sessiontwin.employee.v1, and nothing else. An ALLOW-LIST OF ONE, following session_learnings.standing (20260830103000) rather than skills.schema and deliberations.schema, which default to a version string and CHECK nothing — so any word can be stored there and every reader that switches on it falls through silently. Shipping v2 means dropping employee_definitions_schema_is_v1 in a new timestamped migration, where the version change is visible, instead of two shapes quietly sharing one column.';

comment on column public.employee_definitions.definition is
  'The authored definition document. Must be a jsonb OBJECT — a top-level array or bare string would store cleanly and break the first reader that asks for a key — and at most 24,000 characters, which is MAX_CLAIM_SKILL_CHARS (supabase/functions/_shared/employee-claim.ts:54), the measured ceiling on what a claim will carry; §1''s designed pack ceiling is 12,000 B, well under it. A definition bigger than the transport is one no employee can ever be handed.';

comment on column public.employee_definitions.updated_at is
  'When the definition was last rewritten — maintained BY ITS WRITER, like every other updated_at in this schema (the RPC bodies in 20260812190000 and 20260812193000 set it explicitly; no trigger anywhere maintains one). There is no writer yet, so this column has never been set by anything. If it is ever found lying, the fix is a trigger in a new migration, not a reader that ignores it.';

alter table public.employee_definitions enable row level security;

drop policy if exists employee_definitions_anon_deny on public.employee_definitions;
drop policy if exists employee_definitions_authenticated_deny on public.employee_definitions;
create policy employee_definitions_anon_deny on public.employee_definitions
  for all to anon using (false) with check (false);
create policy employee_definitions_authenticated_deny on public.employee_definitions
  for all to authenticated using (false) with check (false);
