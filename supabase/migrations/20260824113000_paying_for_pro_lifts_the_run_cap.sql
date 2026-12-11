-- PAYING FOR PRO DID NOT LIFT THE RUN CAP.
--
-- `runs_limit` is a stored column with exactly two writers in the whole tree:
-- the signup INSERT (workspace/index.ts — `internal ? null : 3`) and
-- scripts/seed-founder.mjs. No upgrade path rewrites it. `upgradeWorkspaceToPro`
-- patches `{plan: "pro", stripe_customer_id, stripe_subscription_id}` and the
-- verified webhook patches `{plan, stripe_*, stripe_event_at}` — neither touches
-- the column, and there is no trigger on `workspaces`.
--
-- So this function, the gate that spends the money, read a number written before
-- the customer paid. A workspace on `pro` with `runs_limit = 3, runs_used = 3`
-- matched none of the three disjuncts, the function returned NULL, and every
-- caller answered 402 "Free plan limit reached" — naming a plan the user no longer
-- had, while `usageDisplay` and `planSummary` told them on screen that the user had
-- unlimited runs and Dashboard suppressed the upgrade CTA because the user was pro.
-- The user would have had no way to understand it.
--
-- This was LATENT until 20260824090000. Before that migration the function
-- returned a composite of nulls that PostgREST handed back as a truthy object,
-- so the cap never fired for anyone and this defect was invisible. Fixing the
-- row-of-nulls made the cap real — and would have made this one live for the
-- first time. The two must ship together.
--
-- THE FIX IS TO DERIVE, not to add a second writer. The plane this product left
-- had it right (base44/shared/billing.js: `limit = plan === "pro" ? null :
-- FREE_RUNS_PER_MONTH`), and the employee cap beside this one was ported that
-- way too, which is why paying lifted the employee cap and not the run cap.
-- Deriving is also self-correcting: the webhook writes `plan` back to `free` on
-- a cancelled or deleted subscription, so a lapsed customer is capped again with
-- no second column anyone must remember to reset.
--
-- The plan words are mirrored in functions/_shared/plan-limits.ts
-- (UNLIMITED_RUN_PLANS) and pinned to this literal by
-- supabase/test/paying-for-pro-lifts-the-run-cap.test.mjs, the same way
-- MACHINE_CLAIM_CAP is pinned across its three copies.
--
-- `runs_limit is null` stays: it is how the founder seed and internal signups
-- are unlimited, and it predates the plan words. The id guard from
-- 20260824090000 stays too — a refusal must still survive PostgREST.

create or replace function public.reserve_mission_run(p_workspace_id uuid)
returns public.workspaces
language plpgsql
security definer
set search_path = public
as $$
declare
  ws public.workspaces;
begin
  update public.workspaces
  set
    runs_used = runs_used + 1,
    updated_at = now()
  where id = p_workspace_id
    and (
      -- UNLIMITED_RUN_PLANS — functions/_shared/plan-limits.ts
      plan in ('founder', 'pro')
      or runs_limit is null
      or runs_used < runs_limit
    )
  returning * into ws;

  -- No row means the cap refused the run. Answer NULL so the refusal survives
  -- the trip through PostgREST (20260824090000).
  if ws.id is null then
    return null;
  end if;

  return ws;
end;
$$;

revoke all on function public.reserve_mission_run(uuid) from public, anon, authenticated;
grant execute on function public.reserve_mission_run(uuid) to service_role;
