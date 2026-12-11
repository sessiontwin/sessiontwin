-- 2026-09-18 · A guard one statement steps around is not a guard.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHAT WAS MEASURED, AND HOW
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Measured 2026-09-18 on the throwaway cluster `scripts/migrations-apply-check.sh`
-- builds (PostgreSQL 16, every migration applied from empty, connected as the
-- superuser `postgres`). Not read off the .sql text — enumerated from the
-- catalogue and then executed.
--
-- TEN tables in `public` carry an append-only guard that fires on DELETE or
-- TRUNCATE, not the four this was reported as:
--
--     checkout_redemptions   money_ledger_guard
--     founder_rulings        founder_rulings_append_only
--     license_activations    money_ledger_guard
--     mission_outcomes       mission_outcomes_guard
--     model_lane_calls       model_lane_calls_guard
--     session_learnings      session_learnings_guard
--     skill_carries          skill_carries_append_only
--     stripe_events          money_ledger_guard
--     twin_snapshots         twin_snapshots_guard
--     workspace_deletions    workspace_deletions_guard
--
-- Twenty triggers across them, every one `tgenabled = 'O'` (fires for an ORIGIN
-- session only), and `select count(*) from pg_event_trigger` returned 0: this
-- database had no DDL event trigger at all.
--
-- FOUR STATEMENTS WALKED PAST ALL TWENTY. One row was inserted into each of
-- model_lane_calls, session_learnings, founder_rulings and skill_carries first,
-- and the control was run: `delete from public.model_lane_calls` IS refused by
-- the existing guard ("model_lane_calls rows are never deleted directly …"), so
-- the guards are real and awake. Then, in the same session:
--
--   1. drop table public.model_lane_calls cascade;          → DROP TABLE
--      (all four dropped; to_regclass() null for each; no trigger raised)
--   2. drop schema public cascade;                          → DROP SCHEMA
--      ("drop cascades to 63 other objects" — including every guard FUNCTION)
--   3. alter table public.model_lane_calls drop column input_tokens;
--      alter table public.model_lane_calls drop column output_tokens;
--                                                           → ALTER TABLE
--      (the meter's two integers gone, the row still there, guard silent)
--   4. set session_replication_role = replica;
--      delete from public.model_lane_calls;                 → DELETE 1
--
-- WHO CAN ACTUALLY DO THAT, measured rather than assumed — this matters,
-- because it decides what the fix below is worth. Under `set role service_role`
-- (the role every Edge handler runs as, and the role a leaked
-- SUPABASE_SERVICE_ROLE_KEY becomes):
--
--     drop table public.model_lane_calls            ERROR: must be owner of table
--     alter table … disable trigger …               ERROR: must be owner of table
--     set session_replication_role = replica        ERROR: permission denied to set
--                                                          parameter
--     create event trigger …                        ERROR: permission denied to create
--                                                          event trigger
--
-- So all four escapes need the table OWNER or a superuser — on the hosted
-- project, the `postgres` connection string: `supabase db push`, the dashboard
-- SQL editor, a CI job holding the database password, or one paste at the
-- founder's terminal. That is not a small threat surface, and it is exactly the
-- one where an accident and a refactor live. It is also the reason this file
-- does not pretend to be a privilege boundary. See the last section.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHAT THIS FILE CLOSES
-- ═══════════════════════════════════════════════════════════════════════════
--
--   1. DROP TABLE on any of the ten — refused by a `sql_drop` event trigger.
--   2. DROP SCHEMA (any schema, including `public … cascade`) — refused by a
--      `ddl_command_start` event trigger, which fires BEFORE anything is
--      dropped. That ordering is not a preference: with the guard function
--      living in `public`, `drop schema public cascade` was measured to
--      complete without firing a `sql_drop` trigger at all, because the
--      cascade removes the trigger's own function. The function therefore
--      lives in its own schema below, AND the refusal is made at
--      ddl_command_start where nothing has been dropped yet. Belt and braces,
--      because one of the two was measured to fail.
--   3. ALTER TABLE … DROP COLUMN on any of the ten — refused twice over, by
--      the `sql_drop` trigger (a dropped column is a dropped object) and by a
--      `ddl_command_end` trigger that refuses every ALTER TABLE on these
--      tables. The second one is what also catches `ALTER TABLE … DISABLE
--      TRIGGER` and `… ENABLE REPLICA TRIGGER`, which drop nothing.
--   4. DROP TRIGGER on any of their guards, and `drop function … cascade`
--      which takes the triggers with it — the dropped triggers are reported to
--      `sql_drop` and refused there.
--   5. session_replication_role = replica emptying them with DELETE, UPDATE or
--      TRUNCATE — closed by `ALTER TABLE … ENABLE ALWAYS TRIGGER` on all
--      twenty guards. Measured: with `tgenabled = 'A'`, the same
--      `delete from public.model_lane_calls` that returned DELETE 1 under
--      replica raises the guard's own refusal, and the ordinary (origin) path
--      is unchanged.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHAT THIS FILE PROVABLY CANNOT CLOSE — READ THIS BEFORE QUOTING THE GREEN
-- ═══════════════════════════════════════════════════════════════════════════
--
-- ── A. `session_replication_role = replica` DISABLES EVENT TRIGGERS TOO.
--    NOT CLOSED. Measured, with a `sql_drop` event trigger installed and
--    demonstrably firing for a plain DROP TABLE:
--
--        begin;
--        set local session_replication_role = replica;
--        drop table public.model_lane_calls;      → DROP TABLE
--
--    No fire. PostgreSQL skips event triggers for a session that is not in the
--    ORIGIN replication role, so the setting that this file closes for DML and
--    TRUNCATE (point 5 above) remains a master key for DDL. A superuser who
--    sets it can still drop these tables, their columns and their triggers,
--    and nothing in this database will observe it.
--
--    It is a SUSET parameter: `service_role` is refused it (measured above),
--    so this is not reachable from the Edge or from a leaked service key. It
--    is reachable by a superuser, and by nobody else.
--
--    An event trigger cannot reach the SET itself. `SET` is not DDL; no event
--    fires for it; there is no `ddl_command_start` tag for it. This is not a
--    gap in the implementation below — it is a property of where PostgreSQL
--    dispatches event triggers, and no trigger of any kind can close it.
--
-- ── B. A SUPERUSER CAN REMOVE THIS GUARD IN ONE STATEMENT, UNOBSERVED.
--    NOT CLOSED, and the two obvious ways to close it were tried and measured
--    not to work:
--
--        drop event trigger st_probe_drop;        → DROP EVENT TRIGGER
--          (with that very trigger installed on `sql_drop`: DROP EVENT TRIGGER
--           does not report a dropped object to sql_drop, so it cannot defend
--           itself there)
--
--        create event trigger … on ddl_command_start
--          when tag in ('ALTER EVENT TRIGGER', …)
--          → ERROR: event triggers are not supported for ALTER EVENT TRIGGER
--          (so `alter event trigger … disable` is unreachable as well)
--
--    Event triggers are also skipped entirely in single-user standalone mode.
--
--    THEREFORE, PLAINLY: what is added below is a TRIPWIRE, not a boundary. It
--    turns a one-statement accident — a stray `drop table`, a schema reset, a
--    migration that rewrites a column, a `db reset` pointed at the wrong
--    project — into a refusal with a sentence. It does not stop a superuser
--    who has decided to destroy the evidence; two statements still do that.
--    A file that claimed otherwise would be worth less than the hole.
--
-- ── C. NOT_MEASURED: WHETHER THIS APPLIES ON THE HOSTED PROJECT AT ALL.
--    `CREATE EVENT TRIGGER` requires superuser. On the hosted Supabase project
--    migrations are applied as `postgres`, which is NOT a superuser there; this
--    repository has no way to ask that database anything, and the gate applies
--    every migration as a local superuser, so it cannot tell the difference.
--    If `supabase db push` refuses these statements, the push fails loudly with
--    "permission denied to create event trigger" and the founder sees it — this
--    file is deliberately NOT wrapped in a capability check that would degrade
--    to a NOTICE, because a security guard that silently becomes absent is the
--    exact failure mode this file exists to end. (That is the opposite choice
--    from 20260821093000's disarmed clock, and for the opposite reason: a clock
--    that does not run is visible in the rows it fails to make; a guard that
--    does not guard is visible in nothing at all, until the day it matters.)
--
-- ── D. STATUS: WRITTEN, NOT APPLIED. It reaches the live project only when the
--    founder runs `supabase db push`. Until then it has touched nothing.
--
-- ── E. NOT_MEASURED: lock behaviour, duration, or cost against a populated
--    database. Nothing in this repository measures any of those.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE WAY OUT, NAMED — because a refusal you cannot get past is a brick
-- ═══════════════════════════════════════════════════════════════════════════
--
-- A later migration that legitimately has to change one of these ten tables
-- says so, in one line, in its own file:
--
--     set stwin.evidence_ddl = 'i-know-this-destroys-evidence';
--     alter table public.model_lane_calls add column …;
--     reset stwin.evidence_ddl;
--
-- That is a session setting, and anyone who can run the DDL can set it. It is
-- not a privilege check and is not pretending to be one (see B). It exists so
-- that the change is DELIBERATE and shows up in the diff of the migration that
-- made it, which is the whole of what an append-only directory buys.
--
-- `supabase_admin` is exempt unconditionally. It is the platform's own
-- superuser on the hosted project; it can `drop event trigger` in one statement
-- regardless, so exempting it removes no protection that existed, and it keeps
-- Supabase's own maintenance from tripping over a guard it never agreed to.
-- The exemption is by role NAME, not by the superuser attribute: the local
-- `postgres` superuser this gate runs as is NOT exempt, which is what makes the
-- proofs below mean anything.

-- ── THE GUARD LIVES OUTSIDE public ───────────────────────────────────────────
--
-- Measured (see point 2 of WHAT THIS FILE CLOSES): a `sql_drop` trigger whose
-- function was in `public` did not fire for `drop schema public cascade`, since
-- the cascade takes the function with it. Its own schema, granted to nobody.
create schema if not exists stwin_guard;
revoke all on schema stwin_guard from public;

-- USAGE goes back to public, and the three helper functions below keep their
-- default EXECUTE. That is not an oversight and it is not a call surface worth
-- anything: an event trigger function is invoked WITHOUT an ACL check, but the
-- helpers it calls are ordinary function calls made AS WHOEVER RAN THE DDL. A
-- `service_role` session dropping its own temp table would otherwise get
-- "permission denied for function" from a guard that has nothing to say about
-- temp tables. The helpers read a hardcoded list of table names, the catalogue
-- every role can already read, and one session setting. Nothing in stwin_guard
-- writes anything or holds any privilege to lend.
grant usage on schema stwin_guard to public;

comment on schema stwin_guard is
  'Holds the DDL event triggers that protect the append-only evidence tables, and nothing else. Deliberately not `public`: a guard function that lives in the schema it protects is dropped by the same `drop schema public cascade` it is supposed to refuse, and was measured to fire nothing at all when that happened. Not in api.schemas (supabase/config.toml), so PostgREST never sees it.';

-- Setting this for the rest of this file: everything below is exactly the
-- deliberate, in-a-migration change the exemption exists for, and stating it
-- here means re-applying this file against a database that already has the
-- guard does not trip over it.
set stwin.evidence_ddl = 'i-know-this-destroys-evidence';

-- ── THE LIST, EXPLICIT ───────────────────────────────────────────────────────
--
-- Enumerated from the catalogue (every table in `public` carrying a trigger
-- that fires on DELETE or TRUNCATE) and then WRITTEN DOWN, rather than
-- re-derived at fire time. A guard whose subject is computed from the same
-- catalogue an attacker is editing can be emptied by editing that catalogue;
-- and a reader of this file must be able to see which tables are covered
-- without running a query. The self-audit at the bottom is what keeps the list
-- from silently falling behind.
create or replace function stwin_guard.protected_evidence_tables()
returns text[]
language sql
immutable
set search_path = pg_catalog
as $$
  select array[
    'checkout_redemptions',
    'founder_rulings',
    'license_activations',
    'mission_outcomes',
    'model_lane_calls',
    'session_learnings',
    'skill_carries',
    'stripe_events',
    'twin_snapshots',
    'workspace_deletions'
  ]::text[];
$$;

comment on function stwin_guard.protected_evidence_tables() is
  'The ten tables in public that carry an append-only guard, as of 2026-09-18. Enumerated from pg_trigger (any trigger firing on DELETE or TRUNCATE) and then written down on purpose. A later migration that adds an eleventh guarded table must add it here too; stwin_guard.unprotected_guarded_tables() is the query that says when one is missing.';

create or replace function stwin_guard.evidence_ddl_is_deliberate()
returns boolean
language plpgsql
stable
set search_path = pg_catalog
as $$
begin
  -- The platform's own superuser. See the header: it can remove this guard in
  -- one statement anyway, so the exemption costs nothing and keeps hosted
  -- maintenance working. By NAME, never by the superuser attribute.
  if current_user = 'supabase_admin' then
    return true;
  end if;

  -- The declared, in-a-migration change. Not a privilege check.
  if pg_catalog.current_setting('stwin.evidence_ddl', true)
     = 'i-know-this-destroys-evidence' then
    return true;
  end if;

  return false;
end;
$$;

comment on function stwin_guard.evidence_ddl_is_deliberate() is
  'True when the session has declared that it is changing the evidence tables on purpose: current_user is supabase_admin, or stwin.evidence_ddl is set to the exact break-glass string. Anyone who can run the DDL can set that GUC — this is a deliberateness check, NOT a privilege boundary, and the migration header says so at length.';

-- ── 1, 3, 4: DROP TABLE / DROP COLUMN / DROP TRIGGER ─────────────────────────
--
-- `sql_drop` fires after the objects are removed and before the command
-- commits, so raising here rolls the whole statement back. Measured to fire for
-- DROP TABLE and for ALTER TABLE … DROP COLUMN.
create or replace function stwin_guard.refuse_evidence_drop()
returns event_trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  protected text[] := stwin_guard.protected_evidence_tables();
  o         record;
  victim    text;
  what      text;
begin
  if stwin_guard.evidence_ddl_is_deliberate() then
    return;
  end if;

  for o in select * from pg_catalog.pg_event_trigger_dropped_objects() loop
    continue when o.is_temporary;
    victim := null;

    if o.object_type = 'table'
       and o.schema_name = 'public'
       and o.object_name = any (protected) then
      victim := o.object_name;
      what   := pg_catalog.format('the table public.%s and every row in it', victim);

    elsif o.object_type = 'table column'
       -- object_identity is 'public.<table>.<column>'
       and pg_catalog.split_part(o.object_identity, '.', 1) = 'public'
       and pg_catalog.split_part(o.object_identity, '.', 2) = any (protected) then
      victim := pg_catalog.split_part(o.object_identity, '.', 2);
      what   := pg_catalog.format('the column %s — the evidence itself, with the row left in place so nothing looks wrong', o.object_identity);

    elsif o.object_type = 'trigger'
       -- object_identity is '<trigger name> on public.<table>'
       and o.object_identity ~ ' on public\.' then
      victim := pg_catalog.regexp_replace(o.object_identity, '^.* on public\.', '');
      if victim = any (protected) then
        what := pg_catalog.format('the guard %s — which leaves the table looking guarded to anyone who does not read pg_trigger', o.object_identity);
      else
        victim := null;
      end if;
    end if;

    if victim is not null then
      raise exception
        'refused: this statement would destroy %. public.% is an append-only evidence table (%). Its row-level guard cannot see a DROP at all — that is why this event trigger exists. If the change is deliberate, say so in the migration that makes it: set stwin.evidence_ddl = ''i-know-this-destroys-evidence''; … ; reset stwin.evidence_ddl;',
        what, victim, tg_tag
        using errcode = 'restrict_violation';
    end if;
  end loop;
end;
$$;

revoke all on function stwin_guard.refuse_evidence_drop() from public;

comment on function stwin_guard.refuse_evidence_drop() is
  'Refuses any DROP that would remove one of the ten append-only evidence tables, a column of one, or a trigger on one. Runs on sql_drop, which fires after the objects are gone and before the command commits, so the exception rolls the drop back. Does NOT fire under session_replication_role = replica — measured, and stated in the migration header as NOT CLOSED.';

-- ── 2: DROP SCHEMA ───────────────────────────────────────────────────────────
--
-- At ddl_command_start nothing has been dropped yet, which is the only place
-- this can be caught: `drop schema public cascade` takes the guard function
-- with it, and was measured to complete in silence when the function lived in
-- `public`. Every schema, not only `public`: this product has no legitimate
-- DROP SCHEMA, and the one that matters is `cascade` over everything.
create or replace function stwin_guard.refuse_schema_drop()
returns event_trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if stwin_guard.evidence_ddl_is_deliberate() then
    return;
  end if;

  raise exception
    'refused: DROP SCHEMA. `drop schema public cascade` removes all ten append-only evidence tables, every guard trigger and every guard function in one statement, and was measured to fire nothing. This product has no supported DROP SCHEMA. If it is deliberate, say so in the migration that does it: set stwin.evidence_ddl = ''i-know-this-destroys-evidence''; … ; reset stwin.evidence_ddl;'
    using errcode = 'restrict_violation';
end;
$$;

revoke all on function stwin_guard.refuse_schema_drop() from public;

comment on function stwin_guard.refuse_schema_drop() is
  'Refuses DROP SCHEMA outright, at ddl_command_start — before anything is dropped. It has to be caught there: a cascade over public removes the guard function itself, and a sql_drop trigger whose function was in public was measured NOT to fire for it.';

-- ── 3 (the half that drops nothing): ALTER TABLE ─────────────────────────────
--
-- `alter table … disable trigger` removes no object, so sql_drop never sees it.
-- ddl_command_end reports the relation each ALTER TABLE touched. Every ALTER
-- TABLE on the ten is refused, not only the dangerous sub-commands: PostgreSQL
-- does not expose the sub-command list to SQL, and a guard that guessed from
-- the query text would be a guard that a line break gets past. The cost is
-- named and priced: a later migration adding a column to one of these tables
-- writes the break-glass line, which is one line and a visible one.
create or replace function stwin_guard.refuse_evidence_alter()
returns event_trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  protected text[] := stwin_guard.protected_evidence_tables();
  o         record;
  nsp       text;
  rel       text;
begin
  if stwin_guard.evidence_ddl_is_deliberate() then
    return;
  end if;

  for o in select * from pg_catalog.pg_event_trigger_ddl_commands() loop
    continue when o.classid <> 'pg_catalog.pg_class'::pg_catalog.regclass;

    select n.nspname, c.relname
      into nsp, rel
      from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where c.oid = o.objid;

    if nsp = 'public' and rel = any (protected) then
      raise exception
        'refused: % on public.%, an append-only evidence table. ALTER TABLE is how a guard is turned off (DISABLE TRIGGER, ENABLE REPLICA TRIGGER) and how the evidence is removed while the rows stay (DROP COLUMN); neither fires the table''s own triggers. If the change is deliberate, say so in the migration that makes it: set stwin.evidence_ddl = ''i-know-this-destroys-evidence''; … ; reset stwin.evidence_ddl;',
        tg_tag, rel
        using errcode = 'restrict_violation';
    end if;
  end loop;
end;
$$;

revoke all on function stwin_guard.refuse_evidence_alter() from public;

comment on function stwin_guard.refuse_evidence_alter() is
  'Refuses every ALTER TABLE on the ten append-only evidence tables, at ddl_command_end. Deliberately coarse: PostgreSQL does not expose ALTER TABLE sub-commands to SQL, so DISABLE TRIGGER cannot be told from ADD COLUMN without parsing the query text, and a guard that parses text is a guard a line break gets past. The break-glass GUC is the documented way through.';

-- ── 5: THE REPLICA ROLE, FOR DML AND TRUNCATE ────────────────────────────────
--
-- `session_replication_role = replica` skips every trigger whose tgenabled is
-- 'O'. All twenty guards were 'O'. `ENABLE ALWAYS` makes them fire in both
-- roles — measured: the delete that returned DELETE 1 under replica now raises
-- the guard's own refusal, and the origin path is unchanged.
--
-- ONLY THE TRIGGERS THAT DO NOT FIRE ON INSERT. `pg_restore --disable-triggers`
-- and `pg_dump --disable-triggers` work by setting exactly this parameter, and
-- an ALWAYS trigger on INSERT would refuse rows during a legitimate restore —
-- founder_rulings_guard checks auth.users on insert, and during a restore that
-- table may not be populated yet. So `founder_rulings_guard_trg` and
-- `skill_carries_guard_trg` (both `before insert or update`) stay ORIGIN, and
-- the residual is named rather than hidden: an UPDATE to those two tables from
-- a replica-role session is still unguarded. Every DELETE and every TRUNCATE on
-- all ten is covered.
do $$
declare
  t   text;
  trg record;
  n   int := 0;
begin
  foreach t in array stwin_guard.protected_evidence_tables() loop
    if to_regclass('public.' || quote_ident(t)) is null then
      raise warning 'stwin_guard: public.% is in the protected list but does not exist', t;
      continue;
    end if;

    for trg in
      select tg.tgname
        from pg_trigger tg
        join pg_class     c on c.oid = tg.tgrelid
        join pg_namespace ns on ns.oid = c.relnamespace
       where not tg.tgisinternal
         and ns.nspname = 'public'
         and c.relname = t
         and (tg.tgtype & 4) = 0          -- never fires on INSERT; see above
         and tg.tgenabled = 'O'
    loop
      execute format('alter table public.%I enable always trigger %I', t, trg.tgname);
      n := n + 1;
      raise notice 'stwin_guard: public.%.% now fires in every replication role', t, trg.tgname;
    end loop;
  end loop;

  raise notice 'stwin_guard: % guard trigger(s) moved from ORIGIN to ALWAYS', n;
end $$;

-- ── THE EVENT TRIGGERS THEMSELVES ────────────────────────────────────────────
--
-- Created last, after the ALTER TABLEs above, so this file does not refuse
-- itself on a database where it is being re-applied.
drop event trigger if exists stwin_guard_refuse_evidence_drop;
create event trigger stwin_guard_refuse_evidence_drop
  on sql_drop
  execute function stwin_guard.refuse_evidence_drop();

drop event trigger if exists stwin_guard_refuse_schema_drop;
create event trigger stwin_guard_refuse_schema_drop
  on ddl_command_start
  when tag in ('DROP SCHEMA')
  execute function stwin_guard.refuse_schema_drop();

drop event trigger if exists stwin_guard_refuse_evidence_alter;
create event trigger stwin_guard_refuse_evidence_alter
  on ddl_command_end
  when tag in ('ALTER TABLE')
  execute function stwin_guard.refuse_evidence_alter();

-- ── THE LIST CANNOT SILENTLY FALL BEHIND ─────────────────────────────────────
--
-- A later migration that adds an eleventh guarded evidence table and forgets
-- this file would leave that table exactly as unprotected as all ten were this
-- morning, with nothing saying so. This function is the query that answers it;
-- the WARNING below runs it once, here, so a mismatch present on the day this
-- migration is applied is already loud.
--
-- It is a WARNING and not an exception on purpose: this file must not turn a
-- future, unrelated migration chain red, and the table it would be complaining
-- about is guarded against DML either way. Whether anything RUNS this check on
-- every push is supabase/test/'s question, not this file's — and today the
-- answer is nothing does.
create or replace function stwin_guard.unprotected_guarded_tables()
returns table (relname text)
language sql
stable
set search_path = pg_catalog
as $$
  select distinct c.relname::text
    from pg_trigger t
    join pg_class     c  on c.oid = t.tgrelid
    join pg_namespace ns on ns.oid = c.relnamespace
   where not t.tgisinternal
     and ns.nspname = 'public'
     and ((t.tgtype & 8) > 0 or (t.tgtype & 32) > 0)   -- DELETE or TRUNCATE
     and c.relname <> all (stwin_guard.protected_evidence_tables())
   order by 1;
$$;

comment on function stwin_guard.unprotected_guarded_tables() is
  'Every table in public that carries a DELETE or TRUNCATE guard trigger but is NOT in stwin_guard.protected_evidence_tables(). Empty is the correct answer. A name here is a table whose rows are guarded and whose TABLE is not: one DROP TABLE still empties it.';

do $$
declare missing text;
begin
  select string_agg(relname, ', ' order by relname)
    into missing
    from stwin_guard.unprotected_guarded_tables();
  if missing is not null then
    raise warning 'stwin_guard: guarded but NOT protected from DDL: % — add them to stwin_guard.protected_evidence_tables() in a new migration', missing;
  else
    raise notice 'stwin_guard: every table carrying a DELETE or TRUNCATE guard is in the protected list';
  end if;
end $$;

reset stwin.evidence_ddl;
