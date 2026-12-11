-- 2026-09-29 · A failed redeem does not spend their approval.
--
-- ═════════════════════════════════════════════════
-- WHAT WAS WRONG (audit F88)
-- ═════════════════════════════════════════════════
--
-- `device_pairing_poll` (20260927120000) flipped an approved pairing to
-- `consumed` in the poll, and the Edge reached `redeem_device_pair` only
-- afterwards, in a separate statement. So when the redeem failed once — a
-- statement timeout, a 500 "pair redeem failed" — the Mac's retry poll was
-- told 410 "this pairing was already used" (device_code_used) although no
-- credential had ever been issued, the workspace's challenge stayed armed for
-- the rest of its life, and the user had to start again with no explanation.
--
-- ═════════════════════════════════════════════════
-- WHAT THIS DOES
-- ═════════════════════════════════════════════════
--
-- The poll no longer consumes. An approved pairing answers `approved` until
-- the credential exists; the pairing is marked `consumed` by
-- `redeem_device_pair` itself, in the same transaction as the write to
-- `workspaces.cli_token_hash`. A redeem that fails rolls both back, and the
-- next poll retries it.
--
-- Single use still holds, and it is held where the credential is written:
-- `redeem_device_pair` matches only `device_pair_status = 'pending'` under the
-- workspace row lock, so of two polls told `approved` exactly one mints and the
-- other gets a row of nulls (the Edge answers 409, no token). The body of
-- `redeem_device_pair` is otherwise 20260824090000's, unchanged, including its
-- id guard.
--
-- WHAT THIS DOES NOT CHANGE: a pairing whose challenge was superseded (the user
-- approved a second Mac, or created a companion pair with replace, before this
-- Mac polled) still answers `approved` and then `pair not found` from the Edge
-- until it expires. That is the approval page's sentence to name, not this
-- function's.

create or replace function public.device_pairing_poll(
  p_device_code_hash text,
  p_min_interval_seconds integer,
  p_max_attempts integer
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  p public.device_pairings;
  too_fast boolean;
begin
  select * into p from public.device_pairings
  where device_code_hash = p_device_code_hash
  for update;

  if p.id is null then
    return jsonb_build_object('state', 'unknown');
  end if;

  too_fast := p.last_polled_at is not null
    and p.last_polled_at > now() - make_interval(secs => p_min_interval_seconds);

  update public.device_pairings
  set attempts = attempts + 1, last_polled_at = now()
  where id = p.id
  returning * into p;

  if p.status = 'consumed' then
    return jsonb_build_object('state', 'consumed');
  end if;
  if p.status = 'expired' then
    return jsonb_build_object('state', 'expired');
  end if;
  if p.expires_at <= now() or p.attempts > p_max_attempts then
    update public.device_pairings set status = 'expired' where id = p.id;
    return jsonb_build_object('state', 'expired');
  end if;
  if p.status = 'denied' then
    return jsonb_build_object('state', 'denied');
  end if;
  if too_fast then
    return jsonb_build_object('state', 'slow_down');
  end if;
  if p.status = 'pending' then
    return jsonb_build_object('state', 'pending');
  end if;

  -- approved: NOT consumed here. redeem_device_pair consumes it in the
  -- credential's own transaction, so a redeem that fails spends nothing.
  return jsonb_build_object(
    'state', 'approved',
    'workspace_id', p.approved_workspace_id,
    'pair_id', p.pair_id
  );
end;
$$;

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

  -- A pair that was already consumed, expired, or never matched.
  if ws.id is null then
    return null;
  end if;

  -- The device-code pairing that armed this challenge, if one did, is spent
  -- now and only now — in the same transaction as the credential.
  update public.device_pairings
  set status = 'consumed', consumed_at = now()
  where approved_workspace_id = p_workspace_id
    and pair_id = p_pair_id
    and status = 'approved';

  return ws;
end;
$$;

-- Same grants as 20260927120000 / 20260824090000, re-asserted.
revoke all on function public.device_pairing_poll(text, integer, integer) from public, anon, authenticated;
grant execute on function public.device_pairing_poll(text, integer, integer) to service_role;
revoke all on function public.redeem_device_pair(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.redeem_device_pair(uuid, text, text, text, text) to service_role;
