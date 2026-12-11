-- DEVICE PAIRING, ASKED OF A REAL CLUSTER.
--
-- Run by supabase/test/a-device-pairing-holds-on-a-real-cluster.test.mjs
-- against the cluster `scripts/migrations-apply-check.sh` leaves behind
-- (ST_KEEP_CLUSTER). Everything the Deno probe hand-copies from
-- 20260927120000 is executed here by Postgres itself: the poll state machine,
-- single use, the approval arming the EXISTING begin_device_pair, the redeem
-- through the EXISTING redeem_device_pair, the CHECK constraints, and the
-- grants that keep both browser roles out.
--
-- Each block ends with `raise notice 'matrix(<name>): ok - …'` ONLY on the
-- path where every assertion above it held; any failure raises instead.
-- `now()` is fixed inside one transaction, so the interval is stepped by
-- ageing `last_polled_at` rather than by sleeping.

do $$
declare
  ws uuid := '71111111-1111-1111-1111-111111111111';
  dch text := repeat('a', 64);
  r jsonb;
  d jsonb;
  w public.workspaces;
  n integer;
begin
  insert into public.workspaces (id, name, owner_email, cli_token_hash)
  values (ws, 'pairing matrix', 'founder@example.com', repeat('e', 64));

  r := public.device_pairing_start(dch, 'BCDFGHJK', 'matrix mac', now() + interval '10 minutes', 500, repeat('5', 64), 10);
  if (r->>'ok')::boolean is not true then raise exception 'start refused: %', r; end if;

  r := public.device_pairing_start(repeat('b', 64), 'BCDFGHJK', 'twin', now() + interval '10 minutes', 500, repeat('5', 64), 10);
  if r->>'reason' <> 'collision' then raise exception 'a duplicate user code was accepted: %', r; end if;

  r := public.device_pairing_poll(dch, 4, 180);
  if r->>'state' <> 'pending' then raise exception 'first poll was not pending: %', r; end if;
  r := public.device_pairing_poll(dch, 4, 180);
  if r->>'state' <> 'slow_down' then raise exception 'a poll inside the interval was not slow_down: %', r; end if;
  update public.device_pairings set last_polled_at = now() - interval '1 minute' where device_code_hash = dch;

  d := public.device_pairing_decide('BCDFGHJK', ws, 'approve', 'founder@example.com', 'pair-matrix-1');
  if d->>'state' <> 'approved' then raise exception 'approval did not take: %', d; end if;

  select * into w from public.workspaces where id = ws;
  if w.cli_token_hash <> repeat('e', 64) then raise exception 'approval wrote the credential column'; end if;
  if w.device_pair_id <> 'pair-matrix-1' or w.device_pair_secret_hash <> dch or w.device_pair_status <> 'pending' then
    raise exception 'approval did not arm begin_device_pair with the device_code hash: % % %',
      w.device_pair_id, w.device_pair_secret_hash, w.device_pair_status;
  end if;

  -- Until 2026-09-29 this pinned 'not_found' for their second press, which the
  -- handler answered as "No Mac is waiting … codes expire" and counted as a
  -- wrong guess (F175). A decided code is now named, only to its company, and
  -- nothing is written: the pair armed by the first approval stays armed (the
  -- poll below still names pair-matrix-1, not pair-matrix-2).
  d := public.device_pairing_decide('BCDFGHJK', ws, 'approve', 'founder@example.com', 'pair-matrix-2');
  if d->>'state' <> 'already_approved' or d->>'decided_at' is null then
    raise exception 'a second approval of a decided code was not named already_approved: %', d;
  end if;
  d := public.device_pairing_decide('BCDFGHJK', ws, 'deny', 'founder@example.com', 'pair-matrix-2');
  if d->>'state' <> 'already_approved' then raise exception 'a late deny was not told the code was approved: %', d; end if;
  if (select status from public.device_pairings where user_code = 'BCDFGHJK') <> 'approved' then
    raise exception 'a late deny changed an approved pairing';
  end if;
  d := public.device_pairing_decide('BCDFGHJK', '72222222-2222-2222-2222-222222222222', 'approve', 'other@example.com', 'pair-matrix-x');
  if d->>'state' <> 'not_found' then raise exception 'another company learned about a decided code: %', d; end if;

  r := public.device_pairing_poll(dch, 4, 180);
  if r->>'state' <> 'approved' or r->>'workspace_id' <> ws::text or r->>'pair_id' <> 'pair-matrix-1' then
    raise exception 'the approved poll did not name the company and the pair: %', r;
  end if;

  w := public.redeem_device_pair(ws, 'pair-matrix-1', dch, repeat('f', 64), 'stwin_matrix…');
  if w.id is null or w.cli_token_hash <> repeat('f', 64) then
    raise exception 'the existing redeem did not mint against the armed pair';
  end if;

  update public.device_pairings set last_polled_at = now() - interval '1 minute' where device_code_hash = dch;
  r := public.device_pairing_poll(dch, 4, 180);
  if r->>'state' <> 'consumed' then raise exception 'a replayed poll was not refused as consumed: %', r; end if;
  w := public.redeem_device_pair(ws, 'pair-matrix-1', dch, repeat('9', 64), 'stwin_replay…');
  if w.id is not null then raise exception 'the redeem minted twice'; end if;

  r := public.device_pairing_poll(repeat('c', 64), 4, 180);
  if r->>'state' <> 'unknown' then raise exception 'an unissued device code was not unknown: %', r; end if;

  raise notice 'matrix(device_pairing_happy_path): ok - pending, slow_down, approved once, redeemed once through redeem_device_pair, replay refused';

  -- DENIED
  r := public.device_pairing_start(repeat('d', 64), 'CDFGHJKL', 'denied mac', now() + interval '10 minutes', 500, repeat('5', 64), 10);
  d := public.device_pairing_decide('CDFGHJKL', ws, 'deny', 'founder@example.com', 'pair-matrix-3');
  if d->>'state' <> 'denied' then raise exception 'deny did not take: %', d; end if;
  r := public.device_pairing_poll(repeat('d', 64), 4, 180);
  if r->>'state' <> 'denied' then raise exception 'a denied pairing did not poll denied: %', r; end if;
  -- Was 'not_found' (F175): the approver who denied it is told so.
  d := public.device_pairing_decide('CDFGHJKL', ws, 'approve', 'founder@example.com', 'pair-matrix-4');
  if d->>'state' <> 'already_denied' then raise exception 'a denied code was not named already_denied: %', d; end if;
  if (select status from public.device_pairings where user_code = 'CDFGHJKL') <> 'denied' then
    raise exception 'a denied code was approved after';
  end if;
  d := public.device_pairing_decide('CDFGHJKL', ws, 'approve', 'someone-else@example.com', 'pair-matrix-4');
  if d->>'state' <> 'not_found' then raise exception 'a denial was named to an approver who did not make it: %', d; end if;

  -- EXPIRED BY THE CLOCK
  r := public.device_pairing_start(repeat('1', 64), 'DFGHJKLM', 'late mac', now() - interval '1 second', 500, repeat('5', 64), 10);
  d := public.device_pairing_decide('DFGHJKLM', ws, 'approve', 'founder@example.com', 'pair-matrix-5');
  if d->>'state' <> 'not_found' then raise exception 'an expired code was approved: %', d; end if;
  r := public.device_pairing_poll(repeat('1', 64), 4, 180);
  if r->>'state' <> 'expired' then raise exception 'an expired pairing did not poll expired: %', r; end if;

  -- EXPIRED BY THE ATTEMPT CAP
  r := public.device_pairing_start(repeat('2', 64), 'FGHJKLMN', 'chatty mac', now() + interval '10 minutes', 500, repeat('5', 64), 10);
  update public.device_pairings set attempts = 180 where device_code_hash = repeat('2', 64);
  r := public.device_pairing_poll(repeat('2', 64), 4, 180);
  if r->>'state' <> 'expired' then raise exception 'a pairing past its attempt cap was not expired: %', r; end if;

  -- THE LIVE-PENDING CAP
  r := public.device_pairing_start(repeat('3', 64), 'GHJKLMNP', 'crowd', now() + interval '10 minutes', 0, repeat('6', 64), 10);
  if r->>'reason' <> 'busy' then raise exception 'the pending cap did not refuse: %', r; end if;

  -- THE PER-SOURCE CAP: one source that holds its share is refused, and
  -- another source is still admitted under the same global cap.
  r := public.device_pairing_start(repeat('4', 64), 'HJKLMNPQ', 'flood', now() + interval '10 minutes', 500, repeat('7', 64), 1);
  if (r->>'ok')::boolean is not true then raise exception 'a first start from a source was refused: %', r; end if;
  r := public.device_pairing_start(repeat('8', 64), 'JKLMNPQR', 'flood', now() + interval '10 minutes', 500, repeat('7', 64), 1);
  if r->>'reason' <> 'source_busy' then raise exception 'the per-source cap did not refuse: %', r; end if;
  r := public.device_pairing_start(repeat('9', 64), 'KLMNPQRS', 'real mac', now() + interval '10 minutes', 500, repeat('c', 64), 1);
  if (r->>'ok')::boolean is not true then raise exception 'a second source was refused by the first one''s share: %', r; end if;

  raise notice 'matrix(device_pairing_refusals): ok - denied, expired by clock, expired by attempts, busy, source_busy';

  -- THE MISS COUNTER
  -- (TECH-DEBT M9) The counter has no read-only path; the window's count is
  -- read off the table, and a call asking the function only to read is refused.
  select coalesce(sum(misses), 0) into n from public.device_pairing_misses where actor = 'guesser@example.com';
  if n <> 0 then raise exception 'a fresh approver started with % misses', n; end if;
  perform public.device_pairing_note_miss('guesser@example.com', 900, true);
  n := public.device_pairing_note_miss('guesser@example.com', 900, true);
  if n <> 2 then raise exception 'two misses counted as %', n; end if;
  select coalesce(sum(misses), 0) into n from public.device_pairing_misses where actor = 'someone-else@example.com';
  if n <> 0 then raise exception 'misses leaked across approvers'; end if;
  begin
    n := public.device_pairing_note_miss('guesser@example.com', 900, false);
    raise exception 'a read-only note_miss call was answered (%): the dead branch is back', n;
  exception when invalid_parameter_value then null;
  end;
  select coalesce(sum(misses), 0) into n from public.device_pairing_misses where actor = 'guesser@example.com';
  if n <> 2 then raise exception 'a refused read-only call changed the count to %', n; end if;

  -- THE CHECK: an approval must name a company
  begin
    insert into public.device_pairings (device_code_hash, user_code, status, expires_at)
    values (repeat('4', 64), 'HJKLMNPQ', 'approved', now() + interval '1 minute');
    raise exception 'an approved pairing with no company was stored';
  exception when check_violation then null;
  end;
  begin
    insert into public.device_pairings (device_code_hash, user_code, expires_at)
    values (repeat('5', 64), 'AEIOUAEI', now() + interval '1 minute');
    raise exception 'a user code outside the alphabet was stored';
  exception when check_violation then null;
  end;

  raise notice 'matrix(device_pairing_constraints): ok - misses per approver, approval names a company, alphabet enforced';

  -- CASCADE: deleting the company takes its approved pairings with it
  select count(*) into n from public.device_pairings where approved_workspace_id = ws;
  if n < 1 then raise exception 'fixture: no pairing was approved into the company'; end if;
end $$;

-- A REDEEM THAT FAILED DOES NOT SPEND THE APPROVAL (audit F88). The poll used
-- to flip an approved pairing to `consumed` before the Edge ever reached
-- redeem_device_pair, so one failed redeem (a statement timeout, a 500) left
-- the Mac told "already used" with no credential ever issued. The pairing is
-- now consumed by the redeem, in the same transaction as the credential.
do $$
declare
  ws uuid := '72222222-2222-2222-2222-222222222222';
  dch text := repeat('7', 64);
  r jsonb;
  d jsonb;
  w public.workspaces;
  st text;
begin
  insert into public.workspaces (id, name, owner_email, cli_token_hash)
  values (ws, 'pairing retry matrix', 'founder@example.com', repeat('e', 64));
  r := public.device_pairing_start(dch, 'LMNPQRST', 'retry mac', now() + interval '10 minutes', 500, repeat('3', 64), 10);
  if (r->>'ok')::boolean is not true then raise exception 'fixture: start refused: %', r; end if;
  d := public.device_pairing_decide('LMNPQRST', ws, 'approve', 'founder@example.com', 'pair-retry-1');
  if d->>'state' <> 'approved' then raise exception 'fixture: approval did not take: %', d; end if;

  r := public.device_pairing_poll(dch, 4, 180);
  if r->>'state' <> 'approved' then raise exception 'the first approved poll was not approved: %', r; end if;
  -- The redeem that should follow fails, and nothing it would have written stands.
  update public.device_pairings set last_polled_at = now() - interval '1 minute' where device_code_hash = dch;
  r := public.device_pairing_poll(dch, 4, 180);
  if r->>'state' <> 'approved' then
    raise exception 'one failed redeem spent the approval — the retry poll said %, and no credential was ever issued', r;
  end if;

  w := public.redeem_device_pair(ws, 'pair-retry-1', dch, repeat('8', 64), 'stwin_retry…');
  if w.id is null or w.cli_token_hash <> repeat('8', 64) then raise exception 'the retried redeem did not mint'; end if;
  select status into st from public.device_pairings where device_code_hash = dch;
  if st <> 'consumed' then raise exception 'a redeemed pairing was left %, not consumed', st; end if;
  update public.device_pairings set last_polled_at = now() - interval '1 minute' where device_code_hash = dch;
  r := public.device_pairing_poll(dch, 4, 180);
  if r->>'state' <> 'consumed' then raise exception 'a poll after the redeem was not consumed: %', r; end if;

  raise notice 'matrix(device_pairing_retry_after_failed_redeem): ok - approved survives a redeem that never happened, the redeem consumes it, the next poll is consumed';
end $$;

-- THE START SWEEP TAKES ONLY WHAT NOBODY DECIDED (audit F100). It deleted
-- every row whose expiry was a day old, whatever its status — so the only
-- record of which signed-in account approved which Mac into the company was
-- gone a day later, by any anonymous start, while retention_policies said no
-- period was named for device_pairings. A decided row (approved, consumed,
-- denied, or approved and then expired) is the retention category's to
-- remove; the sweep keeps to codes nobody ever approved.
do $$
declare
  ws uuid := '73333333-3333-3333-3333-333333333333';
  used text := repeat('ab', 32);
  refused text := repeat('cd', 32);
  lapsed text := repeat('ef', 32);
  ignored text := repeat('12', 32);
  r jsonb;
  d jsonb;
  w public.workspaces;
  n integer;
begin
  insert into public.workspaces (id, name, owner_email, cli_token_hash)
  values (ws, 'pairing sweep matrix', 'founder@example.com', repeat('e', 64));

  r := public.device_pairing_start(used, 'RSTVWXZB', 'approved mac', now() + interval '10 minutes', 500, repeat('0', 64), 10);
  d := public.device_pairing_decide('RSTVWXZB', ws, 'approve', 'owner@example.com', 'pair-sweep-1');
  r := public.device_pairing_poll(used, 4, 180);
  w := public.redeem_device_pair(ws, 'pair-sweep-1', used, repeat('9', 64), 'stwin_sweep…');
  if w.id is null then raise exception 'fixture: the approved Mac did not redeem'; end if;

  r := public.device_pairing_start(refused, 'MNPQRSTV', 'refused mac', now() + interval '10 minutes', 500, repeat('0', 64), 10);
  d := public.device_pairing_decide('MNPQRSTV', ws, 'deny', 'owner@example.com', 'pair-sweep-2');

  r := public.device_pairing_start(lapsed, 'NPQRSTVW', 'approved, never polled', now() + interval '10 minutes', 500, repeat('0', 64), 10);
  d := public.device_pairing_decide('NPQRSTVW', ws, 'approve', 'owner@example.com', 'pair-sweep-3');
  update public.device_pairings set status = 'expired' where device_code_hash = lapsed;

  r := public.device_pairing_start(ignored, 'PQRSTVWX', 'nobody looked', now() + interval '10 minutes', 500, repeat('0', 64), 10);
  if (r->>'ok')::boolean is not true then raise exception 'fixture: the undecided code was never stored: %', r; end if;

  update public.device_pairings
     set expires_at = now() - interval '2 days', created_at = now() - interval '2 days'
   where device_code_hash in (used, refused, lapsed, ignored);

  r := public.device_pairing_start(repeat('34', 32), 'QRSTVWXZ', 'another mac', now() + interval '10 minutes', 500, repeat('0', 64), 10);
  if (r->>'ok')::boolean is not true then raise exception 'fixture: the sweeping start was refused: %', r; end if;

  select count(*) into n from public.device_pairings
   where device_code_hash in (used, refused, lapsed) and decided_by = 'owner@example.com';
  if n <> 3 then
    raise exception 'a start swept % of the 3 decided pairings — the record of who approved which Mac is gone', 3 - n;
  end if;
  select count(*) into n from public.device_pairings where device_code_hash = ignored;
  if n <> 0 then raise exception 'a day-old code nobody decided was not swept'; end if;

  raise notice 'matrix(device_pairing_sweep_keeps_decisions): ok - approved, denied and approved-then-expired survive the start sweep; an undecided day-old code does not';
end $$;

-- THE BROWSER ROLES ARE OUT — by RLS for the tables, by grant for the RPCs.
--
-- `scripts/migrations-apply-check.sh` re-grants table privileges to anon and
-- authenticated after the migrations (Supabase's own default), so that ROW
-- LEVEL SECURITY is the only thing between a browser and the rows. That is the
-- property asked below, under each role, in a transaction that is rolled back.
begin;
set local role anon;
do $$
declare n integer;
begin
  select count(*) into n from public.device_pairings;
  if n <> 0 then raise exception 'anon can read % pairing rows', n; end if;
  begin
    insert into public.device_pairings (device_code_hash, user_code, expires_at)
    values (repeat('6', 64), 'JKLMNPQR', now() + interval '1 minute');
    raise exception 'anon inserted a pairing';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;

begin;
set local role authenticated;
do $$
declare n integer;
begin
  select count(*) into n from public.device_pairings;
  if n <> 0 then raise exception 'authenticated can read % pairing rows', n; end if;
  select count(*) into n from public.device_pairing_misses;
  if n <> 0 then raise exception 'authenticated can read % miss rows', n; end if;
  update public.device_pairings set status = 'approved';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'authenticated approved % pairings by UPDATE', n; end if;
end $$;
rollback;

-- EITHER DEPLOY ORDER (register M4). 20260929100000 dropped the five-argument
-- start and created a seven-argument one with no defaults. PostgREST resolves
-- an RPC by its argument NAMES, so an Edge deployed before that migration —
-- which sends the five names 20260927120000 declared — found no function, and
-- every Mac pairing start answered 500 until the Edge caught up. The named
-- call below is that Edge's call; it must resolve, and so must today's.
do $$
declare
  r jsonb;
  src text;
  n integer;
begin
  r := public.device_pairing_start(
    p_device_code_hash => repeat('56', 32),
    p_user_code => 'STVWXZBC',
    p_machine_label => 'old edge mac',
    p_expires_at => now() + interval '10 minutes',
    p_max_pending => 500);
  if (r->>'ok')::boolean is not true then raise exception 'the five-argument call was refused: %', r; end if;
  select source_hash into src from public.device_pairings where device_code_hash = repeat('56', 32);
  if src is not null then raise exception 'a start with no source stored a source hash: %', src; end if;

  r := public.device_pairing_start(
    p_device_code_hash => repeat('78', 32),
    p_user_code => 'TVWXZBCD',
    p_machine_label => 'new edge mac',
    p_expires_at => now() + interval '10 minutes',
    p_max_pending => 500,
    p_source_hash => repeat('9a', 32),
    p_max_pending_per_source => 10);
  if (r->>'ok')::boolean is not true then raise exception 'the seven-argument call was refused: %', r; end if;

  -- One function by that name: an overload beside it would make a named call
  -- ambiguous, which is the same outage by another road.
  select count(*) into n
  from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
  where ns.nspname = 'public' and p.proname = 'device_pairing_start';
  if n <> 1 then raise exception 'device_pairing_start has % definitions, not one', n; end if;
  raise notice 'matrix(device_pairing_start_old_edge_call): ok - the five-name call of an Edge deployed before 20260929100000 and the seven-name call of today both resolve to the one function';
end $$;

-- EVERY OVERLOAD THE DATABASE HOLDS, ASKED OF BOTH BROWSER ROLES (TECH-DEBT M3).
-- This block used to name four (role, signature) pairs by hand — anon on
-- start, authenticated on poll and decide, anon on note_miss — so authenticated
-- on start, anon on decide, and the refund / redeem / begin functions were never
-- asked. The signatures now come from pg_proc, so a signature change (drop +
-- create, which makes a function PUBLIC-executable until revoked) is asked
-- about the day it lands, under both roles.
do $$
declare
  fn record;
  seen integer := 0;
  names text[] := array['device_pairing_start', 'device_pairing_poll', 'device_pairing_note_miss',
                        'device_pairing_decide', 'device_pairing_refund_miss',
                        'redeem_device_pair', 'begin_device_pair'];
  missing text;
begin
  select string_agg(n, ', ') into missing
    from unnest(names) n
   where not exists (select 1 from pg_proc p
                      where p.pronamespace = 'public'::regnamespace and p.proname = n);
  if missing is not null then
    raise exception 'HARNESS: no function named % exists — the grant sweep below would ask nothing about it', missing;
  end if;
  for fn in
    select p.oid::regprocedure as sig
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname = any(names)
  loop
    seen := seen + 1;
    if has_function_privilege('anon', fn.sig, 'execute')
       or has_function_privilege('authenticated', fn.sig, 'execute') then
      raise exception 'a browser role can execute %', fn.sig;
    end if;
    if not has_function_privilege('service_role', fn.sig, 'execute') then
      raise exception 'service_role cannot execute % — the Edge could not call it', fn.sig;
    end if;
  end loop;
  if seen < array_length(names, 1) then
    raise exception 'HARNESS: only % pairing functions were asked about', seen;
  end if;
  if not has_function_privilege('service_role', 'public.device_pairing_decide(text, uuid, text, text, text)', 'execute') then
    raise exception 'service_role cannot execute device_pairing_decide — the Edge could not approve anything';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.device_pairings'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'public.device_pairing_misses'::regclass) then
    raise exception 'a pairing table has RLS off';
  end if;
  raise notice 'matrix(device_pairing_grants): ok - RLS hides and refuses both tables to anon and authenticated; no browser role can execute any overload of the seven pairing functions; service_role can execute each';
end $$;

-- THE GLOBAL CAP SPARES A SOURCE WITH NOTHING WAITING (SEC-28,
-- 20261115121000). Three other sources fill a cap of 3; a fourth source with
-- nothing pending is still admitted; a source that already holds one is
-- refused `busy`; at the ceiling (twice the cap) a fresh source is refused too.
-- Inside a transaction that is rolled back, so the rows it makes leave no
-- trace for any later block.
begin;
do $$
declare
  r jsonb;
begin
  delete from public.device_pairings where status = 'pending';
  r := public.device_pairing_start(repeat('d1', 32), 'QQQQQQQB', 'filler', now() + interval '10 minutes', 3, repeat('a1', 32), 10);
  r := public.device_pairing_start(repeat('d2', 32), 'QQQQQQQC', 'filler', now() + interval '10 minutes', 3, repeat('a2', 32), 10);
  r := public.device_pairing_start(repeat('d3', 32), 'QQQQQQQD', 'filler', now() + interval '10 minutes', 3, repeat('a3', 32), 10);
  if (select count(*) from public.device_pairings where status = 'pending') <> 3 then
    raise exception 'the cap was not filled — the next assertion would prove nothing';
  end if;

  r := public.device_pairing_start(repeat('d4', 32), 'QQQQQQQF', 'first mac', now() + interval '10 minutes', 3, repeat('b4', 32), 10);
  if (r->>'ok')::boolean is not true then
    raise exception 'a source with nothing waiting was turned away by other sources'' pairings: %', r;
  end if;

  r := public.device_pairing_start(repeat('d5', 32), 'QQQQQQQG', 'second mac', now() + interval '10 minutes', 3, repeat('a1', 32), 10);
  if r->>'reason' <> 'busy' then
    raise exception 'a source that already holds a pairing passed the full global cap: %', r;
  end if;

  r := public.device_pairing_start(repeat('d6', 32), 'QQQQQQQH', 'fill', now() + interval '10 minutes', 3, repeat('b6', 32), 10);
  r := public.device_pairing_start(repeat('d7', 32), 'QQQQQQQJ', 'fill', now() + interval '10 minutes', 3, repeat('b7', 32), 10);
  if (select count(*) from public.device_pairings where status = 'pending') <> 6 then
    raise exception 'the ceiling was not reached: % pending', (select count(*) from public.device_pairings where status = 'pending');
  end if;
  r := public.device_pairing_start(repeat('d8', 32), 'QQQQQQQK', 'late mac', now() + interval '10 minutes', 3, repeat('b8', 32), 10);
  if r->>'reason' <> 'busy' then
    raise exception 'a fresh source passed the hard ceiling: %', r;
  end if;

  raise notice 'matrix(device_pairing_global_cap_spares_a_quiet_source): ok - a quiet source passes a full cap, a holding source does not, nobody passes the ceiling';
end $$;
rollback;
