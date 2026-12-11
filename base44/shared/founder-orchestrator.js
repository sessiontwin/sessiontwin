/**
 * Founder instruct → secretary chain (v1).
 * Deterministic planning — no LLM. Specialists run simulated steps;
 * only payment steps raise a human approval (kind: payment).
 */
import { decryptAndUpgradeGitToken, mailConnectionTokenContext } from "./git-token.js";
import {
  gmailAccessTokenFromRefresh,
  gmailListMessages,
  buildEmailQueryFromInstruction,
} from "./gmail.js";

export const SPECIALISTS = {
  secretary: { executor: "agent://secretary", name: "Secretary", role: "Chief of Staff" },
  email: { executor: "agent://email", name: "Email Agent", role: "Inbox & mail" },
  insurance: { executor: "agent://insurance", name: "Insurance Agent", role: "Coverage" },
  banking: { executor: "agent://banking", name: "Banking Agent", role: "Payments" },
  procurement: { executor: "agent://procurement", name: "Procurement", role: "Purchases" },
  worker: { executor: "agent://worker", name: "Worker", role: "General task" },
};

const INSTRUCT_VERBS = [
  "בדוק", "הפעל", "שלח", "תטפל", "תרכוש", "תשלם", "ארגן", "טפל", "רכוש", "הכן",
  "check", "activate", "send", "handle", "buy", "purchase", "pay", "arrange",
  "set up", "setup", "process", "order", "book", "renew", "file",
];

const KEYWORD_SPECIALISTS = [
  { keys: ["מייל", "mail", "email", "inbox", "אימייל"], specialist: "email" },
  { keys: ["ביטוח", "insurance", "policy", "coverage", "travel insurance"], specialist: "insurance" },
  { keys: ["בנק", "bank", "transfer", "wire", "ach"], specialist: "banking", payment: true },
  { keys: ["תשלום", "payment", "pay", "charge", "checkout", "subscribe"], specialist: "banking", payment: true },
  { keys: ["רכיש", "purchase", "buy", "order", "procure"], specialist: "procurement", payment: true },
];

/** @param {string} query */
export function isFounderInstruct(query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q || q.length < 8) return false;
  if (q.endsWith("?") && !INSTRUCT_VERBS.some((v) => q.includes(v))) return false;
  return INSTRUCT_VERBS.some((v) => q.includes(v));
}

/** @param {string} instruction */
export function extractPaymentCap(instruction) {
  const text = String(instruction || "");
  const m = text.match(/(?:max|up to|under|below|מעל|עד|לא יותר מ|מקס(?:ימום)?)\s*[$€£]?\s*(\d+(?:[.,]\d+)?)/i);
  if (m) return Number(String(m[1]).replace(",", "."));
  const m2 = text.match(/[$€£]\s*(\d+(?:[.,]\d+)?)/);
  return m2 ? Number(String(m2[1]).replace(",", ".")) : null;
}

/**
 * @param {string} instruction
 * @returns {{ instruction: string, payment_cap: number|null, steps: Array<{ order: number, specialist: string, goal: string, requires_payment: boolean, amount?: number|null }> }}
 */
export function planFounderChain(instruction) {
  const text = String(instruction || "").trim();
  const lower = text.toLowerCase();
  const paymentCap = extractPaymentCap(text);
  const matched = [];
  const seen = new Set();

  for (const row of KEYWORD_SPECIALISTS) {
    if (row.keys.some((k) => lower.includes(k)) && !seen.has(row.specialist)) {
      seen.add(row.specialist);
      matched.push(row);
    }
  }

  /** @type {Array<{ order: number, specialist: string, goal: string, requires_payment: boolean, amount?: number|null }>} */
  let steps = [];

  if (matched.length === 0) {
    steps = [{
      order: 1,
      specialist: "worker",
      goal: text,
      requires_payment: false,
    }];
  } else {
    steps = matched.map((row, i) => ({
      order: i + 1,
      specialist: row.specialist,
      goal: `${SPECIALISTS[row.specialist].name}: ${text}`,
      requires_payment: Boolean(row.payment),
      amount: row.payment ? paymentCap : null,
    }));
    // Non-payment specialists before payment specialists (prep before pay).
    steps.sort((a, b) => Number(a.requires_payment) - Number(b.requires_payment));
    steps.forEach((s, i) => { s.order = i + 1; });
  }

  if (paymentCap && steps.length && !steps.some((s) => s.requires_payment)) {
    const last = steps[steps.length - 1];
    last.requires_payment = true;
    last.amount = paymentCap;
  }

  return {
    instruction: text,
    payment_cap: paymentCap,
    steps,
  };
}

/** Minimal contract for simulated chain steps. */
export function chainStepContract(goal) {
  return {
    checks: [{
      id: "chain-step",
      description: goal.slice(0, 200),
      kind: "output_matches",
      spec: { given: goal, expect: "done" },
    }],
    budget: { max_attempts: 1, max_steps: 12 },
  };
}

/**
 * Format chain result for founder chat (deterministic, no LLM).
 * @param {object} plan
 * @param {object} parent
 * @param {object[]} children
 * @param {object|null} paymentApproval
 */
export function formatInstructAnswer(plan, parent, children, paymentApproval = null) {
  const lines = [
    `Secretary received your instruction and opened a chain (${children.length} step${children.length === 1 ? "" : "s"}).`,
    "",
    ...plan.steps.map((s, i) => {
      const spec = SPECIALISTS[s.specialist];
      const child = children[i];
      const st = child?.status || "queued";
      const pay = s.requires_payment ? " · payment gate" : "";
      return `${i + 1}. ${spec.name} (${spec.role}) — ${st}${pay}`;
    }),
  ];
  if (paymentApproval) {
    lines.push("", `⏸ Waiting for your approval: ${paymentApproval.question}`);
  } else {
    const done = children.filter((c) => c.status === "completed").length;
    if (done === children.length) {
      lines.push("", "✓ Chain complete — all steps finished.");
    } else {
      lines.push("", "Steps are running. Only payment requires your approval.");
    }
  }
  lines.push("", `Parent mission: ${parent.id}`);
  return lines.join("\n");
}

/**
 * @param {object} sr service role client
 * @param {object} identity signing identity
 * @param {import("./steps.js")} appendStepFn
 */
export async function spawnFounderChain(sr, {
  workspace,
  ownerEmail,
  members,
  instruction,
  identity,
  appendStepFn,
  /** Optional hired Agent id — Employee Chat / targeted instruct. */
  agentId = null,
}) {
  const plan = planFounderChain(instruction);
  const targetAgentId = agentId ? String(agentId).trim() : "";
  const parent = await sr.entities.Mission.create({
    goal: plan.instruction,
    title: plan.instruction.slice(0, 120),
    status: "running",
    owner_email: ownerEmail,
    workspace_id: workspace.id,
    workspace_member_emails: members,
    source: "cloud",
    executor: SPECIALISTS.secretary.executor,
    verifier: "fn://verify",
    fleet_role: "parent",
    max_streams: plan.steps.length,
    streams_completed: 0,
    cursor: 0,
    attempts: 0,
    ...(targetAgentId ? { agent_id: targetAgentId } : {}),
  });

  await appendStepFn(sr, {
    mission_id: parent.id,
    owner_email: ownerEmail,
    workspace_member_emails: members,
    kind: "plan",
    title: "Secretary planned the chain",
    detail: plan.steps.map((s) => `${s.order}. ${SPECIALISTS[s.specialist].name}`).join("\n"),
    payload: {
      steps: plan.steps.length,
      payment_cap: plan.payment_cap,
      ...(targetAgentId ? { target_agent_id: targetAgentId } : {}),
    },
  }, identity);

  /** @type {object[]} */
  const children = [];
  for (const step of plan.steps) {
    const spec = SPECIALISTS[step.specialist];
    const drafted = chainStepContract(step.goal);
    const child = await sr.entities.Mission.create({
      goal: step.goal,
      title: step.goal.slice(0, 120),
      status: "running",
      owner_email: ownerEmail,
      workspace_id: workspace.id,
      workspace_member_emails: members,
      source: "cloud",
      executor: spec.executor,
      verifier: "fn://verify",
      fleet_role: "stream",
      parent_mission_id: parent.id,
      stream_key: String(step.order).padStart(2, "0"),
      chain_order: step.order,
      chain_specialist: step.specialist,
      chain_state: step.order === 1 ? "active" : "queued",
      requires_payment: Boolean(step.requires_payment),
      cursor: 0,
      attempts: 0,
      ...(targetAgentId ? { agent_id: targetAgentId } : {}),
    });

    const contract = await sr.entities.Contract.create({
      mission_id: child.id,
      owner_email: ownerEmail,
      workspace_member_emails: members,
      checks: drafted.checks,
      budget: drafted.budget,
      frozen_at: new Date().toISOString(),
    });
    await sr.entities.Mission.update(child.id, { contract_id: contract.id });
    children.push({
      ...child,
      contract_id: contract.id,
      requires_payment: step.requires_payment,
      amount: step.amount,
    });
  }

  return { plan, parent, children };
}

/**
 * Email specialist — reads Gmail when MailConnection exists.
 * @returns {Promise<{ gmail_connected: boolean, messages?: object[] }>}
 */
export async function executeEmailSpecialistStep(sr, child, parent, identity, appendStepFn) {
  const mailEntity = sr.entities.MailConnection;
  if (!mailEntity?.filter) {
    await appendStepFn(sr, {
      mission_id: child.id,
      owner_email: child.owner_email,
      workspace_member_emails: child.workspace_member_emails,
      kind: "note",
      title: "Gmail not available",
      detail: "MailConnection entity is not deployed yet.",
      payload: { simulated: true, gmail_connected: false },
    }, identity);
    return { gmail_connected: false };
  }

  const rows = await mailEntity.filter(
    { workspace_id: child.workspace_id, status: "active" },
    "-created_date",
    1,
  );
  const mail = rows[0];
  if (!mail) {
    await appendStepFn(sr, {
      mission_id: child.id,
      owner_email: child.owner_email,
      workspace_member_emails: child.workspace_member_emails,
      kind: "note",
      title: "Gmail not connected",
      detail: "Connect Gmail in Settings → Mail. Secretary will read real inbox on the next instruct.",
      payload: { simulated: true, gmail_connected: false },
    }, identity);
    return { gmail_connected: false };
  }

  const { token: refresh } = await decryptAndUpgradeGitToken(
    mailEntity,
    mail,
    mailConnectionTokenContext(mail),
  );
  const access = await gmailAccessTokenFromRefresh(refresh);
  const query = buildEmailQueryFromInstruction(parent.goal);
  const inbox = await gmailListMessages(access, { q: query, maxResults: 5 });
  const summary = inbox.messages.map((m) => `· ${m.subject} — ${m.from}`).join("\n");

  await appendStepFn(sr, {
    mission_id: child.id,
    owner_email: child.owner_email,
    workspace_member_emails: child.workspace_member_emails,
    kind: "read",
    title: `Inbox scan · ${mail.gmail_address || "Gmail"}`,
    detail: summary || "No matching messages in the last 7 days.",
    payload: {
      gmail_connected: true,
      gmail_address: mail.gmail_address,
      query: inbox.query,
      messages: inbox.messages,
    },
  }, identity);

  return { gmail_connected: true, messages: inbox.messages };
}

/**
 * Run chain — complete active non-payment steps until payment gate or done.
 * @returns {Promise<{ paymentApproval: object|null, completed: boolean, error?: string }>}
 */
export async function advanceFounderChain(sr, parentMissionId, identity, appendStepFn) {
  const parent = await sr.entities.Mission.get(parentMissionId).catch(() => null);
  if (!parent || parent.fleet_role !== "parent") {
    return { paymentApproval: null, completed: false, error: "not a chain parent" };
  }

  // Lease — concurrent advances must not double-create payment gates.
  const leaseHolder = `chain-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const leaseMs = 45_000;
  const leasedAtMs = parent.leased_at ? Date.parse(parent.leased_at) : 0;
  const leaseFresh = Number.isFinite(leasedAtMs) && (Date.now() - leasedAtMs) < leaseMs;
  if (parent.lease_holder && leaseFresh && parent.lease_holder !== leaseHolder) {
    return { paymentApproval: null, completed: false, error: "chain_busy" };
  }
  await sr.entities.Mission.update(parent.id, {
    lease_holder: leaseHolder,
    leased_at: new Date().toISOString(),
  });
  const claimed = await sr.entities.Mission.get(parent.id).catch(() => null);
  if (!claimed || claimed.lease_holder !== leaseHolder) {
    return { paymentApproval: null, completed: false, error: "chain_busy" };
  }

  try {
    return await advanceFounderChainLocked(sr, claimed, identity, appendStepFn);
  } finally {
    const cur = await sr.entities.Mission.get(parent.id).catch(() => null);
    if (cur?.lease_holder === leaseHolder) {
      await sr.entities.Mission.update(parent.id, {
        lease_holder: null,
        leased_at: null,
      }).catch(() => null);
    }
  }
}

async function stillHoldsChainLease(sr, parentId, leaseHolder) {
  const cur = await sr.entities.Mission.get(parentId).catch(() => null);
  return Boolean(cur && cur.lease_holder === leaseHolder);
}

async function advanceFounderChainLocked(sr, parent, identity, appendStepFn) {
  // Query children by parent id — never via a workspace recency window (that
  // silently "completes" chains when the workspace has many newer missions).
  const children = (await sr.entities.Mission.filter(
    { parent_mission_id: parent.id },
    "chain_order",
    50,
  )).sort((a, b) => (a.chain_order || 0) - (b.chain_order || 0));

  if (!children.length) {
    // Empty child query is not proof the chain is done (filter lag / store glitch).
    return { paymentApproval: null, completed: false, error: "chain_children_missing" };
  }

  /** @type {object|null} */
  let paymentApproval = null;
  const leaseHolder = parent.lease_holder;

  for (const child of children) {
    if (!(await stillHoldsChainLease(sr, parent.id, leaseHolder))) {
      return { paymentApproval: null, completed: false, error: "chain_busy" };
    }
    const fresh = await sr.entities.Mission.get(child.id);
    if (fresh.status === "completed" || fresh.chain_state === "done") continue;
    if (fresh.status === "awaiting_approval") {
      paymentApproval = await findOpenPaymentApproval(sr, fresh.id);
      return { paymentApproval, completed: false };
    }

    if (fresh.chain_state === "queued") {
      await sr.entities.Mission.update(fresh.id, { chain_state: "active", status: "running" });
    }

    const requiresPayment = Boolean(fresh.requires_payment)
      || fresh.chain_specialist === "banking"
      || fresh.chain_specialist === "procurement";

    if (fresh.chain_specialist === "email") {
      try {
        await executeEmailSpecialistStep(sr, fresh, parent, identity, appendStepFn);
      } catch (err) {
        await appendStepFn(sr, {
          mission_id: fresh.id,
          owner_email: fresh.owner_email,
          workspace_member_emails: fresh.workspace_member_emails,
          kind: "note",
          title: "Email step failed",
          detail: String(err.message || err),
          payload: { specialist: "email", error: true },
        }, identity);
        await sr.entities.Mission.update(fresh.id, {
          status: "failed",
          chain_state: "done",
          closed_at: new Date().toISOString(),
          summary: `Email step failed: ${String(err.message || err).slice(0, 180)}`,
        });
        // Do not complete the chain after a specialist failure.
        return { paymentApproval: null, completed: false, error: "email_step_failed" };
      }
    } else {
      await appendStepFn(sr, {
        mission_id: fresh.id,
        owner_email: fresh.owner_email,
        workspace_member_emails: fresh.workspace_member_emails,
        kind: "note",
        title: `${SPECIALISTS[fresh.chain_specialist]?.name || "Agent"} working`,
        detail: fresh.goal,
        // Honest: non-email specialists are coordination stubs until real executors exist.
        payload: { specialist: fresh.chain_specialist, simulated: true },
      }, identity);
    }

    if (requiresPayment) {
      // Idempotent — concurrent ticks must not create duplicate payment gates.
      const existing = await findOpenPaymentApproval(sr, fresh.id);
      if (existing) {
        await sr.entities.Mission.update(fresh.id, { status: "awaiting_approval" });
        await sr.entities.Mission.update(parent.id, { status: "awaiting_approval" });
        return { paymentApproval: existing, completed: false };
      }
      // Fence: refuse to mint a payment if our lease was stolen mid-flight.
      if (!(await stillHoldsChainLease(sr, parent.id, leaseHolder))) {
        return { paymentApproval: null, completed: false, error: "chain_busy" };
      }
      const amount = extractPaymentCap(parent.goal);
      const question = amount
        ? `Approve payment up to $${amount} for: ${fresh.goal.slice(0, 80)}?`
        : `Approve payment for: ${fresh.goal.slice(0, 80)}?`;
      paymentApproval = await sr.entities.Approval.create({
        mission_id: fresh.id,
        workspace_id: fresh.workspace_id || parent.workspace_id,
        owner_email: fresh.owner_email,
        workspace_member_emails: fresh.workspace_member_emails,
        question,
        options: ["approve", "deny"],
        risk: "high",
        kind: "payment",
        pattern: "payment approval",
        answered: false,
      });
      // If we lost the lease between create and claim, prefer an existing open gate.
      if (!(await stillHoldsChainLease(sr, parent.id, leaseHolder))) {
        const raced = await findOpenPaymentApproval(sr, fresh.id);
        return { paymentApproval: raced || paymentApproval, completed: false, error: "chain_busy" };
      }
      await sr.entities.Mission.update(fresh.id, { status: "awaiting_approval" });
      await sr.entities.Mission.update(parent.id, { status: "awaiting_approval" });
      return { paymentApproval, completed: false };
    }

    await appendStepFn(sr, {
      mission_id: fresh.id,
      owner_email: fresh.owner_email,
      workspace_member_emails: fresh.workspace_member_emails,
      kind: "verify",
      title: "Step complete",
      detail: "Specialist finished — no payment required.",
      payload: { specialist: fresh.chain_specialist },
    }, identity);

    await sr.entities.Mission.update(fresh.id, {
      status: "completed",
      chain_state: "done",
      closed_at: new Date().toISOString(),
    });

    const refreshedChildren = await sr.entities.Mission.filter(
      { parent_mission_id: parent.id },
      "chain_order",
      50,
    );
    const completedCount = refreshedChildren.filter(
      (c) => c.status === "completed" || c.chain_state === "done",
    ).length;
    await sr.entities.Mission.update(parent.id, { streams_completed: completedCount });
    continue;
  }

  const refreshed = await sr.entities.Mission.filter({ parent_mission_id: parent.id }, "chain_order", 50);
  if (!refreshed.length) {
    return { paymentApproval: null, completed: false, error: "chain_children_missing" };
  }
  const allDone = refreshed.every((c) => c.status === "completed" || c.chain_state === "done");
  if (allDone) {
    await sr.entities.Mission.update(parent.id, {
      status: "completed",
      closed_at: new Date().toISOString(),
    });
    return { paymentApproval: null, completed: true };
  }

  return { paymentApproval, completed: false };
}

async function findOpenPaymentApproval(sr, missionId) {
  const rows = await sr.entities.Approval.filter({ mission_id: missionId }, "-created_date", 5);
  return rows.find((a) => !a.answered && a.kind === "payment") || null;
}

/** Resume chain after payment approval on a child mission. */
export async function resumeFounderChainAfterPayment(sr, childMissionId, identity, appendStepFn) {
  const child = await sr.entities.Mission.get(childMissionId).catch(() => null);
  if (!child?.parent_mission_id) return { ok: false };

  await appendStepFn(sr, {
    mission_id: child.id,
    owner_email: child.owner_email,
    workspace_member_emails: child.workspace_member_emails,
    kind: "verify",
    title: "Payment approved — step complete",
    detail: "Funds authorized by founder.",
    payload: { specialist: child.chain_specialist, payment: true },
  }, identity);

  await sr.entities.Mission.update(child.id, {
    status: "completed",
    chain_state: "done",
    closed_at: new Date().toISOString(),
  });

  const parent = await sr.entities.Mission.get(child.parent_mission_id);
  if (parent) {
    await sr.entities.Mission.update(parent.id, { status: "running" });
    return advanceFounderChain(sr, parent.id, identity, appendStepFn);
  }
  return { ok: true };
}

/** Terminal refuse after payment deny — do not leave parent awaiting forever. */
export async function refuseFounderChainAfterPaymentDeny(sr, childMissionId, identity, appendStepFn) {
  const child = await sr.entities.Mission.get(childMissionId).catch(() => null);
  if (!child?.parent_mission_id) return { ok: false };

  await appendStepFn(sr, {
    mission_id: child.id,
    owner_email: child.owner_email,
    workspace_member_emails: child.workspace_member_emails,
    kind: "note",
    title: "Payment denied — chain stopped",
    detail: "Founder refused the payment gate. Chain will not continue.",
    payload: { specialist: child.chain_specialist, payment: true, denied: true },
  }, identity);

  const closedAt = new Date().toISOString();
  await sr.entities.Mission.update(child.id, {
    status: "refused",
    chain_state: "done",
    closed_at: closedAt,
    summary: "Payment denied by founder",
  });

  const parent = await sr.entities.Mission.get(child.parent_mission_id).catch(() => null);
  if (parent) {
    await sr.entities.Mission.update(parent.id, {
      status: "refused",
      closed_at: closedAt,
      summary: "Chain stopped — payment denied",
      lease_holder: null,
      leased_at: null,
    });
  }
  return { ok: true, refused: true };
}

/**
 * Pending approvals that block the founder.
 *
 * `payment` was the only value for as long as money was the only thing a chain
 * could not decide for itself. A Super Agent needs judgment on questions that
 * cost nothing — an unverified close, a worker that vanished mid-flight, a
 * department with nobody in it — and until `judgment` existed those questions
 * had no channel: an `operational` Approval is created, and never reaches the
 * founder's queue at all.
 *
 * `judgment` is a THIRD value rather than a widening of `operational`, on
 * purpose. `operational` is what `advance` writes for every routine
 * worker question the Twin might answer, and promoting all of those into the
 * founder's queue would fill the one list this product exists to keep short.
 * A `judgment` row is a manager saying it is out of safe moves.
 */
export const FOUNDER_BLOCKING_APPROVAL_KINDS = Object.freeze(["payment", "judgment"]);

export function isFounderBlockingApproval(approval) {
  if (!approval || approval.answered) return false;
  return FOUNDER_BLOCKING_APPROVAL_KINDS.includes(approval.kind);
}
