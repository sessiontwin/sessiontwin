-- 2026-09-06 · A company that cannot say what changed is not a Twin.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHAT THIS TABLE IS, AND WHAT IT IS NOT
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Every "Twin" in this repository before today was a PRECEDENT LOOKUP over
-- decisions — `stwin/src/twin.js` for effect approvals, `_shared/twin-edge.ts`
-- for approval questions, `src/lib/twin.js` recomputing the second on the
-- client. All three answer "have we been asked this before". None of them can
-- answer "what is this company, and what changed since I last looked", and the
-- founder's brief could not either: `os-brief-edge.ts` composes an answer from
-- capped row windows on every request and stores nothing, so two consecutive
-- briefs cannot be compared and no follow-up can ever be triggered by a change.
--
-- This table is the missing half. One row is a DERIVED, DETERMINISTIC fold of
-- the ledgers that already exist (missions, verdicts, objectives, approvals,
-- agents, repositories, company_maps) into one company-level state, plus the
-- deltas between it and the previous row.
--
-- IT IS NOT A NEW SOURCE OF TRUTH. §40 forbids parallel versions of existing
-- systems, and a snapshot that could disagree with the rows it was folded from
-- would be exactly that. Two properties keep it honest:
--
--   · REPLAYABLE. `foldCompany(rows)` is pure. Delete every row in this table
--     and the same inputs rebuild the same states with the same digests. The
--     table is a cache of a function, not a record of an opinion.
--   · DIGESTED. `digest` is sha256 over the canonical JSON of `state`, and
--     `prev_digest` chains each row to the one before it — the same shape as
--     `stwin/src/log.js`'s event chain, for the same reason. A state that was
--     edited after the fact cannot keep its digest, and a chain with a hole
--     says so.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- WHY IT IS APPEND-ONLY WHEN IT IS ONLY A CACHE
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Because `deltas` is what a department subscription fires on, and a follow-up
-- mission gets proposed off the back of one. An editable delta is an editable
-- reason for work to exist. The guard is `mission_outcomes_guard`'s, narrowed
-- to this table's two parents: rows leave only when the workspace does, by
-- referential cascade, so tenant deletion stays total.
--
-- The TRUNCATE trigger is here for the reason 20260901113000 wrote out at
-- length: TRUNCATE fires no row-level trigger at all, so without a
-- statement-level one the sentence "append-only" is one keyword deep.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE WRITE IS GATED ON THE DIGEST, NOT ON THE CLOCK
-- ═══════════════════════════════════════════════════════════════════════════
--
-- `advance` runs every five minutes. A snapshot per tick would be 288 rows a
-- day of which perhaps three differ. The handler folds, compares the digest to
-- the newest stored row, and writes only when it changed — so `seq` counts
-- CHANGES to the company, not ticks of a clock, and a founder reading seq 41
-- knows forty-one things have happened, not that the cron has been up for a
-- day and a half. `unique (workspace_id, seq)` makes two ticks racing to write
-- seq N resolve to one row and one loser, and the loser simply re-folds next
-- tick; nothing is lost because the fold is pure.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- THE SIZE BOUND IS A REAL BOUND, IN THE UNIT IT NAMES
-- ═══════════════════════════════════════════════════════════════════════════
--
-- 256 KB of UTF-8, the same number and the same unit as `company_maps`
-- (repo-scan.ts: COMPANY_MAP_MAX_BYTES, and the note there about `.length`
-- counting UTF-16 code units rather than bytes). `octet_length(state::text)`
-- measures bytes, which is what the constant says. A state that outgrows this
-- is not a big state, it is a fold that started copying rows instead of
-- summarising them, and it should be refused loudly on the day it does.
--
-- STATUS: written, NOT applied. `supabase db push` is the founder's act.

create table if not exists public.twin_snapshots (
  id uuid primary key default gen_random_uuid(),

  workspace_id uuid not null references public.workspaces (id) on delete cascade,

  -- Counts CHANGES, not ticks. See the header.
  seq bigint not null check (seq >= 1),

  -- sha256 over the canonical JSON of `state`. 64 lowercase hex characters,
  -- checked here so a truncated or upper-cased digest cannot enter the chain.
  digest text not null
    check (digest ~ '^[0-9a-f]{64}$'),

  -- The digest of the row at seq-1, or NULL at seq 1. The chain, in one
  -- column. A reader walking it backwards can prove no row was inserted
  -- between two others after the fact.
  prev_digest text
    check (prev_digest is null or prev_digest ~ '^[0-9a-f]{64}$'),

  -- Which version of foldCompany produced this. A fold change is a new
  -- version string, so two states computed by different code can never be
  -- compared as though they were the same function's output.
  fold_version text not null
    check (char_length(fold_version) between 1 and 60),

  -- The watermark the fold observed per source table, so the next fold — and
  -- a ContextPack asking "what changed since I last worked" — can ask for a
  -- window rather than re-reading everything.
  cursor jsonb not null default '{}'::jsonb,

  -- The company, folded. Bounded in bytes; see the header.
  state jsonb not null
    check (octet_length(state::text) <= 262144),

  -- What changed against the previous state, as a closed-vocabulary list.
  -- Empty on seq 1 by construction: there is no previous state to differ from,
  -- and inventing "everything changed" would fire every subscription at once
  -- the moment a company is created.
  deltas jsonb not null default '[]'::jsonb
    check (jsonb_typeof(deltas) = 'array' and octet_length(deltas::text) <= 262144),

  computed_at timestamptz not null default now(),

  unique (workspace_id, seq),
  unique (workspace_id, digest)
);

create index if not exists twin_snapshots_workspace_idx
  on public.twin_snapshots (workspace_id, seq desc);

alter table public.twin_snapshots enable row level security;

drop policy if exists twin_snapshots_anon_deny on public.twin_snapshots;
drop policy if exists twin_snapshots_authenticated_deny on public.twin_snapshots;
create policy twin_snapshots_anon_deny on public.twin_snapshots
  for all to anon using (false) with check (false);
create policy twin_snapshots_authenticated_deny on public.twin_snapshots
  for all to authenticated using (false) with check (false);

-- ── APPEND-ONLY ────────────────────────────────────────────────────────────
-- SECURITY DEFINER with search_path pinned empty and every name qualified,
-- for hole 3 of 20260901113000: the parent probe must not answer differently
-- depending on what the caller is allowed to SELECT.
create or replace function public.twin_snapshots_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_gone boolean;
begin
  if tg_op = 'TRUNCATE' then
    raise exception
      'twin_snapshots cannot be truncated — TRUNCATE fires no row-level trigger, so "append-only" would be one keyword deep. These rows are what a department subscription fires on; deleting the workspace cascades them away with their company, and nothing else may remove them.'
      using errcode = 'restrict_violation';
  end if;

  if tg_op = 'UPDATE' then
    raise exception
      'twin_snapshots rows are never edited — the digest is sha256 over the state, and an edited state with its old digest is a lie the chain cannot detect any other way. A wrong fold is fixed by a new fold_version, not by an UPDATE.'
      using errcode = 'restrict_violation';
  end if;

  -- DELETE is permitted only as part of a referential cascade, recognised by
  -- the one signal that actually distinguishes one: the parent is already
  -- gone. workspace_id is NOT NULL with an immediate foreign key, so an orphan
  -- is not a state this schema can be in and a direct delete can never see it.
  parent_gone := not exists (
    select 1 from public.workspaces w where w.id = old.workspace_id
  );

  if not parent_gone then
    raise exception
      'twin_snapshots rows are never deleted directly — this row is the record of what the company was at seq %. Deleting the workspace cascades it away with its subject.',
      old.seq
      using errcode = 'restrict_violation';
  end if;

  return old;
end;
$$;

revoke all on function public.twin_snapshots_guard() from public;

comment on function public.twin_snapshots_guard() is
  'Makes twin_snapshots append-only against every path PostgreSQL offers: UPDATE and direct DELETE raise, a cascaded DELETE (parent workspace already gone) is permitted, and TRUNCATE is refused by a statement-level trigger because it fires no row trigger at all. There is no UPDATE exemption of any kind here — unlike mission_outcomes, this table has no ON DELETE SET NULL column, so no referential action produces an UPDATE on it.';

drop trigger if exists twin_snapshots_guard_trg on public.twin_snapshots;
create trigger twin_snapshots_guard_trg
  before update or delete on public.twin_snapshots
  for each row execute function public.twin_snapshots_guard();

drop trigger if exists twin_snapshots_no_truncate_trg on public.twin_snapshots;
create trigger twin_snapshots_no_truncate_trg
  before truncate on public.twin_snapshots
  for each statement execute function public.twin_snapshots_guard();

comment on table public.twin_snapshots is
  'The company-level Twin: one row per CHANGE to the company, each a deterministic fold (_shared/twin-fold.ts foldCompany) of the ledgers that already exist, digested with sha256 and chained by prev_digest. It is a cache of a pure function, never a source of truth — delete every row and the same inputs rebuild the same states with the same digests. Written only when the digest differs from the newest stored row, so seq counts changes rather than cron ticks. Append-only because `deltas` is what a department subscription fires on, and an editable delta is an editable reason for work to exist.';

comment on column public.twin_snapshots.digest is
  'sha256 over the canonical JSON of `state` (sorted keys, no insertion-order dependence). Two folds of the same rows produce the same digest — that property is what makes the table replayable and is asserted by supabase/test/twin-fold.test.mjs.';

comment on column public.twin_snapshots.deltas is
  'What changed against the previous state, from a CLOSED vocabulary (TWIN_DELTA_KINDS in _shared/twin-fold.ts). Empty at seq 1 by construction: there is no previous state, and reading "everything is new" as change would fire every subscription the moment a company is created.';

comment on column public.twin_snapshots.cursor is
  'The watermark this fold observed per source table. Not the fold''s input and not part of the digest — it is how the NEXT reader asks for a window instead of re-reading everything.';
