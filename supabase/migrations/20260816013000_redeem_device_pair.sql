-- Atomic pair redeem: consume challenge and mint CLI hash in one UPDATE.
-- Parallel complete_device_pair cannot both return a live token.

create or replace function public.redeem_device_pair(
  p_workspace_id uuid,
  p_pair_id text,
  p_secret_hash text,
  p_token_hash text,
  p_token_prefix text
)
returns public.workspaces
language plpgsql
as $$
declare
  ws public.workspaces;
begin
  update public.workspaces
  set
    cli_token_hash = p_token_hash,
    cli_token_prefix = p_token_prefix,
    device_pair_status = 'consumed',
    device_pair_secret_hash = null,
    device_pair_id = null,
    device_pair_expires_at = null,
    updated_at = now()
  where id = p_workspace_id
    and device_pair_id = p_pair_id
    and device_pair_secret_hash = p_secret_hash
    and device_pair_status = 'pending'
    and device_pair_expires_at is not null
    and device_pair_expires_at > now()
  returning * into ws;

  return ws;
end;
$$;
