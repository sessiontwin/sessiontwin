/**
 * Hire — intentional Agent creation.
 * Identity is persisted. Activity stays derived from Missions linked by agent_id.
 */
import { DEPARTMENT_REGISTRY, departmentMeta, parseExecutor, EXECUTOR_ROLES } from "./departments.js";
import { environmentPresence, toolLabelFromExecutor, isCliExecutor } from "./execution-environment.js";
/* THE ONE RUN DERIVATION. Imported, never re-implemented — the employee card is
 * the surface that was caught reading `Mission.status` as a fact about the
 * world while every Environment in the workspace was offline. */
import { missionRunState, RUN_STATE, RUN_STATE_LABEL } from "./machine-claim.js";
import { createControlStore } from "./control-store.js";
import {
  existingDepartmentLead,
  normalizeLeadFields,
} from "./outcome-ownership.js";
import { machineToolByUri, machineToolConnection, machineToolIsUngoverned, machineToolIsUnproven } from "./machine-tools.js";

/**
 * Default Runtime executor URI per department — coordinates, does not invent capability.
 * Engineering/security/product run on the founder's machine (Claude Code BYOK) so Hire
 * queues machine work instead of a cloud agent://worker bootstrap that hides Start.
 *
 * MVP (hub trust): do NOT default marketing/growth/social/research onto Cursor/Gemini.
 * Cursor stays product-Blocked until LIVE-PROVEN (C2 / D2.6). Prefer agent:// until then.
 */
/* marketing declares cli://claude-code because that is what actually ran it,
 * measured 2026-09-04: a claude-code participant read the
 * department's brief, wrote the declared artifact, and an independent verifier
 * closed the mission PASS on a clean checkout.
 *
 * They said agent://worker until then. I first wrote here that nothing routes
 * that URI; that was wrong, and spa-test-mender disproved it by grepping rather
 * than repeating it. agent://worker IS routed - it is EXECUTORS.CLOUD_WORKER in
 * mission-router, and advance/entry.js's production cron tick dispatches it.
 * The true and narrower fact: super-agent.js's selectEmployee filters to cli://
 * only, so an agent://worker hire is excluded from the objective-to-delegate
 * path, and morning/lib/run.js:1435 refuses any non-cli:// executorUri before
 * it writes anything. That second one is what bit this department. So the
 * three departments were gradeable, dispatchable by hand, and REFUSED to
 * anyone who hired them through the product. This is not a widening of what
 * they can do; it is the label catching up with what was measured.
 *
 * content and sales keep agent://worker even though their machinery is
 * identical, because identical machinery is not evidence. Neither has been run.
 * When a mission closes for one of them, its label may move on the same
 * grounds this one did, and not before - hub-mvp-employee-tool-trust caught me
 * moving all three at once, which is exactly what it is for.
 *
 * The rest keep agent:// too. Nothing runs them, and relabelling without
 * building the runner is the same fabrication in the other direction.
 *
 * 2026-10-01: content, sales, research, design, growth, legal, people, analytics
 * and founder-brand each closed a governed mission on claude-code, COMPLETE and
 * verified by the independent verifier, one launch each except legal (two).
 * Ledgers: docs/evidence-departments-2026-10-01/<dept>/events.jsonl in the
 * workspace root, indexed in INDEX.txt there. ceo, cs, finance and operations
 * keep their named agent:// executors: those URIs carry approval and payment
 * semantics elsewhere, and their document lanes run with an explicit --executor. */
export const DEFAULT_EXECUTOR_BY_DEPT = {
  ceo: "agent://secretary",
  "founder-brand": "cli://claude-code",
  engineering: "cli://claude-code",
  product: "cli://claude-code",
  design: "cli://claude-code",
  research: "cli://claude-code",
  security: "cli://claude-code",
  marketing: "cli://claude-code",
  growth: "cli://claude-code",
  content: "cli://claude-code",
  social: "agent://worker",
  sales: "cli://claude-code",
  cs: "agent://email",
  finance: "agent://banking",
  legal: "cli://claude-code",
  people: "cli://claude-code",
  analytics: "cli://claude-code",
  operations: "agent://procurement",
};

const KNOWN_EXECUTOR_URIS = new Set([
  ...Object.values(DEFAULT_EXECUTOR_BY_DEPT),
  "cli://claude-code",
  "cli://codex",
  "cli://cursor",
  "cli://gemini",
  "cli://script",
]);

/**
 * @param {string} departmentId
 * @param {string|null|undefined} overrideUri
 */
export function resolveExecutorUri(departmentId, overrideUri) {
  const raw = String(overrideUri || "").trim();
  if (raw) {
    const normalized = raw.includes("://") ? raw : `agent://${raw}`;
    const parsed = parseExecutor(normalized);
    if (KNOWN_EXECUTOR_URIS.has(normalized) || EXECUTOR_ROLES[parsed.id]) {
      return normalized;
    }
    // Reject unknown client overrides — fall through to department default.
  }
  return DEFAULT_EXECUTOR_BY_DEPT[departmentId] || "agent://worker";
}

/**
 * Refuse a cli:// hire whose tool is not founder-available on an online worker.
 *
 * Claude Code may hire without a measured health snapshot (first work waits for
 * watch). Cursor refuses until LIVE-PROVEN (D2.6 / C2) — PATH advertisement and
 * stwin observation alone are not enough. Codex and Gemini refuse always — they
 * are ungoverned; worker PATH advertisement is not a hook path (R5).
 *
 * Production `hire_agent` always passes `machine_tools` from connection health
 * — so a worker that never advertised `cli://cursor` (e.g. GUI `cursor` only,
 * no `cursor-agent`) cannot be hired onto Cursor even after LIVE-PROVEN.
 *
 * @param {string} executorUri
 * @param {{ machine_tools?: object[]|null, require_measured?: boolean }} [opts]
 * @returns {{ ok: true } | { ok: false, error: string, blocked?: object }}
 */
export function assertExecutorHireable(executorUri, opts = {}) {
  const uri = String(executorUri || "").trim();
  if (!isCliExecutor(uri)) return { ok: true };
  const def = machineToolByUri(uri);
  if (!def) {
    return {
      ok: false,
      error: `Unknown machine tool ${uri}`,
      blocked: {
        missing: "supported cli executor",
        why: "SessionTwin only drives tools it can name on the machine bridge.",
        do: "Use cli://claude-code. Cursor stays Blocked until LIVE-PROVEN. Codex and Gemini are ungoverned — not hireable.",
      },
    };
  }
  if (machineToolIsUngoverned(uri) || machineToolIsUngoverned(def)) {
    return {
      ok: false,
      error: `${def.label} is ungoverned — not founder-available`,
      blocked: {
        missing: "a governed hook path",
        why: "Hiring onto Codex or Gemini invents a 'Runs on' worker the runtime cannot watch.",
        do: "Hire onto cli://claude-code. Codex and Gemini stay lab-only until governed.",
      },
    };
  }
  if (machineToolIsUnproven(uri) || machineToolIsUnproven(def)) {
    return {
      ok: false,
      error: `${def.label} is Blocked until LIVE-PROVEN`,
      blocked: {
        missing: "Cursor LIVE-PROVEN (D2.6)",
        why: "PATH advertisement or a stwin observation artefact alone must not make Hire say available.",
        do: "Follow docs/CURSOR-LIVE-CHECKLIST.md; keep hiring on cli://claude-code until the founder flips Cursor LIVE.",
      },
    };
  }
  const tools = opts.machine_tools;
  const conn = machineToolConnection(uri, tools);
  if (uri === "cli://claude-code" && !opts.require_measured) {
    return { ok: true };
  }
  // No health snapshot → cannot invent "connected", but also cannot refuse an
  // explicit override (unit tests, formation drafts). Production hire_agent
  // always passes machine_tools from buildConnectionHealth.
  if (!conn.measured && !opts.require_measured) {
    return { ok: true };
  }
  if (!conn.connected) {
    return {
      ok: false,
      error: `${def.label} is not connected on a linked worker`,
      blocked: {
        missing: `${def.uri} online`,
        why: "Hiring onto a tool nobody can run invents a fake 'Runs on' label.",
        do: `Install \`${def.binary}\`, ${def.login_cmd}, keep morning watch running, then hire with executor ${def.uri}.`,
      },
    };
  }
  return { ok: true };
}

/**
 * Validate hire input. Returns { ok, error } or { ok, data }.
 * @param {object} input
 */
export function validateHireInput(input = {}) {
  const display_name = String(input.display_name || input.name || "").trim();
  const department_id = String(input.department_id || "").trim();
  const role_title = String(input.role_title || input.role || "").trim();
  const primary_mission_goal = String(input.primary_mission_goal || input.mission || "").trim().slice(0, 2000);
  const autonomy_level = ["guided", "balanced", "high"].includes(input.autonomy_level)
    ? input.autonomy_level
    : "balanced";
  // Default on: cloud workers should start work on hire. CLI executors stay
  // charter-only — their overnight path is morning on the founder's machine.
  const auto_dispatch = input.auto_dispatch === false
    || input.auto_dispatch === "false"
    || input.auto_dispatch === 0
    || input.auto_dispatch === "0"
    || input.auto_dispatch === "no"
    ? false
    : true;
  const repo = input.repo ? String(input.repo).trim().slice(0, 200) : null;
  const path = input.path ? String(input.path).trim().slice(0, 500) : null;
  let code_context = null;
  if (input.code_context && typeof input.code_context === "object") {
    const lines = Array.isArray(input.code_context.lines)
      ? input.code_context.lines.map((l) => String(l)).filter(Boolean).slice(0, 30)
      : null;
    if (lines?.length) {
      code_context = {
        digest: input.code_context.digest ? String(input.code_context.digest).slice(0, 64) : "hire-client",
        lines,
        shown: Number(input.code_context.shown) || lines.length,
        truncated: Number(input.code_context.truncated) || 0,
        node_count: Number(input.code_context.node_count) || lines.length,
      };
    }
  }
  const hire_request_id = input.hire_request_id
    ? String(input.hire_request_id).trim().slice(0, 120)
    : null;
  const environment_id = input.environment_id
    ? String(input.environment_id).trim().slice(0, 80)
    : null;

  if (!display_name || display_name.length > 80) {
    return { ok: false, error: "display_name is required (max 80 chars)" };
  }
  if (!departmentMeta(department_id)) {
    return { ok: false, error: "unknown department_id" };
  }
  const meta = departmentMeta(department_id);
  const role = (role_title || meta.suggested_roles?.[0] || "Agent").slice(0, 120);
  const executor_uri = resolveExecutorUri(department_id, input.executor_uri);
  const toolGate = assertExecutorHireable(executor_uri, {
    machine_tools: input.machine_tools,
    require_measured: input.require_tool_online === true,
  });
  if (!toolGate.ok) {
    return { ok: false, error: toolGate.error, blocked: toolGate.blocked || null };
  }
  const lead = normalizeLeadFields({ ...input, department_id });

  return {
    ok: true,
    data: {
      display_name: display_name.slice(0, 80),
      department_id,
      outcome_owner: lead.outcome_owner,
      leads_department_id: lead.leads_department_id,
      role_title: role,
      primary_mission_goal: primary_mission_goal || `Own ${meta.name} mission`,
      autonomy_level,
      executor_uri,
      environment_id,
      auto_dispatch,
      repo,
      path,
      code_context,
      hire_request_id,
    },
  };
}

/**
 * Build Agent row payload (caller persists).
 * @param {object} opts
 */
export function buildAgentRecord({
  workspace,
  ownerEmail,
  members = [],
  hire,
  now = new Date().toISOString(),
  id = null,
}) {
  // RLS owner_email is the workspace owner — not the hiring teammate — so a
  // removed member cannot keep reading Agents they personally hired.
  const workspaceOwner = String(workspace.owner_email || ownerEmail || "").trim().toLowerCase();
  const memberList = members.length ? members : [workspaceOwner];
  return {
    ...(id ? { id } : {}),
    workspace_id: workspace.id,
    owner_email: workspaceOwner,
    member_emails: memberList,
    hired_by: String(ownerEmail || workspaceOwner).trim().toLowerCase(),
    display_name: hire.display_name,
    role_title: hire.role_title,
    department_id: hire.department_id,
    executor_uri: hire.executor_uri,
    ...(hire.environment_id ? { environment_id: hire.environment_id } : {}),
    // Crash-safe: not team-visible until hire_phase becomes ready.
    status: "paused",
    hire_phase: "pending",
    charter_mission_id: null,
    hire_request_id: hire.hire_request_id || null,
    // Persist so reconcile does not invent auto_dispatch:true for charter-only workers.
    auto_dispatch: hire.auto_dispatch !== false,
    acl_epoch: Number(workspace.acl_epoch) || 0,
    primary_mission_goal: hire.primary_mission_goal,
    autonomy_level: hire.autonomy_level,
    outcome_owner: hire.outcome_owner === true,
    ...(hire.outcome_owner === true && hire.leads_department_id
      ? { leads_department_id: String(hire.leads_department_id).slice(0, 80) }
      : { leads_department_id: null }),
    ...(hire.repo ? { repo: String(hire.repo).slice(0, 200) } : {}),
    ...(hire.code_context?.lines?.length
      ? {
        code_context: {
          digest: hire.code_context.digest || "hire-client",
          lines: hire.code_context.lines.slice(0, 30),
          shown: hire.code_context.shown ?? Math.min(30, hire.code_context.lines.length),
          truncated: hire.code_context.truncated || 0,
          node_count: hire.code_context.node_count ?? hire.code_context.lines.length,
        },
      }
      : {}),
    hired_at: now,
    created_date: now,
  };
}

/** Cloud advance can only lease agent://worker — not CLI BYOK or other agent roles. */
export function shouldAutoDispatchHire(hire = {}) {
  if (hire.auto_dispatch === false) return false;
  return String(hire.executor_uri || "") === "agent://worker";
}

/**
 * Deterministic first-work contract — no architect LLM.
 * Bootstrap confirms the hire read the goal; it is not the primary deliverable.
 * When the hire includes a repo, use that repository's CI as the real bar.
 */
export function hireBootstrapContract(goal) {
  const g = String(goal || "").trim().slice(0, 400);
  return {
    checks: [
      {
        id: "owned",
        description: `Confirm ownership of the primary mission (${g || "hired goal"}) by returning JSON owned: true`,
        kind: "output_matches",
        spec: {
          given: { ask: "confirm_ownership", goal: g },
          expect: true,
        },
      },
      {
        id: "mission",
        description: "Echo the primary mission goal exactly (proves the worker read the hire intent)",
        kind: "output_matches",
        spec: {
          given: { ask: "echo_goal" },
          expect: g,
        },
      },
    ],
    budget: { max_attempts: 3, max_steps: 30 },
    bootstrap: true,
    mode: "bootstrap",
  };
}

/**
 * First-work contract for a hire: repo CI when a repo is bound, else bootstrap.
 * Mirrors chat `repoContract` without importing Deno chat modules into Node tests.
 */
export function hireFirstWorkContract(hire = {}) {
  const repo = String(hire.repo || "").trim();
  if (repo) {
    return {
      checks: [{
        id: "ci",
        description: `${repo}'s own test suite passes on the pull request`,
        kind: "ci_passes",
        spec: {},
      }],
      budget: { max_attempts: 3, max_steps: 40 },
      bootstrap: false,
      mode: "repo_ci",
    };
  }
  return hireBootstrapContract(hire.primary_mission_goal);
}

/**
 * Idempotent hire retries — return a *ready* agent for the same request key.
 * In-flight (pending/chartered) is not success; callers use findLiveHireByRequestId.
 */
export async function findReadyHireByRequestId(sr, workspaceId, hireRequestId) {
  const key = String(hireRequestId || "").trim();
  if (!key || !sr?.entities?.Agent?.filter) return null;
  const rows = await sr.entities.Agent.filter(
    { workspace_id: workspaceId, hire_request_id: key },
    "-hired_at",
    20,
  ).catch(() => []);
  return rows.find((a) => a
    && a.hire_phase === "ready"
    && a.status !== "archived") || null;
}

/**
 * Any non-failed live hire for this request key (ready, chartered, or pending).
 */
export async function findLiveHireByRequestId(sr, workspaceId, hireRequestId) {
  const key = String(hireRequestId || "").trim();
  if (!key || !sr?.entities?.Agent?.filter) return null;
  const rows = await sr.entities.Agent.filter(
    { workspace_id: workspaceId, hire_request_id: key },
    "-hired_at",
    20,
  ).catch(() => []);
  const live = rows.filter((a) => a
    && a.status !== "archived"
    && a.hire_phase !== "failed");
  return live.find((a) => a.hire_phase === "ready")
    || live.find((a) => a.hire_phase === "chartered")
    || live.find((a) => a.hire_phase === "pending")
    || null;
}

/**
 * After Agent.create, lose the race if another live row already holds this hire_request_id.
 * @returns {Promise<object|null>} winning agent when this create lost, else null
 */
export async function resolveHireRequestRace(sr, agent) {
  const key = String(agent?.hire_request_id || "").trim();
  if (!key || !agent?.id || !sr?.entities?.Agent?.filter) return null;
  const rows = await sr.entities.Agent.filter(
    { workspace_id: agent.workspace_id, hire_request_id: key },
    "hired_at",
    20,
  ).catch(() => []);
  const live = rows.filter((a) => a
    && a.status !== "archived"
    && a.hire_phase !== "failed");
  if (live.length <= 1) return null;
  const winner = live.slice().sort((a, b) => {
    const ta = Date.parse(a.hired_at || a.created_date || 0) || 0;
    const tb = Date.parse(b.hired_at || b.created_date || 0) || 0;
    if (ta !== tb) return ta - tb;
    return String(a.id).localeCompare(String(b.id));
  })[0];
  if (!winner || winner.id === agent.id) return null;
  return winner;
}

/**
 * CODE CONTEXT for a hire's first mission — from client graph when present,
 * otherwise a deterministic standing-orders map so the worker brief is never empty.
 */
export function buildHireCodeContext(hire = {}) {
  if (hire.code_context?.lines?.length) {
    return {
      digest: hire.code_context.digest || "hire-client",
      lines: hire.code_context.lines.slice(0, 30),
      shown: hire.code_context.shown ?? Math.min(30, hire.code_context.lines.length),
      truncated: hire.code_context.truncated || 0,
      node_count: hire.code_context.node_count ?? hire.code_context.lines.length,
    };
  }
  const lines = [
    `- Primary mission — ${String(hire.primary_mission_goal || "standing by").slice(0, 200)}`,
    `- Role — ${hire.display_name || "Agent"} · ${hire.role_title || "Hire"}`,
    `- Department — ${hire.department_id || "ops"}`,
    `- Executor — ${hire.executor_uri || "agent://worker"}`,
  ];
  return {
    digest: "hire-standing",
    lines,
    shown: lines.length,
    truncated: 0,
    node_count: lines.length,
  };
}

/**
 * CODE CONTEXT for a Super Agent–delegated mission — same Step shape as hire.
 * Prefer the agent's stored hire graph when present; otherwise standing orders
 * from the outcome + employee so managed workers are never colder than hire.
 */
export function buildManagedCodeContext({
  agent = null,
  objective = null,
  step = null,
  why = null,
} = {}) {
  if (agent?.code_context?.lines?.length) {
    return buildHireCodeContext({ code_context: agent.code_context });
  }
  const lines = [
    objective?.statement
      ? `- Outcome — ${String(objective.statement).slice(0, 200)}`
      : null,
    objective?.target
      ? `- Done when — ${String(objective.target).slice(0, 200)}`
      : null,
    step?.title || step?.order
      ? `- Plan step — ${String(step.title || `step ${step.order}`).slice(0, 120)}`
      : null,
    `- Employee — ${agent?.display_name || agent?.id || "unassigned"}`
      + ` · ${agent?.role_title || agent?.department_id || "role unset"}`,
    `- Tool — ${agent?.executor_uri || "unknown"}`,
    why ? `- Why this employee — ${String(why).slice(0, 200)}` : null,
    agent?.repo ? `- Repo — ${String(agent.repo).slice(0, 200)}` : null,
  ].filter(Boolean);
  return {
    digest: "managed-standing",
    lines,
    shown: lines.length,
    truncated: 0,
    node_count: lines.length,
  };
}

const HIRE_TERMINAL = new Set(["completed", "failed", "refused", "cancelled"]);

/** Prefer an open Runtime mission over a completed charter when both exist.
 * Charters record identity only — they are never "work in flight". */
export function pickHireDisplayMission(linked = []) {
  const sorted = sortMissionsNewestFirst(linked);
  const real = sorted.filter((m) => m && String(m.kind || "") !== "hire_charter");
  return real.find((m) => m && !HIRE_TERMINAL.has(m.status))
    || real[0]
    || sorted.find((m) => m && !HIRE_TERMINAL.has(m.status))
    || sorted[0]
    || null;
}

/** Charter rows are identity receipts — never Brief "handled" / PASS fodder. */
export function isHireCharterMission(mission) {
  return Boolean(mission && String(mission.kind || "") === "hire_charter");
}

/** Grace window before incomplete hires are archived by reconcile. */
export const HIRE_GRACE_MS = 5 * 60 * 1000;

/** Team / OS surface: only ready hires (legacy rows without hire_phase stay visible). */
export function isHireReadyForTeam(agent) {
  if (!agent || agent.status === "archived") return false;
  if (agent.hire_phase == null || agent.hire_phase === undefined) {
    return agent.status === "active" || agent.status === "paused";
  }
  return agent.hire_phase === "ready" && agent.status !== "archived";
}

function sortMissionsNewestFirst(missions) {
  return missions.slice().sort((a, b) => {
    const tb = Date.parse(b.closed_at || b.updated_date || b.created_date || 0) || 0;
    const ta = Date.parse(a.closed_at || a.updated_date || a.created_date || 0) || 0;
    return tb - ta;
  });
}

/**
 * IS A WORKER ACTUALLY ON SHIFT FOR THIS HIRE? — THE-COMPANY.md §13.
 *
 * "Their visible state must correspond to real Runtime state… If the worker is
 * offline, the UI must not show it working."
 *
 * Two facts, and both must hold before this card may read as working:
 *
 *   1. the run derivation says the MISSION is running — `missionRunState`, the
 *      same function the mission pill, `stats.running` and `organization_running`
 *      already read. For `cli://` work that means a held lease; for `agent://`
 *      work it means steps in the ledger. A status column is neither.
 *   2. the hire's own WORKER is present. A hire that names an Environment is
 *      claiming a specific machine, so that machine's heartbeat is the evidence:
 *      `environmentPresence` already reduces `last_seen_at` to online/stale/
 *      offline. Offline is §13's literal sentence — the UI must not show it
 *      working — and `stale` is not evidence of presence either, so neither
 *      passes. A hire with no Environment named is not downgraded here: a cloud
 *      hire runs on SessionTwin and has no machine to be offline, and a `cli://`
 *      hire with no machine is already STALLED by (1).
 *
 * @param {string} runState one of RUN_STATE
 * @param {string|null} envStatus environmentPresence().status, or null
 * @param {string} [binding] one of ENV_BINDING — how the hire's machine resolved
 * @returns {string} one of RUN_STATE — STALLED when the worker cannot be shown present
 */
function hireRunState(runState, envStatus, binding = ENV_BINDING.NONE) {
  const running = runState === RUN_STATE.WORKING || runState === RUN_STATE.STARTING;
  if (!running) return runState;
  /* A NAME THAT RESOLVES TO NOTHING IS NOT THE SAME AS NO NAME, and this branch
   * is the one the original guard was missing. `env` came back undefined for
   * both cases, so `envStatus` was null for both, so an UNRESOLVED hire took
   * the "no machine named, nothing to be offline" path and kept reading
   * Working. But a hire that names a machine has made a claim, and a claim we
   * cannot check is not evidence of presence — §13's sentence applies with more
   * force here, not less, because the row it points at may never have existed. */
  if (binding === ENV_BINDING.UNRESOLVED) return RUN_STATE.STALLED;
  if (envStatus && envStatus !== "online") return RUN_STATE.STALLED;
  return runState;
}

/**
 * HOW A HIRE'S MACHINE RESOLVED — three answers, and the middle one used to be
 * invisible.
 *
 * `none` — the hire names no Environment. Honest and common: a cloud hire runs
 *   on SessionTwin, and a `cli://` hire with no pin is not broken, it is
 *   unpinned. `enqueueMachineMission` writes no `environment_id`, so
 *   `environmentClaimAllowed` lets ANY linked worker with the right tool claim
 *   the mission. "Not assigned" is a working configuration, not a gap.
 * `bound` — the hire names an Environment and that row was loaded. This is the
 *   only case where a machine's presence is a fact about this hire.
 * `unresolved` — the hire names an Environment that is not in the snapshot.
 *   `validateHireInput` accepts `environment_id` as a string and never checks
 *   it against a row (`assign_agent_environment` does; the hire path does not),
 *   so a typo, a deleted machine, or another tenant's id all land here — and
 *   `start_machine_mission` will then 404 every attempt to give this employee
 *   work, blaming the environment rather than the binding.
 */
const ENV_BINDING = { NONE: "none", BOUND: "bound", UNRESOLVED: "unresolved" };

/**
 * Merge persisted Agents with mission-derived executor cards.
 * Hire activity/judgment ONLY from missions with agent_id === hire.id.
 * Shared executor URIs never bleed health, judgment, or steps onto a hire.
 *
 * @param {object[]} agentRows
 * @param {object[]} executorCards — output of classic buildTeamView
 * @param {object[]} missions
 * @param {object|null} judgment — buildJudgmentQueue output
 * @param {Record<string, object>} [environmentsById]
 * @param {Record<string, object[]>} [stepsByMission] — ledger evidence, so this
 *   function can ask the run derivation rather than copy the status column
 */
export function mergeAgentsIntoTeam(
  agentRows = [],
  executorCards = [],
  missions = [],
  judgment = null,
  environmentsById = {},
  stepsByMission = {},
) {
  const active = agentRows.filter((a) => isHireReadyForTeam(a));
  const cards = [];
  const claimedMissionIds = new Set();
  const judgmentItems = judgment?.items || [];

  for (const agent of active) {
    const exec = parseExecutor(agent.executor_uri);
    const env = agent.environment_id ? environmentsById[agent.environment_id] || null : null;
    const envPresence = env ? environmentPresence(env) : null;
    const envBinding = !agent.environment_id
      ? ENV_BINDING.NONE
      : (env ? ENV_BINDING.BOUND : ENV_BINDING.UNRESOLVED);
    const linked = sortMissionsNewestFirst(
      missions.filter((m) => m.agent_id === agent.id),
    );
    linked.forEach((m) => claimedMissionIds.add(m.id));
    const linkedIds = new Set(linked.map((m) => m.id));

    // Only inherit Runtime metrics from a card whose display mission is THIS hire's.
    const matchCard = executorCards.find(
      (c) => c.executor_id === exec.id && c.mission_id && linkedIds.has(c.mission_id),
    ) || null;

    const display = pickHireDisplayMission(linked);
    const hireJudgment = judgmentItems.find(
      (i) => i.mission_id && linkedIds.has(i.mission_id),
    ) || null;

    const activeLinked = linked.filter(
      (m) => !HIRE_TERMINAL.has(m.status),
    );

    /* THE STATE THE FOUNDER READS, derived once, here.
     *
     * `status: display?.status || "standing_by"` below still carries the raw
     * Mission column, because it IS a fact about the row and other code reads
     * it. What it is not is an answer to "is anybody working on this", and it
     * was being rendered as one: a hire whose display mission said `running`
     * read as running on a screen where every Environment was offline. */
    const runState = display
      ? hireRunState(
        missionRunState(display, stepsByMission[display.id] || [], Date.now()),
        envPresence?.status || null,
        envBinding,
      )
      : null;
    const isRunning = runState === RUN_STATE.WORKING || runState === RUN_STATE.STARTING;
    /* One word for this hire's state, computed once and applied to BOTH the
     * stub and the merged-card path. `buildTeamView` fills the same field with
     * "Active" — non-terminal restated — and its value used to win here by
     * spread order, so which sentence the founder read depended on whether an
     * executor card happened to match. */
    const derivedEta = display
      ? (HIRE_TERMINAL.has(display.status)
        ? (display.status === "completed" ? "Done" : display.status)
        : (RUN_STATE_LABEL[runState] || "Standing by"))
      : "Standing by";
    // The source names which of the two it actually is, rather than citing the
    // derivation for a word lifted off the status column.
    const etaSource = display
      ? (HIRE_TERMINAL.has(display.status)
        ? `mission_status:${display.status}`
        : `mission_run_state:${display.id}`)
      : "no_mission";

    const stub = {
      executor_id: exec.id,
      status: display?.status || "standing_by",
      // A hire with no mission of its own has measured nothing. Null, and no
      // source — a `*_derived: true` flag on a null is provenance for an
      // absence, which is worse than saying nothing (§38).
      health: null,
      health_source: null,
      confidence: null,
      confidence_source: null,
      /* This said the literal string "Working" for EVERY non-terminal display
       * mission, with nothing consulted. It is now the derivation's own word,
       * and it names the derivation rather than the status column it used to
       * misquote. */
      eta: derivedEta,
      eta_source: etaSource,
      needs_founder: Boolean(hireJudgment),
      judgment_item_id: hireJudgment?.id || null,
      // An avatar that types is a claim that something is being typed.
      activity: hireJudgment ? "looking-founder" : (isRunning ? "focused" : "idle"),
      last_step: null,
      missions_total: linked.length,
      missions_active: activeLinked.length,
      recent: display?.summary || agent.primary_mission_goal || "Hired · awaiting first mission",
      step_count: 0,
      citations: display ? [{ type: "mission", id: display.id }] : [],
      mission_id: display?.id || null,
      mission: display?.goal || agent.primary_mission_goal || "Standing by",
      role: agent.role_title || exec.role,
      department_id: agent.department_id,
    };

    const base = matchCard
      ? {
        ...matchCard,
        // Re-scope judgment strictly to this hire's missions
        needs_founder: Boolean(hireJudgment),
        judgment_item_id: hireJudgment?.id || null,
        activity: hireJudgment
          ? "looking-founder"
          : (isRunning
            ? (matchCard.activity === "looking-founder" ? "focused" : matchCard.activity)
            : (matchCard.activity === "typing" || matchCard.activity === "focused"
              ? "idle"
              : matchCard.activity)),
        missions_total: linked.length,
        missions_active: activeLinked.length,
        mission_id: display?.id || matchCard.mission_id,
        mission: display?.goal || matchCard.mission,
        department_id: agent.department_id,
      }
      : stub;

    cards.push({
      ...base,
      agent_id: agent.id,
      hired: true,
      name: agent.display_name,
      role: agent.role_title || base.role,
      department_id: agent.department_id || base.department_id,
      executor_uri: agent.executor_uri,
      repo: agent.repo || null,
      bound_repo: agent.repo || null,
      tool: toolLabelFromExecutor(agent.executor_uri),
      tool_uri: agent.executor_uri,
      environment_id: agent.environment_id || null,
      environment_label: env?.label || null,
      environment_status: envPresence?.status || null,
      environment_status_label: envPresence?.label || null,
      autonomy_level: agent.autonomy_level || "balanced",
      outcome_owner: agent.outcome_owner === true,
      leads_department_id: agent.leads_department_id || null,
      primary_mission_goal: agent.primary_mission_goal || null,
      hired_at: agent.hired_at || agent.created_date || null,
      needs_founder: Boolean(hireJudgment),
      judgment_item_id: hireJudgment?.id || null,
      activity: base.activity,
      mission: display?.goal || agent.primary_mission_goal || "Standing by",
      mission_id: display?.id || null,
      missions_total: linked.length,
      missions_active: activeLinked.length,
      status: display?.status || "standing_by",
      /* THE FIELD THE SCREEN IS SUPPOSED TO READ, beside the row field it kept
       * being confused with. Non-null whenever a display mission exists, and
       * `run_state_source` names the row it came from — a value with no source
       * is the shape §38 refuses. */
      run_state: runState,
      run_state_source: display ? `mission_run_state:${display.id}` : null,
      eta: derivedEta,
      eta_source: etaSource,
      // Non-null if and only if a real Environment row produced the presence
      // beside it — a source for a value nobody supplied is a citation for
      // nothing (`memoryProvenance` settled this shape).
      environment_presence_source: envPresence ? `environment:${agent.environment_id}` : null,
      /* WHICH OF THE THREE THIS IS, said out loud. Until now a hire pinned to a
       * machine that does not exist and a hire pinned to nothing produced the
       * identical card — `environment_id` was the only difference, and the one
       * surface that reads it (`os-presentation.environmentLabel`) turns a bare
       * id into the words "Linked machine", asserting a machine on the strength
       * of a string nobody checked. */
      environment_binding: envBinding,
      environment_binding_source: agent.environment_id
        ? `agent.environment_id:${agent.environment_id}`
        : "agent.environment_id:absent",
      health: matchCard?.health ?? null,
      health_source: matchCard?.health_source ?? null,
    });
  }

  const readyById = new Map(active.map((a) => [a.id, a]));
  const isOrphanHireMission = (m) => {
    if (!m?.agent_id) return false;
    // Incomplete / archived hire still owns this mission — do not show as a teammate.
    if (!readyById.has(m.agent_id)) return true;
    return false;
  };

  for (const card of executorCards) {
    const execMissions = missions.filter(
      (m) => parseExecutor(m.executor).id === card.executor_id,
    );
    const unlinked = sortMissionsNewestFirst(
      execMissions.filter((m) => !claimedMissionIds.has(m.id) && !isOrphanHireMission(m)),
    );
    if (!unlinked.length) continue;

    // Display mission already owned by a hire — remap the ephemeral card onto
    // remaining unlinked work so shared-executor payment gates stay visible.
    if (card.mission_id && claimedMissionIds.has(card.mission_id)) {
      const judged = unlinked.find((m) => judgmentItems.some((i) => i.mission_id === m.id))
        || unlinked[0];
      const item = judgmentItems.find((i) => i.mission_id === judged.id) || null;
      // The card is being remapped onto a DIFFERENT mission, so its run state
      // has to move with it. Carrying the old one forward is how a card ends up
      // reading working about work it is no longer showing.
      const judgedRun = missionRunState(judged, stepsByMission[judged.id] || [], Date.now());
      cards.push({
        ...card,
        mission_id: judged.id,
        mission: judged.goal,
        status: judged.status,
        run_state: judgedRun,
        run_state_source: `mission_run_state:${judged.id}`,
        needs_founder: Boolean(item),
        judgment_item_id: item?.id || null,
        activity: item ? "looking-founder" : card.activity,
        agent_id: null,
        hired: false,
      });
      continue;
    }

    if (card.mission_id) {
      const owned = missions.find((m) => m.id === card.mission_id);
      if (isOrphanHireMission(owned)) continue;
    }

    cards.push({
      ...card,
      agent_id: null,
      hired: false,
    });
  }

  return cards;
}

/**
 * CAN THE MANAGEMENT LAYER ACTUALLY REACH THIS DEPARTMENT'S STAFF?
 *
 * `staffed: true` is honest about hiring and says nothing about work reaching
 * the hire, and the founder was being shown both halves of a contradiction at
 * once. `super-agent.js selectEmployee` filters candidates to `cli://`
 * executors — its own comment says why: `enqueueMachineMission` refuses a route
 * that does not resolve to a local CLI — so an objective aimed at a department
 * whose only hire is `agent://…` escalates with the words NOT STAFFED beside a
 * department card reading Staffed.
 *
 * Eleven of the eighteen registry departments default to an `agent://` executor
 * at hire (`DEFAULT_EXECUTOR_BY_DEPT`), so this is the common case, not an edge
 * one. Those hires are not broken — an `agent://worker` hire auto-dispatches
 * its first work through cloud advance and runs — but they cannot be picked by
 * the objective→plan→delegate path, and the department card never said so.
 *
 * This adds the second fact rather than editing the first. `staffed` keeps
 * meaning "somebody was hired here"; this means "an objective aimed here has
 * somebody to land on", and the source names the executor URIs it read, so a
 * founder who disagrees knows which row to look at.
 *
 * @param {object[]} hires ready Agent rows in this department
 */
function departmentDelegationReach(hires) {
  const delegable = hires.filter((a) => isCliExecutor(a.executor_uri));
  const uris = [...new Set(hires.map((a) => String(a.executor_uri || "unknown")))];
  return {
    can_receive_delegation: delegable.length > 0,
    delegable_hire_count: delegable.length,
    // No hire at all is a different answer from a hire the manager cannot use,
    // and a card that renders "cannot be delegated to" should be able to say
    // which of the two it means without a second lookup.
    delegation_source: hires.length
      ? `agent.executor_uri:${uris.join(",")}`
      : "no_ready_hire",
  };
}

/**
 * Merge agents into department.agents lists.
 * @param {object} departmentsRollup — buildDepartments output
 * @param {object[]} agentRows
 */
export function mergeAgentsIntoDepartments(departmentsRollup, agentRows = []) {
  if (!departmentsRollup?.departments) return departmentsRollup;
  const active = agentRows.filter((a) => isHireReadyForTeam(a));

  const departments = departmentsRollup.departments.map((d) => {
    const hires = active.filter((a) => a.department_id === d.id);
    // Computed for EVERY department, staffed or not. An absent field is not an
    // answer, and "no ready hire" is one.
    const reach = departmentDelegationReach(hires);
    if (!hires.length) {
      // Executor missions and open cases are not headcount. Empty stays Not staffed.
      return { ...d, staffed: false, hired_count: 0, ...reach };
    }

    const byExec = new Map((d.agents || []).map((a) => [a.executor_id, { ...a }]));
    for (const hire of hires) {
      const exec = parseExecutor(hire.executor_uri);
      const existing = byExec.get(exec.id);
      byExec.set(exec.id, {
        executor_id: exec.id,
        agent_id: hire.id,
        name: hire.display_name,
        role: hire.role_title || existing?.role || exec.role,
        missions_total: existing?.missions_total || 0,
        missions_active: existing?.missions_active || 0,
        hired: true,
      });
    }
    const agents = [...byExec.values()];
    return {
      ...d,
      agents,
      // Intentional hire staffs the seat; health remains mission-derived (may be null).
      staffed: true,
      hired_count: hires.length,
      ...reach,
    };
  });

  return {
    ...departmentsRollup,
    departments,
    totals: {
      ...departmentsRollup.totals,
      staffed: departments.filter((d) => d.staffed).length,
      // Counted separately from `staffed` because they are different numbers
      // and the gap between them is the thing worth seeing.
      delegable: departments.filter((d) => d.can_receive_delegation).length,
      hired: active.length,
    },
  };
}

export function listDepartmentIds() {
  return DEPARTMENT_REGISTRY.map((d) => d.id);
}

/**
 * Crash-safe hire saga: pending → chartered → ready, with compensate + reconcile.
 * Base44 has no multi-doc transactions — hire_phase is the durable progress marker.
 *
 * @param {object} sr
 * @param {object} opts
 */
export async function executeHireTransaction(sr, {
  workspace,
  ownerEmail,
  members,
  hire,
  appendStepFn,
  identity,
  now = new Date().toISOString(),
}) {
  if (!sr.entities.Agent?.create) {
    return { ok: false, error: "Agent entity not available", rolled_back: false };
  }
  if (!sr.entities.Mission?.create) {
    return { ok: false, error: "Mission entity required for hire charter", rolled_back: false };
  }
  if (typeof appendStepFn !== "function") {
    return { ok: false, error: "appendStep required for hire charter", rolled_back: false };
  }
  // Same rule as billing.canHireAgent — inline so hire does not import billing
  // (that cycle breaks os-snapshot initialization).
  if (String(workspace?.plan || "") === "free") {
    const peersForCap = sr.entities.Agent.filter
      ? await sr.entities.Agent.filter({ workspace_id: workspace.id }, "-created_date", 200).catch(() => [])
      : [];
    const live = (peersForCap || []).filter((a) =>
      String(a?.status || "active") !== "archived"
      && String(a?.hire_phase || "ready") !== "failed");
    if (live.length >= 1) {
      return {
        ok: false,
        error: "Free plan: 1 employee. Upgrade to the company for unlimited employees. Claude and Cursor tokens stay on your subscription.",
        rolled_back: false,
        reason: "free_agent_cap",
      };
    }
  }

  if (hire.environment_id) {
    const getEnv = sr.entities.Environment?.get;
    const env = typeof getEnv === "function"
      ? await getEnv.call(sr.entities.Environment, hire.environment_id).catch(() => null)
      : null;
    if (!env || env.workspace_id !== workspace.id) {
      return { ok: false, error: "environment not found in this workspace", rolled_back: false };
    }
  }

  // Model C: at most one ready lead per department. Refuse rather than invent
  // a second Super Agent species or silently demote the existing lead.
  if (hire.outcome_owner === true && hire.leads_department_id) {
    const peers = sr.entities.Agent.filter
      ? await sr.entities.Agent.filter({ workspace_id: workspace.id }, "-created_date", 200).catch(() => [])
      : [];
    const conflict = existingDepartmentLead(peers || [], hire.leads_department_id);
    if (conflict) {
      return {
        ok: false,
        error: `${hire.leads_department_id} already has a lead (${conflict.display_name || conflict.id}). `
          + "Hire as a specialist, or archive the existing lead first.",
        rolled_back: false,
        lead_conflict: true,
        existing_lead_id: conflict.id,
      };
    }
  }

  const record = buildAgentRecord({
    workspace,
    ownerEmail,
    members,
    hire,
    now,
  });
  const agent = await sr.entities.Agent.create(record);
  // Concurrent retries can both pass findReadyHireByRequestId before either
  // row is visible — keep the oldest live agent and compensate this create.
  const raceWinner = await resolveHireRequestRace(sr, agent);
  if (raceWinner) {
    await compensateFailedHire(sr, agent, null, new Error("duplicate hire_request_id"), {});
    if (raceWinner.hire_phase === "ready") {
      return {
        ok: true,
        agent: raceWinner,
        charter_mission_id: raceWinner.charter_mission_id || null,
        charter: null,
        first_mission_id: raceWinner.first_mission_id || null,
        first_work: null,
        dispatched: Boolean(raceWinner.first_mission_id),
        idempotent: true,
        release_reservation: true,
      };
    }
    return {
      ok: false,
      error: "hire already in progress",
      in_progress: true,
      agent: raceWinner,
      rolled_back: true,
      release_reservation: true,
    };
  }

  let charter = null;
  let firstWork = null;
  let contract = null;

  try {
    charter = await sr.entities.Mission.create({
      workspace_id: workspace.id,
      owner_email: ownerEmail,
      workspace_member_emails: members,
      goal: hire.primary_mission_goal,
      title: `${hire.display_name}: ${hire.role_title}`,
      status: "completed",
      executor: hire.executor_uri,
      agent_id: agent.id,
      source: "cloud",
      summary: "Charter · hired · identity recorded",
      created_date: now,
      closed_at: now,
      acl_epoch: Number(workspace.acl_epoch) || 0,
      kind: "hire_charter",
    });
    if (!charter?.id) throw new Error("charter create returned no id");

    await sr.entities.Agent.update(agent.id, {
      hire_phase: "chartered",
      charter_mission_id: charter.id,
    });

    await appendStepFn(sr, {
      mission_id: charter.id,
      owner_email: ownerEmail,
      workspace_member_emails: members,
      workspace_id: workspace.id,
      acl_epoch: Number(workspace.acl_epoch) || 0,
      kind: "plan",
      title: `Hired ${hire.display_name} · ${hire.role_title}`,
      detail: hire.primary_mission_goal,
    }, identity);

    let first_mission_id = null;
    if (shouldAutoDispatchHire(hire)) {
      if (!sr.entities.Contract?.create) {
        throw new Error("Contract entity required for hire auto-dispatch");
      }
      const drafted = hireFirstWorkContract(hire);
      const codeContext = buildHireCodeContext(hire);
      const isRepoCi = drafted.mode === "repo_ci";
      // Hold the advance lease while contract + steps are written so a concurrent
      // tick cannot refuse a half-created first-work mission.
      const bootstrapLease = `hire-bootstrap-${Date.now().toString(36)}`;
      const missionFields = {
        workspace_id: workspace.id,
        owner_email: ownerEmail,
        workspace_member_emails: members,
        goal: hire.primary_mission_goal,
        title: `${hire.display_name}: ${String(hire.primary_mission_goal).slice(0, 80)}`,
        status: "running",
        executor: hire.executor_uri,
        agent_id: agent.id,
        source: "cloud",
        summary: isRepoCi
          ? `First work · repo CI gate (${hire.repo})`
          : "Bootstrap · ownership confirmation (not the primary deliverable)",
        created_date: now,
        cursor: 0,
        attempts: 0,
        acl_epoch: Number(workspace.acl_epoch) || 0,
        kind: "hire_first_work",
        leased_at: now,
        lease_holder: bootstrapLease,
      };
      if (hire.repo) missionFields.repo = hire.repo;
      // Only stamp a real path — "." makes advance try to read a useless tree root.
      if (hire.path && hire.path !== ".") missionFields.path = hire.path;

      firstWork = await sr.entities.Mission.create(missionFields);
      if (!firstWork?.id) throw new Error("first-work mission create returned no id");

      contract = await sr.entities.Contract.create({
        mission_id: firstWork.id,
        owner_email: ownerEmail,
        workspace_member_emails: members,
        workspace_id: workspace.id,
        acl_epoch: Number(workspace.acl_epoch) || 0,
        checks: drafted.checks,
        budget: drafted.budget,
        frozen_at: now,
      });
      if (!contract?.id) throw new Error("hire contract create returned no id");
      await sr.entities.Mission.update(firstWork.id, {
        contract_id: contract.id,
        leased_at: null,
        lease_holder: null,
      });

      await appendStepFn(sr, {
        mission_id: firstWork.id,
        owner_email: ownerEmail,
        workspace_member_emails: members,
        workspace_id: workspace.id,
        acl_epoch: Number(workspace.acl_epoch) || 0,
        kind: "plan",
        title: isRepoCi
          ? "Contract frozen — repo CI first work after hire"
          : "Contract frozen — bootstrap ownership check (not the primary deliverable)",
        detail: drafted.checks.map((c) => `• ${c.description}`).join("\n"),
        payload: {
          checks: drafted.checks.length,
          budget: drafted.budget,
          hire_dispatch: true,
          mode: drafted.mode,
          bootstrap: Boolean(drafted.bootstrap),
        },
      }, identity);

      const ctxLabel = codeContext.digest === "hire-standing" ? "STANDING CONTEXT" : "CODE CONTEXT";
      await appendStepFn(sr, {
        mission_id: firstWork.id,
        owner_email: ownerEmail,
        workspace_member_emails: members,
        workspace_id: workspace.id,
        acl_epoch: Number(workspace.acl_epoch) || 0,
        kind: "note",
        title: `${ctxLabel} · ${codeContext.digest}`,
        detail: codeContext.lines.join("\n"),
        payload: { code_context: codeContext, source: "hire_dispatch" },
      }, identity);

      first_mission_id = firstWork.id;
      await sr.entities.Agent.update(agent.id, { first_mission_id });
    }

    const ready = await sr.entities.Agent.update(agent.id, {
      hire_phase: "ready",
      status: "active",
      charter_mission_id: charter.id,
      ...(first_mission_id ? { first_mission_id } : {}),
    });

    return {
      ok: true,
      agent: ready,
      charter_mission_id: charter.id,
      charter,
      first_mission_id,
      first_work: firstWork,
      dispatched: Boolean(first_mission_id),
    };
  } catch (err) {
    await compensateFailedHire(sr, agent, charter, err, { firstWork, contract });
    return {
      ok: false,
      error: String(err?.message || err),
      rolled_back: true,
      agent_id: agent?.id || null,
    };
  }
}

/** @param {object} sr @param {object} agent @param {object|null} charter @param {unknown} err */
export async function compensateFailedHire(sr, agent, charter, err, extras = {}) {
  const note = `HIRE_FAILED: ${String(err?.message || err).slice(0, 180)}`;
  const { firstWork, contract } = extras;

  if (contract?.id && sr.entities.Contract?.delete) {
    await sr.entities.Contract.delete(contract.id).catch(() => null);
  }
  if (firstWork?.id) {
    if (sr.entities.Mission?.delete) {
      await sr.entities.Mission.delete(firstWork.id).catch(async () => {
        await sr.entities.Mission.update(firstWork.id, {
          status: "failed",
          summary: note,
        }).catch(() => null);
      });
    } else if (sr.entities.Mission?.update) {
      await sr.entities.Mission.update(firstWork.id, {
        status: "failed",
        summary: note,
      }).catch(() => null);
    }
  }

  if (agent?.id && sr.entities.Agent?.update) {
    await sr.entities.Agent.update(agent.id, {
      hire_phase: "failed",
      primary_mission_goal: note,
    }).catch(() => null);
  }
  if (charter?.id) {
    if (sr.entities.Mission?.delete) {
      await sr.entities.Mission.delete(charter.id).catch(async () => {
        await sr.entities.Mission.update(charter.id, {
          status: "failed",
          summary: note,
        }).catch(() => null);
      });
    } else if (sr.entities.Mission?.update) {
      await sr.entities.Mission.update(charter.id, {
        status: "failed",
        summary: note,
      }).catch(() => null);
    }
  }
  if (agent?.id) {
    if (sr.entities.Agent?.delete) {
      await sr.entities.Agent.delete(agent.id).catch(async () => {
        await sr.entities.Agent.update(agent.id, {
          status: "archived",
          hire_phase: "failed",
          primary_mission_goal: note,
        }).catch(() => null);
      });
    } else if (sr.entities.Agent?.update) {
      await sr.entities.Agent.update(agent.id, {
        status: "archived",
        hire_phase: "failed",
        primary_mission_goal: note,
      }).catch(() => null);
    }
  }
}

async function archiveIncompleteHire(sr, agent, reason) {
  const note = `HIRE_FAILED: ${String(reason).slice(0, 180)}`;
  const charterIds = new Set();
  if (agent.charter_mission_id) charterIds.add(agent.charter_mission_id);
  // Crash before charter_mission_id was stamped — find orphan charters by agent_id.
  if (sr.entities.Mission?.filter && agent.id) {
    const linked = await sr.entities.Mission.filter(
      { agent_id: agent.id },
      "-created_date",
      20,
    ).catch(() => []);
    for (const m of linked) {
      if (m?.id) charterIds.add(m.id);
    }
  }
  for (const charterId of charterIds) {
    if (sr.entities.Mission?.update) {
      await sr.entities.Mission.update(charterId, {
        status: "failed",
        summary: note,
      }).catch(() => null);
    }
    // Drop bootstrap contracts so advance cannot keep leasing failed first-work.
    if (sr.entities.Contract?.filter) {
      const contracts = await sr.entities.Contract.filter(
        { mission_id: charterId },
        "-created_date",
        5,
      ).catch(() => []);
      for (const c of contracts) {
        if (c?.id && sr.entities.Contract.delete) {
          await sr.entities.Contract.delete(c.id).catch(() => null);
        }
      }
    }
  }
  if (sr.entities.Agent?.update) {
    await sr.entities.Agent.update(agent.id, {
      status: "archived",
      hire_phase: "failed",
      primary_mission_goal: note,
    }).catch(() => null);
  }
}

/**
 * Recover crash windows: archive stale incomplete hires, finish nearly-done ones.
 * Call from OS load and before hire_agent. Not a transaction — saga heal.
 */
export async function reconcileIncompleteHires(sr, workspace, {
  now = Date.now(),
  graceMs = HIRE_GRACE_MS,
  appendStepFn = null,
  identity = null,
} = {}) {
  if (!sr.entities.Agent?.filter || !workspace?.id) {
    return { archived: 0, promoted: 0, scanned: 0 };
  }
  // Incomplete non-archived only — archived failed rows must not clog page 1.
  const incomplete = [];
  for (const phase of ["pending", "chartered", "failed"]) {
    let pages = 0;
    while (pages < ACL_HEAL_MAX_PAGES) {
      pages += 1;
      const batch = await sr.entities.Agent.filter(
        { workspace_id: workspace.id, hire_phase: phase, status: { $ne: "archived" } },
        "-hired_at",
        AGENT_MEMBERSHIP_PAGE,
      ).catch(() => []);
      if (!batch.length) break;
      incomplete.push(...batch);
      if (batch.length < AGENT_MEMBERSHIP_PAGE) break;
    }
  }

  let archived = 0;
  let promoted = 0;
  let scanned = 0;

  for (const agent of incomplete) {
    if (!agent || agent.status === "archived") continue;
    const phase = agent.hire_phase;
    // Legacy ready (no saga field) — leave alone.
    if (phase == null || phase === undefined) continue;
    if (phase === "ready") continue;
    scanned += 1;

    const hiredAt = Date.parse(agent.hired_at || agent.created_date || 0) || 0;
    const aged = !hiredAt || (now - hiredAt) >= graceMs;

    if (phase === "failed") {
      await archiveIncompleteHire(sr, agent, "reconcile failed hire");
      archived += 1;
      continue;
    }

    if (phase === "pending") {
      if (aged) {
        await archiveIncompleteHire(sr, agent, "orphan pending hire (crash before charter)");
        archived += 1;
      }
      continue;
    }

    if (phase === "chartered") {
      const charterId = agent.charter_mission_id;
      const steps = charterId && sr.entities.Step?.filter
        ? await sr.entities.Step.filter({ mission_id: charterId }, "seq", 5).catch(() => [])
        : [];
      const hasPlan = steps.some((s) => s.kind === "plan");

      if (hasPlan) {
        const needsDispatch = shouldAutoDispatchHire({
          executor_uri: agent.executor_uri,
          // Prefer persisted hire flag; legacy rows without it default to dispatch for workers.
          auto_dispatch: agent.auto_dispatch !== false,
        });
        if (needsDispatch) {
          const linked = sr.entities.Mission?.filter && agent.id
            ? await sr.entities.Mission.filter({ agent_id: agent.id }, "-created_date", 20).catch(() => [])
            : [];
          const first = linked.find((m) => m?.kind === "hire_first_work" && m.contract_id)
            || linked.find((m) => m?.id && m.id !== charterId && m.contract_id && m.status === "running");
          if (first?.id && !HIRE_TERMINAL.has(first.status)) {
            await sr.entities.Agent.update(agent.id, {
              hire_phase: "ready",
              status: "active",
              first_mission_id: first.id,
            });
            promoted += 1;
            continue;
          }
          // Worker hire crashed mid-dispatch: do not promote charter-only as ready.
          if (aged) {
            await archiveIncompleteHire(sr, agent, "orphan chartered hire (crash before first-work)");
            archived += 1;
          }
          continue;
        }
        await sr.entities.Agent.update(agent.id, {
          hire_phase: "ready",
          status: "active",
        });
        promoted += 1;
        continue;
      }

      if (!aged && typeof appendStepFn === "function" && charterId) {
        try {
          await appendStepFn(sr, {
            mission_id: charterId,
            owner_email: agent.owner_email,
            workspace_member_emails: agent.member_emails,
            kind: "plan",
            title: `Hired ${agent.display_name} · ${agent.role_title}`,
            detail: agent.primary_mission_goal,
          }, identity || {});
          // Same dispatch gate as above — never ready a worker hire without first-work.
          if (shouldAutoDispatchHire({
            executor_uri: agent.executor_uri,
            auto_dispatch: agent.auto_dispatch !== false,
          })) {
            continue;
          }
          await sr.entities.Agent.update(agent.id, {
            hire_phase: "ready",
            status: "active",
          });
          promoted += 1;
          continue;
        } catch {
          /* fall through to age check */
        }
      }

      if (aged) {
        await archiveIncompleteHire(sr, agent, "orphan chartered hire (crash before ready)");
        archived += 1;
      }
    }
  }

  return { archived, promoted, scanned };
}

/** Page size for ACL heal-until-stable (Base44 filter has no skip — use acl_epoch $ne). */
export const AGENT_MEMBERSHIP_PAGE = 100;
export const LEDGER_MEMBERSHIP_PAGE = 100;
export const ACL_HEAL_MAX_PAGES = 50;

function normalizeMemberEmails(workspace) {
  return [
    ...new Set(
      [workspace.owner_email, ...(workspace.member_emails || [])]
        .map((e) => String(e || "").trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

function memberEmailsEqual(a, b) {
  const left = [...(a || [])].map((e) => String(e || "").toLowerCase()).sort();
  const right = [...(b || [])].map((e) => String(e || "").toLowerCase()).sort();
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * @deprecated Prefer epoch heal — kept for tests that list agents once.
 */
export async function listWorkspaceAgentsForMembership(sr, workspaceId) {
  if (!sr.entities.Agent?.filter || !workspaceId) return [];
  const byId = new Map();
  for (let page = 0; page < ACL_HEAL_MAX_PAGES; page++) {
    const rows = await sr.entities.Agent.filter(
      { workspace_id: workspaceId },
      "-hired_at",
      AGENT_MEMBERSHIP_PAGE,
    ).catch(() => []);
    if (!rows.length) break;
    const before = byId.size;
    for (const row of rows) {
      if (row?.id) byId.set(row.id, row);
    }
    if (byId.size === before || rows.length < AGENT_MEMBERSHIP_PAGE) break;
    // Without cursor this cannot walk past page 1 — callers should use sync heal.
    break;
  }
  return [...byId.values()];
}

/**
 * Heal Agent denormalized ACLs until acl_epoch matches Workspace (or max pages).
 * Stale rows use filter { acl_epoch: { $ne: epoch } } so healed rows fall out of the set.
 */
export async function syncWorkspaceAgentMembership(sr, workspace, {
  pageSize = AGENT_MEMBERSHIP_PAGE,
  maxPages = ACL_HEAL_MAX_PAGES,
} = {}) {
  if (!sr.entities.Agent?.filter || !workspace?.id) {
    return { updated: 0, scanned: 0, truncated: false, member_emails: [], epoch: 0, stable: true };
  }
  const live = sr.entities.Workspace?.get
    ? await sr.entities.Workspace.get(workspace.id).catch(() => workspace)
    : workspace;
  const members = normalizeMemberEmails(live);
  const owner = String(live.owner_email || "").trim().toLowerCase();
  const epoch = Number(live.acl_epoch) || 0;

  let updated = 0;
  let scanned = 0;
  let pages = 0;
  let truncated = false;

  while (pages < maxPages) {
    pages += 1;
    const stale = await sr.entities.Agent.filter(
      { workspace_id: live.id, acl_epoch: { $ne: epoch } },
      "-hired_at",
      pageSize,
    ).catch(() => []);
    if (!stale.length) break;

    for (const agent of stale) {
      scanned += 1;
      if (!sr.entities.Agent.update) continue;
      const sameMembers = memberEmailsEqual(agent.member_emails, members);
      const sameOwner = String(agent.owner_email || "").toLowerCase() === owner;
      if (sameMembers && sameOwner && Number(agent.acl_epoch) === epoch) continue;
      await sr.entities.Agent.update(agent.id, {
        member_emails: members,
        owner_email: owner,
        acl_epoch: epoch,
      });
      updated += 1;
    }
    if (stale.length < pageSize) break;
  }

  if (pages >= maxPages) {
    const more = await sr.entities.Agent.filter(
      { workspace_id: live.id, acl_epoch: { $ne: epoch } },
      "-hired_at",
      1,
    ).catch(() => []);
    truncated = more.length > 0;
  }

  return {
    updated,
    scanned,
    truncated,
    pages,
    member_emails: members,
    epoch,
    stable: !truncated,
    agents: [],
  };
}

/**
 * Strip removed members from Mission/Approval ACLs until acl_epoch matches.
 * Never expands private pre-invite chat missions.
 * When `expandInvitee` is set (invite path), team-visible hire missions gain that member.
 * Contract/Step/Verdict/Checkpoint mirror each healed Mission's ACL via acl_epoch fallout.
 * Stream rows heal by workspace_id (fleet children).
 */
export async function syncWorkspaceLedgerMembership(sr, workspace, {
  pageSize = LEDGER_MEMBERSHIP_PAGE,
  maxPages = ACL_HEAL_MAX_PAGES,
  expandInvitee = null,
  childMaxPages = 20,
} = {}) {
  if (!workspace?.id) {
    return {
      missions: 0,
      approvals: 0,
      contracts: 0,
      steps: 0,
      verdicts: 0,
      checkpoints: 0,
      streams: 0,
      truncated: false,
      stable: true,
      epoch: 0,
    };
  }
  const live = sr.entities.Workspace?.get
    ? await sr.entities.Workspace.get(workspace.id).catch(() => workspace)
    : workspace;
  const allowed = new Set(normalizeMemberEmails(live));
  const owner = String(live.owner_email || "").trim().toLowerCase();
  const epoch = Number(live.acl_epoch) || 0;
  // expandInvitee kept for API compat; team-visible missions always get full `allowed`.
  void expandInvitee;

  const stripMembers = (list) => (list || [])
    .map((e) => String(e || "").trim().toLowerCase())
    .filter((e) => e && allowed.has(e));

  /** Full current workspace membership — hire missions are team work. */
  const teamMembers = [...allowed];

  async function healEntity(entityName) {
    const entity = sr.entities[entityName];
    if (!entity?.filter || !entity?.update) {
      return {
        updated: 0,
        truncated: false,
        linked: { contracts: 0, steps: 0, verdicts: 0, approvals: 0, truncated: false },
      };
    }
    let updated = 0;
    let pages = 0;
    let truncated = false;
    const linked = { contracts: 0, steps: 0, verdicts: 0, approvals: 0, checkpoints: 0, truncated: false };
    while (pages < maxPages) {
      pages += 1;
      const stale = await entity.filter(
        { workspace_id: live.id, acl_epoch: { $ne: epoch } },
        "-created_date",
        pageSize,
      ).catch(() => []);
      if (!stale.length) break;
      for (const row of stale) {
        let nextMembers = stripMembers(row.workspace_member_emails);
        // Team-visible hire work always mirrors the live workspace roster.
        // Critical: OS strip-only heal must not stamp epoch with a partial
        // member list, or a concurrent invite's expand pass will skip the row.
        if (entityName === "Mission" && isTeamVisibleHireMission(row)) {
          nextMembers = teamMembers;
        }
        const creator = String(row.owner_email || "").toLowerCase();
        const nextOwner = allowed.has(creator) ? creator : owner;
        const patched = {
          workspace_member_emails: nextMembers,
          owner_email: nextOwner,
          acl_epoch: epoch,
        };
        await entity.update(row.id, patched);
        updated += 1;
        if (entityName === "Mission") {
          const child = await syncMissionLinkedAcls(sr, {
            ...row,
            ...patched,
            workspace_id: live.id,
          }, { pageSize, maxPages: childMaxPages });
          linked.contracts += child.contracts;
          linked.steps += child.steps;
          linked.verdicts += child.verdicts;
          linked.approvals += child.approvals || 0;
          linked.checkpoints += child.checkpoints || 0;
          if (child.truncated) linked.truncated = true;
        }
      }
      if (stale.length < pageSize) break;
    }
    if (pages >= maxPages) {
      const more = await entity.filter(
        { workspace_id: live.id, acl_epoch: { $ne: epoch } },
        "-created_date",
        1,
      ).catch(() => []);
      truncated = more.length > 0;
    }
    return { updated, truncated, linked };
  }

  const missionHeal = await healEntity("Mission");
  // Approvals for non-hire missions: strip-only via workspace_id+epoch.
  // Hire approvals are mirrored from Mission in syncMissionLinkedAcls.
  const approvalHeal = await healEntity("Approval");
  // Streams are workspace-scoped (fleet children), not mission_id children.
  const streamHeal = await healEntity("Stream");
  const truncated = missionHeal.truncated
    || approvalHeal.truncated
    || streamHeal.truncated
    || Boolean(missionHeal.linked?.truncated);

  return {
    missions: missionHeal.updated,
    approvals: approvalHeal.updated + (missionHeal.linked?.approvals || 0),
    contracts: missionHeal.linked?.contracts || 0,
    steps: missionHeal.linked?.steps || 0,
    verdicts: missionHeal.linked?.verdicts || 0,
    checkpoints: missionHeal.linked?.checkpoints || 0,
    streams: streamHeal.updated,
    truncated,
    stable: !truncated,
    epoch,
  };
}

/**
 * Mirror a mission's ACL onto Contract / Step / Verdict / Checkpoint / Approval
 * (RLS cannot join). Filters by acl_epoch ≠ mission epoch so healed rows fall
 * out of the page (Base44 has no skip cursor — re-fetching the same page would
 * strand Steps).
 * Service-role only — those entities declare update:false for end users.
 */
export async function syncMissionLinkedAcls(sr, mission, {
  pageSize = LEDGER_MEMBERSHIP_PAGE,
  maxPages = 20,
} = {}) {
  const out = {
    contracts: 0,
    steps: 0,
    verdicts: 0,
    approvals: 0,
    checkpoints: 0,
    truncated: false,
  };
  if (!mission?.id) return out;

  const members = (mission.workspace_member_emails || [])
    .map((e) => String(e || "").trim().toLowerCase())
    .filter(Boolean);
  const owner = String(mission.owner_email || "").trim().toLowerCase() || null;
  const epoch = mission.acl_epoch != null ? Number(mission.acl_epoch) : null;
  const patch = {
    workspace_member_emails: members,
    owner_email: owner,
  };
  if (mission.workspace_id) patch.workspace_id = mission.workspace_id;
  if (epoch != null) patch.acl_epoch = epoch;

  async function healChild(entityName, key) {
    const entity = sr.entities[entityName];
    if (!entity?.filter || !entity?.update) return;
    let pages = 0;
    while (pages < maxPages) {
      pages += 1;
      const q = epoch != null
        ? { mission_id: mission.id, acl_epoch: { $ne: epoch } }
        : { mission_id: mission.id };
      const rows = await entity.filter(q, "-created_date", pageSize).catch(() => []);
      if (!rows.length) break;
      for (const row of rows) {
        await entity.update(row.id, patch);
        out[key] += 1;
      }
      if (rows.length < pageSize) break;
      // Without acl_epoch fallout, further pages would re-read the same head.
      if (epoch == null) {
        out.truncated = rows.length >= pageSize;
        break;
      }
      if (pages >= maxPages) out.truncated = true;
    }
  }

  await healChild("Contract", "contracts");
  await healChild("Step", "steps");
  await healChild("Verdict", "verdicts");
  await healChild("Approval", "approvals");
  await healChild("Checkpoint", "checkpoints");
  return out;
}

/** Hire-linked missions are team work — invitees should see them. */
export function isTeamVisibleHireMission(mission) {
  if (!mission) return false;
  if (mission.agent_id) return true;
  const kind = String(mission.kind || "");
  return kind === "hire_first_work" || kind === "hire_charter";
}

/**
 * @deprecated Prefer syncWorkspaceLedgerMembership({ expandInvitee }).
 * Kept for direct tests / callers that only need hire expand.
 */
export async function expandHireMissionMembership(sr, workspace, inviteeEmail, opts = {}) {
  const invitee = String(inviteeEmail || "").trim().toLowerCase();
  if (!invitee || !workspace?.id) return { missions: 0, linked: 0 };
  // Bump is caller's job; here we only heal with expand.
  const ledger = await syncWorkspaceLedgerMembership(sr, workspace, {
    ...opts,
    expandInvitee: invitee,
  });
  return {
    missions: ledger.missions,
    linked: (ledger.contracts || 0) + (ledger.steps || 0) + (ledger.verdicts || 0),
    ledger,
  };
}


/**
 * Membership write through ControlStore's convergent set merge.
 *
 * Replaces the old read-modify-write-verify loop, which only checked "is my own
 * edit present" and therefore could not see a concurrent writer dropping someone
 * else's invitee. `casSetUnion` re-bases on a fresh read every attempt and
 * refuses a settle that lost any member, so concurrent invites converge.
 *
 * Still soft: Base44 has no conditional update. See OPEN_RACES
 * `acl-add-remove-same-member` in control-store.js.
 *
 * @param {any} sr
 * @param {string} workspaceId
 * @param {{ add?: string[], remove?: string[], maxAttempts?: number, settleMs?: number }} opts
 */
async function mergeWorkspaceMembers(sr, workspaceId, { add = [], remove = [], maxAttempts = 5, settleMs } = {}) {
  const store = createControlStore(sr, settleMs == null ? {} : { settleMs });
  return store.casSetUnion("Workspace", workspaceId, "member_emails", {
    add,
    remove,
    maxAttempts,
    // acl_epoch doubles as the version: if it moved between our read and our
    // write, our member list is stale and we re-base instead of clobbering.
    versionField: "acl_epoch",
    // Owner is always a member; keep the exact shape normalizeMemberEmails writes.
    seed: (fresh) => [fresh.owner_email, ...(fresh.member_emails || [])],
    // Bump so heal-until-stable rewrites any drifted Agent/Mission ACLs.
    extraPatch: (fresh) => ({ acl_epoch: (Number(fresh.acl_epoch) || 0) + 1 }),
  });
}

/**
 * Invite with convergent set merge, bump acl_epoch, heal until stable.
 */
export async function inviteWorkspaceMember(sr, workspaceId, inviteeEmail, { maxAttempts = 5, settleMs } = {}) {
  const invitee = String(inviteeEmail || "").trim().toLowerCase();
  if (!invitee) throw new Error("invitee required");

  const before = await sr.entities.Workspace.get(workspaceId);
  if (!before) throw new Error("membership_invite_conflict");
  const alreadyMember = normalizeMemberEmails(before).includes(invitee);

  const merged = await mergeWorkspaceMembers(sr, workspaceId, {
    add: [invitee],
    maxAttempts,
    settleMs,
  });
  if (!merged.ok) throw new Error("membership_invite_conflict");

  const refreshed = merged.value;
  const membership = await syncWorkspaceAgentMembership(sr, refreshed);
  const ledger = await syncWorkspaceLedgerMembership(sr, refreshed, {
    expandInvitee: invitee,
  });
  return {
    workspace: refreshed,
    already_member: alreadyMember,
    membership,
    ledger,
    merge_attempts: merged.attempts,
    expanded: {
      missions: ledger.missions,
      linked: (ledger.contracts || 0) + (ledger.steps || 0) + (ledger.verdicts || 0),
    },
    acl_heal_stable: membership.stable && ledger.stable,
  };
}

/**
 * Remove with convergent set merge, bump acl_epoch, heal until stable.
 */
export async function removeWorkspaceMember(sr, workspaceId, targetEmail, { maxAttempts = 5, settleMs } = {}) {
  const target = String(targetEmail || "").trim().toLowerCase();
  if (!target) throw new Error("target required");

  const before = await sr.entities.Workspace.get(workspaceId);
  if (!before) throw new Error("membership_remove_conflict");
  if (target === String(before.owner_email || "").trim().toLowerCase()) {
    throw new Error("cannot_remove_owner");
  }
  const alreadyAbsent = !normalizeMemberEmails(before).includes(target);

  const merged = await mergeWorkspaceMembers(sr, workspaceId, {
    remove: [target],
    maxAttempts,
    settleMs,
  });
  if (!merged.ok) throw new Error("membership_remove_conflict");

  const refreshed = merged.value;
  const membership = await syncWorkspaceAgentMembership(sr, refreshed);
  const ledger = await syncWorkspaceLedgerMembership(sr, refreshed);
  return {
    workspace: refreshed,
    already_absent: alreadyAbsent,
    membership,
    ledger,
    merge_attempts: merged.attempts,
    acl_heal_stable: membership.stable && ledger.stable,
  };
}
