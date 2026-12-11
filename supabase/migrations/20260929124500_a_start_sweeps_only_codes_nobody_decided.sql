-- 2026-09-29 · A start sweeps only codes nobody decided.
--
-- ═════════════════════════════════════════════════
-- WHAT WAS WRONG (audit F100)
-- ═════════════════════════════════════════════════
--
-- `device_pairing_start` (20260927120000, and 20260929100000 after it) opened
-- with
--
--     delete from public.device_pairings where expires_at < now() - interval '1 day';
--
-- whatever the row's status. So an approved, consumed or denied pairing — the
-- only record of which signed-in account approved (or refused) which Mac into
-- the company, `decided_by` — was deleted about a day after its code expired,
-- by the next `device_code_start` from anyone, including an anonymous caller
-- who fires one on purpose. Meanwhile 20260927150000's inventory said this
-- table loses "ONLY rows no longer pending" and only once the founder names a
-- period, and retention_policies had no period for it: the category was close
-- to vacuous, and the claim beside it was false.
--
-- ═════════════════════════════════════════════════
-- WHAT THIS DOES
-- ═════════════════════════════════════════════════
--
-- The sweep keeps to what it exists for — bounding an unauthenticated door —
-- and deletes only day-old codes nobody ever decided: `pending` or `expired`
-- with no company approved into them. A decided row (approved, consumed,
-- denied, or approved and then expired) stays until the retention category
-- `device_pairings` removes it, which it does only once a period is named.
-- Everything else in the function is 20260929100000's, unchanged: the
-- advisory lock, the per-source cap and the global cap under it.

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

-- Edge service_role only, the same lock as 20260929100000's.
revoke all on function public.device_pairing_start(text, text, text, timestamptz, integer, text, integer) from public, anon, authenticated;
grant execute on function public.device_pairing_start(text, text, text, timestamptz, integer, text, integer) to service_role;
