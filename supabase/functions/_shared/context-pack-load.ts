/**
 * LOADING A CONTEXT PACK AT CLAIM TIME — the one impure half.
 *
 * `context-pack.ts` is pure and stays pure: rows in, pack out. This module is
 * the four reads that produce those rows, and it is separate for the reason
 * `model-lane.ts` and `model-lane-meter.ts` are separate — the pure thing is
 * assertable, and a test that has to mock a database to check a compiler is
 * not checking the compiler.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * IT CANNOT BREAK A CLAIM. THAT IS THE HARDEST CONSTRAINT HERE.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * By the time this runs the LEASE IS ALREADY TAKEN. A throw, a 500, or a slow
 * read costs the founder a mission stranded under a lease nobody is working
 * for the full fifteen-minute TTL — the exact hazard `bindEmployeeGrant`'s
 * header names, one function earlier in the same handler.
 *
 * So: the whole body is inside one try/catch, every path resolves to a value,
 * and a failure produces `{ pack: null, status: "<word>" }`. The worker gets
 * its mission exactly as before and the word says why it got no pack. A
 * missing pack is a worker that reads more of the repository than it needed
 * to; a broken claim is a company that stops.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY `why_now` IS WORTH TWO EXTRA HOPS
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * mission → objective → the approval that created that objective →
 * `proposal.delta`.
 *
 * That chain is the entire thesis in one field. Without it the content writer
 * is handed "write a note about the change" and has to work out from the
 * repository what changed, which is both the token bill and the invention
 * risk. With it, the worker is told: this exists because verdict X on mission
 * Y passed, with N pieces of evidence, in the engineering department.
 *
 * Every hop is a plain equality read on an indexed column and every one is
 * allowed to fail independently: no objective is not an error (a mission
 * started directly has none), and no approval is not an error either (an
 * objective the founder wrote themselves was caused by them, not by a delta).
 * `why_now: null` means "nothing caused this but a person", which is true and
 * is not a gap.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { CONTEXT_PACK_CAPS, compileContextPack, contextPackDigest, type ContextPack } from "./context-pack.ts";
import { PRODUCT_DEPARTMENT, type TwinDelta, type TwinSnapshotState } from "./twin-fold.ts";
/* The ONE module that names `mission_outcomes` — see its `readMissionOutcomes`
 * docblock, and `a-finished-mission-leaves-exactly-one-outcome-row.test.mjs`,
 * which asserts that no second module touches that table at all. */
import { readMissionOutcomes } from "./mission-outcome-write.ts";

/* Not exported (debt D5): read only for the type below. */
const CONTEXT_PACK_STATUSES = Object.freeze([
  "compiled",
  "no_twin_snapshot",
  "twin_relation_missing",
  "twin_unreadable",
  "over_budget",
  "unserialisable",
  "load_failed",
] as const);

export type ContextPackStatus = typeof CONTEXT_PACK_STATUSES[number];

export type ContextPackAttachment = {
  context_pack: ContextPack | null;
  context_pack_digest: string | null;
  context_pack_status: ContextPackStatus;
};

/** How many standing rows travel with a pack. Small on purpose: a worker that
 *  needs sixty policies to do one job is a worker with the wrong job.
 *  Policies are read ONE PAST the compiler's cap so that more than the cap is
 *  seen, and the compiler drops the list whole and names it (audit F248) —
 *  a read of exactly the cap cannot tell twenty from twenty-one. */
const POLICY_CAP = CONTEXT_PACK_CAPS.policies + 1;
const RULING_CAP = 10;

/**
 * How many EARLIER missions on this repository are looked up, and how many
 * `verdicts` rows may be read to count their attempts.
 *
 * `MISSION_SCAN_CAP` is the window of this repository's missions considered;
 * `HISTORY_CAP` is how many of them — the ones that actually finished, newest
 * first — reach the pack. The scan is wider than the cap because a repository
 * may hold many missions with no outcome row yet, and a scan equal to the cap
 * would return ten unfinished missions and call that the history.
 */
const MISSION_SCAN_CAP = 120;
const HISTORY_CAP = 10;

/**
 * The most `verdicts` rows read to count graded attempts.
 *
 * IF THIS WINDOW IS FULL, THE COUNTS ARE REFUSED — every mission's `attempts`
 * becomes null (UNKNOWN) rather than a number computed from a list that may
 * have been cut. A count taken over a truncated window is a windowed count
 * presented as a total, which is the one defect the pack's own header exists
 * to forbid, and `2 graded attempts` for a mission that had nine is worse than
 * saying nothing. Ten missions would have to have shared 400 graded attempts
 * for this to fire.
 */
const VERDICT_SCAN_CAP = 400;

function missingRelation(err: { message?: string; code?: string } | null | undefined, table: string): boolean {
  if (!err) return false;
  if (String(err.code || "") === "42P01") return true;
  const m = String(err.message || "").toLowerCase();
  return m.includes("does not exist") && m.includes(table);
}

/**
 * Compile the pack this mission's worker should receive. NEVER THROWS.
 */
export async function loadContextPack(
  sr: SupabaseClient | null | undefined,
  input: {
    workspaceId: unknown;
    mission: Record<string, unknown> | null | undefined;
  },
): Promise<ContextPackAttachment> {
  const none = (status: ContextPackStatus): ContextPackAttachment => ({
    context_pack: null,
    context_pack_digest: null,
    context_pack_status: status,
  });
  try {
    if (!sr || typeof sr.from !== "function") return none("load_failed");
    const workspaceId = String(input.workspaceId ?? "").trim();
    const mission = input.mission || null;
    const missionId = String(mission?.id ?? "").trim();
    if (!workspaceId || !mission || !missionId) return none("load_failed");

    const { data: snap, error: snapErr } = await sr
      .from("twin_snapshots")
      .select("seq, digest, state")
      .eq("workspace_id", workspaceId)
      .order("seq", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (snapErr) {
      return none(missingRelation(snapErr, "twin_snapshots") ? "twin_relation_missing" : "twin_unreadable");
    }
    if (!snap) return none("no_twin_snapshot");

    /* The mission's own department, resolved the way the fold resolves it:
     * objective first (intent), agent second (staffing). Restated rather than
     * imported because the fold's version works over already-loaded arrays and
     * this one works over two point reads — the ORDER is the shared rule, and
     * `a-mission-department-is-read-the-same-way-twice.test.mjs` pins that the
     * two agree on the same rows. */
    let departmentId: string | null = null;
    let objective: Record<string, unknown> | null = null;
    const objectiveId = String(mission.objective_id ?? "").trim();
    if (objectiveId) {
      /* A failed hop is NOT "no objective": that would resolve the department
       * from the agent instead, and hand the worker a pack for the wrong
       * department with nothing saying so. No pack, and a status that says
       * why, is the honest answer — the claim itself is untouched. */
      const { data, error: objectiveErr } = await sr
        .from("objectives")
        .select("id, department_id")
        .eq("id", objectiveId)
        .eq("workspace_id", workspaceId)
        .maybeSingle();
      if (objectiveErr) return none("load_failed");
      objective = data || null;
      departmentId = String(objective?.department_id ?? "").trim() || null;
    }
    if (!departmentId) {
      const agentId = String(mission.agent_id ?? "").trim();
      if (agentId) {
        const { data: agent, error: agentErr } = await sr
          .from("agents")
          .select("id, department_id")
          .eq("id", agentId)
          .eq("workspace_id", workspaceId)
          .maybeSingle();
        if (agentErr) return none("load_failed");
        departmentId = String(agent?.department_id ?? "").trim() || null;
      }
    }

    /* WHY THIS MISSION EXISTS — the approval whose yes created its objective. */
    let delta: TwinDelta | null = null;
    if (objectiveId) {
      /* A failed read here would compile `why_now: null` — "nothing caused
       * this but a person" — which is a claim, not an absence. Refuse the pack. */
      const { data: card, error: cardErr } = await sr
        .from("approvals")
        .select("id, proposal")
        .eq("workspace_id", workspaceId)
        .eq("objective_id", objectiveId)
        .limit(1);
      if (cardErr) return none("load_failed");
      const proposal = (card || [])[0]?.proposal;
      if (proposal && typeof proposal === "object") {
        const d = (proposal as Record<string, unknown>).delta;
        if (d && typeof d === "object" && (d as TwinDelta).kind) {
          delta = d as TwinDelta;
        }
      }
    }

    const [policiesRes, rulingsRes] = await Promise.all([
      sr.from("policies")
        .select("kind, params")
        .eq("workspace_id", workspaceId)
        .eq("status", "active")
        .limit(POLICY_CAP),
      sr.from("founder_rulings")
        .select("subject_kind, ruling, reason")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(RULING_CAP),
    ]);

    /* ── HOW THE EARLIER MISSIONS ON THIS REPOSITORY ENDED ─────────────────
     *
     * Three reads, each allowed to fail into silence, and every field of the
     * result is a column:
     *
     *   missions.repo, missions.id, missions.goal
     *   mission_outcomes.verdict, .human_touches, .regressions, .created_at
     *   verdicts.mission_id            (counted, never read for content)
     *
     * `mission_outcomes` has NO repo column — it is one row per mission — so
     * the scope has to come from `missions.repo`, which is why the mission
     * window is read first and the outcomes are read for those ids.
     *
     * `repo` stays null unless the mission itself names one. That is what
     * makes `history: null` mean NOT LOOKED AT in the compiled pack: a mission
     * with no repository has no "earlier missions on this repository" to have
     * found none of, and an empty list would say it did. */
    const repo = String(mission.repo ?? "").trim();
    let historyRepo: string | null = null;
    let history: Array<Record<string, unknown>> = [];
    if (repo) {
      const { data: priorRows, error: priorErr } = await sr
        .from("missions")
        .select("id, goal")
        .eq("workspace_id", workspaceId)
        .eq("repo", repo)
        .neq("id", missionId)
        .order("created_at", { ascending: false })
        .limit(MISSION_SCAN_CAP);
      if (!priorErr) {
        /* The read succeeded, so the scope is real and `history` may honestly
         * be an empty list from here on. */
        historyRepo = repo;
        const goals = new Map<string, unknown>();
        for (const m of priorRows || []) goals.set(String(m.id), m.goal);
        const ids = [...goals.keys()];
        if (ids.length) {
          const outcomes = await readMissionOutcomes(sr, workspaceId, ids, HISTORY_CAP);
          if (outcomes === null) {
            /* An unreadable outcomes table contributes NOTHING rather than a
             * partial list — the same rule the standing reads above state. But
             * the scope is withdrawn with it: "we looked and found none" is
             * not true when the looking failed, and `null` is how
             * `readMissionOutcomes` says the difference. */
            historyRepo = null;
          } else {
            const outRows = outcomes;
            const outIds = outRows.map((o) => String(o.mission_id));
            /* Graded attempts: a COUNT of `verdicts` rows per mission. */
            const attempts = new Map<string, number>();
            let attemptsTrusted = false;
            if (outIds.length) {
              const { data: vRows, error: vErr } = await sr
                .from("verdicts")
                .select("mission_id")
                .eq("workspace_id", workspaceId)
                .in("mission_id", outIds)
                .limit(VERDICT_SCAN_CAP);
              if (!vErr && (vRows || []).length < VERDICT_SCAN_CAP) {
                attemptsTrusted = true;
                for (const v of vRows || []) {
                  const k = String(v.mission_id);
                  attempts.set(k, (attempts.get(k) || 0) + 1);
                }
              }
            }
            history = outRows.map((o) => ({
              mission_id: String(o.mission_id),
              goal: goals.get(String(o.mission_id)) ?? null,
              verdict: o.verdict,
              /* UNKNOWN, not 0, when the window could have been cut or the
               * read failed. A mission with no verdict row really did get 0
               * graded attempts, and that is the number this reports. */
              attempts: attemptsTrusted ? (attempts.get(String(o.mission_id)) || 0) : null,
              human_touches: o.human_touches,
              /* NULL on every row written today (20260906123000): nothing
               * measures what broke elsewhere. It travels as null and the
               * brief renders it UNKNOWN — never 0, which would say the
               * mission was measured and broke nothing. */
              regressions: o.regressions,
              ended_at: o.created_at,
            }));
          }
        }
      }
    }

    const pack = compileContextPack({
      goal: mission.goal,
      doneWhen: mission.done_when,
      departmentId,
      missionId,
      twin: (snap.state && typeof snap.state === "object" ? snap.state : null) as TwinSnapshotState | null,
      twinSeq: snap.seq,
      twinDigest: snap.digest,
      delta,
      /* An unreadable standing table contributes NOTHING rather than a
       * partial list: a worker shown three of twenty policies believes it has
       * seen the constraints. `[]` here reads the same as "no policies", which
       * is the one honest reading available without a fourth status word — and
       * the pack's own `dropped` list is for budget, not for read failures. */
      policies: policiesRes.error ? [] : (policiesRes.data || []),
      rulings: rulingsRes.error ? [] : (rulingsRes.data || []),
      repo: historyRepo,
      history,
      /* The writer wants to know what SHIPPED, not what its own department
       * did. `verifiedFromDepartment` is the product department for every
       * non-engineering worker; an engineering worker gets its own, which is
       * the same answer by a different route. */
      verifiedFromDepartment: PRODUCT_DEPARTMENT,
    });

    if (pack.provenance.bytes < 0) return none("unserialisable");
    if (pack.provenance.over_budget) {
      /* Refused, not truncated. See the compiler's header: a pack that
       * silently shortened a list would tell the worker "these are the
       * verified missions" when they were merely the first few. */
      return none("over_budget");
    }
    const digest = await contextPackDigest(pack);
    return { context_pack: pack, context_pack_digest: digest, context_pack_status: "compiled" };
  } catch {
    return none("load_failed");
  }
}
