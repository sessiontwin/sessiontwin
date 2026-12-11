/**
 * A LOCAL PLANE THAT DOES NOT LIE ABOUT THE TWO LINKS THE OLD FAKE INVERTED.
 *
 * `fake-cloud.mjs` (legacy mode) mirrors the Base44 report API and, on the two
 * links that decide whether a company can finish anything, it says the OPPOSITE
 * of the live Supabase plane:
 *
 *   · close mints `verdicts:[{passed:true}]`  — the live close mints NOTHING
 *     (report/index.ts: "PASS requires a Verdict row", verified:false).
 *   · `/verify` is stubbed to `passed:false`  — the live verify is the ONLY
 *     writer of a Verdict, and it decides from STORED steps.
 *
 * Because of that inversion, the verdict-write path and the advance/enqueue
 * path were the two links never exercised locally (docs/CHAIN-MAP-2026-08-21.md,
 * BACKLOG "P1 — the local fake diverges from the live plane").
 *
 * THIS FILE CLOSES THEM BY IMPORTING THE PRODUCT, NOT BY REIMPLEMENTING IT.
 * Every decision below is made by a function that ships to the live plane:
 *
 *   _shared/verdict-write.ts          decideVerdictRow, storedHeadFromSteps
 *   _shared/super-agent-observe-edge.ts
 *                                     normalizeStoredPlan, validatePlanInput,
 *                                     observeObjectivePlanAdvance,
 *                                     observeObjectiveAdvance,
 *                                     observeObjectiveClose, advanceDedupeKey
 *   _shared/step-kind.ts              coerceStepKind
 *   _shared/done-when.ts              doneWhenGate, DONE_WHEN_VERIFIER_NAMES
 *
 * They are TypeScript. Node 22 strips types on import, so `import(pathToFileURL
 * (…".ts").href)` loads them unflagged — the same technique
 * sessiontwin/supabase/test/*.test.mjs uses. Nothing is transpiled, vendored or
 * copied: if the live decision changes, this harness changes with it, and if it
 * stops importing the test fails loudly instead of silently grading itself.
 *
 * WHAT IS STILL THIS FILE'S OWN CODE, AND THEREFORE STILL A FAKE.
 * The STORAGE and the WIRING around those functions: an in-memory `objectives`
 * / `missions` / `verdicts` / `mission_steps` store, the read shapes advance
 * performs (linked machine_queue missions in creation order; verdicts for those
 * missions in creation order), the dedupe pre-read, and the objective status
 * write. Postgres itself — RLS, `missions_dedupe_uq`, `reserve_mission_run`,
 * the claim RPCs — is NOT here. Enumerated in the test's boundary block.
 */
import { startFakeCloud } from "./fake-cloud.mjs";
import { importSibling } from "./sibling.mjs";

/** The live decision functions must be BESIDE us; a bare morning checkout has
 *  none, and that is a HARNESS failure (test/helpers/sibling.mjs), not a skip. */
const load = (f) => importSibling("supabase", "functions", "_shared", f);

/**
 * Start a plane whose verdict and advance decisions are the product's.
 *
 * @param {{workspaceId?: string, token?: string}} [opts]
 */
export async function startPlanPlane({ workspaceId = "ws-crash", token = "stwin_crash_test" } = {}) {
  const vw = await load("verdict-write.ts");
  const obs = await load("super-agent-observe-edge.ts");
  const sk = await load("step-kind.ts");
  const dw = await load("done-when.ts");

  /** public.verdicts — written ONLY by verify below, never by close. */
  const verdicts = [];
  /** public.objectives */
  const objectives = new Map();
  /** Everything the plane decided, printed by the test as the observed sequence. */
  const journal = [];
  let ids = 0;
  let holdVerify = false;

  const say = (event, detail) => {
    const row = { n: journal.length + 1, event, ...detail };
    journal.push(row);
    return row;
  };

  /**
   * verify/index.ts, minus Postgres. Mission-terminal gate and the head
   * disagreement gate are the live ones; the DECISION is decideVerdictRow.
   */
  async function writeVerdict(body, mission) {
    if (holdVerify) {
      // A plane-side outage, not a refusal. `syncToCloud` treats a failed
      // verify as UNVERIFIED and keeps the close — which is exactly the
      // window the negative case needs.
      return { code: 503, json: { error: "verdict writer unavailable", reason: "held_by_test" } };
    }
    const steps = [...mission.steps].sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0));
    const storedHead = vw.storedHeadFromSteps(steps);
    const citedHead = body.local_head ?? null;
    if (storedHead && citedHead && typeof storedHead === "object" && typeof citedHead === "object") {
      if (String(storedHead.hash || "") && String(citedHead.hash || "")
        && String(storedHead.hash) !== String(citedHead.hash)) {
        return {
          code: 409,
          json: { error: "cited local_head disagrees with the head stored at close", reason: "head_disagree" },
        };
      }
    }
    const head = storedHead ?? citedHead;
    const prior = verdicts.filter((v) => v.mission_id === mission.id);
    const attempt = Math.max(0, ...prior.map((v) => Number(v.attempt || 0))) + 1;

    const decision = vw.decideVerdictRow({
      workspaceId,
      missionId: mission.id,
      attempt,
      head,
      steps,
      bodyPassed: body.passed,
    });
    if (!decision.ok) {
      say("verify.refused", { mission_id: mission.id, reason: decision.reason });
      return {
        code: 409,
        json: {
          error: decision.error,
          reason: decision.reason,
          verified: false,
          verdict: null,
          verifier: vw.VERIFIER,
        },
      };
    }
    // missions_verdicts unique (mission_id, attempt) — the live 23505 path.
    if (prior.some((v) => Number(v.attempt) === Number(decision.row.attempt))) {
      const existing = prior.find((v) => Number(v.attempt) === Number(decision.row.attempt));
      return { code: 200, json: { ok: true, verdict_id: existing.id, passed: existing.passed === true, duplicate: true } };
    }
    const row = { id: `vd-${++ids}`, created_seq: ids, ...decision.row };
    verdicts.push(row);
    say("verify.verdict", {
      mission_id: mission.id,
      verdict_id: row.id,
      passed: row.passed,
      unbound: row.unbound,
      binding: String(row.binding).slice(0, 12),
      attempt: row.attempt,
      independent_steps: vw.independentVerdictsFromSteps(steps).length,
    });
    return {
      code: 200,
      json: {
        ok: true,
        verdict_id: row.id,
        passed: row.passed === true,
        unbound: row.unbound === true,
        binding: row.binding,
        attempt: row.attempt,
        verifier: vw.VERIFIER,
      },
    };
  }

  const cloud = await startFakeCloud({
    token,
    evidence: { coerceStepKind: sk.coerceStepKind, writeVerdict },
  });

  /** create_objective: the plan is validated by the REAL wire validator. */
  function createObjective({ statement, plan = null }) {
    const checked = obs.validatePlanInput(plan, dw.DONE_WHEN_VERIFIER_NAMES);
    if (!checked.ok) throw new Error(`HARNESS: plan refused by validatePlanInput — ${checked.error}`);
    const id = `obj-${++ids}`;
    const row = {
      id,
      statement,
      status: "open",
      plan: checked.plan,
      outcome_summary: null,
      outcome_evidence: null,
    };
    objectives.set(id, row);
    say("objective.created", { objective_id: id, plan_steps: checked.plan?.length ?? 0 });
    return row;
  }

  /** The reads workspace `advance` performs for one objective, in its order. */
  function readsFor(objectiveId) {
    const linked = [...cloud.missions.values()]
      .filter((m) => m.objective_id === objectiveId && m.kind === "machine_queue")
      .sort((a, b) => a.created_seq - b.created_seq)
      .map((m) => ({ id: m.id, status: m.status, done_when: m.done_when, goal: m.goal, summary: m.summary || null }));
    const ids_ = new Set(linked.map((m) => m.id));
    const rows = verdicts
      .filter((v) => ids_.has(v.mission_id))
      .sort((a, b) => a.created_seq - b.created_seq)
      .map((v) => ({ id: v.id, mission_id: v.mission_id, passed: v.passed }));
    return { linked, verdicts: rows };
  }

  /**
   * One `advance` tick over one objective — the workspace/index.ts order:
   * close first (observeObjectiveClose), then the step-aware advance
   * (observeObjectivePlanAdvance), then the dedupe pre-read and the insert.
   */
  function advance(objectiveId, { openEscalations = [], answeredEscalations = [] } = {}) {
    const objective = objectives.get(objectiveId);
    if (!objective) throw new Error(`HARNESS: no objective ${objectiveId}`);
    const plan = obs.normalizeStoredPlan(objective.plan);
    const { linked, verdicts: verdictRows } = readsFor(objectiveId);

    const closeDecision = obs.observeObjectiveClose(linked, verdictRows, {
      answeredEscalations,
      plan,
    });
    if (closeDecision.action === "close") {
      if (!["open", "executing"].includes(objective.status)) {
        return say("advance.close_raced", { objective_id: objectiveId, status: objective.status });
      }
      objective.status = closeDecision.to;
      objective.outcome_summary = closeDecision.why;
      objective.outcome_evidence = {
        verdict_ids: closeDecision.verdict_ids,
        approval_id: closeDecision.approval_id,
        closed_by: "advance-observe",
      };
      return say("advance.closed", {
        objective_id: objectiveId,
        to: closeDecision.to,
        verdict_ids: closeDecision.verdict_ids,
        why: closeDecision.why,
      });
    }

    const decision = plan
      ? obs.observeObjectivePlanAdvance(plan, linked, verdictRows, { openEscalations, answeredEscalations })
      : obs.observeObjectiveAdvance(linked, { openEscalations, answeredEscalations });

    if (decision.action === "skip") {
      return say("advance.skipped", { objective_id: objectiveId, why: decision.why });
    }
    if (decision.action === "escalate") {
      return say("advance.escalated", { objective_id: objectiveId, reason: decision.reason, pattern: decision.pattern });
    }
    return enqueue(objectiveId, decision);
  }

  /**
   * The enqueue half, callable on its own so a test can replay ONE decision
   * from two racing clocks and watch the dedupe key collapse them.
   */
  function enqueue(objectiveId, decision) {
    const objective = objectives.get(objectiveId);
    const dedupeKey = obs.advanceDedupeKey(objectiveId, decision);
    const planStep = decision.reason === "plan_step" || decision.reason === "plan_step_retry"
      ? decision
      : null;

    const rawDoneWhen = planStep ? planStep.done_when : null;
    const gated = rawDoneWhen ? dw.doneWhenGate(rawDoneWhen) : { verifier: null };
    if (gated.error) {
      return say("advance.blocked", { objective_id: objectiveId, missing: "plan step done_when" });
    }

    const existing = [...cloud.missions.values()].find((m) => m.dedupe_key === dedupeKey);
    if (existing) {
      if (existing.status === "running") {
        return say("advance.deduped", {
          objective_id: objectiveId,
          dedupe_key: dedupeKey,
          existing_mission_id: existing.id,
          why: "dedupe mission already running",
        });
      }
      existing.dedupe_key = null; // live: the key is freed for a retry row
    }

    const goal = planStep
      ? planStep.goal.slice(0, 4000)
      : `Advance objective: ${objective.statement}`.slice(0, 4000);
    const created = cloud.addMission({
      id: `m-${++ids}`,
      goal,
      title: planStep ? planStep.title : goal.slice(0, 120),
      executor: "cli://script",
      doneWhen: gated.verifier || "unittest",
      objectiveId,
      dedupeKey,
    });
    created.summary = planStep
      ? `Queued by advance plan step ${planStep.step_index + 1}/${planStep.step_count}`
        + (planStep.reason === "plan_step_retry" ? " retry" : "")
      : "Queued by advance cold-start";
    if (objective.status === "open") objective.status = "executing";

    return say("advance.enqueued", {
      objective_id: objectiveId,
      mission_id: created.id,
      reason: decision.reason,
      ...(planStep ? { step: `${planStep.step_index + 1}/${planStep.step_count}`, step_index: planStep.step_index } : {}),
      dedupe_key: dedupeKey,
      goal: created.goal,
      done_when: created.done_when,
    });
  }

  /** The decision advance WOULD take, without taking it. For race replay. */
  function decide(objectiveId) {
    const objective = objectives.get(objectiveId);
    const plan = obs.normalizeStoredPlan(objective.plan);
    const { linked, verdicts: verdictRows } = readsFor(objectiveId);
    return plan
      ? obs.observeObjectivePlanAdvance(plan, linked, verdictRows, {})
      : obs.observeObjectiveAdvance(linked, {});
  }

  return {
    ...cloud,
    workspaceId,
    modules: { vw, obs, sk, dw },
    verdicts,
    objectives,
    journal,
    say,
    createObjective,
    advance,
    enqueue,
    decide,
    readsFor,
    /** Hold the independent verifier so a close can be observed UNVERIFIED. */
    holdVerify(on = true) { holdVerify = on; },
    /** POST /verify over the real wire, the way morning does. */
    async verifyOverWire(missionId) {
      const res = await fetch(`${cloud.apiBase}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ workspace_id: workspaceId, mission_id: missionId }),
      });
      return { status: res.status, json: await res.json() };
    },
  };
}
