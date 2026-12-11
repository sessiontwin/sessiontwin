-- A WRONG-CODE COUNTER ONLY COUNTS (TECH-DEBT M9).
--
-- `device_pairing_note_miss` (20260927120000) had two paths: `p_increment
-- true` reserved an attempt, `false` only read the window's count. Since F86
-- (20260929130000) the approval doors reserve BEFORE the code is tried, and
-- the one caller (`functions/workspace/index.ts`, device_code_lookup /
-- _approve / _deny) always passes true. The read-only branch was reachable by
-- nobody, and still shipped as the thing a future caller would reach for — a
-- read-then-count that is exactly the race F86 closed.
--
-- The branch is gone. A call with `p_increment` anything but true is refused,
-- loudly, rather than charged a miss it did not ask for.
--
-- THE ARGUMENT STAYS, same types, so this is the same function and not an
-- overload. PostgREST resolves an RPC by its argument names, and the Edge and
-- the migrations ship on two commands (register M4): an Edge deployed before
-- this file sends `p_increment: true`, and so does the one deployed with it,
-- so either deploy order keeps the approval doors answering. Dropping the
-- argument is a drop + create — a new function, PUBLIC-executable until
-- revoked, and a 500 on every approval door for whichever Edge sends the
-- other set of names. That trade was not made here.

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
  if p_increment is distinct from true then
    raise exception 'device_pairing_note_miss only counts: the read-only branch was removed (TECH-DEBT M9) — reserve with p_increment => true'
      using errcode = '22023';
  end if;
  w := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.device_pairing_misses (actor, window_start, misses)
  values (p_actor, w, 1)
  on conflict (actor, window_start) do update
    set misses = public.device_pairing_misses.misses + 1
  returning misses into n;
  return n;
end;
$$;

revoke all on function public.device_pairing_note_miss(text, integer, boolean) from public, anon, authenticated;
grant execute on function public.device_pairing_note_miss(text, integer, boolean) to service_role;
