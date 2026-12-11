/**
 * Employee Chat persistence — Wave 2+ (hardened).
 *
 * Prefer EmployeeChatMessage entity (append-only). If the entity is not
 * deployed yet, fall back to Workspace.employee_chat (JSON map by agent_id).
 *
 * Trust model:
 * - Client path may only write founder messages (status recorded).
 * - Employee/system rows require a verified effect (mission/objective/approval)
 *   or an explicit runtime source. Never accept client-invented "applied".
 */

const MAX_TEXT = 8000;
const MAX_PER_AGENT = 120;
const ROLES = new Set(["founder", "employee", "system"]);
const STATUSES = new Set(["recorded", "queued", "applied", "refused"]);

export function normalizeChatText(raw) {
  return String(raw || "").trim().slice(0, MAX_TEXT);
}

export function normalizeChatRole(raw) {
  const r = String(raw || "").trim().toLowerCase();
  return ROLES.has(r) ? r : null;
}

export function normalizeChatStatus(raw) {
  const s = String(raw || "").trim().toLowerCase();
  return STATUSES.has(s) ? s : "recorded";
}

/**
 * Resolve a hire row that belongs to this workspace.
 * @returns {Promise<{ ok: true, agent: object }|{ ok: false, error: string, status?: number }>}
 */
export async function resolveWorkspaceAgent(sr, workspace, agentId) {
  const id = String(agentId || "").trim();
  if (!id) return { ok: false, error: "agent_id is required", status: 400 };
  if (!sr?.entities?.Agent?.get && !sr?.entities?.Agent?.filter) {
    return { ok: false, error: "Agent entity is not deployed yet", status: 503 };
  }
  let agent = null;
  if (sr.entities.Agent.get) {
    agent = await sr.entities.Agent.get(id).catch(() => null);
  }
  if (!agent && sr.entities.Agent.filter) {
    const rows = await sr.entities.Agent.filter(
      { workspace_id: workspace.id },
      "-created_date",
      200,
    ).catch(() => []);
    agent = (rows || []).find((a) => a?.id === id) || null;
  }
  if (!agent || agent.workspace_id !== workspace.id) {
    return { ok: false, error: "agent not found in this workspace", status: 404 };
  }
  if (agent.status === "archived" || agent.hire_phase === "failed") {
    return { ok: false, error: "agent is not active", status: 400 };
  }
  return { ok: true, agent };
}

function publicMessage(row) {
  return {
    id: row.id || null,
    agent_id: row.agent_id,
    role: row.role === "founder" ? "user" : row.role === "system" ? "system" : "employee",
    text: row.text,
    cite: row.cite || "",
    status: row.status || "recorded",
    effect: row.effect || null,
    created_at: row.created_date || row.created_at || null,
  };
}

function entityAvailable(sr) {
  return Boolean(sr?.entities?.EmployeeChatMessage?.create && sr?.entities?.EmployeeChatMessage?.filter);
}

async function pruneEntityIfNeeded(sr, workspaceId, agentId) {
  if (!sr?.entities?.EmployeeChatMessage?.filter) return;
  const rows = await sr.entities.EmployeeChatMessage.filter(
    { workspace_id: workspaceId, agent_id: agentId },
    "-created_date",
    MAX_PER_AGENT + 40,
  ).catch(() => []);
  if (!rows || rows.length <= MAX_PER_AGENT) return;
  const drop = rows.slice(MAX_PER_AGENT);
  if (!sr.entities.EmployeeChatMessage.delete) return;
  for (const row of drop) {
    await sr.entities.EmployeeChatMessage.delete(row.id).catch(() => null);
  }
}

/**
 * List messages for one agent thread (oldest → newest).
 */
export async function listEmployeeChat(sr, {
  workspace,
  agentId,
  limit = 80,
}) {
  const resolved = await resolveWorkspaceAgent(sr, workspace, agentId);
  if (!resolved.ok) return resolved;
  const cap = Math.min(200, Math.max(1, Number(limit) || 80));

  if (entityAvailable(sr)) {
    const rows = await sr.entities.EmployeeChatMessage.filter(
      { workspace_id: workspace.id, agent_id: resolved.agent.id },
      "-created_date",
      cap,
    ).catch(() => []);
    const chronological = [...(rows || [])].reverse();
    return {
      ok: true,
      agent_id: resolved.agent.id,
      agent_name: resolved.agent.display_name || null,
      storage: "entity",
      messages: chronological.map(publicMessage),
    };
  }

  const bag = workspace.employee_chat && typeof workspace.employee_chat === "object"
    ? workspace.employee_chat
    : {};
  const thread = Array.isArray(bag[resolved.agent.id]) ? bag[resolved.agent.id] : [];
  return {
    ok: true,
    agent_id: resolved.agent.id,
    agent_name: resolved.agent.display_name || null,
    storage: "workspace",
    messages: thread.slice(-cap).map(publicMessage),
  };
}

async function writeChatRow(sr, workspace, record) {
  if (entityAvailable(sr)) {
    const row = await sr.entities.EmployeeChatMessage.create(record);
    await pruneEntityIfNeeded(sr, workspace.id, record.agent_id);
    return {
      ok: true,
      storage: "entity",
      message: publicMessage(row),
      agent_id: record.agent_id,
    };
  }

  if (!sr.entities.Workspace?.update) {
    return { ok: false, error: "chat storage is not available", status: 503 };
  }

  const bag = workspace.employee_chat && typeof workspace.employee_chat === "object"
    ? { ...workspace.employee_chat }
    : {};
  const prev = Array.isArray(bag[record.agent_id]) ? bag[record.agent_id] : [];
  const row = {
    ...record,
    id: `echat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    created_date: new Date().toISOString(),
  };
  bag[record.agent_id] = [...prev, row].slice(-MAX_PER_AGENT);
  await sr.entities.Workspace.update(workspace.id, { employee_chat: bag });
  // Never return the bag — it would leak every agent thread.
  return {
    ok: true,
    storage: "workspace",
    message: publicMessage(row),
    agent_id: record.agent_id,
  };
}

/**
 * Client-safe append: founder text only. Status is always recorded.
 */
export async function appendEmployeeChat(sr, {
  workspace,
  ownerEmail,
  members,
  agentId,
  text,
  cite = "",
}) {
  const resolved = await resolveWorkspaceAgent(sr, workspace, agentId);
  if (!resolved.ok) return resolved;
  const body = normalizeChatText(text);
  if (!body) return { ok: false, error: "text is required", status: 400 };

  const record = {
    workspace_id: workspace.id,
    owner_email: ownerEmail,
    member_emails: members || [],
    agent_id: resolved.agent.id,
    role: "founder",
    text: body,
    cite: String(cite || "Chat · founder").slice(0, 500),
    status: "recorded",
    effect: null,
    acl_epoch: Number(workspace.acl_epoch) || 0,
  };

  const written = await writeChatRow(sr, workspace, record);
  if (!written.ok) return written;
  return {
    ...written,
    agent_name: resolved.agent.display_name || null,
  };
}

/**
 * Verify an effect pointer lives in this workspace (and optionally this agent).
 */
export async function verifyChatEffect(sr, workspace, agentId, effect) {
  if (!effect || typeof effect !== "object") {
    return { ok: false, error: "effect is required", status: 400 };
  }
  const missionId = String(effect.parent_mission_id || effect.mission_id || "").trim();
  const objectiveId = String(effect.objective_id || "").trim();
  const approvalId = String(effect.approval_id || "").trim();
  const kind = String(effect.kind || "").trim();

  if (missionId) {
    if (!sr?.entities?.Mission?.get) {
      return { ok: false, error: "Mission entity is not deployed yet", status: 503 };
    }
    const mission = await sr.entities.Mission.get(missionId).catch(() => null);
    if (!mission || mission.workspace_id !== workspace.id) {
      return { ok: false, error: "mission effect not found in this workspace", status: 404 };
    }
    if (agentId && mission.agent_id && mission.agent_id !== agentId) {
      return { ok: false, error: "mission is not targeted at this agent", status: 400 };
    }
    let status = "queued";
    if (mission.status === "completed") status = "applied";
    else if (mission.status === "refused" || mission.status === "failed") status = "refused";
    else if (mission.status === "awaiting_approval") status = "queued";
    return {
      ok: true,
      status,
      effect: { parent_mission_id: missionId, kind: "instruct" },
    };
  }

  if (objectiveId) {
    if (!sr?.entities?.Objective?.get) {
      return { ok: false, error: "Objective entity is not deployed yet", status: 503 };
    }
    const objective = await sr.entities.Objective.get(objectiveId).catch(() => null);
    if (!objective || objective.workspace_id !== workspace.id) {
      return { ok: false, error: "objective effect not found in this workspace", status: 404 };
    }
    return {
      ok: true,
      // Creating an objective is planning, not Runtime completion.
      status: "recorded",
      effect: { objective_id: objectiveId, kind: "objective" },
    };
  }

  if (approvalId) {
    if (!sr?.entities?.Approval?.get) {
      return { ok: false, error: "Approval entity is not deployed yet", status: 503 };
    }
    const approval = await sr.entities.Approval.get(approvalId).catch(() => null);
    if (!approval) {
      return { ok: false, error: "approval effect not found", status: 404 };
    }
    if (approval.workspace_id && approval.workspace_id !== workspace.id) {
      return { ok: false, error: "approval effect not found in this workspace", status: 404 };
    }
    if (!approval.workspace_id && approval.mission_id && sr.entities.Mission?.get) {
      const mission = await sr.entities.Mission.get(approval.mission_id).catch(() => null);
      if (!mission || mission.workspace_id !== workspace.id) {
        return { ok: false, error: "approval effect not found in this workspace", status: 404 };
      }
    }
    return {
      ok: true,
      status: "applied",
      effect: { approval_id: approvalId, kind: "judgment" },
    };
  }

  // Bare kind (no mission/objective/approval id) is only a system note —
  // never proof of employee work or Runtime completion.
  if (kind === "refuse" || kind === "recorded") {
    return {
      ok: true,
      status: kind === "refuse" ? "refused" : "recorded",
      effect: { kind },
      forceRole: "system",
    };
  }

  return { ok: false, error: "effect could not be verified", status: 400 };
}

/**
 * Append an employee/system reply only after effect verification (or runtime source).
 */
export async function appendEmployeeChatEffect(sr, {
  workspace,
  ownerEmail,
  members,
  agentId,
  text,
  cite = "",
  effect = null,
  role = "employee",
  /** When true, caller is a trusted runtime path (skip client effect rules). */
  source = "client",
  status = null,
}) {
  const resolved = await resolveWorkspaceAgent(sr, workspace, agentId);
  if (!resolved.ok) return resolved;
  const body = normalizeChatText(text);
  if (!body) return { ok: false, error: "text is required", status: 400 };

  const normRole = normalizeChatRole(role);
  if (normRole !== "employee" && normRole !== "system") {
    return { ok: false, error: "effect replies must be employee or system", status: 400 };
  }

  let finalStatus = "recorded";
  let finalEffect = null;
  let finalRole = normRole;
  if (source === "runtime") {
    finalStatus = normalizeChatStatus(status);
    finalEffect = effect && typeof effect === "object" ? effect : null;
  } else {
    const verified = await verifyChatEffect(sr, workspace, resolved.agent.id, effect);
    if (!verified.ok) return verified;
    finalStatus = verified.status;
    finalEffect = verified.effect;
    if (verified.forceRole === "system") finalRole = "system";
  }

  const record = {
    workspace_id: workspace.id,
    owner_email: ownerEmail,
    member_emails: members || [],
    agent_id: resolved.agent.id,
    role: finalRole,
    text: body,
    cite: String(cite || "").slice(0, 500),
    status: finalStatus,
    effect: finalEffect,
    acl_epoch: Number(workspace.acl_epoch) || 0,
  };

  const written = await writeChatRow(sr, workspace, record);
  if (!written.ok) return written;
  return {
    ...written,
    agent_name: resolved.agent.display_name || null,
  };
}

/**
 * Build a scoped instruct string so the chain remembers which employee was addressed.
 */
export function scopeInstructForAgent(instruction, agent) {
  const text = String(instruction || "").trim();
  const name = agent?.display_name || agent?.name || "employee";
  const id = agent?.id || "";
  if (!text) return text;
  if (text.toLowerCase().includes(String(name).toLowerCase()) || (id && text.includes(id))) {
    return text;
  }
  return `For employee ${name}${id ? ` (${id})` : ""}: ${text}`;
}
