-- AN OPEN SIGNUP INVITE IS ONE PER INVITER, NOT ONE PER ADDRESS.
--
-- `signup_invites_open_email_uidx` (20260814010000) allowed ONE open row per
-- email across the whole plane. `grantSignupInvite`
-- (`supabase/functions/_shared/signup-gate.ts`) therefore matched an open
-- invite by email alone and handed it back: a second company's owner who
-- invited an address another company had already invited got THAT company's
-- row — `created: false` and its id — an existence oracle across tenants and
-- an id the user can neither list nor revoke (`list_signup_invites` and
-- `revoke_signup_invite` both filter on `created_by`).
--
-- The handler now reads only the inviter's own open rows. For their insert to
-- land beside the other company's row instead of failing on this index (a 500
-- only when someone else had invited the address is the same oracle by
-- another door), the open-row key is (email, inviter). The gate itself
-- (`canAdmitSignup`) is unchanged: ANY open row admits the address.
--
-- The WHERE is unchanged (revoked_at is null), so this widens nothing a
-- single inviter could do before: the user still holds at most one unrevoked row
-- per address. Proven at runtime by
-- `test/two-companies-cannot-reach-each-other-over-any-action.test.js`.
--
-- DEPLOY ORDER: this migration BEFORE the `workspace` function that carries
-- the inviter-scoped read. Functions first, and the second company's insert
-- meets the old index and answers 500 exactly when another company invited
-- the address.

drop index if exists public.signup_invites_open_email_uidx;

create unique index if not exists signup_invites_open_email_inviter_uidx
  on public.signup_invites (lower(email), lower(created_by))
  where revoked_at is null;
