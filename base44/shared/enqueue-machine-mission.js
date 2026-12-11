/**
 * Create a CLI mission that waits for a linked machine to claim it.
 * Used by report `enqueue` and workspace `start_machine_mission`.
 *
 * Employee ≠ Worker ≠ Tool — executor is the tool; environment_id is the worker.
 *
 * This file is also where Mission tenancy is enforced, because it is the only
 * place it CAN be. `Mission.rls.create` is `false`: Base44's rule language
 * matches `data.*` on the row being written against `{{user.*}}` and has no
 * join, so no rule can ask whether a workspace_id is one the caller belongs to.
 * A rule that pins only `owner_email` looks like a tenancy check and is not —
 * it constrains who the row claims to belong to and leaves workspace_id, the
 * member ACL, status and the lease pair free. So the rule refuses the write
 * outright and `assertMissionTenancy` below does the join against the live
 * Workspace row instead.
 */
import { buildMissionRoute, missionFieldsFromRoute } from "./mission-router.js";
import {
  resolveMachineExecutor,
  WORKSPACE_DEFAULT_CLI_EXECUTOR,
} from "./execution-environment.js";
import { createControlStore } from "./control-store.js";
import { isWorkspaceMember } from "./access.js";
import { doneWhenCheckDescription, resolveDoneWhen } from "./done-when-vocabulary.js";
import { machineMissionUiState, normalizeRepoId } from "./machine-claim.js";

const DEFAULT_CHECK = {
  id: "local-done",
  description: "Local runtime reported a verified outcome",
  kind: "artifact_exists",
  spec: { name: "local_verdict" },
};

/**
 * Fields the caller may never choose. `status` decides what the dashboard
 * reports; `workspace_id` + `workspace_member_emails` ARE the tenancy and the
 * team-read ACL; the lease pair decides who may run the row. All server-derived.
 *
 * Enforced by `stripServerDerived`, which is applied to anything built from
 * caller input before it is spread into a Mission row.
 */
export const SERVER_DERIVED_MISSION_FIELDS = Object.freeze([
  "status",
  "workspace_id",
  "workspace_member_emails",
  "acl_epoch",
  "kind",
  "leased_at",
  "lease_holder",
  "cursor",
  "attempts",
  "owner_email",
  "is_public",
  "original_owner_email",
]);

function normEmail(email) {
  return String(email || "").trim().toLowerCase();
}

/**
 * Drop every server-derived key from a bag built out of caller input.
 *
 * The route manifest carries none of them today. That is the point: this makes
 * "today" checkable instead of remembered, so a future router field named
 * `status` cannot quietly become a way to declare a mission complete.
 *
 * @param {Record<string, unknown>} fields
 */
export function stripServerDerived(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) {
    if (!SERVER_DERIVED_MISSION_FIELDS.includes(k)) out[k] = v;
  }
  return out;
}

/**
 * The team-read ACL, derived from the live Workspace row rather than trusted
 * from the caller. Anything the caller passed that is not a live member is
 * dropped — an injected address here would be a self-granted read, because
 * `Mission.rls.read` matches on exactly this column.
 *
 * @param {object} workspace live Workspace row
 * @param {string} ownerEmail the acting principal
 * @param {string[]} [callerSupplied] ignored except as an ordering hint
 */
export function deriveMissionMembers(workspace, ownerEmail, callerSupplied = []) {
  const live = new Map();
  const add = (e) => {
    const norm = normEmail(e);
    if (norm && !live.has(norm)) live.set(norm, String(e).trim());
  };
  if (workspace?.owner_email) add(workspace.owner_email);
  for (const m of workspace?.member_emails || []) add(m);
  // Keep the caller's spelling where it names a live member; drop the rest.
  const ordered = [];
  for (const c of Array.isArray(callerSupplied) ? callerSupplied : []) {
    const norm = normEmail(c);
    if (live.has(norm) && !ordered.includes(live.get(norm))) ordered.push(live.get(norm));
  }
  for (const v of live.values()) if (!ordered.includes(v)) ordered.push(v);
  return ordered;
}

/**
 * Tenancy gate for every Mission write that starts from caller input.
 *
 * Base44's rule language cannot express this — it sees only `data.*` on the row
 * being written plus `{{user.*}}`, with no join to Workspace — so `Mission.rls.create`
 * is `false` and this function is the enforcement point instead. Fail closed:
 * a workspace with no owner and no members is a workspace nobody is a member of.
 *
 * @param {object} workspace live Workspace row (already fetched under service role)
 * @param {string} ownerEmail the acting principal the row will be bound to
 * @returns {{ ok: true, members: string[] } | { ok: false, error: string, status: number }}
 */
export function assertMissionTenancy(workspace, ownerEmail, callerSupplied = []) {
  if (!workspace?.id) {
    return { ok: false, error: "workspace is required", status: 400 };
  }
  if (!normEmail(ownerEmail)) {
    return { ok: false, error: "owner_email is required", status: 400 };
  }
  if (!isWorkspaceMember(workspace, ownerEmail)) {
    return {
      ok: false,
      error: "forbidden — owner_email is not a live member of this workspace",
      status: 403,
    };
  }
  return { ok: true, members: deriveMissionMembers(workspace, ownerEmail, callerSupplied) };
}

/**
 * Which repository a piece of MANAGED work runs against — one answer, here,
 * beside the rule that requires one.
 *
 * Managed work is work no human is choosing a checkout for: a Super Agent
 * delegating a plan step, Customer Operations dispatching a reported defect.
 * Both used to reach the funnel with `repo: null` and get a 400 written for a
 * caller, and each was one edit away from inventing its own idea of a default.
 *
 * The order is the only one that is honest:
 *
 *   0. what the WORK named — a plan step carried from a backlog document whose
 *      first line is `repo:`. The founder said it in writing; nothing here
 *      outranks that. Ignored unless it is a real `owner/name`, because the
 *      funnel and the allowlist both need one and a bare project name would
 *      turn their sentence into a 400 the user did not write;
 *   1. the employee's own binding — the closest thing to a person who knows;
 *   2. the workspace's SOLE registered repository — one candidate is not a
 *      choice;
 *   3. null. Two candidates and nothing choosing is not a tie to be broken by
 *      whichever row sorted first. A worker in a checkout nobody picked is the
 *      failure the repo rule exists to prevent, so the refusal travels up and
 *      the founder is asked.
 *
 * @returns {Promise<string|null>} `owner/name`, or null when nothing names one
 */
export async function resolveManagedRepo(sr, { workspaceId, agentRow = null, preferred = null } = {}) {
  const named = normalizeRepoId(preferred);
  if (named) return String(preferred).trim().slice(0, 200);
  if (agentRow && agentRow.workspace_id === workspaceId && agentRow.repo) {
    return String(agentRow.repo).slice(0, 200);
  }
  if (!workspaceId || !sr?.entities?.Repository?.filter) return null;
  const repos = await sr.entities.Repository
    .filter({ workspace_id: workspaceId, status: "active" }, "-created_date", 2)
    .catch(() => []);
  return (repos || []).length === 1 ? repos[0].full_name : null;
}

export async function enqueueMachineMission(sr, {
  workspace,
  ownerEmail,
  members,
  goal,
  title = null,
  agentId = null,
  environmentId = null,
  repo = null,
  path = null,
  doneWhen = null,
  doneWhenPolicy = "quarantine",
  executor = null,
  agentExecutorUri = null,
  appendStep,
  identity = null,
  dedupeKey = null,
  now = new Date().toISOString(),
}) {
  const trimmed = String(goal || "").trim();
  if (!trimmed) return { ok: false, error: "goal is required", status: 400 };
  if (!workspace?.id) return { ok: false, error: "workspace is required", status: 400 };
  if (typeof appendStep !== "function") {
    return { ok: false, error: "appendStep required", status: 500 };
  }

  // G-4, the shared half. Every enqueue route in the product funnels through
  // here, which makes this the one place that can promise a property about all
  // of them: whatever a caller passed as `doneWhen`, the Contract this function
  // writes never carries free-form command text in the position a machine reads
  // back as something to run.
  //
  // Two policies, and NEITHER can produce an executable wire string:
  //   · "refuse"     — nothing is written at all. Used by the request boundary
  //                    (functions/report), which owes an untrusted caller a 4xx
  //                    rather than a silently-downgraded mission.
  //   · "quarantine" — the default, for the server-authored callers (the GitHub
  //                    webhook's prose, a customer-case bridge, a UI Start).
  //                    The text is recorded under a prefix `doneWhenFromContract`
  //                    cannot parse, so it survives as evidence and dies as an
  //                    instruction, and the machine falls back to its own
  //                    locally-authored default verifier.
  const doneWhenCheck = doneWhenCheckDescription(doneWhen, DEFAULT_CHECK.description);

  // Tenancy, re-checked here and not only in the handler. `Mission.rls.create`
  // is `false` because the rule language has no join to Workspace, which makes
  // this the only place the check can live — so it lives on the shared path
  // every enqueue route goes through, not once per caller.
  //
  // It runs BEFORE every refusal about the request's contents — see the repo
  // block below for the ordering law and the defect that motivated writing it
  // down. `done_when` moved under this line for the same reason it did.
  const tenancy = assertMissionTenancy(workspace, ownerEmail, members);
  if (!tenancy.ok) return tenancy;
  const liveMembers = tenancy.members;

  if (doneWhenPolicy === "refuse" && doneWhenCheck.rejected) {
    const refusal = resolveDoneWhen(doneWhen);
    return {
      ok: false,
      status: 400,
      error: doneWhenCheck.rejected.why,
      accepted: doneWhenCheck.rejected.accepted,
      blocked: refusal.ok ? null : refusal.blocked,
      done_when_rejected: doneWhenCheck.rejected,
    };
  }

  /* REPO IS REQUIRED — AND THE ANSWER COMES AFTER THE AUTHORIZATION ANSWER.
   *
   * The rule is right and stays: a machine mission with no `owner/name` is
   * claimable by any linked checkout, so the funnel fails closed on it.
   *
   * WHERE it is asked is the part that was wrong. Shipped above the tenancy
   * check, it answered first — and a caller who is not a member of this
   * workspace was told "repo is required" (400) instead of "forbidden" (403).
   * Two consequences, and the second is why this is not cosmetic:
   *
   *   · A stranger learns the shape of a request they may not make. The refusal
   *     is a form-validation hint handed out before anyone asked whether the
   *     caller exists here.
   *   · `mission-rls-tenancy.test.js` — the guard that exists to prove
   *     authorization runs first — could no longer fire. It asserts 403 and saw
   *     400, which is this repository's rule 11 exactly: a check that quietly
   *     stopped being a check, because something harmless-looking was placed in
   *     front of it.
   *
   * The ordering law for this function, stated once so the next edit keeps it:
   * identity and membership answers (403) come before any answer about the
   * CONTENTS of the request (400). `goal`/`workspace`/`appendStep` above are the
   * bounded exception — without them there is no request to authorize at all. */
  const repoId = normalizeRepoId(repo);
  if (!repoId) {
    return {
      ok: false,
      error: "repo is required for machine_queue missions (owner/name)",
      status: 400,
    };
  }

  const resolvedExecutor = resolveMachineExecutor({
    bodyExecutor: executor,
    agentExecutorUri,
    workspaceDefault: WORKSPACE_DEFAULT_CLI_EXECUTOR,
  });

  const route = await buildMissionRoute(sr, {
    goal: trimmed,
    workspace_id: workspace.id,
    repo: repo || undefined,
    executor: resolvedExecutor,
  });
  if (route.source !== "cli") {
    return {
      ok: false,
      error: `executor must resolve to a local CLI route (got source=${route.source})`,
      status: 400,
      route,
    };
  }

  /* THE ROUTER'S VERDICT, READ FROM THE FIELD THE ROUTER WRITES IT IN.
   *
   * `buildMissionRoute` is the confused-deputy guard: a workspace may only name
   * a repository it has registered. It says so by setting `ok: false` and
   * `repo_allowed: false`. Until this check existed, the only thing read here
   * was `route.source` — a DIFFERENT property of the same object, and one that
   * is `"cli"` whether the repo was allowed or not. So the guard ran, computed
   * the refusal, returned it, and the caller proceeded; `repo` is not a
   * server-derived field, so the refused repository landed on the Mission row
   * and travelled to a linked machine as the repo to check out.
   *
   * The contradiction was inside one file: `workspace/entry.js` `route_mission`
   * — the PREVIEW of exactly this decision — already did `if (!route.ok) return
   * 403`. Preview refused and Start allowed, for identical input.
   *
   * 403, not 400, so the two agree: this is an authorization answer about a
   * resource, not a malformed request. `repo_allowed` is named separately in
   * the response because it is the reason, and a refusal the caller cannot
   * investigate is a dead end.
   *
   * Fail closed on a router that answered nothing: a manifest with no verdict
   * is not a permission.
   */
  if (route.ok !== true || route.repo_allowed === false) {
    return {
      ok: false,
      status: 403,
      error: route.error || "route refused",
      repo_allowed: route.repo_allowed === true,
      route,
    };
  }

  // Route fields are stripped of anything server-derived AND spread FIRST, so
  // the block below always wins. A route manifest is built from caller input;
  // status, tenancy, ACL and the lease pair are not negotiable.
  const missionFields = {
    goal: trimmed,
    title: String(title || trimmed).trim().slice(0, 120),
    ...stripServerDerived(missionFieldsFromRoute(route)),
    summary: "Queued — waiting for linked machine to claim",
    created_date: now,
    // ── server-derived, caller-unreachable ───────────────────────────────
    status: "running",
    owner_email: ownerEmail,
    workspace_id: workspace.id,
    workspace_member_emails: liveMembers,
    acl_epoch: Number(workspace.acl_epoch) || 0,
    kind: "machine_queue",
    cursor: 0,
    attempts: 0,
    leased_at: null,
    lease_holder: null,
  };
  if (agentId) missionFields.agent_id = String(agentId);
  if (environmentId) missionFields.environment_id = String(environmentId);
  if (path && path !== ".") missionFields.path = String(path);

  // Queue write goes through ControlStore so a dedupeKey gets the idempotent
  // enqueue path (deterministic post-create sweep; duplicates are refused).
  const store = createControlStore(sr);
  const queued = await store.enqueue("machine_queue", missionFields, { dedupeKey });
  if (!queued.ok || !queued.id) {
    return { ok: false, error: queued.error || "mission create returned no id", status: queued.status || 500 };
  }
  if (!queued.created) {
    // Another writer owns this dedupe_key. Hand back the winner; do not create a
    // second Contract or a duplicate plan Step for the same work item.
    const winner = queued.value || null;
    const [existingContract] = (await sr.entities.Contract.filter(
      { mission_id: queued.id },
      "-created_date",
      1,
    ).catch(() => [])) || [];
    return {
      ok: true,
      deduped: true,
      mission: winner,
      contract: existingContract || null,
      route,
      mission_id: queued.id,
      contract_id: existingContract?.id || winner?.contract_id || null,
      /* DERIVED FROM THE WINNER, not asserted about it. This was the literal
       * `{ state: "ready", label: "Ready" }` — and on this branch it is the one
       * place in the funnel where the literal could be wrong about a row that
       * exists: the winner is somebody else's live mission, and it may already
       * be leased and running. `machineMissionUiState(null)` answers "Unknown",
       * which is the honest word for a dedupe whose winner we could not read. */
      ui: machineMissionUiState(winner),
    };
  }
  const mission = queued.value || { ...missionFields, id: queued.id };

  const contract = await sr.entities.Contract.create({
    mission_id: mission.id,
    owner_email: ownerEmail,
    workspace_member_emails: liveMembers,
    workspace_id: workspace.id,
    acl_epoch: Number(workspace.acl_epoch) || 0,
    checks: [{
      ...DEFAULT_CHECK,
      // Never `${doneWhen}` — a recognised value is stored as its verifier NAME
      // and an unrecognised one under the quarantine prefix. See above.
      description: doneWhenCheck.description,
    }],
    budget: { max_attempts: 8, max_steps: 200 },
    frozen_at: now,
  });
  await sr.entities.Mission.update(mission.id, { contract_id: contract.id });

  await appendStep(sr, {
    mission_id: mission.id,
    owner_email: ownerEmail,
    workspace_member_emails: liveMembers,
    workspace_id: workspace.id,
    acl_epoch: Number(workspace.acl_epoch) || 0,
    kind: "plan",
    title: "Queued — waiting for linked machine",
    detail: [
      `Tool: ${route.executor}`,
      `Verifier: ${route.verifier}`,
      route.repo ? `Repo: ${route.repo}` : "Repo: (any linked machine on this workspace)",
      environmentId ? `Environment: ${environmentId}` : null,
      doneWhenCheck.verifier ? `Done when: ${doneWhenCheck.verifier}` : null,
      // A quarantined done_when is stated in the ledger rather than dropped.
      // A refusal nobody can see is a refusal that will be re-introduced.
      doneWhenCheck.rejected
        ? `Done when: not honoured — ${doneWhenCheck.rejected.why}. The machine will use its own default verifier.`
        : null,
      agentId ? `Employee: ${agentId}` : null,
      "Linked Execution Worker will claim — keep the local worker running.",
    ].filter(Boolean).join("\n"),
    payload: {
      source: "cli",
      machine_queue: true,
      route,
      agent_id: agentId || null,
      environment_id: environmentId || null,
      // The verifier name, never the caller's string.
      done_when: doneWhenCheck.verifier,
      done_when_rejected: doneWhenCheck.rejected,
    },
  }, identity);

  return {
    ok: true,
    mission,
    contract,
    route,
    mission_id: mission.id,
    contract_id: contract.id,
    done_when: doneWhenCheck.verifier,
    done_when_rejected: doneWhenCheck.rejected,
    /* The row this function just wrote, put through the one derivation rather
     * than described by hand. It still reads Ready — the repo guard above is
     * what makes that true, and this is now the sentence that would stop being
     * "Ready" if the guard ever stopped holding. */
    ui: machineMissionUiState(mission),
  };
}
