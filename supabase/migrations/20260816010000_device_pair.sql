-- Browser ↔ companion device pair (no raw CLI token in the UI).
-- Server stores only the exchange-token hash; companion redeems once.

alter table public.workspaces
  add column if not exists cli_token_prefix text,
  add column if not exists device_pair_id text,
  add column if not exists device_pair_secret_hash text,
  add column if not exists device_pair_expires_at timestamptz,
  add column if not exists device_pair_status text;

create index if not exists workspaces_device_pair_id_idx
  on public.workspaces (device_pair_id)
  where device_pair_id is not null;
