-- ═══════════════════════════════════════════════════════════════════════════
-- THE CLOCK, INSIDE THE DATABASE. Written 2026-08-21. NOT APPLIED.
-- ═══════════════════════════════════════════════════════════════════════════
--
-- STATUS: this file sitting in supabase/migrations/ has touched NOTHING. It
-- runs only when the founder runs `supabase db push` against the live project
-- (the project the operator deploys to) — deploy is the founder's action, and no agent
-- performs it for them. And even when pushed, this migration is DISARMED BY
-- DESIGN until the user has stored the service token in Vault (step 1 below): every
-- destructive-adjacent effect is behind a guard that degrades to a printed
-- NOTICE, so an accidental `db push` cannot half-arm a clock, crash the
-- migration chain on a stack without pg_cron, or schedule a job that fires
-- forever with no credential — a green clock advancing nothing being the exact
-- decoy .github/workflows/tick.yml turned out to be.
--
-- THE DEFECT THIS ANSWERS (measured 2026-08-21): the live plane had no clock.
-- The only scheduled workflow in the repo ticked the billing-dead Base44
-- backend; the only caller of {action:"advance"} on the live workspace
-- function was `morning`'s managementTick on a laptop that sleeps. This file
-- is ONE of the two replacement clocks. The other is
-- .github/workflows/advance-live.yml (GitHub Actions cron). ENABLE EXACTLY
-- ONE — docs/CLOCK-RUNBOOK.md is the choosing guide. Two clocks double-tick:
-- `advance` is dedupe-guarded for mission enqueue (missions_dedupe_uq on
-- workspace_id + dedupe_key makes the duplicate a "skipped" answer, not a
-- second mission), but every tick still stamps last_tick_at and inserts a
-- deliberations row, so a second clock buys 2x row growth and 2x invocations
-- and nothing else.
--
-- WHY pg_cron AT ALL, when advance-live.yml exists: GitHub throttles scheduled
-- workflows on private repositories (measured 2026-08-11 in tick.yml's header:
-- asked for */5, answered at 39-78 minute gaps, mean 58.4) and silently
-- disables them after 60 commit-free days. pg_cron fires INSIDE the same
-- Postgres that holds the workspace rows: minute-fidelity, no 60-day decay,
-- no third platform in the trust chain. Its cost is the mirror image: the
-- clock now lives inside the thing it is the heartbeat FOR, so a Supabase
-- outage stops both the plane and the pulse that would have reported the
-- plane stopped. The runbook weighs this.
--
-- AVAILABILITY — checked, not assumed, and honestly: pg_cron and pg_net are
-- listed by Supabase as available extensions on all current hosted plans
-- (they power the dashboard's own "Cron" and "Webhooks" features), and both
-- ship in the local CLI stack. That claim could NOT be verified against the
-- live project from the machine this was written on (no network writes from
-- fix agents). The guard below is the verification: if the live project
-- cannot CREATE EXTENSION pg_cron, this migration says so in a NOTICE and
-- completes without scheduling anything, instead of failing the push.
--
-- WHAT IT COSTS, when armed:
--   * pg_cron:  one background worker owned by the database. Free.
--   * the job:  one net.http_post every 5 minutes = 288 Edge invocations/day,
--               ~8.6K/month — noise against the 500K/month free-tier budget.
--   * storage:  one cron.job_run_details row per firing (Supabase prunes the
--               table on hosted projects), one deliberations row per tick —
--               the same growth `morning`'s laptop clock already produced,
--               now merely regular.
--
-- HOW TO VERIFY IT FIRED — two queries, because ONE of them lies alone:
-- cron.job_run_details says "succeeded" when the SQL ran, and the SQL merely
-- ENQUEUES an async HTTP request. The HTTP answer lands in net._http_response.
-- A clock certified only by job_run_details is a gate certifying what it
-- never checked.
--
--   -- did the schedule fire?
--   select jobid, start_time, status, return_message
--     from cron.job_run_details
--    where jobid = (select jobid from cron.job where jobname = 'sessiontwin-advance')
--    order by start_time desc limit 5;
--
--   -- did the plane answer 200 {"ok":true, ...}?
--   select id, status_code, left(content::text, 200) as body
--     from net._http_response
--    order by id desc limit 5;
--
--   -- and the product's own answer: workspaces.last_tick_at should now move
--   -- every ~5 minutes with the laptop closed.
--
-- TO ARM (founder, in the SQL editor of the live project, AFTER db push):
--
--   0. name the project the clocks call (once, shared by every clock; added
--      2026-10-24 — before it, the URL was written into this file):
--        select vault.create_secret('https://<project-ref>.supabase.co', 'sessiontwin_project_url');
--   1. store the token where the job can read it and the repo cannot:
--        select vault.create_secret('<stsa_... token>', 'sessiontwin_advance_token');
--      (mint the stsa_ token with mission:enqueue scope first —
--       docs/CLOCK-RUNBOOK.md, "Minting the token".)
--   2. re-run this migration's DO block (or just its cron.schedule line) —
--      it sees the secret and schedules the job. Idempotent: re-running
--      replaces the job rather than stacking a second one.
--
-- TO DISARM:  select cron.unschedule('sessiontwin-advance');
-- ═══════════════════════════════════════════════════════════════════════════

-- WHICH PROJECT THE CLOCKS CALL is the vault secret `sessiontwin_project_url`
-- (the project's own origin, e.g. https://<project-ref>.supabase.co). It was a
-- literal URL in this file until 2026-10-24 — the hosted product's own project
-- — so every copy that applied these migrations would have posted to it. Read
-- at call time, never at migration time; malformed or missing is NULL, and
-- every clock that gets NULL sends nothing and says so
-- (20261024120000_the_clocks_read_their_project_from_the_vault.sql).
create or replace function public.sessiontwin_functions_url()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  base text;
begin
  select decrypted_secret into base
    from vault.decrypted_secrets
   where name = 'sessiontwin_project_url'
   limit 1;
  base := rtrim(btrim(coalesce(base, '')), '/');
  if base !~ '^https://[^/[:space:]]+$' then
    return null;
  end if;
  return base || '/functions/v1';
end;
$$;

revoke all on function public.sessiontwin_functions_url() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.sessiontwin_functions_url() from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.sessiontwin_functions_url() from authenticated;
  end if;
end;
$$;

-- The poster. Created unconditionally (PL/pgSQL resolves net.* / vault.* at
-- run time, not creation time, so this succeeds even on a stack without
-- pg_net) — but useless until the vault secret exists, and it says so rather
-- than silently posting nothing.
--
-- SECURITY DEFINER + empty search_path: the function reads the decrypted
-- vault secret, so who may EXECUTE it is exactly who may make the plane tick.
-- The revokes below cut that to the database owner and the cron worker;
-- browsers (anon/authenticated) never see it — RLS does not cover function
-- execution, grants do.
create or replace function public.sessiontwin_advance_clock()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  fn_url text;
  tok text;
  req bigint;
begin
  -- The project to call: the vault secret sessiontwin_project_url. None, no request.
  fn_url := public.sessiontwin_functions_url();
  if fn_url is null then
    raise warning 'sessiontwin_advance_clock: vault secret sessiontwin_project_url missing or malformed — clock is DISARMED, no request sent';
    return null;
  end if;
  select decrypted_secret into tok
    from vault.decrypted_secrets
   where name = 'sessiontwin_advance_token'
   limit 1;

  if tok is null then
    -- Never fire unauthenticated: a 401 every five minutes forever is the
    -- decoy-clock failure mode again, just relocated. A WARNING lands in
    -- cron.job_run_details' return_message where the verify query reads it.
    raise warning 'sessiontwin_advance_clock: vault secret sessiontwin_advance_token missing — clock is DISARMED, no request sent';
    return null;
  end if;

  -- The contract, verbatim from supabase/functions/workspace/index.ts
  -- (action === "advance"): POST, bearer auth, {"action":"advance"}.
  -- The function is deployed --no-verify-jwt; the bearer is resolved by
  -- resolveAuth inside it. Async: the answer lands in net._http_response.
  select net.http_post(
    url     := fn_url || '/workspace',
    headers := jsonb_build_object(
                 'Content-Type',  'application/json',
                 'Authorization', 'Bearer ' || tok
               ),
    body    := '{"action":"advance"}'::jsonb,
    timeout_milliseconds := 30000
  ) into req;

  return req;
end;
$$;

-- Executing this function IS ticking the company. Owner and cron only.
-- anon/authenticated exist on every Supabase stack; the guard is for running
-- this file against a vanilla Postgres (as the U3 verification did), where
-- an unconditional revoke from a missing role would abort the whole push.
revoke all on function public.sessiontwin_advance_clock() from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.sessiontwin_advance_clock() from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.sessiontwin_advance_clock() from authenticated;
  end if;
end;
$$;

-- The guard, then the schedule. Every early exit is a NOTICE naming what is
-- missing and what to do — never an error (an error here would wedge every
-- later migration behind it), and never a silent green (the decoy again).
do $$
declare
  has_cron  boolean;
  has_net   boolean;
  has_vault boolean;
  armed     boolean := false;
begin
  select exists (select 1 from pg_available_extensions where name = 'pg_cron')       into has_cron;
  select exists (select 1 from pg_available_extensions where name = 'pg_net')        into has_net;
  select exists (select 1 from pg_available_extensions where name = 'supabase_vault') into has_vault;

  if not has_cron or not has_net then
    raise notice 'pg_cron_advance_clock: NOT SCHEDULED — pg_cron available: %, pg_net available: %. '
                 'This stack cannot host the in-database clock; use .github/workflows/advance-live.yml '
                 'instead (docs/CLOCK-RUNBOOK.md).', has_cron, has_net;
    return;
  end if;

  execute 'create extension if not exists pg_cron';
  execute 'create extension if not exists pg_net';

  if not has_vault then
    raise notice 'pg_cron_advance_clock: NOT SCHEDULED — supabase_vault unavailable, nowhere safe '
                 'to hold the service token (a token in cron.job command text is a token in every backup).';
    return;
  end if;
  execute 'create extension if not exists supabase_vault';

  -- Armed only if the founder has stored the token (TO ARM, step 1 above).
  -- Scheduling without it would fire a disarmed function every 5 minutes
  -- forever — job_run_details reading "succeeded" while nothing ticks.
  execute $q$ select exists (select 1 from vault.secrets where name = 'sessiontwin_advance_token') $q$
    into armed;
  if not armed then
    raise notice 'pg_cron_advance_clock: NOT SCHEDULED — vault secret sessiontwin_advance_token not found. '
                 'Arm it: select vault.create_secret(''<stsa_ token>'', ''sessiontwin_advance_token''); '
                 'then re-run this DO block or: select cron.schedule(''sessiontwin-advance'', ''*/5 * * * *'', '
                 '''select public.sessiontwin_advance_clock()'');';
    return;
  end if;

  -- Idempotent: replace, never stack. Two jobs with one name is two clocks.
  if exists (select 1 from cron.job where jobname = 'sessiontwin-advance') then
    perform cron.unschedule('sessiontwin-advance');
  end if;
  perform cron.schedule(
    'sessiontwin-advance',
    '*/5 * * * *',
    'select public.sessiontwin_advance_clock()'
  );
  raise notice 'pg_cron_advance_clock: SCHEDULED as sessiontwin-advance (*/5). '
               'If .github/workflows/advance-live.yml is also enabled, disable one — two clocks double-tick '
               '(docs/CLOCK-RUNBOOK.md).';
end;
$$;
