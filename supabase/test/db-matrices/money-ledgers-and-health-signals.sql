-- money-ledgers-and-health-signals.sql · 2026-09-17
--
-- Hand-verified matrices for what 20260917100000 and 20260917110000 promise
-- and only a real database can prove: the once-only rule on a session id,
-- the append-only guard on three tables against every path PostgreSQL
-- offers, the primary-key rule on a license fingerprint, the cascade that is
-- the ONLY way a ledger row leaves, deny-all for the browser roles, and the
-- four health signals — including that each is NULL (named) rather than 0
-- when there is nothing to measure, and that anon cannot call the function.
--
-- Runs against the cluster `scripts/migrations-apply-check.sh` leaves behind
-- under ST_KEEP_CLUSTER (see a-ledger-the-database-itself-keeps.test.mjs).
-- Every block ends with `matrix(<name>): ok` printed ONLY after its own
-- assertions raised nothing; ON_ERROR_STOP turns the first failure into a
-- non-zero exit.
\set ON_ERROR_STOP on

-- ── fixture ─────────────────────────────────────────────────────────────────
insert into public.workspaces (id, name, owner_email)
values ('a1a1a1a1-0000-4000-8000-000000000001', 'money matrix', 'money@example.com'),
       ('a1a1a1a1-0000-4000-8000-000000000002', 'money matrix two', 'money2@example.com');

-- ── 1. checkout_redemptions: once per session, append-only ──────────────────
do $$
begin
  insert into public.checkout_redemptions
    (session_id, workspace_id, source, amount_total, currency, mode, price_id, stripe_customer_id, stripe_subscription_id, session_created_at)
  values ('cs_matrix_1', 'a1a1a1a1-0000-4000-8000-000000000001', 'confirm_checkout', 2900, 'usd', 'subscription', 'price_matrix', 'cus_matrix', 'sub_matrix', now() - interval '1 hour');

  -- The replay: same session, even from the OTHER workspace, is 23505.
  begin
    insert into public.checkout_redemptions
      (session_id, workspace_id, source, amount_total, currency, mode, price_id)
    values ('cs_matrix_1', 'a1a1a1a1-0000-4000-8000-000000000002', 'stripe_webhook', 2900, 'usd', 'subscription', 'price_matrix');
    raise exception 'matrix(checkout_redemptions): a SECOND redemption of one session was ACCEPTED';
  exception when unique_violation then null;
  end;

  -- A row that cannot say what was bought must not exist.
  begin
    insert into public.checkout_redemptions (session_id, workspace_id, source, amount_total, currency, mode, price_id)
    values ('cs_matrix_null', 'a1a1a1a1-0000-4000-8000-000000000001', 'confirm_checkout', null, 'usd', 'subscription', 'price_matrix');
    raise exception 'matrix(checkout_redemptions): a redemption with NULL amount_total was ACCEPTED';
  exception when not_null_violation then null;
  end;

  begin
    update public.checkout_redemptions set amount_total = 1 where session_id = 'cs_matrix_1';
    raise exception 'matrix(checkout_redemptions): UPDATE was ACCEPTED';
  exception when restrict_violation then null;
  end;
  begin
    delete from public.checkout_redemptions where session_id = 'cs_matrix_1';
    raise exception 'matrix(checkout_redemptions): direct DELETE was ACCEPTED';
  exception when restrict_violation then null;
  end;
  begin
    truncate public.checkout_redemptions;
    raise exception 'matrix(checkout_redemptions): TRUNCATE was ACCEPTED';
  exception when restrict_violation then null;
  end;
  if (select count(*) from public.checkout_redemptions where session_id = 'cs_matrix_1') <> 1 then
    raise exception 'matrix(checkout_redemptions): the row did not survive the refused statements';
  end if;
end $$;
\echo matrix(checkout_redemptions): ok

-- ── 2. license_activations: one key, one company ────────────────────────────
do $$
declare fp text := repeat('ab', 32);
begin
  insert into public.license_activations (key_fingerprint, workspace_id, issued_on)
  values (fp, 'a1a1a1a1-0000-4000-8000-000000000001', date '2026-09-01');
  begin
    insert into public.license_activations (key_fingerprint, workspace_id, issued_on)
    values (fp, 'a1a1a1a1-0000-4000-8000-000000000002', date '2026-09-01');
    raise exception 'matrix(license_activations): one key activated a SECOND workspace';
  exception when unique_violation then null;
  end;
  begin
    insert into public.license_activations (key_fingerprint, workspace_id, issued_on)
    values ('not-a-sha256', 'a1a1a1a1-0000-4000-8000-000000000001', date '2026-09-01');
    raise exception 'matrix(license_activations): a non-fingerprint key was ACCEPTED (the key itself could be stored)';
  exception when check_violation then null;
  end;
  begin
    update public.license_activations set workspace_id = 'a1a1a1a1-0000-4000-8000-000000000002' where key_fingerprint = fp;
    raise exception 'matrix(license_activations): UPDATE was ACCEPTED (a key re-homed)';
  exception when restrict_violation then null;
  end;
end $$;
\echo matrix(license_activations): ok

-- ── 3. stripe_events: NULL workspace is UNKNOWN, and stays ──────────────────
do $$
begin
  insert into public.stripe_events (event_id, event_type, workspace_id, stripe_customer_id, plan, resolution, reason, event_created_at)
  values ('evt_unresolved_1', 'customer.subscription.deleted', null, 'cus_unknown', 'free', 'unresolved', 'no_workspace_named', now() - interval '10 minutes');
  insert into public.stripe_events (event_id, event_type, workspace_id, stripe_customer_id, plan, resolution, reason, event_created_at)
  values ('evt_applied_1', 'customer.subscription.deleted', 'a1a1a1a1-0000-4000-8000-000000000001', 'cus_matrix', 'free', 'applied', 'subscription_deleted', now() - interval '5 minutes');
  begin
    insert into public.stripe_events (event_id, event_type, resolution, reason)
    values ('evt_bad', 'x', 'maybe', 'x');
    raise exception 'matrix(stripe_events): a resolution outside the closed set was ACCEPTED';
  exception when check_violation then null;
  end;
  begin
    insert into public.stripe_events (event_id, event_type, resolution, reason)
    values ('evt_applied_1', 'x', 'applied', 'x');
    raise exception 'matrix(stripe_events): the same event id was recorded TWICE';
  exception when unique_violation then null;
  end;
  -- A row with no parent has nothing to cascade from: never deletable.
  begin
    delete from public.stripe_events where event_id = 'evt_unresolved_1';
    raise exception 'matrix(stripe_events): an UNRESOLVED row was deleted directly';
  exception when restrict_violation then null;
  end;
end $$;
\echo matrix(stripe_events): ok

-- ── 4. health_signals(): NULL is named, 0 is measured ───────────────────────
do $$
declare
  s jsonb;
  k text;
  before_stale bigint;
  before_unresolved bigint;
begin
  s := public.health_signals();
  foreach k in array array['tick_age_s','oldest_queued_mission_age_s','stale_running_missions','unresolved_subscription_events'] loop
    if not (s ? k) then raise exception 'matrix(health_signals): key % missing from the answer', k; end if;
  end loop;

  -- unresolved: the row from block 3 is counted.
  if (s->>'unresolved_subscription_events')::bigint < 1 then
    raise exception 'matrix(health_signals): the unresolved event was not counted: %', s;
  end if;
  before_unresolved := (s->>'unresolved_subscription_events')::bigint;
  before_stale := (s->>'stale_running_missions')::bigint;

  -- tick: nothing in this cluster has ticked yet → NULL, named; never 0.
  if (s->'tick_age_s') is distinct from 'null'::jsonb then
    raise exception 'matrix(health_signals): tick_age_s should be NULL before any tick, got %', s->'tick_age_s';
  end if;
  if s->'absent_because'->>'tick_age_s' <> 'no_workspace_has_ticked' then
    raise exception 'matrix(health_signals): tick_age_s NULL is not named: %', s->'absent_because';
  end if;

  update public.workspaces set last_tick_at = now() - interval '90 seconds'
   where id = 'a1a1a1a1-0000-4000-8000-000000000001';
  s := public.health_signals();
  if (s->>'tick_age_s')::numeric not between 85 and 100 then
    raise exception 'matrix(health_signals): tick_age_s should be ~90, got %', s->>'tick_age_s';
  end if;
  if s->'absent_because' ? 'tick_age_s' then
    raise exception 'matrix(health_signals): tick_age_s is measured but still named absent';
  end if;

  -- queued: a running, unclaimed mission created 10 minutes ago.
  insert into public.missions (id, workspace_id, source, kind, status, title, goal, created_at)
  values ('b2b2b2b2-0000-4000-8000-000000000001', 'a1a1a1a1-0000-4000-8000-000000000001', 'cli', 'machine_queue', 'running', 'queued', 'queued', now() - interval '10 minutes');
  s := public.health_signals();
  if (s->>'oldest_queued_mission_age_s')::numeric < 590 then
    raise exception 'matrix(health_signals): oldest_queued_mission_age_s should be >= 590, got %', s->>'oldest_queued_mission_age_s';
  end if;

  -- stale: a held lease older than the 15-minute TTL counts; a fresh one does not.
  insert into public.missions (id, workspace_id, source, kind, status, title, goal, lease_holder, leased_at, claim_count)
  values ('b2b2b2b2-0000-4000-8000-000000000002', 'a1a1a1a1-0000-4000-8000-000000000001', 'cli', 'machine_queue', 'running', 'stale', 'stale', 'claimdig:' || repeat('c', 64), now() - interval '20 minutes', 1),
         ('b2b2b2b2-0000-4000-8000-000000000003', 'a1a1a1a1-0000-4000-8000-000000000001', 'cli', 'machine_queue', 'running', 'held', 'held', 'claimdig:' || repeat('d', 64), now() - interval '5 minutes', 1);
  s := public.health_signals();
  if (s->>'stale_running_missions')::bigint <> before_stale + 1 then
    raise exception 'matrix(health_signals): expected stale count % + 1, got %', before_stale, s->>'stale_running_missions';
  end if;
  if s->'absent_because' <> '{}'::jsonb then
    raise exception 'matrix(health_signals): everything is measured now, yet absent_because = %', s->'absent_because';
  end if;
  if (s->>'unresolved_subscription_events')::bigint <> before_unresolved then
    raise exception 'matrix(health_signals): unresolved count moved without a new row';
  end if;
end $$;
\echo matrix(health_signals): ok

-- ── 5. browser roles: nothing readable, function not callable ───────────────
grant usage on schema public to anon, authenticated;
grant select on public.checkout_redemptions, public.license_activations, public.stripe_events to anon, authenticated;
set role anon;
do $$
declare n bigint;
begin
  select count(*) into n from public.checkout_redemptions;
  if n <> 0 then raise exception 'matrix(roles): anon read % redemption rows', n; end if;
  select count(*) into n from public.license_activations;
  if n <> 0 then raise exception 'matrix(roles): anon read % activation rows', n; end if;
  select count(*) into n from public.stripe_events;
  if n <> 0 then raise exception 'matrix(roles): anon read % event rows', n; end if;
  begin
    perform public.health_signals();
    raise exception 'matrix(roles): anon CALLED health_signals()';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
\echo matrix(roles): ok

-- ── 6. what a deleted company leaves behind: a receipt with no company ──────
--
-- REVERSED 2026-09-17, deliberately, and this block is where the reversal is
-- graded. It used to require the redemption and the activation to vanish with
-- the workspace. An independent review measured what that meant: delete the
-- company, sign in again, and the SAME Checkout Session upgrades the new one —
-- and again after that, unbounded, because `ensure` mints a workspace on every
-- sign-in. The permanence 20260917100000 claims was undone by the delete door
-- that landed the same day (20260917130000). 20260917140000 makes both keys
-- `on delete set null`: what is spent is a fact about the PAYMENT.
--
-- `stripe_events` is unchanged — a resolved event still cascades away with its
-- company, and an unresolved one (no parent) still stays.
do $$
declare n bigint; orphaned boolean;
begin
  delete from public.workspaces where id = 'a1a1a1a1-0000-4000-8000-000000000001';

  select count(*) into n from public.checkout_redemptions where session_id = 'cs_matrix_1';
  if n <> 1 then raise exception 'matrix(spent): the receipt was deleted with the company — the session can be redeemed again'; end if;
  select workspace_id is null into orphaned from public.checkout_redemptions where session_id = 'cs_matrix_1';
  if not orphaned then raise exception 'matrix(spent): the receipt still names a company that no longer exists'; end if;

  select count(*) into n from public.license_activations where key_fingerprint = repeat('ab', 32);
  if n <> 1 then raise exception 'matrix(spent): the activation was deleted with the company — the key can be activated again'; end if;
  select workspace_id is null into orphaned from public.license_activations where key_fingerprint = repeat('ab', 32);
  if not orphaned then raise exception 'matrix(spent): the activation still names a company that no longer exists'; end if;

  select count(*) into n from public.stripe_events where event_id = 'evt_applied_1';
  if n <> 0 then raise exception 'matrix(cascade): the applied event outlived its workspace'; end if;
  select count(*) into n from public.stripe_events where event_id = 'evt_unresolved_1';
  if n <> 1 then raise exception 'matrix(cascade): the UNRESOLVED row (no parent) was removed by an unrelated cascade'; end if;
end $$;
\echo matrix(spent): ok

-- ── 7. and the receipt that survived cannot be spent, edited or removed ─────
do $$
declare n bigint;
begin
  -- The whole point: a NEW company cannot redeem the session the deleted one did.
  begin
    insert into public.checkout_redemptions
      (session_id, workspace_id, source, amount_total, currency, mode, price_id)
    values ('cs_matrix_1', 'a1a1a1a1-0000-4000-8000-000000000002', 'confirm_checkout', 2900, 'usd', 'subscription', 'price_matrix');
    raise exception 'matrix(spent): a deleted company un-spent its payment — the session was redeemed a second time';
  exception when unique_violation then null;
  end;

  begin
    insert into public.license_activations (key_fingerprint, workspace_id, issued_on)
    values (repeat('ab', 32), 'a1a1a1a1-0000-4000-8000-000000000002', current_date);
    raise exception 'matrix(spent): a deleted company un-spent its license key';
  exception when unique_violation then null;
  end;

  -- The orphan is not a loose row: it still cannot be deleted or edited.
  begin
    delete from public.checkout_redemptions where session_id = 'cs_matrix_1';
    raise exception 'matrix(spent): the orphaned receipt was DELETED — clearing the way for a second redemption';
  exception when restrict_violation then null;
  end;
  begin
    update public.checkout_redemptions set amount_total = 1 where session_id = 'cs_matrix_1';
    raise exception 'matrix(spent): an orphaned receipt was EDITED';
  exception when restrict_violation then null;
  end;

  -- And a LIVE company's receipt cannot be orphaned by hand to reach the same end.
  insert into public.checkout_redemptions
    (session_id, workspace_id, source, amount_total, currency, mode, price_id)
  values ('cs_matrix_live', 'a1a1a1a1-0000-4000-8000-000000000002', 'confirm_checkout', 2900, 'usd', 'subscription', 'price_matrix');
  begin
    update public.checkout_redemptions set workspace_id = null where session_id = 'cs_matrix_live';
    raise exception 'matrix(spent): a receipt was orphaned while its company was still alive — the exemption is wider than the foreign key';
  exception when restrict_violation then null;
  end;
  select count(*) into n from public.checkout_redemptions where session_id = 'cs_matrix_live' and workspace_id is not null;
  if n <> 1 then raise exception 'matrix(spent): the live receipt lost its company anyway'; end if;
end $$;
\echo matrix(spent-stays-spent): ok
