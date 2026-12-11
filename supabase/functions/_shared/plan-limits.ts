/**
 * WHICH PLANS CAP STARTED RUNS — one answer, because there were three.
 *
 * `runs_limit` is a stored column, written exactly once: the signup INSERT
 * (workspace/index.ts, `internal ? null : FREE_PLAN_STARTED_RUNS` = 3) and the
 * founder seed script. No upgrade path rewrites it — `upgradeWorkspaceToPro`
 * patches `{plan: "pro", stripe_*}` and the webhook patches `{plan, stripe_*}`,
 * neither touches the column — and there is no trigger on `workspaces`.
 *
 * So the gate that spends the money read a number written before the customer
 * paid. `reserve_mission_run`'s WHERE was
 *
 *     plan = 'founder' or runs_limit is null or runs_used < runs_limit
 *
 * and a workspace on `pro` with `runs_limit = 3, runs_used = 3` matched none of
 * the three. The user paid, checkout succeeded, `plan` became `pro`, and every run
 * after their third was refused 402 "Free plan limit reached" — naming a plan the user
 * no longer had, on a screen (`usageDisplay`, `planSummary`) that told them the user
 * had unlimited runs.
 *
 * The plane this product LEFT had it right. base44/shared/billing.js:124:
 *
 *     const limit = plan === "pro" ? null : FREE_RUNS_PER_MONTH;
 *
 * — DERIVED from the plan word, every time it is asked. The Supabase port turned
 * that derivation into a column and dropped the re-derivation. The employee cap
 * beside it was ported the other way (workspace/index.ts derives it live from
 * `plan === "free"`), which is why paying lifted the employee cap and not the
 * run cap.
 *
 * Deriving is also the self-correcting choice: the webhook writes `plan` back to
 * `free` when a subscription is cancelled or deleted, so a lapsed customer is
 * capped again with no second column to remember to reset.
 *
 * `runs_limit is null` stays in the SQL as well — that is how the founder seed
 * and internal signups are unlimited, and it predates the plan words.
 */

/**
 * THE PLAN WORD, READ ONE WAY (register E8).
 *
 * A workspace row with no plan word is the founder's own: the column predates
 * the plan words and signup always writes one. That default, and "is this the
 * free plan", were spelled out by hand at fourteen sites across workspace,
 * billing, report, os-snapshot, this file and model-lane-allowance; they
 * agreed, and nothing kept them agreeing. Every reader asks here, and
 * `one-reading-of-the-plan-word.test.mjs` refuses a hand-spelled copy.
 */
export const DEFAULT_PLAN = "founder";

/** The plan this workspace is on — `founder` when the row names none. */
export function planOf(ws: { plan?: unknown } | null | undefined): string {
  return String(ws?.plan || DEFAULT_PLAN);
}

/** True only on the exact word `free`: the plan that caps employees, runs and model calls. */
export function isFreePlan(ws: { plan?: unknown } | null | undefined): boolean {
  return planOf(ws) === "free";
}

/** Plan words that do not cap started runs. Mirrored in SQL — see below. */
export const UNLIMITED_RUN_PLANS = Object.freeze(["founder", "pro"] as const);

/**
 * The SQL half lives in `reserve_mission_run`
 * (supabase/migrations/20260824113000_paying_for_pro_lifts_the_run_cap.sql) and
 * cannot import this file. The two are pinned together by
 * supabase/test/paying-for-pro-lifts-the-run-cap.test.mjs, the same way
 * MACHINE_CLAIM_CAP is pinned across claim.ts, machine-claim.js and its
 * migration. A third copy is a red suite, not a drift.
 */
export function planHasUnlimitedRuns(plan: unknown): boolean {
  return (UNLIMITED_RUN_PLANS as readonly string[]).includes(String(plan || ""));
}

/**
 * The period a started-run count belongs to — UTC `YYYY-MM`.
 *
 * Mirrors `monthKey()` in base44/shared/billing.js and the
 * `to_char(timezone('utc', now()), 'YYYY-MM')` inside `reserve_mission_run`
 * (migrations/20260824140000). All three are pinned together by
 * supabase/test/the-free-plan-month-actually-ends.test.mjs.
 */
export function monthKey(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Started runs spent IN THIS PERIOD.
 *
 * `runs_used` is a raw counter and `runs_month_key` says which month it counts.
 * A stale key — or a null one, on every row that existed before the column did —
 * means the count is from a period that has ended, and this period's count is
 * zero. base44/shared/billing.js has always read it this way
 * (`ws.runs_month_key === mk ? runs_this_month : 0`); the Supabase port took the
 * counter and left the key behind, so "3 started runs per month" never reset and
 * a free trial became one-shot.
 *
 * Every SURFACE must apply this too, not just the gate: between the 1st of the
 * month and them first run of it the stored counter still holds last month's
 * three, and a meter printing 3/3 over a workspace that has three runs available
 * is the same lie the reset was written to end.
 */
export function runsUsedThisPeriod(
  ws: { runs_used?: unknown; runs_month_key?: unknown } | null | undefined,
  now: Date = new Date(),
): number {
  if (String(ws?.runs_month_key || "") !== monthKey(now)) return 0;
  return Math.max(0, Number(ws?.runs_used || 0));
}

/**
 * Does this workspace row still have a started run to spend? The JS mirror of
 * the WHERE clause, so the rule is executable in a test that has no Postgres.
 */
export function workspaceHasRunLeft(
  ws:
    | { plan?: unknown; runs_used?: unknown; runs_limit?: unknown; runs_month_key?: unknown }
    | null
    | undefined,
  now: Date = new Date(),
): boolean {
  if (planHasUnlimitedRuns(ws?.plan)) return true;
  if (ws?.runs_limit == null) return true;
  // Spent IN THIS PERIOD, not since signup — the month in "3 runs per month".
  return runsUsedThisPeriod(ws, now) < Number(ws?.runs_limit);
}

/**
 * THE ALLOWANCE, AS ONE OBJECT — so no surface builds its own from the column.
 *
 * `runs_limit` is written once at signup and never rewritten (see above), so any
 * surface that echoes it raw tells a paying customer the user is capped at 3. The
 * browser was fixed first; `report status` — the thing their linked WORKER prints,
 * on the machine that actually does the work — still said "0 of 3 remaining"
 * while `reserve_mission_run` was granting every run. Two answers to one
 * question about money, in the direction that makes a paying customer think the user
 * is out of what the user bought.
 *
 * `limit` and `remaining` are NULL on an unlimited plan rather than a large
 * number: an unlimited allowance has no limit, and inventing one is the same
 * class of lie as the column was.
 */
export function runsAllowance(
  ws: { plan?: unknown; runs_used?: unknown; runs_limit?: unknown; runs_month_key?: unknown } | null | undefined,
  now: Date = new Date(),
) {
  const plan = planOf(ws);
  const unlimited = planHasUnlimitedRuns(plan) || ws?.runs_limit == null;
  const used = runsUsedThisPeriod(ws, now);
  const limit = unlimited ? null : Number(ws?.runs_limit);
  return {
    plan,
    used,
    limit,
    unlimited,
    remaining: limit == null ? null : Math.max(0, limit - used),
    month_key: monthKey(now),
    unit: "started_run" as const,
    counted_at: "mission_enqueue" as const,
  };
}

/**
 * The refusal a founder reads when the cap fires — naming the plan the user is
 * actually on. It said "Free plan limit reached" to every plan, which is how a
 * paying customer was told to upgrade to the plan the user was already paying for.
 */
export function runCapRefusal(plan: unknown): string {
  const word = String(plan || "").trim();
  if (!word) return "Started-run limit reached for this workspace";
  return `Started-run limit reached on the ${word} plan`;
}

/**
 * WHAT THE USER CAN DO ABOUT A REFUSED RUN — the `blocked.do` beside
 * `runCapRefusal`, by the plan the row is actually on.
 *
 * All three reserve sites (`start_machine_mission`, `start_fleet_mission`,
 * `advance`) said "Founder plan should be unlimited — check workspaces.plan" to
 * every plan. To a FREE customer at their cap — the one person who meets this
 * refusal by design — that is an operator's note about a database column, and
 * it hides the two things that are true: Pro lifts the cap, and the free
 * plan's count resets when the month turns (`runsUsedThisPeriod`, UTC). The
 * founder-plan diagnostic stays, but only where the plan really is founder: a
 * founder row is unlimited (`UNLIMITED_RUN_PLANS`), so a refusal there IS a
 * row to check. Pro is unlimited too, so a refusal there is a defect and says
 * so rather than sending a paying customer to the upgrade the user already bought.
 * Pinned by `the-money-path-walks-from-an-invite-to-a-paid-fourth-run.test.mjs`
 * (the free arm, through the real handler) and
 * `a-refused-run-names-the-remedy-for-their-plan.test.mjs` (every arm).
 */
export function runCapRemedy(ws: { plan?: unknown } | null | undefined): string {
  const plan = planOf(ws);
  if (isFreePlan(ws)) {
    return "Upgrade to Pro in Settings → Plan — Pro has no started-run cap. "
      + "Or wait: the free plan's started runs reset when the month turns (UTC).";
  }
  if (plan === "founder") return "Founder plan should be unlimited — check workspaces.plan";
  if (plan === "pro") {
    return "Pro has no started-run cap, so this refusal is a fault, not your limit — nothing was "
      + "started or counted. Retry; if it repeats, this workspace's plan row needs checking.";
  }
  return `Started runs on the ${plan} plan are capped and reset when the month turns (UTC); `
    + "Settings → Plan shows the plan and its limit.";
}
