-- A SPENT PAYMENT STAYS SPENT AFTER THE COMPANY IS DELETED.
--
-- THE DEFECT, found by an independent review of the 2026-09-17 integration and
-- not visible to either lane alone. Two things landed the same day:
--
--   · 20260917100000 made a payment redeemable once — `checkout_redemptions`
--     UNIQUE on `session_id`, `license_activations` keyed by the key's own
--     SHA-256 — because one key had upgraded three workspaces and a bookmarked
--     /billing-success had made a cancelled customer Pro again.
--   · 20260917130000 gave the founder a door that deletes their company, one
--     statement on the root row, everything tenant-scoped cascading away.
--
-- Both are right. Together they un-spend the payment: the cascade removes the
-- redemption row and the activation row, so the same Checkout Session can be
-- confirmed again on a fresh workspace, and again after that. `ensure` mints a
-- new workspace on the next sign-in, so the sequence costs nothing and has no
-- bound. The permanence 20260917100000 claims in its own header ("rows leave
-- only by cascade from workspaces") is exactly what makes the claim false.
--
-- THE DECISION. What is spent is a fact about the PAYMENT, not about the
-- company: Stripe's record of that session does not disappear when a founder
-- deletes their workspace, and neither may ours. Both foreign keys become
-- `on delete set null`, both columns become nullable, and NULL means "the
-- company that redeemed this is gone" — the shape `stripe_events.workspace_id`
-- already carries in the same migration for an event that named no workspace.
--
-- WHAT THIS KEEPS AFTER A DELETION, stated rather than discovered later: the
-- session id, the key fingerprint, what was charged, and the Stripe customer
-- and subscription ids. It does NOT keep the company's name, its owner's
-- email, its missions, its repositories or anything a person wrote — those
-- cascade away as before, and `workspace_deletions` already records that the
-- deletion happened. A row here after a deletion is a receipt with no company
-- on it.
--
-- WHAT IT DOES NOT DO. It does not refund, and it does not decide whether a
-- founder who deletes and re-creates should be able to buy again — the user can,
-- with a new session. It only stops one payment from being spent twice.
--
-- Both tables stay in TENANT_TABLES: every query against them must still carry
-- its tenant predicate, and `delete_workspace` still counts them. What changes
-- is where the rows go when the company does.

alter table public.checkout_redemptions
  alter column workspace_id drop not null;

alter table public.checkout_redemptions
  drop constraint if exists checkout_redemptions_workspace_id_fkey;

alter table public.checkout_redemptions
  add constraint checkout_redemptions_workspace_id_fkey
  foreign key (workspace_id) references public.workspaces (id) on delete set null;

alter table public.license_activations
  alter column workspace_id drop not null;

alter table public.license_activations
  drop constraint if exists license_activations_workspace_id_fkey;

alter table public.license_activations
  add constraint license_activations_workspace_id_fkey
  foreign key (workspace_id) references public.workspaces (id) on delete set null;

comment on column public.checkout_redemptions.workspace_id is
  'The company this session upgraded, or NULL once that company was deleted (UNKNOWN, never "no company"). The row stays either way: session_id is UNIQUE, so the payment cannot be redeemed a second time by deleting the workspace it first upgraded.';

comment on column public.license_activations.workspace_id is
  'The company this key activated, or NULL once that company was deleted. The fingerprint remains the primary key, so the key cannot be activated again by deleting the workspace it first upgraded.';

-- ── money_ledger_guard: ONE UPDATE, AND ONLY THE ONE THE KEY ITSELF MAKES ───
--
-- MEASURED on a throwaway cluster while writing this file, which is the only
-- reason it is here: `on delete set null` is implemented as an UPDATE on the
-- child row, and the guard refuses every UPDATE. With the constraints changed
-- and the guard untouched, `delete from public.workspaces` raised
--   "checkout_redemptions is written once …"
--   CONTEXT: SQL statement "UPDATE ONLY public.checkout_redemptions
--             SET workspace_id = NULL WHERE $1 = workspace_id"
-- and the founder's delete failed with their company still there. A guard that
-- blocks the repair is not a stricter guard, it is a broken door.
--
-- The exemption is exactly one shape and cannot be widened by accident:
--   · workspace_id went from a value to NULL, and
--   · EVERY other column is byte-identical (to_jsonb comparison, so a column
--     added later is covered without anyone remembering to list it), and
--   · the parent workspace no longer exists — true inside the referential
--     trigger, false for anyone editing a live row.
-- Any other UPDATE still raises, including one that nulls the workspace while
-- the company is alive, and one that changes an amount on the way past.
create or replace function public.money_ledger_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_gone boolean;
  orphaning   boolean;
begin
  if tg_op = 'TRUNCATE' then
    raise exception
      '% cannot be truncated — TRUNCATE removes every row without firing a single row-level trigger, and this table is the only record of what was paid for and what was applied. Rows leave only by cascade from workspaces.',
      tg_table_name
      using errcode = 'restrict_violation';
  end if;

  parent_gone :=
    old.workspace_id is not null
    and not exists (select 1 from public.workspaces w where w.id = old.workspace_id);

  if tg_op = 'UPDATE' then
    orphaning :=
      old.workspace_id is not null
      and new.workspace_id is null
      and (to_jsonb(new) - 'workspace_id') = (to_jsonb(old) - 'workspace_id');

    if orphaning and parent_gone then
      -- The foreign key's own `on delete set null`, and nothing else.
      return new;
    end if;

    raise exception
      '% is written once — a redemption, an activation or an event decision is not editable after the fact. The only permitted update is the one `on delete set null` makes when the company that owns the row is deleted. Correcting a bad row means a new migration and a stated reason.',
      tg_table_name
      using errcode = 'restrict_violation';
  end if;

  if not parent_gone then
    raise exception
      '% rows are never deleted directly. Deleting the workspace cascades them away with their subject; nothing else may remove them, including a DELETE issued from inside another trigger.',
      tg_table_name
      using errcode = 'restrict_violation';
  end if;

  return old;
end;
$$;

comment on function public.money_ledger_guard() is
  'Append-only guard for the money ledgers. Refuses TRUNCATE always, refuses DELETE unless the parent workspace is already gone (only a cascade can arrange that), and refuses UPDATE except the single shape `on delete set null` produces: workspace_id going from a value to NULL, every other column unchanged, parent workspace gone. checkout_redemptions and license_activations keep their row after the company is deleted so a payment cannot be spent twice; stripe_events still cascades a row that had a workspace and keeps one that never did.';
