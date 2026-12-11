/**
 * The founder's outcome surface — Runtime facts → words a founder reads.
 *
 * THE-COMPANY.md §7 (the founder provides objectives), §9 (a Super Agent owns
 * an outcome), §15 (cognitive load is a product requirement) and §38 (No
 * Fiction). Nothing here computes a number the payload did not carry.
 *
 * Two refusals are deliberate and load-bearing:
 *
 *   1. NO PERCENTAGE, EVER. `publicObjective` sends `steps_verified` and
 *      `steps_total` precisely so the founder reads "1 of 3 verified" — a
 *      percentage would let a plan that never ran look like 0% of something in
 *      motion. When the plan row was not read, both are null and the honest
 *      word is UNKNOWN, not zero.
 *
 *   2. NO PARALLEL "NEEDS YOU" COUNT. `buildJudgmentQueue`'s docstring is law.
 *      A blocked objective enters that queue, and this surface reads the queue
 *      — it never counts `status === "blocked"` for itself. The difference is
 *      real: an objective whose block already produced an Approval, or whose
 *      customer case is already an item, is deliberately suppressed there, and
 *      a second count would put the founder back in front of it twice.
 *
 * Base44 cutover step 2 (2026-08-30): `MACHINE_QUEUE_KIND` now comes from the
 * first-class `./machine-claim.js` copy. `OBJECTIVE_BLOCK_TITLES` stays on
 * base44/shared/os-brief.js — os-brief.js is the 2,800-line brief-building
 * engine, not a presentation constant; see the cutover-step-2 report.
 */
import { OBJECTIVE_BLOCK_TITLES } from "../../base44/shared/os-brief.js";
import { MACHINE_QUEUE_KIND } from "./machine-claim.js";
import { deptLabel, displayStateLabel, missionHonestyWords } from "./os-presentation.js";
import { NOT_STAFFED, UNKNOWN, realText } from "./honest-display.js";

/** What the founder reads instead of a plan that has not run. */
export const NOT_STARTED = "Not started";
/** What the founder reads for work that closed with no independent verdict. */
export const UNVERIFIED = "Unverified";

/**
 * Objective status → an approved `.st` class and a founder-facing word.
 *
 * `executing` becomes "Working" only when the plan actually produced a mission.
 * The Super Agent setting a status is a claim; a mission id is a fact, and
 * os-presentation already refuses to animate Working without one.
 *
 * `mission_ids: null` is the third case — the plan row was not read, so whether
 * anything ran is UNKNOWN. It reads "Waiting", the same as a plan that produced
 * nothing, because the `.st` vocabulary has no word for unknown and the one
 * thing that must not happen is a Working dot for work nobody confirmed. The
 * unknown is said out loud where there is room to say it: `objectiveProgress`
 * returns UNKNOWN, and PlanPanel refuses to list what the plan created.
 *
 * The live plane carries no `mission_ids` (no such column — see
 * supabase/migrations/20260813010000_objectives_hire.sql), so `evidence` is how
 * it answers the same question: the Mission rows this snapshot loaded. A dot
 * animates only for a mission that is actually open, which is a stricter test
 * than "a mission exists" and never the looser one.
 */
export function objectiveState(objective, evidence) {
  const status = String(objective?.status || "planning");
  const spawned = Array.isArray(objective?.mission_ids) ? objective.mission_ids.length : null;
  if (status === "blocked" || status === "failed") return "blocked";
  if (status === "cancelled") return "offline";
  if (status === "achieved" || status === "completed") return "working";
  if (status !== "executing") return "waiting";
  if (spawned != null) return spawned > 0 ? "working" : "waiting";
  const missions = objectiveMissions(objective, evidence);
  if (!missions) return "waiting";
  return missions.some((m) => isOpenMission(m)) ? "working" : "waiting";
}

/**
 * Terminal objective statuses — the plane's four words
 * (workspace/index.ts TERMINAL_OBJECTIVE_STATUSES). The Supabase plane closes
 * an objective as `completed`; base44 said `achieved`. A private three-word
 * copy in the views counted a `completed` objective as still open (audit F121).
 */
export const OBJECTIVE_TERMINAL_STATUSES = Object.freeze(["completed", "achieved", "failed", "cancelled"]);

/**
 * Is this objective closed? The one predicate every SPA surface uses (debt S2).
 * base44/shared/super-agent.js OBJECTIVE_TERMINAL is the base44 plane's
 * three-word list and has no `completed`; the SPA must not read it.
 */
export function isTerminalObjective(objective) {
  return OBJECTIVE_TERMINAL_STATUSES.includes(String(objective?.status || ""));
}

/* `open` is what create_objective inserts and the column default; `completed`
 * is the plane's closed word. Both are read values — rendering them UNKNOWN
 * (the word for a read that failed) was false (audit F121). */
const STATUS_WORD = Object.freeze({
  open: "Open",
  planning: "Planning",
  executing: "Executing",
  blocked: "Blocked",
  achieved: "Achieved",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
});

export function objectiveStatusLabel(objective) {
  return STATUS_WORD[String(objective?.status || "planning")] || UNKNOWN;
}

/**
 * Plan-step status → a word. `verified` is the ONLY one that may read as done,
 * because Plan.steps[].status reaches it only on an independent Verdict or a
 * runtime snapshot that reports verified. A step the worker closed itself is
 * `delegated` and reads UNVERIFIED — never "Complete".
 */
const STEP_WORD = Object.freeze({
  pending: NOT_STARTED,
  delegated: "In flight",
  verified: "Verified",
  failed: "Failed",
  escalated: "Needs you",
  abandoned: "Abandoned",
});

export function stepStatusLabel(step) {
  const status = String(step?.status || "");
  return STEP_WORD[status] || UNVERIFIED;
}

/** A step is done only because a verifier said so. */
export function stepIsVerified(step) {
  return String(step?.status || "") === "verified";
}

/* ── the live plane: progress RECONSTRUCTED, never claimed ─────────────────── */

/*
 * WHY THIS SECTION EXISTS.
 *
 * Everything above reads fields the base44 producer computes and sends:
 * `steps_total`, `steps_verified`, `mission_ids`, and a `plan[]` whose steps
 * carry their own `status`. The Supabase plane has none of them. Its
 * `objectives` row is exactly what the migrations create — statement, target,
 * horizon, department_id, owner_agent_id, status, plan, outcome_summary,
 * outcome_evidence — and `os`/brief passes those rows through raw
 * (workspace/index.ts). There is no `plan_id`, no `mission_ids`, and the
 * stored `plan` steps carry NO status: the server RECONSTRUCTS the step
 * pointer on every tick from mission order plus verdicts
 * (`reconstructPlanProgress`, _shared/super-agent-observe-edge.ts:347).
 *
 * So this surface reconstructs it the same way, from the same evidence, by the
 * same rule — a step is done only when its mission is `completed` AND an
 * independent PASS Verdict names that mission. Two producers of one number is
 * a drift risk this codebase pays elsewhere to avoid, and the alternative was
 * worse: before this, every live objective read "Waiting on the Super Agent to
 * write a plan" forever, while its missions ran.
 *
 * `evidence` is the snapshot's own mission rows, nothing derived:
 *
 *   { missions:      snapshot.missions        — raw rows, carry objective_id
 *     missionCards:  snapshot.mission_cards   — carry verdict_label PASS/FAIL
 *     truncated:     data_limits.missions_truncated === true
 *     needsYou:      this objective is an item in the ONE judgment queue }
 *
 * Absent or truncated evidence is UNKNOWN, said out loud. It is never zero.
 */

/** Statuses a machine_queue mission carries while it may still be moving. */
const OPEN_MISSION_STATUSES = Object.freeze([
  "running",
  "claimed",
  "verifying",
  "awaiting_approval",
]);

/** Statuses that ended the MISSION without the worker reporting success. */
const FAILED_MISSION_STATUSES = Object.freeze(["failed", "refused"]);

/** The wire ceiling `validatePlanInput` enforces; read back the same way. */
const MAX_PLAN_STEPS = 12;

function isOpenMission(mission) {
  return OPEN_MISSION_STATUSES.includes(String(mission?.status || ""));
}

function isFailedMission(mission) {
  return FAILED_MISSION_STATUSES.includes(String(mission?.status || ""));
}

/**
 * The founder's STORED plan, read the way the server reads it back
 * (`normalizeStoredPlan`, _shared/super-agent-observe-edge.ts:316): an array of
 * 1..12 objects each carrying a goal. Anything else is NO plan — the honest
 * fallback for a plan this surface cannot trust, never a guessed subset of it.
 */
export function objectivePlanSteps(objective) {
  const raw = objective?.plan;
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_PLAN_STEPS) return null;
  const steps = [];
  for (const row of raw) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    const goal = String(row.goal ?? "").trim();
    if (!goal) return null;
    steps.push({
      goal,
      title: String(row.title ?? "").trim() || goal,
      done_when: row.done_when || null,
    });
  }
  return steps;
}

/**
 * Does this objective carry the base44 plan shape — steps that state their own
 * status? That producer already decided what is verified, and this surface must
 * keep reading its answer rather than recomputing a second one beside it.
 */
function hasStatedStepStatuses(objective) {
  const raw = Array.isArray(objective?.plan) ? objective.plan : [];
  return raw.some((s) => s && typeof s.status === "string" && s.status.trim());
}

/**
 * The machine_queue Mission rows this snapshot carries for one objective,
 * OLDEST FIRST — the order the server's reconstruction requires, and the
 * opposite of the order `os`/brief sends them in.
 *
 * `null`, never `[]`, when the caller supplied no missions or when the mission
 * read was truncated. A partial window understates progress, and the server
 * refuses to place a step pointer from one for exactly that reason
 * (workspace/index.ts, VERDICT_READ_WINDOW). Unknown is not none.
 */
export function objectiveMissions(objective, evidence) {
  const rows = evidence?.missions;
  if (!Array.isArray(rows)) return null;
  if (evidence?.truncated === true) return null;
  const id = String(objective?.id || "");
  if (!id) return null;
  return rows
    .filter((m) => m
      && String(m.objective_id || "") === id
      && (m.kind == null || String(m.kind) === MACHINE_QUEUE_KIND))
    .sort((a, b) => String(a?.created_at || "").localeCompare(String(b?.created_at || "")));
}

/**
 * mission id → verdict label (PASS / FAIL / Unverified), from the snapshot's
 * own mission cards. `null` when no cards were loaded: without them nothing can
 * be shown to have passed, and reporting "0 verified" for a payload that could
 * not verify would be the same fabrication in a politer register.
 */
function verdictLabels(evidence) {
  const cards = Array.isArray(evidence?.missionCards)
    ? evidence.missionCards
    : (Array.isArray(evidence?.mission_cards) ? evidence.mission_cards : null);
  if (!cards) return null;
  const byId = new Map();
  for (const card of cards) {
    const id = card?.mission_id != null
      ? String(card.mission_id)
      : (card?.id != null ? String(card.id) : "");
    if (!id) continue;
    byId.set(id, String(card.verdict_label || ""));
  }
  return byId;
}

/**
 * The missions whose PASS may be called VERIFIED (audit v2 F4): the card's own
 * `verified`, read through `missionHonestyWords` — the one derivation every
 * mission line already uses. A PASS the worker's own credential wrote moves
 * the step pointer exactly as the server's close does, but its card says
 * `verified: false`, and nothing on this surface may count it as verified.
 * Null when no cards were loaded, like `verdictLabels`.
 */
function independentPasses(evidence) {
  const cards = Array.isArray(evidence?.missionCards)
    ? evidence.missionCards
    : (Array.isArray(evidence?.mission_cards) ? evidence.mission_cards : null);
  if (!cards) return null;
  const ids = new Set();
  for (const card of cards) {
    const id = card?.mission_id != null
      ? String(card.mission_id)
      : (card?.id != null ? String(card.id) : "");
    const words = missionHonestyWords(card);
    if (id && words.verified_label === "PASS" && words.verified === true) ids.add(id);
  }
  return ids;
}

/** How many of the PASSes this standing counts are worker-attested. */
function workerAttestedCount(standing, passedIds) {
  if (!standing?.independent) return 0;
  return passedIds.filter((id) => !standing.independent.has(id)).length;
}

/** The progress words when some of the counted PASSes are worker-attested. */
function attestedCaveat(attested) {
  return `${attested} worker-attested, not independently verified`;
}

/**
 * Mirror of the server's `reconstructPlanProgress`. Same inputs, same rule:
 * missions in creation order, and the pointer moves past a step only when that
 * step's mission is `completed` AND a PASS Verdict names it. A mission the
 * worker closed with no verdict stays attributed to its step — "completed is
 * the worker report" — and so does a failed one.
 *
 * @returns {{ nextStep: number, stepMissions: object[] }}
 */
export function reconstructedPlanProgress(steps, missions, labels) {
  let next = 0;
  let stepMissions = [];
  /* The mission whose PASS moved the pointer past each step, in step order. */
  const passedMissions = [];
  for (const mission of missions) {
    stepMissions.push(mission);
    if (next >= steps.length) continue;
    const id = mission?.id != null ? String(mission.id) : "";
    if (String(mission?.status || "") === "completed" && id && labels?.get(id) === "PASS") {
      next += 1;
      stepMissions = [];
      passedMissions.push(id);
    }
  }
  return { nextStep: next, stepMissions, passedMissions };
}

/**
 * Where this objective actually is, reconstructed — or null when the payload
 * cannot say. The one place the live plane's step pointer is computed; every
 * sentence and every count on this surface reads it, so they cannot disagree.
 *
 * @returns {{ steps: object[]|null, count: number|null, nextStep: number,
 *   stepMissions: object[], missions: object[], labels: Map }|null}
 */
export function objectiveStanding(objective, evidence) {
  const missions = objectiveMissions(objective, evidence);
  const labels = verdictLabels(evidence);
  if (!missions || !labels) return null;
  const independent = independentPasses(evidence);
  const steps = objectivePlanSteps(objective);
  if (!steps) {
    // No stored plan. The server runs the whole objective as one unit here, so
    // there is no step pointer to place and no denominator anybody wrote.
    return {
      steps: null, count: null, nextStep: 0, stepMissions: missions, missions, labels, independent, passedMissions: [],
    };
  }
  const { nextStep, stepMissions, passedMissions } = reconstructedPlanProgress(steps, missions, labels);
  return { steps, count: steps.length, nextStep, stepMissions, missions, labels, independent, passedMissions };
}

/**
 * The mission that is open on this objective right now, with the step it
 * belongs to — or null. A status is a claim; an open Mission row is a fact.
 *
 * @returns {{ mission: object, stepIndex: number|null, stepCount: number|null,
 *   title: string|null }|null}
 */
export function objectiveInFlightStep(objective, evidence) {
  const standing = objectiveStanding(objective, evidence);
  if (!standing) return null;
  const mission = standing.stepMissions.find((m) => isOpenMission(m))
    || standing.missions.find((m) => isOpenMission(m));
  if (!mission) return null;
  const step = standing.steps ? standing.steps[Math.min(standing.nextStep, standing.count - 1)] : null;
  return {
    mission,
    stepIndex: standing.steps ? Math.min(standing.nextStep, standing.count - 1) : null,
    stepCount: standing.count,
    title: realText(step?.title, step?.goal, mission?.title, mission?.goal),
  };
}

/**
 * `objectiveProgress`, reconstructed for a plane that sends no counts.
 *
 * Returns null — never a zero — when the evidence cannot answer: no missions
 * in the payload, a truncated mission window, or no verdict labels to read a
 * PASS from. The caller then says UNKNOWN, which is the true answer.
 *
 * With a stored plan the denominator is the plan the founder wrote and the
 * numerator is the server's step pointer. Without one there is no denominator
 * anybody wrote, so none is invented: the missions are counted and the absence
 * of a total is reported as null rather than as 1, 0, or "done".
 */
function liveProgress(objective, evidence) {
  const standing = objectiveStanding(objective, evidence);
  if (!standing) return null;
  const missions = standing.missions.length;
  if (standing.count == null) {
    if (!missions) {
      return { known: true, started: false, verified: null, total: null, missions: 0, text: NOT_STARTED };
    }
    const passedIds = standing.missions
      .filter((m) => String(m?.status || "") === "completed" && standing.labels.get(String(m?.id)) === "PASS")
      .map((m) => String(m?.id));
    const attested = workerAttestedCount(standing, passedIds);
    const verified = passedIds.length - attested;
    return {
      known: true,
      started: true,
      verified,
      total: null,
      missions,
      text: attested
        ? `${passedIds.length} of ${missions} mission(s) passed (${attestedCaveat(attested)}) — no step plan to count against`
        : `${verified} of ${missions} mission(s) verified — no step plan to count against`,
    };
  }
  if (!missions) {
    return { known: true, started: false, verified: 0, total: standing.count, missions: 0, text: NOT_STARTED };
  }
  /* A step whose PASS is worker-attested is PASSED — the pointer moved, as
   * the server's close does — and is not counted as verified (audit v2 F4). */
  const attested = workerAttestedCount(standing, standing.passedMissions);
  return {
    known: true,
    started: true,
    verified: standing.nextStep - attested,
    total: standing.count,
    missions,
    text: attested
      ? `${standing.nextStep} of ${standing.count} passed — ${attestedCaveat(attested)}`
      : `${standing.nextStep} of ${standing.count} verified`,
  };
}

/**
 * How far the outcome actually got.
 *
 * @returns {{ known: boolean, started: boolean, verified: number|null,
 *   total: number|null, missions: number|null, text: string }}
 *
 * `known:false` means the Plan row was not read — UNKNOWN, said out loud, and
 * `missions` is null there for the same reason `total` is: a plan nobody read
 * created an unknown amount of work, not zero of it.
 * `started:false` means the plan produced no mission, which is NOT STARTED and
 * is a different fact from "zero of the work passed".
 */
export function objectiveProgress(objective, evidence) {
  const total = Number.isFinite(objective?.steps_total) ? objective.steps_total : null;
  const verified = Number.isFinite(objective?.steps_verified) ? objective.steps_verified : null;
  const missions = Array.isArray(objective?.mission_ids) ? objective.mission_ids.length : null;

  if (total == null || verified == null || missions == null) {
    /* The producer sent none of the three. On the live plane it never will —
     * those columns do not exist — so reconstruct them from the Mission rows
     * this snapshot already carries, by the server's own rule. Only when THAT
     * cannot answer either is the honest word UNKNOWN. */
    const live = liveProgress(objective, evidence);
    if (live) return live;
    return { known: false, started: false, verified: null, total: null, missions: null, text: UNKNOWN };
  }
  if (missions === 0) {
    return { known: true, started: false, verified, total, missions, text: NOT_STARTED };
  }
  return {
    known: true,
    started: true,
    verified,
    total,
    missions,
    text: `${verified} of ${total} verified`,
  };
}

/**
 * The same sentence, derived from Mission rows instead of from step statuses
 * nobody writes on this plane. Null when the evidence cannot answer.
 *
 * Every branch names something countable: an open Mission, a step pointer, or
 * the absence of either. None of them says a step is "in flight" because a
 * status column claimed it — the row has to be open.
 */
function liveWaitingOn(objective, evidence) {
  const standing = objectiveStanding(objective, evidence);
  if (!standing) return null;

  const inFlight = objectiveInFlightStep(objective, evidence);
  if (inFlight) {
    const what = inFlight.title;
    if (inFlight.stepCount) {
      const where = `Step ${inFlight.stepIndex + 1} of ${inFlight.stepCount}`;
      return what ? `${where} — ${what}` : `${where} is running.`;
    }
    return what ? `In flight — ${what}` : "A mission is running.";
  }

  const last = standing.missions[standing.missions.length - 1] || null;
  const lastFailed = isFailedMission(last);

  if (standing.steps) {
    if (standing.nextStep >= standing.count) {
      const attested = workerAttestedCount(standing, standing.passedMissions);
      return attested
        ? `Every step has a PASS (${attestedCaveat(attested)}) — waiting on the next tick to close this outcome.`
        : "Every step is verified — waiting on the next tick to close this outcome.";
    }
    const next = standing.steps[standing.nextStep];
    const what = realText(next?.title, next?.goal);
    const where = `Step ${standing.nextStep + 1} of ${standing.count}`;
    if (lastFailed) return `${where} failed — the next tick retries it or asks you.`;
    if (!standing.stepMissions.length) {
      return what ? `Next — ${what}` : `Waiting on the next tick to delegate ${where.toLowerCase()}.`;
    }
    /* The step's mission closed without a passing verdict. "Completed" is the
     * worker's report, and the worker does not grade itself. */
    return what
      ? `${where} finished without a verdict — waiting on one for: ${what}`
      : `${where} finished without a verdict — waiting on one.`;
  }

  if (!standing.missions.length) return "Waiting on the next tick to delegate the first mission.";
  if (lastFailed) return "The last mission failed — the next tick retries it or asks you.";
  return "The last mission finished — waiting on an independent verdict.";
}

/**
 * Is there a card in the ONE queue asking them what success means for THIS
 * objective?
 *
 * Two producers mint one. The dev twin's manager blocks the objective
 * `no_target` and the queue carries an `objective` item whose evidence names
 * that reason. The Supabase plane does not block at all — `advance` starts a
 * target-less objective — unless their `require_target` policy holds it, and
 * then the card is an approval on that objective whose question is the
 * policy's ("…refuses an objective with no definition of success…",
 * `policy-edge.ts`). Nothing else is a question about success: a card from a
 * different rule on the same objective is not one.
 *
 * @param {object} objective
 * @param {object|null|undefined} judgment `snapshot.judgment` — the one queue
 */
export function hasClarifyCard(objective, judgment) {
  const id = objective?.id;
  if (!id) return false;
  const items = Array.isArray(judgment?.items) ? judgment.items : [];
  return items.some((i) => i
    && i.objective_id === id
    && (i.evidence?.blocked_reason === "no_target"
      || /no definition of success/i.test(String(i.title || ""))));
}

/**
 * The one sentence the founder needs: what is this waiting on?
 *
 * Never a process, a lease or a terminal — §36: the software disappears into
 * the operating model. A blocked objective reuses the same sentence the
 * judgment queue shows, so the two surfaces cannot drift apart.
 *
 * `judgment` (or `evidence.judgment`) is the one queue. A blank target reads
 * "Waiting on you" ONLY when that queue holds a clarify card for this
 * objective; with no card nobody is asking them, and saying the user is awaited
 * would be a wait on a question that does not exist.
 */
export function objectiveWaitingOn(objective, evidence, judgment) {
  const status = String(objective?.status || "planning");
  if (status === "blocked") {
    const reason = String(objective?.blocked_reason || "");
    return OBJECTIVE_BLOCK_TITLES[reason] || (reason
      ? `Blocked — ${reason.replace(/_/g, " ")}`
      : "Blocked — reason not recorded");
  }
  if (status === "cancelled") return "You stopped this outcome.";
  if (status === "failed") return realText(objective?.outcome_summary) || "Recovery was exhausted.";
  if (status === "achieved") {
    /* No summary is no record of who checked it: an achieved objective on
     * either plane may rest on a PASS the worker vouched for (audit v2 F4). */
    return realText(objective?.outcome_summary) || "Achieved — no outcome summary was recorded.";
  }
  if (!objective?.target) {
    return hasClarifyCard(objective, judgment ?? evidence?.judgment)
      ? "Waiting on you — no definition of success yet."
      : "No definition of success is recorded for this objective.";
  }

  /* The live plane has no `plan_id` and its stored steps carry no status, so
   * every sentence below would read "waiting on a plan" forever — while the
   * missions ran. Reconstruct from the same rows the server reconstructs from;
   * fall through to the stated-shape sentences only when the reconstruction
   * cannot answer (base44 payload, or evidence this snapshot does not carry). */
  if (!hasStatedStepStatuses(objective)) {
    const live = liveWaitingOn(objective, evidence);
    if (live) return live;
  }

  if (!objective?.plan_id) return "Waiting on the Super Agent to write a plan.";

  const steps = Array.isArray(objective?.plan) ? objective.plan : [];
  if (!steps.length) return "Waiting on the Super Agent to write a plan.";
  const inFlight = steps.find((s) => String(s?.status || "") === "delegated");
  if (inFlight) return realText(inFlight.title, inFlight.goal) || "A step is in flight.";
  const next = steps.find((s) => String(s?.status || "") === "pending");
  if (next) {
    const what = realText(next.title, next.goal);
    return what ? `Next — ${what}` : "Waiting on the Super Agent to delegate the next step.";
  }
  return "Waiting on the Super Agent's next pass.";
}

/**
 * Who is on this outcome, per step.
 *
 * A step with no `agent_id` is NOT STAFFED, which is the word §38 requires. An
 * employee the workspace knows but who is carrying no mission is IDLE and says
 * so — the product must never let an empty desk read as activity.
 */
export function assigneeLabel(card) {
  if (!card) return NOT_STAFFED;
  if (!card.mission_id) return "Idle";
  return displayStateLabel(card);
}

/**
 * Resolve each plan step to a real hired person, or to the honest absence.
 *
 * Three outcomes, and the middle one matters: no `agent_id` is NOT STAFFED, an
 * `agent_id` this snapshot cannot name is UNKNOWN — saying NOT STAFFED there
 * would be a fabrication in the other direction, telling the founder nobody is
 * on work somebody is on.
 */
export function objectiveStaff(objective, team) {
  const roster = Array.isArray(team) ? team : [];
  const steps = Array.isArray(objective?.plan) ? objective.plan : [];
  return steps.map((step) => {
    const assigned = Boolean(step?.agent_id);
    const card = assigned
      ? roster.find((t) => t && t.agent_id === step.agent_id) || null
      : null;
    const personLabel = card ? card.name : (assigned ? UNKNOWN : NOT_STAFFED);
    const stateLabel = card ? assigneeLabel(card) : personLabel;
    return {
      order: step?.order ?? null,
      title: realText(step?.title, step?.goal),
      status: String(step?.status || ""),
      statusLabel: stepStatusLabel(step),
      verified: stepIsVerified(step),
      missionId: step?.mission_id || null,
      staffed: Boolean(card),
      personLabel,
      stateLabel,
      /* Provenance, passed through and never interpreted. `doneWhen` is a
       * verifier NAME from the done-when vocabulary — the funnel stores the name
       * and refuses free-form command text, so there is nothing here to render
       * carefully. `dependsOn` is what the backlog recorded, not a live gate:
       * the manager reaches a step only after every earlier one is verified, so
       * this list explains a wait rather than causing it. */
      doneWhen: step?.done_when || null,
      backlogId: step?.backlog_id || null,
      dependsOn: Array.isArray(step?.depends_on) ? step.depends_on : [],
    };
  });
}

/** Department caption for an objective, or the honest absence. */
export function objectiveDepartment(objective) {
  return objective?.department_id ? deptLabel(objective.department_id) : "Unassigned";
}

/**
 * The department slug inside a manager URI (`super-agent://engineering`), or
 * null. Kept as its own function because the Super Agents surface groups by it
 * and a second parser would be a second answer to "who owns this".
 */
export function superAgentId(uri) {
  const raw = String(uri || "").trim();
  if (!raw) return null;
  const id = (raw.includes("://") ? raw.split("://")[1] : raw).trim();
  return id || null;
}

/**
 * A manager URI in words. The founder should never read a URI, and a URI that
 * names nothing reads UNKNOWN rather than a guessed department.
 */
export function superAgentNameFromUri(uri) {
  const id = superAgentId(uri);
  if (!id) return UNKNOWN;
  if (id === "company") return "Company Super Agent";
  return `${deptLabel(id)} Super Agent`;
}

/**
 * Which manager owns this outcome, in words. An objective with no manager on
 * record says so rather than guessing one.
 */
export function superAgentLabel(objective) {
  return superAgentNameFromUri(objective?.owner_super_agent);
}

/**
 * The objective-shaped items of the ONE judgment queue.
 *
 * Takes `snapshot.judgment` and nothing else. Passing a list of blocked
 * objectives here does nothing, on purpose — that is what a parallel count
 * would look like, and it is the mistake this function exists to prevent.
 */
export function objectivesNeedingYou(judgment) {
  const items = Array.isArray(judgment?.items) ? judgment.items : [];
  return items.filter((i) => i && i.kind === "objective");
}

/** Ids of the objectives the ONE queue says need the founder. */
export function needsYouObjectiveIds(judgment) {
  return new Set(
    objectivesNeedingYou(judgment)
      .map((i) => i.objective_id)
      .filter((id) => typeof id === "string" && id.length > 0),
  );
}

/** Sort so the outcomes that need a human, or are moving, come first. */
export function sortObjectives(objectives, judgment) {
  const needs = needsYouObjectiveIds(judgment);
  const rank = { blocked: 0, executing: 1, planning: 2, open: 2, failed: 3, achieved: 4, completed: 4, cancelled: 5 };
  return [...(objectives || [])].sort((a, b) => {
    const na = needs.has(a?.id);
    const nb = needs.has(b?.id);
    if (na !== nb) return na ? -1 : 1;
    const ra = rank[String(a?.status || "planning")] ?? 9;
    const rb = rank[String(b?.status || "planning")] ?? 9;
    if (ra !== rb) return ra - rb;
    return String(b?.created_date || "").localeCompare(String(a?.created_date || ""));
  });
}

/**
 * THE PROOF AN OBJECTIVE ACTUALLY CARRIES — read from the column that exists.
 *
 * The close path writes `outcome_evidence`, an OBJECT
 * `{ verdict_ids, approval_id, closed_by, closed_at }`
 * (migration 20260821090000, and workspace/index.ts is its only writer).
 *
 * ObjectiveDetailView read `objective.evidence` — an ARRAY that no migration
 * creates and no writer writes. `Array.isArray(undefined)` is false, so the list
 * was always empty and the panel always rendered its empty branch:
 *
 *     "Nothing has been proved yet. The company records evidence when a
 *      verifier rules — never when an agent says it finished."
 *
 * On an objective the Super Agent closed as achieved on two independent PASS
 * Verdicts, that is not an Unknown. It is a positive claim that no verifier
 * ruled, printed on top of a row that names the verdict ids — and three lines
 * above it the same panel prints `outcome_summary`, the sibling field on the
 * same row, correctly. The screen stated the closing sentence and then denied
 * the proof behind it.
 *
 * The identical mistake was found and fixed in `os-brief-edge.ts` on
 * 2026-08-21, where its comment still records that `o.evidence` was "a column no
 * migration created and no writer wrote". This is the copy that was missed.
 *
 * ONLY WHAT THE OBJECT CARRIES. A verdict id becomes a verdict row; the denial
 * approval id becomes an approval row; `closed_by` and `closed_at` describe the
 * rows rather than becoming one. No shape is invented for a field that is
 * absent, and an objective that really has no evidence still renders the empty
 * branch — which is then true.
 *
 * @param {object|null|undefined} objective
 * @returns {Array<{type: string, id: string|null, detail: string|null, observed_at: string|null}>}
 */
export function objectiveEvidenceRows(objective) {
  const oe = objective?.outcome_evidence;
  if (!oe || typeof oe !== "object" || Array.isArray(oe)) return [];
  const at = typeof oe.closed_at === "string" && oe.closed_at.trim() ? oe.closed_at : null;
  const by = typeof oe.closed_by === "string" && oe.closed_by.trim() ? oe.closed_by.trim() : null;
  const rows = [];
  const ids = Array.isArray(oe.verdict_ids) ? oe.verdict_ids : [];
  for (const raw of ids) {
    const id = typeof raw === "string" && raw.trim() ? raw.trim() : null;
    if (!id) continue;
    rows.push({ type: "Verdict", id, detail: by ? `recorded by ${by}` : null, observed_at: at });
  }
  const approval = typeof oe.approval_id === "string" && oe.approval_id.trim() ? oe.approval_id.trim() : null;
  if (approval) {
    rows.push({
      type: "Decision",
      id: approval,
      detail: "you answered the recovery escalation",
      observed_at: at,
    });
  }
  return rows;
}
