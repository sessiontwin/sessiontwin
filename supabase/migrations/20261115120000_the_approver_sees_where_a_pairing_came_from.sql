-- 2026-11-15 · The approver sees where a pairing came from (SEC-12 remainder).
--
-- `device_code_start` already kept a hash of the caller's address for the
-- per-source cap, but the owner approving a code saw only the machine label —
-- a string the requester chooses. These two columns hold what the REQUEST said
-- about itself, coarsely enough to keep nothing identifying:
--
--   requester_country  two letters from the edge network's geo header
--                      (`cf-ipcountry`), or NULL when it sent none / "XX"
--   requester_agent    the user-agent reduced to one word of a closed list
--                      (`_shared/device-code.ts` REQUESTER_AGENT_FAMILIES),
--                      never the user-agent itself; NULL when none was sent
--
-- With `created_at` (already here), `device_code_lookup` serves "requested
-- from <country>, <client>, <n> minutes ago" to the approval page.
--
-- Written by the Edge with one UPDATE after `device_pairing_start` succeeds,
-- not through the RPC's arguments: adding arguments to that function is the
-- deploy-order outage 20260929170000 had to repair, and a description that
-- could not be written is a page that says "not recorded", never a refused
-- pairing. Nullable, so every row from before this file is valid.
--
-- WRITTEN, NOT APPLIED to any hosted plane.

alter table public.device_pairings
  add column if not exists requester_country text
    check (requester_country ~ '^[A-Z][A-Z0-9]$'),
  add column if not exists requester_agent text
    check (requester_agent in ('morning', 'node', 'deno', 'curl', 'python', 'go', 'browser', 'other'));

comment on column public.device_pairings.requester_country is
  'Two-letter country the edge network reported for the device_code_start request (cf-ipcountry), or NULL. Shown to the approver as reported, never as proof.';
comment on column public.device_pairings.requester_agent is
  'The device_code_start user-agent reduced to one word (device-code.ts REQUESTER_AGENT_FAMILIES), or NULL when none was sent. The user-agent itself is never stored.';
