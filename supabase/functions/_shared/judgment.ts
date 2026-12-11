/** Map unanswered, founder-blocking Approval rows → OS Needs You judgment items. */

export function isMissingApprovalsRelation(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "").toLowerCase();
  return (
    code === "42P01"
    || code === "PGRST205"
    || msg.includes("schema cache")
    || msg.includes("could not find the table")
    || (msg.includes("approvals") && msg.includes("does not exist"))
  );
}

export type AnswerValidation =
  | { ok: true }
  | { ok: false; status: number; error: string; answer?: unknown; options?: string[] };

/** Founder answer checks before the answered=false CAS write. */
export function validateApprovalAnswer(
  approval: Record<string, unknown> | null | undefined,
  answerRaw: string,
): AnswerValidation {
  if (!approval) return { ok: false, status: 404, error: "no such approval" };
  if (approval.answered) {
    return { ok: false, status: 409, error: "already answered", answer: approval.answer };
  }
  // Trimmed and non-empty, as `create_approval` now stores them, so a card
  // raised with padded options before that is still answerable (audit F239).
  const options = Array.isArray(approval.options)
    ? approval.options.map((o) => String(o).trim()).filter(Boolean)
    : [];
  if (options.length && !options.includes(answerRaw)) {
    return {
      ok: false,
      status: 400,
      error: `answer must be one of: ${options.join(", ")}`,
      options,
    };
  }
  return { ok: true };
}

/**
 * Which approval kinds may interrupt the founder.
 *
 * Ported 2026-08-21 from base44/shared/founder-orchestrator.js
 * (FOUNDER_BLOCKING_APPROVAL_KINDS), whose reasoning carries forward:
 *
 *   `payment` was the only value for as long as money was the only thing a
 *   chain could not decide for itself. A Super Agent needs judgment on
 *   questions that cost nothing — an unverified close, a worker that vanished
 *   mid-flight, a department with nobody in it — and until `judgment` existed
 *   those questions had no channel. `judgment` is a THIRD value rather than a
 *   widening of `operational`, on purpose: `operational` is what `advance`
 *   writes for every routine worker question the Twin might answer, and
 *   promoting all of those into the founder's queue would fill the one list
 *   this product exists to keep short. A `judgment` row is a manager saying
 *   it is out of safe moves.
 *
 * The live plane never got this filter: judgmentFromApprovals filtered by
 * `!answered` alone and read `kind` nowhere, so every operational approval
 * entered Needs You and woke the founder. Measured 2026-08-21.
 */
export const FOUNDER_BLOCKING_APPROVAL_KINDS = Object.freeze(["payment", "judgment"]);

/** Raised by advance when reserve_mission_run refuses: the company has spent
 * every run on its plan and has stopped starting work. Workspace-level on
 * purpose — see the terminal-objective filter below. */
export const BILLING_EXHAUSTED_PATTERN = "billing: runs_exhausted";

/** The one kind this plane positively knows is routine worker traffic. */
export const OPERATIONAL_APPROVAL_KIND = "operational";

/**
 * One deliberate difference from the base44 predicate, 2026-08-21: base44's
 * `isFounderBlockingApproval` is a whitelist (`includes(approval.kind)`), so a
 * row with NO kind would never block there — safe on that plane because every
 * base44 writer stamps a kind. On this plane older rows may predate the `kind`
 * column and a future writer may mint a kind this file has not heard of, so
 * the default flips: only a kind we positively know is routine
 * (`operational`) stays out of the queue. A missing or unknown kind is
 * FOUNDER-BLOCKING — fail toward waking them, never toward silence. A queue
 * that over-asks is an annoyance; a queue that silently swallows a real
 * decision is the fiction §38 forbids.
 */
export function isFounderBlockingApproval(
  approval: Record<string, unknown> | null | undefined,
): boolean {
  if (!approval || approval.answered) return false;
  const kind = approval.kind == null ? "" : String(approval.kind);
  if (FOUNDER_BLOCKING_APPROVAL_KINDS.includes(kind)) return true;
  if (kind === OPERATIONAL_APPROVAL_KIND) return false;
  // Missing or unknown kind: conservative — the user is interrupted, not bypassed.
  return true;
}

export function judgmentFromApprovals(
  approvals: Record<string, unknown>[],
  missions: Record<string, unknown>[] = [],
  /**
   * Objective ids that have reached a terminal state (cancelled / achieved /
   * failed). An escalation about one of these is NOT a live decision.
   *
   * 2026-08-21 · measured live: four `kind=judgment` escalations
   * ("This objective failed 2 times — approve another retry?") sat in Needs You
   * forever, each tied to an objective whose status was `cancelled`. Nothing
   * dismisses an approval when its objective ends, so the queue this product
   * exists to keep short filled with decisions about dead work. The DB row is
   * genuinely unanswered (no one decided it) and stays that way — inventing an
   * answerer is refused by `approvals_answered_by_check` (human|twin|policy),
   * correctly. The honest fix is to not SURFACE a moot decision, not to fake one.
   */
  terminalObjectiveIds: ReadonlySet<string> = new Set<string>(),
) {
  const byMission = new Map(
    (missions || []).map((m) => [String(m.id), m]),
  );
  /* Replaced 2026-08-21: this filter was `.filter((a) => !a.answered)` and
   * read `kind` nowhere, so operational approvals — routine worker questions
   * the Twin might answer — entered the founder's Needs You queue and drove
   * the "N decisions need you" headline. The kind gate below is the port of
   * base44/shared/founder-orchestrator.js's founder-blocking filter (see
   * isFounderBlockingApproval above for the one deliberate difference).
   * `open` is still computed separately so the withheld rows are counted,
   * never silently dropped. */
  const open = (approvals || []).filter((a) => !a.answered);
  const items = open
    .filter((a) => isFounderBlockingApproval(a))
    /* A decision about a terminal objective is dead work — never a Needs You
     * item. Payment is the exception, and not a cosmetic one: a payment
     * approval is a fact about the COMPANY, not about the objective that
     * happened to hit the wall first. Cancelling that objective does not
     * restore the runs, and hiding the question would leave them with a company
     * that has quietly stopped starting work and nothing on screen saying so.
     * Advance mints its billing question with objective_id null for the same
     * reason; this keeps a hand-written or older row from being swallowed. */
    .filter((a) =>
      !a.objective_id ||
      String(a.kind || "") === "payment" ||
      !terminalObjectiveIds.has(String(a.objective_id))
    )
    .map((a) => {
      const mission = a.mission_id ? byMission.get(String(a.mission_id)) : null;
      const opts = Array.isArray(a.options) && a.options.length
        ? a.options.map(String)
        : ["approve", "deny"];
      /* No default. NULL is "nobody assessed this" and reads "—" on the card;
       * it sorts where medium does, so the queue order is unchanged (F212). */
      const risk = a.risk ? String(a.risk) : null;
      const riskRank = risk === "high" ? 0 : risk === "low" ? 2 : 1;
      return {
        id: `approval:${a.id}`,
        kind: "approval",
        priority: riskRank,
        title: a.question,
        summary: mission?.goal || mission?.title || null,
        approval_id: a.id,
        mission_id: a.mission_id || null,
        /* The employee whose mission this asks about (E2, 2026-10-29). Without
         * it the office could only match an employee's LATEST mission, so a
         * card about any older one offered no "Talk to". Null when the
         * approval names no mission, or the mission names no employee. */
        agent_id: mission?.agent_id ? String(mission.agent_id) : null,
        objective_id: a.objective_id || null,
        case_id: null,
        options: opts,
        risk,
        pattern: a.pattern || null,
        cta: "decide",
        /* Was a hardcoded `{ step_count: 0 }`.
         *
         * Nothing ever overwrote it, and DecisionsView renders on
         * `d.evidence?.step_count != null` — which a literal 0 passes. So every
         * approval in Needs You stated, as a measured fact, "Evidence 0 steps":
         * the machine looked behind this decision for step evidence and found
         * none. It never looked. The approval builder does not read steps.
         *
         * `workspace/index.ts` already decided the right shape twelve hundred
         * lines away — "a failed or unattempted read leaves `step_count`
         * ABSENT" — and attaches a real count to the mission when it measured
         * one. `mission` is resolved on the first line of this map. So: report
         * the measured number when there is one, and say nothing when there is
         * not. §38 — an unmeasured thing is never reported as measured, and
         * zero is a measurement. */
        evidence: typeof mission?.step_count === "number"
          ? { step_count: mission.step_count as number }
          : {},
        citations: [
          { type: "approval", id: a.id },
          ...(a.mission_id ? [{ type: "mission", id: a.mission_id }] : []),
        ],
      };
    })
    .sort((a, b) => Number(a.priority) - Number(b.priority));

  return {
    items,
    primary: items[0] || null,
    count: items.length,
    /* Added 2026-08-21 with the kind gate. No non-blocking pending list
     * exists on either plane (grep-verified: base44's buildJudgmentQueue
     * drops operational rows entirely; this plane's only queue consumer is
     * workspace `os`), so no UI is invented here — but the wire must not
     * pretend the withheld rows do not exist. This count travels through the
     * `...judgmentBase` spread in workspace/index.ts, so a future surface can
     * render "N routine approvals running" without a server change. */
    non_blocking_count: open.length - items.length,
  };
}
