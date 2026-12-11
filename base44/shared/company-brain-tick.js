/**
 * The Company Brain's hands — and it has fewer than any other layer.
 *
 * `company-brain.js` decides. This file carries the decision out, and there are
 * exactly two things it may WRITE:
 *
 *   order   → hand `tickSuperAgents` the sequence to work through. It removes
 *             nothing; under the per-tick cap the ordering decides which
 *             objectives get this five minutes and which wait for the next.
 *   record  → write ONE Deliberation when the decision changed, and fold Belief
 *             rows for what the company learned. Both are inert data.
 *
 * It still cannot create a mission, answer an approval, block an objective,
 * hire anyone, or touch a repository — a Brain that could act would be a worker
 * and a governor at once, which is the failure §19 exists to prevent.
 *
 * COLD START IS NOT A THIRD WRITE. When an Objective exists and this workspace
 * has no running/verifying mission, the tick INVOKES the manager (`manageObjective`)
 * so the company can plan or honestly block. The manager owns those doors. The
 * bug this closes: a founder states one Objective and walks away; nothing is in
 * flight yet because nothing has been delegated yet; a tick that returned
 * because "nothing is open" would never open anything. The Brain does not
 * invent the work — it wakes the layer that already knows how to refuse.
 *
 * THE DOOR THAT WAS REMOVED, and why it is worth naming. This file first had a
 * third: an ADMISSION LIST that the manager was only allowed to manage from, and
 * a `surfaceWithheld` that blocked the rest. `test/harness/super-agent-run.js`
 * caught it end to end — on an objective failing its second attempt, the manager
 * would have escalated `recovery_exhausted` and raised the `approve`/`deny`
 * Approval that is the founder's only way back to a fresh recovery budget. The
 * Brain classified the same failure `wrong_strategy`, withheld the objective,
 * and the Approval was never created. It had replaced an answerable question
 * with an unanswerable statement. Every refusal the manager needs, the manager
 * already performs; an upstream veto could only take away the question. See
 * `BRAIN_RANK`.
 *
 * WHAT IT WILL NOT DO:
 *
 *   · It will not write a Deliberation on every tick. A reasoning record that
 *     appears every five minutes measures the cron, not the company — the same
 *     mistake `planDelta` is careful not to make. One row per CHANGE of
 *     decision, and the unchanged ticks are silent.
 *   · It will not learn the same thing twice. A failure the company hit on
 *     Monday would otherwise be re-folded every five minutes until somebody
 *     fixed it, and the memory would claim it had been learned two thousand
 *     times.
 *   · It will not stop the company by failing. On error the order is `null`,
 *     which the manager reads as no opinion and works exactly as it did before
 *     this file existed.
 */
import { buildOSSnapshot } from "./os-brief.js";
import { loadWorkspaceOSData, memberEmailsList } from "./os-snapshot.js";
import { OBJECTIVE_TERMINAL } from "./super-agent.js";
import { appendStep as appendLedgerStep } from "./steps.js";
import {
  diversifyObjectives,
  manageObjective,
  MAX_OBJECTIVES_PER_TICK,
} from "./super-agent-tick.js";
import {
  readCompanyModel,
  prioritizeObjectives,
  learningsFrom,
  brainView,
  decisionSummary,
  COMPANY_BRAIN_SCHEMA,
  BRAIN_URI,
} from "./company-brain.js";

/** Mission statuses that mean work is already in flight — not a cold start. */
export const OPEN_MISSION_STATUSES = Object.freeze(["running", "verifying"]);

/**
 * How many workspaces one Brain tick will think about.
 *
 * The Brain costs ONE OS load per workspace, where the Super Agent below it
 * costs one per objective — so this cap is generous relative to what it buys.
 * It exists at all because a tick shares its five minutes with the mission loop,
 * and a manager that eats the mission loop's budget stalls the work it manages.
 */
export const MAX_WORKSPACES_PER_TICK = 4;

/** How many Objective rows the scan reads before grouping. */
export const OBJECTIVE_SCAN_CAP = 120;

/** How many Belief rows are loaded into the model. Bounded for the same reason. */
export const BELIEF_CAP = 200;

/**
 * One Brain tick.
 *
 * @param {object} sr service-role client
 * @param {object} [opts]
 * @param {string} [opts.objectiveId] think about exactly one objective's workspace
 * @param {object|null} [opts.identity]
 * @param {number} [opts.now]
 * @param {function} [opts.appendStepFn] forwarded to the manager on cold start
 * @returns {Promise<{schema:string, available:boolean, order:string[]|null,
 *   workspaces:object[], managed:object|null, cold_start:boolean}>}
 */
export async function tickCompanyBrain(sr, {
  objectiveId = null,
  identity = null,
  now = Date.now(),
  appendStepFn = null,
  /* Default true so an isolated Brain tick can still wake a cold workspace.
   * The product advance path MUST pass false: it already calls tickSuperAgents
   * next, and a Brain that also manageObjective's would double-count tick_count
   * and hide the delegate from the manager's applied list (e2e:super-agent /
   * e2e:customer-ops). COMPANY-BRAIN.md: the Brain creates no mission. */
  invokeManager = true,
} = {}) {
  if (!sr?.entities?.Objective?.filter) {
    /* No Objective store means no company to reason about. `order: null` is the
     * value that means NO OPINION — the manager then runs unchanged, which is
     * the correct behaviour for a layer that is not available. */
    return {
      schema: COMPANY_BRAIN_SCHEMA,
      available: false,
      order: null,
      workspaces: [],
      managed: null,
      cold_start: false,
    };
  }

  const objectives = await openObjectivesForBrain(sr, { objectiveId });
  if (!objectives.length) {
    return {
      schema: COMPANY_BRAIN_SCHEMA,
      available: true,
      order: [],
      workspaces: [],
      managed: null,
      cold_start: false,
    };
  }

  const byWorkspace = new Map();
  for (const o of objectives) {
    const key = o.workspace_id || "__none__";
    if (!byWorkspace.has(key)) byWorkspace.set(key, []);
    byWorkspace.get(key).push(o);
  }

  const workspaces = [];
  const order = [];
  for (const [workspaceId, rows] of [...byWorkspace.entries()].slice(0, MAX_WORKSPACES_PER_TICK)) {
    if (workspaceId === "__none__") continue;
    const result = await thinkAboutWorkspace(sr, workspaceId, rows, { identity, now })
      .catch((e) => ({
        workspace_id: workspaceId,
        error: e?.message ?? String(e),
        where: e?.name ?? "Error",
        /* A workspace the Brain could not think about keeps its existing order.
         * Failing open is the deliberate choice: an unavailable Brain slows
         * nothing down, and one that silently reordered a tenant's work into
         * the back of a capped queue on the way to crashing would be worse than
         * one that never ran. */
        order: rows.map((o) => o.id),
      }));
    workspaces.push(result);
    order.push(...(result.order || []));
  }

  /* Objectives in workspaces this tick did not reach keep their place, appended
   * in the order the scan found them. The Brain having no opinion about a
   * tenant is not a reason to move its work. */
  const considered = new Set(order);
  for (const o of objectives) {
    if (!considered.has(o.id)) order.push(o.id);
  }

  /* COLD START. An Objective with no mission in flight is the founder's first
   * day, and a tick that returned here because nothing was open would never
   * open anything. The manager plans or blocks; this layer does not invent
   * steps and does not create the mission itself — unless this tick is the
   * only caller (invokeManager). On advance, tickSuperAgents is that caller. */
  const woken = invokeManager
    ? await invokeManagerIfCold(sr, {
      objectives,
      order,
      objectiveId,
      appendStepFn,
      identity,
      now,
    })
    : { cold_start: false, managed: null };

  return {
    schema: COMPANY_BRAIN_SCHEMA,
    available: true,
    order,
    workspaces,
    managed: woken.managed,
    cold_start: woken.cold_start,
  };
}

/** Every objective a Brain still has an opinion about. */
export async function openObjectivesForBrain(sr, { objectiveId = null, cap = OBJECTIVE_SCAN_CAP } = {}) {
  if (objectiveId) {
    const one = await sr.entities.Objective.get?.(objectiveId).catch(() => null);
    if (!one?.workspace_id || OBJECTIVE_TERMINAL.includes(one.status)) return [];
    /* The whole workspace, not just the one objective. "What matters most right
     * now" cannot be answered by looking at one outcome, and the founder asking
     * for one objective to be reconsidered is asking about it IN CONTEXT. */
    const siblings = await sr.entities.Objective
      .filter({ workspace_id: one.workspace_id }, "-created_date", cap).catch(() => []);
    const rows = (siblings || []).filter((o) => o?.id && !OBJECTIVE_TERMINAL.includes(o.status));
    return rows.some((o) => o.id === one.id) ? rows : [one, ...rows];
  }
  const rows = await sr.entities.Objective.filter({}, "-created_date", cap).catch(() => []);
  return (rows || []).filter((o) => o?.id && !OBJECTIVE_TERMINAL.includes(o.status));
}

/**
 * One workspace: read real state, model it, decide, record, surface.
 */
export async function thinkAboutWorkspace(sr, workspaceId, objectives, { identity = null, now = Date.now() } = {}) {
  const ws = await sr.entities.Workspace.get(workspaceId).catch(() => null);
  if (!ws) {
    /* No tenant, no reasoning — and no reordering either. An objective whose
     * workspace cannot be read is the Super Agent's problem to name (it writes
     * `workspace_missing`), not the Brain's to move. */
    return { workspace_id: workspaceId, error: "workspace_missing", order: objectives.map((o) => o.id) };
  }

  /* The same single call the founder's dashboard makes. There is no second view
   * of the company, and a Brain with a private one would be wrong exactly when
   * the founder was looking at something else. */
  const { data_limits, ...osData } = await loadWorkspaceOSData(sr, ws.id, 168, ws, ws.owner_email);
  const snapshot = buildOSSnapshot({ workspace: ws, ...osData });

  const repositories = sr.entities.Repository?.filter
    ? await sr.entities.Repository
      .filter({ workspace_id: ws.id, status: "active" }, "-created_date", 20)
      .catch(() => [])
    : [];

  const beliefs = await loadBeliefs(sr, ws);
  const model = readCompanyModel({
    snapshot,
    workspace: ws,
    persisted: beliefs,
    approvals: osData.approvals || [],
    repositories: repositories || [],
    now,
  });

  /* Plans and mission views, so a deliberation can read the same failure the
   * manager would. Loaded once per workspace rather than once per objective:
   * `loadWorkspaceOSData` already read the plans. */
  const planByObjective = {};
  for (const p of osData.plans || []) {
    if (p?.objective_id) planByObjective[p.objective_id] = p;
  }
  const missionViewsByObjective = await loadMissionViews(sr, ws, objectives, planByObjective);

  const thought = prioritizeObjectives({
    objectives,
    model,
    planByObjective,
    missionViewsByObjective,
    now,
  });

  /* ── record ──────────────────────────────────────────────────────────────── */

  const members = memberEmailsList(ws, ws.owner_email);
  const recorded = { deliberations: 0, beliefs: 0 };

  for (const d of thought.deliberations) {
    const wrote = await recordDeliberation(sr, { ws, members, deliberation: d, bottleneck: thought.bottleneck });
    if (wrote) recorded.deliberations += 1;
  }

  for (const objective of objectives) {
    const learned = learningsFrom({
      objective,
      planRow: planByObjective[objective.id] || null,
      missionViews: missionViewsByObjective[objective.id] || {},
      now,
    });
    for (const b of learned) {
      const wrote = await recordBelief(sr, { ws, members, belief: b, objective, existing: beliefs });
      if (wrote) {
        recorded.beliefs += 1;
        beliefs.push(wrote);
      }
    }
  }

  return {
    workspace_id: ws.id,
    order: thought.order,
    /* Reported as data, never written to the objective. A deferred objective
     * keeps whatever status it had; the founder sees this through
     * `snapshot.brain.decisions`, which is analysis, and through the manager's
     * own queue item if there is something the user actually has to do. */
    deferred: thought.deferred.map((w) => ({
      objective_id: w.objective_id,
      decision: w.decision,
      why: w.summary.why,
      unknowns: w.summary.unknowns,
      weakest_points: w.summary.weakest_points,
    })),
    bottleneck: thought.bottleneck,
    attention: thought.attention,
    recorded,
  };
}

/* ── the three doors ───────────────────────────────────────────────────────── */

/**
 * Write the reasoning record — ONLY when the decision changed.
 *
 * The comparison is against the last Deliberation this objective has, by
 * `decision` alone. Comparing the whole record would write a row every time a
 * count in the evidence moved by one, which is a row per tick wearing a
 * disguise. Comparing the decision means the history reads as what it is: the
 * moments the company changed its mind.
 *
 * @returns {Promise<object|null>} the created row, or null when nothing changed
 */
export async function recordDeliberation(sr, { ws, members, deliberation, bottleneck = null }) {
  if (!sr?.entities?.Deliberation?.create) return null;
  const objectiveId = deliberation?.subject?.id || null;

  if (objectiveId && sr.entities.Deliberation.filter) {
    const prior = await sr.entities.Deliberation
      .filter({ objective_id: objectiveId }, "-created_date", 1).catch(() => []);
    const last = (prior || [])[0];
    if (last
      && last.workspace_id === ws.id
      && last.decision === deliberation.decision) return null;
  }

  return sr.entities.Deliberation.create({
    workspace_id: ws.id,
    owner_email: ws.owner_email,
    workspace_member_emails: members,
    acl_epoch: Number(ws.acl_epoch) || 0,
    objective_id: objectiveId,
    decision: deliberation.decision,
    why: deliberation.why || null,
    objective_statement: deliberation.objective || null,
    context: deliberation.context || [],
    constraints: deliberation.constraints || [],
    evidence: deliberation.evidence || [],
    unknowns: deliberation.unknowns || [],
    options: deliberation.options || [],
    plan: deliberation.plan || null,
    expected_outcome: deliberation.expected_outcome || null,
    verification: deliberation.verification || null,
    recovery: deliberation.recovery || null,
    challenges: (deliberation.challenges || []).map((c) => ({
      question: c.question,
      verdict: c.verdict,
      detail: String(c.detail || "").slice(0, 800),
    })),
    citations: deliberation.citations || [],
    bottleneck: bottleneck?.known ? bottleneck.bottleneck : null,
    recorded_by: BRAIN_URI,
  }).catch(() => null);
}

/**
 * Fold one belief, once.
 *
 * Deduped on (kind, statement) against what the workspace already holds. Without
 * that, a failure the company hit on Monday would be re-learned every five
 * minutes until somebody fixed it, and the memory would say the company had
 * learned the same thing two thousand times.
 */
export async function recordBelief(sr, { ws, members, belief: b, objective = null, existing = [] }) {
  if (!sr?.entities?.Belief?.create) return null;
  if (!b?.kind || !b?.statement) return null;
  if ((existing || []).some((e) => e?.kind === b.kind && e?.statement === b.statement)) return null;

  return sr.entities.Belief.create({
    workspace_id: ws.id,
    owner_email: ws.owner_email,
    workspace_member_emails: members,
    acl_epoch: Number(ws.acl_epoch) || 0,
    kind: b.kind,
    statement: b.statement,
    standing: b.standing || "evidenced",
    citations: b.citations || [],
    failure_class: b.citations?.find((c) => c?.type === "failure_class")?.id || null,
    objective_id: objective?.id || null,
    observed_at: b.observed_at || null,
    valid: b.valid !== false,
    recorded_by: BRAIN_URI,
  }).catch(() => null);
}

/* THERE IS NO `surfaceWithheld`, AND THERE WAS.
 *
 * It wrote `status: "blocked"` with a Brain-authored reason onto any objective
 * the Brain declined to spend on, so the deferral would reach the founder
 * through `buildJudgmentQueue`'s objective feed. It looked right — one queue, no
 * new counter, the docstring on that function honoured.
 *
 * It was wrong for a reason the queue cannot show. An item in that queue is a
 * thing the founder must DO something about, and every existing entry has an
 * action behind it: answer this Approval, hire someone, state a target. A
 * deferral has none — the Brain simply spent this tick elsewhere and will
 * reconsider on the next one. Putting it there would have grown the "needs you"
 * count without growing the number of things the user can act on, which is the exact
 * metric §11 says this layer exists to shrink.
 *
 * Worse, on an objective the manager had already blocked it raced the manager's
 * own reason, and the founder's queue would have flickered between two sentences
 * about one problem on alternating ticks.
 *
 * So a deferral is REPORTED (the tick's return value) and READABLE
 * (`snapshot.brain.decisions`, and the Deliberation row it wrote), and it never
 * touches the Objective. */

/* ── cold start: wake the manager when nothing is in flight ────────────────── */

/**
 * Whether this workspace already has work in flight.
 *
 * `running` and `verifying` are the two states `bin/tick.js` treats as open.
 * A completed/blocked/failed mission is not in flight — a new Objective beside
 * one of those is still a cold start.
 */
export async function workspaceHasOpenMission(sr, workspaceId) {
  if (!sr?.entities?.Mission?.filter || !workspaceId) return false;
  for (const status of OPEN_MISSION_STATUSES) {
    const rows = await sr.entities.Mission
      .filter({ workspace_id: workspaceId, status }, "created_date", 1)
      .catch(() => []);
    if ((rows || []).some((m) => m?.id && m.workspace_id === workspaceId && m.status === status)) {
      return true;
    }
  }
  return false;
}

/**
 * When an Objective exists and its workspace has no open mission, invoke the
 * manager. The manager plans or blocks; this function does not invent steps.
 *
 * Scoped to COLD workspaces only, so a tenant that already has a mission in
 * flight is left to `tickSuperAgents` on the advance path — invoking both
 * would double-count `tick_count` on every five-minute tick, not just the first.
 *
 * @returns {Promise<{cold_start:boolean, managed:object|null}>}
 */
export async function invokeManagerIfCold(sr, {
  objectives = [],
  order = [],
  objectiveId = null,
  appendStepFn = null,
  identity = null,
  now = Date.now(),
} = {}) {
  const cold = [];
  const seen = new Set();
  for (const o of objectives) {
    const wsId = o?.workspace_id;
    if (!wsId || seen.has(wsId)) continue;
    seen.add(wsId);
    const open = await workspaceHasOpenMission(sr, wsId).catch(() => false);
    if (!open) {
      for (const row of objectives) {
        if (row?.workspace_id === wsId) cold.push(row);
      }
    }
  }

  if (!cold.length) return { cold_start: false, managed: null };

  const candidates = objectiveId
    ? cold.filter((o) => o.id === objectiveId)
    : diversifyObjectives(cold, MAX_OBJECTIVES_PER_TICK, order);

  if (!candidates.length) return { cold_start: true, managed: { managed: [] } };

  /* Same ledger append the advance tick uses. A caller may pass their own;
   * without one, enqueue would refuse "appendStep required" and a cold start
   * would plan then fail to delegate for a reason that is not the founder's. */
  const append = typeof appendStepFn === "function" ? appendStepFn : appendLedgerStep;

  const managed = [];
  for (const objective of candidates) {
    managed.push(
      await manageObjective(sr, objective, { appendStepFn: append, identity, now })
        .catch((e) => ({
          objective: objective.id,
          error: e?.message ?? String(e),
          where: e?.name ?? "Error",
        })),
    );
  }

  return { cold_start: true, managed: { managed } };
}

/* ── loaders ───────────────────────────────────────────────────────────────── */

/** Belief rows for this workspace. Degrades to none if the entity is not deployed. */
export async function loadBeliefs(sr, ws) {
  if (!sr?.entities?.Belief?.filter) return [];
  const rows = await sr.entities.Belief
    .filter({ workspace_id: ws.id }, "-created_date", BELIEF_CAP).catch(() => []);
  return (rows || []).filter((b) => b?.id && b.workspace_id === ws.id);
}

/**
 * Mission, verdict and steps for every mission an objective's plan already
 * produced — the only input that can classify a failure.
 *
 * Tenancy is re-checked on every mission rather than trusted from the plan's
 * pointer, exactly as `manageObjective` does it: a mission id that belongs to
 * another workspace must read as no mission, never as an empty one.
 */
export async function loadMissionViews(sr, ws, objectives, planByObjective) {
  const out = {};
  for (const o of objectives) {
    const plan = planByObjective[o.id];
    const steps = Array.isArray(plan?.steps) ? plan.steps : [];
    const ids = [...new Set(steps.map((s) => s?.mission_id).filter(Boolean))];
    if (!ids.length) { out[o.id] = {}; continue; }
    const views = {};
    for (const id of ids) {
      const mission = await sr.entities.Mission?.get?.(id).catch(() => null);
      if (!mission || mission.workspace_id !== ws.id) {
        views[id] = { mission: null, verdict: null, steps: [] };
        continue;
      }
      const [missionSteps, verdicts] = await Promise.all([
        sr.entities.Step?.filter?.({ mission_id: id }, "seq", 200).catch(() => []) ?? [],
        sr.entities.Verdict?.filter?.({ mission_id: id }, "-created_date", 1).catch(() => []) ?? [],
      ]);
      views[id] = { mission, verdict: (verdicts || [])[0] || null, steps: missionSteps || [] };
    }
    out[o.id] = views;
  }
  return out;
}

/* The read-only half lives in `company-brain.js` and is re-exported here so a
 * caller that already imports the tick does not need a second import. It is
 * DEFINED there rather than here for one hard reason: `os-brief.js` renders it
 * into the snapshot, and this file imports `os-brief.js` — defining it here
 * would close an import cycle between the view and the thing it views. */
export { brainView, decisionSummary };
