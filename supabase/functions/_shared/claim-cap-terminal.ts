/**
 * Bounded claims — the honest terminal transition, shared by both sides of
 * the queue.
 *
 * A mission of a CAPPED kind at/over MACHINE_CLAIM_CAP with an expired (or
 * released) lease becomes status "failed", with the reason in `summary` — the
 * column every mission failure reason already uses (`close_mission` writes
 * `summary = coalesce(p_summary, summary, p_status)`).
 *
 * WHO CALLS IT, AND WHY IT MOVED HERE (2026-09-17). Until this file existed
 * the function lived in `report/index.ts` and ran in exactly two places: the
 * `pending` sweep and the `claim` sweep — both WORKER doors. That is the
 * right door for the third claim itself, and the wrong door for what comes
 * after it: a lease expires because the worker that held it DIED, and a dead
 * worker does not poll `pending`. Measured on HEAD 87cecb2 by reading the
 * `advance` tick (workspace/index.ts, `action === "advance"`): the governor
 * selected `id, status, done_when, goal, summary, leased_at, created_at` —
 * no `claim_count`, no `lease_holder` — so a mission the database had
 * already refused a fourth lease to was, on the governor's side, just a
 * `running` row that had gone quiet. `inflightDecision` then waited out
 * MISSION_STALLED_MS (60 minutes) and asked the founder "nothing here can
 * tell whether it is still working or the machine stopped" — a question
 * whose premise is false for that row: `claim_count >= 3` and an expired
 * lease are measured facts, `claim_mission_first`'s WHERE refuses the next
 * lease, and no worker can be working it. The objective then sat parked on
 * a Needs You card the rows had already answered.
 *
 * Silence is UNKNOWN and the stall path stays exactly as it is for silence.
 * The cap is not silence. The same UPDATE the worker door runs, run by the
 * governor before it judges the row as in flight, ends the false question:
 * the mission is failed at the cap with the cap's own sentence, the
 * ABANDONED outcome row lands (via `mission-outcome-write.ts`), and the next tick retries or escalates the
 * ordinary way — one automatic retry, then RECOVERY_EXHAUSTED for them. The
 * lifetime cap (`OBJECTIVE_LIFETIME_MISSION_CAP`) bounds the whole of it.
 *
 * THE KIND RE-CHECK IS `CLAIM_CAP_KINDS`, THE SAME LIST THE CLAIM SIDE READS.
 * It was `.eq("kind", MACHINE_QUEUE_KIND)`, hand-copied, and it did not follow
 * when 20260829180000 put scan_queue under the cap: a scan claimed and
 * abandoned three times was capped out of every queue and matched by no failure
 * UPDATE, so it stayed `running` for ever — on the mission kind that draws the
 * customer's first work map. fleet_queue is not in the list and this UPDATE
 * still cannot touch a fleet, which is the SQL's own exemption.
 *
 * Idempotent and race-safe the same way the lease grant is: every condition is
 * re-checked in the UPDATE's own WHERE (still running, still capped, lease
 * still expired/absent), so of two callers that both saw the row as eligible —
 * two workers, or a worker and the governor — one UPDATE matches and the other
 * matches nothing. A second call after the transition is a no-op — status is
 * no longer "running".
 *
 * THREE ANSWERS, NOT TWO (audit F150, 2026-09-29). This returned a boolean,
 * so "the database refused the UPDATE" and "another caller moved the row
 * first" were both `false`, and `advance` told the log a worker got there
 * first while the mission was still `running` and nobody had moved it. A
 * refusal is logged here (the database's sentence, to the function log only)
 * and answered "refused"; the caller says so in its own words.
 *
 * One copy. `bounded-claims.test.mjs` and
 * `a-finished-mission-leaves-exactly-one-outcome-row.test.mjs` grade THIS body,
 * and the two handlers are graded on calling it — a second hand-written copy
 * of the WHERE is the drift those tests exist to refuse.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import {
  CLAIM_CAP_KINDS,
  claimCapFailureSummary,
  MACHINE_CLAIM_CAP,
  MACHINE_CLAIM_TTL_MS,
} from "./claim.ts";
import { logInternalError } from "./client-error.ts";
import { writeMissionOutcome } from "./mission-outcome-write.ts";

/** "failed_at_cap" — this call moved the row; "no_row" — the WHERE matched
 * nothing (another caller moved it first, or it stopped being eligible);
 * "refused" — the database refused the UPDATE and the row is unchanged. */
export type ClaimCapTransition = "failed_at_cap" | "no_row" | "refused";

export async function failClaimCapExhausted(
  sr: SupabaseClient,
  workspaceId: string,
  mission: Record<string, unknown>,
  nowMs: number,
): Promise<ClaimCapTransition> {
  const leaseExpiredBefore = new Date(nowMs - MACHINE_CLAIM_TTL_MS).toISOString();
  const { data, error } = await sr
    .from("missions")
    .update({
      status: "failed",
      lease_holder: null,
      leased_at: null,
      summary: claimCapFailureSummary(mission.claim_count),
      updated_at: new Date(nowMs).toISOString(),
    })
    .eq("id", mission.id)
    .eq("workspace_id", workspaceId)
    .eq("source", "cli")
    .in("kind", CLAIM_CAP_KINDS)
    .eq("status", "running")
    .gte("claim_count", MACHINE_CLAIM_CAP)
    // "expired" includes a lease released back to the queue (leased_at null).
    .or(`leased_at.is.null,leased_at.lt.${leaseExpiredBefore}`)
    .select("id, agent_id, kind")
    .maybeSingle();
  /* A refused UPDATE committed nothing, so "not terminated" is the true
   * answer — and it is the only arm that must not go on to write an outcome
   * row for a mission that is still `running`. Branched on, not dropped —
   * and not folded into "no_row": nobody moved this row. */
  if (error) {
    logInternalError("claim-cap.transition", error);
    return "refused";
  }
  if (!data?.id) return "no_row";
  /* A capped mission is "claimed and abandoned 3x" — the bounded-claims
   * migration's own words — and no worker ledger exists for the verifier to
   * grade, so this is one of the terminal transitions that writes the
   * `mission_outcomes` row itself, as ABANDONED, through the ONE writer
   * (`mission-outcome-write.ts`, the same one `verify` uses). It counts
   * `human_touches` off `approvals` and carries no attempt_cost — every cost
   * column lands NULL. Idempotent on the unique mission_id; never throws; the
   * transition above is already committed. */
  await writeMissionOutcome(sr, {
    workspaceId,
    missionId: String(data.id),
    verdict: "ABANDONED",
    employeeId: data.agent_id,
    workflowKind: data.kind,
  });
  return "failed_at_cap";
}
