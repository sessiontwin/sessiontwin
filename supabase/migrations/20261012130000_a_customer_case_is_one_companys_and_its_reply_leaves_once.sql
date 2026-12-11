-- A CUSTOMER CASE IS ONE COMPANY'S, AND ITS REPLY LEAVES ONCE.
--
-- Stage 1 of docs/loop/COMPANY-OS-PLAN.md: a customer writes, a case opens,
-- the support employee drafts a reply, the draft is checked against honest
-- rules, the founder approves it in Needs You, the reply is sent through a
-- connector, and the case closes with a verdict. The five `case_*` workspace
-- actions that do this (supabase/functions/_shared/support-cases-edge.ts) are
-- on main, and until this file every one of them answered 503
-- `cases_not_deployed` on a real plane, because the relations they write did
-- not exist. `os/brief` reads `customer_cases` too, and omits `cases` while
-- the relation is missing.
--
-- Three tenant tables:
--
--   customer_cases  the case: who wrote, about what, and whether it is open
--                   or closed.
--   case_drafts     a reply the support employee (or the founder) drafted,
--                   the honest-rules verdict on it, and where it is on the
--                   way out.
--   case_messages   what was actually said on the case, inbound and
--                   outbound. An outbound row is the record of a send.
--
-- THE VOCABULARY IS THE HANDLER'S AND THE PANEL'S, AND NOTHING ELSE. Every word
-- below is one support-cases-edge.ts writes, and the Cases door renders the
-- draft words through `replyStageFor` (src/lib/support-cases-api.js):
--
--   customer_cases.channel      'email' | 'form' | 'internal'   (CHANNELS)
--   customer_cases.status       'open' | 'closed'
--   customer_cases.verdict      'PASS' | 'FAIL' | 'UNVERIFIED'  (CASE_VERDICTS),
--                               null exactly while the case is open
--   case_drafts.check_verdict   'PASS' | 'FAIL' | 'UNVERIFIED'
--   case_drafts.status          'refused' | 'awaiting_approval' | 'denied' |
--                               'sending' | 'sent' | 'send_failed' (DRAFT_STATUSES)
--
-- Which verdict a closed case gets is the close handler's to decide from the
-- record; this file holds only the words. UNVERIFIED is the §38 word for a
-- record that cannot say whether the reply did its job (a send whose outcome
-- is not known), never a softer FAIL. A draft is `denied` when the founder
-- declined it in Needs You: it leaves the live set, and the case may be
-- drafted again.
--
-- THE LENGTHS ARE THE HANDLER'S. external_id 300, customer_email 3 to 320,
-- customer_name 200, subject 300, an inbound body 8000, a reply body 700
-- (REPLY_BODY_MAX), verdict_reason and send_error 500, close_note 2000, an
-- author 320: each is the limit support-cases-edge.ts checks or slices to
-- before it writes, so a row the handler accepts is a row the table holds.
-- `check_findings` is the one the handler does not count: it slices each
-- finding (rule 40, excerpt 300, why 300) but not how many there are, so the
-- table's ceiling is 64 KiB of JSON rather than a number a long refusal could
-- pass and turn into a 500.
--
-- CLOSED, IF AND ONLY IF. `customer_cases_closed_iff_verdict` and
-- `customer_cases_closed_iff_closed_at` are two equalities, not one: a single
-- `(status = 'closed') = (verdict is not null and closed_at is not null)`
-- accepted an open case carrying a verdict and no close time (verifier,
-- 2026-10-11). An open case carries neither, and a closed one both. The
-- close handler's own re-open writes verdict and closed_at back to null with
-- the status, so it stays inside both.
--
-- ONE COMPANY, BY CONSTRUCTION. A draft and a message name their case by
-- `(case_id, workspace_id)` against `unique (id, workspace_id)` on the case
-- (the `employee_skills_skill_in_same_workspace` shape), and an outbound
-- message names its draft by `(draft_id, case_id, workspace_id)` against
-- `case_drafts_id_case_workspace_key`. A row that pointed at another company's
-- case or draft would have to carry that company's workspace_id too, and then
-- it is that company's row; a message on case c1 cannot name c3's draft.
--
-- ONE key from case_messages to case_drafts, not two. `(draft_id,
-- workspace_id)` is implied by the three-column key, and a second key between
-- the same pair would make every PostgREST embed across it ambiguous (300
-- PGRST201; supabase/test/an-embed-with-two-foreign-keys-names-the-one-it-
-- means.test.mjs went red on exactly that, 2026-10-11).
-- `case_drafts_id_workspace_key` stays: it is the landing place for any later
-- child that needs only the company.
--
-- A SEND RECORD OUTLIVES NO DRAFT, AND NO DRAFT IS DELETED FROM UNDER ONE. The
-- message-to-draft key is plain NO ACTION, not cascade: deleting a draft that
-- was sent is refused (23503) while its outbound row exists, so the record of
-- what left the company cannot vanish with the draft. Deleting the company
-- still removes both in one statement, because the `workspaces` cascade takes
-- the message and the draft together and a NO ACTION key is checked at the
-- end of that statement, when neither row is left.
--
-- ONE SEND, BY CONSTRUCTION. `case_messages_one_outbound_per_draft` is a unique
-- index on `draft_id` where `direction = 'outbound'`: a second outbound row for
-- the same draft is 23505, whatever the handler believes. A case holds at most
-- one live draft (`case_drafts_one_live_per_case`: `awaiting_approval` or
-- `sending`), and the draft handler reads that 23505 as 409 `draft_pending`. A
-- draft whose check did not PASS is `refused` and nothing else, and a refused
-- draft is the only kind that did not PASS. `customer_cases_workspace_external_uidx`
-- is unique on `(workspace_id, external_id)` where an external id is given:
-- intake reads that 23505 as a message already opened, never a second case.
--
-- NOR ANOTHER COMPANY'S EMPLOYEE OR APPROVAL. The agent who drafted a reply is
-- named by `(drafted_by_agent_id, workspace_id)` against
-- `agents_id_workspace_uidx` (20260901120000), and the approval by
-- `(approval_id, workspace_id)` against `approvals_id_workspace_uidx`, which
-- this file adds (`id` is the primary key, so it can refuse no existing row).
-- Both are `on delete set null (<the one column>)` (PostgreSQL 15+;
-- config.toml pins 15): a plain `set null` would null `workspace_id` too, and
-- that column is NOT NULL.
--
-- A TEMPLATE REPLY KEEPS ITS AUTHOR. `case_drafts_template_names_its_agent`
-- and the agent key's `set null` meet on one row kind: deleting an agent that
-- drafted a template reply is refused (23514), not silently orphaned. Deleting
-- the whole company is not refused: the cascade removes the drafts with it.
--
-- FAIL CLOSED. Row level security on all three, and exactly two deny-all
-- policies on each, the shape of 20260813020000_approvals.sql. The Edge
-- functions hold the service role; the browser roles read nothing and write
-- nothing.
--
-- CASCADE INDEXES. Every foreign key into a table on the `workspaces` cascade
-- path has an index led by its first column, as
-- `scripts/migrations-apply-check.sh` requires: plain indexes on the NOT NULL
-- keys, `where <col> is not null` on the nullable ones. The outbound unique
-- index's predicate is `direction = 'outbound'`, which the sweep does not
-- accept as implied by `draft_id = $1`, so `case_messages.draft_id` gets its
-- own `where draft_id is not null` index as well.
--
-- MEASURED, 2026-10-12, on a local PostgreSQL 16 cluster: the five handlers
-- have been on sessiontwin main since 75b659b, and every column and CHECK here
-- was read against what support-cases-edge.ts writes. `scripts/migrations-
-- apply-check.sh` applies every migration and its sweeps pass with this one
-- in. supabase/test/a-customer-case-is-one-companys-on-a-real-cluster.test.mjs
-- then runs supabase/test/db-matrices/customer-cases.sql on that same cluster,
-- after every later migration: it asks the CATALOG for the RLS flag, the six
-- policies, the owner, the unique indexes and their predicates, every named
-- constraint, and every column with its type and NOT NULL, and it asks for
-- each refusal by SQLSTATE. A later migration that drops, re-owns, re-types
-- or un-NOT-NULLs anything named there turns that test red — an executed
-- check, not a scan of migration text. It does not hold against a later
-- trigger, rule or column default except where a behaviour row happens to
-- exercise it, nor against grants to roles other than anon and authenticated.
-- NOT MEASURED: the hosted plane. No migration reaches it until the founder
-- runs `supabase db push`, and nothing here was pushed. Any timing: the
-- gate's cluster is fixture-sized. `create index` and not `concurrently`:
-- the runner applies each file whole (20260918091000).

create table if not exists public.customer_cases (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  channel text not null default 'email'
    constraint customer_cases_channel_check check (channel in ('email', 'form', 'internal')),
  external_id text
    constraint customer_cases_external_id_length check (external_id is null or char_length(external_id) between 1 and 300),
  customer_email text not null
    constraint customer_cases_customer_email_check
    check (char_length(customer_email) between 3 and 320 and position('@' in customer_email) > 1),
  customer_name text
    constraint customer_cases_customer_name_length check (customer_name is null or char_length(customer_name) <= 200),
  subject text not null
    constraint customer_cases_subject_length check (char_length(subject) between 1 and 300),
  status text not null default 'open'
    constraint customer_cases_status_check check (status in ('open', 'closed')),
  verdict text
    constraint customer_cases_verdict_check check (verdict in ('PASS', 'FAIL', 'UNVERIFIED')),
  verdict_reason text
    constraint customer_cases_verdict_reason_length check (verdict_reason is null or char_length(verdict_reason) <= 500),
  close_note text
    constraint customer_cases_close_note_length check (close_note is null or char_length(close_note) <= 2000),
  closed_by_email text
    constraint customer_cases_closed_by_email_length check (closed_by_email is null or char_length(closed_by_email) <= 320),
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customer_cases_closed_iff_verdict
    check ((status = 'closed') = (verdict is not null)),
  constraint customer_cases_closed_iff_closed_at
    check ((status = 'closed') = (closed_at is not null)),
  constraint customer_cases_id_workspace_key unique (id, workspace_id)
);

create index if not exists customer_cases_workspace_created_idx
  on public.customer_cases (workspace_id, created_at desc);

create unique index if not exists customer_cases_workspace_external_uidx
  on public.customer_cases (workspace_id, external_id)
  where external_id is not null;

alter table public.customer_cases enable row level security;

drop policy if exists customer_cases_anon_deny on public.customer_cases;
drop policy if exists customer_cases_authenticated_deny on public.customer_cases;
create policy customer_cases_anon_deny on public.customer_cases for all to anon using (false) with check (false);
create policy customer_cases_authenticated_deny on public.customer_cases for all to authenticated using (false) with check (false);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.agents'::regclass
      and conname = 'agents_id_workspace_uidx'
  ) then
    alter table public.agents
      add constraint agents_id_workspace_uidx unique (id, workspace_id);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.approvals'::regclass
      and conname = 'approvals_id_workspace_uidx'
  ) then
    alter table public.approvals
      add constraint approvals_id_workspace_uidx unique (id, workspace_id);
  end if;
end $$;

create table if not exists public.case_drafts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  case_id uuid not null,
  drafted_by_agent_id uuid,
  draft_source text not null
    constraint case_drafts_draft_source_check check (draft_source in ('template', 'founder')),
  body text not null
    constraint case_drafts_body_length check (char_length(body) between 1 and 700),
  body_sha256 text not null
    constraint case_drafts_body_sha256_check check (body_sha256 ~ '^[0-9a-f]{64}$'),
  check_verdict text not null
    constraint case_drafts_check_verdict_check check (check_verdict in ('PASS', 'FAIL', 'UNVERIFIED')),
  check_findings jsonb not null default '[]'::jsonb
    constraint case_drafts_check_findings_size check (octet_length(check_findings::text) <= 65536),
  status text not null,
  approval_id uuid,
  external_id text
    constraint case_drafts_external_id_length check (external_id is null or char_length(external_id) <= 300),
  sent_at timestamptz,
  send_error text
    constraint case_drafts_send_error_length check (send_error is null or char_length(send_error) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint case_drafts_status_check
    check (status in ('refused', 'awaiting_approval', 'denied', 'sending', 'sent', 'send_failed')),
  constraint case_drafts_case_in_same_workspace
    foreign key (case_id, workspace_id)
    references public.customer_cases (id, workspace_id) on delete cascade,
  constraint case_drafts_agent_in_same_workspace
    foreign key (drafted_by_agent_id, workspace_id)
    references public.agents (id, workspace_id) on delete set null (drafted_by_agent_id),
  constraint case_drafts_approval_in_same_workspace
    foreign key (approval_id, workspace_id)
    references public.approvals (id, workspace_id) on delete set null (approval_id),
  constraint case_drafts_template_names_its_agent
    check (draft_source <> 'template' or drafted_by_agent_id is not null),
  constraint case_drafts_refused_iff_check_failed
    check ((check_verdict = 'PASS') = (status <> 'refused')),
  constraint case_drafts_id_workspace_key unique (id, workspace_id),
  constraint case_drafts_id_case_workspace_key unique (id, case_id, workspace_id)
);

create unique index if not exists case_drafts_one_live_per_case
  on public.case_drafts (case_id)
  where status in ('awaiting_approval', 'sending');

create index if not exists case_drafts_workspace_case_created_idx
  on public.case_drafts (workspace_id, case_id, created_at desc);

create index if not exists case_drafts_case_fk_idx
  on public.case_drafts (case_id);

create index if not exists case_drafts_approval_fk_idx
  on public.case_drafts (approval_id) where approval_id is not null;

create index if not exists case_drafts_agent_fk_idx
  on public.case_drafts (drafted_by_agent_id) where drafted_by_agent_id is not null;

alter table public.case_drafts enable row level security;

drop policy if exists case_drafts_anon_deny on public.case_drafts;
drop policy if exists case_drafts_authenticated_deny on public.case_drafts;
create policy case_drafts_anon_deny on public.case_drafts for all to anon using (false) with check (false);
create policy case_drafts_authenticated_deny on public.case_drafts for all to authenticated using (false) with check (false);

create table if not exists public.case_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  case_id uuid not null,
  direction text not null
    constraint case_messages_direction_check check (direction in ('inbound', 'outbound')),
  author text not null
    constraint case_messages_author_length check (char_length(author) between 1 and 320),
  body text not null
    constraint case_messages_body_length check (char_length(body) between 1 and 8000),
  external_id text
    constraint case_messages_external_id_length check (external_id is null or char_length(external_id) <= 300),
  draft_id uuid,
  created_at timestamptz not null default now(),
  constraint case_messages_case_in_same_workspace
    foreign key (case_id, workspace_id)
    references public.customer_cases (id, workspace_id) on delete cascade,
  constraint case_messages_draft_on_same_case_and_workspace
    foreign key (draft_id, case_id, workspace_id)
    references public.case_drafts (id, case_id, workspace_id),
  constraint case_messages_outbound_iff_draft
    check ((direction = 'outbound') = (draft_id is not null))
);

create unique index if not exists case_messages_one_outbound_per_draft
  on public.case_messages (draft_id)
  where direction = 'outbound';

create index if not exists case_messages_draft_fk_idx
  on public.case_messages (draft_id) where draft_id is not null;

create index if not exists case_messages_workspace_case_created_idx
  on public.case_messages (workspace_id, case_id, created_at);

create index if not exists case_messages_case_fk_idx
  on public.case_messages (case_id);

alter table public.case_messages enable row level security;

drop policy if exists case_messages_anon_deny on public.case_messages;
drop policy if exists case_messages_authenticated_deny on public.case_messages;
create policy case_messages_anon_deny on public.case_messages for all to anon using (false) with check (false);
create policy case_messages_authenticated_deny on public.case_messages for all to authenticated using (false) with check (false);
