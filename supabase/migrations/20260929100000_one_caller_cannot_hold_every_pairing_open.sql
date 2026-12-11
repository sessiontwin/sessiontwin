-- 2026-09-29 · One caller cannot hold every pairing open.
--
-- `device_pairing_start` (20260927120000) is reached with no credential — the
-- Mac has none yet — and its only bound was one global count: at 500 live
-- pending pairings every new start was refused `busy`. One anonymous source
-- sending 500 starts (about 0.83 a second, kept up across the 10-minute TTL)
-- therefore turned every other Mac on the platform away. The count-then-insert
-- also took no lock, so concurrent starts could pass the cap together.
--
--   source_hash  the caller's address as the Edge saw it, hashed there
--                (`_shared/device-code.ts` pairingSource). Never the address.
--
-- The start now counts that source's live pending pairings first and refuses
-- `source_busy` past p_max_pending_per_source; the global cap stays as the
-- backstop under it. One transaction-scoped advisory lock serializes the two
-- counts and the insert, so neither cap can be raced past.
--
-- WRITTEN, NOT APPLIED to any hosted plane.

alter table public.device_pairings
  add column if not exists source_hash text
    check (source_hash is null or source_hash ~ '^[0-9a-f]{64}$');

comment on column public.device_pairings.source_hash is
  'SHA-256 of the address the start came from, hashed by the Edge. Counted per source by device_pairing_start so one anonymous caller cannot fill the global pending cap. NULL on rows written before 20260929100000.';

create index if not exists device_pairings_pending_source_idx
  on public.device_pairings (source_hash) where status = 'pending';

drop function if exists public.device_pairing_start(text, text, text, timestamptz, integer);

create or replace function public.device_pairing_start(
  p_device_code_hash text,
  p_user_code text,
  p_machine_label text,
  p_expires_at timestamptz,
  p_max_pending integer,
  p_source_hash text,
  p_max_pending_per_source integer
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
  where expires_at < now() - interval '1 day';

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
  if live >= p_max_pending then
    return jsonb_build_object('ok', false, 'reason', 'busy');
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

-- Edge service_role only, the same lock as the signature it replaces.
revoke all on function public.device_pairing_start(text, text, text, timestamptz, integer, text, integer) from public, anon, authenticated;
grant execute on function public.device_pairing_start(text, text, text, timestamptz, integer, text, integer) to service_role;
