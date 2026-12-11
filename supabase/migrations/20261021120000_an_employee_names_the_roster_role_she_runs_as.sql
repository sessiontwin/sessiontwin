-- AN EMPLOYEE NAMES THE ROSTER ROLE THE USER RUNS AS.
--
-- docs/launch/integration/ROSTER-WIRING.md (2026-10-21), §6 Step 2 and §7.
-- morning ships 64 roster agents (`employees/agents/<slug>.md`). The cloud
-- chooses which one does an employee's work by storing ONE slug on the hire;
-- the machine resolves that slug against its own pinned copy and never takes
-- agent text from the network. Until this file the claim carried
-- `{id, display_name, role_title, department_id, skills}` and nothing that
-- named a roster agent, so nothing on the machine had anything to resolve.
--
-- ADDITIVE ONLY. Four nullable columns, no default, no rewrite of any row and
-- no edit to any applied migration. Every existing row reads all four as null,
-- which is byte-for-byte today's behaviour: the claim says `roster_slug: null`
-- and the machine runs the department template as before.
--
--   roster_slug         one of the roster's file names, or null. Written by
--                       `hire_agent` / `employee_create` (chosen by
--                       `_shared/roster-map.ts` rosterSlugFor, or named by them
--                       and checked against ROSTER_SLUGS before any write), or
--                       by `roster_backfill` on their word. Null when the roster
--                       has no role for this work (a recorded gap).
--   roster_slug_source  'hire' | 'backfill' | 'founder' — who decided. Null is
--                       "nobody has decided yet": the only rows the backfill
--                       proposes.
--   roster_fit          'exact' | 'rule' | 'nearest' | 'gap' | 'no-delivery' |
--                       'founder' — how the slug relates to the title.
--   roster_gap          what the roster lacked, in one sentence, when the fit
--                       is not exact. The record of a mapping decision, never a
--                       grade of the work.
--
-- THE SHAPE IS THE MACHINE'S. `^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$` is the
-- slug pattern the design gives morning and stwin for `--agent`: no space, no
-- leading `-`, no `/`, so a stored value can never become a flag or a path.
-- MEMBERSHIP in the 64 is checked by the handler (the list moves with the
-- roster; a CHECK here would need a migration for every new agent) and again
-- by the machine against its own manifest.
--
-- CONSISTENT BY CONSTRUCTION. A 'gap' or 'no-delivery' fit has no slug; an
-- 'exact', 'rule', 'nearest' or 'founder' fit has one. A fit is never written
-- without a source.

alter table public.agents
  add column if not exists roster_slug text,
  add column if not exists roster_slug_source text,
  add column if not exists roster_fit text,
  add column if not exists roster_gap text;

alter table public.agents
  drop constraint if exists agents_roster_slug_shape,
  add constraint agents_roster_slug_shape
    check (roster_slug is null or roster_slug ~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$');

alter table public.agents
  drop constraint if exists agents_roster_slug_source_known,
  add constraint agents_roster_slug_source_known
    check (roster_slug_source is null or roster_slug_source in ('hire', 'backfill', 'founder'));

alter table public.agents
  drop constraint if exists agents_roster_fit_known,
  add constraint agents_roster_fit_known
    check (roster_fit is null or roster_fit in ('exact', 'rule', 'nearest', 'gap', 'no-delivery', 'founder'));

alter table public.agents
  drop constraint if exists agents_roster_fit_agrees_with_slug,
  add constraint agents_roster_fit_agrees_with_slug
    check (
      roster_fit is null
      or (roster_fit in ('gap', 'no-delivery') and roster_slug is null)
      or (roster_fit in ('exact', 'rule', 'nearest', 'founder') and roster_slug is not null)
    );

alter table public.agents
  drop constraint if exists agents_roster_decided_by_someone,
  add constraint agents_roster_decided_by_someone
    check ((roster_slug is null and roster_fit is null) or roster_slug_source is not null);

alter table public.agents
  drop constraint if exists agents_roster_gap_length,
  add constraint agents_roster_gap_length
    check (roster_gap is null or char_length(roster_gap) <= 400);

comment on column public.agents.roster_slug is
  'One of morning''s employees/agents/<slug>.md, or null. Chosen at hire (_shared/roster-map.ts); never agent text.';
comment on column public.agents.roster_slug_source is
  'Who decided roster_slug: hire | backfill | founder. Null = nobody yet (the backfill''s only candidates).';
comment on column public.agents.roster_fit is
  'exact | rule | nearest | gap | no-delivery | founder — how roster_slug relates to role_title.';
comment on column public.agents.roster_gap is
  'What the roster lacked for this title, when roster_fit is not exact. A mapping record, not a grade.';
