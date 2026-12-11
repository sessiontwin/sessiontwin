-- A SALES DRAFT WAITS FOR THEM, ONE CARD AT A TIME, AND IS ONE COMPANY'S —
-- ASKED OF A REAL DATABASE.
--
-- Run by a-sales-draft-is-one-companys-on-a-real-cluster.test.mjs against the
-- cluster scripts/migrations-apply-check.sh hands over with ST_KEEP_CLUSTER,
-- so EVERY migration on disk is applied before a line of this runs — the one
-- that creates the four tables (20261021090000) and any later one that
-- touches them. The gate's own sweeps already ask the catalog for row
-- security, browser-role reads and writes, and the cascade indexes of every
-- table, these four included; this file asks for the BEHAVIOUR the handler
-- (supabase/functions/_shared/sales-draft-edge.ts) leans on:
--
--   sd_one_card_at_a_time   a second waiting batch in one company is 23505 —
--                           the 409 the handler answers a racing submit with
--   sd_decided_iff          a batch is decided exactly when it has left
--                           awaiting_approval
--   sd_vocabulary           the handler's words are accepted, and only them
--   sd_one_company          a batch or a draft cannot name another company's
--                           objective, employee, card, batch or lead
--   sd_draft_bounds         a subject is one line of 1..120, a body 1..700
--   sd_one_draft_per_lead   a batch holds one draft per lead
--   sd_lead_consent         a lead cannot exist without their consent attestation,
--                           and its address is lower-case
--   sd_browser_roles        with rows present, authenticated and anon read,
--                           change and write none of the four tables
--   sd_company_deletion     deleting a company takes its four kinds of row
--                           with it and leaves the other company's alone
--
-- Each refusal is asked for by SQLSTATE inside a helper that RAISES if the
-- statement succeeds; each accepted word is shown accepted and undone. Every
-- block raises `matrix(sd_<name>): ok - ...` ONLY on its success path, and the
-- caller requires each name. Fixture ids use the 5d prefix.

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

-- ── fixtures: two companies, each with an objective, an employee, a card,
--    an offer and a lead ─────────────────────────────────────────────────

insert into public.workspaces (id, name, owner_email) values
  ('5d000000-0000-0000-0000-0000000000a1', 'matrix-sales-a', 'sda@example.com'),
  ('5d000000-0000-0000-0000-0000000000b1', 'matrix-sales-b', 'sdb@example.com');
insert into public.agents (id, workspace_id, display_name, department_id) values
  ('5d000000-0000-0000-0000-0000000000a2', '5d000000-0000-0000-0000-0000000000a1', 'Sales A', 'sales'),
  ('5d000000-0000-0000-0000-0000000000b2', '5d000000-0000-0000-0000-0000000000b1', 'Sales B', 'sales');
insert into public.objectives (id, workspace_id, statement, department_id) values
  ('5d000000-0000-0000-0000-0000000000a3', '5d000000-0000-0000-0000-0000000000a1', 'Get 5 paying customers', 'sales'),
  ('5d000000-0000-0000-0000-0000000000b3', '5d000000-0000-0000-0000-0000000000b1', 'Get 5 paying customers', 'sales');
insert into public.approvals (id, workspace_id, question, kind, risk, pattern, raised_by) values
  ('5d000000-0000-0000-0000-0000000000a4', '5d000000-0000-0000-0000-0000000000a1', 'email?', 'judgment', 'low', 'sales_batch:a', 'sales_worker'),
  ('5d000000-0000-0000-0000-0000000000a5', '5d000000-0000-0000-0000-0000000000a1', 'email?', 'judgment', 'low', 'sales_batch:a2', 'sales_worker'),
  ('5d000000-0000-0000-0000-0000000000b4', '5d000000-0000-0000-0000-0000000000b1', 'email?', 'judgment', 'low', 'sales_batch:b', 'sales_worker'),
  ('5d000000-0000-0000-0000-0000000000b5', '5d000000-0000-0000-0000-0000000000b1', 'email?', 'judgment', 'low', 'sales_batch:b2', 'sales_worker');
insert into public.sales_offers (workspace_id, title, description, price_cents, currency, payment_url, sender_name, sender_company) values
  ('5d000000-0000-0000-0000-0000000000a1', 'Onboarding audit', 'A one-week review', 120000, 'ILS', 'https://buy.stripe.com/test_00abc', 'Sam Example', 'Northwind'),
  ('5d000000-0000-0000-0000-0000000000b1', 'Onboarding audit', 'A one-week review', 120000, 'ILS', 'https://buy.stripe.com/test_00abc', 'Sam Example', 'Northwind');
insert into public.sales_leads (id, workspace_id, email, name, company, why, consent_basis, consent_attested_by_email, consent_attested_at, source) values
  ('5d000000-0000-0000-0000-0000000000a6', '5d000000-0000-0000-0000-0000000000a1', 'dana@acme.example', 'Dana Cohen', 'Acme', 'runs onboarding', 'opted_in', 'sda@example.com', now(), 'paste'),
  ('5d000000-0000-0000-0000-0000000000a7', '5d000000-0000-0000-0000-0000000000a1', 'yossi@globex.example', 'Yossi Bar', 'Globex', 'co-founder', 'existing_relationship', 'sda@example.com', now(), 'csv'),
  ('5d000000-0000-0000-0000-0000000000b6', '5d000000-0000-0000-0000-0000000000b1', 'dana@acme.example', 'Dana Cohen', 'Acme', 'runs onboarding', 'opted_in', 'sdb@example.com', now(), 'paste');
-- A's waiting batch with one draft, and B's.
insert into public.sales_batches (id, workspace_id, objective_id, agent_id, approval_id, step, drafter, status) values
  ('5d000000-0000-0000-0000-0000000000a8', '5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a3',
   '5d000000-0000-0000-0000-0000000000a2', '5d000000-0000-0000-0000-0000000000a4', 'first', 'claude', 'awaiting_approval'),
  ('5d000000-0000-0000-0000-0000000000b8', '5d000000-0000-0000-0000-0000000000b1', '5d000000-0000-0000-0000-0000000000b3',
   '5d000000-0000-0000-0000-0000000000b2', '5d000000-0000-0000-0000-0000000000b4', 'first', 'script', 'awaiting_approval');
insert into public.sales_drafts (workspace_id, batch_id, lead_id, subject, body) values
  ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a8', '5d000000-0000-0000-0000-0000000000a6', 'A short note', 'Hi.'),
  ('5d000000-0000-0000-0000-0000000000b1', '5d000000-0000-0000-0000-0000000000b8', '5d000000-0000-0000-0000-0000000000b6', 'A short note', 'Hi.');

-- ── sd_one_card_at_a_time ────────────────────────────────────────────────

do $$
begin
  perform pg_temp.must_refuse('sd_one_card_at_a_time', '23505', $s$
    insert into public.sales_batches (workspace_id, step, drafter, status)
    values ('5d000000-0000-0000-0000-0000000000a1', 'first', 'claude', 'awaiting_approval') $s$);
  -- CONTROL: a decided batch beside the waiting one is not held by the guard,
  perform pg_temp.must_accept('sd_one_card_at_a_time', $s$
    insert into public.sales_batches (workspace_id, step, drafter, status, decided_at)
    values ('5d000000-0000-0000-0000-0000000000a1', 'first', 'claude', 'denied', now()) $s$);
  -- and one card names one batch.
  perform pg_temp.must_refuse('sd_one_card_at_a_time', '23505', $s$
    insert into public.sales_batches (workspace_id, approval_id, step, drafter, status, decided_at)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a4', 'first', 'claude', 'withdrawn', now()) $s$);
  raise notice 'matrix(sd_one_card_at_a_time): ok - a second waiting batch in one company is 23505, a decided one is not held, and a card names one batch';
end $$;

-- ── sd_decided_iff ───────────────────────────────────────────────────────

do $$
begin
  perform pg_temp.must_refuse('sd_decided_iff', '23514', $s$
    update public.sales_batches set decided_at = now() where id = '5d000000-0000-0000-0000-0000000000a8' $s$);
  perform pg_temp.must_refuse('sd_decided_iff', '23514', $s$
    update public.sales_batches set status = 'approved' where id = '5d000000-0000-0000-0000-0000000000a8' $s$);
  perform pg_temp.must_accept('sd_decided_iff', $s$
    update public.sales_batches set status = 'approved', decided_at = now() where id = '5d000000-0000-0000-0000-0000000000a8' $s$);
  raise notice 'matrix(sd_decided_iff): ok - decided_at is set exactly when a batch leaves awaiting_approval';
end $$;

-- ── sd_vocabulary ────────────────────────────────────────────────────────

do $$
declare
  w text;
begin
  foreach w in array array['approved', 'denied', 'withdrawn'] loop
    perform pg_temp.must_accept('sd_vocabulary', format($s$
      insert into public.sales_batches (workspace_id, step, drafter, status, decided_at)
      values ('5d000000-0000-0000-0000-0000000000a1', 'first', 'script', %L, now()) $s$, w));
  end loop;
  foreach w in array array['sent', 'sending', 'expired', 'APPROVED'] loop
    perform pg_temp.must_refuse('sd_vocabulary', '23514', format($s$
      insert into public.sales_batches (workspace_id, step, drafter, status, decided_at)
      values ('5d000000-0000-0000-0000-0000000000a1', 'first', 'script', %L, now()) $s$, w));
  end loop;
  perform pg_temp.must_refuse('sd_vocabulary', '23514', $s$
    insert into public.sales_batches (workspace_id, step, drafter, status, decided_at)
    values ('5d000000-0000-0000-0000-0000000000a1', 'follow_up', 'claude', 'denied', now()) $s$);
  perform pg_temp.must_refuse('sd_vocabulary', '23514', $s$
    insert into public.sales_batches (workspace_id, step, drafter, status, decided_at)
    values ('5d000000-0000-0000-0000-0000000000a1', 'first', 'template', 'denied', now()) $s$);
  raise notice 'matrix(sd_vocabulary): ok - approved, denied and withdrawn are accepted; a send word, a follow-up and a third drafter are 23514';
end $$;

-- ── sd_one_company ───────────────────────────────────────────────────────

do $$
begin
  perform pg_temp.must_refuse('sd_one_company', '23503', $s$
    insert into public.sales_batches (workspace_id, objective_id, step, drafter, status, decided_at)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000b3', 'first', 'claude', 'denied', now()) $s$);
  perform pg_temp.must_refuse('sd_one_company', '23503', $s$
    insert into public.sales_batches (workspace_id, agent_id, step, drafter, status, decided_at)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000b2', 'first', 'claude', 'denied', now()) $s$);
  perform pg_temp.must_refuse('sd_one_company', '23503', $s$
    insert into public.sales_batches (workspace_id, approval_id, step, drafter, status, decided_at)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000b5', 'first', 'claude', 'denied', now()) $s$);
  perform pg_temp.must_refuse('sd_one_company', '23503', $s$
    insert into public.sales_drafts (workspace_id, batch_id, lead_id, subject, body)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a8', '5d000000-0000-0000-0000-0000000000b6', 's', 'b') $s$);
  perform pg_temp.must_refuse('sd_one_company', '23503', $s$
    insert into public.sales_drafts (workspace_id, batch_id, lead_id, subject, body)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000b8', '5d000000-0000-0000-0000-0000000000a7', 's', 'b') $s$);
  -- CONTROL: the same rows, all A's, are accepted.
  perform pg_temp.must_accept('sd_one_company', $s$
    insert into public.sales_batches (workspace_id, objective_id, agent_id, approval_id, step, drafter, status, decided_at)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a3',
            '5d000000-0000-0000-0000-0000000000a2', '5d000000-0000-0000-0000-0000000000a5', 'first', 'claude', 'denied', now()) $s$);
  perform pg_temp.must_accept('sd_one_company', $s$
    insert into public.sales_drafts (workspace_id, batch_id, lead_id, subject, body)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a8', '5d000000-0000-0000-0000-0000000000a7', 's', 'b') $s$);
  raise notice 'matrix(sd_one_company): ok - another company''s objective, employee, card, lead and batch are each 23503';
end $$;

-- ── sd_draft_bounds ──────────────────────────────────────────────────────

do $$
begin
  perform pg_temp.must_accept('sd_draft_bounds', format($s$
    insert into public.sales_drafts (workspace_id, batch_id, lead_id, subject, body)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a8', '5d000000-0000-0000-0000-0000000000a7', %L, %L) $s$,
    repeat('s', 120), repeat('b', 700)));
  perform pg_temp.must_refuse('sd_draft_bounds', '23514', format($s$
    insert into public.sales_drafts (workspace_id, batch_id, lead_id, subject, body)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a8', '5d000000-0000-0000-0000-0000000000a7', %L, 'b') $s$,
    repeat('s', 121)));
  perform pg_temp.must_refuse('sd_draft_bounds', '23514', format($s$
    insert into public.sales_drafts (workspace_id, batch_id, lead_id, subject, body)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a8', '5d000000-0000-0000-0000-0000000000a7', %L, 'b') $s$,
    E'one\ntwo'));
  -- Every Unicode line terminator, not only the two C0 ones: CR, VT, FF, NEL,
  -- LINE SEPARATOR and PARAGRAPH SEPARATOR each make a subject two lines on
  -- their card and in a mail client. Built with chr(), so no escape in this
  -- file decides what the database is handed.
  perform pg_temp.must_refuse('sd_draft_bounds', '23514', format($s$
    insert into public.sales_drafts (workspace_id, batch_id, lead_id, subject, body)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a8', '5d000000-0000-0000-0000-0000000000a7', %L, 'b') $s$,
    'one' || chr(cp) || 'two'))
  from unnest(array[13, 11, 12, 133, 8232, 8233]) as cp;
  -- CONTROL: the same subject with a space, and with a tab, is one line.
  perform pg_temp.must_accept('sd_draft_bounds', format($s$
    insert into public.sales_drafts (workspace_id, batch_id, lead_id, subject, body)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a8', '5d000000-0000-0000-0000-0000000000a7', %L, 'b') $s$,
    'one' || chr(cp) || 'two'))
  from unnest(array[32, 9]) as cp;
  perform pg_temp.must_refuse('sd_draft_bounds', '23514', format($s$
    insert into public.sales_drafts (workspace_id, batch_id, lead_id, subject, body)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a8', '5d000000-0000-0000-0000-0000000000a7', 's', %L) $s$,
    repeat('b', 701)));
  perform pg_temp.must_refuse('sd_draft_bounds', '23514', $s$
    insert into public.sales_drafts (workspace_id, batch_id, lead_id, subject, body)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a8', '5d000000-0000-0000-0000-0000000000a7', '', 'b') $s$);
  raise notice 'matrix(sd_draft_bounds): ok - 120 and 700 are accepted, and a space or a tab in a subject; 121, two lines by LF, CR, VT, FF, NEL, LS or PS, an empty subject and 701 are 23514';
end $$;

-- ── sd_one_draft_per_lead ────────────────────────────────────────────────

do $$
begin
  perform pg_temp.must_refuse('sd_one_draft_per_lead', '23505', $s$
    insert into public.sales_drafts (workspace_id, batch_id, lead_id, subject, body)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a8', '5d000000-0000-0000-0000-0000000000a6', 'again', 'again') $s$);
  raise notice 'matrix(sd_one_draft_per_lead): ok - a second draft for one lead in one batch is 23505';
end $$;

-- ── sd_lead_consent ──────────────────────────────────────────────────────

do $$
begin
  perform pg_temp.must_refuse('sd_lead_consent', '23502', $s$
    insert into public.sales_leads (workspace_id, email, name, why, consent_attested_by_email, consent_attested_at, source)
    values ('5d000000-0000-0000-0000-0000000000a1', 'noa@initech.example', 'Noa', 'asked', 'sda@example.com', now(), 'paste') $s$);
  perform pg_temp.must_refuse('sd_lead_consent', '23514', $s$
    insert into public.sales_leads (workspace_id, email, name, why, consent_basis, consent_attested_by_email, consent_attested_at, source)
    values ('5d000000-0000-0000-0000-0000000000a1', 'Noa@Initech.example', 'Noa', 'asked', 'opted_in', 'sda@example.com', now(), 'paste') $s$);
  perform pg_temp.must_refuse('sd_lead_consent', '23505', $s$
    insert into public.sales_leads (workspace_id, email, name, why, consent_basis, consent_attested_by_email, consent_attested_at, source)
    values ('5d000000-0000-0000-0000-0000000000a1', 'dana@acme.example', 'Dana', 'again', 'opted_in', 'sda@example.com', now(), 'paste') $s$);
  perform pg_temp.must_accept('sd_lead_consent', $s$
    insert into public.sales_leads (workspace_id, email, name, why, consent_basis, consent_attested_by_email, consent_attested_at, source)
    values ('5d000000-0000-0000-0000-0000000000a1', 'noa@initech.example', 'Noa', 'asked', 'opted_in', 'sda@example.com', now(), 'paste') $s$);
  raise notice 'matrix(sd_lead_consent): ok - no consent basis is 23502, a mixed-case address 23514, a second row for one address 23505';
end $$;

-- ── sd_browser_roles ─────────────────────────────────────────────────────
--
-- The gate's own sweep reads every RLS table as `authenticated` — but it runs
-- before this file seeds a single sales row, so for these four tables its zero
-- is an empty table, not a refusal. Asked again here, with both companies'
-- rows present: a browser role reads none of them and writes none of them.

do $$
declare
  t text;
  n bigint;
begin
  foreach t in array array['sales_offers', 'sales_leads', 'sales_batches', 'sales_drafts'] loop
    execute format('select count(*) from public.%I', t) into n;
    if n = 0 then
      raise exception 'matrix(sd_browser_roles): HARNESS: public.% is empty, so a zero read below would prove nothing', t;
    end if;
  end loop;
end $$;

create function pg_temp.browser_cannot_touch_sales(who text) returns void
language plpgsql as $f$
declare
  t text;
  n bigint;
begin
  -- The role is taken HERE, inside the function, and asked back: a matrix
  -- that ran these statements as postgres would bypass RLS and read every row.
  execute format('set role %I', who);
  if current_user <> who then
    raise exception 'matrix(sd_browser_roles): HARNESS: running as %, not %', current_user, who;
  end if;
  foreach t in array array['sales_offers', 'sales_leads', 'sales_batches', 'sales_drafts'] loop
    execute format('select count(*) from public.%I', t) into n;
    if n <> 0 then
      raise exception 'matrix(sd_browser_roles): % read % row(s) of public.%', who, n, t;
    end if;
    begin
      execute format('update public.%I set workspace_id = workspace_id', t);
      get diagnostics n = row_count;
      if n <> 0 then
        raise exception 'matrix(sd_browser_roles): % UPDATED % row(s) of public.%', who, n, t;
      end if;
    exception when insufficient_privilege then null;
    end;
    begin
      execute format('delete from public.%I', t);
      get diagnostics n = row_count;
      if n <> 0 then
        raise exception 'matrix(sd_browser_roles): % DELETED % row(s) of public.%', who, n, t;
      end if;
    exception when insufficient_privilege then null;
    end;
  end loop;
  begin
    insert into public.sales_drafts (workspace_id, batch_id, lead_id, subject, body)
    values ('5d000000-0000-0000-0000-0000000000a1', '5d000000-0000-0000-0000-0000000000a8', '5d000000-0000-0000-0000-0000000000a7', 'A short note', 'Hi.');
    raise exception 'matrix(sd_browser_roles): % WROTE a sales draft', who;
  exception when insufficient_privilege then null;
  end;
  reset role;
end $f$;

select pg_temp.browser_cannot_touch_sales('authenticated');
select pg_temp.browser_cannot_touch_sales('anon');

do $$
declare
  n bigint;
begin
  -- And the rows are still there for the role that owns them: the zeros above
  -- were refusals, and nothing a browser tried took effect.
  select count(*) into n from public.sales_drafts;
  if n <> 2 then
    raise exception 'matrix(sd_browser_roles): public.sales_drafts holds % row(s) after the browser roles, not the 2 seeded', n;
  end if;
  raise notice 'matrix(sd_browser_roles): ok - with both companies'' sales rows present, authenticated and anon read 0 rows of the four tables, change none, and cannot insert a draft (42501)';
end $$;

-- ── sd_company_deletion ──────────────────────────────────────────────────

do $$
declare
  a constant uuid := '5d000000-0000-0000-0000-0000000000a1';
  b constant uuid := '5d000000-0000-0000-0000-0000000000b1';
  t text;
  n bigint;
  b_before jsonb;
  b_after jsonb;
begin
  select jsonb_agg(x order by x::text) into b_before from (
    select to_jsonb(o) x from public.sales_offers o where workspace_id = b
    union all select to_jsonb(l) from public.sales_leads l where workspace_id = b
    union all select to_jsonb(s) from public.sales_batches s where workspace_id = b
    union all select to_jsonb(d) from public.sales_drafts d where workspace_id = b) q;
  foreach t in array array['sales_offers', 'sales_leads', 'sales_batches', 'sales_drafts'] loop
    execute format('select count(*) from public.%I where workspace_id = $1', t) into n using a;
    if n = 0 then
      raise exception 'matrix(sd_company_deletion): HARNESS: company A has no rows in public.% to delete', t;
    end if;
  end loop;
  delete from public.workspaces where id = a;
  foreach t in array array['sales_offers', 'sales_leads', 'sales_batches', 'sales_drafts'] loop
    execute format('select count(*) from public.%I where workspace_id = $1', t) into n using a;
    if n <> 0 then
      raise exception 'matrix(sd_company_deletion): % row(s) of the deleted company are still in public.%', n, t;
    end if;
  end loop;
  select jsonb_agg(x order by x::text) into b_after from (
    select to_jsonb(o) x from public.sales_offers o where workspace_id = b
    union all select to_jsonb(l) from public.sales_leads l where workspace_id = b
    union all select to_jsonb(s) from public.sales_batches s where workspace_id = b
    union all select to_jsonb(d) from public.sales_drafts d where workspace_id = b) q;
  if b_before is distinct from b_after or b_after is null then
    raise exception 'matrix(sd_company_deletion): company B''s sales rows changed when company A was deleted';
  end if;
  raise notice 'matrix(sd_company_deletion): ok - deleting a company takes its offers, leads, batches and drafts, and leaves the other company''s exactly as they were';
end $$;
