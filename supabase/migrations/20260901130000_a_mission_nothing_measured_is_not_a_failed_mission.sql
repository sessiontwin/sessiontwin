-- A MISSION NOTHING MEASURED IS NOT A FAILED MISSION.
--
-- MEASURED 2026-08-31. The VERDICT vocabulary has four words — PASS, FAIL,
-- INCONCLUSIVE, ABANDONED. The mission STATUS vocabulary has three —
-- `completed`, `failed`, `refused` — and none of them means "not graded". So a
-- runtime INCONCLUSIVE closes as `failed`: the Missions list says **Failed**
-- and Mission Detail says **INCONCLUSIVE**, for the same mission, at the same
-- moment. Two surfaces contradicting each other, and the one the founder scans
-- first is the wrong one. §38: Failed means FAILED. That said failed about work
-- nothing measured.
--
-- This file adds the fourth status word to `public.close_mission` and does
-- nothing else.
--
-- ── ONE WORD. `inconclusive`. NOT `abandoned`. ──────────────────────────────
--
-- `abandoned` was considered as a second new status and REFUSED, for a reason
-- that is already written down one migration over: `20260821170000_bounded_
-- claims.sql:33` transitions a capped mission — one "claimed and abandoned 3x"
-- — to status `failed`. Adding `abandoned` as a status would put two opposite
-- meanings on one word inside the same vocabulary, which is exactly the live
-- collision at `stwin/src/fleet/coordinator.js:472`, where a fleet phase ends
-- ABANDONED for a parent contract that WAS measured and FAILED. One word, added
-- once. A future migration that wants `abandoned` has to resolve that collision
-- first; it is not resolved here and must not be smuggled in as a fifth word.
--
-- ── LOWERCASE. THE ASYMMETRY IS THE POINT. ─────────────────────────────────
--
-- Statuses are lowercase, verdict words are uppercase. `'INCONCLUSIVE'` as a
-- close status stays REFUSED by this function, and the check below is a plain
-- `not in` over exact literals — no `lower()`, no `initcap`, nothing that would
-- quietly accept a verdict word where a status belongs. The two vocabularies
-- mirror each other and are still telling you which one you are holding.
--
-- ── WHY A NEW FILE AND NOT AN EDIT TO 20260824090000 ───────────────────────
--
-- The migrations directory is append-only, and nothing in this tree can ask the
-- hosted project what it has already applied. `20260824090000_a_row_of_nulls_
-- is_not_a_yes.sql` has been pushed; editing line 114 in place would change a
-- file the live database believes it has already run, and the change would
-- reach production only by luck. Forward-only, always.
--
-- ── THIS FUNCTION IS THE ONLY GATE, AND THAT IS VERIFIED, NOT ASSUMED ───────
--
-- `missions.status` is `text not null default 'running'` with NO CHECK
-- constraint (`20260812190000_control_plane.sql:70`), and `public.missions`
-- carries no CHECK constraint on any column and no trigger at all. Checked in
-- the throwaway cluster with
--
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--    where conrelid = 'public.missions'::regclass and contype = 'c';
--   select tgname from pg_trigger
--    where tgrelid = 'public.missions'::regclass and not tgisinternal;
--
-- and both answered zero rows on 2026-08-31, on the cluster
-- `scripts/migrations-apply-check.sh` builds from empty. So the allow-list in
-- this function body is the
-- ONLY thing in the database that decides which words a mission's status may
-- take through the supported path. There is no belt behind this brace. Widening
-- it here widens it everywhere, and narrowing it here is the only place a
-- narrowing takes effect — which is why the guard is executed against all six
-- inputs by the gate rather than read off this text.
--
-- (What that does NOT say: an UPDATE issued as `service_role` straight at the
-- table still bypasses this function entirely. That has always been true and is
-- not changed here. The Edge is required to close through the RPC; this is the
-- gate on the supported path, not a constraint on the column.)
--
-- ── WHAT AN OLD CLIENT SEES: NOTHING. ──────────────────────────────────────
--
-- The set is only ADDED to. A deployed client that never sends the new word
-- takes byte-for-byte the same path it takes today: same predicate, same lease
-- comparison, same `status = 'running'` requirement, same null guard, same
-- summary fallback, same return type, same parameter names and defaults, same
-- grants. Executed against the six inputs on the gate's own cluster,
-- 2026-08-31: `'completed'`, `'failed'`, `'refused'` and `'inconclusive'` each
-- closed exactly one mission and released its lease; `'INCONCLUSIVE'`,
-- `'banana'` and `''` each raised `invalid close status` and left the mission
-- `running` with its lease held.
--
-- ── ONE RESIDUAL, MEASURED, AND DELIBERATELY NOT CHANGED HERE ──────────────
--
-- `p_status => NULL` does NOT reach the raise. `null not in (…)` is NULL, not
-- true, so the `if` is not taken and the UPDATE runs; it dies on
-- `missions.status`'s NOT NULL with
--
--   ERROR:  null value in column "status" of relation "missions"
--           violates not-null constraint
--
-- Measured on this cluster, 2026-08-31. It still FAILS CLOSED — the mission was
-- left `running` with its lease held, exactly as for `'banana'` — but it fails
-- on a different statement with a different message, and that message is NOT
-- the one `report/index.ts` matches by name. This is pre-existing behaviour,
-- identical before and after this file, and it is left alone ON PURPOSE:
--
--   · Adding `or p_status is null` would change what an old client sending NULL
--     sees, which is precisely the byte-for-byte promise above.
--   · It would also make `report/index.ts`'s two-deploy-window branch fire for
--     a NULL status and answer 'close_mission does not accept status "null"
--     yet' — a false explanation, which is the exact failure mode this whole
--     change exists to end.
--
-- Nothing can send NULL today: `report/index.ts:1060` refuses anything outside
-- the four words with a 400 before the RPC is reached. If a future caller can,
-- the fix is a NULL branch with its OWN message, in its own migration, agreed
-- with whoever owns the handler — not a quiet widening of this one.
--
-- ── THE EXCEPTION MESSAGE IS LOAD-BEARING AND IS NOT TOUCHED. ──────────────
--
-- `supabase/functions/report/index.ts` matches `/invalid close status/i` on the
-- error text to answer the two-deploy window by name instead of blaming the
-- lease. It is a plpgsql `raise exception`, so the string is the only thing
-- that crosses the wire. `'invalid close status'` is kept verbatim. Rewording
-- it — even to mention the new word — would make that branch fall through to
-- "close refused — lost lease or already closed", which is false twice over:
-- the lease is fine and the mission is not closed. A worker reading that retries
-- against a lease it still holds, for ever.
--
-- ── THE NEW WORD IS NOT A SPECIAL CASE ─────────────────────────────────────
--
-- It is a member of the allow-list and nothing more. It gets the same lease
-- check (`lease_holder = p_lease_digest`), the same one-shot close
-- (`status = 'running'`, so the second close of the same mission touches no row),
-- and the same row-of-nulls guard from 20260824090000 — a close that changed
-- nothing answers NULL, never a composite of nulls the Edge could read as
-- success. There is no branch anywhere in this body that asks WHICH status it
-- was handed after the allow-list; a widened door with a narrow room behind it
-- would be worse than a narrow door, and there is no room behind this one.
--
-- ── BODY COPIED VERBATIM FROM 20260824090000. ONE LINE DIFFERS. ────────────
--
-- Diff against that file's `close_mission`, in full:
--
--   -  if p_status not in ('completed', 'failed', 'refused') then
--   +  if p_status not in ('completed', 'failed', 'refused', 'inconclusive') then
--
-- Everything else — parameter names, the `text default null`, the return type,
-- `security definer`, the pinned `search_path` — is unchanged, which is also
-- what `create or replace` requires (42P13).
--
-- NOT_MEASURED: production. This file has touched nothing until the founder
-- runs `supabase db push`. Written, not applied.

create or replace function public.close_mission(
  p_mission_id uuid,
  p_workspace_id uuid,
  p_lease_digest text,
  p_status text,
  p_summary text default null
)
returns public.missions
language plpgsql
security definer
set search_path = public
as $$
declare
  m public.missions;
begin
  -- The four-word close vocabulary. `inconclusive` mirrors the verdict word
  -- INCONCLUSIVE and means the verifier could not tell — which is not a
  -- failure, and until 2026-08-31 had nowhere to land but `failed`.
  -- Lowercase only: 'INCONCLUSIVE' is a verdict word, not a status, and is
  -- refused here on purpose.
  -- Message text unchanged since 20260812193000 — report/index.ts reads it.
  if p_status not in ('completed', 'failed', 'refused', 'inconclusive') then
    raise exception 'invalid close status';
  end if;

  update public.missions
  set
    status = p_status,
    lease_holder = null,
    leased_at = null,
    updated_at = now(),
    summary = coalesce(p_summary, summary, p_status)
  where id = p_mission_id
    and workspace_id = p_workspace_id
    and lease_holder = p_lease_digest
    and status = 'running'
  returning * into m;

  -- The lease is gone, or the mission already closed. Either way this close
  -- changed nothing and must not be reported as one.
  if m.id is null then
    return null;
  end if;

  return m;
end;
$$;

comment on function public.close_mission(uuid, uuid, text, text, text) is
  'Closes a leased mission and releases its lease, in one statement. The status must be one of exactly four lowercase words — completed, failed, refused, inconclusive — and `inconclusive` was added 2026-08-31 because a runtime INCONCLUSIVE had nowhere to land but `failed`, so the Missions list said Failed about work nothing had measured while Mission Detail said INCONCLUSIVE for the same mission. Uppercase is refused: verdict words are uppercase, statuses are lowercase, and the asymmetry tells you which vocabulary you are holding. `abandoned` is deliberately NOT a status — 20260821170000 already makes a mission "claimed and abandoned 3x" into `failed`, and a second meaning for that word is the collision at stwin/src/fleet/coordinator.js:472. missions.status carries no CHECK constraint and public.missions carries no trigger, so this allow-list is the only gate on the supported close path. The refusal text `invalid close status` is matched by supabase/functions/report/index.ts and must not be reworded. A close that matches no row — lost lease, wrong workspace, or already closed — returns NULL rather than a composite of nulls (20260824090000), for every status word alike. Residual, stated: p_status => NULL does not reach this raise (null not in (...) is NULL, not true) and instead fails on the column NOT NULL with a different message; it still changes no row, it is pre-existing and unchanged, and it is unreachable through report/index.ts, which refuses anything outside the four words before calling.';

-- Re-asserted for the same reason 20260824090000 gives: `create or replace` on
-- a function whose privileges were narrowed keeps them, and saying so here is
-- cheaper than remembering it. Same set as 20260812193000 / 20260824090000.
revoke all on function public.close_mission(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.close_mission(uuid, uuid, text, text, text) to service_role;
