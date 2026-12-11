/**
 * The smoke fixtures this plane's live probes leave behind, and how to retire
 * them. Pure selection + one injected `call` — no network of its own, so every
 * rule here is unit-tested (supabase/test/smoke-fixtures-are-retired-not-left.test.mjs).
 *
 * Used by:
 *   · live-smoke.mjs            — `retireHiredAgent` in its finally-block, so a
 *                                  run retires exactly the agent it hired;
 *   · retire-smoke-fixtures.mjs — the one-off cleanup of what earlier runs left,
 *                                  DRY-RUN unless --apply;
 *   · retire-smoke-hires.mjs    — the hires-only cleanup, DRY-RUN unless --apply.
 */
import { createHash, randomBytes } from "node:crypto";

/** The display name live-smoke hires under. Matched EXACTLY — "Smoke Hire 2"
 * or "smoke hire" is somebody's real employee until proven otherwise. */
export const SMOKE_HIRE_NAME = "Smoke Hire";

/** Environment labels only a probe or fixture ever registers. Exact match. */
export const FIXTURE_ENVIRONMENT_LABELS = Object.freeze([
  "nulldiag",
  "diag",
  "harness-probe",
  "harness-fleet-worker",
  "harness-old-worker",
  "cleanup-worker",
  "postfix",
  "some-other-machine",
  "seed",
  "queue-peek-readonly",
  "employee handover probe",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value) {
  return typeof value === "string" && UUID_RE.test(value);
}

/**
 * The Smoke Hire rows still on the team. Already-archived rows (retired, failed
 * or mid-create) are not selected: there is nothing to retire and a
 * mid-create row is not ours to touch.
 */
export function selectSmokeAgents(agents) {
  return (Array.isArray(agents) ? agents : []).filter((a) => (
    a
    && a.display_name === SMOKE_HIRE_NAME
    && String(a.status || "active") !== "archived"
    && isUuid(String(a.id || ""))
  ));
}

/**
 * Environments whose label is exactly one of the fixture labels and that are
 * still on the machines list. A row already archived (`archived_at` set) has
 * nothing left to archive.
 */
export function selectFixtureEnvironments(environments) {
  return (Array.isArray(environments) ? environments : []).filter((e) => (
    e
    && typeof e.label === "string"
    && FIXTURE_ENVIRONMENT_LABELS.includes(e.label)
    && e.archived_at == null
  ));
}

/**
 * Parse the cleanup CLI's arguments. `apply` is true ONLY for an explicit
 * `--apply`; anything else is a dry run.
 */
export function parseCleanupArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  let workspaceId = null;
  let apply = false;
  const unknown = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--apply") apply = true;
    else if (a === "--workspace") { workspaceId = args[i + 1] ?? null; i += 1; }
    else if (typeof a === "string" && a.startsWith("--workspace=")) workspaceId = a.slice("--workspace=".length);
    else unknown.push(a);
  }
  if (!isUuid(workspaceId)) {
    return { ok: false, error: "--workspace <uuid> is required (the workspace whose fixtures to list)" };
  }
  if (unknown.length) return { ok: false, error: `unknown argument(s): ${unknown.join(" ")}` };
  return { ok: true, workspaceId, apply };
}

/**
 * Retire one agent through the plane's own `retire_agent` action, and return
 * the result line a smoke report carries. Never throws: a failed teardown is a
 * red line in the report, not a crash that hides every other line.
 *
 * `call(fn, body)` → `{ status, data }`, the live-smoke shape.
 */
export async function retireHiredAgent({ call, workspaceId, agentId, name = "teardown_retire_smoke_hire" }) {
  if (!agentId) {
    return { name, ok: true, detail: { retired: null, why: "this run hired nobody — nothing to retire" } };
  }
  try {
    const r = await call("workspace", { action: "retire_agent", workspace_id: workspaceId, agent_id: agentId });
    const data = r?.data || {};
    const sameAgent = data.agent?.id === agentId;
    return {
      name,
      ok: r?.status === 200 && data.ok === true && sameAgent
        && (data.retired === true || data.already_retired === true),
      detail: {
        agent_id: agentId,
        status: r?.status ?? null,
        retired: data.retired ?? null,
        already_retired: data.already_retired ?? null,
        error: data.error ?? null,
        reason: data.reason ?? null,
      },
    };
  } catch (e) {
    return { name, ok: false, detail: { agent_id: agentId, error: String(e?.message || e) } };
  }
}

/**
 * Archive one fixture machine through the plane's own `archive_environment`
 * action — soft, reversible with `restore_environment`, never a delete — and
 * return its result line. Never throws. An id that is not a uuid is not sent:
 * the plane would refuse it, and a request that cannot succeed is a red line
 * in the report, not a call.
 */
export async function archiveFixtureEnvironment({ call, workspaceId, environmentId, label = null }) {
  const name = "archive_fixture_environment";
  if (!isUuid(String(environmentId || ""))) {
    return { name, ok: false, detail: { environment_id: environmentId ?? null, label, error: "environment id is not a uuid — not sent" } };
  }
  try {
    const r = await call("workspace", { action: "archive_environment", workspace_id: workspaceId, environment_id: environmentId });
    const data = r?.data || {};
    const sameMachine = data.environment?.id === environmentId;
    return {
      name,
      ok: r?.status === 200 && data.ok === true && sameMachine
        && (data.archived === true || data.already_archived === true),
      detail: {
        environment_id: environmentId,
        label,
        status: r?.status ?? null,
        archived: data.archived ?? null,
        already_archived: data.already_archived ?? null,
        error: data.error ?? null,
        reason: data.reason ?? null,
      },
    };
  } catch (e) {
    return { name, ok: false, detail: { environment_id: environmentId, label, error: String(e?.message || e) } };
  }
}

/**
 * The cleanup plan and, when `apply`, its execution. `call` is only invoked
 * when `apply` is true — a dry run makes no request at all.
 */
export async function runCleanup({ agents, environments, apply, workspaceId, call }) {
  const smokeAgents = selectSmokeAgents(agents);
  const fixtureEnvironments = selectFixtureEnvironments(environments);
  const report = {
    workspace_id: workspaceId,
    mode: apply ? "apply" : "dry-run",
    agents: smokeAgents.map((a) => ({ id: String(a.id), display_name: a.display_name, created_at: a.created_at ?? null })),
    environments: fixtureEnvironments.map((e) => ({ id: e.id ?? null, label: e.label, last_seen_at: e.last_seen_at ?? null })),
    environments_action: apply
      ? "archived through archive_environment — soft and reversible (restore_environment), never deleted"
      : "listed only — a dry run; --apply archives each one through archive_environment (reversible)",
    retired: [],
    archived: [],
  };
  if (!apply) return report;
  for (const a of smokeAgents) {
    report.retired.push(await retireHiredAgent({
      call,
      workspaceId,
      agentId: String(a.id),
      name: "retire_smoke_hire",
    }));
  }
  for (const e of fixtureEnvironments) {
    report.archived.push(await archiveFixtureEnvironment({
      call,
      workspaceId,
      environmentId: e.id == null ? null : String(e.id),
      label: e.label,
    }));
  }
  return report;
}

/* ─────────────────────────────────────────────────────────────────────────── *
 * THE SMOKE WORKSPACE — live-smoke never hires into a company a person uses.
 *
 * MEASURED 2026-10-12 (docs/loop/TRUTH-CHECK-2026-10-12.md, row 1): the
 * founder's own company held 50 active employees, 44 of them live-smoke hires,
 * and their Brief opened on "Smoke is waiting" and "46 more in People". The
 * smoke ran as their seed (~/.morning/sessiontwin-supabase-seed.json), so every
 * fixture it wrote — hires, objectives, approvals, missions — landed in them
 * workspace.
 *
 * So live-smoke now runs in ONE dedicated workspace, found by an exact marker
 * (name AND owner), created once if it does not exist, reused after. It refuses
 * — before any write — when the marked workspace is ambiguous, owned by any
 * other address, carries a member who is not the smoke identity, or is the
 * founder's seed workspace. Every rule below takes injected I/O (`rest`,
 * `authApi`), so it runs against an in-memory plane in
 * supabase/test/live-smoke-runs-in-its-own-workspace.test.mjs.
 * ─────────────────────────────────────────────────────────────────────────── */

/** The marker. A workspace is the smoke workspace only if its name is EXACTLY
 * this AND its owner is EXACTLY SMOKE_OWNER_EMAIL. */
export const SMOKE_WORKSPACE_NAME = "live-smoke fixture (not a company)";

/** The identity the smoke workspace belongs to. example.com is reserved
 * (RFC 2606): no person receives mail there, so no person owns this address. */
export const SMOKE_OWNER_EMAIL = "sessiontwin-live-smoke@example.com";

export const SMOKE_ENVIRONMENT = Object.freeze({
  label: "live-smoke",
  machine_fingerprint: "smoke:live-smoke",
});

export const SMOKE_REPO = "sessiontwin-smoke/live-smoke";

/** The standing employee the smoke enqueues as. Not "Smoke Hire": the hire
 * cleanup never selects it, and the per-run teardown never touches it. */
export const SMOKE_RUNNER_NAME = "Smoke Runner";

function lower(v) {
  return String(v ?? "").trim().toLowerCase();
}

/**
 * Judge the rows a lookup by the marker NAME returned. Selecting by name only
 * (not name + owner) is deliberate: a workspace that carries the marker but
 * belongs to somebody else must be SEEN, so it can be refused, never silently
 * passed over for a second one.
 *
 * → { ok: true, workspace: row | null }   null = none yet, create one
 * → { ok: false, reason, message }        refuse, write nothing
 */
export function judgeSmokeWorkspaces(rows, { refuseWorkspaceIds = [] } = {}) {
  const marked = (Array.isArray(rows) ? rows : []).filter((r) => r && r.name === SMOKE_WORKSPACE_NAME);
  if (marked.length === 0) return { ok: true, workspace: null };
  if (marked.length > 1) {
    return {
      ok: false,
      reason: "smoke_workspace_ambiguous",
      message: `${marked.length} workspaces carry the smoke marker "${SMOKE_WORKSPACE_NAME}" — refusing to guess which one is safe to write into. Nothing was written.`,
    };
  }
  const ws = marked[0];
  const refuse = (reason, message) => ({ ok: false, reason, message: `${message} Nothing was written.` });
  if (!isUuid(String(ws.id || ""))) {
    return refuse("smoke_workspace_unreadable", "The smoke workspace row has no uuid id.");
  }
  if (refuseWorkspaceIds.map(String).includes(String(ws.id))) {
    return refuse("smoke_workspace_is_a_real_company",
      `Workspace ${ws.id} carries the smoke marker but is the founder's seed workspace — live-smoke never writes there.`);
  }
  if (lower(ws.owner_email) !== SMOKE_OWNER_EMAIL) {
    return refuse("smoke_workspace_owned_by_someone_else",
      `Workspace ${ws.id} carries the smoke marker but is owned by another address, not ${SMOKE_OWNER_EMAIL}.`);
  }
  const members = Array.isArray(ws.member_emails) ? ws.member_emails.map(lower) : [];
  const people = members.filter((m) => m && m !== SMOKE_OWNER_EMAIL);
  if (people.length) {
    return refuse("smoke_workspace_has_people",
      `Workspace ${ws.id} carries the smoke marker but ${people.length} other member(s) use it — live-smoke never hires into a workspace a person uses.`);
  }
  return { ok: true, workspace: ws };
}

/**
 * Create-or-reuse the smoke workspace and the three rows a smoke run needs in
 * it (machine, repository, standing employee). Writes only after the judge
 * above says yes, and only rows inside the judged workspace.
 *
 * `rest` (injected): select(table, eqFilters, columns) → rows[];
 *                    insert(table, row) → row; update(table, eqFilters, patch) → rows[].
 */
export async function ensureSmokeWorkspace({ rest, refuseWorkspaceIds = [] }) {
  const found = await rest.select("workspaces", { name: SMOKE_WORKSPACE_NAME }, "id,name,owner_email,member_emails,plan");
  const judged = judgeSmokeWorkspaces(found, { refuseWorkspaceIds });
  if (!judged.ok) return judged;
  let ws = judged.workspace;
  let created = false;
  if (!ws) {
    const row = await rest.insert("workspaces", {
      name: SMOKE_WORKSPACE_NAME,
      owner_email: SMOKE_OWNER_EMAIL,
      member_emails: [SMOKE_OWNER_EMAIL],
      /* Internal plan: the smoke hires a second employee, which the free plan's
       * one-employee cap would refuse, and it is not a customer. */
      plan: "founder",
      runs_used: 0,
      runs_limit: null,
    });
    /* The row the plane returned is judged again — a create is not trusted to
     * have produced what was asked for. */
    const again = judgeSmokeWorkspaces(row ? [row] : [], { refuseWorkspaceIds });
    if (!again.ok) return again;
    if (!again.workspace) {
      return { ok: false, reason: "smoke_workspace_create_failed", message: "The smoke workspace could not be created. Nothing else was written." };
    }
    ws = again.workspace;
    created = true;
  }
  const workspaceId = String(ws.id);

  const envs = await rest.select("environments",
    { workspace_id: workspaceId, machine_fingerprint: SMOKE_ENVIRONMENT.machine_fingerprint }, "id");
  const env = envs[0] || await rest.insert("environments", {
    workspace_id: workspaceId,
    machine_fingerprint: SMOKE_ENVIRONMENT.machine_fingerprint,
    label: SMOKE_ENVIRONMENT.label,
    tools: ["cli://claude-code"],
    last_seen_at: new Date().toISOString(),
  });

  const repos = await rest.select("repositories", { workspace_id: workspaceId, full_name: SMOKE_REPO }, "id");
  if (!repos[0]) {
    await rest.insert("repositories", {
      workspace_id: workspaceId, full_name: SMOKE_REPO, default_branch: "main", status: "active",
    });
  }

  const runners = await rest.select("agents",
    { workspace_id: workspaceId, display_name: SMOKE_RUNNER_NAME, status: "active" }, "id");
  const runner = runners[0] || await rest.insert("agents", {
    workspace_id: workspaceId,
    display_name: SMOKE_RUNNER_NAME,
    department_id: "engineering",
    repo: SMOKE_REPO,
    environment_id: env?.id ?? null,
    executor_uri: "cli://claude-code",
    status: "active",
  });

  if (!env?.id || !runner?.id) {
    return {
      ok: false,
      reason: "smoke_workspace_incomplete",
      message: `The smoke workspace ${workspaceId} is missing its machine or its standing employee and they could not be created.`,
    };
  }
  return {
    ok: true,
    created,
    workspace_id: workspaceId,
    environment_id: String(env.id),
    agent_id: String(runner.id),
    repo: SMOKE_REPO,
    machine_fingerprint: SMOKE_ENVIRONMENT.machine_fingerprint,
    owner_email: SMOKE_OWNER_EMAIL,
  };
}

/** A fresh machine token for the smoke workspace, minted per run. The token
 * lives only in this process; the plane keeps its digest (the same digest
 * `_shared/cli-token.ts` computes). Rotating it is harmless: only live-smoke
 * uses this workspace's machine credential. */
export function mintSmokeMachineToken() {
  const token = "stwin_" + randomBytes(24).toString("hex");
  const hash = createHash("sha256").update(`sessiontwin-cli-v1:${token}`).digest("hex");
  return { token, hash };
}

/**
 * Sign in as the smoke identity: create the auth user once, reuse it after,
 * with a fresh random password per run. Returns the owner's access token — the
 * principal `hire_agent` / `retire_agent` require since 2026-09-17 (a CLI token
 * is refused `owner_only` for both).
 *
 * `authApi` (injected): createUser({email,password}) → {status,data};
 *   listUsers(page) → {status,data:{users}}; updateUser(id, attrs) → {status,data};
 *   passwordGrant({email,password}) → {status,data:{access_token}}.
 */
export async function ensureSmokeOwnerSession({ authApi, maxPages = 50 }) {
  const email = SMOKE_OWNER_EMAIL;
  const password = `Sm0ke-${randomBytes(12).toString("hex")}!aA`;
  const created = await authApi.createUser({ email, password, email_confirm: true });
  if (!(created.status === 200 || created.status === 201)) {
    let userId = null;
    for (let page = 1; page <= maxPages && !userId; page += 1) {
      const listed = await authApi.listUsers(page);
      const users = Array.isArray(listed?.data?.users) ? listed.data.users : [];
      const hit = users.find((u) => lower(u?.email) === email);
      if (hit) userId = String(hit.id);
      if (users.length === 0) break;
    }
    if (!userId) {
      return {
        ok: false,
        reason: "smoke_owner_unavailable",
        message: `The smoke identity ${email} could not be created (HTTP ${created.status}) or found. Nothing was written to any workspace.`,
      };
    }
    const updated = await authApi.updateUser(userId, { password, email_confirm: true });
    if (!(updated.status === 200 || updated.status === 201)) {
      return {
        ok: false,
        reason: "smoke_owner_unavailable",
        message: `The smoke identity ${email} exists but its sign-in could not be refreshed (HTTP ${updated.status}).`,
      };
    }
  }
  const grant = await authApi.passwordGrant({ email, password });
  const accessToken = grant?.data?.access_token;
  if (grant.status !== 200 || !accessToken) {
    return { ok: false, reason: "smoke_owner_unavailable", message: `The smoke identity could not sign in (HTTP ${grant.status}).` };
  }
  return { ok: true, access_token: String(accessToken) };
}

/**
 * The teardown's second line: after the retire, READ the smoke workspace and
 * prove no smoke hire is left on the team. Read-only — it never retires
 * anything by name. `agents` is every agent row of the smoke workspace
 * (id, display_name, status), or null when the read failed.
 */
export function verifyNoSmokeHireRemains({ agents, hiredIds = [], name = "teardown_verify_no_smoke_hire_remains" }) {
  if (!Array.isArray(agents)) {
    return { name, ok: false, detail: { error: "the smoke workspace's agents could not be read — UNVERIFIED that the hire was retired" } };
  }
  const live = (a) => String(a?.status || "active") !== "archived";
  const hired = hiredIds.filter(Boolean).map(String);
  const stillHired = agents.filter((a) => hired.includes(String(a?.id)) && live(a)).map((a) => String(a.id));
  const missing = hired.filter((id) => !agents.some((a) => String(a?.id) === id));
  const otherSmokeHires = agents
    .filter((a) => a?.display_name === SMOKE_HIRE_NAME && live(a) && !hired.includes(String(a.id)))
    .map((a) => String(a.id));
  return {
    name,
    ok: stillHired.length === 0 && missing.length === 0 && otherSmokeHires.length === 0,
    detail: {
      hired_this_run: hired,
      still_on_team: stillHired,
      not_found: missing,
      other_smoke_hires_on_team: otherSmokeHires,
      ...(otherSmokeHires.length
        ? { do: "node supabase/scripts/retire-smoke-hires.mjs --workspace <smoke workspace id> (dry run first)" }
        : {}),
    },
  };
}
