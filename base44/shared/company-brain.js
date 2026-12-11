/**
 * The Company Brain — the intelligence layer, as a pure function.
 *
 * THE LAW THIS FILE EXTENDS (THE-COMPANY.md §19), with one layer added on top:
 *
 *   Founder sets direction · BRAIN decides what should happen · Super Agent
 *   coordinates who/what/when · AI Employee executes · Runtime governs ·
 *   Verifier decides whether it actually worked · Memory makes the company
 *   better next time.
 *
 * WHAT THIS IS NOT, and it is the single most important sentence in the file:
 * this is **not a smarter agent**. It has no tools, no store, no network and no
 * way to cause an effect. It reads real company state and returns DELIBERATIONS
 * — a reasoning record plus one decision from a closed vocabulary. Everything it
 * decides is carried out by layers that already exist: `super-agent-tick.js`
 * owns the two doors (`enqueueMachineMission`, `Approval.create`), the runtime
 * governs the effects, and a verifier that did not write the code decides
 * whether the work is done. A Brain that could act would be a worker and a
 * governor at once, which is the exact failure §19 exists to prevent.
 *
 * WHY IT EXISTS AT ALL, given `super-agent.js` already manages objectives. The
 * Super Agent answers *"what is the next step of THIS outcome?"* — one objective
 * at a time, and it will faithfully drive an objective nobody should be running.
 * The Brain answers the questions above it, which nothing in this system asked
 * before:
 *
 *   What is happening in the company?      → readCompanyModel
 *   What changed?                          → whatChanged
 *   What matters most right now?           → identifyBottleneck / admitObjectives
 *   What should happen next, and why?      → deliberate
 *   What could go wrong?                   → challenge
 *   What have we learned?                  → classifyFailure / learningsFrom
 *   Does this actually require the founder? → BRAIN_DECISIONS.FOUNDER_JUDGMENT
 *
 * THE HARDEST REQUIREMENT IS THE ONE ABOUT NOT ACTING. Autonomy is not constant
 * activity; a system that acts every five minutes because a cron fired is not
 * autonomous, it is merely uncontrolled. So `PROCEED` is one of five decisions
 * and the other four are all forms of "not yet, and here is the cited reason".
 *
 * NO FICTION (§38) BINDS THIS FILE HARDER THAN ANY OTHER, because a Brain is the
 * easiest place in a system to manufacture confident nonsense:
 *
 *   · Every belief cites the row it was read out of. `belief()` throws without a
 *     citation, so a beliefless-provenance edit fails loudly at the seam rather
 *     than quietly reaching the founder as knowledge.
 *   · Nothing here scores anything. There is no "leverage", no "confidence %",
 *     no "priority score" out of a model. Every ordering term below is a fact
 *     with a row behind it, and where the rows do not decide, the answer is
 *     UNKNOWN.
 *   · It never decomposes a novel objective into invented sub-steps. That is
 *     `planObjective`'s job and it refuses too, for the same reason.
 *   · Private reasoning is not a product surface. `decisionSummary()` is what a
 *     founder is shown: the decision, why, the evidence, and the uncertainty.
 *     The intermediate deliberation exists so it can be audited, not narrated.
 */
import { RECOVERY_POLICY, OBJECTIVE_TERMINAL, missionOutcome, planObjective } from "./super-agent.js";
import { DONE_WHEN_VERIFIER_NAMES } from "./done-when-vocabulary.js";
import { TERMINAL as TERMINAL_MISSION_STATES } from "./twin.js";

/** Everything this module emits is tagged, so a consumer can check it is talking to v1. */
export const COMPANY_BRAIN_SCHEMA = "sessiontwin.brain.v1";

/** The Brain's identity. One per workspace — a second would be a second direction. */
export const BRAIN_URI = "brain://company";

/* ── typed knowledge ───────────────────────────────────────────────────────── */

/**
 * THE THIRTEEN KINDS OF THING THE COMPANY CAN KNOW.
 *
 * The requirement this answers is "do NOT turn memory into a generic knowledge
 * dump". A dump is a pile of sentences; this is a pile of sentences each of
 * which declares what sort of claim it is making, so a reader can tell an
 * observation from a guess without having to parse English.
 */
export const KNOWLEDGE_KINDS = Object.freeze([
  "fact", "observation", "inference", "assumption", "uncertainty",
  "objective", "plan", "decision", "policy", "precedent",
  "result", "failure", "learning",
]);

/**
 * DERIVED, NEVER STORED. Each of these is already a row somewhere — a Mission, a
 * Verdict, an Objective, a Plan, an answered Approval — and this system's
 * standing rule is that a stored rollup drifts from the ledger it claims to
 * summarise (`Objective.json`, `Plan.json`, both say so in their own words).
 * So the Brain re-reads them every tick and keeps no copy.
 */
export const DERIVED_KINDS = Object.freeze([
  "fact", "observation", "inference", "objective", "plan", "decision",
  "precedent", "result",
]);

/**
 * PERSISTED, because nothing in this system holds them and losing them would
 * mean the company cannot learn:
 *
 *   assumption  — something believed without evidence. Written down precisely so
 *                 it can be attacked later, and so reality can contradict it.
 *   uncertainty — a named unknown. An unknown nobody named is an unknown nobody
 *                 can resolve.
 *   policy      — a rule the company operates by that is not already code.
 *   failure     — a classified failure. The class, not the stack trace.
 *   learning    — what changed as a result, one row at a time.
 */
export const PERSISTED_KINDS = Object.freeze([
  "assumption", "uncertainty", "policy", "failure", "learning",
]);

/**
 * How strongly a belief is held, as a WORD rather than a number.
 *
 * A percentage here would be the fabrication §38 names: there is no measurement
 * behind "72% confident", and the founder would reasonably read it as one. Three
 * words, each with a testable definition:
 *
 *   evidenced — at least one row in this workspace says so.
 *   asserted  — somebody (the founder, or the Brain) stated it without evidence.
 *   contradicted — a row now says the opposite. The belief survives, marked, so
 *                  the company can see what it got wrong.
 */
export const BELIEF_STANDING = Object.freeze(["evidenced", "asserted", "contradicted"]);

/**
 * WHERE A BELIEF CAME FROM — the field that stops two counts of "policy" from
 * looking like one number.
 *
 * Measured in production on 2026-08-11, one payload said `"policies": []` and,
 * in the same response, `brain.knowledge.policy: 1`. Both were correct. The
 * Policies screen counts `Policy` ROWS the founder wrote, of which there were
 * none; the Brain counted typed beliefs of KIND `policy`, of which there was
 * exactly one — `RECOVERY_POLICY`, a constant in `super-agent.js` that is a rule
 * this company genuinely operates by and that no founder ever typed. Two numbers
 * with the same name and different meanings, which is the defect whichever
 * number is right.
 *
 *   live_rows  — derived from a row in the snapshot this model was handed. Not
 *                stored anywhere; re-read every tick (see DERIVED_KINDS).
 *   belief_row — a persisted `Belief` row for this workspace.
 *   builtin    — a rule or fact that is CODE, not data. It is true of every
 *                workspace, it is in no table, and counting it beside rows the
 *                founder can edit is how the two screens disagreed.
 *
 * `null` means the origin was never stated, and it is reported as unknown rather
 * than folded into the largest bucket (§38).
 */
export const BELIEF_ORIGINS = Object.freeze(["live_rows", "belief_row", "builtin"]);

/**
 * Build one belief. Refuses — loudly — to build one with no citation.
 *
 * This throws rather than returning null on purpose. A dropped belief is
 * invisible; a thrown one fails the test that added the uncited call. Everything
 * in this file passes citations, so the only thing this can catch is a future
 * edit that forgot to, which is exactly the edit that would turn this layer into
 * a generator of plausible sentences.
 */
export function belief(kind, statement, citations, opts = {}) {
  if (!KNOWLEDGE_KINDS.includes(kind)) {
    throw new TypeError(`company-brain: unknown knowledge kind "${kind}"`);
  }
  const cites = Array.isArray(citations) ? citations.filter(Boolean) : [];
  if (!cites.length) {
    throw new TypeError(
      `company-brain: a ${kind} with no citation is not knowledge — "${String(statement).slice(0, 80)}"`,
    );
  }
  const standing = BELIEF_STANDING.includes(opts.standing) ? opts.standing : "evidenced";
  return {
    kind,
    statement: String(statement || "").trim().slice(0, 600),
    standing,
    /* Unrecognised origins become `null`, not a default bucket. A belief that
     * cannot say where it came from must not be able to pass itself off as one
     * read out of a row. */
    origin: BELIEF_ORIGINS.includes(opts.origin) ? opts.origin : null,
    citations: cites,
    /* WHEN it was observed, and WHETHER it is still valid. The requirement is
     * that the system can say "whether it is still valid" and "whether reality
     * has contradicted it" — neither is answerable without these two. */
    observed_at: opts.observed_at || null,
    valid: opts.valid !== false,
    contradicted_by: opts.contradicted_by || null,
  };
}

/* ── the decision vocabulary ───────────────────────────────────────────────── */

/**
 * WHAT THE BRAIN MAY DECIDE. Five values, and four of them are not acting.
 *
 * The asymmetry is the point. A management layer whose only verb is "delegate"
 * will delegate on every tick, because a tick is a reason to run and never a
 * reason to stop. Each non-acting value below names a DIFFERENT cause, because
 * they want different responses from the founder and collapsing them into one
 * "blocked" would tell their nothing:
 *
 *   no_action_required     — the company is fine. Nothing is owed. This is a
 *                            successful outcome of a tick, not a null result.
 *   insufficient_evidence  — acting now would be guessing. Say what is missing.
 *   wait_external          — the block is outside the company; acting cannot
 *                            move it, and retrying would only spend money.
 *   founder_judgment       — a human genuinely has to decide this. Not "the
 *                            agent stopped, please restart" — that class is the
 *                            OS's to recover, never the founder's to absorb.
 */
export const BRAIN_DECISIONS = Object.freeze({
  PROCEED: "proceed",
  NO_ACTION: "no_action_required",
  INSUFFICIENT_EVIDENCE: "insufficient_evidence",
  WAIT_EXTERNAL: "wait_external_dependency",
  FOUNDER_JUDGMENT: "founder_judgment_required",
});

export const BRAIN_DECISION_VALUES = Object.freeze(Object.values(BRAIN_DECISIONS));

/** The decisions that hand work onward. Exactly one. */
export const ACTING_DECISIONS = Object.freeze([BRAIN_DECISIONS.PROCEED]);

/**
 * WHAT THE BRAIN'S DECISION IS ALLOWED TO DO TO AN OBJECTIVE — and it is one
 * thing: change where it sits in the queue.
 *
 * THIS IS NOT THE DESIGN THIS LAYER STARTED WITH, and the correction is worth
 * recording because it is the whole difference between adding a layer and
 * building a parallel one.
 *
 * The first version returned an ADMISSION LIST and the Super Agent managed only
 * what the Brain admitted. It was caught by `test/harness/super-agent-run.js`,
 * on a case no unit test would have reached: an objective failing its second
 * attempt. The manager's response to that is to escalate `recovery_exhausted` —
 * raising a real `Approval` with `approve` / `deny`, the only row the founder
 * can actually answer, and the only path back to a fresh recovery budget. The
 * Brain classified the same failure as `wrong_strategy` and withheld the
 * objective, so the manager never ran, the Approval was never created, and the
 * founder was left with a block the user could look at and not act on. The Brain had
 * replaced an answerable question with an unanswerable one.
 *
 * The general lesson: EVERY REFUSAL THE MANAGER NEEDS, IT ALREADY PERFORMS.
 * No target, no plan, no machine, nobody staffed, recovery spent, a claim with
 * no verdict — `decideNext` checks all of them, blocks, and asks. A second
 * refusal upstream cannot make the company safer; it can only take away the
 * question the first one asked.
 *
 * So the Brain orders and it records. Under the per-tick cap that ordering is
 * real authority — scarce capacity and scarce billed runs go where the evidence
 * points — and it is authority that cannot strand anything, because the worst it
 * can do to an objective is make it wait one tick.
 */
export const BRAIN_RANK = Object.freeze({
  /* First, and it is not a reward. A blocked objective's tick creates no
   * mission: it re-reads state, APPLIES THE FOUNDER'S ANSWER, and re-escalates
   * idempotently. It is the cheapest thing in the queue and the only thing that
   * turns a decision the user made into an effect. */
  APPLIES_A_DECISION: 0,
  /* Then the work. Judgeable, staffed, runnable, and not repeating a strategy
   * that has already spent its budget. */
  RUNNABLE: 1,
  /* Last: the ones the Brain would not spend on. Under the cap this is a
   * deferral with teeth; over it, it is an ordering with none, and the tick
   * reports which it was rather than implying the stronger one. */
  DEFERRED: 2,
});

/* ── the failure taxonomy ──────────────────────────────────────────────────── */

/**
 * WHY SOMETHING FAILED — seven classes, and the response differs for every one.
 *
 * The requirement is "do not blindly retry failed work", and blind retry is what
 * a system does when it has exactly one word for failure. Each class below
 * carries `retry_is_safe`: whether running the SAME work the SAME way could
 * plausibly produce a different result. Where it is false, a retry is not
 * recovery — it is the same money spent twice to learn the same thing.
 */
export const FAILURE_CLASSES = Object.freeze({
  TEMPORARY: "temporary",
  WRONG_STRATEGY: "wrong_strategy",
  MISSING_CAPABILITY: "missing_capability",
  MISSING_INFORMATION: "missing_information",
  POLICY_RESTRICTION: "policy_restriction",
  EXTERNAL_DEPENDENCY: "external_dependency",
  HUMAN_JUDGMENT: "human_judgment",
});

export const FAILURE_CLASS_VALUES = Object.freeze(Object.values(FAILURE_CLASSES));

/**
 * What each class means and what it implies. `retry_is_safe` is the load-bearing
 * field; `owner` says which layer is supposed to resolve it, and the OS owning
 * something is the whole reason the founder is not asked about it.
 */
export const FAILURE_CLASS_POLICY = Object.freeze({
  [FAILURE_CLASSES.TEMPORARY]: Object.freeze({
    retry_is_safe: true,
    owner: "os",
    meaning: "The work was sound and the run was not. A timeout, a flake, a machine that was busy. "
      + "Running it again is genuine recovery, and the recovery budget bounds it.",
  }),
  [FAILURE_CLASSES.WRONG_STRATEGY]: Object.freeze({
    retry_is_safe: false,
    owner: "brain",
    meaning: "The same approach has now failed its whole recovery budget. Repeating it is not "
      + "recovery, it is the same spend for the same result. The plan has to change, and only "
      + "evidence — not another attempt — can change it.",
  }),
  [FAILURE_CLASSES.MISSING_CAPABILITY]: Object.freeze({
    retry_is_safe: false,
    owner: "founder",
    meaning: "Nobody in this company can do this. No hired employee matches, or no machine is "
      + "linked. Retrying cannot hire anyone.",
  }),
  [FAILURE_CLASSES.MISSING_INFORMATION]: Object.freeze({
    retry_is_safe: false,
    owner: "founder",
    meaning: "The work cannot be judged or started because something nobody has stated is missing "
      + "— most often what success would mean. A guess here is worse than a question.",
  }),
  [FAILURE_CLASSES.POLICY_RESTRICTION]: Object.freeze({
    retry_is_safe: false,
    owner: "founder",
    meaning: "The runtime refused the effect. That refusal is the system working. Retrying the "
      + "same effect will be refused identically; the policy is the thing that must change, and "
      + "only a human changes policy.",
  }),
  [FAILURE_CLASSES.EXTERNAL_DEPENDENCY]: Object.freeze({
    retry_is_safe: false,
    owner: "os",
    meaning: "Something outside the company has to move first — a machine that vanished mid-flight "
      + "and may still hold a worktree, a service that is down. Re-running risks duplicating real "
      + "effects on the world, which §19 forbids more strongly than it dislikes waiting.",
  }),
  [FAILURE_CLASSES.HUMAN_JUDGMENT]: Object.freeze({
    retry_is_safe: false,
    owner: "founder",
    meaning: "There is a decision here that no amount of evidence settles, because it is about "
      + "what this company wants. That is the founder's, and it is the only kind of thing that "
      + "should ever reach them.",
  }),
});

/**
 * The manager's own vocabulary, mapped to the taxonomy.
 *
 * READ, NEVER RE-DERIVED. `super-agent.js` already decided what a block means
 * and the founder's judgment queue already shows it under that name
 * (`OBJECTIVE_BLOCK_TITLES`). A second opinion here would put two words on one
 * situation and the founder would be shown whichever one loaded first.
 */
export const BLOCK_REASON_CLASS = Object.freeze({
  not_staffed: FAILURE_CLASSES.MISSING_CAPABILITY,
  no_target: FAILURE_CLASSES.MISSING_INFORMATION,
  no_plan: FAILURE_CLASSES.MISSING_INFORMATION,
  done_when_unrecognised: FAILURE_CLASSES.MISSING_INFORMATION,
  plan_missing: FAILURE_CLASSES.MISSING_INFORMATION,
  workspace_missing: FAILURE_CLASSES.EXTERNAL_DEPENDENCY,
  unverified_close: FAILURE_CLASSES.HUMAN_JUDGMENT,
  worker_decision: FAILURE_CLASSES.HUMAN_JUDGMENT,
  lease_expired: FAILURE_CLASSES.EXTERNAL_DEPENDENCY,
  recovery_exhausted: FAILURE_CLASSES.WRONG_STRATEGY,
  delegation_refused: FAILURE_CLASSES.POLICY_RESTRICTION,
  billing: FAILURE_CLASSES.POLICY_RESTRICTION,
  answer_not_understood: FAILURE_CLASSES.HUMAN_JUDGMENT,
  awaiting_founder: FAILURE_CLASSES.HUMAN_JUDGMENT,
  stalled: FAILURE_CLASSES.WRONG_STRATEGY,
});

/**
 * Classify one failure, from rows.
 *
 * @param {object} opts
 * @param {string|null} [opts.blockedReason] the Super Agent's own token
 * @param {object|null} [opts.missionView]   {mission, verdict, steps}
 * @param {number} [opts.attempts]           attempts already spent on the step
 * @returns {{class:string, retry_is_safe:boolean, owner:string, why:string,
 *            citations:object[], unknown:boolean}}
 */
export function classifyFailure({ blockedReason = null, missionView = null, attempts = 0 } = {}) {
  const citations = [];

  /* The manager's token wins when there is one: it is what the founder's queue
   * is already showing, and it was decided with more context than this has. */
  const token = String(blockedReason || "").trim();
  if (token && BLOCK_REASON_CLASS[token]) {
    const klass = BLOCK_REASON_CLASS[token];
    return {
      class: klass,
      retry_is_safe: FAILURE_CLASS_POLICY[klass].retry_is_safe,
      owner: FAILURE_CLASS_POLICY[klass].owner,
      why: `The Super Agent blocked on "${token}". ${FAILURE_CLASS_POLICY[klass].meaning}`,
      citations: [{ type: "blocked_reason", id: token }],
      unknown: false,
    };
  }

  if (missionView?.mission?.id) {
    citations.push({ type: "mission", id: missionView.mission.id });
    const outcome = missionOutcome(missionView);
    if (outcome.state === "FAILED") {
      /* A verdict that FAILED once is a failed run; a step that has spent its
       * whole recovery budget failing is a failed strategy. The number that
       * separates them is the manager's own cap, read rather than restated —
       * two different answers to "how many tries is enough" would mean the Brain
       * and the manager disagree about when to stop. */
      const spent = Number(attempts) || 0;
      const klass = spent >= RECOVERY_POLICY.max_attempts_per_step
        ? FAILURE_CLASSES.WRONG_STRATEGY
        : FAILURE_CLASSES.TEMPORARY;
      if (missionView.verdict?.id) citations.push({ type: "verdict", id: missionView.verdict.id });
      return {
        class: klass,
        retry_is_safe: FAILURE_CLASS_POLICY[klass].retry_is_safe,
        owner: FAILURE_CLASS_POLICY[klass].owner,
        why: `${outcome.why} Attempts spent: ${spent} of ${RECOVERY_POLICY.max_attempts_per_step}. `
          + FAILURE_CLASS_POLICY[klass].meaning,
        citations,
        unknown: false,
      };
    }
    if (outcome.state === "UNVERIFIED") {
      const klass = FAILURE_CLASSES.HUMAN_JUDGMENT;
      return {
        class: klass,
        retry_is_safe: false,
        owner: FAILURE_CLASS_POLICY[klass].owner,
        why: `${outcome.why} ${FAILURE_CLASS_POLICY[klass].meaning}`,
        citations,
        unknown: false,
      };
    }
  }

  /* UNKNOWN is a real answer and it is said as one. Guessing a class would send
   * the wrong response — most dangerously, guessing `temporary` would authorise
   * a retry of work that must never be retried. */
  return {
    class: null,
    retry_is_safe: false,
    owner: "brain",
    why: token
      ? `No class is defined for "${token}". Unknown means unknown; nothing is retried on a guess.`
      : "Nothing failed that this could read, or nothing readable said why.",
    citations,
    unknown: true,
  };
}

/* ── the company model ─────────────────────────────────────────────────────── */

/**
 * WHAT IS HAPPENING IN THE COMPANY, as typed knowledge with provenance.
 *
 * Every belief this returns is read out of a row that already exists. There is
 * no summarisation step and no model call: the "continuously updated model of
 * the company" the Brain reasons over is the same single snapshot the founder's
 * dashboard loads, re-read on every tick and re-typed here. That is deliberate —
 * a separately-maintained world model is a second truth about the company, and
 * it would be wrong exactly when it mattered.
 *
 * `persisted` are the Belief rows: assumptions, uncertainties, policies,
 * failures, learnings. They are carried through unchanged except that each is
 * checked against present reality, so a belief the company has since disproved
 * arrives marked `contradicted` rather than quietly still true.
 *
 * @param {object} opts
 * @param {object} opts.snapshot  buildOSSnapshot() output
 * @param {object} [opts.workspace] the live Workspace row (for capability facts)
 * @param {object[]} [opts.persisted] Belief rows for this workspace
 * @param {object[]} [opts.approvals] raw Approval rows, for precedent + attention
 * @param {number} [opts.now]
 */
export function readCompanyModel({
  snapshot,
  workspace = null,
  persisted = [],
  approvals = [],
  repositories = [],
  policies = [],
  now = Date.now(),
} = {}) {
  const at = new Date(now).toISOString();
  const beliefs = [];
  const objectives = snapshot?.objectives || [];
  const agents = snapshot?.agents || [];
  const environments = snapshot?.environments || [];
  const missions = snapshot?.missions || [];
  const judgment = snapshot?.judgment?.items || [];
  const repos = (repositories?.length ? repositories : snapshot?.repositories) || [];

  /* ── identity and capability: what this company IS and CAN DO ───────────── */

  if (workspace?.id) {
    beliefs.push(belief("fact",
      `This company is workspace ${workspace.id}${workspace.name ? ` ("${workspace.name}")` : ""}, owned by ${workspace.owner_email || "an unnamed owner"}.`,
      [{ type: "workspace", id: workspace.id }],
      { observed_at: at }));

    /* The single most consequential capability fact in the system: without a
     * linked machine NOTHING this company decides can ever be executed, because
     * no worker can claim a mission. A Brain that reasons about strategy while
     * this is false is reasoning about a company that cannot act. */
    beliefs.push(belief(
      workspace.cli_token_hash ? "fact" : "fact",
      workspace.cli_token_hash
        ? "A machine is linked to this workspace, so a mission created here can be claimed and run."
        : "NO machine is linked to this workspace. Nothing this company decides can be executed until one is: "
          + "every mission created would sit unclaimed.",
      [{ type: "workspace", id: workspace.id, field: "cli_token_hash" }],
      { observed_at: at }));
  }

  /* Registered repositories — observed stack only. Unknown stays unknown. */
  if (repos.length) {
    for (const r of repos.slice(0, 8)) {
      if (!r?.full_name) continue;
      const bits = [
        r.language ? `language ${r.language}` : null,
        r.framework ? `framework ${r.framework}` : null,
        r.package_manager ? r.package_manager : null,
        r.has_tests === true ? "tests observed" : r.has_tests === false ? "no tests observed" : null,
      ].filter(Boolean);
      beliefs.push(belief("fact",
        bits.length
          ? `Registered repository ${r.full_name}: ${bits.join(", ")}.`
          : `Registered repository ${r.full_name}; stack facts are unknown.`,
        [{ type: "repository", id: r.id || r.full_name }],
        { observed_at: at }));
    }
  } else if (workspace?.id) {
    beliefs.push(belief("fact",
      "No repository is registered — engineering missions have no known codebase to bind to.",
      [{ type: "repository_roster", id: "empty" }],
      { observed_at: at }));
  }

  const machineEmployees = agents.filter((a) => String(a?.executor_uri || "").startsWith("cli://"));
  beliefs.push(belief("fact",
    machineEmployees.length
      ? `${machineEmployees.length} AI Employee(s) are hired and hold a cli:// tool: ${machineEmployees.map((a) => a.display_name || a.id).slice(0, 8).join(", ")}.`
      : "NOT STAFFED: no hired AI Employee holds a cli:// tool, so no plan step can be delegated to anyone.",
    machineEmployees.length
      ? machineEmployees.slice(0, 8).map((a) => ({ type: "agent", id: a.id }))
      : [{ type: "agent_roster", id: "empty", count: agents.length }],
    { observed_at: at }));

  const online = environments.filter((e) => e?.status === "online");
  beliefs.push(belief("observation",
    online.length
      ? `${online.length} of ${environments.length} Execution Worker(s) are online.`
      : environments.length
        ? `All ${environments.length} Execution Worker(s) are offline or stale. Work will be created and not claimed.`
        : "No Execution Worker is registered.",
    environments.length
      ? environments.slice(0, 8).map((e) => ({ type: "environment", id: e.id }))
      : [{ type: "environment_roster", id: "empty", count: 0 }],
    { observed_at: at }));

  /* ── direction: the outcomes this company is pursuing ───────────────────── */

  const open = objectives.filter((o) => o?.id && !OBJECTIVE_TERMINAL.includes(o.status));
  const blocked = open.filter((o) => o.status === "blocked");
  const achieved = objectives.filter((o) => o?.status === "achieved");

  beliefs.push(belief("objective",
    open.length
      ? `${open.length} objective(s) are open; ${blocked.length} are blocked.`
      : "This company has no open objective. It has capacity and no stated outcome to spend it on.",
    open.length
      ? open.slice(0, 12).map((o) => ({ type: "objective", id: o.id }))
      : [{ type: "objective_roster", id: "empty", count: objectives.length }],
    { observed_at: at }));

  for (const o of blocked.slice(0, 12)) {
    const klass = classifyFailure({ blockedReason: o.blocked_reason });
    beliefs.push(belief("failure",
      `Objective "${truncate(o.statement, 100)}" is blocked on ${o.blocked_reason || "an unnamed reason"}`
        + (klass.class ? ` — classified ${klass.class}, retry ${klass.retry_is_safe ? "is" : "is NOT"} safe.` : " — class UNKNOWN."),
      [{ type: "objective", id: o.id }, ...klass.citations],
      { observed_at: at }));
  }

  /* An objective with no target is not a small defect. It is an outcome nothing
   * can judge, and it is the shape a DIRECTION arrives in ("grow the company").
   * Naming it as an uncertainty rather than a failure is the honest word: the
   * founder did not do anything wrong, the company simply does not yet know what
   * the user means. */
  for (const o of open.filter((x) => !String(x.target || "").trim()).slice(0, 12)) {
    beliefs.push(belief("uncertainty",
      `What "${truncate(o.statement, 100)}" would mean if it succeeded is not stated anywhere. `
        + "Nothing can judge it, so nothing should be spent on it yet.",
      [{ type: "objective", id: o.id, field: "target" }],
      { observed_at: at }));
  }

  /* ── results: what has actually been proven ─────────────────────────────── */

  for (const o of achieved.slice(0, 8)) {
    const verdicts = (o.evidence || []).filter((e) => e?.type === "verdict" && e.id);
    if (!verdicts.length) continue;
    beliefs.push(belief("result",
      /* Not "independently verified": a base44 Verdict may be the worker's own
       * machine reporting (`verifier: "cli://local"`), and the evidence entry
       * cited here carries the id alone (audit v2 F4). */
      `"${truncate(o.statement, 100)}" was achieved, citing ${verdicts.length} Verdict${verdicts.length === 1 ? "" : "s"}.`,
      verdicts.map((e) => ({ type: "verdict", id: e.id, mission_id: e.mission_id || null })),
      { observed_at: at }));
  }

  const verifiers = provenVerifiers(objectives);
  if (verifiers.length) {
    beliefs.push(belief("inference",
      `This company has already passed ${verifiers.length} distinct verifier(s): ${verifiers.map((v) => v.verifier).join(", ")}. `
        + "A new outcome measured by one of these can be judged; one measured by anything else cannot yet.",
      verifiers.flatMap((v) => v.citations),
      { observed_at: at }));
  }

  /* ── what the founder is being asked to absorb ──────────────────────────── */

  if (judgment.length) {
    beliefs.push(belief("observation",
      `${judgment.length} item(s) are in the founder's judgment queue right now.`,
      judgment.slice(0, 12).map((i) => ({ type: "judgment_item", id: i.id })),
      { observed_at: at }));
  }

  /* ── precedent: how this founder decides ────────────────────────────────── */

  for (const m of (snapshot?.memory || []).filter((x) => x?.confident).slice(0, 6)) {
    beliefs.push(belief("precedent",
      `${m.title}${m.description ? ` — ${m.description}` : ""}`,
      (m.citations || []).length ? m.citations : [{ type: "organization_memory", id: m.type || "memory" }],
      { observed_at: at }));
  }

  /* ── policy: the rules the company already operates by ──────────────────── */

  /* CODE, not data. True of every workspace, editable by nobody, in no table —
   * so it is marked `builtin` and never added to a count of the founder's rules. */
  beliefs.push(belief("policy",
    `Recovery: ${RECOVERY_POLICY.max_attempts_per_step} attempt(s) per step, `
      + `${RECOVERY_POLICY.max_reassignments_per_step} reassignment(s), `
      + `${RECOVERY_POLICY.unclaimed_grace_minutes} minute grace before a mission counts as unclaimed. Then a human.`,
    [{ type: "policy", id: "RECOVERY_POLICY", source: "super-agent.js" }],
    { observed_at: at, origin: "builtin" }));

  /* THE FOUNDER'S OWN RULES, which this function did not read until now.
   *
   * `brain.knowledge.policy` was pinned at 1 for every workspace forever: the
   * constant above was the only `policy` belief, and no `Policy` row could ever
   * change the number. A workspace with three founder-written rules on the
   * Policies screen still reported `policy: 1` — measured, before this line
   * existed. The Brain was not disagreeing with the Policies screen, it was
   * blind to it, and "blind" and "disagrees" print the same digit.
   *
   * `super-agent-tick.js` already reads these rows before it delegates. Reading
   * them here is what makes the Brain's account of the company and the account
   * the tick acts on the same account.
   *
   * RETIRED RULES ARE NOT COUNTED. A retired rule is history: it governs
   * nothing, and folding it in would make the Brain claim the company operates
   * by a rule it withdrew. `knowledge_counted.policy` states the active and the
   * total separately, so this narrowing is visible rather than assumed. */
  const policyRows = (policies?.length ? policies : snapshot?.policies) || [];
  const activePolicies = policyRows.filter((p) => p?.id && (p.status || "active") === "active");
  for (const p of activePolicies.slice(0, 24)) {
    beliefs.push(belief("policy",
      p.description || p.note || `A founder rule of kind ${p.kind || "unknown"} is in force.`,
      [{ type: "policy", id: p.id, kind: p.kind || null }],
      { observed_at: p.created_date || at, origin: "live_rows" }));
  }

  /* ── persisted beliefs, re-checked against present reality ──────────────── */

  const carried = [];
  for (const row of persisted || []) {
    if (!row?.id || !KNOWLEDGE_KINDS.includes(row.kind)) continue;
    const cites = Array.isArray(row.citations) && row.citations.length
      ? row.citations
      : [{ type: "belief", id: row.id }];
    carried.push(belief(row.kind, row.statement, cites, {
      standing: row.standing,
      observed_at: row.observed_at || row.created_date || null,
      valid: row.valid !== false,
      contradicted_by: row.contradicted_by || null,
      origin: "belief_row",
    }));
  }

  /* Every belief pushed above is read out of a row in the snapshot this function
   * was handed, EXCEPT the ones that declare otherwise — today that is
   * `RECOVERY_POLICY`, which is a constant. Filling the rest in here rather than
   * at fourteen push sites keeps one statement of the rule instead of fourteen
   * that can drift apart.
   *
   * A future belief built from another code constant would be silently counted
   * as a row by this line, which is the drift this whole file exists to stop —
   * so `test/a-count-says-what-it-counted.test.js` asserts that any belief
   * citing a `source` file carries `origin: "builtin"`, and fails the edit that
   * forgets. */
  const all = [
    ...beliefs.map((b) => (b.origin ? b : { ...b, origin: "live_rows" })),
    ...carried,
  ];
  return {
    schema: COMPANY_BRAIN_SCHEMA,
    at,
    beliefs: all,
    /* Indexes the callers below actually use. Every one of them is a filter over
     * `beliefs`, kept here so five call sites do not each write their own. */
    by_kind: Object.fromEntries(
      KNOWLEDGE_KINDS.map((k) => [k, all.filter((b) => b.kind === k)]),
    ),
    /* The raw rows, carried so a deliberation can cite them without re-loading. */
    rows: {
      workspace: workspace || null,
      objectives,
      open_objectives: open,
      blocked_objectives: blocked,
      achieved_objectives: achieved,
      agents,
      machine_employees: machineEmployees,
      environments,
      missions,
      judgment,
      approvals: approvals || [],
      proven_verifiers: verifiers,
      /* Carried so a caller reconciling `knowledge.policy` against the Policies
       * screen reads the same rows that screen renders, rather than a second
       * query that could return a different set. */
      policies: policyRows,
      active_policies: activePolicies,
    },
  };
}

/**
 * WHAT CHANGED, without keeping a copy of yesterday.
 *
 * The snapshot is already windowed (`windowHours`), so "what changed" is a
 * question the rows can answer on their own: what closed, what opened, what
 * entered the queue inside that window. Storing a previous model to diff against
 * would be a second truth about the company that goes stale between ticks — and
 * would be wrong in exactly the way that matters, since the reason to ask is
 * usually that something moved unexpectedly.
 *
 * `since` is optional. Without it the answer is UNKNOWN rather than "nothing
 * changed": absence of a comparison point is not evidence of stability.
 */
export function whatChanged({ model, since = null } = {}) {
  const rows = model?.rows || {};
  if (!since) {
    return {
      known: false,
      since: null,
      changes: [],
      why: "No comparison point was given, so nothing can be said to have changed. "
        + "That is not the same as nothing having changed.",
    };
  }
  const floor = Date.parse(since);
  if (Number.isNaN(floor)) {
    return { known: false, since, changes: [], why: `"${since}" is not a readable timestamp.` };
  }

  const changes = [];
  const after = (t) => t && Date.parse(t) > floor;

  for (const o of rows.objectives || []) {
    if (after(o.closed_at)) {
      changes.push({
        kind: "objective_closed",
        detail: `"${truncate(o.statement, 80)}" → ${o.status}`,
        at: o.closed_at,
        citations: [{ type: "objective", id: o.id }],
      });
    } else if (after(o.created_date)) {
      changes.push({
        kind: "objective_opened",
        detail: `"${truncate(o.statement, 80)}"`,
        at: o.created_date,
        citations: [{ type: "objective", id: o.id }],
      });
    }
  }

  for (const m of rows.missions || []) {
    if (!after(m.closed_at)) continue;
    changes.push({
      kind: "mission_closed",
      detail: `${truncate(m.title || m.goal, 80)} → ${m.status}`,
      at: m.closed_at,
      citations: [{ type: "mission", id: m.mission_id || m.id }],
    });
  }

  changes.sort((a, b) => Date.parse(a.at || 0) - Date.parse(b.at || 0));
  return {
    known: true,
    since,
    changes,
    why: changes.length
      ? `${changes.length} change(s) since ${since}, read from rows rather than from a stored diff.`
      : `Nothing in the loaded window changed since ${since}.`,
  };
}

/* ── the bottleneck ────────────────────────────────────────────────────────── */

/**
 * THE ORDER IN WHICH BOTTLENECKS OUTRANK EACH OTHER, and why it is fixed.
 *
 * Two ticks over the same company must name the same bottleneck, or the founder
 * is told a different thing every five minutes about a company that did not
 * change. So this is a declared order, not a score: the first candidate whose
 * evidence exists wins, and ties cannot happen because there are no ties in a
 * list. The order runs from "nothing can execute at all" downward, because a
 * company that cannot execute has no other bottleneck worth naming.
 */
export const BOTTLENECK_ORDER = Object.freeze([
  "no_execution_capacity",
  "not_staffed",
  "no_direction",
  "founder_attention",
  "unverified_work",
  "recovery_exhausted",
]);

export const BOTTLENECK_MEANING = Object.freeze({
  no_execution_capacity: "No machine is linked, so nothing this company decides can be executed.",
  not_staffed: "No AI Employee holds a tool that a plan step could be delegated to.",
  no_direction: "The company can execute and has no stated outcome to execute on.",
  founder_attention: "Work is stopped waiting on decisions only the founder can make.",
  unverified_work: "Work is claiming to be done without independent verification.",
  recovery_exhausted: "An approach has spent its whole recovery budget and is being asked to try again.",
});

/**
 * What is actually limiting this company right now — or UNKNOWN.
 *
 * Every candidate is a COUNT OF ROWS, never a judgment. If no candidate has
 * rows, the answer is that nothing in the loaded state names a bottleneck, which
 * is different from "there isn't one" and is said differently.
 */
export function identifyBottleneck(model) {
  const rows = model?.rows || {};
  const found = new Map();

  const ws = rows.workspace;
  if (ws && !ws.cli_token_hash) {
    found.set("no_execution_capacity", [{ type: "workspace", id: ws.id, field: "cli_token_hash" }]);
  }

  if (!(rows.machine_employees || []).length) {
    found.set("not_staffed", [{ type: "agent_roster", id: "empty", count: (rows.agents || []).length }]);
  }

  if (!(rows.open_objectives || []).length) {
    found.set("no_direction", [{ type: "objective_roster", id: "open", count: 0 }]);
  }

  const founderBlocked = (rows.judgment || []).filter((i) => i?.kind === "approval" || i?.kind === "objective");
  if (founderBlocked.length) {
    found.set("founder_attention", founderBlocked.slice(0, 12).map((i) => ({ type: "judgment_item", id: i.id })));
  }

  const unverified = (rows.blocked_objectives || []).filter((o) => o.blocked_reason === "unverified_close");
  if (unverified.length) {
    found.set("unverified_work", unverified.map((o) => ({ type: "objective", id: o.id })));
  }

  const exhausted = (rows.blocked_objectives || []).filter((o) => o.blocked_reason === "recovery_exhausted");
  if (exhausted.length) {
    found.set("recovery_exhausted", exhausted.map((o) => ({ type: "objective", id: o.id })));
  }

  for (const name of BOTTLENECK_ORDER) {
    if (!found.has(name)) continue;
    const citations = found.get(name);
    return {
      known: true,
      bottleneck: name,
      why: BOTTLENECK_MEANING[name],
      citations,
      /* Every candidate that also has evidence, so the founder is not shown one
       * cause as if it were the only one. Ordered, not scored. */
      also: BOTTLENECK_ORDER.filter((n) => n !== name && found.has(n)),
    };
  }

  return {
    known: false,
    bottleneck: null,
    why: "Nothing in the loaded state names a limiting factor. That is not proof there is none — "
      + "it means no row this Brain reads says what it is.",
    citations: [],
    also: [],
  };
}

/* ── the metric ────────────────────────────────────────────────────────────── */

/**
 * FOUNDER ATTENTION REQUIRED PER SUCCESSFUL OBJECTIVE.
 *
 * The one number this whole layer is judged by: as the company grows, this must
 * fall. If adding employees makes the founder answer more questions, the
 * architecture is failing and this is where that shows.
 *
 * It is a RATIO OF ROWS — human-answered approvals over objectives at status
 * `achieved` — and it refuses to exist when the denominator is zero. The
 * denominator never reads a Verdict, so `why` says "achieved", never
 * "independently verified" (audit v2 F4). A company
 * that has achieved nothing has no attention-per-success to report, and printing
 * `0` or `∞` there would be the fabricated metric §38 names. `known: false` with
 * both counts stated is the honest form.
 */
/**
 * What `founder_decisions` counts, stated once so the two returns below cannot
 * describe it differently. It is Approval rows a HUMAN answered — not the
 * Brain's own decisions, which are Deliberation rows and are counted at
 * `brain.decisions_counted`.
 */
export const FOUNDER_DECISION_COUNTS = Object.freeze({
  founder_decisions: "Approval rows answered by a human",
  objectives_achieved: "Objective rows at status achieved",
  counts_not: "decisions the Brain made; those are counted at brain.decisions_counted",
});

export function founderAttentionMetric({ approvals = [], objectives = [] } = {}) {
  const answeredByHuman = (approvals || []).filter((a) => a?.answered && a.answered_by === "human");
  const achieved = (objectives || []).filter((o) => o?.status === "achieved");

  if (!achieved.length) {
    return {
      known: false,
      value: null,
      founder_decisions: answeredByHuman.length,
      objectives_achieved: 0,
      counts: FOUNDER_DECISION_COUNTS,
      why: `${answeredByHuman.length} founder decision(s) recorded and no objective has been achieved yet. `
        + "There is no attention-per-success to state, and stating one would be inventing it.",
      citations: answeredByHuman.slice(0, 8).map((a) => ({ type: "approval", id: a.id })),
    };
  }

  const value = answeredByHuman.length / achieved.length;
  return {
    known: true,
    value,
    founder_decisions: answeredByHuman.length,
    objectives_achieved: achieved.length,
    counts: FOUNDER_DECISION_COUNTS,
    why: `${answeredByHuman.length} founder decision(s) across ${achieved.length} achieved `
      + `objective(s) — ${value.toFixed(2)} decisions per successful outcome. Falling is the goal; `
      + "this is a count of rows, not an estimate.",
    citations: [
      ...achieved.slice(0, 8).map((o) => ({ type: "objective", id: o.id })),
      ...answeredByHuman.slice(0, 8).map((a) => ({ type: "approval", id: a.id })),
    ],
  };
}

/* ── deliberation ──────────────────────────────────────────────────────────── */

/**
 * REASON BEFORE CONSEQUENTIAL ACTION — the ten-part record, as data.
 *
 * The shape is fixed because a reasoning record with optional parts is a
 * reasoning record that omits the inconvenient ones. Every field below is
 * present on every deliberation, and where there is nothing to say the value is
 * an empty list rather than a missing key:
 *
 *   objective · context · constraints · evidence · unknowns · options ·
 *   plan · expected_outcome · verification · recovery
 *
 * IT IS NOT CHAIN OF THOUGHT and must never be shown as if it were. It is the
 * audit trail behind one decision, and `decisionSummary()` is the thing a human
 * reads. The distinction matters because narrated reasoning reads as insight
 * whether or not any occurred.
 *
 * @param {object} opts
 * @param {object} opts.objective  the Objective row under consideration
 * @param {object} opts.model      readCompanyModel() output
 * @param {object} [opts.planRow]  the Plan row, when one exists
 * @param {Record<string,object>} [opts.missionViews]
 * @param {number} [opts.now]
 * @returns {object} a deliberation, carrying exactly one BRAIN_DECISIONS value
 */
export function deliberate({
  objective,
  model,
  planRow = null,
  missionViews = {},
  now = Date.now(),
} = {}) {
  const at = new Date(now).toISOString();
  const rows = model?.rows || {};
  const bottleneck = identifyBottleneck(model);

  const record = {
    schema: COMPANY_BRAIN_SCHEMA,
    at,
    subject: { type: "objective", id: objective?.id || null },
    objective: String(objective?.statement || "").trim(),
    context: [],
    constraints: [],
    evidence: [],
    unknowns: [],
    options: [],
    plan: null,
    expected_outcome: null,
    verification: null,
    recovery: null,
    decision: null,
    why: null,
    challenges: [],
    citations: [],
  };

  const cite = (c) => { record.citations.push(c); return c; };

  /* ── context: what is true around this objective ────────────────────────── */

  if (bottleneck.known) {
    record.context.push(`Company bottleneck: ${bottleneck.bottleneck} — ${bottleneck.why}`);
    bottleneck.citations.forEach(cite);
  } else {
    record.unknowns.push("No row names the company's current limiting factor.");
  }

  const dept = objective?.department_id || null;
  const staffed = (rows.machine_employees || []).filter((a) => !dept || !a.department_id || a.department_id === dept);
  record.context.push(staffed.length
    ? `${staffed.length} employee(s) could take this: ${staffed.map((a) => a.display_name || a.id).slice(0, 6).join(", ")}.`
    : `No hired employee with a cli:// tool matches ${dept ? `department ${dept}` : "this objective"}.`);
  staffed.slice(0, 6).forEach((a) => cite({ type: "agent", id: a.id }));

  /* ── constraints: what the company is not allowed to do ─────────────────── */

  record.constraints.push(
    "The Brain may not execute. Every effect happens inside a governed worker session and is judged "
    + "by a verifier that did not write the code (§19).",
    `Recovery is bounded: ${RECOVERY_POLICY.max_attempts_per_step} attempt(s) and `
      + `${RECOVERY_POLICY.max_reassignments_per_step} reassignment(s) per step, then a human.`,
  );
  cite({ type: "policy", id: "RECOVERY_POLICY", source: "super-agent.js" });

  /* ── evidence: rows, not summaries ──────────────────────────────────────── */

  for (const b of (model?.by_kind?.result || []).slice(0, 6)) {
    record.evidence.push(b.statement);
    b.citations.forEach(cite);
  }
  if (planRow?.id) {
    const steps = Array.isArray(planRow.steps) ? planRow.steps : [];
    const verified = steps.filter((s) => s.status === "verified").length;
    /* Not "independent verification": `verified` is `missionOutcome`'s word for
     * a passing Verdict (cloud `verify` or the worker's own `cli://local`) or a
     * verified runtime snapshot (audit v2 F4). */
    record.evidence.push(`Plan ${planRow.id}: ${verified} of ${steps.length} step(s) closed on a passing Verdict or a verified runtime snapshot.`);
    cite({ type: "plan", id: planRow.id });
  }

  /* ── the checks, in the order that makes the cheapest refusal first ─────── */

  /* 1. Terminal. Nothing is owed, and saying "no action required" is the correct
   *    successful outcome of a tick, not a null result. */
  if (OBJECTIVE_TERMINAL.includes(objective?.status)) {
    return settle(BRAIN_DECISIONS.NO_ACTION,
      `This objective is already ${objective.status}. Nothing is owed and nothing will be spent.`);
  }

  /* 2. THE SUPER AGENT HAS ALREADY BLOCKED THIS, AND ITS BLOCK IS ITS OWN TO
   *    CLEAR. The Brain sends it to the FRONT of the queue.
   *
   *    This looks like the Brain declining to think, and it is the opposite. The
   *    manager's tick is the ONLY thing that reads an answered escalation
   *    (`applyAnsweredEscalation`) and the only thing that clears
   *    `escalation_approval_id`. Deprioritise a blocked objective and the
   *    founder's answer is applied late; withhold one — which an earlier version
   *    of this file did — and it is never applied at all. That is the failure
   *    §22 names, in its worst form: the user decides, and nothing happens.
   *
   *    It is also not a spend. A blocked objective's tick creates no mission. */
  const blockedByManager = objective?.status === "blocked" && objective.blocked_reason;
  if (blockedByManager) {
    const klass = classifyFailure({ blockedReason: objective.blocked_reason });
    record.evidence.push(`The Super Agent blocked this on "${objective.blocked_reason}"`
      + (klass.class ? `, classified ${klass.class}.` : "."));
    klass.citations.forEach(cite);
    return settle(BRAIN_DECISIONS.PROCEED,
      `The Super Agent has already blocked this on "${objective.blocked_reason}" and the founder is `
      + "reading its words in their queue. Its own tick is the only thing that applies their answer, so "
      + "this goes first: nothing is spent, and a decision the user has already made takes effect now.");
  }

  /* 3. Nothing can execute. Handing this to the manager would create a mission
   *    nobody can claim, which looks like work in flight for thirty minutes and
   *    then arrives in the founder's queue as a stuck worker — a failure the
   *    company paid for and learned nothing from. */
  if (rows.workspace && !rows.workspace.cli_token_hash) {
    cite({ type: "workspace", id: rows.workspace.id, field: "cli_token_hash" });
    record.recovery = "Link a machine (`morning link` + `morning watch`); every withheld objective then resumes on the next tick.";
    return settle(BRAIN_DECISIONS.WAIT_EXTERNAL,
      "No machine is linked to this workspace, so a mission created for this objective could never be "
      + "claimed. Creating it anyway would spend the founder's attention on a stuck worker instead of "
      + "on the missing machine.");
  }

  /* 4. Nothing can judge it. THIS is where a direction ("grow the company")
   *    lands, and it is a structural test rather than a reading of the words:
   *    an objective with no `target` is one nothing can measure, whatever it
   *    says. There is deliberately no keyword matching here — this repository
   *    already contains one keyword planner (`founder-orchestrator.js`) and what
   *    it produces is confident structure nobody asked for. */
  if (!String(objective?.target || "").trim()) {
    return settle(BRAIN_DECISIONS.FOUNDER_JUDGMENT, null, interpretDirection({ objective, model, record }));
  }

  /* 5. Nobody can do it. Missing capability is not something a retry fixes. */
  if (!staffed.length) {
    const klass = classifyFailure({ blockedReason: "not_staffed" });
    record.recovery = "Hire an AI Employee with a cli:// tool, or assign an existing one to this department.";
    return settle(BRAIN_DECISIONS.FOUNDER_JUDGMENT,
      `NOT STAFFED. ${klass.why}`);
  }

  /* 6. The last attempt failed, and how it failed decides whether trying again
   *    is recovery or repetition. This is the "do not blindly retry" rule, and
   *    it is the reason the taxonomy exists. */
  const failure = lastFailure({ objective, planRow, missionViews });
  if (failure && !failure.retry_is_safe) {
    record.evidence.push(failure.why);
    failure.citations.forEach(cite);
    record.recovery = FAILURE_CLASS_POLICY[failure.class]?.meaning || null;
    const owner = FAILURE_CLASS_POLICY[failure.class]?.owner || "brain";
    if (owner === "founder") {
      return settle(BRAIN_DECISIONS.FOUNDER_JUDGMENT,
        `The last attempt failed as ${failure.class}, which no retry resolves. ${failure.why}`);
    }
    if (owner === "os") {
      return settle(BRAIN_DECISIONS.WAIT_EXTERNAL,
        `The last attempt failed as ${failure.class}. ${failure.why}`);
    }
    return settle(BRAIN_DECISIONS.INSUFFICIENT_EVIDENCE,
      `The last attempt failed as ${failure.class}, and nothing has been learned since that would make a `
      + `different attempt more likely to succeed. ${failure.why}`);
  }

  /* ── proceed ────────────────────────────────────────────────────────────── */

  record.options = [
    {
      option: "Hand this objective to its Super Agent for the next step.",
      chosen: true,
      why: "It has a stated target, an employee who can take it, and a linked machine to run on. "
        + "Every precondition this Brain can check from rows is met.",
    },
    {
      option: "Withhold it and ask the founder first.",
      chosen: false,
      why: "Nothing is unknown that the user alone can resolve. Asking would spend their attention on a "
        + "decision the company is already able to make.",
    },
  ];
  record.plan = planRow?.id
    ? `Continue plan ${planRow.id} at its next unverified step.`
    : "The Super Agent will plan from the objective row, citing the fields it reads.";
  record.expected_outcome = `A mission is created through the one funnel and reaches a verdict. `
    + `Success means: ${truncate(objective.target, 200)}`;
  record.verification = verificationFor({ objective, planRow, model });
  record.recovery = `${RECOVERY_POLICY.max_attempts_per_step} attempt(s), then `
    + `${RECOVERY_POLICY.max_reassignments_per_step} reassignment(s), then the founder — and a failure `
    + "is classified before any retry, so a wrong strategy is never repeated as if it were a flake.";

  return settle(BRAIN_DECISIONS.PROCEED,
    "This objective is judgeable, staffed and runnable, and its last outcome does not forbid another attempt.");

  /* ── settle ─────────────────────────────────────────────────────────────── */

  function settle(decision, why, override = null) {
    if (override) Object.assign(record, override);
    record.decision = decision;
    if (why) record.why = why;
    if (!record.verification) {
      record.verification = verificationFor({ objective, planRow, model });
    }
    record.challenges = challenge({ deliberation: record, model });
    return record;
  }
}

/**
 * The direction case — an objective nothing can measure.
 *
 * The Super Agent's answer to this is correct and thin: block on `no_target` and
 * ask *"What would make this done?"*. That question is answerable only by
 * somebody who already knows the company, which — for a founder with twenty
 * things open — is precisely the attention this layer exists to save.
 *
 * So the Brain answers it as far as ROWS allow before handing it back:
 * what the company can already prove, what is currently limiting it, which
 * department would own each candidate, who could execute it, and what would
 * count as done. Each candidate below is generated from ONE cited bottleneck and
 * says which. Nothing is composed out of nothing — there is no candidate for a
 * bottleneck the rows do not show, and if the rows show none, the honest output
 * is a question with no candidates rather than a plausible list.
 */
export function interpretDirection({ objective, model, record = null }) {
  const out = record || {
    schema: COMPANY_BRAIN_SCHEMA,
    subject: { type: "objective", id: objective?.id || null },
    objective: String(objective?.statement || "").trim(),
    context: [], constraints: [], evidence: [], unknowns: [], options: [],
    plan: null, expected_outcome: null, verification: null, recovery: null,
    decision: null, why: null, challenges: [], citations: [],
  };
  const rows = model?.rows || {};
  const bottleneck = identifyBottleneck(model);

  out.unknowns.push(
    `"${truncate(objective?.statement, 120)}" states a direction, not an outcome: no target is recorded, `
    + "so nothing in this company could tell whether it had been reached.",
  );

  /* What the company can already prove it can do. This is the honest basis for
   * "what would done look like" — a verifier this company has actually passed,
   * not one from a catalogue it has never run. */
  const proven = rows.proven_verifiers || [];
  if (proven.length) {
    out.evidence.push(
      `Measurable today: this company has passed ${proven.map((p) => p.verifier).join(", ")} on real work.`,
    );
    proven.forEach((p) => out.citations.push(...p.citations));
  } else {
    out.unknowns.push(
      "This company has not yet closed a single step on an independent verifier, so there is no "
      + "measure it is known to be able to apply. Any definition of done would be untested.",
    );
  }

  /* Candidates — one per cited bottleneck, and none otherwise. */
  const candidates = [];
  if (bottleneck.known) {
    for (const name of [bottleneck.bottleneck, ...bottleneck.also]) {
      candidates.push({
        from_bottleneck: name,
        why_it_is_a_candidate: BOTTLENECK_MEANING[name],
        department: departmentForBottleneck(name, rows),
        who_could_execute: (rows.machine_employees || []).slice(0, 3).map((a) => a.display_name || a.id),
        citations: name === bottleneck.bottleneck ? bottleneck.citations : [],
      });
    }
  }

  out.options = candidates.map((c) => ({
    option: `Address "${c.from_bottleneck}" — ${c.why_it_is_a_candidate}`,
    chosen: false,
    why: `Named because rows show it, not because it sounds important. Owner: ${c.department || "no department is named by the rows"}. `
      + (c.who_could_execute.length ? `Could execute: ${c.who_could_execute.join(", ")}.` : "Nobody hired could execute it."),
  }));

  out.context.push(bottleneck.known
    ? `The rows name ${1 + bottleneck.also.length} candidate bottleneck(s). Which of them "${truncate(objective?.statement, 60)}" means is the founder's to say.`
    : "The rows name no bottleneck, so this Brain has no evidence-backed candidate to offer at all.");

  out.plan = null;
  out.expected_outcome = null;
  out.recovery = "Restate the objective with a target — what would be true if it succeeded — and the "
    + "Super Agent can plan it on the next tick without asking again.";
  out.why = "This is a direction, not an outcome. Nothing was started, because work begun against an "
    + "unmeasurable goal cannot be judged and would spend real money proving nothing. "
    + (candidates.length
      ? "The candidates above are read from rows and offered for a decision — the Brain did not choose one."
      : "No candidate is offered: nothing in the company's state names one, and inventing one would be the fiction this layer refuses.");

  return out;
}

/** Which department the rows attribute a bottleneck to — or null. Never guessed. */
function departmentForBottleneck(name, rows) {
  if (name === "not_staffed" || name === "no_execution_capacity") {
    /* Hiring and machines are the founder's, not a department's. Saying
     * "engineering owns hiring" would attribute work to a department the rows do
     * not connect it to. */
    return null;
  }
  const blocked = (rows.blocked_objectives || []).find((o) => o.department_id);
  return blocked?.department_id || null;
}

/**
 * WHAT EVIDENCE WOULD PROVE THIS SUCCEEDED — read, never invented.
 *
 * The only names permitted are the ones a linked machine actually knows
 * (`DONE_WHEN_VERIFIER_NAMES`), and the preferred one is a verifier this company
 * has already passed. Where neither exists, the answer says so: the machine's own
 * default applies, and a verifier that did not write the code still decides.
 */
export function verificationFor({ objective, planRow = null, model = null }) {
  const named = (Array.isArray(planRow?.steps) ? planRow.steps : [])
    .map((s) => s.done_when)
    .filter(Boolean);
  if (named.length) {
    return `The plan's own definition(s) of done: ${[...new Set(named)].join(", ")}. `
      + "An independent Verdict decides, never the worker's own report.";
  }
  const proven = model?.rows?.proven_verifiers || [];
  if (proven.length) {
    return `No step names one yet. This company has already passed ${proven.map((p) => p.verifier).join(", ")}, `
      + "so one of those is the measure it is known to be able to apply.";
  }
  return "Nothing in this company's state names a verifier it has already passed, so the machine's own "
    + `default applies. The accepted vocabulary is: ${DONE_WHEN_VERIFIER_NAMES.join(", ")}. `
    + "Whatever runs, a verifier that did not write the code decides whether it passed.";
}

/**
 * The most recent failure attached to this objective, classified.
 *
 * Read from the plan's steps and the mission views the caller already loaded —
 * this issues no query and invents no history.
 */
export function lastFailure({ objective, planRow = null, missionViews = {} }) {
  if (objective?.status === "blocked" && objective.blocked_reason) {
    return classifyFailure({ blockedReason: objective.blocked_reason });
  }
  const steps = Array.isArray(planRow?.steps) ? planRow.steps : [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (!s?.mission_id) continue;
    const view = missionViews[s.mission_id];
    if (!view) continue;
    const outcome = missionOutcome(view);
    if (outcome.state !== "FAILED" && outcome.state !== "UNVERIFIED") continue;
    return classifyFailure({ missionView: view, attempts: Number(s.attempts) || 0 });
  }
  return null;
}

/* ── self-challenge ────────────────────────────────────────────────────────── */

/**
 * THE QUESTIONS A DECISION MUST SURVIVE.
 *
 * Fixed and closed, because a self-critique that picks its own questions picks
 * easy ones. Each returns a VERDICT — `held`, `broken` or `unknown` — and
 * `unknown` is used freely: most of these cannot be settled from rows, and a
 * challenge that always answers "held" is decoration.
 *
 * `broken` does not veto the decision. It is carried into `decisionSummary()`
 * and shown to the founder as the thing most likely to be wrong about it. A
 * Brain that could silently overturn its own decision on its own critique would
 * be reasoning in a loop nobody can audit.
 */
export const CHALLENGE_QUESTIONS = Object.freeze([
  "assumption_could_be_wrong",
  "information_is_missing",
  "is_this_the_highest_priority",
  "is_there_a_simpler_approach",
  "is_another_employee_better_suited",
  "what_is_the_likely_failure_mode",
  "what_evidence_would_prove_this_wrong",
]);

export function challenge({ deliberation, model }) {
  const rows = model?.rows || {};
  const bottleneck = identifyBottleneck(model);
  const out = [];

  const add = (question, verdict, detail, citations = []) =>
    out.push({ question, verdict, detail, citations });

  /* 1. What assumption could be wrong. An assumption that nobody wrote down
   *    cannot be checked, so the honest answer names the belief kind rather than
   *    claiming there are none. */
  const assumptions = (model?.by_kind?.assumption || []).filter((b) => b.valid);
  add("assumption_could_be_wrong",
    assumptions.length ? "broken" : "unknown",
    assumptions.length
      ? `This decision rests on ${assumptions.length} recorded assumption(s), each held without evidence: `
        + assumptions.slice(0, 3).map((a) => `"${truncate(a.statement, 80)}"`).join("; ")
      : "No assumption has been recorded for this company, so none can be attacked. "
        + "That is an absence of records, not an absence of assumptions.",
    assumptions.flatMap((a) => a.citations).slice(0, 6));

  /* 2. What information is missing — the deliberation's own unknowns, which is
   *    the only list that cannot be wrong about itself. */
  add("information_is_missing",
    (deliberation.unknowns || []).length ? "broken" : "held",
    (deliberation.unknowns || []).length
      ? `${deliberation.unknowns.length} unknown(s) were named while deciding: ${deliberation.unknowns.slice(0, 3).join(" · ")}`
      : "Nothing was named unknown while deciding this.",
    []);

  /* 3. Is this actually the highest-priority work. Answerable ONLY against the
   *    cited bottleneck; where none is known, so is this. */
  if (!bottleneck.known) {
    add("is_this_the_highest_priority", "unknown",
      "No row names the company's limiting factor, so nothing can say whether this is the most "
      + "valuable thing to spend capacity on.", []);
  } else {
    const dept = deliberation.subject?.id
      ? (rows.objectives || []).find((o) => o.id === deliberation.subject.id)?.department_id || null
      : null;
    add("is_this_the_highest_priority",
      deliberation.decision === BRAIN_DECISIONS.PROCEED ? "unknown" : "held",
      `The company's limiting factor is ${bottleneck.bottleneck} — ${bottleneck.why}`
        + (dept ? ` This objective belongs to ${dept}.` : "")
        + " Whether this objective addresses that is a judgment no row settles.",
      bottleneck.citations);
  }

  /* 4. Simpler approach. Always UNKNOWN, and honestly so: nothing in this
   *    company records what a simpler version of an outcome would be, and this
   *    layer does not decompose work. Answering "held" here would be a claim
   *    that the approach was checked for simplicity and passed. */
  add("is_there_a_simpler_approach", "unknown",
    "This layer does not decompose work, so it has no simpler decomposition to offer, and no row "
    + "records one. The Super Agent carries an unplanned objective as ONE step, which is already "
    + "the smallest structure the system will produce.",
    []);

  /* 5. Better-suited employee. A fact when there is exactly one candidate. */
  const candidates = rows.machine_employees || [];
  add("is_another_employee_better_suited",
    candidates.length > 1 ? "unknown" : "held",
    candidates.length > 1
      ? `${candidates.length} employees hold a cli:// tool. The Super Agent ranks them on department match, `
        + "machine online, and who is already busy — all facts, none of them a measure of skill, because "
        + "this company records no skill data."
      : candidates.length === 1
        ? "There is exactly one employee who could take this, so there is no better-suited alternative."
        : "Nobody could take this at all.",
    candidates.slice(0, 6).map((a) => ({ type: "agent", id: a.id })));

  /* 6. Likely failure mode — the classified failure if there is one, else the
   *    one this company has hit most. */
  const failures = (model?.by_kind?.failure || []);
  add("what_is_the_likely_failure_mode",
    failures.length ? "broken" : "unknown",
    failures.length
      ? `This company's recorded failures: ${failures.slice(0, 3).map((f) => truncate(f.statement, 90)).join(" · ")}`
      : "No failure has been recorded yet, so there is no observed failure mode to expect. "
        + "First runs are not evidence of reliability.",
    failures.flatMap((f) => f.citations).slice(0, 6));

  /* 7. What would prove this wrong — the falsifier, which is the only one of the
   *    seven that is always answerable, because verification is always defined. */
  add("what_evidence_would_prove_this_wrong",
    "held",
    deliberation.decision === BRAIN_DECISIONS.PROCEED
      ? `A verdict that does not pass. ${deliberation.verification || ""}`.trim()
      : `A row appearing that supplies what is missing. ${deliberation.recovery || ""}`.trim(),
    []);

  return out;
}

/**
 * WHAT THE FOUNDER IS SHOWN. The decision, the reason, the evidence, the
 * uncertainty — and never the working.
 *
 * The requirement is explicit: expose decision summaries, rationale, evidence
 * and uncertainty; do not expose hidden reasoning. So this drops `options`,
 * `context` and the challenge verdicts that held, and keeps the ones that did
 * not — because "here is the part of this I am least sure about" is the only
 * half of a self-critique worth a human's time.
 */
export function decisionSummary(deliberation) {
  const broken = (deliberation?.challenges || []).filter((c) => c.verdict === "broken");
  return {
    schema: COMPANY_BRAIN_SCHEMA,
    subject: deliberation?.subject || null,
    decision: deliberation?.decision || null,
    acting: ACTING_DECISIONS.includes(deliberation?.decision),
    why: deliberation?.why || null,
    evidence: (deliberation?.evidence || []).slice(0, 6),
    unknowns: (deliberation?.unknowns || []).slice(0, 6),
    /* The self-critique, filtered to what it actually caught. An empty list here
     * means the challenges all held or came back unknown — it never means the
     * decision was not challenged. */
    weakest_points: broken.map((c) => ({ question: c.question, detail: c.detail })),
    verification: deliberation?.verification || null,
    recovery: deliberation?.recovery || null,
    citations: dedupeCitations(deliberation?.citations || []).slice(0, 24),
  };
}

/* ── plan or block (never invent steps) ────────────────────────────────────── */

/**
 * ONE OBJECTIVE → JUDGABLE STEPS, OR AN HONEST BLOCK. Nothing in between.
 *
 * This is the Brain's contract with the planner, and it exists so a cold
 * workspace cannot be talked into work. `planObjective` already refuses to
 * split a novel statement into sub-steps nobody wrote. This wrapper adds the
 * check that must happen BEFORE that planner: an objective with no `target`
 * is one nothing can judge, and a step for it would be a mission nobody can
 * close. Zero steps, named reason, no guess.
 *
 * WHAT IT WILL NOT DO. It will not read "and" / "then" as a decomposition. It
 * will not pick a verifier this company has never passed. It will not invent
 * a second step so the plan looks like a plan. Those are the failure modes
 * `founder-orchestrator.js` already demonstrates, and they are not repeated.
 *
 * @param {{objective:object, snapshot?:object, planRow?:object|null}} opts
 * @returns {{ok:true, action:"plan", reason:null, source:string, steps:object[],
 *            provenance:object[], why:string}
 *          |{ok:false, action:"block", reason:string, source:null, steps:[],
 *            provenance:[], why:string, accepted?:readonly string[]}}
 */
export function planOrBlock({ objective, snapshot = null, planRow = null } = {}) {
  const stored = Array.isArray(planRow?.steps) && planRow.steps.length
    ? planRow.steps
    : (Array.isArray(objective?.plan) ? objective.plan : []);
  const row = { ...objective, plan: stored };

  if (!String(row?.target || "").trim()) {
    return {
      ok: false,
      action: "block",
      reason: "no_target",
      source: null,
      steps: [],
      provenance: [],
      why: "Nothing can judge this objective: no target is recorded, so a step would be work nobody can close.",
    };
  }

  const planned = planObjective({ objective: row, snapshot });
  if (!planned.ok || !planned.steps?.length) {
    return {
      ok: false,
      action: "block",
      reason: planned.refusal || "no_plan",
      source: null,
      steps: [],
      provenance: [],
      why: planned.why || "The objective cannot be planned without inventing steps.",
      accepted: planned.accepted,
    };
  }

  return {
    ok: true,
    action: "plan",
    reason: null,
    source: planned.source,
    steps: planned.steps,
    provenance: planned.provenance,
    why: planned.why,
  };
}

/* ── priority ──────────────────────────────────────────────────────────────── */

/**
 * WHAT THE COMPANY SHOULD SPEND THIS TICK ON, IN ORDER.
 *
 * The Super Agent manages every open objective it can afford, and what it can
 * afford is capped (`MAX_OBJECTIVES_PER_TICK`). Which four it picks is today
 * decided by `created_date` — an ordering that has nothing to do with what
 * matters, and every delegation it makes reserves a billed run.
 *
 * So this deliberates over each objective and returns an ORDER. It removes
 * nothing. The three ranks are `BRAIN_RANK`, each with a stated reason, and
 * within a rank the input order is preserved so two ticks over an unchanged
 * company produce the same queue.
 *
 * `deferred` is reported separately with the whole reasoning behind each entry —
 * not as a flag, because "the Brain would not spend on this and here is the
 * cited why" is the sentence a founder needs and "deferred: true" is not.
 *
 * @returns {{schema:string, order:string[], ranked:object[], deferred:object[],
 *            deliberations:object[], bottleneck:object, attention:object}}
 */
export function prioritizeObjectives({
  objectives = [],
  model,
  planByObjective = {},
  missionViewsByObjective = {},
  now = Date.now(),
} = {}) {
  const ranked = [];
  const deferred = [];
  const deliberations = [];

  objectives.forEach((objective, index) => {
    if (!objective?.id) return;
    const d = deliberate({
      objective,
      model,
      planRow: planByObjective[objective.id] || null,
      missionViews: missionViewsByObjective[objective.id] || {},
      now,
    });
    deliberations.push(d);

    const acting = ACTING_DECISIONS.includes(d.decision);
    const rank = !acting
      ? BRAIN_RANK.DEFERRED
      : (objective.status === "blocked" && objective.blocked_reason)
        ? BRAIN_RANK.APPLIES_A_DECISION
        : BRAIN_RANK.RUNNABLE;

    ranked.push({ objective_id: objective.id, rank, index, decision: d.decision, deliberation: d });
    if (!acting) {
      deferred.push({
        objective_id: objective.id,
        decision: d.decision,
        summary: decisionSummary(d),
      });
    }
  });

  /* Stable: rank first, then the order they arrived in. A queue that reshuffles
   * equal-ranked work between ticks is one the founder cannot predict, and
   * unpredictable ordering reads as the system changing its mind. */
  ranked.sort((a, b) => (a.rank - b.rank) || (a.index - b.index));

  return {
    schema: COMPANY_BRAIN_SCHEMA,
    order: ranked.map((r) => r.objective_id),
    ranked,
    deferred,
    deliberations,
    bottleneck: identifyBottleneck(model),
    attention: founderAttentionMetric({
      approvals: model?.rows?.approvals || [],
      objectives: model?.rows?.objectives || [],
    }),
  };
}

/* ── the read-only view ────────────────────────────────────────────────────── */

/**
 * ONE COUNT, SAYING WHAT IT COUNTED.
 *
 * The single derivation behind every number in `knowledge_counted`. It exists as
 * a function rather than as a shape built inline because the defect it answers
 * is two readers of the same rows drifting apart, and two places that build this
 * block are two readers.
 *
 * For `policy` it also states the founder's rule list — total and active — so
 * the reconciliation with `snapshot.policies` is IN the payload rather than
 * something a reader has to work out. That list is the same array the Policies
 * screen renders, carried on `model.rows.policies`; nothing re-queries it.
 */
export function countedByOrigin(kind, list, model = null) {
  const rows = Array.isArray(list) ? list : [];
  const of = (o) => rows.filter((b) => b.origin === o).length;
  const counted = {
    count: rows.length,
    live_rows: of("live_rows"),
    belief_row: of("belief_row"),
    builtin: of("builtin"),
    unknown: rows.filter((b) => !BELIEF_ORIGINS.includes(b.origin)).length,
    counts: `beliefs of kind "${kind}"`,
  };
  if (kind === "policy") {
    const all = model?.rows?.policies || [];
    counted.founder_policy_rows = all.length;
    counted.founder_policy_rows_active = (model?.rows?.active_policies || []).length;
    counted.counts = "rules this company operates by: the founder's active Policy rows, "
      + "plus rules that are code and appear in no table";
    counted.counts_not = "the founder's Policy rows alone; that list is snapshot.policies "
      + `(${all.length} row(s), of which ${(model?.rows?.active_policies || []).length} active)`;
  }
  return counted;
}

/**
 * What the Brain would SAY about a company, without deciding anything.
 *
 * The inert half of the layer: no admission list, no persistence, no side
 * effect. `buildOSSnapshot` renders it into the one snapshot the founder's
 * dashboard loads, which is why it must be safe to call on a surface that is
 * merely being looked at — a page view must never move the company.
 *
 * It lives in this file rather than beside the tick because `os-brief.js`
 * consumes it and the tick consumes `os-brief.js`; putting it there would close
 * a cycle between the view and the thing it views.
 *
 * With no Belief or Deliberation rows it still reports what the live rows say
 * and UNKNOWN for the rest. That matters: a section that disappears when the
 * company has learned nothing is a section that cannot say so.
 */
export function brainView({
  snapshot,
  workspace = null,
  beliefs = [],
  deliberations = [],
  approvals = [],
  now = Date.now(),
} = {}) {
  const model = readCompanyModel({ snapshot, workspace, persisted: beliefs, approvals, now });
  return {
    schema: COMPANY_BRAIN_SCHEMA,
    bottleneck: identifyBottleneck(model),
    attention: founderAttentionMetric({
      approvals,
      objectives: snapshot?.objectives || [],
    }),
    /* Typed knowledge, COUNTED rather than dumped. A surface that printed every
     * belief would be the knowledge dump this design refuses; the counts say how
     * much the company knows and the kinds say what sort of knowing it is. The
     * rows themselves are readable — they are ordinary entities with ordinary
     * RLS — but they are read on demand, not pushed into every page load. */
    knowledge: Object.fromEntries(
      Object.entries(model.by_kind)
        .filter(([, list]) => list.length)
        .map(([kind, list]) => [kind, list.length]),
    ),
    /* WHAT EACH OF THOSE NUMBERS COUNTED.
     *
     * `knowledge` above is a count map and stays one — `company-brain-presentation.js`
     * renders it and the brain harness asserts every value is a number. This is
     * the sibling that answers "how do you know", per kind, so a caller reading
     * `policy: 1` beside `"policies": []` can see in the same payload that the
     * one is a code constant and the none is the founder's empty rule list.
     *
     * The three origin buckets sum to `count` — asserted, not assumed, in
     * `test/a-count-says-what-it-counted.test.js`. `unknown` is a bucket rather
     * than a silent omission: a belief that never said where it came from must
     * be visible as such. */
    knowledge_counted: Object.fromEntries(
      Object.entries(model.by_kind)
        .filter(([, list]) => list.length)
        .map(([kind, list]) => [kind, countedByOrigin(kind, list, model)]),
    ),
    /* Deliberation rows — the BRAIN's decisions. Not the founder's.
     *
     * `attention.founder_decisions` counts Approval rows a human answered, and
     * carried the same noun. One payload reported `decisions` of length 1 beside
     * `founder_decisions: 0`, which reads as a contradiction and is not one: the
     * Brain had reasoned once and the founder had answered nothing. */
    decisions_counted: {
      count: (deliberations || []).length,
      shown: Math.min((deliberations || []).length, 12),
      counts: "Deliberation rows — decisions the Brain made, each with its own reasoning record",
      counts_not: "decisions the founder made; those are counted at brain.attention.founder_decisions",
      founder_decisions: (approvals || []).filter((a) => a?.answered && a.answered_by === "human").length,
    },
    /* The decisions, newest first, already reduced to what a human reads:
     * the decision, why, what was unknown, and the part of the self-critique
     * that did NOT hold. Never the working. */
    decisions: (deliberations || []).slice(0, 12).map((d) => ({
      objective_id: d.objective_id || null,
      decision: d.decision,
      acting: ACTING_DECISIONS.includes(d.decision),
      why: d.why || null,
      unknowns: (d.unknowns || []).slice(0, 4),
      weakest_points: (d.challenges || [])
        .filter((c) => c?.verdict === "broken")
        .map((c) => ({ question: c.question, detail: c.detail })),
      at: d.created_date || null,
      citations: (d.citations || []).slice(0, 12),
    })),
  };
}

/* ── organizational learning ───────────────────────────────────────────────── */

/**
 * WHAT THE COMPANY LEARNED FROM WHAT JUST HAPPENED — as Belief rows to persist.
 *
 * Narrow on purpose, and the narrowness is the whole design. Two sources, both
 * of which are evidence rather than opinion:
 *
 *   a verified outcome  — a plan that ran and was CONFIRMED by a verifier that
 *                         did not write the code. That this approach works is
 *                         the strongest claim this system can make.
 *   a classified failure — not "it failed", but which of the seven classes, so
 *                         the next plan can avoid the class rather than the
 *                         instance.
 *
 * A mission that merely completed teaches nothing and is not folded. That
 * asymmetry is the same one `missionOutcome` enforces one layer down, and for
 * the same reason: a claim of success must never become evidence of success.
 *
 * Returns rows ready for `Belief.create` — this function persists nothing.
 */
export function learningsFrom({ objective, planRow = null, missionViews = {}, now = Date.now() } = {}) {
  const at = new Date(now).toISOString();
  const out = [];

  if (objective?.status === "achieved") {
    const verdicts = (objective.evidence || []).filter((e) => e?.type === "verdict" && e.id);
    /* No verdict, no learning. An achieved objective with no verdict citation
     * cannot exist through `missionOutcome`, so this is a guard against a row
     * written by something else — and the safe response to that is silence, not
     * a lesson learned from an unverified claim. */
    if (verdicts.length) {
      const steps = Array.isArray(planRow?.steps) ? planRow.steps : [];
      const verifiers = [...new Set(steps.map((s) => s.done_when).filter(Boolean))];
      out.push(belief("learning",
        `This company can deliver "${truncate(objective.statement, 100)}" — ${steps.length || "an unrecorded number of"} step(s), `
        + `closed on ${verdicts.length} cited Verdict${verdicts.length === 1 ? "" : "s"}`
        + `${verifiers.length ? ` measured by ${verifiers.join(", ")}` : ""}.`,
        [
          { type: "objective", id: objective.id },
          ...verdicts.map((e) => ({ type: "verdict", id: e.id, mission_id: e.mission_id || null })),
        ],
        { observed_at: at }));
    }
  }

  const failure = lastFailure({ objective, planRow, missionViews });
  if (failure && !failure.unknown) {
    out.push(belief("failure",
      `"${truncate(objective?.statement, 100)}" failed as ${failure.class}: ${truncate(failure.why, 300)}`,
      failure.citations.length ? failure.citations : [{ type: "objective", id: objective?.id }],
      { observed_at: at }));

    /* The lesson, separate from the failure. A failure is what happened; a
     * learning is what changes next time — and only the classes whose policy
     * says a retry is unsafe change anything, because the ones that are safe to
     * retry are already handled by the recovery budget and folding them would
     * fill the company's memory with "a test flaked". */
    if (!failure.retry_is_safe) {
      out.push(belief("learning",
        `When work fails as ${failure.class}, retrying it is not recovery. `
        + FAILURE_CLASS_POLICY[failure.class].meaning,
        [
          { type: "failure_class", id: failure.class },
          ...(failure.citations.length ? failure.citations : [{ type: "objective", id: objective?.id }]),
        ],
        { observed_at: at }));
    }
  }

  return out;
}

/**
 * CONTEXT THAT SURVIVES THE WORKER.
 *
 * A worker session can disappear — a machine reboots, a lease expires, a tool is
 * swapped from Claude Code to Cursor. The company's context cannot. Everything
 * below is a cited row: which missions already tried this, what the verdict
 * said, how the failure was classified, and what the founder decided. Nothing is
 * summarised into advice.
 *
 * Returns "" when no band produced a line — a first attempt with nothing behind
 * it must not carry a "previous attempts: none" header that reads like a
 * warning. Standing Beliefs (failure / learning / policy) may ride even a first
 * attempt: that is the company's memory reaching the worker, not invented
 * history.
 *
 * ── WHY THIS IS BANDED AND BUDGETED, AND WHAT IT REPLACES ───────────────────
 *
 * The first version selected beliefs with `.slice(0, 5)` over the array it was
 * handed. That array arrives from `os-snapshot.js` sorted `-created_date` and
 * capped at `BELIEF_CAP` (120), so "the five newest rows in the workspace" was
 * the entire selection rule. Three consequences, all of them real rather than
 * theoretical:
 *
 *   · A `policy` — a rule this company operates by — was dropped the moment
 *     five newer learnings existed. A constraint silently falling off the end
 *     of a slice is the worst failure this function has, because the worker
 *     then violates a rule nobody told it about.
 *   · Relevance was not consulted at all. A belief from an unrelated objective
 *     outranked one carrying this objective's own `objective_id`.
 *   · Nothing was deduplicated and nothing was bounded. Two ticks that folded
 *     the same learning twice put it on the wire twice, and the block's size
 *     was whatever the rows happened to be.
 *
 * So selection is now: BANDS (what sort of thing it is) → RANK within a band
 * (relevance, then recency, then a total order) → DEDUPE across all bands →
 * BUDGET. Bands marked `critical` are admitted before the budget is consulted
 * and are never dropped by it; everything else is admitted while budget remains
 * and what does not fit is REPORTED, never silently discarded.
 *
 * ── WHY THE BUDGET IS IN CHARACTERS AND NOT TOKENS ──────────────────────────
 *
 * §38. This module cannot tokenise — it has no tokeniser, and the model on the
 * far end is a deployment choice (`base44/agents/worker.jsonc` today, the
 * founder's own Claude or Cursor via `morning` tomorrow). "≈1,200 tokens" would
 * be a number with no measurement behind it, and the one thing this file may
 * never do is state a figure it cannot derive. Characters are exact, the
 * caller can convert with whatever ratio its own model actually has, and the
 * budget stays a fact.
 *
 * ── DETERMINISM ─────────────────────────────────────────────────────────────
 *
 * Same rows in, same block out, byte for byte. No clock is read, no random
 * tiebreak is taken, and every sort ends in a total order (`statement`
 * ascending) so two rows that tie on every signal still order the same way on
 * every run. That is what makes this reviewable: a founder can diff two workers'
 * context and the difference is the company's state, not the sort.
 */

/**
 * The order things are carried in, and which of them the budget may not touch.
 *
 * `critical` is not "important" — everything here is important. It means: if
 * this line is dropped, the worker can do harm it had no way to foresee. A
 * constraint it never saw, a failure class it is about to repeat, a blocker
 * that makes the work impossible. Those three ride whatever the budget says.
 */
export const CARRY_FORWARD_BANDS = Object.freeze([
  { id: "objective", critical: false },
  { id: "blockers", critical: true },
  { id: "decisions", critical: false },
  { id: "constraints", critical: true },
  { id: "do_not_repeat", critical: true },
  { id: "learnings", critical: false },
  { id: "assumptions", critical: false },
  { id: "open_loops", critical: false },
  { id: "history", critical: false },
]);

/**
 * Default size ceiling for the whole block, in characters.
 *
 * Chosen as roughly the size the un-budgeted version produced on a healthy
 * workspace, so this change does not quietly shrink what workers already
 * receive — it bounds the tail. Callers override it; nothing here assumes it.
 */
export const CARRY_FORWARD_BUDGET_CHARS = 4000;

/**
 * Belief kinds allowed on the wire.
 *
 * `assumption` WAS excluded, on the argument that an unverified belief handed to
 * something about to write code reads as an instruction. Evaluation against real
 * sessions overturned that. The extractor produces assumptions, the store keeps
 * them, the Brain counts them — and no worker ever saw one, so the company paid
 * to record a kind that could not act. Worse, the single most useful item real
 * extraction produced was an assumption: "the agent assumed the build failure
 * was missing node_modules, but this was never verified against the verifier's
 * own clean checkout." A worker told that stops repeating the guess.
 *
 * What made it safe to admit is the marker, not the kind: every assumption from
 * a session is `asserted`, and `beliefLine` renders it "asserted, not verified".
 * It rides in its own band below learnings, so it is the first thing a tight
 * budget drops.
 *
 * `uncertainty` stays out. Nothing produces it yet, and a list widened for a
 * source that does not exist is a list widened by accident.
 */
export const CARRY_FORWARD_BELIEF_KINDS = Object.freeze(["policy", "failure", "learning", "assumption"]);

/** Which band a belief kind rides in. Constraints before failures before learnings. */
const BELIEF_KIND_BAND = Object.freeze({
  policy: "constraints",
  failure: "do_not_repeat",
  learning: "learnings",
  assumption: "assumptions",
});

/**
 * The key two lines are considered "the same line" by.
 *
 * Deliberately NOT `patternOf` from `twin.js`, and the difference matters: that
 * fold replaces every number with `<n>` so that "delete 5 files" and "delete 183
 * files" are one precedent. Applied to beliefs it would merge "3 tests fail" with
 * "300 tests fail", which are not the same knowledge. So this normalises only
 * what is genuinely presentational — case, whitespace, trailing punctuation —
 * and leaves every value in place. Two rows collapse here only when they say the
 * same thing.
 */
function dedupeKey(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.。!?;:,\s]+$/, "")
    .trim();
}

/**
 * Content words of a statement, for the overlap signal below.
 *
 * THE MINIMUM LENGTH IS 3, AND IT WAS 4. Found by the loop test: at 4 this
 * function discarded `vat`, `tax`, `api`, `rls`, `jwt`, `sql`, `dns`, `ssl` —
 * which in this domain are not noise words, they are the most specific terms a
 * statement contains. A relevance signal that cannot see "tax" is not measuring
 * relevance in a codebase about invoices. The stopword list absorbs the common
 * three-letter English that lowering the bound lets in.
 */
const RELEVANCE_STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "but", "is", "are", "was", "were", "be", "been",
  "to", "of", "in", "on", "for", "with", "that", "this", "it", "its", "as", "at",
  "by", "from", "not", "no", "we", "you", "our", "has", "have", "had", "will",
  "all", "any", "can", "did", "does", "get", "got", "how", "let", "may", "new",
  "now", "one", "out", "set", "too", "use", "via", "was", "way", "who", "why",
  "when", "then", "them", "they", "than", "there", "here", "into", "over",
  "some", "such", "only", "also", "been", "were", "each", "more", "most",
]);

function relevanceTerms(text) {
  return new Set(
    String(text ?? "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !RELEVANCE_STOPWORDS.has(w)),
  );
}

/** How many content words a belief shares with what this worker is about to do. */
function overlapWith(statement, terms) {
  if (!terms.size) return 0;
  let n = 0;
  for (const w of relevanceTerms(statement)) if (terms.has(w)) n += 1;
  return n;
}

/**
 * WHICH CODEBASE A BELIEF WAS LEARNED IN.
 *
 * `validateSessionLearnings` has recorded `citations[].repo` since the session
 * edge existed, and nothing ever read it. Measured on the generalization run: a
 * belief about acme/billing's Cloudflare deploy reached an acme/app objective
 * about a vite dev server, because the two texts shared the words "server" and
 * "branch" — two generic engineering words, which is the whole of the two-term
 * floor. Across projects that floor is not a floor: the shared vocabulary of
 * software is large enough that any two engineering statements clear it.
 *
 * The rule this restores is not new to this codebase. `stwin/src/precedent.js`
 * already states it: "nothing here crosses a repository or an owner, because a
 * preference learned from one person's judgement about one codebase is not
 * evidence about anyone else's."
 */
function beliefRepo(b) {
  for (const c of b?.citations || []) if (c?.repo) return String(c.repo);
  return null;
}

/** Sortable time for a belief. 0 when the row cannot say — never `Date.now()`. */
function beliefTime(b) {
  return Date.parse(b?.observed_at || b?.created_date || "") || 0;
}

/**
 * NUMBERS ARE IDENTITY, NOT NOISE.
 *
 * The one thing a near-duplicate fold must never do here is merge "3 tests
 * fail" with "300 tests fail". So two statements can only be folded when they
 * carry the SAME set of numeric tokens; a difference in any number makes them
 * different knowledge, however similar the prose.
 */
function numericTokens(text) {
  return new Set(String(text ?? "").match(/\d+(?:\.\d+)?/g) || []);
}

function sameSet(a, b) {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/**
 * How much two statements say the same thing, as the overlap coefficient of
 * their content words: |A∩B| / min(|A|,|B|).
 *
 * Overlap rather than Jaccard on purpose. One session writes the fact in a
 * sentence and another writes it in a paragraph with extra specifics; Jaccard
 * punishes the length difference and leaves both riding, which is the defect.
 * Overlap asks the right question — "is the shorter one wholly contained in the
 * longer?" — so the fuller statement absorbs the thinner restatement.
 */
function statementOverlap(a, b) {
  const A = relevanceTerms(a);
  const B = relevanceTerms(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n += 1;
  return n / Math.min(A.size, B.size);
}

/**
 * The bar for "these are the same fact".
 *
 * MEASURED, not chosen. Over 14 statements the real extractor produced from six
 * real sessions — 91 pairs — the overlap distribution is bimodal: 73 pairs fall
 * below 0.3 and are genuinely different facts, while the restatements of the
 * two things this machine kept rediscovering (effects are blocked outside
 * EXECUTING; shell commands are gated as `shell.run` and wait for a human)
 * cluster between 0.50 and 0.68. There is a real gap between the two groups and
 * this sits in it.
 *
 * An earlier guess of 0.8 folded nothing at all, which is how the number came
 * to be measured instead of picked.
 *
 * Two guards keep the bar safe at this level: the fold only ever considers
 * statements of the SAME kind, and only those carrying identical numeric
 * tokens — so "3 tests fail" and "300 tests fail" overlap at 1.00 and still do
 * not fold.
 */
export const NEAR_DUPLICATE_OVERLAP = 0.5;

/**
 * How many content words an ASSERTED belief must share with the work at hand
 * before it is allowed to ride on lexical grounds alone.
 *
 * It was one, and one is not a connection. Measured: an objective to "rewrite
 * the landing page headline for the pricing section" was handed a belief about
 * stwin's effect classifier, because that belief contains the phrase "queued
 * for human approval instead of auto-approved" and the objective's target says
 * "headline approved by the founder". The shared word was "approved". A single
 * incidental term will always exist somewhere across a growing store, so a
 * floor of one degrades to no floor at all as the company learns more.
 *
 * Two terms is the smallest bar that expresses "about the same subject" rather
 * than "contains the same word", and it still admits the real cases: a belief
 * about the rounding helper reaching VAT work on the invoice subtotal rounding
 * path shares both "rounding" and "subtotal".
 *
 * `sameObjective` bypasses this entirely — that is a row saying where the
 * belief came from, not a guess about wording.
 */
export const MIN_ASSERTED_OVERLAP_TERMS = 2;

/**
 * Fold restatements of one fact into one row, and COUNT them.
 *
 * The count is the point as much as the fold. "Six sessions independently hit
 * this" is the single most useful thing this corpus contains and nothing in the
 * loop could express it: a failure seen once and a failure seen six times
 * ranked identically. Folding produces the number for free, and the number is a
 * fact with rows behind it rather than a score.
 *
 * The survivor is the FIRST in the list it is handed — which is already sorted
 * by relevance — so the fold never promotes a less relevant wording.
 */
export function foldNearDuplicates(beliefs = []) {
  const kept = [];
  for (const b of beliefs) {
    const nums = numericTokens(b.statement);
    /* COMPARED AGAINST EVERY MEMBER, NOT THE REPRESENTATIVE.
     *
     * Measured on the real corpus: the group keeps the longest wording as its
     * representative, and a later restatement that plainly matched an EARLIER
     * member scored below the bar against that longer one — so it rode as a
     * duplicate anyway. Two of ten lines survived that way. A group is the set
     * of things already folded into it, so membership is tested against the
     * set. */
    const twin = kept.find((k) =>
      k.kind === b.kind
      && k.members.some((m) =>
        sameSet(numericTokens(m), nums)
        && statementOverlap(m, b.statement) >= NEAR_DUPLICATE_OVERLAP));
    if (twin) {
      twin.seen += 1;
      twin.members.push(b.statement);
      /* Keep the longest wording: it carries the specifics a worker can act on,
       * and the fold has already decided they say the same thing. */
      if (String(b.statement).length > String(twin.belief.statement).length) twin.belief = b;
    } else {
      kept.push({ belief: b, kind: b.kind, seen: 1, members: [b.statement] });
    }
  }
  return kept;
}

/**
 * Rank the beliefs that may ride, most useful first.
 *
 * RELEVANCE BEFORE RECENCY, which is the requirement this ordering exists for.
 * The signals, in the order they decide:
 *
 *   1. `objective_id` matches this objective. Not a heuristic — it is the row
 *      saying which outcome it came out of.
 *   2. Content-word overlap with the objective statement, its target and the
 *      step being delegated. Deterministic set intersection; no model, no
 *      embedding, nothing that cannot be recomputed identically next year.
 *   3. Recency, as the tiebreak it should always have been.
 *   4. Statement ascending, so the order is total and two identical-scoring
 *      rows never swap between runs.
 *
 * Exported because the ordering is the part worth testing directly, separately
 * from the prose it ends up inside.
 */
export function rankBeliefs(beliefs = [], { objective = null, step = null, repo = null } = {}) {
  const terms = relevanceTerms(
    [objective?.statement, objective?.target, step?.title, step?.goal, step?.done_when]
      .filter(Boolean).join(" "),
  );
  const objectiveId = objective?.id || null;

  return (beliefs || [])
    .filter((b) => b && typeof b.statement === "string" && b.statement.trim())
    /* A belief reality has contradicted stays in the store — deleting what the
     * company got wrong is how it stops learning — but it must not ride. The
     * company already knows it is wrong. */
    .filter((b) => b.standing !== "contradicted")
    .filter((b) => CARRY_FORWARD_BELIEF_KINDS.includes(b.kind))
    .map((b) => ({
      belief: b,
      sameObjective: Boolean(objectiveId && b.objective_id === objectiveId),
      overlap: overlapWith(b.statement, terms),
      at: beliefTime(b),
      foreignRepo: Boolean(repo && beliefRepo(b) && beliefRepo(b) !== repo),
    }))
    /* A LESSON FROM ANOTHER CODEBASE NEEDS MORE THAN SHARED VOCABULARY.
     *
     * When both repos are known and they differ, lexical overlap alone stops
     * being admissible — the belief rides only if a row says it belongs to this
     * outcome. When either repo is unknown the rule cannot fire and nothing
     * changes, which is why this is safe to add to an existing store whose
     * older rows carry no repo at all. */
    .filter((r) => !r.foreignRepo || r.sameObjective)
    /* AN ASSERTED BELIEF MUST EARN ITS PLACE.
     *
     * `evidenced` rows are the company's own record — a row in this workspace
     * says so — and they ride on rank alone. `asserted` rows are somebody's
     * claim: today that is a founder stating something, and from the session
     * edge it is a model that read one transcript and drew a conclusion. Those
     * are worth carrying to work they are ABOUT and are noise everywhere else,
     * and noise is expensive here — it costs budget, it reaches a worker as the
     * company's knowledge, and nothing downstream can tell it was a guess.
     *
     * So an asserted row rides only with a connection it did not invent: it
     * came out of this objective, or it shares real content words with what
     * this worker is about to do. Zero overlap and a different outcome is not a
     * near miss — it is a different subject.
     *
     * This is what makes "the next session is smarter" true without also making
     * every session noisier. */
    .filter((r) => r.belief.standing !== "asserted" || r.sameObjective
      || r.overlap >= MIN_ASSERTED_OVERLAP_TERMS)
    .sort((x, y) =>
      (Number(y.sameObjective) - Number(x.sameObjective))
      || (y.overlap - x.overlap)
      || (y.at - x.at)
      || x.belief.statement.localeCompare(y.belief.statement))
    .map((r) => r.belief);
}

/**
 * How a belief is rendered, including whether the worker is allowed to treat it
 * as settled.
 *
 * `standing` is already the field that separates knowledge from a claim, so it
 * is rendered rather than flattened away. A row somebody asserted without
 * evidence must not reach a worker looking identical to one the ledger backs —
 * that is the fact/inference boundary, and it is enforced here at the last seam
 * before the text leaves the company.
 */
/**
 * A BELIEF RIDES WHOLE OR IT DOES NOT RIDE.
 *
 * It used to render `truncate(statement, 200)`. Measured on real extraction, a
 * 296-character failure arrived as:
 *
 *   "…classifies `npm`/shell commands as `shell.run` effects that require human
 *    approval, while the mission…"
 *
 * The clause the cut removed was "…was in REPAIRING mode where no effect is
 * authorized until `stwin repair --strategy` is declared" — the only part that
 * told the worker what to DO. And the block was 630 characters against a 4000
 * budget, so 3,370 characters went unused in order to destroy that sentence.
 *
 * A half-sentence is not a smaller version of a learning, it is a different and
 * worse one. So the line is rendered whole and the BUDGET decides whether it
 * rides at all — which it already knows how to do, in band order, saying out
 * loud what it dropped. `Belief.statement` is capped at 600 by the entity; the
 * bound here is the same number, defensive rather than shaping.
 */
function beliefLine(b, seen = 1) {
  const mark = b.standing === "asserted" ? " · asserted, not verified" : "";
  /* Recurrence is stated, not scored. "Six sessions hit this" is a count of
   * folded rows; there is no weighting behind it to misread. */
  const recur = seen > 1 ? ` (recorded in ${seen} sessions)` : "";
  return `  · [${b.kind}${mark}]${recur} ${truncate(b.statement, 600)}`;
}

/**
 * The one line that tells a worker what the bulleted beliefs ARE.
 *
 * It survived from the first version unchanged and it is not decoration. A
 * bare list of statements handed to something that is about to write code reads
 * as instructions; this says they are rows this company holds. Banding split
 * the beliefs across three priority groups, so the label can no longer be a
 * band of its own — it is inserted before the first belief line that is
 * actually admitted, and its cost is reserved from the budget up front so it
 * can never be the thing that does not fit.
 */
const BELIEF_LABEL = "Company Beliefs that still stand (rows, not advice):";

/** A rendered belief line, as distinct from the other bullets in the block. */
const isBeliefLine = (text) => text.startsWith("  · [");

/**
 * What the block costs before a single row is admitted: two rules, the two
 * standing prose lines, the longer of the two openers, and the newlines that
 * join them — plus headroom for the omission notice, which only exists when
 * something was dropped but must never be the thing that overruns.
 */
const FRAME_CHARS =
  74 * 2                                                     // the two rule lines
  + 96                                                       // "This is not your first contact…" (the longer opener)
  + 87                                                       // "own record, not advice…"
  + 130                                                      // headroom for the omission notice
  + 6;                                                       // joining newlines

export function carryForwardContext({
  step,
  planRow = null,
  missionViews = {},
  objective = null,
  beliefs = [],
  repo = null,
  budgetChars = CARRY_FORWARD_BUDGET_CHARS,
}) {
  /* Every candidate line, tagged with the band that decides its priority. Built
   * in full first and selected afterwards, so the selection rules are one place
   * and not smeared through the construction. */
  const candidates = [];
  /* `key` is what two lines are compared BY, and it is separate from the text
   * for one reason found by test: a belief renders as "  · [policy] X" and the
   * same statement as a learning renders as "  · [learning] X". Keyed on the
   * rendered line those are two different lines and both ride — which is the
   * exact duplicate the founder would see and call a bug. Keyed on the
   * statement, the higher band keeps it and the other is suppressed. */
  const add = (band, text, key = null) => {
    if (text) candidates.push({ band, text, key: key ?? text });
  };

  const priorMissions = (Array.isArray(planRow?.mission_ids) ? planRow.mission_ids : [])
    .filter((id) => id && id !== step?.mission_id);

  /* 1 · WHAT THIS IS FOR. Not carried before, and its absence was a gap: the
   *     worker was handed the company's memory of an outcome without being told
   *     which outcome. It is `objective`-band rather than a header so that a
   *     first attempt with nothing behind it still returns "". */
  if (objective?.statement) {
    add("objective", `Objective: ${truncate(objective.statement, 200)}`);
    if (objective.target) add("objective", `  · success means: ${truncate(objective.target, 200)}`);
  }

  /* 2 · WHAT IS IN THE WAY. Critical: a worker that cannot see the blocker
   *     spends its budget rediscovering it. */
  if (objective?.blocked_reason) {
    add("blockers", `Blocked: ${truncate(objective.blocked_reason, 300)}`);
  }
  if (step?.last_error) {
    add("blockers", `Last recorded error: ${truncate(step.last_error, 300)}`);
  }

  /* 3 · WHAT THE FOUNDER DECIDED. Their answer is the one thing here that is not
   *     derived — somebody chose it. */
  if (step?.answered_escalation_id) {
    add("decisions",
      `The founder answered the escalation on this step (approval ${step.answered_escalation_id}) and the `
      + "recovery budget was refreshed. Their answer does not mean the work is done — it still has to reach a verdict.");
  }

  /* 4–6 · CONSTRAINTS, DO-NOT-REPEAT, LEARNINGS — the beliefs, ranked once and
   *       filed into their bands. Ranking happens across all kinds together so
   *       that relevance is judged on one scale, and the band then decides
   *       priority: a rule outranks a failure outranks a learning, whatever
   *       their relative recency. */
  /* Rank, then fold restatements, then let recurrence re-order within the
   * result: a fact six sessions independently recorded outranks one recorded
   * once. Relevance still decides first — a much-repeated fact about other work
   * does not get to lead. */
  const folded = foldNearDuplicates(rankBeliefs(beliefs, { objective, step, repo }))
    .sort((x, y) => (y.seen - x.seen) || 0);
  for (const f of folded) add(BELIEF_KIND_BAND[f.belief.kind], beliefLine(f.belief, f.seen), f.belief.statement);

  /* 5b · The classified failure. Critical, and separate from the `failure`
   *      beliefs above: this one is derived from THIS outcome's own verdicts,
   *      and its policy line is what decides whether retrying is recovery or
   *      repetition. */
  const failure = lastFailure({ objective, planRow, missionViews });
  if (failure && !failure.unknown) {
    add("do_not_repeat",
      `The last failure was classified ${failure.class}. ${truncate(FAILURE_CLASS_POLICY[failure.class]?.meaning, 300)}`);
  }

  /* 7 · OPEN LOOPS — prior missions on this outcome that never reached a
   *     terminal state. Started and not finished is a different fact from
   *     tried and failed, and only the first one means work may still be in
   *     flight somewhere. */
  const openPrior = priorMissions.filter((id) => {
    const m = missionViews[id]?.mission;
    return m && !TERMINAL_MISSION_STATES.includes(m.status);
  });
  if (openPrior.length) {
    add("open_loops",
      `Still open on this outcome: ${openPrior.join(", ")} — started and never closed.`);
  }

  /* 8 · HISTORY. The lowest band on purpose: it is the largest and the least
   *     actionable, so it is what the budget eats first. */
  if (priorMissions.length) {
    add("history", `Previous attempts on this outcome: ${priorMissions.join(", ")}.`);
    for (const id of priorMissions.slice(-3)) {
      const view = missionViews[id];
      if (!view) continue;
      const outcome = missionOutcome(view);
      add("history", `  · ${id}: ${outcome.state} — ${truncate(outcome.why, 200)}`);
    }
  }

  /* ── select ──────────────────────────────────────────────────────────────
   *
   * Dedupe first, across every band: the higher band keeps the line, because a
   * statement that is both a constraint and a learning is a constraint. Then
   * admit in band order — critical bands unconditionally, the rest while the
   * budget holds. */
  const order = new Map(CARRY_FORWARD_BANDS.map((b, i) => [b.id, i]));
  const critical = new Set(CARRY_FORWARD_BANDS.filter((b) => b.critical).map((b) => b.id));

  const seen = new Set();
  const unique = [];
  for (const c of candidates.slice().sort((x, y) => order.get(x.band) - order.get(y.band))) {
    const key = dedupeKey(c.key);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(c);
  }

  const ceiling = Number.isFinite(budgetChars) && budgetChars >= 0
    ? budgetChars
    : CARRY_FORWARD_BUDGET_CHARS;

  const admitted = [];
  const dropped = [];
  /* THE FRAME COUNTS AGAINST THE BUDGET.
   *
   * Measured: a block that reported "omitted to stay within the 4000-character
   * context budget" was itself 4371 characters. `spent` tracked only the
   * candidate lines while the header, the label, the omission notice and the
   * footer — around 370 characters — were printed outside the accounting. A
   * budget that excludes its own output is not a budget, and the number was
   * being shown to the founder as if it were.
   *
   * So everything this function can print is reserved up front. */
  let spent = FRAME_CHARS;
  if (unique.some((c) => isBeliefLine(c.text))) spent += BELIEF_LABEL.length + 1;
  for (const c of unique) {
    const cost = c.text.length + 1;
    if (critical.has(c.band) || spent + cost <= ceiling) {
      admitted.push(c);
      spent += cost;
    } else {
      dropped.push(c);
    }
  }

  /* A FIRST ATTEMPT WITH NOTHING BEHIND IT CARRIES NOTHING.
   *
   * The `objective` band is framing for the rows below it, not a row itself —
   * it says what the other lines are about. On its own it is a header with no
   * body, and a worker handed "Objective: X" and nothing else has been told
   * only what its own delegation already told it. The original law here was
   * "no 'previous attempts: none' header that reads like a warning"; this is
   * the same law, and it outranks the new band. */
  if (!admitted.some((c) => c.band !== "objective")) return "";

  const lines = [];
  let labelled = false;
  for (const c of admitted) {
    if (!labelled && isBeliefLine(c.text)) {
      lines.push(BELIEF_LABEL);
      labelled = true;
    }
    lines.push(c.text);
  }

  /* WHAT DID NOT FIT IS SAID OUT LOUD. A context block that quietly ends early
   * is indistinguishable from a company that knows nothing more, and the worker
   * cannot ask. This line is the difference between a bounded block and a
   * truncated one. */
  if (dropped.length) {
    lines.push(
      `(${dropped.length} lower-priority line${dropped.length === 1 ? "" : "s"} omitted to stay within `
      + `the ${ceiling}-character context budget. Nothing critical was dropped.)`);
  }

  const returning = priorMissions.length
    || (failure && !failure.unknown)
    || step?.last_error
    || step?.answered_escalation_id;

  return [
    "",
    "── Company context carried forward ──────────────────────────────────────",
    returning
      ? "This is not your first contact with this outcome. The lines below are rows from this company's"
      : "The lines below are rows from this company's",
    "own record, not advice. A worker session can disappear; the company's context does not.",
    ...lines,
    "────────────────────────────────────────────────────────────────────────",
  ].join("\n");
}

/* ── helpers ───────────────────────────────────────────────────────────────── */

/**
 * Verifiers this company has ALREADY PASSED, with the rows that prove it.
 *
 * Mirrors `deriveDoneWhen` in `super-agent.js` — same rule, same evidence bar
 * (`status === "verified"`, which is reachable only through an independent
 * Verdict). It is read here rather than imported because that function answers a
 * different question (which ONE verifier to use for a step) and returns a single
 * winner; this needs the whole set.
 */
function provenVerifiers(objectives = []) {
  const byVerifier = new Map();
  for (const o of objectives || []) {
    for (const s of o?.plan || []) {
      if (s?.status !== "verified" || !s?.done_when) continue;
      if (!byVerifier.has(s.done_when)) byVerifier.set(s.done_when, []);
      byVerifier.get(s.done_when).push({
        type: "verified_step",
        id: o.id,
        step: s.order,
        mission_id: s.mission_id || null,
      });
    }
  }
  return [...byVerifier.entries()]
    .sort((a, b) => (b[1].length - a[1].length) || a[0].localeCompare(b[0]))
    .map(([verifier, citations]) => ({ verifier, count: citations.length, citations: citations.slice(0, 5) }));
}

function dedupeCitations(citations) {
  const seen = new Set();
  const out = [];
  for (const c of citations || []) {
    if (!c) continue;
    const key = `${c.type}:${c.id}:${c.field || ""}:${c.step || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

function truncate(text, n) {
  const s = String(text ?? "").trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
