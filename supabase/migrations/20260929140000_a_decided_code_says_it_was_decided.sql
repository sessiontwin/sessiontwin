-- 2026-09-29 · A code the user already decided says it was decided (audit F175).
--
-- `device_pairing_decide` looked only for a PENDING, unexpired row, so every
-- code the user had already approved or denied answered 'not_found'. The approval
-- commits, the answer is lost (or it landed in another tab), and the user presses
-- Deny "to be safe": the handler counted a wrong guess against them and told
-- them "No Mac is waiting with that code … codes expire", so the user believed
-- nothing was approved while the Mac collected its credential.
--
-- Now, when no pending row matches, the row is read by its code whatever its
-- status, and a decision is named — but ONLY to the company it concerns:
--
--   'approved' / 'consumed' into p_workspace_id   -> 'already_approved'
--   'denied' by this same approver (p_actor)      -> 'already_denied'
--   anything else                                  -> 'not_found', as before
--
-- A different company's owner typing a used code still learns nothing about
-- it. Nothing is written on these paths: a late Deny does not undo an
-- approval (the page sends them to Settings → Connections to cut the Mac off).
-- Everything else is 20260927120000's body, unchanged.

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
  d public.device_pairings;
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
    select * into d from public.device_pairings
    where user_code = p_user_code;
    if d.id is not null and d.status in ('approved', 'consumed') and d.approved_workspace_id = p_workspace_id then
      return jsonb_build_object(
        'state', 'already_approved',
        'machine_label', d.machine_label,
        'decided_at', d.decided_at,
        'collected', d.status = 'consumed'
      );
    end if;
    if d.id is not null and d.status = 'denied' and d.decided_by = p_actor then
      return jsonb_build_object(
        'state', 'already_denied',
        'machine_label', d.machine_label,
        'decided_at', d.decided_at
      );
    end if;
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

revoke all on function public.device_pairing_decide(text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.device_pairing_decide(text, uuid, text, text, text) to service_role;
