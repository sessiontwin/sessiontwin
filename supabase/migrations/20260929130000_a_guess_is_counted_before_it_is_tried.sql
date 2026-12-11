-- 2026-09-29 · A guess is counted before it is tried (audit F86).
--
-- The approval doors (`device_code_lookup` / `_approve` / `_deny`) read the
-- wrong-code counter, then tried the code, then counted a miss — three round
-- trips. Sixty approvals sent at once all read "0 misses" before any of them
-- was counted, so fifty-nine wrong codes were tried against a cap of ten and
-- the right code, sixtieth in the same burst, bound the victim's Mac to the
-- guesser's company. The cap held only for requests sent one at a time.
--
-- The handler now RESERVES the attempt first, with
-- `device_pairing_note_miss(p_increment => true)` — one statement,
-- `insert … on conflict do update … returning`, so concurrent reservations
-- are serialised on the row and each sees its own count — and refuses when
-- the count it got is past the cap, BEFORE any code is tried. A code that
-- found its Mac hands the attempt back with this function, so an owner who
-- reads their code correctly is never charged for it.
--
-- Floored at zero, and a no-op when the window rolled over between the
-- reservation and the refund (there is then no row for this window): a lost
-- refund costs their one attempt, never the cap its meaning.

create or replace function public.device_pairing_refund_miss(
  p_actor text,
  p_window_seconds integer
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
  update public.device_pairing_misses
    set misses = greatest(misses - 1, 0)
    where actor = p_actor and window_start = w
    returning misses into n;
  return coalesce(n, 0);
end;
$$;

revoke all on function public.device_pairing_refund_miss(text, integer) from public, anon, authenticated;
grant execute on function public.device_pairing_refund_miss(text, integer) to service_role;
