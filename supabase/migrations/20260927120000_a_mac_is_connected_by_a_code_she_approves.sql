-- A MAC IS CONNECTED BY A CODE THE USER APPROVES, NOT BY A TOKEN THE USER PASTES.
--
-- RFC 8628-shaped device pairing. `morning connect` asks the plane for a
-- pairing and gets two codes back:
--
--   device_code  a secret that never leaves the Mac. Only its hash is stored
--                here (`device_code_hash`), with the same algorithm the
--                companion pair already uses for its exchange token
--                (`_shared/device-pair.ts` hashExchangeToken).
--   user_code    eight letters the user reads off the terminal and confirms in the
--                product while signed in as the company's owner.
--
-- WHAT THIS MIGRATION DOES NOT DO: mint a credential. On approval the pairing
-- arms the workspace's EXISTING device-pair challenge (`begin_device_pair`,
-- 20260816021000) with the device_code's hash as its secret, and the Mac's
-- next poll redeems it through the EXISTING `redeem_device_pair` — the one
-- door that writes `workspaces.cli_token_hash`. There is still exactly one
-- minting path on this plane; this table only decides who may walk through it.
--
-- NOT A TENANT TABLE, deliberately. A pending pairing belongs to no company:
-- it was started by a Mac that has no credential yet, and it is found by the
-- hash of a secret (the Mac) or by its user code (their approval), never by a
-- workspace filter. The company it was approved into is `approved_workspace_id`
-- — named apart from `workspace_id` the way `workspace_deletions` names
-- `deleted_workspace_id`, because the tenant scan's rule ("every read carries a
-- workspace predicate") cannot hold for a row that has no company yet. It
-- cascades: deleting the company removes the pairings that were approved into
-- it.
--
-- Written 2026-09-27. WRITTEN, NOT APPLIED — no cluster was touched by the
-- lane that wrote it.

create table if not exists public.device_pairings (
  id                    uuid primary key default gen_random_uuid(),
  device_code_hash      text not null unique
                          check (device_code_hash ~ '^[0-9a-f]{64}$'),
  user_code             text not null unique
                          check (user_code ~ '^[BCDFGHJKLMNPQRSTVWXZ]{8}$'),
  machine_label         text not null default ''
                          check (char_length(machine_label) <= 64),
  status                text not null default 'pending'
                          check (status in ('pending', 'approved', 'denied', 'consumed', 'expired')),
  approved_workspace_id uuid references public.workspaces (id) on delete cascade,
  pair_id               text,
  decided_by            text,
  decided_at            timestamptz,
  expires_at            timestamptz not null,
  attempts              integer not null default 0 check (attempts >= 0),
  last_polled_at        timestamptz,
  consumed_at           timestamptz,
  created_at            timestamptz not null default now(),
  -- An approval names the company it was approved into, and only an approval.
  constraint device_pairings_approval_names_a_company check (
    (status in ('approved', 'consumed')) = (approved_workspace_id is not null and pair_id is not null)
    or status = 'expired'
  )
);

comment on column public.device_pairings.approved_workspace_id is
  'The company the owner approved this Mac into. NULL while pending, denied, or expired before approval: a pending pairing belongs to no company, which is why this is not named workspace_id and the table is not a tenant table.';

create index if not exists device_pairings_expires_idx on public.device_pairings (expires_at);

alter table public.device_pairings enable row level security;
revoke all on table public.device_pairings from public, anon, authenticated;
create policy device_pairings_anon_deny on public.device_pairings
  for all to anon using (false) with check (false);
create policy device_pairings_authenticated_deny on public.device_pairings
  for all to authenticated using (false) with check (false);

-- WRONG CODES, COUNTED PER APPROVER. The user code is eight letters from a
-- twenty-letter alphabet (20^8, about 2.6e10). A signed-in owner who types
-- codes at the approval door is the only party who can guess one, and what a
-- right guess gets them is a stranger's Mac working for THEIR company — so the
-- guessing is capped per signed-in approver, per window, here where two tabs
-- cannot race it.
create table if not exists public.device_pairing_misses (
  actor        text not null check (char_length(actor) between 1 and 320),
  window_start timestamptz not null,
  misses       integer not null default 0 check (misses >= 0),
  primary key (actor, window_start)
);

alter table public.device_pairing_misses enable row level security;
revoke all on table public.device_pairing_misses from public, anon, authenticated;
create policy device_pairing_misses_anon_deny on public.device_pairing_misses
  for all to anon using (false) with check (false);
create policy device_pairing_misses_authenticated_deny on public.device_pairing_misses
  for all to authenticated using (false) with check (false);

-- START. Unauthenticated by design (the Mac has no credential yet), so it is
-- bounded here: expired rows older than a day are swept, and when the plane
-- already holds p_max_pending live pairings a new one is refused rather than
-- letting an anonymous caller grow the table without limit.
create or replace function public.device_pairing_start(
  p_device_code_hash text,
  p_user_code text,
  p_machine_label text,
  p_expires_at timestamptz,
  p_max_pending integer
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  live integer;
  new_id uuid;
begin
  delete from public.device_pairings
  where expires_at < now() - interval '1 day';

  select count(*) into live
  from public.device_pairings
  where status = 'pending' and expires_at > now();
  if live >= p_max_pending then
    return jsonb_build_object('ok', false, 'reason', 'busy');
  end if;

  insert into public.device_pairings (device_code_hash, user_code, machine_label, expires_at)
  values (p_device_code_hash, p_user_code, coalesce(p_machine_label, ''), p_expires_at)
  on conflict do nothing
  returning id into new_id;

  if new_id is null then
    return jsonb_build_object('ok', false, 'reason', 'collision');
  end if;
  return jsonb_build_object('ok', true, 'id', new_id);
end;
$$;

-- POLL. One row lock decides everything, so two polls racing on one approved
-- pairing cannot both be told "approved": the first flips it to consumed and
-- the second reads consumed. Every poll is counted; a pairing polled past
-- p_max_attempts, or past its expiry, is expired for good.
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

  -- approved: this poll, and only this poll, takes it.
  update public.device_pairings
  set status = 'consumed', consumed_at = now()
  where id = p.id and status = 'approved';
  return jsonb_build_object(
    'state', 'approved',
    'workspace_id', p.approved_workspace_id,
    'pair_id', p.pair_id
  );
end;
$$;

-- The per-approver wrong-code counter. Returns the misses in the current
-- window AFTER this call; p_increment false only reads.
create or replace function public.device_pairing_note_miss(
  p_actor text,
  p_window_seconds integer,
  p_increment boolean
)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  w timestamptz;
  n integer;
begin
  w := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  if p_increment then
    insert into public.device_pairing_misses (actor, window_start, misses)
    values (p_actor, w, 1)
    on conflict (actor, window_start) do update
      set misses = public.device_pairing_misses.misses + 1
    returning misses into n;
  else
    select misses into n from public.device_pairing_misses
    where actor = p_actor and window_start = w;
  end if;
  return coalesce(n, 0);
end;
$$;

-- DECIDE. Owner-only is enforced by the Edge handler before this is called
-- (requireOwnerMutation, browser session only); this function makes the
-- decision atomic and single-shot. An approval arms the workspace's existing
-- device-pair challenge with this pairing's device_code hash as the secret, in
-- the same transaction — so the only way to turn the approval into a
-- credential is the existing redeem, holding the device_code.
--
-- p_replace is true: the user is approving THIS Mac by its code, so a companion
-- pair left pending in the same company is superseded. The approval page says
-- so, and it says that a Mac already connected stops getting work once this
-- one redeems (one `cli_token_hash` per company).
create or replace function public.device_pairing_decide(
  p_user_code text,
  p_workspace_id uuid,
  p_decision text,
  p_actor text,
  p_pair_id text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  p public.device_pairings;
  armed boolean;
begin
  if p_decision not in ('approve', 'deny') then
    raise exception 'invalid device pairing decision';
  end if;

  select * into p from public.device_pairings
  where user_code = p_user_code
    and status = 'pending'
    and expires_at > now()
  for update;

  if p.id is null then
    return jsonb_build_object('state', 'not_found');
  end if;

  if p_decision = 'deny' then
    update public.device_pairings
    set status = 'denied', decided_by = p_actor, decided_at = now()
    where id = p.id;
    return jsonb_build_object('state', 'denied', 'machine_label', p.machine_label);
  end if;

  armed := public.begin_device_pair(p_workspace_id, p_pair_id, p.device_code_hash, p.expires_at, true);
  if armed is not true then
    return jsonb_build_object('state', 'workspace_not_found');
  end if;

  update public.device_pairings
  set status = 'approved',
      approved_workspace_id = p_workspace_id,
      pair_id = p_pair_id,
      decided_by = p_actor,
      decided_at = now()
  where id = p.id;
  return jsonb_build_object(
    'state', 'approved',
    'machine_label', p.machine_label,
    'expires_at', p.expires_at
  );
end;
$$;

-- Edge service_role only, the same lock as begin/redeem_device_pair.
revoke all on function public.device_pairing_start(text, text, text, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.device_pairing_start(text, text, text, timestamptz, integer) to service_role;
revoke all on function public.device_pairing_poll(text, integer, integer) from public, anon, authenticated;
grant execute on function public.device_pairing_poll(text, integer, integer) to service_role;
revoke all on function public.device_pairing_note_miss(text, integer, boolean) from public, anon, authenticated;
grant execute on function public.device_pairing_note_miss(text, integer, boolean) to service_role;
revoke all on function public.device_pairing_decide(text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.device_pairing_decide(text, uuid, text, text, text) to service_role;
