-- A RECEIPT THAT WAS KEPT IS NOT A ROW THAT WAS REMOVED.
--
-- `workspace_deletions.counts` is documented, in its own column comment, as
-- "Rows each tenant table gave up to the cascade". On 2026-09-17 two tenant
-- tables stopped giving anything up: `20260917140000` made
-- `checkout_redemptions` and `license_activations` `on delete set null`, so a
-- receipt for a payment outlives the company and one payment cannot be spent
-- twice by deleting the workspace and re-creating it.
--
-- The handler counted rows by `workspace_id` before and after and subtracted.
-- After a set-null the row no longer carries the id, so the after-count is
-- zero exactly as it is for a cascaded table — and the subtraction reported
-- the kept receipt as REMOVED. The founder read "Deleted. Every tenant table
-- is empty for this company" over a row that is still in the table, and the
-- same number went into this permanent record. Found by an independent review
-- of the wave-4 diff.
--
-- `orphaned` is where those go: `{ "<table>": <rows kept, with no company on
-- them> }`. `counts` now reports 0 for them, which is true — nothing was
-- given up. A deletion before today has no orphaned rows to record, so the
-- default is the empty object and every existing row keeps its meaning.
--
-- WHAT THIS FILE DOES NOT DO. It does not change what is deleted, what is
-- kept, or who may delete. It changes what the record SAYS, which is the only
-- thing that was wrong.

alter table public.workspace_deletions
  add column if not exists orphaned jsonb not null default '{}'::jsonb;

alter table public.workspace_deletions
  drop constraint if exists workspace_deletions_orphaned_shape;

alter table public.workspace_deletions
  add constraint workspace_deletions_orphaned_shape check (
    jsonb_typeof(orphaned) = 'object' and octet_length(orphaned::text) <= 8192
  );

comment on column public.workspace_deletions.orphaned is
  'Rows each tenant table KEPT when the company was deleted, with no company left on them: {"<table>": <count>}. Only the set-null tables appear here (checkout_redemptions, license_activations, 20260917140000) — a payment''s receipt stays so it cannot be spent twice. Empty for every deletion before 2026-09-17 and for any company that never paid. `counts` reports 0 for these tables, because nothing was given up to the cascade.';
