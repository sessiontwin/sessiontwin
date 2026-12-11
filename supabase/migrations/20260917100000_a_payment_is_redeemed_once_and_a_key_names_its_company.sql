-- 2026-09-17 · A payment is redeemed once, and a key names its company.
--
-- ═══════════════════════════════════════════════════════════════════════════
-- FOUR REVENUE HOLES, MEASURED LIVE (docs/open/DECISIONS-2026-09-06.md #6)
-- ═══════════════════════════════════════════════════════════════════════════
--
-- Executed against the real `_shared/stripe-checkout.ts` and
-- `_shared/stripe-webhook.ts` under Deno on 2026-09-06, not read:
--
--   1. `confirm_checkout` tested exactly two things — the session names this
--      workspace, and `payment_status === "paid"`. There was NO redemption
--      ledger in any migration. A cancelled customer re-opening their own
--      bookmarked `/billing-success?session_id=…` was Pro again. Measured
--      200/pro three times in a row on one session id.
--   2. `validLicenseKey` was a pure HMAC shape check over 32 hex characters
--      with no workspace id and no issue date. One key upgraded three
--      workspaces, and revoking it meant rotating the signing secret, which
--      kills every key legitimately sold.
--   3. Neither ingest path read `amount_total`, `currency`, `mode` or the
--      price against STRIPE_PRICE_ID. A signed 50-cent one-time charge was
--      accepted as a subscription purchase.
--   4. `workspaceIdFromSubscription` read only `subscription.metadata
--      .workspace_id`, which the payment-link path never sets, so every
--      payment-link customer's `customer.subscription.deleted` resolved to no
--      workspace and was discarded — permanent Pro after one payment.
--
-- This file is the DATABASE half of the fix. The code half is in the two
-- shared modules and their two handlers, and is graded by
-- `supabase/test/stripe-checkout.test.mjs`, `stripe-webhook.test.mjs` and
-- `a-payment-is-redeemed-once.test.mjs`, which execute the real modules.
--
-- ── THREE LEDGERS, ALL APPEND-ONLY ──────────────────────────────────────────
--
-- `checkout_redemptions`   one row per Stripe Checkout Session that ever moved
--                          a plan (hole 1). `session_id` is UNIQUE: the second
--                          redemption of the same session is refused by the
--                          database, not by a read-then-write in the Edge that
--                          two concurrent confirms could race past. It carries
--                          what was verified at redemption (hole 3) and the
--                          Stripe customer id (hole 4), so a later
--                          `customer.subscription.deleted` naming only a
--                          customer can be resolved to the workspace that
--                          paid — the payment-link path sets no metadata.
--
-- `license_activations`    one row per license key ever activated (hole 2),
--                          keyed by the SHA-256 of the key — the key itself is
--                          never stored. Primary key on the fingerprint: one
--                          key activates one workspace, and the second
--                          workspace to try it is refused by the database.
--
-- `stripe_events`          one row per VERIFIED webhook event that reached a
--                          decision: applied, refused, skipped — or
--                          `unresolved`, which is hole 4's honest word for a
--                          downgrade that named a customer this plane cannot
--                          map to a workspace. `workspace_id` is NULLABLE for
--                          exactly that row; NULL there means UNKNOWN, never
--                          "no workspace". `/health` counts the unresolved rows
--                          so a cancellation this plane could not apply is a
--                          number an operator sees, not a log line nobody
--                          reads. Event-id idempotency for the APPLY step is
--                          `idempotency_keys` (recorded before the plan write,
--                          per its existing contract); this table is the
--                          terminal record and is written after the decision.
--
-- All three get the guard `20260901113000` wrote for `mission_outcomes` —
-- UPDATE refused, DELETE refused unless the parent workspace is already gone
-- (a referential cascade, which an immediate foreign key makes unreachable
-- otherwise), TRUNCATE refused by a statement-level trigger because TRUNCATE
-- fires no row trigger at all. One function, three tables; `tg_table_name`
-- names which one refused. SECURITY DEFINER with `search_path` pinned empty,
-- so the parent probe answers the same regardless of who is asking.
--
-- A row whose `workspace_id` is NULL (an unresolved event) has no parent to
-- cascade from and is therefore never deletable at all except by a migration
-- with a stated reason — which is the visibility an append-only rule is for.
--
-- ── RLS ─────────────────────────────────────────────────────────────────────
-- Deny-all for `anon` and `authenticated`, the shape 20260813023000 gives
-- every table. Only the Edge (service_role) reads or writes these.
--
-- ── WHAT THIS FILE DOES NOT DO ──────────────────────────────────────────────
--   · It does not backfill. Workspaces already on Pro before this migration
--     have no redemption row, and a cancellation that arrived before it left
--     no event row. A replay of such a session is refused only by the code
--     half asking Stripe for the expanded subscription's own `status` at
--     confirm time (anything but active/trialing refuses; absent is UNKNOWN
--     and refuses) — not by anything in this file.
--   · It does not decide what a refund means. Nothing here ingests
--     `charge.refunded`; that is a product decision not taken.
--   · It is written, not applied. It reaches the live project only when the
--     founder runs `supabase db push`.

-- ── 1. checkout_redemptions ─────────────────────────────────────────────────
create table if not exists public.checkout_redemptions (
  id                     uuid primary key default gen_random_uuid(),
  session_id             text not null unique,
  workspace_id           uuid not null references public.workspaces (id) on delete cascade,
  redeemed_at            timestamptz not null default now(),
  source                 text not null check (source in ('confirm_checkout', 'stripe_webhook')),
  -- What was VERIFIED at redemption (hole 3). NOT NULL on purpose: a row that
  -- could not state what was bought must not exist, because the code refuses
  -- before it gets here.
  amount_total           bigint not null,
  currency               text not null,
  mode                   text not null,
  price_id               text not null,
  -- Hole 4: the customer this session belonged to, so a later event naming
  -- only the customer can find the workspace.
  stripe_customer_id     text,
  stripe_subscription_id text,
  -- Stripe's own `created` for the session, so "a cancellation AFTER this
  -- session" is a comparison of Stripe clocks, not of ours.
  session_created_at     timestamptz
);

create index if not exists checkout_redemptions_workspace_idx
  on public.checkout_redemptions (workspace_id);
create index if not exists checkout_redemptions_customer_idx
  on public.checkout_redemptions (stripe_customer_id)
  where stripe_customer_id is not null;

alter table public.checkout_redemptions enable row level security;
drop policy if exists checkout_redemptions_anon_deny on public.checkout_redemptions;
drop policy if exists checkout_redemptions_authenticated_deny on public.checkout_redemptions;
create policy checkout_redemptions_anon_deny on public.checkout_redemptions
  for all to anon using (false) with check (false);
create policy checkout_redemptions_authenticated_deny on public.checkout_redemptions
  for all to authenticated using (false) with check (false);

comment on table public.checkout_redemptions is
  'One row per Stripe Checkout Session that moved a plan, written once. session_id is UNIQUE so a second redemption of the same session — the bookmarked /billing-success that made a cancelled customer Pro again (DECISIONS-2026-09-06 #6, measured live) — is refused by the database rather than by a read the Edge could race past. amount_total / currency / mode / price_id are what was verified against STRIPE_PRICE_ID at redemption; stripe_customer_id lets a later customer.subscription.deleted that names only a customer find the workspace that paid. Append-only via money_ledger_guard; rows leave only by cascade from workspaces.';

-- ── 2. license_activations ──────────────────────────────────────────────────
create table if not exists public.license_activations (
  -- SHA-256 hex of the full key. The key is never stored; the fingerprint is
  -- enough to refuse its second use and useless for minting.
  key_fingerprint text primary key check (key_fingerprint ~ '^[a-f0-9]{64}$'),
  workspace_id    uuid not null references public.workspaces (id) on delete cascade,
  issued_on       date not null,
  activated_at    timestamptz not null default now()
);

create index if not exists license_activations_workspace_idx
  on public.license_activations (workspace_id);

alter table public.license_activations enable row level security;
drop policy if exists license_activations_anon_deny on public.license_activations;
drop policy if exists license_activations_authenticated_deny on public.license_activations;
create policy license_activations_anon_deny on public.license_activations
  for all to anon using (false) with check (false);
create policy license_activations_authenticated_deny on public.license_activations
  for all to authenticated using (false) with check (false);

comment on table public.license_activations is
  'One row per license key ever activated, keyed by the SHA-256 of the key (the key itself is never stored). The primary key is the guard: one key activates one workspace, and the second workspace to try it gets 23505, not Pro (DECISIONS-2026-09-06 #6: one key upgraded three workspaces). issued_on is the date bound inside the key''s HMAC, so a key can be refused by issue date without rotating the secret that signed every key legitimately sold. Append-only via money_ledger_guard.';

-- ── 3. stripe_events ────────────────────────────────────────────────────────
create table if not exists public.stripe_events (
  event_id               text primary key,
  event_type             text not null,
  -- NULLABLE, and NULL means UNKNOWN: the event was verified and handled but
  -- named a customer this plane could not map to a workspace. Never "none".
  workspace_id           uuid references public.workspaces (id) on delete cascade,
  stripe_customer_id     text,
  stripe_subscription_id text,
  plan                   text check (plan is null or plan in ('pro', 'free')),
  resolution             text not null check (resolution in ('applied', 'unresolved', 'refused', 'skipped')),
  reason                 text not null,
  event_created_at       timestamptz,
  received_at            timestamptz not null default now()
);

create index if not exists stripe_events_workspace_idx
  on public.stripe_events (workspace_id, event_created_at desc)
  where workspace_id is not null;
create index if not exists stripe_events_unresolved_idx
  on public.stripe_events (received_at)
  where resolution = 'unresolved';

alter table public.stripe_events enable row level security;
drop policy if exists stripe_events_anon_deny on public.stripe_events;
drop policy if exists stripe_events_authenticated_deny on public.stripe_events;
create policy stripe_events_anon_deny on public.stripe_events
  for all to anon using (false) with check (false);
create policy stripe_events_authenticated_deny on public.stripe_events
  for all to authenticated using (false) with check (false);

comment on table public.stripe_events is
  'One row per VERIFIED Stripe webhook event that reached a decision, written once after the decision. resolution=applied moved a plan; refused/skipped did not and reason says why; unresolved is the honest word for a downgrade that named a customer this plane could not map to a workspace (workspace_id NULL = UNKNOWN) — the payment-link cancellation that used to be discarded silently and leave permanent Pro. /health counts unresolved rows. Apply-step idempotency lives in idempotency_keys, recorded before the plan write; this is the terminal record. Append-only via money_ledger_guard; a row with no workspace has no parent to cascade from and leaves only by a migration with a stated reason.';

comment on column public.stripe_events.workspace_id is
  'NULL is UNKNOWN — the event was real and handled, and this plane could not say whose it was. It is never "no workspace". Resolution order in code: the checkout_redemptions row for this customer, then subscription metadata, then workspaces.stripe_customer_id.';

-- ── 4. The guard, one function for all three ────────────────────────────────
-- Shape of 20260901113000's mission_outcomes_guard: refuse UPDATE, refuse
-- DELETE unless the parent workspace is already gone (only a cascade can
-- arrange that under an immediate foreign key), refuse TRUNCATE at statement
-- level. `old.workspace_id is not null and …` so a row with no parent is never
-- deletable — there is no cascade that could have reached it.
create or replace function public.money_ledger_guard()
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
      '% cannot be truncated — TRUNCATE removes every row without firing a single row-level trigger, and this table is the only record of what was paid for and what was applied. Rows leave only by cascade from workspaces.',
      tg_table_name
      using errcode = 'restrict_violation';
  end if;

  if tg_op = 'UPDATE' then
    raise exception
      '% is written once — a redemption, an activation or an event decision is not editable after the fact. Correcting a bad row means a new migration and a stated reason, not an UPDATE.',
      tg_table_name
      using errcode = 'restrict_violation';
  end if;

  parent_gone :=
    old.workspace_id is not null
    and not exists (select 1 from public.workspaces w where w.id = old.workspace_id);

  if not parent_gone then
    raise exception
      '% rows are never deleted directly. Deleting the workspace cascades them away with their subject; nothing else may remove them, including a DELETE issued from inside another trigger.',
      tg_table_name
      using errcode = 'restrict_violation';
  end if;

  return old;
end;
$$;

revoke all on function public.money_ledger_guard() from public;

comment on function public.money_ledger_guard() is
  'Makes checkout_redemptions, license_activations and stripe_events append-only against every path PostgreSQL offers, in the shape 20260901113000 gave mission_outcomes: UPDATE refused, DELETE refused unless the parent workspace is ALREADY GONE (only a referential cascade can arrange that under an immediate foreign key; a row with a NULL workspace has no parent and is never deletable), TRUNCATE refused by a statement-level trigger because it fires no row trigger. SECURITY DEFINER with search_path pinned empty so the parent probe does not depend on what the caller may SELECT.';

drop trigger if exists checkout_redemptions_guard_trg on public.checkout_redemptions;
create trigger checkout_redemptions_guard_trg
  before update or delete on public.checkout_redemptions
  for each row execute function public.money_ledger_guard();
drop trigger if exists checkout_redemptions_no_truncate_trg on public.checkout_redemptions;
create trigger checkout_redemptions_no_truncate_trg
  before truncate on public.checkout_redemptions
  for each statement execute function public.money_ledger_guard();

drop trigger if exists license_activations_guard_trg on public.license_activations;
create trigger license_activations_guard_trg
  before update or delete on public.license_activations
  for each row execute function public.money_ledger_guard();
drop trigger if exists license_activations_no_truncate_trg on public.license_activations;
create trigger license_activations_no_truncate_trg
  before truncate on public.license_activations
  for each statement execute function public.money_ledger_guard();

drop trigger if exists stripe_events_guard_trg on public.stripe_events;
create trigger stripe_events_guard_trg
  before update or delete on public.stripe_events
  for each row execute function public.money_ledger_guard();
drop trigger if exists stripe_events_no_truncate_trg on public.stripe_events;
create trigger stripe_events_no_truncate_trg
  before truncate on public.stripe_events
  for each statement execute function public.money_ledger_guard();
