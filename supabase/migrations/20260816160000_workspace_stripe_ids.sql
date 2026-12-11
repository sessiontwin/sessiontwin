-- Stripe identity on the workspace — so the ids stop being written on a guess.
--
-- WHY. `supabase/functions/_shared/stripe-checkout.ts` writes stripe_customer_id
-- and stripe_subscription_id opportunistically and then reports
-- `stripe_ids_persisted:false`, because these columns were never on this tip:
-- the write fails with PGRST204 and it retries with the plan alone. Honest, but
-- it means a paid workspace carries no link back to the subscription that pays
-- for it — `billing` cannot build a portal URL, and the webhook cannot tell a
-- cancellation of the CURRENT subscription from one of a replaced subscription.
--
-- stripe_event_at is the ordering key. Stripe does not guarantee event order; a
-- stale `customer.subscription.updated` arriving after a `deleted` would put a
-- lapsed customer back on Pro. supabase/functions/_shared/stripe-webhook.ts
-- skips any event older than this timestamp, and reports `ordering_guard:false`
-- while this column is absent rather than implying a guard it does not have.
--
-- ADDITIVE ONLY. Three `add column if not exists`, two indexes. No drop, no
-- rename, no backfill, no change to `plan` or to any existing row. Every
-- existing workspace keeps exactly the plan it has; the new columns start null,
-- which is the truth (we do not know their Stripe ids — nobody recorded them).
--
-- The indexes are NOT unique. One Stripe customer may legitimately own more
-- than one workspace, and a unique index is a constraint that can fail on data
-- that already exists — the one-subscription-one-workspace rule is enforced in
-- stripe-webhook.ts (`subscriptionSuperseded`), where it can refuse an event
-- instead of refusing the migration.

alter table public.workspaces
  add column if not exists stripe_customer_id text,
  add column if not exists stripe_subscription_id text,
  add column if not exists stripe_event_at timestamptz;

create index if not exists workspaces_stripe_customer_idx
  on public.workspaces (stripe_customer_id);

create index if not exists workspaces_stripe_subscription_idx
  on public.workspaces (stripe_subscription_id);

comment on column public.workspaces.stripe_customer_id is
  'Stripe customer that pays for this workspace. Null = unknown, never assumed (THE-COMPANY.md §38).';

comment on column public.workspaces.stripe_subscription_id is
  'Stripe subscription currently backing plan=pro. A webhook for a different subscription id does not downgrade this workspace.';

comment on column public.workspaces.stripe_event_at is
  'created timestamp of the last Stripe event applied here. Events older than this are stragglers and are skipped — Stripe does not guarantee delivery order.';
