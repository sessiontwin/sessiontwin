#!/usr/bin/env bash
# Apply every migration, in order, to a throwaway PostgreSQL cluster — then
# prove the two guarantees that live in the database and nowhere else.
#
# WHY THIS EXISTS. Until 2026-08-22 no migration in this repo had ever been
# executed by anything but the production database. `supabase db push` was the
# first and only reader. A syntax error, a column added in the wrong order, or
# a `create or replace` that silently changed a function's signature would have
# been discovered on deploy day, against the live plane, by the founder.
#
# It also proves what source-shape tests cannot: the claim cap and the dedupe
# uniqueness are enforced by the DATABASE, so they hold even if an Edge check
# is bypassed, refactored away, or raced past.
#
#   ./scripts/migrations-apply-check.sh
#
# Needs local postgres (brew install postgresql@16). Touches nothing but a
# temp directory; never connects to any hosted database.
set -euo pipefail
export LC_ALL=C            # macOS: postmaster refuses to start without it

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PGPORT_CHECK:-55432}"
TMP="$(mktemp -d /tmp/st-migrate-XXXXXX)"
PGDATA="$TMP/data"
SOCK="$TMP"

# ── HANDING THE CLUSTER ON, WITHOUT LOWERING ANYTHING ────────────────────────
#
# `scripts/local-plane-check.sh` needs a cluster with every migration applied so
# the real edge handlers can run against real Postgres. Standing up a SECOND one
# would mean a second copy of the twenty lines below, and a second copy is how
# `test/harness/supabase-plane/supabase-fake.js`'s RPC bodies drifted from their
# migrations without a single test going red. So this script keeps the only copy
# and lends the result.
#
# IT CANNOT BECOME A WAY TO SKIP ANYTHING. `ST_KEEP_CLUSTER` changes exactly one
# thing — whether `cleanup` tears the cluster down — and it is honoured ONLY
# when `PASSED=1`, which is set at the very end of this file, after every
# assertion has already run and `set -e` has already exited non-zero if one
# failed. There is no reachable path where a caller receives a cluster without
# the full gate having passed first. The caller then owns the shutdown.
PASSED=0
cleanup() {
  if [ -n "${ST_KEEP_CLUSTER:-}" ] && [ "$PASSED" = "1" ]; then
    printf 'ST_PG_SOCK=%s\nST_PG_PORT=%s\nST_PG_DB=st_migrate\nST_PG_DATA=%s\nST_PG_TMP=%s\n' \
      "$SOCK" "$PORT" "$PGDATA" "$TMP" > "$ST_KEEP_CLUSTER"
    echo "── cluster left running at $TMP — the caller of ST_KEEP_CLUSTER owns the shutdown"
    return
  fi
  pg_ctl -D "$PGDATA" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap cleanup EXIT

# ── THE UNIT THIS GATE GRADES IN (--encoding=UTF8 added 2026-09-01) ──────────
#
# THIS LINE USED TO READ:
#
#     initdb -D "$PGDATA" -U postgres --auth=trust
#
# with no --encoding. `export LC_ALL=C` on line 20 then decided it: initdb
# derives the default encoding from the locale, and the C locale maps to
# SQL_ASCII. Every run of this gate since it was written built
#
#     datname    | encoding  | datcollate | datctype
#     st_migrate | SQL_ASCII | C          | C
#
# and graded every migration in supabase/migrations/ against it.
#
# WHY THAT IS NOT A DETAIL. `char_length` is defined in CHARACTERS, and in
# SQL_ASCII Postgres has no character boundaries to find — it counts BYTES.
# `grep -n char_length supabase/migrations/*.sql` lists them; they are the
# product's own input bounds, and under SQL_ASCII every one silently became a
# BYTE bound — four times looser than written for emoji, roughly double for
# Hebrew. Those are the two alphabets this product's founder and its users
# actually type. (No count is written here on purpose: a hand-typed number about
# repository state is the defect this file's sibling banner already had to have
# removed. Run the grep.)
#
# Measured 2026-09-01 on one cluster with two databases differing ONLY in
# encoding, using the constraint text copied verbatim out of the two migrations
# named below. To reproduce: `create database d template template0 encoding
# 'SQL_ASCII' lc_collate 'C' lc_ctype 'C'` alongside the same with 'UTF8', put
# the same CHECK on a table in each, and insert the same emoji into both.
#
#   scheduled_instructions.goal, 5 emoji   SQL_ASCII: ACCEPTED   UTF8: 23514
#     (check char_length(goal) between 8 and 500 — 5 characters, 20 bytes)
#   session_learnings.statement, 10 emoji  SQL_ASCII: ACCEPTED   UTF8: 23514
#     (check char_length(statement) between 20 and 600 — 10 chars, 40 bytes)
#   an emoji pair as JSON \uXXXX escapes   SQL_ASCII: 22P05      UTF8: accepted
#     ('{"a":"\\ud83d\\ude00"}'::jsonb ->> 'a' — "unsupported Unicode escape
#     sequence"; SQL_ASCII has no codepoint above 127 to translate into. NOTE,
#     because it was reported to this lane the other way round and measured
#     otherwise: the RAW-UTF-8-bytes form of the same literal passes in BOTH,
#     because SQL_ASCII does no conversion and hands the bytes straight back.
#     Only the escaped form separates them.)
#
# So the old cluster was wrong in BOTH directions at once: it admitted rows the
# constraint as written refuses, and it refused text the constraint as written
# admits. A gate that grades in the wrong unit is worse than no gate, because
# its green gets quoted. `f748faf` fixed a bound that failed open; that fix
# could not have gone red here, because this cluster would have accepted the
# row the handler wrongly admitted.
#
# AND IT REACHED FURTHER THAN THIS FILE. `scripts/local-plane-check.sh` never
# calls initdb — it borrows this cluster through ST_KEEP_CLUSTER — so the real
# edge handlers were exercised against the byte-counting database too.
#
# WHY THE ARGUMENT DOES NOT DEPEND ON WHAT THE HOSTED PLANE IS. Nothing in this
# repository measures the hosted database's encoding, and this gate is
# forbidden to look. It does not need to: the constraints in
# supabase/migrations/ say `char_length`, which means characters, and this
# cluster must be able to tell characters apart in order to grade them. UTF8 is
# also what supabase/migrations/20260901150000_*.sql:280 states the hosted
# database is — REPORTED THERE, NOT MEASURED HERE, and cited as the repository's
# stated belief rather than as a fact this run established.
#
# --locale=C IS DELIBERATE AND STAYS. Line 20's comment is still true: without
# it the postmaster refuses to start on this machine. C is encoding-independent,
# so initdb accepts C + UTF8, and the postmaster starts. Whether every migration
# still applies under UTF8 is not asserted in this comment — the loop below is
# what answers it, every run, and it is allowed to say no.
#
# WHAT THIS STILL DOES NOT FIX, stated so the green is not over-read: COLLATION.
# `char_length` follows the encoding and is now right; ordering, LIKE, and
# unique indexes on text follow datcollate, which is C here. What the hosted
# database collates in is NOT_MEASURED, by anything, and this gate will not
# guess. Every assertion below that depends on text ORDER is therefore weaker
# than it looks; none of them currently do.
# A GATE THAT DIES MUTE IS NOT A GATE. Measured 2026-09-17 on a Linux container
# where this ran as root: initdb refuses root ("cannot be run as root"), `set -e`
# fired, the EXIT trap removed $TMP — and with it initdb.log, the only line
# that said why. The caller saw exit 1 and nothing else; bin/check-all.js
# recorded it as "FAIL (127)" beside a PATH problem and the two were
# indistinguishable. Now the log is printed before the trap can delete it,
# and the one cause that cannot be fixed from inside this script is named.
#
# AND IT NAMES THE CAUSE IT ACTUALLY HAS (2026-09-18). This block printed the
# root advice whenever `id -u` was 0, whatever initdb had said. Measured on a
# container where postgres's bin directory is not on PATH at all:
#
#     ✗ initdb failed — ... so it proved nothing:
#         ./scripts/migrations-apply-check.sh: line 138: initdb: command not found
#         (running as root: initdb refuses root by design — run this gate as any
#          other user, e.g. su -s /bin/bash postgres -c ...)
#
# Two different problems and one remedy printed. Following that advice changes
# nothing, because the binary is missing rather than refused, and the reader
# spends the next hour at the wrong door. The binary's PRESENCE is now asked
# separately from its SUCCESS, so each cause gets its own sentence and its own
# way out, and `id -u` is no longer allowed to stand in for a diagnosis.
#
# EXIT 2, NOT 1, for both. This file already drew that line for the encoding
# refusal below — "this is the CRASHED case, not the ROTTED one"
# (check-folder-docs.sh:14-21) — and then left the case above it exiting 1, the
# same conflation one screen higher. Nothing about any migration is graded when
# this fires. Every caller treats non-zero as failure and only `status === 0`
# as success (supabase/test/a-live-cluster-proves-what-source-shape-cannot.test.mjs:89,
# :127), so this narrows what the exit code claims without widening what passes.
if ! command -v initdb >/dev/null 2>&1; then
  echo "✗ initdb is not on PATH — this gate could not build its throwaway cluster," >&2
  echo "  so NOTHING in supabase/migrations/ was measured. That is an ungraded" >&2
  echo "  migration set, not a clean one." >&2
  echo "" >&2
  echo "  This is a MISSING BINARY, not the root refusal: re-running as another" >&2
  echo "  user will not help until PostgreSQL 16's bin/ is reachable." >&2
  echo "    export PATH=\"/usr/lib/postgresql/16/bin:\$PATH\"   (Debian/Ubuntu)" >&2
  echo "    brew install postgresql@16                         (macOS)" >&2
  exit 2
fi
if ! initdb -D "$PGDATA" -U postgres --auth=trust --encoding=UTF8 --locale=C >"$TMP/initdb.log" 2>&1; then
  echo "✗ initdb failed — this gate could not build its throwaway cluster, so it proved nothing:" >&2
  sed 's/^/    /' "$TMP/initdb.log" >&2
  if grep -qi 'cannot be run as root\|as root' "$TMP/initdb.log" 2>/dev/null; then
    echo "    (initdb refuses root by design — run this gate as any other user," >&2
    echo "     e.g. su -s /bin/bash postgres -c './scripts/migrations-apply-check.sh')" >&2
  elif [ "$(id -u)" = "0" ]; then
    echo "    (this ran as root, and initdb did NOT say root was the reason — read" >&2
    echo "     its line above before assuming it was.)" >&2
  fi
  exit 2
fi
pg_ctl -D "$PGDATA" -o "-p $PORT -k $SOCK -c listen_addresses=''" -l "$TMP/pg.log" start >/dev/null
psql() { command psql -h "$SOCK" -p "$PORT" -U postgres "$@"; }

psql -q -c "create database st_migrate"

# ── THE GATE REFUSES TO RUN IN THE WRONG UNIT ────────────────────────────────
#
# Not a warning. A warning on a gate is a green with a footnote, and the
# footnote is what gets dropped when the line is quoted. The defect above ran
# for the whole life of this file without one word of output about it, so the
# instrument now states its own unit and stops if it is wrong.
#
# It ASKS THE DATABASE (`show server_encoding`) rather than trusting the initdb
# flag one line above. The flag is what we intended; the catalogue is what we
# got. Those came apart once already — that is the entire finding — and a check
# that re-reads its own argument checks nothing. This is also why the query runs
# against st_migrate specifically: that is the database the migrations land in,
# and per-database encoding is a real thing in Postgres (`create database ...
# encoding` can differ from the cluster's template).
#
# Exit 2, not 1: this is the CRASHED case, not the ROTTED one
# (check-folder-docs.sh:14-21). Nothing about the migrations has been graded
# when this fires; the instrument is broken, and it must not be read as a
# verdict on what it was pointed at.
#
# THE UNIT LINE DERIVES ITS WORD FROM THE MEASUREMENT, and prints BEFORE the
# refusal rather than after it. Both of those were wrong in the first draft of
# this block and the wire-check caught it: the line read
#
#     "server_encoding=$SERVER_ENCODING (char_length counts characters)"
#
# with the parenthetical hardcoded, and it sat after the `if`. Planting an
# SQL_ASCII cluster with the guard disabled printed
#
#     "server_encoding=SQL_ASCII (char_length counts characters)"
#
# — a false sentence, emitted by the very gate added to stop false sentences
# about the unit. It was only ever true because a DIFFERENT line was expected to
# have exited first, which is `stwin/hooks/lib.mjs:2432` in miniature: a claim
# that is correct solely because something elsewhere is holding. So the word is
# now computed from the value it describes, and the instrument states what it
# measured whatever that turns out to be — then stops if it is the wrong thing.
SERVER_ENCODING="$(psql -d st_migrate -At -c 'show server_encoding')"
DB_COLLATE="$(psql -d st_migrate -At -c "select datcollate from pg_database where datname = current_database()")"
case "$SERVER_ENCODING" in
  UTF8)      CHAR_LENGTH_UNIT="characters" ;;
  SQL_ASCII) CHAR_LENGTH_UNIT="BYTES — there are no character boundaries to find" ;;
  *)         CHAR_LENGTH_UNIT="UNKNOWN to this gate" ;;
esac
echo "── cluster unit: server_encoding=$SERVER_ENCODING, datcollate=$DB_COLLATE — char_length() counts $CHAR_LENGTH_UNIT"
if [ "$SERVER_ENCODING" != "UTF8" ]; then
  echo "✗ CANNOT GRADE — this gate built a cluster in server_encoding=$SERVER_ENCODING, not UTF8."
  echo "  In SQL_ASCII, char_length() counts BYTES. Every char_length CHECK constraint in"
  echo "  supabase/migrations/ is written in CHARACTERS (grep -n char_length there), so all"
  echo "  of them would be graded in the wrong unit — four times loose for emoji, about"
  echo "  double for Hebrew."
  echo "  Nothing below has run. This is not a migration failure and must not be read as one."
  echo "  Cause is almost always the initdb line above losing --encoding=UTF8, or LC_ALL"
  echo "  deciding the default in its place. See the comment there."
  exit 2
fi
# Scaffolding the hosted platform provides and stock Postgres does not. Kept
# minimal on purpose: anything MORE than this would hide a real dependency.
#
# A missing piece of it is a FALSE red, which is worse than no gate — it teaches
# people to ignore the gate. When a migration legitimately needs another hosted
# object, add the narrowest possible stand-in here (only the columns that are
# written) rather than widening it speculatively.
psql -d st_migrate -q -v ON_ERROR_STOP=1 <<'SQL'
create schema if not exists auth;
create schema if not exists vault;
create schema if not exists storage;
create extension if not exists pgcrypto;
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname='supabase_admin') then create role supabase_admin nologin; end if;
end $$;
create table if not exists auth.users (id uuid primary key default gen_random_uuid(), email text);
-- THE PLATFORM'S DEFAULT FUNCTION GRANT (added 2026-09-30, prod ADV-SEC-2).
-- The hosted project's pg_default_acl holds, for role postgres in schema
-- public, `{postgres=X,anon=X,authenticated=X,service_role=X}` (read-only
-- select on the live project, 2026-09-29). Every function a migration
-- creates there is therefore EXPLICITLY executable by both browser roles, and
-- `revoke ... from public` alone leaves those grants standing. Stock Postgres
-- has no such row, so without this line the cluster below hid the very defect
-- the Supabase advisor reported: nine SECURITY DEFINER guards callable by anon.
-- Functions only; tables are re-granted further down, where the tenancy proof
-- explains why.
alter default privileges for role postgres in schema public
  grant execute on functions to anon, authenticated, service_role;
-- THE PLATFORM'S DEFAULT TABLE AND SEQUENCE GRANT (added 2026-11-13, SEC-29).
-- Supabase's documented default for `public`: every table and sequence a
-- migration creates is granted ALL to both browser roles — TRUNCATE included,
-- which RLS does not govern. Stubbed so the check after the migrations
-- measures what 20261113120000_no_browser_role_holds_a_table_privilege.sql
-- takes away; without it stock Postgres grants nothing and that check would
-- pass with or without the migration.
alter default privileges for role postgres in schema public
  grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant all on sequences to anon, authenticated, service_role;
-- Storage buckets are platform-provided too. Only the columns the migrations
-- actually write: a wider fake would let a migration reference a column the
-- real table does not have and still pass here.
create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  public boolean not null default false
);
SQL

echo "── applying migrations"
fails=0
# Glob, not $(ls): this repo lives under a path with spaces in it, and word
# splitting turned every migration into three "missing" files.
for f in "$ROOT"/supabase/migrations/*.sql; do
  if psql -d st_migrate -v ON_ERROR_STOP=1 -q -f "$f" >"$TMP/mig.log" 2>&1; then
    echo "  ok   $(basename "$f")"
  else
    fails=$((fails+1)); echo "  FAIL $(basename "$f")"; grep ERROR "$TMP/mig.log" | head -3 || true
  fi
done
[ "$fails" -eq 0 ] || { echo "✗ $fails migration(s) failed"; exit 1; }

# ── NO BROWSER ROLE HOLDS A TABLE PRIVILEGE (SEC-29) ─────────────────────────
# Measured here, BEFORE the tenancy proof below re-grants select/insert/update/
# delete for its own purpose. Two observables: the catalog says the browser
# roles hold nothing on any public table or sequence, and a TRUNCATE as anon
# is refused (it succeeded on 24 tables before the migration). The control:
# the table is non-empty to postgres, so "refused" is not "nothing to do".
echo "── proving no browser role holds a table privilege"
psql -d st_migrate -q -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare n int; t text;
begin
  select count(*), min(table_name) into n, t from information_schema.role_table_grants
   where table_schema = 'public' and grantee in ('anon', 'authenticated');
  if n <> 0 then
    raise exception 'SEC-29: browser roles still hold % table privilege(s) in public (first: %)', n, t;
  end if;
  select count(*) into n from information_schema.usage_privileges
   where object_schema = 'public' and object_type = 'SEQUENCE' and grantee in ('anon', 'authenticated');
  if n <> 0 then
    raise exception 'SEC-29: browser roles still hold % sequence privilege(s) in public', n;
  end if;
end $$;
insert into public.workspaces (id, name, owner_email)
values ('66666666-6666-6666-6666-666666666666','truncate check','t@example.com');
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    begin
      execute format('set local role %I', r);
      truncate public.workspaces cascade;
      raise exception 'SEC-29: TRUNCATE public.workspaces as % was ACCEPTED', r;
    exception when insufficient_privilege then
      null;
    end;
    reset role;
  end loop;
  if not exists (select 1 from public.workspaces where id = '66666666-6666-6666-6666-666666666666') then
    raise exception 'SEC-29: the truncate check row is gone';
  end if;
end $$;
delete from public.workspaces where id = '66666666-6666-6666-6666-666666666666';
SQL

echo "── proving the guarantees that live in the database"
psql -d st_migrate -q -v ON_ERROR_STOP=1 <<'SQL'
insert into public.workspaces (id, name, owner_email)
values ('11111111-1111-1111-1111-111111111111','migrate check','founder@example.com');
insert into public.missions (id, workspace_id, source, kind, status, title, goal)
values ('22222222-2222-2222-2222-222222222222','11111111-1111-1111-1111-111111111111','cli','machine_queue','running','cap','cap'),
       ('33333333-3333-3333-3333-333333333333','11111111-1111-1111-1111-111111111111','cli','fleet_queue','running','fleet','fleet');

create function pg_temp.try_claim(p_id uuid, p_tag text) returns boolean language plpgsql as $$
declare r public.missions;
begin
  update public.missions set leased_at = now() - interval '1 hour' where id = p_id;
  r := public.claim_mission_first(p_id,'11111111-1111-1111-1111-111111111111',
                                  'claimdig:' || repeat('a',40) || p_tag, 900);
  return r.id is not null;
end $$;

do $$
declare granted int := 0;
begin
  for i in 1..5 loop
    if pg_temp.try_claim('22222222-2222-2222-2222-222222222222', i::text) then granted := granted + 1; end if;
  end loop;
  -- MACHINE_CLAIM_CAP = 3 (functions/_shared/claim.ts). The observed churn was
  -- one mission claimed and abandoned 3 times; the 4th must never be granted.
  if granted <> 3 then
    raise exception 'claim cap: expected 3 grants for machine_queue, got %', granted;
  end if;

  granted := 0;
  for i in 1..5 loop
    if pg_temp.try_claim('33333333-3333-3333-3333-333333333333', i::text) then granted := granted + 1; end if;
  end loop;
  -- Fleet claims are COUNTED but not capped; fleet claimability lives elsewhere.
  if granted <> 5 then
    raise exception 'fleet must not be capped: expected 5 grants, got %', granted;
  end if;
end $$;

do $$
declare dupes int;
begin
  -- The idempotency law (docs/CLOCK-RUNBOOK.md): two racing clocks compute the
  -- SAME plan-step key, and missions_dedupe_uq collapses them to one mission.
  insert into public.missions (workspace_id, source, kind, status, title, goal, dedupe_key)
  values ('11111111-1111-1111-1111-111111111111','cli','machine_queue','running','s','g','obj-step:demo:0');
  begin
    insert into public.missions (workspace_id, source, kind, status, title, goal, dedupe_key)
    values ('11111111-1111-1111-1111-111111111111','cli','machine_queue','running','s','g','obj-step:demo:0');
    raise exception 'the racing duplicate was ACCEPTED — two clocks would double-enqueue';
  exception when unique_violation then null;
  end;
  -- A different step is a different mission.
  insert into public.missions (workspace_id, source, kind, status, title, goal, dedupe_key)
  values ('11111111-1111-1111-1111-111111111111','cli','machine_queue','running','s','g','obj-step:demo:1');
  select count(*) into dupes from public.missions where dedupe_key like 'obj-step:demo:%';
  if dupes <> 2 then raise exception 'expected 2 step missions, got %', dupes; end if;
end $$;

do $$ begin
  if not exists (select 1 from information_schema.columns
                  where table_name='objectives' and column_name='plan' and data_type='jsonb') then
    raise exception 'objectives.plan is missing — the founder plan has nowhere to live';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_name='missions' and column_name='claim_count') then
    raise exception 'missions.claim_count is missing — claims are unbounded again';
  end if;
end $$;
SQL

# ── TENANCY, EXECUTED — not read off the .sql text ───────────────────────────
#
# Until now every RLS claim in this repository was asserted by READING the
# migration source from JavaScript. `isolation-cross-workspace.test.mjs` greps
# for `.eq("workspace_id", …)` on six table names; nothing had ever asked the
# database the only question that matters: what does a browser session ACTUALLY
# get when it selects another company's rows?
#
# The design answer is "nothing at all". `20260813023000_rls_fail_closed.sql`
# denies `anon` and `authenticated` on every tenant table with
# `using (false) with check (false)`, because all real access goes through the
# Edge under `service_role` — which is exactly why the Edge must scope every
# query by workspace_id ITSELF. Both halves are now executed: the browser roles
# get zero rows and cannot write, and service_role deliberately bypasses.
#
# It is enumerated from `pg_tables`/`pg_policies` rather than from a list, so a
# table that gains RLS tomorrow is covered without anyone remembering to add it,
# and a table that LOSES it is a failure rather than a silence.
# THE PLATFORM'S OWN GRANTS, ADDED HERE SO THE NEXT CHECK MEASURES THE POLICY.
#
# Supabase grants the browser roles table privileges on `public` by default;
# stock Postgres grants nothing. Without this the tenancy proof below fails with
# "permission denied for table agents" — which is a missing GRANT in the
# scaffolding, not a policy doing its job, and reading it as tenancy would be a
# green tick over a check that never ran. With the grants in place, ROW LEVEL
# SECURITY is the only thing standing between a browser session and the data,
# which is exactly the property under test.
psql -d st_migrate -q -v ON_ERROR_STOP=1 <<'SQL'
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to anon, authenticated;
SQL

echo "── proving tenancy by asking the database, not the source"
psql -d st_migrate -q -v ON_ERROR_STOP=1 <<'SQL'
insert into public.workspaces (id, name, owner_email)
values ('44444444-4444-4444-4444-444444444444','other company','bob@example.com');
insert into public.missions (id, workspace_id, source, kind, status, title, goal)
values ('55555555-5555-5555-5555-555555555555','44444444-4444-4444-4444-444444444444',
        'cli','machine_queue','running','bob secret','bob secret');

-- Enumerated UNDER THE ROLE. The first draft of this ran the loop as
-- `postgres`, which bypasses RLS entirely, so every table "leaked" and the
-- check was measuring the superuser rather than a browser. A tenancy proof that
-- does not assume the caller's role is not a tenancy proof.
set role authenticated;
do $$
declare
  t record;
  n bigint;
  leaked text := '';
  checked int := 0;
begin
  for t in
    select c.relname
    from pg_class c
    join pg_namespace ns on ns.oid = c.relnamespace
    -- 'p' is a partitioned table: row level security applies to it exactly as
    -- it does to an ordinary table, and it was invisible here until 2026-08-30.
    -- Widened, never narrowed. The section below this heredoc asks the same
    -- question of views, and refuses the kinds it cannot ask it of at all.
    where ns.nspname = 'public' and c.relkind in ('r','p') and c.relrowsecurity
    order by c.relname
  loop
    execute format('select count(*) from public.%I', t.relname) into n;
    -- A deny-all policy must return zero rows for EVERY row in the table, not
    -- merely for another workspace's.
    if n <> 0 then
      leaked := leaked || t.relname || '(' || n || ') ';
    end if;
    checked := checked + 1;
  end loop;
  if checked = 0 then
    raise exception 'no table has row level security enabled — the tenancy gate is gone';
  end if;
  if leaked <> '' then
    raise exception 'a browser session can read: %', leaked;
  end if;
  raise notice 'rls: % tables and partitioned tables, 0 readable as authenticated', checked;
end $$;
reset role;

-- And the rows really are there for a role that is meant to see them, so the
-- zero above is a REFUSAL and not an empty database.
do $$
declare n bigint;
begin
  select count(*) into n from public.missions;
  if n < 2 then raise exception 'the fixture is empty — the zero above proves nothing'; end if;
end $$;
SQL

# The `do $$` above runs as postgres; the roles have to be exercised for real.
psql -d st_migrate -q -v ON_ERROR_STOP=1 <<'SQL'
set role authenticated;
do $$
declare n bigint;
begin
  select count(*) into n from public.missions;
  if n <> 0 then raise exception 'authenticated read % mission rows', n; end if;
  select count(*) into n from public.workspaces;
  if n <> 0 then raise exception 'authenticated read % workspace rows', n; end if;
  begin
    insert into public.missions (workspace_id, source, kind, status, title, goal)
    values ('44444444-4444-4444-4444-444444444444','cli','machine_queue','running','x','x');
    raise exception 'authenticated WROTE a mission into another company';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

set role anon;
do $$
declare n bigint;
begin
  select count(*) into n from public.missions;
  if n <> 0 then raise exception 'anon read % mission rows', n; end if;
end $$;
reset role;
SQL

# ── THE SAME QUESTION, ASKED OF EVERY SHAPE THAT CAN HAND A BROWSER A ROW ────
#
# The loop above enumerates `relkind = 'r'` — ordinary tables. The scaffolding
# above IT runs `grant select on ALL TABLES in schema public`, and in PostgreSQL
# that grant reaches views, materialized views and foreign tables as well
# (measured on this cluster: `has_table_privilege('anon', <foreign table>,
# 'SELECT')` is true immediately after it). The grant was always wider than the
# enumeration, so the sentence this script prints — "reads ZERO rows from every
# RLS table" — has been true and NARROWER THAN IT READS.
#
# WHAT WOULD HAVE WALKED THROUGH THE GAP. A view is not covered by the policies
# of the tables underneath it. Unless it is declared `with (security_invoker =
# true)` it executes with its OWNER's privileges, and the owner is whoever ran
# the migration. Measured here, on this cluster, before this section existed:
#
#     create view public.v as select id, title from public.missions;
#     set role authenticated;  select count(*) from public.v;   -->  5
#     set role anon;           select count(*) from public.v;   -->  5
#
# Five rows belonging to another company, handed to a browser session, past a
# gate that printed its green sentence unchanged — because `relkind = 'r'` never
# enumerated `v`. There is no such view in this repository today. That is the
# reason to write this now, while the answer is still "none" and not "one".
#
# WHICH KINDS ARE ENUMERATED AND WHY EACH IS TREATED THE WAY IT IS
#
#   r  ordinary table      TESTED — must have row level security ON, and must
#                          read zero rows as anon and as authenticated.
#   p  partitioned table   TESTED, identically. RLS applies to it natively; it
#                          was simply invisible to `relkind = 'r'`.
#   v  view                TESTED — must read zero as BOTH browser roles, and
#                          the zero only counts if a BYPASSING role sees rows.
#   m  materialized view   REFUSED, never tested. A matview holds its own COPY
#                          of the rows and row level security is not consulted
#                          when one is read — at all. No policy could earn a
#                          green here, so printing one would be a lie shaped
#                          like a pass. Enumerated and refused instead.
#   f  foreign table       REFUSED, never tested. PostgreSQL will not let you
#                          protect one: `enable row level security` on a foreign
#                          table answers "This operation is not supported for
#                          foreign tables." And its rows live in a system this
#                          script never connects to and must not start.
#   i I S c t              Not row sources for tenant data. `grant ... on all
#                          tables` does not reach a sequence (that is `on all
#                          sequences`), and an index is not selectable.
#   anything else          REFUSED. A relkind this file has never classified is
#                          a blind spot by definition — precisely the defect
#                          being closed here. PostgreSQL 16 has no other
#                          relkind, so that branch is a tripwire for a future
#                          one and the self-test below cannot plant it:
#                          NOT_MEASURED, and said so rather than counted.
#
# WHY A PARTITION IS ITS OWN TRAP. Measured here: a partition is `relkind='r'`
# with `relrowsecurity = false` even when its parent has RLS on, and reading the
# PARTITION directly does not consult the parent's policies — as `authenticated`
# the parent returned 0 rows and the partition returned 1. So "has RLS" is a
# REQUIREMENT of every browser-readable table here, not merely the filter that
# picks which ones to look at. Used as a filter, a table that loses `enable row
# level security` walks out of the enumeration and takes its own coverage with
# it, and the count silently drops by one. That is now a failure.
#
# WHY THE VIEW TEST DEMANDS A NON-EMPTY FIXTURE AND THE TABLE TEST DOES NOT.
# For a table, `relrowsecurity` being on is a checkable structural fact that
# makes a zero meaningful on its own: RLS on with no matching policy denies
# every row regardless of how many there are. A view has no such fact — this
# scan deliberately never reads `reloptions` or any `.sql`, so the ONLY evidence
# it has about a view is the count it executed, and a count of zero over a
# relation that is empty for EVERYONE is not evidence of anything. That case is
# named and REFUSED, not passed.
#
# WHAT THIS STILL CANNOT GUARANTEE — read before quoting the green line:
#   · Nothing about the HOSTED database. This is a throwaway cluster.
#   · Nothing about schemas other than `public`. Real Supabase also grants the
#     browser roles usage on `storage` and `graphql_public`; the migrations here
#     create nothing there and this scan does not look there.
#   · Nothing that certifies a materialized view or a foreign table. It can only
#     insist that a browser role cannot reach one.
#   · Nothing about a view whose base rows this file's fixture never creates —
#     that view is named and refused, which is a demand for a fixture, not a
#     pass and not a skip.
#   · Nothing about `security_invoker` as a DECLARATION. Only its effect is
#     measured; a view that reaches a browser role is red however it was written.
SCAN="$TMP/tenancy-scan.sql"
cat > "$SCAN" <<'SQL'
do $$
declare
  r          record;
  who        text;
  n          bigint;
  owner_n    bigint;
  asked      int  := 0;
  leaked     text := '';
  unproven   text := '';
  denied     text := '';
  offending  text := '';
  relations  int  := 0;
  view_names text := '';
begin
  -- A relation kind nothing below classifies would pass by never being read.
  select coalesce(string_agg(format('%s (relkind=%s)', c.relname, c.relkind), ', '), '')
    into offending
  from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
  where ns.nspname = 'public' and c.relkind not in ('r','p','v','m','f','i','I','S','c','t');
  if offending <> '' then
    raise exception 'a relation kind this check has never classified is in public: % - no branch below tests it', offending;
  end if;

  select coalesce(string_agg(c.relname, ' '), '') into offending
  from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
  where ns.nspname = 'public' and c.relkind = 'm'
    and (has_table_privilege('anon', c.oid, 'SELECT') or has_table_privilege('authenticated', c.oid, 'SELECT'));
  if offending <> '' then
    raise exception 'MATERIALIZED VIEW readable by a browser role: % - it holds its own copy of the rows and row level security is never consulted when one is read, so no policy can make it safe and this gate has no green to offer it. Keep it behind the Edge (service_role), or make it a view with security_invoker = true.', offending;
  end if;

  select coalesce(string_agg(c.relname, ' '), '') into offending
  from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
  where ns.nspname = 'public' and c.relkind = 'f'
    and (has_table_privilege('anon', c.oid, 'SELECT') or has_table_privilege('authenticated', c.oid, 'SELECT'));
  if offending <> '' then
    raise exception 'FOREIGN TABLE readable by a browser role: % - postgres refuses ENABLE ROW LEVEL SECURITY on a foreign table, and its rows live in a system this cluster never connects to, so this check refuses rather than certifies it', offending;
  end if;

  select coalesce(string_agg(c.relname || case when c.relispartition
           then ' (a PARTITION - reading it directly does not consult the parent policies)' else '' end, ', '), '')
    into offending
  from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
  where ns.nspname = 'public' and c.relkind in ('r','p') and not c.relrowsecurity
    and (has_table_privilege('anon', c.oid, 'SELECT') or has_table_privilege('authenticated', c.oid, 'SELECT'));
  if offending <> '' then
    raise exception 'browser-readable relation with row level security OFF: % - an enumeration of relations that HAVE row level security counts this one nowhere', offending;
  end if;

  for r in
    select c.oid, c.relname, c.relkind
    from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
    where ns.nspname = 'public' and c.relkind in ('r','p','v')
      and (has_table_privilege('anon', c.oid, 'SELECT') or has_table_privilege('authenticated', c.oid, 'SELECT'))
    order by c.relname
  loop
    relations := relations + 1;
    if r.relkind = 'v' then view_names := view_names || r.relname || ' '; end if;
    -- As postgres, which bypasses RLS: how many rows EXIST to be leaked.
    execute format('select count(*) from public.%I', r.relname) into owner_n;
    asked := 0;
    foreach who in array array['anon','authenticated'] loop
      if not has_table_privilege(who, r.oid, 'SELECT') then continue; end if;
      begin
        execute format('set local role %I', who);
        execute format('select count(*) from public.%I', r.relname) into n;
        reset role;
      exception when insufficient_privilege then
        -- The database refused outright. That is a STRONGER refusal than zero
        -- rows, and it is the database's own answer, not this file swallowing
        -- an error to reach a pass: every other sqlstate propagates and reds.
        reset role;
        n := -1;
      end;
      if n < 0 then
        denied := denied || format('%s/%s ', r.relname, who);
      elsif n <> 0 then
        leaked := leaked || format('%s reads %s row(s) as %s; ', r.relname, n, who);
      else
        asked := asked + 1;
      end if;
    end loop;
    if r.relkind = 'v' and asked > 0 and owner_n = 0 then
      unproven := unproven || format('%s ', r.relname);
    end if;
  end loop;

  -- Nothing to read is not the same as nothing readable. If the grants that
  -- make this a real measurement ever go missing, every count above is zero for
  -- a reason that has nothing at all to do with a policy.
  if relations = 0 then
    raise exception 'not one relation in public is reachable by a browser role - either the grants above are gone or the schema is empty, and either way this scan proved nothing';
  end if;
  if leaked <> '' then
    raise exception 'a browser session can read: % - a VIEW without security_invoker = true executes with its OWNER privileges and the policies on the tables underneath it are never consulted', leaked;
  end if;
  if unproven <> '' then
    raise exception 'view(s) this check can prove nothing about: % - a browser role read zero rows, but a BYPASSING role reads zero too, so the zero is an empty fixture and not a refusal. Insert a row this view can see, above.', unproven;
  end if;
  if denied <> '' then
    raise notice 'refused outright to a browser role (stronger than zero rows): %', denied;
  end if;
  raise notice 'rls: % browser-readable relations scanned, 0 rows to anon and to authenticated; views enumerated: %',
    relations, coalesce(nullif(view_names, ''), '(none)');
end $$;
SQL

# ── AND A GATE NOBODY HAS WATCHED REFUSE IS NOT A GATE ───────────────────────
#
# The scan above is run first against PLANTED DEFECTS — one at a time, created
# and dropped inside this run, never as a migration — and it must refuse each
# one BY NAME. It is the same file, run by the same command, so a refusal proved
# here is a refusal by the very thing that grades the repository a few lines
# down. If someone narrows the enumeration again, this is what goes red, on
# every run, and not only on the day the narrowing lands.
scan()   { psql -d st_migrate -q -v ON_ERROR_STOP=1 -f "$SCAN" 2>&1; }
plant()  { printf '%s\ngrant select on all tables in schema public to anon, authenticated;\n' "$1" \
             | psql -d st_migrate -q -v ON_ERROR_STOP=1; }
uproot() {
  psql -d st_migrate -q -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare r record;
begin
  for r in select c.relkind, c.relname from pg_class c
           join pg_namespace ns on ns.oid = c.relnamespace
           where ns.nspname = 'public' and c.relname like 'st\_probe\_%'
           order by c.relkind desc loop
    execute case r.relkind
              when 'm' then format('drop materialized view if exists public.%I cascade', r.relname)
              when 'v' then format('drop view if exists public.%I cascade', r.relname)
              when 'f' then format('drop foreign table if exists public.%I cascade', r.relname)
              else          format('drop table if exists public.%I cascade', r.relname)
            end;
  end loop;
  if exists (select 1 from pg_foreign_server where srvname = 'st_probe_srv') then
    execute 'drop server st_probe_srv cascade';
  end if;
end $$;
SQL
  if [ "${FDW_PLANTED:-0}" = "1" ]; then
    psql -d st_migrate -q -c "drop extension if exists postgres_fdw cascade"
    FDW_PLANTED=0
  fi
  # A planted defect that outlived its proof would be handed to the caller of
  # ST_KEEP_CLUSTER as if it were the product's own schema.
  psql -d st_migrate -q -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare k int;
begin
  select count(*) into k from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
   where ns.nspname = 'public' and c.relname like 'st\_probe\_%';
  if k <> 0 then raise exception 'the self-test left % planted relation(s) behind', k; end if;
end $$;
SQL
}
must_refuse() {   # $1 = label   $2 = fixture DDL   $3 = name the refusal must contain
  local out
  plant "$2"
  if out="$(scan)"; then
    echo "$out"; uproot
    echo "✗ the tenancy scan ACCEPTED $1 — it cannot see the shape it exists to catch"; exit 1
  fi
  case "$out" in
    *"$3"*) printf '  refused   %s\n            %s\n' "$1" \
              "$(printf '%s' "$out" | sed -n 's/.*ERROR:  //p' | head -1 | cut -c1-104)" ;;
    *) echo "$out"; uproot; echo "✗ the scan refused $1 without naming it"; exit 1 ;;
  esac
  uproot
}
must_pass() {     # $1 = label   $2 = fixture DDL — the CORRECT construction
  local out
  plant "$2"
  if out="$(scan)"; then
    case "$out" in
      # It has to have been LOOKED AT, by name. A view that passes by not
      # being enumerated is the defect wearing the answer's clothes.
      *"st_probe_ok"*) printf '  accepted  %s\n' "$1" ;;
      *) echo "$out"; uproot; echo "✗ $1 passed without being enumerated at all"; exit 1 ;;
    esac
  else
    echo "$out"; uproot
    echo "✗ the tenancy scan REFUSED $1 — the correct construction must not be red, or it teaches people to stop writing it"; exit 1
  fi
  uproot
}

echo "── proving the tenancy scan sees each shape (one planted defect at a time)"
must_refuse "a view without security_invoker, over an RLS table" \
  "create view public.st_probe_leak as select id, title from public.missions;" \
  "st_probe_leak"
must_refuse "a materialized view over an RLS table" \
  "create materialized view public.st_probe_mv as select id, title from public.missions;" \
  "st_probe_mv"
must_refuse "a partition whose parent has RLS but which has none itself" \
  "create table public.st_probe_part (ws uuid, v text) partition by list (ws);
   create table public.st_probe_part_a partition of public.st_probe_part
     for values in ('44444444-4444-4444-4444-444444444444');
   alter table public.st_probe_part enable row level security;
   insert into public.st_probe_part values ('44444444-4444-4444-4444-444444444444','another company');" \
  "st_probe_part_a"
must_refuse "a partitioned table that RLS lets a browser read" \
  "create table public.st_probe_part (ws uuid, v text) partition by list (ws);
   create table public.st_probe_part_a partition of public.st_probe_part
     for values in ('44444444-4444-4444-4444-444444444444');
   alter table public.st_probe_part   enable row level security;
   alter table public.st_probe_part_a enable row level security;
   create policy st_probe_open  on public.st_probe_part   for select using (true);
   create policy st_probe_open2 on public.st_probe_part_a for select using (true);
   insert into public.st_probe_part values ('44444444-4444-4444-4444-444444444444','another company');" \
  "st_probe_part"
must_refuse "a table that has had row level security switched back off" \
  "create table public.st_probe_off (ws uuid, v text);
   insert into public.st_probe_off values ('44444444-4444-4444-4444-444444444444','another company');" \
  "st_probe_off"
must_refuse "a view whose rows the fixture never creates, so its zero proves nothing" \
  "create view public.st_probe_unproven as select id, title from public.missions where false;" \
  "st_probe_unproven"
if psql -d st_migrate -tAc "select 1 from pg_available_extensions where name='postgres_fdw'" | grep -q 1; then
  if [ "$(psql -d st_migrate -tAc "select count(*) from pg_extension where extname='postgres_fdw'")" = "0" ]; then
    FDW_PLANTED=1
  fi
  must_refuse "a foreign table, which postgres will not let anyone protect" \
    "create extension if not exists postgres_fdw;
     create server st_probe_srv foreign data wrapper postgres_fdw
       options (host 'nonexistent.invalid', dbname 'nope');
     create foreign table public.st_probe_ft (id uuid) server st_probe_srv
       options (schema_name 'public', table_name 'missions');" \
    "st_probe_ft"
else
  echo "  NOT_MEASURED  the foreign-table refusal — postgres_fdw is not available on this machine"
fi
echo "  NOT_MEASURED  the unclassified-relkind tripwire — PostgreSQL 16 has no relkind outside the list it allows"
must_pass "the same view WITH security_invoker = true" \
  "create view public.st_probe_ok with (security_invoker = true) as select id, title from public.missions;"

echo "── proving tenancy for every browser-readable shape, not only ordinary tables"
psql -d st_migrate -q -v ON_ERROR_STOP=1 -f "$SCAN"

# ── EVERY POLICY A BROWSER ROLE CAN MEET IS `false`, AND NO TABLE TAKES A ROW ─
#
# The scans above COUNT ROWS. A table with no fixture row reads zero to anyone,
# so for most of the tables here a zero says nothing, and UPDATE / DELETE were
# never asked of any table but missions and workspaces. Two questions whose
# answer does not depend on a fixture (COS-SECURITY-2026-10-29):
#
#   1. Every policy in public or storage that names anon, authenticated or
#      public has USING and WITH CHECK literally `false`. A permissive
#      `using (true)` for UPDATE on an empty table is invisible to a row count.
#   2. INSERT DEFAULT VALUES into every table, as anon and as authenticated, is
#      refused with 42501. WITH CHECK runs after BEFORE triggers and before any
#      other constraint, so a not-null or check violation instead of 42501 means
#      the row got PAST row level security.
#
# Both are then planted, one at a time, in a transaction that is rolled back,
# and must fire — a sweep nobody has watched refuse is not a gate.
echo "── proving no browser-role policy is anything but false, and no table takes a browser row"
psql -d st_migrate -q -v ON_ERROR_STOP=1 <<'SQL'
create function pg_temp.st_policy_holes() returns text language sql as $f$
  select coalesce(string_agg(format('%s.%s %s (%s) using=%s check=%s', schemaname, tablename, policyname, cmd,
                                    coalesce(qual, '-'), coalesce(with_check, '-')), '; '), '')
  from pg_policies
  where schemaname in ('public', 'storage')
    and roles && array['anon', 'authenticated', 'public']::name[]
    and (coalesce(qual, 'false') <> 'false' or coalesce(with_check, 'false') <> 'false')
$f$;
create function pg_temp.st_insert_holes() returns text language plpgsql as $f$
declare t record; who text; st text; asked int := 0; holes text := '';
begin
  for t in select c.relname from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
           where ns.nspname = 'public' and c.relkind in ('r', 'p') order by 1 loop
    foreach who in array array['anon', 'authenticated'] loop
      asked := asked + 1;
      begin
        execute format('set local role %I', who);
        execute format('insert into public.%I default values', t.relname);
        holes := holes || format('%s/%s INSERTED; ', t.relname, who);
        raise exception using errcode = 'P0001', message = 'st_undo';
      exception
        when insufficient_privilege then null;
        when raise_exception then if sqlerrm <> 'st_undo' then
            holes := holes || format('%s/%s %s; ', t.relname, who, sqlerrm); end if;
        when others then
          get stacked diagnostics st = returned_sqlstate;
          holes := holes || format('%s/%s past RLS to %s; ', t.relname, who, st);
      end;
      reset role;
    end loop;
  end loop;
  if asked < 2 then raise exception 'HARNESS: the insert sweep asked % table x role pairs — it is reading nothing', asked; end if;
  return holes;
end $f$;

do $$
declare h text;
begin
  if (select count(*) from pg_policies where schemaname = 'public') = 0 then
    raise exception 'HARNESS: no policy in public at all — the policy sweep would pass by reading nothing';
  end if;
  h := pg_temp.st_policy_holes();
  if h <> '' then raise exception 'a browser-role policy that is not false: %', h; end if;
  h := pg_temp.st_insert_holes();
  if h <> '' then raise exception 'a browser role can insert past row level security: %', h; end if;
  raise notice 'rls: every browser-role policy is false; INSERT refused 42501 for every public table as anon and as authenticated';
end $$;

begin;
create policy st_planted_update on public.missions for update to authenticated using (true);
do $$ begin
  if pg_temp.st_policy_holes() = '' then raise exception 'the policy sweep ACCEPTED a planted using (true) — it cannot see the shape it exists to catch'; end if;
end $$;
rollback;
begin;
create table public.st_planted_open (id int);
alter table public.st_planted_open enable row level security;
create policy st_planted_insert on public.st_planted_open for insert to anon with check (true);
grant insert on public.st_planted_open to anon;  -- without the grant 42501 comes from the privilege, not the policy
do $$ begin
  if pg_temp.st_insert_holes() not like '%st_planted_open/anon INSERTED%' then
    raise exception 'the insert sweep ACCEPTED a planted with check (true) — it cannot see the shape it exists to catch';
  end if;
end $$;
rollback;
SQL

# ── EVERY SECURITY DEFINER FUNCTION PINS ITS SEARCH PATH ─────────────────────
#
# A `security definer` function without `set search_path` runs the CALLER's
# search_path with the OWNER's privileges: a caller who can create a schema can
# shadow any unqualified name inside it. Every one of these functions is either
# money (`reserve_mission_run`) or isolation (`claim_mission_first`,
# `close_mission`). The source-shape tests could not see this; a catalogue query
# can.
psql -d st_migrate -q -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare bad text := ''; total int := 0;
begin
  for total in select 1 from pg_proc limit 1 loop null; end loop;
  select coalesce(string_agg(p.proname, ' '), ''), count(*)
    into bad, total
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef
    and not exists (
      select 1 from unnest(coalesce(p.proconfig, '{}')) cfg
      where cfg like 'search_path=%'
    );
  if bad <> '' then
    raise exception 'security definer without a pinned search_path: %', bad;
  end if;
end $$;
SQL

# ── NO BROWSER ROLE MAY EXECUTE A SECURITY DEFINER FUNCTION ──────────────────
#
# A `security definer` function runs with its OWNER's privileges, whoever calls
# it. If anon or authenticated holds EXECUTE on one in `public`, PostgREST
# publishes it as /rest/v1/rpc/<name> to every browser. The hosted platform
# grants EXECUTE on every new function to both roles by default (the scaffold
# above reproduces that), so `revoke ... from public` is not enough: nine guard
# functions shipped that way and the Supabase advisor flagged all nine
# (0028/0029, 2026-09-29). Enumerated from pg_proc, not a list, so the next one
# is refused the day it lands. Trigger functions need no EXECUTE grant to fire:
# PostgreSQL checks it only at CREATE TRIGGER, and
# supabase/test/db-matrices/definer-guards.sql proves the triggers still fire.
psql -d st_migrate -q -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare bad text; n int;
begin
  select count(*) into n from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.prosecdef;
  -- The input that would make this stop being a check is an empty catalogue.
  if n < 10 then
    raise exception 'HARNESS: only % security definer functions in public — the sweep is reading nothing, not passing', n;
  end if;
  select string_agg(p.oid::regprocedure::text, ', ' order by p.proname) into bad
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.prosecdef
     and (has_function_privilege('anon', p.oid, 'execute')
          or has_function_privilege('authenticated', p.oid, 'execute'));
  if bad is not null then
    raise exception 'a browser role (anon or authenticated) can execute a security definer function, so PostgREST publishes it to every browser: %', bad;
  end if;
end $$;
SQL

# ── AND SO DOES EVERY OTHER FUNCTION THIS REPOSITORY WROTE ───────────────────
#
# The check above asks only `security definer` functions. An invoker function
# with no pinned path resolves its names through whatever search_path the
# CALLER's session has — and the callers here are the service role, which can
# write every row. `redeem_device_pair` (it mints the Mac's credential) and
# `begin_device_pair` (it arms the challenge) were the only functions this
# repository wrote without one (TECH-DEBT M7). Functions an EXTENSION owns
# (pgcrypto's) are not this repository's to pin and are left out by their
# pg_depend 'e' row, not by name.
psql -d st_migrate -q -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare bad text; n int;
begin
  select count(*) into n
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p')
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e');
  -- The input that would make this stop being a check is an empty catalogue.
  if n < 20 then
    raise exception 'HARNESS: only % functions of our own in public — the sweep is reading nothing, not passing', n;
  end if;
  select string_agg(p.oid::regprocedure::text, ', ' order by p.proname) into bad
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p')
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg
                      where cfg like 'search_path=%');
  if bad is not null then
    raise exception 'a function this repository wrote does not pin its search_path: %', bad;
  end if;
end $$;
SQL

# ── EVERY KEY THAT POINTS AT A COMPANY HAS AN INDEX IT CAN BE FOUND BY ───────
#
# Deleting a company is one statement (`workspaces … delete().eq("id", …)`),
# and PostgreSQL answers it by running, for every foreign key that references
# `workspaces`, a delete (or set null) on the child WHERE <that column> = $1.
# With no index led by that column, the only plan is a sequential scan of every
# company's rows. 20260918091000 swept for this by hand and matched columns
# NAMED `workspace_id`, so `device_pairings.approved_workspace_id` — a cascading
# key under another name — was never asked about (TECH-DEBT M1). This sweep
# reads the constraint's own column (`conkey`), not a name, so a key cannot
# escape it by being called something else.
#
# An index counts when it is valid, is led by the key column, and either has no
# predicate or has exactly `<column> IS NOT NULL` — the predicate the cascade's
# `= $1` implies, so the planner may use it (the `stripe_events` shape).
psql -d st_migrate -q -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare bad text; wide text; n int;
begin
  select count(*) into n from pg_constraint
   where contype = 'f' and confrelid = 'public.workspaces'::regclass;
  -- The input that would make this stop being a check is an empty catalogue.
  if n < 30 then
    raise exception 'HARNESS: only % foreign keys reference workspaces — the sweep is reading nothing, not passing', n;
  end if;
  select string_agg(format('%s.%s', conrelid::regclass, conname), ', ') into wide
    from pg_constraint
   where contype = 'f' and confrelid = 'public.workspaces'::regclass
     and cardinality(conkey) <> 1;
  if wide is not null then
    raise exception 'a multi-column key references workspaces (%) — this sweep reads single-column keys only; extend it before trusting it', wide;
  end if;
  select string_agg(format('%s.%s', c.relname, a.attname), ', ' order by c.relname) into bad
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_attribute a on a.attrelid = c.oid and a.attnum = con.conkey[1]
   where con.contype = 'f' and con.confrelid = 'public.workspaces'::regclass
     and not exists (
       select 1 from pg_index i
        where i.indrelid = c.oid
          and i.indisvalid
          and i.indkey[0] = con.conkey[1]
          and (i.indpred is null
               or pg_get_expr(i.indpred, i.indrelid) = format('(%s IS NOT NULL)', quote_ident(a.attname)))
     );
  if bad is not null then
    raise exception 'a key that references workspaces has no index led by it, so deleting a company scans every company''s rows: %', bad;
  end if;
end $$;
SQL

# ── …AND SO DOES EVERY KEY THAT POINTS AT A ROW THAT DELETE TAKES WITH IT ───
#
# The sweep above stops one hop from the company. The delete does not. Every
# row that `workspaces` cascades away — its missions, objectives, agents,
# environments, repositories, and on down — is itself a referenced row, and for
# EACH ONE PostgreSQL runs the referential action (cascade, set null, or the
# no-action check) on every table that points at it, WHERE <that column> = $1.
# A company with a thousand missions and an unindexed `opportunities.mission_id`
# is a thousand sequential scans of every company's opportunities, inside the
# one statement the user asked for — seconds that grow with other tenants' data and
# can end in a statement timeout, so the deletion the user asked for fails.
#
# WHICH TABLES. Not a list typed here: the cascade path is read out of the
# catalogue — `workspaces`, then every table with an ON DELETE CASCADE key into
# a table already on the path, to a fixed point. A SET NULL child is updated,
# not deleted, and updating a column no key references fires no further
# referential action, so the path follows CASCADE edges only. Every foreign key
# whose referenced table is on that path is then held to the same index rule as
# the sweep above (valid, led by the key's first column, no predicate or exactly
# `<column> IS NOT NULL`). For a multi-column key the lookup is `col1 = $1 AND
# col2 = $2`, which an index led by its first column serves, so the rule reads
# `conkey[1]` there too. The sweep above, its floor and its single-column guard
# for keys into `workspaces` are untouched; this one only adds keys.
#
# The input that would make this stop being a check is a path that no longer
# reaches past the company — a renamed table, a dropped cascade. So the five
# tables this sweep was written for must be on the path, and the keys into it
# must number at least the floor, or the run fails as a harness fault.
psql -d st_migrate -q -v ON_ERROR_STOP=1 <<'SQL'
do $$
declare bad text; missing text; n int;
begin
  create temporary table cascade_path on commit drop as
    with recursive path(rel) as (
      select 'public.workspaces'::regclass::oid
      union
      select con.conrelid
        from pg_constraint con join path on con.confrelid = path.rel
       where con.contype = 'f' and con.confdeltype = 'c'
    )
    select rel from path;

  select string_agg(t, ', ') into missing
    from unnest(array['public.missions', 'public.objectives', 'public.agents',
                      'public.environments', 'public.repositories']) t
   where not exists (select 1 from cascade_path where rel = to_regclass(t)::oid);
  if missing is not null then
    raise exception 'HARNESS: % not on the workspaces cascade path — the sweep is reading a path that stops short, not passing', missing;
  end if;

  select count(*) into n from pg_constraint con
   where con.contype = 'f' and con.confrelid <> 'public.workspaces'::regclass
     and con.confrelid in (select rel from cascade_path);
  if n < 30 then
    raise exception 'HARNESS: only % foreign keys reference a table on the workspaces cascade path — the sweep is reading nothing, not passing', n;
  end if;

  select string_agg(distinct format('%s.%s', c.relname, a.attname), ', ') into bad
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_attribute a on a.attrelid = c.oid and a.attnum = con.conkey[1]
   where con.contype = 'f'
     and con.confrelid in (select rel from cascade_path)
     and not exists (
       select 1 from pg_index i
        where i.indrelid = c.oid
          and i.indisvalid
          and i.indkey[0] = con.conkey[1]
          and (i.indpred is null
               or pg_get_expr(i.indpred, i.indrelid) = format('(%s IS NOT NULL)', quote_ident(a.attname)))
     );
  if bad is not null then
    raise exception 'a key that references a table on the workspaces cascade path has no index led by it, so deleting a company scans every company''s rows once per row it removes: %', bad;
  end if;
end $$;
SQL

# Every assertion above has now run. `set -e` would have exited non-zero at the
# first one that failed, so this line is only ever reached on a pass — which is
# the whole of what makes ST_KEEP_CLUSTER safe (see `cleanup`, above).
PASSED=1

echo "✓ all migrations apply from empty, and the database enforces:"
echo "    · machine_queue claims stop at 3 · fleet claims are counted, not capped"
echo "    · a racing duplicate step key is refused, a different step is not"
echo "    · objectives.plan and missions.claim_count exist"
echo "    · a browser session (anon / authenticated) reads ZERO rows from every"
echo "      browser-readable TABLE, PARTITIONED TABLE and VIEW in public, and"
echo "      cannot write one — asked of the database, not the source. Every one"
echo "      of those tables is REQUIRED to have row level security on, and a"
echo "      materialized view or foreign table a browser role can reach is"
echo "      refused outright: row level security cannot cover either, so this"
echo "      check has no green to offer them. It says nothing about the hosted"
echo "      database, and nothing about any schema but public."
echo "    · every policy in public or storage that names a browser role is false,"
echo "      and INSERT into every public table is refused 42501 to anon and to"
echo "      authenticated, whether or not the table holds a row"
echo "    · every security definer function pins its search_path"
echo "    · and so does every other function in public that no extension owns"
echo "    · no security definer function in public is executable by anon or"
echo "      authenticated, under the hosted platform's default function grant"
echo "    · every foreign key that references workspaces, by its own column and"
echo "      not by name, has a valid index led by that column"
