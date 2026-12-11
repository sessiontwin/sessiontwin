-- 2026-09-29 · One first sign-in opens one company (audit F89).
--
-- The workspace function opens a company for a newly admitted person on them
-- first call: it looks them up (`workspaceForEmail`), finds nothing, and
-- inserts. The lookup and the insert are two round trips with nothing between
-- them, and `workspaces_owner_email_idx` is not unique — so them first requests
-- arriving together (two tabs, a retry, parallel boot calls) each looked, each
-- found nothing, and each inserted. Four requests made four companies named
-- "Company"; only the oldest was ever reachable.
--
--   signup_email  NULL  every existing row, and every company not opened by
--                       the first-sign-in path (NULLs are distinct, so a
--                       person may still own several companies)
--                 set   the address this company was opened FOR, by that
--                       path — lower-cased, as `resolveAuth` hands it over
--
-- UNIQUE, so the second concurrent insert for one address waits for the
-- first and then fails 23505; the function answers it by reading the company
-- the first one made. Existing rows are NULL, so adding the constraint cannot
-- fail on data a plane already holds. Deleting the company deletes the row,
-- and with it the claim: the user can be opened a new one later.

alter table public.workspaces
  add column if not exists signup_email text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'workspaces_signup_email_key'
      and conrelid = 'public.workspaces'::regclass
  ) then
    alter table public.workspaces
      add constraint workspaces_signup_email_key unique (signup_email);
  end if;
end $$;

comment on column public.workspaces.signup_email is
  'Set only by the workspace function''s first-sign-in insert: the lower-cased address the company was opened for. UNIQUE so concurrent first calls open one company (the loser gets 23505 and reads the winner''s row). NULL on every other row.';
