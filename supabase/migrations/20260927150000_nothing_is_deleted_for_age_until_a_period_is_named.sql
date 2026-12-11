-- NOTHING IS DELETED FOR AGE UNTIL A PERIOD IS NAMED.
--
-- Plan item E5 (docs/PLAN-TO-100-2026-09-24.md §6): "Retention periods set
-- and enforced by a job". This file is the ENFORCEMENT half only. The PERIODS
-- are a legal decision for the operator and counsel
-- (legal/DRAFT-2026-09-24-global-privacy-policy.md §5 and its questions Q2 /
-- Q3), and this migration chooses NONE of them: every category below is seeded
-- with `period = NULL`, and a NULL period deletes nothing and is recorded as
-- `not_set` in the run's audit row. Applying this file changes no row of
-- customer data. The privacy draft's sentence "We have no automatic deletion
-- after a fixed period today" stays true after it is applied, until the user sets
-- a period.
--
-- Written 2026-09-27. WRITTEN, NOT APPLIED — it reaches the hosted project
-- only when the founder runs `supabase db push`. No hosted database was
-- touched by the lane that wrote it.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- INVENTORY — every table the migrations before this one create, read from
-- supabase/migrations on 2026-09-27 (42 tables). For each: what personal or
-- customer data it holds, the column that dates a row, and whether this
-- migration makes it a retention TARGET. The test
-- supabase/test/a-retention-period-nobody-set-deletes-nothing.test.mjs
-- requires every table created up to this file to be named in this list.
-- ═══════════════════════════════════════════════════════════════════════════
--
-- TARGETS (one category each, period NULL, fixed below in
-- public.retention_targets()):
--
--   mission_steps           step titles, detail and payload — what the worker
--                           reported doing, possibly code excerpts or command
--                           output (privacy draft Q5). Dated by created_at.
--                           ONLY steps whose mission is terminal (completed,
--                           failed, refused, inconclusive); a live mission's
--                           steps are never removed for age.
--   employee_chat_messages  what the user and their teammates typed to an employee,
--                           and its replies; owner/member emails. created_at.
--   approvals               questions put to them and their answers, answerer
--                           email. Dated by answered_at, so an UNANSWERED
--                           approval (answered_at NULL) is never removed.
--                           NOTE: answered approvals are the precedent a Twin
--                           learns from; a period here shortens that memory.
--   push_subscriptions      browser push endpoint, keys, user agent — a
--                           device identifier. Dated by last_seen_at (a
--                           subscription unseen for the period).
--   environments            machine fingerprint, label, tool list of a Mac.
--                           Dated by last_seen_at; NULL never removed.
--                           agents/missions.environment_id are
--                           `on delete set null`, so removal detaches, never
--                           cascades.
--   device_pairings         Mac label, who approved it, the hashed device
--                           code. created_at. ONLY rows no longer pending.
--                           Codes nobody decided (pending, or expired with no
--                           company approved into them) are swept a day after
--                           expiry by device_pairing_start; every decided row
--                           waits for this category (20260929124500 — before
--                           it, the start sweep deleted decided rows too).
--   device_pairing_misses   the approver's identity (email) per window of
--                           wrong codes. Dated by window_start. No
--                           workspace_id and no delete anywhere in
--                           supabase/: neither company deletion nor account
--                           deletion removes it. This category is the only
--                           way it ever leaves.
--   social_publish_attempt  per-network publish results and error text.
--                           attempted_at.
--   signup_invites          an invitee's email, created_by, note.
--                           created_at. ONLY invites that can no longer be
--                           used (consumed, revoked, or past expires_at); a
--                           live invite is never removed. No workspace_id:
--                           neither company deletion nor account deletion
--                           removes it, so this category is the only way it
--                           ever leaves.
--   idempotency_keys        operational, not personal: a client key per
--                           company. created_at. Included so the table stops
--                           growing once the user chooses; harmless while NULL.
--
-- EXCLUDED — APPEND-ONLY EVIDENCE. Each carries a row-level guard that refuses
-- a direct DELETE (and TRUNCATE), and is listed in
-- stwin_guard.protected_evidence_tables() (20260918160000). A retention
-- period for any of them needs a migration that deliberately carves an
-- exemption into its guard, which is itself the decision this file will not
-- make:
--   workspace_deletions     the one row saying a company was deleted —
--                           legal proof of erasure (privacy draft Q3).
--                           deleted_at.
--   founder_rulings         decisions the founder made themselves. created_at.
--   checkout_redemptions,   money: statutory accounting records (privacy
--   license_activations,    draft Q3). redeemed_at / activated_at /
--   stripe_events           received_at.
--   session_learnings       what a mission learned — asked for by name as a
--                           retention category, and deliberately NOT one
--                           here: its guard refuses DELETE unless the mission
--                           or company is gone. created_at.
--   mission_outcomes        what a mission cost. created_at.
--   model_lane_calls        the model-spend meter. created_at.
--   twin_snapshots          the company's own history. computed_at.
--   skill_carries           which skill a mission carried. granted_at.
--   retention_runs          (created below) the record of what this job
--                           deleted — kept, or nothing proves what retention
--                           did. Append-only by privilege.
--
-- EXCLUDED — A DELETE WOULD CASCADE INTO EVIDENCE OR BE REFUSED:
--   missions                goal, title, summary, repo — customer content.
--                           Removing a mission cascades into session_learnings,
--                           skill_carries and mission_outcomes, and
--                           founder_rulings.subject_mission_id is
--                           `on delete no action`. Age-based retention for
--                           mission TEXT needs a redaction design, not a
--                           delete; OPEN for the founder. created_at.
--   verdicts                founder_rulings.subject_verdict_id is
--                           `on delete no action`. created_at.
--
-- EXCLUDED — ACCOUNT STATE, NOT HISTORY. These live exactly as long as the
-- company and leave with it through delete_workspace / account deletion
-- (E4); an age-based delete would remove something the user is still using:
--   workspaces (owner_email, member_emails; created_at), agents, repositories,
--   objectives, deliberations, policies, skills, employee_skills,
--   employee_definitions, scheduled_instructions, connections,
--   social_account (encrypted token), social_post (their published copy),
--   social_media (a row per storage object — deleting the row would orphan
--   the object; NOTE, not fixed here: deleting a company removes these rows
--   by cascade but no Storage removal exists in workspace/index.ts, so the
--   uploaded files stay in the `social-media` bucket), social_slot, fleet_streams, department_subscriptions,
--   company_maps (the latest map is current state), service_tokens (hashes,
--   expires_at).
--   github_oauth_states (A3, migration 20260927140000: a SHA-256 of the
--   OAuth `state`, the owner's email and auth user id, expires_at; no GitHub
--   token is ever stored). Bounded by construction — at most 5 open per
--   company, expired rows reused rather than deleted — and cascades with the
--   company, so it is state, not a growing history.
--
-- OUTSIDE public, NOT IN THIS FILE: auth.users (the platform's account store;
-- E4), storage objects, and platform logs (privacy draft Q6).
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE MECHANISM
-- ═══════════════════════════════════════════════════════════════════════════
--
--   · public.retention_targets() — the fixed map category -> table -> date
--     column -> scope. It is SQL written in this file, not a value anyone can
--     store: no row, argument or setting can make enforce_retention() delete
--     from a table this function does not name.
--   · public.retention_policies — one row per category, seeded from that map
--     with period NULL. service_role may SELECT it and UPDATE only `period`
--     and `updated_by` (column privilege); it may not insert, delete, or move a
--     row's target. A trigger refuses a changed target for the owner too.
--   · public.enforce_retention() — for each category: NULL period -> record
--     `not_set`, delete nothing; a row whose target disagrees with the fixed
--     map -> record `refused`, delete nothing; otherwise delete rows whose
--     date column is older than now() - period, in batches of `batch_size`,
--     at most `max_batches` batches per category per run, and record how many.
--     One row in public.retention_runs per call, always — including the run
--     that deleted nothing.
--   · A daily pg_cron job, scheduled only if pg_cron is available — the same
--     guard as 20260924100000.
--
-- A PERIOD HAS A FLOOR OF ONE DAY. That is not a choice of period. It exists
-- because `set period = '30'` parses as thirty SECONDS, and a typo should not
-- empty a table overnight.
--
-- NOT_MEASURED: lock time and duration against a populated database. All the
-- batches of one run are one transaction (one function call); the bound is on
-- rows per statement and rows per run, not on transaction length.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- HOW THE FOUNDER SETS A PERIOD (SQL editor, as postgres), one category:
--
--   update public.retention_policies
--      set period = interval '90 days', updated_by = '<their name>'
--    where category = 'employee_chat_messages';
--
-- and to switch it off again:  set period = null.
-- To see what the job has done:
--   select started_at, outcome, deleted_total, results
--     from public.retention_runs order by id desc limit 7;
-- ═══════════════════════════════════════════════════════════════════════════

-- ── THE FIXED MAP ───────────────────────────────────────────────────────────
create or replace function public.retention_targets()
returns table (category text, target_table text, date_column text, scope_sql text, holds text)
language sql
immutable
set search_path = ''
as $$
  values
    ('mission_steps', 'mission_steps', 'created_at',
     'and exists (select 1 from public.missions m where m.id = mission_steps.mission_id and m.status in (''completed'', ''failed'', ''refused'', ''inconclusive''))',
     'step title, detail and payload of a finished mission'),
    ('employee_chat_messages', 'employee_chat_messages', 'created_at',
     '',
     'chat with an employee, author emails'),
    ('approvals', 'approvals', 'answered_at',
     '',
     'answered questions and answers, answerer email; unanswered are never removed'),
    ('push_subscriptions', 'push_subscriptions', 'last_seen_at',
     '',
     'browser push endpoint, keys, user agent'),
    ('environments', 'environments', 'last_seen_at',
     '',
     'machine fingerprint, label, tools of a Mac not seen for the period'),
    ('device_pairings', 'device_pairings', 'created_at',
     'and status <> ''pending''',
     'Mac pairing requests that are no longer pending'),
    ('device_pairing_misses', 'device_pairing_misses', 'window_start',
     '',
     'wrong pairing codes counted per approver'),
    ('social_publish_attempt', 'social_publish_attempt', 'attempted_at',
     '',
     'per-network publish results and errors'),
    ('signup_invites', 'signup_invites', 'created_at',
     'and (consumed_at is not null or revoked_at is not null or (expires_at is not null and expires_at < pg_catalog.now()))',
     'invitee email of an invite that can no longer be used'),
    ('idempotency_keys', 'idempotency_keys', 'created_at',
     '',
     'client idempotency keys (operational, not personal)')
$$;

comment on function public.retention_targets() is
  'The fixed retention map: category -> table -> date column -> scope. Written in 20260927150000 and changed only by a migration. enforce_retention() deletes from no table this function does not name, and refuses a retention_policies row whose target disagrees with it.';

revoke all on function public.retention_targets() from public;
revoke all on function public.retention_targets() from anon, authenticated;
grant execute on function public.retention_targets() to service_role;

-- ── THE POLICIES ────────────────────────────────────────────────────────────
create table if not exists public.retention_policies (
  category     text primary key check (category ~ '^[a-z][a-z0-9_]{2,62}$'),
  target_table text not null,
  date_column  text not null,
  holds        text not null,
  period       interval,
  batch_size   integer not null default 1000 check (batch_size between 1 and 10000),
  max_batches  integer not null default 50 check (max_batches between 1 and 1000),
  updated_by   text check (updated_by is null or char_length(btrim(updated_by)) between 1 and 320),
  updated_at   timestamptz not null default now(),
  constraint retention_policies_period_floor
    check (period is null or period >= interval '1 day'),
  constraint retention_policies_period_is_named
    check (period is null or updated_by is not null)
);

comment on table public.retention_policies is
  'One row per retention category, seeded by 20260927150000 with period NULL. NULL means NOT SET: enforce_retention() deletes nothing for it and records not_set. The period is the founder''s and counsel''s decision; nothing in the repository chooses one.';
comment on column public.retention_policies.period is
  'How long a row is kept, measured on date_column. NULL = not set = never deleted for age. Floor one day, because ''30'' parses as thirty seconds.';

insert into public.retention_policies (category, target_table, date_column, holds)
select t.category, t.target_table, t.date_column, t.holds
  from public.retention_targets() t
on conflict (category) do nothing;

create or replace function public.retention_policies_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.category is distinct from old.category
     or new.target_table is distinct from old.target_table
     or new.date_column is distinct from old.date_column then
    raise exception 'a retention category''s target is fixed by migration (public.retention_targets()); only period and updated_by change'
      using errcode = 'restrict_violation';
  end if;
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

drop trigger if exists retention_policies_touch_trg on public.retention_policies;
create trigger retention_policies_touch_trg
  before update on public.retention_policies
  for each row execute function public.retention_policies_touch();

alter table public.retention_policies enable row level security;
revoke all on table public.retention_policies from public, anon, authenticated, service_role;
create policy retention_policies_anon_deny on public.retention_policies
  for all to anon using (false) with check (false);
create policy retention_policies_authenticated_deny on public.retention_policies
  for all to authenticated using (false) with check (false);
grant select on table public.retention_policies to service_role;
grant update (period, updated_by) on table public.retention_policies to service_role;

-- ── THE AUDIT ───────────────────────────────────────────────────────────────
create table if not exists public.retention_runs (
  id                 bigint generated always as identity primary key,
  started_at         timestamptz not null,
  finished_at        timestamptz not null default now(),
  invoked_by         text not null,
  outcome            text not null check (outcome in ('ran', 'skipped_concurrent')),
  categories_set     integer not null check (categories_set >= 0),
  categories_not_set integer not null check (categories_not_set >= 0),
  categories_refused integer not null check (categories_refused >= 0),
  categories_failed  integer not null check (categories_failed >= 0),
  deleted_total      bigint not null check (deleted_total >= 0),
  results            jsonb not null check (jsonb_typeof(results) = 'array')
);

comment on table public.retention_runs is
  'One row per enforce_retention() call, including the calls that deleted nothing. results holds, per category: target, period, cutoff, outcome (not_set | enforced | refused | error), rows deleted, batches, and whether the per-run cap was reached. Append-only by privilege: service_role may only read it.';

alter table public.retention_runs enable row level security;
revoke all on table public.retention_runs from public, anon, authenticated, service_role;
create policy retention_runs_anon_deny on public.retention_runs
  for all to anon using (false) with check (false);
create policy retention_runs_authenticated_deny on public.retention_runs
  for all to authenticated using (false) with check (false);
grant select on table public.retention_runs to service_role;

-- ── THE JOB ─────────────────────────────────────────────────────────────────
create or replace function public.enforce_retention()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  p          record;
  t          record;
  v_started  timestamptz := pg_catalog.clock_timestamp();
  v_results  jsonb := '[]'::jsonb;
  v_entry    jsonb;
  v_cutoff   timestamptz;
  v_sql      text;
  v_batch    bigint;
  v_deleted  bigint;
  v_batches  integer;
  v_total    bigint := 0;
  n_set      integer := 0;
  n_not_set  integer := 0;
  n_refused  integer := 0;
  n_failed   integer := 0;
  v_run      jsonb;
begin
  -- One run at a time. A second concurrent call deletes nothing and says so.
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('sessiontwin.enforce_retention')) then
    insert into public.retention_runs
      (started_at, invoked_by, outcome, categories_set, categories_not_set,
       categories_refused, categories_failed, deleted_total, results)
    values (v_started, session_user, 'skipped_concurrent', 0, 0, 0, 0, 0, '[]'::jsonb);
    return pg_catalog.jsonb_build_object('outcome', 'skipped_concurrent', 'deleted_total', 0);
  end if;

  for p in
    select * from public.retention_policies order by category for update
  loop
    -- NOT SET: the whole point of this file. Nothing is deleted, and the run
    -- says so rather than staying silent.
    if p.period is null then
      n_not_set := n_not_set + 1;
      v_results := v_results || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'category', p.category, 'target_table', p.target_table, 'date_column', p.date_column,
        'period', null, 'outcome', 'not_set', 'deleted', 0));
      continue;
    end if;

    -- The target comes from the fixed map, never from the row. A row the map
    -- does not know, or whose target disagrees with it, deletes nothing.
    select * into t from public.retention_targets() rt where rt.category = p.category;
    if not found
       or t.target_table is distinct from p.target_table
       or t.date_column is distinct from p.date_column then
      n_refused := n_refused + 1;
      v_results := v_results || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'category', p.category, 'target_table', p.target_table, 'date_column', p.date_column,
        'period', p.period::text, 'outcome', 'refused', 'deleted', 0,
        'reason', 'the row''s target is not the one public.retention_targets() fixes for this category'));
      continue;
    end if;

    n_set := n_set + 1;
    v_cutoff := pg_catalog.now() - p.period;
    v_sql := pg_catalog.format(
      'delete from public.%1$I where ctid = any (array('
      || 'select ctid from public.%1$I where %2$I < $1 %3$s limit $2 for update skip locked))',
      t.target_table, t.date_column, t.scope_sql);
    v_deleted := 0;
    v_batches := 0;
    v_batch := 0;

    begin
      loop
        execute v_sql using v_cutoff, p.batch_size;
        get diagnostics v_batch = row_count;
        v_deleted := v_deleted + v_batch;
        v_batches := v_batches + 1;
        exit when v_batch < p.batch_size or v_batches >= p.max_batches;
      end loop;
      v_entry := pg_catalog.jsonb_build_object(
        'category', p.category, 'target_table', t.target_table, 'date_column', t.date_column,
        'period', p.period::text, 'cutoff', v_cutoff, 'outcome', 'enforced',
        'deleted', v_deleted, 'batches', v_batches, 'batch_size', p.batch_size,
        'capped', (v_batch = p.batch_size and v_batches >= p.max_batches));
      v_total := v_total + v_deleted;
    exception when others then
      -- The category's deletes roll back to this block; the other categories
      -- still run, and the failure is written down, not swallowed.
      n_failed := n_failed + 1;
      v_entry := pg_catalog.jsonb_build_object(
        'category', p.category, 'target_table', t.target_table, 'date_column', t.date_column,
        'period', p.period::text, 'cutoff', v_cutoff, 'outcome', 'error', 'deleted', 0,
        'sqlstate', sqlstate, 'error', sqlerrm);
    end;
    v_results := v_results || pg_catalog.jsonb_build_array(v_entry);
  end loop;

  insert into public.retention_runs
    (started_at, invoked_by, outcome, categories_set, categories_not_set,
     categories_refused, categories_failed, deleted_total, results)
  values (v_started, session_user, 'ran', n_set, n_not_set, n_refused, n_failed, v_total, v_results);

  v_run := pg_catalog.jsonb_build_object(
    'outcome', 'ran', 'deleted_total', v_total,
    'categories_set', n_set, 'categories_not_set', n_not_set,
    'categories_refused', n_refused, 'categories_failed', n_failed,
    'results', v_results);
  return v_run;
end;
$$;

comment on function public.enforce_retention() is
  'Deletes, per retention category whose period is set, rows older than now() - period from the table public.retention_targets() fixes for it — in batches of batch_size, at most max_batches per category per run. A NULL period deletes nothing and is recorded as not_set. Writes exactly one public.retention_runs row per call. Scheduled daily by pg_cron when available (sessiontwin-retention).';

revoke all on function public.enforce_retention() from public;
revoke all on function public.enforce_retention() from anon, authenticated;
grant execute on function public.enforce_retention() to service_role;

-- ── THE SCHEDULE — only where pg_cron exists (the guard of 20260924100000) ──
-- No pg_net: the job is SQL inside the database, not an HTTP call. 03:17 UTC
-- daily, off the hour. TO DISARM: select cron.unschedule('sessiontwin-retention');
do $$
declare
  has_cron boolean;
begin
  select exists (select 1 from pg_available_extensions where name = 'pg_cron') into has_cron;
  if not has_cron then
    raise notice 'enforce_retention: NOT SCHEDULED — pg_cron available: %.', has_cron;
    return;
  end if;
  execute 'create extension if not exists pg_cron';
  if exists (select 1 from cron.job where jobname = 'sessiontwin-retention') then
    perform cron.unschedule('sessiontwin-retention');
  end if;
  perform cron.schedule(
    'sessiontwin-retention',
    '17 3 * * *',
    'select public.enforce_retention()'
  );
  raise notice 'enforce_retention: SCHEDULED as sessiontwin-retention (daily 03:17 UTC). Every category is NOT SET, so it deletes nothing until a period is set.';
end;
$$;
