-- 2026-11-15 · A source with nothing waiting is not turned away (SEC-28).
--
-- ═════════════════════════════════════════════════
-- WHAT WAS WRONG
-- ═════════════════════════════════════════════════
--
-- `device_code_start` takes no credential. 20260929100000 added a per-source
-- cap (10 live pending per hashed caller address) under the global one (500),
-- but the global cap still refused EVERYONE once it was full: fifty addresses
-- holding ten pairings each turned every other Mac on the platform away with
-- `device_code_busy` for the whole TTL, including a person whose address had
-- nothing waiting at all.
--
-- ═════════════════════════════════════════════════
-- WHAT THIS DOES
-- ═════════════════════════════════════════════════
--
-- The global cap now refuses only a source that ALREADY holds a live pending
-- pairing. A source with none is admitted past it, up to a hard ceiling of
-- twice the global cap — the storage backstop that keeps a caller who can
-- rotate addresses (a spoofable header degrades the per-source key; see
-- `pairingSource`) from growing the table without bound. So filling the
-- plane now costs twice as many rows AND blocks a first-time Mac only once
-- the ceiling, not the cap, is reached. The ceiling is a number the founder
-- may want to set differently; it is derived here so the Edge sends nothing
-- new and either deploy order works.
--
-- A start with no source (an Edge from before the per-source cap) stores
-- NULL, which the per-source count never matches: such a start counts as a
-- source with nothing waiting, exactly as it counted as one with nothing
-- waiting for the per-source cap before.
--
-- Same signature, same defaults, same advisory lock, same sweep. Executed on
-- a real cluster: supabase/test/db-matrices/device-pairing.sql,
-- `device_pairing_global_cap_spares_a_quiet_source`.
--
-- WRITTEN, NOT APPLIED to any hosted plane.

create or replace function public.device_pairing_start(
  p_device_code_hash text,
  p_user_code text,
  p_machine_label text,
  p_expires_at timestamptz,
  p_max_pending integer,
  p_source_hash text default null,
  p_max_pending_per_source integer default 10
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  live integer;
  mine integer;
  new_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('public.device_pairing_start'));

  delete from public.device_pairings
  where expires_at < now() - interval '1 day'
    and status in ('pending', 'expired')
    and approved_workspace_id is null;

  select count(*) into mine
  from public.device_pairings
  where status = 'pending' and expires_at > now()
    and source_hash = p_source_hash;
  if mine >= p_max_pending_per_source then
    return jsonb_build_object('ok', false, 'reason', 'source_busy');
  end if;

  select count(*) into live
  from public.device_pairings
  where status = 'pending' and expires_at > now();
  -- The hard ceiling: nobody past it.
  if live >= p_max_pending * 2 then
    return jsonb_build_object('ok', false, 'reason', 'busy');
  end if;
  -- The global cap: only a source that already has something waiting.
  if mine > 0 then
    if live >= p_max_pending then
      return jsonb_build_object('ok', false, 'reason', 'busy');
    end if;
  end if;

  insert into public.device_pairings (device_code_hash, user_code, machine_label, expires_at, source_hash)
  values (p_device_code_hash, p_user_code, coalesce(p_machine_label, ''), p_expires_at, p_source_hash)
  on conflict do nothing
  returning id into new_id;

  if new_id is null then
    return jsonb_build_object('ok', false, 'reason', 'collision');
  end if;
  return jsonb_build_object('ok', true, 'id', new_id);
end;
$$;

revoke all on function public.device_pairing_start(text, text, text, timestamptz, integer, text, integer) from public, anon, authenticated;
grant execute on function public.device_pairing_start(text, text, text, timestamptz, integer, text, integer) to service_role;
