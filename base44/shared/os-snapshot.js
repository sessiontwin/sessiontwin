/**
 * The one read of company state.
 *
 * This function used to live inside `functions/workspace/entry.js`, which meant
 * the Company OS snapshot was reachable from exactly one place: a browser
 * session hitting that handler. The Super Agent runs on the cron tick, inside
 * `functions/advance`, and it needs the SAME state the founder's dashboard sees
 * — not a narrower query written for a manager, because two loaders drift and
 * then the manager acts on a company the founder cannot see.
 *
 * So it moved here, unchanged in behaviour, and both callers import it. The caps,
 * the ACL heal, the truncation honesty in `data_limits` — all of it is the code
 * that was already running; the only addition is Objective, which is the
 * management layer's own state and belongs in the same single call.
 */
import {
  OS_LOAD_CAPS,
  collectOpenPaymentApprovals,
  assembleOsMissions,
} from "./os-load.js";
import { canReadMission } from "./access.js";
import {
  reconcileIncompleteHires,
  syncWorkspaceAgentMembership,
  syncWorkspaceLedgerMembership,
} from "./hire-agent.js";
import { appendStep } from "./steps.js";
import { runtimeIdentity } from "./identity.js";

/** How many Objectives one workspace load will read. */
export const OBJECTIVE_CAP = 60;

/**
 * How much of the company's knowledge one load will read.
 *
 * Beliefs accumulate for the life of the workspace — that is the point of them —
 * so they are the one collection here with no natural ceiling, and an unbounded
 * read would make the dashboard slower every week the company runs. The Brain
 * uses them to check whether reality has contradicted something, which the most
 * recent rows answer as well as all of them.
 */
export const BELIEF_CAP = 120;

/** How many reasoning records the dashboard shows. Newest first; history is a row read, not a rollup. */
export const DELIBERATION_CAP = 40;

/** Founder-authored rules. A company with more than this many is telling us
 *  something about the product, not about the cap. */
export const POLICY_CAP = 60;

/**
 * HOW MANY VERDICTS PER MISSION THE GRADER IS ALLOWED TO SEE. It was one.
 *
 * `Verdict.filter({mission_id}, "-created_date", 1)` — newest by write time,
 * limit one — was the loader behind every verdict on this snapshot. `os-brief.js`
 * was then made to select deterministically among the rows it is handed, by
 * highest `attempt`, and to stamp `verdict_selection` on each card so a caller
 * can ask which row was taken and why. That selection was correct and it was
 * downstream of this: the set it chose from had already been narrowed by a
 * DIFFERENT rule, to exactly one row.
 *
 * The two rules are not the same row whenever a Verdict is written out of
 * attempt order — a backfill, or the repair path in `report/entry.js` that mints
 * a Verdict after the fact when a crash lands between the status write and
 * `Verdict.create`. Newest-by-`created_date` is a PROXY for highest-attempt, and
 * a proxy that disagrees with the thing it proxies is how a mission gets graded
 * on a superseded row.
 *
 * Measured in production on 2026-08-11, every mission card in the live workspace
 * read `rule=sole_verdict considered=1` — including missions with a retry
 * series. `considered` is the field that answers "how many verdicts existed",
 * and it was pinned at one by this query, for every mission, forever. A
 * provenance field can only be honest about the set it was handed.
 *
 * SO THE LOADER READS THE ATTEMPT SERIES AND THE SELECTOR DOES THE SELECTING.
 * `-created_date` is kept as the READ order rather than `-attempt`, for two
 * reasons: `created_date` is written by the store on every row while `attempt`
 * is not in the schema's `required`, so ordering on it is defined for every row;
 * and `billing.js` already reads the same rows the same way, so the OS and the
 * billing reconciliation cannot look at different sets of one mission's
 * verdicts. Ordering by the actual rule happens once, in `selectVerdicts`.
 *
 * TWENTY IS THE CEILING, AND IT IS REPORTED WHEN IT BITES. Twenty verdicts on
 * one mission is twenty verification rounds; the contract's repair budget stops
 * a mission long before that. But the cap is what re-creates the original defect
 * if it is silent — under truncation the dropped rows are the oldest-written,
 * which are USUALLY the lowest attempts and usually the ones the selector would
 * have discarded, and "usually" is exactly the word this file may not rely on.
 * So `data_limits.verdicts_truncated_missions` names every mission that hit it,
 * beside `missions_truncated` and `steps_truncated_missions`.
 *
 * `billing.js` reached this number first, for this reason, and wrote it down as
 * `BILLING_LOAD_CAPS.VERDICT_CAP` with a note that the OS loader had no
 * counterpart to borrow. Now it does. Borrowing it there is a one-line change in
 * another lane's file and is recorded rather than made;
 * `test/the-grader-sees-the-rows-that-exist.test.js` asserts the two numbers are
 * equal, so the drift that comment warns about fails a test instead of shipping.
 */
export const VERDICT_CAP = 20;

/**
 * THE ONE VERDICT READ. Three call sites used to do this three ways.
 *
 * `os-snapshot.js` took one row per mission newest-first; `workspace/entry.js`'s
 * `mission_detail` took one row and handed `[verdict]` to `buildMissionControl`,
 * so the detail card reported `considered: 1` about a mission with a retry
 * series; `advance/entry.js` took one row as `lastVerdict` and briefed the
 * WORKER on it, which is the one of the three that changes what gets built
 * rather than what gets displayed. Three loaders with three rules is the same
 * shape of defect the selector was written to fix, one directory up.
 *
 * Returns the rows flat, unordered — ordering is `selectVerdicts`'s job and
 * doing it here would be a fourth rule. `truncated_missions` is the admission
 * that goes with them.
 *
 * A FAILING READ IS NOT CAUGHT, and that is deliberate. Every optional entity in
 * this file degrades to an empty list, and the first draft of this function did
 * the same — but a verdict is not an optional decoration, it is the grader.
 * `missionVerdict` prefers a Verdict's `passed: false` over a snapshot's
 * `verified: true`, so a swallowed read error would drop the row that says FAIL
 * and let the snapshot's own claim stand: a card flipping to PASS because a
 * query hiccuped. That is the flattering default §38 exists to forbid, and none
 * of the three call sites this replaces swallowed it either. It throws, as they
 * did.
 *
 * A `Verdict` entity that is not deployed at all IS empty — nothing can have
 * written a row to it — so that one case is answered rather than caught.
 *
 * Truncation is a separate sentence from both: "we did not read them" and "there
 * were more than twenty" are different claims and only one of them is about the
 * data.
 *
 * @param {object} sr service-role client
 * @param {string[]} missionIds
 * @param {number} [cap]
 * @returns {Promise<{verdicts: object[], truncated_missions: string[]}>}
 */
export async function loadVerdictsForMissions(sr, missionIds = [], cap = VERDICT_CAP) {
  const ids = (Array.isArray(missionIds) ? missionIds : []).filter(Boolean);
  if (!ids.length || !sr?.entities?.Verdict?.filter) {
    return { verdicts: [], truncated_missions: [] };
  }

  const lists = await Promise.all(ids.map((id) => (
    sr.entities.Verdict.filter({ mission_id: id }, "-created_date", cap)
  )));

  const verdicts = [];
  const truncated_missions = [];
  ids.forEach((id, i) => {
    const rows = lists[i] || [];
    if (rows.length >= cap) truncated_missions.push(id);
    for (const v of rows) verdicts.push(v);
  });
  return { verdicts, truncated_missions };
}

/** Union of the workspace's live members with the acting email. */
export function memberEmailsList(workspace, userEmail) {
  const members = new Set(workspace.member_emails || []);
  if (userEmail) members.add(userEmail);
  if (workspace.owner_email) members.add(workspace.owner_email);
  return [...members];
}

/** Load missions, approvals, verdicts, steps, hired agents and objectives for OS rollup. */
export async function loadWorkspaceOSData(sr, workspaceId, windowHours, workspace = null, readerEmail = null) {
  const {
    MISSION_CAP, STEP_CAP, CASE_CAP, AGENT_CAP, AWAITING_CAP, PAYMENT_APPROVAL_CAP,
  } = OS_LOAD_CAPS;

  const ws = workspace || await sr.entities.Workspace.get(workspaceId).catch(() => null);
  const memberEmails = ws
    ? memberEmailsList(ws, ws.owner_email)
    : [];

  // Heal incomplete hires + stale denormalized ACLs before any user-facing rollup.
  let acl_heal = null;
  if (ws) {
    const identity = await runtimeIdentity().catch(() => null);
    await reconcileIncompleteHires(sr, ws, {
      appendStepFn: appendStep,
      identity,
    }).catch(() => null);
    let agentHeal = null;
    let ledgerHeal = null;
    let agentHealError = false;
    let ledgerHealError = false;
    const epoch = Number(ws.acl_epoch) || 0;
    try {
      // Skip full agent sweep when nothing is stale (OS load is hot path).
      const staleAgents = await sr.entities.Agent.filter(
        { workspace_id: ws.id, acl_epoch: { $ne: epoch } },
        "-hired_at",
        1,
      ).catch(() => []);
      agentHeal = staleAgents.length
        ? await syncWorkspaceAgentMembership(sr, ws)
        : { stable: true, truncated: false, updated: 0, scanned: 0, epoch };
    } catch {
      agentHealError = true;
    }
    try {
      const [staleMissions, staleApprovals, staleStreams] = await Promise.all([
        sr.entities.Mission.filter(
          { workspace_id: ws.id, acl_epoch: { $ne: epoch } },
          "-created_date",
          1,
        ).catch(() => []),
        sr.entities.Approval?.filter
          ? sr.entities.Approval.filter(
            { workspace_id: ws.id, acl_epoch: { $ne: epoch } },
            "-created_date",
            1,
          ).catch(() => [])
          : Promise.resolve([]),
        sr.entities.Stream?.filter
          ? sr.entities.Stream.filter(
            { workspace_id: ws.id, acl_epoch: { $ne: epoch } },
            "-created_date",
            1,
          ).catch(() => [])
          : Promise.resolve([]),
      ]);
      ledgerHeal = (staleMissions.length || staleApprovals.length || staleStreams.length)
        ? await syncWorkspaceLedgerMembership(sr, ws)
        : {
          stable: true,
          truncated: false,
          missions: 0,
          approvals: 0,
          contracts: 0,
          steps: 0,
          verdicts: 0,
          checkpoints: 0,
          streams: 0,
          epoch,
        };
    } catch {
      ledgerHealError = true;
    }
    acl_heal = {
      agents_truncated: agentHealError || agentHeal?.truncated === true,
      ledger_truncated: ledgerHealError || ledgerHeal?.truncated === true,
      stable: !agentHealError && !ledgerHealError
        && agentHeal?.stable !== false
        && ledgerHeal?.stable !== false,
      epoch: agentHeal?.epoch ?? ledgerHeal?.epoch ?? null,
      error: agentHealError || ledgerHealError,
    };
  }

  const [
    probe, awaitingExtra, caseProbe, agentProbe, repositoryProbe, paymentGate, objectiveProbe, planProbe,
    beliefProbe, deliberationProbe, policyProbe,
  ] = await Promise.all([
    sr.entities.Mission.filter({ workspace_id: workspaceId }, "-created_date", MISSION_CAP + 1),
    sr.entities.Mission.filter(
      { workspace_id: workspaceId, status: "awaiting_approval" },
      "-created_date",
      AWAITING_CAP,
    ).catch(() => []),
    sr.entities.CustomerCase?.filter
      ? sr.entities.CustomerCase.filter({ workspace_id: workspaceId }, "-last_message_at", CASE_CAP + 1).catch(() => [])
      : Promise.resolve([]),
    sr.entities.Agent?.filter
      ? sr.entities.Agent.filter({ workspace_id: workspaceId }, "-hired_at", AGENT_CAP + 1).catch(() => [])
      : Promise.resolve([]),
    /* THE REPOSITORIES THIS COMPANY IS. Loaded because the planner needs them.
     *
     * `deriveDoneWhen` picks a verifier only from verifiers this workspace has
     * already passed, so a founder's FIRST objective had none — the pool is empty
     * on a new company, and the step went out with `done_when: null`. Them first
     * objective therefore could not close on evidence, which is the one thing the
     * product promises. The repository row already carries `language`,
     * `framework`, `package_manager` and `has_tests`, observed from the real
     * repository; that is an honest source for a verifier, and it is theirs rather
     * than borrowed from another company's history.
     *
     * Same defensive shape as the entities around it: a plane where Repository is
     * not deployed degrades to "no repositories", never to a 500. */
    sr.entities.Repository?.filter
      ? sr.entities.Repository.filter({ workspace_id: workspaceId }, "-created_date", 20).catch(() => [])
      : Promise.resolve([]),
    collectOpenPaymentApprovals(sr, {
      workspaceId,
      memberEmails,
      cap: PAYMENT_APPROVAL_CAP,
    }),
    // Objective is the newest entity in the system and may not be deployed yet.
    // An undeployed entity must degrade to "no objectives", never to a 500 that
    // takes the whole dashboard down with it.
    sr.entities.Objective?.filter
      ? sr.entities.Objective.filter({ workspace_id: workspaceId }, "-created_date", OBJECTIVE_CAP + 1).catch(() => [])
      : Promise.resolve([]),
    // Plans, for the same reason and with the same degradation. They are loaded
    // beside objectives rather than derived from them because the judgment queue
    // needs to know how many missions an objective actually produced, and a
    // count stored on the objective would be a rollup that drifts from the plan
    // that owns the truth.
    sr.entities.Plan?.filter
      ? sr.entities.Plan.filter({ workspace_id: workspaceId }, "-created_date", OBJECTIVE_CAP + 1).catch(() => [])
      : Promise.resolve([]),
    // What the company knows, and why it decided what it decided. Newest
    // entities in the system, so the same degradation rule as Objective above:
    // an undeployed entity must cost the founder the Brain's section of the
    // dashboard and never the dashboard.
    //
    // Both are read-only inputs to a rollup — nothing downstream writes them —
    // so an empty result is honest rather than dangerous: the Brain view then
    // reports what it can from live rows and says UNKNOWN for the rest.
    sr.entities.Belief?.filter
      ? sr.entities.Belief.filter({ workspace_id: workspaceId }, "-created_date", BELIEF_CAP + 1).catch(() => [])
      : Promise.resolve([]),
    sr.entities.Deliberation?.filter
      ? sr.entities.Deliberation.filter({ workspace_id: workspaceId }, "-created_date", DELIBERATION_CAP + 1).catch(() => [])
      : Promise.resolve([]),
    /* The founder's own rules. Loaded beside the work they govern, and with the
     * same degradation as Objective: an undeployed entity means "no policies",
     * never a 500 that takes the dashboard down.
     *
     * EVERY status, retired included — this is the screen, and a rule the
     * founder withdrew is history the user is entitled to see. Each row carries its
     * own `status`, so the reader narrows rather than the query.
     *
     * This comment used to read "Active only — a retired rule is history, and
     * history belongs on the screen, not in the tick", which described a
     * narrowing this selector has never performed. It was describing the OTHER
     * reader: `super-agent-tick.js` runs its own `Policy.filter` with
     * `status: "active"` and a cap of 50 against this one's 60. Two queries for
     * one set of rules, and the comment on this one had drifted onto the rule
     * used by the other. The tick's query is a sibling lane's file and is
     * recorded here rather than changed.
     *
     * What consumes the difference now states it: `brain.knowledge_counted.
     * policy` reports `founder_policy_rows` and `founder_policy_rows_active`
     * separately, so "the company operates by this rule" and "this rule exists"
     * are two numbers with two names. */
    sr.entities.Policy?.filter
      ? sr.entities.Policy.filter({ workspace_id: workspaceId }, "-created_date", POLICY_CAP + 1).catch(() => [])
      : Promise.resolve([]),
  ]);

  const assembled = assembleOsMissions({
    recentMissions: probe,
    awaitingMissions: awaitingExtra || [],
    paymentApprovals: paymentGate.approvals,
    workspaceId,
    missionCap: MISSION_CAP,
  });
  let missions = assembled.missions;
  if (readerEmail && ws) {
    missions = missions.filter((m) => canReadMission(m, readerEmail, ws));
  }
  const missionIds = missions.map((m) => m.id);

  const hasCases = Boolean(sr.entities.CustomerCase?.filter);
  const hasAgents = Boolean(sr.entities.Agent?.filter);
  const hasEnvironments = Boolean(sr.entities.Environment?.filter);
  const customerCases = hasCases ? (caseProbe || []).slice(0, CASE_CAP) : [];
  const agents = hasAgents ? (agentProbe || []).slice(0, AGENT_CAP) : [];
  const objectives = (objectiveProbe || []).slice(0, OBJECTIVE_CAP);
  const plans = (planProbe || []).slice(0, OBJECTIVE_CAP);
  const beliefs = (beliefProbe || []).slice(0, BELIEF_CAP);
  const deliberations = (deliberationProbe || []).slice(0, DELIBERATION_CAP);
  const policies = (policyProbe || []).slice(0, POLICY_CAP);

  const [approvalsByMission, verdictLoad, stepsByMissionList, caseMessages, environments] = await Promise.all([
    missionIds.length
      ? Promise.all(missionIds.map((id) => sr.entities.Approval.filter({ mission_id: id }, "-created_date", 30)))
      : [],
    loadVerdictsForMissions(sr, missionIds),
    missions.length
      ? Promise.all(missions.map((m) => (
        m._os_payment_stub
          ? Promise.resolve([])
          : sr.entities.Step.filter({ mission_id: m.id }, "-seq", STEP_CAP)
      )))
      : [],
    hasCases && sr.entities.CaseMessage?.filter
      ? sr.entities.CaseMessage.filter({ workspace_id: workspaceId }, "-created_date", 200).catch(() => [])
      : [],
    hasEnvironments
      ? sr.entities.Environment.filter({ workspace_id: workspaceId }, "-last_seen_at", 40).catch(() => [])
      : Promise.resolve([]),
  ]);

  // Union: mission-scoped approvals + workspace payment gates (dedupe by id)
  const approvalById = new Map();
  for (const a of approvalsByMission.flat()) {
    if (a?.id) approvalById.set(a.id, a);
  }
  for (const a of paymentGate.approvals) {
    if (a?.id) approvalById.set(a.id, a);
  }
  const readableMissionIds = new Set(missionIds);
  const approvals = [...approvalById.values()].filter((a) => {
    if (!a?.mission_id) return false;
    return readableMissionIds.has(a.mission_id);
  });

  /* The verdicts this reader may actually read. `loadVerdictsForMissions` was
   * given `missionIds`, which is already ACL-filtered, so this filter is a belt
   * on a brace — kept because the union above does the same for approvals and a
   * reader-scoped snapshot should not depend on one of the two staying true. */
  const verdicts = verdictLoad.verdicts.filter((v) => readableMissionIds.has(v.mission_id));
  const verdicts_truncated_missions = verdictLoad.truncated_missions
    .filter((id) => readableMissionIds.has(id));

  const stepsByMission = {};
  const steps_truncated_missions = [];
  missions.forEach((m, i) => {
    const newestFirst = stepsByMissionList[i] || [];
    stepsByMission[m.id] = newestFirst.slice().reverse();
    if (newestFirst.length >= STEP_CAP) steps_truncated_missions.push(m.id);
  });

  const repositories = Array.isArray(repositoryProbe) ? repositoryProbe : [];

  return {
    missions,
    approvals,
    verdicts,
    stepsByMission,
    customerCases,
    caseMessages: caseMessages || [],
    agents,
    environments: environments || [],
    objectives,
    plans,
    beliefs,
    deliberations,
    policies,
    repositories,
    windowHours,
    data_limits: {
      missions_cap: MISSION_CAP,
      missions_loaded: missions.length,
      missions_truncated: probe.length > MISSION_CAP,
      awaiting_approval_loaded: (awaitingExtra || []).length,
      payment_approvals_loaded: paymentGate.approvals.length,
      payment_approvals_truncated: paymentGate.truncated,
      payment_approvals_source: paymentGate.source,
      payment_stub_missions: assembled.payment_stub_missions,
      steps_per_mission_cap: STEP_CAP,
      steps_truncated_missions,
      /* How many Verdict rows per mission the grader was allowed to see, how
       * many it got, and which missions had more than it was shown. Reported
       * beside the steps for the same reason: a grade derived from a truncated
       * verdict series is a grade over part of the series, and a founder who is
       * not told that reads it as the whole one. `verdicts_loaded` is a real
       * count of real rows — 0 means "no mission has been graded", which is a
       * finding, not an absence. */
      verdicts_per_mission_cap: VERDICT_CAP,
      verdicts_loaded: verdicts.length,
      verdicts_truncated_missions,
      cases_cap: CASE_CAP,
      cases_loaded: customerCases.length,
      cases_truncated: (caseProbe || []).length > CASE_CAP,
      agents_cap: AGENT_CAP,
      agents_loaded: agents.length,
      agents_truncated: (agentProbe || []).length > AGENT_CAP,
      objectives_cap: OBJECTIVE_CAP,
      objectives_loaded: objectives.length,
      objectives_truncated: (objectiveProbe || []).length > OBJECTIVE_CAP,
      plans_loaded: plans.length,
      plans_truncated: (planProbe || []).length > OBJECTIVE_CAP,
      // Truncation is reported for the company's knowledge for the same reason
      // it is reported for everything else: a Brain view built on a truncated
      // read is a view of part of the company, and a founder who is not told
      // that will read it as all of it.
      beliefs_cap: BELIEF_CAP,
      beliefs_loaded: beliefs.length,
      beliefs_truncated: (beliefProbe || []).length > BELIEF_CAP,
      deliberations_cap: DELIBERATION_CAP,
      deliberations_loaded: deliberations.length,
      deliberations_truncated: (deliberationProbe || []).length > DELIBERATION_CAP,
      policies_cap: POLICY_CAP,
      policies_loaded: policies.length,
      policies_truncated: (policyProbe || []).length > POLICY_CAP,
      acl_heal_truncated: Boolean(acl_heal && !acl_heal.stable),
      acl_heal,
    },
  };
}
