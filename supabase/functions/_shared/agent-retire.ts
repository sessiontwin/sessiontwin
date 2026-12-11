/**
 * Retiring an employee — the pure half of workspace `retire_agent`.
 *
 * WHY THIS EXISTS. The plane could hire (`hire_agent`, `employee_create`) and
 * had no way to let anyone go. Measured 2026-09-28: live-smoke's "Smoke Hire"
 * fixture, hired once per run and never removed, had accumulated 44 rows on the
 * live workspace — every one of them a live employee to every reader, and 44 of
 * the 80 rows the OS brief's agents read is capped at.
 *
 * RETIRED, NEVER DELETED. The same rule `retire_repo`, `skill_retire` and
 * `schedule_retire` follow: missions, verdicts, chat and skill grants written
 * by or about this employee must keep resolving a name. Retiring is ONE
 * single-row update: `status: "archived"`, `hire_phase: "retired"`. Nothing
 * else on the row changes, so the step back is the same size.
 *
 * WHY `archived` AND NOT A NEW STATUS WORD. Every liveness reader on this plane
 * already keys on `status !== "archived"` — `teamFromAgents` (hired), the
 * free-plan cap in `hire_agent` / `employee_create`, `activeHireableAgents`
 * (routing), `social-lead-edge`, the one-lead-per-department unique index,
 * the SPA's `hiredEmployees`. A new word would have had to be taught to each of
 * them, and the one it was not taught to would keep counting a retired
 * employee as staff. `archived` is already refused everywhere.
 *
 * WHY `hire_phase: "retired"`. `archived` alone is already worn by two other
 * rows: `archived`/`provisioning` is `employee_create`'s commit marker for an
 * employee being built RIGHT NOW, and `archived`/`failed` is a hire that never
 * happened. The phase is what tells a reader — and `restore_agent` — which of
 * the three this row is.
 *
 * RESTORE IS RETIRE RUN BACKWARDS, AND ONLY THAT. `restore_agent` flips a row
 * that is `archived`/`retired` — and no other archived row — back to
 * `active`/`ready`. That is the exact inverse: the only live state any writer
 * on this plane produces is `active`/`ready` (`hire_agent`'s insert,
 * `employee_create`'s commit), and retire refuses the one archived row that is
 * mid-flight, so the row retire flipped was `active`/`ready` before it. A
 * failed hire (`archived`/`failed`) and a row being built
 * (`archived`/`provisioning`) are refused: restoring either would mint an
 * employee nobody finished hiring. Coming back onto the team takes a seat, so
 * the handler runs the free-plan cap `hire_agent` runs, in the same words.
 */

export const RETIRED_STATUS = "archived";
export const RETIRED_HIRE_PHASE = "retired";
/** What retire overwrote — the only live state this plane writes. */
export const RESTORED_STATUS = "active";
export const RESTORED_HIRE_PHASE = "ready";

export type AgentRow = Record<string, unknown>;

/* ── THE FREE PLAN'S ONE SEAT ───────────────────────────────────────────────
 *
 * One definition of "holds a seat" and one refusal, for every door that can
 * put a live employee on a free company — `hire_agent`, `employee_create`
 * (before and after provisioning) and `restore_agent` — and for the plane
 * fake's copy of the trigger. Until register W3 the predicate was pasted at
 * four sites in workspace/index.ts, a fifth in the fake, and the sentence
 * written out in full at four of them beside a constant nobody used.
 *
 * The database has the last word: `agents_free_plan_one_live`
 * (20260929150000) refuses a second live row under a lock. These are the
 * fast, readable refusal each door gives before it writes, and the predicate
 * is the trigger's, word for word: `coalesce(status, 'active') <> 'archived'
 * and coalesce(hire_phase, 'ready') <> 'failed'` — `??` is coalesce.
 */

/* The way out that is not a payment is named too (2026-10-10): retiring
 * frees the one seat, and the employee card in People offers it to the owner
 * (EmployeeDetailView's RetireEmployeeControl → `retire_agent`). */
export const FREE_AGENT_CAP_SENTENCE =
  "Free plan: 1 employee. Upgrade to the company for unlimited employees,"
  + " or retire your current employee from People to hire a different one."
  + " Claude and Cursor tokens stay on your subscription.";

/** True when this row holds a seat: not archived (retired, provisioning or a
 *  failed hire's marker), and not a hire that failed. */
export function isLiveAgent(row: AgentRow | null | undefined): boolean {
  return String(row?.status ?? "active") !== "archived"
    && String(row?.hire_phase ?? "ready") !== "failed";
}

/**
 * The free plan's refusal when someone on `team` already holds its one seat,
 * else null. `except` is the row being written, left out of the count the way
 * the trigger leaves out `new.id` — `employee_create` checks again after
 * provisioning, when its own row is already in the table.
 */
export function freeSeatRefusal(
  team: AgentRow[],
  except?: unknown,
): { error: string; reason: "free_agent_cap" } | null {
  const taken = team.some((a) => (except == null || String(a.id) !== String(except)) && isLiveAgent(a));
  return taken ? { error: FREE_AGENT_CAP_SENTENCE, reason: "free_agent_cap" } : null;
}

export type RetireDecision =
  | { kind: "not_found" }
  | { kind: "already_retired"; row: AgentRow }
  | { kind: "not_live"; row: AgentRow; phase: string }
  | { kind: "refuse_provisioning"; row: AgentRow }
  | { kind: "retire"; row: AgentRow; patch: { status: string; hire_phase: string; updated_at: string } };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The agent id off a request body, or null when it is not a uuid. */
export function retireAgentId(value: unknown): string | null {
  const s = typeof value === "string" ? value.trim() : "";
  return UUID_RE.test(s) ? s : null;
}

/** True when this row is a retired employee (as opposed to any other archived row). */
export function isRetiredAgent(row: AgentRow | null | undefined): boolean {
  return !!row
    && String(row.status || "") === RETIRED_STATUS
    && String(row.hire_phase || "") === RETIRED_HIRE_PHASE;
}

/**
 * What `retire_agent` does with the row it read. The row must already have been
 * read workspace-scoped (`.eq("workspace_id", …)`); this function does not
 * re-check tenancy, it decides the transition.
 */
export function retireAgentDecision(
  row: AgentRow | null | undefined,
  nowIso: string,
): RetireDecision {
  if (!row) return { kind: "not_found" };
  const status = String(row.status || "active");
  const phase = String(row.hire_phase || "ready");
  if (status === RETIRED_STATUS) {
    if (phase === RETIRED_HIRE_PHASE) return { kind: "already_retired", row };
    /* An employee being created right now. Writing here would race
     * `employee_create`'s final flip to active/ready — which would then
     * silently un-retire it — so it is refused rather than half-done. */
    if (phase === "provisioning") return { kind: "refuse_provisioning", row };
    /* A failed hire (or any other archived row) is already not an employee.
     * Nothing to retire, nothing written. */
    return { kind: "not_live", row, phase };
  }
  return {
    kind: "retire",
    row,
    patch: { status: RETIRED_STATUS, hire_phase: RETIRED_HIRE_PHASE, updated_at: nowIso },
  };
}

export type RestoreDecision =
  | { kind: "not_found" }
  | { kind: "not_retired"; row: AgentRow }
  | { kind: "not_restorable"; row: AgentRow; phase: string }
  | { kind: "restore"; row: AgentRow; patch: { status: string; hire_phase: string; updated_at: string } };

/**
 * What `restore_agent` does with the row it read (workspace-scoped by the
 * caller, as for retire). Only a RETIRED row is restored; the patch sets back
 * exactly the two columns retire wrote, plus `updated_at`.
 */
export function restoreAgentDecision(
  row: AgentRow | null | undefined,
  nowIso: string,
): RestoreDecision {
  if (!row) return { kind: "not_found" };
  const status = String(row.status || "active");
  if (status !== RETIRED_STATUS) return { kind: "not_retired", row };
  const phase = String(row.hire_phase || "ready");
  if (phase !== RETIRED_HIRE_PHASE) return { kind: "not_restorable", row, phase };
  return {
    kind: "restore",
    row,
    patch: { status: RESTORED_STATUS, hire_phase: RESTORED_HIRE_PHASE, updated_at: nowIso },
  };
}

/**
 * Why this agent row may not be given work, or null when it may.
 *
 * `start_machine_mission` and `founder_instruct` read the agent named in the
 * body and went straight on to `reserve_mission_run`, so a retired employee, a
 * hire that never happened and a row `employee_create` is still building each
 * had a run reserved and a mission queued (audit F17, 2026-09-29);
 * `start_fleet_mission` did the same for a fleet (audit F8). `outcome` is what
 * the refusal says did not happen at that door.
 * `employee_chat` already refused the same rows ("agent is not active"); this
 * is that rule for the doors that spend a run, in words the user can act on. A
 * failed hire can be `status: "failed"` as well as `archived`/`failed`, so
 * both are read.
 */
export function agentTakesNoWork(
  row: AgentRow | null | undefined,
  outcome = "nothing was started",
): string | null {
  if (!row) return null;
  const status = String(row.status || "active");
  const phase = String(row.hire_phase || "ready");
  if (isRetiredAgent(row)) {
    return `That employee is retired, so ${outcome}. Restore them first.`;
  }
  if (phase === "provisioning") {
    return `That employee is still being hired, so ${outcome}.`;
  }
  if (status === RETIRED_STATUS || status === "failed" || phase === "failed") {
    return `That employee was never hired, so ${outcome}.`;
  }
  return null;
}

/** The fields of an agent row a retire response may show. */
export function publicRetiredAgent(row: AgentRow | null | undefined) {
  return {
    id: row?.id != null ? String(row.id) : null,
    display_name: typeof row?.display_name === "string" ? row.display_name : null,
    status: row?.status != null ? String(row.status) : null,
    hire_phase: row?.hire_phase != null ? String(row.hire_phase) : null,
  };
}
