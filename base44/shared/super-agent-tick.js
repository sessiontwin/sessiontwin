/**
 * The Super Agent's hands — and the only ones it has.
 *
 * `super-agent.js` decides. This file carries decisions out, and it can carry out
 * exactly two kinds:
 *
 *   delegate  → `enqueueMachineMission`, the single mission funnel. Not
 *               `Mission.create`, not a second queue, not a direct write.
 *   escalate  → `Approval.create`, which feeds `buildJudgmentQueue`. Not a
 *               notification, not a counter, not a new "needs you" list.
 *
 * There is deliberately no third. A Super Agent that could run a command, touch
 * a repository, or answer its own approval would be a worker and a governor at
 * once, which is the failure §19 exists to prevent. Every real effect in this
 * system still happens inside a governed participant session on a machine, is
 * proposed to the runtime's policy, and is judged by a verifier that did not
 * write the code.
 *
 * `tickSuperAgents` also carries the webhook presence sweep, and that is not a
 * third kind of decision — it decides nothing. It is a MEASUREMENT taking a ride
 * on the clock that already exists, for the same reason the manager did: see the
 * block above the call, and the cadence argument in `github-webhook.js`.
 *
 * WHY IT RUNS HERE. `functions/advance` is already the cron tick — the thing that
 * makes "close your laptop" true. Giving the management layer its own scheduler
 * would mean two clocks, two failure modes, and two things to notice have
 * stopped. So the manager runs on the clock that already exists, after the
 * mission loop, with the same authorization gate in front of it.
 *
 * ESCALATION HAS TWO TIERS, and the difference is whether there is a mission to
 * hang a question on:
 *
 *   · With a mission → an `Approval` (kind `judgment`). `functions/answer`
 *     authorises against the mission, so this is the only shape a founder can
 *     actually answer.
 *   · Without one — NOT STAFFED, no target, no linked machine — there is nothing
 *     to authorise against, and inventing a placeholder mission so the row would
 *     validate is exactly the fiction §38 forbids. The OBJECTIVE itself enters
 *     the judgment queue instead, through the `objective` feed in
 *     `buildJudgmentQueue`. Same queue, same count, no placeholder.
 */
import { buildOSSnapshot, selectVerdicts } from "./os-brief.js";
import { loadVerdictsForMissions, loadWorkspaceOSData, memberEmailsList } from "./os-snapshot.js";
import { enqueueMachineMission, resolveManagedRepo } from "./enqueue-machine-mission.js";
import { reserveMissionRun, releaseMissionRun } from "./billing.js";
import {
  decideNext,
  normalizePlan,
  planObjective,
  superAgentUri,
  OBJECTIVE_TERMINAL,
  SUPER_AGENT_SCHEMA,
  ESCALATION_PATTERN,
} from "./super-agent.js";
import { carryForwardContext } from "./company-brain.js";
import { applyPolicies } from "./policy.js";
import { buildManagedCodeContext } from "./hire-agent.js";
import { sweepDueRepoWebhooks } from "./github-webhook.js";

/**
 * How many objectives one tick will manage.
 *
 * A tick shares its five minutes with the mission loop above it. Each objective
 * here costs one OS load plus a mission_detail read per delegated step — cheap
 * next to an agent round trip, but not free, and a manager that eats the
 * mission loop's budget would stall the very work it is managing.
 */
export const MAX_OBJECTIVES_PER_TICK = 4;

/** How many Objective rows the scan reads before diversifying. */
export const OBJECTIVE_SCAN_CAP = 120;

/**
 * GitHub probes one tick's webhook sweep may spend.
 *
 * The full argument for the cadence is where the sweep is implemented
 * (`github-webhook.js`); the part that belongs here is why a health measurement
 * is allowed on this clock at all. Three things make it affordable:
 *
 *   · a repo is only eligible once its presence answer is 24 hours old, so the
 *     STALENESS TTL sets the daily spend and this number only sets the burst;
 *   · a tick where nothing is stale spends zero GitHub calls — one entity read;
 *   · it runs last, so a tick that is busy with missions simply does not sweep,
 *     and the result is an answer that says it is stale rather than a mission
 *     that did not advance.
 *
 * Five is `WEBHOOK_SWEEP_DEFAULT_BUDGET`, restated here because the number that
 * matters is the one this clock spends, and a default changed elsewhere for
 * another caller's reasons must not silently become the tick's cadence.
 */
export const WEBHOOK_SWEEP_BUDGET_PER_TICK = 5;

/**
 * Round-robin across workspaces so one busy tenant cannot eat the budget.
 *
 * `priority` is the Company Brain's ordering, applied WITHIN each workspace
 * before the round-robin — never across them, because the whole point of the
 * round-robin is that no tenant can be starved by another and an ordering that
 * spanned tenants could do exactly that. An objective the ordering does not
 * mention keeps its place behind the ones it does.
 */
export function diversifyObjectives(objectives, cap = MAX_OBJECTIVES_PER_TICK, priority = null) {
  const rank = Array.isArray(priority)
    ? new Map(priority.map((id, i) => [id, i]))
    : null;
  const byWorkspace = new Map();
  for (const o of objectives) {
    const key = o.workspace_id || "__none__";
    if (!byWorkspace.has(key)) byWorkspace.set(key, []);
    byWorkspace.get(key).push(o);
  }
  if (rank) {
    /* `Infinity` for an unranked objective, and a STABLE sort, so this can only
     * ever move ranked work forward — it never reshuffles the rest. */
    for (const queue of byWorkspace.values()) {
      queue.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
    }
  }
  const queues = [...byWorkspace.values()];
  const out = [];
  let i = 0;
  while (out.length < cap && queues.some((q) => q.length)) {
    const q = queues[i % queues.length];
    if (q.length) out.push(q.shift());
    i++;
  }
  return out;
}

/**
 * Every objective a Super Agent still owns.
 * @param {object} sr service-role client
 */
export async function openObjectives(sr, { cap = OBJECTIVE_SCAN_CAP } = {}) {
  if (!sr?.entities?.Objective?.filter) return [];
  const rows = await sr.entities.Objective.filter({}, "-created_date", cap).catch(() => []);
  return (rows || []).filter((o) => o?.id && !OBJECTIVE_TERMINAL.includes(o.status));
}

/**
 * Manage every open objective this tick can afford.
 *
 * @param {object} sr
 * @param {object} [opts]
 * @param {string} [opts.objectiveId] manage exactly one (used by tests and by a
 *        founder-triggered "run it now"; the cron passes nothing)
 * @param {string[]|null} [opts.objectivePriority] the Company Brain's ordering —
 *        which objectives this tick's capped budget should reach first. It is a
 *        SORT, never a filter: an id missing from it keeps its place at the
 *        back, and an id in it that the scan did not find is ignored. `null`
 *        means NO OPINION and the order is exactly what it was before the Brain
 *        existed.
 *
 *        It cannot remove work, and that limit is deliberate rather than
 *        cautious. Every refusal this manager needs, it already performs — and
 *        it attaches an answerable `Approval` to each one. An upstream veto
 *        could not make the company safer; it could only delete the question.
 *        The first version of the Brain had one, and `test/harness/super-agent-run.js`
 *        caught it swallowing a `recovery_exhausted` escalation whole.
 * @param {function} [opts.appendStepFn]
 * @param {object|null} [opts.identity]
 * @param {number} [opts.now]
 * @param {boolean} [opts.sweepWebhooks] whether this tick may re-measure stale
 *        webhook presence. On by default, and off in tests that are about the
 *        manager rather than about GitHub. It is NOT a rate-limit control — the
 *        controls are the 24-hour staleness TTL and
 *        `WEBHOOK_SWEEP_BUDGET_PER_TICK`, both of which apply whatever this is.
 */
export async function tickSuperAgents(sr, {
  objectiveId = null,
  objectivePriority = null,
  appendStepFn = null,
  identity = null,
  now = Date.now(),
  sweepWebhooks = true,
} = {}) {
  if (!sr?.entities?.Objective?.get) {
    return { schema: SUPER_AGENT_SCHEMA, available: false, managed: [], webhook_sweep: null };
  }

  let candidates;
  if (objectiveId) {
    const one = await sr.entities.Objective.get(objectiveId).catch(() => null);
    candidates = one && !OBJECTIVE_TERMINAL.includes(one.status) ? [one] : [];
  } else {
    candidates = diversifyObjectives(await openObjectives(sr), MAX_OBJECTIVES_PER_TICK, objectivePriority);
  }

  const managed = [];
  for (const objective of candidates) {
    managed.push(
      await manageObjective(sr, objective, { appendStepFn, identity, now })
        .catch((e) => ({
          objective: objective.id,
          error: e?.message ?? String(e),
          where: e?.name ?? "Error",
        })),
    );
  }

  /* THE WEBHOOK SWEEP RIDES THIS CLOCK, and three things about that are chosen.
   *
   * IT IS HERE rather than in its own scheduler for the reason at the top of
   * this file: `advance` is already the tick that makes "close your laptop"
   * true, and a second clock would be a second thing to notice had stopped —
   * which, for a freshness measurement, would be a health check whose own health
   * nobody was checking. It sits in a management tick rather than in the mission
   * loop because it manages nothing and delegates nothing; it takes one
   * measurement, and what it measures is whether a founder's repo is still
   * connected to this product at all.
   *
   * IT IS LAST. The founder's missions and objectives come first and get the
   * whole five minutes if they need it. When they do, the sweep is what does not
   * happen — and the failure mode of a sweep that did not happen is a presence
   * answer that keeps saying `stale`, which is true. That is a far better thing
   * to lose than a round trip on a mission.
   *
   * IT DOES NOT RUN ON A TARGETED TICK. `objectiveId` means a founder or a
   * webhook is driving one specific objective; spending their GitHub rate limit on
   * an estate-wide health scan off the back of that call is the same shape as
   * the privilege escalation the unscoped gate above already refuses — a
   * convenience taking a liberty. The cron passes nothing, and the cron is what
   * a cadence means.
   *
   * Wrapped, like everything else new on this tick: a sweep that throws must
   * never stop objectives from being managed. */
  let webhook_sweep = null;
  if (!objectiveId && sweepWebhooks) {
    webhook_sweep = await sweepDueRepoWebhooks(sr, {
      budget: WEBHOOK_SWEEP_BUDGET_PER_TICK,
      now: new Date(now),
      nowMs: now,
    }).catch((e) => ({
      available: false,
      error: e?.message ?? String(e),
      where: e?.name ?? "Error",
    }));
  }

  return { schema: SUPER_AGENT_SCHEMA, available: true, managed, webhook_sweep };
}

/**
 * The one Plan row an objective owns, or null.
 *
 * Tenancy is re-checked here rather than trusted from the pointer: `plan_id` is
 * a stored string, and a plan that belongs to another workspace must read as no
 * plan at all — never as an empty one, which would let the objective report
 * "nothing to do" for work it cannot see.
 */
export async function loadPlan(sr, objective) {
  if (!objective?.plan_id || !sr?.entities?.Plan?.get) return null;
  const plan = await sr.entities.Plan.get(objective.plan_id).catch(() => null);
  if (!plan) return null;
  if (plan.workspace_id !== objective.workspace_id) return null;
  if (plan.objective_id !== objective.id) return null;
  return plan;
}

/**
 * What changed between the plan that was stored and the plan the manager now
 * intends — the input to a revision entry.
 *
 * Compared field by field rather than by deep-equality on the whole array, so a
 * revision says *what* moved. A tick that decided nothing writes no revision:
 * a revision counter that ticks every five minutes measures the cron, not the
 * manager.
 */
export function planDelta(before = [], after = []) {
  const prev = new Map((before || []).map((s) => [s.order, s]));
  const changes = [];
  for (const s of after || []) {
    const p = prev.get(s.order);
    if (!p) {
      changes.push({ order: s.order, reason: "added", detail: s.title || s.goal });
      continue;
    }
    if (p.status !== s.status) {
      changes.push({ order: s.order, reason: s.status, detail: `step ${s.order}: ${p.status} → ${s.status}` });
    }
    /* `> 1`, not `> 0`. The first attempt is not a retry, and calling it one put
     * the word "retry" in the founder's revision history for work that had never
     * been tried — a plan that ran cleanly three times over read as three
     * recoveries. §38 covers the manager's own record of itself. The first
     * attempt is already fully described by the two entries above and below it
     * (`pending → delegated`, and `delegate` naming the mission), so suppressing
     * it here loses nothing: `attempts` only ever reaches 1 in the same pass that
     * moves the step to `delegated`. */
    if (p.attempts !== s.attempts && s.attempts > (p.attempts || 0) && s.attempts > 1) {
      changes.push({ order: s.order, reason: "retry", detail: `step ${s.order}: attempt ${s.attempts}` });
    }
    if (p.reassignments !== s.reassignments) {
      changes.push({ order: s.order, reason: "reassign", detail: `step ${s.order}: moved to another employee` });
    }
    if ((p.mission_id || null) !== (s.mission_id || null) && s.mission_id) {
      changes.push({ order: s.order, reason: "delegate", detail: `step ${s.order}: mission ${s.mission_id}` });
    }
  }
  return changes;
}

/**
 * One objective, one tick: observe real state, decide, act, record.
 */
/**
 * The repository this objective's work has actually run in, newest first.
 *
 * Deliberately derived from rows rather than resolved: a mission that ran is
 * evidence of where this outcome lives; a repo that merely could be resolved is
 * a guess, and a wrong guess here would silence real beliefs.
 */
function missionRepoFor(planRow, missionViews = {}) {
  const ids = Array.isArray(planRow?.mission_ids) ? [...planRow.mission_ids].reverse() : [];
  for (const id of ids) {
    const repo = missionViews?.[id]?.mission?.repo;
    if (repo) return String(repo);
  }
  return null;
}

export async function manageObjective(sr, objective, { appendStepFn = null, identity = null, now = Date.now() } = {}) {
  const ws = objective.workspace_id
    ? await sr.entities.Workspace.get(objective.workspace_id).catch(() => null)
    : null;
  if (!ws) {
    // Fail closed and say so on the row, rather than leaving an objective that
    // silently never ticks. A manager with no tenant is not a manager.
    await sr.entities.Objective.update(objective.id, {
      status: "blocked",
      blocked_reason: "workspace_missing",
      last_tick_at: new Date(now).toISOString(),
      tick_count: (Number(objective.tick_count) || 0) + 1,
    }).catch(() => null);
    return { objective: objective.id, blocked: "workspace_missing" };
  }

  /* The Plan is a row, not a field. If it is missing the objective blocks and
   * says so — an objective that quietly manages an empty plan would report
   * "nothing runnable" for work the founder wrote down (§38). */
  const planRow = await loadPlan(sr, objective);
  if (!planRow) {
    await sr.entities.Objective.update(objective.id, {
      status: "blocked",
      blocked_reason: "plan_missing",
      last_tick_at: new Date(now).toISOString(),
      tick_count: (Number(objective.tick_count) || 0) + 1,
    }).catch(() => null);
    return { objective: objective.id, workspace: ws.id, status: "blocked", blocked_reason: "plan_missing" };
  }

  /* Real state, from the same single call the founder's dashboard makes. */
  const { data_limits, beliefs = [], ...osData } = await loadWorkspaceOSData(
    sr, ws.id, 168, ws, ws.owner_email,
  );
  const snapshot = buildOSSnapshot({ workspace: ws, beliefs, ...osData });

  /* Detail for every mission this objective already delegated — the mission row,
   * its steps and, above all, its Verdict. This is the only input that can close
   * a step, so it is read fresh every tick and never cached on the objective. */
  /* THE PLAN, DERIVED THE SAME WAY THE DECISION WILL DERIVE IT.
   *
   * `decideNext` plans from the objective row it is handed, so this hands it the
   * STORED steps rather than a normalised copy — otherwise a plan row with no
   * steps would arrive already carrying the statement as a step, the planner
   * would read that as "the founder wrote one", and the source recorded in the
   * founder's revision history would name them for a step the manager wrote.
   *
   * The same pure call is made here to get the PRE-image: what the plan looked
   * like before this tick decided anything, which is what `planDelta` compares
   * against and what the mission reads below are driven from. Two calls to a pure
   * function over the same input, not two planners. */
  const stored = Array.isArray(planRow.steps) ? planRow.steps : [];
  const objectiveWithStored = { ...objective, plan: stored };
  const planned = planObjective({ objective: objectiveWithStored, snapshot });
  const plan = planned.ok ? normalizePlan({ ...objectiveWithStored, plan: planned.steps }) : [];
  const stepsBefore = plan.map((s) => ({ ...s }));
  const missionViews = {};
  /* Which of this objective's missions had more verdicts than the loader's
   * ceiling. Named, never counted-and-forgotten: a step closed off a truncated
   * series was graded on rows that are only USUALLY the whole story. */
  const verdictsTruncated = [];
  for (const step of plan) {
    if (!step.mission_id || missionViews[step.mission_id]) continue;
    const mission = await sr.entities.Mission.get(step.mission_id).catch(() => null);
    if (!mission || mission.workspace_id !== ws.id) {
      missionViews[step.mission_id] = { mission: null, verdict: null, steps: [] };
      continue;
    }
    /* THE ATTEMPT SERIES, AND THE SHARED RULE OVER IT.
     *
     * This was `Verdict.filter({mission_id}, "-created_date", 1).catch(() => [])`
     * and it was the fourth site with that query — audited last, because unlike
     * the other three it was not obvious the row was ever SELECTED. It is.
     * `missionOutcome` in `super-agent.js` reads `verdict.passed === true` and
     * returns VERIFIED, which is what closes a plan step and what gets cited on
     * `Objective.evidence`; `carryForwardContext` cites the same row to the next
     * worker. So the manager grades on it, and grading on newest-by-write-time
     * is a proxy for highest-`attempt` that disagrees with the thing it proxies
     * on a backfill and on `report/entry.js`'s repair path — the path that mints
     * a Verdict after the fact when a crash lands between the status write and
     * `Verdict.create`. A superseded attempt could close a step, or fail one the
     * founder's own dashboard shows as passing.
     *
     * THE `.catch(() => [])` IS GONE, and it was the more dangerous half. Every
     * optional read around it degrades to an empty list, so it looked like the
     * house idiom — but an empty verdict list is not "no grade" here. Look at
     * the disjunction in `missionOutcome`: `verdict?.passed === true ||
     * snapshot?.verified === true`. Swallow the read and the FAILING verdict
     * disappears, the mission's OWN runtime snapshot is left unopposed, and the
     * step closes VERIFIED on the agent's self-report — a query hiccup buying a
     * §19 violation. `loadVerdictsForMissions` throws for exactly this reason,
     * and `tickSuperAgents` already catches per objective and records the error
     * on the result, so the failure is reported rather than flattered. */
    const [steps, loaded] = await Promise.all([
      sr.entities.Step.filter({ mission_id: step.mission_id }, "seq", 200).catch(() => []),
      loadVerdictsForMissions(sr, [step.mission_id]),
    ]);
    verdictsTruncated.push(...loaded.truncated_missions);
    missionViews[step.mission_id] = {
      mission,
      verdict: selectVerdicts(loaded.verdicts).get(step.mission_id)?.verdict ?? null,
      steps: steps || [],
    };
  }

  /* What this objective asked, and what came back. Both are read: an unanswered
   * question stops the tick, and an ANSWERED one is an instruction the manager
   * must carry out. Reading only the first is how a founder's decision becomes
   * a no-op. */
  const [openEscalations, answeredEscalations] = await Promise.all([
    loadOpenEscalations(sr, objective, ws),
    loadAnsweredEscalations(sr, objective, ws),
  ]);

  const decision = decideNext({
    objective: objectiveWithStored,
    snapshot,
    missionViews,
    openEscalations,
    answeredEscalations,
    capabilities: { linked_machine: Boolean(ws.cli_token_hash) },
    /* The company's memory of this outcome, travelling with the delegation.
     * Composed from rows the tick already loaded — the plan's prior missions,
     * their verdicts, the classified failure, the founder's answer — so it costs
     * no extra read and cannot cite anything this function did not see. Empty on
     * a first attempt, which is why an unchanged first delegation stays byte
     * identical to what it was before this layer existed. */
    carryForward: (step) => carryForwardContext({
      step,
      planRow: { ...planRow, steps: plan },
      missionViews,
      objective: objectiveWithStored,
      beliefs,
      /* WHICH CODEBASE THIS OUTCOME LIVES IN, so a lesson learned in another one
       * does not ride here on shared engineering vocabulary alone (see
       * `beliefRepo` in company-brain.js). Read from this plan's own prior
       * missions rather than resolved fresh: `resolveManagedRepo` runs later in
       * this tick, and a repo this objective has never run in is not a fact
       * about it. Null when the plan has no mission yet, which correctly
       * disables the rule rather than guessing. */
      repo: missionRepoFor(planRow, missionViews),
    }),
    /* Twin, from the approvals this tick already loaded. Not a second
     * history: citing a row the OS load did not see would be a lesson the
     * manager cannot show. The fold itself drops Twin-written answers
     * so one automatic yes cannot compound. */
    approvalHistory: Array.isArray(osData.approvals) ? osData.approvals : [],
    now,
  });

  /* ── act ─────────────────────────────────────────────────────────────────── */

  const members = memberEmailsList(ws, ws.owner_email);
  const manager = objective.owner_super_agent || planRow.owner_super_agent || superAgentUri(objective.department_id);
  const missionIds = Array.isArray(planRow.mission_ids) ? [...planRow.mission_ids] : [];
  const applied = [];
  let escalationApprovalId = objective.escalation_approval_id || null;
  let outcomeSummary = objective.outcome_summary || null;
  let status = decision.status;
  let blockedReason = decision.blocked_reason;

  /* THEIR RULES, READ BEFORE THEIR WORK IS STARTED — never after.
   *
   * A policy in this system can only ever make the company ask more (see
   * shared/policy.js). So this is consulted at exactly one moment: before a
   * delegation, where holding costs nothing and starting cannot be undone by a
   * cloud that does not own the tool session. Reading it after would produce
   * the one thing policy must never produce — a mission the user said to ask about,
   * already running.
   *
   * `applyPolicies` cannot return "proceed": there is no such verdict in its
   * vocabulary, which is why this branch only ever ADDS an escalation. */
  const policies = sr.entities.Policy?.filter
    ? await sr.entities.Policy.filter({ workspace_id: ws.id, status: "active" }, "-created_date", 50).catch(() => [])
    : [];

  for (const d of decision.decisions) {
    if (d.type === "delegate") {
      const step = decision.plan.find((s) => s.order === d.step_order) || null;
      const ruled = applyPolicies(policies, { objective, step, repo: d.repo || null });
      if (ruled.hold) {
        const raised = await escalate(sr, {
          ws,
          members,
          objective,
          manager,
          decision: { type: "escalate", reason: "policy", question: ruled.question, risk: "medium", missionId: null },
          openEscalations,
        });
        applied.push({ type: "delegate", ok: false, step_order: d.step_order, reason: "policy", error: ruled.question, policy_id: ruled.policy_id });
        if (raised.approval_id) escalationApprovalId = raised.approval_id;
        if (step) { step.status = "pending"; step.mission_id = null; }
        status = "blocked";
        blockedReason = "policy";
        continue;
      }
      const result = await delegate(sr, {
        ws, members, objective, manager, decision: d, appendStepFn, identity,
      });
      applied.push(result);
      if (result.ok) {
        const step = decision.plan.find((s) => s.order === d.step_order);
        if (step) step.mission_id = result.mission_id;
        if (result.mission_id && !missionIds.includes(result.mission_id)) {
          missionIds.push(result.mission_id);
        }
      } else {
        // Delegation refused (billing, no cli route, tenancy). That is not a
        // mission in flight, and pretending otherwise would make the plan claim
        // progress it does not have.
        const step = decision.plan.find((s) => s.order === d.step_order);
        if (step) {
          step.status = "pending";
          step.mission_id = null;
          step.last_error = String(result.error || "delegation refused").slice(0, 400);
        }
        status = "blocked";
        blockedReason = result.reason || "delegation_refused";
      }
      continue;
    }

    if (d.type === "escalate") {
      const raised = await escalate(sr, {
        ws, members, objective, manager, decision: d, openEscalations,
      });
      applied.push(raised);
      if (raised.approval_id) escalationApprovalId = raised.approval_id;
      continue;
    }

    if (d.type === "report_outcome") {
      outcomeSummary = d.summary;
      /* The citations travel with the outcome. A caller that is told an objective
       * was achieved and is not also told WHICH missions closed it has been given
       * a claim; §38 asks for the rows. They are not written to a new field —
       * `Plan.steps` and `Objective.evidence` already hold them, and a third copy
       * would be a third answer to "what closed this". */
      applied.push({
        type: "report_outcome",
        ok: true,
        outcome: d.outcome,
        citations: Array.isArray(d.citations) ? d.citations : [],
      });
    }
  }

  /* ── record ──────────────────────────────────────────────────────────────── */

  /* The plan first, then the objective. If the process dies between the two the
   * plan is ahead of the objective's status, which is the safe direction: the
   * dedupe key on a delegated step is already written, so the next tick observes
   * the mission it created instead of creating a second one. The reverse order
   * would let an objective claim `executing` for a step no plan records. */
  /* THE PLANNING EVENT ITSELF, recorded once, in a field that already exists.
   *
   * It goes first so the founder's revision history reads in the order things
   * happened: the plan was written, and then its first step was delegated. It is
   * written ONLY on the tick that actually planned — `stored.length === 0` is the
   * whole condition — because a "planned" line appearing every five minutes would
   * measure the cron rather than the manager, which is the same mistake
   * `planDelta` is careful not to make one line below.
   *
   * `Plan.steps` has no `provenance` property in `Plan.json`, and inventing one
   * would be a schema change made from inside a manager. So the source is
   * recorded here, in `revisions`, and in the goal text of the step itself — both
   * declared fields, both persisted, both read by surfaces that already exist. */
  const planningChange = (!stored.length && decision.plan_source)
    ? [{ order: 0, reason: "planned", detail: `source: ${decision.plan_source} — ${decision.plan_why}` }]
    : [];
  const changes = [...planningChange, ...planDelta(stepsBefore, decision.plan)];
  const revision = (Number(planRow.revision) || 0) + (changes.length ? 1 : 0);
  const planPatch = {
    steps: decision.plan,
    mission_ids: missionIds,
    owner_super_agent: manager,
    revision,
    last_tick_at: new Date(now).toISOString(),
  };
  if (changes.length) {
    const at = new Date(now).toISOString();
    planPatch.revisions = [
      ...(Array.isArray(planRow.revisions) ? planRow.revisions : []),
      ...changes.map((c) => ({ revision, at, reason: c.reason, detail: String(c.detail || "").slice(0, 400) })),
    ].slice(-80);
  }
  await sr.entities.Plan.update(planRow.id, planPatch).catch(() => null);

  const patch = {
    status,
    blocked_reason: status === "blocked" ? blockedReason : null,
    owner_super_agent: manager,
    evidence: mergeEvidence(objective.evidence, decision.evidence),
    outcome_summary: outcomeSummary,
    escalation_approval_id: status === "blocked" ? escalationApprovalId : null,
    last_tick_at: new Date(now).toISOString(),
    tick_count: (Number(objective.tick_count) || 0) + 1,
  };
  if (OBJECTIVE_TERMINAL.includes(status) && !objective.closed_at) {
    patch.closed_at = new Date(now).toISOString();
  }
  await sr.entities.Objective.update(objective.id, patch).catch(() => null);

  return {
    objective: objective.id,
    plan: planRow.id,
    workspace: ws.id,
    status,
    blocked_reason: patch.blocked_reason,
    applied,
    observations: decision.observations,
    plan_revision: revision,
    /* Reported, not inferred. A caller that is told an objective is executing and
     * is not told whether its plan is the founder's or the manager's has been
     * given half the fact — and `null` here means the planner refused, which is a
     * third state and not the same as "the founder wrote none". */
    plan_source: decision.plan_source,
    plan_why: decision.plan_why,
    steps_verified: decision.plan.filter((s) => s.status === "verified").length,
    steps_total: decision.plan.length,
    /* The bound, said out loud. Empty is the normal answer and it is a claim:
     * "every verdict these missions have, this tick saw." A mission named here
     * hit the ceiling, so the grade it was managed on came off a series with an
     * unread tail — and the reader can go look, which is the whole point of
     * naming ids instead of reporting a count. */
    verdicts_truncated_missions: verdictsTruncated,
  };
}

/* ── the two doors ─────────────────────────────────────────────────────────── */


/**
 * Delegate one plan step, through the one funnel.
 *
 * Billing is reserved first and released on refusal, exactly as
 * `workspace/start_machine_mission` does it. A Super Agent that could create
 * missions outside the meter would be a way to get free runs by writing a plan.
 */
async function delegate(sr, { ws, members, objective, manager, decision, appendStepFn, identity }) {
  /* WHERE THE WORK WOULD RUN, DECIDED BEFORE ANYTHING IS SPENT.
   *
   * The funnel fails closed on a machine mission with no `owner/name`, so a
   * delegation that cannot name a repository is refused however far it gets.
   * Two things follow, and both were wrong until this moved up here:
   *
   *   · IT MUST NOT COST A RUN. `reserveMissionRun` used to happen first, so a
   *     company with no repository connected reserved a run, got a 400 from the
   *     funnel, and relied on the release path to give it back. Not taking the
   *     reservation is better than giving it back, and it is one line earlier.
   *   · THE FOUNDER MUST READ A SENTENCE, NOT A 400. The refusal used to reach
   *     them as `blocked_reason: "enqueue_refused"` carrying the funnel's own
   *     wire text — "repo is required for machine_queue missions (owner/name)".
   *     That is a message for a caller, not for the person who has to fix it.
   *     `no_repo` is a first-class block reason with a rule in RECOVERY_POLICY
   *     and a sentence in OBJECTIVE_BLOCK_TITLES, so it lands in their queue as
   *     "Objective cannot start — NO REPOSITORY CONNECTED", the same shape
   *     NOT STAFFED already has. §38: the honest refusal is the product. */
  const agentRow = decision.agent_id && sr.entities.Agent?.get
    ? await sr.entities.Agent.get(decision.agent_id).catch(() => null)
    : null;
  const repo = await resolveManagedRepo(sr, { workspaceId: ws.id, agentRow, preferred: decision.repo });
  if (!repo) {
    return {
      type: "delegate",
      ok: false,
      step_order: decision.step_order,
      reason: "no_repo",
      error: "No repository is bound to this work. Connect a repository, or set one "
        + "on the employee, so a linked machine knows what to check out.",
    };
  }

  const reserved = await reserveMissionRun(sr, ws);
  if (!reserved.ok) {
    return {
      type: "delegate",
      ok: false,
      step_order: decision.step_order,
      reason: "billing",
      error: reserved.gate?.reason || reserved.error || "plan limit reached",
    };
  }

  /* THE RESERVATION IS RELEASED UNLESS THIS CALL ACTUALLY CREATED A MISSION.
   *
   * Two leaks lived here, and both charged the founder for work that did not
   * happen:
   *
   *   DEDUPE. `enqueueMachineMission` returns `{ok: true, deduped: true}` when
   *   another writer already owns this `dedupe_key` — the mission exists, but
   *   THIS call did not create it. The old code released only on `!ok`, so two
   *   overlapping ticks over one plan step reserved two runs and produced one
   *   mission. On the free plan that is two of three monthly runs for one unit
   *   of work, and the 402 arrives a third early.
   *
   *   THROW. `enqueueMachineMission` can throw after the reserve — `Contract.create`
   *   and the follow-up `Mission.update` are unguarded — and the exception
   *   escaped `delegate`, escaped `manageObjective`, and was swallowed by the
   *   tick's own `.catch`. The run stayed spent with nothing to show for it.
   *
   * `finally` with a settled flag covers both, and covers the paths nobody has
   * written yet, which is the reason to spend a closure on it rather than adding
   * a third release call. */
  let created = false;
  try {
  const enqueued = await enqueueMachineMission(sr, {
    workspace: reserved.workspace || ws,
    ownerEmail: ws.owner_email,
    members,
    goal: decision.goal,
    title: decision.title || null,
    agentId: decision.agent_id,
    environmentId: decision.environment_id,
    doneWhen: decision.done_when,
    // `refuse`, not `quarantine`. The Super Agent authored this value from the
    // done-when vocabulary; if it is not recognised that is a bug in the manager,
    // and a mission that silently runs against a different definition of done
    // than its objective declared is worse than no mission.
    doneWhenPolicy: "refuse",
    executor: decision.executor,
    repo,
    appendStep: appendStepFn,
    identity,
    dedupeKey: decision.dedupe_key,
  });

  if (!enqueued.ok) {
    return {
      type: "delegate",
      ok: false,
      step_order: decision.step_order,
      reason: "enqueue_refused",
      error: enqueued.error,
    };
  }

  /* The reservation is EARNED here and nowhere else: a mission row exists
   * because this call created it. `deduped` means another writer created it, so
   * `created` stays false and the `finally` gives the run back. */
  created = !enqueued.deduped;

  /* Who delegated this, on the signed append-only ledger, beside the rest of the
   * mission's history. The founder must always be able to see that a manager —
   * not the user — created this work, and a signature means it cannot be rewritten. */
  if (typeof appendStepFn === "function") {
    await appendStepFn(sr, {
      mission_id: enqueued.mission_id,
      owner_email: ws.owner_email,
      workspace_member_emails: members,
      workspace_id: ws.id,
      acl_epoch: Number(ws.acl_epoch) || 0,
      kind: "plan",
      title: `Delegated by ${manager}`,
      detail: [
        `Objective: ${objective.statement}`,
        objective.target ? `Target: ${objective.target}` : null,
        `Plan step ${decision.step_order}, attempt ${decision.attempt}`,
        `Employee: ${decision.agent_id}`,
        `Tool: ${decision.executor}`,
        decision.environment_id ? `Execution Worker: ${decision.environment_id}` : "Execution Worker: any linked machine",
        `Why this employee: ${decision.why}`,
        /* WHO DECIDED THIS WAS A STEP. Written into the signed, append-only
         * ledger beside the mission, because "the founder wrote it" and "the
         * manager derived it from their objective row" are different facts about
         * the same mission and only one of them is true. A delegation that
         * cannot say which is a delegation of work whose origin is unknown. */
        decision.plan_source ? `Step source: ${decision.plan_source} — ${decision.plan_why || ""}`.trim() : null,
        decision.precedent?.confident
          ? `Twin: ${decision.precedent.reason}`
          : null,
      ].filter(Boolean).join("\n"),
      payload: {
        actor: "super_agent",
        super_agent: manager,
        objective_id: objective.id,
        plan_step: decision.step_order,
        attempt: decision.attempt,
        agent_id: decision.agent_id,
        environment_id: decision.environment_id || null,
        dedupe_key: decision.dedupe_key,
        plan_source: decision.plan_source || null,
        plan_provenance: Array.isArray(decision.plan_provenance) ? decision.plan_provenance : [],
        precedent: decision.precedent || null,
      },
    }, identity).catch(() => null);

    /* Same CODE CONTEXT wire as hire — worker-prompt reads payload.code_context.
     * Managed missions used to ship colder than hire first-work; that gap made
     * Super Agents look like dispatchers of blind employees rather than managers
     * who briefed them. Only on a real create (not dedupe). */
    if (!enqueued.deduped) {
      const agent = agentRow && agentRow.workspace_id === ws.id ? agentRow : null;
      const codeContext = buildManagedCodeContext({
        agent,
        objective,
        step: { order: decision.step_order, title: decision.title },
        why: decision.why,
      });
      // Prefer repo-observed lines when the Agent has none but the bound repo does.
      if ((!agent?.code_context?.lines?.length) && repo && sr.entities.Repository?.filter) {
        const [bound] = await sr.entities.Repository
          .filter({ workspace_id: ws.id, full_name: repo, status: "active" }, "-created_date", 1)
          .catch(() => []);
        if (bound?.understanding?.code_context?.lines?.length) {
          Object.assign(codeContext, bound.understanding.code_context);
        }
      }
      const ctxLabel = codeContext.digest === "managed-standing" || codeContext.digest === "hire-standing"
        ? "STANDING CONTEXT"
        : "CODE CONTEXT";
      await appendStepFn(sr, {
        mission_id: enqueued.mission_id,
        owner_email: ws.owner_email,
        workspace_member_emails: members,
        workspace_id: ws.id,
        acl_epoch: Number(ws.acl_epoch) || 0,
        kind: "note",
        title: `${ctxLabel} · ${codeContext.digest}`,
        detail: codeContext.lines.join("\n"),
        payload: { code_context: codeContext, source: "super_agent_delegate" },
      }, identity).catch(() => null);
    }
  }

  return {
    type: "delegate",
    ok: true,
    step_order: decision.step_order,
    mission_id: enqueued.mission_id,
    deduped: Boolean(enqueued.deduped),
    agent_id: decision.agent_id,
  };
  } finally {
    /* Give the run back unless this call created the mission. Swallowed on
     * purpose: a release that fails must not turn a successful delegation into
     * a thrown one, and the counter self-heals on the next billing period. The
     * failure it protects against — a charge with no mission — is the one that
     * reaches the founder's invoice. */
    if (!created) await releaseMissionRun(sr, ws).catch(() => null);
  }
}

/**
 * Raise the one question, in the one channel.
 *
 * Idempotent by construction: an unanswered escalation for the same reason ends
 * the call. A tick that runs every five minutes and asks the same question every
 * time is not an escalation channel, it is a denial of service on the founder's
 * attention.
 */
async function escalate(sr, { ws, members, objective, manager, decision, openEscalations }) {
  const already = (openEscalations || []).find((a) => !a.answered && a.pattern === patternFor(decision.reason));
  if (already) {
    return { type: "escalate", ok: true, reason: decision.reason, approval_id: already.id, deduped: true };
  }

  // No mission → nothing `functions/answer` could authorise against. The objective
  // itself carries the escalation into the judgment queue instead; see the file
  // header. This is not a dropped escalation, and the return value says so.
  if (!decision.mission_id) {
    return {
      type: "escalate",
      ok: true,
      reason: decision.reason,
      approval_id: null,
      via: "objective_queue",
      question: decision.question,
    };
  }

  const approval = await sr.entities.Approval.create({
    mission_id: decision.mission_id,
    workspace_id: ws.id,
    owner_email: ws.owner_email,
    workspace_member_emails: members,
    acl_epoch: Number(ws.acl_epoch) || 0,
    objective_id: objective.id,
    raised_by: manager,
    question: decision.question,
    options: ["approve", "deny"],
    risk: decision.risk || "medium",
    // The third kind. `operational` would never reach the founder's queue and
    // `payment` would be a lie about what is being decided.
    kind: "judgment",
    pattern: patternFor(decision.reason),
    answered: false,
  }).catch(() => null);

  if (!approval?.id) {
    return { type: "escalate", ok: false, reason: decision.reason, error: "approval create failed" };
  }
  return { type: "escalate", ok: true, reason: decision.reason, approval_id: approval.id, via: "approval" };
}

/** One pattern per reason, so the Twin learns per class and dedupe is exact. */
function patternFor(reason) {
  return `${ESCALATION_PATTERN}: ${reason}`;
}

/**
 * Escalations this objective raised that nobody has answered.
 *
 * Read by `objective_id` where the store supports it, then re-narrowed in memory
 * to this objective and this tenant — a store that ignored an unknown filter key
 * would otherwise hand back every open approval there is, and a foreign one
 * would silently stop a tick that has nothing to wait for.
 */
export async function loadOpenEscalations(sr, objective, ws) {
  if (!sr?.entities?.Approval?.filter) return [];
  const rows = await sr.entities.Approval
    .filter({ objective_id: objective.id, answered: false }, "-created_date", 20)
    .catch(() => []);
  return (rows || []).filter((a) => a
    && !a.answered
    && a.objective_id === objective.id
    && (!a.workspace_id || !ws?.id || a.workspace_id === ws.id));
}

/**
 * Escalations this objective raised that the founder HAS answered.
 *
 * Three narrowings, and each one is a way the manager could otherwise act on a
 * decision that was not made about this objective:
 *
 *   · `objective_id` — re-checked in memory, because a store that ignores an
 *     unknown filter key would hand back every answered approval there is.
 *   · `kind === "judgment"` — a worker's own `operational` question on the same
 *     mission is not the manager's question, and answering one must never
 *     silently unblock the other.
 *   · `workspace_id` — tenancy is verified against the live Workspace row, not
 *     trusted from the pointer. An escalation in another tenant is not this
 *     objective's escalation even if the id somehow matched.
 *
 * `answered_by` is deliberately NOT narrowed to `human`: `payment`/`judgment`
 * rows are never auto-answered by the Twin (they are created `answered: false`
 * and nothing else writes them), so the only writer is `functions/answer`.
 */
export async function loadAnsweredEscalations(sr, objective, ws) {
  if (!sr?.entities?.Approval?.filter) return [];
  const rows = await sr.entities.Approval
    .filter({ objective_id: objective.id, answered: true }, "-answered_at", 20)
    .catch(() => []);
  return (rows || []).filter((a) => a
    && a.answered
    && a.objective_id === objective.id
    && a.kind === "judgment"
    && (!a.workspace_id || a.workspace_id === ws?.id));
}

/** Append new citations, newest last, without unbounded growth. */
function mergeEvidence(existing, added) {
  const out = Array.isArray(existing) ? [...existing] : [];
  const seen = new Set(out.map((e) => `${e.type}:${e.id}:${e.detail}`));
  for (const e of added || []) {
    const key = `${e.type}:${e.id}:${e.detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out.slice(-60);
}
