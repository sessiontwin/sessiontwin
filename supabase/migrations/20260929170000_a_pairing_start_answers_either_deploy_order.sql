-- 2026-09-29 · A pairing start answers in either deploy order.
--
-- ═════════════════════════════════════════════════
-- WHAT WAS WRONG (register M4)
-- ═════════════════════════════════════════════════
--
-- 20260929100000 changed `device_pairing_start` by drop-and-recreate: the
-- five-argument function of 20260927120000 was dropped and a seven-argument
-- one created with no defaults, and the Edge began sending the two new
-- arguments in the same change. PostgREST resolves an RPC by the NAMES of its
-- arguments, and the Edge and the migrations are deployed by separate
-- commands. So:
--
--   migrations first — the Edge still running sends five names, no function
--     takes exactly those, and every `device_code_start` answers 500 until the
--     Edge is deployed;
--   Edge first — the new Edge sends seven names to a plane that has only the
--     five-argument function: the same 500.
--
-- ═════════════════════════════════════════════════
-- WHAT THIS DOES
-- ═════════════════════════════════════════════════
--
-- The two arguments 20260929100000 added now have defaults, so the five-name
-- call resolves to this one function. A start with no source (an Edge from
-- before the per-source cap) stores `source_hash` NULL, which the per-source
-- count never matches: it meets the global cap only, exactly as it did under
-- 20260927120000. The other order is the Edge's half: when the seven-name call
-- finds no function it retries with the five names (workspace/index.ts,
-- `device_code_start`).
--
-- Everything else is 20260929124500's body, unchanged: the sweep of day-old
-- codes nobody decided, the advisory lock, the per-source cap and the global
-- cap under it. A later change to this function's arguments adds them with
-- defaults, the same way, and keeps one callable function.
--
-- Executed on a real cluster: supabase/test/db-matrices/device-pairing.sql,
-- `device_pairing_start_old_edge_call`.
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

-- Edge service_role only, the same lock as 20260929124500's. The argument
-- types are unchanged, so this is the same function, not an overload beside it.
revoke all on function public.device_pairing_start(text, text, text, timestamptz, integer, text, integer) from public, anon, authenticated;
grant execute on function public.device_pairing_start(text, text, text, timestamptz, integer, text, integer) to service_role;
