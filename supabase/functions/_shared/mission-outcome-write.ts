/**
 * THE FIRST WRITER OF `mission_outcomes`.
 *
 * The table was created 2026-09-01 and its own comment has said "Nothing
 * writes it yet" ever since. This module is what ends that sentence, and every
 * decision in it is about NOT filling a column with a number nobody measured.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY THIS RUNS AT `verify` AND NOT AT `close`
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `morning/lib/run.js` calls `close` and THEN `verify`. At close time the
 * Verdict does not exist — `verdicts` has no row and `decideVerdictRow` has
 * not run — so a writer sitting at close would have to derive the outcome's
 * `verdict` column from `missions.status`, which is the worker's own account
 * of itself. That collapse is the exact defect 20260901090000 was written to
 * end (a runtime INCONCLUSIVE arriving as status "failed"), and re-introducing
 * it in the outcome ledger would make the ledger disagree with `verdicts`
 * about the same mission.
 *
 * At verify time the Verdict has been DECIDED from `mission_steps` by a party
 * that is not the executor, and this module copies that word. It never
 * computes one.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE THREE CLASSES OF COLUMN, AND THE RULE FOR EACH
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * 1. COPIED FROM A DECISION SOMEONE ELSE MADE — `verdict` (the decided word),
 *    `mission_id`, `workspace_id`, `employee_id`, `workflow_kind` (the
 *    mission's own `kind`, which is what "how the work was carried out"
 *    literally is on this plane: machine_queue, fleet_queue, scan_queue).
 *
 * 2. MEASURED HERE — `human_touches`, counted off `approvals` for this
 *    mission. Every interruption this product can cause goes through the one
 *    judgment queue, so counting that queue counts them all. A count that
 *    FAILED to read is not 0: `writeMissionOutcome` returns a named status and
 *    writes no row at all rather than record a mission as uninterrupted
 *    because a SELECT timed out.
 *
 * 3. MACHINE-REPORTED, THEREFORE NULLABLE — `cost_usd`, `tokens`,
 *    `wall_clock_seconds`. These come from `attempt_cost`, which
 *    `morning/lib/ledger.js:attemptCostEvidence` builds from the mission's own
 *    `BudgetConsumed` events and which the cloud stamps `machine_reported`,
 *    never `evidence_authenticated`. Absent means NULL, never 0 — and morning
 *    already refuses to send a partial sum (it withholds `usd` unless EVERY
 *    BudgetConsumed in the window measured one), so a number that arrives here
 *    is whole or absent.
 *
 * `tokens` is the SUM of input and output and is written ONLY when BOTH are
 * present. One of the two alone is not a smaller total, it is a different
 * quantity, and adding it to nothing would report a mission's token cost as
 * its output alone.
 *
 * `session_seconds` and `regressions` are always NULL and that is deliberate.
 * Nothing measures either. `regressions` was `not null default 0` until
 * 20260906123000 made it nullable for exactly this writer; see that migration
 * for why 0 there would have been the §38 fiction in the one column a founder
 * reads to decide whether the machine is safe to leave running.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * IT CANNOT BREAK A VERDICT
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Same contract as `recordModelLaneCall`: the whole body is inside one
 * try/catch, it resolves to a named status on every path, and the caller
 * awaits it AFTER the Verdict is committed. A failed outcome write must never
 * unwind the artifact it describes — the same rule the chat line and the
 * provenance note in `verify/index.ts` already follow.
 *
 * The swallow is NOT silent (rule 11): every failure returns a word, the
 * handler puts it on the wire as `outcome_recorded`, and a plane whose
 * migration has not been pushed reports `outcome_relation_missing` while the
 * Verdict is returned exactly as before.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { FLEET_QUEUE_KIND, SCAN_QUEUE_KIND } from "./mission-kinds.ts";
import { sliceChars } from "./char-length.ts";

export const MISSION_OUTCOMES_TABLE = "mission_outcomes";

/**
 * KINDS NO VERIFIER EVER GRADES, so the worker's close is the last word there
 * will be. `report` relabels a scan's `verify` step as the worker's own claim,
 * and no scan or fleet worker calls `verify` (morning's `run.js` is the only
 * caller of cloudVerify; `fleet.js` closes and stops). For these kinds —
 * and ONLY these — `report`'s close writes the outcome, as INCONCLUSIVE: the
 * table's own word for "a mission whose verifier could not run". For every
 * other kind the verifier follows the close, and writing at close would freeze
 * a word before the verifier's (the reason close writes nothing for them).
 * A kind that gains a verify path must leave this list in the same change.
 */
export const NEVER_VERIFIED_KINDS: readonly string[] = Object.freeze([SCAN_QUEUE_KIND, FLEET_QUEUE_KIND]);

export function closeIsTheLastWord(kind: unknown): boolean {
  return NEVER_VERIFIED_KINDS.includes(String(kind ?? ""));
}

/** Ceiling on the fallback interruption count. Hitting it returns UNKNOWN,
 *  never the ceiling — see `countHumanTouches`. */
export const HUMAN_TOUCH_CAP = 500;

/** The same closed four words as `verdicts.verdict`. A fifth is a migration. */
export const OUTCOME_VERDICTS = Object.freeze(
  ["PASS", "FAIL", "INCONCLUSIVE", "ABANDONED"] as const,
);

export type OutcomeVerdict = typeof OUTCOME_VERDICTS[number];

export const MISSION_OUTCOME_STATUSES = Object.freeze([
  "recorded",
  "already_recorded",
  "outcome_relation_missing",
  "outcome_write_failed",
  "outcome_no_client",
  "outcome_bad_input",
  "outcome_touches_unreadable",
] as const);

export type MissionOutcomeStatus = typeof MISSION_OUTCOME_STATUSES[number];

export type MissionOutcomeResult = {
  outcome_recorded: boolean;
  outcome_status: MissionOutcomeStatus;
};

export type MissionOutcomeRow = {
  workspace_id: string;
  mission_id: string;
  employee_id: string | null;
  workflow_kind: string | null;
  verdict: OutcomeVerdict;
  cost_usd: number | null;
  tokens: number | null;
  session_seconds: number | null;
  wall_clock_seconds: number | null;
  human_touches: number;
  regressions: null;
};

/** What `readMissionOutcomes` hands back: five columns, no computed field. */
export type MissionOutcomeRead = {
  /** `mission_outcomes.mission_id` */
  mission_id: string;
  /** `mission_outcomes.verdict` — PASS | FAIL | INCONCLUSIVE | ABANDONED */
  verdict: string;
  /** `mission_outcomes.human_touches` — NOT NULL DEFAULT 0, so 0 is measured */
  human_touches: number | null;
  /** `mission_outcomes.regressions` — NULLABLE; NULL is NOT MEASURED, not 0 */
  regressions: number | null;
  /** `mission_outcomes.created_at` */
  created_at: string;
};

export type AttemptCost = {
  usd?: unknown;
  input_tokens?: unknown;
  output_tokens?: unknown;
  wall_seconds?: unknown;
} | null | undefined;

/**
 * THE MACHINE'S COST IS THE MISSION'S ONLY WHEN ONE CLAIM RAN IT (audit
 * F251, 2026-09-29). `attempt_cost` covers the closing machine's own ledger
 * window. A mission claimed on Mac A, abandoned, and re-claimed on Mac B
 * arrives with Mac B's figures alone — and when the SAME Mac re-claims,
 * morning keeps the window open and sums both — so past one claim the number
 * means whichever of those happened. No machine attests that its window covers
 * every claim, so the cost columns are NULL (UNKNOWN), never a partial sum
 * stored permanently as the mission's total. `claim_count` absent or
 * unreadable is not "more than one": the one-claim path is unchanged.
 */
export function outcomeAttemptCost(claimCount: unknown, attemptCost: AttemptCost): AttemptCost {
  return Number(claimCount) > 1 ? null : attemptCost;
}

function isVerdict(v: unknown): v is OutcomeVerdict {
  return (OUTCOME_VERDICTS as readonly string[]).includes(String(v ?? ""));
}

/** A finite non-negative number, or null. Never a coerced 0. */
function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function int(v: unknown): number | null {
  const n = num(v);
  return n === null ? null : Math.round(n);
}

/**
 * The row, built from inputs and nothing else. PURE — no client, no clock — so
 * a test executes it and reads exactly what would be stored.
 *
 * Returns `null` when the identity or the verdict cannot be established. A row
 * that cannot say which mission it is about, or carries a word outside the
 * four, is not a weaker measurement; it would corrupt every aggregate computed
 * over the table afterwards.
 */
export function missionOutcomeRow(input: {
  workspaceId: unknown;
  missionId: unknown;
  employeeId?: unknown;
  workflowKind?: unknown;
  verdict: unknown;
  attemptCost?: AttemptCost;
  humanTouches: unknown;
}): MissionOutcomeRow | null {
  const workspaceId = String(input.workspaceId ?? "").trim();
  const missionId = String(input.missionId ?? "").trim();
  if (!workspaceId || !missionId) return null;
  if (!isVerdict(input.verdict)) return null;

  const touches = int(input.humanTouches);
  /* NOT NULL in the schema, and the caller must have counted. `null` here
   * means the count could not be read, and the caller turns that into a
   * refusal to write rather than into a 0. */
  if (touches === null) return null;

  const cost = input.attemptCost || {};
  const inTok = int(cost.input_tokens);
  const outTok = int(cost.output_tokens);

  return {
    workspace_id: workspaceId,
    mission_id: missionId,
    employee_id: String(input.employeeId ?? "").trim() || null,
    workflow_kind: sliceChars(String(input.workflowKind ?? "").trim(), 80) || null,
    verdict: input.verdict,
    cost_usd: num(cost.usd),
    /* Both halves or neither — see the header. */
    tokens: inTok !== null && outTok !== null ? inTok + outTok : null,
    /* Nothing measures the difference between session time and wall time. */
    session_seconds: null,
    wall_clock_seconds: int(cost.wall_seconds),
    human_touches: touches,
    /* NOT_MEASURED, always, today. See 20260906123000. */
    regressions: null,
  };
}

/** 42P01 — the table is not on this plane. Same shape as
 *  `isMissingModelLaneCallsRelation`. */
export function isMissingOutcomesRelation(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!err) return false;
  if (String(err.code || "") === "42P01") return true;
  const m = String(err.message || "").toLowerCase();
  return m.includes("does not exist") && m.includes(MISSION_OUTCOMES_TABLE);
}

/** 23505 on the unique `mission_id` — one outcome per mission, forever. A
 *  second verify attempt is not an error, it is the table working. */
function isDuplicate(err: { message?: string; code?: string } | null | undefined): boolean {
  if (!err) return false;
  if (String(err.code || "") === "23505") return true;
  return String(err.message || "").toLowerCase().includes("duplicate key");
}

/**
 * Count the times a human had to step in: every approval raised for this
 * mission. Returns `null` for a read that FAILED — which is not zero, and the
 * caller must not treat it as one.
 */
export async function countHumanTouches(
  sr: SupabaseClient,
  workspaceId: string,
  missionId: string,
): Promise<number | null> {
  try {
    /* TWO WAYS OF ASKING, BECAUSE ONE OF THEM IS NOT ALWAYS AVAILABLE.
     *
     * `{ count: "exact", head: true }` is the cheap question and the right one
     * on PostgREST. It is NOT universally available: measured 2026-09-06, the
     * local-plane rig's translated client (`scripts/local-plane/
     * pg-supabase-client.js`) returns no `count` at all, so this function
     * answered `null`, `writeMissionOutcome` correctly refused to invent a 0,
     * and NO OUTCOME ROW WAS EVER WRITTEN on that plane. The refusal was right
     * and the question was wrong — a count that only one client can answer is
     * a measurement that silently stops being taken.
     *
     * So the fallback ASKS FOR THE ROWS and counts them, which every client can
     * do. It is bounded, and hitting the bound returns `null` rather than the
     * bound: `HUMAN_TOUCH_CAP` approvals on ONE mission is not a company state
     * anyone should read as a number, and reporting the cap would be a windowed
     * count presented as a total — the §38 defect this module exists to avoid
     * in the neighbouring columns.
     */
    const exact = await sr
      .from("approvals")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId)
      .eq("mission_id", missionId);
    if (exact.error) return null;
    if (typeof exact.count === "number") return exact.count;

    const listed = await sr
      .from("approvals")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("mission_id", missionId)
      .limit(HUMAN_TOUCH_CAP);
    if (listed.error || !Array.isArray(listed.data)) return null;
    /* At the cap the true number is UNKNOWN and larger. Not the cap. */
    return listed.data.length >= HUMAN_TOUCH_CAP ? null : listed.data.length;
  } catch {
    return null;
  }
}

/**
 * Write one outcome. NEVER THROWS — every path resolves to a named status.
 */
export async function writeMissionOutcome(
  sr: SupabaseClient | null | undefined,
  input: {
    workspaceId: unknown;
    missionId: unknown;
    employeeId?: unknown;
    workflowKind?: unknown;
    verdict: unknown;
    attemptCost?: AttemptCost;
  },
): Promise<MissionOutcomeResult> {
  try {
    if (!sr || typeof sr.from !== "function") {
      return { outcome_recorded: false, outcome_status: "outcome_no_client" };
    }
    const workspaceId = String(input.workspaceId ?? "").trim();
    const missionId = String(input.missionId ?? "").trim();
    if (!workspaceId || !missionId || !isVerdict(input.verdict)) {
      return { outcome_recorded: false, outcome_status: "outcome_bad_input" };
    }

    const touches = await countHumanTouches(sr, workspaceId, missionId);
    if (touches === null) {
      /* A read that failed is UNKNOWN. Writing 0 would record a mission that
       * interrupted their three times as one that never did, permanently — the
       * table is append-only and there is no correcting UPDATE. Refusing to
       * write leaves the row absent, which is honest, and the next verify
       * attempt writes it. */
      return { outcome_recorded: false, outcome_status: "outcome_touches_unreadable" };
    }

    const row = missionOutcomeRow({ ...input, humanTouches: touches });
    if (!row) {
      return { outcome_recorded: false, outcome_status: "outcome_bad_input" };
    }

    const { error } = await sr.from(MISSION_OUTCOMES_TABLE).insert(row);
    if (error) {
      if (isDuplicate(error)) {
        return { outcome_recorded: false, outcome_status: "already_recorded" };
      }
      return {
        outcome_recorded: false,
        outcome_status: isMissingOutcomesRelation(error)
          ? "outcome_relation_missing"
          : "outcome_write_failed",
      };
    }
    return { outcome_recorded: true, outcome_status: "recorded" };
  } catch {
    /* Pessimistic default, and NAMED — rule 11's prohibition is on a catch
     * that leaves an optimistic one. */
    return { outcome_recorded: false, outcome_status: "outcome_write_failed" };
  }
}

/**
 * READ the outcomes of a set of missions. The ONE reader, beside the one
 * writer, and in the same module for the reason the module exists.
 *
 * `a-finished-mission-leaves-exactly-one-outcome-row.test.mjs` asserts that
 * exactly one module under `functions/` names this table at all — not one
 * WRITER, one MODULE. That is stricter than the hazard the test's own comment
 * describes (two writers racing for one unique row), and it is the rule as
 * written, so a reader elsewhere would have had to either break it or loosen
 * it. It lives here instead. The bonus is real: the columns' meanings are
 * documented six inches above, and a caller cannot read `regressions` here
 * without meeting the paragraph saying it is NULL on every row written today.
 *
 * RETURNS `null` FOR A READ THAT FAILED — which is not an empty list. The
 * caller must be able to tell "this repository has no recorded outcomes" from
 * "we could not find out", and an empty array cannot carry both.
 *
 * @param sr            service-role client
 * @param workspaceId   resolved by the Edge, never off a request body
 * @param missionIds    `missions.id` values already scoped to one repository
 * @param limit         how many rows, newest first
 */
export async function readMissionOutcomes(
  sr: SupabaseClient,
  workspaceId: string,
  missionIds: string[],
  limit: number,
): Promise<MissionOutcomeRead[] | null> {
  if (!missionIds.length || limit <= 0) return [];
  try {
    const { data, error } = await sr
      .from(MISSION_OUTCOMES_TABLE)
      .select("mission_id, verdict, human_touches, regressions, created_at")
      .eq("workspace_id", workspaceId)
      .in("mission_id", missionIds)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error || !Array.isArray(data)) return null;
    return data.map((o) => ({
      mission_id: String((o as Record<string, unknown>).mission_id ?? ""),
      verdict: String((o as Record<string, unknown>).verdict ?? ""),
      human_touches: (o as Record<string, unknown>).human_touches as number | null,
      /* NULL on every row written today — see the header's class 3 and
       * 20260906123000. The caller must render it as UNKNOWN, never as 0. */
      regressions: (o as Record<string, unknown>).regressions as number | null,
      created_at: String((o as Record<string, unknown>).created_at ?? ""),
    }));
  } catch {
    return null;
  }
}
