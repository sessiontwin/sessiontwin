import { planOf } from "./plan-limits.ts";

/** Map Postgres agent/mission rows into the React OS `team` card shape. */
export function teamFromAgents(agents: Record<string, unknown>[], missions: Record<string, unknown>[] = []) {
  const byAgent = new Map<string, Record<string, unknown>>();
  for (const m of missions) {
    const aid = m.agent_id ? String(m.agent_id) : "";
    if (!aid) continue;
    const prev = byAgent.get(aid);
    if (!prev) byAgent.set(aid, m);
    else {
      const prevT = Date.parse(String(prev.created_at || 0));
      const nextT = Date.parse(String(m.created_at || 0));
      if (Number.isFinite(nextT) && nextT >= prevT) byAgent.set(aid, m);
    }
  }

  return (agents || []).map((a) => {
    const id = String(a.id);
    const mission = byAgent.get(id);
    const hired = a.status !== "archived" && a.hire_phase !== "failed";
    return {
      id,
      agent_id: id,
      name: a.display_name || "Employee",
      display_name: a.display_name || "Employee",
      role: a.role_title || null,
      role_title: a.role_title || null,
      department_id: a.department_id || null,
      executor_uri: a.executor_uri || null,
      executor_id: a.executor_uri || null,
      repo: a.repo || null,
      bound_repo: a.repo || null,
      status: a.status || "active",
      hire_phase: a.hire_phase || "ready",
      // Model C ownership travels with the card. Without it the Super Agents
      // page can only learn who leads a department by reading an Objective —
      // so a lead hired into an empty department would be invisible there
      // (docs/SOCIAL-SUPER-AGENT.md §2: the person is the face of Social from
      // the moment of hire, not from the first objective).
      outcome_owner: a.outcome_owner === true,
      leads_department_id: a.outcome_owner === true && a.leads_department_id
        ? String(a.leads_department_id)
        : null,
      hired,
      // The goal the user wrote at hire. The card's Start button queues it when no
      // mission is in the snapshot; without it the button had nothing on
      // record and invented "<name> first work" (audit F16).
      primary_mission_goal: a.primary_mission_goal ? String(a.primary_mission_goal) : null,
      mission_id: mission?.id || null,
      mission: mission?.goal || mission?.title || null,
      needs_founder: false,
      environment_id: a.environment_id || null,
    };
  });
}

export function publicWorkspaceRow(ws: Record<string, unknown>) {
  return {
    id: ws.id,
    name: ws.name || "Company",
    owner_email: ws.owner_email,
    plan: planOf(ws),
    acl_epoch: ws.acl_epoch || 0,
    platform: "supabase",
  };
}

/** Brief stats from a mission snapshot. verified_hours stays null until independent verdicts exist. */
export function briefStatsFromMissions(missions: Record<string, unknown>[] = []) {
  const rows = missions || [];
  return {
    completed: rows.filter((m) => m.status === "completed").length,
    running: rows.filter((m) => m.status === "running").length,
    verified_hours: null,
    verified_hours_source: null,
    verified_hours_withheld_ungraded: 0,
  };
}

/** Max machine_queue missions one advance tick may enqueue (fail-closed cap). */
export const ADVANCE_ENQUEUE_CAP = 3;

/**
 * Cold-start: enqueue first machine_queue for an open objective, or skip honestly.
 * Not a full company-brain tick — does not retry completed/failed work.
 */
export function decideObjectiveAdvance(
  existingMissions: Array<{ status?: unknown }> | null | undefined,
): { action: "enqueue" } | { action: "skip"; why: string } {
  const rows = existingMissions || [];
  if (!rows.length) return { action: "enqueue" };
  const running = rows.find((m) => String(m.status) === "running");
  if (running) {
    return { action: "skip", why: "active machine_queue mission already exists" };
  }
  return {
    action: "skip",
    why: `machine_queue already exists (status=${String(rows[0]?.status || "unknown")})`,
  };
}

function activeHireableAgents(agents: Record<string, unknown>[] = []) {
  return (agents || []).filter((a) => {
    if (String(a.status || "") === "archived") return false;
    if (String(a.hire_phase || "") === "failed") return false;
    return true;
  });
}

function tokenizeObjective(objective: Record<string, unknown>): Set<string> {
  const blob = [
    objective.statement,
    objective.target,
    objective.department_id,
    objective.horizon,
  ].map((x) => String(x || "").toLowerCase()).join(" ");
  return new Set(
    blob
      .split(/[^a-z0-9]+/g)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3),
  );
}

function agentHirePathScore(agent: Record<string, unknown>, tokens: Set<string>): number {
  const hay = [
    agent.role_title,
    agent.primary_mission_goal,
    agent.display_name,
    agent.department_id,
  ].map((x) => String(x || "").toLowerCase()).join(" ");
  let score = 0;
  for (const t of tokens) {
    if (hay.includes(t)) score += 1;
  }
  return score;
}

/**
 * Prefer an agent that matches the objective's owner / department / hire path.
 * Does not invent staffing — returns null when no honest match exists.
 */
export function pickAgentForObjective(
  objective: Record<string, unknown>,
  agents: Record<string, unknown>[] = [],
): { agent: Record<string, unknown> | null; match: string } {
  const active = activeHireableAgents(agents);
  if (!active.length) return { agent: null, match: "none" };

  const ownerId = objective.owner_agent_id ? String(objective.owner_agent_id) : "";
  if (ownerId) {
    const owned = active.find((a) => String(a.id) === ownerId);
    if (owned) return { agent: owned, match: "owner_agent_id" };
  }

  const dept = String(objective.department_id || "").trim().toLowerCase();
  const deptPool = dept
    ? active.filter((a) => String(a.department_id || "").toLowerCase() === dept)
    : [];
  const pool = deptPool.length ? deptPool : active;
  const tokens = tokenizeObjective(objective);
  let best: Record<string, unknown> | null = null;
  let bestScore = 0;
  for (const a of pool) {
    const score = agentHirePathScore(a, tokens);
    if (score > bestScore) {
      best = a;
      bestScore = score;
    }
  }
  if (best && bestScore > 0) {
    return {
      agent: best,
      match: deptPool.length ? "department_hire_path" : "hire_path",
    };
  }
  if (deptPool.length === 1) return { agent: deptPool[0], match: "department_id" };
  if (deptPool.length > 1) return { agent: deptPool[0], match: "department_id" };
  if (active.length === 1) return { agent: active[0], match: "sole_agent" };
  return { agent: null, match: "unmatched" };
}

/** Normalize founder-entered `owner/name` (no GitHub API / OAuth). */
export function normalizeRepoFullName(raw: unknown): string | null {
  let s = String(raw || "").trim();
  if (!s) return null;
  s = s.replace(/^https?:\/\/(www\.)?github\.com\//i, "");
  s = s.replace(/\.git$/i, "").replace(/\/+$/, "");
  // `.` belongs in the class — real repos are called `next.js` — but a segment
  // that is ONLY dots is path traversal wearing a legal costume. `../..` passed
  // this test and `fetch("https://api.github.com/repos/../..")` normalises to the
  // API root, which answers 200; `../a` reaches `/a`. Confirmed live 2026-08-22
  // against api.github.com before this line was written. The host was never
  // reachable — that part held — but the ENDPOINT was the caller's to choose,
  // and the observer takes an optional token, so the day a founder's PAT is
  // passed it would be sent to an endpoint an attacker picked.
  if (!/^(?!\.+\/)[A-Za-z0-9_.-]+\/(?!\.+$)[A-Za-z0-9_.-]+$/.test(s)) return null;
  return s;
}

/**
 * ONE GITHUB REPOSITORY IS ONE NAME, WHATEVER ITS CASE.
 *
 * GitHub resolves `Acme/WebApp` and `acme/webapp` to the same repository, the
 * repository picker registers GitHub's own spelling, and `claim.ts
 * normalizeRepoId` already matches a machine's repo to a mission's
 * case-insensitively. Until 2026-09-29 three readers here did not: register
 * compared the name as given, while `company_map` and `report scan_result`
 * lowercased only the side they searched with — so a repository registered as
 * `Acme/WebApp` was "not registered" to both, its scanned map was refused, and
 * a second spelling made a second active row. The stored spelling is kept
 * (it is what the founder picked and what the worker clones); identity is
 * this key.
 */
export function repoNameKey(raw: unknown): string | null {
  const name = normalizeRepoFullName(raw);
  return name ? name.toLowerCase() : null;
}

/**
 * The registered row `repo` names, whatever its case — or null. Rows a
 * workspace holds from before the fix may spell one repository twice; the
 * exact spelling wins, then an active row, then the first.
 */
export function registeredRowNaming<T extends { full_name?: unknown; status?: unknown }>(
  repo: unknown,
  rows: T[] | null | undefined,
): T | null {
  const key = repoNameKey(repo);
  if (!key) return null;
  const matches = (rows || []).filter((r) => repoNameKey(r?.full_name) === key);
  if (!matches.length) return null;
  const exact = normalizeRepoFullName(repo);
  return matches.find((r) => normalizeRepoFullName(r?.full_name) === exact)
    || matches.find((r) => String(r?.status || "active") === "active")
    || matches[0];
}

/**
 * Chat / hire cards may omit repo. Prefer an explicit name, then the hire's
 * bound repo, then the workspace's only registered repo. Never invent a name
 * when two repos are registered. A named repo that is registered under
 * another case resolves to the registered spelling, so the mission carries
 * the one name every reader will find.
 */
export function resolveMachineRepo(input: {
  bodyRepo?: unknown;
  agentRepo?: unknown;
  registered?: Array<{ full_name?: unknown; status?: unknown }> | null;
}): string | null {
  const active = (input.registered || []).filter((r) => {
    const st = String(r?.status || "active");
    return st === "active" && normalizeRepoFullName(r?.full_name);
  });
  const named = normalizeRepoFullName(input.bodyRepo)
    || normalizeRepoFullName(input.agentRepo);
  if (named) {
    const row = registeredRowNaming(named, active);
    return row ? normalizeRepoFullName(row.full_name) : named;
  }
  // Two rows that differ only by case are one repository, not two.
  const keys = new Set(active.map((r) => repoNameKey(r.full_name)));
  if (keys.size === 1) return normalizeRepoFullName(active[0].full_name);
  return null;
}

/** True only when `repo` is an active registered owner/name in this workspace,
 * compared the way GitHub compares it — case-insensitively. */
export function isRegisteredRepo(
  repo: string | null | undefined,
  registered?: Array<{ full_name?: unknown; status?: unknown }> | null,
): boolean {
  const key = repoNameKey(repo);
  if (!key) return false;
  return (registered || []).some((r) => {
    const st = String(r?.status || "active");
    return st === "active" && repoNameKey(r?.full_name) === key;
  });
}

export function isUniqueDedupeViolation(err: { code?: unknown; message?: unknown } | null | undefined): boolean {
  const code = String(err?.code || "");
  const msg = String(err?.message || "").toLowerCase();
  return code === "23505"
    || msg.includes("missions_dedupe_uq")
    || (msg.includes("duplicate key") && msg.includes("dedupe"));
}

export const CONNECTION_PROVIDERS = Object.freeze(["github", "gmail", "stripe"] as const);

export function publicConnectionRow(row: Record<string, unknown>) {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    provider: row.provider,
    status: row.status || "not_configured",
    meta: row.meta && typeof row.meta === "object" ? row.meta : {},
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
  };
}

export function publicRepositoryRow(row: Record<string, unknown>) {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    full_name: row.full_name,
    default_branch: row.default_branch || "main",
    status: row.status || "active",
    created_at: row.created_at || null,
    // Observed, or absent. The onboarding page has always read these three and
    // found them undefined on this plane; they are real now, and a null still
    // means "not observed" rather than a guessed default.
    language: row.language ?? null,
    framework: row.framework ?? null,
    package_manager: row.package_manager ?? null,
    has_tests: row.has_tests ?? null,
    visibility: row.visibility ?? null,
    observed_at: row.observed_at ?? null,
    understanding: row.understanding ?? null,
  };
}
