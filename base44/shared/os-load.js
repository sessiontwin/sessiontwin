/**
 * OS data loading — truncation-safe collection of founder-blocking payment gates.
 * Extracted so adversarial tests can prove no open payment approval is lost.
 */

/**
 * Local copy — avoid importing founder-orchestrator (cycle risk).
 * MUST equal FOUNDER_BLOCKING_APPROVAL_KINDS there; `test/super-agent.test.js`
 * fails if the two lists drift, because a gate the loader does not know about
 * is a founder decision that silently never loads.
 */
export const FOUNDER_BLOCKING_KINDS_LOCAL = Object.freeze(["payment", "judgment"]);

function isFounderBlockingApproval(approval) {
  if (!approval || approval.answered) return false;
  return FOUNDER_BLOCKING_KINDS_LOCAL.includes(approval.kind);
}

export const OS_LOAD_CAPS = {
  MISSION_CAP: 80,
  STEP_CAP: 120,
  CASE_CAP: 60,
  AGENT_CAP: 100,
  AWAITING_CAP: 80,
  /** Hard ceiling for unanswered payment approvals per workspace. */
  PAYMENT_APPROVAL_CAP: 200,
};

/**
 * Merge mission rows by id (later sources do not overwrite earlier).
 * @param {...object[]} lists
 */
export function mergeMissionsById(...lists) {
  const byId = new Map();
  for (const list of lists) {
    for (const m of list || []) {
      if (m?.id && !byId.has(m.id)) byId.set(m.id, m);
    }
  }
  return [...byId.values()];
}

/**
 * From a bag of approvals + missions, ensure every founder-blocking payment
 * approval has its mission present (stubbed if missing).
 *
 * @param {object[]} approvals
 * @param {object[]} missions
 * @param {string} workspaceId
 */
export function ensureMissionsForPaymentApprovals(approvals, missions, workspaceId) {
  const byId = new Map(missions.map((m) => [m.id, m]));
  const stubs = [];
  for (const a of approvals.filter(isFounderBlockingApproval)) {
    if (!a.mission_id || byId.has(a.mission_id)) continue;
    // The stub names the gate that produced it. Labelling a Super Agent's
    // judgment escalation "agent://banking" would put a payment executor on a
    // mission that never involved money — a small fiction, and §38 has no size
    // threshold.
    const isJudgment = a.kind === "judgment";
    const stub = {
      id: a.mission_id,
      workspace_id: workspaceId,
      status: "awaiting_approval",
      goal: a.question || (isJudgment ? "Super Agent escalation" : "Payment approval"),
      executor: isJudgment ? "super-agent://company" : "agent://banking",
      summary: isJudgment
        ? "Loaded via open judgment gate (mission outside recency window)"
        : "Loaded via open payment gate (mission outside recency window)",
      created_date: a.created_date || new Date().toISOString(),
      _os_payment_stub: true,
    };
    byId.set(stub.id, stub);
    stubs.push(stub);
  }
  return { missions: [...byId.values()], stubs };
}

/**
 * Collect open payment approvals for a workspace.
 * Prefers workspace_id (new rows). Falls back to owner/member match for legacy rows.
 *
 * @param {object} sr
 * @param {object} opts
 * @param {string} opts.workspaceId
 * @param {string[]} opts.memberEmails — normalized
 * @param {number} [opts.cap]
 */
export async function collectOpenPaymentApprovals(sr, {
  workspaceId,
  memberEmails = [],
  cap = OS_LOAD_CAPS.PAYMENT_APPROVAL_CAP,
}) {
  const members = new Set(memberEmails.map((e) => String(e || "").trim().toLowerCase()).filter(Boolean));
  const approvalEntity = sr.entities.Approval;
  if (!approvalEntity?.filter) {
    return { approvals: [], truncated: false, source: "none" };
  }

  // Path A: workspace-scoped unanswered (Approval.workspace_id)
  let scoped = [];
  try {
    scoped = await approvalEntity.filter(
      { workspace_id: workspaceId, answered: false },
      "-created_date",
      cap + 1,
    );
  } catch {
    scoped = [];
  }

  // Path B: legacy rows without workspace_id — member/owner match
  let legacy = [];
  let legacyScanSaturated = false;
  const legacyScanCap = Math.min(500, cap * 2);
  try {
    const unanswered = await approvalEntity.filter(
      { answered: false },
      "-created_date",
      legacyScanCap,
    );
    legacyScanSaturated = unanswered.length >= legacyScanCap;
    legacy = unanswered.filter((a) => {
      if (a.workspace_id && a.workspace_id !== workspaceId) return false;
      if (!isFounderBlockingApproval({ ...a, answered: false })) return false;
      if (a.workspace_id === workspaceId) return true;
      const owner = String(a.owner_email || "").toLowerCase();
      if (members.has(owner)) return true;
      return (a.workspace_member_emails || []).some((m) => members.has(String(m).toLowerCase()));
    });
  } catch {
    legacy = [];
  }

  const byId = new Map();
  for (const a of [...scoped, ...legacy]) {
    if (a?.id && isFounderBlockingApproval(a)) byId.set(a.id, a);
  }

  // Drop legacy rows that belong to another workspace (member-email collision).
  const missionEntity = sr.entities.Mission;
  const verified = [];
  for (const a of byId.values()) {
    if (a.workspace_id === workspaceId) {
      verified.push(a);
      continue;
    }
    if (!missionEntity?.get || !a.mission_id) continue;
    const mission = await missionEntity.get(a.mission_id).catch(() => null);
    if (mission?.workspace_id === workspaceId) verified.push(a);
  }

  const payment = verified;
  // Truncation is honest when: merged set exceeds cap, scoped probe overflowed,
  // or the legacy unanswered window was saturated (older gates may be invisible).
  const truncated = scoped.length > cap || payment.length > cap || legacyScanSaturated;
  const source = scoped.length && legacy.length
    ? "workspace_id+legacy"
    : (scoped.length ? "workspace_id" : "member_scan");
  return {
    approvals: payment.slice(0, cap),
    truncated,
    legacy_scan_saturated: legacyScanSaturated,
    source,
  };
}

/**
 * Pure assembly of OS mission set from probes + payment gates.
 * Used by production loader and adversarial unit tests.
 *
 * @param {object} input
 */
export function assembleOsMissions({
  recentMissions = [],
  awaitingMissions = [],
  paymentApprovals = [],
  workspaceId,
  missionCap = OS_LOAD_CAPS.MISSION_CAP,
}) {
  const recent = recentMissions.slice(0, missionCap);
  const merged = mergeMissionsById(recent, awaitingMissions);
  const { missions, stubs } = ensureMissionsForPaymentApprovals(
    paymentApprovals,
    merged,
    workspaceId,
  );
  return {
    missions,
    payment_stub_missions: stubs.length,
    missions_from_recent: recent.length,
    missions_from_awaiting: awaitingMissions.filter((m) => !recent.some((r) => r.id === m.id)).length,
  };
}
