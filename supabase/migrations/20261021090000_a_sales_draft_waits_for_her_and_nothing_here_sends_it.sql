-- A SALES DRAFT WAITS FOR THEM, AND NOTHING HERE SENDS IT.
--
-- The worker half of the Sales drafter is on morning main (7b4544d): on every
-- idle minute it posts `sales_draft_work` to the workspace function, drafts one
-- email per lead it is handed with their own Claude, and posts the drafts back
-- with `sales_draft_submit` (morning lib/sales-draft-tick.js:147, :181). No
-- plane answered either action, so every call was HTTP 400 `unknown action`
-- (SESSIONTWIN_AUDIT-v2-2026-10-20, "Sales plane half NOT IMPLEMENTED"). The
-- two actions are now in supabase/functions/_shared/sales-draft-edge.ts. This
-- file is what they read and write, and nothing more:
--
--   sales_offers    what the user sells, its price and payment link, and the name
--                   and company the user signs with. One per company. Read only:
--                   no action on this plane writes it yet.
--   sales_leads     the people the user may write to, each with WHY this person,
--                   and their attestation of the consent basis. Read only: no
--                   action on this plane writes it yet.
--   sales_batches   one Needs You card per batch, and where their answer left it.
--   sales_drafts    the email the Sales employee proposed for one lead.
--
-- NOTHING IS SENT. There is no send record, no transport and no Gmail here,
-- and no column for any of them. A draft the user approves stays `approved`: the
-- card says so in its own words, so them yes is never read as "it went".
--
-- THE WORDS ARE THE HANDLER'S, AND NOTHING ELSE (sales-draft-edge.ts):
--
--   sales_batches.status   'awaiting_approval' | 'approved' | 'denied' | 'withdrawn'
--                          approved   their own yes (`answered_by = 'human'`)
--                          denied     their own no
--                          withdrawn  the card was answered by something that
--                                     is not them, or is gone: nothing on it
--                                     stands, and its lead may be drafted again
--   sales_batches.step     'first' — this plane hands out first emails only; a
--                          follow-up needs a sent first email, and nothing here
--                          sends one
--   sales_batches.drafter  'claude' | 'script'   (morning's two drafters)
--
-- `decided_at` is set exactly when a batch leaves `awaiting_approval`
-- (`sales_batches_decided_iff_not_awaiting`): the handler reads it for the
-- week a lead the user said no to waits before it is drafted again.
--
-- THE LENGTHS ARE THE HANDLER'S AND THE WORKER'S. A subject is one line of at
-- most 120 characters and a body at most 700 — morning lib/sales-draft.js
-- SUBJECT_MAX and BODY_MAX, and SALES_SUBJECT_MAX / SALES_BODY_MAX in
-- sales-draft-check.ts. "One line" is every Unicode line terminator, not only
-- CR and LF: VT, FF, NEL (U+0085), LINE SEPARATOR (U+2028) and PARAGRAPH
-- SEPARATOR (U+2029) break a subject on their card and in a mail client too —
-- SALES_SUBJECT_LINE_BREAK in sales-draft-check.ts and morning's parseDrafts.
-- The escapes are the regex engine's (ARE), read in this UTF8 database. The offer and lead lengths are the ones
-- rev/sales-w1-w1-sales-schema (ef1abd2) chose for the same columns.
--
-- ONE CARD AT A TIME, BY CONSTRUCTION. `sales_batches_one_awaiting_per_workspace`
-- is a unique index on `workspace_id` where `status = 'awaiting_approval'`: two
-- submits that both read "nothing waiting" cannot both raise a card — the
-- second insert is 23505, which the handler reads as 409
-- `batch_awaiting_approval` and takes its own card back. A card names at most
-- one batch (`sales_batches_one_card_per_approval`), and a batch holds at most
-- one draft per lead (`sales_drafts_batch_lead_key`).
--
-- ONE COMPANY, BY CONSTRUCTION. A batch names its objective, its employee and
-- its card by `(id, workspace_id)`; a draft names its batch and its lead the
-- same way. A row that pointed at another company's objective, employee,
-- card, batch or lead would have to carry that company's workspace_id, and
-- then it is that company's row. `objectives_id_workspace_uidx` is added here
-- when it is missing (`id` is the primary key, so it refuses no existing
-- row); `agents_id_workspace_uidx` and `approvals_id_workspace_uidx` already
-- exist (20260901120000, 20261012130000) and are asserted the same way. The
-- nullable keys are `on delete set null (<the one column>)` (PostgreSQL 15+):
-- a plain `set null` would null `workspace_id` too, and it is NOT NULL.
--
-- FAIL CLOSED. Row level security on all four, and exactly two deny-all
-- policies on each, the shape of 20260813020000_approvals.sql. The Edge
-- functions hold the service role; the browser roles read and write nothing.
--
-- CASCADE INDEXES. Every foreign key into a table on the `workspaces` cascade
-- path has an index led by its first column, as
-- `scripts/migrations-apply-check.sh` requires.
--
-- FOR WHOEVER LANDS THE REST OF SALES. rev/sales-w1-w1-sales-schema (ef1abd2,
-- verifier FAIL, not on main) creates relations with these same four names,
-- with more columns (lead status, follow-up days, send cap, Gmail ids, a
-- check verdict per draft), under `create table if not exists`. Applied after
-- this file it would skip all four tables SILENTLY and leave its columns
-- missing: it has to be rewritten as `alter table … add column` against this
-- file, never landed as it is.
--
-- MEASURED, 2026-10-20, on a local PostgreSQL 16 cluster:
-- `scripts/migrations-apply-check.sh` applies every migration with this one in
-- and its sweeps pass; supabase/test/a-sales-draft-is-one-companys-on-a-real-
-- cluster.test.mjs then runs supabase/test/db-matrices/sales-drafts.sql there
-- and asks for each refusal above by SQLSTATE. The two handlers were driven end
-- to end against the fake plane with morning's own payloads
-- (supabase/test/the-sales-drafter-has-a-plane-to-talk-to.test.mjs).
-- NOT MEASURED: the hosted plane. No migration reaches it until the founder
-- runs `supabase db push`, and nothing here was pushed.

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.objectives'::regclass
      and conname = 'objectives_id_workspace_uidx'
  ) then
    alter table public.objectives
      add constraint objectives_id_workspace_uidx unique (id, workspace_id);
  end if;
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

-- ── sales_offers: what the user sells. One per company. ────────────────────────

create table if not exists public.sales_offers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  title text not null
    constraint sales_offers_title_length check (char_length(title) between 1 and 200),
  description text not null
    constraint sales_offers_description_length check (char_length(description) between 1 and 2000),
  price_cents bigint not null
    constraint sales_offers_price_cents_positive check (price_cents > 0),
  currency text not null
    constraint sales_offers_currency_check check (currency ~ '^[A-Z]{3}$'),
  payment_url text not null
    constraint sales_offers_payment_url_check
    check (payment_url ~ '^https://' and char_length(payment_url) <= 2048),
  sender_name text not null
    constraint sales_offers_sender_name_length check (char_length(sender_name) between 1 and 200),
  sender_company text not null
    constraint sales_offers_sender_company_length check (char_length(sender_company) between 1 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sales_offers_workspace_key unique (workspace_id)
);

alter table public.sales_offers enable row level security;

drop policy if exists sales_offers_anon_deny on public.sales_offers;
drop policy if exists sales_offers_authenticated_deny on public.sales_offers;
create policy sales_offers_anon_deny on public.sales_offers for all to anon using (false) with check (false);
create policy sales_offers_authenticated_deny on public.sales_offers for all to authenticated using (false) with check (false);

-- ── sales_leads: who the user may write to, why, and their consent attestation ───
--
-- CONSENT IS A COLUMN, NOT A SENTENCE (the rule rev/sales-w1-w1-sales-schema
-- set for this table). A lead row cannot exist without `consent_basis`, who
-- attested it and when — all three NOT NULL, none with a default.
-- Addresses are lower-case, so `unique (workspace_id, email)` deduplicates by
-- plain equality. The address never leaves the plane in a drafter's work.

create table if not exists public.sales_leads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  email text not null
    constraint sales_leads_email_check
    check (email = lower(email) and char_length(email) between 3 and 320 and position('@' in email) > 1),
  name text not null
    constraint sales_leads_name_length check (char_length(name) between 1 and 200),
  company text
    constraint sales_leads_company_length check (company is null or char_length(company) <= 200),
  why text not null
    constraint sales_leads_why_length check (char_length(why) between 1 and 1000),
  consent_basis text not null
    constraint sales_leads_consent_basis_check check (consent_basis in ('existing_relationship', 'opted_in')),
  consent_attested_by_email text not null
    constraint sales_leads_consent_attested_by_email_length
    check (char_length(consent_attested_by_email) between 3 and 320),
  consent_attested_at timestamptz not null,
  source text not null
    constraint sales_leads_source_check check (source in ('paste', 'csv')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sales_leads_workspace_email_key unique (workspace_id, email),
  constraint sales_leads_id_workspace_key unique (id, workspace_id)
);

create index if not exists sales_leads_workspace_created_idx
  on public.sales_leads (workspace_id, created_at);

alter table public.sales_leads enable row level security;

drop policy if exists sales_leads_anon_deny on public.sales_leads;
drop policy if exists sales_leads_authenticated_deny on public.sales_leads;
create policy sales_leads_anon_deny on public.sales_leads for all to anon using (false) with check (false);
create policy sales_leads_authenticated_deny on public.sales_leads for all to authenticated using (false) with check (false);

-- ── sales_batches: one card in Needs You, and where their answer left it ────

create table if not exists public.sales_batches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  objective_id uuid,
  agent_id uuid,
  approval_id uuid,
  step text not null
    constraint sales_batches_step_check check (step = 'first'),
  drafter text not null
    constraint sales_batches_drafter_check check (drafter in ('claude', 'script')),
  status text not null default 'awaiting_approval'
    constraint sales_batches_status_check
    check (status in ('awaiting_approval', 'approved', 'denied', 'withdrawn')),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sales_batches_decided_iff_not_awaiting
    check ((status = 'awaiting_approval') = (decided_at is null)),
  constraint sales_batches_objective_in_same_workspace
    foreign key (objective_id, workspace_id)
    references public.objectives (id, workspace_id) on delete set null (objective_id),
  constraint sales_batches_agent_in_same_workspace
    foreign key (agent_id, workspace_id)
    references public.agents (id, workspace_id) on delete set null (agent_id),
  constraint sales_batches_approval_in_same_workspace
    foreign key (approval_id, workspace_id)
    references public.approvals (id, workspace_id) on delete set null (approval_id),
  constraint sales_batches_id_workspace_key unique (id, workspace_id)
);

create unique index if not exists sales_batches_one_awaiting_per_workspace
  on public.sales_batches (workspace_id)
  where status = 'awaiting_approval';

create unique index if not exists sales_batches_one_card_per_approval
  on public.sales_batches (approval_id)
  where approval_id is not null;

create index if not exists sales_batches_workspace_created_idx
  on public.sales_batches (workspace_id, created_at desc);

create index if not exists sales_batches_objective_fk_idx
  on public.sales_batches (objective_id) where objective_id is not null;

create index if not exists sales_batches_agent_fk_idx
  on public.sales_batches (agent_id) where agent_id is not null;

alter table public.sales_batches enable row level security;

drop policy if exists sales_batches_anon_deny on public.sales_batches;
drop policy if exists sales_batches_authenticated_deny on public.sales_batches;
create policy sales_batches_anon_deny on public.sales_batches for all to anon using (false) with check (false);
create policy sales_batches_authenticated_deny on public.sales_batches for all to authenticated using (false) with check (false);

-- ── sales_drafts: the email proposed for one lead ─────────────────────────
--
-- Only a draft the plane's check passed is stored (a refused one is named in
-- the reply to the worker and kept nowhere), so there is no verdict column to
-- disagree with the batch it sits in.

create table if not exists public.sales_drafts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  batch_id uuid not null,
  lead_id uuid not null,
  subject text not null
    constraint sales_drafts_subject_check
    check (char_length(subject) between 1 and 120 and subject !~ '[\n\v\f\r\u0085\u2028\u2029]'),
  body text not null
    constraint sales_drafts_body_length check (char_length(body) between 1 and 700),
  created_at timestamptz not null default now(),
  constraint sales_drafts_batch_in_same_workspace
    foreign key (batch_id, workspace_id)
    references public.sales_batches (id, workspace_id) on delete cascade,
  constraint sales_drafts_lead_in_same_workspace
    foreign key (lead_id, workspace_id)
    references public.sales_leads (id, workspace_id) on delete cascade,
  constraint sales_drafts_batch_lead_key unique (batch_id, lead_id)
);

create index if not exists sales_drafts_lead_fk_idx
  on public.sales_drafts (lead_id);

create index if not exists sales_drafts_workspace_created_idx
  on public.sales_drafts (workspace_id, created_at desc);

alter table public.sales_drafts enable row level security;

drop policy if exists sales_drafts_anon_deny on public.sales_drafts;
drop policy if exists sales_drafts_authenticated_deny on public.sales_drafts;
create policy sales_drafts_anon_deny on public.sales_drafts for all to anon using (false) with check (false);
create policy sales_drafts_authenticated_deny on public.sales_drafts for all to authenticated using (false) with check (false);
