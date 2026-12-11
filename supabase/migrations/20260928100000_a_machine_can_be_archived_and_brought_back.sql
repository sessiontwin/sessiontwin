-- 2026-09-28 · A machine can be archived and brought back.
--
-- `environments` had no status of any kind: a row existed or it did not, and
-- nothing on this plane deletes one. Live probes and harness runs registered
-- machines under fixture labels ("nulldiag", "harness-probe", …) that then sat
-- in the Setup view's list for ever, and retire-smoke-fixtures.mjs could only
-- LIST them — no action could forget one.
--
--   archived_at  NULL  a machine on the company's list (every existing row)
--                set   archived by the owner (workspace `archive_environment`);
--                      it drops out of every list the Setup view reads.
--
-- Soft and reversible: `restore_environment` sets it back to NULL. The row,
-- its fingerprint, its tools and every agent/mission that references it stay.
-- A heartbeat from an archived machine updates last_seen_at and leaves
-- archived_at alone — archiving is the owner's decision, not the machine's.

alter table public.environments
  add column if not exists archived_at timestamptz;

comment on column public.environments.archived_at is
  'NULL = listed. Set by the owner via workspace archive_environment (soft, reversible via restore_environment); archived machines are left out of list_environments, connection_health and the OS brief.';
