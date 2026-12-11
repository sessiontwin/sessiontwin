-- Atomic begin of a device-pair challenge.
-- Without p_replace, a live pending row is left untouched (0 rows).

create or replace function public.begin_device_pair(
  p_workspace_id uuid,
  p_pair_id text,
  p_secret_hash text,
  p_expires_at timestamptz,
  p_replace boolean
)
returns boolean
language plpgsql
as $$
declare
  n int;
begin
  update public.workspaces
  set
    device_pair_id = p_pair_id,
    device_pair_secret_hash = p_secret_hash,
    device_pair_expires_at = p_expires_at,
    device_pair_status = 'pending',
    updated_at = now()
  where id = p_workspace_id
    and (
      p_replace is true
      or device_pair_status is distinct from 'pending'
      or device_pair_expires_at is null
      or device_pair_expires_at <= now()
    );
  get diagnostics n = row_count;
  return n = 1;
end;
$$;

revoke all on function public.begin_device_pair(uuid, text, text, timestamptz, boolean) from public, anon, authenticated;
grant execute on function public.begin_device_pair(uuid, text, text, timestamptz, boolean) to service_role;
