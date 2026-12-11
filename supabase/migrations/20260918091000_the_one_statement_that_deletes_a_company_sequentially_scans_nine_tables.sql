-- Indexes for query shapes that exist in `supabase/functions/**` today, and for
-- the one statement that fans out into every tenant table at once.
--
-- NO INDEX IS ADDED HERE THAT A REAL CALL SITE DOES NOT ASK FOR. Each one names
-- the file and line it was derived from. An index nobody queries is not free: it
-- is paid for on every insert, and this repository's writes are far more common
-- than its reads.
--
-- ── THE CALL SITE THAT REACHES NINE TABLES AT ONCE ───────────────────────────
--
-- `supabase/functions/workspace/index.ts:1069-1073`:
--
--     /* THE ONE STATEMENT. The row that comes back is the proof it ran. */
--     const { data: gone, error: delErr } = await sr
--       .from("workspaces")
--       .delete()
--       .eq("id", workspaceId)
--       .select("id");
--
-- PostgreSQL does not index a foreign key's REFERENCING column for you. It
-- indexes the referenced side, because that is what the constraint needs to
-- validate an insert; the child side is left to whoever wrote the table. So for
-- every `on delete cascade` key pointing at `workspaces`, that one statement
-- makes the server run `delete from <child> where workspace_id = $1`, and where
-- there is no usable index on `<child>.workspace_id` the only plan available is
-- a sequential scan of the whole table — every company's rows read to find one
-- company's. Thirty-six tables cascade from `workspaces`.
--
-- ENUMERATED FROM THE CATALOGUE, not from the .sql text, on the throwaway
-- cluster `scripts/migrations-apply-check.sh` builds:
--
--     select c.relname from pg_class c
--     join pg_constraint con on con.conrelid = c.oid and con.contype = 'f'
--                           and con.confrelid = 'public.workspaces'::regclass
--     join pg_attribute a on a.attrelid = c.oid and a.attnum = any(con.conkey)
--                        and a.attname = 'workspace_id'
--     where not exists (
--       select 1 from pg_index i
--       join pg_attribute ia on ia.attrelid = c.oid and ia.attnum = i.indkey[0]
--       where i.indrelid = c.oid and ia.attname = 'workspace_id'
--         and i.indpred is null);
--
-- Ten tables came back. Nine are fixed below. The tenth is `stripe_events`, and
-- it is DELIBERATELY NOT TOUCHED: its index is
-- `(workspace_id, event_created_at desc) where workspace_id is not null`, and
-- the planner can use a partial index whose predicate is IMPLIED by the query —
-- `workspace_id = $1` uses a strict operator, so it implies
-- `workspace_id is not null`. The query above rejects it only because it filters
-- on `indpred is null`, which is a property of the QUERY and not of the table. A
-- second index there would be paid for on every webhook insert and used by
-- nothing.
--
-- THE SAME TRAP CAUGHT TWO PARTIAL INDEXES THAT DO *NOT* COVER THEIR TABLE.
-- `approvals_workspace_open_idx` is `where answered = false` and
-- `policies_workspace_active_idx` is `where status = 'active'`. Neither
-- predicate is implied by `workspace_id = $1` — an answered approval and an
-- archived policy are exactly the rows they exclude, and those are the rows that
-- accumulate. Both tables are covered below by an index with no predicate.
--
-- ── WHAT IS NOT MEASURED, SAID PLAINLY ───────────────────────────────────────
--
-- The reasoning above is about which PLANS are available, which is a structural
-- fact and is the only thing being claimed. No timing appears in this file. The
-- gate's cluster holds a handful of fixture rows, and on a table of five rows
-- PostgreSQL will correctly prefer a sequential scan to any index here — so an
-- EXPLAIN taken there would show the seq scan surviving and would prove nothing
-- either way. Speed against a populated database, lock behaviour under load, and
-- the duration of building these indexes on the live project are all
-- NOT_MEASURED, by anything in this repository.
--
-- `create index` and not `create index concurrently`: `concurrently` cannot run
-- inside a transaction block, and the migration runner wraps each file in one.
-- These tables are small on the live project today; if one is ever large enough
-- that the ACCESS EXCLUSIVE lock matters, that is a separate migration run
-- deliberately, not a flag smuggled in here.

-- ── approvals ────────────────────────────────────────────────────────────────
--
-- `workspace/index.ts:7578-7583` — the founder's decision history, the list of
-- everything the user has already answered:
--
--     .from("approvals")
--     .select("id, mission_id, objective_id, question, answered, answer, ...")
--     .eq("workspace_id", workspaceId)
--     .eq("answered", true)
--     .order("answered_at", { ascending: false, nullsFirst: false })
--     .limit(Math.min(200, Math.max(1, Number(body.limit) || 50)));
--
-- The existing `approvals_workspace_open_idx (workspace_id, created_at desc)
-- where answered = false` is the EXACT COMPLEMENT of this query: it indexes the
-- open questions, and this reads the closed ones. Open approvals are bounded —
-- the user answers them. Answered ones are the set that only ever grows, and they had
-- no index at all, so the plan was a scan plus a sort, every time the page
-- loaded, over every company's approvals.
--
-- `nulls last` is not decoration: `nullsFirst: false` on a descending order is
-- `desc nulls last`, and PostgreSQL's default for `desc` is NULLS FIRST. An
-- index in the other null order cannot serve the sort, so the sort node stays
-- and the index buys only the filter.
create index if not exists approvals_workspace_answered_idx
  on public.approvals (workspace_id, answered_at desc nulls last)
  where answered;

-- Two call sites read approvals BY PATTERN within a workspace, and neither is
-- covered by the partial open-questions index:
--
--   `workspace/index.ts:5531-5535`  .eq("workspace_id", …)
--                                   .eq("pattern", BILLING_EXHAUSTED_PATTERN)
--   `workspace/index.ts:6414-6419`  .eq("workspace_id", …)
--                                   .in("pattern", sweepPatterns)
--                                   .order("created_at", { ascending: false })
--                                   .limit(sweepWindow)
--
-- The second one runs on every advance tick, and its own comment says a full
-- window "may be hiding the row that decides" — so it wants the NEWEST rows for
-- a small set of patterns, which is precisely `(workspace_id, pattern,
-- created_at desc)`: equality, equality/IN, then an ordered range.
--
-- This index has no predicate, so it is also the one that covers the cascade at
-- workspace/index.ts:1069 for this table. That is why no bare `(workspace_id)`
-- index is added here — it would be a strict prefix of this one and never
-- independently chosen.
create index if not exists approvals_workspace_pattern_idx
  on public.approvals (workspace_id, pattern, created_at desc);

-- ── employee_skills ──────────────────────────────────────────────────────────
--
-- `workspace/index.ts:2002-2005` — which employee carries which skill, read
-- whole for the whole company:
--
--     const { data: grantRows, error: grantsErr } = await sr.from("employee_skills")
--       .select("skill_id, agent_id")
--       .eq("workspace_id", workspaceId)
--       .limit(500);
--
-- The table's indexes are `(agent_id)`, `(agent_id, skill_id)` and the primary
-- key. `workspace_id` leads none of them, so this reads every company's grants
-- to return one company's — the shape 20260901140000 exists to make impossible
-- to get WRONG, here costing a full scan to get right.
create index if not exists employee_skills_workspace_idx
  on public.employee_skills (workspace_id);

-- ── policies ─────────────────────────────────────────────────────────────────
--
-- `workspace/index.ts:7794-7799` — the OS brief, which lists policies with NO
-- status filter:
--
--     .from("policies")
--     .select("*")
--     .eq("workspace_id", workspaceId)
--     .order("created_at", { ascending: false })
--     .limit(OS_BRIEF_CAPS.policies);
--
-- `policies_workspace_active_idx` is `where status = 'active'`, so it cannot
-- serve this query at all: the rows it excludes — superseded and archived
-- policies — are exactly the ones this list is meant to show alongside the live
-- ones, and they are the ones that accumulate. The other reader,
-- `_shared/context-pack-load.ts:194-198`, DOES filter `status = 'active'` and
-- keeps using the existing partial index; this is added beside it, not instead.
create index if not exists policies_workspace_created_idx
  on public.policies (workspace_id, created_at desc);

-- ── the remaining cascade-only tables ────────────────────────────────────────
--
-- For these five, the justification is the ONE call site at
-- workspace/index.ts:1069 and nothing else. Measured, and stated so the claim
-- is not read as wider than it is: `grep -rn 'from("<table>")' -A6` across
-- `supabase/functions/**` finds no select on any of them that filters
-- `workspace_id`. `mission_steps` is read by mission_id
-- (`mission_steps_mission_idx` serves it), `mission_outcomes` by mission_id,
-- `employee_definitions` by agent_id, `service_tokens` by token_hash,
-- `social_publish_attempt` by post_id, `session_learnings` not at all. Each of
-- those existing indexes is correct and stays.
--
-- What none of them can do is answer `where workspace_id = $1`, which is the
-- query the cascade issues. `session_learnings` and `mission_outcomes` also
-- cascade from `missions`, and both already have an index leading with
-- `mission_id`, so only the workspaces side is missing.
create index if not exists mission_steps_workspace_idx
  on public.mission_steps (workspace_id);

create index if not exists mission_outcomes_workspace_idx
  on public.mission_outcomes (workspace_id);

create index if not exists session_learnings_workspace_idx
  on public.session_learnings (workspace_id);

create index if not exists employee_definitions_workspace_idx
  on public.employee_definitions (workspace_id);

create index if not exists service_tokens_workspace_idx
  on public.service_tokens (workspace_id);

create index if not exists social_publish_attempt_workspace_idx
  on public.social_publish_attempt (workspace_id);
