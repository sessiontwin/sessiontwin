-- THE TWO PAIRING FUNCTIONS PIN THEIR SEARCH PATH (TECH-DEBT M7).
--
-- `redeem_device_pair` (latest body 20260929123000) writes the Mac's credential
-- hash onto `workspaces` and spends the approval; `begin_device_pair`
-- (20260816021000) arms the challenge a redeem must answer. They were the only
-- two functions this repository wrote without `set search_path` — every other
-- one, including their neighbours `device_pairing_start/_poll/_decide/
-- _note_miss/_refund_miss`, pins it to ''. Both are security INVOKER and are
-- called by the service role, so an unpinned path is resolved from the
-- caller's session: nothing exploitable is known today, and pinning removes the
-- question rather than answering it each time.
--
-- `alter function … set`, not a redefinition: the bodies are unchanged, so
-- nothing about what they do can drift here. Both bodies already qualify every
-- relation and type they name (`public.workspaces`, `public.device_pairings`),
-- and `now()` resolves from pg_catalog, which is searched even under an empty
-- path. `db-matrices/device-pairing.sql` runs both on a real cluster after this.
--
-- `scripts/migrations-apply-check.sh` now fails on any function in public that
-- no extension owns and that has no pinned search_path; before this file it
-- named exactly these two.

alter function public.redeem_device_pair(uuid, text, text, text, text) set search_path = '';
alter function public.begin_device_pair(uuid, text, text, timestamptz, boolean) set search_path = '';
