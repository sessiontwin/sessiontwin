/**
 * The Super Agent — the management layer, as a pure function.
 *
 * THE LAW THIS FILE IS WRITTEN TO OBEY (THE-COMPANY.md §19):
 *
 *   Founder decides direction · Super Agent manages · AI Employee executes ·
 *   Runtime governs · Verifier decides whether it actually worked.
 *
 * So there is nothing in this file that touches the world. It takes an
 * Objective, a Company OS snapshot and the mission details it asked for, and it
 * returns two things: the state the objective should now be in, and a list of
 * INTENTS. An intent is a request — "delegate this", "ask the founder that" —
 * and it is carried out by `super-agent-tick.js`, which owns the only two doors
 * a manager is allowed through: `enqueueMachineMission` (the one mission funnel)
 * and `Approval.create` (the one escalation channel).
 *
 * That split is not tidiness. A manager that can act is a manager that can grant
 * itself permission, and §19 forbids exactly that. Keeping the decision pure is
 * also what makes it testable without a backend: every branch below is reachable
 * from a plain object.
 *
 * WHAT IT WILL NOT DO, EVER (§38 — No Fiction):
 *
 *   · It will not report progress for a plan that has not run. A plan is not work.
 *   · It will not treat `status: "completed"` as success. Only an independent
 *     Verdict, or a runtime snapshot that says `verified`, closes a step. A
 *     mission that closed with neither is UNVERIFIED, and UNVERIFIED escalates.
 *   · It will not invent an employee. If no hired Agent matches, the answer is
 *     NOT STAFFED and the objective blocks.
 *   · It will not guess what success means. An objective with no target is
 *     ambiguous, and ambiguity is a question for the founder, not a default.
 *   · It will not invent a plan step. Every step it emits names the row it was
 *     read out of. A step that cannot cite what produced it is fabricated
 *     structure, and structure is the easiest fiction to miss because it looks
 *     like work. See `planObjective`.
 */
import { resolveDoneWhen, DONE_WHEN_VERIFIER_NAMES } from "./done-when-vocabulary.js";
import { machineMissionUiState } from "./machine-claim.js";
import { isCliExecutor } from "./execution-environment.js";
import { parseExecutor } from "./departments.js";
import { precedent, patternOf } from "./twin.js";

/** Everything this module emits is tagged, so a consumer can check it is talking to v1. */
export const SUPER_AGENT_SCHEMA = "sessiontwin.superagent.v1";

/** The manager's identity, by department. One manager per objective. */
export function superAgentUri(departmentId) {
  const id = String(departmentId || "").trim();
  return id ? `super-agent://${id}` : "super-agent://company";
}

export const OBJECTIVE_STATUSES = Object.freeze([
  "planning", "executing", "blocked", "achieved", "failed", "cancelled",
]);

export const PLAN_STEP_STATUSES = Object.freeze([
  "pending", "delegated", "verified", "failed", "escalated", "abandoned",
]);

/** Statuses that mean the Super Agent has nothing left to manage. */
export const OBJECTIVE_TERMINAL = Object.freeze(["achieved", "failed", "cancelled"]);

/**
 * THE RECOVERY POLICY, written down rather than scattered through branches.
 *
 * The founder's requirement was: never open a terminal, never wait for the
 * founder to unstick something routine. The counter-requirement is §19: the
 * Super Agent must not cause real effects twice. Every rule below is one of
 * those two forces winning, and the comment says which.
 */
export const RECOVERY_POLICY = Object.freeze({
  /** Initial delegation plus ONE automatic retry. Then a human. */
  max_attempts_per_step: 2,
  /** Move a stalled step to a different employee at most once. */
  max_reassignments_per_step: 1,
  /**
   * Matches `os-brief.js` `unclaimedTooLong` exactly. Two different numbers for
   * "nobody picked this up" would mean the queue and the manager disagree about
   * what stuck means, and the founder would see one of them.
   */
  unclaimed_grace_minutes: 30,
  /**
   * Matches `os-brief.js` `workerDropped` (lease older than 15 minutes and no
   * longer active). Same number as `MACHINE_CLAIM_TTL_MS` — a live lease is
   * not a dropped worker.
   */
  lease_expired_grace_minutes: 15,
  rules: Object.freeze({
    failed:
      "Mission FAILED or the verdict said no → retry once, same goal, fresh dedupe key. "
      + "Recovery, not judgment: a failed test run is routine. Then escalate.",
    unclaimed:
      "Nobody claimed it within the grace window → reassign to a different eligible "
      + "employee once (a different environment is the usual fix). Then escalate NOT STAFFED.",
    lease_expired:
      "The worker held a lease, produced evidence, and vanished → ESCALATE IMMEDIATELY. "
      + "Never auto-redelegate: a dropped worker may still hold a worktree and a live "
      + "tool session, so a second mission would duplicate real effects on the world. "
      + "This is the one place where §19 outranks 'never wait for the founder'.",
    decision_pending:
      "The worker queued a decision → escalate. The runtime is asking, and only a "
      + "human answers a runtime question the Twin has no precedent for.",
    /* Keyed by the reason token that is actually raised, not by a shorter name
     * for it. `escalate()` looks the rule up by `reason`, so a key that does not
     * match the token produces an escalation carrying `policy: null` — a
     * question with no stated policy behind it, which is the one thing an
     * escalation must never be. */
    unverified_close:
      "Mission reached a terminal status with no Verdict and no verified runtime "
      + "snapshot → escalate. An agent's claim of success is not proof of success.",
    not_staffed:
      "No hired Agent matches the step → block the objective and enter the judgment "
      + "queue. Never fabricate an executor and never silently fall back to a default tool.",
    no_target:
      "The objective states no target → block before planning. An objective nothing "
      + "can judge is an objective nobody should start.",
    /* TWO CAUSES, ONE REASON TOKEN, deliberately.
     *
     * There is nothing runnable either when the objective has no statement and
     * no steps, or when a step names a definition of done no linked machine
     * knows — a step whose completion cannot be checked is not a step, and
     * delegating it would let the funnel quarantine the value and judge the
     * mission against a different bar than the plan declares.
     *
     * They stay one token because `os-brief.js:OBJECTIVE_BLOCK_TITLES` is what
     * turns a token into the sentence the founder reads, and a token with no
     * entry there reaches their queue as `Objective blocked — done_when_unrecognised`.
     * `test/super-agent.test.js` asserts that pairing. The specific cause is not
     * lost: it is the first thing the escalation's question says. */
    no_plan:
      "The objective has nothing a manager may run — no statement and no steps, or a step "
      + "whose definition of done is not one of the verifiers a linked machine knows → block "
      + "before planning. There is nothing to guess at, and guessing would produce work "
      + "nobody asked for.",
    recovery_exhausted:
      "Attempts and reassignments are spent → escalate once, with the whole history.",
    /* `decideNext` stores `blocked_reason: "worker_decision"` so the objective
     * feed names the runtime question; the policy line is the same as
     * `decision_pending`. Both keys must resolve — `escalate()` looks up by
     * the reason token it is handed. */
    worker_decision:
      "The worker queued a decision → escalate. The runtime is asking, and only a "
      + "human answers a runtime question the Twin has no precedent for.",
  }),
});

/** One open escalation per objective. A tick loop must never flood the queue. */
export const ESCALATION_PATTERN = "super agent escalation";

/**
 * What a founder's answer to an escalation MEANS, as a closed vocabulary.
 *
 * Every escalation asks the same shape of question — *I am out of safe moves;
 * may I go on?* — so there are exactly two answers, and they are the two the
 * row offers (`options: ["approve","deny"]`, which `functions/answer` enforces).
 *
 * `PROCEED` does NOT mean "call it done". A founder tapping a button is not an
 * independent verifier, and `verified` in this system means a Verdict said so
 * (§38). So approving an `unverified_close` sends the mission back to be run
 * again and actually verified — it never promotes a claim into a proof. The
 * questions below say that in the words the founder reads.
 *
 * Anything outside this vocabulary is not guessed at. See `applyAnsweredEscalation`.
 */
export const ESCALATION_ANSWERS = Object.freeze({
  PROCEED: Object.freeze(["approve", "proceed", "retry", "continue"]),
  STOP: Object.freeze(["deny", "stop", "cancel"]),
});

/** @param {string} answer @returns {"proceed"|"stop"|null} */
export function escalationAnswerMeaning(answer) {
  const a = String(answer || "").trim().toLowerCase();
  if (ESCALATION_ANSWERS.PROCEED.includes(a)) return "proceed";
  if (ESCALATION_ANSWERS.STOP.includes(a)) return "stop";
  return null;
}

/* ── plan ──────────────────────────────────────────────────────────────────── */

/**
 * Normalise whatever is stored on the objective into a plan the tick can run.
 *
 * NORMALISING IS NOT PLANNING, and this function does only the first. It takes
 * steps that already exist and gives them the run-time bookkeeping the tick
 * needs — order, attempts, the dedupe key, the consumed-escalation marker — and
 * it drops every field it does not name, which is why each one below is listed
 * explicitly with the reason it survives.
 *
 * WHERE STEPS COME FROM IS `planObjective`, below. Handed nothing, this
 * normaliser still falls back to ONE step equal to the statement; that fallback
 * is what the readiness audit correctly called "there is no planner", and it is
 * now reached only when a caller bypasses the planner. There is still no keyword
 * planner anywhere in this file: `founder-orchestrator.js` already has one, it
 * matches Hebrew and English verbs against a fixed specialist table, and a
 * second guessing layer would produce work nobody asked for.
 *
 * @param {object} objective
 * @returns {object[]} plan steps, order-normalised
 */
export function normalizePlan(objective) {
  const raw = Array.isArray(objective?.plan) ? objective.plan : [];
  const statement = String(objective?.statement || "").trim();
  const source = raw.length
    ? raw
    : (statement ? [{ goal: statement, title: statement.slice(0, 120) }] : []);

  return source
    .map((s, i) => ({
      order: Number(s?.order) || i + 1,
      title: String(s?.title || s?.goal || statement).trim().slice(0, 120),
      goal: String(s?.goal || statement).trim(),
      department_id: s?.department_id || objective?.department_id || null,
      done_when: s?.done_when || null,
      /* Provenance, carried through rather than recomputed.
       *
       * A step written from a backlog item names the item it came from and what
       * that item depended on. The tick writes THIS array straight back to
       * `Plan.steps`, so a field this normaliser drops is a field the first tick
       * silently erases — and the founder would be left with a plan whose steps
       * no longer say which backlog entry they are. Nothing in here READS these:
       * dependencies are enforced by the step ORDER the Engineering Super Agent
       * chose (see `engineering-super-agent.js:orderBacklog`), because a second
       * dependency resolver inside the generic manager would be a second answer
       * to a question that file already answers. */
      /* WHERE THIS STEP RUNS, when the document that produced it said so. A
       * founder's backlog names its repository on the first line; until this
       * was carried, that line reached the founder's screen as prose in the
       * objective's title and reached the worker as nothing at all. Dropped
       * here would mean dropped on the first tick — this normaliser's output
       * IS what gets written back to `Plan.steps`. */
      repo: s?.repo || null,
      backlog_id: s?.backlog_id || null,
      depends_on: Array.isArray(s?.depends_on) ? s.depends_on.map(String) : [],
      status: PLAN_STEP_STATUSES.includes(s?.status) ? s.status : "pending",
      mission_id: s?.mission_id || null,
      agent_id: s?.agent_id || null,
      environment_id: s?.environment_id || null,
      attempts: Number(s?.attempts) || 0,
      reassignments: Number(s?.reassignments) || 0,
      dedupe_key: s?.dedupe_key || null,
      last_error: s?.last_error || null,
      /* The escalation this step already spent. Without it the tick would read
       * the same answered Approval on every run and act on one founder decision
       * forever — and this normaliser drops what it does not name, so a field
       * missing here is a field the first tick erases. */
      answered_escalation_id: s?.answered_escalation_id || null,
    }))
    .filter((s) => s.goal)
    .sort((a, b) => a.order - b.order)
    .map((s, i) => ({ ...s, order: i + 1 }));
}

/** The deterministic idempotency key for one (objective, step, attempt). */
export function stepDedupeKey(objectiveId, order, attempt) {
  return `objective:${objectiveId}:step:${order}:attempt:${attempt}`;
}

/* ── the planner ───────────────────────────────────────────────────────────── */

/**
 * WHERE A PLAN STEP MAY COME FROM. A closed vocabulary, and there is no fourth.
 *
 *   founder   — the user wrote the steps. `create_objective` already gates their
 *               `done_when` at the network boundary.
 *   backlog   — a backlog document became the steps, in topological order, with
 *               `backlog_id` naming the item. `engineering-super-agent.js` owns
 *               that mapping; this file only recognises its fingerprint.
 *   objective — nobody wrote steps, so the manager reads the OBJECTIVE ROW and
 *               carries it as ONE step. Everything in that step is a field of
 *               the row, quoted, plus a `done_when` this company has already
 *               closed a verified step on. Nothing is composed out of nothing.
 *
 * A source that is not on this list would have to be a guess, and a guessed step
 * is worse than no step: it manufactures confident structure the founder never
 * asked for and then spends real money running it (§38, and `founder-orchestrator.js`
 * as the worked example of what that produces).
 */
export const PLAN_SOURCES = Object.freeze(["founder", "backlog", "objective"]);

/**
 * The line that tells the worker — and the founder reading the plan — that the
 * manager wrote this step, and out of what. It is in the goal text, which is the
 * one field that is persisted on `Plan.steps` AND handed to the mission, so the
 * provenance travels wherever the step travels.
 */
export const DERIVED_STEP_NOTE =
  "This step was written by the Super Agent from the objective row above, not by the founder. "
  + "The user authored no plan, and nothing in this company's recorded state decomposes this "
  + "objective, so it is carried as ONE step rather than as sub-steps nobody wrote.";

/**
 * The definition of done for a step nobody wrote one for — read out of what this
 * company has ALREADY PROVED it can verify.
 *
 * The rule is deliberately narrow: a candidate verifier must appear on a plan
 * step whose status is `verified`, and `verified` is reachable only through
 * `missionOutcome`, which requires an independent Verdict or a runtime snapshot
 * that reports verified. So every name this returns is one a verifier in THIS
 * workspace has actually run and passed, and the citations name the rows.
 *
 * It is not a keyword match on the founder's prose. `objective.target` is read by
 * a human and by the worker; it is never parsed into a command, because the one
 * thing that must never travel is a string that becomes a shell (`done-when-
 * vocabulary.js`, G-4). Every value returned here is a NAME from that vocabulary,
 * re-resolved through `resolveDoneWhen` on the way out even though it came from a
 * stored row — a Plan row is caller-influenced, and a boundary you only check on
 * the way in is a boundary.
 *
 * With no evidence it returns `null`, which `resolveDoneWhen` calls `absent` and
 * which means the machine's own locally-authored default verifier applies. Absent
 * is honest. A plausible guess is not.
 *
 * @param {{objective:object, snapshot:object}} opts
 * @returns {{verifier:string|null, citations:object[], scope:string|null, why:string}}
 */
/**
 * A verifier this company's own repository can actually run.
 *
 * Every value comes from an observation of the real repository — the package
 * manager it declares, whether a test script or a test framework is present. A
 * repository that was registered by name only carries nulls and derives nothing,
 * because a verifier nobody can run is worse than no verifier: it closes an
 * objective on a command that was never executed.
 *
 * The names returned are the shared vocabulary's, so `gateDoneWhen` accepts them
 * unchanged and a step carrying one is refused by exactly the same rule as any
 * other. Nothing here widens what a plan may say.
 */
export function verifierFromRepository(repositories) {
  for (const r of repositories || []) {
    if (!r || r.has_tests !== true) continue;      // no tests, nothing to run
    const pm = String(r.package_manager || "").toLowerCase();
    const lang = String(r.language || "").toLowerCase();
    const observed = [];
    let verifier = null;

    if (pm === "npm") { verifier = "npm-test"; observed.push("npm"); }
    else if (pm === "pnpm") { verifier = "pnpm-test"; observed.push("pnpm"); }
    else if (pm === "yarn") { verifier = "yarn-test"; observed.push("yarn"); }
    else if (pm === "pip" || pm === "poetry") { verifier = "pytest"; observed.push(pm); }
    else if (lang === "rust") { verifier = "cargo-test"; observed.push("rust"); }
    else if (lang === "go") { verifier = "go-test"; observed.push("go"); }

    if (!verifier) continue;
    observed.push("tests present");
    /* The vocabulary is the ceiling. NOT CURRENTLY REACHABLE, and said so on
     * purpose: every branch above emits a name the vocabulary already carries, so
     * removing this line changes no observable behaviour today — a mutation test
     * confirmed it survives. It is here for the next edit that adds a mapping,
     * because a step naming a verifier outside the vocabulary makes `gateDoneWhen`
     * refuse the WHOLE plan, and that failure would arrive far from its cause. */
    if (!DONE_WHEN_VERIFIER_NAMES.includes(verifier)) continue;
    return { verifier, repository_id: r.id || null, full_name: r.full_name || null, observed };
  }
  return null;
}

export function deriveDoneWhen({ objective, snapshot }) {
  const wantDept = objective?.department_id || null;
  const observed = [];
  for (const o of snapshot?.objectives || []) {
    if (!o?.id || o.id === objective?.id) continue;
    for (const s of o.plan || []) {
      /* `verified` and nothing weaker. `delegated` means a mission is in flight,
       * `failed` means the bar was not met — neither is evidence that this
       * company can pass that verifier. */
      if (s?.status !== "verified") continue;
      const resolved = resolveDoneWhen(s.done_when);
      if (!resolved.ok || !resolved.verifier) continue;
      observed.push({
        verifier: resolved.verifier,
        objective_id: o.id,
        department_id: o.department_id || null,
        step: s.order,
        mission_id: s.mission_id || null,
      });
    }
  }

  const inDept = wantDept ? observed.filter((r) => r.department_id === wantDept) : [];
  const pool = inDept.length ? inDept : observed;
  if (!pool.length) {
    /* THE COLD START. A first objective had no verifier at all.
     *
     * Everything above reads verifiers this workspace has ALREADY passed, which
     * is right: a bar another objective cleared is evidence this company can
     * clear it. But a new company has cleared nothing, so the pool is empty, and
     * the founder's first objective went out with `done_when: null` — unable to
     * close on evidence, which is the single thing this product promises them.
     *
     * The repository observation is an honest second source, and only now: until
     * 2026-08-22 the live plane stored a repository's name and nothing else, and
     * this function's own file says planning refuses to invent because "no
     * repository understanding reaches planning". It reaches it now.
     *
     * This derives a VERIFIER, not steps. A verifier is a fact about the stack —
     * a repository with `npm test` and tests present can be checked by running
     * them — whereas decomposing an objective into sub-steps is a judgement about
     * work nobody has stated, and inventing that is what `planObjective` refuses
     * one screen down. That refusal stands.
     *
     * Nothing is guessed: an unobserved repository carries nulls, and nulls end
     * here with the same honest refusal as before. */
    const fromRepo = verifierFromRepository(snapshot?.repositories || []);
    if (fromRepo) {
      return {
        verifier: fromRepo.verifier,
        citations: [{
          type: "repository_observation",
          repository_id: fromRepo.repository_id,
          full_name: fromRepo.full_name,
          observed: fromRepo.observed,
        }],
        scope: "this company's own repository",
        why: `no objective here has closed yet, so the bar comes from what ${fromRepo.full_name || "the repository"} `
          + `is observed to be (${fromRepo.observed.join(", ")})`,
      };
    }
    return {
      verifier: null,
      citations: [],
      scope: null,
      why: "no verified plan step in this workspace names a verifier this company has already passed, "
        + "and no repository here has been observed closely enough to name one",
    };
  }

  const byVerifier = new Map();
  for (const r of pool) {
    if (!byVerifier.has(r.verifier)) byVerifier.set(r.verifier, []);
    byVerifier.get(r.verifier).push(r);
  }
  /* Most-verified wins; ties break alphabetically so two ticks over the same
   * company produce the same plan. A manager whose plan depends on row order is
   * a manager whose plan the founder cannot reproduce. */
  const [verifier, citations] = [...byVerifier.entries()]
    .sort((a, b) => (b[1].length - a[1].length) || a[0].localeCompare(b[0]))[0];
  const scope = inDept.length && wantDept ? `the ${wantDept} department` : "this workspace";
  const missions = citations.map((c) => c.mission_id).filter(Boolean);
  return {
    verifier,
    citations: citations.slice(0, 5),
    scope,
    why: `${citations.length} verified plan step(s) in ${scope} closed on it`
      + (missions.length ? ` (missions ${missions.slice(0, 5).join(", ")})` : ""),
  };
}

/**
 * The goal text of a derived step.
 *
 * Every line is either a fixed label or a field of the objective row, quoted
 * whole. Nothing is summarised, rephrased or expanded — a summary of an
 * objective is a second statement of it, and the founder would then have two.
 *
 * The reason this matters beyond tidiness: today the objective's TARGET — them
 * definition of success — never reaches the worker at all. The delegated goal is
 * the statement alone, so the one sentence saying what "done" means stops at the
 * Objective row. That is the concrete thing this composition fixes.
 */
function composeObjectiveGoal(objective, doneWhen) {
  const statement = String(objective?.statement || "").trim();
  const target = String(objective?.target || "").trim();
  const horizon = String(objective?.horizon || "").trim();

  const lines = [statement];
  if (target) {
    lines.push("", `Definition of done, in the founder's own words (Objective.target): ${target}`);
  }
  if (horizon) {
    lines.push("", `Horizon the founder set (Objective.horizon): ${horizon}`);
  }
  lines.push("", DERIVED_STEP_NOTE);
  lines.push(
    "",
    doneWhen?.verifier
      ? `Verification: ${doneWhen.verifier} — chosen because ${doneWhen.why}. `
        + "It is not your call whether it passed: a verifier that did not write the code decides."
      : `Verification: none is named here, because ${doneWhen?.why || "nothing in this company's state names one"}. `
        + "The machine runs its own default verifier, and a verifier that did not write the code decides whether it passed.",
  );
  return lines.join("\n").slice(0, 4000);
}

/**
 * ONE OBJECTIVE → AN ORDERED, EXECUTABLE PLAN. The whole point of this file.
 *
 * WHAT THIS IS NOT, and the example is in this repository. `founder-orchestrator.js`
 * matches Hebrew and English substrings against a fixed table of five specialists,
 * writes `payload: {simulated: true}`, marks the mission `completed` with no
 * verifier, and tells the founder "Chain complete". That is what a planner that
 * guesses looks like from the inside: confident structure produced out of nothing,
 * with a cheerful report at the end. There is not a second one of those here.
 *
 * So the contract is provenance, not cleverness:
 *
 *   1. Every step names the source that produced it, and `PLAN_SOURCES` has no
 *      entry meaning "the manager thought of it".
 *   2. A step whose `done_when` is NAMED must resolve, exactly and totally,
 *      against the done-when vocabulary — otherwise the whole plan is refused
 *      rather than delegated with a bar nobody can check. (`done_when` ABSENT is
 *      not a refusal: `resolveDoneWhen` calls that `absent` and the machine's own
 *      default applies. Absent means unknown; a wrong name means broken.)
 *   3. With no stored steps the plan is exactly ONE step — never two, never
 *      "phases", never a split on "and"/"then". The count is asserted rather than
 *      hoped for, because inventing a second step is precisely the failure mode
 *      and it would look completely plausible.
 *   4. It selects no employee, names no executor and creates nothing. Staffing is
 *      `selectEmployee` over real Agent rows; dispatch is `enqueueMachineMission`,
 *      the one funnel.
 *
 * WHAT IT DOES NOT DO. It does not decompose a novel objective into sub-steps.
 * There is no honest source for that in this codebase today — no repository
 * understanding reaches planning (audit §2), and a prior objective's steps are
 * that objective's, not this one's. Rather than manufacture a decomposition, the
 * manager carries the objective whole and says so in the step. See the report.
 *
 * @param {{objective:object, snapshot?:object}} opts
 * @returns {{ok:true, source:string, steps:object[], provenance:object[], why:string}
 *          |{ok:false, source:null, steps:[], provenance:[], reason:string, why:string,
 *            accepted?:readonly string[]}}
 */
export function planObjective({ objective, snapshot = null }) {
  const stored = Array.isArray(objective?.plan) ? objective.plan.filter((s) => s && String(s.goal || "").trim()) : [];
  const statement = String(objective?.statement || "").trim();

  if (stored.length) {
    const source = stored.some((s) => s?.backlog_id) ? "backlog" : "founder";
    const gated = gateDoneWhen(stored);
    if (!gated.ok) return gated;
    return {
      ok: true,
      source,
      steps: stored,
      provenance: stored.map((s, i) => ({
        order: Number(s?.order) || i + 1,
        source,
        cited: s?.backlog_id
          ? [{ type: "backlog_item", id: String(s.backlog_id) }]
          : [{ type: "objective_field", id: objective?.id || null, field: `plan[${i}]` }],
      })),
      why: source === "backlog"
        ? `${stored.length} step(s) carried from the backlog document, in the order its dependencies allow.`
        : `${stored.length} step(s) the founder authored on the objective.`,
    };
  }

  if (!statement) {
    return {
      ok: false,
      source: null,
      steps: [],
      provenance: [],
      refusal: "no_plan",
      why: "The objective has no statement and no steps. There is no row to read a step out of, "
        + "and a step read out of nothing is a step nobody asked for.",
    };
  }

  const doneWhen = deriveDoneWhen({ objective, snapshot });
  const step = {
    order: 1,
    title: statement.slice(0, 120),
    goal: composeObjectiveGoal(objective, doneWhen),
    department_id: objective?.department_id || null,
    done_when: doneWhen.verifier,
    status: "pending",
    mission_id: null,
    agent_id: null,
    environment_id: null,
    attempts: 0,
    reassignments: 0,
    dedupe_key: null,
    last_error: null,
  };

  const gated = gateDoneWhen([step]);
  if (!gated.ok) return gated;

  const cited = [
    { type: "objective_field", id: objective?.id || null, field: "statement" },
  ];
  if (String(objective?.target || "").trim()) {
    cited.push({ type: "objective_field", id: objective?.id || null, field: "target" });
  }
  if (String(objective?.horizon || "").trim()) {
    cited.push({ type: "objective_field", id: objective?.id || null, field: "horizon" });
  }
  for (const c of doneWhen.citations) {
    cited.push({
      type: "verified_step",
      id: c.objective_id,
      step: c.step,
      mission_id: c.mission_id,
      done_when: c.verifier,
    });
  }

  return {
    ok: true,
    source: "objective",
    steps: [step],
    provenance: [{ order: 1, source: "objective", cited }],
    why: `One step, read out of the objective row (statement`
      + `${String(objective?.target || "").trim() ? " + target" : ""}`
      + `${String(objective?.horizon || "").trim() ? " + horizon" : ""}). `
      + (doneWhen.verifier
        ? `Definition of done: ${doneWhen.verifier} — ${doneWhen.why}.`
        : `No definition of done is named: ${doneWhen.why}.`),
  };
}

/**
 * A NAMED `done_when` must be one a linked machine knows. Absent is allowed.
 *
 * The funnel would quarantine an unrecognised value under a prefix it cannot
 * parse back out and run the mission against the machine's default instead —
 * safe, but it means the plan says one bar and the mission is judged on another,
 * and the founder is shown the plan. So the plan is refused here instead, while
 * it is still a decision and not yet a row.
 */
function gateDoneWhen(steps) {
  for (const [i, s] of steps.entries()) {
    if (!s?.done_when) continue;
    const resolved = resolveDoneWhen(s.done_when);
    if (resolved.ok && resolved.verifier) continue;
    return {
      ok: false,
      source: null,
      steps: [],
      provenance: [],
      refusal: "done_when_unrecognised",
      why: `Step ${Number(s?.order) || i + 1} names a definition of done this workspace's machines `
        + `do not know: ${truncate(s.done_when, 120)}. A step whose completion cannot be checked is not a step.`,
      accepted: DONE_WHEN_VERIFIER_NAMES,
    };
  }
  return { ok: true };
}

/* ── employee selection ────────────────────────────────────────────────────── */

/**
 * Only a `cli://` employee can be delegated to, because `enqueueMachineMission`
 * refuses anything whose route does not resolve to a local CLI. Saying so here
 * turns a 400 from the funnel into a NOT STAFFED the founder can act on.
 */
function isMachineExecutor(uri) {
  return String(uri || "").startsWith("cli://");
}

/**
 * Pick a real employee for a step, from real Agent rows.
 *
 * The ranking is boring on purpose and every term is a fact, not a score:
 * department match first (an objective belongs to a department), then a machine
 * that is actually online, then one that has an environment at all, then the
 * employee who is not already busy. There is no "confidence", no "fit %", and
 * nothing derived from a model — those would be the fabricated numbers §38 names.
 *
 * @param {object} opts
 * @param {object} opts.step
 * @param {object} opts.objective
 * @param {object[]} opts.agents        real Agent rows from the snapshot
 * @param {object[]} [opts.environments] publicEnvironment() rows from the snapshot
 * @param {object[]} [opts.missions]    mission cards, to see who is busy
 * @param {string[]} [opts.exclude]     agent ids this step has already tried
 * @returns {{ok:true, agent:object, environment:object|null, why:string}
 *          |{ok:false, reason:string, considered:number, why:string}}
 */
export function selectEmployee({
  step,
  objective,
  agents = [],
  environments = [],
  missions = [],
  exclude = [],
}) {
  const wantDept = step?.department_id || objective?.department_id || null;
  const excluded = new Set(exclude.filter(Boolean));
  const envById = new Map((environments || []).filter((e) => e?.id).map((e) => [e.id, e]));

  const busyAgentIds = new Set(
    (missions || [])
      .filter((m) => m && m.agent_id && !["completed", "refused", "failed", "cancelled"].includes(m.status))
      .map((m) => m.agent_id),
  );

  const eligible = (agents || []).filter((a) => {
    if (!a?.id) return false;
    if (excluded.has(a.id)) return false;
    if (a.status && a.status !== "active") return false;
    if (a.hire_phase && a.hire_phase !== "ready") return false;
    if (!isMachineExecutor(a.executor_uri)) return false;
    if (wantDept && a.department_id && a.department_id !== wantDept) return false;
    return true;
  });

  if (!eligible.length) {
    return {
      ok: false,
      reason: "not_staffed",
      considered: (agents || []).length,
      why: wantDept
        ? `No active AI Employee in ${wantDept} with a cli:// tool. NOT STAFFED — hire one, or assign an existing employee to this department.`
        : "No active AI Employee with a cli:// tool. NOT STAFFED — hire one before this objective can run.",
    };
  }

  const scored = eligible.map((a) => {
    const env = a.environment_id ? envById.get(a.environment_id) || null : null;
    let score = 0;
    if (wantDept && a.department_id === wantDept) score += 8;
    if (env?.status === "online") score += 4;
    else if (env?.status === "stale") score += 1;
    if (a.environment_id) score += 2;
    if (!busyAgentIds.has(a.id)) score += 1;
    return { agent: a, env, score };
  }).sort((a, b) => (b.score - a.score) || String(a.agent.id).localeCompare(String(b.agent.id)));

  const best = scored[0];
  const envNote = best.env
    ? `${best.env.label || best.env.id} (${best.env.status_label || best.env.status})`
    : "no Execution Worker assigned — the mission will wait for any linked machine";
  return {
    ok: true,
    agent: best.agent,
    environment: best.env,
    why: `${best.agent.display_name || best.agent.id} · ${best.agent.executor_uri} · ${envNote}`,
  };
}

/* ── outcome truth ─────────────────────────────────────────────────────────── */

/**
 * What actually happened to a mission — the only place "done" is decided.
 *
 * VERIFIED requires an independent Verdict or a runtime snapshot that reports
 * `verified: true`. `status: "completed"` on its own returns UNVERIFIED, and the
 * caller escalates it. That asymmetry is the product: an agent's claim of
 * success must never become proof of success (§19).
 *
 * @param {{mission?:object|null, verdict?:object|null, steps?:object[]}} view
 * @returns {{state:string, why:string, evidence:object[]}}
 */
export function missionOutcome(view) {
  const mission = view?.mission || null;
  const verdict = view?.verdict || null;
  const steps = Array.isArray(view?.steps) ? view.steps : [];

  if (!mission) {
    return { state: "UNKNOWN", why: "No mission row could be read.", evidence: [] };
  }

  const snapshot = runtimeSnapshotFrom(steps);
  const evidence = [];
  if (verdict?.id) {
    /* `mission_id` is carried on the citation, not left to be inferred from
     * position. An evidence row that says "verdict v7 passed" without naming
     * what it judged is a citation the founder cannot follow, and once these
     * accumulate on `Objective.evidence` across many ticks there is no ordering
     * left to infer it from. It is also what lets the achieved outcome below
     * cite a verdict per step instead of a plausible-looking guess. */
    evidence.push({
      type: "verdict",
      id: verdict.id,
      mission_id: mission.id,
      detail: `passed=${verdict.passed} verifier=${verdict.verifier || "?"}`,
    });
  }
  if (snapshot) {
    evidence.push({
      type: "runtime_snapshot",
      id: mission.id,
      detail: `${snapshot.schema} verified=${snapshot.verified} events=${snapshot.citations?.ledger_events ?? "?"}`,
    });
  }
  evidence.push({ type: "mission", id: mission.id, detail: `status=${mission.status} steps=${steps.length}` });

  /* NOT "Independent verdict" (audit v2 F4). A base44 Verdict is written by
   * the cloud `verify` function OR by the CLI close as `verifier:
   * "cli://local"` — the worker's own machine reporting — and both reach this
   * line. The sentence names the verifier and the executor the row carries,
   * which is the attestation this plane has, and claims nothing beyond it. */
  const verdictWho = `(verifier ${verdict?.verifier || "unknown"}, executor ${verdict?.executor || "unknown"})`;
  if (verdict?.passed === true || snapshot?.verified === true) {
    return {
      state: "VERIFIED",
      why: verdict?.passed === true
        ? `Verdict ${verdict.id} passed ${verdictWho}.`
        : "Runtime snapshot reports verified.",
      evidence,
    };
  }

  if (verdict?.passed === false) {
    return { state: "FAILED", why: `Verdict ${verdict.id} failed ${verdictWho}.`, evidence };
  }

  if (mission.status === "failed" || mission.status === "refused") {
    return { state: "FAILED", why: `Mission ${mission.status}: ${mission.summary || "no summary"}`, evidence };
  }

  if (mission.status === "completed") {
    return {
      state: "UNVERIFIED",
      why: "Mission closed as completed with no Verdict and no verified runtime snapshot. "
        + "That is a claim, not a verification — it does not close the step.",
      evidence,
    };
  }

  if (mission.status === "awaiting_approval") {
    return { state: "WAITING_APPROVAL", why: "The mission is stopped on an approval.", evidence };
  }

  return { state: "RUNNING", why: `Mission is ${mission.status}.`, evidence };
}

/** Newest `stwin.report.v1` snapshot in a step list. Mirrors os-brief's reader. */
function runtimeSnapshotFrom(steps = []) {
  for (let i = steps.length - 1; i >= 0; i--) {
    const snap = steps[i]?.payload?.runtime_snapshot;
    if (snap && snap.schema === "stwin.report.v1") return snap;
  }
  return null;
}

/**
 * Twin, consulted on the continue path, with provenance taken from the rows
 * it actually folded.
 *
 * `precedent()` already refuses Twin-written answers and returns `answer: null`
 * when nothing matches. This wrapper adds the one fact display memory already
 * carries and the manager did not: which Approval row the fold is taken from,
 * and `null` for every field that row does not hold. It does not invent a
 * decider from `owner_email`.
 *
 * @param {string} question
 * @param {object[]} history
 */
export function citePrecedent(question, history) {
  const known = precedent(question, history);
  const prior = (history || []).filter(
    (a) => a?.answered && a.answered_by === "human" && patternOf(a.question) === known.pattern,
  );
  let row = null;
  for (const a of prior) {
    const t = Date.parse(a.answered_at || a.created_date || "") || 0;
    const best = Date.parse(row?.answered_at || row?.created_date || "") || 0;
    if (!row || t > best) row = a;
  }
  return {
    consulted: true,
    confident: known.confident,
    answer: known.answer,
    agreed: known.agreed,
    opposed: known.opposed,
    examples: known.examples,
    reason: known.reason,
    source: row
      ? {
          approval_id: row.id || null,
          decided_by: row.answered_by_email || null,
          formed_at: row.answered_at || row.created_date || null,
        }
      : null,
  };
}

/** Honest Twin brief for a worker — only when the fold earned certainty. */
function precedentBrief(cited) {
  if (!cited?.confident) return "";
  const learned = (cited.examples || []).map((e) => `• ${e}`).join("\n");
  return `\n\nCOMPANY PRECEDENT: ${cited.reason}`
    + (learned ? `\nLearned from:\n${learned}` : "");
}

/* ── the decision ──────────────────────────────────────────────────────────── */

/**
 * One tick of management for one objective.
 *
 * @param {object} opts
 * @param {object} opts.objective         the persisted Objective row
 * @param {object} opts.snapshot          buildOSSnapshot() output — real company state
 * @param {Record<string,object>} [opts.missionViews]  mission_id → {mission, verdict, steps}
 * @param {object[]} [opts.openEscalations] unanswered Approvals already raised for this objective
 * @param {object[]} [opts.answeredEscalations] escalations for this objective the
 *        founder HAS answered. Without these the manager would ask a question,
 *        get an answer, and carry on exactly as if nobody had replied.
 * @param {{linked_machine?:boolean}} [opts.capabilities] what this workspace can actually do.
 *        The tick always supplies the real value; the default is permissive only
 *        so a unit test can leave it out.
 * @param {(step:object)=>string} [opts.carryForward] company context to travel
 *        WITH a delegation — previous missions, the classified failure, the
 *        founder's answer. Supplied by the Company Brain, which is the only
 *        layer that reads across attempts. It returns "" for a first attempt,
 *        so a worker starting fresh is never handed a "previous attempts: none"
 *        header that reads like a warning. It is appended to the DELEGATED goal
 *        only, never written back onto `step.goal` — a plan step that absorbed
 *        its own history would grow a copy of it on every tick.
 * @param {object[]} [opts.approvalHistory] answered Approval rows this tick
 *        already loaded (the OS snapshot's workspace-scoped list). Twin is
 *        consulted from these and only these — a second fetch would let the
 *        manager cite a row it did not see. Empty means Twin was asked and
 *        had nothing, never that a lesson was invented.
 * @param {number} [opts.now]
 * @returns {{schema:string, status:string, blocked_reason:string|null, plan:object[],
 *            decisions:object[], observations:object[], evidence:object[]}}
 */
export function decideNext({
  objective,
  snapshot,
  missionViews = {},
  openEscalations = [],
  answeredEscalations = [],
  capabilities = {},
  carryForward = null,
  approvalHistory = [],
  now = Date.now(),
}) {
  const decisions = [];
  const observations = [];
  const evidence = [];

  /* `plan` is assigned below, AFTER the two checks that must happen before any
   * planning at all. Declared here because `done()` closes over it. */
  let plan = [];
  let planned = { ok: false, source: null, provenance: [], why: null };
  let provenanceByOrder = new Map();

  const done = (status, blocked_reason = null) => ({
    schema: SUPER_AGENT_SCHEMA,
    status,
    blocked_reason,
    plan,
    /* WHOSE PLAN THIS IS, reported beside it. `null` means no plan was written
     * on this pass at all — a refusal, or a check that fired before planning —
     * and that is a different fact from "the founder wrote none". A caller that
     * had to infer it would infer it wrong exactly when it mattered. */
    plan_source: plan.length ? planned.source : null,
    plan_why: plan.length ? planned.why : null,
    decisions,
    observations,
    evidence,
  });

  if (OBJECTIVE_TERMINAL.includes(objective?.status)) {
    observations.push({ kind: "terminal", detail: `Objective is already ${objective.status}.` });
    return done(objective.status, objective.blocked_reason || null);
  }

  /* An objective nothing can judge must not be started — and must not be PLANNED
   * either. This check runs before the planner on purpose: `manageObjective`
   * writes `plan` back to the Plan row on every tick, so planning first would
   * leave a step stored against an objective the manager just refused to start,
   * and the founder's dashboard would read "0 of 1" for work nobody planned.
   * §38 — a plan is not work, and a plan for a refused objective is not even a
   * plan. Zero steps is the honest count. */
  if (!String(objective?.target || "").trim()) {
    observations.push({ kind: "no_target", detail: RECOVERY_POLICY.rules.no_target });
    escalate({
      reason: "no_target",
      question: `Objective "${truncate(objective?.statement, 120)}" has no definition of success. What would make this done?`,
      risk: "medium",
      missionId: null,
    });
    return done("blocked", "no_target");
  }

  /* NOW plan. `planObjective` returns stored steps unchanged, so this is
   * idempotent: a plan that already exists is read, never re-derived, and the
   * tick that writes `plan` back to the row on every pass cannot rewrite the
   * founder's own steps under them.
   *
   * `normalizePlan` still runs on the result, because the planner emits intent
   * and the normaliser owns the run-time bookkeeping (order, attempts, the
   * dedupe key, the consumed-escalation marker). When the planner refuses, the
   * plan stays EMPTY rather than being normalised — `normalizePlan` would
   * otherwise resurrect the statement as a step and quietly overturn the
   * refusal. */
  planned = planObjective({ objective, snapshot });
  plan = planned.ok ? normalizePlan({ ...objective, plan: planned.steps }) : [];
  provenanceByOrder = new Map((planned.provenance || []).map((p) => [p.order, p]));

  /* The planner refused, or produced nothing. Either way NOTHING is delegated —
   * the alternative is a step nobody can trace, which is the failure this whole
   * layer exists to avoid. The refusal is named, carries its policy, and reaches
   * the founder through the one queue. */
  if (!plan.length) {
    const cause = planned.ok ? "empty_plan" : planned.refusal;
    observations.push({
      kind: cause,
      detail: planned.why || "The objective has no statement and no plan — nothing to manage.",
    });
    escalate({
      reason: "no_plan",
      cause,
      question: cause === "done_when_unrecognised"
        ? `${planned.why} Re-state that step with one of: ${(planned.accepted || []).join(", ")} `
          + "— or leave it out, and the machine runs its own default verifier."
        : "This objective has no statement and no plan. What should the first step be?",
      risk: "medium",
      missionId: null,
    });
    return done("blocked", "no_plan");
  }

  observations.push({
    kind: "plan",
    source: planned.source,
    steps: plan.length,
    detail: planned.why,
  });

  /* Already waiting on the founder. Do not raise a second question, do not
   * quietly proceed as if the first one had been answered. */
  const stillOpen = (openEscalations || []).filter((a) => a && !a.answered);
  if (stillOpen.length) {
    observations.push({
      kind: "awaiting_founder",
      detail: `Waiting on approval ${stillOpen[0].id}: ${truncate(stillOpen[0].question, 160)}`,
    });
    return done("blocked", objective.blocked_reason || "awaiting_founder");
  }

  /* The user answered. Apply it — once — before deciding anything else.
   *
   * This runs BEFORE the plan walk on purpose: an escalated step that is not
   * first told what the founder said falls straight through to the delegation
   * branch and re-runs the work the user was asked about, which makes their answer
   * indistinguishable from silence. §22 — an answered judgment is how this
   * company learns, and a decision nothing reads teaches nothing. */
  const applied = applyAnsweredEscalation();
  if (applied?.status) return done(applied.status, applied.blocked_reason || null);

  /* No linked machine means no worker can ever claim what we create. Enqueuing
   * anyway would put a mission on the board that looks like work in progress and
   * is not — the exact fiction §38 names, and the founder would only discover it
   * thirty minutes later when the stuck-worker detector fired. Say it now. */
  if (capabilities.linked_machine === false) {
    observations.push({
      kind: "not_staffed",
      detail: "No Execution Worker is linked to this workspace, so no mission created here could ever be claimed.",
    });
    escalate({
      reason: "not_staffed",
      question: "No Execution Worker is linked to this workspace. Mint a CLI token and run `morning link` + `morning watch`, "
        + `then this objective can start: ${truncate(objective.statement, 100)}`,
      risk: "medium",
      missionId: null,
    });
    return done("blocked", "not_staffed");
  }

  const stuckByMission = stuckIndex(snapshot, missionViews, now);
  const missionCards = snapshot?.missions || [];
  const agents = snapshot?.agents || [];
  const environments = snapshot?.environments || [];

  /* Walk the plan in order. v1 keeps exactly one mission in flight per objective:
   * a manager that fans out before it can reliably close one step is a manager
   * that produces more work for the founder, not less. */
  for (const step of plan) {
    if (step.status === "verified" || step.status === "abandoned") continue;

    if (step.status === "delegated" && step.mission_id) {
      const view = missionViews[step.mission_id] || null;
      const outcome = missionOutcome(view);
      evidence.push(...outcome.evidence.map((e) => ({ ...e, observed_at: new Date(now).toISOString() })));
      observations.push({
        kind: "mission_outcome",
        step: step.order,
        mission_id: step.mission_id,
        state: outcome.state,
        detail: outcome.why,
      });

      if (outcome.state === "VERIFIED") {
        step.status = "verified";
        continue;
      }

      if (outcome.state === "UNVERIFIED") {
        step.status = "escalated";
        escalate({
          reason: "unverified_close",
          /* It does NOT offer "accept it as done". Approving cannot turn a claim
           * into a verification — only a verifier does that — so the two moves
           * the manager actually has are the two the question names. */
          question: `Mission ${step.mission_id} closed as completed but produced no independent verdict. `
            + "That is a claim, not proof. Approve to run it again until a verdict exists, or deny to stop this objective.",
          risk: "high",
          missionId: step.mission_id,
        });
        return done("blocked", "unverified_close");
      }

      if (outcome.state === "WAITING_APPROVAL") {
        observations.push({ kind: "wait", step: step.order, detail: "The mission is on an approval the founder already has." });
        return done("executing");
      }

      if (outcome.state === "FAILED") {
        const retry = retryOrEscalate(step, outcome.why);
        if (retry.escalated) return done("blocked", retry.reason);
        /* Reset to pending — and deliberately FALL THROUGH to the delegation
         * branch below, in this same tick. Recovery that waits five minutes for
         * the next cron is recovery the founder notices, and noticing is the
         * work this layer exists to absorb. */
      } else {
        /* Still running — unless the judgment queue says the worker is gone. */
        const stuck = stuckByMission.get(step.mission_id) || null;
        if (!stuck) {
          observations.push({ kind: "wait", step: step.order, detail: outcome.why });
          return done("executing");
        }

        observations.push({
          kind: "stuck_worker",
          step: step.order,
          mission_id: step.mission_id,
          detail: `${stuck.title} (${stuck.stuck_reason})`,
        });

        if (stuck.stuck_reason === "unclaimed") {
          const moved = reassignOrEscalate(step, stuck);
          if (moved.escalated) return done("blocked", moved.reason);
          /* Same fall-through: reassign now, not on the next tick. */
        } else if (stuck.stuck_reason === "tool_unavailable") {
          /* The pin is a hire decision. Silently swapping Cursor for Claude
           * would be staffing fiction. The queue title is NOT STAFFED — that
           * token already has a founder-facing sentence; `cause` keeps the
           * finer reason so this is not mistaken for "nobody was hired". */
          step.status = "escalated";
          escalate({
            reason: "not_staffed",
            cause: "tool_unavailable",
            question: stuck.title
              + `. Mission ${step.mission_id} on: ${truncate(objective.statement, 80)}. `
              + "Connect that tool on an online worker, or approve to try a different employee, or deny to stop this objective.",
            risk: "medium",
            missionId: step.mission_id,
          });
          return done("blocked", "not_staffed");
        } else {
          /* lease_expired and decision_pending both go straight to a human — see
           * RECOVERY_POLICY.rules for why re-delegating either is unsafe.
           * Unknown stuck tokens escalate too, named as themselves, never
           * relabelled as a dropped lease. */
          step.status = "escalated";
          const reason = stuck.stuck_reason === "decision_pending" ? "worker_decision"
            : stuck.stuck_reason === "lease_expired" ? "lease_expired"
              : (stuck.stuck_reason || "lease_expired");
          escalate({
            reason,
            question: stuck.stuck_reason === "decision_pending"
              ? `The worker on mission ${step.mission_id} queued a decision it cannot make, on: ${truncate(objective.statement, 80)}. `
                + "Approve to delegate the step again, or deny to stop this objective."
              : `The worker on mission ${step.mission_id} stopped mid-flight with its lease expired, and may still hold its worktree `
                + "and a live tool session. Approve to delegate it again anyway, or deny to stop this objective.",
            risk: "high",
            missionId: step.mission_id,
          });
          return done("blocked", reason);
        }
      }
    }

    /* Not delegated yet (or a retry/reassignment reset it to pending). */
    if (step.attempts >= RECOVERY_POLICY.max_attempts_per_step) {
      step.status = "escalated";
      escalate({
        reason: "recovery_exhausted",
        question: `Step ${step.order} of "${truncate(objective.statement, 80)}" failed ${step.attempts} times. `
          + `Last error: ${truncate(step.last_error, 160) || "unknown"}. `
          + "Approve to try again with a fresh recovery budget, or deny to stop this objective.",
        risk: "high",
        missionId: step.mission_id || null,
      });
      return done("blocked", "recovery_exhausted");
    }

    const pick = selectEmployee({
      step,
      objective,
      agents,
      environments,
      missions: missionCards,
      exclude: step.agent_id && step.reassignments > 0 ? [step.agent_id] : [],
    });

    if (!pick.ok) {
      step.status = "escalated";
      observations.push({ kind: "not_staffed", step: step.order, detail: pick.why });
      escalate({
        reason: "not_staffed",
        question: `${pick.why} Objective: ${truncate(objective.statement, 100)}`,
        risk: "medium",
        missionId: null,
      });
      return done("blocked", "not_staffed");
    }

    const attempt = step.attempts + 1;
    step.attempts = attempt;
    step.status = "delegated";
    step.agent_id = pick.agent.id;
    step.environment_id = pick.environment?.id || pick.agent.environment_id || null;
    step.dedupe_key = stepDedupeKey(objective.id, step.order, attempt);
    step.mission_id = null;

    /* COMPANY CONTEXT, ATTACHED HERE AND NOWHERE ELSE.
     *
     * A worker session can disappear — a machine reboots, a lease expires, the
     * tool is swapped from Claude Code to Cursor — and until this line the
     * second worker was handed byte-identical instructions to the first. It
     * rediscovered the same dead end on the founder's money, every time.
     *
     * It goes into the GOAL because that is the one field which is both handed
     * to the mission and persisted on the plan, so the context survives every
     * handoff the system can perform. It is appended to the delegated copy only:
     * `step.goal` is written back to `Plan.steps` on every tick, and a step that
     * absorbed its own history would carry a second copy of it after two
     * attempts and a third after four.
     *
     * A `carryForward` that throws must not cost the founder a delegation — the
     * work is fine, only its context is missing, and losing the mission to
     * protect a footnote would be the wrong trade. */
    let carried = "";
    try {
      carried = typeof carryForward === "function" ? String(carryForward(step) || "") : "";
    } catch {
      carried = "";
    }

    /* TWIN, READ ON CONTINUE. The runtime already auto-answers operational
     * questions in `advance`. The manager used to ignore the same fold when
     * handing the next step to a worker, so company memory sat on a screen
     * and never changed what happened next. Consulted from rows this tick
     * already loaded; a confident fold is cited on the decision and appended
     * to the delegated goal; an empty history is reported as "no precedent"
     * and invents nothing. */
    const cited = citePrecedent(step.goal, approvalHistory);
    const twinNote = precedentBrief(cited);
    const withContext = [step.goal, carried, twinNote].filter(Boolean).join("\n");

    decisions.push({
      type: "delegate",
      step_order: step.order,
      title: step.title,
      goal: withContext,
      department_id: step.department_id || null,
      agent_id: pick.agent.id,
      environment_id: step.environment_id,
      executor: pick.agent.executor_uri,
      done_when: step.done_when || null,
      repo: step.repo || null,
      dedupe_key: step.dedupe_key,
      attempt,
      why: pick.why,
      /* WHERE THIS STEP CAME FROM, travelling with the delegation itself.
       * `super-agent-tick.js` writes both onto the signed ledger step it appends
       * beside the mission, so the founder can ask "who decided this was a step?"
       * of a row that cannot be rewritten. A delegation that cannot answer that
       * is a delegation of invented work. */
      plan_source: planned.source,
      plan_provenance: provenanceByOrder.get(step.order)?.cited || [],
      plan_why: planned.why,
      precedent: cited,
    });
    observations.push({
      kind: "delegate",
      step: step.order,
      detail: `Attempt ${attempt} → ${pick.why}`,
    });
    observations.push({
      kind: "precedent",
      step: step.order,
      confident: cited.confident,
      detail: cited.reason,
    });
    if (cited.confident && cited.source?.approval_id) {
      evidence.push({
        type: "approval",
        id: cited.source.approval_id,
        detail: `twin precedent: ${cited.reason}`,
        observed_at: new Date(now).toISOString(),
      });
    }
    return done("executing");
  }

  /* Every step verified — and "verified" only ever came from a Verdict or a
   * verified runtime snapshot, so this is the one place a success is honest. */
  const allVerified = plan.every((s) => s.status === "verified");
  if (allVerified) {
    observations.push({
      kind: "achieved",
      detail: `All ${plan.length} step(s) closed on a passing Verdict or a verified runtime snapshot.`,
    });

    /* LEARN (§22 · §38). What the company keeps from a finished outcome must be
     * ROWS, not prose. Every step cites the Mission that carried it, and the
     * Verdict id where THIS tick actually read one.
     *
     * A step verified on an earlier tick cites `verdict_id: null` on purpose. Its
     * verdict is real and is already on `objective.evidence`, written by the tick
     * that read it — but this tick did not read it, and emitting a plausible id
     * for a row nobody looked at is precisely the fabrication §38 names. Null
     * here means "not read on this tick", never "no verdict existed": the step
     * could not be `verified` at all without one, because `missionOutcome` is the
     * only door to that status.
     *
     * The summary names the same missions in words, because `outcome_summary` is
     * what the founder is shown (`ObjectiveDetailView`) and a sentence the user cannot
     * trace back to a row is a generated summary, not a record.
     *
     * It said "each closed on an independent verdict", and `buildOrganizationMemory`
     * carried that into the company's memory (the verifier on 2c4e7ac). A step
     * reaches `verified` through `missionOutcome` on a passing Verdict — which
     * may be `cli://local`, the worker's machine — or a verified runtime
     * snapshot. That, and no more, is what the sentence says. */
    const verdictByMission = new Map(
      evidence
        .filter((e) => e.type === "verdict" && e.mission_id && e.id)
        .map((e) => [e.mission_id, e.id]),
    );
    const citations = plan.map((s) => ({
      type: "plan_step",
      step: s.order,
      mission_id: s.mission_id || null,
      verdict_id: s.mission_id ? (verdictByMission.get(s.mission_id) || null) : null,
    }));
    const named = citations.map((c) => c.mission_id).filter(Boolean);

    decisions.push({
      type: "report_outcome",
      outcome: "achieved",
      summary: `Objective achieved: ${plan.length} step(s), each closed on a passing Verdict or a verified runtime snapshot.`
        + (named.length ? ` Missions: ${named.join(", ")}.` : ""),
      citations,
    });
    return done("achieved");
  }

  observations.push({ kind: "stalled", detail: "No step is runnable and none are verified." });
  return done("blocked", objective.blocked_reason || "stalled");

  /* ── helpers, closed over `decisions` ────────────────────────────────────── */

  /**
   * Carry out the founder's answer to an escalation this objective raised.
   *
   * Matching is by MISSION, because that is what the Approval row names and
   * what `functions/answer` authorised against — never by position in the plan,
   * which a replan can change under a question already asked.
   *
   * Consumed exactly once, recorded on the step. A tick runs every five minutes
   * and would otherwise re-apply one answer for the life of the objective.
   *
   * @returns {{status:string, blocked_reason?:string}|null} a terminal decision,
   *          or null to carry on with the plan walk.
   */
  function applyAnsweredEscalation() {
    const answered = (answeredEscalations || []).filter((a) => a?.id && a.answered);
    if (!answered.length) return null;

    for (const step of plan) {
      if (step.status !== "escalated") continue;
      const hit = answered.find((a) =>
        a.mission_id
        && a.mission_id === step.mission_id
        && a.id !== step.answered_escalation_id);
      if (!hit) continue;

      const meaning = escalationAnswerMeaning(hit.answer);
      if (!meaning) {
        /* §38: an answer this vocabulary does not contain is not interpreted.
         * Deliberately NOT consumed and deliberately not re-asked — the row is
         * already answered, so a second question would be the founder being
         * asked twice for one decision. The user can correct it; the manager waits. */
        observations.push({
          kind: "answer_not_understood",
          step: step.order,
          detail: `Approval ${hit.id} was answered "${truncate(hit.answer, 60)}", which is neither `
            + `${ESCALATION_ANSWERS.PROCEED.join("/")} nor ${ESCALATION_ANSWERS.STOP.join("/")}.`,
        });
        return { status: "blocked", blocked_reason: "answer_not_understood" };
      }

      step.answered_escalation_id = hit.id;
      evidence.push({
        type: "approval",
        id: hit.id,
        detail: `founder answered "${hit.answer}" → ${meaning}`,
        observed_at: new Date(now).toISOString(),
      });

      if (meaning === "stop") {
        step.status = "abandoned";
        observations.push({
          kind: "founder_stopped",
          step: step.order,
          detail: `You answered "${hit.answer}" to: ${truncate(hit.question, 160)}`,
        });
        decisions.push({
          type: "report_outcome",
          outcome: "cancelled",
          summary: `Stopped by you. Approval ${hit.id}: ${truncate(hit.question, 200)}`,
        });
        return { status: "cancelled" };
      }

      /* Proceed. The budget is refreshed because THE USER is the budget — the whole
       * point of RECOVERY_POLICY's caps is to reach a human, and a human has now
       * been reached. It cannot run away: two more attempts and it must ask
       * again, and it can never answer itself. */
      step.status = "pending";
      step.mission_id = null;
      step.attempts = 0;
      step.reassignments = 0;
      observations.push({
        kind: "founder_resumed",
        step: step.order,
        detail: `You answered "${hit.answer}" to: ${truncate(hit.question, 160)}. `
          + "Recovery budget refreshed; the step is delegated again and must still close on a verdict.",
      });
      return null;
    }
    return null;
  }

  function escalate({ reason, question, risk, missionId, cause = null }) {
    decisions.push({
      type: "escalate",
      reason,
      /* The finer-grained cause, where one token covers two situations. It is
       * reported, never used to route: `reason` is what dedupes the Approval and
       * what the Twin learns a pattern against, and a second routing key would
       * split one founder decision into two questions. */
      cause,
      question: truncate(question, 900),
      risk: risk || "medium",
      mission_id: missionId || null,
      pattern: ESCALATION_PATTERN,
      policy: RECOVERY_POLICY.rules[reason] || null,
    });
  }

  function retryOrEscalate(step, why) {
    step.last_error = truncate(why, 400);
    if (step.attempts < RECOVERY_POLICY.max_attempts_per_step) {
      step.status = "pending";
      step.mission_id = null;
      observations.push({
        kind: "recover",
        step: step.order,
        detail: `Retrying (attempt ${step.attempts + 1} of ${RECOVERY_POLICY.max_attempts_per_step}). ${RECOVERY_POLICY.rules.failed}`,
      });
      return { escalated: false };
    }
    step.status = "escalated";
    escalate({
      reason: "recovery_exhausted",
      question: `Step ${step.order} of "${truncate(objective.statement, 80)}" failed ${step.attempts} times. `
        + `Last: ${truncate(why, 200)}. `
        + "Approve to try again with a fresh recovery budget, or deny to stop this objective.",
      risk: "high",
      missionId: step.mission_id || null,
    });
    return { escalated: true, reason: "recovery_exhausted" };
  }

  function reassignOrEscalate(step, stuck) {
    if (step.reassignments < RECOVERY_POLICY.max_reassignments_per_step) {
      const alt = selectEmployee({
        step,
        objective,
        agents,
        environments,
        missions: missionCards,
        exclude: [step.agent_id],
      });
      if (alt.ok) {
        step.reassignments += 1;
        step.status = "pending";
        step.mission_id = null;
        step.last_error = truncate(`${stuck.title} — reassigned`, 400);
        observations.push({
          kind: "recover",
          step: step.order,
          detail: `Nobody claimed it. Reassigning to ${alt.why}. ${RECOVERY_POLICY.rules.unclaimed}`,
        });
        return { escalated: false };
      }
    }
    step.status = "escalated";
    escalate({
      reason: "not_staffed",
      question: `Mission ${step.mission_id} has been queued for over ${RECOVERY_POLICY.unclaimed_grace_minutes} minutes and no Execution Worker has claimed it. `
        + "Bring a machine online (morning watch), or reassign this objective.",
      risk: "medium",
      missionId: step.mission_id,
    });
    return { escalated: true, reason: "not_staffed" };
  }
}

/**
 * The stuck feed of the ONE judgment queue, indexed by mission — plus the
 * missions that queue hides.
 *
 * `os-brief.js` exempts work a Super Agent is actively managing so the founder
 * is not paged about a retry already in flight. That exemption is correct for
 * their queue and fatal for this function if it is the only input: the manager
 * would wait forever on an unclaimed or tool-pinned mission it is supposed to
 * recover. Judgment items still win when present (unmanaged work, or a blocked
 * objective whose exemption has ended). Managed work is observed from the
 * mission row itself, with the same reason tokens the queue uses.
 */
function stuckIndex(snapshot, missionViews = {}, now = Date.now()) {
  const map = new Map();
  for (const item of snapshot?.judgment?.items || []) {
    if (item?.kind !== "stuck_worker" || !item.mission_id) continue;
    map.set(item.mission_id, {
      title: item.title,
      stuck_reason: item.evidence?.stuck_reason || "unknown",
      machine_ui: item.evidence?.machine_ui || null,
    });
  }
  for (const [id, view] of Object.entries(missionViews || {})) {
    if (!id || map.has(id)) continue;
    const observed = observeStuckWorker({
      mission: view?.mission,
      steps: view?.steps,
      environments: snapshot?.environments,
      now,
    });
    if (observed) map.set(id, observed);
  }
  return map;
}

/**
 * Same stuck tokens `buildJudgmentQueue` emits, derived from the mission the
 * manager is already looking at.
 *
 * Order is the manager's, not the display queue's: a dropped worker with an
 * old `created_date` is `lease_expired` (never auto-redelegate — §19), not
 * `unclaimed`. `tool_unavailable` beats a 30-minute unclaimed clock so a
 * Cursor pin is not "recovered" onto Claude.
 *
 * @returns {{title:string, stuck_reason:string, machine_ui:string|null}|null}
 */
export function observeStuckWorker({ mission, steps = [], environments = [], now = Date.now() } = {}) {
  if (!mission) return null;
  const isMachine = mission.kind === "machine_queue" || mission.source === "cli";
  if (!isMachine) return null;
  if (["completed", "cancelled"].includes(mission.status)) return null;

  const hasEvidence = (steps || []).length > 0;
  const ui = machineMissionUiState(mission, now, { hasEvidence });
  const snapPending = (steps || []).some((s) =>
    s?.payload?.needs_founder
    || s?.payload?.stwin_type === "DecisionQueued"
    || s?.local_event === "DecisionQueued"
    || (Number(s?.payload?.decisions_pending) > 0));

  const unclaimedTooLong =
    ui.state === "ready"
    && mission.kind === "machine_queue"
    && Date.parse(mission.created_date || 0) < now - RECOVERY_POLICY.unclaimed_grace_minutes * 60 * 1000;

  const workerDropped =
    mission.status === "running"
    && Boolean(mission.lease_holder)
    && hasEvidence
    && ui.state === "ready"
    && Date.parse(mission.leased_at || 0) < now - RECOVERY_POLICY.lease_expired_grace_minutes * 60 * 1000;

  const execUri = String(mission.executor || "").trim().toLowerCase();
  const onlineTools = new Set();
  for (const env of environments || []) {
    if (env?.status !== "online") continue;
    for (const t of Array.isArray(env.tools) ? env.tools : []) {
      const uri = String(t || "").trim().toLowerCase();
      if (uri.startsWith("cli://")) onlineTools.add(uri);
    }
  }
  const toolUnavailable =
    ui.state === "ready"
    && mission.kind === "machine_queue"
    && isCliExecutor(execUri)
    && onlineTools.size > 0
    && !onlineTools.has(execUri);

  /* These titles are read by the founder as the headline of a decision the user is
   * asked to act on. "lease" is the scheduler's word and the user does not have one;
   * `execUri` is a URI scheme, not a colleague's name. The stable machine
   * tokens — `stuck_reason` — are untouched, because Super Agent recovery reads
   * those and must never parse the human sentence. */
  if (workerDropped) {
    return {
      title: "The machine stopped reporting while this was running",
      stuck_reason: "lease_expired",
      machine_ui: ui.state,
    };
  }
  if (toolUnavailable) {
    return {
      title: `${parseExecutor(execUri).name} is not running on any connected machine`,
      stuck_reason: "tool_unavailable",
      machine_ui: ui.state,
    };
  }
  if (unclaimedTooLong) {
    return {
      title: "Worker has not claimed this mission",
      stuck_reason: "unclaimed",
      machine_ui: ui.state,
    };
  }
  if (snapPending) {
    return {
      title: "Stream decision needs you",
      stuck_reason: "decision_pending",
      machine_ui: ui.state,
    };
  }
  return null;
}

function truncate(text, n) {
  const s = String(text ?? "").trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
