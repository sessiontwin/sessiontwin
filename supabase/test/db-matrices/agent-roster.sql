-- AN EMPLOYEE'S ROSTER SLUG IS A SHAPE THE DATABASE TAKES — ASKED OF A REAL
-- DATABASE.
--
-- Run by an-employees-roster-slug-is-a-shape-the-database-takes.test.mjs
-- against the cluster scripts/migrations-apply-check.sh hands over with
-- ST_KEEP_CLUSTER, so every migration on disk is applied first — the one that
-- adds the four roster columns (20261021120000) and any later one that
-- touches them. The handler (_shared/roster-map.ts) checks membership in the
-- 64; this file asks for what the DATABASE refuses whatever wrote the row:
--
--   ar_accepted        a hire's exact, nearest, gap and founder rows, a
--                      backfill row, and a legacy row with all four null
--   ar_slug_shape      a path, a flag, a space, upper case, 41 characters
--   ar_vocabulary      a source or a fit the handler never writes
--   ar_fit_agrees      a gap with a slug; an exact fit with none
--   ar_decided         a slug or a fit nobody is recorded as deciding
--   ar_gap_length      a gap sentence past 400 characters
--
-- Each refusal is asked for by SQLSTATE (23514, check_violation) inside a
-- helper that RAISES if the statement succeeds; each accepted row is shown
-- accepted and undone. Every block raises `matrix(ar_<name>): ok` ONLY on its
-- success path, and the caller requires each name. Fixture ids use 7a.

set client_min_messages = notice;

create function pg_temp.must_refuse(label text, want text, stmt text) returns void
language plpgsql as $f$
declare
  got text;
  msg text;
begin
  begin
    execute stmt;
  exception when others then
    get stacked diagnostics got = returned_sqlstate, msg = message_text;
    if got <> want then
      raise exception 'matrix(%): refused with % (%), not the % this refusal is: %', label, got, msg, want, stmt;
    end if;
    return;
  end;
  raise exception 'matrix(%): ACCEPTED, where % was required: %', label, want, stmt;
end $f$;

create function pg_temp.must_accept(label text, stmt text) returns void
language plpgsql as $f$
declare
  got text;
  msg text;
begin
  begin
    execute stmt;
    raise exception using errcode = 'P0099', message = 'undo';
  exception
    when sqlstate 'P0099' then return;
    when others then
      get stacked diagnostics got = returned_sqlstate, msg = message_text;
      raise exception 'matrix(%): REFUSED with % (%), where it must be accepted: %', label, got, msg, stmt;
  end;
end $f$;

insert into public.workspaces (id, name, owner_email) values
  ('7a000000-0000-0000-0000-0000000000a1', 'matrix-roster', 'roster@example.com');

create function pg_temp.agent(slug text, source text, fit text, gap text) returns text
language sql as $f$
  select format(
    'insert into public.agents (workspace_id, display_name, roster_slug, roster_slug_source, roster_fit, roster_gap) '
    || 'values (%L, %L, %L, %L, %L, %L)',
    '7a000000-0000-0000-0000-0000000000a1', 'matrix', slug, source, fit, gap)
$f$;

do $$
begin
  perform pg_temp.must_accept('ar_accepted', pg_temp.agent('backend-engineer', 'hire', 'exact', null));
  perform pg_temp.must_accept('ar_accepted', pg_temp.agent('full-stack-engineer', 'hire', 'nearest', 'role title "Billing Wrangler" is not on the roster map'));
  perform pg_temp.must_accept('ar_accepted', pg_temp.agent(null, 'hire', 'gap', 'no roster role writes as the founder'));
  perform pg_temp.must_accept('ar_accepted', pg_temp.agent(null, 'hire', 'no-delivery', 'social runs from the cloud'));
  perform pg_temp.must_accept('ar_accepted', pg_temp.agent('qa-engineer', 'founder', 'founder', null));
  perform pg_temp.must_accept('ar_accepted', pg_temp.agent('cfo', 'backfill', 'rule', null));
  perform pg_temp.must_accept('ar_accepted', pg_temp.agent(null, null, null, null));
  perform pg_temp.must_accept('ar_accepted', pg_temp.agent('onboarding-implementation-specialist', 'hire', 'exact', null));
  raise notice 'matrix(ar_accepted): ok';
end $$;

do $$
declare bad text;
begin
  foreach bad in array array['../x', '--agent', 'backend engineer', 'Backend-Engineer', '-qa', 'qa-', 'a/b',
                             repeat('a', 41), '', 'qa_engineer'] loop
    perform pg_temp.must_refuse('ar_slug_shape', '23514', pg_temp.agent(bad, 'hire', 'exact', null));
  end loop;
  raise notice 'matrix(ar_slug_shape): ok';
end $$;

do $$
begin
  perform pg_temp.must_refuse('ar_vocabulary', '23514', pg_temp.agent('qa-engineer', 'model', 'exact', null));
  perform pg_temp.must_refuse('ar_vocabulary', '23514', pg_temp.agent('qa-engineer', 'hire', 'close-enough', null));
  raise notice 'matrix(ar_vocabulary): ok';
end $$;

do $$
begin
  perform pg_temp.must_refuse('ar_fit_agrees', '23514', pg_temp.agent('qa-engineer', 'hire', 'gap', 'x'));
  perform pg_temp.must_refuse('ar_fit_agrees', '23514', pg_temp.agent('qa-engineer', 'hire', 'no-delivery', 'x'));
  perform pg_temp.must_refuse('ar_fit_agrees', '23514', pg_temp.agent(null, 'hire', 'exact', null));
  perform pg_temp.must_refuse('ar_fit_agrees', '23514', pg_temp.agent(null, 'founder', 'founder', null));
  raise notice 'matrix(ar_fit_agrees): ok';
end $$;

do $$
begin
  perform pg_temp.must_refuse('ar_decided', '23514', pg_temp.agent('qa-engineer', null, null, null));
  perform pg_temp.must_refuse('ar_decided', '23514', pg_temp.agent(null, null, 'gap', 'x'));
  raise notice 'matrix(ar_decided): ok';
end $$;

do $$
begin
  perform pg_temp.must_accept('ar_gap_length', pg_temp.agent('qa-engineer', 'hire', 'nearest', repeat('é', 400)));
  perform pg_temp.must_refuse('ar_gap_length', '23514', pg_temp.agent('qa-engineer', 'hire', 'nearest', repeat('x', 401)));
  raise notice 'matrix(ar_gap_length): ok';
end $$;

delete from public.workspaces where id = '7a000000-0000-0000-0000-0000000000a1';
